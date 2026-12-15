const { normalizeName, validateReference, problem } = require('../../utils/productionLayouts');
const { sanitizeDailyLayout } = require('../../utils/dailyDashboardLayouts');

function createDailyLayoutStore({ db, config, systemPreferences }) {
  const users = db.collection(config.userPreferencesCollectionName || 'preferences-user');
  const systems = systemPreferences.getCollection(db, config);

  async function ensureUser(userId) {
    const now = new Date();
    try {
      await users.updateOne({ userId }, {
        $setOnInsert: { userId, timestamps: { create: now, active: now, update: now } }
      }, { upsert: true });
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }

  function defaultAction(input, allowClear = false) {
    if (input?.clearDefault !== undefined && (!allowClear || input.clearDefault !== true || input.setAsDefault !== false)) {
      throw problem(400, 'Clear the default only when loading without setting a default.');
    }
    if (input?.setAsDefault === undefined) return 'legacy';
    if (typeof input.setAsDefault !== 'boolean') throw problem(400, 'setAsDefault must be a boolean.');
    return input.setAsDefault ? 'set' : input.clearDefault ? 'clear' : 'keep';
  }

  function defaultUpdates(action, reference, layout) {
    // Older clients also expect the named layout in the working copy.
    return {
      ...(action === 'legacy' ? { 'dashboardLayouts.experimentalDailyDashboard': layout } : {}),
      defaultDailyDashboardLayout: action === 'clear' ? null : reference,
      'timestamps.update': new Date()
    };
  }

  async function activate(userId, reference, entry, layout, action) {
    if (action !== 'keep') {
      const filter = { userId };
      if (action === 'clear') {
        filter['defaultDailyDashboardLayout.scope'] = reference.scope;
        filter['defaultDailyDashboardLayout.id'] = reference.id;
      } else {
        await ensureUser(userId);
      }
      const result = await users.updateOne(filter, { $set: defaultUpdates(action, reference, layout) });
      if (!result.matchedCount) throw problem(409, 'Your default layout changed. Reopen Load Layout and try again.');
    }
    return { layout: { ...entry, layout, scope: reference.scope }, preferences: await users.findOne({ userId }) || { userId } };
  }

  return {
    async list(userId) {
      const [system, user] = await Promise.all([
        systemPreferences.ensureSystemPreferences(db, config), users.findOne({ userId })
      ]);
      const entries = (library, scope) => Object.values(library || {}).map(entry => ({ ...entry, scope }));
      return {
        layouts: [...entries(system?.dailyDashboardLayouts, 'system'), ...entries(user?.dailyDashboardLayouts, 'user')]
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) || a.scope.localeCompare(b.scope)),
        defaultLayout: user?.defaultDailyDashboardLayout || null
      };
    },
    async load(userId, reference) {
      const action = defaultAction(reference, true);
      try { reference = validateReference(reference); }
      catch { throw problem(400, 'Select a valid daily layout.'); }
      const owner = reference.scope === 'system'
        ? await systemPreferences.ensureSystemPreferences(db, config)
        : await users.findOne({ userId });
      const entry = owner?.dailyDashboardLayouts?.[reference.id];
      if (!entry) throw problem(404, 'This daily layout is no longer available. Refresh the list and choose another layout.');
      return activate(userId, reference, entry, sanitizeDailyLayout(entry.layout), action);
    },
    async create(userId, scope, input) {
      const action = defaultAction(input);
      if (!['user', 'system'].includes(scope)) throw problem(400, 'Choose User or System.');
      const { id, name } = normalizeName(input?.name);
      const layout = sanitizeDailyLayout(input?.layout);
      const entry = { id, name, layout, createdAt: new Date().toISOString() };
      const reference = { scope, id };
      const path = 'dailyDashboardLayouts.' + id;
      if (scope === 'system') await systemPreferences.ensureSystemPreferences(db, config);
      else await ensureUser(userId);
      const collection = scope === 'system' ? systems : users;
      const identity = scope === 'system' ? { _id: systemPreferences.SINGLETON_ID } : { userId };
      const updates = { [path]: entry, 'timestamps.update': new Date() };
      if (scope === 'user' && action !== 'keep') Object.assign(updates, defaultUpdates(action, reference, layout));
      // A conditional update also prevents simultaneous creates from replacing a saved definition.
      const result = await collection.updateOne({ ...identity, [path]: { $exists: false } }, { $set: updates });
      if (!result.matchedCount) throw problem(409, 'A layout with this name already exists in ' +
        (scope === 'system' ? 'System layouts.' : 'your User layouts.') + ' Choose another name.');
      if (scope === 'user') return { layout: { ...entry, scope }, preferences: await users.findOne({ userId }) };
      try {
        return await activate(userId, reference, entry, layout, action);
      } catch (error) {
        throw Object.assign(problem(503, 'The System layout was created. Retry to finish loading it.'), {
          createdLayoutRef: reference
        });
      }
    }
  };
}

function registerDailyLayoutRoutes(router, dependencies) {
  const { requireUser, requirePermissionLevel } = dependencies;
  const store = createDailyLayoutStore(dependencies);
  const authenticate = (req, res, next) => {
    if (req.tokenPayload?.bypassed || !req.authUserId) {
      return res.status(401).json({ error: 'Log in to use saved daily layouts.' });
    }
    next();
  };
  const handle = action => async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    try { res.json(await action(req)); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message, ...(error.createdLayoutRef ? { createdLayoutRef: error.createdLayoutRef } : {}) });
      next(error);
    }
  };
  const access = [requireUser, authenticate, requirePermissionLevel(7)];
  router.get('/daily-layouts', ...access, handle(req => store.list(req.authUserId)));
  router.post('/daily-layouts/user', ...access, handle(req => store.create(req.authUserId, 'user', req.body)));
  router.post('/daily-layouts/system', ...access, handle(req => store.create(req.authUserId, 'system', req.body)));
  router.post('/daily-layouts/load', ...access, handle(req => store.load(req.authUserId, req.body)));
}

module.exports = { createDailyLayoutStore, registerDailyLayoutRoutes };
