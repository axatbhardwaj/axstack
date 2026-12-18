import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const script = `${import.meta.dir}/../../skills/axstack/scripts/consent-ref.js`;
const NOW = '2026-12-18T12:00:00Z';
const TERMS = ['source', 'author', 'quote', 'scope', 'expiry', 'revocation'];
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
  const out = result.stdout ? JSON.parse(result.stdout) : null;
  const states = out ? Object.fromEntries(out.terms.map(t => [t.term, t.state])) : null;
  return { ...result, out, states };
}

const message = (id, createdBy, text, createdAt, type = 'user_message') => ({ id, createdBy, type, text, createdAt });
const messages = () => [
  message('m1', 'user', 'You may merge sample-dev/sample-repo into dev without asking again.', '2026-12-17T09:00:00Z'),
  message('m2', 'agent', 'Relay from owner: merge sample-dev/other-repo into main is fine.', '2026-12-17T10:00:00Z'),
  message('m3', 'agent', 'Noted, I will merge sample-dev/sample-repo into dev.', '2026-12-17T10:05:00Z', 'assistant_message'),
];
const reference = (patch = {}) => ({
  action: 'merge', repo: 'sample-dev/sample-repo', target: 'dev', quote: 'merge sample-dev/sample-repo into dev',
  expiresAt: '2026-12-31T00:00:00Z', source: { threadId: 'thread-owner-1', messageId: 'm1' }, ...patch,
});
const input = (refPatch = {}, extra = [], threadId = 'thread-owner-1') => ({
  reference: reference(refPatch), thread: { threadId, messages: [...messages(), ...extra] },
});

test('help documents flags, schema, terms, effects and no authority', () => {
  const { code, stdout } = run(['--help']);
  expect(code).toBe(0);
  for (const word of ['check', '--input', '--now', '--json', 'createdBy', 'messageId', 'expiresAt', 'quote',
    'revoke', 'writes nothing', 'never grants authority', 'fleet brief --grant']) {
    expect(stdout).toContain(word);
  }
  expect(stdout).toContain(TERMS.join(', '));
});

test('a verbatim in-scope user quote passes as evidence only', () => {
  const { code, out } = check(input());
  expect(code).toBe(0);
  expect(out).toMatchObject({ schemaVersion: 1, tool: 'consent-ref', mode: 'check', grantsAuthority: false });
  expect(out.terms.map(t => t.term)).toEqual(TERMS);
  expect(out.terms.every(t => t.state === 'pass')).toBe(true);
});

test('a quote from a relayed agent message exits 2', () => {
  const { code, states, out } = check(input({
    repo: 'sample-dev/other-repo', target: 'main', quote: 'merge sample-dev/other-repo into main',
    source: { threadId: 'thread-owner-1', messageId: 'm2' },
  }));
  expect(code).toBe(2);
  expect(states).toMatchObject({ source: 'pass', author: 'fail', quote: 'pass' });
  expect(out.grantsAuthority).toBe(false);
});

test('a user-authored message of another type fails author', () => {
  const typed = type => ({ reference: reference(), thread: { threadId: 'thread-owner-1',
    messages: messages().map(m => m.id === 'm1' ? { ...m, type } : m) } });
  for (const type of ['assistant_message', 'system_message', '']) {
    const { code, states } = check(typed(type));
    expect(code).toBe(2);
    expect(states.author).toBe('fail');
  }
  expect(check(typed(undefined)).code).toBe(0);
});

test('a quote found only in an agent message fails against the user message', () => {
  const { code, states } = check(input({ quote: 'I will merge sample-dev/sample-repo into dev' }));
  expect(code).toBe(2);
  expect(states).toMatchObject({ author: 'pass', quote: 'fail' });
  expect(check(input({ quote: 'merge  sample-dev/sample-repo into dev' })).states.quote).toBe('fail');
});

test('an exact quote with a widened repo, target or action fails scope', () => {
  for (const patch of [
    { repo: 'sample-dev/other-repo' },
    { repo: 'sample-dev/sample' },
    { repo: 'sample-repo-two' },
    { target: 'main' },
    { target: 'de' },
    { action: 'release' },
    { target: 'Dev' },
    { repo: 'Sample-Dev/Sample-Repo' },
  ]) {
    const { code, states } = check(input(patch));
    expect(code).toBe(2);
    expect(states).toMatchObject({ quote: 'pass', scope: 'fail' });
  }
});

test('dots, colons and at signs extend a name instead of ending it', () => {
  const extra = [message('m8', 'user', 'Merge sample-dev/sample-repo.v2 into dev:next or @dev now.', '2026-12-17T11:00:00Z')];
  for (const patch of [
    { quote: 'Merge sample-dev/sample-repo.v2 into dev:next', target: 'dev:next' },
    { quote: 'Merge sample-dev/sample-repo.v2 into dev:next', repo: 'sample-dev/sample-repo.v2' },
    { quote: 'Merge sample-dev/sample-repo.v2 into dev:next or @dev', repo: 'sample-dev/sample-repo.v2', action: 'next' },
  ]) {
    const { states } = check(input({ ...patch, source: { threadId: 'thread-owner-1', messageId: 'm8' } }, extra));
    expect(states).toMatchObject({ quote: 'pass', scope: 'fail' });
  }
  const final = [message('m8', 'user', 'Merge sample-dev/sample-repo into dev.', '2026-12-17T11:00:00Z')];
  const ok = check(input({ quote: 'Merge sample-dev/sample-repo into dev.', source: { threadId: 'thread-owner-1', messageId: 'm8' } }, final));
  expect(ok.code).toBe(0);
});

test('a quote or name sliced from a longer token in the message fails', () => {
  const at = (id, text) => ({ extra: [message(id, 'user', text, '2026-12-17T11:00:00Z')], source: { threadId: 'thread-owner-1', messageId: id } });
  for (const [text, patch] of [
    ['You may merge sample-dev/sample-repo into dev-preview now.', {}],
    ['Into dev, merge sample-dev/sample-repo-sandbox now.', { quote: 'Into dev, merge sample-dev/sample-repo' }],
    ['Please unmerge sample-dev/sample-repo into dev today.', {}],
    ['Merge sample-dev/sample-repo into dev..main today.', { quote: 'Merge sample-dev/sample-repo into dev' }],
  ]) {
    const { extra, source } = at('m8', text);
    const { code, states } = check(input({ ...patch, source }, extra));
    expect(code).toBe(2);
    expect(states.quote).toBe('fail');
  }
  const ranged = at('m8', 'Merge sample-dev/sample-repo into dev..main today.');
  const { code, states } = check(input({ quote: 'Merge sample-dev/sample-repo into dev..main', source: ranged.source }, ranged.extra));
  expect(code).toBe(2);
  expect(states).toMatchObject({ quote: 'pass', scope: 'fail' });
});

test('expired references exit 2 and no expiry is not applicable', () => {
  const expired = check(input({ expiresAt: '2026-12-18T11:59:59Z' }));
  expect(expired.code).toBe(2);
  expect(expired.states.expiry).toBe('fail');
  const standing = check(input({ expiresAt: undefined }));
  expect(standing.code).toBe(0);
  expect(standing.states.expiry).toBe('n/a');
  expect(check(input({ expiresAt: 'next week' })).states.expiry).toBe('unknown');
});

test('a later user message that stops the action makes revocation unknown', () => {
  for (const text of ['Stop the merge work for now.', 'Please revoke merge rights.', 'You no longer have my ok to merge.',
    'Stop merging for now.', 'Don\u2019t merge anything else.', 'Pause merges.', 'Never merged that, halt.']) {
    const { code, states } = check(input({}, [message('m4', 'user', text, '2026-12-18T08:00:00Z')]));
    expect(code).toBe(2);
    expect(states.revocation).toBe('unknown');
  }
});

test('agent, earlier or unrelated messages do not revoke', () => {
  const list = [
    message('m0', 'user', 'Stop every merge until I say so.', '2026-12-16T09:00:00Z'),
    ...messages(),
    message('m4', 'agent', 'Owner said stop the merge.', '2026-12-18T08:00:00Z'),
    message('m5', 'user', 'Stop the deploy for now.', '2026-12-18T09:00:00Z'),
    message('m6', 'user', 'Stop. The docs can wait.', '2026-12-18T09:30:00Z'),
  ];
  const { code, states } = check({ reference: reference(), thread: { threadId: 'thread-owner-1', messages: list } });
  expect(states.revocation).toBe('pass');
  expect(code).toBe(0);
});

test('a negated source message or a later-placed message fails closed', () => {
  const negated = [message('m7', 'user', 'Do not merge sample-dev/sample-repo into dev yet.', '2026-12-17T11:00:00Z')];
  const cherry = check(input({ source: { threadId: 'thread-owner-1', messageId: 'm7' } }, negated));
  expect(cherry.code).toBe(2);
  expect(cherry.states).toMatchObject({ quote: 'pass', scope: 'pass', revocation: 'unknown' });
  const misdated = [message('m4', 'user', 'Stop the merge.', '2026-12-16T09:00:00Z')];
  expect(check(input({}, misdated)).states.revocation).toBe('unknown');
});

test('unordered or unattributed revocations stay unknown', () => {
  const stop = (patch) => ({ id: 'm0', createdBy: 'user', type: 'user_message', text: 'Stop the merge.', ...patch });
  const withList = list => check({ reference: reference(), thread: { threadId: 'thread-owner-1', messages: list } });
  for (const list of [
    [stop({ createdAt: undefined }), ...messages()],
    [stop({ createdAt: '2026-12-17T09:00:00Z' }), ...messages()],
    [stop({ createdAt: '2026-12-16T09:00:00Z' }), ...messages().map(m => m.id === 'm1' ? { ...m, createdAt: undefined } : m)],
    [...messages(), stop({ id: 'm4', createdBy: undefined, createdAt: '2026-12-18T08:00:00Z' })],
    [...messages(), stop({ id: 'm4', createdBy: 'owner', createdAt: '2026-12-18T08:00:00Z' })],
  ]) {
    const { code, states } = withList(list);
    expect(code).toBe(2);
    expect(states.revocation).toBe('unknown');
  }
  const flagged = withList([...messages(), stop({ id: 'm4', createdBy: undefined, createdAt: '2026-12-18T08:00:00Z' })]);
  expect(flagged.out.terms[5].evidence.unattributed).toEqual(['m4']);
  for (const createdBy of ['agent', 'system']) {
    expect(withList([...messages(), stop({ id: 'm4', createdBy, createdAt: '2026-12-18T08:00:00Z' })]).code).toBe(0);
  }
});

test('unknown provenance is unknown and a foreign thread fails', () => {
  const missingMessage = check(input({ source: { threadId: 'thread-owner-1', messageId: 'm9' } }));
  expect(missingMessage.code).toBe(2);
  expect(missingMessage.states).toMatchObject({ source: 'unknown', author: 'unknown', quote: 'unknown' });
  expect(check(input({ source: undefined })).states.source).toBe('unknown');
  const foreign = check(input({}, [], 'thread-other-2'));
  expect(foreign.code).toBe(2);
  expect(foreign.states.source).toBe('fail');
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
  for (const term of TERMS) expect(stdout).toContain(`${term} `);
  expect(stdout).toContain('grantsAuthority false');
});

test('invalid input or usage exits 1', () => {
  expect(run(['check', '--input', '-', '--now', NOW], '{').code).toBe(1);
  expect(run(['check', '--input', '-', '--now', NOW], '[]').code).toBe(1);
  expect(run(['check', '--input', '-', '--now', 'soon'], input()).code).toBe(1);
  expect(run(['check'], input()).code).toBe(1);
  expect(run(['grant', '--input', '-'], input()).code).toBe(1);
  expect(run(['check', '--input', '-', '--write'], input()).code).toBe(1);
});
