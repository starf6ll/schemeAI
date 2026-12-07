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
let authRequest;
let feedbackTimer;
const copyTimers = new WeakMap();
let selectedDocs = page === 'docs' ? location.hash : '';
const w = () => words[lang];
const context = () => ({ lang, mode, base, models });
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const motionCurve = 'cubic-bezier(.22, 1, .36, 1)';

function updateModels() {
  if (page !== 'models') return;
  const search = query.trim().toLowerCase();
  const matches = models.filter(({ id, name }) => `${id} ${name || ''}`.toLowerCase().includes(search));
  const rows = root.querySelector('[data-rows]');
  if (!rows) return;
  root.querySelector('[data-search]').value = query;
  root.querySelector('[data-count]').textContent = String(matches.length);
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
  if (keyDraft) main.querySelector('#access-key').value = keyDraft;
  if (openFaq) setFaq(main.querySelector(`[aria-controls="${openFaq}"]`), true);
  updateModels();
  if (page === 'dashboard' && account) root.querySelector('[data-session]').innerHTML = accountView(w(), context(), account, key);
  updateDocLocation();
  appear(main.firstElementChild, { distance: 4, duration: 200 });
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

async function ackNotice(button) {
  if (!key) return;
  button.disabled = true;
  try {
    const response = await fetch('/v1/account/notices/ack', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: button.dataset.noticeAck }),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw Error('failed');
    feedback(w().noticeConfirmed);
    await verifyKey(key, { isRefresh: true });
  } catch {
    feedback(w().noticeFailed);
  } finally {
    button.disabled = false;
  }
}

async function submitAdmin(form) {
  const data = new FormData(form);
  const status = form.querySelector('[data-admin-status]');
  const result = form.querySelector('[data-admin-result]');
  const secret = String(data.get('secret') || '').trim();
  const keys = String(data.get('keys') || '').trim();
  const order = String(data.get('order') || '').trim();
  status.textContent = '';
  result.textContent = '';
  if (!keys) { status.textContent = w().adminEmptyKeys; return; }
  if (!order) { status.textContent = w().adminEmptyOrder; return; }
  const pending = form.querySelector('button[type="submit"]');
  pending.disabled = true;
  try {
    const response = await fetch('/api/admin/notices', {
      method: 'POST',
      headers: { 'x-admin-secret': secret, 'content-type': 'application/json' },
      body: JSON.stringify({ keys, order }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(body?.error?.message || 'failed');
    result.innerHTML = `<p><strong>${w().adminAttached}</strong> ${Number(body.attached) || 0}</p>${Number(body.missing) ? `<p><strong>${w().adminMissing}</strong> ${Number(body.missing)}</p>` : ''}`;
  } catch {
    status.textContent = w().adminError;
  } finally {
    pending.disabled = false;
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

async function copyText(button) {
  try {
    await navigator.clipboard.writeText(button.dataset.copy);
    clearTimeout(copyTimers.get(button));
    button.dataset.copied = '';
    copyTimers.set(button, setTimeout(() => { delete button.dataset.copied; }, 1600));
    feedback(w().copied);
  } catch { feedback(w().copyFailed); }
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
  button.querySelector('.ripple-ink')?.remove();
  const circle = document.createElement('span');
  circle.className = 'ripple-ink';
  circle.setAttribute('aria-hidden', 'true');
  Object.assign(circle.style, { width: `${2 * radius}px`, height: `${2 * radius}px`, left: `${x - radius}px`, top: `${y - radius}px` });
  button.append(circle);
  const animation = circle.animate([{ opacity: .8, transform: 'scale(.05)' }, { opacity: 0, transform: 'scale(1)' }], { duration: 420, easing: motionCurve });
  animation.onfinish = () => circle.remove();
}

root.addEventListener('pointerdown', (event) => {
  const button = event.target.closest('[data-ripple]');
  if (event.isPrimary && event.button === 0 && button) ripple(button, event);
}, { passive: true });

root.addEventListener('click', (event) => {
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
  if (button.hasAttribute('data-notice-ack')) ackNotice(button);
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
  if (event.target.matches('[data-admin]')) {
    event.preventDefault();
    submitAdmin(event.target);
    return;
  }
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
  if (page === 'models' || page === 'dashboard') {
    // Keep the prerendered rows on-screen while loading the same local dataset for search.
    try { models = (await import('/catalog-snapshot.mjs')).default; } catch { /* the unenhanced page still works */ }
  }
  if (lang !== doc.lang) render();
  else updateMode(root.querySelector('[data-endpoint-panel]'));
  if (page === 'models') { updateModels(); loadCatalog(); }
  if (page === 'dashboard' && key) verifyKey(key);
  if (page === 'docs') {
    updateDocLocation();
    addEventListener('hashchange', () => { selectedDocs = location.hash; updateDocLocation(); });
  }
  const main = root.querySelector('main');
  const featured = main.querySelector('.hero');
  if (featured) {
    appear(featured.querySelector('.hero-copy'));
    appear(featured.querySelector('.hero-art'), { delay: 48 });
  } else {
    appear(main.firstElementChild);
    if (!location.hash) appear(main.children[1], { delay: 48 });
  }
}
start();
