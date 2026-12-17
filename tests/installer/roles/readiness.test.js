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

// One exact binding per role entry, so that a known prefix, proxy or missing effort never passes.
test('readiness admits only the exact supported binding of each role', () => {
  const shipped = JSON.parse(readFileSync(`${root}/profiles/presets/mixed.json`, 'utf8')).roles;
  const pin = (id, provider, model, effort, extra = {}) => shipped.map((r) => {
    if (r.id !== id) return r;
    const { modelClass: _, ...rest } = r;
    return { ...rest, provider, model, thinkingOptionId: effort, ...extra };
  });
  const opusAuthor = (roles) => roles.map((r) => (r.id === 'axstack-author'
    ? { ...r, provider: 'claude', model: 'claude-opus-5-5', modelClass: 'opus', modeId: 'bypassPermissions' } : r));
  const gap = (id) => new RegExp(`^${id} requires a supported binding`);
  for (const [name, roles, id] of [
    ['unknown owner', pin('axstack-owner', 'codex', 'unknown', 'high'), 'axstack-owner'],
    ['unknown driver', pin('axstack-driver', 'codex', 'original', 'high'), 'axstack-driver'],
    ['Luna author', pin('axstack-author', 'codex', 'gpt-6-luna', 'high'), 'axstack-author'],
    ['proxy reviewer', pin('axstack-reviewer', 'claude', 'claude-proxy', 'high'), 'axstack-reviewer'],
    ['Luna reviewer', opusAuthor(pin('axstack-reviewer', 'codex', 'gpt-6-luna', 'high')), 'axstack-reviewer'],
    ['malformed Sol sweeper', pin('axstack-sweeper', 'codex', 'gpt-6.2-sol-bad', 'medium'), 'axstack-sweeper'],
    ['Haiku sweeper without effort', pin('axstack-sweeper', 'claude', 'claude-haiku-5-5', undefined), 'axstack-sweeper'],
    ['Opus scout', pin('axstack-scout', 'claude', 'claude-opus-5-5', 'medium'), 'axstack-scout'],
    ['Haiku driver', pin('axstack-driver', 'claude', 'claude-haiku-5-5', 'medium'), 'axstack-driver'],
    ['Opus 5.4 owner', pin('axstack-owner', 'claude', 'claude-opus-5-4', 'high'), 'axstack-owner'],
    ['Astra 6.2 driver', pin('axstack-driver', 'codex', 'gpt-6.2-astra', 'high'), 'axstack-driver'],
    ['Fable reviewer', pin('axstack-reviewer', 'claude', 'claude-fable-5-2', 'high'), 'axstack-reviewer'],
    ['Neon medium author', pin('axstack-author', 'antigravity', 'gemini-4-neon', 'medium'), 'axstack-author'],
    ['Sol medium author', pin('axstack-author', 'codex', 'gpt-6.2-sol', 'medium'), 'axstack-author'],
    ['Haiku high sweeper', pin('axstack-sweeper', 'claude', 'claude-haiku-5-5', 'high'), 'axstack-sweeper'],
    ['Fable council at medium', pin('axstack-council', 'claude', 'claude-fable-5-2', 'medium'), 'axstack-council'],
    ['Astra council', pin('axstack-council', 'codex', 'gpt-6.3-astra', 'high'), 'axstack-council'],
    ['class-only Haiku owner', pin('axstack-owner', 'claude', null, 'medium', { modelClass: 'haiku' }), 'axstack-owner'],
  ]) {
    const result = assessRoleReadiness(roles, 'mixed');
    expect(result.ready, name).toBe(false);
    expect(result.gaps.some((g) => gap(id).test(g)), `${name}: ${result.gaps.join('; ')}`).toBe(true);
  }
  // Valid mixed roles stay ready, including pins without a class and class-only rows.
  for (const [name, roles] of [
    ['shipped', shipped],
    ['Opus reviewer without class', pin('axstack-reviewer', 'claude', 'claude-opus-5-5', 'high')],
    ['Astra reviewer with Opus author', opusAuthor(pin('axstack-reviewer', 'codex', 'gpt-6.3-astra', 'high'))],
    ['Neon author', pin('axstack-author', 'antigravity', 'gemini-4-neon', 'high', { modeId: 'full-access' })],
    ['complex Astra author', pin('axstack-author', 'codex', 'gpt-6.3-astra', 'medium')],
    ['Opus owner', pin('axstack-owner', 'claude', 'claude-opus-5-5', 'high')],
    ['Opus driver', pin('axstack-driver', 'claude', 'claude-opus-5-5', 'high')],
    ['Opus sweeper', pin('axstack-sweeper', 'claude', 'claude-opus-5-5', 'medium')],
    ['Astra sweeper', pin('axstack-sweeper', 'codex', 'gpt-6.3-astra', 'medium')],
    ['Haiku sweeper', pin('axstack-sweeper', 'claude', 'claude-haiku-5-5', 'medium')],
    ['Opus council', pin('axstack-council', 'claude', 'claude-opus-5-5', 'high')],
    ['class-only Sol author', pin('axstack-author', 'codex', null, 'high', { modelClass: 'sol' })],
    ['class-only Astra scout', pin('axstack-scout', 'codex', undefined, 'medium', { modelClass: 'astra' })],
  ]) {
    expect(assessRoleReadiness(roles, 'mixed'), name).toEqual({ ready: true, gaps: [] });
  }
});

// Each Council seat binds its own lab exactly, so that Sol, a proxy or a wrong provider never takes a seat.
test('council seats and fallback admit only their exact lab bindings', () => {
  const shipped = JSON.parse(readFileSync(`${root}/profiles/presets/mixed.json`, 'utf8')).roles;
  const council = shipped.find((r) => r.id === 'axstack-council');
  const seat = (lab, change) => ({
    ...council,
    council: { ...council.council, seats: council.council.seats.map((s) => (s.lab === lab
      ? Object.fromEntries(Object.entries({ ...s, ...change }).filter(([, v]) => v !== undefined)) : s)) },
  });
  expect(() => assertBundleRoles([council])).not.toThrow();
  for (const valid of [
    seat('claude', { modelClass: 'opus', model: 'claude-opus-5-5', fallbackModel: undefined }),
    seat('claude', { modelClass: undefined }),
    seat('openai', { modelClass: undefined }),
  ]) {
    expect(() => assertBundleRoles([valid]), JSON.stringify(valid.council.seats)).not.toThrow();
    expect(assessRoleReadiness([valid], 'mixed')).toEqual({ ready: true, gaps: [] });
  }
  for (const [name, bad] of [
    ['Sol openai seat', seat('openai', { modelClass: 'sol', model: 'gpt-6.2-sol' })],
    ['Sol openai seat without class', seat('openai', { modelClass: undefined, model: 'gpt-6.2-sol' })],
    ['Luna openai seat', seat('openai', { modelClass: undefined, model: 'gpt-6-luna' })],
    ['proxy claude seat', seat('claude', { modelClass: undefined, model: 'claude-proxy', fallbackModel: undefined })],
    ['Haiku claude seat', seat('claude', { modelClass: 'haiku', model: 'claude-haiku-5-5', fallbackModel: undefined })],
    ['Astra via Claude without class', seat('openai', { modelClass: undefined, provider: 'claude' })],
    ['Opus via Codex without class', seat('claude', { modelClass: undefined, provider: 'codex' })],
    ['class-only Sol seat', seat('openai', { modelClass: 'sol', model: undefined })],
    ['proxy fallback', seat('claude', { fallbackModel: 'claude-proxy' })],
    ['Sonnet fallback', seat('claude', { fallbackModel: 'claude-sonnet-5-5' })],
    ['Haiku fallback', seat('claude', { fallbackModel: 'claude-haiku-5-5' })],
    ['Opus 5.4 fallback', seat('claude', { fallbackModel: 'claude-opus-5-4' })],
    ['Sol fallback on openai', seat('openai', { fallbackModel: 'gpt-6.2-sol' })],
    ['Astra fallback on openai', seat('openai', { fallbackModel: 'gpt-6.3-astra' })],
  ]) {
    expect(() => assertBundleRoles([bad]), name).toThrow(/council seat/);
    expect(assessRoleReadiness([bad], 'mixed').ready, name).toBe(false);
  }
});
