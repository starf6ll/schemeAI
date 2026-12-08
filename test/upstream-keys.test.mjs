import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  keyFailureCooldown,
  liveUpstreamKeys,
  parseUpstreamKeys,
  resetUpstreamKeys,
  unparkUpstreamKey,
  upstreamKeyPlan,
  upstreamKeys,
  parkUpstreamKey,
} from '../lib/upstream-keys.js';

const MINUTE = 60_000;

function withKeys(value, t, extra = undefined) {
  const previous = process.env.ETAGE_API_KEY;
  const previousExtra = process.env.ETAGE_API_KEYS;
  process.env.ETAGE_API_KEY = value;
  if (extra === undefined) delete process.env.ETAGE_API_KEYS;
  else process.env.ETAGE_API_KEYS = extra;
  resetUpstreamKeys();
  t.after(() => {
    if (previous === undefined) delete process.env.ETAGE_API_KEY;
    else process.env.ETAGE_API_KEY = previous;
    if (previousExtra === undefined) delete process.env.ETAGE_API_KEYS;
    else process.env.ETAGE_API_KEYS = previousExtra;
    resetUpstreamKeys();
  });
}

test('a key list accepts commas, semicolons, spaces and newlines', () => {
  assert.deepEqual(parseUpstreamKeys(' sk-a, sk-b;sk-c\nsk-d\tsk-e  '), ['sk-a', 'sk-b', 'sk-c', 'sk-d', 'sk-e']);
  assert.deepEqual(parseUpstreamKeys('sk-a,sk-a,sk-a'), ['sk-a']);
  assert.deepEqual(parseUpstreamKeys(''), []);
  assert.deepEqual(parseUpstreamKeys(undefined), []);
});

test('ETAGE_API_KEYS is appended to ETAGE_API_KEY without duplicates', (t) => {
  withKeys('sk-owner,sk-friend', t, 'sk-friend\nsk-other');
  assert.deepEqual(upstreamKeys(), ['sk-owner', 'sk-friend', 'sk-other']);
});

test('requests rotate through the keys in order', (t) => {
  withKeys('sk-1,sk-2,sk-3', t);
  assert.deepEqual(upstreamKeyPlan(), ['sk-1', 'sk-2', 'sk-3']);
  assert.deepEqual(upstreamKeyPlan(), ['sk-2', 'sk-3', 'sk-1']);
  assert.deepEqual(upstreamKeyPlan(), ['sk-3', 'sk-1', 'sk-2']);
  assert.deepEqual(upstreamKeyPlan(), ['sk-1', 'sk-2', 'sk-3']);
});

test('a parked key is skipped while another key is still usable', (t) => {
  withKeys('sk-dead,sk-live', t);
  parkUpstreamKey('sk-dead', 10 * MINUTE);
  assert.deepEqual(liveUpstreamKeys(), ['sk-live']);
  assert.deepEqual(upstreamKeyPlan(), ['sk-live']);
  unparkUpstreamKey('sk-dead');
  assert.deepEqual(liveUpstreamKeys(), ['sk-dead', 'sk-live']);
});

test('parking every key never locks the gateway out', (t) => {
  withKeys('sk-1,sk-2', t);
  parkUpstreamKey('sk-1', 10 * MINUTE);
  parkUpstreamKey('sk-2', 10 * MINUTE);
  assert.deepEqual(liveUpstreamKeys(), ['sk-1', 'sk-2']);
});

test('key-specific failures get a cooldown, others do not', () => {
  assert.equal(keyFailureCooldown(402, ''), 30 * MINUTE);
  assert.equal(keyFailureCooldown(400, 'insufficient balance'), 30 * MINUTE);
  assert.equal(keyFailureCooldown(200, 'quota exhausted'), 30 * MINUTE);
  assert.equal(keyFailureCooldown(401, ''), 60 * MINUTE);
  assert.equal(keyFailureCooldown(403, ''), 10 * MINUTE);
  assert.equal(keyFailureCooldown(429, ''), 2 * MINUTE);
  assert.equal(keyFailureCooldown(503, ''), MINUTE);
  assert.equal(keyFailureCooldown(400, 'invalid model or parameter'), 0);
  assert.equal(keyFailureCooldown(404, 'model not found'), 0);
  assert.equal(keyFailureCooldown(422, 'messages must be an array'), 0);
});
