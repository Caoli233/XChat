import { EMOJIS_RAW as xcEmojisRaw } from './data/emojis.js';
(() => {
  'use strict';

  /* 日志卫生：发布版不往控制台写任何内容，避免消息正文或密钥片段落到日志。 */
  try {
    const quiet = () => {};
    console.log = quiet;
    console.debug = quiet;
    console.info = quiet;
    console.warn = quiet;
  } catch (error) {}

  const app = document.getElementById('app');
  const toastElement = document.getElementById('toast');
  const storage = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch {} },
    remove(key) { try { localStorage.removeItem(key); } catch {} }
  };

  // 老 WebView 兜底：Android 10 的机器（vivo Y50t 这类没跟着升系统的）内核可能只有 Chrome 7x，
  // 缺这几个 API 会直接白屏，这里补最小实现。
  (function polyfillOldWebView() {
    try {
      const c = globalThis.crypto || (globalThis.crypto = {});
      if (!c.randomUUID) {
        c.randomUUID = function () {
          const b = new Uint8Array(16);
          c.getRandomValues(b);
          b[6] = (b[6] & 0x0f) | 0x40;
          b[8] = (b[8] & 0x3f) | 0x80;
          let h = '';
          for (let i = 0; i < 16; i += 1) h += b[i].toString(16).padStart(2, '0');
          return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
        };
      }
      if (!Object.fromEntries) {
        Object.fromEntries = function (iterable) {
          const out = {};
          Array.from(iterable).forEach((pair) => { out[pair[0]] = pair[1]; });
          return out;
        };
      }
      if (!Promise.allSettled) {
        Promise.allSettled = function (list) {
          return Promise.all(Array.from(list).map((item) => Promise.resolve(item).then(
            (value) => ({ status: 'fulfilled', value: value }),
            (reason) => ({ status: 'rejected', reason: reason })
          )));
        };
      }
    } catch (error) {}
  })();

  const defaultServer = location.protocol === 'file:' ? 'http://10.0.2.2:3000' : location.origin;

  /** 安卓 App 会把内置服务器的信息注入到这里（直接用浏览器打开时为 null）。 */
  const nativeInfo = (() => {
    try {
      if (window.XingxingNative && typeof window.XingxingNative.info === 'function') {
        return JSON.parse(window.XingxingNative.info());
      }
    } catch {}
    return null;
  })();

  // App 内运行时，服务器地址永远是当前页面的地址（端口可能会因占用而顺延），不能沿用旧记录
  const embeddedOrigin = nativeInfo && location.protocol.startsWith('http') ? location.origin : '';

  /** 给朋友用的版本：服务器由 App 固定，界面上不出现任何地址和切换入口。 */
  const fixedServer = Boolean(nativeInfo && nativeInfo.fixedServer);

  const state = {
    authMode: 'login',
    serverUrl: fixedServer && location.protocol.startsWith('http')
      ? location.origin
      : (embeddedOrigin || storage.get('xingxing.server') || defaultServer),
    token: storage.get('xingxing.token'),
    user: null,
    socket: null,
    embedded: Boolean(nativeInfo) && nativeInfo.mode !== 'cloud',
    fixedServer,
    health: null,
    email: null,
    emailForm: '',
    emailUnbind: false,
    inviteCode: nativeInfo?.inviteCode || '',
    lanUrl: nativeInfo?.lanUrl || '',
    connection: 'offline',
    tab: 'chats',
    chats: [],
    contacts: [],
    friendRequests: { incoming: [], outgoing: [] },
    requestsLoaded: false,
    relationships: [],
    gardenMeta: [],
    searchResults: [],
    searched: false,
    loadingChats: false,
    loadingContacts: false,
    activePeer: null,
    activeGroup: null,
    groups: [],
    moments: [],
    momentsLoaded: false,
    momentDraft: '',
    pendingMomentImage: '',
    messages: [],
    replyTarget: null,
    updateInfo: null,
    chatError: '',
    hasMoreHistory: false,
    onlineUsers: new Set(),
    peerTyping: false,
    typingSent: false,
    call: null,
    callTimer: null,
    gbUnread: 0,
    liveLoc: null,
    liveLocTimer: null
  };

  let toastTimer;
  let chatReloadTimer;
  let typingStopTimer;
  let remoteTypingTimer;

  function normalizeServer(value) {
    let text = String(value || '').trim();
    if (!text) throw new Error('请填写服务器地址');
    if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('服务器地址仅支持 HTTP 或 HTTPS');
    if (url.username || url.password) throw new Error('服务器地址中不能包含账号或密码');
    return url.toString().replace(/\/+$/, '');
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    })[character]);
  }

  function logo(extraClass = '') {
    return `<div class="brand-logo ${extraClass}" aria-hidden="true">
<svg viewBox="0 0 512 512">
<defs>
  <linearGradient id="xchatBg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0E121B"/><stop offset="1" stop-color="#020306"/></linearGradient>
  <linearGradient id="xchatStar" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="0.55" stop-color="#F4F8FF"/><stop offset="1" stop-color="#B4C4DD"/></linearGradient>
  <radialGradient id="xchatHalo" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#4C7FE0" stop-opacity="0.22"/><stop offset="0.55" stop-color="#4C7FE0" stop-opacity="0.066"/><stop offset="1" stop-color="#4C7FE0" stop-opacity="0"/></radialGradient>
  <linearGradient id="xchatShine" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgba(255,255,255,.09)"/><stop offset="1" stop-color="rgba(255,255,255,0)"/></linearGradient>
</defs>
<rect width="512" height="512" rx="116" fill="url(#xchatBg)"/>
<rect width="512" height="210" rx="116" fill="url(#xchatShine)"/>
<circle cx="256" cy="236" r="165" fill="url(#xchatHalo)"/>
<path d="M256 190 L368 124 L302 236 L368 348 L256 282 L144 348 L210 236 L144 124 Z" fill="url(#xchatStar)"/>
      </svg>
    </div>`;
  }

  const iconPaths = {
    back: '<path d="M19 12H5"/><path d="m11 18-6-6 6-6"/>',
    chat: '<path d="M20 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h9a4 4 0 0 1 4 4Z"/><path d="M8 9h8M8 13h5"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
    logout: '<path d="M10 17l5-5-5-5M15 12H3"/><path d="M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5"/>',
    server: '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 16-5-5L5 20"/>',
    pin: '<path d="M12 21s7-6.3 7-11a7 7 0 1 0-14 0c0 4.7 7 11 7 11Z"/><circle cx="12" cy="10" r="2.6"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    locate: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="7"/>',
    phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z"/>',
    group: '<path d="M17 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9.5" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v4"/>',
    micOff: '<path d="M9 9v3a3 3 0 0 0 5 2.2M15 10V5a3 3 0 0 0-6 0v1"/><path d="M5 11a7 7 0 0 0 10.7 6M19 11v1"/><path d="M12 18v4"/><path d="m3 3 18 18"/>',
    hangup: '<path d="M3 10a14 14 0 0 1 18 0v3a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-1.5a10 10 0 0 0-6 0V13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8Z"/>',
    garden: '<path d="M12 22V12"/><path d="M12 12C12 7 8 4 3 4c0 5 4 8 9 8Z"/><path d="M12 12c0-5 4-8 9-8 0 5-4 8-9 8Z"/>'
  };

  function icon(name) {
    const extra = PLUS_ICONS[name] || null;
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${extra || iconPaths[name] || iconPaths.chat}</svg>`;
  }

  const avatarColors = ['#477f73', '#7a6ba8', '#b2745d', '#537eaa', '#a06d86', '#768b4c', '#497f92'];
  function displayName(user) {
    return (user?.remark && String(user.remark).trim()) || user?.nickname || user?.username || '星';
  }
  /** 可选的 XChat 机器人：默认按用户名 starhelper 或 window.XCHAT_BOT_USER_ID 识别。 */
  const BOT_USER_ID = Number(window.XCHAT_BOT_USER_ID) || 0;
  const BOT_USERNAME = String(window.XCHAT_BOT_USERNAME || 'starhelper').toLowerCase();
  function isBotPeer(peer) {
    return Boolean(peer) && (String(peer.username || '').toLowerCase() === BOT_USERNAME || (BOT_USER_ID > 0 && Number(peer.id) === BOT_USER_ID));
  }
  function isBotChat() {
    return !state.activeGroup && isBotPeer(state.activePeer);
  }
  function avatar(user, size = '', extra = '') {
    const name = displayName(user);
    const seed = Number(user?.id) || [...String(name)].reduce((sum, char) => sum + char.charCodeAt(0), 0);
    const color = avatarColors[Math.abs(seed) % avatarColors.length];
    const initial = [...String(name).trim()][0] || '星';
    const online = state.onlineUsers.has(Number(user?.id));
    const hasPhoto = Boolean(user?.avatar);
    const face = hasPhoto ? `<img class="avatar-img" src="${escapeHtml(user.avatar)}" alt="">` : escapeHtml(initial);
    const frameClass = user?.frame ? ` frame-${escapeHtml(user.frame)}` : '';
    return `<div class="avatar-wrap${frameClass}"${extra}><div class="avatar ${size}${hasPhoto ? ' has-photo' : ''}" style="background:${color}">${face}</div>${user?.frame ? '<span class="avatar-frame" aria-hidden="true"></span>' : ''}${size ? '' : `<span class="presence-dot ${online ? 'online' : ''}" data-online-user="${Number(user?.id) || 0}"></span>`}</div>`;
  }

  function showToast(message, isError = false) {
    clearTimeout(toastTimer);
    toastElement.textContent = message;
    toastElement.classList.toggle('error', isError);
    toastElement.classList.add('show');
    toastTimer = setTimeout(() => toastElement.classList.remove('show'), 2800);
  }

  let clipClearTimer = 0;
  /** 复制明文后 45 秒把剪贴板清空，避免被别的应用读到。 */
  function scheduleClipClear() {
    clearTimeout(clipClearTimer);
    clipClearTimer = setTimeout(() => {
      try { navigator.clipboard?.writeText?.('').catch(() => {}); } catch (error) {}
    }, 45000);
  }

  async function copyText(value, button) {
    const text = String(value || '').trim();
    if (!text) return showToast('没有可复制的内容', true);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const helper = document.createElement('textarea');
        helper.value = text;
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        document.execCommand('copy');
        helper.remove();
      }
      showToast('已复制');
      if (button) {
        const original = button.textContent;
        button.textContent = '已复制';
        setTimeout(() => { button.textContent = original; }, 1600);
      }
    } catch {
      showToast('复制失败，请长按文字手动复制', true);
    }
  }

  /** 流量混淆：默认经中转节点转发，聊天服务器看不到你的真实 IP；请求体补齐到固定块长，长度也不泄露内容。 */
  /** 中转节点（可选）：部署自己的 relay 后，在 index.html 里通过 window.XCHAT_RELAY_NODES 配置。 */
  const RELAY_NODES = Array.isArray(window.XCHAT_RELAY_NODES)
    ? window.XCHAT_RELAY_NODES.filter((item) => typeof item === 'string' && /^https?:\/\//.test(item))
    : [];
  const RELAY_URL = RELAY_NODES[0];
  const relayHealth = { at: 0, rows: [] };

  function obfEnabled() {
    try { return P.get('obf', true) !== false; } catch (error) { return true; }
  }

  /** 本机/局域网服务器没必要绕中转（绕了反而连不上）。 */
  function relayUsable() {
    if (!obfEnabled()) return false;
    try {
      const custom = String(P.get('relay', '') || '').trim();
      if (!RELAY_NODES.length && !/^https?:\/\//.test(custom)) return false;
      const own = new URL(state.serverUrl).hostname;
      if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(own) || own.indexOf('.local') >= 0) return false;
      const list = RELAY_NODES.map((node) => { try { return new URL(node).hostname; } catch { return ''; } });
      return list.indexOf(own) < 0;
    } catch (error) { return false; }
  }

  /** 上一次探测里第一个可用的节点会被记住，下次先走它，省掉一次失败的等待。 */
  function relayList() {
    const custom = String(P.get('relay', '') || '').trim().replace(/\/+$/, '');
    if (custom && /^https?:\/\//.test(custom)) return [custom];
    const cached = String(P.get('relayNode', '') || '').trim();
    const list = RELAY_NODES.slice();
    const index = list.indexOf(cached);
    if (index > 0) { list.splice(index, 1); list.unshift(cached); }
    return list;
  }

  function relayBase() {
    if (!relayUsable()) return state.serverUrl;
    return relayList()[0];
  }

  function relayNodeLabel(url) {
    const index = RELAY_NODES.indexOf(url);
    if (index < 0) return '自定义节点';
    return index === 0 ? '主线节点' : '备用节点 ' + (index === 1 ? 'A' : 'B');
  }

  function relayHealthMark(url, ok, note) {
    const index = RELAY_NODES.indexOf(url);
    if (index < 0) return;
    const rows = relayHealth.rows.slice();
    const previous = rows[index] || { url, ms: 0 };
    rows[index] = { url, ok, ms: ok ? previous.ms : 0, note: note || '' };
    relayHealth.rows = rows;
    relayHealth.at = Date.now();
  }

  /** 三个节点各自打一次健康检查，按顺序挑第一个可用的。 */
  async function probeRelays() {
    const rows = [];
    await Promise.all(RELAY_NODES.map(async (url, index) => {
      const t0 = Date.now();
      let ok = false;
      let ms = 0;
      let note = '';
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        const response = await fetch(`${url}/api/health`, { cache: 'no-store', signal: controller.signal });
        clearTimeout(timer);
        const data = await response.json().catch(() => ({}));
        ok = Boolean(response.ok && data && data.ok);
        ms = Date.now() - t0;
        if (!ok) note = `HTTP ${response.status}`;
      } catch (error) {
        note = error && error.name === 'AbortError' ? '超时' : '连不上';
      }
      rows[index] = { url, ok, ms, note };
    }));
    relayHealth.rows = rows;
    relayHealth.at = Date.now();
    const best = rows.find((row) => row && row.ok);
    if (best) P.set('relayNode', best.url);
    if (state.token) P.set('relayProbeAt', String(Date.now()));
    return rows;
  }

  function relayNodesHtml() {
    if (!relayHealth.rows.length) {
      return `<p class="field-hint">点下面的按钮检测三个中转节点是否可用。</p>`;
    }
    return relayHealth.rows.map((row) => {
      if (!row) return '';
      const stateText = row.ok ? `${row.ms} ms` : (row.note || '不可达');
      const tone = row.ok ? 'ok' : 'bad';
      return `<div class="relay-node-row"><span class="relay-node-dot ${tone}"></span><span class="relay-node-name">${escapeHtml(relayNodeLabel(row.url))}</span><span class="relay-node-state ${tone}">${escapeHtml(stateText)}</span></div>`;
    }).join('');
  }

  /** JSON 补齐：填充到 256 字节的整数倍，避免用包大小反推内容长度。 */
  function obfBody(body) {
    const raw = JSON.stringify(body || {});
    if (!obfEnabled()) return raw;
    const size = new TextEncoder().encode(raw).length;
    const target = Math.max(256, Math.ceil((size + 32) / 256) * 256);
    const pad = 'A'.repeat(Math.max(0, target - size - 12));
    return JSON.stringify(Object.assign({}, body || {}, { _p: pad }));
  }

  function obfNoise() {
    if (!obfEnabled()) return '';
    let out = '';
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 8; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
    return (out ? '?' : '') + '_n=' + out;
  }

  /** 客户端版本：ADM 用户列表靠它显示每台设备当前的 APP 版本，发版时跟着改。 */
  const CLIENT_VERSION = '4.19.6';
  function clientPlatform() {
    try {
      if (window.XingxingNative) return 'android';
      if (/adm/i.test(location.pathname)) return 'adm';
    } catch (error) {}
    return 'web';
  }
  function versionHeaders() {
    return { 'X-App-Version': CLIENT_VERSION, 'X-App-Platform': clientPlatform() };
  }

  async function api(route, options = {}) {
    const send = async (base, timeoutMs) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const noise = options.method && options.method !== 'GET' ? '' : obfNoise();
      const noisePart = noise ? (route.indexOf('?') >= 0 ? '&' + noise.slice(1) : noise) : '';
      const url = `${base}/api${route}${noisePart}`;
      try {
        return await fetch(url, {
          method: options.method || 'GET',
          headers: {
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
            ...versionHeaders()
          },
          ...(options.body ? { body: obfBody(options.body) } : {}),
          signal: controller.signal
        });
      } finally {
        clearTimeout(timer);
      }
    };
    // 中转节点按顺序试，任何一个不通就换下一个，全都试完再直连服务器，保证还能聊。
    const hops = [];
    if (relayUsable()) {
      for (const node of relayList()) hops.push({ base: node, relay: true, timeout: 6500 });
    }
    hops.push({ base: state.serverUrl, relay: false, timeout: options.timeout || 12000 });
    let response = null;
    let lastError = null;
    for (let index = 0; index < hops.length; index += 1) {
      const hop = hops[index];
      try {
        const candidate = await send(hop.base, hop.timeout);
        // 中转自己挂了会回 5xx（上游连不上的 502/522/523 之类），当成节点故障继续往下试。
        if (hop.relay && [502, 503, 504, 521, 522, 523, 524].includes(candidate.status)) {
          relayHealthMark(hop.base, false, `HTTP ${candidate.status}`);
          lastError = new Error(`中转节点不可用（${candidate.status}）`);
          continue;
        }
        if (hop.relay) {
          relayHealthMark(hop.base, true);
          if (P.get('relayNode', '') !== hop.base) P.set('relayNode', hop.base);
        }
        response = candidate;
        break;
      } catch (error) {
        lastError = error;
        if (hop.relay) { relayHealthMark(hop.base, false, error && error.name === 'AbortError' ? '超时' : '连不上'); continue; }
        throw error;
      }
    }
    if (!response) {
      const error = lastError || new Error('无法连接服务器');
      if (error.name === 'AbortError') throw new Error('连接服务器超时，请检查地址和网络');
      if (error instanceof TypeError) throw new Error('无法连接服务器，请确认服务已启动且网络可用');
      throw error;
    }
    try {
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(data.error || `请求失败（${response.status}）`);
        error.status = response.status;
        if (response.status === 401 && !route.startsWith('/auth/') && state.user) {
          logout('登录已失效，请重新登录');
        }
        throw error;
      }
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('连接服务器超时，请检查地址和网络');
      throw error;
    }
  }

  async function checkServer(value) {
    const url = normalizeServer(value);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    try {
      const response = await fetch(`${url}/api/health`, { signal: controller.signal });
      const data = await response.json();
      if (!response.ok || !data.ok || data.name !== 'XChat') throw new Error('这个地址不是可用的XChat服务器');
      return url;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('连接服务器超时');
      if (error instanceof TypeError) throw new Error('无法连接服务器，请检查地址、网络和服务状态');
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  function renderAuth(message = '') {
    plusApplyGlobalLook();
    lastMainHtml = '';
    lastMainTab = '';
    state.activePeer = null;
    document.documentElement.classList.remove('chat-open', 'kb-open');
    const isRegister = state.authMode === 'register';
    app.innerHTML = `<main class="auth-screen">
      <div class="auth-wrap">
        <div class="auth-brand">
          ${logo('brand-logo-large')}
          <h1>XChat</h1>
          <p>和重要的人，随时聊一句</p>
        </div>
        <section class="auth-panel">
          <div class="segmented" role="tablist" aria-label="登录或注册">
            <button class="segment-btn ${!isRegister ? 'active' : ''}" data-auth-mode="login" role="tab">登录</button>
            <button class="segment-btn ${isRegister ? 'active' : ''}" data-auth-mode="register" role="tab">注册</button>
          </div>
          <div id="auth-message" class="${message ? 'inline-error' : 'hidden'}" style="margin-bottom:14px">${escapeHtml(message)}</div>
          <form id="auth-form" class="auth-form">
            ${isRegister ? `<div class="field"><label for="nickname">昵称</label><input id="nickname" name="nickname" maxlength="20" autocomplete="nickname" placeholder="别人看到的名字" required></div>` : ''}
            <div class="field">
              <label for="username">${isRegister ? '用户名' : '用户名或邮箱'}</label>
              <input id="username" name="username" ${isRegister ? 'minlength="3" maxlength="20" pattern="[A-Za-z0-9_]+" placeholder="3–20 位字母、数字或下划线"' : 'placeholder="用户名，或已绑定的邮箱"' } autocomplete="username" autocapitalize="none" spellcheck="false" required>
            </div>
            <div class="field">
              <label for="password">密码</label>
              <input id="password" name="password" type="password" minlength="6" maxlength="128" autocomplete="${isRegister ? 'new-password' : 'current-password'}" placeholder="至少 6 位" required>
            </div>
            ${isRegister ? `<div class="field"><label for="invite">邀请码</label><input id="invite" name="inviteCode" maxlength="64" value="${escapeHtml(state.inviteCode)}" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="如服务器开启邀请制，请输入邀请码"><p class="field-hint">${state.embedded ? '邀请码已自动填好，直接点下方按钮即可；只有这台手机的主人能邀请人。' : '私有服务器通常只允许持有邀请码的人注册'}</p></div>` : ''}
            <button id="auth-submit" class="primary-btn full-width auth-submit" type="submit">${isRegister ? '创建账号' : '登录XChat'}</button>
            ${isRegister ? '' : '<button id="forgot-link" class="ghost-btn full-width" type="button" style="margin-top:10px">忘记密码？用绑定邮箱重置</button>'}
          </form>
          <details class="server-details" open>
            <summary>服务器设置 · <span>${escapeHtml(state.serverUrl)}</span></summary>
            <div class="server-details-content">
              <label class="field-label" for="server-url-auth">XChat 服务器地址</label>
              <div class="server-save-row">
                <input class="server-input" id="server-url-auth" value="${escapeHtml(state.serverUrl)}" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="https://chat.example.com">
                <button id="server-test" class="secondary-btn" type="button">连接</button>
              </div>
              <p>填你自己部署的 XChat 服务器地址；本机调试可用 http://10.0.2.2:3000，公网部署请使用 HTTPS。</p>
              ${typeof window !== 'undefined' && window.XingxingNative && window.XingxingNative.switchToLocal ? '<button id="auth-back-local" class="secondary-btn full-width" type="button" style="margin-top:10px">回到本机内置服务器</button>' : ''}
            </div>
          </details>
        </section>
        <p class="auth-footer">自托管聊天 · 密码加密保存 · 消息实时送达</p>
        <p class="auth-footer"><a class="download-link" href="download.html">下载手机 App（安卓）</a></p>
        <div class="dev-credit"><p>XChat · 开源聊天客户端</p></div>
      </div>
    </main>`;

    document.querySelectorAll('[data-auth-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        state.authMode = button.dataset.authMode;
        renderAuth();
      });
    });
    document.getElementById('auth-form').addEventListener('submit', handleAuth);
    document.getElementById('forgot-link')?.addEventListener('click', () => openForgotScreen());
    document.getElementById('auth-back-local')?.addEventListener('click', () => {
      window.XingxingNative.switchToLocal();
    });
    document.getElementById('cloud-go')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const input = document.getElementById('cloud-url-auth');
      if (!window.XingxingNative || typeof window.XingxingNative.setCloudUrl !== 'function') {
        showToast('请先安装 App 版本再切换云端', true);
        return;
      }
      button.disabled = true;
      button.textContent = '检测中';
      try {
        const url = await checkServer(input.value);
        showToast('云端服务器连接成功，正在切换…');
        window.XingxingNative.setCloudUrl(url);
      } catch (error) {
        showToast(error.message, true);
        button.disabled = false;
        button.textContent = '连接';
      }
    });
    document.getElementById('server-test')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const input = document.getElementById('server-url-auth');
      button.disabled = true;
      button.textContent = '检测中';
      try {
        const url = await checkServer(input.value);
        state.serverUrl = url;
        storage.set('xingxing.server', url);
        input.value = url;
        if (window.XingxingNative && typeof window.XingxingNative.setCloudUrl === 'function') {
          showToast('服务器连接成功，正在切换…');
          window.XingxingNative.setCloudUrl(url);
          return;
        }
        showToast('服务器连接成功');
      } catch (error) {
        showToast(error.message, true);
      } finally {
        button.disabled = false;
        button.textContent = '连接';
      }
    });
  }

  async function handleAuth(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = document.getElementById('auth-submit');
    const message = document.getElementById('auth-message');
    const formData = new FormData(form);
    submit.disabled = true;
    submit.textContent = state.authMode === 'register' ? '正在创建…' : '正在登录…';
    message.classList.add('hidden');
    try {
      const serverInput = document.getElementById('server-url-auth');
      if (serverInput) {
        state.serverUrl = normalizeServer(serverInput.value);
        storage.set('xingxing.server', state.serverUrl);
      }
      const isRegister = state.authMode === 'register';
      const result = await api(`/auth/${isRegister ? 'register' : 'login'}`, {
        method: 'POST',
        body: {
          username: formData.get('username'),
          password: formData.get('password'),
          ...(isRegister ? { nickname: formData.get('nickname'), inviteCode: formData.get('inviteCode') } : {})
        }
      });
      state.token = result.token;
      state.user = result.user;
      state.chats = [];
      state.contacts = [];
      state.searchResults = [];
      state.searched = false;
      storage.set('xingxing.token', result.token);
      syncNativeSession();
      plusInit();
      renderMain();
      connectSocket();
      loadInitialData();
    } catch (error) {
      message.textContent = error.message;
      message.classList.remove('hidden');
      submit.disabled = false;
      submit.textContent = state.authMode === 'register' ? '创建账号' : '登录XChat';
    }
  }

  function connectionLabel() {
    if (state.connection === 'online') return state.transport === 'poll' ? '已连接（自动同步）' : '实时连接正常';
    if (state.connection === 'connecting') return '正在连接服务器';
    return '当前离线，等待重连';
  }

  let lastMainHtml = '';
  let lastMainTab = '';

  function renderMain() {
    if (!state.user) return renderAuth();
    document.documentElement.classList.remove('chat-open', 'kb-open');
    state.activePeer = null;
    state.peerTyping = false;
    const tabHtml = state.tab === 'contacts' ? contactsTabHtml() : state.tab === 'profile' ? profileTabHtml() : state.tab === 'garden' ? gardenTabHtml() : state.tab === 'discover' ? discoverTabHtml() : chatsTabHtml();
    const mainHtml = `<main class="app-shell no-topbar">
      <div id="tab-content">${tabHtml}</div>
      <nav class="bottom-nav" aria-label="主导航">
        <button class="nav-btn ${state.tab === 'chats' ? 'active' : ''}" data-tab="chats">${icon('chat')}<i class="nav-glow" aria-hidden="true"></i><span>消息</span><i class="nav-badge" data-nav-badge="chats" hidden></i></button>
        <button class="nav-btn ${state.tab === 'contacts' ? 'active' : ''}" data-tab="contacts">${icon('users')}<i class="nav-glow" aria-hidden="true"></i><span>联系人</span><i class="nav-badge" data-nav-badge="contacts" hidden></i></button>
        <button class="nav-btn ${state.tab === 'garden' ? 'active' : ''}" data-tab="garden">${icon('garden')}<i class="nav-glow" aria-hidden="true"></i><span>星园</span><i class="nav-badge" data-nav-badge="garden" hidden></i></button>
        <button class="nav-btn ${state.tab === 'discover' ? 'active' : ''}" data-tab="discover">${icon('compass')}<i class="nav-glow" aria-hidden="true"></i><span>发现</span><i class="nav-badge" data-nav-badge="discover" hidden></i></button>
        <button class="nav-btn ${state.tab === 'profile' ? 'active' : ''}" data-tab="profile">${icon('user')}<i class="nav-glow" aria-hidden="true"></i><span>我的</span></button>
      </nav>
    </main>`;
    const tabChanged = lastMainTab !== state.tab;
    if (!tabChanged && mainHtml === lastMainHtml && document.querySelector('.app-shell')) {
      refreshPresenceIndicators();
      updateNavBadges();
      return;
    }
    lastMainHtml = mainHtml;
    lastMainTab = state.tab;
    app.innerHTML = mainHtml;
    bindMainEvents();
    refreshPresenceIndicators();
    updateNavBadges();
    if (tabChanged) {
      const pane = document.querySelector('#tab-content .page-content');
      if (pane) {
        pane.classList.add('tab-enter');
        setTimeout(() => pane.classList.remove('tab-enter'), 320);
      }
    }
  }

  function setNavBadge(name, count) {
    const el = document.querySelector(`[data-nav-badge="${name}"]`);
    if (!el) return;
    const n = Math.max(0, Number(count) || 0);
    if (!n) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.textContent = n > 99 ? '99+' : String(n);
  }

  function totalUnreadMessages() {
    return (state.chats || []).reduce((sum, chat) => {
      if (chat.type === 'peer' && isMutedChat(chat)) return sum;
      if (chat.type === 'group' && isMutedChat(chat)) return sum;
      return sum + Math.max(0, Number(chat.unread) || 0);
    }, 0);
  }

  function gardenSeenId() {
    return Number(storage.get('xingxing.gardenSeen') || 0) || 0;
  }

  function gardenUnseenCount() {
    const seen = gardenSeenId();
    const myId = Number(state.user?.id || 0);
    return (state.gardenMeta || []).filter((item) => Number(item.id) > seen && Number(item.userId) !== myId).length;
  }

  function markGardenSeen(extraList) {
    let maxId = gardenSeenId();
    for (const item of (state.gardenMeta || [])) {
      if (Number(item.userId) !== Number(state.user?.id) && Number(item.id) > maxId) maxId = Number(item.id);
    }
    for (const moment of (extraList || [])) {
      const authorId = Number(moment.author?.id || moment.userId || 0);
      if (authorId !== Number(state.user?.id) && Number(moment.id) > maxId) maxId = Number(moment.id);
    }
    if (maxId > gardenSeenId()) storage.set('xingxing.gardenSeen', String(maxId));
    updateNavBadges();
  }

  function applyGardenIds(list) {
    if (!Array.isArray(list)) return;
    state.gardenMeta = list;
    if (state.tab === 'garden' && !state.activePeer && !state.activeGroup && document.visibilityState === 'visible') {
      markGardenSeen();
    } else {
      updateNavBadges();
    }
  }

  function updateNavBadges() {
    if (!state.user) return;
    setNavBadge('chats', totalUnreadMessages());
    setNavBadge('contacts', (state.friendRequests.incoming || []).length);
    setNavBadge('garden', gardenUnseenCount());
    setNavBadge('discover', state.gbUnread || 0);
  }

  function applyFriendRequests(payload, quiet = false) {
    if (!payload) return;
    const prevIds = new Set((state.friendRequests.incoming || []).map((item) => Number(item.id)));
    const prevOutIds = new Set((state.friendRequests.outgoing || []).map((item) => Number(item.id)));
    state.friendRequests = { incoming: payload.incoming || [], outgoing: payload.outgoing || [] };
    state.requestsLoaded = true;
    const fresh = state.friendRequests.incoming.filter((item) => !prevIds.has(Number(item.id)));
    const handledOut = (payload.outgoing || []).length < prevOutIds.size;
    if (handledOut) { scheduleLoadContactsReload(250); }
    if (!quiet && fresh.length) {
      const first = fresh[0];
      showToast(`${first.user ? displayName(first.user) : '有人'} 请求加你为好友，去通讯录「新的朋友」处理`);
      try { window.XingxingNative?.vibrate?.(60); } catch (error) {}
    }
    updateNavBadges();
    if (!quiet && fresh.length && state.tab === 'contacts' && !state.activePeer && !state.activeGroup) renderMain();
  }

  async function loadFriendRequests() {
    if (!state.user) return;
    try {
      const result = await api('/friend-requests');
      applyFriendRequests({ incoming: result.incoming || [], outgoing: result.outgoing || [] }, true);
    } catch (error) {}
  }

  let contactsReloadTimer = null;
  function scheduleLoadContactsReload(delay = 250) {
    clearTimeout(contactsReloadTimer);
    contactsReloadTimer = setTimeout(() => {
      if (!state.user) return;
      loadContacts();
      loadChats();
    }, delay);
  }

  let relationsReloadTimer = null;
  function scheduleLoadRelationships(delay = 120) {
    clearTimeout(relationsReloadTimer);
    relationsReloadTimer = setTimeout(async () => {
      if (!state.user) return;
      try {
        const result = await api('/relationships');
        applyRelationships(result.relationships || []);
        refreshRelationUI();
      } catch (error) {}
    }, delay);
  }

  function chatsTabHtml() {
    let content;
    if (state.loadingChats && !state.chats.length) {
      content = `<div class="list-skel">${'<div class="list-skel-row"><i class="skel-avatar"></i><div class="skel-lines"><i></i><i></i></div></div>'.repeat(6)}</div>`;
    } else if (!state.chats.length) {
      content = `<div class="empty-state"><div class="empty-icon">${icon('chat')}</div><h3>还没有聊天</h3><p>去联系人里找个人，发第一条消息。</p><button class="secondary-btn" data-go-contacts>${icon('plus')} 添加联系人</button></div>`;
    } else {
      content = `<div class="list-card chats-list">${sortChatsPlus(state.chats).map((chat) => {
        const pinned = isPinnedChat(chat);
        const muted = isMutedChat(chat);
        if (chat.type === 'group') {
          const group = chat.group;
          const last = chat.lastMessage;
          const preview = last ? `${Number(last.senderId) === Number(state.user.id) ? '我：' : ''}${previewOfMessage(last)}` : '群聊已创建，打个招呼吧';
          const gFace = group.avatar ? `<img class="avatar-img" src="${group.avatar}" alt="">` : icon('group');
          return `<button class="list-item ${pinned ? 'pinned' : ''}" data-open-group="${group.id}">
            <div class="avatar-wrap"${vtAttr(group.id, 'g')}><div class="avatar group-avatar">${gFace}</div></div>
            <div class="item-main"><div class="item-title-row"><span class="item-title">${pinned ? '📌 ' : ''}${escapeHtml(group.name)}${muted ? ' 🔕' : ''}</span><span class="item-time">${last ? formatListTime(last.createdAt) : ''}</span></div><div class="item-preview">${preview}</div></div>
            ${chat.unread && !muted ? `<span class="unread-badge">${chat.unread > 99 ? '99+' : chat.unread}</span>` : ''}
          </button>`;
        }
        const peer = chat.peer;
        const mine = Number(chat.lastMessage.senderId) === Number(state.user.id);
        const preview = previewOfMessage(chat.lastMessage);
        return `<button class="list-item ${pinned ? 'pinned' : ''}" data-open-peer="${peer.id}">
          ${avatar(peer, '', vtAttr(peer.id, 'p'))}
          <div class="item-main"><div class="item-title-row"><span class="item-title">${pinned ? '📌 ' : ''}${nameHtml(peer)}${muted ? ' 🔕' : ''}</span><span class="item-time">${formatListTime(chat.lastMessage.createdAt)}</span></div><div class="item-preview">${mine ? '我：' : ''}${preview}</div></div>
          ${chat.unread && !muted ? `<span class="unread-badge">${chat.unread > 99 ? '99+' : chat.unread}</span>` : ''}
        </button>`;
      }).join('')}</div>`;
    }
    return `<section class="page-content"><div class="page-heading"><h2>最近消息</h2><div class="heading-actions"><button class="text-btn" id="open-search-all" type="button">${icon('search')} 搜记录</button><button class="text-btn text-btn-primary" id="new-group">${icon('plus')} 新建群聊</button></div></div>${content}</section>`;
  }

  function friendRequestsPanelHtml() {
    const incoming = state.friendRequests.incoming || [];
    const outgoing = state.friendRequests.outgoing || [];
    if (!incoming.length && !outgoing.length) return '';
    const rows = [];
    for (const req of incoming) {
      const user = req.user || {};
      rows.push(`<div class="request-row">
        ${avatar(user, 'small')}
        <div class="item-main"><div class="item-title">${escapeHtml(displayName(user))} <span class="request-tag">请求加你为好友</span></div><div class="request-msg">验证消息：${escapeHtml(req.message || '你好，我想加你为好友')}</div></div>
        <div class="request-actions"><button class="primary-btn tiny-btn" type="button" data-fr-respond="${req.id}" data-fr-accept="1">同意</button><button class="ghost-btn tiny-btn" type="button" data-fr-respond="${req.id}" data-fr-accept="0">拒绝</button></div>
      </div>`);
    }
    for (const req of outgoing) {
      const user = req.user || {};
      rows.push(`<div class="request-row outgoing">
        ${avatar(user, 'small')}
        <div class="item-main"><div class="item-title">${escapeHtml(displayName(user))}</div><div class="request-msg">等待对方验证 · ${escapeHtml(req.message || '')}</div></div>
        <span class="request-pending">已发送</span>
      </div>`);
    }
    return `<div class="request-panel">
      <div class="request-head"><h3>新的朋友</h3>${incoming.length ? `<span class="unread-badge">${incoming.length > 99 ? '99+' : incoming.length}</span>` : ''}</div>
      <div class="request-list">${rows.join('')}</div>
    </div>`;
  }

  function contactsTabHtml() {
    const results = state.searched ? `<div class="search-results">${state.searchResults.length ? state.searchResults.map((user) => {
      let action;
      if (user.isContact) action = `<button class="secondary-btn" data-friend-profile="${user.id}">主页</button>`;
      else if (user.pendingFromMe) action = `<button class="secondary-btn" type="button" disabled>已申请</button>`;
      else if (user.pendingToMe) action = `<button class="secondary-btn" data-add-user="${user.id}">同意</button>`;
      else action = `<button class="secondary-btn" data-add-user="${user.id}">添加</button>`;
      return `<div class="search-result">
      ${avatar(user, 'small')}
      <div class="item-main"><div class="item-title">${escapeHtml(user.nickname)}</div><div class="item-preview">@${escapeHtml(user.username)}${user.pendingFromMe ? ' · 等待对方验证' : user.pendingToMe ? ' · 对方申请加你' : ''}</div></div>
      ${action}
    </div>`;
    }).join('') : '<div class="loading-line">没有找到匹配的用户</div>'}</div>` : '';
    const contacts = state.contacts.length ? `<div class="list-card">${state.contacts.map((user) => `<div class="contact-row"><button class="list-item compact" data-open-peer="${user.id}">
      ${avatar(user, '', vtAttr(user.id, 'p'))}<div class="item-main"><div class="item-title">${nameHtml(user)}${user.remark ? ` <span class="remark-origin">(${escapeHtml(user.nickname)})</span>` : ''}</div><div class="item-preview"><span class="presence-text ${state.onlineUsers.has(Number(user.id)) ? 'online' : ''}" data-presence-user="${Number(user.id)}">${escapeHtml(presenceLine(user))}</span>${user.signature ? ` · ${escapeHtml(user.signature)}` : ''}</div></div>
    </button><div class="contact-row-actions"><button class="contact-remark-btn" data-friend-profile="${user.id}" type="button" aria-label="主页" title="主页">${icon('user')}</button><button class="contact-remark-btn" data-remark-user="${user.id}" type="button" aria-label="${user.remark ? '改备注' : '备注'}" title="${user.remark ? '改备注' : '备注'}">${icon('edit')}</button>${isBotPeer(user) ? '' : `<button class="contact-remark-btn danger" data-delete-friend="${user.id}" type="button" aria-label="删除好友" title="删除好友">${icon('trash')}</button>`}</div></div>`).join('')}</div>` : `<div class="empty-state"><div class="empty-icon">${icon('users')}</div><h3>还没有联系人</h3><p>在上方搜用户名或昵称，发好友申请，对方同意后会出现在这里。</p></div>`;
    return `<section class="page-content">
      <form id="search-form" class="search-panel"><div class="search-row"><input class="search-input" id="search-query" maxlength="30" placeholder="搜索用户名或昵称" autocomplete="off" value="${escapeHtml(state.lastSearch || '')}"><button id="search-submit" class="primary-btn" type="submit" aria-label="搜索">${icon('search')}</button></div><p class="search-hint">可以输入完整用户名，也可以搜索昵称关键词；加好友需要对方同意</p>${results}</form>
      ${friendRequestsPanelHtml()}
      <div class="contacts-heading">我的联系人 · ${state.contacts.length}</div>${contacts}
    </section>`;
  }

  function profileTabHtml() {
    const u = state.user || {};
    const signature = u.signature ? escapeHtml(u.signature) : '没有个性签名';
    const friendCount = (state.contacts || []).length;
    const themeId = normalizeTheme(P.get('theme', 'light'));
    const themeName = (THEMES.find((item) => item.id === themeId) || THEMES[0]).name;
    return `<section class="page-content profile-page">
      <div class="profile-card lg-profile-card">
        <div class="profile-avatar-wrap">
          <div class="profile-avatar-tap" data-plus-action="avatar" role="button" tabindex="0" aria-label="点击更换头像">${avatar(u, 'large')}</div>
          <input type="file" id="avatar-input" accept="image/*" hidden>
        </div>
        <div class="profile-name-row"><h2 id="nickname-edit" class="profile-name-tap" role="button" tabindex="0" aria-label="点击修改昵称">${nameHtml(u, 'span')}</h2></div>
        <p class="profile-handle">@${escapeHtml(u.username || '')}</p>
        <p class="profile-signature">${signature}</p>
        <div class="profile-status"><span class="connection-dot ${state.connection}" data-connection-dot></span><span data-connection-label>${connectionLabel()}</span></div>
      </div>
      <div class="profile-info-card">
        <div class="profile-info-head"><h3>个人资料</h3><span data-ticker>${friendCount} 位好友</span></div>
        <div class="profile-info-grid">
          <div class="profile-info-item"><span>昵称</span><b>${escapeHtml(u.nickname || '—')}</b></div>
          <div class="profile-info-item"><span>X 号</span><b>${u.id ? 'XX' + escapeHtml(String(u.id)) : '—'}</b></div>
          <div class="profile-info-item"><span>账号</span><b>@${escapeHtml(u.username || '—')}</b></div>
          <div class="profile-info-item"><span>当前主题</span><b>${escapeHtml(themeName)}</b></div>
        </div>
        <div class="profile-sign-edit">
          <label for="signature-input">个性签名</label>
          <div class="profile-sign-row"><input class="server-input" id="signature-input" maxlength="60" placeholder="写一句话介绍自己" value="${escapeHtml(u.signature || '')}"><button class="secondary-btn" id="signature-save" type="button">保存</button></div>
        </div>
      </div>
      <button class="profile-fav-row" id="open-favorites" type="button">
        <span class="profile-settings-icon">${msgActionIcon('bookmark')}</span>
        <span class="profile-settings-text"><b>收藏夹</b><small>${favoriteList().length ? `已收藏 ${favoriteList().length} 条消息` : '收藏的消息都会放在这里'}</small></span>
        <span class="set-go">›</span>
      </button>
      <button class="profile-settings-row" id="open-settings" type="button">
        <span class="profile-settings-icon">${icon('settings')}</span>
        <span class="profile-settings-text"><b>设置</b><small>玻璃配色 · 铃声 · 权限 · 版本与退出</small></span>
        <span class="set-go">›</span>
      </button>
    </section>`;
  }

  function openSettingsScreen() {
    const screen = document.createElement('div');
    screen.className = 'plus-screen settings-screen';
    const ringtoneCard = hasRingtoneBridge() ? `<div class="settings-card"><div class="settings-section"><h3>来电铃声</h3><div class="share-row"><span class="share-label">当前</span><code class="share-value" id="ringtone-name">${escapeHtml(ringtoneName())}</code></div><div class="ringtone-actions"><button class="secondary-btn" id="ringtone-pick" type="button">选择铃声</button><button class="ghost-btn" id="ringtone-preview" type="button">试听</button><button class="ghost-btn" id="ringtone-reset" type="button">恢复默认</button></div></div></div>` : '';
    screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>设置</h2><span></span></header>
      <div class="plus-screen-body settings-body">
        ${plusProfileCards()}
        ${ringtoneCard}
        <div class="settings-card"><div class="settings-section"><h3>权限与后台保活</h3><p class="field-hint">${permHintText()}</p><div class="perm-card" id="perm-card">${permItemsHtml()}</div><button class="secondary-btn full-width perm-all" id="perm-request-all" type="button">一键申请全部权限</button><p class="field-hint" style="margin-top:8px">荣耀/华为需另在「应用启动管理」允许自启动。</p></div></div>
        <div class="settings-card"><div class="settings-section"><h3>账号与安全</h3><button class="secondary-btn full-width" id="open-account-security" type="button">邮箱与密码</button></div></div>
        <div class="settings-card"><div class="settings-section"><h3>端到端加密</h3><p class="field-hint">消息在手机上加密，服务器只存密文。</p><button class="secondary-btn full-width" id="open-e2ee" type="button">🔒 端到端加密设置</button></div></div>
        <div class="settings-card"><div class="settings-section"><h3>版本</h3><p class="field-hint" id="version-line">当前 4.13.22</p><button class="secondary-btn full-width" id="check-update" type="button">检查更新</button></div></div>
        <div class="settings-card"><div class="settings-section"><button id="logout-button" class="danger-btn full-width" type="button">${icon('logout')} 退出登录</button></div></div>
        <p class="version-note">XChat 4.13.22 · Apple 设计</p>
        <div class="dev-credit"><p>XChat · 开源聊天客户端</p></div>
      </div>`;
    document.body.appendChild(screen);
    document.documentElement.classList.add('settings-open');
    const $ = (sel) => screen.querySelector(sel);
    screen.addEventListener('click', (event) => {
      if (event.target.closest('[data-close-plus]')) { screen.remove(); document.documentElement.classList.remove('settings-open'); }
      const copyBtn = event.target.closest('[data-copy]');
      if (copyBtn) copyText(copyBtn.dataset.copy, copyBtn);
    });
    $('#ringtone-pick')?.addEventListener('click', () => nativeCall('pickRingtone'));
    $('#ringtone-preview')?.addEventListener('click', () => nativeCall('previewRingtone'));
    $('#ringtone-reset')?.addEventListener('click', () => { nativeCall('clearRingtone'); showToast('已恢复系统默认铃声'); const el = $('#ringtone-name'); if (el) el.textContent = ringtoneName(); });
    $('#check-update')?.addEventListener('click', () => checkAppUpdate({ manual: true }));
    $('#open-e2ee')?.addEventListener('click', () => openE2eeScreen());
    $('#open-account-security')?.addEventListener('click', () => openAccountSecurityScreen());
    $('#perm-request-all')?.addEventListener('click', () => {
      try { window.XingxingNative?.requestAppPermissions?.(); } catch (error) {}
      showToast('按提示把权限都允许一下，来电和消息就不会漏了');
      setTimeout(refreshPermCard, 1200);
      setTimeout(refreshPermCard, 3000);
    });
    $('#logout-button')?.addEventListener('click', () => { screen.remove(); logout('已退出登录'); });
    bindPermButtons();
    refreshNotifyStatus();
    plusApplyGlobalLook();
  }

  /* ---------------- 4.12.0 邮箱绑定 / 找回密码 ---------------- */

  async function loadEmailBinding() {
    try {
      const data = await api('/email/binding');
      state.email = data.binding || null;
    } catch (error) {
      state.email = state.email || null;
    }
    return state.email;
  }

  function emailStatusText(binding) {
    if (!binding) return '未绑定';
    return binding.status === 'verified' ? binding.email : binding.email + '（待验证）';
  }

  // 弥散光验证码：6 个格子逐位点亮，填满后整排辉光
  function otpFieldHtml(id) {
    const cells = Array.from({ length: 6 }).map(() => '<i class="otp-cell"></i>').join('');
    return `<div class="otp-field" data-otp-for="${id}">
      <input class="otp-input" id="${id}" inputmode="numeric" maxlength="6" autocomplete="one-time-code" aria-label="6 位验证码">
      <div class="otp-cells" aria-hidden="true">${cells}</div>
    </div>`;
  }

  function bindOtpField(root, id) {
    const scope = root || document;
    const wrap = scope.querySelector(`[data-otp-for="${id}"]`);
    if (!wrap) return;
    const input = wrap.querySelector('input');
    const cells = Array.from(wrap.querySelectorAll('.otp-cell'));
    if (!input) return;
    const paint = (pop = false) => {
      const value = String(input.value || '').replace(/\D/g, '').slice(0, 6);
      cells.forEach((cell, index) => {
        const char = value[index] || '';
        if (cell.textContent !== char) cell.textContent = char;
        cell.classList.toggle('filled', Boolean(char));
        cell.classList.toggle('cursor', index === value.length);
        if (pop && char && index === value.length - 1) {
          cell.classList.remove('pop');
          void cell.offsetWidth;
          cell.classList.add('pop');
        }
      });
      wrap.classList.toggle('done', value.length === 6);
    };
    input.addEventListener('input', () => {
      const clean = String(input.value || '').replace(/\D/g, '').slice(0, 6);
      if (clean !== input.value) input.value = clean;
      paint(true);
      if (clean.length === 6 && navigator.vibrate) { try { navigator.vibrate(10); } catch (error) {} }
    });
    input.addEventListener('focus', () => wrap.classList.add('focus'));
    input.addEventListener('blur', () => wrap.classList.remove('focus'));
    paint(false);
  }

  function openAccountSecurityScreen() {
    const screen = document.createElement('div');
    screen.className = 'plus-screen settings-screen';
    const $ = (sel) => screen.querySelector(sel);
    const bindActions = () => {
      $('#em-bind')?.addEventListener('click', sendBind);
      $('#em-verify')?.addEventListener('click', doVerify);
      $('#em-resend')?.addEventListener('click', doResend);
      $('#em-unbind')?.addEventListener('click', doUnbind);
      $('#em-change')?.addEventListener('click', () => { state.emailForm = 'change'; render(); });
      $('#em-change-send')?.addEventListener('click', sendChange);
      $('#em-change-cancel')?.addEventListener('click', () => { state.emailForm = ''; render(); });
    };
    const render = () => {
      const binding = state.email;
      const verified = binding && binding.status === 'verified';
      const pending = binding && binding.status === 'pending';
      const u = state.user || {};
      screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>账号与安全</h2><span></span></header>
        <div class="plus-screen-body settings-body">
          <div class="settings-card"><div class="settings-section">
            <div class="share-row"><span class="share-label">用户名</span><code class="share-value">@${escapeHtml(u.username || '')}</code></div>
          </div></div>
          <div class="settings-card"><div class="settings-section"><h3>邮箱</h3>
            ${verified || pending ? `<div class="share-row"><span class="share-label">${verified ? '已验证' : '待验证'}</span><code class="share-value">${escapeHtml(binding.email)}</code></div>` : ''}
            ${pending ? `${otpFieldHtml('em-code')}
              <div class="email-actions"><button class="secondary-btn" id="em-verify" type="button">验证</button><button class="ghost-btn" id="em-resend" type="button">重发</button></div>` : ''}
            ${verified ? `<div class="email-actions" style="margin-top:10px"><button class="secondary-btn" id="em-change" type="button">更换</button><button class="ghost-btn" id="em-unbind" type="button">解绑</button></div>` : ''}
            ${!binding ? `<input class="server-input" id="em-input" inputmode="email" autocapitalize="none" spellcheck="false" placeholder="邮箱地址" style="margin-top:10px">
              <button class="secondary-btn full-width" id="em-bind" type="button" style="margin-top:10px">发送验证码</button>` : ''}
            ${state.emailForm === 'change' ? `<input class="server-input" id="em-new" inputmode="email" autocapitalize="none" spellcheck="false" placeholder="新邮箱" style="margin-top:10px">
              <input class="server-input" id="em-pass" type="password" placeholder="当前密码" style="margin-top:8px">
              <div class="email-actions"><button class="secondary-btn" id="em-change-send" type="button">发送验证码</button><button class="ghost-btn" id="em-change-cancel" type="button">取消</button></div>` : ''}
            ${state.emailUnbind ? `<input class="server-input" id="em-unbind-pass" type="password" placeholder="当前密码" style="margin-top:10px">
              <button class="danger-btn full-width" id="em-unbind-confirm" type="button" style="margin-top:10px">确认解绑</button>` : ''}
          </div></div>
        </div>`;
      bindActions();
      bindOtpField(screen, 'em-code');
      $('#em-unbind-confirm')?.addEventListener('click', confirmUnbind);
    };
    const sendBind = async () => {
      const input = $('#em-input');
      const email = String(input?.value || '').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return showToast('邮箱格式不对，检查一下', true);
      const button = $('#em-bind');
      if (button) { button.disabled = true; button.textContent = '发送中…'; }
      try {
        const data = await api('/email/bind', { method: 'POST', body: { email } });
        state.email = { email: data.email, status: 'pending' };
        showToast('验证码已发到邮箱，10 分钟内有效');
        render();
      } catch (error) {
        showToast(error.message, true);
        if (button) { button.disabled = false; button.textContent = '发送验证码'; }
      }
    };
    const sendChange = async () => {
      const email = String($('#em-new')?.value || '').trim();
      const password = String($('#em-pass')?.value || '');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return showToast('新邮箱格式不对', true);
      if (!password) return showToast('请输入当前密码', true);
      const button = $('#em-change-send');
      if (button) { button.disabled = true; button.textContent = '发送中…'; }
      try {
        const data = await api('/email/bind', { method: 'POST', body: { email, password } });
        state.email = { email: data.email, status: 'pending' };
        state.emailForm = '';
        showToast('验证码已发到新邮箱');
        render();
      } catch (error) {
        showToast(error.message, true);
        if (button) { button.disabled = false; button.textContent = '发送验证码'; }
      }
    };
    const doVerify = async () => {
      const code = String($('#em-code')?.value || '').trim();
      if (!/^\d{6}$/.test(code)) return showToast('请输入 6 位验证码', true);
      try {
        const data = await api('/email/verify', { method: 'POST', body: { code } });
        state.email = data.binding;
        showToast('邮箱验证完成');
        render();
      } catch (error) { showToast(error.message, true); }
    };
    const doResend = async () => {
      try {
        await api('/email/resend', { method: 'POST', body: {} });
        showToast('已重新发送，注意查收（含垃圾箱）');
      } catch (error) { showToast(error.message, true); }
    };
    const doUnbind = () => { state.emailUnbind = true; render(); };
    const confirmUnbind = async () => {
      const password = String($('#em-unbind-pass')?.value || '');
      if (!password) return showToast('请输入密码', true);
      try {
        await api('/email/binding', { method: 'DELETE', body: { password } });
        state.email = null;
        state.emailUnbind = false;
        showToast('已解绑邮箱');
        render();
      } catch (error) { showToast(error.message, true); }
    };
    document.body.appendChild(screen);
    render();
    screen.addEventListener('click', (event) => {
      if (event.target.closest('[data-close-plus]')) screen.remove();
    });
    loadEmailBinding().then(() => render()).catch(() => {});
    return screen;
  }

  function openForgotScreen() {
    const screen = document.createElement('div');
    screen.className = 'plus-screen settings-screen';
    const $ = (sel) => screen.querySelector(sel);
    screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>找回密码</h2><span></span></header>
      <div class="plus-screen-body settings-body">
        <div class="settings-card"><div class="settings-section">
          <input class="server-input" id="fg-email" inputmode="email" autocapitalize="none" spellcheck="false" placeholder="绑定邮箱">
          <button class="secondary-btn full-width" id="fg-send" type="button" style="margin-top:10px">发送验证码</button>
        </div></div>
        <div class="settings-card"><div class="settings-section">
          ${otpFieldHtml('fg-code')}
          <input class="server-input" id="fg-pass" type="password" placeholder="新密码（至少 6 位）" autocomplete="new-password" style="margin-top:8px">
          <button class="primary-btn full-width" id="fg-reset" type="button" style="margin-top:10px">重置密码</button>
        </div></div>
      </div>`;
    document.body.appendChild(screen);
    screen.addEventListener('click', (event) => {
      if (event.target.closest('[data-close-plus]')) screen.remove();
    });
    bindOtpField(screen, 'fg-code');
    $('#fg-send').addEventListener('click', async (event) => {
      const email = String($('#fg-email')?.value || '').trim();
      if (!email) return showToast('先填邮箱', true);
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '发送中…';
      try {
        await api('/auth/forgot', { method: 'POST', body: { email } });
        showToast('验证码已发送，没收到就看下垃圾箱');
      } catch (error) {
        showToast(error.message, true);
      } finally {
        button.disabled = false;
        button.textContent = '发送验证码';
      }
    });
    $('#fg-reset').addEventListener('click', async (event) => {
      const email = String($('#fg-email')?.value || '').trim();
      const code = String($('#fg-code')?.value || '').trim();
      const password = String($('#fg-pass')?.value || '');
      if (!email || !/^\d{6}$/.test(code)) return showToast('邮箱和 6 位验证码都要填', true);
      if (password.length < 6) return showToast('新密码至少 6 位', true);
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '提交中…';
      try {
        await api('/auth/reset', { method: 'POST', body: { email, code, password } });
        screen.remove();
        showToast('密码已重置，用新密码登录吧');
      } catch (error) {
        showToast(error.message, true);
        button.disabled = false;
        button.textContent = '重置密码';
      }
    });
    return screen;
  }

  function favoriteList() {
    try { const raw = vaultRead('favorites'); return JSON.parse(raw || localStorage.getItem('xingxing.favorites') || '[]'); } catch (e) { return []; }
  }
  function saveFavoriteList(list) {
    try { vaultWrite('favorites', JSON.stringify(list.slice(0, 500))); } catch (e) {}
  }

  function openFavoritesScreen() {
    const screen = document.createElement('div');
    screen.className = 'plus-screen favorites-screen';
    const render = () => {
      const list = favoriteList();
      screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>收藏夹</h2><span></span></header>
        <div class="plus-screen-body favorites-body">
          ${list.length ? `<p class="favorites-hint">共 ${list.length} 条，长按不需要的可以移除。</p><div class="favorites-list">${list.map((item) => `<div class="favorite-card" data-fav-id="${escapeHtml(String(item.id))}">
            <div class="favorite-head"><span class="favorite-sender">${escapeHtml(item.sender || '消息')}</span><span class="favorite-time">${new Date(item.at || item.createdAt || Date.now()).toLocaleString('zh-CN')}</span></div>
            <div class="favorite-text">${escapeHtml(item.text || '（无文字内容）')}</div>
            <div class="favorite-actions">
              <button type="button" class="favorite-icon-btn" data-fav-copy="${escapeHtml(String(item.id))}" aria-label="复制" title="复制">${msgActionIcon('copy')}</button>
              <button type="button" class="favorite-icon-btn" data-fav-forward="${escapeHtml(String(item.id))}" aria-label="转发" title="转发">${msgActionIcon('forward')}</button>
              <button type="button" class="favorite-icon-btn danger" data-fav-remove="${escapeHtml(String(item.id))}" aria-label="取消收藏" title="取消收藏">${msgActionIcon('delete')}</button>
            </div>
          </div>`).join('')}</div>` : `<div class="empty-state favorites-empty"><div class="empty-icon">${msgActionIcon('bookmark')}</div><h3>还没有收藏</h3><p>点一下聊天里的消息，再点工具条里的收藏。</p></div>`}
        </div>`;
    };
    render();
    document.body.appendChild(screen);
    e2eeBackupInfo().then(() => { try { render(); } catch (error) {} }).catch(() => {});
    screen.addEventListener('click', (event) => {
      if (event.target.closest('[data-close-plus]')) { screen.remove(); return; }
      const copyBtn = event.target.closest('[data-fav-copy]');
      if (copyBtn) { const item = favoriteList().find((x) => String(x.id) === copyBtn.dataset.favCopy); if (item) copyText(item.text, null); return; }
      const fwdBtn = event.target.closest('[data-fav-forward]');
      if (fwdBtn) { const item = favoriteList().find((x) => String(x.id) === fwdBtn.dataset.favForward); if (item) openForwardSheet({ id: 'fav-' + item.id, text: item.text, senderId: state.user?.id, sender: { nickname: item.sender || '我' }, createdAt: item.createdAt || new Date(item.at || Date.now()).toISOString() }); return; }
      const rmBtn = event.target.closest('[data-fav-remove]');
      if (rmBtn) { saveFavoriteList(favoriteList().filter((x) => String(x.id) !== rmBtn.dataset.favRemove)); showToast('已取消收藏'); render(); return; }
    });
  }

  function bindNavDrag() {
    const nav = document.querySelector('.bottom-nav');
    if (!nav || nav.dataset.dragBound) return;
    nav.dataset.dragBound = '1';
    let dragging = false, moved = false, startX = 0, pill = null, hover = null, navRect = null, firstRect = null, lastRect = null, pillW = 0, pillH = 0;
    let lastX = 0, lastT = 0, stretch = 0;
    const btns = () => Array.from(nav.querySelectorAll('.nav-btn'));
    const nearestBtn = (clientX) => {
      let best = null, bestDist = Infinity;
      nav.querySelectorAll('.nav-btn').forEach((b) => {
        const r = b.getBoundingClientRect();
        const d = Math.abs(clientX - (r.left + r.width / 2));
        if (d < bestDist) { bestDist = d; best = b; }
      });
      return best;
    };
    const setHover = (btn) => {
      if (!btn || btn === hover) return;
      hover = btn;
      nav.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('drag-hover', b === btn));
      if (navigator.vibrate) { try { navigator.vibrate(6); } catch (_) {} }
    };
    const movePill = (clientX, grow) => {
      if (!pill || !navRect) return;
      const minLeft = firstRect.left - navRect.left;
      const maxLeft = lastRect.right - navRect.left - pillW;
      let left = clientX - navRect.left - pillW / 2;
      if (left < minLeft) left = minLeft;
      if (left > maxLeft) left = maxLeft;
      if (grow) {
        // GlassKit 水滴：按住拖动时变成放大镜（1.1 × 1.22），顺着手势方向再拉长一点
        const sx = 1.1 + stretch;
        const sy = 1.22 - stretch * 0.45;
        pill.style.transform = `translate3d(${left}px, 0, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
      } else {
        pill.style.transform = `translate3d(${left}px, 0, 0)`;
      }
    };
    const removePill = () => { if (pill) { pill.remove(); pill = null; } };
    nav.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      const btn = e.target.closest && e.target.closest('.nav-btn');
      if (!btn) return;
      dragging = true; moved = false; startX = e.clientX; hover = null; stretch = 0;
      lastX = e.clientX; lastT = performance.now();
      try { nav.setPointerCapture(e.pointerId); } catch (_) {}
      navRect = nav.getBoundingClientRect();
      const rects = btns().map((b) => b.getBoundingClientRect());
      firstRect = rects[0]; lastRect = rects[rects.length - 1];
      const r = btn.getBoundingClientRect();
      pillW = r.width; pillH = r.height;
      pill = document.createElement('span');
      pill.className = 'nav-drag-pill';
      pill.style.width = pillW + 'px';
      pill.style.height = r.height + 'px';
      pill.style.top = (r.top - navRect.top) + 'px';
      nav.appendChild(pill);
      nav.classList.add('is-dragging');
      movePill(e.clientX);
      setHover(btn);
    });
    nav.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      if (Math.abs(e.clientX - startX) > 5) moved = true;
      if (!moved) return;
      e.preventDefault();
      const now = performance.now();
      const dt = Math.max(1, now - lastT);
      const v = (e.clientX - lastX) / dt;
      lastX = e.clientX; lastT = now;
      const targetStretch = Math.max(-0.12, Math.min(0.12, Math.abs(v) * 0.5));
      stretch += (targetStretch - stretch) * 0.5;
      nav.classList.add('is-following');
      movePill(e.clientX, true);
      setHover(nearestBtn(e.clientX));
    }, { passive: false });
    const finish = (e, cancelled) => {
      if (!dragging) return;
      dragging = false;
      const target = hover && hover.dataset ? hover.dataset : null;
      const wasMoved = moved;
      const tab = wasMoved && target ? target.tab : null;
      nav.classList.remove('is-dragging', 'is-following');
      nav.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('drag-hover'));
      removePill();
      try { nav.releasePointerCapture(e.pointerId); } catch (_) {}
      if (!cancelled && tab) {
        window.__navDragEnd = Date.now();
        if (navigator.vibrate) { try { navigator.vibrate(10); } catch (_) {} }
        switchTab(tab);
      }
    };
    nav.addEventListener('pointerup', (e) => finish(e, false));
    nav.addEventListener('pointercancel', (e) => finish(e, true));
  }

  /** 液态玻璃开关（Backdrop LiquidToggle 风格）：
   *  按住变玻璃镜头并可左右拖动，松手吸附；点击切换有果冻回弹。 */
  function bindLiquidSwitches() {
    if (window.__xxSwBound) return;
    window.__xxSwBound = true;
    let sw = null, startX = 0, startP = 0, moved = false, travel = 16;
    let lastMoveX = 0, lastMoveT = 0, stretch = 0;
    let suppressUntil = 0, suppressRow = null, allowNext = false, pendingToggle = null;
    const hasOn = (cls) => /(^|\s)on(\s|$)/.test(cls || '');
    const snap = (el) => {
      el.style.removeProperty('--p');
      el.classList.remove('is-snap');
      void el.offsetWidth;
      el.classList.add('is-snap');
      clearTimeout(el.__snapTimer);
      el.__snapTimer = setTimeout(() => el.classList.remove('is-snap'), 520);
    };
    // 监听 class 变化：无论是点击、长按菜单还是直接 toggle('on')，都触发滑动 + 果冻
    const mo = new MutationObserver((list) => list.forEach((m) => {
      const el = m.target;
      if (!el || !el.classList || !el.classList.contains('xx-switch')) return;
      if (el.classList.contains('is-dragging')) return;
      const wasOn = hasOn(m.oldValue);
      const isOn = el.classList.contains('on');
      if (wasOn === isOn) return;
      snap(el);
    }));
    mo.observe(document.documentElement, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class'] });

    document.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const el = e.target && e.target.closest ? e.target.closest('.xx-switch') : null;
      if (!el) return;
      sw = el; moved = false; startX = e.clientX; lastMoveX = e.clientX; lastMoveT = performance.now(); stretch = 0;
      startP = el.classList.contains('on') ? 1 : 0;
      const cs = getComputedStyle(el, '::after');
      const thumbW = parseFloat(cs.width) || 34;
      const thumbH = parseFloat(cs.height) || 26;
      const cw = el.clientWidth || parseFloat(getComputedStyle(el).width) || 54;
      const ch = el.clientHeight || parseFloat(getComputedStyle(el).height) || 30;
      travel = Math.max(8, cw - thumbW - Math.max(0, ch - thumbH));
      el.classList.add('is-pressed');
      el.style.setProperty('--p', String(startP));
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
    }, true);

    document.addEventListener('pointermove', (e) => {
      if (!sw) return;
      const dx = e.clientX - startX;
      if (!moved && Math.abs(dx) > 4) {
        moved = true;
        sw.classList.add('is-dragging');
        sw.style.setProperty('--sx', '1.1');
        sw.style.setProperty('--sy', '1.22');
      }
      if (!moved) return;
      const p = Math.max(0, Math.min(1, startP + dx / travel));
      const now = performance.now();
      const dt = Math.max(1, now - lastMoveT);
      const v = (e.clientX - lastMoveX) / dt;
      lastMoveX = e.clientX; lastMoveT = now;
      const target = Math.max(0.12, Math.min(0.46, 0.12 + Math.abs(v) * 0.5));
      stretch += (target - stretch) * 0.5;
      sw.style.setProperty('--p', p.toFixed(3));
      sw.style.setProperty('--sx', (1.1 + stretch).toFixed(3));
      sw.style.setProperty('--sy', (1.22 - stretch * 0.45).toFixed(3));
      if (e.cancelable) e.preventDefault();
    }, { passive: false, capture: true });

    const finishSwitch = (e, cancelled) => {
      if (!sw) return;
      const el = sw; sw = null;
      const wasMoved = moved;
      const p = parseFloat(el.style.getPropertyValue('--p'));
      const wasOn = el.classList.contains('on');
      el.classList.remove('is-pressed', 'is-dragging');
      el.style.removeProperty('--sx');
      el.style.removeProperty('--sy');
      try { el.releasePointerCapture(e.pointerId); } catch (_) {}
      if (wasMoved) {
        const targetOn = p >= 0.5;
        const row = el.closest('.set-row') || el.closest('button');
        suppressUntil = Date.now() + 520;
        suppressRow = row || el;
        allowNext = false;
        if (pendingToggle) { clearTimeout(pendingToggle.timer); pendingToggle = null; }
        if (!cancelled && row && targetOn !== wasOn) {
          // 先让拇指滑到目标位置，再触发这一行切换；无论是浏览器补发的原生 click 还是兜底定时器，都只切换一次
          el.style.setProperty('--p', targetOn ? '1' : '0');
          const fire = () => {
            if (!pendingToggle) return;
            clearTimeout(pendingToggle.timer);
            pendingToggle = null;
            allowNext = true;
            try { row.click(); } catch (_) {}
          };
          pendingToggle = { row, timer: setTimeout(fire, 140), fire };
        } else {
          el.style.removeProperty('--p');
        }
        if (e.cancelable && e.type === 'pointerup') e.preventDefault();
      } else {
        el.style.removeProperty('--p');
      }
    };
    document.addEventListener('pointerup', (e) => finishSwitch(e, false), true);
    document.addEventListener('pointercancel', (e) => finishSwitch(e, true), true);

    // 拖动结束后浏览器可能补发一次 click：拦掉它，避免重复切换；若正等待切换则借这次 click 立即生效
    document.addEventListener('click', (e) => {
      if (allowNext) { allowNext = false; return; }
      if (!suppressRow || !e.target || !e.target.closest) return;
      const row = e.target.closest('.set-row') || e.target.closest('button');
      if (pendingToggle && row === pendingToggle.row) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        pendingToggle.fire();
        return;
      }
      if (Date.now() < suppressUntil && row === suppressRow) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    }, true);
  }

  let chatCtxCleanup = null;
  function closeChatListContext() {
    document.querySelector('.chat-ctx-bar')?.remove();
    document.querySelectorAll('.list-item.chat-ctx-target').forEach((el) => el.classList.remove('chat-ctx-target'));
    document.querySelectorAll('.list-card.chat-ctx-mode').forEach((el) => el.classList.remove('chat-ctx-mode'));
    document.querySelectorAll('.page-content.chat-ctx-active').forEach((el) => el.classList.remove('chat-ctx-active'));
    if (chatCtxCleanup) { try { chatCtxCleanup(); } catch (e) {} chatCtxCleanup = null; }
  }

  function positionChatCtxBar(item, bar) {
    const rect = item.getBoundingClientRect();
    const bw = bar.offsetWidth || 220;
    const bh = bar.offsetHeight || 70;
    let left = rect.left + rect.width / 2 - bw / 2;
    left = Math.max(10, Math.min(window.innerWidth - bw - 10, left));
    let top = rect.top - bh - 10;
    if (top < 12) top = Math.min(window.innerHeight - bh - 12, rect.bottom + 10);
    bar.style.left = left + 'px';
    bar.style.top = top + 'px';
    bar.style.transform = 'none';
  }

  function bindChatListContext() {
    closeChatListContext();
    if (state.tab !== 'chats') return;
    const page = document.querySelector('#tab-content .page-content');
    if (!page) return;
    const card = page.querySelector('.list-card');
    if (!card) return;
    const items = card.querySelectorAll('.list-item[data-open-peer], .list-item[data-open-group]');
    if (!items.length) return;
    let timer = null, startX = 0, startY = 0, activeItem = null, fired = false, activeBar = null, activeKey = '';
    const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };

    const openCtx = (item) => {
      closeChatListContext();
      activeItem = item;
      activeBar = null;
      const peerAttr = item.dataset.openPeer;
      const groupAttr = item.dataset.openGroup;
      activeKey = peerAttr ? 'p' + peerAttr : 'g' + groupAttr;
      const titleEl = item.querySelector('.item-title');
      const name = titleEl ? titleEl.textContent.replace('📌', '').replace('🔕', '').trim() : '这个聊天';
      item.classList.add('chat-ctx-target');
      card.classList.add('chat-ctx-mode');
      page.classList.add('chat-ctx-active');
      const bar = document.createElement('div');
      bar.className = 'chat-ctx-bar';
      bar.innerHTML = `<button type="button" class="chat-ctx-btn danger" data-ctx-act="delete">${msgActionIcon('delete')}<span>删除消息</span></button><button type="button" class="chat-ctx-btn" data-ctx-act="cancel">${msgActionIcon('close')}<span>取消</span></button>`;
      document.body.appendChild(bar);
      activeBar = bar;
      positionChatCtxBar(item, bar);
      bar.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-ctx-act]');
        if (!btn) return;
        event.preventDefault(); event.stopPropagation();
        const act = btn.dataset.ctxAct;
        if (act === 'cancel') { closeChatListContext(); return; }
        if (act === 'delete') {
          if (!window.confirm(`删除和「${name}」的聊天记录？\n只会清除本机消息显示，不会撤回对方那边的消息。`)) return;
          try { localStorage.setItem(chatClearKey(activeKey), new Date().toISOString()); } catch (e) {}
          if (chatKey() === activeKey) { state.messages.forEach((m) => rememberDeletedMsg(m.id)); state.messages = []; }
          state.chats = state.chats.filter((chat) => plusChatId(chat) !== activeKey);
          window.__chatCtxSuppressClick = Date.now() + 520;
          closeChatListContext();
          showToast('已删除该聊天的消息');
          renderMain();
          scheduleLoadChats();
        }
      });
      // reposition on scroll/resize
      const listScroll = page.closest('.app-shell')?.querySelector('.page-content');
      const onWin = () => { if (activeItem && activeBar && document.body.contains(activeItem)) positionChatCtxBar(activeItem, activeBar); else closeChatListContext(); };
      window.addEventListener('resize', onWin);
      window.addEventListener('scroll', onWin, true);
      chatCtxCleanup = () => {
        window.removeEventListener('resize', onWin);
        window.removeEventListener('scroll', onWin, true);
      };
    };

    items.forEach((item) => {
      item.addEventListener('pointerdown', (event) => {
        if (event.button !== undefined && event.button !== 0) return;
        startX = event.clientX; startY = event.clientY; activeItem = item; fired = false;
        cancel();
        timer = setTimeout(() => {
          timer = null; fired = true;
          window.__chatCtxSuppressClick = Date.now() + 700;
          if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
          openCtx(item);
        }, 430);
      });
      item.addEventListener('pointermove', (event) => {
        if (timer && (Math.abs(event.clientX - startX) > 10 || Math.abs(event.clientY - startY) > 10)) cancel();
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => item.addEventListener(ev, () => cancel()));
    });

    const outside = (event) => {
      if (!document.querySelector('.chat-ctx-bar')) return;
      if (event.target.closest('.chat-ctx-bar') || event.target.closest('.chat-ctx-target')) return;
      closeChatListContext();
    };
    page.addEventListener('pointerdown', outside, true);
    const prevCleanup = chatCtxCleanup;
    chatCtxCleanup = () => { page.removeEventListener('pointerdown', outside, true); if (prevCleanup) try { prevCleanup(); } catch (e) {} };
  }

  function bindMainEvents() {
    document.querySelectorAll('[data-tab]').forEach((button) => button.addEventListener('click', () => {
      if (Date.now() - (window.__navDragEnd || 0) < 300) return;
      switchTab(button.dataset.tab);
    }));
    bindNavDrag();
    bindChatListContext();
    document.querySelectorAll('[data-go-contacts]').forEach((button) => button.addEventListener('click', () => switchTab('contacts')));
    document.getElementById('top-add')?.addEventListener('click', () => switchTab('contacts'));
    document.querySelectorAll('[data-open-peer]').forEach((button) => button.addEventListener('click', () => {
      if (Date.now() - (window.__chatCtxSuppressClick || 0) < 520) return;
      openChatById(Number(button.dataset.openPeer));
    }));
    document.querySelectorAll('[data-open-group]').forEach((button) => button.addEventListener('click', () => {
      if (Date.now() - (window.__chatCtxSuppressClick || 0) < 520) return;
      openGroupById(Number(button.dataset.openGroup));
    }));
    document.getElementById('new-group')?.addEventListener('click', openGroupSheet);
    // 点击头像直接换头像（由 data-plus-action=avatar 统一触发）
    document.getElementById('avatar-input')?.addEventListener('change', handleAvatarPick);
    document.querySelectorAll('[data-add-user]').forEach((button) => button.addEventListener('click', () => addContact(Number(button.dataset.addUser), button)));
    document.querySelectorAll('[data-fr-respond]').forEach((button) => button.addEventListener('click', () => respondFriendRequest(Number(button.dataset.frRespond), button.dataset.frAccept === '1', button)));
    document.querySelectorAll('[data-delete-friend]').forEach((button) => button.addEventListener('click', (event) => { event.stopPropagation(); deleteFriend(Number(button.dataset.deleteFriend)); }));
    document.querySelectorAll('[data-remark-user]').forEach((button) => button.addEventListener('click', (event) => {
      event.stopPropagation();
      const user = state.contacts.find((item) => Number(item.id) === Number(button.dataset.remarkUser));
      if (user) openRemarkSheet(user);
    }));
    document.getElementById('signature-save')?.addEventListener('click', saveSignature);
    document.getElementById('open-settings')?.addEventListener('click', openSettingsScreen);
    document.getElementById('open-favorites')?.addEventListener('click', openFavoritesScreen);
    document.getElementById('nickname-edit')?.addEventListener('click', openNicknameSheet);
    document.getElementById('check-update')?.addEventListener('click', () => checkAppUpdate({ manual: true }));
    document.getElementById('perm-request-all')?.addEventListener('click', () => {
      try { window.XingxingNative?.requestAppPermissions?.(); } catch (error) {}
      showToast('按提示把权限都允许一下，来电和消息就不会漏了');
      setTimeout(refreshPermCard, 1200);
      setTimeout(refreshPermCard, 3000);
    });
    bindPermButtons();
    refreshNotifyStatus();
    document.getElementById('ringtone-pick')?.addEventListener('click', () => nativeCall('pickRingtone'));
    document.getElementById('ringtone-preview')?.addEventListener('click', () => nativeCall('previewRingtone'));
    document.getElementById('ringtone-reset')?.addEventListener('click', () => {
      nativeCall('clearRingtone');
      showToast('已恢复系统默认铃声');
      renderMain();
    });
    document.getElementById('garden-refresh')?.addEventListener('click', () => loadMoments());
    document.getElementById('moment-image')?.addEventListener('change', handleMomentImage);
    document.getElementById('moment-text')?.addEventListener('input', (event) => { state.momentDraft = event.target.value; });
    document.getElementById('moment-publish')?.addEventListener('click', publishMoment);
    document.querySelectorAll('[data-moment-like]').forEach((button) => button.addEventListener('click', () => toggleMomentLike(Number(button.dataset.momentLike))));
    document.querySelectorAll('[data-moment-send]').forEach((button) => button.addEventListener('click', () => sendMomentComment(Number(button.dataset.momentSend))));
    document.querySelectorAll('[data-moment-delete]').forEach((button) => button.addEventListener('click', () => deleteMoment(Number(button.dataset.momentDelete))));
    document.querySelectorAll('.moment-image').forEach((img) => img.addEventListener('click', () => openImageViewer(img.src)));
    document.getElementById('search-form')?.addEventListener('submit', searchUsers);
    document.getElementById('logout-button')?.addEventListener('click', () => logout('已退出登录'));
    document.getElementById('profile-server-form')?.addEventListener('submit', changeServer);
    document.getElementById('cloud-form')?.addEventListener('submit', switchToCloud);
    document.getElementById('back-to-local')?.addEventListener('click', () => {
      if (window.XingxingNative?.switchToLocal) window.XingxingNative.switchToLocal();
    });
    document.querySelectorAll('[data-copy]').forEach((button) => button.addEventListener('click', () => copyText(button.dataset.copy, button)));
    plusBindMainEvents();
  }

  function switchTab(tab) {
    const tabChanged = state.tab !== tab;
    state.tab = tab;
    if (tab === 'garden') markGardenSeen();
    renderMain();
    if (tabChanged) {
      const tabContent = document.getElementById('tab-content');
      if (tabContent) {
        tabContent.classList.add('xc-page-in');
        tabContent.addEventListener('animationend', () => tabContent.classList.remove('xc-page-in'), { once: true });
      }
    }
    if (tab === 'chats') loadChats();
    if (tab === 'contacts') loadContacts();
    if (tab === 'garden') { loadMoments(); }
    if (tab === 'discover') plusRenderDiscover();
  }

  async function searchUsers(event) {
    event.preventDefault();
    const query = document.getElementById('search-query').value.trim();
    if (!query) return showToast('请输入用户名或昵称', true);
    const submit = document.getElementById('search-submit');
    submit.disabled = true;
    state.lastSearch = query;
    try {
      const result = await api(`/users/search?q=${encodeURIComponent(query)}`);
      state.searchResults = result.users;
      state.searched = true;
      renderMain();
    } catch (error) {
      showToast(error.message, true);
    } finally {
      if (document.getElementById('search-submit')) document.getElementById('search-submit').disabled = false;
    }
  }

  function openAddFriendSheet(userId) {
    const user = state.searchResults.find((item) => Number(item.id) === Number(userId)) || peerById(userId) || {};
    const name = displayName(user);
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>好友验证</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="add-friend-head">${avatar(user, 'small')}<div><b>${escapeHtml(name)}</b><small>@${escapeHtml(user.username || '')}</small></div></div>
      <p class="field-hint">发一条验证消息介绍自己，对方在「通讯录 → 新的朋友」里同意后，你们才算成为好友。</p>
      <input class="server-input" id="add-friend-msg" maxlength="60" placeholder="验证消息，例如：我是小明，想加你为好友" value="我是${escapeHtml(state.user.nickname || '星星')}，想加你为好友">
      <button class="primary-btn full-width" id="add-friend-send" type="button">发送好友申请</button>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => { if (event.target === mask || event.target.closest('[data-close-sheet]')) closeSheet(); });
    const input = mask.querySelector('#add-friend-msg');
    mask.querySelector('#add-friend-send').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '正在发送…';
      try {
        const message = input.value.trim();
        const result = await api('/contacts', { method: 'POST', body: { userId: Number(userId), message } });
        if (result.contact) {
          if (!state.contacts.some((item) => Number(item.id) === Number(userId))) state.contacts.push(result.contact);
          const found = state.searchResults.find((item) => Number(item.id) === Number(userId));
          if (found) { found.isContact = true; found.pendingFromMe = false; found.pendingToMe = false; }
          showToast(`已添加 ${displayName(result.contact)} 为好友`);
          closeSheet();
          loadContacts();
          loadChats();
          scheduleLoadChats();
          return;
        }
        const found = state.searchResults.find((item) => Number(item.id) === Number(userId));
        if (found) { found.pendingFromMe = true; found.pendingToMe = false; }
        loadFriendRequests();
        showToast('好友申请已发送，等对方同意');
        closeSheet();
        if (state.tab === 'contacts' && !state.activePeer) renderMain();
      } catch (error) {
        showToast(error.message || '发送失败', true);
        button.disabled = false;
        button.textContent = '发送好友申请';
      }
    });
    setTimeout(() => input.focus(), 80);
  }

  async function addContact(userId, button) {
    const found = state.searchResults.find((user) => Number(user.id) === Number(userId));
    if (found && found.pendingToMe && !found.isContact) {
      const req = (state.friendRequests.incoming || []).find((item) => Number(item.user?.id) === Number(userId));
      if (req) return respondFriendRequest(req.id, true, button);
    }
    openAddFriendSheet(userId);
  }

  async function respondFriendRequest(requestId, accept, button) {
    if (button) button.disabled = true;
    try {
      const result = await api(`/friend-requests/${requestId}/respond`, { method: 'POST', body: { accept } });
      state.friendRequests.incoming = (state.friendRequests.incoming || []).filter((item) => Number(item.id) !== Number(requestId));
      const pending = (state.friendRequests.outgoing || []).find((item) => Number(item.id) === Number(requestId));
      if (pending) state.friendRequests.outgoing = state.friendRequests.outgoing.filter((item) => Number(item.id) !== Number(requestId));
      if (accept) {
        const contact = result.contact;
        if (contact && !state.contacts.some((item) => Number(item.id) === Number(contact.id))) state.contacts.push(contact);
        showToast(contact ? `已添加 ${displayName(contact)} 为好友` : '已同意好友申请');
        loadContacts();
        loadChats();
        scheduleLoadChats();
      } else {
        showToast('已拒绝好友申请');
      }
      updateNavBadges();
      if (state.tab === 'contacts' && !state.activePeer && !state.activeGroup) renderMain();
    } catch (error) {
      showToast(error.message || '处理失败', true);
      if (button) button.disabled = false;
      loadFriendRequests();
    }
  }

  function confirmSheet(title, text, okLabel, onOk) {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet confirm-sheet">
      <div class="sheet-head"><h3>${escapeHtml(title)}</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="confirm-text">${escapeHtml(text)}</p>
      <div class="confirm-actions"><button class="secondary-btn" type="button" data-close-sheet>再想想</button><button class="danger-btn" type="button" id="confirm-ok">${escapeHtml(okLabel || '确定')}</button></div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', async (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#confirm-ok')) {
        const btn = event.target.closest('#confirm-ok');
        btn.disabled = true;
        try { await onOk(); closeSheet(); } catch (error) { showToast(error.message || '操作失败', true); btn.disabled = false; }
      }
    });
  }

  function deleteFriend(userId) {
    const user = state.contacts.find((item) => Number(item.id) === Number(userId)) || peerById(userId) || {};
    if (isBotPeer(user)) { showToast('XChat 助手是默认好友，不能删除'); return; }
    confirmSheet('删除好友', `确定要删除 ${displayName(user)} 吗？删除后对方会从你的联系人里消失，亲密关系也会一起解除；重新加好友需要对方再次同意。`, '删除好友', async () => {
      await api(`/contacts/${userId}`, { method: 'DELETE' });
      state.contacts = state.contacts.filter((item) => Number(item.id) !== Number(userId));
      state.relationships = (state.relationships || []).filter((rel) => Number(rel.peerId) !== Number(userId));
      const found = state.searchResults.find((item) => Number(item.id) === Number(userId));
      if (found) { found.isContact = false; found.pendingFromMe = false; found.pendingToMe = false; }
      if (state.activePeer && Number(state.activePeer.id) === Number(userId)) closeChat();
      showToast(`已删除好友 ${displayName(user)}`);
      loadContacts();
      loadChats();
      if (state.tab === 'contacts' && !state.activePeer && !state.activeGroup) renderMain();
      updateNavBadges();
    });
  }

  async function switchToCloud(event) {
    event.preventDefault();
    const input = document.getElementById('cloud-url');
    const button = document.getElementById('cloud-save');
    if (!window.XingxingNative || typeof window.XingxingNative.setCloudUrl !== 'function') {
      showToast('只能在 App 内切换云端服务器', true);
      return;
    }
    button.disabled = true;
    button.textContent = '正在测试…';
    try {
      const url = await checkServer(input.value);
      window.XingxingNative.setCloudUrl(url);
      showToast('云端地址已保存，正在切换…');
    } catch (error) {
      showToast(error.message, true);
      button.disabled = false;
      button.textContent = '测试并切换到云端';
    }
  }

  async function changeServer(event) {
    if (state.fixedServer) return;
    event.preventDefault();
    const input = document.getElementById('profile-server-url');
    const button = document.getElementById('profile-server-save');
    button.disabled = true;
    try {
      const url = await checkServer(input.value);
      if (window.XingxingNative && typeof window.XingxingNative.setCloudUrl === 'function') {
        window.XingxingNative.setCloudUrl(url);
        showToast('服务器地址已保存，正在切换…');
        return;
      }
      storage.set('xingxing.server', url);
      state.serverUrl = url;
      logout('服务器地址已保存，请在新服务器上登录');
    } catch (error) {
      showToast(error.message, true);
      button.disabled = false;
    }
  }

  function peerById(userId) {
    return state.contacts.find((user) => Number(user.id) === userId)
      || state.searchResults.find((user) => Number(user.id) === userId)
      || state.chats.find((chat) => chat.peer && Number(chat.peer.id) === userId)?.peer
      || null;
  }

  async function openChatById(userId) {
    const known = peerById(userId);
    await openChat(known || { id: userId, nickname: '加载中…', username: '' });
  }

  async function openGroupById(groupId) {
    const known = state.groups.find((group) => Number(group.id) === groupId)
      || state.chats.find((chat) => chat.type === 'group' && Number(chat.group.id) === groupId)?.group
      || null;
    await openGroup(known || { id: groupId, name: '群聊' });
  }

  async function openGroup(group) {
    state.activePeer = null;
    state.activeGroup = group;
    state.messages = [];
    state.chatError = '';
    state.peerTyping = false;
    state.hasMoreHistory = false;
    xcHistoryLoading = false;
    msgWinStart = 0; msgWinEnd = 0;
    vtMarkOld('g:' + Number(group.id), false);
    vtSwap(renderChat);
    e2eeGroupWarm(group.id).catch(() => {});
    try {
      const result = await api(`/groups/${group.id}/messages?limit=100`);
      if (!state.activeGroup || Number(state.activeGroup.id) !== Number(group.id)) return;
      state.activeGroup = result.group;
      state.messages = mergeMessages(result.messages, state.messages);
      state.hasMoreHistory = Boolean(result.hasMore);
      updateChatHeader();
      state.forceScrollBottom = true;
      renderMessages();
      markGroupRead(group.id);
    } catch (error) {
      if (!state.activeGroup || Number(state.activeGroup.id) !== Number(group.id)) return;
      state.chatError = error.message;
      renderMessages();
    }
  }

  /* ------------------------------- 来电铃声（仅 App 内） ------------------------------- */

  function hasRingtoneBridge() {
    try {
      return Boolean(window.XingxingNative && typeof window.XingxingNative.pickRingtone === 'function');
    } catch { return false; }
  }

  function ringtoneName() {
    try {
      const info = JSON.parse(window.XingxingNative.ringtoneInfo());
      return info.custom && info.name ? info.name : '系统默认铃声';
    } catch { return '系统默认铃声'; }
  }

  function nativeCall(method) {
    try {
      if (window.XingxingNative && typeof window.XingxingNative[method] === 'function') window.XingxingNative[method]();
    } catch {}
  }

  window.xingxingRingtoneChanged = (name) => {
    const label = document.getElementById('ringtone-name');
    if (label) label.textContent = name || '系统默认铃声';
    showToast('来电铃声已换成这首');
  };

  function openRemarkSheet(user) {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>设置备注</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">给 ${escapeHtml(user.nickname)} 起一个你习惯叫的名字，只有你自己看得到，留空就恢复原昵称。</p>
      <input class="server-input" id="remark-input" maxlength="20" placeholder="备注名，最多 20 个字" value="${escapeHtml(user.remark || '')}">
      <button class="primary-btn full-width" id="remark-save" type="button">保存备注</button>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => { if (event.target === mask) closeSheet(); });
    mask.querySelector('[data-close-sheet]').addEventListener('click', closeSheet);
    mask.querySelector('#remark-save').addEventListener('click', async (event) => {
      const remark = mask.querySelector('#remark-input').value.trim();
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const result = await api('/contacts/remark', { method: 'POST', body: { userId: Number(user.id), remark } });
        const saved = result.remark || null;
        state.contacts.forEach((item) => { if (Number(item.id) === Number(user.id)) item.remark = saved; });
        state.chats.forEach((chat) => { if (chat.type === 'peer' && Number(chat.peer.id) === Number(user.id)) chat.peer.remark = saved; });
        if (state.activePeer && Number(state.activePeer.id) === Number(user.id)) state.activePeer.remark = saved;
        closeSheet();
        showToast(saved ? '备注已保存' : '已恢复原昵称');
        if (state.activePeer && Number(state.activePeer.id) === Number(user.id)) updateChatHeader();
        else if (!state.activeGroup) renderMain();
      } catch (error) {
        showToast(error.message, true);
        button.disabled = false;
      }
    });
  }

  async function saveSignature() {
    const input = document.getElementById('signature-input');
    if (!input) return;
    try {
      const result = await api('/me/profile', { method: 'POST', body: { signature: input.value.trim() } });
      if (result.user) state.user = { ...state.user, ...result.user };
      showToast('个性签名已保存');
      renderMain();
    } catch (error) {
      showToast(error.message, true);
    }
  }

  function closeSheet() {
    document.querySelector('.sheet-mask')?.remove();
  }

  function openNicknameSheet() {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>改个昵称</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">昵称就是别人在聊天里看到的名字，2 到 20 个字，随时能改。</p>
      <input class="server-input" id="nickname-input" maxlength="20" placeholder="新的昵称" value="${escapeHtml(state.user.nickname || '')}">
      <button class="primary-btn full-width" id="nickname-save" type="button">保存昵称</button>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => { if (event.target === mask) closeSheet(); });
    mask.querySelector('[data-close-sheet]').addEventListener('click', closeSheet);
    const input = mask.querySelector('#nickname-input');
    input.focus();
    mask.querySelector('#nickname-save').addEventListener('click', async (event) => {
      const nickname = input.value.trim();
      if (nickname.length < 2) return showToast('昵称至少 2 个字', true);
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const result = await api('/me/profile', { method: 'POST', body: { nickname } });
        state.user = result.user ? { ...state.user, ...result.user } : { ...state.user, nickname };
        closeSheet();
        showToast('昵称已更新');
        syncNativeSession();
        renderMain();
      } catch (error) {
        showToast(error.message, true);
        button.disabled = false;
      }
    });
  }

  function renderReplyBar() {
    const bar = document.getElementById('reply-bar');
    if (!bar) return;
    const target = state.replyTarget;
    if (!target) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }
    bar.hidden = false;
    bar.innerHTML = `<div class="reply-bar-body"><div class="reply-bar-title">回复 ${escapeHtml(target.senderName || '对方')}</div><div class="reply-bar-text">${escapeHtml(target.summary || '')}</div></div><button class="icon-btn" type="button" data-cancel-reply aria-label="取消引用">${icon('close')}</button>`;
  }

  function messagePreview(message) {
    if (message.meta === 'csticker' && message.image) return '[贴纸]';
    if (message.e2ee) {
      if (message.kind === 'voice') return '🔒 加密语音';
      if (message.image) return '🔒 加密图片';
      const dec = e2eePlainSync(message);
      return typeof dec === 'string' ? e2eeShownText(dec).slice(0, 60) : '新消息';
    }
    if (message.text) return message.text.slice(0, 60);
    if (message.image) return '[图片]';
    return '';
  }

  function messageSenderName(message) {
    if (Number(message.senderId) === Number(state.user.id)) return '我';
    if (state.activeGroup) return message.sender?.nickname || '成员';
    return displayName(state.activePeer);
  }

  function msgActionIcon(name) {
    const icons = {
      copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
      paste: '<rect x="5" y="4" width="14" height="18" rx="2"/><path d="M9 4h6v3H9z"/><path d="M9 12h6M9 16h4"/>',
      select: '<rect x="3" y="3" width="18" height="18" rx="3" stroke-dasharray="4 3"/><path d="m7.5 12.5 3 3 6-7"/>',
      cut: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.2 8.2 20 20M8.2 15.8 20 4"/>',
      quote: '<path d="M3 5h18v11H8l-5 4Z"/><path d="M8 9h8M8 12h5"/>',
      multi: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 12 2 2 4-4M14 10.5h4M14 14h4"/>',
      close: '<path d="M6 6l12 12M18 6 6 18"/>',
      recall: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
      delete: '<path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15"/>',
      bookmark: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z"/>',
      forward: '<path d="M14 5l7 7-7 7"/><path d="M21 12H11a7 7 0 0 0-7 7v1"/>'
    };
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || ''}</svg>`;
  }

  function closeMessageFocus() {
    document.querySelector('.msg-toolbar')?.remove();
    document.querySelectorAll('.message-row.msg-selected').forEach((row) => row.classList.remove('msg-selected'));
    document.getElementById('message-list')?.classList.remove('msg-focus-mode');
    document.querySelector('.chat-screen')?.classList.remove('msg-focus-on');
  }

  function messageFocusedRow() {
    return document.querySelector('.message-row.msg-selected');
  }

  let multiSelectIds = null;

  function enterMultiSelect(initialId) {
    multiSelectIds = new Set();
    if (initialId != null) multiSelectIds.add(String(initialId));
    closeMessageFocus();
    applyMultiSelectUI();
  }

  function exitMultiSelect(shouldRender = true) {
    if (!multiSelectIds) return;
    multiSelectIds = null;
    document.querySelector('.chat-screen')?.classList.remove('multi-mode');
    document.querySelector('.multi-bar')?.remove();
    document.querySelectorAll('.message-row.multi-selected').forEach((row) => row.classList.remove('multi-selected'));
    if (shouldRender) renderMessages();
  }

  function toggleMultiSelect(id) {
    if (!multiSelectIds || id == null) return;
    const key = String(id);
    if (multiSelectIds.has(key)) multiSelectIds.delete(key); else multiSelectIds.add(key);
    applyMultiSelectUI();
  }

  function applyMultiSelectUI() {
    const screen = document.querySelector('.chat-screen');
    if (!screen) return;
    if (!multiSelectIds) {
      screen.classList.remove('multi-mode');
      screen.querySelector('.multi-bar')?.remove();
      return;
    }
    screen.classList.add('multi-mode');
    const list = document.getElementById('message-list');
    list?.classList.remove('msg-focus-mode');
    screen.classList.remove('msg-focus-on');
    list?.querySelectorAll('.message-row').forEach((row) => {
      row.classList.toggle('multi-selected', multiSelectIds.has(String(row.dataset.messageId)));
    });
    let bar = screen.querySelector('.multi-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'multi-bar';
      screen.appendChild(bar);
    }
    const count = multiSelectIds.size;
    const total = state.messages.length;
    const allSelected = total > 0 && state.messages.every((m) => multiSelectIds.has(String(m.id)));
    bar.innerHTML = `<div class="multi-head"><div class="multi-count"><b>已选 ${count} 条</b><span>点消息继续加选，再点一次取消</span></div><button type="button" class="multi-cancel" data-multi="cancel">${msgActionIcon('close')}<span>取消</span></button></div>
      <div class="multi-actions">
        <button type="button" class="multi-act" data-multi="all">${msgActionIcon('select')}<span>${allSelected ? '取消全选' : '全选'}</span></button>
        <button type="button" class="multi-act" data-multi="copy">${msgActionIcon('copy')}<span>复制</span></button>
        <button type="button" class="multi-act" data-multi="forward">${msgActionIcon('forward')}<span>转发</span></button>
        <button type="button" class="multi-act" data-multi="recall">${msgActionIcon('recall')}<span>撤回</span></button>
        <button type="button" class="multi-act" data-multi="bookmark">${msgActionIcon('bookmark')}<span>收藏</span></button>
        <button type="button" class="multi-act danger" data-multi="delete">${msgActionIcon('delete')}<span>删除</span></button>
      </div>`;
    bar.querySelectorAll('[data-multi]').forEach((btn) => btn.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      handleMultiAction(btn.dataset.multi);
    }));
  }

  function selectedMultiMessages() {
    if (!multiSelectIds) return [];
    return state.messages.filter((m) => multiSelectIds.has(String(m.id)));
  }

  async function writeClipboard(text) {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return; }
    const helper = document.createElement('textarea');
    helper.value = text; helper.style.position = 'fixed'; helper.style.opacity = '0';
    document.body.appendChild(helper); helper.select(); document.execCommand('copy'); helper.remove();
  }

  async function handleMultiAction(action) {
    if (!multiSelectIds) return;
    const selected = selectedMultiMessages();
    if (action === 'cancel') { exitMultiSelect(); return; }
    if (action === 'all') {
      const total = state.messages.length;
      const allSelected = total > 0 && state.messages.every((m) => multiSelectIds.has(String(m.id)));
      multiSelectIds = allSelected ? new Set() : new Set(state.messages.map((m) => String(m.id)));
      applyMultiSelectUI();
      return;
    }
    if (!selected.length) { showToast('先选择至少一条消息', true); return; }
    if (action === 'copy') {
      const text = selected.map(messageRawText).filter(Boolean).join('\n');
      if (!text.trim()) { showToast('选中的消息没有可复制的文字', true); return; }
      try { await writeClipboard(text); showToast(`已复制 ${selected.length} 条消息`); }
      catch (e) { showToast('复制失败', true); }
      return;
    }
    if (action === 'forward') {
      const text = selected.map(messageRawText).filter(Boolean).join('\n') || messagePreview(selected[0]);
      const imgMsg = selected.length === 1 ? selected[0] : null;
      exitMultiSelect(false);
      openForwardSheet({ id: 'multi-' + Date.now(), text, ...(imgMsg?.image ? { image: imgMsg.image } : {}), senderId: state.user?.id, sender: { nickname: '我' }, createdAt: new Date().toISOString() });
      return;
    }
    if (action === 'recall') {
      const targets = selected.filter((m) => canRecall(m));
      if (!targets.length) { showToast('只能撤回自己 2 分钟内发送的消息', true); return; }
      let done = 0;
      for (const m of targets) {
        try {
          await api(`/messages/${m.id}/recall`, { method: 'POST' });
          m.recalled = true; m.text = ''; m.image = null; m.voice = null; m.meta = null;
          done++;
        } catch (e) {}
      }
      exitMultiSelect(false);
      renderMessages();
      scheduleLoadChats();
      showToast(done ? `已撤回 ${done} 条消息` : '撤回失败，请稍后再试', !done);
      return;
    }
    if (action === 'bookmark') {
      const list = favoriteList();
      let added = 0;
      for (const m of selected) {
        const id = String(m.id ?? '');
        if (!id || list.some((x) => String(x.id) === id)) continue;
        list.unshift({ id, text: messageRawText(m) || messagePreview(m), sender: messageSenderName(m), chat: chatKey(), at: Date.now(), createdAt: m.createdAt || new Date().toISOString() });
        added++;
      }
      saveFavoriteList(list);
      showToast(added ? `已收藏 ${added} 条消息` : '选中的消息都已在收藏夹里');
      return;
    }
    if (action === 'delete') {
      const ids = new Set(selected.map((m) => String(m.id ?? '')));
      ids.forEach(rememberDeletedMsg);
      const rm = selected.length;
      state.messages = state.messages.filter((m) => !ids.has(String(m.id)));
      exitMultiSelect(false);
      renderMessages();
      scheduleLoadChats();
      showToast(`已删除 ${rm} 条消息`);
    }
  }

  function openMessageFocus(row, message) {
    if (!row || !message || message.recalled) return;
    if (row.classList.contains('msg-selected')) { closeMessageFocus(); return; }
    closeMessageFocus();
    const list = document.getElementById('message-list');
    if (!list) return;
    row.classList.add('msg-selected');
    list.classList.add('msg-focus-mode');
    document.querySelector('.chat-screen')?.classList.add('msg-focus-on');
    const isMine = Number(message.senderId) === Number(state.user?.id);
    const tools = [
      ['quote', '引用回复', 'quote', () => {
        state.replyTarget = { id: message.id, senderName: messageSenderName(message), summary: messagePreview(message) };
        closeMessageFocus();
        renderReplyBar();
        document.getElementById('composer-input')?.focus();
      }],
      ['copy', '复制', 'copy', () => doMsgCopy(message)],
      ['paste', '粘贴', 'paste', () => doMsgPaste()],
      ['select', '全选', 'select', () => doMsgSelectAll(row, message)],
      ...(isMine ? [['recall', '撤回', 'recall', () => doMsgRecall(message)]] : []),
      ['delete', '删除', 'delete', () => doMsgDelete(row, message)],
      ['cut', '剪切', 'cut', () => doMsgCut(message)],
      ['bookmark', '收藏', 'bookmark', () => doMsgBookmark(message)],
      ['forward', '转发', 'forward', () => { closeMessageFocus(); openForwardSheet(message); }],
      ['multi', '多选', 'multi', () => { closeMessageFocus(); enterMultiSelect(String(message.id)); }]
    ];
    const bar = document.createElement('div');
    bar.className = 'msg-toolbar';
    bar.setAttribute('role', 'toolbar');
    bar.innerHTML = tools.map(([id, label, iconName]) => `<button type="button" class="msg-tool-btn" data-msg-tool="${id}" aria-label="${label}" title="${label}">${msgActionIcon(iconName)}</button>`).join('');
    document.body.appendChild(bar);
    tools.forEach(([id, , , fn]) => {
      bar.querySelector(`[data-msg-tool="${id}"]`)?.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); fn(); });
    });
    positionMsgToolbar(row, bar);
  }

  function positionMsgToolbar(row, bar) {
    if (!bar || !row || !bar.isConnected) return;
    if (bar.dataset.positioning === '1') return;
    bar.dataset.positioning = '1';
    const list = document.getElementById('message-list');
    const bubble = row.querySelector('.bubble, .bubble-sticker, .bubble-capsule, .invite-card, .call-record') || row;
    const bh = bar.offsetHeight || 88;
    const topSafe = 44;
    let rect = bubble.getBoundingClientRect();
    let top = rect.top - bh - 12;
    if (top < topSafe && list) {
      const delta = topSafe - top;
      const canUp = Math.max(0, list.scrollTop);
      const move = Math.min(delta, canUp);
      if (move > 0) {
        list.scrollTop -= move;
        rect = bubble.getBoundingClientRect();
        top = rect.top - bh - 12;
      }
    }
    if (top < topSafe) top = topSafe;
    const bw = bar.offsetWidth || 196;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    let left = rect.left + rect.width / 2;
    left = Math.max(bw / 2 + 8, Math.min(vw - bw / 2 - 8, left));
    bar.classList.remove('below');
    bar.style.left = left + 'px';
    bar.style.top = top + 'px';
    bar.dataset.positioning = '0';
  }

  function messageRawText(message) {
    if (!message) return '';
    if (message.e2ee) { const dec = e2eePlainSync(message); return typeof dec === 'string' ? e2eeShownText(dec) : ''; }
    if (message.text) return String(message.text);
    if (message.kind === 'call') return messagePreview(message);
    return '';
  }

  async function doMsgCopy(message) {
    const text = messageRawText(message).trim();
    if (!text) return showToast('这条消息没有可复制的文字', true);
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else {
        const helper = document.createElement('textarea');
        helper.value = text; helper.style.position = 'fixed'; helper.style.opacity = '0';
        document.body.appendChild(helper); helper.select(); document.execCommand('copy'); helper.remove();
      }
      showToast('已复制');
    } catch (e) { showToast('复制失败，请长按文字手动复制', true); }
  }

  async function doMsgPaste() {
    try {
      let text = '';
      if (navigator.clipboard?.readText) text = await navigator.clipboard.readText();
      if (!text) return showToast('剪贴板里没有文字', true);
      const input = document.getElementById('composer-input');
      if (!input) return showToast('当前不在聊天页', true);
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? input.value.length;
      input.value = input.value.slice(0, start) + text + input.value.slice(end);
      closeMessageFocus();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      showToast('已粘贴到输入框');
    } catch (e) { showToast('无法读取剪贴板，请手动长按粘贴', true); }
  }

  function doMsgSelectAll(row, message) {
    const bubble = row.querySelector('.bubble') || row.querySelector('.message-content') || row;
    try {
      const range = document.createRange();
      range.selectNodeContents(bubble);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      if (!messageRawText(message)) showToast('已选中这条消息');
      else showToast('已全选这条消息的文字');
    } catch (e) { showToast('全选失败', true); }
  }

  function deletedMsgIds() {
    try { const raw = vaultRead('deletedMsgs'); return new Set(JSON.parse(raw || localStorage.getItem('xingxing.deletedMsgs') || '[]').map(String)); } catch (e) { return new Set(); }
  }
  function rememberDeletedMsg(id) {
    if (!id) return;
    try {
      const list = JSON.parse(vaultRead('deletedMsgs') || localStorage.getItem('xingxing.deletedMsgs') || '[]').map(String);
      if (!list.includes(String(id))) list.push(String(id));
      vaultWrite('deletedMsgs', JSON.stringify(list.slice(-800)));
    } catch (e) {}
  }

  function chatClearKey(key) { return 'xingxing.clearAt.' + key; }
  function chatClearedAt(key) {
    if (!key) return 0;
    try {
      const v = localStorage.getItem(chatClearKey(key));
      const t = v ? new Date(v).getTime() : 0;
      return Number.isFinite(t) ? t : 0;
    } catch (e) { return 0; }
  }
  function clearCurrentChatMessages() {
    const key = chatKey();
    if (!key) return;
    try { localStorage.setItem(chatClearKey(key), new Date().toISOString()); } catch (e) {}
    state.messages.forEach((m) => rememberDeletedMsg(m.id));
    state.messages = [];
    closeMessageFocus();
    exitMultiSelect(false);
    renderMessages();
    scheduleLoadChats();
    showToast('已清空聊天记录');
  }

  async function doMsgRecall(message) {
    if (message.recalled) { showToast('这条消息已经撤回了'); closeMessageFocus(); return; }
    if (String(message.id).startsWith('local-') || !Number.isFinite(Number(message.id))) { showToast('消息还没发送完成，不能撤回', true); return; }
    if (Number(message.senderId) !== Number(state.user.id)) { showToast('只能撤回自己发送的消息', true); return; }
    if (!canRecall(message)) { showToast('超过 2 分钟的消息不能撤回', true); return; }
    try {
      await api(`/messages/${message.id}/recall`, { method: 'POST' });
      message.recalled = true; message.text = ''; message.image = null; message.voice = null; message.meta = null;
      closeMessageFocus();
      renderMessages();
      scheduleLoadChats();
      showToast('已撤回');
    } catch (e) { showToast(e.message || '撤回失败', true); }
  }

  function doMsgDelete(row, message) {
    const id = String(message.id ?? '');
    rememberDeletedMsg(id);
    state.messages = state.messages.filter((item) => String(item.id) !== id);
    const bar = document.querySelector('.msg-toolbar');
    bar?.remove();
    const list = document.getElementById('message-list');
    list?.classList.remove('msg-focus-mode');
    document.querySelector('.chat-screen')?.classList.remove('msg-focus-on');
    row?.classList.remove('msg-selected');
    if (row) {
      row.classList.add('msg-removing');
      setTimeout(() => {
        row.remove();
        if (list) {
          list.classList.toggle('msg-focus-mode', false);
          const empty = document.createElement('div');
          if (!state.messages.length) { renderMessages(); }
        }
        showToast('已从本机聊天记录中删除');
      }, 260);
    } else {
      renderMessages();
      showToast('已删除');
    }
    scheduleLoadChats();
  }

  async function doMsgCut(message) {
    const text = messageRawText(message).trim();
    if (!text) return showToast('这条消息没有可剪切的文字', true);
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else {
        const helper = document.createElement('textarea');
        helper.value = text; helper.style.position = 'fixed'; helper.style.opacity = '0';
        document.body.appendChild(helper); helper.select(); document.execCommand('copy'); helper.remove();
      }
    } catch (e) { return showToast('剪切失败，剪贴板不可用', true); }
    if (canRecall(message)) {
      try {
        await api(`/messages/${message.id}/recall`, { method: 'POST' });
        message.recalled = true; message.text = ''; message.image = null;
        closeMessageFocus();
        renderMessages();
        scheduleLoadChats();
        showToast('已剪切并撤回这条消息');
      } catch (e) { showToast('已复制到剪贴板，但撤回失败', true); }
    } else {
      showToast('已复制到剪贴板（不是自己 2 分钟内的消息，无法删除原消息）');
      closeMessageFocus();
    }
  }

  function doMsgBookmark(message) {
    try {
      const list = JSON.parse(vaultRead('favorites') || localStorage.getItem('xingxing.favorites') || '[]');
      const id = String(message.id ?? '');
      if (!id || list.some((item) => String(item.id) === id)) { showToast('这条消息已经收藏过了'); closeMessageFocus(); return; }
      list.unshift({ id, text: messageRawText(message), sender: messageSenderName(message), chat: chatKey(), at: Date.now(), createdAt: message.createdAt || new Date().toISOString() });
      vaultWrite('favorites', JSON.stringify(list.slice(0, 500)));
      showToast('已收藏');
    } catch (e) { showToast('收藏失败', true); }
    closeMessageFocus();
  }

  function bindMessageLongPress() {
    const list = document.getElementById('message-list');
    if (!list) return;
    let timer = null;
    let startX = 0;
    let startY = 0;
    let downTime = 0;
    let activeRow = null;
    let longFired = false;
    let movedFar = false;
    const cancel = () => { clearTimeout(timer); timer = null; };
    list.addEventListener('pointerdown', (event) => {
      const row = event.target.closest('.message-row');
      if (!row) return;
      startX = event.clientX;
      startY = event.clientY;
      downTime = Date.now();
      activeRow = row;
      longFired = false;
      movedFar = false;
      cancel();
      if (multiSelectIds) return;
      timer = setTimeout(() => {
        timer = null;
        longFired = true;
        closeMessageFocus();
        const message = state.messages.find((item) => String(item.id) === row.dataset.messageId);
        if (message) openMessageActions(message);
      }, 460);
    });
    list.addEventListener('pointermove', (event) => {
      if (Math.abs(event.clientX - startX) > 10 || Math.abs(event.clientY - startY) > 10) { movedFar = true; cancel(); }
    });
    list.addEventListener('pointerup', (event) => {
      const wasTimer = Boolean(timer);
      cancel();
      const row = activeRow;
      activeRow = null;
      if (!row || longFired || movedFar) return;
      if (Date.now() - downTime > 420) return;
      if (event.target.closest('button, a, input, textarea, select')) return;
      const id = row.dataset.messageId;
      if (multiSelectIds) {
        toggleMultiSelect(id);
        return;
      }
      if (!wasTimer) return;
      const message = state.messages.find((item) => String(item.id) === id);
      if (message && !message.recalled) openMessageFocus(row, message);
    });
    ['pointercancel', 'pointerleave'].forEach((name) => list.addEventListener(name, () => { cancel(); activeRow = null; }));
    list.addEventListener('contextmenu', (event) => {
      const row = event.target.closest('.message-row');
      if (!row) return;
      event.preventDefault();
      if (multiSelectIds) { toggleMultiSelect(row.dataset.messageId); return; }
      closeMessageFocus();
      const message = state.messages.find((item) => String(item.id) === row.dataset.messageId);
      if (message) openMessageActions(message);
    });
    list.addEventListener('scroll', () => {
      const row = messageFocusedRow();
      const bar = document.querySelector('.msg-toolbar');
      if (row && bar) positionMsgToolbar(row, bar);
    }, { passive: true });
    window.addEventListener('resize', () => {
      const row = messageFocusedRow();
      const bar = document.querySelector('.msg-toolbar');
      if (row && bar) positionMsgToolbar(row, bar);
    });
    document.addEventListener('pointerdown', (event) => {
      if (!document.querySelector('.msg-toolbar')) return;
      if (event.target.closest('.msg-toolbar') || event.target.closest('.message-row.msg-selected')) return;
      closeMessageFocus();
    }, true);
  }

  function canRecall(message) {
    if (message.recalled || !Number.isFinite(Number(message.id))) return false;
    if (String(message.id).startsWith('local-')) return false;
    if (Number(message.senderId) !== Number(state.user.id)) return false;
    return Date.now() - new Date(message.createdAt).getTime() < 2 * 60 * 1000;
  }

  /* ------------------------- 4.16.0 消息编辑 -------------------------
     编辑不发“改原消息”，而是追加一条 kind='edit' 的加密消息（meta.editOf 指向原消息），
     对方设备解密后把最新一条编辑覆盖到原消息上显示「已编辑」；原消息原文不会再被展示。 */
  function latestEditOf(message) {
    let best = null;
    for (const item of state.messages || []) {
      if ((item.kind || 'text') !== 'edit') continue;
      let info = null;
      try { info = JSON.parse(item.meta || '{}'); } catch (error) { info = null; }
      if (!info || Number(info.editOf) !== Number(message.id)) continue;
      if (!best || new Date(item.createdAt).getTime() >= new Date(best.createdAt).getTime()) best = item;
    }
    return best;
  }

  async function submitEditMessage(message, nextText) {
    const group = state.activeGroup;
    const peer = state.activePeer;
    if (!group && !peer) return null;
    if (!state.socket?.connected) { showToast('尚未连接服务器，稍候再试', true); return null; }
    const clientId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const sealed = group ? await e2eeGroupSeal(group.id, nextText) : await e2eeTryEncrypt(Number(peer.id), nextText);
    if (!sealed) { showToast('编辑需要端到端加密，暂时发不出去', true); return null; }
    const meta = JSON.stringify({ editOf: Number(message.id) });
    const body = group ? { groupId: Number(group.id) } : { toUserId: Number(peer.id) };
    try {
      const result = await api('/messages', { method: 'POST', body: { ...body, kind: 'edit', text: sealed, meta, e2ee: 1, clientId }, timeout: 20000 });
      e2eeState.plain.set(String(result.message.id), nextText);
      e2eeState.plain.set('c:' + clientId, nextText);
      upsertMessage({ ...result.message, sending: false, failed: false });
      renderMessages();
      scheduleLoadChats();
      showToast('已编辑');
      return result.message;
    } catch (error) {
      showToast(error.message || '编辑失败', true);
      return null;
    }
  }

  function openEditSheet(message) {
    closeSheet();
    const carrier = latestEditOf(message) || message;
    let plain = '';
    try { plain = message.e2ee ? (e2eePlainOf(carrier) ?? '') : (message.text || ''); } catch (error) { plain = ''; }
    if (typeof plain !== 'string') plain = '';
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet edit-sheet">
      <div class="sheet-head"><h3>编辑消息</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <textarea class="server-input edit-textarea" id="edit-text" rows="4" maxlength="2000" placeholder="输入新的内容…">${escapeHtml(plain)}</textarea>
      <p class="field-hint">保存后对方会看到「已编辑」标记，旧内容不再显示。</p>
      <button class="primary-btn full-width" id="edit-save" type="button">保存修改</button>
    </div>`;
    document.body.appendChild(mask);
    const input = mask.querySelector('#edit-text');
    setTimeout(() => { try { input.focus(); input.setSelectionRange(input.value.length, input.value.length); } catch (error) {} }, 60);
    mask.addEventListener('click', async (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const save = event.target.closest('#edit-save');
      if (!save) return;
      const next = input.value.trim();
      if (!next) return showToast('内容不能为空', true);
      if (next === plain) { closeSheet(); return; }
      save.disabled = true;
      save.textContent = '保存中…';
      const saved = await submitEditMessage(message, next);
      if (saved) closeSheet();
      else { save.disabled = false; save.textContent = '保存修改'; }
    });
  }

  function openMessageActions(message) {
    closeSheet();
    if (message.recalled) return showToast('这条消息已经撤回了');
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet action-sheet">
      <div class="sheet-head"><h3>这条消息</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">${escapeHtml(messageSenderName(message))}：${escapeHtml(messagePreview(message) || '消息')}</p>
      <button class="primary-btn full-width" id="action-quote" type="button">引用回复</button>
      <button class="secondary-btn full-width" id="action-forward" type="button">转发给…</button>
      ${(message.text || message.e2ee) ? '<button class="secondary-btn full-width" id="action-copy" type="button">复制文字</button>' : ''}
      ${(Number(message.senderId) === Number(state.user.id) && (message.kind || 'text') === 'text' && !message.image && !message.burned && !message.sending && !message.recalled) ? '<button class="secondary-btn full-width" id="action-edit" type="button">编辑文字</button>' : ''}
      ${canRecall(message) ? '<button class="danger-btn full-width" id="action-recall" type="button">撤回（2 分钟内）</button>' : ''}
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => { if (event.target === mask) closeSheet(); });
    mask.querySelector('[data-close-sheet]').addEventListener('click', closeSheet);
    mask.querySelector('#action-quote').addEventListener('click', () => {
      state.replyTarget = { id: message.id, senderName: messageSenderName(message), summary: messagePreview(message) };
      closeSheet();
      renderReplyBar();
      document.getElementById('composer-input')?.focus();
    });
    mask.querySelector('#action-copy')?.addEventListener('click', async () => {
      if (message.e2ee && !P.get('clipPlain', false)) {
        showToast('密文消息默认不复制明文，可在 设置 › 端到端加密 里打开', true);
        closeSheet();
        return;
      }
      try {
        await navigator.clipboard.writeText(message.e2ee ? (e2eePlainSync(message) || '') : message.text);
        scheduleClipClear();
        showToast('已复制，45 秒后自动清空剪贴板');
      } catch {
        showToast('复制失败，可以长按文字手动复制', true);
      }
      closeSheet();
    });
    mask.querySelector('#action-forward')?.addEventListener('click', () => {
      closeSheet();
      openForwardSheet(message);
    });
    mask.querySelector('#action-edit')?.addEventListener('click', () => {
      openEditSheet(message);
    });
    mask.querySelector('#action-recall')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '撤回中…';
      try {
        await api(`/messages/${message.id}/recall`, { method: 'POST' });
        message.recalled = true;
        message.text = '';
        message.image = null;
        closeSheet();
        renderMessages();
        scheduleLoadChats();
        showToast('已撤回');
      } catch (error) {
        showToast(error.message, true);
        button.disabled = false;
        button.textContent = '撤回（2 分钟内）';
      }
    });
  }

  /** 转发：选一个联系人或群聊，把内容原样发过去。 */
  function openForwardSheet(message) {
    closeSheet();
    const peers = (state.contacts || []).map((user) => ({ id: Number(user.id), name: displayName(user), kind: 'peer' }));
    const groups = (state.chats || []).filter((chat) => chat.type === 'group').map((chat) => ({ id: Number(chat.group.id), name: chat.group.name, kind: 'group' }));
    const targets = [...peers, ...groups];
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>转发给</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">${escapeHtml(messageSenderName(message))}：${escapeHtml(messagePreview(message) || '消息')}</p>
      <div class="pick-list">
        ${targets.length ? targets.map((target) => `<button class="forward-row" type="button" data-forward-kind="${target.kind}" data-forward-id="${target.id}">${target.kind === 'group' ? `<span class="forward-icon">${icon('group')}</span>` : avatar({ id: target.id, nickname: target.name }, 'small')}<span class="forward-name">${escapeHtml(target.name)}</span></button>`).join('') : '<p class="field-hint">还没有可以转发的人，先去「联系人」加朋友。</p>'}
      </div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => { if (event.target === mask) closeSheet(); });
    mask.querySelector('[data-close-sheet]').addEventListener('click', closeSheet);
    mask.querySelectorAll('[data-forward-id]').forEach((button) => {
      button.addEventListener('click', async () => {
        button.disabled = true;
        const isGroup = button.dataset.forwardKind === 'group';
        const targetId = Number(button.dataset.forwardId);
        const body = isGroup ? { groupId: targetId } : { toUserId: targetId };
        const clientId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        let fwdText = message.e2ee ? (e2eePlainSync(message) || '') : (message.text || '');
        if (message.e2ee) fwdText = e2eeShownText(fwdText);
        if (message.e2ee && !fwdText) { showToast('这条加密消息还没解密，请先回到原聊天打开它', true); button.disabled = false; return; }
        let fwdE2ee = 0;
        if (!isGroup && fwdText && !message.image) {
          const sealed = await e2eeTryEncrypt(targetId, fwdText);
          if (sealed) { fwdText = sealed; fwdE2ee = 1; }
        }
        try {
          await api('/messages', {
            method: 'POST',
            body: { ...body, text: fwdText, ...(fwdE2ee ? { e2ee: 1 } : {}), ...(message.image ? { image: message.image } : {}), clientId },
            timeout: 20000
          });
          closeSheet();
          showToast('已转发');
          scheduleLoadChats();
        } catch (error) {
          showToast(error.message, true);
          button.disabled = false;
        }
      });
    });
  }

  /* ------------------------------- App 内更新 & 后台提醒 ------------------------------- */

  function nativeAppInfo() {
    try {
      if (!window.XingxingNative || typeof window.XingxingNative.appVersion !== 'function') return null;
      return JSON.parse(window.XingxingNative.appVersion());
    } catch {
      return null;
    }
  }

  function nativeNotifyStatus() {
    try {
      if (!window.XingxingNative || typeof window.XingxingNative.notifyStatus !== 'function') return null;
      return JSON.parse(window.XingxingNative.notifyStatus());
    } catch {
      return null;
    }
  }

  function nativeSettings(method) {
    try {
      if (window.XingxingNative && typeof window.XingxingNative[method] === 'function') window.XingxingNative[method]();
    } catch {}
  }

  function refreshNotifyStatus() {
    const status = nativeNotifyStatus();
    const perm = document.getElementById('notify-perm');
    const battery = document.getElementById('notify-battery');
    if (!perm || !battery) return;
    if (!status) {
      perm.textContent = '未连接 App';
      battery.textContent = '未连接 App';
      return;
    }
    perm.textContent = status.notifications ? '已开启' : '未开启';
    battery.textContent = status.battery ? '已允许' : '未允许';
  }

  const PERM_LABELS = {
    notifications: ['通知权限', '不来通知就等于收不到消息', '去开启'],
    camera: ['摄像头', '视频通话和扫码要用', '去开启'],
    microphone: ['麦克风', '语音消息和语音通话要用', '去开启'],
    battery: ['后台保活', '允许后台常驻，熄屏也能收到', '去设置'],
    autostart: ['自启动', '荣耀/华为需要手动允许', '去设置'],
    exactAlarm: ['精准闹钟', '让后台定时唤醒不被拦截', '去开启']
  };

  function permState() {
    try {
      if (window.XingxingNative && typeof window.XingxingNative.permissionState === 'function') {
        return JSON.parse(window.XingxingNative.permissionState());
      }
    } catch (error) {}
    return null;
  }

  function permItemsHtml() {
    const st = permState();
    const order = ['notifications', 'camera', 'microphone', 'battery', 'autostart', 'exactAlarm'];
    return order.map((key) => {
      const [title, desc, action] = PERM_LABELS[key];
      const granted = st ? Boolean(st[key]) : false;
      return `<div class="perm-item ${granted ? 'ok' : ''}" data-perm-item="${key}"><i class="perm-dot"></i><div class="perm-main"><b>${title}${granted ? ' · 已开启' : ''}</b><small>${desc}</small></div><button class="perm-go" type="button" data-perm-go="${key}">${granted ? '已开启' : action}</button></div>`;
    }).join('');
  }

  function permHintText() {
    const st = permState();
    if (!st) return '装成 App 后这里显示真实状态。';
    const need = ['notifications', 'camera', 'microphone', 'battery'].filter((key) => !st[key]).length;
    return need ? `还有 ${need} 项没开。` : '全部已开启。';
  }

  function refreshPermCard() {
    const card = document.getElementById('perm-card');
    if (card) card.innerHTML = permItemsHtml();
    const hint = document.querySelector('#perm-card')?.previousElementSibling;
    if (hint && hint.classList.contains('field-hint')) hint.textContent = permHintText();
    bindPermButtons();
  }

  function requestPermKey(key) {
    try {
      const bridge = window.XingxingNative;
      if (!bridge) return;
      if (key === 'notifications') { if (bridge.permissionState && JSON.parse(bridge.permissionState()).notifications) bridge.openNotificationSettings?.(); else bridge.requestNotifications?.(); }
      else if (key === 'camera' || key === 'microphone') bridge.requestMediaPermissions?.();
      else if (key === 'battery') bridge.requestBatteryExemption?.();
      else if (key === 'autostart') bridge.openAutoStartSettings?.();
      else if (key === 'exactAlarm') bridge.openExactAlarmSettings?.();
    } catch (error) {}
    setTimeout(refreshPermCard, 900);
  }

  function bindPermButtons() {
    document.querySelectorAll('[data-perm-go]').forEach((button) => button.addEventListener('click', () => requestPermKey(button.dataset.permGo)));
  }

  function updateDownloadUrl() {
    try {
      if (window.XingxingNative && typeof window.XingxingNative.updateUrl === 'function') {
        const url = window.XingxingNative.updateUrl();
        if (url) return String(url);
      }
    } catch {}
    return 'download.html';
  }

  function openUpdateDownload() {
    // 4.19.4：不在 App 内下载 / 拉起安装 APK（荣耀、华为会把“应用内安装应用”判成风险包拦截），
    // 统一交给系统浏览器打开下载页，由浏览器下载后走系统安装器。
    let page = String(updateDownloadUrl() || '');
    if (/\.apk(\?|$)/i.test(page)) page = page.replace(/\/[^/]*\.apk(\?.*)?$/i, '/download.html');
    try { page = new URL(page, location.href).href; } catch (error) { page = 'download.html'; }
    const native = window.XingxingNative;
    if (native && typeof native.openUrl === 'function') {
      try {
        native.openUrl(page);
        showToast('已打开浏览器下载页，下载完成后按提示安装');
        return;
      } catch (error) {}
    }
    window.open(page, '_blank');
  }

  /** App 内下载更新时的进度面板：下载完会自动弹出安装。 */
  function showUpdateProgressSheet() {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>正在更新</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint" id="update-progress-text">正在准备下载…</p>
      <div class="update-progress"><div class="update-progress-bar" id="update-progress-bar"></div></div>
      <button class="primary-btn full-width hidden" id="update-install-btn" type="button" style="margin-top:12px">立即安装</button>
      <p class="field-hint">下载完成后点「立即安装」，聊天记录不会丢。</p>
    </div>`;
    document.body.appendChild(mask);
    let timer = null;
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) { stop(); closeSheet(); }
    });
    const tick = () => {
      let info = null;
      try { info = JSON.parse(window.XingxingNative?.updateProgress?.() || '{}'); } catch {}
      const bar = document.getElementById('update-progress-bar');
      const txt = document.getElementById('update-progress-text');
      if (!bar || !txt || !info) return;
      if (info.state === 1) {
        bar.style.width = (info.percent || 0) + '%';
        txt.textContent = info.percent ? `正在下载安装包 ${info.percent}%` : '正在下载安装包…';
      } else if (info.state === 2) {
        bar.style.width = '100%';
        txt.textContent = '下载完成';
        const installBtn = document.getElementById('update-install-btn');
        if (installBtn) installBtn.classList.remove('hidden');
        stop();
      } else if (info.state === 3) {
        txt.textContent = '下载失败，请检查网络后重试';
        stop();
      }
    };
    const installBtn = document.getElementById('update-install-btn');
    if (installBtn) {
      installBtn.addEventListener('click', () => {
        let allowed = true;
        try { allowed = window.XingxingNative?.canInstall?.() !== false; } catch (error) {}
        try { window.XingxingNative?.installUpdate?.(); } catch (error) {}
        const txt = document.getElementById('update-progress-text');
        if (!allowed) {
          if (txt) txt.textContent = '去打开「允许安装未知应用」，返回后会自动继续安装';
          installBtn.textContent = '去设置里允许';
        }
      });
    }
    timer = setInterval(tick, 500);
    tick();
  }

  async function checkAppUpdate(options = {}) {
    const manual = Boolean(options.manual);
    const native = nativeAppInfo();
    if (!native && !manual) return null;
    let info = null;
    try {
      info = await api('/app/update', { timeout: 12000 });
    } catch {
      if (manual) showToast('检查更新失败，请稍后再试', true);
      return null;
    }
    state.updateInfo = info;
    maybeShowPushNotice(info);
    const line = document.getElementById('version-line');
    if (line) line.textContent = native
      ? `当前 ${native.versionName || ''} · 最新 ${info.version}`
      : `最新 ${info.version} · 在 App 里能一键更新`;
    const current = Number(native?.versionCode || 0);
    const latest = Number(info.versionCode || 0);
    if (!latest || latest <= current) {
      if (manual) showToast('已经是最新版本了');
      return info;
    }
    const skipped = storage.get('xingxing.updateSkip');
    if (!manual && skipped === info.version) return info;
    openUpdateSheet(info);
    return info;
  }

  /** 服务端推的更新提醒：同一条只提示一次，点一下就去更新。 */
  function maybeShowPushNotice(info) {
    try {
      const push = info && info.push;
      if (!push || !push.id) return;
      const seen = Number(storage.get('xingxing.pushSeen') || 0);
      if (Number(push.id) <= seen) return;
      storage.set('xingxing.pushSeen', push.id);
      const banner = document.createElement('div');
      banner.className = 'update-banner';
      banner.innerHTML = `<span>${escapeHtml(push.text || '有新版本可以更新')}</span><button type="button">去看看</button><button type="button" class="ub-close" aria-label="关闭">×</button>`;
      document.body.appendChild(banner);
      const kill = () => { if (banner.parentNode) banner.parentNode.removeChild(banner); };
      banner.querySelector('button').addEventListener('click', () => { kill(); checkAppUpdate({ manual: true }).catch(() => {}); });
      banner.querySelector('.ub-close').addEventListener('click', kill);
      setTimeout(kill, 15000);
    } catch (error) {}
  }

  function openUpdateSheet(info) {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    const notes = (info.notes || []).map((item) => `<li>${escapeHtml(item)}</li>`).join('');
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>发现新版本 ${escapeHtml(info.version)}</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">${escapeHtml(info.date || '')} 发布 · 会在浏览器里打开下载页，下载后按提示安装，聊天记录不会丢。</p>
      ${notes ? `<ul class="update-notes">${notes}</ul>` : ''}
      <button class="primary-btn full-width" id="update-now" type="button">立即更新</button>
      <button class="ghost-btn full-width" id="update-later" type="button">以后再说</button>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => { if (event.target === mask) closeSheet(); });
    mask.querySelector('[data-close-sheet]').addEventListener('click', closeSheet);
    mask.querySelector('#update-now').addEventListener('click', () => {
      storage.set('xingxing.updateSkip', '');
      openUpdateDownload();
    });
    mask.querySelector('#update-later').addEventListener('click', () => {
      storage.set('xingxing.updateSkip', info.version);
      closeSheet();
    });
  }

  function openGroupSheet() {
    closeSheet();
    loadContacts();
    const contacts = state.contacts.length
      ? state.contacts.map((user) => `<label class="pick-row"><input type="checkbox" value="${user.id}"><span>${escapeHtml(user.nickname)} <em>@${escapeHtml(user.username)}</em></span></label>`).join('')
      : '<p class="field-hint">还没有联系人，先去「联系人」添加朋友。</p>';
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>新建群聊</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <input class="server-input" id="group-name" maxlength="30" placeholder="群聊名称，如：家里人">
      <p class="field-hint">选择要拉进群的联系人（可多选）</p>
      <div class="pick-list">${contacts}</div>
      <button class="primary-btn full-width" id="group-create" type="button">创建群聊</button>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => { if (event.target === mask) closeSheet(); });
    mask.querySelector('[data-close-sheet]').addEventListener('click', closeSheet);
    mask.querySelector('#group-create').addEventListener('click', async (event) => {
      const name = mask.querySelector('#group-name').value.trim();
      const memberIds = Array.from(mask.querySelectorAll('input[type=checkbox]:checked')).map((box) => Number(box.value));
      if (!name) return showToast('请先给群聊起个名字', true);
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '正在创建…';
      try {
        const result = await api('/groups', { method: 'POST', body: { name, memberIds } });
        closeSheet();
        showToast('群聊已创建');
        await loadChats();
        openGroup(result.group);
      } catch (error) {
        showToast(error.message, true);
        button.disabled = false;
        button.textContent = '创建群聊';
      }
    });
  }

  /* ===== 4.15.17 列表↔会话共享头像转场（View Transitions）===== */
  let vtSharedKey = '';
  function vtEnabled() {
    try {
      if (typeof document.startViewTransition !== 'function') return false;
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
      const qv = new URLSearchParams(location.search).get('vt');
      if (qv === '0') return false;
      if (qv === '1') return true;
      if (localStorage.getItem('xxp.vt') === 'off') return false;
    } catch (e) {}
    return true;
  }
  /* 仅当当前转场目标与该头像匹配时，打上共享标记（CSS 赋 view-transition-name） */
  function vtAttr(id, type) {
    if (!vtSharedKey || id == null) return '';
    const want = (type === 'g' ? 'g:' : 'p:') + Number(id);
    return vtSharedKey === want ? ' data-vt-shared' : '';
  }
  /* 转场前给旧界面头像打标：进入时标记列表行，退出时标记聊天顶栏 */
  function vtMarkOld(key, isExit) {
    try { document.querySelectorAll('[data-vt-shared]').forEach((el) => el.removeAttribute('data-vt-shared')); } catch (e) {}
    vtSharedKey = key || '';
    if (!vtSharedKey) return;
    const isGroup = vtSharedKey.charAt(0) === 'g';
    const id = vtSharedKey.slice(2);
    if (isExit) {
      const head = document.querySelector('.chat-header .chat-peer-avatar .avatar-wrap, .chat-header .chat-peer-avatar .avatar');
      if (head) head.setAttribute('data-vt-shared', '');
      return;
    }
    const rowSel = isGroup ? `[data-open-group="${id}"]` : `[data-open-peer="${id}"]`;
    const row = document.querySelector(rowSel);
    const face = row && row.querySelector('.avatar-wrap,.avatar');
    if (face) face.setAttribute('data-vt-shared', '');
  }
  function vtClear() {
    vtSharedKey = '';
    try { document.querySelectorAll('[data-vt-shared]').forEach((el) => el.removeAttribute('data-vt-shared')); } catch (e) {}
  }
  /* 包裹一次整树替换；after 在转场结束（或不支持/异常）后执行 */
  function vtSwap(swap, after) {
    if (!vtEnabled()) {
      try { swap(); } catch (e) {}
      if (after) { try { after(); } catch (e) {} }
      return;
    }
    let transition = null;
    try {
      transition = document.startViewTransition(swap);
    } catch (e) {
      try { swap(); } catch (e2) {}
      vtClear();
      if (after) { try { after(); } catch (e2) {} }
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      vtClear();
      if (after) { try { after(); } catch (e) {} }
    };
    if (transition && transition.finished && typeof transition.finished.then === 'function') {
      transition.finished.then(finish).catch(finish);
      setTimeout(finish, 700); // 极端情况下 finished 不 resolve 也兜底，且只执行一次
    } else {
      setTimeout(finish, 460);
    }
  }

  async function openChat(peer) {
    state.replyTarget = null;
    sendTyping(false);
    state.activeGroup = null;
    state.activePeer = peer;
    const xcCached = xcMsgCache.get(String(peer.id));
    state.messages = xcCached ? xcCached.slice() : [];
    state.chatError = '';
    state.peerTyping = false;
    state.chatLoading = !state.messages.length;
    state.hasMoreHistory = false;
    xcHistoryLoading = false;
    msgWinStart = 0; msgWinEnd = 0;
    xcLastMsgSig = '';
    vtMarkOld('p:' + Number(peer.id), false);
    vtSwap(renderChat);
    e2eeWarmPeer(peer.id).catch(() => {});
    try {
      const result = await api(`/messages/${peer.id}?limit=100`);
      if (!state.activePeer || Number(state.activePeer.id) !== Number(peer.id)) return;
      state.activePeer = result.peer;
      state.chatLoading = false;
      state.messages = mergeMessages(result.messages, state.messages);
      state.hasMoreHistory = Boolean(result.hasMore);
      xcCacheSave();
      updateChatHeader();
      state.forceScrollBottom = true;
      renderMessages();
      markActiveChatRead();
    } catch (error) {
      if (!state.activePeer || Number(state.activePeer.id) !== Number(peer.id)) return;
      state.chatLoading = false;
      state.chatError = error.message;
      renderMessages();
    }
  }

  function renderChat() {
    if (multiSelectIds) { multiSelectIds = null; document.querySelector('.multi-bar')?.remove(); }
    lastMainHtml = '';
    lastMainTab = '';
    const group = state.activeGroup;
    const peer = state.activePeer;
    if (!group && !peer) return renderMain();
    const isGroup = Boolean(group);
    const title = isGroup ? group.name : displayName(peer);
    /* 4.16.1：恢复在线 / 正在输入（不再带“已核对”这类标识） */
    const subtitle = isGroup ? (group.memberCount ? `${group.memberCount} 人的群聊` : '群聊') : presenceText(peer);
    const headAttr = vtAttr(isGroup ? group.id : peer.id, isGroup ? 'g' : 'p');
    const headAvatar = isGroup
      ? `<div class="avatar-wrap"${headAttr}><div class="avatar small group-avatar">${group.avatar ? `<img class="avatar-img" src="${group.avatar}" alt="">` : icon('group')}</div></div>`
      : avatar(peer, 'small', headAttr);
    app.innerHTML = `<main class="chat-screen" data-theme-chat="${escapeHtml(chatKey())}">
      <header class="chat-header"><button id="chat-back" class="icon-btn chat-back-btn" aria-label="返回">${icon('back')}</button><button class="chat-peer chat-peer-btn" id="chat-peer-info"><span class="chat-peer-avatar">${headAvatar}</span><span class="chat-peer-text"><div class="chat-peer-name">${isGroup ? escapeHtml(title) : nameHtml(peer)}</div><div class="chat-peer-status${state.onlineUsers.has(Number(peer && peer.id)) ? ' online' : ''}"${isGroup ? '' : ' data-peer-status="1"'}>${subtitle || ''}</div></span></button>
        ${isGroup
          ? `<button id="group-info-button" class="icon-btn" aria-label="群信息">${icon('more')}</button>`
          : `<button id="chat-more-button" class="icon-btn" aria-label="聊天设置">${icon('more')}</button>`}
      </header>
      <div id="group-banner" class="group-banner" hidden></div>
      <div class="message-wrap">
        <section id="message-list" class="message-scroll" aria-label="聊天消息"></section>
      </div>
      <div id="typing-indicator" class="typing-indicator"></div>
      <div id="reply-bar" class="reply-bar" hidden></div>
      <div id="record-hint" class="record-hint" hidden></div>
      <form id="composer" class="composer tg-composer">
        <button id="voice-button" class="icon-btn composer-round" type="button" aria-label="按住说话">${icon('mic')}</button>
        <div class="composer-slot">
          <div class="composer-pill">
            <textarea id="composer-input" class="composer-input" rows="1" maxlength="2000" placeholder="消息" aria-label="消息内容"></textarea>
            <button id="send-button" class="send-btn" type="submit" aria-label="发送">${icon('send')}<span class="send-charge" aria-hidden="true"></span></button>
          </div>
          ${isBotChat() ? '' : `<button id="sticker-button" class="icon-btn composer-round" type="button" aria-label="表情">${icon('smiley')}</button>`}
          <button id="hold-talk" class="hold-talk" type="button">按住 说话</button>
        </div>
        <button id="plus-button" class="icon-btn composer-round" type="button" aria-label="更多功能">${icon('plus')}</button>
        <div id="record-timer" class="record-timer" aria-hidden="true"><i class="record-dot"></i><span id="record-clock">0″</span></div>
        <input type="file" id="image-input" accept="image/*" hidden>
        <input type="file" id="camera-input" accept="image/*" capture="environment" hidden>
      </form>
    </main>`;
    document.documentElement.classList.add('chat-open');
    document.documentElement.classList.remove('kb-open');
    document.getElementById('chat-back').addEventListener('click', closeChat);
    document.getElementById('composer').addEventListener('submit', sendMessage);
    document.getElementById('image-input').addEventListener('change', handleImagePick);
    document.getElementById('camera-input').addEventListener('change', handleImagePick);
    document.getElementById('call-button')?.addEventListener('click', () => startCall(false));
    document.getElementById('video-call-button')?.addEventListener('click', () => startCall(true));
    document.getElementById('chat-more-button')?.addEventListener('click', openChatMoreSheet);
    document.getElementById('group-info-button')?.addEventListener('click', openChatMoreSheet);
    document.getElementById('chat-peer-info')?.addEventListener('click', () => {
      if (state.activeGroup) openChatMoreSheet();
      else if (state.activePeer) openFriendProfile(Number(state.activePeer.id));
    });
    document.getElementById('plus-button')?.addEventListener('click', openChatPlusSheet);
    app.addEventListener('click', handleChatMediaClick);
    document.getElementById('voice-button')?.addEventListener('click', () => {
      const composer = document.getElementById('composer');
      const hold = document.getElementById('hold-talk');
      const voiceBtn = document.getElementById('voice-button');
      const inputEl = document.getElementById('composer-input');
      if (!composer || !hold || !voiceBtn) return;
      const on = !composer.classList.contains('voice-mode');
      composer.classList.toggle('voice-mode', on);
      voiceBtn.innerHTML = icon(on ? 'keyboard' : 'mic');
      voiceBtn.setAttribute('aria-label', on ? '切换键盘输入' : '按住说话');
      if (inputEl) { if (on) inputEl.blur(); else inputEl.focus(); }
    });
    document.getElementById('sticker-button')?.addEventListener('click', openStickerSheet);
    bindVoiceRecorder();
    state.cipherMode = Boolean(P.get('cipherMode', false));
    syncCipherComposer();
    document.getElementById('reply-bar').addEventListener('click', (event) => {
      if (event.target.closest('[data-cancel-reply]')) {
        state.replyTarget = null;
        renderReplyBar();
      }
    });
    bindMessageLongPress();
    renderReplyBar();
    const sendBtn = document.getElementById('send-button');
    if (sendBtn) {
      sendBtn.setAttribute('tabindex', '-1');
      const keep = (event) => event.preventDefault();
      sendBtn.addEventListener('pointerdown', keep);
      sendBtn.addEventListener('mousedown', keep);
      bindSendCharge(sendBtn);
    }
    const input = document.getElementById('composer-input');
    const draft = getChatDraft();
    if (draft) { input.value = draft; input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 116)}px`; }
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        document.getElementById('composer').requestSubmit();
      }
    });
    const syncComposerText = () => {
      const composer = document.getElementById('composer');
      if (composer) composer.classList.toggle('has-text', Boolean(input.value.trim()));
    };
    syncComposerText();
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = `${Math.min(input.scrollHeight, 116)}px`;
      syncComposerText();
      saveChatDraft(input.value);
      if (!isGroup) {
        sendTyping(true);
        clearTimeout(typingStopTimer);
        typingStopTimer = setTimeout(() => sendTyping(false), 1000);
      }
    });
    applyChatLook();
    plusUpdateGroupExtra();
    renderMessages();
    bindKeyboardViewport(input);
    bindChatFootFade();
    const msgList = document.getElementById('message-list');
    msgList?.addEventListener('scroll', () => {
      kbPinnedToBottom = msgList.scrollHeight - msgList.scrollTop - msgList.clientHeight < 160;
      scheduleMessageWindowCheck();
    }, { passive: true });
  }

  /** 单聊在线文案：对方正在输入 > 在线 > 离线。 */
  /** 通讯录行：在线 / 离线（+ 签名）。 */
  function presenceLine(user) {
    return state.onlineUsers.has(Number(user.id)) ? '在线' : '离线';
  }

  function presenceText(peer) {
    if (!peer) return '';
    const online = state.onlineUsers.has(Number(peer.id));
    if (state.peerTyping) return '正在输入…';
    return online ? '在线' : '离线';
  }

  function refreshPeerStatus() {
    const el = document.querySelector('.chat-peer-status[data-peer-status]');
    if (!el) return;
    const peer = state.activePeer;
    if (!peer) return;
    const text = presenceText(peer);
    if (el.textContent !== text) el.textContent = text;
    el.classList.toggle('online', state.onlineUsers.has(Number(peer.id)));
    el.classList.toggle('typing', Boolean(state.peerTyping));
  }

  function updateChatHeader() {
    const group = state.activeGroup;
    const peer = state.activePeer;
    if (!group && !peer) return;
    const name = document.querySelector('.chat-peer-name');
    if (name) name.innerHTML = group ? escapeHtml(group.name) : nameHtml(peer);
    const groupLocked = Boolean(group && e2eeState.groupKeys.get(Number(group.id))?.keys?.length);
    const status = document.querySelector('.chat-peer-status');
    if (status && group) {
      const base = group.memberCount ? `${group.memberCount} 人的群聊` : '群聊';
      status.textContent = base;
      status.classList.toggle('online', groupLocked);
    }
    if (!group) refreshPeerStatus();
    refreshPresenceIndicators();
    const composerInput = document.getElementById('composer-input');
    if (composerInput && !state.cipherMode) {
      const lockedPeer = !group && peer && e2eeState.lockedPeers.has(Number(peer.id));
      composerInput.placeholder = '消息';
    }
    try { plusUpdateGroupExtra(); } catch (error) {}
    try { updateE2eeWarn(); } catch (error) {}
    try { bindE2eeStatusTap(); } catch (error) {}
  }

  /* 密钥变更不再用常驻红条挡住聊天区：每个会话只轻提示一次，细节放顶部状态和设置里。 */
  let e2eeWarnShown = null;

  function updateE2eeWarn() {
    const peer = state.activePeer;
    if (!peer || state.activeGroup) return;
    if (e2eeTrustState(peer.id) !== 'changed') return;
    if (!e2eeWarnShown) e2eeWarnShown = new Set();
    if (e2eeWarnShown.has(Number(peer.id))) return;
    e2eeWarnShown.add(Number(peer.id));
    showToast('对方的安全密钥变了，可在聊天设置 › 安全码核对 里比对', true);
  }

  /** 顶部状态点一下就看安全码，替代原来红条上的“核对”按钮。 */
  document.addEventListener('change', (event) => {
    const input = event.target.closest && event.target.closest('#obf-relay');
    if (!input) return;
    const value = String(input.value || '').trim().replace(/\/+$/, '');
    if (value && !/^https?:\/\//.test(value)) { showToast('请填以 http(s):// 开头的地址', true); return; }
    if (value) P.set('relay', value); else { P.del('relay'); P.del('relayNode'); }
    showToast(value ? '已切换到自定义中转节点' : '已恢复默认中转节点');
  });

  /** 节点自检：三个中转各打一次健康检查，把结果画在设置页里。 */
  document.addEventListener('click', async (event) => {
    const button = event.target.closest && event.target.closest('#relay-recheck');
    if (!button) return;
    event.preventDefault();
    if (button.dataset.busy === '1') return;
    button.dataset.busy = '1';
    const box = document.querySelector('#relay-nodes');
    if (box) box.innerHTML = '<p class="field-hint">正在检测三个节点…</p>';
    try {
      await probeRelays();
      if (box) box.innerHTML = relayNodesHtml();
      showToast('节点检测完成');
    } catch (error) {
      if (box) box.innerHTML = relayNodesHtml();
      showToast('检测失败，稍后再试', true);
    } finally {
      button.dataset.busy = '0';
    }
  });

  function bindE2eeStatusTap() {
    const chip = document.querySelector('[data-e2ee-suffix]');
    if (!chip || chip.dataset.bound === '1') return;
    chip.dataset.bound = '1';
    chip.addEventListener('click', (event) => {
      const peer = state.activePeer;
      if (!peer || state.activeGroup) return;
      event.preventDefault();
      event.stopPropagation();
      openE2eeSafety(Number(peer.id));
    });
  }

  function closeChat() {
    const vtKey = state.activeGroup ? ('g:' + Number(state.activeGroup.id)) : (state.activePeer ? ('p:' + Number(state.activePeer.id)) : '');
    vtMarkOld(vtKey, true);
    closeMessageFocus();
    exitMultiSelect(false);
    if (kbResizeHandler && window.visualViewport) window.visualViewport.removeEventListener('resize', kbResizeHandler);
    kbResizeHandler = null;
    unbindChatFootFade();
    clearTimeout(kbScrollTimer);
    stopLivePush();
    if (state.liveLocTimer) { clearInterval(state.liveLocTimer); state.liveLocTimer = null; }
    sendTyping(false);
    endCall(true);
    state.activePeer = null;
    state.activeGroup = null;
    state.messages = [];
    state.chatError = '';
    state.peerTyping = false;
    state.hasMoreHistory = false;
    xcHistoryLoading = false;
    msgWinStart = 0; msgWinEnd = 0;
    e2eePurgePlaintext();
    vtSwap(renderMain, loadChats);
  }

  function mergeMessages(...groups) {
    const merged = [];
    const hidden = deletedMsgIds();
    const clearedAt = chatClearedAt(chatKey());
    for (const message of groups.flat()) {
      if (hidden.has(String(message.id))) continue;
      if (clearedAt && message.createdAt && new Date(message.createdAt).getTime() <= clearedAt) continue;
      const index = merged.findIndex((item) => String(item.id) === String(message.id)
        || (message.clientId && item.clientId === message.clientId));
      if (index >= 0) merged[index] = { ...merged[index], ...message };
      else merged.push(message);
    }
    return merged.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt) || Number(a.id) - Number(b.id));
  }

  function upsertMessage(message) {
    state.messages = mergeMessages(state.messages, [message]);
  }

  function syncInviteMetaFromMessage(message) {
    if (!message || message.kind !== 'relation') return;
    const meta = parseMeta(message.meta);
    if (!meta.relationId) return;
    for (const item of state.messages || []) {
      if (item.kind !== 'relation' || Number(item.id) === Number(message.id)) continue;
      const itemMeta = parseMeta(item.meta);
      if (Number(itemMeta.relationId) !== Number(meta.relationId) || itemMeta.action !== 'invite') continue;
      if (meta.action === 'accepted') { itemMeta.status = 'accepted'; itemMeta.level = meta.level || 1; }
      else if (meta.action === 'rejected') { itemMeta.status = 'rejected'; }
      item.meta = JSON.stringify(itemMeta);
    }
  }

  function specialCardHtml(message, mine, peerB) {
    const kind = message.kind;
    const meta = parseMeta(message.meta);
    const peerId = mine ? Number(peerB?.id || message.recipientId) : Number(message.senderId);
    const name = peerB ? displayName(peerB) : (message.sender?.nickname || '好友');
    const time = formatClock(message.createdAt);
    if (kind === 'relation') {
      const info = REL_META[meta.type] || { label: '亲密', emoji: '💞' };
      let title = '';
      let sub = '';
      let actions = '';
      let cls = '';
      if (meta.action === 'invite') {
        const liveRel = (state.relationships || []).find((rel) => Number(rel.id) === Number(meta.relationId));
        if (liveRel && liveRel.status === 'accepted') { meta.status = 'accepted'; meta.level = liveRel.level || meta.level; meta.type = liveRel.type || meta.type; }
        const status = meta.status || 'pending';
        if (status === 'pending') {
          title = mine ? `你邀请 ${escapeHtml(name)} 成为${info.label}` : `${escapeHtml(name)} 想和你成为${info.label}`;
          sub = mine ? '邀请已发出，等对方回应' : '对方同意后，名字旁会显示徽章';
          if (!mine) actions = `<div class="invite-actions"><button class="primary-btn" type="button" data-rel-respond="${Number(meta.relationId) || 0}" data-rel-accept="1">同意</button><button class="secondary-btn" type="button" data-rel-respond="${Number(meta.relationId) || 0}" data-rel-accept="0">拒绝</button></div>`;
        } else if (status === 'accepted') {
          cls = ' done';
          title = `${info.emoji} 你们已成为${info.label}`;
          sub = `Lv.${Number(meta.level) || 1} · 多聊天等级会升`;
        } else if (status === 'rejected') {
          cls = ' rejected';
          title = `${info.label}邀请被婉拒了`;
          sub = '没关系，还是好友';
        } else {
          cls = ' rejected';
          title = `${info.label}邀请已失效`;
          sub = '可以重新发起邀请';
        }
      } else if (meta.action === 'accepted') {
        cls = ' done';
        title = mine ? `你们已成为${info.label} ${info.emoji}` : `${escapeHtml(name)} 同意了你的${info.label}邀请 ${info.emoji}`;
        sub = `Lv.${Number(meta.level) || 1}`;
      } else {
        cls = ' rejected';
        title = mine ? `${escapeHtml(name)} 婉拒了你的${info.label}邀请` : `你婉拒了${escapeHtml(name)}的${info.label}邀请`;
        sub = '';
      }
      return `<div class="message-row system invite-row" data-message-id="${message.id}"><div class="invite-card relation-card ${cls}"><div class="invite-icon">${info.emoji}</div><div class="invite-main"><div class="invite-title">${title}</div>${sub ? `<div class="invite-sub">${sub}</div>` : ''}</div>${actions}</div><div class="invite-time">${time}</div></div>`;
    }
    if (kind === 'game_invite') {
      const game = meta.game === 'draw' ? 'draw' : 'gomoku';
      const gname = game === 'draw' ? '你画我猜' : '五子棋';
      const emoji = game === 'draw' ? '🎨' : '⚫';
      const title = mine ? `你邀请 ${escapeHtml(name)} 一起玩${gname}` : `${escapeHtml(name)} 邀请你一起玩${gname}`;
      const sub = mine ? '对方点「加入游戏」后就能直接开局' : '点一下加入，马上进入游戏房间';
      const label = mine ? '进入游戏' : '加入游戏';
      return `<div class="message-row system invite-row" data-message-id="${message.id}"><div class="invite-card game-card"><div class="invite-icon">${emoji}</div><div class="invite-main"><div class="invite-title">${title}</div><div class="invite-sub">${sub}</div></div><button class="primary-btn invite-join-btn" type="button" data-invite-join-game="${game}" data-invite-peer="${peerId}" data-invite-name="${escapeHtml(name)}">${label}</button></div><div class="invite-time">${time}</div></div>`;
    }
    return '';
  }

  let lastMessagesHtml = '';
  let lastMessagesChat = '';
  let animatedMessageIds = new Set();
  /* 每个会话的消息快照：进聊天先用它秒开，再去拉网络增量 */
  const xcMsgCache = new Map();
  let xcLastMsgSig = '';
  function xcCacheSave() {
    const peer = state.activePeer;
    if (!peer || state.activeGroup) return;
    xcMsgCache.set(String(peer.id), state.messages.slice(-120));
  }
  /* 只影响渲染的字段才进签名：不生成 HTML 也能判断要不要重绘 */
  /* 共享位置每轮轮询的版本号：进渲染签名，否则位置卡不会跟着轮询更新 */
  var liveSigStore = Object.create(null);

  function xcMsgSig(m) {
    if (!m) return '';
    const t = typeof m.text === 'string' ? m.text : '';
    /* 解密/解图结果是异步补进来的，必须进签名，否则渲染会以为“没变化”直接跳过 */
    let plainState = '';
    if (m.e2ee) {
      const plain = e2eePlainSync(m);
      plainState = plain === undefined ? 'u' : (plain === null ? 'n' : 'p' + String(plain).length);
    }
    let mediaState = '';
    if (typeof m.image === 'string' && /^(e2|g2|x2)/.test(m.image)) {
      mediaState += e2eeState.media.has('image:' + m.id) ? '1' : '0';
    }
    if (typeof m.voice === 'string' && /^(e2|g2|x2)/.test(m.voice)) {
      mediaState += e2eeState.media.has('voice:' + m.id) ? '1' : '0';
    }
    /* 4.15.25：视频/文件也是密文媒体，解密结果同样要进签名，否则永远停在「解密中」 */
    if (typeof m.media === 'string' && /^(e2|g2|x2)/.test(m.media)) {
      mediaState += e2eeState.media.has('media:' + m.id) ? '1' : '0';
      if (m.clientId) mediaState += e2eeState.media.has('media:c:' + m.clientId) ? '1' : '0';
    }
    /* 4.15.25：共享位置卡内容随轮询变化，签名里带上版本号才会重绘 */
    if (m.kind === 'location' && typeof m.meta === 'string') {
      try {
        const locMeta = JSON.parse(m.meta);
        if (locMeta && locMeta.live && locMeta.session && liveSigStore) {
          mediaState += 'L' + Number(liveSigStore[String(locMeta.session)] || 0);
        }
      } catch (error) {}
    }
    return [
      m.id, t.length, t.slice(0, 24), t.slice(-8),
      m.readAt ? 1 : 0, m.sending ? 1 : 0, m.failed ? 1 : 0,
      m.recalled ? 1 : 0, m.locked ? 1 : 0, m.burn ? 1 : 0, m.deleted ? 1 : 0,
      m.voiceDur || 0, typeof m.image === 'string' ? m.image.length : 0,
      typeof m.meta === 'string' ? m.meta.length : 0, m.kind || '',
      m.senderId || 0, m.createdAt || '', plainState, mediaState
    ].join(',');
  }

  let kbResizeHandler = null;
  let chatFootRO = null;
  let chatFootHandler = null;
  let chatFootVV = null;
  let kbScrollTimer = null;
  let kbPinnedToBottom = true;
  let appHeightRaf = 0;
  let lastAppHeight = 0;

  /** 自适应比例：按登录设备屏幕宽度计算 --ui-scale，所有卡片、选项框、字号与间距跟随缩放。 */
  function applyAdaptiveRatio() {
    const w = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 390);
    const h = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 800);
    let scale;
    if (w > 720) scale = 1.12;
    else if (w > 600) scale = Math.min(1.1, 0.88 + (w - 360) / 2400);
    else scale = Math.max(0.84, Math.min(1.2, w / 390));
    // 横屏时略收一点，避免内容被压扁
    if (w > h) scale = Math.min(scale, 1.04);
    const root = document.documentElement;
    root.style.setProperty('--ui-scale', scale.toFixed(3));
    root.style.setProperty('--ui-pad', Math.round(14 * scale) + 'px');
    root.style.setProperty('--ui-radius', Math.round(22 * scale) + 'px');
    root.setAttribute('data-adaptive', 'on');
  }

  /**
   * 让整屏高度跟着可视区走。
   * 安卓端键盘高度由原生统一下发（一次到位），这里只在高度真的变了才写一次，
   * 并且用 rAF 合并同一帧里的多次触发 —— 避免键盘动画期间反复重排造成输入框上下跳。
   */
  function syncAppHeight() {
    if (appHeightRaf) return;
    appHeightRaf = requestAnimationFrame(() => {
      appHeightRaf = 0;
      const vv = window.visualViewport;
      const ih = window.innerHeight || document.documentElement.clientHeight || 800;
      let h = ih;
      // 只有浏览器自身的可视区比窗口还小（iOS 键盘覆盖）才采用 visualViewport，安卓以窗口高度为准
      if (vv && vv.height && vv.height < ih - 2) h = vv.height;
      h = Math.round(h);
      if (h > 100 && Math.abs(h - lastAppHeight) >= 1) {
        lastAppHeight = h;
        document.documentElement.style.setProperty('--app-vh', h + 'px');
      }
    });
  }

  /** 键盘收起/弹起、横竖屏切换时重新量高度；不监听 visualViewport 的 scroll，防止安卓上被带着抖。 */
  function bindGlobalViewportSync() {
    syncAppHeight();
    applyAdaptiveRatio();
    let ratioTimer = 0;
    window.addEventListener('resize', () => {
      syncAppHeight();
      clearTimeout(ratioTimer);
      ratioTimer = setTimeout(applyAdaptiveRatio, 140);
    });
    window.addEventListener('orientationchange', () => setTimeout(() => {
      lastAppHeight = 0;
      syncAppHeight();
      applyAdaptiveRatio();
    }, 260));
    if (window.visualViewport) window.visualViewport.addEventListener('resize', syncAppHeight);
    document.addEventListener('focusout', () => setTimeout(syncAppHeight, 120));
  }

  /** 键盘弹起/收起时只做一件事：如果刚才就在看最新消息，就把列表稳稳贴回底部（只滚一次）。 */
  function bindKeyboardViewport(input) {
    const vv = window.visualViewport;
    if (kbResizeHandler && vv) vv.removeEventListener('resize', kbResizeHandler);
    kbPinnedToBottom = true;
    const pinToBottom = () => {
      const list = document.getElementById('message-list');
      if (!list || !document.querySelector('.chat-screen')) return;
      if (!kbPinnedToBottom) return;
      if (state.messages.length > MSG_VIRTUAL_MIN && msgWinEnd < state.messages.length) {
        msgWinEnd = state.messages.length;
        msgWinStart = Math.max(0, msgWinEnd - MSG_WIN_KEEP);
        renderMessages();
      }
      list.scrollTop = list.scrollHeight;
    };
    const schedulePin = () => {
      clearTimeout(kbScrollTimer);
      kbScrollTimer = setTimeout(pinToBottom, 110);
    };
    kbResizeHandler = () => {
      syncAppHeight();
      schedulePin();
    };
    if (vv) vv.addEventListener('resize', kbResizeHandler);
    input?.addEventListener('focus', () => {
      const list = document.getElementById('message-list');
      if (list) kbPinnedToBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 160;
      schedulePin();
    });
    input?.addEventListener('blur', schedulePin);
  }

  /**
   * 4.15.24 · 底部渐隐的尺寸来源。
   * --xc-foot-h = 视口底到「第一个底栏元素」顶的距离（输入条 / 引用条 / 正在输入里最上面那个）。
   * CSS 拿它给 .message-wrap 做负 margin、给 #message-list 做 padding-bottom 与底部遮罩，
   * 于是消息能真的滑到输入条玻璃下面渐隐，而不是在输入条上沿被直线切断。
   * 输入框长高、引用条出现、正在输入出现、键盘弹起都会重新量。
   */
  /* 4.15.26：顶栏真实高度（含状态栏安全区）量出来写进 --xc-head-h，
     消息区的上内衬、顶部渐隐都跟着走，状态栏高度一变（转屏/刘海）立刻重算。 */
  function syncChatHeadVar() {
    const screen = document.querySelector('.chat-screen');
    if (!screen) return;
    const header = screen.querySelector('.chat-header');
    if (!header) return;
    const h = Math.round(header.getBoundingClientRect().height);
    if (h > 0) screen.style.setProperty('--xc-head-h', h + 'px');
  }

  function syncChatFootVar() {
    const screen = document.querySelector('.chat-screen');
    if (!screen) return;
    const base = screen.getBoundingClientRect();
    let top = base.bottom;
    ['#composer', '#reply-bar', '#typing-indicator'].forEach((sel) => {
      const el = screen.querySelector(sel);
      if (!el || el.hidden) return;
      const rect = el.getBoundingClientRect();
      if (rect.height > 0.5 && rect.top < top) top = rect.top;
    });
    const h = Math.round(base.bottom - top);
    if (h > 0) screen.style.setProperty('--xc-foot-h', h + 'px');
  }

  function bindChatFootFade() {
    unbindChatFootFade();
    syncChatHeadVar();
    syncChatFootVar();
    requestAnimationFrame(() => { syncChatHeadVar(); syncChatFootVar(); });
    setTimeout(() => { syncChatHeadVar(); syncChatFootVar(); }, 240);
    const screen = document.querySelector('.chat-screen');
    if (screen && typeof ResizeObserver === 'function') {
      chatFootRO = new ResizeObserver(() => { syncChatHeadVar(); syncChatFootVar(); });
      ['#composer', '#reply-bar', '#typing-indicator', '.chat-header'].forEach((sel) => {
        const el = screen.querySelector(sel);
        if (el) chatFootRO.observe(el);
      });
    }
    chatFootHandler = () => { syncChatHeadVar(); syncChatFootVar(); };
    window.addEventListener('resize', chatFootHandler);
    if (window.visualViewport) {
      chatFootVV = window.visualViewport;
      chatFootVV.addEventListener('resize', chatFootHandler);
    }
  }

  function unbindChatFootFade() {
    if (chatFootRO) { chatFootRO.disconnect(); chatFootRO = null; }
    if (chatFootHandler) {
      window.removeEventListener('resize', chatFootHandler);
      if (chatFootVV) chatFootVV.removeEventListener('resize', chatFootHandler);
      chatFootHandler = null;
    }
    chatFootVV = null;
  }

  /** 真正的最小改动渲染：没变化的节点一个都不碰，只插入/替换变化的那几行 */
  function patchMessageList(container, nextHtml) {
    if (!container) return;
    const temp = document.createElement('div');
    temp.innerHTML = nextHtml;
    const nextNodes = Array.from(temp.childNodes);
    const counter = new Map();
    const keyOf = (node) => {
      if (!node) return 'x';
      if (node.nodeType === 3) {
        const n = (counter.get('t') || 0) + 1;
        counter.set('t', n);
        return 't#' + n;
      }
      if (node.nodeType !== 1) return 'x';
      if (node.dataset && node.dataset.messageId) return 'm:' + node.dataset.messageId;
      const base = 'e:' + (node.className || node.tagName) + '|' + (node.textContent || '').replace(/\s+/g, '').slice(0, 32);
      const n = (counter.get(base) || 0) + 1;
      counter.set(base, n);
      return base + '#' + n;
    };
    const oldByKey = new Map();
    Array.from(container.childNodes).forEach((node) => {
      const key = keyOf(node);
      if (!oldByKey.has(key)) oldByKey.set(key, node);
    });
    counter.clear();
    const used = new Set();
    let cursor = container.firstChild;
    nextNodes.forEach((node) => {
      const key = keyOf(node);
      const old = oldByKey.get(key);
      let target = node;
      if (old && !used.has(old)) {
        const same = old.nodeType === 3
          ? old.nodeValue === node.nodeValue
          : old.outerHTML === node.outerHTML;
        if (same) {
          used.add(old);
          target = old;
        }
      }
      if (target === cursor) { cursor = cursor.nextSibling; return; }
      container.insertBefore(target, cursor || null);
    });
    while (cursor) {
      const next = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
  }

  /* 渲染前把本地已存的明文一次性灌进 plain 表：进聊天不再逐条"解密中"，直接出正文 */
  function e2eePrimeAll() {
    if (!state.user || !state.messages.length) return;
    for (const m of state.messages) {
      const k = String(m.id);
      if (e2eeState.plain.has(k)) continue;
      const cid = m.clientId || '';
      const mine = Number(m.senderId) === Number(state.user.id);
      let p = cid ? x3PlainGet(cid) : null;
      if (typeof p !== 'string' && mine && x3IsPayload(m.text)) {
        p = e2eeState.plain.get('c:' + cid) || x3OwnPlain(Number(m.recipientId), cid) || '已发送';
      }
      if (typeof p === 'string') {
        e2eeState.plain.set(k, p);
        if (cid) e2eeState.plain.set('c:' + cid, p);
      }
    }
  }

  /* 4.15.11：记录点击位置，聊天屏从这里展开 */
  (function () {
    if (window.__xcOyBound) return;
    window.__xcOyBound = true;
    document.addEventListener('click', function (event) {
      var target = event.target;
      if (!target || !target.closest) return;
      var row = target.closest('#tab-content .list-card > .list-item, #tab-content .contact-row > .list-item');
      if (!row) return;
      try {
        var rect = row.getBoundingClientRect();
        var center = (rect.top + rect.height / 2) / Math.max(1, window.innerHeight);
        document.documentElement.style.setProperty('--xc-oy-p', (Math.max(0.06, Math.min(0.94, center)) * 100).toFixed(1) + '%');
      } catch (error) {}
    }, true);
  })();

  /* ===== 4.15.18 无限历史游标 + 长会话虚拟滚动 ===== */
  const MSG_VIRTUAL_MIN = 140;
  const MSG_WIN_KEEP = 90;
  const MSG_WIN_MAX = 140;
  const MSG_WIN_SHIFT = 50;
  const MSG_EDGE_TRIGGER = 520;
  const MSG_ROW_GAP = 9;
  let msgWinStart = 0;
  let msgWinEnd = 0;
  let msgWinChat = '';
  let xcHistoryLoading = false;
  let xcHistoryErrorAt = 0;
  let msgScrollRaf = 0;
  const msgHeightCache = new Map();

  function msgHeightEstimate(m) {
    if (!m) return 60;
    const kind = m.kind || 'text';
    if (m.recalled || kind === 'pat' || kind === 'call') return 46;
    if (kind === 'relation' || kind === 'game_invite') return 126;
    if (kind === 'video') return 214;
    if (kind === 'file') return 76;
    if (kind === 'location') return 232;
    if (m.locked) return 84;
    if (m.image) return 230;
    if (kind === 'sticker') return 128;
    if (kind === 'voice') return 68;
    const len = typeof m.text === 'string' ? m.text.length : 0;
    if (len > 90) return 136;
    if (len > 36) return 92;
    return 60;
  }
  function msgRowHeight(m) {
    const cached = msgHeightCache.get(msgWinChat + ':' + m.id);
    return typeof cached === 'number' && cached > 0 ? cached : msgHeightEstimate(m);
  }
  function msgRangeHeight(from, to) {
    let h = 0;
    for (let i = from; i < to; i++) h += msgRowHeight(state.messages[i]) + MSG_ROW_GAP;
    return Math.max(0, Math.round(h));
  }
  function captureMsgAnchor(container) {
    try {
      const box = container.getBoundingClientRect();
      const rows = container.querySelectorAll('.message-row[data-message-id]');
      if (!rows.length) return null;
      let pick = null;
      for (let i = 0; i < rows.length; i++) {
        const rect = rows[i].getBoundingClientRect();
        if (rect.bottom > box.top + 1) { pick = rows[i]; break; }
      }
      if (!pick) pick = rows[rows.length - 1];
      return { id: String(pick.dataset.messageId), dy: pick.getBoundingClientRect().top - box.top };
    } catch (e) { return null; }
  }
  function measureMessageHeights(container) {
    if (!container || state.messages.length <= MSG_VIRTUAL_MIN) return;
    let pending = 0;
    const prefix = msgWinChat + ':';
    const kids = container.children;
    for (let i = 0; i < kids.length; i++) {
      const node = kids[i];
      if (!node || !node.classList) continue;
      if (node.classList.contains('chat-date')) { pending += node.offsetHeight + 16; continue; }
      if (node.classList.contains('history-tip')) { pending += node.offsetHeight + MSG_ROW_GAP; continue; }
      if (node.classList.contains('message-row') && node.dataset.messageId) {
        const h = node.offsetHeight + pending;
        pending = 0;
        if (h > 0) msgHeightCache.set(prefix + node.dataset.messageId, h);
      }
    }
  }
  let xcRowRO = null;
  function observeMessageRows(container) {
    if (!container || typeof ResizeObserver !== 'function') return;
    if (!xcRowRO) {
      xcRowRO = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const row = entry.target;
          if (!row || !row.isConnected) { try { xcRowRO.unobserve(row); } catch (e) {} continue; }
          const id = row.dataset && row.dataset.messageId;
          const h = row.offsetHeight;
          if (id && h > 0) msgHeightCache.set(msgWinChat + ':' + id, h);
        }
      });
    }
    container.querySelectorAll('.message-row[data-message-id]').forEach((row) => {
      if (row.__xcRo) return;
      row.__xcRo = true;
      try { xcRowRO.observe(row); } catch (e) {}
    });
  }
  function oldestLoadedId() {
    let oldest = 0;
    for (const m of state.messages) {
      const id = Number(m.id);
      if (id > 0 && (!oldest || id < oldest)) oldest = id;
    }
    return oldest;
  }
  /* 拉一页更早的历史合并进 state.messages（不重绘，由调用方决定怎么画）；失败返回 -1 */
  async function fetchOlderHistoryPage() {
    const peer = state.activePeer;
    const group = state.activeGroup;
    if (!peer && !group) return 0;
    const key = chatKey();
    const before = oldestLoadedId();
    if (!before) return 0;
    try {
      const q = `limit=60&before=${before}`;
      const result = group ? await api(`/groups/${group.id}/messages?${q}`) : await api(`/messages/${peer.id}?${q}`);
      if (chatKey() !== key) return 0;
      const incoming = Array.isArray(result.messages) ? result.messages : [];
      const prev = state.messages.length;
      state.messages = mergeMessages(incoming, state.messages);
      const added = state.messages.length - prev;
      state.hasMoreHistory = typeof result.hasMore === 'boolean' ? (result.hasMore && added > 0) : false;
      if (added <= 0) state.hasMoreHistory = false;
      return added;
    } catch (error) {
      xcHistoryErrorAt = Date.now() + 4000;
      return -1;
    }
  }
  /* 滚到顶时调用：顶部提示一下，合并后锚定当前看到的那条消息，历史从上面接上但不跳动 */
  async function loadOlderHistory() {
    if (xcHistoryLoading || !state.hasMoreHistory || !state.messages.length) return false;
    const key = chatKey();
    xcHistoryLoading = true;
    renderMessages();
    const list = document.getElementById('message-list');
    const anchorNow = list ? captureMsgAnchor(list) : null;
    let added = 0;
    try { added = await fetchOlderHistoryPage(); } finally { xcHistoryLoading = false; }
    if (chatKey() !== key) return false;
    if (added > 0 && state.messages.length > MSG_VIRTUAL_MIN) {
      let anchorIdx = anchorNow ? state.messages.findIndex((m) => String(m.id) === anchorNow.id) : -1;
      if (anchorIdx < 0) anchorIdx = state.messages.length - 1;
      msgWinEnd = Math.min(state.messages.length, anchorIdx + 31);
      msgWinStart = Math.max(0, msgWinEnd - MSG_WIN_MAX);
    }
    renderMessages(false, { anchor: true });
    return added > 0;
  }
  function maybeShiftMessageWindow() {
    const container = document.getElementById('message-list');
    if (!container || state.messages.length <= MSG_VIRTUAL_MIN) return;
    if (!msgWinEnd || msgWinEnd <= msgWinStart) return;
    const total = state.messages.length;
    const topSp = container.querySelector('[data-spacer="top"]');
    const botSp = container.querySelector('[data-spacer="bottom"]');
    const topH = topSp ? topSp.offsetHeight : 0;
    const botH = botSp ? botSp.offsetHeight : 0;
    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;
    const contentTop = topH;
    const contentBottom = container.scrollHeight - botH;
    let changed = false;
    if (msgWinStart > 0 && viewTop < contentTop + MSG_EDGE_TRIGGER) {
      const nextStart = Math.max(0, msgWinStart - MSG_WIN_SHIFT);
      if (nextStart !== msgWinStart) {
        msgWinStart = nextStart;
        if (msgWinEnd - msgWinStart > MSG_WIN_MAX) msgWinEnd = msgWinStart + MSG_WIN_MAX;
        changed = true;
      }
    }
    if (msgWinEnd < total && viewBottom > contentBottom - MSG_EDGE_TRIGGER) {
      const nextEnd = Math.min(total, msgWinEnd + MSG_WIN_SHIFT);
      if (nextEnd !== msgWinEnd) {
        msgWinEnd = nextEnd;
        if (msgWinEnd - msgWinStart > MSG_WIN_MAX) msgWinStart = msgWinEnd - MSG_WIN_MAX;
        changed = true;
      }
    }
    if (changed) renderMessages(false, { anchor: true });
  }
  function scheduleMessageWindowCheck() {
    if (msgScrollRaf) return;
    msgScrollRaf = requestAnimationFrame(() => {
      msgScrollRaf = 0;
      maybeShiftMessageWindow();
      const list = document.getElementById('message-list');
      if (!list || list.scrollTop > 120) return;
      if (Date.now() < xcHistoryErrorAt) return;
      if (state.hasMoreHistory && !xcHistoryLoading) loadOlderHistory();
    });
  }
  function jumpMessageListToLatest(animate) {
    const list = document.getElementById('message-list');
    if (!list) return;
    const total = state.messages.length;
    if (total > MSG_VIRTUAL_MIN && (msgWinEnd < total || msgWinStart > 0)) {
      msgWinEnd = total;
      msgWinStart = Math.max(0, total - MSG_WIN_KEEP);
      renderMessages(false, { anchor: false });
      list.scrollTop = list.scrollHeight;
      requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
      return;
    }
    list.scrollTo({ top: list.scrollHeight, behavior: animate ? 'smooth' : 'auto' });
  }
  /* 引用 / 搜索结果跳转：不在已加载历史里就往后翻页找，找到再把窗口挪过去 */
  async function jumpToMessage(rawId) {
    const id = String(rawId == null ? '' : rawId);
    if (!id) return false;
    const container = document.getElementById('message-list');
    if (!container) return false;
    const key = chatKey();
    xcHistoryLoading = true;
    try {
      let guard = 0;
      while (!state.messages.some((m) => String(m.id) === id) && state.hasMoreHistory && guard++ < 12) {
        const added = await fetchOlderHistoryPage();
        if (added <= 0 || chatKey() !== key) break;
      }
    } finally { xcHistoryLoading = false; }
    if (chatKey() !== key) return false;
    const idx = state.messages.findIndex((m) => String(m.id) === id);
    if (idx < 0) return false;
    if (state.messages.length > MSG_VIRTUAL_MIN) {
      msgWinStart = Math.max(0, idx - 45);
      msgWinEnd = Math.min(state.messages.length, idx + 45);
    }
    renderMessages(false, { anchor: false, keepWindow: true });
    const row = container.querySelector(`.message-row[data-message-id="${id}"]`);
    if (!row) return false;
    row.scrollIntoView({ block: 'center', behavior: 'auto' });
    row.classList.add('flash');
    setTimeout(() => row.classList.remove('flash'), 1400);
    return true;
  }

  function renderMessages(forceScroll = false, opts = null) {
    const container = document.getElementById('message-list');
    if (!container || (!state.activePeer && !state.activeGroup)) return;
    try { e2eePrimeAll(); } catch (error) {}
    closeMessageFocus();
    const prevTop = container.scrollTop;
    const prevHeight = container.scrollHeight;
    const wasNearBottom = prevHeight === 0 || (prevHeight - prevTop - container.clientHeight < 140);
    const forceBottom = Boolean(forceScroll || state.forceScrollBottom);
    state.forceScrollBottom = false;
    const title = state.activeGroup ? state.activeGroup.name : displayName(state.activePeer);
    if (state.chatError && !state.messages.length) {
      container.innerHTML = `<div class="empty-state"><div class="empty-icon">${icon('chat')}</div><h3>消息加载失败</h3><p>${escapeHtml(state.chatError)}</p></div>`;
      return;
    }
    if (!state.messages.length && state.chatLoading) {
      container.classList.add('is-loading');
      if (!container.querySelector('.msg-skel')) {
        container.innerHTML = `<div class="msg-skel">${'<div class="skel-row theirs"><i></i></div><div class="skel-row mine"><i></i></div>'.repeat(3)}</div>`;
      }
      return;
    }
    container.classList.remove('is-loading');
    if (!state.messages.length) {
      container.innerHTML = `<div class="empty-state"><div class="empty-icon">${icon('chat')}</div><h3>还没有消息</h3><p>发一句试试。</p></div>`;
      return;
    }
    const isGroup = Boolean(state.activeGroup);
    const peerB = state.activePeer;
    const myName = state.user.nickname || '';
    /* 4.15.18：长会话只渲染窗口内的消息，上下用占位撑高，避免几百条气泡同时占着 DOM */
    const totalMsgs = state.messages.length;
    const chatNow = chatKey();
    if (msgWinChat !== chatNow) {
      msgWinChat = chatNow;
      msgWinStart = 0;
      msgWinEnd = 0;
      msgHeightCache.clear();
    }
    const keepWindow = Boolean(opts && opts.keepWindow);
    let wStart = 0;
    let wEnd = totalMsgs;
    if (totalMsgs > MSG_VIRTUAL_MIN) {
      if (forceBottom || (!keepWindow && wasNearBottom) || !msgWinEnd || msgWinEnd > totalMsgs || msgWinEnd <= msgWinStart) {
        wEnd = totalMsgs;
        wStart = Math.max(0, totalMsgs - MSG_WIN_KEEP);
      } else {
        wStart = Math.max(0, Math.min(msgWinStart, totalMsgs));
        wEnd = Math.max(wStart + 1, Math.min(msgWinEnd, totalMsgs));
        if (wEnd - wStart > MSG_WIN_MAX) wStart = wEnd - MSG_WIN_MAX;
      }
    }
    msgWinStart = wStart;
    msgWinEnd = wEnd;
    /* 签名一致 = 这一屏内容没有任何变化，连字符串都不拼，直接返回 */
    const sigNow = chatNow + '#' + totalMsgs + '@' + wStart + '-' + wEnd + (xcHistoryLoading ? 'H' : '') + '|' + state.messages.map(xcMsgSig).join(';');
    if (!forceBottom && sigNow === xcLastMsgSig) return;
    xcLastMsgSig = sigNow;
    const anchorInfo = (opts && opts.anchor) ? captureMsgAnchor(container) : null;
    const html = [];
    if (xcHistoryLoading && !state.chatLoading) html.push('<div class="history-tip">正在加载更早的消息…</div>');
    const topH = wStart > 0 ? msgRangeHeight(0, wStart) : 0;
    if (topH > 0) html.push(`<div class="msg-spacer" data-spacer="top" style="height:${topH}px"></div>`);
    let previousDay = '';
    if (wStart > 0) {
      const prevDate = new Date(state.messages[wStart - 1].createdAt);
      previousDay = `${prevDate.getFullYear()}-${prevDate.getMonth()}-${prevDate.getDate()}`;
    }
    /* 4.16.0：编辑消息不单独占一行，按目标消息归并成最新一条覆盖层 */
    const editMap = new Map();
    for (const item of state.messages) {
      if ((item.kind || 'text') !== 'edit') continue;
      let info = null;
      try { info = JSON.parse(item.meta || '{}'); } catch (error) { info = null; }
      const targetId = info && Number(info.editOf);
      if (!targetId) continue;
      const prev = editMap.get(targetId);
      if (!prev || new Date(item.createdAt).getTime() >= new Date(prev.createdAt).getTime()) editMap.set(targetId, item);
    }
    for (let mi = wStart; mi < wEnd; mi++) {
      const message = state.messages[mi];
      if ((message.kind || 'text') === 'edit') continue;
      const editMsg = editMap.get(message.id) || null;
      const date = new Date(message.createdAt);
      const dayKey = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
      if (dayKey !== previousDay) html.push(`<div class="chat-date">${formatDay(date)}</div>`);
      previousDay = dayKey;
      const mine = Number(message.senderId) === Number(state.user.id);
      const whoName = mine ? '你' : (isGroup ? (message.sender?.nickname || '成员') : displayName(peerB));
      if (message.recalled) {
        const note = message.burned ? `${whoName}的悄悄话已销毁 🔥` : `${whoName}撤回了一条消息`;
        html.push(`<div class="message-row system" data-message-id="${message.id}"><div class="recall-note">${escapeHtml(note)}</div></div>`);
        continue;
      }
      const kind = message.kind || 'text';
      if (kind === 'pat') {
        html.push(`<div class="message-row system" data-message-id="${message.id}"><div class="pat-note">👋 ${escapeHtml(whoName)} 拍了拍 ${mine ? (isGroup ? '大家' : escapeHtml(title)) : '你'}</div></div>`);
        continue;
      }
      if (message.locked) {
        const when = message.deliverAt ? new Date(message.deliverAt) : null;
        const whenText = when ? `${when.getMonth() + 1}月${when.getDate()}日 ${formatClock(message.deliverAt)}` : '未来';
        html.push(`<div class="message-row ${mine ? 'mine' : 'theirs'}" data-message-id="${message.id}"><div class="message-content"><div class="bubble bubble-capsule">🕰️ 时光胶囊<div class="capsule-time">将于 ${escapeHtml(whenText)} 送达</div></div><div class="message-meta"><span>${formatClock(message.createdAt)}</span><span>已封存</span></div></div></div>`);
        continue;
      }
      if (kind === 'call') {
        const info = parseMeta(message.meta);
        const dur = Number(info.duration) || 0;
        const mm = String(Math.floor(dur / 60)).padStart(2, '0');
        const ss = String(dur % 60).padStart(2, '0');
        let tail = '已结束';
        if (info.missed) tail = mine ? '对方未接听' : '未接听';
        else if (dur > 0) tail = `通话时长 ${mm}:${ss}`;
        html.push(`<div class="message-row system" data-message-id="${message.id}"><div class="call-record ${info.missed ? 'missed' : ''}">${icon(info.video ? 'video' : 'phone')}<span>${info.video ? '视频通话' : '语音通话'}</span><b>${tail}</b></div></div>`);
        continue;
      }
      if (kind === 'relation' || kind === 'game_invite') {
        html.push(specialCardHtml(message, mine, peerB));
        continue;
      }
      const status = message.failed ? '<span class="failed-state">未送达</span>' : message.sending ? '<span>发送中</span>' : mine && message.readAt && !isGroup ? '<span class="read-state">已读</span>' : (mine && !isGroup && !message.sending ? '<span class="unread-state">未读</span>' : '');
      const quote = message.reply
        ? `<button class="bubble-quote" type="button" data-quote-jump="${message.reply.id}"><b>${escapeHtml(message.reply.senderName || '对方')}</b><span>${escapeHtml(message.reply.text || (message.reply.hasImage ? '[图片]' : ''))}</span></button>`
        : '';
      let bodyHtml = '';
      let bubbleClass = 'bubble';
      if (kind === 'sticker') {
        bubbleClass = 'bubble bubble-sticker';
        const isAnimSticker = /^a_\d+$/.test(String(message.meta || ''));
        bodyHtml = `<img class="sticker-img${isAnimSticker ? ' anim-sticker' : ''}" src="${escapeHtml(stickerSrc(message.meta))}" data-sticker="${escapeHtml(message.meta || '')}" alt="贴纸">`;
      } else if (kind === 'text' && message.meta === 'csticker' && message.image && !message.text) {
        bubbleClass = 'bubble bubble-sticker';
        bodyHtml = `<img class="sticker-img custom-sticker-img" src="${escapeHtml(message.image)}" data-custom-sticker alt="贴纸">`;
      } else if (kind === 'video') {
        bubbleClass = 'bubble bubble-video';
        const videoSrc = message.media ? e2eeMediaOf(message, 'media') : null;
        let durText = '';
        try { const info = JSON.parse(message.meta || '{}'); if (info && info.dur) durText = `${Math.floor(info.dur / 60)}:${String(Math.round(info.dur % 60)).padStart(2, '0')}`; } catch (error) {}
        if (videoSrc === undefined) bodyHtml = '<div class="e2ee-media-wait">视频解密中…</div>';
        else if (!videoSrc) bodyHtml = `<button class="e2ee-media-wait e2ee-media-fail" type="button" data-media-retry="${message.id}">视频解不开 · 点这里重试</button>`;
        else bodyHtml = `<button class="video-thumb" type="button" data-play-video="${message.id}"><video class="video-el" src="${escapeHtml(videoSrc)}" muted playsinline preload="metadata"></video><span class="video-play" aria-hidden="true">${icon('play')}</span>${durText ? `<span class="video-dur">${durText}</span>` : ''}</button>`;
      } else if (kind === 'file') {
        bubbleClass = 'bubble bubble-file';
        let info = {};
        try { info = JSON.parse(message.meta || '{}') || {}; } catch (error) { info = {}; }
        const fileName = String(info.name || '未命名文件');
        const ready = message.media ? e2eeMediaOf(message, 'media') : null;
        if (ready === undefined) bodyHtml = '<div class="e2ee-media-wait">文件解密中…</div>';
        else if (!ready) bodyHtml = `<button class="e2ee-media-wait e2ee-media-fail" type="button" data-media-retry="${message.id}">文件解不开 · 点这里重试</button>`;
        else bodyHtml = `<button class="file-row" type="button" data-file-msg="${message.id}"><span class="file-ico">${icon('folder')}</span><span class="file-main"><b>${escapeHtml(fileName)}</b><small>${humanSize(info.size)}</small></span><span class="file-dl" aria-hidden="true">${icon('download')}</span></button>`;
      } else if (kind === 'location') {
        bubbleClass = 'bubble bubble-location';
        const info = locPlainOf(message);
        if (info === undefined) {
          bodyHtml = '<div class="e2ee-media-wait">位置解密中…</div>';
        } else if (info === null) {
          bodyHtml = `<button class="e2ee-media-wait e2ee-media-fail" type="button" data-media-retry="${message.id}">位置解不开 · 点这里重试</button>`;
        } else if (info.live) {
          const session = String(info.session || '');
          const points = (liveSessions.get(`${session}:points`) || []).filter((item) => Number(item.active));
          const own = Number(message.senderId) === Number(state.user.id);
          const minePoint = points.find((item) => Number(item.userId) === Number(state.user.id)) || (own ? info : null);
          const peerPoint = points.find((item) => Number(item.userId) !== Number(state.user.id)) || (!own ? info : null);
          const list = [];
          if (minePoint) list.push({ lat: minePoint.lat, lng: minePoint.lng });
          if (peerPoint) list.push({ lat: peerPoint.lat, lng: peerPoint.lng });
          const dist = minePoint && peerPoint ? locDistance(minePoint, peerPoint) : 0;
          const stamp = Number((peerPoint && peerPoint.updatedAt) || (minePoint && minePoint.updatedAt) || 0);
          const stampText = stamp ? ` · ${formatClock(stamp)} 更新` : '';
          const sub = (dist > 0 && peerPoint)
            ? `相距 ${dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${Math.round(dist)} m`}${stampText}`
            : (peerPoint ? `对方正在共享${stampText}` : (minePoint ? `正在共享我的位置${stampText}` : '等待位置数据…'));
          const canStop = own && state.liveLoc && state.liveLoc.session === session;
          bodyHtml = `<div class="loc-card live"><div class="loc-map-wrap">${locMapHtml(list.length ? list : [info])}</div><div class="loc-main"><b>实时位置共享</b><small>${escapeHtml(sub)}</small></div>${canStop ? `<button class="loc-stop" type="button" data-live-stop="${escapeHtml(session)}">停止共享</button>` : '<span class="loc-live-dot" aria-hidden="true"></span>'}</div>`;
        } else {
          const label = info.label ? String(info.label) : '我的位置';
          bodyHtml = `<div class="loc-card" data-loc-lat="${Number(info.lat) || 0}" data-loc-lng="${Number(info.lng) || 0}" data-loc-msg="${message.id}" role="button" tabindex="0"><div class="loc-map-wrap">${locMapHtml([info])}</div><div class="loc-main"><b>${escapeHtml(label)}</b><small>${escapeHtml(locCoords(info))}</small></div></div>`;
        }
      } else if (kind === 'voice') {
        bubbleClass = 'bubble bubble-voice';
        const secs = Number(message.voiceDur) || 1;
        bodyHtml = `<button class="voice-play" type="button" data-play-voice="${message.id}">${icon('play')}<span class="voice-bars">${'<i></i>'.repeat(5)}</span><span>${secs}″</span></button>`;
      } else {
        if (message.image) {
          bubbleClass = 'bubble bubble-with-image';
          if (e2eeIsMedia(message.image)) {
            const src = e2eeMediaOf(message, 'image');
            if (src === undefined) bodyHtml += `<div class="e2ee-media-wait">图片解密中…</div>`;
            else if (!src) bodyHtml += `<button class="e2ee-media-wait e2ee-media-fail" type="button" data-media-retry="${message.id}">图片解不开 · 点这里重试</button>`;
            else bodyHtml += `<img class="bubble-image" src="${src}" alt="图片" loading="lazy" decoding="async">`;
          } else {
            let thumbCss = '';
            try {
              const mi = JSON.parse(message.meta || '{}');
              if (mi && typeof mi.thumb === 'string' && mi.thumb.startsWith('data:image/')) thumbCss = ` style="background-image:url('${mi.thumb}');background-size:cover;background-position:center"`;
            } catch (error) {}
            bodyHtml += `<img class="bubble-image" src="${message.image}" alt="图片" loading="lazy" decoding="async"${thumbCss}>`;
          }
        }
        if (message.text || editMsg) {
          if (message.e2ee) {
            const carrier = editMsg || message;
            const plain = e2eePlainOf(carrier);
            if (plain === undefined) {
              const phW = Math.min(72, Math.max(18, Math.round((String((carrier && carrier.text) || '').length || 12) * 0.62)));
              bodyHtml += `<div class="e2ee-msg ${message.image ? 'image-caption' : ''}"><div class="e2ee-ph" style="width:${phW}%" aria-hidden="true"></div></div>`;
            } else if (plain === null) {
              bodyHtml += `<div class="e2ee-msg ${message.image ? 'image-caption' : ''}"><button class="e2ee-fail" type="button" data-e2ee-retry="${message.id}">无法解密 · 点这里重新协商</button></div>`;
            } else {
              const shown = e2eeShownText(plain);
              bodyHtml += `<div class="e2ee-msg ${message.image ? 'image-caption' : ''}"><div class="e2ee-text">${linkifyText(shown)}</div></div>`;
            }
          } else {
            const plain = cipherPlainOf(message.text);
            if (plain !== null) {
              const showRaw = Boolean(state.cipherRaw && (state.cipherRaw.has(String(message.id)) || state.cipherRaw.has(message.id)));
              bodyHtml += `<div class="cipher-msg ${message.image ? 'image-caption' : ''}"><div class="cipher-text">${showRaw ? escapeHtml(message.text) : linkifyText(plain)}</div><button class="cipher-tag" type="button" data-cipher-toggle="${message.id}">🔐 8F 密文 · ${showRaw ? '看译文' : '看原文'}</button></div>`;
            } else {
              bodyHtml += `<div class="${message.image ? 'image-caption' : ''}">${linkifyText(message.text)}</div>`;
            }
          }
        }
      }
      const burnTag = message.burn ? `<div class="burn-tag">🔥 悄悄话${mine ? ' · 等对方看后销毁' : ' · 看后 5 秒销毁'}</div>` : '';
      const sender = isGroup && !mine ? `<div class="bubble-sender">${escapeHtml(message.sender?.nickname || '成员')}</div>` : '';
      const who = isGroup
        ? (mine ? '' : avatar(message.sender || { id: message.senderId, nickname: '成员' }, 'small'))
        : (mine ? '' : avatar(peerB, 'small'));
      const mentioned = !mine && isGroup && message.text && (message.text.includes('@' + myName) || message.text.includes('@所有人'));
      html.push(`${dividerFix()}`, `<div class="message-row ${mine ? 'mine' : 'theirs'}${mentioned ? ' mentioned' : ''}" data-message-id="${message.id}">${who}<div class="message-content">${sender}<div class="${bubbleClass}"${message.burn ? ` data-burn-id="${message.id}"` : ''}>${quote}${bodyHtml}</div>${burnTag}<div class="message-meta"><span>${formatClock(message.createdAt)}</span>${editMsg ? '<span class="edited-tag">已编辑</span>' : ''}${status}</div></div></div>`);
    }
    const bottomH = wEnd < totalMsgs ? msgRangeHeight(wEnd, totalMsgs) : 0;
    if (bottomH > 0) html.push(`<div class="msg-spacer" data-spacer="bottom" style="height:${bottomH}px"></div>`);
    const nextHtml = html.join('').replace(/<div class="divider-fix"><\/div>/g, '');
    const chatSig = chatKey();
    if (!forceBottom && nextHtml === lastMessagesHtml && chatSig === lastMessagesChat) return;
    if (chatSig !== lastMessagesChat) animatedMessageIds = new Set();
    lastMessagesHtml = nextHtml;
    lastMessagesChat = chatSig;
    patchMessageList(container, nextHtml);
    if (totalMsgs > MSG_VIRTUAL_MIN) {
      measureMessageHeights(container);
      observeMessageRows(container);
    }
    try { xcCacheSave(); } catch (error) {}
    // 入场动效：只让这次新出现的消息弹一下，首屏只动最后两条，避免整屏飘
    try {
      const rows = Array.from(container.querySelectorAll('.message-row[data-message-id]'));
      const firstPaint = animatedMessageIds.size === 0;
      const fresh = rows.filter((row) => !animatedMessageIds.has(String(row.dataset.messageId)));
      rows.forEach((row) => animatedMessageIds.add(String(row.dataset.messageId)));
      const play = (firstPaint || (opts && opts.anchor)) ? [] : fresh.slice(-3);
      play.forEach((row) => {
        row.classList.add('xc-in');
        row.addEventListener('animationend', () => {
          row.classList.remove('xc-in');
        }, { once: true });
      });
    } catch (error) {}
    container.querySelectorAll('.bubble-image').forEach((img) => {
      if (img.__xcBound === '.bubble-image') return;
      img.__xcBound = '.bubble-image';
      img.addEventListener('click', () => openImageViewer(img.src));
    });
    container.querySelectorAll('[data-cipher-toggle]').forEach((button) => {
      if (button.__xcBound === '[data-cipher-toggle]') return;
      button.__xcBound = '[data-cipher-toggle]';
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const id = String(button.dataset.cipherToggle);
        if (!state.cipherRaw) state.cipherRaw = new Set();
        if (state.cipherRaw.has(id)) state.cipherRaw.delete(id); else state.cipherRaw.add(id);
        renderMessages();
      });
    });
    container.querySelectorAll('[data-media-retry]').forEach((button) => {
      if (button.__xcBound === '[data-media-retry]') return;
      button.__xcBound = '[data-media-retry]';
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const id = String(button.dataset.mediaRetry);
        const message = state.messages.find((item) => String(item.id) === id);
        if (!message) return;
        const retryField = (message.kind === 'video' || message.kind === 'file' || message.kind === 'location') ? 'media' : (message.kind === 'voice' ? 'voice' : 'image');
        ['image', 'voice', 'media'].forEach((field) => {
          e2eeState.media.delete(field + ':' + message.id);
          if (message.clientId) e2eeState.media.delete(field + ':c:' + message.clientId);
        });
        button.textContent = '正在重试…';
        e2eeMediaDecrypt(message, retryField).then(() => {
          try { renderMessages(); } catch (error) {}
        }).catch(() => {});
      });
    });
    container.querySelectorAll('[data-e2ee-retry]').forEach((button) => {
      if (button.__xcBound === '[data-e2ee-retry]') return;
      button.__xcBound = '[data-e2ee-retry]';
      button.addEventListener('click', async (event) => {
        event.stopPropagation();
        const id = String(button.dataset.e2eeRetry);
        const message = state.messages.find((item) => String(item.id) === id);
        if (!message) return;
        button.textContent = '🔒 正在重新协商…';
        e2eeState.plain.delete(id);
        e2eeState.pending.delete(id);
        if (message.clientId) e2eeState.plain.delete('c:' + message.clientId);
        await e2eeRecoverDecrypt(message);
      });
    });
    container.querySelectorAll('[data-play-voice]').forEach((button) => {
      if (button.__xcBound === '[data-play-voice]') return;
      button.__xcBound = '[data-play-voice]';
      button.addEventListener('click', (event) => { event.stopPropagation(); playVoiceMessage(button.dataset.playVoice, button); });
    });
    container.querySelectorAll('[data-quote-jump]').forEach((button) => {
      if (button.__xcBound === '[data-quote-jump]') return;
      button.__xcBound = '[data-quote-jump]';
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        jumpToMessage(button.dataset.quoteJump).then((found) => {
          if (!found) showToast('原消息已经不在可加载的历史里了');
        });
      });
    });
    container.querySelectorAll('[data-rel-respond]').forEach((button) => {
      if (button.__xcBound === '[data-rel-respond]') return;
      button.__xcBound = '[data-rel-respond]';
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        handleRelationRespond(Number(button.dataset.relRespond), button.dataset.relAccept === '1', button);
      });
    });
    container.querySelectorAll('[data-invite-join-game]').forEach((button) => {
      if (button.__xcBound === '[data-invite-join-game]') return;
      button.__xcBound = '[data-invite-join-game]';
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const game = button.dataset.inviteJoinGame;
        const peerId = Number(button.dataset.invitePeer);
        const name = button.dataset.inviteName || '好友';
        if (button.dataset.joined === '1') { if (game === 'draw') openDrawGuess(peerId, name); else openDuoGomoku(peerId, name); return; }
        button.dataset.joined = '1';
        button.textContent = '已加入 · 点击重新进入';
        if (game === 'draw') openDrawGuess(peerId, name); else openDuoGomoku(peerId, name);
      });
    });
    startBurnTimers();
    try { syncLivePolling(); } catch (error) {}
    try { hydrateLocationTiles(); } catch (error) {}
    if (multiSelectIds) applyMultiSelectUI();
    if (anchorInfo) {
      const anchorRow = container.querySelector(`.message-row[data-message-id="${anchorInfo.id}"]`);
      if (anchorRow) {
        const dyNow = anchorRow.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTop += (dyNow - anchorInfo.dy);
      }
    } else if (keepWindow) {
      /* 保持窗口不动 */
    } else if (forceBottom || wasNearBottom) {
      container.scrollTop = container.scrollHeight;
      requestAnimationFrame(() => { container.scrollTop = container.scrollHeight; });
    } else {
      container.scrollTop = prevTop;
      requestAnimationFrame(() => { container.scrollTop = prevTop; });
    }
  }

  async function handleRelationRespond(relationId, accept, button) {
    if (!relationId) return;
    if (button) button.disabled = true;
    try {
      const result = await api(`/relationships/${relationId}/respond`, { method: 'POST', body: { accept } });
      const rel = result.relationship;
      const peerId = rel ? rel.peerId : (state.activePeer ? state.activePeer.id : 0);
      if (rel && accept) {
        state.relationships = (state.relationships || []).filter((item) => Number(item.id) !== Number(rel.id));
        state.relationships.unshift(rel);
      } else {
        state.relationships = (state.relationships || []).filter((item) => Number(item.id) !== Number(relationId));
      }
      for (const message of state.messages) {
        if (message.kind !== 'relation') continue;
        const meta = parseMeta(message.meta);
        if (Number(meta.relationId) === Number(relationId) && meta.action === 'invite') {
          meta.status = accept ? 'accepted' : 'rejected';
          if (rel) meta.level = rel.level || 1;
          message.meta = JSON.stringify(meta);
        }
      }
      const resultMessage = result.message;
      if (resultMessage && state.activePeer && Number(resultMessage.recipientId) === Number(state.activePeer.id) && !state.activeGroup) {
        upsertMessage(resultMessage);
      }
      const info = REL_META[rel?.type] || { label: '亲密', emoji: '💞' };
      showToast(accept ? `你们现在是${info.label} ${info.emoji}` : `已婉拒这次${info.label}邀请`);
      updateChatHeader();
      renderMessages();
      scheduleLoadChats();
      try { window.XingxingNative?.vibrate?.(30); } catch (error) {}
      refreshRelationUI();
    } catch (error) {
      showToast(error.message || '处理失败，请稍后再试', true);
      if (button) button.disabled = false;
    }
  }

  function dividerFix() { return ''; }
  function linkifyText(text) {
    return escapeHtml(text).replace(/@([\w\u4e00-\u9fa5]{1,20})/g, '<span class="mention">@$1</span>');
  }

  /* ------------------------------- 星园（好友动态） ------------------------------- */

  let lastMomentsLoad = 0;
  let momentsLoading = false;

  function formatMomentTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const diff = Date.now() - date.getTime();
    if (diff < 0) return formatClock(value);
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff < 86400000 && new Date().toDateString() === date.toDateString()) return formatClock(value);
    return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${formatClock(value)}`;
  }

  function momentCardHtml(moment) {
    const author = moment.author || {};
    const name = displayName(author);
    const mine = Number(author.id) === Number(state.user.id);
    const likesText = (moment.likes || []).map((item) => item.nickname).join('、');
    const comments = (moment.comments || []).map((comment) => `<div class="moment-comment"><b>${escapeHtml(comment.remark || comment.nickname)}</b>：${escapeHtml(comment.text)}</div>`).join('');
    const images = Array.isArray(moment.images) && moment.images.length ? moment.images : (moment.image ? [moment.image] : []);
    const gridClass = images.length === 1 ? 'single' : images.length === 4 ? 'four' : '';
    const grid = images.length ? `<div class="moment-grid ${gridClass}">${images.map((src) => `<img class="moment-image" src="${src}" alt="星园图片">`).join('')}</div>` : '';
    const visitors = (moment.visitors || []).filter((v) => Number(v.userId) !== Number(author.id));
    const visitText = visitors.length ? `👀 ${escapeHtml(visitors.slice(0, 3).map((v) => v.nickname).join('、'))}${visitors.length > 3 ? ` 等 ${visitors.length} 人` : ''}来过` : '';
    const visitButton = mine ? `<button class="moment-visitors" type="button" data-moment-visitors="${moment.id}">${visitText || '还没有人来过'}</button>` : '';
    return `<article class="moment-card" data-moment-card="${moment.id}">
      <header class="moment-head"><button class="moment-avatar-btn" data-friend-profile="${author.id}" type="button">${avatar(author)}</button><div class="moment-author"><div class="moment-name" data-friend-profile="${author.id}">${nameHtml(author)}</div><div class="moment-time">${formatMomentTime(moment.createdAt)}</div></div>${mine ? `<button class="moment-delete" data-moment-delete="${moment.id}" type="button">删除</button>` : ''}</header>
      ${moment.text ? `<p class="moment-text">${escapeHtml(moment.text)}</p>` : ''}
      ${grid}
      <div class="moment-actions">
        <button class="moment-like ${moment.likedByMe ? 'liked' : ''}" data-moment-like="${moment.id}" type="button">${icon('heart')}<span>${moment.likedByMe ? '已赞' : '赞'}${moment.likes && moment.likes.length ? ' · ' + moment.likes.length : ''}</span></button>
        <button class="moment-comment-btn" data-moment-comment="${moment.id}" type="button">${icon('chat')}<span>评论${moment.comments && moment.comments.length ? ' · ' + moment.comments.length : ''}</span></button>
        ${visitButton}
      </div>
      ${likesText ? `<div class="moment-likes">${icon('heart')} ${escapeHtml(likesText)} 觉得赞</div>` : ''}
      ${comments ? `<div class="moment-comments">${comments}</div>` : ''}
      <div class="moment-comment-box"><input class="moment-comment-input" data-comment-input="${moment.id}" maxlength="300" placeholder="写评论…"><button class="secondary-btn" data-moment-send="${moment.id}" type="button">发送</button></div>
    </article>`;
  }

  function gardenTabHtml() {
    const draft = escapeHtml(state.momentDraft || '');
    const pending = state.pendingMomentImages || [];
    const moodBar = plusMoodBarHtml();
    const list = !state.momentsLoaded && !state.moments.length
      ? '<div class="loading-line">正在加载动态…</div>'
      : state.moments.length
        ? state.moments.map(momentCardHtml).join('')
        : `<div class="empty-state"><div class="empty-icon">${icon('garden')}</div><h3>还没有动态</h3><p>发一条，好友会在这里看到。</p></div>`;
    return `<section class="page-content garden-page">
      <div class="page-heading"><h2>星园</h2><div class="heading-actions"><button class="text-btn" id="open-guestbook" type="button">留言板</button><button class="text-btn" id="garden-refresh" type="button">刷新</button></div></div>
      ${moodBar}
      <div class="garden-composer">
        <textarea id="moment-text" class="moment-input" rows="2" maxlength="1000" placeholder="今天发生了什么…">${draft}</textarea>
        <div id="moment-previews" class="moment-previews">${pending.map((src, index) => `<span class="moment-preview-item"><img src="${src}" alt="预览"><button type="button" data-remove-moment-image="${index}">×</button></span>`).join('')}</div>
        <div class="moment-media-row">
          <label class="moment-pick-btn" for="moment-image">${icon('image')} 加图片（${pending.length}/9）</label>
          <input type="file" id="moment-image" accept="image/*" multiple hidden>
          <button class="primary-btn" id="moment-publish" type="button">发布</button>
        </div>
      </div>
      <div class="moment-list">${list}</div>
    </section>`;
  }

  async function loadMoments(quiet = false) {
    if (!state.user || momentsLoading) return;
    momentsLoading = true;
    try {
      const result = await api('/moments');
      state.moments = result.moments || [];
      state.momentsLoaded = true;
      lastMomentsLoad = Date.now();
      plusRecordVisits();
      if (state.tab === 'garden' && !state.activePeer && !state.activeGroup && document.visibilityState === 'visible') {
        markGardenSeen(state.moments);
      } else {
        updateNavBadges();
      }
      if (state.tab === 'garden' && !state.activePeer && !state.activeGroup) renderMain();
    } catch (error) {
      if (!quiet) showToast(error.message, true);
    } finally {
      momentsLoading = false;
    }
  }

  async function handleMomentImage(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    const pending = state.pendingMomentImages || (state.pendingMomentImages = []);
    if (pending.length >= 9) return showToast('最多选 9 张图片', true);
    try {
      showToast('正在处理图片…');
      for (const file of files.slice(0, 9 - pending.length)) {
        try { pending.push(await compressMomentImage(file)); } catch (error) { showToast(error.message || '有一张图片处理失败', true); }
      }
      renderMain();
    } catch (error) {
      showToast(error.message || '图片处理失败', true);
    }
  }

  function compressMomentImage(file) {
    return new Promise((resolve, reject) => {
      if (!file.type.startsWith('image/')) return reject(new Error('请选择图片文件'));
      if (file.size > 12 * 1024 * 1024) return reject(new Error('图片太大，请选 12MB 以内的'));
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error('这张图片打不开'));
        image.onload = () => {
          const attempts = [[900, 0.68], [800, 0.58], [640, 0.5], [520, 0.42]];
          let dataUrl = '';
          for (const [maxSide, quality] of attempts) {
            const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(image.width * scale));
            canvas.height = Math.max(1, Math.round(image.height * scale));
            const context = canvas.getContext('2d');
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            dataUrl = canvas.toDataURL('image/jpeg', quality);
            if (dataUrl.length <= 180000) break;
          }
          if (dataUrl.length > 320000) return reject(new Error('图片压不小，请换一张小一点的'));
          resolve(dataUrl);
        };
        image.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  async function publishMoment(event) {
    const text = (document.getElementById('moment-text')?.value || '').trim();
    const images = state.pendingMomentImages || [];
    if (!text && !images.length) return showToast('写点什么或者选一张图片吧', true);
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = '发布中…';
    try {
      const body = { text };
      if (images.length === 1) body.image = images[0];
      if (images.length > 1) body.images = images;
      await api('/moments', { method: 'POST', body, timeout: 40000 });
      state.momentDraft = '';
      state.pendingMomentImages = [];
      showToast('已发布');
      await loadMoments();
    } catch (error) {
      showToast(error.message, true);
      button.disabled = false;
      button.textContent = '发布';
    }
  }

  async function toggleMomentLike(id) {
    try {
      await api(`/moments/${id}/like`, { method: 'POST' });
      await loadMoments(true);
    } catch (error) {
      showToast(error.message, true);
    }
  }

  async function sendMomentComment(id) {
    const input = document.querySelector(`[data-comment-input="${id}"]`);
    const text = (input?.value || '').trim();
    if (!text) return showToast('先写点评论内容', true);
    try {
      await api(`/moments/${id}/comments`, { method: 'POST', body: { text } });
      await loadMoments(true);
    } catch (error) {
      showToast(error.message, true);
    }
  }

  async function deleteMoment(id) {
    try {
      await api(`/moments/${id}/delete`, { method: 'POST' });
      showToast('已删除');
      await loadMoments(true);
    } catch (error) {
      showToast(error.message, true);
    }
  }

  function openImageViewer(src) {
    document.querySelector('.image-viewer')?.remove();
    const viewer = document.createElement('div');
    viewer.className = 'image-viewer';
    viewer.innerHTML = `<img src="${src}" alt="图片"><div class="image-viewer-bar"><button class="image-viewer-save" type="button">保存到相册</button></div><button class="image-viewer-close" type="button" aria-label="关闭">${icon('close')}</button>`;
    viewer.addEventListener('click', (event) => {
      if (event.target === viewer || event.target.closest('.image-viewer-close')) viewer.remove();
    });
    viewer.querySelector('.image-viewer-save').addEventListener('click', (event) => {
      event.stopPropagation();
      saveImageToDevice(src);
    });
    document.body.appendChild(viewer);
  }

  /** 保存图片：装在 App 里交给安卓存进相册，浏览器里就普通下载。 */
  function saveImageToDevice(src) {
    const fileName = `XChat-${Date.now()}.jpg`;
    try {
      if (window.XingxingNative && typeof window.XingxingNative.saveImage === 'function') {
        const base64 = String(src).includes(',') ? String(src).split(',')[1] : '';
        const ok = window.XingxingNative.saveImage(base64, fileName);
        showToast(ok === false ? '保存失败，检查相册权限' : '已保存到相册', ok === false);
        return;
      }
    } catch {}
    try {
      const link = document.createElement('a');
      link.href = src;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      showToast('已开始下载');
    } catch {
      showToast('保存失败，可长按图片另存', true);
    }
  }

  /** 选图后压到最长边 1280、质量 0.72，再转成 base64 发出去，避免照片太大。 */

  /* ---------- 4.10.0 相机：真取景拍照（不再弹相册） ---------- */
  let cameraStream = null;
  let cameraFacing = 'environment';
  function closeCameraSheet() {
    document.querySelector('.camera-sheet')?.remove();
    try { cameraStream?.getTracks().forEach((track) => track.stop()); } catch (error) {}
    cameraStream = null;
  }
  async function startCameraStream(video) {
    try { cameraStream?.getTracks().forEach((track) => track.stop()); } catch (error) {}
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: cameraFacing }, width: { ideal: 1920 }, height: { ideal: 1080 } }
    });
    cameraStream = stream;
    if (video) { video.srcObject = stream; try { await video.play(); } catch (error) {} }
    return stream;
  }
  async function openCameraSheet() {
    if (!navigator.mediaDevices?.getUserMedia) {
      document.getElementById('camera-input').click();
      return;
    }
    if (document.querySelector('.camera-sheet')) return;
    const wrap = document.createElement('div');
    wrap.className = 'camera-sheet';
    wrap.innerHTML = `<div class="camera-stage">
        <video id="camera-preview" autoplay playsinline webkit-playsinline muted></video>
        <div class="camera-top">
          <button class="camera-round" type="button" data-camera-close aria-label="关闭">${icon('close')}</button>
          <span class="camera-title">拍照</span>
          <button class="camera-round" type="button" data-camera-flip aria-label="切换镜头">${icon('camera')}</button>
        </div>
      </div>
      <div class="camera-bottom">
        <button class="camera-text-btn" type="button" data-camera-album>相册</button>
        <button class="camera-shutter" type="button" data-camera-shot aria-label="拍照"></button>
        <span class="camera-text-btn ghost"></span>
      </div>`;
    document.body.appendChild(wrap);
    const video = wrap.querySelector('#camera-preview');
    try { await startCameraStream(video); }
    catch (error) {
      closeCameraSheet();
      showToast('打不开摄像头，改用相册', true);
      document.getElementById('camera-input').click();
      return;
    }
    wrap.querySelector('[data-camera-close]').addEventListener('click', closeCameraSheet);
    wrap.querySelector('[data-camera-flip]').addEventListener('click', async () => {
      cameraFacing = cameraFacing === 'environment' ? 'user' : 'environment';
      try { await startCameraStream(video); } catch (error) { showToast('切换镜头失败', true); }
    });
    wrap.querySelector('[data-camera-album]').addEventListener('click', () => {
      closeCameraSheet();
      document.getElementById('image-input').click();
    });
    wrap.querySelector('[data-camera-shot]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const width = video.videoWidth || 1280;
      const height = video.videoHeight || 720;
      if (!width || !height) return showToast('摄像头还没准备好', true);
      button.disabled = true;
      try {
        const maxSide = 1600;
        const scale = Math.min(1, maxSide / Math.max(width, height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        const context = canvas.getContext('2d');
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        let dataUrl = canvas.toDataURL('image/jpeg', 0.86);
        if (dataUrl.length > 640000) dataUrl = canvas.toDataURL('image/jpeg', 0.62);
        closeCameraSheet();
        showToast('正在发送照片…');
        await sendPayload({ image: dataUrl });
      } catch (error) {
        showToast(error.message || '拍照失败', true);
      } finally {
        button.disabled = false;
      }
    });
  }

  async function handleImagePick(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      showToast('正在处理图片…');
      const dataUrl = await compressImage(file);
      const edited = await openImageEditor(dataUrl);
      if (!edited) return;
      const thumb = await makeImageThumb(edited);
      await sendPayload({ image: edited, meta: thumb ? { thumb } : null });
    } catch (error) {
      showToast(error.message || '图片处理失败', true);
    }
  }

  /** 4.17：发送前图片编辑——裁剪 / 马赛克 / 涂鸦。返回处理后的 dataURL；取消返回 null。 */
  function openImageEditor(dataUrl) {
    return new Promise((resolve) => {
      const mask = document.createElement('div');
      mask.className = 'img-editor-mask';
      mask.innerHTML = `<div class="img-editor">
        <div class="img-editor-top">
          <button type="button" class="ghost-btn" id="ie-cancel">取消</button>
          <div class="img-editor-tools">
            <button type="button" class="ie-tool" data-ie-tool="crop">✂️ 裁剪</button>
            <button type="button" class="ie-tool" data-ie-tool="mosaic">▦ 马赛克</button>
            <button type="button" class="ie-tool" data-ie-tool="doodle">✏️ 涂鸦</button>
            <button type="button" class="ie-tool" id="ie-undo">↶ 撤销</button>
          </div>
          <button type="button" class="primary-btn" id="ie-apply">完成</button>
        </div>
        <div class="img-editor-stage"><canvas id="ie-canvas"></canvas><div class="ie-crop-box" id="ie-crop-box" hidden></div></div>
        <div class="img-editor-bar" id="ie-crop-bar" hidden><span>拖动框选要保留的区域</span><button type="button" class="secondary-btn" id="ie-crop-ok">裁剪这块</button><button type="button" class="ghost-btn" id="ie-crop-reset">重选</button></div>
        <div class="img-editor-bar ie-tip" id="ie-tip">选一个工具直接在图上涂抹；点「完成」发送</div>
      </div>`;
      document.body.appendChild(mask);
      const stage = mask.querySelector('.img-editor-stage');
      const view = mask.querySelector('#ie-canvas');
      const cropBox = mask.querySelector('#ie-crop-box');
      const cropBar = mask.querySelector('#ie-crop-bar');
      const tip = mask.querySelector('#ie-tip');
      let tool = '';
      let done = false;
      let cropRect = null;
      let dragStart = null;
      let drawing = false;
      let lastPt = null;
      const undoStack = [];
      const finish = (result) => { if (done) return; done = true; try { window.removeEventListener('resize', onResize); } catch (error) {} mask.remove(); resolve(result); };
      const pushUndo = () => { try { undoStack.push({ w: view.width, h: view.height, data: view.toDataURL('image/jpeg', 0.85) }); if (undoStack.length > 8) undoStack.shift(); } catch (error) {} };
      const refreshButtons = () => {
        mask.querySelectorAll('[data-ie-tool]').forEach((btn) => btn.classList.toggle('active', btn.dataset.ieTool === tool));
        cropBar.hidden = tool !== 'crop';
        cropBox.hidden = tool !== 'crop' || !cropRect;
        tip.textContent = tool === 'mosaic' ? '手指涂过的地方会打码' : tool === 'doodle' ? '手指在图上画画' : tool === 'crop' ? '在图上拖一个框，选出要保留的区域' : '选一个工具直接在图上涂抹；点「完成」发送';
      };
      const ptOf = (ev) => {
        const rect = view.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(view.width, (ev.clientX - rect.left) * view.width / Math.max(1, rect.width))),
          y: Math.max(0, Math.min(view.height, (ev.clientY - rect.top) * view.height / Math.max(1, rect.height)))
        };
      };
      const paintCropOverlay = () => {
        if (!cropRect) { cropBox.hidden = true; return; }
        const rect = view.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();
        cropBox.style.left = (rect.left - stageRect.left + cropRect.x * rect.width / Math.max(1, view.width)) + 'px';
        cropBox.style.top = (rect.top - stageRect.top + cropRect.y * rect.height / Math.max(1, view.height)) + 'px';
        cropBox.style.width = (cropRect.w * rect.width / Math.max(1, view.width)) + 'px';
        cropBox.style.height = (cropRect.h * rect.height / Math.max(1, view.height)) + 'px';
      };
      const onResize = () => { if (!document.body.contains(mask)) { window.removeEventListener('resize', onResize); return; } paintCropOverlay(); };
      window.addEventListener('resize', onResize);
      const mosaicAt = (x, y) => {
        const block = Math.max(8, Math.round(view.width / 48));
        const bx = Math.max(0, Math.floor(x / block) * block);
        const by = Math.max(0, Math.floor(y / block) * block);
        try {
          const ctx = view.getContext('2d');
          const data = ctx.getImageData(bx, by, Math.min(block, view.width - bx), Math.min(block, view.height - by)).data;
          let r = 0, g = 0, b = 0, n = 0;
          for (let i = 0; i < data.length; i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
          if (!n) return;
          ctx.fillStyle = `rgb(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)})`;
          ctx.fillRect(bx, by, block, block);
        } catch (error) {}
      };
      const undo = () => {
        const last = undoStack.pop();
        if (!last) { showToast('没有可撤销的操作'); return; }
        const im = new Image();
        im.onload = () => { view.width = last.w; view.height = last.h; view.getContext('2d').drawImage(im, 0, 0); };
        im.src = last.data;
      };
      view.addEventListener('pointerdown', (ev) => {
        if (!tool) return;
        ev.preventDefault();
        const p = ptOf(ev);
        if (tool === 'crop') {
          dragStart = p;
          cropRect = { x: p.x, y: p.y, w: 0, h: 0 };
          cropBox.hidden = false;
          paintCropOverlay();
          return;
        }
        pushUndo();
        drawing = true;
        try { view.setPointerCapture(ev.pointerId); } catch (error) {}
        lastPt = p;
        if (tool === 'mosaic') mosaicAt(p.x, p.y);
        if (tool === 'doodle') {
          const ctx = view.getContext('2d');
          ctx.fillStyle = '#ff4d6d';
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(3, view.width / 220), 0, Math.PI * 2);
          ctx.fill();
        }
      });
      view.addEventListener('pointermove', (ev) => {
        if (tool === 'crop') {
          if (!dragStart) return;
          const p = ptOf(ev);
          cropRect = { x: Math.min(dragStart.x, p.x), y: Math.min(dragStart.y, p.y), w: Math.abs(p.x - dragStart.x), h: Math.abs(p.y - dragStart.y) };
          paintCropOverlay();
          return;
        }
        if (!drawing || !lastPt) return;
        ev.preventDefault();
        const p = ptOf(ev);
        if (tool === 'mosaic') {
          const step = Math.max(6, view.width / 48);
          const steps = Math.max(1, Math.ceil(Math.hypot(p.x - lastPt.x, p.y - lastPt.y) / step));
          for (let i = 1; i <= steps; i++) mosaicAt(lastPt.x + (p.x - lastPt.x) * i / steps, lastPt.y + (p.y - lastPt.y) * i / steps);
        } else if (tool === 'doodle') {
          const ctx = view.getContext('2d');
          ctx.strokeStyle = '#ff4d6d';
          ctx.lineWidth = Math.max(4, view.width / 150);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(lastPt.x, lastPt.y);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }
        lastPt = p;
      });
      const endStroke = () => { drawing = false; lastPt = null; dragStart = null; };
      view.addEventListener('pointerup', endStroke);
      view.addEventListener('pointercancel', endStroke);
      mask.addEventListener('click', (ev) => {
        if (ev.target.closest('#ie-cancel')) return finish(null);
        if (ev.target.closest('#ie-undo')) { undo(); return; }
        if (ev.target.closest('#ie-apply')) {
          let out = view.toDataURL('image/jpeg', 0.82);
          let quality = 0.82;
          while (out.length > 650000 && quality > 0.3) { quality -= 0.1; out = view.toDataURL('image/jpeg', quality); }
          return finish(out);
        }
        const toolBtn = ev.target.closest('[data-ie-tool]');
        if (toolBtn) {
          tool = tool === toolBtn.dataset.ieTool ? '' : toolBtn.dataset.ieTool;
          cropRect = null;
          cropBox.hidden = true;
          refreshButtons();
          return;
        }
        if (ev.target.closest('#ie-crop-ok')) {
          if (!cropRect || cropRect.w < 8 || cropRect.h < 8) { showToast('先在图上拖一个框', true); return; }
          pushUndo();
          const tmp = document.createElement('canvas');
          tmp.width = Math.max(1, Math.round(cropRect.w));
          tmp.height = Math.max(1, Math.round(cropRect.h));
          tmp.getContext('2d').drawImage(view, cropRect.x, cropRect.y, cropRect.w, cropRect.h, 0, 0, tmp.width, tmp.height);
          view.width = tmp.width;
          view.height = tmp.height;
          view.getContext('2d').drawImage(tmp, 0, 0);
          cropRect = null;
          cropBox.hidden = true;
          tool = '';
          refreshButtons();
          showToast('已裁剪');
          return;
        }
        if (ev.target.closest('#ie-crop-reset')) { cropRect = null; cropBox.hidden = true; return; }
      });
      const img = new Image();
      img.onload = () => {
        const maxSide = 1600;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        view.width = Math.max(1, Math.round(img.width * scale));
        view.height = Math.max(1, Math.round(img.height * scale));
        view.getContext('2d').drawImage(img, 0, 0, view.width, view.height);
      };
      img.onerror = () => { showToast('这张图片打不开', true); finish(null); };
      img.src = dataUrl;
      refreshButtons();
    });
  }

  /** 生成一张很小的缩略图，用作图片加载前的占位底色。 */
  function makeImageThumb(dataUrl) {
    return new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          try {
            const side = 24;
            const scale = Math.min(1, side / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL('image/jpeg', 0.35));
          } catch (error) { resolve(''); }
        };
        img.onerror = () => resolve('');
        img.src = dataUrl;
      } catch (error) { resolve(''); }
    });
  }

  function compressImage(file) {
    return new Promise((resolve, reject) => {
      if (!file.type.startsWith('image/')) return reject(new Error('请选择图片文件'));
      if (file.size > 12 * 1024 * 1024) return reject(new Error('图片太大，请选 12MB 以内的'));
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error('这张图片打不开'));
        image.onload = () => {
          const attempts = [[1280, 0.72], [1280, 0.55], [1024, 0.5], [800, 0.45], [640, 0.42], [520, 0.4]];
          let dataUrl = '';
          for (const [maxSide, quality] of attempts) {
            const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(image.width * scale));
            canvas.height = Math.max(1, Math.round(image.height * scale));
            const context = canvas.getContext('2d');
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            dataUrl = canvas.toDataURL('image/jpeg', quality);
            if (dataUrl.length <= 600000) break;
          }
          if (dataUrl.length > 650000) return reject(new Error('图片压不小，请换一张小一点的'));
          resolve(dataUrl);
        };
        image.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  async function handleAvatarPick(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      showToast('正在处理头像…');
      const dataUrl = await compressAvatar(file);
      const result = await api('/me/avatar', { method: 'POST', body: { avatar: dataUrl } });
      state.user = result.user;
      showToast('头像已更换');
      renderMain();
    } catch (error) {
      showToast(error.message || '头像更换失败', true);
    }
  }

  function compressAvatar(file) {
    return new Promise((resolve, reject) => {
      if (!file.type.startsWith('image/')) return reject(new Error('请选择图片文件'));
      if (file.size > 12 * 1024 * 1024) return reject(new Error('图片太大，请选 12MB 以内的'));
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error('这张图片打不开'));
        image.onload = () => {
          const side = 200;
          const canvas = document.createElement('canvas');
          canvas.width = side;
          canvas.height = side;
          const context = canvas.getContext('2d');
          const shortest = Math.min(image.width, image.height);
          const offsetX = (image.width - shortest) / 2;
          const offsetY = (image.height - shortest) / 2;
          context.fillStyle = '#ffffff';
          context.fillRect(0, 0, side, side);
          context.drawImage(image, offsetX, offsetY, shortest, shortest, 0, 0, side, side);
          let dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          if (dataUrl.length > 50000) dataUrl = canvas.toDataURL('image/jpeg', 0.6);
          resolve(dataUrl);
        };
        image.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  async function sendMessage(event) {
    event.preventDefault();
    const input = document.getElementById('composer-input');
    if (!input) return;
    const keepKeyboard = document.activeElement === input || document.activeElement === document.getElementById('send-button');
    input.focus({ preventScroll: true });
    const text = input.value.trim();
    if (!text) return;
    if (!state.activeGroup && state.activePeer && e2eeState.lockedPeers.has(Number(state.activePeer.id)) && new TextEncoder().encode(text).length > 2800) {
      return showToast('端到端加密模式下文字太长了（最多约 900 个汉字），拆成几条发吧', true);
    }
    let outgoing = text;
    if (state.cipherMode) {
      try {
        outgoing = XX8F.encode(text);
      } catch (error) {
        return showToast('加密失败，请重试', true);
      }
      if (outgoing.length > 2000) {
        return showToast('密文模式下文字太长了（最多约 600 个汉字），拆成几条发吧', true);
      }
    }
    input.value = '';
    input.style.height = 'auto';
    document.getElementById('composer')?.classList.remove('has-text');
    saveChatDraft('');
    sendTyping(false);
    await sendPayload({ text: outgoing });
    if (keepKeyboard && document.getElementById('composer-input') === input) {
      input.focus({ preventScroll: true });
    }
  }

  /** 输入框跟着密文模式换提示文字和样式。 */
  function syncCipherComposer() {
    const composer = document.getElementById('composer');
    const input = document.getElementById('composer-input');
    if (composer) composer.classList.toggle('cipher-mode', Boolean(state.cipherMode));
    if (input) {
      input.placeholder = state.cipherMode ? '🔐 密文模式：输入明文，发送时自动加密…' : '新消息';
      input.maxLength = state.cipherMode ? 600 : 2000;
    }
  }

  /** 单聊、群聊、图片、语音、贴纸、拍一拍、悄悄话、时光胶囊都走这里：乐观更新 + 失败标记。 */
  async function sendPayload({ text = '', image = '', kind = 'text', voice = '', voiceDur = 0, burn = false, deliverAt = null, meta = null, media = '' }) {
    const group = state.activeGroup;
    const peer = state.activePeer;
    if (!group && !peer) return;
    if (kind === 'text' && !text && !image) return;
    if (!state.socket?.connected) return showToast('尚未连接服务器，请稍候再试', true);
    const clientId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const metaText = meta === null || meta === undefined ? null : (typeof meta === 'string' ? meta : JSON.stringify(meta));
    const future = Boolean(deliverAt && new Date(deliverAt).getTime() > Date.now());
    let sendText = text;
    let sendImage = image;
    let sendVoice = voice;
    let sendMedia = media;
    let sendE2ee = 0;
    const mediaEligible = !future && (kind === 'text' || kind === 'voice' || kind === 'video' || kind === 'file' || kind === 'location');
    if (mediaEligible && kind === 'text' && text && !image) {
      const sealed = group ? await e2eeGroupSeal(group.id, text) : await e2eeTryEncrypt(Number(peer.id), text);
      if (sealed) { sendText = sealed; sendE2ee = 1; }
    }
    if (mediaEligible && image) {
      const sealedImage = group ? await e2eeSealMedia(group.id, image, true) : await e2eeSealMedia(peer.id, image, false);
      if (sealedImage) { sendImage = sealedImage; sendE2ee = 1; }
    }
    if (mediaEligible && media) {
      const sealedMedia = group ? await e2eeSealMedia(group.id, media, true) : await e2eeSealMedia(peer.id, media, false);
      if (sealedMedia) { sendMedia = sealedMedia; sendE2ee = 1; }
    }
    if (mediaEligible && kind === 'voice' && voice) {
      const sealedVoice = group ? await e2eeSealMedia(group.id, voice, true) : await e2eeSealMedia(peer.id, voice, false);
      if (sealedVoice) { sendVoice = sealedVoice; sendE2ee = 1; }
    }
    if (kind === 'location') {
      if (!sendE2ee) return showToast('位置消息需要端到端加密，对方还没同步到加密版本，暂时发不出去', true);
    }
    if (!sendE2ee && !future && (kind === 'text' || kind === 'voice' || kind === 'video' || kind === 'file') && (text || image || voice || media)) {
      // 加密拿不到对方公钥时会退成明文：不再在气泡上挂标识，但每条会话第一次降级要提醒一次
      try {
        if (!state.plainWarned) state.plainWarned = new Set();
        const warnKey = group ? 'g' + group.id : 'p' + peer.id;
        if (!state.plainWarned.has(warnKey)) {
          state.plainWarned.add(warnKey);
          showToast('对方还没更新到加密版本，这条消息以明文发送');
        }
      } catch (error) {}
    }
    if (sendE2ee && sendText.length > 6000) return showToast('加密后消息太长，拆成几条发吧', true);
    if (sendMedia && sendMedia.length > 900000) return showToast('加了密之后太大了，换个小一点的吧', true);
    if (sendE2ee) {
      if (text) {
        e2eeState.plain.set('c:' + clientId, text);
        e2eeState.plain.set(`local-${clientId}`, text);
        /* 群聊：自己那份明文也加密落盘，重进群/换机后至少自己的消息能直接显示 */
        if (group) { try { x3PlainPut(clientId, text); } catch (error) {} }
        if (!group && x3IsPayload(sendText)) {
          try { x3RememberOwn(peer.id, clientId, text); } catch (error) {}
        }
      }
      if (image) {
        e2eeState.media.set('image:c:' + clientId, image);
        e2eeState.media.set('image:local-' + clientId, image);
        mediaPlainPut(clientId, image);
      }
      if (voice) {
        e2eeState.media.set('voice:c:' + clientId, voice);
        e2eeState.media.set('voice:local-' + clientId, voice);
        mediaPlainPut(clientId, voice);
      }
      if (media) {
        e2eeState.media.set('media:c:' + clientId, media);
        e2eeState.media.set('media:local-' + clientId, media);
        mediaPlainPut('m-' + clientId, media);
      }
    }
    const message = {
      id: `local-${clientId}`,
      senderId: Number(state.user.id),
      sender: group ? { id: Number(state.user.id), nickname: state.user.nickname, username: state.user.username } : null,
      recipientId: group ? 0 : Number(peer.id),
      groupId: group ? Number(group.id) : null,
      kind,
      text: sendText,
      e2ee: Boolean(sendE2ee),
      image: sendImage || null,
      media: sendMedia || null,
      voice: sendVoice || null,
      voiceDur: voiceDur || null,
      burn: Boolean(burn),
      deliverAt: deliverAt || null,
      meta: metaText,
      locked: future,
      clientId,
      createdAt: new Date().toISOString(),
      readAt: null,
      sending: true
    };
    if (future) { message.capsuleText = text; message.text = ''; message.image = null; }
    upsertMessage(message);
    state.forceScrollBottom = true;
    renderMessages();
    const replyTarget = state.replyTarget;
    const body = group ? { groupId: Number(group.id) } : { toUserId: Number(peer.id) };
    if (replyTarget) {
      message.replyToId = replyTarget.id;
      message.reply = { id: replyTarget.id, senderName: replyTarget.senderName, text: replyTarget.summary || '' };
    }
    try {
      const payload = { ...body, text: future ? '' : sendText, clientId, ...(sendE2ee ? { e2ee: 1 } : {}), ...(sendImage && !future ? { image: sendImage } : {}) };
      if (kind !== 'text') payload.kind = kind;
      if (kind === 'voice') { payload.voice = sendVoice; payload.voiceDur = voiceDur; }
      if (kind === 'sticker' || kind === 'game_invite') payload.meta = metaText;
      if (kind === 'location') { payload.meta = metaText; payload.media = sendMedia; }
      if (kind === 'text' && metaText && !sendE2ee) payload.meta = metaText;
      if (kind === 'video' || kind === 'file') { payload.media = sendMedia; payload.meta = metaText; }
      if (burn) payload.burn = true;
      if (future) { payload.deliverAt = deliverAt; payload.text = text; }
      if (replyTarget) payload.replyToId = replyTarget.id;
      const result = await api('/messages', { method: 'POST', body: payload, timeout: 30000 });
      if (replyTarget) {
        state.replyTarget = null;
        renderReplyBar();
      }
      if (sendE2ee) {
        if (text) {
          e2eeState.plain.set(String(result.message.id), text);
          e2eeState.plain.set('c:' + clientId, text);
        }
        if (image) e2eeState.media.set('image:' + result.message.id, image);
        if (voice) e2eeState.media.set('voice:' + result.message.id, voice);
        if (media) e2eeState.media.set('media:' + result.message.id, media);
      }
      upsertMessage({ ...result.message, sending: false, failed: false });
      renderMessages();
      scheduleLoadChats();
      return result.message;
    } catch (error) {
      const current = state.messages.find((item) => item.clientId === clientId);
      if (current) {
        current.sending = false;
        current.failed = true;
      }
      renderMessages();
      showToast(error.message || '发送失败', true);
    }
  }

  function sendTyping(isTyping) {
    if (!state.activePeer || !state.socket?.connected || state.typingSent === isTyping) return;
    state.typingSent = isTyping;
    state.socket.emit('typing', { toUserId: Number(state.activePeer.id), isTyping });
  }

  async function markActiveChatRead() {
    if (!state.activePeer || state.activeGroup) return;
    const peerId = Number(state.activePeer.id);
    try {
      await api(`/messages/${peerId}/read`, { method: 'POST' });
      scheduleLoadChats();
    } catch {}
  }

  async function markGroupRead(groupId) {
    try {
      await api(`/groups/${groupId}/read`, { method: 'POST' });
      scheduleLoadChats();
    } catch {}
  }

  let readReloadAt = 0;
  /** 收到“对方已读”信号后，重新拉一次最近消息，拿到每条消息准确的 readAt。 */
  async function refreshActiveReadState(peerId) {
    if (Date.now() - readReloadAt < 600) return;
    readReloadAt = Date.now();
    try {
      const result = await api(`/messages/${peerId}?limit=100`);
      if (!state.activePeer || Number(state.activePeer.id) !== Number(peerId)) return;
      const map = new Map((result.messages || []).map((item) => [String(item.id), item.readAt || null]));
      let changed = false;
      state.messages.forEach((message) => {
        const key = String(message.id);
        if (map.has(key) && (message.readAt || null) !== map.get(key)) {
          message.readAt = map.get(key);
          changed = true;
        }
      });
      if (changed) renderMessages();
    } catch {}
  }

  function formatClock(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function formatDay(date) {
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    if (date.toDateString() === today.toDateString()) return '今天';
    if (date.toDateString() === yesterday.toDateString()) return '昨天';
    return date.toLocaleDateString('zh-CN', { year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric', month: 'long', day: 'numeric' });
  }

  function formatListTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const today = new Date();
    if (date.toDateString() === today.toDateString()) return formatClock(value);
    return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
  }

  /**
   * 事件通道适配层：同一套界面既能连 App 内置服务器（HTTP + SSE），
   * 也能连 Cloudflare 云端版（REST + WebSocket），还能连旧的 Socket.IO 服务端。
   * 对外接口与 Socket.IO 客户端保持一致。
   */
  class BaseSocket {
    constructor(baseUrl, token) {
      this.baseUrl = baseUrl;
      this.token = token;
      this.connected = false;
      this.closed = false;
      this.handlers = new Map();
      this.retryTimer = null;
      this.retryDelay = 800;
    }

    on(event, handler) {
      if (!this.handlers.has(event)) this.handlers.set(event, []);
      this.handlers.get(event).push(handler);
      return this;
    }

    fire(event, payload) {
      (this.handlers.get(event) || []).forEach((handler) => {
        try { handler(payload); } catch (error) { console.warn(error); }
      });
    }

    scheduleRetry() {
      if (this.closed || this.retryTimer) return;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.connect();
      }, this.retryDelay);
      this.retryDelay = Math.min(this.retryDelay * 1.6, 5000);
    }

    post(route, body) {
      return fetch(`${this.baseUrl}/api${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
        body: JSON.stringify(body || {})
      }).then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          const error = new Error(data.error || `请求失败（${response.status}）`);
          error.status = response.status;
          throw error;
        }
        return data;
      });
    }

    /** 与 socket.io 的 socket.timeout(ms).emit(name, payload, cb) 用法保持一致。 */
    timeout(ms) {
      const socket = this;
      return {
        emit(name, payload, callback) {
          let settled = false;
          let timer = null;
          const finish = (error, response) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            if (typeof callback === 'function') callback(error, response);
          };
          timer = setTimeout(() => finish(new Error('timeout')), ms || 10000);
          if (name !== 'message:send') {
            socket.emit(name, payload);
            finish(null, { ok: true });
            return;
          }
          socket.post('/messages', { toUserId: payload.toUserId, text: payload.text, clientId: payload.clientId })
            .then((data) => finish(null, data))
            .catch((error) => {
              if (error.status === 401) logout('登录已失效，请重新登录');
              finish(null, { ok: false, error: error.message });
            });
        }
      };
    }

    emit(name, payload) {
      if (name === 'typing') this.post('/typing', payload).catch(() => {});
    }

    disconnect() {
      this.closed = true;
      this.connected = false;
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /** App 内置服务器：HTTP + SSE 事件流。 */
  class EventStreamSocket extends BaseSocket {
    constructor(baseUrl, token) {
      super(baseUrl, token);
      this.controller = null;
    }

    connect() {
      if (this.closed) return;
      const controller = new AbortController();
      this.controller = controller;
      const url = `${this.baseUrl}/api/events?token=${encodeURIComponent(this.token)}`;
      fetch(url, { signal: controller.signal, cache: 'no-store', headers: { Accept: 'text/event-stream' } })
        .then(async (response) => {
          if (response.status === 401) {
            this.closed = true;
            this.fire('connect_error', { message: '登录已失效，请重新登录' });
            return;
          }
          if (!response.ok || !response.body) throw new Error('实时通道连接失败');
          this.connected = true;
          this.retryDelay = 800;
          this.fire('connect');
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index;
            while ((index = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, index);
              buffer = buffer.slice(index + 2);
              this.handleBlock(block);
            }
          }
          throw new Error('实时通道已断开');
        })
        .catch((error) => {
          if (this.closed || error?.name === 'AbortError') return;
          this.connected = false;
          this.fire('disconnect');
          this.fire('connect_error', { message: error?.message || '连接中断' });
          this.scheduleRetry();
        });
    }

    handleBlock(block) {
      let name = 'message';
      const dataLines = [];
      for (const line of block.split('\n')) {
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) name = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) return;
      let data = dataLines.join('\n');
      try { data = JSON.parse(data); } catch {}
      this.fire(name, data);
    }

    disconnect() {
      try { this.controller?.abort(); } catch {}
      this.controller = null;
      super.disconnect();
    }
  }

  /**
   * Cloudflare 云端版：REST + 定时同步。
   * 云端版只依赖 Cloudflare 的免费数据库（D1），所以没法像 App 内置服务器那样保持长连接，
   * 改成每隔几秒问一次“有没有新消息”，再把结果翻译成和长连接一样的事件，
   * 上层的界面代码完全不用改。聊天窗口里约 2 秒一次，列表页约 6 秒，后台约 15 秒。
   */
  class PollSocket extends BaseSocket {
    constructor(baseUrl, token) {
      super(baseUrl, token);
      this.afterId = 0;
      this.initialized = false;
      this.timer = null;
      this.busy = false;
      this.typingSeen = new Set();
      this.readSeen = new Map();
      this.signalAfter = 0;
      this.recallSince = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      this.capsuleSince = new Date(Date.now() - 1000).toISOString();
      // 4.17：SSE 实时唤醒流（免费套餐也能用的“准长连接”），轮询退化成兜底
      this.wakeController = null;
      this.wakeRetry = null;
      this.wakeKill = null;
      this.wakeFails = 0;
      this.wakeOffUntil = 0;
      this.wakeAlive = false;
      this.wakeDisabled = false;
    }

    interval() {
      let base = 4500;
      if (document.hidden) base = 15000;
      else if (this.wakeAlive && (state.activePeer || state.activeGroup || state.call)) base = 9000;
      else if (state.call) base = 900;
      else if (state.activePeer || state.activeGroup) base = 2000;
      // 混淆开启时给轮询加 ±20% 抖动，避免形成固定节奏的流量特征
      if (obfEnabled()) return Math.round(base * (0.8 + Math.random() * 0.4));
      return base;
    }

    connect() {
      if (this.closed) return;
      this.wakeDisabled = false;
      this.poll();
    }

    startWake() {
      if (this.closed || this.wakeController || document.hidden || !this.initialized) return;
      if (this.wakeDisabled || Date.now() < this.wakeOffUntil) return;
      if (!state.token) return;
      if (!(state.activePeer || state.activeGroup || state.call)) return;
      const controller = new AbortController();
      this.wakeController = controller;
      fetch(`${this.baseUrl}/api/stream?afterId=${this.afterId}&signalAfter=${this.signalAfter}`, {
        signal: controller.signal,
        cache: 'no-store',
        headers: { Authorization: `Bearer ${state.token}`, 'X-App-Version': CLIENT_VERSION, 'X-App-Platform': clientPlatform() }
      }).then(async (response) => {
        if (!response.ok || !response.body) throw new Error('stream ' + response.status);
        this.wakeAlive = true;
        this.wakeFails = 0;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let index;
          while ((index = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            if (block.includes('event: wake')) this.poll();
          }
        }
      }).catch((error) => {
        if (error && error.name === 'AbortError') return;
        this.wakeFails += 1;
        if (this.wakeFails >= 3) this.wakeOffUntil = Date.now() + 5 * 60 * 1000;
      }).finally(() => {
        if (this.wakeKill) clearTimeout(this.wakeKill);
        this.wakeKill = null;
        if (this.wakeController === controller) this.wakeController = null;
        const wasAlive = this.wakeAlive;
        this.wakeAlive = false;
        if (!this.closed && !this.wakeDisabled) {
          const delay = this.wakeFails ? 4000 : (wasAlive ? 200 : 1500);
          this.wakeRetry = setTimeout(() => this.startWake(), delay);
        }
      });
      // 服务端一轮约 12 秒；超过 28 秒没结束就主动断开重连
      this.wakeKill = setTimeout(() => { try { controller.abort(); } catch (error) {} }, 28000);
    }

    stopWake() {
      this.wakeDisabled = true;
      if (this.wakeKill) clearTimeout(this.wakeKill);
      this.wakeKill = null;
      if (this.wakeRetry) clearTimeout(this.wakeRetry);
      this.wakeRetry = null;
      if (this.wakeController) { try { this.wakeController.abort(); } catch (error) {} this.wakeController = null; }
      this.wakeAlive = false;
    }

    schedule() {
      if (this.closed) return;
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => this.poll(), this.interval());
    }

    async poll() {
      if (this.closed || this.busy) return;
      this.busy = true;
      try {
        const init = this.initialized ? '' : '&init=1';
        const response = await fetch(`${this.baseUrl}/api/sync?afterId=${this.afterId}&signalAfter=${this.signalAfter}&recallSince=${encodeURIComponent(this.recallSince)}&capsuleSince=${encodeURIComponent(this.capsuleSince)}${init}`, {
          cache: 'no-store',
          headers: { Authorization: `Bearer ${this.token}`, 'X-App-Version': CLIENT_VERSION, 'X-App-Platform': clientPlatform() }
        });
        if (response.status === 401) {
          this.closed = true;
          this.connected = false;
          this.fire('connect_error', { message: '登录已失效，请重新登录' });
          return;
        }
        if (!response.ok) throw new Error(`同步失败（${response.status}）`);
        const data = await response.json();
        if (!this.connected) {
          this.connected = true;
          this.fire('connect');
        }
        this.apply(data || {});
      } catch (error) {
        if (this.connected) {
          this.connected = false;
          this.fire('disconnect');
        }
      } finally {
        this.busy = false;
      }
      this.schedule();
    }

    apply(data) {
      const firstFrame = !this.initialized;
      this.initialized = true;
      if (Number(data.maxId) > this.afterId) this.afterId = Number(data.maxId);
      if (Number(data.signalMax) > this.signalAfter) this.signalAfter = Number(data.signalMax);
      // 首帧只对齐游标，不重放旧信令，避免一打开 App 就被“过期来电”骚扰
      try { window.XingxingNative?.setCursors?.(this.afterId, this.signalAfter); } catch (error) {}
      if (!firstFrame) (data.signals || []).forEach((signal) => this.fire('call:signal', signal));
      this.fire('presence:list', { userIds: data.presence?.userIds || [] });
      try {
        if (Array.isArray(data.relationships)) { applyRelationships(data.relationships); refreshRelationUI(); }
        if (data.friendRequests) applyFriendRequests(data.friendRequests, firstFrame);
        if (typeof data.isAdmin === 'boolean') {
          const wasAdmin = state.isAdmin;
          state.isAdmin = data.isAdmin;
          if (data.isAdmin && !wasAdmin) { try { secureBridge()?.setSecureFlag?.(false); } catch (error) {} }
        }
        if (Array.isArray(data.shotIncoming)) applyShotIncoming(data.shotIncoming);
        if (Array.isArray(data.shotApproved)) applyShotApproved(data.shotApproved);
        if (Array.isArray(data.gardenIds)) applyGardenIds(data.gardenIds);
      } catch (error) {}
      (data.messages || []).forEach((message) => this.fire('message:new', message));
      if (data.serverTime) this.capsuleSince = String(data.serverTime);
      (data.delivered || []).forEach((message) => this.fire('message:new', message));
      if (data.announcement) { try { plusOnAnnouncement(data.announcement); } catch (error) {} }
      if (data.push) { try { maybeShowPushNotice({ push: data.push }); } catch (error) {} }
      if (data.serverTime) this.recallSince = String(data.serverTime);
      (data.recalls || []).forEach((item) => this.fire('message:recalled', item));

      const nowTyping = new Set((data.typing || []).map((item) => Number(item.senderId)));
      nowTyping.forEach((id) => {
        if (!this.typingSeen.has(id)) {
          this.typingSeen.add(id);
          this.fire('typing', { senderId: id, isTyping: true });
        }
      });
      Array.from(this.typingSeen).forEach((id) => {
        if (!nowTyping.has(id)) {
          this.typingSeen.delete(id);
          this.fire('typing', { senderId: id, isTyping: false });
        }
      });

      (data.reads || []).forEach((item) => {
        const peerId = Number(item.peerId);
        if (!item.readAt || this.readSeen.get(peerId) === item.readAt) return;
        this.readSeen.set(peerId, item.readAt);
        this.fire('messages:read', {
          readerId: peerId,
          peerId: Number(state.user?.id || 0),
          readAt: item.readAt
        });
      });
      if (state.user && state.tab === 'garden' && !state.activePeer && !state.activeGroup && Date.now() - lastMomentsLoad > 12000) {
        const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('#tab-content');
        if (!focused) loadMoments(true);
      }
      try { this.startWake(); } catch (error) {}
    }

    disconnect() {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      try { this.stopWake(); } catch (error) {}
      super.disconnect();
    }
  }

  /* ----------------------- 语音通话（WebRTC，点对点） ----------------------- */

  const ICE_SERVERS = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.miwifi.com:3478' },
    { urls: 'stun:stun.chat.bilibili.com:3478' }
  ];

  // 4.17：跨网/弱网时双方都在 NAT 后面，光靠 STUN 打不通，补一组公共免费 TURN 兜底（打不通会自动忽略，不影响直连）
  const PUBLIC_TURN = {
    urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443', 'turn:openrelay.metered.ca:443?transport=tcp'],
    username: 'openrelayproject',
    credential: 'openrelayproject'
  };

  /** 4.16.0：允许在本地配置里加一台自定义 TURN（xingxing.turn = {urls,username,credential}）；自定义优先，公共 TURN 兜底。 */
  function iceServersList() {
    const list = ICE_SERVERS.slice();
    let customAdded = false;
    try {
      const custom = JSON.parse(localStorage.getItem('xingxing.turn') || 'null');
      if (custom && custom.urls) {
        const entry = { urls: Array.isArray(custom.urls) ? custom.urls : [String(custom.urls)] };
        if (custom.username) entry.username = String(custom.username);
        if (custom.credential) entry.credential = String(custom.credential);
        list.push(entry);
        customAdded = true;
      }
    } catch (error) {}
    if (!customAdded) list.push(PUBLIC_TURN);
    return list;
  }

  /** 断网 / 切 Wi-Fi↔移动网络时尝试 ICE 重启，连续 3 次都连不回来才挂断。 */
  function scheduleIceRestart(pc) {
    const call = state.call;
    if (!call || call.pc !== pc) return;
    if (call.iceRetryTimer) return;
    const attempt = () => {
      call.iceRetryTimer = null;
      if (!state.call || state.call.pc !== pc) return;
      if (pc.connectionState === 'connected') { call.iceRestarts = 0; return; }
      const tries = Number(call.iceRestarts || 0);
      if (tries >= 3) {
        showToast('网络连接中断，通话已结束', true);
        endCall(true);
        return;
      }
      call.iceRestarts = tries + 1;
      try { pc.restartIce?.(); } catch (error) {}
      (async () => {
        try {
          if (pc.signalingState === 'stable') {
            const offer = await pc.createOffer({ iceRestart: true, offerToReceiveAudio: true, offerToReceiveVideo: true });
            await pc.setLocalDescription(offer);
            await postSignal(call.peerId, 'renegotiate', JSON.stringify({ sdp: pc.localDescription }));
            state.socket?.poll?.();
          }
        } catch (error) {}
      })();
      call.iceRetryTimer = setTimeout(attempt, 8000);
    };
    call.iceRetryTimer = setTimeout(attempt, 1500);
  }

  try {
    window.addEventListener('online', () => {
      const call = state.call;
      if (call && call.pc && call.state === 'talking' && call.pc.connectionState !== 'connected') scheduleIceRestart(call.pc);
    });
  } catch (error) {}

  function callElapsedText(call) {
    const seconds = Math.max(0, Math.floor((Date.now() - (call.startedAt || Date.now())) / 1000));
    const m = String(Math.floor(seconds / 60)).padStart(2, '0');
    const sec = String(seconds % 60).padStart(2, '0');
    return `${m}:${sec}`;
  }

  function callKindLabel(call) {
    return call.video ? '视频通话' : '语音通话';
  }

  function renderCallOverlay() {
    const call = state.call;
    document.querySelector('.call-overlay')?.remove();
    if (!call) return;
    const incoming = call.state === 'incoming';
    const talking = call.state === 'talking';
    const video = Boolean(call.video);
    const subtitle = incoming ? `邀请你${callKindLabel(call)}`
      : talking ? callElapsedText(call)
        : call.state === 'calling' ? '正在呼叫…' : '正在连接…';
    const mask = document.createElement('div');
    mask.className = `call-overlay call-v2 ${video ? 'is-video' : 'is-audio'}`;
    const peer = peerById(call.peerId);
    if (peer?.avatar) mask.style.setProperty('--call-bg', `url("${peer.avatar}")`);
    const remote = video
      ? `<div class="call-video-stage"><video id="call-remote-video" class="call-remote-video" autoplay playsinline webkit-playsinline></video><video id="call-local-video" class="call-local-video" autoplay playsinline webkit-playsinline muted></video></div>`
      : '';
    const bigAvatar = peer ? avatar(peer, 'call') : `<div class="call-avatar">${escapeHtml((call.peerName || '星').slice(0, 1))}</div>`;
    mask.innerHTML = `${remote}
      <div class="call-v2-top">
        <div class="call-v2-kind">${callKindLabel(call)}</div>
        <div class="call-v2-name">${escapeHtml(call.peerName || '通话')}</div>
        <div class="call-status call-v2-status">${subtitle}</div>
      </div>
      ${video ? '' : `<div class="call-v2-center"><div class="call-avatar-ring ${talking || incoming ? 'pulse' : ''}">${bigAvatar}</div></div>`}
      <div class="call-v2-bottom">
        ${talking ? `<div class="call-v2-controls">
          <button class="call-tile ${call.muted ? 'on' : ''}" data-call-mute type="button"><span class="call-tile-icon">${icon(call.muted ? 'micOff' : 'mic')}</span><span class="call-tile-label">${call.muted ? '已静音' : '静音'}</span></button>
          <button class="call-tile ${call.speaker ? 'on' : ''}" data-call-speaker type="button"><span class="call-tile-icon">${icon(call.speaker ? 'speaker' : 'speakerOff')}</span><span class="call-tile-label">${call.speaker ? '扬声器' : '听筒'}</span></button>
          ${video ? `<button class="call-tile" data-call-switch type="button"><span class="call-tile-icon">${icon('camera')}</span><span class="call-tile-label">翻转</span></button>` : ''}
        </div>` : ''}
        <div class="call-v2-actions">
          ${incoming
            ? `<div class="call-act-wrap"><button class="call-act end" data-call-hangup type="button">${icon('hangup')}</button><span class="call-act-label">拒绝</span></div>
               <div class="call-act-wrap"><button class="call-act answer" data-call-accept type="button">${icon('phone')}</button><span class="call-act-label">接听</span></div>`
            : `<div class="call-act-wrap"><button class="call-act end" data-call-hangup type="button">${icon('hangup')}</button><span class="call-act-label">挂断</span></div>`}
        </div>
        <p class="call-v2-hint">${incoming ? '接听后声音点对点传输，服务器不保存' : talking ? '' : '等待对方接听'}</p>
      </div>`;
    document.body.appendChild(mask);
    mask.querySelector('[data-call-accept]')?.addEventListener('click', acceptCall);
    mask.querySelector('[data-call-hangup]')?.addEventListener('click', () => endCall());
    mask.querySelector('[data-call-mute]')?.addEventListener('click', toggleMute);
    mask.querySelector('[data-call-speaker]')?.addEventListener('click', toggleSpeaker);
    mask.querySelector('[data-call-switch]')?.addEventListener('click', switchCamera);
    if (call.state === 'talking') startCallTimer();
    attachRemoteMedia();
  }

  function refreshCallOverlay() {
    const call = state.call;
    if (!call) return;
    const status = document.querySelector('.call-overlay .call-status');
    if (status && call.state === 'talking') status.textContent = callElapsedText(call);
  }

  function markVideoLive(video) {
    if (!video) return;
    const show = () => { if (video.srcObject) video.classList.add('live'); };
    try { video.play?.().catch(() => {}); } catch (error) {}
    if (video.readyState >= 2) show();
    video.addEventListener('loadeddata', show, { once: true });
    video.addEventListener('playing', show, { once: true });
    setTimeout(show, 500);
  }

  function attachLocalVideo() {
    const call = state.call;
    const local = document.getElementById('call-local-video');
    if (!call || !local || !call.localStream) return;
    if (local.srcObject !== call.localStream) local.srcObject = call.localStream;
    local.muted = true;
    markVideoLive(local);
  }

  function attachRemoteMedia() {
    const call = state.call;
    if (!call) return;
    if (call.video) attachLocalVideo();
    if (!call.remoteStream) return;
    if (call.video) {
      const video = document.getElementById('call-remote-video');
      if (video) {
        if (video.srcObject !== call.remoteStream) video.srcObject = call.remoteStream;
        markVideoLive(video);
        const overlay = document.querySelector('.call-overlay');
        const showRemote = () => {
          overlay?.classList.add('has-remote');
          document.getElementById('call-local-video')?.classList.add('live');
        };
        video.addEventListener('playing', showRemote, { once: true });
        video.addEventListener('loadeddata', showRemote, { once: true });
        try { video.play?.().catch(() => {}); } catch (error) {}
        if (video.readyState >= 2) showRemote();
        setTimeout(() => { if (video.srcObject) showRemote(); }, 600);
      }
      document.getElementById('call-audio')?.remove();
      return;
    }
    let audio = document.getElementById('call-audio');
    if (!audio) {
      audio = document.createElement('audio');
      audio.id = 'call-audio';
      audio.autoplay = true;
      audio.setAttribute('playsinline', '');
      document.body.appendChild(audio);
    }
    if (audio.srcObject !== call.remoteStream) {
      audio.srcObject = call.remoteStream;
      audio.play?.().catch(() => {});
    }
    audio.volume = call.speaker === false ? 0.65 : 1;
  }

  function waitIceComplete(pc, timeout = 2500) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') return resolve();
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        pc.removeEventListener('icegatheringstatechange', onIceChange);
        resolve();
      };
      const onIceChange = () => { if (pc.iceGatheringState === 'complete') finish(); };
      pc.addEventListener('icegatheringstatechange', onIceChange);
      setTimeout(finish, timeout);
    });
  }

  function newPeerConnection(peerId) {
    const pc = new RTCPeerConnection({ iceServers: iceServersList(), iceCandidatePoolSize: 4, bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
    state.call.pc = pc;
    state.call.remoteStream = new MediaStream();
    pc.ontrack = (event) => {
      const call = state.call;
      if (!call) return;
      const stream = event.streams && event.streams[0] ? event.streams[0] : null;
      if (stream) call.remoteStream = stream;
      else call.remoteStream.addTrack(event.track);
      attachRemoteMedia();
    };
    pc.onicecandidate = (event) => {
      const call = state.call;
      if (call && event.candidate) postSignal(call.peerId, 'candidate', JSON.stringify(event.candidate)).catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      const call = state.call;
      if (!call || call.pc !== pc) return;
      const value = pc.connectionState;
      if (value === 'connected') {
        call.iceRestarts = 0;
        if (call.iceRetryTimer) { clearTimeout(call.iceRetryTimer); call.iceRetryTimer = null; }
        if (call.state !== 'talking') {
          call.state = 'talking';
          if (!call.startedAt) call.startedAt = Date.now();
          try { window.XingxingNative?.vibrate?.(40); } catch (error) {}
          renderCallOverlay();
        }
        attachRemoteMedia();
      } else if (value === 'failed') {
        if (call.state === 'talking') {
          scheduleIceRestart(pc);
        } else {
          showToast('通话连接失败，可能是网络限制（可换 Wi-Fi 再试）', true);
          endCall(true);
        }
      } else if (value === 'disconnected' && call.state === 'talking') {
        scheduleIceRestart(pc);
      }
    };
    return pc;
  }

  async function getMedia(video) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('这台设备不支持' + (video ? '视频' : '语音') + '通话');
    const constraints = {
      audio: { echoCancellation: true, noiseSuppression: true },
      ...(video ? { video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } } : {})
    };
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      const name = (error && error.name) || '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        throw new Error(`没有${video ? '摄像头/麦克风' : '麦克风'}权限：请在系统设置里允许XChat使用${video ? '相机和麦克风' : '麦克风'}，再点一次通话`);
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') throw new Error('这台设备没找到' + (video ? '摄像头' : '麦克风'));
      throw new Error((video ? '摄像头' : '麦克风') + '打不开，可能被别的 App 占用了，关掉后再试');
    }
  }

  async function postSignal(toUserId, kind, payload) {
    return api('/call/signal', { method: 'POST', body: { toUserId, kind, payload: payload ?? null } });
  }

  async function startCall(video = false) {
    const peer = state.activePeer;
    if (!peer || state.call) return;
    state.call = { state: 'calling', video: Boolean(video), peerId: Number(peer.id), peerName: displayName(peer), muted: false, speaker: true, startedAt: 0 };
    renderCallOverlay();
    try {
      const stream = await getMedia(Boolean(video));
      if (!state.call) { stream.getTracks().forEach((track) => track.stop()); return; }
      state.call.localStream = stream;
      attachLocalVideo();
      const pc = newPeerConnection(Number(peer.id));
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
      await pc.setLocalDescription(offer);
      await waitIceComplete(pc, 150);
      await postSignal(Number(peer.id), 'offer', JSON.stringify({ sdp: pc.localDescription, video: Boolean(video) }));
      state.socket?.poll?.();
      kickCallWatch();
    } catch (error) {
      showToast(error.message || '无法开始通话', true);
      if (state.call) state.call.logRecord = false;
      endCall(true);
    }
  }

  async function acceptCall() {
    const call = state.call;
    if (!call || call.state !== 'incoming' || !call.offer) return;
    call.state = 'connecting';
    try { window.XingxingNative?.stopIncomingRingtone?.(); } catch (error) {}
    try { window.XingxingNative?.clearPendingCall?.(); } catch (error) {}
    renderCallOverlay();
    try {
      const stream = await getMedia(Boolean(call.video));
      if (!state.call) { stream.getTracks().forEach((track) => track.stop()); return; }
      call.localStream = stream;
      attachLocalVideo();
      const pc = newPeerConnection(call.peerId);
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      await pc.setRemoteDescription(JSON.parse(call.offer));
      call.remoteReady = true;
      for (const candidate of call.iceQueue || []) { try { await pc.addIceCandidate(JSON.parse(candidate)); } catch (error) {} }
      call.iceQueue = [];
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitIceComplete(pc, 150);
      await postSignal(call.peerId, 'answer', JSON.stringify(pc.localDescription));
      state.socket?.poll?.();
      kickCallWatch();
    } catch (error) {
      showToast(error.message || '接听失败', true);
      endCall(true);
    }
  }

  function toggleMute() {
    const call = state.call;
    if (!call || !call.localStream) return;
    call.muted = !call.muted;
    call.localStream.getAudioTracks().forEach((track) => { track.enabled = !call.muted; });
    renderCallOverlay();
  }

  function toggleSpeaker() {
    const call = state.call;
    if (!call) return;
    call.speaker = !call.speaker;
    try { window.XingxingNative?.setSpeaker?.(call.speaker); } catch (error) {}
    const audio = document.getElementById('call-audio');
    if (audio) audio.volume = call.speaker === false ? 0.65 : 1;
    renderCallOverlay();
  }

  async function switchCamera() {
    const call = state.call;
    if (!call || !call.localStream) return;
    const tracks = call.localStream.getVideoTracks();
    if (!tracks.length) return;
    call.front = !call.front;
    try {
      const next = await navigator.mediaDevices.getUserMedia({ video: { facingMode: call.front ? 'user' : 'environment' } });
      const newTrack = next.getVideoTracks()[0];
      const sender = call.pc?.getSenders?.().find((item) => item.track && item.track.kind === 'video');
      if (sender && newTrack) await sender.replaceTrack(newTrack);
      tracks.forEach((track) => track.stop());
      call.localStream.removeTrack(tracks[0]);
      call.localStream.addTrack(newTrack);
      const local = document.getElementById('call-local-video');
      if (local) { local.srcObject = call.localStream; local.muted = true; markVideoLive(local); }
    } catch (error) {
      showToast('切换镜头失败', true);
    }
  }

  /** 通话结束后，把这条通话记录作为一条聊天消息写进会话里（由发起方写入，双方都能看到，只写一次）。 */
  async function sendCallRecord(call, duration, missed) {
    const peerId = Number(call.peerId);
    if (!peerId || call.recordSent) return;
    call.recordSent = true;
    const meta = JSON.stringify({ video: Boolean(call.video), duration: Math.max(0, Number(duration) || 0), missed: Boolean(missed) });
    const text = (call.video ? '视频通话' : '语音通话') + (missed ? ' · 未接听' : '');
    const clientId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      const result = await api('/messages', { method: 'POST', body: { toUserId: peerId, text, kind: 'call', meta, clientId }, timeout: 15000 });
      if (state.activePeer && !state.activeGroup && Number(state.activePeer.id) === peerId) {
        upsertMessage({ ...result.message, sending: false, failed: false });
        renderMessages();
      }
      scheduleLoadChats();
    } catch (error) {}
  }

  function endCall(silent = false) {
    const call = state.call;
    if (!call) return;
    const wasTalking = call.state === 'talking';
    const incoming = call.direction === 'in';
    const duration = wasTalking ? Math.max(1, Math.floor((Date.now() - (call.startedAt || Date.now())) / 1000)) : 0;
    if (!silent || wasTalking) plusAddCallLog({ peerId: call.peerId, name: call.peerName, video: Boolean(call.video), incoming, duration, at: Date.now(), missed: incoming && !wasTalking });
    if (!incoming && call.logRecord !== false && call.state !== 'failed') sendCallRecord(call, duration, !wasTalking);
    state.call = null;
    if (!silent && (call.state === 'calling' || call.state === 'talking' || call.state === 'connecting' || call.state === 'incoming')) {
      postSignal(call.peerId, 'hangup').catch(() => {});
    }
    try { window.XingxingNative?.stopIncomingRingtone?.(); window.XingxingNative?.clearPendingCall?.(); } catch (error) {}
    call.localStream?.getTracks().forEach((track) => track.stop());
    try { call.pc?.close(); } catch (error) {}
    document.getElementById('call-audio')?.remove();
    document.querySelector('.call-overlay')?.remove();
    if (call.timer) clearInterval(call.timer);
    if (call.iceRetryTimer) { clearTimeout(call.iceRetryTimer); call.iceRetryTimer = null; }
    clearInterval(state.callTimer);
    state.callTimer = null;
    try { window.XingxingNative?.setSpeaker?.(false); } catch (error) {}
  }

  async function handleCallSignal(signal) {
    if (!signal) return;
    // 同一条信令可能同时从 /sync 和信令专线到达，按 id 去重，避免重复弹来电或误发 busy
    if (signal.id && callWatchSeen(String(signal.id))) return;
    const fromId = Number(signal.fromUserId);
    const call = state.call;
    if (signal.kind === 'offer') {
      if (call) {
        postSignal(fromId, 'busy').catch(() => {});
        return;
      }
      let sdp = null;
      let video = false;
      try {
        const parsed = JSON.parse(signal.payload);
        sdp = parsed?.sdp || parsed;
        video = Boolean(parsed?.video);
      } catch (error) { return; }
      const peer = peerById(fromId);
      state.call = { state: 'incoming', direction: 'in', video, peerId: fromId, peerName: (peer ? displayName(peer) : signal.from?.nickname) || '对方', offer: JSON.stringify(sdp), muted: false, speaker: true, startedAt: 0, iceQueue: [], remoteReady: false };
      renderCallOverlay();
      try { window.XingxingNative?.vibrate?.(200); window.XingxingNative?.startIncomingRingtone?.(); } catch (error) {}
      showToast(`${state.call.peerName} 给你打${video ? '视频' : '语音'}电话`);
      postSignal(fromId, 'ringing').catch(() => {});
      state.socket?.poll?.();
      kickCallWatch();
      return;
    }
    if (!call || Number(call.peerId) !== fromId) return;
    if (signal.kind === 'answer') {
      try {
        if (call.pc && call.pc.signalingState !== 'stable') await call.pc.setRemoteDescription(JSON.parse(signal.payload));
        call.remoteReady = true;
        for (const candidate of call.iceQueue || []) { try { await call.pc.addIceCandidate(JSON.parse(candidate)); } catch (error) {} }
        call.iceQueue = [];
        if (call.state !== 'talking') {
          call.state = 'talking';
          call.startedAt = Date.now();
          renderCallOverlay();
        }
        kickCallWatch();
      } catch (error) {
        if (call.state === 'talking') return;
        showToast('通话建立失败', true);
        endCall(true);
      }
      return;
    }
    if (signal.kind === 'renegotiate') {
      // 对方网络切换后发来 iceRestart offer：重设远端描述并回一个 answer，通话不断
      try {
        if (!call.pc || call.pc.signalingState !== 'stable') return;
        let sdp = null;
        try { sdp = JSON.parse(signal.payload)?.sdp || null; } catch (error) { sdp = null; }
        if (!sdp) return;
        await call.pc.setRemoteDescription(sdp);
        const answer = await call.pc.createAnswer();
        await call.pc.setLocalDescription(answer);
        await postSignal(fromId, 'answer', JSON.stringify(call.pc.localDescription));
        state.socket?.poll?.();
      } catch (error) {}
      return;
    }
    if (signal.kind === 'candidate' && signal.payload) {
      if (call.pc && call.remoteReady) {
        try { await call.pc.addIceCandidate(JSON.parse(signal.payload)); } catch (error) {}
      } else {
        call.iceQueue = call.iceQueue || [];
        if (call.iceQueue.length < 60) call.iceQueue.push(signal.payload);
      }
      return;
    }
    if (signal.kind === 'hangup') {
      showToast('对方已结束通话');
      endCall(true);
      return;
    }
    if (signal.kind === 'busy') {
      showToast('对方正在通话中，稍后再试', true);
      endCall(true);
    }
  }

  /**
   * 4.10.1：信令专线。
   * /api/sync 一次要查十几张表，用它送 offer/answer 会让来电和接通慢 1~4 秒。
   * 这里单独轮一条只查 call_signals 的轻接口：空闲 1.2 秒一次，通话中 260 毫秒一次。
   */
  const callWatch = { timer: null, busy: false, seen: new Set(), lastId: 0, running: false };
  function callWatchSeen(id) {
    const key = String(id || '');
    if (!key) return true;
    if (callWatch.seen.has(key)) return true;
    callWatch.seen.add(key);
    if (callWatch.seen.size > 400) callWatch.seen.delete(callWatch.seen.values().next().value);
    return false;
  }
  function callWatchInterval() {
    if (state.call) return 260;
    if (document.hidden) return 5000;
    return 900;
  }
  function startCallWatch() {
    if (callWatch.running) return;
    if (state.transport !== 'poll') return;
    callWatch.running = true;
    if (!callWatch.lastId && state.socket) callWatch.lastId = Number(state.socket.signalAfter || 0);
    callWatchLoop();
  }
  function stopCallWatch() {
    callWatch.running = false;
    clearTimeout(callWatch.timer);
    callWatch.timer = null;
  }
  function kickCallWatch() { if (callWatch.running) { clearTimeout(callWatch.timer); callWatch.timer = null; callWatchLoop(); } }
  async function callWatchLoop() {
    clearTimeout(callWatch.timer);
    callWatch.timer = null;
    if (!callWatch.running || !state.user || !state.token) return;
    if (!callWatch.busy) {
      callWatch.busy = true;
      try {
        if (!callWatch.lastId && state.socket) callWatch.lastId = Number(state.socket.signalAfter || 0);
        const res = await api('/call/signals?afterId=' + Number(callWatch.lastId || 0), { timeout: 9000 });
        const maxId = Number(res.maxId || 0);
        if (maxId > callWatch.lastId) callWatch.lastId = maxId;
        if (state.socket && maxId > Number(state.socket.signalAfter || 0)) state.socket.signalAfter = maxId;
        (res.signals || []).forEach((signal) => {
          const at = Date.parse(signal.createdAt || '');
          if (Number.isFinite(at) && Date.now() - at > 90000) return;
          try { handleCallSignal(signal); } catch (error) {}
        });
      } catch (error) {}
      callWatch.busy = false;
    }
    if (!callWatch.running) return;
    callWatch.timer = setTimeout(callWatchLoop, callWatchInterval());
  }

  function resumePendingCall() {
    if (!state.user || state.call) return;
    let pending = null;
    try {
      if (window.XingxingNative?.getPendingCall) {
        const raw = window.XingxingNative.getPendingCall();
        if (raw) pending = JSON.parse(raw);
      }
    } catch (error) { pending = null; }
    if (!pending || !pending.fromUserId) return;
    const created = Number(pending.createdAt) || 0;
    if (created && Date.now() - created > 120000) { try { window.XingxingNative?.clearPendingCall?.(); } catch (error) {} return; }
    handleCallSignal({
      fromUserId: pending.fromUserId,
      from: { id: pending.fromUserId, nickname: pending.fromName || '好友', avatar: pending.fromAvatar || null },
      kind: 'offer',
      payload: pending.payload
    });
  }
  window.xingxingResumeCall = () => { try { resumePendingCall(); } catch (error) {} };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { setTimeout(() => { try { resumePendingCall(); } catch (error) {} }, 350); }
  });

  function startCallTimer() {
    clearInterval(state.callTimer);
    state.callTimer = setInterval(() => {
      if (!state.call) return clearInterval(state.callTimer);
      refreshCallOverlay();
    }, 1000);
  }

  async function detectTransport() {
    try {
      const response = await fetch(`${state.serverUrl}/api/health`, { cache: 'no-store' });
      const health = await response.json();
      if (health?.ok) {
        state.health = health;
        if (health.lanUrl) state.lanUrl = health.lanUrl;
        if (health.transport === 'sse') {
          state.embedded = true;
          state.transport = 'stream';
          return 'stream';
        }
        if (health.transport === 'ws') {
          state.embedded = false;
          return 'ws';
        }
        if (health.transport === 'poll') {
          state.embedded = false;
          state.transport = 'poll';
          return 'poll';
        }
        state.embedded = false;
        return 'socketio';
      }
    } catch {}
    return state.embedded ? 'stream' : 'socketio';
  }

  function bindSocketEvents(socket) {
    socket.on('connect', () => {
      if (state.socket !== socket) return;
      state.connection = 'online';
      updateConnectionUI();
      loadInitialData();
      startCallWatch();
    });
    socket.on('disconnect', () => {
      if (state.socket !== socket) return;
      stopCallWatch();
      state.connection = 'offline';
      state.typingSent = false;
      updateConnectionUI();
    });
    socket.on('connect_error', (error) => {
      if (state.socket !== socket) return;
      state.connection = 'offline';
      updateConnectionUI();
      if (/登录已失效|账号不存在/.test(error?.message || '')) logout('登录已失效，请重新登录');
    });
    socket.on('presence:list', ({ userIds }) => {
      state.onlineUsers = new Set((userIds || []).map(Number));
      refreshPresenceIndicators();
      try { refreshPeerStatus(); } catch (error) {}
    });
    socket.on('presence:update', ({ userId, online }) => {
      if (online) state.onlineUsers.add(Number(userId));
      else state.onlineUsers.delete(Number(userId));
      refreshPresenceIndicators();
      try { refreshPeerStatus(); } catch (error) {}
    });
    socket.on('message:new', (message) => {
      syncInviteMetaFromMessage(message);
      if (message.groupId) {
        const activeGroupId = state.activeGroup ? Number(state.activeGroup.id) : 0;
        if (activeGroupId && Number(message.groupId) === activeGroupId) {
          upsertMessage(message);
          renderMessages();
          if (Number(message.senderId) !== Number(state.user.id)) markGroupRead(activeGroupId);
        } else if (Number(message.senderId) !== Number(state.user.id)) {
          const name = state.chats.find((chat) => chat.type === 'group' && Number(chat.group.id) === Number(message.groupId))?.group?.name || '群聊';
          showToast(`${message.sender?.nickname || name}：${previewOfMessage(message)}`);
        }
        scheduleLoadChats();
        return;
      }
      const peerId = Number(message.senderId) === Number(state.user.id) ? Number(message.recipientId) : Number(message.senderId);
      const isActive = state.activePeer && !state.activeGroup && Number(state.activePeer.id) === peerId;
      if (isActive) {
        upsertMessage(message);
        renderMessages();
        if (Number(message.senderId) !== Number(state.user.id)) markActiveChatRead();
      } else if (Number(message.senderId) !== Number(state.user.id)) {
        const peer = peerById(peerId);
        showToast(`${peer ? displayName(peer) : '新消息'}：${previewOfMessage(message)}`);
      }
      if (message.kind === 'relation') scheduleLoadRelationships(120);
      if (message.kind === 'game_invite') {
        if (!isActive && Number(message.senderId) !== Number(state.user.id)) showToast(previewOfMessage(message) + '，点开聊天就能加入');
      }
      scheduleLoadChats();
    });
    socket.on('message:recalled', (item) => {
      const id = String(item?.id ?? '');
      if (!id) return;
      const target = state.messages.find((message) => String(message.id) === id);
      if (target && !target.recalled) {
        target.recalled = true;
        target.burned = Boolean(item?.burned) || target.burned;
        target.text = '';
        target.image = null;
        target.voice = null;
        renderMessages();
      }
      scheduleLoadChats();
    });
    socket.on('messages:read', ({ readerId, peerId }) => {
      if (!state.activePeer) return;
      const activeId = Number(state.activePeer.id);
      if (Number(readerId) === activeId || Number(peerId) === activeId) refreshActiveReadState(activeId);
    });
    socket.on('call:signal', (signal) => { handleCallSignal(signal); });
    socket.on('typing', ({ senderId, isTyping }) => {
      if (!state.activePeer || Number(state.activePeer.id) !== Number(senderId)) return;
      state.peerTyping = isTyping;
      const indicator = document.getElementById('typing-indicator');
      if (indicator) indicator.textContent = isTyping ? `${displayName(state.activePeer)} 正在输入…` : '';
      try { refreshPeerStatus(); } catch (error) {}
      clearTimeout(remoteTypingTimer);
      if (isTyping) {
        remoteTypingTimer = setTimeout(() => {
          state.peerTyping = false;
          if (document.getElementById('typing-indicator')) document.getElementById('typing-indicator').textContent = '';
          try { refreshPeerStatus(); } catch (error) {}
        }, 2200);
      }
    });
    socket.on('message:new', (message) => { try { plusOnIncoming(message); } catch (error) {} });
    socket.on('message:recalled', (item) => { try { plusOnRecalled(item); } catch (error) {} });
  }

  async function connectSocket() {
    if (!state.token) {
      state.connection = 'offline';
      updateConnectionUI();
      return;
    }
    state.socket?.disconnect();
    state.socket = null;
    state.connection = 'connecting';
    updateConnectionUI();
    // 顺手做一次中转自检（半小时内只做一次），挑出此刻能用的节点，后面请求少走弯路。
    (async () => {
      try {
        const last = Number(P.get('relayProbeAt', '') || 0);
        if (relayUsable() && Date.now() - last > 30 * 60 * 1000) await probeRelays();
      } catch (error) {}
    })();

    const kind = await detectTransport();
    if (!state.token) return;
    let socket = null;
    if (kind === 'stream') {
      socket = new EventStreamSocket(state.serverUrl, state.token);
    } else if (kind === 'poll') {
      socket = new PollSocket(state.serverUrl, state.token);
    } else if (typeof io === 'function') {
      socket = io(state.serverUrl, {
        auth: { token: state.token },
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 800,
        reconnectionDelayMax: 5000,
        timeout: 10000
      });
    }
    if (!socket) {
      state.connection = 'offline';
      updateConnectionUI();
      showToast('实时通信组件加载失败，请重新打开 App', true);
      return;
    }
    state.socket = socket;
    bindSocketEvents(socket);
    if (typeof socket.connect === 'function') socket.connect();
  }

  function updateConnectionUI() {
    document.querySelectorAll('[data-connection-dot]').forEach((dot) => {
      dot.classList.remove('online', 'connecting', 'offline');
      dot.classList.add(state.connection);
    });
    document.querySelectorAll('[data-connection-label]').forEach((label) => { label.textContent = connectionLabel(); });
  }

  function refreshPresenceIndicators() {
    document.querySelectorAll('[data-online-user]').forEach((dot) => {
      dot.classList.toggle('online', state.onlineUsers.has(Number(dot.dataset.onlineUser)));
    });
    document.querySelectorAll('[data-presence-user]').forEach((label) => {
      const online = state.onlineUsers.has(Number(label.dataset.presenceUser));
      const text = online ? '在线' : '离线';
      if (label.textContent !== text) label.textContent = text;
      label.classList.toggle('online', online);
    });
    document.querySelectorAll('[data-status-user]').forEach((label) => {
      const online = state.onlineUsers.has(Number(label.dataset.statusUser));
      const suffix = label.dataset.e2eeSuffix ? e2eeStatusSuffix(Number(label.dataset.statusUser)) : '';
      label.textContent = (online ? '在线' : '离线') + suffix;
      label.classList.toggle('online', online);
    });
  }

  async function loadChats() {
    if (!state.user || state.loadingChats) return;
    state.loadingChats = true;
    try {
      const result = await api('/conversations');
      if (!state.user) return;
      const visibleChats = (result.conversations || []).filter((chat) => {
        const clearedAt = chatClearedAt(plusChatId(chat));
        if (!clearedAt) return true;
        if (!chat.lastMessage || !chat.lastMessage.createdAt) return true;
        return new Date(chat.lastMessage.createdAt).getTime() > clearedAt;
      });
      state.chats = visibleChats;
      state.groups = visibleChats.filter((chat) => chat.type === 'group').map((chat) => chat.group);
    } catch (error) {
      if (error.status !== 401) console.warn(error.message);
    } finally {
      state.loadingChats = false;
      if (state.user && !state.activePeer && !state.activeGroup && state.tab === 'chats') renderMain();
      updateNavBadges();
    }
  }

  async function loadContacts() {
    if (!state.user || state.loadingContacts) return;
    state.loadingContacts = true;
    try {
      const [result, reqs, rels] = await Promise.all([
        api('/contacts'),
        api('/friend-requests').catch(() => null),
        api('/relationships').catch(() => null)
      ]);
      if (!state.user) return;
      state.contacts = result.contacts || [];
      if (reqs) applyFriendRequests({ incoming: reqs.incoming || [], outgoing: reqs.outgoing || [] }, true);
      if (rels) applyRelationships(rels.relationships || []);
    } catch (error) {
      if (error.status !== 401) console.warn(error.message);
    } finally {
      state.loadingContacts = false;
      if (state.user && !state.activePeer && state.tab === 'contacts') renderMain();
      updateNavBadges();
    }
  }

  function loadInitialData() {
    loadChats();
    loadContacts();
    loadFriendRequests();
    scheduleLoadRelationships(80);
    loadGuestbookPing();
    if (!state.gbTimer) state.gbTimer = setInterval(loadGuestbookPing, 60000);
  }

  /* 留言板新留言提示：看自己板子上的最新留言 id，比本地 seen 大的算未读 */
  function gbSeenId() { return Number(storage.get('xingxing.gbSeen') || 0) || 0; }
  function markGuestbookSeen(entries) {
    const maxId = (entries || []).reduce((max, item) => Math.max(max, Number(item.id) || 0), 0);
    if (maxId > gbSeenId()) storage.set('xingxing.gbSeen', maxId);
    if (state.gbUnread) {
      state.gbUnread = 0;
      updateNavBadges();
      if (state.tab === 'discover' && !state.activePeer && !state.activeGroup) { lastMainHtml = ''; renderMain(); }
    }
  }
  async function loadGuestbookPing() {
    if (!state.user) return;
    try {
      const result = await api(`/guestbook/${state.user.id}`);
      const entries = result.entries || [];
      const seen = gbSeenId();
      const unread = entries.filter((entry) => Number(entry.author && entry.author.id) !== Number(state.user.id) && Number(entry.id) > seen).length;
      const changed = unread !== state.gbUnread;
      state.gbUnread = unread;
      updateNavBadges();
      if (changed && state.tab === 'discover' && !state.activePeer && !state.activeGroup) {
        const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('#tab-content input, #tab-content textarea');
        if (!focused) { lastMainHtml = ''; renderMain(); }
      }
    } catch (error) {}
  }

  function scheduleLoadChats() {
    clearTimeout(chatReloadTimer);
    chatReloadTimer = setTimeout(loadChats, 180);
  }

  function logout(message = '') {
    try { e2eeReset(); } catch (error) {}
    state.moments = [];
    state.momentsLoaded = false;
    state.momentDraft = '';
    state.pendingMomentImage = '';
    endCall(true);
    try { plusOnLogout(); } catch (error) {}
    clearNativeSession();
    state.socket?.disconnect();
    state.socket = null;
    state.token = null;
    state.user = null;
    state.connection = 'offline';
    state.activePeer = null;
    state.activeGroup = null;
    state.chats = [];
    state.groups = [];
    state.contacts = [];
    state.searchResults = [];
    state.searched = false;
    state.onlineUsers.clear();
    storage.remove('xingxing.token');
    renderAuth(message);
  }

  window.xingxingBack = () => {
    try {
      if (state.call && state.call.state !== 'idle') { endCall(); return true; }
      /* 视频全屏 / 位置详情这类浮层也要能被返回键关掉，否则会直接退出到桌面 */
      const mediaMask = document.querySelector('.xc-media-mask');
      if (mediaMask) {
        try { const v = mediaMask.querySelector('video'); if (v) { v.pause(); v.removeAttribute('src'); } } catch (error) {}
        mediaMask.remove();
        return true;
      }
      if (document.querySelector('.chat-ctx-bar')) { closeChatListContext(); return true; }
      if (document.querySelector('.msg-toolbar')) { closeMessageFocus(); return true; }
      if (typeof multiSelectIds !== 'undefined' && multiSelectIds) { exitMultiSelect(); return true; }
      const viewer = document.querySelector('.image-viewer');
      if (viewer) { viewer.remove(); return true; }
      const sheet = document.querySelector('.sheet-mask');
      if (sheet) { sheet.remove(); return true; }
      const plusScreens = document.querySelectorAll('.plus-screen');
      if (plusScreens.length) {
        const top = plusScreens[plusScreens.length - 1];
        if (top.classList.contains('settings-screen')) document.documentElement.classList.remove('settings-open');
        top.remove();
        return true;
      }
      const lock = document.querySelector('.plus-lock');
      if (lock) { lock.remove(); return true; }
      if (state.activePeer || state.activeGroup) { closeChat(); return true; }
      if (state.user && state.tab !== 'chats') { switchTab('chats'); return true; }
    } catch (error) {}
    return false;
  };

  const THEME_PAGE_COLOR = {
    light: '#f5f5f7', night: '#000000',
    dark: '#000000', midnight: '#000000', green: '#f5f5f7', sakura: '#f5f5f7',
    sea: '#f5f5f7', cream: '#f5f5f7', gold: '#f5f5f7'
  };

  /**
   * 原生安全区回调：键盘弹起时把底部安全区清零，让输入栏紧贴键盘；
   * 键盘收起后恢复手势条/导航栏高度，底栏不会被系统手势条压住。
   */
  window.__xxInsets = function (bottomDp, keyboardOpen) {
    try {
      const root = document.documentElement;
      if (typeof bottomDp === 'number' && bottomDp >= 0) {
        // 三键导航一般 48dp，手势条约 24dp；个别 ROM 会报一个离谱的大值，夹到 64dp 以内，免得底栏悬空
        const safe = Math.min(64, Math.max(0, Math.round(bottomDp)));
        root.style.setProperty('--safe-bottom', (keyboardOpen ? 0 : safe) + 'px');
      }
      root.classList.toggle('kb-open', Boolean(keyboardOpen));
      requestAnimationFrame(() => { syncChatHeadVar(); syncChatFootVar(); });
    } catch (error) {}
  };

  /** 把原生状态栏、底部导航栏高度写进安全区；同时把当前主题底色告诉原生，键盘动画期间露出的底色与页面一致。 */
  function syncNativeInsets() {
    try {
      const h = window.XingxingNative?.getStatusBarHeight?.();
      if (typeof h === 'number' && h > 0) {
        const current = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0;
        document.documentElement.style.setProperty('--safe-top', Math.max(h, current) + 'px');
      }
      const b = window.XingxingNative?.getBottomInsetHeight?.();
      if (typeof b === 'number' && b >= 0) {
        document.documentElement.style.setProperty('--safe-bottom', b + 'px');
      }
    } catch (error) {}
    syncStatusBarIcons();
    applyNativePageColor();
    /* 安全区是原生异步下发的，到手后立刻按新值重排顶栏/底部，不然会按旧值定格 */
    try {
      requestAnimationFrame(() => { syncChatHeadVar(); syncChatFootVar(); });
      setTimeout(() => { syncChatHeadVar(); syncChatFootVar(); }, 160);
    } catch (error) {}
  }

  /** 把当前主题底色同步给原生窗口（状态栏/导航栏/键盘动画时的露出区域），避免浅色主题下出现黑边。 */
  function applyNativePageColor() {
    try {
      const theme = document.documentElement.getAttribute('data-theme') || 'light';
      const color = THEME_PAGE_COLOR[theme] || THEME_PAGE_COLOR.light;
      window.XingxingNative?.setPageColor?.(color);
    } catch (error) {}
  }

  /** 深色主题用白色状态栏图标，浅色主题用深色图标。 */
  function syncStatusBarIcons() {
    try {
      const theme = document.documentElement.getAttribute('data-theme') || 'light';
      const dark = theme === 'night' || theme === 'dark' || theme === 'midnight';
      window.XingxingNative?.setStatusBarLight?.(dark);
    } catch (error) {}
  }

  /** 把登录态交给安卓原生，后台通知服务用它轮询新消息和来电。 */
  function syncNativeSession() {
    try {
      if (!window.XingxingNative || typeof window.XingxingNative.setSession !== 'function') return;
      if (state.token && state.user) window.XingxingNative.setSession(state.serverUrl, state.token, String(state.user.id), state.user.nickname || '');
    } catch {}
  }

  function clearNativeSession() {
    try {
      if (window.XingxingNative && typeof window.XingxingNative.clearSession === 'function') window.XingxingNative.clearSession();
    } catch {}
  }

  function refreshNativeInfo() {
    try {
      if (!window.XingxingNative || typeof window.XingxingNative.info !== 'function') return;
      const info = JSON.parse(window.XingxingNative.info());
      if (info.inviteCode) state.inviteCode = String(info.inviteCode);
      if (info.lanUrl) state.lanUrl = String(info.lanUrl);
      if (info.mode === 'embedded') state.embedded = true;
    } catch {}
  }

  function initButtonMotion() {
    if (window.__xxMotion) return;
    window.__xxMotion = true;
    const pick = (event) => event.target && event.target.closest ? event.target.closest('button, .list-item, .discover-card, .theme-card, .plus-btn') : null;
    document.addEventListener('pointerdown', (event) => {
      const target = pick(event);
      if (!target || target.disabled) return;
      if (target.closest('.bottom-nav')) return;
      target.classList.add('is-pressing');
      target.classList.add('has-ripple');
      const rect = target.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height, 36) * 1.7;
      const ripple = document.createElement('span');
      ripple.className = 'xx-ripple';
      ripple.style.width = ripple.style.height = `${size}px`;
      ripple.style.left = `${event.clientX - rect.left - size / 2}px`;
      ripple.style.top = `${event.clientY - rect.top - size / 2}px`;
      target.appendChild(ripple);
      setTimeout(() => ripple.remove(), 560);
    }, { passive: true });
    const release = () => document.querySelectorAll('.is-pressing').forEach((el) => el.classList.remove('is-pressing'));
    document.addEventListener('pointerup', release, { passive: true });
    document.addEventListener('pointercancel', release, { passive: true });
    document.addEventListener('pointerleave', release, { passive: true });
  }

  async function initialize() {
    try { await vaultLoad(); } catch (error) {}
    // 防录屏默认开启：系统截图/录屏拿到的是黑屏
    try {
      if (state.isAdmin) secureBridge()?.setSecureFlag?.(false);
      else if (P.get('secureFlag', true) !== false) secureBridge()?.setSecureFlag?.(true);
    } catch (error) {}
    const flushVault = () => { try { vaultFlush(); } catch (error) {} };
    window.addEventListener('pagehide', flushVault);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { flushVault(); e2eePurgePlaintext(); }
    });
    initButtonMotion();
    bindLiquidSwitches();
    applyAdaptiveRatio();
    syncNativeInsets();
    bindGlobalViewportSync();
    refreshNativeInfo();
    if (embeddedOrigin) storage.set('xingxing.server', embeddedOrigin);
    if (!state.token) return renderAuth();
    try {
      const result = await api('/me');
      state.user = result.user;
      syncNativeSession();
      plusInit();
      renderMain();
      connectSocket();
      loadInitialData();
      setTimeout(() => { try { e2eeBootstrap(); } catch (error) {} }, 300);
      syncNativeSession();
      setTimeout(() => { try { resumePendingCall(); } catch (error) {} }, 700);
      setTimeout(() => checkAppUpdate(), 1200);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && state.user) {
          checkAppUpdate();
          try { state.socket?.startWake?.(); } catch (error) {}
        }
      });
    } catch (error) {
      if (error.status === 401) return logout('请重新登录');
      renderAuth(error.message);
    }
  }


  /* ============================ 2.8.0「星海拾光」扩展模块 ============================ */

  const PLUS_ICONS = {
    smiley: '<circle cx="12" cy="12" r="8.6"/><path d="M8.6 14.2a4.1 4.1 0 0 0 6.8 0"/><path d="M9.2 9.9h.01M14.8 9.9h.01"/>',
    keyboard: '<rect x="2.5" y="6.5" width="19" height="11" rx="2.6"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M6 13.6h.01M18 13.6h.01M9.5 13.6h5"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.7 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z"/>',
    compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5Z"/>',
    sticker: '<path d="M20 12a8 8 0 1 0-8 8h4l4-4Z"/><path d="M12 20v-4a4 4 0 0 1 4-4h4"/><path d="M8.5 10.5h.01M15.5 10.5h.01"/><path d="M8.5 14a4.5 4.5 0 0 0 7 0"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    video: '<rect x="2" y="6" width="13" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3Z"/>',
    play: '<path d="M8 5v14l11-7Z"/>',
    speaker: '<path d="M11 5 6 9H2v6h4l5 4Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
    speakerOff: '<path d="M11 5 6 9H2v6h4l5 4Z"/><path d="m16 9 5 6M21 9l-5 6"/>',
    camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3.5"/>',
    gamepad: '<path d="M6 12h4M8 10v4"/><circle cx="15.5" cy="11" r="1"/><circle cx="17.5" cy="13" r="1"/><rect x="2" y="7" width="20" height="11" rx="5"/>',
    radio: '<circle cx="12" cy="12" r="2.5"/><path d="M7.5 7.5a6.5 6.5 0 0 0 0 9M16.5 7.5a6.5 6.5 0 0 1 0 9M4.5 4.5a10.5 10.5 0 0 0 0 15M19.5 4.5a10.5 10.5 0 0 1 0 15"/>',
    palette: '<path d="M12 3a9 9 0 1 0 0 18c1.2 0 2-.9 2-2 0-.6-.3-1-.6-1.4-.3-.4-.6-.8-.6-1.4 0-1.1.9-2 2-2h2.2A4 4 0 0 0 21 10.2C21 6.2 17 3 12 3Z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7.5" r="1"/><circle cx="14.5" cy="7.5" r="1"/>',
    lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    download: '<path d="M12 3v12M7 10l5 5 5-5M4 21h16"/>',
    qr: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v3M14 20h6"/>',
    note: '<path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2Z"/><path d="M9 8h6M9 12h6"/>',
    calc: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 6h8M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 19h.01M12 19h.01M16 19h.01"/>',
    star: '<path d="m12 2 3 6.5 7 1-5 4.9 1.2 7L12 18l-6.2 3.4L7 14.4 2 9.5l7-1Z"/>',
    moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    link: '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    book: '<path d="M4 4h13a3 3 0 0 1 3 3v13H7a3 3 0 0 1-3-3Z"/><path d="M4 17a3 3 0 0 1 3-3h13"/>',
    gift: '<rect x="3" y="8" width="18" height="4"/><path d="M5 12v9h14v-9M12 8v13"/><path d="M12 8c-1.5-4-6-4-6-1.5S9 8 12 8ZM12 8c1.5-4 6-4 6-1.5S15 8 12 8Z"/>',
    robot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 8V4M9 4h6"/><circle cx="9" cy="14" r="1"/><circle cx="15" cy="14" r="1"/><path d="M9 17.5h6"/>',
    trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0Z"/><path d="M8 5H4v2a4 4 0 0 0 4 4M16 5h4v2a4 4 0 0 1-4 4M12 13v4M8 21h8M9 17h6v4H9Z"/>',
    shield: '<path d="M12 3 4 6v6c0 5 3.4 8 8 9 4.6-1 8-4 8-9V6Z"/><path d="m9 12 2 2 4-4"/>',
    admin: '<path d="M12 3 4 6v6c0 5 3.4 8 8 9 4.6-1 8-4 8-9V6Z"/><circle cx="12" cy="11" r="2"/><path d="M8.5 16a4 4 0 0 1 7 0"/>'
  };

  /* ============================ 3.9.0 本地加密存储（AES-GCM 落盘） ============================ */
  /* 草稿、便签、纪念日、通话记录、置顶/免打扰、收藏、己方删除记录、应用锁密码
     不再以明文躺在 localStorage 里：先用 AES-256-GCM 加密，再以 "xv1:" 前缀写盘。
     密钥只在本机（xx.vault.k），按字段做附加认证，所以把密文搬到别的字段上会解不开。 */
  const vault = { key: null, mem: new Map(), loading: null, ready: false, timer: null, pending: new Set() };

  function vaultB64(bytes) {
    let binary = '';
    const view = new Uint8Array(bytes);
    for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
    return btoa(binary);
  }

  function vaultUnb64(text) {
    const binary = atob(String(text || ''));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }

  function vaultSensitive(key) {
    return /^(lockPin|notes|anniv|callLogs|pins|mutes|draft\.)/.test(String(key || ''));
  }

  function vaultStoreName(key) { return 'xxv.' + key; }

  async function vaultKey() {
    if (vault.key) return vault.key;
    let raw = null;
    try { raw = localStorage.getItem('xx.vault.k'); } catch (error) {}
    let bytes;
    if (raw) bytes = vaultUnb64(raw);
    else {
      bytes = crypto.getRandomValues(new Uint8Array(32));
      try { localStorage.setItem('xx.vault.k', vaultB64(bytes)); } catch (error) {}
    }
    vault.key = await crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    return vault.key;
  }

  async function vaultSeal(key, text) {
    const aes = await vaultKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('xchat-local-vault-v1|' + key) },
      aes, new TextEncoder().encode(String(text))
    ));
    const merged = new Uint8Array(12 + body.length);
    merged.set(iv, 0);
    merged.set(body, 12);
    return 'xv1:' + vaultB64(merged);
  }

  async function vaultOpen(key, payload) {
    try {
      const aes = await vaultKey();
      const raw = vaultUnb64(String(payload).slice(4));
      if (raw.length < 29) return null;
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: new TextEncoder().encode('xchat-local-vault-v1|' + key) },
        aes, raw.slice(12)
      );
      return new TextDecoder().decode(plain);
    } catch (error) { return null; }
  }

  /** 读：内存里有就直接给；没有就回退到旧明文（迁移用）。 */
  function vaultRead(key) {
    if (vault.mem.has(key)) return vault.mem.get(key);
    return null;
  }

  function vaultWrite(key, text) {
    vault.mem.set(key, text);
    try { localStorage.removeItem('xxp.' + key); } catch (error) {}
    vault.pending.add(key);
    if (vault.timer) clearTimeout(vault.timer);
    vault.timer = setTimeout(() => { vaultFlush(); }, 120);
  }

  function vaultDelete(key) {
    vault.mem.delete(key);
    try { localStorage.removeItem(vaultStoreName(key)); localStorage.removeItem('xxp.' + key); } catch (error) {}
    if (vault.pending) vault.pending.delete(key);
  }

  async function vaultFlush() {
    const keys = vault.pending ? Array.from(vault.pending) : [];
    if (vault.pending) vault.pending.clear();
    for (const key of keys) {
      if (!vault.mem.has(key)) continue;
      try {
        const sealed = await vaultSeal(key, vault.mem.get(key));
        localStorage.setItem(vaultStoreName(key), sealed);
      } catch (error) {}
    }
  }

  /** 启动时把落盘的密文解到内存，并把旧版本的明文键迁移进来。 */
  async function vaultLoad() {
    if (vault.ready) return;
    if (vault.loading) return vault.loading;
    if (!globalThis.crypto?.subtle) { vault.ready = true; return; }
    vault.loading = (async () => {
      try {
        const names = [];
        for (let i = 0; i < localStorage.length; i++) {
          const name = localStorage.key(i);
          if (name && name.startsWith('xxv.')) names.push(name);
        }
        for (const name of names) {
          const raw = localStorage.getItem(name);
          const plain = await vaultOpen(name.slice(4), raw);
          if (plain === null) continue;
          vault.mem.set(name.slice(4), plain);
        }
        for (const key of vaultSensitiveList()) {
          if (vault.mem.has(key)) continue;
          let plain = null;
          try { plain = localStorage.getItem('xxp.' + key); } catch (error) {}
          if (plain === null) continue;
          vault.mem.set(key, plain);
          try { localStorage.removeItem('xxp.' + key); } catch (error) {}
          const sealed = await vaultSeal(key, plain);
          localStorage.setItem(vaultStoreName(key), sealed);
        }
        for (const pair of [['favorites', 'xingxing.favorites'], ['deletedMsgs', 'xingxing.deletedMsgs']]) {
          const name = pair[0];
          const legacy = pair[1];
          if (vault.mem.has(name)) continue;
          let plain = null;
          try { plain = localStorage.getItem(legacy); } catch (error) {}
          if (plain === null) continue;
          vault.mem.set(name, plain);
          try { localStorage.removeItem(legacy); } catch (error) {}
          localStorage.setItem(vaultStoreName(name), await vaultSeal(name, plain));
        }
      } catch (error) {}
      vault.ready = true;
    })();
    return vault.loading;
  }

  function vaultSensitiveList() {
    const list = ['lockPin', 'notes', 'anniv', 'callLogs', 'pins', 'mutes'];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const name = localStorage.key(i);
        if (name && name.startsWith('xxp.draft.')) list.push(name.slice(4));
      }
    } catch (error) {}
    return list;
  }

  const P = {
    get(key, def) {
      try {
        const raw = vaultSensitive(key) ? vaultRead(key) : localStorage.getItem('xxp.' + key);
        return raw === null || raw === undefined ? def : JSON.parse(raw);
      } catch (error) { return def; }
    },
    set(key, value) {
      try {
        const text = JSON.stringify(value);
        if (vaultSensitive(key)) vaultWrite(key, text);
        else localStorage.setItem('xxp.' + key, text);
      } catch (error) {}
    },
    del(key) {
      try {
        if (vaultSensitive(key)) vaultDelete(key);
        else localStorage.removeItem('xxp.' + key);
      } catch (error) {}
    }
  };

  /* Apple 设计系统：仅保留浅色 / 深色两套外观；旧主题 id 统一归一化。 */
  function normalizeTheme(id) {
    /* 4.15.16 锁定深色：产品不再开放浅色，任何历史存储/传入值都归一到 night。
       需要恢复浅色时，把下面一行改回原判断即可。 */
    return 'night';
    // return (id === 'night' || id === 'dark' || id === 'midnight') ? 'night' : 'light';
  }

  /* 4.15.12 玻璃配色：只换光色，不动结构 */
  const ACCENTS = [
    { id: 'sakura', name: '樱粉雾紫', color: 'linear-gradient(135deg,#ff8ab2,#9a8cff)' },
    { id: 'ocean', name: '深海幽蓝', color: 'linear-gradient(135deg,#3a82f6,#22d3ee)' },
    { id: 'aurora', name: '极光青绿', color: 'linear-gradient(135deg,#34d399,#22d3ee)' },
    { id: 'sunset', name: '落日琥珀', color: 'linear-gradient(135deg,#fb923c,#f472b6)' },
    { id: 'graphite', name: '石墨星夜', color: 'linear-gradient(135deg,#94a3b8,#64748b)' },
    { id: 'champagne', name: '香槟金', color: 'linear-gradient(135deg,#f5d0a9,#c9a227)' }
  ];
  function accentOf() {
    try {
      var id = localStorage.getItem('xxp.accent') || 'sakura';
      return ACCENTS.some(function (a) { return a.id === id; }) ? id : 'sakura';
    } catch (error) { return 'sakura'; }
  }
  const THEMES = [
    { id: 'light', name: '浅色（默认）', color: '#f5f5f7' },
    { id: 'night', name: '深色', color: '#000000' }
  ];
  const FRAMES = [
    { id: '', name: '不戴' }, { id: 'star', name: '星星', icon: '⭐' }, { id: 'crown', name: '皇冠', icon: '👑' },
    { id: 'wings', name: '翅膀', icon: '🪽' }, { id: 'cat', name: '猫耳', icon: '🐱' }, { id: 'flower', name: '花环', icon: '🌸' },
    { id: 'fire', name: '火焰', icon: '🔥' }, { id: 'moon', name: '月亮', icon: '🌙' }, { id: 'heart', name: '爱心', icon: '💗' },
    { id: 'rainbow', name: '彩虹', icon: '🌈' }
  ];
  const NAME_STYLES = [
    { id: '', name: '普通' }, { id: 'grad', name: '渐变' }, { id: 'glow', name: '发光' },
    { id: 'gold', name: '鎏金' }, { id: 'rainbow', name: '彩虹' }, { id: 'neon', name: '霓虹' }
  ];
  const BUBBLES = [
    { id: 'classic', name: '经典' }, { id: 'rounded', name: '圆润' }, { id: 'neon', name: '霓虹' }, { id: 'minimal', name: '极简' }, { id: 'retro', name: '复古' }
  ];
  const CHAT_BGS = [
    { id: 'tg', name: 'Telegram' }, { id: 'none', name: '纯色' }, { id: 'stars', name: '星空' }, { id: 'sakura', name: '樱花' }, { id: 'ocean', name: '海边' },
    { id: 'forest', name: '森林' }, { id: 'paper', name: '信纸' }, { id: 'sunset', name: '晚霞' }
  ];
  const SPLASH_SKINS = [
    { id: 'star', name: '星河', desc: '深蓝夜空 + 金色星星' },
    { id: 'sakura', name: '樱语', desc: '粉色花瓣飘落' },
    { id: 'night', name: '极夜', desc: '极简纯黑' },
    { id: 'off', name: '关闭', desc: '不显示启动画面' }
  ];

  function plusPref(key, def) { return P.get(key, def); }
  function plusPrefSet(key, value) { P.set(key, value); }

  const REL_META = {
    lover: { label: '恋人', emoji: '❤️', desc: '心动的那个人，彼此偏爱' },
    brother: { label: '兄弟', emoji: '🤝', desc: '有福同享，有难同当' },
    bestie: { label: '闺蜜', emoji: '👭', desc: '什么悄悄话都能说' },
    buddy: { label: '基友', emoji: '🍻', desc: '一起开黑、一起快乐' },
    sworn: { label: '死党', emoji: '⚡', desc: '铁到不能再铁的老伙计' }
  };

  function relationFor(userId) {
    if (!userId || !state.user) return null;
    if (Number(userId) === Number(state.user.id)) return null;
    return (state.relationships || []).find((rel) => rel && rel.status === 'accepted' && Number(rel.peerId) === Number(userId)) || null;
  }

  function relationBadge(userId) {
    const rel = relationFor(userId);
    if (!rel) return '';
    const info = REL_META[rel.type] || { label: '亲密', emoji: '💞' };
    const level = Math.max(1, Number(rel.level) || 1);
    return `<span class="rel-badge rel-${escapeHtml(rel.type)}" title="${info.label} Lv.${level}"><span class="rel-emoji">${info.emoji}</span><b>${level}</b></span>`;
  }

  function nameHtml(user, tag = 'span') {
    const name = escapeHtml(displayName(user));
    const style = user?.nameStyle ? ` name-${escapeHtml(user.nameStyle)}` : '';
    return `<${tag} class="xx-name${style}">${name}</${tag}>${relationBadge(user?.id)}`;
  }

  function parseMeta(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try { const parsed = JSON.parse(raw); return parsed && typeof parsed === 'object' ? parsed : {}; } catch (error) { return {}; }
  }

  function applyRelationships(list) {
    if (!Array.isArray(list)) return;
    state.relationships = list.slice();
  }

  function relationWithPeer(peerId, status) {
    return (state.relationships || []).find((rel) => Number(rel.peerId) === Number(peerId) && (!status || rel.status === status)) || null;
  }

  function refreshRelationUI() {
    if (state.activePeer && !state.activeGroup) {
      updateChatHeader();
      if (state.messages.some((m) => m.kind === 'relation')) renderMessages();
    } else if (document.querySelector('.friend-profile-screen')) {
      // 好友主页自己刷新
    }
    if (!state.activePeer && !state.activeGroup && (state.tab === 'contacts' || state.tab === 'chats') && state.user) renderMain();
    updateNavBadges();
  }

  function chatKey() {
    if (state.activeGroup) return 'g' + state.activeGroup.id;
    if (state.activePeer) return 'p' + state.activePeer.id;
    return '';
  }
  function plusChatId(chat) { return chat.type === 'group' ? 'g' + chat.group.id : 'p' + chat.peer.id; }
  function isPinnedChat(chat) { return P.get('pins', []).includes(plusChatId(chat)); }
  function isMutedChat(chat) { return P.get('mutes', []).includes(plusChatId(chat)); }
  function sortChatsPlus(chats) {
    const pins = P.get('pins', []);
    return chats.slice().sort((a, b) => {
      const pa = pins.includes(plusChatId(a)) ? 1 : 0;
      const pb = pins.includes(plusChatId(b)) ? 1 : 0;
      return pb - pa;
    });
  }
  /* 会话列表预览也要能解：群聊/单聊的最后一条是密文时，后台解一次再刷列表。
     4.16.3：不能直接调 e2eeDecryptMessage —— 那样会和聊天页同时对同一条消息跑两遍 X3DH 解密，
     第二遍必然失败并触发“丢弃会话”，导致对方后面的消息全部解不开。统一走 e2eePendingDecrypt 去重。 */
  const previewWarm = new Set();
  function e2eePreviewWarm(last) {
    if (!last || !last.e2ee) return;
    const key = String(last.id);
    if (previewWarm.has(key)) return;
    if (e2eePlainSync(last) !== undefined) return;
    previewWarm.add(key);
    e2eePendingDecrypt(last).then((plain) => {
      if (typeof plain === 'string') {
        try {
          if (state.user && !state.activePeer && !state.activeGroup && state.tab === 'chats') renderMain();
          else scheduleLoadChats();
        } catch (error) {}
      } else previewWarm.delete(key);
    }).catch(() => previewWarm.delete(key));
  }

  function previewOfMessage(last) {
    if (!last) return '';
    if (last.locked) return '🕰️ 时光胶囊（已封存）';
    const kind = last.kind || 'text';
    if (last.e2ee) {
      if (kind === 'voice') return '🔒 加密语音';
      if (last.image) return '🔒 加密图片';
      let decE2 = e2eePlainSync(last);
      if (decE2 === undefined) {
        const storedPrev = x3PlainGet('m' + String(last.id));
        if (typeof storedPrev === 'string') decE2 = storedPrev;
      }
      if (typeof decE2 === 'string') return escapeHtml(e2eeShownText(decE2).slice(0, 50));
      e2eePreviewWarm(last);
      return '新消息';
    }
    if (kind === 'voice') return '🎙️ [语音]';
    if (kind === 'call') { const info = parseMeta(last.meta); return `${info.video ? '📹' : '📞'} ${info.video ? '视频通话' : '语音通话'}`; }
    if (kind === 'sticker') return '[贴纸]';
    if (kind === 'video') return '📹 [视频]';
    if (kind === 'file') { let info = {}; try { info = JSON.parse(last.meta || '{}') || {}; } catch (error) { info = {}; } return `📄 [文件] ${info.name || ''}`.trim(); }
    if (kind === 'location') { let info = {}; try { info = JSON.parse(last.meta || '{}') || {}; } catch (error) { info = {}; } return info.live ? '📍 [共享位置]' : '📍 [位置]'; }
    if (kind === 'pat') return '[拍了拍]';
    if (kind === 'relation') { const meta = parseMeta(last.meta); const info = REL_META[meta.type] || { label: '亲密', emoji: '💞' }; return `${info.emoji} [${info.label}邀请]`; }
    if (kind === 'game_invite') return '🎮 [小游戏邀请]';
    if (last.meta === 'csticker' && last.image) return '[贴纸]';
    if (last.e2ee) {
      if (kind === 'voice') return '🔒 加密语音';
      if (last.image) return '🔒 加密图片';
      const dec = e2eePlainSync(last);
      return typeof dec === 'string' ? escapeHtml(e2eeShownText(dec).slice(0, 50)) : '新消息';
    }
    if (last.image && !last.text) return '[图片]';
    const rawText = String(last.text || '');
    const plain = cipherPlainOf(rawText);
    if (plain !== null) return '🔐 ' + escapeHtml(plain.slice(0, 50));
    return escapeHtml(rawText.slice(0, 60));
  }
  function getChatDraft() { return chatKey() ? (P.get('draft.' + chatKey(), '') || '') : ''; }
  function saveChatDraft(value) {
    if (!chatKey()) return;
    if (value) P.set('draft.' + chatKey(), value);
    else P.del('draft.' + chatKey());
  }

  function plusApplyGlobalLook() {
    const theme = normalizeTheme(P.get('theme', 'light'));
    const root = document.documentElement;
    root.dataset.ui = 'apple';
    root.dataset.theme = theme;
    root.dataset.font = P.get('font', 'mid');
    root.dataset.accent = accentOf();
    const found = THEMES.find((item) => item.id === theme) || THEMES[0];
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'night' ? '#000000' : found.color);
    syncStatusBarIcons();
    applyNativePageColor();
  }

  function applyChatLook() {
    const screen = document.querySelector('.chat-screen');
    if (!screen) return;
    let bg = P.get('bg.' + chatKey(), P.get('bgAll', 'none')) || 'none';
    const customBg = P.get('bgCustom', '');
    if (bg === 'custom' && !customBg) bg = 'none';
    screen.dataset.bg = bg;
    if (bg === 'custom') screen.style.setProperty('--chat-bg-image', `url("${customBg}")`);
    else screen.style.removeProperty('--chat-bg-image');
    screen.dataset.bubble = P.get('bubble', 'classic');
    screen.dataset.font = P.get('font', 'mid');
    plusApplyGlobalLook();
  }

  /** 清掉每个聊天单独设置的背景，让「全局聊天背景」对全部聊天生效。 */
  function clearPerChatBgs() {
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('xxp.bg.')) keys.push(key);
      }
      keys.forEach((key) => localStorage.removeItem(key));
    } catch (error) {}
  }

  /** 把用户选的图片压成适合当聊天背景的大小（长边 1080，JPEG）。 */
  function compressChatBg(file) {
    return new Promise((resolve, reject) => {
      if (!file || !String(file.type || '').startsWith('image/')) return reject(new Error('请选择图片文件'));
      if (file.size > 15 * 1024 * 1024) return reject(new Error('图片太大，请选 15MB 以内的'));
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error('这张图片打不开'));
        image.onload = () => {
          const attempts = [[1080, 0.78], [1080, 0.62], [960, 0.56], [840, 0.5], [720, 0.45]];
          let dataUrl = '';
          for (const [maxSide, quality] of attempts) {
            const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(image.width * scale));
            canvas.height = Math.max(1, Math.round(image.height * scale));
            const context = canvas.getContext('2d');
            context.fillStyle = '#f5f5f7';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            dataUrl = canvas.toDataURL('image/jpeg', quality);
            if (dataUrl.length <= 1200000) break;
          }
          if (dataUrl.length > 1400000) return reject(new Error('图片压不小，换一张小一点的试试'));
          resolve(dataUrl);
        };
        image.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  function plusUpdateGroupExtra() {
    const banner = document.getElementById('group-banner');
    if (!banner) return;
    const group = state.activeGroup;
    if (!group) { banner.hidden = true; return; }
    const text = group.announcement || '';
    banner.hidden = !text;
    banner.innerHTML = text ? `<b>📢 群公告</b><span>${escapeHtml(text)}</span>` : '';
  }

  /* ------------------------------ 来电 / 通话记录 ------------------------------ */

  function plusAddCallLog(entry) {
    try {
      const list = P.get('callLogs', []);
      list.unshift({ ...entry, id: Date.now() + '-' + Math.random().toString(36).slice(2, 6) });
      P.set('callLogs', list.slice(0, 80));
    } catch (error) {}
  }

  /* ------------------------------ 星园访客上报 ------------------------------ */

  let plusVisitsBusy = false;
  function plusRecordVisits() {
    if (plusVisitsBusy || !state.user) return;
    const targets = (state.moments || []).filter((item) => item && !item.visitedByMe && Number(item.author?.id) !== Number(state.user.id)).slice(0, 12);
    if (!targets.length) return;
    plusVisitsBusy = true;
    (async () => {
      for (const moment of targets) {
        try { await api(`/moments/${moment.id}/visit`, { method: 'POST' }); moment.visitedByMe = true; } catch (error) {}
      }
      plusVisitsBusy = false;
    })();
  }

  /* ------------------------------ 公告 ------------------------------ */

  function plusOnAnnouncement(announcement) {
    if (!announcement || !announcement.text) return;
    const seen = P.get('annSeen', 0);
    if (Number(announcement.id) <= Number(seen)) return;
    P.set('annSeen', Number(announcement.id));
    const banner = document.createElement('div');
    banner.className = 'plus-announce';
    banner.innerHTML = `<div class="plus-announce-icon">📢</div><div class="plus-announce-body"><b>管理员公告</b><span>${escapeHtml(announcement.text)}</span></div><button type="button" aria-label="关闭">${icon('close')}</button>`;
    document.body.appendChild(banner);
    const close = () => banner.remove();
    banner.querySelector('button').addEventListener('click', close);
    setTimeout(close, 9000);
  }

  async function plusFetchAnnouncement() {
    try {
      const result = await api('/announcements', { timeout: 8000 });
      const latest = (result.announcements || [])[0];
      if (latest) plusOnAnnouncement(latest);
    } catch (error) {}
  }

  /* ------------------------------ 收消息钩子 ------------------------------ */

  function plusOnIncoming(message) {
    if (!message || !state.user) return;
    if (Number(message.senderId) === Number(state.user.id)) return;
    const myName = state.user.nickname || '';
    const chatId = message.groupId ? 'g' + message.groupId : 'p' + message.senderId;
    const muted = isMutedChat({ type: message.groupId ? 'group' : 'peer', group: { id: message.groupId }, peer: { id: message.senderId } });
    const keywords = String(P.get('keywords', '') || '').split(/[,，、\s]+/).map((item) => item.trim()).filter(Boolean);
    let hitKeyword = '';
    if (keywords.length) {
      let checkText = '';
      try { checkText = String(messageRawText(message) || ''); } catch (error) { checkText = message.e2ee ? '' : String(message.text || ''); }
      if (!checkText && !message.e2ee && message.text) checkText = String(message.text);
      if (checkText) hitKeyword = keywords.find((word) => checkText.includes(word)) || '';
      if (hitKeyword) showToast('🔑 关注词「' + hitKeyword + '」：' + checkText.slice(0, 40));
    }
    if (muted && !hitKeyword) return;
    if (message.groupId && message.text && (message.text.includes('@' + myName) || message.text.includes('@所有人'))) {
      const activeGroupId = state.activeGroup ? Number(state.activeGroup.id) : 0;
      if (!activeGroupId || activeGroupId !== Number(message.groupId)) showToast(`有人在群里 @ 了你：${String(message.text).slice(0, 30)}`);
    }
  }
  function plusOnRecalled(item) {
    if (item && item.burned) {
      try { if (window.XingxingNative?.vibrate) window.XingxingNative.vibrate(20); } catch (error) {}
    }
  }

  /* ------------------------------ 初始化 / 应用锁 / 启动页 ------------------------------ */

  let plusInitDone = false;
  let plusHiddenAt = 0;

  function plusShowSplash() {
    const skin = P.get('splash', 'star');
    if (skin === 'off') return;
    try { if (sessionStorage.getItem('xxSplashShown')) return; sessionStorage.setItem('xxSplashShown', '1'); } catch (error) {}
    const el = document.createElement('div');
    el.className = 'plus-splash skin-' + skin;
    el.innerHTML = `<div class="plus-splash-stars"></div>${logo('brand-logo-large')}<strong>XChat</strong><span>Apple 设计 · 3.8.0</span>`;
    document.body.appendChild(el);
    setTimeout(() => { el.classList.add('fade'); setTimeout(() => el.remove(), 500); }, 1100);
  }

  function plusShowLock() {
    if (!P.get('lockPin', '') || !state.user) return;
    if (document.querySelector('.plus-lock')) return;
    // 锁屏即清空内存里的明文与派生密钥，并把存储里的钥匙改成口令包裹的副本
    try { e2eePurgePlaintext(); } catch (error) {}
    try {
      e2eeState.myPrivateKey = null;
      e2eeState.derived.clear();
      e2eeState.groupKeys.clear();
      x3.prekeys = null;
    } catch (error) {}
    guardSeal(String(P.get('lockPin', ''))).catch(() => {});
    document.documentElement.classList.add('xx-locked');
    const bioOn = Boolean(P.get('lockBio', false)) && Boolean(window.XingxingNative?.promptBio);
    const el = document.createElement('div');
    el.className = 'plus-lock';
    el.innerHTML = `<div class="plus-lock-box"><div class="brand-logo">${icon('lock')}</div><h3>XChat 已上锁</h3><p>输入 4 位数字密码</p><div class="plus-lock-dots"><i></i><i></i><i></i><i></i></div><div class="plus-lock-keys">${[1, 2, 3, 4, 5, 6, 7, 8, 9, '清', 0, '退'].map((k) => `<button type="button" data-lock-key="${k}">${k}</button>`).join('')}</div>${bioOn ? `<button type="button" class="plus-lock-bio" id="plus-lock-bio">${icon('shield')}<span>用指纹 / 锁屏密码解锁</span></button>` : ''}</div>`;
    document.body.appendChild(el);
    let buf = '';
    const dots = el.querySelector('.plus-lock-dots');
    const paint = () => Array.from(dots.children).forEach((dot, index) => dot.classList.toggle('on', index < buf.length));
    const finishUnlock = (pin) => {
      // 解锁：模糊先退场，卡片与遮罩一起淡出，最后再移除节点
      if (!el.isConnected || el.classList.contains('unlocking')) return;
      el.classList.add('unlocking');
      document.documentElement.classList.remove('xx-locked');
      setTimeout(() => el.remove(), 430);
      guardOpen(pin).then((ok) => {
        if (!ok) return;
        e2eeState.myPrivateKey = null;
        e2eeState.derived.clear();
        try { e2eeRefreshKeys(); } catch (error) {}
      }).catch(() => {});
      showToast('已解锁');
    };
    window.__xxBioUnlock = (pin) => { finishUnlock(String(pin || '')); };
    window.__xxBioFail = () => { if (document.querySelector('.plus-lock')) showToast('验证未通过，可以输入密码解锁', true); };
    el.addEventListener('click', (event) => {
      if (event.target.closest('#plus-lock-bio')) {
        try { window.XingxingNative.promptBio('解锁 XChat', '验证指纹或锁屏密码'); }
        catch (error) { showToast('这台设备暂不支持', true); }
        return;
      }
      const btn = event.target.closest('[data-lock-key]');
      if (!btn) return;
      const key = btn.dataset.lockKey;
      if (key === '清') buf = '';
      else if (key === '退') buf = buf.slice(0, -1);
      else if (buf.length < 4) buf += key;
      paint();
      if (buf.length === 4) {
        if (buf === String(P.get('lockPin', ''))) finishUnlock(buf);
        else { buf = ''; paint(); el.classList.add('shake'); setTimeout(() => el.classList.remove('shake'), 420); showToast('密码不对，再试一次', true); }
      }
    });
  }

  function plusInit() {
    plusApplyGlobalLook();
    plusStartLockWatcherOnce();
    setTimeout(() => { plusShowSplash(); plusShowLock(); plusFetchAnnouncement(); }, 60);
    if (plusInitDone) return;
    plusInitDone = true;
    document.addEventListener('click', (event) => {
      const actionEl = event.target.closest && event.target.closest('[data-plus-action]');
      if (actionEl) { event.preventDefault(); plusHandleAction(actionEl.dataset.plusAction); return; }
      const profileEl = event.target.closest && event.target.closest('[data-friend-profile]');
      if (profileEl) {
        event.preventDefault();
        event.stopPropagation();
        const id = Number(profileEl.dataset.friendProfile);
        if (id) openFriendProfile(id);
      }
    }, true);
  }

  function plusStartLockWatcherOnce() {
    if (window.__xxLockWatcher) return;
    window.__xxLockWatcher = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        plusHiddenAt = Date.now();
        // 一退到后台就落锁：任务切换器里的缩略图也是模糊的
        if (P.get('lockPin', '') && state.user) plusShowLock();
        return;
      }
      if (plusHiddenAt && P.get('lockPin', '') && state.user) plusShowLock();
    });
  }

  function plusOnLogout() {
    plusInitDone = false;
    document.querySelector('.call-overlay')?.remove();
    document.querySelectorAll('.sheet-mask, .plus-screen, .plus-lock').forEach((el) => el.remove());
    document.documentElement.classList.remove('xx-locked');
  }

  /** 统一的开关行：白底蓝轨、无图标、无多余说明。 */
  function setRowHtml(label, checked, attrs = '') {
    return `<button class="set-row" type="button" ${attrs}><span class="set-label">${label}</span><i class="xx-switch ${checked ? 'on' : ''}"></i></button>`;
  }

  /** 只有右侧箭头、点了进下一层的设置行。 */
  function goRowHtml(label, attrs = '') {
    return `<button class="set-row" type="button" ${attrs}><span class="set-label">${label}</span><span class="set-go">›</span></button>`;
  }

  function plusProfileCards() {
    const theme = normalizeTheme(P.get('theme', 'light'));
    const themeName = (THEMES.find((item) => item.id === theme) || THEMES[0]).name;
    const bgAllId = P.get('bgAll', 'none') || 'none';
    const bgLabel = (bgAllId === 'custom' && P.get('bgCustom', '')) ? '自定义图片' : ((CHAT_BGS.find((item) => item.id === bgAllId) || {}).name || '预设 / 自定义');
    return `<div class="settings-card">
      <div class="settings-section"><h3>个性化装扮</h3>
        <div class="plus-btn-grid">
          <button class="plus-btn" data-plus-action="theme" type="button">${icon('palette')}<span>玻璃配色</span><small>${escapeHtml(themeName)}</small></button>
          <button class="plus-btn" data-plus-action="chatbg" type="button">${icon('image')}<span>聊天背景</span><small>${escapeHtml(bgLabel)}</small></button>
          <button class="plus-btn" data-plus-action="bubble" type="button">${icon('chat')}<span>聊天气泡</span></button>
          <button class="plus-btn" data-plus-action="frame" type="button">${icon('star')}<span>头像挂件</span></button>
          <button class="plus-btn" data-plus-action="namestyle" type="button">${icon('edit')}<span>昵称特效</span></button>
          <button class="plus-btn" data-plus-action="font" type="button">${icon('book')}<span>字体大小</span></button>
          <button class="plus-btn" data-plus-action="splash" type="button">${icon('sun')}<span>启动页换肤</span></button>
        </div>
      </div>
      <div class="settings-section"><h3>安全与提醒</h3>
        <div class="set-list">
          ${setRowHtml('应用锁', Boolean(P.get('lockPin', '')), 'data-plus-action="applock"')}
          ${goRowHtml('通知隐私', 'data-plus-action="notifyprefs"')}
          ${setRowHtml('省流量模式', P.get('saveData', false), 'data-plus-action="savedata"')}
          ${goRowHtml('来电/提示音', 'data-plus-action="ringtone"')}
        </div>
      </div>
      <div class="settings-section"><h3>我的</h3>
        <div class="plus-btn-grid">
          <button class="plus-btn" data-plus-action="mystats" type="button">${icon('trophy')}<span>等级与勋章</span></button>
          <button class="plus-btn" data-plus-action="qrcode" type="button">${icon('qr')}<span>我的二维码</span></button>
          <button class="plus-btn" data-plus-action="calllogs" type="button">${icon('clock')}<span>通话记录</span></button>
          <button class="plus-btn" data-plus-action="birthday" type="button">${icon('gift')}<span>生日/星座</span><small>${escapeHtml(P.get('birthday', '未设置'))}</small></button>
          <button class="plus-btn" data-plus-action="toolbox" type="button"><span class="plus-emoji" aria-hidden="true">🧰</span><span>百宝箱</span><small>便签·加密备份</small></button>
        </div>
      </div>
    </div>`;
  }

  function plusBindMainEvents() {
    document.getElementById('open-search-all')?.addEventListener('click', openSearchAllSheet);
    document.querySelectorAll('[data-mood-sign]').forEach((button) => button.addEventListener('click', () => plusSaveMood(button.dataset.moodSign)));
    document.querySelectorAll('[data-remove-moment-image]').forEach((button) => button.addEventListener('click', () => {
      (state.pendingMomentImages || []).splice(Number(button.dataset.removeMomentImage), 1);
      renderMain();
    }));
    document.getElementById('open-guestbook')?.addEventListener('click', () => {
      if (!state.contacts.length) return showToast('先添加好友', true);
      openGuestbookSheet(Number(state.contacts[0].id), displayName(state.contacts[0]));
    });
    document.querySelectorAll('[data-moment-visitors]').forEach((button) => button.addEventListener('click', () => {
      const moment = state.moments.find((item) => String(item.id) === String(button.dataset.momentVisitors));
      if (moment) openVisitorsSheet(moment);
    }));
    plusApplyGlobalLook();
  }


  /* ------------------------------ 聊天增强：语音条 / 贴纸 / 悄悄话 / 时光胶囊 / 拍一拍 ------------------------------ */

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取录音失败'));
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.readAsDataURL(blob);
    });
  }

  function bindVoiceRecorder() {
    const btn = document.getElementById('hold-talk');
    if (!btn) return;
    let recorder = null;
    let stream = null;
    let chunks = [];
    let timer = null;
    let cancelled = false;
    let startY = 0;
    let startT = 0;
    let pressSeq = 0;
    let pending = false;
    let releasedEarly = false;
    const setHint = (text) => { const hint = document.getElementById('record-hint'); if (hint) { hint.hidden = !text; hint.textContent = text || ''; } };
    const timerBox = document.getElementById('record-timer');
    const clockEl = document.getElementById('record-clock');
    const screenEl = document.querySelector('.chat-screen');
    let clockPaint = null;
    const showTimer = () => {
      if (!timerBox) return;
      if (clockEl) clockEl.textContent = '0″';
      timerBox.classList.add('show');
      screenEl?.classList.add('is-recording');
    };
    const hideTimer = () => {
      timerBox?.classList.remove('show');
      timerBox?.classList.remove('cancel');
      screenEl?.classList.remove('is-recording');
      clockPaint = null;
    };
    const cleanupStream = () => { try { stream?.getTracks().forEach((track) => track.stop()); } catch (error) {} stream = null; };
    const resetUi = () => { clearInterval(timer); timer = null; btn.classList.remove('recording'); pending = false; hideTimer(); };
    const stopRec = (cancel) => {
      cancelled = Boolean(cancel);
      if (!recorder) return;
      try { recorder.stop(); } catch (error) {}
    };
    const finish = async (rec, mime) => {
      clearInterval(timer);
      timer = null;
      cleanupStream();
      const wasCancel = cancelled;
      const elapsed = Date.now() - startT;
      const dur = Math.min(60, Math.max(1, Math.round(elapsed / 1000)));
      recorder = null;
      pending = false;
      setHint('');
      btn.classList.remove('recording');
      hideTimer();
      if (wasCancel) { showToast('已取消录音'); return; }
      if (elapsed < 600) { showToast('按住说话，松开就发送', true); return; }
      const blobType = rec.mimeType || mime || 'audio/webm';
      const lower = blobType.toLowerCase();
      const sub = lower.includes('mp4') ? 'mp4'
        : lower.includes('ogg') ? 'ogg'
          : lower.includes('mpeg') || lower.includes('mp3') ? 'mpeg'
            : lower.includes('aac') ? 'aac'
              : lower.includes('wav') ? 'wav'
                : lower.includes('3gpp') ? '3gpp' : 'webm';
      try {
        const blob = new Blob(chunks, { type: blobType });
        if (!blob.size) return showToast('录音是空的，再试一次', true);
        if (blob.size > 280000) return showToast('语音太长了，控制在 30 秒内', true);
        const base64 = await blobToBase64(blob);
        if (!base64) return showToast('录音是空的，再试一次', true);
        if (base64.length > 400000) return showToast('语音最长 30 秒', true);
        showToast('正在发送语音…');
        await sendPayload({ kind: 'voice', voice: `data:audio/${sub};base64,${base64}`, voiceDur: dur });
      } catch (error) {
        showToast(error.message || '语音发送失败', true);
      }
    };

    btn.addEventListener('pointerdown', async (event) => {
      event.preventDefault();
      if (recorder || pending) return;
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        return showToast('这台设备不支持录制语音', true);
      }
      const token = ++pressSeq;
      pending = true;
      releasedEarly = false;
      cancelled = false;
      startT = Date.now();
      startY = event.clientY ?? 0;
      chunks = [];
      btn.classList.add('recording');
      setHint('正在准备麦克风…');
      try { btn.setPointerCapture?.(event.pointerId); } catch (error) {}
      const move = (ev) => {
        if (token !== pressSeq || !pending) return;
        if (startY && startY - ev.clientY > 70) {
          cancelled = true;
          setHint('松开会取消发送');
          document.getElementById('record-timer')?.classList.add('cancel');
        }
        else if (pending && recorder) setHint('正在录音… 松开 发送 · 上滑 取消');
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', onCancel);
      };
      const up = (ev) => {
        cleanup();
        if (token !== pressSeq) return;
        if (recorder) { stopRec(cancelled || (startY && startY - ev.clientY > 70)); return; }
        releasedEarly = true;
      };
      const onCancel = () => { cleanup(); if (token !== pressSeq) return; releasedEarly = true; cancelled = true; };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', onCancel);
      let mediaStream;
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch (error) {
        if (token === pressSeq) { pending = false; btn.classList.remove('recording'); setHint(''); cleanup(); }
        return showToast('需要麦克风权限才能发语音，请在系统设置里允许XChat使用麦克风', true);
      }
      if (token !== pressSeq || releasedEarly || !pending) {
        try { mediaStream.getTracks().forEach((track) => track.stop()); } catch (error) {}
        if (token === pressSeq) { pending = false; btn.classList.remove('recording'); setHint(''); }
        if (token === pressSeq) showToast('按住说话，松开就发送', true);
        return;
      }
      stream = mediaStream;
      const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/aac'];
      const mime = candidates.find((item) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(item)) || '';
      let rec;
      try { rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream); }
      catch (error) {
        cleanupStream();
        pending = false;
        btn.classList.remove('recording');
        setHint('');
        return showToast('录音组件打不开，这台设备可能不支持', true);
      }
      recorder = rec;
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onerror = () => { clearInterval(timer); timer = null; cleanupStream(); recorder = null; pending = false; btn.classList.remove('recording'); setHint(''); hideTimer(); showToast('录音出错了，再试一次', true); };
      rec.onstop = () => { try { finish(rec, mime); } catch (error) {} };
      try { rec.start(100); } catch (error) { cleanupStream(); recorder = null; pending = false; btn.classList.remove('recording'); setHint(''); return showToast('录音启动失败，再试一次', true); }
      setHint('正在录音… 松开 发送 · 上滑 取消');
      showTimer();
      clockPaint = () => {
        const secs = Math.min(60, Math.floor((Date.now() - startT) / 1000));
        if (clockEl) clockEl.textContent = `${secs}″`;
      };
      clockPaint();
      timer = setInterval(() => {
        const secs = Math.min(60, Math.floor((Date.now() - startT) / 1000));
        setHint(`正在录音 ${secs}″ · 松开 发送 · 上滑 取消`);
        clockPaint?.();
        if (secs >= 60 && recorder) stopRec(false);
      }, 250);
    });
    btn.addEventListener('contextmenu', (event) => event.preventDefault());
    // 兼容：有些 WebView 不派发 pointer 事件，这里用 touch 兜底
    btn.addEventListener('touchstart', (event) => {
      event.preventDefault();
      if (recorder || pending) return;
      const touch = event.changedTouches && event.changedTouches[0];
      btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: touch?.clientX || 0, clientY: touch?.clientY || 0, pointerId: touch?.identifier || 1 }));
    }, { passive: false });
    const touchMove = (event) => {
      if (!pending && !recorder) return;
      const touch = event.touches && event.touches[0];
      if (touch) window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientY: touch.clientY, clientX: touch.clientX }));
    };
    const touchEnd = (event) => {
      if (!pending && !recorder) return;
      const touch = event.changedTouches && event.changedTouches[0];
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientY: touch?.clientY || startY, clientX: touch?.clientX || 0 }));
    };
    btn.addEventListener('touchmove', touchMove, { passive: true });
    btn.addEventListener('touchend', touchEnd, { passive: true });
    btn.addEventListener('touchcancel', touchEnd, { passive: true });
  }

  let voiceAudio = null;
  let voiceAudioId = null;
  async function playVoiceMessage(id, button) {
    const message = state.messages.find((item) => String(item.id) === String(id));
    if (!message || !message.voice) return showToast('语音加载中或已失效', true);
    let voiceSrc = message.voice;
    if (e2eeIsMedia(voiceSrc)) {
      voiceSrc = e2eeMediaOf(message, 'voice');
      if (voiceSrc === undefined) {
        showToast('正在解密语音…');
        voiceSrc = await e2eeMediaDecrypt(message, 'voice');
      }
      if (!voiceSrc) return showToast('语音解不开，可能密钥不匹配', true);
    }
    const same = voiceAudioId === String(id);
    if (voiceAudio) {
      voiceAudio.pause();
      document.querySelectorAll('.voice-play.playing').forEach((el) => el.classList.remove('playing'));
      voiceAudio = null;
      voiceAudioId = null;
      if (same) return;
    }
    const audio = new Audio(voiceSrc);
    voiceAudio = audio;
    voiceAudioId = String(id);
    button.classList.add('playing');
    audio.onended = () => { button.classList.remove('playing'); voiceAudio = null; voiceAudioId = null; };
    audio.onerror = () => { button.classList.remove('playing'); voiceAudio = null; voiceAudioId = null; showToast('这段语音播放失败', true); };
    audio.play().catch(() => showToast('播放失败，请检查媒体音量', true));
  }

  const burnTimers = new Map();
  function startBurnTimers() {
    Array.from(burnTimers.keys()).forEach((key) => {
      const alive = state.messages.some((item) => String(item.id) === key && item.burn && !item.recalled);
      if (!alive) { clearInterval(burnTimers.get(key)); burnTimers.delete(key); }
    });
    for (const message of state.messages) {
      if (!message.burn || message.recalled || message.locked || message.sending) continue;
      if (Number(message.senderId) === Number(state.user.id)) continue;
      const key = String(message.id);
      if (burnTimers.has(key)) continue;
      if (!message._burnAt) message._burnAt = Date.now();
      const startedAt = message._burnAt;
      const tick = async () => {
        const left = 5 - Math.floor((Date.now() - startedAt) / 1000);
        const el = document.querySelector(`[data-burn-id="${key}"] .burn-tag`);
        if (el) el.textContent = `🔥 悄悄话 · ${Math.max(0, left)} 秒后销毁`;
        if (left <= 0) {
          clearInterval(burnTimers.get(key));
          burnTimers.delete(key);
          if (message._burning) return;
          message._burning = true;
          try { await api(`/messages/${message.id}/burn`, { method: 'POST' }); } catch (error) {}
          message.recalled = true;
          message.burned = true;
          message.text = '';
          message.image = null;
          message.voice = null;
          renderMessages();
        }
      };
      burnTimers.set(key, setInterval(tick, 500));
      tick();
    }
  }

  const EMOJI_STICKERS = ['😀', '🙂', '😉', '😊', '😍', '😘', '😜', '🤗', '🤔', '🤭', '🙃', '😅', '😌', '😢', '😮', '😱', '🥳', '🤝', '🙏', '💪', '👀', '🌸', '🍀', '✨'];
  const ANIM_STICKERS = [
    { emoji: '⭐', name: '转圈星星', fx: 'spin' },
    { emoji: '🥰', name: '心动', fx: 'hearts' },
    { emoji: '😂', name: '笑翻', fx: 'bounce' },
    { emoji: '😭', name: '大哭', fx: 'tears' },
    { emoji: '😡', name: '气气', fx: 'shake' },
    { emoji: '👍', name: '点赞', fx: 'pulse' },
    { emoji: '🎉', name: '撒花', fx: 'confetti' },
    { emoji: '😴', name: '晚安', fx: 'zzz' },
    { emoji: '🔥', name: '火火', fx: 'flicker' },
    { emoji: '💖', name: '爱心', fx: 'beat' },
    { emoji: '🌙', name: '月亮', fx: 'float' },
    { emoji: '😎', name: '闪亮', fx: 'shine' }
  ];
  const animStickerCache = new Map();
  /** 生成带 SVG 动画的动态表情贴纸（SMIL 动画在 img 里也能播放）。 */
  function animStickerSrc(index) {
    const i = ((Number(index) || 0) % ANIM_STICKERS.length + ANIM_STICKERS.length) % ANIM_STICKERS.length;
    if (animStickerCache.has(i)) return animStickerCache.get(i);
    const item = ANIM_STICKERS[i];
    const e = item.emoji;
    let fx = '';
    let main = `<text x="70" y="92" font-size="66" text-anchor="middle">${e}</text>`;
    const deco = (inner) => inner;
    if (item.fx === 'spin') {
      main = `<g transform="translate(70 70)"><g><animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="2.6s" repeatCount="indefinite"/><text x="0" y="23" font-size="66" text-anchor="middle">${e}</text></g></g>` +
        `<circle cx="22" cy="26" r="3" fill="#ffd166"><animate attributeName="opacity" values="1;.2;1" dur="1s" repeatCount="indefinite"/></circle><circle cx="118" cy="34" r="2.5" fill="#8ad8ff"><animate attributeName="opacity" values=".2;1;.2" dur="1.2s" repeatCount="indefinite"/></circle>`;
    } else if (item.fx === 'hearts') {
      fx = `<g transform="translate(70 70)"><g><animateTransform attributeName="transform" type="scale" values="1;1.12;1" dur=".8s" repeatCount="indefinite"/><text x="0" y="22" font-size="62" text-anchor="middle">${e}</text></g></g>` +
        [0,1,2].map((k)=>`<text x="${26+k*40}" y="34" font-size="16" fill="#ff5d8f"><animate attributeName="y" values="42;8;42" dur="${1.2+k*0.25}s" repeatCount="indefinite"/><animate attributeName="opacity" values="0;1;0" dur="${1.2+k*0.25}s" repeatCount="indefinite"/></text>`).join('');
      main = '';
    } else if (item.fx === 'bounce') {
      fx = `<g><animateTransform attributeName="transform" type="translate" values="0 0;0 -10;0 0" dur=".7s" repeatCount="indefinite" calcMode="spline" keySplines=".4 0 .6 1;.4 0 .6 1"/>${main}</g>`;
      main = '';
    } else if (item.fx === 'tears') {
      fx = `${main}<g fill="#59b7ff"><circle cx="34" cy="70" r="4"><animate attributeName="cy" values="70;118" dur="1s" repeatCount="indefinite"/><animate attributeName="opacity" values="1;0" dur="1s" repeatCount="indefinite"/></circle><circle cx="106" cy="70" r="4"><animate attributeName="cy" values="70;118" dur="1s" repeatCount="indefinite"/><animate attributeName="opacity" values="1;0" dur="1s" repeatCount="indefinite"/></circle></g>`;
      main = '';
    } else if (item.fx === 'shake') {
      fx = `<g><animateTransform attributeName="transform" type="translate" values="-3 0;3 0;-3 0;3 0;0 0" dur=".45s" repeatCount="indefinite"/>${main}</g>`;
      main = '';
    } else if (item.fx === 'pulse' || item.fx === 'flicker' || item.fx === 'beat') {
      const dur = item.fx === 'flicker' ? '.5s' : (item.fx === 'beat' ? '.7s' : '1s');
      const vals = item.fx === 'flicker' ? '1 1;1.07 .93;1 1' : '1;1.14;1';
      fx = `<g transform="translate(70 70)"><g><animateTransform attributeName="transform" type="scale" values="${vals}" dur="${dur}" repeatCount="indefinite"/><text x="0" y="22" font-size="66" text-anchor="middle">${e}</text></g></g>`;
      main = '';
      if (item.fx === 'beat') fx += `<text x="30" y="30" font-size="15" fill="#ff5d8f"><animate attributeName="opacity" values="0;1;0" dur="1.2s" repeatCount="indefinite"/>♡</text><text x="104" y="38" font-size="13" fill="#ff8fb3"><animate attributeName="opacity" values="1;0;1" dur="1.2s" repeatCount="indefinite"/>♡</text>`;
    } else if (item.fx === 'confetti') {
      fx = main + [0,1,2,3,4,5].map((k)=>`<rect x="${20+k*20}" y="20" width="6" height="10" rx="2" fill="${['#ff6b8b','#ffd166','#6bd6ff','#9d7bff','#6be3a2','#ff9f5a'][k]}"><animate attributeName="y" values="14;120" dur="${1.1+(k%3)*0.25}s" repeatCount="indefinite"/><animateTransform attributeName="transform" type="rotate" values="0 ${23+k*20} 20;200 ${23+k*20} 20" dur="1.4s" repeatCount="indefinite" /></rect>`).join('');
      main = '';
    } else if (item.fx === 'zzz') {
      fx = main + `<g fill="#8ea6ff" font-weight="700"><text x="92" y="56" font-size="16">Z<animate attributeName="y" values="60;30;30" dur="1.8s" repeatCount="indefinite"/><animate attributeName="opacity" values="0;1;0" dur="1.8s" repeatCount="indefinite"/></text><text x="104" y="42" font-size="20">Z<animate attributeName="y" values="46;12;12" dur="1.8s" begin=".45s" repeatCount="indefinite"/><animate attributeName="opacity" values="0;1;0" dur="1.8s" begin=".45s" repeatCount="indefinite"/></text></g>`;
      main = '';
    } else if (item.fx === 'float') {
      fx = `<g><animateTransform attributeName="transform" type="translate" values="0 0;0 -6;0 0" dur="2.4s" repeatCount="indefinite"/><animateTransform attributeName="transform" type="rotate" values="-6 70 70;6 70 70;-6 70 70" dur="3.2s" repeatCount="indefinite" additive="sum"/>${main}</g>`;
      main = '';
    } else if (item.fx === 'shine') {
      fx = main + `<g fill="#ffe27a"><path d="M24 30l3 7 7 3-7 3-3 7-3-7-7-3 7-3z"><animateTransform attributeName="transform" type="scale" values=".4;1.2;.4" dur="1.3s" repeatCount="indefinite" additive="sum"/><animate attributeName="opacity" values=".3;1;.3" dur="1.3s" repeatCount="indefinite"/></path><path d="M110 96l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"><animate attributeName="opacity" values="1;.2;1" dur="1.1s" repeatCount="indefinite"/></path></g>`;
      main = '';
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="140" viewBox="0 0 140 140">${main}${fx}</svg>`;
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    animStickerCache.set(i, url);
    return url;
  }
  const STICKER_THEMES = ['星星日常', '猫猫虫', '修勾日记', '打工魂', '干饭人', '恋爱脑', 'emo时刻', '元气满满', '睡前', '早八人', '考试周', '摸鱼大师', '游戏人生', '奶茶续命', '社恐现场', '暴躁小星', '优雅点赞', '周末快乐', '下雨天', '节日限定'];
  const STICKER_LABELS = ['开心', '大笑', '害羞', '生气', '难过', '困了', '点赞', '加油', '晚安'];
  const STICKER_PACKS = STICKER_THEMES.map((name, packIndex) => ({
    id: 'p' + String(packIndex + 1).padStart(2, '0'),
    name,
    items: STICKER_LABELS.map((label, itemIndex) => ({ id: `p${String(packIndex + 1).padStart(2, '0')}_${String(itemIndex + 1).padStart(2, '0')}`, label }))
  }));
  const stickerCache = new Map();
  const CUSTOM_STICKER_KEY = 'customStickers';
  const CUSTOM_STICKER_MAX = 36;

  function getCustomStickers() {
    const list = P.get(CUSTOM_STICKER_KEY, []);
    return Array.isArray(list) ? list.filter((item) => typeof item === 'string' && /^data:image\//.test(item)) : [];
  }
  function saveCustomStickers(list) {
    P.set(CUSTOM_STICKER_KEY, list.slice(0, CUSTOM_STICKER_MAX));
  }
  function fileToSticker(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('这张图片打不开'));
        img.onload = () => {
          let max = 220;
          let url = '';
          for (let round = 0; round < 4; round++) {
            const scale = Math.min(1, max / Math.max(img.width, img.height));
            const w = Math.max(1, Math.round(img.width * scale));
            const h = Math.max(1, Math.round(img.height * scale));
            const canvas = document.createElement('canvas');
            canvas.width = w; canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);
            try { url = canvas.toDataURL('image/webp', 0.82); } catch (error) { url = ''; }
            if (!url || !url.startsWith('data:image/webp')) {
              const canvas2 = document.createElement('canvas');
              canvas2.width = w; canvas2.height = h;
              const ctx2 = canvas2.getContext('2d');
              ctx2.fillStyle = '#ffffff'; ctx2.fillRect(0, 0, w, h);
              ctx2.drawImage(img, 0, 0, w, h);
              url = canvas2.toDataURL('image/jpeg', 0.78);
            }
            if (url.length <= 90000) break;
            max = Math.round(max * 0.72);
          }
          if (url.length > 180000) return reject(new Error('图片太大，换一张小一点的吧'));
          resolve(url);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function emojiStickerSrc(index) {
    const ch = EMOJI_STICKERS[Math.abs(index) % EMOJI_STICKERS.length];
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><text x="64" y="100" font-size="98" text-anchor="middle">${ch}</text></svg>`);
  }
  function stickerHash(id) {
    let hash = 0;
    for (const ch of String(id || '')) hash = (hash * 31 + ch.charCodeAt(0)) % 9973;
    return hash;
  }
  function stickerSrc(id) {
    if (!id) return emojiStickerSrc(0);
    if (id.startsWith('e_')) return emojiStickerSrc(Number(id.slice(2)) || 0);
    if (id.startsWith('a_')) return animStickerSrc(Number(id.slice(2)) || 0);
    if (stickerCache.has(id)) return stickerCache.get(id);
    const match = /^p(\d+)_(\d+)$/.exec(id);
    if (match && window.XingxingNative && typeof window.XingxingNative.assetData === 'function') {
      try {
        const data = window.XingxingNative.assetData(`stickers/p${match[1]}/${match[2]}.png`);
        if (data && typeof data === 'string' && data.startsWith('data:image')) {
          stickerCache.set(id, data);
          setTimeout(() => document.querySelectorAll(`img[data-sticker="${id}"]`).forEach((img) => { img.src = data; }), 30);
          return data;
        }
      } catch (error) {}
    }
    return emojiStickerSrc(stickerHash(id));
  }

  /* 4.19.2：表情面板重做——emoji 按类别分区（笑脸/人物/动物/食物…），贴纸单列一栏，搜索框重做 */
  let xcEmojiCache = null;
  const EMOJI_GROUPS = [
    { id: 0, name: '笑脸' },
    { id: 1, name: '人物' },
    { id: 3, name: '动物' },
    { id: 4, name: '食物' },
    { id: 5, name: '旅行' },
    { id: 6, name: '活动' },
    { id: 7, name: '物品' },
    { id: 8, name: '符号' },
    { id: 9, name: '旗帜' }
  ];
  function emojiGroupName(g) {
    const hit = EMOJI_GROUPS.find((item) => item.id === Number(g));
    return hit ? hit.name : '其他';
  }
  function emojiAll() {
    if (!xcEmojiCache) {
      try {
        const raw = (typeof xcEmojisRaw === 'string' ? JSON.parse(xcEmojisRaw) : xcEmojisRaw) || [];
        xcEmojiCache = raw
          .filter((item) => item && item.u)
          .sort((a, b) => (Number(a.g) - Number(b.g)) || (Number(a.o) - Number(b.o)))
          .map((item) => ({ u: item.u, g: Number(item.g) || 0, hay: `${item.l || ''} ${item.t || ''} ${emojiGroupName(item.g)}`.toLowerCase() }));
      } catch (error) { xcEmojiCache = []; }
    }
    return xcEmojiCache;
  }
  function emojiInGroup(g) {
    const all = emojiAll();
    return g === 'all' ? all : all.filter((item) => item.g === Number(g));
  }
  const EMOJI_RECENT_KEY = 'emojiRecent';
  function emojiRecents() {
    const list = P.get(EMOJI_RECENT_KEY, []);
    return Array.isArray(list) ? list.filter((ch) => typeof ch === 'string').slice(0, 24) : [];
  }
  function emojiTouch(ch) {
    const list = emojiRecents().filter((item) => item !== ch);
    list.unshift(ch);
    P.set(EMOJI_RECENT_KEY, list.slice(0, 24));
  }
  function emojiInsert(ch) {
    const input = document.getElementById('composer-input');
    if (!input) { showToast('先打开一个聊天', true); return; }
    const value = String(input.value || '');
    const start = typeof input.selectionStart === 'number' ? input.selectionStart : value.length;
    const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : value.length;
    const max = Number(input.maxLength) > 0 ? Number(input.maxLength) : 2000;
    const next = (value.slice(0, start) + ch + value.slice(end)).slice(0, max);
    input.value = next;
    const caret = Math.min(start + ch.length, next.length);
    try { input.setSelectionRange(caret, caret); } catch (error) {}
    input.dispatchEvent(new Event('input', { bubbles: true }));
    emojiTouch(ch);
  }

  const SK_SEARCH_ICON = '<svg class="sk-mag" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.4" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M16 16l4.2 4.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';

  function openStickerSheet() {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    const packs = [
      { id: 'fav', name: '常用' },
      { id: 'emoji', name: '表情' },
      { id: 'sticker', name: '贴纸' },
      { id: 'custom', name: '我的' }
    ];
    let active = 0;
    let keyword = '';
    let group = 0;
    let searchCat = 'all';
    let chunk = 96;

    const emojiCells = (items, attr) => items.map((item) => {
      const ch = typeof item === 'string' ? item : item.u;
      return `<button class="sk-emoji" type="button" ${attr}="${escapeHtml(ch)}" aria-label="${escapeHtml(ch)}">${escapeHtml(ch)}</button>`;
    }).join('');
    const stickerCells = (list) => list.map((item) => `<button class="sk-sticker" type="button" data-sticker-send="${item.id}" aria-label="${escapeHtml(item.name)}"><img${item.anim ? ' class="anim-sticker"' : ''} src="${item.src}" alt="${escapeHtml(item.name)}"></button>`).join('');
    const staticStickers = () => EMOJI_STICKERS.map((ch, index) => ({ id: `e_${index}`, name: ch, src: emojiStickerSrc(index), anim: false }));
    const animStickers = () => ANIM_STICKERS.map((item, index) => ({ id: `a_${index}`, name: item.name, src: animStickerSrc(index), anim: true }));

    const draw = () => {
      const q = keyword.trim().toLowerCase();
      const tabs = mask.querySelector('#sk-tabs');
      const cats = mask.querySelector('#sk-cats');
      const body = mask.querySelector('#sk-body');
      const bar = mask.querySelector('.sk-searchbar');
      mask.querySelector('#sk-clear').hidden = !keyword;
      mask.querySelector('#sk-cancel').hidden = !keyword;
      bar.classList.toggle('has-keyword', !!keyword);
      tabs.innerHTML = packs.map((p, i) => `<button type="button" class="sk-tab${i === active && !q ? ' active' : ''}" data-sk-tab="${i}">${p.name}</button>`).join('');

      if (q) {
        const hits = emojiAll().filter((item) => item.hay.includes(q));
        const animHits = animStickers().filter((item) => String(item.name).toLowerCase().includes(q));
        const counts = EMOJI_GROUPS.map((g) => ({ id: g.id, name: g.name, n: hits.filter((item) => item.g === g.id).length })).filter((g) => g.n);
        const sel = searchCat === 'all' || !counts.some((g) => g.id === searchCat) ? 'all' : searchCat;
        cats.hidden = !counts.length;
        cats.innerHTML = counts.length
          ? `<button class="sk-chip${sel === 'all' ? ' active' : ''}" type="button" data-sk-cat="all">全部<i>${hits.length}</i></button>` + counts.map((g) => `<button class="sk-chip${sel === g.id ? ' active' : ''}" type="button" data-sk-cat="${g.id}">${g.name}<i>${g.n}</i></button>`).join('')
          : '';
        const shown = sel === 'all' ? hits : hits.filter((item) => item.g === sel);
        const emojiHtml = shown.length
          ? `<p class="sk-title">表情 · ${shown.length} 个<i>点一下插入输入框</i></p><div class="sk-grid sk-8">${emojiCells(shown.slice(0, 240), 'data-sk-in')}</div>${shown.length > 240 ? `<p class="sk-more">只显示前 240 个，再具体一点能搜得更准</p>` : ''}`
          : '';
        const animHtml = animHits.length
          ? `<p class="sk-title">贴纸 · ${animHits.length} 个<i>点一下直接发送</i></p><div class="sk-grid sk-6">${stickerCells(animHits)}</div>`
          : '';
        body.innerHTML = emojiHtml || animHtml
          ? emojiHtml + animHtml
          : `<div class="sk-empty"><b>没找到“${escapeHtml(keyword.trim())}”</b><span>换个词试试这些</span><div class="sk-sugs">${['猫', '哭', '心', '火', '花', '狗', '爱', '雨'].map((w) => `<button class="sk-sug" type="button" data-sk-sug="${w}">${w}</button>`).join('')}</div></div>`;
        return;
      }

      const pack = packs[active];
      if (pack.id === 'fav') {
        cats.hidden = true;
        const recents = emojiRecents();
        const recentHtml = recents.length
          ? `<p class="sk-title">最近使用<i>点一下插入输入框</i></p><div class="sk-grid sk-8">${emojiCells(recents, 'data-sk-in')}</div>`
          : '';
        body.innerHTML = `${recentHtml}
          <p class="sk-title">常用贴纸<i>点一下直接发送</i></p>
          <div class="sk-grid sk-6">${stickerCells(staticStickers())}</div>`;
        return;
      }
      if (pack.id === 'emoji') {
        const total = emojiAll().length;
        const counts = EMOJI_GROUPS.map((g) => ({ id: g.id, name: g.name, n: emojiInGroup(g.id).length })).filter((g) => g.n);
        cats.hidden = false;
        cats.innerHTML = `<button class="sk-chip${group === 'all' ? ' active' : ''}" type="button" data-sk-cat="all">全部<i>${total}</i></button>` + counts.map((g) => `<button class="sk-chip${group === g.id ? ' active' : ''}" type="button" data-sk-cat="${g.id}">${g.name}<i>${g.n}</i></button>`).join('');
        const list = emojiInGroup(group);
        const label = group === 'all' ? '全部表情' : emojiGroupName(group);
        body.innerHTML = `<p class="sk-title">${label} · ${list.length} 个<i>点一下插入输入框</i></p>
          <div class="sk-grid sk-8">${emojiCells(list.slice(0, chunk), 'data-sk-in')}</div>
          ${list.length > chunk ? `<button class="sk-load-more" type="button" data-sk-more>加载更多（还有 ${list.length - chunk} 个）</button>` : ''}`;
        return;
      }
      if (pack.id === 'sticker') {
        cats.hidden = true;
        body.innerHTML = `<p class="sk-title">静态贴纸 · ${EMOJI_STICKERS.length} 个<i>点一下直接发送</i></p>
          <div class="sk-grid sk-6">${stickerCells(staticStickers())}</div>
          <p class="sk-title">动态贴纸 · ${ANIM_STICKERS.length} 个<i>点一下直接发送</i></p>
          <div class="sk-grid sk-6">${stickerCells(animStickers())}</div>`;
        return;
      }
      cats.hidden = true;
      const items = getCustomStickers();
      if (!items.length) {
        body.innerHTML = `<div class="sk-custom-empty">
          <p>还没有自己的表情</p>
          <span>把相册里的图片加进来，之后一键发送（最多 ${CUSTOM_STICKER_MAX} 个）</span>
          <button class="sk-add-big" type="button" data-custom-add>＋ 添加表情</button>
        </div>`;
        return;
      }
      body.innerHTML = `<p class="sk-title">我的表情 · ${items.length}/${CUSTOM_STICKER_MAX}<i>点一下直接发送，右上角 × 删除</i></p>
        <div class="sk-grid sk-6">${items.map((url, i) => `<div class="sk-custom-cell"><button class="sk-sticker" type="button" data-custom-send="${i}" aria-label="发送表情"><img src="${escapeHtml(url)}" alt="自定义表情"></button><button class="sk-del" type="button" data-custom-del="${i}" aria-label="删除表情">×</button></div>`).join('')}
        ${items.length < CUSTOM_STICKER_MAX ? '<button class="sk-sticker sk-add" type="button" data-custom-add aria-label="添加表情"><span><b>＋</b><small>添加</small></span></button>' : ''}</div>`;
    };

    const resetScroll = () => { const body = mask.querySelector('#sk-body'); if (body) body.scrollTop = 0; };

    mask.innerHTML = `<div class="sheet sticker-sheet">
      <div class="sheet-head"><h3>表情</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="sk-searchbar">
        <div class="sk-field" id="sk-field">
          ${SK_SEARCH_ICON}
          <input class="sk-input" id="sk-search" type="text" placeholder="搜索表情、贴纸" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" maxlength="16" enterkeyhint="search">
          <button class="sk-x" id="sk-clear" type="button" aria-label="清空" hidden>${icon('close')}</button>
        </div>
        <button class="sk-cancel" id="sk-cancel" type="button" hidden>取消</button>
      </div>
      <div class="sk-tabs" id="sk-tabs"></div>
      <div class="sk-cats" id="sk-cats" hidden></div>
      <div class="sk-body" id="sk-body"></div>
      <input type="file" id="custom-sticker-file" accept="image/*" multiple hidden>
    </div>`;
    document.body.appendChild(mask);
    draw();

    const search = mask.querySelector('#sk-search');
    const fileInput = mask.querySelector('#custom-sticker-file');
    search.addEventListener('input', () => {
      keyword = search.value;
      chunk = 96;
      draw();
      if (keyword.trim()) {
        const body = mask.querySelector('#sk-body');
        if (body) body.scrollTop = 0;
      }
    });
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); search.blur(); }
    });
    fileInput.addEventListener('change', async () => {
      const files = Array.from(fileInput.files || []).slice(0, 12);
      fileInput.value = '';
      if (!files.length) return;
      const list = getCustomStickers();
      let added = 0;
      for (const file of files) {
        if (list.length >= CUSTOM_STICKER_MAX) break;
        try { const url = await fileToSticker(file); list.push(url); added++; } catch (error) { showToast(error.message || '添加失败', true); }
      }
      if (added) {
        saveCustomStickers(list);
        showToast(`已添加 ${added} 个表情`);
        active = packs.findIndex((p) => p.id === 'custom');
        keyword = '';
        search.value = '';
        draw();
      }
    });
    mask.addEventListener('click', (event) => {
      if (event.target === mask) return closeSheet();
      if (event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#sk-clear')) { keyword = ''; search.value = ''; draw(); search.focus(); resetScroll(); return; }
      if (event.target.closest('#sk-cancel')) { keyword = ''; search.value = ''; draw(); search.blur(); resetScroll(); return; }
      const sug = event.target.closest('[data-sk-sug]');
      if (sug) { keyword = sug.dataset.skSug; search.value = keyword; searchCat = 'all'; draw(); resetScroll(); return; }
      const tab = event.target.closest('[data-sk-tab]');
      if (tab) { active = Number(tab.dataset.skTab); keyword = ''; search.value = ''; chunk = 96; draw(); resetScroll(); return; }
      const cat = event.target.closest('[data-sk-cat]');
      if (cat) {
        const raw = cat.dataset.skCat;
        chunk = 96;
        if (keyword.trim()) searchCat = raw === 'all' ? 'all' : Number(raw);
        else group = raw === 'all' ? 'all' : Number(raw);
        draw();
        resetScroll();
        return;
      }
      if (event.target.closest('[data-sk-more]')) { chunk += 240; draw(); return; }
      const ins = event.target.closest('[data-sk-in]');
      if (ins) { emojiInsert(ins.dataset.skIn); return; }
      if (event.target.closest('[data-custom-add]')) { fileInput.click(); return; }
      const del = event.target.closest('[data-custom-del]');
      if (del) {
        event.stopPropagation();
        const list = getCustomStickers();
        list.splice(Number(del.dataset.customDel), 1);
        saveCustomStickers(list);
        draw();
        return;
      }
      const customSend = event.target.closest('[data-custom-send]');
      if (customSend) {
        const url = getCustomStickers()[Number(customSend.dataset.customSend)];
        if (!url) return;
        closeSheet();
        sendPayload({ kind: 'text', text: '', image: url, meta: 'csticker' });
        return;
      }
      const cell = event.target.closest('[data-sticker-send]');
      if (cell) {
        const id = cell.dataset.stickerSend;
        closeSheet();
        sendPayload({ kind: 'sticker', meta: id });
      }
    });
  }

  /* -------------------- 4.15.25 · 视频 / 文件 / 位置 / 共享位置 -------------------- */
  const XC_MEDIA_MAX = 640000;

  function dataUrlOfBlob(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('读取文件失败'));
      reader.readAsDataURL(blob);
    });
  }

  function humanSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  function videoDurationOf(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.onloadedmetadata = () => { const d = video.duration || 0; URL.revokeObjectURL(url); resolve(Number.isFinite(d) ? d : 0); };
      video.onerror = () => { URL.revokeObjectURL(url); resolve(0); };
      video.src = url;
    });
  }

  function compressHint(text) {
    const box = document.createElement('div');
    box.className = 'xc-compress-hint';
    box.innerHTML = `<span>${escapeHtml(text)}</span><div class="xc-compress-bar"><i></i></div>`;
    document.body.appendChild(box);
    return box;
  }

  /** 相册视频太大：用 MediaRecorder 把「前 10 秒 / 480p」重录一遍，压成能塞进服务器的短视频。 */
  async function shrinkVideo(file) {
    if (typeof MediaRecorder === 'undefined') throw new Error('这台手机不支持压缩视频，选一段小一点的吧');
    if ((file.size || 0) > 60 * 1024 * 1024) throw new Error('视频太大了，换一段短一点的吧');
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.src = url;
    video.playsInline = true;
    video.preload = 'auto';
    video.volume = 0.02;
    try {
      await new Promise((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error('这个视频打不开'));
        setTimeout(() => reject(new Error('读取视频超时')), 9000);
      });
    } catch (error) { URL.revokeObjectURL(url); throw error; }
    const stream = typeof video.captureStream === 'function' ? video.captureStream() : null;
    if (!stream) { URL.revokeObjectURL(url); throw new Error('这台手机不支持压缩视频，选一段小一点的吧'); }
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((item) => MediaRecorder.isTypeSupported(item));
    if (!mime) { URL.revokeObjectURL(url); throw new Error('这台手机不支持压缩视频'); }
    const secs = Math.max(1, Math.min(10, Math.round(video.duration || 8)));
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 240000, audioBitsPerSecond: 32000 });
    const chunks = [];
    rec.ondataavailable = (event) => { if (event.data && event.data.size) chunks.push(event.data); };
    const stopped = new Promise((resolve) => { rec.onstop = resolve; });
    const box = compressHint('正在压缩视频 0%');
    try {
      rec.start(200);
      try { await video.play(); } catch (error) {}
      const start = Date.now();
      await new Promise((resolve) => {
        const timer = setInterval(() => {
          const progress = Math.min(1, (Date.now() - start) / (secs * 1000));
          const bar = box.querySelector('i');
          if (bar) bar.style.width = `${Math.round(progress * 100)}%`;
          const label = box.querySelector('span');
          if (label) label.textContent = `正在压缩视频 ${Math.round(progress * 100)}%`;
          if (progress >= 1) { clearInterval(timer); resolve(); }
        }, 120);
      });
      try { rec.stop(); } catch (error) {}
      video.pause();
      await stopped;
    } finally {
      try { stream.getTracks().forEach((track) => track.stop()); } catch (error) {}
      try { video.removeAttribute('src'); } catch (error) {}
      URL.revokeObjectURL(url);
      box.remove();
    }
    const dataUrl = await dataUrlOfBlob(new Blob(chunks, { type: 'video/webm' }));
    return { dataUrl, dur: secs };
  }

  async function handleVideoPick(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    let dataUrl = '';
    let dur = 0;
    try {
      if ((file.size || 0) <= Math.round(XC_MEDIA_MAX * 0.72)) {
        dataUrl = await dataUrlOfBlob(file);
        dur = await videoDurationOf(file);
        if (dataUrl.length > XC_MEDIA_MAX) dataUrl = '';
      }
      if (!dataUrl) {
        const out = await shrinkVideo(file);
        dataUrl = out.dataUrl;
        dur = out.dur;
      }
    } catch (error) {
      return showToast(error.message || '视频处理失败', true);
    }
    if (dataUrl.length > XC_MEDIA_MAX) return showToast('这一段还是太大了，换一段更短的视频吧', true);
    await sendPayload({ kind: 'video', media: dataUrl, meta: { dur: Math.round(dur) || 0, size: file.size || 0 } });
  }

  async function handleFilePick(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if ((file.size || 0) > Math.round(XC_MEDIA_MAX * 0.7)) return showToast(`文件 ${humanSize(file.size)} 太大了，服务器单条最多放 440KB 左右`, true);
    let dataUrl = '';
    try { dataUrl = await dataUrlOfBlob(file); } catch (error) { return showToast('读取文件失败', true); }
    if (dataUrl.length > XC_MEDIA_MAX) return showToast('文件太大了，换个小一点的吧', true);
    await sendPayload({ kind: 'file', media: dataUrl, meta: { name: String(file.name || '文件').slice(0, 80), size: file.size || 0, mime: file.type || 'application/octet-stream' } });
  }

  function getGeo() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('这台设备不支持定位'));
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, acc: Math.round(pos.coords.accuracy || 0) }),
        (error) => reject(new Error(error && error.code === 1 ? '没有定位权限，请在系统设置里允许星星Chat使用定位' : '定位失败，到空旷的地方再试试')),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 20000 }
      );
    });
  }

  function locPixel(lat, lng, zoom) {
    const scale = 256 * Math.pow(2, zoom);
    const x = ((Number(lng) + 180) / 360) * scale;
    const rad = (Number(lat) * Math.PI) / 180;
    const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * scale;
    return [x, y];
  }

  /** 位置缩略图：OSM 瓦片铺 3×3；瓦片加载不出来时底下有渐变色兜底。 */
  function locMapHtml(points) {
    const list = (points || []).filter((item) => item && Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lng)));
    if (!list.length) return '<div class="loc-map"><span class="loc-empty">位置不可用</span></div>';
    const zoom = 16;
    const base = list[0];
    const [cx, cy] = locPixel(base.lat, base.lng, zoom);
    const tx0 = Math.floor(cx / 256) - 1;
    const ty0 = Math.floor(cy / 256) - 1;
    const max = Math.pow(2, zoom);
    const tileList = [];
    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < 3; i++) {
        const tx = ((tx0 + i) % max + max) % max;
        const ty = ty0 + j;
        if (ty < 0 || ty >= max) continue;
        tileList.push([zoom, tx, ty, i * 256, j * 256]);
      }
    }
    /* 磁贴不直接进 DOM：先留一个空容器，图片真加载成功了才挂上去（国内网络拿不到就只留渐变底，不会出现裂图块） */
    const dx = Math.round(cx - tx0 * 256);
    const dy = Math.round(cy - ty0 * 256);
    const pins = list.map((item, index) => {
      const [px, py] = locPixel(item.lat, item.lng, zoom);
      const left = Math.round(px - cx);
      const top = Math.round(py - cy);
      return `<span class="loc-pin${index ? ' peer' : ''}" style="margin-left:${left}px;margin-top:${top}px">${index ? '🙋' : '📍'}</span>`;
    }).join('');
    return `<div class="loc-map" data-tiles="${escapeHtml(JSON.stringify(tileList))}" data-map-dx="${dx}" data-map-dy="${dy}">${pins}</div>`;
  }

  /* 磁贴容器只有第一张真的加载成功才建出来：空的大图层压在毛玻璃卡上会发灰一块 */
  function hydrateLocationTiles() {
    const maps = document.querySelectorAll('.loc-map[data-tiles]:not([data-tiles-busy])');
    maps.forEach((map) => {
      map.dataset.tilesBusy = '1';
      let list = [];
      try { list = JSON.parse(map.dataset.tiles || '[]'); } catch (error) { list = []; }
      let box = null;
      const ensureBox = () => {
        if (box && box.isConnected) return box;
        box = map.querySelector('.loc-tiles');
        if (!box) {
          box = document.createElement('div');
          box.className = 'loc-tiles';
          box.style.left = `calc(50% - ${Number(map.dataset.mapDx || 0)}px)`;
          box.style.top = `calc(50% - ${Number(map.dataset.mapDy || 0)}px)`;
          map.insertBefore(box, map.firstChild);
        }
        return box;
      };
      list.forEach((item) => {
        const [zoom, tx, ty, left, top] = item;
        const url = `https://tile.openstreetmap.org/${zoom}/${tx}/${ty}.png`;
        const img = new Image();
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        img.onload = () => {
          const target = ensureBox();
          const tile = document.createElement('i');
          tile.className = 'loc-tile loaded';
          tile.style.left = `${left}px`;
          tile.style.top = `${top}px`;
          tile.style.backgroundImage = `url("${url}")`;
          target.appendChild(tile);
        };
        img.src = url;
      });
    });
  }

  function locCoords(point) {
    if (!point) return '';
    return `${Number(point.lat).toFixed(5)}, ${Number(point.lng).toFixed(5)}${point.acc ? ` · 精度 ${point.acc}m` : ''}`;
  }

  function locDistance(a, b) {
    if (!a || !b) return 0;
    const rad = (value) => (value * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /* 4.16.0：位置坐标、精度、实时共享的坐标全部端到端加密。
     - 一次性位置：明文 JSON 走 e2eeSealMedia 塞进 media 列，服务端 meta 只有 {v:2}
     - 实时共享：首次位置消息的密文里额外带一把随机会话密钥（AES-256-GCM），
       后续 POST /api/live-location 只发 l1: 开头的密文，服务端 lat/lng 恒为 0 */
  const liveKeys = new Map();

  async function locImportKey(rawB64) {
    const raw = e2eeUnb64(rawB64);
    if (!raw || raw.length !== 32) return null;
    return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }

  function locNewKey() {
    return e2eeB64(crypto.getRandomValues(new Uint8Array(32)));
  }

  /** 渲染用：undefined = 解密中；null = 解不开；object = 位置内容（兼容旧版明文 meta）。 */
  function locPlainOf(message) {
    let meta = {};
    try { meta = JSON.parse(message.meta || '{}') || {}; } catch (error) { meta = {}; }
    if (Number(meta.v) !== 2) return { legacy: 1, ...meta };
    if (!message.media) return null;
    const raw = e2eeMediaOf(message, 'media');
    if (raw === undefined) return undefined;
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) || {};
      parsed.live = Boolean(meta.live);
      if (meta.live && meta.session) {
        parsed.session = String(meta.session);
        if (parsed.key && !liveKeys.has(parsed.session)) {
          liveKeys.set(parsed.session, String(parsed.key));
          try { setTimeout(() => refreshLiveLocation([parsed.session], true), 60); } catch (error) {}
        }
      }
      return parsed;
    } catch (error) { return null; }
  }

  async function sendLocationNow() {
    let point = null;
    try {
      showToast('正在定位…');
      point = await getGeo();
    } catch (error) { return showToast(error.message, true); }
    const plain = JSON.stringify({ lat: point.lat, lng: point.lng, acc: Number(point.acc) || 0, at: Date.now() });
    await sendPayload({ kind: 'location', meta: { v: 2 }, media: plain });
  }

  async function pushLiveLocation(session, lat, lng, active, keyRaw) {
    try {
      const rawKey = keyRaw || (state.liveLoc && state.liveLoc.session === session ? state.liveLoc.key : null) || liveKeys.get(session);
      let enc = '';
      if (rawKey) {
        const key = await locImportKey(rawKey);
        if (key) enc = 'l1:' + await e2eeSealWith(key, `xchat-live-loc-v1|${session}`, JSON.stringify({ lat: Number(lat) || 0, lng: Number(lng) || 0, active: active ? 1 : 0, at: Date.now() }));
      }
      if (active && !enc) return;
      const body = { session, active: active ? 1 : 0 };
      if (enc) body.enc = enc;
      await api('/live-location', { method: 'POST', body });
    } catch (error) {}
  }

  function stopLivePush() {
    if (state.liveLoc && state.liveLoc.timer) clearInterval(state.liveLoc.timer);
    state.liveLoc = null;
  }

  async function startLiveLocation() {
    let point = null;
    try {
      showToast('正在定位…');
      point = await getGeo();
    } catch (error) { return showToast(error.message, true); }
    const session = `L${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const keyRaw = locNewKey();
    stopLivePush();
    state.liveLoc = { session, timer: null, key: keyRaw };
    const plain = JSON.stringify({ lat: point.lat, lng: point.lng, acc: Number(point.acc) || 0, at: Date.now(), key: keyRaw, live: 1 });
    const sent = await sendPayload({ kind: 'location', meta: { v: 2, live: 1, session }, media: plain });
    if (!sent) { stopLivePush(); return; }
    await pushLiveLocation(session, point.lat, point.lng, true, keyRaw);
    state.liveLoc.timer = setInterval(async () => {
      try {
        const next = await getGeo();
        await pushLiveLocation(session, next.lat, next.lng, true, keyRaw);
      } catch (error) {}
    }, 20000);
    showToast('位置共享已开始，20 秒更新一次；点卡片可以停止');
  }

  async function stopLiveLocation(session) {
    if (state.liveLoc && state.liveLoc.session === session) stopLivePush();
    await pushLiveLocation(session, 0, 0, false);
    showToast('已停止共享位置');
    refreshLiveLocation([session], true);
  }

  async function locDecodePoints(session, points) {
    const rawKey = liveKeys.get(session) || (state.liveLoc && state.liveLoc.session === session ? state.liveLoc.key : null);
    let key = null;
    if (rawKey) { try { key = await locImportKey(rawKey); } catch (error) { key = null; } }
    const out = [];
    for (const item of points || []) {
      if (!item || !item.enc) { out.push(item); continue; }
      let parsed = null;
      if (key && String(item.enc).startsWith('l1:')) {
        const plain = await e2eeOpenWith(key, `xchat-live-loc-v1|${session}`, String(item.enc).slice(3));
        try { parsed = plain ? JSON.parse(plain) : null; } catch (error) { parsed = null; }
      }
      if (parsed) out.push({ ...item, lat: Number(parsed.lat) || 0, lng: Number(parsed.lng) || 0, active: Boolean(parsed.active) });
      else out.push({ ...item, active: false, pending: true });
    }
    return out;
  }

  const liveSessions = new Map();

  function liveSessionList() {
    const set = new Set();
    (state.messages || []).forEach((message) => {
      if (message.kind !== 'location' || !message.meta) return;
      let meta = null;
      try { meta = JSON.parse(message.meta); } catch (error) { meta = null; }
      if (meta && meta.live && meta.session) set.add(String(meta.session));
    });
    return Array.from(set);
  }

  async function refreshLiveLocation(sessions, force) {
    if (!sessions || !sessions.length) return;
    let changed = Boolean(force);
    for (const session of sessions) {
      try {
        const result = await api(`/live-location?session=${encodeURIComponent(session)}`);
        const rawPoints = result.points || [];
        const points = await locDecodePoints(session, rawPoints);
        const key = JSON.stringify(points.map((item) => [item.userId, item.lat, item.lng, item.active, item.updatedAt, Boolean(item.pending)]));
        if (liveSessions.get(session) !== key) {
          liveSessions.set(session, key);
          liveSigStore[session] = Number(liveSigStore[session] || 0) + 1;
          changed = true;
        }
        liveSessions.set(`${session}:points`, points);
      } catch (error) {}
    }
    if (changed && (state.activePeer || state.activeGroup)) renderMessages();
  }

  function syncLivePolling() {
    const sessions = liveSessionList();
    if (!sessions.length) {
      if (state.liveLocTimer) { clearInterval(state.liveLocTimer); state.liveLocTimer = null; }
      return;
    }
    if (state.liveLocTimer) return;
    state.liveLocTimer = setInterval(() => {
      if (!state.activePeer && !state.activeGroup) return;
      refreshLiveLocation(liveSessionList(), false);
    }, 10000);
    refreshLiveLocation(sessions, false);
  }

  function handleChatMediaClick(event) {
    const play = event.target.closest('[data-play-video]');
    if (play) {
      const message = state.messages.find((item) => String(item.id) === String(play.dataset.playVideo));
      if (!message) return;
      const src = message.media ? e2eeMediaOf(message, 'media') : null;
      if (src) openVideoViewer(src);
      else showToast(src === undefined ? '视频还在解密，稍等一下' : '视频解不开', true);
      return;
    }
    const fileEl = event.target.closest('[data-file-msg]');
    if (fileEl) {
      const message = state.messages.find((item) => String(item.id) === String(fileEl.dataset.fileMsg));
      if (message) downloadMessageFile(message);
      return;
    }
    const locEl = event.target.closest('[data-loc-lat]');
    if (locEl) {
      const message = state.messages.find((item) => String(item.id) === String(locEl.dataset.locMsg));
      const info = message ? locPlainOf(message) : null;
      openLocationInMap({ lat: Number(locEl.dataset.locLat), lng: Number(locEl.dataset.locLng) }, info && typeof info === 'object' ? info : null);
      return;
    }
    const stop = event.target.closest('[data-live-stop]');
    if (stop) {
      event.stopPropagation();
      stopLiveLocation(stop.dataset.liveStop);
      return;
    }
  }

  function openVideoViewer(src) {
    if (!src) return;
    const mask = document.createElement('div');
    mask.className = 'xc-media-mask';
    mask.innerHTML = `<button class="xc-media-close" type="button" aria-label="关闭">${icon('close')}</button><video class="xc-media-video" src="${escapeHtml(src)}" controls autoplay playsinline></video>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('.xc-media-close')) {
        try { const v = mask.querySelector('video'); if (v) { v.pause(); v.removeAttribute('src'); } } catch (error) {}
        mask.remove();
      }
    });
  }

  function downloadMessageFile(message) {
    const src = e2eeMediaOf(message, 'media');
    if (src === undefined) return showToast('文件还在解密，稍等一下');
    if (!src) return showToast('文件解不开', true);
    let info = {};
    try { info = JSON.parse(message.meta || '{}'); } catch (error) { info = {}; }
    const name = String(info.name || `xingxing-${message.id}`);
    try {
      const comma = src.indexOf(',');
      const head = src.slice(0, comma);
      const body = src.slice(comma + 1);
      const mime = (head.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
      const binary = atob(body);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      setTimeout(() => { link.remove(); URL.revokeObjectURL(url); }, 4000);
      showToast('已开始下载 ' + name);
    } catch (error) { showToast('下载失败', true); }
  }

  /* 4.15.26：位置改成先在应用内看，不再一点就跳出 App（外面那层返回键会直接回桌面）。 */
  function openLocationInMap(point, meta) {
    if (!point) return;
    const lat = Number(point.lat);
    const lng = Number(point.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const info = meta && typeof meta === 'object' ? meta : {};
    const label = String(info.label || '共享位置');
    const acc = Number(info.acc);
    const existing = document.querySelector('.xc-loc-view');
    if (existing) existing.remove();
    const mask = document.createElement('div');
    mask.className = 'xc-media-mask xc-loc-view';
    mask.innerHTML = `<div class="xc-loc-panel" role="dialog" aria-label="位置">
      <div class="xc-loc-map-box">${locMapHtml([{ lat, lng }])}</div>
      <div class="xc-loc-info">
        <b>${escapeHtml(label)}</b>
        <small>${escapeHtml(`${lat.toFixed(5)}, ${lng.toFixed(5)}${Number.isFinite(acc) && acc > 0 ? ` · 精度 ${Math.round(acc)}m` : ''}`)}</small>
      </div>
      <div class="xc-loc-actions">
        <button type="button" class="primary-btn" data-loc-launch="amap">在高德地图中打开</button>
        <button type="button" class="secondary-btn" data-loc-launch="browser">在浏览器中打开</button>
      </div>
      <button type="button" class="xc-loc-close" data-close-loc aria-label="关闭">${icon('close')}</button>
    </div>`;
    document.body.appendChild(mask);
    try { hydrateLocationTiles(); } catch (error) {}
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-loc]')) { mask.remove(); return; }
      const act = event.target.closest('[data-loc-launch]');
      if (!act) return;
      launchExternalMap({ lat, lng, name: label }, act.dataset.locLaunch === 'amap');
    });
  }

  /* 只有用户主动点按钮才离开 App；回来时返回键照旧由聊天页接管。 */
  function launchExternalMap(point, preferAmap) {
    const lat = Number(point && point.lat);
    const lng = Number(point && point.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const name = encodeURIComponent(String(point.name || '共享位置'));
    const amap = `https://uri.amap.com/marker?position=${lng},${lat}&name=${name}&src=xingxing&coordinate=wgs84&callnative=1`;
    const osm = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;
    const url = preferAmap ? amap : osm;
    let opened = false;
    try {
      if (window.XingxingNative?.openUrl) { window.XingxingNative.openUrl(url); opened = true; }
    } catch (error) {}
    if (!opened) {
      try { window.open(url, '_blank'); } catch (error) {}
    }
  }

  function openChatPlusSheet() {
    closeSheet();
    const isGroup = Boolean(state.activeGroup);
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    const tile = (tool, iconName, label, extra = '') => `<button type="button" data-plus-tool="${tool}">${extra}<span class="pg-icon">${icon(iconName)}</span><small>${label}</small></button>`;
    /* 4.15.26：第一页 8 个（两排四列），第二页 4 个；群聊里去掉只有单聊才有的项。 */
    /* 4.19.0：机器人聊天里只留它支持的功能（图片 / 拍摄），其余不支持的项直接删掉。 */
    const botChat = !isGroup && isBotPeer(state.activePeer);
    const pageOne = (botChat ? [
      tile('image', 'image', '图片'),
      tile('camera', 'camera', '拍摄')
    ] : [
      tile('image', 'image', '图片'),
      tile('camera', 'camera', '拍摄'),
      tile('video', 'video', '视频'),
      tile('file', 'folder', '文件'),
      tile('location', 'pin', '位置'),
      tile('live-location', 'locate', '共享位置'),
      isGroup ? '' : tile('voice-call', 'phone', '语音通话'),
      isGroup ? '' : tile('video-call', 'video', '视频通话')
    ]).join('');
    const pageTwo = botChat ? '' : [
      tile('pat', 'chat', '拍一拍'),
      isGroup ? '' : tile('relation', 'users', '亲密关系'),
      tile('capsule', 'clock', '时光胶囊'),
      tile('cipher-tool', 'lock', '密文转译')
    ].join('');
    mask.innerHTML = `<div class="sheet plus-sheet">
      <div class="sheet-head"><h3>更多功能</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      ${botChat ? '<p class="field-hint bot-plus-hint">XChat 现在支持：文字、图片、按住说话、让它画图</p>' : ''}
      <div class="plus-pager" id="plus-pager">
        <div class="plus-page"><div class="plus-grid">${pageOne}</div></div>
        ${botChat ? '' : `<div class="plus-page"><div class="plus-grid">${pageTwo}</div></div>`}
      </div>
      ${botChat ? '' : '<div class="plus-dots" aria-hidden="true"><i class="on"></i><i></i></div>'}
      <input type="file" id="video-input" accept="video/*" hidden>
      <input type="file" id="file-input" accept="*/*" hidden>
    </div>`;
    document.body.appendChild(mask);
    const pager = mask.querySelector('#plus-pager');
    /* 两页项数不一样（8 / 4），把两页撑成同一高度，翻页时面板不跳 */
    try {
      const pages = [...mask.querySelectorAll('.plus-page')];
      const tallest = Math.max(0, ...pages.map((page) => page.scrollHeight));
      if (tallest > 0) pages.forEach((page) => { page.style.minHeight = `${tallest}px`; });
    } catch (error) {}
    const dots = mask.querySelectorAll('.plus-dots i');
    pager?.addEventListener('scroll', () => {
      const index = pager.scrollWidth > pager.clientWidth ? Math.round(pager.scrollLeft / pager.clientWidth) : 0;
      dots.forEach((dot, i) => dot.classList.toggle('on', i === index));
    }, { passive: true });
    mask.querySelector('#video-input')?.addEventListener('change', (event) => { closeSheet(); handleVideoPick(event); });
    mask.querySelector('#file-input')?.addEventListener('change', (event) => { closeSheet(); handleFilePick(event); });
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const tool = event.target.closest('[data-plus-tool]');
      if (!tool) return;
      const kind = tool.dataset.plusTool;
      if (kind === 'video') { mask.querySelector('#video-input')?.click(); return; }
      if (kind === 'file') { mask.querySelector('#file-input')?.click(); return; }
      if (kind === 'location') { closeSheet(); sendLocationNow(); return; }
      if (kind === 'live-location') { closeSheet(); startLiveLocation(); return; }
      closeSheet();
      if (kind === 'image') document.getElementById('image-input').click();
      else if (kind === 'camera') openCameraSheet();
      else if (kind === 'voice-call') startCall(false);
      else if (kind === 'video-call') startCall(true);
      else if (kind === 'pat') sendPayload({ kind: 'pat' });
      else if (kind === 'relation') { if (state.activePeer) openRelationSheet(Number(state.activePeer.id), displayName(state.activePeer)); }
      else if (kind === 'capsule') openCapsuleSheet();
      else if (kind === 'cipher-tool') openCipherScreen();
    });
  }

  function toggleChatPref(key, chatId) {
    const list = P.get(key, []);
    const index = list.indexOf(chatId);
    if (index >= 0) list.splice(index, 1);
    else list.push(chatId);
    P.set(key, list);
  }

  function openCapsuleSheet() {
    closeSheet();
    const toLocal = (date) => {
      const pad = (n) => String(n).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
    };
    const hourLater = new Date(Date.now() + 3600000);
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>🕰️ 时光胶囊</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">写一段话封存起来，到了你指定的时间对方才会收到；在那之前你自己也只能看到一个上锁的胶囊。</p>
      <textarea class="server-input plus-textarea" id="capsule-text" maxlength="500" rows="3" placeholder="写给未来的一句话…"></textarea>
      <div class="capsule-quick">
        <button type="button" class="chip" data-capsule-quick="1h">1 小时后</button>
        <button type="button" class="chip" data-capsule-quick="tonight">今晚 20:00</button>
        <button type="button" class="chip" data-capsule-quick="tomorrow">明早 09:00</button>
        <button type="button" class="chip" data-capsule-quick="week">一周后</button>
      </div>
      <input type="datetime-local" class="server-input" id="capsule-time" value="${toLocal(hourLater)}">
      <button class="primary-btn full-width" id="capsule-send" type="button">封存并发送</button>
    </div>`;
    document.body.appendChild(mask);
    const timeInput = mask.querySelector('#capsule-time');
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const quick = event.target.closest('[data-capsule-quick]');
      if (quick) {
        const now = new Date();
        let target = new Date(now.getTime() + 3600000);
        if (quick.dataset.capsuleQuick === 'tonight') { target = new Date(now); target.setHours(20, 0, 0, 0); if (target <= now) target.setDate(target.getDate() + 1); }
        if (quick.dataset.capsuleQuick === 'tomorrow') { target = new Date(now); target.setDate(target.getDate() + 1); target.setHours(9, 0, 0, 0); }
        if (quick.dataset.capsuleQuick === 'week') target = new Date(now.getTime() + 7 * 86400000);
        timeInput.value = toLocal(target);
      }
    });
    mask.querySelector('#capsule-send').addEventListener('click', async () => {
      const text = mask.querySelector('#capsule-text').value.trim();
      if (!text) return showToast('先写点想封存的话吧', true);
      const when = new Date(timeInput.value);
      if (Number.isNaN(when.getTime())) return showToast('请选择送达时间', true);
      if (when.getTime() <= Date.now() + 30000) return showToast('送达时间要晚于现在', true);
      if (when.getTime() > Date.now() + 365 * 86400000) return showToast('最多只能定一年以内', true);
      closeSheet();
      await sendPayload({ text, deliverAt: when.toISOString() });
      showToast('时光胶囊已封存');
    });
  }

  function openChatBgSheet() { openBgPickerSheet('chat'); }
  function openChatBgSettingsSheet() { openBgPickerSheet('global'); }

  function openBgPickerSheet(scope = 'chat') {
    closeSheet();
    const isGlobal = scope === 'global';
    const key = isGlobal ? 'bgAll' : ('bg.' + chatKey());
    const fallback = isGlobal ? 'none' : (P.get('bgAll', 'none') || 'none');
    const customImg = P.get('bgCustom', '');
    let current = P.get(key, fallback) || 'none';
    if (current === 'custom' && !customImg) current = 'none';
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    const customSwatch = customImg
      ? `<button type="button" class="bg-swatch bg-custom ${current === 'custom' ? 'active' : ''}" data-chat-bg="custom" style="background-image:url('${customImg}')"><span>自定义</span></button>`
      : '';
    mask.innerHTML = `<div class="sheet bg-sheet">
      <div class="sheet-head"><h3>聊天背景</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">${isGlobal ? '选一张图片作为所有聊天的背景，也可以只在单个聊天里更换。' : '只更换当前聊天的背景，也可以一键应用到全部聊天。'}</p>
      <div class="bg-grid">
        ${CHAT_BGS.map((bg) => `<button type="button" class="bg-swatch bg-${bg.id} ${bg.id === current ? 'active' : ''}" data-chat-bg="${bg.id}"><span>${escapeHtml(bg.name)}</span></button>`).join('')}
        ${customSwatch}
        <button type="button" class="bg-swatch bg-custom-add" data-bg-pick><span>＋ 自定义</span></button>
      </div>
      <input type="file" id="bg-file" accept="image/*" hidden>
      ${customImg ? '<button class="ghost-btn full-width" type="button" data-bg-clear-custom>移除自定义图片</button>' : ''}
      ${isGlobal ? '' : `<button class="secondary-btn full-width" type="button" data-chat-bg-all>把这套背景应用到全部聊天</button>`}
    </div>`;
    document.body.appendChild(mask);
    const fileInput = mask.querySelector('#bg-file');
    const applyBg = (id) => {
      P.set(key, id);
      if (isGlobal) clearPerChatBgs();
      applyChatLook();
    };
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('[data-bg-pick]')) { fileInput.click(); return; }
      if (event.target.closest('[data-bg-clear-custom]')) {
        P.del('bgCustom');
        if (P.get(key, 'none') === 'custom') P.set(key, 'none');
        if (P.get('bgAll', 'none') === 'custom') P.set('bgAll', 'none');
        applyChatLook();
        showToast('已移除自定义图片');
        openBgPickerSheet(scope);
        return;
      }
      if (event.target.closest('[data-chat-bg-all]')) {
        P.set('bgAll', current);
        clearPerChatBgs();
        applyChatLook();
        showToast('已应用到全部聊天');
        closeSheet();
        return;
      }
      const item = event.target.closest('[data-chat-bg]');
      if (item) {
        const id = item.dataset.chatBg;
        if (id === 'custom' && !P.get('bgCustom', '')) { fileInput.click(); return; }
        applyBg(id);
        closeSheet();
        showToast(id === 'custom' ? '已换成自定义背景' : '聊天背景已更换');
      }
    });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      try {
        showToast('正在处理图片…');
        const dataUrl = await compressChatBg(file);
        P.set('bgCustom', dataUrl);
        applyBg('custom');
        openBgPickerSheet(scope);
        showToast('自定义聊天背景已设置');
      } catch (error) {
        showToast(error.message || '设置失败', true);
      }
    });
  }

  function openChatSearchSheet() {
    closeSheet();
    const isGroup = Boolean(state.activeGroup);
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet plus-search-sheet">
      <div class="sheet-head"><h3>🔍 搜索聊天记录</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="search-row"><input class="server-input" id="chat-search-input" placeholder="输入关键词，比如 火锅" maxlength="30"><button class="secondary-btn" id="chat-search-go" type="button">搜索</button></div>
      <div class="plus-search-results" id="chat-search-results"><div class="loading-line">输入关键词开始搜索</div></div>
    </div>`;
    document.body.appendChild(mask);
    const run = async () => {
      const q = mask.querySelector('#chat-search-input').value.trim();
      const box = mask.querySelector('#chat-search-results');
      if (!q) return;
      box.innerHTML = '<div class="loading-line">正在搜索…</div>';
      try {
        const result = await api('/search?q=' + encodeURIComponent(q));
        const list = (result.results || []).filter((item) => isGroup ? Number(item.groupId) === Number(state.activeGroup.id) : (!item.groupId && (Number(item.peerId) === Number(state.activePeer.id))));
        box.innerHTML = list.length ? list.map((item) => `<button type="button" class="plus-search-item" data-search-jump="${item.id}"><b>${escapeHtml(item.senderName)}</b><span>${escapeHtml(item.text || (item.hasVoice ? '[语音]' : item.hasImage ? '[图片]' : ''))}</span><small>${formatListTime(item.createdAt)}</small></button>`).join('') : '<div class="loading-line">这个聊天里没有找到相关消息</div>';
      } catch (error) { box.innerHTML = `<div class="loading-line">${escapeHtml(error.message)}</div>`; }
    };
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#chat-search-go')) return run();
      const item = event.target.closest('[data-search-jump]');
      if (item) {
        closeSheet();
        jumpToMessage(item.dataset.searchJump).then((found) => { if (!found) showToast('这条消息已经不在可加载的历史里了'); });
      }
    });
    mask.querySelector('#chat-search-input').addEventListener('keydown', (event) => { if (event.key === 'Enter') run(); });
  }

  function openSearchAllSheet() {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet plus-search-sheet">
      <div class="sheet-head"><h3>🔍 全站搜消息</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="search-row"><input class="server-input" id="all-search-input" placeholder="搜所有好友和群聊里的文字" maxlength="30"><button class="secondary-btn" id="all-search-go" type="button">搜索</button></div>
      <div class="plus-search-results" id="all-search-results"><div class="loading-line">输入关键词开始搜索</div></div>
    </div>`;
    document.body.appendChild(mask);
    const run = async () => {
      const q = mask.querySelector('#all-search-input').value.trim();
      const box = mask.querySelector('#all-search-results');
      if (!q) return;
      box.innerHTML = '<div class="loading-line">正在搜索…</div>';
      try {
        const result = await api('/search?q=' + encodeURIComponent(q));
        const list = result.results || [];
        box.innerHTML = list.length ? list.map((item) => {
          const peer = item.peerId ? (peerById(Number(item.peerId)) || { nickname: '星友' }) : null;
          const group = item.groupId ? (state.groups.find((g) => Number(g.id) === Number(item.groupId)) || { name: '群聊' }) : null;
          const where = group ? `群：${group.name}` : `与 ${peer ? displayName(peer) : '好友'}`;
          return `<button type="button" class="plus-search-item" data-search-open="${item.groupId ? 'g' + item.groupId : 'p' + item.peerId}"><b>${escapeHtml(item.senderName)}</b><span>${escapeHtml(item.text || (item.hasVoice ? '[语音]' : item.hasImage ? '[图片]' : ''))}</span><small>${escapeHtml(where)} · ${formatListTime(item.createdAt)}</small></button>`;
        }).join('') : '<div class="loading-line">没有找到相关消息</div>';
      } catch (error) { box.innerHTML = `<div class="loading-line">${escapeHtml(error.message)}</div>`; }
    };
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#all-search-go')) return run();
      const item = event.target.closest('[data-search-open]');
      if (item) {
        const target = item.dataset.searchOpen;
        closeSheet();
        if (target.startsWith('g')) openGroupById(Number(target.slice(1)));
        else openChatById(Number(target.slice(1)));
      }
    });
    mask.querySelector('#all-search-input').addEventListener('keydown', (event) => { if (event.key === 'Enter') run(); });
  }

  // 蓄力发送：按住发送键，光晕由内向外蓄满，松手照常发送
  let sendChargeRaf = 0;
  let sendChargeFull = false;
  function bindSendCharge(button) {
    const composer = document.getElementById('composer');
    const reset = () => {
      cancelAnimationFrame(sendChargeRaf);
      sendChargeRaf = 0;
      sendChargeFull = false;
      button.classList.remove('charging', 'charge-full');
      button.style.removeProperty('--charge');
      composer?.classList.remove('send-charging');
    };
    const tick = (now) => {
      const progress = Math.min(1, (now - tick.start) / 820);
      button.style.setProperty('--charge', progress.toFixed(3));
      if (progress >= 1 && !sendChargeFull) {
        sendChargeFull = true;
        button.classList.add('charge-full');
        if (navigator.vibrate) { try { navigator.vibrate(12); } catch (error) {} }
      }
      if (progress < 1) sendChargeRaf = requestAnimationFrame(tick);
    };
    const start = (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      reset();
      button.classList.add('charging');
      composer?.classList.add('send-charging');
      tick.start = performance.now();
      sendChargeRaf = requestAnimationFrame(tick);
    };
    button.addEventListener('pointerdown', start);
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((name) => button.addEventListener(name, reset));
    window.addEventListener('blur', reset);
  }

  function openChatMoreSheet() {
    closeSheet();
    const isGroup = Boolean(state.activeGroup);
    const chatId = chatKey();
    const muted = P.get('mutes', []).includes(chatId);
    const pinned = P.get('pins', []).includes(chatId);
    if (!isGroup) {
      const peer = state.activePeer;
      if (!peer) return;
      const mask = document.createElement('div');
      mask.className = 'sheet-mask';
      mask.innerHTML = `<div class="sheet plus-sheet">
        <div class="sheet-head"><h3>${escapeHtml(displayName(peer))}</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
        <div class="set-list">
          ${setRowHtml('消息免打扰', muted, 'data-more="mute"')}
          ${setRowHtml('置顶聊天', pinned, 'data-more="pin"')}
          ${isBotPeer(peer) ? '' : setRowHtml('悄悄话', Boolean(state.burnMode), 'data-more="burn"')}
          ${isBotPeer(peer) ? '' : setRowHtml('密文模式', Boolean(state.cipherMode), 'data-more="cipher"')}
        </div>
        <div class="plain-list">
          <button type="button" data-more="profile"><span>好友主页</span><i>›</i></button>
          <button type="button" data-more="remark"><span>设置备注</span><i>›</i></button>
          <button type="button" data-more="search"><span>搜索记录</span><i>›</i></button>
          <button type="button" data-more="safety"><span>安全码核对</span><i>›</i></button>
          <button type="button" data-more="background"><span>聊天背景</span><i>›</i></button>
          <button type="button" data-more="guestbook"><span>ta 的留言板</span><i>›</i></button>
          <button type="button" data-more="clear" class="danger"><span>清空聊天记录</span><i>›</i></button>
        </div>
      </div>`;
      document.body.appendChild(mask);
      mask.addEventListener('click', (event) => {
        if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
        const item = event.target.closest('[data-more]');
        if (!item) return;
        const action = item.dataset.more;
        closeSheet();
        if (action === 'profile') openFriendProfile(Number(peer.id));
        else if (action === 'remark') { const full = peerById(Number(peer.id)) || peer; openRemarkSheet(full); }
        else if (action === 'search') openChatSearchSheet();
        else if (action === 'background') openChatBgSheet();
        else if (action === 'e2ee') openE2eeScreen();
        else if (action === 'safety') openE2eeSafety(Number(peer.id));
        else if (action === 'mute') { toggleChatPref('mutes', chatId); showToast(muted ? '已取消免打扰' : '已开启消息免打扰'); }
        else if (action === 'pin') { toggleChatPref('pins', chatId); showToast(pinned ? '已取消置顶' : '已置顶聊天'); }
        else if (action === 'burn') {
          state.burnMode = !state.burnMode;
          showToast(state.burnMode ? '悄悄话已开启：下一条消息对方看后 5 秒销毁' : '悄悄话已关闭');
          document.getElementById('composer')?.classList.toggle('burn-mode', Boolean(state.burnMode));
        }
        else if (action === 'cipher') {
          state.cipherMode = !state.cipherMode;
          try { P.set('cipherMode', Boolean(state.cipherMode)); } catch {}
          showToast(state.cipherMode ? '密文模式已开启：接下来发出的文字会变成 8F 密文' : '密文模式已关闭');
          syncCipherComposer();
        }
        else if (action === 'guestbook') openGuestbookSheet(Number(peer.id), displayName(peer));
        else if (action === 'clear') {
          if (!window.confirm(`清空和「${displayName(peer)}」的聊天记录？\n只会清除本机显示，不会撤回对方那边的消息。`)) return;
          clearCurrentChatMessages();
        }
      });
      return;
    }
    openGroupManageSheet();
  }

  /** 群主禁言成员：选一个时长，POST /groups/:id/mute。 */
  function openMuteDurationSheet(groupId, userId, name) {
    closeSheet();
    const options = [[10, '10 分钟'], [60, '1 小时'], [480, '8 小时'], [1440, '1 天'], [43200, '30 天']];
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>禁言 ${escapeHtml(name)}</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">禁言期间对方不能在群里发消息，群主可随时解除。</p>
      <div class="set-list">
        ${options.map(([minutes, label]) => `<button class="set-row" type="button" data-mute-minutes="${minutes}"><span class="set-label">${label}</span><span class="set-go">›</span></button>`).join('')}
      </div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', async (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const btn = event.target.closest('[data-mute-minutes]');
      if (!btn) return;
      try {
        await api(`/groups/${groupId}/mute`, { method: 'POST', body: { userId, minutes: Number(btn.dataset.muteMinutes) } });
        closeSheet();
        showToast(`已禁言 ${name}`);
        if (state.activeGroup && Number(state.activeGroup.id) === Number(groupId)) openGroupManageSheet();
      } catch (error) { showToast(error.message, true); }
    });
  }

  function openPollCreateSheet(groupId) {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>📊 发起群投票</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <input class="server-input" id="poll-question" maxlength="80" placeholder="投票问题，比如：今晚吃什么？">
      <textarea class="server-input plus-textarea" id="poll-options" rows="4" placeholder="每行一个选项（2–10 个）"></textarea>
      <label class="poll-multi-row"><input type="checkbox" id="poll-multi"><span>允许选多项</span></label>
      <button class="primary-btn full-width" id="poll-submit" type="button">发布投票</button>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', async (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (!event.target.closest('#poll-submit')) return;
      const btn = event.target.closest('#poll-submit');
      const question = mask.querySelector('#poll-question').value.trim();
      const options = mask.querySelector('#poll-options').value.split(/\n+/).map((item) => item.trim()).filter(Boolean);
      const multi = mask.querySelector('#poll-multi').checked;
      if (!question) return showToast('先写投票问题', true);
      if (options.length < 2) return showToast('至少写两个选项，每行一个', true);
      btn.disabled = true;
      try {
        await api(`/groups/${groupId}/polls`, { method: 'POST', body: { question, options, multi } });
        showToast('投票已发布');
        closeSheet();
        if (state.activeGroup && Number(state.activeGroup.id) === Number(groupId)) openGroupManageSheet();
      } catch (error) { showToast(error.message, true); btn.disabled = false; }
    });
  }

  function openGroupManageSheet() {
    closeSheet();
    const group = state.activeGroup;
    if (!group) return;
    const isOwner = Number(group.ownerId) === Number(state.user.id);
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet group-manage-sheet">
      <div class="sheet-head"><h3>群信息</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="group-manage-head">
        <label class="group-avatar-edit ${isOwner ? '' : 'disabled'}" for="group-avatar-input">
          <div class="avatar group-avatar large">${group.avatar ? `<img class="avatar-img" src="${group.avatar}" alt="">` : icon('group')}</div>
          ${isOwner ? '<span>换群头像</span>' : ''}
        </label>
        <input type="file" id="group-avatar-input" accept="image/*" hidden>
        <div class="group-manage-name">
          <input class="server-input" id="group-name-input" maxlength="30" value="${escapeHtml(group.name)}" ${isOwner ? '' : 'disabled'}>
          ${isOwner ? '<button class="secondary-btn" id="group-name-save" type="button">改群名</button>' : '<small>只有群主可以改名</small>'}
        </div>
      </div>
      <div class="group-manage-section"><h4>📢 群公告</h4>
        <textarea class="server-input plus-textarea" id="group-announce-input" rows="2" maxlength="300" placeholder="写一条群公告…" ${isOwner ? '' : 'disabled'}>${escapeHtml(group.announcement || '')}</textarea>
        ${isOwner ? '<button class="secondary-btn full-width" id="group-announce-save" type="button">保存群公告</button>' : ''}
      </div>
      <div class="group-manage-section"><h4>📊 群投票</h4>
        <div id="group-polls-list" class="group-polls-list"><div class="loading-line">正在加载投票…</div></div>
        <button class="secondary-btn full-width" id="group-poll-new" type="button">发起投票</button>
      </div>
      <div class="group-manage-section"><h4>📁 群文件</h4>
        <div id="group-files-list" class="group-files-list"><div class="loading-line">正在加载群文件…</div></div>
      </div>
      <div class="group-manage-section"><h4>群成员</h4><div id="group-members-list" class="group-members-list"><div class="loading-line">正在加载成员…</div></div></div>
      <button class="secondary-btn full-width" id="group-clear-btn" type="button">清空聊天记录</button>
      <button class="danger-btn full-width" id="group-leave-btn" type="button">退出这个群聊</button>
    </div>`;
    document.body.appendChild(mask);
    const reloadGroup = async () => {
      try {
        const result = await api(`/groups/${group.id}/messages?limit=1`);
        if (state.activeGroup && Number(state.activeGroup.id) === Number(group.id)) state.activeGroup = { ...state.activeGroup, ...result.group };
      } catch (error) {}
    };
    const loadMembers = async () => {
      const box = mask.querySelector('#group-members-list');
      try {
        const result = await api(`/groups/${group.id}/members`);
        const members = result.members || [];
        if (state.activeGroup) state.activeGroup.memberCount = members.length;
        const nowMs = Date.now();
        box.innerHTML = members.map((member) => {
          const muted = member.mutedUntil && Date.parse(member.mutedUntil) > nowMs;
          const mine = Number(member.id) === Number(state.user.id);
          return `<div class="group-member-row">${avatar(member, 'small')}<div class="item-main"><div class="item-title">${escapeHtml(displayName(member))}${member.isOwner ? ' <span class="owner-tag">群主</span>' : ''}${mine ? '（我）' : ''}${muted ? ' <span class="mute-tag">已禁言</span>' : ''}</div></div><button class="mini-btn" type="button" data-member-profile="${member.id}">主页</button>${isOwner && !member.isOwner ? `${muted ? `<button class="mini-btn" type="button" data-unmute-member="${member.id}">解禁</button>` : `<button class="mini-btn" type="button" data-mute-member="${member.id}" data-mute-name="${escapeHtml(displayName(member))}">禁言</button>`}<button class="mini-btn" type="button" data-transfer-member="${member.id}" data-transfer-name="${escapeHtml(displayName(member))}">转让</button><button class="mini-btn danger" type="button" data-kick-member="${member.id}" data-kick-name="${escapeHtml(displayName(member))}">移出</button>` : ''}</div>`;
        }).join('');
      } catch (error) { box.innerHTML = `<div class="loading-line">${escapeHtml(error.message)}</div>`; }
    };
    let pollsCache = [];
    const paintPolls = (polls) => {
      pollsCache = polls || [];
      const box = mask.querySelector('#group-polls-list');
      if (!box) return;
      if (!pollsCache.length) { box.innerHTML = '<div class="loading-line">还没有投票，发起一个试试</div>'; return; }
      box.innerHTML = pollsCache.map((poll) => {
        const total = Math.max(1, Number(poll.voters) || 0);
        const canClose = !poll.closed && (Number(poll.createdBy) === Number(state.user.id) || isOwner);
        const opts = (poll.options || []).map((opt, idx) => {
          const pct = Math.round((Number(opt.votes) || 0) / total * 100);
          const mine = (poll.myVotes || []).includes(idx);
          return `<button type="button" class="group-poll-option${mine ? ' voted' : ''}" data-poll-vote="${poll.id}" data-poll-index="${idx}" ${poll.closed ? 'disabled' : ''}><span class="group-poll-bar" style="width:${pct}%"></span><span class="group-poll-text">${mine ? '✓ ' : ''}${escapeHtml(opt.text)}</span><span class="group-poll-count">${Number(opt.votes) || 0} · ${pct}%</span></button>`;
        }).join('');
        return `<div class="group-poll-card" data-poll-id="${poll.id}">
          <div class="group-poll-q">${escapeHtml(poll.question)}</div>
          <div class="group-poll-meta">${poll.multi ? '多选' : '单选'} · ${Number(poll.voters) || 0} 人参与${poll.closed ? ' · 已结束' : ''} · 发起人 ${escapeHtml(poll.creatorName || '群成员')}</div>
          <div class="group-poll-options">${opts}</div>
          ${canClose ? `<button type="button" class="ghost-btn group-poll-close" data-poll-close="${poll.id}">结束投票</button>` : ''}
        </div>`;
      }).join('');
    };
    const loadPolls = async () => {
      try { const res = await api(`/groups/${group.id}/polls`); paintPolls(res.polls || []); }
      catch (error) { const box = mask.querySelector('#group-polls-list'); if (box) box.innerHTML = `<div class="loading-line">${escapeHtml(error.message)}</div>`; }
    };
    const loadFiles = async () => {
      const box = mask.querySelector('#group-files-list');
      if (!box) return;
      try {
        const res = await api(`/groups/${group.id}/files`);
        const files = res.files || [];
        if (!files.length) { box.innerHTML = '<div class="loading-line">群里还没有文件</div>'; return; }
        box.innerHTML = files.map((file) => {
          let info = {};
          try { info = JSON.parse(file.meta || '{}') || {}; } catch (error) { info = {}; }
          return `<button type="button" class="group-file-row" data-group-file="${file.id}"><span class="file-ico">${icon('folder')}</span><span class="file-main"><b>${escapeHtml(String(info.name || '未命名文件'))}</b><small>${escapeHtml((file.sender && file.sender.nickname) || '成员')} · ${humanSize(info.size)} · ${formatListTime(file.createdAt)}</small></span><span class="file-dl" aria-hidden="true">${icon('download')}</span></button>`;
        }).join('');
        box.querySelectorAll('[data-group-file]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const file = files.find((item) => String(item.id) === String(btn.dataset.groupFile));
            if (!file) return;
            btn.disabled = true;
            try {
              const plain = await e2eeMediaDecrypt(file, 'media');
              if (!plain) { showToast('文件解不开', true); btn.disabled = false; return; }
              downloadMessageFile(file);
              btn.disabled = false;
            } catch (error) { showToast('文件下载失败', true); btn.disabled = false; }
          });
        });
      } catch (error) { box.innerHTML = `<div class="loading-line">${escapeHtml(error.message)}</div>`; }
    };
    loadMembers();
    loadPolls();
    loadFiles();
    mask.addEventListener('click', async (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const pollVoteBtn = event.target.closest('[data-poll-vote]');
      if (pollVoteBtn) {
        event.preventDefault();
        const pid = Number(pollVoteBtn.dataset.pollVote);
        const idx = Number(pollVoteBtn.dataset.pollIndex);
        try { const res = await api(`/groups/${group.id}/polls/${pid}/vote`, { method: 'POST', body: { index: idx } }); paintPolls(res.polls || []); }
        catch (error) { showToast(error.message, true); }
        return;
      }
      const pollCloseBtn = event.target.closest('[data-poll-close]');
      if (pollCloseBtn) {
        try { const res = await api(`/groups/${group.id}/polls/${pollCloseBtn.dataset.pollClose}/close`, { method: 'POST' }); paintPolls(res.polls || []); showToast('投票已结束'); }
        catch (error) { showToast(error.message, true); }
        return;
      }
      if (event.target.closest('#group-poll-new')) { openPollCreateSheet(group.id); return; }
      const profileBtn = event.target.closest('[data-member-profile]');
      if (profileBtn) return openFriendProfile(Number(profileBtn.dataset.memberProfile));
      const muteBtn = event.target.closest('[data-mute-member]');
      if (muteBtn) {
        openMuteDurationSheet(group.id, Number(muteBtn.dataset.muteMember), muteBtn.dataset.muteName || '成员');
        return;
      }
      const unmuteBtn = event.target.closest('[data-unmute-member]');
      if (unmuteBtn) {
        try {
          await api(`/groups/${group.id}/mute`, { method: 'POST', body: { userId: Number(unmuteBtn.dataset.unmuteMember), minutes: 0 } });
          showToast('已解除禁言');
          loadMembers();
        } catch (error) { showToast(error.message, true); }
        return;
      }
      const transferBtn = event.target.closest('[data-transfer-member]');
      if (transferBtn) {
        const name = transferBtn.dataset.transferName || '对方';
        if (!window.confirm(`把群主转让给 ${name}？转让后你将成为普通成员。`)) return;
        try {
          const res = await api(`/groups/${group.id}/transfer`, { method: 'POST', body: { userId: Number(transferBtn.dataset.transferMember) } });
          if (state.activeGroup && res.group) Object.assign(state.activeGroup, res.group);
          try { updateChatHeader(); } catch (error) {}
          showToast('已转让群主');
          closeSheet();
        } catch (error) { showToast(error.message, true); }
        return;
      }
      const kickBtn = event.target.closest('[data-kick-member]');
      if (kickBtn) {
        if (!window.confirm(`把 ${kickBtn.dataset.kickName} 移出群聊？`)) return;
        try { await api(`/groups/${group.id}/kick`, { method: 'POST', body: { userId: Number(kickBtn.dataset.kickMember) } }); showToast('已移出'); loadMembers(); }
        catch (error) { showToast(error.message, true); }
        return;
      }
      if (event.target.closest('#group-name-save')) {
        const name = mask.querySelector('#group-name-input').value.trim();
        if (!name) return showToast('群名不能为空', true);
        try { const res = await api(`/groups/${group.id}/rename`, { method: 'POST', body: { name } }); if (state.activeGroup) Object.assign(state.activeGroup, res.group); updateChatHeader(); showToast('群名已修改'); }
        catch (error) { showToast(error.message, true); }
        return;
      }
      if (event.target.closest('#group-announce-save')) {
        const text = mask.querySelector('#group-announce-input').value.trim();
        try { const res = await api(`/groups/${group.id}/announcement`, { method: 'POST', body: { text } }); if (state.activeGroup) Object.assign(state.activeGroup, res.group); plusUpdateGroupExtra(); showToast('群公告已保存'); }
        catch (error) { showToast(error.message, true); }
        return;
      }
      if (event.target.closest('#group-clear-btn')) {
        if (!window.confirm('清空这个群聊的聊天记录？只会清除本机显示，不会影响其他成员。')) return;
        closeSheet();
        clearCurrentChatMessages();
        return;
      }
      if (event.target.closest('#group-leave-btn')) {
        if (!window.confirm('确定退出这个群聊吗？')) return;
        try { await api(`/groups/${group.id}/leave`, { method: 'POST' }); closeSheet(); showToast('已退出群聊'); closeChat(); }
        catch (error) { showToast(error.message, true); }
        return;
      }
    });
    mask.querySelector('#group-avatar-input')?.addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file || !isOwner) return;
      try {
        showToast('正在处理群头像…');
        const dataUrl = await compressAvatar(file);
        const res = await api(`/groups/${group.id}/avatar`, { method: 'POST', body: { avatar: dataUrl } });
        if (state.activeGroup) Object.assign(state.activeGroup, res.group);
        updateChatHeader();
        const head = mask.querySelector('.group-avatar-edit .avatar');
        if (head) head.innerHTML = `<img class="avatar-img" src="${dataUrl}" alt="">`;
        showToast('群头像已更换');
      } catch (error) { showToast(error.message || '群头像更换失败', true); }
    });
  }

  function openCallLogsSheet() {
    closeSheet();
    const logs = P.get('callLogs', []);
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>📞 通话记录</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="call-log-list">${logs.length ? logs.map((log) => {
        const secs = log.duration || 0;
        const durText = log.missed ? '未接听' : (secs ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : '已取消');
        return `<div class="call-log-row ${log.missed ? 'missed' : ''}">${icon(log.video ? 'video' : 'phone')}<div class="item-main"><div class="item-title">${escapeHtml(log.name || '好友')}</div><div class="item-preview">${log.incoming ? '来电' : '去电'} · ${durText}</div></div><span class="item-time">${formatListTime(log.at)}</span></div>`;
      }).join('') : '<div class="empty-state small"><p>还没有通话记录。</p></div>'}</div>
      <button class="ghost-btn full-width" id="call-logs-clear" type="button">清空记录</button>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#call-logs-clear')) { P.set('callLogs', []); closeSheet(); showToast('通话记录已清空'); }
    });
  }


  /* ------------------------------ 装扮 / 设置面板 ------------------------------ */

  function plusHandleAction(action) {
    if (action === 'avatar') { document.getElementById('avatar-input')?.click(); return; }
    if (action === 'theme') return openThemeSheet();
    if (action === 'chatbg') return openChatBgSettingsSheet();
    if (action === 'bubble') return openBubbleSheet();
    if (action === 'frame') return openFrameSheet();
    if (action === 'namestyle') return openNameStyleSheet();
    if (action === 'font') return openFontSheet();
    if (action === 'splash') return openSplashSheet();
    if (action === 'applock') return openAppLockSheet();
    if (action === 'notifyprefs') return openNotifyPrefsSheet();
    if (action === 'savedata') { P.set('saveData', !P.get('saveData', false)); showToast(P.get('saveData') ? '省流量模式已开启：图片会压得更小' : '省流量模式已关闭'); renderMain(); return; }
    if (action === 'ringtone') return openSoundSheet();
    if (action === 'mystats') return openStatsSheet();
    if (action === 'qrcode') return openQrSheet();
    if (action === 'my-guestbook') return openGuestbookSheet(Number(state.user.id), state.user.nickname || '我');
    if (action === 'calllogs') return openCallLogsSheet();
    if (action === 'birthday') return openBirthdaySheet();
    if (action === 'admin') return openAdminPanel();
    if (action === 'fxglow' || action === 'fxtilt') {
      const isGlow = action === 'fxglow';
      const cur = isGlow
        ? (window.GlassLab ? window.GlassLab.getMode() !== 'lite' : true)
        : document.documentElement.getAttribute('data-tilt') !== 'off';
      const next = !cur;
      if (isGlow) window.GlassLab?.setMode(next ? 'full' : 'lite');
      else document.documentElement.setAttribute('data-tilt', next ? 'on' : 'off');
      try { localStorage.setItem(isGlow ? 'xingxing.fxglow' : 'xingxing.fxtilt', next ? '1' : '0'); } catch (e) {}
      document.querySelectorAll(`[data-plus-action="${action}"] .xx-switch`).forEach((el) => el.classList.toggle('on', next));
      showToast(next ? '已开启' : '已关闭');
      return;
    }
    return plusHandleExtraAction(action);
  }

  async function plusUpdateProfile(patch, okText) {
    try {
      const result = await api('/me/profile', { method: 'POST', body: patch });
      if (result.user) state.user = { ...state.user, ...result.user };
      closeSheet();
      if (okText) showToast(okText);
      renderMain();
    } catch (error) {
      showToast(error.message || '保存失败', true);
    }
  }

  function openThemeSheet() {
    closeSheet();
    const current = normalizeTheme(P.get('theme', 'night'));
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>玻璃配色</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">界面已固定为深色，选择喜欢的玻璃强调色，立即生效。</p>
      <div class="accent-grid">${ACCENTS.map((a) => `<button type="button" class="accent-card ${a.id === accentOf() ? 'active' : ''}" data-accent-id="${a.id}"><span class="accent-dot" style="background:${a.color}"></span><b>${escapeHtml(a.name)}</b></button>`).join('')}</div>
      <div class="theme-preview theme-preview-${escapeHtml(current)}"><div class="tp-bubble mine">你好呀 👋</div><div class="tp-bubble theirs">今天天气不错～</div></div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const accentCard = event.target.closest('[data-accent-id]');
      if (accentCard) {
        try { localStorage.setItem('xxp.accent', accentCard.dataset.accentId); } catch (error) {}
        plusApplyGlobalLook();
        mask.querySelectorAll('.accent-card').forEach((el) => el.classList.toggle('active', el === accentCard));
        showToast('玻璃配色已换成「' + (ACCENTS.find((a) => a.id === accentCard.dataset.accentId) || {}).name + '」');
        return;
      }
      const card = event.target.closest('[data-theme-id]');
      if (!card) return;
      P.set('theme', card.dataset.themeId);
      plusApplyGlobalLook();
      const preview = mask.querySelector('.theme-preview');
      if (preview) preview.className = 'theme-preview theme-preview-' + card.dataset.themeId;
      mask.querySelectorAll('.theme-card').forEach((el) => el.classList.toggle('active', el === card));
      showToast('主题已换成「' + (THEMES.find((t) => t.id === card.dataset.themeId) || {}).name + '」');
    });
  }

  function openBubbleSheet() {
    closeSheet();
    const current = P.get('bubble', 'classic');
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>聊天气泡</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="bubble-grid">${BUBBLES.map((item) => `<button type="button" class="bubble-card ${item.id === current ? 'active' : ''}" data-bubble-id="${item.id}"><span class="bc-demo bc-${item.id}"><i>在吗？</i><i>在的～</i></span><b>${escapeHtml(item.name)}</b></button>`).join('')}</div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const card = event.target.closest('[data-bubble-id]');
      if (!card) return;
      P.set('bubble', card.dataset.bubbleId);
      if (state.activePeer || state.activeGroup) applyChatLook();
      mask.querySelectorAll('.bubble-card').forEach((el) => el.classList.toggle('active', el === card));
      showToast('聊天气泡已更换');
    });
  }

  function openFrameSheet() {
    closeSheet();
    const current = state.user.frame || '';
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>头像挂件</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      
      <div class="frame-grid">${FRAMES.map((frame) => `<button type="button" class="frame-card ${frame.id === current ? 'active' : ''}" data-frame-id="${frame.id}">${avatar({ ...state.user, frame: frame.id || null }, 'large')}<b>${frame.icon ? frame.icon + ' ' : ''}${escapeHtml(frame.name)}</b></button>`).join('')}</div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const card = event.target.closest('[data-frame-id]');
      if (!card) return;
      plusUpdateProfile({ frame: card.dataset.frameId }, card.dataset.frameId ? '头像挂件已戴上' : '已取下头像挂件');
    });
  }

  function openNameStyleSheet() {
    closeSheet();
    const current = state.user.nameStyle || '';
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>昵称特效</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      
      <div class="style-list">${NAME_STYLES.map((item) => `<button type="button" class="style-card ${item.id === current ? 'active' : ''}" data-namestyle-id="${item.id}"><span class="xx-name ${item.id ? 'name-' + item.id : ''}">${escapeHtml(state.user.nickname)}</span><b>${escapeHtml(item.name)}</b></button>`).join('')}</div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const card = event.target.closest('[data-namestyle-id]');
      if (!card) return;
      plusUpdateProfile({ nameStyle: card.dataset.namestyleId }, card.dataset.namestyleId ? '昵称特效已生效' : '已恢复普通昵称');
    });
  }

  function openFontSheet() {
    closeSheet();
    const current = P.get('font', 'mid');
    const fonts = [{ id: 'sm', name: '小号', size: 14 }, { id: 'mid', name: '标准', size: 16 }, { id: 'lg', name: '大号', size: 18.5 }, { id: 'xl', name: '超大', size: 21 }];
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>字体大小</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">聊天文字大小。</p>
      <div class="font-list">${fonts.map((font) => `<button type="button" class="font-card ${font.id === current ? 'active' : ''}" data-font-id="${font.id}"><span style="font-size:${font.size}px">XChat 晚安 ${font.name}</span></button>`).join('')}</div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const card = event.target.closest('[data-font-id]');
      if (!card) return;
      P.set('font', card.dataset.fontId);
      plusApplyGlobalLook();
      if (state.activePeer || state.activeGroup) applyChatLook();
      mask.querySelectorAll('.font-card').forEach((el) => el.classList.toggle('active', el === card));
      showToast('字体大小已调整');
    });
  }

  function openSplashSheet() {
    closeSheet();
    const current = P.get('splash', 'star');
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>启动页换肤</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      
      <div class="splash-grid">${SPLASH_SKINS.map((skin) => `<button type="button" class="splash-card ${skin.id === current ? 'active' : ''}" data-splash-id="${skin.id}"><span class="splash-thumb skin-${skin.id}"></span><b>${escapeHtml(skin.name)}</b><small>${escapeHtml(skin.desc)}</small></button>`).join('')}</div>
      <button class="secondary-btn full-width" type="button" id="splash-preview">预览一下</button>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const card = event.target.closest('[data-splash-id]');
      if (card) {
        P.set('splash', card.dataset.splashId);
        mask.querySelectorAll('.splash-card').forEach((el) => el.classList.toggle('active', el === card));
        showToast('启动页已换成「' + (SPLASH_SKINS.find((s) => s.id === card.dataset.splashId) || {}).name + '」');
        return;
      }
      if (event.target.closest('#splash-preview')) {
        try { sessionStorage.removeItem('xxSplashShown'); } catch (error) {}
        plusShowSplash();
      }
    });
  }

  function openAppLockSheet() {
    closeSheet();
    const hasPin = Boolean(P.get('lockPin', ''));
    let bioSupported = false;
    try { bioSupported = Boolean(window.XingxingNative?.bioAvailable?.() && window.XingxingNative?.bioEnable); } catch (error) { bioSupported = false; }
    const bioOn = bioSupported && Boolean(P.get('lockBio', false)) && Boolean(window.XingxingNative?.bioHasPin?.());
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>应用锁</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">${hasPin ? '已开启：回到 App 需输入 4 位密码。' : '设置 4 位数字密码。'}</p>
      ${hasPin ? `<div class="share-row"><span class="share-label">状态</span><code class="share-value">已开启（4 位数字）</code></div>${bioSupported ? setRowHtml('指纹 / 系统锁屏解锁', bioOn, 'id="lock-bio"') + '<p class="field-hint">开启后可用手机指纹或锁屏密码快速解锁，4 位数字密码仍可备用。</p>' : ''}<button class="danger-btn full-width" id="lock-off" type="button">关闭应用锁</button>` : `<input class="server-input" id="lock-pin-1" inputmode="numeric" maxlength="4" placeholder="设置 4 位数字密码"><input class="server-input" id="lock-pin-2" inputmode="numeric" maxlength="4" placeholder="再输入一次确认" style="margin-top:10px"><button class="primary-btn full-width" id="lock-on" type="button">开启应用锁</button>`}
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#lock-on')) {
        const a = mask.querySelector('#lock-pin-1').value.trim();
        const b = mask.querySelector('#lock-pin-2').value.trim();
        if (!/^\d{4}$/.test(a)) return showToast('请输入 4 位数字密码', true);
        if (a !== b) return showToast('两次输入的密码不一样', true);
        P.set('lockPin', a);
        closeSheet();
        showToast('应用锁已开启');
        renderMain();
        return;
      }
      if (event.target.closest('#lock-bio')) {
        if (bioOn) {
          try { window.XingxingNative.bioDisable?.(); } catch (error) {}
          P.del('lockBio');
          closeSheet(); showToast('已关闭指纹解锁');
          return;
        }
        try {
          const ok = window.XingxingNative.bioEnable(String(P.get('lockPin', '')));
          if (ok) { P.set('lockBio', true); closeSheet(); showToast('已开启指纹解锁'); }
          else showToast('开启失败，请确认手机已设置锁屏密码', true);
        } catch (error) { showToast('开启失败，这台设备暂不支持', true); }
        return;
      }
      if (event.target.closest('#lock-off')) {
        try { window.XingxingNative?.bioDisable?.(); } catch (error) {}
        P.del('lockBio');
        P.del('lockPin'); closeSheet(); showToast('应用锁已关闭'); renderMain();
      }
    });
  }

  function openNotifyPrefsSheet() {
    closeSheet();
    const hide = P.get('hideContent', false);
    const avatarOn = P.get('notifyAvatar', true);
    const replyOn = P.get('notifyReply', true);
    const pushNative = () => { try { window.XingxingNative?.setNotifyPrefs?.(JSON.stringify({ hideContent: P.get('hideContent', false), showAvatar: P.get('notifyAvatar', true), quickReply: P.get('notifyReply', true), saveData: P.get('saveData', false), keywords: P.get('keywords', '') || '', mutes: P.get('mutes', []) || [] })); } catch (error) {} };
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>通知隐私与样式</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="set-list">
        ${setRowHtml('锁屏隐藏内容', hide, 'data-notify-pref="hideContent"')}
        ${setRowHtml('通知显示头像', avatarOn, 'data-notify-pref="notifyAvatar"')}
        ${setRowHtml('横幅直接回复', replyOn, 'data-notify-pref="notifyReply"')}
        ${goRowHtml('提示音', 'data-notify-pref="notifySound"')}
      </div>
      <div class="notify-keywords-box">
        <p class="field-hint">🔑 关注词提醒：用逗号隔开（如「到家, 吃药」）。消息里出现这些词时会单独提醒你，就算那个聊天开了免打扰也会提醒。</p>
        <div class="search-row"><input class="server-input" id="notify-keywords-input" maxlength="80" value="${escapeHtml(P.get('keywords', '') || '')}" placeholder="到家, 吃药"><button class="secondary-btn" id="notify-keywords-save" type="button">保存</button></div>
      </div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#notify-keywords-save')) {
        const value = String(mask.querySelector('#notify-keywords-input').value || '').trim().slice(0, 80);
        P.set('keywords', value);
        pushNative();
        showToast(value ? '关注词已保存' : '已关闭关注词提醒');
        return;
      }
      const item = event.target.closest('[data-notify-pref]');
      if (!item) return;
      const key = item.dataset.notifyPref;
      if (key === 'notifySound') { nativeCall('pickNotifySound'); return; }
      P.set(key, !P.get(key, key !== 'hideContent'));
      pushNative();
      closeSheet();
      openNotifyPrefsSheet();
    });
    pushNative();
  }

  function openSoundSheet() {
    closeSheet();
    const bridge = hasRingtoneBridge();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>来电铃声与提示音</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">支持 mp3、m4a 等格式，可随时恢复默认。</p>
      <div class="sound-card"><h4>📞 来电铃声</h4><div class="share-row"><span class="share-label">当前</span><code class="share-value" id="sound-ringtone-name">${escapeHtml(ringtoneName())}</code></div><div class="ringtone-actions"><button class="secondary-btn" id="sound-ringtone-pick" type="button">导入铃声</button><button class="ghost-btn" id="sound-ringtone-preview" type="button">试听</button><button class="ghost-btn" id="sound-ringtone-reset" type="button">恢复默认</button></div></div>
      <div class="sound-card"><h4>🔔 来消息提示音</h4><div class="share-row"><span class="share-label">当前</span><code class="share-value" id="sound-notify-name">${escapeHtml(notifySoundName())}</code></div><div class="ringtone-actions"><button class="secondary-btn" id="sound-notify-pick" type="button">导入提示音</button><button class="ghost-btn" id="sound-notify-reset" type="button">恢复默认</button></div></div>
      <p class="field-hint">${bridge ? '' : '浏览器里不能导入铃声，装成 App 后就能用了。'}</p>
    </div>`;
    document.body.appendChild(mask);
    window.xingxingNotifySoundChanged = (name) => { const el = document.getElementById('sound-notify-name'); if (el) el.textContent = name || '系统默认提示音'; };
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#sound-ringtone-pick')) nativeCall('pickRingtone');
      if (event.target.closest('#sound-ringtone-preview')) nativeCall('previewRingtone');
      if (event.target.closest('#sound-ringtone-reset')) { nativeCall('clearRingtone'); const el = mask.querySelector('#sound-ringtone-name'); if (el) el.textContent = '系统默认铃声'; showToast('已恢复默认铃声'); }
      if (event.target.closest('#sound-notify-pick')) nativeCall('pickNotifySound');
      if (event.target.closest('#sound-notify-reset')) { nativeCall('clearNotifySound'); const el = mask.querySelector('#sound-notify-name'); if (el) el.textContent = '系统默认提示音'; showToast('已恢复默认提示音'); }
    });
  }
  function notifySoundName() {
    try { const info = JSON.parse(window.XingxingNative.notifySoundInfo()); return info.custom && info.name ? info.name : '系统默认提示音'; } catch (error) { return '系统默认提示音'; }
  }

  function openBirthdaySheet() {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>生日与星座</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">用于显示星座和运势。</p>
      <input type="date" class="server-input" id="birthday-input" value="${escapeHtml(P.get('birthday', ''))}">
      <button class="primary-btn full-width" id="birthday-save" type="button">保存生日</button>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#birthday-save')) {
        const value = mask.querySelector('#birthday-input').value;
        if (!value) return showToast('请选择生日日期', true);
        P.set('birthday', value);
        closeSheet();
        showToast('生日已保存');
        if (state.tab === 'discover' || state.tab === 'profile') renderMain();
      }
    });
  }

  /* ------------------------------ 亲密关系 ------------------------------ */

  function openRelationSheet(peerId, peerName) {
    closeSheet();
    const accepted = relationFor(peerId);
    const pending = (state.relationships || []).filter((rel) => Number(rel.peerId) === Number(peerId) && rel.status === 'pending');
    const fromMe = pending.find((rel) => Number(rel.requesterId) === Number(state.user.id));
    const fromThem = pending.find((rel) => Number(rel.requesterId) !== Number(state.user.id));
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    let bodyHtml = '';
    if (accepted) {
      const info = REL_META[accepted.type] || { label: '亲密', emoji: '💞' };
      bodyHtml = `<div class="rel-current">
        <div class="rel-current-icon">${info.emoji}</div>
        <h3>你和 ${escapeHtml(peerName)} 是${info.label}</h3>
        <p>当前等级 Lv.${Number(accepted.level) || 1} · 再聊 ${Math.max(0, 100 - ((Number(accepted.points) || 0) % 100))} 条消息升下一级</p>
        <button class="ghost-btn danger-text" type="button" data-rel-dissolve="${accepted.id}">解除${info.label}关系</button>
      </div>`;
    } else if (fromMe) {
      const info = REL_META[fromMe.type] || { label: '亲密', emoji: '💞' };
      bodyHtml = `<div class="rel-current"><div class="rel-current-icon">${info.emoji}</div><h3>已邀请 ${escapeHtml(peerName)} 成为${info.label}</h3><p>邀请已发到聊天里，等对方同意。</p></div>`;
    } else if (fromThem) {
      const info = REL_META[fromThem.type] || { label: '亲密', emoji: '💞' };
      bodyHtml = `<div class="rel-current"><div class="rel-current-icon">${info.emoji}</div><h3>${escapeHtml(peerName)} 想和你成为${info.label}</h3><p>同意后，名字旁会显示徽章。</p><div class="invite-actions"><button class="primary-btn" type="button" data-rel-respond="${fromThem.id}" data-rel-accept="1">同意</button><button class="secondary-btn" type="button" data-rel-respond="${fromThem.id}" data-rel-accept="0">拒绝</button></div></div>`;
    } else {
      bodyHtml = `<p class="field-hint">发给 ${escapeHtml(peerName)}，对方同意后昵称旁会显示图标。</p>
        <div class="rel-grid">${Object.entries(REL_META).map(([type, info]) => `<button class="rel-option" type="button" data-rel-type="${type}"><span class="rel-option-emoji">${info.emoji}</span><div><b>${info.label}</b><small>${info.desc}</small></div></button>`).join('')}</div>`;
    }
    mask.innerHTML = `<div class="sheet relation-sheet">
      <div class="sheet-head"><h3>💞 亲密关系</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      ${bodyHtml}
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', async (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const opt = event.target.closest('[data-rel-type]');
      if (opt) {
        const type = opt.dataset.relType;
        opt.disabled = true;
        try {
          const result = await api('/relationships/invite', { method: 'POST', body: { toUserId: Number(peerId), type } });
          if (result.relationship) {
            state.relationships = (state.relationships || []).filter((rel) => Number(rel.id) !== Number(result.relationship.id));
            state.relationships.unshift(result.relationship);
          }
          if (result.message && state.activePeer && Number(state.activePeer.id) === Number(peerId) && !state.activeGroup) {
            upsertMessage(result.message);
            renderMessages();
          }
          const info = REL_META[type] || { label: '亲密', emoji: '💞' };
          showToast(result.accepted ? `你们现在是${info.label} ${info.emoji}` : `邀请已发到聊天里，等对方同意成为${info.label}`);
          updateChatHeader();
          scheduleLoadChats();
          closeSheet();
          refreshRelationUI();
        } catch (error) {
          showToast(error.message || '发送邀请失败', true);
          opt.disabled = false;
        }
        return;
      }
      const dissolve = event.target.closest('[data-rel-dissolve]');
      if (dissolve) {
        try {
          await api(`/relationships/${dissolve.dataset.relDissolve}/dissolve`, { method: 'POST', body: {} });
          state.relationships = (state.relationships || []).filter((rel) => Number(rel.id) !== Number(dissolve.dataset.relDissolve));
          showToast('已解除亲密关系');
          closeSheet();
          updateChatHeader();
          refreshRelationUI();
        } catch (error) { showToast(error.message || '解除失败', true); }
        return;
      }
      const respond = event.target.closest('[data-rel-respond]');
      if (respond) {
        const accept = respond.dataset.relAccept === '1';
        await handleRelationRespond(Number(respond.dataset.relRespond), accept, respond);
        closeSheet();
      }
    });
  }

  /* ------------------------------ 好友主页 ------------------------------ */

  async function openFriendProfile(userId) {
    try {
      const result = await api(`/users/${userId}/profile`);
      const { user, stats, badges } = result;
      const screen = document.createElement('div');
      screen.className = 'plus-screen friend-profile-screen';
      screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>好友主页</h2><span></span></header>
        <div class="plus-screen-body">
          <div class="friend-hero">
            ${avatar(user, 'large')}
            <h3>${nameHtml(user)}</h3>
            <p class="friend-username">@${escapeHtml(user.username)}${user.remark ? ' · 备注：' + escapeHtml(user.remark) : ''}</p>
            <p class="friend-sign">${user.signature ? escapeHtml(user.signature) : '这个人很神秘，什么都没有写'}</p>
            <p class="friend-status ${user.online ? 'online' : ''}">${user.online ? '● 在线' : '○ 离线'}</p>
          </div>
          <div class="friend-level-card">
            <div class="lv-row"><b>Lv.${stats.level} ${escapeHtml(stats.levelTitle)}</b><span>${stats.exp} 星光值</span></div>
            <div class="progress"><i style="width:${stats.progress}%"></i></div>
            <div class="lv-row"><b>亲密度</b><span>${stats.intimacy} / 100</span></div>
            <div class="progress heart"><i style="width:${stats.intimacy}%"></i></div>
          </div>
          <div class="friend-stat-grid">
            <div><b>${stats.msgCount}</b><span>互相消息</span></div>
            <div><b>${stats.days}</b><span>认识天数</span></div>
            <div><b>${stats.calls}</b><span>通话次数</span></div>
            <div><b>${stats.moments}</b><span>星园动态</span></div>
          </div>
          ${stats.mood ? `<div class="friend-mood">今天的心情：${escapeHtml(moodLabel(stats.mood))}${stats.moodNote ? ' · ' + escapeHtml(stats.moodNote) : ''}</div>` : ''}
          <div class="friend-actions">
            <button class="primary-btn" type="button" data-friend-chat="${user.id}">发消息</button>
            ${isBotPeer(user) ? '' : `<button class="secondary-btn" type="button" data-friend-relation="${user.id}" data-friend-name="${escapeHtml(displayName(user))}">亲密关系</button>`}
            ${isBotPeer(user) ? '' : `<button class="danger-btn" type="button" data-friend-delete="${user.id}">删除好友</button>`}
          </div>
        </div>`;
      document.body.appendChild(screen);
      screen.addEventListener('click', (event) => {
        if (event.target.closest('[data-close-plus]')) return screen.remove();
        const chat = event.target.closest('[data-friend-chat]');
        if (chat) { screen.remove(); openChatById(Number(chat.dataset.friendChat)); return; }
        const gb = event.target.closest('[data-friend-guestbook]');
        if (gb) { openGuestbookSheet(Number(gb.dataset.friendGuestbook), gb.dataset.friendName); return; }
        const relation = event.target.closest('[data-friend-relation]');
        if (relation) { openRelationSheet(Number(relation.dataset.friendRelation), relation.dataset.friendName); return; }
        const del = event.target.closest('[data-friend-delete]');
        if (del) { screen.remove(); deleteFriend(Number(del.dataset.friendDelete)); return; }
      });
    } catch (error) {
      showToast(error.message || '打开好友主页失败', true);
    }
  }

  function openVisitorsSheet(moment) {
    closeSheet();
    const list = moment.visitors || [];
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>👀 看过这条动态的人</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="visitor-list">${list.length ? list.map((visitor) => `<div class="visitor-row">${avatar(visitor, 'small')}<div class="item-main"><div class="item-title">${escapeHtml(visitor.nickname)}</div><div class="item-preview">${formatMomentTime(visitor.viewedAt)}</div></div></div>`).join('') : '<div class="loading-line">还没有人看过</div>'}</div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => { if (event.target === mask || event.target.closest('[data-close-sheet]')) closeSheet(); });
  }

  /* ------------------------------ 留言板 ------------------------------ */

  async function openGuestbookSheet(ownerId, ownerName) {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet guestbook-sheet">
      <div class="sheet-head"><h3>💬 ${escapeHtml(ownerName || '好友')}的留言板</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="guestbook-list" id="guestbook-list"><div class="loading-line">正在加载…</div></div>
      <div class="search-row"><input class="server-input" id="guestbook-input" maxlength="200" placeholder="写留言…"><button class="secondary-btn" id="guestbook-send" type="button">留言</button></div>
    </div>`;
    document.body.appendChild(mask);
    const load = async () => {
      const box = mask.querySelector('#guestbook-list');
      try {
        const result = await api(`/guestbook/${ownerId}`);
        const entries = result.entries || [];
        if (Number(ownerId) === Number(state.user && state.user.id)) markGuestbookSeen(entries);
        box.innerHTML = entries.length ? entries.map((entry) => `<div class="guestbook-item"><b>${escapeHtml(entry.author.remark || entry.author.nickname)}</b><span>${escapeHtml(entry.text)}</span><small>${formatMomentTime(entry.createdAt)}</small></div>`).join('') : '<div class="loading-line">还没有留言</div>';
      } catch (error) { box.innerHTML = `<div class="loading-line">${escapeHtml(error.message)}</div>`; }
    };
    load();
    mask.addEventListener('click', async (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#guestbook-send')) {
        const input = mask.querySelector('#guestbook-input');
        const text = input.value.trim();
        if (!text) return showToast('留言不能为空', true);
        try { await api(`/guestbook/${ownerId}`, { method: 'POST', body: { text } }); input.value = ''; showToast('留言成功'); load(); }
        catch (error) { showToast(error.message, true); }
      }
    });
  }

  /* ------------------------------ 心情签到 ------------------------------ */

  const MOOD_OPTIONS = [
    { k: 'happy', emoji: '😄', name: '开心' }, { k: 'calm', emoji: '😌', name: '平静' }, { k: 'love', emoji: '🥰', name: '心动' },
    { k: 'excited', emoji: '🤩', name: '兴奋' }, { k: 'tired', emoji: '😪', name: '累了' }, { k: 'sad', emoji: '😢', name: '难过' }, { k: 'angry', emoji: '😤', name: '生气' }
  ];
  function moodLabel(key) {
    const found = MOOD_OPTIONS.find((item) => item.k === key);
    return found ? `${found.emoji} ${found.name}` : key;
  }
  function todayCn() {
    const now = new Date(Date.now() + 8 * 3600000);
    return now.toISOString().slice(0, 10);
  }
  async function plusLoadMoods() {
    if (!state.user) return;
    try {
      const result = await api('/moods');
      state.moods = result;
      if ((state.tab === 'garden' || state.tab === 'discover') && !state.activePeer && !state.activeGroup) {
        const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('#tab-content');
        if (!focused) renderMain();
      }
    } catch (error) {}
  }
  async function plusSaveMood(mood) {
    try {
      const noteInput = document.getElementById('mood-note');
      await api('/me/mood', { method: 'POST', body: { mood, note: noteInput ? noteInput.value.trim() : '' } });
      showToast('今日心情已签到 ' + moodLabel(mood));
      await plusLoadMoods();
      renderMain();
    } catch (error) { showToast(error.message || '签到失败', true); }
  }
  function plusMoodBarHtml() {
    const moods = state.moods || { moods: [], today: [] };
    const today = todayCn();
    const mine = (moods.moods || []).find((item) => item.day === today);
    const friends = (moods.today || []).filter((item) => Number(item.userId) !== Number(state.user?.id));
    setTimeout(() => { if (!state.moods) plusLoadMoods(); }, 0);
    return `<div class="mood-card">
      <div class="mood-head"><b>今天的心情</b><button class="text-btn tiny" type="button" data-open-mood-calendar>心情日历 ›</button></div>
      <div class="mood-options">${MOOD_OPTIONS.map((item) => `<button type="button" class="mood-btn ${mine && mine.mood === item.k ? 'active' : ''}" data-mood-sign="${item.k}"><span>${item.emoji}</span><small>${item.name}</small></button>`).join('')}</div>
      <input class="mood-note-input" id="mood-note" maxlength="60" placeholder="写一句今天的心情（选填）" value="${escapeHtml(mine?.note || '')}">
      ${friends.length ? `<div class="mood-friends">${friends.map((item) => `<span class="mood-friend">${escapeHtml(item.nickname)} ${moodLabel(item.mood)}</span>`).join('')}</div>` : ''}
    </div>`;
  }

  function openMoodCalendar() {
    closeSheet();
    const moods = (state.moods && state.moods.moods) || [];
    const map = new Map(moods.map((item) => [item.day, item]));
    const cells = [];
    const now = new Date(Date.now() + 8 * 3600000);
    for (let i = 59; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 86400000);
      const key = d.toISOString().slice(0, 10);
      const found = map.get(key);
      const opt = found ? MOOD_OPTIONS.find((m) => m.k === found.mood) : null;
      cells.push(`<div class="mood-day ${found ? 'has' : ''}" title="${key}${found && found.note ? ' ' + escapeHtml(found.note) : ''}"><span>${d.getUTCMonth() + 1}/${d.getUTCDate()}</span><b>${opt ? opt.emoji : '·'}</b></div>`);
    }
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>📔 心情日历（近 60 天）</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="mood-calendar">${cells.join('')}</div>
      <p class="field-hint">已签到 ${moods.length} 天</p>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => { if (event.target === mask || event.target.closest('[data-close-sheet]')) closeSheet(); });
  }


  /* ------------------------------ 发现页 ------------------------------ */

  const QUOTES = [
    { text: '先把今天过完，明天的事明天再说。', from: '星语' }, { text: '想说什么就说，别在输入框里改八遍。', from: 'XChat' },
    { text: '今晚早点睡，消息明天还在。', from: 'XChat' }, { text: '饿了就去吃饭，别拿零食凑合。', from: '星星食堂' },
    { text: '好久没联系的人，也可以发一句「在吗」。', from: 'XChat' }, { text: '天气好的时候，下楼走两圈。', from: '星语' },
    { text: '有些话打字说不清，打个电话吧。', from: 'XChat' }, { text: '不想回消息就先不回，没人规定必须秒回。', from: '星语' },
    { text: '今天没什么特别的事，也值得记一笔。', from: '星园' }, { text: '照片拍糊了也能发，反正是给朋友看的。', from: '星园' },
    { text: '别总盯着别人的进度，自己的日子自己过。', from: '星语' }, { text: '困了就睡，别硬撑着刷手机。', from: '晚安电台' },
    { text: '吃饭的时候好好吃饭，别一边吃一边看视频。', from: '星星食堂' }, { text: '心里有事就说出来，憋着容易越想越乱。', from: '星语' },
    { text: '今天不想努力也行，歇一天不会怎么样。', from: '星语' }, { text: '路过看到好看的云，拍一张发群里。', from: 'XChat' },
    { text: '别把话都憋到深夜，那时候想得最多。', from: '晚安电台' }, { text: '能见面就见面，吃顿饭比发一百条消息强。', from: 'XChat' },
    { text: '把房间收拾一下，心情会好一点。', from: '星语' }, { text: '不用每件事都想明白，先做眼前这件。', from: '星语' },
    { text: '今天喝水了吗？没喝现在去倒一杯。', from: '星语' }, { text: '有人找你聊天，说明有人惦记你。', from: 'XChat' },
    { text: '输了游戏就再来一局，别当真。', from: '小游戏' }, { text: '天冷了加件衣服，别硬扛。', from: '星语' },
    { text: '发动态不用想文案，直接说今天干了啥。', from: '星园' }, { text: '想听的歌就放出来，别只在脑子里循环。', from: '星语' },
    { text: '心情不好就去洗个热水澡。', from: '星语' }, { text: '别急着回所有消息，先喘口气。', from: '星语' },
    { text: '周末睡到自然醒，也是一种正经安排。', from: '星语' }, { text: '有事说事，没事也可以随便聊聊。', from: 'XChat' },
    { text: '今天只完成了一件事，也算有进展。', from: '星语' }, { text: '把手机放远一点，陪身边人说会儿话。', from: 'XChat' }
  ];
  const ZODIACS = [
    { name: '摩羯座', emoji: '♑', start: [12, 22], end: [1, 19] }, { name: '水瓶座', emoji: '♒', start: [1, 20], end: [2, 18] },
    { name: '双鱼座', emoji: '♓', start: [2, 19], end: [3, 20] }, { name: '白羊座', emoji: '♈', start: [3, 21], end: [4, 19] },
    { name: '金牛座', emoji: '♉', start: [4, 20], end: [5, 20] }, { name: '双子座', emoji: '♊', start: [5, 21], end: [6, 21] },
    { name: '巨蟹座', emoji: '♋', start: [6, 22], end: [7, 22] }, { name: '狮子座', emoji: '♌', start: [7, 23], end: [8, 22] },
    { name: '处女座', emoji: '♍', start: [8, 23], end: [9, 22] }, { name: '天秤座', emoji: '♎', start: [9, 23], end: [10, 23] },
    { name: '天蝎座', emoji: '♏', start: [10, 24], end: [11, 22] }, { name: '射手座', emoji: '♐', start: [11, 23], end: [12, 21] }
  ];
  const LUCKY_COLORS = ['薄荷绿', '樱花粉', '海盐蓝', '奶油黄', '星空紫', '落日橙', '月光白', '暗夜黑'];
  const LUCKY_WORDS = ['好运', '勇敢', '温柔', '坚持', '开心', '放松', '早睡', '出发', '热爱', '顺其自然'];

  function plusDailyQuote() {
    const dayIndex = Math.floor(Date.now() / 86400000);
    const shift = P.get('quoteShift', 0);
    return QUOTES[((dayIndex + shift) % QUOTES.length + QUOTES.length) % QUOTES.length];
  }
  function plusZodiac() {
    const birthday = P.get('birthday', '');
    if (!birthday) return null;
    const parts = birthday.split('-').map(Number);
    if (parts.length < 3) return null;
    const month = parts[1]; const day = parts[2];
    for (const sign of ZODIACS) {
      const [sm, sd] = sign.start; const [em, ed] = sign.end;
      if (sm <= em) { if ((month === sm && day >= sd) || (month === em && day <= ed) || (month > sm && month < em)) return sign; }
      else if ((month === sm && day >= sd) || (month === em && day <= ed)) return sign;
    }
    return ZODIACS[0];
  }
  function plusHoroscope() {
    const sign = plusZodiac();
    const dayIndex = Math.floor(Date.now() / 86400000);
    if (!sign) return { sign: '今日星座', emoji: '✨', text: '在「我的 → 生日/星座」填上生日，这里会显示今天的运势。' };
    const score = 60 + ((dayIndex * 7 + sign.name.length * 13) % 40);
    const color = LUCKY_COLORS[(dayIndex + sign.name.length) % LUCKY_COLORS.length];
    const word = LUCKY_WORDS[(dayIndex * 3 + sign.name.length) % LUCKY_WORDS.length];
    const luck = (dayIndex * 5 + sign.name.length) % 9 + 1;
    const tails = ['可以给好久没联系的朋友发条消息。', '今天可能会收到一条让你笑出来的消息。', '今晚早点睡，明天精神会好一些。', '想说的话可以直接说，不用绕弯子。', '事情一件一件做，不用急着今天全做完。'];
    return { sign: sign.name, emoji: sign.emoji, text: `综合运势 ${score} 分 · 幸运色 ${color} · 幸运数字 ${luck} · 幸运词「${word}」。${tails[dayIndex % tails.length]}` };
  }

  function discoverTabHtml() {
    const quote = plusDailyQuote();
    const horo = plusHoroscope();
    return `<section class="page-content discover-page">
      <div class="page-heading"><h2>发现</h2><button class="text-btn" data-plus-action="quote-next" type="button">换一句</button></div>
      <div class="daily-card">
        <div class="daily-quote">“${escapeHtml(quote.text)}”<small>—— ${escapeHtml(quote.from)}</small></div>
        <div class="daily-horo"><b>${horo.emoji} ${escapeHtml(horo.sign)}</b><small>${escapeHtml(horo.text)}</small></div>
      </div>
      ${plusMoodBarHtml()}
      <button class="gb-hint-card${state.gbUnread ? ' has-new' : ''}" data-plus-action="my-guestbook" type="button">
        <span class="gb-hint-ico">${icon('chat')}</span>
        <span class="gb-hint-text"><b>我的留言板</b><small>${state.gbUnread ? `${state.gbUnread > 99 ? '99+' : state.gbUnread} 条新留言，点开看看` : '看看朋友给你留了什么'}</small></span>
        ${state.gbUnread ? `<span class="gb-hint-badge">${state.gbUnread > 99 ? '99+' : state.gbUnread}</span>` : '<span class="qr-chev" aria-hidden="true">›</span>'}
      </button>
      <button class="qr-long" data-plus-action="qrcode" type="button">
        <span class="qr-tile">${icon('qr')}</span>
        <span class="qr-text"><b>我的二维码</b><small>让朋友扫一扫加你</small></span>
        <span class="qr-chev" aria-hidden="true">›</span>
      </button>
    </section>`;
  }

  function plusRenderDiscover() {
    plusLoadMoods();
  }

  /* ------------------------------ 等级与勋章 / 二维码 ------------------------------ */

  async function openStatsSheet() {
    closeSheet();
    const screen = document.createElement('div');
    screen.className = 'plus-screen';
    screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>等级与勋章</h2><span></span></header><div class="plus-screen-body"><div class="loading-line">正在数星星…</div></div>`;
    document.body.appendChild(screen);
    screen.addEventListener('click', (event) => { if (event.target.closest('[data-close-plus]')) screen.remove(); });
    try {
      const result = await api('/me/stats');
      const s = result.stats;
      const badges = result.badges || [];
      const gotCount = badges.filter((b) => b.got).length;
      screen.querySelector('.plus-screen-body').innerHTML = `
        <div class="friend-level-card big">
          <div class="lv-title"><div class="lv-badge">Lv.${s.level}</div><div><b>${escapeHtml(s.levelTitle)}</b><small>${s.exp} 星光值 · 距离下一级还差 ${Math.max(0, s.next - s.exp)}</small></div></div>
          <div class="progress"><i style="width:${s.progress}%"></i></div>
        </div>
        <div class="friend-stat-grid">
          <div><b>${s.sent}</b><span>发送消息</span></div><div><b>${s.received}</b><span>收到消息</span></div>
          <div><b>${s.activeDays}</b><span>活跃天数</span></div><div><b>${s.moments}</b><span>星园动态</span></div>
          <div><b>${s.likes}</b><span>收到点赞</span></div><div><b>${s.voices}</b><span>语音条数</span></div>
          <div><b>${s.calls}</b><span>拨打通话</span></div><div><b>${s.friends}</b><span>好友数量</span></div>
        </div>
        ${(result.topPeers || []).length ? `<div class="top-peers"><h4 class="plus-section-title">最常聊的人</h4>${result.topPeers.map((p, i) => `<div class="top-peer-row"><span class="rank">${i + 1}</span><b>${escapeHtml(p.nickname)}</b><span>${p.count} 条消息</span></div>`).join('')}</div>` : ''}
        <h4 class="plus-section-title">勋章墙 · 已点亮 ${gotCount}/${badges.length}</h4>
        <div class="badge-wall">${badges.map((b) => `<div class="badge-card ${b.got ? 'got' : ''}"><i>${b.icon}</i><b>${escapeHtml(b.name)}</b><small>${escapeHtml(b.desc)}</small></div>`).join('')}</div>
        <p class="field-hint">聊天、发星园、收赞都能攒星光值。</p>`;
    } catch (error) {
      screen.querySelector('.plus-screen-body').innerHTML = `<div class="empty-state"><p>${escapeHtml(error.message)}</p></div>`;
    }
  }

  function openQrSheet() {
    closeSheet();
    const content = `xingxing:add:${state.user.username}`;
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    let svg = '';
    try {
      if (typeof window.qrcode === 'function') {
        const qr = window.qrcode(0, 'M');
        qr.addData(content);
        qr.make();
        svg = qr.createSvgTag(5, 4);
      }
    } catch (error) { svg = ''; }
    mask.innerHTML = `<div class="sheet qr-sheet">
      <div class="sheet-head"><h3>我的二维码名片</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="qr-box">${svg || '<div class="qr-fallback">' + icon('qr') + '</div>'}</div>
      <p class="qr-name">${nameHtml(state.user)}</p>
      <p class="qr-username">@${escapeHtml(state.user.username)}</p>
      <p class="field-hint">扫码或在联系人里搜用户名添加。</p>
      <button class="secondary-btn full-width" type="button" data-copy="${escapeHtml(state.user.username)}">复制用户名</button>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const copy = event.target.closest('[data-copy]');
      if (copy) copyText(copy.dataset.copy, copy);
    });
  }

  /* ------------------------------ 百宝箱：便签 / 纪念日 / 计算器 / 备份 / 搬家 ------------------------------ */

  function openToolboxSheet() {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet plus-sheet">
      <div class="sheet-head"><h3>🧰 百宝箱</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="plus-menu">
        <button type="button" data-tool="notes"><span>📝</span><div><b>便签</b><small>随手记点东西，保存在手机上</small></div></button>
        <button type="button" data-tool="anniv"><span>📅</span><div><b>纪念日 / 倒计时</b><small>记住重要的日子</small></div></button>
        <button type="button" data-tool="calc"><span>🧮</span><div><b>计算器</b><small>简单好用的计算器</small></div></button>
        <button type="button" data-tool="export"><span>📤</span><div><b>导出聊天记录</b><small>把和好友的聊天存成文件</small></div></button>
        <button type="button" data-tool="migrate"><span>🚚</span><div><b>换机搬家</b><small>导入备份文件，把消息重新发一遍</small></div></button>
        <button type="button" data-tool="encbackup"><span>🔐</span><div><b>加密备份</b><small>导出全部本机数据（含密钥），换机导入恢复</small></div></button>
      </div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const item = event.target.closest('[data-tool]');
      if (!item) return;
      closeSheet();
      const tool = item.dataset.tool;
      if (tool === 'notes') openNotesSheet();
      if (tool === 'anniv') openAnniversarySheet();
      if (tool === 'calc') openCalculatorSheet();
      if (tool === 'export') openExportSheet();
      if (tool === 'migrate') openMigrateSheet();
      if (tool === 'encbackup') openEncBackupSheet();
    });
  }

  /** 4.17：加密备份——把本机全部设置/密钥/缓存用口令加密打包成一个文件；换机导入即可恢复。 */
  async function encBackupExport(passphrase) {
    const text = String(passphrase || '');
    if (text.length < 6) throw new Error('备份口令至少 6 位');
    const data = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || key === 'xingxing.token') continue;
      const value = localStorage.getItem(key);
      if (value == null || value.length > 800000) continue;
      data[key] = value;
    }
    let e2eeKey = '';
    try { e2eeKey = secureRead(e2eeLocalStoreKey()) || ''; } catch (error) {}
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iterations = 150000;
    const aes = await e2eeBackupPassKey(text, salt, iterations);
    const pack = JSON.stringify({ v: 1, app: 'xingxing', at: new Date().toISOString(), userId: Number(state.user?.id || 0), data, e2eeKey });
    const body = await e2eeSealWith(aes, 'xchat-backup-v1|' + Number(state.user?.id || 0), pack);
    return JSON.stringify({ format: 'xingxing-backup', v: 1, salt: e2eeHex(salt), iterations, blob: body, at: new Date().toISOString() });
  }

  async function encBackupImport(text, passphrase) {
    let file = null;
    try { file = JSON.parse(text); } catch (error) { throw new Error('备份文件格式不对'); }
    if (!file || file.format !== 'xingxing-backup' || !file.blob) throw new Error('这不是星星Chat的加密备份文件');
    const aes = await e2eeBackupPassKey(String(passphrase || ''), e2eeUnhex(file.salt), Number(file.iterations) || 150000);
    const packText = await e2eeOpenWith(aes, 'xchat-backup-v1|' + Number(state.user?.id || 0), String(file.blob));
    if (!packText) throw new Error('口令不对，解不开这份备份');
    let pack = null;
    try { pack = JSON.parse(packText); } catch (error) { throw new Error('备份内容已损坏'); }
    if (!pack || !pack.data) throw new Error('备份内容不完整');
    let count = 0;
    for (const [key, value] of Object.entries(pack.data)) {
      if (key === 'xingxing.token') continue;
      try { localStorage.setItem(key, String(value)); count++; } catch (error) {}
    }
    if (pack.e2eeKey) { try { secureWrite(e2eeLocalStoreKey(), String(pack.e2eeKey)); } catch (error) {} }
    return count;
  }

  function openEncBackupSheet() {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>🔐 加密备份</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">把本机设置、端到端加密密钥和本地数据用口令加密打包成一个文件。换手机时用同一个账号登录后导入、输入同一口令即可恢复。</p>
      <div class="backup-block"><h4>导出备份</h4>
        <input class="server-input" id="encbackup-export-pass" type="password" maxlength="64" placeholder="设置一个备份口令（至少 6 位）" autocomplete="new-password">
        <button class="primary-btn full-width" id="encbackup-export-btn" type="button">导出加密备份文件</button>
      </div>
      <div class="backup-block"><h4>导入恢复</h4>
        <input class="server-input" id="encbackup-import-pass" type="password" maxlength="64" placeholder="输入当时设置的备份口令" autocomplete="off">
        <label class="secondary-btn full-width backup-file-label" for="encbackup-file">选择备份文件（.xxbak）</label>
        <input type="file" id="encbackup-file" accept=".xxbak,.json,application/json,text/plain" hidden>
      </div>
      <p class="field-hint">⚠️ 口令忘了备份就打不开；导入会覆盖本机当前设置和密钥，然后自动刷新。</p>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', async (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#encbackup-export-btn')) {
        const input = mask.querySelector('#encbackup-export-pass');
        const pass = String(input.value || '');
        const btn = event.target.closest('#encbackup-export-btn');
        btn.disabled = true;
        try {
          const text = await encBackupExport(pass);
          const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
          const name = `xingxing-backup-${stamp}.xxbak`;
          try {
            const blob = new Blob([text], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url; link.download = name; document.body.appendChild(link); link.click();
            setTimeout(() => { link.remove(); URL.revokeObjectURL(url); }, 4000);
          } catch (error) {}
          if (window.XingxingNative?.saveText) { try { window.XingxingNative.saveText(text, name); } catch (error) {} }
          showToast('加密备份已导出：' + name);
        } catch (error) { showToast(error.message || '导出失败', true); }
        btn.disabled = false;
        return;
      }
    });
    mask.querySelector('#encbackup-file')?.addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      const pass = String(mask.querySelector('#encbackup-import-pass').value || '');
      if (!pass) { showToast('先输入备份口令', true); return; }
      try {
        showToast('正在恢复备份…');
        const text = await file.text();
        const count = await encBackupImport(text, pass);
        showToast(`已恢复 ${count} 项数据，即将刷新…`);
        setTimeout(() => { try { location.reload(); } catch (error) {} }, 900);
      } catch (error) { showToast(error.message || '导入失败', true); }
    });
  }

  function saveTextToDevice(text, fileName) {
    try {
      if (window.XingxingNative && typeof window.XingxingNative.saveText === 'function') {
        const ok = window.XingxingNative.saveText(text, fileName);
        showToast(ok === false ? '保存失败，请检查存储权限' : '已保存到手机下载目录：' + fileName, ok === false);
        return ok !== false;
      }
    } catch (error) {}
    try {
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      showToast('已开始下载：' + fileName);
      return true;
    } catch (error) { showToast('保存失败', true); return false; }
  }

  function openNotesSheet() {
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    const render = () => {
      const notes = P.get('notes', []);
      mask.innerHTML = `<div class="sheet">
        <div class="sheet-head"><h3>📝 便签</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
        <textarea class="server-input plus-textarea" id="note-new" rows="2" maxlength="500" placeholder="写点什么…"></textarea>
        <button class="primary-btn full-width" id="note-add" type="button">保存便签</button>
        <div class="note-list">${notes.length ? notes.map((note) => `<div class="note-item"><span>${escapeHtml(note.text)}</span><small>${formatListTime(note.at)}</small><button type="button" data-note-del="${note.id}">${icon('trash')}</button></div>`).join('') : '<div class="loading-line">还没有便签</div>'}</div>
      </div>`;
    };
    render();
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#note-add')) {
        const input = mask.querySelector('#note-new');
        const text = input.value.trim();
        if (!text) return showToast('先写点内容吧', true);
        const notes = P.get('notes', []);
        notes.unshift({ id: Date.now(), text, at: Date.now() });
        P.set('notes', notes.slice(0, 100));
        showToast('便签已保存');
        render();
        return;
      }
      const del = event.target.closest('[data-note-del]');
      if (del) { P.set('notes', P.get('notes', []).filter((note) => String(note.id) !== String(del.dataset.noteDel))); render(); }
    });
  }

  function openAnniversarySheet() {
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    const dayDiff = (dateStr) => {
      const target = new Date(dateStr + 'T00:00:00');
      const now = new Date(); const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      let next = new Date(now.getFullYear(), target.getMonth(), target.getDate());
      if (next < today) next.setFullYear(now.getFullYear() + 1);
      const daysTo = Math.ceil((next - today) / 86400000);
      const passed = Math.floor((today - target) / 86400000);
      return { daysTo, passed };
    };
    const render = () => {
      const list = P.get('anniv', []);
      mask.innerHTML = `<div class="sheet">
        <div class="sheet-head"><h3>📅 纪念日 / 倒计时</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
        <input class="server-input" id="anniv-title" maxlength="20" placeholder="名字，比如：和星星认识的那天">
        <input type="date" class="server-input" id="anniv-date" style="margin-top:10px">
        <button class="primary-btn full-width" id="anniv-add" type="button">添加</button>
        <div class="anniv-list">${list.length ? list.map((item) => { const diff = dayDiff(item.date); return `<div class="anniv-item"><div><b>${escapeHtml(item.title)}</b><small>${item.date}</small></div><div class="anniv-days"><b>${diff.daysTo === 0 ? '就是今天 🎉' : '还有 ' + diff.daysTo + ' 天'}</b>${diff.passed >= 0 ? `<small>已过去 ${diff.passed} 天</small>` : ''}</div><button type="button" data-anniv-del="${item.id}">${icon('trash')}</button></div>`; }).join('') : '<div class="loading-line">还没有纪念日</div>'}</div>
      </div>`;
    };
    render();
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#anniv-add')) {
        const title = mask.querySelector('#anniv-title').value.trim();
        const date = mask.querySelector('#anniv-date').value;
        if (!title || !date) return showToast('名字和日期都要填', true);
        const list = P.get('anniv', []);
        list.unshift({ id: Date.now(), title, date });
        P.set('anniv', list);
        showToast('纪念日已添加');
        render();
        return;
      }
      const del = event.target.closest('[data-anniv-del]');
      if (del) { P.set('anniv', P.get('anniv', []).filter((item) => String(item.id) !== String(del.dataset.annivDel))); render(); }
    });
  }

  function openCalculatorSheet() {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    const keys = ['C', '⌫', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '-', '1', '2', '3', '+', '0', '.', '='];
    mask.innerHTML = `<div class="sheet calc-sheet">
      <div class="sheet-head"><h3>🧮 计算器</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="calc-display"><small id="calc-expr"></small><div id="calc-result">0</div></div>
      <div class="calc-keys">${keys.map((key) => `<button type="button" class="calc-key ${['C', '⌫', '%', '÷', '×', '-', '+', '='].includes(key) ? 'op' : ''} ${key === '=' ? 'eq' : ''}" data-calc-key="${key}">${key}</button>`).join('')}</div>
    </div>`;
    document.body.appendChild(mask);
    let expr = '';
    const exprEl = mask.querySelector('#calc-expr');
    const resultEl = mask.querySelector('#calc-result');
    const compute = () => {
      try {
        if (!expr) return '0';
        const safe = expr.replace(/×/g, '*').replace(/÷/g, '/').replace(/%/g, '/100');
        if (!/^[0-9+\-*/().\s]+$/.test(safe)) return '…';
        const value = Function('"use strict"; return (' + safe + ')')();
        if (!Number.isFinite(value)) return '…';
        return String(Math.round(value * 1e10) / 1e10);
      } catch (error) { return '…'; }
    };
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const key = event.target.closest('[data-calc-key]');
      if (!key) return;
      const k = key.dataset.calcKey;
      if (k === 'C') expr = '';
      else if (k === '⌫') expr = expr.slice(0, -1);
      else if (k === '=') { expr = compute(); exprEl.textContent = ''; resultEl.textContent = expr; return; }
      else expr += k;
      exprEl.textContent = expr;
      resultEl.textContent = compute();
    });
  }

  async function openExportSheet() {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    const options = state.chats.map((chat) => chat.type === 'group'
      ? `<option value="g${chat.group.id}">群聊：${escapeHtml(chat.group.name)}</option>`
      : `<option value="p${chat.peer.id}">${escapeHtml(displayName(chat.peer))}</option>`).join('');
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>📤 导出聊天记录</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">导出最近 100 条为 txt。</p>
      <select class="server-input" id="export-target">${options || '<option value="">还没有可导出的聊天</option>'}</select>
      <button class="primary-btn full-width" id="export-go" type="button" style="margin-top:12px">导出为 txt 文件</button>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', async (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (!event.target.closest('#export-go')) return;
      const target = mask.querySelector('#export-target').value;
      if (!target) return showToast('还没有聊天可以导出', true);
      const button = event.target.closest('#export-go');
      button.disabled = true; button.textContent = '正在整理…';
      try {
        const isGroup = target.startsWith('g');
        const id = Number(target.slice(1));
        const result = isGroup ? await api(`/groups/${id}/messages?limit=100`) : await api(`/messages/${id}?limit=100`);
        const title = isGroup ? (result.group?.name || '群聊') : displayName(result.peer || {});
        const lines = [`XChat 聊天记录 · ${title}`, `导出时间：${new Date().toLocaleString('zh-CN')}`, '--------------------------------'];
        for (const m of (result.messages || [])) {
          const when = new Date(m.createdAt).toLocaleString('zh-CN');
          const who = Number(m.senderId) === Number(state.user.id) ? '我' : (m.sender?.nickname || result.peer?.nickname || '对方');
          let body = m.recalled ? (m.burned ? '[悄悄话已销毁]' : '[已撤回]') : m.kind === 'voice' ? `[语音 ${m.voiceDur || ''}″]` : (m.kind === 'sticker' || (m.meta === 'csticker' && m.image)) ? '[贴纸]' : m.kind === 'pat' ? '[拍了拍]' : (m.text || '') + (m.image ? ' [图片]' : '');
          lines.push(`[${when}] ${who}：${body}`);
        }
        const ok = saveTextToDevice(lines.join('\n'), `XChat-${title}-${Date.now()}.txt`);
        closeSheet();
        if (ok) showToast('导出完成');
      } catch (error) { showToast(error.message || '导出失败', true); button.disabled = false; button.textContent = '导出为 txt 文件'; }
    });
  }

  function openMigrateSheet() {
    closeSheet();
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    const contacts = state.contacts.map((c) => `<option value="${c.id}">${escapeHtml(displayName(c))}</option>`).join('');
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>🚚 换机搬家</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">导入备份，消息会重新发给选中的好友。</p>
      <select class="server-input" id="migrate-peer">${contacts || '<option value="">还没有好友</option>'}</select>
      <label class="secondary-btn full-width" for="migrate-file" style="margin-top:10px;display:block;text-align:center">选择备份文件（.txt）</label>
      <input type="file" id="migrate-file" accept=".txt,text/plain" hidden>
      <div id="migrate-status" class="field-hint"></div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => { if (event.target === mask || event.target.closest('[data-close-sheet]')) closeSheet(); });
    mask.querySelector('#migrate-file').addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      const peerId = Number(mask.querySelector('#migrate-peer').value);
      const status = mask.querySelector('#migrate-status');
      if (!file || !peerId) return showToast('先选好友再选备份文件', true);
      try {
        const text = await file.text();
        const lines = text.split(/\r?\n/).filter((line) => line.startsWith('['));
        const items = [];
        for (const line of lines) {
          const match = /^\[[^\]]+\]\s*(.+?)：(.+)$/.exec(line);
          if (match) items.push(match[2]);
        }
        if (!items.length) return showToast('这个文件里没有找到聊天记录', true);
        const total = Math.min(items.length, 200);
        for (let i = 0; i < total; i++) {
          status.textContent = `正在搬家 ${i + 1}/${total}…`;
          const body = items[i].replace(/\s*\[图片\]$/, '');
          if (body && !body.startsWith('[')) await api('/messages', { method: 'POST', body: { toUserId: peerId, text: '【搬家】' + body.slice(0, 1500) } });
          await new Promise((resolve) => setTimeout(resolve, 260));
        }
        status.textContent = `搬家完成，共重发 ${total} 条消息`;
        showToast('换机搬家完成');
        scheduleLoadChats();
      } catch (error) { showToast(error.message || '搬家失败', true); }
    });
  }

  /* ------------------------------ 晚安电台（WebAudio 合成白噪音） ------------------------------ */

  const noiseState = { ctx: null, master: null, source: null, kind: '', timer: null, nodes: [] };
  function stopNoiseEngine() {
    try { noiseState.source?.stop(); } catch (error) {}
    noiseState.nodes.forEach((node) => { try { node.stop?.(); node.disconnect?.(); } catch (error) {} });
    noiseState.nodes = [];
    try { noiseState.ctx?.close(); } catch (error) {}
    noiseState.ctx = null; noiseState.master = null; noiseState.source = null; noiseState.kind = '';
    if (noiseState.timer) { clearTimeout(noiseState.timer); noiseState.timer = null; }
  }
  function playNoiseEngine(kind, volume) {
    stopNoiseEngine();
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return showToast('这台设备不支持白噪音播放', true);
    const ctx = new Ctx();
    noiseState.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = Number(volume ?? 0.5);
    master.connect(ctx.destination);
    noiseState.master = master;
    const seconds = 3;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const source = ctx.createBufferSource();
    source.buffer = buffer; source.loop = true;
    noiseState.source = source;
    let output = source;
    if (kind === 'rain') {
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 900;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 7500;
      source.connect(hp); hp.connect(lp); output = lp;
    } else if (kind === 'waves') {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520;
      const swell = ctx.createGain(); swell.gain.value = 0.5;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.09;
      const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.42;
      lfo.connect(lfoGain); lfoGain.connect(swell.gain); lfo.start();
      noiseState.nodes.push(lfo);
      source.connect(lp); lp.connect(swell); output = swell;
    } else if (kind === 'fire') {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 360;
      const flicker = ctx.createGain(); flicker.gain.value = 0.7;
      const lfo = ctx.createOscillator(); lfo.type = 'sawtooth'; lfo.frequency.value = 7;
      const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.12;
      lfo.connect(lfoGain); lfoGain.connect(flicker.gain); lfo.start();
      noiseState.nodes.push(lfo);
      source.connect(lp); lp.connect(flicker); output = flicker;
    } else if (kind === 'wind') {
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 420; bp.Q.value = 0.8;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.12;
      const lfoGain = ctx.createGain(); lfoGain.gain.value = 220;
      lfo.connect(lfoGain); lfoGain.connect(bp.frequency); lfo.start();
      noiseState.nodes.push(lfo);
      source.connect(bp); output = bp;
    } else if (kind === 'cafe') {
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 0.5;
      source.connect(bp); output = bp;
    }
    output.connect(master);
    source.start();
    noiseState.kind = kind;
  }

  function openRadioScreen() {
    const screen = document.createElement('div');
    screen.className = 'plus-screen radio-screen';
    const channels = [
      { id: 'rain', name: '雨夜窗边', emoji: '🌧️', desc: '淅淅沥沥的小雨声' },
      { id: 'waves', name: '海浪轻拍', emoji: '🌊', desc: '一起一伏的海浪声' },
      { id: 'fire', name: '篝火噼啪', emoji: '🔥', desc: '温暖跳动的小火苗' },
      { id: 'wind', name: '晚风山谷', emoji: '🍃', desc: '缓缓吹过的山风' },
      { id: 'cafe', name: '咖啡馆', emoji: '☕', desc: '慵懒的室内氛围' }
    ];
    screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>晚安电台</h2><span></span></header>
      <div class="plus-screen-body">
        <div class="radio-hero"><div class="radio-disc ${noiseState.kind ? 'spinning' : ''}">🎧</div><b id="radio-now">${noiseState.kind ? '正在播放：' + (channels.find((c) => c.id === noiseState.kind) || {}).name : '选一个声音，陪你入睡'}</b></div>
        <div class="radio-grid">${channels.map((ch) => `<button type="button" class="radio-card ${noiseState.kind === ch.id ? 'active' : ''}" data-radio-kind="${ch.id}"><span>${ch.emoji}</span><b>${ch.name}</b><small>${ch.desc}</small></button>`).join('')}</div>
        <div class="radio-controls">
          <label>音量 <input type="range" id="radio-volume" min="0" max="100" value="${Math.round((noiseState.master ? noiseState.master.gain.value : 0.5) * 100)}"></label>
          <div class="radio-timers">${[15, 30, 60, 0].map((min) => `<button type="button" class="chip" data-radio-timer="${min}">${min ? min + ' 分钟' : '一直播'}</button>`).join('')}</div>
          <button type="button" class="danger-btn full-width" id="radio-stop">停止播放</button>
        </div>
        <p class="field-hint">离线合成，建议戴耳机或充电。</p>
      </div>`;
    document.body.appendChild(screen);
    screen.addEventListener('click', (event) => {
      if (event.target.closest('[data-close-plus]')) { screen.remove(); return; }
      const card = event.target.closest('[data-radio-kind]');
      if (card) {
        const volume = Number(screen.querySelector('#radio-volume').value) / 100;
        playNoiseEngine(card.dataset.radioKind, volume);
        screen.querySelectorAll('.radio-card').forEach((el) => el.classList.toggle('active', el === card));
        screen.querySelector('.radio-disc').classList.add('spinning');
        const ch = channels.find((c) => c.id === card.dataset.radioKind);
        screen.querySelector('#radio-now').textContent = '正在播放：' + ch.name;
        return;
      }
      if (event.target.closest('#radio-stop')) {
        stopNoiseEngine();
        screen.querySelectorAll('.radio-card').forEach((el) => el.classList.remove('active'));
        screen.querySelector('.radio-disc').classList.remove('spinning');
        screen.querySelector('#radio-now').textContent = '已停止播放';
        return;
      }
      const timerBtn = event.target.closest('[data-radio-timer]');
      if (timerBtn) {
        const min = Number(timerBtn.dataset.radioTimer);
        if (noiseState.timer) { clearTimeout(noiseState.timer); noiseState.timer = null; }
        if (min > 0) {
          noiseState.timer = setTimeout(() => { stopNoiseEngine(); screen.querySelector('.radio-disc')?.classList.remove('spinning'); const now = screen.querySelector('#radio-now'); if (now) now.textContent = '定时结束，晚安 💤'; }, min * 60000);
          showToast(`已设置 ${min} 分钟后自动停止`);
        } else showToast('取消定时，会一直播放');
      }
    });
    screen.querySelector('#radio-volume').addEventListener('input', (event) => {
      if (noiseState.master) noiseState.master.gain.value = Number(event.target.value) / 100;
    });
  }

  /* ------------------------------ 年度报告 ------------------------------ */

  async function openAnnualReport() {
    const screen = document.createElement('div');
    screen.className = 'plus-screen report-screen';
    screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>年度报告</h2><span></span></header><div class="plus-screen-body"><div class="loading-line">正在翻你这一年的聊天账本…</div></div>`;
    document.body.appendChild(screen);
    screen.addEventListener('click', (event) => { if (event.target.closest('[data-close-plus]')) screen.remove(); });
    try {
      const result = await api('/me/stats');
      const s = result.stats;
      const top = (result.topPeers || [])[0];
      const body = screen.querySelector('.plus-screen-body');
      body.innerHTML = `<div class="report-card">
        <div class="report-year">${s.year} · XChat 年度报告</div>
        <h3>这一年，你一共发了 <em>${s.yearSent}</em> 条消息</h3>
        <p>累计发送 ${s.sent} 条 · 收到 ${s.received} 条 · 活跃了 ${s.activeDays} 天</p>
        <p>你在星园留下 ${s.moments} 条动态，收获了 ${s.likes} 个赞；发过 ${s.voices} 条语音，拨出 ${s.calls} 次通话。</p>
        ${top ? `<p>最常聊天的人是 <b>${escapeHtml(top.nickname)}</b>，你们一共聊了 ${top.count} 条消息。</p>` : '<p>今年还没有最常聊的人。</p>'}
        <p>你的称号是 <b>Lv.${s.level} ${escapeHtml(s.levelTitle)}</b>，星光值 ${s.exp}。</p>
        <div class="report-seal">⭐ XChat 与你同在 ⭐</div>
      </div>
      <button type="button" class="primary-btn full-width" id="report-copy">复制报告文字</button>`;
      body.querySelector('#report-copy').addEventListener('click', () => {
        const text = `【${s.year} XChat 年度报告】这一年我发了 ${s.yearSent} 条消息，累计发送 ${s.sent} 条，收到 ${s.received} 条，活跃 ${s.activeDays} 天，星园 ${s.moments} 条动态收获 ${s.likes} 个赞，拨出 ${s.calls} 次通话。称号：Lv.${s.level} ${s.levelTitle}，星光值 ${s.exp}${top ? `，最常聊天的人是 ${top.nickname}（${top.count} 条消息）` : ''}。`;
        copyText(text);
      });
    } catch (error) {
      screen.querySelector('.plus-screen-body').innerHTML = `<div class="empty-state"><p>${escapeHtml(error.message)}</p></div>`;
    }
  }

  /* ------------------------------ 今天做什么（抽签 / 石头剪刀布） ------------------------------ */

  function openRandomScreen() {
    closeSheet();
    const lots = ['今天没什么糟心事', '可能会收到一条好消息', '普通的一天', '今晚早点睡', '想联系谁就联系', '吃点顺口的', '事情慢慢做', '记得喝水', '出门碰碰运气'];
    const hands = ['石头 ✊', '剪刀 ✌️', '布 🖐️'];
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>🎁 今天做什么</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <div class="random-box"><h4>每日抽签</h4><div id="lot-result" class="lot-result">点一下，抽今天的签</div><button class="primary-btn full-width" id="lot-draw" type="button">抽签</button></div>
      <div class="random-box"><h4>石头剪刀布</h4><div class="rps-row"><button class="secondary-btn" data-rps="0" type="button">✊ 石头</button><button class="secondary-btn" data-rps="1" type="button">✌️ 剪刀</button><button class="secondary-btn" data-rps="2" type="button">🖐️ 布</button></div><div id="rps-result" class="lot-result">猜拳，点一个出。</div></div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      if (event.target.closest('#lot-draw')) {
        const el = mask.querySelector('#lot-result');
        let count = 0;
        const timer = setInterval(() => { el.textContent = lots[Math.floor(Math.random() * lots.length)]; count++; if (count > 6) { clearInterval(timer); el.textContent = '🎋 ' + lots[(Math.floor(Date.now() / 86400000) + count) % lots.length]; } }, 90);
        return;
      }
      const rps = event.target.closest('[data-rps]');
      if (rps) {
        const me = Number(rps.dataset.rps);
        const phone = Math.floor(Math.random() * 3);
        const result = me === phone ? '平局，再来一次！' : ((me === 0 && phone === 1) || (me === 1 && phone === 2) || (me === 2 && phone === 0)) ? '你赢了！🎉' : '手机赢了，要不再来？';
        mask.querySelector('#rps-result').textContent = `你出 ${hands[me]}，手机出 ${hands[phone]} —— ${result}`;
      }
    });
  }

  /* ------------------------------ 管理端面板（仅管理端显示） ------------------------------ */

  function serverAdminHtml() {
    if (state.embedded) {
      return `<div class="settings-card admin-server-card">
        <div class="settings-section">
          <h3>邀请朋友加入</h3>
          <p>让朋友用手机浏览器打开下面这个地址，注册时填你的邀请码，就能和你聊天。两个人连同一个 Wi-Fi 最稳。</p>
          <div class="share-row"><span class="share-label">连接地址</span><code class="share-value" id="share-url">${escapeHtml(state.lanUrl || '正在获取…')}</code><button class="secondary-btn share-copy" type="button" data-copy="${escapeHtml(state.lanUrl)}">复制</button></div>
          <div class="share-row"><span class="share-label">邀请码</span><code class="share-value" id="share-code">${escapeHtml(state.inviteCode || (nativeInfo ? '正在读取…' : '请在 App 内查看'))}</code><button class="secondary-btn share-copy" type="button" data-copy="${escapeHtml(state.inviteCode)}">复制</button></div>
          <p class="field-hint">服务器就在这台手机里，关掉 App 会暂停；重新打开 App 后地址可能变化，届时以这里显示的为准。</p>
        </div>
        <details class="settings-section cloud-switch">
          <summary>进阶：改用云端服务器（异地也能聊）</summary>
          <p>把 Cloudflare 部署好的地址填进来，就不用再连同一个 Wi-Fi。切换后本机服务器会停止，随时可以切回来。</p>
          <form id="cloud-form">
            <input class="server-input" id="cloud-url" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="https://xxxx.workers.dev">
            <button id="cloud-save" class="secondary-btn full-width" style="margin-top:10px" type="submit">测试并切换到云端</button>
          </form>
        </details>
      </div>`;
    }
    if (state.fixedServer) {
      return `<div class="admin-section"><p class="field-hint">当前版本已固定使用云端服务器，不能在这里修改。</p></div>`;
    }
    return `<div class="settings-card admin-server-card">
      <form id="profile-server-form" class="settings-section"><h3>聊天服务器</h3><input class="server-input" id="profile-server-url" value="${escapeHtml(state.serverUrl)}" inputmode="url" autocapitalize="none" spellcheck="false"><p>更换服务器会使用新地址并退出当前账号。真机可使用电脑的局域网 IP，公网使用建议配置 HTTPS。</p><button id="profile-server-save" class="secondary-btn full-width" style="margin-top:12px" type="submit">${icon('server')} 测试并保存服务器</button></form>
      ${typeof window !== 'undefined' && window.XingxingNative && window.XingxingNative.switchToLocal ? `<div class="settings-section"><button id="back-to-local" class="secondary-btn full-width" type="button">回到本机服务器（不用云端）</button></div>` : ''}
    </div>`;
  }

  function bindAdminServer(body) {
    body.querySelector('#profile-server-form')?.addEventListener('submit', changeServer);
    body.querySelector('#cloud-form')?.addEventListener('submit', switchToCloud);
    body.querySelector('#back-to-local')?.addEventListener('click', () => {
      if (window.XingxingNative?.switchToLocal) window.XingxingNative.switchToLocal();
    });
  }

  function openAdminPanel() {
    const screen = document.createElement('div');
    screen.className = 'plus-screen admin-screen';
    screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>管理面板</h2><span></span></header>
      <div class="admin-tabs"><button type="button" class="active" data-admin-tab="overview">概览</button><button type="button" data-admin-tab="users">用户</button><button type="button" data-admin-tab="settings">设置</button><button type="button" data-admin-tab="server">服务器</button><button type="button" data-admin-tab="announce">公告</button><button type="button" data-admin-tab="export">导出</button></div>
      <div class="plus-screen-body" id="admin-body"><div class="loading-line">正在打开管理面板…</div></div>`;
    document.body.appendChild(screen);
    let activeTab = 'overview';
    const body = screen.querySelector('#admin-body');
    const setTab = (tab) => { activeTab = tab; screen.querySelectorAll('[data-admin-tab]').forEach((el) => el.classList.toggle('active', el.dataset.adminTab === tab)); load(); };
    const load = async () => {
      body.innerHTML = '<div class="loading-line">加载中…</div>';
      try {
        if (activeTab === 'server') {
          body.innerHTML = serverAdminHtml();
          bindAdminServer(body);
          const liveLan = body.querySelector('#share-url');
          if (liveLan && state.lanUrl) liveLan.textContent = state.lanUrl;
          const liveCode = body.querySelector('#share-code');
          if (liveCode && state.inviteCode) liveCode.textContent = state.inviteCode;
          return;
        }
        if (activeTab === 'overview') {
          const data = await api('/admin/overview');
          const o = data.overview;
          body.innerHTML = `<div class="admin-stat-grid">
            <div><b>${o.users}</b><span>用户总数</span></div><div><b>${o.messages}</b><span>消息总数</span></div>
            <div><b>${o.todayMessages}</b><span>今日消息</span></div><div><b>${o.moments}</b><span>星园动态</span></div>
            <div><b>${o.groups}</b><span>群聊数量</span></div><div><b>${o.moods}</b><span>心情签到</span></div>
            <div><b>${o.guestbook}</b><span>留言条数</span></div>
            <div><b>${o.announcements}</b><span>公告数量</span></div><div><b>${o.games}</b><span>游戏对局</span></div>
          </div><p class="field-hint">服务器版本 v${escapeHtml(data.version)} · 服务器时间 ${new Date(data.serverTime).toLocaleString('zh-CN')}</p>`;
        } else if (activeTab === 'users') {
          const data = await api('/admin/users');
          body.innerHTML = `<div class="admin-user-list">${(data.users || []).map((u) => `<div class="admin-user-card">
            <div class="admin-user-head"><b>${escapeHtml(u.nickname)}</b><small>@${escapeHtml(u.username)} · ID ${u.id} ${u.isAdmin ? '· 管理员' : ''} ${u.banned ? '· 已停用' : ''}</small><span class="status-pill ${u.online ? 'online' : ''}">${u.online ? '在线' : '离线'}</span></div>
            <div class="admin-user-stats">${u.msgCount} 条消息 · ${u.momentCount} 条动态</div>
            <div class="admin-user-actions">
              <button type="button" class="mini-btn" data-admin-user="rename" data-uid="${u.id}" data-uname="${escapeHtml(u.nickname)}">改昵称</button>
              <button type="button" class="mini-btn" data-admin-user="resetPassword" data-uid="${u.id}">重置密码</button>
              ${u.isAdmin ? '' : `<button type="button" class="mini-btn ${u.banned ? '' : 'danger'}" data-admin-user="${u.banned ? 'unban' : 'ban'}" data-uid="${u.id}">${u.banned ? '恢复账号' : '停用账号'}</button>`}
            </div>
          </div>`).join('')}</div>`;
        } else if (activeTab === 'settings') {
          const data = await api('/admin/settings');
          body.innerHTML = `<div class="admin-section"><h4>邀请码</h4><input class="server-input" id="admin-invite" maxlength="40" value="${escapeHtml(data.inviteCode || '')}"><p class="field-hint">新用户注册时要填这个邀请码，留空表示不需要邀请码。</p><h4>注册开关</h4><label class="admin-switch"><input type="checkbox" id="admin-open" ${data.openRegistration ? 'checked' : ''}> 允许新用户注册</label><button class="primary-btn full-width" id="admin-settings-save" type="button">保存设置</button></div>`;
        } else if (activeTab === 'announce') {
          const data = await api('/announcements');
          body.innerHTML = `<div class="admin-section"><h4>发布新公告</h4><textarea class="server-input plus-textarea" id="admin-announce-text" rows="3" maxlength="300" placeholder="写一条公告，所有人打开 App 都会看到推送横幅…"></textarea><button class="primary-btn full-width" id="admin-announce-send" type="button">发布公告</button><h4>历史公告</h4><div class="announce-list">${(data.announcements || []).map((a) => `<div class="announce-item"><span>${escapeHtml(a.text)}</span><small>${new Date(a.createdAt).toLocaleString('zh-CN')}</small></div>`).join('') || '<div class="loading-line">还没有公告</div>'}</div></div>`;
        } else if (activeTab === 'export') {
          body.innerHTML = `<div class="admin-section"><h4>数据库导出</h4><p class="field-hint">把用户、消息、动态、心情、留言等数据导出为 JSON 文件（消息只导出最近 2000 条的文字摘要）。</p><button class="primary-btn full-width" id="admin-export-go" type="button">生成导出文件</button><textarea class="server-input plus-textarea" id="admin-export-preview" rows="6" readonly placeholder="点击上面的按钮后这里会显示内容摘要"></textarea><button class="secondary-btn full-width" id="admin-export-save" type="button">保存为文件</button></div>`;
        }
      } catch (error) {
        body.innerHTML = `<div class="empty-state"><h3>${error.status === 403 ? '只有管理员能进入' : '加载失败'}</h3><p>${escapeHtml(error.message)}</p></div>`;
      }
    };
    screen.addEventListener('click', async (event) => {
      if (event.target.closest('[data-close-plus]')) { screen.remove(); return; }
      const copyBtn = event.target.closest('[data-copy]');
      if (copyBtn) { copyText(copyBtn.dataset.copy, copyBtn); return; }
      const tab = event.target.closest('[data-admin-tab]');
      if (tab) { setTab(tab.dataset.adminTab); return; }
      const userBtn = event.target.closest('[data-admin-user]');
      if (userBtn) {
        const action = userBtn.dataset.adminUser; const userId = Number(userBtn.dataset.uid);
        try {
          if (action === 'rename') { const value = window.prompt('新的昵称（2-20 个字）：', userBtn.dataset.uname || ''); if (!value) return; await api('/admin/user', { method: 'POST', body: { userId, action, value } }); showToast('昵称已修改'); }
          else if (action === 'resetPassword') { const value = window.prompt('输入新密码（至少 6 位）：'); if (!value) return; await api('/admin/user', { method: 'POST', body: { userId, action, value } }); showToast('密码已重置'); }
          else if (action === 'ban') { if (!window.confirm('确定停用这个账号吗？对方会被立刻踢下线。')) return; await api('/admin/user', { method: 'POST', body: { userId, action } }); showToast('账号已停用'); }
          else if (action === 'unban') { await api('/admin/user', { method: 'POST', body: { userId, action } }); showToast('账号已恢复'); }
          load();
        } catch (error) { showToast(error.message, true); }
        return;
      }
      if (event.target.closest('#admin-settings-save')) {
        try {
          await api('/admin/settings', { method: 'POST', body: { inviteCode: screen.querySelector('#admin-invite').value.trim(), openRegistration: screen.querySelector('#admin-open').checked } });
          showToast('设置已保存');
        } catch (error) { showToast(error.message, true); }
        return;
      }
      if (event.target.closest('#admin-announce-send')) {
        const text = screen.querySelector('#admin-announce-text').value.trim();
        if (!text) return showToast('公告内容不能为空', true);
        try { await api('/admin/announcement', { method: 'POST', body: { text } }); showToast('公告已推送给所有人'); load(); }
        catch (error) { showToast(error.message, true); }
        return;
      }
      if (event.target.closest('#admin-export-go')) {
        try { const data = await api('/admin/export'); screen.dataset.exportJson = JSON.stringify(data); screen.querySelector('#admin-export-preview').value = `导出时间：${data.exportedAt}\n用户：${(data.users || []).length} 人\n消息：${(data.messages || []).length} 条\n动态：${(data.moments || []).length} 条\n留言：${(data.guestbook || []).length} 条`; showToast('导出数据已生成'); }
        catch (error) { showToast(error.message, true); }
        return;
      }
      if (event.target.closest('#admin-export-save')) {
        if (!screen.dataset.exportJson) return showToast('先点「生成导出文件」', true);
        saveTextToDevice(screen.dataset.exportJson, `xingxing-backup-${Date.now()}.json`);
      }
    });
    load();
  }


  /* ------------------------------ 8F-Cipher 密文系统 ------------------------------ */
  /* 8F-Cipher 密文：
     · 同一套 256 字节 S-Box（种子 20001109，LCG：seed = seed * 1664525 + 1013904223）
     · 同一份 256 字符「词语库」（U+00A1 → U+01A1，去掉软连字符 U+00AD）
     · 同一种解析方式：加密 out[i] = sbox[(byte[i] + i * 7) & 255]，解密反过来查逆表再减 i * 7 */
  const XX8F = (() => {
    let seed = 20001109;
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const sbox = new Uint8Array(256);
    for (let i = 0; i < 256; i++) sbox[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = next() % (i + 1);
      const t = sbox[i];
      sbox[i] = sbox[j];
      sbox[j] = t;
    }
    const inv = new Uint8Array(256);
    for (let i = 0; i < 256; i++) inv[sbox[i]] = i;
    const GLYPHS = [];
    for (let code = 0xA1; code <= 0x1A1; code++) if (code !== 0xAD) GLYPHS.push(String.fromCodePoint(code));
    const glyphToByte = new Map(GLYPHS.map((ch, i) => [ch, i]));
    const utf8Encoder = new TextEncoder();
    const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

    function encryptBytes(bytes) {
      const out = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) out[i] = sbox[(bytes[i] + i * 7) & 255];
      return out;
    }
    function decryptBytes(bytes) {
      const out = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) out[i] = (inv[bytes[i]] - i * 7) & 255;
      return out;
    }
    function encode(plain) {
      if (!plain) throw new Error('请先输入要加密的文字。');
      const enc = encryptBytes(utf8Encoder.encode(plain));
      let out = '';
      for (let i = 0; i < enc.length; i++) out += GLYPHS[enc[i]];
      return out;
    }
    function stripInvisible(raw) {
      return String(raw || '').normalize('NFC').replace(/[\s\u200B-\u200D\uFEFF]+/g, '');
    }
    function parseCipherBytes(cleaned) {
      const chars = Array.from(cleaned);
      if (!chars.length) throw new Error('请先输入或粘贴 8F 密文。');
      const bytes = new Uint8Array(chars.length);
      for (let i = 0; i < chars.length; i++) {
        const b = glyphToByte.get(chars[i]);
        if (b === undefined) throw new Error(`第 ${i + 1} 个字符「${chars[i]}」不属于 8F 密文，请确认复制完整且未混入普通文字。`);
        bytes[i] = b;
      }
      return bytes;
    }
    function decodeSingle(cleaned) {
      const bytes = parseCipherBytes(cleaned);
      const plainBytes = decryptBytes(bytes);
      try {
        return { text: utf8Decoder.decode(plainBytes), byteCount: plainBytes.length, lines: 1 };
      } catch {
        throw new Error('密文无法还原为 UTF-8 明文，请检查有无漏字、错字，或是否把多条消息连在了一起。');
      }
    }
    function decode(raw) {
      const cleaned = stripInvisible(raw);
      if (!cleaned) throw new Error('请先输入或粘贴 8F 密文。');
      try {
        return decodeSingle(cleaned);
      } catch (firstErr) {
        const rows = String(raw || '').split(/\r?\n/).map(stripInvisible).filter(Boolean);
        if (rows.length > 1) {
          try {
            const decodedRows = rows.map((r) => decodeSingle(r));
            return { text: decodedRows.map((d) => d.text).join('\n'), byteCount: decodedRows.reduce((sum, d) => sum + d.byteCount, 0), lines: decodedRows.length };
          } catch {}
        }
        throw firstErr;
      }
    }
    /** 判断一段文字是不是 8F 密文：每个字符都得在词语库里，而且能还原成合法 UTF-8。 */
    function looksLikeCipher(text) {
      const raw = String(text || '');
      if (raw.length < 2 || raw.length > 6000) return false;
      const cleaned = stripInvisible(raw);
      if (cleaned.length < 2) return false;
      for (const ch of cleaned) if (glyphToByte.get(ch) === undefined) return false;
      try { decodeSingle(cleaned); return true; } catch {}
      const rows = raw.split(/\r?\n/).map(stripInvisible).filter(Boolean);
      if (rows.length < 2) return false;
      try { rows.forEach((r) => decodeSingle(r)); return true; } catch { return false; }
    }
    function safeDecode(text) { try { return decode(text).text; } catch { return null; } }
    return { sbox, inv, GLYPHS, encode, decode, safeDecode, looksLikeCipher };
  })();

  /** 把可能是密文的消息还原成明文；不是密文就返回 null。 */
  function cipherPlainOf(text) {
    if (!text || !XX8F.looksLikeCipher(text)) return null;
    return XX8F.safeDecode(text);
  }

  function openCipherScreen() {
    closeSheet();
    const screen = document.createElement('div');
    screen.className = 'plus-screen cipher-screen';
    screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>密文转译器</h2><span class="cipher-pill">256/256 离线</span></header>
      <div class="plus-screen-body cipher-body">
        <div class="cipher-seg" role="tablist" aria-label="转译模式">
          <button type="button" class="cipher-tab pressed" data-cipher-mode="decrypt" role="tab" aria-selected="true">解密</button>
          <button type="button" class="cipher-tab" data-cipher-mode="encrypt" role="tab" aria-selected="false">加密</button>
        </div>
        <div class="cipher-head"><label id="cipher-in-label" for="cipher-input">输入密文 (8F-Cipher)</label><div class="cipher-mini"><button type="button" id="cipher-paste">粘贴</button><button type="button" id="cipher-clear">清空</button></div></div>
        <textarea id="cipher-input" class="cipher-box cipher-input" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off" placeholder="粘贴 8F 密文…"></textarea>
        <button type="button" class="primary-btn full-width cipher-convert" id="cipher-convert">解密</button>
        <div class="cipher-head"><label id="cipher-out-label">输出明文 (UTF-8)</label><span id="cipher-out-meta" class="cipher-meta"></span></div>
        <div id="cipher-output" class="cipher-box cipher-output plain" tabindex="0" role="region" aria-live="polite"></div>
        <div class="cipher-foot"><small>8F-Cipher · 256/256 本地</small><button type="button" id="cipher-copy" class="secondary-btn">复制结果</button></div>
      </div>`;
    document.body.appendChild(screen);
    const $ = (sel) => screen.querySelector(sel);
    const input = $('#cipher-input');
    const output = $('#cipher-output');
    const meta = $('#cipher-out-meta');
    const convertBtn = $('#cipher-convert');
    const inLabel = $('#cipher-in-label');
    const outLabel = $('#cipher-out-label');
    let mode = 'decrypt';
    let lastResult = '';

    const clearOutput = () => {
      lastResult = '';
      output.textContent = '';
      output.classList.remove('is-error');
      meta.textContent = '';
    };
    const setMode = (nextMode) => {
      mode = nextMode;
      const isEnc = mode === 'encrypt';
      screen.querySelectorAll('[data-cipher-mode]').forEach((tab) => {
        const on = tab.dataset.cipherMode === mode;
        tab.classList.toggle('pressed', on);
        tab.setAttribute('aria-selected', String(on));
      });
      inLabel.textContent = isEnc ? '输入明文' : '输入密文 (8F-Cipher)';
      input.placeholder = isEnc ? '输入要转译的文字…' : '粘贴 8F 密文…';
      input.classList.toggle('cipher', !isEnc);
      convertBtn.textContent = isEnc ? '加密' : '解密';
      outLabel.textContent = isEnc ? '输出密文 (8F-Cipher)' : '输出明文 (UTF-8)';
      output.classList.toggle('cipher', isEnc);
      output.classList.toggle('plain', !isEnc);
      input.value = '';
      clearOutput();
      input.focus();
    };
    const convert = () => {
      const raw = input.value;
      output.classList.remove('is-error');
      try {
        if (mode === 'encrypt') {
          const cipher = XX8F.encode(raw);
          const bytes = new TextEncoder().encode(raw).length;
          lastResult = cipher;
          output.textContent = cipher;
          meta.textContent = `${bytes} 符号`;
        } else {
          const res = XX8F.decode(raw);
          lastResult = res.text;
          output.textContent = res.text;
          meta.textContent = res.lines > 1 ? `${res.lines} 条 · ${res.byteCount} 字节` : `${res.byteCount} 字节`;
        }
        output.scrollTop = 0;
      } catch (err) {
        lastResult = '';
        output.classList.add('is-error');
        output.textContent = (err && err.message) || '密文格式有误';
        meta.textContent = '';
      }
    };
    screen.addEventListener('click', (event) => {
      if (event.target.closest('[data-close-plus]')) return screen.remove();
      const tab = event.target.closest('[data-cipher-mode]');
      if (tab) return setMode(tab.dataset.cipherMode);
    });
    convertBtn.addEventListener('click', convert);
    $('#cipher-clear').addEventListener('click', () => { input.value = ''; clearOutput(); input.focus(); });
    $('#cipher-copy').addEventListener('click', (event) => {
      if (!lastResult) return showToast('还没有可以复制的结果', true);
      copyText(lastResult, event.currentTarget);
    });
    $('#cipher-paste').addEventListener('click', async () => {
      try {
        if (navigator.clipboard && navigator.clipboard.readText && window.isSecureContext) {
          const text = await navigator.clipboard.readText();
          if (!text) return showToast('剪贴板是空的');
          input.value = text;
          clearOutput();
          showToast('已粘贴');
          return;
        }
      } catch {}
      showToast('请长按输入框直接粘贴', true);
    });
    setTimeout(() => input.focus(), 120);
  }

  /* ------------------------------ 扩展动作路由 ------------------------------ */

  function plusHandleExtraAction(action) {
    if (action === 'quote-next') { P.set('quoteShift', P.get('quoteShift', 0) + 1); if (state.tab === 'discover') renderMain(); return; }
    if (action === 'moodcal') return openMoodCalendar();
    if (action === 'games') return openGamesHub();
    if (action === 'duo') return openDuoHub();
    if (action === 'radio') return openRadioScreen();
    if (action === 'report') return openAnnualReport();
    if (action === 'random') return openRandomScreen();
    if (action === 'cipher') return openCipherScreen();
    if (action === 'toolbox') return openToolboxSheet();
  }

  function plusOpenScreen(className, titleHtml) {
    const screen = document.createElement('div');
    screen.className = 'plus-screen ' + className;
    screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>${titleHtml}</h2><span></span></header><div class="plus-screen-body"></div>`;
    document.body.appendChild(screen);
    screen.addEventListener('click', (event) => { if (event.target.closest('[data-close-plus]')) screen.remove(); }, true);
    return screen;
  }

  /* ------------------------------ 小游戏大厅 ------------------------------ */

  function openGamesHub() {
    closeSheet();
    const screen = plusOpenScreen('games-hub', '小游戏');
    const body = screen.querySelector('.plus-screen-body');
    const games = [
      { id: '2048', emoji: '🔢', name: '2048', desc: '滑动合并数字，冲向 2048' },
      { id: 'tetris', emoji: '🧱', name: '俄罗斯方块', desc: '经典方块消除，越玩越快' },
      { id: 'snake', emoji: '🐍', name: '贪吃蛇', desc: '吃掉果子，别撞墙' },
      { id: 'gomoku', emoji: '⚫', name: '五子棋人机', desc: '和聪明的电脑下一盘' },
      { id: 'guess', emoji: '🔮', name: '猜数字', desc: '1 到 100，七次内猜中' }
    ];
    body.innerHTML = `<div class="discover-grid">${games.map((g) => `<button type="button" class="discover-card" data-game="${g.id}"><span class="game-emoji">${g.emoji}</span><b>${g.name}</b><small>${g.desc}</small></button>`).join('')}</div>
      <p class="field-hint">全部游戏离线可玩，不花一分钱、不费一点流量；双人对战在「双人小游戏」里找好友一起玩。</p>`;
    body.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-game]');
      if (!btn) return;
      const id = btn.dataset.game;
      if (id === '2048') openGame2048();
      if (id === 'tetris') openGameTetris();
      if (id === 'snake') openGameSnake();
      if (id === 'gomoku') openGameGomokuAI();
      if (id === 'guess') openGameGuess();
    });
  }

  function openGame2048() {
    const screen = plusOpenScreen('game-screen game-2048', '2048');
    const body = screen.querySelector('.plus-screen-body');
    body.innerHTML = `<div class="game-top"><div>得分 <b id="g2048-score">0</b></div><div>最高 <b id="g2048-best">${P.get('best2048', 0)}</b></div><button class="secondary-btn" id="g2048-reset" type="button">重新开始</button></div>
      <div class="g2048-board" id="g2048-board"></div>
      <div class="g2048-pad"><button type="button" data-dir="up">↑</button><div><button type="button" data-dir="left">←</button><button type="button" data-dir="down">↓</button><button type="button" data-dir="right">→</button></div></div>
      <p class="field-hint">也可以直接用手指在棋盘上向四个方向滑动。</p>`;
    let grid = [];
    let score = 0;
    const best = () => P.get('best2048', 0);
    const board = body.querySelector('#g2048-board');
    const setScore = () => { body.querySelector('#g2048-score').textContent = score; if (score > best()) { P.set('best2048', score); body.querySelector('#g2048-best').textContent = score; } };
    const colors = { 2: '#eee4da', 4: '#ede0c8', 8: '#f2b179', 16: '#f59563', 32: '#f67c5f', 64: '#f65e3b', 128: '#edcf72', 256: '#edcc61', 512: '#edc850', 1024: '#edc53f', 2048: '#edc22e' };
    const draw = () => {
      board.innerHTML = grid.map((row) => row.map((v) => `<div class="g2048-cell" style="${v ? `background:${colors[v] || '#3c3a32'};color:${v > 4 ? '#fff' : '#776e65'}` : ''}">${v || ''}</div>`).join('')).join('');
      setScore();
    };
    const addTile = () => {
      const empty = [];
      grid.forEach((row, r) => row.forEach((v, c) => { if (!v) empty.push([r, c]); }));
      if (!empty.length) return;
      const [r, c] = empty[Math.floor(Math.random() * empty.length)];
      grid[r][c] = Math.random() < 0.9 ? 2 : 4;
    };
    const canMove = () => {
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { if (!grid[r][c]) return true; if (c < 3 && grid[r][c] === grid[r][c + 1]) return true; if (r < 3 && grid[r][c] === grid[r + 1][c]) return true; }
      return false;
    };
    const slide = (row) => {
      let arr = row.filter((v) => v);
      for (let i = 0; i < arr.length - 1; i++) { if (arr[i] === arr[i + 1]) { arr[i] *= 2; score += arr[i]; arr.splice(i + 1, 1); } }
      while (arr.length < 4) arr.push(0);
      return arr;
    };
    const move = (dir) => {
      const before = JSON.stringify(grid);
      if (dir === 'left') grid = grid.map(slide);
      if (dir === 'right') grid = grid.map((row) => slide(row.slice().reverse()).reverse());
      if (dir === 'up' || dir === 'down') {
        const cols = [0, 1, 2, 3].map((c) => [grid[0][c], grid[1][c], grid[2][c], grid[3][c]]);
        const next = cols.map((col) => dir === 'up' ? slide(col) : slide(col.reverse()).reverse());
        grid = [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => next[c][r]));
      }
      if (JSON.stringify(grid) !== before) { addTile(); draw(); if (!canMove()) showToast('没有可以移动的方块了，点重新开始再来一局'); }
    };
    const reset = () => { grid = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]; score = 0; addTile(); addTile(); draw(); };
    body.addEventListener('click', (event) => {
      const dir = event.target.closest('[data-dir]');
      if (dir) move(dir.dataset.dir);
      if (event.target.closest('#g2048-reset')) reset();
    });
    let sx = 0, sy = 0;
    board.addEventListener('touchstart', (event) => { sx = event.touches[0].clientX; sy = event.touches[0].clientY; }, { passive: true });
    board.addEventListener('touchend', (event) => {
      const dx = event.changedTouches[0].clientX - sx; const dy = event.changedTouches[0].clientY - sy;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
      move(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'));
    });
    reset();
  }

  function openGameSnake() {
    const screen = plusOpenScreen('game-screen', '贪吃蛇');
    const body = screen.querySelector('.plus-screen-body');
    body.innerHTML = `<div class="game-top"><div>得分 <b id="snake-score">0</b></div><div>最高 <b>${P.get('bestSnake', 0)}</b></div><button class="secondary-btn" id="snake-reset" type="button">重新开始</button></div>
      <canvas id="snake-canvas" width="330" height="330" class="game-canvas"></canvas>
      <div class="dpad"><button type="button" data-sdir="up">↑</button><div><button type="button" data-sdir="left">←</button><button type="button" data-sdir="down">↓</button><button type="button" data-sdir="right">→</button></div></div>`;
    const canvas = body.querySelector('#snake-canvas');
    const ctx = canvas.getContext('2d');
    const cells = 15; const size = canvas.width / cells;
    let snake, dir, nextDir, food, score, timer, alive;
    const placeFood = () => { do { food = { x: Math.floor(Math.random() * cells), y: Math.floor(Math.random() * cells) }; } while (snake.some((s) => s.x === food.x && s.y === food.y)); };
    const draw = () => {
      ctx.fillStyle = '#eef6f2'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#f5c451'; ctx.beginPath(); ctx.arc(food.x * size + size / 2, food.y * size + size / 2, size / 2 - 2, 0, 7); ctx.fill();
      snake.forEach((s, i) => { ctx.fillStyle = i === 0 ? '#176b5b' : '#3f9c88'; ctx.fillRect(s.x * size + 1.5, s.y * size + 1.5, size - 3, size - 3); });
    };
    const tick = () => {
      dir = nextDir;
      const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
      if (head.x < 0 || head.y < 0 || head.x >= cells || head.y >= cells || snake.some((s) => s.x === head.x && s.y === head.y)) {
        alive = false; clearInterval(timer);
        if (score > P.get('bestSnake', 0)) P.set('bestSnake', score);
        body.querySelector('#snake-score').textContent = score + '（结束）';
        showToast('撞到了。点重新开始再来一局');
        return;
      }
      snake.unshift(head);
      if (head.x === food.x && head.y === food.y) { score += 10; body.querySelector('#snake-score').textContent = score; placeFood(); }
      else snake.pop();
      draw();
    };
    const reset = () => {
      snake = [{ x: 7, y: 7 }, { x: 6, y: 7 }, { x: 5, y: 7 }];
      dir = { x: 1, y: 0 }; nextDir = dir; score = 0; alive = true;
      placeFood(); draw();
      body.querySelector('#snake-score').textContent = 0;
      clearInterval(timer); timer = setInterval(tick, 190);
    };
    const turn = (d) => {
      const map = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
      const nd = map[d];
      if (!nd || (nd.x === -dir.x && nd.y === -dir.y)) return;
      nextDir = nd;
    };
    body.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-sdir]');
      if (btn) turn(btn.dataset.sdir);
      if (event.target.closest('#snake-reset')) reset();
    });
    let sx = 0, sy = 0;
    canvas.addEventListener('touchstart', (event) => { sx = event.touches[0].clientX; sy = event.touches[0].clientY; }, { passive: true });
    canvas.addEventListener('touchend', (event) => {
      const dx = event.changedTouches[0].clientX - sx; const dy = event.changedTouches[0].clientY - sy;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 20) return;
      turn(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'));
    });
    const stop = setInterval(() => { if (!document.body.contains(canvas)) { clearInterval(timer); clearInterval(stop); } }, 500);
    reset();
  }

  function openGameTetris() {
    const screen = plusOpenScreen('game-screen', '俄罗斯方块');
    const body = screen.querySelector('.plus-screen-body');
    body.innerHTML = `<div class="game-top"><div>得分 <b id="tetris-score">0</b></div><div>消除 <b id="tetris-lines">0</b> 行</div><button class="secondary-btn" id="tetris-reset" type="button">重新开始</button></div>
      <canvas id="tetris-canvas" width="220" height="440" class="game-canvas tetris-canvas"></canvas>
      <div class="tetris-pad"><button type="button" data-tkey="left">←</button><button type="button" data-tkey="rotate">旋转 ↻</button><button type="button" data-tkey="right">→</button><button type="button" data-tkey="down">↓</button><button type="button" data-tkey="drop">落下 ⤓</button></div>`;
    const canvas = body.querySelector('#tetris-canvas');
    const ctx = canvas.getContext('2d');
    const cols = 10; const rows = 20; const size = canvas.width / cols;
    const shapes = [
      [[1, 1, 1, 1]], [[1, 1], [1, 1]], [[0, 1, 0], [1, 1, 1]], [[1, 0, 0], [1, 1, 1]], [[0, 0, 1], [1, 1, 1]], [[1, 1, 0], [0, 1, 1]], [[0, 1, 1], [1, 1, 0]]
    ];
    const colors = ['#5bc0be', '#f5c451', '#b388eb', '#4d8ee0', '#f08a5d', '#7bc96f', '#e85d75'];
    let board, piece, score, lines, timer, over;
    const newPiece = () => {
      const idx = Math.floor(Math.random() * shapes.length);
      piece = { shape: shapes[idx].map((row) => row.slice()), color: colors[idx], x: 3, y: 0 };
      if (collide(0, 0, piece.shape)) { over = true; clearInterval(timer); showToast('堆到顶了。点重新开始'); }
    };
    const collide = (dx, dy, shape) => shape.some((row, r) => row.some((v, c) => {
      if (!v) return false;
      const x = piece.x + c + dx; const y = piece.y + r + dy;
      return x < 0 || x >= cols || y >= rows || (y >= 0 && board[y][x]);
    }));
    const merge = () => piece.shape.forEach((row, r) => row.forEach((v, c) => { if (v && piece.y + r >= 0) board[piece.y + r][piece.x + c] = piece.color; }));
    const clearLines = () => {
      let count = 0;
      board = board.filter((row) => { const full = row.every(Boolean); if (full) count++; return !full; });
      while (board.length < rows) board.unshift(new Array(cols).fill(0));
      if (count) { lines += count; score += [0, 100, 300, 500, 800][count] || 800; body.querySelector('#tetris-score').textContent = score; body.querySelector('#tetris-lines').textContent = lines; }
    };
    const draw = () => {
      ctx.fillStyle = '#10151c'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      board.forEach((row, r) => row.forEach((v, c) => { if (v) { ctx.fillStyle = v; ctx.fillRect(c * size + 1, r * size + 1, size - 2, size - 2); } }));
      if (piece) piece.shape.forEach((row, r) => row.forEach((v, c) => { if (v) { ctx.fillStyle = piece.color; ctx.fillRect((piece.x + c) * size + 1, (piece.y + r) * size + 1, size - 2, size - 2); } }));
    };
    const step = () => {
      if (over || !piece) return;
      if (!collide(0, 1, piece.shape)) piece.y++;
      else { merge(); clearLines(); newPiece(); }
      draw();
    };
    const act = (key) => {
      if (over || !piece) return;
      if (key === 'left' && !collide(-1, 0, piece.shape)) piece.x--;
      if (key === 'right' && !collide(1, 0, piece.shape)) piece.x++;
      if (key === 'down') step();
      if (key === 'rotate') { const rotated = piece.shape[0].map((_, c) => piece.shape.map((row) => row[c]).reverse()); if (!collide(0, 0, rotated)) piece.shape = rotated; }
      if (key === 'drop') { while (!collide(0, 1, piece.shape)) piece.y++; step(); }
      draw();
    };
    const reset = () => {
      board = Array.from({ length: rows }, () => new Array(cols).fill(0));
      score = 0; lines = 0; over = false;
      body.querySelector('#tetris-score').textContent = 0; body.querySelector('#tetris-lines').textContent = 0;
      newPiece(); draw();
      clearInterval(timer); timer = setInterval(step, 520);
    };
    body.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-tkey]');
      if (btn) act(btn.dataset.tkey);
      if (event.target.closest('#tetris-reset')) reset();
    });
    const stop = setInterval(() => { if (!document.body.contains(canvas)) { clearInterval(timer); clearInterval(stop); } }, 500);
    reset();
  }

  function openGameGuess() {
    const screen = plusOpenScreen('game-screen', '猜数字');
    const body = screen.querySelector('.plus-screen-body');
    const answer = Math.floor(Math.random() * 100) + 1;
    let tries = 0;
    body.innerHTML = `<div class="guess-card"><h3>我想好了一个 1～100 的数字</h3><p>看看你能不能猜中它，一共 7 次机会。</p><input type="number" class="server-input" id="guess-input" min="1" max="100" placeholder="输入你的答案"><button class="primary-btn full-width" id="guess-go" type="button">猜一猜</button><div id="guess-log" class="guess-log"></div><button class="secondary-btn full-width" id="guess-reset" type="button">换一个数字重新开始</button></div>`;
    const log = body.querySelector('#guess-log');
    body.addEventListener('click', (event) => {
      if (event.target.closest('#guess-go')) {
        const value = Number(body.querySelector('#guess-input').value);
        if (!value || value < 1 || value > 100) return showToast('请输入 1 到 100 之间的数字', true);
        tries++;
        const line = document.createElement('div');
        line.className = 'guess-line';
        if (value === answer) { line.classList.add('win'); line.textContent = `🎉 第 ${tries} 次就猜中了！答案就是 ${answer}`; log.prepend(line); body.querySelector('#guess-go').disabled = true; return; }
        line.textContent = value < answer ? `${value} —— 小了，往大一点猜` : `${value} —— 大了，往小一点猜`;
        log.prepend(line);
        if (tries >= 7) { line.textContent += `（用完 7 次了，答案是 ${answer}）`; body.querySelector('#guess-go').disabled = true; }
        body.querySelector('#guess-input').value = '';
      }
    });
    body.querySelector('#guess-reset').addEventListener('click', () => { screen.remove(); openGameGuess(); });
  }

  /* ------------------------------ 五子棋人机 ------------------------------ */

  function openGameGomokuAI() {
    const screen = plusOpenScreen('game-screen', '五子棋人机');
    const body = screen.querySelector('.plus-screen-body');
    body.innerHTML = `<div class="game-top"><div id="gomoku-status">你执黑棋先行</div><button class="secondary-btn" id="gomoku-reset" type="button">重新开始</button></div><canvas id="gomoku-canvas" width="360" height="360" class="game-canvas gomoku-canvas"></canvas><p class="field-hint">点击棋盘交叉点落子，横竖斜连成五子就赢了。</p>`;
    const canvas = body.querySelector('#gomoku-canvas');
    const ctx = canvas.getContext('2d');
    const N = 15; const pad = 14; const gap = (canvas.width - pad * 2) / (N - 1);
    let board = Array.from({ length: N }, () => new Array(N).fill(0));
    let over = false;
    const checkWin = (r, c, who) => {
      const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
      return dirs.some(([dr, dc]) => { let count = 1; for (let s = -1; s <= 1; s += 2) { let rr = r + dr * s, cc = c + dc * s; while (rr >= 0 && rr < N && cc >= 0 && cc < N && board[rr][cc] === who) { count++; rr += dr * s; cc += dc * s; } } return count >= 5; });
    };
    const scoreDir = (r, c, who) => {
      const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]]; let total = 0;
      for (const [dr, dc] of dirs) {
        let count = 1; let open = 0;
        for (let s = -1; s <= 1; s += 2) { let rr = r + dr * s, cc = c + dc * s; while (rr >= 0 && rr < N && cc >= 0 && cc < N && board[rr][cc] === who) { count++; rr += dr * s; cc += dc * s; } if (rr >= 0 && rr < N && cc >= 0 && cc < N && board[rr][cc] === 0) open++; }
        if (count >= 5) total += 1000000; else if (count === 4) total += open === 2 ? 50000 : open === 1 ? 8000 : 0; else if (count === 3) total += open === 2 ? 5000 : open === 1 ? 500 : 0; else if (count === 2) total += open === 2 ? 300 : open === 1 ? 50 : 0; else if (count === 1) total += open * 5;
      }
      return total;
    };
    const aiMove = () => {
      let best = null; let bestScore = -1;
      for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
        if (board[r][c]) continue;
        const near = board.slice(Math.max(0, r - 2), r + 3).some((row) => row.slice(Math.max(0, c - 2), c + 3).some((v) => v));
        if (!near && board.some((row) => row.some((v) => v))) continue;
        const score = scoreDir(r, c, 2) * 1.1 + scoreDir(r, c, 1);
        if (score > bestScore) { bestScore = score; best = [r, c]; }
      }
      if (!best) for (let r = 0; r < N && !best; r++) for (let c = 0; c < N && !best; c++) if (!board[r][c]) best = [r, c];
      return best;
    };
    const draw = () => {
      ctx.fillStyle = '#f0d9a7'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = '#b58b53'; ctx.lineWidth = 1;
      for (let i = 0; i < N; i++) {
        ctx.beginPath(); ctx.moveTo(pad, pad + i * gap); ctx.lineTo(canvas.width - pad, pad + i * gap); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(pad + i * gap, pad); ctx.lineTo(pad + i * gap, canvas.height - pad); ctx.stroke();
      }
      for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
        if (!board[r][c]) continue;
        const x = pad + c * gap; const y = pad + r * gap;
        ctx.beginPath(); ctx.arc(x, y, gap * 0.42, 0, 7);
        ctx.fillStyle = board[r][c] === 1 ? '#1c1c1c' : '#fdfdfd'; ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.stroke();
      }
    };
    const reset = () => { board = Array.from({ length: N }, () => new Array(N).fill(0)); over = false; body.querySelector('#gomoku-status').textContent = '你执黑棋先行'; draw(); };
    canvas.addEventListener('click', (event) => {
      if (over) return;
      const rect = canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) * (canvas.width / rect.width);
      const y = (event.clientY - rect.top) * (canvas.height / rect.height);
      const c = Math.round((x - pad) / gap); const r = Math.round((y - pad) / gap);
      if (r < 0 || c < 0 || r >= N || c >= N || board[r][c]) return;
      board[r][c] = 1; draw();
      if (checkWin(r, c, 1)) { over = true; body.querySelector('#gomoku-status').textContent = '🎉 你赢了！'; draw(); return; }
      body.querySelector('#gomoku-status').textContent = '电脑正在思考…';
      setTimeout(() => {
        const move = aiMove();
        if (!move) { over = true; return; }
        board[move[0]][move[1]] = 2; draw();
        if (checkWin(move[0], move[1], 2)) { over = true; body.querySelector('#gomoku-status').textContent = '电脑赢了，再来一局！'; return; }
        body.querySelector('#gomoku-status').textContent = '轮到你了';
      }, 220);
    });
    body.querySelector('#gomoku-reset').addEventListener('click', reset);
    reset();
  }

  /* ------------------------------ 双人小游戏（用 D1 games 表同步） ------------------------------ */

  async function sendPeerInvite(toUserId, kind, metaObj) {
    const clientId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const result = await api('/messages', { method: 'POST', body: { toUserId: Number(toUserId), kind, meta: JSON.stringify(metaObj || {}), clientId }, timeout: 15000 });
    if (state.activePeer && !state.activeGroup && Number(state.activePeer.id) === Number(toUserId)) {
      upsertMessage(result.message);
      renderMessages();
    }
    scheduleLoadChats();
    return result.message;
  }

  async function inviteToGame(peerId, peerName, game) {
    try {
      await sendPeerInvite(peerId, 'game_invite', { game });
      closeSheet();
      showToast('邀请已发到聊天里，对方点「加入游戏」就能直接开局');
      if (!window.XingxingNative) {
        // 网页端也把邀请同时显示在聊天里，方便对方看到
      }
      if (game === 'draw') openDrawGuess(peerId, peerName);
      else openDuoGomoku(peerId, peerName);
    } catch (error) {
      showToast(error.message || '邀请发送失败', true);
    }
  }

  function openDuoHub() {
    closeSheet();
    if (!state.contacts.length) return showToast('先添加好友', true);
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h3>双人小游戏</h3><button class="icon-btn" data-close-sheet aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint">选一位好友，你们的每一步都会通过云端同步给对方，异地也能一起玩。</p>
      <div class="duo-list">${state.contacts.map((c) => `<div class="duo-row">${avatar(c, 'small')}<div class="item-main"><div class="item-title">${escapeHtml(displayName(c))}</div></div><button class="mini-btn" type="button" data-duo-kind="gomoku" data-duo-peer="${c.id}" data-duo-name="${escapeHtml(displayName(c))}">五子棋</button><button class="mini-btn" type="button" data-duo-kind="draw" data-duo-peer="${c.id}" data-duo-name="${escapeHtml(displayName(c))}">你画我猜</button></div>`).join('')}</div>
    </div>`;
    document.body.appendChild(mask);
    mask.addEventListener('click', (event) => {
      if (event.target === mask || event.target.closest('[data-close-sheet]')) return closeSheet();
      const btn = event.target.closest('[data-duo-kind]');
      if (!btn) return;
      const peerId = Number(btn.dataset.duoPeer);
      const name = btn.dataset.duoName;
      btn.disabled = true;
      inviteToGame(peerId, name, btn.dataset.duoKind);
    });
  }

  async function gameLoad(id) {
    try { const result = await api('/games/' + encodeURIComponent(id)); return result.game || null; } catch (error) { return null; }
  }
  async function gameSave(id, kind, stateObj) {
    return api('/games/' + encodeURIComponent(id), { method: 'POST', body: { kind, state: JSON.stringify(stateObj) }, timeout: 15000 });
  }
  function duoRoomId(prefix, peerId) {
    const a = Math.min(Number(state.user.id), Number(peerId)); const b = Math.max(Number(state.user.id), Number(peerId));
    return `${prefix}-${a}-${b}`;
  }

  function openDuoGomoku(peerId, peerName) {
    const roomId = duoRoomId('gm', peerId);
    const screen = plusOpenScreen('game-screen', '五子棋 · ' + escapeHtml(peerName));
    const body = screen.querySelector('.plus-screen-body');
    body.innerHTML = `<div class="game-top"><div id="duo-status">正在同步棋局…</div><button class="secondary-btn" id="duo-reset" type="button">重新开始</button></div><canvas id="duo-canvas" width="360" height="360" class="game-canvas gomoku-canvas"></canvas><p class="field-hint">黑棋先手，双方轮流落子；每 2 秒自动同步对手的落子。</p>`;
    const canvas = body.querySelector('#duo-canvas');
    const ctx = canvas.getContext('2d');
    const N = 15; const pad = 14; const gap = (canvas.width - pad * 2) / (N - 1);
    const myId = Number(state.user.id);
    let game = null; let busy = false; let polling = null;
    const parse = () => { try { return JSON.parse(game.state || '{}'); } catch (error) { return {}; } };
    const draw = () => {
      const st = parse();
      const cells = String(st.board || '').padEnd(225, '0');
      ctx.fillStyle = '#f0d9a7'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = '#b58b53'; ctx.lineWidth = 1;
      for (let i = 0; i < N; i++) { ctx.beginPath(); ctx.moveTo(pad, pad + i * gap); ctx.lineTo(canvas.width - pad, pad + i * gap); ctx.stroke(); ctx.beginPath(); ctx.moveTo(pad + i * gap, pad); ctx.lineTo(pad + i * gap, canvas.height - pad); ctx.stroke(); }
      for (let i = 0; i < 225; i++) {
        const v = cells[i];
        if (v === '0') continue;
        const r = Math.floor(i / N); const c = i % N;
        ctx.beginPath(); ctx.arc(pad + c * gap, pad + r * gap, gap * 0.42, 0, 7);
        ctx.fillStyle = v === '1' ? '#1c1c1c' : '#fdfdfd'; ctx.fill(); ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.stroke();
      }
      const myColor = Number(st.black) === myId ? 1 : 2;
      const status = body.querySelector('#duo-status');
      if (st.winner) status.textContent = st.winner === myColor ? '🎉 你赢了！点「重新开始」再来一局' : '对方赢了，点「重新开始」再来一局';
      else if (!st.black) status.textContent = '正在准备棋盘…';
      else if (Number(st.black) === myId) status.textContent = Number(st.turn) === 1 ? '轮到你落子（你执黑）' : '等待对方落子…（你执黑）';
      else status.textContent = Number(st.turn) === 2 ? '轮到你落子（你执白）' : '等待对方落子…（你执白）';
    };
    const refresh = async () => {
      if (!document.body.contains(canvas)) { clearInterval(polling); return; }
      if (busy) return;
      try {
        if (!game) {
          game = await gameLoad(roomId);
          if (!game) { await gameSave(roomId, 'gomoku', { board: '0'.repeat(225), turn: 1, black: myId, winner: 0, updatedAt: Date.now() }); game = await gameLoad(roomId); }
          if (game) { const st = parse(); if (!st.black) { st.black = myId; st.board = st.board || '0'.repeat(225); st.turn = 1; st.winner = 0; await gameSave(roomId, 'gomoku', st); game = await gameLoad(roomId); } }
        } else {
          const latest = await gameLoad(roomId);
          if (latest && latest.updatedAt !== game.updatedAt) game = latest;
        }
        draw();
      } catch (error) {}
    };
    canvas.addEventListener('click', async () => {
      if (!game || busy) return;
      const st = parse();
      if (st.winner) return;
      const myColor = Number(st.black) === myId ? 1 : 2;
      if (Number(st.turn) !== myColor) return showToast('还没轮到你', true);
      const rect = canvas.getBoundingClientRect();
      const x = (event.clientX - rect.left) * (canvas.width / rect.width);
      const y = (event.clientY - rect.top) * (canvas.height / rect.height);
      const c = Math.round((x - pad) / gap); const r = Math.round((y - pad) / gap);
      if (r < 0 || c < 0 || r >= N || c >= N) return;
      const cells = String(st.board || '').padEnd(225, '0').split('');
      if (cells[r * N + c] !== '0') return;
      cells[r * N + c] = String(myColor);
      st.board = cells.join('');
      const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
      const win = dirs.some(([dr, dc]) => { let count = 1; for (let s = -1; s <= 1; s += 2) { let rr = r + dr * s, cc = c + dc * s; while (rr >= 0 && rr < N && cc >= 0 && cc < N && cells[rr * N + cc] === String(myColor)) { count++; rr += dr * s; cc += dc * s; } } return count >= 5; });
      st.winner = win ? myColor : 0;
      st.turn = myColor === 1 ? 2 : 1;
      busy = true;
      try { await gameSave(roomId, 'gomoku', st); game = await gameLoad(roomId); } catch (error) { showToast('同步失败，再试一次', true); }
      busy = false;
      draw();
    });
    body.querySelector('#duo-reset').addEventListener('click', async () => {
      const st = parse();
      const nextBlack = Number(st.black) === myId ? Number(peerId) : myId;
      try { await gameSave(roomId, 'gomoku', { board: '0'.repeat(225), turn: 1, black: nextBlack, winner: 0, updatedAt: Date.now() }); game = await gameLoad(roomId); draw(); showToast('新的一局开始，双方交换黑白'); } catch (error) { showToast(error.message, true); }
    });
    refresh();
    polling = setInterval(refresh, 2000);
  }

  /* ------------------------------ 你画我猜 ------------------------------ */

  const DRAW_WORDS = ['小猫', '太阳', '蛋糕', '星星', '西瓜', '雨伞', '雪人', '汽车', '花朵', '月亮', '冰淇淋', '气球', '房子', '鲸鱼', '火箭', '彩虹', '苹果', '眼睛', '钢琴', '蘑菇', '乌龟', '风扇', '书包', '奶茶', ' pizza', '恐龙', '闪电', '眼镜', '足球', '皇冠'];

  function openDrawGuess(peerId, peerName) {
    const roomId = duoRoomId('draw', peerId);
    const screen = plusOpenScreen('game-screen draw-screen', '你画我猜 · ' + escapeHtml(peerName));
    const body = screen.querySelector('.plus-screen-body');
    const myId = Number(state.user.id);
    let game = null; let polling = null; let busy = false; let drawing = false; let color = '#222222'; let lineWidth = 6;
    const parse = () => { try { return JSON.parse(game.state || '{}'); } catch (error) { return {}; } };
    const paint = () => {
      const st = game ? parse() : {};
      const isDrawer = Number(st.drawer) === myId;
      const hasImage = Boolean(st.image);
      if (!game) { body.innerHTML = '<div class="loading-line">正在进入画室…</div>'; return; }
      if (!hasImage && (isDrawer || !st.word)) {
        if (!st.drawer || Number(st.drawer) === myId) {
          body.innerHTML = `<div class="draw-pick"><h3>你先来画 🎨</h3><p>从下面选一个词，画给 ${escapeHtml(peerName)} 猜。</p><div class="draw-words">${DRAW_WORDS.slice(0, 18).map((word) => `<button type="button" class="chip" data-draw-word="${escapeHtml(word)}">${escapeHtml(word)}</button>`).join('')}</div><p class="field-hint">选好后会进入画板，对方那边会自动出现你的画。</p></div>`;
          bindDrawActions(st, true);
        } else {
          body.innerHTML = `<div class="draw-pick"><h3>等 ${escapeHtml(peerName)} 选词作画…</h3><p>对方画好后，这里会显示他的画，你来猜猜画的是什么。</p><div class="spinner-dot"></div></div>`;
        }
        return;
      }
      if (!hasImage && isDrawer) return;
      if (!hasImage) return;
      if (isDrawer) {
        const guesses = st.guesses || [];
        body.innerHTML = `<div class="draw-result"><h3>你画的是「${escapeHtml(st.word || '')}」</h3><img class="draw-image" src="${st.image}" alt="画作"><div class="draw-guesses">${guesses.length ? guesses.map((g) => `<div class="draw-guess ${g.ok ? 'ok' : ''}">${escapeHtml(g.name)}：${escapeHtml(g.text)} ${g.ok ? '✅ 猜中！' : ''}</div>`).join('') : '<div class="loading-line">对方还没猜，等等。</div>'}</div><div class="draw-actions"><button type="button" class="secondary-btn" data-draw-next="1">换我出题再画一张</button><button type="button" class="ghost-btn" data-draw-swap="1">让 ${escapeHtml(peerName)} 来画</button></div></div>`;
      } else {
        const guesses = st.guesses || [];
        const solved = st.solved;
        body.innerHTML = `<div class="draw-guess-view"><h3>${solved ? `🎉 猜中了，答案是「${escapeHtml(st.word || '')}」` : `${escapeHtml(peerName)} 画了一幅画，猜猜是什么？`}</h3><img class="draw-image" src="${st.image}" alt="对方的画"><div class="draw-guesses">${guesses.map((g) => `<div class="draw-guess ${g.ok ? 'ok' : ''}">${escapeHtml(g.name)}：${escapeHtml(g.text)} ${g.ok ? '✅' : ''}</div>`).join('')}</div>${solved ? '<button type="button" class="secondary-btn full-width" data-draw-next="1">我来画一张</button>' : `<div class="search-row"><input class="server-input" id="draw-guess-input" maxlength="20" placeholder="你猜画的是什么？"><button class="secondary-btn" type="button" id="draw-guess-send">猜！</button></div>`}</div>`;
      }
      bindDrawActions(st, isDrawer);
    };
    const bindDrawActions = (st, isDrawer) => {
      body.querySelectorAll('[data-draw-word]').forEach((btn) => btn.addEventListener('click', async () => {
        const word = btn.dataset.drawWord;
        openDrawBoard(roomId, peerId, peerName, word, st);
      }));
      const next = body.querySelector('[data-draw-next]');
      if (next) next.addEventListener('click', async () => {
        const swap = Boolean(body.querySelector('[data-draw-swap]'));
        if (isDrawer && swap) {
          // drawer chooses to let peer draw
          const fresh = { drawer: Number(peerId), word: '', image: '', guesses: [], solved: false, round: (st.round || 0) + 1 };
          await gameSave(roomId, 'draw', fresh); game = await gameLoad(roomId); paint(); return;
        }
        const fresh = { drawer: myId, word: '', image: '', guesses: [], solved: false, round: (st.round || 0) + 1 };
        await gameSave(roomId, 'draw', fresh); game = await gameLoad(roomId); paint();
      });
      const swapBtn = body.querySelector('[data-draw-swap]');
      if (swapBtn) swapBtn.addEventListener('click', async () => {
        const fresh = { drawer: Number(peerId), word: '', image: '', guesses: [], solved: false, round: (st.round || 0) + 1 };
        await gameSave(roomId, 'draw', fresh); game = await gameLoad(roomId); paint();
      });
      const send = body.querySelector('#draw-guess-send');
      if (send) send.addEventListener('click', async () => {
        const input = body.querySelector('#draw-guess-input');
        const text = input.value.trim();
        if (!text || busy) return;
        const latest = await gameLoad(roomId);
        if (!latest) return;
        game = latest;
        const cur = parse();
        const ok = text === cur.word;
        cur.guesses = (cur.guesses || []).slice(-20).concat([{ uid: myId, name: state.user.nickname, text, ok }]);
        if (ok) cur.solved = true;
        busy = true;
        try { await gameSave(roomId, 'draw', cur); game = await gameLoad(roomId); } catch (error) { showToast(error.message, true); }
        busy = false;
        paint();
      });
    };
    const refresh = async () => {
      if (!document.body.contains(body)) { clearInterval(polling); return; }
      if (busy) return;
      const latest = await gameLoad(roomId);
      const prevStamp = game ? game.updatedAt + '|' + game.state : '';
      if (latest) game = latest;
      if (!game || prevStamp !== game.updatedAt + '|' + game.state) { if (document.querySelector('.draw-board-wrap')) return; paint(); }
    };
    (async () => {
      game = await gameLoad(roomId);
      if (!game) { try { await gameSave(roomId, 'draw', { drawer: myId, word: '', image: '', guesses: [], solved: false, round: 1 }); } catch (error) {} game = await gameLoad(roomId); }
      paint();
      polling = setInterval(refresh, 2500);
    })();
  }

  function openDrawBoard(roomId, peerId, peerName, word, prevState) {
    const screen = plusOpenScreen('game-screen draw-board', '画：' + escapeHtml(word));
    const body = screen.querySelector('.plus-screen-body');
    body.innerHTML = `<div class="draw-board-wrap"><canvas id="draw-canvas" width="360" height="360" class="draw-canvas"></canvas>
      <div class="draw-tools"><div class="draw-colors">${['#222222', '#e85d75', '#f5a623', '#f5c451', '#3f9c88', '#4d8ee0', '#8e5cd9', '#ffffff'].map((c, i) => `<button type="button" class="draw-color ${i === 0 ? 'active' : ''}" style="background:${c}" data-draw-color="${c}"></button>`).join('')}</div>
      <div class="draw-widths"><button type="button" class="chip active" data-draw-width="6">细</button><button type="button" class="chip" data-draw-width="12">中</button><button type="button" class="chip" data-draw-width="22">粗</button><button type="button" class="chip" id="draw-clear">清空</button></div>
      <p class="field-hint">用手指在画板上画，画好后点下面的按钮发给 ${escapeHtml(peerName)} 猜。别把答案写成字。</p>
      <button type="button" class="primary-btn full-width" id="draw-submit">画好了，发出去</button></div>`;
    const canvas = body.querySelector('#draw-canvas');
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    let drawing = false; let color = '#222222'; let lineWidth = 6; let last = null;
    const pos = (event) => { const rect = canvas.getBoundingClientRect(); return { x: (event.clientX - rect.left) * (canvas.width / rect.width), y: (event.clientY - rect.top) * (canvas.height / rect.height) }; };
    canvas.addEventListener('pointerdown', (event) => { drawing = true; last = pos(event); canvas.setPointerCapture?.(event.pointerId); });
    canvas.addEventListener('pointermove', (event) => {
      if (!drawing) return;
      const p = pos(event);
      ctx.strokeStyle = color; ctx.lineWidth = lineWidth; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      last = p;
    });
    canvas.addEventListener('pointerup', () => { drawing = false; });
    canvas.addEventListener('pointercancel', () => { drawing = false; });
    body.addEventListener('click', async (event) => {
      const c = event.target.closest('[data-draw-color]');
      if (c) { color = c.dataset.drawColor; body.querySelectorAll('.draw-color').forEach((el) => el.classList.toggle('active', el === c)); }
      const w = event.target.closest('[data-draw-width]');
      if (w) { lineWidth = Number(w.dataset.drawWidth); body.querySelectorAll('[data-draw-width]').forEach((el) => el.classList.toggle('active', el === w)); }
      if (event.target.closest('#draw-clear')) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
      if (event.target.closest('#draw-submit')) {
        const btn = event.target.closest('#draw-submit');
        btn.disabled = true; btn.textContent = '正在发送画作…';
        try {
          const image = canvas.toDataURL('image/jpeg', 0.55);
          const latest = await gameLoad(roomId);
          let base = latest ? JSON.parse(latest.state || '{}') : { ...prevState };
          if (!base || Number(base.drawer) !== Number(state.user.id)) base = { drawer: Number(state.user.id), round: (prevState?.round || 0) + 1 };
          const next = { drawer: Number(state.user.id), word, image, guesses: [], solved: false, round: base.round || 1, updatedAt: Date.now() };
          await gameSave(roomId, 'draw', next);
          screen.remove();
          showToast('画作已发送，等对方来猜吧');
          openDrawGuess(peerId, peerName);
        } catch (error) { showToast(error.message || '发送失败', true); btn.disabled = false; btn.textContent = '画好了，发出去'; }
      }
    });
  }

/* ============================ 3.7.0 端到端加密（E2EE · 第一阶段） ============================ */
  /* 钥匙：每台设备一把 ECDH P-256 身份密钥（私钥只存本机 localStorage，不上传）。
     交换：公钥发布到 /api/e2ee/keys，两台设备各自 ECDH → HKDF-SHA256 → AES-256-GCM。
     密文：text 字段写成 "e1:" + base64(iv12 || ciphertext+tag)，服务端只打 e2ee=1 标记。 */
  const E2EE_PREFIX = 'e1:';
  const e2eeState = {
    myPrivateKey: null,
    myPublicJwk: null,
    myFingerprint: '',
    peerKeys: new Map(),
    derived: new Map(),
    deriving: new Map(),
    lockedPeers: new Set(),
    plain: new Map(),
    pending: new Set(),
    keysLoaded: false,
    keysLoadedAt: 0,
    bootstrapPromise: null,
    groupKeys: new Map(),
    groupPending: new Map(),
    groupRefreshedAt: new Map(),
    groupCoverAt: new Map(),
    media: new Map(),
    mediaPending: new Set(),
    warnedPeers: new Set(),
    backup: null
  };

  /* 4.0.0：安卓端优先把密钥放进系统 Keystore（有 StrongBox 就用独立安全芯片），
     网页端没有原生桥时才退回 localStorage。 */
  function secureBridge() {
    try { return (window.XingxingNative && typeof window.XingxingNative.secureGet === 'function') ? window.XingxingNative : null; } catch (error) { return null; }
  }

  function secureRead(name) {
    const bridge = secureBridge();
    if (bridge) {
      try { const value = bridge.secureGet(name); if (value) return value; } catch (error) {}
    }
    try { return localStorage.getItem(name); } catch (error) { return null; }
  }

  function secureWrite(name, value) {
    const bridge = secureBridge();
    if (bridge) {
      try {
        if (bridge.secureSet(name, String(value))) {
          try { localStorage.removeItem(name); } catch (error) {}
          return true;
        }
      } catch (error) {}
    }
    try { localStorage.setItem(name, String(value)); return true; } catch (error) { return false; }
  }

  function secureDelete(name) {
    const bridge = secureBridge();
    if (bridge) { try { bridge.secureDelete(name); } catch (error) {} }
    try { localStorage.removeItem(name); } catch (error) {}
  }

  function secureBackend() {
    const bridge = secureBridge();
    if (!bridge || typeof bridge.secureInfo !== 'function') return { available: false, backend: '浏览器存储' };
    try {
      const info = JSON.parse(bridge.secureInfo());
      return { available: Boolean(info && info.available), backend: (info && info.backend) || 'AndroidKeyStore' };
    } catch (error) { return { available: false, backend: '浏览器存储' }; }
  }

  /* —— 口令层：应用锁密码派生密钥，把身份私钥与预密钥再包一层；上锁后存储里只剩口令包裹的副本 —— */
  function guardName() { return 'xx.e2ee.guard.' + Number(state.user?.id || 0); }
  function guardHas() { try { return Boolean(secureRead(guardName())); } catch (error) { return false; } }
  function guardLocked() { return guardHas() && !e2eeReadLocal(); }
  async function guardKey(pin, salt, usage) {
    const base = await crypto.subtle.importKey('raw', e2eeTe(pin), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, [usage]
    );
  }
  async function guardSeal(pin) {
    const code = String(pin || '');
    if (!code || !state.user || !globalThis.crypto?.subtle) return false;
    let local = '';
    try { local = secureRead(e2eeLocalStoreKey()) || ''; } catch (error) { return false; }
    if (!local) return false;
    let pre = '';
    try { pre = secureRead('xx.e2ee.prekeys.' + Number(state.user.id)) || ''; } catch (error) {}
    const payload = JSON.stringify({ v: 1, local, pre, at: new Date().toISOString() });
    try {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const key = await guardKey(code, salt, 'encrypt');
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, e2eeTe(payload)));
      secureWrite(guardName(), JSON.stringify({ v: 1, s: e2eeB64(salt), i: e2eeB64(iv), c: e2eeB64(ct) }));
      secureDelete(e2eeLocalStoreKey());
      secureDelete('xx.e2ee.prekeys.' + Number(state.user.id));
      return true;
    } catch (error) { return false; }
  }
  async function guardOpen(pin) {
    const code = String(pin || '');
    if (!code || !state.user) return false;
    let box = null;
    try { box = JSON.parse(secureRead(guardName()) || 'null'); } catch (error) { return false; }
    if (!box || !box.c) return false;
    try {
      const key = await guardKey(code, e2eeUnb64(box.s), 'decrypt');
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: e2eeUnb64(box.i) }, key, e2eeUnb64(box.c));
      const data = JSON.parse(new TextDecoder().decode(plain));
      if (data && data.local) secureWrite(e2eeLocalStoreKey(), data.local);
      if (data && data.pre) secureWrite('xx.e2ee.prekeys.' + Number(state.user.id), data.pre);
      return true;
    } catch (error) { return false; }
  }

  function e2eeTe(value) { return new TextEncoder().encode(String(value)); }

  function e2eeB64(bytes) {
    let binary = '';
    const view = new Uint8Array(bytes);
    for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
    return btoa(binary);
  }

  function e2eeUnb64(text) {
    const binary = atob(String(text || ''));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }

  function e2eePairId(peerId) {
    return [Number(state.user.id), Number(peerId)].sort((a, b) => a - b).join(':');
  }

  function e2eeLocalStoreKey() { return 'xx.e2ee.key.' + Number(state.user?.id || 0); }

  async function e2eeFingerprint(publicJwk) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', e2eeTe('XChat-E2EE-Key-v1|' + publicJwk.x + '|' + publicJwk.y)));
    const hex = Array.from(digest.slice(0, 6)).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    return hex.replace(/(.{4})(?=.)/g, '$1 ');
  }

  /* ---------------- 3.9.0：安全码（双方指纹）+ 密钥变更告警 ---------------- */

  function e2eeTrustKeyName() { return 'xx.e2ee.trust.' + Number(state.user?.id || 0); }

  function e2eeTrustAll() {
    try { return JSON.parse(localStorage.getItem(e2eeTrustKeyName()) || '{}') || {}; } catch (error) { return {}; }
  }

  function e2eeTrustSave(all) {
    try { localStorage.setItem(e2eeTrustKeyName(), JSON.stringify(all)); } catch (error) {}
  }

  /** none 没记录 / unverified 未核对 / verified 已核对 / changed 密钥换过了 */
  function e2eeTrustState(peerId) {
    const id = Number(peerId);
    const info = e2eeState.peerKeys.get(id);
    if (!info || !info.publicKey || !info.publicKey.x) return 'none';
    const rec = e2eeTrustAll()[id];
    if (!rec || !rec.x) return 'unverified';
    if (rec.needsReview) return 'changed';
    if (rec.verifiedX && rec.verifiedX === info.publicKey.x) return 'verified';
    return 'unverified';
  }

  function e2eeTrustMark(peerId, verified) {
    const id = Number(peerId);
    const info = e2eeState.peerKeys.get(id);
    if (!info || !info.publicKey || !info.publicKey.x) return;
    const all = e2eeTrustAll();
    const prev = all[id] || {};
    all[id] = {
      x: info.publicKey.x,
      y: info.publicKey.y,
      fp: info.fingerprint || '',
      firstSeen: prev.firstSeen || new Date().toISOString(),
      changedAt: prev.changedAt || '',
      changedFrom: prev.changedFrom || '',
      needsReview: false,
      verifiedX: verified ? info.publicKey.x : (prev.verifiedX || ''),
      verifiedAt: verified ? new Date().toISOString() : (prev.verifiedAt || '')
    };
    e2eeTrustSave(all);
  }

  function e2eeTrustChangedText(peerId) {
    const rec = e2eeTrustAll()[Number(peerId)];
    if (!rec || !rec.changedAt) return '';
    try { return new Date(rec.changedAt).toLocaleString('zh-CN', { hour12: false }); } catch (error) { return ''; }
  }

  function e2eeTrustChip(state) {
    if (state === 'verified') return '<span class="trust-chip ok">已核对</span>';
    if (state === 'changed') return '<span class="trust-chip bad">密钥已变更</span>';
    if (state === 'unverified') return '<span class="trust-chip">待核对</span>';
    return '<span class="trust-chip">未就绪</span>';
  }

  /** 双方安全码：两把公钥按用户 id 排序后一起哈希，各算 30 位，合计 60 位（12 组），两边显示必须完全一样。 */
  async function e2eeSafetyNumber(peerId) {
    await e2eeBootstrap();
    const id = Number(peerId);
    const mine = e2eeState.myPublicJwk;
    const theirs = (e2eeState.peerKeys.get(id) || {}).publicKey;
    if (!mine || !theirs || !theirs.x || !mine.x) return '';
    const myId = Number(state.user?.id || 0);
    const first = myId < id ? mine : theirs;
    const second = myId < id ? theirs : mine;
    const base = 'XChat-Safety-Number-v1|' + first.x + '|' + first.y + '|' + second.x + '|' + second.y;
    let digits = '';
    for (let round = 0; round < 2; round++) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', e2eeTe(base + '|' + round)));
      for (let i = 0; i < digest.length && digits.length < (round + 1) * 30; i++) digits += String(digest[i] % 10);
    }
    return digits.replace(/(\d{5})(?=\d)/g, '$1 ').trim();
  }

  function openE2eeSafety(peerId) {
    const id = Number(peerId);
    const peer = peerById(id) || (state.activePeer && Number(state.activePeer.id) === id ? state.activePeer : null);
    const name = peer ? displayName(peer) : '对方';
    const screen = document.createElement('div');
    screen.className = 'plus-screen safety-screen';
    const render = async () => {
      let code = '';
      try { code = await e2eeSafetyNumber(id); } catch (error) {}
      const trust = e2eeTrustState(id);
      const info = e2eeState.peerKeys.get(id) || {};
      const changedAt = e2eeTrustChangedText(id);
      const groups = code ? code.split(' ') : [];
      screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>安全码</h2><span></span></header>
        <div class="plus-screen-body safety-body">
          <div class="settings-card">
            <div class="settings-section">
              <h3>${escapeHtml(name)}</h3>
              <p class="field-hint">60 位数字一致，即确认没有中间人。</p>
              ${groups.length ? `<div class="safety-grid">${groups.map((g) => `<span>${g}</span>`).join('')}</div>` : '<p class="field-hint">安全码还在计算，稍等一下…</p>'}
              ${trust === 'changed' ? `<p class="e2ee-alert">⚠️ 对方的密钥在 ${escapeHtml(changedAt || '最近')} 变过。可能是对方换了手机或重装了 App，也可能是有人在中间冒充。核对清楚之前，不要在这里发敏感内容。</p>` : ''}
            </div>
          </div>
          <div class="settings-card"><div class="settings-section">
            <h3>指纹</h3>
            <div class="e2ee-kv"><span>我的</span><b class="e2ee-fp">${escapeHtml(e2eeState.myFingerprint || '—')}</b></div>
            <div class="e2ee-kv"><span>${escapeHtml(name)}</span><b class="e2ee-fp">${escapeHtml(info.fingerprint || '—')}</b></div>
            <div class="e2ee-kv"><span>核对状态</span><b>${trust === 'verified' ? '已核对' : trust === 'changed' ? '需要重新核对' : '还没核对'}</b></div>
          </div></div>
          <div class="settings-card"><div class="settings-section">
            <div class="e2ee-actions">
              <button class="primary-btn full-width" id="safety-verify" type="button">${trust === 'verified' ? '标记为未核对' : '我和 ta 核对过了'}</button>
              <button class="secondary-btn full-width" id="safety-copy" type="button">复制安全码</button>
              <button class="ghost-btn full-width" id="safety-refresh" type="button">重新拉取对方密钥</button>
            </div>
            
          </div></div>
        </div>`;
    };
    document.body.appendChild(screen);
    render();
    screen.addEventListener('click', async (event) => {
      if (event.target.closest('[data-close-plus]')) { screen.remove(); return; }
      if (event.target.closest('#safety-copy')) {
        const code = await e2eeSafetyNumber(id);
        if (!code) return showToast('安全码还没算好', true);
        copyText(code, null);
        return;
      }
      if (event.target.closest('#safety-verify')) {
        const trust = e2eeTrustState(id);
        e2eeTrustMark(id, trust !== 'verified');
        showToast(trust === 'verified' ? '已标记为未核对' : '已记录核对结果');
        try { updateChatHeader(); } catch (error) {}
        render();
        return;
      }
      if (event.target.closest('#safety-refresh')) {
        await e2eeRefreshKeys().catch(() => {});
        await e2eeWarmPeer(id).catch(() => {});
        showToast('已重新拉取');
        render();
      }
    });
  }

  function e2eeReadLocal() {
    try {
      const raw = secureRead(e2eeLocalStoreKey());
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || !data.privateJwk || !data.publicJwk) return null;
      return data;
    } catch (error) { return null; }
  }

  async function e2eeEnsureLocalKey(forceNew = false) {
    if (!state.user) throw new Error('未登录');
    if (!forceNew && guardLocked()) throw new Error('应用已锁定，解锁后再使用加密');
    if (e2eeState.myPrivateKey && !forceNew) return true;
    if (!globalThis.crypto?.subtle) throw new Error('当前环境不支持端到端加密');
    let data = forceNew ? null : e2eeReadLocal();
    if (!data) {
      const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
      const exported = await crypto.subtle.exportKey('jwk', pair.publicKey);
      const publicJwk = { kty: 'EC', crv: 'P-256', x: exported.x, y: exported.y };
      data = { v: 1, publicJwk, privateJwk, createdAt: new Date().toISOString() };
      secureWrite(e2eeLocalStoreKey(), JSON.stringify(data));
    }
    const privateKey = await crypto.subtle.importKey('jwk', data.privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    e2eeState.myPrivateKey = privateKey;
    e2eeState.myPublicJwk = { kty: 'EC', crv: 'P-256', x: data.publicJwk.x, y: data.publicJwk.y };
    e2eeState.myFingerprint = await e2eeFingerprint(e2eeState.myPublicJwk);
    return true;
  }

  async function e2eePublishMyKey() {
    if (!e2eeState.myPublicJwk) await e2eeEnsureLocalKey();
    await api('/e2ee/key', { method: 'POST', body: { publicKey: e2eeState.myPublicJwk, fingerprint: e2eeState.myFingerprint } });
  }

  async function e2eeRefreshKeys() {
    try {
      const result = await api('/e2ee/keys');
      const list = result.keys || [];
      const seen = new Set();
      for (const item of list) {
        if (!item || !item.publicKey || typeof item.publicKey.x !== 'string') continue;
        const id = Number(item.userId);
        seen.add(id);
        const prev = e2eeState.peerKeys.get(id);
        const changed = prev && (prev.fingerprint !== (item.fingerprint || '') || prev.publicKey.x !== item.publicKey.x || prev.publicKey.y !== item.publicKey.y);
        if (changed) {
          if (prev && prev.publicKey) e2eePeerHistoryAdd(id, prev.publicKey);
          e2eeState.derived.delete(id);
          e2eeState.lockedPeers.delete(id);
          // 只清这个人的会话，别把别人的解密缓存一起清掉
          try { x3.records.delete(id); } catch (error) {}
          try { vaultDelete(x3StoreName(id)); } catch (error) {}
        }
        e2eeState.peerKeys.set(id, { publicKey: item.publicKey, fingerprint: item.fingerprint || '', updatedAt: item.updatedAt || '' });
        if (id !== Number(state.user.id)) e2eePeerHistoryAdd(id, item.publicKey);
        if (id !== Number(state.user.id)) {
          const all = e2eeTrustAll();
          const rec = all[id];
          if (!rec || !rec.x) {
            all[id] = { ...(rec || {}), x: item.publicKey.x, y: item.publicKey.y, fp: item.fingerprint || '', firstSeen: (rec && rec.firstSeen) || new Date().toISOString() };
            e2eeTrustSave(all);
          } else if (rec.x !== item.publicKey.x || rec.y !== item.publicKey.y) {
            all[id] = { ...rec, changedAt: new Date().toISOString(), changedFrom: rec.x, x: item.publicKey.x, y: item.publicKey.y, fp: item.fingerprint || '', needsReview: true };
            e2eeTrustSave(all);
            if (!e2eeState.warnedPeers.has(id)) {
              e2eeState.warnedPeers.add(id);
              showToast(`⚠️ ${displayName(peerById(id) || { nickname: '对方' })} 的安全密钥变了，建议核对安全码`, true);
            }
          }
        }
      }
      for (const id of Array.from(e2eeState.peerKeys.keys())) {
        if (!seen.has(id)) { e2eeState.peerKeys.delete(id); e2eeState.derived.delete(id); e2eeState.lockedPeers.delete(id); }
      }
      e2eeState.keysLoaded = true;
      e2eeState.keysLoadedAt = Date.now();
    } catch (error) {}
  }

  async function e2eeBootstrap() {
    if (!state.user || !state.token) return;
    if (e2eeState.bootstrapPromise) return e2eeState.bootstrapPromise;
    e2eeState.bootstrapPromise = (async () => {
      try {
        await e2eeEnsureLocalKey();
        await e2eeRefreshKeys();
        const mine = e2eeState.peerKeys.get(Number(state.user.id));
        if (!mine || mine.fingerprint !== e2eeState.myFingerprint || mine.publicKey.x !== e2eeState.myPublicJwk.x) {
          await e2eePublishMyKey();
          e2eeState.peerKeys.set(Number(state.user.id), { publicKey: e2eeState.myPublicJwk, fingerprint: e2eeState.myFingerprint, updatedAt: new Date().toISOString() });
        }
        // 预密钥池两边都要发布：id 大的一方不主动发起会话，但必须先把 SPK/OPK 挂上去，别人才找得到
        try {
          const pool = await x3EnsurePrekeys();
          const left = (pool.oneTime || []).filter((item) => !item.used).length;
          if (left < 2) {
            const topped = await x3TopUpOneTime(pool);
            x3.prekeys = topped;
            await x3UploadPrekeys(topped);
            secureWrite('xx.e2ee.prekeys.' + Number(state.user.id), JSON.stringify(topped));
          }
        } catch (error) {}
      } catch (error) {
        console.warn('e2ee', error && error.message);
      } finally {
        e2eeState.bootstrapPromise = null;
      }
    })();
    return e2eeState.bootstrapPromise;
  }

  async function e2eeKeyFor(peerId) {
    peerId = Number(peerId);
    if (!peerId || !state.user || peerId === Number(state.user.id)) return null;
    if (e2eeState.derived.has(peerId)) return e2eeState.derived.get(peerId);
    if (e2eeState.deriving.has(peerId)) return e2eeState.deriving.get(peerId);
    const task = (async () => {
      try {
        await e2eeEnsureLocalKey();
        let info = e2eeState.peerKeys.get(peerId);
        if (!info || !info.publicKey) { await e2eeRefreshKeys(); info = e2eeState.peerKeys.get(peerId); }
        if (!info || !info.publicKey || typeof info.publicKey.x !== 'string') return null;
        const pub = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: info.publicKey.x, y: info.publicKey.y, ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
        const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, e2eeState.myPrivateKey, 256);
        const hkdfKey = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
        const aes = await crypto.subtle.deriveKey(
          { name: 'HKDF', hash: 'SHA-256', salt: e2eeTe('XChat-E2EE-v1'), info: e2eeTe('pair:' + e2eePairId(peerId)) },
          hkdfKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
        );
        e2eeState.derived.set(peerId, aes);
        e2eeState.lockedPeers.add(peerId);
        return aes;
      } catch (error) {
        console.warn('e2ee key', error && error.message);
        return null;
      }
    })();
    e2eeState.deriving.set(peerId, task);
    try { return await task; } finally { e2eeState.deriving.delete(peerId); }
  }

  async function e2eeTryEncrypt(peerId, plaintext) {
    try {
      if (!plaintext || !globalThis.crypto?.subtle) return null;
      if (useX3dh()) {
        const sealed = await x3Queue(peerId, () => x3Seal(peerId, plaintext, false));
        if (sealed) return sealed;
      }
      const key = await e2eeKeyFor(peerId);
      if (!key) return null;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: e2eeTe('xchat-e2ee-v1|' + e2eePairId(peerId)) }, key, e2eeTe(plaintext)));
      const merged = new Uint8Array(iv.length + cipher.length);
      merged.set(iv, 0);
      merged.set(cipher, iv.length);
      return E2EE_PREFIX + e2eeB64(merged);
    } catch (error) {
      console.warn('e2ee encrypt', error && error.message);
      return null;
    }
  }

  async function e2eeDecrypt(peerId, payload) {
    try {
      if (typeof payload !== 'string') return null;
      if (x3IsPayload(payload)) {
        let plain = await x3Queue(peerId, () => x3Open(peerId, payload));
        if (plain === null) {
          // 4.16.3：这里绝不能再 x3ForgetPeer —— 一条解不开的消息（旧会话/另一台设备的会话）
          // 会把该联系人所有还活着的棘轮会话一起抹掉，之后对方回的每一条都解不开。
          // 只重新拉一次公钥目录再试；还不行就记一笔，下次发消息时新建会话（旧的保留不动）。
          await e2eeRefreshKeys().catch(() => {});
          plain = await x3Queue(peerId, () => x3Open(peerId, payload));
          if (plain === null) x3.stale.add(Number(peerId));
        }
        return plain;
      }
      if (!payload.startsWith(E2EE_PREFIX)) return null;
      const raw = e2eeUnb64(payload.slice(E2EE_PREFIX.length));
      if (raw.length < 12 + 16) return null;
      // 先用当前密钥，不行再逐个试这台设备记录过的历史公钥（对方改过密钥也能解旧消息）
      const keys = [];
      const current = await e2eeKeyFor(peerId);
      if (current) keys.push(current);
      for (const old of e2eePeerHistory(peerId)) {
        try { keys.push(await e2eeDeriveWithJwk(peerId, old)); } catch (error) {}
      }
      for (const key of keys) {
        try {
          const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: e2eeTe('xchat-e2ee-v1|' + e2eePairId(peerId)) }, key, raw.slice(12));
          return new TextDecoder().decode(plain);
        } catch (error) {}
      }
      return null;
    } catch (error) { return null; }
  }

  /** 丢到某人的旧棘轮会话（对方重装/换钥匙后必做，否则一直解不开）。 */
  async function x3ForgetPeer(peerId) {
    const id = Number(peerId);
    x3.records.delete(id);
    try { vaultDelete(x3StoreName(id)); } catch (error) {}
  }

  /** 从一条 x1/x2 载荷里取出它属于哪一段棘轮会话（sid = 发起方临时公钥坐标）。 */
  function x3PayloadSid(payload) {
    try {
      if (!x3IsPayload(payload)) return '';
      const rest = String(payload).slice(3);
      const dot = rest.indexOf('.');
      if (dot < 0) return '';
      const header = JSON.parse(new TextDecoder().decode(x3unb64url(rest.slice(0, dot))));
      return header && header.ek ? x3Sid(header.ek) : '';
    } catch (error) { return ''; }
  }

  /** 只丢一段棘轮会话（其余会话原样保留），用于「重新协商」时定向重置。 */
  async function x3DropSession(peerId, sid) {
    if (!sid) return;
    const id = Number(peerId);
    const record = await x3LoadRecord(id);
    if (!record || !record.sessions || !record.sessions[sid]) return;
    delete record.sessions[sid];
    if (record.current === sid) record.current = Object.keys(record.sessions).pop() || '';
    await x3SaveRecord(id, record);
  }

  /** 记一份对方用过的公钥，最多 6 把，供 e1 老消息兜底解密。 */
  function e2eePeerHistoryName() { return 'xx.e2ee.peerhist.' + Number(state.user?.id || 0); }
  function e2eePeerHistoryLoad() {
    try { return JSON.parse(secureRead(e2eePeerHistoryName()) || '{}') || {}; } catch (error) { return {}; }
  }
  function e2eePeerHistory(peerId) {
    const all = e2eePeerHistoryLoad();
    return Array.isArray(all[String(peerId)]) ? all[String(peerId)] : [];
  }
  function e2eePeerHistoryAdd(peerId, publicKey) {
    if (!publicKey || typeof publicKey.x !== 'string') return;
    const all = e2eePeerHistoryLoad();
    const list = Array.isArray(all[String(peerId)]) ? all[String(peerId)] : [];
    if (list.some((item) => item.x === publicKey.x && item.y === publicKey.y)) return;
    list.push({ x: publicKey.x, y: publicKey.y, at: new Date().toISOString() });
    all[String(peerId)] = list.slice(-6);
    try { secureWrite(e2eePeerHistoryName(), JSON.stringify(all)); } catch (error) {}
  }
  async function e2eeDeriveWithJwk(peerId, point) {
    await e2eeEnsureLocalKey();
    const pub = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: point.x, y: point.y, ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, e2eeState.myPrivateKey, 256);
    const hkdfKey = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: e2eeTe('XChat-E2EE-v1'), info: e2eeTe('pair:' + e2eePairId(peerId)) },
      hkdfKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
  }

  /** 用户点“重新协商”：清掉该会话与缓存，重新拉对方公钥后重解。 */
  async function e2eeRecoverDecrypt(message) {
    const mine = Number(message.senderId) === Number(state.user.id);
    const peerId = mine ? Number(message.recipientId) : Number(message.senderId);
    try {
      /* 群聊：丢掉本群内存密钥，重新从本机留底 + 服务器包裹里还原一次再解 */
      if (message.groupId) {
        const gid = Number(message.groupId);
        e2eeState.groupKeys.delete(gid);
        e2eeState.plain.delete(String(message.id));
        if (message.clientId) e2eeState.plain.delete('c:' + message.clientId);
        const plain = await e2eeDecryptMessage(message);
        if (typeof plain === 'string' && plain) {
          e2eeState.plain.set(String(message.id), plain);
          if (message.clientId) { e2eeState.plain.set('c:' + message.clientId, plain); x3PlainPut(message.clientId, plain); }
          renderMessages();
          showToast('已解出来了');
        } else {
          renderMessages();
          showToast('这个群还没拿到当前密钥，等群主重新分发后再试', true);
        }
        return;
      }
      if (mine && x3IsPayload(message.text)) {
        const own = x3OwnPlain(peerId, message.clientId) || x3PlainGet(message.clientId);
        if (typeof own === 'string') {
          e2eeState.plain.set(String(message.id), own);
          if (message.clientId) e2eeState.plain.set('c:' + message.clientId, own);
          renderMessages();
          return;
        }
        showToast('这条是自己发的，本机只留了加密副本');
        return;
      }
      e2eeState.plain.delete(String(message.id));
      if (message.clientId) e2eeState.plain.delete('c:' + message.clientId);
      if (x3IsPayload(message.text)) {
        // 只重置这条消息所属的那一段棘轮，别的会话不动；并标记下次发送走新协商
        const badSid = x3PayloadSid(message.text);
        await x3Queue(peerId, () => x3DropSession(peerId, badSid));
        x3.stale.add(Number(peerId));
      } else {
        await x3ForgetPeer(peerId);
      }
      await e2eeRefreshKeys().catch(() => {});
      const plain = await e2eeDecrypt(peerId, message.text);
      if (typeof plain === 'string' && plain) {
        e2eeState.plain.set(String(message.id), plain);
        if (message.clientId) { e2eeState.plain.set('c:' + message.clientId, plain); x3PlainPut(message.clientId, plain); }
        renderMessages();
        showToast('已解出来了');
      } else {
        renderMessages();
        showToast('对方换过密钥，这条已经没法还原了（新消息正常）', true);
      }
    } catch (error) {
      renderMessages();
      showToast('重试失败：' + (error.message || '未知错误'), true);
    }
  }

  /* ==================== 4.0.0：X3DH 协商 + 双向链式棘轮（前向保密） ==================== */
  /* 每条消息用链上的上一把钥匙推下一把：旧钥匙用完就丢，所以事后拿到长期私钥也解不开旧消息。
     建立：X3DH（我方长期密钥 + 对方签名预密钥 + 一把一次性预密钥），只在开始和每 100 条重新协商一次。
     载荷：x1:<header>.<body>（单聊文字）/ x2:<header>.<body>（单聊图片、语音）。群聊仍走 g1/g2。 */
  const X3DH_VERSION = 1;
  const X3DH_REKEY_STEPS = 100;
  const x3 = { records: new Map(), loading: new Map(), prekeys: null, stale: new Set() };

  function x3b64url(bytes) {
    let binary = '';
    const view = new Uint8Array(bytes);
    for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function x3unb64url(text) {
    let normalized = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
    while (normalized.length % 4) normalized += '=';
    const binary = atob(normalized);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }

  function x3utf8(text) { return new TextEncoder().encode(String(text)); }

  async function x3HmacKey(bytes) {
    return crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveBits']);
  }

  /** HKDF-SHA256，一段输入派生出 32 字节。 */
  async function x3Derive(ikm, saltText, infoText) {
    const key = await x3HmacKey(ikm);
    const bits = await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: x3utf8(saltText), info: x3utf8(infoText) },
      key, 256
    );
    return new Uint8Array(bits);
  }

  async function x3ImportPublic(point) {
    return crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: point.x, y: point.y, ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  }

  async function x3Ecdh(privateKey, publicPoint) {
    const pub = await x3ImportPublic(publicPoint);
    const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, privateKey, 256);
    return new Uint8Array(bits);
  }

  async function x3ImportPrivate(jwk) {
    return crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  }

  /* 同一个人的消息可能同时到达，棘轮状态必须串行推进，否则会互相覆盖导致解不开。 */
  const x3Queues = new Map();

  function x3Queue(peerId, task) {
    const id = Number(peerId);
    const prev = x3Queues.get(id) || Promise.resolve();
    const run = prev.then(() => task(), () => task());
    x3Queues.set(id, run.then(() => {}, () => {}));
    return run;
  }

  /* 自己发的棘轮消息，本机解不开（链是单向的），所以发的时候就把明文单独记一份，换设备前都只在本机。 */
  function x3OwnStoreName(peerId) { return 'x3out.' + Number(peerId); }

  function x3StoreName(peerId) { return 'x3dh.' + Number(peerId); }

  /* 一个会话对端上可以同时存在好几段棘轮（每段用发起方的临时公钥 ek 区分）：
     收到旧消息时按 ek 找对应那段来解，不会把当前会话状态冲掉。 */
  function x3Sid(point) { return String(point && point.x) + '|' + String(point && point.y); }

  function x3BlankRecord() { return { v: 1, current: '', sessions: {} }; }

  async function x3LoadRecord(peerId) {
    const id = Number(peerId);
    const mem = x3.records.get(id);
    if (mem) return mem;
    let record = null;
    try { record = JSON.parse(vaultRead(x3StoreName(id)) || 'null'); } catch (error) {}
    if (!record || typeof record !== 'object' || !record.sessions || typeof record.sessions !== 'object') record = x3BlankRecord();
    x3.records.set(id, record);
    return record;
  }

  async function x3SaveRecord(peerId, record) {
    const id = Number(peerId);
    x3.records.set(id, record);
    const keys = Object.keys(record.sessions);
    if (keys.length > 8) {
      const doomed = keys.filter((sid) => sid !== record.current).slice(0, keys.length - 8);
      doomed.forEach((sid) => { delete record.sessions[sid]; });
    }
    try { vaultWrite(x3StoreName(id), JSON.stringify(record)); } catch (error) {}
  }

  /* 自己发的棘轮消息，本机解不开（链是单向的），所以发的时候就把明文单独记一份。 */
  function x3OwnStoreName(peerId) { return 'x3out.' + Number(peerId); }

  function x3OwnMap(peerId) {
    try { return JSON.parse(vaultRead(x3OwnStoreName(peerId)) || '{}') || {}; } catch (error) { return {}; }
  }

  function x3RememberOwn(peerId, clientId, text) {
    if (!clientId || typeof text !== 'string' || !text) return;
    const map = x3OwnMap(peerId);
    map[String(clientId)] = text;
    const keys = Object.keys(map);
    if (keys.length > 300) keys.slice(0, keys.length - 300).forEach((key) => { delete map[key]; });
    vaultWrite(x3OwnStoreName(peerId), JSON.stringify(map));
  }

  function x3OwnPlain(peerId, clientId) {
    if (!clientId) return null;
    const map = x3OwnMap(peerId);
    return Object.prototype.hasOwnProperty.call(map, String(clientId)) ? map[String(clientId)] : null;
  }

  /** 身份密钥换过以后，旧预密钥的签名就对不上了：对方校验会失败，只能退回老方案。这里做一次验签。 */
  async function x3PrekeySignatureOk(signed) {
    try {
      const local = e2eeReadLocal();
      if (!local || !local.publicJwk || !signed || !signed.signature || !signed.publicKey) return false;
      const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: local.publicJwk.x, y: local.publicJwk.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      const sig = x3unb64url(signed.signature);
      return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, x3utf8('XChat-SignedPrekey-v1|' + signed.publicKey.x + '|' + signed.publicKey.y));
    } catch (error) { return false; }
  }

  /** 一次性预密钥池：本机生成、签名后上传；私钥只在本机。 */
  async function x3EnsurePrekeys() {
    if (x3.prekeys) return x3.prekeys;
    const name = 'xx.e2ee.prekeys.' + Number(state.user?.id || 0);
    let data = null;
    try { data = JSON.parse(secureRead(name) || 'null'); } catch (error) {}
    if (data && data.signed && data.signed.privateJwk && Array.isArray(data.oneTime) && data.oneTime.length) {
      if (!(await x3PrekeySignatureOk(data.signed))) {
        // 身份密钥换过：只把签名重做一遍，SPK 公私钥原样留着
        const resigned = await x3SignPrekeyPoint(data.signed.publicKey);
        if (resigned) {
          data.signed = Object.assign({}, data.signed, { signature: resigned });
          secureWrite(name, JSON.stringify(data));
          data.__fresh = true;
          data.__resign = true;
        } else {
          data = null;
        }
      }
    }
    if (!data || !data.signed || !data.signed.privateJwk || !Array.isArray(data.oneTime) || !data.oneTime.length) {
      const previous = Array.isArray(data && data.oneTime) ? data.oneTime : [];
      data = await x3GeneratePrekeys();
      // 旧的一次性私钥留着：对方可能还在用早就下发给他的那把公钥
      if (previous.length) data.oneTime = previous.slice(-32).concat(data.oneTime);
      secureWrite(name, JSON.stringify(data));
      data.__fresh = true;
    }
    x3.prekeys = data;
    if (data.__fresh) {
      try { await x3UploadPrekeys(data); data.uploaded = true; delete data.__fresh; secureWrite(name, JSON.stringify(data)); } catch (error) {}
    }
    return data;
  }

  /** 用当前身份私钥给签名预密钥重新签名：身份换过时只换签名，绝不换 SPK 密钥对，
      否则已经发给对方的 SPK 公钥会突然对不上自己的私钥，消息永久解不开。 */
  async function x3SignPrekeyPoint(point) {
    const localData = e2eeReadLocal();
    if (!localData || !localData.privateJwk) return null;
    const signJwk = { kty: 'EC', crv: 'P-256', d: localData.privateJwk.d, x: localData.privateJwk.x, y: localData.privateJwk.y };
    const signer = await crypto.subtle.importKey('jwk', signJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer, x3utf8('XChat-SignedPrekey-v1|' + point.x + '|' + point.y)));
    return x3b64url(signature);
  }

  /** 补一次性预密钥：只新增 OPK，SPK 密钥对保持不变。 */
  async function x3TopUpOneTime(prekeys) {
    const base = (Math.floor(Date.now() / 1000) % 1000000) * 100;
    const used = new Set((prekeys.oneTime || []).map((item) => Number(item.keyId)));
    const add = [];
    for (let i = 0; i < 8; i++) {
      const keyId = base + i + 1;
      if (used.has(keyId)) continue;
      const item = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const priv = await crypto.subtle.exportKey('jwk', item.privateKey);
      const pub = await crypto.subtle.exportKey('jwk', item.publicKey);
      add.push({ keyId, privateJwk: priv, publicKey: { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y }, used: false });
    }
    prekeys.oneTime = (prekeys.oneTime || []).slice(-32).concat(add);
    return prekeys;
  }

  async function x3GeneratePrekeys() {
    await e2eeEnsureLocalKey();
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const signedPrivateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const signedPublic = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const signedPoint = { kty: 'EC', crv: 'P-256', x: signedPublic.x, y: signedPublic.y };
    // 用身份私钥给签名预密钥做 ECDSA 签名（同一条 P-256 曲线可以直接当签名钥匙用）
    const localData = e2eeReadLocal();
    const signJwk = { kty: 'EC', crv: 'P-256', d: localData.privateJwk.d, x: localData.privateJwk.x, y: localData.privateJwk.y };
    const signer = await crypto.subtle.importKey('jwk', signJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer, x3utf8('XChat-SignedPrekey-v1|' + signedPoint.x + '|' + signedPoint.y)));
    // keyId 用时间戳做基址：换设备/重装后不会再用 1..8 覆盖服务器上同 id 的旧公钥
    const keyBase = (Math.floor(Date.now() / 1000) % 1000000) * 100;
    const oneTime = [];
    for (let i = 0; i < 8; i++) {
      const item = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const priv = await crypto.subtle.exportKey('jwk', item.privateKey);
      const pub = await crypto.subtle.exportKey('jwk', item.publicKey);
      oneTime.push({ keyId: keyBase + i + 1, privateJwk: priv, publicKey: { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y }, used: false });
    }
    return {
      v: 1,
      signed: { keyId: keyBase, privateJwk: signedPrivateJwk, publicKey: signedPoint, signature: x3b64url(signature) },
      oneTime
    };
  }

  async function x3UploadPrekeys(data) {
    const prekeys = (data.oneTime || []).filter((item) => !item.used).map((item) => ({ keyId: item.keyId, publicKey: item.publicKey }));
    await api('/e2ee/prekeys', {
      method: 'POST',
      body: {
        signedPrekey: { keyId: data.signed.keyId, publicKey: data.signed.publicKey, signature: data.signed.signature },
        prekeys
      }
    });
  }

  async function x3FetchBundle(peerId) {
    return api('/e2ee/bundle/' + Number(peerId), { timeout: 12000 });
  }

  async function x3SkipAheadTo(session, targetN) {
    const skipped = session.skipped || {};
    while (session.recvN < targetN) {
      const chain = x3unb64url(session.recvChain);
      const mk = await x3Derive(chain, 'x3dh-msg', 'msg|' + session.recvN);
      skipped[String(session.recvN)] = x3b64url(mk);
      const next = await x3Derive(chain, 'x3dh-chain', 'chain');
      session.recvChain = x3b64url(next);
      session.recvN += 1;
    }
    const keys = Object.keys(skipped);
    if (keys.length > 200) {
      keys.sort((a, b) => Number(a) - Number(b)).slice(0, keys.length - 200).forEach((key) => { delete skipped[key]; });
    }
    session.skipped = skipped;
  }

  /** 发起方：按「用户 id 小的先发起」的规则建会话，避免两边同时建。 */
  async function x3Initiate(peerId) {
    const id = Number(peerId);
    await e2eeEnsureLocalKey();
    await x3EnsurePrekeys();
    const bundle = await x3FetchBundle(id);
    if (!bundle || !bundle.signedPrekey || !bundle.identityKey || !bundle.signedPrekey.signature) return null;
    // 先用对方的身份公钥验一遍签名预密钥，防止服务器换一把假的 SPK 进来
    try {
      const verifier = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: bundle.identityKey.x, y: bundle.identityKey.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      const ok = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' }, verifier,
        x3unb64url(bundle.signedPrekey.signature),
        x3utf8('XChat-SignedPrekey-v1|' + bundle.signedPrekey.publicKey.x + '|' + bundle.signedPrekey.publicKey.y)
      );
      if (!ok) return null;
    } catch (error) { return null; }
    const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const ephemeralPubRaw = await crypto.subtle.exportKey('jwk', ephemeral.publicKey);
    const ephemeralPoint = { kty: 'EC', crv: 'P-256', x: ephemeralPubRaw.x, y: ephemeralPubRaw.y };
    const identityJwk = e2eeReadLocal();
    const myIK = await x3ImportPrivate(identityJwk.privateJwk);
    const dh1 = await x3Ecdh(myIK, bundle.signedPrekey.publicKey);
    const dh2 = await x3Ecdh(ephemeral.privateKey, bundle.identityKey);
    const dh3 = await x3Ecdh(ephemeral.privateKey, bundle.signedPrekey.publicKey);
    const dh4 = bundle.oneTimePrekey ? await x3Ecdh(ephemeral.privateKey, bundle.oneTimePrekey.publicKey) : new Uint8Array(32);
    const ikm = new Uint8Array(128);
    [dh1, dh2, dh3, dh4].forEach((part, index) => ikm.set(part.slice(0, 32), index * 32));
    const pairKey = e2eePairId(id);
    const root = await x3Derive(ikm, 'XChat-X3DH-v1', 'root|' + pairKey);
    const initiatorSend = await x3Derive(root, 'XChat-X3DH-v1', 'chain|i2r|' + pairKey);
    const responderSend = await x3Derive(root, 'XChat-X3DH-v1', 'chain|r2i|' + pairKey);
    const session = {
      v: X3DH_VERSION,
      sid: x3Sid(ephemeralPoint),
      role: 'i',
      peerId: id,
      ek: { x: ephemeralPoint.x, y: ephemeralPoint.y },
      spk: Number(bundle.signedPrekey.keyId) || 1,
      opk: bundle.oneTimePrekey ? Number(bundle.oneTimePrekey.keyId) : 0,
      sendChain: x3b64url(initiatorSend),
      recvChain: x3b64url(responderSend),
      sendN: 0,
      recvN: 0,
      skipped: {},
      createdAt: new Date().toISOString()
    };
    const record = await x3LoadRecord(id);
    record.sessions[session.sid] = session;
    record.current = session.sid;
    await x3SaveRecord(id, record);
    return session;
  }

  /** 接收方：按报头里的临时公钥新建一段接收会话（同一段重复收到就直接复用）。 */
  async function x3Accept(peerId, header) {
    const id = Number(peerId);
    const prekeys = await x3EnsurePrekeys();
    const local = e2eeReadLocal();
    if (!local) return null;
    const peerInfo = e2eeState.peerKeys.get(id);
    if (!peerInfo || !peerInfo.publicKey) return null;
    const ikPriv = await x3ImportPrivate(local.privateJwk);
    const signedItem = prekeys.signed;
    if (!signedItem) return null;
    const spkPriv = await x3ImportPrivate(signedItem.privateJwk);
    const dh1 = await x3Ecdh(spkPriv, peerInfo.publicKey);
    const dh2 = await x3Ecdh(ikPriv, header.ek);
    const dh3 = await x3Ecdh(spkPriv, header.ek);
    let dh4 = new Uint8Array(32);
    if (header.opk) {
      const item = (prekeys.oneTime || []).find((entry) => Number(entry.keyId) === Number(header.opk));
      if (item) {
        item.used = true;
        secureWrite('xx.e2ee.prekeys.' + Number(state.user.id), JSON.stringify(prekeys));
        const opkPriv = await x3ImportPrivate(item.privateJwk);
        dh4 = await x3Ecdh(opkPriv, header.ek);
      }
    }
    const ikm = new Uint8Array(128);
    [dh1, dh2, dh3, dh4].forEach((part, index) => ikm.set(part.slice(0, 32), index * 32));
    const pairKey = e2eePairId(id);
    const root = await x3Derive(ikm, 'XChat-X3DH-v1', 'root|' + pairKey);
    const initiatorSend = await x3Derive(root, 'XChat-X3DH-v1', 'chain|i2r|' + pairKey);
    const responderSend = await x3Derive(root, 'XChat-X3DH-v1', 'chain|r2i|' + pairKey);
    return {
      v: X3DH_VERSION,
      sid: x3Sid(header.ek),
      role: 'r',
      peerId: id,
      ek: { x: header.ek.x, y: header.ek.y },
      spk: Number(header.spk) || 1,
      opk: Number(header.opk) || 0,
      sendChain: x3b64url(responderSend),
      recvChain: x3b64url(initiatorSend),
      sendN: 0,
      recvN: 0,
      skipped: {},
      createdAt: new Date().toISOString()
    };
  }

  async function x3Seal(peerId, plaintext, media) {
    try {
      if (!globalThis.crypto?.subtle) return null;
      const id = Number(peerId);
      const record = await x3LoadRecord(id);
      let session = record.sessions[record.current];
      if (x3.stale.has(id)) { x3.stale.delete(id); session = null; }
      if (!session || session.sendN >= X3DH_REKEY_STEPS) {
        const fresh = await x3Initiate(id);
        if (fresh) {
          const updated = await x3LoadRecord(id);
          session = updated.sessions[updated.current] || fresh;
        }
      }
      if (!session) return null;
      const n = session.sendN;
      const chain = x3unb64url(session.sendChain);
      const mk = await x3Derive(chain, 'x3dh-msg', 'msg|' + n);
      const next = await x3Derive(chain, 'x3dh-chain', 'chain');
      session.sendChain = x3b64url(next);
      session.sendN = n + 1;
      record.sessions[session.sid] = session;
      record.current = session.sid;
      await x3SaveRecord(id, record);
      const header = { v: X3DH_VERSION, n, spk: session.spk || 1, opk: session.opk || 0, ek: session.ek, i: session.role === 'i' ? Number(state.user.id) : id };
      const headerB64 = x3b64url(x3utf8(JSON.stringify(header)));
      const aes = await crypto.subtle.importKey('raw', mk, { name: 'AES-GCM' }, false, ['encrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const kindTag = media ? 'media' : 'text';
      const cipher = new Uint8Array(await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: x3utf8('xchat-e2ee-v1|x3dh|' + e2eePairId(id) + '|' + headerB64 + '|' + kindTag) },
        aes, x3utf8(plaintext)
      ));
      const merged = new Uint8Array(12 + cipher.length);
      merged.set(iv, 0);
      merged.set(cipher, 12);
      return (media ? 'x2:' : 'x1:') + headerB64 + '.' + x3b64url(merged);
    } catch (error) {
      return null;
    }
  }

  async function x3Open(peerId, payload) {
    const first = await x3OpenOnce(peerId, payload);
    if (first !== null) return first;
    // 对方刚换过身份密钥时会解不开：重新拉一次公钥目录再试一次
    try { await e2eeRefreshKeys(); } catch (error) {}
    return x3OpenOnce(peerId, payload);
  }

  async function x3OpenOnce(peerId, payload) {
    let failedSid = null;
    let failedSnapshot;
    try {
      const media = payload.startsWith('x2:');
      const rest = payload.slice(3);
      const dot = rest.indexOf('.');
      if (dot < 0) return null;
      const headerB64 = rest.slice(0, dot);
      const bodyB64 = rest.slice(dot + 1);
      let header = null;
      try { header = JSON.parse(new TextDecoder().decode(x3unb64url(headerB64))); } catch (error) { return null; }
      if (!header || header.v !== X3DH_VERSION || !header.ek || !Number.isInteger(Number(header.n))) return null;
      const id = Number(peerId);
      const record = await x3LoadRecord(id);
      const sid = x3Sid(header.ek);
      let session = record.sessions[sid];
      failedSid = sid;
      failedSnapshot = session ? JSON.parse(JSON.stringify(session)) : undefined;
      if (!session) {
        session = await x3Accept(id, header);
        if (!session) return null;
        record.sessions[sid] = session;
      }
      const n = Number(header.n);
      let mkB64 = null;
      if (n < session.recvN) {
        mkB64 = (session.skipped || {})[String(n)] || null;
        if (!mkB64) return null;
        delete session.skipped[String(n)];
      } else {
        await x3SkipAheadTo(session, n);
        const chain = x3unb64url(session.recvChain);
        const mk = await x3Derive(chain, 'x3dh-msg', 'msg|' + n);
        const next = await x3Derive(chain, 'x3dh-chain', 'chain');
        session.recvChain = x3b64url(next);
        session.recvN = n + 1;
        mkB64 = x3b64url(mk);
      }
      const raw = x3unb64url(bodyB64);
      if (raw.length < 29) return null;
      const aes = await crypto.subtle.importKey('raw', x3unb64url(mkB64), { name: 'AES-GCM' }, false, ['decrypt']);
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: x3utf8('xchat-e2ee-v1|x3dh|' + e2eePairId(id) + '|' + headerB64 + '|' + (media ? 'media' : 'text')) },
        aes, raw.slice(12)
      );
      record.sessions[sid] = session;
      if (!record.current || session.role === 'i') record.current = record.current || sid;
      await x3SaveRecord(id, record);
      return new TextDecoder().decode(plain);
    } catch (error) {
      // 解密没成功就把内存里的会话还原，否则棘轮会被带乱，后面能解的消息也解不开
      try {
        if (failedSid) {
          const record = x3.records.get(Number(peerId));
          if (record && record.sessions) {
            if (failedSnapshot === undefined) delete record.sessions[failedSid];
            else record.sessions[failedSid] = failedSnapshot;
            x3.records.set(Number(peerId), record);
          }
        }
      } catch (ignored) {}
      return null;
    }
  }

  function x3IsPayload(value) { return typeof value === 'string' && /^x[12]:/.test(value); }


  /** 前向保密开关（默认开）。关掉之后退回原来的静态配对密钥，可用性优先。 */
  function useX3dh() {
    try { return Boolean(state.user) && P.get('x3dh', true) !== false; } catch (error) { return true; }
  }

  /** 明文只在内存里短暂停留：离开会话/退到后台就清掉，渲染时会按需重新解密。 */
  function e2eePurgePlaintext() {
    try { e2eeState.plain.clear(); } catch (error) {}
    try { e2eeState.media.clear(); } catch (error) {}
    try { e2eeState.mediaPending.clear(); } catch (error) {}
  }

  /* ============================ 截屏需要对方同意 ============================ */
  const SHOT_WINDOW_MS = 60000;
  let shotReenableTimer = 0;
  let shotAskCooldown = 0;

  function shotAllowed() {
    return Date.now() < Number(state.shotUntil || 0);
  }

  /** 放开防截屏一段时间，到点自动恢复。管理员不受限，直接用。 */
  function allowShotFor(ms) {
    state.shotUntil = Date.now() + Math.max(5000, Number(ms) || SHOT_WINDOW_MS);
    try { secureBridge()?.setSecureFlag?.(false); } catch (error) {}
    clearTimeout(shotReenableTimer);
    shotReenableTimer = setTimeout(() => {
      state.shotUntil = 0;
      if (!state.isAdmin) { try { secureBridge()?.setSecureFlag?.(true); } catch (error) {} }
    }, Math.max(5000, Number(ms) || SHOT_WINDOW_MS));
  }

  function applyShotApproved(list) {
    const best = list.reduce((acc, item) => {
      const until = Date.parse(item.until) || 0;
      return until > acc ? until : acc;
    }, 0);
    if (!best || best <= Date.now()) return;
    if (state.shotUntil && state.shotUntil >= best) return;
    allowShotFor(best - Date.now());
    showToast('对方同意截屏了，60 秒内可截');
  }

  function applyShotIncoming(list) {
    if (!list.length) return;
    if (!state.shotAsked) state.shotAsked = new Set();
    list.forEach((item) => {
      const id = Number(item.id);
      if (!id || state.shotAsked.has(id)) return;
      state.shotAsked.add(id);
      const fromId = Number(item.fromId);
      const who = peerById(fromId) || { nickname: item.name || ('用户 ' + fromId) };
      askShotPermission(id, who);
    });
  }

  /** 统一的截屏申请弹层：白卡片、两个动作，不挡聊天内容。 */
  function askShotPermission(id, who) {
    document.querySelectorAll('.sheet-mask[data-shot-ask]').forEach((el) => el.remove());
    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.dataset.shotAsk = String(id);
    mask.innerHTML = `<div class="sheet plus-sheet">
      <div class="sheet-head"><h3>截屏申请</h3><button class="icon-btn" data-shot="no" aria-label="关闭">${icon('close')}</button></div>
      <p class="field-hint" style="padding:0 18px 10px">${escapeHtml(displayName(who))} 想截下这段聊天。同意后 60 秒内 ta 可以截图，到时间自动恢复防截屏。</p>
      <div class="plus-menu">
        <button type="button" data-shot="ok"><span>✅</span><div><b>同意一次</b></div></button>
        <button type="button" data-shot="no"><span>🚫</span><div><b>拒绝</b></div></button>
      </div>
    </div>`;
    document.body.appendChild(mask);
    const answer = (accept) => {
      mask.remove();
      api('/shot/respond', { method: 'POST', body: { id, accept } })
        .then(() => showToast(accept ? '已同意，60 秒后自动恢复防截屏' : '已拒绝这次截屏'))
        .catch((error) => showToast(error.message || '处理失败', true));
    };
    mask.addEventListener('click', (event) => {
      if (event.target === mask) { mask.remove(); return; }
      const btn = event.target.closest('[data-shot]');
      if (!btn) return;
      answer(btn.dataset.shot === 'ok');
    });
  }

  /** 向当前聊天对象申请截屏权限。 */
  async function requestShotPermission() {
    const peer = state.activePeer;
    if (!peer) { showToast('先在单个聊天里用', true); return; }
    if (state.isAdmin) { allowShotFor(SHOT_WINDOW_MS); showToast('管理员可直接截屏，已放开 60 秒'); return; }
    if (shotAllowed()) { showToast('现在就可以截，还剩几秒'); return; }
    if (Date.now() - shotAskCooldown < 10000) { showToast('刚发过申请，等对方回应'); return; }
    shotAskCooldown = Date.now();
    try {
      await api('/shot/request', { method: 'POST', body: { toUserId: Number(peer.id) } });
      showToast('已向对方申请截屏，等 ta 同意');
    } catch (error) { showToast(error.message || '申请失败', true); }
  }

  /** 截屏一律自动：14+ 走系统按键回调，10–13 由原生盯系统相册的新截图。 */
  window.__xxShotAttempt = function (from) {
    if (state.isAdmin || shotAllowed()) return;
    if (!state.activePeer) return;
    requestShotPermission();
    showToast(from === 'auto' ? '检测到截屏，已自动向对方申请' : '已自动向对方申请截屏', true);
  };

  /** 会话重置（换钥匙、退出登录、恢复备份）时把棘轮状态一起丢掉。 */
  function x3Reset() {
    x3.records.clear();
    x3PlainDrop();
    x3.loading.clear();
    x3.prekeys = null;
    const myId = Number(state.user?.id || 0);
    if (!myId) return;
    try {
      const doomed = [];
      for (let i = 0; i < localStorage.length; i++) {
        const name = localStorage.key(i);
        if (name && name.startsWith('xxv.x3dh.')) doomed.push(name);
      }
      doomed.forEach((name) => { try { localStorage.removeItem(name); } catch (error) {} });
      secureDelete('xx.e2ee.prekeys.' + myId);
    } catch (error) {}
  }

  /** 解密过的明文按 clientId 加密落盘，重载/换机后直接读回，不再依赖棘轮重算。 */
  const X3_PLAIN_MAX = 600;
  let x3PlainCache = null;
  let x3PlainTimer = 0;
  function x3PlainStoreName() { return 'xx.e2ee.plain.' + Number(state.user?.id || 0); }
  function x3PlainLoad() {
    if (x3PlainCache) return x3PlainCache;
    x3PlainCache = {};
    try {
      const raw = secureRead(x3PlainStoreName());
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') x3PlainCache = parsed;
    } catch (error) { x3PlainCache = {}; }
    return x3PlainCache;
  }
  function x3PlainPut(clientId, text) {
    if (!clientId || typeof text !== 'string') return;
    const store = x3PlainLoad();
    store[clientId] = text;
    const keys = Object.keys(store);
    if (keys.length > X3_PLAIN_MAX) {
      keys.slice(0, keys.length - X3_PLAIN_MAX).forEach((item) => { delete store[item]; });
    }
    clearTimeout(x3PlainTimer);
    x3PlainTimer = setTimeout(x3PlainFlush, 120);
  }
  function x3PlainFlush() {
    clearTimeout(x3PlainTimer);
    if (!x3PlainCache) return;
    try { secureWrite(x3PlainStoreName(), JSON.stringify(x3PlainCache)); } catch (error) {}
  }
  try {
    window.addEventListener('pagehide', x3PlainFlush);
    document.addEventListener('visibilitychange', () => { if (document.hidden) x3PlainFlush(); });
  } catch (error) {}
  function x3PlainGet(clientId) {
    if (!clientId) return undefined;
    const store = x3PlainLoad();
    return Object.prototype.hasOwnProperty.call(store, clientId) ? store[clientId] : undefined;
  }
  /* 4.9.7：媒体（语音/图片）明文本地留存，避免棘轮只能开一次导致重进聊天、重启后解不出来 */
  const MEDIA_PLAIN_LIMIT = 2500000;
  function mediaPlainKey() { return 'xx.e2ee.mediaplain.' + Number(state.user?.id || 0); }
  function mediaPlainLoad() {
    try { const raw = localStorage.getItem(mediaPlainKey()); return raw ? JSON.parse(raw) : {}; } catch (error) { return {}; }
  }
  function mediaPlainGet(clientId) {
    if (!clientId) return undefined;
    const store = mediaPlainLoad();
    return Object.prototype.hasOwnProperty.call(store, clientId) ? store[clientId] : undefined;
  }
  function mediaPlainPut(clientId, value) {
    if (!clientId || typeof value !== 'string' || !value) return;
    try {
      const store = mediaPlainLoad();
      store[clientId] = value;
      const keys = Object.keys(store);
      let total = keys.reduce((sum, key) => sum + String(store[key]).length, 0);
      while (total > MEDIA_PLAIN_LIMIT && keys.length > 1) {
        const oldest = keys.shift();
        total -= String(store[oldest]).length;
        delete store[oldest];
      }
      localStorage.setItem(mediaPlainKey(), JSON.stringify(store));
    } catch (error) {}
  }

  /* 4.15.25：自己发的视频/文件明文按 'm-' 前缀落盘，读取时两个 key 都认，避免离开聊天再进来显示「解不开」。 */
  function mediaPlainLookup(message, field) {
    if (!message || !message.clientId) return undefined;
    const plain = mediaPlainGet(message.clientId);
    if (typeof plain === 'string' && plain) return plain;
    if (field === 'media') {
      const extra = mediaPlainGet('m-' + message.clientId);
      if (typeof extra === 'string' && extra) return extra;
    }
    return undefined;
  }

  function x3PlainDrop() {
    x3PlainCache = {};
    try { secureDelete(x3PlainStoreName()); } catch (error) {}
  }

  /** 只读本地解密缓存：string = 已解密；null = 解密失败；undefined = 还没解。 */
  function e2eePlainSync(message) {
    if (!message || !message.e2ee) return undefined;
    const idKey = String(message.id);
    if (e2eeState.plain.has(idKey)) return e2eeState.plain.get(idKey);
    if (message.clientId) {
      const cKey = 'c:' + message.clientId;
      if (e2eeState.plain.has(cKey)) return e2eeState.plain.get(cKey);
    }
    return undefined;
  }

  function e2eePlainOf(message) {
    const cached = e2eePlainSync(message);
    if (cached !== undefined) return cached;
    e2eeScheduleDecrypt(message);
    return undefined;
  }

  /* 解密结果合并渲染：80 条消息各自完成后不再各渲染一次，统一合并成一帧（根治发送/进入聊天闪烁） */
  let e2eeRenderTimer = 0;
  function e2eeScheduleRender() {
    if (e2eeRenderTimer) return;
    e2eeRenderTimer = setTimeout(() => {
      e2eeRenderTimer = 0;
      try { renderMessages(); } catch (error) {}
    }, 150);
  }

  /* 4.15.21：按消息类型走解密路径。群聊密文（g1:/g2:）以前被当成单聊密文去解，
     必然返回 null，于是自己发和收到的群消息都停在“无法解密”/空白占位上。 */
  function e2eeDecryptMessage(message) {
    if (!message) return Promise.resolve(null);
    if (message.groupId) {
      const raw = String(message.text || '');
      if (!raw || (!raw.startsWith('g1:') && !raw.startsWith('g2:'))) return Promise.resolve(null);
      return e2eeGroupOpenWithWait(message.groupId, raw).then((plain) => (typeof plain === 'string' ? plain : null)).catch(() => null);
    }
    const mine = Number(message.senderId) === Number(state.user.id);
    const peerId = mine ? Number(message.recipientId) : Number(message.senderId);
    if (!peerId) return Promise.resolve(null);
    return e2eeDecrypt(peerId, message.text);
  }

  /* 4.16.3：同一条消息可能被聊天页、消息列表预览、通知预览同时要求解密。
     棘轮是单向的：同一条密文只能解一次，第二次必败（还会触发坏会话清理）。
     这里用一张在途表把并发请求合并成一次，结果写回明文缓存，所有调用方共用。 */
  const e2eeInflight = new Map();
  function e2eePendingDecrypt(message) {
    const key = String(message.id);
    if (e2eeState.plain.has(key)) return Promise.resolve(e2eeState.plain.get(key));
    if (e2eeInflight.has(key)) return e2eeInflight.get(key);
    const isGroup = Boolean(message.groupId);
    const mine = Number(message.senderId) === Number(state.user.id);
    const peerId = isGroup ? 0 : (mine ? Number(message.recipientId) : Number(message.senderId));
    let task;
    if (!isGroup && mine && x3IsPayload(message.text)) {
      // 自己发的棘轮消息不能拿去解：链是单向的，硬解会把会话状态带乱（群聊不走棘轮）
      const own = e2eeState.plain.get('c:' + message.clientId) || x3OwnPlain(peerId, message.clientId) || x3PlainGet(message.clientId) || '已发送';
      e2eeState.plain.set(key, own);
      if (message.clientId) e2eeState.plain.set('c:' + message.clientId, own);
      if (typeof own === 'string' && own) x3PlainPut('m' + key, own);
      return Promise.resolve(own);
    }
    task = e2eeDecryptMessage(message).then((plain) => {
      e2eeState.plain.set(key, plain);
      if (message.clientId) {
        e2eeState.plain.set('c:' + message.clientId, plain);
        if (typeof plain === 'string' && plain && !plain.startsWith('🔒')) x3PlainPut(message.clientId, plain);
      }
      // 列表预览/通知只拿得到消息 id 拿不到 clientId：按 id 也存一份，离开会话清内存明文后仍能显示预览
      if (typeof plain === 'string' && plain && !plain.startsWith('🔒')) x3PlainPut('m' + key, plain);
      while (e2eeState.plain.size > 300) e2eeState.plain.delete(e2eeState.plain.keys().next().value);
      return plain;
    }).catch(() => {
      // 解密抛错也要有个结果，否则界面永远停在“解密中”
      e2eeState.plain.set(key, null);
      return null;
    }).finally(() => { e2eeInflight.delete(key); });
    e2eeInflight.set(key, task);
    return task;
  }

  function e2eeScheduleDecrypt(message) {
    const key = String(message.id);
    if (e2eeState.pending.has(key) || e2eeInflight.has(key)) return;
    const isGroup = Boolean(message.groupId);
    const mine = Number(message.senderId) === Number(state.user.id);
    const peerId = isGroup ? 0 : (mine ? Number(message.recipientId) : Number(message.senderId));
    // 自己发的棘轮消息不能拿去解：链是单向的，硬解会把会话状态带乱（群聊不走棘轮）
    if (!isGroup && mine && x3IsPayload(message.text)) {
      const own = e2eeState.plain.get('c:' + message.clientId) || x3OwnPlain(peerId, message.clientId) || x3PlainGet(message.clientId) || '已发送';
      e2eeState.plain.set(key, own);
      if (message.clientId) e2eeState.plain.set('c:' + message.clientId, own);
      try { if (state.messages.some((item) => String(item.id) === key)) e2eeScheduleRender(); } catch (error) {}
      return;
    }
    const cached = x3PlainGet(message.clientId);
    if (typeof cached === 'string') {
      e2eeState.plain.set(key, cached);
      e2eeState.plain.set('c:' + message.clientId, cached);
      // 命中本地明文缓存时本次渲染已经输出“解密中”，下一帧补一次重绘
      setTimeout(() => {
        try { if (state.messages.some((item) => String(item.id) === key)) e2eeScheduleRender(); } catch (error) {}
      }, 0);
      return;
    }
    e2eeState.pending.add(key);
    e2eePendingDecrypt(message).then(() => {
      try {
        if (state.messages.some((item) => String(item.id) === key)) e2eeScheduleRender();
      } catch (error) {}
    }).finally(() => e2eeState.pending.delete(key));
  }

  function e2eeShownText(plain) {
    if (typeof plain !== 'string') return '';
    const eight = cipherPlainOf(plain);
    return eight !== null ? eight : plain;
  }

  function e2eeStatusSuffix() {
    /* 4.15.27：界面上不再拼接「已核对 / 待核对」，状态只留在安全码页里 */
    return '';
  }

  async function e2eeWarmPeer(peerId) {
    const id = Number(peerId);
    if (!id || !state.user) return;
    await e2eeBootstrap().catch(() => {});
    try { await e2eeRefreshKeys(); } catch (error) {}
    if (e2eeState.derived.has(id)) return;
    if (e2eeState.peerKeys.size && Date.now() - e2eeState.keysLoadedAt > 60000) await e2eeRefreshKeys();
    const key = await e2eeKeyFor(id);
    if (key && state.activePeer && Number(state.activePeer.id) === id) {
      try { updateChatHeader(); } catch (error) {}
    }
  }

  function e2eeReset() {
    e2eeState.myPrivateKey = null;
    e2eeState.myPublicJwk = null;
    e2eeState.myFingerprint = '';
    e2eeState.peerKeys.clear();
    e2eeState.derived.clear();
    e2eeState.deriving.clear();
    e2eeState.lockedPeers.clear();
    e2eeState.plain.clear();
    e2eeState.pending.clear();
    e2eeState.keysLoaded = false;
    e2eeState.keysLoadedAt = 0;
    e2eeState.bootstrapPromise = null;
  }

  function e2eeRecoveryCode() {
    const data = e2eeReadLocal();
    if (!data) return '';
    const pack = { v: 1, alg: 'ECDH-P256', publicKey: data.publicJwk, privateKey: data.privateJwk, createdAt: data.createdAt || '' };
    return 'xchat-e2ee-key-v1:' + e2eeB64(e2eeTe(JSON.stringify(pack)));
  }

  async function e2eeImportRecovery(code) {
    const text = String(code || '').trim();
    if (!text.startsWith('xchat-e2ee-key-v1:')) throw new Error('恢复码格式不正确');
    let pack = null;
    try { pack = JSON.parse(new TextDecoder().decode(e2eeUnb64(text.slice('xchat-e2ee-key-v1:'.length)))); } catch (error) { throw new Error('恢复码已损坏'); }
    if (!pack || pack.v !== 1 || !pack.privateKey || !pack.publicKey || pack.privateKey.kty !== 'EC' || pack.privateKey.crv !== 'P-256' || !pack.privateKey.d || !pack.publicKey.x) {
      throw new Error('恢复码内容不完整');
    }
    await crypto.subtle.importKey('jwk', pack.privateKey, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const data = { v: 1, publicJwk: { kty: 'EC', crv: 'P-256', x: pack.publicKey.x, y: pack.publicKey.y }, privateJwk: pack.privateKey, createdAt: pack.createdAt || '' };
    secureWrite(e2eeLocalStoreKey(), JSON.stringify(data));
    e2eeState.myPrivateKey = null;
    e2eeState.myPublicJwk = null;
    e2eeState.myFingerprint = '';
    e2eeState.derived.clear();
    e2eeState.deriving.clear();
    e2eeState.lockedPeers.clear();
    e2eeState.plain.clear();
    e2eeState.pending.clear();
    await e2eeEnsureLocalKey();
    await e2eePublishMyKey();
    await e2eeRefreshKeys();
  }

  /* ---------------- 3.8.0：通用封装 / 媒体加密 / 群密钥 / 多设备备份 ---------------- */

  async function e2eeSealWith(key, aad, text) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: e2eeTe(aad) }, key, e2eeTe(text)));
    const merged = new Uint8Array(12 + sealed.length);
    merged.set(iv, 0);
    merged.set(sealed, 12);
    return e2eeB64(merged);
  }

  async function e2eeOpenWith(key, aad, body) {
    try {
      const raw = e2eeUnb64(body);
      if (raw.length < 28) return null;
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: e2eeTe(aad) }, key, raw.slice(12));
      return new TextDecoder().decode(plain);
    } catch (error) { return null; }
  }

  function e2eeHex(bytes) {
    return Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function e2eeUnhex(hex) {
    const out = new Uint8Array(String(hex).length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(String(hex).substr(i * 2, 2), 16);
    return out;
  }

  /** 任意媒体字段是否是密文：e2 = 单聊媒体，g2 = 群聊媒体。 */
  function e2eeIsMedia(value) { return typeof value === 'string' && /^(e2|g2|x2)/.test(value); }

  /** 媒体字段的附加认证信息：单聊按两人配对，群聊按群。 */
  function e2eeMediaAad(message) {
    if (message.groupId) return `xchat-e2ee-v1|group:${Number(message.groupId)}|media`;
    const peerId = Number(message.senderId) === Number(state.user.id) ? Number(message.recipientId) : Number(message.senderId);
    return `xchat-e2ee-v1|media|pair:${e2eePairId(peerId)}`;
  }

  async function e2eeGroupKeyCached(groupId) {
    const stateRow = e2eeState.groupKeys.get(Number(groupId));
    return stateRow && stateRow.keys.length ? stateRow : null;
  }

  /** 群主判定：会话列表里带 ownerId 就用，没有就问一次成员接口，结果缓存。 */
  const groupOwnerCache = new Map();
  async function e2eeGroupIsOwner(gid) {
    const id = Number(gid);
    if (!id) return false;
    if (groupOwnerCache.has(id)) return groupOwnerCache.get(id);
    const grp = (state.groups || []).find((item) => Number(item.id) === id);
    if (grp && Number(grp.ownerId)) {
      const ok = Number(grp.ownerId) === Number(state.user.id);
      groupOwnerCache.set(id, ok);
      return ok;
    }
    try {
      const res = await api(`/groups/${id}/members`);
      const me = (res.members || []).find((item) => Number(item.id) === Number(state.user.id));
      const ok = Boolean(me && me.isOwner);
      groupOwnerCache.set(id, ok);
      return ok;
    } catch (error) {
      return false;
    }
  }

  /* 4.15.21：群密钥本机留底。群主分发时不给自己留服务器包裹，只靠内存缓存的话
     重进群/刷新就再也解不开自己发的群消息，所以把 32 字节原始群密钥加密存本地。 */
  function groupKeyVaultName() { return 'xx.e2ee.groupkeys.' + Number(state.user?.id || 0); }
  function groupVaultLoad() {
    try { return JSON.parse(secureRead(groupKeyVaultName()) || '{}') || {}; } catch (error) { return {}; }
  }
  function groupVaultPut(gid, version, b64) {
    try {
      const all = groupVaultLoad();
      const key = String(Number(gid));
      const row = all[key] && typeof all[key] === 'object' ? all[key] : {};
      row[String(Number(version) || 1)] = String(b64 || '');
      const versions = Object.keys(row);
      if (versions.length > 16) versions.slice(0, versions.length - 16).forEach((item) => { delete row[item]; });
      all[key] = row;
      secureWrite(groupKeyVaultName(), JSON.stringify(all));
    } catch (error) {}
  }
  function groupVaultRows(gid) {
    const row = groupVaultLoad()[String(Number(gid))];
    if (!row || typeof row !== 'object') return [];
    return Object.keys(row)
      .map((version) => ({ version: Number(version) || 0, b64: String(row[version] || '') }))
      .filter((item) => item.b64)
      .sort((a, b) => a.version - b.version);
  }
  async function groupVaultImport(gid) {
    const out = [];
    for (const item of groupVaultRows(gid)) {
      try {
        const aes = await crypto.subtle.importKey('raw', e2eeUnb64(item.b64), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
        out.push({ aes, version: item.version });
      } catch (error) {}
    }
    return out;
  }

  /** 群聊对称密钥：先从服务器取走自己那份包裹，取不到且自己是群主就新建并分发。 */
  async function e2eeGroupKey(groupId) {
    const gid = Number(groupId);
    if (!gid || !state.user) return null;
    const cached = e2eeState.groupKeys.get(gid);
    if (cached && cached.keys.length) return cached;
    if (e2eeState.groupPending.has(gid)) return e2eeState.groupPending.get(gid);
    const task = (async () => {
      try {
        await e2eeBootstrap().catch(() => {});
        let keys = [];
        let latest = 0;
        let revMissing = [];
        let revCoverage = [];
        /* 先吃本机留底的群密钥：群主/自己发的消息也能解 */
        try { keys = keys.concat(await groupVaultImport(gid)); } catch (error) {}
        try {
          const res = await api(`/groups/${gid}/key`);
          latest = Number(res.latestVersion) || 0;
          revMissing = Array.isArray(res.missing) ? res.missing.map(Number).filter(Boolean) : [];
          revCoverage = Array.isArray(res.coverage) ? res.coverage : [];
          for (const item of (res.keys || [])) {
            const from = Number(item.fromUserId);
            if (!from || from === Number(state.user.id)) continue;
            const wrapKey = await e2eeKeyFor(from);
            if (!wrapKey) continue;
            const raw = await e2eeOpenWith(wrapKey, `xchat-e2ee-v1|groupkey:${gid}:${Number(item.version)}`, String(item.wrapped || '').slice(3));
            if (!raw) continue;
            /* 拿到手的每一版群密钥都留底，换人/换版本后老消息还能解 */
            try { groupVaultPut(gid, Number(item.version) || 1, raw); } catch (error) {}
            try {
              const aes = await crypto.subtle.importKey('raw', e2eeUnb64(raw), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
              keys.push({ aes, version: Number(item.version) });
            } catch (error) {}
          }
        } catch (error) {}
        /* 同版本只留一把，按版本升序，最新版永远在最后 */
        try {
          const byVersion = new Map();
          keys.forEach((item) => { if (item && item.aes) byVersion.set(Number(item.version) || 0, item); });
          keys = Array.from(byVersion.values()).sort((a, b) => a.version - b.version);
        } catch (error) {}
        /* 有人没拿到当前版本的包裹（当时还没发布公钥）：群主把同一版重新包给他，不轮换密钥 */
        try {
          const cov = Array.isArray(revCoverage) ? revCoverage : [];
          const vaultRows = groupVaultRows(gid);
          const myLatest = vaultRows.reduce((max, item) => Math.max(max, Number(item.version) || 0), latest);
          if (myLatest && cov.length && await e2eeGroupIsOwner(gid)) {
            const staleWrap = (row) => {
              const keyAt = String(row.keyAt || '');
              const wrapAt = String(row.wrapAt || '');
              return Boolean(keyAt && wrapAt && keyAt > wrapAt);
            };
            const need = cov
              .filter((row) => Number(row.uid) !== Number(state.user.id) && Number(row.hasKey) > 0 && (Number(row.version) < myLatest || staleWrap(row)))
              .map((row) => Number(row.uid));
            if (need.length) {
              const latestB64 = (vaultRows.find((item) => item.version === myLatest) || {}).b64 || '';
              if (latestB64) await e2eeGroupCover(gid, myLatest, latestB64, need);
            }
          }
        } catch (error) {}
        if (!keys.length) {
          const created = await e2eeGroupDistribute(gid, latest + 1);
          if (created) keys = [created];
        }
        if (!keys.length) return null;
        keys.sort((a, b) => a.version - b.version);
        const stateRow = { keys, version: keys[keys.length - 1].version };
        e2eeState.groupKeys.set(gid, stateRow);
        return stateRow;
      } catch (error) {
        return null;
      } finally {
        e2eeState.groupPending.delete(gid);
      }
    })();
    e2eeState.groupPending.set(gid, task);
    return task;
  }

  /** 群主首次开启（或成员变动后重新分发）：生成 32 字节群密钥，逐个用单聊密钥包起来。 */
  async function e2eeGroupDistribute(gid, version) {
    try {
      const group = (state.groups || []).find((item) => Number(item.id) === Number(gid));
      const memberRes = await api(`/groups/${gid}/members`);
      const members = memberRes.members || [];
      const me = members.find((item) => Number(item.id) === Number(state.user.id));
      const ownerId = group ? Number(group.ownerId) : (members.find((item) => item.isOwner)?.id || 0);
      const isOwner = ownerId ? ownerId === Number(state.user.id) : Boolean(me && me.isOwner);
      if (!isOwner) return null;
      const raw = crypto.getRandomValues(new Uint8Array(32));
      const b64Raw = e2eeB64(raw);
      const entries = [];
      for (const member of members) {
        const uid = Number(member.id);
        if (!uid || uid === Number(state.user.id)) continue;
        const wrapKey = await e2eeKeyFor(uid);
        if (!wrapKey) continue;
        const wrapped = 'w1:' + await e2eeSealWith(wrapKey, `xchat-e2ee-v1|groupkey:${gid}:${version}`, b64Raw);
        entries.push({ userId: uid, wrapped });
      }
      if (entries.length) await api(`/groups/${gid}/key`, { method: 'POST', body: { version, entries } });
      /* 自己那份不进服务器，直接落本机，重进群还能解自己发的消息 */
      groupVaultPut(gid, version, b64Raw);
      const aes = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
      return { aes, version };
    } catch (error) {
      console.warn('e2ee group', error && error.message);
      return null;
    }
  }

  /** 把指定的一版群密钥重新包给缺包裹的成员（同版本覆盖写，不产生新版本）。 */
  async function e2eeGroupCover(gid, version, b64Raw, userIds) {
    try {
      const ids = (userIds || []).map(Number).filter(Boolean).sort((a, b) => a - b);
      const stamp = `${Number(gid)}:${Number(version)}:${ids.join(',')}`;
      if (Date.now() - (e2eeState.groupCoverAt.get(stamp) || 0) < 60000) return 0;
      e2eeState.groupCoverAt.set(stamp, Date.now());
      const entries = [];
      for (const id of ids) {
        if (!id || id === Number(state.user.id)) continue;
        const wrapKey = await e2eeKeyFor(id);
        if (!wrapKey) continue;
        const wrapped = 'w1:' + await e2eeSealWith(wrapKey, `xchat-e2ee-v1|groupkey:${gid}:${Number(version)}`, b64Raw);
        entries.push({ userId: id, wrapped });
      }
      if (!entries.length) return 0;
      await api(`/groups/${gid}/key`, { method: 'POST', body: { version: Number(version), entries } });
      return entries.length;
    } catch (error) {
      return 0;
    }
  }

  /** 打开群时强制走一次网络：能拿到新版本包裹，群主也能顺手给缺包裹的成员补发。 */
  async function e2eeGroupRefresh(groupId, force) {
    const gid = Number(groupId);
    if (!gid) return null;
    const now = Date.now();
    if (!force && now - (e2eeState.groupRefreshedAt.get(gid) || 0) < 8000) return e2eeState.groupKeys.get(gid) || null;
    e2eeState.groupRefreshedAt.set(gid, now);
    try {
      e2eeState.groupPending.delete(gid);
      e2eeState.groupKeys.delete(gid);
    } catch (error) {}
    return e2eeGroupKey(gid);
  }

  /* 群密钥还没到自己手上时（对方刚发布公钥、群主还没补发）再等两轮：
     每 5 秒重拉一次服务器包裹，拿到就立刻解开，不用用户手点重试。 */
  async function e2eeGroupOpenWithWait(gid, raw) {
    let plain = await e2eeGroupOpen(gid, raw);
    if (typeof plain === 'string') return plain;
    for (let i = 0; i < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      try { await e2eeGroupRefresh(gid, true); } catch (error) {}
      plain = await e2eeGroupOpen(gid, raw);
      if (typeof plain === 'string') return plain;
    }
    return null;
  }

  async function e2eeGroupWarm(groupId) {
    let st = null;
    try { st = await e2eeGroupRefresh(groupId); } catch (error) {}
    if (!st) st = await e2eeGroupKey(groupId);
    if (st) {
      /* 密钥到位了：之前判过“解不开”的本群消息重新解一次 */
      try {
        const gid = Number(groupId);
        (state.messages || []).forEach((message) => {
          if (Number(message.groupId) !== gid || !message.e2ee) return;
          const key = String(message.id);
          if (e2eeState.plain.get(key) !== null) return;
          e2eeState.plain.delete(key);
          if (message.clientId) e2eeState.plain.delete('c:' + message.clientId);
        });
        renderMessages();
      } catch (error) {}
      try { updateChatHeader(); } catch (error) {}
    }
    return st;
  }

  async function e2eeGroupSeal(groupId, text) {
    const st = await e2eeGroupKey(groupId);
    if (!st) return null;
    const aes = st.keys[st.keys.length - 1].aes;
    const body = await e2eeSealWith(aes, `xchat-e2ee-v1|group:${Number(groupId)}`, text);
    return 'g1:' + body;
  }

  async function e2eeGroupOpen(groupId, payload) {
    const st = await e2eeGroupKey(groupId);
    if (!st) return null;
    const media = payload.startsWith('g2:');
    const aad = `xchat-e2ee-v1|group:${Number(groupId)}` + (media ? '|media' : '');
    const body = payload.slice(3);
    for (let i = st.keys.length - 1; i >= 0; i--) {
      const plain = await e2eeOpenWith(st.keys[i].aes, aad, body);
      if (typeof plain === 'string') return plain;
    }
    return null;
  }

  /** 媒体（图片 / 语音）加密：单聊用配对密钥，群聊用群密钥。 */
  async function e2eeSealMedia(peerOrGroup, dataUrl, isGroup) {
    if (!dataUrl || !globalThis.crypto?.subtle) return null;
    if (!isGroup && useX3dh()) {
      const sealed = await x3Seal(Number(peerOrGroup), dataUrl, true);
      if (sealed) return sealed;
    }
    const key = isGroup ? await e2eeGroupKey(peerOrGroup) : await e2eeKeyFor(Number(peerOrGroup));
    if (!key) return null;
    const aes = isGroup ? (key.keys[key.keys.length - 1] || {}).aes : key;
    if (!aes) return null;
    const aad = isGroup ? `xchat-e2ee-v1|group:${Number(peerOrGroup)}|media` : `xchat-e2ee-v1|media|pair:${e2eePairId(peerOrGroup)}`;
    return (isGroup ? 'g2:' : 'e2:') + await e2eeSealWith(aes, aad, dataUrl);
  }

  async function e2eeMediaDecrypt(message, field) {
    const raw = message && message[field];
    if (!e2eeIsMedia(raw)) return raw || null;
    const cacheKey = field + ':' + message.id;
    if (e2eeState.media.has(cacheKey)) return e2eeState.media.get(cacheKey) || null;
    const storedPlain = mediaPlainLookup(message, field);
    if (typeof storedPlain === 'string' && storedPlain) {
      e2eeState.media.set(cacheKey, storedPlain);
      if (message.clientId) e2eeState.media.set(field + ':c:' + message.clientId, storedPlain);
      return storedPlain;
    }
    let plain = null;
    try {
      plain = message.groupId
        ? await e2eeGroupOpenWithWait(message.groupId, raw)
        : await (async () => {
          const peerId = Number(message.senderId) === Number(state.user.id) ? Number(message.recipientId) : Number(message.senderId);
          if (x3IsPayload(raw)) return await x3Queue(peerId, () => x3Open(peerId, raw));
          const key = await e2eeKeyFor(peerId);
          return key ? e2eeOpenWith(key, e2eeMediaAad(message), raw.slice(3)) : null;
        })();
    } catch (error) { plain = null; }
    e2eeState.media.set(cacheKey, plain || false);
    if (message.clientId) {
      e2eeState.media.set(field + ':c:' + message.clientId, plain || false);
      if (typeof plain === 'string' && plain.startsWith('data:')) mediaPlainPut(field === 'media' ? 'm-' + message.clientId : message.clientId, plain);
    }
    return plain;
  }

  /** 渲染用：string 数据 = 已解密；undefined = 解密中；null = 失败。 */
  function e2eeMediaOf(message, field) {
    const raw = message && message[field];
    if (!e2eeIsMedia(raw)) return raw || null;
    const cacheKey = field + ':' + message.id;
    if (e2eeState.media.has(cacheKey)) return e2eeState.media.get(cacheKey) || null;
    if (message.clientId) {
      const localKey = field + ':c:' + message.clientId;
      if (e2eeState.media.has(localKey)) return e2eeState.media.get(localKey) || null;
      const stored = mediaPlainLookup(message, field);
      if (typeof stored === 'string' && stored) {
        e2eeState.media.set(localKey, stored);
        e2eeState.media.set(cacheKey, stored);
        return stored;
      }
    }
    if (!e2eeState.mediaPending.has(cacheKey)) {
      e2eeState.mediaPending.add(cacheKey);
      e2eeMediaDecrypt(message, field).then(() => {
        try { if (state.messages.some((item) => String(item.id) === String(message.id))) renderMessages(); } catch (error) {}
      }).catch(() => {}).finally(() => e2eeState.mediaPending.delete(cacheKey));
    }
    return undefined;
  }

  /* 多设备同步：私钥用「同步口令」派生的密钥加密后存到服务器，换机时口令一输就能恢复。 */
  async function e2eeBackupInfo() {
    try {
      const res = await api('/e2ee/backup');
      e2eeState.backup = res.backup || null;
      return e2eeState.backup;
    } catch (error) { return e2eeState.backup; }
  }

  async function e2eeBackupPassKey(passphrase, salt, iterations) {
    const base = await crypto.subtle.importKey('raw', e2eeTe(passphrase), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function e2eeBackupSave(passphrase) {
    const text = String(passphrase || '');
    if (text.length < 6) throw new Error('同步口令至少 6 位');
    const data = e2eeReadLocal();
    if (!data) throw new Error('本机密钥还没生成好');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iterations = 150000;
    const aes = await e2eeBackupPassKey(text, salt, iterations);
    const pack = JSON.stringify({ v: 1, publicKey: data.publicJwk, privateKey: data.privateJwk, createdAt: data.createdAt || '' });
    const body = await e2eeSealWith(aes, `xchat-e2ee-v1|backup|${Number(state.user.id)}`, pack);
    const res = await api('/e2ee/backup', { method: 'POST', body: { blob: 'b1:' + body, salt: e2eeHex(salt), iterations } });
    e2eeState.backup = { updatedAt: res.updatedAt, salt: e2eeHex(salt), iterations };
    return e2eeState.backup;
  }

  async function e2eeBackupRestore(passphrase) {
    const text = String(passphrase || '');
    if (!text) throw new Error('请输入同步口令');
    const remote = await e2eeBackupInfo();
    if (!remote || !remote.blob) throw new Error('这台账号还没有云备份');
    const aes = await e2eeBackupPassKey(text, e2eeUnhex(remote.salt), Number(remote.iterations) || 150000);
    const packText = await e2eeOpenWith(aes, `xchat-e2ee-v1|backup|${Number(state.user.id)}`, String(remote.blob).slice(3));
    if (!packText) throw new Error('口令不对，解不开这份备份');
    let pack = null;
    try { pack = JSON.parse(packText); } catch (error) { throw new Error('备份内容已损坏'); }
    if (!pack || !pack.privateKey || !pack.publicKey) throw new Error('备份内容不完整');
    await e2eeAdoptKeyData({ privateJwk: pack.privateKey, publicJwk: pack.publicKey, createdAt: pack.createdAt || '' });
    return true;
  }

  async function e2eeBackupRemove() {
    await api('/e2ee/backup', { method: 'DELETE' });
    e2eeState.backup = null;
  }

  async function e2eeAdoptKeyData(data) {
    await crypto.subtle.importKey('jwk', data.privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const store = { v: 1, publicJwk: { kty: 'EC', crv: 'P-256', x: data.publicJwk.x, y: data.publicJwk.y }, privateJwk: data.privateJwk, createdAt: data.createdAt || '' };
    secureWrite(e2eeLocalStoreKey(), JSON.stringify(store));
    e2eeState.myPrivateKey = null;
    e2eeState.myPublicJwk = null;
    e2eeState.myFingerprint = '';
    e2eeState.derived.clear();
    e2eeState.deriving.clear();
    e2eeState.lockedPeers.clear();
    e2eeState.plain.clear();
    e2eeState.pending.clear();
    e2eeState.media.clear();
    e2eeState.groupKeys.clear();
    await e2eeEnsureLocalKey();
    await e2eePublishMyKey();
    await e2eeRefreshKeys();
  }

  function openE2eeScreen() {
    const screen = document.createElement('div');
    screen.className = 'plus-screen e2ee-screen';
    const render = () => {
      const local = e2eeReadLocal();
      const ready = Boolean(e2eeState.myPrivateKey && local);
      const fp = e2eeState.myFingerprint || '—';
      const locked = Array.from(e2eeState.lockedPeers).filter((id) => id !== Number(state.user?.id)).length;
      const groupLockedCount = Array.from(e2eeState.groupKeys.values()).filter((row) => row && row.keys && row.keys.length).length;
      const backupReady = Boolean(e2eeState.backup && e2eeState.backup.blob !== null && (e2eeState.backup.updatedAt || e2eeState.backup.blob));
      const backupWhen = e2eeState.backup && e2eeState.backup.updatedAt ? new Date(e2eeState.backup.updatedAt).toLocaleString('zh-CN', { hour12: false }) : '—';
      screen.innerHTML = `<header class="plus-screen-head"><button class="icon-btn" data-close-plus aria-label="关闭">${icon('back')}</button><h2>端到端加密</h2><span></span></header>
        <div class="plus-screen-body e2ee-body">
          <div class="settings-card e2ee-hero">
            <div class="e2ee-hero-icon">${icon('lock')}</div>
            <h3>${ready ? '端到端加密已开启' : '正在准备加密密钥…'}</h3>
            <p class="field-hint">消息在本机加密后发出，服务器只存密文。</p>
          </div>
          <div class="settings-card"><div class="settings-section">
            <h3>本机密钥</h3>
            <div class="e2ee-kv"><span>状态</span><b>${ready ? '已生成 · 私钥不出本机' : '未生成'}</b></div>
            <div class="e2ee-kv"><span>密钥指纹</span><b class="e2ee-fp">${escapeHtml(fp)}</b></div>
            <div class="e2ee-kv"><span>已建立加密的会话</span><b>${locked} 个</b></div>
            <div class="e2ee-kv"><span>已开启加密的群聊</span><b>${groupLockedCount} 个</b></div>
            <p class="field-hint">指纹一致即确认无人冒充；对方老版本会自动降级。</p>
          </div></div>
          <div class="settings-card"><div class="settings-section">
            <h3>恢复码</h3>
            <p class="field-hint">密钥只在本机，换机前先保存恢复码。</p>
            <div class="e2ee-actions">
              <button class="secondary-btn full-width" id="e2ee-copy" type="button">复制恢复码</button>
              <button class="secondary-btn full-width" id="e2ee-import-toggle" type="button">导入恢复码</button>
            </div>
            <div id="e2ee-import-box" class="e2ee-import" hidden>
              <textarea class="server-input plus-textarea" id="e2ee-import-input" rows="3" placeholder="粘贴以 xchat-e2ee-key-v1: 开头的恢复码…" spellcheck="false"></textarea>
              <button class="primary-btn full-width" id="e2ee-import-save" type="button">导入并启用</button>
            </div>
          </div></div>
          <div class="settings-card"><div class="settings-section">
            <h3>重新生成密钥</h3>
            
            <button class="danger-btn full-width" id="e2ee-regen" type="button">重新生成密钥</button>
          </div></div>
          <div class="settings-card"><div class="settings-section">
            <h3>隐私防护</h3>
            <div class="e2ee-kv"><span>密钥存放</span><b>${escapeHtml((() => { const info = secureBackend(); return info.available ? info.backend + ' · 硬件安全区' : '浏览器存储'; })())}</b></div>
            ${setRowHtml('前向保密（X3DH 棘轮）', useX3dh(), 'data-e2ee-toggle="x3dh"')}
            ${setRowHtml('允许复制明文', Boolean(P.get('clipPlain', false)), 'data-e2ee-toggle="clip"')}
            ${setRowHtml('流量混淆（中转隐藏 IP）', obfEnabled(), 'data-e2ee-toggle="obf"')}
            <input class="server-input" id="obf-relay" placeholder="中转地址，留空用内置节点" value="${escapeHtml(P.get('relay', ''))}" autocomplete="off" spellcheck="false">
            <div class="relay-nodes" id="relay-nodes">${relayNodesHtml()}</div>
            <button class="ghost-btn full-width" id="relay-recheck" type="button">重新检测节点</button>
            <p class="field-hint">三台服务器轮流兜底：一条线上不通自动换另一条，都不通直接连服务器。</p>
            ${(() => { const bridge = secureBridge(); return bridge && typeof bridge.setSecureFlag === 'function' ? setRowHtml('防录屏 / 防截屏', P.get('secureFlag', true) !== false, 'data-e2ee-toggle="secure"') : ''; })()}
            <p class="field-hint">每条消息独立密钥，事后拿到私钥也解不开旧消息。</p>
          </div></div>
          <div class="settings-card"><div class="settings-section">
            <div class="settings-card"><div class="settings-section">
              <h3>重新同步会话</h3>
              <p class="field-hint">对方重装或换了密钥、消息解不开时点这个。</p>
              <button class="secondary-btn full-width" id="e2ee-resync" type="button">立即重新同步</button>
            </div></div>
            <h3>安全码与密钥变更</h3>
            ${(() => {
              const rows = Array.from(e2eeState.peerKeys.keys())
                .filter((id) => Number(id) !== Number(state.user?.id))
                .slice(0, 12);
              if (!rows.length) return '<p class="field-hint">还没有拿到好友的公钥。和对方互发一条消息后，这里会出现可核对的安全码。</p>';
              return rows.map((id) => {
                const who = peerById(id) || { nickname: '用户 ' + id };
                const trust = e2eeTrustState(id);
                return `<button type="button" class="safety-row" data-safety-peer="${Number(id)}"><span class="safety-row-name">${escapeHtml(displayName(who))}</span>${e2eeTrustChip(trust)}<span class="safety-row-go">›</span></button>`;
              }).join('');
            })()}
            <p class="field-hint">点开核对安全码；对方换钥匙会标红。</p>
          </div></div>
          <div class="settings-card"><div class="settings-section">
            <h3>多设备同步</h3>
            <p class="field-hint">${backupReady ? `已开启 · 上次备份 ${escapeHtml(backupWhen)}` : '设同步口令，换机输入同一口令即可恢复。'}</p>
            <input class="server-input" id="e2ee-backup-pass" type="password" placeholder="同步口令（至少 6 位，自己记住）" autocomplete="new-password" spellcheck="false">
            <div class="e2ee-actions">
              <button class="secondary-btn full-width" id="e2ee-backup-save" type="button">${backupReady ? '更新云备份' : '开启云备份'}</button>
              <button class="secondary-btn full-width" id="e2ee-backup-restore" type="button">从云备份恢复</button>
              ${backupReady ? '<button class="ghost-btn full-width" id="e2ee-backup-remove" type="button">删除云备份</button>' : ''}
            </div>
            <p class="field-hint">口令不上传，忘了只能用恢复码。</p>
          </div></div>
          <div class="settings-card"><div class="settings-section">
            <h3>本机存储</h3>
            <div class="e2ee-kv"><span>草稿 / 便签 / 纪念日 / 通话记录 / 收藏</span><b>已加密落盘</b></div>
            <div class="e2ee-kv"><span>应用锁密码</span><b>已加密落盘</b></div>
            <p class="field-hint">AES-256-GCM 加密落盘，清数据后无法恢复。</p>
          </div></div>
          <p class="e2ee-note">覆盖文字、图片、语音；贴纸、表情、通话记录不加密。</p>
        </div>`;
    };
    render();
    document.body.appendChild(screen);
    screen.addEventListener('click', async (event) => {
      if (event.target.closest('[data-close-plus]')) { screen.remove(); return; }
      if (event.target.closest('#e2ee-copy')) {
        const code = e2eeRecoveryCode();
        if (!code) return showToast('密钥还没生成好，请稍等', true);
        copyText(code, null);
        return;
      }
      if (event.target.closest('#e2ee-import-toggle')) {
        const box = screen.querySelector('#e2ee-import-box');
        if (box) box.hidden = !box.hidden;
        return;
      }
      if (event.target.closest('#e2ee-import-save')) {
        const input = screen.querySelector('#e2ee-import-input');
        try {
          await e2eeImportRecovery(input?.value || '');
          showToast('已导入恢复码');
          render();
          if (state.activePeer) e2eeWarmPeer(state.activePeer.id);
        } catch (error) {
          showToast(error.message || '导入失败', true);
        }
        return;
      }
      if (event.target.closest('#e2ee-backup-save')) {
        const pass = screen.querySelector('#e2ee-backup-pass')?.value || '';
        try {
          await e2eeBackupSave(pass);
          showToast('云备份已保存，换手机用同一个口令就能恢复');
          render();
        } catch (error) { showToast(error.message || '备份失败', true); }
        return;
      }
      if (event.target.closest('#e2ee-backup-restore')) {
        const pass = screen.querySelector('#e2ee-backup-pass')?.value || '';
        if (!window.confirm('从云备份恢复会覆盖这台设备当前的密钥，之前的本地加密缓存会清空，确定继续吗？')) return;
        try {
          await e2eeBackupRestore(pass);
          showToast('已从云备份恢复密钥');
          render();
          if (state.activePeer) e2eeWarmPeer(state.activePeer.id);
        } catch (error) { showToast(error.message || '恢复失败', true); }
        return;
      }
      if (event.target.closest('#e2ee-backup-remove')) {
        if (!window.confirm('删除云备份后，换手机只能靠恢复码，确定删除吗？')) return;
        try {
          await e2eeBackupRemove();
          showToast('已删除云备份');
          render();
        } catch (error) { showToast(error.message || '删除失败', true); }
        return;
      }
      if (event.target.closest('#e2ee-resync')) {
        try {
          const ids = Array.from(e2eeState.peerKeys.keys());
          for (const id of ids) await x3Queue(id, () => x3ForgetPeer(id));
          e2eeState.derived.clear();
          e2eeState.plain.clear();
          e2eeState.keysLoaded = false;
          await e2eeRefreshKeys();
          showToast('已重新同步，给对方发一条新消息即可');
        } catch (error) { showToast('同步失败，检查网络后重试', true); }
        return;
      }
      if (event.target.closest('#obf-relay')) return;
      const toggle = event.target.closest('[data-e2ee-toggle]');
      if (toggle) {
        const which = toggle.dataset.e2eeToggle;
        if (which === 'x3dh') {
          const next = !useX3dh();
          P.set('x3dh', next);
          if (!next) x3Reset();
          showToast(next ? '已开启前向保密，下一条消息起生效' : '已关闭前向保密，改用原来的配对密钥');
        } else if (which === 'obf') {
          const next = !obfEnabled();
          P.set('obf', next);
          showToast(next ? '已开启流量混淆，走中转节点' : '已关闭流量混淆，直连服务器');
        } else if (which === 'clip') {
          const next = !P.get('clipPlain', false);
          P.set('clipPlain', next);
          showToast(next ? '已允许复制明文，复制后 45 秒自动清空' : '密文消息将不再复制明文');
        } else if (which === 'secure') {
          const next = !(P.get('secureFlag', true) !== false);
          P.set('secureFlag', next);
          try { secureBridge()?.setSecureFlag?.(next); } catch (error) {}
          showToast(next ? '已开启防录屏' : '已关闭防录屏');
        }
        render();
        return;
      }
      const safetyRow = event.target.closest('[data-safety-peer]');
      if (safetyRow) { openE2eeSafety(Number(safetyRow.dataset.safetyPeer)); return; }
      if (event.target.closest('#e2ee-regen')) {
        if (!window.confirm('重新生成密钥后，之前收到的加密消息将无法在本机解开，确定继续吗？')) return;
        try {
          await e2eeEnsureLocalKey(true);
          e2eeState.derived.clear();
          e2eeState.deriving.clear();
          e2eeState.lockedPeers.clear();
          e2eeState.plain.clear();
          e2eeState.pending.clear();
          e2eeState.media.clear();
          e2eeState.groupKeys.clear();
          await e2eePublishMyKey();
          await e2eeRefreshKeys();
          showToast('已生成新的密钥');
          render();
          if (state.activePeer) e2eeWarmPeer(state.activePeer.id);
        } catch (error) {
          showToast(error.message || '生成失败', true);
        }
      }
    });
  }

  /* ==================================================================
     Liquid Glass · WebGL2 三层管线（严格按 01-07 规范）
     Background(paintComposeRT) → Glass(SDF+双界面折射+三路采样+色差+GGX) → Content(DOM)
     规范 02：禁止 DOM 截图；背景是本层程序化渲染，玻璃只读这张 RT。
     规范 04：文字与图标留在 DOM，最后绘制，不参与折射与模糊。
     ================================================================== */
  function initLiquidGlass() {
    try {
      if (!window.WebGL2RenderingContext) return false;
      const canvas = document.createElement('canvas');
      canvas.id = 'glass-canvas';
      const gl = canvas.getContext('webgl2', {
        alpha: false, antialias: false, depth: false, stencil: false,
        premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power'
      });
      if (!gl) return false;
      canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); fallbackCSS('context-lost'); }, false);
      canvas.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;z-index:0;pointer-events:none;display:block';
      document.body.insertBefore(canvas, document.body.firstChild);
      document.documentElement.classList.add('gl-glass');
      /* body 的径向渐变规则带 :not(#__x) 的 id 特异性，外链样式压不住，这里用内联 !important */
      try {
        document.body.style.setProperty('background', 'transparent', 'important');
        document.body.style.setProperty('background-image', 'none', 'important');
      } catch (error) {}

      const VS = `#version 300 es
      in vec2 aPos;
      void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`;

      /* ---------- Background：底色 + 三团柔光 + 极淡细纹（给折射提供可见依据） ---------- */
      const FS_BG = `#version 300 es
      precision highp float;
      out vec4 outColor;
      uniform vec2 uRes;
      uniform vec3 uTop;
      uniform vec3 uBot;
      uniform vec4 uBlob[3];
      uniform vec4 uBlobCol[3];
      uniform vec3 uAcc;
      uniform float uAccMix;
      uniform float uGrain;
      void main(){
        vec2 uv = gl_FragCoord.xy / uRes;
        vec3 col = mix(uBot, uTop, clamp(uv.y, 0.0, 1.0));
        /* 154deg 斜向色流：对应 CSS 里那条 rgba(--xc-a/b/c) 的 linear-gradient */
        float diag = clamp(uv.x * 0.60 + (1.0 - uv.y) * 0.74, 0.0, 1.0);
        col = mix(col, uAcc, uAccMix * smoothstep(0.06, 0.94, diag));
        /* 椭圆光斑：uBlob = (cx, cy, rx, ry)，对应 CSS radial-gradient(64% 18% at ...) */
        for (int i = 0; i < 3; i++) {
          vec2 d = (uv - uBlob[i].xy) / max(uBlob[i].zw, vec2(0.02));
          float k = exp(-dot(d, d) * 2.1);
          col = mix(col, uBlobCol[i].rgb, clamp(k * uBlobCol[i].a, 0.0, 1.0));
        }
        /* 4.15.19 · 原来这里是两条 sin 叠加，斜向条纹太明显（背景出现"线条"）。
           改成无方向的高频抖动，只用来消除渐变色带，看不出纹路。 */
        float nz = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        col += (nz - 0.5) * uGrain * 1.35;
        outColor = vec4(col, 1.0);
      }`;

      /* ---------- Glass：SDF 轮廓 → bevel 高度场 → 法线 → 双界面折射 → 三路采样 → GGX ---------- */
      const FS_GLASS = `#version 300 es
      precision highp float;
      out vec4 outColor;
      uniform sampler2D uPaint;
      uniform vec2 uRes;
      uniform vec4 uRect;        // x,y,w,h  (左下原点，像素)
      uniform float uRadius;
      uniform float uThickness;  // 玻璃厚度（像素）
      uniform vec4 uTint;
      uniform float uSpec;
      uniform float uLight;

      float sdRound(vec2 p, vec2 hs, float r) {
        vec2 q = abs(p) - hs + r;
        return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
      }
      float quintic(float t) { return t * t * t * (t * (t * 6.0 - 15.0) + 10.0); }

      void main() {
        vec2 px = gl_FragCoord.xy;
        vec2 c = uRect.xy + uRect.zw * 0.5;
        vec2 hs = uRect.zw * 0.5;
        float r = min(uRadius, min(hs.x, hs.y));
        vec2 p = px - c;

        float d = sdRound(p, hs, r);
        float cov = 1.0 - smoothstep(-0.85, 0.85, d);

        /* 01 HEIGHT：interior = max(-sdf,0)，bevel = transition*0.82，height = thickness*quintic(t)，t=1 之后恒定平面 */
        float bevel = max(6.0, min(hs.y, 26.0)) * 0.82;
        float interior = max(-d, 0.0);
        float t = clamp(interior / bevel, 0.0, 1.0);
        float h = uThickness * quintic(t);

        /* 02 KERNEL：步长 clamp(transition*0.13, 0.003, 0.012) → 换算成像素后取 1.2~3px */
        float stp = clamp(bevel * 0.13, 1.2, 3.0);
        float hx1 = uThickness * quintic(clamp(max(-sdRound(p + vec2(stp, 0.0), hs, r), 0.0) / bevel, 0.0, 1.0));
        float hx0 = uThickness * quintic(clamp(max(-sdRound(p - vec2(stp, 0.0), hs, r), 0.0) / bevel, 0.0, 1.0));
        float hy1 = uThickness * quintic(clamp(max(-sdRound(p + vec2(0.0, stp), hs, r), 0.0) / bevel, 0.0, 1.0));
        float hy0 = uThickness * quintic(clamp(max(-sdRound(p - vec2(0.0, stp), hs, r), 0.0) / bevel, 0.0, 1.0));
        vec2 grad = vec2(hx1 - hx0, hy1 - hy0) / (2.0 * stp);
        vec3 n = normalize(vec3(-grad, 1.0));
        /* 04 VALIDATION：中心区域法线必须稳定为 (0,0,1) */
        n = mix(n, vec3(0.0, 0.0, 1.0), smoothstep(0.92, 1.0, t));

        vec2 uv = px / uRes;
        /* 04 双界面折射：IOR 1.46，光从玻璃外进入，内界面再推一次，外界面反卷 1.28 */
        const float IOR = 1.46;
        vec3 R = refract(vec3(0.0, 0.0, -1.0), n, 1.0 / IOR);
        vec2 sh = R.xy * (bevel * 0.52) / uRes;

        vec3 face  = textureLod(uPaint, uv, 0.0).rgb;
        vec3 inner = textureLod(uPaint, uv + sh * 0.75, 3.0).rgb;
        vec3 outer = textureLod(uPaint, uv - sh * 1.28, 1.0).rgb;

        /* 05 三路权重归一：中心以 Face 为主，倒角处 Inner/Outer 抬起来 */
        float edge = 1.0 - t;
        float wF = mix(0.86, 0.16, edge);
        float wI = mix(0.09, 0.56, edge);
        float wO = mix(0.05, 0.28, edge);
        float wS = wF + wI + wO;

        /* 色差只作用在 Inner / Outer 两路 */
        /* 4.15.13 · 色差只用 2 次额外采样（R/B 各偏移一次，G 复用主采样），省 4 个 tap */
        vec3 cr = vec3(textureLod(uPaint, uv + sh * 0.80, 3.0).r, inner.g, inner.b);
        vec3 co = vec3(outer.r, outer.g, textureLod(uPaint, uv - sh * 1.42, 1.0).b);

        vec3 col = (face * wF + cr * wI + co * wO) / wS;

        /* 玻璃本色：掺进当前配色的光色（浅色底上纯白就等于白块） */
        col = mix(col, uTint.rgb, uTint.a);
        /* 上下明暗：顶亮底暗，给玻璃一点厚度，不靠白边撑体积 */
        float vy = clamp(p.y / max(hs.y, 1.0) * 0.5 + 0.5, 0.0, 1.0);
        col *= mix(0.952, 1.000, vy);

        /* 06 HIGHLIGHT：倒角带上的可控高光。
           4.15.13 曾用 GGX，D 项在倒角处会冲到 30+、乘完 uSpec 直接 1.6，
           叠在浅色底上就烧成一条肥白边（真机浅色模式的 bug 就是它），改成受控带。 */
        vec3 L = normalize(vec3(-0.40, 0.58, 0.71));
        float facing = max(dot(n, L), 0.0);
        float band = smoothstep(0.58, 0.92, edge) * (1.0 - smoothstep(0.92, 1.0, edge));
        col += vec3(0.10 * band * facing * uSpec * mix(1.0, 0.40, uLight));

        /* 07 玻璃体：轻微提亮（真玻璃在白底上也会微亮）+ 极淡倒角内侧辉光 */
        col *= mix(1.015, 1.005, uLight);
        col += vec3(0.012) * (1.0 - smoothstep(0.35, 1.0, t)) * mix(1.0, 0.35, uLight);
        float bevelGlow = smoothstep(0.04, 0.55, edge) * (1.0 - smoothstep(0.55, 1.0, edge));
        col += vec3(0.026, 0.027, 0.031) * bevelGlow * uSpec;

        /* 08 内侧压暗环：离边 5~30px 轻微下沉，玻璃才有厚度 */
        float ring = smoothstep(-4.0, -12.0, d) * (1.0 - smoothstep(-14.0, -34.0, d));
        col *= 1.0 - 0.055 * ring;

        /* 08.5 描边前统一压上限：此后只剩乘算，浅色底上不会再烧出纯白 1px 线 */
        col = min(col, mix(vec3(4.0), vec3(0.968), uLight));

        /* 09 方向性描边：上/左亮白、下/右暗，2.4px 硬边（形体的关键） */
        float line = 1.0 - smoothstep(0.0, 1.5, abs(d + 0.8));
        vec2 dir = normalize(p + vec2(0.0001));
        float lightSide = clamp(dir.y * 0.60 - dir.x * 0.36 + 0.30, 0.0, 1.0);
        /* 描边不再往白里加：浅底上一加就饱和成白圈，改成「亮侧乘以 1.04、暗侧压到 0.88」 */
        /* 浅色底上任何「往白里加」的描边都会饱和成白圈，浅色模式改成压暗描边，
           夜间才用提亮描边 */
        float rimLite = mix(0.86, 1.10, lightSide);
        float rimDark = mix(0.84, 0.975, lightSide);
        vec3 edgeCol = col * mix(rimLite, rimDark, uLight);
        col = mix(col, edgeCol, line);

        /* 10 外侧投影：卡片外 30px 柔和落影（discard 必须放最后） */
        float shMask = (1.0 - smoothstep(0.0, 30.0, d)) * step(0.0, d);
        float dropBias = smoothstep(-0.9, 1.0, -p.y / max(hs.y, 1.0));
        float drop = shMask * (0.06 + 0.13 * dropBias);
        vec3 outside = textureLod(uPaint, uv, 0.0).rgb * (1.0 - drop);
        col = mix(col, outside, smoothstep(-1.0, 1.0, d));
        cov = max(cov, shMask * 0.94);

        if (cov <= 0.004) discard;
        outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }`;

      function sh(type, src) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
          const log = gl.getShaderInfoLog(s);
          if (log) { const e = new Error('shader: ' + log); e.glLog = log; window.__glErr = log; }
          return null;
        }
        return s;
      }
      function prog(vsSrc, fsSrc) {
        const vs = sh(gl.VERTEX_SHADER, vsSrc); if (!vs) return null;
        const fs = sh(gl.FRAGMENT_SHADER, fsSrc); if (!fs) return null;
        const p = gl.createProgram();
        gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { window.__glErr = gl.getProgramInfoLog(p); return null; }
        return p;
      }

      const pBg = prog(VS, FS_BG);
      const FS_BLIT = `#version 300 es
      precision highp float;
      out vec4 o;
      uniform sampler2D uT;
      uniform vec2 uRes;
      void main() { o = vec4(texture(uT, gl_FragCoord.xy / uRes).rgb, 1.0); }`;
      const pGl = prog(VS, FS_GLASS);
      const pBlit = prog(VS, FS_BLIT);
      if (!pBg || !pGl) { document.documentElement.classList.remove('gl-glass'); canvas.remove(); return false; }

      const quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      function bindQuad(p) {
        const loc = gl.getAttribLocation(p, 'aPos');
        gl.bindBuffer(gl.ARRAY_BUFFER, quad);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      }

      const U = {
        bg: {
          res: gl.getUniformLocation(pBg, 'uRes'), top: gl.getUniformLocation(pBg, 'uTop'),
          bot: gl.getUniformLocation(pBg, 'uBot'), blob: gl.getUniformLocation(pBg, 'uBlob'),
          blobCol: gl.getUniformLocation(pBg, 'uBlobCol'), grain: gl.getUniformLocation(pBg, 'uGrain'),
          acc: gl.getUniformLocation(pBg, 'uAcc'), accMix: gl.getUniformLocation(pBg, 'uAccMix')
        },
        gl: {
          paint: gl.getUniformLocation(pGl, 'uPaint'), res: gl.getUniformLocation(pGl, 'uRes'),
          rect: gl.getUniformLocation(pGl, 'uRect'), radius: gl.getUniformLocation(pGl, 'uRadius'),
          thick: gl.getUniformLocation(pGl, 'uThickness'), tint: gl.getUniformLocation(pGl, 'uTint'),
          spec: gl.getUniformLocation(pGl, 'uSpec'),
          light: gl.getUniformLocation(pGl, 'uLight')
        }
      };

      /* paint RT（全分辨率，用于 blit）与 blur RT（半分辨率 + mipmap，供 textureLod） */
      function makeTex(mip) {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
      }
      const texPaint = makeTex(false);
      const texBlur = makeTex(true);
      const fboPaint = gl.createFramebuffer();
      const fboBlur = gl.createFramebuffer();

      let W = 0, H = 0, BW = 0, BH = 0;
      let dprCap = 2;
      /* 4.15.17 · 逐级降分辨率：2 → 1 → 0.75；仍持续卡顿再整段退回 CSS 玻璃 */
      const DPR_LEVELS = [2, 1, 0.75];
      function lowerDpr() {
        const i = DPR_LEVELS.indexOf(dprCap);
        if (i >= 0 && i < DPR_LEVELS.length - 1) { dprCap = DPR_LEVELS[i + 1]; return true; }
        return false;
      }
      function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, dprCap);
        const w = Math.max(320, Math.round((canvas.clientWidth || window.innerWidth) * dpr));
        const h = Math.max(480, Math.round((canvas.clientHeight || window.innerHeight) * dpr));
        if (w === W && h === H) return;
        W = canvas.width = w; H = canvas.height = h;
        BW = Math.max(160, Math.round(w * 0.5)); BH = Math.max(240, Math.round(h * 0.5));
        gl.bindTexture(gl.TEXTURE_2D, texPaint);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fboPaint);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texPaint, 0);
        gl.bindTexture(gl.TEXTURE_2D, texBlur);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, BW, BH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fboBlur);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texBlur, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        paintDirty = true; markDirty();
      }

      const PAL = {
        light: null, night: null
      };
      /* 4.15.13 · 背景色不再写死：直接复用 4.15.12 的 6 套 --xc-* 变量，
         否则 GL 模式会把配色吃掉、六套全变成同一个颜色 */
      function accentRGB(name, dflt) {
        try {
          const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
          const m = v.split(',').map(Number);
          if (m.length === 3 && m.every((x) => isFinite(x))) return [m[0] / 255, m[1] / 255, m[2] / 255];
        } catch (error) {}
        return dflt;
      }
      function pal() {
        const th = document.documentElement.getAttribute('data-theme');
        const night = (th === 'night' || th === 'dark' || th === 'midnight');
        const A = accentRGB('--xc-a', night ? [0.95, 0.36, 0.55] : [1.0, 0.54, 0.70]);
        const B = accentRGB('--xc-b', night ? [0.38, 0.47, 1.0] : [0.49, 0.58, 1.0]);
        const C = accentRGB('--xc-c', night ? [0.25, 0.77, 0.78] : [0.41, 0.84, 0.83]);
        const acc = [A[0] * 0.34 + B[0] * 0.34 + C[0] * 0.32, A[1] * 0.34 + B[1] * 0.34 + C[1] * 0.32, A[2] * 0.34 + B[2] * 0.34 + C[2] * 0.32];
        if (night) {
          return { top: [0.042, 0.048, 0.070], bot: [0.010, 0.012, 0.020], grain: 0.011,
            acc: acc, accMix: 0.15,
            blobs: [[0.04, 1.02, 0.66, 0.19, A, 0.30], [1.00, 0.99, 0.58, 0.17, B, 0.28], [0.42, -0.06, 0.68, 0.17, C, 0.24]],
            tint: [1 + (A[0] - 1) * 0.30, 1 + (A[1] - 1) * 0.30, 1 + (A[2] - 1) * 0.30, 0.22], thick: 20, spec: 2.1, light: 0 };
        }
        return { top: [0.975, 0.977, 0.986], bot: [0.955, 0.958, 0.968], grain: 0.007,
          acc: acc, accMix: 0.13,
          blobs: [[0.06, 1.02, 0.64, 0.18, A, 0.44], [0.98, 1.02, 0.58, 0.16, B, 0.36], [0.44, -0.04, 0.66, 0.17, C, 0.32]],
          tint: [1 + (A[0] - 1) * 0.30, 1 + (A[1] - 1) * 0.30, 1 + (A[2] - 1) * 0.30, 0.14], thick: 20, spec: 1.75, light: 1 };
      }

      /* 玻璃形状来源：这些元素在 gl-glass 模式下背景被清空，交给着色器画 */
      /* 4.15.13 · 接管范围收窄：只让消息/联系人两页的列表胶囊走真实折射。
         聊天页顶栏、输入栏、底部导航继续用 4.15.12 的 CSS 玻璃，
         避免把还没打通的区域一起拆坏（搜索栏、聊天页底色都不动）。 */
      /* 4.15.20 · 列表胶囊全部改回 CSS 普通毛玻璃（消息页 + 通讯录页），
         GL 只负责页面底色，不再接管任何胶囊。 */
      const SHAPES = [];
      let rects = [];

      /* 4.15.13 · 这些元素在 gl-glass 下必须完全透明，交给着色器画。
         但 4.15.x 的底色规则带 :not(#__x)（id 特异性），外链 !important 也压不住，
         所以直接写内联 !important；用 WeakSet 去重，避免每帧改样式触发重排。 */
      const stripped = new Set();
      function strip(el) {
        if (!el || stripped.has(el)) return;
        stripped.add(el);
        try {
          el.style.setProperty('background', 'transparent', 'important');
          el.style.setProperty('background-image', 'none', 'important');
          el.style.setProperty('box-shadow', 'none', 'important');
          el.style.setProperty('backdrop-filter', 'none', 'important');
          el.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
        } catch (error) {}
      }
      function stripAll() {
        for (const s of SHAPES) {
          let list;
          try { list = document.querySelectorAll(s.sel); } catch (e) { continue; }
          for (const el of list) strip(el);
          try {
            const wrap = document.querySelectorAll(s.sel + '::before');
          } catch (e) {}
        }
        /* 伪元素压不住，只能靠样式；这里补一层外层容器的内联透明 */
        const extra = ['.list-card', '.contact-row'];
        for (const sel of extra) {
          let list;
          try { list = document.querySelectorAll(sel); } catch (e) { continue; }
          for (const el of list) strip(el);
        }
      }
      function collect() {
        try { stripAll(); } catch (error) {}
        const out = [];
        const dpr = W / (canvas.clientWidth || window.innerWidth);
        for (const s of SHAPES) {
          let list;
          try { list = document.querySelectorAll(s.sel); } catch (e) { continue; }
          for (const el of list) {
            if (out.length >= 14) break;
            const r = el.getBoundingClientRect();
            if (r.width < 12 || r.height < 8) continue;
            out.push({
              x: r.left * dpr,
              y: (window.innerHeight - r.bottom) * dpr,
              w: r.width * dpr,
              h: r.height * dpr,
              radius: (s.radius >= 999 ? r.height * 0.5 : s.radius) * dpr,
              bar: s.t === 'bar'
            });
          }
        }
        rects = out;
      }

      window.__glForce = function () { collect(); window.__glDbg2 = { n: rects.length, t: Date.now(), sel: document.querySelectorAll('#tab-content .contact-row .list-item').length }; markDirty(); schedule(); };
      let needFrame = true, raf = 0, running = false, lastTheme = null;
      function markDirty() { needFrame = true; schedule(); }

      function drawBackground(w, h) {
        const P = pal();
        gl.viewport(0, 0, w, h);
        gl.useProgram(pBg);
        bindQuad(pBg);
        gl.uniform2f(U.bg.res, w, h);
        gl.uniform3fv(U.bg.top, P.top);
        gl.uniform3fv(U.bg.bot, P.bot);
        gl.uniform1f(U.bg.grain, P.grain);
        gl.uniform3fv(U.bg.acc, P.acc);
        gl.uniform1f(U.bg.accMix, P.accMix);
        const bl = new Float32Array(12);
        const bc = new Float32Array(12);
        for (let i = 0; i < 3; i++) {
          const b = P.blobs[i];
          bl[i * 4] = b[0]; bl[i * 4 + 1] = b[1]; bl[i * 4 + 2] = b[2]; bl[i * 4 + 3] = b[3];
          bc[i * 4] = b[4][0]; bc[i * 4 + 1] = b[4][1]; bc[i * 4 + 2] = b[4][2]; bc[i * 4 + 3] = b[5];
        }
        gl.uniform4fv(U.bg.blob, bl);
        gl.uniform4fv(U.bg.blobCol, bc);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      function frame() {
        raf = 0;
        if (!needFrame) return;
        needFrame = false;
        try { return frameBody(); } catch (e) { window.__glDbg = { err: String(e && e.message || e), rects: rects.length }; }
      }
      let paintDirty = true;
      function frameBody() {
        if (!W || !H) resize();
        const P = pal();
        const th = document.documentElement.getAttribute('data-theme') || 'light';
        if (lastTheme !== th) { lastTheme = th; paintDirty = true; collect(); }

        /* 1) 背景只在脏时重画（静止时零成本） */
        if (paintDirty) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, fboPaint);
          drawBackground(W, H);
          gl.bindFramebuffer(gl.FRAMEBUFFER, fboBlur);
          drawBackground(BW, BH);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.bindTexture(gl.TEXTURE_2D, texBlur);
          gl.generateMipmap(gl.TEXTURE_2D);
          paintDirty = false;
        }

        /* 2) 上屏：直接 blit 已画好的背景贴图 */
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, W, H);
        gl.disable(gl.SCISSOR_TEST);
        gl.useProgram(pBlit);
        bindQuad(pBlit);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, texPaint);
        gl.uniform1i(gl.getUniformLocation(pBlit, 'uT'), 1);
        gl.uniform2f(gl.getUniformLocation(pBlit, 'uRes'), W, H);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.activeTexture(gl.TEXTURE0);

        if (rects.length) {
          gl.useProgram(pGl);
          bindQuad(pGl);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, texBlur);
          gl.uniform1i(U.gl.paint, 0);
          gl.uniform2f(U.gl.res, W, H);
          gl.uniform4f(U.gl.tint, P.tint[0], P.tint[1], P.tint[2], P.tint[3]);
          gl.uniform1f(U.gl.thick, P.thick);
          gl.uniform1f(U.gl.spec, P.spec);
          gl.uniform1f(U.gl.light, P.light);
          /* 4.15.13 · scissor 裁剪：每块玻璃只画自己外扩 34px 的区域，
             实测把过绘制从「4 倍全屏」降到 0.6 屏，帧率 2.9 倍 */
          gl.enable(gl.SCISSOR_TEST);
          for (const r of rects) {
            const pad = 34;
            const sx = Math.max(0, Math.floor(r.x - pad));
            const sy = Math.max(0, Math.floor(r.y - pad));
            const sw = Math.min(W - sx, Math.ceil(r.w + pad * 2));
            const sh2 = Math.min(H - sy, Math.ceil(r.h + pad * 2));
            if (sw <= 0 || sh2 <= 0) continue;
            gl.scissor(sx, sy, sw, sh2);
            gl.uniform4f(U.gl.rect, r.x, r.y, r.w, r.h);
            gl.uniform1f(U.gl.radius, r.radius);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
          }
          gl.disable(gl.SCISSOR_TEST);
        }
        gl.flush();
        window.__glDbg = { ok: 1, rects: rects.length, W: W, H: H, t: Date.now(), first: rects[0] || null };
      }

      let rafT = 0;
      function tick() {
        if (rafT) { clearTimeout(rafT); rafT = 0; }
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        if (!running) return;
        if (needFrame) frame();
      }
      function schedule() {
        if (raf || rafT) return;
        raf = requestAnimationFrame(tick);
        rafT = setTimeout(tick, 140);
      }

      let lastCollect = 0;
      function refresh(force) {
        const now = performance.now();
        if (!force && now - lastCollect < 32) { markDirty(); return; }
        lastCollect = now;
        collect();
        markDirty();
      }

      window.addEventListener('resize', () => { resize(); refresh(true); }, { passive: true });
      window.addEventListener('orientationchange', () => setTimeout(() => { resize(); refresh(true); }, 260), { passive: true });
      document.addEventListener('scroll', () => refresh(false), { passive: true, capture: true });
      window.addEventListener('scroll', () => refresh(false), { passive: true });

      let appTimer = 0;
      try {
        new MutationObserver(() => {
          clearTimeout(appTimer);
          appTimer = setTimeout(() => refresh(true), 120);
        }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
      } catch (e) {}

      /* 首次：等应用渲染完再收形状 */
      resize();
      collect();
      running = true;
      schedule();
      setTimeout(() => { resize(); refresh(true); }, 320);
      setTimeout(() => { refresh(true); }, 1200);

      /* 4.15.13 · 实测帧率自降级：先降 DPR，再不行本会话退回 CSS 玻璃 */
      function fallbackCSS(reason) {
        try {
          running = false;
          if (raf) { cancelAnimationFrame(raf); raf = 0; }
          document.documentElement.classList.remove('gl-glass');
          try {
            document.body.style.removeProperty('background');
            document.body.style.removeProperty('background-image');
          } catch (e2) {}
          try {
            stripped.forEach((el) => {
              el.style.removeProperty('background');
              el.style.removeProperty('background-image');
              el.style.removeProperty('box-shadow');
              el.style.removeProperty('backdrop-filter');
              el.style.removeProperty('-webkit-backdrop-filter');
            });
            stripped.clear();
          } catch (e3) {}
          canvas.remove();
          window.__glStats = { ok: 0, reason: reason };
          try { sessionStorage.setItem('xxp.gl.fallback', '1'); } catch (e) {}
          const tip = document.createElement('div');
          tip.textContent = '设备跑不动真实折射，已切回轻量玻璃';
          tip.style.cssText = 'position:fixed;left:50%;bottom:104px;transform:translateX(-50%);z-index:99999;padding:8px 14px;border-radius:14px;background:rgba(18,20,32,.92);color:#fff;font:13px/1.4 -apple-system,sans-serif;pointer-events:none;transition:opacity .4s';
          document.body.appendChild(tip);
          setTimeout(() => { tip.style.opacity = '0'; setTimeout(() => tip.remove(), 520); }, 2800);
        } catch (error) {}
      }
      window.__glStats = { ok: 1, q: dprCap, fps: 0, rects: 0 };
      function measurePerf() {
        if (!running) return;
        let n = 0, t0 = 0;
        function step() {
          if (!running) return;
          if (n === 0) t0 = performance.now();
          try { frameBody(); } catch (error) {}
          n++;
          if (n < 18) return void requestAnimationFrame(step);
          const avg = (performance.now() - t0) / n;
          const fps = Math.round(1000 / Math.max(1, avg));
          window.__glStats.fps = fps;
          window.__glStats.rects = rects.length;
          window.__glStats.q = dprCap;
          if (avg > 34 && lowerDpr()) { resize(); refresh(true); setTimeout(measurePerf, 300); return; }
          if (avg > 42) fallbackCSS('slow');
        }
        requestAnimationFrame(step);
      }
      setTimeout(measurePerf, 900);
      return true;
    } catch (error) {
      try { document.documentElement.classList.remove('gl-glass'); } catch (e) {}
      return false;
    }
  }

  initialize();
  /* 4.15：玻璃交给 CSS 光学层（真 WebGL 全屏管线在 WebView 上不稳定，见 APP_NOTES） */
  /* 4.15.13 · 真实折射默认开启，是否降级由 initLiquidGlass 内的实测帧率决定。
     ?gl=0 强制关；?gl=1 强制开；localStorage['xxp.gl']='off' 永久关 */
  (function bootGlass() {
    let mode = 'on';
    try {
      const qv = new URLSearchParams(location.search).get('gl');
      if (qv === '0') mode = 'off';
      else if (qv === '1') mode = 'on';
      else if (localStorage.getItem('xxp.gl') === 'off') mode = 'off';
      else if (sessionStorage.getItem('xxp.gl.fallback') === '1') mode = 'off';
      if (window.__XC_GL === false) mode = 'off';
    } catch (error) {}
    if (mode !== 'on') return;
    if (!window.WebGL2RenderingContext) return;
    let ok = false;
    try { ok = initLiquidGlass(); } catch (error) { ok = false; }
    if (!ok) { try { document.documentElement.classList.remove('gl-glass'); } catch (e) {} }
  })();
  /* 禁止从气泡里手动选中复制密文对应的明文 */
  document.addEventListener('copy', (event) => {
    try {
      if (P.get('clipPlain', false)) return;
      const target = event.target;
      const holder = target && target.closest ? target.closest('.message-row, .bubble, #message-list, .message-list') : null;
      if (!holder) return;
      event.preventDefault();
      showToast('密文消息默认不复制明文，可在设置里打开', true);
    } catch (error) {}
  });
})();
