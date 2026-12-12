export const links = { home: '/', models: '/models', docs: '/docs', dashboard: '/dashboard' };

export const words = {
  ru: {
    home: 'Главная', models: 'Модели', docs: 'Подключение', dashboard: 'Кабинет', skip: 'К содержимому',
    theme: 'Переключить тему', language: 'Switch to English', privacy: 'Конфиденциальность',
    hero: ['Все модели.', 'Один ключ.'], intro: 'FreezerAI подключает Claude Code, Codex и другие клиенты к одному API. Каталог, баланс и история запросов в одном кабинете.',
    openDashboard: 'Открыть кабинет', browseModels: 'Смотреть модели', allModels: 'Все модели',
    heroFactFamilies: 'Claude, GPT, Gemini и другие', heroFactBilling: 'оплата по токенам',
    stepsTitle: 'Три шага до первого запроса',
    steps: [
      ['Получи ключ', 'Купи доступ на FunPay. Ключ придёт в заказе и подойдёт для кабинета и клиента.'],
      ['Подключи клиент', 'Скопируй адрес API и шаблон для Claude Code, Codex, Cursor или другого клиента.'],
      ['Отправляй запросы', 'Выбери ID модели в каталоге и работай из привычного редактора.'],
    ],
    bandLead: 'Не подписка. Просто токены.',
    bandText: 'Платишь только за использованные токены. Баланс, история и множители моделей видны в кабинете.',
    closingTitle: 'Первый запрос через минуту.',
    closingText: 'Ключ и настройки готовы. Осталось подключить клиент.',
    modelTeaser: 'Найди нужную модель и скопируй её ID.', docsTeaser: 'Выбери клиент и скопируй настройки.',
    quick: 'Адрес API', quickIntro: 'Выбери формат, который поддерживает твой клиент.', protocol: 'Формат API', copy: 'Скопировать', copied: 'Скопировано', copyFailed: 'Не удалось скопировать. Выдели текст вручную.',
    faqTitle: 'Частые вопросы', faqs: [
      ['Где взять ключ?', 'Ключ приходит после покупки на FunPay. Введи его в кабинете или укажи в настройках клиента.'],
      ['Что делать, если закончился баланс?', 'Свяжись с продавцом через чат заказа на FunPay. После пополнения обнови кабинет.'],
      ['Где взять ID модели?', 'Открой каталог и нажми на ID рядом с моделью. Вставь его в поле Model ID своего клиента.'],
      ['Можно ли отправить запрос на сайте?', 'Нет. Сайт нужен для управления доступом, а запросы отправляются из твоего клиента через API.'],
    ],
    catalogText: 'Выбери модель и скопируй её ID для настроек клиента.', search: 'Поиск по названию или ID',
    model: 'Модель', rate: 'Множитель', catalogOffline: 'Показан сохранённый каталог. Текущая доступность может отличаться.', catalogEmpty: 'Модели не найдены. Проверь запрос или очисти поиск.',
    docsText: 'Выбери клиент. Скопируй настройки и укажи модель из каталога.', onThisPage: 'Клиенты',
    docsKeyReady: 'Твой ключ из кабинета уже подставлен в шаблоны ниже. Скопируй настройки и укажи модель из каталога.',
    docsKeyHint: 'Задай FREEZERAI_API_KEY в той же сессии терминала, в которой запускаешь клиент, или скопируй ключ в кабинете. ID можно скопировать в каталоге.',
    dashboardText: 'Проверь баланс и скопируй настройки для своего клиента.', signIn: 'Войти', signOut: 'Выйти',
    apiKey: 'API ключ', keyHint: 'Введи ключ из заказа на FunPay.', showKey: 'Показать ключ', hideKey: 'Скрыть ключ',
    keyWarning: 'Не пересылай ключ в мессенджеры и на чужие сайты. Если он утёк, напиши продавцу в чат заказа и замени ключ.',
    invalid: 'Ключ не найден. Проверь его и попробуй снова.', unavailable: 'Не удалось связаться с сервисом. Попробуй ещё раз.', loading: 'Проверяем ключ…',
    balance: 'Доступный баланс', created: 'Ключ создан', refresh: 'Обновить',
    history: 'История запросов', historyDate: 'Дата и время', historyModel: 'Модель', historyTokens: 'Токены', historyEmpty: 'Запросов пока нет.',
    noticeTitle: 'Подтверди заказ на FunPay',
    noticeBody: 'Заказ #{order} ждёт подтверждения. Открой FunPay и нажми «Подтвердить выполнение», чтобы продавец получил оплату.',
    noticeOpen: 'Открыть заказ',
    apiAlertTitle: 'API-доступ временно не работает',
    apiAlertBody: 'Апстрим не отвечает на тестовый запрос. Баланс и ключ в порядке. Мы уже проверяем и скоро вернём доступ — напиши продавцу в чат заказа, если это затянется.',
    privacyText: 'Тема, язык и привязанный кабинет сохраняются в этом браузере, поэтому ключ не нужно вводить при каждом визите. Выход удаляет сохранённый ключ. Не публикуй ключ и не передавай его посторонним.',
    notFound: 'Страница не найдена', notFoundText: 'Проверь адрес или вернись на главную.', backHome: 'На главную',
  },
  en: {
    home: 'Home', models: 'Models', docs: 'Setup', dashboard: 'Dashboard', skip: 'Skip to content',
    theme: 'Toggle theme', language: 'Переключить на русский', privacy: 'Privacy',
    hero: ['Every model.', 'One key.'], intro: 'FreezerAI connects Claude Code, Codex, and other clients to one API. Catalog, balance, and request history in a single dashboard.',
    openDashboard: 'Open dashboard', browseModels: 'Browse models', allModels: 'All models',
    heroFactFamilies: 'Claude, GPT, Gemini, and more', heroFactBilling: 'pay per token',
    stepsTitle: 'Three steps to your first request',
    steps: [
      ['Get a key', 'Buy access on FunPay. The key arrives in your order and works for the dashboard and your client.'],
      ['Connect a client', 'Copy the API address and a ready template for Claude Code, Codex, Cursor, or another client.'],
      ['Send requests', 'Pick a model ID in the catalog and work from your editor.'],
    ],
    bandLead: 'Not a subscription. Just tokens.',
    bandText: 'You pay only for the tokens you use. Balance, history, and model multipliers stay visible in your dashboard.',
    closingTitle: 'Your first request in a minute.',
    closingText: 'The key and setup are ready. Connect your client.',
    modelTeaser: 'Find a model and copy its ID.', docsTeaser: 'Choose a client and copy its configuration.',
    quick: 'API address', quickIntro: 'Choose the format your client supports.', protocol: 'API format', copy: 'Copy', copied: 'Copied', copyFailed: 'Could not copy. Select the text to copy it manually.',
    faqTitle: 'Common questions', faqs: [
      ['Where do I get a key?', 'Your key is delivered after purchase on FunPay. Enter it in your dashboard or in your client settings.'],
      ['What if my balance runs out?', 'Contact the seller in your FunPay order chat. Refresh the dashboard after the top-up.'],
      ['Where do I find the model ID?', 'Open the catalog and click the ID next to a model. Paste it into your client’s Model ID field.'],
      ['Can I send requests from the website?', 'No. The site manages access. Send requests from your client through the API.'],
    ],
    catalogText: 'Choose a model and copy its ID into your client settings.', search: 'Search by name or ID',
    model: 'Model', rate: 'Multiplier', catalogOffline: 'Showing a saved catalog. Current availability may differ.', catalogEmpty: 'No matching models. Check or clear your search.',
    docsText: 'Choose a client. Copy its configuration and select a model from the catalog.', onThisPage: 'Clients',
    docsKeyReady: 'Your dashboard key is already filled into the templates below. Copy the settings and choose a model from the catalog.',
    docsKeyHint: 'Set FREEZERAI_API_KEY in the same terminal session where you launch the client, or copy the key from your dashboard. Copy a model ID from the catalog.',
    dashboardText: 'Check your balance and copy the settings for your client.', signIn: 'Sign in', signOut: 'Sign out',
    apiKey: 'API key', keyHint: 'Enter the key from your FunPay order.', showKey: 'Show key', hideKey: 'Hide key',
    keyWarning: 'Never send this key in messengers or paste it into untrusted sites. If it leaks, ask the seller in the order chat to replace it.',
    invalid: 'Key not found. Check it and try again.', unavailable: 'Could not reach the service. Try again.', loading: 'Checking your key…',
    balance: 'Available balance', created: 'Key created', refresh: 'Refresh',
    history: 'Request history', historyDate: 'Date and time', historyModel: 'Model', historyTokens: 'Tokens', historyEmpty: 'No requests yet.',
    noticeTitle: 'Confirm your FunPay order',
    noticeBody: 'Order #{order} is waiting for confirmation. Open FunPay and press “Confirm fulfilment” so the seller receives the payment.',
    noticeOpen: 'Open order',
    apiAlertTitle: 'API access is temporarily down',
    apiAlertBody: 'The upstream is not answering a test request. Your key and balance are fine. We are already checking and will restore access shortly — contact the seller in your order chat if it takes longer.',
    privacyText: 'Your browser saves your theme, language, and linked account, so the key is not requested on every visit. Signing out removes the saved key. Keep your key private.',
    notFound: 'Page not found', notFoundText: 'Check the address or go back home.', backHome: 'Back to home',
  },
};

const profileName = (id) => String(id).replace(/[^a-zA-Z0-9_-]/g, '-');

function modelLines(models, prefix = '') {
  return models.map(({ id, name }) => `${prefix}${id}${name && name !== id ? ` — ${name}` : ''}`).join('\n');
}

export function guides(base, models = [], key = '') {
  const v1 = `${base}/v1`;
  const ids = modelLines(models);
  const commented = modelLines(models, '# ');
  const opencodeModels = Object.fromEntries(models.map(({ id, name }) => [id, { name: name || id }]));
  const codexProfiles = models.map(({ id }) => `[profiles.${profileName(id)}]\nmodel = "${id}"\nmodel_provider = "freezerai"`).join('\n\n');
  // A signed-in visitor gets their own key inside every snippet; everyone else
  // sees the placeholder and the environment-variable form.
  const placeholder = 'sk-…';
  const shownKey = key || placeholder;
  const powershellKey = key ? `"${key}"` : '$env:FREEZERAI_API_KEY';
  return [
    { id: 'claude', title: 'Claude Code', reference: 'https://code.claude.com/docs/en/llm-gateway-connect',
      ru: 'Укажи адрес без /v1 — Claude Code сам добавит /v1/messages. Инструменты, блоки tool_use/tool_result и потоковая передача идут нативно, поэтому агентские функции работают. В сниппете перечислены все модели каталога: замени ID после --model на нужный.',
      en: 'Use the address without /v1 — Claude Code appends /v1/messages itself. Tools, tool_use/tool_result blocks, and streaming pass through natively, so agentic features work. The snippet lists every catalog model: replace the ID after --model with the one you need.',
      code: `$env:ANTHROPIC_BASE_URL = "${base}"\n$env:ANTHROPIC_AUTH_TOKEN = ${powershellKey}\nclaude --model claude-sonnet-5-5\n\n# All model IDs:\n${commented}` },
    { id: 'codex', title: 'Codex', reference: 'https://developers.openai.com/codex/config-advanced',
      ru: 'Добавь настройки в ~/.codex/config.toml и запусти Codex с переменной FREEZERAI_API_KEY. В файле уже есть профиль для каждой модели каталога: codex --profile <имя>.',
      en: 'Add this to ~/.codex/config.toml and launch Codex with FREEZERAI_API_KEY set. The file includes a profile for every catalog model: codex --profile <name>.',
      code: `# PowerShell: $env:FREEZERAI_API_KEY = "${shownKey}"\nmodel = "gpt-6.2-sol"\nmodel_provider = "freezerai"\n\n[model_providers.freezerai]\nname = "FreezerAI"\nbase_url = "${v1}"\nenv_key = "FREEZERAI_API_KEY"\nwire_api = "responses"\n\n# Run any model with: codex --profile <name>\n${codexProfiles}` },
    { id: 'opencode', title: 'OpenCode 2', reference: 'https://opencode.ai/docs/providers',
      ru: 'Добавь провайдера в opencode.json. Ключ указывается в settings.apiKey: он уже подставлен из кабинета. В models перечислены все модели каталога. Для OpenCode 1 синтаксис отличается: смотри документацию своей версии.',
      en: 'Add the provider to opencode.json. The key goes into settings.apiKey and is already filled from your dashboard. models lists every catalog model. The syntax differs in OpenCode 1; see the docs for your version.',
      code: JSON.stringify({ model: 'freezerai/claude-sonnet-5-5', providers: { freezerai: { name: 'FreezerAI', env: ['FREEZERAI_API_KEY'], package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: v1, apiKey: shownKey }, models: opencodeModels } } }, null, 2) },
    { id: 'cursor', title: 'Cursor', reference: 'https://cursor.com/docs/settings/api-keys',
      ru: 'Открой настройки Models и укажи ключ и Override OpenAI Base URL. Ниже перечислены все ID моделей. Не все встроенные функции Cursor используют сторонний API.',
      en: 'Open Models in settings and set the key and Override OpenAI Base URL. Every model ID is listed below. Not all built-in Cursor features use a third-party API.',
      code: `Override OpenAI Base URL: ${v1}\nAPI Key: ${shownKey}\nModel ID: gpt-6.2-sol\n\nAll model IDs:\n${ids}` },
    { id: 'cline', title: 'Cline', reference: 'https://docs.cline.bot/provider-config/openai-compatible',
      ru: 'Выбери OpenAI Compatible, вставь Base URL, API Key и свой ключ. Ниже перечислены все ID моделей для поля Model ID.',
      en: 'Choose OpenAI Compatible, then paste the base URL, API key, and every model ID for the Model ID field.',
      code: `Provider: OpenAI Compatible\nBase URL: ${v1}\nAPI Key: ${shownKey}\nModel ID: claude-sonnet-5-5\n\nAll model IDs:\n${ids}` },
    { id: 'aider', title: 'Aider', reference: 'https://aider.chat/docs/llms/openai-compat.html',
      ru: 'В PowerShell задай переменные OpenAI и добавь префикс openai/ перед ID модели. Ниже перечислены все ID каталога.',
      en: 'In PowerShell, set the OpenAI variables and add the openai/ prefix to the model ID. Every catalog ID is listed below.',
      code: `$env:OPENAI_API_BASE = "${v1}"\n$env:OPENAI_API_KEY = ${powershellKey}\naider --model openai/claude-sonnet-5-5\n\n# Any other model:\n# aider --model openai/<model-id>\n# All model IDs:\n${commented}` },
  ];
}
