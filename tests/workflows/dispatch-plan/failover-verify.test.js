// FLV-1.2 split --verify: frozen admission identity, 4-source executedModel agreement, the
// first-send deadline, version parity and local-artifact receipt promotion joins.
import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import * as dispatchPlan from '../../../skills/axstack/scripts/dispatch-plan.js';
import { artifactFailover, HOUR, report, repoFailover, sha } from './failover-fixture.js';
import { NOW } from '../fleet-route-fixture.js';
import { held } from './io-fixture.js';

const evaluate = (facts, options) => dispatchPlan.evaluateFailover(facts, options);
const matched = (result) => {
  expect(result.status, `${result.error}${result.output}`).toBe(0);
  expect(result.output).toContain('MATCH');
};
const holds = (result, code) => {
  expect(result.status, `${result.error}${result.output}`).toBe(2);
  if (code) expect(result.output).toContain(code);
};
// Rewrite the frozen admission and re-bind the submission digest to the new bytes.
const refreeze = (s, change) => {
  const admission = JSON.parse(s.admission.text);
  change(admission.pool);
  s.admission.text = `${JSON.stringify(admission, null, 2)}\n`;
  writeFileSync(s.admission.path, s.admission.text);
  s.submission.expectedAdmissionDigest = sha(s.admission.text);
};

test('a repo successor matching the frozen admission verifies by dispatch key or admission digest', () => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  matched(s.verify());
  matched(s.verify([], ['--expected-admission-digest', s.admission.digest]));
});

test('split verification emits no plan', () => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  const out = `${f.dir}/verify.json`;
  expect(s.verify(['--out', out]).status).toBe(0);
  const saved = report(out);
  expect(saved.target).toBeUndefined();
  expect(saved.pool).toBeUndefined();
  expect(saved.mismatches).toEqual([]);
});

test('split verification requires the submission and a key or digest', () => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  const base = ['--verify', f.save('reads', s.reads), '--failover-receipt', s.admission.path];
  held(f.run(f.id, 'task', [...base, '--dispatch-key', f.dk]), 'failover-submission-required');
  held(f.run(f.id, 'task', [...base, '--submission', f.save('submission', s.submission)]), 'admission-key-required');
});

test.each([
  ['a failover receipt without --verify', (f, s) => ['--failover-receipt', s.admission.path, '--submission', f.save('sub', s.submission), '--dispatch-key', f.dk]],
  ['a submission without a failover receipt', (f, s) => ['--verify', f.save('reads', s.reads), '--submission', f.save('sub', s.submission)]],
  ['an admission digest without a failover receipt', (f, s) => ['--verify', f.save('reads', s.reads), '--expected-admission-digest', s.admission.digest]],
  ['pool admission alongside a failover receipt', (f, s) => [...f.poolArgs(), '--failover-receipt', s.admission.path]],
])('%s is a usage error', (_, args) => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  expect(f.run(f.id, 'task', args(f, s)).status).toBe(1);
});

test.each([
  ['another dispatch key', (_f, s) => s.verify([], ['--dispatch-key', 'run-1:axstack-research-code:task-8'])],
  ['another admission digest', (_f, s) => s.verify([], ['--expected-admission-digest', sha('other')])],
  ['tampered admission bytes', (_f, s) => { writeFileSync(s.admission.path, `${s.admission.text} `); return s.verify(); }],
  ['a submission bound to other admission bytes', (_f, s) => { s.submission.expectedAdmissionDigest = sha('other'); return s.verify(); }],
  ['a submission request ID other than the successor key', (_f, s) => { s.submission.clientRequestId = 'run-1:axstack-research-code:task-7:a1'; return s.verify(); }],
  ['a changed base catalog', (f, s) => { f.catalog(() => {}); return s.verify(); }],
  ['a submission on another host', (_f, s) => { s.submission.environmentId = 'env-other'; return s.verify(); }],
  ['a submission in another project', (_f, s) => { s.submission.projectId = 'other'; return s.verify(); }],
  ['a child thread in another project', (_f, s) => { s.reads.thread.projectId = 'other'; return s.verify(); }],
  ['a child thread without a project', (_f, s) => { delete s.reads.thread.projectId; return s.verify(); }],
  ['a task read for another task', (_f, s) => { s.reads.task.taskId = 'task-x'; return s.verify(); }],
  ['a thread read for another child', (_f, s) => { s.reads.thread.threadId = 'child-x'; s.reads.task.childThreadId = 'child-x'; return s.verify(); }],
  ['a run outside the recent runs', (_f, s) => { s.submission.nativeResponse.childRunId = 'run-x'; s.reads.task.childRunId = 'run-x'; return s.verify(); }],
  ['a task child run other than the native response', (_f, s) => { s.reads.task.childRunId = 'run-x'; return s.verify(); }],
  ['a reused primary task', (_f, s) => { s.submission.nativeResponse.taskId = s.reads.task.taskId = 'task-a1'; return s.verify(); }],
  ['a reused primary child thread', (_f, s) => { s.submission.nativeResponse.childThreadId = 'child-a1'; s.reads.thread.threadId = s.reads.task.childThreadId = 'child-a1'; return s.verify(); }],
  ['an extra fastMode option', (_f, s) => { s.reads.task.options.push({ id: 'fastMode', value: false }); return s.verify(); }],
  ['an extra ultracode option', (_f, s) => { s.reads.task.options.push({ id: 'ultracode', value: false }); return s.verify(); }],
  ['a child on Antigravity', (_f, s) => { s.reads.thread.providerInstanceId = 'antigravity'; return s.verify(); }],
  ['a child at another effort', (_f, s) => { s.reads.task.options = [{ id: 'effort', value: 'medium' }]; return s.verify(); }],
  ['a different child title', (_f, s) => { s.reads.thread.title = 'Research: other'; return s.verify(); }],
])('a repo successor holds on %s', (_, change) => {
  const f = repoFailover();
  holds(change(f, f.successor(evaluate)));
});

test.each([
  ['before the native failure', -1, 'first-send-deadline: fail'],
  ['at the native failure', 0, null],
  ['at the deadline', HOUR, null],
  ['after the deadline', HOUR + 1, 'first-send-deadline: fail'],
])('requestedAt %s', (_, delta, code) => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  s.reads.recentRuns[0].requestedAt = new Date(f.nfm + delta).toISOString();
  if (code) holds(s.verify(), code);
  else matched(s.verify());
});

test('a startedAt-only run never proves a timely first send', () => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  delete s.reads.recentRuns[0].requestedAt;
  s.reads.recentRuns[0].startedAt = new Date(f.nfm + 1000).toISOString();
  holds(s.verify(), 'first-send-deadline: unknown');
});

test('a deadline other than native failure plus one hour holds', () => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  refreeze(s, (pool) => { pool.firstSendDeadlineMs += 1; });
  holds(s.verify(), 'first-send-deadline: fail');
});

test.each([
  ['task executedModel', (r) => { r.task.executedModel = 'claude-opus-5-5'; }],
  ['recent run executedModel', (r) => { r.recentRuns[0].executedModel = 'claude-opus-5-5'; }],
  ['recent run provider', (r) => { r.recentRuns[0].providerInstanceId = 'antigravity'; }],
])('a 4-source executedModel conflict in %s holds even with a matching thread', (_, change) => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  change(s.reads);
  holds(s.verify(), 'executed-model: fail');
});

test('absent executedModel falls back to the configured model and effort', () => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  delete s.reads.recentRuns[0].executedModel;
  delete s.reads.recentRuns[0].model;
  const out = `${f.dir}/absent.json`;
  expect(s.verify(['--out', out]).status).toBe(0);
  expect(report(out).terms.find((t) => t.code === 'executed-model').evidence.executedModel).toBe('absent');
});

// Live io U5(a/b): T3 0.1.13 clips local repo child titles; 0.1.5 and other versions stay exact.
test.each([['0.1.5'], ['0.1.6'], ['0.1.14']])('a %s repo successor never uses the 72-character title projection', (version) => {
  const f = repoFailover();
  f.e.expectedTitle = `Research: ${f.sk} ${'x'.repeat(80)}`;
  const s = f.successor(evaluate);
  s.reads.thread.title = `${f.e.expectedTitle.slice(0, 69)}...`;
  refreeze(s, (pool) => { pool.serverVersion = version; });
  holds(s.verify(), 'submission-title: fail');
});

test('a 0.1.13 repo successor accepts only the exact 72-character title projection', () => {
  const f = repoFailover();
  f.e.expectedTitle = `Research: ${f.sk} ${'x'.repeat(80)}`;
  const s = f.successor(evaluate);
  s.reads.thread.title = `${f.e.expectedTitle.slice(0, 69)}...`;
  matched(s.verify());
  s.reads.thread.title = `${f.e.expectedTitle.slice(0, 68)}...`;
  holds(s.verify(), 'submission-title: fail');
});

test.each([
  ['fleet inputs', (f) => ['--fleet-input', f.save('i', {}), '--recommendation', f.save('r', {}), '--now', '1', '--config-digest', 'a'.repeat(64)]],
])('repo split verification rejects %s', (_, extra) => {
  const f = repoFailover();
  held(f.successor(evaluate).verify(extra(f)), 'repo-mode-no-fleet-inputs');
});

test('repo split verification rejects saved fleet receipts', () => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  s.reads.fleetReceipt = { schemaVersion: 1 };
  held(s.verify(), 'repo-mode-no-fleet-inputs');
});

test('a coordinator verifies a repo Research failover but never a local-artifact one', () => {
  const f = repoFailover();
  matched(f.successor(evaluate).verify(['--caller', 'coordinator']));
  const a = artifactFailover();
  held(a.successor(evaluate).verify({ extra: ['--caller', 'coordinator'] }), 'tier-coordinator-no-failover');
});

test('a local-artifact successor promotes after the receipt joins, even verified over an hour later', () => {
  const s = artifactFailover().successor(evaluate);
  matched(s.verify());
});

test('a local-artifact successor without a receipt is a config-only MATCH', () => {
  const s = artifactFailover().successor(evaluate);
  matched(s.verify({ promote: false }));
});

test('local-artifact split verification requires its fleet inputs, with or without a receipt', () => {
  const s = artifactFailover().successor(evaluate);
  held(s.verify({ fleet: false }), 'artifact-failover-inputs-required');
  held(s.verify({ fleet: false, promote: false }), 'artifact-failover-inputs-required');
});

test('a 0.1.5 local-artifact successor accepts the exact 72-character title projection', () => {
  const f = artifactFailover();
  f.e.expectedTitle = `Research: ${f.sk} ${'x'.repeat(80)}`;
  const s = f.successor(evaluate, { title: `${f.e.expectedTitle.slice(0, 69)}...` });
  s.receipt.fleetAttempt.title = s.receipt.fleetReceipt.attempt.title = f.e.expectedTitle;
  matched(s.verify());
  s.reads.thread.title = `${f.e.expectedTitle.slice(0, 68)}...`;
  holds(s.verify(), 'submission-title: fail');
});

// Live io U5(c/d): T3 0.1.13 local-artifact children clip titles when selected, destination and pool agree.
function artifact0113(version = '0.1.13') {
  const f = artifactFailover();
  f.input.origin.versions.t3 = f.input.nativeDestination.environment.value.serverVersion = version;
  f.ar.serverVersion = version;
  f.e.expectedTitle = `Research: ${f.sk} ${'x'.repeat(80)}`;
  const s = f.successor(evaluate, { title: `${f.e.expectedTitle.slice(0, 69)}...` });
  s.receipt.fleetAttempt.title = s.receipt.fleetReceipt.attempt.title = f.e.expectedTitle;
  return { f, s };
}

test('a 0.1.13 local-artifact successor accepts the exact 72-character title projection', () => {
  const { f, s } = artifact0113();
  matched(s.verify());
  s.reads.thread.title = `${f.e.expectedTitle.slice(0, 68)}...`;
  holds(s.verify(), 'submission-title: fail');
});

test.each([
  ['an unobserved T3 version', 'submission-title: fail', () => artifact0113('0.1.14').s.verify()],
  ['a 0.1.5 pool beside a 0.1.13 selection', 'submission-title: fail', () => {
    const { s } = artifact0113();
    refreeze(s, (pool) => { pool.serverVersion = '0.1.5'; });
    return s.verify();
  }],
  ['a 0.1.5 native destination beside a 0.1.13 selection', 'version-parity: fail', () => {
    const { f, s } = artifact0113();
    f.input.nativeDestination.environment.value.serverVersion = '0.1.5';
    return s.verify();
  }],
])('a 0.1.13 local-artifact title projection holds on %s', (_, code, run) => {
  holds(run(), code);
});

// A populated native remoteChild is remote evidence; it never unlocks the local title projection.
const remoteChild = (s, childThreadId) => {
  const pointer = { environmentId: s.submission.environmentId, threadId: s.reads.thread.threadId };
  Object.assign(s.submission.nativeResponse, { childThreadId, remoteChild: pointer });
  Object.assign(s.reads.task, { childThreadId, remoteChild: structuredClone(pointer) });
};
test.each([['repo', 'populated', 'child-a2'], ['repo', 'null', null],
  ['local-artifact', 'populated', 'child-a2'], ['local-artifact', 'null', null]])(
  'a 0.1.13 %s successor with a remoteChild and a %s childThreadId keeps the exact title', (kind, _, childThreadId) => {
    let s;
    if (kind === 'repo') {
      const f = repoFailover();
      f.e.expectedTitle = `Research: ${f.sk} ${'x'.repeat(80)}`;
      s = f.successor(evaluate);
      s.reads.thread.title = `${f.e.expectedTitle.slice(0, 69)}...`;
    } else s = artifact0113().s;
    remoteChild(s, childThreadId);
    holds(kind === 'repo' ? s.verify() : s.verify({ promote: false }), 'submission-title: fail');
  });

// Locality reconciles across every native capture: top-level response and task, attached receipt submission and status.
const pointer = (s, environmentId = s.submission.environmentId) => ({ environmentId,
  threadId: s.reads.thread.threadId });
const topLevel = { response: (s, p) => { s.submission.nativeResponse.remoteChild = p; },
  task: (s, p) => { s.reads.task.remoteChild = p; } };
function exact0113() {
  const f = artifactFailover();
  f.input.origin.versions.t3 = f.input.nativeDestination.environment.value.serverVersion = '0.1.13';
  f.ar.serverVersion = '0.1.13';
  return f.successor(evaluate);
}

test.each(Object.keys(topLevel))(
  'an exact-title 0.1.13 local-artifact promotion with a top-level %s remoteChild holds', (where) => {
    const s = exact0113();
    matched(s.verify());
    topLevel[where](s, pointer(s));
    const result = s.verify();
    holds(result, 'submission-identity: fail');
    expect(result.output).toContain('promotion: fail');
  });

test.each([
  ['submission', (fr, p) => { fr.submission = { ...structuredClone(fr.submission), remoteChild: p }; }],
  ['status', (fr, p) => { fr.submission = structuredClone(fr.submission); fr.status.value.remoteChild = p; }],
])('a clipped-title 0.1.13 local-artifact successor with a receipt %s remoteChild loses the projection', (_, set) => {
  const { s } = artifact0113();
  matched(s.verify());
  set(s.receipt.fleetReceipt, pointer(s));
  const result = s.verify();
  holds(result, 'submission-title: fail');
  expect(result.output).toMatch(/submission-title: fail; evidence \{[^\n]*"projected":false/);
});

test.each(Object.keys(topLevel).flatMap((where) => [[where, 'origin'], [where, 'another environment']]))(
  'an exact-title 0.1.13 repo successor with a top-level %s remoteChild to %s holds', (where, target) => {
    const f = repoFailover();
    const s = f.successor(evaluate);
    matched(s.verify());
    topLevel[where](s, pointer(s, target === 'origin' ? s.submission.environmentId : 'env-other'));
    holds(s.verify(), 'submission-identity: fail');
  });

test.each([
  ['a recommendation newer than verification', (s, f) => s.verify({ now: f.input.nativeDestination.environment.observedAt - 1 })],
  ['a receipt read observed after verification', (s) => { s.receipt.fleetReceipt.status.observedAt = 100000 + 10 * HOUR + 1; return s.verify(); }],
  ['a receipt read observed before the recommendation', (s) => { s.receipt.fleetReceipt.status.observedAt = 99999; return s.verify(); }],
  ['a submission for task B', (s) => { s.receipt.fleetAttempt.origin.taskId = 'task-b'; s.receipt.fleetReceipt.attempt.origin.taskId = 'task-b'; return s.verify(); }],
  ['a receipt for another child', (s) => { s.receipt.fleetReceipt.submission = { ...s.receipt.fleetReceipt.submission, childThreadId: 'child-b' }; return s.verify(); }],
  ['a receipt attempt for another key', (s) => { s.receipt.fleetAttempt.key = s.receipt.fleetReceipt.attempt.key = 'other:a2'; return s.verify(); }],
  ['a receipt attempt with another request ID', (s) => { s.receipt.fleetAttempt.clientRequestId = s.receipt.fleetReceipt.attempt.clientRequestId = 'other'; return s.verify(); }],
  ['a receipt whose terminal run is not the submitted run', (s) => { s.receipt.fleetReceipt.thread.value.thread.latestRunId = 'run-b'; return s.verify(); }],
  ['a receipt naming other recommendation bytes', (s) => { s.receipt.fleetReceipt.recommendationJSON += ' '; return s.verify(); }],
  ['a receipt without its attempt', (s) => { delete s.receipt.fleetAttempt; return s.verify(); }],
  ['a receipt executedModel conflict', (s) => { s.receipt.fleetReceipt.thread.value.recentRuns[0].executedModel = 'claude-opus-5-5'; return s.verify(); }],
  ['a receipt status on another model', (s) => { s.receipt.fleetReceipt.status.value.model = 'claude-opus-5-5'; return s.verify(); }],
  ['another successor recommendation', (s, f) => { writeFileSync(`${f.dir}/successor.json`, `${s.recommendationText} `); return s.verify(); }],
  ['an admission on another server version', (s) => { refreeze(s, (pool) => { pool.serverVersion = '0.1.13'; }); return s.verify(); }],
  ['a native destination on another server version', (s, f) => { f.input.nativeDestination.environment.value.serverVersion = '0.1.13'; return s.verify(); }],
  ['a successor binding without artifactScope', (s) => { delete s.reads.artifactScope; return s.verify(); }],
  ['a successor binding without shared isolation', (s) => { s.reads.isolation = 'worktree'; return s.verify(); }],
  ['a requestedAt after the deadline', (s, f) => { s.reads.recentRuns[0].requestedAt = f.nfm + HOUR + 1; return s.verify(); }],
])('a local-artifact successor holds on %s', (_, change) => {
  const f = artifactFailover();
  holds(change(f.successor(evaluate), f));
});

test('a selected T3 version other than the native destination and pool holds', () => {
  const f = artifactFailover();
  const s = f.successor(evaluate);
  f.input.nativeDestination.environment.value.serverVersion = '0.1.13';
  holds(s.verify(), 'version-parity: fail');
});

// Round-1 repairs (H2, M2, M4): one unambiguous successor run, agreeing clocks and every option map.
test('duplicate contradictory successor run rows hold repo split verification', () => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  s.reads.recentRuns.push({ ...s.reads.recentRuns[0], executedModel: 'claude-opus-5-5' });
  holds(s.verify(), 'submission-identity: fail');
});

test('duplicate identical successor run rows still hold (never pick the first)', () => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  s.reads.recentRuns.push({ ...s.reads.recentRuns[0] });
  holds(s.verify(), 'submission-identity: fail');
});

test.each([
  ['a native requestedAt after the deadline behind an in-window requestedAtMs', (f, run) => { run.requestedAt = new Date(f.nfm + HOUR + 1).toISOString(); run.requestedAtMs = f.nfm + 1000; }, false],
  ['an in-window requestedAt beside a later requestedAtMs', (f, run) => { run.requestedAt = new Date(f.nfm + 1000).toISOString(); run.requestedAtMs = f.nfm + 2000; }, false],
  ['an unparseable requestedAt beside a valid requestedAtMs', (f, run) => { run.requestedAt = 'not-a-time'; run.requestedAtMs = f.nfm + 1000; }, false],
  ['agreeing requestedAt and requestedAtMs', (f, run) => { run.requestedAt = new Date(f.nfm + 1000).toISOString(); run.requestedAtMs = f.nfm + 1000; }, true],
])('first-send clock: %s', (_, change, ok) => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  change(f, s.reads.recentRuns[0]);
  if (ok) matched(s.verify());
  else holds(s.verify(), 'first-send-deadline: fail');
});

test('duplicate contradictory receipt run rows hold local-artifact promotion', () => {
  const f = artifactFailover();
  const s = f.successor(evaluate);
  const runs = s.receipt.fleetReceipt.thread.value.recentRuns;
  runs.push({ ...runs[0], executedModel: 'claude-opus-5-5' });
  holds(s.verify(), 'receipt-run: fail');
});

test('a receipt thread option map with an extra fastMode holds local-artifact promotion', () => {
  const f = artifactFailover();
  const s = f.successor(evaluate);
  s.receipt.fleetReceipt.thread.value.thread.options = [{ id: 'effort', value: 'high' }, { id: 'fastMode', value: false }];
  holds(s.verify(), 'receipt-effective: fail');
});

test('a top-level thread option map with duplicate effort entries holds repo split verification', () => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  s.reads.thread.options = [{ id: 'effort', value: 'high' }, { id: 'effort', value: 'low' }];
  holds(s.verify(), 'options: fail');
});

test('repo split verification holds a lone fleet flag before generic parsing', () => {
  const f = repoFailover();
  held(f.successor(evaluate).verify(['--recommendation', f.save('r', {})]), 'repo-mode-no-fleet-inputs');
});

test.each(['--fleet-input', '--recommendation', '--now', '--config-digest'])(
  'local-artifact split verification holds when only %s is stripped', (flag) => {
    const f = artifactFailover();
    const s = f.successor(evaluate);
    const fleet = { '--fleet-input': f.save('input', f.input), '--recommendation': `${f.dir}/successor.json`,
      '--now': String(NOW + 10 * HOUR), '--config-digest': f.input.configDigest };
    delete fleet[flag];
    held(s.verify({ fleet: false, extra: Object.entries(fleet).flat() }), 'artifact-failover-inputs-required');
  });

test.each(['axstack-stream-driver', 'axstack-stream-driver-medium'])(
  'a coordinator failover verification for Stream Driver %s holds tier-coordinator-no-failover', (id) => {
    const f = repoFailover();
    const s = f.successor(evaluate);
    held(f.run(id, 'task', ['--verify', f.save('reads', s.reads), '--failover-receipt', s.admission.path,
      '--submission', f.save('submission', s.submission), '--dispatch-key', f.dk, '--caller', 'coordinator']),
    'tier-coordinator-no-failover');
  });

// Round-2 repair (H2): one joined successor run across top-level and receipt readbacks.
const receiptRun = (s) => s.receipt.fleetReceipt.thread.value.recentRuns[0];
test.each([
  ['a late receipt requestedAt', (f, s) => { receiptRun(s).requestedAt = new Date(f.nfm + HOUR + 1).toISOString(); }, 'first-send-deadline: fail'],
  ['conflicting receipt clock aliases', (f, s) => { Object.assign(receiptRun(s), { requestedAt: new Date(f.nfm + HOUR + 1).toISOString(), requestedAtMs: f.nfm + 120000 }); }, 'first-send-deadline: fail'],
  ['an in-window receipt requestedAt that disagrees with the top-level run', (f, s) => { receiptRun(s).requestedAt = f.nfm + 130000; }, 'first-send-deadline: fail'],
  ['a receipt startedAt that disagrees with the top-level run', (f, s) => { receiptRun(s).startedAt = new Date(f.nfm + 1).toISOString(); }, 'first-send-deadline: fail'],
  ['a receipt status for another child run', (_f, s) => { s.receipt.fleetReceipt.status.value = { ...s.receipt.fleetReceipt.status.value, childRunId: 'run-other' }; }, 'promotion: fail'],
  ['a top-level task whose latest terminal run is another run', (_f, s) => { s.reads.task.latestTerminalRunId = 'run-other'; }, 'submission-identity: fail'],
])('local-artifact promotion holds on %s', (_, change, code) => {
  const f = artifactFailover();
  const s = f.successor(evaluate);
  change(f, s);
  holds(s.verify(), code);
});

test.each([
  ['a receipt requestedAt agreeing with the top-level run', (f, s) => { receiptRun(s).requestedAt = new Date(f.nfm + 120000).toISOString(); }],
  ['a receipt row omitting clocks beside a timely top-level run', () => {}],
  ['a receipt-only timely requestedAt', (f, s) => { delete s.reads.recentRuns[0].requestedAt; receiptRun(s).requestedAt = f.nfm + 120000; }],
])('local-artifact promotion matches with %s', (_, change) => {
  const f = artifactFailover();
  const s = f.successor(evaluate);
  change(f, s);
  matched(s.verify());
});

test('a successor run with only startedAt in both readbacks stays unknown', () => {
  const f = artifactFailover();
  const s = f.successor(evaluate);
  delete s.reads.recentRuns[0].requestedAt;
  holds(s.verify(), 'first-send-deadline: unknown');
});

test('a repo top-level task whose latest terminal run is another run holds', () => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  s.reads.task.latestTerminalRunId = 'run-other';
  holds(s.verify(), 'submission-identity: fail');
});

// Round-4 repair (R3-M1 successor mirror): thread execution and provider labels on every successor source.
test.each([
  ['a successor run row provider label antigravity', (_f, s) => { s.reads.recentRuns[0].provider = 'antigravity'; }],
  ['a successor thread executedModel on another model', (_f, s) => { s.reads.thread.executedModel = 'claude-opus-5-5'; }],
  ['a successor task provider label antigravity', (_f, s) => { s.reads.task.provider = 'antigravity'; }],
])('repo split verification holds on %s', (_, change) => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  change(f, s);
  holds(s.verify());
});

test('a receipt run row provider label antigravity holds local-artifact promotion', () => {
  const f = artifactFailover();
  const s = f.successor(evaluate);
  receiptRun(s).provider = 'antigravity';
  holds(s.verify(), 'executed-model: fail');
});

test.each(['claude', 'claudeAgent'])('a successor run row provider label %s still matches', (label) => {
  const f = repoFailover();
  const s = f.successor(evaluate);
  s.reads.recentRuns[0].provider = label;
  matched(s.verify());
});
