import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { makeTempRoot } from '../installer/helpers.js';
import { derivePlacement } from
  '../../skills/axstack/scripts/placement-reserve.js';
import { compareFinal, compareInitial, verifyRemoteCancel } from
  '../../skills/axstack/scripts/remote-reconcile.js';
import { rankPlacement } from '../../tools/axnet-load/lib.js';
import { parsePlacementEvidence } from
  '../../tools/axnet-load/placement-evidence.js';

const NOW = Date.parse('2026-12-20T01:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const CHECK_AT = iso(NOW + 100);
const driver = { environmentId: 'origin-env', threadId: 'driver' };
const RUN = 'driver-run-one';
const WAKE = 'driver-run-two';
const HOST = 'iobox';
const POOL = 'shared-openai';
const BASE = 'f0adc8b9d0db98287e67cc6f5f5607e6415dbdd8';
const HEAD = 'a'.repeat(40);
const BRIEF = 'b'.repeat(64);
const LABEL = 'Fixture peer';
const PROBE = {
  ok: true, probe: 'ssh', cpus: 8, load: [0, 0, 0],
  memTotalBytes: 32 * 1024 ** 3, memAvailableBytes: 30 * 1024 ** 3,
  ioPsi: [0, 0, 0], diskIops: 0,
};

function evidenceFor(paths, now = NOW, base = BASE, head = HEAD) {
  const local = {
    host: 'io', environmentId: driver.environmentId,
    projectId: 'origin-project', checkoutPath: '/fixture/origin',
  };
  const scope = {
    parentThreadId: driver.threadId, grantId: 'grant',
    briefDigest: BRIEF,
    repo: 'github.com/owner/axstack', base, requiredHead: head,
    ref: 'refs/heads/topic', paths,
    dependencies: [{ id: 'check-base', state: 'verified' }],
  };
  const target = {
    role: 'axstack-reviewer', model: 'gpt-6.3-astra',
    options: { reasoningEffort: 'high' }, runtimeMode: 'full-access',
  };
  const stamp = {
    clock: 'driver', observedAt: now - 100, expiresAt: now + 59_900,
  };
  const routes = [HOST, local.host].map((host) => {
    const peer = host === HOST;
    const projectId = peer ? 'peer-project' : local.projectId;
    const environmentId = peer ? 'peer-env' : local.environmentId;
    const checkoutPath = peer ? '/fixture/peer' : local.checkoutPath;
    const binding = {
      ...target, projectId, environmentId, providerInstanceId: 'codex',
      lab: 'openai', quotaPoolId: POOL, isolation: 'shared',
    };
    return {
      host, environmentId, projectId, binding,
      ...(peer ? { clockBrackets: [
        { sentAt: now - 200, receivedAt: now - 200, peerAt: now - 200 },
        { sentAt: now, receivedAt: now, peerAt: now },
      ] } : {}),
      fleet: {
        ...stamp, clock: peer ? 'peer' : 'driver',
        policy: { state: 'observed', accepts: [], denies: [] },
        projects: [{
          cursor: null, nextCursor: null,
          entries: [{ id: projectId, repo: scope.repo, checkoutPath }],
        }],
        access: {
          parentEnvironmentId: local.environmentId,
          tailnet: true, delegate: true, parentRead: true,
        },
        inputs: {
          scope, checkoutPath, immutable: true, clean: true,
          basePublished: true, headPublished: true, stacked: false,
        },
      },
      dispatch: { ...stamp, source: 'axstack-dispatch', binding },
    };
  });
  const slots = [{ host: HOST }, { host: 'io' }, { lab: 'openai' }]
    .map((scope) => ({
      ...stamp, scope, limit: 3, occupied: 0, reserved: 0,
      source: 'placement-fixture', authority: 'fixture',
    }));
  const quotaPools = [{
    ...stamp, expiresAt: now + 89_900, id: POOL, lab: 'openai',
    source: 'axstack-quota', state: 'ok',
    windowElapsedPct: 60, usedPct: 30,
  }];
  return {
    schemaVersion: 1, local, routes, slots, quotaPools,
    work: {
      actor: 'driver', grantVerified: true, remoteAllowed: true,
      scope, target, runtime: 'standard', heavyCpu: false,
      unattended: false, additionalClasses: [], writerLabs: ['claude'],
    },
  };
}

function rank(evidence, now = NOW) {
  if (!evidence) return null;
  const parsed = parsePlacementEvidence(
    new TextEncoder().encode(JSON.stringify(evidence)),
  );
  return rankPlacement({
    evidence: parsed, localHost: 'io', now, pool: [HOST, 'io'],
    manifest: [{ hostname: HOST }, { hostname: 'io' }],
    samples: {
      [HOST]: { ...PROBE, sampledAt: now },
      io: { ...PROBE, sampledAt: now },
    },
    maxLoad: 0.8, minMemGib: 8,
  }).placement.routes[0] ?? null;
}

function savedAttempt(evidence, sequence, runId, at) {
  const { binding, fleet } = evidence.routes[0];
  const scope = evidence.work.scope;
  const { lab, quotaPoolId, ...target } = binding;
  expect([lab, quotaPoolId]).toEqual(['openai', POOL]);
  return {
    schemaVersion: 1, attemptId: `attempt-${sequence}`,
    clientRequestId: `key-${sequence}`, marker: `marker-${sequence}`,
    parent: { ...driver, runId }, savedAt: iso(at),
    target: {
      ...target, label: LABEL, projectPath: fleet.inputs.checkoutPath,
      role: 'review',
    },
    inputs: {
      grantId: scope.grantId, briefSha256: scope.briefDigest,
      repository: 'owner/axstack', base: scope.base,
      head: scope.requiredHead, paths: scope.paths,
    },
    writerLabs: evidence.work.writerLabs,
  };
}

function search(attempt, row, at = NOW + 100) {
  const now = iso(at);
  const page = { cursor: null, nextCursor: null, records: [] };
  return {
    parentHistory: {
      ...attempt.parent, observedAt: now,
      pages: [structuredClone(page)],
    },
    peerHistory: {
      environmentId: attempt.target.environmentId,
      projectId: attempt.target.projectId, label: LABEL,
      observedAt: now,
      pages: row ? [{ ...page, nextCursor: 'later-page' }, {
        cursor: 'later-page', nextCursor: null, records: [row],
      }] : [page],
    },
  };
}

function peer(attempt, status = 'running', settled = false) {
  const { target } = attempt;
  const { environmentId, projectId, model } = target;
  const { providerInstanceId } = target;
  const active = status === 'running';
  const threadId = `peer-${attempt.attemptId}`;
  const runId = `run-${threadId}`;
  const link = `[Fixture](t3-thread://v2/${environmentId}/${threadId})`;
  const observedAt = iso(NOW + 80);
  const bound = { environmentId, threadId, runId,
    attemptId: attempt.attemptId, observedAt };
  const thread = {
    threadId, link, projectId, delegatedFrom: {
      environmentId: driver.environmentId, threadId: driver.threadId,
    },
    status, providerInstanceId, model, runtimeMode: target.runtimeMode,
    worktreePath: null, latestRunId: runId, runCount: 1, itemCount: 3,
    activeRunId: active ? runId : null, settled: false,
    pendingRequestCount: 0, pendingBackgroundTasks: [],
  };
  const run = {
    runId, ordinal: 1, status, providerInstanceId, model,
    executedModel: `${model}-high`, requestedAt: iso(NOW + 20),
    startedAt: iso(NOW + 25),
    completedAt: active ? null : iso(NOW + 50),
  };
  const message = {
    visibility: 'local', sourceThreadId: threadId, runId,
    status: 'completed', textTruncated: false,
  };
  const answer = 'Inert scoped review result';
  return {
    peer: {
      environmentId, label: LABEL, observedAt,
      pages: [
        { afterPosition: -1, read: {
          thread, recentRuns: [run],
          items: [{
            itemId: 'notice', position: 0, type: 'notification',
          }],
          nextPosition: 0, hasMore: true,
        } },
        { afterPosition: 0, read: {
          thread, recentRuns: [], items: [
            { ...message, itemId: 'prompt', position: 1,
              type: 'user_message',
              text: ['Fixture task',
                `Placement-Original: ${attempt.marker}`].join('\n'),
            },
            { ...message, itemId: 'answer', position: 2,
              type: 'assistant_message', text: answer },
          ],
          nextPosition: 2, hasMore: false,
        } },
      ],
    },
    witnesses: {
      inputs: {
        ...bound, source: 'verified-inputs', options: target.options,
        assignment: {
          ...attempt.inputs, parent: attempt.parent, role: target.role,
        },
        workspace: {
          projectId, projectPath: target.projectPath,
          isolation: 'shared', worktreePath: null,
        },
      },
      effects: { ...bound, source: 'verified-effects', settled },
      output: {
        ...bound, source: 'verified-output', itemId: 'answer',
        textSha256: new Bun.CryptoHasher('sha256')
          .update(answer).digest('hex'),
        head: attempt.inputs.head, paths: [],
      },
    },
  };
}

function received(attempt, row) {
  const { thread, recentRuns: [run] } = row.peer.pages[0].read;
  const { target } = attempt;
  const active = run.status === 'running';
  const task = {
    taskId: `task-${attempt.attemptId}`, childThreadId: null,
    childRunId: null, latestTerminalRunId: null,
    remoteChild: {
      environmentId: target.environmentId, label: LABEL,
      threadId: thread.threadId, runId: run.runId,
    },
    link: thread.link, status: run.status, hasPendingChildRuns: false,
    workState: active ? 'working' : 'result_available',
    latestTerminalStatus: active ? null : run.status,
    providerInstanceId: target.providerInstanceId, model: target.model,
    executedModel: run.executedModel,
    options: Object.entries(target.options).map(([id, value]) => ({
      id, value,
    })),
  };
  return {
    ...row, task, receipt: {
      attemptId: attempt.attemptId, parent: attempt.parent,
      marker: attempt.marker, clientRequestId: attempt.clientRequestId,
      result: task,
    },
  };
}

function transport() {
  const calls = [];
  const peers = [];
  return {
    calls, peers,
    delegate(attempt, interrupt) {
      calls.push(attempt.attemptId);
      peers.push(peer(attempt));
      if (interrupt) throw Error('interrupted inside delegate_task');
    },
  };
}

const emptyStore = () => ({
  items: [], runs: [], closures: [], reconciliations: [],
});

function append(store, runId, kind, fields, now = NOW) {
  const position = store.items.length;
  const item = {
    position, itemId: `item-${position}`,
    sourceThreadId: driver.threadId, runId, type: 'assistant_message',
    visibility: 'local', createdBy: 'agent', creationSource: 'provider',
    status: 'completed', textTruncated: false, updatedAt: iso(now),
    text: JSON.stringify({
      schema: 'axstack-placement/1', kind, ...fields,
    }),
  };
  store.items.push(item);
  return item;
}

function recordCall(store, attempt, reservationId, runId, at) {
  const item = append(store, runId, 'activity', {}, at);
  item.type = 'dynamic_tool';
  item.text = JSON.stringify({
    toolName: 't3-code-direct.delegate_task',
    input: {
      clientRequestId: attempt.clientRequestId,
      task: [
        'Fixture launch',
        `Placement-Reservation: ${reservationId}`,
        `Placement-Original: ${attempt.marker}`,
      ].join('\n'),
    },
  });
}

function activity(store, now) {
  const items = structuredClone(store.items);
  const thread = { threadId: driver.threadId, itemCount: items.length };
  const pages = [];
  for (let i = 0; i < items.length || i === 0; i += 2) {
    const batch = items.slice(i, i + 2);
    pages.push({ afterPosition: i - 1, read: {
      thread, items: batch,
      nextPosition: batch.at(-1)?.position ?? null,
      hasMore: i + 2 < items.length,
    } });
  }
  return {
    pages, boundary: {
      position: items.length - 1, itemId: items.at(-1)?.itemId ?? null,
      observedAt: now,
    },
  };
}

function coverageFor(evidence) {
  const cover = ({ observedAt, expiresAt }) => ({
    observedAt, expiresAt, limit: 3,
    occupied: 0, disjoint: 0, included: [],
  });
  return {
    slots: evidence.slots.map((slot) => ({
      ...cover(slot), limit: slot.limit, scope: slot.scope,
    })),
    pools: evidence.quotaPools.map((pool) => ({
      ...cover(pool), id: pool.id,
    })),
  };
}

function derive(store, evidence, options = {}) {
  const now = options.now ?? NOW + 100;
  return derivePlacement({
    evidence, driver, now, history: activity(store, now),
    verifiedRuns: store.runs, coverage: coverageFor(evidence),
    closures: store.closures, reconciliations: store.reconciliations,
    ...options,
  });
}

function driverRun(
  runId, store, wire, startAt = NOW, verification = {},
) {
  store.runs.push({ ...driver, runId });
  // Only a new save in this uninterrupted run populates this map.
  const unconsumed = new Map();

  function reserve(evidence, reservationId) {
    const facts = derive(store, evidence, {
      ...verification, now: startAt,
    });
    const picked = rank(facts.evidence, startAt);
    if (!picked) return null;
    const route = evidence.routes.find(({ host }) =>
      host === picked.host);
    return append(store, runId, 'reserve', {
      reservationId, host: picked.host, binding: picked.binding,
      scope: evidence.work.scope, label: LABEL,
      projectPath: route.fleet.inputs.checkoutPath,
      writerLabs: evidence.work.writerLabs,
    }, startAt);
  }

  function submit(evidence, reservationId, at, interrupt) {
    const derived = derive(store, evidence, {
      ...verification, forReservation: reservationId, now: at,
    });
    const row = derived.reservations.find(({ id }) =>
      id === reservationId);
    const attempt = unconsumed.get(reservationId);
    const picked = rank(derived.evidence, at);
    if (!attempt || row?.save?.item.runId !== runId
      || row.save.record.attempt.attemptId !== attempt.attemptId
      || row.submissionCount !== 0 || !picked
      || picked.host !== row.reservation.host
      || !Bun.deepEquals(picked.binding, row.reservation.binding)
      || !(at < row.recheck.record.expiresAt)) return false;
    unconsumed.delete(reservationId);
    wire.delegate(attempt, interrupt);
    recordCall(store, attempt, reservationId, runId, at);
    return true;
  }

  function save(evidence, reservationId, sequence, stopBeforeSave) {
    const at = startAt + 5;
    const derived = derive(store, evidence, {
      ...verification, forReservation: reservationId, now: at,
    });
    const row = derived.reservations.find(({ id }) =>
      id === reservationId);
    if (!row || row.closed || row.conflict || row.save
      || row.recheck?.record.outcome === 'fail') {
      return null;
    }
    const picked = rank(derived.evidence, at);
    const pass = picked?.host === row.reservation.host
      && Bun.deepEquals(picked.binding, row.reservation.binding);
    const recheck = append(store, runId, 'recheck', {
      reservationId, reservationItemId: row.itemId,
      outcome: pass ? 'pass' : 'fail', expiresAt: startAt + 40,
    }, at);
    if (!pass || stopBeforeSave) return null;
    const attempt = savedAttempt(evidence, sequence, runId, at + 1);
    append(store, runId, 'save', {
      reservationId, recheckItemId: recheck.itemId, attempt,
    }, at + 1);
    unconsumed.set(reservationId, attempt);
    return attempt;
  }

  return { reserve, save, submit };
}

function observe(store, reservationId, evidence) {
  store.reconciliations.push({
    reservationId, observedAt: NOW + 100,
    throughItemId: store.items.at(-1)?.itemId,
    evidence,
  });
}

function start(evidence, store, wire, interrupt = false) {
  const run = driverRun(RUN, store, wire);
  expect(run.reserve(evidence, 'first')).toBeTruthy();
  const attempt = run.save(evidence, 'first', 'first');
  expect(attempt?.attemptId).toBe('attempt-first');
  if (interrupt !== 'before') {
    const at = NOW + 10;
    const submitted = run.submit(evidence, 'first', at, interrupt);
    expect(submitted).toBe(true);
  }
  return attempt;
}

test('wake cannot submit again after peer start before receipt', () => {
  const store = emptyStore();
  const wire = transport();
  const evidence = evidenceFor(['src/first']);
  expect(() => start(evidence, store, wire, true))
    .toThrow('interrupted inside delegate_task');
  expect(wire.peers).toHaveLength(1);
  expect(store.items).toHaveLength(3);

  const replay = structuredClone(store);
  const wake = driverRun(WAKE, replay, wire, NOW + 110);
  wake.submit(evidence, 'first', NOW + 11, false);
  expect(wire.calls).toEqual(['attempt-first']);
  expect(wire.peers).toHaveLength(1);
  const attempt = JSON.parse(replay.items[2].text).attempt;
  observe(replay, 'first', search(attempt, wire.peers[0]));
  const recovered = derive(replay, evidence);
  expect(recovered.reservations).toMatchObject([{
    id: 'first', charged: true, submissionCount: 0,
    receipt: { ok: true, state: 'live', original: { taskId: null } },
  }]);
  expect(recovered.pools).toMatchObject([{ held: 1, occupied: 0 }]);
  expect(rank(recovered.evidence)).toBeNull();

  const sibling = evidenceFor(['src/sibling']);
  expect(wake.reserve(sibling, 'sibling')).toBeTruthy();
  expect(wake.save(sibling, 'sibling', 'sibling')).toBeTruthy();
  expect(wake.submit(sibling, 'sibling', NOW + 120, false)).toBe(true);
  expect(wire.calls).toEqual(['attempt-first', 'attempt-sibling']);
  expect(wire.peers).toHaveLength(2);
  expect(derive(replay, sibling, { now: NOW + 120 }).pools)
    .toMatchObject([{ held: 2 }]);
});

test('interruption before the call keeps the save charged',
  () => {
    const store = emptyStore();
    const wire = transport();
    const evidence = evidenceFor(['src/first']);
    const attempt = start(evidence, store, wire, 'before');
    const replay = structuredClone(store);
    const wake = driverRun(WAKE, replay, wire);
    observe(replay, 'first', search(attempt));
    expect(derive(replay, evidence).reservations).toMatchObject([{
      charged: true, receipt: { state: 'unresolved' },
    }]);
    // The rank, passing recheck and save are still fresh at this wake.
    expect(wake.submit(evidence, 'first', NOW + 10, false)).toBe(false);
    expect(wire.calls).toEqual([]);
  });

test('fresh original facts reopen a held assignment through the ranker',
  () => {
    const store = emptyStore();
    const evidence = evidenceFor(['src/first'], NOW - 60_001);
    for (const route of evidence.routes) {
      route.fleet.expiresAt = NOW + 10;
    }
    const stale = derive(store, evidence, { now: NOW });
    expect(rank(stale.evidence)).toBeNull();
    expect(rank(derive(store, evidenceFor(['src/first'])).evidence,
      NOW + 100)?.host).toBe(HOST);
  });

test('recheck and submit can use a prior run reservation once', () => {
  const store = emptyStore();
  const evidence = evidenceFor(['src/first']);
  const wire = transport();
  const first = driverRun(RUN, store, wire);
  const reserved = first.reserve(evidence, 'first');
  expect(derive(store, evidence).reservations).toMatchObject([{
    itemId: reserved.itemId, runId: RUN, charged: true, save: null,
  }]);
  expect(first.save(evidence, 'first', 'unused', true)).toBeNull();
  const next = driverRun(WAKE, store, wire, NOW + 1);
  const attempt = next.save(evidence, 'first', 'first');
  expect(next.submit(evidence, 'first', NOW + 10, false)).toBe(true);
  expect(next.submit(evidence, 'first', NOW + 10, false)).toBe(false);
  const replay = structuredClone(store);
  expect(driverRun('third-run', replay, wire)
    .submit(evidence, 'first', NOW + 11, false)).toBe(false);
  expect(derive(replay, evidence).reservations).toMatchObject([{
    itemId: reserved.itemId, runId: RUN, charged: true,
    submissionCount: 1,
    recheck: { item: { runId: WAKE } },
    save: { item: { runId: WAKE }, record: { attempt } },
  }]);
  expect(wire.calls).toEqual(['attempt-first']);
});

function failedRecheck(store, evidence, wire) {
  const run = driverRun(RUN, store, wire);
  const reserved = run.reserve(evidence, 'first');
  const stale = evidenceFor(evidence.work.scope.paths, NOW - 61_000);
  expect(run.save(stale, 'first', 'first')).toBeNull();
  const recheck = store.items.at(-1);
  expect(JSON.parse(recheck.text).outcome).toBe('fail');
  return {
    reservationId: 'first', reservationItemId: reserved.itemId,
    recheckItemId: recheck.itemId, throughItemId: recheck.itemId,
    zeroSubmissions: true, laterSubmissionPossible: false,
  };
}

test('failed recheck closes with verified zero-call coverage', () => {
  const evidence = evidenceFor(['src/first']);
  const store = emptyStore();
  const wire = transport();
  const proof = failedRecheck(store, evidence, wire);
  expect(derive(store, evidence).reservations).toMatchObject([{
    charged: true, closed: false,
  }]);
  store.closures.push(proof);
  const partial = activity(store, NOW + 100);
  partial.pages[0].read.hasMore = true;
  const incomplete = derive(store, evidence, { history: partial });
  expect(incomplete.hold).toBeTruthy();
  expect(incomplete.reservations[0].charged).toBe(true);
  const stale = derive(store, evidence, {
    history: activity(store, NOW + 100), now: NOW + 60_100,
  });
  expect(stale.reservations[0]).toMatchObject({
    charged: true, closed: true,
  });
  const replay = structuredClone(store);
  expect(derive(replay, evidence).reservations).toMatchObject([{
    charged: false, closed: true,
  }]);
  const wake = driverRun(WAKE, replay, wire, NOW + 110);
  expect(wake.save(evidence, 'first', 'again')).toBeNull();
  expect(wake.reserve(evidence, 'fresh')).toBeTruthy();
  expect(wake.save(evidence, 'fresh', 'fresh')).toBeTruthy();
  expect(wake.submit(evidence, 'fresh', NOW + 120, false)).toBe(true);
  expect(wire.calls).toEqual(['attempt-fresh']);
});

test.each(['before closure', 'after closure', 'later call'])(
  'linked activity %s holds the reservation', (when) => {
    const evidence = evidenceFor(['src/first']);
    const store = emptyStore();
    const wire = transport();
    const proof = failedRecheck(store, evidence, wire);
    const attempt = savedAttempt(evidence, 'first', RUN, NOW + 6);
    if (when === 'later call') {
      recordCall(store, attempt, 'first', RUN, NOW + 7);
    } else {
      const row = append(store, RUN, 'save', {
        reservationId: 'first', recheckItemId: proof.recheckItemId,
        attempt,
      }, NOW + 6);
      if (when === 'before closure') proof.throughItemId = row.itemId;
    }
    store.closures.push(proof);
    expect(derive(store, evidence).reservations).toMatchObject([{
      closed: when !== 'before closure', charged: true, conflict: true,
    }]);
    const wake = driverRun(WAKE, structuredClone(store), wire);
    expect(wake.submit(evidence, 'first', NOW + 10, false)).toBe(false);
    expect(wire.calls).toEqual([]);
  },
);

test.each([
  ['child recheck', 'recheck', { sourceThreadId: 'child' }],
  ['sent recheck', 'recheck', { creationSource: 'mcp',
    senderThreadId: 'side-thread' }],
  ['child release', 'release', { sourceThreadId: 'child' }],
  ['sent release', 'release', { creationSource: 'mcp' }],
  ['quoted release', 'release', { quote: true }],
  ['runless release', 'release', { runId: null }],
  ['unverified recheck run', 'recheck', { runId: 'unknown-run' }],
  ['truncated recheck', 'recheck', { textTruncated: true }],
  ['duplicate key', 'recheck', { duplicate: true }],
])('replay keeps the charge for %s', (_label, kind, mutation) => {
  const store = emptyStore();
  const evidence = evidenceFor(['src/first']);
  const wire = transport();
  const first = driverRun(RUN, store, wire);
  const reservation = first.reserve(evidence, 'first');
  const row = append(store, RUN, kind, {
    reservationId: 'first', reservationItemId: reservation.itemId,
    outcome: 'fail', expiresAt: NOW,
  }, NOW + 1);
  const { quote, duplicate, ...changes } = mutation;
  Object.assign(row, changes);
  if (quote) row.text = `The child said: "${row.text}"`;
  if (duplicate) {
    row.text = row.text.replace('"kind":', '"kind":"release","kind":');
  }
  store.closures.push({
    reservationId: 'first', reservationItemId: reservation.itemId,
    recheckItemId: row.itemId, throughItemId: row.itemId,
    zeroSubmissions: true, laterSubmissionPossible: false,
  });
  const replay = structuredClone(store);
  const wake = driverRun(WAKE, replay, wire);
  expect(derive(replay, evidence).reservations).toMatchObject([{
    charged: true, closed: false, recheck: null,
  }]);
  expect(wake.submit(evidence, 'first', NOW + 10, false)).toBe(false);
  expect(wire.calls).toEqual([]);
});

test.each(['changed facts', 'checkout drift', 'truncated call',
  'new call', 'expired recheck'])(
  'pre-submit rederivation holds after %s', (change) => {
    const store = emptyStore();
    const evidence = evidenceFor(['src/first']);
    const wire = transport();
    const run = driverRun(RUN, store, wire);
    run.reserve(evidence, 'first');
    const attempt = run.save(evidence, 'first', 'first');
    let at = NOW + 10;
    if (change === 'changed facts') {
      evidence.routes[0].fleet.inputs.headPublished = false;
    } else if (change === 'checkout drift') {
      evidence.routes[0].fleet.inputs.checkoutPath = '/fixture/new';
      evidence.routes[0].fleet.projects[0].entries[0].checkoutPath =
        '/fixture/new';
    } else if (change === 'new call' || change === 'truncated call') {
      recordCall(store, attempt, 'first', RUN, NOW + 8);
      if (change === 'truncated call') {
        store.items.at(-1).textTruncated = true;
      }
    } else {
      at = NOW + 40;
    }
    expect(run.submit(evidence, 'first', at, false)).toBe(false);
    expect(derive(store, evidence).reservations)
      .toMatchObject([{ charged: true }]);
    expect(wire.calls).toEqual([]);
  },
);

test('shared pools and occupied slots count each charge once', () => {
  const store = emptyStore();
  const evidence = evidenceFor(['src/first']);
  const wire = transport();
  start(evidence, store, wire, 'before');
  const sibling = evidenceFor(['src/sibling'], NOW + 300);
  const coverage = coverageFor(sibling);
  sibling.slots[0].occupied = sibling.slots[2].occupied = 1;
  for (const cover of [coverage.slots[0], coverage.slots[2],
    coverage.pools[0]]) {
    cover.occupied = 1;
    cover.included = ['first'];
  }
  coverage.pools[0].limit = 1;
  const input = { coverage, now: NOW + 300 };
  const accounted = derive(store, sibling, input);
  expect(accounted.slots).toMatchObject([
    { host: HOST, held: 1, occupied: 1, reserved: 0 },
    { host: 'io', held: 0, occupied: 0, reserved: 0 },
    { lab: 'openai', held: 1, occupied: 1, reserved: 0 },
  ]);
  expect(accounted.pools).toMatchObject([{
    quotaPoolId: POOL, held: 1, occupied: 1, reserved: 0, free: 0,
  }]);
  expect(rank(accounted.evidence, input.now)).toBeNull();
  coverage.pools[0].limit = 2;
  expect(rank(derive(store, sibling, input).evidence, input.now)?.host)
    .toBe(HOST);
  coverage.pools[0].included = ['unmatched'];
  expect(rank(derive(store, sibling, input).evidence, input.now))
    .toBeNull();
  coverage.pools[0].included = ['first'];
  coverage.slots[2].observedAt -= 1;
  expect(rank(derive(store, sibling, input).evidence, input.now))
    .toBeNull();
  expect(derive(store, evidenceFor(['src/first/nested'])).hold)
    .toMatch(/overlap/);
});

function nonlaunch(attempt, observedAt = iso(NOW + 100)) {
  return {
    attemptId: attempt.attemptId, marker: attempt.marker,
    clientRequestId: attempt.clientRequestId, parent: attempt.parent,
    environmentId: attempt.target.environmentId,
    projectId: attempt.target.projectId, observedAt,
    disposition: 'final-nonlaunch', inFlight: false, queued: false,
    delayed: false, laterLaunchPossible: false,
  };
}

test('affirmative nonlaunch releases once and requires fresh retry IDs',
  () => {
    const store = emptyStore();
    const evidence = evidenceFor(['src/first']);
    const wire = transport();
    const attempt = start(evidence, store, wire, 'before');
    const searches = search(attempt);
    searches.nonlaunchEvidence = 'trusted-final-proof';
    const proof = nonlaunch(attempt);
    const verifyNonlaunch = (ref) => ref === 'trusted-final-proof'
      ? proof : null;
    observe(store, 'first', searches);
    expect(derive(store, evidence).reservations[0].charged).toBe(true);
    proof.delayed = true;
    expect(derive(store, evidence, { verifyNonlaunch }).reservations[0]
      .charged).toBe(true);
    proof.delayed = false;
    const replay = structuredClone(store);
    const facts = derive(replay, evidence, { verifyNonlaunch });
    expect(facts.reservations).toMatchObject([{
      charged: false, receipt: { state: 'nonlaunch', retry: false },
    }]);
    expect(facts.pools).toMatchObject([{ held: 0 }]);
    const conflicted = structuredClone(replay);
    observe(conflicted, 'first', search(attempt, peer(attempt)));
    const conflict = derive(conflicted, evidence, { verifyNonlaunch });
    expect(conflict.reservations)
      .toMatchObject([{ charged: true, conflict: true }]);
    const wake = driverRun(WAKE, replay, wire, NOW + 110,
      { verifyNonlaunch });
    const old = wake.submit(evidence, 'first', NOW + 120, false);
    expect(old).toBe(false);
    expect(wake.reserve(evidence, 'retry')).toBeTruthy();
    const retry = wake.save(evidence, 'retry', 'retry');
    expect(retry.marker).not.toBe(attempt.marker);
    expect(retry.attemptId).not.toBe(attempt.attemptId);
    expect(retry.clientRequestId).not.toBe(attempt.clientRequestId);
    expect(wake.submit(evidence, 'retry', NOW + 120, false)).toBe(true);
    expect(wire.calls).toEqual(['attempt-retry']);
  },
);

test('active, drifted, stopped and terminal original differ', () => {
  const store = emptyStore();
  const evidence = evidenceFor(['src/first']);
  const wire = transport();
  const attempt = start(evidence, store, wire);
  const running = peer(attempt);
  const live = received(attempt, running);
  expect(compareInitial(attempt, live, CHECK_AT).state).toBe('live');
  live.peer.pages[0].read.thread.runtimeMode = 'auto';
  const drift = compareInitial(attempt, live, CHECK_AT);
  expect(drift.cancel).toMatchObject({
    taskId: live.task.taskId,
    environmentId: attempt.target.environmentId,
  });
  const originalThread = live.peer.pages[0].read.thread;
  originalThread.runtimeMode = attempt.target.runtimeMode;

  const cancelled = received(attempt, peer(attempt, 'cancelled', true));
  const cancellation = {
    completedAt: iso(NOW + 60),
    result: { taskId: cancelled.task.taskId, status: 'cancelled' },
  };
  Object.assign(cancelled, {
    cancellation, taskObservedAt: iso(NOW + 80),
  });
  const parentOnly = { ...cancelled, peer: running.peer };
  expect(verifyRemoteCancel(attempt, parentOnly, CHECK_AT).state)
    .toBe('unresolved');
  expect(verifyRemoteCancel(attempt, cancelled, CHECK_AT).state)
    .toBe('stopped');

  for (const status of ['cancelled', 'completed']) {
    const replay = structuredClone(store);
    const terminal = peer(attempt, status);
    observe(replay, 'first', search(attempt, terminal));
    expect(derive(replay, evidence).reservations).toMatchObject([{
      charged: true, receipt: { state: 'unresolved' },
    }]);
    terminal.witnesses.effects.settled = true;
    expect(derive(replay, evidence).reservations).toMatchObject([{
      charged: false,
      receipt: {
        state: status === 'cancelled' ? 'stopped' : 'terminal',
      },
    }]);
    expect(derive(replay, evidence, { now: NOW + 61_000 })
      .reservations[0].charged).toBe(true);
    terminal.witnesses.effects.threadId = 'different-thread';
    expect(derive(replay, evidence).reservations[0].charged).toBe(true);
    terminal.witnesses.effects.threadId =
      terminal.peer.pages[0].read.thread.threadId;
    if (status === 'completed') {
      const final = received(attempt, terminal);
      const found = search(attempt, terminal);
      found.parentHistory.pages[0].nextCursor = 'parent-next';
      found.parentHistory.pages.push({
        cursor: 'parent-next', nextCursor: null,
        records: [{ ...final.receipt, task: final.task }],
      });
      observe(replay, 'first', found);
      expect(derive(replay, evidence).reservations[0].receipt.original)
        .toMatchObject({ taskId: final.task.taskId });
      const readOnlyAccepted = compareFinal(attempt, final, CHECK_AT);
      expect(readOnlyAccepted).toMatchObject({
        ok: true, state: 'terminal',
      });
      final.witnesses.output.head = attempt.inputs.base;
      expect(compareFinal(attempt, final, CHECK_AT).ok).toBe(false);
      final.witnesses.output.head = attempt.inputs.head;
      final.witnesses.output.textSha256 = 'f'.repeat(64);
      expect(compareFinal(attempt, final, CHECK_AT).ok).toBe(false);
      expect(derive(replay, evidence).reservations[0].charged)
        .toBe(false);
    }
    const duplicate = search(attempt, terminal);
    duplicate.peerHistory.pages[1].records.push(terminal);
    observe(replay, 'first', duplicate);
    expect(derive(replay, evidence).reservations[0].charged).toBe(true);
  }
  expect(wire.calls).toEqual(['attempt-first']);
});

test('reciprocal read of pinned Git objects preserves shared checkout',
  () => {
    const repo = makeTempRoot('shared-placement-');
    const git = (...args) => {
      const result = Bun.spawnSync(['git', ...args], { cwd: repo });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      return result.stdout.toString().trim();
    };
    git('init', '-q', '--template=');
    git('config', 'user.name', 'Placement fixture');
    git('config', 'user.email', 'placement@example.invalid');
    const assignment = {
      parent: driver, grantId: 'grant', briefDigest: BRIEF,
      repository: 'github.com/owner/axstack',
      paths: ['assignment.json'],
    };
    const file = `${repo}/assignment.json`;
    writeFileSync(file, JSON.stringify(assignment));
    git('add', 'assignment.json');
    git('commit', '-qm', 'Fixture assignment');
    const base = git('rev-parse', 'HEAD');
    git('commit', '--allow-empty', '-qm', 'Review head');
    const head = git('rev-parse', 'HEAD');
    const snapshot = () => ({
      status: git('--no-optional-locks', 'status', '--porcelain=v1'),
      head: git('rev-parse', 'HEAD'),
      refs: git('for-each-ref'),
      index: readFileSync(`${repo}/.git/index`),
      checkout: readFileSync(file),
    });
    const before = snapshot();
    const store = emptyStore();
    const wire = transport();
    const evidence = evidenceFor(assignment.paths, NOW, base, head);
    const attempt = start(evidence, store, wire);
    const row = wire.peers[0];
    const accepted = JSON.parse(git('show', `${base}:assignment.json`));
    const tree = JSON.parse(git('show', `${head}:assignment.json`));
    expect(accepted).toEqual(assignment);
    expect(tree).toEqual(accepted);
    expect(row.witnesses.inputs.assignment).toMatchObject({
      base, head, grantId: tree.grantId, briefSha256: tree.briefDigest,
      paths: tree.paths, parent: tree.parent,
    });
    expect(evidence.work.scope.repo).toBe(tree.repository);
    const initial = compareInitial(attempt, received(attempt, row),
      CHECK_AT);
    expect(initial.ok).toBe(true);
    expect(snapshot()).toEqual(before);
  },
);
