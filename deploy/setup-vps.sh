#!/usr/bin/env bash
# Initial setup of a fresh Ubuntu 22.04/24.04 or Debian 12 VPS for FreezerAI.
#
# Usage:
#   git clone https://github.com/starf6ll/schemeAI.git /opt/freezerai
#   cd /opt/freezerai
#   sudo ADMIN_CREDIT_SECRET='...' TELEGRAM_BOT_TOKEN='...' ETAGE_API_KEY='...' \
#        bash deploy/setup-vps.sh api.example.com
#
# The script is idempotent: it can be re-run after updating the repository, and
# it keeps an existing REDIS_URL password and filled-in secrets in .env.
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive

DOMAIN="${1:-${DOMAIN:-}}"
APP_DIR="${APP_DIR:-/opt/freezerai}"
APP_USER="${APP_USER:-freezerai}"
APP_GROUP="${APP_GROUP:-$APP_USER}"
REDIS_PASSWORD="${REDIS_PASSWORD:-}"
ENV_FILE="$APP_DIR/.env"

log()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[!] %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[1;31m[x] %s\033[0m\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Запустите через sudo: sudo bash deploy/setup-vps.sh <домен>"
[[ -n "$DOMAIN" ]] || die "Укажите домен: sudo bash deploy/setup-vps.sh api.example.com"
DOMAIN="${DOMAIN#http://}"
DOMAIN="${DOMAIN#https://}"
DOMAIN="${DOMAIN%%/*}"
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "Похоже, домен указан неверно: $DOMAIN"
[[ -f "$APP_DIR/server.mjs" ]] || die "Репозиторий не найден в $APP_DIR. Сначала выполните: git clone https://github.com/starf6ll/schemeAI.git $APP_DIR"

upsert_env() {
  local key="$1" value="$2" file="$3" tmp
  tmp="$(mktemp)"
  awk -v k="$key" -v v="$value" '
    BEGIN { found = 0; FS = OFS = "=" }
    $1 == k { if (!found) { print k "=" v; found = 1 }; next }
    { print }
    END { if (!found) print k "=" v }
  ' "$file" > "$tmp"
  cat "$tmp" > "$file"
  rm -f "$tmp"
}

env_value() {
  grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -n1 | cut -d= -f2- || true
}

existing_redis_password() {
  [[ -f "$ENV_FILE" ]] || return 0
  local line
  line="$(grep -E '^REDIS_URL=' "$ENV_FILE" | tail -n1 || true)"
  if [[ "$line" =~ redis://[^:@/]*:([^@/]+)@ ]]; then printf '%s' "${BASH_REMATCH[1]}"; fi
}

log "Установка системных пакетов"
apt-get update -y
apt-get install -y ca-certificates curl gnupg git ufw redis-server openssl

if ! command -v caddy >/dev/null 2>&1; then
  if ! apt-get install -y caddy; then
    log "Caddy из репозитория дистрибутива недоступен, подключаю официальный репозиторий Caddy"
    apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
      | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
      > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -y
    apt-get install -y caddy
  fi
fi

log "Проверка Node.js 22"
NODE_MAJOR=""
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
fi
if [[ "$NODE_MAJOR" != "22" ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node --version
npm --version

log "Подготовка локального Redis"
if [[ -z "$REDIS_PASSWORD" ]]; then
  REDIS_PASSWORD="$(existing_redis_password || true)"
fi
if [[ -z "$REDIS_PASSWORD" ]]; then
  REDIS_PASSWORD="$(openssl rand -hex 24)"
fi

REDIS_CONF="/etc/redis/redis.conf"
[[ -f "$REDIS_CONF" ]] || die "Не найден $REDIS_CONF. Установите пакет redis-server."
if ! grep -q "freezerai managed begin" "$REDIS_CONF"; then
  # Drop any provider-specific bind/requirepass so only the loopback listener stays.
  sed -i -E 's/^[[:space:]]*(bind|requirepass)[[:space:]]/# freezerai: &/' "$REDIS_CONF"
  cat >> "$REDIS_CONF" <<EOF

# --- freezerai managed begin ---
bind 127.0.0.1
protected-mode yes
port 6379
requirepass $REDIS_PASSWORD
appendonly yes
appendfsync everysec
maxmemory-policy noeviction
# --- freezerai managed end ---
EOF
else
  sed -i -E "s/^requirepass .*/requirepass $REDIS_PASSWORD/" "$REDIS_CONF"
fi
systemctl enable redis-server >/dev/null
systemctl restart redis-server
sleep 1
if [[ "$(redis-cli -a "$REDIS_PASSWORD" --no-auth-warning ping 2>/dev/null || true)" != "PONG" ]]; then
  journalctl -u redis-server -n 30 --no-pager || true
  die "Redis не запустился с новым паролем."
fi

log "Создание пользователя $APP_USER"
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  useradd --system --user-group --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi
if ! getent group "$APP_GROUP" >/dev/null 2>&1; then
  groupadd --system "$APP_GROUP"
fi

log "Настройка $ENV_FILE"
if [[ ! -f "$ENV_FILE" ]]; then
  cp "$APP_DIR/.env.example" "$ENV_FILE"
  chmod 640 "$ENV_FILE"
fi
upsert_env SITE_BASE_URL "https://$DOMAIN" "$ENV_FILE"
upsert_env PUBLIC_APP_URL "https://$DOMAIN" "$ENV_FILE"
upsert_env PORT "3000" "$ENV_FILE"
upsert_env HOST "127.0.0.1" "$ENV_FILE"
upsert_env REDIS_URL "redis://:$REDIS_PASSWORD@127.0.0.1:6379/0" "$ENV_FILE"

# Optional secrets can be passed on the first run; existing values are kept.
for name in ETAGE_API_KEY ETAGE_API_KEYS TELEGRAM_BOT_TOKEN ADMIN_CREDIT_SECRET TELEGRAM_WEBHOOK_SECRET; do
  if [[ -n "${!name:-}" ]]; then
    upsert_env "$name" "${!name}" "$ENV_FILE"
  fi
done

if [[ -z "$(env_value ADMIN_CREDIT_SECRET)" ]]; then
  upsert_env ADMIN_CREDIT_SECRET "$(openssl rand -hex 32)" "$ENV_FILE"
  warn "ADMIN_CREDIT_SECRET сгенерирован. Он должен совпадать с adminSecret в storage/plugins/freezerai_review_bonus.json и freezerai_review_guard.json на ПК, либо укажите тот же секрет при повторном запуске."
fi
if [[ -z "$(env_value TELEGRAM_WEBHOOK_SECRET)" ]]; then
  upsert_env TELEGRAM_WEBHOOK_SECRET "$(openssl rand -hex 32)" "$ENV_FILE"
fi
chown -R "$APP_USER:$APP_GROUP" "$APP_DIR"
chmod 640 "$ENV_FILE"

log "Установка зависимостей и сборка сайта"
cd "$APP_DIR"
npm ci --omit=dev
npm run build
chown -R "$APP_USER:$APP_GROUP" "$APP_DIR"

log "Настройка Caddy для https://$DOMAIN"
install -d /var/log/caddy
if id -u caddy >/dev/null 2>&1; then
  chown caddy:caddy /var/log/caddy
else
  chown www-data:www-data /var/log/caddy
fi
sed "s/freezerai\.example\.com/$DOMAIN/g" "$APP_DIR/Caddyfile" > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl enable caddy >/dev/null
systemctl reload caddy 2>/dev/null || systemctl restart caddy

log "Установка systemd-сервиса"
install -m 644 "$APP_DIR/deploy/freezerai.service" /etc/systemd/system/freezerai.service
systemctl daemon-reload
systemctl enable freezerai >/dev/null
systemctl restart freezerai

log "Настройка файрвола (SSH, 80, 443)"
ufw allow OpenSSH >/dev/null 2>&1 || ufw allow 22/tcp >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null

log "Ожидание локального /health"
READY=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 2 http://127.0.0.1:3000/health >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done
if [[ "$READY" != "1" ]]; then
  systemctl --no-pager --lines=40 status freezerai || true
  journalctl -u freezerai -n 60 --no-pager || true
  die "Node-сервер не ответил на http://127.0.0.1:3000/health."
fi

bash "$APP_DIR/deploy/healthcheck.sh" "$DOMAIN" || warn "Публичная проверка пока не прошла: проверьте DNS A-запись домена на IP сервера и откройте порты 80/443."

cat <<EOF

Готово. Домен: https://$DOMAIN
Каталог: $APP_DIR

Что сделать дальше:
1. Заполните в $ENV_FILE ключи ETAGE_API_KEY, ETAGE_API_KEYS и TELEGRAM_BOT_TOKEN
   (и при необходимости остальные переменные), затем:
     sudo systemctl restart freezerai
2. Если база ещё в Upstash, перенесите её в локальный Redis:
     cd $APP_DIR
     SOURCE_KV_REST_API_URL='https://...upstash.io' SOURCE_KV_REST_API_TOKEN='...' node scripts/migrate-redis.mjs --dry-run
     SOURCE_KV_REST_API_URL='https://...upstash.io' SOURCE_KV_REST_API_TOKEN='...' node scripts/migrate-redis.mjs
3. Зарегистрируйте Telegram webhook на новый домен:
     cd $APP_DIR && node scripts/set-webhook.mjs
4. Проверка:
     sudo bash deploy/healthcheck.sh $DOMAIN
5. Обновления в дальнейшем:
     cd $APP_DIR && sudo bash deploy.sh
EOF
