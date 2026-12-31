// Adapted from Axstack 12.0.0, scripts/placement-reserve.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { hostDecision, readHolds } from '../fleet/holds.mjs';
import { modelFamily } from './model-binding.mjs';
import { isSavedAttempt, reconcileLaunch } from './remote-reconcile.mjs';
import {
  accountLiveCapacity, AGY_QUOTA_MAX_AGE_MS, checkLiveTaskClasses, exactProject,
  liveEvidenceDigest, liveRouteCapacity, peerClock, QUOTA_MAX_AGE_MS,
  routeEvidenceExpiry, FLEET_MAX_AGE_MS as MAX_AGE,
} from './placement-capacity.mjs';

const SCHEMA = 'axstack-placement/1';
const MAX_HISTORY_ITEMS = 100_000;
const MAX_HISTORY_PAGES = 2_048;
const MAX_PAGE_ITEMS = 100;
const MAX_DELEGATE_TEXT = 256 * 1024;
const UNKNOWN_CALL = {
  unknown: true, marker: undefined, reservationId: undefined, clientRequestId: null,
  input: null, rejected: false,
};
const ROLES = {
  'axstack-author': ['implementation'],
  'axstack-reviewer': ['review'], 'axstack-scout': ['research'],
  'axstack-verifier': ['test'], 'axstack-sweeper': ['general'],
  'axstack-council': ['research', 'design', 'review'],
};
const object = (v) => v !== null && typeof v === 'object'
  && !Array.isArray(v);
const id = (v) => typeof v === 'string'
  && /^[A-Za-z0-9][A-Za-z0-9._:%-]{0,511}(?![\s\S])/.test(v);
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const unique = (values) => new Set(values).size === values.length;
const exact = (v, keys) => object(v)
  && Object.keys(v).length === keys.length
  && keys.every((key) => Object.hasOwn(v, key));
const canonical = (v) => JSON.stringify(v, (_, item) => object(item)
  ? Object.fromEntries(
    Object.keys(item).sort().map((k) => [k, item[k]]),
  )
  : item);
const equal = (a, b) => canonical(a) === canonical(b);
const path = (v) => typeof v === 'string' && v.length <= 1024
  && v.split('/').every((part) => /^[\w.-]+(?![\s\S])/.test(part)
    && !['.', '..', '.git'].includes(part.toLowerCase()));
const absolute = (v) => typeof v === 'string' && v.startsWith('/')
  && path(v.slice(1));
const timestamp = (v) => typeof v === 'string'
  && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v
  ? Date.parse(v) : NaN;

function historyItems(history, driver, now) {
  const { boundary, pages } = history ?? {};
  const items = [];
  const tail = [];
  const incomplete = () => ({
    items, tail, complete: false, caughtUp: false,
  });
  const position = boundary?.position;
  if ((position !== -1 && !count(position))
    || !count(boundary?.observedAt) || boundary.observedAt > now
    || position >= MAX_HISTORY_ITEMS
    || !Array.isArray(pages) || !pages.length
    || pages.length > MAX_HISTORY_PAGES) return incomplete();

  const seen = new Set();
  let next = 0;
  let previousCount = position + 1;
  for (const [index, page] of pages.entries()) {
    const read = page?.read;
    const itemCount = read?.thread?.itemCount;
    if (page?.afterPosition !== next - 1
      || read?.thread?.threadId !== driver.threadId
      || !count(itemCount) || itemCount < previousCount
      || !Array.isArray(read.items)
      || read.items.length > MAX_PAGE_ITEMS
      || next + read.items.length > itemCount
      || typeof read.hasMore !== 'boolean'
      || read.nextPosition !== (read.items.at(-1)?.position ?? null)) {
      return incomplete();
    }
    previousCount = itemCount;
    for (const item of read.items) {
      if (!id(item?.itemId) || seen.has(item.itemId)
        || item.position !== next) return incomplete();
      seen.add(item.itemId);
      next++;
      if (item.position <= position) items.push(item);
      else tail.push(item);
    }
    const pinned = next > position;
    if (index === pages.length - 1) {
      const complete = pinned
        && (items.at(-1)?.itemId ?? null) === boundary.itemId;
      const caughtUp = complete && next === itemCount && !read.hasMore;
      return { items, tail, complete, caughtUp };
    }
    if (read.items.length === 0 || (!pinned && !read.hasMore)) {
      return incomplete();
    }
  }
  return incomplete();
}

function placementRecord(item, driver) {
  if (!['assistant_message', 'user_message', 'subagent']
    .includes(item.type)) return null;
  const fromDriver = item.type === 'assistant_message'
    && item.visibility === 'local' && item.createdBy === 'agent'
    && item.creationSource === 'provider' && item.senderThreadId == null
    && item.sourceThreadId === driver.threadId;
  const text = typeof item.text === 'string' ? item.text : '';
  const prefix = text.trimStart();
  const structured = prefix.startsWith('{');
  let record;
  if (structured && text.length <= 65_536) {
    try { record = JSON.parse(text); } catch { /* Apparent record. */ }
  }
  const tagged = object(record)
    ? typeof record.schema === 'string'
      && /^axstack-placement(?:\/|$)/.test(record.schema)
    : structured && /"schema"\s*:\s*"axstack-placement(?:\/|")/
      .test(prefix);
  const uncertain = fromDriver && item.textTruncated === true
    && (structured || prefix === '');
  if (!tagged && !uncertain) return null;

  // A cut-off object can still identify one known reservation.
  const key = record?.reservationId ?? (tagged
    ? prefix.match(/"reservationId"\s*:\s*"([^"]+)"/)?.[1] : null);
  return { fromDriver, text, record, key };
}

function validReservation(record, driver) {
  const { scope, binding, host, projectPath, label } = record;
  const { writerLabs } = record;
  const fields = ['schema', 'kind', 'reservationId', 'scope', 'binding',
    'host', 'projectPath', 'label', 'writerLabs'];
  const paths = scope?.paths;
  return exact(record, fields) && id(host) && absolute(projectPath)
    && typeof label === 'string' && label.length <= 128
    && /^[\p{L}\p{N}_. ()@-]+(?![\s\S])/u.test(label)
    && exact(scope, ['parentThreadId', 'grantId', 'briefDigest', 'repo',
      'base', 'requiredHead', 'ref', 'dependencies', 'paths'])
    && scope.parentThreadId === driver.threadId && id(scope.grantId)
    && typeof scope.briefDigest === 'string'
    && /^[a-f0-9]{64}(?![\s\S])/.test(scope.briefDigest)
    && typeof scope.repo === 'string'
    && /^[a-z0-9.-]+\/[a-z0-9_.-]+\/[a-z0-9_.-]+(?![\s\S])/
      .test(scope.repo)
    && [scope.base, scope.requiredHead].every((v) =>
      typeof v === 'string' && /^[a-f0-9]{40}(?![\s\S])/.test(v))
    && Array.isArray(scope.dependencies)
    && scope.dependencies.every((dep) => id(dep?.id)
      && dep.state === 'verified')
    && Array.isArray(paths) && paths.length > 0 && paths.every(path)
    && unique(paths) && Array.isArray(writerLabs)
    && writerLabs.every(id)
    && exact(binding, ['environmentId', 'projectId', 'lab',
      'quotaPoolId', 'model', 'providerInstanceId', 'runtimeMode',
      'options', 'isolation', 'role'])
    && [binding.environmentId, binding.projectId, binding.lab,
      binding.quotaPoolId, binding.model, binding.providerInstanceId,
      binding.runtimeMode].every(id)
    && object(binding.options) && Object.hasOwn(ROLES, binding.role)
    && binding.isolation === (binding.role === 'axstack-author'
      ? 'worktree' : 'shared');
}

function localPlacementAttempt(attempt) {
  return exact(attempt, ['schemaVersion', 'attemptId', 'clientRequestId', 'marker',
    'savedAt', 'parent', 'target', 'inputs', 'writerLabs'])
    && attempt.schemaVersion === 2
    && [attempt.attemptId, attempt.clientRequestId, attempt.marker].every(id)
    && exact(attempt.parent, ['environmentId', 'threadId', 'runId'])
    && attempt.parent.environmentId === attempt.target?.environmentId
    && attempt.target?.isolation === 'shared';
}

function matchesAttempt(row, entry, driver, liveMode) {
  const { record, item, at } = entry;
  const attempt = record.attempt;
  const { scope, binding, label, projectPath } = row.reservation;
  const { recheck } = row;
  const keys = ['schema', 'kind', 'reservationId', 'recheckItemId',
    'attempt'];
  if (!exact(record, keys) || !(isSavedAttempt(attempt)
    || (liveMode && localPlacementAttempt(attempt))) || !recheck
    || recheck.record.outcome !== 'pass'
    || record.recheckItemId !== recheck.item.itemId
    || attempt.parent.environmentId !== driver.environmentId
    || attempt.parent.threadId !== driver.threadId
    || attempt.parent.runId !== item.runId
    || recheck.item.runId !== item.runId
    || !(recheck.at <= timestamp(attempt.savedAt)
      && timestamp(attempt.savedAt) <= at
      && at < recheck.record.expiresAt)) return false;
  if (!ROLES[binding.role].includes(attempt.target.role)) return false;
  const expected = {
    ...binding, label, projectPath, role: attempt.target.role,
  };
  delete expected.lab;
  delete expected.quotaPoolId;
  return equal(attempt.target, expected)
    && equal(attempt.writerLabs, row.reservation.writerLabs)
    && equal(attempt.inputs, {
      grantId: scope.grantId, briefSha256: scope.briefDigest,
      repository: scope.repo.split('/').slice(1).join('/'),
      base: scope.base, head: scope.requiredHead, paths: scope.paths,
    });
}

function collectTransitions(items, driver, verifiedRuns, through, liveMode) {
  const runs = new Set(verifiedRuns.filter((run) =>
    run?.environmentId === driver.environmentId
    && run.threadId === driver.threadId && id(run.runId))
    .map(({ runId }) => runId));
  const rows = new Map();
  const identities = new Map();
  let unmatched = false;
  for (const item of items) {
    const candidate = placementRecord(item, driver);
    if (!candidate) continue;
    const { record, key, fromDriver, text } = candidate;
    const at = timestamp(item.updatedAt);
    const authentic = fromDriver && item.status === 'completed'
      && item.textTruncated === false && runs.has(item.runId)
      && at <= through && text === JSON.stringify(record);
    const row = rows.get(key);
    if (!authentic || record?.schema !== SCHEMA || !id(key)) {
      if (row) row.conflict = true;
      else if (fromDriver) unmatched = true;
      continue;
    }
    const entry = { item, record, at, authentic };
    if (record.kind === 'reserve') {
      if (!validReservation(record, driver) || row) {
        if (row) row.conflict = true;
        unmatched = true;
        continue;
      }
      rows.set(key, {
        reservation: record, item, at, recheck: null, saves: [],
        calls: [], possibleLaunch: false, conflict: false,
      });
    } else if (!row) {
      unmatched = true;
    } else if (record.kind === 'recheck') {
      const valid = exact(record, ['schema', 'kind', 'reservationId',
        'reservationItemId', 'outcome', 'expiresAt'])
        && record.reservationItemId === row.item.itemId
        && ['pass', 'fail'].includes(record.outcome)
        && count(record.expiresAt)
        && at >= (row.recheck?.at ?? row.at)
        && (record.outcome === 'fail'
          || (at < record.expiresAt
            && record.expiresAt - at <= MAX_AGE));
      if (valid && row.recheck?.record.outcome !== 'fail'
        && !row.saves.length) row.recheck = entry;
      else row.conflict = true;
    } else if (record.kind === 'save') {
      row.saves.push(entry);
      if (row.saves.length !== 1 || !matchesAttempt(row, entry, driver, liveMode)) {
        row.conflict = true;
      } else row.localAttempt = record.attempt.schemaVersion === 2;
      for (const field of ['attemptId', 'marker', 'clientRequestId']) {
        const value = record.attempt?.[field];
        if (!id(value)) continue;
        const identity = `${field}:${value}`;
        const matched = identities.get(identity) ?? new Set();
        const earlier = matched.values().next().value;
        if (earlier) earlier.conflict = row.conflict = true;
        matched.add(row);
        identities.set(identity, matched);
      }
    } else {
      row.conflict = true;
    }
  }
  return { rows, unmatched, identities };
}

function hasTaskId(output) {
  const pending = [output];
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === 'string') {
      if (/\btaskId\b/.test(value)) return true;
      if (/^\s*[{["]/.test(value)) {
        try {
          pending.push(JSON.parse(value));
        } catch { /* Error text. */ }
      }
    } else if (object(value) || Array.isArray(value)) {
      if (Object.hasOwn(value, 'taskId')) return true;
      for (const child of Object.values(value)) pending.push(child);
    }
  }
  return false;
}

function delegateIdentity(input) {
  if (!object(input) || typeof input.task !== 'string' || input.task.length > MAX_DELEGATE_TEXT) {
    return null;
  }
  const lines = input.task.split(/\r?\n/);
  const markers = lines.filter((line) => line.startsWith('Placement-Original: '));
  const reservations = lines.filter((line) => line.startsWith('Placement-Reservation: '));
  const marker = markers[0]?.slice('Placement-Original: '.length);
  const reservationId = reservations[0]?.slice('Placement-Reservation: '.length);
  return {
    marker, reservationId, clientRequestId: id(input.clientRequestId) ? input.clientRequestId : null,
    unknown: markers.length > 1 || reservations.length > 1
      || (marker != null && !id(marker)) || (reservationId != null && !id(reservationId)),
  };
}

function rawCall(item) {
  if (item.type !== 'dynamic_tool') return null;
  const text = typeof item.text === 'string' ? item.text : '';
  const delegateName = /(^|[._])delegate_task$/;
  const prefix = text.match(/^\s*\{\s*"toolName"\s*:\s*"([^"]+)"/)?.[1];
  if (prefix && !delegateName.test(prefix)) return null;
  if (text.length > MAX_DELEGATE_TEXT) return UNKNOWN_CALL;
  let tool;
  try { tool = JSON.parse(text); } catch { /* Incomplete tool item. */ }
  const name = tool?.toolName ?? prefix;
  if (!name || typeof name !== 'string') return UNKNOWN_CALL;
  if (!delegateName.test(name)) return null;
  const identity = delegateIdentity(tool?.input);
  if (!identity) return UNKNOWN_CALL;
  return {
    ...identity, input: tool.input,
    rejected: item.status === 'failed' && tool.output?.isError === true
      && !hasTaskId(tool.output),
    unknown: item.textTruncated !== false || identity.unknown,
  };
}

function matchesCall(input, attempt) {
  const {
    role, isolation, runtimeMode, environmentId, projectId,
    providerInstanceId, model, options,
  } = attempt.target;
  return input.role === role && input.isolation === isolation
    && input.runtimeMode === runtimeMode
    && equal(input.target, {
      environmentId, projectId, providerInstanceId, model, options,
    });
}

function attachCalls(items, rows, identities, driver, position) {
  let complete = true;
  const uncertainTargets = [];
  for (const item of items) {
    const call = rawCall(item);
    if (!call) continue;
    const byMarker = id(call.marker) && identities.get(`marker:${call.marker}`);
    const byKey = id(call.clientRequestId) && identities.get(`clientRequestId:${call.clientRequestId}`);
    const matches = new Set([...(byMarker || []), ...(byKey || [])]);
    const reserved = rows.get(call.reservationId);
    if (reserved) matches.add(reserved);
    if (!matches.size) {
      if (call.unknown || call.marker != null
        || call.reservationId != null) complete = false;
      continue;
    }
    const local = item.sourceThreadId === driver.threadId
      && item.visibility === 'local';
    for (const row of matches) {
      const saved = row.saves[0];
      const attempt = saved?.record.attempt;
      if (local) {
        if (item.position <= position) row.calls.push(item);
        row.possibleLaunch ||= !call.rejected;
      }
      if (call.unknown || !local || matches.size !== 1
        || row.calls.length > 1 || !(row.localAttempt || isSavedAttempt(attempt))
        || attempt.marker !== call.marker
        || attempt.clientRequestId !== call.clientRequestId
        || call.reservationId !== row.reservation.reservationId
        || item.position <= saved.item.position
        || item.runId !== saved.item.runId
        || !matchesCall(call.input, attempt)) row.conflict = true;

      if (local) {
        const actual = call.input?.target;
        const expected = row.reservation.binding;
        if (actual?.environmentId !== expected.environmentId
          || actual?.providerInstanceId !== expected.providerInstanceId
          || actual?.model !== expected.model) {
          uncertainTargets.push(actual);
        }
      }
    }
  }
  return { complete, uncertainTargets };
}

function routeMatches(route, reservation) {
  return route.host === reservation.host
    && route.environmentId === reservation.binding.environmentId
    && route.projectId === reservation.binding.projectId
    && equal(route.binding, reservation.binding)
    && route.fleet?.inputs?.checkoutPath === reservation.projectPath;
}

function uncertainCapacity(route, targets) {
  return targets.some((target) => {
    const family = modelFamily(target?.model);
    const lab = family === 'codex' ? 'openai' : family;
    return !id(target?.environmentId) || !id(target.providerInstanceId)
      || !lab || target.environmentId === route.environmentId
      || lab === route.binding?.lab;
  });
}

function closure(row, proofs, items) {
  const check = row.recheck;
  if (check?.record.outcome !== 'fail') return false;
  return proofs.some((proof) => {
    const end = items.get(proof?.throughItemId);
    return end && end.position >= check.item.position
      && proof.reservationId === row.reservation.reservationId
      && proof.reservationItemId === row.item.itemId
      && proof.recheckItemId === check.item.itemId
      && proof.zeroSubmissions === true
      && proof.laterSubmissionPossible === false
      && ![...row.calls, ...row.saves.map(({ item }) => item)]
        .some((item) => item.position <= end.position);
  });
}

function retainedLaunch(attempt, { evidence, at, report }) {
  const parent = evidence?.parentHistory;
  const matchingParent = ['environmentId', 'threadId', 'runId']
    .every((key) => parent?.[key] === attempt.parent[key]);
  const hasLinkedRecord = (page) => Array.isArray(page?.records)
    && page.records.some((row) => row?.marker === attempt.marker
      || row?.clientRequestId === attempt.clientRequestId);
  if (report.original || (matchingParent && Array.isArray(parent.pages)
    && parent.pages.some(hasLinkedRecord))) return true;

  // An old capture can rule out nonlaunch without releasing capacity.
  const atCapture = reconcileLaunch(attempt, evidence,
    new Date(at).toISOString());
  return Boolean(atCapture.original) || atCapture.terms.some((term) =>
    term.state === 'fail'
    && ['peer-search', 'search'].includes(term.term));
}

function reconcile(row, observations, items, now, verifyNonlaunch) {
  // Local settlement is checked by the existing local procedure. Keep its
  // charge for this batch because the remote reconciler cannot release it.
  if (!row.saves.length || row.conflict || row.localAttempt) return {};
  const saved = row.saves[0];
  const attempt = saved.record.attempt;
  const reports = [];
  for (const observation of observations) {
    if (observation?.reservationId !== row.reservation.reservationId) {
      continue;
    }
    const end = items.get(observation.throughItemId);
    const at = observation.observedAt;
    if (!end || end.position < saved.item.position || !count(at)
      || !(at >= saved.at && at >= timestamp(end.updatedAt)
        && at <= now)
      || row.calls.some((item) => item.position > end.position
        && timestamp(item.updatedAt) <= at)) return { conflict: true };
    const report = reconcileLaunch(attempt, observation.evidence,
      new Date(now).toISOString(), verifyNonlaunch);
    reports.push({ report, at, end, evidence: observation.evidence });
  }
  reports.sort((a, b) => a.at - b.at);
  const last = reports.at(-1);
  if (!last) return {};
  const settled = ({ ok, state, settledEffects }) => ok
    && (state === 'nonlaunch'
      || (settledEffects && ['terminal', 'stopped'].includes(state)));
  const prior = reports.slice(0, -1);
  const nonlaunchConflict = last.report.state === 'nonlaunch'
    && (row.possibleLaunch || prior.some((observation) =>
      retainedLaunch(attempt, observation)));
  const conflict = nonlaunchConflict || prior.some(({ report }) =>
    (settled(report) && (!settled(last.report)
      || report.state !== last.report.state))
    || (report.ok && report.original && last.report.ok
      && (!last.report.original
        || report.original.runId !== last.report.original.runId
        || report.original.threadId !== last.report.original.threadId
        || (report.original.taskId && last.report.original.taskId
          && report.original.taskId !== last.report.original.taskId))));
  const laterCall = row.calls.some((item) =>
    item.position > last.end.position);
  return { report: last.report, conflict: conflict || laterCall,
    released: !conflict && !laterCall && settled(last.report) };
}

const covers = (a, b) => a === b || b.startsWith(`${a}/`);
const overlap = (a, b) => covers(a.toLowerCase(), b.toLowerCase())
  || covers(b.toLowerCase(), a.toLowerCase());
const forScope = (row, scope) =>
  Object.entries(scope).every(([key, value]) => (key === 'host'
    ? row.reservation.host : row.reservation.binding[key]) === value);

function capacityCount(limit, cover, rows, scope, credit, now, maxAge) {
  if (!limit || !cover || cover.observedAt !== limit.observedAt
    || cover.expiresAt !== limit.expiresAt || limit.clock !== 'driver'
    || !(limit.observedAt <= now && now < limit.expiresAt
      && now - limit.observedAt < maxAge)
    || ![cover.limit, cover.occupied, cover.disjoint].every(count)
    || !Array.isArray(cover.included) || !unique(cover.included)
    || cover.included.length + cover.disjoint !== cover.occupied) {
    return null;
  }
  const matching = rows.filter((row) => forScope(row, scope));
  const included = new Set(cover.included);
  if ([...included].some((id) => !matching.some((row) =>
    row.id === id && row.at <= limit.observedAt))) return null;
  const held = matching.filter(({ charged }) => charged);
  const additional = held.filter(({ id }) => !included.has(id)).length;
  const free = cover.limit - cover.occupied - additional;
  const creditInOccupancy = credit != null && included.has(credit.id);
  const creditInHeld = credit != null && !creditInOccupancy
    && held.includes(credit);
  return {
    ...scope, held: held.length, occupied: cover.occupied,
    reserved: additional, free, rankFree: free
      + Number(creditInOccupancy || creditInHeld),
    occupiedForRank: cover.occupied - Number(creditInOccupancy),
    reservedForRank: additional - Number(creditInHeld),
  };
}

function only(rows, matches) {
  if (!Array.isArray(rows)) return null;
  const matching = rows.filter(matches);
  return matching.length === 1 ? matching[0] : null;
}

function accountCapacity(evidence, coverage, rows, credit, now) {
  const slots = (evidence.slots ?? []).map((slot) => {
    const cover = only(coverage?.slots, (row) =>
      equal(row?.scope, slot.scope));
    const valid = cover && slot.limit === cover.limit
      && slot.occupied === cover.occupied && slot.reserved === 0
      && slot.authority === 'fixture'
      && slot.source === 'placement-fixture';
    return valid ? capacityCount(slot, cover, rows, slot.scope,
      credit, now, MAX_AGE) : null;
  });
  const pools = (evidence.quotaPools ?? []).map((pool) => {
    const agy = pool?.lab === 'google' && pool?.source === 't3-cache';
    return capacityCount(
      pool, only(coverage?.pools, (row) => row?.id === pool.id), rows,
      { quotaPoolId: pool.id }, credit, now,
      agy ? AGY_QUOTA_MAX_AGE_MS + 1 : QUOTA_MAX_AGE_MS,
    );
  });
  return {
    slots: slots.filter(Boolean), pools: pools.filter(Boolean),
    evidence: {
      ...evidence,
      slots: (evidence.slots ?? []).flatMap((slot, i) =>
        slots[i] ? [{ ...slot, occupied: slots[i].occupiedForRank,
          reserved: slots[i].reservedForRank }] : []),
      quotaPools: (evidence.quotaPools ?? []).filter((_, i) =>
        pools[i]?.rankFree > 0),
    },
  };
}

function accountLive(evidence, live, owner, driver, nonRepositories, classObservations,
  rows, credit, now, placementPolicy) {
  const { schemaVersion, slots, quotaPools, ...routeFacts } = evidence;
  const unavailable = (hold) => ({ hold, slots: [], pools: [], evidence: null });
  if (schemaVersion !== 1 || slots !== undefined || quotaPools !== undefined
    || !exact(live, ['origin', 'hosts', 'quota'])) {
    return unavailable('live placement requires source observations and no fixture capacity');
  }
  const charges = rows.filter(({ charged }) => charged).map((row) => {
    const original = row.receipt?.ok && row.receipt.state === 'live' && row.receipt.original;
    return {
      id: row.id, host: row.reservation.host, binding: row.reservation.binding,
      original: original ? {
        environmentId: original.environmentId, threadId: original.threadId, runId: original.runId,
      } : null,
    };
  });
  const advisory = { ...routeFacts, schemaVersion: 2,
    live: { ...live, owner, driver, nonRepositories: nonRepositories ?? [],
      charges, credit: credit?.id ?? null,
      ...(classObservations === undefined ? {} : { classObservations }) } };
  const capacity = accountLiveCapacity(advisory, now, placementPolicy);
  if (capacity.hold) return unavailable(capacity.hold);
  const localHost = evidence.local.host;
  advisory.routes = advisory.routes.filter((route) =>
    placementPolicy.hosts.includes(route.host)
    && (route.host === localHost || !placementPolicy.localOnlyOrigins.includes(localHost))
    && checkLiveTaskClasses(route, evidence.work, localHost, classObservations, now, placementPolicy).reasons.length === 0);
  const eligible = evidence.work.target.role !== 'axstack-author' && advisory.routes.some((route) => {
    const isLocal = route.host === evidence.local.host;
    const clock = isLocal ? null : peerClock(route.clockBrackets, now);
    const { reasons, hostSlots, labSlots, quota } = liveRouteCapacity(route, capacity, now);
    return reasons.length === 0 && hostSlots?.free > 0 && labSlots?.free > 0 && quota?.available
      && exactProject(route, evidence.work, evidence.local, isLocal, advisory.live, clock, now);
  });
  const hold = eligible ? null : 'no eligible live placement route';
  return { ...capacity, hold, evidence: advisory };
}

const liveRechecks = new WeakMap();
const claimedReservations = new Set();

/**
 * Derive fixture or live advisory inputs from trusted captures. For live,
 * the driver supplies the independently verified owner grant and fleet policy separately.
 */
export function derivePlacement({
  evidence, driver, history, verifiedRuns, coverage, now,
  closures = [], reconciliations = [], verifyNonlaunch = undefined,
  forReservation = undefined, live, trustedOrigin, nonRepositories, classObservations, placementPolicy,
}) {
  if (!id(driver?.environmentId) || !id(driver?.threadId)) {
    return { slots: [], pools: [], evidence: null, hold: 'placement driver unverified',
      reservations: [], grantsAuthority: false };
  }
  const liveMode = live !== undefined || trustedOrigin !== undefined || classObservations !== undefined
    || nonRepositories !== undefined || evidence.schemaVersion !== 1;
  const view = historyItems(history, driver, now);
  const cutoff = history?.boundary?.observedAt;
  const fresh = count(cutoff) && now - cutoff < MAX_AGE;
  const items = new Map(view.items.map((item) => [item.itemId, item]));
  const runsKnown = Array.isArray(verifiedRuns);
  const { rows, unmatched, identities } = collectTransitions(
    view.items, driver, runsKnown ? verifiedRuns : [], cutoff, liveMode,
  );
  // Later calls can disprove a release while accounting stays pinned.
  const calls = attachCalls([...view.items, ...view.tail], rows,
    identities, driver, view.items.length - 1);
  const complete = runsKnown && calls.complete && view.complete
    && !unmatched;
  const relevantTail = view.tail.some((item) =>
    placementRecord(item, driver) || rawCall(item));
  const canRelease = complete && fresh && view.caughtUp
    && !relevantTail;
  const reservations = [...rows].map(([id, row]) => {
    const closed = closure(row, closures, items);
    const receipt = complete && fresh
      ? reconcile(row, reconciliations, items, now, verifyNonlaunch)
      : {};
    const conflict = row.conflict || receipt.conflict === true
      || (closed && (row.saves.length > 0 || row.calls.length > 0));
    const released = canRelease && !conflict
      && (closed || receipt.released);
    return {
      id, reservation: row.reservation, itemId: row.item.itemId,
      runId: row.item.runId, at: row.at,
      recheck: row.recheck, save: row.saves[0] ?? null,
      submissionCount: row.calls.length,
      closed, conflict, charged: !released,
      receipt: receipt.report ?? null,
    };
  });

  const availableRoutes = evidence.routes.filter((route) =>
    !uncertainCapacity(route, calls.uncertainTargets));
  const credit = reservations.find((row) =>
    row.id === forReservation && row.charged
    && !row.closed && !row.conflict
    && (!liveMode || (row.runId === driver.runId && row.submissionCount === 0
      && !row.receipt?.original))
    && equal(row.reservation.scope, evidence.work.scope)
    && equal(row.reservation.writerLabs, evidence.work.writerLabs)
    && availableRoutes.some((route) =>
      routeMatches(route, row.reservation)));
  const candidate = {
    ...evidence, routes: credit ? availableRoutes.filter((route) =>
      routeMatches(route, credit.reservation)) : availableRoutes,
  };
  const capacity = liveMode
    ? accountLive(candidate, live, trustedOrigin, driver, nonRepositories, classObservations,
      reservations, credit, now, placementPolicy)
    : accountCapacity(candidate, coverage, reservations, credit, now);
  const capacityHold = liveMode ? capacity.hold
    : candidate.routes.some(({ host, binding }) =>
      capacity.slots.some((slot) => slot.host === host)
      && capacity.slots.some((slot) => slot.lab === binding?.lab)
      && capacity.pools.some((pool) => pool.quotaPoolId === binding?.quotaPoolId))
      ? null : 'placement capacity unavailable';
  const scope = evidence.work.scope;
  const overlapping = reservations.some((row) => row.charged
    && row !== credit && row.reservation.scope.repo === scope.repo
    && row.reservation.scope.paths.some((a) =>
      scope.paths.some((b) => overlap(a, b))));
  const scoped = driver.environmentId === evidence.local.environmentId
    && driver.threadId === scope.parentThreadId;
  const hold = !complete ? 'placement history incomplete or unmatched'
    : !fresh ? 'placement history stale'
    : relevantTail ? 'placement activity advanced beyond cutoff'
    : !view.caughtUp ? 'placement activity tail unverified'
    : !scoped ? 'placement driver mismatch'
    : forReservation != null && !credit ? 'reservation unavailable'
    : overlapping ? 'assignment overlaps a charged reservation'
    : capacityHold;
  const result = { ...capacity, evidence: hold ? null : capacity.evidence,
    hold, reservations, grantsAuthority: false };
  if (liveMode && !hold && credit && credit.recheck?.record.outcome === 'pass') {
    const expiresAt = Math.min(credit.recheck.record.expiresAt, cutoff + MAX_AGE,
      capacity.expiresAt, routeEvidenceExpiry(result.evidence, now, placementPolicy));
    liveRechecks.set(result, {
      reservationId: credit.id,
      reservationKey: canonical([driver.environmentId, driver.threadId, credit.itemId]),
      recheckItemId: credit.recheck.item.itemId, evidenceSha256: liveEvidenceDigest(result.evidence),
      host: credit.reservation.host, binding: canonical(credit.reservation.binding),
      localHost: evidence.local.host,
      origin: canonical(trustedOrigin), work: canonical(evidence.work),
      placementPolicy: canonical(placementPolicy),
      now, cutoff, observedAt: capacity.observedAt,
      expiresAt, savedAt: credit.save?.at,
      attempt: credit.save ? structuredClone(credit.save.record.attempt) : null,
    });
  }
  return result;
}

function freshRank(check, report, ranked, current) {
  const routes = ranked?.placement?.routes;
  const route = Array.isArray(routes) && routes.length === 1 ? routes[0] : null;
  const generatedAt = timestamp(ranked?.generatedAt);
  const probeAge = route?.evidenceAgesMs?.probe;
  return ranked?.placement?.grantsAuthority === false && ranked.localHost === check.localHost
    && route?.host === check.host && canonical(route.binding) === check.binding
    && route.hostHeadroom?.withinLimits === true && route.reasons?.length === 0
    && route.evidenceSchemaVersion === 2 && check.evidenceSha256 !== null
    && route.evidenceSha256 === check.evidenceSha256
    && liveEvidenceDigest(report.evidence) === check.evidenceSha256
    && count(probeAge) && generatedAt <= current
    && check.now <= generatedAt - probeAge && current - (generatedAt - probeAge) < MAX_AGE;
}

/**
 * Consume one volatile opportunity before a direct tool call by the driver.
 * Construct once before collecting the pre-save recheck and discard on a gap.
 * The boolean is neither a task receipt nor proof that a call was made.
 */
export function createPlacementAdmission(clock = Date.now) {
  const startedAt = clock();
  let pending = null;
  let holdReason = null;
  function canOffer({ host, localHost }) {
    const decision = hostDecision(readHolds({ localLabel: localHost }), host);
    holdReason = decision.reason;
    return decision.offer;
  }

  return {
    get holdReason() { return holdReason; },
    prepare(report, ranked, request) {
      holdReason = null;
      const check = liveRechecks.get(report);
      const identity = delegateIdentity(request);
      const current = clock();
      if (pending || !check || check.attempt
        || !identity || identity.unknown || !identity.marker || !identity.clientRequestId
        || identity.reservationId !== check.reservationId
        || !(check.observedAt > startedAt && check.now <= current
          && current < check.expiresAt)
        || !freshRank(check, report, ranked, current)
        || claimedReservations.has(check.reservationKey)
        || !canOffer(check) || clock() >= check.expiresAt) return false;
      claimedReservations.add(check.reservationKey);
      pending = { ...check, request: canonical(request) };
      return true;
    },
    consume(report, ranked, request) {
      const prepared = pending;
      pending = null;
      holdReason = null;
      const check = liveRechecks.get(report);
      const identity = delegateIdentity(request);
      const current = clock();
      if (!prepared || !check?.attempt || !identity || identity.unknown
        || prepared.request !== canonical(request)
        || check.reservationKey !== prepared.reservationKey
        || check.recheckItemId !== prepared.recheckItemId || check.origin !== prepared.origin
        || check.work !== prepared.work || check.placementPolicy !== prepared.placementPolicy
        || identity.reservationId !== check.reservationId || identity.marker !== check.attempt.marker
        || identity.clientRequestId !== check.attempt.clientRequestId || !matchesCall(request, check.attempt)
        || !freshRank(check, report, ranked, current)
        || !(prepared.now <= check.savedAt && check.savedAt < check.observedAt
          && check.savedAt <= check.cutoff)) return false;
      return canOffer(check) && clock() < check.expiresAt;
    },
  };
}
