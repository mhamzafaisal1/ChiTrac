const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const addErrors = require('ajv-errors');
const bcrypt = require('bcryptjs');
const { DateTime } = require('luxon');
const { ObjectId } = require('mongodb');
const defaults = require('../defaults');
const { cloneDefaultDocuments } = require('../defaults/utils');
const { stampInit, stampInactive } = require('../schemas/timestampsSchema').utils;
const { SYSTEM_TIMEZONE } = require('../utils/time');
const { collectionNames, emptySetupCollections, emptyDefaultCollections, ensureCollection, SETUP_DOCUMENT_KEYS: steps } = require('./initializeConfigCollections');
const { getTimeComponentsFromTimestamp } = require('../utils/shiftTimeComponents');
const { isValidPasswordLength, passwordLengthError } = require('./passwordPolicy');
const { MIN_MACHINE_SERIAL } = require('../schemas/machine');

const existingFields = {
  machine: ['id', 'name', 'ipAddress', 'lanes', 'stations', 'type', 'polled', 'simulated', 'active'],
  item: ['id', 'name', 'standard', 'active', 'photo'],
  operator: ['id', 'code', 'name', 'active'],
  shift: ['id', 'name', 'active', 'activeDays', 'startTime', 'endTime', 'timestamps.start', 'timestamps.end',
    'breaks.active', 'breaks.startTime', 'breaks.endTime', 'breaks.timestamps.start', 'breaks.timestamps.end'],
  user: ['local.username', 'permissions.level', 'active'],
};
const setupUsernames = ['hfaisal', 'rivaniszyn', 'root'];
const setupUsers = new Map(defaults.user.filter(user => setupUsernames.includes(user.local.username))
  .map(user => [user.local.username, user]));
const reservedOperator = defaults.operator.find(operator => operator.id === 0);
const jobCollection = 'system-setup-job';
const jobId = 'custom-configuration';
const ajv = new Ajv({ allErrors: true, useDefaults: true });
addFormats(ajv);
addErrors(ajv);
const schemas = {
  machine: require('../schemas/machine').schema,
  item: require('../schemas/itemCrudSchema'),
  operator: require('../schemas/operator').schema,
  shift: require('../schemas/shift').schema,
};
const validators = Object.fromEntries(Object.entries(schemas).map(([key, schema]) => [key, ajv.compile(schema)]));

class SetupInputError extends Error {
  constructor(message, step) {
    super(message);
    this.step = step;
  }
}

function readPendingSetup(db) {
  return db.collection(jobCollection).findOne({ _id: jobId });
}

function shiftTemplate(row) {
  const { timestamps, breaks, ...fields } = row;
  return {
    ...fields,
    startTime: getTimeComponentsFromTimestamp(timestamps?.start) ?? fields.startTime,
    endTime: getTimeComponentsFromTimestamp(timestamps?.end) ?? fields.endTime,
    breaks: (Array.isArray(breaks) ? breaks : []).map(entry => ({
      active: entry.active !== false,
      startTime: getTimeComponentsFromTimestamp(entry.timestamps?.start) ?? entry.startTime,
      endTime: getTimeComponentsFromTimestamp(entry.timestamps?.end) ?? entry.endTime,
    })),
  };
}

async function readExistingRows(db, name, step, roles) {
  const projection = Object.fromEntries(existingFields[step].map(field => [field, 1]));
  const rows = await db.collection(name).find({}, { projection }).toArray();
  if (step === 'shift') return rows.map(shiftTemplate);
  if (step === 'user') return rows.map(user => ({
    username: user.local?.username ?? user.username,
    role: roles[user.permissions?.level] ?? 'Unknown',
    active: user.active !== false,
  }));
  return rows;
}

async function readWizard(db, config) {
  const names = collectionNames(config);
  const [empty, pending] = await Promise.all([emptySetupCollections(db, config), readPendingSetup(db)]);
  const roles = config.userPermissionsLevels;
  const templates = {};
  const existing = {};
  const configured = [];
  const planCounts = {};
  for (const step of steps) {
    const name = names[`${step}CollectionName`];
    if (pending) {
      const saved = pending.collections.find(collection => collection.name === name);
      if (saved) planCounts[step] = saved.documents.length;
      else configured.push(step);
      continue;
    }
    if (!empty.includes(name)) {
      configured.push(step);
      existing[step] = await readExistingRows(db, name, step, roles);
      continue;
    }
    if (step === 'user') {
      templates.user = [...setupUsers.values()].map(user => ({
        username: user.local.username,
        role: roles[user.permissions.level],
        active: user.active !== false,
        usesDefaultPassword: true,
      }));
      continue;
    }
    const rows = cloneDefaultDocuments(defaults[step]);
    templates[step] = step === 'shift' ? rows.map(shiftTemplate) : rows.map(({ timestamps, ...row }) => row);
  }
  return { configured, templates, existing, roles, pending: Boolean(pending), planCounts };
}

function timestampFields(active, now) {
  const timestamps = stampInit(now);
  return active ? timestamps : stampInactive(timestamps, now);
}

function minuteOfDay(value) {
  if (!Number.isInteger(value?.hour) || value.hour < 0 || value.hour > 23 ||
      !Number.isInteger(value?.minute) || value.minute < 0 || value.minute > 59) {
    throw new Error('Enter valid start and end times.');
  }
  return value.hour * 60 + value.minute;
}

function timeRange(row, now) {
  const start = minuteOfDay(row.startTime);
  const end = minuteOfDay(row.endTime);
  if (start >= end) throw new Error('Start time must be before end time.');
  const day = DateTime.fromJSDate(now, { zone: SYSTEM_TIMEZONE });
  const asDate = minutes => day.set({ hour: Math.floor(minutes / 60), minute: minutes % 60, second: 0, millisecond: 0 }).toJSDate();
  return { start, end, timestamps: {
    ...timestampFields(row.active !== false, now), start: asDate(start), end: asDate(end),
  } };
}

function shiftDocument(row, now) {
  const range = timeRange(row, now);
  if (!Array.isArray(row.activeDays) || !row.activeDays.length ||
      row.activeDays.some(day => !Number.isInteger(day) || day < 1 || day > 7)) {
    throw new Error('Select at least one valid day.');
  }
  if (!Array.isArray(row.breaks) || row.breaks.length > 30) throw new Error('Enter up to 30 breaks.');
  const breaks = row.breaks.map(entry => ({ entry, ...timeRange(entry, now) })).sort((a, b) => a.start - b.start);
  for (const [index, item] of breaks.entries()) {
    if (item.start < range.start || item.end > range.end || (index && item.start < breaks[index - 1].end)) {
      throw new Error('Breaks must stay within the shift and cannot overlap.');
    }
  }
  return {
    id: row.id, name: row.name, active: row.active,
    activeDays: [...new Set(row.activeDays)].sort((a, b) => a - b),
    timestamps: range.timestamps, shiftTime: (range.end - range.start) * 60000,
    breaks: breaks.map(({ entry, start, end, timestamps }) => ({
      active: entry.active !== false, timestamps, breakTime: (end - start) * 60000,
    })),
  };
}

function configDocument(step, row, now) {
  const names = typeof row.name === 'string' ? row.name.trim() : row.name;
  if (!Number.isSafeInteger(row.id) || row.id < 0) throw new Error('Enter a valid numeric ID.');
  if (step === 'operator' && row.id === 0) {
    if (names?.first !== reservedOperator.name.first || names?.surname !== reservedOperator.name.surname) {
      throw new Error('ID 0 is reserved for the bundled None entered operator.');
    }
    return { ...cloneDefaultDocuments([reservedOperator])[0], timestamps: timestampFields(reservedOperator.active, now) };
  }
  if (step === 'operator' && row.id < 100000) throw new Error('Operator IDs must be at least 100000.');
  if (step === 'machine' && row.id < MIN_MACHINE_SERIAL) throw new Error('Enter a machine serial number with at least five digits.');
  if (row.id < 1) throw new Error('Enter a valid numeric ID.');
  if (typeof row.active !== 'boolean') throw new Error('Select whether this record is active.');
  if (step !== 'operator' && (typeof names !== 'string' || !names || names.length > 150)) throw new Error('Enter a name up to 150 characters.');
  let doc = { ...row, name: names, timestamps: timestampFields(row.active, now) };
  if (step === 'operator' && typeof names === 'string') {
    if (!names) throw new Error('Enter an operator name.');
    const [first, ...rest] = names.split(/\s+/);
    doc.name = { first, surname: rest.join(' ') };
  }
  if (step === 'shift') doc = shiftDocument({ ...row, name: names }, now);
  const validate = validators[step];
  if (!validate(doc)) throw new Error(ajv.errorsText(validate.errors));
  if (step === 'machine' && [...doc.lanes, ...doc.stations].some(address => address < 1)) throw new Error('Machine addresses must be positive.');
  return doc;
}

function userDocument(row, roles, now) {
  const username = typeof row.username === 'string' ? row.username.trim() : '';
  const email = typeof row.email === 'string' ? row.email.trim() : '';
  const level = roles.indexOf(row.role);
  if (username.length < 4 || username.length > 100) throw new Error('Enter a username between 4 and 100 characters.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
  if (row.usesDefaultPassword === true) {
    if (!setupUsers.has(username)) throw new Error('Only bundled setup accounts can use a default password.');
    if (row.password) throw new Error('Choose either the default password or a new password.');
  } else if (!isValidPasswordLength(row.password)) {
    throw new Error(passwordLengthError());
  }
  if (level < 0 || typeof row.active !== 'boolean') throw new Error('Select a role and account status.');
  return {
    local: { username }, email, role: roles[level], permissions: { level },
    groups: [], restrictions: [], active: row.active, timestamps: timestampFields(row.active, now),
  };
}

async function validateStep(step, rows, roles, now) {
  if (!Array.isArray(rows) || !rows.length || rows.length > (step === 'user' ? 50 : 1000)) {
    throw new SetupInputError(`Enter at least one record and no more than ${step === 'user' ? 50 : 1000}.`, step);
  }
  const seen = new Set();
  const machineNames = new Set();
  const machineIps = new Set();
  const dailyShifts = new Map();
  const docs = rows.map((row, index) => {
    try {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Enter a valid record.');
      const doc = step === 'user' ? userDocument(row, roles, now) : configDocument(step, row, now);
      const key = step === 'user' ? doc.local.username.toLowerCase() : doc.id;
      if (seen.has(key)) throw new Error(step === 'user' ? 'Usernames must be unique.' : 'IDs must be unique.');
      seen.add(key);
      if (step === 'machine') {
        const name = doc.name.toLowerCase();
        const { firstOctet, secondOctet, thirdOctet, fourthOctet } = doc.ipAddress;
        const ip = [firstOctet, secondOctet, thirdOctet, fourthOctet].join('.');
        if (machineNames.has(name) || machineIps.has(ip)) throw new Error('Machine names and IP addresses must be unique.');
        machineNames.add(name);
        machineIps.add(ip);
      }
      if (step === 'shift' && doc.active) {
        const { start, end } = doc.timestamps;
        for (const day of doc.activeDays) {
          const ranges = dailyShifts.get(day) || [];
          if (ranges.some(range => range.start < end && start < range.end)) {
            throw new Error('Active shifts cannot overlap on the same day.');
          }
          dailyShifts.set(day, [...ranges, { start, end }]);
        }
      }
      return { ...doc, _id: new ObjectId() };
    } catch (error) {
      throw new SetupInputError(`Row ${index + 1}. ${error.message}`, step);
    }
  });
  if (step === 'user') {
    if (!docs.some(doc => doc.active && doc.permissions.level === 0)) {
      throw new SetupInputError(`Create at least one active ${roles[0]} account.`, step);
    }
    // Hash serially to bound work. Only hashed credentials go into the stored setup plan.
    for (const [index, doc] of docs.entries()) {
      const row = rows[index];
      doc.local.password = row.usesDefaultPassword === true
        ? setupUsers.get(doc.local.username).local.password
        : await bcrypt.hash(row.password, 10);
    }
  }
  return docs;
}

async function buildSetupPlan(db, config, draft) {
  const names = collectionNames(config);
  const empty = new Set(await emptyDefaultCollections(db, config));
  if (!draft || typeof draft !== 'object' || Array.isArray(draft) || Object.keys(draft).some(key => !steps.includes(key))) {
    throw new SetupInputError('Submit the five setup steps for review.');
  }
  const collections = [];
  const now = new Date();
  for (const step of steps) {
    const name = names[`${step}CollectionName`];
    if (!empty.has(name)) continue;
    collections.push({ name, documents: await validateStep(step, draft[step], config.userPermissionsLevels, now) });
  }
  if (empty.has(names.statusCollectionName)) {
    collections.push({ name: names.statusCollectionName, documents: cloneDefaultDocuments(defaults.status).map(doc => ({ ...doc, _id: new ObjectId() })) });
  }
  if (empty.has(names.alarmCollectionName)) {
    collections.push({ name: names.alarmCollectionName, uniqueAlarmIds: true,
      documents: cloneDefaultDocuments(defaults.alarm).map(doc => ({ ...doc, _id: new ObjectId(), fault: true, stop: true })) });
  }
  return collections;
}

async function applyCustomSetup(db, config, draft, resume) {
  const jobs = db.collection(jobCollection);
  let job = await readPendingSetup(db);
  if (Boolean(job) !== resume) {
    throw new SetupInputError(job ? 'Setup is already in progress. Reopen the wizard to resume it.' : 'There is no setup to resume. Reopen the wizard.');
  }
  if (!job) {
    const collections = await buildSetupPlan(db, config, draft);
    job = { _id: jobId, collections, createdAt: new Date() };
    await jobs.insertOne(job);
  }
  for (const { name, documents, uniqueAlarmIds } of job.collections) {
    const target = await ensureCollection(db, name);
    // An unrelated writer may have added data since review. Never edit or merge into it.
    const outsideSetup = await target.findOne({ _id: { $nin: documents.map(doc => doc._id) } }, { projection: { _id: 1 } });
    if (outsideSetup) throw new Error(`Configuration changed during setup: ${name}`);
    if (uniqueAlarmIds) await target.createIndex({ id: 1 }, { unique: true });
    await target.bulkWrite(documents.map(({ _id, ...document }) => ({ updateOne: {
      filter: { _id }, update: { $setOnInsert: document }, upsert: true,
    } })));
  }
  const empty = await emptyDefaultCollections(db, config);
  if (empty.length) throw new Error(`Required collections still empty: ${empty.join(', ')}`);
  await jobs.deleteOne({ _id: jobId, createdAt: job.createdAt });
}

module.exports = { readWizard, readPendingSetup, applyCustomSetup, SetupInputError };
