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
  assert.equal(empty.logPath, directory);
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

test('Datafeed restart failures return a message that explains the cause', async t => {
  let failWith;
  t.mock.method(childProcess, 'execFile', (file, args, options, callback) => callback(failWith, '', failWith.stderr || ''));
  t.mock.method(os, 'platform', () => 'linux');
  const controllerPath = require.resolve('../controllers/utilities');
  delete require.cache[controllerPath];
  t.after(() => delete require.cache[controllerPath]);
  const logged = [];
  const router = require('../controllers/utilities')({ logger: { info() {}, warn() {}, error: message => logged.push(message) } });
  const route = router.stack.map(layer => layer.route).find(r => r?.path === '/datafeed/restart');
  const [guard, action] = route.stack;

  async function restartFailingWith(error) {
    failWith = error;
    const req = { headers: {}, authUser: { permissions: { level: 0 } } };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await guard.handle(req, res, () => action.handle(req, res));
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.success, false);
    return res.body.error;
  }

  function exitError(code, stderr) {
    return Object.assign(new Error(`Command failed: sudo -n /usr/bin/systemctl restart\n${stderr}`), { code, stderr });
  }

  assert.match(await restartFailingWith(exitError(1, 'sudo: a password is required')), /sudoers rule missing/);
  assert.match(await restartFailingWith(exitError(1, 'Sorry, user chitrac is not allowed to execute \'/usr/bin/systemctl restart chitrac-datafeed-api.service\' as root on alpha.')), /sudoers rule missing/);
  assert.match(await restartFailingWith(exitError(5, 'Failed to restart chitrac-datafeed-api.service: Unit chitrac-datafeed-api.service not found.')), /chitrac-datafeed-api\.service was not found/);
  assert.match(await restartFailingWith(exitError(5, 'Fehler: Unit nicht gefunden.')), /was not found/, 'exit code 5 is recognised without English output');
  assert.match(await restartFailingWith(exitError(1, 'Job for chitrac-datafeed-api.service failed because the control process exited with error code.')), /failed to start/);
  assert.match(await restartFailingWith(Object.assign(new Error('spawn sudo ENOENT'), { code: 'ENOENT' })), /sudo is not available/);
  assert.match(await restartFailingWith(Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM', stderr: '' })), /timed out/);
  assert.match(await restartFailingWith(exitError(1, 'something unexpected')), /Could not confirm/);

  assert.ok(logged.some(message => message.includes('a password is required')), 'raw stderr is kept in the server log');
});

test('the Node.js log folder follows the install location and the Datafeed unit name is configurable but safe', t => {
  const configPath = require.resolve('../modules/config');
  const original = process.env.DATAFEED_SERVICE_NAME;
  const warn = t.mock.method(console, 'warn', () => {});
  t.after(() => {
    if (original === undefined) delete process.env.DATAFEED_SERVICE_NAME;
    else process.env.DATAFEED_SERVICE_NAME = original;
    delete require.cache[configPath];
  });
  function loadConfig(serviceName) {
    if (serviceName === undefined) delete process.env.DATAFEED_SERVICE_NAME;
    else process.env.DATAFEED_SERVICE_NAME = serviceName;
    delete require.cache[configPath];
    return require('../modules/config');
  }

  const defaults = loadConfig('');
  assert.equal(defaults.logsDir, path.join(__dirname, '..', 'logs'));
  assert.equal(defaults.datafeedServiceName, 'chitrac-datafeed-api.service');
  assert.equal(loadConfig('chitrac-datafeed').datafeedServiceName, 'chitrac-datafeed.service');
  assert.equal(loadConfig('datafeed@site2.service').datafeedServiceName, 'datafeed@site2.service');
  for (const unsafe of ['--force', 'a b.service', '../etc/x.service', 'x.service; reboot']) {
    assert.equal(loadConfig(unsafe).datafeedServiceName, 'chitrac-datafeed-api.service', unsafe);
  }
  assert.equal(warn.mock.callCount(), 4);
});
