const timestampsSchema = require('../schemas/timestampsSchema');
const { sanitizeLogValue } = require('./logSanitizer');

const logFilters = {
  errors: { $and: [{ $or: [{ level: 'error' }, { 'request.status': { $gte: 400, $lt: 600 } }] }] },
  'tokenized-requests': {
    'authentication.result': 'verified',
    'authentication.tokenId': { $type: 'string' },
  },
};

function isServerLogFilter(value) {
  return typeof value === 'string' && Object.hasOwn(logFilters, value);
}

function serverLogQuery({ start, end, level, service, filter } = {}) {
  const query = {};
  if (start || end) {
    const range = {};
    if (start) range.$gte = timestampsSchema.utils.toDate(start);
    if (end) range.$lte = timestampsSchema.utils.toDate(end);
    // Keep the indexed range match before the mixed-format sort. A canonical
    // timestamp wins; a legacy timestamp is only used when it is absent/null.
    query.$or = [
      { 'timestamps.create': range },
      { 'timestamps.create': null, timestamp: range },
    ];
  }
  if (level) query.level = level;
  if (service) query.service = service === 'unknown' ? null : service;
  if (isServerLogFilter(filter)) Object.assign(query, logFilters[filter]);
  return query;
}

function formatServerLog(log) {
  const timestamp = log.timestamps?.create || log.timestamp;
  return sanitizeLogValue({
    _id: log._id,
    timestamps: log.timestamps?.create ? log.timestamps : timestampsSchema.utils.stampInit(timestamp),
    // Compatibility alias for existing log-viewer clients, not a stored field.
    timestamp,
    level: log.level || 'unknown', message: log.message || '', hostname: log.hostname || 'unknown',
    service: log.service ?? null,
    request: log.request, authentication: log.authentication,
    meta: log.request || log.authentication ? {
      ...(log.meta && typeof log.meta === 'object' ? log.meta : {}),
      ...(log.request ? { request: log.request } : {}),
      ...(log.authentication ? { authentication: log.authentication } : {}),
    } : log.meta,
  });
}

async function fetchServerLogs(logDb, options = {}) {
  const { limit = 100, skip = 0 } = options;
  const logs = await logDb.collection('api-http').aggregate([
    { $match: serverLogQuery(options) },
    { $addFields: { _logTimestamp: { $ifNull: ['$timestamps.create', '$timestamp'] } } },
    { $sort: { _logTimestamp: -1, _id: -1 } },
    { $skip: skip }, { $limit: limit },
    { $project: { _logTimestamp: 0 } },
  ], { allowDiskUse: true }).toArray();
  return logs.map(formatServerLog);
}

async function getServerLogsCount(logDb, options = {}) {
  return logDb.collection('api-http').countDocuments(serverLogQuery(options));
}

module.exports = { fetchServerLogs, getServerLogsCount, serverLogQuery, formatServerLog, isServerLogFilter };
