const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const bcrypt = require('bcryptjs');
const express = require('express');
const { applyCustomSetup, readPendingSetup, readWizard } = require('../modules/customConfigurationSetup');
const { startForConfigurationState } = require('../modules/startupMode');
const createInitController = require('../controllers/init');
const { userPermissionsLevels } = require('../modules/config');
const defaults = require('../defaults');

function memoryDb(initial = {}) {
  const records = new Map(Object.entries(initial));
  const db = {
    records, failCollection: null,
    listCollections: ({ name }) => ({ hasNext: async () => records.has(name) }),
    async createCollection(name) { records.set(name, []); },
    collection(name) {
      return {
        async findOne(filter) {
          let rows = records.get(name) || [];
          const username = filter['local.username'];
          if (username?.$nin) rows = rows.filter(row => row.local?.username &&
            !username.$nin.some(pattern => pattern.test(row.local.username)));
          if (filter._id?.$nin) return rows.find(row => !filter._id.$nin.some(id => String(id) === String(row._id))) ?? null;
          if (filter._id) return rows.find(row => row._id === filter._id) ?? null;
          return rows[0] ?? null;
        },
        find: () => ({ toArray: async () => records.get(name) ?? [] }),
        async insertOne(doc) { records.set(name, [...(records.get(name) || []), doc]); },
        async deleteOne({ _id }) { records.set(name, (records.get(name) || []).filter(row => row._id !== _id)); },
        async createIndex() {},
        async bulkWrite(operations) {
          const rows = records.get(name);
          for (const { updateOne: { filter, update } } of operations) {
            if (!rows.some(row => String(row._id) === String(filter._id))) rows.push({ _id: filter._id, ...update.$setOnInsert });
            if (db.failCollection === name) throw new Error('Simulated partial database write');
          }
        }
      };
    },
  };
  return db;
}

const config = { userPermissionsLevels };
const siteUser = { username: 'site-user', role: userPermissionsLevels[1], active: true, password: 'local7' };

test('setup requires five-digit machine serials and accepts a machine without a type', async () => {
  const db = memoryDb();
  const { templates } = await readWizard(db, config);
  templates.user = [{ ...siteUser }];
  const machine = templates.machine[0];
  const serial = machine.id;
  delete machine.type;
  machine.id = 9999;
  await assert.rejects(applyCustomSetup(db, config, templates, false), { step: 'machine' });
  assert.equal(db.records.size, 0);

  machine.id = serial;
  await applyCustomSetup(db, config, templates, false);
  const saved = db.records.get('config-machine').find(row => row.id === serial);
  assert.equal(saved.type, undefined);
});

test('loads only safe browser templates and applies them without changing a populated collection', async () => {
  const siteItems = [{ id: 1234, name: 'Site item' }];
  const db = memoryDb({ 'config-item': siteItems });
  const wizard = await readWizard(db, config);
  assert.deepEqual(wizard.configured, ['item']);
  assert.equal(wizard.pending, false);
  assert.equal(wizard.templates.item, undefined);
  assert.deepEqual(wizard.existing.item, siteItems);
  assert.equal(wizard.existing.user, undefined);
  assert.equal(wizard.templates.user, undefined);
  wizard.templates.user = [{ ...siteUser }];
  assert.deepEqual([...db.records.keys()], ['config-item']);
  wizard.templates.item = [{ id: 20, name: 'Ignore changes to existing collection' }];
  await applyCustomSetup(db, config, wizard.templates, false);
  assert.deepEqual(db.records.get('config-item'), [{ id: 1234, name: 'Site item' }]);
  assert.equal(db.records.get('config-machine').length, wizard.templates.machine.length);
  assert.equal(db.records.get('config-shift').length, wizard.templates.shift.length);
  assert.ok(db.records.get('config-shift')[0].timestamps.start instanceof Date);
  assert.ok(db.records.get('config-alarm').length);
  assert.ok(db.records.get('config-status').length);
  const [user] = db.records.get('config-user');
  assert.equal(user.permissions.level, 1);
  assert.ok(await bcrypt.compare(siteUser.password, user.local.password));
  assert.deepEqual(db.records.get('config-operator').find(operator => operator.id === 0).name, defaults.operator.find(operator => operator.id === 0).name);
  assert.equal(await readPendingSetup(db), null);
});

test('rejects an invalid draft before writes and resumes a partial write with the same document IDs', async () => {
  const db = memoryDb();
  const { templates } = await readWizard(db, config);
  templates.user = [{ ...siteUser }];
  templates.user[0].password = 'short';
  await assert.rejects(applyCustomSetup(db, config, templates, false), { step: 'user' });
  templates.user[0].password = 'x'.repeat(65);
  await assert.rejects(applyCustomSetup(db, config, templates, false), { step: 'user' });
  assert.equal(db.records.size, 0);
  const password = 'local7';
  templates.user[0].password = password;
  db.records.set('config-user', [{ _id: 'built-in-root', local: { username: 'root' }, permissions: { level: 0 } }]);
  db.failCollection = 'config-status';
  await assert.rejects(applyCustomSetup(db, config, templates, false), /partial database write/);
  const plan = await readPendingSetup(db);
  assert.ok(plan);
  assert.doesNotMatch(JSON.stringify(plan), new RegExp(password));
  const wizard = await readWizard(db, config);
  assert.equal(wizard.pending, true);
  assert.deepEqual(wizard.existing, {});
  assert.equal(wizard.planCounts.user, 1);
  assert.deepEqual(wizard.templates, {});
  assert.doesNotMatch(JSON.stringify(wizard), /password/i);
  const [status] = db.records.get('config-status');
  db.failCollection = null;
  await applyCustomSetup(db, config, undefined, true);
  assert.equal(db.records.get('config-status')[0]._id, status._id);
  assert.equal(db.records.get('config-status').length, plan.collections.find(entry => entry.name === 'config-status').documents.length);
  assert.ok(await bcrypt.compare(password, db.records.get('config-user').find(row => row.local.username === siteUser.username).local.password));
  assert.equal(await readPendingSetup(db), null);
});

test('rejects invalid operator identities and reserved built-in usernames', async () => {
  const db = memoryDb();
  const { templates } = await readWizard(db, config);
  templates.user = [{ ...siteUser }];
  const reserved = templates.operator.find(operator => operator.id === 0);
  const actualName = reserved.name;
  reserved.name = { first: 'Site', surname: 'Operator' };
  await assert.rejects(applyCustomSetup(db, config, templates, false), /ID 0 is reserved/);
  reserved.id = 5;
  await assert.rejects(applyCustomSetup(db, config, templates, false), /Operator IDs must be at least 100000/);
  reserved.id = 0;
  reserved.name = actualName;
  templates.user[0].username = 'ROOT';
  await assert.rejects(applyCustomSetup(db, config, templates, false), /username is reserved/);
  assert.equal(db.records.size, 0);
});

test('startup stays in setup while a saved setup plan is pending', async () => {
  const db = memoryDb();
  await db.collection('system-setup-job').insertOne({ _id: 'custom-configuration' });
  assert.equal(await startForConfigurationState({
    db, config, findEmptyCollections: async () => [], hasPendingSetup: readPendingSetup,
    seedDefaultUsers: async () => {},
    seedSystemCollections: async () => assert.fail('Pending setup owns the system collection writes'),
    startSetup: async () => {}, startNormal: async () => assert.fail('Pending setup must stay in setup mode'),
  }), 'setup');
});

test('wizard shows saved shift times and only safe fields for existing users', async () => {
  const db = memoryDb({
    'config-shift': [{ id: 1, name: 'Day', timestamps: {
      start: '2026-12-09T14:00:00Z', end: '2026-12-09T22:00:00Z',
    } }],
    'config-user': [
      { active: true, local: { username: 'site-root' }, permissions: { level: 0 } },
      { active: true, local: { username: 'hfaisal' }, permissions: { level: 3 } },
      { active: true, local: { username: 'site-user', password: 'hashed-value' }, permissions: { level: 1 }, token: 'private-token' },
    ],
  });
  const wizard = await readWizard(db, config);
  assert.deepEqual(wizard.configured, ['shift', 'user']);
  assert.deepEqual(wizard.existing.shift[0].startTime, { hour: 8, minute: 0 });
  assert.deepEqual(wizard.existing.shift[0].breaks, []);
  assert.deepEqual(wizard.existing.user, [{ username: 'site-user', role: userPermissionsLevels[1], active: true }]);
  assert.doesNotMatch(JSON.stringify(wizard.existing), /hashed-value|private-token/);
});

test('resumes an older built-in-only plan without duplicating root or leaving setup stuck', async () => {
  const existingRoot = { _id: 'built-in-root', local: { username: 'root' }, permissions: { level: 0 } };
  const db = memoryDb({
    'config-machine': [{}], 'config-item': [{}], 'config-operator': [{}], 'config-shift': [{}],
    'config-status': [{}], 'config-alarm': [{}], 'config-user': [existingRoot],
    'system-setup-job': [{ _id: 'custom-configuration', collections: [{
      name: 'config-user', documents: [{ _id: 'old-planned-root', local: { username: 'root' } }],
    }] }],
  });
  assert.equal(await applyCustomSetup(db, config, undefined, true), 'setup');
  assert.deepEqual(db.records.get('config-user'), [existingRoot]);
  assert.equal(await readPendingSetup(db), null);
});

test('custom setup opens without a code and rejects cross-origin browser writes', async t => {
  const app = express();
  const db = memoryDb();
  app.use('/api/init', createInitController({ db, config, logger: console }, () => {}));
  const listener = app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise(resolve => listener.close(resolve)));
  const post = (path, headers = {}) => fetch(`http://127.0.0.1:${listener.address().port}/api/init/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}',
  });
  assert.equal((await post('wizard/open')).status, 200);
  assert.equal((await post('wizard/apply', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await post('defaults', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await post('wizard/apply')).status, 422);
  assert.equal(db.records.size, 0);
});
