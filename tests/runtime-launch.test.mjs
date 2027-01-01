import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { isDeepStrictEqual, promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { capabilityMismatch, dispatch, parseArgs } from '../runtime/allocation/dispatch.mjs';
import { MODEL_IDS } from '../runtime/allocation/quota-pick.mjs';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('../runtime/allocation/launch.mjs', import.meta.url));
const { astra, sol, opus, neon, sonnet, fable } = MODEL_IDS;
const strengths = ['coding_bugfix', 'agentic_terminal', 'frontend_ui_design', 'deep_reasoning_math',
  'long_context', 'research_factuality', 'writing_comms'];
const now = '2026-03-01T10:00:00Z';
const reset = '2026-03-04T22:00:00Z';
const checked = state => state === 'stale' ? '2026-03-01T09:49:00Z' : now;
const used = state => ({ behind: 82, reserve: 94, exhausted: 100 }[state] ?? 43);
const session = state => state === 'emergency' ? 96 : 20;

function usage(openai = 'ok', claude = 'ok', google = 'ok') {
  const account = (driver, state) => ({
    driver, id: 'demo', usageLimits: { checkedAt: checked(state), windows: [
      { kind: 'weekly', windowDurationMins: 10080, usedPercent: used(state),
        resetsAt: state === 'estimated' ? undefined : reset },
      { kind: 'session', windowDurationMins: 300, usedPercent: session(state) },
    ] },
  });
  return [{ kind: 'cliproxy', accounts: [
    ...(openai === 'unknown' ? [] : [account('codex', openai)]),
    ...(claude === 'unknown' ? [] : [account('claudeAgent', claude)]),
  ] }, ...google === 'unknown' ? [] : [{ kind: 'antigravity', checkedAt: checked(google), buckets: [
    { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 1 - used(google) / 100, reset_time: reset },
    { id: 'gemini-5h', window: '5h', remaining_fraction: 1 - session(google) / 100 },
  ] }]];
}

function cards() {
  const models = {};
  for (const [id, code, writing] of [[astra, 43, 42], [sol, 41, 47], [opus, 89, 39], [neon, 55, 96]]) {
    models[id.replace('5-6', '5.6')] = { dispatch_model_id: id,
      domain_strengths_0_100: Object.fromEntries(strengths.map(s => [s, s === 'writing_comms' ? writing : code])) };
  }
  return { snapshot_date: '2026-02-28', models };
}

function capabilities() {
  const provider = (driverKind, id, models) => ({
    providerInstanceId: driverKind, driverKind, canRunChildTask: true, canRunCrossProviderChildTask: true,
    models: models.map(model => ({ id: model, options: [{ id, values: ['medium', 'high'] }] })),
  });
  return { providers: [provider('codex', 'reasoningEffort', [astra, sol]),
    provider('claudeAgent', 'effort', [opus, fable, sonnet]), provider('antigravity', 'thought_level', [neon])] };
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'task-pick-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const config = join(dir, 'axstack');
  mkdirSync(config);
  const scores = join(config, 'model_cards.json');
  const save = (path, data) => { writeFileSync(path, JSON.stringify(data), { mode: 0o600 }); return path; };
  const events = save(join(dir, 'usage'), usage());
  const live = save(join(dir, 'providers'), capabilities());
  const args = ['--usage-file', events, '--now', now, '--json'];
  async function run(query, code = 0, imports = []) {
    const { code: status, stdout, stderr } = await execute(process.execPath, [...imports, script, ...args, ...query], {
      encoding: 'utf8', env: { HOME: dir, XDG_CONFIG_HOME: dir },
    }).catch(error => { if (!Number.isInteger(error.code)) throw error; return error; });
    assert.equal(status ?? 0, code, query.join(' ') + '\n' + (stderr || stdout));
    if (code === 1) { assert.equal(stdout, ''); return stderr; }
    const result = JSON.parse(stdout);
    assert.equal(result.grantsAuthority, false);
    if (code === 2) {
      noSettings(result);
      if (query.includes('--user-model')) assert.equal(result.requestedModel, query[query.indexOf('--user-model') + 1]);
    } else if (result.role === 'axstack-driver' && !result.taskUsed) assert.match(result.reason, /task type had no influence/i);
    return result;
  }
  const providerInstances = Object.fromEntries(capabilities().providers.map(({ driverKind }) =>
    [driverKind, { driver: driverKind, enabled: true }]));
  const local = [...args, '--settings', save(join(dir, 'settings'), { providerInstances })];
  return { args: local, dir, events, live, scores, run, save };
}

function noSettings(result) {
  assert.equal(result.action, 'held');
  assert.ok(result.reason);
  if (result.requestedModel) assert.equal(result.replay, undefined);
  assert.doesNotMatch(JSON.stringify(result), /"(delegateArgs|modelSelection|target|options|providerInstanceId|instanceId|usualModel)":/);
}

const role = name => ['--role', 'axstack-' + name];
const task = name => ['--task', name];
const driver = [...role('driver'), ...task('coding_bugfix')];
const user = model => ['--user-model', model];
const writer = ['--author-lab', 'google'];
const unused = /Task type is not used for this role/;
const reviewer = [...role('reviewer'), ...task('other'), ...writer];

// Each case owns its files. Run at most two CLI processes concurrently.
describe('launch helper', { concurrency: 2 }, () => {
  test('a command returns the dispatcher binding for each launch and effort key', async t => {
    const { run, live, save } = fixture(t);
    for (const [lab, provider, model, key, effort] of [
      ['openai', 'codex', astra, 'reasoningEffort', 'high'],
      ['claude', 'claudeAgent', opus, 'effort', 'medium'],
      ['google', 'antigravity', neon, 'thought_level', 'high'],
    ]) {
      const caps = capabilities();
      save(live, caps);
      const query = [...driver, '--lab', lab, '--capabilities', live];
      const sub = await run(query);
      const thread = await run([...query, '--launch', 'thread']);
      const target = { providerInstanceId: provider, model, options: { [key]: effort } };
      assert.deepEqual(sub.delegateArgs, { role: 'general', isolation: 'worktree', target });
      assert.equal(capabilityMismatch(caps, target, provider), null);
      assert.deepEqual(thread.modelSelection, { instanceId: provider, model, options: target.options });
      assert.match(thread.warning, /worktree/);
      assert.ok(!thread.delegateArgs && !sub.modelSelection && thread.capabilitiesChecked);
      caps.providers.find(p => p.driverKind === provider).models[0].options[0].id = 'wrong';
      save(live, caps);
      assert.match((await run(query, 2)).reason, new RegExp(key));
    }
    assert.match((await run([...role('author'), ...task('other'), '--launch', 'thread'])).warning, /worktree/);
  });

  test('quota warnings match dispatch and do not change the pick', async t => {
    const { gather } = await import('../runtime/allocation/quota-sources.mjs');
    const { args, dir, run } = fixture(t);
    const cachePath = join(dir, 'history');
    for (const hours of [2, 1]) {
      const time = Date.parse(now) - hours * 3600000;
      const snapshot = usage();
      const limits = snapshot[0].accounts[0].usageLimits;
      limits.checkedAt = new Date(time).toISOString();
      limits.windows[0].usedPercent -= hours * 10;
      await gather({ now: time, cachePath, usage: snapshot, outlook: true });
    }
    const flags = ['--cache-file', cachePath];
    const expected = await dispatch(parseArgs([...args, ...role('driver'), ...flags]));
    assert.equal(expected.result.quotaWarnings[0].lab, 'openai');
    const baseline = await run(driver);
    assert.ok(!('quotaWarnings' in baseline));
    const warned = await run([...driver, ...flags]);
    assert.deepEqual(warned.quotaWarnings, expected.result.quotaWarnings);
    assert.deepEqual(warned.delegateArgs, baseline.delegateArgs);
  });

  test('different strengths change a lower preference only with a clear advantage', async t => {
    const { run, scores, save } = fixture(t);
    const writing = [...role('driver'), ...task('writing_comms')];
    for (const query of [driver, writing]) {
      const result = await run(query);
      assert.equal(result.delegateArgs.target.model, astra);
      assert.equal(result.rule, 'role');
      assert.equal(result.taskUsed, false);
      assert.match(result.reason, /missing/);
      assert.match(result.reason, /model_cards\.json/);
      assert.match(result.reason, /Axstack config/i);
      assert.doesNotMatch(result.reason, /points|cutoff|judgment/i);
      assert.equal((await run([...query, ...user(opus)])).taskUsed, false);
    }
    const file = cards();
    save(scores, file);
    for (const [query, model] of [[driver, opus], [writing, neon]]) {
      const result = await run(query);
      assert.equal(result.delegateArgs.target.model, model);
      const thread = await run([...query, '--launch', 'thread']);
      const { providerInstanceId, options } = result.delegateArgs.target;
      assert.deepEqual(thread.modelSelection, { instanceId: providerInstanceId, model, options });
      assert.equal(thread.taskUsed, true);
      assert.equal(result.taskUsed, true);
      assert.equal(result.rule, 'strength');
      assert.match(result.reason, /judg/i);
    }
    const sweep = await run([...role('sweeper'), ...task('coding_bugfix')]);
    assert.equal(sweep.delegateArgs.target.model, neon);
    assert.equal(sweep.taskUsed, false);
    file.models[astra].domain_strengths_0_100.coding_bugfix = 88;
    save(scores, file);
    assert.equal((await run(driver)).delegateArgs.target.model, astra);
  });

  test('performance sets the ordinary driver choice before ranking', async t => {
    const { args, run, events, scores, save } = fixture(t);
    const purpose = ['--purpose', 'performance'];
    const ordinary = await dispatch(parseArgs([...args, ...role('driver'), ...purpose]));
    const other = [...role('driver'), ...task('other')];
    save(scores, cards());
    assert.deepEqual((await run([...other, ...purpose])).delegateArgs, ordinary.result.delegateArgs);
    const ranked = await run([...driver, ...purpose]);
    assert.notEqual(ranked.delegateArgs.target.model, ordinary.result.target.model);
    assert.deepEqual(ranked.delegateArgs, (await run(driver)).delegateArgs);
    assert.equal(ranked.taskUsed, true);
    assert.equal(ranked.purposeChanged, false);
    assert.match(ranked.purposeReason, /ordinary.*no effect/i);
    save(events, usage('exhausted', 'ok', 'exhausted'));
    const unchanged = await run([...driver, ...purpose]);
    assert.deepEqual(unchanged.delegateArgs, (await run(driver)).delegateArgs);
    assert.equal(unchanged.purposeChanged, false);
    assert.match(unchanged.purposeReason, /no effect/i);
    assert.doesNotMatch(unchanged.purposeReason, /changed/i);
  });

  test('simulation of a driver purpose that fixes the model leaves no choice for scores', async t => {
    const { run, scores, save } = fixture(t);
    save(scores, cards());
    const preload = `
      import { mock } from 'node:test';
      const url = '${new URL('../runtime/allocation/quota-pick.mjs', import.meta.url)}';
      const policy = await import(url);
      const pick = o => policy.pick(o.role === 'axstack-driver' && o.purpose === 'performance'
        ? { ...o, role: 'axstack-verifier', mode: 'video', purpose: undefined } : o);
      mock.module(url, { exports: { ...policy, pick } });`;
    const choice = await run([...driver, '--purpose', 'performance'], 0,
      ['--experimental-test-module-mocks', '--import', 'data:text/javascript,' + encodeURIComponent(preload)]);
    assert.equal(choice.delegateArgs.target.model, astra);
    assert.equal(choice.rule, 'fixed');
    assert.match(choice.reason, /purpose.*no choice/i);
  });

  test('a driver distinguishes an unscored type from scores agreeing with the ordinary pick', async t => {
    const { run, save, scores } = fixture(t);
    const file = cards();
    save(scores, file);
    const unscored = await run([...role('driver'), ...task('other')]);
    assert.match(unscored.reason, /other.*no score/i);
    assert.equal(unscored.delegateArgs.target.model, astra);
    file.models[astra].domain_strengths_0_100.coding_bugfix = 98;
    save(scores, file);
    const same = await run(driver);
    assert.equal(same.taskUsed, false);
    assert.deepEqual(same.delegateArgs, unscored.delegateArgs);
    assert.match(same.reason, /agree/i);
  });

  test('scores cannot displace the user, a fixed requirement, security or writing restrictions', async t => {
    const { run, scores, save } = fixture(t);
    save(scores, cards());
    for (const [args, model, rule] of [
      [[...driver, ...user(neon)], neon, 'user'],
      [[...role('author'), ...task('coding_bugfix'), '--purpose', 'complex'], astra, 'fixed'],
      [[...role('verifier'), ...task('coding_bugfix'), '--mode', 'video'], astra, 'fixed'],
      [[...role('reviewer'), ...task('coding_bugfix'), ...writer, '--security'], astra, 'role'],
      [[...role('author'), ...task('coding_bugfix'), '--author-lab', astra], sol, 'writer'],
    ]) {
      const result = await run(args);
      assert.equal(result.delegateArgs.target.model, model);
      assert.equal(result.rule, rule);
      if (args.includes('--security')) {
        assert.match(result.reason, unused);
        assert.match(result.reason, /meets.*security.*review/i);
      }
      assert.equal(result.taskUsed, false);
      assert.ok(result.reason);
    }
    const outside = await run([...role('reviewer'), ...task('coding_bugfix'), '--author-lab', opus]);
    assert.equal(outside.delegateArgs.target.model, astra);
    assert.equal(outside.taskUsed, false);
    const author = [...role('author'), ...task('other'), ...writer];
    for (const flag of ['--author-lab', '--lab']) {
      const conflict = await run([...author, flag, 'claude'], 2);
      assert.equal(conflict.replay, undefined);
      assert.match(conflict.reason, /writing labs/);
    }
    const conflict = await run([...author, '--purpose', 'complex'], 2);
    assert.match(conflict.reason, /fixed.*complex.*purpose.*writing lab.*google/);
    assert.doesNotMatch(conflict.reason, /no eligible/);
    const peer = await run([...role('reviewer'), ...task('other'), '--purpose', 'peer']);
    assert.equal(peer.purposeChanged, true);
    assert.match(peer.purposeReason, /made.*possible/i);
    assert.equal(peer.taskUsed, false);
    assert.match(peer.reason, unused);
    assert.equal((await run([...driver, '--security', '--lab', 'claude'])).delegateArgs.target.options.effort, 'high');
    const second = await run([...role('author'), ...task('coding_bugfix'), '--author-lab', opus]);
    assert.equal(second.delegateArgs.target.model, opus);
    assert.equal(second.rule, 'writer');
  });

  test('unhealthy or uncertain pools cannot win on scores, including an uncertain usual pick', async t => {
    const { run, events, scores, save } = fixture(t);
    const file = cards();
    file.models[neon].domain_strengths_0_100.coding_bugfix = 41;
    save(scores, file);
    for (const state of ['behind', 'estimated', 'stale', 'unknown', 'reserve', 'exhausted', 'emergency']) {
      save(events, usage('ok', state));
      const pick = await run(driver);
      const pool = pick.pools.claude;
      if (state === 'estimated') assert.equal(pool.pressureEstimated, true);
      else if (state === 'stale') assert.equal(pool.stale, true);
      else assert.equal(pool.state, state);
      assert.equal(pick.pools.openai.state, 'ok');
      assert.equal(pick.pools.openai.pressureEstimated, false);
      assert.equal(pick.delegateArgs.target.model, astra);
      assert.equal(pick.taskUsed, false);
    }
    save(events, usage('estimated'));
    const estimated = await run(driver);
    assert.equal(estimated.delegateArgs.target.model, astra);
    assert.equal(estimated.taskUsed, false);
    assert.doesNotMatch(estimated.reason, /no healthy|judgment/i);
    assert.match(estimated.reason, /estimated/);
    save(events, [{ error: 'hub unavailable' }, { kind: 'antigravity', error: 'unavailable' }]);
    assert.equal((await run(driver, 2)).unknownPools.length, 3);
  });

  test('a sole healthy driver pool needs no score comparison', async t => {
    const { run, events, scores, save } = fixture(t);
    save(events, usage('ok', 'behind', 'exhausted'));
    save(scores, cards());
    const pick = await run(driver);
    assert.equal(pick.delegateArgs.target.model, astra);
    assert.equal(pick.taskUsed, false);
    assert.match(pick.reason, /no other.*healthy/i);
    assert.doesNotMatch(pick.reason, /missing|usable strength/i);
  });

  test('drivers explain why a task did not affect a healthy pick', async t => {
    const { run, scores, save } = fixture(t);
    const file = cards();
    save(scores, file);
    for (const [flags, cause] of [[[...driver, '--security'], /security/],
      [[...driver, '--lab', 'openai'], /lab/], [[...role('driver'), ...task('other')], /no score/i]]) {
      const result = await run(flags);
      assert.equal(result.taskUsed, false);
      assert.match(result.reason, cause);
      if (flags.includes('--security')) assert.match(result.reason, /scores.*(skipped|unused|not applied).*--security/i);
    }
    for (const [base, best, next, cause] of [[43, 89, 89, /equal/i], [83, 89, 60, /lead/],
      [0, 89, 60, /usable/], [43, 0, 0, /usable/]]) {
      for (const card of Object.values(file.models)) {
        const id = card.dispatch_model_id;
        card.domain_strengths_0_100.coding_bugfix = id === opus ? best : id === neon ? next : base;
      }
      save(scores, file);
      const result = await run(driver);
      assert.equal(result.taskUsed, false);
      assert.match(result.reason, cause);
    }
  });

  test('security never takes credit for an ordinary role or an unscored task', async t => {
    const { run, save, events } = fixture(t);
    for (const name of ['author', 'sweeper', 'driver']) {
      const flags = [...role(name), ...task('other')];
      const secure = await run([...flags, '--security']);
      assert.deepEqual(secure.delegateArgs, (await run(flags)).delegateArgs);
      assert.equal(secure.rule, 'role');
    }
    save(events, usage('behind', 'behind', 'behind'));
    assert.equal((await run([...driver, '--security'])).rule, 'role');
  });

  test('security gets credit only when the final settings or ability to launch change', async t => {
    const { run, save, scores } = fixture(t);
    for (const [label, args, rule] of [
      ['missing scores', driver, 'role'],
      ['Opus effort', [...driver, '--lab', 'claude'], 'security'],
      ['named Opus', [...driver, ...user(opus)], 'user'],
      ['review round', [...reviewer, '--round', '3'], 'security'],
    ]) {
      await t.test(label, async () => {
        const plain = await run(args, label === 'review round' ? 2 : 0);
        const secure = await run([...args, '--security']);
        assert.equal(secure.rule, rule);
        assert.equal(isDeepStrictEqual(plain.delegateArgs, secure.delegateArgs), rule === 'role');
        if (rule === 'user') assert.match(secure.reason, /security.*effort/i);
      });
    }
    save(scores, cards());
    assert.equal((await run([...driver, '--security'])).rule, 'security');
  });

  test('security explains a hold only when the same choice would otherwise launch', async t => {
    const { run, live, save } = fixture(t);
    const caps = capabilities();
    for (const model of caps.providers[1].models) model.options[0].values = ['medium'];
    save(live, caps);
    for (const model of [opus, sonnet]) {
      const args = [...driver, ...user(model), '--capabilities', live];
      assert.equal((await run(args)).delegateArgs.target.options.effort, 'medium');
      const held = await run([...args, '--security'], 2);
      assert.equal(held.rule, undefined);
      assert.match(held.reason, /effort=high/);
      assert.match(held.reason, /[^.!?][.!?]\s+--security/);
    }
  });

  test('security gets no credit when the named reviewer is blocked either way', async t => {
    const { run, live, save, events } = fixture(t);
    const args = [...reviewer, ...user(sol), '--capabilities', live];
    await run(args);
    const held = await run([...args, '--security'], 2);
    assert.match(held.reason, /outside reviewer/i);
    assert.match(held.reason, /[^.!?][.!?]\s+--security/);
    assert.equal(held.reason.match(/security/gi)?.length, 1);
    save(events, usage('exhausted'));
    await run(args, 2);
    assert.doesNotMatch((await run([...args, '--security'], 2)).reason, /security/i);
  });

  test('a driver near the pace boundary keeps its behind pool despite a better healthy score', async t => {
    const { run, events, scores, save } = fixture(t);
    const readings = usage('ok', 'ok', 'exhausted');
    // Within the preference band, the ordinary driver can be behind even with a healthy alternative.
    readings[0].accounts[0].usageLimits.windows[0].usedPercent = 61;
    readings[0].accounts[1].usageLimits.windows[0].usedPercent = 60;
    save(events, readings);
    save(scores, cards());
    const pick = await run(driver);
    assert.equal(pick.pools.openai.state, 'behind');
    assert.equal(pick.pools.claude.state, 'ok');
    assert.equal(pick.delegateArgs.target.model, astra);
    assert.equal(pick.taskUsed, false);
    assert.match(pick.reason, /behind/);
  });

  test('score comparison preserves even hypothetical stale or unknown driver picks', async () => {
    const { driverChoice } = await import('../runtime/allocation/task-strength.mjs');
    const fresh = { state: 'ok', quotaPressure: 1, pressureEstimated: false };
    const scores = new Map([[astra, 28], [opus, 95]]);
    const ask = async () => ({ action: 'pick', target: { model: opus } });
    // Dispatch normally prefers measured data over an unknown pool. Exercise that boundary directly.
    for (const change of [{ stale: true }, { state: 'unknown', quotaPressure: null },
      { state: 'behind' }, { pressureEstimated: true }, { partial: true }, { degraded: true }]) {
      const pools = { openai: { ...fresh, ...change }, claude: fresh };
      const ordinary = { lab: 'openai', target: { model: astra }, pools };
      const result = await driverChoice(ordinary, { rule: 'role', task: 'coding_bugfix', ask, readCards: () => ({ scores }) });
      assert.equal(result.answer, ordinary);
      const condition = change.stale ? 'stale' : change.pressureEstimated ? 'estimated' : change.state ?? Object.keys(change)[0];
      assert.match(result.reason, new RegExp(condition));
    }
  });

  test('every role honors an eligible user choice with the required effort', async t => {
    const { run, live, save, scores } = fixture(t);
    for (const [name, extra, model, effort] of [
      ['driver', [], neon, 'high'], ['author', [], sol, 'high'], ['reviewer', writer, fable, 'high'],
      ['verifier', ['--mode', 'video'], astra, 'high'], ['sweeper', [], astra, 'medium'],
    ]) {
      const query = [...role(name), ...extra, ...task('coding_bugfix'), ...user(model), '--capabilities', live];
      for (const available of [true, false]) {
        if (available) save(scores, cards());
        else rmSync(scores);
        const result = await run(query);
        assert.equal(result.rule, 'user');
        assert.equal(result.taskUsed, false);
        assert.match(result.reason, /user.*task type had no influence/i);
        assert.equal(result.delegateArgs.target.model, model);
        assert.deepEqual(Object.values(result.delegateArgs.target.options), [effort]);
      }
    }
  });

  test('a named driver behind pace retains its measured dispatcher binding', async t => {
    const { run, args, live, events, save } = fixture(t);
    save(events, usage('ok', 'behind'));
    const query = [...driver, '--capabilities', live];
    const usual = await run(query);
    assert.notEqual(usual.delegateArgs.target.model, opus);
    assert.equal(usual.pools.claude.state, 'behind');
    const picked = await run([...query, ...user(opus)]);
    const expected = await dispatch(parseArgs([...args, ...role('driver'), '--lab', 'claude', '--capabilities', live]));
    assert.deepEqual(picked.delegateArgs, expected.result.delegateArgs);
    assert.equal(picked.usualModel, usual.delegateArgs.target.model);
    assert.equal(picked.taskUsed, false);
    assert.equal(picked.pools.claude.state, 'behind');
    assert.equal(picked.unknownPools.includes('claude'), false);
    assert.equal(picked.rule, 'user');
  });

  test('unusual choices take effort from the role even when its usual model is absent', async t => {
    const { run, live, save } = fixture(t);
    const ordinary = [...role('author'), ...task('other')];
    assert.equal((await run([...ordinary, ...user(sol)])).capabilitiesChecked, false);
    for (const [query, model, key, usual] of [
      [ordinary, astra, 'reasoningEffort', sol], [ordinary, sonnet, 'effort', sol],
      [reviewer, fable, 'effort', astra], [reviewer, sol, 'reasoningEffort', astra],
    ]) {
      const picked = await run([...query, ...user(model), '--capabilities', live]);
      assert.equal(picked.usualModel, usual);
      assert.equal(picked.rule, 'user');
      assert.equal(picked.delegateArgs.target.model, model);
      assert.deepEqual(picked.delegateArgs.target.options, { [key]: 'high' });
      assert.equal(picked.capabilitiesChecked, true);
      if (model === sol) assert.match(picked.warning, /outside/);
      else assert.equal(picked.warning, undefined);
    }
    const caps = capabilities();
    const added = 'future-variant';
    caps.providers[0].models.push({ id: added, options: [{ id: 'reasoningEffort', values: ['high'] }] });
    save(live, caps);
    assert.match((await run([...ordinary, ...user(added), '--capabilities', live], 2)).reason, /lab.*quota.*independen/i);
    await run([...role('reviewer'), ...task('other'), '--author-lab', 'openai', ...user(added), '--capabilities', live], 2);
    caps.providers[1].models = caps.providers[1].models.filter(m => m.id === sonnet);
    save(live, caps);
    assert.equal((await run([...ordinary, ...user(sonnet), '--capabilities', live])).delegateArgs.target.model, sonnet);
  });

  test('a live listing cannot revive a retired model or exclude a newer permitted choice', async t => {
    const { run, save, live } = fixture(t);
    const caps = capabilities();
    const retired = 'gpt-5.4-luna';
    const newer = 'gpt-9.1-sol';
    for (const id of [retired, newer]) caps.providers[0].models.push({ ...caps.providers[0].models[0], id });
    save(live, caps);
    const args = [...driver, '--capabilities', live];
    assert.equal((await run([...args, ...user(newer)])).delegateArgs.target.model, newer);
    assert.match((await run([...args, ...user(retired)], 2)).reason, /retired/i);
  });

  test('no provider establishes the lab of an unrecognised model', async t => {
    const { planLaunch } = await import('../runtime/allocation/launch.mjs');
    const { args: local, live, save } = fixture(t);
    for (const provider of capabilities().providers) {
      for (const model of ['claude-opus-next', 'gpt-next-astra', 'future-variant']) {
        provider.models.push({ id: model, options: provider.models[0].options });
        save(live, { providers: [provider] });
        for (const extra of [[], ['--security']]) {
          for (const flags of [role('driver'), [...role('author'), ...writer],
            [...role('reviewer'), '--author-lab', 'claude'], [...role('reviewer'), '--author-lab', 'openai'],
            role('sweeper'), [...role('verifier'), '--mode', 'video']]) {
            const { result, code } = await planLaunch([...local, ...flags, ...extra, ...task('other'),
              ...user(model), '--capabilities', live]);
            assert.equal(code, 2, JSON.stringify({ model, flags, extra, provider: provider.driverKind }));
            noSettings(result);
            assert.equal(result.requestedModel, model);
            assert.match(result.reason, /lab.*quota.*independen/i);
          }
        }
      }
    }
  });

  test('a foreign listing never changes the model lab or authorises use of a different pool', async t => {
    const { planLaunch } = await import('../runtime/allocation/launch.mjs');
    const { args: local, live, save } = fixture(t);
    const labs = ['openai', 'claude', 'google'];
    for (const [i, model] of [astra, opus, neon].entries()) {
      for (const [j, listingLab] of labs.entries()) {
        if (i === j) continue;
        const { providers } = capabilities();
        const own = providers[i];
        const foreign = providers[j];
        foreign.models.push({ id: model, options: foreign.models[0].options });
        for (const both of [true, false]) {
          if (!both) own.models = own.models.filter(m => m.id !== model);
          save(live, { providers });
          for (const extra of [[], ['--security']]) {
            for (const [name, writerLab, conflict] of [['driver'], ['author', labs[i]], ['author', listingLab, /writing lab/],
              ['reviewer', labs[i], /writer lab/], ['reviewer', listingLab]]) {
              const pin = writerLab ? ['--author-lab', writerLab] : [];
              const { result, code } = await planLaunch([...local, ...role(name), ...pin, ...extra,
                ...task('other'), ...user(model), '--capabilities', live]);
              assert.equal(result.requestedModel, model);
              if (conflict || !both) {
                assert.equal(code, 2);
                noSettings(result);
                assert.match(result.reason, conflict ?? /quota.*pairing/i);
                assert.doesNotMatch(result.reason, /does not exist/i);
              } else {
                assert.equal(code, 0, result.reason);
                const { target } = result.delegateArgs;
                assert.equal(target.providerInstanceId, own.providerInstanceId);
                assert.equal(target.model, model);
                assert.equal(capabilityMismatch({ providers }, target, own.driverKind), null);
              }
            }
          }
        }
      }
    }
  });

  test('a named Fable follows its own hard allowance and ignores automatic pacing', async t => {
    const { run, events, live, save } = fixture(t);
    for (const usedPercent of [20, 85, 94.99, 95, 98, null]) {
      const readings = usage();
      if (usedPercent !== null) readings[0].accounts[1].usageLimits.windows.push({
        kind: 'weekly', id: 'seven_day_fable', windowDurationMins: 10080, usedPercent, resetsAt: reset,
      });
      save(events, readings);
      const blocked = usedPercent !== null && usedPercent >= 95;
      const result = await run([...reviewer, ...user(fable), '--capabilities', live], blocked ? 2 : 0);
      assert.equal(result.pools.claude.state, 'ok');
      if (blocked) assert.match(result.reason, /Fable.*allowance/i);
      else {
        assert.deepEqual(result.delegateArgs.target, { providerInstanceId: 'claudeAgent', model: fable, options: { effort: 'high' } });
        if (usedPercent === null) assert.match(result.reason, /Fable.*unknown/i);
      }
    }
  });

  test('an essential named Fable reviewer respects both reserve windows and the allowance across pool membership', async t => {
    const { run, events, live, save } = fixture(t);
    const flags = [...reviewer, ...user(fable), '--capabilities', live];
    const windowUsage = (kind, tightest, usedPercent, id) => ({
      id, driver: 'claudeAgent', usageLimits: { checkedAt: now, windows: [
        { kind: 'weekly', windowDurationMins: 10080, usedPercent: kind === 'weekly' ? 100 - tightest : 30, resetsAt: reset },
        { kind: 'session', windowDurationMins: 300, usedPercent: kind === 'session' ? 100 - tightest : 30 },
        { kind: 'weekly', id: 'seven_day_fable', windowDurationMins: 10080, usedPercent, resetsAt: reset },
      ] },
    });
    for (const kind of ['weekly', 'session']) {
      for (const [main, added, blocked] of [
        [20, undefined, false], [94.99, undefined, false], [95, undefined, true],
        [20, 20, false], [94, 96, true], [95, 20, true],
      ]) {
        const readings = usage('exhausted', 'unknown', 'ok');
        readings[0].accounts.push(windowUsage(kind, added === undefined ? 7.59 : 14.18, main, 'primary'));
        if (added !== undefined) readings[0].accounts.push(windowUsage(kind, 1, added, 'extra'));
        save(events, readings);
        const result = await run(flags, blocked ? 2 : 0);
        assert.equal(result.pools.claude.state, 'reserve');
        if (blocked) assert.match(result.reason, /Fable.*allowance/i);
        else assert.deepEqual(result.delegateArgs.target, { providerInstanceId: 'claudeAgent', model: fable, options: { effort: 'high' } });
      }
    }
  });

  test('a bare lab name is never a model, with or without a live list', async t => {
    const { run, live } = fixture(t);
    for (const lab of ['openai', 'claude', 'google']) {
      for (const flags of [[], ['--capabilities', live]]) {
        const result = await run([...driver, ...user(lab), ...flags], 2);
        assert.match(result.reason, /lab.*not a model/i);
        assert.doesNotMatch(result.reason, /--capabilities/);
      }
    }
  });

  test('a refused choice names its own cause and cannot supply a substitute', async t => {
    const { run, dir, live, events, save } = fixture(t);
    async function refuse(query, model, reason) {
      const result = await run([...query, ...user(model)], 2);
      assert.equal(result.requestedModel, model);
      assert.match(result.reason, reason);
      if (result.reason.includes('fixed')) assert.doesNotMatch(result.reason, /no eligible/);
    }
    for (const state of ['reserve', 'emergency', 'exhausted']) {
      save(events, usage(state));
      await refuse(driver, astra, new RegExp(state));
    }
    save(events, usage());
    for (const state of ['exhausted', 'unknown', 'stale']) {
      save(events, usage('ok', state));
      await refuse([...driver, '--capabilities', live], sonnet, new RegExp(state));
    }
    save(events, usage());
    const cache = save(join(dir, 'cache'), { version: 1, accounts: {}, holds: { openai: reset } });
    await refuse([...driver, '--cache-file', cache], astra, /manual/);
    await refuse(reviewer, neon, /writer/);
    await refuse([...reviewer, '--exclude', 'claude'], opus, /excluded/);
    await refuse([...role('author'), ...task('other'), ...writer], astra, /writing/);
    await refuse([...role('author'), ...task('other'), '--purpose', 'complex'], sol, /fixed.*complex.*purpose/);
    await refuse([...role('sweeper'), ...task('other'), '--purpose', 'maintenance', '--tokens', '2880'], opus, /fixed.*maintenance.*purpose/);
    await refuse([...role('verifier'), ...task('other'), '--mode', 'video'], opus, /fixed.*verifier.*role/);
    await refuse([...driver, '--lab', 'claude'], astra, /lab/);
    await refuse([...reviewer, '--round', '3'], astra, /cap/);
    await refuse([...reviewer, '--security', '--capabilities', live], sol, /security/);
    await refuse([...role('reviewer'), ...task('other')], astra, /author-lab/);
    await refuse(driver, 'unmapped-model', /quota.*independen/);
    await refuse(driver, sonnet, /--capabilities/);
    const query = [...driver, '--capabilities', live];
    await refuse(query, 'gpt-71-astra', /does not exist.*T3/i);
    const external = capabilities();
    external.providers[0].driverKind = 'other';
    external.providers[0].models = [{ id: 'unmapped-model' }];
    save(live, external);
    await refuse(query, 'unmapped-model', /quota.*independen/);
    const caps = capabilities();
    caps.providers[0].models = [];
    save(live, caps);
    await refuse(query, astra, /does not exist.*T3/i);
    caps.providers[1].canRunChildTask = false;
    save(live, caps);
    await refuse(query, sonnet, /canRunChildTask/);
    caps.providers[1].canRunChildTask = true;
    caps.providers[1].models.find(m => m.id === sonnet).options[0].values = ['high'];
    save(live, caps);
    await refuse(query, sonnet, /effort=medium/);
    save(live, capabilities());
    await refuse([...query, '--catalog-dir', dir], sonnet, /catalog/);
    const custom = capabilities();
    custom.providers[1].providerInstanceId = 'custom';
    save(live, custom);
    const settings = save(join(dir, 'settings'), { providerInstances: { custom: { driver: 'claudeAgent', enabled: true } } });
    const result = await run([...query, '--settings', settings, ...user(sonnet), '--launch', 'thread']);
    assert.deepEqual(result.modelSelection, { instanceId: 'custom', model: sonnet, options: { effort: 'medium' } });
    await refuse([...reviewer, '--exclude', 'openai', '--exclude', 'claude'], astra, /excluded/);
  });

  test('named and automatic launch enforce essential review quota against real alternatives', async t => {
    const { run, live, save, events } = fixture(t);
    save(events, usage('behind', 'reserve', 'ok'));
    const flags = [...reviewer, '--capabilities', live];
    assert.equal((await run(flags)).delegateArgs.target.model, astra);
    for (const model of [opus, fable]) {
      assert.match((await run([...flags, ...user(model)], 2)).reason, /reserve/);
    }

    const caps = capabilities();
    caps.providers[0].canRunChildTask = false;
    save(live, caps);
    assert.equal((await run(flags)).delegateArgs.target.model, opus);
    for (const model of [opus, fable]) {
      assert.equal((await run([...flags, ...user(model)])).delegateArgs.target.model, model);
    }

    const second = [...flags, '--exclude', 'openai'];
    assert.match((await run([...second, ...user(opus)], 2)).reason, /reserve/);
    const peer = [...second, '--purpose', 'peer'];
    assert.equal((await run(peer)).delegateArgs.target.model, opus);
    assert.equal((await run([...peer, ...user(fable)])).delegateArgs.target.model, fable);
  });

  test('release launch uses the reserve only for a valid mandatory reviewer', async t => {
    const { run, live, save, events } = fixture(t);
    save(events, usage('ok', 'reserve', 'ok'));
    const flags = [...reviewer, '--capabilities', live, '--security'];
    const release = ['--purpose', 'release'];
    const second = [...flags, '--exclude', 'openai'];
    assert.match((await run([...second, ...user(opus)], 2)).reason, /reserve/);
    for (const named of [[], user(opus)]) {
      const result = await run([...second, ...release, ...named]);
      assert.equal(result.purpose, 'release');
      assert.equal(result.delegateArgs.target.model, opus);
      assert.deepEqual(result.delegateArgs.target.options, { effort: 'high' });
    }
    assert.equal((await run([...flags, ...release])).delegateArgs.target.model, astra);
    assert.match((await run([...flags, ...release, ...user(opus)], 2)).reason, /reserve/);
    assert.match((await run([...second, ...release, ...user(astra)], 2)).reason, /excluded/);
    assert.match((await run([...second, ...release, ...user(neon)], 2)).reason, /writer/);
    assert.match((await run([...role('reviewer'), ...task('other'), ...release], 2)).reason, /missing --author-lab/);
    assert.match((await run([...driver, ...release], 2)).reason, /purpose/);
    assert.match((await run([...second, ...release, '--round', '4'], 2)).reason, /cap/);
    for (const state of ['unknown', 'stale', 'emergency']) {
      save(events, usage('ok', state, 'ok'));
      assert.match((await run([...second, ...release, ...user(opus)], 2)).reason, new RegExp(state));
    }
  });

  test('a purpose is separate from the required task type, even when valid for the role', async t => {
    const { run } = fixture(t);
    for (const [name, purpose] of [['author', 'complex'], ['reviewer', 'peer'], ['sweeper', 'maintenance'],
      ['driver', 'performance'], ['driver', 'investigation']]) {
      const held = await run([...role(name), ...task(purpose), ...user(astra)], 2);
      assert.equal(held.task, purpose);
      assert.equal(held.taskUsed, false);
      assert.deepEqual(held.acceptedTasks.sort(), [...strengths, 'other'].sort());
      assert.ok(held.acceptedPurposes.includes(purpose));
      assert.match(held.reason, /--purpose/);
      assert.match(await run([...role(name), '--purpose', purpose], 1), /--task/);
    }
    const both = await run([...driver, '--purpose', 'performance']);
    assert.equal(both.task, 'coding_bugfix');
    assert.equal(both.purpose, 'performance');
    assert.equal(both.purposeChanged, true);
    assert.equal(both.taskUsed, false);
  });

  test('a purpose needs a task and can change only the effort for a named model', async t => {
    const { run, live } = fixture(t);
    const purpose = [...role('author'), '--purpose', 'complex'];
    assert.match(await run(purpose, 1), /--task/);
    const flags = [...task('other'), ...user(astra), '--capabilities', live, '--launch', 'thread'];
    const normal = await run([...role('author'), ...flags]);
    const fixed = await run([...purpose, ...flags]);
    assert.deepEqual(normal.modelSelection.options, { reasoningEffort: 'high' });
    assert.deepEqual(fixed.modelSelection, { ...normal.modelSelection, options: { reasoningEffort: 'medium' } });
    assert.equal(fixed.taskUsed, false);
    assert.equal(fixed.purposeChanged, true);
    assert.match(fixed.purposeReason, /effort/i);
  });

  test('each role explains misplaced, unknown and unsupported purposes', async t => {
    const { run } = fixture(t);
    for (const [name, invalid, accepted] of [
      ['driver', 'complex', ['investigation', 'performance']], ['author', 'peer', ['complex', 'investigation', 'performance']],
      ['reviewer', 'performance', ['peer', 'release']], ['sweeper', 'peer', ['maintenance']], ['verifier', 'peer', []],
    ]) {
      const wrongTask = await run([...role(name), ...task(invalid)], 2);
      assert.match(wrongTask.reason, /--purpose/);
      assert.deepEqual(wrongTask.acceptedTasks.sort(), [...strengths, 'other'].sort());
      for (const purpose of [invalid, 'unknown']) {
        const held = await run([...role(name), ...task('coding_bugfix'), '--purpose', purpose, ...user(astra)], 2);
        assert.equal(held.role, 'axstack-' + name);
        assert.equal(held.task, 'coding_bugfix');
        assert.equal(held.purpose, purpose);
        assert.deepEqual(held.acceptedPurposes.sort(), accepted);
        assert.deepEqual(held.acceptedTasks.sort(), [...strengths, 'other'].sort());
        if (!accepted.length) assert.match(held.reason, /no purposes/i);
      }
    }
  });

  test('missing proof of a model, missing effort and an unsupported provider are distinct', async t => {
    const { run, live, save } = fixture(t);
    const missing = await run([...driver, ...user(sonnet)], 2);
    assert.match(missing.reason, /--capabilities/);
    assert.match(missing.reason, /verify|confirm|check/);
    assert.match(missing.reason, /effort/);
    const caps = capabilities();
    caps.providers[1].models.find(m => m.id === sonnet).options[0].values = ['high'];
    caps.providers.push({ ...caps.providers[0], driverKind: 'other', providerInstanceId: 'other',
      models: [{ id: 'foreign-model' }, { id: 'claude-haiku-8' }] });
    save(live, caps);
    async function reason(model) {
      const result = await run([...driver, ...user(model), '--capabilities', live], 2);
      assert.equal(result.requestedModel, model);
      return result.reason;
    }
    assert.match(await reason('foreign-model'), /provider.*other.*quota.*independen/i);
    assert.match(await reason('claude-haiku-8'), /provider.*other.*quota.*independen/i);
    delete caps.providers.at(-1).driverKind;
    save(live, caps);
    assert.match(await reason('foreign-model'), /provider.*other.*quota.*independen/i);
    const effort = await reason(sonnet);
    assert.match(effort, /effort=medium/);
    assert.doesNotMatch(effort, /does not exist/);
    for (const model of ['gpt-71-astra', 'absent-id']) assert.match(await reason(model), /does not exist.*T3/i);
  });

  test('no healthy eligible pool preserves the dispatcher choice or its hold reason', async t => {
    const { args, run, events, save, scores } = fixture(t);
    save(scores, cards());
    for (const [name, flags, readings] of [
      ['driver', [], usage('behind', 'behind', 'behind')],
      ['reviewer', writer, usage('behind', 'behind', 'ok')],
      ['author', writer, usage('ok', 'ok', 'behind')],
      ['driver', [], usage('unknown', 'unknown', 'unknown')],
      ['driver', [], usage('exhausted', 'reserve', 'emergency')],
    ]) {
      save(events, readings);
      const query = [...role(name), ...flags];
      const expected = await dispatch(parseArgs([...args, ...query]), { onlyLab: name === 'author' ? 'google' : undefined });
      const result = await run([...query, ...task('coding_bugfix')], expected.code);
      assert.equal(result.taskUsed, false);
      if (expected.code === 2) {
        assert.equal(result.reason, expected.result.reason);
        continue;
      }
      assert.deepEqual(result.delegateArgs, expected.result.delegateArgs);
      assert.match(result.reason, name === 'driver' ? /no healthy/i : unused);
      assert.doesNotMatch(result.reason, /judgment/i);
    }
  });

  test('invalid inputs and ignored dispatcher options never appear to succeed', async t => {
    const { run, live, save } = fixture(t);
    for (const bad of [role('driver'), [...role('author'), '--task'], [...role('author'), '--purpose'],
      [...role('author'), '--purpose', '--security'], [...driver, '--purpose', 'peer', '--purpose', 'performance'], [...driver, '--lab', 'claude', '--lab', 'openai'],
      [...driver, ...writer], [...driver, '--round', '2'], [...driver, '--mode', 'browser'],
      [...driver, '--tokens', '13'], [...driver, '--exclude', 'openai'], [...reviewer, '--lab', 'openai'],
      [...role('sweeper'), ...task('other'), '--lab', 'google'], [...role('sweeper'), ...task('other'), '--purpose', 'maintenance'],
      [...driver, '--launch', 'session'], [...driver, '--task', 'other'], [...driver, '--now', now]]) await run(bad, 1);
    for (const flags of [role('owner'), role('scout'), ['--race', 'budget'], ['--classify', live], ['--council']]) {
      assert.match(await run(flags, 1), /dispatch/);
    }
    save(live, { providers: [null] });
    await run([...reviewer, '--round', '5', '--capabilities', live], 1);
    const after = await run([...reviewer, '--round', '5', '--after-council'], 2);
    assert.equal(after.delegateArgs, undefined);
    assert.match(after.reason, /Council/);
    const maintenance = await run([...role('sweeper'), ...task('other'), '--purpose', 'maintenance', '--tokens', '90000'], 2);
    assert.match(maintenance.purposeReason, /without.*tokens/i);
  });

  test('unreadable quota holds named launch and dispatch in every role', async t => {
    const { run, args, live, save, events } = fixture(t);
    save(events, []);
    for (const [name, extra, model, lab] of [
      ['driver', [], opus, 'claude'], ['author', [], sol, 'openai'], ['reviewer', writer, astra, 'openai'],
      ['verifier', ['--mode', 'video'], astra, 'openai'], ['sweeper', [], neon, 'google'],
    ]) {
      const flags = [...role(name), ...extra, '--capabilities', live];
      const ordinary = await dispatch(parseArgs([...args, ...flags]), { onlyLab: lab });
      assert.equal(ordinary.code, 2);
      assert.equal(ordinary.result.delegateArgs, undefined);
      const result = await run([...flags, ...task('coding_bugfix'), ...user(model)], 2);
      assert.match(result.reason, /pool unknown/);
      assert.ok(result.unknownPools.includes(lab));
    }
  });

  test('role options are validated before task and purpose holds', async t => {
    const { run } = fixture(t);
    for (const flags of [task('unknown'), [...task('other'), '--purpose', 'complex']]) {
      assert.match(await run([...role('sweeper'), ...flags, '--lab', 'google'], 1), /--lab/);
    }
  });

  test('token syntax precedes a hold but applicability follows purpose validation', async t => {
    const { run } = fixture(t);
    for (const flags of [[...role('sweeper'), ...task('maintenance')], [...driver, '--purpose', 'maintenance']]) {
      const hold = await run([...flags, '--tokens', '16'], 2);
      assert.ok(hold.acceptedTasks.includes('other') && Array.isArray(hold.acceptedPurposes));
      await run([...flags, '--tokens', 'bad'], 1);
    }
  });

  test('a blocked fixed model keeps its own refusal reason', async t => {
    const { run, events, dir, save } = fixture(t);
    for (const [name, flags, model, lab] of [
      ['author', ['--purpose', 'complex'], astra, 'openai'], ['verifier', ['--mode', 'device'], opus, 'claude'],
      ['sweeper', ['--purpose', 'maintenance', '--tokens', '5000'], MODEL_IDS.haiku, 'claude'],
    ]) {
      const query = [...role(name), ...task('other'), ...flags, ...user(model)];
      for (const state of ['exhausted', 'reserve', 'manual']) {
        save(events, state === 'manual' ? usage() : usage(state, state, state));
        const extra = state === 'manual' ? ['--cache-file', save(join(dir, 'cache'),
          { version: 1, accounts: {}, holds: { [lab]: reset } })] : [];
        const held = await run([...query, ...extra], 2);
        assert.match(held.reason, new RegExp(state));
        assert.doesNotMatch(held.reason, /fixed|conflict/i);
      }
    }
    const large = [...role('sweeper'), ...task('other'), '--purpose', 'maintenance', '--tokens', '90000'];
    assert.equal((await run([...large, ...user(MODEL_IDS.haiku)], 2)).reason, (await run(large, 2)).reason);
  });

  test('an invalid named file takes precedence over a task or purpose hold', async t => {
    const { run, scores } = fixture(t);
    assert.match(await run([...role('driver'), ...task('unknown'), '--cards', scores], 1), /missing/);
    assert.match(await run([...driver, '--purpose', 'complex', '--cards', scores], 1), /missing/);
  });

  for (const option of ['--usage-file', '--settings']) {
    test(`damaged ${option} takes precedence over task, purpose and early reviewer holds`, async t => {
      const { run, dir, events } = fixture(t);
      const path = option === '--usage-file' ? events : join(dir, 'settings');
      const extra = option === '--usage-file' ? [] : [option, path];
      writeFileSync(path, '{');
      for (const args of [[...role('driver'), ...task('unknown')], [...driver, '--purpose', 'unknown'],
        [...role('reviewer'), ...task('other')], [...reviewer, '--round', '3'],
        [...reviewer, '--round', '5', '--after-council']]) {
        assert.match(await run([...args, ...extra], 1), /invalid JSON/i);
      }
    });
  }

  test('unusable default cards fall back, malformed explicit files stop as input errors', async t => {
    const { run, dir, scores, save } = fixture(t);
    const explicit = [...driver, '--cards', scores];
    async function fallback(cause = /cards/) {
      const result = await run(driver);
      assert.equal(result.rule, 'role');
      assert.equal(result.delegateArgs.target.model, astra);
      assert.equal(result.taskUsed, false);
      assert.match(result.reason, cause);
      assert.match(await run(explicit, 1), cause);
    }
    await fallback();
    mkdirSync(scores);
    await fallback();
    rmSync(scores, { recursive: true });
    symlinkSync(save(join(dir, 'source'), cards()), scores);
    await fallback(/link/i);
    rmSync(scores);
    save(scores, cards());
    chmodSync(scores, 0);
    await fallback();
    chmodSync(scores, 0o600);
    for (const data of ['{', Buffer.from([255]), 'null', '[]', '{}', '"text"']) {
      writeFileSync(scores, data);
      await fallback();
    }
    for (const snapshot_date of [undefined, '', '  ', '2026-02-29', '2026-03-02', '2024-01-01']) {
      save(scores, { ...cards(), snapshot_date });
      await fallback();
    }
    const file = cards();
    file.models.same = file.models[astra];
    save(scores, file);
    await fallback();
    for (const value of [undefined, null, '91', -2, 101, true]) {
      const data = cards();
      data.models[astra].domain_strengths_0_100.coding_bugfix = value;
      save(scores, data);
      await fallback();
    }
    const empty = cards();
    empty.models[astra].domain_strengths_0_100.coding_bugfix = 0;
    save(scores, empty);
    assert.equal((await run(explicit)).rule, 'role');
    const absent = cards();
    delete absent.models[astra];
    save(scores, absent);
    assert.equal((await run(explicit)).rule, 'role');
    const tied = cards();
    tied.models[neon].domain_strengths_0_100.coding_bugfix = 89;
    save(scores, tied);
    assert.equal((await run(explicit)).rule, 'role');
  });

  test('a quota change after the first read cannot change a later candidate', async t => {
    const { run, scores, save, events } = fixture(t);
    save(scores, cards());
    for (const later of [[], usage('exhausted', 'exhausted', 'exhausted')]) {
      save(events, usage());
      const preload = `
        import fs from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        const original = fs.readFileSync;
        fs.readFileSync = (path, ...args) => {
          const result = original(path, ...args);
          if (path === ${JSON.stringify(events)}) fs.writeFileSync(path, JSON.stringify(${JSON.stringify(later)}));
          return result;
        };
        syncBuiltinESMExports();`;
      const result = await run(driver, 0, ['--import', 'data:text/javascript,' + encodeURIComponent(preload)]);
      assert.equal(result.delegateArgs.target.model, opus);
      if (later.length) assert.equal((await run(driver, 2)).pools.claude.state, 'exhausted');
      else assert.equal((await run(driver, 2)).unknownPools.length, 3);
    }
  });
});

// Keep the temporary config root isolated from the concurrent commands above.
function isolatedFixture(t) {
  const files = fixture(t);
  const { dir } = files;
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
  });
  return files;
}

test('task and purpose influence match the actual change in final launch settings', async t => {
  const { planLaunch } = await import('../runtime/allocation/launch.mjs');
  const { args, events, scores, save, live } = isolatedFixture(t);
  async function check(base, name, state, purposes, named) {
    const plain = new Map();
    for (const purpose of [undefined, ...purposes]) {
      const flags = purpose ? ['--purpose', purpose] : [];
      if (purpose === 'maintenance') flags.push('--tokens', '2880');
      let other;
      for (const type of ['other', ...strengths]) {
        const { code, result } = await planLaunch([...base, ...task(type), ...flags]);
        const target = result.delegateArgs?.target;
        if (!purpose) plain.set(type, target);
        if (type === 'other') other = target;
        const blocked = ['unknown', 'exhausted', 'emergency'].includes(state) || (named && purpose === 'maintenance');
        assert.equal(code, blocked ? 2 : 0, result.reason);
        assert.equal(result.pools.google.state, state);
        if (!named) {
          const { argv, onlyLab } = result.replay;
          const replay = await dispatch(parseArgs(argv), { onlyLab });
          assert.equal(code, replay.code);
          assert.equal(replay.result.purpose, purpose);
          if (code === 2) assert.equal(result.reason, replay.result.reason);
          else assert.deepEqual(result.delegateArgs, replay.result.delegateArgs);
        }
        if (code === 2) {
          noSettings(result);
          if (state === 'unknown') assert.deepEqual(result.unknownPools.sort(), ['claude', 'google', 'openai']);
          continue;
        }
        assert.equal(result.role, 'axstack-' + name);
        if (name === 'driver' && !named && state !== 'ok') assert.match(result.reason, new RegExp(state));
        if (!named && (name === 'driver' || name === 'reviewer')) {
          const secure = await planLaunch([...base, ...task(type), ...flags, '--security']);
          assert.equal(secure.result.rule === 'security', !isDeepStrictEqual(secure.result.delegateArgs.target, target));
          assert.match(secure.result.reason, name === 'driver' ? /scores.*not applied.*--security/i : /meets.*security.*review/i);
          if (name === 'reviewer' || state !== 'ok' || type === 'other') assert.deepEqual(secure.result.delegateArgs.target, target);
          if (name === 'driver' && state !== 'ok') assert.match(secure.result.reason, new RegExp(state));
        }
        const changed = !isDeepStrictEqual(target, other);
        assert.equal(result.taskUsed, changed);
        assert.equal(/task type (had no influence|is not used)/i.test(result.reason), !changed);
        if (purpose) {
          const effect = !isDeepStrictEqual(target, plain.get(type));
          assert.equal(result.purposeChanged, effect);
          assert.equal(result.purpose, purpose);
          assert.match(result.purposeReason, effect ? /changed/i : /no effect/i);
        }
        if (state !== 'ok' && !named) {
          assert.notEqual(result.rule, 'strength');
          assert.equal(result.taskUsed, false);
          assert.match(result.reason, name === 'driver' ? /no healthy/i : unused);
        }
      }
    }
  }
  for (const state of ['ok', 'behind', 'unknown', 'exhausted', 'emergency']) {
    save(events, usage(state, state, state));
    for (const available of [true, false]) {
      if (available) save(scores, cards());
      else rmSync(scores);
      for (const [name, extra, purposes, model] of [
        ['driver', [], ['performance', 'investigation'], neon],
        ['author', [], ['performance', 'investigation', 'complex'], astra],
        ['reviewer', writer, ['peer', 'release'], astra], ['sweeper', [], ['maintenance'], neon],
        ['verifier', ['--mode', 'device'], [], opus],
      ]) {
        const base = [...args, ...role(name), ...extra];
        if (available) base.push('--cards', scores);
        await check(base, name, state, purposes, false);
        await check([...base, ...user(model), '--capabilities', live], name, state, purposes, true);
      }
    }
  }
});

test('each role validates named files and only drivers use the usual scores', async t => {
  const { planLaunch } = await import('../runtime/allocation/launch.mjs');
  const { args: local, run, dir, scores, save } = isolatedFixture(t);
  const file = cards();
  for (const card of Object.values(file.models)) {
    for (const key of strengths) card.domain_strengths_0_100[key] = card.dispatch_model_id === opus ? 98 : 12;
  }
  for (const [name, extra] of [['driver', []], ['author', []], ['author', ['--purpose', 'complex']], ['reviewer', writer], ['sweeper', []],
    ['verifier', ['--mode', 'video']]]) {
    const flags = [...role(name), ...extra];
    const expected = (await dispatch(parseArgs([...local, ...flags]))).result;
    const { providerInstanceId, model, options } = expected.target;
    assert.notEqual(model, opus);
    const selection = { instanceId: providerInstanceId, model, options };
    const unknown = await run([...flags, ...task('unknown')], 2);
    assert.ok(strengths.every(type => unknown.acceptedTasks.includes(type)));
    await assert.rejects(planLaunch([...local, ...flags]), /--task/);
    const query = [...flags, ...task('coding_bugfix')];
    const explicit = [...query, '--cards', scores];
    let reason;
    for (const [fault, cause] of [['valid'], ['missing', /missing/], ['unreadable', /readable/],
      ['damaged', /JSON/], ['old', /stale/], ['unused', /strength/]]) {
      rmSync(scores, { force: true });
      if (fault === 'valid') save(scores, file);
      if (fault === 'unreadable') { save(scores, file); chmodSync(scores, 0); }
      if (fault === 'damaged') writeFileSync(scores, '{');
      if (fault === 'old') save(scores, { ...file, snapshot_date: '2021-03-01' });
      if (fault === 'unused') {
        const damaged = cards();
        damaged.models[sol].domain_strengths_0_100.long_context = 'bad';
        save(scores, damaged);
        for (const type of ['other', 'coding_bugfix']) {
          assert.match(await run([...flags, ...task(type), ...user(model), '--cards', scores], 1), cause);
        }
      }
      if (cause) assert.match(await run(explicit, 1), cause);
      if (name === 'driver' && !cause) continue;
      const usual = await run(query);
      assert.deepEqual(usual.delegateArgs, expected.delegateArgs);
      assert.equal(usual.taskUsed, false);
      if (name === 'driver') {
        assert.match(usual.reason, /scores unavailable/i);
        assert.ok(!usual.reason.includes(dir));
        for (const type of ['coding_bugfix', 'writing_comms']) {
          const thread = await run([...flags, ...task(type), '--launch', 'thread']);
          assert.deepEqual(thread.modelSelection, selection);
          assert.equal(thread.reason, usual.reason);
          assert.equal(thread.taskUsed, false);
        }
        const writing = await run([...flags, ...task('writing_comms')]);
        assert.deepEqual(writing.delegateArgs, expected.delegateArgs);
        assert.equal(writing.reason, usual.reason);
        assert.equal(writing.taskUsed, false);
        continue;
      }
      if (extra.includes('complex')) assert.equal(usual.purposeChanged, true);
      reason ??= usual.reason;
      assert.match(reason, unused);
      assert.doesNotMatch(reason, /scores/i);
      assert.equal(usual.reason, reason);
      if (!cause) {
        const valid = await run(explicit);
        assert.deepEqual(valid.delegateArgs, expected.delegateArgs);
        assert.equal(valid.reason, reason);
        assert.equal(valid.taskUsed, false);
      }
      for (const type of strengths) {
        const args = [...local, ...flags, ...task(type)];
        const { result } = await planLaunch(args);
        const thread = await planLaunch([...args, '--launch', 'thread']);
        assert.deepEqual(result.delegateArgs, expected.delegateArgs);
        assert.deepEqual(thread.result.modelSelection, selection);
        assert.equal(result.taskUsed, false);
        assert.equal(result.reason, reason);
        assert.equal(thread.result.reason, reason);
        if (cause) await assert.rejects(planLaunch([...args, '--cards', scores]), cause);
      }
    }
  }
});
