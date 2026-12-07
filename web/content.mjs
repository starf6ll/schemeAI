export const links = { home: '/', models: '/models', docs: '/docs', dashboard: '/dashboard' };

export const words = {
  ru: {
    home: 'Главная', models: 'Модели', docs: 'Подключение', dashboard: 'Кабинет', skip: 'К содержимому',
    theme: 'Переключить тему', language: 'Switch to English', privacy: 'Конфиденциальность',
    hero: ['Модели для', 'твоего кода'], intro: 'Подключи FreezerAI к Claude Code, Codex или другому клиенту. Один ключ для доступа к каталогу и балансу.',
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
    dashboardText: 'Проверь баланс и скопируй настройки для своего клиента.', signIn: 'Войти', signOut: 'Выйти',
    apiKey: 'API ключ', keyHint: 'Введи ключ из заказа на FunPay.', showKey: 'Показать ключ', hideKey: 'Скрыть ключ',
    invalid: 'Ключ не найден. Проверь его и попробуй снова.', unavailable: 'Не удалось связаться с сервисом. Попробуй ещё раз.', loading: 'Проверяем ключ…',
    balance: 'Доступный баланс', created: 'Ключ создан', refresh: 'Обновить',
    history: 'История запросов', historyDate: 'Дата и время', historyModel: 'Модель', historyTokens: 'Токены', historyEmpty: 'Запросов пока нет.',
    noticeTitle: 'Подтверди заказ на FunPay',
    noticeBody: 'Заказ #{order} ждёт подтверждения. Открой FunPay и нажми «Подтвердить выполнение», чтобы продавец получил оплату.',
    noticeOpen: 'Открыть заказ', noticeConfirm: 'Я подтвердил', noticeConfirmed: 'Отметили. Если заказ ещё не подтверждён, открой его на FunPay.', noticeFailed: 'Не удалось обновить уведомление. Попробуй ещё раз.',
    admin: 'Админ-панель', adminText: 'Прикрепи напоминание о подтверждении заказа к ключам из заказа.',
    adminSecret: 'Секрет администратора', adminKeys: 'API-ключи, по одному в строке', adminKeysHint: 'Можно вставить до 500 ключей. Повторы и лишние пробелы игнорируются.',
    adminOrder: 'Номер заказа или ссылка FunPay', adminOrderHint: 'Например, A1B2C3D4 или https://funpay.com/orders/A1B2C3D4/',
    adminAttach: 'Прикрепить уведомление', adminAttached: 'Уведомление прикреплено к ключам:', adminMissing: 'Ключи не найдены:',
    adminEmptyKeys: 'Введи хотя бы один ключ.', adminEmptyOrder: 'Укажи номер заказа или ссылку FunPay.', adminError: 'Не удалось выполнить запрос. Проверь секрет и данные.',
    privacyText: 'Тема, язык и привязанный кабинет сохраняются в этом браузере, поэтому ключ не нужно вводить при каждом визите. Выход удаляет сохранённый ключ. Не публикуй ключ и не передавай его посторонним.',
    notFound: 'Страница не найдена', notFoundText: 'Проверь адрес или вернись на главную.', backHome: 'На главную',
  },
  en: {
    home: 'Home', models: 'Models', docs: 'Setup', dashboard: 'Dashboard', skip: 'Skip to content',
    theme: 'Toggle theme', language: 'Переключить на русский', privacy: 'Privacy',
    hero: ['Models for', 'your code'], intro: 'Connect FreezerAI to Claude Code, Codex, or another client. Use one key to access the model catalog and your balance.',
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
    dashboardText: 'Check your balance and copy the settings for your client.', signIn: 'Sign in', signOut: 'Sign out',
    apiKey: 'API key', keyHint: 'Enter the key from your FunPay order.', showKey: 'Show key', hideKey: 'Hide key',
    invalid: 'Key not found. Check it and try again.', unavailable: 'Could not reach the service. Try again.', loading: 'Checking your key…',
    balance: 'Available balance', created: 'Key created', refresh: 'Refresh',
    history: 'Request history', historyDate: 'Date and time', historyModel: 'Model', historyTokens: 'Tokens', historyEmpty: 'No requests yet.',
    noticeTitle: 'Confirm your FunPay order',
    noticeBody: 'Order #{order} is waiting for confirmation. Open FunPay and press “Confirm completion” so the seller receives the payment.',
    noticeOpen: 'Open order', noticeConfirm: 'I confirmed', noticeConfirmed: 'Marked. If the order is still unconfirmed, open it on FunPay.', noticeFailed: 'Could not update the notice. Try again.',
    admin: 'Admin panel', adminText: 'Attach an order-confirmation reminder to the keys from an order.',
    adminSecret: 'Admin secret', adminKeys: 'API keys, one per line', adminKeysHint: 'Up to 500 keys. Duplicates and extra whitespace are ignored.',
    adminOrder: 'FunPay order ID or link', adminOrderHint: 'For example, A1B2C3D4 or https://funpay.com/orders/A1B2C3D4/',
    adminAttach: 'Attach notice', adminAttached: 'Notice attached to keys:', adminMissing: 'Keys not found:',
    adminEmptyKeys: 'Enter at least one key.', adminEmptyOrder: 'Enter a FunPay order ID or link.', adminError: 'Request failed. Check the secret and the data.',
    privacyText: 'Your browser saves your theme, language, and linked account, so the key is not requested on every visit. Signing out removes the saved key. Keep your key private.',
    notFound: 'Page not found', notFoundText: 'Check the address or go back home.', backHome: 'Back to home',
  },
};

const profileName = (id) => String(id).replace(/[^a-zA-Z0-9_-]/g, '-');

function modelLines(models, prefix = '') {
  return models.map(({ id, name }) => `${prefix}${id}${name && name !== id ? ` — ${name}` : ''}`).join('\n');
}

export function guides(base, models = []) {
  const v1 = `${base}/v1`;
  const ids = modelLines(models);
  const commented = modelLines(models, '# ');
  const opencodeModels = Object.fromEntries(models.map(({ id, name }) => [id, { name: name || id }]));
  const codexProfiles = models.map(({ id }) => `[profiles.${profileName(id)}]\nmodel = "${id}"\nmodel_provider = "freezerai"`).join('\n\n');
  return [
    { id: 'claude', title: 'Claude Code', reference: 'https://code.claude.com/docs/en/llm-gateway-connect',
      ru: 'Укажи адрес без /v1 — Claude Code сам добавит /v1/messages. Инструменты, блоки tool_use/tool_result и потоковая передача идут нативно, поэтому агентские функции работают. В сниппете перечислены все модели каталога: замени ID после --model на нужный.',
      en: 'Use the address without /v1 — Claude Code appends /v1/messages itself. Tools, tool_use/tool_result blocks, and streaming pass through natively, so agentic features work. The snippet lists every catalog model: replace the ID after --model with the one you need.',
      code: `$env:ANTHROPIC_BASE_URL = "${base}"\n$env:ANTHROPIC_AUTH_TOKEN = $env:FREEZERAI_API_KEY\nclaude --model claude-sonnet-5-5\n\n# All model IDs:\n${commented}` },
    { id: 'codex', title: 'Codex', reference: 'https://developers.openai.com/codex/config-advanced',
      ru: 'Добавь настройки в ~/.codex/config.toml и запусти Codex с переменной FREEZERAI_API_KEY. В файле уже есть профиль для каждой модели каталога: codex --profile <имя>.',
      en: 'Add this to ~/.codex/config.toml and launch Codex with FREEZERAI_API_KEY set. The file includes a profile for every catalog model: codex --profile <name>.',
      code: `model = "gpt-6.2-sol"\nmodel_provider = "freezerai"\n\n[model_providers.freezerai]\nname = "FreezerAI"\nbase_url = "${v1}"\nenv_key = "FREEZERAI_API_KEY"\nwire_api = "responses"\n\n# Run any model with: codex --profile <name>\n${codexProfiles}` },
    { id: 'opencode', title: 'OpenCode 2', reference: 'https://opencode.ai/docs/providers',
      ru: 'Добавь провайдера в opencode.json. В models перечислены все модели каталога. Для OpenCode 1 синтаксис отличается: смотри документацию своей версии.',
      en: 'Add the provider to opencode.json. models lists every catalog model. The syntax differs in OpenCode 1; see the docs for your version.',
      code: JSON.stringify({ model: 'freezerai/claude-sonnet-5-5', providers: { freezerai: { name: 'FreezerAI', env: ['FREEZERAI_API_KEY'], package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: v1 }, models: opencodeModels } } }, null, 2) },
    { id: 'cursor', title: 'Cursor', reference: 'https://cursor.com/docs/settings/api-keys',
      ru: 'Открой настройки Models и укажи ключ и Override OpenAI Base URL. Ниже перечислены все ID моделей. Не все встроенные функции Cursor используют сторонний API.',
      en: 'Open Models in settings and set the key and Override OpenAI Base URL. Every model ID is listed below. Not all built-in Cursor features use a third-party API.',
      code: `Override OpenAI Base URL: ${v1}\nModel ID: gpt-6.2-sol\n\nAll model IDs:\n${ids}` },
    { id: 'cline', title: 'Cline', reference: 'https://docs.cline.bot/provider-config/openai-compatible',
      ru: 'Выбери OpenAI Compatible, вставь Base URL и свой ключ. Ниже перечислены все ID моделей для поля Model ID.',
      en: 'Choose OpenAI Compatible, then paste the base URL and key. Every model ID for the Model ID field is listed below.',
      code: `Provider: OpenAI Compatible\nBase URL: ${v1}\nModel ID: claude-sonnet-5-5\n\nAll model IDs:\n${ids}` },
    { id: 'aider', title: 'Aider', reference: 'https://aider.chat/docs/llms/openai-compat.html',
      ru: 'В PowerShell задай переменные OpenAI и добавь префикс openai/ перед ID модели. Ниже перечислены все ID каталога.',
      en: 'In PowerShell, set the OpenAI variables and add the openai/ prefix to the model ID. Every catalog ID is listed below.',
      code: `$env:OPENAI_API_BASE = "${v1}"\n$env:OPENAI_API_KEY = $env:FREEZERAI_API_KEY\naider --model openai/claude-sonnet-5-5\n\n# Any other model:\n# aider --model openai/<model-id>\n# All model IDs:\n${commented}` },
  ];
}
