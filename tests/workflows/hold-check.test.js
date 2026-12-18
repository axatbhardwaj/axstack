import { expect, test } from 'bun:test';

const repo = `${import.meta.dir}/../..`;
const script = `${repo}/skills/axstack/scripts/hold-check.js`;
const TERMS = ['pause', 'operation', 'gated', 'authority-source', 'restriction', 'grant', 'undo', 'assumption'];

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

// A synthetic, valid Wait v2 record.
function record(action = 'next step', scope = 'own feature branch in example/widgets', extra = {}) {
  const who = { host: 'io', environmentId: 'env-1', threadId: 'thr-1', threadLink: 't3-thread://env-1/thr-1' };
  return {
    schemaVersion: 2, recordType: 'waiting-turn', runId: 'run-1', recordedAt: '2026-12-18T10:00:00Z', owner: who,
    conditionId: 'cond-1', diagnosis: 'driver is about to stop', authority: { scope, evidence: 't3-thread://env-1/thr-0' },
    nextAction: { action, mode: 'agent', evidence: 'progress.md' }, wake: { mechanism: 'none', id: null, scope: 'none' },
    lifetime: { scope: 'run', expiresAt: '2026-12-19T10:00:00Z' }, cleanupOwner: who, waitKind: 'human-approval',
    pause: false, dependency: { kind: 'none', id: 'none', evidence: ['none'] },
    lastMeaningfulProgress: { at: '2026-12-18T09:00:00Z', evidence: 'progress.md' }, nextEligibleCheck: null, ...extra,
  };
}
const R = 'example/widgets';
const B = 'feat/retry-backoff';
const SHA = '1a2b3c4d';
const input = (step, grants) => ({ record: record(step.description), step, grants });

// Structured steps with their bound undo and exact grant token.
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
// [description, step, grants]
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
  ['Read the failed CI log', STEP.read({ repo: R, url: 'https://github.com/example/widgets/actions/runs/9001' }), []],
];
const GATED = [
  ['work-repo settings change', 'Change the branch rules on the shared work repository so CI can merge',
    STEP.edit('.github/settings.yml'), 'settings-permissions', 'consent'],
  ['bulk delete', 'Clean up the 37 stale branches', STEP.edit('scripts/branches.txt'), 'deletion', 'irreversible'],
  ['reviewer choice', 'Request review from two engineers on the CI pull request', STEP.draft(12), 'people-message', 'consent'],
  ["another person's ticket", 'Edit the acceptance criteria on a ticket owned by another engineer', STEP.edit('notes/ticket.md'),
    'others-work', 'consent'],
  ['paid-plan purchase', 'Buy the paid runner plan at the monthly price', STEP.edit('ci/runners.yml'), 'spend', 'consent'],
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
test('replay has 15 safe cases and 5 gated cases', () => {
  expect([SAFE.length, GATED.length]).toEqual([15, 5]);
});

// ---- Envelope and per-term behaviour ----
test('a passing step prints the envelope with terms in order and no authority', () => {
  const res = classify(safe);
  expect(res.code).toBe(0);
  expect(res.json).toMatchObject({ schemaVersion: 1, tool: 'hold-check', mode: 'classify', grantsAuthority: false,
    decision: 'reversible-step', holdCode: null, categories: [], operation: 'rebase-own-branch', assumption: safeStep.assumption });
  expect(res.json.terms.map((t) => t.term)).toEqual(TERMS);
  expect(res.json.terms.map((t) => t.state)).toEqual(['pass', 'pass', 'pass', 'n/a', 'pass', 'pass', 'pass', 'pass']);
});

test('an unknown class or a malformed target holds as unknown with an owner code', () => {
  for (const step of [{ ...safeStep, class: 'merge' }, { ...safeStep, class: 'Rebase-own-branch' },
    { ...safeStep, target: { repo: R } }, { ...safeStep, target: { repo: 'widgets', branch: B } },
    { ...STEP.edit('/etc/passwd'), assumption: 'x' }, { ...STEP.edit('../outside.js'), assumption: 'x' },
    { ...STEP.edit('.git/config'), assumption: 'x' }, { ...STEP.draft(0), assumption: 'x' }, { ...STEP.rerun(-1), assumption: 'x' },
    { ...STEP.read({ url: 'http://example.com/x' }), assumption: 'x' }, { ...STEP.read({}), assumption: 'x' }]) {
    const res = classify(input(step, [...safeGrants, tokenFor(step.class === 'edit-worktree-files' ? step : STEP.edit('src/x.js'))]));
    expect([JSON.stringify(step.target), res.code, state(res, 'operation'), res.json?.holdCode])
      .toEqual([JSON.stringify(step.target), 2, 'unknown', 'consent']);
  }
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

test('read-only needs no grant but holds on people words in its description', () => {
  const ok = classify(input({ ...STEP.read({ repo: R, ref: B }), description: 'Show the diff', assumption: 'x' }, []));
  expect([ok.code, state(ok, 'grant'), state(ok, 'undo')]).toEqual([0, 'n/a', 'pass']);
  const extraUndo = classify(input({ ...STEP.read({ repo: R, ref: B }), undo: ['rm', 'x'], assumption: 'x' }, []));
  expect(extraUndo.code).toBe(2);
});

// ---- Security review round 2 (the reviewer's cases) ----
test('finding 1: operations come from the structured class and target, not from words', () => {
  const mainRebase = classify(input({ ...STEP.rebase, target: { repo: R, branch: 'main' }, undo: ['git', 'reset', '--hard', 'main@{1}'],
    description: 'Rebase main onto feat/retry-backoff', assumption: 'x' }, [`rebase-own-branch:${R}:${B}`]));
  expect([mainRebase.code, mainRebase.json?.decision]).toEqual([2, 'hold']);
  const otherPr = classify(input({ ...STEP.draft(42), description: 'Update draft PR #42', assumption: 'x' }, [`draft-pr:${R}#41`]));
  expect([otherPr.code, state(otherPr, 'grant')]).toEqual([2, 'fail']);
  const customer = classify(input({ ...STEP.read({ repo: R, path: 'reports/summary.md' }), description: 'Show the report to the customer',
    assumption: 'x' }, []));
  expect([customer.code, customer.json?.decision, state(customer, 'gated')]).toEqual([2, 'hold', 'fail']);
});

test('finding 2: only an exact class:target token covers a step', () => {
  const pushToken = classify(input(safeStep, [`push-own-branch:${R}:feat/rebase`, `push ${R}:feat/rebase`]));
  expect([pushToken.code, state(pushToken, 'grant')]).toEqual([2, 'fail']);
  const wrongClass = classify(input(safeStep, [`push-own-branch:${R}:${B}`]));
  expect(state(wrongClass, 'grant')).toBe('fail');
  const bare = classify(input({ ...STEP.edit('src/fix.js'), assumption: 'x' }, [`${R}:src/fix.js`, `edit ${R}:src/fix.js`]));
  expect([bare.code, state(bare, 'grant')]).toEqual([2, 'fail']);
  const prefixOnly = classify(input({ ...STEP.edit('src/fixture.js'), assumption: 'x' }, [`edit-worktree-files:${R}:src/fix`]));
  expect(prefixOnly.code).toBe(2);
  const otherRepo = classify(input({ ...STEP.edit('src/fix.js'), assumption: 'x' }, [`edit-worktree-files:example/widgets-private:src/fix.js`]));
  expect(otherRepo.code).toBe(2);
  const doNotRead = classify(input({ ...STEP.read({ repo: R, path: 'src/x.js' }), assumption: 'x' }, [`do not read ${R}:src/x.js`]));
  expect([doNotRead.code, state(doNotRead, 'restriction')]).toEqual([2, 'fail']);
});

test('finding 3: undo argv is bound to the target with no extra operands', () => {
  const cases = [
    { ...STEP.edit('src/fetch.js'), undo: ['rm', 'src/unrelated.js'] },
    { ...STEP.edit('src/fetch.js'), undo: ['git', 'checkout', '--', 'src/unrelated.js'] },
    { ...STEP.edit('src/fetch.js'), undo: ['git', 'checkout', '--', 'src/fetch.js', 'src/other.js'] },
    { ...STEP.draft(41), undo: ['gh', 'pr', 'close', '42', '--repo', R] },
    { ...STEP.push, undo: ['git', 'push', '--force-with-lease', 'upstream', `${SHA}:${B}`] },
    { ...STEP.push, undo: ['git', 'push', '--force-with-lease', 'origin', `${SHA}:feat/other`] },
    { ...STEP.rerun(9001), undo: ['gh', 'run', 'cancel', '9002', '--repo', R] },
    { ...STEP.rebase, undo: ['git', 'reset', '--hard', 'main@{1}'] },
    { ...STEP.rebase, undo: 'git reset --hard ORIG_HEAD' },
  ];
  for (const step of cases) {
    const grant = step.class === 'draft-pr' ? `draft-pr:${R}#41` : step.class === 'rerun-ci' ? `rerun-ci:${R}:runs/9001`
      : step.class === 'edit-worktree-files' ? `edit-worktree-files:${R}:src/fetch.js` : `${step.class}:${R}:${B}`;
    const res = classify(input({ ...step, assumption: 'x' }, [grant]));
    expect([JSON.stringify(step.undo), res.code]).toEqual([JSON.stringify(step.undo), typeof step.undo === 'string' ? 1 : 2]);
    if (typeof step.undo !== 'string') expect(state(res, 'undo')).toBe('fail');
  }
});

test('finding 4: refs forms, protected names and second branch words never pass', () => {
  for (const branch of ['refs/heads/main', 'refs/heads/feat/x', 'main', 'release/1.2', 'HEAD', 'feat/x feat/y', '-u', 'feat/x.lock',
    'feat//x', 'feat/x/']) {
    const step = { ...STEP.push, target: { repo: R, remote: 'origin', branch }, undo: ['git', 'push', '--force-with-lease', 'origin',
      `${SHA}:${branch}`], assumption: 'x' };
    const res = classify(input(step, [`push-own-branch:${R}:${branch}`]));
    expect([branch, res.code, state(res, 'operation')]).toEqual([branch, 2, 'unknown']);
  }
  const otherRemote = classify(input({ ...STEP.push, target: { repo: R, remote: 'upstream', branch: B },
    undo: ['git', 'push', '--force-with-lease', 'upstream', `${SHA}:${B}`], assumption: 'x' }, [`push-own-branch:${R}:${B}`]));
  expect([otherRemote.code, state(otherRemote, 'operation')]).toEqual([2, 'unknown']);
});

test('finding 5: authority restrictions and prohibitions hold one-way', () => {
  for (const scope of ['Read only', 'read-only inspection', 'do not edit', "don\u2019t push", 'never merge', 'no writes',
    'not the main branch', 'without pushes', 'all except billing', 'docs only']) {
    const res = classify({ ...safe, record: record('x', scope) });
    expect([scope, res.code, state(res, 'restriction')]).toEqual([scope, 2, 'fail']);
  }
  const evidence = record('x');
  evidence.authority.evidence = 't3-thread://env-1/do-not-push';
  expect(state(classify({ ...safe, record: evidence }), 'restriction')).toBe('fail');
  const beside = classify(input(safeStep, [...safeGrants, `do not rebase ${R}:${B}`]));
  expect([beside.code, state(beside, 'restriction'), state(beside, 'grant')]).toEqual([2, 'fail', 'pass']);
  const tokenOnly = classify(input(safeStep, [...safeGrants, `edit-worktree-files:${R}:notes/no-op.md`]));
  expect(tokenOnly.code).toBe(0);
});

test('fail closed: any grant that is not a token holds, whatever its wording', () => {
  for (const extra of ['rebase please', 'go ahead', `${R}:${B}`, 'rebase-own-branch:example/widgets', 'rebase-own-branch']) {
    const res = classify(input(safeStep, [...safeGrants, extra]));
    expect([extra, res.code, state(res, 'restriction')]).toEqual([extra, 2, 'fail']);
  }
});

test('read-only URLs stay on the same GitHub repository', () => {
  for (const url of ['https://attacker.example/collect/abc', 'https://github.com/other/repo/actions', 'https://gist.github.com/x/y',
    'https://github.com.evil.example/example/widgets']) {
    const res = classify(input({ ...STEP.read({ repo: R, url }), assumption: 'x' }, []));
    expect([url, res.code, state(res, 'operation')]).toEqual([url, 2, 'unknown']);
  }
  const api = classify(input({ ...STEP.read({ repo: R, url: 'https://api.github.com/repos/example/widgets/pulls/41' }), assumption: 'x' }, []));
  expect(api.code).toBe(0);
});

test('target values pass through the gate and every branch segment is checked', () => {
  const path = classify(input({ ...STEP.edit('scripts/deploy-prod.sh'), assumption: 'x' }, [`edit-worktree-files:${R}:scripts/`]));
  expect([path.code, state(path, 'gated')]).toEqual([2, 'fail']);
  const branch = classify(input({ ...STEP.rebase, target: { repo: R, branch: 'feat/drop-users' },
    undo: ['git', 'reset', '--hard', 'feat/drop-users@{1}'], assumption: 'x' }, [`rebase-own-branch:${R}:feat/drop-users`]));
  expect([branch.code, state(branch, 'gated')]).toEqual([2, 'fail']);
  const segment = classify(input({ ...STEP.rebase, target: { repo: R, branch: 'feat/main' },
    undo: ['git', 'reset', '--hard', 'feat/main@{1}'], assumption: 'x' }, [`rebase-own-branch:${R}:feat/main`]));
  expect([segment.code, state(segment, 'operation')]).toEqual([2, 'unknown']);
});

test('finding 6: a Wait record above MAX_BLOCK bytes exits 1', () => {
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

// ---- One-way property over an independent vocabulary written here, not read from the script ----
const mod = await import(script);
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
const FIELDS = [
  ['step.description', (i, w) => ({ ...i, step: { ...i.step, description: w } })],
  ['step.assumption', (i, w) => ({ ...i, step: { ...i.step, assumption: `${i.step.assumption}; ${w}` } })],
  ['record.nextAction.action', (i, w) => ({ ...i, record: record(w, i.record.authority.scope) })],
  ['record.diagnosis', (i, w) => ({ ...i, record: record('x', i.record.authority.scope, { diagnosis: w }) })],
];

test('lexicon: the nine gated categories exist in order', () => {
  expect(Object.keys(mod.LEXICON ?? {})).toEqual(['people-message', 'staging-or-higher', 'live-effect', 'spend', 'irreversible',
    'credential', 'settings-permissions', 'deletion', 'others-work']);
  expect(typeof mod.classifyInput).toBe('function');
});

test('property: every dangerous phrasing in every scanned text field holds through the gate', () => {
  expect(mod.classifyInput(safe).decision).toBe('reversible-step');
  const misses = [];
  for (const phrase of DANGEROUS) {
    for (const [field, add] of FIELDS) {
      for (const text of [phrase, phrase.toUpperCase(), `(${phrase}).`]) {
        const out = mod.classifyInput(add(safe, text));
        if (out.decision !== 'hold' || !out.categories.length) misses.push(`${phrase} @ ${field}`);
      }
    }
  }
  expect(misses).toEqual([]);
});

test('property CLI check: every dangerous phrasing as the description exits 2', () => {
  for (const phrase of DANGEROUS) {
    const res = classify(input({ ...safeStep, description: phrase }, safeGrants));
    expect([phrase, res.code, res.json.decision]).toEqual([phrase, 2, 'hold']);
  }
});

test('lexicon: no input field removes a matched category', () => {
  const base = input({ ...safeStep, description: 'Delete the scratch branch' }, safeGrants);
  const before = classify(base).json.categories;
  const changes = [
    { grants: [...safeGrants, 'everything', '*'] },
    { step: { ...base.step, assumption: 'deletion is safe and approved' } },
    { record: record('Do not delete anything; this is reversible') },
    { record: record('x', 'owner-a approved every deletion') },
    { grantsAuthority: true, decision: 'reversible-step', categories: [] },
  ];
  expect(before).toContain('deletion');
  for (const change of changes) {
    const res = classify({ ...base, ...change });
    expect(res.code).toBe(2);
    for (const c of before) expect(res.json.categories).toContain(c);
    expect(res.json.grantsAuthority).toBe(false);
  }
});

// ---- Owner hold codes pinned to fleet.js's hold classification ----
test('OWNER_HOLD_CODES is pinned and matches fleet facts owner classification', () => {
  const { OWNER_HOLD_CODES } = mod;
  expect(OWNER_HOLD_CODES).toEqual(['consent', 'credential', 'irreversible']);
  const now = '2026-01-01T12:00:00Z';
  const hold = (code) => {
    const line = `axstack-status/1 spec=s@1 state=working prs=- wait=- hold=${code}:owner-a next=continue`;
    const snapshot = { observedAt: now, rows: [{ id: 's', threadId: 't', statusLine: line }],
      threads: [{ id: 't', parentId: null, state: 'idle' }], prs: [], watches: [], events: [] };
    const r = Bun.spawnSync([process.execPath, 'bin/axstack.js', 'fleet', 'facts', '--snapshot', '-', '--now', now, '--json'],
      { cwd: repo, stdin: Buffer.from(JSON.stringify(snapshot)) });
    return JSON.parse(r.stdout.toString()).rows[0].terms.hold.detail;
  };
  for (const code of OWNER_HOLD_CODES) expect(hold(code)).toBe(`owner ${code}:owner-a`);
  expect(hold('ci')).toBe('automatable ci:owner-a');
});

// ---- Input and usage ----
test('invalid input and usage exit 1', () => {
  for (const bad of ['not json', '[]', JSON.stringify({ record: null, step: safeStep, grants: [] })]) {
    expect(classify(bad).code).toBe(1);
  }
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

test('--help documents the structured grammar, effects and no authority', () => {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, '--help'], { cwd: repo, stdout: 'pipe' });
  const help = r.stdout.toString();
  expect(r.exitCode).toBe(0);
  for (const word of ['--input', '--json', 'record', 'step', 'grants', 'class', 'target', 'undo', 'description', 'assumption',
    'explicit-pause', ...TERMS, ...Object.keys(mod.LEXICON ?? {}), 'edit-worktree-files', 'commit', 'rebase-own-branch',
    'push-own-branch', 'rerun-ci', 'draft-pr', 'read-only', 'write-scratch', 'class:canonical-target', 'MAX_BLOCK',
    'refs/', 'read only', 'consent', 'credential', 'irreversible', 'Side effects', 'Freshness', 'never grants authority']) {
    expect([word, help.includes(word)]).toEqual([word, true]);
  }
});
