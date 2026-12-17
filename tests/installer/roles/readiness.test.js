import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  V2_ROLE_IDS,
  assessInstalledRoleSnapshot,
  assessRoleReadiness,
  assertBundleRoles,
  installedRoleBytes,
} from '../../../src/roles.js';

const root = import.meta.dir.slice(0, -'/tests/installer/roles'.length);
const role = (id, model = 'gpt-6.3-astra', overrides = {}) => ({
  id,
  name: id,
  provider: 'codex',
  model,
  thinkingOptionId: 'high',
  ...overrides,
});

test('shipped mixed preset contains exactly the 7 quota roles plus axstack-council and is ready', () => {
  const payload = JSON.parse(readFileSync(`${root}/profiles/presets/mixed.json`, 'utf8'));
  expect(payload.version).toBe(1);
  expect(payload.roles.map((r) => r.id)).toEqual(V2_ROLE_IDS);
  expect(assessRoleReadiness(payload.roles, 'mixed')).toEqual({ ready: true, gaps: [] });
});

test('single-provider presets are rejected by readiness assessment', () => {
  const rows = [role('axstack-driver')];
  for (const retired of ['codex-only', 'claude-only', 'unknown']) {
    expect(() => assessRoleReadiness(rows, retired)).toThrow(/unknown preset|mixed/i);
  }
});

test('installed readiness reports missing v2 roles and unexpected legacy v1 roles', () => {
  const expectedRoles = [
    role('axstack-author', 'gpt-6.3-astra', { modelClass: 'astra' }),
    role('axstack-reviewer', 'claude-opus-5-5', { provider: 'claude', modelClass: 'opus' }),
    role('axstack-scout', 'claude-haiku-5-5', { provider: 'claude', modelClass: 'haiku', thinkingOptionId: 'medium' }),
  ];
  const installed = installedRoleBytes('mixed', [
    { id: 'axstack-diligence', name: 'Diligence', provider: 'claude', modelClass: 'sonnet', thinkingOptionId: 'high' },
    role('axstack-author', 'gpt-6.3-astra', { modelClass: 'astra' }),
  ]);

  const result = assessInstalledRoleSnapshot(installed, 'mixed', expectedRoles);
  expect(result.ready).toBe(false);
  expect(result.gaps).toContain('missing selected bundle role: axstack-reviewer');
  expect(result.gaps).toContain('missing selected bundle role: axstack-scout');
  expect(result.gaps).toContain('unexpected installed role: axstack-diligence');
});

test('readiness rejects retired v1 roles and non-v2 providers', () => {
  for (const legacyId of [
    'axstack-diligence',
    'axstack-reviewer-primary',
    'axstack-reviewer-secondary',
    'axstack-advisor-codex',
    'axstack-advisor-claude',
    'axstack-arena-judge-astra',
    'axstack-escalation-fable',
    'axstack-stream-driver',
    'axstack-ui-verifier',
    'axstack-auditor',
    'axstack-escalate',
    'axstack-research-x',
  ]) {
    expect(() => assertBundleRoles([role(legacyId)]), legacyId).toThrow(/legacy|unknown|v2 role/i);
    expect(assessRoleReadiness([role(legacyId)], 'mixed').ready, legacyId).toBe(false);
  }
});

test('readiness enforces cross-family author/reviewer independence and forbids Sol reviewer', () => {
  const author = role('axstack-author', 'gpt-6.3-astra', { modelClass: 'astra' });
  const opusRev = role('axstack-reviewer', 'claude-opus-5-5', { provider: 'claude', modelClass: 'opus' });
  const neonRev = role('axstack-reviewer', 'gemini-4-neon', { provider: 'antigravity', modeId: 'full-access' });
  const astraRev = role('axstack-reviewer', 'gpt-6.3-astra', { modelClass: 'astra' });
  const solRev = role('axstack-reviewer', 'gpt-6.2-sol', { modelClass: 'sol' });

  expect(assessRoleReadiness([author, opusRev], 'mixed')).toEqual({ ready: true, gaps: [] });
  expect(assessRoleReadiness([author, neonRev], 'mixed')).toEqual({ ready: true, gaps: [] });
  expect(assessRoleReadiness([author, astraRev], 'mixed').gaps)
    .toContain('axstack-reviewer must use a distinct model family from axstack-author');
  expect(assessRoleReadiness([opusRev.provider === 'claude' ? { ...author, provider: 'claude', model: 'claude-opus-5-5', modelClass: 'opus' } : author, solRev], 'mixed').gaps)
    .toContain('axstack-reviewer may bind Sol only as axstack-author');
});

test('readiness scopes Sol to the author role and keeps Sonnet banned', () => {
  const solAuthor = role('axstack-author', 'gpt-6.2-sol', { modelClass: 'sol' });
  const opusRev = role('axstack-reviewer', 'claude-opus-5-5', { provider: 'claude', modelClass: 'opus' });
  expect(assessRoleReadiness([solAuthor, opusRev], 'mixed')).toEqual({ ready: true, gaps: [] });
  expect(assessRoleReadiness([role('axstack-author', null, { modelClass: 'sol' })], 'mixed').gaps)
    .not.toContain('axstack-author may bind Sol only as axstack-author');
  for (const id of ['axstack-owner', 'axstack-driver', 'axstack-reviewer', 'axstack-scout', 'axstack-verifier', 'axstack-sweeper']) {
    for (const sol of [role(id, 'gpt-6.2-sol', { modelClass: 'sol' }), role(id, null, { modelClass: 'sol' })]) {
      expect(assessRoleReadiness([sol], 'mixed').gaps, id).toContain(`${id} may bind Sol only as axstack-author`);
    }
  }
  // A Sol reviewer stays dependent on the Sol author's family, so that an alias cannot pass review independence.
  expect(assessRoleReadiness([solAuthor, role('axstack-reviewer', 'gpt-6.3-astra', { modelClass: 'astra' })], 'mixed').gaps)
    .toContain('axstack-reviewer must use a distinct model family from axstack-author');
  for (const id of ['axstack-author', 'axstack-reviewer']) {
    expect(assessRoleReadiness([role(id, 'claude-sonnet-5-5', { provider: 'claude', modelClass: 'sonnet' })], 'mixed').ready)
      .toBe(false);
  }
});

test('readiness enforces coding Neon high, verifier and scout Astra medium, and sweeper medium', () => {
  const neonCoding = role('axstack-author', 'gemini-4-neon', {
    provider: 'antigravity', modeId: 'full-access', thinkingOptionId: 'medium',
  });
  expect(assessRoleReadiness([neonCoding], 'mixed').gaps)
    .toContain('axstack-author must not bind gemini-4-neon below high');

  const ownerNeonMed = role('axstack-owner', 'gemini-4-neon', {
    provider: 'antigravity', modeId: 'full-access', thinkingOptionId: 'medium',
  });
  expect(assessRoleReadiness([ownerNeonMed], 'mixed').gaps)
    .toContain('axstack-owner must not bind gemini-4-neon below high');

  const sweeperNeonMed = role('axstack-sweeper', 'gemini-4-neon', {
    provider: 'antigravity', modeId: 'full-access', thinkingOptionId: 'medium',
  });
  expect(assessRoleReadiness([sweeperNeonMed], 'mixed')).toEqual({ ready: true, gaps: [] });

  const astraMedium = { modelClass: 'astra', modeId: 'full-access', thinkingOptionId: 'medium' };
  for (const id of ['axstack-verifier', 'axstack-scout']) {
    expect(assessRoleReadiness([role(id, 'gpt-6.3-astra', astraMedium)], 'mixed'), id)
      .toEqual({ ready: true, gaps: [] });
  }

  const verifierGap = 'axstack-verifier requires Codex Astra at medium effort';
  const scoutGap = 'axstack-scout requires Codex Astra at medium effort';
  for (const [id, gap] of [['axstack-verifier', verifierGap], ['axstack-scout', scoutGap]]) {
    for (const bad of [
      role(id, 'claude-opus-5-5', { provider: 'claude', modelClass: 'opus', thinkingOptionId: 'medium' }),
      role(id, 'gpt-6.2-sol', { modelClass: 'sol', thinkingOptionId: 'medium' }),
      role(id, 'gpt-6.2-sol', { modelClass: 'sol', thinkingOptionId: 'high' }),
      role(id, 'gpt-6.3-astra', { ...astraMedium, thinkingOptionId: 'high' }),
      role(id, 'gpt-6.3-astra', { ...astraMedium, thinkingOptionId: undefined }),
    ]) {
      expect(assessRoleReadiness([bad], 'mixed').gaps, `${id} ${bad.model} ${bad.thinkingOptionId}`).toContain(gap);
    }
  }
});

test('mixed readiness admits only plain Neon Antigravity with zero Claude failover', () => {
  const neon = (id, effort = 'high') => ({
    id, name: id, provider: 'antigravity', model: 'gemini-4-neon', modeId: 'full-access', thinkingOptionId: effort,
  });
  expect(assessRoleReadiness([neon('axstack-owner', 'high')], 'mixed')).toEqual({ ready: true, gaps: [] });
  expect(assessRoleReadiness([neon('axstack-sweeper', 'medium')], 'mixed')).toEqual({ ready: true, gaps: [] });
  for (const [change, reason] of [
    [{ model: 'gemini-pro-orchestrator-neon' }, /gemini-4-neon/],
    [{ model: 'claude-sonnet-5-5' }, /sonnet|gemini-4-neon/i],
    [{ model: 'claude-opus-5-5' }, /gemini-4-neon/],
    [{ model: null }, /gemini-4-neon/],
    [{ thinkingOptionId: 'low' }, /medium or high|effort/i],
    [{ thinkingOptionId: 'xhigh' }, /medium or high|effort/i],
    [{ thinkingOptionId: undefined }, /medium or high|effort/i],
    [{ modelClass: 'sol' }, /modelClass|model class/],
    [{ modeId: 'bypassPermissions' }, /full-access/],
    [{ modeId: undefined }, /full-access/],
    [{ failover: 'claude' }, /failover/],
  ]) {
    expect(() => assertBundleRoles([{ ...neon('axstack-owner'), ...change }]),
      JSON.stringify(change)).toThrow(reason);
  }
});

test('installed snapshot readiness holds tampered effort or banned models', () => {
  const expected = [role('axstack-verifier', 'gpt-6.3-astra', { modelClass: 'astra', thinkingOptionId: 'medium' })];
  expect(assessInstalledRoleSnapshot(installedRoleBytes('mixed', expected), 'mixed', expected).ready).toBe(true);
  for (const bad of [
    { ...expected[0], thinkingOptionId: 'xhigh' },
    { ...expected[0], thinkingOptionId: 'low' },
    { ...expected[0], provider: 'claude', modelClass: 'sonnet', model: 'claude-sonnet-5-5' },
  ]) {
    const bytes = installedRoleBytes('mixed', [bad]);
    const readback = assessInstalledRoleSnapshot(bytes, 'mixed', expected);
    expect(readback.ready).toBe(false);
    expect(readback.gaps.length).toBeGreaterThan(0);
  }
});

test('readiness checks provider family, role effort and class for every frontier binding', () => {
  const shipped = JSON.parse(readFileSync(`${root}/profiles/presets/mixed.json`, 'utf8')).roles;
  const swap = (id, change) => shipped.map((r) => (r.id === id ? { ...r, ...change } : r));
  for (const [roles, gap] of [
    [swap('axstack-reviewer', { model: 'claude-haiku-5-5', modelClass: 'haiku', thinkingOptionId: 'medium' }),
      'axstack-reviewer requires high effort'],
    [swap('axstack-reviewer', { thinkingOptionId: 'medium' }), 'axstack-reviewer requires high effort'],
    [swap('axstack-author', { thinkingOptionId: 'medium' }), 'axstack-author requires high effort except Astra medium'],
    [swap('axstack-author', { provider: 'claude', modelClass: undefined }),
      'invalid bundle roles: axstack-author model family does not match provider'],
    [swap('axstack-driver', { model: 'gpt-6.2-sol', modelClass: 'sol' }), 'axstack-driver may bind Sol only as axstack-author'],
    [swap('axstack-owner', { thinkingOptionId: 'medium' }), 'axstack-owner requires high effort'],
    [swap('axstack-driver', { thinkingOptionId: 'medium' }), 'axstack-driver requires high effort'],
  ]) {
    const result = assessRoleReadiness(roles.map((r) => JSON.parse(JSON.stringify(r))), 'mixed');
    expect(result.gaps, gap).toContain(gap);
  }
  // Supported bindings stay ready: complex Astra medium author, Haiku or Neon medium sweeper.
  for (const roles of [
    swap('axstack-author', { model: 'gpt-6.3-astra', modelClass: 'astra', thinkingOptionId: 'medium' }),
    swap('axstack-sweeper', { provider: 'claude', model: 'claude-haiku-5-5', modelClass: 'haiku', modeId: 'bypassPermissions' }),
    shipped,
  ]) {
    expect(assessRoleReadiness(roles, 'mixed')).toEqual({ ready: true, gaps: [] });
  }
  for (const [provider, model] of [['codex', 'claude-opus-5-5'], ['claude', 'gpt-6.3-astra'], ['codex', 'gemini-4-neon'],
    ['claude', 'grok-4']]) {
    expect(() => assertBundleRoles([role('axstack-driver', model, { provider })]), `${provider} ${model}`)
      .toThrow(/model family does not match provider/);
  }
});
