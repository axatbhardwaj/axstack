import { expect, test } from 'bun:test';
import { checkRaceEvidence } from '../../skills/axstack/scripts/race-evidence.js';
import { MODEL_IDS } from '../../skills/axstack/scripts/quota-pick.js';
import { planRace } from '../../skills/axstack/scripts/writer-race.js';

const LAB = { astra: 'openai', sol: 'openai', neon: 'google', helium: 'google', hydrogen: 'google', opus: 'claude' };
const DRIVER = { openai: 'codex', google: 'antigravity', claude: 'claudeAgent' };
const OPTION = { openai: 'reasoningEffort', google: 'thought_level', claude: 'effort' };
const resolve = ({ key, effort }) => {
  const lab = LAB[key];
  const model = MODEL_IDS[key];
  const options = { [OPTION[lab]]: effort };
  return { action: 'pick', lab, model, pool: { lab, state: 'ok' },
    target: { providerInstanceId: DRIVER[lab], model, options },
    modelSelection: { provider: DRIVER[lab], instanceId: DRIVER[lab], model, options: { ...options } } };
};
const PLAN = planRace({ mode: 'standard', resolve });
const SLOT = Object.fromEntries(PLAN.slots.map((s) => [s.slot, s]));
const BASE = 'a'.repeat(40);
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const BRIEF = `sha256:${'b'.repeat(64)}`;

const run = (name, extra = {}) => ({ slot: name, runId: `run-${name}`, lab: SLOT[name].lab, model: SLOT[name].model,
  effort: SLOT[name].effort, base: BASE, brief: BRIEF, ...extra });
const evidence = () => ({
  base: BASE, brief: BRIEF, contributors: ['openai', 'google'],
  candidates: [
    run('author-openai', { head: H1, isolation: 'worktree', workspace: '/w/one' }),
    run('author-google', { head: H2, isolation: 'worktree', workspace: '/w/two' }),
  ],
  challenges: [
    run('challenge-google', { subject: 'author-google', head: H2, verdict: 'fail' }),
    run('challenge-openai', { subject: 'author-openai', head: H1, verdict: 'fail' }),
  ],
  verification: run('verifier', { subject: 'author-openai', head: H1, artifactDigest: 'c'.repeat(64),
    environment: 'linux-x64', commands: ['bun run test'], observed: 'one write', links: ['t3://run/private-link'],
    limits: ['no device coverage'], secret: 'private-extra' }),
});
const gapsOf = (mutate, plan = PLAN) => {
  const e = evidence();
  const p = structuredClone(plan);
  mutate(e, p);
  return checkRaceEvidence(p, e).gaps;
};
const has = (mutate, text) => expect(gapsOf(mutate).join('\n')).toContain(text);
const review = (over = {}) => (e) => { e.review = run('formal-review', { head: H1, ...over }); };

test('complete evidence reports facts and no gaps but never a verdict or selection', () => {
  const r = checkRaceEvidence(PLAN, evidence());
  expect(r.gaps).toEqual([]);
  expect(r.facts).toEqual({ mode: 'standard', base: BASE, brief: BRIEF, contributors: ['openai', 'google'],
    candidates: [{ slot: 'author-openai', lab: 'openai', head: H1 }, { slot: 'author-google', lab: 'google', head: H2 }],
    challenges: [{ slot: 'challenge-google', subject: 'author-google', verdict: 'fail' },
      { slot: 'challenge-openai', subject: 'author-openai', verdict: 'fail' }],
    verification: { subject: 'author-openai', head: H1, artifactDigest: 'c'.repeat(64) }, review: 'not recorded' });
  const text = JSON.stringify(r);
  for (const word of ['selected', 'approved', 'winner', 'complete', 'ready', '/w/one', 'private-extra', 'linux-x64',
    'private-link', 'device coverage']) {
    expect(text).not.toContain(word);
  }
});

test('budget evidence matches the original Helium or Hydrogen binding', () => {
  const plan = planRace({ mode: 'budget', resolve });
  const google = plan.slots.find((s) => s.slot === 'author-google');
  expect(google.model).toBe('gemini-helium');
  const e = evidence();
  for (const rec of [...e.candidates, ...e.challenges, e.verification]) {
    const s = plan.slots.find((x) => x.slot === rec.slot);
    Object.assign(rec, { model: s.model, effort: s.effort });
  }
  expect(checkRaceEvidence(plan, e).gaps).toEqual([]);
  google.key = 'hydrogen';
  google.model = google.target.model = google.modelSelection.model = 'gemini-4-hydrogen';
  expect(checkRaceEvidence(plan, e).gaps.length).toBeGreaterThan(0);
  e.candidates[1].model = google.model;
  expect(checkRaceEvidence(plan, e).gaps).toEqual([]);
  google.target.model = 'gemini-helium';
  expect(checkRaceEvidence(plan, e).gaps.length).toBeGreaterThan(0);
});

test('a held, forged or partial plan fails closed', () => {
  expect(checkRaceEvidence({ action: 'held', slots: [] }, evidence()).gaps).toEqual(['plan: not a ready race plan']);
  has((_, p) => { p.slots = p.slots.filter((s) => !s.subject); }, 'challenge-google: missing');
  has((_, p) => { p.mode = 'turbo'; }, 'plan: not a ready race plan');
  has((_, p) => { p.slots[4].model = 'gpt-6.2-sol'; }, 'verifier: model is not gpt-6.3-astra');
  has((_, p) => { p.slots.push({ ...p.slots[0], slot: 'author-claude', lab: 'claude' }); }, 'plan: unplanned slot');
});

test('absent evidence and missing or malformed shared inputs are gaps', () => {
  for (const e of [undefined, null, [], 'evidence']) {
    expect(checkRaceEvidence(PLAN, e).gaps).toEqual(['evidence: missing']);
  }
  has((e) => { delete e.base; }, 'evidence: base malformed');
  has((e) => { e.base = 'b0'; }, 'evidence: base malformed');
  has((e) => { e.base = [BASE]; }, 'evidence: base malformed');
  has((e) => { delete e.brief; }, 'evidence: brief malformed');
  has((e) => { e.brief = 'sha256:brief'; }, 'evidence: brief malformed');
});

test('candidates need exactly the two planned slots', () => {
  has((e) => { e.candidates.pop(); }, 'author-google: missing');
  has((e) => { e.candidates.push({ ...e.candidates[1], runId: 'run-x' }); }, 'author-google: duplicate');
  has((e) => { e.candidates.push({ ...e.candidates[1], slot: 'author-other', lab: 'claude', runId: 'third' }); },
    'candidates: unplanned slot');
  has((e) => { e.candidates.push({ slot: 'extra' }); }, 'candidates: unplanned slot');
  has((e) => { e.candidates.push(null); }, 'candidates: unplanned slot');
  has((e) => { e.candidates = {}; }, 'candidates: missing');
});

test('shared or non-worktree workspaces and identical or malformed heads are gaps', () => {
  has((e) => { e.candidates[1].workspace = '/w/one'; }, 'candidates: identical workspace');
  has((e) => { e.candidates[0].workspace = e.candidates[1].workspace; e.candidates.push({ slot: 'extra' }); },
    'candidates: identical workspace');
  has((e) => { e.candidates[0].isolation = 'local'; }, 'author-openai: isolation is not worktree');
  has((e) => { delete e.candidates[1].workspace; }, 'author-google: workspace missing');
  has((e) => { e.candidates[1].workspace = '  '; }, 'author-google: workspace missing');
  has((e) => { e.candidates[1].head = H1; }, 'candidates: identical head');
  has((e) => { e.candidates[1].head = 'h2'; }, 'author-google: head malformed');
});

test('workspaces are distinct canonical absolute paths that never nest', () => {
  for (const ws of ['/w/./two', '/w/two/', 'w/two', '/w//two', '/w/../two', '/', '/w/two/.', 'C:\\w\\two']) {
    has((e) => { e.candidates[1].workspace = ws; }, 'author-google: workspace not canonical');
  }
  // A lexical alias of the other workspace is never counted as a distinct worktree.
  const alias = gapsOf((e) => { e.candidates[0].workspace = '/fixture/a'; e.candidates[1].workspace = '/fixture/./a'; });
  expect(alias).toContain('author-google: workspace not canonical');
  expect(gapsOf((e) => { e.candidates[0].workspace = '/fixture/a'; e.candidates[1].workspace = '/fixture/a'; }))
    .toContain('candidates: identical workspace');
  has((e) => { e.candidates[1].workspace = '/w/one/two'; }, 'candidates: nested workspace');
  has((e) => { e.candidates[0].workspace = '/w/two/one'; }, 'candidates: nested workspace');
  expect(gapsOf((e) => { e.candidates[1].workspace = '/w/one-two'; })).toEqual([]);
});

test('a candidate head equal to the base is a gap', () => {
  has((e) => { e.candidates[0].head = BASE; }, 'author-openai: head equals base');
});

test('verification needs private evidence links and explicit limits', () => {
  expect(gapsOf((e) => { e.verification.limits = []; })).toEqual([]);
  for (const links of [undefined, [], [' '], ['ok', 7], 't3://run']) {
    has((e) => { e.verification.links = links; }, 'verifier: links missing');
  }
  for (const limits of [undefined, null, [' '], [7], 'none']) {
    has((e) => { e.verification.limits = limits; }, 'verifier: limits malformed');
  }
});

test('challenges need exactly the two planned slots with verdicts', () => {
  has((e) => { e.challenges.pop(); }, 'challenge-openai: missing');
  has((e) => { e.challenges.push({ ...e.challenges[0], runId: 'run-x' }); }, 'challenge-google: duplicate');
  has((e) => { e.challenges.push(run('challenge-google', { slot: 'challenge-extra' })); }, 'challenges: unplanned slot');
  has((e) => { delete e.challenges[1].verdict; }, 'challenge-openai: verdict missing');
  has((e) => { e.challenges[1].verdict = 'approve'; }, 'challenge-openai: verdict missing');
  has((e) => { delete e.challenges; }, 'challenges: missing');
});

test('blank, padded, reused or malformed run IDs are gaps', () => {
  has((e) => { e.challenges[0].runId = 'run-author-openai'; }, 'challenge-google: run ID reused');
  has((e) => { e.verification.runId = 'run-challenge-google'; }, 'verifier: run ID reused');
  has((e) => { delete e.candidates[0].runId; }, 'author-openai: run ID malformed');
  has((e) => { e.candidates[0].runId = ' '; }, 'author-openai: run ID malformed');
  has((e) => { e.verification.runId = ' run-author-openai'; }, 'verifier: run ID malformed');
  has((e) => { e.verification.runId = ['run-x']; }, 'verifier: run ID malformed');
  has(review({ runId: 'run-verifier' }), 'formal-review: run ID reused');
  // Invisible or non-ASCII characters cannot make a reused run look fresh.
  for (const id of ['run-author-openai\u200b', '\u200brun-author-openai', 'run-author-openai\u00a0', 'run-\u0430uthor']) {
    has((e) => { e.challenges[0].runId = id; }, 'challenge-google: run ID malformed');
  }
});

test('wrong lab, model or actual effort against the plan is a gap', () => {
  has((e) => { e.challenges[1].lab = 'openai'; }, 'challenge-openai: lab is not google');
  has((e) => { e.candidates[1].model = 'gemini-3-pro'; }, 'author-google: model is not gemini-4-neon');
  has((e) => { e.verification.lab = 'claude'; }, 'verifier: lab is not openai');
  has((e) => { e.candidates[0].effort = 'high'; }, 'author-openai: effort is not medium');
  has((e) => { delete e.challenges[0].effort; }, 'challenge-google: effort is not high');
  has(review({ effort: 'medium' }), 'formal-review: effort is not high');
});

test('changed base, head, subject or brief is a gap', () => {
  has((e) => { e.candidates[0].base = 'f'.repeat(40); }, 'author-openai: base differs');
  has((e) => { e.challenges[0].brief = `sha256:${'d'.repeat(64)}`; }, 'challenge-google: brief differs');
  has((e) => { e.challenges[1].head = '9'.repeat(40); }, 'challenge-openai: head is not author-openai head');
  has((e) => { e.challenges[0].subject = 'author-openai'; }, 'challenge-google: subject is not author-google');
});

test('mismatched, unplanned or incomplete verification is a gap', () => {
  has((e) => { delete e.verification; }, 'verifier: missing');
  has((e) => { e.verification = ['x']; }, 'verifier: missing');
  has((e) => { e.verification.slot = 'example'; }, 'verifier: slot is not verifier');
  has((e) => { e.verification.head = H2; }, 'verifier: head is not author-openai head');
  has((e) => { e.verification.subject = 'challenge-google'; }, 'verifier: subject is not a candidate');
  has((e) => { e.verification.subject = ['author-openai']; }, 'verifier: subject is not a candidate');
  for (const field of ['environment', 'observed']) {
    has((e) => { delete e.verification[field]; }, `verifier: ${field} missing`);
    has((e) => { e.verification[field] = ' '; }, `verifier: ${field} missing`);
  }
  has((e) => { delete e.verification.artifactDigest; }, 'verifier: artifactDigest malformed');
  has((e) => { e.verification.artifactDigest = 'sha256:art'; }, 'verifier: artifactDigest malformed');
  for (const commands of [[], [null], [' '], 'bun run test', undefined]) {
    has((e) => { e.verification.commands = commands; }, 'verifier: commands missing');
  }
});

test('contributors are known writer labs that include the verified candidate and never the reserved lab', () => {
  expect(gapsOf((e) => { e.contributors = ['openai']; })).toEqual([]);
  has((e) => { e.contributors = ['google']; }, 'contributors: verified candidate lab openai missing');
  has((e) => { e.contributors.push('claude'); }, 'contributors: reserved review lab claude contributed');
  has((e) => { e.contributors.push(['claude']); }, 'contributors: unknown contributor');
  has((e) => { e.contributors.push('gpt-6.3-astra'); }, 'contributors: unknown contributor');
  has((e) => { e.contributors.push('openai'); }, 'contributors: duplicate contributor');
  has((e) => { e.contributors = []; }, 'contributors: missing');
  has((e) => { delete e.contributors; }, 'contributors: missing');
});

test('an optional formal review must be the reserved slot at the verified head and subject', () => {
  expect(gapsOf(review())).toEqual([]);
  expect(gapsOf(review({ subject: 'author-openai' }))).toEqual([]);
  expect(checkRaceEvidence(PLAN, (() => { const e = evidence(); review()(e); return e; })()).facts.review)
    .toEqual({ lab: 'claude', head: H1 });
  has(review({ lab: 'google' }), 'formal-review: lab is not claude');
  has(review({ slot: 'reviewer' }), 'formal-review: slot is not formal-review');
  has(review({ head: H2 }), 'formal-review: head is not verified head');
  has(review({ subject: 'author-google' }), 'formal-review: subject is not verified subject');
  has((e) => { e.review = 'yes'; }, 'formal-review: malformed');
});

test('gaps never echo recorded values', () => {
  const secret = 'seat@example.test';
  const gaps = gapsOf((e) => {
    e.candidates[0].lab = secret;
    e.candidates.push({ slot: secret });
    e.challenges[0].subject = secret;
    e.challenges[1].head = secret;
    e.verification.subject = secret;
    e.contributors.push(secret);
    e.base = secret;
  });
  expect(gaps.length).toBeGreaterThan(0);
  expect(gaps.join('\n')).not.toContain('example.test');
});
