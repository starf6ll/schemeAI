#!/usr/bin/env bash
# Deploy FreezerAI on a VPS. Run as the deploy user: ./deploy.sh
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/freezerai}"
SERVICE="${SERVICE:-freezerai}"
BRANCH="${BRANCH:-main}"

cd "$APP_DIR"

echo "→ Pulling $BRANCH"
git fetch --prune origin
git checkout "$BRANCH"
git pull --ff-only origin "$BRANCH"

echo "→ Installing dependencies"
npm ci --omit=dev

echo "→ Building the static site"
# SITE_BASE_URL is read from .env / the environment; it must match the public domain.
npm run build

echo "→ Restarting $SERVICE"
sudo systemctl restart "$SERVICE"
sudo systemctl --no-pager --lines=15 status "$SERVICE" || true

echo "✅ Deployed $(git rev-parse --short HEAD)"
