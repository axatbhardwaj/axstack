import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { account, catalogs, hub, iso, NOW, session, settings, weekly } from './quota-fixtures.js';

// End-to-end role preferences through the CLI on reset-timed fixture windows.
// A weekly window with L hours left of 168 earns 100 x (1 - L/168) - used headroom.
const bin = `${import.meta.dir}/../../bin/axstack-quota.js`;
const hours = (h) => iso(NOW + h * 3600000);
const neon = (remaining, left = 84, sessionRemaining = 0.9) => ({ id: 'agy', kind: 'antigravity', checkedAt: iso(NOW),
  buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: remaining, reset_time: hours(left) },
    { id: 'gemini-5h', window: '5h', remaining_fraction: sessionRemaining, reset_time: hours(2) }] });
// Claude, Codex and Neon at 30% used with 84h left: every pool sits at +20 headroom.
const even = ({ claude = [weekly(30)], codex = [weekly(30)], google = neon(0.7) } = {}) =>
  [hub([account('c', 'claudeAgent', claude), account('x', 'codex', codex)]), google];

function withHome(run) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/preference-pacing-`);
  const put = (name, value) => { fs.writeFileSync(`${dir}/${name}`, JSON.stringify(value)); return `${dir}/${name}`; };
  for (const c of catalogs()) put(`${c.instanceId}.json`, c);
  const quota = (command, usage, ...flags) => {
    const p = Bun.spawnSync([process.execPath, bin, command, '--usage-file', put('usage.json', usage),
      '--now', iso(NOW), '--catalog-dir', dir, '--json', ...flags], { cwd: dir, env: { HOME: dir, TMPDIR: dir } });
    expect([0, 2], p.stderr.toString()).toContain(p.exitCode);
    return JSON.parse(p.stdout.toString());
  };
  const pick = (role, usage, ...flags) => quota('pick', usage, '--role', role, '--settings', put('s.json', settings()), ...flags);
  try { return run({ dir, put, quota, pick }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const model = (r) => r.target?.model;

test('an earlier weekly reset outpaces the author Sol preference; even pacing lets Sol win the band', () =>
  withHome(({ pick }) => {
    expect(model(pick('axstack-author', even()))).toBe('gpt-6.2-sol');
    expect(model(pick('axstack-driver', even()))).toBe('gpt-6.3-astra');
    expect(model(pick('axstack-owner', even()))).toBe('claude-opus-5-5');
    // Claude resets in 24h instead of 84h: +55.7 beats Sol at +20 outside the band.
    expect(model(pick('axstack-author', even({ claude: [weekly(30, 24)] })))).toBe('claude-opus-5-5');
    // Opus 3 points ahead stays inside the inclusive band; 4 points leaves it.
    expect(model(pick('axstack-author', even({ claude: [weekly(27)] })))).toBe('gpt-6.2-sol');
    expect(model(pick('axstack-author', even({ claude: [weekly(26)] })))).toBe('claude-opus-5-5');
    // Reset timing outside the band also beats a purpose preference.
    expect(model(pick('axstack-author', even({ codex: [weekly(30, 24)] }), '--purpose', 'investigation'))).toBe('gpt-6.3-astra');
  }));

test('purposes and pins steer only near-ties on real windows', () => withHome(({ pick }) => {
  for (const role of ['axstack-driver', 'axstack-author']) {
    const r = pick(role, even(), '--purpose', 'performance');
    expect([r.purpose, model(r)]).toEqual(['performance', 'gemini-4-neon']);
    expect(model(pick(role, even(), '--purpose', 'investigation', '--lab', 'openai'))).toBe('gpt-6.3-astra');
  }
  expect(model(pick('axstack-reviewer', even(), '--author-lab', 'claude'))).toBe('gpt-6.3-astra');
  expect(model(pick('axstack-reviewer', even(), '--author-lab', 'openai'))).toBe('gemini-4-neon');
  expect(model(pick('axstack-reviewer', even(), '--author-lab', 'claude', '--purpose', 'peer'))).toBe('gemini-4-neon');
  expect(model(pick('axstack-reviewer', even(), '--author-lab', 'openai', '--author-lab', 'google'))).toBe('claude-opus-5-5');
}));

test('session limits, exhaustion, reserve and holds remove a preferred lab before the band', () =>
  withHome(({ put, pick }) => {
    for (const [codex, reason] of [[[weekly(30), session(92)], 'pool throttled'], [[weekly(99.5)], 'pool exhausted'],
      [[weekly(92)], 'pool reserve']]) {
      const r = pick('axstack-author', even({ codex }));
      expect(model(r)).toBe('claude-opus-5-5');
      expect(r.excluded).toContainEqual({ lab: 'openai', model: 'gpt-6.2-sol', reason });
    }
    // A manual hold exhausts the pool even while its windows read +20.
    const cache = put('quota.json', { version: 1, accounts: {}, holds: { openai: hours(1) } });
    const held = pick('axstack-author', even(), '--cache-file', cache);
    expect(model(held)).toBe('claude-opus-5-5');
    expect(held.excluded).toContainEqual({ lab: 'openai', model: 'gpt-6.2-sol', reason: 'pool exhausted' });
  }));

test('saved default paces Opus beside the incumbent with the 10-point guard and reset timing', () =>
  withHome(({ put, quota }) => {
    const run = (usage, current = settings().defaultModelSelection) => quota('default', usage,
      '--settings', put('s.json', { ...settings(), defaultModelSelection: current }), '--dry-run');
    const opus = { instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'medium' }] };
    expect(run(even({ claude: [weekly(20)] }))).toMatchObject({ action: 'update', lab: 'claude', selection: opus });
    expect(run(even({ claude: [weekly(21)] }))).toMatchObject({ action: 'unchanged', selection: { model: 'gemini-4-neon' } });
    // An earlier Codex reset gives Astra a 35.7-point lead over an Opus incumbent.
    expect(run(even({ codex: [weekly(30, 24)] }), opus)).toMatchObject({ action: 'update', lab: 'openai' });
    expect(run(even({ codex: [weekly(21)] }), opus)).toMatchObject({ action: 'unchanged', selection: opus });
    // Opus at +30 clears the lead over Neon at +20; Astra at +27 does not, so its preference cannot switch.
    expect(run(even({ claude: [weekly(20)], codex: [weekly(23)] }))).toMatchObject({ action: 'update', lab: 'claude' });
    // With Neon throttled Opus 2 points back still wins the band.
    const r = run(even({ codex: [weekly(28)], google: neon(0.7, 84, 0.05) }));
    expect(r).toMatchObject({ action: 'update', lab: 'claude' });
  }));

test('rebalance moves an idle owner to Opus only past the 20-point threshold', () => withHome(({ put, quota }) => {
  const owner = { threadId: 'owner', environmentId: 'local', title: 'Planning', status: 'idle',
    role: 'axstack-owner', providerInstanceId: 'antigravity', model: 'gemini-4-neon',
    settled: false, archived: false, snoozed: false, pinned: false, activeRunId: null,
    parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
    pendingBackgroundTasks: [], pendingRequestCount: 0 };
  const plan = (usage) => quota('rebalance', usage, '--threads', put('threads.json', [owner]),
    '--settings', put('s.json', settings()));
  const moved = plan(even({ claude: [weekly(10)] }));
  expect(moved.switches).toHaveLength(1);
  expect(moved.switches[0].to).toMatchObject({ lab: 'claude', target: { model: 'claude-opus-5-5', options: { effort: 'medium' } } });
  expect(plan(even({ claude: [weekly(11)] })).skipped[0].reason).toBe('insufficient-headroom');
}));
