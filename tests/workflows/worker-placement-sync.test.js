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
    quotaPressure: 1.4, remainingPct: 70,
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

function savedAttempt(
  evidence, sequence, runId, at, route = evidence.routes[0],
) {
  const { binding, fleet } = route;
  const scope = evidence.work.scope;
  const { lab, quotaPoolId, ...target } = binding;
  expect([lab, quotaPoolId]).toEqual(['openai', POOL]);
  return {
    schemaVersion: 1, attemptId: `attempt-${sequence}`,
    clientRequestId: `key-${sequence}`, marker: `marker-${sequence}`,
    parent: { ...driver, runId }, savedAt: iso(at),
    target: {
      ...target, label: LABEL, projectPath: fleet.inputs.checkoutPath,
      role: binding.role === 'axstack-author'
        ? 'implementation' : 'review',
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
  const worktreePath = target.isolation === 'worktree'
    ? '/fixture/worker-worktree' : null;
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
    worktreePath, latestRunId: runId, runCount: 1, itemCount: 3,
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
          isolation: target.isolation, worktreePath,
        },
      },
      effects: { ...bound, source: 'verified-effects', settled },
      output: {
        ...bound, source: 'verified-output', itemId: 'answer',
        textSha256: new Bun.CryptoHasher('sha256')
          .update(answer).digest('hex'),
        head: worktreePath ? HEAD : attempt.inputs.head,
        paths: worktreePath ? attempt.inputs.paths : [],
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
  const {
    role, isolation, runtimeMode, environmentId, projectId,
    providerInstanceId, model, options,
  } = attempt.target;
  item.text = JSON.stringify({
    toolName: 't3-code-direct.delegate_task',
    input: {
      clientRequestId: attempt.clientRequestId,
      role, isolation, runtimeMode,
      target: { environmentId, projectId, providerInstanceId, model,
        options },
      task: [
        'Fixture launch',
        `Placement-Reservation: ${reservationId}`,
        `Placement-Original: ${attempt.marker}`,
      ].join('\n'),
    },
  });
  return item;
}

function activity(store, now, size = 2) {
  const items = structuredClone(store.items);
  const thread = { threadId: driver.threadId, itemCount: items.length };
  const pages = [];
  for (let i = 0; i < items.length || i === 0; i += size) {
    const batch = items.slice(i, i + size);
    pages.push({ afterPosition: i - 1, read: {
      thread, items: batch,
      nextPosition: batch.at(-1)?.position ?? null,
      hasMore: i + size < items.length,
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
  const pageSize = store.items.length > 200 ? 100 : 2;
  return derivePlacement({
    evidence, driver, now, history: activity(store, now, pageSize),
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
    const route = evidence.routes.find(({ host }) =>
      host === row.reservation.host);
    const attempt = savedAttempt(evidence, sequence, runId, at + 1,
      route);
    append(store, runId, 'save', {
      reservationId, recheckItemId: recheck.itemId, attempt,
    }, at + 1);
    unconsumed.set(reservationId, attempt);
    return attempt;
  }

  return { reserve, save, submit };
}

function observe(
  store, reservationId, evidence, observedAt = NOW + 100,
) {
  store.reconciliations.push({
    reservationId, observedAt,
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
  const partial = activity(store, NOW + 100, 1);
  partial.pages.pop();
  const incomplete = derive(store, evidence, { history: partial });
  expect(incomplete.hold).toBeTruthy();
  expect(incomplete.reservations[0].charged).toBe(true);
  expect(derive(structuredClone(store), evidence, {
    history: activity(store, NOW + 100), now: NOW + 120_099,
  }).reservations[0]).toMatchObject({ charged: false, closed: true });
  const stale = derive(store, evidence, {
    history: activity(store, NOW + 100), now: NOW + 120_100,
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

function note(store, type, text, fields = {}) {
  const item = append(store, RUN, 'fixture', {});
  Object.assign(item, { type, text }, fields);
  return item;
}

function grownHistory(store, through, after, size = 2) {
  const history = activity(store, NOW + 100, size);
  const position = through?.position ?? -1;
  history.boundary = {
    position, itemId: through?.itemId ?? null, observedAt: NOW + 100,
  };
  history.pages = history.pages.slice(0, Math.floor(
    Math.max(0, position) / size,
  ) + 1);
  history.pages.forEach(({ read }, index) => {
    read.thread = { ...read.thread, itemCount: after + index };
    read.hasMore = true;
  });
  return history;
}

test('self-read growth preserves the complete pinned prefix', () => {
  const store = emptyStore();
  const wire = transport();
  const evidence = evidenceFor(['src/first']);
  const run = driverRun(RUN, store, wire);
  const reserved = run.reserve(evidence, 'first');
  note(store, 'reasoning', 'First page return');
  const boundary = note(store, 'reasoning', 'Pinned boundary');
  note(store, 'dynamic_tool', JSON.stringify({
    toolName: 't3-code.t3_thread_read',
    input: { threadId: driver.threadId },
  }), { status: 'running' });
  const history = activity(store, NOW + 100);
  history.boundary = {
    position: boundary.position, itemId: boundary.itemId,
    observedAt: NOW + 100,
  };
  history.pages[0].read.thread = {
    ...history.pages[0].read.thread, itemCount: 3,
  };
  const sibling = evidenceFor(['src/sibling']);
  const facts = derive(store, sibling, { history });
  expect(facts.hold).toBeNull();
  expect(facts.reservations).toMatchObject([{
    itemId: reserved.itemId, charged: true,
  }]);
  expect(rank(facts.evidence, NOW + 100)?.host).toBe(HOST);
  expect(history.pages.at(-1).read.nextPosition).toBe(3);
  const unverified = structuredClone(history);
  unverified.pages[1].read.hasMore = true;
  const pending = derive(store, sibling, { history: unverified });
  expect(pending.hold).toMatch(/tail unverified/);
  expect(pending.reservations[0].charged).toBe(true);
  expect(wire.calls).toEqual([]);

  for (const change of ['gap', 'duplicate', 'truncated page',
    'wrong pin', 'invalid pin type', 'wrong thread', 'wrong cursor',
    'wrong next position',
    'decreasing count']) {
    const bad = structuredClone(history);
    const last = bad.pages[1];
    if (change === 'gap') last.read.items[0].position++;
    if (change === 'duplicate') {
      last.read.items[0].itemId = reserved.itemId;
    }
    if (change === 'truncated page') bad.pages[0].read.hasMore = false;
    if (change === 'wrong pin') bad.boundary.itemId = 'different-pin';
    if (change === 'invalid pin type') {
      bad.boundary.position = { toString: null };
    }
    if (change === 'wrong thread') last.read.thread.threadId = 'other';
    if (change === 'wrong cursor') last.afterPosition++;
    if (change === 'wrong next position') last.read.nextPosition++;
    if (change === 'decreasing count') last.read.thread.itemCount = 3;
    expect(derive(store, sibling, { history: bad }).hold).toBeTruthy();
  }
});

test('history beyond 4096 items preserves earlier charges', () => {
  const store = emptyStore();
  const evidence = evidenceFor(['src/sibling']);
  const wire = transport();
  const run = driverRun(RUN, store, wire);
  const reserve = run.reserve(evidence, 'first');
  for (let i = 0; i < 5_000; i++) note(store, 'reasoning', 'Fixture');
  const late = run.reserve(evidenceFor(['src/late']), 'late');
  expect(late.position).toBeGreaterThan(4096);
  const history = activity(store, NOW + 100, 100);
  const disjoint = evidenceFor(['src/disjoint']);
  const facts = derive(store, disjoint, { history });
  expect(facts.hold).toBeNull();
  expect(facts.reservations).toMatchObject([{
    itemId: reserve.itemId, charged: true,
  }, { itemId: late.itemId, charged: true }]);
});

test('ordinary schema prose leaves disjoint placement eligible', () => {
  const store = emptyStore();
  const wire = transport();
  const first = evidenceFor(['src/first']);
  const sibling = evidenceFor(['src/sibling']);
  start(first, store, wire, 'before');
  for (const type of ['subagent', 'reasoning', 'user_message',
    'assistant_message']) {
    note(store, type, 'I checked the axstack-placement/1 protocol.');
  }
  note(store, 'subagent', JSON.stringify({
    schema: 'axstack-placement/1', kind: 'release',
    reservationId: 'made-up',
  }));
  note(store, 'assistant_message', '{"schema":{"toString":null}}');
  expect(derive(store, sibling).hold).toBeNull();
  const forged = append(store, RUN, 'release', {
    reservationId: 'first',
  });
  forged.creationSource = 'mcp';
  const facts = derive(store, sibling);
  expect(facts.reservations).toMatchObject([{
    charged: true, conflict: true,
  }]);
  expect(rank(facts.evidence, NOW + 100)?.host).toBe(HOST);
  note(store, 'assistant_message', '{"schema":"axstack-placement/1",');
  expect(derive(store, sibling).hold).toBeTruthy();
  expect(wire.calls).toEqual([]);
});

test.each([1, 2, 100])(
  'a call beyond the cut-off cannot hide at page size %i', (size) => {
    const store = emptyStore();
    const wire = transport();
    const evidence = evidenceFor(['src/first']);
    const run = driverRun(RUN, store, wire);
    run.reserve(evidence, 'first');
    const attempt = run.save(evidence, 'first', 'first');
    const boundary = store.items.at(-1);
    recordCall(store, attempt, 'first', RUN, NOW + 7);
    const history = grownHistory(store, boundary, 4, size);
    const prior = derive(store, evidence, {
      history, forReservation: 'first',
    });
    expect(prior.reservations[0].submissionCount).toBe(0);
    expect(prior.hold).toBeTruthy();
    const old = activity(store, NOW + 100, size);
    old.boundary = history.boundary;
    expect(derive(store, evidence, {
      history: old, forReservation: 'first',
    }).hold).toBeTruthy();
    const fresh = derive(store, evidence, {
      history: activity(store, NOW + 100, size),
    });
    expect(fresh.reservations[0].submissionCount).toBe(1);
    expect(run.submit(evidence, 'first', NOW + 12, false)).toBe(false);
    expect(wire.calls).toEqual([]);
  },
);

test('harmless self-read growth after a fresh pin permits a recheck',
  () => {
    const store = emptyStore();
    const wire = transport();
    const evidence = evidenceFor(['src/first']);
    const observations = {};
    const run = driverRun(RUN, store, wire, NOW, observations);
    run.reserve(evidence, 'first');
    run.save(evidence, 'first', 'first');
    const pin = activity(store, NOW + 9).boundary;
    note(store, 'dynamic_tool', JSON.stringify({
      toolName: 't3-code.t3_thread_read',
      input: { threadId: driver.threadId },
    }), { status: 'running' });
    const history = activity(store, NOW + 10, 1);
    history.boundary = pin;
    observations.history = history;
    expect(run.submit(evidence, 'first', NOW + 10, false)).toBe(true);
    expect(wire.calls).toEqual(['attempt-first']);
  },
);

test.each([
  ['environmentId', 'other-env'], ['projectId', 'other-project'],
  ['providerInstanceId', 'other-provider'], ['model', 'other-model'],
  ['options', { reasoningEffort: 'low' }],
  ['runtimeMode', 'auto'], ['role', 'implementation'],
  ['isolation', 'worktree'], ['clientRequestId', { toString: null }],
])('call binding rejects mismatched %s', (field, value) => {
  const store = emptyStore();
  const wire = transport();
  const evidence = evidenceFor(['src/first']);
  const attempt = start(evidence, store, wire, 'before');
  const item = recordCall(store, attempt, 'first', RUN, NOW + 10);
  const tool = JSON.parse(item.text);
  const scope = Object.hasOwn(tool.input, field)
    ? tool.input : tool.input.target;
  scope[field] = value;
  item.text = JSON.stringify(tool);
  const facts = derive(store, evidence);
  expect(facts.reservations).toMatchObject([{
    conflict: true, charged: true, submissionCount: 1,
  }]);
  const sibling = derive(store, evidenceFor(['src/sibling']));
  const affectsCapacity =
    ['environmentId', 'providerInstanceId', 'model'].includes(field);
  expect(rank(sibling.evidence, NOW + 100)?.host ?? null)
    .toBe(affectsCapacity ? null : HOST);
});

function writerEvidence(paths, now = NOW) {
  const evidence = evidenceFor(paths, now, BASE, BASE);
  evidence.work.target.role = 'axstack-author';
  for (const route of evidence.routes) {
    route.binding.role = 'axstack-author';
    route.binding.isolation = 'worktree';
    route.dispatch.binding = structuredClone(route.binding);
    route.fleet.inputs.defaultTip = BASE;
    if (route.host === HOST) {
      const versions = { exporterVersion: '1', quarantineVersion: '1' };
      route.installedTransfer = versions;
      route.transfer = {
        clock: 'peer', observedAt: now - 100, expiresAt: now + 59_900,
        ...versions, host: route.host,
        environmentId: route.environmentId,
        projectId: route.projectId, originHost: evidence.local.host,
        originEnvironmentId: evidence.local.environmentId,
        originProjectId: evidence.local.projectId,
        isolatedAccess: true, commitCount: 1,
      };
    }
  }
  return evidence;
}

test('writer restart with the same run ID cannot resubmit',
  () => {
    const evidence = writerEvidence(['src/first']);
    expect(rank(evidence)?.binding).toMatchObject({
      role: 'axstack-author', isolation: 'worktree',
    });
    const store = emptyStore();
    const wire = transport();
    expect(() => start(evidence, store, wire, true))
      .toThrow('interrupted inside delegate_task');
    const replay = structuredClone(store);
    const attempt = JSON.parse(replay.items[2].text).attempt;
    expect(attempt.target).toMatchObject({
      role: 'implementation', isolation: 'worktree',
    });
    const resumed = driverRun(RUN, replay, wire, NOW + 11);
    const resubmitted = resumed.submit(evidence, 'first', NOW + 11,
      false);
    expect(resubmitted).toBe(false);
    expect(wire.calls).toEqual(['attempt-first']);
    expect(wire.peers).toHaveLength(1);
    observe(replay, 'first', search(attempt, wire.peers[0]));
    expect(derive(replay, evidence).reservations).toMatchObject([{
      charged: true, receipt: { ok: true, state: 'live' },
    }]);
    const recorded = structuredClone(store);
    const inFlight = recordCall(recorded, attempt, 'first', RUN,
      NOW + 10);
    inFlight.status = 'running';
    observe(recorded, 'first', search(attempt, wire.peers[0]));
    const wake = driverRun(WAKE, recorded, wire, NOW + 110);
    expect(wake.submit(evidence, 'first', NOW + 111, false))
      .toBe(false);
    expect(wire.calls).toEqual(['attempt-first']);
    expect(wire.peers).toHaveLength(1);
    const sibling = writerEvidence(['src/sibling']);
    const active = derive(recorded, sibling);
    expect(active.reservations).toMatchObject([{
      charged: true, submissionCount: 1, conflict: false,
      receipt: { ok: true, state: 'live' },
    }]);
    expect(rank(active.evidence, NOW + 100)?.host).toBe(HOST);
    const finished = peer(attempt, 'completed', true);
    observe(recorded, 'first', search(attempt, finished));
    expect(derive(recorded, sibling).reservations).toMatchObject([{
      charged: false,
      receipt: { state: 'terminal', settledEffects: true },
    }]);
    const result = received(attempt, finished);
    expect(compareFinal(attempt, result, CHECK_AT).ok).toBe(true);
  },
);

test('writer and reader reservations bind their own isolation and role',
  () => {
    const writer = writerEvidence(['src/first']);
    const reader = evidenceFor(['src/first']);
    for (const [evidence, wrong] of [
      [writer, 'shared'], [reader, 'worktree'],
    ]) {
      const store = emptyStore();
      const run = driverRun(RUN, store, transport());
      const item = run.reserve(evidence, 'first');
      expect(item).toBeTruthy();
      const reserve = JSON.parse(item.text);
      reserve.binding.isolation = wrong;
      item.text = JSON.stringify(reserve);
      expect(derive(store, evidence).hold).toBeTruthy();
    }
    const store = emptyStore();
    const attempt = start(writer, store, transport(), 'before');
    const item = store.items.at(-1);
    const save = JSON.parse(item.text);
    save.attempt.target.role = 'general';
    item.text = JSON.stringify(save);
    expect(attempt.target.role).toBe('implementation');
    expect(derive(store, writer).reservations)
      .toMatchObject([{ charged: true, conflict: true }]);
  },
);

test('contradictory nonlaunch cannot release an overlapping writer',
  () => {
    const store = emptyStore();
    const wire = transport();
    const evidence = writerEvidence(['src/first']);
    const attempt = start(evidence, store, wire);
    const recorded = store.items.at(-1);
    const tool = JSON.parse(recorded.text);
    tool.output = { taskId: 'original-task', status: 'running' };
    recorded.text = JSON.stringify(tool);

    const searches = search(attempt);
    searches.nonlaunchEvidence = 'trusted-final-proof';
    const verifyNonlaunch = () => nonlaunch(attempt);
    observe(store, 'first', searches);
    const wake = driverRun(RUN, store, wire, NOW + 110,
      { verifyNonlaunch });
    const reserved = wake.reserve(evidence, 'overlapping-retry');
    if (reserved && wake.save(evidence, 'overlapping-retry', 'retry')) {
      wake.submit(evidence, 'overlapping-retry', NOW + 120, false);
    }
    expect(wire.calls).toEqual(['attempt-first']);
    expect(reserved).toBeNull();
    expect(wake.submit(evidence, 'first', NOW + 111, false))
      .toBe(false);

    for (const size of [1, 2, 100]) {
      const replay = structuredClone(store);
      observe(replay, 'first', structuredClone(searches), NOW + 120);
      const facts = derive(replay, evidence, {
        history: activity(replay, NOW + 120, size),
        verifyNonlaunch, now: NOW + 120,
      });
      expect(facts.hold).toMatch(/overlap/);
      expect(facts.reservations).toMatchObject([{
        charged: true, conflict: true, submissionCount: 1,
      }]);
      expect(facts.pools[0].held).toBe(1);
    }

    const sibling = writerEvidence(['src/sibling']);
    expect(wake.reserve(sibling, 'sibling')).toBeTruthy();
    expect(wake.save(sibling, 'sibling', 'sibling')).toBeTruthy();
    expect(wake.submit(sibling, 'sibling', NOW + 120, false))
      .toBe(true);
    expect(wire.calls).toEqual(['attempt-first', 'attempt-sibling']);
  },
);

test.each([
  ['running', null, false],
  ['completed', null, false],
  ['failed', null, false],
  ['failed', { isError: true, result: { taskId: 'original' } }, false],
  ['failed', { isError: true, content: [{ type: 'text',
    text: '{"taskId":"original"}' }] }, false],
  ['failed', { isError: true, content: [{ type: 'text',
    text: 'Returned taskId: original' }] }, false],
  ['failed', { isError: true, content: [{ type: 'text',
    text: 'Request rejected' }] }, true],
])('nonlaunch combines call status %s with independently fenced proof',
  (status, output, released) => {
    const store = emptyStore();
    const wire = transport();
    const evidence = writerEvidence(['src/first']);
    const attempt = start(evidence, store, wire, 'before');
    const item = recordCall(store, attempt, 'first', RUN, NOW + 10);
    item.status = status;
    const tool = JSON.parse(item.text);
    tool.output = output;
    item.text = JSON.stringify(tool);
    const searches = search(attempt);
    searches.nonlaunchEvidence = 'trusted-final-proof';
    observe(store, 'first', searches);
    expect(derive(store, evidence).reservations[0].charged).toBe(true);
    const verifyNonlaunch = () => nonlaunch(attempt);
    const result = derive(store, evidence, { verifyNonlaunch });
    expect(result.reservations[0]).toMatchObject({
      charged: !released, conflict: !released, submissionCount: 1,
    });
    expect(wire.calls).toEqual([]);
  },
);

test.each(['parent receipt', 'original peer'])(
  'an earlier %s conflicts after its capture ages', (source) => {
    const store = emptyStore();
    const wire = transport();
    const attempt = start(writerEvidence(['src/first']), store, wire,
      'before');
    const original = peer(attempt);
    const archived = search(attempt,
      source === 'original peer' ? original : undefined);
    if (source === 'parent receipt') {
      const found = received(attempt, original).receipt;
      archived.parentHistory.pages[0].records.push({
        ...found, task: found.result,
      });
    }
    observe(store, 'first', archived);

    const now = NOW + 61_000;
    const proof = nonlaunch(attempt, iso(now));
    const later = search(attempt, undefined, now);
    later.nonlaunchEvidence = 'new-final-proof';
    observe(store, 'first', later, now);

    const replay = structuredClone(store);
    const evidence = writerEvidence(['src/first'], now);
    const result = derive(replay, evidence, {
      now, verifyNonlaunch: () => proof,
    });
    expect(result.reservations[0]).toMatchObject({
      charged: true, conflict: true, submissionCount: 0,
    });
    expect(result.hold).toMatch(/overlap/);
    expect(wire.calls).toEqual([]);
  },
);

test.each([{ verifiedRuns: null }, { coverage: {} }])(
  'missing input %j holds placement', (missing) => {
    const evidence = evidenceFor(['src/first']);
    const facts = derive(emptyStore(), evidence, missing);
    expect(facts.hold).toBeTruthy();
    expect(facts.evidence).toBeNull();
    expect(facts.grantsAuthority).toBe(false);
  },
);

test('a linked receipt in observed growth conflicts with nonlaunch',
  () => {
    const store = emptyStore();
    const evidence = writerEvidence(['src/first']);
    const attempt = start(evidence, store, transport(), 'before');
    const proofAt = NOW + 8;
    const searches = search(attempt, undefined, proofAt);
    searches.nonlaunchEvidence = 'trusted-final-proof';
    observe(store, 'first', searches, proofAt);
    const pin = activity(store, proofAt).boundary;
    const call = recordCall(store, attempt, 'first', RUN, NOW + 10);
    const tool = JSON.parse(call.text);
    tool.output = { taskId: 'original-task' };
    call.text = JSON.stringify(tool);

    const now = NOW + 12;
    const history = activity(store, now, 1);
    history.boundary = pin;
    const result = derive(store, evidence, {
      history, now,
      verifyNonlaunch: () => nonlaunch(attempt, iso(proofAt)),
    });
    expect(result.hold).toMatch(/advanced beyond cutoff/);
    expect(result.reservations[0]).toMatchObject({
      charged: true, conflict: true, submissionCount: 0,
    });
  },
);

test('derivePlacement allows 390000ms for google t3-cache fixture pools and keeps 90000ms for hub pools', () => {
  const now = NOW + 100;
  const googleEvidence = (ageMs, source = 't3-cache') => {
    const ev = evidenceFor(['src/google'], now);
    ev.work.target.model = 'gemini-4-neon';
    ev.work.target.options = { thought_level: 'high' };
    for (const r of ev.routes) {
      Object.assign(r.binding, {
        model: 'gemini-4-neon', options: { thought_level: 'high' },
        providerInstanceId: 'antigravity', lab: 'google', quotaPoolId: 'google-native',
      });
      r.dispatch.binding = structuredClone(r.binding);
    }
    ev.slots[2].scope.lab = 'google';
    ev.quotaPools = [{
      clock: 'driver', observedAt: now - ageMs, expiresAt: now + 1,
      id: 'google-native', lab: 'google', source, state: 'ok',
      quotaPressure: 4.63, remainingPct: 68.2,
    }];
    return ev;
  };

  const at390s = derive(emptyStore(), googleEvidence(390_000), { now });
  expect(at390s.hold).toBeNull();
  expect(at390s.pools).toMatchObject([{ quotaPoolId: 'google-native', free: 3 }]);
  expect(rank(at390s.evidence, now)?.quotaPressure).toEqual({
    poolId: 'google-native', multiplier: 4.63, remainingPct: 68.2,
  });

  const over390s = derive(emptyStore(), googleEvidence(390_001), { now });
  expect(over390s.hold).toBe('placement capacity unavailable');
  expect(over390s.pools).toEqual([]);

  const googleNonCache = derive(emptyStore(), googleEvidence(90_000, 'axstack-quota'), { now });
  expect(googleNonCache.hold).toBe('placement capacity unavailable');

  const hubAt90s = evidenceFor(['src/hub'], now);
  hubAt90s.quotaPools[0].observedAt = now - 90_000;
  hubAt90s.quotaPools[0].expiresAt = now + 1;
  expect(derive(emptyStore(), hubAt90s, { now }).hold).toBe('placement capacity unavailable');
  hubAt90s.quotaPools[0].source = 't3-cache';
  expect(derive(emptyStore(), hubAt90s, { now }).hold).toBe('placement capacity unavailable');
});
