import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { TASK_CLASSES } from '../../src/host-placement.js';

const now = '2026-01-01T12:00:00Z';
const observedAt = Date.parse(now) - 2000;
const snapshot = { rows: [], threads: [], prs: [], watches: [], events: [] };

function sample(host, gpu = true, denies = []) {
  return {
    card: { host, accepts: ['gpu'], denies },
    observation: { host, observedAt, facts: { gpu: { value: gpu, state: 'observed', observedAt } } },
  };
}

function checkViewOutput(args, { code, out }) {
  if (args[1] === '--help') return;
  if (code === 1) {
    expect(out).toBe('');
    return;
  }
  if (args.includes('--json')) {
    const { rows } = JSON.parse(out);
    expect(Array.isArray(rows)).toBe(true);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(['host', 'reason', 'state', 'task']);
      for (const value of Object.values(row)) {
        expect(typeof value).toBe('string');
        expect(value).not.toBe('');
      }
    }
  } else if (out) {
    expect(out).toEndWith('\n');
    for (const line of out.slice(0, -1).split('\n')) {
      expect(line).toMatch(/^[^ \t\r\n]+(?: [^ \t\r\n]+){3}$/);
    }
  }
}

function fleet(args, input = '', cwd = import.meta.dir + '/../..') {
  const result = Bun.spawnSync([process.execPath, import.meta.dir + '/../../bin/axstack.js', 'fleet', ...args], {
    cwd, stdin: Buffer.from(input),
  });
  const output = { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
  if (args[0] === 'view') checkViewOutput(args, output);
  return output;
}

function view(hosts, ...args) {
  return fleet(['view', '--snapshot', '-', '--now', now, ...args], JSON.stringify({ ...snapshot, hosts }));
}

test('view reports eligible and excluded hosts in snapshot order', () => {
  const result = view([sample('z', true, ['gpu']), sample('b'), sample('a', false)], '--task', 'gpu', '--json');
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toEqual({ rows: [
    { host: 'z', task: 'gpu', state: 'excluded', reason: 'denied by host card' },
    { host: 'b', task: 'gpu', state: 'eligible', reason: 'required facts observed' },
    { host: 'a', task: 'gpu', state: 'excluded', reason: 'gpu is false' },
  ] });
});

test('view keeps task order within each host and signals any missing fact', () => {
  const missing = sample('z');
  missing.observation.facts = {};
  const result = view([missing, sample('a')], '--json');
  expect(result.code).toBe(2);
  const { rows } = JSON.parse(result.out);
  expect(rows.map(({ host, task }) => [host, task])).toEqual(
    ['z', 'a'].flatMap(host => TASK_CLASSES.map(task => [host, task])));
  expect(rows).toContainEqual({ host: 'z', task: 'gpu', state: 'unknown', reason: 'gpu is unknown' });
});

test('view reports every task for a deeply nested host and continues to the next host', () => {
  const deep = sample('deep');
  deep.card.nested = 'nested fixture';
  const nested = '{"child":'.repeat(60_000) + '0' + '}'.repeat(60_000);
  const input = JSON.stringify({ ...snapshot, hosts: [deep, sample('good')] })
    .replace('"nested fixture"', nested);
  const result = fleet(['view', '--snapshot', '-', '--now', now, '--json'], input);

  expect(result).toMatchObject({ code: 2, err: '' });
  const { rows } = JSON.parse(result.out);
  expect(rows.filter(row => row.host === 'deep')).toEqual(TASK_CLASSES.map(task => ({
    host: 'deep', task, state: 'unknown', reason: 'malformed input',
  })));
  expect(rows).toContainEqual({
    host: 'good', task: 'gpu', state: 'eligible', reason: 'required facts observed',
  });
});

test('view uses seconds and includes the freshness boundary', () => {
  const args = ['--task', 'gpu', '--json', '--max-age'];
  expect(view([sample('a')], ...args, '2').code).toBe(0);
  const stale = view([sample('a')], ...args, '1');
  expect(stale.code).toBe(2);
  expect(JSON.parse(stale.out).rows[0]).toMatchObject({
    state: 'unknown', reason: 'observation is older than 1000 ms',
  });
});

test('view filters by host and escapes text fields', () => {
  expect(view([sample('a'), sample('a b')], '--host', 'a b', '--task', 'gpu')).toMatchObject({
    code: 2, out: 'a\\u0020b gpu unknown malformed\\u0020host\\u0020card\n',
  });
  expect(view([sample('a\n\u007f')], '--task', 'gpu').out).toStartWith('a\\n\\u007f gpu ');
});

test('absent hosts or a filter matching nothing yields an empty view', () => {
  for (const hosts of [undefined, [], [sample('a')]]) {
    const result = view(hosts, '--host', 'missing', '--json');
    expect(result.code).toBe(2);
    expect(JSON.parse(result.out)).toEqual({ rows: [] });
  }
});

test('invalid tasks fail even without hosts', () => {
  for (const hosts of [[], [sample('a')]]) {
    expect(view(hosts, '--task', 'other')).toMatchObject({
      code: 1, err: 'fleet view: unknown task class\n',
    });
  }
});

test('view rejects bad options and invalid snapshots', () => {
  for (const args of [['--max-age', '-1'], ['--now', 'invalid'], ['--host'], ['--json', '--json'], ['--other']]) {
    expect(fleet(['view', '--snapshot', '-', ...args], JSON.stringify(snapshot)).code).toBe(1);
  }
  expect(fleet(['view']).code).toBe(1);
  expect(fleet(['view', '--snapshot', '-'], '{}').code).toBe(1);
  expect(view([{}]).code).toBe(1);
});

test('fleet advertises view and retains facts and brief routing', () => {
  expect(fleet(['--help']).out).toContain('fleet view');
  expect(fleet(['view', '--help'])).toMatchObject({ code: 0, out: expect.stringContaining('--max-age') });
  expect(fleet(['facts', '--snapshot', '-'], JSON.stringify(snapshot)).out).toBe('rows n/a\n');
  expect(fleet(['brief']).err).toContain('missing --spec');
});

test('fleet facts accepts a snapshot file named view', () => {
  const dir = mkdtempSync((process.env.TMPDIR ?? '/tmp') + '/fleet-view-');
  try {
    writeFileSync(dir + '/view', JSON.stringify(snapshot));
    expect(fleet(['facts', '--snapshot', 'view'], '', dir)).toEqual({
      code: 2, out: 'rows n/a\n', err: '',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('host filtering keeps every exact match in snapshot order', () => {
  const hosts = [sample('a', false), sample('ab'), sample('a')];
  const result = view(hosts, '--host', 'a', '--task', 'gpu', '--json');
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out).rows).toEqual([
    { host: 'a', task: 'gpu', state: 'excluded', reason: 'gpu is false' },
    { host: 'a', task: 'gpu', state: 'eligible', reason: 'required facts observed' },
  ]);
});

test('host filtering does not match the display name for a missing host', () => {
  const result = view([sample(undefined)], '--host', '_invalid', '--task', 'gpu', '--json');
  expect(result.code).toBe(2);
  expect(JSON.parse(result.out)).toEqual({ rows: [] });
});

test('view defaults to a 60 second freshness window', () => {
  const hosts = [sample('a')];
  const input = JSON.stringify({ ...snapshot, hosts });
  for (const [seconds, code, state] of [[60, 0, 'eligible'], [61, 2, 'unknown']]) {
    const at = new Date(observedAt + seconds * 1000).toISOString();
    const result = fleet(['view', '--snapshot', '-', '--now', at, '--task', 'gpu', '--json'], input);
    expect(result.code).toBe(code);
    expect(JSON.parse(result.out).rows[0].state).toBe(state);
  }
});

test('view escapes the next line control character in host names', () => {
  expect(view([sample('a\u0085b')], '--task', 'gpu').out).toStartWith('a\\u0085b gpu ');
});

test('view rejects impossible dates and times before the Unix epoch', () => {
  for (const at of ['2026-02-30T00:00:00Z', '1969-12-31T23:59:59Z']) {
    const result = fleet(['view', '--snapshot', '-', '--now', at], JSON.stringify(snapshot));
    expect(result).toMatchObject({ code: 1, err: expect.stringContaining('invalid --now') });
  }
});

test('view rejects fractional maximum ages', () => {
  expect(view([sample('a')], '--max-age', '1.5')).toMatchObject({
    code: 1, err: expect.stringContaining('invalid --max-age'),
  });
});

test('view preserves the host name when accepts is malformed', () => {
  const host = sample('io');
  host.card.accepts = 'gpu';
  const result = view([host], '--task', 'gpu', '--json');
  expect(result.code).toBe(2);
  expect(JSON.parse(result.out).rows).toEqual([
    { host: 'io', task: 'gpu', state: 'unknown', reason: 'malformed host card' },
  ]);
});

for (const host of [true, 12, '', {}, ['x'], null, undefined]) {
  const name = JSON.stringify(host) ?? 'missing';
  test('view labels an invalid host in text: ' + name, () => {
    expect(view([sample(host)], '--task', 'gpu')).toMatchObject({
      code: 2, out: '_invalid gpu unknown malformed\\u0020host\\u0020card\n',
    });
  });

  test('view labels an invalid host in JSON: ' + name, () => {
    const result = view([sample(host)], '--task', 'gpu', '--json');
    expect(result.code).toBe(2);
    expect(JSON.parse(result.out).rows).toEqual([
      { host: '_invalid', task: 'gpu', state: 'unknown', reason: 'malformed host card' },
    ]);
  });
}

test('view distinguishes a real host named unknown from a missing host name', () => {
  const result = view([sample('unknown'), sample(undefined)], '--task', 'gpu', '--json');
  expect(result.code).toBe(2);
  expect(JSON.parse(result.out).rows.map(row => row.host)).toEqual(['unknown', '_invalid']);
});
