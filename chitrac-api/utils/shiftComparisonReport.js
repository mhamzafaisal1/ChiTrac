const { DateTime } = require('luxon');
const { SYSTEM_TIMEZONE } = require('./time');
const { loadActiveShifts } = require('./shiftElapsed');
const { getShiftTimeComponents } = require('./shiftTimeComponents');
const { normalizeTotalsDocument } = require('./totalsSchema');
const { getSessionDataForPartialDays, getOperatorSessionDataForPartialDays } = require('./reportFunctions');
const { buildMachineSummaryRows } = require('./machineDashboardCache');
const { buildOperatorSummaryRows } = require('./operatorDashboardCache');

const MIN_DAYS = 2;
const MAX_DAYS = 90;
const MIN_SELECTIONS = 2;
const MAX_SELECTIONS = 5;

function parseShiftComparison(body) {
  const { entityType, ids, startDate, endDate } = body || {};
  if (!['machines', 'operators'].includes(entityType)) return null;
  if (!Array.isArray(ids) || ids.length < MIN_SELECTIONS || ids.length > MAX_SELECTIONS ||
      ids.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length) return null;

  const dates = [startDate, endDate].map(value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const day = DateTime.fromISO(value, { zone: SYSTEM_TIMEZONE });
    return day.isValid ? day : null;
  });
  const [first, last] = dates;
  if (!first || !last) return null;
  const days = last.diff(first, 'days').days + 1;
  return days >= MIN_DAYS && days <= MAX_DAYS ? { entityType, ids, first, days } : null;
}

function groupTotals(documents, shiftAliases) {
  const groups = new Map();
  for (const document of documents) {
    const record = normalizeTotalsDocument(document);
    const identity = document.shift?._id ?? record.shiftId;
    if (shiftAliases && identity == null) continue;
    if (shiftAliases) record.shiftId = shiftAliases.get(String(identity)) || String(identity);
    const key = shiftAliases ? `${record.date}/${record.shiftId}` : record.date;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  return groups;
}

function scheduledShifts(day, shifts) {
  return shifts.flatMap(shift => {
    const times = getShiftTimeComponents(shift);
    if (!times || (shift.activeDays?.length && !shift.activeDays.includes(day.weekday))) return [];
    const start = day.set(times.startTime);
    const sameDayEnd = day.set(times.endTime);
    const end = sameDayEnd > start ? sameDayEnd : day.plus({ days: 1 }).set(times.endTime);
    return [{ shift, start, end }];
  }).sort((a, b) => a.start - b.start);
}

async function buildShiftComparison(db, logger, config, request, now = DateTime.now()) {
  const { entityType, ids, first, days } = request;
  const machine = entityType === 'machines';
  const idField = machine ? 'machineSerial' : 'operatorId';
  const filter = {
    type: machine ? 'machine' : 'operator-machine',
    [machine ? 'machine.id' : 'operator.id']: { $in: ids },
    'timestamps.create': { $gte: first.toJSDate(), $lt: first.plus({ days }).toJSDate() },
  };
  const [daily, shiftTotals, shifts] = await Promise.all([
    db.collection(config.totalsDailyCollectionName).find(filter).toArray(),
    db.collection(config.totalsShiftCollectionName).find(filter).toArray(),
    loadActiveShifts(db, { collectionName: config.shiftCollectionName }),
  ]);
  const shiftAliases = new Map(shifts.flatMap(shift => [shift._id, shift.id]
    .filter(id => id != null).map(id => [String(id), String(shift._id)])));
  const byDay = groupTotals(daily);
  const byShift = groupTotals(shiftTotals, shiftAliases);
  const historicalByDay = new Map();
  for (const records of byShift.values()) {
    const record = records.find(row => row.timeRange?.start && row.timeRange?.end);
    if (!record || record.shiftId == null) continue;
    const start = DateTime.fromJSDate(new Date(record.timeRange.start), { zone: SYSTEM_TIMEZONE });
    const end = DateTime.fromJSDate(new Date(record.timeRange.end), { zone: SYSTEM_TIMEZONE });
    if (!start.isValid || !end.isValid || end <= start || start.toISODate() !== record.date) continue;
    if (!historicalByDay.has(record.date)) historicalByDay.set(record.date, []);
    historicalByDay.get(record.date).push({
      start, end, shift: { _id: record.shiftId, name: record.shift?.name }
    });
  }

  async function buildPeriod(start, end, cached = [], shift = null, useWallClock = false) {
    const period = { start: start.toISO(), end: end.toISO(), rows: [] };
    const cutoff = DateTime.min(end, now);
    if (cutoff <= start) return period;
    // An in-progress cache can lag behind or represent an earlier cutoff.
    let records = cutoff < end ? [] : cached;
    if (shift) {
      records = records.filter(record => !record.timeRange?.start || !record.timeRange?.end ||
        (+new Date(record.timeRange.start) <= +start && +new Date(record.timeRange.end) >= +end));
    }
    const present = new Set(records.map(record => Number(record[idField])));
    const missing = ids.filter(id => !present.has(id));
    const window = { start: start.toJSDate(), end: cutoff.toJSDate() };
    const options = shift ? { shiftId: String(shift._id), shiftAlias: shift.id, includeUntaggedShift: true } : {};
    if (missing.length) {
      const sessionOptions = { ...options, exclusiveEnd: true, comparisonMetrics: true };
      const fallback = machine
        ? (await getSessionDataForPartialDays(db, [window], missing, sessionOptions)).machines
        : (await getOperatorSessionDataForPartialDays(db, [window], missing, sessionOptions)).operators;
      records = records.concat(fallback);
    }
    if (!records.length) return period;

    const scoped = records.map(record => ({ ...record, buildRange: window }));
    const schedule = useWallClock ? [] : shift ? [shift] : shifts;
    const rows = machine
      ? await buildMachineSummaryRows(db, logger, config, scoped, schedule, window.start, window.end,
        { comparisonOnly: true })
      : await buildOperatorSummaryRows(db, config, scoped, schedule, window.start, window.end,
        { ...options, comparisonOnly: true });
    period.rows = rows.map(row => {
      const { availability, efficiency, throughput, oee } = row.metrics.performance;
      return {
        id: machine ? row.machine.serial : row.operator.id,
        metrics: {
          performance: { availability, efficiency, throughput, oee },
          runtime: { total: row.metrics.runtime.total },
          output: { totalCount: row.metrics.output.totalCount },
        },
      };
    });
    return period;
  }

  const result = Array.from({ length: days }, (_, index) => ({ day: first.plus({ days: index }) }));
  const jobs = [];
  for (const entry of result) {
    const { day } = entry;
    entry.date = day.toISODate();
    entry.shifts = [];
    const occurrences = scheduledShifts(day, shifts).map(occurrence => ({ ...occurrence, historical: false }));
    for (const historical of historicalByDay.get(entry.date) || []) {
      const index = occurrences.findIndex(({ shift }) => String(shift._id) === String(historical.shift._id));
      const scheduled = occurrences[index];
      // A clipped overnight cache cannot replace the full scheduled occurrence.
      if (scheduled && ((+scheduled.start === +historical.start && historical.end <= scheduled.end) ||
          scheduled.end.toISODate() !== scheduled.start.toISODate())) continue;
      const occurrence = { ...historical, historical: true };
      if (scheduled) occurrences[index] = occurrence;
      else occurrences.push(occurrence);
    }
    occurrences.sort((a, b) => a.start - b.start);
    const dayEnd = day.plus({ days: 1 });
    jobs.push(async () => {
      // With a configured schedule the daily cache accrues production only inside shifts.
      // Reuse a cached row only when it represents the full calendar day.
      const hasSchedule = shifts.length > 0 || occurrences.length > 0;
      const fullDayCache = (byDay.get(entry.date) || []).filter(record => {
        const scheduledMs = Number(record.totals?.shiftTimeMs || 0);
        if (!hasSchedule && !scheduledMs) return true;
        return scheduledMs >= dayEnd - day && !record.breakTimeMs;
      });
      entry.allDay = await buildPeriod(day, dayEnd, fullDayCache, null, true);
    });
    for (const { shift, start, end, historical } of occurrences) {
      const id = String(shift._id);
      const occurrence = { id, name: shift.name || 'Shift', period: null };
      entry.shifts.push(occurrence);
      jobs.push(async () => {
        occurrence.period = await buildPeriod(start, end, byShift.get(`${entry.date}/${id}`), shift,
          historical || end.toISODate() !== start.toISODate());
      });
    }
  }
  // Bound concurrent analytics work for long reports.
  async function runJobs() {
    while (jobs.length) await jobs.shift()();
  }
  await Promise.all(Array.from({ length: 4 }, runJobs));
  return { timezone: SYSTEM_TIMEZONE, days: result.map(({ date, allDay, shifts }) => ({ date, allDay, shifts })) };
}

module.exports = { parseShiftComparison, buildShiftComparison };
