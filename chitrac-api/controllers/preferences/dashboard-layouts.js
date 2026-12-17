const { normalizeName, validateReference, problem } = require('../../utils/productionLayouts');

function createLayoutStore({ db, config, systemPreferences }, { dashboard, sanitize, legacyPath, validate }) {
  const library = dashboard + 'DashboardLayouts';
  const defaultField = 'default' + dashboard[0].toUpperCase() + dashboard.slice(1) + 'DashboardLayout';
  const mobileField = 'defaultMobileDashboardLayouts.' + dashboard;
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

  function defaultActions(input, allowClear = false) {
    if (input?.clearDefault !== undefined && (!allowClear || input.clearDefault !== true || input.setAsDefault !== false)) {
      throw problem(400, 'Clear the default only when loading without setting a default.');
    }
    const mobile = input?.mobileDefault;
    if (mobile !== undefined && mobile !== 'set' && !(allowClear && mobile === 'clear')) {
      throw problem(400, 'Invalid mobile default action.');
    }
    const changes = {};
    if (mobile) changes[mobileField] = mobile;
    if (input?.setAsDefault === undefined) {
      if (!mobile && legacyPath) changes[defaultField] = 'legacy';
    } else if (typeof input.setAsDefault !== 'boolean') {
      throw problem(400, 'setAsDefault must be a boolean.');
    } else if (input.setAsDefault || input.clearDefault) {
      changes[defaultField] = input.setAsDefault ? 'set' : 'clear';
    }
    return changes;
  }

  function defaultUpdates(changes, reference, layout) {
    const updates = { 'timestamps.update': new Date() };
    for (const [field, action] of Object.entries(changes)) {
      updates[field] = action === 'clear' ? null : reference;
      if (action === 'legacy') updates[legacyPath] = layout;
    }
    return updates;
  }

  async function activate(userId, reference, entry, layout, changes) {
    if (Object.keys(changes).length) {
      const filter = { userId };
      for (const [field, action] of Object.entries(changes)) {
        if (action !== 'clear') continue;
        filter[field + '.scope'] = reference.scope;
        filter[field + '.id'] = reference.id;
      }
      if (!Object.values(changes).includes('clear')) await ensureUser(userId);
      const result = await users.updateOne(filter, { $set: defaultUpdates(changes, reference, layout) });
      if (!result.matchedCount) throw problem(409, 'Your default layout changed. Reopen Load Layout and try again.');
    }
    return { layout: { ...entry, layout, scope: reference.scope }, preferences: await users.findOne({ userId }) || { userId } };
  }

  return {
    async list(userId) {
      const [system, user] = await Promise.all([
        systemPreferences.ensureSystemPreferences(db, config), users.findOne({ userId })
      ]);
      // Startup resolves defaults from this list. Ignore unusable snapshots without losing valid siblings.
      const entries = (definitions, scope) => Object.values(definitions || {})
        .filter(entry => typeof entry?.name === 'string' && (!validate || validate(entry.layout)))
        .map(entry => ({ ...entry, scope }));
      return {
        layouts: [...entries(system?.[library], 'system'), ...entries(user?.[library], 'user')]
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) || a.scope.localeCompare(b.scope)),
        defaultLayout: user?.[defaultField] || null,
        defaultMobileLayout: user?.defaultMobileDashboardLayouts?.[dashboard] || null
      };
    },
    async load(userId, reference) {
      const actions = defaultActions(reference, true);
      try { reference = validateReference(reference); }
      catch { throw problem(400, 'Select a valid dashboard layout.'); }
      const owner = reference.scope === 'system'
        ? await systemPreferences.ensureSystemPreferences(db, config)
        : await users.findOne({ userId });
      const entry = owner?.[library]?.[reference.id];
      if (!entry) throw problem(404, 'This dashboard layout is no longer available. Refresh the list and choose another layout.');
      return activate(userId, reference, entry, sanitize(entry.layout), actions);
    },
    async create(userId, scope, input) {
      const actions = defaultActions(input);
      if (!['user', 'system'].includes(scope)) throw problem(400, 'Choose User or System.');
      const { id, name } = normalizeName(input?.name);
      const layout = sanitize(input?.layout);
      const entry = { id, name, layout, createdAt: new Date().toISOString() };
      const reference = { scope, id };
      const path = library + '.' + id;
      if (scope === 'system') await systemPreferences.ensureSystemPreferences(db, config);
      else await ensureUser(userId);
      const collection = scope === 'system' ? systems : users;
      const identity = scope === 'system' ? { _id: systemPreferences.SINGLETON_ID } : { userId };
      const updates = { [path]: entry, 'timestamps.update': new Date() };
      if (scope === 'user') Object.assign(updates, defaultUpdates(actions, reference, layout));
      // A conditional update also prevents simultaneous creates from replacing a saved definition.
      const result = await collection.updateOne({ ...identity, [path]: { $exists: false } }, { $set: updates });
      if (!result.matchedCount) throw problem(409, 'A layout with this name already exists in ' +
        (scope === 'system' ? 'System layouts.' : 'your User layouts.') + ' Choose another name.');
      if (scope === 'user') return { layout: { ...entry, scope }, preferences: await users.findOne({ userId }) };
      try {
        return await activate(userId, reference, entry, layout, actions);
      } catch (error) {
        throw Object.assign(problem(503, 'The System layout was created. Retry to finish loading it.'), {
          createdLayoutRef: reference
        });
      }
    }
  };
}

function registerLayoutRoutes(router, dependencies, options) {
  const base = '/' + options.dashboard + '-layouts';
  const { requireUser, requirePermissionLevel } = dependencies;
  const store = createLayoutStore(dependencies, options);
  const authenticate = (req, res, next) => {
    if (req.tokenPayload?.bypassed || !req.authUserId) {
      return res.status(401).json({ error: 'Log in to use saved dashboard layouts.' });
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
  router.get(base, ...access, handle(req => store.list(req.authUserId)));
  router.post(base + '/user', ...access, handle(req => store.create(req.authUserId, 'user', req.body)));
  router.post(base + '/system', ...access, handle(req => store.create(req.authUserId, 'system', req.body)));
  router.post(base + '/load', ...access, handle(req => store.load(req.authUserId, req.body)));
}

module.exports = { createLayoutStore, registerLayoutRoutes };
