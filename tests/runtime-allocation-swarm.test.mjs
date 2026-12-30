import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

function runCli(script, args, expectedStatus = 0) {
  const entrypoint = fileURLToPath(new URL(`../runtime/${script}`, import.meta.url));
  const result = spawnSync(process.execPath, [entrypoint, ...args], { encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, expectedStatus, result.stderr || result.stdout);
  return result;
}

function tempDirectory(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'axstack-runtime-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

test('allocation dispatch CLI shows its usage', () => {
  const { stdout } = runCli('allocation/dispatch.mjs', ['--help']);
  assert.match(stdout, /Usage:/);
  assert.match(stdout, /runtime\/allocation\/dispatch\.mjs --classify/);
  assert.match(stdout, /--security/);
});

test('Council evidence preflight accepts a frozen packet and rejects edits', (t) => {
  const input = join(tempDirectory(t), 'evidence.json');
  const seatRules = 'Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.';
  const packet = `${seatRules}\nProposal A checks the source.\nProposal B checks the result.`;
  const packetDigest = sha256(packet);
  const proposals = ['a', 'b', 'c'].map((id) => ({ run: `run:thread:${id}:ordinal:1` }));
  const evidence = { packet, packetDigest, proposals };
  const args = ['preflight', input];

  writeFileSync(input, JSON.stringify(evidence), { mode: 0o600 });
  assert.equal(runCli('allocation/council-evidence.mjs', args).stdout.trim(), packetDigest);

  writeFileSync(input, JSON.stringify({ ...evidence, packet: `${packet}\nAn edit.` }));
  const { stdout, stderr } = runCli('allocation/council-evidence.mjs', args, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /packet.*digest/i);
});

test('swarm board stores a source citation and freezes a verifiable packet', (t) => {
  const dir = tempDirectory(t);
  const roots = join(dir, 'sources');
  mkdirSync(roots);
  const source = join(roots, 'evidence.txt');
  const quote = 'The source records a verified fact.';
  writeFileSync(source, `Heading\n${quote}\n`);
  const board = join(dir, 'board.ndjson');
  const packet = join(dir, 'packet.json');
  const runBoard = (command, args = [], status = 0) => JSON.parse(
    runCli('swarm/board.mjs', [command, board, ...args], status).stdout,
  );
  const finding = {
    from: 's1', kind: 'finding', claim: 'The fact was verified.',
    path: source, startLine: 2, endLine: 2, quote,
  };
  const payload = ['--json', JSON.stringify(finding)];

  assert.deepEqual(runBoard('init', ['--roots', roots, '--question', 'What changed?',
    '--slices', 's1,s2']), { ok: true });
  assert.deepEqual(runBoard('post', payload), { ok: true, seq: 1 });

  const { frozen, messages } = runBoard('read');
  assert.equal(frozen, false);
  assert.equal(messages.length, 1);
  const { ts, seq, type, ...stored } = messages[0];
  assert.ok(Number.isFinite(Date.parse(ts)));
  assert.equal(seq, 1);
  assert.equal(type, 'msg');
  assert.deepEqual(stored, finding);

  const receipt = runBoard('freeze', ['--out', packet]);
  const data = readFileSync(packet);
  const snapshot = JSON.parse(data);
  assert.equal(receipt.sha256, sha256(data));
  assert.equal(receipt.findingCount, 1);
  assert.deepEqual(snapshot.coverage.findingSlices, ['s1']);
  assert.deepEqual(snapshot.coverage.emptySlices, ['s2']);
  assert.deepEqual(snapshot.messages, [{ seq, ts, ...finding }]);
  assert.equal(runBoard('read').frozen, true);
  assert.match(runBoard('post', payload, 2).reason, /board already frozen/);
});

test('swarm planner CLI shows its usage', () => {
  const { stdout } = runCli('swarm/plan.mjs', ['--help']);
  assert.match(stdout, /Usage: node runtime\/swarm\/plan\.mjs/);
  assert.match(stdout, /--slices N --tokens MAX --capabilities FILE/);
});
