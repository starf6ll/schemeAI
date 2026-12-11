import fallbackCatalog from '../model-catalog.json' with { type: 'json' };
import builtInMultipliers from '../model-multipliers.example.json' with { type: 'json' };
import { PUBLIC_UNCENSORED, UPSTREAM_UNCENSORED } from './model-routes.js';
import { redisGet, redisSet } from './redis.js';
import { keyFailureCooldown, parkUpstreamKey, unparkUpstreamKey, upstreamKeyPlan } from './upstream-keys.js';

function parseJsonEnv(name, fallback) {
  try {
    return process.env[name] ? JSON.parse(process.env[name]) : fallback;
  } catch {
    return fallback;
  }
}

// MODEL_MULTIPLIERS_JSON wins, then the model's own catalog value, then the
// shipped multiplier map. Shipping the map as a default means a deploy that
// forgets the env var still bills every model at its intended rate.
export function multiplierFor(modelId, declared) {
  const configured = parseJsonEnv('MODEL_MULTIPLIERS_JSON', {});
  const value = Number(configured?.[modelId]);
  if (Number.isFinite(value) && value > 0) return value;
  // Catalog entries may carry their own multiplier; env always wins over it.
  const local = Number(declared);
  if (Number.isFinite(local) && local > 0) return local;
  const shipped = Number(builtInMultipliers?.[modelId]);
  if (Number.isFinite(shipped) && shipped > 0) return shipped;
  if (modelId === 'claude-fable-5-2') return 10;
  if (/opus/i.test(modelId)) return 8;
  if (/sonnet/i.test(modelId)) return 3;
  if (/codex|o[1345]/i.test(modelId)) return 5;
  return 1;
}

const labels = new Map(fallbackCatalog.map(({ id, name }) => [id, name || id]));
const catalogOrder = new Map(fallbackCatalog.map(({ id }, index) => [id, index]));

// Provider priority on the public catalog and in every client snippet.
const groupOrder = [
  [/^gpt[-.]/, 0],
  [/^claude[-.]/, 1],
  [/^glm[-.]/, 2],
  [/^deepseek[-.]/, 3],
  [/^gemini[-.]/, 4],
  [/^kimi[-.]/, 5],
  [/^grok[-.]/, 6],
  [/^qwen/, 7],
  [/^minimax[-.]/, 8],
];

export function groupRank(modelId) {
  const value = String(modelId || '').toLowerCase();
  const match = groupOrder.find(([pattern]) => pattern.test(value));
  return match ? match[1] : 8;
}

function sortModels(models) {
  return [...models].sort((a, b) => {
    const byGroup = groupRank(a.id) - groupRank(b.id);
    if (byGroup) return byGroup;
    const aIndex = catalogOrder.get(a.id);
    const bIndex = catalogOrder.get(b.id);
    if (aIndex !== undefined && bIndex !== undefined) return aIndex - bIndex;
    if (aIndex !== undefined) return -1;
    if (bIndex !== undefined) return 1;
    return displayName(a).localeCompare(displayName(b), 'en');
  });
}

// Upstream sometimes echoes the raw ID as the display name. Prefer a human name
// from the snapshot so the catalog never shows the same text twice.
function displayName(model) {
  const name = typeof model.name === 'string' ? model.name.trim() : '';
  if (name && name.toLowerCase() !== String(model.id).toLowerCase()) return name;
  return labels.get(model.id) || name || model.id;
}

export { PUBLIC_UNCENSORED };

export function isListedModel(model) {
  if (typeof model?.id !== 'string' || !model.id.trim()) return false;
  if (PUBLIC_UNCENSORED.has(model.id)) return true;
  return [model.id, model.name].every((label) => {
    if (typeof label !== 'string') return true;
    const compact = label.toLowerCase().replace(/[^a-z0-9]/g, '');
    return !/typesafe|gptimage|abliterat|abiterat|uncensor|jailbreak/.test(compact)
      && !/(?:^|[^a-z0-9])jb(?:[^a-z0-9]|$)/i.test(label);
  });
}

// The upstream serves the abliterated variants of our uncensored products. Map
// them back to the public IDs before the filter, so the catalog lists the product
// that is actually sold, and never the variant name.
function canonicalModel(model) {
  const publicId = UPSTREAM_UNCENSORED[model.id];
  if (!publicId) return model;
  return { ...model, id: publicId, name: labels.get(publicId) || model.name };
}

function listedModels(models) {
  const seen = new Set();
  return models.map(canonicalModel).filter((model) => {
    if (!isListedModel(model)) return false;
    if (seen.has(model.id)) return false;
    seen.add(model.id);
    return true;
  });
}

function decorate(models, source = 'upstream', { keepMultiplier = false } = {}) {
  return sortModels(listedModels(models).map((model) => ({
    id: model.id,
    object: 'model',
    created: Number(model.created) || Math.floor(Date.now() / 1000),
    owned_by: model.owned_by || 'freezerai',
    name: displayName(model),
    description: model.description || '',
    // A cached entry keeps the multiplier it was written with, so a price change
    // never lands in the middle of a cache window. Upstream's own multiplier field
    // is not trusted; only catalog entries may declare one.
    multiplier: keepMultiplier && Number(model.multiplier) > 0
      ? Number(model.multiplier)
      : multiplierFor(model.id, source === 'upstream' ? undefined : model.multiplier),
    source,
  })));
}

export function snapshotModels() {
  return decorate(fallbackCatalog, 'fallback');
}

async function fallbackModels() {
  const configured = parseJsonEnv('MODEL_CATALOG_JSON', null);
  if (Array.isArray(configured) && configured.length) return decorate(configured, 'configured');
  return snapshotModels();
}

// The catalog is a single GET, but it must survive an exhausted owner key too.
// Keys are tried in rotation under a small total budget, so a page load never
// waits on every dead key in a long list.
async function fetchUpstreamModels(url) {
  const plan = upstreamKeyPlan();
  if (!plan.length) return null;
  const deadline = Date.now() + 6000;
  for (const key of plan) {
    const remaining = deadline - Date.now();
    if (remaining <= 250) break;
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(Math.min(remaining, 4000)),
        redirect: 'error',
      });
      if (response.ok) {
        unparkUpstreamKey(key);
        return response;
      }
      let message = '';
      try { message = String((await response.clone().json())?.error?.message || ''); } catch { /* not JSON */ }
      parkUpstreamKey(key, keyFailureCooldown(response.status, message));
    } catch {
      // A network failure or timeout: try the next key inside the same budget.
    }
  }
  return null;
}

export async function getModels({ refresh = false } = {}) {
  let redis;
  try {
    redis = await redisGet('catalog:models');
    if (!refresh && Array.isArray(redis)) {
      // A cached upstream list is served through the same decoration, so a cache
      // written by an older deploy is canonicalised too and never advertises a
      // model the upstream does not currently return.
      return decorate(redis, 'upstream', { keepMultiplier: true });
    }
  } catch {
    // The fallback still lets the site boot during first time setup.
  }

  const baseUrl = (process.env.UPSTREAM_BASE_URL || 'https://api.etage.one/v1').replace(/\/$/, '');
  if (process.env.ETAGE_API_KEY || process.env.ETAGE_API_KEYS) {
    const response = await fetchUpstreamModels(`${baseUrl}/models`);
    if (response) {
      try {
        const payload = await response.json();
        if (Array.isArray(payload.data)) {
          const models = decorate(payload.data, 'upstream');
          try { await redisSet('catalog:models', models, { ex: 300 }); } catch { /* optional cache */ }
          return models;
        }
      } catch {
        // An unavailable upstream must not break account and admin endpoints.
      }
    }
  }
  // The upstream list is unavailable (outage, missing key): fall back to the shipped
  // snapshot so the site still renders, instead of inventing models.
  return fallbackModels();
}

export async function findModel(modelId) {
  const models = await getModels();
  return models.find((model) => model.id === modelId) || {
    id: modelId,
    multiplier: multiplierFor(modelId),
    name: modelId,
  };
}
