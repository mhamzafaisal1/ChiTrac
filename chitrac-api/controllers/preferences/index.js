const { registerLayoutRoutes } = require('./dashboard-layouts');
const { sanitizeDailyLayout } = require('../../utils/dailyDashboardLayouts');
const tableLayouts = require('../../utils/tableDashboardLayouts');
const express = require('express');
const { registerProductionLayoutRoutes } = require('./production-layouts');
const { registerDailyLayoutRoutes } = require('./daily-layouts');
const { sanitizeSpfLayout, configuredProductionStations } = require('../../utils/spfLayout');
const jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const config = require('../../modules/config');
const { findPermittedUser } = require('../../modules/permissions');
const systemPreferences = require('../../modules/systemPreferences');
const systemPreferencesSchema = require('../../schemas/system-preferences');
const timestampsSchema = require('../../schemas/timestampsSchema');
const { extractToken: extractApiToken } = require('../../utils/authMiddleware');
const { sanitizeReportLayouts, reportLayoutUpdates } = require('../../utils/reportColumnLayouts');

const SYSTEM_SINGLETON_ID = systemPreferences.SINGLETON_ID;

module.exports = function(server) {
  return constructor(server);
};

function constructor(server) {
  const router = express.Router();
  const db = server.db;
  const logger = server.logger;
  const systemPreferencesCollection = systemPreferences.getCollection(db, config);
  const userPreferencesCollection = db.collection(config.userPreferencesCollectionName || 'preferences-user');
  const userCollection = db.collection(config.userCollectionName);

  systemPreferencesCollection.createIndex({ _id: 1 }, { unique: true }).catch(() => {});
  userPreferencesCollection.createIndex({ userId: 1 }, { unique: true }).catch(() => {});

  function extractToken(req) {
    return extractApiToken(req);
  }

  function getTokenUserId(payload) {
    const rawUserId = payload?.userId || payload?.createdBy;
    if (!rawUserId) return null;
    if (typeof rawUserId === 'string') return rawUserId;
    if (typeof rawUserId === 'object' && rawUserId.$oid) return rawUserId.$oid;
    return `${rawUserId}`;
  }

  async function attachOptionalUser(req, res, next) {
    if (config.enableApiTokenCheck === false) {
      req.tokenPayload = { bypassed: true };
      return next();
    }

    try {
      const token = extractToken(req);
      if (!token && !req.tokenPayload) return next();

      const payload = req.tokenPayload || jwt.verify(token, config.jwtSecret);
      const tokenUserId = getTokenUserId(payload);
      if (!tokenUserId) return next();

      const user = await userCollection.findOne({ _id: new ObjectId(tokenUserId) });
      if (!user || user.active === false) return next();

      req.tokenPayload = payload;
      req.authUser = user;
      req.authUserId = tokenUserId;
      return next();
    } catch (error) {
      logger?.warn?.('Optional preference user lookup failed:', error.message || error);
      return next();
    }
  }

  function requireUser(req, res, next) {
    if (config.enableApiTokenCheck === false) {
      req.tokenPayload = { bypassed: true };
      req.authUserId = 'bypassed';
      return next();
    }

    try {
      const token = extractToken(req);
      if (!token && !req.tokenPayload) return res.status(401).json({ error: 'Missing token' });

      const payload = req.tokenPayload || jwt.verify(token, config.jwtSecret);
      const tokenUserId = getTokenUserId(payload);
      if (!tokenUserId) return res.status(401).json({ error: 'Invalid token payload' });

      req.tokenPayload = payload;
      req.authUserId = tokenUserId;
      return next();
    } catch (error) {
      return res.status(401).json({ error: 'Invalid token' });
    }
  }

  function requirePermissionLevel(requiredLevel) {
    return async function(req, res, next) {
      if (config.enableApiTokenCheck === false) {
        req.authUser = { active: true, permissions: { level: 0 } };
        return next();
      }

      try {
        const token = extractToken(req);
        if (!token && !req.tokenPayload) return res.status(401).json({ error: 'Missing token' });

        const payload = req.tokenPayload || jwt.verify(token, config.jwtSecret);
        const tokenUserId = getTokenUserId(payload);
        if (!tokenUserId) return res.status(401).json({ error: 'Invalid token payload' });

        const user = await findPermittedUser(userCollection, tokenUserId, requiredLevel);
        req.tokenPayload = payload;
        req.authUser = user;
        req.authUserId = tokenUserId;
        return next();
      } catch (error) {
        logger?.error?.('Preferences permission check failed:', error);
        return res.status(error.status || 401).json({ error: error.message || 'Invalid token' });
      }
    };
  }

  function buildEnvPreferences() {
    if (config.envPreferences) {
      return {
        ...config.envPreferences,
        percentBreakpoints: config.envPreferences.percentBreakpoints
          ? { ...config.envPreferences.percentBreakpoints }
          : undefined,
        oePercentBreakpoints: config.envPreferences.oePercentBreakpoints
          ? { ...config.envPreferences.oePercentBreakpoints }
          : undefined,
        userPermissionsLevels: Array.isArray(config.envPreferences.userPermissionsLevels)
          ? [...config.envPreferences.userPermissionsLevels]
          : []
      };
    }

    return {
      systemName: config.systemName,
      defaultTheme: config.defaultTheme,
      logLevel: config.logLevel,
      httpsEnabled: config.httpsEnabled,
      percentBreakpoints: config.percentBreakpoints ? { ...config.percentBreakpoints } : undefined,
      oePercentBreakpoints: config.oePercentBreakpoints ? { ...config.oePercentBreakpoints } : undefined,
      operatorPaceHandicap: Array.isArray(config.operatorPaceHandicap)
        ? [...config.operatorPaceHandicap]
        : [],
      userPermissionsLevels: Array.isArray(config.userPermissionsLevels)
        ? [...config.userPermissionsLevels]
        : []
    };
  }

  function sanitizeUserPreferences(input = {}, userId) {
    const preferences = {};
    if (input.reportLayouts !== undefined) preferences.reportLayouts = sanitizeReportLayouts(input.reportLayouts);
    if (input.timeFormat !== undefined) {
      if (!['12h', '24h'].includes(input.timeFormat)) {
        const error = new Error("Invalid timeFormat. Must be '12h' or '24h'");
        error.status = 400;
        throw error;
      }
      preferences.timeFormat = input.timeFormat;
    }

    if (typeof input.theme === 'string') {
      if (!['light', 'dark'].includes(input.theme)) {
        const error = new Error("Invalid theme. Must be 'light' or 'dark'");
        error.status = 400;
        throw error;
      }
      preferences.theme = input.theme;
    }

    if (typeof input.defaultTheme === 'string') {
      if (!['light', 'dark'].includes(input.defaultTheme)) {
        const error = new Error("Invalid defaultTheme. Must be 'light' or 'dark'");
        error.status = 400;
        throw error;
      }
      preferences.defaultTheme = input.defaultTheme;
    }

    if (input.dashboardLayouts && typeof input.dashboardLayouts === 'object' && !Array.isArray(input.dashboardLayouts)) {
      const dashboardLayouts = {};
      if (input.dashboardLayouts.experimentalSpf !== undefined) {
        dashboardLayouts.experimentalSpf = sanitizeSpfLayout(input.dashboardLayouts.experimentalSpf);
      }
      const summaryDashboard = input.dashboardLayouts.summaryDashboard;
      const machineDashboard = input.dashboardLayouts.machineDashboard;
      const operatorDashboard = input.dashboardLayouts.operatorDashboard;
      const experimentalDailyDashboard = input.dashboardLayouts.experimentalDailyDashboard;

      const cleanDashboardLayout = (layout, dashboardName, summaryCardLimit = 40) => {
        if (!layout || typeof layout !== 'object' || Array.isArray(layout)) {
          return null;
        }

        const summaryCardOrder = layout.summaryCardOrder;
        const summaryCardVisibility = layout.summaryCardVisibility;
        const tableColumnVisibility = layout.tableColumnVisibility;
        const tableColumnOrder = layout.tableColumnOrder;
        const dashboardUpdates = {};

        if (summaryCardOrder !== undefined) {
          if (!Array.isArray(summaryCardOrder)) {
            const error = new Error(`Invalid ${dashboardName}.summaryCardOrder. Must be an array of strings`);
            error.status = 400;
            throw error;
          }

          if (summaryCardOrder.some((label) => typeof label !== 'string')) {
            const error = new Error(`Invalid ${dashboardName}.summaryCardOrder. Every entry must be a string`);
            error.status = 400;
            throw error;
          }

          const cleanedOrder = summaryCardOrder
            .map((label) => label.trim())
            .filter(Boolean)
            .slice(0, summaryCardLimit);

          dashboardUpdates.summaryCardOrder = [...new Set(cleanedOrder)];
        }

        if (summaryCardVisibility !== undefined) {
          if (!summaryCardVisibility || typeof summaryCardVisibility !== 'object' || Array.isArray(summaryCardVisibility)) {
            const error = new Error(`Invalid ${dashboardName}.summaryCardVisibility. Must be an object of boolean values`);
            error.status = 400;
            throw error;
          }

          const cleanedVisibility = {};
          Object.entries(summaryCardVisibility).slice(0, summaryCardLimit).forEach(([label, enabled]) => {
            if (typeof enabled !== 'boolean') {
              const error = new Error(`Invalid ${dashboardName}.summaryCardVisibility. Every value must be boolean`);
              error.status = 400;
              throw error;
            }
            const cleanedLabel = `${label}`.trim();
            if (cleanedLabel) {
              cleanedVisibility[cleanedLabel] = enabled;
            }
          });

          dashboardUpdates.summaryCardVisibility = cleanedVisibility;
        }

        if (tableColumnVisibility !== undefined) {
          if (!tableColumnVisibility || typeof tableColumnVisibility !== 'object' || Array.isArray(tableColumnVisibility)) {
            const error = new Error(`Invalid ${dashboardName}.tableColumnVisibility. Must be an object of boolean values`);
            error.status = 400;
            throw error;
          }

          const cleanedVisibility = {};
          Object.entries(tableColumnVisibility).slice(0, 40).forEach(([column, enabled]) => {
            if (typeof enabled !== 'boolean') {
              const error = new Error(`Invalid ${dashboardName}.tableColumnVisibility. Every value must be boolean`);
              error.status = 400;
              throw error;
            }
            const cleanedColumn = `${column}`.trim();
            if (cleanedColumn) {
              cleanedVisibility[cleanedColumn] = enabled;
            }
          });

          dashboardUpdates.tableColumnVisibility = cleanedVisibility;
        }

        if (tableColumnOrder !== undefined) {
          if (!Array.isArray(tableColumnOrder) || tableColumnOrder.some((column) => typeof column !== 'string')) {
            const error = new Error(`Invalid ${dashboardName}.tableColumnOrder. Must be an array of strings`);
            error.status = 400;
            throw error;
          }

          const cleanedOrder = tableColumnOrder
            .map((column) => column.trim())
            .filter(Boolean)
            .slice(0, 20);
          dashboardUpdates.tableColumnOrder = [...new Set(cleanedOrder)];
        }

        return Object.keys(dashboardUpdates).length ? dashboardUpdates : null;
      };

      const summaryDashboardUpdates = cleanDashboardLayout(summaryDashboard, 'summaryDashboard', 80);
      if (summaryDashboardUpdates) {
        dashboardLayouts.summaryDashboard = summaryDashboardUpdates;
      }

      const machineDashboardUpdates = cleanDashboardLayout(machineDashboard, 'machineDashboard');
      if (machineDashboardUpdates) {
        dashboardLayouts.machineDashboard = machineDashboardUpdates;
      }

      const operatorDashboardUpdates = cleanDashboardLayout(operatorDashboard, 'operatorDashboard');
      if (operatorDashboardUpdates) {
        dashboardLayouts.operatorDashboard = operatorDashboardUpdates;
      }

      if (experimentalDailyDashboard && typeof experimentalDailyDashboard === 'object' && !Array.isArray(experimentalDailyDashboard)) {
        const chartOrder = experimentalDailyDashboard.chartOrder;
        const chartVisibility = experimentalDailyDashboard.chartVisibility;
        const experimentalUpdates = {};

        if (experimentalDailyDashboard.gridLayout !== undefined) {
          if (!['3x2', '2x2'].includes(experimentalDailyDashboard.gridLayout)) {
            const error = new Error('Invalid gridLayout. Must be 3x2 or 2x2');
            error.status = 400;
            throw error;
          }
          experimentalUpdates.gridLayout = experimentalDailyDashboard.gridLayout;
        }

        if (chartOrder !== undefined) {
          if (!Array.isArray(chartOrder)) {
            const error = new Error('Invalid chartOrder. Must be an array of strings');
            error.status = 400;
            throw error;
          }

          if (chartOrder.some((id) => typeof id !== 'string')) {
            const error = new Error('Invalid chartOrder. Every entry must be a string');
            error.status = 400;
            throw error;
          }

          const cleanedOrder = chartOrder
            .map((id) => id.trim())
            .filter(Boolean)
            .slice(0, 20);

          experimentalUpdates.chartOrder = [...new Set(cleanedOrder)];
        }

        if (chartVisibility !== undefined) {
          if (!chartVisibility || typeof chartVisibility !== 'object' || Array.isArray(chartVisibility)) {
            const error = new Error('Invalid chartVisibility. Must be an object of boolean values');
            error.status = 400;
            throw error;
          }

          const cleanedVisibility = {};
          Object.entries(chartVisibility).slice(0, 40).forEach(([id, enabled]) => {
            if (typeof enabled !== 'boolean') {
              const error = new Error('Invalid chartVisibility. Every value must be boolean');
              error.status = 400;
              throw error;
            }
            const cleanedId = `${id}`.trim();
            if (cleanedId) {
              cleanedVisibility[cleanedId] = enabled;
            }
          });

          experimentalUpdates.chartVisibility = cleanedVisibility;
        }

        if (Object.keys(experimentalUpdates).length) {
          dashboardLayouts.experimentalDailyDashboard = experimentalUpdates;
        }
      }

      if (Object.keys(dashboardLayouts).length) {
        preferences.dashboardLayouts = dashboardLayouts;
      }
    }

    preferences.userId = userId;
    return preferences;
  }

  function buildUserPreferenceTimestamps(existing = {}, now = new Date()) {
    if (existing.timestamps) {
      return timestampsSchema.utils.stampUpdate(existing.timestamps, now);
    }

    const createdAt = existing.createdAt || now;
    return timestampsSchema.utils.stampUpdate(
      timestampsSchema.utils.stampInit(createdAt),
      now
    );
  }

  function buildUserPreferenceUpdates(preferences = {}) {
    const updates = reportLayoutUpdates(preferences.reportLayouts);
    if (preferences.timeFormat !== undefined) updates.timeFormat = preferences.timeFormat;

    if (preferences.theme !== undefined) {
      updates.theme = preferences.theme;
    }

    if (preferences.defaultTheme !== undefined) {
      updates.defaultTheme = preferences.defaultTheme;
    }

    if (preferences.dashboardLayouts?.summaryDashboard?.summaryCardOrder) {
      updates['dashboardLayouts.summaryDashboard.summaryCardOrder'] =
        preferences.dashboardLayouts.summaryDashboard.summaryCardOrder;
    }

    if (preferences.dashboardLayouts?.summaryDashboard?.summaryCardVisibility) {
      updates['dashboardLayouts.summaryDashboard.summaryCardVisibility'] =
        preferences.dashboardLayouts.summaryDashboard.summaryCardVisibility;
    }

    if (preferences.dashboardLayouts?.machineDashboard?.summaryCardOrder) {
      updates['dashboardLayouts.machineDashboard.summaryCardOrder'] =
        preferences.dashboardLayouts.machineDashboard.summaryCardOrder;
    }

    if (preferences.dashboardLayouts?.machineDashboard?.summaryCardVisibility) {
      updates['dashboardLayouts.machineDashboard.summaryCardVisibility'] =
        preferences.dashboardLayouts.machineDashboard.summaryCardVisibility;
    }

    if (preferences.dashboardLayouts?.machineDashboard?.tableColumnVisibility) {
      updates['dashboardLayouts.machineDashboard.tableColumnVisibility'] =
        preferences.dashboardLayouts.machineDashboard.tableColumnVisibility;
    }

    if (preferences.dashboardLayouts?.machineDashboard?.tableColumnOrder) {
      updates['dashboardLayouts.machineDashboard.tableColumnOrder'] =
        preferences.dashboardLayouts.machineDashboard.tableColumnOrder;
    }

    if (preferences.dashboardLayouts?.operatorDashboard?.summaryCardOrder) {
      updates['dashboardLayouts.operatorDashboard.summaryCardOrder'] =
        preferences.dashboardLayouts.operatorDashboard.summaryCardOrder;
    }

    if (preferences.dashboardLayouts?.operatorDashboard?.summaryCardVisibility) {
      updates['dashboardLayouts.operatorDashboard.summaryCardVisibility'] =
        preferences.dashboardLayouts.operatorDashboard.summaryCardVisibility;
    }

    if (preferences.dashboardLayouts?.operatorDashboard?.tableColumnVisibility) {
      updates['dashboardLayouts.operatorDashboard.tableColumnVisibility'] =
        preferences.dashboardLayouts.operatorDashboard.tableColumnVisibility;
    }

    if (preferences.dashboardLayouts?.operatorDashboard?.tableColumnOrder) {
      updates['dashboardLayouts.operatorDashboard.tableColumnOrder'] =
        preferences.dashboardLayouts.operatorDashboard.tableColumnOrder;
    }

    if (preferences.dashboardLayouts?.experimentalDailyDashboard?.chartOrder) {
      updates['dashboardLayouts.experimentalDailyDashboard.chartOrder'] =
        preferences.dashboardLayouts.experimentalDailyDashboard.chartOrder;
    }

    if (preferences.dashboardLayouts?.experimentalDailyDashboard?.chartVisibility) {
      updates['dashboardLayouts.experimentalDailyDashboard.chartVisibility'] =
        preferences.dashboardLayouts.experimentalDailyDashboard.chartVisibility;
    }

    if (preferences.dashboardLayouts?.experimentalDailyDashboard?.gridLayout) {
      updates['dashboardLayouts.experimentalDailyDashboard.gridLayout'] =
        preferences.dashboardLayouts.experimentalDailyDashboard.gridLayout;
    }

    if (preferences.dashboardLayouts?.experimentalSpf) {
      updates['dashboardLayouts.experimentalSpf'] = preferences.dashboardLayouts.experimentalSpf;
    }
    return updates;
  }

  function mergePreferences(envPreferences, systemPrefs, userPrefs) {
    const { _id: systemId, timestamps: systemTimestamps, ...systemValues } = systemPrefs || {};
    const { _id: userPreferenceId, userId, timestamps: userTimestamps, theme, ...userValues } = userPrefs || {};
    const dashboardLayouts = mergeDashboardLayouts(
      systemValues.dashboardLayouts,
      userValues.dashboardLayouts
    );

    return {
      ...envPreferences,
      ...systemValues,
      ...userValues,
      dashboardLayouts,
      ...(theme ? { defaultTheme: theme, theme } : {})
    };
  }

  function mergeDashboardLayouts(systemLayouts = {}, userLayouts = {}) {
    const merged = { ...systemLayouts };
    for (const dashboardName of ['summaryDashboard', 'machineDashboard', 'operatorDashboard', 'experimentalDailyDashboard', 'experimentalSpf']) {
      const userLayout = userLayouts[dashboardName];
      if (!userLayout || typeof userLayout !== 'object' || Array.isArray(userLayout)) continue;
      merged[dashboardName] = {
        ...(systemLayouts[dashboardName] || {}),
        ...userLayout
      };
    }
    return merged;
  }

  async function getSystemPreferences(req, res, next) {
    try {
      res.json(await systemPreferences.ensureSystemPreferences(db, config));
    } catch (error) {
      next(error);
    }
  }

  async function upsertSystemPreferences(req, res, next) {
    try {
      const existing = await systemPreferences.ensureSystemPreferences(db, config);
      const preferences = systemPreferencesSchema.utils.normalizePreferences(req.body, existing, config);
      const { _id, productionScreenLayouts, dailyDashboardLayouts, machineDashboardLayouts, operatorDashboardLayouts, ...updates } = preferences;
      await systemPreferencesCollection.updateOne(
        { _id: SYSTEM_SINGLETON_ID },
        { $set: updates, $setOnInsert: { _id }, $unset: { createdAt: '', updatedAt: '' } },
        { upsert: true }
      );
      const saved = await systemPreferencesCollection.findOne({ _id: SYSTEM_SINGLETON_ID });
      systemPreferences.applySystemPreferences(config, saved);
      server.systemPreferences = saved;
      res.json(saved);
    } catch (error) {
      next(error);
    }
  }

  async function resetSystemPreferences(req, res, next) {
    try {
      const existing = await systemPreferences.ensureSystemPreferences(db, config);
      const preferences = systemPreferencesSchema.utils.normalizePreferences(
        systemPreferencesSchema.utils.buildDefaultPreferences(config),
        existing,
        config,
        { preserveExistingSystemName: false }
      );
      const { _id, productionScreenLayouts, dailyDashboardLayouts, machineDashboardLayouts, operatorDashboardLayouts, ...updates } = preferences;
      await systemPreferencesCollection.updateOne(
        { _id: SYSTEM_SINGLETON_ID },
        { $set: updates, $setOnInsert: { _id }, $unset: { createdAt: '', updatedAt: '', systemName: '' } },
        { upsert: true }
      );
      const saved = await systemPreferencesCollection.findOne({ _id: SYSTEM_SINGLETON_ID });
      systemPreferences.applySystemPreferences(config, saved);
      server.systemPreferences = saved;
      res.json(saved);
    } catch (error) {
      next(error);
    }
  }

  async function promoteUserDashboardLayouts(req, res, next) {
    try {
      const userId = req.authUserId || (config.enableApiTokenCheck === false ? 'bypassed' : null);
      if (!userId) {
        return res.status(401).json({ error: 'Authentication required to promote dashboard layouts' });
      }

      const userPreferences = await userPreferencesCollection.findOne({ userId });
      const dashboardLayouts = sanitizeUserPreferences({
        dashboardLayouts: userPreferences?.dashboardLayouts
      }, userId).dashboardLayouts;

      const existing = await systemPreferences.ensureSystemPreferences(db, config);
      // Publish snapshots only. Personal layout names and references stay private.
      const mobile = {};
      const sanitizers = { daily: sanitizeDailyLayout, machine: tableLayouts.machine.sanitize, operator: tableLayouts.operator.sanitize };
      for (const [key, sanitize] of Object.entries(sanitizers)) {
        const ref = userPreferences?.defaultMobileDashboardLayouts?.[key];
        if (!ref || !['user', 'system'].includes(ref.scope)) continue;
        const owner = ref.scope === 'system' ? existing : userPreferences;
        const entry = owner?.[key + 'DashboardLayouts']?.[ref.id];
        if (entry?.layout) mobile[key] = sanitize(entry.layout);
      }
      if (!Object.keys(dashboardLayouts || {}).length && !Object.keys(mobile).length) {
        return res.status(400).json({ error: 'The current user has no saved dashboard layouts to promote' });
      }

      const mergedLayouts = mergeDashboardLayouts(existing.dashboardLayouts, dashboardLayouts || {});
      const preferences = systemPreferencesSchema.utils.normalizePreferences(
        { dashboardLayouts: mergedLayouts, mobileDashboardLayouts: { ...existing.mobileDashboardLayouts, ...mobile } },
        existing,
        config
      );
      const { _id, productionScreenLayouts, dailyDashboardLayouts, machineDashboardLayouts, operatorDashboardLayouts, ...updates } = preferences;

      await systemPreferencesCollection.updateOne(
        { _id: SYSTEM_SINGLETON_ID },
        { $set: updates, $setOnInsert: { _id } },
        { upsert: true }
      );

      const saved = await systemPreferencesCollection.findOne({ _id: SYSTEM_SINGLETON_ID });
      systemPreferences.applySystemPreferences(config, saved);
      server.systemPreferences = saved;
      res.json({
        preferences: saved,
        promotedLayouts: Object.keys(dashboardLayouts || {}),
        promotedMobileLayouts: Object.keys(mobile)
      });
    } catch (error) {
      next(error);
    }
  }

  async function getUserPreferences(req, res, next) {
    try {
      const prefs = await userPreferencesCollection.findOne({ userId: req.authUserId });
      res.json(prefs || { userId: req.authUserId });
    } catch (error) {
      next(error);
    }
  }

  async function upsertUserPreferences(req, res, next) {
    try {
      if (req.tokenPayload?.bypassed) {
        return res.status(401).json({ error: 'Authentication required to save preferences' });
      }

      const preferences = sanitizeUserPreferences(req.body, req.authUserId);
      if (preferences.dashboardLayouts?.experimentalSpf) {
        const machines = await db.collection(config.machineCollectionName || 'config-machine').find({ active: true }).toArray();
        preferences.dashboardLayouts.experimentalSpf = sanitizeSpfLayout(
          preferences.dashboardLayouts.experimentalSpf, configuredProductionStations(machines)
        );
      }
      const updates = buildUserPreferenceUpdates(preferences);
      if (preferences.dashboardLayouts?.experimentalSpf) updates.defaultProductionScreenLayout = null;
      const existing = await userPreferencesCollection.findOne({ userId: req.authUserId });
      updates.timestamps = buildUserPreferenceTimestamps(existing || {});
      await userPreferencesCollection.updateOne(
        { userId: req.authUserId },
        {
          $set: updates,
          $setOnInsert: {
            userId: req.authUserId
          },
          $unset: { createdAt: '', updatedAt: '' }
        },
        { upsert: true }
      );

      res.json(await userPreferencesCollection.findOne({ userId: req.authUserId }));
    } catch (error) {
      next(error);
    }
  }

  async function deleteUserPreferences(req, res, next) {
    try {
      const result = await userPreferencesCollection.deleteOne({ userId: req.authUserId });
      res.json({ success: true, deletedCount: result.deletedCount });
    } catch (error) {
      next(error);
    }
  }

  router.get('/currentPreferences', attachOptionalUser, async (req, res, next) => {
    try {
      const envPreferences = buildEnvPreferences();
      const systemPrefs = await systemPreferences.ensureSystemPreferences(db, config);
      const userPrefs = req.authUserId
        ? await userPreferencesCollection.findOne({ userId: req.authUserId })
        : null;

      res.json({
        preferences: mergePreferences(envPreferences, systemPrefs, userPrefs),
        sources: {
          env: envPreferences,
          system: systemPrefs || null,
          user: userPrefs || null
        }
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/user/theme', requireUser, async (req, res, next) => {
    try {
      if (req.tokenPayload?.bypassed) {
        return res.json({ theme: config.defaultTheme, source: 'default' });
      }

      const userPrefs = await userPreferencesCollection.findOne({ userId: req.authUserId });
      if (userPrefs?.theme) {
        return res.json({ theme: userPrefs.theme, source: 'user' });
      }

      res.json({ theme: config.defaultTheme, source: 'default' });
    } catch (error) {
      next(error);
    }
  });

  router.put('/user/theme', requireUser, async (req, res, next) => {
    try {
      if (req.tokenPayload?.bypassed) {
        return res.status(401).json({ error: 'Authentication required to save preferences' });
      }

      const { theme } = req.body;
      const preferences = sanitizeUserPreferences({ theme }, req.authUserId);
      const { userId, ...updates } = preferences;
      const existing = await userPreferencesCollection.findOne({ userId: req.authUserId });
      updates.timestamps = buildUserPreferenceTimestamps(existing || {});
      await userPreferencesCollection.updateOne(
        { userId: req.authUserId },
        {
          $set: updates,
          $setOnInsert: {
            userId: req.authUserId
          },
          $unset: { createdAt: '', updatedAt: '' }
        },
        { upsert: true }
      );

      res.json({ success: true, theme, message: 'Theme preference saved' });
    } catch (error) {
      next(error);
    }
  });

  registerProductionLayoutRoutes(router,{db,config,systemPreferences,requireUser,requirePermissionLevel});
  const layoutDependencies = { db, config, systemPreferences, requireUser, requirePermissionLevel };
  registerDailyLayoutRoutes(router, layoutDependencies);
  registerLayoutRoutes(router, layoutDependencies, tableLayouts.machine);
  registerLayoutRoutes(router, layoutDependencies, tableLayouts.operator);

  router.get('/system', getSystemPreferences);
  router.get('/system/config', getSystemPreferences);
  router.post('/system', requirePermissionLevel(7), upsertSystemPreferences);
  router.post('/system/config', requirePermissionLevel(7), upsertSystemPreferences);
  router.put('/system', requirePermissionLevel(7), upsertSystemPreferences);
  router.put('/system/config', requirePermissionLevel(7), upsertSystemPreferences);
  router.post('/system/dashboard-layouts/from-current-user', requirePermissionLevel(7), promoteUserDashboardLayouts);
  router.delete('/system', requirePermissionLevel(7), resetSystemPreferences);
  router.delete('/system/config', requirePermissionLevel(7), resetSystemPreferences);

  router.get('/user', requireUser, getUserPreferences);
  router.post('/user', requireUser, upsertUserPreferences);
  router.put('/user', requireUser, upsertUserPreferences);
  router.delete('/user', requireUser, deleteUserPreferences);

  return router;
}
