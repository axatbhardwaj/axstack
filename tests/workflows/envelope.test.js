import { afterAll, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';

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
    '--expected-sha256', '--init', '--event', 'msg-state.json', 'progress.md', '.lock', '.tmp', 'fsync', 'cleanup']) {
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
