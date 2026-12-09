const { createHash } = require('node:crypto');
const defaults = require('../defaults');
const { cloneDefaultDocuments } = require('../defaults/utils');
const { initializeAlarms } = require('./initializeAlarms');

const SETUP_DOCUMENT_KEYS = ['machine', 'item', 'operator', 'shift', 'user'];
const DEFAULT_DOCUMENT_KEYS = ['machine', 'item', 'status', 'operator', 'shift', 'user'];
const defaultUsernames = defaults.user.map(user => user.local.username.toLowerCase());
const defaultUsernamePatterns = defaultUsernames.map(username => new RegExp(`^${username}$`, 'i'));

function isDefaultUsername(username) {
  return typeof username === 'string' && defaultUsernames.includes(username.trim().toLowerCase());
}

function siteUserFilter() {
  return { 'local.username': { $type: 'string', $ne: '', $nin: defaultUsernamePatterns } };
}

const DEFAULT_COLLECTION_NAMES = Object.freeze({
  machineCollectionName: 'config-machine',
  itemCollectionName: 'config-item',
  statusCollectionName: 'config-status',
  operatorCollectionName: 'config-operator',
  shiftCollectionName: 'config-shift',
  userCollectionName: 'config-user',
  alarmCollectionName: 'config-alarm',
  maintenanceShiftCollectionName: 'config-shift-maintenance',
  faultCollectionName: 'config-fault' // Read-only source for legacy alarm migration.
});

async function ensureCollection(db, name) {
  if (!(await db.listCollections({ name }).hasNext())) {
    try { await db.createCollection(name); }
    catch (error) {
      // Another process may have created it after the existence check.
      if (error.code !== 48 && error.codeName !== 'NamespaceExists') throw error;
    }
  }
  return db.collection(name);
}

function collectionNames(config) {
  const names = Object.fromEntries(Object.entries(DEFAULT_COLLECTION_NAMES)
    .map(([key, fallback]) => [key, config[key] ?? fallback]));
  for (const name of Object.values(names)) {
    if (typeof name !== 'string' || !/^config-[a-z0-9][a-z0-9-]*$/.test(name)) {
      throw new Error('Configuration collection names must start with config- and contain only lowercase letters, numbers and hyphens');
    }
  }
  if (new Set(Object.values(names)).size !== Object.keys(names).length) {
    throw new Error('Configuration collection names must be distinct');
  }
  return names;
}

async function findEmptyCollections(db, config, keys, ignoreDefaultUsers = false) {
  const names = collectionNames(config);
  const collections = keys.map(key => names[`${key}CollectionName`]);
  const documents = await Promise.all(collections.map(name => db.collection(name).findOne(
    ignoreDefaultUsers && name === names.userCollectionName ? siteUserFilter() : {},
    { projection: { _id: 1 } }
  )));
  return collections.filter((_, index) => documents[index] === null);
}

function emptySetupCollections(db, config = {}) {
  return findEmptyCollections(db, config, SETUP_DOCUMENT_KEYS, true);
}

function emptyDefaultCollections(db, config = {}, { ignoreDefaultUsers = false } = {}) {
  // Maintenance shifts have no defaults, and legacy faults are a migration source.
  return findEmptyCollections(db, config, [...DEFAULT_DOCUMENT_KEYS, 'alarm'], ignoreDefaultUsers);
}

async function ensureDefaultUsers(db, config = {}) {
  const { ObjectId } = require('mongodb');
  const collection = await ensureCollection(db, collectionNames(config).userCollectionName);
  for (const [index, document] of cloneDefaultDocuments(defaults.user).entries()) {
    const username = document.local.username;
    const identity = { 'local.username': defaultUsernamePatterns[index] };
    const existing = await collection.findOne(identity, { projection: { permissions: 1, role: 1 } });
    if (existing) {
      if (username !== 'root' && existing.permissions?.level === 0 && existing.role !== 'root') {
        await collection.updateOne({ ...identity, _id: existing._id, 'permissions.level': 0 },
          { $set: { role: 'root' } });
      }
      continue;
    }

    // Use a stable ID so concurrent server starts cannot insert duplicate built-ins.
    const key = createHash('sha256').update(`chitrac-default-user:${username}`).digest('hex').slice(0, 24);
    await collection.updateOne({ _id: new ObjectId(key) }, { $setOnInsert: document }, { upsert: true });
  }
}

// Pure database initialization shared by first-run setup and the standalone CLI.
// No server, logger connection, timers, runtime collections or preferences.
async function initializeConfigCollections(db, config = {}, { systemOnly = false, onResult = () => {}, onError } = {}) {
  const names = collectionNames(config);
  const results = [];
  async function initializeCollection(name, initialize) {
    let result;
    try { result = await initialize(); }
    catch (error) {
      // Web setup and the CLI fail fast. Callers may opt into per-collection reporting.
      if (!onError) throw error;
      onError(error, name);
      results.push({ collection: name, status: 'failed', error: error.message });
      return;
    }
    results.push(result);
    onResult(result);
  }
  const documentKeys = systemOnly ? DEFAULT_DOCUMENT_KEYS.filter(key => !SETUP_DOCUMENT_KEYS.includes(key)) : DEFAULT_DOCUMENT_KEYS;
  for (const key of documentKeys) {
    const name = names[`${key}CollectionName`];
    await initializeCollection(name, async () => {
      const collection = await ensureCollection(db, name);
      const count = await collection.estimatedDocumentCount();
      if (count > 0) return { collection: name, status: 'skipped', count };
      const documents = cloneDefaultDocuments(defaults[key]);
      if (documents.length) await collection.insertMany(documents);
      return { collection: name, status: 'seeded', count: documents.length };
    });
  }

  await initializeCollection(names.alarmCollectionName, async () => {
    await ensureCollection(db, names.alarmCollectionName);
    return initializeAlarms(db, names, defaults.alarm);
  });

  await initializeCollection(names.maintenanceShiftCollectionName, async () => {
    const maintenance = await ensureCollection(db, names.maintenanceShiftCollectionName);
    const count = await maintenance.estimatedDocumentCount();
    return { collection: names.maintenanceShiftCollectionName,
      status: count > 0 ? 'skipped' : 'empty', count };
  });
  return results;
}

module.exports = {
  collectionNames, emptySetupCollections, emptyDefaultCollections, initializeConfigCollections,
  ensureCollection, ensureDefaultUsers, isDefaultUsername, siteUserFilter, DEFAULT_COLLECTION_NAMES, SETUP_DOCUMENT_KEYS,
};
