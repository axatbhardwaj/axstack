import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempDir } from '../temp-dir.js';
import { account, agy, catalogs, hub, iso, NOW, scoped, settings, weekly } from './quota-fixtures.js';
const seatRules = 'Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.';

const ROOT = join(import.meta.dir, '../..');
const SCRIPT = join(ROOT, 'skills/axstack/scripts/dispatch.js');

function runDispatch(args, { env = {} } = {}) {
  const result = Bun.spawnSync([process.execPath, SCRIPT, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...Bun.env, ...env },
    timeout: 15000,
  });
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  let json = null;
  try {
    json = JSON.parse(stdout);
  } catch {
    // non-JSON output (e.g., --help or error)
  }
  return { exitCode: result.exitCode, stdout, stderr, json };
}

function makeFixture({
  usage = [
    hub([
      account('c1', 'claudeAgent', [weekly(30), scoped('Fable', 20)]),
      account('x1', 'codex', [weekly(20, 84, 'primary')]),
    ]),
    agy({ neonWeekly: 0.7 }),
  ],
  caps = null,
  cache = null,
  customSettings = settings(),
  omitCatalogModels = [],
} = {}) {
  const dir = makeTempDir(join(Bun.env.TMPDIR ?? '/tmp', 'axstack-dispatch-'));
  const settingsFile = join(dir, 'settings.json');
  const usageFile = join(dir, 'usage.json');
  const catalogDir = join(dir, 'caches');
  writeFileSync(settingsFile, JSON.stringify(customSettings));
  writeFileSync(usageFile, JSON.stringify(usage));
  mkdirSync(catalogDir, { recursive: true });
  for (const c of catalogs(omitCatalogModels)) {
    writeFileSync(join(catalogDir, `${c.instanceId}.json`), JSON.stringify(c));
  }
  const baseArgs = ['--settings', settingsFile, '--usage-file', usageFile, '--now', iso(NOW), '--json'];
  let capsFile = null;
  if (caps !== null) {
    capsFile = join(dir, 'capabilities.json');
    writeFileSync(capsFile, JSON.stringify(caps));
  }
  let cacheFile = null;
  if (cache !== null) {
    cacheFile = join(dir, 'quota-cache.json');
    writeFileSync(cacheFile, JSON.stringify(cache));
  }
  return { dir, settingsFile, usageFile, catalogDir, capsFile, cacheFile, baseArgs };
}

function liveCapabilities({
  codex = true,
  claude = true,
  google = true,
  codexModels = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna', 'gpt-6.1-terra'],
  claudeModels = ['claude-opus-5-6', 'claude-fable-5-2', 'claude-haiku-5-5', 'claude-sonnet-5-6'],
  googleModels = ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-helium'],
  codexEfforts = ['low', 'medium', 'high', 'xhigh'],
  claudeEfforts = ['low', 'medium', 'high'],
  googleEfforts = ['low', 'medium', 'high'],
} = {}) {
  return {
    providers: [
      {
        providerInstanceId: 'codex',
        driverKind: 'codex',
        canRunCrossProviderChildTask: true,
        canRunChildTask: codex,
        models: codexModels.map((id) => ({ id, options: [{ id: 'reasoningEffort', values: codexEfforts }] })),
      },
      {
        providerInstanceId: 'claudeAgent',
        driverKind: 'claudeAgent',
        canRunCrossProviderChildTask: true,
        canRunChildTask: claude,
        models: claudeModels.map((id) => ({ id, options: [{ id: 'effort', values: claudeEfforts }] })),
      },
      {
        providerInstanceId: 'antigravity',
        driverKind: 'antigravity',
        canRunCrossProviderChildTask: true,
        canRunChildTask: google,
        models: googleModels.map((id) => ({ id, options: [{ id: 'thought_level', values: googleEfforts }] })),
      },
    ],
  };
}

describe('dispatch.js CLI', () => {
  test('--help prints flags, read-only behavior, and exit codes', () => {
    const r = runDispatch(['--help']);
    expect(r.exitCode).toBe(0);
    for (const token of [
      '--role', '--council', '--judge', '--author-lab', '--lab', '--exclude',
      '--tokens', '--mode', '--round', '--security', '--capabilities',
      '--settings', '--usage-file', '--catalog-dir', '--cache-file', '--now', '--json',
      'read-only', '0', '1', '2', '--purpose', 'performance|investigation|peer|complex|maintenance', 'planning uses --council',
      'astra medium', 'haiku medium', '80000', '--phase', 'scout|research|alignment|spec|tickets|recovery',
      '--budget', '--evidence', 'always judged', 'never completed calls', 'axstack-council-evidence/1',
      'briefDigest', 'packetDigest', 'proposals[]', 'judges[]', 'strongestIdea', 'fallback',
      'whitespace-free run', 'seatRules verbatim in both brief and packet',
    ]) {
      expect(r.stdout.toLowerCase()).toContain(token.toLowerCase());
    }
  });

  test('invalid CLI invocations exit 1', () => {
    expect(runDispatch(['--json']).exitCode).toBe(1);
    expect(runDispatch(['--role', 'axstack-author', '--council']).exitCode).toBe(1);
    expect(runDispatch(['--role', 'axstack-author', '--judge']).exitCode).toBe(1);
    expect(runDispatch(['--role', 'axstack-reviewer', '--round', '0']).exitCode).toBe(1);
    expect(runDispatch(['--role', 'axstack-reviewer', '--round', 'abc']).exitCode).toBe(1);
    expect(runDispatch(['--role', 'axstack-author', '--lab', 'mars']).exitCode).toBe(1);
    expect(runDispatch(['--role', 'axstack-author', '--now', iso(NOW)]).exitCode).toBe(1);
    expect(runDispatch(['--bogus']).exitCode).toBe(1);
  });

  test('axstack-author emits worktree isolation and ready-to-pass delegate_task payload', () => {
    const fx = makeFixture();
    const r = runDispatch(['--role', 'axstack-author', ...fx.baseArgs]);
    expect(r.exitCode).toBe(0);
    expect(r.json.action).toBe('pick');
    expect(r.json.role).toBe('axstack-author');
    expect(r.json.lab).toBe('openai');
    expect(r.json.launchMode).toBe('delegate_task');
    expect(r.json.isolation).toBe('worktree');
    expect(r.json.target).toEqual({
      providerInstanceId: 'codex',
      model: 'gpt-6.2-sol',
      options: { reasoningEffort: 'high' },
    });
    expect(r.json.modelSelection).toEqual({
      provider: 'codex',
      instanceId: 'codex',
      model: 'gpt-6.2-sol',
      options: { reasoningEffort: 'high' },
    });
    expect(r.json.delegateArgs).toEqual({
      role: 'implementation',
      isolation: 'worktree',
      target: r.json.target,
    });
  });

  test('--purpose steers driver, author and reviewer near-ties and planning goes to --council', () => {
    const fx = makeFixture({ usage: [hub([account('c1', 'claudeAgent', [weekly(30)]), account('x1', 'codex', [weekly(30)])]),
      agy({ neonWeekly: 0.7 })] });
    const lab = (...args) => runDispatch([...args, ...fx.baseArgs]).json;
    expect(lab('--role', 'axstack-author').delegateArgs.target.model).toBe('gpt-6.2-sol');
    expect(lab('--role', 'axstack-driver').lab).toBe('openai');
    for (const role of ['axstack-driver', 'axstack-author']) {
      const r = lab('--role', role, '--purpose', 'performance');
      expect([r.purpose, r.lab, r.delegateArgs.target.model, r.isolation]).toEqual(['performance', 'google', 'gemini-4-neon', 'worktree']);
      expect(lab('--role', role, '--purpose', 'investigation').lab).toBe('google');
    }
    expect(lab('--role', 'axstack-reviewer', '--author-lab', 'claude').lab).toBe('openai');
    const peer = lab('--role', 'axstack-reviewer', '--author-lab', 'claude', '--purpose', 'peer', '--round', '1');
    expect([peer.purpose, peer.lab, peer.delegateArgs.role]).toEqual(['peer', 'google', 'review']);
    for (const [args, message] of [
      [['--role', 'axstack-author', '--purpose', 'planning'], 'purpose planning uses --council'],
      [['--role', 'axstack-driver', '--purpose', 'planning'], 'purpose planning uses --council'],
      [['--council', '--purpose', 'planning'], 'purpose planning uses --council'],
      [['--council', '--purpose', 'peer'], 'purpose peer does not apply to axstack-council'],
      [['--role', 'axstack-owner', '--purpose', 'performance'], 'does not apply to axstack-owner'],
      [['--role', 'axstack-author', '--purpose', 'peer'], 'does not apply to axstack-author'],
      [['--role', 'axstack-verifier', '--purpose', 'investigation'], 'does not apply to axstack-verifier'],
      [['--role', 'axstack-author', '--purpose', 'fast'], 'invalid purpose fast'],
    ]) {
      const bad = runDispatch([...args, ...fx.baseArgs]);
      expect([bad.exitCode, bad.stdout]).toEqual([1, '']);
      expect(bad.stderr).toContain(message);
    }
  });

  test('human peer review needs no invented lab and still enforces exclusions and round limits', () => {
    const fx = makeFixture({ usage: [hub([account('c', 'claudeAgent', [weekly(30)]), account('x', 'codex', [weekly(30)])]),
      agy({ neonWeekly: 0.7 })] });
    const review = (...args) => runDispatch(['--role', 'axstack-reviewer', ...args, ...fx.baseArgs]);
    const peer = (...args) => review('--purpose', 'peer', ...args);
    expect(review().json.reason).toBe('missing --author-lab');
    expect(peer().json.lab).toBe('google');
    expect(peer('--exclude', 'google', '--author-lab', 'claude').json.lab).toBe('openai');
    expect(peer('--author-lab', 'google', '--author-lab', 'claude', '--exclude', 'openai').exitCode).toBe(2);
    expect(peer('--round', '3').exitCode).toBe(2);
  });

  test('axstack-driver defaults to delegate_task child with valid delegateArgs', () => {
    const fx = makeFixture({ caps: liveCapabilities() });
    const r = runDispatch(['--role', 'axstack-driver', '--lab', 'claude', '--capabilities', fx.capsFile, ...fx.baseArgs]);
    expect(r.exitCode).toBe(0);
    expect(r.json.action).toBe('pick');
    expect(r.json.lab).toBe('claude');
    expect(r.json.launchMode).toBe('delegate_task');
    expect(r.json.isolation).toBe('worktree');
    expect(r.json.launchArgs).toBeUndefined();
    expect(r.json.workspaceStrategy).toBeUndefined();
    expect(r.json.delegateArgs).toEqual({
      role: 'general',
      isolation: 'worktree',
      target: {
        providerInstanceId: 'claudeAgent',
        model: 'claude-opus-5-6',
        options: { effort: 'medium' },
      },
    });
    expect(r.json.modelSelection).toEqual({
      provider: 'claudeAgent',
      instanceId: 'claudeAgent',
      model: 'claude-opus-5-6',
      options: { effort: 'medium' },
    });
  });

  test('paced Opus coordination uses medium and explicit security requires high', () => {
    const usage = [hub([account('c', 'claudeAgent', [weekly(10)]), account('x', 'codex', [weekly(30)])]),
      agy({ neonWeekly: 0.7 })];
    for (const role of ['axstack-owner', 'axstack-driver']) {
      const fixture = makeFixture({ usage, caps: liveCapabilities() });
      const mediumOnly = makeFixture({ usage, caps: liveCapabilities({ claudeEfforts: ['medium'] }) });
      const run = (fx, ...flags) => runDispatch(['--role', role, '--capabilities', fx.capsFile, ...flags, ...fx.baseArgs]);
      const secure = run(fixture, '--security');
      expect(secure.exitCode, role).toBe(0);
      expect(secure.json.target, role).toMatchObject({ model: 'claude-opus-5-6', options: { effort: 'high' } });
      expect(run(mediumOnly, '--security').json, role).toMatchObject({ action: 'pick', lab: 'openai' });
      const routine = run(mediumOnly);
      expect(routine.exitCode, role).toBe(0);
      expect(routine.json.target, role).toMatchObject({ model: 'claude-opus-5-6', options: { effort: 'medium' } });
    }
  });

  test('axstack-reviewer requires --author-lab and blocks same-lab review', () => {
    const fx = makeFixture();
    const missing = runDispatch(['--role', 'axstack-reviewer', ...fx.baseArgs]);
    expect(missing.exitCode).toBe(2);
    expect(missing.json.action).toBe('held');
    expect(missing.json.reason).toContain('missing --author-lab');

    const crossLab = runDispatch(['--role', 'axstack-reviewer', '--author-lab', 'openai', ...fx.baseArgs]);
    expect(crossLab.exitCode).toBe(0);
    expect(crossLab.json.lab).not.toBe('openai');
    expect(crossLab.json.delegateArgs).toMatchObject({ role: 'review', isolation: 'shared' });

    const twoExcluded = runDispatch([
      '--role', 'axstack-reviewer', '--author-lab', 'openai', '--author-lab', 'google', ...fx.baseArgs,
    ]);
    expect(twoExcluded.exitCode).toBe(0);
    expect(twoExcluded.json.lab).toBe('claude');

    const allExcluded = runDispatch([
      '--role', 'axstack-reviewer',
      '--author-lab', 'openai', '--author-lab', 'google', '--exclude', 'claude',
      ...fx.baseArgs,
    ]);
    expect(allExcluded.exitCode).toBe(2);
    expect(allExcluded.json.action).toBe('held');
  });

  test('axstack-reviewer enforces round cap <= 2 and <= 3 with --security', () => {
    const fx = makeFixture();
    const r2 = runDispatch(['--role', 'axstack-reviewer', '--author-lab', 'openai', '--round', '2', ...fx.baseArgs]);
    expect(r2.exitCode).toBe(0);
    expect(r2.json.round).toBe(2);
    expect(r2.json.maxRounds).toBe(2);

    const r3Blocked = runDispatch([
      '--role', 'axstack-reviewer', '--author-lab', 'openai', '--round', '3', ...fx.baseArgs,
    ]);
    expect(r3Blocked.exitCode).toBe(2);
    expect(r3Blocked.json.action).toBe('held');
    expect(r3Blocked.json.circuitBreaker).toBe('escalate-to-council');

    const r3Security = runDispatch([
      '--role', 'axstack-reviewer', '--author-lab', 'openai', '--round', '3', '--security', ...fx.baseArgs,
    ]);
    expect(r3Security.exitCode).toBe(0);
    expect(r3Security.json.round).toBe(3);
    expect(r3Security.json.maxRounds).toBe(3);

    const r4Security = runDispatch([
      '--role', 'axstack-reviewer', '--author-lab', 'openai', '--round', '4', '--security', ...fx.baseArgs,
    ]);
    expect(r4Security.exitCode).toBe(2);
    expect(r4Security.json.action).toBe('held');
    expect(r4Security.json.circuitBreaker).toBe('escalate-to-council');
  });

  test.each([[[], 2], [['--security'], 3]])('rounds continue without a limit after Council %p', (flags, cap) => {
    const fx = makeFixture();
    const args = ['--role', 'axstack-reviewer', '--author-lab', 'openai', ...flags, ...fx.baseArgs];
    const review = (n, ...extra) => runDispatch([...args, '--round', String(n), ...extra]);
    const after = '--after-council';
    for (const round of [cap + 1, cap + 3, 40]) {
      expect(review(round).json.circuitBreaker).toBe('escalate-to-council');
      const resumed = review(round, after);
      expect(resumed.exitCode, resumed.stderr).toBe(0);
      expect(resumed.json).toMatchObject({ round, maxRounds: null, afterCouncil: true });
      expect(resumed.json.lab).not.toBe('openai');
    }
    expect(review(cap + 1, after, '--author-lab', 'google', '--author-lab', 'claude').exitCode).toBe(2);
    expect(review(cap + 1, after, after).exitCode).toBe(1);
    expect(runDispatch([...args, after]).exitCode).toBe(1);
    expect(runDispatch(['--council', after, ...fx.baseArgs]).exitCode).toBe(1);
    expect(runDispatch(['--help']).stdout).toContain(after);
    for (const huge of ['9007199254740993', '9'.repeat(320)]) {
      expect(review(huge, after).exitCode).toBe(1);
      expect(runDispatch(['--race', 'standard', '--round', huge, after, ...fx.baseArgs]).exitCode).toBe(1);
    }
  });

  test('the installed reviewer role states no final round limit', () => {
    const preset = readFileSync(join(import.meta.dir, '../../profiles/presets/mixed.json'), 'utf8');
    const notes = [...preset.matchAll(/"notes": "([^"]*)"/g)].map((m) => m[1]).filter((n) => n.includes('--after-council'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Cap 2 rounds (3 with --security) until verified --after-council recovery, then no round limit.');
  });

  test('axstack-scout dispatches the scouting panel and verifier pins Astra medium, video Astra high', () => {
    const fx = makeFixture();
    const astra = (effort) => ({ providerInstanceId: 'codex', model: 'gpt-6.3-astra', options: { reasoningEffort: effort } });
    const scout = runDispatch(['--role', 'axstack-scout', '--tokens', '80000', ...fx.baseArgs]);
    expect(scout.exitCode).toBe(0);
    expect(scout.json).toMatchObject({ role: 'axstack-scout', phase: 'scout', mode: 'judged' });
    expect(scout.json.proposals.map((s) => s.target.model).sort())
      .toEqual(['claude-haiku-5-5', 'gemini-helium', 'gpt-6-luna']);
    expect(scout.json.proposals.map((s) => s.delegateArgs.role)).toEqual(['research', 'research', 'research']);
    const big = runDispatch(['--role', 'axstack-scout', '--tokens', '80001', ...fx.baseArgs]);
    expect([big.exitCode, big.json.action, big.json.reason]).toEqual([2, 'held', 'Haiku proposal above 80k tokens']);

    for (const mode of ['browser', 'device']) {
      const verifier = runDispatch(['--role', 'axstack-verifier', '--mode', mode, ...fx.baseArgs]);
      expect(verifier.exitCode).toBe(0);
      expect(verifier.json.target).toEqual(astra('medium'));
    }

    const verifierVideo = runDispatch(['--role', 'axstack-verifier', '--mode', 'video', ...fx.baseArgs]);
    expect(verifierVideo.exitCode).toBe(0);
    expect(verifierVideo.json.target).toEqual(astra('high'));
  });

  test('--capabilities skips unavailable provider/model and re-picks when multi-lab', () => {
    const fx = makeFixture({
      caps: liveCapabilities({ codexModels: ['gpt-6.3-astra'] }), // lacks gpt-6.2-sol
    });
    const r = runDispatch(['--role', 'axstack-author', '--capabilities', fx.capsFile, ...fx.baseArgs]);
    expect(r.exitCode).toBe(0);
    // A routine author paces to another lab and never swaps Sol for Astra.
    expect(r.json.lab).not.toBe('openai');
    expect(r.json.excluded.some((e) => e.lab === 'openai' && /gpt-6\.2-sol/.test(e.reason))).toBe(true);
  });

  test('--capabilities holds with exit 2 (never silently substitutes) on pinned or unavailable targets', () => {
    // 1. Pinned lab lacks model
    const fxMissingModel = makeFixture({
      caps: liveCapabilities({ codexModels: ['gpt-6.3-astra'] }),
    });
    const pinned = runDispatch([
      '--role', 'axstack-author', '--lab', 'openai', '--capabilities', fxMissingModel.capsFile, ...fxMissingModel.baseArgs,
    ]);
    expect(pinned.exitCode).toBe(2);
    expect(pinned.json.action).toBe('held');
    expect(pinned.json.reason).toMatch(/capability|gpt-6\.2-sol/i);

    // 2. Provider has canRunChildTask === false
    const fxNoChild = makeFixture({
      caps: liveCapabilities({ codex: false }),
    });
    const verifier = runDispatch([
      '--role', 'axstack-verifier', '--mode', 'browser', '--capabilities', fxNoChild.capsFile, ...fxNoChild.baseArgs,
    ]);
    expect(verifier.exitCode).toBe(2);
    expect(verifier.json.action).toBe('held');
    expect(verifier.json.reason).toMatch(/capability|canRunChildTask/i);

    // 3. Required option value missing
    const fxNoMedium = makeFixture({
      caps: liveCapabilities({ codexEfforts: ['low', 'high'] }),
    });
    for (const args of [['--role', 'axstack-scout', '--tokens', '10'], ['--role', 'axstack-verifier', '--mode', 'device']]) {
      const noMedium = runDispatch([...args, '--capabilities', fxNoMedium.capsFile, ...fxNoMedium.baseArgs]);
      expect(noMedium.exitCode).toBe(2);
      expect(noMedium.json.action).toBe('held');
      expect(noMedium.json.reason).toMatch(/capability|reasoningEffort=medium/i);
    }
    const fxNoHigh = makeFixture({
      caps: liveCapabilities({ codexEfforts: ['low', 'medium'] }),
    });
    const noHigh = runDispatch([
      '--role', 'axstack-verifier', '--mode', 'video', '--capabilities', fxNoHigh.capsFile, ...fxNoHigh.baseArgs,
    ]);
    expect(noHigh.exitCode).toBe(2);
    expect(noHigh.json.action).toBe('held');
    expect(noHigh.json.reason).toMatch(/capability|reasoningEffort=high/i);

    // 4. Astra missing never substitutes Sol for scout or verifier
    const fxNoAstra = makeFixture({
      caps: liveCapabilities({ codexModels: ['gpt-6.2-sol'] }),
    });
    for (const args of [['--role', 'axstack-scout', '--tokens', '10'], ['--role', 'axstack-verifier']]) {
      const noAstra = runDispatch([...args, '--capabilities', fxNoAstra.capsFile, ...fxNoAstra.baseArgs]);
      expect(noAstra.exitCode).toBe(2);
      expect(noAstra.json.action).toBe('held');
      expect(JSON.stringify(noAstra.json)).not.toContain('"model":"gpt-6.2-sol"');
    }
  });

  test('--purpose complex dispatches one Astra medium author or holds', () => {
    const fx = makeFixture({ caps: liveCapabilities() });
    const r = runDispatch(['--role', 'axstack-author', '--purpose', 'complex', '--capabilities', fx.capsFile, ...fx.baseArgs]);
    expect(r.exitCode).toBe(0);
    expect([r.json.purpose, r.json.isolation]).toEqual(['complex', 'worktree']);
    expect(r.json.delegateArgs).toEqual({ role: 'implementation', isolation: 'worktree',
      target: { providerInstanceId: 'codex', model: 'gpt-6.3-astra', options: { reasoningEffort: 'medium' } } });
    const fxNoAstra = makeFixture({ caps: liveCapabilities({ codexModels: ['gpt-6.2-sol'] }) });
    const held = runDispatch(['--role', 'axstack-author', '--purpose', 'complex', '--capabilities', fxNoAstra.capsFile,
      ...fxNoAstra.baseArgs]);
    expect([held.exitCode, held.json.action]).toEqual([2, 'held']);
    expect(JSON.stringify(held.json.target ?? null)).toBe('null');
    const conflict = runDispatch(['--role', 'axstack-author', '--purpose', 'complex', '--lab', 'claude', ...fx.baseArgs]);
    expect([conflict.exitCode, conflict.stdout]).toEqual([1, '']);
    expect(conflict.stderr).toContain('purpose complex pins Astra medium');
  });

  test('--purpose maintenance dispatches Haiku medium sweeps only up to 80000 tokens', () => {
    const fx = makeFixture({ caps: liveCapabilities() });
    const sweep = (...args) => runDispatch(['--role', 'axstack-sweeper', '--purpose', 'maintenance', ...args,
      '--capabilities', fx.capsFile, ...fx.baseArgs]);
    const ok = sweep('--tokens', '80000');
    expect(ok.exitCode).toBe(0);
    expect(ok.json.delegateArgs).toEqual({ role: 'general', isolation: 'shared',
      target: { providerInstanceId: 'claudeAgent', model: 'claude-haiku-5-5', options: { effort: 'medium' } } });
    const big = sweep('--tokens', '80001');
    expect([big.exitCode, big.json.action]).toEqual([2, 'held']);
    expect(big.json.reason).toContain('80k');
    const missing = sweep();
    expect([missing.exitCode, missing.stdout]).toEqual([1, '']);
    expect(missing.stderr).toContain('purpose maintenance requires --tokens');
    const automation = runDispatch(['--role', 'axstack-sweeper', '--capabilities', fx.capsFile, ...fx.baseArgs]);
    expect(automation.json.target).toEqual({ providerInstanceId: 'antigravity', model: 'gemini-4-neon',
      options: { thought_level: 'medium' } });
  });

  test('reviewer resolves writer models to labs and rejects provider aliases', () => {
    const fx = makeFixture({ usage: [hub([account('c', 'claudeAgent', [weekly(30)]), account('x', 'codex', [weekly(10)])]),
      agy({ neonWeekly: 0.7 })] });
    const review = (...args) => runDispatch(['--role', 'axstack-reviewer', ...args, ...fx.baseArgs]);
    const model = review('--author-lab', 'gpt-6.2-sol');
    expect(model.exitCode).toBe(0);
    expect(model.json.lab).toBe('google');
    expect(model.json.excluded).toContainEqual(expect.objectContaining({ lab: 'openai', reason: 'author or excluded lab' }));
    expect(review('--author-lab', 'openai', '--author-lab', 'gemini-4-neon').json.target.model).toBe('claude-opus-5-6');
    expect(review('--author-lab', 'gpt-6.2-sol', '--author-lab', 'google', '--exclude', 'claude-opus-5-6').exitCode).toBe(2);
    for (const alias of ['codex', 'antigravity', 'claudeAgent', 'anthropic', 'OpenAI']) {
      for (const flag of ['--author-lab', '--exclude']) {
        const bad = review('--author-lab', 'claude', flag, alias);
        expect([bad.exitCode, bad.stdout], `${flag} ${alias}`).toEqual([1, '']);
        expect(bad.stderr).toContain(`invalid lab ${alias}`);
      }
    }
    expect(runDispatch(['--role', 'axstack-author', '--lab', 'gpt-6.2-sol', ...fx.baseArgs]).exitCode).toBe(1);
  });

  test('--council plans three proposals and three blind judges for every phase, with --judge as an alias', () => {
    const fx = makeFixture({ caps: liveCapabilities() });
    const spec = runDispatch(['--council', '--capabilities', fx.capsFile, ...fx.baseArgs]);
    expect(spec.exitCode).toBe(0);
    expect(spec.json).toMatchObject({ action: 'pick', role: 'axstack-council', phase: 'spec', budget: false, mode: 'judged',
      requiredCalls: 6, blindLabels: ['A', 'B', 'C'] });
    expect(spec.json.proposals.map((s) => s.lab)).toEqual(['claude', 'openai', 'google']);
    expect(spec.json.judges.map((s) => s.target.model)).toEqual(['claude-fable-5-2', 'gpt-6.3-astra', 'gemini-4-neon']);
    for (const seat of spec.json.proposals) {
      expect(seat.delegateArgs).toEqual({ role: 'design', isolation: 'shared', target: seat.target });
    }
    for (const seat of spec.json.judges) {
      expect(seat.delegateArgs).toEqual({ role: 'review', isolation: 'shared', target: seat.target });
      expect(Object.values(seat.target.options)).toEqual(['high']);
    }
    expect(spec.json.seatRules).toBe(seatRules);
    expect(spec.json.judgeRubric).toEqual({ forcedRank: ['#1', '#2', '#3'],
      requiredSections: ['forced-rank', 'objections-with-evidence', 'strongest-idea'], bannedScoring: '1-10' });
    expect(spec.json.evidenceCheck).toBe('axstack dispatch --council --phase spec --evidence FILE');
    expect(spec.json).not.toHaveProperty('seats');

    const judged = runDispatch(['--council', '--judge', '--capabilities', fx.capsFile, ...fx.baseArgs]);
    expect(judged.json.proposals).toEqual(spec.json.proposals);
    expect(judged.json.mode).toBe('judged');

    const research = runDispatch(['--council', '--phase', 'research', '--capabilities', fx.capsFile, ...fx.baseArgs]);
    expect(research.json.proposals.map((s) => s.target.model)).toEqual(['claude-sonnet-5-6', 'gpt-6.2-sol', 'gemini-helium']);
    expect(research.json.proposals.map((s) => s.delegateArgs.role)).toEqual(['research', 'research', 'research']);
    const budget = runDispatch(['--council', '--phase', 'research', '--budget', '--tokens', '5000', '--capabilities',
      fx.capsFile, ...fx.baseArgs]);
    expect(budget.json).toMatchObject({ phase: 'research', budget: true });
    expect(budget.json.proposals.map((s) => s.target.model)).toEqual(['claude-haiku-5-5', 'gpt-6.1-terra', 'gemini-helium']);
    expect(budget.json.evidenceCheck).toBe('axstack dispatch --council --phase research --budget --evidence FILE');
  });

  test('a Fable fallback is disclosed on the seat it replaces', () => {
    const fx = makeFixture({ caps: liveCapabilities({ claudeModels: ['claude-opus-5-6'] }) });
    const r = runDispatch(['--council', '--phase', 'recovery', '--capabilities', fx.capsFile, ...fx.baseArgs]);
    expect(r.exitCode).toBe(0);
    for (const seat of [r.json.proposals[0], r.json.judges[0]]) {
      expect(seat.target.model).toBe('claude-opus-5-6');
      expect(seat.fallback.from).toBe('claude-fable-5-2');
    }
  });

  test('incompatible Council flags exit 1 before probing providers or reading inputs', () => {
    const missing = ['--usage-file', '/nonexistent/usage.json', '--settings', '/nonexistent/settings.json', '--json'];
    for (const [args, message] of [
      [['--council', '--phase', 'planning'], 'invalid phase planning'],
      [['--council', '--budget'], '--budget applies only to --phase research'],
      [['--council', '--phase', 'scout'], 'requires --tokens'],
      [['--phase', 'spec', '--role', 'axstack-author'], '--phase and --budget require --council'],
      [['--role', 'axstack-scout', '--phase', 'spec', '--tokens', '1'], 'axstack-scout takes only --phase scout'],
      [['--council', '--round', '1'], '--round does not apply to a Council panel'],
      [['--council', '--lab', 'openai'], '--lab does not apply to a Council panel'],
      [['--council', '--author-lab', 'openai'], '--author-lab does not apply to a Council panel'],
      [['--role', 'axstack-scout', '--tokens', '1', '--mode', 'browser'], '--mode does not apply to a Council panel'],
      [['--council', '--security'], '--security does not apply to a Council panel'],
      [['--council', '--purpose', 'planning'], 'purpose planning uses --council'],
      [['--council', '--evidence', '/nonexistent/e.json', '--capabilities', '/x'], '--evidence takes only'],
      [['--role', 'axstack-author', '--evidence', '/nonexistent/e.json'], '--evidence requires --council'],
    ]) {
      const r = runDispatch([...args, ...missing]);
      expect([r.exitCode, r.stdout], args.join(' ')).toEqual([1, '']);
      expect(r.stderr, args.join(' ')).toContain(message);
    }
  });

  test('--evidence validates supplied Council evidence without probing', () => {
    const fx = makeFixture();
    const sha = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
    const brief = seatRules + ' Frozen brief';
    const packet = seatRules + '\n## A\none\n## B\ntwo\n## C\nthree';
    const seat = (lab, model, run, extra) => ({ lab, model, effort: 'high', run, ...extra });
    const judge = (lab, model, run, rank) => seat(lab, model, run, { packetDigest: sha(packet), rank,
      objections: [{ label: rank[2], evidence: 'The proposal omits a rollback check.' }], strongestIdea: 'keep it' });
    const evidence = { format: 'axstack-council-evidence/1', phase: 'recovery', briefDigest: sha(brief), packetDigest: sha(packet),
      brief, packet,
      proposals: [seat('claude', 'claude-fable-5-2', 'p1', { label: 'A', briefDigest: sha(brief) }),
        seat('openai', 'gpt-6.3-astra', 'p2', { label: 'B', briefDigest: sha(brief) }),
        seat('google', 'gemini-4-neon', 'p3', { label: 'C', briefDigest: sha(brief) })],
      judges: [judge('claude', 'claude-fable-5-2', 'j1', ['B', 'C', 'A']), judge('openai', 'gpt-6.3-astra', 'j2', ['A', 'C', 'B']),
        judge('google', 'gemini-4-neon', 'j3', ['B', 'A', 'C'])] };
    const file = join(fx.dir, 'evidence.json');
    writeFileSync(file, JSON.stringify(evidence));
    const ok = runDispatch(['--council', '--phase', 'recovery', '--evidence', file, '--json']);
    expect(ok.exitCode).toBe(0);
    expect(ok.json).toMatchObject({ action: 'valid', phase: 'recovery', outsideLabPoints: { A: 3, B: 4, C: 2 } });
    const wrongPhase = runDispatch(['--council', '--evidence', file, '--json']);
    expect([wrongPhase.exitCode, wrongPhase.json.action]).toEqual([2, 'held']);
    writeFileSync(file, JSON.stringify({ ...evidence, brief: undefined }));
    const absent = runDispatch(['--council', '--phase', 'recovery', '--evidence', file, '--json']);
    expect(absent.exitCode).toBe(2);
    expect(absent.json.errors.join(' ')).toMatch(/brief/);
    evidence.judges.pop();
    writeFileSync(file, JSON.stringify(evidence));
    const missing = runDispatch(['--council', '--phase', 'recovery', '--evidence', file, '--json']);
    expect([missing.exitCode, missing.json.action]).toEqual([2, 'held']);
    expect(missing.json.errors).toContain('expected 3 judgments, got 2');
    writeFileSync(file, 'not json');
    expect(runDispatch(['--council', '--phase', 'recovery', '--evidence', file]).exitCode).toBe(1);
  });

  test('dispatch.js honors active holds in --cache-file while staying strictly read-only', () => {
    const holdUntil = iso(NOW + 3600_000);
    const cacheData = { version: 1, fetchedAt: iso(NOW), accounts: {}, holds: { openai: holdUntil } };
    const fx = makeFixture({ cache: cacheData });
    const before = readFileSync(fx.cacheFile, 'utf8');
    const r = runDispatch(['--role', 'axstack-author', '--cache-file', fx.cacheFile, ...fx.baseArgs]);
    expect(r.exitCode).toBe(0);
    expect(r.json.lab).not.toBe('openai');
    expect(readFileSync(fx.cacheFile, 'utf8')).toBe(before);
  });

  test('rejects malformed --capabilities payloads including falsy JSON before pick or council', () => {
    const fx = makeFixture({ usage: [] });
    for (const raw of ['null', 'false', '0', '""', '[]', '{}', '{"providers":[null]}']) {
      const badCaps = join(fx.dir, `bad-caps-${raw.replace(/[^a-z0-9]/gi, '_')}.json`);
      writeFileSync(badCaps, raw);
      const verifier = runDispatch([
        '--role', 'axstack-verifier', '--mode', 'device', '--capabilities', badCaps, ...fx.baseArgs,
      ]);
      expect(verifier.exitCode, `verifier caps=${raw}`).toBe(1);
      expect(verifier.stderr).toContain('--capabilities');

      const council = runDispatch(['--council', '--judge', '--capabilities', badCaps, ...fx.baseArgs]);
      expect(council.exitCode, `council caps=${raw}`).toBe(1);
      expect(council.stderr).toContain('--capabilities');
    }
  });

  for (const inheritedProviderInstanceId of [null, 'missing']) {
    test(`unverified parent ${inheritedProviderInstanceId} cannot bypass child restrictions`, () => {
      const caps = { ...liveCapabilities(), inheritedProviderInstanceId };
      if (inheritedProviderInstanceId === null) {
        for (const provider of caps.providers) provider.canRunCrossProviderChildTask = false;
      }
      const fx = makeFixture({ caps });
      for (const args of [['--council', '--judge'], ['--role', 'axstack-author']]) {
        const r = runDispatch([...args, '--capabilities', fx.capsFile, ...fx.baseArgs]);
        expect(r.exitCode).toBe(2);
        expect(r.json.action).toBe('held');
        expect(r.json.proposals).toBeUndefined();
        expect(r.json.delegateArgs).toBeUndefined();
      }
    });
  }

  test('honors canRunCrossProviderChildTask when inheritedProviderInstanceId differs from target', () => {
    const caps = {
      ...liveCapabilities(),
      inheritedProviderInstanceId: 'codex',
    };
    for (const p of caps.providers) p.canRunCrossProviderChildTask = false;
    const fx = makeFixture({ caps });

    // Pinned cross-provider author must hold rather than emit delegate payload.
    const pinnedCross = runDispatch([
      '--role', 'axstack-author', '--lab', 'claude', '--capabilities', fx.capsFile, ...fx.baseArgs,
    ]);
    expect(pinnedCross.exitCode).toBe(2);
    expect(pinnedCross.json.action).toBe('held');
    expect(pinnedCross.json.reason).toMatch(/canRunCrossProviderChildTask/i);

    // Same-provider child task stays allowed even when cross-provider is false.
    const sameProvider = runDispatch([
      '--role', 'axstack-author', '--lab', 'openai', '--capabilities', fx.capsFile, ...fx.baseArgs,
    ]);
    expect(sameProvider.exitCode).toBe(0);
    expect(sameProvider.json.lab).toBe('openai');

    // Unpinned cross-provider reviewer with author-lab openai has no legal provider -> holds.
    const crossReviewer = runDispatch([
      '--role', 'axstack-reviewer', '--author-lab', 'openai', '--capabilities', fx.capsFile, ...fx.baseArgs,
    ]);
    expect(crossReviewer.exitCode).toBe(2);
    expect(crossReviewer.json.action).toBe('held');

    // Target-side cross-provider false also blocks when inherited allows it.
    const targetOnlyFalse = {
      ...liveCapabilities(),
      inheritedProviderInstanceId: 'codex',
    };
    for (const p of targetOnlyFalse.providers) {
      p.canRunCrossProviderChildTask = p.providerInstanceId !== 'claudeAgent';
    }
    const fxTargetFalse = makeFixture({ caps: targetOnlyFalse });
    const pinnedTargetFalse = runDispatch([
      '--role', 'axstack-author', '--lab', 'claude', '--capabilities', fxTargetFalse.capsFile, ...fxTargetFalse.baseArgs,
    ]);
    expect(pinnedTargetFalse.exitCode).toBe(2);
    expect(pinnedTargetFalse.json.action).toBe('held');
    expect(pinnedTargetFalse.json.reason).toMatch(/canRunCrossProviderChildTask/i);
  });

  test('falls back to 6h stale cache during hub outage without modifying cache file', () => {
    const threeMinutesAgo = new Date(Date.now() - 3 * 60_000).toISOString();
    const staleCache = {
      version: 1,
      fetchedAt: threeMinutesAgo,
      accounts: {
        x: {
          driver: 'codex',
          checkedAt: threeMinutesAgo,
          usageLimits: {
            checkedAt: threeMinutesAgo,
            windows: [{ kind: 'weekly', id: 'primary', usedPercent: 100,
              resetsAt: new Date(Date.now() + 24 * 3600_000).toISOString(), windowDurationMins: 10080 }],
            notApplicable: { session: 'verified Codex weekly-only response' },
          },
        },
      },
      holds: {},
    };
    const fx = makeFixture({
      cache: staleCache,
      caps: liveCapabilities(),
      customSettings: {
        ...settings(),
        usageLimitSources: [{ id: 's1', type: 'cliproxy', enabled: true, url: 'http://127.0.0.1:1', managementKey: 'test-key' }],
      },
    });
    const before = readFileSync(fx.cacheFile, 'utf8');
    // Omit --usage-file so dispatch attempts hub, hits outage, and must fall back to the 3m-old exhausted cache.
    const r = runDispatch([
      '--role', 'axstack-author', '--lab', 'openai',
      '--settings', fx.settingsFile, '--cache-file', fx.cacheFile,
      '--capabilities', fx.capsFile, '--json',
    ]);
    expect(r.exitCode).toBe(2);
    expect(r.json.action).toBe('held');
    expect(r.json.pools.openai.state).toBe('exhausted');
    expect(r.json.pools.openai.stale).toBe(true);
    expect(readFileSync(fx.cacheFile, 'utf8')).toBe(before);

    // Help text must disclose possible live hub reads when --usage-file is omitted.
    const helpRes = runDispatch(['--help']);
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout.toLowerCase()).toContain('hub');
  });

  test.each([false, true])('council holds without all three labs (judge=%s)', (judge) => {
    const twoLabCaps = liveCapabilities();
    twoLabCaps.providers = twoLabCaps.providers.filter((p) => p.driverKind !== 'codex');
    const fx = makeFixture({ caps: twoLabCaps, usage: [] });
    const args = ['--council', ...(judge ? ['--judge'] : []), '--capabilities', fx.capsFile, ...fx.baseArgs];
    // A capability gap asks for a re-read first and holds once the re-read also lacks the lab.
    const first = runDispatch(args);
    expect([first.exitCode, first.json.action]).toEqual([2, 'reread']);
    const r = runDispatch([...args, '--capabilities-reread', fx.capsFile]);
    expect(r.exitCode).toBe(2);
    expect(r.json.action).toBe('held');
    expect(r.json.reason).toMatch(/incomplete council: missing proposal openai/);
    expect(r.json.proposals).toBeUndefined();
    expect(r.json.judges).toBeUndefined();
    expect(r.json.blindLabels).toBeUndefined();
    expect(r.json.judgeRubric).toBeUndefined();
  });
});

const collected = { kind: 'status', coverage: 'complete', ambiguous: false, facts: [{ id: 'build', state: 'pass' }] };

function classify(packet, fixture = {}, extra = [], withCatalog = true) {
  const { dir, baseArgs, capsFile, cacheFile } = makeFixture({ caps: liveCapabilities(), ...fixture });
  if (cacheFile) baseArgs.push('--cache-file', cacheFile);
  const path = join(dir, 'facts.json');
  writeFileSync(path, JSON.stringify(packet));
  return runDispatch(['--classify', path, ...baseArgs, ...(withCatalog ? ['--capabilities', capsFile] : []), ...extra]);
}

test.each(['status', 'monitoring', 'triage', 'sweep'])('dispatch classifies collected %s facts only', (kind) => {
  const { exitCode, json } = classify({ ...collected, kind });
  expect(exitCode).toBe(0);
  expect(json).toMatchObject({ action: 'pick', kind, grantsAuthority: false,
    target: { providerInstanceId: 'antigravity', model: 'gemini-helium', options: { thought_level: 'medium' } } });
  expect(json.delegateArgs).toBeUndefined();
});

test('classification ignores a disabled secondary provider but holds two eligible instances', () => {
  const caps = liveCapabilities();
  const secondary = { ...caps.providers[2], providerInstanceId: 'secondary', canRunChildTask: false };
  caps.providers.unshift(secondary);
  expect(classify(collected, { caps }).json).toMatchObject({ action: 'pick', target: { providerInstanceId: 'antigravity' } });
  secondary.canRunChildTask = true;
  expect(classify(collected, { caps }).json.action).toBe('held');
});

test('classification fallback requires live Neon medium and the same measured Google pool', () => {
  const caps = liveCapabilities({ googleModels: ['gemini-4-neon'] });
  expect(classify(collected, { caps }).json).toMatchObject({ action: 'pick', grantsAuthority: false,
    target: { model: 'gemini-4-neon', options: { thought_level: 'medium' } } });
  for (const fixture of [{ caps, usage: [] }, { caps, usage: [agy({ neonWeekly: 0 })] },
    { caps, cache: { version: 1, accounts: {}, holds: { google: iso(NOW + 60_000) } } },
    { usage: [{ ...agy({ neonWeekly: 0.9 }), checkedAt: iso(NOW - 391_000) }] },
    { caps: liveCapabilities({ google: false }) }, { caps: liveCapabilities({ googleEfforts: ['high'] }) }]) {
    expect(classify(collected, fixture).json).toMatchObject({ action: 'held', grantsAuthority: false });
  }
  expect(classify(collected, {}, [], false).exitCode).toBe(2);
  expect(classify(collected, {}, ['--role', 'axstack-sweeper']).exitCode).toBe(1);
});

test('uncertain, missing or out-of-scope classification inputs hold without a target', () => {
  for (const change of [{ coverage: 'partial' }, { ambiguous: true }, { ambiguous: undefined }, { kind: 'merge' },
    { facts: [] }, { facts: [{ id: 'ci', state: 'unknown' }] }, { facts: [...collected.facts, ...collected.facts] },
    { execute: true }]) {
    const { exitCode, json } = classify({ ...collected, ...change });
    expect(exitCode).toBe(2);
    expect(json).toMatchObject({ action: 'held', grantsAuthority: false, reason: expect.stringContaining('verification') });
    expect(json.target).toBeUndefined();
  }
});

// Opus 5.6 is the only Opus Axstack selects, so that no host silently launches a retired Opus 5.5 pin.
describe('Opus 5.6 pins', () => {
  const OPUS = 'claude-opus-5-6';
  const STALE = 'claude-opus-5-5';
  const both = [OPUS, STALE, 'claude-fable-5-2', 'claude-haiku-5-5'];
  const staleOnly = [STALE, 'claude-fable-5-2', 'claude-haiku-5-5'];
  // Claude has headroom and Neon is exhausted, so that every role with an Opus seat reaches it.
  const usage = [hub([account('c', 'claudeAgent', [weekly(10)]), account('x', 'codex', [weekly(30)])]), agy({ neonWeekly: 0 })];
  const roles = [
    ['axstack-owner', [], 'medium'],
    ['axstack-driver', ['--lab', 'claude'], 'medium'],
    ['axstack-author', ['--lab', 'claude'], 'high'],
    ['axstack-reviewer', ['--author-lab', 'openai', '--author-lab', 'google'], 'high'],
    ['axstack-sweeper', [], 'medium'],
  ];
  // Council keeps default Neon headroom, so that only the Claude seat decides the panel.
  const run = (claudeModels, args) => {
    const fx = makeFixture({ ...(args[0] === '--council' ? {} : { usage }), caps: liveCapabilities({ claudeModels }) });
    return runDispatch([...args, '--capabilities', fx.capsFile, ...fx.baseArgs]);
  };

  test.each(roles)('%s targets Opus 5.6 with unchanged effort', (role, flags, effort) => {
    const r = run(both, ['--role', role, ...flags]);
    expect(r.exitCode).toBe(0);
    expect(r.json.target).toEqual({ providerInstanceId: 'claudeAgent', model: OPUS, options: { effort } });
  });

  test.each(roles)('%s never falls back to Opus 5.5 when Opus 5.6 is absent', (role, flags) => {
    const r = run(staleOnly, ['--role', role, ...flags]);
    expect(r.json?.target?.model).not.toBe(STALE);
    expect(r.stdout).not.toContain(`"${STALE}"`);
    if (r.json.action === 'pick') expect(r.json.lab).not.toBe('claude');
    else expect([r.exitCode, r.json.action, r.json.reason]).toEqual([2, 'held', expect.stringContaining(`lacks model ${OPUS}`)]);
  });

  test.each(['alignment', 'tickets'])('Council %s Claude seat binds Opus 5.6 at high', (phase) => {
    const r = run(both, ['--council', '--phase', phase]);
    expect(r.exitCode).toBe(0);
    expect(r.json.proposals.find((s) => s.lab === 'claude').target)
      .toEqual({ providerInstanceId: 'claudeAgent', model: OPUS, options: { effort: 'high' } });
  });

  test.each(['alignment', 'tickets'])('Council %s holds instead of seating Opus 5.5 when Opus 5.6 is absent', (phase) => {
    const r = run(staleOnly, ['--council', '--phase', phase]);
    expect(r.exitCode).toBe(2);
    expect(['held', 'reread']).toContain(r.json.action);
    expect(r.json.reason).toContain(OPUS);
    expect(r.stdout).not.toContain(`"${STALE}"`);
  });

  // The research Claude seat moves to Sonnet 5.6 alone, so that no retired Sonnet 5.5 pin takes the seat.
  test('the research Claude seat binds Sonnet 5.6 at medium', () => {
    const r = run([OPUS, 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5'],
      ['--council', '--phase', 'research']);
    expect(r.exitCode).toBe(0);
    expect(r.json.proposals.find((s) => s.lab === 'claude').target)
      .toEqual({ providerInstanceId: 'claudeAgent', model: 'claude-sonnet-5-6', options: { effort: 'medium' } });
  });

  test('research holds instead of seating Sonnet 5.5 when Sonnet 5.6 is absent', () => {
    const r = run([OPUS, 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5'], ['--council', '--phase', 'research']);
    expect(r.exitCode).toBe(2);
    expect(['held', 'reread']).toContain(r.json.action);
    expect(r.json.reason).toContain('claude-sonnet-5-6');
    expect(r.stdout).not.toContain('"claude-sonnet-5-5"');
  });

  test('the Council Fable judge falls back only to Opus 5.6', () => {
    const fallback = run([OPUS, STALE, 'claude-haiku-5-5'], ['--council', '--phase', 'spec']);
    expect(fallback.exitCode).toBe(0);
    for (const seat of [fallback.json.proposals[0], fallback.json.judges[0]]) {
      expect(seat.target).toEqual({ providerInstanceId: 'claudeAgent', model: OPUS, options: { effort: 'high' } });
      expect(seat.fallback.from).toBe('claude-fable-5-2');
    }
    const stale = run([STALE, 'claude-haiku-5-5'], ['--council', '--phase', 'spec']);
    expect(stale.exitCode).toBe(2);
    expect(stale.stdout).not.toContain(`"${STALE}"`);
  });
});

test('Arena reuses the spec bindings for three fresh challengers and pins the nine-run check', () => {
  const fx = makeFixture({ caps: liveCapabilities() });
  const args = ['--council', '--arena', '--capabilities', fx.capsFile, ...fx.baseArgs];
  const result = runDispatch(args);
  expect(result.json).toMatchObject({ action: 'pick', phase: 'spec', arena: true, requiredCalls: 9,
    evidenceCheck: 'axstack dispatch --council --phase spec --arena --evidence FILE' });
  expect(result.json.challenges).toHaveLength(3);
  expect(result.json.challenges.map(s => s.delegateArgs.target)).toEqual(result.json.proposals.map(s => s.delegateArgs.target));
  expect(result.json.challenges.every(s => s.delegateArgs.role === 'review')).toBe(true);
  for (const flags of [['--council', '--phase', 'alignment'], ['--race', 'standard'], ['--role', 'axstack-author']]) {
    expect(runDispatch([...flags, '--arena', ...fx.baseArgs]).exitCode).toBe(1);
  }
});
