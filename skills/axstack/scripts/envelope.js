import { realpathSync } from 'node:fs';
import { FsLockError, closeFd, klock, readAt, replaceAt, walkAt } from './fs-lock.js';
import { gitArgv, gitEnv } from './git-argv.js';
import { Hold, POLICY_KEYS, STATUSES, applyStreams, canonicalPolicy, initStreams, parseStreams, retiredSenders, serializeStreams,
  streamHealth, streamsFence, validPolicy } from './envelope-streams.js';
import { bindingHeaders, classify, MAX_BLOCK, MAX_FILE, parseMarkdown, validateWaitRecord, validId, waitSection } from './wait-record.js';

const help = `Usage:
  bun scripts/envelope.js make --kind <kind> [--ask <ask>] [--re <id>] --from <json> --to <json> --stream <s> --seq <n> [--refs <json>] --body <text> [--expects reply|none] [--policy <json>]
  bun scripts/envelope.js check --message <wire> --message-id <itemId> --native <json> --self <json> --peers <json> --seen <json> [--sent <json>]
  bun scripts/envelope.js advance RT (--expected-sha256 <hex> | --init) [--actor-thread-id <tid>] --event <json>
  bun scripts/envelope.js ledger-apply RT (--expected-sha256 <hex> | --init) [--actor-thread-id <tid>] [--event <json>]
  bun scripts/envelope.js streams-apply RT (--expected-sha256 <hex> | --init) --actor-thread-id <tid> --event <json>
  bun scripts/envelope.js wait-apply RT (--expected-sha256 <hex> | --init) --actor-thread-id <tid> --wait-json <json>
  bun scripts/envelope.js stream-health --role driver|coordinator --thread-read <json> [--pr-rounds <n>] [--stream-status <status>]
  RT = --repo-root <top> --run-dir <runDir> | --state-root <abs> --coord-thread-id <coordThreadId>

AXSTACK-MSG v1 envelopes between a Coordinator (tier 0) and stream Drivers (tier 1).
make (fact) prints {wireText,id,envelope,terms}: wireText is "AXSTACK-MSG <canonical-json>".
  --kind     notice|request|reply|milestone|blocker|handback
  --ask      request only: pause|resume|reprioritize|dependency|info|rotate
             (rotate: 0->1 and 1->0 only; never 1->1)
  --re       reply only: the request envelope id
  --from     {"threadId","tier":0|1,"role"}; tier 0 role is "coordinator"
  --to       {"threadId","environmentId"}
  --stream   ^[a-z0-9-]{1,22}$          --seq  positive integer
  --refs     [{"kind":"pr|issue|commit|path|thread","value"}]   --body  <= 600 bytes
  --expects  optional; must equal "reply" for request, otherwise "none"
  --policy   tier 0 notice only (direction 0->1); exactly these 4 keys, written in this order:
             {"mergeMethod":"merge"|"squash","autoMergeOnBaseOnly":true|false,
              "namedReviewer":null|"<GitHub login>","reviewerApi":"rest"|"graphql"}
             namedReviewer matches ^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$ (no org/team).
             Policy is data only; it never overrides watch readiness or the merge-ready stop list.
check (fact) evaluates 8 terms: schema, payload-match, sender-match (native item.senderThreadId only;
  never parsed from text), recipient-match, peer-known, tier-admissible, not-seen, reply-bound.
  tier-admissible fails a policy envelope unless its direction is 0->1.
  --message     exact wire line          --message-id  native item.itemId
  --native      t3_thread_read result {environmentId?,thread:{threadId},items:[...]}
  --self        {"threadId","environmentId","tier","stream"?}
  --peers       {"<threadId>":{"tier","role","stream"?,"relation":"coordinator|driver|sibling"}}
  --seen        [{"senderThreadId","id","payloadSha256"}]
  --sent        [{"id","toThreadId","stream","expects","fulfilledByReplyId"?}]
advance (writer) folds one --event into msg-state.json; ledger-apply (writer) projects one pending
  effect into the "## Stream ledger" section of progress.md. Events for advance:
  {"type":"peer",threadId,tier,role,relation,stream?|remove:true}  {"type":"inbound",message,messageId,native,self}
  {"type":"local",senderThreadId,id,stream,row}  {"type":"ack",eventId}  {"type":"send",envelope}  {"type":"sent",id}
  send envelope may carry "policy" (as --policy). An accepted, non-late inbound 0->1 policy notice whose
  seq is above msg-state.json "policySeq" sets "policy" and "policySeq"; both keys are written only once a
  policy is applied, so a state without them stays readable by v0.97.0/v0.98.0. A rotated Coordinator
  continues the shared nextSeq under its own threadId, so its policy notices outrank the old Coordinator's.
  ledger-apply --event is {"eventId","stream","effectSeq","rowSnapshot"} matching msg-state.json pendingEffects.
  --repo-root        Git top level; root is realpath(git-common-dir), dir axstack/runs/<run-dir>
  --run-dir          one basename segment       --state-root  absolute directory (e.g. ~/.local/state)
  --coord-thread-id  one basename segment; dir axstack/coordinator-runs/<coordThreadId>
  --expected-sha256  CAS digest of the current target bytes
  --init             create the target only when absent (no digest); creates missing 0700 dirs
  --event            JSON event              --help  show this text
  --actor-thread-id  the calling Coordinator thread. Required by advance and ledger-apply whenever streams.json
                     exists in RT (it must equal streams.json owner.threadId with no pendingRotation; else hold
                     "actor" or "rotation-pending"); optional and unchecked in a Driver or legacy RT without it.
                     advance inbound in an RT with streams.json also holds "peer-retired" for a sender that is a
                     rotated-out (rotationHistory fromThreadId), cancelled (cancelledRotations) or retired Driver.

streams-apply (writer) folds one --event into the Coordinator's streams.json (bindings, placement, specRef, cross-host
  scope, wake schedule ids and policy). The actor must be owner.threadId (rotate-accept: the pending successor), and
  while a Coordinator rotation is pending only rotate-offer replay, rotate-accept and rotate-cancel apply.
  init (with --init only)  {"type":"init",environmentId,policy?}; owner = actor. migrationComplete is false when
      progress.md has a ledger row whose state is not "settled", or msg-state.json has unprojected pendingEffects or
      an unsettled streamRows entry; otherwise true.
  upsert  {streamKey,entry,importLegacy?:true,settlementReceipt?:{claimReleased,openPrCount}}; entry is the whole
      StreamEntry {specRef,grant:{kind:explicit|standing,citation,backlog?},driverThreadId,environmentId,projectId,host,
      repositoryId,workspaceStrategy,checkoutPath,authorCheckoutPaths,repoWide,paths,sharedPaths,branches,prs,issues,
      baseRef,stackedOn,claim,wakeScheduleId,intake,rotation?,policy?,status}. Placement may be null only while
      launching or with a null Driver, and once resolved never changes; repositoryId never changes
      (placement-immutable). While a Driver rotation launch is reserved (pendingLaunch) or prepared
      (pendingSuccessor), claim.claimId and claim.generation are frozen and the stream cannot settle
      (rotation-pending). pendingSuccessor, pendingLaunch, rotationHistory and cancelledRotations are preserved
      (set only by rotation events).
      Before migration-complete only importLegacy upserts of a stream that progress.md or msg-state.json still
      holds unsettled apply. Holds: stream-retired, spec-immutable,
      driver-immutable, rotation-decrease, intake-closed, driver-reused (1 Driver = 1 spec, never reused),
      stream-conflict (scope-conflict.js across every unsettled stream of the repository, on every host; a checkout
      shared with an unresolved environment is an unknown conflict), and
      settling needs settlementReceipt {claimReleased:true,openPrCount:0} and no pending successor.
  migration-complete  {} after zero unprojected pendingEffects and a streams.json entry for every unsettled row.
  close-intake  {streamKey}.   remove  {streamKey}: settled streams only; records retiredStreams.
  reserve-rotation  {streamKey,rotationKey}: before launching the successor, records pendingLaunch {rotationKey,
      launchKey}; launchKey = "rotate:<owner.threadId>:<streamKey>:g<claim.generation>:r<M>" is the successor's
      launch clientRequestId. Needs a Driver, a claim (else claim-missing) and an unused key.
  prepare-rotation  {streamKey,successorThreadId,rotationKey}: needs the matching reserve-rotation (else
      rotation-conflict); promotes its launchKey into pendingSuccessor {threadId,rotationKey,launchKey} and clears
      pendingLaunch. It never mints a launch key itself.
  cancel-driver-rotation  {streamKey,successorThreadId,rotationKey,nonAcceptanceEvidence:{launchKey:
      <the recorded pendingSuccessor or pendingLaunch launchKey>,transferCancelReceipt:{transferKey,toThreadId,
      coordinatorThreadId:<owner.threadId>} | noLocalOffer:true}}; M = rotationHistory + cancelledRotations + 1.
      Only a reserved or prepared launch can be cancelled (else rotation-conflict), with its exact launchKey,
      rotationKey and successor. successorThreadId may be null only for a reserved launch T3 rejected before any
      thread existed, with noLocalOffer:true; it is recorded as {threadId:null} and never enters a Driver set.
      Records cancelledRotations and clears pendingSuccessor and pendingLaunch. An open launch needs a claim.
  rotate-driver  {streamKey,fromThreadId,toThreadId,rotationKey,transferReceipt:{claimId,generation,fromThreadId,
      toThreadId,transferKey}}: needs the exact pendingSuccessor and claim; increments rotation.
  policy  {policy}: the top-level default (null clears).
  rotate-offer  {toThreadId,rotationKey}: only with no reserved or pending Driver rotation, never to the owner, a former owner or
      a cancelled successor, and never under an accepted or cancelled key.
  rotate-accept  {rotationKey} by the successor.
  rotate-cancel  {rotationKey} by the owner: records cancelledOwnerRotations; a replay is a no-op only for a
      recorded cancellation.
  Every read validates lineage: each Driver thread belongs to one stream or retired stream, each rotationHistory
      is a chain of distinct threads ending at driverThreadId, and the owner chain never revisits a thread or
      reuses a key.
  Exact replays return noop; a reused key with a different payload holds "rotation-conflict".
wait-apply (writer) replaces only the "## Wait" section of the Coordinator's progress.md (appending it when absent)
  with one fenced --wait-json record, keeping the stream ledger and every other byte. The record must pass the
  wait-record.js v2 schema (see wait-record.js --help) and its owner.threadId must equal --actor-thread-id
  (else hold). The one Driver:/Coordinator: header line becomes "Coordinator: <tid>"; with none, one is inserted
  after Run: or the title; more than one holds. --init writes the ledger-apply --init skeleton first.
  streams.json, when present, must name the actor as owner with no pending rotation.
stream-health (fact) reads one saved t3_thread_read JSON (thread.runCount, thread.itemCount) and prints three terms:
  pass = under the ceiling, fail = ceiling reached, unknown = an input is missing, n/a = not this role's term.
  driver: intake-closed fails at runCount >= 100, itemCount >= 1500 or --stream-status watching;
          driver-rotation-due fails at runCount >= 120 or --pr-rounds >= 2 (one opened-reviewed-merged/closed PR).
  coordinator: coordinator-rotation-due fails at runCount >= 200 or itemCount >= 2500.
  A missing or non-integer runCount/itemCount (including hasMore without itemCount) is unknown.
  --role driver|coordinator   --thread-read <json>   --pr-rounds <n> and --stream-status <status> are driver-only;
  status is one of launching|accepted|running|watching|settled|held. Exit 0 all pass/n/a, 2 any fail or unknown.

Side effects (writers only; make, check and stream-health write nothing):
  target   advance writes only msg-state.json; ledger-apply and wait-apply write only progress.md; streams-apply writes only
           streams.json, in the RT dir.
  dirs     --init creates missing RT directories with mode 0700 and fsyncs each parent.
  lock     flock(LOCK_EX|LOCK_NB) on streams.json.lock, then (advance, ledger-apply and wait-apply) on <target>.lock
           (msg-state.json.lock or progress.md.lock): streams.json.lock before testing whether streams.json exists,
           held through the final rename. Lock files are created 0600 and kept; the kernel frees them on close,
           exit or SIGKILL. One retry, then hold.
  tmp      writes .<target>.<pid>.<uuid>.tmp (O_EXCL, 0600), fsync(tmp), renameat, fsync(dir).
  fsync    every created directory, the lock directory, the tmp file and the target directory.
  cleanup  unlinks only its own tmp on failure; never another process's tmp, the lock or live files.
  Reads the sibling file (progress.md or msg-state.json) and streams.json; streams-apply reads progress.md and
  msg-state.json for --init and migration-complete. Runs read-only git rev-parse for --repo-root.
Prints JSON with per-term pass|fail|unknown|n/a evidence.
Exit codes: 0 ok (including duplicate no-ops), 1 usage or platform error, 2 hold (failed or unknown term,
  busy lock, stale digest, symlink/non-regular target, projection mismatch); see --help.
`;

class Usage extends Error {}
const sha256 = (bytes) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.length > 0;
const clone = (v) => JSON.parse(JSON.stringify(v));
// Dictionaries keyed by thread IDs or stream keys are null-prototype, so "constructor" or "__proto__" stay data.
const dict = (o = {}) => Object.assign(Object.create(null), o);
const own = (o, key) => isObj(o) && Object.hasOwn(o, key);
const HEX64 = /^[0-9a-f]{64}$/;

const KINDS = ['notice', 'request', 'reply', 'milestone', 'blocker', 'handback'];
const ASKS = ['pause', 'resume', 'reprioritize', 'dependency', 'info', 'rotate'];
const REF_KINDS = ['pr', 'issue', 'commit', 'path', 'thread'];
const STREAM = /^[a-z0-9-]{1,22}$/;
// The one stream-key predicate for CLI input and saved state: strings only, so 123 never coerces to "123".
const isStreamKey = (v) => typeof v === 'string' && STREAM.test(v);
// MSG-2: admissible kinds per direction; request asks listed separately.
const TIERS = {
  '0->1': { kinds: ['notice', 'request', 'reply'], asks: ['pause', 'resume', 'reprioritize', 'dependency', 'info', 'rotate'] },
  '1->0': { kinds: ['milestone', 'blocker', 'handback', 'notice', 'request', 'reply'], asks: ['info', 'dependency', 'rotate'] },
  '1->1': { kinds: ['notice', 'request', 'reply'], asks: ['info', 'dependency'] },
};
const RELATION = { '0->1': 'coordinator', '1->0': 'driver', '1->1': 'sibling' };

const FLAGS = {
  make: ['--kind', '--ask', '--re', '--from', '--to', '--stream', '--seq', '--refs', '--body', '--expects', '--policy'],
  check: ['--message', '--message-id', '--native', '--self', '--peers', '--seen', '--sent'],
  advance: ['--repo-root', '--run-dir', '--state-root', '--coord-thread-id', '--expected-sha256', '--init', '--actor-thread-id', '--event'],
  'stream-health': ['--role', '--thread-read', '--pr-rounds', '--stream-status'],
};
FLAGS['ledger-apply'] = FLAGS.advance;
FLAGS['streams-apply'] = FLAGS.advance;
FLAGS['wait-apply'] = [...FLAGS.advance, '--wait-json'];
function parse(sub, argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--help') { options[flag] = true; continue; }
    if (!FLAGS[sub].includes(flag)) throw new Usage(`unexpected argument ${flag}; use --help`);
    if (flag in options) throw new Usage(`duplicate ${flag}`);
    if (flag === '--init') { options[flag] = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Usage(`missing value for ${flag}`);
    options[flag] = value;
  }
  return options;
}
function json(options, flag, fallback) {
  if (!(flag in options)) {
    if (fallback !== undefined) return fallback;
    throw new Usage(`pass ${flag} <json>`);
  }
  try { return JSON.parse(options[flag]); } catch { throw new Usage(`${flag} is not valid JSON`); }
}

// ---- MSG-1: canonical envelope -------------------------------------------------------------
function canonical(e) {
  return {
    v: 1, id: e.id, kind: e.kind, ...(e.kind === 'request' ? { ask: e.ask } : {}), ...(e.kind === 'reply' ? { re: e.re } : {}),
    from: { threadId: e.from?.threadId, tier: e.from?.tier, role: e.from?.role },
    to: { threadId: e.to?.threadId, environmentId: e.to?.environmentId },
    stream: e.stream, seq: e.seq, refs: (Array.isArray(e.refs) ? e.refs : []).map((r) => ({ kind: r?.kind, value: r?.value })),
    body: e.body, expects: e.kind === 'request' ? 'reply' : 'none', ...(own(e, 'policy') ? { policy: canonicalPolicy(e.policy) } : {}),
  };
}
function problems(e) {
  const out = [];
  if (!isObj(e)) return ['envelope is not an object'];
  if (e.v !== 1) out.push('v must be 1');
  if (!KINDS.includes(e.kind)) out.push(`kind ${JSON.stringify(e.kind)} is not data-only`);
  if ((e.kind === 'request') !== ('ask' in e) || (e.kind === 'request' && !ASKS.includes(e.ask))) out.push('ask is required for request only and must be a known ask');
  if ((e.kind === 'reply') !== ('re' in e) || (e.kind === 'reply' && !nonEmpty(e.re))) out.push('re is required for reply only');
  if (!isObj(e.from) || !nonEmpty(e.from.threadId) || ![0, 1].includes(e.from.tier) || !nonEmpty(e.from.role)) out.push('from needs threadId, tier 0|1 and role');
  else if ((e.from.tier === 0) !== (e.from.role === 'coordinator')) out.push('tier 0 role is coordinator and only tier 0');
  if (!isObj(e.to) || !nonEmpty(e.to.threadId) || !nonEmpty(e.to.environmentId)) out.push('to needs threadId and environmentId');
  if (!isStreamKey(e.stream)) out.push('stream must match ^[a-z0-9-]{1,22}$');
  if (!Number.isSafeInteger(e.seq) || e.seq < 1) out.push('seq must be a positive integer');
  if (!Array.isArray(e.refs) || !e.refs.every((r) => isObj(r) && REF_KINDS.includes(r.kind) && nonEmpty(r.value)
    && Object.keys(r).length === 2)) out.push('refs must be [{kind,value}] with a known kind');
  if (typeof e.body !== 'string' || Buffer.byteLength(e.body) > 600) out.push('body must be a string of at most 600 bytes');
  if (e.expects !== (e.kind === 'request' ? 'reply' : 'none')) out.push('expects must be "reply" for request and "none" otherwise');
  if (isObj(e.from) && e.id !== `${e.from.threadId}:${e.stream}:${e.seq}`) out.push('id must be <from.threadId>:<stream>:<seq>');
  if (own(e, 'policy')) {
    if (!validPolicy(e.policy)) out.push(`policy must be exactly {${POLICY_KEYS.join(',')}} with valid values`);
    if (e.kind !== 'notice' || e.from?.tier !== 0) out.push('policy rides only on a tier 0 notice');
  }
  const keys = (o) => JSON.stringify(Object.keys(o).sort());
  const want = canonical(e);
  if (!out.length && (keys(e) !== keys(want) || keys(e.from) !== keys(want.from) || keys(e.to) !== keys(want.to))) out.push('envelope has extra keys');
  return out;
}
function makeEnvelope(fields) {
  const e = { v: 1, kind: fields.kind };
  if (fields.ask !== undefined) e.ask = fields.ask;
  if (fields.re !== undefined) e.re = fields.re;
  if (fields.policy !== undefined) e.policy = fields.policy;
  Object.assign(e, { from: fields.from, to: fields.to, stream: fields.stream, seq: fields.seq, refs: fields.refs ?? [], body: fields.body,
    expects: fields.expects ?? (fields.kind === 'request' ? 'reply' : 'none') });
  e.id = `${fields.from?.threadId}:${fields.stream}:${fields.seq}`;
  const issues = problems(e);
  // Missing ask/re are reported by problems(); canonical() would otherwise silently drop strays.
  const envelope = issues.length ? e : canonical(e);
  return { envelope, issues, wireText: `AXSTACK-MSG ${JSON.stringify(envelope)}` };
}
function parseWire(message) {
  if (typeof message !== 'string' || !message.startsWith('AXSTACK-MSG ') || message.includes('\n')) return { issues: ['message must be one AXSTACK-MSG line'] };
  let envelope;
  try { envelope = JSON.parse(message.slice(12)); } catch { return { issues: ['envelope JSON is invalid'] }; }
  const issues = problems(envelope);
  if (!issues.length && JSON.stringify(canonical(envelope)) !== message.slice(12)) issues.push('wire JSON is not in canonical key order');
  return { envelope, issues };
}

// ---- MSG-3: eight terms --------------------------------------------------------------------
function checkMessage({ message, messageId, native, self, peers, seen, sent }) {
  const terms = [];
  const add = (id, status, evidence) => terms.push({ id, status, evidence });
  const { envelope: e, issues } = parseWire(message);
  add('schema', issues.length ? 'fail' : 'pass', issues.length ? issues.join('; ') : 'canonical AXSTACK-MSG v1');
  // Identity needs a non-empty --message-id and a non-empty native itemId; absence never matches absence.
  const items = nonEmpty(messageId) && Array.isArray(native?.items)
    ? native.items.filter((i) => nonEmpty(i?.itemId) && i.itemId === messageId) : [];
  const item = items.length === 1 ? items[0] : null;
  if (!nonEmpty(messageId)) add('payload-match', 'unknown', '--message-id is absent or empty');
  else if (!items.length) add('payload-match', 'unknown', `native item ${messageId} absent`);
  else if (items.length > 1) add('payload-match', 'fail', `native item ${messageId} appears ${items.length} times`);
  else {
    const lines = typeof item.text === 'string' ? item.text.split('\n').filter((l) => l.startsWith('AXSTACK-MSG ')) : [];
    const why = item.type !== 'user_message' ? 'item is not an inbound user_message'
      : item.textTruncated === true || item.nextTextOffset != null ? 'item text is truncated or paged'
        : lines.length !== 1 ? `item has ${lines.length} AXSTACK-MSG lines` : lines[0] !== message ? 'item text differs from --message' : null;
    add('payload-match', why ? 'fail' : 'pass', why ?? 'complete inbound user_message carries exactly --message');
  }
  const payloadSha256 = sha256(message ?? '');
  const sender = item?.senderThreadId;
  if (issues.length) {
    for (const id of ['sender-match', 'recipient-match', 'peer-known', 'tier-admissible', 'not-seen', 'reply-bound']) add(id, 'unknown', 'schema failed');
    return { terms, envelope: null, duplicate: false, payloadSha256, senderThreadId: sender };
  }
  if (!item || sender == null) add('sender-match', 'unknown', 'native senderThreadId absent; text is never parsed for sender');
  else add('sender-match', sender === e.from.threadId ? 'pass' : 'fail', `native senderThreadId ${sender} vs from.threadId ${e.from.threadId}`);

  // self.tier is checked before any string coercion; a non-0/1 value never forms a direction.
  const selfTier = self?.tier === 0 || self?.tier === 1 ? self.tier : null;
  const direction = `${e.from.tier}->${selfTier ?? '?'}`;
  if (!native?.thread || !self) add('recipient-match', 'unknown', 'native thread or --self absent');
  else {
    const bad = [];
    if (selfTier === null) bad.push('self.tier must be the number 0 or 1');
    if (native.thread.threadId !== self.threadId) bad.push('native thread is not self');
    if (item && item.sourceThreadId != null && item.sourceThreadId !== self.threadId) bad.push('item.sourceThreadId is not self');
    if (native.environmentId != null && native.environmentId !== self.environmentId) bad.push('native environmentId differs');
    if (e.to.threadId !== self.threadId || e.to.environmentId !== self.environmentId) bad.push('to is not self');
    if (self.tier === 1 && e.kind !== 'reply' && e.stream !== self.stream) bad.push('opening stream is not self.stream');
    add('recipient-match', bad.length ? 'fail' : 'pass', bad.join('; ') || 'addressed to self');
  }

  const peer = own(peers, e.from.threadId) && isObj(peers[e.from.threadId]) ? peers[e.from.threadId] : undefined;
  if (!peer) add('peer-known', 'fail', `${e.from.threadId} is not a known peer`);
  else {
    const bad = [];
    if (peer.tier !== e.from.tier || peer.role !== e.from.role) bad.push('peer tier/role differ from envelope');
    if (RELATION[direction] !== peer.relation) bad.push(`relation ${peer.relation} does not fit ${direction}`);
    if (direction === '1->0' && e.kind !== 'reply' && peer.stream !== e.stream) bad.push('driver opening stream is not its stream');
    add('peer-known', bad.length ? 'fail' : 'pass', bad.join('; ') || `${peer.relation} peer`);
  }

  const rule = TIERS[direction];
  const hasPolicy = own(e, 'policy');
  const admissible = rule?.kinds.includes(e.kind) && (e.kind !== 'request' || rule.asks.includes(e.ask)) && (!hasPolicy || direction === '0->1');
  add('tier-admissible', admissible ? 'pass' : 'fail', `${direction} ${e.kind}${e.ask ? `(${e.ask})` : ''}${hasPolicy ? '+policy' : ''}`);

  const st = sender ?? e.from.threadId;
  const prior = (Array.isArray(seen) ? seen : []).find((s) => s?.senderThreadId === st && s?.id === e.id);
  const duplicateSeen = prior?.payloadSha256 === payloadSha256;
  if (!prior) add('not-seen', 'pass', 'new (senderThreadId,id)');
  else add('not-seen', 'fail', duplicateSeen ? 'duplicate: same payloadSha256' : 'alternate payload for a seen id');

  if (e.kind !== 'reply') add('reply-bound', 'n/a', 'not a reply');
  else if (!Array.isArray(sent)) add('reply-bound', 'unknown', '--sent absent');
  else {
    const request = sent.find((s) => s?.id === e.re);
    const bad = [];
    if (!request) bad.push(`no sent request ${e.re}`);
    else {
      if (e.from.threadId !== request.toThreadId) bad.push('reply sender is not the request recipient');
      if (e.to.threadId !== self?.threadId) bad.push('reply is not to self');
      if (e.stream !== request.stream) bad.push('reply stream differs');
      if (request.expects !== 'reply') bad.push('request expected no reply');
      const fbr = request.fulfilledByReplyId ?? null;
      if (fbr !== null && fbr !== e.id) bad.push(`request already fulfilled by ${fbr}`);
      if (fbr === e.id && !duplicateSeen) bad.push('request bound to this reply but the reply is unseen');
      if (duplicateSeen && fbr !== e.id) bad.push('reply is seen but its request is not fulfilled by it');
    }
    add('reply-bound', bad.length ? 'fail' : 'pass', bad.join('; ') || `binds ${e.re}`);
  }
  const others = terms.filter((t) => t.id !== 'not-seen');
  const duplicate = duplicateSeen && others.every((t) => t.status === 'pass' || t.status === 'n/a');
  return { terms, envelope: e, duplicate, payloadSha256, senderThreadId: sender };
}
const accepted = (r) => r.terms.every((t) => t.status === 'pass' || t.status === 'n/a');

// ---- Stream ledger in progress.md --------------------------------------------------------------
const COLUMNS = ['streamKey', 'grantGen', 'driverRole', 'displayTitle', 'userGrantRef', 'claimId', 'driverThreadId', 'driverLink',
  'projectId', 'baseRef/worktree', 'scopeRef', 'recordRef', 'lastMessageId', 'state', 'hold'];
const HEADER = `| ${COLUMNS.join(' | ')} |`;
const SEPARATOR = `|${COLUMNS.map(() => '---').join('|')}|`;
// The metadata line is framed by exact sentinels shared by writer and reader, so every JSON-legal event id
// (including raw U+2028/U+2029 from JSON.stringify) round-trips; no regex "." is involved.
const META_OPEN = '<!-- axstack-ledger-meta: ';
const META_CLOSE = ' -->';
const metaJson = (line) => (typeof line === 'string' && line.length >= META_OPEN.length + META_CLOSE.length
  && line.startsWith(META_OPEN) && line.endsWith(META_CLOSE) ? line.slice(META_OPEN.length, line.length - META_CLOSE.length) : null);
// Cells are well-formed UTF-16 so the rendered row equals what a UTF-8 re-read returns (lone surrogates become U+FFFD).
const cell = (v) => (v == null ? '' : String(v)).toWellFormed().replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
const renderRow = (row) => `| ${COLUMNS.map((c) => cell(row?.[c])).join(' | ')} |`;
const rowKey = (line) => line.match(/^\| ((?:[^|\\]|\\.)*) \|/)?.[1].replace(/\\(.)/g, '$1');
const metaLine = (applied, seqs) => `${META_OPEN}${JSON.stringify({ appliedEventIds: applied, streamEffectSeq: seqs })}${META_CLOSE}`;
const sectionLines = (rows, applied, seqs) => ['## Stream ledger', HEADER, SEPARATOR, ...rows, metaLine(applied, seqs)];
const section = (rows, applied, seqs) => `${sectionLines(rows, applied, seqs).join('\n')}\n`;

function parseLedger(text, repoMode) {
  const lines = text.split('\n');
  const start = lines.indexOf('## Stream ledger');
  if (start < 0) {
    if (repoMode) return { lines, start: -1, metaAt: -1, applied: [], seqs: dict(), rows: dict(), order: [] };
    throw new Hold('ledger', 'progress.md has no "## Stream ledger" section');
  }
  if (lines.indexOf('## Stream ledger', start + 1) >= 0) throw new Hold('ledger', 'progress.md has two stream ledger sections');
  let end = start + 1;
  while (end < lines.length && !/^#{1,2} /.test(lines[end])) end++;
  const body = lines.slice(start + 1, end);
  while (body.length && body.at(-1) === '') body.pop();
  const meta = metaJson(body.at(-1));
  if (body[0] !== HEADER || body[1] !== SEPARATOR || meta === null) throw new Hold('ledger', 'stream ledger header, separator or meta is missing');
  let parsed;
  try { parsed = JSON.parse(meta); } catch { throw new Hold('ledger', 'ledger meta is not JSON'); }
  const { appliedEventIds: applied, streamEffectSeq: seqs } = parsed ?? {};
  if (!isObj(parsed) || Object.keys(parsed).length !== 2 || !Array.isArray(applied) || !applied.every(nonEmpty)
    || new Set(applied).size !== applied.length || !isObj(seqs)
    || !Object.entries(seqs).every(([k, n]) => isStreamKey(k) && Number.isSafeInteger(n) && n > 0)) throw new Hold('ledger', 'ledger meta is malformed');
  const rows = dict();
  const order = [];
  for (const line of body.slice(2, -1)) {
    const key = rowKey(line);
    if (!key || !line.endsWith(' |') || own(rows, key)) throw new Hold('ledger', `bad or duplicate ledger row: ${line.slice(0, 60)}`);
    rows[key] = line;
    order.push(key);
  }
  return { lines, start, metaAt: start + body.length, applied, seqs: dict(seqs), rows, order };
}
// Replaces only the section heading..meta lines; every byte before and after (blank separators, later sections) is kept.
function writeLedger(pm, applied, seqs) {
  const lines = sectionLines(pm.order.map((k) => pm.rows[k]), applied, seqs);
  if (pm.start < 0) {
    const prefix = pm.lines.join('\n');
    return `${prefix}${prefix.endsWith('\n') ? '' : '\n'}\n${lines.join('\n')}\n`;
  }
  return [...pm.lines.slice(0, pm.start), ...lines, ...pm.lines.slice(pm.metaAt + 1)].join('\n');
}

// ---- msg-state.json ------------------------------------------------------------------------
const initialState = () => ({ peers: dict(), seen: [], sent: [], streamRows: dict(), lastSenderSeq: dict(), nextEffectSeq: 1,
  ackedEventIds: [], pendingEffects: [], nextSeq: 1, pendingSends: [] });
// POL-2: policy and policySeq are optional together; absent means no policy applied (v0.97.0/v0.98.0 shape).
const POLICY_STATE_KEYS = ['policy', 'policySeq'];
const unique = (list) => new Set(list).size === list.length;
// The make rule for a wire sequence: canonical decimal, positive and safe. Returns the number or null.
const canonicalSeq = (text) => (/^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : null);
const validPeer = (p) => isObj(p) && [0, 1].includes(p.tier) && nonEmpty(p.role) && Object.values(RELATION).includes(p.relation)
  && (p.stream === undefined || isStreamKey(p.stream));
const validRow = (r) => isObj(r) && Object.entries(r).every(([k, v]) => COLUMNS.includes(k) && typeof v === 'string');
// A reserved send must carry a canonical wire envelope whose id and kind match the reservation.
const validPendingSend = (x) => {
  if (!isObj(x) || !nonEmpty(x.id) || !KINDS.includes(x.kind)) return false;
  const { envelope, issues } = parseWire(x.wireText);
  return !issues.length && envelope.id === x.id && envelope.kind === x.kind;
};
// Every persisted field is validated before either writer trusts it, so a corrupt sibling holds before any write.
function parseState(bytes) {
  let s;
  try { s = JSON.parse(bytes.toString('utf8')); } catch { throw new Hold('state', 'msg-state.json is not JSON'); }
  const bad = (why) => { throw new Hold('state', `msg-state.json is malformed: ${why}`); };
  const keys = Object.keys(initialState()).sort();
  // An explicit policy null with no policySeq means no policy applied; drop it so the next write keeps the base shape.
  if (isObj(s) && s.policy === null && !Object.hasOwn(s, 'policySeq')) delete s.policy;
  if (!isObj(s) || JSON.stringify(Object.keys(s).filter((k) => !POLICY_STATE_KEYS.includes(k)).sort()) !== JSON.stringify(keys)) bad('top-level keys');
  if (Object.hasOwn(s, 'policy') !== Object.hasOwn(s, 'policySeq')
    || (Object.hasOwn(s, 'policy') && (!validPolicy(s.policy) || !Number.isSafeInteger(s.policySeq) || s.policySeq < 1))) bad('policy');
  if (!isObj(s.peers) || !Object.values(s.peers).every(validPeer)) bad('peers');
  if (!Array.isArray(s.seen) || !s.seen.every((x) => isObj(x) && nonEmpty(x.senderThreadId) && nonEmpty(x.id) && HEX64.test(x.payloadSha256 ?? '')
    && KINDS.includes(x.kind) && isStreamKey(x.stream)
    // re is an own non-empty string exactly on replies; any other kind carries no re key at all.
    && (x.kind === 'reply' ? Object.hasOwn(x, 're') && nonEmpty(x.re) : !Object.hasOwn(x, 're'))
    && x.id.startsWith(`${x.senderThreadId}:${x.stream}:`) && canonicalSeq(x.id.slice(x.senderThreadId.length + x.stream.length + 2)) !== null)) bad('seen');
  if (!Array.isArray(s.sent) || !s.sent.every((x) => isObj(x) && nonEmpty(x.id) && nonEmpty(x.toThreadId) && isStreamKey(x.stream)
    && ['reply', 'none'].includes(x.expects) && (x.fulfilledByReplyId === null || nonEmpty(x.fulfilledByReplyId)))
    || !unique(s.sent.map((x) => x.id))) bad('sent');
  if (!Array.isArray(s.pendingSends) || !s.pendingSends.every(validPendingSend) || !unique(s.pendingSends.map((x) => x.id))) bad('pendingSends');
  if (!isObj(s.streamRows) || !Object.entries(s.streamRows).every(([k, r]) => isStreamKey(k) && validRow(r) && r.streamKey === k)) bad('streamRows');
  if (!isObj(s.lastSenderSeq) || !Object.entries(s.lastSenderSeq).every(([k, n]) => k.lastIndexOf(':') > 0
    && isStreamKey(k.slice(k.lastIndexOf(':') + 1)) && Number.isSafeInteger(n) && n > 0)) bad('lastSenderSeq');
  if (!Number.isSafeInteger(s.nextEffectSeq) || s.nextEffectSeq < 1 || !Number.isSafeInteger(s.nextSeq) || s.nextSeq < 1) bad('counters');
  if (!Array.isArray(s.ackedEventIds) || !s.ackedEventIds.every(nonEmpty) || !unique(s.ackedEventIds)) bad('ackedEventIds');
  if (!Array.isArray(s.pendingEffects) || !s.pendingEffects.every((e) => isObj(e) && nonEmpty(e.eventId) && nonEmpty(e.kind)
    && Number.isSafeInteger(e.effectSeq) && e.effectSeq > 0 && e.effectSeq < s.nextEffectSeq && isStreamKey(e.stream)
    && typeof e.applied === 'boolean' && validRow(e.rowSnapshot) && e.rowSnapshot.streamKey === e.stream)
    || !unique(s.pendingEffects.map((e) => e.eventId)) || !unique(s.pendingEffects.map((e) => e.effectSeq))) bad('pendingEffects');
  checkRelations(s, bad);
  // An applied policy came from a seen notice carrying exactly that sequence.
  if (Object.hasOwn(s, 'policySeq') && !s.seen.some((x) => x.kind === 'notice'
    && canonicalSeq(x.id.slice(x.senderThreadId.length + x.stream.length + 2)) === s.policySeq)) bad('policySeq names no seen notice');
  return { ...s, peers: dict(s.peers), streamRows: dict(s.streamRows), lastSenderSeq: dict(s.lastSenderSeq) };
}
// Relations the reducer maintains. Each advance is one atomic replace, so they are exact for reducer output.
function checkRelations(s, bad) {
  const exactKeys = (o, required, optional = []) => Object.keys(o).every((k) => required.includes(k) || optional.includes(k))
    && required.every((k) => Object.hasOwn(o, k));
  const pair = (sender, id) => JSON.stringify([sender, id]);
  const canonical = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));
  const seen = new Set(s.seen.map((x) => pair(x.senderThreadId, x.id)));
  if (!Object.values(s.peers).every((p) => exactKeys(p, ['tier', 'role', 'relation'], ['stream']))) bad('peer keys');
  if (!s.seen.every((x) => exactKeys(x, ['senderThreadId', 'id', 'payloadSha256', 'kind', 'stream'], ['re'])) || seen.size !== s.seen.length) {
    bad('seen keys or duplicate pair');
  }
  const seenByPair = new Map(s.seen.map((x) => [pair(x.senderThreadId, x.id), x]));
  const sentById = new Map(s.sent.map((x) => [x.id, x]));
  for (const x of s.sent) {
    const seq = x.id.slice(x.id.lastIndexOf(':') + 1);
    if (!exactKeys(x, ['id', 'toThreadId', 'stream', 'expects', 'fulfilledByReplyId']) || !x.id.endsWith(`:${x.stream}:${seq}`)
      || canonicalSeq(seq) === null || Number(seq) >= s.nextSeq) bad('sent keys or id');
    // Reply binding is bidirectional and 1:1: a fulfillment names the seen reply that names this request back.
    if (x.fulfilledByReplyId === null) continue;
    const reply = seenByPair.get(pair(x.toThreadId, x.fulfilledByReplyId));
    if (x.expects !== 'reply' || !reply || reply.kind !== 'reply' || reply.re !== x.id || reply.stream !== x.stream) {
      bad(`fulfillment of ${x.id} is not its own seen reply`);
    }
  }
  for (const reply of s.seen.filter((x) => x.kind === 'reply')) {
    const request = sentById.get(reply.re);
    if (request?.expects !== 'reply' || request.toThreadId !== reply.senderThreadId || request.stream !== reply.stream
      || request.fulfilledByReplyId !== reply.id) bad(`seen reply ${reply.id} is not the fulfillment of ${reply.re}`);
  }
  // Every reservation agrees with exactly one retained sent row (sent ids are unique); delivery removes only the reservation.
  for (const p of s.pendingSends) {
    const { envelope: e } = parseWire(p.wireText);
    const row = sentById.get(p.id);
    if (!exactKeys(p, ['id', 'kind', 'wireText']) || !row || row.toThreadId !== e.to.threadId || row.stream !== e.stream
      || row.expects !== e.expects || e.seq >= s.nextSeq) bad('pendingSends differ from their sent row');
  }
  // Effects are append-only: ordinal i + 1 sits at index i and nextEffectSeq is the next free slot, so no ordinal
  // is missing, reordered or skipped. Array order is therefore allocation order for every check below.
  if (!s.pendingEffects.every((e, i) => e.effectSeq === i + 1) || s.nextEffectSeq !== s.pendingEffects.length + 1) {
    bad('pendingEffects ordinals are not 1..n in array order with nextEffectSeq n + 1');
  }
  const acked = new Set(s.ackedEventIds);
  const derivedSeq = dict();
  const latest = dict();
  for (const e of s.pendingEffects) {
    // Each snapshot extends the previous snapshot of its stream: an inbound effect sets only lastMessageId and its
    // kind's state; a local effect may change values but never drops a column.
    const prev = own(latest, e.stream) ? latest[e.stream].rowSnapshot : {};
    const want = { ...prev, streamKey: e.stream, lastMessageId: e.id, ...(STATE_BY_KIND[e.kind] ? { state: STATE_BY_KIND[e.kind] } : {}) };
    if (e.kind === 'local' ? !Object.keys(prev).every((k) => own(e.rowSnapshot, k)) : canonical(want) !== canonical(e.rowSnapshot)) {
      bad(`rowSnapshot of effect ${e.effectSeq} does not extend the previous ${e.stream} snapshot`);
    }
    if (!exactKeys(e, ['effectSeq', 'eventId', 'itemId', 'senderThreadId', 'id', 'kind', 'stream', 'applied', 'rowSnapshot'])
      || !nonEmpty(e.senderThreadId) || !nonEmpty(e.id) || e.eventId !== `${e.senderThreadId}:${e.id}` || e.applied !== acked.has(e.eventId)) {
      bad('pendingEffects identity');
    }
    if (e.kind === 'local') {
      if (e.itemId !== null) bad('local effect itemId');
    } else {
      const seq = Number(e.id.slice(e.id.lastIndexOf(':') + 1));
      const row = seenByPair.get(pair(e.senderThreadId, e.id));
      if (!KINDS.includes(e.kind) || !nonEmpty(e.itemId) || !row || row.kind !== e.kind || row.stream !== e.stream || !Number.isSafeInteger(seq) || seq < 1
        || e.id !== `${e.senderThreadId}:${e.stream}:${seq}`) bad('inbound effect identity');
      const key = `${e.senderThreadId}:${e.stream}`;
      derivedSeq[key] = Math.max(seq, own(derivedSeq, key) ? derivedSeq[key] : 0);
    }
    latest[e.stream] = e;
  }
  const effectIds = new Set(s.pendingEffects.map((e) => e.eventId));
  if (![...acked].every((id) => effectIds.has(id))) bad('acked event without effect');
  if (canonical(s.lastSenderSeq) !== canonical(derivedSeq)) bad('lastSenderSeq differs from inbound effects');
  // Replay seen in its stored append order, as the reducer decided lateness at arrival: an inbound effect is minted
  // only above the running high-water for its sender and stream, and a seen row without an effect was late, so it
  // lies strictly below a high-water already set by an earlier effect-backed row. A later effect never excuses it.
  // Inbound effects were minted in seen order, so their ordinals rise along effect-backed rows; gaps hold local effects.
  const effectSeqByPair = new Map(s.pendingEffects.filter((e) => e.kind !== 'local').map((e) => [pair(e.senderThreadId, e.id), e.effectSeq]));
  const running = dict();
  let prevEffectSeq = 0;
  for (const x of s.seen) {
    const key = `${x.senderThreadId}:${x.stream}`;
    const seq = canonicalSeq(x.id.slice(x.senderThreadId.length + x.stream.length + 2));
    const high = own(running, key) ? running[key] : 0;
    const effectSeq = effectSeqByPair.get(pair(x.senderThreadId, x.id));
    if (effectSeq !== undefined) {
      if (!(seq > high)) bad(`effect-backed ${x.id} does not rise above the running high-water ${high}`);
      if (!(effectSeq > prevEffectSeq)) bad(`effect-backed ${x.id} has effectSeq ${effectSeq}, not above the previous ${prevEffectSeq}`);
      running[key] = seq;
      prevEffectSeq = effectSeq;
    } else if (!(high > 0 && seq < high)) {
      bad(`seen-only ${x.id} is not below an earlier effect-backed high-water`);
    }
  }
  if (canonical(running) !== canonical(s.lastSenderSeq)) bad('lastSenderSeq differs from the seen-order high-water');
  const rows = (o) => canonical(Object.fromEntries(Object.entries(o).map(([k, r]) => [k, canonical(r)])));
  if (rows(s.streamRows) !== rows(Object.fromEntries(Object.entries(latest).map(([k, e]) => [k, e.rowSnapshot])))) {
    bad('streamRows differ from the latest rowSnapshot');
  }
}
const serialize = (state) => `${JSON.stringify(state, null, 2)}\n`;

// Bidirectional invariant: acked <= applied <= issued, seqs below nextEffectSeq, rows === max rowSnapshot.
function checkProjection(state, pm) {
  const st = state ?? { ackedEventIds: [], pendingEffects: [], nextEffectSeq: 1 };
  const effects = new Map(st.pendingEffects.map((e) => [e.eventId, e]));
  const issued = new Set([...st.ackedEventIds, ...effects.keys()]);
  const applied = new Set(pm.applied);
  const fail = (why) => { throw new Hold('projection', why); };
  for (const id of st.ackedEventIds) if (!applied.has(id)) fail(`acked ${id} is not applied in progress.md`);
  for (const id of applied) if (!issued.has(id)) fail(`applied ${id} was never issued in msg-state.json`);
  if (!(st.nextEffectSeq > Math.max(0, ...Object.values(pm.seqs)))) fail('nextEffectSeq is not above every streamEffectSeq');
  const proj = dict();
  for (const id of applied) {
    const e = effects.get(id);
    if (!e) fail(`applied ${id} has no pending effect`);
    if (!own(proj, e.stream) || e.effectSeq > proj[e.stream].effectSeq) proj[e.stream] = e;
  }
  const keys = (o) => JSON.stringify(Object.keys(o).sort());
  if (keys(pm.seqs) !== keys(proj) || keys(pm.rows) !== keys(proj)) fail('ledger streams differ from the applied projection');
  for (const [stream, e] of Object.entries(proj)) {
    if (pm.seqs[stream] !== e.effectSeq) fail(`streamEffectSeq[${stream}] is not the max applied effectSeq`);
    if (pm.rows[stream] !== renderRow(e.rowSnapshot)) fail(`ledger row ${stream} differs from its max rowSnapshot`);
  }
}

// ---- advance events ------------------------------------------------------------------------
const STATE_BY_KIND = { milestone: 'active', blocker: 'blocked', handback: 'done' };
function stampEffect(state, { eventId, itemId, senderThreadId, id, kind, stream, row }) {
  state.streamRows[stream] = row;
  const effect = { effectSeq: state.nextEffectSeq++, eventId, itemId, senderThreadId, id, kind, stream, applied: false, rowSnapshot: clone(row) };
  state.pendingEffects.push(effect);
  return effect;
}
function advanceState(state, event, pm) {
  if (!isObj(event)) throw new Hold('event', 'event must be an object');
  const issued = (eventId) => state.pendingEffects.some((e) => e.eventId === eventId) || state.ackedEventIds.includes(eventId);
  switch (event.type) {
    case 'peer': {
      if (!nonEmpty(event.threadId)) throw new Hold('event', 'peer needs threadId');
      if (event.remove === true) { delete state.peers[event.threadId]; return { peer: event.threadId, removed: true }; }
      if (![0, 1].includes(event.tier) || !nonEmpty(event.role) || !Object.values(RELATION).includes(event.relation)
        || (event.stream !== undefined && !isStreamKey(event.stream))) throw new Hold('event', 'peer needs tier, role, relation and optional stream');
      state.peers[event.threadId] = { tier: event.tier, role: event.role, relation: event.relation, ...(event.stream ? { stream: event.stream } : {}) };
      return { peer: event.threadId };
    }
    case 'inbound': {
      const r = checkMessage({ message: event.message, messageId: event.messageId, native: event.native, self: event.self,
        peers: state.peers, seen: state.seen, sent: state.sent });
      if (r.duplicate) return { duplicate: true, noop: true, terms: r.terms };
      if (!accepted(r)) throw Object.assign(new Hold('inbound', 'inbound message failed a term under lock'), { terms: r.terms });
      const e = r.envelope;
      const st = r.senderThreadId;
      const eventId = `${st}:${e.id}`;
      const key = `${st}:${e.stream}`;
      const late = e.seq <= (own(state.lastSenderSeq, key) ? state.lastSenderSeq[key] : 0);
      // Seen rows carry the reply evidence (kind, stream, re) atomically, including late messages.
      state.seen.push({ senderThreadId: st, id: e.id, payloadSha256: r.payloadSha256, kind: e.kind, stream: e.stream, ...(e.kind === 'reply' ? { re: e.re } : {}) });
      if (e.kind === 'reply') state.sent.find((s) => s.id === e.re).fulfilledByReplyId = e.id;
      if (late) return { late: true, eventId, terms: r.terms };
      state.lastSenderSeq[key] = e.seq;
      // POL-2: only an accepted, non-late 0->1 notice above the applied policySeq replaces the policy; absence never
      // clears it. A rotated Coordinator continues the shared nextSeq, so a delayed old-Coordinator notice ranks below.
      if (e.kind === 'notice' && own(e, 'policy') && e.from.tier === 0 && event.self?.tier === 1 && e.seq > (state.policySeq ?? 0)) {
        state.policy = canonicalPolicy(e.policy);
        state.policySeq = e.seq;
      }
      const row = { ...(own(state.streamRows, e.stream) ? state.streamRows[e.stream] : {}), streamKey: e.stream, lastMessageId: e.id,
        ...(STATE_BY_KIND[e.kind] ? { state: STATE_BY_KIND[e.kind] } : {}) };
      return { eventId, effect: stampEffect(state, { eventId, itemId: event.messageId, senderThreadId: st, id: e.id, kind: e.kind, stream: e.stream, row }), terms: r.terms };
    }
    case 'local': {
      const allowed = COLUMNS.filter((c) => c !== 'streamKey');
      if (!nonEmpty(event.senderThreadId) || !nonEmpty(event.id) || !isStreamKey(event.stream) || !isObj(event.row)
        || !Object.entries(event.row).every(([k, v]) => allowed.includes(k) && typeof v === 'string')) {
        throw new Hold('event', 'local needs senderThreadId, id, stream and string ledger row fields');
      }
      const eventId = `${event.senderThreadId}:${event.id}`;
      if (issued(eventId)) return { duplicate: true, noop: true, eventId };
      const row = { ...(own(state.streamRows, event.stream) ? state.streamRows[event.stream] : {}), ...event.row, streamKey: event.stream };
      return { eventId, effect: stampEffect(state, { eventId, itemId: null, senderThreadId: event.senderThreadId, id: event.id, kind: 'local', stream: event.stream, row }) };
    }
    case 'ack': {
      const effect = state.pendingEffects.find((e) => e.eventId === event.eventId);
      if (!effect) throw new Hold('event', `ack ${event.eventId} was never issued`);
      if (!pm.applied.includes(event.eventId)) throw new Hold('event', `ack ${event.eventId} is not applied in progress.md; run ledger-apply first`);
      if (effect.applied && state.ackedEventIds.includes(event.eventId)) return { noop: true, eventId: event.eventId };
      effect.applied = true;
      if (!state.ackedEventIds.includes(event.eventId)) state.ackedEventIds.push(event.eventId);
      return { acked: event.eventId };
    }
    case 'send': {
      const fields = isObj(event.envelope) ? event.envelope : {};
      const { envelope, issues, wireText } = makeEnvelope({ ...fields, seq: state.nextSeq });
      if (issues.length) throw new Hold('event', `send envelope: ${issues.join('; ')}`);
      if (state.sent.some((s) => s.id === envelope.id)) throw new Hold('event', `send id ${envelope.id} already reserved`);
      state.nextSeq += 1;
      state.pendingSends.push({ id: envelope.id, kind: envelope.kind, wireText });
      state.sent.push({ id: envelope.id, toThreadId: envelope.to.threadId, stream: envelope.stream, expects: envelope.expects, fulfilledByReplyId: null });
      return { id: envelope.id, clientRequestId: envelope.id, wireText };
    }
    case 'sent': {
      if (!state.sent.some((s) => s.id === event.id)) throw new Hold('event', `sent ${event.id} was never reserved`);
      const before = state.pendingSends.length;
      state.pendingSends = state.pendingSends.filter((p) => p.id !== event.id);
      return before === state.pendingSends.length ? { noop: true, id: event.id } : { delivered: event.id };
    }
    default: throw new Hold('event', `unknown event type ${JSON.stringify(event.type)}`);
  }
}

// ---- RT resolution -------------------------------------------------------------------------
function resolveRoot(options) {
  const repo = '--repo-root' in options || '--run-dir' in options;
  const state = '--state-root' in options || '--coord-thread-id' in options;
  if (repo === state) throw new Usage('pass exactly one of --repo-root <top> --run-dir <runDir> or --state-root <abs> --coord-thread-id <id>');
  if (repo) {
    if (!('--repo-root' in options && '--run-dir' in options)) throw new Usage('--repo-root needs --run-dir');
    const top = options['--repo-root'];
    const git = (...args) => {
      const r = Bun.spawnSync(gitArgv('-C', top, ...args), { env: gitEnv(), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
      if (r.exitCode) throw new Hold('root', `git ${args.join(' ')} failed for --repo-root`);
      return r.stdout.toString().trim();
    };
    let real;
    try { real = realpathSync(top); } catch { throw new Hold('root', '--repo-root does not exist'); }
    if (git('rev-parse', '--show-toplevel') !== real) throw new Hold('root', '--repo-root is not the Git top level');
    return { repoMode: true, root: realpathSync(git('rev-parse', '--path-format=absolute', '--git-common-dir')),
      segs: ['axstack', 'runs', options['--run-dir']], label: options['--run-dir'] };
  }
  if (!('--state-root' in options && '--coord-thread-id' in options)) throw new Usage('--state-root needs --coord-thread-id');
  return { repoMode: false, root: options['--state-root'], segs: ['axstack', 'coordinator-runs', options['--coord-thread-id']],
    label: options['--coord-thread-id'] };
}

function writer(sub, options) {
  const init = options['--init'] === true;
  if (init === ('--expected-sha256' in options)) throw new Usage('pass exactly one of --expected-sha256 <hex> or --init');
  if (!init && !/^[0-9a-f]{64}$/.test(options['--expected-sha256'])) throw new Usage('--expected-sha256 must be 64 lowercase hex');
  if (sub === 'advance' && !('--event' in options)) throw new Usage('advance needs --event <json>');
  const event = '--event' in options ? json(options, '--event') : null;
  // An explicit --event must be an object; null or false never falls through to an eventless ledger-apply.
  if ('--event' in options && !isObj(event)) throw new Hold('event', '--event must be a JSON object');
  const actor = actorOption(options);
  const rt = resolveRoot(options);
  const terms = [];
  const target = sub === 'advance' ? 'msg-state.json' : 'progress.md';
  const sibling = sub === 'advance' ? 'progress.md' : 'msg-state.json';
  const dfd = walkAt(rt.root, rt.segs, init);
  terms.push({ id: 'root', status: 'pass', evidence: `${rt.root}/${rt.segs.join('/')}` });
  try {
    const body = () => {
      terms.push({ id: 'lock', status: 'pass', evidence: `${target}.lock held` });
      const current = readAt(dfd, target);
      if (init && current) throw new Hold('digest', `${target} exists; --init creates only an absent target`);
      if (!init && !current) throw new Hold('digest', `${target} is absent; use --init`);
      if (!init && sha256(current) !== options['--expected-sha256']) throw new Hold('digest', `${target} digest is stale`);
      terms.push({ id: 'digest', status: 'pass', evidence: init ? 'absent target (--init)' : options['--expected-sha256'] });
      const siblingBytes = readAt(dfd, sibling);
      let state, pm, text, result;
      if (sub === 'advance') {
        state = init ? initialState() : parseState(current);
        pm = siblingBytes ? parseLedger(siblingBytes.toString('utf8'), rt.repoMode) : { applied: [], seqs: dict(), rows: dict() };
        checkProjection(init ? null : state, pm);
        terms.push({ id: 'projection', status: 'pass', evidence: 'acked <= applied <= issued; rows match max rowSnapshot' });
        const before = init ? null : serialize(state);
        result = advanceState(state, event, pm);
        text = serialize(state);
        if (text === before) return { terms, sha256: options['--expected-sha256'], ...result, noop: true };
      } else {
        state = siblingBytes ? parseState(siblingBytes) : null;
        const source = init ? `# Coordinator run ${rt.label}\n\n${section([], [], {})}` : current.toString('utf8');
        pm = parseLedger(source, rt.repoMode);
        checkProjection(state, pm);
        terms.push({ id: 'projection', status: 'pass', evidence: 'acked <= applied <= issued; rows match max rowSnapshot' });
        result = ledgerApply(state, pm, event);
        // Duplicates and eventless calls on an existing section return before any render or write.
        if (!init && (result.out.noop || (!event && pm.start >= 0))) return { terms, sha256: options['--expected-sha256'], ...result.out, noop: true };
        text = writeLedger(pm, result.applied, result.seqs);
      }
      roundtrip(sub, text, pm, state, rt);
      replaceAt(dfd, target, text);
      terms.push({ id: 'write', status: 'pass', evidence: `${target} replaced atomically` });
      return { terms, sha256: sha256(text), ...(sub === 'advance' ? result : result.out) };
    };
    // STR-3: streams.json.lock is taken before streams.json is tested for, and held through the target rename.
    return klock(dfd, STREAMS_LOCK, () => {
      fenceStreams(dfd, sub === 'advance' ? event : null, actor, terms);
      return klock(dfd, `${target}.lock`, body);
    });
  } finally {
    closeFd(dfd);
  }
}

// ---- STR-1..STR-3: Coordinator streams.json ---------------------------------------------------
const STREAMS = 'streams.json';
const STREAMS_LOCK = 'streams.json.lock';
function actorOption(options, required = false) {
  if (!('--actor-thread-id' in options)) {
    if (required) throw new Usage('streams-apply needs --actor-thread-id <threadId>');
    return null;
  }
  const actor = options['--actor-thread-id'];
  if (!/^[\x21-\x7e]{1,512}$/.test(actor)) throw new Usage('--actor-thread-id must be a non-empty identifier');
  return actor;
}
// Under streams.json.lock: a Coordinator RT with streams.json admits only its owner, outside a pending rotation.
function fenceStreams(dfd, advanceEvent, actor, terms) {
  const bytes = readAt(dfd, STREAMS);
  if (!bytes) {
    terms.push({ id: 'streams', status: 'n/a', evidence: 'no streams.json in this RT; --actor-thread-id is optional' });
    return;
  }
  const doc = parseStreams(bytes);
  streamsFence(doc, actor);
  if (advanceEvent?.type === 'inbound') rejectRetired(doc, advanceEvent);
  terms.push({ id: 'streams', status: 'pass', evidence: `${actor} owns streams.json; ${STREAMS_LOCK} held` });
}
// A rotated-out, cancelled or retired Driver never lands another inbound message, even if its peer row survived a crash.
function rejectRetired(doc, event) {
  const senders = new Set();
  for (const item of Array.isArray(event.native?.items) ? event.native.items : []) {
    if (isObj(item) && item.itemId === event.messageId && nonEmpty(item.senderThreadId)) senders.add(item.senderThreadId);
  }
  const { envelope } = parseWire(event.message);
  if (isObj(envelope) && isObj(envelope.from) && nonEmpty(envelope.from.threadId)) senders.add(envelope.from.threadId);
  const retired = retiredSenders(doc);
  const hit = [...senders].find((id) => retired.has(id));
  if (hit) throw new Hold('peer-retired', `${hit} was rotated out, cancelled or retired in streams.json`);
}
// Splits one rendered ledger row back into its cells (the inverse of renderRow's escaping).
function rowCells(line) {
  const cells = [];
  let cur = '';
  const body = line.slice(2, -2);
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') cur += body[++i] ?? '';
    else if (body[i] === '|') { cells.push(cur.slice(0, -1)); cur = ''; i++; } else cur += body[i];
  }
  cells.push(cur);
  return Object.fromEntries(COLUMNS.map((c, i) => [c, cells[i]]));
}
// Legacy Coordinator work not yet in streams.json. Every writer of these files holds streams.json.lock first.
function legacyFacts(dfd, repoMode) {
  const stateBytes = readAt(dfd, 'msg-state.json');
  const pmBytes = readAt(dfd, 'progress.md');
  const state = stateBytes ? parseState(stateBytes) : null;
  const pm = pmBytes ? parseLedger(pmBytes.toString('utf8'), repoMode) : null;
  const projected = new Set(pm?.applied ?? []);
  const unsettled = new Set();
  for (const [k, line] of Object.entries(pm?.rows ?? {})) if (rowCells(line).state !== 'settled') unsettled.add(k);
  for (const [k, row] of Object.entries(state?.streamRows ?? {})) if (row.state !== 'settled') unsettled.add(k);
  return { unprojected: (state?.pendingEffects ?? []).filter((e) => !e.applied && !projected.has(e.eventId)).length, unsettled: [...unsettled] };
}
function streamsWriter(options) {
  const init = options['--init'] === true;
  if (init === ('--expected-sha256' in options)) throw new Usage('pass exactly one of --expected-sha256 <hex> or --init');
  if (!init && !/^[0-9a-f]{64}$/.test(options['--expected-sha256'])) throw new Usage('--expected-sha256 must be 64 lowercase hex');
  const actor = actorOption(options, true);
  const event = json(options, '--event');
  if (!isObj(event)) throw new Hold('event', '--event must be a JSON object');
  const rt = resolveRoot(options);
  const terms = [];
  const dfd = walkAt(rt.root, rt.segs, init);
  terms.push({ id: 'root', status: 'pass', evidence: `${rt.root}/${rt.segs.join('/')}` });
  try {
    return klock(dfd, STREAMS_LOCK, () => {
      terms.push({ id: 'lock', status: 'pass', evidence: `${STREAMS_LOCK} held` });
      const current = readAt(dfd, STREAMS);
      if (init && current) throw new Hold('digest', `${STREAMS} exists; --init creates only an absent target`);
      if (!init && !current) throw new Hold('digest', `${STREAMS} is absent; use --init`);
      if (!init && sha256(current) !== options['--expected-sha256']) throw new Hold('digest', `${STREAMS} digest is stale`);
      terms.push({ id: 'digest', status: 'pass', evidence: init ? 'absent target (--init)' : options['--expected-sha256'] });
      const legacy = () => legacyFacts(dfd, rt.repoMode);
      const doc = init ? initStreams(event, actor, legacy()) : parseStreams(current);
      const before = init ? null : serializeStreams(doc);
      const result = init ? { owner: actor, migrationComplete: doc.migrationComplete }
        : applyStreams(doc, event, { actor, now: new Date().toISOString(), legacy });
      const text = serializeStreams(doc);
      if (text === before) return { terms, sha256: options['--expected-sha256'], ...result, noop: true };
      if (serializeStreams(parseStreams(Buffer.from(text))) !== text) throw new Hold('roundtrip', 'candidate fails its own reader');
      replaceAt(dfd, STREAMS, text);
      terms.push({ id: 'write', status: 'pass', evidence: `${STREAMS} replaced atomically` });
      return { terms, sha256: sha256(text), ...result };
    });
  } finally {
    closeFd(dfd);
  }
}
// ---- WR-7: Coordinator ## Wait writer ------------------------------------------------------------
const ledgerFacts = (text) => {
  const pm = parseLedger(text, true);
  return JSON.stringify([pm.applied, pm.seqs, pm.order.map((k) => pm.rows[k])]);
};
const waitJson = (wait) => JSON.stringify(wait, null, 2);
// Replaces (or appends) the one ## Wait section and points the one bound header at the actor.
function renderWait(source, wait, actor) {
  const block = `## Wait\n\n\`\`\`json\n${waitJson(wait)}\n\`\`\`\n`;
  const section = waitSection(source);
  if (section.headings > 1) throw new Hold('wait', 'progress.md has more than one ## Wait heading');
  const many = 'progress.md has more than one Driver/Coordinator header line';
  if (bindingHeaders(source).length > 1) throw new Hold('header', many);
  let text;
  if (!section.headings) text = `${source}${source.endsWith('\n') ? '' : '\n'}\n${block}`;
  else {
    const lines = source.split('\n');
    const after = lines.slice(section.end);
    text = `${lines.slice(0, section.start).join('\n')}\n${block}${after.length ? `\n${after.join('\n')}` : ''}`;
  }
  const headers = bindingHeaders(text);
  if (headers.length > 1) throw new Hold('header', many);
  // Rewriting a line that carries a comment would drop or expose comment text, so hold instead.
  if (headers[0]?.hasComment) throw new Hold('header', 'the Driver/Coordinator header line carries an HTML comment');
  const lines = text.split('\n');
  const header = `Coordinator: ${actor}`;
  // Anchors come from visible plain lines only, so that a commented or fenced example never receives the header.
  const safe = parseMarkdown(text).visible.filter((v) => !v.hasComment && !v.html);
  const run = safe.find((v) => /^Run: /.test(v.line))?.index ?? -1;
  const title = safe.find((v) => /^# /.test(v.line))?.index ?? -1;
  if (headers.length) lines[headers[0].index] = header;
  else if (run >= 0) lines.splice(run + 1, 0, header);
  else if (title >= 0) lines.splice(title + 1, 0, '', header);
  else lines.unshift(header, '');
  return lines.join('\n');
}
function waitWriter(options) {
  const init = options['--init'] === true;
  if (init === ('--expected-sha256' in options)) throw new Usage('pass exactly one of --expected-sha256 <hex> or --init');
  if (!init && !HEX64.test(options['--expected-sha256'])) throw new Usage('--expected-sha256 must be 64 lowercase hex');
  const actor = actorOption(options);
  if (!validId(actor)) throw new Usage('wait-apply needs --actor-thread-id <threadId> matching the wait-record.js thread pattern');
  const wait = json(options, '--wait-json');
  const problems = validateWaitRecord(wait);
  if (problems.length) throw new Hold('wait', `--wait-json fails the v2 schema: ${problems.join(', ')}`);
  if (wait.owner.threadId !== actor) throw new Hold('actor', 'wait owner.threadId is not --actor-thread-id');
  // The writer holds to the reader's bounds, so that wait-record.js read can always load what lands.
  if (Buffer.byteLength(waitJson(wait)) > MAX_BLOCK) throw new Hold('size', '## Wait JSON would exceed 16 KiB');
  const rt = resolveRoot(options);
  const terms = [];
  const dfd = walkAt(rt.root, rt.segs, init);
  terms.push({ id: 'root', status: 'pass', evidence: `${rt.root}/${rt.segs.join('/')}` });
  try {
    return klock(dfd, STREAMS_LOCK, () => {
      fenceStreams(dfd, null, actor, terms);
      return klock(dfd, 'progress.md.lock', () => {
        terms.push({ id: 'lock', status: 'pass', evidence: 'progress.md.lock held' });
        const current = readAt(dfd, 'progress.md');
        if (init && current) throw new Hold('digest', 'progress.md exists; --init creates only an absent target');
        if (!init && !current) throw new Hold('digest', 'progress.md is absent; use --init');
        if (!init && sha256(current) !== options['--expected-sha256']) throw new Hold('digest', 'progress.md digest is stale');
        terms.push({ id: 'digest', status: 'pass', evidence: init ? 'absent target (--init)' : options['--expected-sha256'] });
        const source = init ? `# Coordinator run ${rt.label}\n\n${section([], [], {})}` : current.toString('utf8');
        const text = renderWait(source, wait, actor);
        if (Buffer.byteLength(text) > MAX_FILE) throw new Hold('size', 'progress.md would exceed 1 MiB');
        // The reader's own classifier must see exactly this record under one clean header, so that every write reads back.
        const check = classify(text, actor, wait.runId);
        if (ledgerFacts(text) !== ledgerFacts(source) || check?.kind !== 'candidate' || check.headers.length !== 1
          || check.bound.length !== 1 || check.headers[0].hasComment || JSON.stringify(check.record) !== JSON.stringify(wait)) {
          throw new Hold('roundtrip', 'candidate changes the ledger or wait-record.js would not read back its ## Wait');
        }
        if (!init && text === source) return { terms, sha256: options['--expected-sha256'], noop: true };
        replaceAt(dfd, 'progress.md', text);
        terms.push({ id: 'write', status: 'pass', evidence: 'progress.md replaced atomically' });
        return { terms, sha256: sha256(text), conditionId: wait.conditionId, runId: wait.runId };
      });
    });
  } finally {
    closeFd(dfd);
  }
}
function healthCommand(options, print) {
  const role = options['--role'];
  if (role !== 'driver' && role !== 'coordinator') throw new Usage('--role must be driver or coordinator');
  const threadRead = json(options, '--thread-read');
  if (!isObj(threadRead)) throw new Usage('--thread-read must be a t3_thread_read JSON object');
  if (role === 'coordinator' && ('--pr-rounds' in options || '--stream-status' in options)) {
    throw new Usage('--pr-rounds and --stream-status are driver-only');
  }
  let prRounds;
  if ('--pr-rounds' in options) {
    prRounds = canonicalCount(options['--pr-rounds']);
    if (prRounds === null) throw new Usage('--pr-rounds must be a canonical non-negative integer');
  }
  const streamStatus = options['--stream-status'];
  if (streamStatus !== undefined && !STATUSES.includes(streamStatus)) throw new Usage(`--stream-status must be one of ${STATUSES.join('|')}`);
  const terms = streamHealth({ role, threadRead, prRounds, streamStatus });
  const counts = Object.fromEntries(['pass', 'fail', 'unknown', 'n/a'].map((s) => [s, terms.filter((t) => t.status === s).length]));
  print({ terms, counts });
  return counts.fail || counts.unknown ? 2 : 0;
}
const canonicalCount = (text) => (/^(?:0|[1-9]\d*)$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : null);

// Never commit bytes the next invocation would reject: re-read the candidate through the production readers.
function roundtrip(sub, text, pm, state, rt) {
  try {
    const bytes = Buffer.from(text);
    if (bytes.toString('utf8') !== text) throw new Hold('roundtrip', 'candidate is not UTF-8 stable');
    if (sub === 'advance') {
      const again = parseState(bytes);
      if (serialize(again) !== text) throw new Hold('roundtrip', 'state does not re-serialize identically');
      checkProjection(again, pm);
    } else {
      checkProjection(state, parseLedger(text, rt.repoMode));
    }
  } catch (error) {
    if (error instanceof Hold) throw new Hold('roundtrip', `candidate fails its own reader: ${error.message}`);
    throw error;
  }
}

function ledgerApply(state, pm, event) {
  const applied = [...pm.applied];
  const seqs = dict(pm.seqs);
  if (!event) return { applied, seqs, out: {} };
  const e = state?.pendingEffects.find((x) => x.eventId === event.eventId);
  if (!e || e.stream !== event.stream || e.effectSeq !== event.effectSeq || e.effectSeq >= state.nextEffectSeq
    || event.rowSnapshot?.streamKey !== event.stream || JSON.stringify(e.rowSnapshot) !== JSON.stringify(event.rowSnapshot)) {
    throw new Hold('event', `ledger event ${event.eventId} is unissued or differs from msg-state.json pendingEffects`);
  }
  if (applied.includes(e.eventId)) return { applied, seqs, out: { noop: true, eventId: e.eventId } };
  applied.push(e.eventId);
  if (e.effectSeq <= (own(seqs, e.stream) ? seqs[e.stream] : 0)) return { applied, seqs, out: { staleEffect: true, eventId: e.eventId } };
  seqs[e.stream] = e.effectSeq;
  if (!own(pm.rows, e.stream)) pm.order.push(e.stream);
  pm.rows[e.stream] = renderRow(e.rowSnapshot);
  return { applied, seqs, out: { eventId: e.eventId, effectSeq: e.effectSeq } };
}

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  const print = (value) => io.stdout(`${JSON.stringify(value)}\n`);
  const sub = argv[0];
  try {
    if (!sub || sub === '--help') { io.stdout(help); return sub ? 0 : 1; }
    if (!FLAGS[sub]) throw new Usage(`unknown subcommand ${sub}; use --help`);
    const options = parse(sub, argv.slice(1));
    if (options['--help']) { io.stdout(help); return 0; }
    if (sub === 'make') {
      const seq = /^\d+$/.test(options['--seq'] ?? '') ? Number(options['--seq']) : options['--seq'];
      const fields = { kind: options['--kind'], ask: options['--ask'], re: options['--re'], from: json(options, '--from'),
        to: json(options, '--to'), stream: options['--stream'], seq, refs: json(options, '--refs', []), body: options['--body'], expects: options['--expects'],
        policy: '--policy' in options ? json(options, '--policy') : undefined };
      const { envelope, issues, wireText } = makeEnvelope(fields);
      const terms = [{ id: 'schema', status: issues.length ? 'fail' : 'pass', evidence: issues.join('; ') || 'canonical AXSTACK-MSG v1' }];
      if (issues.length) { print({ terms }); return 2; }
      print({ wireText, id: envelope.id, envelope, terms });
      return 0;
    }
    if (sub === 'check') {
      const r = checkMessage({ message: options['--message'], messageId: options['--message-id'], native: json(options, '--native'),
        self: json(options, '--self'), peers: json(options, '--peers'), seen: json(options, '--seen'), sent: json(options, '--sent', null) ?? undefined });
      const counts = Object.fromEntries(['pass', 'fail', 'unknown', 'n/a'].map((s) => [s, r.terms.filter((t) => t.status === s).length]));
      print({ terms: r.terms, counts, duplicate: r.duplicate, id: r.envelope?.id ?? null,
        eventId: r.envelope && r.senderThreadId ? `${r.senderThreadId}:${r.envelope.id}` : null, payloadSha256: r.payloadSha256 });
      return accepted(r) || r.duplicate ? 0 : 2;
    }
    if (sub === 'stream-health') return healthCommand(options, print);
    print(sub === 'streams-apply' ? streamsWriter(options) : sub === 'wait-apply' ? waitWriter(options) : writer(sub, options));
    return 0;
  } catch (error) {
    if (error instanceof Usage) { io.stderr(`envelope error: ${error.message}\n`); return 1; }
    if (error instanceof Hold || (error instanceof FsLockError && error.code === 2)) {
      const held = error instanceof Hold ? error : null;
      print({ terms: [...(held?.terms ?? []), { id: held?.term ?? 'fs', status: 'fail', evidence: error.message }] });
      return 2;
    }
    io.stderr(`envelope error: ${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
