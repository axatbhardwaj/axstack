import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { planRebalance } from '../../skills/axstack/scripts/quota-rebalance.js';
import { account, agy, catalogs, hub, iso, NOW, settings, weekly } from './quota-fixtures.js';

const idle = { threadId: 'owner', environmentId: 'local', title: 'Planning', status: 'idle',
  providerInstanceId: 'antigravity', model: 'gemini-4-neon', parentThreadId: null, activeRunId: null };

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
    const usage = (gap = 20) => [hub([account('c', 'claudeAgent', [weekly(5)]), account('x', 'codex', [weekly(50 - gap)])]),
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
    const result = plan([idle, { ...idle, title: 'dRiver: work', threadId: 'title' },
      { ...idle, threadId: 'role', role: 'axstack-driver' },
      ...rows.map(([, fields], i) => ({ ...idle, threadId: String(i), ...fields }))]);
    expect(result.skipped.map(({ threadId, reason }) => [threadId, reason])).toEqual(rows.map(([why], i) => [String(i), why]));
    expect(result.switches).toHaveLength(3);
    expect(result.switches[0]).toEqual({ threadId: 'owner', environmentId: 'local', title: 'Planning', role: 'axstack-owner',
      reason: 'headroom-gap', from: { lab: 'google', model: 'gemini-4-neon' }, to: { lab: 'openai',
        target: { providerInstanceId: 'codex', model: 'gpt-6.3-astra', options: { reasoningEffort: 'high' } },
        modelSelection: { provider: 'codex', instanceId: 'codex', model: 'gpt-6.3-astra', options: { reasoningEffort: 'high' } } } });
    for (const s of result.switches.slice(1)) expect(s).toMatchObject({ role: 'axstack-driver', to: { lab: 'claude',
      modelSelection: { model: 'claude-opus-5-5', options: { effort: 'high' } } } });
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

test('emergency exits ignore recent switches and thresholds, with Opus only after both owner labs fail', () =>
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

test('a blocked driver exits to measured healthy headroom even when unknown or behind labs compete', () => {
  const owner = { ...idle, model: 'custom', providerInstanceId: 'my-google' };
  const config = settings();
  config.providerInstances['my-google'] = config.providerInstances.antigravity;
  delete config.providerInstances.antigravity;
  const pools = { google: { state: 'exhausted', headroom: -45 }, openai: { state: 'unknown', headroom: 0 },
    claude: { state: 'ok', headroom: -7 } };
  const input = { threads: [owner, { ...owner, threadId: 'd', role: 'axstack-driver' }], pools, settings: config, now: NOW };
  const before = JSON.stringify(input);
  const plan = planRebalance(input);
  expect(plan.switches.map((s) => [s.threadId, s.from.lab, s.to.lab])).toEqual([['d', 'google', 'claude']]);
  expect(plan.skipped[0].reason).toBe('all-pools-unknown');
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
