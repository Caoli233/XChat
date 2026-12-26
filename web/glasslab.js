/* =========================================================================
   GlassLab 3.4.0 —— 光源跟随 / 折射亮边 / 磁吸倾斜 / 聚光 / 扫光 / 数字滚动
   · 单监听 + rAF 节流
   · 重渲染时只扫描新增节点（不再整页重扫），低配机更顺
   · 自动检测低配 / 掉帧，自动切到「流畅模式」并记住
   ========================================================================= */
(function () {
  'use strict';
  if (window.__glassLab) return;
  window.__glassLab = true;

  const root = document.documentElement;
  const canIO = typeof IntersectionObserver === 'function';
  const EDGE = '.list-card, .lg-profile-card, .profile-info-card, .settings-card, .profile-fav-row, .profile-settings-row, .multi-bar, .msg-toolbar, .chat-ctx-bar, .bottom-nav, .sheet, .favorite-card, .admin-user-card, .admin-section';
  const TILT = '.lg-profile-card, .admin-user-card';
  let current = null;
  let pending = false;
  let lastEvent = null;
  const observer = canIO ? new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add('gl-in');
        observer.unobserve(entry.target);
      }
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.04 }) : null;

  function mode() {
    return root.getAttribute('data-fx') || 'full';
  }

  function applyMode() {
    let stored = 'auto';
    try { stored = localStorage.getItem('xingxing.fx') || 'auto'; } catch (e) {}
    let value = stored;
    if (stored === 'auto') {
      const mem = navigator.deviceMemory || 8;
      const cpu = navigator.hardwareConcurrency || 8;
      const lowEnd = mem <= 4 || cpu <= 4;
      const save = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      let autoLite = false;
      try { autoLite = localStorage.getItem('xingxing.fxAutoLite') === '1'; } catch (e) {}
      value = (lowEnd || save || autoLite) ? 'lite' : 'full';
    }
    try { if (localStorage.getItem('xingxing.fxglow') === '0') value = 'lite'; } catch (e) {}
    try { root.setAttribute('data-tilt', localStorage.getItem('xingxing.fxtilt') === '0' ? 'off' : 'on'); } catch (e) {}
    root.setAttribute('data-fx', value);
    return value;
  }

  /* ---------------- 收集：document 或某个新增节点及其子孙 ---------------- */
  function collect(scope, sel) {
    const out = [];
    if (!scope || scope === document) {
      document.querySelectorAll(sel).forEach((el) => out.push(el));
      return out;
    }
    if (scope.nodeType === 1 && scope.matches && scope.matches(sel)) out.push(scope);
    if (scope.querySelectorAll) scope.querySelectorAll(sel).forEach((el) => out.push(el));
    return out;
  }

  /* ---------------- 结构升级：只处理尚未标记过的节点 ---------------- */
  function upgrade(scope) {
    const box = scope && scope.querySelectorAll ? scope : document;
    collect(box, EDGE).forEach((el) => {
      if (el.dataset.glEdge) return;
      el.dataset.glEdge = '1';
      el.classList.add('gl-edge');
      // 只对普通流元素补定位，绝不覆盖 fixed/absolute 的底栏、工具条、滑块
      try { if (getComputedStyle(el).position === 'static') el.style.position = 'relative'; } catch (e) {}
      if (el.matches('.profile-info-card, .settings-card, .favorite-card, .admin-section')) el.classList.add('ac-spot');
      if (el.matches(TILT)) el.classList.add('gl-tilt');
      if (el.matches('.lg-profile-card')) el.classList.add('ac-border-flow');
    });
    collect(box, '.page-heading h2, .plus-screen-head h2').forEach((el) => {
      if (el.dataset.glText) return;
      el.dataset.glText = '1';
      el.classList.add('ac-text-reveal');
    });
    collect(box, '.primary-btn, .chat-ctx-btn.danger, .anim-btn-join').forEach((el) => {
      if (el.dataset.glShine) return;
      el.dataset.glShine = '1';
      el.classList.add('mu-shimmer');
    });
    collect(box, '.profile-info-card, .settings-card, .profile-fav-row, .profile-settings-row, .lg-profile-card').forEach((el) => {
      if (el.dataset.glReveal) return;
      el.dataset.glReveal = '1';
      el.classList.add('gl-reveal');
      if (observer) observer.observe(el); else el.classList.add('gl-in');
    });
    collect(box, '[data-ticker], .admin-stat-grid b, .friend-stat-grid b').forEach(runTicker);
    scheduleRevealFallback();
  }

  /* ---------------- 进入动画兜底：避免任何原因的空白（同一时间只排一次） ---------------- */
  let revealTimer = 0;
  function scheduleRevealFallback() {
    if (revealTimer) return;
    revealTimer = setTimeout(() => {
      revealTimer = 0;
      document.querySelectorAll('.gl-reveal:not(.gl-in)').forEach((el) => {
        let top = 0;
        try { top = el.getBoundingClientRect().top; } catch (e) {}
        if (top < window.innerHeight * 1.4) el.classList.add('gl-in');
      });
    }, 700);
    clearTimeout(window.__glRevealSafe);
    window.__glRevealSafe = setTimeout(() => {
      document.querySelectorAll('.gl-reveal:not(.gl-in)').forEach((el) => el.classList.add('gl-in'));
    }, 1800);
  }

  /* ---------------- 数字滚动 ---------------- */
  function runTicker(el) {
    if (el.dataset.glTick === '1') return;
    if (mode() === 'lite') { el.dataset.glTick = '1'; return; }
    const raw = (el.textContent || '').trim();
    const match = raw.match(/^(-?[\d,]+(?:\.\d+)?)(.*)$/);
    if (!match) return;
    el.dataset.glTick = '1';
    const target = parseFloat(match[1].replace(/,/g, ''));
    if (!Number.isFinite(target)) return;
    const suffix = match[2] || '';
    const decimals = (match[1].split('.')[1] || '').length;
    const start = performance.now();
    const dur = 760;
    el.classList.add('gl-ticker');
    function step(now) {
      const p = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      const value = target * eased;
      el.textContent = (decimals ? value.toFixed(decimals) : Math.round(value).toLocaleString('en-US')) + suffix;
      if (p < 1) requestAnimationFrame(step);
      else el.textContent = match[1] + suffix;
    }
    requestAnimationFrame(step);
  }

  /* ---------------- 指针跟随：一个监听搞定所有元素 ---------------- */
  function lit(el) {
    if (current === el) return;
    if (current) current.classList.remove('gl-lit', 'gl-tilting');
    if (current) {
      current.style.removeProperty('--gl-tilt-x');
      current.style.removeProperty('--gl-tilt-y');
    }
    current = el;
    if (el) el.classList.add('gl-lit');
  }

  function place(el, x, y) {
    const rect = el.getBoundingClientRect();
    el.style.setProperty('--gl-lx', Math.round(x - rect.left) + 'px');
    el.style.setProperty('--gl-ly', Math.round(y - rect.top) + 'px');
    if (el.classList.contains('gl-tilt') && mode() !== 'lite' && root.getAttribute('data-tilt') !== 'off') {
      const rx = ((y - rect.top) / rect.height - 0.5) * -7;
      const ry = ((x - rect.left) / rect.width - 0.5) * 9;
      el.style.setProperty('--gl-tilt-x', rx.toFixed(2) + 'deg');
      el.style.setProperty('--gl-tilt-y', ry.toFixed(2) + 'deg');
      el.classList.add('gl-tilting');
    }
  }

  function flush() {
    pending = false;
    if (mode() === 'lite') return;
    const e = lastEvent;
    if (!e) return;
    const node = e.target && e.target.closest ? e.target : null;
    const host = node ? node.closest('.gl-edge') : null;
    if (!host) { lit(null); return; }
    lit(host);
    place(host, e.clientX, e.clientY);
  }

  document.addEventListener('pointermove', (e) => {
    if (mode() === 'lite') return;
    if (e.pointerType === 'touch' && e.buttons === 0 && !e.isPrimary) return;
    lastEvent = e;
    if (pending) return;
    pending = true;
    requestAnimationFrame(flush);
  }, { passive: true });

  ['pointerup', 'pointercancel', 'pointerleave'].forEach((name) => {
    document.addEventListener(name, () => { setTimeout(() => lit(null), name === 'pointerup' ? 120 : 0); }, { passive: true });
  });

  document.addEventListener('scroll', () => {
    if (current) {
      const rect = current.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) lit(null);
    }
  }, { passive: true, capture: true });

  /* ---------------- 重渲染后自动补齐：只扫新增的节点，不再每次整页扫描 ---------------- */
  let timer = 0;
  const pendingNodes = [];
  const mo = new MutationObserver((records) => {
    let added = 0;
    for (const record of records) {
      if (!record.addedNodes || !record.addedNodes.length) continue;
      for (const node of record.addedNodes) {
        if (node.nodeType === 1) { pendingNodes.push(node); added += 1; }
      }
    }
    if (!added) return;
    if (pendingNodes.length > 400) pendingNodes.length = 400;
    if (timer) return;
    timer = setTimeout(() => {
      timer = 0;
      const batch = pendingNodes.splice(0);
      if (!batch.length) return;
      if (batch.length > 24) {
        upgrade(document);
      } else {
        for (const node of batch) {
          if (node.isConnected) upgrade(node);
        }
      }
    }, 90);
  });

  function boot() {
    applyMode();
    upgrade(document);
    mo.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', () => { lit(null); applyMode(); }, { passive: true });

    // 掉帧看门狗：启动稳定后连续 90 帧里超过 16 帧低于约 28fps，就自动切到流畅模式并记住，下次启动直接生效
    let frames = 0;
    let slow = 0;
    let counted = 0;
    let last = performance.now();
    function watch(now) {
      const dt = now - last;
      last = now;
      if (frames < 12) { frames += 1; requestAnimationFrame(watch); return; }
      if (dt > 0 && document.visibilityState === 'visible') {
        counted += 1;
        if (dt > 36) slow += 1;
        if (counted >= 90) {
          let stored = null;
          try { stored = localStorage.getItem('xingxing.fx'); } catch (e) {}
          if (slow > 16 && stored === null && root.getAttribute('data-fx') !== 'lite') {
            try { localStorage.setItem('xingxing.fxAutoLite', '1'); } catch (e) {}
            applyMode();
            lit(null);
          }
          return;
        }
      }
      requestAnimationFrame(watch);
    }
    requestAnimationFrame(watch);
  }

  window.GlassLab = {
    upgrade,
    setMode(value) {
      try {
        if (value === 'auto') {
          localStorage.removeItem('xingxing.fx');
          localStorage.removeItem('xingxing.fxAutoLite');
        } else {
          localStorage.setItem('xingxing.fx', value);
          // 用户主动选了「全开」，清掉自动流畅标记
          if (value === 'full') localStorage.removeItem('xingxing.fxAutoLite');
        }
      } catch (e) {}
      applyMode();
      lit(null);
    },
    getMode() { return mode(); },
    refresh: () => upgrade(document)
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();