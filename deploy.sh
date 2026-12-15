#!/usr/bin/env bash
# Update FreezerAI on a VPS (git pull, npm ci, build, restart).
# Run as the deploy user (usually freezerai) or as root: ./deploy.sh
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/freezerai}"
SERVICE="${SERVICE:-freezerai}"
APP_USER="${APP_USER:-freezerai}"
BRANCH="${BRANCH:-main}"

if [[ $EUID -eq 0 ]]; then
  SUDO=""
else
  SUDO="sudo"
fi

cd "$APP_DIR"

# Root pulling a repository owned by freezerai needs an explicit safe.directory.
if [[ $EUID -eq 0 ]]; then
  git config --global --add safe.directory "$APP_DIR" >/dev/null 2>&1 || true
fi

echo "→ Pulling $BRANCH"
git fetch --prune origin
git checkout "$BRANCH"
git pull --ff-only origin "$BRANCH"

echo "→ Installing dependencies"
npm ci --omit=dev

echo "→ Building the static site"
# SITE_BASE_URL is read from .env; it must match the public domain.
npm run build

if [[ $EUID -eq 0 ]] || [[ "$(id -un)" != "$APP_USER" ]]; then
  if id -u "$APP_USER" >/dev/null 2>&1; then
    echo "→ Fixing ownership ($APP_USER)"
    $SUDO chown -R "$APP_USER:$APP_USER" "$APP_DIR"
  fi
fi

echo "→ Restarting $SERVICE"
$SUDO systemctl restart "$SERVICE"
$SUDO systemctl --no-pager --lines=15 status "$SERVICE" || true

echo "→ Local health check"
READY=0
for _ in $(seq 1 20); do
  if curl -fsS --max-time 2 http://127.0.0.1:3000/health >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done
if [[ "$READY" != "1" ]]; then
  echo "Service did not answer /health after restart." >&2
  $SUDO journalctl -u "$SERVICE" -n 40 --no-pager || true
  exit 1
fi

echo "✅ Deployed $(git rev-parse --short HEAD)"
