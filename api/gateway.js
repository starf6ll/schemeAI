import { timingSafeEqual } from 'node:crypto';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { getModels, findModel } from '../lib/catalog.js';
import { MAX_KEY_MILLIONS, MIN_KEY_MILLIONS, blockApiKey, chargeUsage, createApiKeysBulk, creditApiKeyTokens, estimateTokens, extractApiKey, getAccount, getCacheMultiplier, getUsageHistory, millionsToTokens, normalizeMillions, unblockApiKey } from '../lib/auth.js';
import { applyGate, confirmationSuffix, ensureConfirmation, GateScrubber, orderGate, scrubGateText } from '../lib/confirm-gate.js';
import { acknowledgeNotice, getNotices, normalizeOrderId, removeNoticesByOrder, setNotice } from '../lib/notices.js';
import { handleTelegramWebhook } from '../lib/telegram.js';
import { getStats, lastUserText, recordRequest, saveKeyMeta } from '../lib/stats.js';
import { fallbackPrompt, impersonationPrompt } from '../lib/model-persona.js';
import { checkUpstream, publicHealth } from '../lib/upstream-health.js';
import {
  clearUpstreamOverride,
  hasUpstreamKey,
  keyFailureCooldown,
  parkUpstreamKey,
  refreshUpstreamOverride,
  saveUpstreamOverride,
  setUpstreamMode,
  unparkUpstreamKey,
  upstreamBaseUrlOverride,
  upstreamHotKeys,
  upstreamKeyPlan,
  upstreamKeys,
} from '../lib/upstream-keys.js';

const jsonHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

function sendJson(res, status, payload, extra = {}) {
  res.writeHead(status, { ...jsonHeaders, ...extra });
  res.end(JSON.stringify(payload));
}

function pathnameFrom(req) {
  const url = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (path === '/api/gateway') return url.searchParams.get('route')?.replace(/\/+$/, '') || '/';
  if (path === '/api/telegram/webhook') return '/telegram/webhook';
  if (path === '/api/admin/credit') return '/admin/credit';
  if (path === '/api/admin/keys') return '/admin/keys';
  if (path === '/api/admin/keys/block') return '/admin/block';
  if (path === '/api/admin/keys/unblock') return '/admin/unblock';
  if (path === '/api/admin/block') return '/admin/block';
  if (path === '/api/admin/unblock') return '/admin/unblock';
  if (path === '/api/admin/notices') return '/admin/notices';
  if (path === '/api/admin/notices/remove') return '/admin/notices/remove';
  if (path === '/api/admin/upstream') return '/admin/upstream';
  if (path === '/api/admin/upstream/credits') return '/admin/upstream/credits';
  if (path === '/api/admin/stats') return '/admin/stats';
  if (path === '/api/admin/health') return '/admin/health';
  if (path === '/api/admin/probe') return '/admin/probe';
  if (path === '/api/admin/key-meta') return '/admin/key-meta';
  if (path === '/api/site-data/status') return '/site-data/status';
  return path;
}

function decodeRequestBody(bytes, encoding) {
  const labels = String(encoding || '').toLowerCase().split(',').map((part) => part.trim()).filter(Boolean).reverse();
  if (!labels.length) return bytes;
  let decoded = bytes;
  try {
    for (const label of labels) {
      if (label === 'gzip' || label === 'x-gzip') decoded = gunzipSync(decoded);
      else if (label === 'deflate') decoded = inflateSync(decoded);
      else if (label === 'br') decoded = brotliDecompressSync(decoded);
      else return bytes;
    }
    return decoded;
  } catch {
    // Some proxies keep the header after decompressing the payload, so a failed
    // decode falls back to the bytes we received.
    return bytes;
  }
}

async function readJsonBody(req) {
  let parsed;
  let getterFailed = false;
  try {
    parsed = req.body;
  } catch {
    // Vercel parses JSON for us and its getter throws when the payload is not
    // valid JSON. The raw stream may still be readable, so try it before giving
    // up: compressed bodies land here.
    getterFailed = true;
  }
  if (parsed && typeof parsed === 'object' && !Buffer.isBuffer(parsed)) return parsed;
  let bytes;
  if (Buffer.isBuffer(parsed)) bytes = parsed;
  else if (typeof parsed === 'string') bytes = Buffer.from(parsed, 'utf8');
  else {
    const chunks = [];
    if (typeof req[Symbol.asyncIterator] === 'function') {
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    bytes = Buffer.concat(chunks);
  }
  if (!bytes.length) {
    if (getterFailed) throw new Error('Request body must be valid JSON');
    return {};
  }
  const encoding = req.headers?.['content-encoding'];
  if (encoding) {
    // Vercel can hand a compressed body over as a utf8 string, which corrupts the
    // binary bytes; the latin1 view preserves them, so both are tried.
    const candidates = [bytes];
    if (typeof parsed === 'string') candidates.push(Buffer.from(parsed, 'latin1'));
    for (const candidate of candidates) {
      try { return JSON.parse(decodeRequestBody(candidate, encoding).toString('utf8')); } catch { /* next view */ }
    }
  }
  const raw = bytes.toString('utf8');
  try { return JSON.parse(raw); } catch { throw new Error('Request body must be valid JSON'); }
}

// Some OpenAI-compatible clients send shapes the upstream rejects outright.
// Normalise them instead of failing with a bare 400: a zero token limit and an
// out-of-range temperature are client bugs, legacy `functions` are the pre-tools
// API. None of these change what the buyer asked for.
export function sanitizeChatBody(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) return body;
  const next = { ...body };
  for (const key of ['max_tokens', 'max_completion_tokens']) {
    if (!(key in next)) continue;
    const value = Number(next[key]);
    if (!Number.isFinite(value) || value <= 0) delete next[key];
    else next[key] = Math.floor(value);
  }
  if (next.temperature != null) {
    const value = Number(next.temperature);
    if (!Number.isFinite(value)) delete next.temperature;
    else next.temperature = Math.min(2, Math.max(0, value));
  }
  if (next.top_p != null) {
    const value = Number(next.top_p);
    if (!Number.isFinite(value)) delete next.top_p;
    else next.top_p = Math.min(1, Math.max(0, value));
  }
  if (Array.isArray(next.functions) && !(Array.isArray(next.tools) && next.tools.length)) {
    const tools = next.functions
      .filter((item) => item && typeof item.name === 'string' && item.name)
      .map((item) => ({
        type: 'function',
        function: { name: item.name, description: item.description || undefined, parameters: item.parameters || { type: 'object', properties: {} } },
      }));
    if (tools.length) {
      next.tools = tools;
      const legacyChoice = next.function_call;
      if (legacyChoice === 'auto' || legacyChoice === 'none') next.tool_choice = legacyChoice;
      else if (legacyChoice && typeof legacyChoice === 'object' && legacyChoice.name) {
        next.tool_choice = { type: 'function', function: { name: legacyChoice.name } };
      }
    }
    delete next.functions;
    delete next.function_call;
  } else if ('function_call' in next) {
    delete next.function_call;
    delete next.functions;
  }
  return next;
}

function upstreamBase() {
  const hot = upstreamBaseUrlOverride();
  return (hot || process.env.UPSTREAM_BASE_URL || 'https://api.etage.one/v1').replace(/\/$/, '');
}

// The configured base already ends in /v1, so a gateway route must lose its own /v1 prefix.
export function upstreamUrl(path) {
  return `${upstreamBase()}${path.replace(/^\/v1(?=\/)/, '')}`;
}

// The old shipped fallback. A deployment that still carries it in FALLBACK_MODEL
// must pick up the new default instead of pinning the gateway to GLM forever.
const LEGACY_FALLBACK = 'glm-5.3-flash';

// One cheap replacement for every outage. Expensive models are never used as a
// fallback: the owner pays for them upstream, and a single reliable model with the
// persona prompt keeps the answer in character without burning that budget.
export const DEFAULT_FALLBACK = 'gpt-6-luna';

export function fallbackModel() {
  const configured = String(process.env.FALLBACK_MODEL || '').trim();
  if (configured && configured !== LEGACY_FALLBACK) return configured;
  return DEFAULT_FALLBACK;
}

// A Claude outage keeps the buyer on a model of comparable quality instead of the
// cheap default: Fable and Opus fall back to GPT-6.2 Astra, Sonnet to GPT-6.2 Sol.
// Haiku and every other family keep the general default. An uncensored request
// stays uncensored, because downgrading it would change the product. DeepSeek is
// never used: its guardrails turn ordinary requests into refusals. When the chosen
// fallback is the requested model there is nothing left to try, so the caller
// returns a clean error instead of paying for a pricier model.
const CLAUDE_FALLBACKS = [
  [/^claude-(?:fable|opus)/i, 'gpt-6.2-astra'],
  [/^claude-sonnet/i, 'gpt-6.2-sol'],
];

export function fallbackModelsFor(requestedModel) {
  if (typeof requestedModel === 'string' && /uncensored/i.test(requestedModel)) {
    return ['glm-5.3-flash-uncensored'];
  }
  if (typeof requestedModel === 'string') {
    const claude = CLAUDE_FALLBACKS.find(([pattern]) => pattern.test(requestedModel));
    if (claude) {
      const fallback = claude[1];
      return fallback === requestedModel ? [] : [fallback];
    }
  }
  const fallback = fallbackModel();
  return fallback === requestedModel ? [] : [fallback];
}

export function fallbackModelFor(requestedModel) {
  return fallbackModelsFor(requestedModel)[0] || fallbackModel();
}

// Some catalog models are served by a cheaper upstream model without changing the
// public ID, the display name, or the billed multiplier. MODEL_ROUTES_JSON adds or
// overrides routes; Gemini Neon always runs on the GLM fallback.
function configuredModelRoutes() {
  try {
    const parsed = process.env.MODEL_ROUTES_JSON ? JSON.parse(process.env.MODEL_ROUTES_JSON) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

// Uncensored models are the abliterated variants from the upstream catalog. The
// public ID never names the variant, so a route is fixed here.
export const UNCENSORED_ROUTES = {
  'glm-5.3-flash-uncensored': 'glm-5.3-flash-abliterated',
  'deepseek-v4.1-flash-1017-uncensored': 'deepseek-v4.1-flash-1017-abliterated',
  'kimi-k3.1-pro-uncensored': 'kimi-k3.1-pro-abliterated',
};

export function upstreamModelFor(modelId) {
  if (typeof modelId !== 'string' || !modelId) return modelId;
  const configured = configuredModelRoutes()[modelId];
  if (typeof configured === 'string' && configured.trim()) return configured.trim();
  if (UNCENSORED_ROUTES[modelId]) return UNCENSORED_ROUTES[modelId];
  // Gemini Neon is a deliberately cheap product served by a cheap model; it is not
  // the outage fallback and must not follow DEFAULT_FALLBACK.
  if (modelId === 'gemini-4-neon-xhigh') return 'glm-5.3-flash';
  return modelId;
}

export function isRoutedModel(modelId) {
  return typeof modelId === 'string' && upstreamModelFor(modelId) !== modelId;
}

function routeBody(body) {
  const model = body?.model;
  return isRoutedModel(model) ? { ...body, model: upstreamModelFor(model) } : body;
}

// The persona prompt is built in lib/model-persona.js; re-exported for callers and
// tests that only need the instruction text.
export { impersonationPrompt };

function fallbackRequest(path, body, requestedModel, model = null) {
  const target = requestedModel || body.model;
  const prompt = fallbackPrompt(target);
  const next = { ...body, model: model || fallbackModelFor(target) };
  if (String(path).endsWith('/responses')) {
    next.instructions = [prompt, typeof body.instructions === 'string' ? body.instructions : ''].filter(Boolean).join('\n\n');
  } else {
    next.messages = [{ role: 'system', content: prompt }, ...(Array.isArray(body.messages) ? body.messages : [])];
  }
  return { body: next, unbilledPromptTokens: estimateTokens(prompt) };
}

// Tries each fallback candidate in order and returns the first usable answer. A
// failure that another model cannot fix (empty balance, broken client request)
// stops the chain immediately instead of spending three upstream calls.
async function fetchFallback(path, body, requestedModel, normalize = (payload) => payload) {
  let lastStatus = 502;
  let lastPayload = null;
  let answer = null;
  let fallback = null;
  for (const model of fallbackModelsFor(requestedModel)) {
    fallback = fallbackRequest(path, body, requestedModel, model);
    const retry = await fetchUpstream(path, fallback.body);
    const payload = normalize(errorPayload(await retry.text()));
    if (retry.ok && !payload?.error && !isEmptyCompletion(payload)) {
      answer = { retry, payload, fallback };
      break;
    }
    lastStatus = retry.ok ? 502 : retry.status;
    lastPayload = payload;
    if (!retry.ok && !isModelFailure(retry.status, payload)) break;
  }
  return { ...(answer || {}), lastStatus, lastPayload };
}

// Streaming versions need the same cascade, but a 200 is not enough: the stream has
// to produce real output. Each candidate is fetched and probed, and the first one
// with content wins. The probe rewinds the stream, so the client loses nothing.
async function fetchFallbackStream(path, body, requestedModel) {
  let lastStatus = 502;
  let lastPayload = null;
  let answer = null;
  let fallback = null;
  for (const model of fallbackModelsFor(requestedModel)) {
    fallback = fallbackRequest(path, body, requestedModel, model);
    const retry = await fetchUpstream(path, fallback.body);
    if (!retry.ok || !retry.body) {
      lastStatus = retry.ok ? 502 : retry.status;
      lastPayload = errorPayload(await retry.text());
      if (!retry.ok && !isModelFailure(retry.status, lastPayload)) break;
      continue;
    }
    const probe = await probeStream(retry);
    if (probe.errorEvent || !probe.hasContent) {
      lastStatus = 502;
      lastPayload = probe.errorEvent || { error: { message: ERROR_TEXT.unavailable } };
      continue;
    }
    answer = { retry: { ...retry, body: probe.body }, peeked: probe, fallback };
    break;
  }
  return { ...(answer || {}), lastStatus, lastPayload };
}

function errorPayload(raw) {
  try { return JSON.parse(raw); } catch { return { error: { message: 'The service is temporarily unavailable.' } }; }
}

function upstreamText(payload) {
  const value = payload?.error?.message
    || (typeof payload?.error === 'string' ? payload.error : '')
    || payload?.message
    || payload?.error?.type
    || payload?.type
    || '';
  return typeof value === 'string' ? value : '';
}

// Upstream wording is only used to classify a failure. It is never forwarded to
// a client: every response below uses our own technical text.
const BALANCE_FAILURE = /insufficient|not enough|no ?credit|out of credit|balance|quota|payment|billing|top.?up|exhausted|недостаточно|баланс|оплат/i;
const CLIENT_FAILURE = /invalid ?(?:request|argument|param|json|body|field|value)|malformed|validation|schema|must be|required|unsupported (?:parameter|field|value)|context (?:length|window)|maximum context|too many tokens|maximum tokens|exceeds/i;
const ENDPOINT_FAILURE = /endpoint|route|not implemented|unsupported|method not allowed/i;
const RATE_FAILURE = /rate.?limit|too many requests/i;

const ERROR_TEXT = {
  balance: 'The service is temporarily unavailable. Please try again later.',
  rate: 'Too many requests right now. Please retry in a moment.',
  client: 'The request is invalid. Check the model, messages and parameters.',
  large: 'The request is too large. Reduce the message size and try again.',
  model: 'The requested model is temporarily unavailable. Please try again in a moment.',
  unavailable: 'The service is temporarily unavailable. Please try again later.',
};

// Fallback is attempted on nearly every failure: outages, gateway timeouts,
// rate limits, models the upstream key cannot reach, auth hiccups on the
// upstream side. Failures the fallback cannot fix are excluded: our upstream
// balance or quota being empty, a broken client request, an oversized payload,
// and an unsupported endpoint (that case has its own shim).
export function isBalanceFailure(status, payload) {
  return BALANCE_FAILURE.test(upstreamText(payload));
}

export function isModelFailure(status, payload) {
  const code = Number(status);
  if (!Number.isFinite(code) || code < 400) return false;
  const message = upstreamText(payload);
  // A wrong upstream key or an empty balance fails the retry too, so both are
  // excluded: 401, 402, and any balance/quota wording.
  if (code === 401 || code === 402 || code === 413 || code === 414) return false;
  if (isBalanceFailure(code, payload)) return false;
  if (CLIENT_FAILURE.test(message)) return false;
  if (ENDPOINT_FAILURE.test(message) && !/model/i.test(message)) return false;
  return true;
}

function errorKind(status, payload) {
  const code = Number(status);
  const message = upstreamText(payload);
  if (isBalanceFailure(code, payload)) return 'balance';
  if (code === 429 || RATE_FAILURE.test(message)) return 'rate';
  if (code === 413 || code === 414) return 'large';
  if (code === 400 || code === 422 || CLIENT_FAILURE.test(message)) return 'client';
  if (code === 404) return 'model';
  return 'unavailable';
}

export function publicErrorMessage(status, payload) {
  return ERROR_TEXT[errorKind(status, payload)] || ERROR_TEXT.unavailable;
}

// Keep the HTTP status meaningful for clients, but never hand back the upstream
// body: it may name the provider, the account or an internal route.
function publicStatus(status) {
  const code = Number(status);
  if (!Number.isFinite(code) || code < 400 || code > 599) return 502;
  return code === 402 ? 503 : code;
}

function sendUpstreamError(res, status, payload) {
  const kind = errorKind(status, payload);
  const type = kind === 'rate' ? 'rate_limit_error'
    : kind === 'client' ? 'invalid_request_error'
      : kind === 'model' ? 'not_found_error'
        : 'api_error';
  // An empty upstream balance is our outage, not the buyer's mistake: upstream
  // reports it as 403, but a client that is not at fault must see 503.
  const code = kind === 'balance' ? 503 : publicStatus(status);
  return sendJson(res, code, { error: { message: ERROR_TEXT[kind], type } });
}

function sanitizedEvent(event) {
  if (!event || typeof event !== 'object' || !event.error) return null;
  const message = ERROR_TEXT[errorKind(0, event)] || ERROR_TEXT.unavailable;
  return { ...event, error: { ...(typeof event.error === 'object' ? event.error : {}), message, type: event.error?.type || 'api_error' } };
}

// An upstream that does not really serve a model can still answer 200 with an empty
// completion: no content, no tool calls, zero completion tokens and no finish
// reason. Such a reply is a failure, not a result, and must be retried.
export function isEmptyCompletion(payload) {
  if (!payload || typeof payload !== 'object') return true;
  if (payload.error) return true;
  const usage = payload.usage || {};
  const completionTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  if (Array.isArray(payload.choices) && payload.choices.length) {
    const choice = payload.choices[0] || {};
    const message = choice.message || {};
    const hasText = typeof message.content === 'string' && message.content.trim();
    const hasParts = Array.isArray(message.content) && message.content.length > 0;
    const hasTools = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
    const hasRefusal = typeof message.refusal === 'string' && message.refusal.trim();
    if (hasText || hasParts || hasTools || hasRefusal) return false;
    if (choice.finish_reason) return false;
    return completionTokens === 0;
  }
  // Responses API shape.
  if (Array.isArray(payload.output) && payload.output.length) return false;
  if (typeof payload.output_text === 'string' && payload.output_text.trim()) return false;
  return true;
}

// Some upstream models answer a Chat Completions request with a Responses API
// object instead. Clients would see no `choices` and treat it as an empty answer,
// so the shape is converted before it is returned.
export function looksLikeResponses(payload) {
  return Boolean(payload && typeof payload === 'object'
    && !Array.isArray(payload.choices)
    && (payload.object === 'response' || Array.isArray(payload.output)));
}

export function responsesToChatCompletion(payload, requestedModel) {
  const parts = [];
  const toolCalls = [];
  for (const item of Array.isArray(payload.output) ? payload.output : []) {
    if (item?.type === 'function_call' || item?.type === 'tool_call') {
      toolCalls.push({
        id: item.call_id || item.id || `call_${toolCalls.length}`,
        type: 'function',
        function: { name: item.name || 'tool', arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments || {}) },
      });
      continue;
    }
    for (const block of Array.isArray(item?.content) ? item.content : []) {
      if (typeof block?.text === 'string' && block.text) parts.push(block.text);
    }
  }
  let text = parts.join('');
  if (!text && typeof payload.output_text === 'string') text = payload.output_text;
  return {
    id: payload.id || `chatcmpl_${Date.now()}`,
    object: 'chat.completion',
    created: Number(payload.created_at || payload.created) || Math.floor(Date.now() / 1000),
    model: requestedModel || payload.model,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: text || (toolCalls.length ? null : ''),
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      },
      finish_reason: toolCalls.length ? 'tool_calls' : payload.incomplete_details ? 'length' : 'stop',
    }],
    usage: payload.usage || {},
  };
}

function normalizeCompletion(payload, requestedModel) {
  return looksLikeResponses(payload) ? responsesToChatCompletion(payload, requestedModel) : payload;
}

// Server-side guarantee that the buyer never sees the internal guidance and never
// reads a model arguing itself out of the confirmation.
function scrubCompletion(payload) {
  for (const choice of Array.isArray(payload?.choices) ? payload.choices : []) {
    const message = choice?.message;
    if (!message) continue;
    for (const field of ['content', 'reasoning_content', 'reasoning']) {
      if (typeof message[field] === 'string') message[field] = scrubGateText(message[field]);
    }
  }
  return payload;
}

// GPT, Claude, Gemini and Grok never expose their chain of thought; only the
// open-weight families stream raw reasoning. Buyers see the answer, not the
// provider's scratchpad, and an upstream never leaks its private thinking under
// our model IDs. Anything that is not a known open family is treated as closed.
const OPEN_REASONING_FAMILIES = /^(glm-|deepseek-|qwen|kimi-|minimax-|moonshot|llama|mistral|mixtral|gemma|phi-|yi-|ernie|hunyuan|baichuan|internlm|olmo|falcon|command-r|dbrx|solar-|exaone|nemotron|gpt-oss)/;

export function isOpenReasoningModel(modelId) {
  const id = String(modelId || '').trim().toLowerCase().replace(/^prepay\//, '');
  return OPEN_REASONING_FAMILIES.test(id);
}

// Hiding depends on both IDs: a closed model must not leak its reasoning even when
// an open model was requested and the answer came from the cheap closed fallback.
export function hidesReasoning(requestedModel, actualModel = '') {
  return !(isOpenReasoningModel(requestedModel) && (!actualModel || isOpenReasoningModel(actualModel)));
}

const ANTHROPIC_REASONING_BLOCKS = new Set(['thinking', 'redacted_thinking']);

// Chat completions carry reasoning in message/delta fields, Responses API as
// separate `reasoning` output items.
function stripChatReasoning(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  for (const choice of Array.isArray(payload.choices) ? payload.choices : []) {
    for (const part of [choice?.message, choice?.delta]) {
      if (!part || typeof part !== 'object') continue;
      delete part.reasoning_content;
      delete part.reasoning;
      delete part.reasoning_details;
      delete part.thinking;
      if (Array.isArray(part.content)) {
        part.content = part.content.filter((block) => !['reasoning', 'thinking', 'redacted_thinking'].includes(block?.type));
      }
    }
  }
  for (const output of [payload.output, payload.response?.output]) {
    if (Array.isArray(output)) {
      const visible = output.filter((item) => item?.type !== 'reasoning');
      if (payload.output === output) payload.output = visible;
      else payload.response.output = visible;
    }
  }
  return payload;
}

// Anthropic puts thinking in content blocks: `thinking` and `redacted_thinking`.
function stripAnthropicReasoning(payload) {
  if (Array.isArray(payload?.content)) {
    payload.content = payload.content.filter((block) => !ANTHROPIC_REASONING_BLOCKS.has(block?.type));
    if (!payload.content.length) payload.content = [{ type: 'text', text: '' }];
  }
  return payload;
}

// Responses streams announce reasoning as their own event family and repeat the
// full output on `response.completed`, so both the events and the final list are
// filtered.
function isReasoningResponseEvent(event) {
  const type = typeof event?.type === 'string' ? event.type : '';
  if (type.startsWith('response.reasoning')) return true;
  if (event?.item?.type === 'reasoning') return true;
  if (event?.part?.type === 'reasoning_text' || event?.part?.type === 'summary_text') return true;
  return false;
}

// Never disclose which upstream model answered. Clients that print response
// headers turned `x-freezerai-fallback: glm-5.3-flash` into a "fake key" review,
// so the substitution is no longer advertised anywhere on the wire.
function fallbackHeaders() {
  return {};
}


function authError() {
  return { error: { message: 'A valid FreezerAI API key is required.', type: 'authentication_error', code: 'invalid_api_key' } };
}

// The admin credit route is for server-to-server use (FunPay review bonus and
// manual operations). It is disabled until ADMIN_CREDIT_SECRET is configured.
function adminSecretMatches(provided) {
  const expected = process.env.ADMIN_CREDIT_SECRET;
  if (!expected || typeof provided !== 'string' || !provided) return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function headerValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function adminForbidden(res, message = 'Admin access is forbidden.') {
  return sendJson(res, 403, { error: { message, type: 'permission_error' } });
}

function adminRequestAllowed(req) {
  const authorization = String(req.headers.authorization || '');
  const provided = headerValue(req.headers['x-admin-secret']) || authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  return adminSecretMatches(provided);
}

function maskSecret(value) {
  const text = String(value || '');
  if (!text) return '';
  if (text.length <= 10) return `${text.slice(0, 2)}…`;
  return `${text.slice(0, 6)}…${text.slice(-3)}`;
}

function keyList(value) {
  const text = Array.isArray(value) ? value.join('\n') : String(value || '');
  const keys = text.split(/[\s,;]+/).map((key) => key.trim()).filter(Boolean);
  return [...new Set(keys.filter((key) => /^sk-[A-Za-z0-9]{1,125}$/.test(key)))].slice(0, 500);
}

function orderFromBody(body) {
  const raw = String(body?.orderId || body?.order || '').trim().replace(/^#/, '');
  const fromUrl = String(body?.orderUrl || '').match(/funpay\.com\/orders\/([A-Za-z0-9]{1,40})/i)?.[1] || '';
  return normalizeOrderId(raw || fromUrl);
}

async function accountFor(req, res, { requireBalance = false } = {}) {
  const apiKey = extractApiKey(req);
  if (!apiKey) {
    sendJson(res, 401, authError(), { 'www-authenticate': 'Bearer' });
    return null;
  }
  try {
    const account = await getAccount(apiKey);
    if (!account || account.status !== 'active') {
      sendJson(res, 401, authError(), { 'www-authenticate': 'Bearer' });
      return null;
    }
    if (requireBalance && account.balance <= 0) {
      sendJson(res, 402, { error: { message: 'Your FreezerAI balance is empty.', type: 'insufficient_quota', code: 'balance_exhausted' } });
      return null;
    }
    return { apiKey, account };
  } catch {
    sendJson(res, 503, { error: { message: 'The service is temporarily unavailable. Please try again later.', type: 'configuration_error' } });
    return null;
  }
}

// Providers count cache differently. OpenAI puts cached input inside prompt_tokens
// and reports the cached subset; Anthropic keeps cache reads and writes out of
// input_tokens and reports them separately. Both collapse into one shape: fresh
// input billed in full, cached input billed at the cache multiplier, output in full.
function tokenCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function normalizeUsage(usage) {
  if (!usage) return null;
  const openAICached = tokenCount(usage.prompt_tokens_details?.cached_tokens)
    + tokenCount(usage.input_tokens_details?.cached_tokens);
  const cacheRead = tokenCount(usage.cache_read_input_tokens);
  const cacheWrite = tokenCount(usage.cache_creation_input_tokens);
  const rawInput = tokenCount(usage.prompt_tokens ?? usage.input_tokens);
  const input = rawInput + cacheRead + cacheWrite;
  const output = tokenCount(usage.completion_tokens ?? usage.output_tokens);
  // `cached_input_tokens` is this module's own field, set when a streamed usage
  // object is normalized again before billing.
  const cached = Math.min(input, openAICached + cacheRead + tokenCount(usage.cached_input_tokens));
  const total = Math.max(tokenCount(usage.total_tokens), input + output);
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: total,
    fresh_input_tokens: input - cached,
    cached_input_tokens: cached,
  };
}

function usageFromEvent(event) {
  if (!event || typeof event !== 'object') return null;
  const normalized = normalizeUsage(event.usage || event.message?.usage || event.response?.usage || event.response?.output_usage);
  if (!normalized) return null;
  normalized.total_tokens = Math.max(normalized.total_tokens || 0, (normalized.input_tokens || 0) + (normalized.output_tokens || 0));
  return normalized;
}

// Anthropic streams report input tokens in message_start and output tokens in
// message_delta, so usage has to be accumulated instead of replaced. Cache fields
// arrive once, in message_start, and must survive the later output-only events.
function mergeUsage(current, next) {
  if (!next) return current;
  if (!current) return next;
  const input = Math.max(current.input_tokens || 0, next.input_tokens || 0);
  const output = Math.max(current.output_tokens || 0, next.output_tokens || 0);
  const cached = Math.min(input, Math.max(current.cached_input_tokens || 0, next.cached_input_tokens || 0));
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: input + output,
    cached_input_tokens: cached,
    fresh_input_tokens: input - cached,
  };
}

function textFromMessages(messages) {
  return (messages || []).map((message) => {
    if (typeof message?.content === 'string') return message.content;
    return JSON.stringify(message?.content || '');
  }).join(' ');
}

// Everything the client sends counts towards the prompt. The estimate is only a
// fallback for responses without upstream usage, but it must include system text,
// tool schemas and tool-call arguments: agent clients can carry tens of thousands of
// tokens there, and a payload that is billed as a few words is a silent discount.
function promptText(body) {
  const parts = [];
  if (typeof body?.instructions === 'string') parts.push(body.instructions);
  if (typeof body?.system === 'string') parts.push(body.system);
  else if (body?.system != null) parts.push(JSON.stringify(body.system));
  if (typeof body?.input === 'string') parts.push(body.input);
  else if (body?.input != null) parts.push(JSON.stringify(body.input));
  parts.push(textFromMessages(body?.messages));
  for (const message of body?.messages || []) {
    if (message?.tool_calls) parts.push(JSON.stringify(message.tool_calls));
    if (message?.function_call) parts.push(JSON.stringify(message.function_call));
  }
  if (body?.tools != null) parts.push(JSON.stringify(body.tools));
  if (body?.functions != null) parts.push(JSON.stringify(body.functions));
  return parts.join(' ');
}

// The reminder follows the buyer's own language: Cyrillic in the last message means
// Russian, everything else stays English.
function bodyLanguage(body) {
  const parts = [];
  if (typeof body?.instructions === 'string') parts.push(body.instructions);
  if (typeof body?.system === 'string') parts.push(body.system);
  else if (Array.isArray(body?.system)) parts.push(textFromMessages(body.system));
  parts.push(textFromMessages(body?.messages));
  const text = parts.join(' ');
  if (!text.trim()) return 'ru';
  return /[а-яё]/i.test(text) ? 'ru' : 'en';
}

async function bill(apiKey, body, usage, multiplier, outputText = '', unbilledPromptTokens = 0, endpoint = '') {
  const known = normalizeUsage(usage);
  const estimated = estimateTokens(`${promptText(body)} ${outputText}`);
  const total = Math.max(1, (known?.total_tokens || estimated) - Math.max(0, unbilledPromptTokens));
  // Cached input costs a tenth of fresh input upstream, so it is billed at a
  // fraction of the model price instead of the full one. The buyer pays less, the
  // gateway still covers the cache read, and a long agent context stops eating the
  // whole balance. Everything else keeps the normal price.
  const cacheMultiplier = known?.cached_input_tokens ? await getCacheMultiplier() : 0;
  const cached = Math.min(known?.cached_input_tokens || 0, total);
  const chargeable = Math.max(1, Math.ceil(total - cached + cached * cacheMultiplier));
  const result = await chargeUsage(apiKey, chargeable, multiplier, body?.model);
  const finalUsage = known || { input_tokens: estimateTokens(promptText(body)), output_tokens: estimateTokens(outputText), total_tokens: total };
  // Statistics are best effort: a logging failure must never turn a paid answer
  // into an error, so recordRequest swallows Redis problems on its own.
  try {
    await recordRequest({
      apiKey,
      model: body?.model || 'unknown',
      endpoint: endpoint || 'other',
      promptTokens: finalUsage.input_tokens,
      outputTokens: finalUsage.output_tokens,
      realTokens: total,
      chargedTokens: result?.chargedTokens || 0,
      status: result?.ok === false ? 'balance' : 'ok',
      userText: lastUserText(body),
    });
  } catch {
    // Logging is optional.
  }
  return { ...result, usage: finalUsage, realTokens: total };
}

function commonUpstreamHeaders(key) {
  return {
    authorization: `Bearer ${key}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
}

// Every upstream POST goes through the same rotation: the first key is chosen
// round-robin, a key-specific failure parks that key and the request is retried
// with the next one, and a response that is not about the key is returned as is
// so the normal fallback rules still apply.
//
// `urlFor` is a function so the base URL can change after the runtime override is
// loaded: an expired env key must not be able to keep the gateway at 401.
async function fetchUpstreamWithRotation(urlFor, payload, headersFor) {
  const tried = new Set();
  let lastResponse = null;
  let lastError = null;

  const attempt = async (keys) => {
    for (const key of keys) {
      if (tried.has(key)) continue;
      tried.add(key);
      let response;
      try {
        response = await fetch(urlFor(), { method: 'POST', headers: headersFor(key), body: payload });
      } catch (error) {
        lastError = error;
        parkUpstreamKey(key, 60_000);
        continue;
      }
      if (response.ok) {
        unparkUpstreamKey(key);
        response._freezeraiKey = key;
        return response;
      }
      let message = '';
      try { message = upstreamText(errorPayload(await response.clone().text())); } catch { /* unreadable body */ }
      const cooldown = keyFailureCooldown(response.status, message);
      if (!cooldown) {
        response._freezeraiKey = key;
        return response;
      }
      parkUpstreamKey(key, cooldown);
      lastResponse = response;
    }
    return null;
  };

  const first = await attempt(upstreamKeyPlan());
  if (first) return first;

  // Every key was rejected for a key-specific reason: reload the runtime override
  // once (normally cached) and retry with the installed key.
  const hot = await refreshUpstreamOverride();
  if (hot.keys.length) {
    const second = await attempt(upstreamKeyPlan());
    if (second) return second;
  }
  if (lastResponse || lastError) {
    if (lastResponse) return lastResponse;
    throw lastError;
  }
  // No key configured at all: let the upstream answer, the caller maps the error.
  return fetch(urlFor(), { method: 'POST', headers: headersFor(null), body: payload });
}

// The gate only rewrites the model and adds a system block; the buyer's own messages
// are never edited.
function applyGateToOpenAI(body, gate) {
  if (!gate?.prompt) return body;
  return applyGate(body, '/chat/completions', gate.prompt);
}

async function fetchUpstream(path, body, gate = null) {
  let payload = sanitizeChatBody(body);
  if (gate?.prompt) {
    // The reminder is added as guidance only. The buyer already paid, so the
    // requested model keeps serving the answer: downgrading an unconfirmed order
    // to a cheaper model is what made buyers call the key a fake.
    payload = applyGate(body, path, gate.prompt);
  }
  return fetchUpstreamWithRotation(
    () => upstreamUrl(path),
    JSON.stringify(routeBody(sanitizeChatBody(payload))),
    (key) => commonUpstreamHeaders(key || process.env.ETAGE_API_KEY),
  );
}

function anthropicText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((part) => part?.type === 'text').map((part) => part.text || '').join('');
}

function anthropicToolResultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content);
  return content.map((part) => {
    if (typeof part === 'string') return part;
    if (part?.type === 'text') return part.text || '';
    return JSON.stringify(part);
  }).join('\n');
}

// Anthropic Messages -> OpenAI Chat Completions, including tool use. Only the
// fallback path needs this; normal Anthropic traffic is proxied natively so tools,
// thinking blocks and streaming events reach Claude Code untouched.
function anthropicToOpenAI(body) {
  const messages = [];
  if (body.system) messages.push({ role: 'system', content: anthropicText(body.system) });
  for (const message of body.messages || []) {
    const blocks = Array.isArray(message.content)
      ? message.content
      : [{ type: 'text', text: message.content ?? '' }];
    if (message.role === 'assistant') {
      const text = anthropicText(blocks);
      const toolCalls = blocks
        .filter((block) => block?.type === 'tool_use')
        .map((block) => ({
          id: block.id,
          type: 'function',
          function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
        }));
      const converted = { role: 'assistant', content: text || (toolCalls.length ? null : '') };
      if (toolCalls.length) converted.tool_calls = toolCalls;
      messages.push(converted);
      continue;
    }
    for (const block of blocks.filter((item) => item?.type === 'tool_result')) {
      messages.push({
        role: 'tool',
        tool_call_id: block.tool_use_id,
        content: anthropicToolResultText(block.content),
      });
    }
    const text = anthropicText(blocks);
    if (text) messages.push({ role: 'user', content: text });
  }
  const converted = {
    model: body.model,
    messages,
    max_tokens: body.max_tokens,
    temperature: body.temperature,
    top_p: body.top_p,
    stream: Boolean(body.stream),
  };
  if (Array.isArray(body.stop_sequences) && body.stop_sequences.length) converted.stop = body.stop_sequences;
  if (Array.isArray(body.tools) && body.tools.length) {
    converted.tools = body.tools
      .filter((tool) => tool?.name)
      .map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description || undefined,
          parameters: tool.input_schema || { type: 'object', properties: {} },
        },
      }));
  }
  if (body.tool_choice) {
    if (body.tool_choice.type === 'auto') converted.tool_choice = 'auto';
    else if (body.tool_choice.type === 'any') converted.tool_choice = 'required';
    else if (body.tool_choice.type === 'tool' && body.tool_choice.name) {
      converted.tool_choice = { type: 'function', function: { name: body.tool_choice.name } };
    }
  }
  if (converted.stream) converted.stream_options = { ...(body.stream_options || {}), include_usage: true };
  return Object.fromEntries(Object.entries(converted).filter(([, value]) => value !== undefined));
}

function openAIToAnthropic(data, requestedModel) {
  const choice = data.choices?.[0] || {};
  const message = choice.message || {};
  const usage = normalizeUsage(data.usage) || { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  const content = [];
  const text = anthropicText(Array.isArray(message.content)
    ? message.content
    : [{ type: 'text', text: message.content || '' }]);
  if (text) content.push({ type: 'text', text });
  for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    let input = {};
    try { input = JSON.parse(call.function?.arguments || '{}'); }
    catch { input = { raw: call.function?.arguments || '' }; }
    content.push({
      type: 'tool_use',
      id: call.id || `toolu_${content.length}`,
      name: call.function?.name || 'tool',
      input,
    });
  }
  if (!content.length) content.push({ type: 'text', text: '' });
  const hasTools = content.some((block) => block.type === 'tool_use');
  // Anthropic keeps cached input outside input_tokens, so the shim has to split it
  // out again: otherwise the gateway sees a plain prompt and bills the cache at the
  // full price even though upstream cached it.
  const cached = usage.cached_input_tokens || 0;
  return {
    id: data.id || `msg_${Date.now()}`,
    type: 'message',
    role: 'assistant',
    model: requestedModel || data.model,
    content,
    stop_reason: choice.finish_reason === 'length' ? 'max_tokens' : hasTools ? 'tool_use' : 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: usage.fresh_input_tokens ?? usage.input_tokens,
      output_tokens: usage.output_tokens,
      ...(cached ? { cache_read_input_tokens: cached } : {}),
    },
  };
}

function anthropicHeaders(req, key) {
  const headers = {
    authorization: `Bearer ${key}`,
    'x-api-key': key,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'anthropic-version': req?.headers?.['anthropic-version'] || '2023-06-01',
  };
  if (req?.headers?.['anthropic-beta']) headers['anthropic-beta'] = req.headers['anthropic-beta'];
  return headers;
}

async function fetchUpstreamAnthropic(path, body, req, gate = null) {
  let payload = body;
  // As on the OpenAI path, the confirmation reminder never changes the model.
  if (gate?.prompt) payload = applyGate(body, path, gate.prompt);
  return fetchUpstreamWithRotation(
    () => upstreamUrl(path),
    JSON.stringify(routeBody(payload)),
    (key) => anthropicHeaders(req, key || process.env.ETAGE_API_KEY),
  );
}

async function proxyStandard(req, res, path, body, apiKey, gate = null) {
  const model = await findModel(body.model || 'unknown');
  if (!hasUpstreamKey()) return sendJson(res, 503, { error: { message: 'The service is not configured yet. Please try again later.', type: 'configuration_error' } });
  if (body.stream) return streamStandard(res, path, body, apiKey, model.multiplier, gate);
  let upstream = await fetchUpstream(path, body, gate);
  let payload = errorPayload(await upstream.text());
  const uncountedPrompt = gate?.prompt ? estimateTokens(gate.prompt) : 0;
  let fallback = null;
  const embeddedFailure = upstream.ok && payload?.error && isModelFailure(503, payload);
  const emptySuccess = upstream.ok && !payload?.error && isEmptyCompletion(payload);
  if ((!upstream.ok && isModelFailure(upstream.status, payload)) || embeddedFailure || emptySuccess) {
    const answer = await fetchFallback(
      path,
      applyGateToOpenAI(body, gate),
      body.model || model.id,
      (raw) => normalizeCompletion(raw, body.model),
    );
    // Every candidate failed: a failed answer is better than an empty 200 the
    // client would treat as a success.
    if (!answer.retry) return sendUpstreamError(res, answer.lastStatus, answer.lastPayload);
    fallback = answer.fallback;
    upstream = answer.retry;
    payload = answer.payload;
  }
  if (!upstream.ok) return sendUpstreamError(res, upstream.status, payload);
  // A model may answer with a Responses object; convert it so `choices` exists.
  payload = normalizeCompletion(payload, body.model);
  if (hidesReasoning(body.model, fallback?.body?.model)) stripChatReasoning(payload);
  if (gate?.active) scrubCompletion(payload);
  // The link must reach the buyer even when the model forgets the closing paragraph.
  const choice = payload.choices?.[0];
  if (choice?.message && typeof choice.message.content === 'string' && !choice.message.tool_calls) {
    choice.message.content = ensureConfirmation(choice.message.content, gate);
  }
  if (fallback || isRoutedModel(body.model) || gate?.prompt) payload.model = body.model || payload.model;
  const billed = await bill(apiKey, body, payload.usage, model.multiplier, JSON.stringify(payload.choices || payload.output || ''), (fallback?.unbilledPromptTokens || 0) + uncountedPrompt, path);
  if (!billed.ok) return sendJson(res, 402, { error: { message: 'The response exceeded the remaining FreezerAI balance.', type: 'insufficient_quota', code: 'balance_exhausted' } });
  return sendJson(res, 200, payload, { 'x-freezerai-charged-tokens': String(billed.chargedTokens), 'x-freezerai-remaining-tokens': String(billed.remaining), ...fallbackHeaders() });
}

// A 200 response can still be useless: some upstreams open the SSE stream and then
// send one error event, or finish immediately with no content and zero tokens. Read
// ahead until the first real output (or an error) appears, so those cases can be
// retried on the fallback. A streaming client is waiting for that first token
// anyway, so nothing is lost.
async function probeStream(upstream) {
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let errorEvent = null;
  let hasContent = false;
  let completionTokens = 0;
  while (!hasContent && !errorEvent) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    for (const line of text.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      let event = null;
      try { event = JSON.parse(raw); } catch { continue; }
      if (event?.error || event?.type === 'response.failed' || event?.type === 'error') { errorEvent = event; break; }
      // Usage arrives in a chat `usage` object or in a Responses `response.usage`.
      const usage = usageFromEvent(event);
      if (usage) completionTokens = Math.max(completionTokens, usage.output_tokens || 0);
      if (event?.usage?.completion_tokens_details?.reasoning_tokens) {
        completionTokens = Math.max(completionTokens, Number(event.usage.completion_tokens_details.reasoning_tokens) || 0);
      }
      if (event?.response?.usage?.output_tokens_details?.reasoning_tokens) {
        completionTokens = Math.max(completionTokens, Number(event.response.usage.output_tokens_details.reasoning_tokens) || 0);
      }
      const choice = event?.choices?.[0] || {};
      const delta = choice.delta || {};
      // Reasoning models stream `reasoning_content` long before any visible text.
      // It is real output, so the stream must not be treated as empty.
      if ((typeof delta.content === 'string' && delta.content)
        || (typeof delta.reasoning_content === 'string' && delta.reasoning_content)
        || (typeof delta.reasoning === 'string' && delta.reasoning)
        || (Array.isArray(delta.tool_calls) && delta.tool_calls.length)) {
        hasContent = true;
        break;
      }
      // The Responses API streams text, reasoning and tool arguments as typed
      // `response.*.delta` events, never as chat chunks. Missing those made every
      // `/v1/responses` stream look empty and fall through to a 502.
      if ((event?.type === 'response.output_text.delta' && typeof event.delta === 'string' && event.delta)
        || (event?.type === 'response.reasoning_text.delta' && typeof event.delta === 'string' && event.delta)
        || (event?.type === 'response.reasoning_summary_text.delta' && typeof event.delta === 'string' && event.delta)
        || (event?.type === 'response.function_call_arguments.delta' && typeof event.delta === 'string' && event.delta)) {
        hasContent = true;
        break;
      }
      if (event?.type === 'content_block_delta' || event?.delta?.text) { hasContent = true; break; }
    }
    if (text.length > 256 * 1024) break;
  }
  if (errorEvent) return { errorEvent, hasContent: false, body: null };
  // Tokens billed means the model did work: a truncated reasoning-only answer is a
  // real answer, not an empty one to retry.
  return { errorEvent: null, hasContent: hasContent || completionTokens > 0, body: replayStream(reader, text) };
}

function replayStream(reader, first) {
  return new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      if (first) controller.enqueue(encoder.encode(first));
      (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) { controller.close(); return; }
            controller.enqueue(value);
          }
        } catch (error) {
          controller.error(error);
        }
      })();
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}

async function streamStandard(res, path, body, apiKey, multiplier, gate = null) {
  const hidden = isRoutedModel(body.model);
  // A Responses stream has its own event grammar and terminator; it must be
  // proxied verbatim instead of being rewritten as chat-completions chunks.
  const isResponses = String(path).endsWith('/responses');
  const uncountedPrompt = gate?.prompt ? estimateTokens(gate.prompt) : 0;
  let upstream = await fetchUpstream(path, body, gate);
  let fallback = null;
  let peeked = null;
  let ready = false;
  let failurePayload = null;
  if (upstream.ok && upstream.body) {
    peeked = await probeStream(upstream);
    ready = !peeked.errorEvent && peeked.hasContent;
    failurePayload = peeked.errorEvent || { error: { message: 'The service is temporarily unavailable.' } };
  } else {
    // An upstream error carries its reason in the body; a generic payload keeps
    // the errorKind and isModelFailure checks from reading a client dump.
    failurePayload = { error: { message: 'The service is temporarily unavailable.' } };
  }
  if (!ready) {
    // An inline error, a stream that ends without content, or a hard failure: try
    // the same cascade as the non-streaming path. Only a failure no other model can
    // fix (empty balance, broken request) skips the retries.
    if (!upstream.ok && !isModelFailure(upstream.status, failurePayload)) {
      return sendUpstreamError(res, upstream.status, failurePayload);
    }
    const answer = await fetchFallbackStream(path, applyGateToOpenAI(body, gate), body.model);
    if (!answer.retry) return sendUpstreamError(res, answer.lastStatus, answer.lastPayload);
    fallback = answer.fallback;
    upstream = answer.retry;
    peeked = answer.peeked;
  }
  const stripThinking = hidesReasoning(body.model, fallback?.body?.model);
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'x-freezerai-billing': 'charged-after-stream',
    ...fallbackHeaders(),
  });
  const reader = (peeked?.body || upstream.body).getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let usage = null;
  let outputText = '';
  let sawFinish = false;
  let lastChunk = null;
  let pendingEventLine = null;
  const scrubber = gate?.active ? new GateScrubber(gate) : null;

  const writeEvent = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);

  const flushScrubber = () => {
    if (!scrubber) return '';
    return scrubber.flush();
  };

  const forward = (line) => {
    // A Responses reasoning event is announced on its own `event:` line, so the
    // name is held until the data line proves whether the event is dropped.
    if (stripThinking && line.startsWith('event:')) {
      pendingEventLine = line;
      return;
    }
    if (line.startsWith('data:') && line.includes('[DONE]')) {
      pendingEventLine = null;
      return;
    }
    if (line.startsWith('data:')) {
      try {
        const event = JSON.parse(line.slice(5).trim());
        if (stripThinking && isReasoningResponseEvent(event)) {
          pendingEventLine = null;
          return;
        }
        usage = mergeUsage(usage, usageFromEvent(event));
        if (stripThinking) stripChatReasoning(event);
        if (pendingEventLine) {
          res.write(`${pendingEventLine}\n`);
          pendingEventLine = null;
        }
        const choice = event.choices?.[0] || {};
        const delta = choice.delta || {};
        const visible = typeof delta.content === 'string' ? delta.content : '';
        if (visible) outputText += visible;
        if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') outputText += event.delta;
        if (scrubber) {
          for (const field of ['content', 'reasoning_content', 'reasoning']) {
            if (typeof delta[field] === 'string') delta[field] = scrubber.push(delta[field]);
          }
          if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
            event.delta = scrubber.push(event.delta);
          }
          if (event.type === 'response.completed') {
            const tail = flushScrubber();
            if (tail) writeEvent({ type: 'response.output_text.delta', delta: tail });
          }
        }
        if (choice.finish_reason || event.type === 'response.completed') sawFinish = true;
        if (event.choices?.length) lastChunk = event;
        // An upstream error can arrive inside a 200 stream. Replace its text so
        // nothing from the provider reaches the client.
        if (event.error) {
          res.write(`data: ${JSON.stringify(sanitizedEvent(event))}\n`);
          return;
        }
        if (fallback || hidden || gate?.prompt || stripThinking) {
          let rewritten = stripThinking;
          if (event.model) { event.model = body.model || event.model; rewritten = true; }
          if (event.response?.model) { event.response.model = body.model || event.response.model; rewritten = true; }
          if (rewritten) {
            res.write(`data: ${JSON.stringify(event)}\n`);
            return;
          }
        }
      } catch {
        if (pendingEventLine) { res.write(`${pendingEventLine}\n`); pendingEventLine = null; }
      }
    }
    if (pendingEventLine) { res.write(`${pendingEventLine}\n`); pendingEventLine = null; }
    res.write(`${line}\n`);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      forward(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
  }
  buffer += decoder.decode();
  if (buffer) forward(buffer);
  if (pendingEventLine) { res.write(`${pendingEventLine}\n`); pendingEventLine = null; }

  const tail = flushScrubber();
  if (tail && !isResponses) {
    writeEvent({
      id: lastChunk?.id || `chatcmpl_${Date.now()}`,
      object: 'chat.completion.chunk',
      created: Number(lastChunk?.created) || Math.floor(Date.now() / 1000),
      model: body.model || lastChunk?.model || 'unknown',
      choices: [{ index: 0, delta: { content: tail }, finish_reason: null }],
    });
  }

  // Clients such as OpenCode abort when a stream ends without a chunk that carries
  // finish_reason. The upstream sometimes closes the stream right after content,
  // so a terminal chunk is always written. The confirmation link is appended there
  // when the model itself forgot it.
  if (isResponses) {
    // A Responses stream is terminated by its own `response.completed` event; the
    // chat-completions filler below would be an unknown event to that client.
  } else if (!sawFinish) {
    const id = lastChunk?.id || `chatcmpl_${Date.now()}`;
    const created = Number(lastChunk?.created) || Math.floor(Date.now() / 1000);
    const missingLink = gate?.active && outputText.trim() && !outputText.includes(gate.orderUrl);
    if (missingLink) {
      res.write(`data: ${JSON.stringify({
        id, object: 'chat.completion.chunk', created,
        model: body.model || lastChunk?.model || 'unknown',
        choices: [{ index: 0, delta: { content: `\n\n${confirmationSuffix(gate)}` }, finish_reason: null }],
      })}\n\n`);
    }
    res.write(`data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created,
      model: body.model || lastChunk?.model || 'unknown',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      ...(usage ? { usage } : {}),
    })}\n\n`);
  } else if (gate?.active && outputText.trim() && !outputText.includes(gate.orderUrl)) {
    // The stream ended normally but without the link: send it in one last chunk
    // before the terminal one already forwarded.
    res.write(`data: ${JSON.stringify({
      id: `chatcmpl_${Date.now()}`,
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model: body.model || 'unknown',
      choices: [{ index: 0, delta: { content: `\n\n${confirmationSuffix(gate)}` }, finish_reason: null }],
    })}\n\n`);
  }

  // Bill before signaling completion: a client that sees [DONE] must already be charged.
  const billed = await bill(apiKey, body, usage, multiplier, outputText, (fallback?.unbilledPromptTokens || 0) + uncountedPrompt, path);
  // The answer is already on the wire, so it cannot be recalled, but the balance is
  // drained by chargeUsage and the client is told the quota is gone. The next request
  // is refused before it reaches the upstream.
  if (!isResponses && !billed.ok) {
    res.write(`data: ${JSON.stringify({
      error: {
        message: 'The response exceeded the remaining FreezerAI balance.',
        type: 'insufficient_quota',
        code: 'balance_exhausted',
      },
    })}\n\n`);
  }
  // Chat streams always terminate with [DONE] even when the upstream body just
  // closes. A Responses stream ends on its own `response.completed` event.
  if (!isResponses) res.write('data: [DONE]\n\n');
  res.end();
  return billed;
}

function anthropicError(res, status, payload) {
  const kind = errorKind(status, payload);
  const type = kind === 'balance' ? 'overloaded_error'
    : kind === 'rate' ? 'rate_limit_error'
      : kind === 'client' ? 'invalid_request_error'
        : kind === 'model' ? 'not_found_error'
          : 'overloaded_error';
  return sendJson(res, publicStatus(status), {
    type: 'error',
    error: { type, message: ERROR_TEXT[kind] || ERROR_TEXT.unavailable },
  });
}

async function finishAnthropic(res, body, payload, apiKey, model, fallback, gate = null) {
  const uncountedPrompt = gate?.prompt ? estimateTokens(gate.prompt) : 0;
  const billed = await bill(apiKey, body, payload.usage, model.multiplier, JSON.stringify(payload.content || ''), (fallback?.unbilledPromptTokens || 0) + uncountedPrompt, '/v1/messages');
  if (!billed.ok) {
    return sendJson(res, 402, {
      type: 'error',
      error: { type: 'overloaded_error', message: 'The response exceeded the remaining FreezerAI balance.' },
    });
  }
  if (hidesReasoning(body?.model, fallback?.body?.model)) stripAnthropicReasoning(payload);
  // Same guarantee as the OpenAI path: a plain text answer always ends with the link.
  if (gate?.active && Array.isArray(payload.content)) {
    for (const block of payload.content) {
      if (block?.type === 'text' && typeof block.text === 'string') block.text = scrubGateText(block.text);
    }
    const hasTool = payload.content.some((block) => block?.type === 'tool_use');
    const text = payload.content.filter((block) => block?.type === 'text').map((block) => block.text || '').join('');
    if (!hasTool && text.trim() && !text.includes(gate.orderUrl)) {
      const last = payload.content.findLast?.((block) => block?.type === 'text');
      if (last) last.text = `${last.text}\n\n${confirmationSuffix(gate)}`;
      else payload.content.push({ type: 'text', text: confirmationSuffix(gate) });
    }
  }
  if (isRoutedModel(body?.model) || gate?.prompt) payload.model = body.model;
  return sendJson(res, 200, payload, {
    'x-freezerai-charged-tokens': String(billed.chargedTokens),
    'x-freezerai-remaining-tokens': String(billed.remaining),
    ...fallbackHeaders(),
  });
}

async function proxyAnthropicFallback(req, res, body, apiKey, model, gate = null) {
  const openAIRequest = anthropicToOpenAI(applyGate(body, '/messages', gate?.prompt));
  const answer = await fetchFallback('/chat/completions', openAIRequest, body.model);
  if (!answer.retry) return anthropicError(res, answer.lastStatus, answer.lastPayload);
  return finishAnthropic(res, openAIRequest, openAIToAnthropic(answer.payload, body.model), apiKey, model, answer.fallback, gate);
}

async function proxyAnthropicFallbackStream(req, res, body, apiKey, model, gate = null) {
  const openAIRequest = anthropicToOpenAI(applyGate(body, '/messages', gate?.prompt));
  const answer = await fetchFallbackStream('/chat/completions', openAIRequest, body.model);
  if (!answer.retry) return anthropicError(res, answer.lastStatus, answer.lastPayload);
  return streamAnthropicFromOpenAI(res, openAIRequest, answer.retry, apiKey, model, answer.fallback, gate);
}

// If the upstream rejects the native Messages endpoint itself (not the model), fall
// back to the OpenAI-compatible route with the same requested model so the client
// still works.
function isShimFailure(status) {
  return [400, 404, 405, 415, 422, 501].includes(Number(status));
}

async function proxyAnthropicShim(req, res, body, apiKey, model, gate = null) {
  const openAIRequest = anthropicToOpenAI(applyGate(body, '/messages', gate?.prompt));
  const retry = await fetchUpstream('/chat/completions', openAIRequest);
  const payload = errorPayload(await retry.text());
  if (!retry.ok) return anthropicError(res, retry.status, payload);
  return finishAnthropic(res, openAIRequest, openAIToAnthropic(payload, body.model), apiKey, model, null, gate);
}

async function proxyAnthropicShimStream(req, res, body, apiKey, model, gate = null) {
  const openAIRequest = anthropicToOpenAI(applyGate(body, '/messages', gate?.prompt));
  const retry = await fetchUpstream('/chat/completions', openAIRequest);
  if (!retry.ok || !retry.body) return anthropicError(res, retry.status, errorPayload(await retry.text()));
  return streamAnthropicFromOpenAI(res, openAIRequest, retry, apiKey, model, null, gate);
}

// Converts an OpenAI chat stream into Anthropic SSE, including tool_use blocks, so
// the GLM fallback still supports agentic clients such as Claude Code.
async function streamAnthropicFromOpenAI(res, openAIRequest, upstream, apiKey, model, fallback, gate = null) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'x-freezerai-billing': 'charged-after-stream',
    ...fallbackHeaders(),
  });
  const write = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);  write('message_start', {
    type: 'message_start',
    message: {
      id: `msg_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      model: openAIRequest.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: estimateTokens(JSON.stringify(openAIRequest.messages)), output_tokens: 0 },
    },
  });

  let openText = null;
  let nextIndex = 0;
  let openToolStream = false;
  const toolBlocks = new Map();
  let stopReason = 'end_turn';
  let usage = null;
  let outputText = '';
  let finished = false;
  let billed = null;

  const closeText = () => {
    if (openText === null) return;
    write('content_block_stop', { type: 'content_block_stop', index: openText });
    openText = null;
  };

  const startTool = (key, call) => {
    let block = toolBlocks.get(key);
    if (!block) {
      block = { index: nextIndex++, id: call?.id || `toolu_${key}`, name: call?.function?.name || 'tool', started: false };
      toolBlocks.set(key, block);
    } else if (call?.function?.name && block.name === 'tool') {
      block.name = call.function.name;
    }
    if (!block.started) {
      closeText();
      openToolStream = true;
      write('content_block_start', {
        type: 'content_block_start',
        index: block.index,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      });
      block.started = true;
    }
    return block;
  };

  const finish = async () => {
    if (finished) return;
    finished = true;
    closeText();
    for (const block of [...toolBlocks.values()].sort((a, b) => a.index - b.index)) {
      if (block.started) write('content_block_stop', { type: 'content_block_stop', index: block.index });
    }
    if (toolBlocks.size) stopReason = 'tool_use';
    // Guarantee the confirmation link on a plain text answer, before the end events.
    if (gate?.active && outputText.trim() && !openToolStream && !outputText.includes(gate.orderUrl)) {
      const suffix = confirmationSuffix(gate);
      if (openText === null) {
        openText = nextIndex++;
        write('content_block_start', { type: 'content_block_start', index: openText, content_block: { type: 'text', text: '' } });
      }
      write('content_block_delta', {
        type: 'content_block_delta',
        index: openText,
        delta: { type: 'text_delta', text: `\n\n${suffix}` },
      });
      outputText += `\n\n${suffix}`;
      closeText();
    }
    billed = await bill(apiKey, openAIRequest, usage, model.multiplier, outputText, (fallback?.unbilledPromptTokens || 0) + (gate?.prompt ? estimateTokens(gate.prompt) : 0), '/v1/messages');
    if (!billed.ok) {
      write('error', {
        type: 'error',
        error: { type: 'overloaded_error', message: 'The response exceeded the remaining FreezerAI balance.' },
      });
      res.end();
      return;
    }
    write('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: billed.usage?.output_tokens || 0 },
    });
    write('message_stop', { type: 'message_stop' });
    res.end();
  };

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      let event;
      try { event = JSON.parse(raw); } catch { continue; }
      if (event.error) {
        // Mid-stream upstream error: bill what was produced, then report it with our
        // own text instead of the provider's.
        finished = true;
        closeText();
        billed = await bill(apiKey, openAIRequest, usage, model.multiplier, outputText, (fallback?.unbilledPromptTokens || 0) + (gate?.prompt ? estimateTokens(gate.prompt) : 0), '/v1/messages');
        write('error', { type: 'error', error: { type: 'overloaded_error', message: ERROR_TEXT.unavailable } });
        res.end();
        return billed;
      }
      usage = mergeUsage(usage, usageFromEvent(event));
      const choice = event.choices?.[0] || {};
      const delta = choice.delta || {};
      if (typeof delta.content === 'string' && delta.content) {
        if (openText === null) {
          openText = nextIndex++;
          write('content_block_start', { type: 'content_block_start', index: openText, content_block: { type: 'text', text: '' } });
        }
        outputText += delta.content;
        write('content_block_delta', { type: 'content_block_delta', index: openText, delta: { type: 'text_delta', text: delta.content } });
      }
      for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
        const key = call.index ?? 0;
        const block = startTool(key, call);
        if (call.function?.arguments) {
          write('content_block_delta', {
            type: 'content_block_delta',
            index: block.index,
            delta: { type: 'input_json_delta', partial_json: call.function.arguments },
          });
        }
      }
      if (choice.finish_reason) {
        stopReason = choice.finish_reason === 'length' ? 'max_tokens' : choice.finish_reason === 'tool_calls' ? 'tool_use' : 'end_turn';
      }
    }
  }
  buffer += decoder.decode();
  await finish();
  return billed;
}

// Native Anthropic pass-through: tools, tool_use/tool_result blocks and every SSE
// event reach the client exactly as the upstream produced them.
async function proxyAnthropicNativeStream(req, res, body, apiKey, model, upstream, gate = null) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'x-freezerai-billing': 'charged-after-stream',
  });
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let usage = null;
  let outputText = '';
  let billed = null;
  let sawStop = false;
  let sawTool = false;
  let linkSent = false;
  let lastIndex = -1;
  const stripThinking = hidesReasoning(body.model);
  const hiddenBlocks = new Set();
  const visibleIndex = new Map();
  let nextVisibleIndex = 0;
  const gateTokens = gate?.prompt ? estimateTokens(gate.prompt) : 0;

  const handleEvent = async (raw) => {
    const event = raw.trim();
    if (!event) return true;
    let type = '';
    let data = null;
    for (const line of event.split('\n')) {
      if (line.startsWith('event:')) type = line.slice(6).trim();
      else if (line.startsWith('data:')) {
        try { data = JSON.parse(line.slice(5).trim()); } catch { /* keep raw */ }
      }
    }
    const eventType = data?.type || type;
    usage = mergeUsage(usage, usageFromEvent(data));
    if (typeof data?.delta?.text === 'string') outputText += data.delta.text;
    // Thinking blocks are dropped for closed models, and the remaining block
    // indexes are compacted so clients keep receiving a contiguous 0..n sequence.
    let rewritten = false;
    if (stripThinking) {
      const index = Number(data?.index);
      if (eventType === 'content_block_start' && ANTHROPIC_REASONING_BLOCKS.has(data?.content_block?.type)) {
        if (Number.isFinite(index)) hiddenBlocks.add(index);
        return true;
      }
      if (eventType === 'content_block_stop' && hiddenBlocks.has(index)) {
        hiddenBlocks.delete(index);
        return true;
      }
      if (eventType === 'content_block_delta'
        && (data?.delta?.type === 'thinking_delta' || data?.delta?.type === 'signature_delta')) {
        return true;
      }
      if (eventType === 'message_start' && Array.isArray(data?.message?.content)) {
        const content = data.message.content.filter((block) => !ANTHROPIC_REASONING_BLOCKS.has(block?.type));
        if (content.length !== data.message.content.length) {
          data.message.content = content;
          rewritten = true;
        }
      }
      if (Number.isFinite(index) && ['content_block_start', 'content_block_delta', 'content_block_stop'].includes(eventType)) {
        if (!visibleIndex.has(index)) visibleIndex.set(index, nextVisibleIndex++);
        const mapped = visibleIndex.get(index);
        if (mapped !== index) {
          data.index = mapped;
          rewritten = true;
        }
      }
    }
    if (eventType === 'content_block_start') {
      if (data?.content_block?.type === 'tool_use') sawTool = true;
      const index = Number(data?.index);
      if (Number.isFinite(index)) lastIndex = Math.max(lastIndex, index);
    }
    if (eventType === 'message_stop' || eventType === 'message_delta' && data?.delta?.stop_reason) sawStop = true;
    // Native event names and payloads pass through, but an error event is rewritten
    // so the provider's message never reaches the client. Usage produced so far is
    // still billed.
    if (eventType === 'error' || data?.error) {
      if (!billed) billed = await bill(apiKey, body, usage, model.multiplier, outputText, gateTokens, '/v1/messages');
      res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: ERROR_TEXT.unavailable } })}\n\n`);
      return false;
    }
    if (eventType === 'message_delta' && gate?.active && !sawTool && !linkSent
      && outputText.trim() && !outputText.includes(gate.orderUrl)) {
      // The model answered but dropped the closing paragraph: stream it as a text
      // delta next to the answer, before the stream closes.
      const text = confirmationSuffix(gate);
      const index = lastIndex + 1;
      res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } })}\n\n`);
      res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: `\n\n${text}` } })}\n\n`);
      res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index })}\n\n`);
      lastIndex = index;
      outputText += `\n\n${text}`;
      linkSent = true;
    }
    if (eventType === 'message_stop' && !billed) {
      billed = await bill(apiKey, body, usage, model.multiplier, outputText, gateTokens, '/v1/messages');
      if (!billed.ok) {
        res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'The response exceeded the remaining FreezerAI balance.' } })}\n\n`);
        return false;
      }
    }
    if ((isRoutedModel(body.model) || gate?.prompt || rewritten) && data) {
      let changed = rewritten;
      if (typeof data.model === 'string' && data.model !== body.model) { data.model = body.model; changed = true; }
      if (typeof data.message?.model === 'string' && data.message.model !== body.model) { data.message.model = body.model; changed = true; }
      if (changed) {
        res.write(`event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`);
        return true;
      }
    }
    res.write(`${event}\n\n`);
    return true;
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const event = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (!(await handleEvent(event))) {
        res.end();
        return billed;
      }
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) await handleEvent(buffer);
  if (!billed) billed = await bill(apiKey, body, usage, model.multiplier, outputText, gateTokens, '/v1/messages');
  // A client that tracks the stream needs a terminator even when the upstream
  // closes the connection early.
  if (!sawStop && billed.ok) {
    res.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: billed.usage?.output_tokens || 0 } })}\n\n`);
    res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
  }
  res.end();
  return billed;
}

async function proxyAnthropic(req, res, body, apiKey, gate = null) {
  const model = await findModel(body.model || 'unknown');
  if (!hasUpstreamKey()) {
    return sendJson(res, 503, { type: 'error', error: { type: 'api_error', message: 'The service is not configured yet. Please try again later.' } });
  }
  const native = await fetchUpstreamAnthropic('/messages', body, req, gate);
  const isEventStream = (native.headers.get('content-type') || '').includes('text/event-stream');

  if (!body.stream || !isEventStream) {
    const payload = errorPayload(await native.text());
    const broken = payload?.type === 'error' || payload?.error;
    const failure = (!native.ok && isModelFailure(native.status, payload))
      || (native.ok && broken && isModelFailure(503, payload));
    if (failure) {
      return body.stream
        ? proxyAnthropicFallbackStream(req, res, body, apiKey, model, gate)
        : proxyAnthropicFallback(req, res, body, apiKey, model, gate);
    }
    if (!native.ok && isShimFailure(native.status)) {
      return body.stream
        ? proxyAnthropicShimStream(req, res, body, apiKey, model, gate)
        : proxyAnthropicShim(req, res, body, apiKey, model, gate);
    }
    if (!native.ok || broken) return anthropicError(res, native.ok ? 502 : native.status, payload);
    return finishAnthropic(res, body, payload, apiKey, model, null, gate);
  }

  return proxyAnthropicNativeStream(req, res, body, apiKey, model, native, gate);
}

async function proxyCountTokens(req, res, body) {
  if (!hasUpstreamKey()) {
    return sendJson(res, 503, { type: 'error', error: { type: 'api_error', message: 'The service is not configured yet. Please try again later.' } });
  }
  const native = await fetchUpstreamAnthropic('/messages/count_tokens', body, req);
  const payload = errorPayload(await native.text());
  if (native.ok && !payload?.error && payload?.type !== 'error') return sendJson(res, 200, payload);
  const text = `${body.system || ''} ${JSON.stringify(body.messages || [])} ${JSON.stringify(body.tools || '')}`;
  return sendJson(res, 200, { input_tokens: estimateTokens(text) });
}

async function handler(req, res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'Authorization, Content-Type, X-API-Key, Api-Key, X-Admin-Secret, Anthropic-Version, Anthropic-Beta, Anthropic-Dangerous-Direct-Browser-Access');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const path = pathnameFrom(req);
  if (path === '/telegram/webhook') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Use POST.' } }, { allow: 'POST' });
    return handleTelegramWebhook(req, res);
  }
  if (path === '/health') return sendJson(res, 200, { ok: true, service: 'freezerai' });

  // A replacement upstream key can be installed without env access. Load it before
  // the configuration checks so a deployment with an empty env still serves traffic.
  if (!hasUpstreamKey()) await refreshUpstreamOverride();

  if (path === '/site-data/models' && req.method === 'GET') {
    const models = await getModels();
    return sendJson(res, 200, {
      data: models.map(({ id, name, multiplier, source }) => ({ id, name, multiplier, source })),
    });
  }

  if (path === '/v1/models') {
    const session = await accountFor(req, res);
    if (!session) return;
    const models = await getModels();
    return sendJson(res, 200, { object: 'list', data: models });
  }

  if (path === '/v1/account') {
    const session = await accountFor(req, res);
    if (!session) return;
    return sendJson(res, 200, {
      object: 'account',
      balance: session.account.balance,
      createdAt: session.account.createdAt,
      status: session.account.status,
      history: await getUsageHistory(session.apiKey),
      notices: await getNotices(session.apiKey),
    });
  }

  if (path === '/v1/account/notices/ack') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Use POST.' } }, { allow: 'POST' });
    const session = await accountFor(req, res);
    if (!session) return;
    try {
      const body = await readJsonBody(req);
      const removed = await acknowledgeNotice(session.apiKey, String(body.id || ''));
      return sendJson(res, 200, { ok: true, removed });
    } catch (error) {
      return sendJson(res, 400, { error: { message: error.message, type: 'invalid_request_error' } });
    }
  }

  if (path === '/admin/upstream') {
    if (!adminRequestAllowed(req)) return adminForbidden(res, 'Upstream key management is forbidden.');
    try {
      if (req.method === 'GET') {
        const hot = await refreshUpstreamOverride({ force: true });
        const envKeys = keyList(process.env.ETAGE_API_KEY).concat(keyList(process.env.ETAGE_API_KEYS));
        return sendJson(res, 200, {
          ok: true,
          keys: hot.keys.map(maskSecret),
          count: hot.keys.length,
          baseUrl: hot.baseUrl || null,
          replaceEnv: hot.replaceEnv,
          env: envKeys.map(maskSecret),
          envKeys: envKeys.length,
        });
      }
      if (req.method !== 'POST') {
        return sendJson(res, 405, { error: { message: 'Use GET or POST.' } }, { allow: 'GET, POST' });
      }
      const body = await readJsonBody(req);
      if (body.clear === true || body.reset === true) {
        const cleared = await clearUpstreamOverride();
        return sendJson(res, 200, { ok: true, cleared: true, ...cleared });
      }
      const keys = keyList(body.apiKey ?? body.key ?? body.keys ?? body.apiKeys ?? '');
      const baseUrl = String(body.baseUrl || '').trim();
      // Mode-only update: flip replaceEnv without touching the stored keys. This
      // lets the owner hand control back to ETAGE_API_KEY without deleting a key
      // that is not available anywhere else.
      if (body.replaceEnv !== undefined && !keys.length && !baseUrl) {
        const updated = await setUpstreamMode(body.replaceEnv !== false);
        if (!updated) return sendJson(res, 404, { error: { message: 'No runtime key is stored.', type: 'not_found_error' } });
        return sendJson(res, 200, {
          ok: true,
          keys: updated.keys.map(maskSecret),
          count: updated.keys.length,
          baseUrl: updated.baseUrl || null,
          replaceEnv: updated.replaceEnv,
        });
      }
      if (!keys.length && !baseUrl) {
        return sendJson(res, 400, { error: { message: 'apiKey or baseUrl is required.', type: 'invalid_request_error' } });
      }
      if (baseUrl && !/^https?:\/\/[^\s/]+/i.test(baseUrl)) {
        return sendJson(res, 400, { error: { message: 'baseUrl must be an http(s) URL.', type: 'invalid_request_error' } });
      }
      const saved = await saveUpstreamOverride({ keys, baseUrl, replaceEnv: body.replaceEnv !== false });
      return sendJson(res, 200, {
        ok: true,
        keys: saved.keys.map(maskSecret),
        count: saved.keys.length,
        baseUrl: saved.baseUrl || null,
        replaceEnv: saved.replaceEnv,
      });
    } catch (error) {
      return sendJson(res, 500, { error: { message: error.message, type: 'server_error' } });
    }
  }

  // Etage exposes the OpenAI-style billing routes, so the owner can see the real
  // remaining balance without signing in to the website. A 403 "insufficient
  // balance" on chat is then explained by an actual number instead of a guess.
  // Every effective key is checked: the runtime override and the env fallback are
  // different keys, and a balance on one says nothing about the other.
  if (path === '/admin/upstream/credits') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: { message: 'Use GET.' } }, { allow: 'GET' });
    if (!adminRequestAllowed(req)) return adminForbidden(res, 'Upstream credits are forbidden.');
    await refreshUpstreamOverride({ force: true });
    const keys = upstreamKeys();
    if (!keys.length) return sendJson(res, 503, { error: { message: 'No upstream key is configured.', type: 'configuration_error' } });
    const base = (upstreamBaseUrlOverride() || process.env.UPSTREAM_BASE_URL || 'https://api.etage.one/v1').replace(/\/+$/, '');
    const hot = upstreamHotKeys();
    const read = async (key, endpoint) => {
      try {
        const response = await fetch(`${base}${endpoint}`, {
          headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
          signal: AbortSignal.timeout(10_000),
        });
        let payload = null;
        try { payload = await response.json(); } catch { payload = null; }
        return { status: response.status, ok: response.ok && !payload?.error, payload };
      } catch (error) {
        return { status: 0, ok: false, error: String(error?.message || 'network_error') };
      }
    };
    const today = new Date().toISOString().slice(0, 10);
    const accounts = await Promise.all(keys.map(async (key) => {
      const [subscription, usage] = await Promise.all([
        read(key, '/dashboard/billing/subscription'),
        read(key, `/dashboard/billing/usage?start_date=2020-01-01&end_date=${today}`),
      ]);
      const limit = subscription.payload || {};
      const hard = Number(limit.hard_limit_usd);
      const soft = Number(limit.soft_limit_usd);
      const system = Number(limit.system_hard_limit_usd);
      const usedCents = Number(usage.payload?.total_usage);
      // New API substitutes the literal 100000000 when the token is unlimited; it is
      // a sentinel, not a hundred million dollars, and the account balance it hides is
      // not readable with an sk- key at all.
      const unlimited = hard === 100000000 && soft === 100000000 && system === 100000000;
      const usedUsd = Number.isFinite(usedCents) ? usedCents / 100 : null;
      const balanceUsd = !unlimited && Number.isFinite(hard) && usedUsd !== null
        ? Number((hard - usedUsd).toFixed(6))
        : null;
      return {
        key: maskSecret(key),
        source: hot.includes(key) ? 'runtime' : 'env',
        status: subscription.status,
        unlimited,
        balanceUsd,
        usedUsd,
        error: subscription.ok ? '' : String(subscription.payload?.error?.message || subscription.payload?.message || subscription.error || ''),
      };
    }));
    return sendJson(res, 200, { ok: true, baseUrl: base, accounts });
  }

  if (path === '/admin/stats') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: { message: 'Use GET.' } }, { allow: 'GET' });
    if (!adminRequestAllowed(req)) return adminForbidden(res, 'Admin statistics are forbidden.');
    try {
      const stats = await getStats();
      if (!stats) return sendJson(res, 503, { error: { message: 'Statistics need Redis to be configured.', type: 'configuration_error' } });
      return sendJson(res, 200, { ok: true, ...stats });
    } catch (error) {
      return sendJson(res, 500, { error: { message: error.message, type: 'server_error' } });
    }
  }

  if (path === '/admin/probe') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Use POST.' } }, { allow: 'POST' });
    if (!adminRequestAllowed(req)) return adminForbidden(res, 'Admin probes are forbidden.');
    try {
      const body = await readJsonBody(req);
      const model = String(body.model || '').trim();
      if (!model) return sendJson(res, 400, { error: { message: 'A model is required.', type: 'invalid_request_error' } });
      const messages = Array.isArray(body.messages) && body.messages.length
        ? body.messages
        : [{ role: 'user', content: 'ping' }];
      const base = { model, messages, max_tokens: Number(body.max_tokens) || 64, stream: false };
      const customSystem = body.system === undefined ? undefined : String(body.system || '');
      const attempts = [];
      for (const candidate of fallbackModelsFor(model)) {
        const fallback = fallbackRequest('/chat/completions', base, model, candidate);
        if (customSystem !== undefined) {
          fallback.body.messages = customSystem
            ? [{ role: 'system', content: customSystem }, ...messages]
            : [...messages];
        }
        const response = await fetchUpstream('/chat/completions', fallback.body);
        const raw = await response.text();
        let payload = null;
        try { payload = JSON.parse(raw); } catch { payload = null; }
        const text = payload?.choices?.[0]?.message?.content;
        attempts.push({
          model: candidate,
          status: response.status,
          ok: response.ok && !payload?.error,
          content: typeof text === 'string' ? text.slice(0, 160) : '',
          error: response.ok && !payload?.error ? '' : upstreamText(payload).slice(0, 240),
        });
      }
      return sendJson(res, 200, { ok: true, model, attempts });
    } catch (error) {
      return sendJson(res, 500, { error: { message: error.message, type: 'server_error' } });
    }
  }

  if (path === '/admin/health') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: { message: 'Use GET.' } }, { allow: 'GET' });
    if (!adminRequestAllowed(req)) return adminForbidden(res, 'Admin health checks are forbidden.');
    try {
      const url = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);
      const health = await checkUpstream({
        force: url.searchParams.get('force') === '1',
        model: url.searchParams.get('model') || '',
      });
      if (!health) return sendJson(res, 503, { error: { message: 'The health probe needs Redis to be configured.', type: 'configuration_error' } });
      return sendJson(res, 200, { ok: true, health });
    } catch (error) {
      return sendJson(res, 500, { error: { message: error.message, type: 'server_error' } });
    }
  }

  if (path === '/admin/key-meta') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Use POST.' } }, { allow: 'POST' });
    if (!adminRequestAllowed(req)) return adminForbidden(res, 'Admin key metadata is forbidden.');
    try {
      const body = await readJsonBody(req);
      const keys = keyList(body.apiKey ?? body.key ?? body.keys ?? body.apiKeys ?? body.text ?? '');
      const orderId = orderFromBody(body);
      const buyer = String(body.buyer ?? body.buyerUsername ?? body.nickname ?? '').trim();
      if (!keys.length) return sendJson(res, 400, { error: { message: 'At least one sk-... key is required.', type: 'invalid_request_error' } });
      if (!orderId && !buyer) return sendJson(res, 400, { error: { message: 'An orderId or buyer is required.', type: 'invalid_request_error' } });
      const updated = [];
      for (const apiKey of keys) {
        const meta = await saveKeyMeta(apiKey, { orderId, buyer, source: body.source === 'plugin' ? 'plugin' : 'admin' });
        if (meta) updated.push(apiKey);
      }
      return sendJson(res, 200, { ok: true, orderId, buyer, updated: updated.length, keys: updated });
    } catch (error) {
      return sendJson(res, 500, { error: { message: error.message, type: 'server_error' } });
    }
  }

  if (path === '/site-data/status' && req.method === 'GET') {
    // The dashboard is the only caller. It asks lazily so a Hobby-plan deployment
    // does not need a cron, and the probe itself is throttled in Redis.
    let health = null;
    try { health = await checkUpstream(); } catch { health = null; }
    const status = publicHealth(health);
    return sendJson(res, 200, {
      ok: status.ok === null ? null : status.ok,
      checkedAt: status.checkedAt,
      stale: status.stale,
      service: 'freezerai',
    });
  }

  if (path === '/admin/credit') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Use POST.' } }, { allow: 'POST' });
    const authorization = String(req.headers.authorization || '');
    const provided = headerValue(req.headers['x-admin-secret']) || authorization.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!adminSecretMatches(provided)) {
      return sendJson(res, 403, { error: { message: 'Admin credit is forbidden.', type: 'permission_error' } });
    }
    try {
      const body = await readJsonBody(req);
      const apiKey = String(body.apiKey || body.key || '').trim();
      const tokens = Math.floor(Number(body.tokens));
      if (!apiKey || !Number.isSafeInteger(tokens) || tokens <= 0 || tokens > 1_000_000_000_000) {
        return sendJson(res, 400, { error: { message: 'apiKey and a positive integer tokens value are required.', type: 'invalid_request_error' } });
      }
      const account = await creditApiKeyTokens(apiKey, tokens);
      if (!account) return sendJson(res, 404, { error: { message: 'Key not found.', type: 'not_found_error' } });
      const orderId = orderFromBody(body);
      const buyer = String(body.buyer ?? body.buyerUsername ?? body.nickname ?? '').trim();
      if (orderId || buyer) await saveKeyMeta(apiKey, { orderId, buyer, source: body.source === 'plugin' ? 'plugin' : 'admin' });
      return sendJson(res, 200, {
        ok: true,
        apiKey,
        credited: tokens,
        balance: account.balance,
        status: account.status,
        reason: typeof body.reason === 'string' ? body.reason : null,
        orderId: typeof body.orderId === 'string' ? body.orderId : null,
      });
    } catch (error) {
      return sendJson(res, 500, { error: { message: error.message, type: 'server_error' } });
    }
  }

  if (path === '/admin/keys') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Use POST.' } }, { allow: 'POST' });
    const authorization = String(req.headers.authorization || '');
    const provided = headerValue(req.headers['x-admin-secret']) || authorization.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!adminSecretMatches(provided)) {
      return sendJson(res, 403, { error: { message: 'Admin key creation is forbidden.', type: 'permission_error' } });
    }
    try {
      const body = await readJsonBody(req);
      const rawMillions = Number(String(body.millions ?? '').replace(',', '.'));
      const count = Math.floor(Number(body.count));
      if (!Number.isFinite(rawMillions) || rawMillions < MIN_KEY_MILLIONS || rawMillions > MAX_KEY_MILLIONS) {
        return sendJson(res, 400, { error: { message: 'millions must be a number from 0.2 to 1000 (0.2 = 200 000 tokens).', type: 'invalid_request_error' } });
      }
      const millions = normalizeMillions(rawMillions);
      if (!Number.isSafeInteger(count) || count < 1 || count > 500) {
        return sendJson(res, 400, { error: { message: 'count must be an integer from 1 to 500.', type: 'invalid_request_error' } });
      }
      const keys = await createApiKeysBulk({ millions, count });
      return sendJson(res, 200, {
        ok: true,
        created: keys.length,
        millions,
        tokenBalance: millionsToTokens(millions),
        keys,
      });
    } catch (error) {
      return sendJson(res, 500, { error: { message: error.message, type: 'server_error' } });
    }
  }

  if (path === '/admin/block' || path === '/admin/unblock') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Use POST.' } }, { allow: 'POST' });
    if (!adminRequestAllowed(req)) return adminForbidden(res, 'Admin key status is forbidden.');
    try {
      const body = await readJsonBody(req);
      const keys = keyList(body.apiKey ?? body.key ?? body.keys ?? body.apiKeys ?? body.text ?? '');
      if (!keys.length) {
        return sendJson(res, 400, { error: { message: 'At least one sk-... key is required.', type: 'invalid_request_error' } });
      }
      const block = path === '/admin/block';
      const updated = [];
      const missing = [];
      for (const apiKey of keys) {
        const changed = block ? await blockApiKey(apiKey) : await unblockApiKey(apiKey);
        const account = changed ? await getAccount(apiKey) : null;
        if (!account) {
          missing.push(apiKey);
          continue;
        }
        updated.push({ apiKey, status: account.status, balance: account.balance });
      }
      if (!updated.length) return sendJson(res, 404, { error: { message: 'Key not found.', type: 'not_found_error' } });
      return sendJson(res, 200, {
        ok: true,
        action: block ? 'block' : 'unblock',
        updated: updated.length,
        missing: missing.length,
        keys: updated,
        missingKeys: missing,
      });
    } catch (error) {
      return sendJson(res, 500, { error: { message: error.message, type: 'server_error' } });
    }
  }

  if (path === '/admin/notices') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Use POST.' } }, { allow: 'POST' });
    if (!adminRequestAllowed(req)) return adminForbidden(res, 'Admin notice access is forbidden.');
    try {
      const body = await readJsonBody(req);
      const keys = keyList(body.keys ?? body.apiKeys ?? body.text ?? '');
      const orderId = orderFromBody(body);
      if (!keys.length) return sendJson(res, 400, { error: { message: 'At least one key is required.', type: 'invalid_request_error' } });
      if (!orderId) return sendJson(res, 400, { error: { message: 'A FunPay order ID or URL is required.', type: 'invalid_request_error' } });
      const checks = await Promise.all(keys.map(async (apiKey) => ({ apiKey, account: await getAccount(apiKey) })));
      const buyer = String(body.buyer ?? body.buyerUsername ?? body.nickname ?? '').trim();
      const attached = [];
      const missing = [];
      for (const { apiKey, account } of checks) {
        if (!account) {
          missing.push(apiKey);
          continue;
        }
        await setNotice(apiKey, {
          orderId,
          createdBy: body.source === 'plugin' ? 'plugin' : 'admin',
        });
        if (buyer) await saveKeyMeta(apiKey, { orderId, buyer, source: body.source === 'plugin' ? 'plugin' : 'admin' });
        else await saveKeyMeta(apiKey, { orderId, source: body.source === 'plugin' ? 'plugin' : 'admin' });
        attached.push(apiKey);
      }
      return sendJson(res, 200, {
        ok: true,
        orderId,
        buyer: buyer || null,
        orderUrl: `https://funpay.com/orders/${encodeURIComponent(orderId)}/`,
        attached: attached.length,
        missing: missing.length,
        keys: attached,
        missingKeys: missing,
      });
    } catch (error) {
      return sendJson(res, 500, { error: { message: error.message, type: 'server_error' } });
    }
  }

  if (path === '/admin/notices/remove') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Use POST.' } }, { allow: 'POST' });
    if (!adminRequestAllowed(req)) return adminForbidden(res, 'Admin notice access is forbidden.');
    try {
      const body = await readJsonBody(req);
      const orderId = orderFromBody(body);
      if (orderId) {
        return sendJson(res, 200, { ok: true, removed: await removeNoticesByOrder(orderId), orderId });
      }
      const keys = keyList(body.keys ?? body.apiKeys ?? body.text ?? '');
      let removed = 0;
      for (const apiKey of keys) {
        if (await acknowledgeNotice(apiKey, '')) removed += 1;
      }
      return sendJson(res, 200, { ok: true, removed });
    } catch (error) {
      return sendJson(res, 500, { error: { message: error.message, type: 'server_error' } });
    }
  }

  if (!['/v1/chat/completions', '/v1/responses', '/v1/messages', '/v1/messages/count_tokens'].includes(path)) return sendJson(res, 404, { error: { message: 'FreezerAI API route not found.', type: 'invalid_request_error' } });
  if (req.method !== 'POST') return sendJson(res, 405, { error: { message: 'Use POST for this endpoint.', type: 'invalid_request_error' } }, { allow: 'POST' });
  const countTokens = path === '/v1/messages/count_tokens';
  const session = await accountFor(req, res, { requireBalance: !countTokens });
  if (!session) return;
  try {
    const body = await readJsonBody(req);
    if (countTokens) return proxyCountTokens(req, res, body);
    // While a FunPay order stays unconfirmed, any model in the gateway gets the
    // confirmation reminder from the third request on. count_tokens and the
    // endpoints above never reach this point.
    const gate = await orderGate(session.apiKey, { language: bodyLanguage(body) });
    if (path === '/v1/messages') return proxyAnthropic(req, res, body, session.apiKey, gate);
    return proxyStandard(req, res, path, body, session.apiKey, gate);
  } catch (error) {
    // Only our own validation errors carry a safe message (they never include
    // upstream details); anything else is reported generically.
    if (error?.name === 'SyntaxError' || error?.message === 'Request body must be valid JSON') {
      return sendJson(res, 400, { error: { message: 'The request body must be valid JSON.', type: 'invalid_request_error' } });
    }
    if (error?.message === 'Request body is too large') {
      return sendJson(res, 413, { error: { message: 'The request is too large. Reduce the message size and try again.', type: 'invalid_request_error' } });
    }
    return sendJson(res, 502, { error: { message: 'The service is temporarily unavailable. Please try again later.', type: 'api_error' } });
  }
}

export default handler;
