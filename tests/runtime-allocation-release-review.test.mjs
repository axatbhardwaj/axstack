import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { dispatch, parseArgs } from '../runtime/allocation/dispatch.mjs';
import { planLaunch } from '../runtime/allocation/launch.mjs';
import { modelSpec, pick } from '../runtime/allocation/quota-pick.mjs';
import { DRIVERS, FRESH_TTL } from '../runtime/allocation/quota-pace.mjs';
import { gather } from '../runtime/allocation/quota-sources.mjs';
import { approved, planReleaseRecovery, planReleaseReview, releasePacket,
  verifyReleaseReview } from '../runtime/allocation/release-review.mjs';

const directory = mkdtempSync(join(tmpdir(), 'axstack-release-evidence-'));
const path = process.env.PATH;
const response = join(directory, 'response.json');
const threadId = 'thread:delegated-task:command%3Amcp%3Arelease-fixture';
const runId = `run:thread:${encodeURIComponent(threadId)}:ordinal:1`;
writeFileSync(join(directory, 't3'), `#!/bin/sh
test "$#" = 6 && test "$1 $2 $3 $4 $5 $6" = 'thread show ${threadId} --messages 1000 --json' || exit 91
/bin/cat '${response}'
`, { mode: 0o700 });
process.env.PATH = `${directory}:${path}`;
after(() => {
  process.env.PATH = path;
  rmSync(directory, { recursive: true, force: true });
});

const now = Date.parse('2027-01-01T10:00:00Z');
const iso = ms => new Date(ms).toISOString();
const reset = iso(now + 3_600_000);
const location = { parentThreadId: 'mcp:release-parent', projectId: 'axstack', environmentId: 'axat-vps',
  worktreePath: '/private/release' };
const material = (ref, digit) => ({ ref, sha256: digit.repeat(64) });
const approval = JSON.stringify({ decision: 'approve', findings: [], summary: 'Artifact and rollback proof verified.' });
const held = (result, message) => {
  assert.equal(result.action, 'held', message);
  assert.equal(result.authority, false, message);
};

function account(lab, remaining, session, failed = false) {
  return {
    driver: DRIVERS[lab], id: lab, attempt: { ok: !failed },
    usageLimits: { checkedAt: iso(now), windows: [
      { id: 'weekly', kind: 'weekly', usedPercent: 100 - remaining, resetsAt: reset, windowDurationMins: 10080 },
      { id: 'session', kind: 'session', usedPercent: 100 - session, resetsAt: reset, windowDurationMins: 300 },
    ] },
  };
}

async function selection({ google = [4.99, 95], claude = [46.5, 95], disputed = false,
  at = now, checkedAt = at, sessionReset = reset, scoped, scopedUsed = 100, cachePath } = {}) {
  const accounts = [account('claude', ...claude), account('openai', 85, 95)];
  accounts[0].usageLimits.checkedAt = iso(checkedAt);
  accounts[0].usageLimits.windows[1].resetsAt = sessionReset;
  if (scoped) accounts[0].usageLimits.windows.push({ id: scoped, kind: 'weekly', usedPercent: scopedUsed,
    resetsAt: iso(now + 12_000), windowDurationMins: 10080 });
  if (disputed) accounts.push(account('claude', ...claude, true));
  const g = await gather({ now: at, cachePath, usage: [
    { accounts },
    { kind: 'antigravity', checkedAt: iso(now), buckets: ['weekly', '5h'].map((window, index) => ({
      id: 'neon', window, remaining_fraction: google[index] / 100, reset_time: reset,
    })) },
  ] });
  const models = ['opus', 'astra', 'neon'].map(modelSpec);
  return {
    g, now,
    settings: { providerInstances: Object.fromEntries(models.map(({ provider }) =>
      [provider, { driver: provider, enabled: true }])) },
    catalogs: models.map(({ provider, model, option }) => ({
      instanceId: provider, driver: provider, enabled: true, installed: true, status: 'ready',
      models: [{ slug: model, capabilities: { optionDescriptors: [{ id: option, options: [{ id: 'high' }] }] } }],
    })),
  };
}

function candidate() {
  return { ...location, purpose: 'release', reviewId: 'axstack-1287-candidate-2', notBefore: now, notAfter: now + 240_000,
    source: { repo: 'axatbhardwaj/axstack', commit: 'a'.repeat(40) }, artifact: material('axstack.tgz', 'b'),
    target: 'personal-stable', proof: material('test receipts', 'c'), rollback: material('rollback packet', 'd'),
    writerHistory: [
      { runId: 'first-attempt', model: 'gpt-6.2-sol', action: 'write' },
      { runId: 'repair-attempt', model: 'gpt-6.3-astra', action: 'repair' },
    ] };
}

function observations(plan, expected) {
  const seat = { threadId, runId, role: 'review', lab: 'claude', model: 'claude-opus-5-6',
    providerInstanceId: 'claudeAgent', request: plan.request, output: approval,
    startedAt: now + 200, completedAt: now + 120_000 };
  const activity = {
    ...location, purpose: 'release', reviewId: expected.reviewId, from: now, through: now + 130_000,
    writerHistory: structuredClone(expected.writerHistory),
    attempts: [{ ...location, kind: 'release-review', purpose: 'release', reviewId: expected.reviewId, role: 'review',
      taskId: 'release-review-task', lab: 'claude', isolation: 'shared', status: 'completed', threadId, runId,
      requestedAt: now + 100, startedAt: seat.startedAt, completedAt: seat.completedAt, output: approval,
      target: structuredClone(plan.target), options: [{ id: 'effort', value: 'high' }],
      executedModel: 'claude-opus-5-6-high', taskExecutedModel: 'claude-opus-5-6', unresolvedObjections: [] }],
  };
  const payload = {
    error: null,
    thread: { ...location, threadId, providerInstanceId: seat.providerInstanceId, model: seat.model,
      createdBy: 'agent', creationSource: 'mcp', relationshipToParent: 'subagent', status: 'completed',
      activeRunId: null, pendingRequestCount: 0, latestRunId: runId, runCount: 1, itemCount: 5,
      createdAt: iso(now + 50), updatedAt: iso(now + 120_001), settled: false, settledAt: null },
    messages: [
      { role: 'user', runId, createdBy: 'agent', creationSource: 'mcp', senderThreadId: location.parentThreadId,
        text: `Act as the review sub-agent for this task.\n\n${seat.request}` },
      { role: 'assistant', runId, createdBy: 'agent', creationSource: 'provider', senderThreadId: null, text: seat.output },
    ],
  };
  return { seat, activity, payload };
}

test('one direct fresh high review verifies only the independent exact release candidate', async () => {
  const input = await selection();
  const expected = candidate();
  const plan = planReleaseReview(expected, input);
  assert.equal(plan.action, 'pick');
  assert.equal(plan.authority, false);
  assert.equal(plan.lab, 'claude');
  const { seat, activity, payload } = observations(plan, expected);
  writeFileSync(response, JSON.stringify(payload));
  const verify = release => verifyReleaseReview(seat, release, activity, input, activity.through);
  assert.deepEqual(verify(expected), { action: 'verified', authority: false, reviewId: expected.reviewId, lab: 'claude', runId });
  for (const change of [
    { purpose: 'installation' }, { reviewId: 'another-attempt' }, { artifact: material('axstack.tgz', 'e') },
    { source: { ...expected.source, commit: 'f'.repeat(40) } }, { target: 'other-target' },
    { proof: material('other proof', 'c') }, { rollback: null },
    { writerHistory: [...expected.writerHistory, { runId: 'discarded-integration', model: 'claude-sonnet-5-6', action: 'integration-edit' }] },
    { writerHistory: [expected.writerHistory[0]] },
  ]) held(verify({ ...expected, ...change }), Object.keys(change)[0]);
  held(verifyReleaseReview(seat, expected, null, input, activity.through));
  held(verifyReleaseReview(null, expected, activity, input, activity.through));
});

test('release dispatch and launch bind the owner preflight and verify with the original snapshot', async () => {
  const input = await selection({ google: [95, 4.99] });
  const argv = ['--role', 'axstack-reviewer', '--purpose', 'release', '--author-lab', 'gpt-6.2-sol',
    '--usage-file', 'fixture', '--security', '--round', '3'];
  const flags = parseArgs(argv);
  let preflights = 0;
  let reads = 0;
  const options = {
    read: () => { reads++; return { ...input, loaded: { settings: input.settings } }; },
    releaseReview: ({ flags, selection }) => {
      preflights++;
      assert.equal(flags['--purpose'], 'release');
      assert.equal(flags['--round'], '3');
      assert.equal(selection.g, input.g);
      assert.equal(selection.catalogs, input.catalogs);
      assert.equal(selection.settings, input.settings);
      return candidate();
    },
  };
  const launched = [...argv, '--task', 'other', '--user-model', modelSpec('opus').model];
  for (const choose of [() => dispatch(flags, options), () => planLaunch(launched, options)]) {
    const answer = await choose();
    assert.equal(answer.code, 0, answer.result.reason);
    assert.equal(answer.result.grantsAuthority, false);
    assert.equal(answer.result.maxRounds, 3);
    const { releaseReview: plan, delegateArgs } = answer.result;
    assert.equal(plan.lab, 'claude');
    assert.equal(delegateArgs.task, plan.request);
    const { seat, activity, payload } = observations(plan, candidate());
    writeFileSync(response, JSON.stringify(payload));
    assert.equal(answer.verifyReleaseReview(seat, activity, activity.through).action, 'verified');
    held(answer.verifyReleaseReview(seat, { ...activity, writerHistory: [] }, activity.through));
  }
  assert.equal(preflights, 2);
  assert.equal(reads, 2);

  const mismatch = await dispatch(flags, { ...options, releaseReview: () => {
    const expected = candidate();
    expected.writerHistory.push({ runId: 'earlier-repair', model: modelSpec('opus').model, action: 'repair' });
    return expected;
  } });
  assert.equal(mismatch.code, 2);
  assert.equal(mismatch.result.delegateArgs, undefined);
  assert.match(mismatch.result.reason, /writer history/);

  const capped = await dispatch(parseArgs([...argv.slice(0, -1), '4', '--after-council']), {
    read: () => assert.fail('quota read after release round cap'), releaseReview: () => assert.fail('preflight after cap'),
  });
  assert.equal(capped.code, 2);
  assert.equal(capped.verifyReleaseReview, undefined);
  const ordinary = await dispatch(flags, { read: options.read });
  assert.equal(ordinary.code, 0);
  assert.equal(ordinary.result.releaseReview, undefined);
  assert.equal(ordinary.verifyReleaseReview, undefined);

  const otherModel = await planLaunch([...launched.slice(0, -1), modelSpec('neon').model], options);
  assert.equal(otherModel.code, 2);
  assert.equal(otherModel.result.delegateArgs, undefined);
  assert.equal(otherModel.verifyReleaseReview, undefined);
});

test('release selection rechecks the original quota, outside families and every high binding', async () => {
  const expected = candidate();
  const input = await selection();
  for (const usage of [
    { google: [95, 4.99] }, { google: [0, 95] }, { claude: [95, 10.01] },
  ]) assert.equal(planReleaseReview(expected, await selection(usage)).action, 'pick');
  for (const usage of [
    { google: [5, 95] }, { google: [95, 95] }, { claude: [95, 10] }, { disputed: true },
  ]) held(planReleaseReview(expected, await selection(usage)), JSON.stringify(usage));
  const { g, catalogs } = input;
  for (const override of [
    { scheduled: true }, { lab: 'google' }, { lab: 'openai' }, { exclude: ['claude-opus-5-6'] },
    { catalogs: catalogs.filter(catalog => catalog.driver !== 'antigravity') },
    { now: Date.parse(g.familyEvidence.claude.validUntil) },
    { g: { pools: g.pools } },
    { g: { ...g, familyEvidence: { ...g.familyEvidence, google: { ...g.familyEvidence.google, remaining: 0 } } } },
    { g: { ...g, familyEvidence: g.familyEvidence, workPools: { ...(g.workPools ?? g.pools),
      google: { ...(g.workPools ?? g.pools).google, hold: reset } } } },
  ]) held(planReleaseReview(expected, { ...input, ...override }));
  for (const field of ['artifact', 'source', 'target', 'proof', 'rollback', 'writerHistory']) {
    held(planReleaseReview({ ...expected, [field]: undefined }, input), field);
  }
  held(planReleaseReview({ ...expected, purpose: 'installation' }, input));
  const ordinary = { ...input, pools: g.workPools ?? g.pools, newWork: true, role: 'axstack-reviewer',
    purpose: 'release', authorLabs: ['openai'] };
  assert.equal(pick(ordinary).action, 'pick');
});

test('release recovery keeps ordinary and reduced review eligibility separate', async () => {
  const expected = candidate();
  const ordinary = { ...await selection({ google: [55, 95] }), lab: 'claude' };
  const full = planReleaseRecovery(expected, ordinary);
  assert.deepEqual([full.action, full.authority, full.reduced, full.lab], ['pick', false, false, 'claude']);
  held(verifyReleaseReview(observations(full, expected).seat, expected, null, ordinary, now));
  assert.equal(full.request, releasePacket(expected).request);
  assert.equal(approved(approval), true);
  assert.equal(approved(approval.replace('approve', 'incomplete')), false);

  const qualifying = await selection();
  assert.deepEqual(planReleaseRecovery(expected, qualifying), { ...planReleaseReview(expected, qualifying), reduced: true });
  const noOmittedBinding = qualifying.catalogs.filter(catalog => catalog.driver !== 'antigravity');
  assert.equal(planReleaseRecovery(expected, { ...qualifying, catalogs: noOmittedBinding }).reduced, false);

  for (const override of [
    { scheduled: true }, { lab: 'openai' }, { exclude: ['claude-opus-5-6'] }, { settings: undefined },
    { catalogs: ordinary.catalogs.filter(catalog => catalog.driver !== 'claudeAgent') },
    { now: Date.parse(ordinary.g.familyEvidence.claude.validUntil) },
  ]) held(planReleaseRecovery(expected, { ...ordinary, ...override }));
  for (const override of [{ purpose: 'installation' }, { artifact: null }, { notAfter: now }]) {
    held(planReleaseRecovery({ ...expected, ...override }, ordinary));
  }
  const replacement = { ...expected, artifact: material('axstack.tgz', 'e') };
  assert.notEqual(planReleaseRecovery(replacement, ordinary).request, full.request);
});

test('ordinary release uses fresh direct readings with genuine null reduction evidence', async () => {
  const expected = candidate();
  const cachePath = join(directory, 'release-concurrency.json');
  await selection({ at: now + 1500, cachePath });
  for (const [options, deadline] of [
    [{ cachePath, sessionReset: iso(now + 20_000) }, now + 20_000],
    [{ sessionReset: iso(now - 1) }, now + FRESH_TTL],
    [{ scoped: 'seven_day_fable', checkedAt: now - 1_000 }, now + FRESH_TTL - 1_000],
    [{ scoped: 'seven_day_opus', scopedUsed: 20, sessionReset: iso(now - 1) }, now + 12_000],
  ]) {
    const input = { ...await selection(options), lab: 'claude' };
    assert.equal(input.g.familyEvidence.claude, null);
    held(planReleaseReview(expected, input));
    const full = planReleaseRecovery(expected, input);
    assert.equal(full.action, 'pick', full.reason);
    assert.equal(full.reduced, false);
    assert.equal(full.validUntil, deadline);
    held(planReleaseRecovery(expected, { ...input, now: deadline }));
    held(planReleaseRecovery(expected, { ...input, g: { ...input.g, familyEvidence: input.g.familyEvidence } }));
    input.g.familyEvidence = structuredClone(input.g.familyEvidence);
    held(planReleaseRecovery(expected, input));
  }
});

test('ordinary release holds stale, malformed, tampered and effectively blocked readings', async () => {
  const expected = candidate();
  for (const options of [{ checkedAt: now - FRESH_TTL - 1 }, { scoped: 'seven_day_opus' },
    { sessionReset: 'not an instant' }]) {
    held(planReleaseRecovery(expected, { ...await selection({ google: [55, 95], ...options }), lab: 'claude' }),
      JSON.stringify(options));
  }
  const input = { ...await selection({ google: [55, 95] }), lab: 'claude' };
  input.g.familyEvidence.claude = null;
  held(planReleaseRecovery(expected, input));
  delete input.g.familyEvidence.claude;
  held(planReleaseRecovery(expected, input));
});

test('disputed or replayed attempts and mismatched direct observations hold', async () => {
  const input = await selection();
  const expected = candidate();
  const plan = planReleaseReview(expected, input);
  for (const [label, change] of Object.entries({
    'second review even if omitted from the submitted seat': (f) => f.activity.attempts.push({ taskId: 'another-task' }),
    'missing activity coverage': (f) => { f.activity.through -= 1; },
    'late assignment': (f) => { f.activity.attempts[0].requestedAt = plan.validUntil; },
    'wrong purpose': (f) => { f.activity.attempts[0].purpose = 'peer'; },
    'changed effort': (f) => { f.activity.attempts[0].options[0].value = 'medium'; },
    'changed model': (f) => { f.activity.attempts[0].taskExecutedModel = 'claude-fable-5-2'; },
    'unresolved objection': (f) => f.activity.attempts[0].unresolvedObjections.push('Rollback was unverified'),
    'spoofed provenance': (f) => { f.activity.writerHistory.reverse(); },
    'altered direct output': (f) => { f.payload.messages[1].text += ' '; },
    'altered direct request': (f) => { f.payload.messages[0].text += ' '; },
    'reused reviewer': (f) => { f.payload.thread.runCount = 2; },
    'wrong worktree': (f) => { f.payload.thread.worktreePath = '/other/release'; },
    'wrong environment': (f) => { f.payload.thread.environmentId = 'other-host'; },
    'before this candidate': (f) => { f.payload.thread.createdAt = iso(now - 1); },
  })) {
    const fixture = observations(plan, expected);
    change(fixture);
    writeFileSync(response, JSON.stringify(fixture.payload));
    held(verifyReleaseReview(fixture.seat, expected, fixture.activity, input, now + 130_000), label);
  }
  for (const output of [
    approval.replace('approve', 'request-changes'),
    approval.replace('[]', '["The proof omits the deployed target."]'),
    approval.replace('"decision":', '"decision":"request-changes","decision":'),
    'Release approved',
  ]) {
    const { seat, activity, payload } = observations(plan, expected);
    seat.output = activity.attempts[0].output = payload.messages[1].text = output;
    writeFileSync(response, JSON.stringify(payload));
    held(verifyReleaseReview(seat, expected, activity, input, activity.through), output);
  }
});
