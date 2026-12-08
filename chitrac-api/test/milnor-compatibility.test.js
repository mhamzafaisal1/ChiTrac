const assert = require('node:assert/strict');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const bcrypt = require('bcryptjs');
const express = require('express');
const jwt = require('jsonwebtoken');
const { Settings } = require('luxon');
const { MongoClient, ObjectId } = require('mongodb');
const config = require('../modules/config');
const { tokenHashInput } = require('../utils/apiTokenHash');

const range = '?start=2026-11-19T12:30:00Z&end=2026-11-19T14:15:00Z';
const fullRoute = '/api/milnor/alpha/analytics/daily-dashboard/full';
const aliases = [
  '/operator/new-id',
  '/machine/analytics/machines-summary-daily-cached' + range,
  '/alpha/sample/machineOverview?serial=90003',
  '/dashboard/analytics/daily/machine-oee',
  '/dashboard/analytics/daily/count-totals-cache',
  '/dashboard/analytics/daily/top-operators-cache',
  '/reports/analytics/operator-item-sessions-summary-cache' + range,
  '/reports/analytics/item-sessions-summary-daily-cache' + range,
  '/reports/analytics/machine-report-cache' + range,
  '/fault/analytics/fault-report-summary' + range,
  '/fault/analytics/fault-report-detailed' + range,
];

function mockDb(tokens) {
  function cursor(rows) {
    return {
      toArray: async () => rows,
      project() { return this; }, sort() { return this; }, limit() { return this; },
      async *[Symbol.asyncIterator]() { yield* rows; },
    };
  }
  return {
    collection(name) {
      return {
        find: () => cursor(name === config.operatorCollectionName ? [{ id: 123456 }] : []),
        aggregate: () => cursor([]),
        findOne: async query => name === 'auth-tokens' ? tokens.find(row => row.name === query.name) ?? null :
          name === config.stateTickerCollectionName ? { machine: { id: 90003, name: 'Folder' }, status: { id: 1 } } : null,
        createIndex: async () => 'test-index',
        dropIndex: async () => null,
        distinct: async () => [],
        countDocuments: async () => 0,
        updateOne: async () => ({ matchedCount: 1 }),
      };
    },
    listCollections: () => cursor([]),
  };
}

test('Milnor republishes the listed GET routes with the existing handler behavior and scoped access', async t => {
  const previous = { milnor: process.env.MILNOR, jwtSecret: config.jwtSecret,
    enableApiTokenCheck: config.enableApiTokenCheck, now: Settings.now };
  process.env.MILNOR = 'true';
  config.enableApiTokenCheck = true;
  config.jwtSecret = 'milnor-compatibility-test';
  Settings.now = () => Date.parse('2026-11-19T19:00:00Z');
  t.after(() => {
    if (previous.milnor === undefined) delete process.env.MILNOR;
    else process.env.MILNOR = previous.milnor;
    config.jwtSecret = previous.jwtSecret;
    config.enableApiTokenCheck = previous.enableApiTokenCheck;
    Settings.now = previous.now;
  });

  const createdBy = String(new ObjectId());
  const tokens = [];
  async function makeToken(name, allowedControllers) {
    const value = jwt.sign({ type: 'permanent', name, createdBy }, config.jwtSecret);
    tokens.push({ _id: new ObjectId(), name, createdBy, allowedControllers, isActive: true, hashedTokenVersion: 2,
      hashedToken: await bcrypt.hash(tokenHashInput(value, 2), 4) });
    return value;
  }
  const general = await makeToken('general', ['general']);
  const milnor = await makeToken('milnor', ['milnor']);

  const uri = process.env.MONGODB_TEST_URI;
  let db = mockDb(tokens);
  if (uri) {
    const client = await new MongoClient(uri).connect();
    db = client.db('chitrac_milnor_test_' + new ObjectId());
    const isolatedDb = db;
    t.after(async () => { try { await isolatedDb.dropDatabase(); } finally { await client.close(); } });
    await db.collection('auth-tokens').insertMany(tokens);
    await db.collection(config.operatorCollectionName).insertOne({ id: 123456, name: 'Test Operator' });
    const machine = { id: 90003, serial: 90003, name: 'Folder' };
    await db.collection(config.machineCollectionName).insertOne({ ...machine, active: true });
    await db.collection(config.stateTickerCollectionName).insertOne({ machine, status: { id: 1 } });
    const start = new Date('2026-11-19T12:00:00Z'), end = new Date('2026-11-19T14:00:00Z');
    const session = { machine, type: 1, timestamps: { start, end },
      metrics: { timers: { run: 7200, worked: 7200 }, totals: { timeCredit: 3600, counts: { valid: 2, misfeed: 0 } } } };
    await db.collection(config.machineSessionCollectionName).insertOne(session);
    await db.collection(config.operatorSessionCollectionName).insertOne({ ...session, operator: { id: 123456, name: 'Test Operator' } });
    await db.collection(config.countCollectionName).insertMany([
      { machine, operator: { id: 123456 }, item: { name: 'Towel' }, timestamps: { create: new Date('2026-11-19T12:10:00Z') } },
      { machine, operator: { id: 123456 }, item: { name: 'Towel' }, timestamps: { create: new Date('2026-11-19T13:10:00Z') } },
    ]);
  }

  const server = {
    db, config, logger: new Proxy({ error: console.error }, { get: (target, key) => target[key] || (() => {}) }),
    appRoot: { path: path.join(__dirname, '..') },
    passport: new (require('passport').Passport)(),
    xmlParser: require('../modules/xmlParser'), defaults: require('../defaults'), scheduledJobs: {}, cache: {},
  };
  const app = express();
  app.use(express.json());
  require('../routes').init(app, server);
  const listener = app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise(resolve => { listener.closeAllConnections(); listener.close(resolve); }));
  const request = (route, token, method = 'GET') => fetch('http://127.0.0.1:' + listener.address().port + route,
    { method, headers: token ? { Authorization: 'Bearer ' + token } : {} });

  for (const route of aliases) {
    const original = await request('/api' + route, general);
    const alias = await request('/api/milnor' + route, milnor);
    assert.equal(alias.status, 200, route + ' ' + await alias.clone().text());
    assert.equal(original.status, 200, route);
    assert.deepEqual(await alias.json(), await original.json(), route);
  }
  assert.deepEqual(await (await request('/api/milnor/operator/new-id', milnor)).json(), { id: 123457 });
  assert.equal((await request('/api/milnor/operator/new-id', general)).status, 403);
  assert.equal((await request('/api/milnor/operator/new-id')).status, 401);
  assert.equal((await request('/api/operator/config', milnor)).status, 403);
  assert.equal((await request('/api/milnor/operator/config', milnor)).status, 404);
  assert.equal((await request('/api/milnor/operator/new-id', milnor, 'POST')).status, 404);
  assert.equal((await request('/api/milnor/fault/analytics/fault-report-summary' + range + '&shiftId=bogus', milnor)).status, 400);
  assert.equal((await request('/api/milnor/reports/analytics/item-sessions-summary-daily-cache' + range + '&shiftId=' + new ObjectId(), milnor)).status, 404);
  assert.equal((await request(fullRoute, milnor)).status, 400);
  assert.equal((await request(fullRoute + range, general)).status, 403);

  const full = await request(fullRoute + range, milnor);
  assert.equal(full.status, 200, await full.clone().text());
  const data = await full.json();
  assert.deepEqual(Object.keys(data).sort(), ['dailyCounts', 'itemHourlyStack', 'machineOee', 'machineStatus',
    'plantwideMetrics', 'timeRange', 'topOperators'].sort());
  assert.deepEqual(data.timeRange, { start: '2026-11-19T12:30:00.000Z', end: '2026-11-19T14:15:00.000Z', total: '01:45:00' });
  assert.deepEqual(data.plantwideMetrics.map(row => row.hour), [6, 7, 8]);
  if (uri) {
    assert.deepEqual(data.itemHourlyStack.data, { hours: ['2026-11-19T13:00:00.000Z'], operators: { Towel: [1] } });
    assert.equal(data.machineStatus[0].runningMs, 5_400_000);
    assert.equal(data.topOperators[0].name, 'Test Operator');
    assert.equal(data.dailyCounts.find(row => row.date === '2026-11-19').count, 2);
  }
  assert.match(await (await request('/docs/api/milnor')).text(), /Milnor integration migration/);
});
