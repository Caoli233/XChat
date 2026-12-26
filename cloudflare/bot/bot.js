/**
 * XChat AI —— XChat 常驻 AI 机器人 Worker
 *
 * 机器人账号由环境变量 BOT_ID 指定，默认用户名 starhelper / 昵称「XChat」。
 * - 消息是端到端加密的（X3DH 双向链式棘轮 x1:<header>.<body>），机器人的身份私钥、签名预密钥、
 *   一次性预密钥私钥全部保存在同一个 D1 的 bot_kv 表里（服务端可读，仅机器人账号这条线）。
 * - 触发：主站 sendMessage 收到给机器人的私信后 /kick 实时唤醒；另有每分钟一次的 cron 兜底。
 * - 回复：Cloudflare Workers AI（@cf/qwen/qwen3.8-27b，免费额度 10,000 Neurons/天）。
 * - 在线：主站 sync 把 BOT_ID 恒定算作在线，不依赖 presence 心跳。
 */

let BOT_ID = 1; // 运行时从 env.BOT_ID 读取
const DEFAULT_MODEL = '@cf/zai-org/glm-4.7-flash';
const FALLBACK_MODEL = '@cf/qwen/qwen3.8-27b';
const VISION_MODEL = '@cf/meta/llama-3.2-11b-vision-instruct';
const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';
const IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';
const X3DH_VERSION = 1;
const X3DH_REKEY_STEPS = 100;

const SYSTEM_PROMPT =
  '你叫 XChat，是这个聊天软件里的助手，平时跟对方说话。' +
  '回复短一点，一般 1 到 3 句、不超过 60 个字，像熟人发消息，不用客套，也不要每句都带语气词或表情。' +
  '不要用 Markdown，不要列清单，除非对方明确要求。不知道就说不知道，别编。' +
  '对方问你是不是机器人，就直说是。' +
  '你能看图、听语音转写、记定时提醒；对方让你画图时系统会发图，你只负责说话。' +
  '不要只回复「[图片]」「[image]」或假装已经发了图；没有真实图片时就用文字正常回答。';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/* ------------------------------ 编码 / 加密基础 ------------------------------ */

function b64url(bytes) {
  let binary = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(text) {
  let normalized = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
  while (normalized.length % 4) normalized += '=';
  const binary = atob(normalized);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function utf8(text) { return encoder.encode(String(text)); }

/** HKDF-SHA256，一段输入派生出 32 字节。 */
async function hkdf(ikm, saltText, infoText) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: utf8(saltText), info: utf8(infoText) },
    key, 256
  );
  return new Uint8Array(bits);
}

async function importPublic(point) {
  return crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: point.x, y: point.y, ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
}

async function ecdh(privateKey, publicPoint) {
  const pub = await importPublic(publicPoint);
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, privateKey, 256);
  return new Uint8Array(bits);
}

async function importPrivate(jwk) {
  return crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: jwk.d, x: jwk.x, y: jwk.y }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
}

async function fingerprint(publicJwk) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8('XChat-E2EE-Key-v1|' + publicJwk.x + '|' + publicJwk.y)));
  const hex = Array.from(digest.slice(0, 6)).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return hex.replace(/(.{4})(?=.)/g, '$1 ');
}

function pairKey(a, b) {
  return [Number(a), Number(b)].sort((x, y) => x - y).join(':');
}

/* -------------------------------- D1 KV -------------------------------- */

async function kvGet(env, name) {
  const row = await env.DB.prepare('SELECT value FROM bot_kv WHERE name = ?').bind(name).first();
  return row ? row.value : null;
}

async function kvSet(env, name, value) {
  await env.DB.prepare(
    'INSERT INTO bot_kv (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).bind(name, String(value), new Date().toISOString()).run();
}

async function kvDel(env, name) {
  await env.DB.prepare('DELETE FROM bot_kv WHERE name = ?').bind(name).run();
}

async function loadJSON(env, name) {
  try {
    const raw = await kvGet(env, name);
    return raw ? JSON.parse(raw) : null;
  } catch (error) { return null; }
}

/* ------------------------------ 身份与预密钥 ------------------------------ */

async function generatePrekeys(identity, previous) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const signedPrivateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const signedPublic = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const signedPoint = { kty: 'EC', crv: 'P-256', x: signedPublic.x, y: signedPublic.y };
  const signJwk = { kty: 'EC', crv: 'P-256', d: identity.privateJwk.d, x: identity.privateJwk.x, y: identity.privateJwk.y };
  const signer = await crypto.subtle.importKey('jwk', signJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, signer, utf8('XChat-SignedPrekey-v1|' + signedPoint.x + '|' + signedPoint.y)
  ));
  const keyBase = (Math.floor(Date.now() / 1000) % 1000000) * 100;
  const oneTime = [];
  for (let i = 0; i < 8; i++) {
    const item = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const priv = await crypto.subtle.exportKey('jwk', item.privateKey);
    const pub = await crypto.subtle.exportKey('jwk', item.publicKey);
    oneTime.push({ keyId: keyBase + i + 1, privateJwk: priv, publicKey: { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y } });
  }
  return {
    v: 1,
    signed: { keyId: keyBase, privateJwk: signedPrivateJwk, publicKey: signedPoint, signature: b64url(signature) },
    oneTime: previous && previous.length ? previous.concat(oneTime) : oneTime
  };
}

/** 向服务器发布身份公钥 + 签名预密钥 + 一次性预密钥（和主站 publishPrekeys 同语义：不删旧、不覆盖同 id）。 */
async function publishPrekeys(env, identity, prekeys) {
  const now = new Date().toISOString();
  await env.DB.prepare(
    'INSERT INTO e2ee_keys (user_id, public_key, fingerprint, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET public_key = excluded.public_key, fingerprint = excluded.fingerprint, updated_at = excluded.updated_at'
  ).bind(BOT_ID, JSON.stringify(identity.publicJwk), identity.fingerprint, now).run();
  await env.DB.prepare(
    'INSERT INTO e2ee_signed_prekeys (user_id, key_id, public_key, signature, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET key_id = excluded.key_id, public_key = excluded.public_key, signature = excluded.signature, updated_at = excluded.updated_at'
  ).bind(BOT_ID, prekeys.signed.keyId, JSON.stringify(prekeys.signed.publicKey), prekeys.signed.signature, now).run();
  for (const item of prekeys.oneTime || []) {
    await env.DB.prepare(
      'INSERT INTO e2ee_prekeys (user_id, key_id, public_key, used, created_at) VALUES (?, ?, ?, 0, ?) ON CONFLICT(user_id, key_id) DO NOTHING'
    ).bind(BOT_ID, item.keyId, JSON.stringify(item.publicKey), now).run();
  }
}

async function initBot(env) {
  let identity = await loadJSON(env, 'identity');
  if (!identity || !identity.privateJwk || !identity.publicJwk) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const pubRaw = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const publicJwk = { kty: 'EC', crv: 'P-256', x: pubRaw.x, y: pubRaw.y };
    identity = { publicJwk, privateJwk: { kty: 'EC', crv: 'P-256', x: privateJwk.x, y: privateJwk.y, d: privateJwk.d }, fingerprint: await fingerprint(publicJwk), createdAt: new Date().toISOString() };
    await kvSet(env, 'identity', JSON.stringify(identity));
  }
  let prekeys = await loadJSON(env, 'prekeys');
  if (!prekeys || !prekeys.signed || !prekeys.signed.privateJwk || !Array.isArray(prekeys.oneTime) || !prekeys.oneTime.length) {
    const previous = prekeys && Array.isArray(prekeys.oneTime) ? prekeys.oneTime : [];
    prekeys = await generatePrekeys(identity, previous);
    await kvSet(env, 'prekeys', JSON.stringify(prekeys));
  }
  await publishPrekeys(env, identity, prekeys);
  let cursor = await kvGet(env, 'cursor');
  if (cursor === null) {
    const row = await env.DB.prepare('SELECT MAX(id) AS m FROM messages').first();
    cursor = String((row && row.m) || 0);
    await kvSet(env, 'cursor', cursor);
  }
  return {
    ok: true,
    userId: BOT_ID,
    fingerprint: identity.fingerprint,
    spkKeyId: prekeys.signed.keyId,
    oneTimeKeys: (prekeys.oneTime || []).length,
    cursor: Number(cursor)
  };
}

/** 一次性预密钥池快见底时补 8 把：只新增 OPK，SPK 密钥对不动；新 keyId 一定大于已有的。 */
async function maybeTopUp(env, prekeys) {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM e2ee_prekeys WHERE user_id = ? AND used = 0').bind(BOT_ID).first();
  if (Number(row && row.n) >= 2) return;
  const maxId = (prekeys.oneTime || []).reduce((m, item) => Math.max(m, Number(item.keyId) || 0), 0);
  const base = Math.max((Math.floor(Date.now() / 1000) % 1000000) * 100, maxId + 100);
  const add = [];
  for (let i = 0; i < 8; i++) {
    const item = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const priv = await crypto.subtle.exportKey('jwk', item.privateKey);
    const pub = await crypto.subtle.exportKey('jwk', item.publicKey);
    add.push({ keyId: base + i + 1, privateJwk: priv, publicKey: { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y } });
  }
  prekeys.oneTime = (prekeys.oneTime || []).concat(add);
  await kvSet(env, 'prekeys', JSON.stringify(prekeys));
  const now = new Date().toISOString();
  for (const item of add) {
    await env.DB.prepare(
      'INSERT INTO e2ee_prekeys (user_id, key_id, public_key, used, created_at) VALUES (?, ?, ?, 0, ?) ON CONFLICT(user_id, key_id) DO NOTHING'
    ).bind(BOT_ID, item.keyId, JSON.stringify(item.publicKey), now).run();
  }
  return prekeys;
}

/* ----------------------------- X3DH / 棘轮 ----------------------------- */

async function loadRecord(env, peerId) {
  const record = await loadJSON(env, 'x3:' + Number(peerId));
  if (!record || typeof record !== 'object' || !record.sessions || typeof record.sessions !== 'object') {
    return { v: 1, current: '', sessions: {} };
  }
  return record;
}

async function saveRecord(env, peerId, record) {
  const keys = Object.keys(record.sessions);
  if (keys.length > 12) {
    keys.filter((sid) => sid !== record.current).slice(0, keys.length - 12).forEach((sid) => { delete record.sessions[sid]; });
  }
  await kvSet(env, 'x3:' + Number(peerId), JSON.stringify(record));
}

/** 接收方：按报头里的临时公钥 ek 新建一段接收会话（与客户端 x3Accept 完全同参）。 */
async function x3Accept(env, peerId, header, state) {
  const keyRow = await env.DB.prepare('SELECT public_key FROM e2ee_keys WHERE user_id = ?').bind(peerId).first();
  if (!keyRow) return null;
  let peerPublic = null;
  try { peerPublic = JSON.parse(keyRow.public_key); } catch (error) { return null; }
  if (!peerPublic || !peerPublic.x) return null;
  const ikPriv = await importPrivate(state.identity.privateJwk);
  const spkPriv = await importPrivate(state.prekeys.signed.privateJwk);
  const dh1 = await ecdh(spkPriv, peerPublic);
  const dh2 = await ecdh(ikPriv, header.ek);
  const dh3 = await ecdh(spkPriv, header.ek);
  let dh4 = new Uint8Array(32);
  if (header.opk) {
    const item = (state.prekeys.oneTime || []).find((entry) => Number(entry.keyId) === Number(header.opk));
    if (item) {
      const opkPriv = await importPrivate(item.privateJwk);
      dh4 = await ecdh(opkPriv, header.ek);
    }
  }
  const ikm = new Uint8Array(128);
  [dh1, dh2, dh3, dh4].forEach((part, index) => ikm.set(part.slice(0, 32), index * 32));
  const pk = pairKey(BOT_ID, peerId);
  const root = await hkdf(ikm, 'XChat-X3DH-v1', 'root|' + pk);
  const initiatorSend = await hkdf(root, 'XChat-X3DH-v1', 'chain|i2r|' + pk);
  const responderSend = await hkdf(root, 'XChat-X3DH-v1', 'chain|r2i|' + pk);
  return {
    v: X3DH_VERSION,
    sid: header.ek.x + '|' + header.ek.y,
    role: 'r',
    peerId: Number(peerId),
    ek: { x: header.ek.x, y: header.ek.y },
    spk: Number(header.spk) || 1,
    opk: Number(header.opk) || 0,
    sendChain: b64url(responderSend),
    recvChain: b64url(initiatorSend),
    sendN: 0,
    recvN: 0,
    skipped: {},
    createdAt: new Date().toISOString()
  };
}

/** 发起方：用对方的身份公钥 + 签名预密钥 + 一次性预密钥建会话（与客户端 x3Initiate 完全同参）。 */
async function x3Initiate(env, peerId, state) {
  const id = Number(peerId);
  const idRow = await env.DB.prepare('SELECT public_key FROM e2ee_keys WHERE user_id = ?').bind(id).first();
  const spkRow = await env.DB.prepare('SELECT key_id, public_key, signature FROM e2ee_signed_prekeys WHERE user_id = ?').bind(id).first();
  if (!idRow || !spkRow) return null;
  let identityKey = null;
  let spkPub = null;
  try { identityKey = JSON.parse(idRow.public_key); spkPub = JSON.parse(spkRow.public_key); } catch (error) { return null; }
  if (!identityKey || !spkPub) return null;
  try {
    const verifier = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: identityKey.x, y: identityKey.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' }, verifier,
      unb64url(spkRow.signature),
      utf8('XChat-SignedPrekey-v1|' + spkPub.x + '|' + spkPub.y)
    );
    if (!ok) return null;
  } catch (error) { return null; }
  const pick = await env.DB.prepare('SELECT key_id, public_key FROM e2ee_prekeys WHERE user_id = ? AND used = 0 ORDER BY key_id DESC LIMIT 1').bind(id).first();
  let oneTime = null;
  if (pick) {
    const claimed = await env.DB.prepare('UPDATE e2ee_prekeys SET used = 1 WHERE user_id = ? AND key_id = ? AND used = 0').bind(id, pick.key_id).run();
    const ok = claimed && claimed.meta && Number(claimed.meta.changes) > 0;
    if (ok) { try { oneTime = { keyId: Number(pick.key_id), publicKey: JSON.parse(pick.public_key) }; } catch (error) {} }
  }
  const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ephemeralPubRaw = await crypto.subtle.exportKey('jwk', ephemeral.publicKey);
  const ephemeralPoint = { x: ephemeralPubRaw.x, y: ephemeralPubRaw.y };
  const myIK = await importPrivate(state.identity.privateJwk);
  const dh1 = await ecdh(myIK, spkPub);
  const dh2 = await ecdh(ephemeral.privateKey, identityKey);
  const dh3 = await ecdh(ephemeral.privateKey, spkPub);
  const dh4 = oneTime ? await ecdh(ephemeral.privateKey, oneTime.publicKey) : new Uint8Array(32);
  const ikm = new Uint8Array(128);
  [dh1, dh2, dh3, dh4].forEach((part, index) => ikm.set(part.slice(0, 32), index * 32));
  const pk = pairKey(BOT_ID, id);
  const root = await hkdf(ikm, 'XChat-X3DH-v1', 'root|' + pk);
  const initiatorSend = await hkdf(root, 'XChat-X3DH-v1', 'chain|i2r|' + pk);
  const responderSend = await hkdf(root, 'XChat-X3DH-v1', 'chain|r2i|' + pk);
  return {
    v: X3DH_VERSION,
    sid: ephemeralPoint.x + '|' + ephemeralPoint.y,
    role: 'i',
    peerId: id,
    ek: ephemeralPoint,
    spk: Number(spkRow.key_id) || 1,
    opk: oneTime ? Number(oneTime.keyId) : 0,
    sendChain: b64url(initiatorSend),
    recvChain: b64url(responderSend),
    sendN: 0,
    recvN: 0,
    skipped: {},
    createdAt: new Date().toISOString()
  };
}

/** 解开一条 x1:/x2: 密文；失败返回 null，不改动已保存的棘轮状态。 */
async function x3Open(env, peerId, payload, state) {
  try {
    const media = payload.startsWith('x2:');
    const rest = payload.slice(3);
    const dot = rest.indexOf('.');
    if (dot < 0) return null;
    const headerB64 = rest.slice(0, dot);
    const bodyB64 = rest.slice(dot + 1);
    let header = null;
    try { header = JSON.parse(decoder.decode(unb64url(headerB64))); } catch (error) { return null; }
    if (!header || header.v !== X3DH_VERSION || !header.ek || !Number.isInteger(Number(header.n))) return null;
    const id = Number(peerId);
    const record = await loadRecord(env, id);
    const sid = header.ek.x + '|' + header.ek.y;
    let isNew = false;
    let session = record.sessions[sid];
    if (!session) {
      session = await x3Accept(env, id, header, state);
      if (!session) return null;
      isNew = true;
    }
    const n = Number(header.n);
    let mk;
    if (n < session.recvN) {
      const saved = (session.skipped || {})[String(n)];
      if (!saved) return null;
      mk = unb64url(saved);
      delete session.skipped[String(n)];
    } else {
      const skipped = session.skipped || {};
      while (session.recvN < n) {
        const chainSkip = unb64url(session.recvChain);
        const mkSkip = await hkdf(chainSkip, 'x3dh-msg', 'msg|' + session.recvN);
        skipped[String(session.recvN)] = b64url(mkSkip);
        session.recvChain = b64url(await hkdf(chainSkip, 'x3dh-chain', 'chain'));
        session.recvN += 1;
      }
      session.skipped = skipped;
      const chain = unb64url(session.recvChain);
      mk = await hkdf(chain, 'x3dh-msg', 'msg|' + n);
      session.recvChain = b64url(await hkdf(chain, 'x3dh-chain', 'chain'));
      session.recvN = n + 1;
    }
    const raw = unb64url(bodyB64);
    if (raw.length < 29) return null;
    const aes = await crypto.subtle.importKey('raw', mk, { name: 'AES-GCM' }, false, ['decrypt']);
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: utf8('xchat-e2ee-v1|x3dh|' + pairKey(BOT_ID, id) + '|' + headerB64 + '|' + (media ? 'media' : 'text')) },
      aes, raw.slice(12)
    );
    record.sessions[sid] = session;
    if (isNew || !record.current) record.current = sid;
    await saveRecord(env, id, record);
    return decoder.decode(plainBuf);
  } catch (error) {
    return null;
  }
}

/** 老式静态配对密钥 e1:<base64> 的兜底解密。 */
async function e1Open(env, peerId, payload, state) {
  try {
    const raw = unb64url(payload.slice(3));
    if (raw.length < 28) return null;
    const row = await env.DB.prepare('SELECT public_key FROM e2ee_keys WHERE user_id = ?').bind(peerId).first();
    if (!row) return null;
    const peerPub = JSON.parse(row.public_key);
    const bits = await ecdh(await importPrivate(state.identity.privateJwk), peerPub);
    const hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    const pk = pairKey(BOT_ID, peerId);
    const aes = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: utf8('XChat-E2EE-v1'), info: utf8('pair:' + pk) },
      hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']
    );
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: utf8('xchat-e2ee-v1|' + pk) }, aes, raw.slice(12));
    return decoder.decode(plain);
  } catch (error) {
    return null;
  }
}

/** 把回复明文封成 x1:<header>.<body>（media=true 时封成 x2:，附加数据区分 text/media）。 */
async function x3Seal(env, peerId, plaintext, state, media = false) {
  try {
    const id = Number(peerId);
    const record = await loadRecord(env, id);
    let session = record.sessions[record.current] || null;
    if (!session || session.sendN >= X3DH_REKEY_STEPS) {
      const fresh = await x3Initiate(env, id, state);
      if (fresh) {
        record.sessions[fresh.sid] = fresh;
        record.current = fresh.sid;
        session = fresh;
      }
    }
    if (!session) return null;
    const n = session.sendN;
    const chain = unb64url(session.sendChain);
    const mk = await hkdf(chain, 'x3dh-msg', 'msg|' + n);
    const next = await hkdf(chain, 'x3dh-chain', 'chain');
    session.sendChain = b64url(next);
    session.sendN = n + 1;
    record.sessions[session.sid] = session;
    record.current = session.sid;
    await saveRecord(env, id, record);
    const header = { v: X3DH_VERSION, n, spk: session.spk || 1, opk: session.opk || 0, ek: session.ek, i: session.role === 'i' ? BOT_ID : id };
    const headerB64 = b64url(utf8(JSON.stringify(header)));
    const aes = await crypto.subtle.importKey('raw', mk, { name: 'AES-GCM' }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: utf8('xchat-e2ee-v1|x3dh|' + pairKey(BOT_ID, id) + '|' + headerB64 + '|' + (media ? 'media' : 'text')) },
      aes, utf8(plaintext)
    ));
    const merged = new Uint8Array(12 + cipher.length);
    merged.set(iv, 0);
    merged.set(cipher, 12);
    return (media ? 'x2:' : 'x1:') + headerB64 + '.' + b64url(merged);
  } catch (error) {
    return null;
  }
}

/* ------------------------------- AI 回复 ------------------------------- */

function nowInChina() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

function utcDay() { return new Date().toISOString().slice(0, 10); }

/** 从各种模型返回结构里抠出正文。 */
function extractChatText(res) {
  if (!res) return '';
  let text = '';
  if (Array.isArray(res.choices) && res.choices[0]) {
    const message = res.choices[0].message || {};
    text = message.content || '';
    if (Array.isArray(text)) text = text.map((item) => (typeof item === 'string' ? item : (item && item.text) || '')).join('');
  } else if (typeof res.response === 'string') {
    text = res.response;
  }
  return String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/**
 * 多账号 AI 池：bot_kv 的 ai_pool = [{name, accountId, token, model?, capabilities?}]。
 * 池子里的账号排在主账号前面先用；某个账号当天额度用完（3036/402/403 等）就在 ai_down:<id> 记下今天日期，明天自动恢复。
 */
async function aiCandidates(env, kind) {
  const list = [];
  const pool = await loadJSON(env, 'ai_pool');
  if (Array.isArray(pool)) {
    for (const item of pool) {
      if (!item || !item.accountId || !item.token || item.enabled === false) continue;
      if (Array.isArray(item.capabilities) && item.capabilities.length && !item.capabilities.includes(kind)) continue;
      list.push({ id: 'pool:' + (item.name || String(item.accountId).slice(0, 8)), remote: true, accountId: String(item.accountId), token: String(item.token), model: item.model || null });
    }
  }
  list.push({ id: 'primary', remote: false, primary: true });
  return list;
}

async function runAI(env, kind, input, validate) {
  const day = utcDay();
  const customModel = kind === 'chat' ? await kvGet(env, 'model') : null;
  const candidates = await aiCandidates(env, kind);
  let lastError = null;
  for (const cand of candidates) {
    if ((await kvGet(env, 'ai_down:' + cand.id)) === day) continue;
    let models;
    if (kind === 'vision') models = [VISION_MODEL];
    else if (kind === 'whisper') models = [WHISPER_MODEL];
    else if (kind === 'image') models = [IMAGE_MODEL];
    else if (cand.model) models = [cand.model];
    else models = customModel ? [customModel] : [DEFAULT_MODEL, FALLBACK_MODEL];
    for (const model of models) {
      try {
        const body = { ...input };
        let res;
        if (cand.remote) {
          const resp = await fetch('https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(cand.accountId) + '/ai/run/' + model, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + cand.token, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || data.success === false) throw new Error('AI ' + resp.status + ' ' + JSON.stringify(data.errors || data));
          res = data.result;
        } else {
          res = await env.AI.run(model, body);
        }
        if (!res) throw new Error('AI empty result');
        if (validate && !validate(res)) throw new Error('AI bad output');
        return { res, model, provider: cand.id };
      } catch (error) {
        lastError = error;
        const msg = String((error && error.message) || error);
        if (/3036|quota|exceed|daily|402|403|5035/i.test(msg)) await kvSet(env, 'ai_down:' + cand.id, day);
      }
    }
  }
  throw lastError || new Error('no ai provider available');
}

/** 语音转文字（Whisper）。返回转写文本，失败返回空串。 */async function transcribeVoice(env, dataUrl) {
  try {
    const match = /^data:[^;,]+(?:;[^;,]+)*;base64,(.*)$/s.exec(String(dataUrl || ''));
    if (!match) return '';
    const { res } = await runAI(env, 'whisper', { audio: match[1] }, (r) => r && typeof r.text === 'string');
    return String(res.text || '').trim();
  } catch (error) {
    return '';
  }
}

function cleanPromptText(text) {
  return String(text || '').replace(/^(?:请|帮我|给我|麻烦你?|你|您|能不能|可以|能)+/, '').replace(/[？?。！!\s]+$/g, '').trim().slice(0, 160) || '一张好看的插画';
}

/** 画图意图：「画一只猫」「帮我画个柴犬」「你画一个风景图给我，写实风格的」「/draw a cat」「生成一张图：海边日落」。 */
function parseDrawPrompt(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 200) return null;
  // 问「能画什么 / 能做什么样的图 / 你会画吗」这类能力问题，不要真的去画
  if (/(?:什么|啥|哪种|哪些|多大|多少|怎么样)/.test(raw)) return null;
  if (/[吗么嘛][？?]?\s*$/.test(raw) && !/(?:一|两|几)?(?:只|个|张|幅|位|条|座|片|朵|棵|辆|艘|杯|碗|盘|栋|间|套|双|件|部|本|首|段|句)/.test(raw)) return null;
  const clean = (value) => String(value || '')
    .replace(/^[：:，,。；;\s]+/, '')
    .replace(/^(?:一|两|几)?(?:张|幅|个|只|位|副|条|座)/, '')
    .replace(/^(?:图片|照片|插画|画像|图)[：:，,。\s]*/, '')
    .trim();
  let match = /^\/(?:draw|pic|img|image)\s+([\s\S]+)$/i.exec(raw);
  if (match) return clean(match[1]).slice(0, 160) || null;

  // 去掉开头各种客套/主语：「你」「能不能」「帮我」「给我」「麻烦你」……
  let s = raw;
  let prev = '';
  while (s !== prev) {
    prev = s;
    s = s.replace(/^(?:嘿|喂|那个|诶|请问|请你?|麻烦你?|能不能|可不可以|可以帮(?:我)?|能帮(?:我)?|帮我|帮忙|给我|你|您|我想让你?|想让你?|我想要?|想|我要|要|可以)/, '').trim();
  }

  let prompt = '';
  match = /^(?:画|绘制)([\s\S]+)$/.exec(s);
  if (match) {
    prompt = match[1];
  } else if (/^(?:生成|做|来|出|整|搞|要)/.test(s) && /(?:图片|照片|插画|头像|壁纸|图)/.test(s)) {
    // 「生成一张图：海边日落」：图后面跟描述
    match = /^(?:生成|做|来|出|整|搞|要)(?:一)?(?:张|幅|个|只|位)?(?:图片|照片|插画|头像|壁纸|图)(?:吧|呗)?[：:，,。\s]*([\s\S]*)$/.exec(s);
    if (match && match[1].trim()) prompt = match[1];
    else {
      // 「来一张风景图」「生成一张海边日落图片」：描述夹在量词和「图」之间
      match = /^(?:生成|做|来|出|整|搞|要)(?:一)?(?:张|幅|个|只|位)?([\s\S]*?)(?:的)?(?:图片|照片|插画|头像|壁纸|图)(?:吧|呗)?[：:，,。\s]*([\s\S]*)$/.exec(s);
      if (match) prompt = (match[1] + ' ' + match[2]).trim();
    }
  }
  if (!prompt) return null;

  prompt = clean(prompt)
    .replace(/给我|发给我|发我|送我|好吗|行吗|可以吗|谢谢|拜托/g, '')
    .replace(/[，,。\s]*(?:吧|呗|呀|啊|哦)[。！!？?\s]*$/, '')
    .replace(/[吗么嘛][？?]?\s*$/, '')
    .replace(/^[，,。\s]+|[，,。\s]+$/g, '')
    .trim();
  if (!prompt) return null;
  if (/^(?:了|完|好|的|错|嘛|吗|吧|过|成)/.test(prompt)) return null;
  return prompt.slice(0, 160);
}

/** 把中文画图需求换成英文提示词（flux 对英文更准）；失败就用原话。 */
async function drawPromptEnglish(env, prompt) {
  try {
    const { res } = await runAI(env, 'chat', {
      messages: [{ role: 'user', content: '把下面这句画图需求写成一句英文绘图提示词，只输出提示词本身，不要解释、不要引号，不超过 40 个单词：\n' + prompt }],
      max_tokens: 160,
      temperature: 0.3,
      chat_template_kwargs: { enable_thinking: false }
    }, (r) => Boolean(extractChatText(r)));
    const text = extractChatText(res).replace(/^["'「『]|["'」』]$/g, '').trim();
    if (text.length > 4 && /[a-zA-Z]/.test(text)) return text.slice(0, 400);
  } catch (error) {}
  return prompt;
}

/** 调生图模型，返回 data URL。 */
async function generateImage(env, prompt) {
  const { res } = await runAI(env, 'image', { prompt, steps: 4 }, (r) => Boolean(r && typeof r.image === 'string' && r.image.length > 2000));
  return 'data:image/jpeg;base64,' + String(res.image);
}

/** 把更早的对话合并进长期记忆（≤ 200 字）。 */
async function summarizeMemory(env, oldMemory, oldMessages, recentMessages) {
  const lines = [];
  if (oldMemory) lines.push('已有记忆：' + oldMemory);
  const tail = (oldMessages || []).slice(-16);
  for (const item of tail) {
    const who = item.role === 'user' ? '对方' : '我';
    lines.push(who + '：' + String(item.content || '').slice(0, 120));
  }
  const prompt = '下面是你（XChat）和对方之前聊天的片段。请把「已有记忆」和这段对话合并成一段不超过 200 字的第一人称长期记忆：只保留关于对方的重要事实、喜好、近况和约定，不要编造，不要写分析过程，直接输出记忆正文。\n' + lines.join('\n');
  const { res } = await runAI(env, 'chat', {
    messages: [{ role: 'user', content: prompt }],
    max_tokens: 260,
    temperature: 0.3,
    chat_template_kwargs: { enable_thinking: false }
  }, (r) => Boolean(extractChatText(r)));
  const text = extractChatText(res);
  return text.replace(/^["「『]|["」』]$/g, '').slice(0, 800);
}

/**
 * 生成回复并维护上下文。
 * opts.imageDataUrl: 图片 data URL（视觉模型看）；opts.voiceText: 语音转写文本。
 */
async function aiReply(env, peerId, userText, opts = {}) {
  const history = (await loadJSON(env, 'hist:' + Number(peerId))) || [];
  const memory = (await kvGet(env, 'mem:' + Number(peerId))) || '';
  const systemText = SYSTEM_PROMPT + (memory ? '【关于对方的长期记忆】' + memory : '') + '（现在是北京时间 ' + nowInChina() + '）';
  const messages = [{ role: 'system', content: systemText }, ...history.slice(-16)];

  let recordText = String(userText || '');
  if (opts.imageDataUrl) {
    const caption = recordText.trim();
    const prompt = caption
      ? '对方发来一张图片，并说：「' + caption + '」。请结合图片内容用中文简短回应。'
      : '对方发来一张图片，请用中文简短描述你看到了什么，像朋友一样自然地回应。';
    messages.push({ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: opts.imageDataUrl } }] });
    recordText = '[图片]' + (caption ? ' ' + caption : '');
  } else if (opts.voiceText) {
    messages.push({ role: 'user', content: '（对方发来一条语音，语音转写内容：' + opts.voiceText + '）' });
    recordText = '[语音] ' + opts.voiceText;
  } else {
    messages.push({ role: 'user', content: recordText.slice(0, 2000) });
  }

  const kind = opts.imageDataUrl ? 'vision' : 'chat';
  const input = { messages, max_tokens: 320, temperature: 0.8 };
  if (kind === 'chat') input.chat_template_kwargs = { enable_thinking: false };
  const { res } = await runAI(env, kind, input, (r) => Boolean(extractChatText(r)));
  let text = extractChatText(res);
  if (!text) text = '嗯嗯，我在听～';
  text = text.slice(0, 600);

  history.push({ role: 'user', content: recordText.slice(0, 2000) }, { role: 'assistant', content: text });
  await kvSet(env, 'turns:' + Number(peerId), String((Number(await kvGet(env, 'turns:' + Number(peerId))) || 0) + 1));
  if (history.length > 24) {
    const old = history.slice(0, history.length - 24);
    const rest = history.slice(-24);
    try {
      const merged = await summarizeMemory(env, memory, old, rest);
      if (merged) await kvSet(env, 'mem:' + Number(peerId), merged);
    } catch (error) {
      await kvSet(env, 'last_error', JSON.stringify({ at: new Date().toISOString(), error: 'memory: ' + String((error && error.message) || error) }));
    }
    await kvSet(env, 'hist:' + Number(peerId), JSON.stringify(rest));
  } else {
    await kvSet(env, 'hist:' + Number(peerId), JSON.stringify(history));
  }
  return text;
}

/** 识别「x分钟后提醒我…」「明天8点提醒我…」这类定时提醒。 */
function parseReminder(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 120) return null;
  if (!/提醒我|叫我起床|喊我|叫我/.test(raw)) return null;
  let at = 0;
  let what = '';
  let m = raw.match(/(\d+(?:\.\d+)?|半)\s*(秒钟?|分钟|个?小时|天)后\s*(?:提醒我|叫我起床|叫我|喊我)?\s*(.*)/);
  if (m) {
    const n = m[1] === '半' ? 0.5 : Number(m[1]);
    const unit = m[2];
    let ms = 0;
    if (/秒/.test(unit)) ms = n * 1000;
    else if (/分钟/.test(unit)) ms = n * 60000;
    else if (/小时/.test(unit)) ms = n * 3600000;
    else ms = n * 86400000;
    if (ms > 0 && ms <= 7 * 86400000) {
      at = Date.now() + ms;
      what = (m[3] || '').trim();
    }
  }
  if (!at) {
    m = raw.match(/(今天|明天|后天)?\s*(\d{1,2})\s*[:：点]\s*(?:(\d{1,2})\s*分?)?/);
    if (m && /[:：点]/.test(m[0])) {
      const dayWord = m[1] || '';
      const hh = Number(m[2]);
      const mm = Number(m[3] || 0);
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        const cst = new Date(Date.now() + 8 * 3600 * 1000);
        let base = Date.UTC(cst.getUTCFullYear(), cst.getUTCMonth(), cst.getUTCDate(), hh, mm, 0) - 8 * 3600 * 1000;
        const offsetDays = dayWord === '明天' ? 1 : dayWord === '后天' ? 2 : 0;
        at = base + offsetDays * 86400000;
        if (!dayWord && at <= Date.now() + 5000) at += 86400000;
        let rest = raw.replace(m[0], '');
        rest = rest.replace(/(请|到时候|记得|帮我|要)?\s*(提醒我|叫我起床|叫我|喊我)/g, '').replace(/^[，,。\s]+|[，,。\s]+$/g, '').trim();
        what = rest;
      }
    }
  }
  if (!at || at <= Date.now() + 2000) return null;
  what = what.replace(/(请|到时候|记得|帮我)?\s*(提醒我|叫我起床|叫我|喊我)\s*/g, '').replace(/^[，,。\s]+|[，,。\s]+$/g, '').trim() || '时间到啦';
  return { at, what: what.slice(0, 100) };
}

function beijingText(ms) {
  const d = new Date(ms + 8 * 3600 * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const sameDay = d.getUTCDate() === now.getUTCDate() && d.getUTCMonth() === now.getUTCMonth();
  const tomorrow = new Date(now.getTime() + 86400000);
  const isTomorrow = d.getUTCDate() === tomorrow.getUTCDate() && d.getUTCMonth() === tomorrow.getUTCMonth();
  return (sameDay ? '今天' : isTomorrow ? '明天' : `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`) + ` ${hh}:${mm}`;
}

/* ------------------------------ 消息处理 ------------------------------ */

/** 把画好的图用 x2 封好写进 messages 表（kind=image）。 */
async function pushBotImage(env, peerId, state, dataUrl) {
  const sealed = await x3Seal(env, peerId, dataUrl, state, true);
  if (!sealed) return false;
  const clientId = 'bot-img-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  await env.DB.prepare(
    "INSERT INTO messages (sender_id, recipient_id, group_id, text, image, media, voice, voice_dur, kind, burn, deliver_at, meta, client_id, created_at, reply_to_id, e2ee) VALUES (?, ?, NULL, '', ?, NULL, NULL, NULL, ?, 0, NULL, ?, ?, ?, NULL, 1)"
  ).bind(BOT_ID, Number(peerId), sealed, 'text', JSON.stringify({ w: 1024, h: 1024, name: 'starhelper.png' }), clientId, new Date().toISOString()).run();
  return true;
}

/** 把回复用 x3 密封后写进 messages 表（用户 1 收到）。 */
async function pushBotMessage(env, peerId, state, replyText) {
  const sealed = await x3Seal(env, peerId, replyText, state);
  if (!sealed) return false;
  const clientId = 'bot-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  await env.DB.prepare(
    'INSERT INTO messages (sender_id, recipient_id, group_id, text, image, media, voice, voice_dur, kind, burn, deliver_at, meta, client_id, created_at, reply_to_id, e2ee) VALUES (?, ?, NULL, ?, NULL, NULL, NULL, NULL, ?, 0, NULL, NULL, ?, ?, NULL, 1)'
  ).bind(BOT_ID, Number(peerId), sealed, 'text', clientId, new Date().toISOString()).run();
  return true;
}

/** 解开图片/语音这类 x2 媒体密文（返回 data URL），失败返回 null。 */
async function openMedia(env, peerId, value, state) {
  const payload = String(value || '');
  if (!payload) return null;
  if (payload.startsWith('x2:')) return await x3Open(env, peerId, payload, state);
  if (payload.startsWith('data:image/') || payload.startsWith('data:audio/')) return payload;
  return null;
}

async function handleMessage(env, row, state) {
  const peerId = Number(row.sender_id);
  const kind = row.kind || 'text';
  const text = String(row.text || '');
  let plain = null;
  let imageUrl = null;
  let voiceText = '';
  let notice = '';

  if (row.e2ee && text.startsWith('x1:')) {
    plain = await x3Open(env, peerId, text, state);
    if (plain === null) {
      // 本机存的棘轮跟对方对不上了：丢掉这个人的旧会话，按报头重新接收一次
      await kvDel(env, 'x3:' + peerId);
      plain = await x3Open(env, peerId, text, state);
    }
  } else if (row.e2ee && text.startsWith('e1:')) {
    plain = await e1Open(env, peerId, text, state);
  } else if (text && !row.e2ee) {
    plain = text;
  } else if (text && row.e2ee && !/^(x1|x2|e1|e2|g1|g2):/.test(text)) {
    // 带图片的加密消息里，说明文字可能是明文附言
    plain = text;
  }

  if (!notice && row.image) {
    imageUrl = await openMedia(env, peerId, row.image, state);
    if (!imageUrl) notice = '图片没能解开，再发一次试试？';
  }
  if (!notice && (kind === 'voice' || row.voice)) {
    const voiceUrl = await openMedia(env, peerId, row.voice, state);
    if (!voiceUrl) notice = '语音没能解开，再发一次试试？';
    else {
      voiceText = await transcribeVoice(env, voiceUrl);
      if (!voiceText) notice = '这条语音我没听清，再说一遍或者打字告诉我吧～';
    }
  }

  const nowIso = new Date().toISOString();
  // 对方发的消息标为已读
  await env.DB.prepare('UPDATE messages SET read_at = ? WHERE recipient_id = ? AND sender_id = ? AND id <= ? AND read_at IS NULL')
    .bind(nowIso, BOT_ID, peerId, row.id).run().catch(() => {});

  if (!notice && plain === null && !imageUrl && !voiceText) {
    if (kind === 'text') notice = '这条密文我解不开…你到聊天设置里点一下安全码重新拉一次密钥再发试试？';
    else notice = '表情包这些我还看不懂，先打字跟我聊吧～';
  }

  // 定时提醒：先看是不是「x 分钟后提醒我…」这类话
  let reminder = null;
  if (!notice && !imageUrl && !voiceText && plain) reminder = parseReminder(plain);

  // 画图：看是不是「画一只猫」这类需求
  let drawPrompt = null;
  if (!notice && !reminder && !imageUrl && !voiceText && plain) drawPrompt = parseDrawPrompt(plain);

  // 「正在输入…」
  await env.DB.prepare('INSERT INTO typing (user_id, peer_id, at) VALUES (?, ?, ?) ON CONFLICT(user_id, peer_id) DO UPDATE SET at = excluded.at')
    .bind(BOT_ID, peerId, nowIso).run().catch(() => {});

  let reply = notice;
  let imageSent = false;
  try {
    if (!reply && reminder) {
      const list = (await loadJSON(env, 'rem:' + peerId)) || [];
      list.push({ id: Date.now().toString(36), at: reminder.at, what: reminder.what });
      await kvSet(env, 'rem:' + peerId, JSON.stringify(list.slice(-30)));
      reply = '好，我记下了：' + beijingText(reminder.at) + ' 提醒你「' + reminder.what + '」⏰';
    }
    if (!reply && drawPrompt) {
      try {
        const englishPrompt = await drawPromptEnglish(env, drawPrompt);
        const dataUrl = await generateImage(env, englishPrompt);
        imageSent = await pushBotImage(env, peerId, state, dataUrl);
        if (!imageSent) reply = '图画好了，可是没塞进聊天…再让我画一次？';
        else {
          const history = (await loadJSON(env, 'hist:' + peerId)) || [];
          history.push({ role: 'user', content: '（让我画）' + drawPrompt.slice(0, 200) }, { role: 'assistant', content: '（我画了一张图：' + drawPrompt.slice(0, 80) + '）' });
          await kvSet(env, 'hist:' + peerId, JSON.stringify(history.slice(-24)));
        }
      } catch (error) {
        reply = '画笔卡住了，等会儿再让我画一次？';
        await kvSet(env, 'last_error', JSON.stringify({ at: new Date().toISOString(), error: 'image: ' + String((error && error.message) || error) }));
      }
    }
    if (!reply && !imageSent) {
      try {
        reply = await aiReply(env, peerId, plain || '', { imageDataUrl: imageUrl, voiceText });
        // 兜底：模型如果只回了「[图片]」这类占位文字，就真的去画一张；画不出来再把占位文字换掉，不能假装发了图
        if (reply && /\[(?:图片|image)\]/i.test(reply)) {
          try {
            const realPrompt = parseDrawPrompt(plain || '') || cleanPromptText(plain || '');
            const englishPrompt = await drawPromptEnglish(env, realPrompt);
            const dataUrl = await generateImage(env, englishPrompt);
            imageSent = await pushBotImage(env, peerId, state, dataUrl);
            if (imageSent) reply = '';
          } catch (drawError) {
            await kvSet(env, 'last_error', JSON.stringify({ at: new Date().toISOString(), error: 'draw-fallback: ' + String((drawError && drawError.message) || drawError) }));
          }
          if (!imageSent) reply = String(reply).replace(/\[(?:图片|image)\]/gi, '').trim() || '这张图我暂时没画出来，换个说法再让我画一次试试？';
        }
      } catch (error) {
        reply = '哎呀，我刚刚走神了，你再说一遍嘛～';
        await kvSet(env, 'last_error', JSON.stringify({ at: new Date().toISOString(), error: String((error && error.message) || error) }));
      }
    }
    if (reply) {
      const ok = await pushBotMessage(env, peerId, state, reply);
      if (!ok) await kvSet(env, 'last_error', JSON.stringify({ at: new Date().toISOString(), error: 'x3Seal returned null (peer ' + peerId + ')' }));
    }
  } finally {
    await env.DB.prepare('DELETE FROM typing WHERE user_id = ? AND peer_id = ?').bind(BOT_ID, peerId).run().catch(() => {});
  }
  await kvSet(env, 'last', JSON.stringify({ at: new Date().toISOString(), peerId, ok: Boolean(plain || imageUrl || voiceText) }));
}

/** 每分钟检查有没有到点的提醒。 */
async function runReminders(env, state) {
  const rows = await env.DB.prepare("SELECT name, value FROM bot_kv WHERE name LIKE 'rem:%'").all();
  for (const row of (rows.results || [])) {
    const uid = Number(String(row.name).slice(4));
    if (!Number.isFinite(uid) || uid <= 0) continue;
    let list = [];
    try { list = JSON.parse(row.value) || []; } catch (error) { continue; }
    if (!Array.isArray(list) || !list.length) continue;
    const due = list.filter((item) => item && Number(item.at) <= Date.now());
    if (!due.length) continue;
    const left = list.filter((item) => !due.includes(item));
    for (const item of due) {
      try {
        const ok = await pushBotMessage(env, uid, state, '⏰ 提醒你：' + String(item.what || '时间到啦'));
        if (!ok) { left.push(item); await kvSet(env, 'last_error', JSON.stringify({ at: new Date().toISOString(), error: 'reminder seal failed' })); }
      } catch (error) {
        left.push(item);
      }
    }
    await kvSet(env, 'rem:' + uid, JSON.stringify(left.slice(-30)));
  }
}

/* ------------------------------ 调度主循环 ------------------------------ */

async function tick(env) {
  const now = Date.now();
  // 15 秒内只允许一个实例在跑（AI 一次几秒；锁 45 秒兜底）
  const got = await env.DB.prepare(
    "INSERT INTO bot_kv (name, value, updated_at) VALUES ('lock', ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE CAST(bot_kv.value AS INTEGER) < ?"
  ).bind(String(now + 45000), new Date(now).toISOString(), now - 45000).run();
  if (!Number(got && got.meta && got.meta.changes)) return;
  try {
    const identity = await loadJSON(env, 'identity');
    const prekeys = await loadJSON(env, 'prekeys');
    if (!identity || !prekeys) return;
    const state = { identity, prekeys };
    await maybeTopUp(env, prekeys);
    let cursor = Number((await kvGet(env, 'cursor')) || 0);
    for (let budget = 0; budget < 6; budget++) {
      const row = await env.DB.prepare(
        'SELECT * FROM messages WHERE id > ? AND recipient_id = ? AND sender_id != ? AND recalled_at IS NULL ORDER BY id LIMIT 1'
      ).bind(cursor, BOT_ID, BOT_ID).first();
      if (!row) break;
      try { await handleMessage(env, row, state); } catch (error) {
        await kvSet(env, 'last_error', JSON.stringify({ at: new Date().toISOString(), error: String((error && error.message) || error) }));
      }
      cursor = row.id;
      await kvSet(env, 'cursor', String(cursor));
    }
    await runReminders(env, state).catch(() => {});
  } finally {
    await env.DB.prepare("UPDATE bot_kv SET value = '0' WHERE name = 'lock'").run().catch(() => {});
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

export default {
  async fetch(request, env, ctx) {
    BOT_ID = Number(env.BOT_ID) || BOT_ID;
    const url = new URL(request.url);
    const k = url.searchParams.get('k') || '';
    const secret = String(env.KICK_SECRET || '');
    if (url.pathname === '/kick') {
      if (secret && k !== secret) return json({ ok: false, error: 'forbidden' }, 403);
      ctx.waitUntil(tick(env).catch(() => {}));
      return json({ ok: true });
    }
    if (url.pathname === '/init') {
      if (secret && k !== secret) return json({ ok: false, error: 'forbidden' }, 403);
      try { return json(await initBot(env)); } catch (error) { return json({ ok: false, error: String((error && error.stack) || error) }, 500); }
    }
    if (url.pathname === '/status') {
      if (secret && k !== secret) return json({ ok: false, error: 'forbidden' }, 403);
      const kv = await env.DB.prepare('SELECT name, length(value) AS len FROM bot_kv ORDER BY name').all();
      const unused = await env.DB.prepare('SELECT COUNT(*) AS n FROM e2ee_prekeys WHERE user_id = ? AND used = 0').bind(BOT_ID).first();
      return json({
        ok: true,
        botId: BOT_ID,
        cursor: await kvGet(env, 'cursor'),
        unusedPrekeys: Number(unused && unused.n) || 0,
        last: await loadJSON(env, 'last'),
        lastError: await loadJSON(env, 'last_error'),
        kv: (kv.results || []).map((r) => r.name + ':' + r.len)
      });
    }
    return new Response('xingxing bot online');
  },

  async scheduled(event, env, ctx) {
    BOT_ID = Number(env.BOT_ID) || BOT_ID;
    ctx.waitUntil(tick(env).catch(() => {}));
  }
};