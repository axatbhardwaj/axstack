// FLP-1 (PR-11, #788): the four shipped mixed Antigravity Claude seats plan as their primary binding on
// the live io 0.1.13 catalog, admit one claudeAgent hop only under a test quota signature, and hold
// under the production Branch B signatures. axstack-explore-execution and the other presets stay put.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { evaluateFailover, QUOTA_SIGNATURES } from '../../../skills/axstack/scripts/dispatch-plan.js';
import { resolveModel } from '../../../skills/axstack/scripts/resolve-models.js';
import { report, repoFailover, SIGNATURES, states, TERM_CODES } from './failover-fixture.js';
import { ioCatalogText, ioSetup, planned } from './io-fixture.js';

const preset = (name) => JSON.parse(readFileSync(`${import.meta.dir}/../../../profiles/presets/${name}.json`, 'utf8'));
const shipped = (name, id) => preset(name).roles.find((role) => role.id === id);
const FLIPPED = [
  ['axstack-research-requirements', 'claude-sonnet-5-5', 'high'],
  ['axstack-research-code', 'claude-sonnet-5-5', 'high'],
  ['axstack-research-web', 'claude-sonnet-5-5', 'high'],
  ['axstack-explainer', 'claude-opus-5-5', 'medium'],
];

test.each(FLIPPED)('shipped mixed %s pins Antigravity %s at %s with a claude failover', (id, model, effort) => {
  const { name: _n, notes, ...row } = shipped('mixed', id);
  expect(row).toEqual({ id, provider: 'antigravity', model, modeId: 'full-access', thinkingOptionId: effort,
    failover: 'claude' });
  expect(notes).toContain(model);
});

test.each(FLIPPED)('shipped mixed %s plans antigravity %s at thought_level %s on the io catalog', (id, model, effort) => {
  const plan = planned(ioSetup().run(id, 'task'));
  expect(plan.target).toEqual({ providerInstanceId: 'antigravity', model,
    options: [{ id: 'thought_level', value: effort }] });
  expect(plan.runtimeMode).toBe('full-access');
});

// Repo failover facts over the shipped row, retargeted to its own model and effort.
function shippedFailover(id, model, effort) {
  const f = repoFailover(id);
  f.replace(id, structuredClone(shipped('mixed', id)));
  const text = JSON.stringify(f.e).replaceAll('claude-sonnet-5-5', model)
    .replaceAll('{"id":"thought_level","value":"high"}', `{"id":"thought_level","value":"${effort}"}`);
  Object.assign(f.e, JSON.parse(text));
  const facts = () => {
    const catalog = JSON.parse(ioCatalogText);
    return { ...f.facts(), resolution: resolveModel(catalog, { provider: 'claude', model, effort, excluded: [] }) };
  };
  return { ...f, facts };
}

test.each(FLIPPED)('shipped mixed %s admits a claudeAgent %s hop at effort %s under a test signature', (id, model, effort) => {
  const result = evaluateFailover(shippedFailover(id, model, effort).facts(), { quotaSignatures: SIGNATURES });
  expect(result.terms.map((t) => [t.code, t.state])).toEqual(TERM_CODES.map((code) => [code, 'pass']));
  expect(result.target).toEqual({ providerInstanceId: 'claudeAgent', model, options: [{ id: 'effort', value: effort }] });
  expect(result.pool).toMatchObject({ requested: 'antigravity', effective: 'claudeAgent', reason: 'quota' });
});

test.each(FLIPPED)('shipped mixed %s holds failover under production Branch B signatures', (id, model, effort) => {
  expect(QUOTA_SIGNATURES).toEqual([]);
  const f = shippedFailover(id, model, effort);
  const result = evaluateFailover(f.facts());
  expect(states(result.terms)).toMatchObject({ 'role-failover': 'pass', 'exhaustion-class': 'unknown' });
  expect(result.target).toBeUndefined();
  expect(result.pool).toBeUndefined();
  const out = `${f.dir}/admission.json`;
  const cli = f.admit(['--out', out]);
  expect(cli.status, cli.error).toBe(2);
  const saved = report(out);
  expect(saved.target).toBeUndefined();
  expect(saved.pool).toBeUndefined();
  expect(states(saved.terms)['exhaustion-class']).toBe('unknown');
});

test('shipped mixed axstack-explore-execution stays claude/sonnet high with no failover', () => {
  const { name: _n, notes: _t, ...row } = shipped('mixed', 'axstack-explore-execution');
  expect(row).toEqual({ id: 'axstack-explore-execution', provider: 'claude', modeId: 'bypassPermissions',
    thinkingOptionId: 'high', modelClass: 'sonnet' });
  expect(planned(ioSetup().run('axstack-explore-execution', 'task')).target).toEqual({
    providerInstanceId: 'claudeAgent', model: 'claude-sonnet-5-5', options: [{ id: 'effort', value: 'high' }] });
});

test('claude-only and codex-only keep their native seats with no Antigravity pin or failover', () => {
  for (const name of ['claude-only', 'codex-only']) {
    const roles = preset(name).roles;
    expect(roles.filter((r) => r.provider === 'antigravity' || Object.hasOwn(r, 'failover')).map((r) => r.id)).toEqual([]);
  }
  const pick = (name, id) => {
    const { provider, modelClass, model, thinkingOptionId } = shipped(name, id);
    return [provider, modelClass, model, thinkingOptionId];
  };
  for (const id of ['axstack-research-requirements', 'axstack-research-code', 'axstack-research-web',
    'axstack-explore-execution']) {
    expect(pick('claude-only', id)).toEqual(['claude', 'sonnet', undefined, 'medium']);
  }
  expect(pick('claude-only', 'axstack-explainer')).toEqual(['claude', 'opus', 'claude-opus-5-5', 'medium']);
  expect(['requirements', 'code', 'web'].map((s) => pick('codex-only', `axstack-research-${s}`))).toEqual([
    ['codex', 'astra', undefined, 'medium'], ['codex', 'sol', undefined, 'high'], ['codex', 'sol', undefined, 'low']]);
  expect(pick('codex-only', 'axstack-explainer')).toEqual(['codex', 'sol', undefined, 'high']);
});
