# FreezerAI

Публичный каталог и кабинет FreezerAI, шлюз к Etage и Telegram бот для управления ключами. Сайт не содержит чата. `/`, `/models`, `/docs`, `/dashboard` и `/privacy` собираются в отдельные HTML документы: ссылки и обновление страницы работают без клиентского роутера.

## Развёртывание

1. Импортируй `starf6ll/schemeAI` в Vercel. В **Settings → Build and Deployment** используй пресет **Other**, Node.js **22.x**, build `npm run build`, output `dist`. Эти параметры также заданы в репозитории. Не добавляй `runtime: nodejs22.x` в `vercel.json`: штатную среду для `api/gateway.js` определяет Vercel.
2. Открой проект → **Storage** → **Create Database** → **Upstash Redis** в Marketplace. Выбери Free в настройках Upstash, подключи базу к проекту и проверь REST переменные. При ручном подключении их значения находятся в Upstash → **Connect → REST**. Используй обычный токен с разрешением на запись, не read-only token.
3. Добавь переменные в **Settings → Environment Variables** и сделай новый Deploy. После привязки GitHub дальнейшие push в производственную ветку запустят сборку автоматически.

| Переменная | Значение |
| --- | --- |
| `UPSTASH_REDIS_REST_URL` | HTTPS REST URL Upstash |
| `UPSTASH_REDIS_REST_TOKEN` | REST токен Upstash |
| `ETAGE_API_KEY` | Действующий серверный ключ Etage |
| `UPSTREAM_BASE_URL` | Необязательно; по умолчанию `https://api.etage.one/v1` |
| `PUBLIC_API_BASE_URL` | Публичный HTTPS адрес API без `/v1`. Попадает в HTML на этапе сборки |
| `TELEGRAM_BOT_TOKEN` | Токен BotFather |
| `TELEGRAM_WEBHOOK_SECRET` | Случайный секрет для проверки запросов Telegram |
| `MODEL_MULTIPLIERS_JSON` | Необязательная карта ID моделей и множителей |
| `MODEL_CATALOG_JSON` | Необязательный резервный каталог |

Не добавляй секреты в `PUBLIC_API_BASE_URL` или в git. Для локальной проверки можно создать `.env.local` из `.env.example`.

### Адреса и маршруты

- `https://freezerai.vercel.app/models` — страница каталога. Она получает только публичные сведения о моделях через `/site-data/models`, без upstream ключа в браузере.
- `https://api.freezerai.vercel.app/models` и `/v1/models` — JSON с авторизацией. Правило различает хосты, но не регистрирует домен и не выдаёт TLS сертификат. Проверь в Vercel → **Settings → Domains**, что оба имени действительно привязаны к проекту и HTTPS работает. Если вложенное имя под `vercel.app` недоступно, нужен отдельно назначенный алиас `freezerai-api.vercel.app` либо собственный поддомен `api.<домен>`. Установи подтверждённый адрес в `PUBLIC_API_BASE_URL`, затем пересобери сайт.
- `GET /v1/account` — кабинет по ключу, включая нулевой баланс. `POST /v1/chat/completions`, `/v1/responses`, `/v1/messages` — прокси. Поддержка модели и возможностей клиента зависит от Etage. Например, наличие модели в каталоге не гарантирует поддержку Responses API, а отдельной генерации изображений в текущем шлюзе нет.

На `/docs` есть примеры для Claude Code, Codex, OpenCode 2, Cursor, Cline и Aider. Учётные данные Env для разных протоколов указаны рядом с примерами.

[Условия Vercel Hobby](https://vercel.com/docs/plans/hobby) разрешают только личное некоммерческое использование. Для продажи доступа через FunPay нужен тариф или хостинг, разрешающий коммерческую эксплуатацию.

### Telegram

После первого деплоя зарегистрируй webhook методом [`setWebhook`](https://core.telegram.org/bots/api#setwebhook) с URL `https://freezerai.vercel.app/api/telegram/webhook` и полем `secret_token`, совпадающим с `TELEGRAM_WEBHOOK_SECRET`. Только после регистрации отправь `/start`. Бот отвечает только владельцу с ID `1420898868`. Меню позволяет выпустить пачку ключей, посмотреть остаток и пополнить ключ вручную.

## Проверки

```bash
npm ci
npm run lint
npm test
npm run dev
```

Локальный просмотр доступен на `http://127.0.0.1:4174`. Без Redis и Etage кабинет и генерация не работают; страницы и сохранённый каталог доступны. При наличии `.env.local` можно запустить `npm run build`, затем `node --env-file=.env.local scripts/preview.mjs`. Для проверки самого артефакта Vercel после `vercel pull` используй `vercel build --prod`.

Список Etage проверяется локально командой `curl https://api.etage.one/v1/models -H "Authorization: Bearer $ETAGE_API_KEY"`. В [`model-catalog.json`](model-catalog.json) сохранены только полученные ID и отображаемые названия; отсутствие действующего подключения явно помечается в каталоге.

Векторная иллюстрация создана для FreezerAI. Шрифт Manrope и Google Material Symbols Rounded размещены локально; тексты лицензий лежат рядом с ресурсами в `web/assets/`.
