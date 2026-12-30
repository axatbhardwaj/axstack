import { identity, instant, isObj, nativeIdle, nativePause, nativeState, normalize, pointer, sameKey, sameOwner, term, threadStatus,
  validHostName, validKey } from './observations.mjs';
import { condition, currentRecord } from './records.mjs';
import { cleanupPlan } from './cleanup.mjs';

function activation(input, at) {
  const r = input.recovery;
  const trigger = r?.trigger;
  const schedule = r?.schedule;
  const validSchedule = schedule === null || (pointer(schedule?.id) && sameOwner(schedule.owner, r?.owner)
    && schedule.scope === r?.scope && schedule.bindingVerified === true && pointer(schedule.evidence)
    && instant(schedule.expiresAt) && Date.parse(schedule.expiresAt) > at
    && Date.parse(schedule.expiresAt) <= Date.parse(r?.expiresAt));
  return [
    term('explicit-mode', ['user', 'authorized-schedule'].includes(trigger?.source)
      && trigger.mode === 'recovery' && trigger.scope === r?.scope && pointer(trigger.evidence) ? 'pass' : 'unknown',
    trigger?.evidence ?? 'no explicit recovery invocation'),
    term('recovery-binding', identity(r?.owner) && validHostName(r.expectedHost)
      && r.owner.host === r.expectedHost && r.existingThread === true
      && identity(r.cleanupOwner) && pointer(r.scope) && validSchedule
      && (trigger?.source !== 'authorized-schedule' || schedule !== null) ? 'pass' : 'unknown',
    schedule?.evidence ?? 'existing recovery-thread binding'),
    term('activation-proof', pointer(r?.canaryEvidence) && pointer(r?.model) && pointer(r?.effort)
      && r.scopeExclusive === true && r.idempotencyVerified === true && r.deliveryReadbackVerified === true ? 'pass' : 'unknown',
    r?.canaryEvidence ?? 'missing canary/model/effort/exclusivity/delivery proof'),
    term('recovery-lifetime', instant(r?.expiresAt) && Date.parse(r.expiresAt) > at ? 'pass' : 'fail',
      r?.expiresAt ?? 'unknown expiry'),
  ];
}

function ownerTerms(input, row, record, at, base) {
  const raw = row.raw;
  const matches = (Array.isArray(input.ownership) ? input.ownership : []).filter((entry) => sameOwner(entry.owner, row.owner));
  const accepted = matches.length === 1 ? matches[0] : null;
  const key = record ? [row.owner.host, row.owner.threadId, record.conditionId] : null;
  const reason = condition(record, raw.blocker, at);
  const history = input.deliveryHistory;
  const prior = Array.isArray(history?.entries) ? history.entries.filter((entry) => sameKey(entry.key, key)) : [];
  const deliveryKnown = (entry) => pointer(entry?.id) && validKey(entry.key)
    && ['queued', 'running', 'delivered', 'completed', 'cancelled', 'failed'].includes(entry.state);
  const queueKnown = raw.queue?.known === true && raw.queue.held === false && Array.isArray(raw.queue.items)
    && raw.queue.items.every(deliveryKnown);
  const wakesKnown = Array.isArray(raw.wakeDeliveries) && raw.wakeDeliveries.every(deliveryKnown);
  const historyKnown = history?.known === true && Array.isArray(history.entries)
    && history.entries.every((entry) => pointer(entry?.id) && validKey(entry.key) && pointer(entry.evidence)
      && ['accepted', 'queued', 'running', 'ambiguous'].includes(entry.outcome));
  const queued = queueKnown && raw.queue.items.some((entry) => sameKey(entry.key, key));
  const waking = wakesKnown && raw.wakeDeliveries.some((entry) => sameKey(entry.key, key));
  const sameHost = input.recovery?.owner?.host === row.owner.host;
  const edge = (Array.isArray(input.edges) ? input.edges : []).find((entry) => sameOwner(entry.from, input.recovery?.owner)
    && sameOwner(entry.to, row.owner) && entry.c4Installed === true && entry.writeVerified === true
    && instant(entry.expiresAt) && Date.parse(entry.expiresAt) > at && pointer(entry.evidence));
  const temporal = record?.recordType === 'waiting-turn' && record.pause === false && nativePause(row.native, at) === 'clear'
    && Date.parse(record.lifetime.expiresAt) > at && Date.parse(record.lastMeaningfulProgress.at) <= at;
  const gates = ['none', 'user-merge', 'npm-stage', 'human-review'];
  return { key, reason, terms: [
    ...base,
    term('host-inventory', row.inventoryKnown ? 'pass' : 'unknown', row.owner.host),
    // Native guards are read before the wait record and override it.
    term('native-idle', nativeIdle(row.native) === 'pass' ? 'pass' : 'unknown',
      `activeRun=${row.native.activeRunId}; latestRun=${row.native.latestRunStatus}; blocked=${row.native.blockedOnThreadWait}`),
    term('current-record', record ? 'pass' : 'unknown', record?.conditionId ?? 'missing/stale/untrusted/incomplete record'),
    term('accepted-owner', accepted?.topLevel === true && ['Coordinator', 'Driver'].includes(accepted.role)
      && accepted.scope === record?.authority.scope && accepted.scope === input.recovery?.scope
      && accepted.authorityEvidence === record?.authority.evidence && pointer(accepted.authorityEvidence)
      && Array.isArray(accepted.nextActionEvidence) && accepted.nextActionEvidence.includes(record?.nextAction.evidence) ? 'pass' : 'unknown',
    accepted?.authorityEvidence ?? 'unknown or delegated owner'),
    term('idle-owner', row.state === 'idle' && raw.childActivity === 'none' && raw.completed === false ? 'pass' : 'unknown',
      `run=${raw.run}; children=${raw.childActivity}; completed=${raw.completed}`),
    term('human-guards', raw.requestsKnown === true && raw.pendingRequests === 0 && raw.parkedUserReply === false
      && record?.wake.mechanism !== 'user-reply'
      && gates.includes(raw.humanGate) ? 'pass' : 'unknown', `pending=${raw.pendingRequests}; gate=${raw.humanGate}`),
    term('pause-lifetime', temporal ? 'pass' : 'fail', record?.lifetime.expiresAt ?? 'unknown pause/expiry'),
    term('queue-known', queueKnown && wakesKnown ? 'pass' : 'unknown', 'native queue/held state and wake deliveries'),
    term('history-known', raw.historyKnown === true && historyKnown ? 'pass' : 'unknown',
      'owner and recovery receipt history'),
    term('condition-dedupe', prior.length === 0 ? 'pass' : 'fail', prior[0]?.evidence ?? 'no prior same-key delivery in saved history'),
    term('wake-precedence', record && (record.nextEligibleCheck === null || Date.parse(record.nextEligibleCheck) <= at)
      && !queued && !waking ? 'pass' : 'fail', 'next eligible check and same-key observed delivery'),
    term('directed-edge', sameHost ? 'n/a' : edge ? 'pass' : 'unknown', sameHost ? 'same-host' : edge?.evidence ?? 'missing installed C4/directed C5 proof'),
    term('named-condition', reason && (raw.humanGate === 'none' || reason === 'missing-diagnosis') ? 'pass' : 'fail',
      raw.blocker?.evidence ?? record?.dependency?.id ?? 'no inspected specific nonhuman condition'),
  ] };
}

function classify(row, record, at) {
  const idle = nativeIdle(row.native);
  const pause = nativePause(row.native, at);
  // Native completion is authoritative; native activity, pause and human guards outrank the wait record.
  if (row.raw.completed === true) return 'completed-cleanup';
  if (row.state === 'working' || row.raw.childActivity === 'active' || idle === 'active') return 'active-worker';
  if (row.state === 'failed') return 'failed-interrupted';
  if (pause === 'pause' || record?.pause === true) return 'explicit-pause';
  if (row.state === 'needs-you' || row.raw.parkedUserReply === true) return 'human-approval';
  if (row.state === 'unknown' || row.raw.childActivity !== 'none' || idle !== 'pass' || pause !== 'clear') return 'unknown';
  if (record?.recordType === 'closing') {
    const covered = row.raw.requestsKnown === true && row.raw.pendingRequests === 0 && row.raw.parkedUserReply === false;
    return covered ? 'completed-cleanup' : 'unknown'; // unverified request coverage cannot prove completion
  }
  return record?.waitKind ?? 'unknown';
}

// Non-gating status signals: never terms, never continuation or exit-code inputs. Incomplete native
// facts stay unknown; only positively observed absence in a complete list is fail.
function wakeNative(row, record) {
  const wake = record?.recordType === 'waiting-turn' ? record.wake : null;
  if (wake?.mechanism !== 'native-event' || wake.id === null) return 'n/a';
  const { prWatches, schedules } = row.raw;
  const tasks = row.native.pendingBackgroundTasks;
  if (/^https:\/\//.test(wake.id)) {
    if (!Array.isArray(prWatches)) return 'unknown';
    const watches = prWatches.filter((watch) => watch?.url === wake.id);
    if (watches.some((watch) => typeof watch.watching !== 'boolean')) return 'unknown';
    if (watches.some((watch) => watch.watching)) return 'pass';
    return prWatches.every((watch) => typeof watch?.url === 'string') ? 'fail' : 'unknown';
  }
  // A row without its identity could be the wake, so it rules out absence.
  if (Array.isArray(schedules) && !schedules.every((entry) => typeof entry?.scheduledTaskId === 'string')) return 'unknown';
  const rows = Array.isArray(schedules) ? schedules.filter((entry) => entry.scheduledTaskId === wake.id) : [];
  if (rows.length > 1) return 'unknown';
  if (rows.length === 1) {
    const [schedule] = rows;
    if (typeof schedule.enabled !== 'boolean' || typeof schedule.boundThreadId !== 'string') return 'unknown';
    return schedule.enabled && schedule.boundThreadId === row.owner.threadId ? 'pass' : 'fail';
  }
  if (tasks?.some((task) => task?.taskId === wake.id || task?.childThreadId === wake.id)) return 'pass';
  return Array.isArray(schedules) && tasks ? 'fail' : 'unknown';
}
function legacyWaitBlock(raw, owner) {
  if (raw.waitRecord != null || !Array.isArray(raw.messages)) return false;
  const last = raw.messages.filter((message) => message?.role === 'assistant' && sameOwner(message.author, owner)).at(-1);
  if (typeof last?.text !== 'string') return false;
  return [...last.text.matchAll(/(?:^|\n)```json\s*\n([\s\S]*?)\n```(?=\n|$)/g)].some(([, json]) => {
    try { const block = JSON.parse(json); return block?.schemaVersion === 1 && block.recordType === 'waiting-turn'; } catch { return false; }
  });
}

const passing = (terms) => terms.every((entry) => ['pass', 'n/a'].includes(entry.state));
const READ_IDENTITY = ['host', 'destinationEnvironmentId', 'path', 'runId', 'sha256', 'conditionId'];
// Every native guard the second read must observe afresh; none is inherited from the preview.
const FRESH_GUARDS = ['activeRunId', 'latestRunId', 'latestRunStatus', 'latestRunStartedAt', 'latestRunCompletedAt',
  'blockedOnThreadWait', 'pendingBackgroundTasks', 'snoozed', 'snoozedUntil', 'paused', 'pendingRequests', 'requestsKnown',
  'run', 'childActivity', 'parkedUserReply', 'humanGate', 'completed', 'queue', 'wakeDeliveries', 'blocker'];
// send-check: a complete later observation must pass on its own at its own time, with authority and
// dedupe history re-read then, match the preview read and stay ordered.
function revalidate(input, row, at, clock) {
  const r = row.raw.revalidation;
  const hold = (why) => term('revalidation', 'unknown', why);
  if (!isObj(r) || !isObj(r.rawGuards) || !instant(r.collectedAt) || !instant(r.at)) return hold('no second observation');
  const missing = FRESH_GUARDS.filter((key) => !Object.hasOwn(r.rawGuards, key));
  if (missing.length || !isObj(r.deliveryHistory)) {
    return hold(`second observation lacks ${[...missing, ...(isObj(r.deliveryHistory) ? [] : ['deliveryHistory'])].join(', ')}`);
  }
  const second = { at: Date.parse(r.at), collectedAt: Date.parse(r.collectedAt), readAt: Date.parse(r.waitRecord?.readAt) };
  if (!(at <= second.collectedAt && second.collectedAt <= second.readAt && second.readAt <= second.at
    && second.at < clock.deadlineAt)) return hold('second observation is not ordered after the preview and before the deadline');
  const inspected = r.rawGuards.blocker?.inspectedAt;
  if (!instant(inspected) || Date.parse(inspected) < second.collectedAt || Date.parse(inspected) > second.at) {
    return hold('second blocker was not inspected within the second observation');
  }
  const raw = { ...Object.fromEntries(FRESH_GUARDS.map((key) => [key, r.rawGuards[key]])),
    threadId: row.raw.threadId, threadLink: row.raw.threadLink, allowedHelperPaths: row.raw.allowedHelperPaths,
    waitRecord: r.waitRecord, activity: r.activity, activityComplete: r.activityComplete,
    messages: r.messages, historyKnown: r.historyKnown };
  const fresh = { ...row, raw, native: nativeState(raw), ...threadStatus(raw, second.at) };
  const record = currentRecord(raw, row.owner, input.budget.maxMessages, { ...clock, ...second, provenance: true });
  const later = { ...input, deliveryHistory: r.deliveryHistory };
  const checked = ownerTerms(later, fresh, record, second.at, activation(input, second.at));
  const failed = checked.terms.filter((entry) => !['pass', 'n/a'].includes(entry.state)).map((entry) => entry.term);
  if (classify(fresh, record, second.at) === 'completed-cleanup' || !checked.reason || failed.length) {
    return hold(`second observation fails ${failed.join(', ') || 'its condition'}`);
  }
  const same = READ_IDENTITY.every((field) => row.raw.waitRecord?.[field] === r.waitRecord[field]);
  return same ? term('revalidation', 'pass', `second read at ${r.waitRecord.readAt}`)
    : hold('second read differs in host, environment, path, run, sha256 or condition');
}

const MODES = ['status', 'recovery', 'send-check', 'cleanup'];
export function evaluate(input, mode = 'status') {
  if (!MODES.includes(mode)) throw Error('unknown mode');
  const saved = normalize(input);
  const result = { schemaVersion: 1, mode, coverage: saved.coverage, cursor: saved.cursor,
    owners: [], continuations: [], cleanup: null };
  if (mode === 'cleanup') result.cleanup = cleanupPlan(input);
  const recovering = mode === 'recovery' || mode === 'send-check';
  const base = recovering ? activation(input, saved.at) : [];
  const clock = { at: saved.at, collectedAt: Date.parse(input.collectedAt), deadlineAt: Date.parse(input.budget.deadlineAt) };
  for (const row of saved.threads) {
    // Status may display a local record without its activity receipt; recovery and send-check require it.
    const record = currentRecord(row.raw, row.owner, input.budget.maxMessages, { ...clock, provenance: recovering });
    const classification = classify(row, record, saved.at);
    const { raw, inventoryKnown, native, ...status } = row;
    const facts = { ...status, humanGate: raw.humanGate ?? 'unknown', classification,
      signals: { wakeNative: wakeNative(row, record), legacyWaitBlock: legacyWaitBlock(raw, row.owner) },
      terms: [term('activity-known', row.state !== 'unknown' && ['none', 'active'].includes(raw.childActivity)
        && raw.requestsKnown === true ? 'pass' : 'unknown', `native run=${raw.run}; children=${raw.childActivity}`)] };
    if (recovering) {
      const checked = ownerTerms(input, row, record, saved.at, base);
      if (mode === 'send-check') checked.terms.push(revalidate(input, row, saved.at, clock));
      facts.terms = checked.terms;
      if (classification !== 'completed-cleanup' && checked.reason && passing(checked.terms)) {
        result.continuations.push({ key: checked.key, target: row.owner, reason: checked.reason,
          evidence: [record.authority.evidence, record.nextAction.evidence, raw.blocker.evidence],
          message: 'Revalidate; act only within your existing authorized next action.' });
      }
    }
    result.owners.push(facts);
  }
  return result;
}
