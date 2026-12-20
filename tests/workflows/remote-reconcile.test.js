import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import * as receipts
  from '../../skills/axstack/scripts/remote-reconcile.js';
import { makeTempDir } from '../temp-dir.js';

const now = '2026-12-19T12:00:10.000Z';
const compareInitial = (a, p) => receipts.compareInitial(a, p, now);
const compareFinal = (a, p) => receipts.compareFinal(a, p, now);
const verifyRemoteCancel = (a, p) =>
  receipts.verifyRemoteCancel(a, p, now);
const reconcileLaunch = (a, p, verify) =>
  receipts.reconcileLaunch(a, p, now, verify);
const observedAt = '2026-12-19T12:00:09.000Z';
const savedAt = '2026-12-19T12:00:00.000Z';
const startedAt = '2026-12-19T12:00:01.000Z';
const finishedAt = '2026-12-19T12:00:04.000Z';
const env = 'peer-environment';
const parent = {
  environmentId: 'origin-environment',
  threadId: 'parent-thread',
  runId: 'parent-run',
};
const threadId = 'peer-thread';
const runId = 'run:thread:peer-thread:ordinal:1';
const taskId = 'node:remote-task';
const projectId = 'peer-project';
const label = 'Test peer';
const projectPath = '/fixture/project';
const worktreePath = '/fixture/worktree';
const oid = (char) => char.repeat(40);
const attempt = () => ({
  schemaVersion: 1,
  attemptId: 'attempt-one',
  clientRequestId: 'request-one',
  marker: 'placement-marker-one',
  savedAt,
  parent,
  target: {
    environmentId: env, projectId, label, projectPath,
    role: 'implementation', isolation: 'worktree',
    providerInstanceId: 'antigravity', model: 'gemini-4-neon',
    options: { thought_level: 'high', fastMode: false },
    runtimeMode: 'full-access',
  },
  inputs: {
    grantId: 'verified-grant', briefSha256: 'a'.repeat(64),
    repository: 'owner/repo', base: oid('b'), head: oid('b'),
    paths: ['src/owned'],
  },
  writerLabs: [],
});
const bound = { environmentId: env, threadId, runId };
const evidenceId = {
  ...bound, attemptId: 'attempt-one', observedAt,
};
const link = (environment, thread) =>
  `[Synthetic test](t3-thread://v2/${environment}/${thread})`;
const taskStatus = (status = 'running') => ({
  taskId,
  childThreadId: null,
  childRunId: null,
  latestTerminalRunId: null,
  remoteChild: { environmentId: env, threadId, label, runId },
  link: link(env, threadId),
  status,
  workState: status === 'running' ? 'working' : 'result_available',
  latestTerminalStatus: status === 'running' ? null : status,
  hasPendingChildRuns: false,
  providerInstanceId: 'antigravity', model: 'gemini-4-neon',
  options: [{ id: 'fastMode', value: false },
    { id: 'thought_level', value: 'high' }],
  executedModel: status === 'completed' ? 'gemini-4-neon-high' : null,
});
const peer = (status = 'running') => ({
  environmentId: env, label, observedAt,
  pages: [{
    afterPosition: -1,
    read: {
      thread: {
        threadId, projectId, link: link(env, threadId), delegatedFrom: {
          environmentId: parent.environmentId,
          threadId: parent.threadId,
        },
        status, providerInstanceId: 'antigravity',
        model: 'gemini-4-neon',
        runtimeMode: 'full-access', worktreePath, latestRunId: runId,
        activeRunId: status === 'running' ? runId : null,
        pendingRequestCount: 0, pendingBackgroundTasks: [],
        runCount: 1, itemCount: 1, settled: false,
      },
      recentRuns: [{
        runId, ordinal: 1, status, providerInstanceId: 'antigravity',
        model: 'gemini-4-neon',
        executedModel: status === 'completed'
          ? 'gemini-4-neon-high' : null,
        requestedAt: startedAt, startedAt,
        completedAt: status === 'running' ? null : finishedAt,
      }],
      items: [{
        itemId: 'initial-message', position: 0,
        sourceThreadId: threadId,
        visibility: 'local', type: 'user_message', runId,
        text: 'Task text\nPlacement-Original: placement-marker-one',
        textTruncated: false,
      }],
      nextPosition: 0, hasMore: false,
    },
  }],
});
const inputs = () => ({
  ...evidenceId, source: 'verified-inputs',
  assignment: { ...attempt().inputs, parent, role: 'implementation' },
  workspace: {
    projectId, projectPath, worktreePath, isolation: 'worktree',
  },
});
const receipt = () => ({
  attemptId: 'attempt-one', parent, clientRequestId: 'request-one',
  marker: 'placement-marker-one', result: taskStatus(),
});
const projection = (status = 'running') => ({
  receipt: receipt(), task: taskStatus(status), peer: peer(status),
  witnesses: { inputs: inputs() },
});
const search = (scope, records = []) => ({
  ...scope, observedAt,
  pages: [{ cursor: null, nextCursor: null, records }],
});
const histories = () => ({
  parentHistory: search(parent),
  peerHistory: search({ environmentId: env, projectId, label }),
});
const unresolved = {
  state: 'unresolved', release: false, retry: false,
  grantsAuthority: false,
};

test('initial binding passes with unreported execution', () => {
  expect(compareInitial(attempt(), projection())).toMatchObject({
    ok: true, state: 'live', executionPending: true,
    grantsAuthority: false,
  });
});

for (const interruption of ['before call', 'during call']) {
  test(`empty history holds after interruption ${interruption}`,
    () => {
      const saved = JSON.stringify(attempt());
      let calls = 0;
      const delegate = () => {
        calls++;
        throw Error('driver interrupted in delegate_task');
      };
      try {
        if (interruption === 'during call') delegate();
        throw Error('driver interrupted before delegate_task');
      } catch { /* The next driver run only has the saved attempt. */ }
      const beforeWake = calls;
      const wake = reconcileLaunch(JSON.parse(saved), histories());
      if (wake.retry) delegate();
      expect(wake).toMatchObject(unresolved);
      expect(wake.terms).toContainEqual(
        expect.objectContaining({ term: 'histories', state: 'pass' }),
      );
      expect(calls).toBe(beforeWake);
    });
}

const details = (p) => p.peer.pages[0].read;
const originalRun = (p) => details(p).recentRuns[0];
const termState = (report, term) =>
  report.terms.find((row) => row.term === term)?.state;

for (const [name, change] of [
  ['missing peer ID', (p) => { delete p.task.remoteChild.threadId; }],
  ['non-null local ID', (p) => { p.task.childRunId = 'unexpected'; }],
  ['wrong link', (p) => { p.task.link = link(env, 'other-thread'); }],
  ['wrong label', (p) => { p.task.remoteChild.label = 'Other peer'; }],
  ['replaced original task', (p) => { p.task.taskId = 'other-task'; }],
  ['wrong parent', (p) => {
    details(p).thread.delegatedFrom.threadId = 'other-parent';
  }],
  ['repeated marker', (p) => {
    details(p).items[0].text +=
      '\nPlacement-Original: placement-marker-one';
  }],
  ['missing marker', (p) => {
    details(p).items[0].text = 'Unrelated';
  }],
  ['substitute run', (p) => {
    details(p).items[0].runId = 'other-run';
  }],
  ['wrong project', (p) => { details(p).thread.projectId = 'other'; }],
  ['wrong runtime', (p) => { details(p).thread.runtimeMode = 'auto'; }],
  ['wrong option', (p) => { p.task.options[0].value = true; }],
  ['wrong provider', (p) => {
    originalRun(p).providerInstanceId = 'other';
  }],
  ['unexpected executed model', (p) => {
    originalRun(p).executedModel = 'gemini-helium';
  }],
  ['echoed request', (p) => { p.task.target = attempt().target; }],
  ['scope echo as inputs', (p) => {
    p.witnesses.inputs = attempt().inputs;
  }],
  ['wrong host checkout', (p) => {
    p.witnesses.inputs.workspace.worktreePath = '/fixture/other';
  }],
  ['wrong grant', (p) => {
    p.witnesses.inputs.assignment.grantId = 'other';
  }],
  ['wrong role', (p) => {
    p.witnesses.inputs.assignment.role = 'research';
  }],
  ['mismatched paths', (p) => {
    p.witnesses.inputs.assignment.paths = ['src/elsewhere'];
  }],
  ['older peer read', (p) => {
    p.peer.observedAt = '2026-12-19T11:59:59.000Z';
  }],
  ['wrong brief digest', (p) => {
    p.witnesses.inputs.assignment.briefSha256 = 'f'.repeat(64);
  }],
]) {
  test(`initial comparison holds for ${name}`, () => {
    const p = projection();
    change(p);
    expect(compareInitial(attempt(), p)).toMatchObject({
      ok: false, state: 'unresolved', grantsAuthority: false,
    });
  });
}

test('drift identifies only the original task', () => {
  const p = projection();
  originalRun(p).model = 'gemini-helium';
  expect(compareInitial(attempt(), p).cancel).toEqual({
    taskId, threadId, environmentId: env,
  });
  p.task.taskId = 'node:substitute';
  expect(compareInitial(attempt(), p).cancel).toBeNull();
});

test('repair: a wrong peer read cannot identify a cancel task', () => {
  const p = projection();
  const { thread } = details(p);
  thread.threadId = 'different-thread';
  thread.link = link(env, thread.threadId);
  thread.delegatedFrom.threadId = 'different-parent';
  expect(compareInitial(attempt(), p)).toMatchObject({
    ...unresolved, cancel: null,
  });
  thread.threadId = threadId;
  thread.link = link(env, threadId);
  expect(compareInitial(attempt(), p).cancel).toEqual({
    taskId, threadId, environmentId: env,
  });
});

function review() {
  const a = attempt();
  a.target.role = 'review';
  a.target.isolation = 'shared';
  a.inputs.head = oid('c');
  a.writerLabs = ['openai'];
  const p = projection();
  details(p).thread.worktreePath = null;
  Object.assign(p.witnesses.inputs.workspace, {
    worktreePath: null, isolation: 'shared',
  });
  Object.assign(p.witnesses.inputs.assignment, {
    role: 'review', head: a.inputs.head,
  });
  return { a, p };
}

test('review checks the pinned head, project and writing labs', () => {
  const { a, p } = review();
  expect(compareInitial(a, p).ok).toBe(true);
  p.witnesses.inputs.assignment.head = a.inputs.base;
  expect(termState(compareInitial(a, p), 'inputs')).toBe('fail');
  p.witnesses.inputs.assignment.head = a.inputs.head;
  a.writerLabs.push('google');
  expect(termState(compareInitial(a, p), 'reviewer-lab')).toBe('fail');
});

function finalProjection() {
  const p = projection('completed');
  const read = details(p);
  const text = 'Synthetic verified result';
  read.items.push({
    itemId: 'original-answer', position: 1, sourceThreadId: threadId,
    visibility: 'local', type: 'assistant_message', runId, text,
    status: 'completed', textTruncated: false,
  });
  read.thread.itemCount = 2;
  read.nextPosition = 1;
  p.witnesses.output = {
    ...evidenceId, source: 'verified-output', itemId: 'original-answer',
    textSha256: new Bun.CryptoHasher('sha256')
      .update(text).digest('hex'),
    head: oid('c'), paths: ['src/owned'],
  };
  return p;
}

test('final comparison verifies the original terminal output', () => {
  expect(compareFinal(attempt(), finalProjection())).toMatchObject({
    ok: true, state: 'terminal', executionPending: false,
    grantsAuthority: false,
  });
});

for (const [name, term, change] of [
  ['unknown execution', 'execution', (p) => {
    p.task.executedModel = originalRun(p).executedModel = null;
  }],
  ['wrong executed effort', 'execution', (p) => {
    originalRun(p).executedModel = p.task.executedModel =
      'gemini-4-neon-low';
  }],
  ['requested options alone', 'execution', (p) => {
    originalRun(p).executedModel = p.task.executedModel =
      'gemini-4-neon';
  }],
  ['wrong output paths', 'output', (p) => {
    p.witnesses.output.paths = ['src/owned-neighbor'];
  }],
  ['unverified original output text', 'output', (p) => {
    details(p).items[1].text += ' changed';
  }],
  ['a replacement answer', 'output', (p) => {
    details(p).items[1].runId = 'replacement';
  }],
  ['a later successful run', 'original-run', (p) => {
    const row = { ...originalRun(p), runId: 'replacement', ordinal: 2 };
    details(p).recentRuns.unshift(row);
    details(p).thread.runCount = 2;
    details(p).thread.latestRunId = row.runId;
  }],
]) {
  test(`final comparison rejects ${name}`, () => {
    const p = finalProjection();
    change(p);
    const out = compareFinal(attempt(), p);
    expect(out.ok).toBe(false);
    expect(termState(out, term)).not.toBe('pass');
  });
}

test('unsuffixed execution can use observed effort', () => {
  const p = finalProjection();
  p.task.executedModel = originalRun(p).executedModel = 'gemini-4-neon';
  p.witnesses.execution = {
    ...evidenceId, source: 'provider-turn', model: 'gemini-4-neon',
    effort: 'high', providerInstanceId: 'antigravity',
  };
  expect(compareFinal(attempt(), p).ok).toBe(true);
  p.witnesses.execution.effort = 'medium';
  expect(compareFinal(attempt(), p).ok).toBe(false);
});

for (const [name, override] of [
  ['stale', { observedAt: '2026-12-19T11:58:00.000Z' }],
  ['unbound', { runId: 'other-run' }],
]) {
  test(`repair: ${name} execution evidence is unknown`, () => {
    const execution = {
      ...evidenceId, source: 'provider-turn', model: 'gemini-4-neon',
      effort: 'high', providerInstanceId: 'antigravity', ...override,
    };
    const initial = projection();
    initial.witnesses.execution = execution;
    const final = finalProjection();
    final.witnesses.execution = execution;
    const liveCheck = compareInitial(attempt(), initial);
    const finalCheck = compareFinal(attempt(), final);
    expect(termState(liveCheck, 'execution')).toBe('unknown');
    expect(liveCheck.cancel).toBeNull();
    expect(termState(finalCheck, 'execution')).toBe('unknown');
    expect(finalCheck.ok).toBe(false);
  });
}

function stoppedProjection() {
  const p = projection('cancelled');
  p.cancellation = {
    completedAt: '2026-12-19T12:00:05.000Z',
    result: { taskId, status: 'cancelled' },
  };
  p.taskObservedAt = observedAt;
  p.witnesses.effects = {
    ...evidenceId, source: 'verified-effects', settled: true,
  };
  return p;
}

test('fresh peer stop and settled effects verify cancellation', () => {
  const out = verifyRemoteCancel(attempt(), stoppedProjection());
  expect(out).toMatchObject({
    ok: true, state: 'stopped', settledEffects: true,
    release: false, retry: false, grantsAuthority: false,
  });
});

test('repair: stopped effects are independent of sidebar state', () => {
  const p = stoppedProjection();
  expect(verifyRemoteCancel(attempt(), p)).toMatchObject({
    ok: true, state: 'stopped', settledEffects: true,
  });
  details(p).thread.settled = true;
  delete p.witnesses.effects;
  expect(verifyRemoteCancel(attempt(), p)).toMatchObject(unresolved);
});

for (const [name, change] of [
  ['parent-only cancellation', (p) => { p.peer = peer(); }],
  ['queued peer work', (p) => {
    details(p).thread.activeRunId = 'queued-run';
  }],
  ['pending peer background work', (p) => {
    details(p).thread.pendingBackgroundTasks = [{ taskId: 'pending' }];
  }],
  ['stale peer read', (p) => {
    p.peer.observedAt = '2026-12-19T12:00:04.000Z';
  }],
  ['stale parent read', (p) => {
    p.taskObservedAt = '2026-12-19T12:00:04.000Z';
  }],
  ['conflicting cancel', (p) => {
    p.cancellation.result.taskId = 'other';
  }],
  ['unsettled effects', (p) => {
    p.witnesses.effects.settled = false;
  }],
]) {
  test(`cancel verification holds for ${name}`, () => {
    const p = stoppedProjection();
    change(p);
    expect(verifyRemoteCancel(attempt(), p)).toMatchObject(unresolved);
  });
}

function discovered(status = 'running') {
  const p = projection(status);
  p.witnesses.inputs.options = attempt().target.options;
  const first = details(p);
  first.thread.itemCount = 2;
  const originalItem = first.items[0];
  const second = structuredClone(first);
  first.items = [{
    itemId: 'thread-notification', position: 0, type: 'notification',
  }];
  first.hasMore = true;
  second.items = [{ ...originalItem, position: 1 }];
  second.recentRuns = [];
  second.nextPosition = 1;
  p.peer.pages.push({ afterPosition: 0, read: second });
  return { peer: p.peer, witnesses: p.witnesses };
}

function lateSearch(row) {
  const p = histories();
  p.parentHistory.pages[0].nextCursor = 'parent-next';
  p.parentHistory.pages.push({
    cursor: 'parent-next', nextCursor: null, records: [],
  });
  p.peerHistory.pages[0].nextCursor = 'peer-next';
  p.peerHistory.pages.push({
    cursor: 'peer-next', nextCursor: null, records: [row],
  });
  return p;
}

test('an orphan on later catalog and activity pages stays live',
  () => {
    const p = lateSearch(discovered());
    expect(reconcileLaunch(attempt(), p)).toMatchObject({
      state: 'live', ok: true, release: false, retry: false,
      original: { environmentId: env, taskId: null, threadId, runId },
    });
    p.peerHistory.pages[1].cursor = 'skipped-page';
    expect(reconcileLaunch(attempt(), p)).toMatchObject(unresolved);
  });

test('a terminal orphan needs verified settled effects', () => {
  const row = discovered('completed');
  const p = lateSearch(row);
  expect(reconcileLaunch(attempt(), p)).toMatchObject(unresolved);
  row.witnesses.effects = {
    ...evidenceId, source: 'verified-effects', settled: true,
  };
  expect(reconcileLaunch(attempt(), p)).toMatchObject({
    state: 'terminal', ok: true, settledEffects: true, release: false,
  });
  p.peerHistory.pages[1].records.push(structuredClone(row));
  expect(reconcileLaunch(attempt(), p)).toMatchObject(unresolved);
});

test('a later parent task page binds the original to its peer', () => {
  const p = lateSearch(discovered());
  const rec = receipt();
  p.parentHistory.pages[1].records.push({ ...rec, task: rec.result });
  expect(reconcileLaunch(attempt(), p)).toMatchObject({
    state: 'live', original: { taskId, threadId, runId },
  });
  p.parentHistory.pages[1].records[0].parent = {
    ...parent, runId: 'new-run',
  };
  expect(reconcileLaunch(attempt(), p)).toMatchObject(unresolved);
});

function nonlaunchProof() {
  return {
    ...receipt(), observedAt, environmentId: env, projectId,
    disposition: 'final-nonlaunch',
    inFlight: false, queued: false, delayed: false,
    laterLaunchPossible: false,
  };
}

test('empty catalogs and replay data cannot resolve the attempt',
  () => {
    const p = { ...histories(), nonlaunchEvidence: nonlaunchProof() };
    expect(reconcileLaunch(attempt(), p)).toMatchObject(unresolved);
    p.nonlaunchEvidence = {
      clientRequestId: 'request-one', cancelled: true,
    };
    expect(reconcileLaunch(attempt(), p)).toMatchObject(unresolved);
  });

test('affirmative nonlaunch needs an independent final verifier',
  () => {
    const p = {
      ...histories(), nonlaunchEvidence: 'authoritative-source-id',
    };
    const proof = nonlaunchProof();
    const verify = (reference) =>
      reference === 'authoritative-source-id' ? proof : null;
    expect(reconcileLaunch(attempt(), p, verify)).toMatchObject({
      ok: true, state: 'nonlaunch', retry: false, release: false,
      grantsAuthority: false, observedAt,
      attempt: {
        attemptId: 'attempt-one', clientRequestId: 'request-one',
        parent, environmentId: env, projectId },
    });
    const risks = [
      'inFlight', 'queued', 'delayed', 'laterLaunchPossible',
    ];
    for (const key of risks) {
      proof[key] = true;
      const held = reconcileLaunch(attempt(), p, verify);
      expect(held).toMatchObject(unresolved);
      proof[key] = false;
    }
    proof.clientRequestId = 'session-replay';
    expect(reconcileLaunch(attempt(), p, verify))
      .toMatchObject(unresolved);
    proof.clientRequestId = 'request-one';
    p.peerHistory.pages[0].nextCursor = 'unfinished';
    expect(reconcileLaunch(attempt(), p, verify))
      .toMatchObject(unresolved);
  });

function diskCLI() {
  const script = new URL(
    '../../skills/axstack/scripts/launch-check.js', import.meta.url,
  ).pathname;
  const tmp = process.env.TMPDIR ?? '/tmp';
  const dir = makeTempDir(`${tmp}/receipts-cli-`);
  const request = `${dir}/attempt.json`;
  const projected = `${dir}/projection.json`;
  const cli = (mode, p, a = attempt(), encode = JSON.stringify) => {
    writeFileSync(request, a instanceof Uint8Array ? a : encode(a));
    writeFileSync(projected, encode(p));
    return Bun.spawnSync([process.execPath, script, mode,
      '--request', request, '--projection', projected, '--json']);
  };
  return cli;
}

for (const [mode, p] of [
  ['compare-final', finalProjection()],
  ['verify-remote-cancel', stoppedProjection()],
]) {
  test(`repair: the CLI rejects old ${mode} evidence`, () => {
    const result = diskCLI()(mode, { ...p, now });
    expect(result.exitCode, mode).toBe(2);
    const report = JSON.parse(result.stdout.toString());
    expect(report).toMatchObject(unresolved);
  });
}

test('repair: only the caller clock dates captured evidence', () => {
  const later = '2026-12-19T13:00:10.000Z';
  const complete = { ...finalProjection(), now };
  const stopped = { ...stoppedProjection(), now };
  expect(receipts.compareFinal(attempt(), complete, now).ok).toBe(true);
  expect(receipts.compareFinal(attempt(), complete, later))
    .toMatchObject(unresolved);
  expect(receipts.verifyRemoteCancel(attempt(), stopped, later))
    .toMatchObject(unresolved);
  const catalog = { ...lateSearch(discovered()), now };
  expect(receipts.reconcileLaunch(attempt(), catalog, later))
    .toMatchObject(unresolved);
});

test('remote CLI reads files and distinguishes exits', () => {
  const cli = diskCLI();
  const shift = Date.now() - Date.parse(now);
  const encode = (value) => JSON.stringify(value, (_key, field) =>
    typeof field === 'string' && field.startsWith('2026-12-19T')
      ? new Date(Date.parse(field) + shift).toISOString() : field);
  for (const [mode, p, state] of [
    ['compare-initial', projection(), 'live'],
    ['compare-final', finalProjection(), 'terminal'],
    ['verify-remote-cancel', stoppedProjection(), 'stopped'],
  ]) {
    const result = cli(mode, { ...p, now: '1970-01-01T00:00:00.000Z' },
      attempt(), encode);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toMatchObject({
      mode, state, grantsAuthority: false,
    });
  }
  expect(cli('compare-final', projection()).exitCode).toBe(2);
  const invalid = Uint8Array.of(0xff);
  const result = cli('compare-initial', projection(), invalid);
  expect(result.exitCode).toBe(1);
});
