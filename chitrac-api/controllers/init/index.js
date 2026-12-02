const express = require('express');
const { emptyDefaultCollections, initializeConfigCollections } = require('../../modules/initializeConfigCollections');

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

  router.post('/defaults', async (req, res) => {
    const requestSite = req.get('Sec-Fetch-Site');
    if (requestSite && requestSite !== 'same-origin' && requestSite !== 'none') {
      return res.status(403).json({ error: 'Open the setup page on this ChiTrac server to load defaults.' });
    }
    if (!req.is('application/json')) {
      return res.status(415).json({ error: 'The setup request must be JSON.' });
    }
    if (state === 'seeding') {
      return res.status(409).json({ state });
    }
    if (state === 'restarting') {
      return res.status(202).json({ state });
    }

    state = 'seeding';
    try {
      await initializeConfigCollections(db, config, {
        onResult: row => logger.info(`${row.collection}: ${row.status} (${row.count} documents)`),
      });
      const remaining = await emptyDefaultCollections(db, config);
      if (remaining.length) throw new Error(`Required collections still empty: ${remaining.join(', ')}`);
    } catch (error) {
      state = 'setup';
      logger.error('Could not initialize ChiTrac configuration:', error);
      return res.status(500).json({ error: 'Could not finish loading defaults. Check the server log and try again.' });
    }

    state = 'restarting';
    // Restart even if the installer closed the page while the database writes ran.
    if (res.destroyed) return restartOnce();
    res.once('finish', restartOnce);
    res.once('close', restartOnce);
    return res.status(202).json({ state });
  });

  return router;
};
