import { expect, test } from 'bun:test';
import { evaluateScopeAudit, ticketDigest } from '../../skills/axstack/scripts/scope-audit.js';
import { audited } from './scope-audit-fixture.js';

function proof(source = 'spec') {
  const ticket = { id: 'check', revision: 'approved', source, acceptanceChecks: ['Check aliases'] };
  const { scopeAudit } = audited({ tickets: [ticket] });
  return { ...scopeAudit, ticket, votes: scopeAudit.votes.check };
}

const external = { kind: 'external', ref: 'https://github.com/example/project/issues/42' };
const verdict = input => evaluateScopeAudit(input).verdict;

test('canonical JSON preserves arrays, text and nested keys including __proto__', () => {
  const raw = '{"A":[{"__proto__":true,"a":"é "},2],"z":3}';
  const expected = new Bun.CryptoHasher('sha256').update(raw).digest('hex');
  const data = JSON.parse('{"z":3,"A":[{"a":"é ","__proto__":true},2]}');
  expect(ticketDigest(data)).toBe(expected);
  data.A.reverse();
  expect(ticketDigest(data)).not.toBe(expected);
  data.A.reverse()[0].a = 'é';
  expect(ticketDigest(data)).not.toBe(expected);
});

test('only planned work can rely on the pinned approval', () => {
  expect(verdict(proof())).toBe('proceed');
  for (const source of ['finding', 'idea']) {
    const input = proof(source);
    expect(verdict(input)).toBe('hold');
    for (const vote of input.votes) vote.need = external;
    expect(verdict(input)).toBe('proceed');
  }
});

for (const [label, change] of [
  ['different approval', input => input.approvalRef = 'records/other.md'],
  ['spec line endings', input => input.spec = input.spec.replace('\r', '')],
  ['missing proof', input => delete input.votes],
  ['source replay', input => input.ticket.source = 'finding'],
  ['new revision', input => input.ticket.revision = 'revised'],
  ['acceptance replay', input => input.ticket.acceptanceChecks.push('Extra')],
  ['duplicated seat', input => input.votes[0] = input.votes[1]],
  ['duplicated run', input => input.votes[0].run = input.votes[1].run],
  ['extra seat', input => input.votes.push(null)],
  ['pending', (_, vote) => vote.status = 'running'],
  ['model', (_, vote) => vote.model = 'gemini-4-neon'],
  ['provider', (_, vote) => vote.provider = 'other'],
  ['effort', (_, vote) => vote.options.thought_level = 'high'],
  ['alternative setting', (_, vote) => vote.options.effort = 'high'],
  ['partial quote', (_, vote) => vote.specLine = 'Check the fixture'],
  ['ticket binding', (_, vote) => vote.ticketDigest = 'a'.repeat(64)],
  ['spec binding', (_, vote) => vote.specDigest = 'b'.repeat(64)],
  ['revision binding', (_, vote) => vote.revision = 'older'],
  ['wrong ticket', (_, vote) => vote.id = 'other'],
  ['negative', (_, vote) => vote.cost.lines = -1],
  ['fractional', (_, vote) => vote.cost.prs = 0.1],
  ['missing cost', (_, vote) => delete vote.cost.reviewRounds],
  ['unsupported proceed', (_, vote) => vote.need = 'none'],
  ['unsupported ask', (_, vote) => Object.assign(vote, { need: 'none', verdict: 'ask-axat' })],
  ['flag', (_, vote) => vote.need = true],
  ['prose', (_, vote) => vote.need = { kind: 'external', ref: 'could happen' }],
  ['hypothetical owner', (_, vote) => vote.need = { kind: 'external', ref: 'alex_octo' }],
  ['relabel approval', (input, vote) => vote.need = { kind: 'external', ref: input.approvalRef }],
  ['approval outside spec', (_, vote) => Object.assign(vote, { specLine: 'none', verdict: 'ask-axat' })],
  ['contradiction', (_, vote) => vote.verdict = 'drop'],
]) {
  test(`one invalid answer holds despite two passes: ${label}`, () => {
    const input = proof();
    change(input, input.votes[0]);
    expect(verdict(input)).toBe('hold');
  });
}

test('derive decisions from evidence, ignoring stored answers', () => {
  const input = proof();
  input.answer = 'approved';
  input.verdict = 'proceed';
  const drop = { verdict: 'drop', need: 'none' };
  const ask = { verdict: 'ask-axat', need: external, specLine: 'none' };
  const [first, second, third] = input.votes;
  Object.assign(first, drop);
  expect(verdict(input)).toBe('proceed');
  Object.assign(second, ask);
  expect(verdict(input)).toBe('escalate');
  Object.assign(third, ask);
  expect(verdict(input)).toBe('escalate');
  Object.assign(second, drop);
  expect(verdict(input)).toBe('escalate');
  Object.assign(third, drop);
  expect(verdict(input)).toBe('drop');
});

test('a covered ask cannot skip validation of the remaining seats', () => {
  const input = proof();
  input.votes[0].verdict = 'ask-axat';
  input.votes[2].status = 'running';
  expect(evaluateScopeAudit(input)).toEqual({ verdict: 'hold', reason: 'invalid seat or run for codex' });
});

test('a hypothetical enterprise managed owner cannot proceed outside the approved scope', () => {
  const ticket = {
    id: 'support-managed-owners', revision: 'approved', source: 'finding',
    acceptanceChecks: ['Accept a hypothetical alex_octo owner with no known affected repository or record'],
  };
  const { scopeAudit } = audited({ tickets: [ticket] });
  const decide = answer => {
    const votes = scopeAudit.votes[ticket.id].map(vote => ({ ...vote, ...answer }));
    return verdict({ ...scopeAudit, ticket, votes });
  };
  expect(decide({ verdict: 'proceed' })).toBe('hold');
  expect(decide({ verdict: 'proceed', need: 'none' })).toBe('hold');
  expect(decide({ verdict: 'proceed', need: { kind: 'external', ref: 'alex_octo' } })).toBe('hold');
  expect(decide({ verdict: 'proceed', need: external, specLine: 'none' })).toBe('hold');
  expect(decide({ verdict: 'ask-axat', need: external, specLine: 'none' })).toBe('escalate');
  expect(decide({ verdict: 'drop', need: 'none', specLine: 'none' })).toBe('drop');
});

test('external evidence must identify a separate path or link', () => {
  const input = proof('finding');
  for (const ref of ['records/failure.log', 't3-thread://v2/environment/request', external.ref,
    'none', 'could happen', 'https://', 'records/../approval', 'ftp://host/file']) {
    for (const vote of input.votes) vote.need = { kind: 'external', ref };
    expect(verdict(input)).toBe(['records/failure.log', 't3-thread://v2/environment/request', external.ref]
      .includes(ref) ? 'proceed' : 'hold');
  }
});

// The Claude seat votes with Sonnet 5.6, so that a retired Sonnet 5.5 vote holds like any wrong binding.
test('the Claude scope-audit seat requires Sonnet 5.6', () => {
  const input = proof();
  const claude = input.votes.find(vote => vote.provider === 'claudeAgent');
  claude.model = 'claude-sonnet-5-6';
  expect(verdict(input)).toBe('proceed');
  claude.model = 'claude-sonnet-5-5';
  expect(evaluateScopeAudit(input)).toEqual({ verdict: 'hold', reason: 'invalid seat or run for claudeAgent' });
});
