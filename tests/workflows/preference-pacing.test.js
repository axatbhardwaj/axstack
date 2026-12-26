import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { account, catalogs, hub, iso, NOW, session, settings, weekly } from './quota-fixtures.js';

// End-to-end role preferences through the CLI on reset-timed fixture windows.
// A weekly window with L hours left of 168 earns (remaining / max(L, 16.8)) / (100/168) quotaPressure.
const bin = `${import.meta.dir}/../../bin/axstack-quota.js`;
const hours = (h) => iso(NOW + h * 3600000);
const neon = (remaining, left = 84, sessionRemaining = 0.9) => ({ id: 'agy', kind: 'antigravity', checkedAt: iso(NOW),
  buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: remaining, reset_time: hours(left) },
    { id: 'gemini-5h', window: '5h', remaining_fraction: sessionRemaining, reset_time: hours(2) }] });
// Claude, Codex and Neon at 30% used with 84h left: every pool sits at 1.40x quotaPressure.
const even = ({ claude = [weekly(30)], codex = [weekly(30)], google = neon(0.7) } = {}) =>
  [hub([account('c', 'claudeAgent', claude), account('x', 'codex', codex)]), google];

function withHome(run) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/preference-pacing-`);
  const put = (name, value) => { fs.writeFileSync(`${dir}/${name}`, JSON.stringify(value)); return `${dir}/${name}`; };
  const catalogDir = `${dir}/caches`;
  fs.mkdirSync(catalogDir);
  for (const c of catalogs()) put(`caches/${c.instanceId}.json`, c);
  const quota = (command, usage, ...flags) => {
    const p = Bun.spawnSync([process.execPath, bin, command, '--usage-file', put('usage.json', usage),
      '--now', iso(NOW), '--catalog-dir', catalogDir, '--json', ...flags], { cwd: dir, env: { HOME: dir, TMPDIR: dir } });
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
    expect(model(pick('axstack-owner', even()))).toBe('claude-opus-5-6');
    // Claude resets in 24h instead of 84h: 4.90x beats Sol at 1.40x outside the band.
    expect(model(pick('axstack-author', even({ claude: [weekly(30, 24)] })))).toBe('claude-opus-5-6');
    // At 1.48x top (26% used), 0.06x band floor is 1.48 * 0.94 = 1.3912x -> Sol (1.40x) stays inside.
    // At 1.50x top (25% used), 0.06x band floor is 1.50 * 0.94 = 1.41x -> Sol (1.40x) leaves the band.
    expect(model(pick('axstack-author', even({ claude: [weekly(26)] })))).toBe('gpt-6.2-sol');
    expect(model(pick('axstack-author', even({ claude: [weekly(25)] })))).toBe('claude-opus-5-6');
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
  expect(model(pick('axstack-reviewer', even(), '--author-lab', 'openai', '--author-lab', 'google'))).toBe('claude-opus-5-6');
}));

test('session limits, exhaustion, reserve and holds remove a preferred lab before the band', () =>
  withHome(({ put, pick }) => {
    for (const [codex, reason] of [[[weekly(30), session(92)], 'pool throttled'], [[weekly(99.5)], 'pool exhausted'],
      [[weekly(92)], 'pool reserve']]) {
      const r = pick('axstack-author', even({ codex }));
      expect(model(r)).toBe('claude-opus-5-6');
      expect(r.excluded).toContainEqual({ lab: 'openai', model: 'gpt-6.2-sol', reason });
    }
    // A manual hold exhausts the pool even while its windows read +20.
    const cache = put('quota.json', { version: 1, accounts: {}, holds: { openai: hours(1) } });
    const held = pick('axstack-author', even(), '--cache-file', cache);
    expect(model(held)).toBe('claude-opus-5-6');
    expect(held.excluded).toContainEqual({ lab: 'openai', model: 'gpt-6.2-sol', reason: 'pool exhausted' });
  }));

test('saved default paces Opus beside the incumbent with the scaled 0.20x guard and reset timing', () =>
  withHome(({ put, quota }) => {
    const run = (usage, current = settings().defaultModelSelection) => quota('default', usage,
      '--settings', put('s.json', { ...settings(), defaultModelSelection: current }), '--dry-run');
    const opus = { instanceId: 'claudeAgent', model: 'claude-opus-5-6', options: [{ id: 'effort', value: 'medium' }] };
    // Incumbent Neon at 1.40x (30% used): challenger needs >= 1.40 * 1.20 = 1.68x (<= 16% used).
    expect(run(even({ claude: [weekly(16)] }))).toMatchObject({ action: 'update', lab: 'claude', selection: opus });
    expect(run(even({ claude: [weekly(17)] }))).toMatchObject({ action: 'unchanged', selection: { model: 'gemini-4-neon' } });
    // An earlier Codex reset gives Astra 4.90x over an Opus incumbent at 1.40x.
    expect(run(even({ codex: [weekly(30, 24)] }), opus)).toMatchObject({ action: 'update', lab: 'openai' });
    expect(run(even({ codex: [weekly(17)] }), opus)).toMatchObject({ action: 'unchanged', selection: opus });
    // Opus at 1.68x clears the lead over Neon at 1.40x; Astra at 1.62x does not, so its preference cannot switch.
    expect(run(even({ claude: [weekly(16)], codex: [weekly(19)] }))).toMatchObject({ action: 'update', lab: 'claude' });
    // With Neon throttled Opus (1.40x) inside 0.06x of Codex (1.44x) still wins the band.
    const r = run(even({ codex: [weekly(28)], google: neon(0.7, 84, 0.05) }));
    expect(r).toMatchObject({ action: 'update', lab: 'claude' });
  }));

test('rebalance moves an idle owner to Opus only past the scaled 0.40x threshold', () => withHome(({ put, quota }) => {
  const owner = { threadId: 'owner', environmentId: 'local', title: 'Planning', status: 'idle',
    role: 'axstack-owner', providerInstanceId: 'antigravity', model: 'gemini-4-neon',
    settled: false, archived: false, snoozed: false, pinned: false, activeRunId: null,
    parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
    pendingBackgroundTasks: [], pendingRequestCount: 0 };
  const plan = (usage) => quota('rebalance', usage, '--threads', put('threads.json', [owner]),
    '--settings', put('s.json', settings()));
  // Neon at 1.40x (30% used): challenger needs >= 1.40 * 1.40 = 1.96x (<= 2% used at 84h).
  const moved = plan(even({ claude: [weekly(2)] }));
  expect(moved.switches).toHaveLength(1);
  expect(moved.switches[0].to).toMatchObject({ lab: 'claude', target: { model: 'claude-opus-5-6', options: { effort: 'medium' } } });
  expect(plan(even({ claude: [weekly(3)] })).skipped[0].reason).toBe('insufficient-pressure');
}));
