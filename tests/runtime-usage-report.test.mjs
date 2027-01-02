import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { append, codex as request, context, fixture, now, iso, record, rollout } from './usage-fixture.mjs';

const cli = ['runtime/allocation/quota.mjs', 'spend', 'report'];
const tid = 'hidden-id-thread';
function run(home, args, status, preload = '', flags = []) {
  const script = 'Date.now = () => ' + now + ';\n' + preload;
  const result = spawnSync(process.execPath, [...flags, '--import=data:text/javascript,' + encodeURIComponent(script), ...args],
    { encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH }, timeout: 10000 });
  assert.doesNotMatch(result.stdout + result.stderr, /hidden-id|private-marker|fixture-title-marker/);
  assert.equal(result.status, status, result.error?.message ?? result.stderr + result.stdout);
  return result;
}
const write = (f, name, doc) => {
  const file = join(f.home, name);
  fs.writeFileSync(file, JSON.stringify(doc));
  return file;
};
function report(f, files = [f.out], status = 0, args = [], preload, flags) {
  const cmd = [...cli, ...files.flatMap((file) => ['--input', file]), ...args];
  const text = run(f.home, cmd, status, preload, flags);
  const json = run(f.home, [...cmd, '--json'], status, preload, flags);
  if (status === 1) {
    assert.equal(text.stderr, json.stderr);
    return text.stderr;
  }
  const out = JSON.parse(json.stdout);
  assert.equal(out.exitCode, status);
  assert.match(text.stdout, new RegExp('exit ' + status));
  assert.equal(out.grantsAuthority, false);
  return { ...out, text: text.stdout };
}

test('fresh Claude activity survives an unmeasured running turn', t => {
  const f = fixture(t);
  f.turn({ id: 'hidden-id-turn', thread: tid, provider: 'claudeAgent', start: -5, end: null, steps: [-1] });
  assert.equal(f.collect().rows[0].reason, 'until-ended');
  const result = report(f);
  assert.equal(result.hosts[0].confirmed, 1);
  assert.equal(result.tokens, null);
  assert.equal(result.threads[0].tokens, null);
  assert.equal(result.ranking, 'incomplete');
  assert.match(result.text, /unknown until the turn ends/i);
});

const snapshot = (rows, extra = {}) => ({ format: 'axstack-spend-export/2', host: 'alpha',
  exportedAt: iso(), hours: 3, migration: 28, issues: {}, rows, ...extra });
const prices = (inp, outp) => ({ inp, outp, cached: 0, created: 0 });
function ended(id, inp, outp = 4, extra = {}) {
  return { tid: tid + id, turnId: 'hidden-id-turn-' + id, runId: 'hidden-id-run-' + id,
    model: 'claude-test', effort: 'high', tier: 'default', startedAt: iso(-30), completedAt: iso(-10),
    lastActivityAt: null, active: false, state: 'incomplete', reason: 'requests-unknown',
    usage: prices(inp, outp), requests: null, ...extra };
}
function live(id, sign, extra = {}) {
  return ended(id, 0, 0, { startedAt: iso(-240), completedAt: null, usage: null, state: 'unknown',
    active: sign !== null && sign >= -15, lastActivityAt: iso(sign), reason: 'not-measured', ...extra });
}
const claude = ended(1, 50);
const codex = ended(2, 20, 4, { model: 'gpt-test' });
const measured = ended(3, 60, 12, { model: 'gpt-test', requests: 3, state: 'final', reason: null });
const google = { model: 'gemini-test', state: 'pending', reason: 'until-ended' };
const pair = [claude, codex];
const millisecond = 1 / 60000;

function replay(t, docs, status = 0, args = [], preload) {
  const f = fixture(t);
  const files = docs.map((doc, i) => write(f, 'input-' + i, doc));
  return report(f, files, status, args, preload);
}

const examples = [
  ['known totals without request detail', pair, 78, 0, 0, 0, result => {
    assert.equal(result.ranking, 'complete');
    assert.deepEqual(result.threads.map(r => [r.tokens, r.requests, r.averageInput]), [[54, null, null], [24, null, null]]);
    assert.match(result.text, /request count unknown/i);
    assert.doesNotMatch(result.text, /incomplete coverage/i);
  }],
  ['Codex starts another turn', [...pair, live(4, -1, { tid: codex.tid, model: codex.model })], 78, 1, 0, 1, result => {
    const thread = result.threads[1];
    assert.deepEqual([thread.tokens, thread.measurement, thread.active], [24, 'partial', true]);
    assert.deepEqual([result.measurement, result.hosts[0].measurement], ['partial', 'partial']);
    assert.match(result.text, /Active threads\n.*row 2.*24.*partial/i);
  }],
  ['silent Google step', [live(1, -16, google)], null, 0, 1, 1, result => {
    assert.match(result.text, /activity unknown.*11:44/i);
    assert.match(result.text, /0 to 1/);
    assert.equal(result.threads[0].lastActivityAt, iso(-16));
  }],
  ['sign at the window boundary', [live(1, -180), live(2, -180 - millisecond)], null, 0, 1, 1, result => {
    assert.equal(result.threads.length, 1);
    assert.equal(result.oldRows, 1);
    assert.match(result.text, /1 old/i);
  }],
  ['old work alone', [live(1, -181)], 0, 0, 0, 0, result => {
    assert.equal(result.ranking, 'complete');
    assert.equal(result.threads.length, 0);
    assert.equal(result.oldRows, 1);
  }],
  ['no sign', [live(1, null)], null, 0, 1, 1, result => {
    assert.equal(result.threads[0].lastActivityAt, null);
    assert.match(result.text, /activity unknown.*time unknown/i);
  }],
  ['one confirmed row wins', [live(1, -18), live(2, -5, { tid: claude.tid })], null, 1, 0, 2],
  ['restart between turns', [ended(1, 30), live(2, null, {
    tid: claude.tid, runId: claude.runId, turnId: null, startedAt: null,
  })], 34, 0, 1, 1, result => {
    assert.equal(result.threads.length, 1);
    assert.equal(result.threads[0].runs, 1);
    assert.equal(result.hosts[0].runs, 1);
  }],
  ['three actual requests', [measured], 72, 0, 0, 0, result => {
    assert.equal(result.hosts[0].averageInput, 20);
    assert.equal(result.threads[0].averageInput, 20);
  }],
  ['only one average is known', [measured, claude], 126, 0, 0, 0, result => {
    assert.equal(result.threads[0].averageInput, 20);
    assert.equal(result.hosts[0].averageInput, null);
    assert.equal(result.ranking, 'complete');
  }],
  ['unreadable sign', [live(1, -1, { lastActivityAt: 'private-marker-time' })], null, 0, 1, 1, result => {
    assert.equal(result.threads[0].lastActivityAt, null);
  }],
  ['known use while waiting', [claude, live(2, -16, { tid: claude.tid })], 54, 0, 1, 1, result => {
    assert.equal(result.threads[0].tokens, 54);
    assert.equal(result.threads[0].lastActivityAt, iso(-16));
    assert.match(result.text, /more threads may be working/i);
  }],
  ['live sum grows', [live(1, -1, { usage: prices(30, 2), requests: 2, state: 'live', reason: 'in-progress' })],
    32, 1, 0, 1, result => {
      for (const r of [result, result.hosts[0], result.threads[0]]) assert.match(r.measurement, /partial.*growing/);
    }],
  ['replacement at completion', [live(1, -12, { usage: prices(9, 1), requests: 1, state: 'live', reason: 'in-progress' }),
    claude], 54, 0, 0, 0],
];
for (const [name, rows, tokens, confirmed, unknown, affected, check] of examples) test(name, t => {
  const result = replay(t, [snapshot(rows)]);
  const host = result.hosts[0];
  assert.deepEqual([result.tokens, host.tokens, host.confirmed, host.unknownActivity], [tokens, tokens, confirmed, unknown]);
  assert.equal(result.threads.filter(r => r.active).length, confirmed);
  assert.equal(result.threads.filter(r => r.activity === 'unknown').length, unknown);
  assert.equal(result.affectedCount, affected);
  assert.equal(result.ranking, affected ? 'incomplete' : 'complete');
  assert.match(result.text, affected ? /Incomplete coverage/ : /Complete coverage/);
  assert.match(result.text, /main agent/i);
  check?.(result);
});

test('same identifier on different hosts and price order opposite token order', t => {
  const alpha = snapshot([ended(1, 30, 2)]);
  const beta = snapshot([ended(1, 5, 15)], { host: 'beta' });
  const result = replay(t, [beta, alpha]);
  for (const list of [result.hosts, result.threads]) {
    assert.deepEqual(list.map(r => [r.host, r.tokens, r.weighted]), [['alpha', 32, 40], ['beta', 20, 80]]);
  }
  assert.deepEqual(result.threads, replay(t, [alpha, beta]).threads);
});

test('stale and absent hosts leave the available amount partial', t => {
  const stale = snapshot([{ ...claude, completedAt: iso(-20) }], { exportedAt: iso(-16), host: 'beta' });
  const result = replay(t, [snapshot(pair), stale], 2, ['--expected-host', 'gamma']);
  assert.equal(result.tokens, 78);
  assert.equal(result.ranking, 'incomplete');
  for (const [host, reason] of [['beta', 'stale'], ['gamma', 'missing']]) {
    const entry = result.hosts.find(r => r.host === host);
    assert.equal(entry.tokens, null);
    assert.equal(entry.confirmed, null);
    assert.equal(entry.exportedAt, host === 'beta' ? iso(-16) : null);
    assert.deepEqual(entry.missing, [reason]);
    assert.match(result.text, new RegExp(host + '.*' + reason));
  }
});

test('old command replays byte-identical text, JSON, exclusions and errors', (t) => {
  const f = fixture(t);
  const old = write(f, 'old', { format: 'axstack-spend-export/1', host: 'alpha', days: 1, exportedAt: iso(),
    rows: [{ title: 'review fixture-title-marker', tid, model: 'gpt-test', inp: 20, cached: 5, created: 3, outp: 2 },
      { title: 'status', tid: null, model: 'claude-test', inp: 11, cached: 1, created: 0, outp: 0 }] });
  // SHA-256 of stdout, NUL, stderr captured with the original command and the same clock.
  for (const [flags, code, digest] of [
    [[], 0, '1fe4f90996bd82e8ab34d01ce5ac84f608a2437cecfdd2b6bbcad55bf5d29ac2'],
    [['--json'], 0, '87ac00ec9618df05a3f31c3f658462657a63748713dc974250a2577bb459da40'],
    [['--exclude', 'review', '--json'], 0, '82a352c61479f386e31a34a84fa04acf8a839557476d3d43bbbb50e151089c7a'],
    [['--input', join(f.home, 'missing')], 2, '75635b393808595a6e55270b2b53cd341f2e1b13483a2fbd800c204b71c008cc'],
    [['--input', old, '--json'], 2, '3bede02b3a228299737f6ba1624d9c9f716e9eff6fdb7e9f8c71d7c194a0942c'],
    [['--exclude', '['], 1, 'd5206aa8ad33e7ee0ac688b9e132cd578d1e0fed0cc4d604b298540784c0186e'],
  ]) {
    const result = run(f.home, [...cli, '--input', old, ...flags], code);
    assert.equal(createHash('sha256').update(result.stdout + '\0' + result.stderr).digest('hex'), digest);
  }
  f.collect();
  assert.match(report(f, [old, f.out], 1), /mixed/);
  assert.match(report(f, [f.out], 1, ['--exclude', 'fixture-title-marker']), /titles/);
});

test('the three-provider export feeds a restricted report directly', t => {
  const f = fixture(t);
  const closed = (id, provider, start, end, input, thread) => f.turn({ id, provider, start, end, thread,
    total: { usageStatus: 'complete', hasSubagents: false, inputTokens: input,
      outputTokens: 4, cachedInputTokens: 2, cacheCreationTokens: 1 } });
  closed('hidden-id-edge', 'claudeAgent', -180, -70, 99, tid);
  closed('hidden-id-next', 'claudeAgent', -70, -20, 50, tid);
  closed('hidden-id-codex', 'codex', -30, -10, 20, tid + 'x');
  closed('hidden-id-google', 'antigravity', -25, -5, 10, tid + 'g');
  for (const [provider, thread, sign] of [['claudeAgent', tid, -1], ['codex', tid + 'x', -2], ['antigravity', tid + 'g', -16]]) {
    f.turn({ id: 'hidden-id-open-' + provider, provider, thread, start: -20, end: null, steps: [sign] });
  }
  append(rollout(f, 'private-marker-session'), context('hidden-id-codex', -30), request(20, -10, 20, 1),
    context('hidden-id-open-codex', -5), request(30, -2, 10, 2));
  append(rollout(f, 'private-marker-session'), record('a', -2, 1, 'hidden-id-open-codex', 'private-marker-session'));
  assert.equal(f.collect().rows.length, 7);
  const before = fs.readFileSync(f.out);
  const flags = ['--permission', '--allow-fs-read=' + resolve('runtime'), '--allow-fs-read=' + f.out];
  const preload = `import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === 'node:sqlite' || specifier.endsWith('spend-export.mjs')) process.exit(90);
      return next(specifier, context);
    } });
    for (const permission of ['fs.write', 'net', 'child']) if (process.permission.has(permission)) process.exit(91);
    if (process.permission.has('fs.read', ${JSON.stringify(f.path)})) process.exit(92);`;
  const result = report(f, [f.out], 0, [], preload, flags);
  assert.deepEqual(fs.readFileSync(f.out), before);
  assert.equal(result.work, 'unknown');
  assert.match(result.text, /work type unknown/i);
  assert.deepEqual(result.threads.map(r => [r.tokens, r.active]), [[54, true], [38, true], [14, false]]);
  assert.deepEqual([result.tokens, result.hosts[0].confirmed, result.hosts[0].unknownActivity], [106, 2, 1]);
  assert.equal(result.affectedCount, 4);
  assert.equal(result.ranking, 'incomplete');
  assert.equal(result.hosts[0].averageInput, null);
  assert.equal(result.affectedTurns.filter(r => /unknown until the turn ends/.test(r.reason)).length, 2);
  assert.match(result.text, /unknown until the turn ends/i);
  assert.match(result.text, /window boundary/i);
});

for (const model of ['claude-test', 'gpt-test', 'gemini-test']) test(model + ' activity cutoffs', t => {
  const rows = [-15 + millisecond, -15, -15 - millisecond].map((sign, i) => live(i, sign, { model, active: true }));
  rows.push(live(4, -2, { model, active: false }), live(5, 1, { model }), ended(6, 12, 4, { model, active: true, lastActivityAt: iso(-1) }));
  const result = replay(t, [snapshot(rows)]);
  assert.deepEqual(result.hosts[0].running, [{ model, effort: 'high', count: 2 }]);
  assert.equal(result.hosts[0].unknownActivity, 3);
  assert.equal(result.threads.find(r => r.position === 5).lastActivityAt, null);
  const later = replay(t, [snapshot(rows)], 0, [], 'Date.now = () => ' + (now + 1));
  assert.equal(later.hosts[0].confirmed, 1);
});

test('missing settings preserve their known counterpart', t => {
  const rows = [live(1, -2, { effort: null }), live(2, -2, { model: null }), live(3, -2, { model: null, effort: null })];
  const result = replay(t, [snapshot(rows), snapshot([live(4, -1)], { host: 'beta' })]);
  const groups = result.hosts.map(h => h.running.map(r => [r.model, r.effort, r.count].join('/')).sort());
  assert.deepEqual(groups, [['claude-test/unknown/1', 'unknown/high/1', 'unknown/unknown/1'], ['claude-test/high/1']]);
});

test('both forms of unidentified usage stay outside the thread list', t => {
  const omitted = { ...claude };
  delete omitted.tid;
  const result = replay(t, [snapshot([omitted, { ...codex, tid: null }])]);
  assert.equal(result.threads.length, 0);
  assert.deepEqual([result.tokens, result.unidentifiedTokens, result.hosts[0].unidentifiedTokens], [78, 78, 78]);
  assert.match(result.text, /unidentified 78/i);
});

test('run identity and denominators span multiple turns', t => {
  const rows = [measured, { ...measured, turnId: 'other', requests: 2, usage: prices(30, 2) },
    { ...measured, turnId: 'another', runId: 'second', requests: 1, usage: prices(6, 2) }];
  const result = replay(t, [snapshot(rows)]);
  for (const r of [result.hosts[0], result.threads[0]]) {
    assert.deepEqual([r.runs, r.requests, r.averageInput], [2, 6, 16]);
  }
  const mixed = replay(t, [snapshot([...rows, { ...claude, tid: measured.tid }])]);
  for (const r of [mixed.hosts[0], mixed.threads[0]]) {
    assert.deepEqual([r.runs, r.requests, r.averageInput], [3, null, null]);
  }
});

test('each expensive setting stays visible across runs', t => {
  const efforts = ['xhigh', 'extra_high', 'very_high', 'max', 'ultra', 'ultracode', 'ultrathink', 'persistent', 'highest', 'extreme'];
  const tiers = ['priority', 'flex', 'fast', 'scale'];
  const rows = efforts.map((effort, i) => live(i, -1, { tid, effort, tier: tiers[i] ?? 'default' }));
  rows.push(live(20, -1, { tid }), live(21, -1, { tid, tier: null }));
  const result = replay(t, [snapshot(rows)]);
  for (const r of [result.hosts[0], result.threads[0]]) {
    assert.deepEqual(r.flags, [...efforts.map(s => 'effort ' + s), ...tiers.map(s => 'tier ' + s)].sort());
    for (const flag of r.flags) assert.ok(result.text.includes(flag));
  }
});

test('missing data never turns into measured zero', t => {
  const unknown = replay(t, [snapshot([live(1, -3, { tid: null }), live(2, -1)])]);
  assert.equal(unknown.unidentifiedTokens, null);
  assert.equal(unknown.hosts[0].confirmed, 1);
  assert.deepEqual(unknown.hosts[0].range, [1, null]);
  assert.match(unknown.text, /1 confirmed.*upper bound unknown/);
  assert.equal(unknown.weighted, null);
  const known = replay(t, [snapshot([ended(1, 0, 0)])]);
  assert.equal(known.tokens, 0);
  assert.equal(known.ranking, 'complete');
  assert.equal(known.hosts[0].requests, null);
});

test('one broken input leaves other hosts visible', t => {
  const f = fixture(t);
  const good = write(f, 'good', snapshot([claude]));
  const bad = join(f.home, 'private-marker-missing');
  const other = { host: 'beta' };
  const expected = ['--expected-host', 'beta'];
  for (const file of [bad, write(f, 'corrupt', snapshot([{}], other)),
    write(f, 'ahead', snapshot([], { ...other, exportedAt: iso(5 + millisecond) })),
    write(f, 'skew', snapshot([], { ...other, exportedAt: iso(-5 - millisecond) }))]) {
    const result = report(f, [good, file], 2, expected);
    assert.equal(result.tokens, 54);
    assert.equal(result.threads.length, 1);
    assert.equal(result.hosts.find(r => r.host === 'beta').tokens, null);
    assert.equal(result.ranking, 'incomplete');
  }
  assert.equal(report(f, [bad], 2, expected).tokens, null);
  assert.equal(report(f, [good, good], 2).tokens, null);
  assert.match(report(f, [good, write(f, 'other', snapshot([], { ...other, hours: 2 }))], 1), /windows/);
  assert.match(report(f, [good], 1, ['--expected-host', '../private-marker']), /expected-host/);
});

test('all fixed reasons and source counts are recognized', t => {
  const reasons = ['invalid', 'ambiguous', 'unavailable', 'partial', 'subagents', 'unsplit', 'overlap',
    'no-total', 'window-boundary', 'contradictory', 'missing-log', 'broken-log', 'file-limit', 'export-limit'];
  const rows = reasons.map((reason, i) => live(i, -1, { reason }));
  const result = replay(t, [snapshot(rows)], 2);
  assert.equal(result.affectedCount, reasons.length);
  assert.equal(result.affectedTurns.length, reasons.length);
  const children = replay(t, [snapshot([claude], { issues: { subagents: 2 } })]);
  assert.equal(children.ranking, 'incomplete');
  assert.equal(children.affectedCount, 2);
  assert.equal(children.hosts[0].measurement, 'partial');
  assert.match(children.text, /2 .*child/i);
  const limited = replay(t, [snapshot([claude], { issues: { 'file-limit': 1 } })], 2);
  assert.equal(limited.ranking, 'incomplete');
  assert.equal(limited.hosts[0].measurement, 'partial');
  assert.equal(replay(t, [snapshot([claude], { issues: { invalid: 1 } })]).ranking, 'complete');
});

test('times retain nanosecond precision on both sides of the reporting window', t => {
  const stamp = '2026-03-08T12:00:00.000000002Z';
  const at = n => '2026-03-08T09:00:00.00000000' + n + 'Z';
  const rows = [live(1, -180, { lastActivityAt: at(1) }), live(2, -180, { lastActivityAt: at(2) }),
    { ...claude, turnId: 'distinct', tid: 'other', startedAt: at(3), completedAt: '2026-03-08T10:00:00.1Z' }];
  const result = replay(t, [snapshot(rows, { exportedAt: stamp })]);
  assert.equal(result.oldRows, 1);
  assert.equal(result.threads.find(r => !r.tokens).lastActivityAt, at(2));
  assert.equal(result.tokens, 54);
});

test('invalid fields, repeated turns and impossible measurements stay private', t => {
  const corrupt = [
    { ...claude, title: 'private-marker-title' }, { ...claude, state: 'private-marker-state' },
    { ...claude, reason: 'private-marker-reason' }, { ...claude, usage: prices(-1, 5) },
    { ...claude, usage: { ...claude.usage, cached: 51 } }, { ...claude, completedAt: iso(1) },
    { ...claude, startedAt: iso(-200), completedAt: iso(-181) }, { ...measured, completedAt: null },
    { ...live(1, -1), state: 'live', reason: null }, { ...claude, tid: '../private-marker-id' },
    ...['model', 'effort', 'tier'].map(key => ({ ...claude, [key]: 'bad private-marker-setting' })),
  ];
  for (const rows of [[claude, claude], ...corrupt.map(row => [row])]) {
    const result = replay(t, [snapshot(rows)], 2);
    assert.deepEqual(result.hosts[0].missing, ['malformed']);
    assert.equal(result.tokens, null);
  }
  const doc = snapshot([claude], { issues: { 'private-marker-issue': 1 } });
  assert.equal(replay(t, [doc], 2).threads.length, 0);
});

test('request detail survives partial coverage across three providers', t => {
  const rows = [claude, live(10, -1, { tid: claude.tid }), measured,
    live(11, -1, { tid: measured.tid, model: measured.model, usage: prices(40, 2),
      requests: 2, state: 'live', reason: 'in-progress' }),
    ended(5, 10, 4, { model: google.model }), live(12, -16, { ...google, tid: tid + 5 })];
  const result = replay(t, [snapshot(rows)]);
  assert.deepEqual(result.activeThreads.map(r => [r.tokens, r.averageInput]), [[114, 20], [54, null]]);
  assert.equal(result.hosts[0].averageInput, null);
  assert.equal(result.tokens, 182);
  assert.equal(result.affectedCount, 3);
  assert.equal(result.ranking, 'incomplete');
});

test('empty peers cannot turn an unknown total into zero', t => {
  const result = replay(t, [snapshot([]), snapshot([live(1, -2)], { host: 'beta' })]);
  assert.equal(result.tokens, null);
  assert.equal(result.weighted, null);
  assert.equal(result.hosts[0].share, null);
  const children = replay(t, [snapshot([], { issues: { subagents: 1 } })]);
  assert.equal(children.tokens, null);
  assert.equal(children.hosts[0].runs, null);
});

test('partial unidentified measurements stay labelled and never enter a ranking', t => {
  const rows = [{ ...claude, tid: null, reason: 'partial' }, live(2, -2, { tid: null })];
  const result = replay(t, [snapshot(rows)]);
  for (const r of [result, result.hosts[0]]) {
    assert.equal(r.unidentifiedTokens, 54);
    assert.equal(r.unidentifiedMeasurement, 'partial');
  }
  assert.match(result.text, /unidentified 54 tokens \(partial\)/);
  assert.deepEqual(result.activeThreads, []);
  assert.equal(result.affectedCount, 2);
});

test('unknown header fields and reason combinations cannot imply coverage', t => {
  for (const doc of [snapshot([], { issues: { partial: 1 } }), snapshot([live(1, -1, { reason: 'requests-unknown' })]),
    snapshot([claude], { title: 'private-marker-title' })]) {
    const result = replay(t, [doc], 2);
    assert.equal(result.tokens, null);
    assert.equal(result.ranking, 'incomplete');
  }
});

test('the first included row labels a thread and large counters remain exact', t => {
  const max = Number.MAX_SAFE_INTEGER;
  const rows = [live(1, -190), ended(2, max, max, { tid: claude.tid }), ended(3, 1, 0, { tid: claude.tid })];
  const result = replay(t, [snapshot(rows)]);
  assert.equal(result.threads[0].position, 2);
  for (const r of [result, result.hosts[0], result.threads[0]]) {
    assert.equal(r.tokens, '18014398509481983');
    assert.equal(r.weighted, '54043195528445947');
  }
});

for (const [ahead, offset, expected] of [
  [2000, -10, 'active'], [60000, -10, 'active'], [240000, -10, 'active'], [300000, -10, 'active'],
  [300001, -10, 'stale'], [2000, 1, 'unknown'], [-600000, -360000, 'unknown'],
]) test(`snapshot clock ${ahead} ms, sign offset ${offset} ms`, t => {
  const exportedAt = new Date(now + ahead).toISOString();
  const lastActivityAt = new Date(now + ahead + offset).toISOString();
  const doc = snapshot([live(1, -1, { lastActivityAt })], { exportedAt });
  const result = replay(t, [doc], expected === 'stale' ? 2 : 0);
  const host = result.hosts[0];
  if (expected === 'stale') {
    assert.ok(result.text.includes('snapshot ' + exportedAt));
    return assert.deepEqual([host.missing, host.exportedAt], [['stale'], exportedAt]);
  }
  assert.equal(result.threads[0].activity, expected);
  assert.equal(result.threads[0].lastActivityAt, offset > 0 ? null : lastActivityAt);
  assert.equal(host.confirmed, Number(expected === 'active'));
  assert.equal(result.activeThreads.length, host.confirmed);
});

test('one partial total with nested work proves only one affected turn', t => {
  const f = fixture(t);
  f.turn({ id: 'hidden-id-nested', provider: 'claudeAgent', start: -30, end: -10,
    total: { usageStatus: 'partial', hasSubagents: true, inputTokens: 50, outputTokens: 4,
      cachedInputTokens: 0, cacheCreationTokens: 0 } });
  assert.equal(f.collect().issues.subagents, 1);
  const result = report(f);
  assert.equal(result.affectedCount, 1);
  assert.equal(result.affectedTurns.length, 1);
  assert.equal(result.excludedChildren, 0);
  assert.equal(result.affectedCountIsMinimum, true);
  assert.equal(result.ranking, 'incomplete');
  assert.match(result.text, /at least 1 turn/i);
  assert.match(result.text, /overlap/i);
  assert.doesNotMatch(result.text, /excluded child turn/i);
});

test('only partial rows on the same host can overlap a nested work count', t => {
  const partial = { ...claude, reason: 'partial' };
  const alpha = snapshot([partial, live(2, -1)], { issues: { subagents: 3 } });
  const beta = snapshot([partial], { host: 'beta' });
  const result = replay(t, [alpha, beta]);
  assert.equal(result.affectedCount, 5);
  assert.equal(result.excludedChildren, 2);
  assert.equal(result.hosts[0].possibleOverlap, 1);
  assert.match(result.text, /alpha.*overlap/i);
});

test('both formats accept fifteen minutes and recent ties use host then file order', t => {
  const f = fixture(t), exportedAt = iso(-15);
  const old = write(f, 'old', { format: 'axstack-spend-export/1', host: 'alpha', days: 1, exportedAt,
    rows: [{ title: 'replace!', tid, model: 'gpt-test', ...prices(1, 0) }] });
  const bytes = fs.readFileSync(old);
  bytes[bytes.indexOf('!')] = 255;
  fs.writeFileSync(old, bytes);
  run(f.home, [...cli, '--input', old], 0);
  const rows = [ended(2, 1, 0, { completedAt: iso(-20) }), ended(1, 1, 0, { completedAt: iso(-20) })];
  const result = replay(t, ['beta', 'alpha'].map(host => snapshot(rows, { host, exportedAt })));
  assert.deepEqual(result.threads.map(r => r.host + r.position), ['alpha1', 'alpha2', 'beta1', 'beta2']);
});

const turn = (id, end = null, input = 30, n = 3) => ({ id, provider: 'codex', session: 's',
  thread: tid, start: -30, end, total: end === null ? undefined : { usageStatus: 'complete',
    hasSubagents: false, inputTokens: input, outputTokens: n * 4, cachedInputTokens: n * 2, cacheCreationTokens: n } });

test('Codex replaces repeated live usage with the final count or a different total', t => {
  const f = fixture(t), file = rollout(f);
  f.turn(turn('one'));
  append(file, context('one', -30), request(10, -20), request(20, -15), request(30, -1), request(30, -1));
  append(file, record('a', -20), record('b', -15, 2), record('c', -1, 3), record('c', -1, 3));
  const live = f.collect();
  assert.deepEqual(f.collect(), live);
  for (const [end, input, state, count] of [[null, 30, 'live', 3], [-1, 30, 'final', 3], [-1, 31, 'incomplete', null], [-1, 21, 'incomplete', null]]) {
    f.turn(turn('one', end, input));
    const [row] = f.collect().rows;
    assert.deepEqual([row.state, row.requests, row.usage?.inp, row.usage?.outp], [state, count, input, 12]);
    const result = report(f);
    assert.equal(result.ranking, end ? 'complete' : 'incomplete');
    assert.equal(result.hosts[0].confirmed, end ? 0 : 1);
    for (const r of [result, result.hosts[0], result.threads[0]]) assert.equal(/at least/.test(r.measurement), !end);
  }
});

test('a session resumed in two runs retains only its own new requests', t => {
  const f = fixture(t);
  f.turn(turn('one', -10, 20, 2));
  f.turn({ ...turn('two', -1, 10, 1), start: -10 });
  const lines = [context('one', -30), request(10, -25), request(20, -10),
    context('two', -10), request(20, -10), request(30, -2)];
  for (const root of [undefined, join(f.home, '.codex/archived_sessions')]) append(rollout(f, 's', root), ...lines);
  for (const mixed of [false, true]) {
    if (mixed) f.turn({ ...turn('three', -5), provider: 'claudeAgent', thread: 'another' });
    f.collect();
    const result = report(f), thread = result.threads.find(r => r.model === 'codex-sample');
    assert.deepEqual([thread.tokens, thread.runs, thread.requests, thread.averageInput], [42, 2, 3, 10]);
    assert.equal(result.hosts[0].averageInput, mixed ? null : 10);
    assert.equal(result.ranking, 'complete');
  }
});

for (const damage of ['absent', 'damaged', 'limit']) test('finished Codex usage survives a log that is ' + damage, t => {
  const f = fixture(t);
  f.turn(turn('one', -5));
  f.turn({ ...turn('two', -2, 10, 1), session: 'other' });
  append(rollout(f, 'other'), context('two', -30), request(10, -2));
  if (damage !== 'absent') fs.writeFileSync(rollout(f), 'x'.repeat(damage === 'limit' ? 8388609 : 1) + '\n');
  const doc = f.collect();
  assert.deepEqual(doc.issues, {});
  const row = doc.rows.find(r => r.turnId === 'one');
  assert.deepEqual([row.usage.inp, row.usage.outp, row.requests], [30, 12, null]);
  assert.equal(report(f).ranking, 'complete');
});

for (const end of [null, -5]) test('oversized Codex line with valid requests, end=' + end, t => {
  const f = fixture(t);
  f.turn({ ...turn('one', end, 20, 2), reading: { updatedAt: iso(-7), inputTokens: 10 } });
  f.turn({ ...turn('other', -3, 10, 1), provider: 'claudeAgent', thread: 'second' });
  append(rollout(f), context('one', -30), request(10, -20),
    { type: 'image', timestamp: iso(-15), payload: 'x'.repeat(9 * 1024 ** 2) }, request(20, -7));
  const doc = f.collect(), row = doc.rows.find(r => r.turnId === 'one');
  assert.deepEqual([row.usage?.inp, row.requests, row.reason], end ? [20, null, 'requests-unknown'] : [undefined, null, 'file-limit']);
  assert.equal(doc.rows.find(r => r.turnId === 'other').usage.inp, 10);
  const result = report(f, [f.out], end ? 0 : 2);
  assert.equal(result.tokens, end ? 42 : 14);
  assert.equal(result.ranking, end ? 'complete' : 'incomplete');
});

for (const reason of ['compressed-log', 'unknown-log-name']) test('Codex report names ' + reason, t => {
  const f = fixture(t), file = rollout(f);
  f.turn({ ...turn('claude', -5, 10, 1), provider: 'claudeAgent', thread: 'second' });
  append(reason === 'compressed-log' ? file + '.zst' : file.replace('rollout-', 'other-'), 42);
  for (const end of [null, -5]) {
    f.turn(turn('one', end));
    const doc = f.collect(), row = doc.rows.find(r => r.turnId === 'one');
    assert.deepEqual(doc.issues, end ? { [reason]: 1, 'all-unread': 1 } : { [reason]: 1 });
    assert.equal(row.reason, end ? 'requests-unknown' : reason);
    const result = report(f, [f.out], end ? 0 : 2);
    assert.equal(result.ranking, end ? 'complete' : 'incomplete');
    assert.match(result.text, new RegExp(reason));
  }
});

test('Codex missing readings stay visible through completion and late delivery', t => {
  const f = fixture(t), file = rollout(f);
  f.turn({ ...turn('claude', -4), provider: 'claudeAgent', thread: 'second' });
  append(file, context('before', -240), request(10, -230), context('one', -200));
  for (const [start, end] of [[-30, -5], [-30, null], [-200, -5]]) {
    f.turn({ ...turn('one', end), start, reading: { updatedAt: iso(-5), inputTokens: 10 } });
    const doc = f.collect(), row = doc.rows.find(r => r.turnId === 'one'), known = end && start === -30;
    assert.equal(doc.issues['no-reading'], 1);
    assert.deepEqual([row.reason, row.usage?.inp], known ? ['requests-unknown', 30] : ['no-reading', undefined]);
    assert.match(report(f, [f.out], known ? 0 : 2).text, /Codex may have changed.*0\.153\.0/);
  }
  f.turn(turn('one', -5));
  f.turn(turn('latest', -0.5));
  append(file, request(20, -3), context('latest', -2));
  assert.deepEqual(f.collect().issues, { 'no-reading': 1 });
  assert.doesNotMatch(report(f).text, /Codex may have changed/);
});

for (const damage of ['before', 'after', 'none']) for (const end of [null, -1]) {
  test(`Codex counter drop with damage ${damage}, end=${end}`, t => {
    const f = fixture(t), file = rollout(f);
    f.turn({ ...turn('one', end, 120, 2), start: -200 });
    append(file, context('one', -200), request(100, -190, 100, 1));
    if (damage === 'before') fs.appendFileSync(file, '{"type":\n');
    append(file, request(50, -10, 20, 1));
    if (damage === 'after') fs.appendFileSync(file, '{"type":\n');
    const [row] = f.collect().rows;
    assert.deepEqual([row.reason, row.usage, row.requests], [damage === 'none' ? (end ? 'ambiguous' : 'unavailable') : 'broken-log', null, null]);
    assert.equal(report(f, [f.out], damage === 'none' ? 0 : 2).ranking, 'incomplete');
  });
}

test('Codex waits for its first answer without a source failure', t => {
  const f = fixture(t);
  f.turn(turn('one'));
  append(rollout(f), context('one', -30));
  const doc = f.collect();
  assert.deepEqual([doc.rows[0].reason, doc.issues], ['unavailable', {}]);
  assert.equal(report(f).tokens, null);
});

for (const size of [9, 257]) for (const start of [-181, -180, -10, null]) {
  test(`Codex hidden original at file limit, start=${start}, MiB=${size}`, t => {
    const f = fixture(t), file = rollout(f), known = start !== null && start >= -180;
    f.turn({ ...turn('one'), start, requested: -10, ...start === null ? { status: 'pending', runStatus: 'starting' } : {} });
    append(file, record('a', -300));
    fs.truncateSync(file, size * 1024 ** 2);
    fs.appendFileSync(file, '\n');
    append(file, record('a', -1));
    const [row] = f.collect().rows;
    assert.deepEqual([row.reason, row.state, row.usage?.inp], ['file-limit', known ? 'live' : 'unknown', known ? 10 : undefined]);
    const result = report(f, [f.out], 2);
    assert.match(result.text, /file-limit/);
    assert.equal(/at least/.test(result.text), known);
  });
}

const causes = {
  'broken-log': ['file', 'folder', 'link', 'damage', 'cut tail'],
  'compressed-log': ['packed'],
  'unknown-log-name': ['renamed'],
  'file-limit': ['line', 'file size'],
  'export-limit': ['total size'],
};
test('Codex unread causes cover every source reason', () => {
  const reader = fs.readFileSync('runtime/usage/codex.mjs', 'utf8');
  const reasons = [...reader.matchAll(/(?:group\.problem [^;]+|warnings\.add\([^)]+\))/g)]
    .flatMap(([s]) => [...s.matchAll(/'([a-z-]+)'/g)].map(m => m[1])).filter(r => r !== 'missing-log');
  assert.deepEqual(new Set(reasons), new Set(Object.keys(causes)));
});
for (const [reason, kinds] of Object.entries(causes)) for (const kind of kinds) {
  if (kind === 'total size') continue; // Covered at the exact byte boundary in the export suite.
  test('Codex unread portion ' + kind, t => {
    const f = fixture(t), file = rollout(f), other = rollout(f, 's_copy');
    append(file, record('a', -2, 1, 'cross'), record('b', -1));
    if (kind === 'damage') fs.appendFileSync(file, 'torn\n');
    if (kind === 'cut tail') fs.writeFileSync(other, JSON.stringify(record('a', -190, 1, 'cross')).slice(0, -1));
    if (kind === 'link') fs.symlinkSync(file, other);
    if (kind === 'packed') append(other + '.zst');
    if (kind === 'renamed') append(other.replace('rollout-', 'other-'));
    if (kind === 'file') append(other);
    if (kind === 'folder') fs.writeFileSync(join(f.home, '.codex/archived_sessions'), '');
    if (kind === 'line' || kind === 'file size') { append(other); fs.truncateSync(other, (kind === 'line' ? 9 : 257) * 1024 ** 2); }
    const preload = kind === 'file' ? `import fs from 'node:fs'; const open = fs.openSync;
      fs.openSync = (p, ...args) => { if (p === ${JSON.stringify(other)}) throw Error(); return open(p, ...args); };
      (await import('node:module')).syncBuiltinESMExports();` : '';
    f.turn(turn('one'));
    const warning = ['packed', 'renamed'].includes(kind), failed = !warning && !['damage', 'cut tail'].includes(kind);
    const doc = f.collect({ preload }), [row] = doc.rows;
    assert.deepEqual([row.usage?.inp, row.reason], [10, failed ? reason : 'in-progress']);
    if (warning) assert.equal(doc.issues[reason], 1);
    assert.match(report(f, [f.out], failed ? 2 : 0).text, /at least/);
    f.turn({ ...turn('cross'), start: -200 });
    const cross = f.collect({ preload }).rows.find(r => r.turnId === 'cross');
    assert.deepEqual([cross.usage, cross.reason], [null, reason]);
    report(f, [f.out], 2);
  });
}

for (const size of [5, 9 * 1024 ** 2]) test('Codex quiet turn after old damage of size ' + size, t => {
  const f = fixture(t), file = rollout(f);
  f.turn(turn('one'));
  append(file, context('old', -2100));
  fs.appendFileSync(file, 'x'.repeat(size) + '\n');
  append(file, context('old', -2000), request(10, -1990), context('one', -30));
  assert.equal(f.collect().rows[0].reason, 'unavailable');
  report(f);
  fs.symlinkSync(file, rollout(f, 's_copy'));
  assert.equal(f.collect().rows[0].reason, 'broken-log');
});

const damageLines = {
  old: context('old', -2100), x: context('x', -5), listed: context('listed', -20),
  y: { type: 'event_msg', timestamp: iso(-10), payload: { type: 'turn_started', turn_id: 'y' } },
  task: { type: 'event_msg', timestamp: iso(-2), payload: { type: 'task_started', turn_id: 'old' } },
  header: { type: 'session_meta', timestamp: iso(-2100), payload: {} },
  before: request(10, -5 - 5 / 60),
  earlier: request(10, -2090), later: request(20, -2), malformed: context(7, -1),
};
for (const [log, expected, used] of [
  ['old torn x', 'unavailable'],
  ['old earlier torn torn x', 'unavailable'],
  ['x torn earlier', 'broken-log'],
  ['x torn later', 'broken-log'],
  ['x torn task', 'broken-log'],
  ['x task torn', 'unavailable'],
  ['torn old x', 'unavailable'],
  ['torn old earlier x', 'unavailable'],
  ['header torn listed x', 'broken-log'],
  ['header torn x', 'broken-log'],
  ['x / torn', 'broken-log'],
  ['old torn later', 'unavailable'],
  ['old later torn x', 'unavailable'],
  ['x / old torn', 'unavailable'],
  ['y torn x', 'unavailable'],
  ['old torn x', 'no-reading', true],
  ['x malformed torn', 'broken-log'],
  ['x limit before', 'file-limit'],
  ['x limit earlier', 'file-limit'],
  ['x limit later', 'file-limit'],
  ['old limit x', 'file-limit'],
  ['limit old x', 'unavailable'],
  ['limit old earlier x', 'unavailable'],
  ['limit listed x', 'file-limit'],
  ['x limit task earlier', 'unavailable'],
  ['x task limit', 'file-limit'],
  ['x / old limit', 'file-limit'],
  ['x / limit', 'file-limit'],
  ['x / limit old', 'unavailable'],
]) test('Codex damage ownership ' + log + ' gives ' + expected, t => {
  const f = fixture(t);
  f.turn({ ...turn('x'), start: -5, reading: used ? { updatedAt: iso(-1), inputTokens: 10 } : undefined });
  if (log.includes('listed')) f.turn(turn('listed', -10));
  if (log.startsWith('y ')) f.turn({ ...turn('y'), start: -10 });
  for (const [i, part] of log.split(' / ').entries()) {
    const file = rollout(f, i ? 's_copy' : 's');
    append(file);
    for (const key of part.split(' ')) {
      if (key === 'torn') fs.appendFileSync(file, '{"type":\n');
      else if (key === 'limit') fs.appendFileSync(file, 'x'.repeat(9 * 1024 ** 2) + '\n');
      else append(file, damageLines[key]);
    }
  }
  const { rows } = f.collect();
  const x = rows.find(row => row.turnId === 'x'), y = rows.find(row => row.turnId === 'y');
  assert.deepEqual([x.reason, x.usage, x.requests], [expected, null, null]);
  if (y) assert.equal(y.reason, 'broken-log');
  report(f, [f.out], y || expected !== 'unavailable' ? 2 : 0);
});

test('Claude waits silently with its last T3 time and no amount', t => {
  const f = fixture(t);
  f.turn({ id: 'waiting', provider: 'claudeAgent', start: -40, end: null, runStatus: 'waiting',
    reading: { updatedAt: iso(-16), inputTokens: 200 }, steps: [-20] });
  f.turn({ id: 'old', provider: 'claudeAgent', start: -400, end: null, steps: [-300] });
  assert.equal(f.collect().rows.length, 2);
  const result = report(f);
  assert.equal(result.oldRows, 1);
  assert.equal(result.hosts[0].unknownActivity, 1);
  assert.equal(result.threads[0].lastActivityAt, iso(-16));
  assert.equal(result.tokens, null);
  assert.match(result.text, /activity unknown.*11:44/i);
  assert.match(result.text, /unknown until the turn ends/);
  const help = run(f.home, [...cli, '--help'], 0).stdout;
  for (const text of [help, result.scope, result.text]) {
    assert.match(text, /Claude and Google.*turn ends/);
    assert.match(text, /reads no Claude log/);
  }
});

test('three providers keep their hand totals when Claude finishes', t => {
  const f = fixture(t);
  const pending = 'usage unknown until the turn ends';
  const claudeTurn = (id, start, end, input) => ({
    ...turn(id, end, input, 1), thread: tid + 'c', provider: 'claudeAgent', start,
  });
  f.turn(claudeTurn('edge', -180, -60, 99));
  f.turn(claudeTurn('first', -60, -20, 50));
  f.turn(turn('prior', -10, 20, 1));
  f.turn({ ...turn('one'), start: -10 });
  append(rollout(f), context('prior', -30), request(20, -12, 20, 1),
    context('one', -10), record('a', -2), record('a', -2));
  const googleTurn = { provider: 'antigravity', thread: tid + 'g' };
  f.turn({ ...turn('done', -10, 10, 1), ...googleTurn });
  f.turn({ ...turn('open'), ...googleTurn, start: -10, steps: [-2] });
  // Claude 54, Codex 24 + 14, Google 14. Claude adds 7 + 4 on completion.
  for (const [end, tokens] of [[null, 106], [-1, 117]]) {
    f.turn({ ...claudeTurn('current', -20, end, 7), reading: { updatedAt: iso(-2), inputTokens: 200 } });
    const { rows } = f.collect();
    assert.equal(rows.length, 7);
    assert.equal(rows.reduce((n, r) => n + (r.usage ? r.usage.inp + r.usage.outp : 0), 0), tokens);
    const current = rows.find(row => row.turnId === 'current');
    assert.deepEqual([current.state, current.reason, current.requests, current.usage?.inp],
      end ? ['incomplete', 'requests-unknown', null, 7] : ['pending', 'until-ended', null, undefined]);
    const result = report(f);
    const [host] = result.hosts;
    assert.deepEqual([result.tokens, host.tokens, host.runs, host.averageInput], [tokens, tokens, 7, null]);
    assert.deepEqual(result.threads.map(r => [r.tokens, r.requests, r.averageInput]),
      [[end ? 65 : 54, null, null], [38, 2, 15], [14, null, null]]);
    assert.equal(result.ranking, 'incomplete');
    assert.equal(host.confirmed, end ? 2 : 3);
    if (!end) {
      assert.match(result.text, /thread at row .*claudeAgent-sample.*tokens 54 \(partial\).*usage unknown until the turn ends/);
      assert.match(result.text, /Incomplete coverage · ranking incomplete/);
      assert.match(host.measurement, /partial/);
    }
    const gaps = {
      edge: 'too close to or across the window boundary',
      one: 'still running',
      open: pending,
    };
    if (!end) gaps.current = pending;
    assert.equal(result.affectedCount, Object.keys(gaps).length);
    assert.equal(result.affectedTurns.length, result.affectedCount);
    assert.deepEqual(Object.fromEntries(result.affectedTurns.map(r => [rows[r.position - 1].turnId, r.reason])), gaps);
    for (const r of result.affectedTurns) assert.ok(result.text.includes('row ' + r.position + '  ' + r.measurement + '  ' + r.reason));
  }
});

test('Claude warns once only when all completed totals disappear despite usage', t => {
  const reading = { inputTokens: 7, updatedAt: iso(-5) };
  const unavailable = { usageStatus: 'unavailable', hasSubagents: false };
  for (const [status, sign, total, warn] of [
    ['completed', reading, undefined, true],
    ['completed', reading, unavailable, false],
    ['completed', reading, turn('ok', -1).total, false],
    ['completed', undefined, undefined, false],
    ['completed', { ...reading, inputTokens: 0 }, undefined, false],
    ['cancelled', reading, undefined, false],
    ['interrupted', reading, undefined, false],
    ['failed', reading, undefined, false],
  ]) {
    const f = fixture(t);
    const base = { provider: 'claudeAgent', start: -30, end: -5, status, reading: sign };
    f.turn({ ...base, id: 'one', total: null });
    f.turn({ ...base, id: 'two', total });
    f.turn({ ...base, id: 'outside', start: -210, end: -200, total: unavailable });
    const doc = f.collect();
    assert.deepEqual(doc.issues, warn ? { 'no-claude-totals': 1 } : {});
    const result = report(f);
    assert.equal(result.ranking, 'incomplete');
    assert.equal(result.problems.length, Number(warn));
    assert.equal(result.text.split('T3 may have changed').length, warn ? 2 : 1);
    if (warn) assert.match(result.problems[0], /No completed Claude turn on alpha/);
  }
});
