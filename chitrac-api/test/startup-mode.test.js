const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { startForConfigurationState, closeListeners } = require('../modules/startupMode');

function startup(emptyByCall) {
  const calls = [];
  let call = 0;
  const run = () => startForConfigurationState({
    db: {}, config: {},
    findEmptyCollections: async () => {
      const result = emptyByCall[Math.min(call++, emptyByCall.length - 1)];
      if (result instanceof Error) throw result;
      return result;
    },
    seedDefaultUsers: async () => {},
    seedSystemCollections: async () => { calls.push(['seed']); },
    startSetup: async empty => { calls.push(['setup', empty]); },
    startNormal: async () => { calls.push(['normal']); },
  });
  return { run, calls };
}

test('an empty user-managed collection starts setup mode', async () => {
  const { run, calls } = startup([['config-user']]);
  assert.equal(await run(), 'setup');
  assert.deepEqual(calls, [['seed'], ['setup', ['config-user']]]);
});

test('fully configured databases start the normal API only', async () => {
  const { run, calls } = startup([[]]);
  assert.equal(await run(), 'normal');
  assert.deepEqual(calls, [['seed'], ['normal']]);
});

test('a database read failure stops startup instead of choosing a mode', async () => {
  const { run, calls } = startup([Object.assign(new Error('not authorized'), { code: 13 })]);
  await assert.rejects(run(), /not authorized/);
  assert.deepEqual(calls, []);
});

test('restarting after loading defaults re-checks the database and starts normally', async () => {
  const { run, calls } = startup([['config-item'], []]);
  assert.equal(await run(), 'setup');
  assert.equal(await run(), 'normal');
  assert.deepEqual(calls, [['seed'], ['setup', ['config-item']], ['seed'], ['normal']]);
});

function listenOnFreePort(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server.address().port));
  });
}

test('closing listeners frees the port even while a request is still open', async t => {
  let requestArrived;
  const arrived = new Promise(resolve => { requestArrived = resolve; });
  const server = http.createServer(() => requestArrived()); // never responds
  const port = await listenOnFreePort(server);
  const agent = new http.Agent({ keepAlive: true });
  t.after(() => agent.destroy());

  const request = http.get({ host: '127.0.0.1', port, agent, path: '/stuck' });
  request.on('error', () => {}); // expected: the socket is destroyed by the force close
  await arrived;

  let closed = false;
  const closing = closeListeners([server, null], { forceCloseAfterMs: 200 }).then(() => { closed = true; });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(closed, false, 'waits for the open request before the force-close deadline');
  await closing;

  const next = http.createServer((req, res) => res.end('normal'));
  t.after(() => next.close());
  assert.equal(await listenOnFreePort(next, port), port, 'the next startup can bind the same port');
});

test('listeners that never started listening are treated as already closed', async () => {
  await closeListeners([http.createServer()], { forceCloseAfterMs: 50 });
});
