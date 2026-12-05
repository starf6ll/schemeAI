import { words } from './content.mjs';
import { accountView, catalogRows, icon, loginForm, renderPage } from './views.mjs';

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

let lang = load('localStorage', 'freezer-locale') === 'en' ? 'en' : 'ru';
let mode = load('localStorage', 'freezer-format') === 'claude' ? 'claude' : 'openai';
let key = load('sessionStorage', 'freezer-session') || '';
let models = [];
let catalogSynced = false;
let requestedCatalog = false;
let query = '';
let account;
let authRequest;
let feedbackTimer;
let selectedDocs = '';
const w = () => words[lang];
const context = () => ({ lang, mode, base, models });
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

// Old versions persisted the secret across browser sessions. Remove that copy.
save('localStorage', 'freezer-api-key', '');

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

function updateMode(panel) {
  if (!panel) return;
  panel.querySelector('.segments').dataset.mode = mode;
  for (const button of panel.querySelectorAll('[data-mode-option]')) button.setAttribute('aria-pressed', String(button.dataset.modeOption === mode));
  const endpoint = mode === 'claude' ? base : `${base}/v1`;
  const url = panel.querySelector('[data-endpoint]');
  url.textContent = endpoint;
  url.title = endpoint;
  panel.querySelector('[data-copy]').dataset.copy = endpoint;
}

function render() {
  doc.lang = lang;
  const titles = w();
  document.title = page === 'home' ? 'FreezerAI' : `${titles[page] || titles.notFound} | FreezerAI`;
  root.innerHTML = renderPage(page, context());
  updateModels();
  if (page === 'dashboard' && account) root.querySelector('[data-session]').innerHTML = accountView(w(), context(), account, key);
  if (page === 'docs' && selectedDocs) root.querySelector(`.reference-nav a[href="${CSS.escape(selectedDocs)}"]`)?.setAttribute('aria-current', 'location');
}

async function loadCatalog() {
  if (requestedCatalog) return;
  requestedCatalog = true;
  try {
    const response = await fetch('/site-data/models', { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return;
    const data = (await response.json()).data;
    if (!Array.isArray(data) || !data.length) return;
    models = data;
    catalogSynced = models.some(({ source }) => source === 'upstream' || source === 'configured');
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
    save('sessionStorage', 'freezer-session', key);
    root.querySelector('[data-session]').innerHTML = accountView(w(), context(), account, key);
    loadCatalog();
    if (isRefresh) root.querySelector('[data-refresh]')?.focus();
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error.message === 'invalid' && key) {
      key = '';
      account = undefined;
      save('sessionStorage', 'freezer-session', '');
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
  toast.hidden = false;
  feedbackTimer = setTimeout(() => { toast.hidden = true; }, 2200);
}

async function copyText(button) {
  try {
    await navigator.clipboard.writeText(button.dataset.copy);
    feedback(w().copied);
  } catch { feedback(w().copyFailed); }
}

function ripple(button, event) {
  if (!button.animate || reducedMotion.matches || button.disabled) return;
  const rect = button.getBoundingClientRect();
  const x = event.detail === 0 ? rect.width / 2 : event.clientX - rect.left;
  const y = event.detail === 0 ? rect.height / 2 : event.clientY - rect.top;
  const radius = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y));
  button.classList.add('ripple-host');
  button.querySelector('.ripple-ink')?.remove();
  const circle = document.createElement('span');
  circle.className = 'ripple-ink';
  circle.setAttribute('aria-hidden', 'true');
  Object.assign(circle.style, { width: `${2 * radius}px`, height: `${2 * radius}px`, left: `${x - radius}px`, top: `${y - radius}px` });
  button.append(circle);
  const animation = circle.animate([{ opacity: .8, transform: 'scale(.05)' }, { opacity: 0, transform: 'scale(1)' }], { duration: 420, easing: 'cubic-bezier(.22, 1, .36, 1)' });
  animation.onfinish = () => circle.remove();
}

root.addEventListener('pointerdown', (event) => {
  const button = event.target.closest('button, .button, summary');
  if (event.button === 0 && button) ripple(button, event);
});

root.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  const toc = event.target.closest('.reference-nav a');
  if (toc) {
    root.querySelector('.reference-nav [aria-current]')?.removeAttribute('aria-current');
    selectedDocs = toc.hash;
    toc.setAttribute('aria-current', 'location');
  }
  if (!button) return;
  if (event.detail === 0) ripple(button, event);
  if (button.hasAttribute('data-copy')) copyText(button);
  if (button.hasAttribute('data-theme-toggle')) {
    doc.dataset.theme = doc.dataset.theme === 'light' ? 'dark' : 'light';
    save('localStorage', 'freezer-theme', doc.dataset.theme);
  }
  if (button.hasAttribute('data-language')) {
    lang = lang === 'ru' ? 'en' : 'ru';
    save('localStorage', 'freezer-locale', lang);
    render();
    root.querySelector('[data-language]').focus();
  }
  if (button.hasAttribute('data-mode-option')) {
    mode = button.dataset.modeOption;
    save('localStorage', 'freezer-format', mode);
    updateMode(button.closest('[data-endpoint-panel]'));
  }
  if (button.hasAttribute('data-key-visibility')) {
    const input = button.parentElement.querySelector('input');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.innerHTML = icon(show ? 'visibility_off' : 'visibility');
    button.setAttribute('aria-label', show ? w().hideKey : w().showKey);
  }
  if (button.hasAttribute('data-refresh')) verifyKey(key, { isRefresh: true });
  if (button.hasAttribute('data-sign-out')) {
    authRequest?.abort();
    key = '';
    account = undefined;
    save('sessionStorage', 'freezer-session', '');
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
  if (page === 'models' || page === 'dashboard') {
    // Keep the prerendered rows on-screen while loading the same local dataset for search.
    try { models = (await import('/catalog-snapshot.mjs')).default; } catch { /* the unenhanced page still works */ }
  }
  if (lang !== doc.lang) render();
  else updateMode(root.querySelector('[data-endpoint-panel]'));
  if (page === 'models') { updateModels(); loadCatalog(); }
  if (page === 'dashboard' && key) verifyKey(key);
}
start();
