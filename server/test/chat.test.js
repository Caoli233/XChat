'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: createClient } = require('socket.io-client');
const { createChatServer } = require('../src/app');

let context;
let baseUrl;
let dataDir;

async function request(route, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${baseUrl}/api${route}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  return { status: response.status, data };
}

function connected(socket) {
  return new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingxing-chat-test-'));
  context = createChatServer({ dataDir, jwtSecret: 'integration-test-secret' });
  await new Promise((resolve) => context.server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${context.server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => context.io.close(resolve));
  context.db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('健康检查、注册、登录和输入校验', async () => {
  const health = await request('/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.name, 'XChat');

  const invalid = await request('/auth/register', {
    method: 'POST',
    body: { username: 'x', nickname: '短用户名', password: '123456' }
  });
  assert.equal(invalid.status, 400);

  const alice = await request('/auth/register', {
    method: 'POST',
    body: { username: 'alice', nickname: '爱丽丝', password: 'secret123' }
  });
  assert.equal(alice.status, 201);
  assert.equal(alice.data.user.username, 'alice');
  assert.ok(alice.data.token);

  const duplicate = await request('/auth/register', {
    method: 'POST',
    body: { username: 'ALICE', nickname: '重复账号', password: 'secret123' }
  });
  assert.equal(duplicate.status, 409);

  const bob = await request('/auth/register', {
    method: 'POST',
    body: { username: 'bob', nickname: '鲍勃', password: 'secret456' }
  });
  assert.equal(bob.status, 201);

  const wrongPassword = await request('/auth/login', {
    method: 'POST',
    body: { username: 'alice', password: 'wrong-password' }
  });
  assert.equal(wrongPassword.status, 401);

  const login = await request('/auth/login', {
    method: 'POST',
    body: { username: 'alice', password: 'secret123' }
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.nickname, '爱丽丝');

  const me = await request('/me', { token: login.data.token });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.username, 'alice');
});

test('搜索并添加联系人', async () => {
  const aliceLogin = await request('/auth/login', {
    method: 'POST', body: { username: 'alice', password: 'secret123' }
  });
  const token = aliceLogin.data.token;
  const search = await request('/users/search?q=bob', { token });
  assert.equal(search.status, 200);
  assert.equal(search.data.users.length, 1);
  assert.equal(search.data.users[0].nickname, '鲍勃');

  const added = await request('/contacts', {
    method: 'POST', token, body: { userId: search.data.users[0].id }
  });
  assert.equal(added.status, 201);

  const contacts = await request('/contacts', { token });
  assert.equal(contacts.data.contacts.length, 1);
  assert.equal(contacts.data.contacts[0].username, 'bob');

  const addSelf = await request('/contacts', {
    method: 'POST', token, body: { userId: aliceLogin.data.user.id }
  });
  assert.equal(addSelf.status, 400);
});

test('两名用户通过 Socket.IO 实时聊天并保存已读状态', async () => {
  const [aliceLogin, bobLogin] = await Promise.all([
    request('/auth/login', { method: 'POST', body: { username: 'alice', password: 'secret123' } }),
    request('/auth/login', { method: 'POST', body: { username: 'bob', password: 'secret456' } })
  ]);
  const aliceToken = aliceLogin.data.token;
  const bobToken = bobLogin.data.token;
  const aliceId = aliceLogin.data.user.id;
  const bobId = bobLogin.data.user.id;
  const aliceSocket = createClient(baseUrl, { auth: { token: aliceToken }, transports: ['websocket'] });
  const bobSocket = createClient(baseUrl, { auth: { token: bobToken }, transports: ['websocket'] });

  try {
    await Promise.all([connected(aliceSocket), connected(bobSocket)]);
    const received = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待实时消息超时')), 5000);
      bobSocket.once('message:new', (message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });

    const acknowledgement = await aliceSocket.timeout(5000).emitWithAck('message:send', {
      toUserId: bobId,
      text: '你好，XChat！',
      clientId: 'test-client-message-1'
    });
    assert.equal(acknowledgement.ok, true);
    const bobMessage = await received;
    assert.equal(bobMessage.text, '你好，XChat！');
    assert.equal(bobMessage.senderId, aliceId);
    assert.equal(bobMessage.recipientId, bobId);

    const duplicate = await aliceSocket.timeout(5000).emitWithAck('message:send', {
      toUserId: bobId,
      text: '这条不应重复入库',
      clientId: 'test-client-message-1'
    });
    assert.equal(duplicate.message.id, acknowledgement.message.id);

    const bobConversations = await request('/conversations', { token: bobToken });
    assert.equal(bobConversations.data.conversations.length, 1);
    assert.equal(bobConversations.data.conversations[0].unread, 1);
    assert.equal(bobConversations.data.conversations[0].lastMessage.text, '你好，XChat！');

    const history = await request(`/messages/${aliceId}`, { token: bobToken });
    assert.equal(history.data.messages.length, 1);
    assert.equal(history.data.messages[0].text, '你好，XChat！');

    const marked = await request(`/messages/${aliceId}/read`, { method: 'POST', token: bobToken });
    assert.equal(marked.data.updated, 1);
    const readConversations = await request('/conversations', { token: bobToken });
    assert.equal(readConversations.data.conversations[0].unread, 0);

    const emptyMessage = await aliceSocket.timeout(5000).emitWithAck('message:send', {
      toUserId: bobId,
      text: '   '
    });
    assert.equal(emptyMessage.ok, false);
  } finally {
    aliceSocket.disconnect();
    bobSocket.disconnect();
  }
});
