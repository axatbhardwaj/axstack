import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DRIVERS } from '../runtime/allocation/quota-pace.mjs';
import { MODEL_IDS, modelSpec } from '../runtime/allocation/quota-pick.mjs';

const cli = fileURLToPath(new URL('../runtime/allocation/quota.mjs', import.meta.url));
const { labs, windows, thresholds } = JSON.parse(readFileSync(new URL('./fixtures/family-quota.json', import.meta.url)));
const now = '2026-03-01T10:00:00Z';
const reset = '2026-03-01T11:00:00Z';
const privateId = (lab) => `private-fixture-subscription-${lab}`;
const balance = (remaining, binding) => windows.map((kind) => kind === binding ? remaining : 70);

function snapshot(balances, checkedAt) {
  const reading = (lab, i) => balances[lab]?.[i] ?? 70;
  const accounts = ['claude', 'openai'].filter((lab) => balances[lab] !== null).map((lab) => ({
    id: privateId(lab), driver: DRIVERS[lab],
    usageLimits: { checkedAt: checkedAt[lab] ?? now, windows: windows.map((kind, i) => ({
      id: kind, kind, usedPercent: 100 - reading(lab, i), resetsAt: reset,
      windowDurationMins: kind === 'session' ? 300 : 10080,
    })) },
  }));
  return balances.google === null ? [{ accounts }] : [{ accounts }, {
    kind: 'antigravity', id: privateId('google'), checkedAt: checkedAt.google ?? now,
    buckets: windows.map((kind, i) => ({
      id: 'neon', window: kind === 'session' ? '5h' : kind,
      remaining_fraction: reading('google', i) / 100, reset_time: reset,
    })),
  }];
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-quota-council-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const catalogs = join(dir, 'catalogs');
  mkdirSync(catalogs);
  const write = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  return ({
    balances = {}, checkedAt = {}, holds = {}, disabled, ambiguous, missingModel, notReady,
    catalog = true, args = ['--council', '--phase', 'alignment'], scopedOpus = false,
  } = {}) => {
    const providerInstances = Object.fromEntries(labs.map((lab) =>
      [lab, { driver: DRIVERS[lab], enabled: lab !== disabled }]));
    if (ambiguous) providerInstances.duplicate = providerInstances[ambiguous];
    write('settings', { providerInstances });
    for (const lab of labs) {
      const models = Object.keys(MODEL_IDS).map(modelSpec).filter((model) =>
        model.lab === lab && model.model !== missingModel).map(({ model, option }) => ({
        slug: model, capabilities: { optionDescriptors: [{ id: option, options: ['medium', 'high'].map((id) => ({ id })) }] },
      }));
      write(`catalogs/${lab}.json`, {
        instanceId: lab, driver: DRIVERS[lab], enabled: true, installed: true,
        status: lab === notReady ? 'loading' : 'ready', models,
      });
    }
    const usage = snapshot(balances, checkedAt);
    if (scopedOpus) usage[0].accounts.find((a) => a.driver === DRIVERS.claude).usageLimits.windows.push({
      id: 'seven_day_opus', kind: 'weekly', usedPercent: 100, resetsAt: reset, windowDurationMins: 10080,
    });
    write('usage', usage);
    write('cache', { version: 1, accounts: {}, holds });
    const flags = catalog ? ['--catalog-dir', catalogs] : [];
    const result = spawnSync(process.execPath, [cli, 'pick', ...args, ...flags,
      '--usage-file', 'usage', '--settings', 'settings', '--cache-file', 'cache', '--no-cache', '--now', now, '--json'],
    { cwd: dir, env: {}, encoding: 'utf8', timeout: 10_000 });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(readFileSync(join(dir, 'cache'), 'utf8'), JSON.stringify({ version: 1, accounts: {}, holds }));
    return { ...result, pick: result.stdout ? JSON.parse(result.stdout) : null };
  };
}

function panel(result, omittedLab) {
  const { status, stdout, stderr, pick } = result;
  assert.equal(status, 0, pick?.reason ?? stderr);
  assert.equal(pick.action, 'pick');
  const expected = labs.filter((lab) => lab !== omittedLab);
  assert.deepEqual(pick.proposals.map(({ lab }) => lab), expected);
  assert.deepEqual(pick.judges.map(({ lab }) => lab), expected);
  assert.ok(pick.judges.every(({ target }) => Object.values(target.options)[0] === 'high'));
  if (omittedLab) assert.deepEqual(pick.roster, {
    labs: expected, omittedLab, reason: 'family quota below 5%',
  });
  else assert.equal(Object.hasOwn(pick, 'roster'), false);
  assert.doesNotMatch(stdout, /private-fixture-subscription|familyEvidence|"evidence"/);
}

function held({ status, pick, stderr }) {
  assert.equal(status, 2, pick?.reason ?? stderr);
  assert.equal(pick.action, 'held');
  assert.equal(pick.proposals, undefined);
  assert.equal(pick.judges, undefined);
  return pick;
}

for (const lab of labs) {
  for (const binding of windows) {
    for (const { remaining } of thresholds.filter(({ remaining }) => remaining < 5)) {
      test(`quota CLI selects two Council families when ${lab} has ${remaining}% ${binding} left`, (t) => {
        panel(fixture(t)({ balances: { [lab]: balance(remaining, binding) } }), lab);
      });
    }
  }
}

test('quota CLI preserves ordinary Council at 5% and 10% and requires survivors above 10%', (t) => {
  const run = fixture(t);
  panel(run());
  for (const { remaining } of thresholds.filter(({ remaining }) => remaining >= 5)) {
    const balances = { google: balance(remaining, 'weekly') };
    panel(run({ balances }));
    const result = run({ balances: { ...balances, openai: [70, 0] } });
    if (remaining > 10) panel(result, 'openai');
    else assert.equal(held(result).roster, undefined);
  }
});

test('quota CLI does not reduce Council around an omitted or retained non-quota block', (t) => {
  const run = fixture(t);
  for (const [lowLab, affectedLab] of [['openai', 'openai'], ['google', 'openai']]) {
    const balances = { [lowLab]: [0, 70] };
    for (const veto of [
      { checkedAt: { [affectedLab]: '2026-03-01T09:58:00Z' } },
      { holds: { [affectedLab]: reset } },
      { disabled: affectedLab },
      { ambiguous: affectedLab },
      { balances: { ...balances, [affectedLab]: null } },
    ]) {
      assert.equal(held(run({ balances, ...veto })).roster, undefined, JSON.stringify(veto));
    }
    for (const veto of [{ notReady: affectedLab }, { missingModel: MODEL_IDS.astra }]) {
      const result = held(run({ balances, ...veto }));
      if (lowLab === affectedLab) assert.equal(result.roster, undefined, JSON.stringify(veto));
    }
  }
  for (const balances of [{ claude: [0, 70] }, { google: [0, 70] }]) {
    assert.equal(held(run({ balances, scopedOpus: true })).roster, undefined);
  }
  assert.equal(held(run({ balances: { google: [0, 70] }, catalog: false })).roster, undefined);
});

test('quota CLI keeps panel pins invalid and release review advisory outside every writer family', (t) => {
  const run = fixture(t);
  const balances = { google: [0, 70] };
  const invalid = run({ balances, args: ['--council', '--lab', 'openai'] });
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /--lab does not apply to a Council panel/);
  const args = ['--role', 'axstack-reviewer', '--purpose', 'release', '--author-lab', MODEL_IDS.opus,
    '--author-lab', MODEL_IDS.neon];
  const result = run({ balances, args });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.pick.lab, 'openai');
  assert.equal(result.pick.target.options.reasoningEffort, 'high');
  assert.doesNotMatch(result.stdout, /"roster"|"evidence"|familyEvidence|private-fixture-subscription/);
  assert.equal(run({ balances, args: [...args, '--lab', 'claude'] }).status, 1);
});
