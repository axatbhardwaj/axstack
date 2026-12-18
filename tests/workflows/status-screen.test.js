import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseStatus } from '../../skills/axstack/scripts/fleet.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/status-screen.js`;
const now = '2026-12-18T12:00:00Z';
const sha = 'abcdef1234567890abcdef1234567890abcdef12';
const pr = 'https://github.com/o/r/pull/7';
const owner = { host: 'io', environmentId: 'env-1', threadId: 'thread-1', threadLink: 't3-thread://env-1/thread-1' };
const record = (over = {}) => ({
  schemaVersion: 2, recordType: 'waiting-turn', runId: 'run-1', recordedAt: '2026-12-18T11:00:00Z',
  conditionId: 'cond-1', waitKind: 'human-approval', diagnosis: 'owner hold', pause: false,
  dependency: { kind: 'consent', id: 'hold-1', evidence: ['hold-1'] }, owner,
  lastMeaningfulProgress: { at: '2026-12-18T10:00:00Z', evidence: 'commit-1' },
  authority: { scope: 'fixture', evidence: 'brief-1' },
  nextAction: { action: 'Merge after consent', mode: 'hold', evidence: 'brief-1' },
  wake: { mechanism: 'user-reply', id: null, scope: 'owner reply' }, nextEligibleCheck: null,
  lifetime: { scope: 'run', expiresAt: '2026-12-19T10:00:00Z' }, cleanupOwner: owner, ...over,
});
const status = ({ hold = 'consent:owner-a', next = 'merge after consent', wait = pr, prs = `${pr}@${sha}:pass` } = {}) =>
  `axstack-status/1 spec=waits@first state=waiting prs=${prs} wait=${wait} hold=${hold} next=${next}`;
const input = (over = {}) => ({
  statusLine: status(), record: record(), work: 'Status screen fixture', host: 'io',
  link: 't3-thread://env-1/thread-1', checkpointAt: '2026-12-18T13:00:00Z', ...over,
});

function run(args, stdin) {
  const result = Bun.spawnSync([process.execPath, script, ...args], {
    stdin: Buffer.from(typeof stdin === 'string' ? stdin : JSON.stringify(stdin)),
  });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}
const render = (value, ...extra) => run(['render', '--input', '-', '--now', now, ...extra], value);
const json = (value) => {
  const result = render(value, '--json');
  return { code: result.code, ...JSON.parse(result.out) };
};
const state = (out, name) => out.terms.find((t) => t.term === name)?.state;

test('render prints exactly six labelled fields with the hold owner', () => {
  const result = render(input());
  expect(result.code).toBe(0);
  expect(result.out).toBe([
    'work: Status screen fixture',
    'host: io',
    `wait: state waiting; hold consent:owner-a; pr ${pr}@abcdef123456 pass; wait ${pr}; kind human-approval`,
    'owner: owner-a',
    'next: merge after consent',
    'link: t3-thread://env-1/thread-1',
    '',
  ].join('\n'));
});

test('render JSON carries the fixed term order and never grants authority', () => {
  const out = json(input());
  expect(out).toMatchObject({ code: 0, schemaVersion: 1, tool: 'status-screen', mode: 'render', grantsAuthority: false });
  expect(out.terms.map((t) => t.term)).toEqual(['status-line', 'record', 'work', 'host', 'wait', 'owner', 'next', 'link']);
  expect(out.terms.every((t) => t.state === 'pass' && typeof t.evidence === 'string')).toBe(true);
  expect(Object.keys(out.screen)).toEqual(['work', 'host', 'wait', 'owner', 'next', 'link']);
});

test('owner falls back to the record owner and next to the record action', () => {
  const out = json(input({ statusLine: status({ hold: '-', next: '-' }) }));
  expect(out.code).toBe(0);
  expect(out.screen).toMatchObject({ owner: 't3-thread://env-1/thread-1', next: 'Merge after consent' });
});

test('a closing record and no PRs or waits render without those parts', () => {
  const closing = record({ recordType: 'closing', outcome: 'completed', evidence: ['commit-2'], cleanup: [] });
  for (const key of ['waitKind', 'pause', 'dependency', 'lastMeaningfulProgress', 'nextEligibleCheck']) delete closing[key];
  const out = json(input({ statusLine: status({ prs: '-', wait: '-', hold: '-' }), record: closing }));
  expect(out.code).toBe(0);
  expect(out.screen.wait).toBe('state waiting; closed completed');
});

for (const [name, label, over] of [
  ['owner', 'no hold and no record', { statusLine: status({ hold: '-' }), record: undefined }],
  ['next', 'next=- and no record', { statusLine: status({ next: '-' }), record: undefined }],
  ['host', 'empty', { host: '' }],
  ['host', 'blank', { host: '   ' }],
  ['host', 'missing', { host: undefined }],
  ['host', 'multi-line', { host: 'io\nwork: forged' }],
  ['link', 'empty', { link: '' }],
  ['link', 'missing', { link: undefined }],
  ['work', 'not a string', { work: 7 }],
]) {
  test(`${name} ${label} exits 2`, () => {
    const value = input(over);
    for (const key of Object.keys(over)) if (over[key] === undefined) delete value[key];
    const out = json(value);
    expect(out.code).toBe(2);
    expect(state(out, name)).toBe('fail');
    expect(out.screen).toBeNull();
    const text = render(value);
    expect(text.code).toBe(2);
    expect(text.out).toContain(`${name} fail`);
  });
}

test('an invalid wait record fails the record term and is not used for fallbacks', () => {
  const out = json(input({ statusLine: status({ hold: '-' }), record: record({ schemaVersion: 1 }) }));
  expect(out.code).toBe(2);
  expect(state(out, 'record')).toBe('fail');
  expect(state(out, 'owner')).toBe('fail');
  expect(out.terms.find((t) => t.term === 'record').evidence).toContain('schemaVersion');
});

test('the status line term matches fleet.js parseStatus exactly', () => {
  const lines = [
    status(), status({ hold: '-', prs: '-', wait: '-' }), status({ hold: 'consent' }),
    status({ prs: `${pr}@short:pass` }), status({ wait: 'not-a-url' }), status().replace('axstack-status/1', 'axstack-status/2'),
    '', 'next=only',
  ];
  for (const line of lines) {
    const out = json(input({ statusLine: line }));
    expect(state(out, 'status-line')).toBe(parseStatus(line) ? 'pass' : 'fail');
  }
  expect(readFileSync(script, 'utf8')).toContain("import { parseStatus } from './fleet.js';");
  expect(readFileSync(script, 'utf8')).not.toContain('axstack-status\\/1');
});

for (const [why, args, stdin] of [
  ['non-JSON input', ['render', '--input', '-', '--now', now], 'not json'],
  ['an array input', ['render', '--input', '-', '--now', now], []],
  ['an unknown input key', ['render', '--input', '-', '--now', now], input({ ower: 'x' })],
  ['an invalid checkpoint', ['render', '--input', '-', '--now', now], input({ checkpointAt: 'soon' })],
  ['a missing --now', ['render', '--input', '-'], input()],
  ['an invalid --now', ['render', '--input', '-', '--now', 'today'], input()],
  ['an unknown flag', ['render', '--input', '-', '--now', now, '--grant', 'x'], input()],
  ['an unknown mode', ['show', '--input', '-', '--now', now], input()],
]) {
  test(`${why} exits 1`, () => {
    const result = run(args, stdin);
    expect(result.code).toBe(1);
    expect(result.err).toStartWith('status-screen: ');
  });
}
