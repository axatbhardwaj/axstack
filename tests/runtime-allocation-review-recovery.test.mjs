import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { seatRules, sha256, slices } from '../runtime/allocation/council-evidence.mjs';
import { COUNCIL_RECORD_FORMAT } from '../runtime/allocation/council-record.mjs';
import { dispatch, parseArgs } from '../runtime/allocation/dispatch.mjs';
import { planLaunch } from '../runtime/allocation/launch.mjs';
import { raceEvidence, racePlan, RACE_FORMAT } from '../runtime/allocation/race-dispatch.mjs';
import { DRIVERS, LABS, freshTtlFor } from '../runtime/allocation/quota-pace.mjs';
import { modelSpec, pick } from '../runtime/allocation/quota-pick.mjs';
import { finalizeQuota, gather, mergeProbeIntoDisk, probeQuota } from '../runtime/allocation/quota-sources.mjs';
import { planReleaseRecovery, releasePacket } from '../runtime/allocation/release-review.mjs';
import { verifyReviewRecovery } from '../runtime/allocation/review-recovery.mjs';

const origin = Date.parse('2027-01-01T10:00:00.000Z');
const iso = value => new Date(value).toISOString();
const runId = (id, ordinal) => `run:thread:${encodeURIComponent(id)}:ordinal:${ordinal}`;
const baseRef = 'a'.repeat(40);
const location = {
  parentThreadId: 'thread:fixture:coordinator', projectId: 'project:fixture',
  environmentId: 'environment:fixture', worktreePath: '/private/fixture',
};

function ticketTarget(round) {
  return { base: (round < 4 ? 'b' : 'c').repeat(40), head: String(round).repeat(40), digest: String(round).repeat(64) };
}

function t3Fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-review-recovery-'));
  const originalPath = process.env.PATH;
  process.env.PATH = `${dir}:${originalPath}`;
  t.after(() => {
    process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  });
  const reader = `#!/bin/sh
test "$#" = 6 && test "$1" = thread && test "$2" = show &&
test "$4" = --messages && test "$5" = 1000 && test "$6" = --json || exit 91
exec /bin/cat "${dir}/$3.json"
`;
  writeFileSync(join(dir, 't3'), reader, { mode: 0o700 });
  return payloads => {
    for (const [thread, payload] of Object.entries(payloads)) {
      writeFileSync(join(dir, `${thread}.json`), JSON.stringify(payload));
    }
  };
}

function threadProof(payloads, threadId, binding, role, request, reply, createdAt, completedAt, count = 1) {
  const thread = { ...location, threadId, model: binding.model, providerInstanceId: binding.providerInstanceId,
    createdBy: 'agent', creationSource: 'mcp', relationshipToParent: 'subagent', status: 'completed',
    activeRunId: null, pendingRequestCount: 0, latestRunId: runId(threadId, count), runCount: count, itemCount: 2,
    createdAt: iso(createdAt), updatedAt: iso(completedAt + 1), settled: false, settledAt: null };
  payloads[threadId] = { thread, error: null, messages: [
    { createdBy: 'agent', runId: runId(threadId, 1), role: 'user', creationSource: 'mcp',
      senderThreadId: location.parentThreadId, text: `Act as the ${role} sub-agent for this task.\n\n${request}` },
    { createdBy: 'agent', runId: runId(threadId, count), role: 'assistant', creationSource: 'provider',
      senderThreadId: null, text: reply },
  ] };
}

function priorRound(round, start, payloads, counts, offset = 0) {
  const target = ticketTarget(round);
  const attempts = counts.map(([key, count], seatIndex) => {
    const index = seatIndex + offset;
    const { lab, model, provider, option } = modelSpec(key);
    const threadId = `thread:prior:${round}:${index}`;
    const launchedAt = start + index;
    const runs = Array.from({ length: count }, (_, ordinal) => {
      const requestedAt = launchedAt + 4 + ordinal * 20;
      return { runId: runId(threadId, ordinal + 1), requestedAt, startedAt: requestedAt + 1,
        completedAt: requestedAt + 10, status: 'completed', providerInstanceId: provider, model,
        executedModel: `${model}-high`, options: { [option]: 'high' } };
    });
    const targetLine = `base=${target.base} head=${target.head} digest=${target.digest}`;
    const verdict = round === 1 ? 'REQUEST_CHANGES' : 'APPROVE';
    const resolution = round === 1 ? { at: origin + 2_500, sourceRef: 't3:repair' } : undefined;
    const formalReview = { verdict, lane: 'sensitive', resolution };
    const request = `Review this exact change\nAxstack-Review: ${targetLine}`;
    const reply = `Axstack-Review: ${verdict} lane=sensitive ${targetLine}\nExact review result.`;
    const endedAt = runs.at(-1).completedAt;
    threadProof(payloads, threadId, runs[0], 'review', request, reply, launchedAt + 1, endedAt, count);
    return { ...location, threadId, lab, launchedAt, endedAt, taskId: `task:prior:${round}:${index}`,
      providerInstanceId: provider, model, options: { [option]: 'high' }, role: 'review', purpose: 'own', runs, formalReview,
      dispatchedLane: 'sensitive', request, markerReplies: [{ runId: runs.at(-1).runId, text: reply, resolution }] };
  });
  return { round, target, lane: 'sensitive', writerLabs: ['openai'], excludeLabs: [], attempts };
}

function launchEvidence(checkedAt, reduced, keys = ['astra', 'fable', 'opus', 'neon'], efforts = ['high']) {
  const modelKeys = keys.map(modelSpec);
  const stage = {
    checkedAt, validUntil: checkedAt + 500, holds: {},
    settings: { providerInstances: Object.fromEntries(Object.values(DRIVERS).map(driver =>
      [driver, { driver, enabled: true }])) },
    inventory: Object.fromEntries(Object.values(DRIVERS).map(driver => [driver, { ok: true }])),
    accounts: LABS.map(lab => ({ driver: DRIVERS[lab], id: `subscription-${lab}`, attempt: { ok: true },
      usageLimits: { checkedAt: iso(checkedAt - 10), windows: [
        { kind: 'weekly', usedPercent: reduced && lab === 'google' ? 96 : 45, windowDurationMins: 10080 },
        { kind: 'session', usedPercent: 30, windowDurationMins: 300 },
      ] } })),
    catalogs: Object.values(DRIVERS).map(driver => ({ instanceId: driver, driver,
      enabled: true, installed: true, status: 'ready',
      models: modelKeys.filter(item => item.provider === driver).map(({ model, option }) => ({
        slug: model, capabilities: { optionDescriptors: [{ id: option, options: efforts.map(id => ({ id })) }] },
      })) })),
  };
  stage.g = finalizeQuota(launchProbe(stage), null, stage.holds);
  return stage;
}

function launchProbe(stage, now = stage.checkedAt, accounts = stage.accounts) {
  return { o: { now, usage: [] }, accounts, inventoryUpdate: stage.inventory,
    hubSeen: true, shouldMerge: true, refreshed: Object.values(DRIVERS),
    sources: { hub: 'usage-file', agy: 'usage-file' } };
}

function cachedVeto(stage) {
  const newer = structuredClone(stage.accounts.find(account => account.driver === DRIVERS.openai));
  const now = stage.checkedAt + 1_000;
  newer.usageLimits.checkedAt = iso(now);
  Object.assign(newer.usageLimits.windows[0], { usedPercent: 100, resetsAt: iso(now + 3_600_000) });
  const cache = mergeProbeIntoDisk(launchProbe(stage, now, [newer]), { version: 1, accounts: {}, holds: {} });
  const g = finalizeQuota(launchProbe(stage), cache, stage.holds);
  assert.equal(g.familyEvidence.openai, null, 'the authoritative cache vetoed the healthy raw input');
  return g;
}

function fixture({ reduced = true, operation = 'reviewer', round = 5, security = true, claudeFallback } = {}) {
  const payloads = {};
  const workId = 'example/axstack#42';
  const work = `Recovery Council for the review stream at ${baseRef}.`;
  const brief = `${work}\nTrace the unchanged approval limits.\n${seatRules}`;
  const judgeRequest = `Read the frozen packet.\n${seatRules}`;
  const notBefore = origin + 3_000;
  const notAfter = origin + 6_000;
  const record = { format: COUNCIL_RECORD_FORMAT, ...location, phase: 'recovery', budget: false,
    work, brief, briefDigest: sha256(brief) };
  const activity = { ...location, from: notBefore, through: notAfter, attempts: [], dissent: [] };
  const models = [claudeFallback ? 'opus' : 'fable', 'astra', ...(reduced ? [] : ['neon'])];
  const labels = ['A', 'B', 'C'].slice(0, models.length);

  function councilSeat(key, kind, index) {
    const { lab, model, provider, option } = modelSpec(key);
    const proposal = kind === 'proposal';
    const role = proposal ? 'design' : 'review';
    const label = labels[index];
    const threadId = `thread:council:${kind}:${index}`;
    const requestedAt = notBefore + (proposal ? 100 : 1_100) + index;
    const startedAt = requestedAt + 1;
    const completedAt = requestedAt + 50;
    const run = runId(threadId, 1);
    const request = proposal ? brief : judgeRequest;
    const output = proposal ? `Approach ${label} checks the actual behavior.` :
      JSON.stringify({ rank: labels, objections: [{ label: 'A', evidence: 'Observe the failure.' }],
        strongestIdea: 'Reproduce the original failure.', resolution: 'Require the check on the exact revision.' });
    const reads = proposal ? undefined : slices(record.packet);
    activity.attempts.push({ ...location, kind, lab, role, threadId, runId: run, taskId: `task:${kind}:${index}`,
      requestedAt, startedAt, completedAt, status: 'completed', isolation: 'shared',
      target: { providerInstanceId: provider, model, options: { [option]: 'high' } },
      executedModel: `${model}-high`, taskExecutedModel: model, options: [{ id: option, value: 'high' }], reads });
    if (!proposal) activity.dissent.push({ runId: run, output, status: 'resolved', reason: 'Captured failing run.',
      evidence: ['t3:failure'] });
    threadProof(payloads, threadId, { model, providerInstanceId: provider }, role, request, output, requestedAt, completedAt);
    return { threadId, runId: run, lab, model, providerInstanceId: provider, effort: 'high', role, request, output,
      outputDigest: sha256(output), startedAt, completedAt,
      ...(key === 'opus' ? { fallback: { from: modelSpec('fable').model, reason: claudeFallback } } : {}),
      ...(proposal ? { label } : { reads }) };
  }

  record.proposals = models.map((key, index) => councilSeat(key, 'proposal', index));
  record.packet = [brief, ...record.proposals.map(seat => `Proposal ${seat.label}\n${seat.output}`)].join('\n\n');
  record.packetDigest = sha256(record.packet);
  record.judges = models.map((key, index) => councilSeat(key, 'judge', index));

  const invocation = { operation, workId, requestId: 'task:current', purpose: 'own', round, security, afterCouncil: true,
    excludeLabs: [], writerLabs: ['openai'], target: ticketTarget(round), requestedAt: origin + 8_000, location,
    ...(operation === 'named-launch' ? { selection: { model: modelSpec('opus').model } } : {}) };
  const owner = { invocation: structuredClone(invocation),
    custody: [{ ...location, from: origin, through: invocation.requestedAt }],
    rounds: [
      priorRound(1, origin + 500, payloads, [['neon', 1]]),
      priorRound(2, origin + 1_100, payloads, [['neon', 1], ['opus', 1]]),
      priorRound(3, origin + 1_800, payloads, [['neon', 3]]),
      ...(round === 5 ? [priorRound(4, notAfter + 200, payloads, [['opus', 1]])] : []),
    ],
    council: { workId, purpose: invocation.purpose, security: invocation.security, recoveryRound: 4, baseRef,
      work, brief, judgeRequest, location, notBefore, notAfter, activity,
      proposals: launchEvidence(notBefore, reduced), judges: launchEvidence(notBefore + 1_000, reduced) },
  };
  return { invocation, owner, record, payloads };
}

const check = ({ invocation, owner, record }) => verifyReviewRecovery(invocation, record, () => owner);

test('verifies both panel sizes, parallel prior reviews and resumed runs for rounds four and five', async (t) => {
  const install = t3Fixture(t);
  for (const options of [{ round: 4 }, { operation: 'launch', reduced: false },
    { operation: 'named-launch' }, { operation: 'standard-race' }, { operation: 'budget-race', reduced: false }]) {
    const evidence = fixture(options);
    install(evidence.payloads);
    assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
  }
});

function consumerEvidence(t, install, operation, round, binding = {}) {
  const evidence = fixture({ operation, round, reduced: round === 4 });
  const { owner, invocation, record } = evidence;
  const requestId = `task:${t.name.replaceAll(' ', '-')}:${operation}:${round}`;
  const { workId, location, target, requestedAt } = invocation;
  Object.assign(owner.invocation, { requestId, ...binding });
  if ('security' in binding) {
    owner.council.security = binding.security;
    if (!binding.security) setHistoryLane(evidence, 'normal');
  }
  install(evidence.payloads);
  const reconciled = [];
  const recovery = { work: { workId, location, target, requestedAt, requestId }, record, reconcileOwner: actual => {
    reconciled.push(actual);
    return owner;
  } };
  return { recovery, reconciled, expected: owner.invocation };
}

const reviewArgs = ['--role', 'axstack-reviewer', '--author-lab', modelSpec('sol').model, '--usage-file', 'fixture'];
const roundFlags = round => ['--security', '--round', String(round), '--after-council'];
const launchArgs = ['--task', 'other'];
const launchSelection = { launch: 'subagent', task: 'other' };

function selectionInput(keys = ['astra', 'opus', 'neon']) {
  const { g, settings, checkedAt, catalogs } = launchEvidence(origin + 8_000, false, keys, ['medium', 'high']);
  const capabilities = { providers: catalogs.map(({ instanceId, driver, models }) => ({
    providerInstanceId: instanceId, driverKind: driver, canRunChildTask: true, canRunCrossProviderChildTask: true,
    models: models.map(({ slug, capabilities }) => ({ id: slug, options: capabilities.optionDescriptors.map(({ id, options }) =>
      ({ id, values: options.map(option => option.id) })) })),
  })) };
  return { loaded: { settings }, g, now: checkedAt, catalogs, dirCatalogs: catalogs, capabilities };
}

test('dispatch and launch check actual later requests once with one current read', async t => {
  const install = t3Fixture(t);
  for (const [operation, round, selection] of [
    ['reviewer', 4, { lab: 'claude' }], ['launch', 4, launchSelection],
    ['named-launch', 5, { ...launchSelection, model: modelSpec('fable').model }],
  ]) {
    const named = operation === 'named-launch';
    const excludeLabs = ['google'];
    const { recovery, expected, reconciled } = consumerEvidence(t, install, operation, round,
      { selection, excludeLabs, security: !named });
    const input = selectionInput(named ? ['astra', 'fable', 'neon'] : undefined);
    let reads = 0;
    const options = { recovery, read: () => { reads++; return input; } };
    const argv = [...reviewArgs, '--exclude', 'google', ...roundFlags(round)];
    const run = operation === 'reviewer'
      ? () => dispatch(parseArgs([...argv, '--lab', 'claude']), options)
      : () => planLaunch([...argv.filter(flag => !named || flag !== '--security'), ...launchArgs,
        ...(named ? ['--user-model', selection.model] : [])], options);
    const answer = await run();
    assert.equal(answer.code, 0, answer.result.reason);
    assert.equal(answer.result.round, round);
    assert.equal(answer.result.delegateArgs.target.model, modelSpec(named ? 'fable' : 'opus').model);
    assert.equal(answer.result.delegateArgs.target.options.effort, 'high');
    assert.equal(answer.result.replay, undefined);
    assert.deepEqual(reconciled, [expected]);
    assert.equal(reads, 1);
    const replay = await run();
    assert.equal(replay.code, 2);
    assert.equal(replay.result.delegateArgs, undefined);
    assert.deepEqual(reconciled, [expected]);
    assert.equal(reads, 1);
  }
});

test('later review binding preserves author exclusions and stops missing or mismatched proof before selection', async t => {
  const install = t3Fixture(t);
  const round = 5;
  const model = modelSpec('astra').model;
  const { recovery, reconciled } = consumerEvidence(t, install, 'named-launch', round,
    { selection: { ...launchSelection, model } });
  const argv = [...reviewArgs, ...roundFlags(round), ...launchArgs, '--user-model', model];
  const stop = () => assert.fail('quota read before the recovery hold');
  for (const flags of [
    [...argv, '--purpose', 'peer'], [...argv, '--purpose', 'release'],
    [...argv.slice(0, -1), modelSpec('opus').model], [...argv, '--exclude', 'google'],
    [...argv, '--launch', 'thread'], argv.filter(flag => flag !== '--security'),
  ]) {
    const held = await planLaunch(flags, { recovery, read: stop });
    assert.equal(held.code, 2);
    assert.equal(held.result.delegateArgs ?? held.result.modelSelection, undefined);
  }
  const blocked = await planLaunch(argv, { recovery, read: () => selectionInput() });
  assert.equal(blocked.code, 2);
  assert.match(blocked.result.reason, /writer lab/);
  assert.equal(blocked.result.delegateArgs, undefined);
  assert.equal(reconciled.filter(item => item.purpose === 'release').length, 0);

  const direct = parseArgs([...reviewArgs, ...roundFlags(round)]);
  for (const missing of [undefined, { ...recovery, reconcileOwner: () => true }, { ...recovery, record: {} }]) {
    const held = await dispatch(direct, { recovery: missing, read: stop });
    assert.equal(held.code, 2);
    assert.equal(held.result.delegateArgs, undefined);
  }
  const underCap = await dispatch(parseArgs([...reviewArgs, ...roundFlags(3)]), { recovery, read: stop });
  assert.equal(underCap.code, 2);
  assert.equal(underCap.result.delegateArgs, undefined);
});

function recordedRace(plan) {
  const evidence = { base: 'a'.repeat(40), brief: 'b'.repeat(64), contributors: ['openai', 'google'] };
  const runs = plan.slots.map(({ slot, lab, model, effort, subject }, index) => ({
    slot, lab, model, effort, subject, runId: `run:race:${index}`, base: evidence.base, brief: evidence.brief,
  }));
  evidence.candidates = runs.slice(0, 2).map((run, index) => ({
    ...run, head: String(index + 1).repeat(40), isolation: 'worktree', workspace: `/private/${run.slot}`,
  }));
  evidence.challenges = runs.slice(2, 4).map(run => ({
    ...run, head: evidence.candidates.find(candidate => candidate.slot === run.subject).head, verdict: 'pass',
  }));
  const [verified] = evidence.candidates;
  evidence.verification = { ...runs[4], subject: verified.slot, head: verified.head, artifactDigest: 'c'.repeat(64),
    environment: 'fixture', commands: ['node --test'], observed: 'passed', links: ['fixture receipt'], limits: [] };
  return { format: RACE_FORMAT, plan, evidence };
}

test('both race modes require exact recovery at the public and direct boundaries', async t => {
  const install = t3Fixture(t);
  for (const [mode, round, viaDispatch] of [['standard', 4, false], ['budget', 5, true]]) {
    const { recovery, reconciled, expected } = consumerEvidence(t, install, `${mode}-race`, round, {
      selection: { mode }, writerLabs: ['openai', 'google'], excludeLabs: ['openai', 'google'],
    });
    const argv = ['--race', mode, '--catalog-dir', 'fixture', '--usage-file', 'fixture', ...roundFlags(round)];
    const flags = parseArgs(argv);
    const noRead = () => assert.fail('race read before the recovery hold');
    for (const held of [await racePlan(flags, noRead), await dispatch(flags, { read: noRead }),
      await dispatch(parseArgs(argv.filter(flag => flag !== '--after-council')), { read: noRead })]) {
      assert.equal(held.code, 2);
      assert.deepEqual(held.result.slots, []);
    }

    const input = selectionInput(['astra', 'sol', 'helium', 'opus', 'neon']);
    let reads = 0;
    const read = () => { reads++; return input; };
    const answer = viaDispatch ? await dispatch(flags, { recovery, read }) :
      await racePlan(flags, () => {
        const { g, loaded, dirCatalogs } = read();
        return { pools: g.workPools ?? g.pools, settings: loaded.settings, catalogs: dirCatalogs, capabilityGap: () => null };
      }, recovery);
    assert.equal(answer.code, 0, JSON.stringify(answer.result.gaps));
    assert.equal(answer.result.slots.length, 6);
    assert.equal(answer.result.reviewLab, 'claude');
    assert.deepEqual(reconciled, [expected]);
    assert.equal(reads, 1);
    const offline = raceEvidence(mode, recordedRace(answer.result));
    assert.equal(offline.code, 0, JSON.stringify(offline.result.gaps));
    assert.equal(offline.result.action, 'valid');
    assert.equal(offline.result.slots, undefined);
  }
});

test('requires a clean invocation and independent history for the same work, purpose and selection', async () => {
  for (const [field, value] of Object.entries({ workId: 'elsewhere/repo#42', purpose: 'peer',
    security: false, round: 4, operation: 'standard-race', writerLabs: ['claude'], excludeLabs: ['claude'],
    target: ticketTarget(2), requestId: 'task:other', requestedAt: origin + 9_000 })) {
    const evidence = fixture();
    evidence.invocation[field] = value;
    assert.equal((await check(evidence)).action, 'held', field);
  }
  const { invocation, record, owner } = fixture({ operation: 'named-launch' });
  assert.equal((await verifyReviewRecovery(invocation, record, owner)).action, 'held');
  assert.equal((await verifyReviewRecovery(invocation, undefined, () => owner)).action, 'held');
  assert.equal((await verifyReviewRecovery({ ...invocation, afterCouncil: false }, record, () => owner)).action, 'held');
  invocation.selection.model = modelSpec('neon').model;
  assert.equal((await verifyReviewRecovery(invocation, record, () => owner)).action, 'held');
});

test('holds missing, incomplete, duplicate, reordered, release and forged prior reviews', async (t) => {
  const install = t3Fixture(t);
  for (const edit of [
    e => e.owner.rounds.splice(1, 1),
    e => e.owner.rounds[1].attempts[0].purpose = 'release',
    e => e.owner.rounds[2].attempts[0].runs.splice(1, 1),
    e => e.owner.rounds[2].attempts[0].runs.pop(),
    e => e.owner.rounds[1].attempts[1].taskId = e.owner.rounds[0].attempts[0].taskId,
    e => {
      const [attempt] = e.owner.rounds[0].attempts;
      attempt.formalReview.resolution = null;
      attempt.markerReplies[0].resolution = null;
    },
    e => e.owner.rounds[3].attempts[0].launchedAt = origin + 4_000,
    e => e.owner.rounds[0].writerLabs = ['openai', 'google'],
    e => e.payloads['thread:prior:1:0'].messages.at(-1).text = 'Forged verdict.',
  ]) {
    const evidence = fixture();
    edit(evidence);
    install(evidence.payloads);
    assert.equal((await check(evidence)).action, 'held', String(edit));
  }
});

test('requires matching original eligibility, complete Council activity and direct T3 output', async (t) => {
  const install = t3Fixture(t);
  for (const edit of [
    e => e.owner.council.recoveryRound = 5,
    e => e.owner.council.judges.checkedAt = origin + 3_120,
    e => e.owner.council.workId = 'unrelated-work',
    e => e.owner.council.activity.attempts[0].requestedAt = e.owner.council.proposals.validUntil,
    e => e.owner.council.proposals.accounts[0].usageLimits.checkedAt = iso(origin - 1_000_000),
    e => e.owner.council.judges.accounts.find(a => a.driver === DRIVERS.google).usageLimits.windows[0].usedPercent = 80,
    e => e.owner.council.judges.catalogs.find(c => c.driver === DRIVERS.google).models = [],
    e => e.owner.council.activity.dissent[0].status = 'open',
    e => e.owner.council.activity.attempts[0].taskId = e.owner.rounds[0].attempts[0].taskId,
    e => e.record.proposals[0].runId = runId(e.record.proposals[0].threadId, 2),
    e => e.payloads['thread:council:judge:0'].messages.at(-1).text = 'Changed decision.',
  ]) {
    const evidence = fixture();
    edit(evidence);
    install(evidence.payloads);
    assert.equal((await check(evidence)).action, 'held', String(edit));
  }
});

const priorThread = 'thread:prior:1:0';
const cases = {
  'prior review worktree differs in T3': e => { e.payloads[priorThread].thread.worktreePath = '/private/other'; },
  'prior review environment differs in T3': e => { e.payloads[priorThread].environmentId = 'other-environment'; },
  'formal dissent is labeled as a missing review': e => {
    Object.assign(e.owner.rounds[0].attempts[0], { formalReview: null, noReviewRef: 't3:no-review' });
  },
  'manual hold has an invalid timestamp': e => { e.owner.council.proposals.holds = { google: 'unknown' }; },
  'manual hold uses an unrecognized lab key': e => { e.owner.council.judges.holds = { neon: iso(origin + 9_000) }; },
  'active authoritative hold is absent in the raw replay': e => {
    const stage = e.owner.council.proposals;
    stage.g = finalizeQuota(launchProbe(stage), null, { claude: iso(origin + 8_000) });
  },
  'owning coordinator takes custody after the request': e => {
    const [prior] = e.owner.custody;
    const pending = { ...prior, from: prior.through + 1, through: prior.through + 100,
      transferRef: 't3:handoff', parentThreadId: 'later-parent' };
    prior.through = pending.from;
    e.owner.custody.push(pending);
    e.invocation.location = { ...location, parentThreadId: pending.parentThreadId };
    e.owner.invocation.location = structuredClone(e.invocation.location);
  },
};

test('holds wrong locations, disguised dissent, unknown holds and late custody', async (t) => {
  const install = t3Fixture(t);
  const outcomes = [];
  for (const [label, change] of Object.entries(cases)) {
    const evidence = fixture();
    change(evidence);
    install(evidence.payloads);
    outcomes.push([label, (await check(evidence)).action]);
  }
  assert.deepEqual(outcomes, Object.keys(cases).map(label => [label, 'held']));
});

test('holds request IDs shared with any prior review or Council identity', async (t) => {
  const install = t3Fixture(t);
  const evidence = fixture();
  install(evidence.payloads);
  const [prior] = evidence.owner.rounds[0].attempts;
  const [council] = evidence.owner.council.activity.attempts;
  const ids = [prior.taskId, prior.threadId, prior.runs[0].runId, council.taskId, council.threadId, council.runId];
  const outcomes = [];
  for (const id of ids) {
    evidence.invocation.requestId = id;
    evidence.owner.invocation.requestId = id;
    outcomes.push([id, (await check(evidence)).action]);
  }
  assert.deepEqual(outcomes, ids.map(id => [id, 'held']));
});

test('holds if original effective Council quota is blocked or loses its evidence', async (t) => {
  const install = t3Fixture(t);
  const outcomes = [];
  for (const group of ['proposals', 'judges']) {
    const evidence = fixture();
    install(evidence.payloads);
    const stage = evidence.owner.council[group];
    const original = stage.g;
    stage.g = cachedVeto(stage);
    outcomes.push([group, 'cache veto', (await check(evidence)).action]);
    stage.g = structuredClone(original);
    outcomes.push([group, 'missing original evidence', (await check(evidence)).action]);
  }
  assert.deepEqual(outcomes, ['proposals', 'judges'].flatMap(group =>
    ['cache veto', 'missing original evidence'].map(reason => [group, reason, 'held'])));
});

test('keeps honest absent, failed and interrupted attempts in the history', async (t) => {
  const install = t3Fixture(t);
  const evidence = fixture();
  const [round] = evidence.owner.rounds;
  const [prior] = round.attempts;
  prior.formalReview = null;
  prior.noReviewRef = 't3:completed-without-verdict';
  prior.markerReplies = [];
  evidence.payloads[prior.threadId].messages.at(-1).text = 'Unable to give a formal verdict.';
  round.attempts.push({ ...prior, taskId: 'task:failed-launch', threadId: null, runs: [], noReviewRef: 't3:launch-failed' });
  for (const status of ['failed', 'interrupted']) {
    const [attempt] = priorRound(1, prior.launchedAt, {}, [['opus', 1]]).attempts;
    attempt.threadId = `thread:prior:${status}`;
    attempt.taskId = `task:review:${status}`;
    Object.assign(attempt.runs[0], { status, runId: runId(attempt.threadId, 1) });
    attempt.formalReview = null;
    attempt.noReviewRef = `t3:${status}`;
    attempt.markerReplies = [];
    threadProof(evidence.payloads, attempt.threadId, attempt.runs[0], 'review', attempt.request,
      'The run did not finish.', attempt.launchedAt + 1, attempt.endedAt);
    const payload = evidence.payloads[attempt.threadId];
    payload.thread.status = status;
    payload.messages.pop();
    round.attempts.push(attempt);
  }
  install(evidence.payloads);
  assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
  const unlaunched = round.attempts.find(attempt => attempt.threadId === null);
  for (const claim of [null, {}, [{ runId: prior.runs[0].runId, text: 'Follow-up' }]]) {
    unlaunched.followUpRequests = claim;
    assert.equal((await check(evidence)).action, 'held');
  }
});

const claudeRow = accounts => accounts.find(row => row.driver === DRIVERS.claude);
const fableClosed = 'Fable council gate closed';
const scopedWeekly = (id, usedPercent) => ({ id, kind: 'weekly', usedPercent, windowDurationMins: 10080 });
const ordinaryPanelCases = [
  { label: 'a duplicate subscription row', change: accounts => accounts.push(structuredClone(claudeRow(accounts))) },
  { label: 'a failed secondary probe', change: accounts => accounts.push({
    ...structuredClone(claudeRow(accounts)), id: 'subscription-claude-secondary', attempt: { ok: false },
  }) },
  { label: 'an unrelated scoped cap', change: accounts => claudeRow(accounts).usageLimits.windows.push({
    ...scopedWeekly('seven_day_other', 100), resetsAt: iso(origin + 2_000),
  }) },
  { label: 'a closed Fable allowance', claudeFallback: fableClosed, change: accounts =>
    claudeRow(accounts).usageLimits.windows.push(scopedWeekly('seven_day_fable', 96)) },
];

function councilPick(stage) {
  const { g, settings, catalogs, checkedAt } = stage;
  return pick({ role: 'axstack-council', phase: 'recovery', budget: false, newWork: true,
    now: checkedAt, settings, catalogs, pools: g.workPools ?? g.pools, familyEvidence: g.familyEvidence });
}

function updateCouncilStages({ owner }, update) {
  for (const group of ['proposals', 'judges']) {
    const stage = owner.council[group];
    update(stage);
    stage.g = finalizeQuota(launchProbe(stage), null, stage.holds);
  }
}

for (const { label, claudeFallback, change } of ordinaryPanelCases) {
  test(`replays a valid full Council with ${label}`, async t => {
    const evidence = fixture({ reduced: false, claudeFallback });
    updateCouncilStages(evidence, stage => change(stage.accounts));
    for (const group of ['proposals', 'judges']) {
      const stage = evidence.owner.council[group];
      assert.equal(stage.g.familyEvidence.claude, null);
      const picked = councilPick(stage);
      assert.equal(picked.action, 'pick');
      assert.deepEqual(picked[group].map(seat => seat.lab), LABS);
      assert.deepEqual(picked[group][0].fallback,
        claudeFallback ? { from: modelSpec('fable').model, reason: claudeFallback } : undefined);
    }
    t3Fixture(t)(evidence.payloads);
    assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
  });

  test(`holds a requested reduction with ${label}`, async t => {
    const evidence = fixture();
    updateCouncilStages(evidence, stage => change(stage.accounts));
    for (const group of ['proposals', 'judges']) {
      const stage = evidence.owner.council[group];
      assert.equal(stage.g.familyEvidence.claude, null);
      const picked = councilPick(stage);
      assert.equal(picked.action, 'held');
      assert.equal(picked.roster.omittedLab, null);
    }
    t3Fixture(t)(evidence.payloads);
    assert.equal((await check(evidence)).action, 'held');
  });
}

function fullPanelWithReadAge(age) {
  const evidence = fixture({ reduced: false });
  updateCouncilStages(evidence, stage => {
    const claude = claudeRow(stage.accounts);
    claude.usageLimits.checkedAt = iso(stage.checkedAt - age);
    stage.accounts.push(structuredClone(claude));
  });
  return evidence;
}

test('full Council holds stale readings and a deadline beyond the oldest healthy reading', async t => {
  const install = t3Fixture(t);
  const ttl = freshTtlFor(DRIVERS.claude);
  const stale = fullPanelWithReadAge(ttl + 1);
  install(stale.payloads);
  assert.equal((await check(stale)).action, 'held');

  const evidence = fullPanelWithReadAge(20_000);
  const stage = evidence.owner.council.judges;
  stage.validUntil = stage.checkedAt - 20_000 + ttl;
  install(evidence.payloads);
  assert.equal((await check(evidence)).action, 'verified');
  stage.validUntil += 1;
  assert.equal((await check(evidence)).action, 'held');
});

test('full Council honors resets from the healthy reading with no reduction evidence', async t => {
  const evidence = fullPanelWithReadAge(10);
  updateCouncilStages(evidence, stage => {
    claudeRow(stage.accounts).usageLimits.windows[1].resetsAt = iso(stage.validUntil);
  });
  t3Fixture(t)(evidence.payloads);
  assert.equal((await check(evidence)).action, 'verified');
  evidence.owner.council.proposals.validUntil += 1;
  assert.equal((await check(evidence)).action, 'held');
  evidence.owner.council.proposals.validUntil -= 1;
  updateCouncilStages(evidence, stage => {
    claudeRow(stage.accounts).usageLimits.windows[1].resetsAt = 'invalid-reset';
  });
  assert.equal((await check(evidence)).action, 'held');
});

test('full Council expires at the reset of a scoped allowance used in its fallback', async t => {
  const evidence = fixture({ reduced: false, claudeFallback: fableClosed });
  updateCouncilStages(evidence, stage => {
    claudeRow(stage.accounts).usageLimits.windows.push({
      ...scopedWeekly('seven_day_fable', 96), resetsAt: iso(stage.validUntil),
    });
  });
  t3Fixture(t)(evidence.payloads);
  assert.equal((await check(evidence)).action, 'verified');
  evidence.owner.council.judges.validUntil += 1;
  assert.equal((await check(evidence)).action, 'held');
});

test('full Council still needs exact independent evidence and identical bindings', async t => {
  const install = t3Fixture(t);
  const evidence = fullPanelWithReadAge(10);
  const stage = evidence.owner.council.proposals;
  assert.equal(stage.g.familyEvidence.claude, null);
  delete stage.g.familyEvidence.claude;
  install(evidence.payloads);
  assert.equal((await check(evidence)).action, 'held');

  const forged = fixture({ reduced: false });
  const clean = forged.owner.council.judges;
  clean.g.familyEvidence.openai.validUntil = iso(clean.validUntil + 100);
  install(forged.payloads);
  assert.equal((await check(forged)).action, 'held');

  const altered = fixture({ reduced: false, claudeFallback: fableClosed });
  updateCouncilStages(altered, stage => stage.accounts.push(structuredClone(claudeRow(stage.accounts))));
  for (const group of ['proposals', 'judges']) {
    const stage = altered.owner.council[group];
    const otherAccounts = structuredClone(stage.accounts);
    claudeRow(otherAccounts).usageLimits.windows.push(scopedWeekly('seven_day_fable', 96));
    stage.g = finalizeQuota(launchProbe(stage, stage.checkedAt, otherAccounts), null, stage.holds);
    assert.equal(councilPick(stage)[group][0].fallback.reason, fableClosed);
  }
  install(altered.payloads);
  assert.equal((await check(altered)).action, 'held');
});

test('full Council keeps effective cache and manual hold vetoes', async t => {
  const install = t3Fixture(t);
  const cached = fullPanelWithReadAge(10);
  const stage = cached.owner.council.judges;
  stage.g = cachedVeto(stage);
  assert.equal(councilPick(stage).action, 'held');
  install(cached.payloads);
  assert.equal((await check(cached)).action, 'held');

  const held = fullPanelWithReadAge(10);
  updateCouncilStages(held, stage => { stage.holds.claude = iso(stage.validUntil + 1_000); });
  assert.equal(councilPick(held.owner.council.proposals).action, 'held');
  install(held.payloads);
  assert.equal((await check(held)).action, 'held');
});

function cachedCouncilUsage(now, reduced) {
  const checkedAt = iso(now - 10);
  const resetsAt = iso(now + 3_600_000);
  return [
    { accounts: [DRIVERS.claude, DRIVERS.openai].map(driver => ({
      id: `subscription-${driver}`, driver, usageLimits: { checkedAt, windows: [
        { id: 'seven_day', kind: 'weekly', usedPercent: 45, windowDurationMins: 10080, resetsAt },
        { id: 'five_hour', kind: 'session', usedPercent: 30, windowDurationMins: 300, resetsAt },
      ] },
    })) },
    { kind: 'antigravity', checkedAt, buckets: [['weekly', reduced ? .04 : .55], ['5h', .7]]
      .map(([window, remaining_fraction]) => ({ id: 'neon', window, remaining_fraction, reset_time: resetsAt })) },
  ];
}

async function observeCouncilCache(t, evidence, groups, offset, reduced = false) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-recovery-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const group of groups) {
    const stage = evidence.owner.council[group];
    const now = stage.checkedAt;
    const cachePath = join(dir, `${group}.json`);
    const usage = cachedCouncilUsage(now, reduced);
    // Interleave with a separate publisher before this selection finishes gathering.
    const raw = await probeQuota({ now, usage, cachePath });
    await gather({ now: now + offset, usage: cachedCouncilUsage(now + offset, reduced), cachePath });
    stage.g = await gather({ now, usage, cachePath });
    stage.accounts = raw.accounts;
    stage.inventory = raw.inventoryUpdate;
    stage.holds = stage.g.holds;
    assert.ok(Object.values(finalizeQuota(raw, null, stage.holds).familyEvidence).every(Boolean));
    assert.ok(Object.values(stage.g.familyEvidence).every(value => offset > 0 ? value === null : value !== null));
  }
}

for (const [label, groups, offset] of [
  ['a later probe during both stages', ['proposals', 'judges'], 1_500],
  ['a later probe during judging only', ['judges'], 1_500],
  ['an earlier probe', ['proposals', 'judges'], -1_500],
]) {
  test(`replays a full Council with ${label}`, async t => {
    const evidence = fixture({ reduced: false });
    await observeCouncilCache(t, evidence, groups, offset);
    for (const group of groups) {
      const picked = councilPick(evidence.owner.council[group]);
      assert.equal(picked.action, 'pick');
      assert.deepEqual(picked.roster.labs, LABS);
    }
    const install = t3Fixture(t);
    install(evidence.payloads);
    assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
  });
}

test('concurrent cache does not relax expiry, source freshness or reduced roster checks', async t => {
  const install = t3Fixture(t);
  const evidence = fixture({ reduced: false });
  await observeCouncilCache(t, evidence, ['proposals'], 1_500);
  const stage = evidence.owner.council.proposals;
  const claude = claudeRow(stage.accounts);
  install(evidence.payloads);
  const until = stage.validUntil;
  stage.validUntil = stage.checkedAt + freshTtlFor(DRIVERS.claude);
  assert.equal((await check(evidence)).action, 'held');
  stage.validUntil = until;
  const checkedAt = claude.usageLimits.checkedAt;
  claude.usageLimits.checkedAt = iso(stage.checkedAt - freshTtlFor(DRIVERS.claude) - 1);
  assert.equal((await check(evidence)).action, 'held');
  claude.usageLimits.checkedAt = checkedAt;
  claude.usageLimits.windows[1].resetsAt = '2027-01-01 10:30:00Z';
  assert.equal((await check(evidence)).action, 'held', 'a parseable but invalid reset format');

  const reduced = fixture();
  await observeCouncilCache(t, reduced, ['proposals', 'judges'], 1_500, true);
  const reducedStage = reduced.owner.council.proposals;
  const raw = finalizeQuota(launchProbe(reducedStage), null, reducedStage.holds);
  assert.equal(councilPick({ ...reducedStage, g: raw }).roster.omittedLab, 'google');
  assert.equal(councilPick(reducedStage).action, 'held');
  install(reduced.payloads);
  assert.equal((await check(reduced)).action, 'held');
});

test('recorded null cannot override a different raw roster or a different effective binding', async t => {
  const install = t3Fixture(t);
  const evidence = fixture({ reduced: false });
  await observeCouncilCache(t, evidence, ['proposals'], 1_500);
  const proposals = evidence.owner.council.proposals;
  proposals.accounts.find(account => account.driver === DRIVERS.google).usageLimits.windows[0].usedPercent = 96;
  const raw = finalizeQuota(launchProbe(proposals), null, proposals.holds);
  assert.equal(councilPick({ ...proposals, g: raw }).roster.omittedLab, 'google');
  assert.equal(councilPick(proposals).action, 'pick');
  install(evidence.payloads);
  assert.equal((await check(evidence)).action, 'held');

  const different = fixture({ reduced: false, claudeFallback: fableClosed });
  for (const group of ['proposals', 'judges']) {
    const stage = different.owner.council[group];
    const original = structuredClone(stage.accounts);
    claudeRow(original).usageLimits.windows.push(scopedWeekly('seven_day_fable', 96));
    stage.g = finalizeQuota(launchProbe(stage, stage.checkedAt, original), null, stage.holds);
    assert.equal(stage.g.familyEvidence.claude, null);
    assert.equal(councilPick(stage)[group][0].fallback.reason, fableClosed);
  }
  install(different.payloads);
  assert.equal((await check(different)).action, 'held');
});

for (const group of ['proposals', 'judges']) {
  test(`full Council can replay an elapsed session reset during ${group} within its future deadline`, async t => {
    const evidence = fixture({ reduced: false });
    const stage = evidence.owner.council[group];
    const [weekly, session] = claudeRow(stage.accounts).usageLimits.windows;
    session.resetsAt = iso(stage.checkedAt - 5);
    weekly.resetsAt = iso(stage.validUntil);
    stage.g = finalizeQuota(launchProbe(stage), null, stage.holds);
    assert.equal(stage.g.familyEvidence.claude, null);
    assert.equal(councilPick(stage).action, 'pick');
    const install = t3Fixture(t);
    install(evidence.payloads);
    assert.equal((await check(evidence)).action, 'verified');
    stage.validUntil += 1;
    assert.equal((await check(evidence)).action, 'held');

    const reduced = fixture();
    const reducedStage = reduced.owner.council[group];
    claudeRow(reducedStage.accounts).usageLimits.windows[1].resetsAt = iso(reducedStage.checkedAt - 5);
    reducedStage.g = finalizeQuota(launchProbe(reducedStage), null, reducedStage.holds);
    assert.equal(councilPick(reducedStage).action, 'held');
    install(reduced.payloads);
    assert.equal((await check(reduced)).action, 'held');
  });
}

function priorReply(evidence, attempt) {
  return evidence.payloads[attempt.threadId].messages.at(-1);
}

function setReviewLane(evidence, attempt, lane) {
  const reply = priorReply(evidence, attempt);
  reply.text = reply.text.replace(`lane=${attempt.formalReview.lane}`, `lane=${lane}`);
  attempt.markerReplies.at(-1).text = reply.text;
  attempt.formalReview.lane = lane;
}

function setHistoryLane(evidence, lane) {
  for (const round of evidence.owner.rounds) {
    round.lane = lane;
    for (const attempt of round.attempts) {
      attempt.dispatchedLane = lane;
      setReviewLane(evidence, attempt, lane);
    }
  }
}

test('replays different observed verdict lanes in one dispatched round', async t => {
  const evidence = fixture();
  setReviewLane(evidence, evidence.owner.rounds[1].attempts[0], 'normal');
  t3Fixture(t)(evidence.payloads);
  assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
});

test('holds a weaker invocation after a sensitive dispatch or observed verdict', async t => {
  const install = t3Fixture(t);
  const evidence = fixture({ security: false });
  setHistoryLane(evidence, 'normal');
  install(evidence.payloads);
  assert.equal((await check(evidence)).action, 'verified');
  const [attempt] = evidence.owner.rounds[1].attempts;
  attempt.dispatchedLane = 'sensitive';
  assert.equal((await check(evidence)).action, 'held');
  attempt.dispatchedLane = 'normal';
  setReviewLane(evidence, attempt, 'sensitive');
  install(evidence.payloads);
  assert.equal((await check(evidence)).action, 'held');
});

test('resumed history requires every exact marker and a sourced resolution for earlier dissent', async t => {
  const install = t3Fixture(t);
  const evidence = fixture();
  const [attempt] = evidence.owner.rounds[2].attempts;
  const final = priorReply(evidence, attempt);
  const earlier = { ...final, runId: attempt.runs[0].runId, text: final.text.replace('APPROVE', 'REQUEST_CHANGES') };
  evidence.payloads[attempt.threadId].messages.splice(-1, 0, earlier);
  evidence.payloads[attempt.threadId].thread.itemCount += 1;
  install(evidence.payloads);
  assert.equal((await check(evidence)).action, 'held', 'cannot omit the earlier reply');
  const marker = { runId: earlier.runId, text: earlier.text };
  attempt.markerReplies.unshift(marker);
  assert.equal((await check(evidence)).action, 'held', 'later approval cannot settle earlier dissent by itself');
  marker.resolution = { at: attempt.endedAt, sourceRef: 't3:resolved-earlier-finding' };
  assert.equal((await check(evidence)).action, 'verified');
  marker.text += ' ';
  assert.equal((await check(evidence)).action, 'held', 'exact raw reply');
  marker.text = earlier.text;
  attempt.request += ' ';
  assert.equal((await check(evidence)).action, 'held', 'exact delegated request');
  attempt.request = attempt.request.trimEnd();
  marker.text = earlier.text = earlier.text.replace('REQUEST_CHANGES', 'APPROVE');
  delete marker.resolution;
  install(evidence.payloads);
  assert.equal((await check(evidence)).action, 'held', 'a superseded approval also needs a disposition');
});

const malformedReplies = [
  text => `A preamble before the verdict.\n${text}`,
  text => `${text}\nThis repeats the Axstack-Review: marker.`,
  text => `Here is the recorded marker inline: ${text}`,
];

function setNonVerdict(evidence, attempt, outcome, malformed = malformedReplies[0]) {
  const reply = priorReply(evidence, attempt);
  attempt.formalReview = null;
  attempt.noReviewRef = 't3:terminal-disposition';
  if (outcome === 'malformed') {
    reply.text = malformed(reply.text);
    attempt.markerReplies = [{ runId: reply.runId, text: reply.text,
      resolution: { at: attempt.endedAt, sourceRef: 't3:malformed-disposition' } }];
    return;
  }
  attempt.markerReplies = [];
  if (outcome === 'interrupted') {
    attempt.runs.at(-1).status = 'interrupted';
    const payload = evidence.payloads[attempt.threadId];
    payload.thread.status = 'interrupted';
    payload.messages.pop();
    return;
  }
  reply.text = 'Review ended without a formal verdict.';
}

test('reconciles resolved malformed replies without treating them as formal verdicts', async t => {
  const install = t3Fixture(t);
  for (const malformed of malformedReplies) {
    const evidence = fixture();
    const [attempt] = evidence.owner.rounds[1].attempts;
    setNonVerdict(evidence, attempt, 'malformed', malformed);
    install(evidence.payloads);
    assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
    attempt.formalReview = { verdict: 'APPROVE', lane: 'sensitive' };
    assert.equal((await check(evidence)).action, 'held');
    attempt.formalReview = null;
    attempt.markerReplies[0].resolution.at = attempt.launchedAt - 1;
    assert.equal((await check(evidence)).action, 'held');
  }
});

function peerStandIn(outcome) {
  const evidence = fixture();
  const { invocation, owner, payloads } = evidence;
  for (const scope of [invocation, owner.invocation, owner.council]) scope.purpose = 'peer';
  const round = owner.rounds[1];
  const [refused, partner] = round.attempts;
  const [substitute] = priorRound(2, origin + 1_200, payloads, [['astra', 1]], 2).attempts;
  round.attempts.push(substitute);
  for (const item of owner.rounds) for (const attempt of item.attempts) attempt.purpose = 'peer';

  setNonVerdict(evidence, refused, outcome);
  const partnerRun = partner.runs[0];
  const standIn = {
    taskId: substitute.taskId,
    partnerTaskId: partner.taskId,
    trigger: { taskId: refused.taskId, runId: refused.runs.at(-1).runId,
      kind: outcome === 'malformed' ? 'flag' : 'refusal', at: refused.endedAt + 2,
      sourceRef: 't3:provider-event', evidence: 'Provider identified this review as declined or flagged.' },
    securityChecks: [{ runId: partnerRun.runId, at: partnerRun.startedAt + 1, check: 'reviewed access boundaries',
      result: 'checked every protected operation against the authorization tests', sourceRef: 't3:security-check-output' }],
  };
  round.standIn = standIn;
  return { evidence, round, standIn, refused, partner, substitute };
}

for (const outcome of ['malformed', 'interrupted', 'missing']) {
  test(`historical peer stand-in with ${outcome} outcome requires separate refusal or flag`, async t => {
    const install = t3Fixture(t);
    const { evidence, standIn, refused } = peerStandIn(outcome);
    install(evidence.payloads);
    assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
    const trigger = standIn.trigger;
    delete standIn.trigger;
    assert.equal((await check(evidence)).action, 'held', 'an outcome alone grants no stand-in');
    standIn.trigger = { ...trigger, sourceRef: refused.noReviewRef };
    assert.equal((await check(evidence)).action, 'held', 'a generic disposition is not separate evidence');
  });
}

test('peer stand-in needs a preceding same-target refusal, two independent bindings and security work', async t => {
  const install = t3Fixture(t);
  const controls = [
    ({ evidence, round }) => {
      for (const scope of [evidence.invocation, evidence.owner.invocation, evidence.owner.council]) scope.purpose = 'own';
      for (const item of evidence.owner.rounds) for (const attempt of item.attempts) attempt.purpose = 'own';
      assert.equal(round.standIn.taskId, round.attempts.at(-1).taskId);
    },
    ({ round, substitute }) => { round.excludeLabs = [substitute.lab]; },
    ({ round, partner }) => { round.excludeLabs = [partner.lab]; },
    ({ round, refused }) => { round.excludeLabs = [refused.lab]; },
    ({ standIn, substitute }) => { standIn.trigger.at = substitute.launchedAt + 1; },
    ({ evidence, standIn }) => { standIn.trigger.taskId = evidence.owner.rounds[0].attempts[0].taskId; },
    ({ standIn, partner }) => { standIn.trigger.runId = partner.runs[0].runId; },
    ({ standIn }) => { standIn.securityChecks = []; },
    ({ standIn }) => { standIn.securityChecks[0] = { lane: 'sensitive' }; },
    ({ standIn, substitute }) => { standIn.securityChecks[0].runId = substitute.runs[0].runId; },
    ({ standIn, substitute }) => { standIn.partnerTaskId = substitute.taskId; },
    ({ evidence, round }) => {
      const [available] = priorRound(2, origin + 1_160, evidence.payloads, [['neon', 1]], 3).attempts;
      available.purpose = 'peer';
      round.attempts.splice(-1, 0, available);
    },
    ({ evidence, refused }) => {
      refused.request += '\nDifferent delegated review scope.';
      evidence.payloads[refused.threadId].messages[0].text += '\nDifferent delegated review scope.';
    },
  ];
  for (const change of controls) {
    const replay = peerStandIn('missing');
    change(replay);
    install(replay.evidence.payloads);
    assert.equal((await check(replay.evidence)).action, 'held', String(change));
  }
});

test('authenticates historical follow-ups and requires disposition without verdict credit', async t => {
  const evidence = fixture();
  const [attempt] = evidence.owner.rounds[2].attempts;
  const payload = evidence.payloads[attempt.threadId];
  const final = priorReply(evidence, attempt);
  const early = { ...final, runId: attempt.runs[0].runId, text: final.text.replace('APPROVE', 'REQUEST_CHANGES') };
  const followUp = { runId: attempt.runs[1].runId, text: 'Continue the review.' };
  payload.messages.splice(1, 0, early, { ...payload.messages[0], ...followUp });
  payload.thread.itemCount += 2;
  const resolution = { at: attempt.endedAt, sourceRef: 't3:resolved-invalidated-replies' };
  const earlyMarker = { runId: early.runId, text: early.text, resolution };
  attempt.markerReplies[0].resolution = resolution;
  attempt.markerReplies.unshift(earlyMarker);
  attempt.formalReview = null;
  attempt.noReviewRef = 't3:follow-up-invalidated-the-review';
  t3Fixture(t)(evidence.payloads);
  assert.equal((await check(evidence)).action, 'held', 'unrecorded follow-up');
  attempt.followUpRequests = [followUp];
  assert.equal((await check(evidence)).action, 'verified');
  followUp.text += ' ';
  assert.equal((await check(evidence)).action, 'held', 'changed follow-up');
  followUp.text = followUp.text.trimEnd();
  attempt.formalReview = { verdict: 'APPROVE', lane: 'sensitive' };
  assert.equal((await check(evidence)).action, 'held', 'invalidated approval');
  attempt.formalReview = null;
  delete earlyMarker.resolution;
  assert.equal((await check(evidence)).action, 'held', 'unresolved earlier dissent');
});

test('wrong-target markers stay without credit and retain their observed lane', async t => {
  const evidence = fixture();
  setHistoryLane(evidence, 'normal');
  const [attempt] = evidence.owner.rounds[1].attempts;
  const reply = priorReply(evidence, attempt);
  reply.text = reply.text.replace('lane=normal', 'lane=sensitive').replace(/digest=./, 'digest=0');
  attempt.markerReplies[0] = { runId: reply.runId, text: reply.text,
    resolution: { at: attempt.endedAt, sourceRef: 't3:resolved-wrong-target' } };
  attempt.formalReview = null;
  attempt.noReviewRef = 't3:wrong-review-target';
  t3Fixture(t)(evidence.payloads);
  assert.equal((await check(evidence)).action, 'verified');
  for (const scope of [evidence.invocation, evidence.owner.invocation, evidence.owner.council]) scope.security = false;
  assert.equal((await check(evidence)).action, 'held', 'malformed sensitive lane cannot be downgraded');
});

test('current INCOMPLETE verdict needs a dated and sourced resolution', async t => {
  const evidence = fixture();
  const [attempt] = evidence.owner.rounds[1].attempts;
  const reply = priorReply(evidence, attempt);
  attempt.markerReplies[0].text = reply.text = reply.text.replace('APPROVE', 'INCOMPLETE');
  attempt.formalReview.verdict = 'INCOMPLETE';
  t3Fixture(t)(evidence.payloads);
  assert.equal((await check(evidence)).action, 'held');
  attempt.markerReplies[0].resolution = { at: attempt.endedAt, sourceRef: 't3:resolved-incomplete-review' };
  assert.equal((await check(evidence)).action, 'verified');
});

function releaseHistory(round, reduced, operation, reducedCouncil = reduced) {
  const evidence = fixture({ round: 4, reduced: reducedCouncil, operation });
  const { invocation, owner, payloads } = evidence;
  const writers = ['sol', 'neon'].map(key => ({ runId: `writer:${key}`, model: modelSpec(key).model, action: 'write' }));
  const materials = (ref, digit) => ({ ref, sha256: String(digit).repeat(64) });
  const candidate = n => ({ ...location, purpose: 'release', reviewId: `release:${n}`,
    source: { repo: 'example/axstack', commit: 'a'.repeat(40) }, artifact: materials('artifact.tgz', n),
    target: 'stable', proof: materials('proof', 7), rollback: materials('rollback', 8),
    notBefore: origin, notAfter: origin + 9_000, writerHistory: writers.slice(0, n >= 3 ? 2 : 1) });
  const target = candidate(round);
  const input = launchEvidence(invocation.requestedAt, reduced);
  const plan = planReleaseRecovery(target, { ...input, now: invocation.requestedAt });
  assert.equal(plan.action, 'pick');
  assert.equal(plan.reduced, reduced);
  const selection = { lab: plan.lab, target: plan.target, reduced: plan.reduced,
    ...(operation !== 'reviewer' && { launch: 'subagent', task: 'other' }),
    ...(operation === 'named-launch' && { model: plan.target.model }) };
  Object.assign(invocation, { purpose: 'release', round, target, selection, writerLabs: releasePacket(target).authors });
  owner.invocation = structuredClone(invocation);
  owner.unresolvedObjections = [];
  owner.council.purpose = 'release';
  owner.rounds = Array.from({ length: round - 1 }, (_, index) => {
    const n = index + 1;
    const start = origin + (n < 4 ? n * 500 : 6_000 + (n - 3) * 300);
    const attempt = priorRound(n, start, payloads, [['opus', n === 2 ? 2 : 1]]).attempts[0];
    const expected = candidate(n);
    const packet = releasePacket(expected);
    attempt.purpose = 'release';
    attempt.request = packet.request;
    delete attempt.formalReview;
    delete attempt.markerReplies;
    attempt.resolution = { at: attempt.endedAt, sourceRef: `t3:release-disposition:${n}` };
    const payload = payloads[attempt.threadId];
    payload.messages[0].text = `Act as the review sub-agent for this task.\n\n${attempt.request}`;
    const final = payload.messages.at(-1);
    final.text = JSON.stringify({ decision: 'approve', findings: [], summary: 'Reviewed the earlier candidate.' });
    if (n === 2) {
      const earlier = { ...final, runId: attempt.runs[0].runId, text: 'Rollback proof needs clarification.' };
      const followUp = { runId: final.runId, text: 'Please continue with the revised evidence.' };
      payload.messages.splice(1, 0, earlier, { ...payload.messages[0], ...followUp });
      payload.thread.itemCount += 2;
      attempt.followUpRequests = [followUp];
      attempt.runs.at(-1).status = payload.thread.status = 'interrupted';
    }
    attempt.replies = payload.messages.filter(message => message.role === 'assistant')
      .map(({ runId, text }) => ({ runId, text, resolution: attempt.resolution }));
    if (n === 1) {
      delete payloads[attempt.threadId];
      Object.assign(attempt, { threadId: null, runs: [], replies: [] });
    }
    return { round: n, target: expected, lane: 'sensitive', writerLabs: packet.authors, excludeLabs: [], attempts: [attempt] };
  });
  return { ...evidence, input, plan };
}

function releaseConsumer(evidence) {
  const { invocation, owner, record, input } = evidence;
  const { operation, writerLabs, requestedAt, selection } = invocation;
  const work = structuredClone(invocation);
  work.requestId = owner.invocation.requestId = `task:release-consumer:${invocation.round}`;
  const calls = [];
  const options = {
    read: () => {
      calls.push('read');
      return { ...input, loaded: { settings: input.settings }, now: requestedAt };
    },
    releaseReview: ({ selection }) => {
      calls.push('preflight');
      assert.equal(selection.g, input.g);
      return invocation.target;
    },
    recovery: { work, record, reconcileOwner: actual => { calls.push(actual); return owner; } },
  };
  const argv = ['--role', 'axstack-reviewer', '--purpose', 'release', ...roundFlags(invocation.round),
    '--usage-file', 'fixture', '--now', iso(requestedAt), ...writerLabs.flatMap(lab => ['--author-lab', lab])];
  if (selection.pin) argv.push('--lab', selection.pin);
  if (operation !== 'reviewer') argv.push(...launchArgs);
  if (operation === 'named-launch') argv.push('--user-model', selection.model);
  const run = (args = argv, context = options) => operation === 'reviewer'
    ? dispatch(parseArgs(args), context) : planLaunch(args, context);
  return { argv, options, calls, run };
}

for (const [round, reduced, operation] of [[4, false, 'reviewer'], [5, true, 'launch'], [6, false, 'named-launch']]) {
  test(`binds verified release recovery at round ${round} through ${operation}`, async t => {
    const evidence = releaseHistory(round, reduced, operation, !reduced);
    if (operation === 'reviewer') {
      evidence.invocation.selection.pin = evidence.owner.invocation.selection.pin = 'claude';
      evidence.invocation.selection.onlyLab = evidence.owner.invocation.selection.onlyLab = 'claude';
    }
    t3Fixture(t)(evidence.payloads);
    const { argv, options, calls, run } = releaseConsumer(evidence);
    if (operation === 'reviewer') options.onlyLab = 'claude';
    if (operation === 'named-launch') {
      const { recovery } = options;
      const changed = () => ({ ...evidence.invocation.target, artifact: { ref: 'changed.tgz', sha256: 'c'.repeat(64) } });
      for (const [args, context] of [
        [[...argv.slice(0, -1), modelSpec('neon').model], options],
        [argv, { ...options, releaseReview: changed }],
        [argv, { ...options, read: () => ({ ...options.read(), now: evidence.plan.validUntil }) }],
        [argv, { ...options, read: () => ({ ...options.read(), capabilities: { providers: [] } }) }],
      ]) {
        const answer = await run(args, context);
        assert.equal(answer.code, 2);
        assert.equal(answer.result.delegateArgs, undefined);
      }
      assert.equal(calls.some(call => typeof call === 'object'), false, 'preflight holds skip recovery');
      evidence.owner.unresolvedObjections.push('Earlier PR objection');
      assert.equal((await run()).code, 2, 'cross-purpose dissent');
      evidence.owner.unresolvedObjections.pop();
      const target = changed();
      assert.equal((await run(argv, { ...options, releaseReview: () => target,
        recovery: { ...recovery, work: { ...recovery.work, target } } })).code, 2, 'changed candidate needs fresh owner reconciliation');
      const live = argv.filter((flag, index) => flag !== '--now' && argv[index - 1] !== '--now');
      const currentTime = t.mock.method(Date, 'now', () => evidence.invocation.requestedAt);
      try {
        const expired = await run(live, { ...options, recovery: { ...recovery, reconcileOwner: actual => {
          const owner = recovery.reconcileOwner(actual);
          currentTime.mock.mockImplementation(() => evidence.plan.validUntil);
          return owner;
        } } });
        assert.equal(expired.code, 2);
        assert.match(expired.result.reason, /window expired/);
      } finally {
        currentTime.mock.restore();
      }
      calls.length = 0;
    }
    const answer = await run();
    assert.equal(answer.code, 0, answer.result.reason);
    assert.equal(answer.result.round, round);
    assert.equal(answer.result.grantsAuthority, false);
    assert.deepEqual(answer.result.releaseReview, evidence.plan);
    assert.equal(answer.result.delegateArgs.task, evidence.plan.request);
    assert.equal(typeof answer.verifyReleaseReview, reduced ? 'function' : 'undefined');
    assert.deepEqual(calls, ['read', 'preflight', evidence.owner.invocation]);
    assert.equal((await run()).code, 2, 'second consumption');
    assert.equal(calls.filter(call => typeof call === 'object').length, 1);
    const bare = await run(argv, { ...options, recovery: undefined, read: () => assert.fail('quota read on bare flag') });
    assert.equal(bare.code, 2);
    assert.equal(bare.result.delegateArgs, undefined);
  });
}

for (const [round, reduced, operation] of [[4, false, 'reviewer'], [5, true, 'launch'], [6, false, 'named-launch']]) {
  test(`reconciles independent release history at round ${round} through ${operation}`, async t => {
    const evidence = releaseHistory(round, reduced, operation);
    t3Fixture(t)(evidence.payloads);
    assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
  });
}

test('a clean reply on the same release packet supplies history without authority', async t => {
  const evidence = releaseHistory(4, false, 'reviewer');
  const prior = evidence.owner.rounds.at(-1);
  const [attempt] = prior.attempts;
  prior.target = evidence.invocation.target;
  attempt.request = releasePacket(prior.target).request;
  evidence.payloads[attempt.threadId].messages[0].text = `Act as the review sub-agent for this task.\n\n${attempt.request}`;
  delete attempt.resolution;
  delete attempt.replies[0].resolution;
  t3Fixture(t)(evidence.payloads);
  assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
  prior.target = { ...prior.target, notAfter: origin + 2_500 };
  attempt.replies[0].resolution = attempt.resolution = { at: attempt.endedAt, sourceRef: 't3:review-window-renewed' };
  assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
  delete attempt.resolution;
  assert.equal((await check(evidence)).action, 'held', 'the prior window supplies no current verdict');
  prior.target = evidence.invocation.target;
  bindHistorical(evidence, attempt, modelSpec('opus').model, 'medium');
  assert.equal((await check(evidence)).action, 'held', 'the mislaunched reviewer cannot supply release approval');
  attempt.resolution = attempt.replies[0].resolution;
  assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
});

test('holds release recovery on missing attempts, altered bindings or unresolved history', async t => {
  const install = t3Fixture(t);
  for (const edit of [
    e => e.owner.rounds.shift(),
    e => delete e.owner.rounds[0].attempts[0].resolution,
    e => delete e.owner.rounds[1].attempts[0].replies[0].resolution,
    e => delete e.owner.rounds[2].attempts[0].replies[0].resolution,
    e => e.owner.rounds[1].attempts[0].replies.reverse(),
    e => e.owner.rounds[1].attempts[0].followUpRequests = [],
    e => e.owner.rounds[2].target.rollback.ref = 'Other rollback',
    e => e.owner.rounds[2].writerLabs.pop(),
    e => e.owner.unresolvedObjections.push('Outstanding objection from earlier PR work'),
    e => e.invocation.selection.model = modelSpec('neon').model,
    e => { for (const scope of [e.invocation, e.owner.invocation]) scope.operation = 'standard-race'; },
    e => { for (const scope of [e.invocation, e.owner.invocation]) scope.selection.onlyLab = 'neon'; },
    e => {
      for (const scope of [e.invocation, e.owner.invocation]) scope.target.writerHistory[0].runId = 'writer:unrelated';
    },
    e => { for (const { target, requestedAt } of [e.invocation, e.owner.invocation]) target.notAfter = requestedAt; },
  ]) {
    const evidence = releaseHistory(6, false, 'named-launch');
    edit(evidence);
    install(evidence.payloads);
    assert.equal((await check(evidence)).action, 'held', String(edit));
  }
});

const historicalFixture = purpose => purpose === 'release' ? releaseHistory(6, false, 'reviewer') : fixture();
const allReplies = attempt => attempt.replies ?? attempt.markerReplies;

function bindHistorical(evidence, attempt, model, effort) {
  attempt.model = evidence.payloads[attempt.threadId].thread.model = model;
  const [key] = Object.keys(attempt.options);
  attempt.options = { [key]: effort };
  for (const run of attempt.runs) Object.assign(run, { model, options: attempt.options, executedModel: `${model}-${effort}` });
  attempt.noReviewRef = 't3:recorded-ineligible-binding';
  for (const reply of allReplies(attempt)) reply.resolution = { at: attempt.endedAt, sourceRef: 't3:resolved-ineligible-review' };
}

for (const purpose of ['own', 'release']) {
  test(`${purpose} history records retired and mislaunched reviewers without credit`, async t => {
    const install = t3Fixture(t);
    for (const [model, effort] of [['claude-opus-5-5', 'high'], ['claude-opus-5-6', 'medium']]) {
      const evidence = historicalFixture(purpose);
      const attempt = evidence.owner.rounds[1].attempts.at(-1);
      const payload = evidence.payloads[attempt.threadId];
      bindHistorical(evidence, attempt, model, effort);
      const reply = allReplies(attempt).at(-1);
      install(evidence.payloads);
      assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
      attempt.options = { ...attempt.options, serviceTier: 'default', sandboxed: true };
      assert.equal((await check(evidence)).action, 'held', 'attempt-only options');
      for (const run of attempt.runs) run.options = { ...attempt.options };
      assert.equal((await check(evidence)).action, 'verified', 'matching non-effort options');
      attempt.runs[0].options.serviceTier = 'standard';
      assert.equal((await check(evidence)).action, 'held', 'run-only option drift');
      attempt.runs[0].options.serviceTier = 'default';
      for (const binding of [attempt, ...attempt.runs]) binding.options.reasoningEffort = 'high';
      assert.equal((await check(evidence)).action, 'held', 'duplicate effort aliases');
      for (const binding of [attempt, ...attempt.runs]) delete binding.options.reasoningEffort;
      for (const binding of [attempt, ...attempt.runs]) binding.options.sandboxed = {};
      assert.equal((await check(evidence)).action, 'held', 'malformed option values');
      for (const binding of [attempt, ...attempt.runs]) binding.options.sandboxed = true;
      if (attempt.formalReview) {
        const { noReviewRef, formalReview } = attempt;
        delete attempt.noReviewRef;
        assert.equal((await check(evidence)).action, 'held', 'formal approval does not grant credit');
        attempt.noReviewRef = noReviewRef;
        formalReview.verdict = 'REQUEST_CHANGES';
        assert.equal((await check(evidence)).action, 'held', 'rewritten historical verdict');
        formalReview.verdict = 'APPROVE';
      }
      delete reply.resolution;
      assert.equal((await check(evidence)).action, 'held', 'missing disposition');
      reply.resolution = { at: attempt.endedAt, sourceRef: 't3:resolved-ineligible-review' };
      attempt.runs[0].executedModel = model + '-max';
      assert.equal((await check(evidence)).action, 'held', 'executed effort differs');
      attempt.runs[0].executedModel = model;
      attempt.model = payload.thread.model = 'claude';
      for (const run of attempt.runs) run.model = run.executedModel = 'claude';
      install(evidence.payloads);
      assert.equal((await check(evidence)).action, 'held', 'a family name is not a model');
    }
  });
}

test('a peer stand-in cannot use an ineligible binding or a late verdict', async t => {
  const install = t3Fixture(t);
  for (const key of ['refused', 'partner', 'substitute']) {
    const replay = peerStandIn('missing');
    bindHistorical(replay.evidence, replay[key], replay[key].model, 'medium');
    install(replay.evidence.payloads);
    assert.match((await check(replay.evidence)).errors[0], /peer stand-in lacks/);
  }
  const { evidence, partner, standIn, substitute } = peerStandIn('missing');
  wakeHistorical(evidence, partner, substitute.launchedAt + 100);
  install(evidence.payloads);
  assert.equal((await check(evidence)).action, 'verified', 'the original verdict preceded the replacement');
  const [original, resumed] = partner.runs;
  original.completedAt = substitute.launchedAt + 2;
  standIn.securityChecks[0].at = original.completedAt;
  assert.equal((await check(evidence)).action, 'verified', 'the original partner can finish after replacement');
  Object.assign(standIn.securityChecks[0], { runId: resumed.runId, at: resumed.completedAt });
  assert.equal((await check(evidence)).action, 'held', 'security proof cannot come from a later wake');
  Object.assign(standIn.securityChecks[0], { runId: original.runId, at: original.completedAt });
  evidence.payloads[partner.threadId].messages.at(-2).text = 'Waiting for evidence.';
  partner.markerReplies.shift();
  install(evidence.payloads);
  assert.match((await check(evidence)).errors[0], /peer stand-in lacks/);
});

function wakeHistorical(evidence, attempt, end) {
  const payload = evidence.payloads[attempt.threadId];
  const last = payload.messages.at(-1);
  const resumed = { ...attempt.runs.at(-1), runId: runId(attempt.threadId, attempt.runs.length + 1),
    requestedAt: end - 10, startedAt: end - 9, completedAt: end, status: 'completed' };
  const late = attempt.purpose === 'release' ? JSON.stringify({ decision: 'request-changes',
    findings: ['Recheck rollback.'], summary: 'Rollback needs a fresh check.' })
    : last.text.replace(/\bAPPROVE\b/, 'REQUEST_CHANGES');
  attempt.runs.push(resumed);
  attempt.endedAt = end;
  const resolution = { at: end, sourceRef: 't3:late-dissent-resolved' };
  if (attempt.formalReview) attempt.formalReview.verdict = 'REQUEST_CHANGES';
  else attempt.resolution = resolution;
  const replies = allReplies(attempt);
  for (const reply of replies) reply.resolution = resolution;
  replies.push({ runId: resumed.runId, text: late, resolution });
  Object.assign(payload.thread, { runCount: attempt.runs.length, status: 'completed',
    latestRunId: resumed.runId, updatedAt: iso(end + 1), itemCount: payload.thread.itemCount + 1 });
  payload.messages.push({ ...last, runId: resumed.runId, text: late });
}

for (const purpose of ['own', 'release']) {
  test(`${purpose} history retains later runs through both round and Council cutoffs`, async t => {
    const install = t3Fixture(t);
    for (const index of [1, 2]) {
      const evidence = historicalFixture(purpose);
      const [attempt] = evidence.owner.rounds[index].attempts;
      const cutoff = index === 1 ? evidence.owner.rounds[2].attempts[0].launchedAt : evidence.owner.council.notBefore;
      const first = attempt.runs[0];
      const shift = cutoff - first.completedAt;
      first.completedAt = cutoff;
      for (const run of attempt.runs.slice(1)) {
        run.requestedAt += shift;
        run.startedAt += shift;
        run.completedAt += shift;
      }
      const invokedAt = evidence.invocation.requestedAt;
      wakeHistorical(evidence, attempt, invokedAt);
      if (purpose === 'own' && index === 2) attempt.noReviewRef = 't3:no-verdict-before-close';
      install(evidence.payloads);
      assert.deepEqual(await check(evidence), { action: 'verified', authority: false, errors: [] });
      first.completedAt += 1;
      assert.equal((await check(evidence)).action, 'held', 'initial run exceeded its cutoff');
      first.completedAt = cutoff;
      attempt.endedAt += 1;
      assert.equal((await check(evidence)).action, 'held', 'full lifetime exceeded invocation time');
      attempt.endedAt = invokedAt;
      const last = allReplies(attempt).pop();
      assert.equal((await check(evidence)).action, 'held', 'late reply omitted');
      allReplies(attempt).push(last);
      const { resolution } = last;
      delete last.resolution;
      assert.equal((await check(evidence)).action, 'held', 'late dissent unresolved');
      last.resolution = resolution;
      const [custody] = evidence.owner.custody;
      evidence.owner.custody = [{ ...custody, through: invokedAt - 5 },
        { ...custody, from: invokedAt - 5, through: invokedAt - 4, worktreePath: '/private/transferred', transferRef: 't3:out' },
        { ...custody, from: invokedAt - 4, transferRef: 't3:back' }];
      assert.equal((await check(evidence)).action, 'held', 'late lifetime crossed a custody change');
    }
  });
}

test('PR approval after a failed run earns credit only through the round close', async t => {
  const install = t3Fixture(t);
  for (const index of [1, 2]) {
    for (const offset of [0, 1]) {
      const evidence = fixture();
      const [attempt] = evidence.owner.rounds[index].attempts;
      const cutoff = index === 1 ? evidence.owner.rounds[2].attempts[0].launchedAt : evidence.owner.council.notBefore;
      wakeHistorical(evidence, attempt, cutoff + offset);
      const messages = evidence.payloads[attempt.threadId].messages;
      messages.splice(1, 1);
      evidence.payloads[attempt.threadId].thread.itemCount--;
      attempt.runs.at(-2).status = 'failed';
      attempt.markerReplies.shift();
      const [reply] = attempt.markerReplies;
      reply.text = messages.at(-1).text = reply.text.replace('REQUEST_CHANGES', 'APPROVE');
      attempt.formalReview.verdict = 'APPROVE';
      const { resolution } = reply;
      install(evidence.payloads);
      assert.equal((await check(evidence)).action, offset ? 'held' : 'verified', 'missing in-round verdict needs disposition');
      delete reply.resolution;
      assert.equal((await check(evidence)).action, offset ? 'held' : 'verified');
      attempt.noReviewRef = 't3:failure-before-close';
      assert.equal((await check(evidence)).action, offset ? 'held' : 'verified', 'the late approval itself needs resolution');
      reply.resolution = resolution;
      assert.equal((await check(evidence)).action, 'verified', 'preserves recorded approval and disposition');
      if (offset) {
        attempt.formalReview = null;
        assert.equal((await check(evidence)).action, 'verified', 'late approval metadata is optional');
      }
    }
  }
});
