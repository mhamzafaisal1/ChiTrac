const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DateTime } = require('luxon');
const config = require('../modules/config');
const { parseShiftComparison, buildShiftComparison } = require('../utils/shiftComparisonReport');

const date = value => DateTime.fromISO(value, { zone: 'America/Chicago' });
const base = { entityType: 'machines', ids: [12, 34], startDate: '2026-01-01', endDate: '2026-03-31' };
const cursor = rows => ({ project() { return this; }, toArray: async () => rows });

test('requires distinct targets and 2–90 inclusive calendar days', () => {
  assert.equal(parseShiftComparison(base).days, 90);
  for (const override of [
    { endDate: '2026-04-01' }, { endDate: '2026-01-01' }, { startDate: '2026-01-32' },
    { ids: [12, 12] }, { ids: ['12', 34] }, { ids: [1, 2, 3, 4, 5, 6] }, { entityType: 'items' },
  ]) {
    assert.equal(parseShiftComparison({ ...base, ...override }), null);
  }
});

test('loads the daily and shift caches once per report and retains a retired shift with data', async () => {
  const start = date('2026-09-08');
  const request = parseShiftComparison({ ...base, startDate: start.toISODate(), endDate: '2026-09-09' });
  const totalsRow = (start, end, id) => ({
    type: 'machine', machine: { id }, timestamps: { create: start.toJSDate(), start: start.toJSDate(), end: end.toJSDate() },
    totals: { runtimeMs: 3600000, downTimeMs: 0, workedTimeMs: 3600000, count: 120, timeCreditMs: 3600000, shiftTimeMs: end - start },
  });
  const retiredStart = start.set({ hour: 7 });
  const retiredEnd = start.set({ hour: 9 });
  const queries = [];
  const db = { collection(name) { return {
    find(filter) {
      queries.push({ name, filter });
      if (name === config.totalsDailyCollectionName) return cursor([
        totalsRow(start, start.plus({ days: 1 }), 12), totalsRow(start, start.plus({ days: 1 }), 34),
      ]);
      if (name === config.totalsShiftCollectionName) return cursor([
        { ...totalsRow(retiredStart, retiredEnd, 12), shift: { id: 'retired', name: 'Retired shift' } },
      ]);
      return cursor([]);
    },
    aggregate() { return cursor([]); },
  }; } };

  const response = await buildShiftComparison(db, null, { ...config, shiftCollectionName: 'test-no-active-shifts' },
    request, date('2026-09-11'));
  assert.equal(response.days.length, 2);
  assert.deepEqual(response.days[0].allDay.rows.map(row => row.id), [12, 34]);
  assert.equal(response.days[0].shifts[0].name, 'Retired shift');
  assert.equal(response.days[0].shifts[0].period.rows[0].metrics.performance.oee.percentage, '50.00');
  assert.equal(response.days[1].shifts.length, 0);
  for (const name of [config.totalsDailyCollectionName, config.totalsShiftCollectionName]) {
    const reads = queries.filter(query => query.name === name);
    assert.equal(reads.length, 1);
    assert.deepEqual(reads[0].filter['machine.id'], { $in: [12, 34] });
  }
});

test('assigns the full overnight shift to its start date across the DST change', async () => {
  const request = parseShiftComparison({
    ...base, entityType: 'operators', startDate: '2026-10-31', endDate: '2026-11-01'
  });
  const queries = [];
  const shift = {
    _id: 'overnight', name: 'Night', activeDays: [6],
    timestamps: { start: date('2026-10-31T22:00').toJSDate(), end: date('2026-11-01T06:00').toJSDate() },
  };
  const db = { collection(name) { return { find(filter) {
    queries.push({ name, filter });
    return cursor(name === 'test-night-shifts' ? [shift] : []);
  } }; } };
  const response = await buildShiftComparison(db, null, { ...config, shiftCollectionName: 'test-night-shifts' },
    request, date('2026-11-03'));
  const [saturday, sunday] = response.days;
  assert.equal(saturday.shifts.length, 1);
  assert.equal(sunday.shifts.length, 0);
  assert.equal(saturday.shifts[0].period.start, '2026-10-31T22:00:00.000-05:00');
  assert.equal(saturday.shifts[0].period.end, '2026-11-01T06:00:00.000-06:00');
  assert.equal((Date.parse(saturday.shifts[0].period.end) - Date.parse(saturday.shifts[0].period.start)) / 3600000, 9);
  assert.equal((Date.parse(sunday.allDay.end) - Date.parse(sunday.allDay.start)) / 3600000, 25);
  assert.ok(queries.some(({ name, filter }) => name === config.operatorSessionCollectionName &&
    filter['operator.id']?.$in?.length === 2 && filter.$and?.length));
});

test('merges legacy shift IDs and calculates real efficiency when a partial cache needs session fallback', async () => {
  const day = date('2026-09-08');
  const start = day.set({ hour: 8 }).toJSDate();
  const end = day.set({ hour: 17 }).toJSDate();
  const shift = { _id: 'primary-id', id: 1, name: 'Day shift', timestamps: { start, end } };
  const legacy = {
    type: 'machine', machine: { id: 12 }, shift: { id: 1, _id: 'primary-id', name: 'Day shift' },
    timestamps: { create: start, start, end: day.set({ hour: 11 }).toJSDate() },
    totals: {},
  };
  const count = { item: { id: 1, standard: 120 }, timestamps: { create: start } };
  const session = {
    type: 1, machine: { id: 12 }, operators: [{ id: 101 }],
    ovStart: start, ovEnd: day.set({ hour: 9 }).toJSDate(), sliceMs: 3600000,
    countsFiltered: [count, count], misfeeds: [{ timestamps: { create: start } }],
  };
  const queries = [];
  const db = { collection(name) { return {
    find() {
      if (name === config.totalsShiftCollectionName) return cursor([legacy]);
      return cursor(name === 'test-shift-alias' ? [shift] : []);
    },
    aggregate(pipeline) {
      queries.push(pipeline[0].$match);
      return cursor([session]);
    },
  }; } };
  const request = parseShiftComparison({ ...base, startDate: day.toISODate(), endDate: '2026-09-09' });
  const response = await buildShiftComparison(db, null, { ...config, shiftCollectionName: 'test-shift-alias' },
    request, date('2026-09-11'));
  assert.equal(response.days[0].shifts.length, 1);
  const period = response.days[0].shifts[0].period;
  assert.equal(period.end, '2026-09-08T17:00:00.000-05:00');
  assert.equal(period.rows[0].metrics.performance.efficiency.percentage, '1.67');
  assert.equal(period.rows[0].metrics.performance.throughput.percentage, '66.67');
  assert.equal(response.days[0].allDay.rows[0].metrics.performance.efficiency.percentage, '1.67');
  assert.ok(queries.some(query => query.$and?.some(clause =>
    clause.$or?.some(branch => branch['shift.id']?.$in.includes(1)))));
});
