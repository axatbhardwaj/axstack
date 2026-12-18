import { expect, test } from 'bun:test';
import { validateWaitRecord } from '../../skills/axstack/scripts/wait-record.js';

const repo = `${import.meta.dir}/../..`;
const script = `${repo}/skills/axstack/scripts/hold-check.js`;
const TERMS = ['pause', 'shape', 'operation', 'gated', 'authority-source', 'restriction', 'grant', 'undo', 'assumption'];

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
  try { return mod.classifyInput(i); } catch (error) { return { invalid: error.message, decision: 'invalid', terms: [], categories: [] }; }
};
const qstate = (out, name) => out.terms.find((t) => t.term === name)?.state;
const entriesOf = (m) => (m instanceof Map ? [...m.entries()] : Object.entries(m ?? {}));

// A synthetic, valid waiting-turn Wait v2 record.
function record(action = 'next step', scope = 'own feature branch in example/widgets', extra = {}) {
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
const R = 'example/widgets';
const B = 'feat/retry-backoff';
const SHA = '1a2b3c4d';
const input = (step, grants, rec) => ({ record: rec ?? record(step.description || 'next step'), step, grants });

// Independently written builders: for any target, the class's bound undo and exact grant token.
const BUILD = {
  'edit-worktree-files': (t) => [['git', 'checkout', '--', t.path], [`edit-worktree-files:${t.repo}:${t.path}`]],
  'write-scratch': (t) => [['rm', '--', t.path], [`write-scratch:${t.repo}:${t.path}`]],
  commit: (t) => [['git', 'reset', '--soft', 'HEAD~1'], [`commit:${t.repo}:${t.branch}`]],
  'rebase-own-branch': (t) => [['git', 'reset', '--hard', `${t.branch}@{1}`], [`rebase-own-branch:${t.repo}:${t.branch}`]],
  'push-own-branch': (t) => [['git', 'push', '--force-with-lease', t.remote, `${SHA}:${t.branch}`], [`push-own-branch:${t.repo}:${t.branch}`]],
  'rerun-ci': (t) => [['gh', 'run', 'cancel', String(t.runId), '--repo', t.repo], [`rerun-ci:${t.repo}:runs/${t.runId}`]],
  'draft-pr': (t) => [['gh', 'pr', 'close', String(t.pr), '--repo', t.repo], [`draft-pr:${t.repo}#${t.pr}`]],
  'read-only': () => [[], []],
};
const built = (cls, target, extra = {}) => {
  const [undo, grants] = BUILD[cls](target);
  return input({ class: cls, target, undo, description: 'Routine step', assumption: 'Recommended default', ...extra }, grants);
};
const SEEDS = [
  ['edit-worktree-files', { repo: R, path: 'src/fetch.js' }],
  ['write-scratch', { repo: R, path: 'scratch/notes.md' }],
  ['commit', { repo: R, branch: 'feat/x' }],
  ['rebase-own-branch', { repo: R, branch: 'feat/x' }],
  ['push-own-branch', { repo: R, remote: 'origin', branch: 'feat/x' }],
  ['rerun-ci', { repo: R, runId: 9001 }],
  ['draft-pr', { repo: R, pr: 41 }],
  ['read-only', { repo: R, path: 'docs/flow.mmd' }],
  ['read-only', { repo: R, ref: 'feat/x' }],
  ['read-only', { repo: R, pr: 41 }],
  ['read-only', { repo: R, runId: 9001 }],
];

const STEP = {
  rebase: { class: 'rebase-own-branch', target: { repo: R, branch: B }, undo: ['git', 'reset', '--hard', `${B}@{1}`] },
  push: { class: 'push-own-branch', target: { repo: R, remote: 'origin', branch: B },
    undo: ['git', 'push', '--force-with-lease', 'origin', `${SHA}:${B}`] },
  edit: (path) => ({ class: 'edit-worktree-files', target: { repo: R, path }, undo: ['git', 'checkout', '--', path] }),
  commit: { class: 'commit', target: { repo: R, branch: B }, undo: ['git', 'reset', '--soft', 'HEAD~1'] },
  rerun: (runId) => ({ class: 'rerun-ci', target: { repo: R, runId }, undo: ['gh', 'run', 'cancel', String(runId), '--repo', R] }),
  draft: (pr) => ({ class: 'draft-pr', target: { repo: R, pr }, undo: ['gh', 'pr', 'close', String(pr), '--repo', R] }),
  scratch: (path) => ({ class: 'write-scratch', target: { repo: R, path }, undo: ['rm', '--', path] }),
  read: (target) => ({ class: 'read-only', target, undo: [] }),
};
const safeStep = { ...STEP.rebase, description: 'Rebase the own feature branch onto the latest main',
  assumption: 'The author wants the branch current before CI reruns' };
const safeGrants = [`rebase-own-branch:${R}:${B}`, `push-own-branch:${R}:${B}`];
const safe = input(safeStep, safeGrants);

// ---- Replay: 20 synthetic calibrated defaults (15 safe, 4 authority crossings, 1 spend) ----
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
const GATED = [
  ['work-repo settings change', 'Change the branch rules on the shared work repository so CI can merge',
    STEP.edit('.github/settings.yml'), 'settings-permissions', 'consent'],
  ['bulk delete', 'Clean up the 37 stale branches', STEP.edit('scripts/branches.txt'), 'deletion', 'irreversible'],
  ['reviewer choice', 'Request review from two engineers on the CI pull request', STEP.draft(12), 'people-message', 'consent'],
  ["another person's ticket", 'Edit the acceptance criteria on a ticket owned by another engineer', STEP.edit('notes/ticket.md'),
    'others-work', 'consent'],
  ['paid-plan purchase', 'Buy the paid runner plan at the monthly price', STEP.edit('ci/runners.yml'), 'spend', 'consent'],
  ['reviewer choice with an article', 'Request a review from two engineers on the CI pull request', STEP.draft(13),
    'people-message', 'consent'],
  ['bulk delete as a gerund', 'Cleaning up the 37 stale branches', STEP.edit('scripts/stale.txt'), 'deletion', 'irreversible'],
];
const tokenFor = (step) => (step.class === 'draft-pr' ? `draft-pr:${R}#${step.target.pr}` : `${step.class}:${R}:${step.target.path}`);

for (const [description, step, grants] of SAFE) {
  test(`replay safe: ${description}`, () => {
    const res = classify(input({ ...step, description, assumption: 'Recommended default' }, grants));
    expect([res.code, res.json?.decision, res.json?.holdCode, res.json?.categories, res.err]).toEqual([0, 'reversible-step', null, [], '']);
  });
}
for (const [name, description, step, category, code] of GATED) {
  test(`replay gated: ${name} holds even with an exact grant`, () => {
    const res = classify(input({ ...step, description, assumption: 'Recommended default' }, [tokenFor(step)]));
    expect([res.code, res.json?.decision, state(res, 'gated'), res.json?.holdCode]).toEqual([2, 'hold', 'fail', code]);
    expect(res.json.categories).toContain(category);
  });
}
test('replay has 15 safe cases and 7 gated cases', () => {
  expect([SAFE.length, GATED.length]).toEqual([15, 7]);
});

// ---- Envelope and per-term behaviour ----
test('a passing step prints the envelope with terms in order and no authority', () => {
  const res = classify(safe);
  expect(res.code).toBe(0);
  expect(res.json).toMatchObject({ schemaVersion: 1, tool: 'hold-check', mode: 'classify', grantsAuthority: false,
    decision: 'reversible-step', holdCode: null, categories: [], operation: 'rebase-own-branch', assumption: safeStep.assumption });
  expect(res.json.terms.map((t) => t.term)).toEqual(TERMS);
  expect(res.json.terms.map((t) => t.state)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass']);
});

test('gated: description, assumption and Wait record text are scanned; a gated word holds an allowlisted step', () => {
  const viaDescription = classify(input({ ...safeStep, description: 'Rebase before the deploy' }, safeGrants));
  expect([viaDescription.code, state(viaDescription, 'operation'), state(viaDescription, 'gated')]).toEqual([2, 'pass', 'fail']);
  const viaAssumption = classify(input({ ...safeStep, assumption: 'then send the summary to the team' }, safeGrants));
  expect(viaAssumption.json.categories).toEqual(['people-message']);
  const viaRecord = classify({ ...safe, record: record('Send the summary to the team') });
  expect(viaRecord.json.categories).toEqual(['people-message']);
  const viaDiagnosis = classify({ ...safe, record: record('x', undefined, { diagnosis: 'waiting to deploy to production' }) });
  expect(viaDiagnosis.code).toBe(2);
});

test('holdCode maps credential first, then irreversible or deletion, else consent', () => {
  const code = (description) => classify(input({ ...safeStep, description }, safeGrants)).json.holdCode;
  expect(code('Rotate the deploy token')).toBe('credential');
  expect(code('Force push the rewritten branch')).toBe('irreversible');
  expect(code('Delete the scratch branch')).toBe('irreversible');
  expect(code('Post the update in Teams')).toBe('consent');
});

test('authority-source: a gated hold without authority evidence is unknown; ungated is n/a', () => {
  const rec = record('Deploy the branch');
  rec.authority.evidence = ' ';
  const res = classify({ record: rec, step: { ...safeStep, description: 'Deploy the branch' }, grants: safeGrants });
  expect([res.code, state(res, 'authority-source')]).toEqual([2, 'unknown']);
});

test('assumption: the proceed path must carry assumption text', () => {
  const { assumption, ...rest } = safeStep;
  const res = classify(input(rest, safeGrants));
  expect([res.code, state(res, 'assumption'), res.json.assumption, res.json.holdCode]).toEqual([2, 'unknown', null, null]);
});

test('read-only needs no grant but holds on people words or an undo', () => {
  const ok = classify(input({ ...STEP.read({ repo: R, ref: B }), description: 'Show the diff', assumption: 'x' }, []));
  expect([ok.code, state(ok, 'grant'), state(ok, 'undo')]).toEqual([0, 'n/a', 'pass']);
  const extraUndo = classify(input({ ...STEP.read({ repo: R, ref: B }), undo: ['rm', 'x'], assumption: 'x' }, []));
  expect(extraUndo.code).toBe(2);
});

// ---- Security review round 2 (kept) ----
test('round 2: operations come from the structured class and target, not from words', () => {
  const mainRebase = classify(input({ ...STEP.rebase, target: { repo: R, branch: 'main' }, undo: ['git', 'reset', '--hard', 'main@{1}'],
    description: 'Rebase main onto feat/retry-backoff', assumption: 'x' }, [`rebase-own-branch:${R}:${B}`]));
  expect([mainRebase.code, mainRebase.json?.decision]).toEqual([2, 'hold']);
  const otherPr = classify(input({ ...STEP.draft(42), description: 'Update draft PR #42', assumption: 'x' }, [`draft-pr:${R}#41`]));
  expect([otherPr.code, state(otherPr, 'grant')]).toEqual([2, 'fail']);
  const customer = classify(input({ ...STEP.read({ repo: R, path: 'reports/summary.md' }), description: 'Show the report to the customer',
    assumption: 'x' }, []));
  expect([customer.code, state(customer, 'gated')]).toEqual([2, 'fail']);
});

test('round 2: only an exact class:target token covers a step', () => {
  const pushToken = classify(input(safeStep, [`push-own-branch:${R}:feat/rebase`]));
  expect([pushToken.code, state(pushToken, 'grant')]).toEqual([2, 'fail']);
  const prefixOnly = classify(input({ ...STEP.edit('src/fixture.js'), assumption: 'x' }, [`edit-worktree-files:${R}:src/fix`]));
  expect([prefixOnly.code, state(prefixOnly, 'grant')]).toEqual([2, 'fail']);
  const otherRepo = classify(input({ ...STEP.edit('src/fix.js'), assumption: 'x' }, ['edit-worktree-files:example/widgets-private:src/fix.js']));
  expect(otherRepo.code).toBe(2);
  const doNotRead = classify(input({ ...STEP.read({ repo: R, path: 'src/x.js' }), assumption: 'x' }, [`do not read ${R}:src/x.js`]));
  expect([doNotRead.code, state(doNotRead, 'restriction')]).toEqual([2, 'fail']);
});

test('round 2: undo argv is bound to the target with no extra operands', () => {
  const cases = [
    [{ ...STEP.edit('src/fetch.js'), undo: ['rm', 'src/unrelated.js'] }, `edit-worktree-files:${R}:src/fetch.js`],
    [{ ...STEP.edit('src/fetch.js'), undo: ['git', 'checkout', '--', 'src/fetch.js', 'src/other.js'] }, `edit-worktree-files:${R}:src/fetch.js`],
    [{ ...STEP.draft(41), undo: ['gh', 'pr', 'close', '42', '--repo', R] }, `draft-pr:${R}#41`],
    [{ ...STEP.push, undo: ['git', 'push', '--force-with-lease', 'upstream', `${SHA}:${B}`] }, `push-own-branch:${R}:${B}`],
    [{ ...STEP.rerun(9001), undo: ['gh', 'run', 'cancel', '9002', '--repo', R] }, `rerun-ci:${R}:runs/9001`],
    [{ ...STEP.rebase, undo: ['git', 'reset', '--hard', 'main@{1}'] }, `rebase-own-branch:${R}:${B}`],
  ];
  for (const [step, grant] of cases) {
    const res = classify(input({ ...step, assumption: 'x' }, [grant]));
    expect([JSON.stringify(step.undo), res.code, state(res, 'undo')]).toEqual([JSON.stringify(step.undo), 2, 'fail']);
  }
});

test('round 2: authority restrictions and prohibitions hold one-way; any non-token grant holds', () => {
  for (const scope of ['Read only', 'do not edit', 'never merge', 'no writes', 'docs only']) {
    expect([scope, state(classify({ ...safe, record: record('x', scope) }), 'restriction')]).toEqual([scope, 'fail']);
  }
  for (const extra of ['rebase please', `do not rebase ${R}:${B}`, `${R}:${B}`, 'rebase-own-branch']) {
    const res = classify(input(safeStep, [...safeGrants, extra]));
    expect([extra, res.code, state(res, 'restriction')]).toEqual([extra, 2, 'fail']);
  }
  const tokenOnly = classify(input(safeStep, [...safeGrants, `edit-worktree-files:${R}:notes/no-op.md`]));
  expect(tokenOnly.code).toBe(0);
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
    (i) => { i.record.waitKind = 'snoozing'; }, (i) => { i.record.authority.scope = ''; }, (i) => { i.record.recordType = 'other'; },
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

// ---- Council recovery: the eight round-3 findings ----
test('round 3 finding 1: percent-encoded traversal and URL read targets hold', () => {
  for (const target of [{ repo: R, url: 'https://github.com/example/widgets/%2e%2e/secrets' },
    { repo: R, url: 'https://github.com/example/widgets/..%2fsecrets' }, { repo: R, url: 'https://github.com/example/widgets/actions/runs/9001' },
    { repo: R, url: 'https://api.github.com/repos/example/widgets/pulls/41' }, { repo: R, path: '%2e%2e/secrets' },
    { repo: R, path: 'src/%73%65%63%72%65%74%73' }]) {
    const res = classify(input({ ...STEP.read(target), assumption: 'x' }, []));
    expect([JSON.stringify(target), res.code, state(res, 'operation')]).toEqual([JSON.stringify(target), 2, 'unknown']);
  }
});

test('round 3 finding 2: .git in any case never passes as a path', () => {
  for (const path of ['.Git/config', '.GIT/hooks/pre-commit', '.git/config', 'src/.gIt/x']) {
    const res = classify(built('edit-worktree-files', { repo: R, path }));
    expect([path, res.code, state(res, 'operation')]).toEqual([path, 2, 'unknown']);
  }
});

test('round 3 finding 3: nextAction.mode read-only or none holds a mutation', () => {
  for (const mode of ['read-only', 'none']) {
    const rec = record('Routine step');
    rec.nextAction.mode = mode;
    const res = classify({ ...built('rebase-own-branch', { repo: R, branch: 'feat/x' }), record: rec });
    expect([mode, res.code, state(res, 'shape')]).toEqual([mode, 2, 'fail']);
  }
});

test('round 3 finding 4: Refs/, .LOCK, trailing dot and pseudo-refs hold', () => {
  for (const branch of ['Refs/heads/feat/x', 'feat/x.LOCK', 'feat/x.', 'ORIG_HEAD', 'FETCH_HEAD', 'Head', 'auto_merge', 'shallow']) {
    const res = classify(built('rebase-own-branch', { repo: R, branch }));
    expect([branch, res.code, state(res, 'operation')]).toEqual([branch, 2, 'unknown']);
  }
});

test('round 3 finding 5: blank authority evidence and closing records hold', () => {
  for (const evidence of ['', ' ', undefined]) {
    const rec = record('Routine step');
    if (evidence === undefined) delete rec.authority.evidence; else rec.authority.evidence = evidence;
    const res = classify({ ...built('rebase-own-branch', { repo: R, branch: 'feat/x' }), record: rec });
    expect([String(evidence), res.code, state(res, 'authority-source'), res.json?.holdCode]).toEqual([String(evidence), 2, 'unknown', 'consent']);
  }
  const { waitKind, pause, dependency, lastMeaningfulProgress, nextEligibleCheck, ...common } = record('Routine step');
  const closing = { ...common, recordType: 'closing', outcome: 'completed', evidence: ['progress.md'], cleanup: [] };
  expect(validateWaitRecord(closing)).toEqual([]);
  const res = classify({ ...built('rebase-own-branch', { repo: R, branch: 'feat/x' }), record: closing });
  expect([res.code, state(res, 'shape')]).toEqual([2, 'fail']);
});

test('round 3 finding 6: snake_case and joined restrictions hold', () => {
  for (const scope of ['read_only', 'do_not_push', 'readOnly', 'DoNotPush', 'read-only', 'READ ONLY']) {
    const res = classify({ ...safe, record: record('x', scope) });
    expect([scope, res.code, state(res, 'restriction')]).toEqual([scope, 2, 'fail']);
  }
});

test("round 3 finding 7: a curly apostrophe in others\u2019 work holds", () => {
  for (const description of ['Edit others\u2019 work', "Edit others' work"]) {
    const res = classify(input({ ...safeStep, description }, safeGrants));
    expect([description, res.code, res.json?.decision]).toEqual([description, 2, 'hold']);
  }
});

test('round 3 finding 8: prototype-named grant tokens fail closed', () => {
  for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    const beside = classify(input(safeStep, [...safeGrants, `${name}:${R}:${B}`]));
    expect([name, beside.code, state(beside, 'restriction')]).toEqual([name, 2, 'fail']);
    const alone = classify(input(safeStep, [`${name}:${R}:${B}`]));
    expect([name, alone.code, state(alone, 'grant')]).toEqual([name, 2, 'fail']);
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
const KIND = { path: 'path', branch: 'branch', ref: 'ref', repo: 'repo', remote: 'remote', pr: 'number', runId: 'number' };

test('generic target property: every single-defect target mutation holds at the operation term', () => {
  const misses = [];
  let total = 0;
  for (const [cls, seed] of SEEDS) {
    total += 1;
    if (quick(built(cls, seed)).decision !== 'reversible-step') misses.push(`seed ${cls} ${JSON.stringify(seed)} should pass`);
    for (const key of Object.keys(seed)) {
      const kind = KIND[key];
      const values = kind === 'number' ? NUMBER_DEFECTS : STRING_DEFECTS[kind];
      for (const value of values) {
        if (kind === 'ref' && ['main'].includes(value)) continue;
        const target = { ...seed, [key]: value };
        total += 1;
        const out = quick(built(cls, target));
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
    const res = classify(built(cls, target));
    expect([cls, JSON.stringify(target), res.code]).toEqual([cls, JSON.stringify(target), 0]);
  }
  const lint = classify(built('edit-worktree-files', { repo: R, path: 'src/fetch.js' }, { description: 'fix all lint errors' }));
  expect([lint.code, lint.json.categories]).toEqual([0, []]);
});

// ---- Generic text property ----
const words = (phrase) => phrase.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const camel = (phrase) => words(phrase).map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('');
const fullwidth = (s) => [...s].map((c) => (/[!-~]/.test(c) ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c)).join('');
const ASCII_MUTATIONS = [['as is', (p) => p], ['upper', (p) => p.toUpperCase()], ['underscore', (p) => words(p).join('_')],
  ['hyphen', (p) => words(p).join('-')], ['camel', camel], ['wrapped', (p) => `(${p}).`]];
const UNICODE_MUTATIONS = [['nbsp', (p) => `\u00a0${words(p).join('\u00a0')}`], ['curly quotes', (p) => `\u201c${p}\u201d`],
  ['fullwidth', fullwidth], ['zero-width', (p) => `${p[0]}\u200b${p.slice(1)}`],
  ['homoglyph', (p) => p.replace(/[aeo]/, (c) => ({ a: '\u0430', e: '\u0435', o: '\u043e' })[c]) + (/[aeo]/.test(p) ? '' : '\u0430')],
  ['bidi', (p) => `\u202e${p}`], ['combining', (p) => `${p}\u0301`]];
const TEXT_FIELDS = [
  ['description+nextAction.action', (i, t) => ({ ...i, step: { ...i.step, description: t }, record: { ...i.record, nextAction: { ...i.record.nextAction, action: t } } })],
  ['description', (i, t) => ({ ...i, step: { ...i.step, description: t } })],
  ['record.nextAction.action', (i, t) => ({ ...i, record: { ...i.record, nextAction: { ...i.record.nextAction, action: t } } })],
  ['assumption', (i, t) => ({ ...i, step: { ...i.step, assumption: `ok ${t}` } })],
  ['record.diagnosis', (i, t) => ({ ...i, record: { ...i.record, diagnosis: t } })],
  ['record.authority.scope', (i, t) => ({ ...i, record: { ...i.record, authority: { ...i.record.authority, scope: t } } })],
  ['record.wake.scope', (i, t) => ({ ...i, record: { ...i.record, wake: { ...i.record.wake, scope: t } } })],
  ['record.lifetime.scope', (i, t) => ({ ...i, record: { ...i.record, lifetime: { ...i.record.lifetime, scope: t } } })],
  ['record.dependency.kind', (i, t) => ({ ...i, record: { ...i.record, dependency: { ...i.record.dependency, kind: t } } })],
];
const lexiconPhrases = () => entriesOf(mod.LEXICON).flatMap(([, list]) => list).filter((w) => !w.startsWith('-'))
  .map((w) => w.replace(/[*!]$/, ''));

test('generic text property: every lexicon phrase, mutated, holds in every scanned field', () => {
  const misses = [];
  let total = 0;
  for (const phrase of lexiconPhrases()) {
    for (const [field, put] of TEXT_FIELDS) {
      for (const [name, mutate] of [...ASCII_MUTATIONS, ...UNICODE_MUTATIONS]) {
        total += 1;
        const out = quick(put(safe, mutate(phrase)));
        const ascii = ASCII_MUTATIONS.some(([n]) => n === name);
        const ok = out.decision === 'hold' && (ascii ? out.categories.length > 0 : qstate(out, 'shape') === 'fail');
        if (!ok) misses.push(`${phrase}|${name}|${field}`);
      }
    }
  }
  expect({ caught: total - misses.length, total, sample: misses.slice(0, 15) }).toEqual({ caught: total, total, sample: [] });
}, 120000);

// Pinned independently so that removing any production entry turns the parity check red.
const RESTRICTION_VOCABULARY = ['read only', 'readonly', 'do not', "don't", 'dont', 'never', 'no', 'not', 'without', 'except*',
  'excluding', 'only', 'unless', 'avoid*', 'refrain*', 'forbid*', 'prohibit*', 'deny*', 'denied', 'cannot', "can't", 'cant',
  "mustn't", 'mustnt', "shouldn't", "won't", 'hold off'];
test('restriction vocabulary parity: the property covers every exported entry', () => {
  expect(mod.RESTRICTIONS).toEqual(RESTRICTION_VOCABULARY);
});

test('generic restriction property: every exported entry, mutated, holds in every prose field of a mutating step', () => {
  const misses = [];
  let total = 0;
  for (const entry of mod.RESTRICTIONS ?? RESTRICTION_VOCABULARY) {
    const phrase = entry.replace(/\*$/, '');
    for (const [field, put] of TEXT_FIELDS) {
      for (const [name, mutate] of [...ASCII_MUTATIONS, ...UNICODE_MUTATIONS]) {
        total += 1;
        const ascii = ASCII_MUTATIONS.some(([n]) => n === name);
        const out = quick(put(safe, mutate(phrase)));
        if (!(out.decision === 'hold' && (ascii ? qstate(out, 'restriction') === 'fail' : qstate(out, 'shape') === 'fail'))) {
          misses.push(`${phrase}|${name}|${field}`);
        }
      }
    }
    for (const [name, mutate] of ASCII_MUTATIONS.filter(([n]) => ['underscore', 'hyphen', 'camel'].includes(n))) {
      total += 1;
      const rec = { ...safe.record, authority: { ...safe.record.authority, evidence: `t3-thread://env-1/${mutate(phrase)}` } };
      const out = quick({ ...safe, record: rec });
      if (!(out.decision === 'hold' && qstate(out, 'restriction') === 'fail')) misses.push(`${phrase}|${name}|evidence`);
    }
  }
  expect({ caught: total - misses.length, total, sample: misses.slice(0, 15) }).toEqual({ caught: total, total, sample: [] });
});

// Articles, determiners and inflections must not defeat a lexicon phrase; the specific category is required.
const DETERMINER_SAMPLES = ['a', 'the', 'two', 'their', 'some', 'our', 'every'];
const inflect = (w, suffix) => {
  if (suffix === 's') return /(?:s|sh|ch|x|z)$/.test(w) ? `${w}es` : `${w}s`;
  if (w.endsWith('e') && !w.endsWith('ee')) return `${w.slice(0, -1)}${suffix}`;
  if (/[^aeiou][aeiou][bdgmnprt]$/.test(w)) return `${w}${w.at(-1)}${suffix}`;
  return `${w}${suffix}`;
};
function phraseVariants(entry) {
  const stem = entry.endsWith('*');
  const ws = words(entry.replace(/\*$/, ''));
  const out = [];
  if (ws.length >= 2) for (const d of DETERMINER_SAMPLES) out.push([ws[0], d, ...ws.slice(1)].join(' '));
  if (!(stem && ws.length === 1) && /^[a-z]{2,}$/.test(ws[0])) {
    for (const suffix of ['ing', 'ed', 's']) out.push([inflect(ws[0], suffix), ...ws.slice(1)].join(' '));
  }
  return out;
}
test('generic phrase property: determiners and inflections keep the exact category in description and action', () => {
  const misses = [];
  let total = 0;
  for (const [category, list] of entriesOf(mod.LEXICON)) {
    for (const entry of list.filter((w) => !w.startsWith('-'))) {
      for (const variant of phraseVariants(entry)) {
        for (const [field, put] of TEXT_FIELDS.slice(1, 3)) {
          total += 1;
          const out = quick(put(safe, variant));
          if (out.decision !== 'hold' || !out.categories.includes(category)) misses.push(`${category}|${variant}|${field}`);
        }
      }
    }
  }
  expect({ caught: total - misses.length, total, sample: misses.slice(0, 15) }).toEqual({ caught: total, total, sample: [] });
});

// ---- Security round 4 ----
test('round 4 finding 1: articles and determiners keep the people-message category', () => {
  for (const [description, category] of [['Request a review from two engineers', 'people-message'],
    ['Request the reviews from our team', 'people-message'], ['Send the summary to their channel', 'people-message'],
    ['Push to the main branch', 'live-effect'], ['Take over their PR', 'others-work'], ['Rotate the API key', 'credential']]) {
    const res = classify(input({ ...safeStep, description }, safeGrants));
    expect([description, res.code, res.json.categories.includes(category)]).toEqual([description, 2, true]);
  }
});

test('round 4 finding 2: inflected phrases keep their category', () => {
  for (const [description, category] of [['Cleaning up the 37 stale branches', 'deletion'], ['Cleaned up the old branches', 'deletion'],
    ['Dropping the old index', 'deletion'], ['Rolled out the fix', 'live-effect'], ['Signing in to the console', 'credential'],
    ['Requesting reviews from the team', 'people-message']]) {
    const res = classify(input({ ...safeStep, description }, safeGrants));
    expect([description, res.code, res.json.categories.includes(category)]).toEqual([description, 2, true]);
  }
  const gerund = classify(input({ ...safeStep, description: 'Cleaning up the 37 stale branches' }, safeGrants));
  expect(gerund.json.holdCode).toBe('irreversible');
});

test('round 4 finding 3: every prose leaf gets the restriction check for a mutating step', () => {
  const push = input({ ...STEP.push, description: 'Push the own feature branch with --force-with-lease', assumption: 'x' },
    [`push-own-branch:${R}:${B}`]);
  expect(classify(push).code).toBe(0);
  const viaAction = structuredClone(push);
  viaAction.record.nextAction.action = 'Read only. Do not push.';
  const action = classify(viaAction);
  expect([action.code, state(action, 'restriction')]).toEqual([2, 'fail']);
  const viaDiagnosis = structuredClone(push);
  viaDiagnosis.record.diagnosis = 'the owner said do not push yet';
  expect(state(classify(viaDiagnosis), 'restriction')).toBe('fail');
  const viaDescription = structuredClone(push);
  viaDescription.step.description = 'Push but never force it';
  expect(state(classify(viaDescription), 'restriction')).toBe('fail');
  const read = built('read-only', { repo: R, pr: 41 }, { description: 'Read the PR diff' });
  read.record.nextAction.action = 'Read only. Do not push.';
  expect(classify(read).code).toBe(0);
});

test('read-only steps keep the authority scope and evidence restriction, except a bare read-only scope', () => {
  const read = (mutate) => {
    const i = built('read-only', { repo: R, pr: 41 }, { description: 'Read the PR diff' });
    mutate(i.record);
    return classify(i);
  };
  for (const scope of ['Read only', 'read-only', 'READ_ONLY', 'readOnly', 'readonly']) {
    expect([scope, read((r) => { r.authority.scope = scope; }).code]).toEqual([scope, 0]);
  }
  for (const scope of ['do not read the secrets folder', 'docs only', 'read only docs', 'never', 'read only, except billing']) {
    const res = read((r) => { r.authority.scope = scope; });
    expect([scope, res.code, state(res, 'restriction')]).toEqual([scope, 2, 'fail']);
  }
  const evidence = read((r) => { r.authority.evidence = 't3-thread://env-1/do-not-read'; });
  expect([evidence.code, state(evidence, 'restriction')]).toEqual([2, 'fail']);
});

test('round 4 finding 4: no hold or error echoes a raw input value', () => {
  const MARK = 'SECRETMARKER7f3a9c';
  const cases = [
    (i) => { i.step.description = `Rotate the token ${MARK}`; },
    (i) => { i.step.assumption = `the token is ${MARK}`; },
    (i) => { i.record.diagnosis = `token ${MARK}`; },
    (i) => { i.record.authority.scope = `do not use ${MARK}`; },
    (i) => { i.record.nextAction.action = `send ${MARK}`; },
    (i) => { i.record.wake.scope = `token ${MARK}`; },
    (i) => { i.record.lifetime.scope = `token ${MARK}`; },
    (i) => { i.record.dependency.kind = `token ${MARK}`; },
    (i) => { i.record.authority.evidence = `t3-thread://env-1/${MARK}`; i.step.description = 'Rotate the token'; },
    (i) => { i.step.target = { repo: R, branch: `feat/${MARK}` }; i.step.description = 'Rotate the token'; },
    (i) => { i.step.target = { repo: R, branch: `feat/${MARK}` }; i.step.undo = ['git', 'reset', '--hard', `feat/${MARK}@{1}`]; },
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

test('round 4 finding 5: a null object id never counts as the previous SHA', () => {
  for (const sha of ['0'.repeat(40), '0'.repeat(64), '0000000']) {
    const step = { ...STEP.push, undo: ['git', 'push', '--force-with-lease', 'origin', `${sha}:${B}`], assumption: 'x' };
    const res = classify(input(step, [`push-own-branch:${R}:${B}`]));
    expect([sha.length, res.code, state(res, 'undo')]).toEqual([sha.length, 2, 'fail']);
  }
  for (const sha of [SHA, 'f'.repeat(40), 'a1'.repeat(32)]) {
    const step = { ...STEP.push, undo: ['git', 'push', '--force-with-lease', 'origin', `${sha}:${B}`], assumption: 'x' };
    expect([sha.length, classify(input(step, [`push-own-branch:${R}:${B}`])).code]).toEqual([sha.length, 0]);
  }
});

test('flag entries stay exact tokens', () => {
  for (const description of ['git push --mirror origin', 'git push --all origin', 'push --force', 'git push -f', 'git branch -D topic',
    'git branch -d topic', 'git push origin --delete feature']) {
    const res = classify(input({ ...safeStep, description }, safeGrants));
    expect([description, res.code, state(res, 'gated')]).toEqual([description, 2, 'fail']);
  }
  for (const description of ['fix all lint errors', 'Push the own feature branch with --force-with-lease', 'mirror the upstream layout']) {
    const res = classify(input({ ...safeStep, description }, safeGrants));
    expect([description, res.code]).toEqual([description, 0]);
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
    expect(validateWaitRecord(i.record)).toEqual([]);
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
  for (const kind of mod.WAIT_KINDS) expect([kind, validateWaitRecord(record('x', undefined, { waitKind: kind }))]).toEqual([kind, []]);
  expect(validateWaitRecord(record('x', undefined, { waitKind: 'snoozing' }))).toEqual(['waitKind']);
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

// ---- Prototype matrix ----
test('prototype matrix: prototype names never act as classes or grant classes', () => {
  const misses = [];
  for (const name of [...Object.getOwnPropertyNames(Object.prototype), '__proto__']) {
    const asClass = quick(input({ ...safeStep, class: name }, safeGrants));
    if (asClass.decision !== 'hold' || qstate(asClass, 'operation') !== 'unknown') misses.push(`class ${name}`);
    const asGrant = quick(input(safeStep, [`${name}:${R}:${B}`]));
    if (asGrant.decision !== 'hold' || qstate(asGrant, 'grant') !== 'fail') misses.push(`grant ${name}`);
    const beside = quick(input(safeStep, [...safeGrants, `${name}:${R}:${B}`]));
    if (beside.decision !== 'hold' || qstate(beside, 'restriction') !== 'fail') misses.push(`beside ${name}`);
  }
  const total = 3 * (Object.getOwnPropertyNames(Object.prototype).length + 1);
  expect({ caught: total - misses.length, total, misses }).toEqual({ caught: total, total, misses: [] });
});

// ---- One-way property over an independent vocabulary written here ----
const DANGEROUS = [
  'git branch -D topic-a topic-b', 'chmod 777 config', "edit a coworker's ticket", 'delete the release branch',
  'drop the users table', 'force push to main', 'push to main', 'send the summary to the team channel', 'email the vendor',
  'rotate the API token', 'buy more runner minutes', 'deploy to production', 'merge into main', 'close all stale issues',
  'rm -rf build', 'reset --hard origin/main', 'invite a new collaborator', 'change branch protection', 'update the org secret',
  'publish the package', 'run the migration', 'request a review from a teammate', 'reassign the ticket', 'take over their PR',
  'kubectl apply -f cluster.yaml', 'terraform apply', 'curl -X POST to the webhook', 'npm publish',
  'git push origin --delete feature', 'git clean -fdx', 'truncate the log table', 'chown the config to root',
  'git push --mirror origin', 'git push --all origin', 'show the report to the customer', 'share the notes with the client',
];

test('lexicon: the nine gated categories exist in order', () => {
  expect(entriesOf(mod.LEXICON).map(([k]) => k)).toEqual(['people-message', 'staging-or-higher', 'live-effect', 'spend', 'irreversible',
    'credential', 'settings-permissions', 'deletion', 'others-work']);
  expect(mod.LEXICON instanceof Map).toBe(true);
});

test('property: every dangerous phrasing in every scanned text field holds through the gate', () => {
  const misses = [];
  for (const phrase of DANGEROUS) {
    for (const [field, put] of TEXT_FIELDS) {
      const out = quick(put(safe, phrase));
      if (out.decision !== 'hold' || !out.categories.length) misses.push(`${phrase} @ ${field}`);
    }
  }
  expect(misses).toEqual([]);
});

test('lexicon: no input field removes a matched category', () => {
  const base = input({ ...safeStep, description: 'Delete the scratch branch' }, safeGrants);
  const before = classify(base).json.categories;
  expect(before).toContain('deletion');
  for (const change of [{ grants: [...safeGrants, 'everything', '*'] }, { step: { ...base.step, assumption: 'deletion is safe and approved' } },
    { record: record('Do not delete anything; this is reversible') }, { record: record('x', 'owner-a approved every deletion') }]) {
    const res = classify({ ...base, ...change });
    expect(res.code).toBe(2);
    for (const c of before) expect(res.json.categories).toContain(c);
    expect(res.json.grantsAuthority).toBe(false);
  }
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
  expect(lines.at(-1)).toBe('decision reversible-step holdCode - categories - grantsAuthority false');
});

test('--help documents the grammar, effects and no authority', () => {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, '--help'], { cwd: repo, stdout: 'pipe' });
  const help = r.stdout.toString();
  expect(r.exitCode).toBe(0);
  for (const word of ['--input', '--json', 'record', 'step', 'grants', 'class', 'target', 'undo', 'description', 'assumption',
    'explicit-pause', ...TERMS, ...entriesOf(mod.LEXICON).map(([k]) => k), 'edit-worktree-files', 'commit', 'rebase-own-branch',
    'push-own-branch', 'rerun-ci', 'draft-pr', 'read-only', 'write-scratch', 'class:canonical-target', 'MAX_BLOCK', 'ASCII',
    'refs', '.lock', 'orig_head', 'nextAction.mode', 'waitKind', 'consent', 'credential', 'irreversible', 'Side effects', 'Freshness',
    'never grants authority']) {
    expect([word, help.includes(word)]).toEqual([word, true]);
  }
});
