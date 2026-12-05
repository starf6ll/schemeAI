import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redisGet, redisSet } from './redis.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const fallbackCatalog = JSON.parse(fs.readFileSync(path.join(root, '..', 'model-catalog.json'), 'utf8'));

function parseJsonEnv(name, fallback) {
  try {
    return process.env[name] ? JSON.parse(process.env[name]) : fallback;
  } catch {
    return fallback;
  }
}

export function multiplierFor(modelId) {
  const configured = parseJsonEnv('MODEL_MULTIPLIERS_JSON', {});
  if (Number.isFinite(Number(configured[modelId]))) return Number(configured[modelId]);
  if (/opus/i.test(modelId)) return 8;
  if (/sonnet/i.test(modelId)) return 3;
  if (/codex|o[1345]/i.test(modelId)) return 5;
  return 1;
}

function decorate(models, source = 'upstream') {
  return models
    .filter((model) => model && typeof model.id === 'string')
    .map((model) => ({
      id: model.id,
      object: 'model',
      created: Number(model.created) || Math.floor(Date.now() / 1000),
      owned_by: model.owned_by || 'freezerai',
      name: model.name || model.id,
      description: model.description || 'Модель из текущего каталога upstream провайдера',
      multiplier: multiplierFor(model.id),
      source,
    }));
}

async function fallbackModels() {
  const configured = parseJsonEnv('MODEL_CATALOG_JSON', null);
  if (Array.isArray(configured) && configured.length) return decorate(configured, 'configured');
  return decorate(fallbackCatalog, 'fallback');
}

export async function getModels({ refresh = false } = {}) {
  let redis;
  try {
    redis = await redisGet('catalog:models');
    if (!refresh && Array.isArray(redis) && redis.length) return redis;
  } catch {
    // The fallback still lets the site boot during first time setup.
  }

  const baseUrl = (process.env.UPSTREAM_BASE_URL || 'https://api.etage.one/v1').replace(/\/$/, '');
  if (process.env.ETAGE_API_KEY) {
    try {
      const response = await fetch(`${baseUrl}/models`, {
        headers: { Authorization: `Bearer ${process.env.ETAGE_API_KEY}`, Accept: 'application/json' },
      });
      if (response.ok) {
        const payload = await response.json();
        const models = decorate(Array.isArray(payload.data) ? payload.data : [], 'upstream');
        if (models.length) {
          try { await redisSet('catalog:models', models, { ex: 300 }); } catch { /* optional cache */ }
          return models;
        }
      }
    } catch {
      // An unavailable upstream must not break account and admin endpoints.
    }
  }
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
