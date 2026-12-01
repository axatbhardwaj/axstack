// Issue #799 (R5-M1, R5-M2): native destination and client-request attribution, and strict liveness
// field values, across both scope kinds. Positive admissions use only the test fixture signature.
import { expect, test } from 'bun:test';
import { evaluateFailover } from '../../../skills/axstack/scripts/dispatch-plan.js';
import { artifactFailover, repoFailover, report, SIGNATURES, states } from './failover-fixture.js';

const SCOPES = [
  ['repo', repoFailover],
  ['local-artifact', artifactFailover],
];
const HOLD = { 'exhaustion-attempt': 'fail', 'exhaustion-class': 'unknown', 'exhaustion-fresh': 'unknown' };
const task = (f) => f.e.failedAttempt.taskStatus;
const thread = (f) => f.e.failedAttempt.threadRead.thread;
const row = (f) => f.e.failedAttempt.threadRead.recentRuns[0];

// Agreeing latest pointers and a task-only failure time: only the change under test can block.
function fixture(factory) {
  const f = factory();
  thread(f).latestRunId = task(f).latestTerminalRunId = row(f).runId;
  delete row(f).completedAt;
  return f;
}

function verdict(f, expected, admitted = false) {
  const result = evaluateFailover(f.facts(), { quotaSignatures: SIGNATURES });
  expect(states(result.terms)).toMatchObject(expected);
  expect(Boolean(result.target)).toBe(admitted);
  expect(Boolean(result.pool)).toBe(admitted);
  return result;
}

const remote = (f, value) => {
  task(f).remoteChild = value;
};
const DESTINATION_CONFLICTS = [
  ['a remote child on another environment', (f) => remote(f, { environmentId: 'other-host', threadId: 'child-a1' })],
  [
    'a remote child naming another thread',
    (f) => remote(f, { environmentId: f.environment.environmentId, threadId: 'other-child' }),
  ],
  ['a remote child with a null environment', (f) => remote(f, { environmentId: null, threadId: 'child-a1' })],
  [
    'a remote child with a numeric thread',
    (f) => remote(f, { environmentId: f.environment.environmentId, threadId: 7 }),
  ],
  ...['child-a1', 7, true, []].map((value) => [
    `a malformed remote child ${JSON.stringify(value)}`,
    (f) => remote(f, value),
  ]),
  [
    'a different native client request',
    (f) => {
      task(f).clientRequestId = 'different-client-request';
    },
  ],
  [
    'a null native client request',
    (f) => {
      task(f).clientRequestId = null;
    },
  ],
];

const DESTINATION_CONTROLS = [
  ['an omitted remote child and client request', () => {}],
  ['a null remote child', (f) => remote(f, null)],
  [
    'a remote child naming the attempt host and submitted thread',
    (f) => remote(f, { environmentId: f.environment.environmentId, label: 'origin', threadId: 'child-a1' }),
  ],
  [
    'the primary client request',
    (f) => {
      task(f).clientRequestId = f.ar.primaryClientRequestId;
    },
  ],
];

const set = (pick, key, value) => [
  `${key}=${JSON.stringify(value)}`,
  (f) => {
    pick(f)[key] = value;
  },
];
const LIVENESS_CONFLICTS = [
  ...['paused', 'foo', 'working', 'waiting_for_children', 'completed', '', 7, true, {}].map((v) =>
    set(task, 'workState', v),
  ),
  ...[true, 'true', 'false', 0, 1, {}].map((v) => set(task, 'hasPendingQuestion', v)),
  ...[true, 'false', 0, 1, {}].map((v) => set(thread, 'blockedOnThreadWait', v)),
  ...[[{ id: 'bg' }], '', 0, 1, false, {}].map((v) => set(thread, 'pendingBackgroundTasks', v)),
  ...[2, -1, 0.5, '2', '0', false, []].map((v) => set(thread, 'pendingRequestCount', v)),
  ...[{ id: 'approval' }, {}, false, '', 0].map((v) => set(task, 'pendingApproval', v)),
  ...['paused', 'completed'].map((v) => set(thread, 'status', v)),
];

const LIVENESS_CONTROLS = [
  [
    'settled values',
    (f) => {
      Object.assign(task(f), { workState: 'result_available', hasPendingQuestion: false, pendingApproval: null });
      Object.assign(thread(f), {
        status: 'idle',
        pendingBackgroundTasks: [],
        blockedOnThreadWait: false,
        pendingRequestCount: 0,
      });
    },
  ],
  [
    'null values',
    (f) => {
      Object.assign(task(f), { workState: null, hasPendingQuestion: null, pendingApproval: null });
      Object.assign(thread(f), { pendingBackgroundTasks: null, blockedOnThreadWait: null, pendingRequestCount: null });
    },
  ],
  ['omitted values', () => {}],
];

// PR #810 R1: the saved primary request is part of the submitted identity, so an invalid saved ID
// never certifies attribution even when the native task echoes it or omits its own.
const INVALID_REQUESTS = [
  ['empty', () => ''],
  ['null', () => null],
  ['whitespace', () => '   '],
  ['numeric', () => 7],
  ['a foreign dispatch request', () => 'run-9:other-role:task-1:a1'],
  ['the bare dispatch key', (f) => f.dk],
  ['the successor key', (f) => f.e.successorKey],
];
const SAVED_REQUEST_CASES = INVALID_REQUESTS.flatMap(([label, value]) => [
  [
    `saved and native primary requests (${label})`,
    (f) => {
      f.ar.primaryClientRequestId = task(f).clientRequestId = value(f);
    },
  ],
  [
    `saved primary request (${label}) with an omitted native request`,
    (f) => {
      f.ar.primaryClientRequestId = value(f);
    },
  ],
]);
const UNKNOWN = {
  'exhaustion-run': 'unknown',
  'exhaustion-attempt': 'unknown',
  'exhaustion-class': 'unknown',
  'exhaustion-fresh': 'unknown',
};

for (const [scope, factory] of SCOPES) {
  test.each(SAVED_REQUEST_CASES)(`${scope}: %s fail the run and never attribute the failure`, (_, change) => {
    const f = fixture(factory);
    change(f);
    verdict(f, { 'exhaustion-run': 'fail', ...HOLD });
  });

  test(`${scope}: omitted saved and native primary requests hold run and attribution unknown`, () => {
    const f = fixture(factory);
    delete f.ar.primaryClientRequestId;
    delete task(f).clientRequestId;
    verdict(f, UNKNOWN);
  });

  test(`${scope}: a valid saved primary request with an omitted native request keeps all ten terms`, () => {
    const f = fixture(factory);
    delete task(f).clientRequestId;
    expect(f.ar.primaryClientRequestId).toBe(`${f.dk}:a1`);
    verdict(f, {}, true);
  });
}

for (const [scope, factory] of SCOPES) {
  test.each(DESTINATION_CONFLICTS)(`${scope}: %s fails the run and never attributes the failure`, (_, change) => {
    const f = fixture(factory);
    change(f);
    verdict(f, { 'exhaustion-run': 'fail', ...HOLD });
  });

  test.each(DESTINATION_CONTROLS)(`${scope}: %s keeps all ten terms`, (_, change) => {
    const f = fixture(factory);
    change(f);
    verdict(f, {}, true);
  });

  test(`${scope}: a mismatched client request never lends its row clock to freshness`, () => {
    const f = factory();
    task(f).clientRequestId = 'different-client-request';
    verdict(f, { 'exhaustion-run': 'fail', ...HOLD });
  });

  test.each(LIVENESS_CONFLICTS)(`${scope}: liveness %s contradicts the settled failure`, (_, change) => {
    const f = fixture(factory);
    change(f);
    verdict(f, { 'exhaustion-run': 'pass', ...HOLD });
  });

  test.each(LIVENESS_CONTROLS)(`${scope}: liveness %s keep all ten terms`, (_, change) => {
    const f = fixture(factory);
    change(f);
    verdict(f, {}, true);
  });

  test(`${scope}: the production CLI holds a remote child on another host on run and attempt terms`, () => {
    const f = fixture(factory);
    remote(f, { environmentId: 'other-host', threadId: 'child-a1' });
    const out = `${f.dir}/remote-host.json`;
    expect(f.admit(['--out', out]).status).toBe(2);
    const saved = report(out);
    expect(states(saved.terms)).toMatchObject({ 'exhaustion-run': 'fail', ...HOLD });
    expect(saved.target).toBeUndefined();
    expect(saved.pool).toBeUndefined();
  });
}
