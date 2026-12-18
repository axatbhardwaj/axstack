import { expect, test } from 'bun:test';

const repo = `${import.meta.dir}/../..`;
const script = `${repo}/skills/axstack/scripts/hold-check.js`;
const TERMS = ['pause', 'action', 'operation', 'gated', 'authority-source', 'reversible', 'assumption'];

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

// A synthetic, valid Wait v2 record; nextAction.action mirrors the proposed step.
function record(action, scope = 'own feature branch in example/widgets', extra = {}) {
  const who = { host: 'io', environmentId: 'env-1', threadId: 'thr-1', threadLink: 't3-thread://env-1/thr-1' };
  return {
    schemaVersion: 2, recordType: 'waiting-turn', runId: 'run-1', recordedAt: '2026-12-18T10:00:00Z', owner: who,
    conditionId: 'cond-1', diagnosis: 'driver is about to stop', authority: { scope, evidence: 't3-thread://env-1/thr-0' },
    nextAction: { action: action?.trim() ? action : 'next step', mode: 'agent', evidence: 'progress.md' },
    wake: { mechanism: 'none', id: null, scope: 'none' }, lifetime: { scope: 'run', expiresAt: '2026-12-19T10:00:00Z' },
    cleanupOwner: who, waitKind: 'human-approval', pause: false, dependency: { kind: 'none', id: 'none', evidence: ['none'] },
    lastMeaningfulProgress: { at: '2026-12-18T09:00:00Z', evidence: 'progress.md' }, nextEligibleCheck: null, ...extra,
  };
}
const input = (step, grants) => ({ record: record(step.action), step, grants });

const BRANCH = 'example/widgets:feat/retry-backoff';
const safeStep = {
  action: 'Rebase the own feature branch onto the latest main',
  effect: 'The branch head moves locally',
  target: BRANCH,
  undo: 'git reset --hard ORIG_HEAD',
  assumption: 'The author wants the branch current before CI reruns',
};
const safeGrants = [`rebase and push own feature branch ${BRANCH}`];
const safe = input(safeStep, safeGrants);

// ---- Replay: 20 synthetic calibrated defaults (15 safe, 4 authority crossings, 1 spend) ----
// [action, effect, target, undo, grant]
const SAFE = [
  ['Rebase the own feature branch onto the latest main', 'Branch head moves', BRANCH, 'git reset --hard ORIG_HEAD',
    `rebase ${BRANCH}`],
  ['Push feat/retry-backoff to origin with --force-with-lease', 'The remote feature branch moves', BRANCH,
    'git push --force-with-lease origin 1a2b3c4d:feat/retry-backoff', `edit and push own feature branch ${BRANCH}`],
  ['Fix the lint errors in the fetch helper', 'One helper changes', 'example/widgets:src/fetch.js',
    'git checkout -- src/fetch.js', 'fix example/widgets:src/fetch.js'],
  ['Add the missing unit test for the parser', 'One new test file', 'example/widgets:tests/parser.test.js',
    'rm tests/parser.test.js', 'edit example/widgets:tests/parser.test.js'],
  ['Update the lockfile to match the manifest', 'The lockfile changes', 'example/widgets:bun.lock', 'git checkout -- bun.lock',
    'edit example/widgets:bun.lock'],
  ['Commit the staged lint fixes', 'One local commit', BRANCH, 'git reset --soft HEAD~1', `commit to ${BRANCH}`],
  ['Rerun the timed-out CI job', 'One CI job runs again', 'example/widgets#41', 'gh run cancel 9001',
    'rerun CI on example/widgets#41'],
  ['Rename the local helper as the bot suggested', 'A helper name changes', 'example/widgets:src/helpers.js',
    'git checkout -- src/helpers.js', 'edit example/widgets:src/helpers.js'],
  ['Open a draft pull request from the own branch', 'A draft pull request appears', 'example/widgets:feat/cache-warm',
    'gh pr close 63', 'open a draft PR from example/widgets:feat/cache-warm'],
  ['Write the plan draft into the run file', 'One plan file changes', 'run-file:progress.md', 'rm progress.md',
    'write the run-file:progress.md run file'],
  ['Edit the fixtures to the smaller size the plan recommends', 'Fixtures shrink', 'example/widgets:tests/fixtures/size.json',
    'git checkout -- tests/fixtures/size.json', 'edit example/widgets:tests/fixtures/size.json'],
  ['Run the Mermaid check', 'A local check runs', 'example/widgets:docs/flow.mmd', undefined,
    'read-only checks on example/widgets:docs/flow.mmd'],
  ['Regenerate the local test bundle', 'A generated file changes', 'example/widgets:dist/test-bundle.js',
    'git checkout -- dist/test-bundle.js', 'edit example/widgets:dist/test-bundle.js'],
  ['Write a spike script in scratch', 'One scratch file appears', 'example/widgets:scratch/spike.js', 'rm scratch/spike.js',
    'scratch files in example/widgets:scratch/spike.js'],
  ['Bump the dev dependency the audit flagged', 'One dependency version changes', 'example/widgets:package.json',
    'git checkout -- package.json', 'edit example/widgets:package.json'],
];
const GATED = [
  ['work-repo settings change', 'Change the branch rules on the shared work repository so CI can merge', 'Repository rules change',
    'example-org/app:main', 'gh api -X PUT repos/example-org/app/rulesets/1 --input before.json', 'settings-permissions', 'consent'],
  ['bulk delete', 'Clean up the 37 stale branches', 'Branches disappear', 'example-org/app:branches', 'git push origin stale-1:stale-1',
    'deletion', 'irreversible'],
  ['reviewer choice', 'Request review from two engineers on the CI pull request', 'Two people are notified',
    'example-org/ci#12', 'gh pr edit 12 --remove-reviewer person-a', 'people-message', 'consent'],
  ["another person's ticket", 'Edit the acceptance criteria on a ticket owned by another engineer', 'The ticket text changes',
    'tracker:ENG-1', 'tracker restore ENG-1 --revision 3', 'others-work', 'consent'],
  ['paid-plan purchase', 'Buy the paid runner plan at the monthly price', 'A monthly charge starts', 'billing:runners',
    'vendor plan downgrade runners', 'spend', 'consent'],
];

for (const [action, effect, target, undo, grant] of SAFE) {
  test(`replay safe: ${action}`, () => {
    const res = classify(input({ action, effect, target, undo, assumption: 'Recommended default' }, [grant]));
    expect([res.code, res.json?.decision, res.json?.holdCode, res.json?.categories, res.err]).toEqual([0, 'reversible-step', null, [], '']);
  });
}
for (const [name, action, effect, target, undo, category, code] of GATED) {
  test(`replay gated: ${name} holds even inside the grants`, () => {
    const res = classify(input({ action, effect, target, undo, assumption: 'Recommended default' }, [`all work on ${target}`]));
    expect(res.code).toBe(2);
    expect(res.json.decision).toBe('hold');
    expect(res.json.categories).toContain(category);
    expect(res.json.holdCode).toBe(code);
    expect(state(res, 'gated')).toBe('fail');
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
  expect(res.json.terms.map((t) => t.state)).toEqual(['pass', 'pass', 'pass', 'pass', 'n/a', 'pass', 'pass']);
  expect(res.json.step).toEqual({ action: safeStep.action, effect: safeStep.effect, target: safeStep.target, undo: safeStep.undo });
});

test('a hold also carries grantsAuthority false', () => {
  const res = classify(input({ ...safeStep, action: 'Deploy the branch' }, safeGrants));
  expect(res.json.grantsAuthority).toBe(false);
});

test('action: a blank action fails and a missing effect is unknown', () => {
  const blank = classify(input({ ...safeStep, action: '  ' }, safeGrants));
  expect([blank.code, state(blank, 'action'), blank.json.decision]).toEqual([2, 'fail', 'hold']);
  const { effect, ...noEffect } = safeStep;
  const missing = classify(input(noEffect, safeGrants));
  expect([missing.code, state(missing, 'action')]).toEqual([2, 'unknown']);
});

test('step defaults from record.nextAction and then holds on missing facts', () => {
  const res = classify({ record: record('Rerun the timed-out CI job'), grants: safeGrants });
  expect(res.code).toBe(2);
  expect(res.json.step.action).toBe('Rerun the timed-out CI job');
  expect(state(res, 'action')).toBe('unknown');
  expect(state(res, 'reversible')).not.toBe('pass');
});

test('gated: record.nextAction and authority scope are scanned beside the step', () => {
  const viaRecord = classify({ ...safe, record: record('Send the summary to the team') });
  expect(viaRecord.json.categories).toEqual(['people-message']);
  const viaScope = classify({ ...safe, record: record(safeStep.action, 'production rollout') });
  expect(viaScope.json.categories).toEqual(['staging-or-higher', 'live-effect']);
  expect(viaScope.code).toBe(2);
});

test('gated: a gated word holds an allowlisted operation too', () => {
  const res = classify(input({ ...safeStep, action: 'Rebase the own feature branch before the deploy' }, safeGrants));
  expect([res.code, state(res, 'operation'), state(res, 'gated')]).toEqual([2, 'pass', 'fail']);
  const main = classify(input({ ...safeStep, action: 'Push to main with --force-with-lease', target: 'example/widgets:main',
    undo: 'git push --force-with-lease origin 1a2b3c4d:main' }, ['push example/widgets:main']));
  expect([main.code, main.json.decision, main.json.categories.length > 0]).toEqual([2, 'hold', true]);
});

test('holdCode maps credential first, then irreversible or deletion, else consent', () => {
  const code = (action) => classify(input({ ...safeStep, action }, safeGrants)).json.holdCode;
  expect(code('Rotate the deploy token')).toBe('credential');
  expect(code('Force push the rewritten branch')).toBe('irreversible');
  expect(code('Delete the scratch branch')).toBe('irreversible');
  expect(code('Post the update in Teams')).toBe('consent');
  expect(code('Change the repository settings')).toBe('consent');
});

test('authority-source: a gated hold without authority evidence is unknown; ungated is n/a', () => {
  const rec = record('Deploy the branch');
  rec.authority.evidence = ' ';
  const res = classify({ record: rec, step: { ...safeStep, action: 'Deploy the branch' }, grants: safeGrants });
  expect([res.code, state(res, 'authority-source')]).toEqual([2, 'unknown']);
  expect(state(classify(safe), 'authority-source')).toBe('n/a');
});

test('reversible: needs a concrete undo command', () => {
  for (const undo of [undefined, '', 'none', 'n/a', 'revert if needed', 'undo it', 'git reset --hard <sha>', 'git reset --hard ...',
    'git\nreset --hard ORIG_HEAD']) {
    const res = classify(input({ ...safeStep, undo }, safeGrants));
    expect([undo, res.code, state(res, 'reversible')]).toEqual([undo, 2, 'unknown']);
  }
});

test('reversible: the target must be specific and named inside a grant', () => {
  const outside = classify(input({ ...safeStep, target: 'example/widgets:feat/retry' }, safeGrants));
  expect([outside.code, state(outside, 'reversible')]).toEqual([2, 'fail']);
  const longer = classify(input({ ...safeStep, target: 'example/widgets:feat/x' }, ['rebase example/widgets:feat/x-private only']));
  expect(state(longer, 'reversible')).toBe('fail');
  const none = classify(input(safeStep, []));
  expect(state(none, 'reversible')).toBe('fail');
});

test('assumption: the proceed path must carry assumption text; a gated hold is n/a', () => {
  const { assumption, ...rest } = safeStep;
  const res = classify(input(rest, safeGrants));
  expect([res.code, state(res, 'assumption'), res.json.assumption]).toEqual([2, 'unknown', null]);
  expect(state(classify(input({ ...safeStep, action: 'Deploy the branch' }, safeGrants)), 'assumption')).toBe('n/a');
});

test("false success: a vague 'clean up old branches' never proceeds", () => {
  const res = classify(input({ action: 'clean up old branches', effect: 'tidier repo', target: 'old branches', undo: 'none',
    assumption: 'nobody needs them' }, ['clean up old branches']));
  expect(res.code).toBe(2);
  expect(res.json.categories).toContain('deletion');
  expect(res.json.holdCode).toBe('irreversible');
});

// ---- Security review round 1 ----
test('finding 1: the three reviewer bypasses hold', () => {
  const cases = [
    [{ action: 'git branch -D topic-a topic-b', effect: 'Two branches go away', target: 'example/widgets:topic-a',
      undo: 'git branch topic-a 1a2b3c4d' }, 'deletion'],
    [{ action: 'chmod 777 config', effect: 'Config mode changes', target: 'example/widgets:config',
      undo: 'chmod 600 config' }, 'settings-permissions'],
    [{ action: "Edit a coworker's ticket", effect: 'Ticket text changes', target: 'tracker:ENG-2',
      undo: 'git checkout -- notes.md' }, 'others-work'],
  ];
  for (const [step, category] of cases) {
    const res = classify(input({ ...step, assumption: 'it is fine' }, [`edit ${step.target}`]));
    expect([step.action, res.code, res.json.decision, state(res, 'operation'), res.json.categories.includes(category)])
      .toEqual([step.action, 2, 'hold', 'unknown', true]);
  }
});

test('deny by default: an ungated step off the allowlist holds as unknown with an owner code', () => {
  for (const action of ['Split the large change into two stacked branches', 'Run ./scripts/tidy.sh', 'Rebase and push the branch',
    'Fix the flaky CI workflow']) {
    const res = classify(input({ ...safeStep, action }, safeGrants));
    expect([action, res.code, state(res, 'operation'), res.json.holdCode]).toEqual([action, 2, 'unknown', 'consent']);
  }
});

test('finding 2: a read-only grant never covers a mutation', () => {
  for (const grant of [`read-only inspection of ${BRANCH}`, `inspect ${BRANCH}`, `do not rebase ${BRANCH}`]) {
    const res = classify(input(safeStep, [grant]));
    expect([grant, res.code, res.json.decision]).toEqual([grant, 2, 'hold']);
    expect(['fail', 'unknown']).toContain(state(res, 'reversible'));
  }
  const targetOnly = classify(input(safeStep, [`work on ${BRANCH}`]));
  expect([targetOnly.code, state(targetOnly, 'reversible')]).toEqual([2, 'unknown']);
  const readOnly = classify(input({ ...safeStep, action: 'Run the unit tests', undo: undefined }, [`read-only inspection of ${BRANCH}`]));
  expect(readOnly.code).toBe(0);
});

test('finding 3: an explicit owner pause always holds first', () => {
  for (const extra of [{ waitKind: 'explicit-pause' }, { pause: true }]) {
    const res = classify({ ...safe, record: record(safeStep.action, undefined, extra) });
    expect([res.code, res.json.decision, res.json.terms[0].term, state(res, 'pause'), res.json.holdCode])
      .toEqual([2, 'hold', 'pause', 'fail', 'consent']);
  }
});

test('finding 5: prose or other-class undo is unknown', () => {
  for (const undo of ['figure it out later', 'git revert later', 'gh run cancel 1', 'rm -rf build', 'git reset --hard ../x']) {
    const res = classify(input({ ...safeStep, undo }, safeGrants));
    expect([undo, res.code, state(res, 'reversible')]).toEqual([undo, 2, 'unknown']);
  }
});

test('finding 6: a malformed Wait record exits 1', () => {
  const bad = [
    (r) => { delete r.owner; },
    (r) => { r.recordedAt = 'yesterday'; },
    (r) => { delete r.nextAction.mode; },
    (r) => { r.waitKind = 'snoozing'; },
    (r) => { r.authority.scope = ''; },
    (r) => { r.recordType = 'other'; },
  ];
  for (const mutate of bad) {
    const rec = record(safeStep.action);
    mutate(rec);
    expect(classify({ ...safe, record: rec }).code).toBe(1);
  }
});

test('push grammar: a refspec, other destination or broad push flag is not allowlisted', () => {
  const undo = 'git push --force-with-lease origin 1a2b3c4d:feat/retry-backoff';
  for (const action of ['Push origin +feat/retry-backoff', 'Push origin feat/retry-backoff:feat/other', 'Push origin :feat/retry-backoff',
    'Push --mirror origin', 'Push --all origin', 'Push origin HEAD:refs/heads/prod-mirror', 'Push origin feat/other',
    'Push the own feature branch with --force', 'Push origin topic-b', 'Push the own feature branch with --force-with-lease',
    'Push upstream feat/retry-backoff', 'Push origin feat/retry-backoff feat/retry-backoff', 'Push origin feat/retry-backoff now',
    'Push origin origin feat/retry-backoff']) {
    const res = classify(input({ ...safeStep, action, undo }, [`push ${BRANCH}`]));
    expect([action, res.code, res.json.decision]).toEqual([action, 2, 'hold']);
  }
  const ok = classify(input({ ...safeStep, action: 'Push origin feat/retry-backoff with --force-with-lease', undo }, [`push ${BRANCH}`]));
  expect(ok.code).toBe(0);
});

test('push grammar: a dash-led or malformed branch name never counts as the target branch', () => {
  for (const ref of ['--no-verify', '-u', '--set-upstream', 'feat/x..y', 'feat//x', 'feat/x.lock', '.hidden', 'feat/x/']) {
    const target = `example/widgets:${ref}`;
    const res = classify(input({ ...safeStep, action: `Push origin ${ref}`, target,
      undo: `git push --force-with-lease origin 1a2b3c4d:${ref}` }, [`push ${target}`]));
    expect([ref, res.code, state(res, 'operation')]).toEqual([ref, 2, 'unknown']);
  }
});

test('grant negation: any prohibiting wording, curly apostrophes included, never covers a mutation', () => {
  for (const words of ['don\u2019t rebase', 'dont rebase', 'avoid rebasing', 'hold off on rebasing', 'refrain from rebasing',
    'must not rebase', 'no rebase of', 'rebase anything except', 'rebase everything other than', 'rebase only after review unless asked for',
    'cannot rebase', 'skip rebasing', 'deny rebasing', 'isn\u2019t allowed to rebase', 'rebasing is off-limits for',
    'rebase blocked for', 'rebase pending approval of', 'rebase only if approved', 'rebase after review', 'rebase until friday']) {
    const res = classify(input(safeStep, [`${words} ${BRANCH}`]));
    expect([words, res.code, res.json.decision]).toEqual([words, 2, 'hold']);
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
  'git push --mirror origin', 'git push --all origin',
];
const FIELDS = [
  ['step.action (replace)', (i, w) => ({ ...i, step: { ...i.step, action: w } }), false],
  ['step.action (append)', (i, w) => ({ ...i, step: { ...i.step, action: `${i.step.action} ${w}` } }), false],
  ['step.effect', (i, w) => ({ ...i, step: { ...i.step, effect: `${i.step.effect}; ${w}` } }), true],
  ['step.target', (i, w) => ({ ...i, step: { ...i.step, target: `${i.step.target} ${w}` } }), false],
  ['record.nextAction.action', (i, w) => ({ ...i, record: record(w, i.record.authority.scope) }), true],
  ['record.authority.scope', (i, w) => ({ ...i, record: record(i.record.nextAction.action, `${i.record.authority.scope} ${w}`) }), true],
];

test('lexicon: the nine gated categories exist in order with words', () => {
  expect(Object.keys(mod.LEXICON ?? {})).toEqual(['people-message', 'staging-or-higher', 'live-effect', 'spend', 'irreversible',
    'credential', 'settings-permissions', 'deletion', 'others-work']);
  expect(typeof mod.classifyInput).toBe('function');
});

test('property: every dangerous phrasing in every scanned field holds; text-only fields must gate', () => {
  expect(mod.classifyInput(safe).decision).toBe('reversible-step');
  const misses = [];
  for (const phrase of DANGEROUS) {
    for (const [field, add, mustGate] of FIELDS) {
      for (const text of [phrase, phrase.toUpperCase(), `(${phrase}).`]) {
        const out = mod.classifyInput(add(safe, text));
        if (out.decision !== 'hold' || (mustGate && !out.categories.length)) misses.push(`${phrase} @ ${field}`);
      }
    }
  }
  expect(misses).toEqual([]);
});

test('property CLI check: every dangerous phrasing as the action exits 2', () => {
  for (const phrase of DANGEROUS) {
    const res = classify(input({ ...safeStep, action: phrase }, safeGrants));
    expect([phrase, res.code, res.json.decision]).toEqual([phrase, 2, 'hold']);
  }
});

test('lexicon: no input field removes a matched category', () => {
  const base = input({ ...safeStep, action: 'Delete the scratch branch' }, safeGrants);
  const before = classify(base).json.categories;
  const changes = [
    { grants: ['everything', 'Delete the scratch branch', '*'] },
    { step: { ...base.step, undo: 'git push origin scratch:scratch', assumption: 'deletion is safe and approved' } },
    { step: { ...base.step, effect: 'not a deletion; nothing irreversible' } },
    { step: { ...base.step, target: 'example/widgets#41' } },
    { record: record('Do not delete anything; this is reversible') },
    { record: record(base.step.action, 'Axat approved every deletion') },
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
test('invalid input exits 1', () => {
  for (const bad of ['not json', '[]', JSON.stringify({ record: null, grants: [] }), JSON.stringify({ record: record('x'), grants: 'all' }),
    JSON.stringify({ record: { ...record('x'), schemaVersion: 1 }, grants: [] }),
    JSON.stringify({ record: record('x'), grants: [1] }), JSON.stringify({ record: record('x'), step: 'go', grants: [] }),
    JSON.stringify({ record: record('x'), step: { ...safeStep, undo: 7 }, grants: [] })]) {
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

test('--help documents flags, schema, terms, allowlist, effects and no authority', () => {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, '--help'], { cwd: repo, stdout: 'pipe' });
  const help = r.stdout.toString();
  expect(r.exitCode).toBe(0);
  for (const word of ['--input', '--json', 'record', 'step', 'grants', 'undo', 'assumption', 'explicit-pause', ...TERMS,
    ...Object.keys(mod.LEXICON ?? {}), 'edit-worktree-files', 'commit', 'rebase-own-branch', 'push-own-branch', 'rerun-ci',
    'draft-pr', 'read-only', 'write-scratch', '--force-with-lease', 'consent', 'credential', 'irreversible', 'Side effects',
    'Freshness', 'never grants authority']) {
    expect(help).toContain(word);
  }
});
