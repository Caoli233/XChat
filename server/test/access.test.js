'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createChatServer } = require('../src/app');

let context;
let baseUrl;
let dataDir;

async function request(route, { method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}/api${route}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { status: response.status, data: await response.json() };
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingxing-access-test-'));
  context = createChatServer({
    dataDir,
    jwtSecret: 'access-test-secret',
    inviteCode: 'test-invite',
    maxUsers: 2,
    autoFriend: true
  });
  await new Promise((resolve) => context.server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${context.server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => context.io.close(resolve));
  context.db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('健康检查会公开注册规则', async () => {
  const health = await request('/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.version, '1.1.0');
  assert.equal(health.data.registration.inviteRequired, true);
  assert.equal(health.data.registration.open, true);
  assert.equal(health.data.registration.seatsLeft, 2);
  assert.equal(health.data.registration.maxUsers, 2);
});

test('没有邀请码或邀请码错误都无法注册', async () => {
  const missing = await request('/auth/register', {
    method: 'POST',
    body: { username: 'stranger', nickname: '陌生人', password: 'secret123' }
  });
  assert.equal(missing.status, 403);
  assert.match(missing.data.error, /邀请码/);

  const wrong = await request('/auth/register', {
    method: 'POST',
    body: { username: 'stranger', nickname: '陌生人', password: 'secret123', inviteCode: 'wrong-code' }
  });
  assert.equal(wrong.status, 403);
  assert.equal(context.db.prepare('SELECT COUNT(*) AS total FROM users').get().total, 0);
});

test('两个名额用满后自动互加联系人并拒绝第三人', async () => {
  const first = await request('/auth/register', {
    method: 'POST',
    body: {
      username: 'tester', nickname: '测试用户', password: 'secret123', inviteCode: 'test-invite'
    }
  });
  assert.equal(first.status, 201);

  const second = await request('/auth/register', {
    method: 'POST',
    body: {
      username: 'friend', nickname: '朋友', password: 'secret456', inviteCode: 'test-invite'
    }
  });
  assert.equal(second.status, 201);

  const token = second.data.token;
  const contacts = await fetch(`${baseUrl}/api/contacts`, {
    headers: { authorization: `Bearer ${token}` }
  }).then((response) => response.json());
  assert.equal(contacts.contacts.length, 1);
  assert.equal(contacts.contacts[0].username, 'caolixing');

  const health = await request('/health');
  assert.equal(health.data.registration.seatsLeft, 0);
  assert.equal(health.data.registration.open, false);

  const third = await request('/auth/register', {
    method: 'POST',
    body: {
      username: 'third', nickname: '第三个人', password: 'secret789', inviteCode: 'test-invite'
    }
  });
  assert.equal(third.status, 403);
  assert.match(third.data.error, /名额已满/);
  assert.equal(context.db.prepare('SELECT COUNT(*) AS total FROM users').get().total, 2);
});
