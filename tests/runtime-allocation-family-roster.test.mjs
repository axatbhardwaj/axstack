import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as policy from '../runtime/allocation/quota-pick.mjs';
import { DRIVERS } from '../runtime/allocation/quota-pace.mjs';
import { finalizeQuota, gather, mergeProbeIntoDisk, probeQuota } from '../runtime/allocation/quota-sources.mjs';

const table = JSON.parse(readFileSync(new URL('./fixtures/family-quota.json', import.meta.url), 'utf8'));
const now = Date.parse('2026-03-01T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const reset = iso(now + 3_600_000);
const window = (kind, remaining, id = kind) => ({
  id, kind, usedPercent: 100 - remaining, resetsAt: reset, windowDurationMins: kind === 'session' ? 300 : 10080,
});

function account(lab, id, [weekly, session], { at = now, failed = false, extra = [] } = {}) {
  return {
    id, driver: DRIVERS[lab], attempt: { ok: !failed },
    usageLimits: { checkedAt: iso(at), windows: [window('weekly', weekly), window('session', session), ...extra] },
  };
}

function inputs({ claude = [[30, 70]], openai = [[30, 70]], google = [30, 70] } = {}, at = now) {
  const accounts = [['claude', claude], ['openai', openai]].flatMap(([lab, seats]) =>
    seats.map((reading, i) => Array.isArray(reading) ? account(lab, `${lab}-${i}`, reading, { at }) : reading));
  const buckets = table.windows.map((kind, i) => ({
    id: 'neon', window: kind === 'session' ? '5h' : kind, remaining_fraction: google[i] / 100, reset_time: reset,
  }));
  return [{ accounts }, { kind: 'antigravity', checkedAt: iso(at), buckets }];
}

const settings = { providerInstances: Object.fromEntries(table.labs.map((lab) =>
  [`${lab}-instance`, { driver: DRIVERS[lab], enabled: true }])) };
const catalogs = table.labs.map((lab) => ({
  instanceId: `${lab}-instance`, driver: DRIVERS[lab], enabled: true, installed: true, status: 'ready',
  models: Object.keys(policy.MODEL_IDS).map(policy.modelSpec).filter((model) => model.lab === lab)
    .map(({ model, option }) => ({
      slug: model, capabilities: { optionDescriptors: [{ id: option, options: ['medium', 'high'].map((id) => ({ id })) }] },
    })),
}));

function request(quota, options = {}) {
  const pools = quota.workPools ?? quota.pools;
  assert.equal(Object.keys(quota).includes('familyEvidence'), false);
  return { role: 'axstack-council', phase: 'spec', newWork: true, now, settings, catalogs,
    pools, familyEvidence: quota.familyEvidence, ...options };
}

function assertReduced(o, omittedLab) {
  const labs = table.labs.filter((lab) => lab !== omittedLab);
  const plan = policy.planCouncil(o);
  assert.equal(plan.result.action, 'pick');
  assert.deepEqual(plan.result.proposals.map(({ lab }) => lab), labs);
  assert.deepEqual(plan.result.judges.map(({ lab }) => lab), labs);
  assert.deepEqual(plan.result.roster.labs, labs);
  assert.equal(plan.result.roster.omittedLab, omittedLab);
  assert.strictEqual(plan.roster, plan.result.roster);
  assert.strictEqual(plan.roster.evidence, o.familyEvidence);
  assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(plan.roster)), 'evidence'), false);
  assert.deepEqual(plan.seats.map(({ kind, lab }) => [kind, lab]),
    ['proposal', 'judge'].flatMap((kind) => labs.map((lab) => [kind, lab])));
  assert.deepEqual(policy.pick(o), plan.result);
  assert.strictEqual(plan.result.pools, o.pools);
}

function assertOrdinary(o) {
  const plan = policy.planCouncil(o);
  assert.deepEqual(plan.roster.labs, table.labs);
  assert.equal(plan.roster.omittedLab, null);
  assert.equal(Object.keys(plan.result).includes('roster'), false);
  if (plan.seats.length) assert.deepEqual(plan.seats.map(({ kind, lab }) => [kind, lab]),
    ['proposal', 'judge'].flatMap((kind) => table.labs.map((lab) => [kind, lab])));
  assert.deepEqual(policy.pick(o), plan.result);
  return plan;
}

function release(o, authorLabs, options = {}) {
  const { phase, ...request } = o;
  return policy.releaseReviewEligibility({ ...request, role: 'axstack-reviewer', purpose: 'release',
    authorLabs, ...options });
}

function withoutModel(key, effort) {
  const { model, option } = policy.modelSpec(key);
  return catalogs.map((catalog) => ({ ...catalog, models: effort
    ? catalog.models.map((m) => m.slug !== model ? m : {
      ...m, capabilities: { optionDescriptors: [{ id: option, options: [{ id: 'medium' }] }] },
    })
    : catalog.models.filter((m) => m.slug !== model) }));
}

for (const lab of table.labs) {
  for (const binding of table.windows) {
    for (const remaining of [0, 1, 4.99]) {
      test(`verified ${lab} ${binding} at ${remaining}% reduces both Council panels`, async () => {
        const windows = binding === 'weekly' ? [remaining, 70] : [70, remaining];
        const usage = inputs({ [lab]: lab === 'google' ? windows : [windows] });
        const quota = await gather({ now, usage });
        assert.ok(Math.abs(quota.familyEvidence[lab].remaining - remaining) < 1e-9);
        assertReduced(request(quota), lab);
      });
    }
  }

  for (const binding of table.windows) {
    for (const remaining of [...table.thresholds.filter(({ remaining }) => remaining >= 5).map((v) => v.remaining), 7.59]) {
      test(`verified ${lab} ${binding} at ${remaining}% preserves the ordinary panel`, async () => {
        const windows = binding === 'weekly' ? [remaining, 70] : [70, remaining];
        const quota = await gather({ now, usage: inputs({ [lab]: lab === 'google' ? windows : [windows] }) });
        const o = request(quota);
        assert.equal(assertOrdinary(o).result.action, 'pick');
        assert.equal(release(o, ['google']), null);
      });
    }
  }
}

for (const { seats, remaining, bindingWindow } of table.mixed) {
  test(`uses the tighter of the verified work averages for ${JSON.stringify(seats)}`, async () => {
    const quota = await gather({ now, usage: inputs({ openai: seats }) });
    const o = request(quota);
    assert.equal(quota.familyEvidence.openai.bindingWindow, bindingWindow);
    assert.ok(Math.abs(quota.familyEvidence.openai.remaining - remaining) < 1e-9);
    if (remaining < 5) assertReduced(o, 'openai');
    else assert.equal(assertOrdinary(o).result.action, 'pick');
  });
}

test('requires both survivors strictly above 10 percent', async () => {
  for (const remaining of [4.99, 5, 10, 10.01]) {
    const quota = await gather({ now, usage: inputs({ openai: [[0, 70]], google: [70, remaining] }) });
    const o = request(quota);
    if (remaining > 10) assertReduced(o, 'openai');
    else {
      assert.equal(assertOrdinary(o).result.action, 'held');
      assert.equal(release(o, ['openai']), null);
    }
  }
});

test('keeps Arena, Scout, catalog-less and non-new-work calls on their current path', async () => {
  const o = request(await gather({ now, usage: inputs({ google: [4.99, 70] }) }));
  for (const override of [{ arena: true }, { newWork: false }, { catalogs: null }, { settings: undefined },
    { role: 'axstack-scout', phase: 'scout', tokens: 1000 }]) {
    const actual = { ...o, ...override };
    const original = { ...actual, familyEvidence: undefined };
    assertOrdinary(actual);
    assert.equal(JSON.stringify(policy.pick(actual)), JSON.stringify(policy.pick(original)));
  }
  const missingContext = { ...o, phase: 'scout', tokens: policy.MAINTENANCE_TOKENS + 1 };
  assert.equal(assertOrdinary(missingContext).result.reason, 'Haiku proposal above 80k tokens');
});

test('rejects missing, contradictory, future and expired evidence', async () => {
  const o = request(await gather({ now, readingClock: true, usage: inputs({ openai: [[0, 70]] }) }));
  const evidence = o.familyEvidence;
  const revise = (lab, fields) => ({ ...evidence, [lab]: { ...evidence[lab], ...fields } });
  for (const override of [
    { familyEvidence: undefined },
    { familyEvidence: { ...evidence, openai: null } },
    { familyEvidence: { ...evidence, google: null } },
    { familyEvidence: revise('claude', { remaining: 40 }) },
    { familyEvidence: revise('google', { bindingWindow: 'mixed' }) },
    { familyEvidence: revise('openai', { oldestCheckedAt: iso(now + 1) }) },
    { familyEvidence: revise('openai', { validUntil: iso(now + 90_001) }) },
    { now: Date.parse(evidence.openai.validUntil) },
  ]) {
    const blocked = { ...o, ...override };
    assert.equal(assertOrdinary(blocked).result.action, 'held');
    assert.equal(release(blocked, ['openai']), null);
  }
  assertReduced({ ...o, now: Date.parse(evidence.openai.validUntil) - 1 }, 'openai');
});

test('a live manual hold rules out a reduced Council and release review for either family', async () => {
  const probe = await probeQuota({ now, usage: inputs({ openai: [[0, 70]] }) });
  for (const lab of ['claude', 'openai']) {
    const o = request(finalizeQuota(probe, null, { [lab]: reset }));
    assert.equal(o.pools[lab].hold, reset);
    assert.equal(o.familyEvidence[lab], null);
    const plan = assertOrdinary(o);
    assert.equal(plan.result.action, 'held');
    assert.ok(plan.seats.filter((seat) => seat.lab === lab).every(({ candidates }) => !candidates.length));
    assert.equal(release(o, ['openai']), null);
  }
});

test('requires the omitted proposal and judge independently and retains only surviving catalog gaps', async () => {
  const quota = await gather({ now, usage: inputs({ claude: [[4.99, 70]] }) });
  const o = request(quota, { phase: 'alignment' });
  assertReduced(o, 'claude');
  for (const override of [
    { catalogs: withoutModel('opus') },
    { catalogs: withoutModel('fable', 'high') },
    { settings: { providerInstances: { ...settings.providerInstances, second: { driver: DRIVERS.claude, enabled: true } } } },
  ]) {
    const plan = assertOrdinary({ ...o, ...override });
    assert.equal(plan.result.action, 'held');
    assert.ok(plan.seats.filter(({ lab }) => lab === 'claude').every(({ seat, candidates }) => !seat && !candidates.length));
  }
  const gap = policy.planCouncil({ ...o, catalogs: withoutModel('neon') });
  assert.equal(gap.result.action, 'held');
  assert.equal(gap.roster.omittedLab, 'claude');
  assert.ok(gap.seats.every(({ lab }) => lab !== 'claude'));
  const missing = gap.seats.filter(({ seat }) => !seat);
  assert.deepEqual(missing.map(({ kind, lab }) => [kind, lab]), [['proposal', 'google'], ['judge', 'google']]);
  assert.ok(missing.every(({ candidates }) => candidates[0].model === policy.MODEL_IDS.neon));
});

test('release eligibility checks every high binding before excluding writers, pins or other labs', async () => {
  const quota = await gather({ now, usage: inputs({ google: [0, 70] }) });
  const o = request(quota);
  assert.deepEqual(release(o, ['google']).eligibleLabs, ['claude', 'openai']);
  const eligibility = release(o, [policy.MODEL_IDS.opus], { lab: 'openai' });
  assert.deepEqual(eligibility.eligibleLabs, ['openai']);
  assert.strictEqual(eligibility.roster.evidence, o.familyEvidence);
  assert.equal(release(o, ['claude', 'openai']), null);
  assert.equal(release(o, ['claude'], { exclude: ['openai'] }), null);
  assert.equal(release(o, ['claude'], { lab: 'google' }), null);
  assert.equal(release(o, ['claude'], { scheduled: true }), null);
  assert.equal(release(o, ['claude'], { purpose: 'peer' }), null);
  assert.equal(release(o, ['claude'], { catalogs: withoutModel('opus', 'high') }), null);
  assert.equal(release(o, ['claude'], { catalogs: withoutModel('neon', 'high') }), null);
  const { phase, ...review } = o;
  const advisory = { ...review, role: 'axstack-reviewer', purpose: 'release', authorLabs: ['claude', 'google'] };
  assert.equal(policy.pick(advisory).lab, 'openai');
  assert.deepEqual(policy.pick(advisory), policy.pick({ ...advisory, familyEvidence: undefined }));
});

for (const [first, second] of [[5, 15], [4.99, 4.99]]) {
  for (const reversed of [false, true]) {
    const order = (seats) => reversed ? seats.toReversed() : seats;
    const readings = (at, kind) => {
      const peer = account('claude', 'peer', [second, 70], { at });
      const primary = account('claude', 'primary', [first, 70], { at, failed: kind === 'failed' });
      if (kind === 'partial') primary.usageLimits.windows.pop();
      if (kind === 'opus') primary.usageLimits.windows.push(window('weekly', 0, 'seven_day_opus'));
      if (kind === 'fable') primary.usageLimits.windows.push(window('weekly', 5, 'seven_day_fable'));
      const duplicate = account('claude', 'primary', [first, 70], { at, failed: true });
      return inputs({ claude: order(kind === 'duplicate' ? [primary, peer, duplicate] : [primary, peer]),
        google: first === 5 ? [4.99, 70] : [30, 70] }, at);
    };

    test(`disputed Claude ${first}% and ${second}% never proves either roster seat (reversed: ${reversed})`, async () => {
      let disk = { version: 1, accounts: {}, holds: {} };
      for (const [i, kind] of ['complete', 'duplicate', 'failed', 'partial', 'opus', 'fable', 'complete'].entries()) {
        const at = now + 1000 * i;
        const probe = await probeQuota({ now: at, usage: readings(at, kind) });
        const prior = disk;
        disk = mergeProbeIntoDisk(probe, prior);
        const quota = finalizeQuota(probe, disk, {}, [], prior);
        const o = request(quota, { now: at });
        if (kind === 'complete') {
          assert.ok(Math.abs(quota.familyEvidence.claude.remaining - (first + second) / 2) < 1e-9);
          if (first === 4.99) {
            assertReduced(o, 'claude');
            assert.deepEqual(release(o, ['google']).eligibleLabs, ['openai']);
          } else {
            assert.equal(assertOrdinary(o).result.action, 'held');
            assert.equal(release(o, ['google']), null);
          }
          continue;
        }
        assert.equal(quota.familyEvidence.claude, null, kind);
        if (['failed', 'partial', 'opus'].includes(kind)) {
          assert.equal(o.pools.claude.viableAccounts, 1, kind);
          assert.ok(Math.abs(o.pools.claude.remaining - second) < 1e-9, kind);
        }
        const plan = assertOrdinary(o);
        assert.equal(plan.result.action, 'held', kind);
        assert.equal(release(o, ['google']), null, kind);
        if (first === 4.99 || kind === 'fable') {
          const claude = plan.seats.filter(({ lab }) => lab === 'claude');
          assert.ok(claude.every(({ candidates }) => candidates.every(({ key }) => key !== 'fable')), kind);
        }
        if (first === 4.99) {
          assert.ok(plan.seats.filter(({ lab }) => lab === 'claude')
            .every(({ seat, candidates }) => !seat && candidates.length === 0), kind);
        }
      }
    });
  }
}
