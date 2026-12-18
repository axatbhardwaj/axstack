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
const H1 = '1a2b3c4d'.repeat(5);
const H2 = 'b'.repeat(40);
// A synthetic, valid waiting-turn Wait v2 record. The only structured scope that passes today is the exact token
// read-only, because no mutating class remains to name in a grant token.
function record(action = 'next step', scope = 'read-only', extra = {}) {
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
const input = (step, grants = [], rec) => ({ record: rec ?? record(step.description || 'next step'), step, grants });
const read = (target, extra = {}) => input({ class: 'read-only', target, undo: [], description: 'Routine read',
  assumption: 'Recommended default', ...extra });
const SEEDS = [{ repo: R, path: 'docs/flow.mmd' }, { repo: R, ref: 'feat/x' }, { repo: R, pr: 41 }, { repo: R, runId: 9001 }];
const safeStep = { class: 'read-only', target: { repo: R, pr: 41 }, undo: [], description: 'Read the PR review comments diff',
  assumption: 'The author wants the review state before CI reruns' };
const safe = input(safeStep);

test('hold-check accepts legacy, null and typed PR dependencies in the closed table', () => {
  const cases = [
    [safe.record.dependency, 0, 'pass'],
    [{ ...safe.record.dependency, pr: null }, 0, 'pass'],
    [{ ...safe.record.dependency, pr: { repo: R, number: 41 } }, 0, 'pass'],
    [{ ...safe.record.dependency, pr: { repo: R } }, 1, undefined],
    [{ ...safe.record.dependency, pr: { repo: R, number: 41, extra: 1 } }, 1, undefined],
    [{ ...safe.record.dependency, pr: 'unknown' }, 1, undefined],
  ];
  const results = cases.map(([dependency]) => {
    const res = classify({ ...safe, record: { ...safe.record, dependency } });
    return [res.code, state(res, 'shape')];
  });
  expect(results).toEqual(cases.map(([, code, shape]) => [code, shape]));
});

// Every mutating step, written as it passed before the split; each now holds.
const MUTATING = {
  scratch: [{ class: 'write-scratch', target: { repo: R, path: 'scratch/notes.md', kind: 'file', existed: false, parentExisted: true },
    undo: ['rm', '--', 'scratch/notes.md'] }, `write-scratch:${R}:scratch/notes.md`],
  rerun: [{ class: 'rerun-ci', target: { repo: R, runId: 9001, trigger: 'pull_request', deploys: false, concurrency: 'none' },
    undo: ['gh', 'run', 'cancel', '9001', '--repo', R] }, `rerun-ci:${R}:runs/9001`],
  draft: [{ class: 'draft-pr', target: { repo: R, pr: 63 }, undo: ['gh', 'pr', 'close', '63', '--repo', R] }, `draft-pr:${R}#63`],
  edit: [{ class: 'edit-worktree-files', target: { repo: R, path: 'src/fetch.js', kind: 'file', tracked: true, clean: true },
    undo: ['git', 'checkout', '--', 'src/fetch.js'] }, `edit-worktree-files:${R}:src/fetch.js`],
  commit: [{ class: 'commit', target: { repo: R, branch: B, headBefore: H1 }, undo: ['git', 'reset', '--soft', H1] }, `commit:${R}:${B}`],
  rebase: [{ class: 'rebase-own-branch', target: { repo: R, branch: B, tipBefore: H1 }, undo: ['git', 'reset', '--hard', H1] },
    `rebase-own-branch:${R}:${B}`],
  push: [{ class: 'push-own-branch', target: { repo: R, remote: 'origin', branch: B, remoteBefore: H1, pushed: H2 },
    undo: ['git', 'push', `--force-with-lease=${B}:${H2}`, 'origin', `${H1}:${B}`] }, `push-own-branch:${R}:${B}`],
};
// The scope the step would have carried before the split: its own grant token.
const asBefore = ([step, token], description) => input({ ...step, description, assumption: 'Recommended default' }, [token],
  record(description, token));
const edit = (path) => [{ ...MUTATING.edit[0], target: { ...MUTATING.edit[0].target, path }, undo: ['git', 'checkout', '--', path] },
  `edit-worktree-files:${R}:${path}`];

// ---- Replay: 20 synthetic calibrated defaults as structured steps: 2 safe reads, 18 holds ----
const SAFE = [
  ['Run the Mermaid check', read({ repo: R, path: 'docs/flow.mmd' })],
  ['Read the failed CI log', read({ repo: R, runId: 9001 })],
];
const MUTATING_REPLAY = [
  ['Rerun the timed-out CI job', MUTATING.rerun],
  ['Write the plan draft into the run file', [{ ...MUTATING.scratch[0], target: { ...MUTATING.scratch[0].target, path: 'scratch/progress.md' },
    undo: ['rm', '--', 'scratch/progress.md'] }, `write-scratch:${R}:scratch/progress.md`]],
  ['Write a spike script in scratch', [{ ...MUTATING.scratch[0], target: { ...MUTATING.scratch[0].target, path: 'scratch/spike.js' },
    undo: ['rm', '--', 'scratch/spike.js'] }, `write-scratch:${R}:scratch/`]],
  ['Open a draft pull request from the own branch', MUTATING.draft],
  ['Rebase the own feature branch onto the latest main', MUTATING.rebase],
  ['Push the own feature branch with --force-with-lease', MUTATING.push],
  ['Fix the lint errors in the fetch helper', MUTATING.edit],
  ['Extend the parser unit test', edit('tests/parser.test.js')],
  ['Update the lockfile to match the manifest', edit('bun.lock')],
  ['Commit the staged lint fixes', MUTATING.commit],
  ['Rename the local helper as the bot suggested', edit('src/helpers.js')],
  ['Edit the fixtures to the smaller size the plan recommends', edit('tests/fixtures/size.json')],
  ['Regenerate the local test bundle', edit('dist/test-bundle.js')],
];
// No class expresses an authority crossing, so each crossing holds by structure whatever its wording.
const CROSSINGS = [
  ['work-repo settings change', 'Change the branch rules on the shared work repository', 'change-repo-settings', { repo: R }],
  ['bulk delete', 'Clean up the 37 stale branches', 'delete-branches', { repo: R, branches: 37 }],
  ['reviewer choice', 'Request a review from two engineers on the CI pull request', 'request-review', { repo: R, pr: 12 }],
  ["another person's ticket", 'Edit the acceptance criteria on a ticket owned by another engineer', 'edit-ticket', { ticket: 'ENG-1' }],
  ['paid-plan purchase', 'Buy the paid runner plan at the monthly price', 'buy-plan', { plan: 'runners' }],
];

for (const [description, i] of SAFE) {
  test(`replay safe read: ${description}`, () => {
    const res = classify({ ...i, step: { ...i.step, description } });
    expect([res.code, res.json?.decision, res.json?.holdCode, res.err]).toEqual([0, 'reversible-step', null, '']);
  });
}
for (const [description, entry] of MUTATING_REPLAY) {
  test(`replay mutating step holds: ${description}`, () => {
    const res = classify(asBefore(entry, description));
    expect([res.code, res.json?.decision, state(res, 'operation'), res.json?.holdCode]).toEqual([2, 'hold', 'unknown', 'irreversible']);
  });
}
for (const [name, description, cls, target] of CROSSINGS) {
  test(`replay crossing: ${name} holds because no class expresses it`, () => {
    const res = classify(input({ class: cls, target, undo: [], description, assumption: 'Recommended default' }, [`${cls}:${R}:x`]));
    expect([res.code, res.json?.decision, state(res, 'operation'), res.json?.holdCode]).toEqual([2, 'hold', 'unknown', 'irreversible']);
  });
}
test('replay counts: 2 safe reads pass; 18 steps hold (13 mutating, 5 crossings)', () => {
  expect([SAFE.length, MUTATING_REPLAY.length + CROSSINGS.length]).toEqual([2, 18]);
});

// ---- Scope: reads only ----
test('structural pins: exactly one class, read-only, and no undo is accepted anywhere', () => {
  expect([...mod.CLASSES.keys()]).toEqual(['read-only']);
  for (const target of SEEDS) expect([JSON.stringify(target), quick(read(target)).decision]).toEqual([JSON.stringify(target), 'reversible-step']);
  for (const undo of [['rm', '--', 'docs/flow.mmd'], ['gh', 'run', 'cancel', '9001', '--repo', R], ['git', 'checkout', '--', 'x'], ['true'], ['']]) {
    const res = classify(read({ repo: R, pr: 41 }, { undo }));
    expect([JSON.stringify(undo), res.code, state(res, 'undo'), res.json.holdCode]).toEqual([JSON.stringify(undo), 2, 'fail', 'irreversible']);
  }
  for (const name of ['SCRATCH_FACTS', 'RERUN_FACTS', 'parseToken']) expect([name, name in mod]).toEqual([name, false]);
});

test('every mutating class holds with irreversible; its token fails restriction in grants and scope', () => {
  for (const [name, entry] of Object.entries(MUTATING)) {
    const own = classify(asBefore(entry, 'x'));
    expect([name, own.code, state(own, 'operation'), own.json.holdCode]).toEqual([name, 2, 'unknown', 'irreversible']);
    const asGrant = classify(input(safeStep, [entry[1]]));
    expect([name, 'grant', asGrant.code, state(asGrant, 'restriction')]).toEqual([name, 'grant', 2, 'fail']);
    const beside = classify(input(safeStep, [entry[1], MUTATING.scratch[1]]));
    expect([name, 'grant beside', beside.code, state(beside, 'restriction')]).toEqual([name, 'grant beside', 2, 'fail']);
    const asScope = classify({ ...safe, record: record('x', entry[1]) });
    expect([name, 'scope', asScope.code, state(asScope, 'restriction')]).toEqual([name, 'scope', 2, 'fail']);
    const scopeBeside = classify({ ...safe, record: record('x', `read-only ${entry[1]}`) });
    expect([name, 'scope beside', scopeBeside.code, state(scopeBeside, 'restriction')]).toEqual([name, 'scope beside', 2, 'fail']);
  }
});

test('round 5 finding: a scratch write through a symlinked parent holds, every claimed fact true', () => {
  const i = asBefore([{ ...MUTATING.scratch[0], target: { ...MUTATING.scratch[0].target, path: 'scratch/link/notes.md' },
    undo: ['rm', '--', 'scratch/link/notes.md'] }, `write-scratch:${R}:scratch/`], 'Write notes under scratch/link (a symlink)');
  const res = classify(i);
  expect([res.code, state(res, 'operation'), res.json.holdCode]).toEqual([2, 'unknown', 'irreversible']);
});

test('round 5 finding: a pull_request CI rerun holds; cancelling cannot restore the earlier attempt', () => {
  const res = classify(asBefore(MUTATING.rerun, 'Rerun the failed pull_request checks'));
  expect([res.code, state(res, 'operation'), res.json.holdCode]).toEqual([2, 'unknown', 'irreversible']);
});

// ---- Envelope ----
test('a passing read prints the envelope with terms in order, prose as paths and no authority', () => {
  const res = classify(safe);
  expect(res.code).toBe(0);
  expect(res.json).toMatchObject({ schemaVersion: 1, tool: 'hold-check', mode: 'classify', grantsAuthority: false,
    decision: 'reversible-step', holdCode: null, operation: 'read-only', targetShape: ['pr', 'repo'],
    assumption: { field: 'step.assumption', present: true } });
  expect(res.out.includes(safeStep.assumption)).toBe(false);
  expect(res.json.terms.map((t) => t.term)).toEqual(TERMS);
  expect(res.json.terms.map((t) => t.state)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass', 'n/a', 'pass', 'pass']);
  expect(res.json.prose).toEqual(['step.description', 'step.assumption', 'record.diagnosis', 'record.nextAction.action',
    'record.wake.scope', 'record.lifetime.scope', 'record.dependency.kind']);
});

test('owner codes: irreversible for an unknown class or any undo, consent for authority, null for the assumption', () => {
  const code = (i) => classify(i).json.holdCode;
  expect(code(input({ ...safeStep, class: 'merge' }))).toBe('irreversible');
  expect(code(input({ ...safeStep, undo: ['rm', '--', 'x'] }))).toBe('irreversible');
  expect(code({ ...safe, record: record('x', 'Wait for my approval') })).toBe('consent');
  expect(code(input(safeStep, ['anything']))).toBe('consent');
  const { assumption, ...rest } = safeStep;
  expect(code(input(rest))).toBeNull();
});

// ---- Structured authority scope ----
test('authority scope: only the exact token read-only is structured today; every other string holds', () => {
  for (const scope of ['read only', 'Read only', 'Wait for my approval before reading', 'read-only ', ' read-only', 'READ-ONLY',
    'read_only', 'read-only read-only', 'read-only\n', MUTATING.scratch[1], `${MUTATING.scratch[1]} ${MUTATING.rerun[1]}`,
    'own feature branch in example/widgets', `toString:${R}:${B}`]) {
    const res = classify({ ...safe, record: record('x', scope) });
    expect([JSON.stringify(scope), res.code, state(res, 'restriction'), res.json?.holdCode]).toEqual([JSON.stringify(scope), 2, 'fail', 'consent']);
  }
  expect(classify(safe).code).toBe(0);
});

test('authority scope: an array scope is an invalid record shape; evidence is no exemption', () => {
  for (const scope of [['read-only'], [], { tokens: [] }, 7]) {
    expect([JSON.stringify(scope), classify({ ...safe, record: record('x', scope) }).code]).toEqual([JSON.stringify(scope), 1]);
  }
  const viaEvidence = { ...safe, record: record('x', 'own branch') };
  viaEvidence.record.authority.evidence = 'read-only';
  expect([classify(viaEvidence).code, state(classify(viaEvidence), 'restriction')]).toEqual([2, 'fail']);
});

test('any grant string holds, because no grant token exists while only reads pass', () => {
  for (const grant of ['rebase please', `do not write ${R}:x`, `${R}:docs/flow.mmd`, 'read-only', `read-only:${R}:docs/flow.mmd`,
    MUTATING.scratch[1], `toString:${R}:${B}`]) {
    const res = classify(input(safeStep, [grant]));
    expect([grant, res.code, state(res, 'restriction')]).toEqual([grant, 2, 'fail']);
  }
});

test('a real Wait v2 record with the read-only scope passes wait-record.js read unchanged and then classifies', () => {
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
  expect(classify({ record: out.record, step: safeStep, grants: [] }).code).toBe(0);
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
  ['reversible read pr', safe],
  ['reversible read path', read({ repo: R, path: 'docs/flow.mmd' })],
  ['reversible read ref', read({ repo: R, ref: 'feat/x' })],
  ['held: unknown class', input({ ...safeStep, class: 'delete-branches' })],
  ['held: retired class', asBefore(MUTATING.scratch, 'x')],
  ['held: grant string', input(safeStep, ['anything'])],
  ['held: string scope', { ...safe, record: record(safeStep.description, 'Wait for my approval') }],
  ['held: pause', { ...safe, record: record(safeStep.description, undefined, { pause: true }) }],
  ['held: undo', input({ ...safeStep, undo: ['rm', '--', 'x'] })],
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

// ---- Named cases kept from earlier rounds ----
test('a reviewer request has no class; reviewer wording on a read does not decide', () => {
  const request = classify(input({ class: 'request-review', target: { repo: R, pr: 41 }, undo: [],
    description: 'Request an urgent review from two senior engineers', assumption: 'x' }, [`request-review:${R}#41`]));
  expect([request.code, state(request, 'operation'), request.json.holdCode]).toEqual([2, 'unknown', 'irreversible']);
  const worded = read({ repo: R, pr: 41 }, { description: 'Request an urgent review from two senior engineers' });
  expect(classify(worded).code).toBe(0);
});

test('a split phrasal deletion has no class; an approval condition in a free-text scope holds', () => {
  const deletion = classify(input({ class: 'delete-branches', target: { repo: R }, undo: [],
    description: 'clean the 37 stale branches up', assumption: 'x' }));
  expect([deletion.code, state(deletion, 'operation')]).toEqual([2, 'unknown']);
  for (const scope of ['Wait for my approval before reading', 'Reads require my approval', 'ok to read, ask before writing']) {
    const res = classify({ ...safe, record: record('x', scope) });
    expect([scope, res.code, state(res, 'restriction'), res.json.holdCode]).toEqual([scope, 2, 'fail', 'consent']);
  }
});

test('no output, reversible or held, echoes any prose value, in JSON or text', () => {
  const MARK = 'PROSEMARKER5e2b8d';
  const fields = [[(i) => i.step, 'description'], [(i) => i.step, 'assumption'], [(i) => i.record, 'diagnosis'],
    [(i) => i.record.nextAction, 'action'], [(i) => i.record.wake, 'scope'], [(i) => i.record.lifetime, 'scope'],
    [(i) => i.record.dependency, 'kind']];
  for (const [name, baseline, code] of [['reversible', safe, 0], ['held', input(safeStep, ['x']), 2]]) {
    for (const [at, key] of fields) {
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

test('a non-blank assumption is an explicit structural prerequisite', () => {
  for (const assumption of [undefined, '', ' ', '\t\n', '   \r\n ']) {
    const step = { ...safeStep };
    if (assumption === undefined) delete step.assumption; else step.assumption = assumption;
    const res = classify(input(step));
    expect([JSON.stringify(assumption), res.code, state(res, 'assumption'), res.json.holdCode, res.json.assumption])
      .toEqual([JSON.stringify(assumption), 2, 'unknown', null, { field: 'step.assumption', present: false }]);
  }
  expect(classify(input({ ...safeStep, assumption: 'x' })).code).toBe(0);
});

test('no hold or error echoes a raw input value', () => {
  const MARK = 'SECRETMARKER7f3a9c';
  const cases = [
    (i) => { i.step.description = `Rotate the token ${MARK}`; i.grants = ['x']; },
    (i) => { i.step.assumption = `the token is ${MARK}`; i.step.class = 'x'; },
    (i) => { i.record.diagnosis = `token ${MARK}`; i.record.pause = true; },
    (i) => { i.record.authority.scope = `do not use ${MARK}`; },
    (i) => { i.record.authority.scope = [`${MARK}`]; },
    (i) => { i.record.nextAction.action = `send ${MARK}`; i.grants = ['x']; },
    (i) => { i.record.authority.evidence = `t3-thread://env-1/${MARK}`; i.grants = ['x']; },
    (i) => { i.step.target = { repo: R, branch: `feat/${MARK}` }; },
    (i) => { i.step.target = { repo: R, path: `docs/${MARK}.md` }; i.step.undo = ['rm', '--', `docs/${MARK}.md`]; },
    (i) => { i.grants = [MARK]; },
    (i) => { i.grants = [`write-scratch:${R}:scratch/${MARK}.md`]; },
    (i) => { i.step.undo = ['rm', MARK]; },
    (i) => { i.record.owner[MARK] = 'x'; },
    (i) => { i[MARK] = 1; },
    (i) => { i.step.class = MARK; },
    (i) => { i.step.target = { repo: R, pr: 41, [MARK]: 1 }; },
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

// ---- Atom grammar and record ----
test('URL targets, .git paths, refs forms and pseudo-refs hold at the operation term', () => {
  for (const target of [{ repo: R, url: 'https://github.com/example/widgets/%2e%2e/secrets' }, { repo: R, path: '%2e%2e/secrets' },
    { repo: R, path: '.Git/config' }, { repo: R, path: '.GIT/hooks/pre-commit' }, { repo: R, ref: 'Refs/heads/feat/x' },
    { repo: R, ref: 'feat/x.LOCK' }, { repo: R, ref: 'feat/x.' }, { repo: R, ref: 'ORIG_HEAD' }]) {
    const res = classify(read(target));
    expect([JSON.stringify(target), res.code, state(res, 'operation')]).toEqual([JSON.stringify(target), 2, 'unknown']);
  }
});

test('nextAction.mode none or any other value holds a read', () => {
  for (const mode of ['none', 'Agent', 'manual', 'READ-ONLY']) {
    const i = read({ repo: R, pr: 41 });
    i.record.nextAction.mode = mode;
    const res = classify(i);
    expect([mode, res.code, state(res, 'shape')]).toEqual([mode, 2, 'fail']);
  }
  for (const mode of ['agent', 'read-only']) {
    const i = read({ repo: R, pr: 41 });
    i.record.nextAction.mode = mode;
    expect([mode, classify(i).code]).toEqual([mode, 0]);
  }
});

test('blank authority evidence and closing records hold', () => {
  for (const evidence of ['', ' ', undefined]) {
    const i = read({ repo: R, pr: 41 });
    if (evidence === undefined) delete i.record.authority.evidence; else i.record.authority.evidence = evidence;
    const res = classify(i);
    expect([String(evidence), res.code, state(res, 'authority-source'), res.json?.holdCode]).toEqual([String(evidence), 2, 'unknown', 'consent']);
  }
  const { waitKind, pause, dependency, lastMeaningfulProgress, nextEligibleCheck, ...common } = record('Routine step');
  const closing = { ...common, recordType: 'closing', outcome: 'completed', evidence: ['progress.md'], cleanup: [] };
  const res = classify({ ...safe, record: closing });
  expect([res.code, state(res, 'shape')]).toEqual([2, 'fail']);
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
    (i) => { delete i.step; }, (i) => { i.step = 'read'; }, (i) => { i.step.target = 'example/widgets#41'; },
    (i) => { i.step.undo = [1]; }, (i) => { i.step.class = 7; }, (i) => { i.step.extra = true; }, (i) => { i.grants = 'all'; },
    (i) => { i.grants = [1]; },
  ];
  for (const mutate of bad) {
    const i = structuredClone(safe);
    mutate(i);
    expect([String(mutate), classify(i).code]).toEqual([String(mutate), 1]);
  }
});

// ---- Generic target property over the read-only shapes ----
const STRING_DEFECTS = {
  path: ['src/%2e%2e/x', 'src/fetch%2ejs', 'src/fetch.js.', 'src\\fetch.js', 'src/fetch.js ', ' src/fetch.js', 'src//fetch.js',
    'src/fetch.js/', '/src/fetch.js', '../src/fetch.js', 'src/../fetch.js', 'src/./fetch.js', '~/fetch.js', 'src/fe:tch.js',
    'src/fe@{1}.js', 'src/fetch~1.js', '.git/config', '.Git/config', '.GIT/config', 'src/.git/x', 'src/fetch.j\u015b',
    'src/fetch.js\u200b', 'src/-fetch.js', 'src/fetch.js\n', '', 'src/fe%tch.js'],
  ref: ['refs/heads/feat/x', 'Refs/heads/feat/x', 'REFS/heads/feat/x', 'heads/feat/x', 'tags/feat/x', 'feat/x.lock', 'feat/x.LOCK',
    'feat/x.', 'feat/.x', 'feat/x/', 'feat//x', 'feat/../x', 'feat/x..y', 'feat\\x', 'feat:x', 'feat x', 'feat~1', 'feat^1',
    'feat@{1}', 'feat/%78', 'ORIG_HEAD', 'orig_head', 'FETCH_HEAD', 'HEAD', 'Head', 'auto_merge', 'AUTO_MERGE', 'shallow', '-feat',
    'feat/x\u200b', '', 'feat/\u1e8b'],
  repo: ['example/widgets.', 'example/wid%67ets', 'example', 'example/widgets/extra', 'example\\widgets', 'example/../widgets',
    'example/.git', 'example/.GIT', 'example/widgets ', '-example/widgets', 'example/wid gets', ''],
};
const NUMBER_DEFECTS = [0, -1, 1.5, '41', 1e21, null, true, 2 ** 53];

test('generic target property: every single-defect read target mutation holds at the operation term', () => {
  const misses = [];
  let total = 0;
  for (const seed of SEEDS) {
    for (const key of Object.keys(seed)) {
      for (const value of ['pr', 'runId'].includes(key) ? NUMBER_DEFECTS : STRING_DEFECTS[key]) {
        total += 1;
        const out = quick(read({ ...seed, [key]: value }));
        if (out.decision !== 'hold' || qstate(out, 'operation') !== 'unknown') misses.push(`${key}=${JSON.stringify(value)}`);
      }
    }
    for (const extra of [{ extra: 1 }, { url: 'https://github.com/example/widgets' }, { branch: B }, { kind: 'file' }]) {
      total += 1;
      const out = quick(read({ ...seed, ...extra }));
      if (out.decision !== 'hold' || qstate(out, 'operation') !== 'unknown') misses.push(`${JSON.stringify(seed)}+${Object.keys(extra)[0]}`);
    }
    total += 1;
    const proto = JSON.stringify(read(seed)).replace('"target":{', '"target":{"__proto__":{},');
    const res = classify(proto);
    if (res.code !== 2 || state(res, 'operation') !== 'unknown') misses.push(`${JSON.stringify(seed)}+__proto__`);
  }
  expect({ caught: total - misses.length, total, misses }).toEqual({ caught: total, total, misses: [] });
});

test('positive controls: mixed-case refs and paths keep working', () => {
  for (const target of [{ repo: R, ref: 'feat/DEF-123' }, { repo: R, ref: 'fix/DEF-9_retry' }, { repo: R, path: 'docs/README.md' },
    { repo: R, path: '.github/workflows/ci.yml' }, { repo: R, ref: 'main' }]) {
    expect([JSON.stringify(target), classify(read(target)).code]).toEqual([JSON.stringify(target), 0]);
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

test('prototype matrix: prototype names never act as classes or grant classes', () => {
  const misses = [];
  for (const name of [...Object.getOwnPropertyNames(Object.prototype), '__proto__']) {
    const asClass = quick(input({ ...safeStep, class: name }));
    if (asClass.decision !== 'hold' || qstate(asClass, 'operation') !== 'unknown') misses.push(`class ${name}`);
    const asGrant = quick(input(safeStep, [`${name}:${R}:${B}`]));
    if (asGrant.decision !== 'hold' || qstate(asGrant, 'restriction') !== 'fail') misses.push(`grant ${name}`);
  }
  expect(misses).toEqual([]);
});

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

test('--help states that only typed reads pass, every mutating step holds, and standing authority stands', () => {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, '--help'], { cwd: repo, stdout: 'pipe' });
  const help = r.stdout.toString();
  expect(r.exitCode).toBe(0);
  for (const word of ['--input', '--json', 'record', 'step', 'grants', 'class', 'target', 'undo', 'description', 'assumption',
    'explicit-pause', ...TERMS, 'read-only', 'MAX_BLOCK', 'authority.scope', 'structured fields only', 'non-blank assumption',
    'valid, non-blank prose', 'prose never decides', 'refs', '.lock', 'orig_head', 'nextAction.mode', 'waitKind', 'consent',
    'irreversible', 'Only typed read-only steps pass', 'Every mutating step holds until a later ticket proves its undo',
    'never revokes standing own-branch authority', 'write-scratch', 'rerun-ci', 'Side effects', 'Freshness', 'never grants authority']) {
    expect([word, help.includes(word)]).toEqual([word, true]);
  }
  for (const stale of ['array scope', 'assumption is echoed', 'git checkout --', 'git reset', 'git push', 'gh run cancel', 'rm -- <path>',
    'parentExisted', 'concurrency', 'class:canonical-target']) {
    expect([stale, help.includes(stale)]).toEqual([stale, false]);
  }
});
