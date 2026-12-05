# schemeAI
# FreezerAI

FreezerAI — серверless API gateway для Vercel. Он принимает OpenAI совместимые запросы на `https://api.freezerai.vercel.app/v1`, переводит Claude Code запросы на `/v1/messages` в upstream OpenAI формат, списывает токены из Upstash Redis и показывает пользователю баланс в кабинете.

## Как работает расчёт

Один реальный токен upstream списывает 10 токенов FreezerAI. После этого применяется множитель модели:

```text
списание = ceil((input_tokens + output_tokens) × 10 × model_multiplier)
```

При потоковых ответах сервис использует `usage`, если upstream его прислал. Если usage отсутствует, применяется оценка по длине входа и выхода. Остаток нельзя увести ниже нуля: списание защищено атомарной Redis операцией.

## Переменные окружения Vercel

Добавь их в Project Settings → Environment Variables для Production, Preview и Development, если нужен локальный preview:

| Переменная | Назначение |
| --- | --- |
| `UPSTASH_REDIS_REST_URL` | REST URL базы Upstash Redis |
| `UPSTASH_REDIS_REST_TOKEN` | REST token базы Upstash Redis |
| `UPSTREAM_BASE_URL` | `https://api.etage.one/v1` |
| `ETAGE_API_KEY` | Действующий ключ upstream, только server side |
| `TELEGRAM_BOT_TOKEN` | Токен бота от BotFather |
| `TELEGRAM_WEBHOOK_SECRET` | Секрет Telegram webhook |
| `PUBLIC_API_BASE_URL` | `https://api.freezerai.vercel.app` |
| `MODEL_MULTIPLIERS_JSON` | JSON карта ID модели и множителей |
| `MODEL_CATALOG_JSON` | Необязательный JSON fallback каталога |

`ETAGE_API_KEY`, Redis token и Telegram token нельзя добавлять в `app.js`, HTML или переменные с префиксом `NEXT_PUBLIC_`. Файл `.env.local` уже исключён из git.

## Upstash Redis в том же Vercel проекте

1. Импортируй GitHub репозиторий `starf6ll/schemeAI` в Vercel.
2. Открой проект в Vercel и перейди в **Storage** или **Integrations**.
3. Выбери интеграцию **Upstash Redis**, создай новую Redis database в том же workspace и привяжи её к проекту.
4. В подключении базы скопируй **REST URL** и **REST Token**. Это значения `UPSTASH_REDIS_REST_URL` и `UPSTASH_REDIS_REST_TOKEN`.
5. Проверь, что переменные добавлены для Production. После сохранения сделай новый Deploy.

Для ручного варианта открой Upstash Console → Redis → Create database, выбери бесплатный регион и добавь два значения из раздела Connect в Vercel Environment Variables. Redis используется только через HTTP SDK `@upstash/redis`, поэтому отдельный TCP порт не нужен.

## Telegram admin bot

Исходник webhook: `api/[[...path]].js` и `lib/telegram.js`. Бот отвечает только Telegram ID `1420898868`. Для любого другого ID он возвращает пустой HTTP 200 и не отправляет сообщение.

После первого deploy открой бота и нажми **Установить webhook** в `/start`. Доступны команды:

```text
/create 1 5
/topup sk-example 2
/menu
```

`/create 1 5` создаёт 5 ключей с балансом 1 000 000 наших токенов каждый. Кнопка **Создать ключи** запускает пошаговый выбор лимита и количества. Бот отправляет сухой список ключей блоками, чтобы его можно было сразу вставить в автовыдачу FunPay. `/topup` добавляет миллионы токенов к существующему ключу.

## API маршруты

На API поддомене ключ обязателен для каталога и любых model запросов:

```text
GET  https://api.freezerai.vercel.app/models
GET  https://api.freezerai.vercel.app/v1/models
GET  https://api.freezerai.vercel.app/v1/account
POST https://api.freezerai.vercel.app/v1/chat/completions
POST https://api.freezerai.vercel.app/v1/responses
POST https://api.freezerai.vercel.app/v1/messages
```

`freezerai.vercel.app/models` — публичная страница просмотра каталога. `api.freezerai.vercel.app/models` — JSON endpoint для harnesses. `vercel.json` направляет API поддомен в catch all function, а основной домен в сайт.

## Подключение инструментов

Полные копируемые сниппеты находятся на `/docs`:

- **Claude Code**: `ANTHROPIC_BASE_URL=https://api.freezerai.vercel.app`, ключ через `ANTHROPIC_AUTH_TOKEN`.
- **Codex**: custom provider в `~/.codex/config.toml` с `base_url=https://api.freezerai.vercel.app/v1`.
- **OpenCode**: provider `freezerai` на `@opencode/ai/providers/openai-compatible`.
- **Cursor**, **Cline**, **Aider**: OpenAI compatible base URL с `/v1`.

При покупке личного домена добавь API домен в Vercel и обнови host matcher в `vercel.json` с `api.freezerai.vercel.app` на нужный production host. После этого замени `PUBLIC_API_BASE_URL` и адрес в `app.js`.

## Локальная проверка

```bash
npm install
npm run lint
npm run build
python -m http.server 4173
```

Для полноценного Vercel preview нужен `vercel dev` и локальные значения Redis и upstream. Без ключа API `GET /v1/models` должен отвечать HTTP 401. Список upstream моделей проверяется командой:

```bash
curl https://api.etage.one/v1/models -H "Authorization: Bearer $ETAGE_API_KEY"
```

Ключ, использованный для локальной проверки в этой сессии, вернул HTTP 401 `invalid_api_key`; он не сохранён в проекте и не публиковался.

## Открытые изображения

Четыре изображения кабелей лежат в `assets/` и используются в сетевой секции главной страницы. Источники и лицензии записаны в [`assets/credits.json`](assets/credits.json), а короткая строка с кредитом находится в футере.
