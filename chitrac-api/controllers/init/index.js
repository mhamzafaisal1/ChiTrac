const express = require('express');
const { collectionNames, emptyDefaultCollections, initializeConfigCollections } = require('../../modules/initializeConfigCollections');
const { applyCustomSetup, readPendingSetup, readWizard, SetupInputError } = require('../../modules/customConfigurationSetup');

module.exports = function createInitController({ db, config, logger }, restart) {
  const router = express.Router();
  let state = 'setup';
  let restartStarted = false;

  function restartOnce() {
    if (restartStarted) return;
    restartStarted = true;
    restart();
  }

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/status', (req, res) => res.json({ state }));

  function requireSetupJson(req, res, next) {
    const requestSite = req.get('Sec-Fetch-Site');
    if (requestSite && requestSite !== 'same-origin' && requestSite !== 'none') {
      return res.status(403).json({ error: 'Open the setup page on this ChiTrac server.' });
    }
    if (!req.is('application/json')) {
      return res.status(415).json({ error: 'The setup request must be JSON.' });
    }
    return next();
  }

  router.post('/wizard/open', requireSetupJson, async (req, res) => {
    try {
      return res.json(await readWizard(db, config));
    } catch (error) {
      logger.error('Could not open custom configuration setup:', error.message);
      return res.status(500).json({ error: 'Could not load the setup options. Check the server status and try again.' });
    }
  });

  function safelyApply(action, failureMessage) {
    return async (req, res) => {
      if (state === 'seeding') return res.status(409).json({ state });
      if (state === 'restarting') return res.status(202).json({ state });

      state = 'seeding';
      try {
        const result = await action(req);
        if (result === 'setup') {
          state = 'setup';
          return res.json({ state });
        }
      } catch (error) {
        state = 'setup';
        if (error instanceof SetupInputError) {
          return res.status(422).json({ error: error.message, step: error.step });
        }
        logger.error('Could not initialize ChiTrac configuration:', error.message);
        return res.status(500).json({ error: failureMessage });
      }

      state = 'restarting';
      // Restart even if the installer closed the page while the database writes ran.
      if (res.destroyed) return restartOnce();
      res.once('finish', restartOnce);
      res.once('close', restartOnce);
      return res.status(202).json({ state });
    };
  }

  router.post('/defaults', requireSetupJson, safelyApply(async () => {
    if (await readPendingSetup(db)) throw new SetupInputError('Open custom setup to resume the saved configuration.');
    await initializeConfigCollections(db, config, {
      onResult: row => logger.info(`${row.collection}: ${row.status} (${row.count} documents)`),
    });
    const remaining = await emptyDefaultCollections(db, config, { ignoreDefaultUsers: true });
    if (remaining.some(name => name !== collectionNames(config).userCollectionName)) {
      throw new Error(`Required collections still empty: ${remaining.join(', ')}`);
    }
    return remaining.length ? 'setup' : 'restarting';
  }, 'Could not finish loading defaults. Check the server log and try again.'));

  router.post('/wizard/apply', requireSetupJson, express.json({ limit: '1mb' }), safelyApply(
    req => applyCustomSetup(db, config, req.body?.draft, req.body?.resume === true),
    'Could not finish saving. Check the server log and retry from Review.'));
  router.use((error, req, res, next) => {
    if (error.status === 413) return res.status(413).json({ error: 'The submitted configuration is too large.' });
    if (error.status === 400) return res.status(400).json({ error: 'The submitted configuration is not valid JSON.' });
    return next(error);
  });

  return router;
};
