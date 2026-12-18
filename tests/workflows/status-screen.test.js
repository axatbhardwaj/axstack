import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseStatus } from '../../skills/axstack/scripts/fleet.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/status-screen.js`;
const now = '2026-12-18T12:00:00Z';
const sha = 'abcdef1234567890abcdef1234567890abcdef12';
const pr = 'https://github.com/o/r/pull/7';
const owner = { host: 'io', environmentId: 'env-1', threadId: 'thread-1', threadLink: 't3-thread://env-1/thread-1' };
// A distinct object with distinct values, so that no leaf mutation can reach owner through an alias.
const cleanupOwner = { host: 'iobox', environmentId: 'env-2', threadId: 'thread-2', threadLink: 't3-thread://env-2/thread-2' };
const record = (over = {}) => ({
  schemaVersion: 2, recordType: 'waiting-turn', runId: 'run-1', recordedAt: '2026-12-18T11:00:00Z',
  conditionId: 'cond-1', waitKind: 'human-approval', diagnosis: 'owner hold', pause: false,
  dependency: { kind: 'consent', id: 'hold-1', evidence: ['hold-1'] }, owner,
  lastMeaningfulProgress: { at: '2026-12-18T10:00:00Z', evidence: 'commit-1' },
  authority: { scope: 'fixture', evidence: 'brief-1' },
  nextAction: { action: 'Merge after consent', mode: 'hold', evidence: 'brief-1' },
  wake: { mechanism: 'user-reply', id: null, scope: 'owner reply' }, nextEligibleCheck: null,
  lifetime: { scope: 'run', expiresAt: '2026-12-19T10:00:00Z' }, cleanupOwner, ...over,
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

test('render prints only JSON: the six-field screen object with the hold owner', () => {
  const result = render(input());
  expect(result.code).toBe(0);
  expect(result.out).toBe(render(input(), '--json').out);
  expect(JSON.parse(result.out).screen).toEqual({
    work: 'Status screen fixture',
    host: 'io',
    wait: `state waiting; hold consent:owner-a; pr ${pr}@abcdef123456 pass; wait ${pr}; kind human-approval`,
    owner: 'owner-a',
    next: 'merge after consent',
    link: 't3-thread://env-1/thread-1',
  });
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
    const plain = render(value);
    expect(plain.code).toBe(2);
    expect(plain.out).toBe(render(value, '--json').out);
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
  ...['2026-02-30T00:00:00Z', '2026-02-29T12:00:00Z', '2026-04-31T00:00:00+05:30', '2026-12-18T24:00:00Z'].flatMap((day) => [
    [`an impossible --now ${day}`, ['render', '--input', '-', '--now', day], input()],
    [`an impossible checkpoint ${day}`, ['render', '--input', '-', '--now', now], input({ checkpointAt: day })],
  ]),
  ['an unknown flag', ['render', '--input', '-', '--now', now, '--grant', 'x'], input()],
  ['an unknown mode', ['show', '--input', '-', '--now', now], input()],
]) {
  test(`${why} exits 1`, () => {
    const result = run(args, stdin);
    expect(result.code).toBe(1);
    expect(result.err).toStartWith('status-screen: ');
  });
}

const changed = (value, previous, at = now) => {
  const result = run(['changed', '--input', '-', '--now', at, '--previous', previous, '--json'], value);
  return { code: result.code, ...JSON.parse(result.out) };
};
const later = '2026-12-18T14:00:00Z';

test('render JSON carries a sha256 fingerprint that ignores timestamps', () => {
  const first = json(input());
  expect(first.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  const moved = record({ recordedAt: '2026-12-18T11:30:00Z', lastMeaningfulProgress: { at: '2026-12-18T11:20:00Z', evidence: 'commit-1' } });
  expect(json(input({ record: moved, checkpointAt: '2026-12-18T12:30:00Z' })).fingerprint).toBe(first.fingerprint);
});

test('fixture sequence: same, changed blocker, overdue, restart', () => {
  const first = changed(input(), '-');
  expect(first).toMatchObject({ code: 0, mode: 'changed', changed: true, previous: null, grantsAuthority: false });
  const same = changed(input(), first.fingerprint);
  expect(same).toMatchObject({ code: 0, changed: false, fingerprint: first.fingerprint });
  const blocker = changed(input({ statusLine: status({ hold: 'credential:owner-a' }) }), same.fingerprint);
  expect(blocker).toMatchObject({ code: 0, changed: true });
  const overdue = changed(input({ statusLine: status({ hold: 'credential:owner-a' }) }), blocker.fingerprint, later);
  expect(overdue).toMatchObject({ code: 0, changed: true, overdue: true });
  expect(overdue.screen.wait).toEndWith('; overdue');
  const restart = changed(input({
    statusLine: status({ hold: 'credential:owner-a' }), checkpointAt: '2026-12-18T13:30:00Z',
    record: record({ runId: 'run-2', recordedAt: '2026-12-18T14:05:00Z' }),
  }), overdue.fingerprint, '2026-12-18T15:00:00Z');
  expect(restart).toMatchObject({ code: 0, changed: false, fingerprint: overdue.fingerprint });
});

for (const [what, over] of [
  ['hold cleared', { statusLine: status({ hold: '-' }) }],
  ['hold owner', { statusLine: status({ hold: 'consent:owner-b' }) }],
  ['wait URL', { statusLine: status({ wait: 'https://github.com/o/r/pull/8' }) }],
  ['next', { statusLine: status({ next: 'rebase first' }) }],
  ['PR head beyond the shown prefix', { statusLine: status({ prs: `${pr}@${sha.slice(0, 39)}0:pass` }) }],
  ['PR checks', { statusLine: status({ prs: `${pr}@${sha}:fail` }) }],
  ['wait kind', { record: record({ waitKind: 'external-dependency' }) }],
  ['work', { work: 'Other work' }],
  ['link', { link: 't3-thread://env-1/thread-2' }],
]) {
  test(`a changed ${what} reports changed true`, () => {
    const base = changed(input(), '-');
    expect(changed(input(over), base.fingerprint)).toMatchObject({ code: 0, changed: true });
  });
}

test('changed on a refused screen exits 2 with no fingerprint or verdict', () => {
  const out = changed(input({ link: '' }), 'a'.repeat(64));
  expect(out).toMatchObject({ code: 2, changed: null, fingerprint: null, screen: null });
});

test('changed prints the same JSON with or without --json', () => {
  const base = changed(input(), '-');
  const args = ['changed', '--input', '-', '--now', now, '--previous', base.fingerprint];
  const result = run(args, input());
  expect(result.code).toBe(0);
  expect(result.out).toBe(run([...args, '--json'], input()).out);
  expect(JSON.parse(result.out)).toMatchObject({ changed: false, fingerprint: base.fingerprint });
});

for (const [why, args] of [
  ['changed without --previous', ['changed', '--input', '-', '--now', now]],
  ['an invalid --previous', ['changed', '--input', '-', '--now', now, '--previous', 'abc']],
  ['render with --previous', ['render', '--input', '-', '--now', now, '--previous', '-']],
]) {
  test(`${why} exits 1`, () => {
    expect(run(args, input()).code).toBe(1);
  });
}

test('--help documents modes, flags, schema, freshness, effects and authority', () => {
  for (const args of [['--help'], ['render', '--help'], ['changed', '--help']]) {
    const result = run(args, '');
    expect(result.code).toBe(0);
    for (const word of ['render', 'changed', '--input', '--now', '--previous', '--json', 'statusLine', 'record',
      'checkpointAt', 'fingerprint', 'Freshness', 'Side effects', 'Exit codes', 'never grants authority']) {
      expect(result.out).toContain(word);
    }
  }
});

for (const keys of [[''], ['', 'checkpontAt'], ['ower', 'grant']]) {
  test(`unknown input keys ${JSON.stringify(keys)} exit 1 naming every key`, () => {
    const value = input();
    for (const key of keys) value[key] = 'x';
    const result = render(value);
    expect(result.code).toBe(1);
    for (const key of keys) expect(result.err).toContain(JSON.stringify(key));
  });
}

for (const [name, char] of [['U+2028', '\u2028'], ['U+2029', '\u2029'], ['ESC', '\u001b'], ['VT', '\u000b'], ['NUL', '\u0000']]) {
  for (const field of ['work', 'host', 'link']) {
    test(`${name} in ${field} exits 2`, () => {
      const out = json(input({ [field]: `io${char}forged` }));
      expect(out.code).toBe(2);
      expect(state(out, field)).toBe('fail');
      expect(out.screen).toBeNull();
    });
  }
}

const overdueAt = (at, checkpointAt) => {
  const result = run(['render', '--input', '-', '--now', at, '--json'], input({ checkpointAt }));
  expect(result.code).toBe(0);
  return JSON.parse(result.out).overdue;
};

for (const [at, checkpoint, expected] of [
  ['2026-12-18T13:00:00.0001Z', '2026-12-18T13:00:00Z', true],
  ['2026-12-18T13:00:00.10000000000000000001Z', '2026-12-18T13:00:00.1Z', true],
  ['2026-12-18T08:00:01-05:00', '2026-12-18T13:00:00Z', true],
  ['2026-12-18T13:00:00Z', '2026-12-18T13:00:00Z', false],
  ['2026-12-18T14:00:00+01:00', '2026-12-18T13:00:00Z', false],
  ['2026-12-18T08:00:00-05:00', '2026-12-18T13:00:00Z', false],
  ['2026-12-18T13:00:00.000Z', '2026-12-18T13:00:00Z', false],
  ['2026-12-18T13:00:00.10Z', '2026-12-18T13:00:00.1Z', false],
  ['2026-12-18T13:00:00.1Z', '2026-12-18T13:00:00.10000000000000000001Z', false],
]) {
  test(`now ${at} against checkpoint ${checkpoint} is overdue=${expected}`, () => {
    expect(overdueAt(at, checkpoint)).toBe(expected);
  });
}

for (const bad of ['2026-02-30T12:00:00Z', '2026-12-18T24:00:00Z', '2026-12-18T12:00:60Z', '2026-12-18T12:60:00Z',
  '2026-12-18T12:00:00+24:00', '2026-12-18T12:00:00+05:60', '2026-00-10T12:00:00Z', '2026-12-18T12:00:00.Z']) {
  test(`instant ${bad} exits 1 as --now and as checkpointAt`, () => {
    expect(run(['render', '--input', '-', '--now', bad], input()).code).toBe(1);
    expect(run(['render', '--input', '-', '--now', now], input({ checkpointAt: bad })).code).toBe(1);
  });
}

test('instants are compared without Date.parse', () => {
  expect(readFileSync(script, 'utf8')).not.toContain('Date.parse');
});

// Fingerprint by exclusion. This list is the test's own; it must equal the exported VOLATILE_PATHS.
const VOLATILE = ['record.runId', 'record.recordedAt', 'record.lastMeaningfulProgress.at', 'record.lifetime.expiresAt',
  'record.wake.id', 'record.nextEligibleCheck', 'checkpointAt', '--now'];
const INVARIANT = ['record.schemaVersion', 'record.recordType'];
const ENUMS = {
  'record.waitKind': 'external-dependency', 'record.wake.mechanism': 'user-reply', 'record.outcome': 'resolved',
  'record.cleanup.0.state': 'absent', 'record.owner.host': 'iobook', 'record.cleanupOwner.host': 'iobook',
};
const schedule = { mechanism: 'named-external-check', id: 'sched-1', scope: 'schedule check' };
const waitingFull = (over = {}) => record({
  wake: schedule, nextEligibleCheck: '2026-12-18T12:30:00Z',
  dependency: { kind: 'consent', id: 'hold-1', evidence: ['hold-1', 'hold-2'] }, ...over,
});
const closingFull = () => {
  const value = record({ recordType: 'closing', outcome: 'completed', evidence: ['commit-2', 'commit-3'], wake: schedule,
    cleanup: [{ id: 'wt-1', scope: 'worktree', state: 'stopped', receipt: 'rm-1' }] });
  for (const key of ['waitKind', 'pause', 'dependency', 'lastMeaningfulProgress', 'nextEligibleCheck']) delete value[key];
  return value;
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function* leaves(value, path = []) {
  if (Array.isArray(value)) for (const [i, v] of value.entries()) yield* leaves(v, [...path, i]);
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) yield* leaves(v, [...path, k]);
  else yield path;
}
function* objects(value, path = []) {
  if (isObject(value)) yield path;
  if (Array.isArray(value) || isObject(value)) for (const [k, v] of Object.entries(value)) yield* objects(v, [...path, k]);
}
const at = (value, path) => path.reduce((o, k) => o[k], value);
// Paths whose leaf value differs between two inputs (missing on either side counts as different).
const differing = (a, b) => {
  const values = (v) => new Map([...leaves(v)].map((path) => [path.join('.'), JSON.stringify(at(v, path))]));
  const left = values(a);
  const right = values(b);
  return [...new Set([...left.keys(), ...right.keys()])].filter((key) => left.get(key) !== right.get(key));
};
const setAt = (value, path, next) => {
  const copy = structuredClone(value);
  at(copy, path.slice(0, -1))[path.at(-1)] = next;
  return copy;
};
const isInstant = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v);
const shifted = (v) => new Date(new Date(v).getTime() + 30 * 60e3).toISOString().replace('.000Z', 'Z');
const alternate = (name, value) =>
  ENUMS[name] ?? (typeof value === 'boolean' ? !value : isInstant(value) ? shifted(value) : `${value}x`);
const tokens = { id: 'waits', rev: 'first', state: 'waiting', url: pr, sha, checks: 'pass',
  wait: 'https://github.com/o/r/pull/9', code: 'consent', owner: 'owner-a', next: 'merge after consent' };
const lineOf = (t) => `axstack-status/1 spec=${t.id}@${t.rev} state=${t.state} prs=${t.url}@${t.sha}:${t.checks} ` +
  `wait=${t.wait} hold=${t.code}:${t.owner} next=${t.next}`;

test('VOLATILE_PATHS is the frozen exclusion list and --help gives each a reason', async () => {
  const { VOLATILE_PATHS } = await import(script);
  expect(VOLATILE_PATHS).toEqual(VOLATILE);
  expect(Object.isFrozen(VOLATILE_PATHS)).toBe(true);
  const help = run(['--help'], '').out;
  for (const path of VOLATILE) expect(help).toMatch(new RegExp(`\\n {2,}${path.replace(/[.-]/g, '\\$&')} {2,}\\S`));
});

test('every mutable leaf and status token changes the fingerprint; only volatile paths do not', () => {
  const exercised = new Set();
  for (const fixture of [waitingFull(), closingFull()]) {
    const base = input({ statusLine: lineOf(tokens), record: fixture });
    const first = changed(base, '-');
    expect(first.code).toBe(0);
    for (const path of leaves(base)) {
      const name = path.join('.');
      if (name === 'statusLine') continue;
      const mutated = setAt(base, path, INVARIANT.includes(name) ? 'x' : alternate(name, at(base, path)));
      expect(differing(base, mutated)).toEqual([name]);
      const out = changed(mutated, first.fingerprint);
      if (INVARIANT.includes(name)) {
        expect([name, out.changed]).not.toEqual([name, false]);
      } else if (VOLATILE.includes(name)) {
        exercised.add(name);
        expect([name, out.code, out.changed]).toEqual([name, 0, false]);
      } else {
        expect([name, out.code, out.changed]).toEqual([name, 0, true]);
      }
    }
    for (const key of Object.keys(tokens)) {
      const value = key === 'sha' ? `${sha.slice(0, -1)}3` : `${tokens[key]}x`;
      const out = changed(input({ statusLine: lineOf({ ...tokens, [key]: value }), record: fixture }), first.fingerprint);
      expect([key, out.code, out.changed]).toEqual([key, 0, true]);
    }
    const out = changed(base, first.fingerprint, '2026-12-18T12:30:00Z');
    expect(['--now', out.code, out.changed]).toEqual(['--now', 0, false]);
    exercised.add('--now');
    for (const path of objects(fixture)) {
      const value = structuredClone(fixture);
      at(value, path).zz = 'x';
      const inserted = changed(input({ statusLine: lineOf(tokens), record: value }), first.fingerprint);
      expect([['record', ...path].join('.'), inserted.changed]).not.toEqual([['record', ...path].join('.'), false]);
    }
  }
  expect([...exercised].sort()).toEqual([...VOLATILE].sort());
});

test('a masked blocker in the record changes the fingerprint with the same screen', () => {
  const base = changed(input({ record: waitingFull() }), '-');
  const dependency = changed(input({ record: waitingFull({ dependency: { kind: 'consent', id: 'hold-9', evidence: ['hold-1', 'hold-2'] } }) }),
    base.fingerprint);
  expect(dependency).toMatchObject({ code: 0, changed: true, screen: base.screen });
  const action = changed(input({ record: waitingFull({ conditionId: 'cond-9',
    nextAction: { action: 'Ask for a credential', mode: 'hold', evidence: 'brief-1' } }) }), base.fingerprint);
  expect(action).toMatchObject({ code: 0, changed: true, screen: base.screen });
});

test('a restart rotates volatile fields without a change; nextEligibleCheck counts only null versus set', () => {
  const base = changed(input({ record: waitingFull() }), '-');
  const restart = waitingFull({ runId: 'run-2', recordedAt: '2026-12-18T11:45:00Z',
    lifetime: { scope: 'run', expiresAt: '2026-12-20T10:00:00Z' }, wake: { ...schedule, id: 'sched-2' } });
  expect(changed(input({ record: restart }), base.fingerprint)).toMatchObject({ code: 0, changed: false });
  const unset = changed(input({ record: waitingFull({ nextEligibleCheck: null }) }), '-');
  expect(changed(input({ record: waitingFull() }), unset.fingerprint)).toMatchObject({ code: 0, changed: true });
  expect(changed(input({ record: waitingFull({ nextEligibleCheck: '2026-12-18T12:45:00Z' }) }), base.fingerprint))
    .toMatchObject({ code: 0, changed: false });
});

test('recursively reversed keys give the same fingerprint', () => {
  const reversed = (v) => Array.isArray(v) ? v.map(reversed)
    : isObject(v) ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])) : v;
  const value = input({ record: waitingFull() });
  expect(JSON.stringify(reversed(value))).not.toBe(JSON.stringify(value));
  expect(json(reversed(value)).fingerprint).toBe(json(value).fingerprint);
});

// Every derived screen field gets the same single-line check, so that no status line token can add or hide a line.
for (const [label, token, bad, field] of [
  ['NEL in state', 'state=waiting', 'state=a\u0085b', 'wait'],
  ['ESC in state', 'state=waiting', 'state=a\u001b[2Jb', 'wait'],
  ['NUL in state', 'state=waiting', 'state=a\u0000b', 'wait'],
  ['ESC in PR checks', ':pass ', ':pa\u001bss ', 'wait'],
  ['NUL in a wait URL', `wait=${pr}`, `wait=${pr}\u0000`, 'wait'],
  ['NEL in the hold code', 'hold=consent:', 'hold=con\u0085sent:', 'wait'],
  ['ESC in the hold owner', ':owner-a', ':owner\u001b-a', 'owner'],
  ['NEL in next', 'next=merge', 'next=me\u0085rge', 'next'],
]) {
  test(`${label} is refused with exit 2`, () => {
    const line = status().replace(token, bad);
    expect(line).not.toBe(status());
    expect(parseStatus(line)).not.toBeNull();
    const out = json(input({ statusLine: line }));
    expect([out.code, state(out, field), out.screen]).toEqual([2, 'fail', null]);
    expect(render(input({ statusLine: line })).code).toBe(2);
  });
}

// Text with no visible character (only zero-width or format characters and spaces) is as empty as "".
for (const [label, over, field] of [
  ['zero-width work', { work: '\u200b' }, 'work'],
  ['zero-width host', { host: '\u2060 \u200b' }, 'host'],
  ['zero-width link', { link: '\ufeff' }, 'link'],
  ['a zero-width next', { statusLine: status({ next: '\u200b' }) }, 'next'],
  ['a zero-width hold owner', { statusLine: status({ hold: 'consent:\u200b' }) }, 'owner'],
]) {
  test(`${label} exits 2`, () => {
    const out = json(input(over));
    expect([out.code, state(out, field), out.screen]).toEqual([2, 'fail', null]);
  });
}

// Default-ignorable characters such as variation selectors render as nothing, so they never make text visible.
for (const [label, over, field] of [
  ['a lone U+FE0F work', { work: '\ufe0f' }, 'work'],
  ['a lone U+034F host', { host: '\u034f' }, 'host'],
  ['a lone U+FE0F link', { link: '\ufe0f' }, 'link'],
  ['a lone U+034F next', { statusLine: status({ next: '\u034f' }) }, 'next'],
  ['a lone U+FE0F hold owner', { statusLine: status({ hold: 'consent:\ufe0f' }) }, 'owner'],
  ['a U+3164 filler host', { host: '\u3164' }, 'host'],
]) {
  test(`${label} exits 2`, () => {
    const out = json(input(over));
    expect([out.code, state(out, field), out.screen]).toEqual([2, 'fail', null]);
  });
}

test('visible text with a variation selector still renders', () => {
  const out = json(input({ work: 'Ship it \u2714\ufe0f', statusLine: status({ next: 'merge \u2714\ufe0f' }) }));
  expect(out.code).toBe(0);
  expect(out.screen).toMatchObject({ work: 'Ship it \u2714\ufe0f', next: 'merge \u2714\ufe0f' });
});
