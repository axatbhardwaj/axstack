import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';

const harness = new URL('./watch-backstops-engine.js', import.meta.url).pathname;
const shipped = new URL('../../skills/axstack/workflows/entries/axstack-watch-backstops.mjs', import.meta.url).pathname;

function replay(scenario = {}) {
  // Missing registration is observable in the prior package. The engine runs
  // the real registered entry once it exists, without a test-only entry point.
  if (!existsSync(shipped)) return { result: { decision: 'unregistered' } };
  const dir = mkdtempSync((process.env.TMPDIR ?? '/tmp') + '/axstack-watch-backstops-');
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'T3CODE_HOME'));
    const run = Bun.spawnSync([process.execPath, harness, shipped, dir, JSON.stringify(scenario)], { env, timeout: 20_000 });
    expect(run.stderr.toString()).toBe('');
    expect(run.exitCode).toBe(0);
    return JSON.parse(run.stdout.toString());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('wakes exactly the bound idle owner for hourly PR activity', () => {
  const replayed = replay();
  expect(replayed.result).toMatchObject({ decision: 'complete' });
  expect(replayed.agents).toEqual([{
    at: '2026-11-27T00:00:05.000Z',
    options: { thread: { threadId: replayed.ownerId },
      brief: `AXSTACK-WAKE axstack-watch-backstops@2 run ${replayed.runId}\nOwner ${replayed.ownerId} slot 1` },
    queue: 'started',
  }]);
  expect(replayed.triggers ?? []).toEqual([]);
});

test('a native binding with omitted default options matches an empty recorded option set', () => {
  const replayed = replay({ emptyOptions: true });
  expect(replayed.result.decision).toBe('complete');
  expect(replayed.agents).toHaveLength(1);
});

test('queues one backstop behind an unrelated busy owner turn', () => {
  const replayed = replay({ busy: true });
  expect(replayed.agents).toHaveLength(1);
  expect(replayed.agents[0].queue).toBe('queued');
});

test('runs four anchored timers with the native 5- and 60-minute wake cadence', () => {
  const replayed = replay({ cadence: true, rounds: 3 });
  expect(replayed.slots.map(({ due }) => due)).toEqual([['writer', 'recovery'], ['writer', 'recovery'], ['watch', 'autopilot']]);
  expect(replayed.agents.map(({ at }) => at)).toEqual([
    '2026-11-27T00:05:05.000Z', '2026-11-27T00:10:05.000Z', '2026-11-27T01:00:05.000Z',
  ]);
  expect(replayed.result.decision).toBe('complete');
});

test('after a 3h17m outage, one catch-up advances each timer to its latest due slot', () => {
  const replayed = replay({ outage: true, rounds: 2 });
  expect(replayed.slots.map(({ due, consumed }) => ({ due, consumed }))).toEqual([
    { due: ['watch', 'writer'], consumed: { watch: Date.parse('2026-11-27T03:00Z'), writer: Date.parse('2026-11-27T03:15Z') } },
    { due: ['writer'], consumed: { watch: Date.parse('2026-11-27T03:00Z'), writer: Date.parse('2026-11-27T03:20Z') } },
  ]);
  expect(replayed.agents.map(({ at }) => at)).toEqual(['2026-11-27T03:17:05.000Z', '2026-11-27T03:20:05.000Z']);
});

test('one claimed slot accepts a T3 resend after a failed owner turn and keeps the writer cadence', () => {
  const replayed = replay({ delivery: 'resend', rounds: 3 });
  expect(replayed.result.decision).toBe('complete');
  expect(replayed.agents.map(({ at }) => at)).toEqual([
    '2026-11-27T00:00:05.000Z', '2026-11-27T00:05:05.000Z', '2026-11-27T00:10:05.000Z',
  ]);
  expect(replayed.readbacks.map(({ observedMessages }) => observedMessages)).toEqual([2, 1, 1]);
});

test('two matching T3 messages without the exact slot claim cannot pass readback', () => {
  const replayed = replay({ guard: 'readback-claim-lost' });
  expect(replayed.result).toMatchObject({ decision: 'paused', step: 'wake-readback-1',
    reason: 'wake slot claim is unavailable or has another owner' });
  expect(replayed.agents).toHaveLength(1);
  expect(replayed.readbacks).toEqual([]);
});

test('readback rejects a claim for a different run with the same slot number', () => {
  const replayed = replay({ guard: 'readback-run-changed' });
  expect(replayed.result).toMatchObject({ decision: 'paused', step: 'wake-readback-1',
    reason: 'wake slot claim is unavailable or has another owner' });
  expect(replayed.agents).toHaveLength(1);
  expect(replayed.readbacks).toEqual([]);
});

for (const delivery of ['foreign-thread', 'agent-copy', 'non-server-copy']) {
  test('readback rejects same-text delivery with ' + delivery, () => {
    const replayed = replay({ delivery });
    expect(replayed.result).toMatchObject({ decision: 'paused', step: 'wake-readback-1',
      reason: 'wake delivery could not be read back' });
    expect(replayed.agents).toHaveLength(1);
    expect(replayed.readbacks).toEqual([]);
  });
}

for (const [guard, gap] of [
  ['owner-status-unknown', 'native owner status is unknown'],
  ['owner-queue-gap', 'native owner run coverage is unavailable'],
]) {
  test(`${guard} wakes with the gap even when a native event is present`, () => {
    const replayed = replay({ guard, native: 'simultaneous' });
    expect(replayed.result.decision).toBe('complete');
    expect(replayed.slots).toEqual([expect.objectContaining({ decision: 'wake', gap })]);
    expect(replayed.agents).toHaveLength(1);
  });
}

for (const status of ['parked', 'user-stopped', 'complete']) {
  test(`${status}: stop the run cleanly without waking`, () => {
    const replayed = replay({ status });
    expect(replayed.result.decision).toBe(status);
    expect(replayed.agents).toEqual([]);
  });
}

test('a native PR event arriving with the timer is the only wake', () => {
  for (const shadow of [true, false]) {
    const replayed = replay({ native: 'simultaneous', shadow });
    expect(replayed.slots).toEqual([expect.objectContaining({ decision: 'native', activity: 'pass' })]);
    expect(replayed.nativeEvents).toBe(1);
    expect(replayed.agents).toEqual([]);
  }
});

test('a parked owner with a native input request ends without delivery', () => {
  const replayed = replay({ status: 'parked', guard: 'owner-request' });
  expect(replayed.result.decision).toBe('parked');
  expect(replayed.agents).toEqual([]);
});

test('an old native event cannot consume a new slot', () => {
  const replayed = replay({ native: 'old' });
  expect(replayed.slots).toEqual([expect.objectContaining({ decision: 'wake', activity: 'fail' })]);
  expect(replayed.agents).toHaveLength(1);
});

test('caption text cannot create a native PR event', () => {
  const replayed = replay({ native: 'forged' });
  expect(replayed.slots).toEqual([expect.objectContaining({ decision: 'wake' })]);
  expect(replayed.agents).toHaveLength(1);
});

test('unknown activity coverage wakes with a fixed gap in the run and an IDs-only brief', () => {
  const replayed = replay({ activityGap: true });
  expect(replayed.slots).toEqual([expect.objectContaining({
    decision: 'wake', activity: 'unknown', gap: 'native PR message coverage is unavailable',
  })]);
  expect(replayed.agents).toHaveLength(1);
  expect(replayed.agents[0].options.brief.split('\n')).toEqual([
    `AXSTACK-WAKE axstack-watch-backstops@2 run ${replayed.runId}`, `Owner ${replayed.ownerId} slot 1`,
  ]);
});

test('shadow records would-wake and activity gaps without starting or queuing an agent', () => {
  const replayed = replay({ shadow: true, activityGap: true });
  expect(replayed.slots).toEqual([expect.objectContaining({ decision: 'wake', activity: 'unknown' })]);
  expect(replayed.agents).toEqual([]);
});

const guards = {
  'manifest-not-private': /private binding/,
  'binding-drift': /private binding/,
  'unsafe-path': /private binding/,
  'binding-not-private': /private binding/,
  'wrong-host': /local host/,
  'excluded-host': /local host/,
  'unsafe-owner': /identity/,
  'unsafe-run': /identity/,
  'receipt-missing': /owner receipt/,
  'wrong-receipt-owner': /owner receipt/,
  'unsafe-receipt-state': /owner receipt/,
  'missing-timer': /owner receipt/,
  'future-receipt': /owner receipt/,
  'owner-missing': /owner evidence/,
  'owner-archived': /archived/,
  'owner-protected': /protected/,
  'owner-request': /protected/,
  'owner-held-queue': /protected/,
  'owner-id-mismatch': /owner evidence/,
  'provider-mismatch': /binding/,
  'model-mismatch': /binding/,
  'options-mismatch': /binding/,
  'runtime-mismatch': /binding/,
  'project-mismatch': /binding/,
  'rpc-gap': /binding/,
  'receipt-binding-changed': /recorded owner binding/,
  'claim-conflict': /already has an active backstop/,
  'claim-raced': /already has an active backstop/,
  'prior-run-gap': /prior backstop state/,
  'slot-claim-lost': /wake slot claim/,
  'slot-claim-invalid': /wake slot claim/,
};

for (const [guard, reason] of Object.entries(guards)) {
  test(`guard ${guard} pauses the entry before any delivery`, () => {
    const replayed = replay({ guard });
    expect(replayed.result).toMatchObject({ decision: 'paused', reason: expect.stringMatching(reason) });
    expect(replayed.result.step).toBeString();
    expect(replayed.agents).toEqual([]);
  });
}

test('a terminal predecessor permits a new run after readback', () => {
  const replayed = replay({ prior: 'cancelled' });
  expect(replayed.result.decision).toBe('complete');
  expect(replayed.agents).toHaveLength(1);
});

test('an ambiguous delivery pauses without resending and a readback proves one delivery', () => {
  const ambiguous = replay({ delivery: 'missing' });
  expect(ambiguous.result).toMatchObject({ decision: 'paused', reason: expect.stringMatching(/wake delivery/) });
  expect(ambiguous.agents).toHaveLength(1);
  const accepted = replay({ delivery: 'ambiguous' });
  expect(accepted.result.decision).toBe('complete');
  expect(accepted.agents).toHaveLength(1);
});

test('delivery readback pauses when the owner binding changed during the wake', () => {
  const replayed = replay({ delivery: 'binding-changed' });
  expect(replayed.result).toMatchObject({ decision: 'paused', reason: expect.stringMatching(/binding/) });
  expect(replayed.agents).toHaveLength(1);
});

test('the owner can park while handling a delivered wake', () => {
  const replayed = replay({ delivery: 'parks' });
  expect(replayed.result.decision).toBe('parked');
  expect(replayed.agents).toHaveLength(1);
});

test('parking during native arbitration cancels the pending delivery', () => {
  const replayed = replay({ duringArbitration: 'parked' });
  expect(replayed.result.decision).toBe('parked');
  expect(replayed.agents).toEqual([]);
});

const keys = (replayed, kind) => replayed.ownerMessages.flatMap((message) =>
  message.split('\n').filter((line) => line.startsWith(kind + ' ')));

test('trimmed native history retains each unchanged screen and card', () => {
  const replayed = replay({
    rounds: 3, trimHistory: true, children: [{ hold: 'push' }],
  });
  expect(replayed.result.decision).toBe('complete');
  expect(keys(replayed, 'Screen')).toHaveLength(1);
  expect(keys(replayed, 'Card')).toHaveLength(1);
});

test('trimmed native history preserves A to B to A screen transitions', () => {
  const replayed = replay({
    rounds: 3, trimHistory: true, children: [{}],
    statusSequence: ['second step', 'keep working'],
  });
  const screens = keys(replayed, 'Screen');
  expect(screens).toHaveLength(3);
  expect(screens[2]).toBe(screens[0]);
  expect(screens[1]).not.toBe(screens[0]);
});

test('native resend repeats a pointer to one screen or card payload', () => {
  const replayed = replay({
    rounds: 2, trimHistory: true, delivery: 'resend',
    children: [{ hold: 'push' }],
  });
  const references = replayed.ownerMessages.filter((message) =>
    message.split('\n').some((line) => line.startsWith('Screen ')));
  expect(references).toHaveLength(2);
  expect(new Set(references).size).toBe(1);
  expect(references[0]).toContain('wake-slot-1');
  expect(replayed.slots.flatMap(({ payload }) =>
    payload?.screens ?? [])).toHaveLength(1);
  expect(replayed.slots.flatMap(({ payload }) =>
    payload?.cards ?? [])).toHaveLength(1);
});

test('shadow observes the relay and posts nothing on iobook', () => {
  const replayed = replay({
    shadow: true, host: 'iobook', children: [{ hold: 'read' }],
  });
  expect(replayed.result.decision).toBe('complete');
  expect(replayed.slots[0].payload.bounced).toHaveLength(1);
  expect(replayed.agents).toEqual([]);
});

test('real child producers and native ids keep bounced holds visible', () => {
  const replayed = replay({
    trimHistory: true, rounds: 2, nativeIds: true,
    children: [{ hold: 'read', native: true }],
  });
  const { childIds: [id], childMessages: [messages] } = replayed;
  expect(replayed.result.decision).toBe('complete');
  expect(replayed.slots[0].payload.screens[0].child).toBe(id);
  expect(replayed.slots[0].payload.bounced[0].child).toBe(id);
  expect(replayed.stateFiles).toContain('runs/child-1/decisions.handoff.json');
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain('Child ' + id + ' run ');
});

for (const workspace of ['workspace+build', 'workspace@build']) {
  test('discovers a real Git worktree with ' + workspace, () => {
    const replayed = replay({ children: [{ workspace, hold: 'read' }] });
    expect(replayed.slots[0].gap).toBeUndefined();
    expect(replayed.childMessages[0]).toHaveLength(1);
  });
}

for (const child of [
  { statusHold: true }, { hold: 'read', noRecord: true },
  { hold: 'read', cli: 'missing' }, { hold: 'read', cli: 'null' },
  { hold: 'read', cli: 'foreign' }, { hold: 'read', verified: false },
]) {
  test('unverified hold appears as an owner gap ' + JSON.stringify(child), () => {
    const replayed = replay({ children: [child] });
    expect(replayed.slots[0].gap).toBeString();
    expect(replayed.agents).toHaveLength(1);
    expect(replayed.childMessages[0]).toEqual([]);
  });
}

for (const change of ['run', 'lineage', 'receipt', 'status', 'snapshot',
  'record', 'route']) {
  test('rechecks ' + change + ' just before waking a child', () => {
    const replayed = replay({
      changeDuringDelivery: change, children: [{ hold: 'read' }],
    });
    expect(replayed.slots[0].payload.bounced).toHaveLength(1);
    expect(replayed.childMessages[0]).toEqual([]);
  });
}

test('child projection loss retries the bounce on the next tick', () => {
  const replayed = replay({
    rounds: 2, writer: true, dropChildDuringDelivery: true, children: [{ hold: 'read' }],
  });
  expect(replayed.childMessages[0]).toHaveLength(1);
  expect(replayed.agents.at(-1).at).toBe('2026-11-27T00:05:05.000Z');
});

test('owner parking during delivery prevents the child wake', () => {
  const replayed = replay({
    delivery: 'parks', children: [{ hold: 'read' }],
  });
  expect(replayed.result.decision).toBe('parked');
  expect(replayed.slots[0].payload.bounced).toHaveLength(1);
  expect(replayed.childMessages[0]).toEqual([]);
});

const firstTick = '2026-11-27T00:00:05.000Z';
const secondTick = '2026-11-27T00:05:05.000Z';

function expectGapWake(replayed, at) {
  const wakes = replayed.agents.filter((agent) => agent.at === at);
  expect(wakes.map(({ options }) => options.thread.threadId))
    .toEqual([replayed.ownerId]);
  expect(wakes[0].options.brief.split('\n')).toEqual([
    `AXSTACK-WAKE axstack-watch-backstops@2 run ${replayed.runId}`,
    `Owner ${replayed.ownerId} slot 1`,
  ]);
}

for (const prefix of ['wake-slot-', 'wake-readback-']) {
  test('unreadable history in ' + prefix + ' sends only an owner gap wake', () => {
    const replayed = replay({
      rounds: 2, writer: true, children: [{ hold: 'read' }],
      hideDuringStep: { prefix, nth: 1, messagesOnly: true },
    });
    expectGapWake(replayed, firstTick);
    const resumed = replayed.agents.filter(({ at }) => at === secondTick);
    expect(resumed.map(({ options }) => options.thread.threadId))
      .toEqual([replayed.ownerId, replayed.childIds[0]]);
    expect(resumed[0].options.brief).toContain('Screen ' + replayed.childIds[0]);
  });
}

test('a missing owner projection defers the bounce until its screen arrives', () => {
  const replayed = replay({
    rounds: 2, writer: true, children: [{ hold: 'read' }],
    hideDuringStep: { prefix: 'wake-readback-', nth: 1 },
  });
  expect(replayed.agents.filter(({ at }) => at === firstTick)).toEqual([]);
  expect(replayed.agents.map(({ options }) => options.thread.threadId))
    .toEqual([replayed.ownerId, replayed.childIds[0]]);
  expect(replayed.ownerMessages[0]).toContain('Screen ' + replayed.childIds[0]);
});

test('an activity gap with a child sends a single IDs-only wake', () => {
  const replayed = replay({ activityGap: true, children: [{ hold: 'read' }] });
  expectGapWake(replayed, firstTick);
  expect(replayed.slots[0].keys).toEqual([]);
  expect(replayed.childMessages[0]).toEqual([]);
});

test('a replacement run with unreadable history cannot repeat sent keys', () => {
  const replayed = replay({
    failAck: true, rerun: 1, replaceRun: true, children: [{ hold: 'push' }],
    hideDuringStep: { prefix: 'wake-slot-', nth: 1, attempt: 2, messagesOnly: true },
  });
  expect(replayed.results[0].reason).toContain('failure after send');
  expect(replayed.result.decision).toBe('complete');
  expect(replayed.ownerMessages).toHaveLength(2);
  expect(replayed.ownerMessages[1].split('\n')).toHaveLength(2);
  expect(keys(replayed, 'Screen')).toHaveLength(1);
  expect(keys(replayed, 'Card')).toHaveLength(1);
});

test('a native send receipt preserves its key when readback loses the window', () => {
  const replayed = replay({
    rounds: 2, writer: true, trimHistory: true, children: [{ hold: 'push' }],
    dropHistoryAfterSend: true,
  });
  expect(replayed.result.decision).toBe('complete');
  expect(keys(replayed, 'Screen')).toHaveLength(1);
  expect(keys(replayed, 'Card')).toHaveLength(1);
});

test('unknown owner history at child recheck delays a confirmed bounce', () => {
  const replayed = replay({
    rounds: 3, writer: true, dropChildDuringDelivery: true,
    children: [{ hold: 'read' }],
    hideDuringStep: { prefix: 'recheck-child-', nth: 2, messagesOnly: true },
  });
  expect(replayed.childMessages[0]).toHaveLength(1);
  const childWake = replayed.agents.find(({ options }) =>
    options.thread.threadId === replayed.childIds[0]);
  expect(childWake.at).toBe('2026-11-27T00:10:05.000Z');
  expect(keys(replayed, 'Screen')).toHaveLength(1);
});

test('a confirmed screen trimmed from history permits one child wake', () => {
  const replayed = replay({
    rounds: 3, writer: true, trimHistory: true, dropChildDuringDelivery: true,
    children: [{ hold: 'read' }],
  });
  expect(replayed.childMessages[0]).toHaveLength(1);
  const childWake = replayed.agents.find(({ options }) =>
    options.thread.threadId === replayed.childIds[0]);
  expect(childWake.at).toBe(secondTick);
  expect(keys(replayed, 'Screen')).toHaveLength(1);
});

test('a trimmed screen with a different stored fingerprint blocks the child wake', () => {
  const replayed = replay({
    rounds: 2, writer: true, trimHistory: true, children: [{ hold: 'read' }],
    hideDuringStep: { prefix: 'recheck-child-', nth: 1, target: 'child' },
    changeDuringDelivery: 'screen', changeOnSlot: 2,
  });
  expect(replayed.slots[1].payload.bounced).toHaveLength(1);
  expect(replayed.slots[1].payload.screens).toEqual([]);
  expect(replayed.childMessages[0]).toEqual([]);
  expect(keys(replayed, 'Screen')).toHaveLength(1);
});

test('an unsent card is recomputed after owner history becomes readable', () => {
  const replayed = replay({
    rounds: 2, children: [{ hold: 'push' }, {}],
    hideDuringStep: { prefix: 'wake-readback-', nth: 1 },
    siblingSequence: [{ working: true, next: 'second step' }],
  });
  expect(replayed.slots[0].payload.cards).toHaveLength(1);
  expect(replayed.result.decision).toBe('complete');
  expect(keys(replayed, 'Card')).toEqual([]);
});

test('recovers child send keys before retrying an unchanged hold', () => {
  const replayed = replay({
    failAck: 'child', rerun: 1, children: [{ hold: 'read' }],
  });
  expect(replayed.results[0].reason).toContain('failure after send');
  expect(replayed.result.decision).toBe('complete');
  expect(replayed.childMessages[0]).toHaveLength(1);
});

for (const sibling of [{ hidden: true }, { working: true }]) {
  test('defers cards when a sibling is ' + Object.keys(sibling)[0], () => {
    const replayed = replay({ children: [{ hold: 'push' }, sibling] });
    expect(keys(replayed, 'Card')).toEqual([]);
    expect(keys(replayed, 'Screen')).toContainEqual(
      expect.stringContaining(replayed.childIds[0]));
  });
}

for (const hideHolder of [true, false]) {
  test('temporary deferral preserves the last card, hidden=' + hideHolder,
    () => {
      const replayed = replay({
        rounds: 3, trimHistory: true, children: [{ hold: 'push' }, {}],
        siblingSequence: [
          { working: true, hideHolder, next: 'second step' },
          { working: false, next: 'keep working' },
        ],
      });
      expect(keys(replayed, 'Card')).toHaveLength(1);
    });
}

for (const betweenRuns of ['sibling', 'hideSibling']) {
  test('recovers sent keys before retrying with ' + betweenRuns, () => {
    const replayed = replay({
      failAck: true, betweenRuns, rerun: 1, children: [{ hold: 'push' }, {}],
    });
    expect(replayed.results[0].reason).toContain('failure after send');
    expect(replayed.result.decision).toBe('complete');
    expect(keys(replayed, 'Card')).toHaveLength(1);
    expect(keys(replayed, 'Screen').filter((key) =>
      key.includes(replayed.childIds[0]))).toHaveLength(1);
  });
}

test('verified terminal v1 lease permits the v2 workflow to take over', () => {
  const replayed = replay({ prior: 'completed', priorVersion: 1 });
  expect(replayed.result.decision).toBe('complete');
  expect(replayed.ownerMessages[0]).toContain('axstack-watch-backstops@2');
  expect(replay({ prior: 'running', priorVersion: 1 }).agents).toEqual([]);
});

for (const [prs, wake] of [['same', false], ['queue-moved', true],
  ['no-watermark', true]]) {
  test('PR backstop follows the current facts for ' + prs, () => {
    const replayed = replay({ prs });
    expect(replayed.slots[0].prFilter).toBe(wake ? 'wake' : 'skip');
    expect(replayed.agents).toHaveLength(wake ? 1 : 0);
  });
}
