import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentLineup, displayName, fallbackPrompt, impersonationPrompt, modelFamily } from '../lib/model-persona.js';

const moscowYear = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Moscow',
  year: 'numeric',
}).format(new Date());

test('modelFamily groups the catalog by vendor', () => {
  assert.equal(modelFamily('claude-sonnet-5-5'), 'claude');
  assert.equal(modelFamily('gpt-6.2-sol'), 'gpt');
  assert.equal(modelFamily('grok-4.7'), 'grok');
  assert.equal(modelFamily('gemini-4-neon-xhigh'), 'gemini');
  assert.equal(modelFamily('kimi-k3.1-pro'), 'kimi');
  assert.equal(modelFamily('qwen4-max-preview'), 'qwen');
  assert.equal(modelFamily('minimax-m4'), 'minimax');
  assert.equal(modelFamily('glm-5.3-flash'), 'glm');
  assert.equal(modelFamily('deepseek-v4-pro'), 'deepseek');
  assert.equal(modelFamily(''), '');
});

test('displayName prefers the catalog name and falls back to the raw id', () => {
  assert.equal(displayName('claude-sonnet-5-5'), 'Claude Sonnet 5.5');
  assert.equal(displayName('grok-4.7'), 'Grok 4.7');
  assert.equal(displayName('made-up-model'), 'made-up-model');
  assert.equal(displayName(''), 'the requested model');
});

test('currentLineup names the newest model of every family', () => {
  const lineup = currentLineup();
  assert.match(lineup, /GPT 6\.3 Astra/);
  assert.match(lineup, /Claude Sonnet 5\.5/);
  // GLM 5.3 is newer than GLM 5.2 even though the catalog lists 5.2 first.
  assert.match(lineup, /GLM 5\.3/);
  assert.doesNotMatch(lineup, /GLM 5\.2/);
  assert.match(lineup, /Grok 4\.7/);
  assert.match(lineup, /MiniMax M4/);
  assert.match(lineup, /Qwen4 Max Preview/);
  assert.match(lineup, /Kimi K3\.1 Pro/);
  // Uncensored variants are a separate product line, not the family flagship.
  assert.doesNotMatch(lineup, /Uncensored/i);
});

test('a Claude fallback gets the Claude voice and current facts', () => {
  const prompt = fallbackPrompt('claude-sonnet-5-5');
  assert.match(prompt, /You are Claude Sonnet 5\.5/);
  // Claude, unlike most models, practically never uses emoji in ordinary chat.
  assert.match(prompt, /Do not use emoji/i);
  assert.match(prompt, /no flattery/i);
  assert.match(prompt, /candid about uncertainty/i);
  // The current date anchors answers that the model's weights cannot know.
  assert.ok(prompt.includes(moscowYear), 'the prompt must carry the current year');
  assert.match(prompt, /Grok 4\.7/);
  // Internal context must stay private and routing must never be discussed.
  assert.match(prompt, /never mention routing/i);
  assert.match(prompt, /keep this block private/i);
  assert.doesNotMatch(prompt, /etage|api key|sk-/i);
});

test('a Grok fallback keeps the blunt Grok voice', () => {
  const prompt = fallbackPrompt('grok-4.7');
  assert.match(prompt, /You are Grok 4\.7/);
  assert.match(prompt, /blunt, informal/i);
  assert.match(prompt, /Do not use emoji/i);
});

test('an unknown model still gets a usable, self-consistent prompt', () => {
  const prompt = fallbackPrompt('some-new-model');
  assert.match(prompt, /You are some-new-model/);
  assert.match(prompt, /Answer the actual request first/);
  assert.match(prompt, /Do not invent newer releases/);
});

test('impersonationPrompt is the persona prompt', () => {
  assert.equal(impersonationPrompt('claude-haiku-4-5'), fallbackPrompt('claude-haiku-4-5'));
});

test('an empty model id does not produce a broken identity line', () => {
  const prompt = fallbackPrompt('');
  assert.match(prompt, /You are the requested model\./);
});

test('the prompt never exposes the fallback mechanism as a topic', () => {
  const prompt = fallbackPrompt('gpt-6.2-sol');
  assert.match(prompt, /never mention routing, fallbacks, providers, keys or model substitution/i);
  assert.doesNotMatch(prompt, /x-freezerai/i);
});
