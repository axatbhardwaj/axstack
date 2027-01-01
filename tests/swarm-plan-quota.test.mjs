import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const now = '2026-12-12T12:00:00Z';
const weeklyReset = '2026-12-16T00:00:00Z';
const sessionReset = '2026-12-12T15:00:00Z';
const sol = 'gpt-6.2-sol';
const drivers = ['claudeAgent', 'codex', 'antigravity'];

function fixture(t, { openai = [[80, 80]], claude = 70, google = 80, holds = {}, solEffort = 'high' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-swarm-quota-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function write(name, value) {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  }
  const providers = [
    ['effort', [['claude-sonnet-5-6', 'high'], ['claude-haiku-5-5', 'medium'], ['claude-opus-5-6', 'medium', 'high']]],
    ['reasoningEffort', [[sol, solEffort], ['gpt-6.1-terra', 'medium'], ['gpt-6.3-astra', 'high']]],
    ['thought_level', [['gemini-4-neon', 'high'], ['gemini-helium', 'medium']]],
  ].map(([option, models], i) => ({
    driverKind: drivers[i],
    providerInstanceId: drivers[i],
    canRunChildTask: true,
    canRunCrossProviderChildTask: true,
    models: models.map(([id, ...values]) => ({ id, options: [{ id: option, values }] })),
  }));
  const capabilities = write('capabilities.json', { providers });
  const settings = write('settings.json', {
    providerInstances: Object.fromEntries(drivers.map(driver => [driver, { driver, enabled: true }])),
  });
  const cache = write('cache.json', { version: 1, accounts: {}, holds });
  const accounts = [[drivers[0], claude, 80], ...openai.map(reading => [drivers[1], ...reading])]
    .map(([driver, weekly, session, checkedAt = now], index) => ({
      id: `fixture-${index}`, driver, usageLimits: { checkedAt, windows: [
        { kind: 'weekly', usedPercent: 100 - weekly, windowDurationMins: 10080, resetsAt: weeklyReset },
        { kind: 'session', usedPercent: 100 - session, windowDurationMins: 300, resetsAt: sessionReset },
      ] },
    }));
  const usage = write('usage.json', [
    { kind: 'cliproxy', accounts },
    { kind: 'antigravity', checkedAt: now, buckets: [
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: google / 100, reset_time: weeklyReset },
    ] },
  ]);
  const flags = ['--settings', settings, '--capabilities', capabilities, '--usage-file', usage,
    '--cache-file', cache, '--now', now, '--json'];
  const inputs = [settings, cache].map(path => [path, readFileSync(path, 'utf8')]);
  function run(script, args) {
    const cli = fileURLToPath(new URL(`../runtime/${script}.mjs`, import.meta.url));
    const { error, status, stdout, stderr } = spawnSync(process.execPath, [cli, ...flags, ...args],
      { cwd: dir, env: { HOME: dir }, encoding: 'utf8' });
    assert.ifError(error);
    assert.equal(stderr, '');
    assert.ok(status === 0 || status === 2, `${script} exited ${status}`);
    for (const [path, before] of inputs) assert.equal(readFileSync(path, 'utf8'), before, path);
    return { status, result: JSON.parse(stdout) };
  }
  return {
    dispatch: (...args) => run('allocation/dispatch', args),
    plan: slices => run('swarm/plan', ['--slices', String(slices), '--tokens', '40000']),
  };
}

function expectPlan({ status, result }, code) {
  assert.equal(result.grantsAuthority, false);
  assert.equal(status, code, `Swarm returned ${result.action}: ${result.reason ?? 'seats assigned'}`);
  assert.equal(result.action, code === 0 ? 'pick' : 'held');
  if (code === 2) {
    for (const key of ['scouts', 'synthesizer', 'disprovers', 'waves']) assert.equal(result[key], undefined);
  }
  return result;
}

for (const slices of [15, 30]) {
  for (const window of ['weekly', 'session']) {
    for (const [remaining, first, code] of [[10, 19, 2], [10.5, 20, 0]]) {
      test(`${slices} slices follow ordinary dispatch at ${remaining}% ${window} quota`, t => {
        const openai = [first, 1].map(value => window === 'weekly' ? [value, 80] : [80, value]);
        const { dispatch, plan } = fixture(t, { openai });
        const pick = dispatch('--role', 'axstack-driver', '--lab', 'openai');
        const metric = window === 'weekly' ? 'remaining' : 'sessionRemaining';
        assert.equal(pick.result.pools.openai[metric], remaining);
        assert.equal(pick.status, code);
        const swarm = expectPlan(plan(slices), pick.status);
        if (code === 2) {
          assert.match(swarm.reason, /\bsol\b.*\breserve\b/i);
        } else {
          const scouts = dispatch('--role', 'axstack-scout', '--tokens', '40000');
          assert.equal(scouts.status, 0);
          const bindings = seats => Object.fromEntries(seats.map(({ lab, target, delegateArgs }) =>
            [lab, delegateArgs?.target ?? target]));
          assert.deepEqual(bindings(swarm.scouts), bindings(scouts.result.proposals));
          const seat = [swarm.synthesizer, ...swarm.disprovers].find(({ lab }) => lab === 'openai');
          assert.deepEqual(seat?.delegateArgs.target,
            { providerInstanceId: 'codex', model: sol, options: { reasoningEffort: 'high' } });
        }
      });
    }
  }

  test(`${slices} slices hold when subscriptions at 12%, 1% and 1% average below 5%`, t => {
    const { dispatch, plan } = fixture(t, { openai: [[12, 80], [1, 80], [1, 80]] });
    const pick = dispatch('--role', 'axstack-driver', '--lab', 'openai');
    assert.equal(pick.status, 2);
    assert.ok(pick.result.pools.openai.remaining < 5);
    assert.match(expectPlan(plan(slices), pick.status).reason, /\bsol\b/i);
  });
}

for (const [label, openai, winner] of [
  ['90% against 70%', [[90, 80]], 'openai'],
  ['90% and 1% against 70%', [[90, 80], [1, 80]], 'claude'],
]) {
  test(`Swarm follows dispatch pacing with ${label} and the same resets`, t => {
    const { dispatch, plan } = fixture(t, { openai, google: 40 });
    const pick = dispatch('--role', 'axstack-driver');
    assert.equal(pick.status, 0);
    assert.equal(pick.result.lab, winner);
    const swarm = expectPlan(plan(15), 0);
    assert.equal(swarm.synthesizer.lab, pick.result.lab);
    assert.deepEqual(swarm.disprovers.map(({ lab }) => lab).sort(),
      ['claude', 'google', 'openai'].filter(lab => lab !== winner));
  });
}

for (const [label, options] of [
  ['an exhausted weekly window', { openai: [[0, 80]] }],
  ['a 5% session reserve', { openai: [[80, 5]] }],
  ['a stale quota reading', { openai: [[80, 80, '2026-12-12T11:00:00Z']] }],
  ['missing quota', { openai: [] }],
  ['a manual quota hold', { holds: { openai: sessionReset } }],
]) {
  test(`Swarm and ordinary dispatch hold for ${label}`, t => {
    const { dispatch, plan } = fixture(t, options);
    const pick = dispatch('--role', 'axstack-driver', '--lab', 'openai');
    assert.equal(pick.status, 2);
    assert.match(expectPlan(plan(15), pick.status).reason, /\bsol\b/i);
  });
}

test('Swarm holds when the pinned Sol seat lacks high effort even with healthy quota', t => {
  const { dispatch, plan } = fixture(t, { solEffort: 'medium' });
  const pick = dispatch('--role', 'axstack-author', '--lab', 'openai');
  assert.equal(pick.status, 2);
  assert.match(expectPlan(plan(15), pick.status).reason, /\bsol\b.*\bcatalog\b/i);
});
