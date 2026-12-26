// Axstack 3.0 S1 review repairs: exact lab inputs, reviewer provenance, freshness, inclusive bands,
// verifier blocks and sanitized pick reasons, through pick() and both CLIs.
import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { labOf, pick } from '../../skills/axstack/scripts/quota-pick.js';
import { makeTempDir } from '../temp-dir.js';
import { account, agy, catalogs, hub, iso, NOW, settings, weekly } from './quota-fixtures.js';

const ROOT = join(import.meta.dir, '../..');
const pool = (lab, state = 'ok', quotaPressure = 1.0, remaining = 50, extra = {}) => ({ lab, state, quotaPressure, remaining,
  fable: lab === 'claude' ? { used: 10, autoOk: true, councilOk: true } : null, ...extra });
const pools = (over = {}) => ({ claude: pool('claude'), openai: pool('openai'), google: pool('google'), ...over });
const run = (role, p = pools(), extra = {}) => pick({ role, pools: p, settings: settings(), ...extra });

// One private fixture directory per CLI call, so that no run reads another's usage.
function cli(script, args, usage) {
  const dir = makeTempDir(join(Bun.env.TMPDIR ?? '/tmp', 's1-repairs-'));
  const write = (name, data) => {
    const path = join(dir, `${name}.json`);
    writeFileSync(path, JSON.stringify(data));
    return path;
  };
  for (const c of catalogs()) write(c.instanceId, c);
  // A missing usage file proves that the CLI decided before reading telemetry.
  const usageFile = usage === null ? join(dir, 'absent.json') : write('usage', usage);
  const r = Bun.spawnSync([process.execPath, join(ROOT, 'skills/axstack/scripts', script), ...args,
    '--settings', write('settings', settings()), '--usage-file', usageFile, '--catalog-dir', dir, '--now', iso(NOW), '--json'],
  { env: { ...Bun.env, HOME: dir, XDG_CACHE_HOME: dir }, stdout: 'pipe', stderr: 'pipe', timeout: 15000 });
  let json = null;
  try { json = JSON.parse(r.stdout.toString()); } catch { /* error or help output */ }
  return { code: r.exitCode, json, stderr: r.stderr.toString() };
}
const dispatch = (args, usage) => cli('dispatch.js', args, usage);
const quota = (args, usage) => cli('quota.js', ['pick', ...args], usage);
// True weekly half-window fractions: Claude and Codex used percent, Google remaining fraction.
const usage = (claude, openai, google) => [hub([
  ...(claude === null ? [] : [account('c', 'claudeAgent', [weekly(claude)])]),
  ...(openai === null ? [] : [account('o', 'codex', [weekly(openai)])]),
]), agy({ neonWeekly: google })];
const even = usage(30, 30, 0.7);

test('lab inputs accept only exact labs or complete recognized model IDs', () => {
  for (const id of ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.1-luna', 'gpt-6.1-terra']) expect(labOf(id), id).toBe('openai');
  for (const id of ['claude-opus-5-6', 'claude-fable-5-2', 'claude-haiku-5-5', 'claude-sonnet-5-6']) expect(labOf(id), id).toBe('claude');
  for (const id of ['gemini-4-neon', 'gemini-4-hydrogen']) expect(labOf(id), id).toBe('google');
  for (const bad of ['gpt-6.2-sol,gemini-4-neon', 'claude-proxy', 'claude-opus', 'claude-opus-5-6-proxy', 'gpt-6',
    'gpt-6.2', 'gpt-6.2-sol-mini', 'gpt-6.2-sol ', 'gpt-4o', 'claude-x-1', 'gemini-4-neon-preview', 'codex', 'garbage',
    'gemini-4-hydrogen-preview', 'gemini-4-hydrogen,gemini-4-neon', 'gemini-4-neonhydrogen', 'gemini-4']) {
    expect(() => labOf(bad), bad).toThrow(/invalid lab/);
  }
});

test('both CLIs reject combined, proxy, provider and garbage labs before telemetry', () => {
  for (const flag of ['--author-lab', '--exclude']) {
    for (const bad of ['gpt-6.2-sol,gemini-4-neon', 'claude-proxy', 'codex', 'antigravity', 'garbage']) {
      const base = flag === '--exclude' ? ['--author-lab', 'claude'] : [];
      for (const r of [dispatch(['--role', 'axstack-reviewer', ...base, flag, bad], null),
        quota(['--role', 'axstack-reviewer', ...base, flag, bad], null)]) {
        expect(r.code, `${flag} ${bad}`).toBe(1);
        expect(r.stderr, `${flag} ${bad}`).toContain(`invalid lab ${bad}`);
      }
    }
  }
});

test('repeated author and exclude flags exclude every named lab', () => {
  const writers = ['--role', 'axstack-reviewer', '--author-lab', 'gpt-6.2-sol', '--author-lab', 'gemini-4-neon'];
  for (const r of [dispatch(writers, even), quota(writers, even)]) expect([r.code, r.json.lab]).toEqual([0, 'claude']);
  const excluded = ['--role', 'axstack-reviewer', '--author-lab', 'claude', '--exclude', 'gpt-6.3-astra', '--exclude', 'google'];
  for (const r of [dispatch(excluded, even), quota(excluded, even)]) expect([r.code, r.json.action]).toEqual([2, 'held']);
});

test('a reviewer without author provenance holds in pick and both CLIs, and peer review still picks', () => {
  for (const extra of [{}, { exclude: ['openai'] }, { authorLabs: [] }]) {
    const r = run('axstack-reviewer', pools(), extra);
    expect(r.action, JSON.stringify(extra)).toBe('held');
    expect(r.reason).toBe('missing --author-lab');
    expect(r.target).toBeUndefined();
  }
  expect(run('axstack-reviewer', pools(), { purpose: 'peer' }).action).toBe('pick');
  for (const args of [[], ['--exclude', 'openai']]) {
    for (const r of [dispatch(['--role', 'axstack-reviewer', ...args], null), quota(['--role', 'axstack-reviewer', ...args], null)]) {
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.json).toMatchObject({ action: 'held', reason: 'missing --author-lab' });
    }
  }
  for (const r of [dispatch(['--role', 'axstack-reviewer', '--purpose', 'peer'], even),
    quota(['--role', 'axstack-reviewer', '--purpose', 'peer'], even)]) {
    expect([r.code, r.json.action, r.json.lab]).toEqual([0, 'pick', 'google']);
  }
});

test('a stale or unknown driver preference never beats fresh measured quotaPressure', () => {
  const fresh = pool('claude', 'ok', 1.04, 50);
  for (const openai of [pool('openai', 'ok', 1.0, 50, { stale: true }), pool('openai', 'unknown', null, null)]) {
    for (const purpose of [undefined]) {
      const r = run('axstack-driver', pools({ claude: fresh, openai, google: pool('google', 'exhausted', null, null) }), { purpose });
      expect([r.lab, r.target.model], openai.state).toEqual(['claude', 'claude-opus-5-6']);
    }
  }
  // The same yield holds for Neon under performance.
  const neonStale = run('axstack-driver', pools({ claude: fresh, google: pool('google', 'ok', 1.0, 50, { stale: true }),
    openai: pool('openai', 'exhausted', null, null) }), { purpose: 'performance' });
  expect(neonStale.lab).toBe('claude');
  // With no fresh alternative the preference still applies, and a fresh tie keeps Astra.
  const allStale = run('axstack-driver', pools({ claude: pool('claude', 'ok', 1.04, 50, { stale: true }),
    openai: pool('openai', 'ok', 1.0, 50, { stale: true }), google: pool('google', 'exhausted', null, null) }));
  expect(allStale.lab).toBe('openai');
  expect(run('axstack-driver', pools({ claude: fresh, google: pool('google', 'exhausted', null, null) })).lab).toBe('openai');
  // CLI: Codex unknown and stale both yield to fresh Claude when Google is exhausted.
  const unknown = dispatch(['--role', 'axstack-driver'], usage(48, null, 0));
  expect([unknown.code, unknown.json.lab]).toEqual([0, 'claude']);
  const stale = dispatch(['--role', 'axstack-driver'], [hub([account('c', 'claudeAgent', [weekly(48)]),
    account('o', 'codex', [weekly(45)], { stale: true })]), agy({ neonWeekly: 0 })]);
  expect([stale.code, stale.json.lab]).toEqual([0, 'claude']);
});

test('inclusive 0.06x band and 0.20x lead thresholds survive floating point drift', () => {
  // Pure pick: at leader = 1.00x, 0.06 + 1e-15 stays inside the inclusive band edge.
  const edge = pools({ claude: pool('claude', 'ok', 0.94, 10), google: pool('google', 'ok', 1.0000000000000004, 90),
    openai: pool('openai', 'exhausted', null, null) });
  expect(run('axstack-owner', edge).lab).toBe('claude');
  const lead = pools({ claude: pool('claude', 'ok', 1.0), google: pool('google', 'ok', 1.1999999999999997),
    openai: pool('openai', 'exhausted', null, null) });
  expect(run('axstack-owner', lead, { current: 'claude-opus-5-6' }).lab).toBe('google');
  // CLI with weekly half-window fractions (remaining/50): 50% (1.00x) vs 47% (0.94x) is the inclusive 0.06x band edge.
  const band = quota(['--role', 'axstack-owner'], usage(53, 99, 0.5));
  expect([band.code, band.json.lab]).toEqual([0, 'claude']);
  // 50% (1.00x) vs 46% (0.92x) is outside the band, so that pacing wins.
  expect(quota(['--role', 'axstack-owner'], usage(54, 99, 0.5)).json.lab).toBe('google');
  // 60% (1.20x) vs 50% (1.00x) is exactly the 0.20x lead, so that the challenger replaces the incumbent.
  const moved = quota(['--role', 'axstack-owner', '--current', 'claude-opus-5-6'], usage(50, 99, 0.6));
  expect([moved.code, moved.json.lab]).toEqual([0, 'google']);
  // 60% (1.20x) vs 51% (1.02x) is below 1.02 * 1.20 = 1.224x, so that the incumbent stays.
  expect(quota(['--role', 'axstack-owner', '--current', 'claude-opus-5-6'], usage(49, 99, 0.6)).json.lab).toBe('claude');
  // Reviewer after an OpenAI writer: Neon 0.94x (47%) inside 0.06x of Opus 1.00x (50%) stays preferred; 0.92x (46%) does not.
  const review = dispatch(['--role', 'axstack-reviewer', '--author-lab', 'openai'], usage(50, 50, 0.47));
  expect([review.code, review.json.lab]).toEqual([0, 'google']);
  expect(dispatch(['--role', 'axstack-reviewer', '--author-lab', 'openai'], usage(50, 50, 0.46)).json.lab).toBe('claude');
});

// A saved Opus 5.5 default is still the Opus incumbent, so that the 5.6 upgrade never moves New-chat to another lab.
test('owner hysteresis counts a retired Opus 5.5 default as the Opus 5.6 incumbent', () => {
  const kept = quota(['--role', 'axstack-owner', '--current', 'claude-opus-5-5'], usage(49, 99, 0.6));
  expect([kept.code, kept.json.lab, kept.json.target.model, kept.json.reason])
    .toEqual([0, 'claude', 'claude-opus-5-6', 'incumbent: no challenger leads by 0.20x']);
  const moved = quota(['--role', 'axstack-owner', '--current', 'claude-opus-5-5'], usage(50, 99, 0.6));
  expect([moved.code, moved.json.lab]).toEqual([0, 'google']);
});

test('browser, device and video verifiers hold on every shared blocked state', () => {
  for (const state of ['exhausted', 'throttled', 'reserve']) {
    for (const mode of ['browser', 'device', 'video']) {
      const r = run('axstack-verifier', pools({ openai: pool('openai', state, 0.16, 8) }), { mode });
      expect(r.action, `${state} ${mode}`).toBe('held');
      expect(r.excluded).toContainEqual({ lab: 'openai', model: 'gpt-6.3-astra', reason: `pool ${state}` });
    }
  }
  for (const mode of ['browser', 'video']) {
    const r = dispatch(['--role', 'axstack-verifier', '--mode', mode], usage(30, 92, 0.7));
    expect([r.code, r.json.action], mode).toEqual([2, 'held']);
  }
});

test('every successful pick and dispatch names a sanitized reason', () => {
  const reasons = {
    preference: run('axstack-driver'),
    pacing: run('axstack-driver', pools({ claude: pool('claude', 'ok', 1.4) })),
    pin: run('axstack-author', pools(), { lab: 'claude' }),
    incumbent: run('axstack-owner', pools(), { current: 'gemini-4-neon' }),
  };
  expect(reasons.preference.reason).toBe('preference: openai inside 0.06x band');
  expect(reasons.pacing.reason).toBe('pacing: best paced pool');
  expect(reasons.pin.reason).toBe('pin: --lab claude');
  expect(reasons.incumbent.reason).toBe('incumbent: no challenger leads by 0.20x');
  for (const [role, extra] of [['axstack-author', { purpose: 'complex' }], ['axstack-verifier', { mode: 'video' }],
    ['axstack-sweeper', { purpose: 'maintenance', tokens: 10 }]]) {
    expect(run(role, pools(), extra).reason, role).toBe('pin: required binding');
  }
  expect(run('axstack-sweeper').reason).toBe('preference: first healthy in the fixed chain');
  // The scout role is the scouting panel, so that it shares the Council panel reason.
  for (const [role, extra] of [['axstack-council', {}], ['axstack-council', { phase: 'research', budget: true, tokens: 10 }],
    ['axstack-scout', { tokens: 10 }]]) {
    expect(run(role, pools(), extra).reason, role).toBe('pin: phase proposals and fresh judges');
  }
  const accounts = [hub([account('c', 'claudeAgent', [weekly(30)], { email: 'seat@example.test', workspaceId: 'ws-secret' }),
    account('o', 'codex', [weekly(30)], { workspaceId: 'ws-hidden' })]), agy({ neonWeekly: 0.7 })];
  for (const args of [['--role', 'axstack-author'], ['--role', 'axstack-reviewer', '--author-lab', 'openai'],
    ['--role', 'axstack-owner'], ['--role', 'axstack-author', '--lab', 'claude'], ['--council', '--phase', 'alignment'],
    ['--role', 'axstack-scout', '--tokens', '10']]) {
    for (const r of [dispatch(args, accounts), quota(args, accounts)]) {
      expect(r.code, args.join(' ')).toBe(0);
      expect(r.json.reason, args.join(' ')).toMatch(/^(preference|pacing|pin|incumbent): [a-z0-9 .:-]+$/);
      expect(r.json.reason).not.toMatch(/seat|ws-|@/);
    }
  }
});
