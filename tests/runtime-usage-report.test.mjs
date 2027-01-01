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
