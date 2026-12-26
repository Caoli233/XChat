/* ADM 管理控制台 —— 只依赖原生 fetch，所有请求都带管理员 token */
(function () {
  'use strict';

  let API = (function () { try { return localStorage.getItem('adm.server') || location.origin; } catch (error) { return location.origin; } })();
  const TOKEN_KEY = 'adm.token';
  const state = {
    token: '',
    me: null,
    overview: null,
    users: [],
    userQuery: '',
    contentTab: 'messages',
    msgQuery: '',
    msgFilter: '',
    msgOffset: 0,
    msgTotal: 0,
    groups: [],
    moments: [],
    guestbook: [],
    announcements: [],
    requests: [],
    storage: null,
    logs: []
  };

  /* ---------------- 外观：与 XChat 共用 light / night ---------------- */
  const THEME_KEY = 'adm.theme';
  const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function preferredTheme() {
    let saved = '';
    try { saved = localStorage.getItem(THEME_KEY) || ''; } catch (error) {}
    if (saved === 'night' || saved === 'light') return saved;
    return darkQuery && darkQuery.matches ? 'night' : 'light';
  }
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'night' ? '#000000' : '#f5f5f7');
  }
  applyTheme(preferredTheme());
  if (darkQuery && darkQuery.addEventListener) {
    darkQuery.addEventListener('change', () => {
      let saved = '';
      try { saved = localStorage.getItem(THEME_KEY) || ''; } catch (error) {}
      if (!saved) applyTheme(darkQuery.matches ? 'night' : 'light');
    });
  }

  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  const SERVER_KEY = 'adm.server';
  function defaultServer() { return location.origin; }
  function serverBase() {
    try { return (localStorage.getItem(SERVER_KEY) || defaultServer()).replace(/\/+$/, ''); } catch (error) { return defaultServer(); }
  }
  function setServer(url) {
    const clean = String(url || '').trim().replace(/\/+$/, '');
    try {
      if (!clean || clean === defaultServer()) localStorage.removeItem(SERVER_KEY);
      else localStorage.setItem(SERVER_KEY, clean);
    } catch (error) {}
  }

  let toastTimer = 0;
  function toast(message, bad) {
    const el = $('toast');
    el.textContent = message;
    el.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 2400);
  }

  async function api(path, options) {
    const opts = Object.assign({ headers: {} }, options || {});
    opts.headers = Object.assign({}, opts.headers);
    if (state.token) opts.headers.authorization = 'Bearer ' + state.token;
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(API + path, opts);
    let data = null;
    try { data = await res.json(); } catch (error) { data = null; }
    if (!res.ok) {
      const message = (data && (data.error || data.message)) || ('请求失败 ' + res.status);
      const error = new Error(message);
      error.status = res.status;
      throw error;
    }
    return data || {};
  }

  function timeText(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    const diff = Date.now() - date.getTime();
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    const pad = (n) => String(n).padStart(2, '0');
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  /* ---------------- 登录 ---------------- */
  async function login() {
    const username = $('login-user').value.trim();
    const password = $('login-pass').value;
    if (!username || !password) return toast('请填用户名和密码', true);
    $('login-go').disabled = true;
    try {
      const result = await api('/api/auth/login', { method: 'POST', body: { username, password } });
      state.token = result.token;
      try { localStorage.setItem(TOKEN_KEY, state.token); } catch (error) {}
      await boot();
    } catch (error) {
      $('login-tip').textContent = error.status === 403 ? '这个账号不是管理员，ADM 只给管理员用。' : (error.message || '登录失败');
    } finally {
      $('login-go').disabled = false;
    }
  }

  async function boot() {
    const me = await api('/api/me');
    state.me = me.user;
    let ov;
    try {
      ov = await api('/api/admin/overview');
    } catch (error) {
      if (error.status === 403) {
        logout('这个账号不是管理员');
        return;
      }
      throw error;
    }
    state.overview = (ov && ov.overview) || {};
    $('login').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('admin-name').textContent = (state.me.nickname || 'ADM') + ' · 管理员';
    $('admin-meta').textContent = 'ID ' + state.me.id + ' · 服务端 ' + ((ov && ov.version) || '—') + ' · 已连接';
    if ($('server-current')) $('server-current').textContent = serverBase();
    if ($('about-admin')) $('about-admin').textContent = '@' + state.me.username + ' · ID ' + state.me.id;
    if ($('about-code')) $('about-code').textContent = 'v' + ((ov && (ov.appVersion || ov.version)) || '');
    syncThemeSwitch();
    await refreshHome();
    refreshUsers();
    // 关于里的版本用 ADM 自己的版本线，App 内优先显示本机真实安装版本
    const localAdm = localAdmVersion();
    $('about-version').textContent = localAdm
      ? 'v' + localAdm.versionName + '（' + localAdm.versionCode + '）'
      : 'v1.0.1';
    if ($('about-code')) $('about-code').textContent = '服务端 ' + ((ov && ov.serverVersion) || '—');
  }

  function logout(reason) {
    state.token = '';
    try { localStorage.removeItem(TOKEN_KEY); } catch (error) {}
    $('app').classList.add('hidden');
    $('login').classList.remove('hidden');
    if (reason) $('login-tip').textContent = reason;
  }

  /* ---------------- 概览 ---------------- */
  async function refreshHome() {
    const [overview, storage, logs] = await Promise.all([
      api('/api/admin/overview'),
      api('/api/admin/storage').catch(() => null),
      api('/api/admin/logs').catch(() => ({ logs: [] }))
    ]);
    state.overview = overview.overview;
    state.storage = storage;
    state.logs = logs.logs || [];

    const stat = (value, label, extra) => '<div class="stat"><b>' + value + '</b><span>' + label + (extra || '') + '</span></div>';
    $('overview-cards').innerHTML = [
      stat(state.overview.users, '注册用户'),
      stat(state.overview.messages, '消息总数'),
      stat(state.overview.todayMessages, '今日消息'),
      stat(state.overview.groups, '群组'),
      stat(state.overview.moments, '动态'),
      stat(state.overview.announcements, '公告')
    ].join('');

    if (storage && storage.counts) {
      const labels = {
        messages: '消息', contacts: '好友关系', groups: '群', group_members: '群成员',
        moments: '动态', guestbook: '留言', sessions: '登录态', presence: '在线心跳',
        friend_requests: '好友申请', shot_requests: '截屏申请', e2ee_keys: '加密公钥'
      };
      $('storage-panel').innerHTML = Object.keys(labels).map((key) =>
        '<div class="row"><div class="grow"><b>' + labels[key] + '</b><span>' + key + '</span></div><div class="end">' + (storage.counts[key] || 0) + '</div></div>'
      ).join('');
    } else {
      $('storage-panel').innerHTML = '<div class="empty">读不到存储统计</div>';
    }

    $('logs-panel').innerHTML = state.logs.length
      ? state.logs.slice(0, 8).map((row) =>
        '<div class="row"><div class="grow"><b>' + esc(row.action) + '</b><span>' + esc(row.target || '') + (row.detail ? ' · ' + esc(row.detail) : '') + '</span></div><div class="end">' + timeText(row.createdAt) + '</div></div>'
      ).join('')
      : '<div class="empty">还没有管理操作</div>';
  }

  /* ---------------- 用户 ---------------- */
  async function refreshUsers() {
    const result = await api('/api/admin/users');
    state.users = result.users || [];
    try {
      const emails = await api('/api/admin/emails');
      const map = {};
      (emails.items || []).forEach((item) => { map[item.id] = item; });
      state.users.forEach((user) => {
        const hit = map[user.id];
        user.email = hit ? hit.email : null;
        user.emailStatus = hit ? hit.status : null;
      });
    } catch (error) {}
    renderUsers();
  }

  function renderUsers() {
    const query = state.userQuery.trim().toLowerCase();
    const list = state.users.filter((user) => {
      if (!query) return true;
      return String(user.id) === query
        || (user.nickname || '').toLowerCase().includes(query)
        || (user.username || '').toLowerCase().includes(query);
    });
    if (!list.length) {
      $('user-list').innerHTML = '<div class="empty">没有匹配的用户</div>';
      return;
    }
    $('user-list').innerHTML = list.map((user) => {
      const letter = (user.nickname || user.username || '?').slice(0, 1);
      const chips = [];
      if (user.isAdmin) chips.push('<span class="chip">管理员</span>');
      if (user.banned) chips.push('<span class="chip red">已停用</span>');
      if (user.online) chips.push('<span class="chip green">在线</span>');
      chips.push(versionChip(user));
      return '<div class="user-row" data-user="' + user.id + '">'
        + '<div class="avatar">' + (user.avatar ? '<img src="' + esc(user.avatar) + '" alt="">' : esc(letter)) + '</div>'
        + '<div class="grow"><div class="name-line"><b>' + esc(user.nickname) + '</b>' + chips.join('') + '</div>'
        + '<span class="meta">@' + esc(user.username) + ' · ID ' + user.id + (user.email ? ' · ' + esc(user.email) + (user.emailStatus === 'verified' ? '（已验证）' : '（待验证）') : ' · 未绑邮箱') + ' · ' + (user.msgCount || 0) + ' 条消息 · ' + (user.lastSeen ? timeText(user.lastSeen) : '从未上线') + '</span></div>'
        + '<div class="end chev"></div></div>';
    }).join('');
    $('user-list').querySelectorAll('[data-user]').forEach((row) => {
      row.addEventListener('click', () => openUser(Number(row.dataset.user)));
    });
  }

  function platformName(value) {
    if (value === 'android') return '安卓';
    if (value === 'adm') return '管理端';
    if (value === 'web') return '网页';
    return value ? esc(value) : '未知设备';
  }

  function versionChip(user) {
    if (!user || !user.appVersion) return '<span class="chip">版本未上报</span>';
    return '<span class="chip">' + platformName(user.appPlatform) + ' v' + esc(user.appVersion) + '</span>';
  }

  async function openUser(userId) {
    openSheet('<div class="empty">读取中…</div>');
    let detail;
    try {
      detail = await api('/api/admin/user/' + userId);
    } catch (error) {
      return openSheet('<h2>读不到这个用户</h2><p class="sub">' + esc(error.message) + '</p>');
    }
    const user = detail.user;
    const stats = detail.stats;
    const kv = (value, label) => '<div><b>' + value + '</b><span>' + label + '</span></div>';
    const html = ''
      + '<h2>' + esc(user.nickname) + (user.banned ? ' <span class="chip red">已停用</span>' : '') + '</h2>'
      + '<p class="sub">@' + esc(user.username) + ' · ID ' + user.id + ' · 注册于 ' + timeText(user.createdAt) + '</p>'
      + '<div class="kv">'
      + kv(stats.messages, '发出消息') + kv(stats.received, '收到消息')
      + kv(stats.contacts, '好友') + kv(stats.groups, '所在群')
      + kv(stats.moments, '动态') + kv(stats.guestbook, '收到留言')
      + kv(stats.sessions, '登录设备') + kv(stats.pendingFriend, '待处理好友申请')
      + '</div>'
      + '<div class="panel" style="padding:12px 14px;margin-bottom:14px">'
      + '<div class="row"><div class="grow"><b>在线状态</b><span>' + (detail.lastSeen ? '最后在线 ' + timeText(detail.lastSeen) : '从未在线') + '</span></div></div>'
      + '<div class="row"><div class="grow"><b>当前 APP 版本</b><span>' + (detail.appVersion ? platformName(detail.appPlatform) + ' v' + esc(detail.appVersion) + (detail.appVersionAt ? ' · ' + timeText(detail.appVersionAt) + ' 上报' : '') : '还没上报（旧版本或没联过网）') + '</span></div></div>'
      + '<div class="row"><div class="grow"><b>绑定邮箱</b><span>' + (user.email ? esc(user.email) + (user.emailStatus === 'verified' ? ' · 已验证' : ' · 待验证') : '未绑定') + '</span></div></div>'
      + '<div class="row"><div class="grow"><b>端到端密钥</b><span>' + (detail.e2ee && detail.e2ee.hasKey ? '已发布 · ' + esc(String(detail.e2ee.fingerprint).slice(0, 12)) + '… · ' + timeText(detail.e2ee.updatedAt) : '还没发布') + '</span></div></div>'
      + '</div>'
      + '<div class="act">'
      + '<button data-act="rename">改昵称<small>输入新昵称后确定</small></button>'
      + '<button data-act="resetPassword">重置密码<small>会把他所有设备踢下线</small></button>'
      + '<button data-act="kick">强制下线<small>清掉全部登录态，需要重新登录</small></button>'
      + '<button data-act="' + (user.banned ? 'unban' : 'ban') + '">' + (user.banned ? '恢复账号' : '停用账号') + '<small>' + (user.banned ? '恢复正常登录' : '禁止登录并踢下线') + '</small></button>'
      + '<button data-act="clearMessages">清空他的消息<small>进出消息一起删，不可恢复</small></button>'
      + (user.email ? '<button data-act="emailVerify">' + (user.emailStatus === 'verified' ? '标记已核验' : '手动通过核验') + '<small>验证码发不出去时，人工确认邮箱归属</small></button>'
        + '<button data-act="emailUnbind">解绑邮箱<small>用户需要重新绑定</small></button>' : '')
      + '<button data-act="emailReset">生成临时密码<small>随机 8 位，登录后请提醒用户改密码</small></button>'
      + '<button data-act="clearAvatar">清除头像<small>下次进 APP 会回到默认头像</small></button>'
      + '<button data-act="deleteUser" class="danger">删除账号<small>账号与他相关的数据全部清空，不可恢复</small></button>'
      + '</div>';
    openSheet(html);
    $('sheet-body').querySelectorAll('[data-act]').forEach((button) => {
      button.addEventListener('click', () => runUserAction(userId, user, button.dataset.act));
    });
  }

  async function runUserAction(userId, user, action) {
    let value = '';
    if (action === 'rename') {
      value = prompt('新的昵称（2–20 字）', user.nickname);
      if (!value) return;
    } else if (action === 'resetPassword') {
      value = prompt('新的密码（至少 6 位，建议用英文数字）');
      if (!value) return;
    } else if (action === 'emailVerify' || action === 'emailUnbind') {
      if (!confirm((action === 'emailUnbind' ? '确定解绑 ' : '确定通过 ') + (user.email || '') + '？')) return;
    } else if (action === 'emailReset') {
      if (!confirm('给 ' + user.nickname + ' 生成一个临时密码？他所有设备会退出登录。')) return;
    } else if (action === 'deleteUser') {
      if (!confirm('确定删除 ' + user.nickname + '？他的消息、好友、动态都会一起消失，不能恢复。')) return;
    } else if (action === 'clearMessages') {
      if (!confirm('确定清空 ' + user.nickname + ' 的全部消息？')) return;
    }
    try {
      if (action === 'emailVerify' || action === 'emailUnbind' || action === 'emailReset') {
        const result = await api('/api/admin/email', { method: 'POST', body: { userId, action: action === 'emailVerify' ? 'verify' : action === 'emailUnbind' ? 'unbind' : 'reset-password' } });
        closeSheet();
        await refreshUsers();
        if (result.password) return toast('临时密码：' + result.password + '（记下来发给对方）');
        return toast('已执行：' + labelOf(action));
      }
      await api('/api/admin/user', { method: 'POST', body: { userId, action, value } });
      toast('已执行：' + labelOf(action));
      closeSheet();
      await refreshUsers();
      refreshHome().catch(() => {});
    } catch (error) {
      toast(error.message || '操作失败', true);
    }
  }

  function labelOf(action) {
    return ({
      emailVerify: '核验邮箱', emailUnbind: '解绑邮箱', emailReset: '生成临时密码',
      rename: '改昵称', resetPassword: '重置密码', kick: '强制下线', ban: '停用账号',
      unban: '恢复账号', clearMessages: '清空消息', clearAvatar: '清除头像', deleteUser: '删除账号'
    })[action] || action;
  }

  /* ---------------- 内容 ---------------- */
  async function loadContent(tab) {
    state.contentTab = tab || state.contentTab;
    $('content-body').innerHTML = '<div class="empty">读取中…</div>';
    try {
      if (state.contentTab === 'messages') return renderMessages();
      if (state.contentTab === 'groups') return renderGroups();
      if (state.contentTab === 'moments') return renderMoments();
      if (state.contentTab === 'guestbook') return renderGuestbook();
      if (state.contentTab === 'announcements') return renderAnnouncements();
      if (state.contentTab === 'requests') return renderRequests();
    } catch (error) {
      $('content-body').innerHTML = '<div class="empty">' + esc(error.message || '读取失败') + '</div>';
    }
  }

  async function renderMessages(append) {
    if (!append) state.msgOffset = 0;
    const params = new URLSearchParams({ limit: '50', offset: String(state.msgOffset) });
    if (state.msgQuery) params.set('q', state.msgQuery);
    if (state.msgFilter) params.set('encrypted', '1');
    const result = await api('/api/admin/messages?' + params.toString());
    state.msgTotal = result.total || 0;
    const rows = result.messages || [];
    const html = []
      + '<div class="searchbar"><input id="msg-search" placeholder="搜消息内容（加密的搜不到）" value="' + esc(state.msgQuery) + '"></div>'
      + '<div class="seg" style="margin-bottom:10px">'
      + '<button class="' + (state.msgFilter ? '' : 'on') + '" data-filter="">全部 ' + state.msgTotal + '</button>'
      + '<button class="' + (state.msgFilter ? 'on' : '') + '" data-filter="1">只看加密</button>'
      + '</div>'
      + '<div class="panel" id="msg-panel">'
      + (rows.length ? rows.map((row) =>
        '<div class="msg-item" data-mid="' + row.id + '">'
        + '<div class="msg-head"><span>' + esc(row.senderName) + ' → ' + (row.groupId ? '群 ' + row.groupId : esc(row.recipientName)) + '</span><span>' + timeText(row.createdAt) + '</span></div>'
        + '<div class="msg-body' + (row.encrypted ? ' locked' : '') + '">' + esc(row.preview || '（空）') + (row.hasImage ? ' 📷' : '') + (row.hasVoice ? ' 🎤' : '') + '</div>'
        + '<div class="msg-head" style="margin-top:6px"><span>#' + row.id + ' · ' + row.kind + ' · ' + row.length + ' 字节' + (row.encrypted ? ' · 端到端加密' : '') + '</span></div>'
        + '<div class="msg-actions"><button class="danger" data-del="' + row.id + '">删除</button></div>'
        + '</div>'
      ).join('') : '<div class="empty">没有消息</div>')
      + '</div>'
      + (rows.length === 50 ? '<button class="btn-primary" style="margin-top:12px;background:var(--card);color:var(--text);border:1px solid var(--line)" id="msg-more">加载更多</button>' : '');
    $('content-body').innerHTML = html;

    const search = $('msg-search');
    search.addEventListener('keydown', (event) => { if (event.key === 'Enter') { state.msgQuery = search.value.trim(); renderMessages(); } });
    $('content-body').querySelectorAll('[data-filter]').forEach((button) => {
      button.addEventListener('click', () => { state.msgFilter = button.dataset.filter; renderMessages(); });
    });
    $('content-body').querySelectorAll('[data-del]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (!confirm('删除这条消息？')) return;
        try {
          await api('/api/admin/message', { method: 'POST', body: { id: Number(button.dataset.del), action: 'delete' } });
          toast('已删除');
          renderMessages();
        } catch (error) { toast(error.message, true); }
      });
    });
    const more = $('msg-more');
    if (more) more.addEventListener('click', () => { state.msgOffset += 50; renderMessages(true); });
  }

  async function renderGroups() {
    const result = await api('/api/admin/groups');
    state.groups = result.groups || [];
    $('content-body').innerHTML = '<div class="panel">' + (state.groups.length ? state.groups.map((group) =>
      '<div class="msg-item">'
      + '<div class="msg-head"><span>群 #' + group.id + '</span><span>' + timeText(group.createdAt) + '</span></div>'
      + '<div class="msg-body"><b>' + esc(group.name) + '</b> · 群主 ' + esc(group.ownerName) + ' · ' + group.members + ' 人 · ' + group.messages + ' 条消息</div>'
      + '<div class="msg-head" style="margin-top:6px"><span>' + group.memberList.map((member) => esc(member.nickname)).join('、') + '</span></div>'
      + '<div style="display:flex;gap:8px;margin-top:8px">'
      + '<button class="chip" data-grename="' + group.id + '">改名</button>'
      + '<button class="chip" data-gmember="' + group.id + '">移出成员</button>'
      + '<button class="chip red" data-gdel="' + group.id + '">解散群</button>'
      + '</div></div>'
    ).join('') : '<div class="empty">还没有群</div>') + '</div>';
    $('content-body').querySelectorAll('[data-gdel]').forEach((button) => button.addEventListener('click', async () => {
      if (!confirm('解散这个群？群成员会被移出，群消息会失去关联（内容不删）。')) return;
      try { await api('/api/admin/group', { method: 'POST', body: { groupId: Number(button.dataset.gdel), action: 'delete' } }); toast('已解散'); renderGroups(); } catch (error) { toast(error.message, true); }
    }));
    $('content-body').querySelectorAll('[data-grename]').forEach((button) => button.addEventListener('click', async () => {
      const group = state.groups.find((item) => String(item.id) === button.dataset.grename);
      const name = prompt('新的群名', group ? group.name : '');
      if (!name) return;
      try { await api('/api/admin/group', { method: 'POST', body: { groupId: Number(button.dataset.grename), action: 'rename', value: name } }); toast('已改名'); renderGroups(); } catch (error) { toast(error.message, true); }
    }));
    $('content-body').querySelectorAll('[data-gmember]').forEach((button) => button.addEventListener('click', async () => {
      const group = state.groups.find((item) => String(item.id) === button.dataset.gmember);
      if (!group || !group.memberList.length) return toast('这个群没有成员', true);
      const names = group.memberList.map((member) => member.id + ' · ' + member.nickname).join('\n');
      const input = prompt('输入要移出的用户 ID\n\n' + names);
      if (!input) return;
      try { await api('/api/admin/group', { method: 'POST', body: { groupId: group.id, action: 'removeMember', userId: Number(input) } }); toast('已移出'); renderGroups(); } catch (error) { toast(error.message, true); }
    }));
  }

  async function renderMoments() {
    const result = await api('/api/admin/moments');
    state.moments = result.moments || [];
    $('content-body').innerHTML = '<div class="panel">' + (state.moments.length ? state.moments.map((moment) =>
      '<div class="msg-item"><div class="msg-head"><span>' + esc(moment.nickname) + '</span><span>' + timeText(moment.createdAt) + '</span></div>'
      + '<div class="msg-body">' + esc(moment.text || '（只有图片）') + '</div>'
      + '<div class="msg-head" style="margin-top:6px"><span>#' + moment.id + ' · 👍 ' + moment.likes + ' · 💬 ' + moment.comments + '</span><button style="color:var(--red);font-size:12px" data-mdel="' + moment.id + '">删除</button></div></div>'
    ).join('') : '<div class="empty">还没有动态</div>') + '</div>';
    $('content-body').querySelectorAll('[data-mdel]').forEach((button) => button.addEventListener('click', async () => {
      if (!confirm('删除这条动态？')) return;
      try { await api('/api/admin/moment', { method: 'POST', body: { id: Number(button.dataset.mdel), action: 'delete' } }); toast('已删除'); renderMoments(); } catch (error) { toast(error.message, true); }
    }));
  }

  async function renderGuestbook() {
    const result = await api('/api/admin/guestbook');
    state.guestbook = result.guestbook || [];
    $('content-body').innerHTML = '<div class="panel">' + (state.guestbook.length ? state.guestbook.map((item) =>
      '<div class="msg-item"><div class="msg-head"><span>' + esc(item.authorName) + ' → ' + esc(item.ownerName) + '</span><span>' + timeText(item.createdAt) + '</span></div>'
      + '<div class="msg-body">' + esc(item.text) + '</div>'
      + '<div style="text-align:right;margin-top:6px"><button style="color:var(--red);font-size:12px" data-gbdel="' + item.id + '">删除</button></div></div>'
    ).join('') : '<div class="empty">还没有留言</div>') + '</div>';
    $('content-body').querySelectorAll('[data-gbdel]').forEach((button) => button.addEventListener('click', async () => {
      if (!confirm('删除这条留言？')) return;
      try { await api('/api/admin/guestbook', { method: 'POST', body: { id: Number(button.dataset.gbdel), action: 'delete' } }); toast('已删除'); renderGuestbook(); } catch (error) { toast(error.message, true); }
    }));
  }

  async function renderAnnouncements() {
    const result = await api('/api/admin/announcements');
    state.announcements = result.announcements || [];
    $('content-body').innerHTML = '<div class="panel" style="padding:14px"><textarea id="ann-new" rows="3" placeholder="写一条新公告"></textarea>'
      + '<button class="btn-primary" style="margin-top:10px" id="ann-send">发布</button></div>'
      + '<div class="panel" style="margin-top:12px">' + (state.announcements.length ? state.announcements.map((item) =>
        '<div class="msg-item"><div class="msg-head"><span>#' + item.id + '</span><span>' + timeText(item.created_at) + '</span></div>'
        + '<div class="msg-body">' + esc(item.text) + '</div>'
        + '<div style="text-align:right;margin-top:6px"><button style="color:var(--red);font-size:12px" data-andel="' + item.id + '">删除</button></div></div>'
      ).join('') : '<div class="empty">还没有公告</div>') + '</div>';
    $('ann-send').addEventListener('click', async () => {
      const text = $('ann-new').value.trim();
      if (!text) return toast('公告不能为空', true);
      try { await api('/api/admin/announcement', { method: 'POST', body: { text } }); toast('已发布'); renderAnnouncements(); } catch (error) { toast(error.message, true); }
    });
    $('content-body').querySelectorAll('[data-andel]').forEach((button) => button.addEventListener('click', async () => {
      if (!confirm('删除这条公告？')) return;
      try { await api('/api/admin/announcement/delete', { method: 'POST', body: { id: Number(button.dataset.andel) } }); toast('已删除'); renderAnnouncements(); } catch (error) { toast(error.message, true); }
    }));
  }

  async function renderRequests() {
    const result = await api('/api/admin/friend-requests');
    state.requests = result.requests || [];
    $('content-body').innerHTML = '<div class="panel">' + (state.requests.length ? state.requests.map((item) =>
      '<div class="msg-item"><div class="msg-head"><span>' + esc(item.fromName) + ' → ' + esc(item.toName) + '</span><span>' + timeText(item.createdAt) + '</span></div>'
      + '<div class="msg-body">' + esc(item.message || '（无附言）') + '</div>'
      + '<div class="msg-head" style="margin-top:6px"><span>' + esc(item.status) + '</span></div></div>'
    ).join('') : '<div class="empty">没有好友申请</div>') + '</div>';
  }

  /* ---------------- 更新日志与推送（客户端 / 服务端两条通道） ---------------- */
  const SERVER_BUILD_CODE = 18;   // 与 worker 的 SERVER_VERSION_CODE 一起升

  // 堆叠换卡：只做“换上来”的动效，列表顺序永远按版本先后，不重排
  function openChangelogCard(card) {
    const already = card.classList.contains('open');
    document.querySelectorAll('.cl-card.open').forEach((item) => item.classList.remove('open'));
    if (already) return;
    card.classList.remove('swap-in');
    void card.offsetWidth;
    card.classList.add('swap-in');
    card.classList.add('open');
    setTimeout(() => card.classList.remove('swap-in'), 460);
  }

  function renderChangelogStack(list, items, scope) {
    if (!list) return;
    list.classList.add('cl-stack');
    list.innerHTML = (items || []).map((item, index) => `
      <div class="cl-card${index === 0 ? ' open' : ''}" data-cl-card="${scope}:${item.version_code}" style="z-index:${(items || []).length - index}">
        <div class="cl-top" data-cl-toggle="${scope}:${item.version_code}">
          <b>v${esc(item.version)}</b>
          <span class="cl-time">${esc(timeText ? timeText(item.updated_at) : '')}</span>
          <i class="cl-chev"></i>
          <button class="cl-edit" data-cl-edit="${scope}:${item.version_code}">编辑</button>
        </div>
        <div class="cl-body">
          <div class="cl-text" data-cl-text="${scope}:${item.version_code}">${esc(item.notes)}</div>
          <div class="cl-editbox" data-cl-body="${scope}:${item.version_code}" hidden>
            <textarea data-cl="${scope}:${item.version_code}" rows="4">${esc(item.notes)}</textarea>
            <button class="btn-ghost" data-cl-save="${scope}:${item.version_code}">保存</button>
          </div>
        </div>
      </div>`).join('') || '<div class="panel"><span>还没有日志</span></div>';
  }

  async function loadChangelog() {
    try {
      const result = await api('/api/admin/changelog');
      if ($('app-current')) $('app-current').textContent = result.current ? `v${result.current.version}（${result.current.versionCode}）` : '—';
      renderChangelogStack($('changelog-list'), result.items, 'app');
    } catch (error) { toast(error.message, true); }
  }

  async function loadServerChangelog() {
    try {
      const result = await api('/api/admin/server-changelog');
      if ($('server-current')) $('server-current').textContent = result.current ? `v${result.current.version}（${result.current.versionCode}）` : '—';
      renderChangelogStack($('server-changelog-list'), result.items, 'server');
    } catch (error) { toast(error.message, true); }
  }

  async function pushUpdate(scope) {
    const isServer = scope === 'server';
    const input = isServer ? $('server-push-text') : $('push-text');
    const text = (input && input.value.trim()) || '';
    if (!text) return toast('先写一句推送文案', true);
    try {
      await api(isServer ? '/api/admin/server-push' : '/api/admin/push', { method: 'POST', body: { text } });
      if (input) input.value = '';
      toast(isServer ? '已推送给网页端和管理端' : '已推送给所有客户端');
    } catch (error) { toast(error.message, true); }
  }

  /* ---------------- ADM 自己的版本 / 日志 / 推送（与 XChat 分开） ---------------- */
  const ADM_BUILD_CODE = 2;      // 与 worker 的 ADM_VERSION_CODE 一起升
  const admNative = (() => { try { return window.XingxingNative || null; } catch (error) { return null; } })();
  const inAdmApp = Boolean(admNative && typeof admNative.appVersion === 'function');

  /** 读取本机安装包的真实版本号（不是服务器上的）。 */
  function localAdmVersion() {
    try {
      if (!inAdmApp) return null;
      const info = JSON.parse(admNative.appVersion() || '{}');
      const code = Number(info.versionCode || 0);
      if (!code) return null;
      return { versionName: String(info.versionName || code), versionCode: code };
    } catch (error) { return null; }
  }

  async function loadAdmChangelog() {
    try {
      const result = await api('/api/admin/adm-changelog');
      const local = localAdmVersion();
      if ($('adm-current')) $('adm-current').textContent = local ? `v${local.versionName}（${local.versionCode}）` : '网页版';
      if ($('adm-latest')) $('adm-latest').textContent = result.current ? `v${result.current.version}（${result.current.versionCode}）` : '—';
      renderChangelogStack($('adm-changelog-list'), result.items, 'adm');
      markAdmUpdateButton(result.current, local);
      return result;
    } catch (error) { toast(error.message, true); return null; }
  }

  function markAdmUpdateButton(current, local) {
    const button = $('adm-update-go');
    if (!button) return;
    if (!inAdmApp) { button.textContent = '检查更新'; return; }
    if (current && local && Number(current.versionCode) > local.versionCode) button.textContent = `更新到 v${current.version}`;
    else { button.textContent = '检查更新'; }
  }

  async function pushAdmUpdate() {
    const input = $('adm-push-text');
    const text = (input && input.value.trim()) || '';
    if (!text) return toast('先写一句推送文案', true);
    try {
      await api('/api/admin/adm-push', { method: 'POST', body: { text } });
      if (input) input.value = '';
      toast('已推送给管理端');
    } catch (error) { toast(error.message, true); }
  }

  let admPollTimer = null;
  async function startAdmUpdate() {
    const tip = $('adm-update-progress');
    if (!inAdmApp) return toast('请在 ADM App 里更新', true);
    const info = await loadAdmChangelog();
    const local = localAdmVersion();
    if (tip) { tip.hidden = false; tip.textContent = '正在准备下载…'; }
    if (info && local && Number(info.current.versionCode) <= local.versionCode) {
      if (tip) tip.textContent = `已经是最新版本 v${local.versionName}（${local.versionCode}）`;
      return;
    }
    try { admNative.downloadUpdate(admNative.updateUrl()); }
    catch (error) { if (tip) tip.textContent = '下载启动失败'; return; }
    if (admPollTimer) clearInterval(admPollTimer);
    admPollTimer = setInterval(() => {
      let status = null;
      try { status = JSON.parse(admNative.updateProgress() || '{}'); } catch (error) {}
      if (!status) return;
      const row = $('adm-install-row');
      if (status.state === 1) { if (tip) tip.textContent = status.percent ? `正在下载 ${status.percent}%` : '正在下载…'; }
      else if (status.state === 2) {
        if (tip) tip.textContent = '下载完成，点「立即安装」';
        if (row) row.hidden = false;
        clearInterval(admPollTimer); admPollTimer = null;
      } else if (status.state === 3) {
        if (tip) tip.textContent = '下载失败，请重试';
        clearInterval(admPollTimer); admPollTimer = null;
      }
    }, 600);
  }

  /** 启动时看服务端有没有给管理端发新版本或推送。 */
  async function checkAdmUpdate() {
    if (!inAdmApp) return;
    try {
      const info = await api('/api/adm/update');
      const local = localAdmVersion();
      let seen = 0;
      try { seen = Number(localStorage.getItem('adm.admPushSeen') || 0); } catch (error) {}
      if (info.push && Number(info.push.id) > seen) {
        try { localStorage.setItem('adm.admPushSeen', String(info.push.id)); } catch (error) {}
        showServerBanner(info.push.text, '去更新', () => openAdmSystemTab());
        return;
      }
      if (local && Number(info.versionCode) > local.versionCode) {
        showServerBanner(`管理端有新版本 v${info.version}（${info.versionCode}）`, '去更新', () => openAdmSystemTab());
      }
    } catch (error) {}
  }

  function openAdmSystemTab() {
    const button = document.querySelector('.adm-nav [data-tab="system"]');
    if (button) button.click();
    setTimeout(() => { startAdmUpdate(); }, 500);
  }

  let bannerAction = null;
  function showServerBanner(text, actionLabel, action) {
    let bar = $('srv-banner');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'srv-banner';
      bar.className = 'srv-banner';
      bar.innerHTML = '<span class="srv-text"></span><button class="srv-act" type="button">刷新</button>';
      bar.querySelector('.srv-act').addEventListener('click', () => {
        if (bannerAction) { bannerAction(); return; }
        location.reload();
      });
      document.body.appendChild(bar);
    }
    bannerAction = typeof action === 'function' ? action : null;
    bar.querySelector('.srv-act').textContent = actionLabel || '刷新';
    bar.querySelector('.srv-text').textContent = text;
    bar.classList.add('on');
    setTimeout(() => bar.classList.remove('on'), 15000);
  }

  async function checkServerUpdate() {
    try {
      const info = await api('/api/server/update');
      let seen = 0;
      try { seen = Number(localStorage.getItem('adm.serverPushSeen') || 0); } catch (error) {}
      if (info.push && Number(info.push.id) > seen) {
        try { localStorage.setItem('adm.serverPushSeen', String(info.push.id)); } catch (error) {}
        showServerBanner(info.push.text);
        return;
      }
      if (Number(info.versionCode) > SERVER_BUILD_CODE) showServerBanner(`服务端已更新到 v${info.version}，刷新即可看到`);
    } catch (error) {}
  }

  /* ---------------- 系统 ---------------- */
  async function loadSettings() {
    const result = await api('/api/admin/settings');
    $('set-invite').value = result.inviteCode || '';
    $('set-open').checked = Boolean(result.openRegistration);
    const mail = result.mail || {};
    $('set-mail-provider').value = mail.provider || 'brevo';
    $('set-mail-from').value = mail.from || '';
    $('set-mail-name').value = mail.fromName || 'XChat';
    $('set-mail-key').value = '';
    $('set-mail-pass').value = '';
    $('set-smtp-host').value = mail.host || '';
    $('set-smtp-port').value = mail.port || '465';
    $('set-email-login').checked = mail.loginEnabled !== false;
    const hint = $('set-mail-key-hint');
    const configured = mail.provider === 'brevo' ? Boolean(mail.hasKey) : Boolean(mail.hasPass);
    if (hint) hint.textContent = mail.provider === 'brevo' ? (mail.hasKey ? 'Key 已保存' : '未配置') : (mail.hasPass ? '授权码已保存' : '未填授权码');
    const labels = { qq: 'QQ 邮箱', '163': '163 邮箱', smtp: '自定义 SMTP', brevo: 'Brevo' };
    const summary = $('mail-summary');
    if (summary) summary.textContent = (labels[mail.provider] || '邮件服务') + (configured ? ' · 已配置' : ' · 未配置');
    const stats = $('set-mail-stats');
    if (stats) stats.textContent = (mail.verified || 0) + ' 已验证 · ' + (mail.pending || 0) + ' 待验证';
    syncMailFields();
  }

  function syncMailFields() {
    const provider = $('set-mail-provider')?.value || 'brevo';
    const isBrevo = provider === 'brevo';
    const keyEl = $('set-mail-key');
    const passEl = $('set-mail-pass');
    const hostEl = $('set-smtp-host');
    const portEl = $('set-smtp-port');
    if (keyEl) keyEl.style.display = isBrevo ? '' : 'none';
    if (passEl) passEl.style.display = isBrevo ? 'none' : '';
    const custom = provider === 'smtp';
    if (hostEl) hostEl.style.display = custom ? '' : 'none';
    if (portEl) portEl.style.display = custom ? '' : 'none';
  }

  async function saveSettings() {
    try {
      const body = {
        inviteCode: $('set-invite').value.trim(),
        openRegistration: $('set-open').checked,
        mailProvider: $('set-mail-provider').value,
        mailFrom: $('set-mail-from').value.trim(),
        mailFromName: $('set-mail-name').value.trim() || 'XChat',
        smtpHost: $('set-smtp-host').value.trim(),
        smtpPort: $('set-smtp-port').value.trim(),
        emailLogin: $('set-email-login').checked
      };
      const key = $('set-mail-key').value.trim();
      const pass = $('set-mail-pass').value.trim();
      if (key) body.brevoApiKey = key;
      if (pass) body.mailPass = pass;
      await api('/api/admin/settings', { method: 'POST', body });
      await loadSettings();
      toast('设置已保存');
    } catch (error) { toast(error.message, true); }
  }

  /* ---------------- 弹层 ---------------- */
  function openSheet(html) {
    $('sheet-body').innerHTML = html;
    $('sheet').classList.add('open');
    $('mask').classList.add('open');
  }
  function closeSheet() {
    $('sheet').classList.remove('open');
    $('mask').classList.remove('open');
  }

  /* ---------------- 事件 ---------------- */
  $('mail-advanced')?.addEventListener('click', () => {
    const box = $('mail-advanced-box');
    if (!box) return;
    box.hidden = !box.hidden;
    $('mail-advanced').textContent = box.hidden ? '高级设置' : '收起设置';
  });
  $('mail-save')?.addEventListener('click', () => saveSettings());
  $('set-mail-provider')?.addEventListener('change', syncMailFields);
  $('mail-ping')?.addEventListener('click', async () => {
    $('mail-ping').textContent = '检测中…';
    try {
      const r = await api('/api/admin/smtp-ping');
      toast('连通正常 · ' + String(r.banner || '').slice(0, 40));
    } catch (error) { toast(error.message, true); }
    $('mail-ping').textContent = '连通检测';
  });
  $('mail-test-send')?.addEventListener('click', async () => {
    const to = ($('mail-test-to')?.value || '').trim();
    if (!to) return toast('先填收件邮箱', true);
    $('mail-test-send').textContent = '发送中…';
    try {
      await api('/api/admin/mail-test', { method: 'POST', body: { to } });
      toast('已发送');
    } catch (error) { toast(error.message, true); }
    $('mail-test-send').textContent = '发送测试';
  });
  $('login-go').addEventListener('click', login);
  $('login-server').addEventListener('click', openServerSheet);
  $('login-theme').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'night' ? 'light' : 'night';
    applyTheme(next);
    try { localStorage.setItem(THEME_KEY, next); } catch (error) {}
    syncThemeSwitch();
  });
  $('server-open').addEventListener('click', openServerSheet);
  $('server-test').addEventListener('click', testCurrentServer);
  $('theme-night').addEventListener('change', (event) => {
    const theme = event.target.checked ? 'night' : 'light';
    applyTheme(theme);
    try { localStorage.setItem(THEME_KEY, theme); } catch (error) {}
  });
  $('login-pass').addEventListener('keydown', (event) => { if (event.key === 'Enter') login(); });
  $('logout').addEventListener('click', () => logout('已退出'));
  $('mask').addEventListener('click', closeSheet);
  if ($('push-go')) $('push-go').addEventListener('click', () => pushUpdate('app'));
  if ($('server-push-go')) $('server-push-go').addEventListener('click', () => pushUpdate('server'));
  if ($('adm-push-go')) $('adm-push-go').addEventListener('click', () => pushAdmUpdate());
  if ($('adm-update-go')) $('adm-update-go').addEventListener('click', () => startAdmUpdate());
  if ($('adm-install-go')) $('adm-install-go').addEventListener('click', () => {
    try { admNative.installUpdate(); } catch (error) { toast('安装失败', true); }
  });
  if ($('github-open')) $('github-open').addEventListener('click', () => {
    const native = window.XingxingNative;
    if (native && typeof native.openGitHub === 'function') {
      native.openGitHub('');
      return;
    }
    window.open('https://kkgithub.com', '_blank');
  });
  document.addEventListener('click', (event) => {
    const edit = event.target.closest('[data-cl-edit]');
    if (edit) {
      const code = edit.dataset.clEdit;
      const card = document.querySelector(`[data-cl-card="${code}"]`);
      if (card) openChangelogCard(card);
      const box = document.querySelector(`[data-cl-body="${code}"]`);
      const text = document.querySelector(`[data-cl-text="${code}"]`);
      if (box) box.hidden = false;
      if (text) text.hidden = true;
      edit.hidden = true;
      const area = document.querySelector(`[data-cl="${code}"]`);
      if (area) area.focus();
      return;
    }
    const toggle = event.target.closest('[data-cl-toggle]');
    if (toggle) {
      const card = toggle.closest('[data-cl-card]');
      if (card) openChangelogCard(card);
      return;
    }
    const save = event.target.closest('[data-cl-save]');
    if (!save) return;
    const code = save.dataset.clSave;
    const box = document.querySelector(`[data-cl="${code}"]`);
    if (!box) return;
    const scope = String(code).split(':')[0];
    const path = scope === 'server' ? '/api/admin/server-changelog'
      : scope === 'adm' ? '/api/admin/adm-changelog' : '/api/admin/changelog';
    const reload = scope === 'server' ? loadServerChangelog
      : scope === 'adm' ? loadAdmChangelog : loadChangelog;
    api(path, { method: 'POST', body: { versionCode: Number(String(code).split(':')[1]), notes: box.value } })
      .then(() => { toast('日志已保存'); reload().catch(() => {}); }).catch((error) => toast(error.message, true));
  });

  checkServerUpdate().catch(() => {});
  checkAdmUpdate().catch(() => {});
  if (inAdmApp && $('web-channels')) $('web-channels').hidden = true;

  document.querySelectorAll('.adm-nav [data-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('.adm-nav [data-tab]').forEach((item) => item.classList.toggle('on', item === button));
      document.querySelectorAll('.tabpage').forEach((page) => page.classList.toggle('active', page.dataset.page === button.dataset.tab));
      if (button.dataset.tab === 'content') loadContent();
      if (button.dataset.tab === 'system') {
        loadSettings().catch(() => {});
        testCurrentServer();
        syncThemeSwitch();
        if ($('server-current')) $('server-current').textContent = serverBase();
        loadAdmChangelog().catch(() => {});
        loadChangelog().catch(() => {});
        if (!inAdmApp) loadServerChangelog().catch(() => {});
      }
      if (button.dataset.tab === 'home') refreshHome().catch(() => {});
      if (button.dataset.tab === 'users') refreshUsers().catch(() => {});
    });
  });

  $('content-seg').addEventListener('click', (event) => {
    const button = event.target.closest('[data-c]');
    if (!button) return;
    $('content-seg').querySelectorAll('button').forEach((item) => item.classList.toggle('on', item === button));
    loadContent(button.dataset.c);
  });

  $('user-search').addEventListener('input', () => { state.userQuery = $('user-search').value; renderUsers(); });

  $('broadcast-send').addEventListener('click', async () => {
    const text = $('broadcast-text').value.trim();
    if (!text) return toast('先写点内容', true);
    try {
      await api('/api/admin/announcement', { method: 'POST', body: { text } });
      $('broadcast-text').value = '';
      toast('公告已发布');
      refreshHome().catch(() => {});
    } catch (error) { toast(error.message, true); }
  });

  $('set-save').addEventListener('click', saveSettings);
  $('purge-30').addEventListener('click', async () => {
    if (!confirm('删除 30 天前的所有消息？不可恢复。')) return;
    try {
      const result = await api('/api/admin/purge', { method: 'POST', body: { days: 30 } });
      toast('已清理 ' + (result.removed || 0) + ' 条');
      refreshHome().catch(() => {});
    } catch (error) { toast(error.message, true); }
  });
  $('export-json').addEventListener('click', async () => {
    try {
      const data = await api('/api/admin/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'xchat-export-' + new Date().toISOString().slice(0, 10) + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 4000);
      toast('已导出');
    } catch (error) { toast(error.message, true); }
  });

  /* ---------------- 服务器设置 ---------------- */
  function openServerSheet() {
    const current = serverBase();
    openSheet(''
      + '<h2>服务器设置</h2>'
      + '<p class="sub">ADM 连哪台服务器，就用哪台的管理数据。换服务器需要重新登录。</p>'
      + '<div class="panel flush">'
      + '<label style="font-size:12.5px;color:var(--ap-secondary)">服务器地址</label>'
      + '<input id="srv-input" placeholder="https://chat.example.com" value="' + esc(current) + '" style="margin:6px 0 10px">'
      + '<p class="sub" style="margin:0 0 10px">默认：' + esc(defaultServer()) + '</p>'
      + '<button class="btn-primary" id="srv-save">保存并重载</button>'
      + '<button class="btn-ghost" id="srv-reset" style="margin-top:8px">恢复默认服务器</button>'
      + '<button class="btn-ghost" id="srv-test" style="margin-top:8px">测试连通性</button>'
      + '</div>');
    const close = () => closeSheet();
    $('srv-test').addEventListener('click', async () => {
      const url = ($('srv-input').value || '').trim().replace(/\/+$/, '');
      if (!url) return toast('先填地址', true);
      $('srv-test').textContent = '测试中…';
      try {
        const res = await fetch(url + '/api/health?r=' + Date.now(), { cache: 'no-store' });
        const data = await res.json();
        toast('连接正常 · ' + (data.version || '未知版本'));
        $('server-health').textContent = '正常 · ' + (data.version || '');
      } catch (error) {
        toast('连不上这台服务器', true);
      } finally {
        $('srv-test').textContent = '测试连通性';
      }
    });
    $('srv-save').addEventListener('click', () => {
      const url = ($('srv-input').value || '').trim().replace(/\/+$/, '');
      if (!/^https?:\/\//.test(url)) return toast('地址要以 http:// 或 https:// 开头', true);
      setServer(url);
      try { localStorage.removeItem(TOKEN_KEY); } catch (error) {}
      close();
      location.href = url + '/admin.html';
    });
    $('srv-reset').addEventListener('click', () => {
      setServer('');
      try { localStorage.removeItem(TOKEN_KEY); } catch (error) {}
      close();
      location.href = defaultServer() + '/admin.html';
    });
  }

  function syncThemeSwitch() {
    const box = $('theme-night');
    if (!box) return;
    box.checked = document.documentElement.getAttribute('data-theme') === 'night';
  }

  async function testCurrentServer() {
    const el = $('server-health');
    if (!el) return;
    el.textContent = '检测中…';
    try {
      const res = await fetch(serverBase() + '/api/health?r=' + Date.now(), { cache: 'no-store' });
      const data = await res.json();
      el.textContent = '正常 · ' + (data.name || 'XChat') + ' ' + (data.version || '');
    } catch (error) {
      el.textContent = '连不上';
    }
  }

  /* ---------------- 启动 ---------------- */
  (async function start() {
    try { state.token = localStorage.getItem(TOKEN_KEY) || ''; } catch (error) {}
    if (!state.token) return;
    try {
      await boot();
    } catch (error) {
      logout('登录已过期，请重新登录');
    }
  })();
})();
