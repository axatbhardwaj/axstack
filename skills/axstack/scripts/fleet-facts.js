import { isArtifact } from './fleet-scope.js';
import { nativeAssignments } from './fleet-inventory.js';
import { canonical, evidence, fail, record, text, time } from './fleet-config.js';

const terminal = new Set(['completed', 'failed', 'cancelled', 'canceled', 'rejected']);
const states = new Set([...terminal, 'pending', 'queued', 'running', 'waiting', 'blocked']);
const qualified = (value) => text(value) && /^.+:.+$/.test(value);

export function assignmentCounts(input, hosts, now) {
  if (input.nativeInventory !== undefined) {
    const normalized = nativeAssignments(input.nativeInventory, hosts, now);
    const counts = assignmentCounts(normalized, hosts);
    return { ...counts, inventoryReasons: normalized.inventoryReasons,
      inventoryEvidence: normalized.inventoryEvidence,
      ...(normalized.inventoryStatus === 'unknown' ? {
        pendingLowerBound: counts.byEnvironment,
        byEnvironment: Object.fromEntries(hosts.map((h) => [h.environmentId, null])),
      } : {}) };
  }
  const byEnvironment = Object.fromEntries(hosts.map((h) => [h.environmentId, 0]));
  const inventory = new Map();
  const clients = new Map();
  const pendingTasks = new Map();
  for (const a of input.assignments) {
    if (!record(a) || !qualified(a.assignmentId) || !text(a.environmentId) || !states.has(a.state)) fail('assignment-schema');
    const previous = inventory.get(a.assignmentId);
    if (previous && (previous.environmentId !== a.environmentId || previous.state !== a.state)) fail('assignment-conflict');
    inventory.set(a.assignmentId, a);
  }
  const count = (environmentId) => {
    if (Object.hasOwn(byEnvironment, environmentId)) byEnvironment[environmentId]++;
  };
  if (input.inventoryStatus === 'known') {
    for (const a of inventory.values()) if (!terminal.has(a.state)) count(a.environmentId);
  }
  for (const p of input.pendingAssignments) {
    if (!record(p) || !text(p.clientRequestId) || !text(p.environmentId)
      || (p.taskId !== undefined && !qualified(p.taskId))) fail('pending-assignment-schema');
    const previous = clients.get(p.clientRequestId);
    if (previous && (previous.environmentId !== p.environmentId || previous.taskId !== p.taskId)) fail('assignment-conflict');
    if (previous) continue;
    clients.set(p.clientRequestId, p);
    if (p.taskId !== undefined) {
      const known = input.inventoryStatus === 'known' ? inventory.get(p.taskId) : null;
      const pendingEnvironment = pendingTasks.get(p.taskId);
      if ((known && known.environmentId !== p.environmentId)
        || (pendingEnvironment && pendingEnvironment !== p.environmentId)) fail('assignment-conflict');
      if (known || pendingEnvironment) continue;
      pendingTasks.set(p.taskId, p.environmentId);
    }
    count(p.environmentId);
  }
  return { byEnvironment, inventoryStatus: input.inventoryStatus,
    inventoryObservedAt: input.inventoryObservedAt ?? null, pendingRecords: clients.size,
    provenance: input.inventoryStatus === 'known' ? 'inventory-plus-pending' : 'pending-only' };
}

// Exact rational [numerator, denominator] of a number's shortest decimal representation.
function decimal(value) {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [whole, decimals = ''] = mantissa.split('.');
  const numerator = BigInt(whole + decimals);
  const scale = decimals.length - Number(exponent);
  return scale >= 0 ? [numerator, 10n ** BigInt(scale)] : [numerator * 10n ** BigInt(-scale), 1n];
}
// Ceiling basis points of a nonnegative rational, clamped to 0..10000, without binary overshoot.
function ratioBp(numerator, denominator) {
  if (numerator <= 0n) return 0;
  const scaled = numerator * 10000n;
  return Math.min(10000, Number((scaled + denominator - 1n) / denominator));
}
const fractionBp = (fraction) => ratioBp(...decimal(fraction));

const SNAPSHOT_SOURCE = 't3_environment_read';
const SNAPSHOT = 't3-machine-snapshot';
export function telemetry(sample, now) {
  const provenance = Object.fromEntries(['source', 'scope', 'durationMs', 'intervalMs', 'windowStartedAt',
    'windowEndedAt', 'windowKind', 'receivedAt', 'timeoutMs'].filter((key) => sample?.[key] !== undefined)
    .map((key) => [key, sample[key]]));
  const ageMs = time(sample?.receivedAt) ? now - sample.receivedAt : null;
  const unknown = (reason) => ({ ...provenance, status: 'unknown', reason, ageMs });
  if (!sample) return unknown('missing');
  if (sample.timedOut === true) return unknown('timeout');
  if (sample.status !== 'ok') return unknown(text(sample.status) ? sample.status : 'failed');
  if (!time(sample.receivedAt)) return unknown('invalid-received-time');
  if (ageMs < 0) return unknown('future');
  if (ageMs > 15000) return unknown('stale');
  // Native T3 machine reads are point-in-time snapshots; only they skip the whole-host window check.
  if (sample.source === SNAPSHOT_SOURCE ? sample.scope !== SNAPSHOT || sample.windowKind !== SNAPSHOT
    || ['durationMs', 'intervalMs', 'windowStartedAt', 'windowEndedAt'].some((key) => sample[key] !== undefined)
    : !Number.isSafeInteger(sample.durationMs) || sample.durationMs < 5000
      || sample.scope !== 'whole-host' || !text(sample.source)) return unknown('unusable-provenance');
  if (sample.windowStartedAt !== undefined && (!time(sample.windowStartedAt)
    || sample.receivedAt - sample.windowStartedAt < sample.durationMs)) return unknown('inconsistent-window');
  if ((sample.intervalMs !== undefined && (!Number.isSafeInteger(sample.intervalMs)
    || sample.intervalMs < 5000 || sample.intervalMs > 60000 || sample.intervalMs > sample.durationMs))
    || (sample.windowEndedAt !== undefined && (!time(sample.windowEndedAt)
      || !time(sample.windowStartedAt) || sample.windowEndedAt > sample.receivedAt
      || sample.windowEndedAt - sample.windowStartedAt < sample.durationMs))) return unknown('inconsistent-window');
  const toBp = (name) => {
    const points = sample[`${name}Bp`];
    const fraction = sample[`${name}Fraction`];
    // Exactly one representation: conflicting fields must not silently win.
    if (points !== undefined && fraction !== undefined) return null;
    if (fraction !== undefined) return typeof fraction === 'number' && Number.isFinite(fraction)
      && fraction >= 0 && fraction <= 1 ? fractionBp(fraction) : null;
    return Number.isInteger(points) && points >= 0 && points <= 10000 ? points : null;
  };
  const cpuBp = toBp('cpu'); const ramBp = toBp('ram');
  if (cpuBp === null || ramBp === null) return unknown('malformed');
  // If the collector supplies latest RAM as well as an average, retain spikes.
  const latest = sample.ramLatestBp;
  if (latest !== undefined && (!Number.isInteger(latest) || latest < 0 || latest > 10000)) return unknown('malformed');
  // Optional pressure floor (native machine reads) raises load and keeps its cause visible.
  const floor = sample.pressureFloorBp;
  if (floor !== undefined && (!Number.isInteger(floor) || floor < 0 || floor > 10000
    || !Array.isArray(sample.pressureCause))) return unknown('malformed');
  return { status: 'measured', ageMs, cpuBp, ramBp, ramLatestBp: latest ?? null,
    loadBp: Math.max(cpuBp, ramBp, latest ?? 0, floor ?? 0), receivedAt: sample.receivedAt,
    ...(floor !== undefined ? { pressureFloorBp: floor, pressureCause: [...sample.pressureCause] } : {}),
    source: sample.source, scope: sample.scope, durationMs: sample.durationMs ?? null,
    windowStartedAt: sample.windowStartedAt ?? null, windowEndedAt: sample.windowEndedAt ?? null,
    intervalMs: sample.intervalMs ?? null, windowKind: sample.windowKind ?? null,
    timeoutMs: sample.timeoutMs ?? null };
}

// T3 0.1.14+ t3_environment_read.machine: ~200 ms CPU, point-in-time RAM and cgroup-aware
// avg60 PSI. It is a snapshot with its own provenance, never a claimed whole-host window.
const PRESSURE_BP = { none: 0, elevated: 8500, severe: 10000 };
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const level = (value) => typeof value === 'string' && Object.hasOwn(PRESSURE_BP, value);
export function machineSample(environmentId, read) {
  const m = read?.value?.machine;
  const sample = { environmentId, source: SNAPSHOT_SOURCE, scope: SNAPSHOT, windowKind: SNAPSHOT,
    receivedAt: read?.observedAt };
  const p = record(m) ? m.pressure : undefined;
  if (!record(p) || !['memory', 'cpu', 'io', 'disk'].every((k) => level(p[k]))
    || !finite(m.cpuCount) || !finite(m.memoryTotalGb) || m.memoryTotalGb <= 0 || !finite(m.memoryAvailableGb)
    || m.memoryAvailableGb < 0 || (m.cpuUsedPercent !== null && (!finite(m.cpuUsedPercent) || m.cpuUsedPercent < 0))
    || (m.diskFreeGb !== null && !finite(m.diskFreeGb))) return { ...sample, status: 'malformed' };
  const [cpuN, cpuD] = m.cpuUsedPercent === null ? [0n, 1n] : decimal(m.cpuUsedPercent);
  const [totalN, totalD] = decimal(m.memoryTotalGb);
  const [availableN, availableD] = decimal(m.memoryAvailableGb);
  // io pressure never gates: upstream io_uring false positive (t3code#44899).
  const gated = ['memory', 'cpu', 'disk'];
  return { ...sample, status: 'ok',
    cpuBp: m.cpuUsedPercent === null ? PRESSURE_BP[p.cpu] : ratioBp(cpuN, cpuD * 100n),
    ramBp: ratioBp(totalN * availableD - availableN * totalD, totalN * availableD),
    pressureFloorBp: Math.max(0, ...gated.map((k) => PRESSURE_BP[p[k]])),
    pressureCause: gated.filter((k) => p[k] !== 'none').map((k) => `${k}:${p[k]}`) };
}

const versionsMatch = (a, b) => record(a) && record(b) && text(a.t3) && text(a.axstack)
  && a.t3 === b.t3 && a.axstack === b.axstack;

export function routeReasons(route, host, destination, facts, input, now) {
  const reasons = [];
  const add = (code) => { if (!reasons.includes(code)) reasons.push(code); };
  const remote = route.environmentId !== input.origin.environmentId;
  const r = input.request;
  const artifact = isArtifact(r);
  if (artifact && (remote || route.kind !== 'local' || r.scope.environmentId !== input.origin.environmentId)) add('artifact-local-only');
  if (Object.hasOwn(input.exclusions.hosts, host.id)) add('excluded-host');
  if (Object.hasOwn(input.exclusions.routes, route.id)) add('excluded-route');
  if (!route.enabled) add('route-disabled');
  if (route.kind === 'remote-author-coordinator' && r.role !== 'author') add('route-role-mismatch');
  if (!evidence(route.evidence, host.environmentId, now)) add('evidence-unproven');
  if (!facts) add('route-unproven');
  else {
    if (facts.reachable !== true) add(facts.reachable === false ? 'offline' : 'route-unproven');
    if (facts.authorized !== true) add(facts.authorized === false ? 'unauthorized' : 'route-unproven');
    if (remote && (!time(facts.expiresAt) || facts.expiresAt <= now)) add('link-expired');
    if (!evidence(facts.evidence, host.environmentId, now)) add('evidence-unproven');
  }
  if (destination?.status !== 'known') add('destination-unproven');
  else {
    if (!time(destination.observedAt) || destination.observedAt > now
      || !evidence(destination.evidence, host.environmentId, now)) add('evidence-unproven');
    if (!text(destination.snapshotId) || facts?.destinationSnapshotId !== destination.snapshotId) add('target-snapshot-mismatch');
    if (!record(destination.project) || !text(destination.project.id)) add('project-missing');
    else if (destination.project.repositoryId !== r.repositoryId
      || (artifact && (destination.project.id !== r.scope.projectId
        || destination.project.workspaceRoot !== r.scope.workspaceRoot))) add('project-mismatch');
    const e = destination.execution;
    if (!record(e) || e.available !== true) add('execution-unproven');
    else if (e.providerInstanceId !== r.providerInstanceId || e.model !== r.model
      || e.runtimeMode !== r.runtimeMode || canonical(e.options) !== canonical(r.options)) add('execution-mismatch');
  }
  const required = [...r.requiredCapabilities, ...(r.role === 'author' ? ['worktree-isolation'] : [])];
  for (const name of required) {
    for (const capabilities of [host.capabilities, destination?.capabilities]) {
      const fact = capabilities?.[name];
      if (fact?.value !== true || !evidence(fact.evidence, host.environmentId, now)) add('capability-unproven');
    }
  }
  if (r.role === 'author' && remote) {
    if (route.kind !== 'remote-author-coordinator') add('remote-author-unsupported');
    else {
      const proof = route.authorProof;
      if (proof?.gatesPassed !== true || proof.originEnvironmentId !== input.origin.environmentId
        || proof.environmentId !== host.environmentId || !evidence(proof.evidence, host.environmentId, now)
        || !versionsMatch(proof.originVersions, input.origin.versions)
        || !versionsMatch(proof.destinationVersions, destination?.versions)) add('remote-author-unproven');
    }
  }
  return reasons;
}
