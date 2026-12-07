const path = require("path");

// Load .env from the chitrac-api root (next to index.js), not process.cwd().
// Windows services often start with cwd = System32 or another folder, which
// would skip .env and leave connection strings / secrets unset.
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const hasHttpsEnabledEnv = Object.prototype.hasOwnProperty.call(process.env, 'HTTPS_ENABLED');
const defaultTheme = ['light', 'dark'].includes(process.env.DEFAULT_THEME) ? process.env.DEFAULT_THEME : 'dark';
const systemName = process.env.SYSTEM_NAME || 'ChiTrac';
const logLevel = process.env.LOG_LEVEL || 'info';
const httpsEnabled = process.env.HTTPS_ENABLED === 'true';
const defaultDatafeedServiceName = 'chitrac-datafeed-api.service';
// systemd unit restarted from Settings > Utilities. Only a plain unit name is accepted
// (no leading "-", spaces or paths), so the value can never act as a systemctl option.
function parseDatafeedServiceName(value) {
  const name = String(value || '').trim();
  if (!name) return defaultDatafeedServiceName;
  if (!/^[A-Za-z0-9_][A-Za-z0-9:_.@-]*$/.test(name)) {
    console.warn(`Ignoring invalid DATAFEED_SERVICE_NAME "${name}"; using ${defaultDatafeedServiceName}.`);
    return defaultDatafeedServiceName;
  }
  return name.endsWith('.service') ? name : `${name}.service`;
}
const datafeedServiceName = parseDatafeedServiceName(process.env.DATAFEED_SERVICE_NAME);
const defaultUserSessionExpirationHours = 48;
function parsePositiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
const userSessionExpirationHours = parsePositiveNumber(
  process.env.USER_SESSION_EXPIRATION_HOURS,
  defaultUserSessionExpirationHours
);
const passwordResetExpirationMinutes = parsePositiveNumber(
  process.env.PASSWORD_RESET_EXPIRATION_MINUTES,
  60
);
const userPermissionsLevels = [
  'Root',
  'SysAdmin',
  'Admin',
  'Manager',
  'Supervisor',
  'Employee',
  'Operator',
  'Guest'
];
const percentBreakpoints = {
  poor: 0,
  okay: 70,
  good: 90
};
const oePercentBreakpoints = {
  poor: 0,
  okay: 60,
  good: 80
};

module.exports = {
  nodeEnv: process.env.NODE_ENV,
  port: parseInt(process.env.PORT, 10) || 3000,

  // MongoDB (Main App) — full URI; database is the path (e.g. .../chitrac)
  mongo: {
    connectionString: process.env.MONGO_CONN_STRING,
  },

  // MongoDB (Winston Logging) — full URI; database is the path (e.g. .../chitrac-logging)
  mongoLog: {
    connectionString: process.env.MONGO_LOG_CONN_STRING,
  },

  // Collection names
  machineCollectionName: 'config-machine',
  operatorCollectionName: 'config-operator',
  itemCollectionName: 'config-item',
  faultCollectionName: 'config-fault', // Legacy migration source only; runtime configuration uses alarms.
  alarmCollectionName: 'config-alarm',
  statusCollectionName: 'config-status',
  userCollectionName: 'config-user',
  shiftCollectionName: 'config-shift',
  maintenanceShiftCollectionName: 'config-shift-maintenance',
  systemPreferencesCollectionName: 'preferences-system',
  userPreferencesCollectionName: 'preferences-user',
  stateTickerCollectionName: 'ticker-state',
  machineStateCollectionName: 'state-machine',
  operatorStateCollectionName: 'state-operator',
  countCollectionName: 'count',
  machineSessionCollectionName: 'session-machine',
  operatorSessionCollectionName: 'session-operator',
  itemSessionCollectionName: 'session-item',
  totalsDailyCollectionName: 'totals-daily',
  totalsMinuteCollectionName: 'totals-minute',
  totalsHourlyCollectionName: 'totals-hourly',
  totalsShiftCollectionName: 'totals-shift',

  jwtSecret: process.env.JWT_SECRET,
  logLevel,
  inDev: process.env.NODE_ENV === 'development',
  httpsEnabled,
  httpsEnabledEnvConfigured: hasHttpsEnabledEnv,
  userSessionExpirationHours,
  userSessionExpirationMs: userSessionExpirationHours * 60 * 60 * 1000,
  appBaseUrl: (process.env.APP_BASE_URL || '').trim().replace(/\/+$/, ''),
  passwordResetExpirationMinutes,
  passwordResetExpirationMs: passwordResetExpirationMinutes * 60 * 1000,
  httpsPort: parseInt(process.env.HTTPS_PORT, 10) || 50443,
  certificatesDir: path.join(__dirname, '..', 'certificates'),
  // Folder the API writes its rotated Node.js log files to (chitrac-api/logs, wherever it is installed).
  logsDir: path.join(__dirname, '..', 'logs'),
  datafeedServiceName,
  httpsKeyFile: 'chitrac.key',
  httpsCertFile: 'chitrac.crt',
  
  // Hybrid query configuration
  hybridThresholdHours: parseInt(process.env.HYBRID_THRESHOLD_HOURS, 10) || 36,

  // Delayed config apply wait time, in minutes.
  applyChangeWaitTime: parseInt(process.env.APPLYCHANGEWAITTIME, 10) || 10,
  
  // API Security Settings
  // Enable/disable API token authentication (default: true)
  enableApiTokenCheck: process.env.ENABLE_API_TOKEN_CHECK !== 'false',
  
  // UI Configuration
  // Show error modals in frontend (default: true)
  showErrorModals: process.env.SHOW_ERROR_MODALS !== 'false',
  
  // Theme Settings
  // Default theme for new users: 'light' or 'dark' (default: 'light')
  defaultTheme,
  
  // System Name
  // System name displayed in the navbar (fallback for when DB is unavailable)
  systemName,

  // Jira bug reporting
  jira: {
    baseUrl: process.env.JIRA_BASE_URL,
    email: process.env.JIRA_EMAIL,
    apiToken: process.env.JIRA_API_TOKEN,
    projectKey: process.env.JIRA_PROJECT_KEY || 'CHITRAC',
    issueTypeId: process.env.JIRA_ISSUE_TYPE_ID || '10020',
    issueTypeName: process.env.JIRA_ISSUE_TYPE_NAME || 'Bug',
    defaultPriority: process.env.JIRA_DEFAULT_PRIORITY || 'Lowest',
    labels: (process.env.JIRA_LABELS || 'auto-reported,chitrac-error-modal')
      .split(',')
      .map((label) => label.trim())
      .filter(Boolean)
  },

  userPermissionsLevels,
  percentBreakpoints,
  oePercentBreakpoints,

  envPreferences: {
    systemName,
    defaultTheme,
    logLevel,
    httpsEnabled,
    userSessionExpirationHours,
    userPermissionsLevels: [...userPermissionsLevels],
    operatorPaceHandicap: [],
    percentBreakpoints: { ...percentBreakpoints },
    oePercentBreakpoints: { ...oePercentBreakpoints }
  },

  operatorPaceHandicap: [],

  // Softrol API Settings
  // Enable/disable Softrol API routes and documentation (default: false)
  softrol: process.env.SOFTROL === 'true',

  // Milnor API Settings
  // Enable/disable Milnor API routes and documentation (default: false)
  milnor: process.env.MILNOR === 'true',
};
