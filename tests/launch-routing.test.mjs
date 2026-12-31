import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const runtime = fileURLToPath(new URL('../runtime', import.meta.url));
const script = join(runtime, 'allocation', 'launch-routing.mjs');
const marker = 'fixture-87b4';
const target = { provider: marker, model: marker + '-m', effort: marker + '-e' };
const role = 'axstack-author';
const at = '2026-01-01T00:00:00.000Z';
const read = { from: 0, to: 100, cut: [] };
const dispatch = (position, overrides) => ({
  position, order: 0, at, role, result: 'pick', picks: [target], ...overrides,
});
const launch = (position, overrides) => ({
  position, at, child: marker + position, outcome: 'started', role,
  requested: target, returned: null, stated: null, ...overrides,
});
const source = (dispatches = [], launches = [], overrides) => ({
  id: marker, read, dispatches, launches, ...overrides,
});
const sample = (...coordinators) => ({ format: 'axstack-launch-routing/1', coordinators });
const noRun = 'no run for this role and no model source';

function run(args, status = 0, flags = [], timeout) {
  const result = spawnSync(process.execPath, [...flags, script, ...args], {
    encoding: 'utf8', timeout, killSignal: 'SIGKILL',
  });
  assert.ifError(result.error);
  const { stdout, stderr } = result;
  assert.doesNotMatch(stdout + stderr, new RegExp(marker));
  assert.equal(result.status, status, stderr || stdout);
  assert.equal(status ? stdout : stderr, '');
  return status ? stderr : stdout;
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), marker));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let index = 0;
  function write(data) {
    const file = join(dir, String(++index));
    writeFileSync(file, Buffer.isBuffer(data) ? data : JSON.stringify(data));
    return file;
  }
  function report(...sources) {
    return check(run(['--json', ...sources.flatMap((s) => ['--input', write(sample(s))])]));
  }
  return { dir, write, report };
}

function check(output) {
  const data = JSON.parse(output);
  const {
    launchCount, followed, bypassed, overridden, unknown,
    unknownCauses, sources, changes,
  } = data;
  const total = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
  assert.equal(launchCount, followed + bypassed + overridden + unknown);
  assert.equal(unknown, total(unknownCauses));
  assert.equal(overridden, total(changes));
  assert.equal(bypassed, total(sources.bypassed));
  assert.equal(overridden, total(sources.overridden));
  assert.match(data.caveat, /only the selected threads/i);
  assert.match(data.caveat, /unknown does not establish a bypass/i);
  assert.equal(
    data.summary['Overrides and bypasses without stated instructions'],
    bypassed + overridden - sources.bypassed['by instruction']
      - sources.overridden['by instruction'],
  );
  return data;
}

const b = { ...target, model: 'second' };
const c = { ...target, provider: 'another', model: 'third' };
const x = { ...target, provider: 'new' };
const cut = { result: 'cut', picks: [] };
const held = { result: 'held', picks: [] };
const error = { result: 'error', picks: [] };
const older = 'no visible match and gaps in prior history';
const outside = 'no dispatcher role for this work';
const timing = 'Old or inconsistent timestamps';
const timeAt = (minutes) => new Date(Date.parse(at) + minutes * 60000).toISOString();
const pick = (position, ...picks) => dispatch(position, { picks });
const start = (position, requested, overrides) => launch(position, { requested, ...overrides });

test('separate confirmed departures from unknowns', (t) => {
  const data = fixture(t).report(source([dispatch(4, held), dispatch(6, cut), dispatch(8)], [
    launch(1), launch(2, { stated: 'brief' }), launch(3, { stated: 'own-choice' }),
    launch(5), launch(7), start(9, b),
  ]));
  assert.match(data.caveat, /minimum count/i);
  assert.deepEqual(data.summary, {
    'Overrides and bypasses without stated instructions': 1,
    'Dispatcher asked to wait': 1,
    'No visible match with earlier gaps': 1,
    'No run or source': 1,
    'Gap may hide the latest decision': 1,
  });
});

test('retries use the earliest nonfailed position and fill missing information', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(3)], [
    launch(4, { child: 'retry', stated: 'brief' }), launch(1, { outcome: 'failed', child: 'retry' }),
    start(2, { ...target, effort: null }, { child: 'retry', outcome: 'unclear', role: null }),
    start(5, { ...target, effort: null }, { returned: target }),
  ]));
  assert.equal(data.duplicates, 1);
  assert.equal(data.failedAttempts, 1);
  assert.equal(data.launchCount, 2);
  assert.equal(data.sources.bypassed['by instruction'], 1);
  assert.equal(data.followed, 1);
});

test('conflicts within requests, retries and across coordinators count once per child', (t) => {
  const { report } = fixture(t);
  const data = report(source([], [
    launch(1, { returned: b }), launch(2), launch(3, { child: launch(2).child, role: 'other' }),
    launch(4), start(5, c, { child: launch(4).child }), launch(6, { stated: 'brief' }),
    launch(7, { child: launch(6).child, stated: 'role-rule' }), launch(8),
  ]), source([], [launch(8)], { id: 'second' }));
  assert.equal(data.launchCount, 5);
  assert.equal(data.duplicates, 4);
  assert.equal(data.unknownCauses['contradictory evidence'], 5);
});

test('launch evidence takes priority over an unsupported role', (t) => {
  const data = fixture(t).report(source([], [
    launch(1, { child: null, role: 'other' }), launch(2, { child: null }),
    launch(3, { role: 'other', outcome: 'unclear' }), launch(4, { role: null }),
    start(5, { ...target, effort: null }, { role: 'lane-vote' }), launch(6, { returned: b, role: 'other' }),
  ]));
  assert.equal(data.unknownCauses['unverified start'], 3);
  assert.equal(data.unknownCauses['incomplete model settings'], 1);
  assert.equal(data.unknownCauses['unidentified role'], 1);
  assert.equal(data.unknownCauses['contradictory evidence'], 1);
});

test('roles outside dispatch stay unknown even with hidden history or stated sources', (t) => {
  const data = fixture(t).report(source([], [
    launch(1, { role: 'lane-vote', stated: 'review-rule' }), launch(3, { role: 'other', stated: 'brief' }),
  ], { read: { ...read, cut: [2] } }));
  assert.equal(data.unknownCauses[outside], 2);
});

test('hidden evidence after the last call blocks matches, departures and absent-call labels', (t) => {
  const { report } = fixture(t);
  for (const extra of [[], [dispatch(1)]]) {
    const data = report(source(extra, [launch(3), start(4, b, { stated: 'brief' })],
      { read: { ...read, cut: [2] } }));
    assert.equal(data.unknownCauses['latest decision uncertain'], 2);
  }
  assert.equal(report(source([dispatch(1), dispatch(2, { role: null })], [launch(3)]))
    .unknownCauses['latest decision uncertain'], 1);
  const partial = { read: { ...read, from: 1 } };
  const data = report(source([], [launch(2)], partial));
  assert.equal(data.unknownCauses['latest decision uncertain'], 1);
});

test('a cut result for another role leaves this role’s history visible', (t) => {
  const data = fixture(t).report(source([
    dispatch(1), dispatch(2, { role: 'axstack-driver', ...cut }),
  ], [launch(3), start(4, b)]));
  assert.equal(data.followed, 1);
  assert.equal(data.overridden, 1);
});

test('only a stated source and complete history allow a bypass with no call', (t) => {
  const data = fixture(t).report(source([dispatch(1, { role: 'axstack-driver' }), dispatch(5)], [
    launch(2, { stated: 'own-choice' }), launch(3, { stated: 'role-rule' }), launch(4),
  ], { read: { ...read, cut: [5] } }));
  assert.equal(data.unknownCauses[noRun], 1);
  assert.deepEqual(data.sources.bypassed, {
    'by instruction': 1, 'by thread': 1,
  });
  assert.equal(
    data.summary['Overrides and bypasses without stated instructions'],
    1,
  );
});

test('an independent choice conflicts with a match', (t) => {
  const data = fixture(t).report(source([dispatch(1)], [launch(2), launch(3), launch(4, { stated: 'own-choice' })]));
  assert.equal(data.followed, 2);
  assert.equal(data.unknownCauses['contradictory evidence'], 1);
});

test('all picks of a call match in any order even beside a hold or failure', (t) => {
  const data = fixture(t).report(source([
    dispatch(1, { order: 2, ...held }), dispatch(1), dispatch(1, { order: 1, picks: [b] }),
    dispatch(1, { order: 3, ...error }),
  ], [start(2, b), launch(3)]));
  assert.equal(data.followed, 2);
});

test('a same-call cut obscures a mismatch but preserves a visible match', (t) => {
  const { report } = fixture(t);
  for (const extra of [cut, { role: null }, null]) {
    const runs = [dispatch(10)];
    if (extra) runs.push(dispatch(10, { order: 1, ...extra }));
    const data = report(source(runs, [launch(11), start(12, b)], { read: { ...read, cut: extra ? [] : [10] } }));
    assert.equal(data.followed, 1);
    assert.equal(data.unknownCauses['latest decision uncertain'], 1);
  }
});

test('a cut outranks a hold or error, even hours later', (t) => {
  const { report } = fixture(t);
  for (const extra of [[], [dispatch(1, { order: 1, ...held }), dispatch(1, { order: 2, ...error })]]) {
    const data = report(source([dispatch(1, cut), ...extra], [launch(2, { at: timeAt(240) })]));
    assert.equal(data.unknownCauses['latest decision uncertain'], 1);
  }
});

test('a hold outranks failure and both outrank an earlier match', (t) => {
  const data = fixture(t).report(source([
    dispatch(1), dispatch(2, error), dispatch(4, { order: 1, ...error }), dispatch(4, held),
  ], [launch(3), launch(5)]));
  assert.equal(data.unknownCauses['dispatcher failed'], 1);
  assert.equal(data.unknownCauses['dispatcher advised waiting'], 1);
  assert.equal(data.summary['Dispatcher asked to wait'], 1);
});

test('a held call does not affect a later call or its departures', (t) => {
  const data = fixture(t).report(source([dispatch(1), dispatch(2, held), pick(4, c)],
    [launch(3), start(5, c), start(6, x)]));
  assert.equal(data.unknownCauses['dispatcher advised waiting'], 1);
  assert.equal(data.followed, 1);
  assert.equal(data.overridden, 1);
});

test('matching an earlier call only takes priority over missing older history', (t) => {
  const { report } = fixture(t);
  for (const from of [0, 1]) {
    const data = report(source([pick(2, b), dispatch(1)], [launch(3)], { read: { ...read, from } }));
    assert.equal(data.unknownCauses['only an older pick matches'], 1);
  }
});

test('an older gap prevents an override but permits an exact latest match', (t) => {
  const { report } = fixture(t);
  for (const extra of [null, cut, { role: null }]) {
    const runs = extra ? [dispatch(1, extra), dispatch(2)] : [dispatch(2)];
    const data = report(source(runs, [start(3, b), launch(4)], { read: { ...read, cut: extra ? [] : [1] } }));
    assert.equal(data.unknownCauses[older], 1);
    assert.equal(data.followed, 1);
  }
});

test('a departure compares with the closest settings from the entire latest panel', (t) => {
  const data = fixture(t).report(source([pick(1, target, b, c)], [
    start(2, { ...b, effort: 'low' }), launch(3), start(4, c),
  ]));
  assert.equal(data.followed, 2);
  assert.deepEqual(data.changes, {
    'different effort': 1, 'different model': 0, 'different lab': 0,
  });
});

test('a brief explains a model override and an unclear child cannot change another label', (t) => {
  const data = fixture(t).report(source([dispatch(1), pick(4, c)], [
    start(2, b, { stated: 'brief' }), launch(3, { child: null }), start(5, x),
  ]));
  assert.equal(data.changes['different model'], 1);
  assert.equal(data.changes['different lab'], 1);
  assert.equal(data.sources.overridden['by instruction'], 1);
  assert.equal(
    data.summary['Overrides and bypasses without stated instructions'],
    1,
  );
});

test('count each timing anomaly once per comparison', (t) => {
  const data = fixture(t).report(source([
    dispatch(1), dispatch(4, { at: timeAt(5) }), dispatch(6), dispatch(6, { order: 1, at: timeAt(1) }),
  ], [
    launch(2, { at: timeAt(30) }), start(3, b, { at: timeAt(31) }), launch(5), launch(7),
    launch(8, { at: timeAt(90) }), launch(9, { child: null, at: timeAt(90) }),
  ]));
  assert.equal(data[timing], 4);
  assert.equal(data.followed, 4);
  assert.equal(data.overridden, 1);
});

function checkGroups(data, beyond, most, within) {
  assert.deepEqual(data.followedGroups, {
    'launches after the first in each group': beyond,
    'largest group': most,
    'most in one group in ten minutes': within,
  });
}

test('include both endpoints and exclude mismatches', (t) => {
  const { report } = fixture(t);
  const launches = [25, 0, 10, 5].map((minute, i) => launch(i + 2, { at: timeAt(minute) }));
  const rows = [...launches, start(6, b)];
  checkGroups(report(source([dispatch(1)], rows)), 3, 4, 3);
  checkGroups(report(source([dispatch(1)], [start(2, b)])), 0, 0, 0);
});

function timedGroup(id, copies, minutes) {
  const launches = minutes.map((minute, i) => launch(i + 2, { child: id + i, at: timeAt(minute) }));
  return source([dispatch(1, { picks: Array(copies).fill(target) })], launches, { id });
}

for (const size of [2, 3]) {
  test(`two identical answers followed by ${size} launches`, (t) => {
    const runs = [dispatch(1), dispatch(2)];
    const rows = Array.from({ length: size }, (_, i) => launch(i + 3));
    const data = fixture(t).report(source(runs, rows));
    assert.equal(data.followed, size);
    checkGroups(data, size - 1, size, size);
  });
}

test('identical picks in one command leave the group intact', (t) => {
  const { report } = fixture(t);
  const pair = source([pick(1, target, target)],
    [launch(2), launch(3)]);
  checkGroups(report(pair), 1, 2, 2);
  const six = timedGroup('a', 2, [0, 1, 2, 20, 40, 60]);
  checkGroups(report(six), 5, 6, 3);
  const five = timedGroup('b', 2, [0, 0, 0, 120, 300]);
  checkGroups(report(five), 4, 5, 3);
});

test('a smaller group has the busiest ten minutes', (t) => {
  const { report } = fixture(t);
  const dense = timedGroup('a', 1, [0, 1, 2, 3]);
  const spread = timedGroup('b', 2, [0, 20, 40, 60, 80]);
  checkGroups(report(dense, spread), 7, 5, 4);
  const larger = timedGroup('c', 1, [0, 20, 40, 60, 80]);
  checkGroups(report(larger, dense), 7, 5, 4);
  checkGroups(report(dense, larger), 7, 5, 4);
});

test('group by command, role, thread and settings', (t) => {
  const { report } = fixture(t);
  const first = source([pick(1, target, target, b), dispatch(1, { order: 1, role: 'axstack-driver' }), dispatch(8)], [
    launch(2), launch(3), launch(4, { at: timeAt(15) }), start(5, b),
    launch(6, { role: 'axstack-driver' }), launch(9),
  ]);
  const second = source([dispatch(1)], [launch(11), launch(12)], { id: 'second' });
  checkGroups(report(first, second), 3, 3, 2);
  checkGroups(report(second, first), 3, 3, 2);
});

test('empty samples and dispatcher runs alone measure nothing', (t) => {
  const { write } = fixture(t);
  for (const data of [sample(), sample(source()), sample(source([dispatch(1)]))]) {
    const file = write(data);
    for (const flags of [[], ['--json']]) {
      const out = run(['--input', file, ...flags]);
      if (flags.length) assert.equal(check(out).launchCount, 0);
      assert.match(out, /no launches to count/i);
      assert.doesNotMatch(out, /%|NaN|Infinity/);
    }
  }
});


// Compare transformations of a history against its own result, without predicting its labels.
test('seeded histories preserve independence, time invariance, hiding and every visible completion', async () => {
  const { labelLaunches } = await import('../runtime/allocation/launch-routing.mjs');
  assert.equal(typeof labelLaunches, 'function');
  assert.deepEqual(labelLaunches(source([dispatch(1)], [launch(2), launch(3, { child: launch(2).child })])),
    [{ position: 2, label: 'followed', reason: null }]);
  let seed = 92417;
  function choose(items) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return items[Math.floor(seed / 2 ** 32 * items.length)];
  }
  const settings = [target, b, c, x];
  const fills = [...settings.map((p) => ({ result: 'pick', picks: [p] })), held, error];
  const roles = [role, 'axstack-driver'];
  const covered = new Set();
  for (let trial = 0; trial < 400; trial++) {
    const runs = Array.from({ length: choose([0, 1, 2, 4, 6]) }, (_, order) =>
      dispatch(choose([2, 4, 6]), { order, role: choose([...roles, role, null]), ...choose([...fills, cut]) }));
    const launches = [3, 5, 7].map((p) => start(p, choose(settings), {
      role: choose(roles), stated: choose([null, 'brief', 'own-choice']),
    }));
    const history = source(runs, launches, { read: {
      from: choose([0, 0, 0, 1]), to: 10, cut: choose([[], [], [2], [4], [6]]),
    } });
    const copy = structuredClone(history);
    const baseline = labelLaunches(history);
    assert.deepEqual(history, copy);
    assert.deepEqual(baseline.map((r) => r.position), [3, 5, 7]);
    for (const row of baseline) covered.add(row.label);
    const result = (changes) => labelLaunches({ ...history, ...changes });
    const retime = (row) => ({ ...row, at: timeAt(choose([-90, -1, 1, 31, 120])) });
    assert.deepEqual(result({ dispatches: runs.map(retime), launches: launches.map(retime) }), baseline);
    assert.deepEqual(result({ launches: launches.toReversed() }), baseline);
    assert.deepEqual(result({ launches: [launch(1), ...launches] }).slice(1), baseline);
    for (const [i, row] of launches.entries()) assert.deepEqual(result({ launches: [row] }), [baseline[i]]);

    function hide(changes) {
      for (const [i, row] of result(changes).entries()) {
        assert.ok(row.label === baseline[i].label || row.label === 'unknown');
        if (row.reason === noRun) assert.equal(baseline[i].reason, noRun);
      }
    }
    function fill(changes) {
      for (const [i, row] of result(changes).entries()) {
        if (baseline[i].label !== 'unknown') assert.equal(row.label, baseline[i].label);
      }
    }
    for (const [i, run] of runs.entries()) {
      hide({ dispatches: runs.with(i, { ...run, ...cut }) });
      hide({ dispatches: runs.with(i, { ...run, role: null }) });
      if (run.role && run.result !== 'cut') continue;
      for (const role of run.role ? [run.role] : roles) {
        for (const value of fills) fill({ dispatches: runs.with(i, { ...run, ...value, role }) });
      }
    }
    for (const position of [2, 4, 6]) {
      hide({ read: { ...history.read, cut: [...new Set([...history.read.cut, position])] } });
    }
    for (const position of [...history.read.cut, ...(history.read.from ? [0] : [])]) {
      for (const role of roles) for (const value of fills) {
        fill({
          read: { ...history.read, from: 0, cut: history.read.cut.filter((p) => p !== position) },
          dispatches: [...runs, dispatch(position, { ...value, role, order: runs.length })],
        });
      }
    }
  }
  assert.deepEqual([...covered].sort(), ['bypassed', 'followed', 'overridden', 'unknown']);
});

test('text and JSON report the same totals under read-only permissions', (t) => {
  const { write } = fixture(t);
  const file = write(sample(source([dispatch(1), dispatch(5)], [
    launch(2, { requested: { ...target, model: 'different' } }), launch(3), launch(4, { stated: 'brief' }),
    launch(6, { requested: { ...target, model: 'new' } }), launch(7, { role: 'other', stated: 'brief' }),
  ])));
  const flags = ['--permission', '--allow-fs-read=' + runtime, '--allow-fs-read=' + file];
  const data = check(run(['--input', file, '--json'], 0, flags));
  assert.equal(data.followed, 2);
  assert.equal(data.unknownCauses[outside], 1);
  assert.equal(data.changes['different model'], 2);
  const text = run(['--input', file], 0, flags);
  assert.ok(text.includes(data.caveat));
  assert.match(text, /Overrides and bypasses.*No run or source.*Gap/);
  const rows = text.trim().split('\n').map((line) => line.split(' | '));
  function counts(cells) {
    return Object.fromEntries(cells.map((cell) => {
      const [name, value] = cell.split(': ');
      return [name, Number(value)];
    }));
  }
  const {
    threadCount, launchCount, followed, bypassed, overridden, unknown,
    failedAttempts, duplicates,
  } = data;
  assert.deepEqual(counts(rows[0]), data.summary);
  assert.deepEqual(counts(rows[1]), {
    'threads counted': threadCount, 'launches counted': launchCount,
    followed, bypassed, overridden, unknown,
  });
  assert.deepEqual(counts(rows[2]), {
    'failed attempts': failedAttempts, 'duplicate entries': duplicates,
    [timing]: data[timing],
  });
  const groups = Object.fromEntries(rows.slice(3, -1).map(([name, ...cells]) => [name, counts(cells)]));
  assert.deepEqual(groups, {
    'Followed launches by thread, role, settings and latest command':
      data.followedGroups,
    'Why unknown': data.unknownCauses,
    'Model source for bypassed': data.sources.bypassed,
    'Model source for overridden': data.sources.overridden,
    'First change': data.changes,
  });
});

test('rejects a reversed read interval even with no events', (t) => {
  const file = fixture(t).write(sample(source([], [], { read: { ...read, from: 101 } })));
  assert.equal(run(['--input', file], 1),
    'Invalid input 1 at coordinators[].read.to\n');
});

test('rejects a launch above the read interval', (t) => {
  const file = fixture(t).write(sample(source([], [launch(101)])));
  assert.equal(run(['--input', file], 1),
    'Invalid input 1 at coordinators[].launches[].position\n');
});

test('rejects two launches at one position in either file order', (t) => {
  const { write } = fixture(t);
  const launches = [launch(1), launch(1, { child: 'another' })];
  for (const order of [launches, launches.toReversed()]) {
    const file = write(sample(source([], order)));
    assert.equal(run(['--input', file], 1),
      'Invalid input 1 at coordinators[].launches[].position\n');
  }
});

test('rejects launches at dispatcher or cut command positions even when the launch failed', (t) => {
  const { write } = fixture(t);
  for (const row of [launch(3), launch(3, { outcome: 'failed', child: null })]) {
    for (const data of [source([dispatch(3)], [row]), source([], [row], { read: { ...read, cut: [3] } })]) {
      const file = write(sample(data));
      assert.equal(run(['--input', file], 1),
        'Invalid input 1 at coordinators[].launches[].position\n');
    }
  }
});

test('rejects a cut command below the start of the read interval', (t) => {
  const file = fixture(t).write(sample(source([], [], { read: { ...read, from: 2, cut: [1] } })));
  assert.equal(run(['--input', file], 1),
    'Invalid input 1 at coordinators[].read.cut[]\n');
});

test('rejects dispatches and launches below the read interval', (t) => {
  const { write } = fixture(t);
  const bounds = { read: { ...read, from: 2 } };
  const runFile = write(sample(source([dispatch(1)], [], bounds)));
  const launchFile = write(sample(source([], [launch(1)], bounds)));
  assert.equal(run(['--input', runFile], 1),
    'Invalid input 1 at coordinators[].dispatches[].position\n');
  assert.equal(run(['--input', launchFile], 1),
    'Invalid input 1 at coordinators[].launches[].position\n');
});

test('rejects a named pipe without waiting for a writer', (t) => {
  const pipe = join(fixture(t).dir, 'pipe');
  const result = spawnSync('mkfifo', [pipe]);
  if (result.error?.code === 'ENOENT') return t.skip('mkfifo unavailable');
  assert.ifError(result.error);
  assert.equal(result.status, 0);
  assert.equal(run(['--input', pipe], 1, [], 3000),
    'Invalid input 1 at document\n');
});

test('refuses a symlink to a valid input', (t) => {
  const { dir, write } = fixture(t);
  const link = join(dir, 'link');
  symlinkSync(write(sample()), link);
  assert.equal(run(['--input', link], 1),
    'Invalid input 1 at document\n');
});

test('without read permission the input stays private', (t) => {
  const file = fixture(t).write(sample());
  const flags = ['--permission', '--allow-fs-read=' + runtime];
  assert.equal(run(['--input', file], 1, flags),
    'Invalid input 1 at document\n');
});

test('bad files and malformed records disclose only input number and fixed field paths', (t) => {
  const { write, dir } = fixture(t);
  const first = write(sample(source([], [], { id: 'first' })));
  const valid = sample(source([dispatch(1)], [launch(2, { stated: 'brief', returned: target })]));
  const badBytes = Buffer.from(JSON.stringify(valid));
  badBytes[badBytes.indexOf(target.model)] = 0xff;
  const limit = Buffer.from(JSON.stringify(valid).padEnd(1024 * 1024));
  assert.equal(check(run(['--input', write(limit), '--json'])).followed, 1);
  const invalid = [
    sample(source([], [], { id: 'first' })), sample(source([], [], { [marker]: 1 })),
    sample(source([dispatch(101)])), sample(source([dispatch(1), dispatch(1)])),
    sample(source([dispatch(1, { result: 'error' })])), sample(source([dispatch(1, { picks: [] })])),
    sample(source([dispatch(1, { role: 'other' })])), sample(source([], [launch(-1)])),
    sample(source([], [launch(1, { at: '2026-02-31T00:00:00.000Z' })])),
    sample(source([], [launch(1, { returned: { ...target, model: 1 } })])),
    sample(source([], [launch(1, { requested: { ...target, [marker]: true } })])),
    sample(source([], [], { read: { ...read, cut: [101] } })), { ...sample(), coordinators: {} },
    Buffer.from('{"' + marker + '":'), badBytes, Buffer.concat([limit, Buffer.from(' ')]),
  ];
  for (const bad of ['Upper', 'a b', '', 'x'.repeat(41)]) {
    invalid.push(sample(source([], [], { id: bad })), sample(source([], [launch(1, { child: bad })])));
  }
  const short = '2026-01-01T00:00:00Z';
  invalid.push(sample(source([dispatch(1, { at: short })])), sample(source([], [launch(1, { at: short })])),
    sample(source([pick(1, { ...target, provider: ' ' })])),
    sample(source([], [start(1, { ...target, model: '' })])),
    sample(source([], [launch(1, { returned: { ...target, effort: '\t' } })])));
  const strings = ['format', 'role', 'result', 'at', 'outcome', 'stated'];
  for (const key of strings) invalid.push(JSON.parse(JSON.stringify(valid, (k, v) => k === key ? marker : v)));
  for (const file of [dir, join(dir, marker), ...invalid.map(write)]) {
    const error = run(['--input', first, '--input', file], 1);
    assert.match(error,
      /^Invalid input 2 at (document|coordinators[.a-z[\]]*|format)\n$/,
    );
  }
  const badTime = write(sample(source([], [launch(1, { at: marker })])));
  assert.equal(run(['--input', badTime], 1),
    'Invalid input 1 at coordinators[].launches[].at\n');
});

test('usage rejects unknown flags, missing files and repeated switches', () => {
  const help = run(['--help']);
  assert.match(help, /--input PATH.*--json/);
  assert.match(help, /axstack-launch-routing\/1/);
  assert.match(help, /read\.cut.*shell/i);
  assert.match(help, /providerInstanceId/);
  assert.match(help, /--evidence.*--classify/);
  assert.match(help, /30 minutes/);
  assert.ok(help.trim().split('\n').length < 50);
  assert.match(help, /earlier gaps/i);
  assert.match(help, /no raw values/i);
  for (const args of [[], ['--input'], [marker], ['--json', '--json']]) {
    assert.match(run(args, 1), /run node/i);
  }
});

for (const [gap, extra] of [
  ['unreadable result', cut],
  ['missing role', { role: null }],
  ['partial command', null],
]) {
  test(`count both matches with ${gap}`, (t) => {
    const runs = [dispatch(1)];
    if (extra) runs.push(dispatch(1, { order: 1, ...extra }));
    const bounds = { read: { ...read, cut: extra ? [] : [1] } };
    const data = fixture(t).report(
      source(runs, [launch(2), launch(3)], bounds),
    );
    assert.equal(data.followed, 2);
    checkGroups(data, 1, 2, 2);
  });
}

test('a provider match takes priority over a model match', (t) => {
  const modelOnly = { ...x, effort: 'low' };
  const providerOnly = { ...b, effort: 'low' };
  const data = fixture(t).report(
    source([pick(1, modelOnly, providerOnly)], [launch(2)]),
  );
  assert.equal(data.changes['different model'], 1);
});

test('rejects a fractional launch position', (t) => {
  const file = fixture(t).write(sample(source([], [launch(1.5)])));
  assert.equal(run(['--input', file], 1),
    'Invalid input 1 at coordinators[].launches[].position\n');
});

test('rejects a negative order in a command', (t) => {
  const runs = [dispatch(1, { order: -1 })];
  const file = fixture(t).write(sample(source(runs)));
  assert.equal(run(['--input', file], 1),
    'Invalid input 1 at coordinators[].dispatches[].order\n');
});

test('reject a UTF-8 byte order mark', (t) => {
  const bytes = Buffer.from('\uFEFF' + JSON.stringify(sample()));
  const file = fixture(t).write(bytes);
  assert.equal(run(['--input', file], 1),
    'Invalid input 1 at document\n');
});

test('require an explicit null for a missing reply', (t) => {
  const row = launch(1);
  delete row.returned;
  const file = fixture(t).write(sample(source([], [row])));
  assert.equal(run(['--input', file], 1),
    'Invalid input 1 at coordinators[].launches[].returned\n');
});

test('reject --json in place of an input path', () => {
  assert.match(run(['--input', '--json'], 1), /run node/i);
});
