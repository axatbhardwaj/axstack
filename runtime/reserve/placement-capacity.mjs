// Adapted from Axstack 12.0.0, scripts/placement-capacity.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { createHash } from 'node:crypto';
import { modelFamily } from './model-binding.mjs';

// One placement freshness limit for fleet, slot, history and probe facts.
export const FLEET_MAX_AGE_MS = 120_000;
export const TRANSFER_MAX_AGE_MS = 60_000;
export const QUOTA_MAX_AGE_MS = 90_000;
export const AGY_QUOTA_MAX_AGE_MS = 390_000;
export const ACTIVE_PLACEMENT_STATUSES = Object.freeze([
  'preparing', 'queued', 'starting', 'running', 'waiting',
]);
const CLOCK_WIDTH_MS = 1000;
const MAX_PLACEMENT_HOSTS = 64;
const QUOTA_DRIVERS = { openai: 'codex', claude: 'claudeAgent', google: 'antigravity' };
const LABS = [...Object.keys(QUOTA_DRIVERS), 'grok'];
const IDENTITY = ['environmentId', 'threadId', 'runId', 'projectId', 'batch'];
// Keep the installed skill self-contained. The fleet classifier's fact
// requirements are checked against these rules in the placement suite.
const CLASS_FACTS = {
  'browser-test': ['ardia.running', 'ardia.cli', 'display'],
  'teams-read': ['ardia.cli', 'display', 'container-access'],
  'android-emulator': ['kvm'],
  'heavy-cpu': ['cpus', 'mem.available.kib'],
  gpu: ['gpu'],
  unattended: ['ac'],
};

const id = (v) => typeof v === 'string'
  && /^[A-Za-z0-9][A-Za-z0-9._:%-]{0,511}(?![\s\S])/.test(v);
const time = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 253_402_300_799_999;
const timestamp = (v) => typeof v === 'string' && time(Date.parse(v))
  && new Date(v).toISOString() === v ? Date.parse(v) : NaN;
const record = (v) => v != null && typeof v === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const exact = (v, keys) => record(v) && Object.keys(v).length === keys.length
  && keys.every((key) => Object.hasOwn(v, key));
const bounded = (v, max) => Array.isArray(v) && v.length <= max;
export const validPlacementHost = (name) => typeof name === 'string'
  && /^[a-z0-9][a-z0-9-]{0,62}(?![\s\S])/.test(name);

function uniqueHosts(names, test) {
  return bounded(names, MAX_PLACEMENT_HOSTS)
    && Array.from(names).every(test) && new Set(names).size === names.length;
}

// The caller supplies policy independently of the placement evidence.
export function validPlacementPolicy(policy) {
  if (!exact(policy, ['hosts', 'localOnlyOrigins', 'closedLidHosts'])
    || !uniqueHosts(policy.hosts, validPlacementHost) || policy.hosts.length === 0) return false;
  const member = (host) => policy.hosts.includes(host);
  return uniqueHosts(policy.localOnlyOrigins, member) && uniqueHosts(policy.closedLidHosts, member);
}

const pct = (v) => Number.isFinite(v) && v >= 0 && v <= 100;
const pressure = (v) => Number.isFinite(v) && v >= 0 && v <= 10;
const canonical = (value) => JSON.stringify(value, (_, item) => record(item)
  ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]])) : item);
export function liveEvidenceDigest(evidence) {
  if (evidence?.schemaVersion !== 2) return null;
  try { return createHash('sha256').update(canonical(evidence)).digest('hex'); }
  catch { return null; }
}
const labOf = (model) => {
  const family = modelFamily(model);
  return family === 'codex' ? 'openai' : family;
};

export function peerClock(brackets, now) {
  if (!bounded(brackets, 2) || brackets.length !== 2
    || !brackets.every((row) => [row?.sentAt, row?.receivedAt, row?.peerAt].every(time))) return null;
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

function factWindow(fact, clock, now, maxAge = FLEET_MAX_AGE_MS) {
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
  return { oldest, expiry };
}

export function ageOf(fact, clock, now, maxAge = FLEET_MAX_AGE_MS) {
  const window = factWindow(fact, clock, now, maxAge);
  return window ? now - window.oldest : null;
}

export function requiredClasses(work) {
  const classes = new Set(work.additionalClasses);
  if (work.heavyCpu) classes.add('heavy-cpu');
  if (work.unattended) classes.add('unattended');
  if (work.runtime === 'browser') classes.add('browser-test');
  if (work.runtime === 'device') classes.add('android-emulator');
  return classes;
}

function observedValue(observation, key) {
  const fact = observation.facts[key];
  return record(fact) && fact.state === 'observed' && fact.observedAt === observation.observedAt
    ? fact.value : undefined;
}

function eligibleFact(observation, key) {
  const value = observedValue(observation, key);
  if (key === 'cpus') return Number.isSafeInteger(value) && value > 0;
  if (key === 'mem.available.kib') return Number.isSafeInteger(value) && value >= 0;
  return value === true;
}

// The driver authenticates the host probe and preserves its original timestamps.
// Declarative policy and verdict labels cannot serve as observed facts.
export function checkLiveTaskClasses(route, work, localHost, observations, now, placementPolicy) {
  const required = requiredClasses(work);
  if (work.runtime === 'video' && !required.has('browser-test') && !required.has('android-emulator')) {
    return { reasons: ['video capture requires an explicit browser-test or android-emulator class'], expiresAt: now };
  }
  if (!required.size) return { reasons: [], expiresAt: Number.MAX_SAFE_INTEGER };

  const hasPolicy = validPlacementPolicy(placementPolicy);
  if (required.has('unattended') && (!hasPolicy || !placementPolicy.hosts.includes(route.host))) {
    return { reasons: ['unattended placement requires configured fleet policy'], expiresAt: now };
  }
  const hostLimit = hasPolicy ? placementPolicy.hosts.length : MAX_PLACEMENT_HOSTS;
  const matches = bounded(observations, hostLimit)
    ? observations.filter((entry) => entry?.host === route.host) : [];
  const [capture] = matches;
  const observation = capture?.observation;
  const isLocal = route.host === localHost;
  const clock = isLocal ? null : peerClock(route.clockBrackets, now);
  const observedAt = observation?.observedAt;
  const window = factWindow({ clock: capture?.clock, observedAt,
    expiresAt: observedAt + FLEET_MAX_AGE_MS }, clock, now);
  const policyWindow = factWindow(route.fleet, clock, now);
  if (matches.length !== 1 || capture.environmentId !== route.environmentId
    || capture.clock !== (isLocal ? 'driver' : 'peer')
    || route.fleet?.clock !== capture.clock
    || observation?.host !== route.host || !record(observation.facts) || !window || !policyWindow) {
    return { reasons: ['fresh host class observations unverified'], expiresAt: now };
  }
  const { policy, unattended } = route.fleet ?? {};
  const taskNames = (value) => bounded(value, 128)
    && value.every((name) => typeof name === 'string' && name !== '');
  const policyKnown = policy?.state === 'observed' && taskNames(policy.accepts) && taskNames(policy.denies);
  const reasons = [];
  for (const task of required) {
    if (!Object.hasOwn(CLASS_FACTS, task) || !policyKnown
      || !policy.accepts.includes(task) || policy.denies.includes(task)
      || !CLASS_FACTS[task].every((key) => eligibleFact(observation, key))) {
      reasons.push(`host class eligibility unverified: ${task}`);
    }
  }
  if (required.has('unattended') && placementPolicy.closedLidHosts.includes(route.host)
    && (observedValue(observation, 'lid') !== 'closed' || unattended?.ac !== true
      || unattended.closedLid !== true || unattended.ssh !== true || unattended.t3 !== true)) {
    reasons.push(`unattended ${route.host} requires observed closed lid, AC, SSH and T3`);
  }
  return { reasons, expiresAt: Math.min(window.expiry, policyWindow.expiry) };
}

function captured(read, now, maxAge = FLEET_MAX_AGE_MS) {
  return time(read?.sentAt) && time(read?.receivedAt)
    && read.sentAt <= read.receivedAt && read.receivedAt <= now
    && now - read.sentAt < maxAge;
}

function boundedLimit(value, max) {
  return Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function tighterLimits(values, keys, max) {
  return values === undefined || (record(values) && Object.entries(values)
    .every(([key, value]) => keys.includes(key) && boundedLimit(value, max)));
}

function originParentMatches(thread, owner) {
  if (!record(thread) || thread.createdBy !== 'agent' || thread.creationSource !== 'mcp') return false;
  if (owner.parentEnvironmentId === owner.environmentId) {
    return !Object.hasOwn(thread, 'delegatedFrom') && thread.parentThreadId === owner.parentThreadId
      && thread.parentThreadId !== thread.threadId && thread.relationshipToParent === 'subagent';
  }
  const parent = thread.delegatedFrom;
  return Object.hasOwn(thread, 'delegatedFrom') && record(parent)
    && thread.parentThreadId == null && thread.relationshipToParent == null
    && parent.environmentId === owner.parentEnvironmentId && parent.threadId === owner.parentThreadId;
}

function trustedGrant(evidence, now, fleetHosts) {
  const { owner, driver, origin } = evidence.live;
  const { local, work } = evidence;
  const thread = origin?.thread;
  const run = origin?.run;
  const grant = origin?.grant;
  const project = origin?.project;
  const grantAt = timestamp(grant?.updatedAt);
  return IDENTITY.every((key) => id(owner?.[key]) && owner[key] === driver?.[key])
    && owner.originHost === local.host && owner.environmentId === local.environmentId
    && owner.projectId === local.projectId && owner.threadId === work.scope.parentThreadId
    && id(owner.approvalMessageId) && id(owner.parentThreadId)
    && id(owner.parentEnvironmentId) && id(owner.grantId)
    && owner.base === work.scope.base && owner.grantId === work.scope.grantId
    && owner.remoteWriters === false
    && boundedLimit(owner.maxPlacementWorkersPerHost, 1)
    && boundedLimit(owner.maxPlacementWorkersFleet, 2)
    && boundedLimit(owner.maxTotalActiveRunsPerLab, 4)
    && boundedLimit(owner.maxTotalActiveRunsPerSharedPool, 4)
    && tighterLimits(owner.totalByHost, fleetHosts, Number.MAX_SAFE_INTEGER)
    && tighterLimits(owner.totalByLab, LABS, owner.maxTotalActiveRunsPerLab)
    && tighterLimits(owner.totalBySharedPool, LABS, owner.maxTotalActiveRunsPerSharedPool)
    && captured(origin, now) && origin.environmentId === owner.environmentId
    && project?.id === owner.projectId && project.repo === work.scope.repo
    && project.checkoutPath === local.checkoutPath
    && thread?.threadId === owner.threadId && thread.projectId === owner.projectId
    && thread.activeRunId === owner.runId && thread.latestRunId === owner.runId
    && thread.archived === false && thread.status === 'running'
    && originParentMatches(thread, owner)
    && run?.runId === owner.runId && run.status === 'running' && run.completedAt === null
    && run.providerInstanceId === thread.providerInstanceId && run.model === thread.model
    && timestamp(run.requestedAt) <= timestamp(run.startedAt)
    && timestamp(run.startedAt) <= grantAt
    && grant?.itemId === owner.grantId && grant.runId === owner.runId
    && grant.sourceThreadId === owner.threadId && grant.senderThreadId === owner.parentThreadId
    && grant.createdBy === 'agent' && grant.creationSource === 'mcp'
    && grant.visibility === 'local' && grant.type === 'user_message'
    && grant.status === 'completed' && grant.textTruncated === false
    && grantAt <= origin.sentAt;
}

function providerMap(providers) {
  if (!bounded(providers, 256)) return null;
  const byId = new Map();
  for (const provider of providers) {
    const { providerInstanceId, lab, quotaPoolId } = provider ?? {};
    if (!record(provider) || !id(providerInstanceId) || !LABS.includes(lab)
      || quotaPoolId !== lab || byId.has(providerInstanceId)) return null;
    byId.set(providerInstanceId, lab);
  }
  return byId;
}

function demandRow(thread, providers) {
  if (!record(thread)) return null;
  const { threadId, latestRunId: runId, status, projectId, providerInstanceId, model } = thread;
  const lab = providers.get(providerInstanceId);
  const parent = thread.delegatedFrom;
  if (!id(threadId) || !id(projectId) || !id(model) || !lab || lab !== labOf(model)
    || !ACTIVE_PLACEMENT_STATUSES.includes(status)
    || (!id(runId) && !(runId === null && ['preparing', 'queued', 'starting'].includes(status)))
    || (parent != null && (!id(parent.environmentId) || !id(parent.threadId)))) return null;
  return { threadId, runId, status, projectId, providerInstanceId, model, lab,
    parentEnvironmentId: parent?.environmentId ?? null, parentThreadId: parent?.threadId ?? null };
}

// Verify offsets and totals inside each pass, then compare demand across two complete passes.
// Display data such as titles, ordering and updatedAt may move without changing demand.
function inventoryScan(pages, environmentId, providers, now, after) {
  if (!bounded(pages, 64) || pages.length === 0) return null;
  const rows = new Map();
  let end = after;
  const total = pages[0]?.result?.total;
  if (!boundedLimit(total, 6400)) return null;
  for (const [index, page] of pages.entries()) {
    const { request, result } = page ?? {};
    if (!exact(request, ['allProjects', 'includeSubagents', 'statuses', 'limit', 'cursor', 'environmentId'])
      || request.allProjects !== true || request.includeSubagents !== true
      || request.environmentId !== environmentId || request.cursor !== rows.size
      || !boundedLimit(request.limit, 100) || request.limit === 0
      || !bounded(request.statuses, ACTIVE_PLACEMENT_STATUSES.length)
      || !ACTIVE_PLACEMENT_STATUSES.every((status) => request.statuses.includes(status))
      || !captured(page, now) || page.sentAt < end
      || result?.projectId !== null || result.total !== total
      || !bounded(result.threads, request.limit)) return null;
    for (const thread of result.threads) {
      const row = demandRow(thread, providers);
      if (!row || rows.has(row.threadId)) return null;
      rows.set(row.threadId, row);
    }
    const last = index === pages.length - 1;
    if (last ? result.nextCursor !== null || rows.size !== total
      : result.threads.length === 0 || result.nextCursor !== rows.size || rows.size >= total) return null;
    end = page.receivedAt;
  }
  return { rows, start: pages[0].sentAt, end };
}

function fleetInventory(hosts, now, fleetHosts) {
  if (!bounded(hosts, fleetHosts.length) || hosts.length !== fleetHosts.length) return null;
  const byHost = new Map();
  const environments = new Set();
  for (const entry of hosts) {
    const { host, environmentId, providers, scans } = entry ?? {};
    const mapping = providerMap(providers);
    if (!fleetHosts.includes(host) || !id(environmentId) || byHost.has(host)
      || environments.has(environmentId) || !mapping
      || !bounded(scans, 2) || scans.length !== 2) return null;
    const first = inventoryScan(scans[0], environmentId, mapping, now, 0);
    if (!first) return null;
    const second = inventoryScan(scans[1], environmentId, mapping, now, first.end);
    if (!second || first.rows.size !== second.rows.size
      || [...first.rows].some(([key, row]) =>
        JSON.stringify(row) !== JSON.stringify(second.rows.get(key)))) return null;
    environments.add(environmentId);
    byHost.set(host, { environmentId, mapping, rows: second.rows, start: first.start });
  }
  return byHost;
}

function googleReading(checkedAt, observedAt, bounds, now) {
  if (!time(checkedAt) || checkedAt > observedAt
    || observedAt - checkedAt > AGY_QUOTA_MAX_AGE_MS) return null;
  const oldest = checkedAt + bounds.min;
  const expiry = oldest + AGY_QUOTA_MAX_AGE_MS + 1;
  if (oldest < 0 || checkedAt + bounds.max > now || now >= expiry) return null;
  return { oldest, expiry };
}

export function quotaCapture(quota, evidence, inventory, now) {
  const status = quota?.status;
  if (!inventory.has(quota?.host) || !captured(quota, now, QUOTA_MAX_AGE_MS)
    || status?.action !== 'status' || !record(status.pools) || !record(status.holds)) return null;
  const observedAt = timestamp(status.now);
  const peer = quota.host !== evidence.local.host;
  const clock = peer ? peerClock(quota.clockBrackets, now) : null;
  const window = factWindow({ clock: peer ? 'peer' : 'driver', observedAt,
    expiresAt: observedAt + QUOTA_MAX_AGE_MS }, clock, now, QUOTA_MAX_AGE_MS);
  if (!window || window.oldest < quota.sentAt || observedAt + (clock?.max ?? 0) > quota.receivedAt) return null;

  // The capture time stays the status clock. Only route labs clamp expiry, so that another lab never vetoes it.
  const routeLabs = new Set((Array.isArray(evidence.routes) ? evidence.routes : []).map((r) => r?.binding?.lab));
  const eligible = new Map();
  const bounds = peer ? clock : { min: 0, max: 0 };
  let { expiry } = window;
  for (const [lab, driver] of Object.entries(QUOTA_DRIVERS)) {
    const pool = status.pools[lab];
    const isGoogle = lab === 'google';
    const source = isGoogle ? 'agy' : 'hub';
    // Expire at the oldest constituent reading, so that a filled reading never inherits the status clock.
    // Older installations omit the reading clock and stay excluded.
    const checkedAt = timestamp(pool?.oldestCheckedAt);
    const reading = isGoogle
      ? googleReading(checkedAt, observedAt, bounds, now)
      : checkedAt <= observedAt ? factWindow({ clock: peer ? 'peer' : 'driver', observedAt: checkedAt,
        expiresAt: checkedAt + QUOTA_MAX_AGE_MS }, clock, now, QUOTA_MAX_AGE_MS) : null;
    const expectedSource = isGoogle ? 't3-cache' : 'live';
    const allowedSummary = isGoogle ? ['agy', 't3-cache', 'hub', 'mixed'] : ['hub', 'mixed'];
    if (!reading || status.sources?.[source] !== expectedSource
      || !allowedSummary.includes(status.source)
      || status[source === 'hub' ? 'hubError' : 'agyError'] != null
      || pool?.lab !== lab || pool.driver !== driver
      || pool.stale !== false || pool.partial !== false || pool.degraded === true
      || pool.degradedAccounts !== 0 || pool.historicalBlock === true
      || Object.hasOwn(pool, 'headroom')
      || pool.hold !== null || Object.hasOwn(status.holds, lab)
      || !Number.isSafeInteger(pool.viableAccounts) || pool.viableAccounts < 1
      || !Number.isSafeInteger(pool.knownAccounts) || pool.knownAccounts < pool.viableAccounts
      || !pressure(pool.quotaPressure) || !pct(pool.remaining) || pool.remaining === 0
      || !['ok', 'behind'].includes(pool.state)) continue;
    eligible.set(lab, { age: now - reading.oldest, quotaPressure: { poolId: lab,
      multiplier: pool.quotaPressure, remainingPct: pool.remaining } });
    if (routeLabs.has(lab)) expiry = Math.min(expiry, reading.expiry);
  }
  return { eligible, oldest: window.oldest, expiry };
}

function nonRepositoryProof(project, route, proofs) {
  const matches = proofs.filter((p) => p?.host === route.host
    && p.environmentId === route.environmentId && p.projectId === project.id);
  return matches.length === 1 ? matches[0] : null;
}

function provenNonRepository(project, route, proofs, clock, now) {
  const proof = nonRepositoryProof(project, route, proofs);
  if (!proof || proof.checkoutPath !== project.checkoutPath || proof.clock !== 'peer'
    || ageOf(proof, clock, now) === null || !bounded(proof.directories, 128)) return false;
  const dirs = project.checkoutPath.slice(1).split('/');
  const ancestors = [...dirs.map((_, i) => `/${dirs.slice(0, i + 1).join('/')}`).reverse(), '/'];
  return proof.directories.length === ancestors.length
    && ancestors.every((path, i) => {
      const row = proof.directories[i];
      return exact(row, ['path', 'direct', 'gitMarkers']) && row.path === path
        && row.direct === true && Array.isArray(row.gitMarkers) && row.gitMarkers.length === 0;
    });
}

function collectDemand(inventory, live) {
  if (!bounded(live.charges, 6400)) return null;
  const demand = [...inventory].flatMap(([host, { rows, environmentId }]) =>
    [...rows.values()].map((row) => Object.assign(row, {
      host, placement: row.parentEnvironmentId !== null && row.parentEnvironmentId !== environmentId,
    })));
  const own = new Map();
  const identities = new Set();
  for (const charge of live.charges) {
    if (!exact(charge, ['id', 'host', 'binding', 'original']) || !id(charge.id)
      || own.has(charge.id)) return null;
    const { host, binding, original } = charge;
    const member = inventory.get(host);
    if (!member || member.environmentId !== binding?.environmentId
      || !id(binding.projectId) || !id(binding.model) || binding.lab !== labOf(binding.model)
      || binding.quotaPoolId !== binding.lab
      || member.mapping.get(binding.providerInstanceId) !== binding.lab) return null;
    const observed = member.rows.get(original?.threadId);
    const active = original && observed?.runId === original.runId ? observed : null;
    if (original !== null) {
      if (!exact(original, ['environmentId', 'threadId', 'runId'])
        || original.environmentId !== binding.environmentId
        || !id(original.threadId) || !id(original.runId)) return null;
      const key = `${host}/${original.threadId}/${original.runId}`;
      if (identities.has(key)) return null;
      identities.add(key);
    }
    if (active && (active.projectId !== binding.projectId || active.model !== binding.model
      || active.providerInstanceId !== binding.providerInstanceId
      || active.parentEnvironmentId !== live.driver.environmentId
      || active.parentThreadId !== live.driver.threadId)) return null;
    own.set(charge.id, { host, lab: binding.lab, binding, active });
    if (!active) demand.push({ host, lab: binding.lab, placement: true });
    // Same-environment placement also consumes a placement slot.
    else active.placement = true;
  }
  const credit = live.credit === null ? null : own.get(live.credit);
  if (live.credit !== null && (!credit || credit.active)) return null;
  return { demand, credit };
}

function capacityCounts(demand, credit, owner, inventory, quota) {
  const counts = (occupied, limit, credited) =>
    ({ occupied, limit, free: limit - occupied, rankFree: limit - occupied + Number(credited) });
  const slots = [...inventory].map(([host]) => ({
    host,
    ...counts(demand.filter((row) => row.host === host && row.placement).length,
      owner.maxPlacementWorkersPerHost, credit?.host === host),
    total: counts(demand.filter((row) => row.host === host).length,
      owner.totalByHost?.[host] ?? Number.MAX_SAFE_INTEGER, credit?.host === host),
  }));
  const pools = LABS.map((lab) => {
    const occupied = demand.filter((row) => row.lab === lab).length;
    return { lab, quotaPoolId: lab, quota: quota.eligible.get(lab),
      ...counts(occupied, owner.totalBySharedPool?.[lab] ?? owner.maxTotalActiveRunsPerSharedPool,
        credit?.lab === lab),
      labSlots: counts(occupied, owner.totalByLab?.[lab] ?? owner.maxTotalActiveRunsPerLab,
        credit?.lab === lab),
    };
  });
  const fleet = counts(demand.filter((row) => row.placement).length,
    owner.maxPlacementWorkersFleet, credit !== null);
  return { slots, pools, fleet };
}

/**
 * Account from bounded, driver-authenticated observations. CLI files are advisory.
 * This module performs no collection and does not authenticate their provenance.
 */
export function accountLiveCapacity(evidence, now, placementPolicy) {
  const live = evidence?.live;
  const keys = ['owner', 'driver', 'origin', 'hosts', 'quota', 'nonRepositories', 'charges', 'credit'];
  if (live && Object.hasOwn(live, 'classObservations')) keys.push('classObservations');
  const hold = (reason) => ({ hold: reason, slots: [], pools: [], fleet: null });
  if (!validPlacementPolicy(placementPolicy)) return hold('fleet placement policy unverified');
  const fleetHosts = placementPolicy.hosts;
  if (!time(now) || !exact(live, keys)
    || (keys.includes('classObservations') && !bounded(live.classObservations, fleetHosts.length))
    || !bounded(live.nonRepositories, 256) || !trustedGrant(evidence, now, fleetHosts)) {
    return hold('sole authorized placement origin or grant unverified');
  }

  const inventory = fleetInventory(live.hosts, now, fleetHosts);
  const origin = inventory?.get(evidence.local.host);
  const driver = origin?.rows.get(live.driver.threadId);
  const parent = live.origin.thread.delegatedFrom;
  if (origin?.environmentId !== live.driver.environmentId
    || driver?.runId !== live.driver.runId || driver.projectId !== live.driver.projectId
    || driver.status !== 'running' || driver.model !== live.origin.thread.model
    || driver.parentThreadId !== (parent?.threadId ?? null)
    || driver.parentEnvironmentId !== (parent?.environmentId ?? null)
    || driver.providerInstanceId !== live.origin.thread.providerInstanceId) {
    return hold('complete, stable configured fleet T3 demand unverified');
  }
  const quota = quotaCapture(live.quota, evidence, inventory, now);
  if (!quota) return hold('fresh uncached quota capture unverified');
  const occupancy = collectDemand(inventory, live);
  if (!occupancy) return hold('charged demand or reservation identity unverified');
  if (occupancy.credit) {
    const [route] = evidence.routes;
    const { host, binding } = occupancy.credit;
    if (evidence.routes.length !== 1 || route.host !== host
      || canonical(route.binding) !== canonical(binding)) {
      return hold('reservation credit is outside its original route');
    }
  }

  const occupancyObservedAt = Math.min(live.origin.sentAt,
    ...[...inventory.values()].map(({ start }) => start));
  return { ...capacityCounts(occupancy.demand, occupancy.credit, live.owner, inventory, quota),
    hold: null, routeBindings: new Map(evidence.routes.map((route) => {
    const member = inventory.get(route.host);
    return [route.host, route.binding != null && member?.environmentId === route.environmentId
      && member.mapping.get(route.binding?.providerInstanceId) === route.binding?.lab
      && route.binding?.quotaPoolId === route.binding?.lab];
  })),
  occupancyObservedAt, observedAt: Math.min(occupancyObservedAt, quota.oldest),
  expiresAt: Math.min(occupancyObservedAt + FLEET_MAX_AGE_MS, quota.expiry),
  };
}

function projectsFrom(pages) {
  if (!bounded(pages, 64) || pages.length === 0 || pages[0]?.cursor !== null
    || pages.at(-1)?.nextCursor !== null
    || !pages.every((page) => page && bounded(page.entries, 256)
      && page.entries.every((entry) => id(entry?.id)))) return null;
  const cursors = pages.map(({ cursor }) => cursor);
  if (new Set(cursors).size !== cursors.length || pages.some((page, index) => index > 0
    && (page.cursor === null || page.cursor !== pages[index - 1].nextCursor))) {
    return null;
  }
  const projects = pages.flatMap(({ entries }) => entries);
  return new Set(projects.map(({ id }) => id)).size === projects.length ? projects : null;
}

export function exactProject(route, work, origin, isLocal, live, clock, now) {
  const projects = projectsFrom(route.fleet?.projects);
  if (!projects
    || (live && !isLocal && new Set(projects.map(({ checkoutPath }) => checkoutPath)).size !== projects.length)
    || (!isLocal && projects.some((project) => project.repo === null
    && (!live || project.checkoutPath === route.fleet?.inputs?.checkoutPath
      || !provenNonRepository(project, route, live.nonRepositories, clock, now))))) {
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

export function routeEvidenceExpiry(evidence, now, placementPolicy) {
  const route = evidence?.routes?.[0];
  if (!route || !validPlacementPolicy(placementPolicy)
    || !placementPolicy.hosts.includes(evidence.local?.host)
    || !placementPolicy.hosts.includes(route.host)) return now;
  const isLocal = route.host === evidence.local.host;
  if (!isLocal && placementPolicy.localOnlyOrigins.includes(evidence.local.host)) return now;
  const clock = isLocal ? null : peerClock(route.clockBrackets, now);
  const projects = isLocal ? [] : projectsFrom(route.fleet?.projects);
  if (!projects) return now;
  const proofs = projects.filter(({ repo }) => repo === null)
    .map((project) => nonRepositoryProof(project, route, evidence.live.nonRepositories));
  const facts = [route.fleet, route.dispatch, ...proofs];
  const classes = checkLiveTaskClasses(route, evidence.work, evidence.local.host,
    evidence.live.classObservations, now, placementPolicy);
  return classes.reasons.length ? now : Math.min(classes.expiresAt,
    ...facts.map((fact) => factWindow(fact, clock, now)?.expiry ?? now));
}

export function liveRouteCapacity(route, capacity, now) {
  if (capacity.hold) return { reasons: [capacity.hold], hostSlots: null, labSlots: null, quota: null };
  const { host, binding } = route;
  const hostCount = capacity.slots.find((slot) => slot.host === host);
  const pool = capacity.pools.find(({ lab }) => lab === binding?.lab);
  const age = capacity.occupancyObservedAt === undefined ? null : now - capacity.occupancyObservedAt;
  const reasons = [];
  if (!capacity.routeBindings.get(host)) reasons.push('live provider or shared pool binding unverified');
  if (!(capacity.fleet.rankFree > 0)) reasons.push('fleet placement slots unavailable');
  if (!(hostCount?.total.rankFree > 0)) reasons.push('host total run limit reached');
  if (!(pool?.rankFree > 0)) reasons.push('shared quota pool run slots unavailable');
  return {
    reasons, hostSlots: hostCount && { age, free: hostCount.rankFree },
    labSlots: pool && { age, free: pool.labSlots.rankFree },
    quota: pool?.quota && { ...pool.quota, available: true },
  };
}
