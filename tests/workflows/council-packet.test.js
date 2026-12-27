import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { checkEvidence, seatRules } from '../../skills/axstack/scripts/council-evidence.js';

const script = new URL('../../skills/axstack/scripts/council-evidence.js', import.meta.url).pathname;
const scratch = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/axstack-council-packet-`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const digest = packet => new Bun.CryptoHasher('sha256').update(packet).digest('hex');
const proposals = ['a', 'b', 'c'].map(label => ({ run: `run:thread:proposal-${label}:ordinal:1` }));
function input(line = 'Compare Gemini and Claude before choosing a seat.') {
  const packet = `${seatRules}\n## Proposal A\n${line}\n## Proposal B\nKeep the current policy.\n## Proposal C\nMeasure the policy first.\n`;
  return { packet, packetDigest: digest(packet), proposals };
}

const run = (...args) => Bun.spawnSync([process.execPath, script, ...args]);
function preflight(value) {
  const path = `${scratch}/packet.json`;
  writeFileSync(path, value);
  return run('preflight', path);
}

test.each(['As Google, I suggest measuring it.', '**Author:** Claude', `See ${proposals[1].run}`])(
  'packet preflight blocks the same leak as final evidence for %j', line => {
    const frozen = input(line);
    expect(checkEvidence(frozen).errors).toContain('attribution leak in the anonymous packet');
    const result = preflight(JSON.stringify(frozen));
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain('attribution leak in the anonymous packet');
    expect(result.stdout.toString()).toBe('');
    expect(result.stderr.toString()).not.toContain(line);
  },
);

test('preflight accepts neutral model comparisons and returns the exact packet digest', () => {
  const frozen = input();
  const result = preflight(JSON.stringify(frozen));
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString().trim()).toBe(frozen.packetDigest);
});

test('preflight holds changed bytes, missing or repeated runs and invalid input', () => {
  const frozen = input();
  for (const bad of [
    { ...frozen, packet: frozen.packet.trimEnd() },
    { ...frozen, packetDigest: 'a'.repeat(64) },
    { ...frozen, packet: '', packetDigest: digest('') },
    { ...frozen, packet: `${frozen.packet}\ud800`, packetDigest: digest(`${frozen.packet}\ufffd`) },
    { ...frozen, proposals: undefined },
    { ...frozen, proposals: proposals.slice(1) },
    { ...frozen, proposals: [proposals[0], ...proposals.slice(0, 2)] },
    { ...frozen, proposals: [...proposals.slice(0, 2), { run: `${proposals[2].run}\n` }] },
    { ...frozen, proposals: [...proposals.slice(0, 2), { run: 'placeholder' }] },
    null,
  ]) {
    const result = preflight(JSON.stringify(bad));
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe('');
  }
  for (const bad of ['{', new Uint8Array([0x22, 0xff, 0x22])]) {
    expect(preflight(bad).exitCode).toBe(1);
  }
});

test('CLI provides help and rejects missing files, extra arguments and unknown commands', () => {
  const help = run('--help');
  expect(help.exitCode).toBe(0);
  expect(help.stdout.toString()).toContain('packetDigest');
  for (const args of [[], ['preflight'], ['preflight', '/no-such-packet.json'], ['preflight', 'one', 'two'], ['other']]) {
    expect(run(...args).exitCode).toBe(1);
  }
});

test('Arena can deliver the frozen brief before proposals and holds incomplete later phases', () => {
  const brief = seatRules + '\nWhich store owns retries?';
  const e = { arena: true, phase: 'spec', stage: 'proposal', brief, briefDigest: digest(brief) };
  expect(preflight(JSON.stringify(e)).stdout.toString().trim()).toBe(e.briefDigest);
  for (const stage of ['challenge', 'judge', 'other']) {
    expect(preflight(JSON.stringify({ ...input(), ...e, stage })).exitCode).toBe(1);
  }
});
