// Coordinator streams.json schema, its event reducer, the all-writer fence and the stream-health fact.
// Pure: no file, lock or process access. envelope.js owns the RT directory, locks and atomic writes.
import { normRepositoryId } from './scope-conflict.js';

export class Hold extends Error {
  constructor(term, evidence) { super(evidence); this.term = term; /** @type {object[]} */ this.terms = []; }
}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const dict = (o = {}) => Object.assign(Object.create(null), o);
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
const TOP_KEYS = ['version', 'owner', 'ownerHistory', 'pendingRotation', 'migrationComplete', 'streams', 'retiredStreams'];
const ENTRY_KEYS = ['specRef', 'grant', 'driverThreadId', 'pendingSuccessor', 'environmentId', 'projectId', 'host', 'repositoryId',
  'workspaceStrategy', 'checkoutPath', 'authorCheckoutPaths', 'repoWide', 'paths', 'sharedPaths', 'branches', 'prs', 'issues', 'baseRef',
  'stackedOn', 'claim', 'wakeScheduleId', 'intake', 'rotation', 'rotationHistory', 'cancelledRotations', 'policy', 'status'];
// Rotation events own these fields; upsert preserves them and never sets them.
const MANAGED = ['pendingSuccessor', 'rotationHistory', 'cancelledRotations'];
const PLACEMENT = ['environmentId', 'projectId', 'host', 'checkoutPath'];
const isPair = (a, b) => (v) => exact(v, [a, b]) && isId(v[a]) && isId(v[b]);
const FIELD = {
  specRef: isText,
  grant: (g) => exact(g, ['kind', 'citation'], ['backlog']) && ['explicit', 'standing'].includes(g.kind) && isText(g.citation)
    && (g.backlog === undefined || isText(g.backlog)) && (g.kind !== 'standing' || g.backlog !== undefined),
  driverThreadId: orNull(isId),
  pendingSuccessor: orNull(isPair('threadId', 'rotationKey')),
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
  cancelledRotations: listOf(isPair('threadId', 'rotationKey')),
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
    if (new Set(keys).size !== keys.length || (e.pendingSuccessor && keys.includes(e.pendingSuccessor.rotationKey))) return 'rotation keys repeat';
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
  if (e.pendingSuccessor) out.pendingSuccessor = ordered(e.pendingSuccessor, ['threadId', 'rotationKey']);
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
  return { ...d, streams: dict(d.streams) };
}

export function serializeStreams(doc) {
  const out = ordered(doc, [...TOP_KEYS.slice(0, 5), 'policy', ...TOP_KEYS.slice(5)]);
  out.owner = ordered(doc.owner, ['threadId', 'environmentId']);
  out.ownerHistory = doc.ownerHistory.map((h) => ordered(h, ['threadId', 'rotationKey']));
  out.pendingRotation = doc.pendingRotation && ordered(doc.pendingRotation, ['toThreadId', 'rotationKey']);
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
    migrationComplete: legacy.unprojected === 0 && legacy.unsettled.length === 0, policy: event.policy ?? null, streams: dict(), retiredStreams: [] };
}
