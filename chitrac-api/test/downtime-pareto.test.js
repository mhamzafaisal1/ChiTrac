const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const downtimeRoutes = require('../controllers/downtime');
const {
  downtimeCategory,
  getMachineDowntimeSummariesBySerial,
  getMachineFaultSummariesBySerial,
} = require('../utils/faultTimeSummary');
const { buildDowntimeParetoPayload, buildMachineSummaryFromDailyCache } = require('../utils/machineDashboardCache');

const at = minutes => new Date(Date.UTC(2025, 10, 25, 15, 0) + minutes * 60000);
const config = { machineSessionCollectionName: 'session-machine' };
const fakeDb = sessions => ({
  collection: () => ({ find: () => ({ project: () => ({ sort: () => ({ toArray: async () => sessions }) }) }) }),
});
const session = (code, name, start, end) => ({
  machine: { serial: 90050 },
  startState: { status: { code, name } },
  timestamps: { start: at(start), end: at(end), update: at(end) },
});

const sessions = [
  session(2110, 'LR Estop', 0, 10),
  session(0, 'Paused', 10, 25),
  session(-1, 'Offline', 25, 40),
  session(1, 'Running', 40, 60),
];

test('downtimeCategory maps status codes', () => {
  assert.equal(downtimeCategory(0), 'paused');
  assert.equal(downtimeCategory(-1), 'offline');
  assert.equal(downtimeCategory(2110), 'fault');
  assert.equal(downtimeCategory(1), null);
  assert.equal(downtimeCategory(undefined), null);
});

test('downtime summaries include fault, paused and offline, never running', async () => {
  const rows = (await getMachineDowntimeSummariesBySerial(fakeDb(sessions), config, [90050], at(0), at(60))).get(90050);
  const byCategory = Object.fromEntries(rows.map(row => [row.category, row.totalDurationSeconds]));
  assert.deepEqual(byCategory, { fault: 600, paused: 900, offline: 900 });
});

test('fault summaries stay fault-only (offline is not a fault)', async () => {
  const rows = (await getMachineFaultSummariesBySerial(fakeDb(sessions), config, [90050], at(0), at(60))).get(90050);
  assert.deepEqual(rows.map(row => row.code), [2110]);
});

test('pareto payload totals each category', async () => {
  const rows = (await getMachineDowntimeSummariesBySerial(fakeDb(sessions), config, [90050], at(0), at(60))).get(90050);
  const payload = buildDowntimeParetoPayload(rows);
  assert.equal(payload.totalDurationSeconds, 2400);
  assert.equal(payload.categories.paused.totalDurationSeconds, 900);
  assert.equal(payload.categories.fault.totalCount, 1);
  assert.equal(payload.summaries.length, 3);
});

test('the Pareto API includes historical machines and honors a requested serial', async (t) => {
  const retiredMachine = {
    ...session(0, 'Paused', 10, 25),
    machine: { serial: '90051', name: 'Retired Washer' },
  };
  const db = {
    collection(name) {
      assert.equal(name, config.machineSessionCollectionName);
      return {
        find({ $and: filters }) {
          const serials = filters.flatMap(filter => filter.$or || [])
            .find(term => term['machine.serial'])?.['machine.serial'].$in;
          const matches = [sessions[0], retiredMachine].filter(row => !serials || serials.includes(row.machine.serial));
          return { project: () => ({ sort: () => ({ toArray: async () => matches }) }) };
        },
      };
    },
  };
  const app = express();
  app.use('/api/downtime', downtimeRoutes({ db, config, logger: console }));
  const listener = await new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => listener.close(resolve)));

  const url = new URL('/api/downtime/analytics/summary', `http://127.0.0.1:${listener.address().port}`);
  url.search = new URLSearchParams({ start: at(0).toISOString(), end: at(60).toISOString() });
  const fetchSummaries = async () => {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    return (await response.json()).summaries;
  };

  const rows = await fetchSummaries();
  assert.deepEqual(rows.map(row => row.machineSerial), [90051, 90050]);
  assert.equal(rows[0].machineName, 'Retired Washer');
  assert.equal(rows[0].totalDurationSeconds, 900);
  url.searchParams.set('serial', '90050');
  assert.deepEqual((await fetchSummaries()).map(row => row.machineSerial), [90050]);
});

test('dashboard Today cache and production API exclude off-shift pauses and breaks', async (t) => {
  const { ObjectId } = require('mongodb');
  const shiftId = new ObjectId();
  const shift = {
    _id: shiftId, activeDays: [2],
    timestamps: { start: at(10), end: at(40) },
    breaks: [{ timestamps: { start: at(20), end: at(26) } }],
  };
  const otherShift = { activeDays: [2], timestamps: { start: at(50), end: at(55) } };
  const pause = (start, end) => session(0, 'System_Paused', start, end);
  const records = [
    pause(0, 8), pause(9, 10), pause(9, 11),
    pause(19, 27), pause(21, 25), pause(39, 42), pause(51, 52),
    session(2110, 'LR Estop', 29, 30),
  ];
  const testConfig = {
    ...config,
    shiftCollectionName: 'pareto-config-shift',
    machineCollectionName: 'pareto-config-machine',
    stateTickerCollectionName: 'pareto-state-ticker',
    totalsDailyCollectionName: 'pareto-totals-daily',
  };
  const db = {
    collection(name) {
      const collectionRows = {
        [testConfig.shiftCollectionName]: [shift, otherShift],
        [testConfig.machineCollectionName]: [{ id: 90050, name: 'Test machine' }],
        [testConfig.totalsDailyCollectionName]: [{
          machine: { id: 90050, name: 'Test machine' },
          totals: { pausedTimeMs: 300000, faultTimeMs: 60000 },
        }],
        [testConfig.machineSessionCollectionName]: records,
      };
      return {
        find: () => ({
          project() { return this; },
          sort() { return this; },
          toArray: async () => collectionRows[name] || [],
        }),
        findOne: async ({ _id }) => shiftId.equals(_id) ? shift : null,
      };
    },
  };

  const cache = await buildMachineSummaryFromDailyCache(db, null, testConfig, { start: at(0), end: at(60) });
  const row = cache.data.find((machine) => machine.machine.serial === 90050);
  assert.equal(row.metrics.pausedTime.total, 300000);
  assert.deepEqual(row.downtimePareto.categories.paused, { totalDurationSeconds: 300, totalCount: 4 });
  assert.equal(row.downtimePareto.categories.fault.totalDurationSeconds, 60);

  const app = express();
  app.use('/api/downtime', downtimeRoutes({ db, config: testConfig, logger: console }));
  const listener = await new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => listener.close(resolve)));
  const url = new URL('/api/downtime/analytics/summary', `http://127.0.0.1:${listener.address().port}`);
  url.search = new URLSearchParams({ start: at(0).toISOString(), end: at(60).toISOString(), serial: '90050' });
  const fetchPaused = async () => {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    return (await response.json()).categories.paused;
  };
  assert.deepEqual(await fetchPaused(), { totalDurationSeconds: 1620, totalCount: 7 });
  url.searchParams.set('productionOnly', 'true');
  assert.deepEqual(await fetchPaused(), row.downtimePareto.categories.paused);
  url.searchParams.set('shiftId', String(shiftId));
  assert.deepEqual(await fetchPaused(), { totalDurationSeconds: 240, totalCount: 3 });
});

test('production windows carry overnight shifts across midnight without double-counting overlap', () => {
  const { buildProductionSessionWindows, durationInWindows } = require('../utils/shiftWindows');
  const date = (iso) => new Date(iso);
  const shift = {
    activeDays: [2],
    timestamps: { start: date('2025-11-25T22:00:00-06:00'), end: date('2025-11-26T06:00:00-06:00') },
    breaks: [{ startTime: { hour: 0, minute: 15 }, endTime: { hour: 0, minute: 30 } }],
  };
  const start = date('2025-11-26T00:00:00-06:00');
  const end = date('2025-11-26T01:00:00-06:00');
  assert.equal(durationInWindows(start, end, buildProductionSessionWindows([shift, shift], start, end)), 45 * 60000);
  assert.deepEqual(buildProductionSessionWindows([shift], date('2025-11-26T07:00:00-06:00'), date('2025-11-26T08:00:00-06:00')), []);
  assert.equal(buildProductionSessionWindows([], start, end), undefined);
});

test('production Pareto clips open sessions, overnight idle time and gaps across all machines', async () => {
  const { buildProductionSessionWindows } = require('../utils/shiftWindows');
  const shift = (start, end) => ({ activeDays: [2], timestamps: { start: at(start), end: at(end) } });
  const shifts = [{ ...shift(10, 40), breaks: [shift(20, 25)] }, shift(50, 55)];
  const open = session(2110, 'Jam', 45, 59);
  open.timestamps.end = null;
  open.machine.serial = 90051;
  const records = [
    session(0, 'System_Paused', -540, 12), session(0, 'Paused', 19, 26),
    session(-1, 'Offline', 40, 50), session(-1, 'Offline', 54, 59), open
  ];
  const summarize = windows => getMachineDowntimeSummariesBySerial(
    fakeDb(records), config, null, at(0), at(60), { shiftWindows: windows }
  );
  const bySerial = await summarize(buildProductionSessionWindows(shifts, at(0), at(60)));
  const payload = buildDowntimeParetoPayload([...bySerial.values()].flat());
  assert.deepEqual(payload.categories.paused, { totalDurationSeconds: 240, totalCount: 2 });
  assert.deepEqual(payload.categories.offline, { totalDurationSeconds: 60, totalCount: 1 });
  assert.deepEqual(payload.categories.fault, { totalDurationSeconds: 300, totalCount: 1 });
  for (const schedule of [[shift(65, 90)], [{ ...shift(10, 40), activeDays: [7] }], [{}]]) {
    assert.equal((await summarize(buildProductionSessionWindows(schedule, at(0), at(60)))).size, 0);
  }
});
