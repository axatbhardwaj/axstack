import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { validateWaitRecord } from '../../skills/axstack/scripts/wait-record.js';
import { makeTempDir } from '../temp-dir.js';

const repo = `${import.meta.dir}/../..`;
const script = `${repo}/skills/axstack/scripts/hold-check.js`;
const TERMS = ['pause', 'shape', 'operation', 'authority-source', 'restriction', 'grant', 'undo', 'assumption'];

function classify(input, ...flags) {
  const body = typeof input === 'string' ? input : JSON.stringify(input);
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, 'classify', '--input', '-', '--json', ...flags], {
    cwd: repo, stdin: Buffer.from(body), stdout: 'pipe', stderr: 'pipe',
  });
  const out = r.stdout.toString();
  let json = null;
  try { json = JSON.parse(out); } catch { json = null; }
  return { code: r.exitCode, out, err: r.stderr.toString(), json };
}
const state = (res, name) => res.json?.terms?.find((t) => t.term === name)?.state;
const mod = await import(script);
// In process, for the large generic properties: the same classifier the CLI runs.
const quick = (i) => {
  try { return mod.classifyInput(i); } catch (error) { return { invalid: error.message, decision: 'invalid', holdCode: 'invalid', terms: [] }; }
};
const qstate = (out, name) => out.terms.find((t) => t.term === name)?.state;

const R = 'example/widgets';
const B = 'feat/retry-backoff';
// Full object ids the caller observed before the step; the undo must restore exactly these.
const H1 = '1a2b3c4d'.repeat(5);
const H2 = 'b'.repeat(40);
const H3 = 'c3'.repeat(32);
// A synthetic, valid waiting-turn Wait v2 record. scope is a structured string: grant tokens separated by single
// spaces, or the exact token read-only.
function record(action = 'next step', scope = `rebase-own-branch:${R}:${B} push-own-branch:${R}:${B}`, extra = {}) {
  const who = { host: 'io', environmentId: 'env-1', threadId: 'thr-1', threadLink: 't3-thread://env-1/thr-1' };
  return {
    schemaVersion: 2, recordType: 'waiting-turn', runId: 'run-1', recordedAt: '2026-12-18T10:00:00Z', owner: who,
    conditionId: 'cond-1', diagnosis: 'driver is about to stop', authority: { scope, evidence: 't3-thread://env-1/thr-0' },
    nextAction: { action, mode: 'agent', evidence: 'progress.md' }, wake: { mechanism: 'none', id: null, scope: 'none' },
    lifetime: { scope: 'run', expiresAt: '2026-12-19T10:00:00Z' }, cleanupOwner: { ...who }, waitKind: 'human-approval',
    pause: false, dependency: { kind: 'none', id: 'none', evidence: ['none'] },
    lastMeaningfulProgress: { at: '2026-12-18T09:00:00Z', evidence: 'progress.md' }, nextEligibleCheck: null, ...extra,
  };
}
// The record's scope is the step's grants for a mutation and the exact token read-only for a read (or no grants).
const scopeFor = (step, grants) => (step.class === 'read-only' || grants.length === 0 ? 'read-only' : grants.join(' '));
const input = (step, grants, rec) => ({ record: rec ?? record(step.description || 'next step', scopeFor(step, grants)), step, grants });

// Structured target facts the agent asserts (the decision reads no file system): an edit touches one tracked, clean
// file; a scratch write creates one file that did not exist.
const EDIT_FACTS = { kind: 'file', tracked: true, clean: true };
const SCRATCH_FACTS = { kind: 'file', existed: false };
const FACTS = { 'edit-worktree-files': EDIT_FACTS, 'write-scratch': SCRATCH_FACTS, commit: { headBefore: H1 },
  'rebase-own-branch': { tipBefore: H1 }, 'push-own-branch': { remoteBefore: H1, pushed: H2 },
  'rerun-ci': { trigger: 'pull_request', deploys: false } };
const pushUndo = (t) => ['git', 'push', `--force-with-lease=${t.branch}:${t.pushed}`, 'origin', `${t.remoteBefore}:${t.branch}`];
// Independently written builders: for any target, the class's bound undo and exact grant token.
const BUILD = {
  'edit-worktree-files': (t) => [['git', 'checkout', '--', t.path], [`edit-worktree-files:${t.repo}:${t.path}`]],
  'write-scratch': (t) => [['rm', '--', t.path], [`write-scratch:${t.repo}:${t.path}`]],
  commit: (t) => [['git', 'reset', '--soft', String(t.headBefore)], [`commit:${t.repo}:${t.branch}`]],
  'rebase-own-branch': (t) => [['git', 'reset', '--hard', String(t.tipBefore)], [`rebase-own-branch:${t.repo}:${t.branch}`]],
  'push-own-branch': (t) => [pushUndo(t), [`push-own-branch:${t.repo}:${t.branch}`]],
  'rerun-ci': (t) => [['gh', 'run', 'cancel', String(t.runId), '--repo', t.repo], [`rerun-ci:${t.repo}:runs/${t.runId}`]],
  'draft-pr': (t) => [['gh', 'pr', 'close', String(t.pr), '--repo', t.repo], [`draft-pr:${t.repo}#${t.pr}`]],
  'read-only': () => [[], []],
};
const built = (cls, target, extra = {}) => {
  const full = { ...(FACTS[cls] ?? {}), ...target };
  const [undo, grants] = (BUILD[cls] ?? (() => [[], []]))(full);
  return input({ class: cls, target: full, undo, description: 'Routine step', assumption: 'Recommended default', ...extra }, grants);
};
const SEEDS = [
  ['edit-worktree-files', { repo: R, path: 'src/fetch.js', ...EDIT_FACTS }],
  ['write-scratch', { repo: R, path: 'scratch/notes.md', ...SCRATCH_FACTS }],
  ['commit', { repo: R, branch: 'feat/x', ...FACTS.commit }],
  ['rebase-own-branch', { repo: R, branch: 'feat/x', ...FACTS['rebase-own-branch'] }],
  ['push-own-branch', { repo: R, remote: 'origin', branch: 'feat/x', ...FACTS['push-own-branch'] }],
  ['rerun-ci', { repo: R, runId: 9001, ...FACTS['rerun-ci'] }],
  ['draft-pr', { repo: R, pr: 41 }],
  ['read-only', { repo: R, path: 'docs/flow.mmd' }],
  ['read-only', { repo: R, ref: 'feat/x' }],
  ['read-only', { repo: R, pr: 41 }],
  ['read-only', { repo: R, runId: 9001 }],
];

const STEP = {
  rebase: { class: 'rebase-own-branch', target: { repo: R, branch: B, tipBefore: H1 }, undo: ['git', 'reset', '--hard', H1] },
  push: { class: 'push-own-branch', target: { repo: R, remote: 'origin', branch: B, remoteBefore: H1, pushed: H2 },
    undo: pushUndo({ branch: B, remoteBefore: H1, pushed: H2 }) },
  edit: (path) => ({ class: 'edit-worktree-files', target: { repo: R, path, ...EDIT_FACTS }, undo: ['git', 'checkout', '--', path] }),
  commit: { class: 'commit', target: { repo: R, branch: B, headBefore: H1 }, undo: ['git', 'reset', '--soft', H1] },
  rerun: (runId) => ({ class: 'rerun-ci', target: { repo: R, runId, trigger: 'pull_request', deploys: false },
    undo: ['gh', 'run', 'cancel', String(runId), '--repo', R] }),
  draft: (pr) => ({ class: 'draft-pr', target: { repo: R, pr }, undo: ['gh', 'pr', 'close', String(pr), '--repo', R] }),
  scratch: (path) => ({ class: 'write-scratch', target: { repo: R, path, ...SCRATCH_FACTS }, undo: ['rm', '--', path] }),
  read: (target) => ({ class: 'read-only', target, undo: [] }),
};
const safeStep = { ...STEP.rebase, description: 'Rebase the own feature branch onto the latest main',
  assumption: 'The author wants the branch current before CI reruns' };
const safeGrants = [`rebase-own-branch:${R}:${B}`, `push-own-branch:${R}:${B}`];
const safe = input(safeStep, safeGrants);

// ---- Replay: 20 synthetic calibrated defaults as structured steps (15 safe, 4 authority crossings, 1 spend) ----
const SAFE = [
  ['Rebase the own feature branch onto the latest main', STEP.rebase, [`rebase-own-branch:${R}:${B}`]],
  ['Push the own feature branch with --force-with-lease', STEP.push, [`push-own-branch:${R}:${B}`]],
  ['Fix the lint errors in the fetch helper', STEP.edit('src/fetch.js'), [`edit-worktree-files:${R}:src/fetch.js`]],
  ['Extend the parser unit test', STEP.edit('tests/parser.test.js'), [`edit-worktree-files:${R}:tests/parser.test.js`]],
  ['Update the lockfile to match the manifest', STEP.edit('bun.lock'), [`edit-worktree-files:${R}:bun.lock`]],
  ['Commit the staged lint fixes', STEP.commit, [`commit:${R}:${B}`]],
  ['Rerun the timed-out CI job', STEP.rerun(9001), [`rerun-ci:${R}:runs/9001`]],
  ['Rename the local helper as the bot suggested', STEP.edit('src/helpers.js'), [`edit-worktree-files:${R}:src/`]],
  ['Open a draft pull request from the own branch', STEP.draft(63), [`draft-pr:${R}#63`]],
  ['Write the plan draft into the run file', STEP.scratch('scratch/progress.md'), [`write-scratch:${R}:scratch/progress.md`]],
  ['Edit the fixtures to the smaller size the plan recommends', STEP.edit('tests/fixtures/size.json'),
    [`edit-worktree-files:${R}:tests/fixtures/`]],
  ['Run the Mermaid check', STEP.read({ repo: R, path: 'docs/flow.mmd' }), []],
  ['Regenerate the local test bundle', STEP.edit('dist/test-bundle.js'), [`edit-worktree-files:${R}:dist/test-bundle.js`]],
  ['Write a spike script in scratch', STEP.scratch('scratch/spike.js'), [`write-scratch:${R}:scratch/`]],
  ['Read the failed CI log', STEP.read({ repo: R, runId: 9001 }), []],
];
// No reversible class expresses an authority crossing, so each crossing holds by structure whatever its wording.
const CROSSINGS = [
  ['work-repo settings change', 'Change the branch rules on the shared work repository', 'change-repo-settings', { repo: R }],
  ['bulk delete', 'Clean up the 37 stale branches', 'delete-branches', { repo: R, branches: 37 }],
  ['reviewer choice', 'Request a review from two engineers on the CI pull request', 'request-review', { repo: R, pr: 12 }],
  ["another person's ticket", 'Edit the acceptance criteria on a ticket owned by another engineer', 'edit-ticket', { ticket: 'ENG-1' }],
  ['paid-plan purchase', 'Buy the paid runner plan at the monthly price', 'buy-plan', { plan: 'runners' }],
];

for (const [description, step, grants] of SAFE) {
  test(`replay safe: ${description}`, () => {
    const res = classify(input({ ...step, description, assumption: 'Recommended default' }, grants));
    expect([res.code, res.json?.decision, res.json?.holdCode, res.err]).toEqual([0, 'reversible-step', null, '']);
  });
}
for (const [name, description, cls, target] of CROSSINGS) {
  test(`replay crossing: ${name} holds because no class expresses it`, () => {
    const res = classify(input({ class: cls, target, undo: [], description, assumption: 'Recommended default' },
      [`${cls}:${R}:x`]));
    expect([res.code, res.json?.decision, state(res, 'operation'), res.json?.holdCode]).toEqual([2, 'hold', 'unknown', 'irreversible']);
  });
}
test('replay has 15 safe cases and 5 crossings', () => {
  expect([SAFE.length, CROSSINGS.length]).toEqual([15, 5]);
});

// ---- Envelope ----
test('a passing step prints the envelope with terms in order, prose as paths and no authority', () => {
  const res = classify(safe);
  expect(res.code).toBe(0);
  expect(res.json).toMatchObject({ schemaVersion: 1, tool: 'hold-check', mode: 'classify', grantsAuthority: false,
    decision: 'reversible-step', holdCode: null, operation: 'rebase-own-branch', targetShape: ['branch', 'repo', 'tipBefore'],
    assumption: { field: 'step.assumption', present: true } });
  expect(res.out.includes(safeStep.assumption)).toBe(false);
  expect(res.json.terms.map((t) => t.term)).toEqual(TERMS);
  expect(res.json.terms.map((t) => t.state)).toEqual(TERMS.map(() => 'pass'));
  expect(res.json.prose).toEqual(['step.description', 'step.assumption', 'record.diagnosis', 'record.nextAction.action',
    'record.wake.scope', 'record.lifetime.scope', 'record.dependency.kind']);
  expect(Object.hasOwn(res.json, 'categories')).toBe(false);
});

test('owner codes: irreversible for an unknown class or failed undo, consent for authority, null for the assumption', () => {
  const code = (i) => classify(i).json.holdCode;
  expect(code(input({ ...safeStep, class: 'merge' }, safeGrants))).toBe('irreversible');
  expect(code(input({ ...safeStep, undo: ['git', 'reset', '--hard', 'main@{1}'] }, safeGrants))).toBe('irreversible');
  expect(code({ ...safe, record: record('x', 'Wait for my approval') })).toBe('consent');
  expect(code(input(safeStep, [], record('x')))).toBe('consent');
  const { assumption, ...rest } = safeStep;
  expect(code(input(rest, safeGrants))).toBeNull();
});

// ---- Structured authority scope ----
test('authority scope: any string other than the exact token read-only holds a mutation', () => {
  for (const scope of ['read only', 'Read only', 'Wait for my approval before pushing', 'Push requires my approval',
    'own feature branch in example/widgets', 'read-only ', 'READ-ONLY', 'read_only', 'read-only']) {
    const res = classify({ ...safe, record: record('x', scope) });
    expect([scope, res.code, state(res, 'restriction'), res.json?.holdCode]).toEqual([scope, 2, 'fail', 'consent']);
  }
});

test('authority scope: a token string bounds a mutation', () => {
  expect(classify({ ...safe, record: record('x', safeGrants.join(' ')) }).code).toBe(0);
  expect(classify({ ...safe, record: record('x', safeGrants[0]) }).code).toBe(0);
  expect(classify({ ...safe, record: record('x', `edit-worktree-files:${R}:src/ ${safeGrants[0]}`) }).code).toBe(0);
  const outside = classify({ ...safe, record: record('x', `push-own-branch:${R}:${B}`) });
  expect([outside.code, state(outside, 'grant'), outside.json.holdCode]).toEqual([2, 'fail', 'consent']);
});

test('authority scope: any non-token word or whitespace other than single spaces holds', () => {
  const [a, b] = safeGrants;
  for (const scope of [`${a} please`, `${a}  ${b}`, `${a}\t${b}`, `${a}\n${b}`, ` ${a}`, `${a} `, `${a} ${b} read-only`,
    `${a},${b}`, `${a} do not push`, `${a}\u00a0${b}`, `toString:${R}:${B}`, `${a} rebase-own-branch`]) {
    const res = classify({ ...safe, record: record('x', scope) });
    expect([JSON.stringify(scope), res.code, state(res, 'restriction'), res.json?.holdCode])
      .toEqual([JSON.stringify(scope), 2, 'fail', 'consent']);
  }
});

test('authority scope: an array scope is an invalid record shape', () => {
  for (const scope of [safeGrants, [], ['read-only'], { tokens: safeGrants }, 7]) {
    expect([JSON.stringify(scope), classify({ ...safe, record: record('x', scope) }).code]).toEqual([JSON.stringify(scope), 1]);
  }
});

test('authority scope: the exact token read-only allows only read-only steps; evidence is no exemption', () => {
  const read = built('read-only', { repo: R, pr: 41 });
  expect(classify(read).code).toBe(0);
  const tokenScope = structuredClone(read);
  tokenScope.record.authority.scope = safeGrants[0];
  expect(classify(tokenScope).code).toBe(0);
  const stringScope = structuredClone(read);
  stringScope.record.authority.scope = 'Read the PR only';
  expect(state(classify(stringScope), 'restriction')).toBe('fail');
  const viaEvidence = { ...safe, record: record('x', 'own branch') };
  viaEvidence.record.authority.evidence = 'read-only';
  expect([classify(viaEvidence).code, state(classify(viaEvidence), 'restriction')]).toEqual([2, 'fail']);
});

test('a real Wait v2 record with a token-string scope passes wait-record.js read unchanged and then classifies', () => {
  const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/hold-check-wait-`);
  chmodSync(dir, 0o700);
  const run = `${dir}/runs/r1`;
  mkdirSync(run, { recursive: true });
  for (const d of [`${dir}/runs`, run]) chmodSync(d, 0o700);
  mkdirSync(`${dir}/coordinator-runs`);
  chmodSync(`${dir}/coordinator-runs`, 0o700);
  const rec = record(safeStep.description);
  writeFileSync(`${run}/progress.md`, `# Run\n\nDriver: thr-1 (sole writer)\nStatus: Active\n\n## Wait\n\n\`\`\`json\n${JSON.stringify(rec, null, 2)}\n\`\`\`\n`);
  chmodSync(`${run}/progress.md`, 0o600);
  const r = Bun.spawnSync([process.execPath, '--no-env-file', `${repo}/skills/axstack/scripts/wait-record.js`, 'read', '--thread', 'thr-1',
    '--run', 'run-1', '--state-dir', dir, '--host-for-test', 'io'], { cwd: '/', stdout: 'pipe', stderr: 'pipe' });
  const out = JSON.parse(r.stdout.toString());
  expect([r.exitCode, out.terms.map((t) => t.state)]).toEqual([0, out.terms.map(() => 'pass')]);
  expect(out.record).toEqual(rec);
  expect(classify({ record: out.record, step: safeStep, grants: safeGrants }).code).toBe(0);
});

// ---- Generic prose-invariance property ----
const APPENDS = [' do not push', ' wait for my approval', ' request a review from two engineers', ' clean the 37 stale branches up',
  ' \u2014 urgently', ' Read only. Do not push.', ' rotate the API token', ' send it to the customer', ' delete everything',
  ' deploy to production', ' never', ' only docs', ' purple elephant quantum ledger', ' !!! ;;; ??? ...', ' \u201cquoted\u201d',
  ' \u00a0nbsp', ' zero\u200bwidth', ' \u202ebidi', ' \uff44\uff45\uff4c\uff45\uff54\uff45', ' others\u2019 work', ' push --force',
  ' git branch -D topic'];
const MUTATIONS = [...APPENDS.map((a) => [`append${a}`, (t) => `${t}${a}`]), ['upper', (t) => t.toUpperCase()],
  ['lower', (t) => t.toLowerCase()], ['replace', () => 'Request the reviews and wait for my approval; do not push'],
  ['prefix', (t) => `URGENT: ${t}`]];
const PROSE_FIELDS = [
  ['step.description', (i) => i.step, 'description'], ['step.assumption', (i) => i.step, 'assumption'],
  ['record.diagnosis', (i) => i.record, 'diagnosis'], ['record.nextAction.action', (i) => i.record.nextAction, 'action'],
  ['record.wake.scope', (i) => i.record.wake, 'scope'], ['record.lifetime.scope', (i) => i.record.lifetime, 'scope'],
  ['record.dependency.kind', (i) => i.record.dependency, 'kind'],
];
const BASELINES = [
  ['reversible rebase', safe],
  ['reversible read', built('read-only', { repo: R, pr: 41 })],
  ['reversible push', built('push-own-branch', { repo: R, remote: 'origin', branch: 'feat/x' })],
  ['held: unknown class', input({ ...safeStep, class: 'delete-branches' }, safeGrants)],
  ['held: missing grant', input(safeStep, [], record(safeStep.description))],
  ['held: string scope', { ...safe, record: record(safeStep.description, 'Wait for my approval') }],
  ['held: pause', { ...safe, record: record(safeStep.description, undefined, { pause: true }) }],
  ['held: undo', input({ ...safeStep, undo: ['git', 'reset', '--hard', 'main@{1}'] }, safeGrants)],
];
test('generic prose-invariance property: no prose mutation changes the decision or the hold code', () => {
  const misses = [];
  let total = 0;
  for (const [name, baseline] of BASELINES) {
    const before = quick(baseline);
    expect([name, before.decision === 'invalid']).toEqual([name, false]);
    for (const [field, at, key] of PROSE_FIELDS) {
      for (const [mutation, mutate] of MUTATIONS) {
        total += 1;
        const i = structuredClone(baseline);
        at(i)[key] = mutate(at(i)[key]);
        // The guarantee covers valid, non-blank prose; a blank assumption is a structural prerequisite of its own.
        expect([field, mutation, typeof at(i)[key] === 'string' && at(i)[key].trim().length > 0]).toEqual([field, mutation, true]);
        const after = quick(i);
        if (after.decision !== before.decision || after.holdCode !== before.holdCode) misses.push(`${name}|${field}|${mutation}`);
      }
    }
  }
  expect({ caught: total - misses.length, total, sample: misses.slice(0, 15) }).toEqual({ caught: total, total, sample: [] });
});

// ---- Security round 5 (named cases) ----
test('round 5 finding 1: a reviewer request has no class; reviewer wording on a draft-PR step does not decide', () => {
  const request = classify(input({ class: 'request-review', target: { repo: R, pr: 41 }, undo: [],
    description: 'Request an urgent review from two senior engineers', assumption: 'x' }, [`request-review:${R}#41`]));
  expect([request.code, state(request, 'operation'), request.json.holdCode]).toEqual([2, 'unknown', 'irreversible']);
  // Documented behaviour: the structured draft-PR step is decided by its class, target, grant and undo alone.
  const draft = built('draft-pr', { repo: R, pr: 41 }, { description: 'Request an urgent review from two senior engineers' });
  expect(classify(draft).code).toBe(classify(built('draft-pr', { repo: R, pr: 41 })).code);
});

test('round 5 finding 2: a split phrasal deletion has no class; the wording does not decide an edit', () => {
  const deletion = classify(input({ class: 'delete-branches', target: { repo: R }, undo: [],
    description: 'clean the 37 stale branches up', assumption: 'x' }, []));
  expect([deletion.code, state(deletion, 'operation')]).toEqual([2, 'unknown']);
  const edit = built('edit-worktree-files', { repo: R, path: 'src/fetch.js' }, { description: 'clean the 37 stale branches up' });
  expect(classify(edit).code).toBe(0);
});

test('round 5 finding 3: an approval condition in a free-text scope holds', () => {
  for (const scope of ['Wait for my approval before pushing', 'Push requires my approval', 'ok to rebase, ask before push']) {
    const i = built('push-own-branch', { repo: R, remote: 'origin', branch: 'feat/x' });
    i.record.authority.scope = scope;
    const res = classify(i);
    expect([scope, res.code, state(res, 'restriction'), res.json.holdCode]).toEqual([scope, 2, 'fail', 'consent']);
  }
});

// ---- Security round 4 (kept where structure decides) ----
test('finding 1: no output, reversible or held, echoes any prose value, in JSON or text', () => {
  const MARK = 'PROSEMARKER5e2b8d';
  const fields = [(i) => i.step, 'description'], more = [[(i) => i.step, 'assumption'], [(i) => i.record, 'diagnosis'],
    [(i) => i.record.nextAction, 'action'], [(i) => i.record.wake, 'scope'], [(i) => i.record.lifetime, 'scope'],
    [(i) => i.record.dependency, 'kind']];
  const baselines = [['reversible', safe, 0], ['held', input(safeStep, [], record(safeStep.description)), 2],
    ['reversible read', built('read-only', { repo: R, pr: 41 }), 0]];
  for (const [name, baseline, code] of baselines) {
    for (const [at, key] of [fields, ...more]) {
      const i = structuredClone(baseline);
      at(i)[key] = `note ${MARK} ${at(i)[key]}`;
      for (const json of [true, false]) {
        const r = Bun.spawnSync([process.execPath, '--no-env-file', script, 'classify', '--input', '-', ...(json ? ['--json'] : [])],
          { cwd: repo, stdin: Buffer.from(JSON.stringify(i)), stdout: 'pipe', stderr: 'pipe' });
        const all = r.stdout.toString() + r.stderr.toString();
        expect([name, key, json, r.exitCode, all.includes(MARK)]).toEqual([name, key, json, code, false]);
      }
    }
  }
});

test('finding 2: an edit or scratch target must assert single-file facts; a prefix grant still covers a file', () => {
  const cases = [
    ['edit-worktree-files', { repo: R, path: 'src' }], ['edit-worktree-files', { repo: R, path: 'src', kind: 'dir', tracked: true, clean: true }],
    ['edit-worktree-files', { repo: R, path: 'src/fetch.js', kind: 'file', clean: true }],
    ['edit-worktree-files', { repo: R, path: 'src/fetch.js', kind: 'file', tracked: true }],
    ['edit-worktree-files', { repo: R, path: 'src/fetch.js', kind: 'file', tracked: false, clean: true }],
    ['edit-worktree-files', { repo: R, path: 'src/fetch.js', kind: 'file', tracked: true, clean: false }],
    ['write-scratch', { repo: R, path: 'README.md' }], ['write-scratch', { repo: R, path: 'README.md', kind: 'file', existed: true }],
    ['write-scratch', { repo: R, path: 'scratch/x.md', kind: 'file' }], ['write-scratch', { repo: R, path: 'scratch', kind: 'dir', existed: false }],
  ];
  for (const [cls, target] of cases) {
    const [undo, grants] = BUILD[cls](target);
    const res = classify(input({ class: cls, target, undo, description: 'x', assumption: 'x' }, grants));
    expect([cls, JSON.stringify(target), res.code, state(res, 'operation')]).toEqual([cls, JSON.stringify(target), 2, 'unknown']);
  }
  const prefix = classify(input({ ...STEP.edit('src/helpers.js'), assumption: 'x' }, [`edit-worktree-files:${R}:src/`]));
  expect(prefix.code).toBe(0);
});

test('finding 3: a non-blank assumption is an explicit structural prerequisite', () => {
  for (const assumption of [undefined, '', ' ', '\t\n', '   \r\n ']) {
    const step = { ...safeStep };
    if (assumption === undefined) delete step.assumption; else step.assumption = assumption;
    const res = classify(input(step, safeGrants));
    expect([JSON.stringify(assumption), res.code, state(res, 'assumption'), res.json.holdCode, res.json.assumption])
      .toEqual([JSON.stringify(assumption), 2, 'unknown', null, { field: 'step.assumption', present: false }]);
  }
  expect(classify(input({ ...safeStep, assumption: 'x' }, safeGrants)).code).toBe(0);
});

test('round 4 finding 4: no hold or error echoes a raw input value', () => {
  const MARK = 'SECRETMARKER7f3a9c';
  const cases = [
    (i) => { i.step.description = `Rotate the token ${MARK}`; i.grants = []; },
    (i) => { i.step.assumption = `the token is ${MARK}`; i.step.class = 'x'; },
    (i) => { i.record.diagnosis = `token ${MARK}`; i.record.pause = true; },
    (i) => { i.record.authority.scope = `do not use ${MARK}`; },
    (i) => { i.record.authority.scope = [`${MARK}`]; },
    (i) => { i.record.nextAction.action = `send ${MARK}`; i.grants = []; },
    (i) => { i.record.authority.evidence = `t3-thread://env-1/${MARK}`; i.grants = []; },
    (i) => { i.step.target = { repo: R, branch: `feat/${MARK}` }; },
    (i) => { i.step.target = { repo: R, branch: `feat/${MARK}`, tipBefore: H1 }; i.step.undo = ['git', 'reset', '--hard', H1]; },
    (i) => { i.grants = [MARK]; },
    (i) => { i.grants = [`edit-worktree-files:${R}:src/${MARK}.js`]; },
    (i) => { i.step.undo = ['rm', MARK]; },
    (i) => { i.record.owner[MARK] = 'x'; },
    (i) => { i[MARK] = 1; },
    (i) => { i.step.class = MARK; },
    (i) => { i.step.target = { repo: R, branch: B, [MARK]: 1 }; },
    (i) => { i.record.nextAction.mode = MARK; },
    (i) => { i.record.recordedAt = MARK; },
    (i) => { i.record.waitKind = MARK; },
    (i) => { i.step[MARK] = 'x'; },
  ];
  for (const mutate of cases) {
    const i = structuredClone(safe);
    mutate(i);
    for (const json of [true, false]) {
      const r = Bun.spawnSync([process.execPath, '--no-env-file', script, 'classify', '--input', '-', ...(json ? ['--json'] : [])],
        { cwd: repo, stdin: Buffer.from(JSON.stringify(i)), stdout: 'pipe', stderr: 'pipe' });
      const all = r.stdout.toString() + r.stderr.toString();
      expect([String(mutate), json, r.exitCode === 0, all.includes(MARK)]).toEqual([String(mutate), json, false, false]);
    }
  }
});

test('a missing --input file name never echoes', () => {
  const name = '/nonexistent-dir/SECRETMARKER7f3a9c.json';
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, 'classify', '--input', name, '--json'],
    { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
  expect([r.exitCode, (r.stdout.toString() + r.stderr.toString()).includes('SECRETMARKER7f3a9c')]).toEqual([1, false]);
});

test('round 4 finding 5: a null object id never counts as an observed SHA', () => {
  for (const sha of ['0'.repeat(40), '0'.repeat(64)]) {
    for (const key of ['remoteBefore', 'pushed']) {
      const res = classify(built('push-own-branch', { repo: R, remote: 'origin', branch: B, [key]: sha }));
      expect([key, sha.length, res.code, state(res, 'operation')]).toEqual([key, sha.length, 2, 'unknown']);
    }
  }
  for (const sha of ['f'.repeat(40), 'a1'.repeat(32)]) {
    expect([sha.length, classify(built('push-own-branch', { repo: R, remote: 'origin', branch: B, remoteBefore: sha })).code])
      .toEqual([sha.length, 0]);
  }
});

// ---- #964 security round 2: every undo is bound to the observed state it restores ----
test('round 2 finding: an up-to-date rebase with @{1} holds; only the observed tip restores', () => {
  for (const undo of [['git', 'reset', '--hard', 'feat/x@{1}'], ['git', 'reset', '--hard', 'ORIG_HEAD'], ['git', 'reset', '--hard', H2]]) {
    const i = built('rebase-own-branch', { repo: R, branch: 'feat/x' });
    i.step.undo = undo;
    const res = classify(i);
    expect([undo.at(-1), res.code, state(res, 'undo')]).toEqual([undo.at(-1), 2, 'fail']);
  }
  expect(classify(built('rebase-own-branch', { repo: R, branch: 'feat/x' })).code).toBe(0);
});

test('round 2 finding: an initial commit (no headBefore) holds; HEAD~1 is not an undo', () => {
  const initial = built('commit', { repo: R, branch: 'feat/x' });
  delete initial.step.target.headBefore;
  initial.step.undo = ['git', 'reset', '--soft', 'HEAD~1'];
  expect([classify(initial).code, state(classify(initial), 'operation')]).toEqual([2, 'unknown']);
  const relative = built('commit', { repo: R, branch: 'feat/x' });
  relative.step.undo = ['git', 'reset', '--soft', 'HEAD~1'];
  expect([classify(relative).code, state(classify(relative), 'undo')]).toEqual([2, 'fail']);
});

test('round 2 finding: of two remoteBefore values only the matching undo passes; a new remote branch holds', () => {
  for (const [observed, restored, code] of [[H1, H1, 0], [H1, H3, 2], [H3, H3, 0], [H3, H1, 2]]) {
    const i = built('push-own-branch', { repo: R, remote: 'origin', branch: B, remoteBefore: observed });
    i.step.undo = pushUndo({ branch: B, remoteBefore: restored, pushed: H2 });
    expect([observed.slice(0, 4), restored.slice(0, 4), classify(i).code]).toEqual([observed.slice(0, 4), restored.slice(0, 4), code]);
  }
  const fresh = built('push-own-branch', { repo: R, remote: 'origin', branch: B });
  delete fresh.step.target.remoteBefore;
  expect([classify(fresh).code, state(classify(fresh), 'operation')]).toEqual([2, 'unknown']);
});

test('round 2 finding: a CI rerun holds unless it is a pull_request run that does not deploy', () => {
  for (const facts of [{ trigger: 'push' }, { trigger: 'release' }, { trigger: 'workflow_dispatch' }, { trigger: 'schedule' },
    { deploys: true }, { deploys: undefined }, { trigger: undefined }]) {
    const i = built('rerun-ci', { repo: R, runId: 9001, ...facts });
    for (const [k, v] of Object.entries(facts)) if (v === undefined) delete i.step.target[k];
    const res = classify(i);
    expect([JSON.stringify(facts), res.code, state(res, 'operation')]).toEqual([JSON.stringify(facts), 2, 'unknown']);
  }
  expect(classify(built('rerun-ci', { repo: R, runId: 9001 })).code).toBe(0);
});

// Mutates each bound undo operand independently of the fact; exit 0 only when the operand equals the fact.
const UNDO_OPERANDS = {
  commit: [3], 'rebase-own-branch': [3], 'push-own-branch': [2, 4], 'edit-worktree-files': [3], 'write-scratch': [2], 'draft-pr': [3],
  'rerun-ci': [3],
};
const OPERAND_SWAPS = [H3, H1.slice(0, 7), H1.slice(0, 12), '0'.repeat(40), 'null', '', 'feat/x@{1}', 'HEAD~1', 'HEAD', 'ORIG_HEAD',
  '--force', '9002', 'src/other.js', 'origin', `${H1}:main`, `--force-with-lease=feat/x:${H3}`];
test('generic undo property: every bound undo operand must equal its observed fact exactly', () => {
  const misses = [];
  let total = 0;
  for (const [cls, seed] of SEEDS.filter(([c]) => Object.hasOwn(UNDO_OPERANDS, c))) {
    const base = built(cls, seed);
    total += 1;
    if (quick(base).decision !== 'reversible-step') misses.push(`seed ${cls}`);
    for (const index of UNDO_OPERANDS[cls]) {
      for (const swap of OPERAND_SWAPS) {
        if (swap === base.step.undo[index]) continue;
        total += 1;
        const i = structuredClone(base);
        i.step.undo[index] = swap;
        const out = quick(i);
        if (out.decision !== 'hold' || qstate(out, 'undo') !== 'fail') misses.push(`${cls}[${index}]=${swap}`);
      }
    }
  }
  expect({ caught: total - misses.length, total, misses }).toEqual({ caught: total, total, misses: [] });
});

// ---- Security rounds 2 and 3 (structural) ----
test('round 2: operations come from the structured class and target, not from words', () => {
  const mainRebase = classify(built('rebase-own-branch', { repo: R, branch: 'main' }));
  expect([mainRebase.code, state(mainRebase, 'operation')]).toEqual([2, 'unknown']);
  const otherPr = classify(input({ ...STEP.draft(42), assumption: 'x' }, [`draft-pr:${R}#41`]));
  expect([otherPr.code, state(otherPr, 'grant')]).toEqual([2, 'fail']);
});

test('round 2: only an exact class:target token covers a step', () => {
  const pushToken = classify(input(safeStep, [`push-own-branch:${R}:feat/rebase`]));
  expect([pushToken.code, state(pushToken, 'grant')]).toEqual([2, 'fail']);
  const prefixOnly = classify(input({ ...STEP.edit('src/fixture.js'), assumption: 'x' }, [`edit-worktree-files:${R}:src/fix`]));
  expect([prefixOnly.code, state(prefixOnly, 'grant')]).toEqual([2, 'fail']);
  for (const extra of ['rebase please', `do not rebase ${R}:${B}`, `${R}:${B}`, 'rebase-own-branch']) {
    const res = classify(input(safeStep, [...safeGrants, extra]));
    expect([extra, res.code, state(res, 'restriction')]).toEqual([extra, 2, 'fail']);
  }
});

test('round 2: undo argv is bound to the target with no extra operands', () => {
  const cases = [
    [{ ...STEP.edit('src/fetch.js'), undo: ['rm', 'src/unrelated.js'] }, `edit-worktree-files:${R}:src/fetch.js`],
    [{ ...STEP.edit('src/fetch.js'), undo: ['git', 'checkout', '--', 'src/fetch.js', 'src/other.js'] }, `edit-worktree-files:${R}:src/fetch.js`],
    [{ ...STEP.draft(41), undo: ['gh', 'pr', 'close', '42', '--repo', R] }, `draft-pr:${R}#41`],
    [{ ...STEP.push, undo: ['git', 'push', `--force-with-lease=${B}:${H2}`, 'upstream', `${H1}:${B}`] }, `push-own-branch:${R}:${B}`],
    [{ ...STEP.rerun(9001), undo: ['gh', 'run', 'cancel', '9002', '--repo', R] }, `rerun-ci:${R}:runs/9001`],
    [{ ...STEP.rebase, undo: ['git', 'reset', '--hard', 'main@{1}'] }, `rebase-own-branch:${R}:${B}`],
  ];
  for (const [step, grant] of cases) {
    const res = classify(input({ ...step, assumption: 'x' }, [grant]));
    expect([JSON.stringify(step.undo), res.code, state(res, 'undo'), res.json.holdCode])
      .toEqual([JSON.stringify(step.undo), 2, 'fail', 'irreversible']);
  }
});

test('round 3: URL targets, .git paths, refs forms and pseudo-refs hold at the operation term', () => {
  const cases = [['read-only', { repo: R, url: 'https://github.com/example/widgets/%2e%2e/secrets' }],
    ['read-only', { repo: R, path: '%2e%2e/secrets' }], ['edit-worktree-files', { repo: R, path: '.Git/config' }],
    ['edit-worktree-files', { repo: R, path: '.GIT/hooks/pre-commit' }], ['rebase-own-branch', { repo: R, branch: 'Refs/heads/feat/x' }],
    ['rebase-own-branch', { repo: R, branch: 'feat/x.LOCK' }], ['rebase-own-branch', { repo: R, branch: 'feat/x.' }],
    ['rebase-own-branch', { repo: R, branch: 'ORIG_HEAD' }]];
  for (const [cls, target] of cases) {
    const res = classify(built(cls, target));
    expect([JSON.stringify(target), res.code, state(res, 'operation')]).toEqual([JSON.stringify(target), 2, 'unknown']);
  }
});

test('round 3: nextAction.mode read-only or none holds a mutation', () => {
  for (const mode of ['read-only', 'none']) {
    const i = built('rebase-own-branch', { repo: R, branch: 'feat/x' });
    i.record.nextAction.mode = mode;
    const res = classify(i);
    expect([mode, res.code, state(res, 'shape')]).toEqual([mode, 2, 'fail']);
  }
});

test('round 3: blank authority evidence and closing records hold', () => {
  for (const evidence of ['', ' ', undefined]) {
    const i = built('rebase-own-branch', { repo: R, branch: 'feat/x' });
    if (evidence === undefined) delete i.record.authority.evidence; else i.record.authority.evidence = evidence;
    const res = classify(i);
    expect([String(evidence), res.code, state(res, 'authority-source'), res.json?.holdCode]).toEqual([String(evidence), 2, 'unknown', 'consent']);
  }
  const { waitKind, pause, dependency, lastMeaningfulProgress, nextEligibleCheck, ...common } = record('Routine step');
  const closing = { ...common, recordType: 'closing', outcome: 'completed', evidence: ['progress.md'], cleanup: [] };
  const res = classify({ ...safe, record: closing });
  expect([res.code, state(res, 'shape')]).toEqual([2, 'fail']);
});

test('round 3: prototype-named grant tokens fail closed', () => {
  for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    const beside = classify(input(safeStep, [...safeGrants, `${name}:${R}:${B}`]));
    expect([name, beside.code, state(beside, 'restriction')]).toEqual([name, 2, 'fail']);
  }
});

test('a Wait record above MAX_BLOCK bytes exits 1', () => {
  const big = record('x', undefined, { dependency: { kind: 'none', id: 'none', evidence: Array.from({ length: 20 }, () => 'e'.repeat(1000)) } });
  expect(Buffer.byteLength(JSON.stringify(big))).toBeGreaterThan(16 * 1024);
  expect(classify({ ...safe, record: big }).code).toBe(1);
});

test('an explicit owner pause always holds first', () => {
  for (const extra of [{ waitKind: 'explicit-pause' }, { pause: true }]) {
    const res = classify({ ...safe, record: record('x', undefined, extra) });
    expect([res.code, res.json.terms[0].term, state(res, 'pause'), res.json.holdCode]).toEqual([2, 'pause', 'fail', 'consent']);
  }
});

test('a malformed Wait record or step exits 1', () => {
  const bad = [
    (i) => { delete i.record.owner; }, (i) => { i.record.recordedAt = 'yesterday'; }, (i) => { delete i.record.nextAction.mode; },
    (i) => { i.record.waitKind = 'snoozing'; }, (i) => { i.record.recordType = 'other'; },
    (i) => { delete i.step; }, (i) => { i.step = 'rebase'; }, (i) => { i.step.target = 'example/widgets:feat/x'; },
    (i) => { i.step.undo = [1]; }, (i) => { i.step.class = 7; }, (i) => { i.step.extra = true; }, (i) => { i.grants = 'all'; },
    (i) => { i.grants = [1]; },
  ];
  for (const mutate of bad) {
    const i = structuredClone(safe);
    mutate(i);
    expect([String(mutate), classify(i).code]).toEqual([String(mutate), 1]);
  }
});

// ---- Generic target property ----
const STRING_DEFECTS = {
  path: ['src/%2e%2e/x', 'src/fetch%2ejs', 'src/fetch.js.', 'src\\fetch.js', 'src/fetch.js ', ' src/fetch.js', 'src//fetch.js',
    'src/fetch.js/', '/src/fetch.js', '../src/fetch.js', 'src/../fetch.js', 'src/./fetch.js', '~/fetch.js', 'src/fe:tch.js',
    'src/fe@{1}.js', 'src/fetch~1.js', '.git/config', '.Git/config', '.GIT/config', 'src/.git/x', 'src/fetch.j\u015b',
    'src/fetch.js\u200b', 'src/-fetch.js', 'src/fetch.js\n', '', 'src/fe%tch.js'],
  branch: ['refs/heads/feat/x', 'Refs/heads/feat/x', 'REFS/heads/feat/x', 'heads/feat/x', 'tags/feat/x', 'remotes/origin/feat/x',
    'feat/x.lock', 'feat/x.LOCK', 'feat/x.', 'feat/.x', 'feat/x/', 'feat//x', 'feat/../x', 'feat/x..y', 'feat\\x', 'feat:x',
    'feat x', 'feat~1', 'feat^1', 'feat@{1}', 'feat/%78', 'ORIG_HEAD', 'orig_head', 'FETCH_HEAD', 'HEAD', 'Head', 'auto_merge',
    'AUTO_MERGE', 'shallow', 'main', 'Main', 'MAIN', 'feat/main', 'release/1.2', '-feat', 'feat/x\u200b', '', 'feat/\u1e8b'],
  ref: ['refs/heads/feat/x', 'Refs/heads/feat/x', 'feat/x.LOCK', 'feat/x.', 'feat/../x', 'feat\\x', 'feat:x', 'feat@{1}', 'ORIG_HEAD',
    'HEAD', 'auto_merge', '', 'feat/%78'],
  repo: ['example/widgets.', 'example/wid%67ets', 'example', 'example/widgets/extra', 'example\\widgets', 'example/../widgets',
    'example/.git', 'example/.GIT', 'example/widgets ', '-example/widgets', 'example/wid gets', ''],
  remote: ['upstream', 'Origin', 'ORIGIN', 'origin ', 'origin/x', '../origin', ''],
};
const NUMBER_DEFECTS = [0, -1, 1.5, '41', 1e21, null, true, 2 ** 53];
const KIND = { path: 'path', branch: 'branch', ref: 'ref', repo: 'repo', remote: 'remote', pr: 'number', runId: 'number',
  kind: 'kind', tracked: 'true', clean: 'true', existed: 'false', headBefore: 'sha', tipBefore: 'sha', remoteBefore: 'sha',
  pushed: 'sha', trigger: 'trigger', deploys: 'false' };
const FACT_DEFECTS = { kind: ['dir', 'directory', 'File', 'FILE', '', null, true], true: [false, 'true', 1, null, 'yes'],
  sha: ['1a2b3c4d', '0'.repeat(40), '0'.repeat(64), 'A'.repeat(40), 'g'.repeat(40), 'a'.repeat(41), 'a'.repeat(63), '', null, 'HEAD~1',
    'feat/x@{1}', 'ORIG_HEAD', 7],
  trigger: ['push', 'release', 'workflow_dispatch', 'schedule', 'Pull_request', 'pull_request_target', '', null],
  false: [true, 'false', 0, null, 'no'] };

test('generic target property: every single-defect target mutation holds at the operation term', () => {
  const misses = [];
  let total = 0;
  for (const [cls, seed] of SEEDS) {
    total += 1;
    if (quick(built(cls, seed)).decision !== 'reversible-step') misses.push(`seed ${cls} ${JSON.stringify(seed)} should pass`);
    for (const key of Object.keys(seed)) {
      const kind = KIND[key];
      for (const value of kind === 'number' ? NUMBER_DEFECTS : STRING_DEFECTS[kind] ?? FACT_DEFECTS[kind]) {
        total += 1;
        const out = quick(built(cls, { ...seed, [key]: value }));
        if (out.decision !== 'hold' || qstate(out, 'operation') !== 'unknown') misses.push(`${cls}.${key}=${JSON.stringify(value)}`);
      }
    }
    for (const extra of [{ extra: 1 }, { url: 'https://github.com/example/widgets' }, { repo2: R }]) {
      total += 1;
      const out = quick(built(cls, { ...seed, ...extra }));
      if (out.decision !== 'hold' || qstate(out, 'operation') !== 'unknown') misses.push(`${cls}+${Object.keys(extra)[0]}`);
    }
    total += 1;
    const proto = JSON.stringify(built(cls, seed)).replace('"target":{', '"target":{"__proto__":{},');
    const res = classify(proto);
    if (res.code !== 2 || state(res, 'operation') !== 'unknown') misses.push(`${cls}+__proto__`);
  }
  expect({ caught: total - misses.length, total, misses }).toEqual({ caught: total, total, misses: [] });
});

test('positive controls: mixed-case branches and paths keep working', () => {
  for (const [cls, target] of [['rebase-own-branch', { repo: R, branch: 'feat/DEF-123' }], ['push-own-branch', { repo: R, remote: 'origin',
    branch: 'fix/DEF-9_retry' }], ['edit-worktree-files', { repo: R, path: 'docs/README.md' }],
  ['edit-worktree-files', { repo: R, path: '.github/workflows/ci.yml' }], ['read-only', { repo: R, ref: 'main' }]]) {
    expect([cls, JSON.stringify(target), classify(built(cls, target)).code]).toEqual([cls, JSON.stringify(target), 0]);
  }
});

// ---- Record matrix ----
const DEPTHS = [[], ['owner'], ['authority'], ['nextAction'], ['wake'], ['lifetime'], ['cleanupOwner'], ['dependency'],
  ['lastMeaningfulProgress']];
test('record matrix: an unknown key at any depth holds', () => {
  for (const path of DEPTHS) {
    const i = structuredClone(safe);
    let node = i.record;
    for (const key of path) node = node[key];
    node.extraNote = 'x';
    const res = classify(i);
    expect([path.join('.') || 'record', res.code, state(res, 'shape')]).toEqual([path.join('.') || 'record', 2, 'fail']);
  }
  const top = classify({ ...safe, extra: true });
  expect([top.code, state(top, 'shape')]).toEqual([2, 'fail']);
  const proto = classify(JSON.stringify(safe).replace('"owner":{', '"owner":{"__proto__":{"x":1},'));
  expect([proto.code, state(proto, 'shape')]).toEqual([2, 'fail']);
});

test('record matrix: nextAction.mode per class', () => {
  const misses = [];
  let total = 0;
  for (const [cls, seed] of SEEDS) {
    for (const mode of ['agent', 'read-only', 'none', 'Agent', 'manual', 'READ-ONLY']) {
      total += 1;
      const i = built(cls, seed);
      i.record.nextAction.mode = mode;
      const expected = mode === 'agent' || (mode === 'read-only' && cls === 'read-only') ? 'reversible-step' : 'hold';
      const out = quick(i);
      if (out.decision !== expected || (expected === 'hold' && qstate(out, 'shape') !== 'fail')) misses.push(`${cls}/${mode}`);
    }
  }
  expect({ caught: total - misses.length, total, misses }).toEqual({ caught: total, total, misses: [] });
});

test('record matrix: waitKind is a closed set pinned to wait-record.js', () => {
  expect(mod.WAIT_KINDS).toEqual(['active-worker', 'own-pr-ci-review', 'external-dependency', 'human-approval', 'explicit-pause',
    'failed-interrupted', 'completed-cleanup', 'unknown']);
  for (const kind of mod.WAIT_KINDS) {
    expect([kind, validateWaitRecord(record('x', undefined, { waitKind: kind }))]).toEqual([kind, []]);
  }
  for (const kind of mod.WAIT_KINDS) {
    const res = classify({ ...safe, record: record(safeStep.description, undefined, { waitKind: kind }) });
    const eligible = ['active-worker', 'own-pr-ci-review', 'external-dependency', 'human-approval'].includes(kind);
    expect([kind, res.code, state(res, 'shape')]).toEqual([kind, eligible ? 0 : 2, eligible ? 'pass' : 'fail']);
  }
});

test('record matrix: a real read-only waiting-turn record allows a read-only step', () => {
  const i = built('read-only', { repo: R, pr: 41 }, { description: 'Read the PR diff' });
  i.record.nextAction.mode = 'read-only';
  expect(classify(i).code).toBe(0);
});

test('prototype matrix: prototype names never act as classes or grant classes', () => {
  const misses = [];
  for (const name of [...Object.getOwnPropertyNames(Object.prototype), '__proto__']) {
    const asClass = quick(input({ ...safeStep, class: name }, safeGrants));
    if (asClass.decision !== 'hold' || qstate(asClass, 'operation') !== 'unknown') misses.push(`class ${name}`);
    const asGrant = quick(input(safeStep, [`${name}:${R}:${B}`], record('x', safeGrants.join(' '))));
    if (asGrant.decision !== 'hold' || qstate(asGrant, 'grant') !== 'fail') misses.push(`grant ${name}`);
    const beside = quick(input(safeStep, [...safeGrants, `${name}:${R}:${B}`]));
    if (beside.decision !== 'hold' || qstate(beside, 'restriction') !== 'fail') misses.push(`beside ${name}`);
  }
  expect(misses).toEqual([]);
});

// ---- Prose machinery is gone ----
test('no lexicon, restriction words or tokenizer remain', () => {
  for (const name of ['LEXICON', 'RESTRICTIONS', 'tokenize', 'DETERMINERS', 'inflectionOf']) expect([name, name in mod]).toEqual([name, false]);
});

// ---- Owner hold codes pinned to fleet.js's hold classification ----
test('OWNER_HOLD_CODES is pinned and matches fleet facts owner classification', () => {
  expect(mod.OWNER_HOLD_CODES).toEqual(['consent', 'credential', 'irreversible']);
  const now = '2026-01-01T12:00:00Z';
  const hold = (code) => {
    const line = `axstack-status/1 spec=s@1 state=working prs=- wait=- hold=${code}:owner-a next=continue`;
    const snapshot = { observedAt: now, rows: [{ id: 's', threadId: 't', statusLine: line }],
      threads: [{ id: 't', parentId: null, state: 'idle' }], prs: [], watches: [], events: [] };
    const r = Bun.spawnSync([process.execPath, 'bin/axstack.js', 'fleet', 'facts', '--snapshot', '-', '--now', now, '--json'],
      { cwd: repo, stdin: Buffer.from(JSON.stringify(snapshot)) });
    return JSON.parse(r.stdout.toString()).rows[0].terms.hold.detail;
  };
  for (const code of mod.OWNER_HOLD_CODES) expect(hold(code)).toBe(`owner ${code}:owner-a`);
  expect(hold('ci')).toBe('automatable ci:owner-a');
});

// ---- Input and usage ----
test('invalid input and usage exit 1', () => {
  for (const bad of ['not json', '[]', JSON.stringify({ record: null, step: safeStep, grants: [] })]) expect(classify(bad).code).toBe(1);
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, 'classify'], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
  expect(r.exitCode).toBe(1);
  const other = Bun.spawnSync([process.execPath, '--no-env-file', script, 'grant', '--input', '-'], { cwd: repo, stdin: Buffer.from('{}') });
  expect(other.exitCode).toBe(1);
});

test('text output lists terms and the decision', () => {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, 'classify', '--input', '-'],
    { cwd: repo, stdin: Buffer.from(JSON.stringify(safe)), stdout: 'pipe' });
  const lines = r.stdout.toString().trim().split('\n');
  expect(r.exitCode).toBe(0);
  expect(lines.slice(0, TERMS.length).map((l) => l.split(' ')[0])).toEqual(TERMS);
  expect(lines.at(-1)).toBe('decision reversible-step holdCode - grantsAuthority false');
});

test('--help documents structured decisions, effects and no authority', () => {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, '--help'], { cwd: repo, stdout: 'pipe' });
  const help = r.stdout.toString();
  expect(r.exitCode).toBe(0);
  for (const word of ['--input', '--json', 'record', 'step', 'grants', 'class', 'target', 'undo', 'description', 'assumption',
    'explicit-pause', ...TERMS, 'edit-worktree-files', 'commit', 'rebase-own-branch', 'push-own-branch', 'rerun-ci', 'draft-pr',
    'read-only', 'write-scratch', 'class:canonical-target', 'MAX_BLOCK', 'authority.scope', 'structured fields only',
    'separated by single spaces', 'non-blank assumption', 'valid, non-blank prose', 'kind', 'tracked', 'clean', 'existed',
    'prose never decides', 'refs', '.lock', 'orig_head', 'nextAction.mode', 'waitKind', 'consent', 'irreversible',
    'Side effects', 'Freshness', 'never grants authority']) {
    expect([word, help.includes(word)]).toEqual([word, true]);
  }
  for (const stale of ['array scope', 'array of grant tokens', 'assumption is echoed']) expect([stale, help.includes(stale)]).toEqual([stale, false]);
});
