import { TASK_CLASSES } from '../../src/host-placement.js';
import { validRefname } from '../../skills/axstack/scripts/consent-ref.js';
import { modelFamily } from '../../skills/axstack/scripts/model-binding.js';

export const MAX_PLACEMENT_EVIDENCE_BYTES = 1024 * 1024;
export const FLEET_MAX_AGE_MS = 60_000;
const QUOTA_MAX_AGE_MS = 90_000;
const CLOCK_WIDTH_MS = 1000;
const LOCAL_ONLY_ORIGINS = ['iobox', 'iosatellite'];
const LABS = ['claude', 'openai', 'google', 'grok'];
const ROLES = ['axstack-author', 'axstack-reviewer', 'axstack-scout',
  'axstack-verifier', 'axstack-sweeper', 'axstack-council'];
const RUNTIME_MODES = ['approval-required', 'auto-accept-edits', 'auto',
  'full-access'];
const EFFORT_KEYS = ['effort', 'reasoningEffort', 'thought_level'];

const matches = (pattern) => (value) => typeof value === 'string'
  && pattern.test(value);
const id = matches(/^[A-Za-z0-9][A-Za-z0-9._:%-]{0,191}(?![\s\S])/);
const host = matches(/^[a-z0-9][a-z0-9-]{0,62}(?![\s\S])/);
const sha = matches(/^(?:[0-9a-f]{40}|[0-9a-f]{64})(?![\s\S])/);
const digest = matches(/^[0-9a-f]{64}(?![\s\S])/);
const pathPart = matches(/^[A-Za-z0-9_.-]{1,255}(?![\s\S])/);
const bool = (value) => typeof value === 'boolean';
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const time = (value) => count(value) && value <= 253_402_300_799_999;
const pct = (value) => Number.isFinite(value) && value >= 0 && value <= 100;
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
}, { windowElapsedPct: pct, usedPct: pct });
const evidenceShape = shape({
  schemaVersion: oneOf(1), local, work, routes: list(route, 64),
}, { slots: list(slot, 68), quotaPools: list(quota, 64) });

function invalidEvidence(reason) {
  throw new Error(`invalid placement evidence: ${reason}`);
}

function validateEvidence(value) {
  if (!evidenceShape(value)) invalidEvidence('expected the version 1 schema');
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

function peerClock(brackets, now) {
  if (brackets?.length !== 2) return null;
  const [first, last] = brackets;
  if (first.receivedAt > last.sentAt || first.peerAt > last.peerAt
    || brackets.some(({ sentAt, receivedAt }) => sentAt > receivedAt
      || receivedAt > now)) return null;

  const lower = brackets.map(({ sentAt, peerAt }) => sentAt - peerAt);
  const upper = brackets.map(({ receivedAt, peerAt }) => receivedAt - peerAt);
  const min = Math.min(...lower);
  const max = Math.max(...upper);
  // Require overlapping bounds and keep the oldest plausible offset.
  if (Math.max(...lower) > Math.min(...upper) || max - min > CLOCK_WIDTH_MS) {
    return null;
  }
  return { min, max, from: first.peerAt, through: last.peerAt };
}

function ageOf(fact, clock, now, maxAge = FLEET_MAX_AGE_MS) {
  if (!fact || !time(fact.observedAt) || !time(fact.expiresAt)) return null;
  if (fact.clock === 'peer') {
    if (!clock || fact.observedAt < clock.from
      || fact.observedAt > clock.through) return null;
  } else if (fact.clock !== 'driver') return null;

  const bounds = fact.clock === 'peer' ? clock : { min: 0, max: 0 };
  const oldest = fact.observedAt + bounds.min;
  const expiry = Math.min(oldest + maxAge, fact.expiresAt + bounds.min);
  if (oldest < 0 || fact.observedAt + bounds.max > now || now >= expiry) {
    return null;
  }
  return now - oldest;
}

function requiredClasses(work) {
  const classes = new Set(work.additionalClasses);
  if (work.heavyCpu) classes.add('heavy-cpu');
  if (work.unattended) classes.add('unattended');
  if (work.runtime === 'browser') classes.add('browser-test');
  if (work.runtime === 'device') classes.add('android-emulator');
  return classes;
}

function projectsFrom(pages) {
  if (!pages?.length || pages[0].cursor !== null
    || pages.at(-1).nextCursor !== null) return null;
  const cursors = pages.map(({ cursor }) => cursor);
  if (!unique(cursors) || pages.some((page, index) => index > 0
    && (page.cursor === null || page.cursor !== pages[index - 1].nextCursor))) {
    return null;
  }
  const projects = pages.flatMap(({ entries }) => entries);
  return unique(projects.map(({ id }) => id)) ? projects : null;
}

function exactProject(route, work, origin, isLocal) {
  const projects = projectsFrom(route.fleet?.projects);
  if (!projects || (!isLocal && projects.some(({ repo }) => repo === null))) {
    return false;
  }
  const matches = isLocal
    ? projects.filter(({ id }) => id === origin.projectId)
    : projects.filter(({ repo }) => repo === work.scope.repo);
  return matches.length === 1 && matches[0].id === route.projectId
    && matches[0].repo === work.scope.repo
    && matches[0].checkoutPath === route.fleet?.inputs?.checkoutPath
    && (!isLocal || (route.environmentId === origin.environmentId
      && matches[0].checkoutPath === origin.checkoutPath));
}

function checkInputs(reasons, route, work, origin, isLocal, writer) {
  const { fleet } = route;
  if (!exactProject(route, work, origin, isLocal)) {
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
  return ageOf(transfer, clock, now) !== null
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
  if (work.runtime !== 'standard' || work.target.role === 'axstack-verifier') {
    const requiredEffort = work.runtime === 'video' ? 'high' : 'medium';
    if (binding?.model !== 'gpt-6.3-astra' || effort !== requiredEffort) {
      reasons.push(`runtime requires Astra ${requiredEffort}`);
    }
  }
  return age;
}

function oneMatching(values, matches) {
  const entries = (values ?? []).filter(matches);
  return entries.length === 1 ? entries[0] : null;
}

// Only inert fixture capacity is supported until there is an authorized live source.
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
  const age = ageOf(pool, null, now, QUOTA_MAX_AGE_MS);
  if (age === null || pool.lab !== binding.lab || pool.source !== 'axstack-quota'
    || !pct(pool.windowElapsedPct) || !pct(pool.usedPct)) return null;
  const remainingPct = 100 - pool.usedPct;
  return {
    age, available: ['ok', 'behind'].includes(pool.state) && remainingPct > 0,
    headroom: { poolId: pool.id, points: pool.windowElapsedPct - pool.usedPct,
      remainingPct },
  };
}

function checkHost(reasons, route, evidence, isLocal) {
  const { fleet } = route;
  const { work, local } = evidence;
  const { policy, access, unattended } = fleet ?? {};
  const classes = requiredClasses(work);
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
    if (LOCAL_ONLY_ORIGINS.includes(local.host)) {
      reasons.push('this host may originate work only locally');
    }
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
  if (route.host === 'iosatellite' && classes.has('unattended')
    && !(unattended?.ac && unattended.closedLid && unattended.ssh && unattended.t3)) {
    reasons.push('unattended iosatellite requires closed lid, AC, SSH and T3');
  }
}

function evaluateRoute(route, evidence, localHost, now) {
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
  checkHost(reasons, route, evidence, isLocal);
  checkInputs(reasons, route, work, local, isLocal, writer);
  const dispatchAge = checkDispatch(reasons, route, work, writer, clock, now);
  if (!isLocal && writer && !checkTransfer(route, local, clock, now)) {
    reasons.push('exact-route versioned writer transfer proof unavailable');
  }

  const hostSlots = readSlots(evidence.slots, { host: route.host }, now);
  const labSlots = readSlots(evidence.slots, { lab: route.binding?.lab }, now);
  const quota = readQuota(evidence, route.binding, now);
  if (!(hostSlots?.free > 0)) reasons.push('authorized host slots unavailable');
  if (!(labSlots?.free > 0)) reasons.push('authorized lab slots unavailable');
  if (!quota?.available) reasons.push('quota pool unavailable');
  return {
    reasons, binding: route.binding ?? null,
    evidenceAgesMs: { fleet: fleetAge, dispatch: dispatchAge, quota: quota?.age ?? null,
      hostSlots: hostSlots?.age ?? null, labSlots: labSlots?.age ?? null },
    slots: { hostFree: hostSlots?.free ?? null, labFree: labSlots?.free ?? null },
    quotaHeadroom: quota?.headroom ?? null,
  };
}

// The caller collects authenticated evidence and supplies the driver clock.
// This function performs no collection and grants no permission to act.
export function evaluatePlacement(input, { localHost, now }) {
  const evidence = validateEvidence(input);
  if (!host(localHost) || !time(now)) invalidEvidence('invalid local host or time');
  return new Map(evidence.routes.map((entry) => [
    entry.host, evaluateRoute(entry, evidence, localHost, now),
  ]));
}
