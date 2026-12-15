#!/usr/bin/env node
// Registers the Telegram admin webhook after the public domain changes.
// Usage: node scripts/set-webhook.mjs [--info]
// Reads TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and PUBLIC_APP_URL from .env
// (or the current environment). The bot token is never printed.

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const envFile = resolve('.env');
if (existsSync(envFile)) {
  try { process.loadEnvFile(envFile); } catch { /* keep the current environment */ }
}

const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
const secret = String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
const appUrl = String(process.env.PUBLIC_APP_URL || process.env.SITE_BASE_URL || '').trim().replace(/\/+$/, '');
const infoOnly = process.argv.includes('--info');

if (!token) {
  console.error('TELEGRAM_BOT_TOKEN is empty. Fill it in .env first.');
  process.exit(2);
}

function clean(text) {
  return String(text || '').split(token).join('<token>');
}

async function call(method, body) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let payload;
  try { payload = JSON.parse(text); } catch { payload = { ok: false, description: text.slice(0, 300) }; }
  return { status: response.status, payload };
}

async function main() {
  if (infoOnly) {
    const result = await call('getWebhookInfo', {});
    console.log(clean(JSON.stringify(result.payload, null, 2)));
    if (!result.payload?.ok) process.exitCode = 1;
    return;
  }
  if (!appUrl || !/^https:\/\//i.test(appUrl)) {
    console.error('PUBLIC_APP_URL must be a public https:// origin, for example https://api.example.com.');
    process.exit(2);
  }
  if (!secret) {
    console.error('TELEGRAM_WEBHOOK_SECRET is empty. Fill it in .env first; Telegram will reject unsigned updates otherwise.');
    process.exit(2);
  }
  const webhookUrl = `${appUrl}/api/telegram/webhook`;
  const result = await call('setWebhook', {
    url: webhookUrl,
    secret_token: secret,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false,
  });
  console.log(`Webhook URL: ${webhookUrl}`);
  console.log(clean(JSON.stringify(result.payload, null, 2)));
  if (!result.payload?.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`set-webhook failed: ${clean(error.message || error)}`);
  process.exit(1);
});
