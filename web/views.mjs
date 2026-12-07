import { guides, links, words } from './content.mjs';

export const escape = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const icon = (id) => `<svg class="symbol" aria-hidden="true"><use href="/symbols.svg#${id}"/></svg>`;
const copyGlyph = `<span class="copy-glyph" aria-hidden="true">${icon('content_copy')}${icon('check')}</span>`;

export function historySection(w, context, history) {
  const format = new Intl.DateTimeFormat(context.lang, { dateStyle: 'short', timeStyle: 'short' });
  const rows = (Array.isArray(history) ? history : []).map(({ at, model, tokens }) => {
    const date = new Date(at);
    const stamp = format.format(date);
    return `<div class="history-row" role="row"><time role="cell" datetime="${date.toISOString()}">${escape(stamp)}</time><span class="history-model" role="cell" title="${escape(model)}">${escape(model)}</span><span class="history-tokens" role="cell"><span class="visually-hidden">${w.historyTokens}: </span>${new Intl.NumberFormat(context.lang).format(tokens)}</span></div>`;
  }).join('');
  return `<section class="history" aria-labelledby="history-title"><div class="section-title"><h2 id="history-title">${w.history}</h2></div>${rows ? `<div class="history-table" role="table" aria-label="${w.history}"><div class="history-head" role="row"><span role="columnheader">${w.historyDate}</span><span role="columnheader">${w.historyModel}</span><span role="columnheader">${w.historyTokens}</span></div><div role="rowgroup">${rows}</div></div>` : `<p class="history-empty">${w.historyEmpty}</p>`}</section>`;
}
const mark = `<svg class="mark" viewBox="0 0 48 48" aria-hidden="true"><path d="M24 4c1.2 0 2.2.6 2.9 1.6l7.8 11.6c1 1.5-.1 3.5-1.9 3.5H15.2c-1.8 0-2.9-2-1.9-3.5l7.8-11.6C21.8 4.6 22.8 4 24 4Z"/><path d="M24 18c1.7 0 3.2.8 4.1 2.2l12.1 18.1c1.2 1.8-.1 4.2-2.3 4.2H10.1c-2.2 0-3.5-2.4-2.3-4.2l12.1-18.1C20.8 18.8 22.3 18 24 18Z"/></svg>`;

export function copyButton(value, w, { compact = false } = {}) {
  return `<button type="button" class="${compact ? 'icon-button filled-icon' : 'button quiet'}" data-ripple data-copy="${escape(value)}" aria-label="${w.copy}" title="${w.copy}">${copyGlyph}${compact ? '' : `<span>${w.copy}</span>`}</button>`;
}

export function endpointPanel(w, base, mode, intro = true) {
  const endpoint = mode === 'claude' ? base : `${base}/v1`;
  return `<section class="endpoint-panel" aria-labelledby="address-title" data-ui>
    <div><h2 id="address-title">${w.quick}</h2>${intro ? `<p>${w.quickIntro}</p>` : ''}</div>
    <div class="endpoint-controls" data-endpoint-panel><div class="segments" data-mode="${mode}" role="group" aria-label="${w.protocol}">
      <button type="button" data-ripple data-mode-option="openai" aria-pressed="${mode === 'openai'}">OpenAI</button><button type="button" data-ripple data-mode-option="claude" aria-pressed="${mode === 'claude'}">Claude Code</button>
    </div><div class="endpoint-line"><code data-endpoint aria-live="polite" title="${escape(endpoint)}">${escape(endpoint)}</code>${copyButton(endpoint, w, { compact: true })}</div></div>
  </section>`;
}

function shortcut(page, text, glyph, w) {
  return `<a class="shortcut" href="${links[page]}">${icon(glyph)}<span><strong>${w[page]}</strong><span>${text}</span></span>${icon('arrow_forward')}</a>`;
}

function home(w, context) {
  return `<section class="hero"><div class="hero-copy"><h1>${w.hero.map((line) => `<span>${line}</span>`).join('')}</h1><p>${w.intro}</p><a class="button primary" data-ripple href="/dashboard">${w.dashboard}${icon('arrow_forward')}</a></div><div class="hero-art" aria-hidden="true"></div></section>
    ${endpointPanel(w, context.base, context.mode)}
    <nav class="shortcuts" aria-label="FreezerAI">${shortcut('models', w.modelTeaser, 'stacks', w)}${shortcut('docs', w.docsTeaser, 'terminal', w)}</nav>
    <section class="faq" aria-labelledby="faq-title"><h2 id="faq-title">${w.faqTitle}</h2><div class="faq-list">${w.faqs.map(([q, a], index) => `<div class="faq-item"><button class="faq-trigger" type="button" data-ripple aria-expanded="false" aria-controls="faq-answer-${index}">${q}${icon('expand_more')}</button><div class="faq-answer" id="faq-answer-${index}" aria-hidden="true"><div><p>${a}</p></div></div></div>`).join('')}</div></section>`;
}

function heading(title, text) {
  return `<div class="page-heading"><h1>${title}</h1><p>${text}</p></div>`;
}

export function catalogRows(w, models) {
  return models.length ? models.map(({ id, name, multiplier }) => `<div class="model-row" role="row">
    <div class="model-identity" role="cell"><strong>${escape(name || id)}</strong><button type="button" class="model-id" data-copy="${escape(id)}" title="${w.copy}: ${escape(id)}"><span>${escape(id)}</span>${copyGlyph}</button></div>
    <div class="model-rate" role="cell"><span class="visually-hidden">${w.rate}: </span>×${escape(multiplier)}</div>
  </div>`).join('') : `<p class="empty">${w.catalogEmpty}</p>`;
}

function catalog(w, context) {
  return `${heading(w.models, w.catalogText)}<section class="catalog" aria-label="${w.models}">
    <div class="catalog-tools"><label class="search">${icon('search')}<span class="visually-hidden">${w.search}</span><input type="search" data-search placeholder="${w.search}" autocomplete="off"></label><output class="result-count" data-count aria-live="polite">${context.models.length}</output></div>
    <p class="notice" data-catalog-notice>${w.catalogOffline}</p>
    <div class="model-table" role="table" aria-label="${w.models}"><div class="model-head" role="row"><span role="columnheader">${w.model}</span><span role="columnheader">${w.rate}</span></div><div data-rows role="rowgroup">${catalogRows(w, context.models)}</div></div>
  </section>`;
}

function docs(w, context) {
  const list = guides(context.base, context.models);
  const ru = context.lang === 'ru';
  const syntax = { claude: 'PowerShell', codex: 'TOML', opencode: 'JSON', aider: 'PowerShell' };
  return `${heading(w.docs, w.docsText)}<div class="reference">
    <nav class="reference-nav" aria-label="${w.onThisPage}"><h2>${w.onThisPage}</h2>${list.map(({ id, title }) => `<a href="#${id}">${title}</a>`).join('')}</nav>
    <div class="reference-body"><aside class="callout">${icon('key')}<span>${ru ? 'Задай FREEZERAI_API_KEY в той же сессии терминала, в которой запускаешь клиент. ID можно скопировать в каталоге.' : 'Set FREEZERAI_API_KEY in the same terminal session where you launch the client. Copy a model ID from the catalog.'}</span></aside>
    ${list.map(({ id, title, reference, code, ...text }) => `<article class="guide" id="${id}"><div class="section-title"><h2>${title}</h2><a class="icon-button" data-ripple href="${reference}" aria-label="${ru ? 'Документация' : 'Official docs'}: ${title}">${icon('open_in_new')}</a></div><p>${text[context.lang]}</p><div class="code-panel"><div class="code-tools"><span>${syntax[id] || (ru ? 'Настройки' : 'Settings')}</span>${copyButton(code, w, { compact: true })}</div><pre><code>${escape(code)}</code></pre></div></article>`).join('')}</div>
  </div>`;
}

export function loginForm(w) {
  return `<section class="login-panel" aria-label="${w.signIn}"><form data-login method="post"><label for="access-key">${w.apiKey}</label>
    <div class="login-row"><div class="key-field">${icon('key')}<input id="access-key" type="password" name="key" required spellcheck="false" autocapitalize="none" maxlength="128" placeholder="sk-…" aria-describedby="key-hint auth-status"> <button type="button" class="icon-button" data-ripple data-key-visibility aria-label="${w.showKey}">${icon('visibility')}</button></div><button class="button primary" data-ripple type="submit">${w.signIn}${icon('arrow_forward')}</button></div>
    <p class="notice" id="key-hint">${w.keyHint}</p><p class="form-error" role="status" id="auth-status" data-auth-status></p></form></section>`;
}

export function noticeSection(w, notice) {
  const orderId = escape(notice.orderId);
  const body = w.noticeBody.replace('{order}', orderId);
  return `<section class="order-notice" data-notice-id="${escape(notice.id)}" aria-labelledby="notice-${escape(notice.id)}">
    <div class="notice-copy"><strong id="notice-${escape(notice.id)}">${w.noticeTitle}</strong><p>${body}</p></div>
    <div class="notice-actions"><a class="button notice-open" data-ripple href="${escape(notice.orderUrl)}" target="_blank" rel="noopener noreferrer">${w.noticeOpen}${icon('open_in_new')}</a><button type="button" class="notice-ack" data-ripple data-notice-ack="${escape(notice.id)}">${w.noticeConfirm}</button></div>
  </section>`;
}

export function noticeSections(w, notices) {
  return (Array.isArray(notices) ? notices : []).map((notice) => noticeSection(w, notice)).join('');
}

export function adminForm(w) {
  return `<section class="admin-panel" aria-label="${w.admin}"><form data-admin method="post">
    <label for="admin-secret">${w.adminSecret}</label><div class="key-field">${icon('key')}<input id="admin-secret" type="password" name="secret" required spellcheck="false" autocomplete="off" maxlength="200" placeholder="••••••••"></div>
    <label for="admin-keys">${w.adminKeys}</label><textarea id="admin-keys" name="keys" rows="7" required spellcheck="false" placeholder="sk-…&#10;sk-…"></textarea><p class="notice">${w.adminKeysHint}</p>
    <label for="admin-order">${w.adminOrder}</label><input id="admin-order" name="order" required spellcheck="false" maxlength="200" placeholder="${w.adminOrderHint}">
    <div class="admin-submit"><button class="button primary" data-ripple type="submit">${w.adminAttach}${icon('arrow_forward')}</button></div>
    <p class="form-error" role="status" data-admin-status></p><div class="admin-result" data-admin-result></div>
  </form></section>`;
}

export function accountView(w, context, account, key) {
  const date = new Date(account.createdAt);
  const notices = noticeSections(w, account.notices);
  return `<div data-notices>${notices}</div><div class="account-layout"><section class="balance-panel"><header><h2>${w.balance}</h2><button class="icon-button" type="button" data-ripple data-refresh aria-label="${w.refresh}">${icon('refresh')}</button></header><strong class="balance-number">${new Intl.NumberFormat(context.lang).format(account.balance)}</strong>${Number.isNaN(+date) ? '' : `<p>${w.created}: ${new Intl.DateTimeFormat(context.lang, { dateStyle: 'medium' }).format(date)}</p>`}</section>
    <section class="account-key"><h2>${w.apiKey}</h2><div class="endpoint-line"><input aria-label="${w.apiKey}" value="${escape(key)}" readonly type="password" data-account-key><button type="button" class="icon-button" data-ripple data-key-visibility aria-label="${w.showKey}">${icon('visibility')}</button>${copyButton(key, w, { compact: true })}</div></section>
    ${endpointPanel(w, context.base, context.mode, false)}
  </div><div class="account-actions"><a class="button quiet" data-ripple href="/docs">${icon('terminal')}${w.docs}</a><button type="button" class="button quiet sign-out" data-ripple data-sign-out>${icon('logout')}${w.signOut}</button></div>
  ${historySection(w, context, account.history)}
  <section class="catalog account-catalog" aria-labelledby="account-models-title"><div class="section-title"><h2 id="account-models-title">${w.models}</h2><a class="icon-button" data-ripple href="/models" aria-label="${w.models}">${icon('arrow_forward')}</a></div><div class="model-table" role="table" aria-label="${w.models}"><div role="rowgroup" data-account-models>${catalogRows(w, context.models.slice(0, 4))}</div></div></section><p class="form-error" role="status" data-auth-status></p>`;
}

export const pages = {
  home, models: catalog, docs,
  dashboard: (w) => `${heading(w.dashboard, w.dashboardText)}<div data-session>${loginForm(w)}</div>`,
  admin: (w) => `${heading(w.admin, w.adminText)}${adminForm(w)}`,
  privacy: (w) => heading(w.privacy, w.privacyText),
  '404': (w) => `${heading(w.notFound, w.notFoundText)}<a class="button primary" data-ripple href="/">${w.backHome}</a>`,
};

export const footerCaption = (lang) => lang === 'ru' ? 'Доступ к моделям через API' : 'Model access through one API';
export const docsLabel = (lang) => lang === 'ru' ? 'Гайды' : 'Setup';

export function renderPage(page, context) {
  const w = words[context.lang];
  return `<a class="skip-link" href="#main">${w.skip}</a><header class="topbar"><div class="wrap header-grid">
    <a class="brand" href="/" aria-label="FreezerAI">${mark}<span>FreezerAI</span></a>
    <nav class="site-links" aria-label="FreezerAI">${['models', 'docs', 'dashboard'].map((name) => `<a href="${links[name]}" data-nav-page="${name}" aria-label="${w[name]}"${page === name ? ' aria-current="page"' : ''}><span class="nav-label">${w[name]}</span>${name === 'docs' ? `<span class="nav-label-short">${docsLabel(context.lang)}</span>` : ''}</a>`).join('')}</nav>
    <div class="preferences"><button type="button" class="language" data-ripple data-language data-locale="${context.lang}" aria-label="${w.language}"><span lang="ru">RU</span><span lang="en">EN</span></button><button type="button" class="icon-button theme-button" data-ripple data-theme-toggle aria-label="${w.theme}"><span class="theme-glyph" aria-hidden="true">${icon('light_mode')}${icon('dark_mode')}</span></button></div>
  </div></header><main class="wrap page-${page}" id="main" tabindex="-1">${pages[page](w, context)}</main>
  <footer class="footer-band"><div class="wrap footer-grid"><a class="brand" href="/">${mark}<span>FreezerAI</span></a><p class="footer-caption" data-footer-caption>${footerCaption(context.lang)}</p><a class="footer-link" href="/privacy" data-footer-privacy${page === 'privacy' ? ' aria-current="page"' : ''}>${w.privacy}</a></div></footer><div class="toast" aria-hidden="true" data-toast></div><div class="visually-hidden" role="status" aria-live="polite" data-announcement></div>`;
}
