const { lstat, readdir, statfs } = require('node:fs/promises');
const path = require('node:path');

const logFilename = /\.log(?:\.\d+)?(?:\.gz)?$/i;

async function readNodeLogStorage(logDirectory) {
  const [entries, filesystem] = await Promise.all([
    readdir(logDirectory, { withFileTypes: true }),
    statfs(logDirectory),
  ]);
  let logSizeBytes = 0;

  for (const entry of entries) {
    if (!entry.isFile() || !logFilename.test(entry.name)) continue;

    try {
      const stats = await lstat(path.join(logDirectory, entry.name));
      if (stats.isFile()) logSizeBytes += stats.size;
    } catch (error) {
      // Rotation or cleanup may remove a file between readdir and lstat.
      if (error.code !== 'ENOENT') throw error;
    }
  }

  return { logPath: logDirectory, logSizeBytes, diskAvailableBytes: filesystem.bavail * filesystem.bsize };
}

module.exports = { readNodeLogStorage };
