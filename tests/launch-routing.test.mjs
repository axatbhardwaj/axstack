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
const noRun = 'complete record, no dispatcher run found for that role';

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
  const { launches, followed, bypassed, overridden, unknown, reasons, stated, differences } = data;
  const total = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
  assert.equal(launches, followed + bypassed + overridden + unknown);
  assert.equal(unknown, total(reasons));
  assert.equal(overridden, total(differences));
  assert.equal(bypassed, total(stated.bypassed));
  assert.equal(overridden, total(stated.overridden));
  assert.match(data.note, /chosen sample.*these coordinators only.*unknown is not evidence of a bypass/i);
  assert.deepEqual(data.headlines, {
    'Departures with no stated purpose': bypassed + overridden
      - stated.bypassed['on purpose'] - stated.overridden['on purpose'],
    'Complete record, no dispatcher run found for that role': reasons[noRun],
    'Record incomplete': reasons['record incomplete'],
  });
  return data;
}

test('multiple files count departures by first difference and stated purpose', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(1, { picks: [target, target, target] })], [
    launch(2, { requested: { ...target, effort: null }, returned: target }),
    launch(3, { requested: { ...target, effort: 'low' }, stated: 'brief' }),
    launch(4, { requested: { ...target, provider: 'new', model: 'new' }, stated: 'own-choice' }),
  ]), source([dispatch(1, { result: 'held', picks: [] })], [launch(5)], { id: 'second' }));
  assert.equal(data.coordinators, 2);
  assert.equal(data.followed, 1);
  assert.equal(data.overridden, 3);
  assert.deepEqual(data.differences, { lab: 1, model: 0, effort: 1, 'launched despite a hold': 1 });
  assert.deepEqual(data.stated.overridden, { 'on purpose': 1, 'own choice': 1, 'none given': 1 });
  assert.equal(data.headlines['Departures with no stated purpose'], 2);
});

test('launches alone distinguish explicit choices from an absent run', (t) => {
  const { report } = fixture(t);
  const data = report(source([], [
    launch(1, { role: 'lane-vote', stated: 'review-rule' }),
    launch(2, { role: 'other', stated: 'role-rule' }),
    launch(3, { stated: 'own-choice' }), launch(4),
    launch(5, { outcome: 'failed', child: null }),
  ]));
  assert.equal(data.failed, 1);
  assert.equal(data.launches, 4);
  assert.deepEqual(data.stated.bypassed, { 'on purpose': 2, 'own choice': 1, 'none given': 0 });
  assert.equal(data.reasons[noRun], 1);
  assert.equal(data.headlines['Departures with no stated purpose'], 1);
});

test('empty samples and dispatcher runs alone measure nothing', (t) => {
  const { write } = fixture(t);
  for (const data of [sample(), sample(source()), sample(source([dispatch(1)]))]) {
    const file = write(data);
    for (const flags of [[], ['--json']]) {
      const out = run(['--input', file, ...flags]);
      if (flags.length) assert.equal(check(out).launches, 0);
      assert.match(out, /nothing was measured/i);
      assert.doesNotMatch(out, /%|NaN|Infinity/);
    }
  }
});

test('each panel seat serves only one launch', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(1, { picks: [target, target] })], [launch(2), launch(3), launch(4)]));
  assert.equal(data.followed, 2);
  assert.equal(data.reasons['picks already used'], 1);
});

test('one pick cannot explain three identical launches', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(1)], [launch(2), launch(3), launch(4, { stated: 'brief' })]));
  assert.equal(data.followed, 1);
  assert.equal(data.reasons['picks already used'], 2);
});

test('panel matches take priority over an effort change in either launch order', (t) => {
  const { report } = fixture(t);
  const b = { ...target, provider: 'second', model: 'b' };
  const c = { ...target, provider: 'third', model: 'c' };
  const changed = { ...b, effort: 'low' };
  for (const order of [[changed, target, c], [c, target, changed]]) {
    const data = report(source([dispatch(1, { picks: [target, b, c] })],
      order.map((requested, i) => launch(i + 2, { requested }))));
    assert.equal(data.followed, 2);
    assert.equal(data.differences.effort, 1);
  }
});

test('a departure outside the panel cannot take a later exact match', (t) => {
  const { report } = fixture(t);
  const picks = [target, { ...target, provider: 'second' }, { ...target, provider: 'third' }];
  const requests = [{ ...target, provider: 'outside' }, ...picks];
  const data = report(source([dispatch(1, { picks })], requests.map((requested, i) => launch(i + 2, { requested }))));
  assert.equal(data.followed, 3);
  assert.equal(data.reasons['picks already used'], 1);
});

test('departures use the closest remaining seat of the newest run by order', (t) => {
  const { report } = fixture(t);
  const picks = [{ ...target, provider: 'second' }, { ...target, model: 'b' }, target];
  const data = report(source([dispatch(1, { picks, order: 1 }), dispatch(1, { picks: [picks[0]] })], [
    launch(3, { requested: { ...target, model: 'c' } }), launch(2, { requested: { ...target, effort: 'low' } }),
  ]));
  assert.equal(data.differences.effort, 1);
  assert.equal(data.differences.model, 1);
});

test('newest differing pick is consumed first even within one shell call', (t) => {
  const { report } = fixture(t);
  const newer = { ...target, model: 'newer' };
  const data = report(source([dispatch(1, { order: 1, picks: [newer] }), dispatch(1)], [
    launch(3), launch(2, { requested: { ...newer, effort: 'different' } }),
  ]));
  assert.equal(data.differences.effort, 1);
  assert.equal(data.followed, 1);
});

test('higher order wins when both picks in one call differ from the launch', (t) => {
  const { report } = fixture(t);
  const newer = { ...target, model: 'newer' };
  const data = report(source([dispatch(1), dispatch(1, { order: 1, picks: [newer] })], [
    launch(2, { requested: { ...newer, effort: 'different' } }),
  ]));
  assert.equal(data.differences.effort, 1);
});

test('exact picks outrank newer alternatives and use the newest exact seat', (t) => {
  const { report } = fixture(t);
  const alternative = { ...target, model: 'other' };
  const pair = report(source([dispatch(1), dispatch(2, { picks: [alternative] })],
    [launch(3), launch(4, { requested: alternative })]));
  assert.equal(pair.followed, 2);
  const data = report(source([
    dispatch(1), dispatch(2, { at: '2026-01-01T00:01:00.000Z' }),
  ], [launch(4, { at: '2026-01-01T00:02:00.000Z' }), launch(5, { at: '2026-01-01T00:30:01.000Z' })]));
  assert.equal(data.followed, 1);
  assert.equal(data.reasons['picks already used'], 1);
});

test('retries fill gaps at the earliest position and conflicts count once across files', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(2)], [
    launch(3, { child: 'retry' }), launch(1, { child: 'retry', role: null, requested: { ...target, model: null } }),
    launch(4), launch(5, { returned: { ...target, effort: 'different' } }),
    launch(6), launch(7, { child: launch(6).child, role: 'other' }),
    launch(8), launch(9, { child: launch(8).child, requested: { ...target, model: 'different' } }),
    launch(10),
  ]), source([], [launch(10)], { id: 'second' }));
  assert.equal(data.launches, 6);
  assert.equal(data.repeats, 4);
  assert.equal(data.reasons[noRun], 1);
  assert.equal(data.followed, 1);
  assert.equal(data.reasons['records conflict'], 4);
});

test('a later started record confirms an unclear child at its original position', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(2)], [
    launch(1, { outcome: 'unclear' }), launch(3, { child: launch(1).child }),
  ]));
  assert.equal(data.repeats, 1);
  assert.equal(data.launches, 1);
  assert.equal(data.reasons[noRun], 1);
});

test('retries supply a missing purpose and expose conflicting purposes', (t) => {
  const { report } = fixture(t);
  const data = report(source([], [
    launch(1), launch(2, { child: launch(1).child, stated: 'brief' }),
    launch(3, { stated: 'brief' }), launch(4, { child: launch(3).child, stated: 'own-choice' }),
  ]));
  assert.equal(data.stated.bypassed['on purpose'], 1);
  assert.equal(data.reasons['records conflict'], 1);
});

test('unconfirmed launches, missing settings and unclear roles cannot match', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(1)], [
    launch(2, { outcome: 'unclear' }), launch(3, { child: null }), launch(4, { child: null }),
    launch(5, { requested: { ...target, provider: null } }), launch(6, { role: null }), launch(7),
  ]));
  assert.equal(data.reasons['launch not confirmed'], 3);
  assert.equal(data.reasons['settings missing'], 1);
  assert.equal(data.reasons['role unclear'], 1);
  assert.equal(data.reasons['earlier launch unclear'], 1);
});

test('an unresolved launch between a pick and a departure prevents an override', (t) => {
  const { report } = fixture(t);
  for (const gap of [{ child: null }, { requested: { ...target, effort: null } }, { role: null }]) {
    for (const position of [1, 3]) {
      const data = report(source([dispatch(2)], [
        launch(4, { requested: { ...target, effort: 'different' } }), launch(position, gap),
      ]));
      assert.equal(data.reasons['earlier launch unclear'], Number(position === 3));
      assert.equal(data.overridden, Number(position === 1));
    }
  }
});

test('only an unresolved launch after the pick can obscure an exact match', (t) => {
  const { report } = fixture(t);
  for (const gap of [{ child: null }, { requested: { ...target, effort: null } }, { role: null }]) {
    for (const position of [1, 3]) {
      const data = report(source([dispatch(2)], [launch(4), launch(position, gap)]));
      assert.equal(data.reasons['earlier launch unclear'], Number(position === 3));
      assert.equal(data.followed, Number(position === 1));
    }
  }
});

test('a shared child creates one conflict but obscures a pick in each affected coordinator', (t) => {
  const { report } = fixture(t);
  const group = (id) => source([dispatch(1)], [launch(2), launch(3, { child: id })], { id });
  const data = report(group('first'), group('second'));
  assert.equal(data.reasons['records conflict'], 1);
  assert.equal(data.reasons['earlier launch unclear'], 2);
});

test('a retry with conflicting roles obscures an exact match for either role', (t) => {
  const { report } = fixture(t);
  const other = 'axstack-driver';
  const data = report(source([dispatch(1), dispatch(2, { role: other })], [
    launch(3), launch(4, { role: other, child: launch(3).child }), launch(5), launch(6, { role: other }),
  ]));
  assert.equal(data.reasons['records conflict'], 1);
  assert.equal(data.reasons['earlier launch unclear'], 2);
});

test('a cut before the launch hides a possible run, a later cut does not', (t) => {
  const { report } = fixture(t);
  for (const cut of [[], [1], [3]]) {
    const data = report(source([], [launch(2)], { read: { ...read, cut } }));
    assert.equal(data.reasons['record incomplete'], Number(cut[0] === 1));
    assert.equal(data.reasons[noRun], Number(cut[0] !== 1));
  }
});

test('a cut in the matching shell command hides a possible later decision', (t) => {
  const { report } = fixture(t);
  const sampleAt = (position) => report(source([dispatch(10)], [launch(11)], { read: { ...read, cut: [position] } }));
  assert.equal(sampleAt(10).reasons['record incomplete'], 1);
  assert.equal(sampleAt(9).followed, 1);
});

test('hidden decisions after a pick obscure an exact match, earlier ones do not', (t) => {
  const { report } = fixture(t);
  const future = '2026-01-01T00:01:00.000Z';
  for (const hidden of [null, { result: 'cut', picks: [] }, { role: null }, { at: future }]) {
    for (const position of [1, 3]) {
      const runs = [dispatch(2)];
      if (hidden) runs.push(dispatch(position, hidden));
      const data = report(source(runs, [launch(4)], { read: { ...read, cut: hidden ? [] : [position] } }));
      assert.equal(data.reasons['record incomplete'], Number(position === 3));
      assert.equal(data.followed, Number(position === 1));
    }
  }
});

test('a newer hold makes an exact match uncertain even in the same shell call', (t) => {
  const { report } = fixture(t);
  const held = { result: 'held', picks: [] };
  for (const hold of [dispatch(2, held), dispatch(1, { ...held, order: 1 })]) {
    const data = report(source([dispatch(1), hold], [launch(3)]));
    assert.equal(data.reasons['later hold unclear'], 1);
  }
});

test('a newer hold takes priority over an open differing pick and leaves it unused', (t) => {
  const { report } = fixture(t);
  const held = { result: 'held', picks: [] };
  const different = { requested: { ...target, model: 'different' } };
  for (const hold of [dispatch(2, held), dispatch(1, { ...held, order: 1 })]) {
    const runs = [dispatch(1), hold, dispatch(4, { picks: [different.requested] })];
    const data = report(source(runs, [
      launch(3, different), launch(5, different), launch(6, { requested: { ...target, effort: 'low' } }),
    ]));
    assert.equal(data.differences['launched despite a hold'], 1);
    assert.equal(data.followed, 1);
    assert.equal(data.differences.effort, 1);
  }
});

test('an earlier hold, another role, a different pick or an error preserves an exact match', (t) => {
  const { report } = fixture(t);
  const held = { result: 'held', picks: [] };
  for (const other of [
    dispatch(1, held), dispatch(2, held), dispatch(3, { ...held, role: 'axstack-driver' }),
    dispatch(3, { picks: [{ ...target, model: 'different' }] }), dispatch(3, { result: 'error', picks: [] }),
  ]) {
    assert.equal(report(source([dispatch(2, { order: 1 }), other], [launch(4)])).followed, 1);
  }
});

test('a later hold replaces an error until a newer pick is used', (t) => {
  const { report } = fixture(t);
  const data = report(source([
    dispatch(1, { result: 'error', picks: [] }), dispatch(2, { result: 'held', picks: [] }), dispatch(4),
  ], [launch(3), launch(5), launch(6, { requested: { ...target, model: 'different' } })]));
  assert.equal(data.differences['launched despite a hold'], 1);
  assert.equal(data.followed, 1);
  assert.equal(data.reasons['picks already used'], 1);
});

test('a later expired hold cannot replace an in-window error', (t) => {
  const { report } = fixture(t);
  const later = '2026-01-01T00:31:00.000Z';
  const data = report(source([
    dispatch(1, { at: later, result: 'error', picks: [] }), dispatch(2, { result: 'held', picks: [] }),
  ], [launch(3, { at: later })]));
  assert.equal(data.reasons['dispatcher run failed'], 1);
});

test('a newer pick or hold supersedes a failed dispatcher run', (t) => {
  const { report } = fixture(t);
  const runs = [
    dispatch(1, { result: 'error', picks: [] }), dispatch(2), dispatch(4, { result: 'held', picks: [] }),
  ];
  const different = { requested: { ...target, model: 'different' } };
  const data = report(source(runs, [launch(3, different), launch(5, different)]));
  assert.equal(data.differences.model, 1);
  assert.equal(data.differences['launched despite a hold'], 1);

  const exact = report(source(runs, [launch(3, different), launch(5)]));
  assert.equal(exact.reasons['later hold unclear'], 1);
  assert.equal(exact.differences.model, 1);
});

test('a pick in the same shell call cannot supersede a dispatcher error in either order', (t) => {
  const { report } = fixture(t);
  for (const order of [0, 1]) {
    const data = report(source([
      dispatch(1, { order, result: 'error', picks: [] }), dispatch(1, { order: 1 - order }),
    ], [launch(2, { requested: { ...target, model: 'different' } })]));
    assert.equal(data.reasons['dispatcher run failed'], 1);
  }
});

test('the newest dispatcher error blocks departures but preserves earlier exact picks', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(1), dispatch(2, { result: 'error', picks: [] })], [
    launch(3, { requested: { ...target, model: 'different' } }), launch(4), launch(5, { stated: 'brief' }),
  ]));
  assert.equal(data.reasons['dispatcher run failed'], 2);
  assert.equal(data.followed, 1);
});

test('missing commands, cut results and hidden roles outweigh the newest dispatcher error', (t) => {
  const { report } = fixture(t);
  for (const extra of [null, { result: 'cut', picks: [] }, { role: null }]) {
    const runs = [dispatch(2, { result: 'error', picks: [] })];
    if (extra) runs.push(dispatch(1, extra));
    const data = report(source(runs, [launch(3)], { read: { ...read, cut: extra ? [] : [1] } }));
    assert.equal(data.reasons['record incomplete'], 1);
  }
});

test('incomplete history outranks overrides and bypasses but still permits exact matches', (t) => {
  const { report } = fixture(t);
  for (const extra of [{ role: null }, { result: 'cut', picks: [] }, null]) {
    const runs = extra ? [dispatch(1, extra), dispatch(2)] : [dispatch(2)];
    const data = report(source(runs, [
      launch(3, { requested: { ...target, model: 'new' } }), launch(4), launch(5, { stated: 'brief' }),
    ], { read: { ...read, from: extra ? 0 : 1 } }));
    assert.equal(data.reasons['record incomplete'], 2);
    assert.equal(data.followed, 1);
  }
});

test('only strictly earlier positions in the same role and coordinator match', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(2), dispatch(1, { role: 'axstack-driver', result: 'cut', picks: [] })],
    [launch(2), launch(3, { role: 'other' })]), source([], [launch(4)], { id: 'second' }));
  assert.equal(data.reasons[noRun], 3);
});

test('the 30 minute window includes its endpoint and excludes the next millisecond', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(1, { picks: [target, target] })], [
    launch(2, { at: '2026-01-01T00:30:00.000Z' }), launch(3, { at: '2026-01-01T00:30:00.001Z', stated: 'brief' }),
  ]));
  assert.equal(data.followed, 1);
  assert.equal(data.reasons['dispatcher run too old'], 1);
});

test('old cut, hidden-role, held and failed runs never count as absent', (t) => {
  const { report } = fixture(t);
  for (const run of [{ result: 'cut' }, { result: 'held', role: null }, { result: 'held' }, { result: 'error' }]) {
    const later = '2026-01-01T00:31:00.000Z';
    const data = report(source([dispatch(1, { picks: [], ...run })], [
      launch(2, { at: later }), launch(3, { at: later, stated: 'own-choice' }),
    ]));
    assert.equal(data.reasons[run.role === null ? 'record incomplete' : 'dispatcher run too old'], 2);
  }
});

test('an earlier position with a future timestamp cannot explain a launch', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(1, { at: '2026-01-01T00:00:00.001Z' })], [launch(2)]));
  assert.equal(data.reasons['record incomplete'], 1);
});

test('text and JSON report the same totals under read-only permissions', (t) => {
  const { write } = fixture(t);
  const file = write(sample(source([dispatch(1), dispatch(5)], [
    launch(2, { requested: { ...target, model: 'different' } }), launch(3), launch(4, { stated: 'brief' }),
    launch(6, { requested: { ...target, model: 'new' } }), launch(7, { role: 'other', stated: 'brief' }),
  ])));
  const flags = ['--permission', '--allow-fs-read=' + runtime, '--allow-fs-read=' + file];
  const data = check(run(['--input', file, '--json'], 0, flags));
  assert.equal(data.followed, 1);
  assert.equal(data.reasons['picks already used'], 2);
  assert.equal(data.differences.model, 1);
  const text = run(['--input', file], 0, flags);
  assert.ok(text.includes(data.note));
  assert.match(text, /Departures with no stated purpose.*Complete record, no dispatcher run found for that role.*Record incomplete/);
  const rows = text.trim().split('\n').map((line) => line.split(' | '));
  function counts(cells) {
    return Object.fromEntries(cells.map((cell) => {
      const [name, value] = cell.split(': ');
      return [name, Number(value)];
    }));
  }
  const { coordinators, launches, followed, bypassed, overridden, unknown, failed, repeats } = data;
  assert.deepEqual(counts(rows[0]), {
    coordinators, 'distinct launches': launches, followed, bypassed, overridden, unknown,
  });
  assert.deepEqual(counts(rows[1]), data.headlines);
  assert.deepEqual(counts(rows[2]), { 'failed launches': failed, 'repeats folded in': repeats });
  const groups = Object.fromEntries(rows.slice(3, -1).map(([name, ...cells]) => [name, counts(cells)]));
  assert.deepEqual(groups, {
    'Unknown reasons': data.reasons, 'Bypassed, stated': data.stated.bypassed,
    'Overridden, stated': data.stated.overridden, Differences: data.differences,
  });
});

test('rejects a reversed read interval even with no events', (t) => {
  const file = fixture(t).write(sample(source([], [], { read: { ...read, from: 101 } })));
  assert.equal(run(['--input', file], 1), '--input 1: coordinators[].read.to\n');
});

test('rejects a launch above the read interval', (t) => {
  const file = fixture(t).write(sample(source([], [launch(101)])));
  assert.equal(run(['--input', file], 1), '--input 1: coordinators[].launches[].position\n');
});

test('rejects two launches at one position in either file order', (t) => {
  const { write } = fixture(t);
  const launches = [launch(1), launch(1, { child: 'another' })];
  for (const order of [launches, launches.toReversed()]) {
    const file = write(sample(source([], order)));
    assert.equal(run(['--input', file], 1), '--input 1: coordinators[].launches[].position\n');
  }
});

test('rejects dispatches and launches below the read interval', (t) => {
  const { write } = fixture(t);
  const bounds = { read: { ...read, from: 2 } };
  const runFile = write(sample(source([dispatch(1)], [], bounds)));
  const launchFile = write(sample(source([], [launch(1)], bounds)));
  assert.equal(run(['--input', runFile], 1), '--input 1: coordinators[].dispatches[].position\n');
  assert.equal(run(['--input', launchFile], 1), '--input 1: coordinators[].launches[].position\n');
});

test('rejects a named pipe without waiting for a writer', (t) => {
  const pipe = join(fixture(t).dir, 'pipe');
  const result = spawnSync('mkfifo', [pipe]);
  if (result.error?.code === 'ENOENT') return t.skip('mkfifo unavailable');
  assert.ifError(result.error);
  assert.equal(result.status, 0);
  assert.equal(run(['--input', pipe], 1, [], 3000), '--input 1: file\n');
});

test('refuses a symlink to a valid input', (t) => {
  const { dir, write } = fixture(t);
  const link = join(dir, 'link');
  symlinkSync(write(sample()), link);
  assert.equal(run(['--input', link], 1), '--input 1: file\n');
});

test('without read permission the input stays private', (t) => {
  const file = fixture(t).write(sample());
  const flags = ['--permission', '--allow-fs-read=' + runtime];
  assert.equal(run(['--input', file], 1, flags), '--input 1: file\n');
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
  const strings = ['format', 'role', 'result', 'at', 'outcome', 'stated'];
  for (const key of strings) invalid.push(JSON.parse(JSON.stringify(valid, (k, v) => k === key ? marker : v)));
  for (const file of [dir, join(dir, marker), ...invalid.map(write)]) {
    const error = run(['--input', first, '--input', file], 1);
    assert.match(error, /^--input 2: (file|coordinators[.a-z\[\]]*|format)\n$/);
  }
  const badTime = write(sample(source([], [launch(1, { at: marker })])));
  assert.equal(run(['--input', badTime], 1), '--input 1: coordinators[].launches[].at\n');
});

test('usage rejects unknown flags, missing files and repeated switches', () => {
  const help = run(['--help']);
  assert.match(help, /--input FILE.*--json/);
  assert.match(help, /axstack-launch-routing\/1/);
  assert.match(help, /read\.cut.*shell command/i);
  assert.match(help, /30 minutes/);
  assert.match(help, /prints no input values/i);
  for (const args of [[], ['--input'], [marker], ['--json', '--json']]) {
    assert.match(run(args, 1), /usage/i);
  }
});
