const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { readNodeLogStorage } = require('../utils/nodeLogStorage');

test('log storage counts active and rotated log files and reports filesystem space', async t => {
  const tempRoot = await realpath(os.tmpdir());
  const directory = await realpath(await mkdtemp(path.join(tempRoot, 'chitrac-log-storage-')));
  assert.equal(path.dirname(directory), tempRoot);
  t.after(() => rm(directory, { recursive: true, force: true }));

  const empty = await readNodeLogStorage(directory);
  assert.equal(empty.logSizeBytes, 0);
  assert.ok(Number.isSafeInteger(empty.diskAvailableBytes) && empty.diskAvailableBytes >= 0);

  await Promise.all([
    writeFile(path.join(directory, '2026-12-01_http.log'), '123'),
    writeFile(path.join(directory, '2026-11-30_error.log.gz'), '12345'),
    writeFile(path.join(directory, '2026-11-30_http.log.1.gz'), '1234567'),
    writeFile(path.join(directory, 'rotation-audit.json'), 'metadata'),
    mkdir(path.join(directory, 'archive.log')),
  ]);
  assert.equal((await readNodeLogStorage(directory)).logSizeBytes, 15);
  await assert.rejects(readNodeLogStorage(path.join(directory, 'missing')), { code: 'ENOENT' });
});

test('Datafeed restart requires level 0 and waits for the fixed systemd action', async t => {
  let completeCommand;
  const command = t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    completeCommand = callback;
  });
  const router = require('../controllers/utilities')({ logger: { info() {}, warn() {}, error() {} } });
  let platform = 'win32';
  t.mock.method(os, 'platform', () => platform);
  const routes = router.stack.map(layer => layer.route).filter(Boolean);

  function invoke(routePath, req) {
    const [guard, action] = routes.find(route => route.path === routePath).stack;
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    const done = guard.handle({ headers: {}, ...req }, res, () => action.handle(req, res));
    return { res, done };
  }

  const restartPath = '/datafeed/restart';
  const root = { authUser: { permissions: { level: 0 } } };
  const operator = { authUser: { permissions: { level: 2 } } };
  assert.equal(invoke(restartPath, operator).res.statusCode, 403);
  assert.equal(invoke('/logs/nodejs/storage', operator).res.statusCode, 403);
  assert.equal(invoke(restartPath, root).res.statusCode, 501);
  assert.equal(command.mock.callCount(), 0);

  platform = 'linux';
  const restart = invoke(restartPath, { ...root, body: { service: 'another.service' } });
  assert.equal(restart.res.body, undefined);
  assert.equal(invoke(restartPath, root).res.statusCode, 409);
  assert.equal(invoke('/reboot', root).res.statusCode, 409);
  assert.equal(command.mock.callCount(), 1);
  const [binary, args] = command.mock.calls[0].arguments;
  assert.equal(binary, 'sudo');
  assert.deepEqual(args, ['-n', '/usr/bin/systemctl', 'restart', 'chitrac-datafeed-api.service']);
  completeCommand(null, '', '');
  await restart.done;
  assert.equal(restart.res.body.success, true);

  const failed = invoke(restartPath, root);
  completeCommand(new Error('authentication required'), '', 'authentication required');
  await failed.done;
  assert.equal(failed.res.statusCode, 500);
  assert.equal(failed.res.body.success, false);
});
