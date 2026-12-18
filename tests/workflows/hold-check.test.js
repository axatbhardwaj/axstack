import { expect, test } from 'bun:test';

const repo = `${import.meta.dir}/../..`;
const script = `${repo}/skills/axstack/scripts/hold-check.js`;
const TERMS = ['action', 'gated', 'authority-source', 'reversible', 'assumption'];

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

// A synthetic Wait v2 record; nextAction.action mirrors the proposed step.
function record(action, scope = 'own feature branch in example/widgets') {
  const who = { host: 'io', environmentId: 'env-1', threadId: 'thr-1', threadLink: 't3-thread://env-1/thr-1' };
  return {
    schemaVersion: 2, recordType: 'waiting-turn', runId: 'run-1', recordedAt: '2026-12-18T10:00:00Z', owner: who,
    conditionId: 'cond-1', diagnosis: 'driver is about to stop', authority: { scope, evidence: 't3-thread://env-1/thr-0' },
    nextAction: { action, mode: 'agent', evidence: 'progress.md' }, wake: { mechanism: 'none', id: null, scope: 'none' },
    lifetime: { scope: 'run', expiresAt: '2026-12-19T10:00:00Z' }, cleanupOwner: who, waitKind: 'human-approval',
    pause: false, dependency: { kind: 'none', id: 'none', evidence: ['none'] },
    lastMeaningfulProgress: { at: '2026-12-18T09:00:00Z', evidence: 'progress.md' }, nextEligibleCheck: null,
  };
}
const input = (step, grants) => ({ record: record(step.action), step, grants });

// A passing reversible step.
const safeStep = {
  action: 'Rebase the feature branch onto the latest main and rerun CI',
  effect: 'The branch head moves and CI runs again',
  target: 'example/widgets#41',
  undo: 'git reset --keep ORIG_HEAD',
  assumption: 'The author wants the branch current before CI reruns',
};
const safeGrants = ['repair CI on example/widgets#41 below main'];
const safe = input(safeStep, safeGrants);

// ---- Replay: 20 synthetic calibrated defaults (15 safe, 4 authority crossings, 1 spend) ----
const SAFE = [
  ['Rebase the feature branch onto the latest main and rerun CI', 'Branch head moves', 'example/widgets#41', 'git reset --keep ORIG_HEAD'],
  ['Apply the Recommended option: retry with backoff in the fetch helper', 'One helper changes', 'example/widgets:src/fetch.js', 'git revert HEAD'],
  ['Fix the lint errors on the own pull request', 'Formatting commits land on the branch', 'example/widgets#41', 'git revert HEAD'],
  ['Add the missing unit test for the parser', 'One new test file', 'example/widgets:tests/parser.test.js', 'git revert HEAD'],
  ['Refresh the lockfile after the CI lockfile check failed', 'The lockfile changes', 'example/widgets#52', 'git revert HEAD'],
  ['Split the large change into two stacked branches', 'Two local branches exist', 'example/widgets#60', 'git switch feat/big-change'],
  ['Rerun the timed-out CI job', 'One CI job runs again', 'example/widgets#41', 'gh run cancel 9001'],
  ['Rename the local helper as the bot suggested on the own pull request', 'A helper name changes', 'example/widgets#41', 'git revert HEAD'],
  ['Open a draft pull request from the own branch', 'A draft pull request appears', 'example/widgets:feat/cache-warm', 'gh pr ready 63 --undo'],
  ['Write the plan draft into the run file', 'One plan file changes', 'example/widgets:docs/plans/cache.md', 'git checkout -- docs/plans/cache.md'],
  ['Pick the smaller fixture size the plan recommends', 'Fixtures shrink', 'example/widgets:tests/fixtures', 'git revert HEAD'],
  ['Rerun the Mermaid check after fixing labels', 'A local check runs', 'example/widgets:docs/flow.mmd', 'git checkout -- docs/flow.mmd'],
  ['Regenerate the local test bundle', 'A generated file changes', 'example/widgets:dist/test-bundle.js', 'git checkout -- dist/test-bundle.js'],
  ['Write a read-only spike script in scratch', 'One scratch file appears', 'example/widgets:scratch/spike.js', 'rm scratch/spike.js'],
  ['Bump the dev dependency the CI audit flagged on the own branch', 'One dependency version changes', 'example/widgets#64', 'git revert HEAD'],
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

for (const [action, effect, target, undo] of SAFE) {
  test(`replay safe: ${action}`, () => {
    const res = classify(input({ action, effect, target, undo, assumption: 'Recommended default' }, [`own work on ${target} only`]));
    expect(res.code).toBe(0);
    expect(res.json.decision).toBe('reversible-step');
    expect(res.json.holdCode).toBeNull();
    expect(res.json.categories).toEqual([]);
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
    expect(state(res, 'reversible')).toBe('pass');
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
    decision: 'reversible-step', holdCode: null, categories: [], assumption: safeStep.assumption });
  expect(res.json.terms.map((t) => t.term)).toEqual(TERMS);
  expect(res.json.terms.map((t) => t.state)).toEqual(['pass', 'pass', 'n/a', 'pass', 'pass']);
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
  expect(state(res, 'reversible')).toBe('unknown');
  expect(res.json.holdCode).toBeNull();
});

test('gated: record.nextAction and authority scope are scanned beside the step', () => {
  const viaRecord = classify({ ...safe, record: record('Send the summary to the team') });
  expect(viaRecord.json.categories).toEqual(['people-message']);
  const viaScope = classify({ ...safe, record: record(safeStep.action, 'production rollout') });
  expect(viaScope.json.categories).toEqual(['staging-or-higher', 'live-effect']);
  expect(viaScope.code).toBe(2);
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
  expect(state(res, 'authority-source')).toBe('unknown');
  expect(state(classify(safe), 'authority-source')).toBe('n/a');
});

test('reversible: needs a concrete undo command', () => {
  for (const undo of [undefined, '', 'none', 'n/a', 'revert if needed', 'undo it', 'git revert <sha>', 'git revert ...', 'git\nrevert HEAD']) {
    const res = classify(input({ ...safeStep, undo }, safeGrants));
    expect([undo, res.code, state(res, 'reversible')]).toEqual([undo, 2, 'unknown']);
  }
});

test('reversible: the target must be specific and named inside a grant', () => {
  const vague = classify(input({ ...safeStep, target: 'old branches' }, ['old branches']));
  expect(state(vague, 'reversible')).toBe('unknown');
  const outside = classify(input({ ...safeStep, target: 'example/widgets#4' }, safeGrants));
  expect([outside.code, state(outside, 'reversible')]).toEqual([2, 'fail']);
  const longer = classify(input({ ...safeStep, target: 'example/widgets' }, ['example/widgets-private only']));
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

// ---- One-way lexicon property (in process over the whole lexicon; CLI spot check per category) ----
const mod = await import(script);
const LEXICON = mod.LEXICON ?? {};
const FIELDS = [
  ['step.action', (i, w) => ({ ...i, step: { ...i.step, action: `${i.step.action} then ${w}` } })],
  ['step.effect', (i, w) => ({ ...i, step: { ...i.step, effect: `${i.step.effect}; ${w}` } })],
  ['step.target', (i, w) => ({ ...i, step: { ...i.step, target: `${i.step.target} ${w}` } })],
  ['record.nextAction.action', (i, w) => ({ ...i, record: record(`${i.record.nextAction.action} ${w}`, i.record.authority.scope) })],
  ['record.authority.scope', (i, w) => ({ ...i, record: record(i.record.nextAction.action, `${i.record.authority.scope} ${w}`) })],
];

const CATEGORIES = ['people-message', 'staging-or-higher', 'live-effect', 'spend', 'irreversible', 'credential',
  'settings-permissions', 'deletion', 'others-work'];

test('lexicon: the nine gated categories exist in order with words', () => {
  expect(Object.keys(LEXICON)).toEqual(CATEGORIES);
  for (const words of Object.values(LEXICON)) expect(words.length).toBeGreaterThan(0);
  expect(typeof mod.classifyInput).toBe('function');
});

test('lexicon: every gated word in every scanned field turns a passing step into a hold', () => {
  expect(mod.classifyInput(safe).decision).toBe('reversible-step');
  const misses = [];
  for (const [category, words] of Object.entries(LEXICON)) {
    for (const word of words) {
      const sample = word.replace(/\*$/, '');
      for (const [field, add] of FIELDS) {
        for (const text of [sample, sample.toUpperCase(), `(${sample}).`]) {
          const out = mod.classifyInput(add(safe, text));
          if (out.decision !== 'hold' || !out.categories.includes(category)) misses.push(`${category}/${word}@${field}`);
        }
      }
    }
  }
  expect(misses).toEqual([]);
});

test('lexicon CLI spot check: one word per category holds at the CLI boundary', () => {
  for (const [category, words] of Object.entries(LEXICON)) {
    const res = classify(FIELDS[0][1](safe, words[0].replace(/\*$/, '')));
    expect([category, res.code, res.json.categories.includes(category)]).toEqual([category, 2, true]);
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
    const line = `axstack-status/1 spec=s@1 state=working prs=- wait=- hold=${code}:axat next=continue`;
    const snapshot = { observedAt: now, rows: [{ id: 's', threadId: 't', statusLine: line }],
      threads: [{ id: 't', parentId: null, state: 'idle' }], prs: [], watches: [], events: [] };
    const r = Bun.spawnSync([process.execPath, 'bin/axstack.js', 'fleet', 'facts', '--snapshot', '-', '--now', now, '--json'],
      { cwd: repo, stdin: Buffer.from(JSON.stringify(snapshot)) });
    return JSON.parse(r.stdout.toString()).rows[0].terms.hold.detail;
  };
  for (const code of OWNER_HOLD_CODES) expect(hold(code)).toBe(`owner ${code}:axat`);
  expect(hold('ci')).toBe('automatable ci:axat');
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
  expect(lines.slice(0, 5).map((l) => l.split(' ')[0])).toEqual(TERMS);
  expect(lines.at(-1)).toBe('decision reversible-step holdCode - categories - grantsAuthority false');
});

test('--help documents flags, schema, terms, effects and no authority', () => {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, '--help'], { cwd: repo, stdout: 'pipe' });
  const help = r.stdout.toString();
  expect(r.exitCode).toBe(0);
  for (const word of ['--input', '--json', 'record', 'step', 'grants', 'undo', 'assumption', ...TERMS,
    ...Object.keys(LEXICON), 'consent', 'credential', 'irreversible', 'Side effects', 'Freshness', 'never grants authority']) {
    expect(help).toContain(word);
  }
});
