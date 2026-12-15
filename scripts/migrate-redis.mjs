#!/usr/bin/env node
// Copies every key from an Upstash Redis REST database into a local/VPS Redis
// reached over REDIS_URL. The source credentials are never printed.
//
// Usage (run on the VPS from /opt/freezerai):
//   SOURCE_KV_REST_API_URL=https://...upstash.io \
//   SOURCE_KV_REST_API_TOKEN=... \
//   node scripts/migrate-redis.mjs --dry-run
//   SOURCE_KV_REST_API_URL=... SOURCE_KV_REST_API_TOKEN=... node scripts/migrate-redis.mjs
//
// Optional flags: --dry-run, --match <glob>, --chunk <keys per batch>.

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLocalRedisClient } from '../lib/redis.js';

const envFile = resolve('.env');
if (existsSync(envFile)) {
  try { process.loadEnvFile(envFile); } catch { /* keep the current environment */ }
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log('Usage: SOURCE_KV_REST_API_URL=... SOURCE_KV_REST_API_TOKEN=... [REDIS_URL=...] node scripts/migrate-redis.mjs [--dry-run] [--match pattern] [--chunk 50]');
  process.exit(0);
}
const dryRun = args.includes('--dry-run');
const matchIndex = args.indexOf('--match');
const matchPattern = matchIndex >= 0 ? String(args[matchIndex + 1] || '').trim() : '';
const chunkIndex = args.indexOf('--chunk');
const chunkSize = Math.min(200, Math.max(1, Number(chunkIndex >= 0 ? args[chunkIndex + 1] : 50) || 50));

const sourceUrl = String(process.env.SOURCE_KV_REST_API_URL || process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const sourceToken = String(process.env.SOURCE_KV_REST_API_TOKEN || process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '');
const targetUrl = String(process.env.TARGET_REDIS_URL || process.env.REDIS_URL || '').trim();

if (!sourceUrl || !sourceToken) {
  console.error('Source Upstash REST credentials are missing. Set SOURCE_KV_REST_API_URL and SOURCE_KV_REST_API_TOKEN.');
  process.exit(2);
}
if (!targetUrl) {
  console.error('Target Redis is missing. Set TARGET_REDIS_URL or REDIS_URL.');
  process.exit(2);
}
if (sourceUrl.startsWith(targetUrl)) {
  console.error('Source and target point to the same URL, refusing to copy onto itself.');
  process.exit(2);
}

function maskedTarget(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.hostname}:${parsed.port || 6379}${parsed.pathname || ''}`;
  } catch {
    return 'configured target';
  }
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return 'upstash'; }
}

async function sourceCall(path, body) {
  const response = await fetch(`${sourceUrl}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${sourceToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  let payload;
  try { payload = JSON.parse(text); } catch { payload = null; }
  if (!response.ok) {
    const detail = payload?.error || payload?.message || text.slice(0, 200);
    throw new Error(`Upstash HTTP ${response.status}: ${detail}`);
  }
  return payload;
}

async function sourceCommand(command) {
  const payload = await sourceCall('', command);
  if (payload && typeof payload === 'object' && payload.error) throw new Error(`Upstash: ${payload.error}`);
  return payload?.result;
}

async function sourcePipeline(commands) {
  if (!commands.length) return [];
  // Upstash REST accepts a batch of commands at /pipeline and answers in order.
  const payload = await sourceCall('/pipeline', commands);
  if (!Array.isArray(payload)) throw new Error('Upstash pipeline returned an unexpected response.');
  return payload.map((entry, index) => {
    if (entry && typeof entry === 'object' && entry.error) {
      throw new Error(`Upstash pipeline command #${index} failed: ${entry.error}`);
    }
    return entry && typeof entry === 'object' && 'result' in entry ? entry.result : entry;
  });
}

function asText(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function hashEntries(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return []; }
  }
  if (Array.isArray(value)) {
    const entries = [];
    for (let index = 0; index + 1 < value.length; index += 2) {
      entries.push([asText(value[index]), asText(value[index + 1])]);
    }
    return entries;
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([field, item]) => [field, asText(item)]);
  }
  return [];
}

function zsetPairs(raw) {
  if (!Array.isArray(raw)) return [];
  const pairs = [];
  for (let index = 0; index + 1 < raw.length; index += 2) {
    pairs.push([asText(raw[index + 1]), asText(raw[index])]);
  }
  return pairs;
}

function targetTTL(pttl) {
  return Number.isFinite(pttl) && pttl > 0 ? String(Math.max(1, Math.floor(pttl))) : '';
}

async function scanKeys(pattern) {
  const keys = [];
  let cursor = '0';
  do {
    const command = ['SCAN', cursor, 'COUNT', '1000'];
    if (pattern) command.push('MATCH', pattern);
    const reply = await sourceCommand(command);
    if (!Array.isArray(reply)) throw new Error('Upstash SCAN returned an unexpected response.');
    cursor = String(reply[0] ?? '0');
    for (const key of Array.isArray(reply[1]) ? reply[1] : []) keys.push(String(key));
  } while (cursor !== '0');
  return [...new Set(keys)];
}

async function main() {
  const target = createLocalRedisClient(targetUrl);
  try {
    await target.connect();
    const pong = await target.ping();
    if (pong !== 'PONG') throw new Error(`Target Redis did not answer PING (${pong}).`);

    console.log(`Source: ${hostOf(sourceUrl)} (Upstash REST)`);
    console.log(`Target: ${maskedTarget(targetUrl)}`);
    if (dryRun) console.log('Mode: dry run, nothing will be written');
    if (matchPattern) console.log(`Match: ${matchPattern}`);

    const keys = await scanKeys(matchPattern);
    console.log(`Found ${keys.length} keys in source.`);

    const counts = {};
    let copied = 0;
    let failed = 0;
    let skipped = 0;

    for (let offset = 0; offset < keys.length; offset += chunkSize) {
      const batch = keys.slice(offset, offset + chunkSize);
      const metaCommands = batch.flatMap((key) => [['TYPE', key], ['PTTL', key]]);
      const meta = await sourcePipeline(metaCommands);
      const items = batch.map((key, index) => ({
        key,
        type: String(meta[index * 2] || '').toLowerCase(),
        pttl: Number(meta[index * 2 + 1]),
      }));
      const live = items.filter((item) => item.type && item.type !== 'none' && item.pttl !== -2);
      skipped += items.length - live.length;
      if (!live.length) continue;

      for (const item of live) counts[item.type] = (counts[item.type] || 0) + 1;
      if (dryRun) {
        copied += live.length;
        continue;
      }

      const supported = live.filter((item) => ['string', 'list', 'set', 'hash', 'zset'].includes(item.type));
      for (const item of live) {
        if (!supported.includes(item)) {
          console.warn(`  skip ${item.key}: unsupported type ${item.type}`);
          skipped += 1;
        }
      }

      const valueCommands = supported.map((item) => {
        if (item.type === 'string') return ['GET', item.key];
        if (item.type === 'list') return ['LRANGE', item.key, '0', '-1'];
        if (item.type === 'set') return ['SMEMBERS', item.key];
        if (item.type === 'hash') return ['HGETALL', item.key];
        return ['ZRANGE', item.key, '0', '-1', 'WITHSCORES'];
      });
      const values = await sourcePipeline(valueCommands);

      const writes = [];
      const writtenKeys = [];
      supported.forEach((item, index) => {
        const value = values[index];
        const ttl = targetTTL(item.pttl);
        writes.push(['DEL', item.key]);
        if (item.type === 'string') {
          if (value === null || value === undefined) return;
          const args = ['SET', item.key, asText(value)];
          if (ttl) args.push('PX', ttl);
          writes.push(args);
        } else if (item.type === 'list') {
          const entries = (Array.isArray(value) ? value : []).map(asText);
          if (!entries.length) return;
          for (let start = 0; start < entries.length; start += 500) {
            writes.push(['RPUSH', item.key, ...entries.slice(start, start + 500)]);
          }
          if (ttl) writes.push(['PEXPIRE', item.key, ttl]);
        } else if (item.type === 'set') {
          const members = (Array.isArray(value) ? value : []).map(asText);
          if (!members.length) return;
          for (let start = 0; start < members.length; start += 500) {
            writes.push(['SADD', item.key, ...members.slice(start, start + 500)]);
          }
          if (ttl) writes.push(['PEXPIRE', item.key, ttl]);
        } else if (item.type === 'hash') {
          const entries = hashEntries(value);
          if (!entries.length) return;
          for (let start = 0; start < entries.length; start += 250) {
            writes.push(['HSET', item.key, ...entries.slice(start, start + 250).flat()]);
          }
          if (ttl) writes.push(['PEXPIRE', item.key, ttl]);
        } else if (item.type === 'zset') {
          const pairs = zsetPairs(value);
          if (!pairs.length) return;
          for (let start = 0; start < pairs.length; start += 250) {
            writes.push(['ZADD', item.key, ...pairs.slice(start, start + 250).flat()]);
          }
          if (ttl) writes.push(['PEXPIRE', item.key, ttl]);
        }
        writtenKeys.push(item.key);
      });

      // Chunk writes so a single pipeline never gets unreasonably large.
      for (let start = 0; start < writes.length; start += 400) {
        try {
          await target.requestMany(writes.slice(start, start + 400).map((command) => ({ args: command })));
        } catch (error) {
          failed += 1;
          console.error(`  write batch failed near key ${writtenKeys[0] || batch[0]}: ${error.message}`);
        }
      }
      copied += writtenKeys.length;
      const processed = Math.min(offset + batch.length, keys.length);
      if (processed === keys.length || processed % 2000 < chunkSize) {
        console.log(`  ${processed}/${keys.length} keys (${copied} copied, ${failed} failed, ${skipped} skipped)`);
      }
    }

    console.log(`Types: ${JSON.stringify(counts)}`);
    if (dryRun) {
      console.log(`Dry run complete: ${copied} keys would be copied, ${skipped} skipped.`);
    } else {
      const size = await target.command(['DBSIZE']);
      console.log(`Copied: ${copied}, skipped: ${skipped}, failed batches: ${failed}`);
      console.log(`Target DBSIZE: ${size}`);
      if (failed > 0) process.exitCode = 1;
    }
  } finally {
    target.close();
  }
}

main().catch((error) => {
  console.error(`Migration failed: ${error.message}`);
  process.exit(1);
});
