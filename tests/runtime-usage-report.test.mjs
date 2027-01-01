import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fixture, now, iso } from './usage-fixture.mjs';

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
  assert.equal(f.collect().rows[0].reason, 'not-measured');
  const result = report(f);
  assert.equal(result.hosts[0].confirmed, 1);
  assert.equal(result.tokens, null);
  assert.equal(result.threads[0].tokens, null);
  assert.equal(result.ranking, 'incomplete');
  assert.match(result.text, /not measured/i);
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
  const stale = snapshot([claude], { exportedAt: iso(-16), host: 'beta' });
  const result = replay(t, [snapshot(pair), stale], 2, ['--expected-host', 'gamma']);
  assert.equal(result.tokens, 78);
  assert.equal(result.ranking, 'incomplete');
  for (const [host, reason] of [['beta', 'stale'], ['gamma', 'missing']]) {
    const entry = result.hosts.find(r => r.host === host);
    assert.equal(entry.tokens, null);
    assert.equal(entry.confirmed, null);
    assert.deepEqual(entry.missing, [reason]);
    assert.match(result.text, new RegExp(host + '.*' + reason));
  }
});
