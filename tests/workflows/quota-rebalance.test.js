import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { readCache } from '../../skills/axstack/scripts/quota-cache.js';
import { planRebalance } from '../../skills/axstack/scripts/quota-rebalance.js';
import { account, agy, catalogs, hub, iso, NOW, settings, weekly } from './quota-fixtures.js';

const idle = { threadId: 'owner', environmentId: 'local', title: 'Planning', status: 'idle',
  role: 'axstack-owner', providerInstanceId: 'antigravity', model: 'gemini-4-neon',
  settled: false, archived: false, snoozed: false, pinned: false, activeRunId: null,
  parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
  pendingBackgroundTasks: [], pendingRequestCount: 0 };

function fixture(run) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/rebalance-`);
  const put = (name, value) => {
    fs.writeFileSync(`${dir}/${name}`, JSON.stringify(value));
    return `${dir}/${name}`;
  };
  try {
    const cache = `${dir}/quota.json`;
    const config = put('settings.json', settings());
    for (const c of catalogs()) put(`${c.instanceId}.json`, c);
    const cli = (...args) => Bun.spawnSync([process.execPath, `${import.meta.dir}/../../bin/axstack-quota.js`, 'rebalance', ...args],
      { cwd: dir, env: { HOME: dir, TMPDIR: dir } });
    // Claude sits at +5, so that Opus trails Astra and owner moves exercise the threshold against Astra.
    const usage = (gap = 20) => [hub([account('c', 'claudeAgent', [weekly(45)]), account('x', 'codex', [weekly(50 - gap)])]),
      { ...agy(), buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.5 }] }];
    const plan = (threads, snapshots = usage(), ...flags) => {
      const r = cli('--threads', put('threads.json', threads), '--usage-file', put('usage.json', snapshots),
        '--settings', config, '--now', iso(NOW), '--catalog-dir', dir, '--cache-file', cache, '--json', ...flags);
      expect(r.exitCode, r.stderr.toString()).toBe(0);
      return JSON.parse(r.stdout.toString());
    };
    return run({ cli, plan, put, usage, cache, dir });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('eligible owners and drivers emit T3 selections while busy, inactive, child and pinned threads stay put', () =>
  fixture(({ plan }) => {
    const rows = [
      ['inactive-or-subagent', { settled: true }], ['inactive-or-subagent', { archived: true }],
      ['inactive-or-subagent', { parentThreadId: 'parent' }], ['busy', { activeRunId: 'run' }],
      ...['running', 'starting', 'preparing', 'queued'].map((status) => ['busy', { status }]),
      ['pinned', { pinnedModel: true }], ['pinned', { model: 'gpt-6.2-sol' }],
    ];
    const result = plan([idle, { ...idle, title: 'Driver: work', threadId: 'title',
      status: 'completed', role: 'axstack-driver', environmentId: undefined },
      { ...idle, threadId: 'role', role: 'axstack-driver' },
      ...rows.map(([, fields], i) => ({ ...idle, threadId: String(i), ...fields }))]);
    expect(result.skipped.map(({ threadId, reason }) => [threadId, reason])).toEqual(rows.map(([why], i) => [String(i), why]));
    expect(result.switches).toHaveLength(3);
    expect(result.switches[1]).not.toHaveProperty('environmentId');
    expect(result.switches[0]).toEqual({ threadId: 'owner', environmentId: 'local', title: 'Planning', role: 'axstack-owner',
      reason: 'headroom-gap', from: { lab: 'google', model: 'gemini-4-neon' }, to: { lab: 'openai',
        target: { providerInstanceId: 'codex', model: 'gpt-6.3-astra', options: { reasoningEffort: 'high' } },
        modelSelection: { provider: 'codex', instanceId: 'codex', model: 'gpt-6.3-astra', options: { reasoningEffort: 'high' } } } });
    for (const s of result.switches.slice(1)) expect(s).toMatchObject({ role: 'axstack-driver', to: { lab: 'openai',
      modelSelection: { model: 'gpt-6.3-astra', options: { reasoningEffort: 'high' } } } });
  }));

test('20 points is inclusive, unknown pools and unavailable catalogs cannot cause a switch', () =>
  fixture(({ plan, usage, dir }) => {
    expect(plan([idle], usage(19)).switches).toEqual([]);
    expect(plan([idle], usage(19), '--threshold', '19').switches).toHaveLength(1);
    expect(plan([idle], usage(20)).switches).toHaveLength(1);
    expect(plan([{ ...idle, providerInstanceId: 'codex', model: 'gpt-6.3-astra' }]).switches).toEqual([]);
    expect(plan([idle], []).skipped[0].reason).toBe('all-pools-unknown');
    fs.unlinkSync(`${dir}/codex.json`);
    expect(plan([idle]).switches).toEqual([]);
  }));

test('only challengers meeting the idle threshold compete for a role preference', () =>
  fixture(({ plan }) => {
    const usage = (claude, openai) => [hub([account('c', 'claudeAgent', [weekly(50 - claude)]),
      account('x', 'codex', [weekly(50 - openai)])]), agy({ neonWeekly: 0.5 })];
    expect(plan([idle], usage(17, 20)).switches[0]?.to.lab).toBe('openai');
    expect(plan([idle], usage(20, 23)).switches[0]?.to.lab).toBe('claude');
    const driver = { ...idle, role: 'axstack-driver' };
    expect(plan([driver], usage(20, 17)).switches[0]?.to.lab).toBe('claude');
    expect(plan([driver], usage(15, 14), '--threshold', '15').switches[0]?.to.lab).toBe('claude');
    const opus = { ...idle, providerInstanceId: 'claudeAgent', model: 'claude-opus-5-6' };
    expect(plan([opus], usage(0, 0), '--threshold', '0').skipped[0]?.reason).toBe('same-lab');
  }));

test('the idle threshold includes a 20-point lead from a fractional weekly reading', () =>
  fixture(({ plan }) => {
    const owner = { ...idle, providerInstanceId: 'codex', model: 'gpt-6.3-astra' };
    const usage = (neonWeekly) => [hub([account('x', 'codex', [weekly(50)])]), agy({ neonWeekly })];
    expect(plan([owner], usage(0.7)).switches[0]?.to.lab).toBe('google');
    expect(plan([owner], usage(0.69999)).switches).toEqual([]);
  }));

test('record is opt-in, prunes only old ids and survives status refreshes until the 3-hour boundary', () =>
  fixture(({ plan, cache, put, usage, dir }) => {
    expect(plan([idle]).switches).toHaveLength(1);
    expect(fs.existsSync(cache)).toBe(false);
    const fresh = iso(NOW - 7 * 86400000);
    put('quota.json', { version: 1, accounts: {}, holds: { claude: iso(NOW + 1000) },
      rebalance: { recent: fresh, old: iso(NOW - 7 * 86400000 - 1), boundary: iso(NOW - 180 * 60000) } });
    const before = fs.readFileSync(cache, 'utf8');
    expect(plan([{ ...idle, threadId: 'boundary' }]).switches).toHaveLength(1);
    expect(fs.readFileSync(cache, 'utf8')).toBe(before);
    expect(plan([idle], usage(), '--record').switches).toHaveLength(1);
    const read = () => JSON.parse(fs.readFileSync(cache, 'utf8'));
    expect(read().rebalance).toEqual({ recent: fresh, owner: iso(NOW), boundary: iso(NOW - 180 * 60000) });
    expect(read().holds.claude).toBe(iso(NOW + 1000));
    const r = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../bin/axstack-quota.js`, 'status', '--usage-file',
      `${dir}/usage.json`, '--cache-file', cache, '--now', iso(NOW)], { env: { HOME: dir } });
    expect(r.exitCode).toBe(0);
    expect(read().rebalance.owner).toBe(iso(NOW));
    expect(plan([idle]).skipped[0].reason).toBe('cooldown');
    expect(plan([idle], usage(), '--cooldown-mins', '0').switches).toHaveLength(1);
    expect(fs.existsSync(`${cache}.lock`)).toBe(false);
  }));

test('emergency exits ignore recent switches and thresholds and need a healthy destination', () =>
  fixture(({ plan, put, usage }) => {
    put('quota.json', { version: 1, accounts: {}, holds: {}, rebalance: { owner: iso(NOW - 1) } });
    for (const [weeklyLeft, sessionLeft] of [[0, 0.9], [0.8, 0.05], [0.05, 0.9]]) {
      const google = { kind: 'antigravity', buckets: [
        { id: 'gemini-weekly', window: 'weekly', remaining_fraction: weeklyLeft },
        { id: 'gemini-5h', window: '5h', remaining_fraction: sessionLeft }] };
      const r = plan([idle], [usage()[0], google], '--threshold', '100');
      expect(r.switches[0]).toMatchObject({ reason: 'emergency-pool-blocked', to: { lab: 'openai' } });
      const spent = hub([account('x', 'codex', [weekly(80)]), account('c', 'claudeAgent', [weekly(20)])]);
      expect(plan([idle], [spent, google]).switches[0].to.lab).toBe('claude');
    }
  }));

test('rebalance validates input before writing and documents its side effects', () =>
  fixture(({ cli, put }) => {
    const threads = put('threads.json', [idle]);
    const usage = put('usage.json', []);
    const help = cli('--help').stdout.toString();
    for (const flag of ['rebalance', '--threads', '--threshold', '--cooldown-mins', '--record', 't3_thread_configure']) {
      expect(help).toContain(flag);
    }
    expect(cli('--usage-file', usage).exitCode).toBe(1);
    for (const extra of [['--threshold', '-1'], ['--cooldown-mins', 'wat'], ['--cache-file', threads]]) {
      expect(cli('--threads', threads, '--usage-file', usage, '--record', ...extra).exitCode).toBe(1);
    }
    expect(fs.readFileSync(threads, 'utf8')).toBe(JSON.stringify([idle]));
  }));

test('blocked owners and drivers exit to measured healthy headroom even when unknown or behind labs compete', () => {
  const owner = { ...idle, providerInstanceId: 'my-google' };
  const config = settings();
  config.providerInstances['my-google'] = config.providerInstances.antigravity;
  delete config.providerInstances.antigravity;
  const pools = { google: { state: 'exhausted', headroom: -45 }, openai: { state: 'unknown', headroom: 0 },
    claude: { state: 'ok', headroom: -7 } };
  const input = { threads: [owner, { ...owner, threadId: 'd', role: 'axstack-driver' }], pools, settings: config, now: NOW };
  const before = JSON.stringify(input);
  const plan = planRebalance(input);
  // Opus is a normal owner candidate, so that the owner leaves a blocked Neon like the driver.
  expect(plan.switches.map((s) => [s.threadId, s.from.lab, s.to.lab])).toEqual([['owner', 'google', 'claude'], ['d', 'google', 'claude']]);
  expect(JSON.stringify(input)).toBe(before);
  expect(planRebalance(input)).toEqual(plan);
  pools.claude = { state: 'behind', headroom: -15 };
  expect(planRebalance(input).switches).toEqual([]);
});

test('emergency eligibility takes precedence over the normal Astra tie-break', () => {
  const pools = { google: { state: 'reserve', headroom: -47 }, openai: { state: 'behind', headroom: -11 },
    claude: { state: 'ok', headroom: -9 } };
  const result = planRebalance({ threads: [{ ...idle, role: 'axstack-driver' }], now: NOW, pools });
  expect(result.switches[0]?.to.lab).toBe('claude');
});

test('waiting parents, delegated drivers and non-idle reads never move', () =>
  fixture(({ plan }) => {
    const cases = [
      { pinned: true }, { snoozed: true }, { pendingRequestCount: 1 }, { blockedOnThreadWait: true },
      { pendingBackgroundTasks: [{ kind: 'subagent' }] }, { relationshipToParent: 'subagent' },
      { role: 'axstack-driver', parentThreadId: 'parent' }, { threadId: 'thread:delegated-task:child' },
      ...['waiting', 'failed', 'interrupted', 'cancelled', 'rolled_back', 'other'].map((status) => ({ status })),
    ];
    const rows = cases.map((fields, i) => ({ ...idle, threadId: String(i), ...fields }));
    const result = plan([idle, ...rows]);
    expect(result.switches.map((s) => s.threadId)).toEqual(['owner']);
    expect(result.skipped.map((s) => s.threadId)).toEqual(rows.map((t) => t.threadId));
  }));

test('each missing lifecycle or binding field independently prevents a switch', () =>
  fixture(({ plan }) => {
    const required = ['title', 'status', 'settled', 'archived', 'snoozed', 'pinned', 'activeRunId', 'parentThreadId',
      'relationshipToParent', 'blockedOnThreadWait', 'pendingBackgroundTasks', 'pendingRequestCount', 'model', 'providerInstanceId'];
    const rows = required.map((key) => ({ ...idle, threadId: key, [key]: undefined }));
    const malformed = [{ title: 9 }, { pendingBackgroundTasks: { length: 0 } }, { pinnedModel: 'true' },
      { providerInstanceId: ['antigravity'] }];
    const result = plan([idle, ...rows, ...malformed.map((fields, i) => ({ ...idle, threadId: String(i), ...fields }))]);
    expect(result.switches.map((s) => s.threadId)).toEqual(['owner']);
    expect(result.skipped).toHaveLength(required.length + malformed.length);
  }));

test('only caller-identified owners and drivers with matching native models qualify', () =>
  fixture(({ plan, usage }) => {
    const cases = [
      { role: undefined }, { role: undefined, title: 'Driver: Ordinary chat' },
      { role: 'axstack-reviewer', title: 'Driver: work' }, { role: 'axstack-author' }, { role: 'other' },
      { model: 'claude-opus-5-6' }, { model: 'custom' }, { providerInstanceId: 'unknown' },
      ...['Worker', 'Reviewer', 'Researcher', 'Subagent', 'Needs you'].map((name) => ({ title: name + ': work' })),
    ];
    const result = plan([idle, ...cases.map((fields, i) => ({ ...idle, threadId: String(i), ...fields }))]);
    expect(result.switches.map((s) => s.threadId)).toEqual(['owner']);
    const models = ['claude-opus-5-6', 'claude-haiku-5-5', 'claude-fable-5-2'];
    const spent = hub([account('c', 'claudeAgent', [weekly(100)]), account('x', 'codex', [weekly(5)])]);
    const claude = plan(models.map((model) => ({ ...idle, model, threadId: model, providerInstanceId: 'claudeAgent' })),
      [spent, usage()[1]]);
    expect(claude.switches.map((s) => s.threadId)).toEqual(['claude-opus-5-6']);
  }));

test('duplicate IDs cannot schedule two switches or hide a later busy read', () =>
  fixture(({ plan }) => {
    for (const second of [idle, { ...idle, status: 'waiting' }]) {
      const result = plan([idle, second, { ...idle, threadId: 'unique' }]);
      expect(result.switches.map((s) => s.threadId)).toEqual(['unique']);
      expect(result.skipped.map((s) => s.reason)).toEqual(['duplicate-thread', 'duplicate-thread']);
    }
  }));

test('a normal move requires measured headroom on both sides', () => {
  const pools = { openai: { state: 'ok', headroom: 30 }, claude: { state: 'ok', headroom: 10 } };
  for (const google of [{ state: 'unknown', headroom: 0 }, { state: 'ok' }, undefined]) {
    const plan = planRebalance({ threads: [idle], pools: { ...pools, google }, now: NOW });
    expect(plan.switches).toEqual([]);
    expect(plan.skipped[0].reason).toBe('unknown-current-pool');
  }
  const plan = planRebalance({ threads: [idle], pools: { google: { state: 'behind', headroom: -30 },
    openai: { state: 'ok' } }, now: NOW });
  expect(plan.switches).toEqual([]);
});

test('fixture flags fail before any cache refresh or history pruning', () =>
  fixture(({ cli, put, cache }) => {
    const threads = put('threads.json', [idle]);
    const usage = put('usage.json', []);
    const args = ['--threads', threads, '--record', '--json'];
    put('quota.json', { version: 1, accounts: {}, holds: {}, rebalance: { recent: iso(NOW) } });
    const before = fs.readFileSync(cache, 'utf8');
    const future = cli(...args, '--now', '2099-01-01T00:00:00Z', '--cache-file', cache);
    const missing = cli(...args, '--usage-file', usage);
    expect([future.exitCode, missing.exitCode]).toEqual([1, 1]);
    expect(future.stderr.toString()).toContain('--now requires --usage-file');
    expect(missing.stderr.toString()).toContain('--cache-file');
    expect(fs.readFileSync(cache, 'utf8')).toBe(before);
  }));

test('invalid history containers cannot introduce phantom cooldowns or erase holds', () =>
  fixture(({ plan, put, cache, usage }) => {
    const holds = { claude: iso(NOW + 1000) };
    for (const rebalance of [[iso(NOW)], 'bad', null, 2]) {
      put('quota.json', { version: 1, accounts: {}, holds, rebalance });
      expect(readCache(cache).rebalance ?? {}).toEqual({});
      expect(plan([{ ...idle, threadId: '0' }], usage(), '--record').switches).toHaveLength(1);
      expect(readCache(cache)).toMatchObject({ holds, rebalance: { 0: iso(NOW) } });
    }
  }));
