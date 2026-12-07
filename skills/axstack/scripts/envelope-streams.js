// Coordinator streams.json schema, its event reducer, the all-writer fence and the stream-health fact.
// Pure: no file, lock or process access. envelope.js owns the RT directory, locks and atomic writes.
import { normRepositoryId, scopeConflict } from './scope-conflict.js';

export class Hold extends Error {
  constructor(term, evidence) { super(evidence); this.term = term; /** @type {object[]} */ this.terms = []; }
}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const dict = (o = {}) => Object.assign(Object.create(null), o);
const own = (o, key) => isObj(o) && Object.hasOwn(o, key);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Identifiers are printable with no whitespace; free text has no control characters. Both are strings first.
const hasControl = (text) => [...text].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);
const isId = (v) => typeof v === 'string' && /^[\x21-\x7e]{1,512}$/.test(v);
const isText = (v) => typeof v === 'string' && v.length > 0 && v.length <= 1000 && !hasControl(v);
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const orNull = (test) => (v) => v === null || test(v);
const isAbs = (p) => typeof p === 'string' && p.startsWith('/') && !hasControl(p)
  && p.slice(1).split('/').every((s) => s && s !== '.' && s !== '..');
// The scope-claim.js repo-relative path rule.
const isRel = (p) => typeof p === 'string' && p.length > 0 && !p.startsWith('/') && !p.endsWith('/') && !p.includes('//')
  && !p.includes('\\') && !hasControl(p) && p.split('/').every((s) => s !== '.' && s !== '..' && s !== '.git');
const listOf = (test) => (v) => Array.isArray(v) && v.every(test) && new Set(v.map((x) => JSON.stringify(x))).size === v.length;
const exact = (o, required, optional = []) => isObj(o) && required.every((k) => Object.hasOwn(o, k))
  && Object.keys(o).every((k) => required.includes(k) || optional.includes(k));
const STREAM = /^[a-z0-9-]{1,22}$/;
const isStreamKey = (v) => typeof v === 'string' && STREAM.test(v);

// ---- POL-1: the stream policy is exactly these keys, in this canonical order --------------------
export const POLICY_KEYS = ['mergeMethod', 'autoMergeOnBaseOnly', 'namedReviewer', 'reviewerApi'];
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
export const validPolicy = (p) => isObj(p) && Object.keys(p).length === POLICY_KEYS.length && POLICY_KEYS.every((k) => Object.hasOwn(p, k))
  && ['merge', 'squash'].includes(p.mergeMethod) && typeof p.autoMergeOnBaseOnly === 'boolean'
  && (p.namedReviewer === null || (typeof p.namedReviewer === 'string' && GITHUB_LOGIN.test(p.namedReviewer)))
  && ['rest', 'graphql'].includes(p.reviewerApi);
export const canonicalPolicy = (p) => Object.fromEntries(POLICY_KEYS.map((k) => [k, p?.[k]]));

// ---- STR-1: schema -----------------------------------------------------------------------------
export const STATUSES = ['launching', 'accepted', 'running', 'watching', 'settled', 'held'];
const TOP_KEYS = ['version', 'owner', 'ownerHistory', 'pendingRotation', 'cancelledOwnerRotations', 'migrationComplete', 'streams',
  'retiredStreams'];
const ENTRY_KEYS = ['specRef', 'grant', 'driverThreadId', 'pendingSuccessor', 'pendingLaunch', 'environmentId', 'projectId', 'host', 'repositoryId',
  'workspaceStrategy', 'checkoutPath', 'authorCheckoutPaths', 'repoWide', 'paths', 'sharedPaths', 'branches', 'prs', 'issues', 'baseRef',
  'stackedOn', 'claim', 'wakeScheduleId', 'intake', 'rotation', 'rotationHistory', 'cancelledRotations', 'policy', 'status'];
// Rotation events own these fields; upsert preserves them and never sets them.
const MANAGED = ['pendingSuccessor', 'pendingLaunch', 'rotationHistory', 'cancelledRotations'];
const PLACEMENT = ['environmentId', 'projectId', 'host', 'checkoutPath'];
const isPair = (a, b) => (v) => exact(v, [a, b]) && isId(v[a]) && isId(v[b]);
const FIELD = {
  specRef: isText,
  grant: (g) => exact(g, ['kind', 'citation'], ['backlog']) && ['explicit', 'standing'].includes(g.kind) && isText(g.citation)
    && (g.backlog === undefined || isText(g.backlog)) && (g.kind !== 'standing' || g.backlog !== undefined),
  driverThreadId: orNull(isId),
  pendingSuccessor: orNull((p) => exact(p, ['threadId', 'rotationKey', 'launchKey']) && isId(p.threadId) && isId(p.rotationKey) && isId(p.launchKey)),
  pendingLaunch: orNull(isPair('rotationKey', 'launchKey')),
  environmentId: orNull(isId), projectId: orNull(isId), host: orNull(isId),
  repositoryId: isId, workspaceStrategy: isId, checkoutPath: orNull(isAbs), authorCheckoutPaths: listOf(isAbs),
  repoWide: (v) => typeof v === 'boolean', paths: listOf(isRel), sharedPaths: listOf(isRel), branches: listOf(isId),
  prs: listOf((p) => exact(p, ['pr', 'headBranch']) && Number.isSafeInteger(p.pr) && p.pr > 0 && isId(p.headBranch)),
  issues: listOf(isId), baseRef: isId, stackedOn: orNull(isId),
  claim: orNull((c) => exact(c, ['claimId', 'generation', 'state']) && isId(c.claimId) && Number.isSafeInteger(c.generation)
    && c.generation > 0 && isId(c.state)),
  wakeScheduleId: orNull(isId), intake: (v) => v === 'open' || v === 'closed', rotation: isCount,
  rotationHistory: listOf((r) => exact(r, ['fromThreadId', 'toThreadId', 'rotationKey']) && isId(r.fromThreadId) && isId(r.toThreadId)
    && isId(r.rotationKey)),
  // A null threadId records a reserved launch that T3 rejected before any successor thread existed.
  cancelledRotations: listOf((c) => exact(c, ['threadId', 'rotationKey']) && orNull(isId)(c.threadId) && isId(c.rotationKey)),
  policy: orNull(validPolicy), status: (v) => STATUSES.includes(v),
};
// Returns the first problem with an entry, or null. Input entries may omit managed fields, rotation and policy.
function entryProblem(e, input) {
  const optional = input ? [...MANAGED, 'rotation', 'policy'] : ['policy'];
  if (!exact(e, ENTRY_KEYS.filter((k) => !optional.includes(k)), optional)) return `keys must be ${ENTRY_KEYS.join(',')}`;
  const badField = ENTRY_KEYS.find((k) => Object.hasOwn(e, k) && !FIELD[k](e[k]));
  if (badField) return `${badField} is invalid`;
  if (e.driverThreadId === null && !['launching', 'held', 'settled'].includes(e.status)) return 'a null driverThreadId needs status launching, held or settled';
  const placed = e.status !== 'launching' && e.driverThreadId !== null;
  if (placed && PLACEMENT.some((k) => e[k] === null)) return `${PLACEMENT.join(', ')} are null only while launching`;
  if (!input) {
    const keys = [...e.rotationHistory, ...e.cancelledRotations].map((r) => r.rotationKey);
    const open = e.pendingSuccessor ?? e.pendingLaunch;
    if (new Set(keys).size !== keys.length || (open && keys.includes(open.rotationKey))) return 'rotation keys repeat';
    if (e.pendingSuccessor && e.pendingLaunch) return 'pendingLaunch and pendingSuccessor are both set';
    if ((e.pendingSuccessor || e.pendingLaunch) && e.claim === null) return 'an open rotation launch needs a claim';
    if (normRepositoryId(e.repositoryId) !== e.repositoryId) return 'repositoryId is not canonical';
  }
  return null;
}
const ordered = (o, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]]));
// policy null is absent on disk, as in msg-state.json.
function canonicalEntry(e) {
  const out = ordered(e, ENTRY_KEYS);
  out.grant = ordered(e.grant, ['kind', 'citation', 'backlog']);
  out.prs = e.prs.map((p) => ordered(p, ['pr', 'headBranch']));
  if (e.claim) out.claim = ordered(e.claim, ['claimId', 'generation', 'state']);
  if (e.pendingSuccessor) out.pendingSuccessor = ordered(e.pendingSuccessor, ['threadId', 'rotationKey', 'launchKey']);
  if (e.pendingLaunch) out.pendingLaunch = ordered(e.pendingLaunch, ['rotationKey', 'launchKey']);
  out.rotationHistory = e.rotationHistory.map((r) => ordered(r, ['fromThreadId', 'toThreadId', 'rotationKey']));
  out.cancelledRotations = e.cancelledRotations.map((r) => ordered(r, ['threadId', 'rotationKey']));
  if (e.policy == null) delete out.policy;
  else out.policy = canonicalPolicy(e.policy);
  return out;
}

export function parseStreams(bytes) {
  let d;
  try { d = JSON.parse(bytes.toString('utf8')); } catch { throw new Hold('streams', 'streams.json is not JSON'); }
  const bad = (why) => { throw new Hold('streams', `streams.json is malformed: ${why}`); };
  if (isObj(d) && d.policy === null) delete d.policy;
  if (!exact(d, TOP_KEYS, ['policy']) || d.version !== 1) bad('top-level keys or version');
  if (!isPair('threadId', 'environmentId')(d.owner)) bad('owner');
  if (!listOf(isPair('threadId', 'rotationKey'))(d.ownerHistory) || new Set(d.ownerHistory.map((h) => h.rotationKey)).size !== d.ownerHistory.length) {
    bad('ownerHistory');
  }
  if (!orNull(isPair('toThreadId', 'rotationKey'))(d.pendingRotation)) bad('pendingRotation');
  if (!listOf(isPair('toThreadId', 'rotationKey'))(d.cancelledOwnerRotations)) bad('cancelledOwnerRotations');
  if (typeof d.migrationComplete !== 'boolean' || (Object.hasOwn(d, 'policy') && !validPolicy(d.policy))) bad('migrationComplete or policy');
  if (!isObj(d.streams)) bad('streams');
  for (const [k, e] of Object.entries(d.streams)) {
    if (isObj(e) && e.policy === null) delete e.policy;
    const why = isStreamKey(k) ? entryProblem(e, false) : 'stream key';
    if (why) bad(`stream ${k}: ${why}`);
  }
  const retired = (r) => exact(r, ['streamKey', 'specRef', 'retiredDriverThreadIds', 'retiredAt']) && isStreamKey(r.streamKey)
    && isText(r.specRef) && listOf(isId)(r.retiredDriverThreadIds) && isText(r.retiredAt) && !Object.hasOwn(d.streams, r.streamKey);
  if (!listOf(retired)(d.retiredStreams) || new Set(d.retiredStreams.map((r) => r.streamKey)).size !== d.retiredStreams.length) bad('retiredStreams');
  const why = lineageProblem(d);
  if (why) bad(why);
  return { ...d, streams: dict(d.streams) };
}

// Ownership the reducer maintains: every Driver thread belongs to one stream lineage (current, pending, rotated or
// cancelled) or one retired stream, and the Coordinator owner chain never revisits a thread or reuses a key.
function lineageProblem(d) {
  const holder = new Map();
  const take = (id, who) => {
    const prior = holder.get(id);
    if (prior !== undefined && prior !== who) return `${id} belongs to ${prior} and ${who}`;
    holder.set(id, who);
    return null;
  };
  for (const [k, e] of Object.entries(d.streams)) {
    const h = e.rotationHistory;
    const chain = h.length ? [h[0].fromThreadId, ...h.map((r) => r.toThreadId)] : [];
    if (h.some((r, i) => i > 0 && h[i - 1].toThreadId !== r.fromThreadId) || new Set(chain).size !== chain.length) {
      return `stream ${k}: rotationHistory is not a chain of distinct threads`;
    }
    if (h.length && e.driverThreadId !== h.at(-1).toThreadId) return `stream ${k}: driverThreadId is not the last rotation target`;
    if (e.rotation < h.length) return `stream ${k}: rotation is below its rotationHistory`;
    const lineage = [...h.flatMap((r) => [r.fromThreadId, r.toThreadId]), e.driverThreadId].filter(Boolean);
    const cancelled = e.cancelledRotations.map((c) => c.threadId).filter(Boolean);
    if (cancelled.some((id) => lineage.includes(id))) return `stream ${k}: a cancelled successor also drove the stream`;
    if (e.pendingSuccessor && [...lineage, ...cancelled].includes(e.pendingSuccessor.threadId)) return `stream ${k}: pendingSuccessor was already used`;
    for (const id of new Set([...lineage, ...cancelled, e.pendingSuccessor?.threadId].filter(Boolean))) {
      const clash = take(id, `stream ${k}`);
      if (clash) return clash;
    }
  }
  for (const r of d.retiredStreams) {
    for (const id of r.retiredDriverThreadIds) {
      const clash = take(id, `retired stream ${r.streamKey}`);
      if (clash) return clash;
    }
  }
  const former = d.ownerHistory.map((o) => o.threadId);
  const acceptedKeys = d.ownerHistory.map((o) => o.rotationKey);
  const cancelledKeys = d.cancelledOwnerRotations.map((c) => c.rotationKey);
  const cancelledTo = d.cancelledOwnerRotations.map((c) => c.toThreadId);
  if (new Set(former).size !== former.length || former.includes(d.owner.threadId)) return 'owner chain revisits a thread';
  if (new Set([...acceptedKeys, ...cancelledKeys]).size !== acceptedKeys.length + cancelledKeys.length) return 'an owner rotation key is reused';
  if (cancelledTo.some((id) => id === d.owner.threadId || former.includes(id))) return 'a cancelled owner successor became an owner';
  // Owner handoff and claim changes are frozen while a launch is open, so its key is exactly the one minted now.
  const drift = Object.entries(d.streams).find(([k, e]) => {
    const open = e.pendingSuccessor ?? e.pendingLaunch;
    return open && open.launchKey !== launchKeyOf(d.owner.threadId, k, e);
  });
  if (drift) return `stream ${drift[0]}: the recorded launchKey is not this owner, claim generation and attempt`;
  const p = d.pendingRotation;
  if (p && ([...acceptedKeys, ...cancelledKeys].includes(p.rotationKey) || [d.owner.threadId, ...former, ...cancelledTo].includes(p.toThreadId))) {
    return 'pendingRotation reuses an owner, a successor or a key';
  }
  return null;
}

export function serializeStreams(doc) {
  const out = ordered(doc, [...TOP_KEYS.slice(0, 6), 'policy', ...TOP_KEYS.slice(6)]);
  out.owner = ordered(doc.owner, ['threadId', 'environmentId']);
  out.ownerHistory = doc.ownerHistory.map((h) => ordered(h, ['threadId', 'rotationKey']));
  out.pendingRotation = doc.pendingRotation && ordered(doc.pendingRotation, ['toThreadId', 'rotationKey']);
  out.cancelledOwnerRotations = doc.cancelledOwnerRotations.map((c) => ordered(c, ['toThreadId', 'rotationKey']));
  out.retiredStreams = doc.retiredStreams.map((r) => ordered(r, ['streamKey', 'specRef', 'retiredDriverThreadIds', 'retiredAt']));
  if (doc.policy == null) delete out.policy;
  else out.policy = canonicalPolicy(doc.policy);
  out.streams = Object.fromEntries(Object.keys(doc.streams).sort().map((k) => [k, canonicalEntry(doc.streams[k])]));
  return `${JSON.stringify(out, null, 2)}\n`;
}

// --init accepts only {type:"init",environmentId,policy?}; legacy facts derive migrationComplete.
export function initStreams(event, actor, legacy) {
  if (!exact(event, ['type', 'environmentId'], ['policy']) || event.type !== 'init' || !isId(event.environmentId)
    || !orNull(validPolicy)(event.policy ?? null)) throw new Hold('event', '--init needs exactly {"type":"init","environmentId",policy?}');
  return { version: 1, owner: { threadId: actor, environmentId: event.environmentId }, ownerHistory: [], pendingRotation: null,
    cancelledOwnerRotations: [], migrationComplete: legacy.unprojected === 0 && legacy.unsettled.length === 0, policy: event.policy ?? null, streams: dict(), retiredStreams: [] };
}

// ---- STR-2: invariants and events -------------------------------------------------------------
// The global 1 Driver = 1 spec set; null Drivers of aborted launches never enter it.
function usedDriverIds(doc) {
  const ids = new Set(doc.retiredStreams.flatMap((r) => r.retiredDriverThreadIds));
  for (const s of Object.values(doc.streams)) {
    for (const id of [s.driverThreadId, s.pendingSuccessor?.threadId, ...s.rotationHistory.flatMap((r) => [r.fromThreadId, r.toThreadId]),
      ...s.cancelledRotations.map((c) => c.threadId)]) if (id) ids.add(id);
  }
  return ids;
}
// Driver threads a Coordinator must never accept inbound messages from again.
export function retiredSenders(doc) {
  const ids = new Set(doc.retiredStreams.flatMap((r) => r.retiredDriverThreadIds));
  for (const s of Object.values(doc.streams)) {
    for (const r of s.rotationHistory) ids.add(r.fromThreadId);
    for (const c of s.cancelledRotations) if (c.threadId) ids.add(c.threadId);
  }
  return ids;
}
const side = (s) => ({ environmentId: s.environmentId ?? undefined, checkouts: [s.checkoutPath, ...s.authorCheckoutPaths].filter(Boolean),
  prs: s.prs, branches: s.branches, issues: s.issues, repoWide: s.repoWide, paths: s.paths, sharedPaths: s.sharedPaths,
  watching: s.status === 'watching' && s.claim?.state === 'watching' });
const need = (cond, term, evidence) => { if (!cond) throw new Hold(term, evidence); };
const shape = (event, required, optional = []) => need(exact(event, ['type', ...required], optional), 'event',
  `${event.type} needs exactly ${['type', ...required].join(',')}${optional.length ? ` [${optional.join(',')}]` : ''}`);
const stream = (doc, key) => {
  need(isStreamKey(key), 'event', 'streamKey must match ^[a-z0-9-]{1,22}$');
  need(own(doc.streams, key), 'stream-missing', `no stream ${key}`);
  return doc.streams[key];
};
const ids = (event, keys) => need(keys.every((k) => isId(event[k])), 'event', `${keys.join(', ')} must be non-empty identifiers`);
const NOOP = { noop: true };
// The one launch key (clientRequestId) of a stream's current rotation attempt r<M>.
const attemptOf = (s) => s.rotationHistory.length + s.cancelledRotations.length + 1;
function launchKeyOf(owner, streamKey, s) {
  return `rotate:${owner}:${streamKey}:g${s.claim?.generation}:r${attemptOf(s)}`;
}
// A reserved (pendingLaunch) or prepared (pendingSuccessor) launch freezes the owner and the claim.
const openLaunch = (s) => s.pendingSuccessor ?? s.pendingLaunch;

function upsert(doc, event, { legacy }) {
  shape(event, ['streamKey', 'entry'], ['importLegacy', 'settlementReceipt']);
  const key = event.streamKey;
  need(isStreamKey(key), 'event', 'streamKey must match ^[a-z0-9-]{1,22}$');
  const why = entryProblem(event.entry, true);
  need(!why, 'event', `entry: ${why}`);
  need(event.importLegacy === undefined || event.importLegacy === true, 'event', 'importLegacy is true or absent');
  const receipt = event.settlementReceipt;
  need(receipt === undefined || (exact(receipt, ['claimReleased', 'openPrCount']) && typeof receipt.claimReleased === 'boolean'
    && isCount(receipt.openPrCount)), 'event', 'settlementReceipt is {claimReleased,openPrCount}');
  need(doc.migrationComplete || event.importLegacy === true, 'migration-incomplete', 'only importLegacy upserts until migration-complete');
  need(!doc.migrationComplete || event.importLegacy === undefined, 'event', 'importLegacy is only for migration');
  // Read under streams.json.lock: only a stream the legacy ledger or state still holds unsettled is imported.
  if (event.importLegacy) need(legacy().unsettled.includes(key), 'migration-incomplete', `${key} is not an unsettled legacy stream`);
  need(!doc.retiredStreams.some((r) => r.streamKey === key), 'stream-retired', `${key} is retired`);
  const prev = own(doc.streams, key) ? doc.streams[key] : null;
  const managed = { pendingSuccessor: prev?.pendingSuccessor ?? null, pendingLaunch: prev?.pendingLaunch ?? null,
    rotationHistory: prev?.rotationHistory ?? [], cancelledRotations: prev?.cancelledRotations ?? [] };
  for (const k of MANAGED) need(!Object.hasOwn(event.entry, k) || same(event.entry[k], managed[k]), 'event', `${k} is set only by rotation events`);
  const next = { ...event.entry, ...managed, repositoryId: normRepositoryId(event.entry.repositoryId),
    rotation: event.entry.rotation ?? prev?.rotation ?? 0, policy: event.entry.policy ?? null };
  if (prev) {
    need(prev.status !== 'settled' || next.status === 'settled', 'stream-settled', `${key} is settled`);
    need(next.repositoryId === prev.repositoryId, 'placement-immutable', `${key} repositoryId is bound to ${prev.repositoryId}`);
    need(next.specRef === prev.specRef, 'spec-immutable', `${key} specRef is immutable`);
    need(prev.driverThreadId === null || next.driverThreadId === prev.driverThreadId, 'driver-immutable', 'change a Driver with rotate-driver');
    need(next.rotation >= prev.rotation, 'rotation-decrease', `rotation ${next.rotation} < ${prev.rotation}`);
    need(prev.intake === 'open' || next.intake === 'closed', 'intake-closed', `${key} intake is closed`);
    // Resolved placement stays, so a status change never frees a bound checkout for another stream.
    const moved = PLACEMENT.find((k) => prev[k] !== null && next[k] !== prev[k]);
    need(!moved, 'placement-immutable', `${key} ${moved} is already resolved to ${prev[moved]}`);
    // A pending Driver rotation's launch key and transfer receipt name this claim and generation; keep them valid.
    need(!openLaunch(prev) || (next.claim?.claimId === prev.claim?.claimId && next.claim?.generation === prev.claim?.generation),
      'rotation-pending', `${key} claim identity and generation are frozen while launch ${openLaunch(prev)?.launchKey} is open`);
  }
  if (next.driverThreadId !== null && next.driverThreadId !== prev?.driverThreadId) {
    need(!usedDriverIds(doc).has(next.driverThreadId), 'driver-reused', `${next.driverThreadId} already drove or was reserved for a stream`);
  }
  if (next.status === 'settled') {
    need(!openLaunch(next), 'rotation-pending', `${key} has a reserved or pending Driver rotation`);
    need(receipt?.claimReleased === true && receipt.openPrCount === 0, 'event', 'settling needs settlementReceipt {claimReleased:true,openPrCount:0}');
  } else {
    need(receipt === undefined, 'event', 'settlementReceipt is only for status settled');
    for (const [k, other] of Object.entries(doc.streams)) {
      if (k === key || other.status === 'settled' || other.repositoryId !== next.repositoryId) continue;
      const [a, b] = [side(next), side(other)];
      // Without both environments the hosts cannot be told apart, so a shared checkout path is an unknown conflict.
      const blind = next.environmentId === null || other.environmentId === null ? a.checkouts.find((c) => b.checkouts.includes(c)) : undefined;
      need(blind === undefined, 'stream-conflict', `unknown: checkout ${blind} is shared with stream ${k} and an environment is unresolved`);
      const hit = scopeConflict(a, b);
      need(!hit, 'stream-conflict', `${hit?.reason} conflict with stream ${k}: ${hit?.evidence}`);
    }
  }
  doc.streams[key] = next;
  return { streamKey: key };
}

function migrationComplete(doc, event, { legacy }) {
  shape(event, []);
  if (doc.migrationComplete) return NOOP;
  const facts = legacy();
  need(facts.unprojected === 0, 'migration-incomplete', `${facts.unprojected} msg-state.json pendingEffects are not projected`);
  const missing = facts.unsettled.filter((k) => !own(doc.streams, k));
  need(!missing.length, 'migration-incomplete', `unsettled legacy streams lack streams.json entries: ${missing.join(', ')}`);
  doc.migrationComplete = true;
  return { migrationComplete: true };
}

// Checks shared by reserve-rotation and prepare-rotation before a launch is recorded.
function rotatable(s, event) {
  need(s.status !== 'settled', 'stream-settled', `${event.streamKey} is settled`);
  need(s.driverThreadId !== null, 'stream-launching', `${event.streamKey} has no Driver yet`);
  need(s.claim !== null, 'claim-missing', `${event.streamKey} has no claim to transfer; upsert its claim first`);
  need(![...s.rotationHistory, ...s.cancelledRotations].some((r) => r.rotationKey === event.rotationKey), 'rotation-conflict',
    `rotationKey ${event.rotationKey} was already used`);
  need(s.pendingSuccessor === null, 'rotation-pending', `${event.streamKey} already prepared ${s.pendingSuccessor?.threadId}`);
}

// Records the one launch key before the successor is launched with it as clientRequestId.
function reserveRotation(doc, event) {
  shape(event, ['streamKey', 'rotationKey']);
  ids(event, ['rotationKey']);
  const s = stream(doc, event.streamKey);
  if (s.pendingLaunch?.rotationKey === event.rotationKey) return NOOP;
  rotatable(s, event);
  need(s.pendingLaunch === null, 'rotation-pending', `${event.streamKey} already reserved ${s.pendingLaunch?.launchKey}`);
  s.pendingLaunch = { rotationKey: event.rotationKey, launchKey: launchKeyOf(doc.owner.threadId, event.streamKey, s) };
  return { pendingLaunch: s.pendingLaunch };
}

function prepareRotation(doc, event) {
  shape(event, ['streamKey', 'successorThreadId', 'rotationKey']);
  ids(event, ['successorThreadId', 'rotationKey']);
  const s = stream(doc, event.streamKey);
  if (s.pendingSuccessor?.threadId === event.successorThreadId && s.pendingSuccessor.rotationKey === event.rotationKey) return NOOP;
  rotatable(s, event);
  need(!usedDriverIds(doc).has(event.successorThreadId), 'driver-reused', `${event.successorThreadId} already drove or was reserved`);
  // Only a launch recorded by reserve-rotation before launching is prepared; prepare never mints its own key.
  need(s.pendingLaunch?.rotationKey === event.rotationKey, 'rotation-conflict',
    s.pendingLaunch ? `${event.streamKey} reserved rotationKey ${s.pendingLaunch.rotationKey}` : `${event.streamKey} has no reserve-rotation`);
  s.pendingSuccessor = { threadId: event.successorThreadId, rotationKey: event.rotationKey, launchKey: s.pendingLaunch.launchKey };
  s.pendingLaunch = null;
  return { pendingSuccessor: s.pendingSuccessor };
}

function cancelDriverRotation(doc, event) {
  shape(event, ['streamKey', 'successorThreadId', 'rotationKey', 'nonAcceptanceEvidence']);
  ids(event, ['rotationKey']);
  need(event.successorThreadId === null || isId(event.successorThreadId), 'event', 'successorThreadId is an identifier or null');
  const s = stream(doc, event.streamKey);
  const { successorThreadId: to, rotationKey: key } = event;
  const open = openLaunch(s);
  if (!open && s.cancelledRotations.some((c) => c.threadId === to && c.rotationKey === key)) return NOOP;
  need(open !== null, 'rotation-conflict', `${event.streamKey} has no reserved or prepared rotation launch`);
  need(key === open.rotationKey, 'rotation-conflict', `the open launch is rotationKey ${open.rotationKey}`);
  const ev = event.nonAcceptanceEvidence;
  const cancelled = (r) => exact(r, ['transferKey', 'toThreadId', 'coordinatorThreadId']) && r.transferKey === key && r.toThreadId === to
    && r.coordinatorThreadId === doc.owner.threadId;
  need(isObj(ev) && ev.launchKey === open.launchKey
    && (exact(ev, ['launchKey', 'transferCancelReceipt']) ? cancelled(ev.transferCancelReceipt) : exact(ev, ['launchKey', 'noLocalOffer']) && ev.noLocalOffer === true),
  'event', `nonAcceptanceEvidence needs the recorded launchKey ${open.launchKey} and a transferCancelReceipt from ${doc.owner.threadId} or noLocalOffer:true`);
  if (s.pendingSuccessor !== null) {
    need(s.pendingSuccessor.threadId === to, 'rotation-conflict', `pending successor is ${s.pendingSuccessor.threadId}`);
  } else if (to === null) {
    // T3 rejected the reserved launch before creating a thread: there is no successor, offer or receipt.
    need(ev.noLocalOffer === true, 'event', 'a null successor cancels only with noLocalOffer:true');
  } else {
    // A reserved launch that failed before prepare-rotation: never fence another stream's live Driver.
    need(!usedDriverIds(doc).has(to), 'rotation-conflict', `${to} is a known Driver`);
  }
  s.cancelledRotations.push({ threadId: to, rotationKey: key });
  s.pendingSuccessor = null;
  s.pendingLaunch = null;
  return { cancelled: { threadId: to, rotationKey: key } };
}

function rotateDriver(doc, event) {
  shape(event, ['streamKey', 'fromThreadId', 'toThreadId', 'rotationKey', 'transferReceipt']);
  ids(event, ['fromThreadId', 'toThreadId', 'rotationKey']);
  const r = event.transferReceipt;
  need(exact(r, ['claimId', 'generation', 'fromThreadId', 'toThreadId', 'transferKey']) && isId(r.claimId) && Number.isSafeInteger(r.generation)
    && isId(r.fromThreadId) && isId(r.toThreadId) && isId(r.transferKey), 'event', 'transferReceipt is {claimId,generation,fromThreadId,toThreadId,transferKey}');
  const s = stream(doc, event.streamKey);
  const { fromThreadId: from, toThreadId: to, rotationKey: key } = event;
  const past = s.rotationHistory.find((h) => h.rotationKey === key);
  if (past) {
    need(past.fromThreadId === from && past.toThreadId === to, 'rotation-conflict', `rotationKey ${key} committed a different rotation`);
    return NOOP;
  }
  need(s.pendingSuccessor?.threadId === to && s.pendingSuccessor.rotationKey === key, 'rotation-conflict', `no pending successor ${to} under ${key}`);
  need(from === s.driverThreadId, 'rotation-conflict', `${from} is not the current Driver`);
  need(r.claimId === s.claim?.claimId && r.generation === s.claim?.generation && r.fromThreadId === from && r.toThreadId === to
    && r.transferKey === key, 'rotation-conflict', 'transferReceipt does not match the claim and rotation');
  s.rotation += 1;
  s.driverThreadId = to;
  s.pendingSuccessor = null;
  s.rotationHistory.push({ fromThreadId: from, toThreadId: to, rotationKey: key });
  return { streamKey: event.streamKey, driverThreadId: to, rotation: s.rotation };
}

function remove(doc, event, { now }) {
  shape(event, ['streamKey']);
  need(isStreamKey(event.streamKey), 'event', 'streamKey must match ^[a-z0-9-]{1,22}$');
  if (!own(doc.streams, event.streamKey) && doc.retiredStreams.some((r) => r.streamKey === event.streamKey)) return NOOP;
  const s = stream(doc, event.streamKey);
  need(s.status === 'settled' && !openLaunch(s), 'stream-not-settled', `${event.streamKey} is not settled`);
  const retiredDriverThreadIds = [...new Set([s.driverThreadId, ...s.rotationHistory.flatMap((r) => [r.fromThreadId, r.toThreadId]),
    ...s.cancelledRotations.map((c) => c.threadId)].filter(Boolean))];
  doc.retiredStreams.push({ streamKey: event.streamKey, specRef: s.specRef, retiredDriverThreadIds, retiredAt: now });
  delete doc.streams[event.streamKey];
  return { retired: event.streamKey };
}

function rotateOffer(doc, event) {
  shape(event, ['toThreadId', 'rotationKey']);
  ids(event, ['toThreadId', 'rotationKey']);
  if (doc.pendingRotation) {
    need(same(doc.pendingRotation, { toThreadId: event.toThreadId, rotationKey: event.rotationKey }), 'rotation-pending', 'a Coordinator rotation is pending');
    return NOOP;
  }
  const busy = Object.entries(doc.streams).find(([, st]) => openLaunch(st));
  need(!busy, 'rotation-pending', `stream ${busy?.[0]} has a pending Driver rotation; finish or cancel it first`);
  const used = [doc.owner.threadId, ...doc.ownerHistory.map((h) => h.threadId), ...doc.cancelledOwnerRotations.map((c) => c.toThreadId)];
  need(!used.includes(event.toThreadId), 'rotation-conflict', `${event.toThreadId} is the owner, a former owner or a cancelled successor`);
  need(![...doc.ownerHistory, ...doc.cancelledOwnerRotations].some((h) => h.rotationKey === event.rotationKey), 'rotation-conflict',
    `rotationKey ${event.rotationKey} was used`);
  doc.pendingRotation = { toThreadId: event.toThreadId, rotationKey: event.rotationKey };
  return { pendingRotation: doc.pendingRotation };
}
function rotateAccept(doc, event, { actor }) {
  shape(event, ['rotationKey']);
  ids(event, ['rotationKey']);
  if (!doc.pendingRotation && doc.owner.threadId === actor && doc.ownerHistory.at(-1)?.rotationKey === event.rotationKey) return NOOP;
  need(doc.pendingRotation !== null, 'rotation-conflict', 'no Coordinator rotation is pending');
  need(actor === doc.pendingRotation.toThreadId, 'actor', `only ${doc.pendingRotation.toThreadId} accepts this rotation`);
  need(event.rotationKey === doc.pendingRotation.rotationKey, 'rotation-conflict', 'rotationKey differs from the pending rotation');
  doc.ownerHistory.push({ threadId: doc.owner.threadId, rotationKey: event.rotationKey });
  doc.owner = { threadId: actor, environmentId: doc.owner.environmentId };
  doc.pendingRotation = null;
  return { owner: actor };
}
function rotateCancel(doc, event) {
  shape(event, ['rotationKey']);
  ids(event, ['rotationKey']);
  if (!doc.pendingRotation) {
    need(doc.cancelledOwnerRotations.some((c) => c.rotationKey === event.rotationKey), 'rotation-conflict', 'no such cancelled rotation');
    return NOOP;
  }
  need(event.rotationKey === doc.pendingRotation.rotationKey, 'rotation-conflict', 'rotationKey differs from the pending rotation');
  doc.cancelledOwnerRotations.push(doc.pendingRotation);
  doc.pendingRotation = null;
  return { cancelled: event.rotationKey };
}

const EVENTS = {
  upsert,
  'migration-complete': migrationComplete,
  'close-intake': (doc, event) => {
    shape(event, ['streamKey']);
    stream(doc, event.streamKey).intake = 'closed';
    return { streamKey: event.streamKey, intake: 'closed' };
  },
  'reserve-rotation': reserveRotation,
  'prepare-rotation': prepareRotation,
  'cancel-driver-rotation': cancelDriverRotation,
  'rotate-driver': rotateDriver,
  remove,
  policy: (doc, event) => {
    shape(event, ['policy']);
    need(orNull(validPolicy)(event.policy), 'event', 'policy must be null or the exact 4-key policy');
    doc.policy = event.policy;
    return { policy: event.policy };
  },
  'rotate-offer': rotateOffer,
  'rotate-accept': rotateAccept,
  'rotate-cancel': rotateCancel,
};
const ROTATION_EVENTS = ['rotate-offer', 'rotate-accept', 'rotate-cancel'];

// The owner fence shared by every writer of a Coordinator RT holding streams.json.
export function streamsFence(doc, actor) {
  need(isId(actor), 'actor', 'streams.json exists; pass --actor-thread-id <owner thread>');
  need(doc.owner.threadId === actor, 'actor', `${actor} is not the streams.json owner`);
  need(doc.pendingRotation === null, 'rotation-pending', `Coordinator rotation to ${doc.pendingRotation?.toThreadId} is pending`);
}

// Applies one event in place. ctx = {actor, now, legacy: () => ({unprojected, unsettled})}.
export function applyStreams(doc, event, ctx) {
  need(isObj(event) && typeof event.type === 'string' && Object.hasOwn(EVENTS, event.type), 'event',
    `event type must be one of ${Object.keys(EVENTS).join(', ')}`);
  if (event.type !== 'rotate-accept') {
    need(doc.owner.threadId === ctx.actor, 'actor', `${ctx.actor} is not the streams.json owner`);
    if (!ROTATION_EVENTS.includes(event.type)) streamsFence(doc, ctx.actor);
  }
  return EVENTS[event.type](doc, event, ctx);
}

// ---- STR-5: stream-health ---------------------------------------------------------------------
// pass = under the ceiling, fail = ceiling reached, unknown = an input is missing; inapplicable terms are n/a.
export function streamHealth({ role, threadRead, prRounds, streamStatus }) {
  const thread = isObj(threadRead.thread) ? threadRead.thread : {};
  const runs = isCount(thread.runCount) ? thread.runCount : null;
  const items = isCount(thread.itemCount) ? thread.itemCount : null;
  const seen = `runCount ${runs ?? 'unknown'}, itemCount ${items ?? `unknown${threadRead.hasMore === true ? ' (hasMore)' : ''}`}`;
  const term = (id, over, missing, why) => ({ id, status: over ? 'fail' : missing ? 'unknown' : 'pass', evidence: `${seen}; ${why}` });
  const na = (id) => ({ id, status: 'n/a', evidence: `not a ${role} term` });
  if (role === 'coordinator') {
    return [na('intake-closed'), na('driver-rotation-due'), term('coordinator-rotation-due', (runs ?? 0) >= 200 || (items ?? 0) >= 2500,
      runs === null || items === null, 'ceiling runCount 200 or itemCount 2500')];
  }
  return [
    term('intake-closed', (runs ?? 0) >= 100 || (items ?? 0) >= 1500 || streamStatus === 'watching',
      runs === null || items === null || streamStatus === undefined, `ceiling runCount 100, itemCount 1500 or status watching; status ${streamStatus ?? 'omitted'}`),
    term('driver-rotation-due', (runs ?? 0) >= 120 || (prRounds ?? 0) >= 2,
      runs === null || prRounds === undefined, `ceiling runCount 120 or 2 PR rounds; prRounds ${prRounds ?? 'omitted'}`),
    na('coordinator-rotation-due'),
  ];
}
