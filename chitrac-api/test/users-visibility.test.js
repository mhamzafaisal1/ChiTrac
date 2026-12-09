const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const config = require('../modules/config');
const createUsersController = require('../controllers/users');

test('Users API scopes accounts and available roles to the stored permissions of the signed-in user', async t => {
  const previous = { jwtSecret: config.jwtSecret, enableApiTokenCheck: config.enableApiTokenCheck };
  Object.assign(config, { jwtSecret: 'users-visibility-test-secret', enableApiTokenCheck: true });
  t.after(() => Object.assign(config, previous));

  const account = (username, level) => ({
    _id: new ObjectId(), local: { username, password: 'not-for-the-response' }, active: true,
    ...(level === undefined ? {} : { permissions: { level } }),
  });
  const accounts = [account('root', 0), account('admin', 1), account('manager', 2), account('user', 3), account('legacy')];
  const appliedFilters = [];
  const collection = {
    async findOne({ _id }) { return accounts.find(user => user._id.equals(_id)) ?? null; },
    find(filter) {
      appliedFilters.push(filter);
      const minimum = filter.$or[0]['permissions.level'].$gte;
      return { sort() { return this; }, async toArray() {
        return accounts.filter(user => user.permissions?.level === undefined || user.permissions.level >= minimum);
      } };
    },
  };
  const app = express();
  app.use('/api/users', createUsersController({ db: { collection: () => collection } }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}/api/users`;

  for (const [callerIndex, expected] of [[0, ['root', 'admin', 'manager', 'user', 'legacy']],
    [1, ['admin', 'manager', 'user', 'legacy']], [2, ['manager', 'user', 'legacy']]]) {
    const token = jwt.sign({ userId: accounts[callerIndex]._id.toString(), permissions: { level: 0 } }, config.jwtSecret);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.users.map(user => user.username), expected);
    assert.ok(body.roles.every(role => role.level >= callerIndex));
    assert.doesNotMatch(JSON.stringify(body), /not-for-the-response/);
  }
  assert.deepEqual(appliedFilters.map(filter => filter.$or[0]['permissions.level'].$gte), [0, 1, 2]);
});
