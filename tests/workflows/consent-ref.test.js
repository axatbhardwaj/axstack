import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const script = `${import.meta.dir}/../../skills/axstack/scripts/consent-ref.js`;
const NOW = '2026-12-18T12:00:00Z';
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
  const result = run(['check', '--input', '-', '--now', NOW, '--json'], input);
  const out = result.code === 1 ? null : JSON.parse(result.stdout);
  const states = out ? Object.fromEntries(out.terms.map(t => [t.term, t.state])) : null;
  return { ...result, out, states };
}

// Items mirror a captured t3_thread_read: extra T3 fields are present and ignored.
const item = (position, patch = {}) => ({
  position, visibility: 'local', sourceThreadId: 'thread-owner-1', itemId: `item-${position}`, runId: 'run-1',
  messageId: `msg-${position}`, createdBy: 'user', creationSource: 'web', type: 'user_message', status: 'completed',
  title: null, text: 'Morning.', textTruncated: false, nextTextOffset: null, updatedAt: '2026-12-17T09:00:00Z', ...patch,
});
const items = (text = SOURCE) => [
  item(1, { text: 'Stop every merge until I say so.' }),
  item(2, { text }),
  item(3, { createdBy: 'agent', text: 'Relay from owner: merge sample-dev/other-repo into main.' }),
  item(4, { createdBy: 'agent', type: 'assistant_message', text: 'Noted.' }),
  item(5, { createdBy: 'system', type: 'checkpoint', text: 'checkpoint' }),
];
const read = (list = items(), patch = {}) => ({
  thread: { threadId: 'thread-owner-1', projectId: 'project-1', status: 'completed', title: 'Owner chat' },
  recentRuns: [], items: list, hasMore: false, nextPosition: null, ...patch,
});
const reference = (patch = {}) => ({
  action: 'merge', repo: 'sample-dev/sample-repo', target: 'dev', quote: SOURCE,
  source: { threadId: 'thread-owner-1', messageId: 'msg-2' }, expiresAt: '2026-12-31T00:00:00Z', ...patch,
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
  for (const word of ['check', '--input', '--now', '--json', 'reference', 'read', 'items', 'position', 'messageId',
    'textTruncated', 'hasMore', 'createdBy', 'user_message', 'expiresAt', 'RFC 3339', 'request', 'itemId',
    'textOffset', 'beforePosition', 'afterPosition', 'visibility', 'sourceThreadId', 'at most three fraction digits',
    'You may {action} {repo} into {target} without asking again.', '{Action} {repo} into {target}.',
    'writes nothing', 'never grants authority', 'fleet brief --grant']) {
    expect(stdout).toContain(word);
  }
  expect(stdout).toContain(TERMS.join(', '));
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
  const shuffled = [item(9, { createdBy: 'agent', text: 'later relay' }), ...items().reverse()];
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
    [{}, [...items(), item(6, { messageId: 'msg-2', text: SOURCE })]],
    [{}, [item(6, { messageId: 'msg-2', createdBy: 'agent', text: SOURCE }), ...items()]],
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
    const result = check(input({ expiresAt }));
    expectNoPass(result);
    expect(result.states.expiry).toBe('fail');
  }
  expect(check(input({ expiresAt: '2026-12-18T12:00:01Z' })).code).toBe(0);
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
  const relay = item(6, { messageId: 'msg-2', createdBy: 'agent', text: SOURCE });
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
  for (const now of ['2026-02-29T00:00:00Z', '2026-12-18 12:00:00Z', '1734523200']) {
    expect(run(['check', '--input', '-', '--now', now], input()).code).toBe(1);
  }
  expect(run(['check', '--input', '-', '--now', '2028-02-29T00:00:00+05:30', '--json'], input()).code).toBe(2);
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
    const result = run(['check', '--input', '-', '--now', NOW, '--json'], input(patch));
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
    const args = ['check', '--input', '-', '--now', NOW, ...(json ? ['--json'] : [])];
    for (const [payload, code] of [
      [input({ source }, list), 0],
      [input({ source }, items()), 2],
      [input({ source }, list, { hasMore: true }), 2],
      [input({ source: { threadId: 'thread-other-2', messageId: secretId } }, list), 2],
    ]) {
      const result = run(args, payload);
      expect(result.code).toBe(code);
      expect(result.stdout + result.stderr).not.toContain(SECRET);
      expect(result.stdout).not.toContain('2026-12-31T00:00:00Z');
    }
  }
});

test('round 3: unknown, valueless or repeated flags are refused without echo', () => {
  const base = ['check', '--input', '-', '--now', NOW];
  for (const extra of [[`--${SECRET}`], [`--${SECRET}`, 'x'], [SECRET], ['--now', NOW], ['--input', '-']]) {
    const result = run([...base, ...extra], input());
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  }
});

test('round 3: times with more than millisecond precision are invalid input', () => {
  expect(check(input({ expiresAt: '2026-12-31T00:00:00.0001Z' })).code).toBe(1);
  expect(run(['check', '--input', '-', '--now', '2026-12-18T12:00:00.0001Z'], input()).code).toBe(1);
  expect(check(input({ expiresAt: '2026-12-18T12:00:00.001Z' })).code).toBe(0);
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
    const result = run(['check', '--input', '-', '--now', NOW, '--json'], requested(request));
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
  expect(check(input({}, items().map(i => i.position === 2 ? { ...i, sourceThreadId: undefined } : i))).code).toBe(0);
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

test('the check writes nothing and leaves its input untouched', () => {
  const work = mkdtempSync(`${dir}/cwd-`);
  const path = `${work}/input.json`;
  const bytes = JSON.stringify(input());
  writeFileSync(path, bytes);
  const { code, stdout } = run(['check', '--input', path, '--now', NOW], undefined, work);
  expect(code).toBe(0);
  expect(readdirSync(work)).toEqual(['input.json']);
  expect(readFileSync(path, 'utf8')).toBe(bytes);
  for (const term of TERMS) expect(stdout).toContain(`${term} pass`);
  expect(stdout).toContain('grantsAuthority false');
});

test('invalid input or usage exits 1', () => {
  expect(run(['check', '--input', '-', '--now', NOW], '{').code).toBe(1);
  expect(run(['check', '--input', '-', '--now', NOW], '[]').code).toBe(1);
  expect(run(['check', '--input', '-', '--now', NOW], { reference: reference() }).code).toBe(1);
  expect(run(['check'], input()).code).toBe(1);
  expect(run(['grant', '--input', '-'], input()).code).toBe(1);
  expect(run(['check', '--input', '-', '--write'], input()).code).toBe(1);
});
