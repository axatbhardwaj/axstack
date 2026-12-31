import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
const noRun = 'complete record, no dispatcher run found';

function run(args, status = 0, flags = []) {
  const result = spawnSync(process.execPath, [...flags, script, ...args], { encoding: 'utf8' });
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
    'Complete record, no dispatcher run found': reasons[noRun],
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
  assert.equal(data.reasons[noRun], 1);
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
  assert.equal(data.reasons['pick too old'], 1);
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

test('unconfirmed launches, missing settings and unclear roles cannot match', (t) => {
  const { report } = fixture(t);
  const data = report(source([dispatch(1)], [
    launch(2, { outcome: 'unclear' }), launch(3, { child: null }), launch(4, { child: null }),
    launch(5, { requested: { ...target, provider: null } }), launch(6, { role: null }), launch(7),
  ]));
  assert.equal(data.reasons['launch not confirmed'], 3);
  assert.equal(data.reasons['settings missing'], 1);
  assert.equal(data.reasons['role unclear'], 1);
  assert.equal(data.followed, 1);
});

test('a cut before the launch hides a possible run, a later cut does not', (t) => {
  const { report } = fixture(t);
  for (const cut of [[], [1], [3]]) {
    const data = report(source([], [launch(2)], { read: { ...read, cut } }));
    assert.equal(data.reasons['record incomplete'], Number(cut[0] === 1));
    assert.equal(data.reasons[noRun], Number(cut[0] !== 1));
  }
});

test('a newer pick or hold supersedes a failed dispatcher run', (t) => {
  const { report } = fixture(t);
  const data = report(source([
    dispatch(1, { result: 'error', picks: [] }), dispatch(2), dispatch(4, { result: 'held', picks: [] }),
  ], [launch(3, { requested: { ...target, model: 'different' } }), launch(5)]));
  assert.equal(data.differences.model, 1);
  assert.equal(data.differences['launched despite a hold'], 1);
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
  assert.equal(data.reasons['pick too old'], 1);
});

test('text and JSON report the same totals under read-only permissions', (t) => {
  const { write } = fixture(t);
  const file = write(sample(source([dispatch(1)], [
    launch(2, { requested: { ...target, model: 'different' } }), launch(3), launch(4, { stated: 'brief' }),
  ])));
  const flags = ['--permission', '--allow-fs-read=' + runtime, '--allow-fs-read=' + file];
  const data = check(run(['--input', file, '--json'], 0, flags));
  assert.equal(data.differences.model, 1);
  const text = run(['--input', file], 0, flags);
  assert.ok(text.includes(data.note));
  assert.match(text, /Departures with no stated purpose.*Complete record, no dispatcher run found.*Record incomplete/);
  const numbers = (s) => s.match(/\d+/g).sort();
  assert.deepEqual(numbers(text), numbers(JSON.stringify(data)));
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
