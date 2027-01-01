import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EVIDENCE_FORMAT, checkEvidence, seatRules, slices } from '../runtime/allocation/council-evidence.mjs';
import { COUNCIL_RECORD_FORMAT, verifyCouncilRecord } from '../runtime/allocation/council-record.mjs';
import { pick } from '../runtime/allocation/quota-pick.mjs';

const cli = fileURLToPath(new URL('../runtime/allocation/council-evidence.mjs', import.meta.url));
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const runId = (id) => `run:thread:${encodeURIComponent(id)}:ordinal:1`;

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-council-record-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

test('explicit two-seat offline preflight delivers exact UTF-8 reads', (t) => {
  const dir = scratch(t);
  const input = join(dir, 'packet.json');
  const output = join(dir, 'reads.json');
  const packet = `${seatRules}\n${'x'.repeat(1023 - Buffer.byteLength(seatRules) - 1)}🌕\nProposal B`;
  const packetDigest = sha256(packet);
  const proposals = ['thread:proposal:1', 'thread:proposal:2'].map(id => ({ run: runId(id) }));
  writeFileSync(input, JSON.stringify({ packet, packetDigest, proposals }));
  assert.equal(runCli('preflight', input).status, 1);
  assert.equal(runCli('preflight', input, '--seats', '2').status, 1);
  writeFileSync(input, JSON.stringify({ format: 'axstack-council-packet/1', packet, packetDigest, proposals }));
  assert.equal(runCli('preflight', input).status, 1);
  const preflight = runCli('preflight', input, '--seats', '2');
  assert.equal(preflight.status, 0, preflight.stderr);
  assert.equal(preflight.stdout.trim(), packetDigest);
  const reads = [1, 2].map((index) => {
    const result = runCli('slice', input, String(index), '--seats', '2');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  });
  assert.equal(Buffer.byteLength(reads[0].text), 1023);
  assert.equal(reads.map(read => read.text).join(''), packet);
  writeFileSync(output, JSON.stringify(reads));
  assert.equal(runCli('verify', input, output, '--seats', '2').stdout.trim(), packetDigest);
  writeFileSync(output, JSON.stringify(reads.reverse()));
  assert.equal(runCli('verify', input, output, '--seats', '2').status, 1);

  writeFileSync(input, JSON.stringify({ format: EVIDENCE_FORMAT, phase: 'spec', packet, packetDigest, proposals }));
  assert.equal(runCli('preflight', input, '--seats', '2').status, 1);
  writeFileSync(input, JSON.stringify({ packet, packetDigest, proposals: [...proposals, { run: runId('third') }] }));
  assert.equal(runCli('preflight', input).status, 0);
  assert.equal(runCli('preflight', input, '--seats', '2').status, 1);
  writeFileSync(input, JSON.stringify({ format: 'axstack-council-packet/1', packet, packetDigest,
    proposals: [...proposals, { run: runId('third') }] }));
  assert.equal(runCli('preflight', input, '--seats', '2').status, 1);
});

function completedCouncil(count, { phase = 'recovery', budget = false, proposalRole = 'design' } = {}) {
  const pools = { claude: { state: 'ok', fable: { councilOk: false } } };
  const picked = pick({ role: 'axstack-council', phase, budget, pools, tokens: 0 });
  assert.equal(picked.action, 'pick');
  const work = `${budget ? 'budget ' : ''}${phase} Council for project changes, base 123 and round 4`;
  const brief = `${work}\n${seatRules}`;
  const judgeRequest = `Read the anonymous slices in order.\n${seatRules}`;
  const where = { parentThreadId: 'mcp:launch:fixture-parent', projectId: 'fixture-project',
    environmentId: 'fixture-environment', worktreePath: '/private/fixture' };
  const when = Date.parse('2027-01-01T10:00:00.000Z');
  const notBefore = when;
  const notAfter = when + 4_000;
  const cohort = count === 2 ? {
    proposals: { checkedAt: when - 10, validUntil: when + 200 },
    judges: { checkedAt: when + 1_100, validUntil: when + 1_300 },
  } : undefined;
  const plan = { ...where, phase, budget, work, brief, judgeRequest, proposalRole,
    notBefore, notAfter, cohort, proposals: picked.proposals.slice(0, count), judges: picked.judges.slice(0, count) };
  const record = { format: COUNCIL_RECORD_FORMAT, ...where, phase, budget, work, brief, briefDigest: sha256(brief) };
  const activity = { ...where, from: notBefore, through: notAfter, attempts: [], dissent: [] };
  const labels = ['A', 'B', 'C'].slice(0, count);
  const notes = [{ evidence: 'The current rollback lacks a readback.', label: 'A' }];
  const payloads = {};
  function seat(binding, kind, i) {
    const { lab, model, target, fallback } = binding;
    const [option] = Object.entries(target.options);
    const [effortKey, effort] = option;
    const proposal = kind === 'proposal';
    const label = labels[i];
    const threadId = `thread:fixture:${kind}:${i}`;
    const role = proposal ? proposalRole : 'review';
    const requestedAt = when + (proposal ? 100 : 1_200) + i * 10;
    const startedAt = requestedAt + 1;
    const completedAt = requestedAt + 500;
    const request = proposal ? brief : judgeRequest;
    const rank = [label, ...labels.filter(other => other !== label)];
    const output = proposal ? `Approach ${label} checks the effect. ${'🌕'.repeat(260)}`
      : JSON.stringify({ rank, objections: notes, strongestIdea: 'Read the state back.', resolution: 'Require that check.' });
    const reads = proposal ? undefined : slices(record.packet);
    const base = { lab, threadId, runId: runId(threadId), role, startedAt, completedAt };
    activity.attempts.push({ ...where, ...base, kind, taskId: `task:${kind}:${i}`, requestedAt, target,
      executedModel: `${model}-${effort}`, taskExecutedModel: model, options: [{ id: effortKey, value: effort }],
      status: 'completed', isolation: 'shared', reads: structuredClone(reads) });
    if (!proposal) activity.dissent.push({ runId: base.runId, output, status: 'resolved',
      reason: 'The rollback check now asserts the readback.', evidence: ['proof:rollback-readback'] });
    const thread = { ...where, threadId, model, providerInstanceId: target.providerInstanceId,
      createdBy: 'agent', creationSource: 'mcp', relationshipToParent: 'subagent', status: 'completed',
      activeRunId: null, pendingRequestCount: 0, latestRunId: base.runId, runCount: 1, itemCount: 2,
      createdAt: new Date(requestedAt).toISOString(), updatedAt: new Date(completedAt + 1).toISOString(),
      settled: false, settledAt: null };
    const message = { createdBy: 'agent', runId: base.runId };
    payloads[threadId] = { thread, error: null, messages: [
      { ...message, role: 'user', creationSource: 'mcp', senderThreadId: where.parentThreadId,
        text: `Act as the ${role} sub-agent for this task.\n\n${request}` },
      { ...message, role: 'assistant', creationSource: 'provider', senderThreadId: null, text: output },
    ] };
    return { ...base, model, providerInstanceId: target.providerInstanceId, effort, fallback, request, output,
      outputDigest: sha256(output), ...(proposal ? { label } : { reads }) };
  }
  record.proposals = plan.proposals.map((binding, i) => seat(binding, 'proposal', i));
  record.packet = [brief, ...record.proposals.map(p => `Proposal ${p.label}\n${p.output}`)].join('\n\n');
  record.packetDigest = sha256(record.packet);
  record.judges = plan.judges.map((binding, i) => seat(binding, 'judge', i));
  return { record, plan, activity, payloads };
}

function stubT3(t) {
  const dir = scratch(t);
  const oldPath = process.env.PATH;
  writeFileSync(join(dir, 't3'), `#!/bin/sh
test "$#" = 6 && test "$1" = thread && test "$2" = show &&
test "$4" = --messages && test "$5" = 1000 && test "$6" = --json || exit 91
exec /bin/cat "$COUNCIL_RECORD_T3/$3.json"
`, { mode: 0o700 });
  process.env.PATH = `${dir}:${oldPath}`;
  process.env.COUNCIL_RECORD_T3 = dir;
  t.after(() => {
    process.env.PATH = oldPath;
    delete process.env.COUNCIL_RECORD_T3;
  });
  return payloads => {
    for (const [thread, payload] of Object.entries(payloads)) {
      writeFileSync(join(dir, `${thread}.json`), JSON.stringify(payload));
    }
  };
}

test('completed two- and three-family Councils confirm exact bindings and exclude self ranks', (t) => {
  const publish = stubT3(t);
  for (const [count, points] of [[2, { A: 1, B: 1 }], [3, { A: 2, B: 1, C: 0 }]]) {
    const { plan, record, activity, payloads } = completedCouncil(count);
    publish(payloads);
    assert.deepEqual(verifyCouncilRecord(record, plan, activity),
      { action: 'verified', authority: false, errors: [], outsideLabPoints: points });
  }
});

test('roster, timing, packet and dissent must reconcile before direct T3 can verify a Council', () => {
  const cases = {
    'no independent plan': f => { f.plan = undefined; },
    'no owner evidence': f => { f.activity = undefined; },
    'no original quota timing': ({ plan }) => { delete plan.cohort; },
    'stale proposal assignment': ({ plan }) => { plan.cohort.proposals.validUntil = plan.notBefore + 99; },
    'stale judge assignment': ({ plan }) => { plan.cohort.judges.validUntil = plan.notBefore + 1_199; },
    'quota checked after assignment': ({ plan }) => { plan.cohort.judges.checkedAt = plan.notBefore + 1_201; },
    'outside selected roster': ({ record }) => { record.judges[0].lab = 'google'; },
    'duplicate planned family': ({ plan }) => { plan.judges[0] = plan.judges[1]; },
    'undisclosed fallback': ({ record }) => { delete record.proposals[0].fallback; },
    'configured effort mismatch': ({ plan }) => { plan.judges[0].target.options.effort = 'medium'; },
    'executed effort mismatch': ({ activity }) => { activity.attempts[0].executedModel = 'claude-opus-5-6-medium'; },
    'normalized option mismatch': ({ activity }) => { activity.attempts[0].options[0].id = 'reasoningEffort'; },
    'provider mismatch': ({ record }) => { record.proposals[0].providerInstanceId = 'codex'; },
    'model mismatch': ({ record }) => { record.proposals[0].model = 'gpt-6.3-astra'; },
    'phase changed': ({ record }) => { record.phase = 'spec'; },
    'work changed in both objects': ({ plan, record }) => { plan.work = record.work = 'recovery Council for another revision'; },
    'another proposal brief': ({ record }) => { record.proposals[1].request += '\n'; },
    'wrong parent': ({ record }) => { record.parentThreadId = 'mcp:launch:other'; },
    'reused session': ({ record }) => { record.judges[0].threadId = record.proposals[0].threadId; },
    'reused run': ({ record }) => { record.judges[0].runId = record.proposals[0].runId; },
    'extra attempt': ({ activity }) => { activity.attempts.push(activity.attempts[0]); },
    'incomplete activity window': ({ activity }) => { activity.through -= 1; },
    'conflicting run time': ({ record }) => { record.proposals[0].startedAt += 1; },
    'judge assigned before proposals finished': ({ activity, plan }) => {
      activity.attempts[2].requestedAt = plan.notBefore + 400;
      plan.cohort.judges.checkedAt = plan.notBefore + 399;
    },
    'forged packet with matching digest': ({ record }) => {
      record.packet += '\nChanged.';
      record.packetDigest = sha256(record.packet);
    },
    'forged reply digest': ({ record }) => { record.judges[0].outputDigest = 'a'.repeat(64); },
    'missing ordered reads': ({ record }) => { record.judges[0].reads.pop(); },
    'reordered owner reads': ({ activity }) => { activity.attempts[2].reads.reverse(); },
    'unresolved dissent': ({ activity }) => { activity.dissent[0].status = 'open'; },
    'dissent has no cited proof': ({ activity }) => { activity.dissent[0].evidence = []; },
  };
  for (const [label, change] of Object.entries(cases)) {
    const fixture = completedCouncil(2);
    change(fixture);
    const { record, plan, activity } = fixture;
    const result = verifyCouncilRecord(record, plan, activity);
    assert.equal(result.action, 'held', label);
    assert.equal(result.authority, false, label);
    assert.doesNotMatch(result.errors.join(' '), /^direct T3/, label);
  }
  const { record, plan, activity } = completedCouncil(3);
  record.judges.pop();
  assert.equal(verifyCouncilRecord(record, plan, activity).action, 'held');
});

test('offline legacy and Arena retain their three-seat contracts', () => {
  const { record } = completedCouncil(3);
  const legacy = { format: EVIDENCE_FORMAT, phase: record.phase, brief: record.brief, briefDigest: record.briefDigest,
    packet: record.packet, packetDigest: record.packetDigest,
    proposals: record.proposals.map(p => ({ ...p, run: p.runId, briefDigest: record.briefDigest })),
    judges: record.judges.map(j => ({ ...j, ...JSON.parse(j.output), run: j.runId, packetDigest: record.packetDigest })) };
  assert.equal(checkEvidence(legacy, { phase: 'recovery' }).action, 'valid');
  legacy.proposals.pop();
  legacy.judges.pop();
  assert.equal(checkEvidence(legacy, { phase: 'recovery' }).action, 'held');

  const arena = { format: EVIDENCE_FORMAT, phase: 'spec', arena: true, brief: seatRules, briefDigest: sha256(seatRules) };
  const bindings = pick({ role: 'axstack-council', phase: 'spec' });
  const packet = { brief: arena.brief };
  for (const [i, [stage, field, group]] of [
    ['proposal', 'brief', 'proposals'], ['challenge', 'challengePacket', 'challenges'], ['judge', 'packet', 'judges'],
  ].entries()) {
    const input = i === 0 ? arena.brief : JSON.stringify(packet);
    const digest = arena[`${field}Digest`] = sha256(input);
    arena[field] = input;
    const rank = ['A', 'B', 'C'];
    const judgment = { rank, objections: [{ label: 'A', evidence: 'Verify the readback.' }], strongestIdea: 'Check the outcome.' };
    const seats = stage === 'judge' ? bindings.judges : bindings.proposals;
    arena[group] = seats.map(({ lab, model }, j) => {
      const label = rank[j];
      const output = stage === 'judge' ? JSON.stringify(judgment) : `Anonymous ${stage} for ${label}`;
      return { lab, model, stage, label, effort: 'high', run: runId(`thread:arena:${stage}:${j}`),
        startedAt: i * 10 + 1, completedAt: i * 10 + 5, reads: slices(input), [`${field}Digest`]: digest,
        output, outputDigest: sha256(output), ...(stage === 'judge' ? judgment : {}) };
    });
    if (stage !== 'judge') packet[group] = Object.fromEntries(arena[group].map(seat => [seat.label, seat.output]));
  }
  assert.equal(checkEvidence(arena).action, 'valid');
  arena.challenges.pop();
  assert.equal(checkEvidence(arena).action, 'held');
});

test('read-only T3 checks independently reject wrong work, forged replies and wrong child identity', (t) => {
  const publish = stubT3(t);
  const { record, plan, activity, payloads } = completedCouncil(2);
  publish(payloads);
  const judge = record.judges.at(-1);
  for (const [key, value] of [['projectId', 'wrong-project'], ['parentThreadId', 'wrong-parent'], ['runCount', 2]]) {
    const changed = structuredClone(payloads);
    changed[judge.threadId].thread[key] = value;
    publish(changed);
    assert.match(verifyCouncilRecord(record, plan, activity).errors[0], /^direct T3/);
  }
  publish(payloads);
  const replay = structuredClone({ record, plan, activity });
  const newWork = 'recovery Council for project changes, base 234 and round 5';
  replay.record.work = replay.plan.work = newWork;
  replay.record.brief = replay.plan.brief = record.brief.replace(plan.work, newWork);
  replay.record.briefDigest = sha256(replay.record.brief);
  replay.record.packet = record.packet.replace(plan.work, newWork);
  replay.record.packetDigest = sha256(replay.record.packet);
  for (const proposal of replay.record.proposals) proposal.request = replay.plan.brief;
  for (const seat of replay.record.judges) seat.reads = slices(replay.record.packet);
  for (const attempt of replay.activity.attempts.filter(a => a.kind === 'judge')) attempt.reads = slices(replay.record.packet);
  assert.match(verifyCouncilRecord(replay.record, replay.plan, replay.activity).errors[0], /^direct T3/);

  judge.output = judge.output.replace('Require that check.', 'Skip that check.');
  judge.outputDigest = sha256(judge.output);
  activity.dissent.at(-1).output = judge.output;
  assert.match(verifyCouncilRecord(record, plan, activity).errors[0], /^direct T3/);
});

test('the affirmative quota deadline is exclusive for proposals and judges', async (t) => {
  const publish = stubT3(t);
  for (const [group, kind] of [['proposals', 'proposal'], ['judges', 'judge']]) {
    const { record, plan, activity, payloads } = completedCouncil(2);
    const attempts = activity.attempts.filter(attempt => attempt.kind === kind);
    const lastAssignment = attempts.at(-1).requestedAt;
    publish(payloads);

    await t.test(`${group} can finish after their assignment window`, () => {
      plan.cohort[group].validUntil = lastAssignment + 1;
      assert.ok(attempts.every(a => a.completedAt > plan.cohort[group].validUntil));
      assert.equal(verifyCouncilRecord(record, plan, activity).action, 'verified');
    });
    await t.test(`${group} hold when assigned at the deadline`, () => {
      plan.cohort[group].validUntil = lastAssignment;
      assert.equal(verifyCouncilRecord(record, plan, activity).action, 'held');
    });
    await t.test(`${group} hold when assigned after the deadline`, () => {
      plan.cohort[group].validUntil = lastAssignment - 1;
      assert.equal(verifyCouncilRecord(record, plan, activity).action, 'held');
    });
    await t.test(`${group} hold for a zero-length window`, () => {
      const firstAssignment = attempts[0].requestedAt;
      for (const attempt of attempts) {
        attempt.requestedAt = firstAssignment;
        payloads[attempt.threadId].thread.createdAt = new Date(firstAssignment).toISOString();
      }
      plan.cohort[group] = { checkedAt: firstAssignment, validUntil: firstAssignment };
      publish(payloads);
      assert.equal(verifyCouncilRecord(record, plan, activity).action, 'held');
    });
  }
});

test('direct T3 requests must use the dispatch proposal role for the phase', async (t) => {
  const publish = stubT3(t);
  const cases = [
    { phase: 'recovery', proposalRole: 'design' },
    { phase: 'scout', proposalRole: 'research' },
    { phase: 'research', proposalRole: 'research' },
    { phase: 'research', budget: true, proposalRole: 'research' },
    { phase: 'recovery', proposalRole: 'research', wrong: true },
    { phase: 'research', budget: true, proposalRole: 'design', wrong: true },
  ];
  for (const { phase, budget, proposalRole, wrong } of cases) {
    await t.test(`${budget ? 'budget ' : ''}${phase} with ${proposalRole}`, () => {
      const { record, plan, activity, payloads } = completedCouncil(2, { phase, budget, proposalRole });
      publish(payloads);
      assert.equal(verifyCouncilRecord(record, plan, activity).action, wrong ? 'held' : 'verified');
    });
  }
});

test('live Council thread locations must match the worktree and any visible environment', async (t) => {
  const publish = stubT3(t);
  const cases = {
    'actual worktree and environment both match': ({ plan, thread }) => { thread.environmentId = plan.environmentId; },
    'environment can be absent from projection': ({ thread }) => { delete thread.environmentId; },
    'wrong observed worktree': ({ thread }) => { thread.worktreePath = '/private/another-tree'; },
    'missing observed worktree': ({ thread }) => { delete thread.worktreePath; },
    'wrong observed environment': ({ thread }) => { thread.environmentId = 'wrong-environment'; },
    'worktree omitted from plan': ({ plan }) => { delete plan.worktreePath; },
    'worktree omitted from owner activity': ({ activity }) => { delete activity.worktreePath; },
    'all submitted inputs agree on wrong worktree': ({ record, plan, activity }) => {
      const worktreePath = '/private/another-tree';
      for (const input of [record, plan, activity, ...activity.attempts]) input.worktreePath = worktreePath;
    },
  };
  for (const [i, [name, change]] of Object.entries(cases).entries()) {
    await t.test(name, () => {
      const { record, plan, activity, payloads } = completedCouncil(2);
      const thread = payloads[record.judges.at(-1).threadId].thread;
      change({ record, plan, activity, thread });
      publish(payloads);
      assert.equal(verifyCouncilRecord(record, plan, activity).action, i < 2 ? 'verified' : 'held');
    });
  }
});

function appendProposalText(fixture, extra) {
  const { record, activity, payloads } = fixture;
  const proposal = record.proposals[0];
  proposal.output += extra;
  proposal.outputDigest = sha256(proposal.output);
  payloads[proposal.threadId].messages.at(-1).text = proposal.output;
  record.packet = [record.brief, ...record.proposals.map(p => `Proposal ${p.label}\n${p.output}`)].join('\n\n');
  record.packetDigest = sha256(record.packet);
  for (const judge of record.judges) judge.reads = slices(record.packet);
  for (const attempt of activity.attempts.filter(a => a.kind === 'judge')) attempt.reads = slices(record.packet);
}

test('judge inputs must omit actual Council thread, run and task references', async (t) => {
  const publish = stubT3(t);
  for (const input of ['packet', 'judge request']) {
    for (const ref of ['technical prose', 'threadId', 'runId', 'taskId']) {
      await t.test(`${input} with ${ref}`, () => {
        const fixture = completedCouncil(2);
        const { record, plan, activity, payloads } = fixture;
        const technical = ref === 'technical prose';
        const extra = technical ? '\nCompare Claude and OpenAI retry handling for thread:example:transport.'
          : `\nSee ${activity.attempts[0][ref]} for the source.`;
        if (input === 'packet') {
          appendProposalText(fixture, extra);
        } else {
          plan.judgeRequest += extra;
          for (const judge of record.judges) {
            judge.request = plan.judgeRequest;
            payloads[judge.threadId].messages[0].text += extra;
          }
        }
        publish(payloads);
        assert.equal(verifyCouncilRecord(record, plan, activity).action, technical ? 'verified' : 'held');
      });
    }
  }
});
