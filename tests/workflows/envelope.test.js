import { afterAll, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import * as fsLock from '../../skills/axstack/scripts/fs-lock.js';
import { main as envelopeMain } from '../../skills/axstack/scripts/envelope.js';
import { scopeConflict } from '../../skills/axstack/scripts/scope-conflict.js';

const scripts = `${import.meta.dir}/../../skills/axstack/scripts`;
const helper = `${scripts}/envelope.js`;
const tmp = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/envelope-`);
chmodSync(tmp, 0o700);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const sha = (bytes) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const scrubbed = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

function run(...args) {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', helper, ...args],
    { cwd: tmp, env: { ...scrubbed, TMPDIR: tmp }, timeout: 20000 });
  const text = r.stdout.toString();
  let out = null;
  try { out = JSON.parse(text); } catch { out = text; }
  return { code: r.exitCode, out, err: r.stderr.toString() };
}
async function runAsync(...args) {
  const child = Bun.spawn([process.execPath, '--no-env-file', helper, ...args],
    { cwd: tmp, env: { ...scrubbed, TMPDIR: tmp }, stdout: 'pipe', stderr: 'pipe' });
  return child.exited;
}
const term = (out, id) => out.terms.find((t) => t.id === id)?.status;

// Live U4 readback (T3 0.1.13): queued t3_thread_send carries structured senderThreadId and exact text.
const CRD = '2d4f1eeb-6f03-4456-b510-80dea2758067';
const U4_TO = 'thread:delegated-task:command%3Amcp%3Ab1846039-fb7d-422d-908d-d1f92027d105%3Adelegate-task%3Au4-queued-send-probe-v1';
const ENV = '84d5d408-3cc1-4d32-8cea-51fde55203dc';
const U4_TEXT = 'AXSTACK-MSG {"v":1,"id":"2d4f1eeb-6f03-4456-b510-80dea2758067:u4-probe:1","kind":"notice","from":{"threadId":"2d4f1eeb-6f03-4456-b510-80dea2758067","tier":0,"role":"coordinator"},"to":{"threadId":"thread:delegated-task:command%3Amcp%3Ab1846039-fb7d-422d-908d-d1f92027d105%3Adelegate-task%3Au4-queued-send-probe-v1","environmentId":"84d5d408-3cc1-4d32-8cea-51fde55203dc"},"stream":"u4-probe","seq":1,"refs":[],"body":"U4 spike queued message probe. Reply U4-ACK only, no edits.","expects":"none"}';
const U4_ITEM = 'turn-item:message:message%3Amcp%3Ab1846039-fb7d-422d-908d-d1f92027d105%3Athread-send%3Au4-queued-msg-1';

function native(text, { itemId = 'item-1', sender, self, env = ENV, extra = {} }) {
  return { environmentId: env, thread: { threadId: self },
    items: [{ itemId, type: 'user_message', senderThreadId: sender, sourceThreadId: self, text,
      textTruncated: false, nextTextOffset: null, ...extra }] };
}
function make(fields) {
  const args = ['make'];
  for (const [k, v] of Object.entries(fields)) args.push(`--${k}`, typeof v === 'string' ? v : JSON.stringify(v));
  return run(...args);
}
const u4Self = { threadId: U4_TO, environmentId: ENV, tier: 1, stream: 'u4-probe' };
const u4Peers = { [CRD]: { tier: 0, role: 'coordinator', relation: 'coordinator' } };
function check(text, nat, { self = u4Self, peers = u4Peers, seen = [], sent, messageId = 'item-1' } = {}) {
  const args = ['check', '--message', text, '--message-id', messageId, '--native', JSON.stringify(nat),
    '--self', JSON.stringify(self), '--peers', JSON.stringify(peers), '--seen', JSON.stringify(seen)];
  if (sent) args.push('--sent', JSON.stringify(sent));
  return run(...args);
}

test('help discloses every flag and each writer side effect', () => {
  const r = run('--help');
  expect(r.code).toBe(0);
  for (const word of ['make', 'check', 'advance', 'ledger-apply', '--kind', '--ask', '--re', '--from', '--to',
    '--stream', '--seq', '--refs', '--body', '--expects', '--message', '--message-id', '--native', '--self',
    '--peers', '--seen', '--sent', '--repo-root', '--run-dir', '--state-root', '--coord-thread-id',
    '--expected-sha256', '--init', '--event', 'msg-state.json', 'progress.md', '.lock', '.tmp', 'fsync', 'cleanup',
    '--policy', 'rotate', 'mergeMethod', 'autoMergeOnBaseOnly', 'namedReviewer', 'reviewerApi']) {
    expect(r.out).toContain(word);
  }
});

test('make reproduces the live U4 wire text byte for byte', () => {
  const r = make({ kind: 'notice', from: { threadId: CRD, tier: 0, role: 'coordinator' },
    to: { threadId: U4_TO, environmentId: ENV }, stream: 'u4-probe', seq: '1',
    body: 'U4 spike queued message probe. Reply U4-ACK only, no edits.' });
  expect(r.code, r.err).toBe(0);
  expect(r.out.wireText).toBe(U4_TEXT);
  expect(r.out.id).toBe(`${CRD}:u4-probe:1`);
  expect(term(r.out, 'schema')).toBe('pass');
});

test('make holds envelopes outside the MSG-1 schema', () => {
  const base = { kind: 'notice', from: { threadId: 'a', tier: 1, role: 'axstack-stream-driver' },
    to: { threadId: 'b', environmentId: ENV }, stream: 's1', seq: '1', body: 'x' };
  const bad = [
    { body: 'x'.repeat(601) }, { kind: 'request' }, { ask: 'info' }, { re: 'a:s1:1' },
    { kind: 'request', ask: 'approve' }, { stream: 'Bad_Stream' }, { stream: 'x'.repeat(23) }, { seq: '0' },
    { seq: '1.5' }, { expects: 'reply' }, { from: { threadId: 'a', tier: 2, role: 'axstack-author' } },
    { refs: [{ kind: 'url', value: 'x' }] }, { kind: 'launch' },
    { kind: 'notice', from: { threadId: 'a', tier: 0, role: 'driver' } },
  ];
  for (const change of bad) expect(make({ ...base, ...change }).code, JSON.stringify(change)).toBe(2);
  const request = make({ ...base, kind: 'request', ask: 'info', refs: [{ kind: 'pr', value: '12' }] });
  expect(request.code, request.err).toBe(0);
  expect(JSON.parse(request.out.wireText.slice(12)).expects).toBe('reply');
  expect(make({ ...base, kind: 'reply', re: 'b:s1:4' }).code).toBe(0);
});

test('check passes all eight terms on the live U4 readback using structured sender only', () => {
  const nat = native(U4_TEXT, { itemId: U4_ITEM, sender: CRD, self: U4_TO });
  const r = check(U4_TEXT, nat, { messageId: U4_ITEM });
  expect(r.code, JSON.stringify(r.out)).toBe(0);
  expect(r.out.terms.map((t) => [t.id, t.status])).toEqual([['schema', 'pass'], ['payload-match', 'pass'],
    ['sender-match', 'pass'], ['recipient-match', 'pass'], ['peer-known', 'pass'], ['tier-admissible', 'pass'],
    ['not-seen', 'pass'], ['reply-bound', 'n/a']]);
  expect(r.out.duplicate).toBe(false);
  // The body's text never authenticates: only native senderThreadId does.
  const noSender = native(U4_TEXT, { itemId: U4_ITEM, sender: undefined, self: U4_TO });
  delete noSender.items[0].senderThreadId;
  const unknown = check(U4_TEXT, noSender, { messageId: U4_ITEM });
  expect(unknown.code).toBe(2);
  expect(term(unknown.out, 'sender-match')).toBe('unknown');
  const forged = check(U4_TEXT, native(U4_TEXT, { itemId: U4_ITEM, sender: 'other-thread', self: U4_TO }), { messageId: U4_ITEM });
  expect(term(forged.out, 'sender-match')).toBe('fail');
});

test('check rejects incomplete, mismatched, misrouted and inadmissible messages', () => {
  const nat = (extra = {}, opts = {}) => native(U4_TEXT, { sender: CRD, self: U4_TO, extra, ...opts });
  expect(term(check(U4_TEXT, nat({ textTruncated: true })).out, 'payload-match')).toBe('fail');
  expect(term(check(U4_TEXT, nat({ nextTextOffset: 40 })).out, 'payload-match')).toBe('fail');
  expect(term(check(U4_TEXT, nat({ text: `${U4_TEXT}\nAXSTACK-MSG {}` })).out, 'payload-match')).toBe('fail');
  expect(term(check(U4_TEXT, nat({ type: 'assistant_message' })).out, 'payload-match')).toBe('fail');
  expect(term(check(U4_TEXT, nat(), { messageId: 'missing' }).out, 'payload-match')).toBe('unknown');
  const dupes = nat(); dupes.items.push({ ...dupes.items[0] });
  expect(term(check(U4_TEXT, dupes).out, 'payload-match')).toBe('fail');
  expect(term(check(U4_TEXT, nat({}, { env: 'other-env' })).out, 'recipient-match')).toBe('fail');
  expect(term(check(U4_TEXT, nat({ sourceThreadId: 'elsewhere' })).out, 'recipient-match')).toBe('fail');
  expect(term(check(U4_TEXT, nat(), { self: { ...u4Self, stream: 'other' } }).out, 'recipient-match')).toBe('fail');
  expect(term(check(U4_TEXT, nat(), { peers: {} }).out, 'peer-known')).toBe('fail');
  expect(term(check(U4_TEXT, nat(), { peers: { [CRD]: { ...u4Peers[CRD], relation: 'sibling' } } }).out, 'peer-known')).toBe('fail');
  for (const r of [check(U4_TEXT, nat({ textTruncated: true })), check(U4_TEXT, nat(), { peers: {} })]) expect(r.code).toBe(2);
});

test('MSG-2 tier table admits only data-only kinds per direction', () => {
  const A = 'driver-a', B = 'driver-b';
  const cases = [
    [0, 1, { kind: 'request', ask: 'pause' }, 'pass'], [0, 1, { kind: 'milestone' }, 'fail'],
    [1, 0, { kind: 'request', ask: 'pause' }, 'fail'], [1, 0, { kind: 'handback' }, 'pass'],
    [1, 0, { kind: 'blocker' }, 'pass'], [1, 1, { kind: 'milestone' }, 'fail'],
    [1, 1, { kind: 'request', ask: 'dependency' }, 'pass'], [1, 1, { kind: 'request', ask: 'reprioritize' }, 'fail'],
    [0, 0, { kind: 'notice' }, 'fail'],
    // POL-3: rotate flows Coordinator<->Driver only.
    [0, 1, { kind: 'request', ask: 'rotate' }, 'pass'], [1, 0, { kind: 'request', ask: 'rotate' }, 'pass'],
    [1, 1, { kind: 'request', ask: 'rotate' }, 'fail'],
  ];
  for (const [fromTier, selfTier, kind, status] of cases) {
    const role = fromTier === 0 ? 'coordinator' : 'axstack-stream-driver';
    const msg = make({ ...kind, from: { threadId: A, tier: fromTier, role }, to: { threadId: B, environmentId: ENV },
      stream: 's1', seq: '1', body: 'b' }).out.wireText;
    const relation = fromTier === 0 ? 'coordinator' : selfTier === 0 ? 'driver' : 'sibling';
    const r = check(msg, native(msg, { sender: A, self: B }), { self: { threadId: B, environmentId: ENV, tier: selfTier, stream: 's1' },
      peers: { [A]: { tier: fromTier, role, relation, stream: 's1' } } });
    expect(term(r.out, 'tier-admissible'), JSON.stringify([fromTier, selfTier, kind])).toBe(status);
  }
});

const A = 'thread-a', B = 'thread-b', C = 'thread-c';
function wire(fields) {
  const r = make({ to: { threadId: B, environmentId: ENV }, body: 'b', ...fields });
  if (r.code) throw Error(r.err || JSON.stringify(r.out));
  return r.out.wireText;
}

test('A->B->C: sibling 1->1 request passes and duplicate delivery is idempotent, alternate payload holds', () => {
  const ab = wire({ kind: 'notice', from: { threadId: A, tier: 0, role: 'coordinator' }, stream: 'sb', seq: '1',
    refs: [{ kind: 'thread', value: C }] });
  const bSelf = { threadId: B, environmentId: ENV, tier: 1, stream: 'sb' };
  expect(check(ab, native(ab, { sender: A, self: B }), { self: bSelf,
    peers: { [A]: { tier: 0, role: 'coordinator', relation: 'coordinator' } } }).code).toBe(0);
  const bc = make({ kind: 'request', ask: 'dependency', from: { threadId: B, tier: 1, role: 'axstack-stream-driver' },
    to: { threadId: C, environmentId: ENV }, stream: 'sc', seq: '1', body: 'need api' }).out.wireText;
  const cSelf = { threadId: C, environmentId: ENV, tier: 1, stream: 'sc' };
  const cPeers = { [B]: { tier: 1, role: 'axstack-stream-driver', relation: 'sibling', stream: 'sb' } };
  const first = check(bc, native(bc, { sender: B, self: C }), { self: cSelf, peers: cPeers });
  expect(first.code, JSON.stringify(first.out)).toBe(0);
  const seen = [{ senderThreadId: B, id: `${B}:sc:1`, payloadSha256: sha(bc) }];
  const dup = check(bc, native(bc, { sender: B, self: C }), { self: cSelf, peers: cPeers, seen });
  expect(dup.code).toBe(0);
  expect(dup.out.duplicate).toBe(true);
  const alt = check(bc, native(bc, { sender: B, self: C }), { self: cSelf, peers: cPeers,
    seen: [{ ...seen[0], payloadSha256: '0'.repeat(64) }] });
  expect(alt.code).toBe(2);
  expect(term(alt.out, 'not-seen')).toBe('fail');
});

test('reply binding: bound reply 0, duplicate 0, alternate 2, second distinct reply 2, no --sent unknown', () => {
  const req = `${A}:sb:1`;
  const reply = (seq, body = 'ok') => wire({ kind: 'reply', re: req, from: { threadId: B, tier: 1, role: 'axstack-stream-driver' },
    to: { threadId: A, environmentId: ENV }, stream: 'sb', seq: String(seq), body });
  const aSelf = { threadId: A, environmentId: ENV, tier: 0 };
  const peers = { [B]: { tier: 1, role: 'axstack-stream-driver', relation: 'driver', stream: 'sb' } };
  const sent = [{ id: req, toThreadId: B, stream: 'sb', expects: 'reply', fulfilledByReplyId: null }];
  const r1 = reply(2);
  const ok = check(r1, native(r1, { sender: B, self: A }), { self: aSelf, peers, sent });
  expect(ok.code, JSON.stringify(ok.out)).toBe(0);
  expect(term(ok.out, 'reply-bound')).toBe('pass');
  const bound = [{ ...sent[0], fulfilledByReplyId: `${B}:sb:2` }];
  const seen = [{ senderThreadId: B, id: `${B}:sb:2`, payloadSha256: sha(r1) }];
  const dup = check(r1, native(r1, { sender: B, self: A }), { self: aSelf, peers, sent: bound, seen });
  expect([dup.code, dup.out.duplicate]).toEqual([0, true]);
  const alt = reply(2, 'changed');
  expect(check(alt, native(alt, { sender: B, self: A }), { self: aSelf, peers, sent: bound, seen }).code).toBe(2);
  const second = reply(3);
  const twice = check(second, native(second, { sender: B, self: A }), { self: aSelf, peers, sent: bound, seen });
  expect([twice.code, term(twice.out, 'reply-bound')]).toEqual([2, 'fail']);
  const blind = check(r1, native(r1, { sender: B, self: A }), { self: aSelf, peers });
  expect([blind.code, term(blind.out, 'reply-bound')]).toEqual([2, 'unknown']);
  const notAsked = check(r1, native(r1, { sender: B, self: A }), { self: aSelf, peers, sent: [{ ...sent[0], expects: 'none' }] });
  expect(term(notAsked.out, 'reply-bound')).toBe('fail');
});

// ---- dirfd flock CAS store -------------------------------------------------------------
let storeN = 0;
function store() {
  const root = `${tmp}/state-${++storeN}`;
  mkdirSync(root, { mode: 0o700 });
  const dir = `${root}/axstack/coordinator-runs/crd-1`;
  return { root, dir, rt: ['--state-root', root, '--coord-thread-id', 'crd-1'],
    state: `${dir}/msg-state.json`, pm: `${dir}/progress.md` };
}
const digest = (path) => sha(readFileSync(path));
const actorArgs = (actor) => (actor ? ['--actor-thread-id', actor] : []);
function adv(s, event, { init = false, expected, actor } = {}) {
  const cas = init ? ['--init'] : ['--expected-sha256', expected ?? digest(s.state)];
  return run('advance', ...s.rt, ...cas, ...actorArgs(actor), '--event', JSON.stringify(event));
}
function led(s, event, { init = false, expected, actor } = {}) {
  const cas = init ? ['--init'] : ['--expected-sha256', expected ?? digest(s.pm)];
  return run('ledger-apply', ...s.rt, ...cas, ...actorArgs(actor), ...(event ? ['--event', JSON.stringify(event)] : []));
}
const readState = (s) => JSON.parse(readFileSync(s.state, 'utf8'));
const effectEvent = (s, eventId) => {
  const e = readState(s).pendingEffects.find((x) => x.eventId === eventId);
  return { eventId: e.eventId, stream: e.stream, effectSeq: e.effectSeq, rowSnapshot: e.rowSnapshot };
};
const SELF = { threadId: 'crd-1', environmentId: ENV, tier: 0 };
const D1 = 'driver-1';
function inbound(kind, seq, extra = {}, sender = D1, stream = 'alpha') {
  const text = wire({ kind, ...extra, from: { threadId: sender, tier: 1, role: 'axstack-stream-driver' },
    to: { threadId: 'crd-1', environmentId: ENV }, stream, seq: String(seq) });
  const itemId = `item-${sender}-${seq}-${kind}`;
  return { type: 'inbound', message: text, messageId: itemId, self: SELF,
    native: native(text, { itemId, sender, self: 'crd-1' }) };
}
const peer = (threadId = D1, stream = 'alpha') => ({ type: 'peer', threadId, tier: 1, role: 'axstack-stream-driver', relation: 'driver', stream });
const local = (id, row, stream = 'alpha') => ({ type: 'local', senderThreadId: 'crd-1', id, stream, row });
function boot() {
  const s = store();
  expect(adv(s, peer(), { init: true }).code).toBe(0);
  expect(led(s, null, { init: true }).code).toBe(0);
  return s;
}
function applyAndAck(s, eventId, actor) {
  const l = led(s, effectEvent(s, eventId), { actor });
  expect(l.code, JSON.stringify(l.out) + l.err).toBe(0);
  const a = adv(s, { type: 'ack', eventId }, { actor });
  expect(a.code, JSON.stringify(a.out) + a.err).toBe(0);
}

test('ledger-apply --init on an empty --state-root writes the pinned ledger skeleton with 0700 dirs', () => {
  const s = store();
  const r = led(s, null, { init: true });
  expect(r.code, r.err).toBe(0);
  const text = readFileSync(s.pm, 'utf8');
  expect(text.startsWith('# Coordinator run crd-1\n\n## Stream ledger\n| streamKey | grantGen |')).toBe(true);
  expect(text.trimEnd().endsWith('<!-- axstack-ledger-meta: {"appliedEventIds":[],"streamEffectSeq":{}} -->')).toBe(true);
  expect(r.out.sha256).toBe(digest(s.pm));
  for (const dir of [`${s.root}/axstack`, `${s.root}/axstack/coordinator-runs`, s.dir]) {
    expect(Bun.spawnSync(['stat', '-c', '%a', dir]).stdout.toString().trim()).toBe('700');
  }
  expect(readdirSync(s.dir).sort()).toEqual(['progress.md', 'progress.md.lock', 'streams.json.lock']);
  // Exists => hold, keeping rows.
  expect(led(s, null, { init: true }).code).toBe(2);
  expect(readFileSync(s.pm, 'utf8')).toBe(text);
});

test('competing --init and concurrent empty roots resolve 0/2, never 1', async () => {
  for (const sub of ['advance', 'ledger-apply']) {
    const s = store();
    const args = sub === 'advance' ? ['advance', ...s.rt, '--init', '--event', JSON.stringify(peer())]
      : ['ledger-apply', ...s.rt, '--init'];
    const codes = (await Promise.all(Array.from({ length: 6 }, () => runAsync(...args)))).sort();
    expect(codes).toEqual([0, 2, 2, 2, 2, 2]);
  }
});

test('accepted inbound stamps one pending effect; partial restart allows ledger-apply but not ack', () => {
  const s = boot();
  const m = inbound('milestone', 1);
  const r = adv(s, m);
  expect(r.code, JSON.stringify(r.out) + r.err).toBe(0);
  const st = readState(s);
  expect(st.seen).toEqual([{ senderThreadId: D1, id: `${D1}:alpha:1`, payloadSha256: sha(m.message), kind: 'milestone', stream: 'alpha' }]);
  expect(st.lastSenderSeq).toEqual({ [`${D1}:alpha`]: 1 });
  expect(st.pendingEffects).toEqual([{ effectSeq: 1, eventId: `${D1}:${D1}:alpha:1`, itemId: m.messageId,
    senderThreadId: D1, id: `${D1}:alpha:1`, kind: 'milestone', stream: 'alpha', applied: false,
    rowSnapshot: st.streamRows.alpha }]);
  expect(st.streamRows.alpha).toMatchObject({ streamKey: 'alpha', state: 'active', lastMessageId: `${D1}:alpha:1` });
  expect(st.nextEffectSeq).toBe(2);
  // Crash before the ledger: ack must wait for the projection.
  expect(adv(s, { type: 'ack', eventId: `${D1}:${D1}:alpha:1` }).code).toBe(2);
  applyAndAck(s, `${D1}:${D1}:alpha:1`);
  expect(readState(s).ackedEventIds).toEqual([`${D1}:${D1}:alpha:1`]);
  expect(readState(s).pendingEffects[0].applied).toBe(true);
  // Idempotent re-ack and duplicate redelivery are no-ops.
  const before = readFileSync(s.state, 'utf8');
  expect(adv(s, { type: 'ack', eventId: `${D1}:${D1}:alpha:1` }).code).toBe(0);
  const dup = adv(s, m);
  expect([dup.code, dup.out.duplicate]).toEqual([0, true]);
  expect(readFileSync(s.state, 'utf8')).toBe(before);
  expect(readFileSync(s.pm, 'utf8')).toContain(`| alpha |`);
});

test('inbound rechecks peers under lock: removed peer and alternate payload hold with zero writes', () => {
  const s = boot();
  const m = inbound('blocker', 1);
  expect(adv(s, { type: 'peer', threadId: D1, remove: true }).code).toBe(0);
  const before = readFileSync(s.state, 'utf8');
  expect(adv(s, m).code).toBe(2);
  expect(readFileSync(s.state, 'utf8')).toBe(before);
  expect(adv(s, peer()).code).toBe(0);
  expect(adv(s, m).code).toBe(0);
  const alt = inbound('blocker', 1, { body: 'changed' });
  expect(adv(s, alt).code).toBe(2);
});

test('rowSnapshot folds local and inbound fields; out-of-order effects apply stale-only and replay is a no-op', () => {
  const s = boot();
  expect(adv(s, local('link', { driverLink: 'https://t3/thread/driver-1', driverThreadId: D1 })).code).toBe(0);
  expect(adv(s, inbound('blocker', 1)).code).toBe(0);
  const st = readState(s);
  const [a, b] = st.pendingEffects;
  expect(b.rowSnapshot).toMatchObject({ driverLink: 'https://t3/thread/driver-1', state: 'blocked' });
  // B (effectSeq 2) lands first; A (1 <= 2) only appends its eventId.
  expect(led(s, effectEvent(s, b.eventId)).code).toBe(0);
  const stale = led(s, effectEvent(s, a.eventId));
  expect([stale.code, stale.out.staleEffect]).toEqual([0, true]);
  const pm = readFileSync(s.pm, 'utf8');
  expect(pm).toContain('blocked');
  const replay = led(s, effectEvent(s, a.eventId));
  expect([replay.code, replay.out.noop]).toEqual([0, true]);
  expect(readFileSync(s.pm, 'utf8')).toBe(pm);
  for (const id of [a.eventId, b.eventId]) expect(adv(s, { type: 'ack', eventId: id }).code).toBe(0);
});

test('reverse sender sequence: late bound reply logs seen+FBR without regressing the row', () => {
  const s = boot();
  const send = adv(s, { type: 'send', envelope: { kind: 'request', ask: 'info', from: { threadId: 'crd-1', tier: 0, role: 'coordinator' },
    to: { threadId: D1, environmentId: ENV }, stream: 'alpha', body: 'status?' } });
  expect(send.code, JSON.stringify(send.out) + send.err).toBe(0);
  const reqId = 'crd-1:alpha:1';
  expect(send.out.clientRequestId).toBe(reqId);
  expect(readState(s).pendingSends).toEqual([{ id: reqId, kind: 'request', wireText: send.out.wireText }]);
  expect(adv(s, { type: 'sent', id: reqId }).code).toBe(0);
  expect(readState(s).pendingSends).toEqual([]);
  expect(adv(s, inbound('milestone', 3)).code).toBe(0);
  const rowAt3 = readState(s).streamRows.alpha;
  const late = inbound('reply', 1, { re: reqId });
  const r = adv(s, late);
  expect([r.code, r.out.late]).toEqual([0, true]);
  const st = readState(s);
  expect(st.sent[0].fulfilledByReplyId).toBe(`${D1}:alpha:1`);
  expect(st.seen.map((x) => x.id)).toContain(`${D1}:alpha:1`);
  expect(st.streamRows.alpha).toEqual(rowAt3);
  expect(st.pendingEffects).toHaveLength(1);
  // Restart: replay of the late reply is a duplicate; a distinct second reply (seq 2) to the fulfilled request holds.
  expect(adv(s, late).out.duplicate).toBe(true);
  const before = readFileSync(s.state, 'utf8');
  const second = adv(s, inbound('reply', 2, { re: reqId, body: 'again' }));
  expect([second.code, term(second.out, 'reply-bound')]).toEqual([2, 'fail']);
  expect(readFileSync(s.state, 'utf8')).toBe(before);
  expect(readState(s).lastSenderSeq[`${D1}:alpha`]).toBe(3);
  expect(readState(s).streamRows.alpha).toEqual(rowAt3);
});

test('late non-replies log seen without regressing the row, sequence or effects, and replay as duplicates', () => {
  const s = boot();
  expect(adv(s, inbound('milestone', 3)).code).toBe(0);
  const rowAt3 = readState(s).streamRows.alpha;
  for (const late of [inbound('notice', 1), inbound('request', 2, { ask: 'info' })]) {
    const r = adv(s, late);
    expect([r.code, r.out.late], JSON.stringify(r.out)).toEqual([0, true]);
    const st = readState(s);
    const id = JSON.parse(late.message.slice(12)).id;
    expect(st.seen).toContainEqual({ senderThreadId: D1, id, payloadSha256: sha(late.message), kind: JSON.parse(late.message.slice(12)).kind, stream: 'alpha' });
    expect(st.streamRows.alpha).toEqual(rowAt3);
    expect(st.lastSenderSeq[`${D1}:alpha`]).toBe(3);
    expect(st.pendingEffects).toHaveLength(1);
    const replay = adv(s, late);
    expect([replay.code, replay.out.duplicate]).toEqual([0, true]);
  }
});

test('stale digest, crash mid/post rename, and a second row', () => {
  const s = boot();
  const old = digest(s.state);
  const m = inbound('milestone', 1);
  // Crash mid-rename: a foreign tmp remains and the target is unchanged; retry with the old digest wins and keeps it.
  const foreign = `${s.dir}/.msg-state.json.999999.0f0f.tmp`;
  writeFileSync(foreign, 'partial');
  expect(adv(s, m, { expected: old }).code).toBe(0);
  expect(existsSync(foreign)).toBe(true);
  // Crash post-rename: the caller retries the old digest and gets a hold, then re-reads and finds a duplicate.
  expect(adv(s, m, { expected: old }).code).toBe(2);
  expect(adv(s, m).out.duplicate).toBe(true);
  expect(adv(s, peer('driver-2', 'beta')).code).toBe(0);
  expect(adv(s, inbound('milestone', 1, {}, 'driver-2', 'beta')).code).toBe(0);
  applyAndAck(s, `${D1}:${D1}:alpha:1`);
  applyAndAck(s, 'driver-2:driver-2:beta:1');
  const pm = readFileSync(s.pm, 'utf8');
  expect(pm).toContain('| alpha |');
  expect(pm).toContain('| beta |');
  expect(readdirSync(s.dir).filter((n) => n.endsWith('.tmp'))).toEqual(['.msg-state.json.999999.0f0f.tmp']);
});

test('pending send survives a crash and is resent with the same clientRequestId', () => {
  const s = boot();
  const env = { kind: 'notice', from: { threadId: 'crd-1', tier: 0, role: 'coordinator' },
    to: { threadId: D1, environmentId: ENV }, stream: 'alpha', body: 'resume' };
  const r = adv(s, { type: 'send', envelope: env });
  expect(r.code).toBe(0);
  // Simulated crash after fsync: a fresh process reads the reserved wire text verbatim.
  const st = readState(s);
  expect(st.pendingSends[0]).toEqual({ id: 'crd-1:alpha:1', kind: 'notice', wireText: r.out.wireText });
  expect(st.sent[0]).toEqual({ id: 'crd-1:alpha:1', toThreadId: D1, stream: 'alpha', expects: 'none', fulfilledByReplyId: null });
  expect(st.nextSeq).toBe(2);
  expect(adv(s, { type: 'sent', id: 'crd-1:alpha:1' }).code).toBe(0);
  expect(adv(s, { type: 'sent', id: 'crd-1:alpha:1' }).code).toBe(0);
  expect(readState(s).sent).toHaveLength(1);
});

test('projection invariant holds divergent state/PM pairs with zero writes', () => {
  const s = boot();
  expect(adv(s, local('a1', { grantGen: 'g1' })).code).toBe(0);
  applyAndAck(s, 'crd-1:a1');
  const pmA1 = readFileSync(s.pm);
  const stateA1 = readFileSync(s.state);
  expect(adv(s, peer('driver-2', 'beta')).code).toBe(0);
  expect(adv(s, local('b2', { grantGen: 'g1' }, 'beta')).code).toBe(0);
  applyAndAck(s, 'crd-1:b2');
  const stateB2 = readFileSync(s.state);
  const pmB2 = readFileSync(s.pm);
  const held = (fn) => {
    const before = [readFileSync(s.state, 'utf8'), readFileSync(s.pm, 'utf8')];
    const r = fn();
    expect(r.code, JSON.stringify(r.out)).toBe(2);
    expect([readFileSync(s.state, 'utf8'), readFileSync(s.pm, 'utf8')]).toEqual(before);
  };
  // Restore an older PM beside acked B2.
  writeFileSync(s.pm, pmA1);
  held(() => adv(s, local('a3', { hold: 'x' })));
  held(() => led(s, null));
  // Missing PM with acked effects.
  rmSync(s.pm);
  const lost = readFileSync(s.state, 'utf8');
  expect(adv(s, local('a3', { hold: 'x' })).code).toBe(2);
  expect([readFileSync(s.state, 'utf8'), existsSync(s.pm)]).toEqual([lost, false]);
  writeFileSync(s.pm, pmB2);
  // Lost msg-state.json beside an applied PM: --init holds.
  rmSync(s.state);
  expect(adv(s, peer(), { init: true }).code).toBe(2);
  expect(existsSync(s.state)).toBe(false);
  // Older msg-state.json beside a newer PM.
  writeFileSync(s.state, stateA1);
  held(() => adv(s, local('a3', { hold: 'x' })));
  // Matched-prefix restore of both is undetectable without an external witness and proceeds.
  writeFileSync(s.pm, pmA1);
  expect(adv(s, local('a3', { hold: 'x' })).code).toBe(0);
  // Back to B2; tamper with rows and meta.
  writeFileSync(s.state, stateB2);
  writeFileSync(s.pm, pmB2);
  const text = pmB2.toString();
  writeFileSync(s.pm, text.replace('| alpha | g1 |', '| alpha | g9 |'));
  held(() => adv(s, local('a4', {})));
  writeFileSync(s.pm, text.replace('<!-- axstack-ledger-meta', '| gamma | g1 | | | | | | | | | | | | | |\n<!-- axstack-ledger-meta'));
  held(() => led(s, null));
  writeFileSync(s.pm, text.replace('"beta":2', '"beta":1'));
  held(() => adv(s, { type: 'ack', eventId: 'crd-1:b2' }));
  writeFileSync(s.pm, text.replace(/<!-- axstack-ledger-meta[^\n]*\n/, ''));
  held(() => adv(s, local('a4', {})));
  writeFileSync(s.pm, text.replace('"streamEffectSeq"', '"streamSeq"'));
  held(() => led(s, null));
});

test('PM ahead of acks proceeds; unissued, rolled-back and mismatched ledger events hold unchanged', () => {
  const s = boot();
  expect(adv(s, local('a1', { grantGen: 'g1' })).code).toBe(0);
  const beforeA1 = readFileSync(s.state);
  expect(led(s, effectEvent(s, 'crd-1:a1')).code).toBe(0);
  expect(adv(s, local('a2', { grantGen: 'g2' })).code).toBe(0);
  const ev2 = effectEvent(s, 'crd-1:a2');
  const pm = readFileSync(s.pm, 'utf8');
  expect(led(s, { ...ev2, rowSnapshot: { ...ev2.rowSnapshot, grantGen: 'g3' } }).code).toBe(2);
  expect(led(s, { ...ev2, effectSeq: 9 }).code).toBe(2);
  expect(led(s, { ...ev2, eventId: 'crd-1:zz' }).code).toBe(2);
  expect(readFileSync(s.pm, 'utf8')).toBe(pm);
  // Rolled-back state: the effect is no longer issued.
  const current = readFileSync(s.state);
  writeFileSync(s.state, beforeA1);
  expect(led(s, ev2).code).toBe(2);
  writeFileSync(s.state, current);
  // Unissued event on --init.
  const t = store();
  expect(adv(t, peer(), { init: true }).code).toBe(0);
  expect(led(t, ev2, { init: true }).code).toBe(2);
  expect(existsSync(t.pm)).toBe(false);
});

test('--repo-root auto-sections an existing run record and keeps its prose', () => {
  const repo = `${tmp}/repo-${++storeN}`;
  mkdirSync(repo);
  const git = (...a) => Bun.spawnSync(['git', '-C', repo, ...a], { env: scrubbed });
  git('init', '-qb', 'main');
  const runDir = `${repo}/.git/axstack/runs/20261201-x`;
  mkdirSync(runDir, { recursive: true });
  writeFileSync(`${runDir}/progress.md`, '# Run 20261201-x\n\nScope: demo\n');
  const s = { rt: ['--repo-root', repo, '--run-dir', '20261201-x'], state: `${runDir}/msg-state.json`, pm: `${runDir}/progress.md` };
  expect(adv(s, peer(), { init: true }).code).toBe(0);
  const empty = led(s, null);
  expect(empty.code, empty.err).toBe(0);
  const text = readFileSync(s.pm, 'utf8');
  expect(text.startsWith('# Run 20261201-x\n\nScope: demo\n')).toBe(true);
  expect(text).toContain('## Stream ledger');
  expect(adv(s, local('a1', { grantGen: 'g1' })).code).toBe(0);
  applyAndAck(s, 'crd-1:a1');
  // A subdirectory is not the top level.
  expect(run('advance', '--repo-root', `${repo}/.git`, '--run-dir', '20261201-x', '--init', '--event', '{}').code).not.toBe(0);
});

test('--state-root ledger without a section holds', () => {
  const s = store();
  mkdirSync(s.dir, { recursive: true });
  writeFileSync(s.pm, '# Coordinator run crd-1\n');
  expect(led(s, null).code).toBe(2);
  expect(adv(s, peer(), { init: true }).code).toBe(2);
});

test('bad roots and path segments hold before any filesystem operation', () => {
  const s = store();
  for (const id of ['..', '.', 'a/b', 'a\\b', '']) {
    const r = run('ledger-apply', '--state-root', s.root, '--coord-thread-id', id, '--init');
    expect(r.code, id).toBe(2);
  }
  expect(run('ledger-apply', '--state-root', 'relative/root', '--coord-thread-id', 'c', '--init').code).toBe(2);
  expect(run('ledger-apply', '--state-root', `${tmp}/missing-root`, '--coord-thread-id', 'c', '--init').code).toBe(2);
  expect(readdirSync(s.root)).toEqual([]);
  expect(run('ledger-apply', '--state-root', s.root, '--coord-thread-id', 'c').code).not.toBe(0);
  expect(run('advance', ...s.rt, '--init').code).toBe(1);
  expect(run('ledger-apply', ...s.rt, '--init', '--path', '/tmp/x').code).toBe(1);
});

test('symlinked, non-directory and FIFO targets hold without hanging or output writes', () => {
  const s = store();
  mkdirSync(`${s.root}/axstack`);
  mkdirSync(`${tmp}/elsewhere-${storeN}`);
  symlinkSync(`${tmp}/elsewhere-${storeN}`, `${s.root}/axstack/coordinator-runs`);
  expect(led(s, null, { init: true }).code).toBe(2);
  expect(readdirSync(`${tmp}/elsewhere-${storeN}`)).toEqual([]);
  const t = store();
  mkdirSync(`${t.root}/axstack`);
  writeFileSync(`${t.root}/axstack/coordinator-runs`, 'file');
  expect(led(t, null, { init: true }).code).toBe(2);
  const u = boot();
  rmSync(u.state);
  expect(Bun.spawnSync(['mkfifo', u.state]).exitCode).toBe(0);
  const started = Date.now();
  expect(adv(u, peer(), { init: true }).code).toBe(2);
  expect(led(u, null).code).toBe(2);
  expect(Date.now() - started).toBeLessThan(15000);
  const v = boot();
  rmSync(v.pm);
  symlinkSync(v.state, v.pm);
  expect(led(v, null, { expected: digest(v.state) }).code).toBe(2);
  const root = `${tmp}/rootlink-${storeN}`;
  symlinkSync(v.root, root);
  expect(run('ledger-apply', '--state-root', root, '--coord-thread-id', 'zz', '--init').code).toBe(2);
});

test('flock is exclusive across processes and SIGKILL frees it without unlinking the lock', async () => {
  const s = boot();
  const holder = `${tmp}/holder-${storeN}.js`;
  writeFileSync(holder, `import { walkAt, klock } from ${JSON.stringify(`${scripts}/fs-lock.js`)};
const dfd = walkAt(process.argv[2], ['axstack', 'coordinator-runs', 'crd-1'], false);
klock(dfd, 'msg-state.json.lock', () => { console.log('locked'); Bun.sleepSync(60000); });`);
  const child = Bun.spawn([process.execPath, '--no-env-file', holder, s.root], { cwd: tmp, stdout: 'pipe' });
  const reader = child.stdout.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('locked');
  const busy = adv(s, peer('driver-9', 'nine'));
  expect(busy.code).toBe(2);
  expect(JSON.stringify(busy.out)).toContain('busy');
  child.kill('SIGKILL');
  await child.exited;
  expect(adv(s, peer('driver-9', 'nine')).code).toBe(0);
  expect(readdirSync(s.dir)).toContain('msg-state.json.lock');
});

// ---- Round-1 review repairs ------------------------------------------------------------------
test('H1: trailing-slash, intermediate-symlink and non-canonical roots hold with no writes', () => {
  const s = store();
  const link = `${tmp}/root-link-${storeN}`;
  symlinkSync(s.root, link);
  const real = `${tmp}/real-${storeN}`;
  mkdirSync(`${real}/inner`, { recursive: true });
  const mid = `${tmp}/mid-link-${storeN}`;
  symlinkSync(real, mid);
  for (const root of [`${link}/`, `${link}//`, `${mid}/inner`, `${mid}/inner/`, `${s.root}/`, `${s.root}//`, `${s.root}/.`,
    `${real}/inner/..`, `${tmp}//state-${storeN}`]) {
    expect(run('ledger-apply', '--state-root', root, '--coord-thread-id', 'crd-1', '--init').code, root).toBe(2);
  }
  expect([readdirSync(s.root), readdirSync(`${real}/inner`)]).toEqual([[], []]);
});

test('H5: an absent or empty message id never selects a native item', () => {
  const nat = native(U4_TEXT, { sender: CRD, self: U4_TO });
  delete nat.items[0].itemId;
  const base = ['check', '--message', U4_TEXT, '--native', JSON.stringify(nat), '--self', JSON.stringify(u4Self),
    '--peers', JSON.stringify(u4Peers), '--seen', '[]'];
  for (const args of [base, [...base, '--message-id', '']]) {
    const r = run(...args);
    expect([r.code, term(r.out, 'payload-match')]).toEqual([2, 'unknown']);
  }
  const s = boot();
  const m = inbound('notice', 1);
  delete m.native.items[0].itemId;
  const before = readFileSync(s.state, 'utf8');
  for (const event of [{ ...m, messageId: undefined }, { ...m, messageId: '' }]) expect(adv(s, event).code).toBe(2);
  expect(readFileSync(s.state, 'utf8')).toBe(before);
});

test('H6: prototype-named streams and peers project, apply and ack end to end', () => {
  const s = boot();
  expect(adv(s, peer('driver-c', 'constructor')).code).toBe(0);
  expect(adv(s, local('k1', { grantGen: 'g1' }, 'constructor')).code).toBe(0);
  applyAndAck(s, 'crd-1:k1');
  expect(readFileSync(s.pm, 'utf8')).toContain('| constructor | g1 |');
  const m = inbound('blocker', 1, {}, 'driver-c', 'constructor');
  expect(adv(s, m).code).toBe(0);
  applyAndAck(s, `driver-c:driver-c:constructor:1`);
  expect(readState(s).streamRows.constructor).toMatchObject({ state: 'blocked', grantGen: 'g1' });
  expect(adv(s, { ...peer('__proto__', 'proto-x') }).code).toBe(0);
  expect(Object.keys(readState(s).peers)).toContain('__proto__');
  // An unknown peer named like a prototype member is never a known peer.
  const text = wire({ kind: 'notice', from: { threadId: 'constructor', tier: 1, role: 'axstack-stream-driver' },
    to: { threadId: 'crd-1', environmentId: ENV }, stream: 'alpha', seq: '1' });
  const r = check(text, native(text, { sender: 'constructor', self: 'crd-1' }), { self: SELF, peers: {} });
  expect([r.code, term(r.out, 'peer-known')]).toEqual([2, 'fail']);
});

test('M1: a seen reply is a duplicate only when its request is fulfilled by that reply', () => {
  const req = `${A}:sb:1`;
  const reply = wire({ kind: 'reply', re: req, from: { threadId: B, tier: 1, role: 'axstack-stream-driver' },
    to: { threadId: A, environmentId: ENV }, stream: 'sb', seq: '2' });
  const aSelf = { threadId: A, environmentId: ENV, tier: 0 };
  const peers = { [B]: { tier: 1, role: 'axstack-stream-driver', relation: 'driver', stream: 'sb' } };
  const seen = [{ senderThreadId: B, id: `${B}:sb:2`, payloadSha256: sha(reply) }];
  const open = [{ id: req, toThreadId: B, stream: 'sb', expects: 'reply', fulfilledByReplyId: null }];
  const r = check(reply, native(reply, { sender: B, self: A }), { self: aSelf, peers, sent: open, seen });
  expect([r.code, r.out.duplicate, term(r.out, 'reply-bound')]).toEqual([2, false, 'fail']);
  // Locked advance: a restored state with the reply seen but the request open holds with zero writes.
  const s = boot();
  const send = adv(s, { type: 'send', envelope: { kind: 'request', ask: 'info', from: { threadId: 'crd-1', tier: 0, role: 'coordinator' },
    to: { threadId: D1, environmentId: ENV }, stream: 'alpha', body: 'q' } });
  expect(send.code).toBe(0);
  const answer = inbound('reply', 1, { re: 'crd-1:alpha:1' });
  const st = readState(s);
  st.seen.push({ senderThreadId: D1, id: `${D1}:alpha:1`, payloadSha256: sha(answer.message) });
  writeFileSync(s.state, JSON.stringify(st));
  const before = readFileSync(s.state, 'utf8');
  expect(adv(s, answer).code).toBe(2);
  expect(readFileSync(s.state, 'utf8')).toBe(before);
});

test('M2: duplicate ledger events do not rewrite progress.md and real updates keep neighbouring Markdown', () => {
  const repo = `${tmp}/repo-m2-${++storeN}`;
  mkdirSync(repo);
  Bun.spawnSync(['git', '-C', repo, 'init', '-qb', 'main'], { env: scrubbed });
  const runDir = `${repo}/.git/axstack/runs/20261201-m2`;
  mkdirSync(runDir, { recursive: true });
  writeFileSync(`${runDir}/progress.md`, '# Run 20261201-m2\n\nScope: demo\n');
  const s = { rt: ['--repo-root', repo, '--run-dir', '20261201-m2'], state: `${runDir}/msg-state.json`, pm: `${runDir}/progress.md` };
  expect(adv(s, peer(), { init: true }).code).toBe(0);
  expect(led(s, null).code).toBe(0);
  writeFileSync(s.pm, `${readFileSync(s.pm, 'utf8')}\n\n\n## Notes\n\nkeep me\n\n## Later\n- item\n`);
  expect(adv(s, local('a1', { grantGen: 'g1' })).code).toBe(0);
  const ev = effectEvent(s, 'crd-1:a1');
  expect(led(s, ev).code).toBe(0);
  const text = readFileSync(s.pm, 'utf8');
  expect(text.startsWith('# Run 20261201-m2\n\nScope: demo\n\n## Stream ledger\n')).toBe(true);
  expect(text).toMatch(/-->\n\n\n\n## Notes\n\nkeep me\n\n## Later\n- item\n$/);
  expect(text).toContain('| alpha | g1 |');
  const digestBefore = digest(s.pm);
  const replay = led(s, ev);
  expect([replay.code, replay.out.noop, replay.out.sha256]).toEqual([0, true, digestBefore]);
  expect(replay.out.terms.map((t) => t.id)).not.toContain('write');
  expect(readFileSync(s.pm, 'utf8')).toBe(text);
});

test('M7: --help is a flag only in flag position, and an explicit null or false --event holds', () => {
  const r = make({ kind: 'notice', from: { threadId: 'a', tier: 1, role: 'axstack-stream-driver' },
    to: { threadId: 'b', environmentId: ENV }, stream: 's1', seq: '1', body: '--help' });
  expect(r.code, r.err).toBe(0);
  expect(JSON.parse(r.out.wireText.slice(12)).body).toBe('--help');
  expect(run('make', '--help').out).toContain('Usage:');
  const s = boot();
  const before = readFileSync(s.pm, 'utf8');
  for (const value of ['null', 'false', '[]']) {
    const l = run('ledger-apply', ...s.rt, '--expected-sha256', digest(s.pm), '--event', value);
    expect(l.code, value).toBe(2);
  }
  expect(readFileSync(s.pm, 'utf8')).toBe(before);
});

test('M8: malformed persisted msg-state.json holds both writers before any write', () => {
  const corrupt = [
    (st) => { st.sent.push(null); }, (st) => { st.seen.push({ senderThreadId: 'x' }); }, (st) => { st.pendingSends.push(7); },
    (st) => { st.peers.x = { tier: 5 }; }, (st) => { st.lastSenderSeq['x:s'] = -1; }, (st) => { st.streamRows.alpha = 'row'; },
    (st) => { st.pendingEffects.push({ ...st.pendingEffects[0], effectSeq: 0, eventId: 'z' }); },
    (st) => { st.pendingEffects.push({ ...st.pendingEffects[0] }); },
    (st) => { st.ackedEventIds.push(st.ackedEventIds[0], st.ackedEventIds[0]); },
  ];
  for (const mutate of corrupt) {
    const s = boot();
    expect(adv(s, local('a1', { grantGen: 'g1' })).code).toBe(0);
    applyAndAck(s, 'crd-1:a1');
    const st = readState(s);
    mutate(st);
    writeFileSync(s.state, JSON.stringify(st));
    const files = [readFileSync(s.state, 'utf8'), readFileSync(s.pm, 'utf8')];
    expect(adv(s, local('a2', {})).code, mutate.toString()).toBe(2);
    expect(led(s, null).code, mutate.toString()).toBe(2);
    rmSync(s.pm);
    expect(led(s, null, { init: true }).code, mutate.toString()).toBe(2);
    expect(existsSync(s.pm)).toBe(false);
    expect(readFileSync(s.state, 'utf8')).toBe(files[0]);
  }
}, 30_000);

// ---- Round-2 review repairs ------------------------------------------------------------------
test('M4: a creatable walk fsyncs child then parent at every step, even when the chain already exists', () => {
  const root = `${tmp}/durable-${++storeN}`;
  mkdirSync(`${root}/a/b`, { recursive: true });
  const fsyncs = [];
  const previous = fsLock.traceSyscalls?.((name, args) => {
    if (name === 'fsync') fsyncs.push(readlinkSync(`/proc/self/fd/${args[0]}`));
  });
  try {
    fsLock.closeFd(fsLock.walkAt(root, ['a', 'b'], true));
    expect(fsyncs).toEqual([`${root}/a`, root, `${root}/a/b`, `${root}/a`]);
    fsyncs.length = 0;
    fsLock.closeFd(fsLock.walkAt(root, ['a', 'b'], false));
    expect(fsyncs).toEqual([]);
  } finally {
    fsLock.traceSyscalls?.(previous ?? null);
  }
});

test('M8: one string-only stream predicate guards inputs, saved rows, effects and pending sends', () => {
  // Numeric 123 never becomes state.
  const s = store();
  const numeric = adv(s, { ...peer(), stream: 123 }, { init: true });
  expect(numeric.code).toBe(2);
  expect(existsSync(s.state)).toBe(false);
  expect(adv(s, local('n1', { grantGen: 'g1' }, 123), { init: true }).code).toBe(2);
  expect(existsSync(s.state)).toBe(false);
  // String "123" passes the full advance -> ledger-apply -> ack loop.
  const t = boot();
  expect(adv(t, local('s1', { grantGen: 'g1' }, '123')).code).toBe(0);
  applyAndAck(t, 'crd-1:s1');
  expect(readFileSync(t.pm, 'utf8')).toContain('| 123 | g1 |');
  // A restored effect whose rowSnapshot.streamKey disagrees with its stream holds ledger-apply --init with zero writes.
  const u = boot();
  expect(adv(u, local('r1', { grantGen: 'g1' })).code).toBe(0);
  const st = readState(u);
  st.pendingEffects[0].rowSnapshot.streamKey = 'other';
  writeFileSync(u.state, JSON.stringify(st));
  rmSync(u.pm);
  expect(led(u, null, { init: true }).code).toBe(2);
  expect(existsSync(u.pm)).toBe(false);
  const ev = { eventId: 'crd-1:r1', stream: 'alpha', effectSeq: 1, rowSnapshot: { ...st.pendingEffects[0].rowSnapshot } };
  expect(led(u, ev, { init: true }).code).toBe(2);
  expect(existsSync(u.pm)).toBe(false);
  // Saved rows must carry their own key; pending sends must hold a matching wire envelope.
  const corrupt = [
    (x) => { x.streamRows.alpha = { ...x.streamRows.alpha, streamKey: 'beta' }; },
    (x) => { x.pendingSends.push({ id: 'crd-1:alpha:9', kind: 'notice', wireText: 'AXSTACK-MSG {}' }); },
    (x) => { x.pendingSends.push({ id: 'crd-1:alpha:9', kind: 'launch', wireText: x.pendingSends[0]?.wireText ?? 'AXSTACK-MSG x' }); },
    (x) => { x.pendingSends.push({ ...x.pendingSends[0], id: 'crd-1:alpha:99' }); },
    (x) => { x.pendingEffects[0].stream = 7; },
  ];
  for (const mutate of corrupt) {
    const w = boot();
    expect(adv(w, local('c1', { grantGen: 'g1' })).code).toBe(0);
    expect(adv(w, { type: 'send', envelope: { kind: 'notice', from: { threadId: 'crd-1', tier: 0, role: 'coordinator' },
      to: { threadId: D1, environmentId: ENV }, stream: 'alpha', body: 'x' } }).code).toBe(0);
    const x = readState(w);
    mutate(x);
    writeFileSync(w.state, JSON.stringify(x));
    const before = readFileSync(w.state, 'utf8');
    expect(adv(w, local('c2', {})).code, mutate.toString()).toBe(2);
    expect(led(w, null).code, mutate.toString()).toBe(2);
    expect(readFileSync(w.state, 'utf8')).toBe(before);
  }
}, 30_000);

// ---- Round-3 class repairs: writer output must pass its own reader -------------------------
const CORPUS = [['ascii', 'x'], ['U+2028', 'a b'], ['U+2029', 'a b'], ['U+0085', 'a\u0085b'], ['CR', 'a\rb'], ['LF', 'a\nb'],
  ['tab', 'a\tb'], ['comment-close', 'a --> b'], ['pipe', 'a | b'], ['backslash', 'a\\'], ['backslash-pipe', 'a\\|b'],
  ['lone-surrogate', 'a\ud800b'], ['trailing-space', 'a '], ['leading-space', ' a'], ['NUL', 'a\u0000b'], ['BOM', '﻿a'],
  ['heading', '## Stream ledger'], ['colon', 'a:b:c'], ['emoji', '\u{1f600}']];

test('corpus chain: an accepted local event never turns into a hold on the next call', () => {
  const broken = [];
  for (const field of ['id', 'senderThreadId', 'row.displayTitle', 'row.hold']) {
    for (const [label, text] of CORPUS) {
      const s = store();
      expect(led(s, null, { init: true }).code).toBe(0);
      const ev = { type: 'local', senderThreadId: 'crd-1', id: 'e1', stream: 'alpha', row: { displayTitle: 'T' } };
      if (field.startsWith('row.')) ev.row[field.slice(4)] = text; else ev[field] = text;
      const first = adv(s, ev, { init: true });
      if (first.code !== 0) { expect(existsSync(s.state), `${field}/${label}`).toBe(false); continue; }
      const { eventId, stream, effectSeq, rowSnapshot } = first.out.effect;
      expect(eventId).toBe(`${ev.senderThreadId}:${ev.id}`);
      const chain = [led(s, { eventId, stream, effectSeq, rowSnapshot }), adv(s, { type: 'ack', eventId })];
      const pmBefore = readFileSync(s.pm, 'utf8');
      chain.push(led(s, { eventId, stream, effectSeq, rowSnapshot }));
      expect(readFileSync(s.pm, 'utf8')).toBe(pmBefore);
      chain.push(adv(s, { type: 'local', senderThreadId: 'crd-1', id: 'e2', stream: 'alpha', row: { state: 'active' } }));
      if (chain.some((r) => r.code !== 0)) broken.push(`${field}/${label}: ${chain.map((r) => r.code).join(',')}`);
      else expect(readState(s).ackedEventIds).toEqual([eventId]);
    }
  }
  expect(broken).toEqual([]);
}, 120000);

function reachable(after) {
  const s = store();
  const step = (label, r) => {
    expect(r.code, `${label} ${JSON.stringify(r.out)}`).toBe(0);
    after?.(s, label);
    return r;
  };
  const from = { threadId: 'crd-1', tier: 0, role: 'coordinator' };
  const to = { threadId: D1, environmentId: ENV };
  step('pm-init', led(s, null, { init: true }));
  step('peer', adv(s, peer(), { init: true }));
  const send = step('send', adv(s, { type: 'send', envelope: { kind: 'request', ask: 'info', from, to, stream: 'alpha', body: 'Status?' } }));
  const milestone = step('milestone', adv(s, inbound('milestone', 2)));
  step('milestone-apply', led(s, effectEvent(s, milestone.out.eventId)));
  step('milestone-ack', adv(s, { type: 'ack', eventId: milestone.out.eventId }));
  step('reply-before-delivery', adv(s, inbound('reply', 3, { re: send.out.id })));
  step('late-notice', adv(s, inbound('notice', 1)));
  step('sent', adv(s, { type: 'sent', id: send.out.id }));
  step('send-notice', adv(s, { type: 'send', envelope: { kind: 'notice', from, to, stream: 'alpha', body: 'fyi' } }));
  step('local', adv(s, local('e1', { displayTitle: 'T' }, 'beta')));
  step('peer-remove', adv(s, { type: 'peer', threadId: D1, remove: true }));
  step('peer-add', adv(s, { type: 'peer', threadId: 'sib', tier: 0, role: 'coordinator', relation: 'coordinator' }));
  return s;
}

test('reachable states: both writers accept every state the reducer produces', () => {
  reachable((s, label) => {
    const r = led(s, null);
    expect(r.code, `ledger-apply after ${label}: ${JSON.stringify(r.out)}`).toBe(0);
  });
}, 60000);

test('pending sends must agree with exactly one retained sent row; mismatches hold both writers with zero writes', () => {
  const variants = {
    absent: (x, i) => { x.sent.splice(i, 1); },
    'wrong id': (x, i) => { x.sent[i].id = `${x.sent[i].id}x`; },
    recipient: (x, i) => { x.sent[i].toThreadId = 'other'; },
    stream: (x, i) => { x.sent[i].stream = 'beta'; },
    expects: (x, i) => { x.sent[i].expects = x.sent[i].expects === 'reply' ? 'none' : 'reply'; },
    duplicate: (x, i) => { x.sent.push({ ...x.sent[i] }); },
  };
  for (const kind of ['request', 'notice']) {
    for (const [name, mutate] of Object.entries(variants)) {
      const s = boot();
      const envelope = { kind, ...(kind === 'request' ? { ask: 'info' } : {}), from: { threadId: 'crd-1', tier: 0, role: 'coordinator' },
        to: { threadId: D1, environmentId: ENV }, stream: 'alpha', body: 'b' };
      expect(adv(s, { type: 'send', envelope }).code).toBe(0);
      const x = readState(s);
      mutate(x, x.sent.findIndex((row) => row.id === x.pendingSends[0].id));
      writeFileSync(s.state, JSON.stringify(x));
      const files = [readFileSync(s.state, 'utf8'), readFileSync(s.pm, 'utf8')];
      expect(adv(s, local('z', {})).code, `${kind}/${name} advance`).toBe(2);
      expect(led(s, null).code, `${kind}/${name} ledger-apply`).toBe(2);
      expect([readFileSync(s.state, 'utf8'), readFileSync(s.pm, 'utf8')]).toEqual(files);
      rmSync(s.pm);
      expect(led(s, null, { init: true }).code, `${kind}/${name} ledger-apply --init`).toBe(2);
      expect(existsSync(s.pm)).toBe(false);
    }
  }
}, 30_000);

// Mutations a single file cannot witness, each with its reason; every other single-field change must hold.
const FREE = {
  'delete peers.sib': 'peers are independent configuration',
  'change peers.sib.tier': 'peers are independent configuration',
  'change peers.sib.role': 'peers are independent configuration',
  'delete seen.2': 'a late non-reply seen row has no effect or fulfilment witness (unmirrored tail, r35 MSG-3)',
  'change nextSeq': 'counters may move upward; reservations need seq < nextSeq',
  'change pendingEffects.0.itemId': 'itemId is opaque native text',
  'change pendingEffects.1.itemId': 'itemId is opaque native text',
  'delete pendingSends.0': 'identical to a sent event',
};
test('single-field mutation sweep of a reachable state holds both writers except the reasoned free list', () => {
  const ref = reachable();
  const base = readFileSync(ref.state, 'utf8');
  const pmBase = readFileSync(ref.pm, 'utf8');
  const mutations = [];
  const walk = (value, path) => {
    const parent = (s) => path.slice(0, -1).reduce((o, k) => o[k], s);
    const last = path.at(-1);
    const label = path.join('.');
    if (path.length) {
      mutations.push([`delete ${label}`, (s) => { const o = parent(s); Array.isArray(o) ? o.splice(last, 1) : delete o[last]; }]);
      if (Array.isArray(parent(JSON.parse(base)))) mutations.push([`duplicate ${label}`, (s) => { const o = parent(s); o.splice(last, 0, JSON.parse(JSON.stringify(o[last]))); }]);
    }
    if (Array.isArray(value)) value.forEach((v, i) => { walk(v, [...path, i]); });
    else if (value && typeof value === 'object') {
      for (const k of Object.keys(value)) walk(value[k], [...path, k]);
      mutations.push([`add-key ${label || '<root>'}`, (s) => { (path.length ? parent(s)[last] : s).zzz = 'x'; }]);
    } else {
      mutations.push([`change ${label}`, (s) => {
        const o = parent(s);
        o[last] = typeof value === 'string' ? `${value}x` : typeof value === 'number' ? value + 1 : typeof value === 'boolean' ? !value : 'x';
      }]);
    }
  };
  walk(JSON.parse(base), []);
  const admitted = [];
  for (const [label, mutate] of mutations) {
    const state = JSON.parse(base);
    mutate(state);
    writeFileSync(ref.pm, pmBase);
    writeFileSync(ref.state, `${JSON.stringify(state, null, 2)}\n`);
    const ledger = led(ref, null);
    const advance = adv(ref, peer('p9', 'gamma'));
    if (ledger.code !== 2 || advance.code !== 2) admitted.push(label);
  }
  expect(mutations.length).toBeGreaterThan(150);
  expect(admitted.filter((label) => !Object.hasOwn(FREE, label))).toEqual([]);
}, 180000);

// ---- Round-4 repairs: syscall results decide, absence needs a proven fd view, replies bind 1:1 ------
const withFaults = (faults, fn) => {
  const previous = fsLock.setTestFaults?.(faults);
  try { return fn(); } finally { fsLock.setTestFaults?.(previous ?? {}); }
};
const failWithErrno0 = (target) => ({ syscall: (name) => (name === target ? { result: -1, errno: 0 } : undefined) });

test('R4-H1: a negative syscall result fails even when its diagnostic errno reads 0', () => {
  const root = `${tmp}/errno0-${++storeN}`;
  mkdirSync(root);
  writeFileSync(`${root}/target.json`, 'old');
  const dfd = fsLock.walkAt(root, [], false);
  try {
    let calls = 0;
    withFaults(failWithErrno0('flock'), () => {
      expect(() => fsLock.klock(dfd, 'x.lock', () => { calls += 1; })).toThrow(/busy|flock/);
    });
    expect(calls).toBe(0);
    for (const target of ['fsync', 'renameat']) {
      withFaults(failWithErrno0(target), () => { expect(() => fsLock.replaceAt(dfd, 'target.json', 'new')).toThrow(); });
      expect(readFileSync(`${root}/target.json`, 'utf8')).toBe('old');
      expect(readdirSync(root).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    }
    withFaults(failWithErrno0('openat'), () => { expect(() => fsLock.readAt(dfd, 'target.json')).toThrow(); });
    withFaults(failWithErrno0('mkdirat'), () => { expect(() => fsLock.walkAt(root, ['fresh'], true)).toThrow(); });
    expect(existsSync(`${root}/fresh`)).toBe(false);
  } finally {
    fsLock.closeFd(dfd);
  }
});

test('R4-H1: absence is proven only through an fd view that is the same directory as the dirfd', () => {
  const root = `${tmp}/fdview-${++storeN}`;
  mkdirSync(root);
  writeFileSync(`${root}/present.json`, 'p');
  symlinkSync('present.json', `${root}/link`);
  const dfd = fsLock.walkAt(root, [], false);
  const decoy = `${tmp}/decoy-view-${storeN}`;
  mkdirSync(`${decoy}/${dfd}`, { recursive: true });
  try {
    for (const fdView of [`${tmp}/missing-view-${storeN}`, decoy]) {
      withFaults({ fdView }, () => {
        expect(() => fsLock.readAt(dfd, 'absent.json'), fdView).toThrow(/fd view/);
        expect(() => fsLock.statAt(dfd, 'link'), fdView).toThrow(/fd view/);
        expect(() => fsLock.listAt(dfd), fdView).toThrow(/fd view/);
        expect(() => fsLock.unlinkAt(dfd, 'absent.json'), fdView).toThrow(/fd view/);
        expect(() => fsLock.walkAt(root, ['newdir'], true), fdView).toThrow(/fd view/);
      });
      expect(existsSync(`${root}/newdir`)).toBe(false);
    }
    // Genuine absence and genuine symlinks still classify through the real view.
    expect(fsLock.readAt(dfd, 'absent.json')).toBe(null);
    expect(fsLock.statAt(dfd, 'link')).toBe('symlink');
    expect(fsLock.listAt(dfd)).toEqual(['link', 'present.json']);
  } finally {
    fsLock.closeFd(dfd);
  }
});

test('R4-H1: advance --init never initializes or replaces state when absence cannot be proven', () => {
  const runInit = (s) => {
    const out = [];
    const code = envelopeMain(['advance', ...s.rt, '--init', '--event', JSON.stringify(peer())],
      { stdout: (t) => out.push(t), stderr: (t) => out.push(t) });
    return { code, text: out.join('') };
  };
  const missing = { fdView: `${tmp}/missing-view-init-${++storeN}` };
  // Genuinely absent target: with no provable absence the writer holds and creates nothing.
  const s = store();
  mkdirSync(s.dir, { recursive: true });
  const absent = withFaults(missing, () => runInit(s));
  expect([absent.code, existsSync(s.state)], absent.text).toEqual([2, false]);
  // Existing symlinked or unreadable state is preserved byte for byte.
  const t = store();
  mkdirSync(t.dir, { recursive: true });
  writeFileSync(`${t.root}/precious.json`, '{"precious":1}');
  symlinkSync(`${t.root}/precious.json`, t.state);
  expect(withFaults(missing, () => runInit(t)).code).toBe(2);
  expect([readlinkSync(t.state), readFileSync(`${t.root}/precious.json`, 'utf8')]).toEqual([`${t.root}/precious.json`, '{"precious":1}']);
  const u = store();
  mkdirSync(u.dir, { recursive: true });
  writeFileSync(u.state, 'locked-bytes');
  chmodSync(u.state, 0o000);
  try {
    expect(withFaults(missing, () => runInit(u)).code).toBe(2);
  } finally { chmodSync(u.state, 0o600); }
  expect(readFileSync(u.state, 'utf8')).toBe('locked-bytes');
  // With the real view, genuine absence still initializes.
  expect(runInit(store()).code).toBe(0);
});

function replyFixture() {
  const s = boot();
  const from = { threadId: 'crd-1', tier: 0, role: 'coordinator' };
  const to = { threadId: D1, environmentId: ENV };
  const send = (envelope) => { const r = adv(s, { type: 'send', envelope: { from, to, stream: 'alpha', ...envelope } }); expect(r.code).toBe(0); return r.out.id; };
  const A = send({ kind: 'request', ask: 'info', body: 'a?' });
  const B = send({ kind: 'request', ask: 'info', body: 'b?' });
  const N = send({ kind: 'notice', body: 'fyi' });
  expect(adv(s, inbound('milestone', 1)).code).toBe(0);
  const replyA = inbound('reply', 2, { re: A });
  expect(adv(s, replyA).code).toBe(0);
  return { s, A, B, N, milestone: `${D1}:alpha:1`, replyAId: `${D1}:alpha:2`, replyA, replyB: inbound('reply', 3, { re: B }) };
}

test('M8: seen rows persist kind, stream and the reply target, including late replies', () => {
  const f = replyFixture();
  expect(readState(f.s).seen).toEqual([
    { senderThreadId: D1, id: f.milestone, payloadSha256: expect.any(String), kind: 'milestone', stream: 'alpha' },
    { senderThreadId: D1, id: f.replyAId, payloadSha256: sha(f.replyA.message), kind: 'reply', stream: 'alpha', re: f.A },
  ]);
  expect(adv(f.s, inbound('milestone', 5)).code).toBe(0);
  const late = adv(f.s, f.replyB);
  expect([late.code, late.out.late]).toEqual([0, true]);
  expect(readState(f.s).seen.at(-1)).toMatchObject({ kind: 'reply', stream: 'alpha', re: f.B });
  // check --seen stays 3-field compatible.
  const r = check(f.replyA.message, f.replyA.native, { self: SELF, peers: { [D1]: readState(f.s).peers[D1] }, messageId: f.replyA.messageId,
    seen: [{ senderThreadId: D1, id: f.replyAId, payloadSha256: sha(f.replyA.message) }],
    sent: readState(f.s).sent.map(({ id, toThreadId, stream, expects, fulfilledByReplyId }) => ({ id, toThreadId, stream, expects, fulfilledByReplyId })) });
  expect([r.code, r.out.duplicate]).toEqual([0, true]);
}, 30_000);

test('M8: restored reply bindings must be bidirectional and 1:1 under both writers', () => {
  const mutations = {
    'milestone assigned as fulfillment of B': (x, f) => { x.sent.find((r) => r.id === f.B).fulfilledByReplyId = f.milestone; },
    "A's reply assigned to B": (x, f) => { x.sent.find((r) => r.id === f.B).fulfilledByReplyId = f.replyAId; },
    "A's reply assigned to a notice": (x, f) => { x.sent.find((r) => r.id === f.N).fulfilledByReplyId = f.replyAId; },
    'fulfillment cleared for the seen reply to A': (x, f) => { x.sent.find((r) => r.id === f.A).fulfilledByReplyId = null; },
    'stream changed on delivered, fulfilled A': (x, f) => { x.sent.find((r) => r.id === f.A).stream = 'beta'; },
  };
  const held = (f, label) => {
    const files = [readFileSync(f.s.state, 'utf8'), readFileSync(f.s.pm, 'utf8')];
    expect(led(f.s, null).code, `${label} ledger-apply`).toBe(2);
    expect(adv(f.s, peer('p9', 'gamma')).code, `${label} advance`).toBe(2);
    expect([readFileSync(f.s.state, 'utf8'), readFileSync(f.s.pm, 'utf8')], label).toEqual(files);
  };
  for (const [label, mutate] of Object.entries(mutations)) {
    const f = replyFixture();
    if (label.startsWith('stream')) expect(adv(f.s, { type: 'sent', id: f.A }).code).toBe(0);
    const x = readState(f.s);
    mutate(x, f);
    writeFileSync(f.s.state, JSON.stringify(x));
    held(f, label);
  }
  // Reassignment sweep: every fulfillment pointed at every other seen id, every reply target at every other sent id.
  const base = replyFixture();
  const ref = readFileSync(base.s.state, 'utf8');
  const { seen, sent } = JSON.parse(ref);
  for (const row of sent) {
    for (const target of seen.map((x) => x.id).filter((id) => id !== row.fulfilledByReplyId)) {
      const x = JSON.parse(ref);
      x.sent.find((r) => r.id === row.id).fulfilledByReplyId = target;
      writeFileSync(base.s.state, JSON.stringify(x));
      held(base, `${row.id}.fulfilledByReplyId = ${target}`);
    }
  }
  for (const row of seen.filter((x) => x.kind === 'reply')) {
    for (const target of sent.map((x) => x.id).filter((id) => id !== row.re)) {
      const x = JSON.parse(ref);
      x.seen.find((r) => r.id === row.id).re = target;
      writeFileSync(base.s.state, JSON.stringify(x));
      held(base, `${row.id}.re = ${target}`);
    }
  }
  // Controls: the unmodified state accepts B's genuine reply and recognizes A's replay as a duplicate.
  writeFileSync(base.s.state, ref);
  expect(adv(base.s, base.replyA).out.duplicate).toBe(true);
  expect(adv(base.s, base.replyB).code).toBe(0);
  // Legacy 3-field seen rows are held, never rewritten.
  const legacy = replyFixture();
  const old = readState(legacy.s);
  old.seen = old.seen.map(({ senderThreadId, id, payloadSha256 }) => ({ senderThreadId, id, payloadSha256 }));
  writeFileSync(legacy.s.state, JSON.stringify(old));
  held(legacy, 'legacy seen rows');
}, 120_000);

// ---- Round-5 repairs: strict seen-row schema, canonical sequences, seen-only rows below a backed high-water ----
function lateReplyFixture() {
  const s = boot();
  const send = adv(s, { type: 'send', envelope: { kind: 'request', ask: 'info', from: { threadId: 'crd-1', tier: 0, role: 'coordinator' },
    to: { threadId: D1, environmentId: ENV }, stream: 'alpha', body: 'q?' } });
  expect(send.code).toBe(0);
  expect(adv(s, { type: 'sent', id: send.out.id }).code).toBe(0);
  const milestone = inbound('milestone', 5);
  expect(adv(s, milestone).code).toBe(0);
  const late = inbound('reply', 3, { re: send.out.id });
  const r = adv(s, late);
  expect([r.code, r.out.late]).toEqual([0, true]);
  return { s, request: send.out.id, milestone, late, milestoneId: `${D1}:alpha:5`, lateId: `${D1}:alpha:3` };
}
function heldUnchanged(s, label) {
  const files = [readFileSync(s.state, 'utf8'), readFileSync(s.pm, 'utf8')];
  expect(led(s, null).code, `${label} ledger-apply`).toBe(2);
  expect(adv(s, peer('p9', 'gamma')).code, `${label} advance`).toBe(2);
  expect([readFileSync(s.state, 'utf8'), readFileSync(s.pm, 'utf8')], label).toEqual(files);
}

test('M8: a non-reply seen row may not carry an re key of any value', () => {
  for (const value of [null, '', 42, false, {}, [], 'crd-1:alpha:1']) {
    const f = lateReplyFixture();
    const x = readState(f.s);
    x.seen.find((row) => row.id === f.milestoneId).re = value;
    writeFileSync(f.s.state, JSON.stringify(x));
    heldUnchanged(f.s, `milestone re=${JSON.stringify(value)}`);
  }
  // A reply row needs an own, non-empty string re.
  for (const value of [null, '', 42]) {
    const f = lateReplyFixture();
    const x = readState(f.s);
    x.seen.find((row) => row.id === f.lateId).re = value;
    writeFileSync(f.s.state, JSON.stringify(x));
    heldUnchanged(f.s, `reply re=${JSON.stringify(value)}`);
  }
}, 30_000);

test('M8: every seen row sequence is a canonical safe positive integer, seen-only rows included', () => {
  for (const seq of ['9007199254740992', '03', '0', '-3', '3.0', '1e3', 'x']) {
    const f = lateReplyFixture();
    const x = readState(f.s);
    const id = `${D1}:alpha:${seq}`;
    x.seen.find((row) => row.id === f.lateId).id = id;
    x.sent.find((row) => row.id === f.request).fulfilledByReplyId = id;
    writeFileSync(f.s.state, JSON.stringify(x));
    heldUnchanged(f.s, `late reply seq ${seq}`);
  }
}, 30_000);

test('M8: a seen-only row must sit below a high-water backed by an inbound effect from the same sender and stream', () => {
  const restore = (keep) => {
    const f = lateReplyFixture();
    const x = readState(f.s);
    // Restored pre-inbound state: no inbound effect, no high-water, no projected row.
    x.pendingEffects = [];
    x.lastSenderSeq = {};
    x.streamRows = {};
    x.seen = x.seen.filter((row) => keep.includes(row.id));
    if (!keep.includes(f.lateId)) x.sent.find((row) => row.id === f.request).fulfilledByReplyId = null;
    writeFileSync(f.s.state, JSON.stringify(x));
    return f;
  };
  const f = lateReplyFixture();
  heldUnchanged(restore([f.lateId]).s, 'seen late reply + fulfillment, no high-water');
  heldUnchanged(restore([f.milestoneId]).s, 'seen milestone, no effect');
  heldUnchanged(restore([f.milestoneId, f.lateId]).s, 'both seen rows, no effects');
  // A seen-only row at or above the backed high-water is not late either.
  const g = lateReplyFixture();
  const x = readState(g.s);
  const id = `${D1}:alpha:7`;
  x.seen.find((row) => row.id === g.lateId).id = id;
  x.sent.find((row) => row.id === g.request).fulfilledByReplyId = id;
  writeFileSync(g.s.state, JSON.stringify(x));
  heldUnchanged(g.s, 'seen-only reply above the high-water');
}, 60_000);

test('M8 controls: genuine late reply, duplicate replay and 3-field check --seen still pass', () => {
  const f = lateReplyFixture();
  expect(led(f.s, null).code).toBe(0);
  const replay = adv(f.s, f.late);
  expect([replay.code, replay.out.duplicate]).toEqual([0, true]);
  expect(adv(f.s, f.milestone).out.duplicate).toBe(true);
  expect(adv(f.s, inbound('milestone', 6)).code).toBe(0);
  const st = readState(f.s);
  const r = check(f.late.message, f.late.native, { self: SELF, peers: { [D1]: st.peers[D1] }, messageId: f.late.messageId,
    seen: [{ senderThreadId: D1, id: f.lateId, payloadSha256: sha(f.late.message) }],
    sent: st.sent.map(({ id, toThreadId, stream, expects, fulfilledByReplyId }) => ({ id, toThreadId, stream, expects, fulfilledByReplyId })) });
  expect([r.code, r.out.duplicate]).toEqual([0, true]);
}, 30_000);

// ---- Round-6 repair: seen rows are checked in their stored append order ----------------------------------
// The reducer decides lateness at arrival: an inbound effect is minted only for seq above the running high-water,
// and only a message at or below it is appended to seen without an effect. A later effect cannot excuse an
// earlier row whose effect is missing.
function chronologyFixture(firstKind) {
  const s = boot();
  let request = null;
  if (firstKind === 'reply') {
    const send = adv(s, { type: 'send', envelope: { kind: 'request', ask: 'info', from: { threadId: 'crd-1', tier: 0, role: 'coordinator' },
      to: { threadId: D1, environmentId: ENV }, stream: 'alpha', body: 'q?' } });
    expect(send.code).toBe(0);
    request = send.out.id;
  }
  const early = inbound(firstKind, 3, firstKind === 'reply' ? { re: request } : {});
  const first = adv(s, early);
  expect([first.code, first.out.effect?.id]).toEqual([0, `${D1}:alpha:3`]);
  const later = adv(s, inbound('milestone', 5));
  expect(later.code).toBe(0);
  applyAndAck(s, later.out.eventId);
  return { s, early, earlyEventId: first.out.eventId, request };
}

test('M8: a later effect never excuses an earlier seen row whose effect was stripped ([3, 5] restores)', () => {
  for (const kind of ['reply', 'blocker']) {
    const f = chronologyFixture(kind);
    const x = readState(f.s);
    x.pendingEffects = x.pendingEffects.filter((e) => e.eventId !== f.earlyEventId);
    writeFileSync(f.s.state, JSON.stringify(x));
    if (kind === 'reply') expect(x.sent[0].fulfilledByReplyId).toBe(`${D1}:alpha:3`);
    expect(x.seen.map((row) => row.id)).toEqual([`${D1}:alpha:3`, `${D1}:alpha:5`]);
    heldUnchanged(f.s, `[3, 5] ${kind} with its seq-3 effect stripped`);
    // Genuine replay of the stripped message holds too, never a silent duplicate.
    const files = [readFileSync(f.s.state, 'utf8'), readFileSync(f.s.pm, 'utf8')];
    expect(adv(f.s, f.early).code, `${kind} replay`).toBe(2);
    expect([readFileSync(f.s.state, 'utf8'), readFileSync(f.s.pm, 'utf8')]).toEqual(files);
  }
}, 30_000);

test('M8: effect-bearing seen rows must ascend in append order ([5, 3] effects hold)', () => {
  const f = chronologyFixture('blocker');
  const x = readState(f.s);
  x.seen.reverse();
  writeFileSync(f.s.state, JSON.stringify(x));
  heldUnchanged(f.s, 'effects appended out of sequence order');
}, 30_000);

test('M8 controls: genuine [3, 5] and [5, 3] histories pass both writers', () => {
  for (const kind of ['reply', 'blocker']) {
    const f = chronologyFixture(kind);
    expect(led(f.s, null).code, kind).toBe(0);
    expect(adv(f.s, f.early).out.duplicate, kind).toBe(true);
    applyAndAck(f.s, f.earlyEventId);
  }
  const late = lateReplyFixture();
  expect(late.s && led(late.s, null).code).toBe(0);
  expect(adv(late.s, late.late).out.duplicate).toBe(true);
}, 30_000);

// ---- Round-7 repair: effect ordinals are append-only and agree with seen arrival -------------------------
// The reducer allocates effectSeq 1, 2, ... by appending, never removes an effect, and appends an inbound effect
// together with its seen row. A restored state whose ordinals or snapshots contradict that history holds.
function ordinalFixture({ interleave = false } = {}) {
  const s = boot();
  const early = inbound('blocker', 3);
  expect(adv(s, early).code).toBe(0);
  if (interleave) expect(adv(s, local('mid', { hold: 'local' })).code).toBe(0);
  expect(adv(s, inbound('milestone', 5)).code).toBe(0);
  return { s, early, earlyEventId: `${D1}:${D1}:alpha:3`, laterEventId: `${D1}:${D1}:alpha:5` };
}
function restoreHeld(f, label, mutate) {
  const x = readState(f.s);
  mutate(x);
  writeFileSync(f.s.state, JSON.stringify(x));
  heldUnchanged(f.s, label);
  return x;
}

test('M8: a missing interior effect ordinal holds both writers and the original replay ([5, 3] seen, ordinal 2 only)', () => {
  const f = chronologyFixture('blocker');
  const x = restoreHeld(f, 'interior ordinal 1 missing', (st) => {
    st.seen.reverse();
    st.pendingEffects = st.pendingEffects.filter((e) => e.eventId !== f.earlyEventId);
  });
  expect([x.seen.map((row) => row.id), x.pendingEffects.map((e) => e.effectSeq), x.nextEffectSeq])
    .toEqual([[`${D1}:alpha:5`, `${D1}:alpha:3`], [2], 3]);
  const files = [readFileSync(f.s.state, 'utf8'), readFileSync(f.s.pm, 'utf8')];
  expect(adv(f.s, f.early).code, 'replay of the stripped blocker').toBe(2);
  expect([readFileSync(f.s.state, 'utf8'), readFileSync(f.s.pm, 'utf8')]).toEqual(files);
}, 30_000);

test('M8: inbound effect ordinals that contradict seen arrival hold ([3, 5] seen with ordinals [2, 1])', () => {
  for (const reorder of [false, true]) {
    const f = ordinalFixture();
    const x = restoreHeld(f, `swapped ordinals, array reordered=${reorder}`, (st) => {
      const [a, b] = st.pendingEffects;
      [a.effectSeq, b.effectSeq] = [b.effectSeq, a.effectSeq];
      st.streamRows.alpha = a.rowSnapshot;
      if (reorder) st.pendingEffects.reverse();
    });
    expect(x.seen.map((row) => row.id)).toEqual([`${D1}:alpha:3`, `${D1}:alpha:5`]);
    expect(x.pendingEffects.find((e) => e.eventId === f.earlyEventId).effectSeq).toBe(2);
  }
}, 30_000);

test('M8: a reordered pendingEffects array or a nextEffectSeq gap holds both writers', () => {
  for (const interleave of [false, true]) {
    restoreHeld(ordinalFixture({ interleave }), `reordered pendingEffects, local=${interleave}`, (st) => { st.pendingEffects.reverse(); });
    restoreHeld(ordinalFixture({ interleave }), `nextEffectSeq gap, local=${interleave}`, (st) => { st.nextEffectSeq += 1; });
  }
  const f = chronologyFixture('blocker');
  restoreHeld(f, 'nextEffectSeq gap after apply and ack', (st) => { st.nextEffectSeq = st.pendingEffects.length + 3; });
}, 60_000);

test('M8: each rowSnapshot extends the previous snapshot of its stream in ordinal order', () => {
  restoreHeld(ordinalFixture(), 'swapped inbound rowSnapshots', (st) => {
    const [a, b] = st.pendingEffects;
    [a.rowSnapshot, b.rowSnapshot] = [b.rowSnapshot, a.rowSnapshot];
    st.streamRows.alpha = b.rowSnapshot;
  });
  restoreHeld(ordinalFixture({ interleave: true }), 'local rowSnapshot drops a column', (st) => {
    delete st.pendingEffects[1].rowSnapshot.state;
  });
}, 30_000);

test('M8 controls: interleaved local effects and out-of-order ledger-apply keep the newest row', () => {
  for (const interleave of [false, true]) {
    const f = ordinalFixture({ interleave });
    const st = readState(f.s);
    expect(st.pendingEffects.map((e) => e.effectSeq)).toEqual(interleave ? [1, 2, 3] : [1, 2]);
    expect(led(f.s, null).code).toBe(0);
    applyAndAck(f.s, f.laterEventId);
    if (interleave) applyAndAck(f.s, 'crd-1:mid');
    const stale = led(f.s, effectEvent(f.s, f.earlyEventId));
    expect([stale.code, stale.out.staleEffect]).toEqual([0, true]);
    expect(adv(f.s, { type: 'ack', eventId: f.earlyEventId }).code).toBe(0);
    const pm = readFileSync(f.s.pm, 'utf8');
    expect(pm).toContain('| active |');
    expect(pm).not.toContain('blocked');
    expect(adv(f.s, f.early).out.duplicate).toBe(true);
    expect(adv(f.s, inbound('milestone', 6)).code).toBe(0);
    expect(readState(f.s).nextEffectSeq).toBe(interleave ? 5 : 4);
  }
}, 30_000);

// ---- B1: stream policy (POL-1, POL-2) and the rotate ask (POL-3) --------------------------------
const POLICY = { mergeMethod: 'squash', autoMergeOnBaseOnly: true, namedReviewer: null, reviewerApi: 'rest' };
const CRD0 = { threadId: 'crd-1', tier: 0, role: 'coordinator' };
const toD1 = { threadId: D1, environmentId: ENV };
const d1Self = { threadId: D1, environmentId: ENV, tier: 1, stream: 'alpha' };
const crdPeers = { 'crd-1': { tier: 0, role: 'coordinator', relation: 'coordinator' } };
const policyNotice = (policy, extra = {}) => make({ kind: 'notice', from: CRD0, to: toD1, stream: 'alpha', seq: '1', body: 'policy', policy, ...extra });
const policyWire = (policy = POLICY) => {
  const r = policyNotice(policy);
  if (r.code) throw Error(JSON.stringify(r.out) + r.err);
  return r.out.wireText;
};

test('POL-1: make accepts only the exact 4-key policy with valid values', () => {
  const ok = [POLICY, { ...POLICY, mergeMethod: 'merge', autoMergeOnBaseOnly: false, reviewerApi: 'graphql' },
    { ...POLICY, namedReviewer: 'octo-cat' }, { ...POLICY, namedReviewer: 'a'.repeat(39) }, { ...POLICY, namedReviewer: 'A1-b2-C3' }];
  for (const p of ok) expect(policyNotice(p).code, JSON.stringify(p)).toBe(0);
  const { reviewerApi: _drop, ...missing } = POLICY;
  const bad = [{ ...POLICY, extra: 1 }, missing, { ...POLICY, mergeMethod: 'rebase' }, { ...POLICY, namedReviewer: 'org/team' },
    { ...POLICY, namedReviewer: '--flag' }, { ...POLICY, namedReviewer: '-lead' }, { ...POLICY, namedReviewer: 'trail-' },
    { ...POLICY, namedReviewer: 'dou--ble' }, { ...POLICY, namedReviewer: 'a'.repeat(40) }, { ...POLICY, namedReviewer: '' },
    { ...POLICY, namedReviewer: 7 }, { ...POLICY, autoMergeOnBaseOnly: 'true' }, { ...POLICY, reviewerApi: 'soap' }, null, []];
  for (const p of bad) {
    const r = policyNotice(p);
    expect(r.code, JSON.stringify(p)).toBe(2);
    expect(term(r.out, 'schema')).toBe('fail');
  }
});

test('POL-2: make writes policy in canonical key order and only on a tier 0 notice', () => {
  const shuffled = { reviewerApi: 'rest', namedReviewer: 'octo-cat', autoMergeOnBaseOnly: true, mergeMethod: 'squash' };
  const r = policyNotice(shuffled);
  expect(r.code, r.err).toBe(0);
  expect(r.out.wireText).toBe('AXSTACK-MSG {"v":1,"id":"crd-1:alpha:1","kind":"notice","from":{"threadId":"crd-1","tier":0,"role":"coordinator"},'
    + `"to":{"threadId":"driver-1","environmentId":"${ENV}"},"stream":"alpha","seq":1,"refs":[],"body":"policy","expects":"none",`
    + '"policy":{"mergeMethod":"squash","autoMergeOnBaseOnly":true,"namedReviewer":"octo-cat","reviewerApi":"rest"}}');
  for (const extra of [{ kind: 'request', ask: 'info' }, { kind: 'reply', re: 'driver-1:alpha:1' },
    { from: { threadId: 'driver-1', tier: 1, role: 'axstack-stream-driver' } }]) {
    expect(policyNotice(POLICY, extra).code, JSON.stringify(extra)).toBe(2);
  }
});

test('POL-2: check authenticates the policy bytes and admits policy only on 0->1', () => {
  const w = policyWire();
  const ok = check(w, native(w, { sender: 'crd-1', self: D1 }), { self: d1Self, peers: crdPeers });
  expect(ok.code, JSON.stringify(ok.out)).toBe(0);
  expect(term(ok.out, 'tier-admissible')).toBe('pass');
  // Tampering only the policy breaks payload-match against the authentic native text, either way round.
  const tampered = w.replace('"mergeMethod":"squash"', '"mergeMethod":"merge"');
  expect(tampered).not.toBe(w);
  for (const [message, text] of [[tampered, w], [w, tampered]]) {
    const r = check(message, native(text, { sender: 'crd-1', self: D1 }), { self: d1Self, peers: crdPeers });
    expect([r.code, term(r.out, 'payload-match')]).toEqual([2, 'fail']);
  }
  // A policy key on 1->0 or 1->1 never passes, even hand-built in canonical order.
  const drv = { threadId: 'driver-2', tier: 1, role: 'axstack-stream-driver' };
  for (const [selfId, selfTier, relation] of [['crd-1', 0, 'driver'], [D1, 1, 'sibling']]) {
    const base = make({ kind: 'notice', from: drv, to: { threadId: selfId, environmentId: ENV }, stream: 'alpha', seq: '1', body: 'policy' });
    const forged = `AXSTACK-MSG ${JSON.stringify({ ...JSON.parse(base.out.wireText.slice(12)), policy: POLICY })}`;
    const r = check(forged, native(forged, { sender: drv.threadId, self: selfId }), {
      self: { threadId: selfId, environmentId: ENV, tier: selfTier, stream: 'alpha' },
      peers: { [drv.threadId]: { tier: 1, role: drv.role, relation, stream: 'alpha' } } });
    expect(r.code, `${selfTier}`).toBe(2);
    expect(term(r.out, 'tier-admissible')).not.toBe('pass');
  }
});

test('POL-2: advance send reserves a policy notice verbatim; invalid policies hold with zero writes', () => {
  const s = boot();
  const sendPolicy = (policy, kind = { kind: 'notice' }) => adv(s, { type: 'send',
    envelope: { ...kind, from: CRD0, to: toD1, stream: 'alpha', body: 'policy', policy } });
  const r = sendPolicy(POLICY);
  expect(r.code, JSON.stringify(r.out)).toBe(0);
  expect(r.out.wireText).toBe(policyWire());
  expect(readState(s).pendingSends[0].wireText).toBe(policyWire());
  const before = readFileSync(s.state, 'utf8');
  for (const policy of [{ ...POLICY, mergeMethod: 'rebase' }, { ...POLICY, namedReviewer: 'org/team' }, { ...POLICY, x: 1 }]) {
    expect(sendPolicy(policy).code, JSON.stringify(policy)).toBe(2);
  }
  expect(sendPolicy(POLICY, { kind: 'request', ask: 'info' }).code).toBe(2);
  expect(readFileSync(s.state, 'utf8')).toBe(before);
  // The Coordinator's own sends never set a policy; with none applied the file keeps the base-helper key set.
  expect(Object.keys(readState(s))).not.toContain('policy');
  expect(Object.keys(readState(s))).not.toContain('policySeq');
});

// Written by the v0.97.0 helper (peer, send request, inbound milestone): no policy key.
const V097_STATE = {"peers":{"driver-1":{"tier":1,"role":"axstack-stream-driver","relation":"driver","stream":"alpha"}},"seen":[{"senderThreadId":"driver-1","id":"driver-1:alpha:2","payloadSha256":"dbcf0a3267dda47c268348ce9bc74615885ad23fe7ff06b2af218d6dcfa9b530","kind":"milestone","stream":"alpha"}],"sent":[{"id":"crd-1:alpha:1","toThreadId":"driver-1","stream":"alpha","expects":"reply","fulfilledByReplyId":null}],"streamRows":{"alpha":{"streamKey":"alpha","lastMessageId":"driver-1:alpha:2","state":"active"}},"lastSenderSeq":{"driver-1:alpha":2},"nextEffectSeq":2,"ackedEventIds":[],"pendingEffects":[{"effectSeq":1,"eventId":"driver-1:driver-1:alpha:2","itemId":"item-m2","senderThreadId":"driver-1","id":"driver-1:alpha:2","kind":"milestone","stream":"alpha","applied":false,"rowSnapshot":{"streamKey":"alpha","lastMessageId":"driver-1:alpha:2","state":"active"}}],"nextSeq":2,"pendingSends":[{"id":"crd-1:alpha:1","kind":"request","wireText":"AXSTACK-MSG {\"v\":1,\"id\":\"crd-1:alpha:1\",\"kind\":\"request\",\"ask\":\"info\",\"from\":{\"threadId\":\"crd-1\",\"tier\":0,\"role\":\"coordinator\"},\"to\":{\"threadId\":\"driver-1\",\"environmentId\":\"84d5d408-3cc1-4d32-8cea-51fde55203dc\"},\"stream\":\"alpha\",\"seq\":1,\"refs\":[],\"body\":\"Status?\",\"expects\":\"reply\"}"}]};
const V097_SHA = '03f2030f41fb956e02c14231c292ad5d2708c5719960c9ce0b54126bf158b2b0';

test('POL-2: a v0.97.0 msg-state.json without policy decodes and advances; a persisted policy must be valid', () => {
  const s = store();
  expect(led(s, null, { init: true }).code).toBe(0);
  const bytes = `${JSON.stringify(V097_STATE, null, 2)}\n`;
  expect(sha(bytes)).toBe(V097_SHA);
  writeFileSync(s.state, bytes);
  expect(led(s, null).code).toBe(0);
  const sent = adv(s, { type: 'sent', id: 'crd-1:alpha:1' });
  expect(sent.code, JSON.stringify(sent.out)).toBe(0);
  const st = readState(s);
  // No policy applied: the rewrite keeps exactly the v0.97.0/v0.98.0 key set, so a rollback helper still reads it.
  expect(Object.keys(st)).toEqual(Object.keys(V097_STATE));
  expect(st.pendingSends).toEqual([]);
  expect(st.seen).toEqual(V097_STATE.seen);
  const send = adv(s, { type: 'send', envelope: { kind: 'notice', from: CRD0, to: toD1, stream: 'alpha', body: 'p', policy: POLICY } });
  expect([send.code, send.out.id]).toEqual([0, 'crd-1:alpha:2']);
  const bad = [{ ...POLICY, mergeMethod: 'rebase' }, { ...POLICY, extra: 1 }, 'squash', { ...POLICY, namedReviewer: 'org/team' }]
    .map((policy) => ({ policy, policySeq: 2 }));
  // policy and policySeq travel together, and policySeq names a seen notice's sequence.
  bad.push({ policy: POLICY }, { policySeq: 2 }, { policy: null, policySeq: 2 }, { policy: POLICY, policySeq: 0 },
    { policy: POLICY, policySeq: 7 }, { policy: POLICY, policySeq: '2' });
  for (const extra of bad) {
    writeFileSync(s.state, `${JSON.stringify({ ...V097_STATE, ...extra }, null, 2)}\n`);
    const files = readFileSync(s.state, 'utf8');
    expect(adv(s, peer('p9', 'gamma')).code, JSON.stringify(extra)).toBe(2);
    expect(led(s, null).code, JSON.stringify(extra)).toBe(2);
    expect(readFileSync(s.state, 'utf8')).toBe(files);
  }
  const notice = { ...V097_STATE.seen[0], kind: 'notice' };
  const withPolicy = { ...V097_STATE, seen: [notice], pendingEffects: [{ ...V097_STATE.pendingEffects[0], kind: 'notice' }],
    streamRows: { alpha: { streamKey: 'alpha', lastMessageId: 'driver-1:alpha:2' } }, policy: POLICY, policySeq: 2 };
  withPolicy.pendingEffects[0].rowSnapshot = withPolicy.streamRows.alpha;
  writeFileSync(s.state, `${JSON.stringify(withPolicy, null, 2)}\n`);
  const ok = adv(s, peer('p9', 'gamma'));
  expect(ok.code, JSON.stringify(ok.out)).toBe(0);
  expect([readState(s).policy, readState(s).policySeq]).toEqual([POLICY, 2]);
});

test('POL-2: a rotated Coordinator continues nextSeq; its policy supersedes C1 and a delayed C1 notice is ignored', () => {
  const C1 = 'crd-1', C2 = 'crd-2';
  const P1b = { ...POLICY, namedReviewer: 'octo-cat' }, P2 = { ...POLICY, mergeMethod: 'merge', reviewerApi: 'graphql' };
  const cs = boot();
  const send = (from, policy) => {
    const r = adv(cs, { type: 'send', envelope: { kind: 'notice', from: { threadId: from, tier: 0, role: 'coordinator' }, to: toD1,
      stream: 'alpha', body: 'policy', policy } });
    expect(r.code, JSON.stringify(r.out)).toBe(0);
    return r.out;
  };
  const c1a = send(C1, POLICY), c1b = send(C1, P1b), c2 = send(C2, P2);
  expect([c1a.id, c1b.id, c2.id]).toEqual([`${C1}:alpha:1`, `${C1}:alpha:2`, `${C2}:alpha:3`]);
  const cst = readState(cs);
  expect(cst.nextSeq).toBe(4);
  expect(cst.pendingSends.map((p) => p.id)).toEqual([c1a.id, c1b.id, c2.id]);
  expect(cst.sent.map((x) => x.id)).toEqual([c1a.id, c1b.id, c2.id]);
  const coordinator = (threadId) => ({ type: 'peer', threadId, tier: 0, role: 'coordinator', relation: 'coordinator' });
  const ds = store();
  expect(adv(ds, coordinator(C1), { init: true }).code).toBe(0);
  expect(adv(ds, coordinator(C2)).code).toBe(0);
  const deliver = (out, sender) => adv(ds, { type: 'inbound', message: out.wireText, messageId: `item-${out.id}`, self: d1Self,
    native: native(out.wireText, { itemId: `item-${out.id}`, sender, self: D1 }) });
  expect(deliver(c1b, C1).code).toBe(0);
  expect(readState(ds).policy).toEqual(P1b);
  const fresh = deliver(c2, C2);
  expect([fresh.code, fresh.out.late]).toEqual([0, undefined]);
  expect(readState(ds).policy).toEqual(P2);
  expect(readState(ds).lastSenderSeq).toEqual({ [`${C1}:alpha`]: 2, [`${C2}:alpha`]: 3 });
  const late = deliver(c1a, C1);
  expect([late.code, late.out.late]).toEqual([0, true]);
  expect(readState(ds).policy).toEqual(P2);
  expect(readState(ds).policySeq).toBe(3);
  // Takeover overlap: C1 is still enrolled and its seq 2 is new for C1, but C2's seq 3 already set the policy.
  const ds2 = store();
  expect(adv(ds2, coordinator(C1), { init: true }).code).toBe(0);
  expect(adv(ds2, coordinator(C2)).code).toBe(0);
  const deliver2 = (out, sender) => adv(ds2, { type: 'inbound', message: out.wireText, messageId: `item-${out.id}`, self: d1Self,
    native: native(out.wireText, { itemId: `item-${out.id}`, sender, self: D1 }) });
  expect(deliver2(c2, C2).code).toBe(0);
  const overlap = deliver2(c1b, C1);
  expect([overlap.code, overlap.out.late]).toEqual([0, undefined]);
  expect([readState(ds2).policy, readState(ds2).policySeq]).toEqual([P2, 3]);
  expect(readState(ds2).lastSenderSeq).toEqual({ [`${C1}:alpha`]: 2, [`${C2}:alpha`]: 3 });
  // A plain 0->1 notice carries no policy and never clears the stored one.
  const plain = make({ kind: 'notice', from: { threadId: C2, tier: 0, role: 'coordinator' }, to: toD1, stream: 'alpha', seq: '4', body: 'fyi' }).out;
  expect(deliver(plain, C2).code).toBe(0);
  expect(readState(ds).policy).toEqual(P2);
  // Once C1 is retired as a peer, a further C1 policy notice holds with zero writes.
  expect(adv(ds, { type: 'peer', threadId: C1, remove: true }).code).toBe(0);
  const stale = make({ kind: 'notice', from: { threadId: C1, tier: 0, role: 'coordinator' }, to: toD1, stream: 'alpha', seq: '9',
    body: 'policy', policy: POLICY }).out;
  const before = readFileSync(ds.state, 'utf8');
  const held = deliver(stale, C1);
  expect([held.code, term(held.out, 'peer-known')]).toEqual([2, 'fail']);
  expect(readFileSync(ds.state, 'utf8')).toBe(before);
  expect(readState(ds).policy).toEqual(P2);
  expect(readState(cs).pendingSends).toHaveLength(3);
}, 30_000);

test('POL-3: make and advance send accept the rotate ask', () => {
  const r = make({ kind: 'request', ask: 'rotate', from: CRD0, to: toD1, stream: 'alpha', seq: '1', body: 'rotate now' });
  expect(r.code, JSON.stringify(r.out)).toBe(0);
  expect(r.out.envelope.ask).toBe('rotate');
  const s = boot();
  const send = adv(s, { type: 'send', envelope: { kind: 'request', ask: 'rotate', from: CRD0, to: toD1, stream: 'alpha', body: 'rotate now' } });
  expect([send.code, readState(s).sent[0].expects]).toEqual([0, 'reply']);
});

test('R2: self.tier must be the number 0 or 1; a string tier never admits another stream or marks it seen', () => {
  const w = make({ kind: 'notice', from: CRD0, to: toD1, stream: 'beta', seq: '1', body: 'policy', policy: POLICY }).out.wireText;
  const nat = native(w, { sender: 'crd-1', self: D1 });
  for (const tier of ['1', '0', 2, null]) {
    const self = { ...d1Self, tier };
    const r = check(w, nat, { self, peers: crdPeers });
    expect([r.code, term(r.out, 'recipient-match')], JSON.stringify(tier)).toEqual([2, 'fail']);
  }
  const s = store();
  expect(adv(s, { type: 'peer', threadId: 'crd-1', tier: 0, role: 'coordinator', relation: 'coordinator' }, { init: true }).code).toBe(0);
  const before = readFileSync(s.state, 'utf8');
  const held = adv(s, { type: 'inbound', message: w, messageId: 'item-1', native: nat, self: { ...d1Self, tier: '1' } });
  expect([held.code, term(held.out, 'recipient-match')]).toEqual([2, 'fail']);
  expect(readFileSync(s.state, 'utf8')).toBe(before);
  expect(readState(s).seen).toEqual([]);
});

test('R3: a non-primitive self.tier fails recipient-match as a term, never a crash', () => {
  const w = policyWire();
  const nat = native(w, { sender: 'crd-1', self: D1 });
  const self = { ...d1Self, tier: { toString: null } };
  const r = check(w, nat, { self, peers: crdPeers });
  expect([r.code, term(r.out, 'recipient-match')], r.err).toEqual([2, 'fail']);
  const s = store();
  expect(adv(s, { type: 'peer', threadId: 'crd-1', tier: 0, role: 'coordinator', relation: 'coordinator' }, { init: true }).code).toBe(0);
  const before = readFileSync(s.state, 'utf8');
  const held = adv(s, { type: 'inbound', message: w, messageId: 'item-1', native: nat, self });
  expect([held.code, term(held.out, 'recipient-match')], held.err).toEqual([2, 'fail']);
  expect(readFileSync(s.state, 'utf8')).toBe(before);
});

test('R3: an explicit policy null without policySeq reads as absent and the next write drops it', () => {
  const s = store();
  expect(led(s, null, { init: true }).code).toBe(0);
  writeFileSync(s.state, `${JSON.stringify({ ...V097_STATE, policy: null }, null, 2)}\n`);
  expect(led(s, null).code).toBe(0);
  const r = adv(s, { type: 'sent', id: 'crd-1:alpha:1' });
  expect(r.code, JSON.stringify(r.out)).toBe(0);
  expect(Object.keys(readState(s))).toEqual(Object.keys(V097_STATE));
});

// ---- B2: Coordinator streams.json, locked all-writer fence and stream-health ------------------
const OWNER = 'crd-1';
const streamsPath = (s) => `${s.dir}/streams.json`;
function sapply(s, actor, event, { init = false, expected } = {}) {
  const cas = init ? ['--init'] : ['--expected-sha256', expected ?? digest(streamsPath(s))];
  return run('streams-apply', ...s.rt, ...cas, '--actor-thread-id', actor, '--event', JSON.stringify(event));
}
const readStreams = (s) => JSON.parse(readFileSync(streamsPath(s), 'utf8'));
const ok = (r) => expect(r.code, JSON.stringify(r.out) + r.err).toBe(0);
const heldAs = (r, id) => {
  expect(r.code, JSON.stringify(r.out) + r.err).toBe(2);
  expect(r.out.terms.at(-1).id, JSON.stringify(r.out)).toBe(id);
};
const entry = (over = {}) => ({ specRef: 'docs/specs/alpha.md@4e91bcd4',
  grant: { kind: 'standing', citation: 'user grant 2026-12-07', backlog: 'wallet-track' }, driverThreadId: D1,
  environmentId: 'env-a', projectId: 'proj-a', host: 'iobox', repositoryId: 'Acme/Widget', workspaceStrategy: 'worktree',
  checkoutPath: '/w/alpha', authorCheckoutPaths: [], repoWide: false, paths: ['src/alpha'], sharedPaths: [], branches: ['feat/alpha'],
  prs: [], issues: [], baseRef: 'main', stackedOn: null, claim: { claimId: 'claim-alpha', generation: 1, state: 'active' },
  wakeScheduleId: null, intake: 'open', status: 'running', ...over });
const upsert = (streamKey, over = {}, extra = {}) => ({ type: 'upsert', streamKey, entry: entry(over), ...extra });
function coord(event = { type: 'init', environmentId: ENV }) {
  const s = store();
  ok(sapply(s, OWNER, event, { init: true }));
  return s;
}
function lockHolder(s, lock) {
  const holder = `${tmp}/holder-${++storeN}.js`;
  writeFileSync(holder, `import { walkAt, klock } from ${JSON.stringify(`${scripts}/fs-lock.js`)};
const dfd = walkAt(process.argv[2], ['axstack', 'coordinator-runs', 'crd-1'], true);
klock(dfd, ${JSON.stringify(lock)}, () => { console.log('locked'); Bun.sleepSync(60000); });`);
  const child = Bun.spawn([process.execPath, '--no-env-file', holder, s.root], { cwd: tmp, stdout: 'pipe' });
  return { child, ready: child.stdout.getReader().read() };
}

test('B2 help discloses streams-apply, stream-health, the actor fence, lock order and every event', () => {
  const r = run('--help');
  expect(r.code).toBe(0);
  for (const word of ['streams-apply', 'stream-health', '--actor-thread-id', 'streams.json', 'streams.json.lock',
    'streams.json.lock before', 'peer-retired', '--role', '--thread-read', '--pr-rounds', '--stream-status', 'init', 'upsert',
    'migration-complete', 'close-intake', 'reserve-rotation', 'pendingLaunch', 'prepare-rotation', 'cancel-driver-rotation', 'rotate-driver', 'remove', 'policy',
    'rotate-offer', 'rotate-accept', 'rotate-cancel', 'importLegacy', 'settlementReceipt', 'runCount', 'itemCount']) {
    expect(r.out, word).toContain(word);
  }
  expect(run('streams-apply', '--help').code).toBe(0);
  expect(run('stream-health', '--help').code).toBe(0);
});

test('STR-1: --init in coordinator-runs mode writes owner, empty streams and derives migrationComplete', () => {
  const s = coord();
  const doc = readStreams(s);
  expect(doc).toEqual({ version: 1, owner: { threadId: OWNER, environmentId: ENV }, ownerHistory: [], pendingRotation: null,
    cancelledOwnerRotations: [], migrationComplete: true, streams: {}, retiredStreams: [] });
  expect(readdirSync(s.dir).sort()).toEqual(['streams.json', 'streams.json.lock']);
  // Exists => hold; stale digest => hold; both leave bytes unchanged.
  const before = readFileSync(streamsPath(s), 'utf8');
  heldAs(sapply(s, OWNER, { type: 'init', environmentId: ENV }, { init: true }), 'digest');
  heldAs(sapply(s, OWNER, upsert('alpha'), { expected: '0'.repeat(64) }), 'digest');
  expect(readFileSync(streamsPath(s), 'utf8')).toBe(before);
  // Only {type:"init",environmentId,policy?} initializes.
  for (const bad of [{ type: 'init' }, { type: 'upsert', environmentId: ENV }, { type: 'init', environmentId: ENV, extra: 1 },
    { type: 'init', environmentId: ENV, policy: { mergeMethod: 'rebase' } }]) {
    heldAs(sapply(store(), OWNER, bad, { init: true }), 'event');
  }
  const withPolicy = coord({ type: 'init', environmentId: ENV, policy: POLICY });
  expect(readStreams(withPolicy).policy).toEqual(POLICY);
  // An explicit null policy is absent on disk, matching msg-state.json.
  expect(Object.keys(readStreams(coord({ type: 'init', environmentId: ENV, policy: null })))).not.toContain('policy');
});

test('STR-1: --init derives migrationComplete false after a crash between advance and ledger-apply', () => {
  const s = boot();
  ok(adv(s, inbound('milestone', 1)));
  // Crash: the effect is stamped in msg-state.json but never projected into progress.md.
  ok(sapply(s, OWNER, { type: 'init', environmentId: ENV }, { init: true }));
  expect(readStreams(s).migrationComplete).toBe(false);
  // A projected but unsettled ledger row also keeps migration open.
  const t = boot();
  ok(adv(t, local('a1', { state: 'active' })));
  applyAndAck(t, 'crd-1:a1');
  ok(sapply(t, OWNER, { type: 'init', environmentId: ENV }, { init: true }));
  expect(readStreams(t).migrationComplete).toBe(false);
  // Only settled rows and no pending effects complete it.
  const u = boot();
  ok(adv(u, local('a1', { state: 'settled' })));
  applyAndAck(u, 'crd-1:a1');
  ok(sapply(u, OWNER, { type: 'init', environmentId: ENV }, { init: true }));
  expect(readStreams(u).migrationComplete).toBe(true);
});

test('STR-1: --init in repo runs/ mode reads the run progress.md and msg-state.json', () => {
  const repo = `${tmp}/repo-${++storeN}`;
  mkdirSync(repo);
  Bun.spawnSync(['git', '-C', repo, 'init', '-qb', 'main'], { env: scrubbed });
  const runDir = `${repo}/.git/axstack/runs/20261207-coord`;
  const s = { dir: runDir, rt: ['--repo-root', repo, '--run-dir', '20261207-coord'], state: `${runDir}/msg-state.json`, pm: `${runDir}/progress.md` };
  ok(adv(s, peer(), { init: true }));
  ok(led(s, null, { init: true }));
  ok(adv(s, local('a1', { state: 'blocked' })));
  applyAndAck(s, 'crd-1:a1');
  ok(sapply(s, OWNER, { type: 'init', environmentId: ENV }, { init: true }));
  expect(readStreams(s).migrationComplete).toBe(false);
  expect(readdirSync(runDir)).toContain('streams.json');
  const fresh = `${repo}/.git/axstack/runs/20261207-fresh`;
  ok(sapply({ dir: fresh, rt: ['--repo-root', repo, '--run-dir', '20261207-fresh'] }, OWNER, { type: 'init', environmentId: ENV }, { init: true }));
  expect(JSON.parse(readFileSync(`${fresh}/streams.json`, 'utf8')).migrationComplete).toBe(true);
});

test('STR-3: once streams.json exists, advance and ledger-apply need the owner actor; a Driver RT stays optional', () => {
  const s = coord();
  heldAs(adv(s, peer(), { init: true }), 'actor');
  heldAs(adv(s, peer(), { init: true, actor: 'crd-9' }), 'actor');
  expect(existsSync(s.state)).toBe(false);
  ok(adv(s, peer(), { init: true, actor: OWNER }));
  heldAs(led(s, null, { init: true }), 'actor');
  ok(led(s, null, { init: true, actor: OWNER }));
  // Without streams.json the actor flag is optional and the fence term is n/a.
  const d = store();
  const r = adv(d, peer(), { init: true, actor: 'driver-1' });
  ok(r);
  expect(term(r.out, 'streams')).toBe('n/a');
  ok(adv(d, peer('driver-2', 'beta')));
  expect(run('advance', ...d.rt, '--expected-sha256', digest(d.state), '--actor-thread-id', '', '--event', '{}').code).toBe(1);
});

test('STR-3: a corrupt streams.json holds every writer and never bypasses the fence', () => {
  const s = coord();
  ok(adv(s, peer(), { init: true, actor: OWNER }));
  const state = readFileSync(s.state, 'utf8');
  for (const bad of ['{', '[]', JSON.stringify({ ...readStreams(s), owner: { threadId: { toString: null } } }),
    JSON.stringify({ ...readStreams(s), extra: true }), JSON.stringify({ ...readStreams(s), version: 2 })]) {
    writeFileSync(streamsPath(s), bad);
    heldAs(adv(s, peer('driver-2', 'beta'), { actor: OWNER }), 'streams');
    heldAs(adv(s, peer('driver-2', 'beta')), 'streams');
    heldAs(sapply(s, OWNER, upsert('alpha')), 'streams');
    expect(readFileSync(s.state, 'utf8')).toBe(state);
  }
});

test('STR-3: advance acquires streams.json.lock before testing for streams.json, then <target>.lock', async () => {
  const s = store();
  const { child, ready } = lockHolder(s, 'streams.json.lock');
  expect(new TextDecoder().decode((await ready).value)).toContain('locked');
  // streams.json is absent, yet both writers wait on its lock rather than racing a concurrent --init.
  const busy = adv(s, peer(), { init: true });
  expect(busy.code).toBe(2);
  expect(JSON.stringify(busy.out)).toContain('streams.json.lock busy');
  expect(JSON.stringify(led(s, null, { init: true }).out)).toContain('streams.json.lock busy');
  expect(JSON.stringify(sapply(s, OWNER, { type: 'init', environmentId: ENV }, { init: true }).out)).toContain('streams.json.lock busy');
  expect(existsSync(s.state) || existsSync(s.pm) || existsSync(streamsPath(s))).toBe(false);
  child.kill('SIGKILL');
  await child.exited;
  // streams-apply takes only streams.json.lock, so a held target lock never blocks it.
  const t = store();
  const target = lockHolder(t, 'msg-state.json.lock');
  await target.ready;
  ok(sapply(t, OWNER, { type: 'init', environmentId: ENV }, { init: true }));
  target.child.kill('SIGKILL');
  await target.child.exited;
});

test('STR-3: racing advance --init and streams-apply --init serialize under streams.json.lock', async () => {
  for (let i = 0; i < 4; i++) {
    const s = store();
    const [a, c] = await Promise.all([
      runAsync('advance', ...s.rt, '--init', '--event', JSON.stringify(peer())),
      runAsync('streams-apply', ...s.rt, '--init', '--actor-thread-id', OWNER, '--event', JSON.stringify({ type: 'init', environmentId: ENV }))]);
    expect([a, c].every((code) => code === 0 || code === 2)).toBe(true);
    // Whichever wrote first, the next actor-less advance is fenced exactly when streams.json exists.
    if (existsSync(s.state)) {
      const next = adv(s, peer('driver-2', 'beta'));
      expect(next.code).toBe(existsSync(streamsPath(s)) ? 2 : 0);
    }
  }
});

const BETA = { specRef: 'docs/specs/beta.md@4e91bcd4', driverThreadId: 'driver-2', checkoutPath: '/w/beta', paths: ['src/beta'],
  branches: ['feat/beta'], claim: { claimId: 'claim-beta', generation: 1, state: 'active' } };
const SETTLED = { status: 'settled' };
const RECEIPT = { settlementReceipt: { claimReleased: true, openPrCount: 0 } };
const prepare = (successorThreadId, rotationKey, streamKey = 'alpha') => ({ type: 'prepare-rotation', streamKey, successorThreadId, rotationKey });
const rotateDriver = (from, to, key, over = {}) => ({ type: 'rotate-driver', streamKey: 'alpha', fromThreadId: from, toThreadId: to,
  rotationKey: key, transferReceipt: { claimId: 'claim-alpha', generation: 1, fromThreadId: from, toThreadId: to, transferKey: key, ...over } });
const cancelRotation = (to, key, attempt, evidence = { transferCancelReceipt: { transferKey: key, toThreadId: to, coordinatorThreadId: OWNER } }) => ({
  type: 'cancel-driver-rotation', streamKey: 'alpha', successorThreadId: to, rotationKey: key,
  nonAcceptanceEvidence: { launchKey: `rotate:${OWNER}:alpha:g1:r${attempt}`, ...evidence } });
const reserve = (rotationKey, streamKey = 'alpha') => ({ type: 'reserve-rotation', streamKey, rotationKey });

test('STR-2/STR-3: Coordinator rotation freezes every writer until rotate-accept by the successor', () => {
  const s = coord();
  ok(adv(s, peer(), { init: true, actor: OWNER }));
  ok(sapply(s, OWNER, upsert('alpha')));
  heldAs(sapply(s, OWNER, { type: 'rotate-offer', toThreadId: OWNER, rotationKey: 'c1' }), 'rotation-conflict');
  ok(sapply(s, OWNER, { type: 'rotate-offer', toThreadId: 'crd-2', rotationKey: 'c1' }));
  expect(sapply(s, OWNER, { type: 'rotate-offer', toThreadId: 'crd-2', rotationKey: 'c1' }).out.noop).toBe(true);
  heldAs(sapply(s, OWNER, { type: 'rotate-offer', toThreadId: 'crd-3', rotationKey: 'c2' }), 'rotation-pending');
  heldAs(sapply(s, OWNER, upsert('beta', BETA)), 'rotation-pending');
  heldAs(adv(s, peer('driver-2', 'beta'), { actor: OWNER }), 'rotation-pending');
  heldAs(sapply(s, OWNER, { type: 'rotate-accept', rotationKey: 'c1' }), 'actor');
  heldAs(sapply(s, 'crd-2', { type: 'rotate-accept', rotationKey: 'c9' }), 'rotation-conflict');
  ok(sapply(s, 'crd-2', { type: 'rotate-accept', rotationKey: 'c1' }));
  expect(sapply(s, 'crd-2', { type: 'rotate-accept', rotationKey: 'c1' }).out.noop).toBe(true);
  const doc = readStreams(s);
  expect([doc.owner, doc.ownerHistory, doc.pendingRotation]).toEqual([{ threadId: 'crd-2', environmentId: ENV },
    [{ threadId: OWNER, rotationKey: 'c1' }], null]);
  heldAs(adv(s, peer('driver-2', 'beta'), { actor: OWNER }), 'actor');
  heldAs(sapply(s, OWNER, upsert('beta', BETA)), 'actor');
  ok(adv(s, peer('driver-2', 'beta'), { actor: 'crd-2' }));
  // A reused key holds; an owner cancel clears a pending offer and unfreezes writers.
  heldAs(sapply(s, 'crd-2', { type: 'rotate-offer', toThreadId: 'crd-3', rotationKey: 'c1' }), 'rotation-conflict');
  ok(sapply(s, 'crd-2', { type: 'rotate-offer', toThreadId: 'crd-3', rotationKey: 'c2' }));
  heldAs(sapply(s, 'crd-3', { type: 'rotate-cancel', rotationKey: 'c2' }), 'actor');
  ok(sapply(s, 'crd-2', { type: 'rotate-cancel', rotationKey: 'c2' }));
  expect(readStreams(s).pendingRotation).toBe(null);
  ok(sapply(s, 'crd-2', upsert('beta', BETA)));
});

test('STR-3: a crash between rotate-driver and peer removal still rejects the rotated-out Driver as peer-retired', () => {
  const s = coord();
  ok(adv(s, peer(), { init: true, actor: OWNER }));
  ok(led(s, null, { init: true, actor: OWNER }));
  ok(sapply(s, OWNER, upsert('alpha')));
  ok(adv(s, inbound('milestone', 1), { actor: OWNER }));
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  ok(sapply(s, OWNER, rotateDriver(D1, 'driver-5', 'k1')));
  // Crash: the peer row for driver-1 was never removed.
  expect(Object.keys(readState(s).peers)).toContain(D1);
  const before = readFileSync(s.state, 'utf8');
  heldAs(adv(s, inbound('milestone', 2), { actor: OWNER }), 'peer-retired');
  expect(readFileSync(s.state, 'utf8')).toBe(before);
  ok(adv(s, peer('driver-5'), { actor: OWNER }));
  ok(adv(s, inbound('milestone', 1, {}, 'driver-5'), { actor: OWNER }));
  // A cancelled successor is retired as well.
  ok(sapply(s, OWNER, reserve('k2')));
  ok(sapply(s, OWNER, prepare('driver-6', 'k2')));
  ok(sapply(s, OWNER, cancelRotation('driver-6', 'k2', 2)));
  ok(adv(s, peer('driver-6'), { actor: OWNER }));
  heldAs(adv(s, inbound('milestone', 1, {}, 'driver-6'), { actor: OWNER }), 'peer-retired');
});

test('STR-2: prepare-rotation guards settled, launching and reused keys and reserves the successor across streams', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  ok(sapply(s, OWNER, upsert('beta', { ...BETA, driverThreadId: null, status: 'launching', environmentId: null, projectId: null,
    host: null, checkoutPath: null, claim: null })));
  heldAs(sapply(s, OWNER, prepare('driver-7', 'k1', 'beta')), 'stream-launching');
  heldAs(sapply(s, OWNER, prepare('driver-7', 'k1', 'nope')), 'stream-missing');
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-7', 'k1')));
  expect(sapply(s, OWNER, prepare('driver-7', 'k1')).out.noop).toBe(true);
  heldAs(sapply(s, OWNER, prepare('driver-8', 'k2')), 'rotation-pending');
  // Interleaved admission: the reserved successor cannot become another stream's Driver.
  heldAs(sapply(s, OWNER, upsert('beta', { ...BETA, driverThreadId: 'driver-7' })), 'driver-reused');
  ok(sapply(s, OWNER, upsert('gamma', { ...BETA, specRef: 'docs/specs/gamma.md@1', driverThreadId: 'driver-3', checkoutPath: '/w/gamma',
    paths: ['src/gamma'], branches: ['feat/gamma'], claim: { claimId: 'claim-gamma', generation: 1, state: 'active' } })));
  heldAs(sapply(s, OWNER, prepare('driver-7', 'k1', 'gamma')), 'driver-reused');
  heldAs(sapply(s, OWNER, prepare(D1, 'k5', 'gamma')), 'driver-reused');
  ok(sapply(s, OWNER, rotateDriver(D1, 'driver-7', 'k1')));
  heldAs(sapply(s, OWNER, prepare('driver-9', 'k1')), 'rotation-conflict');
  ok(sapply(s, OWNER, upsert('gamma', { ...BETA, specRef: 'docs/specs/gamma.md@1', driverThreadId: 'driver-3', checkoutPath: '/w/gamma',
    paths: ['src/gamma'], branches: ['feat/gamma'], claim: { claimId: 'claim-gamma', generation: 1, state: 'released' }, ...SETTLED }, RECEIPT)));
  heldAs(sapply(s, OWNER, prepare('driver-9', 'k9', 'gamma')), 'stream-settled');
});

test('STR-2: cancel-driver-rotation survives cancel, restart, replay and a fresh r<M+1> attempt; committed keys hold', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  heldAs(sapply(s, OWNER, { ...cancelRotation('driver-5', 'k1', 1), nonAcceptanceEvidence: { launchKey: `rotate:${OWNER}:alpha:g1:r1` } }), 'event');
  heldAs(sapply(s, OWNER, cancelRotation('driver-5', 'k1', 2)), 'event');
  heldAs(sapply(s, OWNER, cancelRotation('driver-6', 'k1', 1)), 'rotation-conflict');
  ok(sapply(s, OWNER, cancelRotation('driver-5', 'k1', 1)));
  let stream = readStreams(s).streams.alpha;
  expect([stream.pendingSuccessor, stream.cancelledRotations]).toEqual([null, [{ threadId: 'driver-5', rotationKey: 'k1' }]]);
  // Restart and replay: each call is a fresh process; the replay is a no-op before any evidence check.
  expect(sapply(s, OWNER, cancelRotation('driver-5', 'k1', 1)).out.noop).toBe(true);
  expect(sapply(s, OWNER, { ...cancelRotation('driver-5', 'k1', 1), nonAcceptanceEvidence: {} }).out.noop).toBe(true);
  // The replayed offer cannot install the cancelled successor or reuse its key.
  heldAs(sapply(s, OWNER, prepare('driver-5', 'k1')), 'rotation-conflict');
  heldAs(sapply(s, OWNER, prepare('driver-5', 'k2')), 'driver-reused');
  ok(sapply(s, OWNER, reserve('k2')));
  ok(sapply(s, OWNER, prepare('driver-6', 'k2')));
  heldAs(sapply(s, OWNER, cancelRotation('driver-6', 'k2', 1)), 'event');
  ok(sapply(s, OWNER, rotateDriver(D1, 'driver-6', 'k2')));
  heldAs(sapply(s, OWNER, cancelRotation('driver-6', 'k2', 3)), 'rotation-conflict');
  stream = readStreams(s).streams.alpha;
  expect([stream.driverThreadId, stream.rotation, stream.rotationHistory]).toEqual(['driver-6', 1,
    [{ fromThreadId: D1, toThreadId: 'driver-6', rotationKey: 'k2' }]]);
  // Pre-prepare cancel of a reserved launch that failed: needs noLocalOffer and an unused thread.
  ok(sapply(s, OWNER, reserve('k3')));
  ok(sapply(s, OWNER, cancelRotation('driver-8', 'k3', 3, { noLocalOffer: true })));
  ok(sapply(s, OWNER, upsert('beta', BETA)));
  ok(sapply(s, OWNER, reserve('k4')));
  heldAs(sapply(s, OWNER, cancelRotation('driver-2', 'k4', 4, { noLocalOffer: true })), 'rotation-conflict');
  heldAs(sapply(s, OWNER, cancelRotation('driver-9', 'k4', 4, {})), 'event');
});

test('STR-2: rotate-driver requires the exact pendingSuccessor and transferReceipt and replays exactly', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  heldAs(sapply(s, OWNER, rotateDriver(D1, 'driver-5', 'k1')), 'rotation-conflict');
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  heldAs(sapply(s, OWNER, rotateDriver(D1, 'driver-6', 'k1')), 'rotation-conflict');
  heldAs(sapply(s, OWNER, rotateDriver('driver-0', 'driver-5', 'k1')), 'rotation-conflict');
  for (const bad of [{ claimId: 'claim-x' }, { generation: 2 }, { transferKey: 'k9' }, { fromThreadId: 'driver-0' }, { toThreadId: 'driver-6' }]) {
    heldAs(sapply(s, OWNER, rotateDriver(D1, 'driver-5', 'k1', bad)), 'rotation-conflict');
  }
  heldAs(sapply(s, OWNER, rotateDriver(D1, 'driver-5', 'k1', { generation: '1' })), 'event');
  ok(sapply(s, OWNER, rotateDriver(D1, 'driver-5', 'k1')));
  expect(sapply(s, OWNER, rotateDriver(D1, 'driver-5', 'k1')).out.noop).toBe(true);
  heldAs(sapply(s, OWNER, rotateDriver(D1, 'driver-6', 'k1')), 'rotation-conflict');
  const stream = readStreams(s).streams.alpha;
  expect([stream.driverThreadId, stream.rotation, stream.pendingSuccessor]).toEqual(['driver-5', 1, null]);
});

test('STR-2: upsert preserves managed rotation fields, guards immutables and settles only with a receipt', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  ok(sapply(s, OWNER, upsert('alpha', { wakeScheduleId: 'sched-1', prs: [{ pr: 12, headBranch: 'feat/alpha' }] })));
  expect(readStreams(s).streams.alpha.pendingSuccessor).toEqual({ threadId: 'driver-5', rotationKey: 'k1', launchKey: `rotate:${OWNER}:alpha:g1:r1` });
  heldAs(sapply(s, OWNER, upsert('alpha', { pendingSuccessor: null })), 'event');
  heldAs(sapply(s, OWNER, upsert('alpha', { cancelledRotations: [{ threadId: 'x', rotationKey: 'y' }] })), 'event');
  heldAs(sapply(s, OWNER, upsert('alpha', SETTLED, RECEIPT)), 'rotation-pending');
  heldAs(sapply(s, OWNER, upsert('alpha', { specRef: 'docs/specs/other.md@1' })), 'spec-immutable');
  heldAs(sapply(s, OWNER, upsert('alpha', { driverThreadId: 'driver-9' })), 'driver-immutable');
  ok(sapply(s, OWNER, cancelRotation('driver-5', 'k1', 1)));
  expect(readStreams(s).streams.alpha.cancelledRotations).toEqual([{ threadId: 'driver-5', rotationKey: 'k1' }]);
  ok(sapply(s, OWNER, upsert('alpha', { rotation: 2 })));
  heldAs(sapply(s, OWNER, upsert('alpha', { rotation: 1 })), 'rotation-decrease');
  ok(sapply(s, OWNER, { type: 'close-intake', streamKey: 'alpha' }));
  expect(readStreams(s).streams.alpha.intake).toBe('closed');
  heldAs(sapply(s, OWNER, upsert('alpha', { rotation: 2, intake: 'open' })), 'intake-closed');
  heldAs(sapply(s, OWNER, upsert('alpha', { rotation: 2, intake: 'closed', ...SETTLED })), 'event');
  heldAs(sapply(s, OWNER, upsert('alpha', { rotation: 2, intake: 'closed', ...SETTLED }, { settlementReceipt: { claimReleased: true, openPrCount: 1 } })), 'event');
  ok(sapply(s, OWNER, upsert('alpha', { rotation: 2, intake: 'closed', ...SETTLED }, RECEIPT)));
  // Standing grants need a backlog; repository ids are canonical; policies validate.
  heldAs(sapply(s, OWNER, upsert('beta', { ...BETA, grant: { kind: 'standing', citation: 'x' } })), 'event');
  heldAs(sapply(s, OWNER, upsert('beta', { ...BETA, policy: { ...POLICY, mergeMethod: 'rebase' } })), 'event');
  heldAs(sapply(s, OWNER, upsert('beta', { ...BETA, paths: ['../escape'] })), 'event');
  heldAs(sapply(s, OWNER, upsert('beta', { ...BETA, rotation: { toString: null } })), 'event');
  ok(sapply(s, OWNER, upsert('beta', { ...BETA, repositoryId: 'github.com/ACME/widget.git', policy: POLICY })));
  const beta = readStreams(s).streams.beta;
  expect([beta.repositoryId, beta.policy, beta.rotation, beta.pendingSuccessor]).toEqual(['github.com/acme/widget', POLICY, 0, null]);
  expect(Object.keys(readStreams(s).streams.alpha)).not.toContain('policy');
});

test('STR-2: remove retires settled streams; every current, settled, rotated-out, cancelled or retired Driver stays unusable', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  heldAs(sapply(s, OWNER, { type: 'remove', streamKey: 'alpha' }), 'stream-not-settled');
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  ok(sapply(s, OWNER, cancelRotation('driver-5', 'k1', 1)));
  ok(sapply(s, OWNER, reserve('k2')));
  ok(sapply(s, OWNER, prepare('driver-6', 'k2')));
  ok(sapply(s, OWNER, rotateDriver(D1, 'driver-6', 'k2')));
  // Aborted launches with a null Driver never block one another.
  const launching = { ...BETA, driverThreadId: null, status: 'launching', environmentId: null, projectId: null, host: null, checkoutPath: null, claim: null };
  ok(sapply(s, OWNER, upsert('beta', launching)));
  ok(sapply(s, OWNER, upsert('gamma', { ...launching, specRef: 'docs/specs/gamma.md@1', paths: ['src/gamma'], branches: ['feat/gamma'] })));
  heldAs(sapply(s, OWNER, upsert('beta', { ...launching, driverThreadId: 'driver-6' })), 'driver-reused');
  heldAs(sapply(s, OWNER, upsert('beta', { ...launching, driverThreadId: D1 })), 'driver-reused');
  heldAs(sapply(s, OWNER, upsert('beta', { ...launching, driverThreadId: 'driver-5' })), 'driver-reused');
  ok(sapply(s, OWNER, upsert('alpha', { driverThreadId: 'driver-6', rotation: 1, claim: { claimId: 'claim-alpha', generation: 2, state: 'released' },
    ...SETTLED }, RECEIPT)));
  heldAs(sapply(s, OWNER, upsert('beta', { ...launching, driverThreadId: 'driver-6' })), 'driver-reused');
  ok(sapply(s, OWNER, { type: 'remove', streamKey: 'alpha' }));
  expect(sapply(s, OWNER, { type: 'remove', streamKey: 'alpha' }).out.noop).toBe(true);
  const doc = readStreams(s);
  expect(Object.keys(doc.streams).sort()).toEqual(['beta', 'gamma']);
  expect(doc.retiredStreams).toEqual([{ streamKey: 'alpha', specRef: 'docs/specs/alpha.md@4e91bcd4',
    retiredDriverThreadIds: ['driver-6', D1, 'driver-5'], retiredAt: expect.any(String) }]);
  for (const id of [D1, 'driver-5', 'driver-6']) heldAs(sapply(s, OWNER, upsert('beta', { ...launching, driverThreadId: id })), 'driver-reused');
  heldAs(sapply(s, OWNER, upsert('alpha')), 'stream-retired');
});

test('STR-3: restart-safe legacy migration admits only importLegacy upserts until migration-complete', () => {
  const s = boot();
  ok(adv(s, local('a1', { state: 'active' }, 'alpha')));
  applyAndAck(s, 'crd-1:a1');
  ok(adv(s, local('b1', { state: 'active' }, 'beta')));
  ok(sapply(s, OWNER, { type: 'init', environmentId: ENV }, { init: true }));
  heldAs(sapply(s, OWNER, upsert('alpha')), 'migration-incomplete');
  ok(sapply(s, OWNER, upsert('alpha', {}, { importLegacy: true })));
  // beta's effect is still unprojected, and beta has no streams.json entry.
  heldAs(sapply(s, OWNER, { type: 'migration-complete' }), 'migration-incomplete');
  applyAndAck(s, 'crd-1:b1', OWNER);
  heldAs(sapply(s, OWNER, { type: 'migration-complete' }), 'migration-incomplete');
  ok(sapply(s, OWNER, upsert('beta', BETA, { importLegacy: true })));
  ok(sapply(s, OWNER, { type: 'migration-complete' }));
  expect(readStreams(s).migrationComplete).toBe(true);
  expect(sapply(s, OWNER, { type: 'migration-complete' }).out.noop).toBe(true);
  heldAs(sapply(s, OWNER, upsert('gamma', { ...BETA, specRef: 'g', driverThreadId: 'driver-3', checkoutPath: '/w/g', paths: ['g'], branches: ['g'] },
    { importLegacy: true })), 'event');
});

test('STR-2: cross-host conflict parity with scope-claim over the shared fixture', () => {
  const { cases } = JSON.parse(readFileSync(`${import.meta.dir}/fixtures/scope-conflict-parity.json`, 'utf8'));
  const side = (x) => ({ environmentId: 'env-a', checkouts: [], prs: [], branches: [], issues: [], repoWide: false, paths: [], sharedPaths: [],
    watching: false, ...x });
  const asEntry = (x, n) => {
    const v = side(x);
    return { specRef: `docs/specs/${n}.md@1`, driverThreadId: `driver-${n}`, environmentId: v.environmentId, checkoutPath: v.checkouts[0] ?? `/w/${n}`,
      authorCheckoutPaths: v.checkouts.slice(1), prs: v.prs, branches: v.branches, issues: v.issues, repoWide: v.repoWide, paths: v.paths,
      sharedPaths: v.sharedPaths, status: v.watching ? 'watching' : 'running',
      claim: { claimId: `claim-${n}`, generation: 1, state: v.watching ? 'watching' : 'active' } };
  };
  expect(cases.length).toBeGreaterThan(10);
  for (const c of cases) {
    // scope-claim.js compares claims through scopeConflict on this same side shape.
    const left = { ...side(c.left), checkouts: side(c.left).checkouts.length ? side(c.left).checkouts : ['/w/left'] };
    const right = { ...side(c.right), checkouts: side(c.right).checkouts.length ? side(c.right).checkouts : ['/w/right'] };
    expect(scopeConflict(left, right)?.reason ?? null, c.name).toBe(c.reason);
    const s = coord();
    ok(sapply(s, OWNER, upsert('left', asEntry(c.left, 'left'))));
    const r = sapply(s, OWNER, upsert('right', asEntry(c.right, 'right')));
    if (c.reason === null) ok(r);
    else {
      heldAs(r, 'stream-conflict');
      expect(r.out.terms.at(-1).evidence, c.name).toContain(c.reason);
    }
  }
  // Other repositories and settled streams never conflict; repository ids compare canonically.
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  ok(sapply(s, OWNER, upsert('beta', { ...BETA, paths: ['src/alpha'], repositoryId: 'acme/other' })));
  heldAs(sapply(s, OWNER, upsert('gamma', { ...BETA, specRef: 'g', driverThreadId: 'driver-3', checkoutPath: '/w/g', branches: ['g'],
    paths: ['src/alpha/x'], repositoryId: 'github.com/acme/widget.git' })), 'stream-conflict');
});

test('STR-2: the top-level policy event validates and an explicit null clears it from disk', () => {
  const s = coord();
  heldAs(sapply(s, OWNER, { type: 'policy', policy: { ...POLICY, namedReviewer: 'org/team' } }), 'event');
  ok(sapply(s, OWNER, { type: 'policy', policy: POLICY }));
  expect(readStreams(s).policy).toEqual(POLICY);
  ok(sapply(s, OWNER, { type: 'policy', policy: null }));
  expect(Object.keys(readStreams(s))).not.toContain('policy');
  heldAs(sapply(s, OWNER, { type: 'bogus' }), 'event');
  expect(run('streams-apply', ...s.rt, '--expected-sha256', digest(streamsPath(s)), '--event', '{"type":"policy","policy":null}').code).toBe(1);
});

// ---- STR-5: stream-health ---------------------------------------------------------------------
function health(role, thread, { prRounds, streamStatus, extra = {} } = {}) {
  const args = ['stream-health', '--role', role, '--thread-read', JSON.stringify({ thread: { threadId: 't', ...thread }, ...extra })];
  if (prRounds !== undefined) args.push('--pr-rounds', String(prRounds));
  if (streamStatus !== undefined) args.push('--stream-status', streamStatus);
  return run(...args);
}
const statuses = (r) => Object.fromEntries(r.out.terms.map((t) => [t.id, t.status]));

test('STR-5: stream-health evaluates driver ceilings with pass under, fail at and unknown when inputs are missing', () => {
  const calm = health('driver', { runCount: 99, itemCount: 1499 }, { prRounds: 1, streamStatus: 'running' });
  expect(calm.code, JSON.stringify(calm.out)).toBe(0);
  expect(statuses(calm)).toEqual({ 'intake-closed': 'pass', 'driver-rotation-due': 'pass', 'coordinator-rotation-due': 'n/a' });
  expect(calm.out.counts).toEqual({ pass: 2, fail: 0, unknown: 0, 'n/a': 1 });
  const cases = [
    [{ runCount: 100, itemCount: 1 }, { prRounds: 0, streamStatus: 'running' }, 'fail', 'pass'],
    [{ runCount: 1, itemCount: 1500 }, { prRounds: 0, streamStatus: 'running' }, 'fail', 'pass'],
    [{ runCount: 1, itemCount: 1 }, { prRounds: 0, streamStatus: 'watching' }, 'fail', 'pass'],
    [{ runCount: 120, itemCount: 1 }, { prRounds: 0, streamStatus: 'running' }, 'fail', 'fail'],
    [{ runCount: 1, itemCount: 1 }, { prRounds: 2, streamStatus: 'running' }, 'pass', 'fail'],
    [{ runCount: 1, itemCount: 1 }, { prRounds: 0 }, 'unknown', 'pass'],
    [{ runCount: 1, itemCount: 1 }, { streamStatus: 'running' }, 'pass', 'unknown'],
    [{ runCount: 130, itemCount: 1 }, {}, 'fail', 'fail'],
    [{ itemCount: 1 }, { prRounds: 0, streamStatus: 'running' }, 'unknown', 'unknown'],
    [{ runCount: 1 }, { prRounds: 0, streamStatus: 'running' }, 'unknown', 'pass'],
    [{ runCount: '150', itemCount: 1 }, { prRounds: 0, streamStatus: 'running' }, 'unknown', 'unknown'],
  ];
  for (const [thread, opts, intake, rotation] of cases) {
    const r = health('driver', thread, opts);
    expect(r.code, JSON.stringify([thread, opts])).toBe(2);
    expect(statuses(r), JSON.stringify([thread, opts])).toEqual({ 'intake-closed': intake, 'driver-rotation-due': rotation, 'coordinator-rotation-due': 'n/a' });
  }
  const paged = health('driver', { runCount: 1 }, { prRounds: 0, streamStatus: 'running', extra: { hasMore: true, items: [] } });
  expect(statuses(paged)['intake-closed']).toBe('unknown');
});

test('STR-5: stream-health evaluates the coordinator ceiling and validates every flag', () => {
  expect(statuses(health('coordinator', { runCount: 199, itemCount: 2499 }))).toEqual({ 'intake-closed': 'n/a', 'driver-rotation-due': 'n/a',
    'coordinator-rotation-due': 'pass' });
  expect(health('coordinator', { runCount: 199, itemCount: 2499 }).code).toBe(0);
  for (const [thread, want] of [[{ runCount: 200, itemCount: 1 }, 'fail'], [{ runCount: 1, itemCount: 2500 }, 'fail'],
    [{ runCount: 1 }, 'unknown'], [{ runCount: 250 }, 'fail'], [{ runCount: -1, itemCount: 1 }, 'unknown']]) {
    const r = health('coordinator', thread);
    expect([r.code, statuses(r)['coordinator-rotation-due']], JSON.stringify(thread)).toEqual([2, want]);
  }
  for (const args of [['--role', 'author', '--thread-read', '{}'], ['--role', 'driver'], ['--role', 'driver', '--thread-read', '{'],
    ['--role', 'driver', '--thread-read', '[]'], ['--role', 'driver', '--thread-read', '{}', '--pr-rounds', '-1'],
    ['--role', 'driver', '--thread-read', '{}', '--pr-rounds', '1.5'], ['--role', 'driver', '--thread-read', '{}', '--pr-rounds', '01'],
    ['--role', 'driver', '--thread-read', '{}', '--stream-status', 'busy'], ['--role', 'coordinator', '--thread-read', '{}', '--pr-rounds', '1'],
    ['--role', 'coordinator', '--thread-read', '{}', '--stream-status', 'running'], ['--role', 'driver', '--thread-read', '{}', '--bogus', '1']]) {
    expect(run('stream-health', ...args).code, args.join(' ')).toBe(1);
  }
});

test('STR-2: non-string and non-primitive event fields hold as terms, never crash', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  const hostile = { toString: null };
  for (const event of [{ type: 'remove', streamKey: hostile }, { type: 'close-intake', streamKey: hostile }, { type: 'upsert', streamKey: 7, entry: entry() },
    prepare(hostile, 'k1'), prepare('driver-5', 5), { ...rotateDriver(D1, 'driver-5', 'k1'), streamKey: hostile },
    { type: 'rotate-offer', toThreadId: hostile, rotationKey: 'c1' }, { type: 'rotate-accept', rotationKey: 1 }, { type: hostile }, { type: 'init', environmentId: ENV }]) {
    heldAs(sapply(s, OWNER, event), 'event');
  }
  ok(sapply(s, OWNER, reserve('k1')));
  heldAs(sapply(s, OWNER, { ...cancelRotation('driver-5', 'k1', 1), nonAcceptanceEvidence: hostile }), 'event');
});

// ---- B2 review r1 repairs ------------------------------------------------------------------------
test('R2-F2: a cancelled Coordinator rotation key or successor is never offered or accepted again', () => {
  const s = coord();
  const offer = (to, key, actor = OWNER) => sapply(s, actor, { type: 'rotate-offer', toThreadId: to, rotationKey: key });
  ok(offer('crd-2', 'c1'));
  ok(sapply(s, OWNER, { type: 'rotate-cancel', rotationKey: 'c1' }));
  expect(readStreams(s).cancelledOwnerRotations).toEqual([{ toThreadId: 'crd-2', rotationKey: 'c1' }]);
  // Only a recorded cancellation replays as a no-op.
  expect(sapply(s, OWNER, { type: 'rotate-cancel', rotationKey: 'c1' }).out.noop).toBe(true);
  heldAs(sapply(s, OWNER, { type: 'rotate-cancel', rotationKey: 'c9' }), 'rotation-conflict');
  // The replayed offer cannot reopen the handoff, under the same key or the same successor.
  heldAs(offer('crd-2', 'c1'), 'rotation-conflict');
  heldAs(offer('crd-2', 'c2'), 'rotation-conflict');
  heldAs(offer('crd-3', 'c1'), 'rotation-conflict');
  heldAs(sapply(s, 'crd-2', { type: 'rotate-accept', rotationKey: 'c1' }), 'rotation-conflict');
  expect([readStreams(s).owner.threadId, readStreams(s).pendingRotation]).toEqual([OWNER, null]);
  ok(sapply(s, OWNER, upsert('alpha')));
  // A later genuine rotation still works; a former owner is never offered the RT again.
  ok(offer('crd-3', 'c2'));
  ok(sapply(s, 'crd-3', { type: 'rotate-accept', rotationKey: 'c2' }));
  heldAs(offer(OWNER, 'c3', 'crd-3'), 'rotation-conflict');
});

test('R2-F3: a Coordinator rotation waits for pending Driver rotations so every launch belongs to the owner', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  heldAs(sapply(s, OWNER, { type: 'rotate-offer', toThreadId: 'crd-2', rotationKey: 'c1' }), 'rotation-pending');
});

test('R2-F3: Driver rotation cancels bind the launch key and receipt to the owner and the claim generation', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  const receipt = (coordinatorThreadId) => ({ transferCancelReceipt: { transferKey: 'k1', toThreadId: 'driver-5', coordinatorThreadId } });
  const withKey = (launchKey, evidence = receipt(OWNER)) => ({ ...cancelRotation('driver-5', 'k1', 1), nonAcceptanceEvidence: { launchKey, ...evidence } });
  for (const event of [withKey('rotate:unrelated-coordinator:alpha:g1:r1'), withKey(`rotate:${OWNER}:alpha:g999:r1`),
    withKey(`rotate:${OWNER}:alpha:g1:r1`, receipt('unrelated-coordinator')), withKey(`rotate:${OWNER}:alpha:g1:r1`, receipt(null)),
    withKey('rotate:unrelated-coordinator:alpha:g1:r1', { noLocalOffer: true }), withKey(`rotate:${OWNER}:alpha:g2:r1`, { noLocalOffer: true })]) {
    heldAs(sapply(s, OWNER, event), 'event');
  }
  expect(readStreams(s).streams.alpha.pendingSuccessor).toEqual({ threadId: 'driver-5', rotationKey: 'k1', launchKey: `rotate:${OWNER}:alpha:g1:r1` });
  ok(sapply(s, OWNER, withKey(`rotate:${OWNER}:alpha:g1:r1`)));
  // The pre-prepare branch is bound the same way, to the reserved launch key.
  ok(sapply(s, OWNER, reserve('k2')));
  heldAs(sapply(s, OWNER, cancelRotation('driver-6', 'k2', 2, { noLocalOffer: true, launchKey: 'rotate:other:alpha:g1:r2' })), 'event');
  ok(sapply(s, OWNER, cancelRotation('driver-6', 'k2', 2, { noLocalOffer: true })));
  // A stream without a claim can reserve no launch, so nothing on it can be cancelled.
  ok(sapply(s, OWNER, upsert('beta', { ...BETA, claim: null })));
  heldAs(sapply(s, OWNER, reserve('k3', 'beta')), 'claim-missing');
  heldAs(sapply(s, OWNER, { ...cancelRotation('driver-7', 'k3', 1, { noLocalOffer: true }), streamKey: 'beta',
    nonAcceptanceEvidence: { launchKey: `rotate:${OWNER}:beta:g1:r1`, noLocalOffer: true } }), 'rotation-conflict');
});

test('R2-F1: an importLegacy upsert admits only an unsettled legacy stream key', () => {
  const s = boot();
  ok(adv(s, local('a1', { state: 'active' }, 'alpha')));
  applyAndAck(s, 'crd-1:a1');
  ok(sapply(s, OWNER, { type: 'init', environmentId: ENV }, { init: true }));
  heldAs(sapply(s, OWNER, upsert('beta', BETA, { importLegacy: true })), 'migration-incomplete');
  expect(Object.keys(readStreams(s).streams)).toEqual([]);
  ok(sapply(s, OWNER, upsert('alpha', {}, { importLegacy: true })));
});

test('R2-F4: resolved placement is immutable and an unresolved checkout environment conflicts as unknown', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  const unplaced = { environmentId: null, projectId: null, host: null, checkoutPath: null };
  heldAs(sapply(s, OWNER, upsert('alpha', { ...unplaced, status: 'launching' })), 'placement-immutable');
  heldAs(sapply(s, OWNER, upsert('alpha', { environmentId: null, status: 'launching' })), 'placement-immutable');
  heldAs(sapply(s, OWNER, upsert('alpha', { checkoutPath: '/w/moved' })), 'placement-immutable');
  heldAs(sapply(s, OWNER, upsert('alpha', { host: 'iosatellite' })), 'placement-immutable');
  // A status change keeps the placement, so the checkout stays fenced.
  ok(sapply(s, OWNER, upsert('alpha', { status: 'launching' })));
  heldAs(sapply(s, OWNER, upsert('beta', { ...BETA, checkoutPath: '/w/alpha' })), 'stream-conflict');
  const reservation = { ...BETA, driverThreadId: null, status: 'launching', ...unplaced, claim: null };
  const r = sapply(s, OWNER, upsert('gamma', { ...reservation, specRef: 'docs/specs/gamma.md@1', checkoutPath: '/w/alpha',
    branches: ['feat/gamma'], paths: ['src/gamma'] }));
  heldAs(r, 'stream-conflict');
  expect(r.out.terms.at(-1).evidence).toContain('unknown');
  // A never-placed reservation with no Driver settles as a tombstone and is removed.
  ok(sapply(s, OWNER, upsert('tomb', reservation)));
  ok(sapply(s, OWNER, upsert('tomb', { ...reservation, status: 'settled' }, RECEIPT)));
  ok(sapply(s, OWNER, { type: 'remove', streamKey: 'tomb' }));
  ok(sapply(s, OWNER, upsert('delta', { ...BETA, specRef: 'docs/specs/delta.md@1', driverThreadId: 'driver-4', checkoutPath: '/w/delta',
    branches: ['feat/delta'], paths: ['src/delta'] })));
});

test('R2-F5: persisted Driver and owner lineage contradictions hold every writer', () => {
  const s = coord();
  ok(adv(s, peer(), { init: true, actor: OWNER }));
  ok(sapply(s, OWNER, upsert('alpha')));
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  ok(sapply(s, OWNER, cancelRotation('driver-5', 'k1', 1)));
  ok(sapply(s, OWNER, reserve('k2')));
  ok(sapply(s, OWNER, prepare('driver-6', 'k2')));
  ok(sapply(s, OWNER, rotateDriver(D1, 'driver-6', 'k2')));
  ok(sapply(s, OWNER, upsert('beta', BETA)));
  ok(sapply(s, OWNER, { type: 'rotate-offer', toThreadId: 'crd-2', rotationKey: 'c1' }));
  ok(sapply(s, OWNER, { type: 'rotate-cancel', rotationKey: 'c1' }));
  ok(sapply(s, OWNER, { type: 'rotate-offer', toThreadId: 'crd-3', rotationKey: 'c2' }));
  ok(sapply(s, 'crd-3', { type: 'rotate-accept', rotationKey: 'c2' }));
  // The legitimate lineage (rotated, cancelled, accepted) is readable by every writer.
  ok(adv(s, peer('driver-2', 'beta'), { actor: 'crd-3' }));
  const good = readStreams(s);
  const state = readFileSync(s.state, 'utf8');
  const alpha = good.streams.alpha;
  const mutations = {
    'Driver copied into a second stream': (d) => { d.streams.beta.driverThreadId = 'driver-6'; },
    'rotated-out Driver reused as another Driver': (d) => { d.streams.beta.driverThreadId = D1; },
    'cancelled successor reused as another Driver': (d) => { d.streams.beta.driverThreadId = 'driver-5'; },
    'active Driver listed as retired': (d) => { d.retiredStreams.push({ streamKey: 'gone', specRef: 'x', retiredDriverThreadIds: ['driver-2'], retiredAt: 't' }); },
    'Driver is not the last rotation target': (d) => { d.streams.alpha.driverThreadId = 'driver-9'; },
    'Driver is its own rotated-out sender': (d) => { d.streams.alpha.rotationHistory = [{ fromThreadId: 'driver-6', toThreadId: 'driver-6', rotationKey: 'k2' }]; },
    'pending successor already used in its lineage': (d) => { d.streams.alpha.pendingSuccessor = { threadId: 'driver-5', rotationKey: 'k3', launchKey: 'rotate:crd-3:alpha:g1:r3' }; },
    'pending successor is another stream\'s Driver': (d) => { d.streams.alpha.pendingSuccessor = { threadId: 'driver-2', rotationKey: 'k3', launchKey: 'rotate:crd-3:alpha:g1:r3' }; },
    'rotation below its history': (d) => { d.streams.alpha.rotation = 0; },
    'rotation cycle returns to a rotated-out Driver': (d) => {
      d.streams.alpha.rotationHistory.push({ fromThreadId: 'driver-6', toThreadId: D1, rotationKey: 'k9' });
      d.streams.alpha.driverThreadId = D1;
      d.streams.alpha.rotation = 2;
    },
    'pending owner rotation reuses an accepted key': (d) => { d.pendingRotation = { toThreadId: 'crd-4', rotationKey: 'c2' }; },
    'pending owner rotation reuses a cancelled key': (d) => { d.pendingRotation = { toThreadId: 'crd-4', rotationKey: 'c1' }; },
    'pending owner rotation to a former owner': (d) => { d.pendingRotation = { toThreadId: OWNER, rotationKey: 'c5' }; },
    'owner is also a former owner': (d) => { d.ownerHistory.push({ threadId: 'crd-3', rotationKey: 'c7' }); },
    'cancelled owner key also accepted': (d) => { d.cancelledOwnerRotations.push({ toThreadId: 'crd-9', rotationKey: 'c2' }); },
  };
  expect(alpha.driverThreadId).toBe('driver-6');
  for (const [name, mutate] of Object.entries(mutations)) {
    const d = JSON.parse(JSON.stringify(good));
    mutate(d);
    writeFileSync(streamsPath(s), `${JSON.stringify(d, null, 2)}\n`);
    heldAs(adv(s, peer('driver-7', 'gamma'), { actor: 'crd-3' }), 'streams');
    heldAs(led(s, null, { init: true, actor: 'crd-3' }), 'streams');
    heldAs(sapply(s, 'crd-3', { type: 'close-intake', streamKey: 'alpha' }), 'streams');
    expect(readFileSync(s.state, 'utf8'), name).toBe(state);
    expect(existsSync(s.pm), name).toBe(false);
  }
});

// ---- B2 review r2 repairs ------------------------------------------------------------------------
test('R3-G1: the claim is frozen while a Driver rotation is pending, so its launch key and receipt stay valid', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  heldAs(sapply(s, OWNER, upsert('alpha', { claim: { claimId: 'claim-alpha', generation: 2, state: 'active' } })), 'rotation-pending');
  heldAs(sapply(s, OWNER, upsert('alpha', { claim: { claimId: 'claim-other', generation: 1, state: 'active' } })), 'rotation-pending');
  heldAs(sapply(s, OWNER, upsert('alpha', { claim: null })), 'rotation-pending');
  // The claim state may still move (e.g. to watching); only its identity and generation are frozen.
  ok(sapply(s, OWNER, upsert('alpha', { claim: { claimId: 'claim-alpha', generation: 1, state: 'watching' }, status: 'watching' })));
  expect(readStreams(s).streams.alpha.claim.generation).toBe(1);
  ok(sapply(s, OWNER, cancelRotation('driver-5', 'k1', 1)));
  // With no pending rotation the generation moves again.
  ok(sapply(s, OWNER, upsert('alpha', { claim: { claimId: 'claim-alpha', generation: 2, state: 'active' } })));
});

// ---- B2 review r3 repairs ------------------------------------------------------------------------
test('R4-F1: prepare-rotation holds a claimless stream and leaves it unchanged', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('beta', { ...BETA, claim: null })));
  const before = readFileSync(streamsPath(s), 'utf8');
  heldAs(sapply(s, OWNER, prepare('driver-7', 'k1', 'beta')), 'claim-missing');
  expect(readFileSync(streamsPath(s), 'utf8')).toBe(before);
});

test('R5-F2: cancel needs a reserved or prepared launch and accepts only its exact recorded launch key', () => {
  const noOffer = (to, key, launchKey) => ({ ...cancelRotation(to, key, 1), nonAcceptanceEvidence: { launchKey, noLocalOffer: true } });
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  // Nothing reserved or prepared: even a key for the current owner and generation holds.
  heldAs(sapply(s, OWNER, noOffer('driver-5', 'k1', `rotate:${OWNER}:alpha:g1:r1`)), 'rotation-conflict');
  ok(sapply(s, OWNER, reserve('k1')));
  expect(readStreams(s).streams.alpha.pendingLaunch).toEqual({ rotationKey: 'k1', launchKey: `rotate:${OWNER}:alpha:g1:r1` });
  expect(sapply(s, OWNER, reserve('k1')).out.noop).toBe(true);
  heldAs(sapply(s, OWNER, reserve('k2')), 'rotation-pending');
  // While the launch is reserved, neither the owner nor the claim can drift, and the stream cannot settle.
  heldAs(sapply(s, OWNER, { type: 'rotate-offer', toThreadId: 'crd-2', rotationKey: 'c1' }), 'rotation-pending');
  heldAs(sapply(s, OWNER, upsert('alpha', { claim: { claimId: 'claim-alpha', generation: 2, state: 'active' } })), 'rotation-pending');
  heldAs(sapply(s, OWNER, upsert('alpha', { claim: null })), 'rotation-pending');
  heldAs(sapply(s, OWNER, upsert('alpha', SETTLED, RECEIPT)), 'rotation-pending');
  heldAs(sapply(s, OWNER, noOffer('driver-5', 'k1', `rotate:${OWNER}:alpha:g2:r1`)), 'event');
  heldAs(sapply(s, OWNER, noOffer('driver-5', 'k9', `rotate:${OWNER}:alpha:g1:r1`)), 'rotation-conflict');
  heldAs(sapply(s, OWNER, noOffer(D1, 'k1', `rotate:${OWNER}:alpha:g1:r1`)), 'rotation-conflict');
  ok(sapply(s, OWNER, noOffer('driver-5', 'k1', `rotate:${OWNER}:alpha:g1:r1`)));
  expect(readStreams(s).streams.alpha.pendingLaunch).toBe(null);
  expect(sapply(s, OWNER, noOffer('driver-5', 'k1', `rotate:${OWNER}:alpha:g1:r1`)).out.noop).toBe(true);
  // After an owner handoff and a generation change, a prepared attempt accepts only its recorded key and successor.
  ok(sapply(s, OWNER, { type: 'rotate-offer', toThreadId: 'crd-2', rotationKey: 'c1' }));
  ok(sapply(s, 'crd-2', { type: 'rotate-accept', rotationKey: 'c1' }));
  ok(sapply(s, 'crd-2', upsert('alpha', { claim: { claimId: 'claim-alpha', generation: 2, state: 'active' } })));
  ok(sapply(s, 'crd-2', reserve('k2')));
  ok(sapply(s, 'crd-2', prepare('driver-6', 'k2')));
  const recorded = 'rotate:crd-2:alpha:g2:r2';
  expect(readStreams(s).streams.alpha.pendingSuccessor).toEqual({ threadId: 'driver-6', rotationKey: 'k2', launchKey: recorded });
  const offered = (to, launchKey) => ({ ...cancelRotation(to, 'k2', 2), nonAcceptanceEvidence: { launchKey,
    transferCancelReceipt: { transferKey: 'k2', toThreadId: to, coordinatorThreadId: 'crd-2' } } });
  for (const key of [`rotate:${OWNER}:alpha:g1:r2`, 'rotate:crd-2:alpha:g1:r2', `rotate:${OWNER}:alpha:g2:r2`]) {
    heldAs(sapply(s, 'crd-2', offered('driver-6', key)), 'event');
  }
  heldAs(sapply(s, 'crd-2', offered('driver-7', recorded)), 'rotation-conflict');
  ok(sapply(s, 'crd-2', offered('driver-6', recorded)));
});

test('R5-F2: prepare-rotation promotes the reserved launch key and the rotation then commits', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  ok(sapply(s, OWNER, reserve('k1')));
  heldAs(sapply(s, OWNER, prepare('driver-5', 'k2')), 'rotation-conflict');
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  expect(sapply(s, OWNER, prepare('driver-5', 'k1')).out.noop).toBe(true);
  const alpha = readStreams(s).streams.alpha;
  expect([alpha.pendingLaunch, alpha.pendingSuccessor]).toEqual([null, { threadId: 'driver-5', rotationKey: 'k1', launchKey: `rotate:${OWNER}:alpha:g1:r1` }]);
  ok(sapply(s, OWNER, rotateDriver(D1, 'driver-5', 'k1')));
  expect(readStreams(s).streams.alpha.pendingSuccessor).toBe(null);
  // A persisted pendingLaunch must be the one key the stream would mint now, and never coexist with a successor.
  const good = readStreams(s);
  for (const mutate of [(d) => { d.streams.alpha.pendingLaunch = { rotationKey: 'k2', launchKey: 'rotate:other:alpha:g1:r2' }; },
    (d) => { d.streams.alpha.pendingLaunch = { rotationKey: 'k1', launchKey: `rotate:${OWNER}:alpha:g1:r2` }; },
    (d) => { d.streams.alpha.pendingLaunch = { rotationKey: 'k2', launchKey: `rotate:${OWNER}:alpha:g1:r2` };
      d.streams.alpha.pendingSuccessor = { threadId: 'driver-6', rotationKey: 'k2', launchKey: `rotate:${OWNER}:alpha:g1:r2` }; },
    (d) => { d.streams.alpha.pendingSuccessor = { threadId: 'driver-6', rotationKey: 'k2' }; }]) {
    const d = JSON.parse(JSON.stringify(good));
    mutate(d);
    writeFileSync(streamsPath(s), `${JSON.stringify(d, null, 2)}\n`);
    heldAs(sapply(s, OWNER, { type: 'close-intake', streamKey: 'alpha' }), 'streams');
  }
  writeFileSync(streamsPath(s), `${JSON.stringify({ ...good, streams: { alpha: { ...good.streams.alpha,
    pendingLaunch: { rotationKey: 'k2', launchKey: `rotate:${OWNER}:alpha:g1:r2` } } } }, null, 2)}\n`);
  ok(sapply(s, OWNER, { type: 'close-intake', streamKey: 'alpha' }));
});

test('R4-F3: a stream repositoryId is immutable, so a bound checkout stays fenced', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  heldAs(sapply(s, OWNER, upsert('alpha', { repositoryId: 'acme/other' })), 'placement-immutable');
  ok(sapply(s, OWNER, upsert('alpha', { repositoryId: 'github.com/ACME/widget.git' })));
  heldAs(sapply(s, OWNER, upsert('beta', { ...BETA, checkoutPath: '/w/alpha' })), 'stream-conflict');
});

// ---- B2 review r5 repairs ------------------------------------------------------------------------
test('R6-1: prepare-rotation needs a recorded reserve-rotation and never mints its own launch key', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  const before = readFileSync(streamsPath(s), 'utf8');
  heldAs(sapply(s, OWNER, prepare('driver-5', 'k1')), 'rotation-conflict');
  expect(readFileSync(streamsPath(s), 'utf8')).toBe(before);
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  expect(sapply(s, OWNER, prepare('driver-5', 'k1')).out.noop).toBe(true);
});

test('R6-2: an open launch on a claimless stream is malformed, so a gundefined key never reads', () => {
  const s = coord();
  ok(adv(s, peer(), { init: true, actor: OWNER }));
  ok(sapply(s, OWNER, upsert('alpha')));
  const good = readStreams(s);
  const forged = `rotate:${OWNER}:alpha:gundefined:r1`;
  for (const open of [{ pendingLaunch: { rotationKey: 'k1', launchKey: forged } },
    { pendingSuccessor: { threadId: 'driver-5', rotationKey: 'k1', launchKey: forged } }]) {
    writeFileSync(streamsPath(s), `${JSON.stringify({ ...good, streams: { alpha: { ...good.streams.alpha, claim: null, ...open } } }, null, 2)}\n`);
    heldAs(sapply(s, OWNER, { type: 'close-intake', streamKey: 'alpha' }), 'streams');
    heldAs(adv(s, peer('driver-2', 'beta'), { actor: OWNER }), 'streams');
  }
});

test('R6-3: a reserved launch rejected before any thread existed cancels with a null successor', () => {
  const s = coord();
  ok(sapply(s, OWNER, upsert('alpha')));
  ok(sapply(s, OWNER, reserve('k1')));
  const nullCancel = (evidence = { noLocalOffer: true }, key = 'k1', attempt = 1) => ({ type: 'cancel-driver-rotation', streamKey: 'alpha',
    successorThreadId: null, rotationKey: key, nonAcceptanceEvidence: { launchKey: `rotate:${OWNER}:alpha:g1:r${attempt}`, ...evidence } });
  heldAs(sapply(s, OWNER, nullCancel({ transferCancelReceipt: { transferKey: 'k1', toThreadId: null, coordinatorThreadId: OWNER } })), 'event');
  heldAs(sapply(s, OWNER, { ...nullCancel(), successorThreadId: '' }), 'event');
  ok(sapply(s, OWNER, nullCancel()));
  const alpha = readStreams(s).streams.alpha;
  expect([alpha.pendingLaunch, alpha.cancelledRotations]).toEqual([null, [{ threadId: null, rotationKey: 'k1' }]]);
  expect(sapply(s, OWNER, nullCancel()).out.noop).toBe(true);
  // The next attempt is r2; a prepared launch still needs its exact non-null successor.
  ok(sapply(s, OWNER, reserve('k2')));
  ok(sapply(s, OWNER, prepare('driver-6', 'k2')));
  heldAs(sapply(s, OWNER, nullCancel({ noLocalOffer: true }, 'k2', 2)), 'rotation-conflict');
  ok(sapply(s, OWNER, rotateDriver(D1, 'driver-6', 'k2')));
  // Null never enters the Driver sets: settle, remove and reuse checks see only real threads.
  ok(sapply(s, OWNER, upsert('alpha', { driverThreadId: 'driver-6', rotation: 1, claim: { claimId: 'claim-alpha', generation: 1, state: 'released' },
    ...SETTLED }, RECEIPT)));
  ok(sapply(s, OWNER, { type: 'remove', streamKey: 'alpha' }));
  expect(readStreams(s).retiredStreams[0].retiredDriverThreadIds).toEqual(['driver-6', D1]);
});

// ---- DOC-5: rotation traffic-drain interleavings ----------------------------------------------------------
// Each case drives the real reducer through the Stream rotation recipe in t3-runtime.md and pins where a message
// lands: at the owner that drains it, held with zero writes, or rejected at a retired or wrong recipient.
function inboundTo(kind, seq, to, extra = {}, sender = D1, stream = 'alpha') {
  const text = wire({ kind, ...extra, from: { threadId: sender, tier: 1, role: 'axstack-stream-driver' },
    to: { threadId: to, environmentId: ENV }, stream, seq: String(seq) });
  const itemId = `item-${sender}-${to}-${seq}-${kind}`;
  return { type: 'inbound', message: text, messageId: itemId, self: { threadId: to, environmentId: ENV, tier: 0 },
    native: native(text, { itemId, sender, self: to }) };
}
const unchanged = (path, r, id) => {
  const before = readFileSync(path, 'utf8');
  const out = r();
  heldAs(out, id);
  expect(readFileSync(path, 'utf8')).toBe(before);
};
function rotationCoord() {
  const s = coord();
  ok(adv(s, peer(), { init: true, actor: OWNER }));
  ok(led(s, null, { init: true, actor: OWNER }));
  ok(sapply(s, OWNER, upsert('alpha')));
  return s;
}

test('DOC-5: an in-flight handback during Coordinator rotation waits, never reaches a fenced C1 and lands at C2', () => {
  const s = rotationCoord();
  // Drained before the offer: C1 records it.
  ok(adv(s, inbound('handback', 1), { actor: OWNER }));
  ok(sapply(s, OWNER, { type: 'rotate-offer', toThreadId: 'crd-2', rotationKey: 'c1' }));
  // In flight after the offer: C1 cannot record it, and nothing is written.
  unchanged(s.state, () => adv(s, inbound('handback', 2), { actor: OWNER }), 'rotation-pending');
  ok(sapply(s, 'crd-2', { type: 'rotate-accept', rotationKey: 'c1' }));
  // After accept the fenced C1 stops; C2 never consumes a message addressed to C1.
  unchanged(s.state, () => adv(s, inbound('handback', 2), { actor: OWNER }), 'actor');
  const misrouted = { ...inbound('handback', 2), self: { threadId: 'crd-2', environmentId: ENV, tier: 0 } };
  const before = readFileSync(s.state, 'utf8');
  expect(adv(s, misrouted, { actor: 'crd-2' }).code).toBe(2);
  expect(readFileSync(s.state, 'utf8')).toBe(before);
  // The Driver resends to C2 after the takeover notice; C2 records it.
  ok(adv(s, inboundTo('handback', 3, 'crd-2'), { actor: 'crd-2' }));
  expect(readState(s).lastSenderSeq[`${D1}:alpha`]).toBe(3);
});

test('DOC-5: pause, then abort before or after the offer, and a Driver request reaches the original Coordinator', () => {
  const s = rotationCoord();
  // Confirmed pre-offer abort: no rotate-offer exists, so C1 still owns and records the request.
  ok(adv(s, inbound('request', 1, { ask: 'dependency', expects: 'reply' }), { actor: OWNER }));
  // Offer, then rotate-cancel: the paused Driver resumes and C1 records its next request.
  ok(sapply(s, OWNER, { type: 'rotate-offer', toThreadId: 'crd-2', rotationKey: 'c1' }));
  unchanged(s.state, () => adv(s, inbound('request', 2, { ask: 'info', expects: 'reply' }), { actor: OWNER }), 'rotation-pending');
  ok(sapply(s, OWNER, { type: 'rotate-cancel', rotationKey: 'c1' }));
  ok(adv(s, inbound('request', 2, { ask: 'info', expects: 'reply' }), { actor: OWNER }));
  heldAs(sapply(s, 'crd-2', { type: 'rotate-accept', rotationKey: 'c1' }), 'rotation-conflict');
  expect(readStreams(s).owner.threadId).toBe(OWNER);
});

test('DOC-5: an outstanding Coordinator request to the retiring Driver binds its reply only before rotate-driver', () => {
  const s = rotationCoord();
  const ask = (body) => {
    const r = adv(s, { type: 'send', envelope: { kind: 'request', ask: 'info', expects: 'reply', from: CRD0, to: toD1, stream: 'alpha', body } },
      { actor: OWNER });
    ok(r);
    ok(adv(s, { type: 'sent', id: r.out.id }, { actor: OWNER }));
    return r.out.id;
  };
  const first = ask('status before rotation');
  ok(adv(s, inbound('reply', 1, { re: first }), { actor: OWNER }));
  expect(readState(s).sent.find((x) => x.id === first).fulfilledByReplyId).toBe(`${D1}:alpha:1`);
  // A request still open at rotate-driver can never be answered by the rotated-out Driver.
  const second = ask('status during rotation');
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  ok(sapply(s, OWNER, rotateDriver(D1, 'driver-5', 'k1')));
  unchanged(s.state, () => adv(s, inbound('reply', 2, { re: second }), { actor: OWNER }), 'peer-retired');
  expect(readState(s).sent.find((x) => x.id === second).fulfilledByReplyId).toBe(null);
});

test('DOC-5: pause, offer, cancel, then the old Driver keeps receiving while the cancelled successor is retired', () => {
  const s = rotationCoord();
  ok(sapply(s, OWNER, reserve('k1')));
  ok(sapply(s, OWNER, prepare('driver-5', 'k1')));
  ok(adv(s, peer('driver-5'), { actor: OWNER }));
  ok(sapply(s, OWNER, cancelRotation('driver-5', 'k1', 1)));
  ok(adv(s, inbound('milestone', 1), { actor: OWNER }));
  unchanged(s.state, () => adv(s, inbound('milestone', 1, {}, 'driver-5'), { actor: OWNER }), 'peer-retired');
  // A sibling request to the old Driver still lands in the old Driver's own run state.
  const ds = store();
  const d1 = { threadId: D1, environmentId: ENV, tier: 1, stream: 'alpha' };
  ok(adv(ds, { type: 'peer', threadId: 'driver-2', tier: 1, role: 'axstack-stream-driver', relation: 'sibling', stream: 'beta' }, { init: true }));
  const sib = wire({ kind: 'request', ask: 'dependency', expects: 'reply', from: { threadId: 'driver-2', tier: 1, role: 'axstack-stream-driver' },
    to: { threadId: D1, environmentId: ENV }, stream: 'alpha', seq: '1' });
  ok(adv(ds, { type: 'inbound', message: sib, messageId: 'item-sib-1', self: d1, native: native(sib, { itemId: 'item-sib-1', sender: 'driver-2', self: D1 }) }));
});

test('DOC-5: a sibling request during Driver rotation is consumed only by its addressed owner', () => {
  const ds = store();
  const sibling = { type: 'peer', threadId: 'driver-2', tier: 1, role: 'axstack-stream-driver', relation: 'sibling', stream: 'beta' };
  ok(adv(ds, sibling, { init: true }));
  const req = (to, seq) => wire({ kind: 'request', ask: 'dependency', expects: 'reply', from: { threadId: 'driver-2', tier: 1, role: 'axstack-stream-driver' },
    to: { threadId: to, environmentId: ENV }, stream: 'alpha', seq: String(seq) });
  const deliver = (text, self, itemId) => adv(ds, { type: 'inbound', message: text, messageId: itemId,
    self: { threadId: self, environmentId: ENV, tier: 1, stream: 'alpha' }, native: native(text, { itemId, sender: 'driver-2', self }) });
  // Before the drain acknowledgement the old Driver records the request.
  ok(deliver(req(D1, 1), D1, 'item-s1'));
  // After transfer --accept the successor adopts msg-state.json; a delayed request addressed to the old Driver holds.
  const late = req(D1, 2);
  const before = readFileSync(ds.state, 'utf8');
  expect(deliver(late, 'driver-5', 'item-s2').code).toBe(2);
  expect(readFileSync(ds.state, 'utf8')).toBe(before);
  // The sibling resumes against the successor after the Coordinator's notice.
  ok(deliver(req('driver-5', 3), 'driver-5', 'item-s3'));
});

test('DOC-5: pause, then a pre-offer Driver rotation abort leaves the original Driver as the only live sender', () => {
  const s = rotationCoord();
  ok(sapply(s, OWNER, reserve('k1')));
  // T3 rejected the launch before any thread existed.
  ok(sapply(s, OWNER, { type: 'cancel-driver-rotation', streamKey: 'alpha', successorThreadId: null, rotationKey: 'k1',
    nonAcceptanceEvidence: { launchKey: `rotate:${OWNER}:alpha:g1:r1`, noLocalOffer: true } }));
  ok(adv(s, inbound('request', 1, { ask: 'info', expects: 'reply' }), { actor: OWNER }));
  // A pre-offer abort of a launched successor retires only that successor.
  ok(sapply(s, OWNER, reserve('k2')));
  ok(sapply(s, OWNER, cancelRotation('driver-6', 'k2', 2, { noLocalOffer: true })));
  ok(adv(s, peer('driver-6'), { actor: OWNER }));
  ok(adv(s, inbound('milestone', 2), { actor: OWNER }));
  unchanged(s.state, () => adv(s, inbound('milestone', 1, {}, 'driver-6'), { actor: OWNER }), 'peer-retired');
  expect(readStreams(s).streams.alpha.driverThreadId).toBe(D1);
  // After the abort a sibling's request reaches the original Driver's own run state; the cancelled successor cannot consume it.
  const ds = store();
  ok(adv(ds, { type: 'peer', threadId: 'driver-2', tier: 1, role: 'axstack-stream-driver', relation: 'sibling', stream: 'beta' }, { init: true }));
  const req = wire({ kind: 'request', ask: 'dependency', expects: 'reply', from: { threadId: 'driver-2', tier: 1, role: 'axstack-stream-driver' },
    to: { threadId: D1, environmentId: ENV }, stream: 'alpha', seq: '1' });
  const deliver = (self, itemId) => adv(ds, { type: 'inbound', message: req, messageId: itemId,
    self: { threadId: self, environmentId: ENV, tier: 1, stream: 'alpha' }, native: native(req, { itemId, sender: 'driver-2', self }) });
  const before = readFileSync(ds.state, 'utf8');
  expect(deliver('driver-6', 'item-pre-6').code).toBe(2);
  expect(readFileSync(ds.state, 'utf8')).toBe(before);
  ok(deliver(D1, 'item-pre-1'));
  expect(readState(ds).seen.map((x) => [x.senderThreadId, x.id])).toEqual([['driver-2', 'driver-2:alpha:1']]);
});

test('DOC-5: a mismatched pre-prepare cancel never fences stream B\'s live Driver', () => {
  const s = rotationCoord();
  ok(sapply(s, OWNER, upsert('beta', BETA)));
  ok(adv(s, peer('driver-2', 'beta'), { actor: OWNER }));
  ok(sapply(s, OWNER, reserve('k1')));
  unchanged(streamsPath(s), () => sapply(s, OWNER, cancelRotation('driver-2', 'k1', 1, { noLocalOffer: true })), 'rotation-conflict');
  expect(readStreams(s).streams.alpha.cancelledRotations).toEqual([]);
  ok(adv(s, inbound('milestone', 1, {}, 'driver-2', 'beta'), { actor: OWNER }));
});
