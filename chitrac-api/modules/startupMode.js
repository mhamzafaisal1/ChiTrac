const { emptyDefaultCollections } = require('./initializeConfigCollections');

const FORCE_CLOSE_AFTER_MS = 5000;

// Starts setup mode when any default-backed configuration collection is empty,
// otherwise the normal API. Database read errors propagate so startup fails
// loudly instead of treating an unreachable database as an empty one.
async function startForConfigurationState({
  db,
  config,
  startSetup,
  startNormal,
  findEmptyCollections = emptyDefaultCollections,
  hasPendingSetup = async () => false,
}) {
  const [emptyCollections, pending] = await Promise.all([findEmptyCollections(db, config), hasPendingSetup(db)]);
  if (emptyCollections.length || pending) {
    await startSetup(emptyCollections);
    return 'setup';
  }
  await startNormal();
  return 'normal';
}

// Closes HTTP/HTTPS listeners so the port can be reused by the next startup.
// Idle keep-alive sockets close immediately; sockets still busy after
// forceCloseAfterMs are destroyed so one slow request cannot block the switch.
function closeListeners(listeners, { forceCloseAfterMs = FORCE_CLOSE_AFTER_MS } = {}) {
  return Promise.all(listeners.filter(Boolean).map(listener => new Promise((resolve, reject) => {
    const forceClose = setTimeout(() => listener.closeAllConnections?.(), forceCloseAfterMs);
    forceClose.unref?.();
    listener.close(error => {
      clearTimeout(forceClose);
      // A listener that never bound (for example HTTPS without certificates) has nothing to close.
      if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') return reject(error);
      return resolve();
    });
    listener.closeIdleConnections?.();
  })));
}

module.exports = { startForConfigurationState, closeListeners, FORCE_CLOSE_AFTER_MS };
