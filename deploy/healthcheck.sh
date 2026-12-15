#!/usr/bin/env bash
# Checks the local Node service and the public HTTPS domain after setup/deploy.
# Usage: bash deploy/healthcheck.sh [domain]
set -uo pipefail

DOMAIN="${1:-${DOMAIN:-}}"
DOMAIN="${DOMAIN#http://}"
DOMAIN="${DOMAIN#https://}"
DOMAIN="${DOMAIN%%/*}"
APP_DIR="${APP_DIR:-/opt/freezerai}"
LOCAL_URL="${LOCAL_URL:-http://127.0.0.1:3000}"
FAILED=0

ok()   { printf '  \033[1;32mok\033[0m   %s\n' "$*"; }
warn() { printf '  \033[1;33mwarn\033[0m %s\n' "$*"; }
fail() { printf '  \033[1;31mfail\033[0m %s\n' "$*"; FAILED=1; }

status_of() {
  curl -sS -o /dev/null -w '%{http_code}' --max-time 10 "$@" 2>/dev/null || echo 000
}

check_ok() {
  local label="$1" url="$2" expected="$3"
  local status
  status="$(status_of "$url")"
  if [[ "$status" == "$expected" ]]; then
    ok "$label ($status)"
  else
    fail "$label: expected $expected, got $status ($url)"
  fi
}

echo "== Local service =="
if status="$(status_of "$LOCAL_URL/health")" && [[ "$status" == "200" ]]; then
  ok "$LOCAL_URL/health (200)"
else
  fail "$LOCAL_URL/health: expected 200, got ${status:-000}"
fi

if command -v systemctl >/dev/null 2>&1; then
  if systemctl is-active --quiet redis-server 2>/dev/null; then ok "redis-server active"; else fail "redis-server is not active"; fi
  if systemctl is-active --quiet freezerai 2>/dev/null; then ok "freezerai service active"; else fail "freezerai service is not active"; fi
fi

if [[ -n "$DOMAIN" ]]; then
  echo "== Public domain: https://$DOMAIN =="
  check_ok "GET /health" "https://$DOMAIN/health" 200
  check_ok "GET /" "https://$DOMAIN/" 200
  check_ok "GET /models" "https://$DOMAIN/models" 200
  check_ok "GET /docs" "https://$DOMAIN/docs" 200
  check_ok "GET /dashboard" "https://$DOMAIN/dashboard" 200
  check_ok "GET /privacy" "https://$DOMAIN/privacy" 200
  # Without a buyer key the API must answer 401/403, not 402/5xx/HTML.
  api_status="$(status_of "https://$DOMAIN/v1/models")"
  if [[ "$api_status" == "401" || "$api_status" == "403" ]]; then
    ok "GET /v1/models without key ($api_status)"
  else
    fail "GET /v1/models without key: expected 401, got $api_status"
  fi

  # Telegram webhook should point at this domain when the bot token is configured.
  if [[ -f "$APP_DIR/.env" ]]; then
    webhook_result="$(node --input-type=module - "$APP_DIR" "$DOMAIN" <<'NODE'
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
const [appDir, domain] = process.argv.slice(2);
const envFile = resolve(appDir, '.env');
if (existsSync(envFile)) { try { process.loadEnvFile(envFile); } catch {} }
const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
if (!token) { console.log('skip'); process.exit(0); }
try {
  const response = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`, { signal: AbortSignal.timeout(15000) });
  const payload = await response.json();
  const url = payload?.result?.url || '';
  console.log(url === `https://${domain}/api/telegram/webhook` ? 'match' : `other ${url || 'empty'}`);
} catch (error) {
  console.log(`error ${String(error.message || error).split(token).join('<token>')}`);
}
NODE
)"
    case "$webhook_result" in
      skip) warn "TELEGRAM_BOT_TOKEN is empty, webhook check skipped" ;;
      match) ok "Telegram webhook points to https://$DOMAIN" ;;
      *) fail "Telegram webhook is not configured for this domain ($webhook_result); run: cd $APP_DIR && node scripts/set-webhook.mjs" ;;
    esac
  fi
else
  warn "Domain argument is empty, public checks skipped"
fi

if [[ "$FAILED" == "0" ]]; then
  echo "All checks passed."
else
  echo "Some checks failed." >&2
  exit 1
fi
