# FreezerAI

Публичный каталог и кабинет FreezerAI, шлюз к Etage и Telegram бот для управления ключами. Сайт не содержит чата. `/`, `/models`, `/docs`, `/dashboard` и `/privacy` собираются в отдельные HTML документы: ссылки и обновление страницы работают без клиентского роутера.

## Развёртывание

1. Импортируй `starf6ll/schemeAI` в Vercel. В **Settings → Build and Deployment** используй пресет **Other**, Node.js **22.x**, build `npm run build`, output `dist`. Эти параметры также заданы в репозитории. Не добавляй `runtime: nodejs22.x` в `vercel.json`: штатную среду для `api/gateway.js` определяет Vercel.
2. Открой проект → **Storage** → **Create Database** → **Upstash Redis** в Marketplace. Выбери Free в настройках Upstash, подключи базу к проекту и проверь REST переменные. При ручном подключении их значения находятся в Upstash → **Connect → REST**. Используй обычный токен с разрешением на запись, не read-only token.
3. Добавь переменные в **Settings → Environment Variables** и сделай новый Deploy. После привязки GitHub дальнейшие push в производственную ветку запустят сборку автоматически.

| Переменная | Значение |
| --- | --- |
| `KV_REST_API_URL` | HTTPS REST URL из Vercel KV / Upstash |
| `KV_REST_API_TOKEN` | REST токен с правом записи, не read-only |
| `ETAGE_API_KEY` | Действующий серверный ключ Etage |
| `UPSTREAM_BASE_URL` | Необязательно; по умолчанию `https://api.etage.one/v1` |
| `TELEGRAM_BOT_TOKEN` | Токен BotFather |
| `TELEGRAM_WEBHOOK_SECRET` | Случайный секрет для проверки запросов Telegram |
| `PUBLIC_APP_URL` | Публичный адрес для регистрации Telegram webhook |
| `SITE_BASE_URL` | Публичный адрес сайта для сборки; по умолчанию `https://freezerai.vercel.app` |
| `MODEL_MULTIPLIERS_JSON` | Необязательная карта ID моделей и множителей; в [`model-multipliers.example.json`](model-multipliers.example.json) лежит готовый набор |
| `MODEL_CATALOG_JSON` | Необязательный резервный каталог |
| `FALLBACK_MODEL` | Необязательно; модель на случай недоступности запрошенной, по умолчанию `glm-5.3-flash`; для моделей без цензуры используется `glm-5.3-flash-uncensored` |
| `ADMIN_CREDIT_SECRET` | Секрет для `POST /api/admin/credit`; нужен для плагина FunPay и ручных начислений |

Не добавляй секреты в git. Для локальной проверки можно создать `.env.local` из `.env.example`.

`KV_REST_API_URL` и `KV_REST_API_TOKEN` — основные имена; старые `UPSTASH_REDIS_REST_URL` и `UPSTASH_REDIS_REST_TOKEN` продолжают работать как запасной вариант. Переменные `KV_URL`, `REDIS_URL` и `KV_REST_API_READ_ONLY_TOKEN` шлюзу не нужны: он обращается к базе по HTTPS REST, а не по TCP.

### Адреса и маршруты

- `https://freezerai.vercel.app/models` — страница каталога. Она получает только публичные сведения о моделях через `/site-data/models`, без upstream ключа в браузере.
- `https://freezerai.vercel.app/v1/models` — JSON с авторизацией. Для OpenAI совместимых клиентов базовый адрес — `https://freezerai.vercel.app/v1`; для Claude Code — `https://freezerai.vercel.app`. Поддомен не нужен. Если в настройках осталась `PUBLIC_API_BASE_URL`, её можно удалить: сборка её больше не использует.
- `GET /v1/account` — кабинет по ключу, включая нулевой баланс. `POST /v1/chat/completions`, `/v1/responses`, `/v1/messages`, `/v1/messages/count_tokens` — прокси. Поддержка модели и возможностей клиента зависит от Etage. Например, наличие модели в каталоге не гарантирует поддержку Responses API, а отдельной генерации изображений в текущем шлюзе нет.
- `/v1/messages` проксируется нативно: `tools`, блоки `tool_use`/`tool_result`, системные сообщения и потоковые события идут без преобразования, поэтому агентские функции Claude Code работают. `/v1/messages/count_tokens` тоже проксируется, а при недоступности upstream считает токены локально.

На `/docs` есть примеры для Claude Code, Codex, OpenCode 2, Cursor, Cline и Aider. Каждый сниппет содержит весь каталог: профили Codex для всех моделей, полный список `models` в OpenCode и полный перечень ID для остальных клиентов. Учётные данные Env для разных протоколов указаны рядом с примерами.

Множители можно задать целиком: скопируй [`model-multipliers.example.json`](model-multipliers.example.json), выставь нужные значения и помести JSON в `MODEL_MULTIPLIERS_JSON`. В шаблоне уже перечислены все модели каталога со значением `1`; значение — это множитель, а не процент. Если карта не задана, действуют встроенные значения по умолчанию.

Модели без цензуры — `glm-5.3-flash-uncensored`, `deepseek-v4.1-flash-1017-uncensored` и `kimi-k3.1-pro-uncensored` — входят в стандартный каталог под собственными публичными ID. На upstream они уходят как abliterated-варианты (`glm-5.3-flash-abliterated` и т.п.); соответствие зашито в `UNCENSORED_ROUTES` в `api/gateway.js` и не зависит от `MODEL_ROUTES_JSON`.

Если upstream отвечает ошибкой, шлюз повторяет запрос через `glm-5.3-flash` (или через `glm-5.3-flash-uncensored` для моделей без цензуры) со строгой инструкцией отвечать от имени запрошенной модели. Повтор выполняется почти при любой ошибке — недоступность модели, таймаут, лимит запросов, запрет доступа к модели. Не повторяются только ошибки, которые повтор не исправит: пустой баланс или квота upstream, некорректный запрос клиента, слишком большой запрос и неподдерживаемый маршрут (для Anthropic он уходит в OpenAI-шим). Клиент получает ответ с исходным ID модели и заголовок `x-freezerai-fallback`; токены служебной инструкции не списываются с баланса.

Тексты ошибок upstream клиенту не передаются: ответ всегда содержит собственное техническое сообщение FreezerAI, потому что в исходном тексте могут быть упомянуты провайдер, аккаунт или внутренний маршрут.

Стрим всегда завершается корректно: если upstream закрывает поток без чанка с `finish_reason`, шлюз дописывает терминальный чанк и `[DONE]` (для Anthropic — `message_delta`/`message_stop`). Без этого клиенты вроде OpenCode прерывают ответ ошибкой «stream ended without finish_reason».

### VPS

На своём сервере шлюз и статика работают в одном процессе Node.js 22, база остаётся во внешнем Upstash. Нужны домен, Caddy и systemd.

1. Установи Node.js 22 и Caddy, создай пользователя `freezerai` и каталог `/opt/freezerai`.
2. Скопируй репозиторий в `/opt/freezerai`, создай `.env` из [`.env.example`](.env.example), укажи `SITE_BASE_URL=https://твой-домен`, `PUBLIC_APP_URL=https://твой-домен`, `PORT=3000`, `HOST=127.0.0.1`, ключи Upstash, Etage и Telegram.
3. Скопируй [`deploy/freezerai.service`](deploy/freezerai.service) в `/etc/systemd/system/`, выполни `sudo systemctl daemon-reload && sudo systemctl enable --now freezerai`.
4. Замени домен в [`Caddyfile`](Caddyfile), скопируй его в `/etc/caddy/Caddyfile` и выполни `sudo systemctl reload caddy`.
5. Обновляй сайт командой [`deploy.sh`](deploy.sh) (git pull, `npm ci`, сборка, рестарт).

Caddy отключает сжатие и буферизацию для `/v1/*` (`flush_interval -1`), иначе потоковые ответы приходят кусками с задержкой или обрываются. В `server.mjs` отключён `requestTimeout`, чтобы длинные ответы не обрывались на уровне Node. Telegram webhook после переезда нужно перерегистрировать на новый домен. Не забудь закрыть порт `3000` файрволом: наружу должен смотреть только Caddy.

[Условия Vercel Hobby](https://vercel.com/docs/plans/hobby) разрешают только личное некоммерческое использование. Для продажи доступа через FunPay нужен тариф или хостинг, разрешающий коммерческую эксплуатацию; VPS решает это ограничение.

### Telegram

После первого деплоя зарегистрируй webhook методом [`setWebhook`](https://core.telegram.org/bots/api#setwebhook) с URL `https://freezerai.vercel.app/api/telegram/webhook` и полем `secret_token`, совпадающим с `TELEGRAM_WEBHOOK_SECRET`. Только после регистрации отправь `/start`. Бот отвечает только владельцу с ID `1420898868`. Меню позволяет выпустить пачку ключей, посмотреть остаток, пополнить ключ, заблокировать или разблокировать его, а также изменить общий множитель списания.

Общий множитель списания хранится в Redis по ключу `config:charge-rate` и настраивается кнопкой «Множитель ×…» или командой `/rate`. Заблокировать и разблокировать ключ можно кнопками в меню либо командами `/block sk-…` и `/unblock sk-…`; в текущей схеме это один и тот же ключ для кабинета и API.

### Начисление токенов на ключ

В меню администратора есть кнопка «Начислить токены». Она принимает строку `sk-… 250000` и добавляет ровно указанное число токенов. То же доступно командой:

```text
/credit sk-… 250000
```

Для серверных интеграций есть `POST /api/admin/credit` с заголовком `x-admin-secret` (значение `ADMIN_CREDIT_SECRET`) и телом:

```json
{ "apiKey": "sk-…", "tokens": 250000, "reason": "review", "orderId": "123" }
```

Ответ содержит новый баланс. Без настроенного `ADMIN_CREDIT_SECRET` маршрут всегда отвечает `403`. Начисление атомарное (`INCRBY`), поэтому параллельные пополнения не теряются.

Ключи для продажи выпускает `POST /api/admin/keys` с тем же заголовком `x-admin-secret`:

```json
{ "millions": 100, "count": 50 }
```

`millions` — лимит одного ключа в миллионах (1–1000), `count` — количество ключей (1–500). Ответ содержит массив `keys`, номинал и итоговый баланс каждого ключа. Ключи создаются тем же кодом, что и в Telegram-боте, поэтому сразу работают в `/v1/account` и кабинете. Без `ADMIN_CREDIT_SECRET` маршрут отвечает `403`.

### Напоминание подтвердить заказ

Напоминание прикрепляется из Telegram-бота администратора. Кнопка **«Напоминание FunPay»**: сначала бот просит номер заказа (или ссылку), затем — ключи, по одному в строке (до 500). То же одной командой:

```text
/notice A1B2C3D4
sk-…
sk-…
```

Напоминание появляется в кабинете покупателя, ведёт на заказ и исчезает, когда заказ подтверждён (плагин ловит закрытие заказа). Снять вручную — `/notice_off A1B2C3D4` в боте. Активные напоминания — `/notices`. Для серверных интеграций есть `POST /api/admin/notices` с `x-admin-secret`:

```json
{ "keys": ["sk-…", "sk-…"], "orderId": "A1B2C3D4" }
```

Плагин Cardinal создаёт такие напоминания автоматически при выдаче и при запуске проверяет старые оплаченные заказы. Удаление по номеру заказа — `POST /api/admin/notices/remove` с телом `{ "orderId": "A1B2C3D4" }`.

### Плагин FunPay Cardinal

В каталоге [`funpay-plugin`](funpay-plugin/) лежит плагин `freezerai_review_bonus.py`. Он читает только отзывы на 5 звёзд и начисляет 10% от стартового баланса каждого ключа, деля бонус на количество ключей в заказе. Для 10 ключей это по 1% каждому. Плагин идемпотентен, хранит состояние в `storage/plugins/freezerai_review_bonus_orders.json` и не изменяет ядро Cardinal. Инструкция — в [`funpay-plugin/README.md`](funpay-plugin/README.md).

## Проверки

```bash
npm ci
npm run lint
npm test
npm run test:plugin
npm run dev
```

На VPS после `npm run build` процесс запускается командой `npm start` (или через systemd из `deploy/freezerai.service`). Сборка читает `SITE_BASE_URL`, поэтому адрес в примерах `/docs` совпадает с доменом, на котором открыт сайт.

Локальный просмотр доступен на `http://127.0.0.1:4174`. Без Redis и Etage кабинет и генерация не работают; страницы и сохранённый каталог доступны. При наличии `.env.local` можно запустить `npm run build`, затем `node --env-file=.env.local scripts/preview.mjs`. Для проверки самого артефакта Vercel после `vercel pull` используй `vercel build --prod`.

Список Etage проверяется локально командой `curl https://api.etage.one/v1/models -H "Authorization: Bearer $ETAGE_API_KEY"`. В [`model-catalog.json`](model-catalog.json) сохранены только полученные ID и отображаемые названия; отсутствие действующего подключения явно помечается в каталоге.

Векторная иллюстрация создана для FreezerAI. Шрифт Manrope и Google Material Symbols Rounded размещены локально; тексты лицензий лежат рядом с ресурсами в `web/assets/`.
