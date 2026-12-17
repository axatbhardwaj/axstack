import { expect, test } from 'bun:test';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { fixture, runDispatch, SECRETS } from './race-fixtures.js';

const fx = fixture();
const PLAN = runDispatch(['--race', 'standard', ...fx.args]).json;
const BASE = 'a'.repeat(40);
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const BRIEF = `sha256:${'b'.repeat(64)}`;
const SLOT = Object.fromEntries(PLAN.slots.map((s) => [s.slot, s]));
const run = (slot, extra = {}) => ({ slot, runId: `run-${slot}`, lab: SLOT[slot].lab, model: SLOT[slot].model,
  effort: SLOT[slot].effort, base: BASE, brief: BRIEF, ...extra });
const doc = () => ({ format: 'axstack-race-evidence/1', plan: structuredClone(PLAN), evidence: {
  base: BASE, brief: BRIEF, contributors: ['openai', 'google'],
  candidates: [run('author-openai', { head: H1, isolation: 'worktree', workspace: '/fixture/a' }),
    run('author-google', { head: H2, isolation: 'worktree', workspace: '/fixture/b' })],
  challenges: [run('challenge-google', { subject: 'author-google', head: H2, verdict: 'pass' }),
    run('challenge-openai', { subject: 'author-openai', head: H1, verdict: 'fail' })],
  verification: run('verifier', { subject: 'author-google', head: H2, artifactDigest: 'c'.repeat(64),
    environment: 'fixture host', commands: ['bun run test'], observed: 'one write', links: ['private link'], limits: [] }),
} });
let n = 0;
const check = (mutate = () => {}, mode = 'standard', raw = null) => {
  const d = doc();
  mutate(d);
  const file = join(fx.dir, `evidence-${n++}.json`);
  writeFileSync(file, raw ?? JSON.stringify(d));
  return runDispatch(['--race', mode, '--evidence', file, '--json'], '/nonexistent-home');
};
const held = (mutate, gap, mode) => {
  const r = check(mutate, mode);
  expect(r.exitCode, gap).toBe(2);
  expect(r.json.action).toBe('held');
  expect(r.json.gaps).toContain(gap);
};

test('complete evidence for the recorded plan is valid offline without writes, verdicts or private fields', () => {
  expect(PLAN.action).toBe('plan');
  const before = readdirSync(fx.dir).length;
  const r = check();
  expect(r.exitCode).toBe(0);
  expect(r.json).toMatchObject({ action: 'valid', mode: 'standard', gaps: [],
    facts: { verification: { subject: 'author-google', head: H2 }, review: 'not recorded' } });
  expect(r.json.mergeGate).toContain('independent formal review');
  expect(r.json.ownerCheck).toContain('T3 history');
  expect(readdirSync(fx.dir).length).toBe(before + 1);
  for (const word of [...SECRETS, '/fixture/', 'fixture host', 'one write', 'approved', 'winner']) {
    expect(r.stdout, word).not.toContain(word);
  }
});

test('malformed evidence exits 1', () => {
  for (const raw of ['{', '[]', 'null', JSON.stringify({ ...doc(), format: 'axstack-race-evidence/2' }),
    JSON.stringify({ ...doc(), plan: [] }), JSON.stringify({ ...doc(), evidence: 'x' })]) {
    const r = check(undefined, 'standard', raw);
    expect(r.exitCode, raw.slice(0, 40)).toBe(1);
    expect(r.stdout).toBe('');
  }
  expect(runDispatch(['--race', 'standard', '--evidence', join(fx.dir, 'absent.json')]).exitCode).toBe(1);
});

test('a plan for another mode, a held plan or a forged budget holds', () => {
  held(() => {}, 'plan: mode is not budget', 'budget');
  held((d) => { d.plan.action = 'held'; }, 'plan: not a ready race plan');
  held((d) => { d.plan.round = 3; }, 'plan: review round exceeds cap');
  held((d) => { d.plan.maxRounds = 9; }, 'plan: maxRounds is not planned');
  held((d) => { d.plan.round = '1'; }, 'plan: review budget malformed');
  held((d) => { delete d.plan.security; }, 'plan: review budget malformed');
});

test('unplanned, altered or hidden plan fields hold', () => {
  const slot = (d, name) => d.plan.slots.find((s) => s.slot === name);
  held((d) => { slot(d, 'author-google').effort = 'high'; }, 'author-google: effort is not medium');
  held((d) => { slot(d, 'verifier').delegateArgs.isolation = 'worktree'; }, 'verifier: delegateArgs is not planned');
  held((d) => { slot(d, 'author-openai').delegateArgs.target.model = 'gpt-6.2-sol'; },
    'author-openai: delegateArgs is not planned');
  held((d) => { slot(d, 'formal-review').reason = 'preference: claude'; }, 'formal-review: delegateArgs is not planned');
  held((d) => { slot(d, 'verifier').account = 'seat'; }, 'verifier: field is not planned');
  held((d) => { d.plan.slots.push({ ...structuredClone(SLOT.verifier), slot: 'verifier-2' }); }, 'plan: unplanned slot');
  held((d) => { d.plan.pools = {}; }, 'plan: field is not planned');
  held((d) => { d.plan.exclusions = []; }, 'plan: exclusions is not planned');
  held((d) => { d.plan.mergeGate = 'approved'; }, 'plan: mergeGate is not planned');
});

test('evidence that conflicts with the launch plan or misses requirements holds', () => {
  held((d) => { d.evidence.candidates[1].effort = 'high'; }, 'author-google: effort is not medium');
  held((d) => { d.evidence.challenges[0].model = 'gemini-4-neon'; }, 'challenge-google: model is not gpt-6.3-astra');
  held((d) => { delete d.evidence.verification.links; }, 'verifier: links missing');
  held((d) => { delete d.evidence.verification.limits; }, 'verifier: limits malformed');
  held((d) => { d.evidence.candidates[1].workspace = '/fixture/./a'; }, 'author-google: workspace not canonical');
  held((d) => { d.evidence.candidates[1].head = BASE; }, 'author-google: head equals base');
  held((d) => { d.evidence.challenges[1].runId = 'run-author-openai\u200b'; }, 'challenge-openai: run ID malformed');
  held((d) => { d.evidence.review = run('formal-review', { lab: 'openai', head: H2 }); }, 'formal-review: lab is not claude');
});

test('a hidden field in either recorded binding holds even if mirrored in launch arguments', () => {
  for (const field of ['target', 'modelSelection']) {
    held((d) => {
      const s = d.plan.slots[0];
      s[field].extra = 'private';
      s.delegateArgs.target = s.target;
    }, 'author-openai: binding is not planned');
  }
});

test('diagnostics never echo an unplanned slot identifier', () => {
  const r = check((d) => {
    d.plan.slots[0].slot = 'private-value';
    delete d.plan.slots[0].reason;
  });
  expect(r.exitCode).toBe(2);
  expect(r.stdout).not.toContain('private-value');
});
