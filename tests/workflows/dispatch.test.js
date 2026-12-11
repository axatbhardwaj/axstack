import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempDir } from '../temp-dir.js';
import { account, agy, catalogs, hub, iso, NOW, scoped, settings, weekly } from './quota-fixtures.js';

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
  codexModels = ['gpt-6.3-astra', 'gpt-6.2-sol'],
  claudeModels = ['claude-opus-5-5', 'claude-fable-5-2', 'claude-haiku-5-5'],
  googleModels = ['gemini-4-neon'],
  codexEfforts = ['low', 'medium', 'high', 'xhigh'],
  claudeEfforts = ['low', 'medium', 'high'],
  googleEfforts = ['low', 'medium', 'high'],
} = {}) {
  return {
    providers: [
      {
        providerInstanceId: 'codex',
        driverKind: 'codex',
        canRunChildTask: codex,
        models: codexModels.map((id) => ({ id, options: [{ id: 'reasoningEffort', values: codexEfforts }] })),
      },
      {
        providerInstanceId: 'claudeAgent',
        driverKind: 'claudeAgent',
        canRunChildTask: claude,
        models: claudeModels.map((id) => ({ id, options: [{ id: 'effort', values: claudeEfforts }] })),
      },
      {
        providerInstanceId: 'antigravity',
        driverKind: 'antigravity',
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
      'read-only', '0', '1', '2',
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
      model: 'gpt-6.3-astra',
      options: { reasoningEffort: 'high' },
    });
    expect(r.json.modelSelection).toEqual({
      provider: 'codex',
      instanceId: 'codex',
      model: 'gpt-6.3-astra',
      options: { reasoningEffort: 'high' },
    });
    expect(r.json.delegateArgs).toEqual({
      role: 'implementation',
      isolation: 'worktree',
      target: r.json.target,
    });
  });

  test('axstack-driver emits t3_thread_launch with worktree workspaceStrategy', () => {
    const fx = makeFixture();
    const r = runDispatch(['--role', 'axstack-driver', '--lab', 'claude', ...fx.baseArgs]);
    expect(r.exitCode).toBe(0);
    expect(r.json.action).toBe('pick');
    expect(r.json.lab).toBe('claude');
    expect(r.json.launchMode).toBe('t3_thread_launch');
    expect(r.json.isolation).toBe('worktree');
    expect(r.json.workspaceStrategy).toEqual({ type: 'worktree', startFromOrigin: true });
    expect(r.json.modelSelection).toEqual({
      provider: 'claudeAgent',
      instanceId: 'claudeAgent',
      model: 'claude-opus-5-5',
      options: { effort: 'high' },
    });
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

  test('axstack-scout 80k promotion and axstack-verifier Sol/Astra pin', () => {
    const fx = makeFixture();
    const smallScout = runDispatch(['--role', 'axstack-scout', '--tokens', '80000', ...fx.baseArgs]);
    expect(smallScout.exitCode).toBe(0);
    expect(smallScout.json.target.model).toBe('claude-haiku-5-5');
    expect(smallScout.json.target.options).toEqual({ effort: 'medium' });

    const bigScout = runDispatch(['--role', 'axstack-scout', '--tokens', '80001', ...fx.baseArgs]);
    expect(bigScout.exitCode).toBe(0);
    expect(bigScout.json.target.model).toBe('claude-opus-5-5');
    expect(bigScout.json.target.options).toEqual({ effort: 'medium' });

    const verifierBrowser = runDispatch(['--role', 'axstack-verifier', '--mode', 'browser', ...fx.baseArgs]);
    expect(verifierBrowser.exitCode).toBe(0);
    expect(verifierBrowser.json.target.model).toBe('gpt-6.2-sol');
    expect(verifierBrowser.json.target.options).toEqual({ reasoningEffort: 'high' });

    const verifierVideo = runDispatch(['--role', 'axstack-verifier', '--mode', 'video', ...fx.baseArgs]);
    expect(verifierVideo.exitCode).toBe(0);
    expect(verifierVideo.json.target.model).toBe('gpt-6.3-astra');
  });

  test('--capabilities skips unavailable provider/model and re-picks when multi-lab', () => {
    const fx = makeFixture({
      caps: liveCapabilities({ codexModels: ['gpt-6.2-sol'] }), // lacks gpt-6.3-astra
    });
    const r = runDispatch(['--role', 'axstack-author', '--capabilities', fx.capsFile, ...fx.baseArgs]);
    expect(r.exitCode).toBe(0);
    expect(r.json.lab).not.toBe('openai');
    expect(r.json.excluded.some((e) => e.lab === 'openai' && /gpt-6\.3-astra/.test(e.reason))).toBe(true);
  });

  test('--capabilities holds with exit 2 (never silently substitutes) on pinned or unavailable targets', () => {
    // 1. Pinned lab lacks model
    const fxMissingModel = makeFixture({
      caps: liveCapabilities({ codexModels: ['gpt-6.2-sol'] }),
    });
    const pinned = runDispatch([
      '--role', 'axstack-author', '--lab', 'openai', '--capabilities', fxMissingModel.capsFile, ...fxMissingModel.baseArgs,
    ]);
    expect(pinned.exitCode).toBe(2);
    expect(pinned.json.action).toBe('held');
    expect(pinned.json.reason).toMatch(/capability|gpt-6\.3-astra/i);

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
    const fxNoHigh = makeFixture({
      caps: liveCapabilities({ codexEfforts: ['low', 'medium'] }),
    });
    const noHigh = runDispatch([
      '--role', 'axstack-verifier', '--mode', 'device', '--capabilities', fxNoHigh.capsFile, ...fxNoHigh.baseArgs,
    ]);
    expect(noHigh.exitCode).toBe(2);
    expect(noHigh.json.action).toBe('held');
    expect(noHigh.json.reason).toMatch(/capability|reasoningEffort=high/i);
  });

  test('--council emits 3 blind high seats and --judge adds blindLabels and arena rubric', () => {
    const fx = makeFixture({ caps: liveCapabilities() });
    const fast = runDispatch(['--council', '--capabilities', fx.capsFile, ...fx.baseArgs]);
    expect(fast.exitCode).toBe(0);
    expect(fast.json.action).toBe('pick');
    expect(fast.json.mode).toBe('fast-council');
    expect(fast.json.seats).toHaveLength(3);
    expect(fast.json.seats.map((s) => s.lab).sort()).toEqual(['claude', 'google', 'openai']);
    for (const seat of fast.json.seats) {
      expect(seat.delegateArgs).toEqual({
        role: 'design',
        isolation: 'shared',
        target: seat.target,
      });
      expect(Object.values(seat.target.options)).toEqual(['high']);
    }
    expect(fast.json.blindLabels).toBeUndefined();

    const judge = runDispatch(['--council', '--judge', '--capabilities', fx.capsFile, ...fx.baseArgs]);
    expect(judge.exitCode).toBe(0);
    expect(judge.json.mode).toBe('arena-judge');
    expect(judge.json.blindLabels).toEqual(['A', 'B', 'C']);
    expect(judge.json.judgeRubric).toMatchObject({
      forcedRank: ['#1', '#2', '#3'],
      bannedScoring: '1-10',
    });
    expect(judge.json.judgeRubric.requiredSections).toEqual(
      expect.arrayContaining(['forced-rank', 'dealbreakers', 'best-idea-to-steal']),
    );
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
});
