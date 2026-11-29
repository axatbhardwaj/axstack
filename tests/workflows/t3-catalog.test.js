import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { executable, modeSupported, offered } from '../../skills/axstack/scripts/t3-catalog.js';

// Saved io orchestrator_capabilities from T3 0.1.13 (Claude/Codex omit runtimeModes).
const io = JSON.parse(readFileSync(`${import.meta.dir}/fixtures/t3-0.1.13-io-capabilities.json`, 'utf8'));
const provider = (id) => io.providers.find((p) => p.providerInstanceId === id);

test.each([
  ['0.1.13 omission keeps the requested mode for any driver', { driverKind: 'opencode' }, '0.1.13', true],
  ['0.1.13 empty list is the same as omission', { driverKind: 'claudeAgent', runtimeModes: [] }, '0.1.13', true],
  ['0.1.5 omission is proven only for Codex and Claude', { driverKind: 'codex' }, '0.1.5', true],
  ['0.1.5 omission for another driver is unproven', { driverKind: 'antigravity' }, '0.1.5', false],
  ['an unverified version leaves omission unproven', { driverKind: 'codex' }, '0.1.12', false],
  ['a missing version leaves omission unproven', { driverKind: 'codex' }, undefined, false],
  ['an advertised list must contain the mode', { driverKind: 'grok', runtimeModes: ['approval-required', 'auto'] }, '0.1.13', false],
  ['an advertised list containing the mode passes', { driverKind: 'grok', runtimeModes: ['full-access'] }, '0.1.5', true],
])('%s', (_, p, version, expected) => {
  expect(modeSupported(p, 'full-access', version)).toBe(expected);
});

test('the genuine io catalog executes Claude and Codex at 0.1.13 only through the verified omission rule', () => {
  expect(executable(io, 'claudeAgent', 'full-access', '0.1.13')).toBe(provider('claudeAgent'));
  expect(executable(io, 'codex', 'full-access', '0.1.13')).toBe(provider('codex'));
  expect(executable(io, 'claudeAgent', 'full-access', '0.1.12')).toBeNull();
});

test.each(['grok', 'cursor', 'kiro'])('disabled %s with constraints is never executable', (id) => {
  expect(executable(io, id, 'full-access', '0.1.13')).toBeNull();
});

test.each([
  ['Opus High author', { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' } }, true],
  ['Sol High reviewer', { providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: { reasoningEffort: 'high' } }, true],
  ['Astra High with a service tier', { providerInstanceId: 'codex', model: 'gpt-6.2-astra', options: { reasoningEffort: 'high', serviceTier: 'default' } }, true],
  ['a boolean option', { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { ultracode: false } }, true],
  ['Neon Medium', { providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: { thought_level: 'medium' } }, true],
  ['an unadvertised Opus effort', { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'ultra' } }, false],
  ['an unadvertised Codex effort', { providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: { reasoningEffort: 'ultrathink' } }, false],
  ['an unknown option id', { providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: { effort: 'high' } }, false],
  ['a model on a disabled instance', { providerInstanceId: 'grok', model: 'gpt-6.2-astra', options: { reasoningEffort: 'high' } }, false],
  ['an absent model', { providerInstanceId: 'codex', model: 'gpt-9', options: {} }, false],
])('%s is offered: %p', (_, pin, expected) => {
  expect(!!offered(io, { ...pin, runtimeMode: 'full-access' }, '0.1.13')).toBe(expected);
});
