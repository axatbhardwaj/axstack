import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import {
  checkEvidence, exceptionBlock, exceptionText, seatRules, validateDecision,
} from '../../skills/axstack/scripts/council-evidence.js';
import { canonicalDigest } from '../../skills/axstack/scripts/lib/canonical-digest.js';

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
      decision: decisions[i], decisionReason: 'No sandbox exists', exceptionDigest: canonicalDigest(value),
    })),
  }, `${seatRules}\n## Proposal A\nReplay.\n## Exception\n${exceptionBlock(value)}\n`);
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
    granted: true, errors: [], covers: ['trigger', 'saved-result'], digest: canonicalDigest(value),
  });
  // The judged text and the digest name the same bytes whatever the key order.
  expect(sha(exceptionText(value))).toBe(canonicalDigest(value));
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
  refused(evidence, /packet must contain the exact exception block/);
  // The digest judges copy must sit directly under the text it names.
  const block = exceptionBlock(exception());
  const [text, line] = block.split('\n');
  expect(line).toBe(`Exception SHA-256: ${canonicalDigest(exception())}`);
  for (const packet of [text, `${line}\n${text}`, `${text}\nAnother request\n${line}`, block.slice(0, -1)]) {
    refused(freeze(council(), `${seatRules}\n${packet}\n`), /exact exception block/);
  }
});

test('every answer must name the exact exception it decides', () => {
  const other = exception({ requirement: 'other' });
  const hidden = JSON.stringify(other).replace('exception/1', 'exception\\u002f1');
  const both = () => {
    const evidence = council();
    return freeze(evidence, `${evidence.packet}${hidden}\n${exceptionBlock(other)}\n`);
  };
  // A second request is harmless, because nobody answered it.
  expect(decide(both()).granted).toBe(true);
  refused(both(), /requirement/, { requirement: 'other' });
  const digest = canonicalDigest(exception());
  for (const answer of [undefined, null, '', digest.slice(1), digest.toUpperCase(), [digest], canonicalDigest(other)]) {
    for (const i of [0, 1, 2]) {
      const evidence = both();
      evidence.judges[i].exceptionDigest = answer;
      refused(evidence, /exceptionDigest must name this exception/);
    }
  }
  const refusal = council(exception(), ['refuse', 'grant', 'grant']);
  delete refusal.judges[0].exceptionDigest;
  expect(checkEvidence(refusal, { phase: 'recovery' }).action).toBe('held');
});

test('changing any field after the vote leaves the old grants worthless', () => {
  const changes = { covers: ['trigger'], impossible: 'x', couldBreak: 'x', weakerProof: 'x',
    followUp: { who: 'x', how: 'y', when: 'z' } };
  for (const [key, value] of Object.entries(changes)) {
    const evidence = council();
    evidence.exception = exception({ [key]: value });
    freeze(evidence, `${seatRules}\n${exceptionBlock(evidence.exception)}\n`);
    refused(evidence, /exceptionDigest must name this exception/);
  }
});

test('ordinary text about the format never blocks a request', () => {
  const evidence = council();
  freeze(evidence, `${evidence.packet}Decide the axstack-proof-exception/1 request with "format": "axstack-proof-exception/1".\n`
    + `${JSON.stringify(evidence.exception, null, 2)}\n${exceptionText(evidence.exception)}\n`);
  expect(decide(evidence).granted).toBe(true);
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
    expect(changed.stderr.toString()).toMatch(/exact exception block/);
    expect(preflight(council(exception({ covers: ['screenshot'] }))).exitCode).toBe(1);
    const help = Bun.spawnSync([process.execPath, script, '--help']).stdout.toString();
    for (const field of ['exceptionBlock', 'exceptionDigest', 'decisionReason', 'covers', 'followUp', 'screenshot']) {
      expect(help).toContain(field);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
