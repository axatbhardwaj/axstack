import { expect, test } from 'bun:test';
import { checkRaceEvidence } from '../../skills/axstack/scripts/race-evidence.js';

const slot = (name, lab, model, extra = {}) => ({ slot: name, lab, model, ...extra });
const PLAN = { action: 'plan', mode: 'standard', reviewLab: 'claude', gaps: [], slots: [
  slot('author-openai', 'openai', 'gpt-6.3-astra', { isolation: 'worktree' }),
  slot('author-google', 'google', 'gemini-4-neon', { isolation: 'worktree' }),
  slot('challenge-google', 'openai', 'gpt-6.3-astra', { subject: 'author-google' }),
  slot('challenge-openai', 'google', 'gemini-4-neon', { subject: 'author-openai' }),
  slot('verifier', 'openai', 'gpt-6.3-astra'),
  slot('formal-review', 'claude', 'claude-opus-5-5'),
] };
const run = (name, lab, model, extra = {}) => ({ slot: name, runId: `run-${name}`, lab, model, base: 'b0',
  brief: 'sha256:brief', ...extra });
const evidence = () => ({
  base: 'b0', brief: 'sha256:brief', contributors: ['openai', 'google'],
  candidates: [
    run('author-openai', 'openai', 'gpt-6.3-astra', { head: 'h1', isolation: 'worktree', workspace: '/w/one' }),
    run('author-google', 'google', 'gemini-4-neon', { head: 'h2', isolation: 'worktree', workspace: '/w/two' }),
  ],
  challenges: [
    run('challenge-google', 'openai', 'gpt-6.3-astra', { subject: 'author-google', head: 'h2', verdict: 'fail' }),
    run('challenge-openai', 'google', 'gemini-4-neon', { subject: 'author-openai', head: 'h1', verdict: 'pass' }),
  ],
  verification: run('verifier', 'openai', 'gpt-6.3-astra', { subject: 'author-openai', head: 'h1',
    artifactDigest: 'sha256:art', environment: 'linux-x64', commands: ['bun run test'], observed: 'one write' }),
});
const gapsOf = (mutate) => {
  const e = evidence();
  mutate(e);
  return checkRaceEvidence(PLAN, e).gaps;
};
const has = (mutate, text) => expect(gapsOf(mutate).join('\n')).toContain(text);

test('complete evidence reports facts and no gaps but never a selection', () => {
  const r = checkRaceEvidence(PLAN, evidence());
  expect(r.gaps).toEqual([]);
  expect(r.facts).toMatchObject({ mode: 'standard', base: 'b0', brief: 'sha256:brief', review: 'not recorded',
    candidates: [{ slot: 'author-openai', lab: 'openai', head: 'h1' }, { slot: 'author-google', lab: 'google', head: 'h2' }],
    challenges: [{ slot: 'challenge-google', subject: 'author-google', verdict: 'fail' },
      { slot: 'challenge-openai', subject: 'author-openai', verdict: 'pass' }],
    verification: { subject: 'author-openai', head: 'h1', artifactDigest: 'sha256:art' } });
  const text = JSON.stringify(r);
  for (const word of ['selected', 'approved', 'winner', '/w/one']) expect(text).not.toContain(word);
});

test('a held or missing plan and missing shared inputs are gaps', () => {
  expect(checkRaceEvidence({ action: 'held', slots: [] }, evidence()).gaps).toEqual(['plan: not a ready race plan']);
  has((e) => { delete e.base; }, 'evidence: base missing');
  has((e) => { delete e.brief; }, 'evidence: brief missing');
});

test('missing or duplicate challenges are gaps', () => {
  has((e) => { e.challenges.pop(); }, 'challenge-openai: missing');
  has((e) => { e.challenges.push({ ...e.challenges[0], runId: 'run-x' }); }, 'challenge-google: duplicate');
  has((e) => { e.challenges.push(run('challenge-extra', 'claude', 'claude-opus-5-5')); }, 'challenge-extra: unplanned');
  has((e) => { delete e.challenges[1].verdict; }, 'challenge-openai: verdict missing');
});

test('reused or missing runs are gaps', () => {
  has((e) => { e.challenges[0].runId = 'run-author-openai'; }, 'run run-author-openai reused');
  has((e) => { e.verification.runId = 'run-challenge-google'; }, 'run run-challenge-google reused');
  has((e) => { delete e.candidates[0].runId; }, 'author-openai: run missing');
});

test('wrong lab or model against the plan is a gap', () => {
  has((e) => { e.challenges[1].lab = 'openai'; }, 'challenge-openai: lab openai is not google');
  has((e) => { e.candidates[1].model = 'gemini-3-pro'; }, 'author-google: model gemini-3-pro is not gemini-4-neon');
  has((e) => { e.verification.lab = 'claude'; }, 'verifier: lab claude is not openai');
});

test('changed base, head or brief is a gap', () => {
  has((e) => { e.candidates[0].base = 'b9'; }, 'author-openai: base b9 is not b0');
  has((e) => { e.challenges[0].brief = 'sha256:other'; }, 'challenge-google: brief changed');
  has((e) => { e.challenges[1].head = 'h9'; }, 'challenge-openai: head h9 is not author-openai head h1');
  has((e) => { e.challenges[0].subject = 'author-openai'; }, 'challenge-google: subject author-openai');
});

test('shared or non-worktree workspaces and identical heads are gaps', () => {
  has((e) => { e.candidates[1].workspace = '/w/one'; }, 'candidates: identical workspace');
  has((e) => { e.candidates[0].isolation = 'local'; }, 'author-openai: isolation local is not worktree');
  has((e) => { delete e.candidates[1].workspace; }, 'author-google: workspace missing');
  has((e) => { e.candidates[1].head = 'h1'; }, 'candidates: identical head');
  has((e) => { e.candidates.pop(); }, 'author-google: missing');
});

test('mismatched or incomplete verification is a gap', () => {
  has((e) => { delete e.verification; }, 'verifier: missing');
  has((e) => { e.verification.head = 'h2'; }, 'verifier: head h2 is not author-openai head h1');
  has((e) => { e.verification.subject = 'challenge-google'; }, 'verifier: subject challenge-google is not a candidate');
  for (const field of ['artifactDigest', 'environment', 'observed']) {
    has((e) => { delete e.verification[field]; }, `verifier: ${field} missing`);
  }
  has((e) => { e.verification.commands = []; }, 'verifier: commands missing');
});

test('formal review must come from the reserved lab at the verified head', () => {
  const review = (over = {}) => (e) => {
    e.review = run('formal-review', 'claude', 'claude-opus-5-5', { head: 'h1', ...over });
  };
  expect(gapsOf(review())).toEqual([]);
  has(review({ lab: 'google' }), 'formal-review: lab google is not claude');
  has(review({ head: 'h2' }), 'formal-review: head h2 is not verified head h1');
  has((e) => { e.contributors.push('claude'); }, 'contributors: reserved review lab claude contributed');
  has((e) => { delete e.contributors; }, 'contributors: missing');
});
