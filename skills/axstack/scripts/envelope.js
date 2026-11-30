import { realpathSync } from 'node:fs';
import { FsLockError, closeFd, klock, readAt, replaceAt, walkAt } from './fs-lock.js';
import { gitArgv, gitEnv } from './git-argv.js';

const help = `Usage:
  bun scripts/envelope.js make --kind <kind> [--ask <ask>] [--re <id>] --from <json> --to <json> --stream <s> --seq <n> [--refs <json>] --body <text> [--expects reply|none]
  bun scripts/envelope.js check --message <wire> --message-id <itemId> --native <json> --self <json> --peers <json> --seen <json> [--sent <json>]
  bun scripts/envelope.js advance RT (--expected-sha256 <hex> | --init) --event <json>
  bun scripts/envelope.js ledger-apply RT (--expected-sha256 <hex> | --init) [--event <json>]
  RT = --repo-root <top> --run-dir <runDir> | --state-root <abs> --coord-thread-id <coordThreadId>

AXSTACK-MSG v1 envelopes between a Coordinator (tier 0) and stream Drivers (tier 1).
make (fact) prints {wireText,id,envelope,terms}: wireText is "AXSTACK-MSG <canonical-json>".
  --kind     notice|request|reply|milestone|blocker|handback
  --ask      request only: pause|resume|reprioritize|dependency|info
  --re       reply only: the request envelope id
  --from     {"threadId","tier":0|1,"role"}; tier 0 role is "coordinator"
  --to       {"threadId","environmentId"}
  --stream   ^[a-z0-9-]{1,22}$          --seq  positive integer
  --refs     [{"kind":"pr|issue|commit|path|thread","value"}]   --body  <= 600 bytes
  --expects  optional; must equal "reply" for request, otherwise "none"
check (fact) evaluates 8 terms: schema, payload-match, sender-match (native item.senderThreadId only;
  never parsed from text), recipient-match, peer-known, tier-admissible, not-seen, reply-bound.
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
  ledger-apply --event is {"eventId","stream","effectSeq","rowSnapshot"} matching msg-state.json pendingEffects.
  --repo-root        Git top level; root is realpath(git-common-dir), dir axstack/runs/<run-dir>
  --run-dir          one basename segment       --state-root  absolute directory (e.g. ~/.local/state)
  --coord-thread-id  one basename segment; dir axstack/coordinator-runs/<coordThreadId>
  --expected-sha256  CAS digest of the current target bytes
  --init             create the target only when absent (no digest); creates missing 0700 dirs
  --event            JSON event              --help  show this text

Side effects (writers only; make and check write nothing):
  target   advance writes only msg-state.json; ledger-apply writes only progress.md, in the RT dir.
  dirs     --init creates missing RT directories with mode 0700 and fsyncs each parent.
  lock     flock(LOCK_EX|LOCK_NB) on <target>.lock (msg-state.json.lock or progress.md.lock), created
           0600 and kept; the kernel frees it on close, exit or SIGKILL. One retry, then hold.
  tmp      writes .<target>.<pid>.<uuid>.tmp (O_EXCL, 0600), fsync(tmp), renameat, fsync(dir).
  fsync    every created directory, the lock directory, the tmp file and the target directory.
  cleanup  unlinks only its own tmp on failure; never another process's tmp, the lock or live files.
  Reads the sibling file (progress.md or msg-state.json) and runs read-only git rev-parse for --repo-root.
Prints JSON with per-term pass|fail|unknown|n/a evidence.
Exit codes: 0 ok (including duplicate no-ops), 1 usage or platform error, 2 hold (failed or unknown term,
  busy lock, stale digest, symlink/non-regular target, projection mismatch); see --help.
`;

class Hold extends Error { constructor(term, evidence) { super(evidence); this.term = term; } }
class Usage extends Error {}
const sha256 = (bytes) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.length > 0;
const clone = (v) => JSON.parse(JSON.stringify(v));

const KINDS = ['notice', 'request', 'reply', 'milestone', 'blocker', 'handback'];
const ASKS = ['pause', 'resume', 'reprioritize', 'dependency', 'info'];
const REF_KINDS = ['pr', 'issue', 'commit', 'path', 'thread'];
const STREAM = /^[a-z0-9-]{1,22}$/;
// MSG-2: admissible kinds per direction; request asks listed separately.
const TIERS = {
  '0->1': { kinds: ['notice', 'request', 'reply'], asks: ['pause', 'resume', 'reprioritize', 'dependency', 'info'] },
  '1->0': { kinds: ['milestone', 'blocker', 'handback', 'notice', 'request', 'reply'], asks: ['info', 'dependency'] },
  '1->1': { kinds: ['notice', 'request', 'reply'], asks: ['info', 'dependency'] },
};
const RELATION = { '0->1': 'coordinator', '1->0': 'driver', '1->1': 'sibling' };

const FLAGS = {
  make: ['--kind', '--ask', '--re', '--from', '--to', '--stream', '--seq', '--refs', '--body', '--expects'],
  check: ['--message', '--message-id', '--native', '--self', '--peers', '--seen', '--sent'],
  advance: ['--repo-root', '--run-dir', '--state-root', '--coord-thread-id', '--expected-sha256', '--init', '--event'],
};
FLAGS['ledger-apply'] = FLAGS.advance;
function parse(sub, argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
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
    body: e.body, expects: e.kind === 'request' ? 'reply' : 'none',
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
  if (typeof e.stream !== 'string' || !STREAM.test(e.stream)) out.push('stream must match ^[a-z0-9-]{1,22}$');
  if (!Number.isSafeInteger(e.seq) || e.seq < 1) out.push('seq must be a positive integer');
  if (!Array.isArray(e.refs) || !e.refs.every((r) => isObj(r) && REF_KINDS.includes(r.kind) && nonEmpty(r.value)
    && Object.keys(r).length === 2)) out.push('refs must be [{kind,value}] with a known kind');
  if (typeof e.body !== 'string' || Buffer.byteLength(e.body) > 600) out.push('body must be a string of at most 600 bytes');
  if (e.expects !== (e.kind === 'request' ? 'reply' : 'none')) out.push('expects must be "reply" for request and "none" otherwise');
  if (isObj(e.from) && e.id !== `${e.from.threadId}:${e.stream}:${e.seq}`) out.push('id must be <from.threadId>:<stream>:<seq>');
  const keys = (o) => JSON.stringify(Object.keys(o).sort());
  const want = canonical(e);
  if (!out.length && (keys(e) !== keys(want) || keys(e.from) !== keys(want.from) || keys(e.to) !== keys(want.to))) out.push('envelope has extra keys');
  return out;
}
function makeEnvelope(fields) {
  const e = { v: 1, kind: fields.kind };
  if (fields.ask !== undefined) e.ask = fields.ask;
  if (fields.re !== undefined) e.re = fields.re;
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
  const items = Array.isArray(native?.items) ? native.items.filter((i) => i?.itemId === messageId) : [];
  const item = items.length === 1 ? items[0] : null;
  if (!items.length) add('payload-match', 'unknown', `native item ${messageId} absent`);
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

  const direction = `${e.from.tier}->${self?.tier}`;
  if (!native?.thread || !self) add('recipient-match', 'unknown', 'native thread or --self absent');
  else {
    const bad = [];
    if (native.thread.threadId !== self.threadId) bad.push('native thread is not self');
    if (item && item.sourceThreadId != null && item.sourceThreadId !== self.threadId) bad.push('item.sourceThreadId is not self');
    if (native.environmentId != null && native.environmentId !== self.environmentId) bad.push('native environmentId differs');
    if (e.to.threadId !== self.threadId || e.to.environmentId !== self.environmentId) bad.push('to is not self');
    if (self.tier === 1 && e.kind !== 'reply' && e.stream !== self.stream) bad.push('opening stream is not self.stream');
    add('recipient-match', bad.length ? 'fail' : 'pass', bad.join('; ') || 'addressed to self');
  }

  const peer = isObj(peers) ? peers[e.from.threadId] : undefined;
  if (!peer) add('peer-known', 'fail', `${e.from.threadId} is not a known peer`);
  else {
    const bad = [];
    if (peer.tier !== e.from.tier || peer.role !== e.from.role) bad.push('peer tier/role differ from envelope');
    if (RELATION[direction] !== peer.relation) bad.push(`relation ${peer.relation} does not fit ${direction}`);
    if (direction === '1->0' && e.kind !== 'reply' && peer.stream !== e.stream) bad.push('driver opening stream is not its stream');
    add('peer-known', bad.length ? 'fail' : 'pass', bad.join('; ') || `${peer.relation} peer`);
  }

  const rule = TIERS[direction];
  const admissible = rule && rule.kinds.includes(e.kind) && (e.kind !== 'request' || rule.asks.includes(e.ask));
  add('tier-admissible', admissible ? 'pass' : 'fail', `${direction} ${e.kind}${e.ask ? `(${e.ask})` : ''}`);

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
    }
    add('reply-bound', bad.length ? 'fail' : 'pass', bad.join('; ') || `binds ${e.re}`);
  }
  const others = terms.filter((t) => t.id !== 'not-seen');
  const duplicate = duplicateSeen && others.every((t) => t.status === 'pass' || t.status === 'n/a');
  return { terms, envelope: e, duplicate, payloadSha256, senderThreadId: sender };
}
const accepted = (r) => r.terms.every((t) => t.status === 'pass' || t.status === 'n/a');

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  const print = (value) => io.stdout(`${JSON.stringify(value)}\n`);
  const sub = argv[0];
  try {
    if (argv.includes('--help') || !sub) { io.stdout(help); return sub ? 0 : 1; }
    if (!FLAGS[sub]) throw new Usage(`unknown subcommand ${sub}; use --help`);
    const options = parse(sub, argv.slice(1));
    if (sub === 'make') {
      const seq = /^\d+$/.test(options['--seq'] ?? '') ? Number(options['--seq']) : options['--seq'];
      const fields = { kind: options['--kind'], ask: options['--ask'], re: options['--re'], from: json(options, '--from'),
        to: json(options, '--to'), stream: options['--stream'], seq, refs: json(options, '--refs', []), body: options['--body'], expects: options['--expects'] };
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
    throw new Usage(`${sub} is not available yet`);
  } catch (error) {
    if (error instanceof Usage) { io.stderr(`envelope error: ${error.message}\n`); return 1; }
    if (error instanceof Hold || (error instanceof FsLockError && error.code === 2)) {
      print({ terms: [...(error.terms ?? []), { id: error.term ?? 'fs', status: 'fail', evidence: error.message }] });
      return 2;
    }
    io.stderr(`envelope error: ${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
