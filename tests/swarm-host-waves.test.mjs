import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rankHosts } from '../runtime/fleet/ranking.mjs';
import { openHolds } from './fleet-holds.test.mjs';

const planner = fileURLToPath(new URL('../runtime/swarm/plan.mjs', import.meta.url));
const NOW_ISO = '2026-12-12T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const WEEKLY_RESET = '2026-12-16T00:00:00.000Z';
const GIB = 1024 ** 3;
const iso = (ms) => new Date(ms).toISOString();

function runPlanner(args) {
  const result = spawnSync(process.execPath, [planner, ...args], { encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

function expectJson(result, status = 0) {
  assert.equal(result.status, status, result.stderr || result.stdout);
  assert.equal(status === 1 ? result.stdout : result.stderr, '');
  const output = JSON.parse(status === 1 ? result.stderr : result.stdout);
  assert.equal(output.grantsAuthority, false);
  return output;
}

const holdsCache = new Map();
const holdsFor = (names) => {
  const key = names.join(',');
  if (!holdsCache.has(key)) holdsCache.set(key, openHolds(names));
  return holdsCache.get(key);
};

function buildFleetReport(hosts, { at = NOW_MS, startedAt = at, maxLoad = 0.8, minMemGib = 2, ...limits } = {}) {
  const names = Object.keys(hosts);
  const samples = Object.fromEntries(names.map((name) => {
    const { load = 0.1, cpus = 8, mem = 16, ok = true } = hosts[name];
    return [name, {
      ok,
      probe: 'ssh',
      error: 'fixture',
      cpus,
      load: Array(3).fill(load * cpus),
      memTotalBytes: 32 * GIB,
      memAvailableBytes: mem * GIB,
      diskIops: 0,
      ioPsi: [0, 0, 0],
    }];
  }));
  const loadCaps = Object.fromEntries(names.filter((name) => hosts[name].cap !== undefined)
    .map((name) => [name, hosts[name].cap]));
  const ranked = rankHosts({
    manifest: names.map((hostname) => ({ hostname, role: 'worker' })),
    pool: names.filter((name) => hosts[name].inPool !== false),
    samples,
    maxLoad,
    minMemGib,
    loadCaps,
    holds: holdsFor(names),
    ...limits,
  });
  const rows = ranked.hosts.map((row) => (hosts[row.host].overflowOnly ? { ...row, overflowOnly: true } : row));
  return {
    ...(startedAt === undefined ? {} : { startedAt: iso(startedAt) }),
    generatedAt: iso(at),
    ...ranked,
    hosts: rows,
  };
}

function buildQuotaStatus(pools = {}, { at = NOW_MS, holds = {} } = {}) {
  const defaults = {
    claude: { knownAccounts: 4, viableAccounts: 4 },
    openai: { knownAccounts: 4, viableAccounts: 4 },
    google: { knownAccounts: 1, viableAccounts: 1 },
  };
  return {
    now: iso(at),
    holds,
    pools: Object.fromEntries(['claude', 'openai', 'google'].map((lab) => [lab, {
      lab,
      state: 'ok',
      stale: false,
      hold: null,
      remaining: 70,
      oldestCheckedAt: iso(at),
      ...defaults[lab],
      ...pools[lab],
    }])),
  };
}

function buildActiveRuns(runs = [], { at = NOW_MS, ...extra } = {}) {
  return { observedAt: iso(at), runs, ...extra };
}

function buildUsage(
  counts = { claude: 4, openai: 4 },
  { at = NOW_ISO, weeklyReset = WEEKLY_RESET, googleRemaining = 0.7, claudeUsed = 20, openaiUsed = 20 } = {},
) {
  const hubAccounts = [
    ['claudeAgent', counts.claude ?? 4, claudeUsed],
    ['codex', counts.openai ?? 4, openaiUsed],
  ].flatMap(([driver, total, usedPercent]) => Array.from({ length: total }, (_, index) => ({
    id: `${driver}-${index + 1}`,
    driver,
    usageLimits: {
      checkedAt: at,
      windows: [
        { kind: 'weekly', usedPercent, windowDurationMins: 10080, resetsAt: weeklyReset },
        { kind: 'session', usedPercent: 10, windowDurationMins: 300 },
      ],
    },
  })));
  return [
    { kind: 'cliproxy', accounts: hubAccounts },
    {
      kind: 'antigravity',
      checkedAt: at,
      buckets: [
        { id: 'gemini-weekly', window: 'weekly', remaining_fraction: googleRemaining, reset_time: weeklyReset },
      ],
    },
  ];
}

function fixture(t, { googleRemaining = 0.7 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-swarm-waves-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function write(name, data) {
    const path = join(dir, name);
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
    return path;
  }

  const providers = [
    ['claudeAgent', 'effort', 'claude-sonnet-5-6', 'claude-haiku-5-5'],
    ['codex', 'reasoningEffort', 'gpt-6.2-sol', 'gpt-6.1-terra'],
    ['antigravity', 'thought_level', 'gemini-4-neon', 'gemini-helium'],
  ].map(([driver, option, synthesizer, scout]) => ({
    driverKind: driver,
    providerInstanceId: driver,
    canRunChildTask: true,
    canRunCrossProviderChildTask: true,
    models: [
      { id: synthesizer, options: [{ id: option, values: ['high'] }] },
      { id: scout, options: [{ id: option, values: ['medium'] }] },
    ],
  }));

  const capabilities = write('capabilities.json', { providers });
  const settings = write('settings.json', {
    providerInstances: Object.fromEntries(providers.map(({ driverKind: driver }) => [driver, { driver, enabled: true }])),
  });
  const defaultUsage = write('usage.json', buildUsage({ claude: 4, openai: 4 }, { googleRemaining }));

  const defaultHosts = {
    'worker-a': { load: 0.1, cpus: 8, cap: 0.5 },
    'worker-b': { load: 0.1, cpus: 8, cap: 0.5 },
    primary: { load: 0.1, cpus: 8, cap: 0.5, overflowOnly: true },
  };

  function run({
    slices = 15,
    tokens = 40000,
    mission = 'obs-1196',
    fleet = buildFleetReport(defaultHosts),
    quota = buildQuotaStatus(),
    active = buildActiveRuns(),
    policy = undefined,
    usage = undefined,
    now = NOW_ISO,
    includeUsage = true,
    includeNow = true,
    fleetPath = undefined,
    quotaPath = undefined,
    activePath = undefined,
    extraFlags = [],
  } = {}) {
    const args = [
      '--slices', String(slices),
      '--tokens', String(tokens),
      '--capabilities', capabilities,
      '--settings', settings,
      '--json',
    ];
    if (includeUsage) args.push('--usage-file', usage === undefined ? defaultUsage : write('usage-custom.json', usage));
    if (includeNow && includeUsage) args.push('--now', now);
    if (mission !== null) args.push('--mission', mission);
    if (fleetPath !== undefined) args.push('--fleet-report', fleetPath);
    else if (fleet !== null) args.push('--fleet-report', write('fleet.json', fleet));
    if (quotaPath !== undefined) args.push('--quota-file', quotaPath);
    else if (quota !== null) args.push('--quota-file', write('quota.json', quota));
    if (activePath !== undefined) args.push('--active-file', activePath);
    else if (active !== null) args.push('--active-file', write('active.json', active));
    if (policy !== undefined) args.push('--spread-policy', write('policy.json', policy));
    args.push(...extraFlags);
    return runPlanner(args);
  }

  return { dir, write, run };
}

function countsByHost(scouts) {
  const assigned = scouts.filter(({ status }) => status === 'assigned');
  return Object.fromEntries(Object.entries(Object.groupBy(assigned, ({ host }) => host))
    .map(([host, rows]) => [host, rows.length]));
}

test('15-slice host-aware plan spreads scouts across eligible hosts without authority or remote reviewers', (t) => {
  const { run } = fixture(t);
  const plan = expectJson(run({ slices: 15, mission: 'audit-15' }), 0);

  assert.equal(plan.action, 'pick');
  assert.equal(plan.admitted, false);
  assert.equal(plan.remoteWriters, false);
  assert.equal(plan.mission, 'audit-15');
  assert.equal(plan.slices, 15);
  assert.equal(plan.waveSize, 15);
  assert.equal(plan.waves.length, 1);

  const [wave1] = plan.waves;
  assert.equal(wave1.wave, 1);
  assert.equal(wave1.slices.length, 15);
  assert.equal(wave1.immediateCount, 10);
  assert.equal(wave1.deferredCount, 5);
  assert.equal(wave1.subBatched, true);
  assert.deepEqual(wave1.poolHeadroom, { claude: 4, openai: 4, google: 2 });
  assert.equal(wave1.assignedSlices.length, 10);
  assert.equal(wave1.deferredSlices.length, 5);

  // Non-overflow workers absorb all 10 immediate scouts; overflow-only primary stays idle.
  assert.deepEqual(countsByHost(plan.scouts), { 'worker-a': 5, 'worker-b': 5 });

  for (const scout of plan.scouts) {
    const expectedId = `audit-15-w1-${scout.slice}`;
    assert.equal(scout.clientRequestId, expectedId);
    assert.equal(scout.delegateArgs.clientRequestId, expectedId);
    assert.equal(scout.delegateArgs.isolation, 'shared');
    assert.equal(scout.delegateArgs.role, 'research');
    if (scout.status === 'assigned') {
      assert.ok(['worker-a', 'worker-b'].includes(scout.host));
      assert.ok(scout.projectedLoad <= 0.5 + 1e-9);
      assert.ok(scout.utilization > 0 && scout.utilization <= 1 + 1e-9);
      assert.ok(scout.usableMemGib >= 2);
    } else {
      assert.equal(scout.status, 'queued');
      assert.equal(scout.host, null);
    }
  }

  // Synthesis and blind disprovers remain local and read-only.
  assert.equal(plan.synthesizer.host, undefined);
  assert.equal(plan.synthesizer.boardAccess, 'frozen-read-only');
  for (const disprover of plan.disprovers) {
    assert.equal(disprover.host, undefined);
    assert.equal(disprover.blindToPeerDisprover, true);
  }
});

test('30-slice host-aware plan caps single-account lab at 2 concurrent and queues wave 2 third slice', (t) => {
  const { run } = fixture(t);
  const singleAccount = expectJson(run({
    slices: 30,
    mission: 'audit-30',
    quota: buildQuotaStatus({ google: { knownAccounts: 1, viableAccounts: 1 } }),
  }), 0);

  assert.equal(singleAccount.slices, 30);
  assert.equal(singleAccount.waveSize, 15);
  assert.equal(singleAccount.waves.length, 2);

  const w1Google = singleAccount.scouts.filter((s) => s.wave === 1 && s.lab === 'google');
  const w2Google = singleAccount.scouts.filter((s) => s.wave === 2 && s.lab === 'google');
  assert.equal(w1Google.length, 2);
  assert.equal(w2Google.length, 3);

  // Wave 1 places both Google scouts; Wave 2 places 2 and queues the 3rd automatically.
  assert.deepEqual(w1Google.map((s) => s.status), ['assigned', 'assigned']);
  assert.deepEqual(w2Google.map((s) => s.status), ['assigned', 'assigned', 'queued']);
  assert.equal(w2Google[2].host, null);
  assert.equal(w2Google[2].clientRequestId, `audit-30-w2-${w2Google[2].slice}`);
  assert.equal(w2Google[2].delegateArgs.clientRequestId, `audit-30-w2-${w2Google[2].slice}`);
  assert.ok(singleAccount.waves[1].deferredSlices.includes(w2Google[2].slice));
  assert.equal(singleAccount.waves[1].subBatched, true);
  assert.equal(singleAccount.waves[1].poolHeadroom.google, 2);

  // Both waves spread across multiple eligible workers.
  assert.deepEqual(countsByHost(singleAccount.scouts.filter((s) => s.wave === 1)), { 'worker-a': 5, 'worker-b': 5 });
  assert.deepEqual(countsByHost(singleAccount.scouts.filter((s) => s.wave === 2)), { 'worker-a': 5, 'worker-b': 5 });

  // Single-account OpenAI caps at 2 concurrent while realistic 2-account hub capacity lifts OpenAI to 4.
  const singleOpenai = expectJson(run({
    slices: 15,
    mission: 'audit-openai-1',
    usage: buildUsage({ claude: 4, openai: 1 }),
    quota: buildQuotaStatus({ openai: { knownAccounts: 1, viableAccounts: 1 } }),
  }), 0);
  const w1SingleOpenai = singleOpenai.scouts.filter((s) => s.lab === 'openai');
  assert.deepEqual(w1SingleOpenai.map((s) => s.status), ['assigned', 'assigned', 'queued', 'queued', 'queued']);
  assert.equal(singleOpenai.waves[0].poolHeadroom.openai, 2);
  assert.equal(singleOpenai.waves[0].poolHeadroom.google, 2);

  const multiOpenai = expectJson(run({
    slices: 15,
    mission: 'audit-openai-2',
    usage: buildUsage({ claude: 4, openai: 2 }),
    quota: buildQuotaStatus({ openai: { knownAccounts: 2, viableAccounts: 2 } }),
  }), 0);
  const w1MultiOpenai = multiOpenai.scouts.filter((s) => s.lab === 'openai');
  assert.deepEqual(w1MultiOpenai.map((s) => s.status), ['assigned', 'assigned', 'assigned', 'assigned', 'queued']);
  assert.equal(multiOpenai.waves[0].poolHeadroom.openai, 4);
  assert.equal(multiOpenai.waves[0].poolHeadroom.google, 2);
});

test('per-host load caps and overflow-only primary host rules bound placement', (t) => {
  const { run } = fixture(t);

  // At load 0.1 with 8 CPUs and loadCap 0.25, each worker fits at most 4 scouts (0.25/8 = 0.03125 each).
  const tightWorkers = {
    'worker-a': { load: 0.1, cpus: 8, cap: 0.25 },
    'worker-b': { load: 0.1, cpus: 8, cap: 0.25 },
    primary: { load: 0.1, cpus: 8, cap: 0.5, overflowOnly: true },
  };
  const overflowPlan = expectJson(run({
    slices: 15,
    mission: 'cap-overflow',
    fleet: buildFleetReport(tightWorkers),
  }), 0);
  assert.deepEqual(countsByHost(overflowPlan.scouts), { 'worker-a': 4, 'worker-b': 4, primary: 2 });
  for (const scout of overflowPlan.scouts.filter((s) => s.status === 'assigned')) {
    const cap = scout.host === 'primary' ? 0.5 : 0.25;
    assert.ok(scout.projectedLoad <= cap + 1e-9, `${scout.host} exceeded cap ${cap}: ${scout.projectedLoad}`);
  }

  // Spread-policy overflowHosts produces the same overflow-only primary behavior even without row.overflowOnly.
  const policyHosts = {
    'worker-a': { load: 0.1, cpus: 8, cap: 0.25 },
    'worker-b': { load: 0.1, cpus: 8, cap: 0.25 },
    primary: { load: 0.1, cpus: 8, cap: 0.5 },
  };
  const policyOverflow = expectJson(run({
    slices: 15,
    mission: 'cap-overflow',
    fleet: buildFleetReport(policyHosts),
    policy: { hostPriority: ['primary', 'worker-a', 'worker-b'], overflowHosts: ['primary'] },
  }), 0);
  assert.deepEqual(countsByHost(policyOverflow.scouts), { 'worker-a': 4, 'worker-b': 4, primary: 2 });

  // Tightening primary's load cap queues excess scouts rather than exceeding any host cap.
  const allTight = {
    'worker-a': { load: 0.1, cpus: 8, cap: 0.25 },
    'worker-b': { load: 0.1, cpus: 8, cap: 0.25 },
    primary: { load: 0.22, cpus: 8, cap: 0.26, overflowOnly: true },
  };
  const capped = expectJson(run({
    slices: 15,
    mission: 'cap-queue',
    fleet: buildFleetReport(allTight),
  }), 0);
  assert.deepEqual(countsByHost(capped.scouts), { 'worker-a': 4, 'worker-b': 4, primary: 1 });
  assert.equal(capped.waves[0].immediateCount, 9);
  assert.equal(capped.waves[0].deferredCount, 6);
  assert.equal(capped.waves[0].subBatched, true);
});

test('deterministic clientRequestId is stable across runs for every slice including deferred', (t) => {
  const { run } = fixture(t);
  const first = expectJson(run({ slices: 30, mission: 'mission.42_alpha' }), 0);
  const second = expectJson(run({ slices: 30, mission: 'mission.42_alpha' }), 0);
  assert.deepEqual(first, second);

  const ids = first.scouts.map((s) => s.clientRequestId);
  assert.equal(ids.length, 30);
  assert.equal(new Set(ids).size, 30);
  for (const scout of first.scouts) {
    const expected = `mission.42_alpha-w${scout.wave}-${scout.slice}`;
    assert.equal(scout.clientRequestId, expected);
    assert.equal(scout.delegateArgs.clientRequestId, expected);
  }
  assert.ok(first.scouts.some((s) => s.status === 'queued' && s.host === null));
});

test('active runs reduce live pool headroom inside the wave', (t) => {
  const { run } = fixture(t);
  const plan = expectJson(run({
    slices: 15,
    mission: 'active-cap',
    active: buildActiveRuns([{ host: 'worker-a', lab: 'google', status: 'running' }]),
  }), 0);

  assert.equal(plan.waves[0].poolHeadroom.google, 1);
  const googleScouts = plan.scouts.filter((s) => s.lab === 'google');
  assert.deepEqual(googleScouts.map((s) => s.status), ['assigned', 'queued']);
  assert.equal(googleScouts[1].host, null);
  assert.equal(googleScouts[1].clientRequestId, `active-cap-w1-${googleScouts[1].slice}`);
});

test('divergent fresh dispatch and quota readings bound each pool by the strictest cap before active runs', (t) => {
  const { run } = fixture(t);
  const earlierMs = NOW_MS - 30_000;
  const activeOpenai = buildActiveRuns([{ host: 'worker-a', lab: 'openai', status: 'running' }]);

  // Newer dispatch has 1 viable account; older fresh quota status still reports 3 viable accounts.
  const dispatchStricter = expectJson(run({
    slices: 15,
    mission: 'diverge-dispatch',
    usage: buildUsage({ claude: 1, openai: 1 }, { at: NOW_ISO }),
    quota: buildQuotaStatus({
      claude: { knownAccounts: 3, viableAccounts: 3 },
      openai: { knownAccounts: 3, viableAccounts: 3 },
      google: { knownAccounts: 1, viableAccounts: 1 },
    }, { at: earlierMs }),
    active: activeOpenai,
  }), 0);
  assert.deepEqual(dispatchStricter.waves[0].poolHeadroom, { claude: 2, openai: 1, google: 2 });
  assert.equal(dispatchStricter.scouts.filter((s) => s.lab === 'openai' && s.status === 'assigned').length, 1);
  assert.equal(dispatchStricter.scouts.filter((s) => s.lab === 'claude' && s.status === 'assigned').length, 2);
  assert.equal(dispatchStricter.scouts.filter((s) => s.lab === 'google' && s.status === 'assigned').length, 2);
  assert.equal(dispatchStricter.waves[0].immediateCount, 5);
  assert.equal(dispatchStricter.waves[0].deferredCount, 10);

  // Reverse: older fresh dispatch reports 3 viable accounts; newer quota status has dropped to 1.
  const quotaStricter = expectJson(run({
    slices: 15,
    mission: 'diverge-quota',
    usage: buildUsage({ claude: 3, openai: 3 }, { at: iso(earlierMs) }),
    quota: buildQuotaStatus({
      claude: { knownAccounts: 1, viableAccounts: 1 },
      openai: { knownAccounts: 1, viableAccounts: 1 },
      google: { knownAccounts: 1, viableAccounts: 1 },
    }, { at: NOW_MS }),
    active: activeOpenai,
  }), 0);
  assert.deepEqual(quotaStricter.waves[0].poolHeadroom, { claude: 2, openai: 1, google: 2 });
  assert.equal(quotaStricter.scouts.filter((s) => s.lab === 'openai' && s.status === 'assigned').length, 1);
  assert.equal(quotaStricter.scouts.filter((s) => s.lab === 'claude' && s.status === 'assigned').length, 2);
  assert.equal(quotaStricter.scouts.filter((s) => s.lab === 'google' && s.status === 'assigned').length, 2);
  assert.equal(quotaStricter.waves[0].immediateCount, 5);
  assert.equal(quotaStricter.waves[0].deferredCount, 10);

  // Caller policy can tighten below both readings, but cannot loosen a stricter dispatch cap.
  const policyBound = expectJson(run({
    slices: 15,
    mission: 'diverge-policy',
    usage: buildUsage({ claude: 1, openai: 1 }),
    quota: buildQuotaStatus({
      claude: { knownAccounts: 3, viableAccounts: 3 },
      openai: { knownAccounts: 3, viableAccounts: 3 },
    }, { at: earlierMs }),
    active: activeOpenai,
    policy: { poolCeilings: { claude: 1, openai: 4 } },
  }), 0);
  assert.deepEqual(policyBound.waves[0].poolHeadroom, { claude: 1, openai: 1, google: 2 });
  assert.equal(policyBound.scouts.filter((s) => s.lab === 'claude' && s.status === 'assigned').length, 1);
  assert.equal(policyBound.scouts.filter((s) => s.lab === 'openai' && s.status === 'assigned').length, 1);

  // A behind dispatch pool uses the behind per-account ceiling (1 per account) even if quota status is ok.
  const behindDispatch = expectJson(run({
    slices: 15,
    mission: 'diverge-behind',
    usage: buildUsage({ claude: 1, openai: 4 }, { claudeUsed: 75 }),
    quota: buildQuotaStatus({ claude: { knownAccounts: 4, viableAccounts: 4, state: 'ok' } }),
  }), 0);
  assert.equal(behindDispatch.waves[0].poolHeadroom.claude, 1);
  assert.equal(behindDispatch.scouts.filter((s) => s.lab === 'claude' && s.status === 'assigned').length, 1);

  // A zero cap in quota status (hold or exhausted) stays closed even when dispatch shows healthy accounts.
  const zeroQuotaHold = expectJson(run({
    slices: 15,
    mission: 'zero-hold',
    quota: buildQuotaStatus({}, { holds: { openai: WEEKLY_RESET } }),
  }), 0);
  assert.equal(zeroQuotaHold.waves[0].poolHeadroom.openai, 0);
  assert.deepEqual(
    zeroQuotaHold.scouts.filter((s) => s.lab === 'openai').map((s) => s.status),
    ['queued', 'queued', 'queued', 'queued', 'queued'],
  );

  const zeroQuotaExhausted = expectJson(run({
    slices: 15,
    mission: 'zero-exhausted',
    quota: buildQuotaStatus({ openai: { state: 'exhausted', knownAccounts: 4, viableAccounts: 0, remaining: 0 } }),
  }), 0);
  assert.equal(zeroQuotaExhausted.waves[0].poolHeadroom.openai, 0);
  assert.equal(zeroQuotaExhausted.scouts.filter((s) => s.lab === 'openai' && s.status === 'assigned').length, 0);
});

test('missing fleet, quota or active evidence holds with exit 2 and no host placements', async (t) => {
  const { dir, write, run } = fixture(t);
  const missingFile = join(dir, 'missing.json');
  const corruptFile = write('corrupt.json', '{not-json');
  const target = write('real-fleet.json', buildFleetReport({ 'worker-a': {} }));
  const link = join(dir, 'link-fleet.json');
  symlinkSync(target, link);

  const cases = [
    ['missing --fleet-report', { fleet: null }, /missing.*--fleet-report/i],
    ['missing --quota-file', { quota: null }, /missing.*--quota-file/i],
    ['missing --active-file', { active: null }, /missing.*--active-file/i],
    ['mission without any snapshots', { fleet: null, quota: null, active: null },
      /missing.*--fleet-report.*--quota-file.*--active-file/i],
    ['live host planning without --usage-file or snapshots', {
      includeUsage: false, includeNow: false, mission: null, fleet: null, quota: null, active: null,
    }, /missing.*--fleet-report.*--quota-file.*--active-file/i],
    ['nonexistent fleet file', { fleetPath: missingFile }, /fleet report/i],
    ['nonexistent quota file', { quotaPath: missingFile }, /quota/i],
    ['nonexistent active file', { activePath: missingFile }, /active/i],
    ['corrupt fleet JSON', { fleetPath: corruptFile }, /fleet report/i],
    ['symlinked fleet snapshot', { fleetPath: link }, /fleet report/i],
  ];

  for (const [label, opts, pattern] of cases) {
    await t.test(label, () => {
      const held = expectJson(run(opts), 2);
      assert.equal(held.action, 'held');
      assert.match(held.reason, pattern);
      assert.equal(held.waves, undefined);
      assert.equal(held.scouts, undefined);
    });
  }
});

test('stale or incomplete fleet, quota or active snapshots hold with exit 2', async (t) => {
  const { run } = fixture(t);
  const hosts = { 'worker-a': {}, 'worker-b': {} };

  const cases = [
    ['stale fleet generatedAt (>120s)', { fleet: buildFleetReport(hosts, { at: NOW_MS - 120_001 }) }, /fleet report/i],
    ['stale fleet startedAt (>120s)', {
      fleet: buildFleetReport(hosts, { at: NOW_MS, startedAt: NOW_MS - 120_001 }),
    }, /fleet start time/i],
    ['stale --fleet-started-at (>120s)', {
      fleet: buildFleetReport(hosts, { at: NOW_MS, startedAt: undefined }),
      extraFlags: ['--fleet-started-at', iso(NOW_MS - 120_001)],
    }, /fleet start time/i],
    ['stale quota status now (>90s)', { quota: buildQuotaStatus({}, { at: NOW_MS - 90_001 }) }, /quota status/i],
    ['stale claude pool reading (>90s)', {
      quota: buildQuotaStatus({ claude: { oldestCheckedAt: iso(NOW_MS - 90_001) } }),
    }, /claude account reading/i],
    ['stale google pool reading (>390s)', {
      quota: buildQuotaStatus({ google: { oldestCheckedAt: iso(NOW_MS - 390_001) } }),
    }, /google account reading/i],
    ['malformed quota pool (viable > known)', {
      quota: buildQuotaStatus({ openai: { knownAccounts: 1, viableAccounts: 2 } }),
    }, /openai pool is missing or malformed/i],
    ['stale active scan (>120s)', { active: buildActiveRuns([], { at: NOW_MS - 120_001 }) }, /active run scan/i],
    ['truncated active scan', { active: buildActiveRuns([], { truncated: true }) }, /active run scan/i],
    ['all hosts overloaded', {
      fleet: buildFleetReport({ 'worker-a': { load: 0.9 }, 'worker-b': { load: 0.9 } }),
    }, /no free host or pool capacity/i],
  ];

  for (const [label, opts, pattern] of cases) {
    await t.test(label, () => {
      const held = expectJson(run(opts), 2);
      assert.equal(held.action, 'held');
      assert.match(held.reason, pattern);
      assert.equal(held.waves, undefined);
      assert.equal(held.scouts, undefined);
    });
  }
});

test('host-aware mode enforces fixed sizing, valid mission IDs and read-only policy', async (t) => {
  const { run } = fixture(t);

  const invalid = [
    ['missing --mission with snapshots', { mission: null }, /missing --mission/i],
    ['invalid --mission path traversal', { mission: '../evil' }, /invalid --mission/i],
    ['invalid --mission whitespace', { mission: 'bad mission' }, /invalid --mission/i],
    ['invalid --mission leading dash', { mission: '-bad' }, /invalid --mission/i],
    ['unsupported slice count 12', { slices: 12 }, /only 15 or 30 slices/i],
    ['unsupported slice count 20', { slices: 20 }, /only 15 or 30 slices/i],
    ['unsupported --wave-size 10', { extraFlags: ['--wave-size', '10'] }, /--wave-size.*15/i],
    ['spread policy waveSize != 15', { policy: { waveSize: 10 } }, /--wave-size.*15/i],
    ['spread policy poolCeilings zero', { policy: { poolCeilings: { claude: 0 } } }, /read-only violation|poolCeilings/i],
    ['spread policy remoteWriters true', { policy: { remoteWriters: true } }, /read-only violation|remoteWriters/i],
    ['invalid --fleet-started-at', { extraFlags: ['--fleet-started-at', 'not-a-time'] }, /invalid --fleet-started-at/i],
    ['pre-epoch --now rejected in host planning', {
      usage: buildUsage({ claude: 4, openai: 4 }, {
        at: '1969-12-12T12:00:00.000Z',
        weeklyReset: '1969-12-16T00:00:00.000Z',
      }),
      now: '1969-12-12T12:00:00.000Z',
    }, /invalid offline --now/i],
  ];

  for (const [label, opts, pattern] of invalid) {
    await t.test(label, () => {
      const { reason } = expectJson(run(opts), 1);
      assert.match(reason, pattern);
    });
  }

  // Offline sizing-only fixture compatibility remains intact when no host flags are given.
  const offline = expectJson(run({
    slices: 15,
    mission: null,
    fleet: null,
    quota: null,
    active: null,
  }), 0);
  assert.equal(offline.action, 'pick');
  assert.equal(offline.mission, undefined);
  assert.equal(offline.scouts[0].host, undefined);
  assert.deepEqual(offline.waves, [{
    wave: 1,
    slices: Array.from({ length: 15 }, (_, i) => `s${i + 1}`),
  }]);

  // Pre-epoch offline sizing with valid historical synthetic usage remains compatible with base instantOf checks.
  const preEpoch = expectJson(run({
    slices: 15,
    mission: null,
    fleet: null,
    quota: null,
    active: null,
    now: '1969-12-12T12:00:00.000Z',
    usage: buildUsage({ claude: 1, openai: 1 }, {
      at: '1969-12-12T12:00:00.000Z',
      weeklyReset: '1969-12-16T00:00:00.000Z',
    }),
  }), 0);
  assert.equal(preEpoch.action, 'pick');
  assert.equal(preEpoch.mission, undefined);
  assert.equal(preEpoch.scouts[0].host, undefined);
  assert.deepEqual(preEpoch.waves, [{
    wave: 1,
    slices: Array.from({ length: 15 }, (_, i) => `s${i + 1}`),
  }]);
});
