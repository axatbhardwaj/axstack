import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { PROOF_KINDS, prScopeAudit, validateProof } from '../../skills/axstack/scripts/pr-scope-audit.js';
import { audited } from './scope-audit-fixture.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/ticket-check.js`;
const scratch = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/axstack-ticket-proof-`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const refused = { requirement: 'expired-invite', name: 'Expired invite is refused', kinds: ['endpoint'], expected: '410' };
const logged = { requirement: 'refusal-logged', name: 'Refusal is logged', kinds: ['background', 'migration'], expected: 'One row' };
const quiet = { ...refused, kinds: ['no-visible-change'], reason: 'Only names change' };
const ticket = {
  id: 'refuse-expired-invites', revision: 'spec-v1', source: 'spec', outcome: 'Refuse expired invites', owner: 'Tester',
  target: 'fixture', paths: ['src/**'], testPaths: ['src/invites.test.js'], dependencies: [], exclusions: [],
  requirementIds: ['expired-invite', 'refusal-logged'], acceptanceChecks: ['Use an expired invite'],
  falseSuccess: 'The invite is refused for another reason', evidence: ['Response'],
};
const withProof = (...proof) => ({ ...ticket, proof });

function run(map, ...args) {
  const file = `${scratch}/map.json`;
  writeFileSync(file, JSON.stringify(map));
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, script, file, ...args]);
  return { code: exitCode, out: stdout.toString(), err: stderr.toString() };
}

// Votes bind to the exact ticket, so that proof is the only thing a failing map can lack.
function map(entry) {
  const plan = { acceptedRevision: 'spec-v1', requirements: ticket.requirementIds, glossary: [], proposedTerms: [],
    tickets: [entry], scopeAudit: audited({ tickets: [entry] }).scopeAudit };
  return { ...plan, designDiagram: run(plan, '--mermaid').out };
}

test('a ticket without proof fails every check and the same ticket with it passes', () => {
  const changed = `${scratch}/changed.txt`;
  writeFileSync(changed, 'src/invites.js\n');
  for (const args of [[], ['--audit-packet'], ['--ticket', ticket.id, '--changed', changed]]) {
    const missing = run(map(ticket), ...args);
    expect(missing).toMatchObject({ code: 1, out: '' });
    for (const id of ticket.requirementIds) expect(missing.err).toContain(`requirement "${id}" has no proof entry`);
    expect(run(map(withProof(refused, logged)), ...args)).toMatchObject({ code: 0, err: '' });
  }
});

test('a missing requirement is reported by name, even beside a stale diagram', () => {
  const partial = map(withProof(refused));
  for (const input of [partial, { ...partial, designDiagram: '' }]) {
    const { code, err } = run(input);
    expect(code).toBe(1);
    expect(err).toContain('tickets[0]: requirement "refusal-logged" has no proof entry');
    expect(err).not.toContain('expired-invite');
  }
});

test('no visible change needs a reason', () => {
  const { reason, ...unexplained } = quiet;
  expect(run(map(withProof(unexplained, logged))))
    .toMatchObject({ code: 1, err: expect.stringContaining('requirement "expired-invite": no-visible-change needs a reason') });
  expect(run(map(withProof(quiet, logged))).code).toBe(0);
});

test('every kind is accepted', () => {
  expect(PROOF_KINDS).toEqual(['ui', 'ui-motion', 'web3', 'endpoint', 'bug-fix', 'background', 'migration', 'provider',
    'infra', 'no-visible-change']);
  expect(Object.isFrozen(PROOF_KINDS)).toBe(true);
  expect(validateProof(withProof({ ...refused, kinds: PROOF_KINDS.slice(0, -1) }, logged)))
    .toEqual([]);
});

for (const [label, proof, message] of [
  ['not an array', {}, 'requirements "expired-invite", "refusal-logged": proof must be a nonempty array'],
  ['empty', [], 'requirements "expired-invite", "refusal-logged": proof must be a nonempty array'],
  ['null entry', [refused, logged, null], 'proof[2] must be an object'],
  ['unnamed requirement', [refused, logged, { ...logged, requirement: 1 }], 'proof[2].requirement must be'],
  ['unknown requirement', [refused, logged, { ...logged, requirement: 'other' }], '"other" is not in requirementIds'],
  ['repeated requirement', [refused, logged, logged], '"refusal-logged" has more than one proof entry'],
  ['blank name', [refused, { ...logged, name: ' ' }], '"refusal-logged": name must be'],
  ['malformed text', [refused, { ...logged, expected: '\ud800' }], '"refusal-logged": expected must be'],
  ['no kinds', [refused, { ...logged, kinds: [] }], '"refusal-logged": kinds must be'],
  ['text kinds', [refused, { ...logged, kinds: 'ui' }], '"refusal-logged": kinds must be'],
  ['unknown kind', [refused, { ...logged, kinds: ['tests'] }], '"refusal-logged": kinds must be'],
  ['repeated kind', [refused, { ...logged, kinds: ['ui', 'ui'] }], '"refusal-logged": kinds must be'],
  ['mixed no visible change', [{ ...quiet, kinds: ['no-visible-change', 'ui'] }, logged], 'must be the only kind'],
  ['blank reason', [{ ...quiet, reason: ' ' }, logged], 'no-visible-change needs a reason'],
  ['stray reason', [refused, { ...logged, reason: 'None' }], '"refusal-logged": reason is only for no-visible-change'],
  ['a typo', [refused, { ...logged, expect: '410' }], '"refusal-logged": unknown field "expect"'],
  // Leaving a requirement to later work is not supported yet, so it must not pass unnoticed.
  ['a later PR', [refused, { ...logged, laterPr: 'log-refusals' }], '"refusal-logged": unknown field "laterPr"'],
]) {
  test(`reject proof with ${label}`, () => {
    const issues = validateProof({ ...ticket, proof });
    expect(issues.join('\n')).toContain(message);
    expect(run(map({ ...ticket, proof }))).toMatchObject({ code: 1, err: expect.stringContaining(issues[0]) });
  });
}

test('name, expected and reason need something readable', () => {
  for (const blank of ['\u0085', '\u200b', '\u00ad', '\u034f', '\ufe0f', '\u3164', '\uffa0', '\u2800', '\u{1d159}', '-', '...', '\u202e \u2066']) {
    for (const [proof, message] of [[{ ...quiet, reason: blank }, 'no-visible-change needs a reason'],
      [{ ...refused, name: blank }, 'name must be readable text'], [{ ...refused, expected: blank }, 'expected must be readable text']]) {
      const input = map(withProof(proof, logged));
      for (const args of [[], ['--audit-packet']]) expect(run(input, ...args), JSON.stringify(blank)).toMatchObject({ code: 1, out: '', err: expect.stringContaining(message) });
      expect(facts(input.tickets[0])).toMatchObject({ status: 'unknown', evidence: { reason: expect.stringContaining(message) } });
    }
  }
  for (const readable of ['410', '\u6210\u529f', 'x']) expect(validateProof(withProof({ ...quiet, name: readable, expected: readable, reason: readable }, logged))).toEqual([]);
});

test('a list with a hole or a repeated requirement is refused', () => {
  const issues = change => validateProof({ ...withProof(refused, logged), ...change }).join('\n');
  const hole = (list, index) => {
    delete list[index];
    return list;
  };
  for (const kinds of [Array(1), hole(['web3', 'ui'], 0), hole(['ui', 'infra', 'web3'], 1)]) expect(issues({ proof: [{ ...refused, kinds }, logged] })).toContain('kinds must be');
  expect(issues({ proof: hole([refused, quiet, logged], 1) })).toContain('proof[1] must be an object');
  expect(issues({ requirementIds: hole(['expired-invite', 'x', 'refusal-logged'], 1) })).toContain('requirementIds[1] must be nonempty text');
  const twice = { ...withProof(refused), requirementIds: ['expired-invite', 'expired-invite'] };
  expect(validateProof(twice)).toEqual(['requirementIds[1] repeats "expired-invite"']);
  expect(facts(twice)).toMatchObject({ status: 'unknown', evidence: { reason: expect.stringContaining('repeats') } });
});

test('bad input returns issues instead of throwing', () => {
  for (const input of [undefined, null, 1, {}, { requirementIds: [1], proof: [refused] }, { requirementIds: 'a', proof: [1n] }]) {
    expect(validateProof(input).length).toBeGreaterThan(0);
  }
});

const url = 'https://github.com/example/repo/pull/7';
const scope = { digest: 'a'.repeat(64), paths: ['src/invites.js'] };
function facts(voted, submitted = voted) {
  const { spec, approvalRef, votes } = audited({ tickets: [voted] }).scopeAudit;
  return prScopeAudit({ url }, scope, { url, digest: scope.digest, ticket: submitted, spec, approvalRef, votes: votes[voted.id] });
}

test('the PR check holds invalid proof and leaves tickets without it unchanged', () => {
  expect(facts(ticket)).toEqual({ status: 'pass', evidence: { ticket: ticket.id, verdict: 'proceed', uncovered: [] } });
  expect(facts(withProof(refused, logged)).status).toBe('pass');
  for (const proof of [[refused], null]) {
    const { status, evidence } = facts({ ...ticket, proof });
    expect(status).toBe('unknown');
    expect(evidence.reason).toContain('requirement "refusal-logged" has no proof entry');
  }
});

test('a very long list of problems still names the missing requirement', () => {
  const fields = Object.fromEntries(Array.from({ length: 1_100_000 }, (_, i) => [`x${i}`, 0]));
  expect(validateProof(withProof({ ...refused, ...fields })).at(-1)).toBe('requirement "refusal-logged" has no proof entry');
  const { code, err } = run({ ...map(ticket), tickets: [{ ...ticket, proof: Array(1_100_000).fill(null) }] }, '--audit-packet');
  expect(code).toBe(1);
  expect(err.endsWith('requirement "refusal-logged" has no proof entry\n')).toBe(true);
}, 30_000);

test('many requirements are checked quickly and in order', () => {
  const ids = Array.from({ length: 100_000 }, (_, i) => `need-${i}`);
  const proof = ids.map(requirement => ({ ...refused, requirement }));
  const started = performance.now();
  expect(validateProof({ requirementIds: ids, proof })).toEqual([]);
  expect(validateProof({ requirementIds: [...ids, 'need-5', 'late'], proof: [...proof, proof[0], { ...refused, requirement: 'other' }] })).toEqual([
    'requirement "need-0" has more than one proof entry', 'requirement "other" is not in requirementIds',
    'requirementIds[100000] repeats "need-5"', 'requirement "late" has no proof entry',
  ]);
  expect(performance.now() - started).toBeLessThan(5_000);
}, 60_000);

test('tickets without proof keep every earlier result, even with a hole in a list', () => {
  const evidence = Array(1);
  expect(facts({ ...ticket, evidence }).status).toBe('pass');
});

test('changing, adding or removing proof after the vote makes every vote stale', () => {
  const voted = withProof(refused, logged);
  for (const [before, after] of [[voted, withProof({ ...refused, expected: '404' }, logged)],
    [voted, withProof(quiet, logged)], [voted, ticket], [ticket, voted]]) {
    expect(facts(before, after)).toMatchObject({ status: 'unknown', evidence: { reason: 'stale binding for antigravity' } });
  }
  const plan = map(voted);
  plan.tickets = [withProof({ ...refused, expected: '404' }, logged)];
  expect(run(plan)).toMatchObject({ code: 1, err: expect.stringContaining('stale binding') });
});

test('help documents the proof field and its kinds', () => {
  const { stdout } = Bun.spawnSync([process.execPath, script, '--help']);
  for (const word of ['proof', 'expected', 'reason', ...PROOF_KINDS]) expect(stdout.toString()).toContain(word);
});
