import { expect, test } from 'bun:test';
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

function fleet(args, input = '') {
  const result = Bun.spawnSync([process.execPath, 'bin/axstack.js', 'fleet', ...args], {
    cwd: import.meta.dir + '/../..', stdin: Buffer.from(input),
  });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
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
    code: 0, out: 'a\\u0020b gpu eligible required\\u0020facts\\u0020observed\n',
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
      code: 1, err: expect.stringContaining('unknown task class: other'),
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
