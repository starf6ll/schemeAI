const API_BASE = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
  ? window.location.origin
  : (window.__FREEZERAI_API_BASE__ || 'https://api.freezerai.vercel.app');

const state = {
  locale: localStorage.getItem('freezer-locale') || 'ru',
  theme: localStorage.getItem('freezer-theme') || 'dark',
  apiKey: localStorage.getItem('freezer-api-key') || '',
  models: [],
};

const copy = {
  ru: {
    footerText: 'API доступ к моделям для тех, кому нужен рабочий endpoint без лишних слоёв.',
    models: 'Модели', docs: 'Подключение', dashboard: 'Кабинет', openDashboard: 'Открыть кабинет',
    heroTitle: 'AI доступ',
    heroText: 'Один ключ для OpenAI совместимых клиентов и Claude Code. Баланс виден заранее, расчёт токенов понятен.',
    enterCabinet: 'Войти в кабинет', viewModels: 'Посмотреть модели', keyPlaceholder: 'Вставь ключ из FunPay',
    keyHint: 'Ключ остаётся в этом браузере и используется только для запросов к FreezerAI.',
    activeEndpoint: 'Рабочий endpoint', accountTitle: 'Баланс и подключение', accountText: 'Скопируй базовый URL и используй свой ключ в привычном harness.',
    formulaTitle: 'Своя единица расчёта', formulaText: '10 наших токенов списываются за 1 реальный токен. У каждой модели свой множитель.',
    formula: '10 → 1', howTitle: 'Три шага до первого запроса', howText: 'Сервис устроен так, чтобы ключ можно было вставить и сразу продолжить работу.',
    step1: 'Вставь ключ', step1Text: 'Получи ключ после покупки на FunPay и добавь его в кабинет.',
    step2: 'Выбери модель', step2Text: 'Сверь ID и множитель, затем выбери модель в своём инструменте.',
    step3: 'Продолжай работу', step3Text: 'Используй OpenAI или Claude формат. Баланс списывается по usage.',
    modelTitle: 'Модели и их множители', modelText: 'ID модели можно скопировать и вставить в настройки любого harness.',
    guideTitle: 'Подключай инструменты', guideText: 'Короткие готовые примеры для Claude Code, Codex, OpenCode, Cursor и Cline.',
    guideButton: 'Открыть инструкции', faqTitle: 'Вопросы перед подключением', faqText: 'Основные детали о ключах, балансе и формате запросов.',
    faq1: 'Где взять ключ?', faq1a: 'Ключ выдаётся после покупки на FunPay. Вставь его в кабинете FreezerAI, чтобы увидеть баланс и адреса подключения.',
    faq2: 'Что означает миллион токенов?', faq2a: 'Это наша расчётная единица. Один миллион наших токенов соответствует ста тысячам реальных токенов до применения множителя модели.',
    faq3: 'Можно ли использовать Claude Code?', faq3a: 'Да. В кабинете переключи формат на Claude Code и скопируй base URL без /v1. Ключ передаётся через ANTHROPIC_AUTH_TOKEN.',
    faq4: 'Списываются ли входные токены?', faq4a: 'Да. Входные и выходные токены учитываются вместе. Если upstream не прислал usage в потоковом ответе, применяется безопасная оценка.',
    faq5: 'Что делать при пустом балансе?', faq5a: 'Отправь свой ключ продавцу на FunPay для пополнения. После ручного пополнения новый баланс появится в кабинете.',
    finalCta: 'Ключ есть? Проверь баланс.',
    modelsPageTitle: 'Каталог моделей', modelsPageText: 'Каталог синхронизируется с upstream провайдером. ID и множитель пригодятся при ручной настройке.',
    modelCol: 'Модель', idCol: 'ID для подключения', multiplierCol: 'Множитель', catalogFallback: 'Показан локальный каталог. После настройки upstream он обновится автоматически.',
    docsPageTitle: 'Подключение без догадок', docsPageText: 'Выбери инструмент, добавь переменную с ключом и скопируй подходящий endpoint.',
    dashboardPageTitle: 'Твой кабинет', dashboardPageText: 'Здесь собраны ключ, баланс, модели и адреса подключения.',
    loginTitle: 'Вставь API ключ', loginText: 'Ключ нужен для чтения баланса и списка моделей. Мы не отправляем его в сторонние сервисы.',
    saveKey: 'Открыть кабинет', balance: 'Остаток наших токенов', created: 'Создан', status: 'Статус', active: 'Активен', ownKey: 'Твой API ключ', endpoint: 'Base URL', openai: 'OpenAI', claude: 'Claude Code', copy: 'Скопировать', copied: 'Скопировано', yourModels: 'Твои модели', signOut: 'Удалить ключ из браузера', localOnly: 'Ключ хранится только в localStorage этого браузера.',
  },
  en: {
    footerText: 'API access for people who need a working endpoint without extra layers.', models: 'Models', docs: 'Connect', dashboard: 'Cabinet', openDashboard: 'Open cabinet',
    heroTitle: 'AI access without the setup drag', heroText: 'One key for OpenAI compatible clients and Claude Code. See your balance first, with clear token accounting.', enterCabinet: 'Open cabinet', viewModels: 'View models', keyPlaceholder: 'Paste your FunPay key', keyHint: 'The key stays in this browser and is only used for FreezerAI requests.', activeEndpoint: 'Live endpoint', accountTitle: 'Balance and connection', accountText: 'Copy the base URL and use your key in the harness you already know.', formulaTitle: 'A clear billing unit', formulaText: '10 of our tokens are charged for 1 real token. Each model has its own multiplier.', formula: '10 → 1', howTitle: 'Three steps to your first request', howText: 'The service is shaped so you can paste a key and keep working.', step1: 'Paste your key', step1Text: 'Get a key after your FunPay purchase and add it to the cabinet.', step2: 'Choose a model', step2Text: 'Check the ID and multiplier, then choose a model in your tool.', step3: 'Keep working', step3Text: 'Use OpenAI or Claude format. Balance is charged from usage.', modelTitle: 'Models and multipliers', modelText: 'Copy a model ID into the settings of any harness.', guideTitle: 'Connect the tools you already use', guideText: 'Short examples for Claude Code, Codex, OpenCode, Cursor and Cline.', guideButton: 'Open instructions', faqTitle: 'Before you connect', faqText: 'The essentials about keys, balance and request formats.', faq1: 'Where do I get a key?', faq1a: 'Keys are delivered after a FunPay purchase. Paste yours into the FreezerAI cabinet to see the balance and endpoints.', faq2: 'What does one million tokens mean?', faq2a: 'It is our billing unit. One million of our tokens equals one hundred thousand real tokens before the model multiplier.', faq3: 'Can I use Claude Code?', faq3a: 'Yes. Switch to Claude Code in the cabinet and copy the base URL without /v1. Pass the key through ANTHROPIC_AUTH_TOKEN.', faq4: 'Are input tokens charged?', faq4a: 'Yes. Input and output tokens are counted together. If an upstream stream has no usage field, a safe estimate is used.', faq5: 'What if the balance is empty?', faq5a: 'Send your key to the seller on FunPay for a top up. The new balance will appear in the cabinet after it is added.', finalCta: 'Already have a key? Check the balance and connect your first harness.', modelsPageTitle: 'Model catalog', modelsPageText: 'The catalog syncs with the upstream provider. IDs and multipliers help with manual setup.', modelCol: 'Model', idCol: 'Connection ID', multiplierCol: 'Multiplier', catalogFallback: 'Showing the local catalog. It updates automatically after upstream setup.', docsPageTitle: 'Connect without guessing', docsPageText: 'Choose a tool, add the key variable and copy the endpoint that matches it.', dashboardPageTitle: 'Your cabinet', dashboardPageText: 'Your key, balance, models and connection URLs live here.', loginTitle: 'Paste your API key', loginText: 'The key is needed to read the balance and models. We do not send it to third party services.', saveKey: 'Open cabinet', balance: 'Remaining local tokens', created: 'Created', status: 'Status', active: 'Active', ownKey: 'Your API key', endpoint: 'Base URL', openai: 'OpenAI', claude: 'Claude Code', copy: 'Copy', copied: 'Copied', yourModels: 'Your models', signOut: 'Remove key from browser', localOnly: 'The key is stored only in localStorage in this browser.',
  },
};

copy.en.heroTitle = 'AI access';
copy.en.guideTitle = 'Connect your tools';
copy.en.finalCta = 'Have a key? Check the balance.';

const t = (key) => copy[state.locale][key] || copy.ru[key] || key;
const esc = (value) => String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));

function setTheme() {
  document.documentElement.dataset.theme = state.theme;
  localStorage.setItem('freezer-theme', state.theme);
  document.querySelector('[data-action="theme"]')?.setAttribute('aria-label', state.theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему');
  const languageButton = document.querySelector('[data-action="language"]');
  if (languageButton) languageButton.textContent = state.locale.toUpperCase();
}

function applyTranslations() {
  document.querySelectorAll('[data-i18n]').forEach((element) => { element.textContent = t(element.dataset.i18n); });
  document.documentElement.lang = state.locale;
}

function navState(route) {
  document.querySelectorAll('[data-nav]').forEach((link) => link.removeAttribute('aria-current'));
  document.querySelector(`[data-nav="${route}"]`)?.setAttribute('aria-current', 'page');
}

function route() {
  const path = window.location.pathname.replace(/\/$/, '');
  const hash = window.location.hash.replace('#', '');
  if (path === '/models' || hash === 'models') return 'models';
  if (path === '/docs' || path === '/guide' || hash === 'docs') return 'docs';
  if (path === '/dashboard' || path === '/account' || hash === 'dashboard') return 'dashboard';
  return 'home';
}

function modelCard(model) {
  return `<article class="model-card"><div><h3>${esc(model.name || model.id)}</h3><p>${esc(model.description || 'Модель из текущего каталога')}</p><button class="copy-inline ripple" data-copy="${esc(model.id)}" type="button" title="${t('copy')}">${esc(model.id)} <span aria-hidden="true">↗</span></button></div><strong class="model-multiplier">x${esc(model.multiplier || 1)}</strong></article>`;
}

async function loadModels(apiKey = '') {
  if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
    try { return await (await fetch('/model-catalog.json')).json(); } catch { return []; }
  }
  try {
    const response = await fetch(`${API_BASE}/v1/models`, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {} });
    if (response.ok) {
      const payload = await response.json();
      if (Array.isArray(payload.data) && payload.data.length) return payload.data;
    }
  } catch { /* use local catalog */ }
  try {
    const response = await fetch('/model-catalog.json');
    return await response.json();
  } catch { return []; }
}

function home() {
  return `<div class="page-shell">
    <section class="hero">
      <div class="hero-copy reveal is-visible"><h1>${t('heroTitle')} <span>${state.locale === 'ru' ? 'для твоего кода' : 'for your code'}</span></h1><p>${t('heroText')}</p><div class="hero-actions"><a class="button button-solid ripple" href="/dashboard">${t('enterCabinet')}</a><a class="button ripple" href="/models">${t('viewModels')}</a></div><div class="hero-meta"><span><strong>10 → 1</strong> ${state.locale === 'ru' ? 'наша единица' : 'our billing unit'}</span><span><strong>OpenAI</strong> + <strong>Claude</strong> ${state.locale === 'ru' ? 'форматы' : 'formats'}</span></div></div>
      <div class="hero-visual reveal is-visible" data-ui><div class="visual-top"><span>api.freezerai.vercel.app</span><span class="status">${t('activeEndpoint')}</span></div><div class="visual-code"><span class="code-line code-dim">POST /v1/chat/completions</span><span class="code-line"> </span><span class="code-line"><span class="code-green">Authorization</span>: Bearer sk••••••••</span><span class="code-line"><span class="code-green">model</span>: claude-sonnet-4-5</span><span class="code-line"><span class="code-green">stream</span>: true</span><span class="code-line"> </span><span class="code-line code-dim">200 OK · usage tracked</span></div><div class="visual-meter"><div class="meter-row"><span>${state.locale === 'ru' ? 'Баланс ключа' : 'Key balance'}</span><strong>684 200</strong></div><div class="meter-track"><span></span></div><div class="meter-row"><span>${state.locale === 'ru' ? 'Множитель модели' : 'Model multiplier'}</span><strong>x3</strong></div></div><form class="key-entry" data-key-form><div class="inline-form"><input class="field" name="key" type="password" autocomplete="off" placeholder="${t('keyPlaceholder')}" aria-label="${t('keyPlaceholder')}"><button class="button button-solid ripple" type="submit">${t('enterCabinet')}</button></div><p class="form-note" data-form-note>${t('keyHint')}</p></form></div>
    </section>
  </div>
  <section class="tagline-section reveal"><p class="tagline" data-tagline>${['Один ключ.', 'Свой выбор.'].map((word) => `<span class="tagline-word">${word}</span>`).join(' ')}</p></section>
  <div class="page-shell"><section class="section reveal"><div class="section-heading"><h2>${state.locale === 'ru' ? 'Инфраструктура остаётся видимой' : 'The infrastructure stays visible'}</h2><p>${state.locale === 'ru' ? 'FreezerAI соединяет твой инструмент с моделью через простой endpoint. В его основе всегда остаются кабель, сигнал и понятный маршрут запроса.' : 'FreezerAI connects your tool to a model through a clear endpoint. At the bottom of every request there is a cable, a signal and a route you can understand.'}</p></div><div class="network-gallery"><figure class="network-image network-image-main"><img src="/assets/fiber-optical-cable.jpg" width="960" height="640" alt="Срез волоконно оптического кабеля" loading="lazy" decoding="async"><figcaption>Signal path</figcaption></figure><figure class="network-image"><img src="/assets/splicing-fiber-optic-cables-in-a-communications.jpg" width="960" height="720" alt="Монтаж оптических кабелей в коммуникационном шкафу" loading="lazy" decoding="async"><figcaption>Connection work</figcaption></figure><figure class="network-image"><img src="/assets/termination-of-the-pulled-fiber-optic-cable.jpg" width="960" height="720" alt="Подключение оптического кабеля к коммуникационной стойке" loading="lazy" decoding="async"><figcaption>Reliable handoff</figcaption></figure><figure class="network-image network-image-wide"><img src="/assets/fujikura-optic-fiber-at-science-museum.jpg" width="960" height="720" alt="Оптическое волокно на выставке научного музея" loading="lazy" decoding="async"><figcaption>Light carried forward</figcaption></figure></div></section></div>
  <div class="page-shell"><section class="section reveal"><div class="section-heading"><h2>${t('howTitle')}</h2><p>${t('howText')}</p></div><div class="steps"><article class="step"><div class="step-mark" aria-hidden="true"></div><h3>${t('step1')}</h3><p>${t('step1Text')}</p></article><article class="step"><div class="step-mark" aria-hidden="true"></div><h3>${t('step2')}</h3><p>${t('step2Text')}</p></article><article class="step"><div class="step-mark" aria-hidden="true"></div><h3>${t('step3')}</h3><p>${t('step3Text')}</p></article></div></section>
  <section class="section reveal"><div class="section-heading"><h2>${t('modelTitle')}</h2><p>${t('modelText')}</p></div><div class="models-preview"><div class="model-list" data-home-models>${[...state.models.slice(0, 3)].map(modelCard).join('')}</div><aside class="formula-panel"><div><strong>${t('formula')}</strong><p>${t('formulaText')}</p></div><a class="button ripple" href="/docs">${t('guideButton')}</a></aside></div></section>
  <section class="section reveal"><div class="section-heading"><h2>${t('guideTitle')}</h2><p>${t('guideText')}</p></div><div class="guides"><article class="guide-card"><h3>Claude Code</h3><p>Anthropic compatible endpoint with one environment variable.</p><a class="guide-link ripple" href="/docs#claude">${t('guideButton')}</a></article><article class="guide-card"><h3>Codex</h3><p>Custom model provider in config.toml with your own API key.</p><a class="guide-link ripple" href="/docs#codex">${t('guideButton')}</a></article><article class="guide-card"><h3>OpenCode</h3><p>OpenAI compatible provider with automatic model discovery.</p><a class="guide-link ripple" href="/docs#opencode">${t('guideButton')}</a></article></div></section>
  <section class="section reveal"><div class="section-heading"><h2>${t('faqTitle')}</h2><p>${t('faqText')}</p></div><div class="faq-list">${faqItem('faq1', 'faq1a')}${faqItem('faq2', 'faq2a')}${faqItem('faq3', 'faq3a')}${faqItem('faq4', 'faq4a')}${faqItem('faq5', 'faq5a')}</div></section>
  <section class="section reveal"><div class="cta-band"><h2>${t('finalCta')}</h2><a class="button ripple" href="/dashboard">${t('openDashboard')}</a></div></section></div>`;
}

function faqItem(question, answer) { return `<div class="faq-item"><button class="faq-question ripple" type="button" aria-expanded="false"><span>${t(question)}</span><span aria-hidden="true">+</span></button><div class="faq-answer">${t(answer)}</div></div>`; }

function modelsPage() {
  return `<div class="page-shell"><section class="page-heading"><div><h1>${t('modelsPageTitle')}</h1><p>${t('modelsPageText')}</p></div><a class="button button-solid ripple" href="/dashboard">${t('openDashboard')}</a></section><section class="page-content"><div class="model-toolbar"><span class="toolbar-note" data-catalog-note>${t('catalogFallback')}</span><a class="button button-small ripple" href="/docs">${t('guideButton')}</a></div><div class="model-table"><div class="model-table-head"><span>${t('modelCol')}</span><span>${t('idCol')}</span><span>${t('multiplierCol')}</span></div><div data-model-table>${state.models.map((model) => `<div class="model-row"><div><h3>${esc(model.name || model.id)}</h3><p>${esc(model.description || '')}</p></div><button class="copy-inline ripple" data-copy="${esc(model.id)}" type="button">${esc(model.id)} <span aria-hidden="true">↗</span></button><strong class="multiplier-cell">x${esc(model.multiplier || 1)}</strong></div>`).join('')}</div></div></section></div>`;
}

const docs = [
  { id: 'claude', title: 'Claude Code', text: 'Claude Code умеет работать через gateway с ANTHROPIC_BASE_URL и bearer токеном.', code: `$env:ANTHROPIC_BASE_URL = "https://api.freezerai.vercel.app"\n$env:ANTHROPIC_AUTH_TOKEN = $env:FREEZERAI_API_KEY\nclaude` },
  { id: 'codex', title: 'Codex', text: 'Добавь провайдера в ~/.codex/config.toml и укажи ключ через env.', code: `model = "claude-sonnet-4-5"\nmodel_provider = "freezerai"\n\n[model_providers.freezerai]\nname = "FreezerAI"\nbase_url = "https://api.freezerai.vercel.app/v1"\nenv_key = "FREEZERAI_API_KEY"` },
  { id: 'opencode', title: 'OpenCode', text: 'OpenCode поддерживает custom provider на базе OpenAI compatible пакета.', code: `{\n  "$schema": "opencode.ai/config.json",\n  "providers": {\n    "freezerai": {\n      "name": "FreezerAI",\n      "env": ["FREEZERAI_API_KEY"],\n      "package": "@opencode/ai/providers/openai-compatible",\n      "settings": { "baseURL": "https://api.freezerai.vercel.app/v1" },\n      "models": { "claude-sonnet-4-5": { "name": "Claude Sonnet 4.5" } }\n    }\n  }\n}` },
  { id: 'cursor', title: 'Cursor', text: 'В Settings → Models добавь OpenAI compatible провайдера и свой model ID.', code: `Base URL: https://api.freezerai.vercel.app/v1\nAPI Key: переменная FREEZERAI_API_KEY\nModel: claude-sonnet-4-5` },
  { id: 'cline', title: 'Cline', text: 'Выбери OpenAI Compatible и вставь endpoint в поле Base URL.', code: `Provider: OpenAI Compatible\nBase URL: https://api.freezerai.vercel.app/v1\nAPI Key: FREEZERAI_API_KEY\nModel ID: claude-sonnet-4-5` },
  { id: 'aider', title: 'Aider', text: 'Aider принимает стандартные переменные OpenAI совместимого API.', code: `$env:OPENAI_API_BASE = "https://api.freezerai.vercel.app/v1"\n$env:OPENAI_API_KEY = $env:FREEZERAI_API_KEY\naider --model claude-sonnet-4-5` },
];

function docsPage() {
  return `<div class="page-shell"><section class="page-heading"><div><h1>${t('docsPageTitle')}</h1><p>${t('docsPageText')}</p></div><a class="button button-solid ripple" href="/dashboard">${t('openDashboard')}</a></section><section class="page-content"><div class="docs-grid">${docs.map((doc) => `<article class="doc-card" id="${doc.id}"><h2>${doc.title}</h2><p>${doc.text}</p><div class="code-block"><button class="code-copy ripple" data-copy="${esc(doc.code)}" type="button">${t('copy')}</button><pre><code>${esc(doc.code)}</code></pre></div></article>`).join('')}</div><div class="docs-note"><strong>${state.locale === 'ru' ? 'Важно.' : 'Note.'}</strong> ${state.locale === 'ru' ? 'Запросы к моделям требуют ключ в Authorization Bearer. Для Claude Code используется /v1/messages, для OpenAI клиентов — /v1/chat/completions.' : 'Model requests require an Authorization Bearer key. Claude Code uses /v1/messages, OpenAI clients use /v1/chat/completions.'}</div></section></div>`;
}

function dashboardLogin() {
  return `<section class="page-content"><div class="account-login"><div><h2>${t('loginTitle')}</h2><p>${t('loginText')}</p></div><form data-dashboard-form><input class="field" name="key" type="password" autocomplete="off" placeholder="sk-..." aria-label="${t('keyPlaceholder')}"><button class="button button-solid ripple" type="submit">${t('saveKey')}</button><p class="form-note" data-dashboard-note>${t('localOnly')}</p></form></div></section>`;
}

function dashboardShell(account) {
  const format = localStorage.getItem('freezer-format') || 'openai';
  const endpoint = format === 'claude' ? API_BASE : `${API_BASE}/v1`;
  return `<section class="page-content"><div class="dashboard-grid"><article class="balance-panel"><p class="balance-label">${t('balance')}</p><strong class="balance-value">${Number(account.balance || 0).toLocaleString(state.locale === 'ru' ? 'ru-RU' : 'en-US')}</strong><p class="balance-caption">${state.locale === 'ru' ? 'Модельный множитель списывается после пересчёта реального usage.' : 'The model multiplier is applied after real usage is converted.'}</p></article><article class="account-meta"><div class="meta-line"><span>${t('status')}</span><strong>${t('active')}</strong></div><div class="meta-line"><span>${t('created')}</span><strong>${esc(new Date(account.createdAt).toLocaleDateString(state.locale === 'ru' ? 'ru-RU' : 'en-US'))}</strong></div><div class="meta-line"><span>${t('ownKey')}</span><strong>${esc(account.apiKey)}</strong></div></article><article class="account-section"><h2>${t('endpoint')}</h2><div class="mode-switch" role="group" aria-label="API format"><button class="ripple" type="button" data-format="openai" aria-pressed="${format === 'openai'}">${t('openai')}</button><button class="ripple" type="button" data-format="claude" aria-pressed="${format === 'claude'}">${t('claude')}</button></div><div class="endpoint-row"><code class="endpoint-value" data-endpoint>${endpoint}</code><button class="button button-small ripple" data-copy="${esc(endpoint)}" type="button">${t('copy')}</button></div><p class="form-note">${format === 'claude' ? 'ANTHROPIC_BASE_URL' : 'OPENAI_BASE_URL'} · ${t('localOnly')}</p></article><article class="account-section"><h2>${t('yourModels')}</h2><div class="dashboard-models">${state.models.map(modelCard).join('')}</div></article><article class="account-section"><button class="button ripple" type="button" data-action="logout">${t('signOut')}</button></article></div></section>`;
}

function dashboardPage() {
  return `<div class="page-shell"><section class="page-heading"><div><h1>${t('dashboardPageTitle')}</h1><p>${t('dashboardPageText')}</p></div><a class="button ripple" href="/docs">${t('guideButton')}</a></section><div data-dashboard-content>${state.apiKey ? '<p class="form-note">Загрузка кабинета…</p>' : dashboardLogin()}</div></div>`;
}

async function loadDashboard() {
  const container = document.querySelector('[data-dashboard-content]');
  if (!container || !state.apiKey) return;
  try {
    const response = await fetch(`${API_BASE}/v1/account`, { headers: { Authorization: `Bearer ${state.apiKey}` } });
    if (!response.ok) throw new Error(state.locale === 'ru' ? 'Ключ не найден или баланс пуст.' : 'The key was not found or the balance is empty.');
    const account = await response.json();
    state.models = await loadModels(state.apiKey);
    container.innerHTML = dashboardShell(account);
    attachPageEvents();
  } catch (error) {
    container.innerHTML = `${dashboardLogin()}<p class="api-warning">${esc(error.message)}</p>`;
    attachPageEvents();
  }
}

function attachPageEvents() {
  document.querySelectorAll('[data-copy]').forEach((button) => button.addEventListener('click', async () => {
    const value = button.dataset.copy;
    try { await navigator.clipboard.writeText(value); } catch {
      const area = document.createElement('textarea'); area.value = value; document.body.append(area); area.select(); document.execCommand('copy'); area.remove();
    }
    const original = button.textContent;
    button.textContent = t('copied');
    window.setTimeout(() => { button.textContent = original; }, 1200);
  }));
  document.querySelectorAll('.faq-question').forEach((button) => button.addEventListener('click', () => {
    const item = button.closest('.faq-item');
    const open = item.classList.toggle('is-open');
    button.setAttribute('aria-expanded', String(open));
  }));
  document.querySelectorAll('[data-format]').forEach((button) => button.addEventListener('click', () => {
    localStorage.setItem('freezer-format', button.dataset.format);
    render();
  }));
  document.querySelector('[data-action="logout"]')?.addEventListener('click', () => {
    localStorage.removeItem('freezer-api-key'); state.apiKey = ''; render();
  });
  document.querySelector('[data-key-form]')?.addEventListener('submit', (event) => {
    event.preventDefault(); const key = new FormData(event.currentTarget).get('key')?.trim(); const note = event.currentTarget.querySelector('[data-form-note]');
    if (!key || !key.startsWith('sk-')) { note.textContent = state.locale === 'ru' ? 'Ключ должен начинаться с sk-.' : 'The key must start with sk-.'; note.classList.add('error'); return; }
    state.apiKey = key; localStorage.setItem('freezer-api-key', key); window.location.href = '/dashboard';
  });
  document.querySelector('[data-dashboard-form]')?.addEventListener('submit', (event) => {
    event.preventDefault(); const key = new FormData(event.currentTarget).get('key')?.trim(); const note = event.currentTarget.querySelector('[data-dashboard-note]');
    if (!key || !key.startsWith('sk-')) { note.textContent = state.locale === 'ru' ? 'Проверь формат ключа.' : 'Check the key format.'; note.classList.add('error'); return; }
    state.apiKey = key; localStorage.setItem('freezer-api-key', key); render();
  });
}

function addMotion() {
  const reveal = document.querySelectorAll('.reveal:not(.is-visible)');
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { reveal.forEach((element) => element.classList.add('is-visible')); return; }
  const observer = new IntersectionObserver((entries, current) => entries.forEach((entry) => { if (entry.isIntersecting) { entry.target.classList.add('is-visible'); current.unobserve(entry.target); } }), { threshold: .12 });
  reveal.forEach((element) => observer.observe(element));
  const tagline = document.querySelector('[data-tagline]');
  if (tagline) {
    const words = [...tagline.querySelectorAll('.tagline-word')];
    const tagObserver = new IntersectionObserver((entries, current) => { if (entries[0].isIntersecting) { words.forEach((word, index) => window.setTimeout(() => word.classList.add('is-visible'), index * 180)); current.disconnect(); } }, { threshold: .4 });
    tagObserver.observe(tagline);
  }
}

function ripple(event) {
  const target = event.target.closest('.ripple');
  if (!target) return;
  target.classList.add('ripple-host');
  const rect = target.getBoundingClientRect();
  const circle = document.createElement('span');
  circle.className = 'ripple-effect';
  circle.style.left = `${event.clientX - rect.left}px`;
  circle.style.top = `${event.clientY - rect.top}px`;
  target.append(circle);
  circle.addEventListener('animationend', () => circle.remove(), { once: true });
}

function globalEvents() {
  document.addEventListener('pointerdown', ripple, { passive: true });
  document.querySelector('[data-action="theme"]')?.addEventListener('click', () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; setTheme(); });
  document.querySelector('[data-action="language"]')?.addEventListener('click', () => { state.locale = state.locale === 'ru' ? 'en' : 'ru'; localStorage.setItem('freezer-locale', state.locale); render(); });
  const menu = document.querySelector('[data-action="menu"]'); const panel = document.querySelector('[data-mobile-panel]');
  menu?.addEventListener('click', () => { const open = panel.classList.toggle('is-open'); menu.setAttribute('aria-expanded', String(open)); });
  panel?.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => { panel.classList.remove('is-open'); menu?.setAttribute('aria-expanded', 'false'); }));
}

function render() {
  setTheme();
  const current = route();
  navState(current);
  document.querySelector('#main').innerHTML = current === 'home' ? home() : current === 'models' ? modelsPage() : current === 'docs' ? docsPage() : dashboardPage();
  applyTranslations();
  attachPageEvents();
  addMotion();
  if (current === 'dashboard') loadDashboard();
}

state.models = [];
window.addEventListener('popstate', render);
window.addEventListener('hashchange', render);
setTheme();
globalEvents();
loadModels(state.apiKey).then((models) => { state.models = models; render(); });
render();
