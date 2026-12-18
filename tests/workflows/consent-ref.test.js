import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as consentRef from '../../skills/axstack/scripts/consent-ref.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/consent-ref.js`;
const NOW = '2026-12-18T12:00:00Z';
const FAR = '2999-12-31T00:00:00Z';
const TERMS = ['source', 'author', 'quote', 'scope', 'expiry', 'revocation'];
const SECRET = 'SECRET-SENTINEL-41';
const SOURCE = 'You may merge sample-dev/sample-repo into dev without asking again.';
const SHORT = 'Merge sample-dev/sample-repo into dev.';
const dir = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/consent-ref-`);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(args, input, cwd = dir) {
  const child = Bun.spawnSync([process.execPath, '--no-env-file', script, ...args], {
    cwd, stdin: input === undefined ? 'ignore' : Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)),
  });
  return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}

function check(input) {
  const result = run(['check', '--input', '-', '--json'], input);
  const out = result.code === 1 ? null : JSON.parse(result.stdout);
  const states = out ? Object.fromEntries(out.terms.map(t => [t.term, t.state])) : null;
  return { ...result, out, states };
}

// In-process main with an injected clock, so that expiry boundaries are exact and clock reads are counted.
let seq = 0;
function checkAt(payload, nowIso = NOW) {
  const path = `${dir}/input-${++seq}.json`;
  writeFileSync(path, typeof payload === 'string' ? payload : JSON.stringify(payload));
  let stdout = '';
  let stderr = '';
  let reads = 0;
  const code = consentRef.main(['check', '--input', path, '--json'], {
    stdout: t => { stdout += t; }, stderr: t => { stderr += t; }, now: () => { reads++; return Date.parse(nowIso); },
  });
  const out = code === 1 ? null : JSON.parse(stdout);
  const states = out ? Object.fromEntries(out.terms.map(t => [t.term, t.state])) : null;
  return { code, stdout, stderr, reads, states };
}

// Items mirror a captured t3_thread_read: extra T3 fields are present and ignored.
const item = (position, patch = {}) => ({
  position, visibility: 'local', sourceThreadId: 'thread-owner-1', itemId: `item-${position}`, runId: 'run-1',
  messageId: `msg-${position}`, createdBy: 'user', creationSource: 'web', type: 'user_message', status: 'completed',
  title: null, text: 'Morning.', textTruncated: false, nextTextOffset: null, updatedAt: '2026-12-17T09:00:00Z', ...patch,
});
// Later items carry provenance that proves they are not the owner.
const items = (text = SOURCE) => [
  item(1, { text: 'Stop every merge until I say so.' }),
  item(2, { text }),
  item(3, { createdBy: 'agent', creationSource: 'mcp', senderThreadId: 'thread-parent-0', text: 'Relay: merge into main.' }),
  item(4, { createdBy: 'agent', creationSource: 'provider', type: 'assistant_message', text: 'Noted.' }),
  item(5, { createdBy: 'system', creationSource: 'provider', type: 'checkpoint', text: 'checkpoint' }),
  item(6, { createdBy: undefined, creationSource: undefined, type: 'command_execution', text: '$ ls' }),
];
const read = (list = items(), patch = {}) => ({
  thread: { threadId: 'thread-owner-1', projectId: 'project-1', status: 'completed', title: 'Owner chat' },
  recentRuns: [], items: list, hasMore: false, nextPosition: null, ...patch,
});
const reference = (patch = {}) => ({
  action: 'merge', repo: 'sample-dev/sample-repo', target: 'dev', quote: SOURCE,
  source: { threadId: 'thread-owner-1', messageId: 'msg-2' }, expiresAt: FAR, ...patch,
});
// The t3_thread_read arguments that produced the read: an unfiltered read from the start of the thread.
const REQUEST = { threadId: 'thread-owner-1', view: 'messages', afterPosition: -1 };
const input = (refPatch = {}, list = items(), readPatch = {}) => ({
  reference: reference(refPatch), request: REQUEST, read: read(list, readPatch),
});
const requested = (request, list = items()) => ({ ...input({}, list), request });
// Paired mutation: the owner text and the quote change together while the reference stays fixed.
const paired = (text, refPatch = {}) => input({ quote: text, ...refPatch }, items(text));

function expectNoPass(result) {
  expect(result.code).not.toBe(0);
  expect(result.stdout + result.stderr).not.toContain(SECRET);
}

test('help documents flags, schema, templates, terms, effects and no authority', () => {
  const { code, stdout } = run(['--help']);
  expect(code).toBe(0);
  for (const word of ['check', '--input', '--json', 'reference', 'read', 'items', 'position', 'messageId',
    'creationSource', 'web', 'mobile', 'server', 'provider', 'mcp', 'title', 'status', 'clock',
    'textTruncated', 'hasMore', 'createdBy', 'user_message', 'expiresAt', 'RFC 3339', 'request', 'itemId',
    'textOffset', 'beforePosition', 'afterPosition', 'visibility', 'sourceThreadId', 'at most three fraction digits',
    'You may {action} {repo} into {target} without asking again.', '{Action} {repo} into {target}.',
    'writes nothing', 'never grants authority', 'fleet brief --grant']) {
    expect(stdout).toContain(word);
  }
  expect(stdout).toContain(TERMS.join(', '));
  expect(stdout).not.toContain('--now');
});

test('an exact supported consent passes as evidence only', () => {
  for (const text of [SOURCE, SHORT]) {
    const { code, out } = check(paired(text));
    expect(code).toBe(0);
    expect(out).toMatchObject({ schemaVersion: 1, tool: 'consent-ref', mode: 'check', grantsAuthority: false });
    expect(out.terms.map(t => t.term)).toEqual(TERMS);
    expect(out.terms.every(t => t.state === 'pass')).toBe(true);
  }
});

test('earlier owner messages and later agent or system items do not affect the result', () => {
  const shuffled = [item(9, { createdBy: 'agent', creationSource: 'provider', text: 'later' }), ...items().reverse()];
  expect(check(input({}, shuffled)).code).toBe(0);
  const standing = check(input({ expiresAt: undefined }));
  expect(standing.code).toBe(0);
  expect(standing.states.expiry).toBe('n/a');
});

test('mutation table: changed owner words never pass while the reference stays fixed', () => {
  const rows = [
    SOURCE.replace('into dev ', 'into dev+x '),
    SOURCE.replace('into dev ', 'into devβ '),
    SOURCE.replace('into dev ', 'into dev,preview '),
    SOURCE.replace('into dev ', 'into dev.x '),
    `${SOURCE} `,
    ` ${SOURCE}`,
    SOURCE.replace('merge ', 'merge  '),
    SOURCE.replace('merge ', 'merge\n'),
    `${SOURCE}\n`,
    SOURCE.replace('again.', 'again, but ask me before main.'),
    SOURCE.replace('into dev', 'from dev into main'),
    'May I merge sample-dev/sample-repo into dev without asking again?',
    'Merge sample-dev/sample-repo into dev?',
    'Do not merge sample-dev/sample-repo into dev.',
    'You may not merge sample-dev/sample-repo into dev without asking again.',
    SOURCE.replace('sample-repo', 'sample-repo-sandbox'),
    SOURCE.replace('merge', 'unmerge'),
    SOURCE.replace('You may', `You may ${SECRET}`),
  ];
  for (const text of rows) {
    const result = check(paired(text));
    expectNoPass(result);
    expect(result.states.scope).toBe('unknown');
  }
  for (const [text, refPatch] of [
    [SOURCE.replace('again.', 'again, but ask me before main.'), { target: 'main' }],
    [SOURCE.replace('into dev', 'from dev into main'), { target: 'main' }],
  ]) expectNoPass(check(paired(text, refPatch)));
});

test('mutation table: a quote that is not the whole message fails', () => {
  for (const quote of [`${SOURCE} `, SOURCE.slice(0, -1), 'merge sample-dev/sample-repo into dev', SOURCE.toLowerCase()]) {
    const result = check(input({ quote }));
    expectNoPass(result);
    expect(result.states.quote).toBe('fail');
  }
});

test('mutation table: an incomplete or ambiguous read is unknown', () => {
  const at = (position, patch) => items().map(i => i.position === position ? { ...i, ...patch } : i);
  const rows = [
    [{}, at(2, { textTruncated: true })],
    [{}, at(2, { textTruncated: undefined })],
    [{}, at(2, { textTruncated: 'false' })],
    [{}, items(), { hasMore: true }],
    [{}, items(), { hasMore: undefined }],
    [{}, [...items(), item(8, { messageId: 'msg-2', text: SOURCE })]],
    [{}, [item(8, { messageId: 'msg-2', createdBy: 'agent', text: SOURCE }), ...items()]],
    [{ source: { threadId: 'thread-owner-1', messageId: 'msg-9' } }, items()],
    [{}, at(3, { position: 2 })],
    [{}, at(2, { position: '2' })],
    [{}, at(2, { createdBy: undefined })],
  ];
  for (const [refPatch, list, readPatch] of rows) {
    const result = check(input(refPatch, list, readPatch));
    expectNoPass(result);
    expect(result.states.source === 'unknown' || result.states.author === 'unknown').toBe(true);
  }
  const foreign = check(input({}, items(), { thread: { threadId: 'thread-other-2' } }));
  expectNoPass(foreign);
  expect(foreign.states.source).toBe('fail');
});

test('an agent relay or non-user source never passes author', () => {
  for (const patch of [{ createdBy: 'agent' }, { createdBy: 'system' }, { type: 'assistant_message' }, { type: undefined }]) {
    const list = items().map(i => i.position === 2 ? { ...i, ...patch } : i);
    const result = check(input({}, list));
    expectNoPass(result);
    expect(result.states.author).not.toBe('pass');
  }
});

test('any later possible-owner item makes revocation unknown whatever it says', () => {
  for (const later of [
    { text: 'Thanks!' },
    { text: 'Actually, leave it alone.' },
    { text: '' },
    { text: 'You no\nlonger have permission', textTruncated: true },
    { createdBy: undefined, text: 'ok' },
    { createdBy: 'owner', text: 'ok' },
  ]) {
    const result = check(input({}, [...items(), item(7, later)]));
    expectNoPass(result);
    expect(result.states.revocation).toBe('unknown');
  }
});

test('expiry only shortens and a past expiry fails', () => {
  for (const expiresAt of ['2026-12-18T11:59:59Z', NOW]) {
    const result = checkAt(input({ expiresAt }));
    expect(result.code).toBe(2);
    expect(result.states.expiry).toBe('fail');
  }
  expect(checkAt(input({ expiresAt: '2026-12-18T12:00:01Z' })).code).toBe(0);
  expect(check(input({ expiresAt: '2000-01-01T00:00:00Z' })).states.expiry).toBe('fail');
});

test('round 2: dev+preview and devβ do not pass for target dev', () => {
  for (const name of ['dev+preview', 'devβ']) expectNoPass(check(paired(SOURCE.replace('into dev ', `into ${name} `))));
});

test('round 2: a truncated source or later owner message does not pass', () => {
  expectNoPass(check(input({}, items().map(i => i.position === 2 ? { ...i, textTruncated: true } : i))));
  expectNoPass(check(input({}, [...items(), item(7, { text: 'Stop', textTruncated: true })])));
});

test('round 2: whitespace-varied revocations are held', () => {
  for (const text of ['You no\nlonger have permission', 'Do  not merge']) {
    expect(check(input({}, [...items(), item(7, { text })])).states.revocation).toBe('unknown');
  }
});

test('round 2: a quote with an invented trailing space fails', () => {
  expect(check(input({ quote: `${SOURCE} ` })).states.quote).toBe('fail');
});

test('round 2: duplicate source ids with conflicting attribution are unknown in either order', () => {
  const relay = item(8, { messageId: 'msg-2', createdBy: 'agent', text: SOURCE });
  for (const list of [[...items(), relay], [relay, ...items()]]) {
    const result = check(input({}, list));
    expectNoPass(result);
    expect(result.states.source).toBe('unknown');
  }
});

test('round 2: non-ISO and impossible times are invalid input', () => {
  for (const expiresAt of ['2026-02-30T00:00:00Z', '2026-12-31', '2026-12-31T24:00:00Z', 'December 31 2026', '2026-12-31t00:00:00z']) {
    expect(check(input({ expiresAt })).code).toBe(1);
  }
  expect(checkAt(input({ expiresAt: '2028-02-29T00:00:00+05:30' })).code).toBe(0);
});

test('a malformed reference is invalid input and never echoes its values', () => {
  const rows = [
    { action: 'release' }, { action: 'Merge' }, { action: ['merge'] },
    { repo: 'sample-repo' }, { repo: `sample-dev/${SECRET}/x` }, { repo: 7 },
    { target: 'dev..main' }, { target: 'dev ' }, { target: `${SECRET}.lock` }, { target: '' },
    { quote: [SOURCE] }, { source: undefined }, { source: { threadId: 'thread-owner-1' } },
    { extra: SECRET }, { expiresAt: SECRET },
  ];
  for (const patch of rows) {
    const result = run(['check', '--input', '-', '--json'], input(patch));
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  }
  const secretText = check(input({}, [...items().slice(0, 2), item(3, { createdBy: 'agent', text: SECRET })]));
  expect(secretText.stdout + secretText.stderr).not.toContain(SECRET);
});

test('round 3: evidence never echoes reference values', () => {
  const secretId = `msg-${SECRET}`;
  const list = items().map(i => i.position === 2 ? { ...i, messageId: secretId } : i);
  const source = { threadId: 'thread-owner-1', messageId: secretId };
  for (const json of [true, false]) {
    const args = ['check', '--input', '-', ...(json ? ['--json'] : [])];
    for (const [payload, code] of [
      [input({ source }, list), 0],
      [input({ source }, items()), 2],
      [input({ source }, list, { hasMore: true }), 2],
      [input({ source: { threadId: 'thread-other-2', messageId: secretId } }, list), 2],
    ]) {
      const result = run(args, payload);
      expect(result.code).toBe(code);
      expect(result.stdout + result.stderr).not.toContain(SECRET);
      expect(result.stdout).not.toContain(FAR);
    }
  }
});

test('round 3: unknown, valueless or repeated flags are refused without echo', () => {
  const base = ['check', '--input', '-'];
  for (const extra of [[`--${SECRET}`], [`--${SECRET}`, 'x'], [SECRET], ['--input', '-'], ['--json', '--json']]) {
    const result = run([...base, ...extra], input());
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  }
});

test('round 3: times with more than millisecond precision are invalid input', () => {
  expect(check(input({ expiresAt: '2999-12-31T00:00:00.0001Z' })).code).toBe(1);
  expect(checkAt(input({ expiresAt: '2026-12-18T12:00:00.001Z' })).code).toBe(0);
  expect(checkAt(input({ expiresAt: '2026-12-18T12:00:00.000Z' })).code).toBe(2);
});

test('split review: an itemId, offset or bounded read is unknown', () => {
  const rows = [
    requested({ threadId: 'thread-owner-1', itemId: 'item-2' }, [item(2, { text: SOURCE })]),
    requested({ threadId: 'thread-owner-1', itemId: 'item-2', textOffset: 4 }, [item(2, { text: SHORT })]),
    requested({ threadId: 'thread-owner-1', textOffset: 0 }),
    requested({ threadId: 'thread-owner-1', beforePosition: 9 }),
    requested({ threadId: 'thread-owner-1', afterPosition: 2 }),
    requested({ threadId: 'thread-owner-1', afterPosition: 4 }),
    requested({ threadId: 'thread-other-2', afterPosition: -1 }),
    { reference: reference(), read: read() },
    input({}, items().map(i => i.position === 2 ? { ...i, nextTextOffset: 40 } : i)),
  ];
  for (const payload of rows) {
    const result = check(payload);
    expectNoPass(result);
    expect(result.states.source).toBe('unknown');
  }
});

test('split review: an unfiltered read from before the source through the latest item passes', () => {
  for (const request of [
    REQUEST, { threadId: 'thread-owner-1', afterPosition: 1 }, { threadId: 'thread-owner-1' },
    { threadId: 'thread-owner-1', view: 'activity', limit: 100, maxCharsPerItem: 20000, runLimit: 5, environmentId: 'env-1' },
  ]) expect(check(requested(request)).code).toBe(0);
});

test('split review: a malformed request is invalid input without echo', () => {
  for (const request of [[], { threadId: 'thread-owner-1', extra: SECRET }, { threadId: 'thread-owner-1', afterPosition: '1' },
    { threadId: 'thread-owner-1', view: SECRET }, { threadId: 7 }, { afterPosition: -1 }]) {
    const result = run(['check', '--input', '-', '--json'], requested(request));
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  }
});

test('split review: an inherited or foreign-origin source item is unknown', () => {
  for (const patch of [{ visibility: 'inherited' }, { visibility: undefined }, { sourceThreadId: 'thread-parent-0' }]) {
    const result = check(input({}, items().map(i => i.position === 2 ? { ...i, ...patch } : i)));
    expectNoPass(result);
    expect(result.states.source).toBe('unknown');
  }
  const absent = check(input({}, items().map(i => i.position === 2 ? { ...i, sourceThreadId: undefined } : i)));
  expect(absent.code).toBe(2);
  expect(absent.states.source).toBe('unknown');
});

test('split review: --help counts only alone or after check', () => {
  expect(run(['--help']).code).toBe(0);
  expect(run(['check', '--help']).code).toBe(0);
  for (const args of [['check', '--input', '-', '--help'], ['check', '--input', '-', '--now', '--help', '--json'],
    ['check', `--${SECRET}`, '--help'], ['--help', 'check'], ['grant', '--help']]) {
    const result = run(args, input());
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  }
});

// The key set and enum values of a live t3_thread_read phone-typed owner message; every other value is synthetic.
const CAPTURED_OWNER_ITEM = {
  position: 4, visibility: 'local', sourceThreadId: 'thread-owner-1', itemId: 'turn-item:message:item-4',
  runId: 'run:thread:thread-owner-1:ordinal:1', messageId: 'message-4', createdBy: 'user', creationSource: 'mobile',
  type: 'user_message', status: 'completed', title: null, text: 'synthetic', textTruncated: true, nextTextOffset: 4,
  updatedAt: '2026-01-01T00:00:00.000Z',
};

// This inventory is written here on purpose, independent of the production table.
const PINNED = { visibility: 'local', sourceThreadId: 'thread-owner-1', createdBy: 'user', type: 'user_message',
  status: 'completed', creationSource: 'web', title: null, textTruncated: false };
const TYPED = { position: 'x', messageId: 7, itemId: 7, runId: 7, updatedAt: 7, text: 7 };
const VALUES = [null, '', 'other', 0, 1, true, false, {}, [], 'thread-foreign-9', SECRET];
const withSource = mutate => input({}, items().map(i => (i.position === 2 ? mutate({ ...i }) : i)));
const without = key => s => { delete s[key]; return s; };
const setKey = (key, value) => s => { Object.defineProperty(s, key, { value, enumerable: true, writable: true, configurable: true }); return s; };

function expectUnknownSource(result) {
  expect(result.code).toBe(2);
  expect(result.states.source).toBe('unknown');
  expect(result.stdout + result.stderr).not.toContain(SECRET);
}

test('council: every pinned field of the source item must hold its exact value', () => {
  for (const [key, value] of Object.entries(PINNED)) {
    expectUnknownSource(checkAt(withSource(without(key))));
    for (const other of VALUES.filter(v => !Object.is(v, value))) expectUnknownSource(checkAt(withSource(setKey(key, other))));
  }
  for (const value of [0, 5, '', {}, true, SECRET]) expectUnknownSource(checkAt(withSource(setKey('nextTextOffset', value))));
  for (const mutate of [without('nextTextOffset'), setKey('nextTextOffset', null)]) expect(checkAt(withSource(mutate)).code).toBe(0);
});

test('council: type-only source fields must be present with their type', () => {
  for (const [key, wrong] of Object.entries(TYPED)) {
    for (const mutate of [without(key), setKey(key, wrong), setKey(key, null), setKey(key, {}), setKey(key, [])]) {
      const result = checkAt(withSource(mutate));
      expect(result.code).toBe(2);
      expect(result.states.source).toBe('unknown');
    }
  }
});

test('council: any key outside the table makes the source unknown', () => {
  for (const key of ['__proto__', 'senderThreadId', 'forwardedFrom', 'zq7Xw']) {
    for (const value of [null, SECRET, 0, {}, { threadId: SECRET }]) expectUnknownSource(checkAt(withSource(setKey(key, value))));
  }
});

test('council: the owner table keys equal a live capture of an owner item', () => {
  expect(Object.keys(consentRef.SOURCE_ITEM_TABLE ?? {}).sort()).toEqual(Object.keys(CAPTURED_OWNER_ITEM).sort());
  expect(consentRef.OWNER_CREATION_SOURCES).toEqual(['web', 'mobile']);
  const captured = { ...CAPTURED_OWNER_ITEM, position: 2, messageId: 'msg-2', text: SOURCE, textTruncated: false, nextTextOffset: null };
  expect(checkAt(input({}, items().map(i => (i.position === 2 ? captured : i)))).code).toBe(0);
});

test('council: a relayed mcp item with a foreign sender is not a consent source', () => {
  for (const patch of [{ creationSource: 'mcp', senderThreadId: 'thread-parent-0' }, { creationSource: 'mcp' },
    { creationSource: 'server' }, { creationSource: 'provider' }]) {
    expectUnknownSource(checkAt(withSource(s => ({ ...s, ...patch }))));
  }
});

test('council: later items are skipped only on positive proof of a non-owner', () => {
  const later = patch => checkAt(input({}, [...items(), item(7, { text: 'ok', ...patch })]));
  for (const patch of [{ createdBy: 'agent', creationSource: 'provider' }, { createdBy: 'agent', creationSource: 'mcp' },
    { createdBy: 'system', creationSource: 'mcp' }, { createdBy: undefined, creationSource: undefined },
    { createdBy: null, creationSource: null }]) {
    expect(later(patch).code).toBe(0);
  }
  for (const patch of [{ createdBy: 'user', creationSource: 'server' }, { createdBy: 'user', creationSource: 'web' },
    { createdBy: 'user', creationSource: 'mobile' }, { createdBy: 'agent', creationSource: 'web' },
    { createdBy: 'agent', creationSource: undefined }, { createdBy: undefined, creationSource: 'provider' },
    { createdBy: 'system', creationSource: 'server' }, { createdBy: 'owner', creationSource: 'provider' }]) {
    const result = later(patch);
    expect(result.code).toBe(2);
    expect(result.states.revocation).toBe('unknown');
  }
});

test('council: --now is refused as invalid usage', () => {
  for (const now of [NOW, '2000-01-01T00:00:00Z']) {
    expect(run(['check', '--input', '-', '--now', now], input()).code).toBe(1);
  }
});

test('council: the injected clock is read exactly once, after the input decodes', () => {
  expect(checkAt(input()).reads).toBe(1);
  expect(checkAt('{').reads).toBe(0);
  expect(checkAt(input({ expiresAt: NOW })).states.expiry).toBe('fail');
});

test('council: consent that expires while input arrives fails on the real clock', async () => {
  const expiresAt = new Date(Date.now() + 150).toISOString();
  const child = Bun.spawn([process.execPath, '--no-env-file', script, 'check', '--input', '-', '--json'],
    { cwd: dir, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  await Bun.sleep(300);
  child.stdin.write(JSON.stringify(input({ expiresAt })));
  child.stdin.end();
  const code = await child.exited;
  const out = JSON.parse(await new Response(child.stdout).text());
  expect(code).toBe(2);
  expect(out.terms[4]).toMatchObject({ term: 'expiry', state: 'fail' });
});

test('the check writes nothing and leaves its input untouched', () => {
  const work = mkdtempSync(`${dir}/cwd-`);
  const path = `${work}/input.json`;
  const bytes = JSON.stringify(input());
  writeFileSync(path, bytes);
  const { code, stdout } = run(['check', '--input', path], undefined, work);
  expect(code).toBe(0);
  expect(readdirSync(work)).toEqual(['input.json']);
  expect(readFileSync(path, 'utf8')).toBe(bytes);
  for (const term of TERMS) expect(stdout).toContain(`${term} pass`);
  expect(stdout).toContain('grantsAuthority false');
});

test('invalid input or usage exits 1', () => {
  expect(run(['check', '--input', '-'], '{').code).toBe(1);
  expect(run(['check', '--input', '-'], '[]').code).toBe(1);
  expect(run(['check', '--input', '-'], { reference: reference() }).code).toBe(1);
  expect(run(['check'], input()).code).toBe(1);
  expect(run(['grant', '--input', '-'], input()).code).toBe(1);
  expect(run(['check', '--input', '-', '--write'], input()).code).toBe(1);
});
