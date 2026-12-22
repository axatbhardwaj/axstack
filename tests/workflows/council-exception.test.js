import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import {
  checkEvidence, exceptionText, seatRules, validateDecision,
} from '../../skills/axstack/scripts/council-evidence.js';
import { ticketDigest } from '../../skills/axstack/scripts/scope-audit.js';

const script = new URL('../../skills/axstack/scripts/council-evidence.js', import.meta.url).pathname;
const sha = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const HEAD = 'a'.repeat(40);
const TICKET = 'b'.repeat(64);
const BINDING = { requirement: 'invite-callback', head: HEAD, ticketDigest: TICKET };

const exception = (changes = {}) => ({
  format: 'axstack-proof-exception/1', ...BINDING, covers: ['trigger', 'saved-result'],
  impossible: 'The provider only sends this callback in production.\nIt has no sandbox.',
  couldBreak: 'A changed payload could leave invites pending.',
  weakerProof: 'Replay of a recorded callback, saved by the author: 1 row.',
  followUp: { who: 'Release owner (@maintainer)', how: 'Send one real invite', when: 'Within a day of release' },
  ...changes,
});

function freeze(evidence, packet) {
  evidence.packet = packet;
  evidence.packetDigest = sha(packet);
  for (const judge of evidence.judges) judge.packetDigest = evidence.packetDigest;
  return evidence;
}

function council(value = exception(), decisions = ['grant', 'grant', 'grant']) {
  const brief = `${seatRules}\nCan this proof be excused?`;
  const seats = [['openai', 'gpt-6.3-astra'], ['claude', 'claude-fable-5-2'], ['google', 'gemini-4-neon']];
  const run = (id) => `run:thread:${id}:ordinal:1`;
  return freeze({
    format: 'axstack-council-evidence/1', phase: 'recovery', brief, briefDigest: sha(brief), exception: value,
    proposals: seats.map(([lab, model], i) => ({
      label: 'ABC'[i], lab, model, effort: 'high', run: run(`p${i}`), briefDigest: sha(brief),
    })),
    judges: seats.map(([lab, model], i) => ({
      lab, model, effort: 'high', run: run(`j${i}`), rank: ['A', 'B', 'C'],
      objections: [{ label: 'C', evidence: 'src/invites.js:12 has no replay' }], strongestIdea: 'Replay it',
      decision: decisions[i], decisionReason: 'No sandbox exists',
    })),
  }, `${seatRules}\n## Proposal A\nReplay.\n## Exception\n${exceptionText(value)}\n`);
}

const decide = (evidence, changes = {}) => validateDecision({ evidence, ...BINDING, ...changes });
function refused(evidence, reason, changes) {
  const result = decide(evidence, changes);
  expect(result).toMatchObject({ granted: false, covers: [] });
  expect(result.errors.join('\n')).toMatch(reason);
}

test('three grants excuse exactly the frozen exception', () => {
  const value = exception();
  expect(decide(council(value))).toEqual({
    granted: true, errors: [], covers: ['trigger', 'saved-result'], digest: ticketDigest(value),
  });
  // The judged text and the digest name the same bytes whatever the key order.
  expect(sha(exceptionText(value))).toBe(ticketDigest(value));
  expect(exceptionText(Object.fromEntries(Object.entries(value).reverse()))).toBe(exceptionText(value));
});

test('two grants and one refusal fail', () => {
  for (const i of [0, 1, 2]) {
    const decisions = ['grant', 'grant', 'grant'].with(i, 'refuse');
    const evidence = council(exception(), decisions);
    refused(evidence, /judge \w+ refused/);
    // A refusal is still complete Council evidence.
    expect(checkEvidence(evidence, { phase: 'recovery' }).action).toBe('valid');
  }
});

test('matching rankings without explicit grants fail', () => {
  const evidence = council();
  for (const judge of evidence.judges) delete judge.decision;
  refused(evidence, /decision must be grant or refuse/);
  for (const decision of ['GRANT', true, ['grant'], null]) {
    refused(council(exception(), ['grant', decision, 'grant']), /judge claude decision/);
  }
  const silent = council();
  silent.judges[2].decisionReason = ' ';
  refused(silent, /judge google decision needs a reason/);
});

test('an exception for another commit, requirement or ticket fails', () => {
  refused(council(), /head/, { head: 'c'.repeat(40) });
  refused(council(), /requirement/, { requirement: 'invite-expiry' });
  refused(council(), /ticketDigest/, { ticketDigest: 'c'.repeat(64) });
  refused(council(), /head/, { head: undefined });
});

test('a screenshot can never be excused', () => {
  refused(council(exception({ covers: ['screenshot'] })), /screenshot/);
  refused(council(exception({ covers: ['video', 'screenshot'] })), /screenshot/);
});

test('an exception that differs from the frozen packet fails', () => {
  const evidence = council();
  evidence.exception.covers = ['trigger'];
  refused(evidence, /packet must contain the exact exception/);
  // One set of grants cannot serve two exceptions.
  const two = council();
  freeze(two, two.packet + exceptionText(exception({ requirement: 'other' })));
  refused(two, /packet must contain only one exception/);
  const spaced = council();
  freeze(spaced, spaced.packet + JSON.stringify(exception({ requirement: 'other' }), null, 2));
  refused(spaced, /packet must contain only one exception/);
  // Naming the format in prose is not a second exception.
  const named = council();
  freeze(named, `${named.packet}\nDecide whether to grant the axstack-proof-exception/1 request above.\n`);
  expect(decide(named).granted).toBe(true);
  // A proposal may quote the same exception.
  const quoted = council();
  expect(decide(freeze(quoted, quoted.packet + exceptionText(quoted.exception))).granted).toBe(true);
});

test.each([
  ['unknown key', { note: 'x' }], ['wrong format', { format: 'v0' }], ['blank requirement', { requirement: ' ' }],
  ['short head', { head: 'abc' }], ['uppercase digest', { ticketDigest: 'B'.repeat(64) }],
  ['no covers', { covers: [] }], ['repeated covers', { covers: ['trigger', 'trigger'] }],
  ['malformed role', { covers: ['Screenshot '] }], ['blank reason', { impossible: '' }],
  ['malformed text', { couldBreak: '\ud800' }], ['missing weaker proof', { weakerProof: undefined }],
  ['no follow-up', { followUp: null }], ['no follow-up owner', { followUp: { how: 'x', when: 'y' } }],
  ['unknown follow-up key', { followUp: { who: 'x', how: 'y', when: 'z', why: 'w' } }],
])('%s makes the exception invalid', (_, changes) => {
  const result = decide(council(exception(changes)), changes);
  expect(result).toMatchObject({ granted: false, covers: [], digest: null });
  expect(result.errors.join('\n')).toMatch(/^exception /m);
});

test('invalid Council evidence and bad input fail without throwing', () => {
  const spec = council();
  spec.phase = 'spec';
  refused(spec, /phase/);
  const missing = council();
  missing.judges.pop();
  refused(missing, /3 judgments/);
  for (const evidence of [undefined, null, [], 'x', {}]) expect(decide(evidence).granted).toBe(false);
  expect(validateDecision().granted).toBe(false);
  const plain = council();
  delete plain.exception;
  refused(plain, /exception is missing/);
  // Without an exception, decisions stay unread as before.
  plain.judges[0].decision = 'maybe';
  expect(checkEvidence(plain, { phase: 'recovery' }).action).toBe('valid');
});

test('an exception needs a well-formed packet, because judges cannot be sent any other', () => {
  const evidence = council();
  freeze(evidence, `${evidence.packet}\ud800`);
  refused(evidence, /packet must be well-formed/);
  // Evidence without an exception keeps its earlier result.
  delete evidence.exception;
  expect(checkEvidence(evidence, { phase: 'recovery' }).action).toBe('valid');
});

test('an exception is refused in every phase except recovery', () => {
  const evidence = council();
  evidence.phase = 'spec';
  const { action, errors } = checkEvidence(evidence, { phase: 'spec' });
  expect(action).toBe('held');
  expect(errors.join('\n')).toMatch(/exception needs Council phase recovery/);
  delete evidence.exception;
  expect(checkEvidence(evidence, { phase: 'spec' }).action).toBe('valid');
});

test('preflight checks the exception before judges run and help documents it', () => {
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/council-exception-`);
  try {
    const input = `${dir}/input.json`;
    const preflight = (evidence) => {
      writeFileSync(input, JSON.stringify(evidence));
      return Bun.spawnSync([process.execPath, script, 'preflight', input]);
    };
    const evidence = council();
    expect(preflight(evidence).exitCode).toBe(0);
    const early = preflight({ ...evidence, phase: 'spec' });
    expect(early.exitCode).toBe(1);
    expect(early.stderr.toString()).toMatch(/phase recovery/);
    expect(preflight({ ...evidence, phase: undefined }).exitCode).toBe(0);
    evidence.exception.weakerProof = 'None';
    const changed = preflight(evidence);
    expect(changed.exitCode).toBe(1);
    expect(changed.stderr.toString()).toMatch(/exact exception/);
    expect(preflight(council(exception({ covers: ['screenshot'] }))).exitCode).toBe(1);
    const help = Bun.spawnSync([process.execPath, script, '--help']).stdout.toString();
    for (const field of ['exceptionText', 'decisionReason', 'covers', 'followUp', 'screenshot']) {
      expect(help).toContain(field);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
