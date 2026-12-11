export const at = '2026-10-30T12:00:00Z';
export const later = '2026-10-30T12:10:00Z';
export const expiry = '2026-10-31T12:00:00Z';
export const owner = { host: 'axat-vps', environmentId: 'env-vps', threadId: 'driver', threadLink: 't3-thread://v2/env-vps/driver' };
export const recoveryOwner = { ...owner, threadId: 'recovery', threadLink: 't3-thread://v2/env-vps/recovery' };
export const key = ['axat-vps', 'driver', 'upstream-1'];
export const runId = 'native:run-1';
export const prUrl = 'https://github.com/example/repo/pull/1';
export const sha = 'a'.repeat(64);
export const recordPath = '/home/xzat/dev/example/.git/axstack/runs/20261030-example/progress.md';
// Every installed harness root on the owner host, including a T3 Antigravity provider symlink path.
export const helpers = [
  '/home/xzat/.claude/skills/axstack/scripts/wait-record.js',
  '/home/xzat/.agents/skills/axstack/scripts/wait-record.js',
  '/home/xzat/.t3/userdata/providers/antigravity/abc123/config/skills/axstack/scripts/wait-record.js',
];
export const TERM_IDS = ['inputs', 'scan-safety', 'discovery', 'file-safety', 'driver-binding', 'run-binding', 'schema'];

// An exact WR-5 v2 waiting-turn record: path and sha256 live only on the helper envelope.
export function waitRecord() {
  return {
    schemaVersion: 2, recordType: 'waiting-turn', runId, recordedAt: '2026-10-30T11:00:05Z',
    conditionId: 'upstream-1', waitKind: 'external-dependency', diagnosis: 'blocked upstream',
    dependency: { kind: 'upstream-pr', id: prUrl, evidence: ['forge:pr-1'] },
    owner, lastMeaningfulProgress: { at: '2026-10-30T11:00:00Z', evidence: 'native:progress' },
    authority: { scope: 'accepted-run', evidence: 'native:authority' },
    nextAction: { action: 'Revalidate and continue existing work', mode: 'read-only', evidence: 'native:action' },
    wake: { mechanism: 'native-event', id: prUrl, scope: 'upstream-1 PR watch' },
    nextEligibleCheck: at, pause: false,
    lifetime: { scope: 'run', expiresAt: expiry }, cleanupOwner: owner,
  };
}

export function closingRecord() {
  return { schemaVersion: 2, recordType: 'closing', runId, recordedAt: '2026-10-30T11:00:05Z',
    conditionId: 'upstream-1', owner, outcome: 'completed', diagnosis: 'resolved', evidence: ['native:closed'],
    authority: { scope: 'accepted-run', evidence: 'native:authority' },
    nextAction: { action: 'none', mode: 'none', evidence: 'native:closed' },
    wake: { mechanism: 'none', id: null, scope: 'upstream-1' },
    lifetime: { scope: 'run', expiresAt: expiry }, cleanupOwner: owner, cleanup: [] };
}

// The helper read envelope as printed by wait-record.js read.
export function envelope(record) {
  return { schemaVersion: 1, host: record.owner?.host, path: recordPath, runId: record.runId,
    conditionId: record.conditionId, recordType: record.recordType, sha256: sha,
    mtime: '2026-10-30T11:00:05Z', hostReadAt: '2026-10-30T11:00:06Z',
    terms: TERM_IDS.map((id) => ({ term: id, state: 'pass', evidence: 'ok' })), record };
}

export const selfCheckCommand = (thread = owner.threadId, run = runId, helper = helpers[0]) =>
  `cd / && bun --no-env-file ${helper} read --thread ${thread} --run ${run}`;
export function commandItem(position, command, stdout, extra = {}) {
  return { position, sourceThreadId: owner.threadId, runId, type: 'command_execution', status: 'completed',
    text: `$ ${command}\n${stdout}`, textTruncated: false, nextTextOffset: null, ...extra };
}
const item = (position, type, extra = {}) => ({ position, sourceThreadId: owner.threadId, runId, type,
  status: 'completed', text: type, textTruncated: false, nextTextOffset: null, ...extra });

// Ordered activity for the latest run: the self-check is the last command, then reasoning,
// one native assistant message and the checkpoint.
export function activity(record) {
  const run = record.runId;
  return [
    item(1, 'reasoning', { runId: run }),
    commandItem(2, selfCheckCommand(record.owner?.threadId, run), JSON.stringify(envelope(record)), { runId: run }),
    item(3, 'reasoning', { runId: run }),
    item(4, 'assistant_message', { runId: run }),
    item(5, 'checkpoint', { runId: run }),
  ];
}

export function message(record, role = 'assistant') {
  return { id: 'native:message-1', runId: record.runId, source: 'native', role, author: record.owner,
    text: 'Waiting on upstream PR 1; its PR watch wakes me.' };
}

// Rewrites the owner's saved helper envelope, activity receipt and plain chat line for record.
export function register(row, record) {
  row.latestRunId = record.runId;
  row.waitRecord = { ...envelope(record), readAt: at, destinationHost: record.owner?.host,
    destinationEnvironmentId: record.owner?.environmentId };
  row.activity = activity(record);
  row.messages = [message(record)];
}

export function fixture() {
  const record = waitRecord();
  const row = {
    threadId: owner.threadId, threadLink: owner.threadLink, title: 'Driver', project: 'example',
    branch: 'feature', prs: [record.dependency.id], updatedAt: '2026-10-30T11:00:00Z', run: 'completed',
    activeRunId: null, latestRunStatus: 'completed', latestRunStartedAt: '2026-10-30T11:00:00.400Z',
    latestRunCompletedAt: '2026-10-30T11:00:10Z', blockedOnThreadWait: false, pendingBackgroundTasks: [],
    snoozed: false, snoozedUntil: null, paused: false, worktreePath: '/home/xzat/dev/example',
    pendingRequests: 0, requestsKnown: true, childActivity: 'none',
    parkedUserReply: false, humanGate: 'none', completed: false, historyKnown: true,
    queue: { known: true, held: false, items: [] }, wakeDeliveries: [],
    prWatches: [{ url: prUrl, watching: true, watchStartedAt: '2026-10-30T11:00:04Z' }], schedules: [],
    allowedHelperPaths: helpers, activityComplete: true,
    blocker: { ...record.dependency, state: 'cleared', nonHuman: true, inspectedAt: at, evidence: 'forge:merged-1' },
  };
  register(row, record);
  return {
    schemaVersion: 1, at, collectedAt: at, budget: { maxOwners: 20, maxMessages: 100, deadlineAt: later },
    hosts: ['io', 'iobook', 'iobox', 'iosatellite', 'axat-vps'].map((host) => ({
      host, environmentId: host === 'axat-vps' ? 'env-vps' : `env-${host}`,
      reachable: true, paginationComplete: true, evidence: `native:inventory-${host}`,
      threads: host === 'axat-vps' ? [row] : [],
    })),
    ownership: [{ owner, role: 'Driver', topLevel: true, scope: 'accepted-run',
      authorityEvidence: 'native:authority', nextActionEvidence: ['native:action'] }],
    deliveryHistory: { known: true, entries: [] }, edges: [],
    recovery: { scope: 'accepted-run', owner: recoveryOwner, existingThread: true,
      trigger: { source: 'user', mode: 'recovery', scope: 'accepted-run', evidence: 'native:invocation' },
      model: 'example-model', effort: 'high', expiresAt: expiry, canaryEvidence: 'native:canary',
      scopeExclusive: true, idempotencyVerified: true, deliveryReadbackVerified: true,
      cleanupOwner: recoveryOwner, schedule: null },
  };
}

export const thread = (input) => input.hosts.find((host) => host.host === 'axat-vps').threads[0];
export function editWait(input, change) {
  const record = structuredClone(thread(input).waitRecord.record);
  change(record);
  register(thread(input), record);
}
export function diagnostic(input) {
  editWait(input, (record) => { record.diagnosis = 'none'; record.waitKind = 'own-pr-ci-review'; });
  thread(input).blocker.state = 'unexplained';
}

// A complete, later second observation of the same owner for --mode send-check. Every guard is fresh.
export function revalidation(input, minutes = 1) {
  const row = thread(input);
  const stamp = (offset) => new Date(Date.parse(input.at) + offset * 60000).toISOString();
  return { waitRecord: { ...structuredClone(row.waitRecord), readAt: stamp(minutes) },
    activity: structuredClone(row.activity), activityComplete: true, messages: structuredClone(row.messages),
    historyKnown: true, collectedAt: stamp(minutes), at: stamp(minutes + 1),
    deliveryHistory: { known: true, entries: [] },
    rawGuards: { activeRunId: null, latestRunId: row.latestRunId, latestRunStatus: 'completed',
      latestRunStartedAt: row.latestRunStartedAt, latestRunCompletedAt: row.latestRunCompletedAt,
      blockedOnThreadWait: false, pendingBackgroundTasks: [], snoozed: false, snoozedUntil: null, paused: false,
      pendingRequests: 0, requestsKnown: true, run: 'completed', childActivity: 'none', parkedUserReply: false,
      humanGate: row.humanGate, completed: false, queue: { known: true, held: false, items: [] }, wakeDeliveries: [],
      blocker: { ...structuredClone(row.blocker), inspectedAt: stamp(minutes) } } };
}
