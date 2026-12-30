import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const planner = fileURLToPath(new URL('../runtime/swarm/plan.mjs', import.meta.url));
const now = '2026-12-12T12:00:00.000Z';
const weeklyReset = '2026-12-16T00:00:00.000Z';
const haiku = 'claude-haiku-5-5';
const terra = 'gpt-6.1-terra';
const helium = 'gemini-helium';

function runPlanner(args) {
  const result = spawnSync(process.execPath, [planner, ...args], { encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

function fixture(t, { googleRemaining = 0.7, dropModels = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-swarm-plan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function write(name, data) {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(data));
    return path;
  }

  const providers = [
    ['claudeAgent', 'effort', 'claude-sonnet-5-6', haiku],
    ['codex', 'reasoningEffort', 'gpt-6.2-sol', terra],
    ['antigravity', 'thought_level', 'gemini-4-neon', helium],
  ].map(([driver, option, synthesizer, scout]) => ({
    driverKind: driver,
    providerInstanceId: driver,
    canRunChildTask: true,
    canRunCrossProviderChildTask: true,
    models: [
      { id: synthesizer, options: [{ id: option, values: ['high'] }] },
      { id: scout, options: [{ id: option, values: ['medium'] }] },
    ].filter(({ id }) => !dropModels.includes(id)),
  }));
  const capabilities = write('capabilities.json', { providers });
  const settings = write('settings.json', {
    providerInstances: Object.fromEntries(providers.map(({ driverKind: driver }) =>
      [driver, { driver, enabled: true }])),
  });
  const usage = write('usage.json', [
    {
      kind: 'cliproxy',
      accounts: ['claudeAgent', 'codex'].map((driver) => ({
        id: driver, driver, usageLimits: { checkedAt: now, windows: [
          { kind: 'weekly', usedPercent: 20, windowDurationMins: 10080, resetsAt: weeklyReset },
          { kind: 'session', usedPercent: 10, windowDurationMins: 300 },
        ] },
      })),
    },
    {
      kind: 'antigravity', checkedAt: now, buckets: [
        { id: 'gemini-weekly', window: 'weekly', remaining_fraction: googleRemaining, reset_time: weeklyReset },
      ],
    },
  ]);
  return (slices, { tokens = 40000, flags = [] } = {}) => runPlanner([
    '--slices', String(slices), '--tokens', String(tokens), '--capabilities', capabilities,
    '--settings', settings, '--usage-file', usage, '--now', now, '--json', ...flags,
  ]);
}

function expectResult(result, status = 0) {
  assert.equal(result.status, status, result.stderr || result.stdout);
  assert.equal(status === 1 ? result.stdout : result.stderr, '');
  const output = JSON.parse(status === 1 ? result.stderr : result.stdout);
  assert.equal(output.grantsAuthority, false);
  return output;
}

function expectWaves(plan, count) {
  const waves = Array.from({ length: count }, (_, i) => ({
    wave: i + 1,
    slices: Array.from({ length: 15 }, (_, j) => `s${i * 15 + j + 1}`),
  }));
  assert.equal(plan.action, 'pick');
  assert.equal(plan.slices, count * 15);
  assert.equal(plan.waveSize, 15);
  assert.deepEqual(plan.waves, waves);
  assert.deepEqual(plan.scouts.map(({ wave, slice }) => [wave, slice]),
    waves.flatMap(({ wave, slices }) => slices.map((slice) => [wave, slice])));
}

function expectModels(scouts, counts) {
  const actual = Object.fromEntries(Object.entries(Object.groupBy(scouts, ({ model }) => model))
    .map(([model, members]) => [model, members.length]));
  assert.deepEqual(actual, counts);
}

test('planner rejects unsupported slice counts with next steps', async (t) => {
  const run = fixture(t);
  for (const slices of [0, 1, 8, 12, 14, 16, 20, 29, 31, '15.5', 'many']) {
    await t.test(`--slices ${slices}`, () => {
      const { reason } = expectResult(run(slices), 1);
      assert.match(reason, /only 15 or 30 slices/i);
      assert.match(reason, /regular Observe or Council/i);
    });
  }
});

test('planner rejects wave sizes other than 15', async (t) => {
  const run = fixture(t);
  for (const size of [0, 6, 10, 12, 20, '15.5']) {
    await t.test(`--wave-size ${size}`, () => {
      const { reason } = expectResult(run(15, { flags: ['--wave-size', String(size)] }), 1);
      assert.match(reason, /--wave-size.*15/i);
    });
  }
});

test('15 slices default to one wave with 8 Haiku, 5 Terra and 2 Helium scouts', (t) => {
  const run = fixture(t);
  const plan = expectResult(run(15));
  expectWaves(plan, 1);
  expectModels(plan.scouts, { [haiku]: 8, [terra]: 5, [helium]: 2 });
  assert.deepEqual(expectResult(run(15, { flags: ['--wave-size', '15'] })), plan);
});

test('30 slices carry the weighted remainder into the second wave', (t) => {
  const plan = expectResult(fixture(t)(30));
  expectWaves(plan, 2);
  expectModels(plan.scouts.filter(({ wave }) => wave === 1), { [haiku]: 8, [terra]: 5, [helium]: 2 });
  expectModels(plan.scouts.filter(({ wave }) => wave === 2), { [haiku]: 7, [terra]: 5, [helium]: 3 });
  expectModels(plan.scouts, { [haiku]: 15, [terra]: 10, [helium]: 5 });
});

test('a budget above 40000 tokens drops Haiku and keeps two full waves', (t) => {
  const plan = expectResult(fixture(t)(30, { tokens: 40001 }));
  expectWaves(plan, 2);
  assert.deepEqual(plan.excluded, ['haiku: tool headroom']);
  expectModels(plan.scouts, { [terra]: 20, [helium]: 10 });
});

test('a behind Google pool drops Helium and keeps two full waves', (t) => {
  const plan = expectResult(fixture(t, { googleRemaining: 0.3 })(30));
  expectWaves(plan, 2);
  assert.deepEqual(plan.excluded, ['helium: reserve Google for Neon']);
  expectModels(plan.scouts, { [haiku]: 18, [terra]: 12 });
});

test('an unavailable scout model leaves full waves with the remaining scouts', (t) => {
  const plan = expectResult(fixture(t, { dropModels: [terra] })(15));
  expectWaves(plan, 1);
  assert.deepEqual(plan.excluded, ['terra: catalog']);
  expectModels(plan.scouts, { [haiku]: 11, [helium]: 4 });
});

test('an exhausted synthesis pool holds the plan before scheduling any scouts', (t) => {
  const plan = expectResult(fixture(t, { googleRemaining: 0 })(30), 2);
  assert.equal(plan.action, 'held');
  assert.match(plan.reason, /neon: pool exhausted/);
  assert.equal(plan.waves, undefined);
  assert.equal(plan.scouts, undefined);
});

test('planner help describes fixed sizing and the route for smaller investigations', () => {
  const { status, stdout, stderr } = runPlanner(['--help']);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /15 or 30.*slices/i);
  assert.match(stdout, /waves of 15/i);
  assert.match(stdout, /fewer than 15.*regular Observe or Council/i);
});
