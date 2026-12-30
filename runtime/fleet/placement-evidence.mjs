// Adapted from Axstack 12.0.0, tools/axnet-load/placement-evidence.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { TASK_CLASSES } from './host-placement.mjs';
import { validRefname, modelFamily } from './placement-identity.mjs';

export const MAX_PLACEMENT_EVIDENCE_BYTES = 1024 * 1024;
import {
  accountLiveCapacity, ageOf, AGY_QUOTA_MAX_AGE_MS, checkLiveTaskClasses, exactProject,
  FLEET_MAX_AGE_MS, liveEvidenceDigest, liveRouteCapacity, peerClock, QUOTA_MAX_AGE_MS,
  requiredClasses, TRANSFER_MAX_AGE_MS, validPlacementHost as host, validPlacementPolicy,
} from './placement-capacity.mjs';

export { FLEET_MAX_AGE_MS };
const LABS = ['claude', 'openai', 'google', 'grok'];
const ROLES = ['axstack-author', 'axstack-reviewer', 'axstack-scout',
  'axstack-verifier', 'axstack-sweeper', 'axstack-council'];
const RUNTIME_MODES = ['approval-required', 'auto-accept-edits', 'auto',
  'full-access'];
const EFFORT_KEYS = ['effort', 'reasoningEffort', 'thought_level'];

const matches = (pattern) => (value) => typeof value === 'string'
  && pattern.test(value);
const id = matches(/^[A-Za-z0-9][A-Za-z0-9._:%-]{0,191}(?![\s\S])/);
const sha = matches(/^(?:[0-9a-f]{40}|[0-9a-f]{64})(?![\s\S])/);
const digest = matches(/^[0-9a-f]{64}(?![\s\S])/);
const pathPart = matches(/^[A-Za-z0-9_.-]{1,255}(?![\s\S])/);
const bool = (value) => typeof value === 'boolean';
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const time = (value) => count(value) && value <= 253_402_300_799_999;
const pct = (value) => Number.isFinite(value) && value >= 0 && value <= 100;
const pressure = (value) => Number.isFinite(value) && value >= 0 && value <= 10;
const oneOf = (...values) => (value) => values.includes(value);
const nullable = (valid) => (value) => value === null || valid(value);
const list = (valid, limit) => (value) => Array.isArray(value)
  && value.length <= limit && Array.from(value).every(valid);
const unique = (values) => new Set(values).size === values.length;
const ids = (value) => list(id, 128)(value) && unique(value);
const record = (value) => value != null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

function shape(required, optional = {}) {
  return (value) => record(value)
    && Object.entries(required).every(([key, valid]) => (
      Object.hasOwn(value, key) && valid(value[key])
    ))
    && Object.keys(value).every((key) => Object.hasOwn(required, key)
      || (Object.hasOwn(optional, key) && optional[key](value[key])));
}

const safePath = (value) => typeof value === 'string' && value.length <= 2048
  && value.split('/').every((part) => pathPart(part)
    && !['.', '..', '.git'].includes(part.toLowerCase()));
const absolutePath = (value) => typeof value === 'string'
  && value.startsWith('/') && safePath(value.slice(1));
const repository = matches(
  /^(?:[a-z0-9]+(?:[.-][a-z0-9]+)*)(?:\/[a-z0-9][a-z0-9_.-]*){2,8}(?![\s\S])/,
);
const canonicalRepo = (value) => repository(value) && value.length <= 255
  && !value.endsWith('.git');
const ref = (value) => validRefname(value)
  && /^(?:refs\/heads|refs\/tags)\/[A-Za-z0-9]/.test(value)
  && !/\s/.test(value);

const scope = shape({
  parentThreadId: id, grantId: id, briefDigest: digest, repo: canonicalRepo,
  base: sha, requiredHead: sha, ref,
  dependencies: list(shape({
    id, state: oneOf('verified', 'pending', 'unknown'),
  }), 128),
  paths: list(safePath, 128),
});
const options = (value) => record(value) && Object.keys(value).length <= 16
  && Object.entries(value).every(([key, setting]) => id(key)
    && !['__proto__', 'constructor', 'prototype'].includes(key)
    && (id(setting) || bool(setting)))
  && EFFORT_KEYS.filter((key) => Object.hasOwn(value, key)).length <= 1;
const targetFields = {
  role: oneOf(...ROLES), model: id, options, runtimeMode: oneOf(...RUNTIME_MODES),
};
const work = shape({
  actor: oneOf('driver', 'worker'),
  grantVerified: bool, remoteAllowed: bool, scope, target: shape(targetFields),
  runtime: oneOf('standard', 'browser', 'device', 'video'),
  heavyCpu: bool, unattended: bool, additionalClasses: ids,
  writerLabs: list(oneOf(...LABS), LABS.length),
});
const local = shape({
  host, environmentId: id, projectId: id, checkoutPath: absolutePath,
});
const binding = shape({
  ...targetFields, environmentId: id, projectId: id, providerInstanceId: id,
  lab: oneOf(...LABS), quotaPoolId: id, isolation: oneOf('worktree', 'shared'),
});
const stamp = {
  clock: oneOf('driver', 'peer'), observedAt: time, expiresAt: time,
};
const bracket = shape({ sentAt: time, receivedAt: time, peerAt: time });
const policy = shape({ state: oneOf('unknown', 'observed') }, {
  accepts: ids, denies: ids,
});
const project = shape({ id, repo: nullable(canonicalRepo), checkoutPath: absolutePath });
const page = shape({
  cursor: nullable(id), nextCursor: nullable(id), entries: list(project, 256),
});
const versions = { exporterVersion: id, quarantineVersion: id };
const route = shape({ host, environmentId: id, projectId: id }, {
  binding, clockBrackets: list(bracket, 2),
  fleet: shape(stamp, {
    policy, projects: list(page, 64),
    access: shape({
      parentEnvironmentId: id, tailnet: bool, delegate: bool, parentRead: bool,
    }),
    unattended: shape({ ac: bool, closedLid: bool, ssh: bool, t3: bool }),
    inputs: shape({ scope, checkoutPath: absolutePath }, {
      immutable: bool, clean: bool, basePublished: bool, headPublished: bool,
      stacked: bool, defaultTip: sha,
    }),
  }),
  dispatch: shape({ ...stamp, source: id, binding }),
  installedTransfer: shape(versions),
  transfer: shape({
    ...stamp, ...versions, host, environmentId: id, projectId: id,
    originEnvironmentId: id, originHost: host, originProjectId: id,
    isolatedAccess: bool, commitCount: count,
  }),
});
const slot = shape({
  scope: (value) => shape({ host })(value) || shape({ lab: oneOf(...LABS) })(value),
}, { ...stamp, authority: id, source: id, limit: count, occupied: count,
  reserved: count });
const quota = shape({
  ...stamp, id, lab: oneOf(...LABS), source: id, state: id,
}, { quotaPressure: pressure, remainingPct: pct });
const evidenceShape = shape({
  schemaVersion: oneOf(1), local, work, routes: list(route, 64),
}, { slots: list(slot, 68), quotaPools: list(quota, 64) });
const liveEvidenceShape = shape({
  schemaVersion: oneOf(2), local, work, routes: list(route, 64), live: record,
});

function invalidEvidence(reason) {
  throw new Error(`invalid placement evidence: ${reason}`);
}

function validateEvidence(value) {
  if (!evidenceShape(value) && !liveEvidenceShape(value)) {
    invalidEvidence('expected the version 1 fixture or version 2 live schema');
  }
  if (!unique(value.routes.map((entry) => entry.host))
    || !unique(value.routes.map((entry) => entry.environmentId))
    || !unique(value.work.scope.paths)
    || !unique(value.work.scope.dependencies.map((entry) => entry.id))) {
    invalidEvidence('duplicate route, environment, path or dependency');
  }
  return value;
}

// JSON.parse validates syntax but collapses duplicate names. Decode key tokens
// to detect aliases such as an escaped spelling of the same key.
function rejectDuplicateKeys(text) {
  const scopes = [];
  for (const [token, brace, colon] of text.matchAll(/([{}])|"(?:[^"\\]|\\.)*"(\s*:)?/g)) {
    if (brace === '{') scopes.push(new Set());
    else if (brace === '}') scopes.pop();
    else if (colon) {
      const key = JSON.parse(token.slice(0, -1));
      const keys = scopes.at(-1);
      if (keys.has(key)) invalidEvidence('duplicate JSON key');
      keys.add(key);
    }
  }
}

export function parsePlacementEvidence(bytes) {
  if (!(bytes instanceof Uint8Array)
    || bytes.byteLength > MAX_PLACEMENT_EVIDENCE_BYTES) {
    invalidEvidence('expected at most 1 MiB of UTF-8 bytes');
  }
  let text;
  let value;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    value = JSON.parse(text);
  } catch {
    invalidEvidence('malformed JSON or UTF-8');
  }
  rejectDuplicateKeys(text);
  return validateEvidence(value);
}

const canonical = (value) => JSON.stringify(value, (_, entry) => record(entry)
  ? Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]]))
  : entry);
const equal = (left, right) => canonical(left) === canonical(right);

function checkInputs(reasons, route, work, origin, isLocal, writer, live, clock, now) {
  const { fleet } = route;
  if (!exactProject(route, work, origin, isLocal, live, clock, now)) {
    reasons.push('project or checkout identity is missing or ambiguous');
  }
  if (!equal(fleet?.inputs?.scope, work.scope)) {
    reasons.push('repository or pinned work scope differs');
  }
  if (!fleet?.inputs?.immutable || (isLocal && !fleet.inputs.clean)) {
    reasons.push('exact immutable inputs or clean local checkout unverified');
  }
  if (!isLocal && (!fleet?.inputs?.basePublished || !fleet.inputs.headPublished
    || fleet.inputs.stacked !== false)) {
    reasons.push('published, unstacked revisions required for peers');
  }
  if (!isLocal && writer && (fleet?.inputs?.defaultTip !== work.scope.base
    || work.scope.requiredHead !== work.scope.base)) {
    reasons.push('writer base must be the exact published default tip');
  }
}

function checkTransfer(route, origin, clock, now) {
  const { installedTransfer: installed, transfer } = route;
  return ageOf(transfer, clock, now, TRANSFER_MAX_AGE_MS) !== null
    && transfer.host === route.host
    && transfer.environmentId === route.environmentId
    && transfer.projectId === route.projectId
    && transfer.originHost === origin.host
    && transfer.originEnvironmentId === origin.environmentId
    && transfer.originProjectId === origin.projectId
    && transfer.exporterVersion === installed?.exporterVersion
    && transfer.quarantineVersion === installed?.quarantineVersion
    && transfer.commitCount === 1 && transfer.isolatedAccess;
}

function checkDispatch(reasons, route, work, writer, clock, now) {
  const { binding, dispatch } = route;
  const age = ageOf(dispatch, clock, now);
  const family = modelFamily(binding?.model);
  const lab = family === 'codex' ? 'openai' : family;
  if (!binding || age === null || dispatch.source !== 'axstack-dispatch'
    || !equal(binding, dispatch.binding)
    || !equal(work.target, Object.fromEntries(Object.keys(targetFields)
      .map((key) => [key, binding[key]])))
    || binding.environmentId !== route.environmentId
    || binding.projectId !== route.projectId || binding.lab !== lab
    || binding.isolation !== (writer ? 'worktree' : 'shared')) {
    reasons.push('dispatch binding missing, stale or mismatched');
  }
  const effort = EFFORT_KEYS.map((key) => binding?.options[key]).find(Boolean);
  if (work.target.role === 'axstack-reviewer'
    && (effort !== 'high' || !work.writerLabs.length || work.writerLabs.includes(lab))) {
    reasons.push('review requires high effort outside all writing labs');
  }
  if (work.runtime === 'video') {
    if (binding?.model !== 'gpt-6.3-astra' || binding.options.reasoningEffort !== 'high') {
      reasons.push('video runtime requires Astra high');
    }
  } else if (work.runtime !== 'standard' || work.target.role === 'axstack-verifier') {
    if (binding?.model !== 'claude-opus-5-6' || binding.options.effort !== 'medium') {
      reasons.push('runtime requires Opus 5.6 medium');
    }
  }
  return age;
}

function oneMatching(values, matches) {
  const entries = (values ?? []).filter(matches);
  return entries.length === 1 ? entries[0] : null;
}

// Version 1 accepts only inert fixture capacity.
function readSlots(values, scope, now) {
  const slot = oneMatching(values, (entry) => equal(entry.scope, scope));
  const age = ageOf(slot, null, now);
  if (age === null || slot.authority !== 'fixture'
    || slot.source !== 'placement-fixture' || !count(slot.limit)
    || !count(slot.occupied) || !count(slot.reserved)) return null;
  const free = slot.limit - slot.occupied - slot.reserved;
  return { age, free };
}

function readQuota(evidence, binding, now) {
  if (!binding) return null;
  const pool = oneMatching(evidence.quotaPools, ({ id }) => id === binding.quotaPoolId);
  if (!pool || pool.lab !== binding.lab) return null;
  const agy = pool.lab === 'google' && pool.source === 't3-cache';
  if (!agy && pool.source !== 'axstack-quota') return null;
  const age = ageOf(pool, null, now, agy ? AGY_QUOTA_MAX_AGE_MS + 1 : QUOTA_MAX_AGE_MS);
  if (age === null || !pressure(pool.quotaPressure) || !pct(pool.remainingPct)) return null;
  return {
    age, available: ['ok', 'behind'].includes(pool.state) && pool.remainingPct > 0,
    quotaPressure: { poolId: pool.id, multiplier: pool.quotaPressure,
      remainingPct: pool.remainingPct },
  };
}

function checkHost(reasons, route, evidence, isLocal, placementPolicy) {
  const { fleet } = route;
  const { work, local } = evidence;
  const { policy, access, unattended } = fleet ?? {};
  const classes = requiredClasses(work);
  if (!placementPolicy) {
    reasons.push('fleet placement policy unverified');
  } else {
    if (!placementPolicy.hosts.includes(local.host) || !placementPolicy.hosts.includes(route.host)) {
      reasons.push('host is outside the configured fleet');
    }
    if (!isLocal && placementPolicy.localOnlyOrigins.includes(local.host)) {
      reasons.push('this host may originate work only locally');
    }
    if (classes.has('unattended') && placementPolicy.closedLidHosts.includes(route.host)
      && !(unattended?.ac && unattended.closedLid && unattended.ssh && unattended.t3)) {
      reasons.push(`unattended ${route.host} requires closed lid, AC, SSH and T3`);
    }
  }
  if (work.runtime === 'video' && !work.additionalClasses.includes('browser-test')
    && !work.additionalClasses.includes('android-emulator')) {
    reasons.push('video capture requires an explicit browser-test or android-emulator class');
  }
  if (policy?.state !== 'observed' || !policy.accepts || !policy.denies) {
    reasons.push('observed host policy missing or unknown');
  }
  for (const taskClass of classes) {
    if (!TASK_CLASSES.includes(taskClass) || !policy?.accepts?.includes(taskClass)
      || policy?.denies?.includes(taskClass)) {
      reasons.push(`host class unavailable: ${taskClass}`);
    }
  }
  if (!isLocal) {
    if (!work.remoteAllowed) reasons.push('remote work grant missing');
    if (!access?.tailnet) reasons.push('tailnet access unverified');
    if (access?.parentEnvironmentId !== local.environmentId
      || !access.delegate || !access.parentRead) {
      reasons.push('reciprocal T3 routes unverified');
    }
    if (route.environmentId === local.environmentId) {
      reasons.push('peer claims the local environment');
    }
  }
}

function evaluateRoute(route, evidence, localHost, now, liveCapacity, placementPolicy) {
  const { work, local } = evidence;
  const isLocal = route.host === localHost;
  const writer = work.target.role === 'axstack-author';
  const clock = isLocal ? null : peerClock(route.clockBrackets, now);
  const reasons = [];
  if (work.actor !== 'driver' || local.host !== localHost || !work.grantVerified) {
    reasons.push('origin driver and work grant must be verified');
  }
  if (work.scope.dependencies.some(({ state }) => state !== 'verified')) {
    reasons.push('a work dependency is unresolved');
  }
  if (writer && !work.scope.paths.length) reasons.push('writer paths missing');
  const fleetAge = ageOf(route.fleet, clock, now);
  if (fleetAge === null || route.fleet.clock !== (isLocal ? 'driver' : 'peer')) {
    reasons.push('fleet observation stale, expired, future or missing clock bounds');
  }
  checkHost(reasons, route, evidence, isLocal, placementPolicy);
  if (liveCapacity) {
    const classes = checkLiveTaskClasses(route, work, localHost, evidence.live.classObservations, now, placementPolicy);
    reasons.push(...classes.reasons);
  }
  const live = liveCapacity && !liveCapacity.hold ? evidence.live : null;
  checkInputs(reasons, route, work, local, isLocal, writer, live, clock, now);
  const dispatchAge = checkDispatch(reasons, route, work, writer, clock, now);
  if (!isLocal && writer && !checkTransfer(route, local, clock, now)) {
    reasons.push('exact-route versioned writer transfer proof unavailable');
  }
  if (liveCapacity && writer) reasons.push('live placement is limited to read-only work');

  const capacity = liveCapacity ? liveRouteCapacity(route, liveCapacity, now) : {
    reasons: [],
    hostSlots: readSlots(evidence.slots, { host: route.host }, now),
    labSlots: readSlots(evidence.slots, { lab: route.binding?.lab }, now),
    quota: readQuota(evidence, route.binding, now),
  };
  const { hostSlots, labSlots, quota } = capacity;
  reasons.push(...capacity.reasons);
  if (!(hostSlots?.free > 0)) reasons.push('authorized host slots unavailable');
  if (!(labSlots?.free > 0)) reasons.push('authorized lab slots unavailable');
  if (!quota?.available) reasons.push('quota pool unavailable');
  return {
    reasons, binding: route.binding ?? null,
    evidenceAgesMs: { fleet: fleetAge, dispatch: dispatchAge, quota: quota?.age ?? null,
      hostSlots: hostSlots?.age ?? null, labSlots: labSlots?.age ?? null },
    slots: { hostFree: hostSlots?.free ?? null, labFree: labSlots?.free ?? null },
    quotaPressure: quota?.quotaPressure ?? null,
  };
}

// The caller collects authenticated evidence and supplies the driver clock.
// This function performs no collection and grants no permission to act.
export function evaluatePlacement(input, { localHost, now, placementPolicy }) {
  const evidence = validateEvidence(input);
  if (!host(localHost) || !time(now)) invalidEvidence('invalid local host or time');
  const policy = validPlacementPolicy(placementPolicy) ? placementPolicy : null;
  const live = evidence.schemaVersion === 2 ? accountLiveCapacity(evidence, now, policy) : null;
  const provenance = live ? { evidenceSchemaVersion: 2, evidenceSha256: liveEvidenceDigest(evidence) } : {};
  return new Map(evidence.routes.map((entry) => [
    entry.host, { ...evaluateRoute(entry, evidence, localHost, now, live, policy), ...provenance },
  ]));
}
