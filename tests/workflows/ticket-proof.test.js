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

test('every kind is accepted, and one later PR may deliver a requirement', () => {
  expect(PROOF_KINDS).toEqual(['ui', 'ui-motion', 'web3', 'endpoint', 'bug-fix', 'background', 'migration', 'provider',
    'infra', 'no-visible-change']);
  expect(Object.isFrozen(PROOF_KINDS)).toBe(true);
  expect(validateProof(withProof({ ...refused, kinds: PROOF_KINDS.slice(0, -1) }, { ...logged, laterPr: 'log-refusals' })))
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
  ['blank later PR', [refused, { ...logged, laterPr: '' }], '"refusal-logged": laterPr must be'],
  ['everything later', [refused, logged].map(entry => ({ ...entry, laterPr: 'later' })),
    'requirements "expired-invite", "refusal-logged": at least one must be proven here'],
  ['this ticket as the later PR', [refused, { ...logged, laterPr: ticket.id }], '"refusal-logged": laterPr must name another'],
  ['typo', [refused, { ...logged, laterPR: 'later' }], '"refusal-logged": unknown field "laterPR"'],
]) {
  test(`reject proof with ${label}`, () => {
    const issues = validateProof({ ...ticket, proof });
    expect(issues.join('\n')).toContain(message);
    expect(run(map({ ...ticket, proof }))).toMatchObject({ code: 1, err: expect.stringContaining(issues[0]) });
  });
}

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

test('the PR check holds a requirement deferred to the PR under review', () => {
  for (const laterPr of [url, url.replace('/pull/', '/issues/'), 'HTTPS://GitHub.com/Example/REPO/pull/7']) {
    const { status, evidence } = facts(withProof(refused, { ...logged, laterPr }));
    expect(status, laterPr).toBe('unknown');
    expect(evidence.reason).toContain('requirement "refusal-logged": laterPr must name another PR');
  }
  for (const laterPr of [`${url}1`, 'https://github.com/example/repo/issues/8', 'https://github.com/example/other/pull/7', 'log-refusals', 'ABC-12']) {
    expect(facts(withProof(refused, { ...logged, laterPr })).status, laterPr).toBe('pass');
  }
});

test('a later delivery is one ticket id or one plain GitHub link', () => {
  for (const laterPr of ['https://github.com:443/example/repo/pull/7', 'https://www.github.com/example/repo/pull/7', `${url}/files`, `${url}/`,
    `${url}?x=1`, `${url}#x`, 'https://github.com/example/repo/pull/07', 'https://github.com/example/repo/PULL/8', 'https://github.com/example/repo/Issues/8', 'https://user@github.com/example/repo/pull/7',
    'https://github.com/example/%72epo/pull/7', 'https://github.com/example/../pull/7', 'http://github.com/example/repo/pull/7',
    'github.com/example/repo/pull/7', 'example/repo#7', '#7', 'See log-refusals', ' log-refusals', 'log-refusals\n', 'none', 7]) {
    expect(validateProof(withProof(refused, { ...logged, laterPr })).join('\n'), String(laterPr))
      .toContain('"refusal-logged": laterPr must be a ticket id or a plain GitHub PR or issue link');
  }
  for (const laterPr of [ticket.id, ticket.id.toUpperCase()]) {
    expect(validateProof(withProof(refused, { ...logged, laterPr })).join('\n')).toContain('laterPr must name another ticket');
  }
});

test('a ticket named by a link cannot defer to itself under another spelling', () => {
  const later = (id, laterPr) => validateProof({ ...withProof(refused, { ...logged, laterPr }), id }).join('\n');
  const issue = 'https://github.com/example/repo/issues/9';
  for (const id of [issue, issue.replace('issues', 'pull'), 'HTTPS://GitHub.com/Example/Repo/issues/9', 'example/repo#9', 'Example/Repo#9']) {
    for (const laterPr of [issue, issue.replace('issues', 'pull')]) expect(later(id, laterPr), `${id} ${laterPr}`).toContain('laterPr must name another ticket');
    expect(later(id, `${issue}0`)).toBe('');
    expect(later(id, 'log-refusals')).toBe('');
  }
  // An id that cannot be compared proves nothing, so it cannot defer.
  for (const id of ['https://github.com:443/example/repo/issues/9', 'https://tracker.example/9', 'a_b', '#9', '', undefined, null, 9, ['x'], { toString: null }]) {
    expect(later(id, issue), String(JSON.stringify(id))).toContain('laterPr needs a ticket whose own id is');
    expect(validateProof({ ...withProof(refused, logged), id })).toEqual([]);
  }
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
  for (const word of ['proof', 'expected', 'reason', 'laterPr', ...PROOF_KINDS]) expect(stdout.toString()).toContain(word);
});
