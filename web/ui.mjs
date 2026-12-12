import { words } from './content.mjs';
import { accountView, catalogRows, docsLabel, footerCaption, historySection, icon, loginForm, noticeSections, pages } from './views.mjs';

const root = document.querySelector('#site');
const doc = document.documentElement;
const page = doc.dataset.page;
const base = doc.dataset.apiBase;
const memory = new Map();
function save(store, key, value) {
  memory.set(key, value);
  try { value ? window[store].setItem(key, value) : window[store].removeItem(key); } catch { /* use memory */ }
}
function load(store, key) {
  try { return window[store].getItem(key) || memory.get(key); } catch { return memory.get(key); }
}

// The linked account has to survive a closed tab, so the key lives in
// localStorage. Old builds used sessionStorage (lost on close) and an even older
// one used freezer-api-key; both are migrated on the next visit.
const sessionKey = 'freezer-session';
const legacySessionKey = 'freezer-api-key';

function saveSession(value) {
  save('sessionStorage', sessionKey, '');
  save('localStorage', legacySessionKey, '');
  save('localStorage', sessionKey, value);
}

function loadSession() {
  const candidates = [
    ['localStorage', sessionKey],
    ['sessionStorage', sessionKey],
    ['localStorage', legacySessionKey],
  ];
  for (const [store, name] of candidates) {
    const value = load(store, name);
    if (!value) continue;
    saveSession(value);
    return value;
  }
  return '';
}

let lang = load('localStorage', 'freezer-locale') === 'en' ? 'en' : 'ru';
let mode = load('localStorage', 'freezer-format') === 'claude' ? 'claude' : 'openai';
let key = loadSession();
let models = [];
let catalogSynced = false;
let requestedCatalog = false;
let query = '';
let account;
let apiStatus = null;
let authRequest;
let feedbackTimer;
const copyTimers = new WeakMap();
let revealObserver;
let tickerFx;
let matrixFx;
let selectedDocs = page === 'docs' ? location.hash : '';
const w = () => words[lang];
const context = () => ({ lang, mode, base, models, key });
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const motionCurve = 'cubic-bezier(.05, .7, .1, 1)';

function updateModels() {
  if (page !== 'models') return;
  const search = query.trim().toLowerCase();
  const matches = models.filter(({ id, name }) => `${id} ${name || ''}`.toLowerCase().includes(search));
  const rows = root.querySelector('[data-rows]');
  if (!rows) return;
  root.querySelector('[data-search]').value = query;
  const count = root.querySelector('[data-count]');
  const nextCount = String(matches.length);
  if (count.textContent !== nextCount) {
    count.textContent = nextCount;
    if (!reducedMotion.matches) {
      count.animate([
        { transform: 'scale(.84)', opacity: .55 },
        { transform: 'none', opacity: 1 },
      ], { duration: 260, easing: motionCurve });
    }
  }
  root.querySelector('[data-catalog-notice]').hidden = catalogSynced;
  rows.innerHTML = catalogRows(w(), matches);
}

function appear(node, { distance = 6, duration = 240, delay = 0 } = {}) {
  if (!node?.animate || reducedMotion.matches) return;
  node.getAnimations().forEach((animation) => animation.cancel());
  node.animate([
    { opacity: .7, transform: `translateY(${distance}px)` },
    { opacity: 1, transform: 'none' },
  ], { duration, delay, easing: motionCurve, fill: 'backwards' });
}

function syncThemeColor() {
  const color = doc.dataset.theme === 'dark' ? '#0f0f0e' : '#f4f4ef';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
}

function setupReveal() {
  revealObserver?.disconnect();
  const nodes = [...root.querySelectorAll('[data-reveal]')];
  if (!nodes.length) return;
  for (const node of nodes) {
    node.querySelectorAll('.step-list > li, .link-rows > .link-row, .faq-list > .faq-item').forEach((child, index) => child.style.setProperty('--i', String(index)));
  }
  if (!('IntersectionObserver' in window) || reducedMotion.matches) {
    for (const node of nodes) node.classList.add('is-in');
    return;
  }
  doc.classList.add('js');
  revealObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('is-in');
      revealObserver.unobserve(entry.target);
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: .12 });
  for (const node of nodes) revealObserver.observe(node);
}

// The ticker keeps its own small physics loop: hovering bleeds the speed off
// instead of freezing it, and leaving spins it back up from where it stopped.
function setupTicker() {
  tickerFx?.destroy();
  tickerFx = null;
  if (page !== 'home' || reducedMotion.matches) return;
  const ticker = root.querySelector('[data-ticker]');
  const track = ticker?.querySelector('.ticker-track');
  const group = track?.querySelector('.ticker-group');
  if (!ticker || !track || !group) return;

  let half = 0;
  let offset = 0;
  let velocity = 0;
  let active = null;
  let hovered = false;
  let inView = true;
  let running = false;
  let raf = 0;
  let last = 0;
  let pressTimer = 0;
  let pressItem = null;
  let pressHeld = false;
  let drag = null;
  let gliding = false;

  const speed = () => Math.min(64, Math.max(24, half / 70));
  const draw = () => { track.style.transform = `translate3d(${-offset}px, 0, 0)`; };
  const measure = () => {
    const next = group.getBoundingClientRect().width;
    if (!next) return;
    half = next;
    offset = offset % half;
    draw();
  };
  const frame = (now) => {
    raf = 0;
    if (!running || drag?.active) return;
    if (!last) last = now;
    const dt = Math.min((now - last) / 1000, .05);
    last = now;
    const goal = hovered ? 0 : speed();
    const ease = 1 - Math.exp(-dt / (gliding ? 1.35 : hovered ? .22 : .4));
    velocity += (goal - velocity) * ease;
    if (gliding && Math.abs(velocity - goal) < 6) gliding = false;
    if (hovered && Math.abs(velocity) < .08) velocity = 0;
    if (half) {
      offset = ((offset + velocity * dt) % half + half) % half;
      draw();
    }
    if (!hovered || velocity > 0 || gliding) raf = requestAnimationFrame(frame);
    else { running = false; last = 0; }
  };
  const start = () => {
    if (running || drag?.active || reducedMotion.matches || document.hidden) return;
    running = true;
    last = 0;
    raf = requestAnimationFrame(frame);
  };
  const stop = () => {
    running = false;
    last = 0;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
  const sync = () => { if (inView && !document.hidden) start(); else stop(); };
  const setActive = (item) => {
    if (item === active) return;
    active?.classList.remove('is-active');
    active = item;
    ticker.classList.toggle('is-touching', Boolean(item));
    item?.classList.add('is-active');
    hovered = Boolean(item);
    start();
  };
  const onOver = (event) => {
    if (event.pointerType === 'touch') return;
    const item = event.target.closest('.ticker-item');
    if (item) setActive(item);
  };
  const onOut = (event) => {
    if (event.pointerType !== 'mouse') return;
    const item = event.target.closest('.ticker-item');
    if (!item) return;
    const next = event.relatedTarget?.closest?.('.ticker-item');
    if (next && next !== item) return;
    setActive(null);
  };
  const onLeave = (event) => {
    if (event.pointerType === 'mouse') setActive(null);
  };

  // Phones get the hover state after a short press and hold: a regular tap
  // stays passive, while holding an item slows the ticker and highlights it.
  // Holding and dragging scrubs the strip in either direction with inertia;
  // the two identical groups keep the loop infinite.
  const cancelPress = () => {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = 0;
    pressItem = null;
  };
  const releasePress = () => {
    cancelPress();
    if (pressHeld) {
      pressHeld = false;
      setActive(null);
    }
  };
  const beginDrag = () => {
    if (!drag || drag.active) return;
    drag.active = true;
    stop();
    cancelPress();
    pressHeld = false;
    setActive(null);
    ticker.classList.add('is-dragging');
  };
  const finishDrag = () => {
    const wasDragging = Boolean(drag?.active);
    const next = wasDragging ? drag.velocity : 0;
    drag = null;
    ticker.classList.remove('is-dragging');
    if (wasDragging) {
      velocity = Math.max(-1600, Math.min(1600, next));
      gliding = Math.abs(velocity) > 30;
      if (!gliding) velocity = 0;
      start();
    }
    releasePress();
  };
  const cancelDrag = () => {
    const wasDragging = Boolean(drag?.active);
    drag = null;
    ticker.classList.remove('is-dragging');
    if (wasDragging) {
      velocity = 0;
      gliding = false;
      start();
    }
    releasePress();
  };
  const onDown = (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (drag) {
      drag = null;
      ticker.classList.remove('is-dragging');
    }
    const item = event.target.closest('.ticker-item');
    drag = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startOffset: offset,
      lastRaw: offset,
      lastTime: performance.now(),
      velocity: 0,
      active: false,
    };
    if (event.pointerType === 'mouse' || !item) return;
    releasePress();
    pressItem = item;
    pressTimer = setTimeout(() => {
      pressTimer = 0;
      if (!pressItem || drag?.active) return;
      pressHeld = true;
      setActive(pressItem);
    }, 260);
  };
  const onMove = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        drag = null;
        releasePress();
        return;
      }
      if (Math.abs(dx) < 6 || Math.abs(dx) <= Math.abs(dy)) return;
      beginDrag();
      drag.lastRaw = drag.startOffset - dx;
      drag.lastTime = performance.now();
      drag.velocity = 0;
    } else {
      const now = performance.now();
      const elapsed = Math.max(.001, (now - drag.lastTime) / 1000);
      const raw = drag.startOffset - dx;
      drag.velocity = (raw - drag.lastRaw) / elapsed;
      drag.lastRaw = raw;
      drag.lastTime = now;
    }
    if (half) {
      offset = ((drag.startOffset - dx) % half + half) % half;
      draw();
    }
  };
  const onUp = (event) => {
    if (drag && event.pointerId !== drag.id) return;
    finishDrag();
  };
  const onCancel = (event) => {
    if (drag && event.pointerId !== drag.id) return;
    cancelDrag();
  };
  const onDragStart = (event) => event.preventDefault();
  const onVisibility = () => {
    if (document.hidden) cancelDrag();
    sync();
  };
  track.addEventListener('pointerover', onOver);
  track.addEventListener('pointerout', onOut);
  track.addEventListener('pointerleave', onLeave);
  track.addEventListener('pointerdown', onDown, { passive: true });
  track.addEventListener('dragstart', onDragStart);
  addEventListener('pointermove', onMove, { passive: true });
  addEventListener('pointerup', onUp, { passive: true });
  addEventListener('pointercancel', onCancel, { passive: true });
  addEventListener('blur', cancelDrag);
  document.addEventListener('visibilitychange', onVisibility);
  const observer = 'IntersectionObserver' in window ? new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    sync();
  }, { threshold: 0 }) : null;
  observer?.observe(ticker);
  const resizeObserver = 'ResizeObserver' in window ? new ResizeObserver(measure) : null;
  resizeObserver?.observe(group);
  addEventListener('resize', measure, { passive: true });
  document.fonts?.ready.then(measure).catch(() => {});
  measure();
  start();

  tickerFx = {
    destroy() {
      stop();
      observer?.disconnect();
      resizeObserver?.disconnect();
      removeEventListener('resize', measure);
      document.removeEventListener('visibilitychange', onVisibility);
      track.removeEventListener('pointerover', onOver);
      track.removeEventListener('pointerout', onOut);
      track.removeEventListener('pointerleave', onLeave);
      track.removeEventListener('pointerdown', onDown);
      track.removeEventListener('dragstart', onDragStart);
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerup', onUp);
      removeEventListener('pointercancel', onCancel);
      removeEventListener('blur', cancelDrag);
      cancelPress();
      drag = null;
      gliding = false;
      track.style.transform = '';
      ticker.classList.remove('is-touching');
      active?.classList.remove('is-active');
    },
  };
}

// Matrix digital rain behind the home page: fixed glyph columns fall on a grid
// with a fading tail behind each head. 30fps cap, capped DPR and column count;
// reduced motion never sees it.
function setupMatrixRain() {
  matrixFx?.destroy();
  matrixFx = null;
  if (page !== 'home' || reducedMotion.matches) return;
  const layer = document.createElement('div');
  layer.className = 'rain-layer';
  layer.setAttribute('aria-hidden', 'true');
  const canvas = document.createElement('canvas');
  canvas.className = 'matrix-rain';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return;
  layer.append(canvas);
  document.body.prepend(layer);

  // Half-width katakana, digits and a few code marks: the classic rain alphabet.
  const glyphs = [...'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789{}<>/+=*;:#$[]()|'];
  let width = 0;
  let height = 0;
  let dpr = 1;
  let fontSize = 14;
  let rowHeight = 17;
  let columns = [];
  let running = false;
  let raf = 0;
  let lastDraw = 0;
  let resizeFrame = 0;
  let scrollFrame = 0;
  const colors = { head: '#8b96ff', trail: '#8b96ff' };
  const light = () => doc.dataset.theme === 'light';
  const pick = () => glyphs[(Math.random() * glyphs.length) | 0];

  const readColors = () => {
    const style = getComputedStyle(doc);
    colors.trail = style.getPropertyValue('--accent').trim() || '#8b96ff';
    colors.head = (light() ? colors.trail : style.getPropertyValue('--ink').trim()) || colors.trail;
  };
  const reset = (column, initial = false) => {
    const rows = Math.max(1, Math.ceil(height / rowHeight));
    column.head = initial ? -2 + Math.random() * (rows + 2) : -4 - Math.random() * rows * .7;
    column.speed = 4.5 + Math.random() * 7.5;
    column.alpha = .55 + Math.random() * .4;
    column.length = 8 + ((Math.random() * 16) | 0);
    column.row = Math.floor(column.head);
    column.glyphs = Array.from({ length: column.length }, pick);
  };
  const seed = () => {
    fontSize = width < 560 ? 12 : width < 1100 ? 13 : 15;
    rowHeight = Math.max(12, Math.round(fontSize * 1.18));
    const spacing = Math.max(17, Math.round(fontSize * 1.55));
    const count = Math.min(width < 560 ? 30 : 120, Math.max(8, Math.ceil(width / spacing)));
    columns = Array.from({ length: count }, (_, index) => {
      const column = { x: Math.round((index + .5) * (width / count)) };
      reset(column, true);
      return column;
    });
  };
  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    seed();
    lastDraw = 0;
  };
  const frame = (now) => {
    raf = 0;
    if (!running) return;
    raf = requestAnimationFrame(frame);
    if (now - lastDraw < 33) return;
    const dt = Math.min((now - lastDraw) / 1000, .08);
    lastDraw = now;

    ctx.clearRect(0, 0, width, height);
    ctx.font = `500 ${fontSize}px "Cascadia Mono", "SFMono-Regular", Consolas, monospace`;
    ctx.textBaseline = 'top';
    const rows = Math.ceil(height / rowHeight);
    const dim = light() ? .9 : 1;

    for (const column of columns) {
      column.head += column.speed * dt;
      if (column.head > rows + column.length + 2) { reset(column); continue; }
      const nextRow = Math.floor(column.head);
      if (nextRow !== column.row) {
        const diff = nextRow - column.row;
        if (diff > 0) {
          for (let k = 0; k < Math.min(diff, 4); k++) column.glyphs.unshift(pick());
          column.glyphs.length = Math.min(column.glyphs.length, column.length);
        } else {
          column.glyphs = Array.from({ length: column.length }, pick);
        }
        column.row = nextRow;
      }
      for (let i = 0; i < column.length; i++) {
        const row = column.row - i;
        if (row < 0) break;
        if (row > rows) continue;
        const fade = 1 - i / column.length;
        const alpha = (i === 0 ? .9 : .5 * fade * fade) * column.alpha * dim;
        if (alpha < .02) break;
        ctx.globalAlpha = Math.min(.95, alpha);
        ctx.fillStyle = i === 0 ? colors.head : colors.trail;
        ctx.fillText(column.glyphs[i] || column.glyphs[0], column.x, row * rowHeight);
      }
    }
    ctx.globalAlpha = 1;
  };
  const start = () => {
    if (running || reducedMotion.matches || document.hidden) return;
    running = true;
    lastDraw = 0;
    raf = requestAnimationFrame(frame);
  };
  const stop = () => {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
  const queueResize = () => {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; resize(); });
  };
  const onVisibility = () => { if (document.hidden) stop(); else start(); };

  // The rain is fixed to the viewport. As the home page scrolls down it fades
  // out; scrolling back to the top brings it back. The page background is left
  // untouched in both themes.
  const updateScroll = () => {
    scrollFrame = 0;
    const span = Math.max(1, window.innerHeight * .9);
    const progress = Math.min(1, Math.max(0, window.scrollY / span));
    canvas.style.opacity = String(1 - progress);
    if (progress >= .995) stop();
    else start();
  };
  const onScroll = () => {
    if (!scrollFrame) scrollFrame = requestAnimationFrame(updateScroll);
  };

  addEventListener('resize', queueResize, { passive: true });
  addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('visibilitychange', onVisibility);
  readColors();
  resize();
  updateScroll();
  start();

  matrixFx = {
    refresh() {
      readColors();
      updateScroll();
      // Let the old theme's trails fade instead of leaving a frozen two-tone frame.
      lastDraw = 0;
    },
    destroy() {
      stop();
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      if (scrollFrame) cancelAnimationFrame(scrollFrame);
      removeEventListener('resize', queueResize);
      removeEventListener('scroll', onScroll);
      document.removeEventListener('visibilitychange', onVisibility);
      layer.remove();
    },
  };
}

function setupHomeFx() {
  setupTicker();
  setupMatrixRain();
}

function updateMode(panel, animate = false) {
  if (!panel) return;
  panel.querySelector('.segments').dataset.mode = mode;
  for (const button of panel.querySelectorAll('[data-mode-option]')) button.setAttribute('aria-pressed', String(button.dataset.modeOption === mode));
  const endpoint = mode === 'claude' ? base : `${base}/v1`;
  const url = panel.querySelector('[data-endpoint]');
  if (animate && url.textContent !== endpoint) appear(url, { distance: 2, duration: 180 });
  url.textContent = endpoint;
  url.title = endpoint;
  panel.querySelector('[data-copy]').dataset.copy = endpoint;
}

function render() {
  doc.lang = lang;
  const titles = w();
  document.title = page === 'home' ? 'FreezerAI' : `${titles[page] || titles.notFound} | FreezerAI`;
  const language = root.querySelector('[data-language]');
  language.dataset.locale = lang;
  language.setAttribute('aria-label', titles.language);
  root.querySelector('[data-theme-toggle]').setAttribute('aria-label', titles.theme);
  root.querySelector('.skip-link').textContent = titles.skip;
  root.querySelector('[data-footer-caption]').textContent = footerCaption(lang);
  root.querySelector('[data-footer-privacy]').textContent = titles.privacy;
  for (const link of root.querySelectorAll('[data-nav-page]')) {
    const label = titles[link.dataset.navPage];
    link.setAttribute('aria-label', label);
    link.querySelector('.nav-label').textContent = label;
    const short = link.querySelector('.nav-label-short');
    if (short) short.textContent = docsLabel(lang);
  }
  const main = root.querySelector('main');
  const keyDraft = main.querySelector('#access-key')?.value;
  const openFaq = main.querySelector('.faq-trigger[aria-expanded="true"]')?.getAttribute('aria-controls');
  main.innerHTML = pages[page](titles, context());
  if (page === 'dashboard' && apiStatus !== null) {
    const banner = main.querySelector('[data-api-alert]');
    if (banner) banner.hidden = !apiStatus;
  }
  if (keyDraft) main.querySelector('#access-key').value = keyDraft;
  if (openFaq) setFaq(main.querySelector(`[aria-controls="${openFaq}"]`), true);
  updateModels();
  if (page === 'dashboard' && account) root.querySelector('[data-session]').innerHTML = accountView(w(), context(), account, key);
  updateDocLocation();
  setupReveal();
  setupHomeFx();
  if (!main.firstElementChild?.classList.contains('hero')) appear(main.firstElementChild, { distance: 4, duration: 200 });
}

function updateDocLocation() {
  for (const link of root.querySelectorAll('.reference-nav a')) {
    if (link.hash === selectedDocs) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}

async function loadCatalog() {
  if (requestedCatalog) return;
  requestedCatalog = true;
  try {
    const response = await fetch('/site-data/models', { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return;
    const data = (await response.json()).data;
    if (!Array.isArray(data)) return;
    models = data;
    catalogSynced = !models.length || models.some(({ source }) => source === 'upstream' || source === 'configured');
    updateModels();
    const accountModels = root.querySelector('[data-account-models]');
    if (accountModels) accountModels.innerHTML = catalogRows(w(), models.slice(0, 4));
  } catch { /* The saved snapshot is already available. */ }
}

async function checkApiStatus() {
  try {
    const response = await fetch('/site-data/status', { cache: 'no-store', signal: AbortSignal.timeout(9000) });
    if (!response.ok) { apiStatus = null; return; }
    const status = await response.json();
    apiStatus = status.ok === false;
    const banner = root.querySelector('[data-api-alert]');
    if (banner) banner.hidden = !apiStatus;
  } catch {
    // A failed check says nothing about the upstream; keep the banner hidden.
    apiStatus = null;
  }
}

async function verifyKey(candidate, { isRefresh = false } = {}) {
  authRequest?.abort();
  const controller = new AbortController();
  authRequest = controller;
  const status = (message) => { const node = root.querySelector('[data-auth-status]'); if (node) node.textContent = message; };
  const pending = root.querySelector(isRefresh ? '[data-refresh]' : '[data-login] button[type="submit"]');
  if (pending) pending.disabled = true;
  if (!isRefresh) status(w().loading);
  try {
    if (!/^sk-[A-Za-z0-9]{1,125}$/.test(candidate)) throw Error('invalid');
    const response = await fetch('/v1/account', { headers: { Authorization: `Bearer ${candidate}` }, cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
    if (!response.ok) throw Error(response.status === 401 ? 'invalid' : 'unavailable');
    const value = await response.json();
    if (!Number.isFinite(value.balance)) throw Error('unavailable');
    if (controller.signal.aborted) return;
    key = candidate;
    account = value;
    saveSession(key);
    const session = root.querySelector('[data-session]');
    if (isRefresh && session.querySelector('.account-layout')) {
      const balance = session.querySelector('.balance-number');
      if (balance) balance.textContent = new Intl.NumberFormat(lang).format(value.balance);
      const history = session.querySelector('.history');
      if (history) history.outerHTML = historySection(w(), context(), value.history);
      const notices = session.querySelector('[data-notices]');
      if (notices) notices.innerHTML = noticeSections(w(), value.notices);
    } else {
      session.innerHTML = accountView(w(), context(), account, key);
      if (!isRefresh) appear(session);
    }
    loadCatalog();
    if (isRefresh) root.querySelector('[data-refresh]')?.focus();
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error.message === 'invalid' && key) {
      key = '';
      account = undefined;
      saveSession('');
      root.querySelector('[data-session]').innerHTML = loginForm(w());
    }
    status(error.message === 'invalid' ? w().invalid : w().unavailable);
  } finally {
    if (pending) pending.disabled = false;
  }
}

function feedback(message) {
  clearTimeout(feedbackTimer);
  const toast = root.querySelector('[data-toast]');
  toast.textContent = message;
  toast.setAttribute('data-visible', '');
  const announcement = root.querySelector('[data-announcement]');
  announcement.textContent = message;
  feedbackTimer = setTimeout(() => { toast.removeAttribute('data-visible'); announcement.textContent = ''; }, 2200);
}

// Phones on the plain-HTTP LAN preview have no navigator.clipboard, so the
// hidden textarea fallback keeps the copy buttons working there too.
function legacyCopy(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  Object.assign(area.style, { position: 'fixed', top: '0', left: '-9999px', opacity: '0' });
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  return ok;
}

async function copyText(button) {
  const text = button.dataset.copy;
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch { ok = false; }
  if (!ok) ok = legacyCopy(text);
  if (!ok) { feedback(w().copyFailed); return; }
  clearTimeout(copyTimers.get(button));
  button.dataset.copied = '';
  copyTimers.set(button, setTimeout(() => { delete button.dataset.copied; }, 1600));
  feedback(w().copied);
}

function setFaq(button, expanded) {
  button.setAttribute('aria-expanded', String(expanded));
  button.nextElementSibling.setAttribute('aria-hidden', String(!expanded));
}

function ripple(button, event) {
  if (!button.animate || reducedMotion.matches || button.disabled) return;
  const rect = button.getBoundingClientRect();
  const pointer = event.type === 'pointerdown';
  const x = pointer ? event.clientX - rect.left : rect.width / 2;
  const y = pointer ? event.clientY - rect.top : rect.height / 2;
  const radius = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y));
  button.querySelector('.ripple-glow')?.remove();
  const glow = document.createElement('span');
  glow.className = 'ripple-glow';
  glow.setAttribute('aria-hidden', 'true');
  Object.assign(glow.style, { width: `${2 * radius}px`, height: `${2 * radius}px`, left: `${x - radius}px`, top: `${y - radius}px` });
  button.append(glow);
  const animation = glow.animate([
    { opacity: 0, transform: 'scale(.04)' },
    { opacity: .85, transform: 'scale(.38)', offset: .22 },
    { opacity: 0, transform: 'scale(1)' },
  ], { duration: 560, easing: motionCurve });
  animation.onfinish = () => glow.remove();
}

root.addEventListener('pointerdown', (event) => {
  const button = event.target.closest('[data-ripple]');
  if (event.isPrimary && event.button === 0 && button) ripple(button, event);
}, { passive: true });

root.addEventListener('click', (event) => {
  const anchor = event.target.closest('a[href^="#"]');
  if (anchor && anchor.hash.length > 1) {
    const target = document.getElementById(decodeURIComponent(anchor.hash.slice(1)));
    if (target) {
      event.preventDefault();
      if (anchor.closest('.reference-nav')) {
        selectedDocs = anchor.hash;
        updateDocLocation();
      }
      target.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
      target.focus({ preventScroll: true });
      if (location.hash !== anchor.hash) history.pushState(null, '', anchor.hash);
    }
  }
  const surface = event.target.closest('[data-ripple]');
  if (event.detail === 0 && surface) ripple(surface, event);
  const button = event.target.closest('button');
  const toc = event.target.closest('.reference-nav a');
  if (toc) {
    selectedDocs = toc.hash;
    updateDocLocation();
  }
  if (!button) return;
  if (button.matches('.faq-trigger')) {
    const expanded = button.getAttribute('aria-expanded') === 'true';
    for (const other of root.querySelectorAll('.faq-trigger[aria-expanded="true"]')) if (other !== button) setFaq(other, false);
    setFaq(button, !expanded);
  }
  if (button.hasAttribute('data-copy')) copyText(button);
  if (button.hasAttribute('data-theme-toggle')) {
    doc.dataset.theme = doc.dataset.theme === 'light' ? 'dark' : 'light';
    save('localStorage', 'freezer-theme', doc.dataset.theme);
    syncThemeColor();
    matrixFx?.refresh();
  }
  if (button.hasAttribute('data-language')) {
    lang = lang === 'ru' ? 'en' : 'ru';
    save('localStorage', 'freezer-locale', lang);
    render();
  }
  if (button.hasAttribute('data-mode-option')) {
    mode = button.dataset.modeOption;
    save('localStorage', 'freezer-format', mode);
    updateMode(button.closest('[data-endpoint-panel]'), true);
  }
  if (button.hasAttribute('data-key-visibility')) {
    const input = button.parentElement.querySelector('input');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    const glyph = button.querySelector('use');
    if (glyph) glyph.setAttribute('href', `/symbols.svg#${show ? 'visibility_off' : 'visibility'}`);
    else button.innerHTML = icon(show ? 'visibility_off' : 'visibility');
    button.setAttribute('aria-label', show ? w().hideKey : w().showKey);
  }
  if (button.hasAttribute('data-refresh')) verifyKey(key, { isRefresh: true });
  if (button.hasAttribute('data-sign-out')) {
    authRequest?.abort();
    key = '';
    account = undefined;
    saveSession('');
    render();
    root.querySelector('#access-key')?.focus();
  }
});

root.addEventListener('submit', (event) => {
  if (!event.target.matches('[data-login]')) return;
  event.preventDefault();
  verifyKey(String(new FormData(event.target).get('key')).trim());
});
root.addEventListener('input', (event) => {
  if (!event.target.matches('[data-search]')) return;
  query = event.target.value;
  updateModels();
});

async function start() {
  syncThemeColor();
  // Keep the prerendered rows on-screen while loading the same local dataset for
  // search, language switches and the home page count.
  try { models = (await import('/catalog-snapshot.mjs')).default; } catch { /* the unenhanced page still works */ }
  if (lang !== doc.lang) render();
  else updateMode(root.querySelector('[data-endpoint-panel]'));
  // The prerendered docs ship placeholders; a saved key is injected on load.
  if (page === 'docs' && key) render();
  if (page === 'models') { updateModels(); loadCatalog(); }
  if (page === 'dashboard' && key) verifyKey(key);
  if (page === 'dashboard') checkApiStatus();
  if (page === 'docs') {
    updateDocLocation();
    addEventListener('hashchange', () => { selectedDocs = location.hash; updateDocLocation(); });
  }
  setupReveal();
  setupHomeFx();
  reducedMotion.addEventListener?.('change', setupHomeFx);
  const main = root.querySelector('main');
  if (!main.querySelector('.hero')) {
    appear(main.firstElementChild);
    if (!location.hash) appear(main.children[1], { delay: 48 });
  }
}
start();
