import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DRIVERS } from '../runtime/allocation/quota-pace.mjs';
import { MODEL_IDS, modelSpec } from '../runtime/allocation/quota-pick.mjs';

const table = JSON.parse(readFileSync(new URL('./fixtures/family-quota.json', import.meta.url), 'utf8'));
const command = fileURLToPath(new URL('../runtime/allocation/dispatch.mjs', import.meta.url));
const now = '2026-03-01T10:00:00Z';
const reset = '2026-03-01T11:00:00Z';
const providers = table.labs.map((lab) => ({
  providerInstanceId: lab, driverKind: DRIVERS[lab], canRunChildTask: true, canRunCrossProviderChildTask: true,
  models: Object.keys(MODEL_IDS).map(modelSpec).filter((model) => model.lab === lab)
    .map(({ model, option }) => ({ id: model, options: [{ id: option, values: ['medium', 'high'] }] })),
}));
const settings = { providerInstances: Object.fromEntries(providers.map(({ providerInstanceId, driverKind }) =>
  [providerInstanceId, { driver: driverKind, enabled: true }])) };

function snapshots({ claude = [[30, 70]], openai = [[30, 70]], google = [30, 70], fableUsed } = {}) {
  const window = (kind, remaining, id = kind) => ({
    id, kind, usedPercent: 100 - remaining, resetsAt: reset, windowDurationMins: kind === 'session' ? 300 : 10080,
  });
  const accounts = [['claude', claude], ['openai', openai]].flatMap(([lab, seats]) => seats.map((reading, index) => {
    const windows = table.windows.map((kind, i) => window(kind, reading[i]));
    if (lab === 'claude' && fableUsed !== undefined) windows.push(window('weekly', 100 - fableUsed, 'seven_day_fable'));
    return { id: `fixture-subscription-${lab}-${index}`, driver: DRIVERS[lab], attempt: { ok: true },
      usageLimits: { checkedAt: now, windows } };
  }));
  const buckets = table.windows.map((kind, i) => ({
    id: 'neon', window: kind === 'session' ? '5h' : kind, remaining_fraction: google[i] / 100, reset_time: reset,
  }));
  return [{ accounts }, { kind: 'antigravity', checkedAt: now, buckets }];
}

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'axstack-dispatch-council-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  function write(name, value) {
    const path = join(home, name);
    writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    return path;
  }
  return ({ quota, first = { providers }, second, time = now, hold, catalogs, instanceSettings = settings,
    flags = ['--council', '--phase', 'alignment'] } = {}) => {
    const args = [...flags, '--settings', write('settings.json', instanceSettings),
      '--usage-file', write('usage.json', snapshots(quota)), '--now', time, '--json'];
    if (first) args.push('--capabilities', write('first.json', first));
    if (second) args.push('--capabilities-reread', write('second.json', second));
    if (hold) args.push('--cache-file', write('cache.json', { version: 1, accounts: {}, holds: { [hold]: reset } }));
    if (catalogs) {
      const dir = join(home, 'catalogs');
      mkdirSync(dir, { recursive: true });
      for (const { providerInstanceId: id, driverKind: driver, models } of catalogs) {
        write(`catalogs/${id}.json`, { instanceId: id, driver, status: 'ready', enabled: true, installed: true,
          models: models.map(({ id: slug, options }) => ({ slug, capabilities: {
            optionDescriptors: options.map(({ id, values }) => ({ id, options: values.map((value) => ({ id: value })) })),
          } })) });
      }
      args.push('--catalog-dir', dir);
    }
    const { error, status, stdout, stderr } = spawnSync(process.execPath, [command, ...args], {
      env: { ...process.env, HOME: home }, encoding: 'utf8',
    });
    assert.ifError(error);
    assert.equal(stderr, '');
    return { status, result: JSON.parse(stdout) };
  };
}

function assertReduced({ status, result }, omittedLab, { phase = 'alignment', budget = false, efforts = ['high', 'high'] } = {}) {
  const labs = table.labs.filter((lab) => lab !== omittedLab);
  assert.equal(status, 0, result.reason);
  assert.equal(result.action, 'pick');
  assert.equal(result.role, 'axstack-council');
  assert.equal(result.phase, phase);
  assert.equal(result.budget, budget);
  assert.equal(result.effort, efforts[0]);
  assert.deepEqual(result.roster, { labs, omittedLab, reason: 'family quota below 5%' });
  assert.equal(result.requiredCalls, 4);
  assert.deepEqual(result.blindLabels, ['A', 'B']);
  assert.deepEqual(result.judgeRubric.forcedRank, ['#1', '#2']);
  assert.equal(result.grantsAuthority, false);
  assert.equal(result.evidenceCheck, undefined);
  assert.doesNotMatch(JSON.stringify(result), /fixture-subscription|familyEvidence/);
  const proposalRole = phase === 'research' ? 'research' : 'design';
  for (const [panel, role, effort] of [[result.proposals, proposalRole, efforts[0]], [result.judges, 'review', efforts[1]]]) {
    assert.deepEqual(panel.map(({ lab }) => lab), labs);
    for (const { lab, target, delegateArgs } of panel) {
      assert.equal(target.providerInstanceId, lab);
      assert.deepEqual(Object.values(target.options), [effort]);
      assert.deepEqual(delegateArgs, { role, isolation: 'shared', target });
    }
  }
}

function assertHeld({ status, result }, action = 'held') {
  assert.equal(status, 2);
  assert.equal(result.action, action, result.reason);
  assert.equal(result.proposals, undefined);
  assert.equal(result.judges, undefined);
  return result;
}

test('dispatch reduces each omitted family for exhausted and emergency quota', (t) => {
  const dispatch = fixture(t);
  for (const lab of table.labs) {
    for (const windows of [[0, 70], [70, 4.99]]) {
      assertReduced(dispatch({ quota: { [lab]: lab === 'google' ? windows : [windows] } }), lab);
    }
  }
});

test('dispatch keeps exact thresholds and mixes the two decision windows on the gathered cohort', (t) => {
  const dispatch = fixture(t);
  for (const { seats, remaining } of table.mixed.filter(({ bindingWindow }) => bindingWindow === 'session')) {
    const outcome = dispatch({ quota: { openai: seats } });
    if (remaining < 5) assertReduced(outcome, 'openai');
    else {
      assert.equal(outcome.status, 0);
      assert.equal(outcome.result.requiredCalls, 6);
    }
  }
  for (const remaining of [5, 10, 10.01]) {
    const { status, result } = dispatch({ quota: { google: [remaining, 70] } });
    assert.equal(status, 0);
    assert.equal(result.roster, undefined);
    assert.equal(result.requiredCalls, 6);
    assert.match(result.evidenceCheck, /--evidence FILE$/);
  }
  assertHeld(dispatch({ quota: { openai: [[0, 70]], google: [70, 10] } }));
  assertReduced(dispatch({ quota: { openai: [[0, 70]], google: [70, 10.01] } }), 'openai');
});

test('dispatch preserves policy gates for an omitted and a retained seat', (t) => {
  const dispatch = fixture(t);
  const quota = { claude: [[4.99, 70]] };
  const missingFable = providers.map((p) => ({ ...p, models: p.models.filter(({ id }) => id !== MODEL_IDS.fable) }));
  const second = { providers };
  for (const override of [
    { quota: { ...quota, fableUsed: 95 } }, { first: null, second: undefined },
    { first: { providers: missingFable } }, { catalogs: missingFable },
    { first: { providers: providers.map((p) => ({ ...p, canRunChildTask: p.driverKind !== 'claudeAgent' })) } },
    { instanceSettings: { providerInstances: { ...settings.providerInstances, duplicate: settings.providerInstances.claude } } },
    { hold: 'claude' }, { hold: 'openai' }, { time: '2026-03-01T10:01:31Z' },
    { flags: ['--council', '--phase', 'research', '--budget', '--tokens', '80001'] },
  ]) assert.equal(assertHeld(dispatch({ quota, second, ...override })).roster, undefined);
  const denied = providers.map((p) => ({ ...p, canRunCrossProviderChildTask: p.driverKind !== 'codex' }));
  assertHeld(dispatch({ quota, first: { providers: denied } }));
  assertHeld(dispatch({ quota, first: { providers: denied }, second }));
  const retainedCatalogGap = providers.map((p) => p.providerInstanceId === 'openai' ? { ...p, models: [] } : p);
  assertHeld(dispatch({ quota, second, catalogs: retainedCatalogGap }));
});

test('dispatch re-reads only retained gaps and preserves first-read bindings and panel kinds', (t) => {
  const dispatch = fixture(t);
  const quota = { openai: [[0, 70]] };
  const flags = ['--council', '--phase', 'research', '--budget', '--tokens', '80000'];
  const claudeWithoutFable = { ...providers[0], models: providers[0].models.filter(({ id }) => id !== MODEL_IDS.fable) };
  const first = { providers: [claudeWithoutFable, providers[1]], inheritedProviderInstanceId: 'claude' };
  const retry = assertHeld(dispatch({ quota, flags, first }), 'reread');
  assert.deepEqual(retry.seats, [{ kind: 'proposal', lab: 'google', model: MODEL_IDS.helium },
    { kind: 'judge', lab: 'google', model: MODEL_IDS.neon }]);
  assert.equal(retry.grantsAuthority, false);
  const partial = { providers: providers.map((p) => ({ ...p, models: p.models.filter(({ id }) => id !== MODEL_IDS.neon) })) };
  assertHeld(dispatch({ quota, flags, first, second: partial }));
  const outcome = dispatch({ quota, flags, first, second: { providers } });
  assertReduced(outcome, 'openai', { phase: 'research', budget: true, efforts: ['medium', 'high'] });
  assert.deepEqual(outcome.result.proposals.map(({ model }) => model), [MODEL_IDS.haiku, MODEL_IDS.helium]);
  assert.deepEqual(outcome.result.judges.map(({ model }) => model), [MODEL_IDS.opus, MODEL_IDS.neon]);
  assert.equal(outcome.result.judges[0].fallback.from, MODEL_IDS.fable);
  assert.equal(outcome.result.judges[1].reason, 'catalog re-read');
});

test('dispatch preserves Arena and scouting requirements', (t) => {
  const dispatch = fixture(t);
  const flags = ['--council', '--arena'];
  const { status, result } = dispatch({ flags });
  assert.equal(status, 0);
  assert.equal(result.requiredCalls, 9);
  for (const panel of [result.proposals, result.challenges, result.judges]) {
    assert.deepEqual(panel.map(({ lab }) => lab), table.labs);
  }
  const quota = { google: [0, 70] };
  assertHeld(dispatch({ flags, quota }));
  const scout = ['--role', 'axstack-scout', '--tokens', '80000'];
  assert.equal(dispatch({ flags: scout }).result.requiredCalls, 6);
  assertHeld(dispatch({ flags: scout, quota }));
});
