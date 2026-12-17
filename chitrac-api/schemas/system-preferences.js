const tableLayouts = require('../utils/tableDashboardLayouts');
const librarySchemaFor = require('../utils/layoutLibrarySchema');
const Ajv = require('ajv');
const { librarySchema } = require('../utils/productionLayouts');
const { librarySchema: dailyLibrarySchema, layoutSchema: dailyLayoutSchema } = require('../utils/dailyDashboardLayouts');
const addFormats = require('ajv-formats');
const ajv = new Ajv();
addFormats(ajv);
const timestampsSchema = require('./timestampsSchema');

const DEFAULT_USER_PERMISSION_LEVELS = [
  'Root',
  'SysAdmin',
  'Admin',
  'Manager',
  'Supervisor',
  'Employee',
  'Operator',
  'Guest'
];

const DEFAULT_PERCENT_BREAKPOINTS = {
  poor: 0,
  okay: 70,
  good: 90
};

const DEFAULT_OE_PERCENT_BREAKPOINTS = {
  poor: 0,
  okay: 60,
  good: 80
};

const CURRENT_SCHEMA_VERSION = 3;

const booleanMapSchema = {
  type: 'object',
  maxProperties: 40,
  additionalProperties: { type: 'boolean' }
};

const { STATION_ID_PATTERN, sanitizeSpfLayout } = require('../utils/spfLayout');

const dashboardLayoutsSchema = {
  type: 'object',
  properties: {
    experimentalSpf: {
      type: 'object', required: ['stationOrder', 'stationVisibility'], additionalProperties: false,
      properties: {
        stationOrder: { type: 'array', minItems: 3, maxItems: 10000, uniqueItems: true, items: { type: 'string', pattern: STATION_ID_PATTERN, maxLength: 40 } },
        stationVisibility: { type: 'object', maxProperties: 10000, propertyNames: { pattern: STATION_ID_PATTERN }, additionalProperties: { type: 'boolean' } }
      }
    },
    summaryDashboard: {
      type: 'object',
      properties: {
        summaryCardOrder: {
          type: 'array',
          maxItems: 80,
          uniqueItems: true,
          items: { type: 'string', minLength: 1 }
        },
        summaryCardVisibility: {
          type: 'object',
          maxProperties: 80,
          additionalProperties: { type: 'boolean' }
        }
      },
      additionalProperties: false
    },
    machineDashboard: {
      type: 'object',
      properties: {
        summaryCardOrder: {
          type: 'array',
          maxItems: 40,
          uniqueItems: true,
          items: { type: 'string', minLength: 1 }
        },
        summaryCardVisibility: booleanMapSchema,
        tableColumnVisibility: booleanMapSchema,
        tableColumnOrder: {
          type: 'array',
          maxItems: 20,
          uniqueItems: true,
          items: { type: 'string', minLength: 1 }
        }
      },
      additionalProperties: false
    },
    operatorDashboard: {
      type: 'object',
      properties: {
        summaryCardOrder: {
          type: 'array',
          maxItems: 40,
          uniqueItems: true,
          items: { type: 'string', minLength: 1 }
        },
        summaryCardVisibility: booleanMapSchema,
        tableColumnVisibility: booleanMapSchema,
        tableColumnOrder: {
          type: 'array',
          maxItems: 20,
          uniqueItems: true,
          items: { type: 'string', minLength: 1 }
        }
      },
      additionalProperties: false
    },
    experimentalDailyDashboard: {
      type: 'object',
      properties: {
        gridLayout: { type: 'string', enum: ['3x2', '2x2'] },
        chartOrder: {
          type: 'array',
          maxItems: 20,
          uniqueItems: true,
          items: { type: 'string', minLength: 1 }
        },
        chartVisibility: booleanMapSchema
      },
      additionalProperties: false
    }
  },
  additionalProperties: false
};

function buildPercentBreakpointSchema(descriptionPrefix) {
  return {
    type: 'object',
    required: ['poor', 'okay', 'good'],
    properties: {
      poor: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        description: `${descriptionPrefix} poor/red dashboard color coding`
      },
      okay: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        description: `${descriptionPrefix} okay/yellow-orange dashboard color coding`
      },
      good: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        description: `${descriptionPrefix} good/green dashboard color coding`
      }
    },
    additionalProperties: false,
    description: 'Dashboard percentage breakpoints. If present, poor, okay, and good are all required.'
  };
}

const schema = {
  type: 'object',
  required: ['userPermissionsLevels', 'timestamps'],
  properties: {
    _id: {
      type: 'string',
      description: 'Stable singleton id for the system preferences document'
    },
    schemaVersion: {
      type: 'number',
      description: 'Internal schema version for system preferences migrations'
    },
    systemName: {
      type: 'string',
      description: 'System display name, equivalent to SYSTEM_NAME from .env'
    },
    defaultTheme: {
      type: 'string',
      description: 'Default UI theme, equivalent to DEFAULT_THEME from .env'
    },
    logLevel: {
      type: 'string',
      description: 'Runtime log level, equivalent to LOG_LEVEL from .env'
    },
    httpsEnabled: {
      type: 'boolean',
      description: 'Whether HTTPS hosting should be enabled at runtime'
    },
    dashboardTimeframe: {
      type: ['string', 'null'],
      enum: ['current', 'shift', null],
      description: "Default dashboard timeframe. 'current' uses midnight-to-now; 'shift' uses the active/current shift when available."
    },
    machinePphDisplayMode: {
      type: 'string',
      enum: ['perMachine', 'perStation'],
      description: 'Whether Machine Dashboard PPH is displayed per machine or per station'
    },
    percentBreakpoints: buildPercentBreakpointSchema('Percentage threshold for'),
    oePercentBreakpoints: buildPercentBreakpointSchema('OE percentage threshold for'),
    dashboardLayouts: dashboardLayoutsSchema,
    mobileDashboardLayouts: {
      type: 'object', additionalProperties: false,
      properties: {
        daily: dailyLayoutSchema,
        machine: tableLayouts.machine.schema,
        operator: tableLayouts.operator.schema
      }
    },
    productionScreenLayouts: librarySchema,
    dailyDashboardLayouts: dailyLibrarySchema,
    machineDashboardLayouts: librarySchemaFor(tableLayouts.machine.schema),
    operatorDashboardLayouts: librarySchemaFor(tableLayouts.operator.schema),
    userSessionExpirationHours: {
      type: 'number',
      exclusiveMinimum: 0,
      description: 'User session expiration duration in hours, equivalent to USER_SESSION_EXPIRATION_HOURS from .env'
    },
    userPermissionsLevels: {
      type: 'array',
      minItems: 8,
      maxItems: 8,
      items: {
        type: 'string'
      },
      description: 'String labels for user permission levels 0 through 7'
    },
    operatorPaceHandicap: {
      type: 'array',
      items: {
        type: 'object',
        required: ['daysOfEmployment', 'handicapFactor'],
        properties: {
          daysOfEmployment: {
            type: 'number',
            minimum: 0,
            description: 'Minimum days employed for this handicap rule to apply'
          },
          handicapFactor: {
            type: 'number',
            minimum: 0,
            description: 'Multiplier applied to the full operator pace standard'
          }
        },
        additionalProperties: false
      },
      description: 'Operator pace standard proration rules based on days of employment'
    },
    timestamps: {
      ...timestampsSchema.schema,
      description: 'Timestamps schema validated timestamps object for this system preferences document.'
    }
  },
  additionalProperties: false
};

const validate = ajv.compile(schema);

function toDate(value, fallback = new Date()) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return fallback;
}

function buildDefaultPreferences(config = {}) {
  const now = new Date();
  return {
    _id: 'system-preferences',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    defaultTheme: config.defaultTheme || 'dark',
    logLevel: config.logLevel || 'info',
    dashboardTimeframe: 'current',
    machinePphDisplayMode: 'perMachine',
    percentBreakpoints: config.percentBreakpoints || { ...DEFAULT_PERCENT_BREAKPOINTS },
    oePercentBreakpoints: config.oePercentBreakpoints || { ...DEFAULT_OE_PERCENT_BREAKPOINTS },
    dashboardLayouts: {},
    mobileDashboardLayouts: {},
    productionScreenLayouts: {},
    dailyDashboardLayouts: {},
    machineDashboardLayouts: {},
    operatorDashboardLayouts: {},
    userSessionExpirationHours: Number(config.userSessionExpirationHours) > 0
      ? Number(config.userSessionExpirationHours)
      : 48,
    userPermissionsLevels: Array.isArray(config.userPermissionsLevels)
      ? [...config.userPermissionsLevels]
      : [...DEFAULT_USER_PERMISSION_LEVELS],
    timestamps: {
      create: now,
      active: now,
      update: now
    }
  };
}

function normalizePercentBreakpoints(input, fieldName = 'percentBreakpoints') {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return input;
  }

  if (!['poor', 'okay', 'good'].every((key) => Object.prototype.hasOwnProperty.call(input, key))) {
    const error = new Error(`Schema validation failed: ${fieldName} requires poor, okay, and good`);
    error.status = 400;
    throw error;
  }

  for (const key of ['poor', 'okay', 'good']) {
    if (input[key] === null || input[key] === '') {
      const error = new Error(`Schema validation failed: ${fieldName} values must be finite numbers`);
      error.status = 400;
      throw error;
    }
  }

  return {
    poor: Number(input.poor),
    okay: Number(input.okay),
    good: Number(input.good)
  };
}

function validatePercentBreakpointOrder(preferences, fieldName = 'percentBreakpoints') {
  const breakpoints = preferences[fieldName];
  if (!breakpoints) return;

  const { poor, okay, good } = breakpoints;

  if (![poor, okay, good].every(Number.isFinite)) {
    const error = new Error(`Schema validation failed: ${fieldName} values must be finite numbers`);
    error.status = 400;
    throw error;
  }

  if (!(good > okay && okay > poor)) {
    const error = new Error(`Schema validation failed: ${fieldName} must satisfy good > okay > poor`);
    error.status = 400;
    throw error;
  }
}

function normalizeDashboardLayouts(layouts = {}) {
  const normalized = JSON.parse(JSON.stringify(layouts || {}));
  if (normalized.experimentalSpf) normalized.experimentalSpf = sanitizeSpfLayout(normalized.experimentalSpf);
  if (normalized.machineDashboard) {
    delete normalized.machineDashboard.pphDisplayMode;
  }
  return normalized;
}

function normalizePreferences(input = {}, existing = {}, config = {}, options = {}) {
  const now = new Date();
  const defaults = buildDefaultPreferences(config);
  const preserveExistingSystemName = options.preserveExistingSystemName !== false;
  const hasInputSystemName = Object.prototype.hasOwnProperty.call(input, 'systemName');
  const hasExistingSystemName = Object.prototype.hasOwnProperty.call(existing, 'systemName');
  const userPermissionsLevels = Array.isArray(input.userPermissionsLevels)
    ? input.userPermissionsLevels.map(label => `${label}`.trim())
    : existing.userPermissionsLevels || defaults.userPermissionsLevels;
  const percentBreakpoints = Object.prototype.hasOwnProperty.call(input, 'percentBreakpoints')
    ? normalizePercentBreakpoints(input.percentBreakpoints, 'percentBreakpoints')
    : existing.percentBreakpoints || defaults.percentBreakpoints;
  const oePercentBreakpoints = Object.prototype.hasOwnProperty.call(input, 'oePercentBreakpoints')
    ? normalizePercentBreakpoints(input.oePercentBreakpoints, 'oePercentBreakpoints')
    : existing.oePercentBreakpoints || defaults.oePercentBreakpoints;
  const dashboardLayouts = Object.prototype.hasOwnProperty.call(input, 'dashboardLayouts')
    ? input.dashboardLayouts
    : existing.dashboardLayouts || defaults.dashboardLayouts;
  const legacyMachinePphDisplayMode = existing.dashboardLayouts?.machineDashboard?.pphDisplayMode;
  const machinePphDisplayMode = input.machinePphDisplayMode
    ?? existing.machinePphDisplayMode
    ?? (['perMachine', 'perStation'].includes(legacyMachinePphDisplayMode) ? legacyMachinePphDisplayMode : undefined)
    ?? defaults.machinePphDisplayMode;
  const operatorPaceHandicap = Array.isArray(input.operatorPaceHandicap)
    ? input.operatorPaceHandicap.map(rule => ({
        daysOfEmployment: Number(rule.daysOfEmployment),
        handicapFactor: Number(rule.handicapFactor)
      }))
    : existing.operatorPaceHandicap;
  const userSessionExpirationHours =
    input.userSessionExpirationHours !== undefined
      ? Number(input.userSessionExpirationHours)
      : existing.userSessionExpirationHours ?? defaults.userSessionExpirationHours;
  const existingTimestamps = existing.timestamps || {};
  const defaultTimestamps = defaults.timestamps;
  const createdTimestamp = toDate(
    existingTimestamps.create || existing.createdAt || input.timestamps?.create,
    defaultTimestamps.create
  );
  const activeTimestamp = toDate(
    existingTimestamps.active || input.timestamps?.active,
    createdTimestamp
  );

  const preferences = {
    _id: 'system-preferences',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    defaultTheme: input.defaultTheme ?? existing.defaultTheme ?? defaults.defaultTheme,
    logLevel: input.logLevel ?? existing.logLevel ?? defaults.logLevel,
    dashboardTimeframe: input.dashboardTimeframe ?? existing.dashboardTimeframe ?? defaults.dashboardTimeframe,
    machinePphDisplayMode,
    percentBreakpoints,
    oePercentBreakpoints,
    dashboardLayouts: normalizeDashboardLayouts(dashboardLayouts),
    mobileDashboardLayouts: input.mobileDashboardLayouts ?? existing.mobileDashboardLayouts ?? {},
    productionScreenLayouts: existing.productionScreenLayouts || {},
    dailyDashboardLayouts: existing.dailyDashboardLayouts || {},
    machineDashboardLayouts: existing.machineDashboardLayouts || {},
    operatorDashboardLayouts: existing.operatorDashboardLayouts || {},
    userSessionExpirationHours,
    userPermissionsLevels,
    timestamps: {
      create: createdTimestamp,
      active: activeTimestamp,
      update: now
    }
  };

  if (hasInputSystemName) {
    const systemName = typeof input.systemName === 'string' ? input.systemName.trim() : input.systemName;
    if (systemName) {
      preferences.systemName = systemName;
    }
  } else if (preserveExistingSystemName && hasExistingSystemName) {
    preferences.systemName = existing.systemName;
  }

  if (typeof input.httpsEnabled === 'boolean') {
    preferences.httpsEnabled = input.httpsEnabled;
  } else if (typeof existing.httpsEnabled === 'boolean') {
    preferences.httpsEnabled = existing.httpsEnabled;
  }

  validatePercentBreakpointOrder(preferences, 'percentBreakpoints');
  validatePercentBreakpointOrder(preferences, 'oePercentBreakpoints');

  if (Array.isArray(operatorPaceHandicap)) {
    preferences.operatorPaceHandicap = operatorPaceHandicap;
  }

  const valid = validate(preferences);
  if (!valid) {
    const error = new Error(`Schema validation failed: ${ajv.errorsText(validate.errors)}`);
    error.status = 400;
    throw error;
  }

  return preferences;
}

module.exports = {
  schema,
  validate,
  utils: {
    DEFAULT_USER_PERMISSION_LEVELS,
    DEFAULT_PERCENT_BREAKPOINTS,
    DEFAULT_OE_PERCENT_BREAKPOINTS,
    CURRENT_SCHEMA_VERSION,
    buildDefaultPreferences,
    normalizePreferences
  }
};
