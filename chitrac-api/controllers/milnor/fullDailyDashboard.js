const { Duration } = require('luxon');
const config = require('../../modules/config');
const { parseAndValidateQueryParams } = require('../../utils/time');
const { getMachineStateTimeBySerial } = require('../../utils/faultTimeSummary');
const { formatHumanName } = require('../../utils/humanNames');
const {
  buildMachineOEEFromSessions,
  buildTopOperatorEfficiencyFromSessions,
  buildPlantwideMetricsByHour,
  buildDailyCountTotals,
  reshapeItemHourly,
} = require('../../utils/dashboardFunctions');

function durationString(ms) {
  return Duration.fromMillis(ms).toFormat('hh:mm:ss');
}

async function buildItemHourlyCounts(db, start, end) {
  const rows = await db.collection(config.countCollectionName).aggregate([
    { $match: {
      'timestamps.create': { $gte: start, $lt: end },
      'operator.id': { $exists: true, $ne: -1 },
      misfeed: { $ne: true },
    } },
    { $group: {
      _id: {
        item: { $ifNull: ['$item.name', 'Unknown'] },
        hour: { $dateTrunc: { date: '$timestamps.create', unit: 'hour' } },
      },
      count: { $sum: 1 },
    } },
  ]).toArray();
  return reshapeItemHourly(rows);
}

async function buildMachineMetrics(db, start, end) {
  const machineOee = await buildMachineOEEFromSessions(db, start, end);
  const stateTimes = await getMachineStateTimeBySerial(db, config, machineOee.map(machine => machine.serial), start, end);
  const machineStatus = machineOee.map(({ serial, name }) => {
    const times = stateTimes.get(Number(serial));
    return { serial, name, runningMs: times?.runtime ?? 0, pausedMs: times?.pausedTime ?? 0, faultedMs: times?.faultTime ?? 0 };
  });
  return { machineOee, machineStatus };
}

module.exports = function createFullDailyDashboard({ db, logger }) {
  return async (req, res) => {
    let range;
    try {
      range = parseAndValidateQueryParams(req);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }

    const { start, end } = range;
    try {
      const [machines, itemHourlyStack, operatorRows, plantwideMetrics, dailyCounts] = await Promise.all([
        buildMachineMetrics(db, start, end),
        buildItemHourlyCounts(db, start, end),
        buildTopOperatorEfficiencyFromSessions(db, start, end),
        buildPlantwideMetricsByHour(db, start, end),
        buildDailyCountTotals(db, start, end),
      ]);
      const topOperators = operatorRows.map(row => ({
        ...row,
        name: formatHumanName(row.name),
        metrics: { ...row.metrics, runtime: { ...row.metrics.runtime, formatted: durationString(row.metrics.runtime.total) } },
      }));
      return res.json({
        timeRange: { start, end, total: durationString(end - start) },
        ...machines,
        itemHourlyStack,
        topOperators,
        plantwideMetrics,
        dailyCounts,
      });
    } catch (error) {
      logger?.error?.('Failed to build Milnor daily dashboard:', error);
      return res.status(500).json({ error: 'Failed to fetch full daily dashboard data' });
    }
  };
};
