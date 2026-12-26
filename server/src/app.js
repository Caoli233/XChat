'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');

const isoNow = () => new Date().toISOString();
const asyncRoute = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

function publicUser(row, onlineUsers) {
  if (!row) return null;
  return {
    id: Number(row.id),
    username: row.username,
    nickname: row.nickname,
    createdAt: row.created_at,
    ...(onlineUsers ? { online: onlineUsers.has(Number(row.id)) } : {})
  };
}

function publicMessage(row) {
  return {
    id: Number(row.id),
    senderId: Number(row.sender_id),
    recipientId: Number(row.recipient_id),
    text: row.text,
    clientId: row.client_id || null,
    createdAt: row.created_at,
    readAt: row.read_at || null
  };
}

function persistentSecret(dataDir, configuredSecret) {
  if (configuredSecret) return configuredSecret;
  const secretPath = path.join(dataDir, '.jwt-secret');
  try {
    return fs.readFileSync(secretPath, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const secret = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(secretPath, secret, { mode: 0o600 });
    return secret;
  }
}

function createChatServer(options = {}) {
  const projectRoot = path.resolve(__dirname, '../..');
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(__dirname, '../data');
  const webDir = options.webDir || path.join(projectRoot, 'web');
  fs.mkdirSync(dataDir, { recursive: true });

  const db = new DatabaseSync(path.join(dataDir, 'xingxing-chat.sqlite'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      nickname TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS contacts (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      contact_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, contact_id),
      CHECK (user_id <> contact_id)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      client_id TEXT,
      created_at TEXT NOT NULL,
      read_at TEXT,
      CHECK (sender_id <> recipient_id)
    );
    CREATE INDEX IF NOT EXISTS idx_messages_pair
      ON messages(sender_id, recipient_id, id);
    CREATE INDEX IF NOT EXISTS idx_messages_recipient_read
      ON messages(recipient_id, read_at);
  `);

  const jwtSecret = persistentSecret(dataDir, options.jwtSecret || process.env.JWT_SECRET);
  const inviteCode = String(options.inviteCode ?? process.env.INVITE_CODE ?? '').trim();
  const maxUsers = Math.max(Number(options.maxUsers ?? process.env.MAX_USERS ?? 0) || 0, 0);
  const autoFriend = String(options.autoFriend ?? process.env.AUTO_FRIEND ?? 'false').toLowerCase() === 'true';
  const onlineUsers = new Map();
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: '*', methods: ['GET', 'POST'] }
  });

  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false }));
  app.use(cors());
  app.use(express.json({ limit: '64kb' }));
  app.use('/api/auth', rateLimit({
    windowMs: 60_000,
    limit: 40,
    standardHeaders: 'draft-7',
    legacyHeaders: false
  }));

  const issueToken = (user) => jwt.sign(
    { username: user.username },
    jwtSecret,
    { subject: String(user.id), expiresIn: '30d' }
  );

  function authenticate(req, res, next) {
    const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
    if (!match) return res.status(401).json({ error: '请先登录' });
    try {
      const payload = jwt.verify(match[1], jwtSecret);
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(payload.sub));
      if (!user) return res.status(401).json({ error: '账号不存在，请重新登录' });
      req.user = user;
      next();
    } catch {
      return res.status(401).json({ error: '登录已失效，请重新登录' });
    }
  }

  function validId(value) {
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  function userCount() {
    return Number(db.prepare('SELECT COUNT(*) AS total FROM users').get().total);
  }

  function seatsLeft() {
    return maxUsers > 0 ? Math.max(maxUsers - userCount(), 0) : null;
  }

  function inviteMatches(provided) {
    if (!inviteCode) return true;
    const given = Buffer.from(String(provided || ''));
    const expected = Buffer.from(inviteCode);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      name: 'XChat',
      version: '1.1.0',
      time: isoNow(),
      registration: {
        inviteRequired: Boolean(inviteCode),
        open: seatsLeft() !== 0,
        seatsLeft: seatsLeft(),
        maxUsers: maxUsers || null
      }
    });
  });

  app.post('/api/auth/register', asyncRoute(async (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const nickname = String(req.body.nickname || '').trim();
    const password = String(req.body.password || '');
    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      return res.status(400).json({ error: '用户名需为 3–20 位字母、数字或下划线' });
    }
    if (!nickname || [...nickname].length > 20) {
      return res.status(400).json({ error: '昵称需为 1–20 个字符' });
    }
    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({ error: '密码需为 6–128 位' });
    }
    if (!inviteMatches(req.body.inviteCode)) {
      return res.status(403).json({ error: '邀请码不正确，请向管理员索取' });
    }
    if (seatsLeft() === 0) {
      return res.status(403).json({ error: `这个服务器的账号名额已满（上限 ${maxUsers} 个）` });
    }
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existing) return res.status(409).json({ error: '这个用户名已被注册' });

    const passwordHash = await bcrypt.hash(password, 10);
    const createdAt = isoNow();
    if (seatsLeft() === 0) {
      return res.status(403).json({ error: `这个服务器的账号名额已满（上限 ${maxUsers} 个）` });
    }
    try {
      const result = db.prepare(
        'INSERT INTO users (username, nickname, password_hash, created_at) VALUES (?, ?, ?, ?)'
      ).run(username, nickname, passwordHash, createdAt);
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(result.lastInsertRowid));
      if (autoFriend) addMutualContacts(user.id, createdAt);
      res.status(201).json({ token: issueToken(user), user: publicUser(user) });
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) {
        return res.status(409).json({ error: '这个用户名已被注册' });
      }
      throw error;
    }
  }));

  function addMutualContacts(newUserId, createdAt) {
    const others = db.prepare('SELECT id FROM users WHERE id <> ?').all(newUserId);
    const insert = db.prepare(
      'INSERT OR IGNORE INTO contacts (user_id, contact_id, created_at) VALUES (?, ?, ?)'
    );
    for (const other of others) {
      insert.run(newUserId, Number(other.id), createdAt);
      insert.run(Number(other.id), newUserId, createdAt);
    }
  }

  app.post('/api/auth/login', asyncRoute(async (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: '用户名或密码不正确' });
    }
    res.json({ token: issueToken(user), user: publicUser(user) });
  }));

  app.get('/api/me', authenticate, (req, res) => {
    res.json({ user: publicUser(req.user) });
  });

  app.get('/api/users/search', authenticate, (req, res) => {
    const query = String(req.query.q || '').trim();
    if (!query || query.length > 30) return res.status(400).json({ error: '请输入要搜索的用户名或昵称' });
    const like = `%${query}%`;
    const rows = db.prepare(`
      SELECT id, username, nickname, created_at FROM users
      WHERE id <> ? AND (username LIKE ? OR nickname LIKE ?)
      ORDER BY CASE WHEN username = ? THEN 0 ELSE 1 END, nickname COLLATE NOCASE
      LIMIT 20
    `).all(req.user.id, like, like, query.toLowerCase());
    const contactIds = new Set(
      db.prepare('SELECT contact_id FROM contacts WHERE user_id = ?').all(req.user.id)
        .map((row) => Number(row.contact_id))
    );
    res.json({
      users: rows.map((row) => ({
        ...publicUser(row, new Set(onlineUsers.keys())),
        isContact: contactIds.has(Number(row.id))
      }))
    });
  });

  app.get('/api/contacts', authenticate, (req, res) => {
    const rows = db.prepare(`
      SELECT u.id, u.username, u.nickname, u.created_at
      FROM contacts c JOIN users u ON u.id = c.contact_id
      WHERE c.user_id = ? ORDER BY u.nickname COLLATE NOCASE
    `).all(req.user.id);
    res.json({ contacts: rows.map((row) => publicUser(row, new Set(onlineUsers.keys()))) });
  });

  app.post('/api/contacts', authenticate, (req, res) => {
    const contactId = validId(req.body.userId);
    if (!contactId) return res.status(400).json({ error: '联系人编号无效' });
    if (contactId === Number(req.user.id)) return res.status(400).json({ error: '不能添加自己为联系人' });
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(contactId);
    if (!target) return res.status(404).json({ error: '用户不存在' });
    db.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id, created_at) VALUES (?, ?, ?)')
      .run(req.user.id, contactId, isoNow());
    res.status(201).json({ contact: publicUser(target, new Set(onlineUsers.keys())) });
  });

  app.get('/api/conversations', authenticate, (req, res) => {
    const rows = db.prepare(`
      SELECT u.id, u.username, u.nickname, u.created_at,
             m.text AS last_text, m.created_at AS last_at, m.sender_id AS last_sender_id,
             (SELECT COUNT(*) FROM messages um
              WHERE um.sender_id = u.id AND um.recipient_id = ? AND um.read_at IS NULL) AS unread
      FROM users u
      JOIN messages m ON m.id = (
        SELECT mm.id FROM messages mm
        WHERE (mm.sender_id = ? AND mm.recipient_id = u.id)
           OR (mm.sender_id = u.id AND mm.recipient_id = ?)
        ORDER BY mm.id DESC LIMIT 1
      )
      ORDER BY m.id DESC
    `).all(req.user.id, req.user.id, req.user.id);
    res.json({
      conversations: rows.map((row) => ({
        peer: publicUser(row, new Set(onlineUsers.keys())),
        lastMessage: {
          text: row.last_text,
          createdAt: row.last_at,
          senderId: Number(row.last_sender_id)
        },
        unread: Number(row.unread)
      }))
    });
  });

  app.get('/api/messages/:peerId', authenticate, (req, res) => {
    const peerId = validId(req.params.peerId);
    if (!peerId) return res.status(400).json({ error: '聊天对象编号无效' });
    const peer = db.prepare('SELECT * FROM users WHERE id = ?').get(peerId);
    if (!peer) return res.status(404).json({ error: '聊天对象不存在' });
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 200);
    const rows = db.prepare(`
      SELECT * FROM messages
      WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)
      ORDER BY id DESC LIMIT ?
    `).all(req.user.id, peerId, peerId, req.user.id, limit).reverse();
    res.json({
      peer: publicUser(peer, new Set(onlineUsers.keys())),
      messages: rows.map(publicMessage)
    });
  });

  app.post('/api/messages/:peerId/read', authenticate, (req, res) => {
    const peerId = validId(req.params.peerId);
    if (!peerId) return res.status(400).json({ error: '聊天对象编号无效' });
    const readAt = isoNow();
    const result = db.prepare(`
      UPDATE messages SET read_at = ?
      WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL
    `).run(readAt, peerId, req.user.id);
    const payload = { readerId: Number(req.user.id), peerId, readAt };
    io.to(`user:${req.user.id}`).to(`user:${peerId}`).emit('messages:read', payload);
    res.json({ ok: true, updated: Number(result.changes), readAt });
  });

  app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在' }));

  if (fs.existsSync(webDir)) {
    app.use(express.static(webDir));
    app.get('*', (req, res) => res.sendFile(path.join(webDir, 'index.html')));
  }

  app.use((error, req, res, next) => {
    console.error(error);
    if (res.headersSent) return next(error);
    res.status(500).json({ error: '服务器暂时无法处理请求，请稍后重试' });
  });

  io.use((socket, next) => {
    try {
      const payload = jwt.verify(socket.handshake.auth.token || '', jwtSecret);
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(payload.sub));
      if (!user) return next(new Error('账号不存在'));
      socket.user = user;
      next();
    } catch {
      next(new Error('登录已失效'));
    }
  });

  io.on('connection', (socket) => {
    const userId = Number(socket.user.id);
    const room = `user:${userId}`;
    socket.join(room);
    const connections = (onlineUsers.get(userId) || 0) + 1;
    onlineUsers.set(userId, connections);
    socket.emit('presence:list', { userIds: [...onlineUsers.keys()] });
    if (connections === 1) socket.broadcast.emit('presence:update', { userId, online: true });

    socket.on('message:send', (payload = {}, callback) => {
      const acknowledge = typeof callback === 'function' ? callback : () => {};
      try {
        const recipientId = validId(payload.toUserId);
        const text = String(payload.text || '').trim();
        const clientId = payload.clientId ? String(payload.clientId).slice(0, 80) : null;
        if (!recipientId) return acknowledge({ ok: false, error: '接收人编号无效' });
        if (recipientId === userId) return acknowledge({ ok: false, error: '不能给自己发送消息' });
        if (!text || [...text].length > 2000) {
          return acknowledge({ ok: false, error: '消息需为 1–2000 个字符' });
        }
        const recipient = db.prepare('SELECT id FROM users WHERE id = ?').get(recipientId);
        if (!recipient) return acknowledge({ ok: false, error: '接收人不存在' });
        if (clientId) {
          const duplicate = db.prepare(
            'SELECT * FROM messages WHERE sender_id = ? AND client_id = ? ORDER BY id DESC LIMIT 1'
          ).get(userId, clientId);
          if (duplicate) return acknowledge({ ok: true, message: publicMessage(duplicate) });
        }
        const result = db.prepare(`
          INSERT INTO messages (sender_id, recipient_id, text, client_id, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(userId, recipientId, text, clientId, isoNow());
        const message = publicMessage(
          db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(result.lastInsertRowid))
        );
        io.to(`user:${userId}`).to(`user:${recipientId}`).emit('message:new', message);
        acknowledge({ ok: true, message });
      } catch (error) {
        console.error(error);
        acknowledge({ ok: false, error: '消息发送失败，请稍后重试' });
      }
    });

    socket.on('typing', (payload = {}) => {
      const recipientId = validId(payload.toUserId);
      if (!recipientId || recipientId === userId) return;
      socket.to(`user:${recipientId}`).emit('typing', {
        senderId: userId,
        isTyping: Boolean(payload.isTyping)
      });
    });

    socket.on('disconnect', () => {
      const remaining = (onlineUsers.get(userId) || 1) - 1;
      if (remaining <= 0) {
        onlineUsers.delete(userId);
        socket.broadcast.emit('presence:update', { userId, online: false });
      } else {
        onlineUsers.set(userId, remaining);
      }
    });
  });

  return { app, server, io, db, onlineUsers };
}

module.exports = { createChatServer };
