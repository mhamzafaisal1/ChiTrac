const { ObjectId } = require("mongodb");
const { DateTime } = require("luxon");
const { formatDuration, SYSTEM_TIMEZONE } = require("./time");
const { loadActiveShifts, computeShiftElapsedMs, resolveShiftProjectionWindow } = require("./shiftElapsed");
const { getSessionDataForPartialDays } = require("./reportFunctions");
const { getShiftSummaryRecords } = require('./shiftSummaryRecords');
const { buildProductionSessionWindows, buildShiftScopedSessionWindows } = require('./shiftWindows');
const { calendarRange, normalizeTotalsDocument } = require("./totalsSchema");
const { getShiftTimeComponents, getShiftStartMinutes } = require("./shiftTimeComponents");
const {
  getMachineFaultSummariesBySerial,
  getMachineDowntimeSummariesBySerial,
  getMachineFaultTimeBySerial,
} = require("./faultTimeSummary");

const DOWNTIME_CATEGORIES = ["fault", "paused", "offline"];

const TOTALS_SHIFT_COLLECTION = "totals-shift";

function safeNumber(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

/**
 * Downtime Pareto payload. `summaries` holds every downtime cause (fault,
 * paused and offline, each tagged with `category`); `categories` has the
 * per-category totals so clients can toggle categories without refetching.
 */
function buildDowntimeParetoPayload(downtimeSummaries = []) {
  const summaries = Array.isArray(downtimeSummaries) ? downtimeSummaries : [];
  const categories = Object.fromEntries(
    DOWNTIME_CATEGORIES.map((category) => [category, { totalDurationSeconds: 0, totalCount: 0 }])
  );
  for (const summary of summaries) {
    const bucket = categories[summary?.category || "fault"];
    if (!bucket) continue;
    bucket.totalDurationSeconds += safeNumber(summary?.totalDurationSeconds);
    bucket.totalCount += safeNumber(summary?.count);
  }
  return {
    summaries,
    categories,
    totalDurationSeconds: summaries.reduce(
      (sum, summary) => sum + safeNumber(summary?.totalDurationSeconds),
      0
    ),
    totalCount: summaries.reduce(
      (sum, summary) => sum + safeNumber(summary?.count),
      0
    ),
  };
}

function configuredStationCount(machine) {
  const stations = Array.isArray(machine?.stations) ? machine.stations : [];
  const uniqueStations = new Set(
    stations
      .map((station) => Number(station))
      .filter((station) => Number.isFinite(station))
  );
  return Math.max(1, uniqueStations.size || stations.length || 1);
}

function buildStationCountBySerial(machines) {
  const stationCounts = new Map();
  for (const machine of machines || []) {
    const serial = machineSerialFromConfig(machine);
    if (serial !== null) {
      stationCounts.set(serial, configuredStationCount(machine));
    }
  }
  return stationCounts;
}

function plantNow() {
  return DateTime.now().setZone(SYSTEM_TIMEZONE);
}

function getPlantDateStr(input = new Date()) {
  const parsed = DateTime.fromJSDate(new Date(input), { zone: SYSTEM_TIMEZONE });
  return parsed.isValid ? parsed.toISODate() : plantNow().toISODate();
}

function getTodayRange(now = plantNow()) {
  const current = DateTime.isDateTime(now)
    ? now.setZone(SYSTEM_TIMEZONE)
    : DateTime.fromJSDate(new Date(now), { zone: SYSTEM_TIMEZONE });

  return {
    start: current.startOf("day").toJSDate(),
    end: current.toJSDate(),
    dateStr: current.toISODate(),
  };
}

function isValidShift(shift) {
  return Boolean(shift && shift._id && getShiftTimeComponents(shift));
}

function shiftStart(shift, day) {
  const components = getShiftTimeComponents(shift);
  return day.set({
    hour: Number(components.startTime.hour),
    minute: Number(components.startTime.minute),
    second: 0,
    millisecond: 0,
  });
}

function shiftEnd(shift, day) {
  const components = getShiftTimeComponents(shift);
  return day.set({
    hour: Number(components.endTime.hour),
    minute: Number(components.endTime.minute),
    second: 0,
    millisecond: 0,
  });
}

async function resolveCurrentShiftContext(db, config, nowInput = new Date()) {
  const now = DateTime.fromJSDate(new Date(nowInput), { zone: SYSTEM_TIMEZONE });
  if (!now.isValid) return null;

  const shifts = await db
    .collection(config.shiftCollectionName)
    .find({ active: { $ne: false } })
    .toArray();

  const today = now.weekday;
  const todayShifts = shifts
    .filter(isValidShift)
    .filter((shift) => {
      const activeDays = Array.isArray(shift.activeDays) ? shift.activeDays : [];
      return activeDays.length === 0 || activeDays.includes(today);
    })
    .sort((a, b) => {
      const aMin = getShiftStartMinutes(a);
      const bMin = getShiftStartMinutes(b);
      return aMin - bMin;
    });

  if (!todayShifts.length) return null;

  const day = now.startOf("day");
  const activeShift = todayShifts.find((shift) => {
    const start = shiftStart(shift, day);
    const end = shiftEnd(shift, day);
    return now >= start && now < end;
  });

  if (activeShift) {
    return {
      shiftDoc: activeShift,
      shiftOid: new ObjectId(String(activeShift._id)),
      dateStr: now.toISODate(),
      start: shiftStart(activeShift, day).toJSDate(),
      end: now.toJSDate(),
      mode: "current",
    };
  }

  const previousShift = [...todayShifts]
    .reverse()
    .find((shift) => shiftStart(shift, day) <= now);

  if (!previousShift) return null;

  return {
    shiftDoc: previousShift,
    shiftOid: new ObjectId(String(previousShift._id)),
    dateStr: now.toISODate(),
    start: shiftStart(previousShift, day).toJSDate(),
    end: shiftEnd(previousShift, day).toJSDate(),
    mode: "previous",
  };
}

async function buildMachineSummaryRows(db, logger, config, records, activeShifts, requestStart, requestEnd, options = {}) {
  const useShiftElapsed = options.useShiftElapsed !== false;
  const shiftElapsedCache = new Map();
  const machineSerials = records.map((r) => Number(r.machineSerial)).filter(Number.isFinite);
  const faultTimeBySerial = await getMachineFaultTimeBySerial(db, config, machineSerials, requestStart, requestEnd, options);
  const faultSummariesBySerial = options.comparisonOnly ? new Map() :
    await getMachineFaultSummariesBySerial(db, config, machineSerials, requestStart, requestEnd, options);
  const downtimeSummariesBySerial = options.comparisonOnly ? new Map() :
    await getMachineDowntimeSummariesBySerial(db, config, machineSerials, requestStart, requestEnd, {
      shiftWindows: buildProductionSessionWindows(activeShifts, requestStart, requestEnd),
    });
  const configuredMachines = Array.isArray(options.configuredMachines)
    ? options.configuredMachines
    : options.comparisonOnly ? [] : await loadConfiguredMachines(db, config).catch(() => []);
  const stationCountBySerial = options.stationCountBySerial instanceof Map
    ? options.stationCountBySerial
    : buildStationCountBySerial(configuredMachines);
  const tickers = !options.comparisonOnly && machineSerials.length
    ? await db
        .collection(config.stateTickerCollectionName)
        .find({ "machine.id": { $in: machineSerials } })
        .project({ _id: 0, "machine.id": 1, status: 1, timestamps: 1 })
        .toArray()
    : [];

  const latestTickers = new Map();
  tickers.forEach((ticker) => {
    const id = Number(ticker.machine?.id);
    const ts = new Date(ticker.timestamps?.update || ticker.timestamps?.create || 0);
    const existing = latestTickers.get(id);
    if (!existing || ts > new Date(existing.timestamps?.update || existing.timestamps?.create || 0)) {
      latestTickers.set(id, ticker);
    }
  });

  const statusMap = new Map();
  for (const [id, ticker] of latestTickers) {
    const statusId = ticker.status?.id ?? ticker.status?.code ?? 0;
    statusMap.set(id, {
      code: statusId,
      name: ticker.status?.name || "Unknown",
      color: ticker.status?.color || ticker.status?.softrolColor || "None",
    });
  }

  return records.map((record) => {
    const machineSerial = Number(record.machineSerial);
    const currentStatus = statusMap.get(machineSerial) || {
      code: 0,
      name: "Unknown",
    };

    const timeRange = record.buildRange || record.timeRange;
    const rangeStart = timeRange?.start ? new Date(timeRange.start) : new Date(requestStart);
    const rangeEnd = timeRange?.end ? new Date(timeRange.end) : new Date(requestEnd);
    const wallClockElapsedMs = Math.max(0, rangeEnd - rangeStart);
    let elapsedMs = wallClockElapsedMs;
    if (useShiftElapsed) {
      const shiftKey = `${rangeStart.getTime()}|${rangeEnd.getTime()}`;
      elapsedMs = shiftElapsedCache.has(shiftKey)
        ? shiftElapsedCache.get(shiftKey)
        : computeShiftElapsedMs(activeShifts, rangeStart, rangeEnd);
      shiftElapsedCache.set(shiftKey, elapsedMs);
    }

    const runtimeMs = safeNumber(record.runtimeMs);
    const pausedTimeMs = safeNumber(record.pausedTimeMs);
    const cachedDownTimeMs = safeNumber(record.downTimeMs, null);
    const offlineTimeMs = safeNumber(record.offlineTimeMs);
    const faultTimeMs = faultTimeBySerial.get(machineSerial) ?? record.faultTimeMs ?? 0;
    const faultSummaries = faultSummariesBySerial.get(machineSerial) || [];
    const downtimePareto = buildDowntimeParetoPayload(downtimeSummariesBySerial.get(machineSerial) || []);
    const breakTimeMs = safeNumber(record.breakTimeMs);
    const productiveElapsedMs = Math.max(0, elapsedMs - breakTimeMs);
    const totalCounts = safeNumber(record.totalCounts);
    const totalMisfeeds = safeNumber(record.totalMisfeeds);
    const observedDownTimeMs = pausedTimeMs + safeNumber(faultTimeMs) + offlineTimeMs;
    const downtimeMs = cachedDownTimeMs !== null
      ? Math.max(0, cachedDownTimeMs)
      : observedDownTimeMs > 0
        ? observedDownTimeMs
        : Math.max(productiveElapsedMs - runtimeMs, 0);
    const availabilityDenominatorMs = downtimeMs > 0
      ? runtimeMs + downtimeMs
      : productiveElapsedMs;
    const availability =
      availabilityDenominatorMs > 0
        ? Math.min(Math.max(runtimeMs / availabilityDenominatorMs, 0), 1)
        : 0;
    const totalOutput = totalCounts + totalMisfeeds;
    const throughput = totalOutput > 0 ? totalCounts / totalOutput : 0;
    const runtimeHours = runtimeMs / 3600000;
    const pphPerMachine = runtimeHours > 0 ? totalCounts / runtimeHours : 0;
    const stationCount = Math.max(
      1,
      Math.round(
        stationCountBySerial.get(Number(record.machineSerial)) ||
        safeNumber(record.stationCount, 1)
      )
    );
    const pphPerStation = pphPerMachine / stationCount;

    let workTimeMs = safeNumber(record.workedTimeMs);
    if (workTimeMs === 0 && record.totalTimeCreditMs > 0 && runtimeMs > 0) {
      workTimeMs = runtimeMs;
      if (logger) {
        logger.debug(
          `[machineSessions] Machine ${record.machineSerial}: workedTimeMs was 0, using runtimeMs ${workTimeMs}ms as fallback`
        );
      }
    }

    const efficiency = workTimeMs > 0 ? safeNumber(record.totalTimeCreditMs) / workTimeMs : 0;
    const oee = availability * throughput * efficiency;

    return {
      machine: {
        serial: record.machineSerial,
        name: record.machineName || `Serial ${record.machineSerial}`,
      },
      currentStatus,
      metrics: {
        runtime: {
          total: runtimeMs,
          formatted: formatDuration(runtimeMs),
        },
        downtime: {
          total: downtimeMs,
          formatted: formatDuration(downtimeMs),
        },
        pausedTime: {
          total: pausedTimeMs,
          formatted: formatDuration(pausedTimeMs),
        },
        downTime: {
          total: downtimeMs,
          formatted: formatDuration(downtimeMs),
        },
        faultTime: {
          total: faultTimeMs,
          formatted: formatDuration(faultTimeMs),
        },
        output: {
          totalCount: totalCounts,
          misfeedCount: totalMisfeeds,
        },
        performance: {
          availability: {
            value: availability,
            percentage: (availability * 100).toFixed(2),
          },
          throughput: {
            value: throughput,
            percentage: (throughput * 100).toFixed(2),
          },
          piecesPerHour: {
            value: pphPerMachine,
            formatted: Math.round(pphPerMachine).toString(),
          },
          piecesPerHourPerMachine: {
            value: pphPerMachine,
            formatted: Math.round(pphPerMachine).toString(),
          },
          piecesPerHourPerStation: {
            value: pphPerStation,
            formatted: Math.round(pphPerStation).toString(),
          },
          pph: pphPerMachine,
          pphPerMachine,
          pphPerStation,
          stationCount,
          efficiency: {
            value: efficiency,
            percentage: (efficiency * 100).toFixed(2),
          },
          oee: {
            value: oee,
            percentage: (oee * 100).toFixed(2),
          },
        },
      },
      timeRange: {
        start: rangeStart,
        end: rangeEnd,
      },
      faultData: {
        faultCycles: [],
        faultSummaries,
      },
      downtimePareto,
    };
  });
}

function machineSerialFromConfig(machine) {
  const serial = Number(machine?.id ?? machine?.serial);
  return Number.isFinite(serial) ? serial : null;
}

async function loadConfiguredMachines(db, config, serial = null) {
  const filter = { active: { $ne: false } };
  const serialNum = serial === null || typeof serial === "undefined" || serial === ""
    ? null
    : Number(serial);
  if (serialNum !== null && Number.isFinite(serialNum)) {
    filter.$or = [
      { id: serialNum },
      { serial: serialNum },
      { id: String(serialNum) },
      { serial: String(serialNum) },
    ];
  }

  return db
    .collection(config.machineCollectionName)
    .find(filter)
    .project({ _id: 0, id: 1, serial: 1, name: 1, type: 1, active: 1, stations: 1 })
    .sort({ name: 1, id: 1, serial: 1 })
    .toArray();
}

function buildOfflineMachineSummaryRow(machine, requestStart, requestEnd, faultSummaries = [], downtimeSummaries = faultSummaries) {
  const serial = machineSerialFromConfig(machine);
  if (serial === null) return null;
  const downtimePareto = buildDowntimeParetoPayload(downtimeSummaries);

  return {
    machine: {
      serial,
      name: machine.name || `Serial ${serial}`,
      type: machine.type,
    },
    currentStatus: {
      code: null,
      name: "Offline",
      color: "None",
    },
    metrics: {
      runtime: {
        total: 0,
        formatted: formatDuration(0),
      },
      downtime: {
        total: 0,
        formatted: formatDuration(0),
      },
      pausedTime: {
        total: 0,
        formatted: formatDuration(0),
      },
      downTime: {
        total: 0,
        formatted: formatDuration(0),
      },
      faultTime: {
        total: 0,
        formatted: formatDuration(0),
      },
      output: {
        totalCount: 0,
        misfeedCount: 0,
      },
      performance: {
        availability: {
          value: 0,
          percentage: "0.00",
        },
        throughput: {
          value: 0,
          percentage: "0.00",
        },
        piecesPerHour: {
          value: 0,
          formatted: "0",
        },
        piecesPerHourPerMachine: {
          value: 0,
          formatted: "0",
        },
        piecesPerHourPerStation: {
          value: 0,
          formatted: "0",
        },
        pph: 0,
        pphPerMachine: 0,
        pphPerStation: 0,
        stationCount: configuredStationCount(machine),
        efficiency: {
          value: 0,
          percentage: "0.00",
        },
        oee: {
          value: 0,
          percentage: "0.00",
        },
      },
    },
    timeRange: {
      start: requestStart,
      end: requestEnd,
    },
    faultData: {
      faultCycles: [],
      faultSummaries,
    },
    downtimePareto,
  };
}

async function appendConfiguredOfflineMachineRows(db, config, rows, requestStart, requestEnd, serial = null, options = {}) {
  const configuredMachines = Array.isArray(options.configuredMachines)
    ? options.configuredMachines
    : await loadConfiguredMachines(db, config, serial);
  if (!configuredMachines.length) return rows;
  const types = new Map(configuredMachines.map(machine => [machineSerialFromConfig(machine), machine.type]));
  rows = rows.map(row => ({ ...row, machine: { ...row.machine, type: types.get(Number(row.machine?.serial)) } }));

  const existingSerials = new Set(
    rows
      .map((row) => Number(row?.machine?.serial))
      .filter(Number.isFinite)
  );
  const missingMachines = configuredMachines.filter((machine) => {
    const machineSerial = machineSerialFromConfig(machine);
    return machineSerial !== null && !existingSerials.has(machineSerial);
  });
  const missingSerials = missingMachines.map(machineSerialFromConfig).filter((value) => value !== null);
  const faultSummariesBySerial = await getMachineFaultSummariesBySerial(
    db,
    config,
    missingSerials,
    requestStart,
    requestEnd
  );
  const downtimeSummariesBySerial = await getMachineDowntimeSummariesBySerial(
    db,
    config,
    missingSerials,
    requestStart,
    requestEnd,
    { shiftWindows: buildProductionSessionWindows(options.activeShifts || [], requestStart, requestEnd) }
  );
  const missingRows = missingMachines
    .map((machine) => {
      const machineSerial = machineSerialFromConfig(machine);
      return buildOfflineMachineSummaryRow(
        machine,
        requestStart,
        requestEnd,
        faultSummariesBySerial.get(machineSerial) || [],
        downtimeSummariesBySerial.get(machineSerial) || []
      );
    })
    .filter(Boolean);

  return rows.concat(missingRows);
}

async function buildMachineSummaryFromSessions(db, logger, config, start, end, serial, shiftOid, shiftDoc) {
  const configuredMachines = await loadConfiguredMachines(db, config, serial);
  const stationCountBySerial = buildStationCountBySerial(configuredMachines);
  const sessionData = await getSessionDataForPartialDays(
    db,
    [{ start, end }],
    serial ? parseInt(serial, 10) : undefined,
    { shiftId: String(shiftOid) }
  );

  const records = (sessionData.machines || []).map((record) => ({
    machineSerial: Number(record.machineSerial),
    machineName: record.machineName,
    runtimeMs: record.runtimeMs || 0,
    pausedTimeMs: record.pausedTimeMs || 0,
    faultTimeMs: record.faultTimeMs || 0,
    workedTimeMs: record.workedTimeMs || 0,
    totalCounts: record.totalCounts || 0,
    totalMisfeeds: record.totalMisfeeds || 0,
    totalTimeCreditMs: record.totalTimeCreditMs || record.workedTimeMs || 0,
    timeRange: { start, end },
  }));

  const rows = await buildMachineSummaryRows(db, logger, config, records, [shiftDoc], start, end, {
    configuredMachines,
    stationCountBySerial,
  });
  return appendConfiguredOfflineMachineRows(db, config, rows, start, end, serial, { configuredMachines, activeShifts: [shiftDoc] });
}

async function buildMachineSummaryFromDailyCache(db, logger, config, options = {}) {
  const now = options.now || new Date();
  const { start, end, dateStr } = options.start && options.end
    ? {
        start: options.start,
        end: options.end,
        dateStr: options.dateStr || getPlantDateStr(options.start),
      }
    : getTodayRange(now);

  const filter = {
    type: "machine",
    "timestamps.create": calendarRange(dateStr),
  };
  if (options.serial) {
    filter["machine.id"] = parseInt(options.serial, 10);
  }

  const records = (await db.collection(config.totalsDailyCollectionName).find(filter).toArray())
    .map(normalizeTotalsDocument);
  const activeShifts = await loadActiveShifts(db, {
    collectionName: config.shiftCollectionName,
  }).catch(() => []);
  const configuredMachines = await loadConfiguredMachines(db, config, options.serial);
  const stationCountBySerial = buildStationCountBySerial(configuredMachines);
  const rows = records.length
    ? await buildMachineSummaryRows(db, logger, config, records, activeShifts, start, end, {
        configuredMachines,
        stationCountBySerial,
      })
    : [];
  const data = await appendConfiguredOfflineMachineRows(db, config, rows, start, end, options.serial, { configuredMachines, activeShifts });
  const projectionWindow = resolveShiftProjectionWindow(activeShifts, start, end, SYSTEM_TIMEZONE);

  return {
    data,
    source: records.length ? "totals-daily" : "config-machine",
    found: data.length > 0,
    dateStr,
    start,
    end,
    projectionWindow,
    recordCount: records.length,
  };
}

async function buildMachineSummaryFromShiftCache(db, logger, config, options) {
  const { shiftOid, shiftDoc, start, end } = options;
  const dateStr = options.dateStr || getPlantDateStr(start);
  const records = await getShiftSummaryRecords(db, shiftDoc, start, end, 'machine', options.serial);
  const configuredMachines = await loadConfiguredMachines(db, config, options.serial);
  const stationCountBySerial = buildStationCountBySerial(configuredMachines);
  const rows = await buildMachineSummaryRows(db, logger, config, records, [shiftDoc], start, end, {
    configuredMachines,
    stationCountBySerial,
    shiftWindows: buildShiftScopedSessionWindows(shiftDoc, start, end),
  });
  return {
    data: await appendConfiguredOfflineMachineRows(db, config, rows, start, end, options.serial, { configuredMachines, activeShifts: [shiftDoc] }),
    source: 'hybrid-shift',
    found: true,
    dateStr,
    start,
    end,
    projectionWindow: resolveShiftProjectionWindow([shiftDoc], start, end, SYSTEM_TIMEZONE),
    shiftId: String(shiftOid),
    shift: shiftDoc,
    recordCount: records.length,
  };
}

module.exports = {
  TOTALS_SHIFT_COLLECTION,
  getPlantDateStr,
  getTodayRange,
  resolveCurrentShiftContext,
  buildMachineSummaryRows,
  buildDowntimeParetoPayload,
  loadConfiguredMachines,
  buildOfflineMachineSummaryRow,
  appendConfiguredOfflineMachineRows,
  buildMachineSummaryFromSessions,
  buildMachineSummaryFromDailyCache,
  buildMachineSummaryFromShiftCache,
};

