import { expect, spyOn, test } from 'bun:test';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync,
  readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { main as recordDecisions } from
  '../../skills/axstack/scripts/decision-record.js';
import { collect, parseRequest } from '../../skills/axstack/scripts/forge-collect.js';
import { CLASSES, classifyInput } from '../../skills/axstack/scripts/hold-check.js';
import { githubPrUrl } from '../../skills/axstack/scripts/lib/strict-input.js';
import { parseExpect } from
  '../../skills/axstack/scripts/tracker-receipt.js';
import { MAX_BLOCK } from '../../skills/axstack/scripts/wait-record.js';
import { makeTempDir } from '../temp-dir.js';
import { applyLookalike, LOOKALIKES } from './fixtures/strict-input-lookalikes.js';

// Integration fixture over the real helper CLIs; every value is synthetic, and a stub gh on PATH is the forge.
const repo = `${import.meta.dir}/../..`;
const script = `${repo}/skills/axstack/scripts/handoff-check.js`;
const TERMS = ['hold', 'tracker', 'consent', 'forge', 'record'];
const R = 'sample-dev/sample-repo';
const SECRET = 'SECRET-SENTINEL-93';
const mod = await import(script);

const root = makeTempDir(join(process.env.TMPDIR ?? '/tmp', 'axstack-handoff-check-'));
let seq = 0;
const runDir = () => { const dir = join(root, `run-${++seq}`); mkdirSync(dir, { mode: 0o700 }); return dir; };

// ---- forge stub: answers the requested PR and logs each call's host, repo, number and leaked enterprise vars.
const STUB = `#!/bin/sh
owner=; name=; number=
for a in "$@"; do case "$a" in owner=*) owner=\${a#owner=};; name=*) name=\${a#name=};; number=*) number=\${a#number=};; esac; done
echo "$1 $2 host=\${GH_HOST:-unset} repo=$owner/$name pr=$number enterprise=\${GH_ENTERPRISE_TOKEN:+set} ghrepo=\${GH_REPO:+set}" >> "$STUB_DIR/calls"
sed -e "s#__REPO__#$owner/$name#g" -e "s#__NUM__#$number#g" "$STUB_DIR/out"
exit "$(cat "$STUB_DIR/code")"
`;
const call = (pr = 7, name = R) => `api graphql host=github.com repo=${name} pr=${pr} enterprise= ghrepo=`;
const bin = join(root, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'gh'), STUB, { mode: 0o700 });
const HEAD = 'a'.repeat(40);
const page = (nodes) => ({ pageInfo: { hasNextPage: false }, nodes });
// forge-collect checks that each read returns the requested number, nameWithOwner and url, so the stub fills them in.
const pullRequest = () => ({ number: '__NUM__', url: 'https://github.com/__REPO__/pull/__NUM__', headRefOid: HEAD, baseRefOid: 'b'.repeat(40),
  baseRefName: 'dev', body: 'Synthetic change.', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
  reviewDecision: 'APPROVED', isMergeQueueEnabled: false, autoMergeRequest: null, mergeQueueEntry: null, reviewRequests: page([]),
  reviews: page([{ id: 'rv1', state: 'APPROVED', body: 'ok', submittedAt: '2026-12-18T09:00:00Z', author: { login: 'reviewer-one', __typename: 'User' },
    commit: { oid: HEAD } }]), comments: page([]), reviewThreads: page([{ isResolved: true }]), commits: { nodes: [{ commit: { oid: HEAD,
    statusCheckRollup: { contexts: page([{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED',
      conclusion: 'SUCCESS', startedAt: '2026-01-01T00:00:00Z' }]) } } }] } });
const gql = () => JSON.stringify({ data: { repository: { nameWithOwner: '__REPO__', pullRequest: pullRequest() } } })
  .replace('"number":"__NUM__"', '"number":__NUM__');
function forgeStub(dir, { code = 0, out = gql() } = {}) {
  const stub = join(dir, 'stub');
  mkdirSync(stub);
  for (const [name, text] of [['out', out], ['code', String(code)]]) writeFileSync(join(stub, name), text);
  return stub;
}

// ---- hold-check: a synthetic waiting-turn Wait v2 record with no PR dependency ----
const who = { host: 'io', environmentId: 'env-alpha', threadId: 'thr-alpha', threadLink: 't3-thread://env-alpha/thr-alpha' };
const record = (scope = 'read-only', extra = {}) => ({
  schemaVersion: 2, recordType: 'waiting-turn', runId: 'run-alpha', recordedAt: '2026-12-18T10:00:00Z', owner: { ...who },
  conditionId: 'cond-alpha', diagnosis: 'driver is about to stop', authority: { scope, evidence: 't3-thread://env-alpha/thr-zero' },
  nextAction: { action: 'next step', mode: 'agent', evidence: 'progress' }, wake: { mechanism: 'named-external-check', id: 'sched-alpha',
    scope: 'nightly check' }, lifetime: { scope: 'run', expiresAt: '2026-12-19T10:00:00Z' }, cleanupOwner: { ...who }, waitKind: 'human-approval',
  pause: false, dependency: { kind: 'none', id: 'none', evidence: ['none', 'progress'], pr: null },
  lastMeaningfulProgress: { at: '2026-12-18T09:00:00Z', evidence: 'progress' }, nextEligibleCheck: null, ...extra });
const step = { class: 'read-only', target: { repo: R, path: 'docs/flow.md' }, undo: [], description: 'Read the flow notes',
  assumption: 'The recommended default holds' };
const readHold = { record: record(), step, grants: [] };
// A read under a non-read-only scope holds with holdCode consent: the run needs the owner's consent.
const consentHold = { record: record('merge-into-dev'), step: { ...step, target: { repo: R, ref: 'dev' } }, grants: [] };
// A typed PR wait: dependency.pr names PR 7, and its id and the step target agree.
const PR7 = `https://github.com/${R}/pull/7`;
const PR8 = `https://github.com/${R}/pull/8`;
const prStep = (name = R, pr = 7) => ({ ...step, target: { repo: name, pr }, description: 'Read the PR state' });
// wake.id stays the canonical PR 7 URL, so that validateWaitRecord's PR-watch rule never masks a dependency.id case.
const prRecord = (scope = 'read-only', pr = { repo: R, number: 7 }, id = PR7) => record(scope, { waitKind: 'own-pr-ci-review',
  wake: { mechanism: 'native-event', id: PR7, scope: 'PR watch' }, dependency: { kind: 'own-pr', id, evidence: ['none', 'progress'], pr } });
const prHold = { record: prRecord(), step: prStep(), grants: [] };

// ---- tracker-receipt: a fresh complete personal GitHub read ----
const EXPECT = `github:${R}#7`;
const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
const receipt = () => ({ system: 'github', via: 'gh', account: 'sample-dev', scope: 'personal',
  item: { id: '7', url: `https://github.com/${R}/issues/7`, updatedAt: ago(3600) }, readAt: ago(60), complete: true,
  links: [`https://github.com/${R}/issues/7`] });
const LINEAR = 'linear:example/ABC-12';
const LINEAR_URL = 'https://linear.app/example/issue/ABC-12/sample-task';
const linearReceipt = () => ({ system: 'linear', via: 'executor', account: 'work-bot@example.test', scope: 'work',
  item: { id: 'ABC-12', url: LINEAR_URL, updatedAt: ago(3600) }, readAt: ago(60), complete: true, links: [LINEAR_URL] });

// ---- consent-ref: the owner's whole saved message from a captured thread read ----
const QUOTE = `You may merge ${R} into dev without asking again.`;
const consent = (quote = QUOTE) => ({ reference: { action: 'merge', repo: R, target: 'dev', quote,
  source: { threadId: 'thread-owner-1', messageId: 'msg-1' }, expiresAt: '2999-12-31T00:00:00Z' },
  request: { threadId: 'thread-owner-1', view: 'messages', afterPosition: -1 }, read: { thread: { threadId: 'thread-owner-1' }, hasMore: false,
    items: [{ position: 1, visibility: 'local', sourceThreadId: 'thread-owner-1', itemId: 'item-1', runId: 'run-0', messageId: 'msg-1',
      createdBy: 'user', creationSource: 'web', type: 'user_message', status: 'completed', title: null, text: QUOTE, textTruncated: false,
      nextTextOffset: null, updatedAt: '2026-12-17T09:00:00Z' }] } });

const decision = (id = 'merge-into-dev') => ({ id, state: 'open', summary: 'Merge the reviewed PR into dev', source: '',
  scope: `${R} run`, revision: '1' });

// Run the CLI once and read back its terms, the logged gh calls and the persisted decision ids.
function check(input, { dir = runDir(), stub, args = ['--json'],
  env = {}, store = join(dir, 'decisions.json'), prefix = [] } = {}) {
  const stubDir = stub ?? forgeStub(dir);
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(typeof input === 'string' ? input : JSON.stringify(input));
  const command = [process.execPath, '--no-env-file', script, 'check',
    '--input', '-', '--decisions', store, ...args];
  const r = Bun.spawnSync([...prefix, ...command], {
    cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_DIR: stubDir, ...env }, stdin: bytes, stdout: 'pipe', stderr: 'pipe' });
  const out = r.stdout.toString();
  let json = null;
  try { json = JSON.parse(out); } catch { json = null; }
  const terms = Object.fromEntries((json?.terms ?? []).map((t) => [t.term, t]));
  const states = Object.fromEntries(Object.entries(terms).map(([k, t]) => [k, t.state]));
  const calls = existsSync(join(stubDir, 'calls')) ? readFileSync(join(stubDir, 'calls'), 'utf8').trim().split('\n') : [];
  const persisted = existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')).decisions.map((d) => d.id) : [];
  return { code: r.exitCode, out, err: r.stderr.toString(), json, terms, states, store, dir, calls, persisted };
}

test('help documents the flags, input schema, term order, typed scope, files and services touched, and no authority', () => {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, '--help']);
  const text = r.stdout.toString();
  expect(r.exitCode).toBe(0);
  for (const s of ['--input', '--decisions', '--json', 'hold-check.js', 'tracker-receipt.js', 'consent-ref.js', 'forge-collect.js',
    'decision-record.js', 'gh api graphql', 'GH_HOST', 'Freshness', 'never a grant', 'never grants authority', 'Exit codes',
    'scope not compared here', 'dependency.pr', 'dependency.id', 'parseRequest', 'legacy', 'The retired forge key', 'Trust boundary', TERMS.join(', ')]) {
    expect(text).toContain(s);
  }
});

test('check keeps its text and JSON output for a read', () => {
  const input = { hold: readHold, decisions: [decision()] };
  const terms = [
    { term: 'hold', state: 'pass', evidence: { exit: 0, failed: [],
      unknown: [], decision: 'reversible-step', holdCode: null } },
    { term: 'tracker', state: 'n/a', evidence: 'no tracker question' },
    { term: 'consent', state: 'n/a',
      evidence: 'no hold needs consent' },
    { term: 'forge', state: 'n/a', evidence: 'dependency.pr is null' },
    { term: 'record', state: 'pass', evidence: { exit: 0, failed: [],
      unknown: [], written: true, added: ['merge-into-dev'] } },
  ];
  const json = check(input);
  expect(json.code).toBe(0);
  expect(json.out).toBe(JSON.stringify({ schemaVersion: 1,
    tool: 'handoff-check', mode: 'check', terms,
    grantsAuthority: false }) + '\n');
  const text = check(input, { args: [] });
  expect(text.code).toBe(0);
  expect(text.out).toBe(terms.map(({ term, state, evidence }) =>
    `${term} ${state} ${JSON.stringify(evidence)}\n`).join('')
    + 'grantsAuthority false\n');
});

const snapshot = (dir) => join(dir, 'decisions.handoff.json');

// Use a sorted JSON property allow-list as an independent hash oracle.
function digest(value) {
  const keys = new Set();
  JSON.stringify(value, (_, entry) => {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      for (const key of Object.keys(entry)) keys.add(key);
    }
    return entry;
  });
  const json = JSON.stringify(value, [...keys].sort());
  return new Bun.CryptoHasher('sha256').update(json).digest('hex');
}

test('snapshot help covers the path, fields and failure', () => {
  const r = Bun.spawnSync([process.execPath, script, '--help']);
  const help = r.stdout.toString();
  expect(r.exitCode).toBe(0);
  for (const field of ['<run-dir>/decisions.json', 'progress.md',
    '.handoff.json', 'recordSha256', '0600', 'snapshot write fails']) {
    expect(help).toContain(field);
  }
});

test('snapshot keeps only private replay inputs and references', () => {
  const hold = { ...consentHold, grants: ['sample-grant'] };
  const tracker = { expect: EXPECT, maxAgeSeconds: 900,
    accounts: { personal: 'sample-dev' }, receipt: receipt() };
  const dir = runDir();
  const store = join(dir, 'run-decisions.json');
  const path = join(dir, 'run-decisions.handoff.json');
  const stub = forgeStub(dir);
  const input = { hold, tracker, consent: consent(),
    decisions: [decision()] };
  const first = check(input, { dir, store, stub });
  expect([first.code, first.states.record, existsSync(path)])
    .toEqual([2, 'pass', true]);
  const st = lstatSync(path);
  expect([st.isFile(), st.mode & 0o777, st.uid])
    .toEqual([true, 0o600, process.getuid()]);
  const bytes = readFileSync(path, 'utf8');
  expect(JSON.parse(bytes)).toEqual({
    schemaVersion: 1, runId: hold.record.runId,
    recordSha256: digest(hold.record), step: hold.step,
    grants: hold.grants, tracker: { expect: EXPECT },
    decisions: [{ id: 'merge-into-dev', revision: '1' }],
    grantsAuthority: false,
  });
  for (const privateValue of [QUOTE, tracker.receipt.readAt,
    tracker.receipt.item.url, input.decisions[0].summary]) {
    expect(bytes).not.toContain(privateValue);
  }
  unlinkSync(path);
  const retry = check(input, { dir, store, stub });
  expect(retry.terms.record.evidence).toMatchObject({
    written: false, added: [],
  });
  expect(readFileSync(path, 'utf8')).toBe(bytes);
});

test('snapshot digest ignores key order and detects edits', () => {
  const original = record('read-only', {
    notes: [{ 2: 'two', 10: 'ten', b: 'second', a: 'first' }],
  });
  const input = { hold: { ...readHold, record: original },
    decisions: [decision()] };
  const r = check(input);
  expect(existsSync(snapshot(r.dir))).toBe(true);
  const saved = JSON.parse(readFileSync(snapshot(r.dir), 'utf8'));
  expect(saved).toMatchObject({
    recordSha256: digest(original), grants: [], tracker: null,
  });
  const reordered = Object.fromEntries(
    Object.entries(original).reverse());
  reordered.owner = Object.fromEntries(
    Object.entries(original.owner).reverse());
  const second = check({ ...input,
    hold: { ...input.hold, record: reordered } });
  const rebound = JSON.parse(
    readFileSync(snapshot(second.dir), 'utf8'));
  expect(rebound.recordSha256).toBe(saved.recordSha256);
  expect(saved.recordSha256).not.toBe(digest({
    ...original, diagnosis: 'wait record changed since handoff',
  }));
});

test('snapshot needs decisions and a valid waiting record', () => {
  for (const input of [
    { hold: readHold, decisions: [] },
    { hold: { ...readHold, record: { ...record(), runId: '' } },
      decisions: [decision()] },
  ]) {
    const r = check(input);
    expect([r.code, existsSync(snapshot(r.dir))]).toEqual([2, false]);
  }
});

const CONSENT_SENTINEL = 'SECRET-CONSENT-FIXTURE';
const legacyRecord = record();
delete legacyRecord.dependency.pr;
const closingRecord = record('read-only', {
  recordType: 'closing', outcome: 'completed', evidence: ['progress'],
  cleanup: [],
});
delete closingRecord.dependency;
const oversizedRecord = record('read-only', {
  notes: Array.from({ length: 1 + MAX_BLOCK / 1024 },
    () => 'x'.repeat(1024)),
});

const ownerRejected = [
  ['legacy Wait', { record: legacyRecord }],
  ['closing Wait', { record: closingRecord }],
  ['Wait v1', { record: record('read-only', { schemaVersion: 1 }) }],
  ['snoozed Wait', {
    record: record('read-only', { snoozeUntil: null }),
  }],
  ['oversized Wait', { record: oversizedRecord }],
  ['extra step key', { step: { ...step, consent: CONSENT_SENTINEL } }],
  ['null step', { step: null }],
  ['missing step', { step: undefined }],
  ['malformed description', { step: { ...step, description: 42 } }],
  ['non-array grants', { grants: CONSENT_SENTINEL }],
  ['non-string grant', { grants: [{ consent: CONSENT_SENTINEL }] }],
  ['missing grants', { grants: undefined }],
];
for (const [label, patch] of ownerRejected) {
  test(`snapshot skips owner-rejected input (${label})`, () => {
    const r = check({ hold: { ...readHold, ...patch },
      decisions: [decision()] });
    const path = snapshot(r.dir);
    const written = existsSync(path);
    const bytes = written ? readFileSync(path, 'utf8') : '';
    const leaked = [r.out, r.err, readFileSync(r.store, 'utf8'), bytes]
      .some((value) => value.includes(CONSENT_SENTINEL));
    expect([r.code, r.states.record, written, leaked])
      .toEqual([2, 'pass', false, false]);
    expect(r.persisted).toEqual(['merge-into-dev']);
  });
}

const classifiedHolds = [
  'explicit-pause', 'failed-interrupted', 'unknown',
];
for (const waitKind of classifiedHolds) {
  test(`snapshot accepts a classified ${waitKind} hold`, () => {
    const r = check({ hold: { ...readHold,
      record: record('read-only', { waitKind }) },
      decisions: [decision()] });
    expect([r.code, r.states.hold, r.states.record,
      existsSync(snapshot(r.dir))]).toEqual([2, 'fail', 'pass', true]);
  });
}

for (const [label, hold] of [
  ['null PR', readHold],
  ['typed PR', prHold],
  ['unchanged decision with changed terms',
    { ...readHold, grants: ['sample-grant'] }],
]) {
  test(`snapshot skips an extra hold key (${label})`, () => {
    const r = check({ hold: { ...hold, consent: CONSENT_SENTINEL },
      decisions: [decision()] });
    const path = snapshot(r.dir);
    const written = existsSync(path);
    const bytes = written ? readFileSync(path, 'utf8') : '';
    const leaked = [r.out, r.err, readFileSync(r.store, 'utf8'), bytes]
      .some((value) => value.includes(CONSENT_SENTINEL));
    expect([r.code, r.states.record, r.calls, written, leaked])
      .toEqual([2, 'pass', [], false, false]);
    expect(r.terms.hold.evidence).toMatchObject({
      decision: 'hold', holdCode: 'consent',
    });
  });
}

for (const [label, fields] of [
  ['zero age', { maxAgeSeconds: 0 }],
  ['excessive age', { maxAgeSeconds: 86401 }],
  ['negative age', { maxAgeSeconds: -5 }],
  ['blank accounts', { accounts: { work: '', personal: '  ' } }],
]) {
  test(`snapshot omits tracker receipt options (${label})`, () => {
    const r = check({ hold: readHold,
      tracker: { expect: EXPECT, receipt: receipt(), ...fields },
      decisions: [decision()] });
    expect([r.code, r.states.record]).toEqual([2, 'pass']);
    const saved = JSON.parse(readFileSync(snapshot(r.dir), 'utf8'));
    expect(saved.tracker).toEqual({ expect: EXPECT });
  });
}

test('snapshot rejects an invalid tracker expectation', () => {
  const r = check({ hold: readHold, tracker: { expect: SECRET },
    decisions: [decision()] });
  expect([r.code, existsSync(snapshot(r.dir)), r.persisted])
    .toEqual([1, false, []]);
  expect(r.err).toBe('handoff-check error: tracker.expect is not a '
    + 'tracker-receipt.js --expect identity\n');
});

function verdict({ decision, holdCode, terms }) {
  return { decision, holdCode,
    terms: terms.map(({ term, state }) => [term, state]) };
}

test('snapshot projects a classified hold onto replay fields', () => {
  const target = { ...step.target, quote: CONSENT_SENTINEL };
  const hold = { ...readHold, step: { ...step, target } };
  const decisions = [decision()];
  const r = check({ hold, decisions });
  expect([r.code, r.states.record, r.terms.hold.evidence.decision])
    .toEqual([2, 'pass', 'hold']);
  const bytes = readFileSync(snapshot(r.dir), 'utf8');
  expect(bytes.includes(CONSENT_SENTINEL)).toBe(false);
  const saved = JSON.parse(bytes);
  expect(saved).toEqual({
    schemaVersion: 1, runId: hold.record.runId,
    recordSha256: digest(hold.record), step: { ...step, target: {} },
    grants: [], tracker: null,
    decisions: [{ id: 'merge-into-dev', revision: '1' }],
    grantsAuthority: false,
  });
  const replay = { record: hold.record, step: saved.step,
    grants: saved.grants };
  expect(verdict(classifyInput(replay))).toEqual(
    verdict(classifyInput(hold)));
});

test('snapshot rejects unsafe directories and symlinks', () => {
  const input = { hold: readHold, decisions: [decision()] };
  const open = runDir();
  chmodSync(open, 0o777);
  const unsafe = check(input, { dir: open });
  expect([unsafe.code, unsafe.states.record, readdirSync(open)])
    .toEqual([2, 'fail', ['stub']]);
  const dir = runDir();
  const target = join(dir, 'other.json');
  writeFileSync(target, '{}', { mode: 0o600 });
  symlinkSync(target, snapshot(dir));
  const linked = check(input, { dir });
  expect([linked.code, linked.states.record]).toEqual([2, 'fail']);
  expect(lstatSync(snapshot(dir)).isSymbolicLink()).toBe(true);
  expect(readFileSync(target, 'utf8')).toBe('{}');
});

test('snapshot I/O failure leaves no partial file', () => {
  const input = { hold: { ...readHold, step: { ...step,
    description: 'x'.repeat(4096) } }, decisions: [decision()] };
  // The decisions fit under the file-size limit; the snapshot does not.
  const prefix = ['sh', '-c', 'trap "" XFSZ; ulimit -f 2; exec "$@"',
    'sh'];
  const r = check(input, { prefix });
  expect([r.code, r.states.record]).toEqual([2, 'fail']);
  expect(r.persisted).toEqual(['merge-into-dev']);
  expect(readdirSync(r.dir).sort()).toEqual(['decisions.json', 'stub']);
});

test('acceptance: a tracker question without a passing receipt exits 2 and names the missing read', () => {
  const r = check({ hold: readHold, tracker: { expect: EXPECT }, decisions: [decision()] });
  expect([r.code, r.json?.terms.map((t) => t.term), r.states.tracker, r.terms.tracker?.evidence.missing, r.states.record, r.persisted])
    .toEqual([2, TERMS, 'unknown', `tracker read of ${EXPECT}`, 'pass', ['merge-into-dev']]);
  // A stale receipt fails and is never a pass.
  const stale = check({ hold: readHold, tracker: { expect: EXPECT, receipt: { ...receipt(), readAt: ago(7200) } }, decisions: [decision()] });
  expect([stale.code, stale.states.tracker, stale.terms.tracker?.evidence.failed]).toEqual([2, 'fail', ['fresh']]);
});

test('acceptance: a consent hold with a passing consent-ref is evidence, never a grant, and stays unknown', () => {
  const r = check({ hold: consentHold, consent: consent(), decisions: [decision()] });
  expect([r.code, r.states.hold, r.states.consent, r.states.record, r.calls, r.persisted])
    .toEqual([2, 'fail', 'unknown', 'pass', [], ['merge-into-dev']]);
  expect(r.terms.hold.evidence).toMatchObject({ decision: 'hold', holdCode: 'consent' });
  expect(r.terms.consent.evidence).toMatchObject({ reference: 'pass', scope: 'scope not compared here',
    use: 'evidence for the parent, never a grant' });
  expect(r.json.grantsAuthority).toBe(false);
  expect(r.out + readFileSync(r.store, 'utf8')).not.toContain(QUOTE);
  // A failing reference is reported as such and the term still never passes.
  const bad = check({ hold: consentHold, consent: consent(`${QUOTE} `), decisions: [decision()] });
  expect([bad.code, bad.states.consent, bad.terms.consent?.evidence.reference]).toEqual([2, 'unknown', 'fail']);
  const missing = check({ hold: consentHold, decisions: [decision()] });
  expect([missing.states.consent, missing.terms.consent?.evidence.missing]).toEqual(['unknown', 'consent reference read']);
});

test('a missing or failing input is unknown or fail, never a pass', () => {
  const none = check({ hold: readHold, decisions: [] });
  expect([none.code, none.states.record, none.terms.record.evidence.missing, existsSync(none.store)])
    .toEqual([2, 'unknown', 'no decision to record', false]);
  const open = runDir();
  chmodSync(open, 0o777);
  const unsafe = check({ hold: readHold, decisions: [decision()] }, { dir: open });
  expect([unsafe.code, unsafe.states.record, existsSync(unsafe.store)]).toEqual([2, 'fail', false]);
  const badRecord = check({ hold: { ...readHold, record: { ...record(), recordType: 7 } }, decisions: [decision()] });
  expect([badRecord.code, badRecord.states.hold, badRecord.states.forge, badRecord.persisted]).toEqual([2, 'unknown', 'unknown', ['merge-into-dev']]);
  // One argv string over the kernel limit makes the tracker-receipt launch itself fail; recording still runs.
  const launch = check({ hold: readHold, tracker: { expect: EXPECT, receipt: receipt(), accounts: { personal: 'a'.repeat(150000) } },
    decisions: [decision()] });
  expect([launch.code, launch.states.tracker, launch.terms.tracker?.evidence.reason, launch.states.record, launch.persisted])
    .toEqual([2, 'unknown', 'helper could not start', 'pass', ['merge-into-dev']]);
  expect(launch.out).not.toContain('a'.repeat(100));
});

test('an invalid envelope or the retired forge key exits 1, reads nothing, writes nothing and never echoes a value', () => {
  for (const input of ['not json', [], {}, { hold: readHold }, { hold: readHold, decisions: [], extra: SECRET },
    { hold: readHold, decisions: [], tracker: { expect: SECRET } }, { hold: readHold, decisions: [], tracker: { expect: EXPECT, x: 1 } },
    { hold: SECRET, decisions: [] }, { hold: prHold, decisions: [decision()], forge: { repo: R, pr: 7 } },
    { hold: readHold, decisions: [decision()], forge: SECRET }, Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d]), Buffer.from([0x7b, 0xff, 0x7d])]) {
    const r = check(input);
    const label = Buffer.isBuffer(input) ? input.toString('hex') : JSON.stringify(input).slice(0, 40);
    expect([label, r.code, r.calls]).toEqual([label, 1, []]);
    expect(r.out + r.err).not.toContain(SECRET);
    expect(readdirSync(r.dir)).toEqual(['stub']);
  }
});

test('an invalid --decisions path exits 1 before any check, read or write', () => {
  for (const name of ['decisions.txt', '', 'a//decisions.json', 'a/../decisions.json', './decisions.json', 'decisions.json/', '.json']) {
    const dir = runDir();
    // A raw string path: join() would normalize the // . and .. segments this test needs.
    const r = check({ hold: prHold, decisions: [decision()] }, { dir, store: name && `${dir}/${name}` });
    expect([name, r.code, r.calls, readdirSync(dir).sort()]).toEqual([name, 1, [], ['stub']]);
  }
});

test('every Object.prototype name, an unknown flag or a positional exits 1 before any I/O', () => {
  // In process for every name: a valid input that would write its decisions if the arguments were accepted.
  const dir = runDir();
  const input = join(dir, 'input.json');
  writeFileSync(input, JSON.stringify({ hold: readHold, decisions: [decision()] }));
  const extras = [...Object.getOwnPropertyNames(Object.prototype).flatMap((name) => [[name], [name, 'foo'], [`--${name}`, 'foo']]),
    ['--unknown', 'foo'], ['positional'], ['--json', '--json'], ['--input']];
  for (const extra of extras) {
    let err = '';
    const code = mod.main(['check', '--input', input, '--decisions', join(dir, 'decisions.json'), ...extra], { stdout: () => {}, stderr: (t) => { err += t; } });
    expect([extra.join(' '), code, readdirSync(dir)]).toEqual([extra.join(' '), 1, ['input.json']]);
    expect(err).not.toContain('foo');
  }
  // Spawned controls: no forge read and no decision file.
  for (const extra of [['constructor'], ['__proto__', 'x'], ['positional']]) {
    const d = runDir();
    const r = check({ hold: prHold, decisions: [decision()] }, { dir: d, args: ['--json', ...extra] });
    expect([extra.join(' '), r.code, r.calls, readdirSync(d)]).toEqual([extra.join(' '), 1, [], ['stub']]);
  }
});

test('untyped target keys never reach the output', () => {
  const target = { repo: R, [`https://example.org/${SECRET}`]: 'x', nested: { [`k-${SECRET}`]: 'https://example.org/value' } };
  for (const args of [['--json'], []]) {
    const r = check({ hold: { ...prHold, step: { ...step, target } }, decisions: [decision()] }, { args });
    expect([r.code, r.states.forge, r.calls, r.out.includes(SECRET), r.err.includes(SECRET)]).toEqual([2, args.length ? 'unknown' : undefined, [], false, false]);
  }
});

test('a deeply nested invalid record still records the decision and never reads', () => {
  const deep = `${'['.repeat(50000)}${']'.repeat(50000)}`;
  const body = JSON.stringify({ hold: prHold, decisions: [decision()] }).replace('"schemaVersion":2,', `"schemaVersion":2,"deep":${deep},`);
  const r = check(body);
  expect([r.code, r.states.forge, r.calls, r.persisted]).toEqual([2, 'unknown', [], ['merge-into-dev']]);
});

// ---- forge: dependency.pr is the only selector; preconditions and typed vetoes hold with zero reads ----
const prName = (pr) => `${pr.repo.owner}/${pr.repo.name}#${pr.pr}`;
// forge-collect's own collect() over two saved reads, in process: answer(pr) picks the [repo, number] the forge returns.
const responseFor = (name, number) => JSON.parse(gql().replaceAll('__REPO__', name).replaceAll('__NUM__', String(number)));
const collector = (answer) => (pr) => {
  const [name, number] = answer(pr);
  const out = collect({ pullRequest: responseFor(name, number), recheck: responseFor(name, number) },
    { repo: `${pr.repo.owner}/${pr.repo.name}`, number: Number(pr.pr) });
  return { exit: out.blockers.length ? 2 : 0, started: true, out: { tool: 'forge-collect', terms: out.terms, grantsAuthority: false,
    blockers: out.blockers } };
};
const ECHO = collector((pr) => [`${pr.repo.owner}/${pr.repo.name}`, pr.pr]);
const ONLY_PR8 = collector(() => [R, 8]);
// The forge term in process with hold-check's pure classifier; a case the CLI rejects (exit 1) is invalid.
function sweepCase(input, read = ECHO) {
  const reads = [];
  let holdOut = null;
  try { holdOut = classifyInput(input.hold); } catch { holdOut = null; }
  try {
    return { state: mod.forgeCheck(input, holdOut, (pr) => { reads.push(prName(pr)); return read(pr); }).state, reads };
  } catch { return { state: 'invalid', reads }; }
}
const HELD = { state: 'unknown', reads: [] };
const READ7 = { state: 'pass', reads: [`${R}#7`] };
const withPr = (pr, extra = {}) => ({ record: record('read-only', { dependency: { ...record().dependency, pr }, ...extra }), step, grants: [] });

test('dependency.pr selects the one pull request the forge reads; null is n/a', () => {
  const r = check({ hold: prHold, decisions: [decision()] });
  expect([r.code, r.states, r.terms.forge.evidence.pr, r.terms.forge.evidence.blockers, r.calls]).toEqual([0,
    { hold: 'pass', tracker: 'n/a', consent: 'n/a', forge: 'pass', record: 'pass' }, `${R}#7`, [], [call(), call()]]);
  const none = check({ hold: readHold, tracker: { expect: LINEAR, receipt: linearReceipt() }, decisions: [decision()] });
  expect([none.code, none.err, none.states, none.calls, none.persisted]).toEqual([0, '',
    { hold: 'pass', tracker: 'pass', consent: 'n/a', forge: 'n/a', record: 'pass' }, [], ['merge-into-dev']]);
  expect(none.json).toMatchObject({ schemaVersion: 1, tool: 'handoff-check', mode: 'check', grantsAuthority: false });
  const folded = check({ hold: withPr({ repo: R.toUpperCase(), number: 7 }), decisions: [decision()] });
  expect([folded.states.forge, folded.calls]).toEqual(['pass', [call(7, R.toUpperCase()), call(7, R.toUpperCase())]]);
});

test('integration: all four checks run through the real CLIs, a mutating hold keeps its typed PR and decisions record', () => {
  const r = check({ hold: { record: prRecord('merge-into-dev'), step: prStep(), grants: [] }, tracker: { expect: LINEAR, receipt: linearReceipt() },
    consent: consent(), decisions: [decision(), decision('rebase-first')] });
  expect([r.code, r.states, r.calls, r.persisted]).toEqual([2,
    { hold: 'fail', tracker: 'pass', consent: 'unknown', forge: 'pass', record: 'pass' }, [call(), call()], ['merge-into-dev', 'rebase-first']]);
  const text = check({ hold: consentHold, consent: consent(), decisions: [decision()] }, { args: [] });
  expect(text.code).toBe(2);
  expect(text.out.trim().split('\n').map((l) => l.split(' ')[0])).toEqual([...TERMS, 'grantsAuthority']);
  expect(text.out).toContain('consent unknown');
  const merge = { ...prHold, step: { ...prStep(), class: 'merge-own-pr', description: 'Merge the PR' } };
  const m = check({ hold: merge, decisions: [decision()] });
  expect([m.code, m.states.hold, m.terms.hold.evidence.holdCode, m.states.forge, m.calls]).toEqual([2, 'fail', 'irreversible', 'pass',
    [call(), call()]]);
});

test('forge reads are pinned to github.com, and a failed read or another PR\'s answer is never a pass', () => {
  const env = { GH_HOST: 'git.example.org', GH_REPO: 'other-dev/other-repo', GH_ENTERPRISE_TOKEN: SECRET };
  const r = check({ hold: prHold, decisions: [decision()] }, { env });
  expect([r.code, r.states.forge, r.calls, r.persisted]).toEqual([0, 'pass', [call(), call()], ['merge-into-dev']]);
  expect(r.out + r.err).not.toContain(SECRET);
  const dir = runDir();
  const down = check({ hold: prHold, decisions: [decision()] }, { dir, stub: forgeStub(dir, { code: 1, out: '' }) });
  expect([down.code, down.states.forge, down.terms.forge.evidence.blockers.length > 0]).toEqual([2, 'unknown', true]);
  const other = runDir();
  const pr8 = check({ hold: prHold, decisions: [decision()] }, { dir: other, stub: forgeStub(other, { out: gql().replaceAll('__NUM__', '8') }) });
  expect([pr8.code, pr8.states.forge, pr8.calls]).toEqual([2, 'unknown', [call(), call()]]);
  expect([sweepCase({ hold: prHold, decisions: [] }), sweepCase({ hold: prHold, decisions: [] }, ONLY_PR8)])
    .toEqual([READ7, { state: 'unknown', reads: [`${R}#7`] }]);
});

const legacy = (r = prRecord()) => { delete r.dependency.pr; return r; };
const PRECONDITIONS = [
  ['legacy record without dependency.pr', { ...prHold, record: legacy() }],
  ['legacy wait with no PR in its id', { ...readHold, record: legacy(record()) }],
  ['closing record', { ...prHold, record: { ...prRecord(), recordType: 'closing' } }],
  ['invalid recordedAt', { ...prHold, record: { ...prRecord(), recordedAt: '2026-99-99T99:99:99Z' } }],
  ['unknown record key', { ...prHold, record: { ...prRecord(), owner: { ...who, extra: 'x' } } }],
  ['unknown hold key', { ...prHold, extra: 'x' }],
  ...[{ scope: 'read-only' }, { scope: 'read-only', evidence: '' }, { scope: 'read-only', evidence: '   ' }]
    .map((authority) => [`authority ${JSON.stringify(authority)}`, { ...prHold, record: { ...prRecord(), authority } }]),
  ...[{ pr: 7 }, { pr: 8 }, { reviews: [{ pr: { id: 7 } }] }, { repo: R, pr: 7, extra: 1 }, { repo: R, pr: '7' }, { meta: { number: 7 } }]
    .map((target) => [`untyped target ${JSON.stringify(target)}`, { ...prHold, step: { ...step, target } }]),
  ...[{ repo: R, number: 7, extra: 1 }, { repo: R }, { number: 7 }, { repo: R, number: '7' }, { repo: R, number: 0 }, { repo: R, number: 1.5 },
    { repo: R, number: 2 ** 53 }, { repo: 'not a slug', number: 7 }, { repo: `git.example.org/${R}`, number: 7 }, PR7, 7, [R, 7], {}]
    .map((pr) => [`unsupported dependency.pr ${JSON.stringify(pr)}`, { ...prHold, record: prRecord('read-only', pr) }]),
];
// 2 ** 53 + 1 written as raw JSON digits, because a JavaScript number literal cannot hold it.
const bigPr = (input) => JSON.stringify(input).replaceAll('"number":-1', '"number":9007199254740993').replaceAll('"pr":-1', '"pr":9007199254740993');
test('a precondition that does not hold leaves forge unknown with zero reads', () => {
  // Positive control first: the same base with every precondition met reads PR 7.
  expect(sweepCase({ hold: prHold, decisions: [] })).toEqual(READ7);
  for (const [label, hold] of PRECONDITIONS) expect([label, sweepCase({ hold, decisions: [] })]).toEqual([label, HELD]);
  // Spawned controls: legacy, untyped target, unsupported field and a number past the safe range in either place.
  for (const body of [{ hold: PRECONDITIONS[0][1], decisions: [decision()] }, { hold: { ...prHold, step: { ...step, target: { pr: 7 } } },
    decisions: [decision()] }, { hold: { ...prHold, record: prRecord('read-only', PR7) }, decisions: [decision()] },
  bigPr({ hold: { ...prHold, record: prRecord('read-only', { repo: R, number: -1 }) }, decisions: [decision()] }),
  bigPr({ hold: { ...prHold, step: prStep(R, -1) }, decisions: [decision()] })]) {
    const r = check(body);
    expect([r.code, r.states.forge, r.calls, r.persisted]).toEqual([2, 'unknown', [], ['merge-into-dev']]);
  }
});

function vetoCases() {
  const cases = [
    ['target PR 8 beside dependency PR 7', { ...prHold, step: prStep(R, 8) }, HELD],
    ['target in another repository', { ...prHold, step: prStep('other-dev/sample-repo', 7) }, HELD],
    ['target PR 7 beside null', { ...readHold, step: prStep() }, HELD],
    ['dependency.id PR 8 beside dependency PR 7', { ...prHold, record: prRecord('read-only', { repo: R, number: 7 }, PR8) }, HELD],
    ['dependency.id PR 7 beside null', withPr(null, { dependency: { ...record().dependency, id: PR7 } }), HELD],
    ['agreeing case-folded vetoes', { record: prRecord('read-only', { repo: R, number: 7 }, `https://github.com/${R.toUpperCase()}/pull/7`),
      step: prStep(R.toUpperCase()), grants: [] }, READ7],
    ['dependency.pr alone, no PR in target or id', withPr({ repo: R, number: 7 }), READ7],
  ];
  // A veto source its owner cannot parse is never skipped: it holds beside PR 7 and beside null.
  const unparsed = [{ repo: 'other_dev/sample-repo', pr: 8 }, { repo: R, pr: 1000000000000000 }];
  const badIds = ['https://github.com/other_dev/sample-repo/pull/7', `${PR7}/`, `https://github.com/${R}/pull/07`, `github.com/${R}/pull/7`,
    `https://github.com/${R}/pull/1000000000000000`, `https%3A%2F%2Fgithub.com%2F${R.replace('/', '%2F')}%2Fpull%2F7`];
  for (const target of unparsed) {
    cases.push([`unparsed target ${JSON.stringify(target)} beside PR 7`, { ...prHold, step: { ...step, target } }, HELD],
      [`unparsed target ${JSON.stringify(target)} beside null`, { ...readHold, step: { ...step, target } }, HELD]);
  }
  for (const id of badIds) {
    cases.push([`unparsed dependency.id ${id} beside PR 7`, { ...prHold, record: prRecord('read-only', { repo: R, number: 7 }, id) }, HELD],
      [`unparsed dependency.id ${id} beside null`, withPr(null, { dependency: { ...record().dependency, id } }), HELD]);
  }
  return cases;
}

test('typed targets and canonical dependency ids only veto', () => {
  const cases = vetoCases();
  for (const [label, hold, want] of cases) expect([label, sweepCase({ hold, decisions: [] })]).toEqual([label, want]);
  for (const hold of [cases[0][1], cases[2][1], ...cases.slice(7, 11).map(([, h]) => h)]) {
    const r = check({ hold, decisions: [decision()] });
    expect([JSON.stringify(hold.step.target), r.code, r.states.forge, r.calls, r.persisted])
      .toEqual([JSON.stringify(hold.step.target), 2, 'unknown', [], ['merge-into-dev']]);
  }
});

// The parser domain: every {repo, pr} target hold-check's read shape accepts but forge-collect's parseRequest rejects.
function* unparsedTargetCases() {
  const owners = ['sample-dev', 'other_dev', 'other.dev', 'other--dev', '-x', 'a'.repeat(40), 'Other_Dev', 'OTHER.DEV', '_dev'];
  const names = ['sample-repo', 'n'.repeat(101), 'Sample-Repo', 'sample_repo', 'repo.git'];
  const numbers = [7, 8, 999999999999999, 1000000000000000, Number.MAX_SAFE_INTEGER];
  const targets = owners.flatMap((o) => names.flatMap((n) => numbers.map((pr) => ({ repo: `${o}/${n}`, pr }))))
    .filter((t) => CLASSES.get('read-only').target(t) && parseRequest({ repo: t.repo, number: t.pr }) === null);
  expect(targets.length).toBeGreaterThan(60);
  for (const target of targets) {
    for (const [dep, hold] of [['PR 7', prHold], ['null', readHold]]) {
      const label = `${JSON.stringify(target)} beside ${dep}`;
      yield [label, { ...hold, step: { ...step, target } }];
    }
  }
}

test('targets the forge parser rejects make zero reads', () => {
  for (const [label, hold] of unparsedTargetCases()) {
    expect([label, sweepCase({ hold, decisions: [] })])
      .toEqual([label, HELD]);
  }
});

const pr8Tracker = () => ({ expect: `github:${R}#8`, receipt: {
  ...receipt(), item: { id: '8', url: PR8, updatedAt: ago(3600) },
  links: [PR8],
} });
function* trackerScopeCases(tracker = pr8Tracker()) {
  for (const [label, hold, want] of [['PR 7 wait', prHold, READ7], ['null wait', readHold, { state: 'n/a', reads: [] }],
    ['legacy wait', PRECONDITIONS[0][1], HELD]]) {
    for (const t of [tracker, { expect: EXPECT, receipt: receipt() }, { expect: `github:${R}#8` }]) {
      yield [label, { hold, tracker: t, decisions: [] }, want];
    }
  }
}

test('the tracker never selects or vetoes forge scope', () => {
  const tracker = pr8Tracker();
  for (const [label, input, want] of trackerScopeCases(tracker)) {
    expect([label, input.tracker.expect, sweepCase(input)])
      .toEqual([label, input.tracker.expect, want]);
  }
  const pr = check({ hold: prHold, tracker, decisions: [decision()] });
  expect([pr.states.tracker, pr.states.forge, pr.calls]).toEqual(['pass', 'pass', [call(), call()]]);
  const none = check({ hold: readHold, tracker, decisions: [decision()] });
  expect([none.code, none.states.tracker, none.states.forge, none.calls]).toEqual([0, 'pass', 'n/a', []]);
});

const idHold = (id, pr7) => (pr7 ? { ...prHold, record: prRecord('read-only', { repo: R, number: 7 }, id) }
  : withPr(null, { dependency: { ...record().dependency, id } }));
const invalidRecordEvidence = { reason: 'no valid waiting-turn record' };
const invalidIds = ['check-1', 'node:delegated-task:a%3ab',
  `https://github.com/${R}/issues/8`];
const encodedId = `https://github.com/${R}/%70ull/8`;

test('round 2: a percent-encoded /%70ull/8 dependency.id holds beside PR 7 and null', () => {
  for (const pr7 of [true, false]) {
    const hold = idHold(encodedId, pr7);
    expect(sweepCase({ hold, decisions: [] })).toEqual(HELD);
    const r = check({ hold, decisions: [decision()] });
    expect([pr7, r.code, r.states.forge, r.calls, r.persisted]).toEqual([pr7, 2, 'unknown', [], ['merge-into-dev']]);
    expect(r.terms.forge.evidence).toEqual(invalidRecordEvidence);
  }
});

test('out-of-grammar dependency ids leave forge unknown with zero reads because the record is invalid', () => {
  expect(sweepCase({ hold: idHold('none', true), decisions: [] })).toEqual(READ7);
  for (const id of invalidIds) {
    for (const pr7 of [true, false]) {
      const input = { hold: idHold(id, pr7), decisions: [decision()] };
      expect(sweepCase(input), id).toEqual(HELD);
      const r = check(input);
      expect([r.code, r.states.forge, r.calls, r.terms.forge.evidence], id).toEqual([2, 'unknown', [], invalidRecordEvidence]);
    }
  }
});

// ---- council decision: the migrated producer fixtures, and a generic non-interference sweep ----
const FIXTURES = `${repo}/tests/workflows/fixtures/wait-v1-typed`;
// PR 1's migrated fixtures (*.json) and their unmigrated originals (*.legacy.json), waiting turns only.
const waits = (legacy) => readdirSync(FIXTURES).filter((f) => f.endsWith('.legacy.json') === legacy).sort()
  .flatMap((f) => JSON.parse(readFileSync(join(FIXTURES, f), 'utf8'))).filter((c) => c.input.recordType === 'waiting-turn');
// The decided migration: a PR wait states the PR its dependency.id names, every other wait states null.
function migrate(c) {
  const named = githubPrUrl(c.input.dependency.id);
  const pr = c.prWait ? { repo: `${named.repo.owner}/${named.repo.name}`, number: Number(named.pr) } : null;
  return { ...c.input, dependency: { ...c.input.dependency, pr } };
}
const fixtureHold = (input) => ({ record: { schemaVersion: 2, ...input }, step, grants: [] });
test('measurement: 7/7 migrated PR waits read their PR, 17/17 others are n/a, 24 unmigrated are unknown', () => {
  const legacy = waits(true);
  const rows = waits(false).map((c, i) => [c, legacy[i], sweepCase({ hold: fixtureHold(c.input), decisions: [] }),
    sweepCase({ hold: fixtureHold(legacy[i].input), decisions: [] })]);
  expect([rows.length, legacy.length, rows.filter(([c]) => c.prWait).length]).toEqual([24, 24, 7]);
  for (const [c, original, migrated, unmigrated] of rows) {
    const named = githubPrUrl(c.input.dependency.id);
    const want = c.prWait ? { state: 'pass', reads: [prName(named)] } : { state: 'n/a', reads: [] };
    // Each migrated case is its original under the decided rule, and the original has no dependency.pr.
    expect([c.case, original.case, c.input, Object.hasOwn(original.input.dependency, 'pr')]).toEqual([c.case, c.case, migrate(original), false]);
    expect([c.case, migrated, unmigrated]).toEqual([c.case, want, HELD]);
  }
  // Spawned control: the first migrated PR wait reads its own PR twice through the real CLI.
  const [c] = rows.find(([w]) => w.prWait);
  const r = check({ hold: fixtureHold(c.input), decisions: [decision()] });
  const named = githubPrUrl(c.input.dependency.id);
  expect([c.case, r.states.forge, r.calls]).toEqual([c.case, 'pass', [call(named.pr, `${named.repo.owner}/${named.repo.name}`),
    call(named.pr, `${named.repo.owner}/${named.repo.name}`)]]);
});

// A PR-7 wait with every surface the decision names: record, typed step.target, step, grants and a verified tracker.
const base = (hold = prHold) => ({ hold: structuredClone(hold), tracker: { expect: LINEAR, receipt: linearReceipt() }, decisions: [] });
// Every [path] under the input, containers included, outside hold.record.dependency.pr.
function positions(value, path = [], out = []) {
  if (path.join('.') === 'hold.record.dependency.pr') return out;
  if (path.length) out.push(path);
  if (value !== null && typeof value === 'object') for (const k of Object.keys(value)) positions(value[k], [...path, k], out);
  return out;
}
const enc = encodeURIComponent;
const PAYLOADS = [8, '8', '#8', 'GH-8', 'pull/8', `${R}#8`, PR8, `${PR8}/`, `https://github.com/${R}/issues/8`, enc(PR8), enc(enc(PR8)),
  'pull%2F8', { pr: { id: 8 } }, { repo: R, number: 8 }, { repo: R, pr: 8 }, [PR8]];
const LOOKS = LOOKALIKES.map((v) => applyLookalike(v, PR8));
// Each mutation rewrites one position in a fresh copy: replace, wrap, delete, add a sibling or add a child.
function* mutations(input) {
  for (const path of positions(input)) {
    const key = path.at(-1);
    const value = path.reduce((o, k) => o[k], input);
    const edit = (fn) => { const copy = structuredClone(input); const parent = path.slice(0, -1).reduce((o, k) => o[k], copy); fn(parent, parent[key]); return copy; };
    const add = (container, payload) => (Array.isArray(container) ? container.push(payload) : Object.assign(container, { pr: payload, number: payload }));
    for (const p of [...PAYLOADS, ...LOOKS]) yield [path, 'replace', edit((o) => { o[key] = p; })];
    for (const p of PAYLOADS) {
      yield [path, 'wrap', edit((o, v) => { o[key] = [v, p]; })];
      yield [path, 'wrap', edit((o, v) => { o[key] = { value: v, pr: p }; })];
      yield [path, 'add sibling', edit((o) => add(o, p))];
      if (value !== null && typeof value === 'object') yield [path, 'add child', edit((_o, v) => add(v, p))];
    }
    yield [path, 'delete', edit((o) => (Array.isArray(o) ? o.splice(Number(key), 1) : delete o[key]))];
  }
}
test('sweep: PR-8 payloads anywhere outside dependency.pr never make a PR-7 wait n/a, read another PR or pass', () => {
  // Positive and zero-read controls first, so that the sweep below compares against a working selector.
  expect([sweepCase(base()), sweepCase(base(), ONLY_PR8), sweepCase(base(readHold))])
    .toEqual([READ7, { state: 'unknown', reads: [`${R}#7`] }, { state: 'n/a', reads: [] }]);
  const missing = base();
  delete missing.hold.record.dependency.pr;
  for (const control of [missing, base({ ...prHold, step: prStep(R, 8) }), base({ ...prHold, record: prRecord('read-only', PR7) }),
    base({ ...prHold, record: prRecord('read-only', { repo: R, number: 7, extra: 1 }) })]) expect(sweepCase(control)).toEqual(HELD);
  let count = 0;
  const states = new Set();
  for (const [path, how, input] of mutations(base())) {
    // dependency.id mutations run under ECHO, because a PR-8-only collector cannot show a skipped id veto.
    const idPath = path.join('.').startsWith('hold.record.dependency.id');
    const { state, reads } = sweepCase(input, idPath ? ECHO : ONLY_PR8);
    if (idPath) expect([path.join('.'), how, { state, reads }]).toEqual([path.join('.'), how, HELD]);
    count++;
    states.add(state);
    if (state === 'n/a' || state === 'pass' || reads.some((r) => r !== `${R}#7`)) {
      expect([path.join('.'), how, JSON.stringify(input).length, state, reads]).toEqual([path.join('.'), how, 0, 'unknown', []]);
    }
  }
  expect([count > 5000, [...states].sort()]).toEqual([true, ['invalid', 'unknown']]);
  // Spawned control: PR 8 in grants and the tracker beside a PR-7 wait reads only PR 7, and a PR-8 answer fails it.
  const dir = runDir();
  const input = base();
  input.hold.grants.push(PR8);
  input.tracker.receipt.links.push(PR8);
  const r = check({ ...input, decisions: [decision()] }, { dir, stub: forgeStub(dir, { out: gql().replaceAll('__NUM__', '8') }) });
  expect([r.states.forge, r.calls, r.persisted]).toEqual(['unknown', [call(), call()], ['merge-into-dev']]);
});

function* replayCorpus() {
  yield ['typed PR', base()];
  yield ['null PR', base(readHold)];
  yield ['no tracker', { hold: readHold }];
  for (const [label, hold] of [...PRECONDITIONS, ...vetoCases()]) {
    yield [label, base(hold)];
  }
  for (const [label, hold] of unparsedTargetCases()) {
    yield [label, base(hold)];
  }
  for (const [label, input] of trackerScopeCases()) {
    yield [label, input];
  }
  for (const id of ['none', encodedId, ...invalidIds]) {
    for (const pr7 of [true, false]) yield [id, base(idHold(id, pr7))];
  }
  for (const [label, holdPatch] of ownerRejected) {
    yield [label, base({ ...readHold, ...holdPatch })];
  }
  for (const waitKind of classifiedHolds) {
    yield [waitKind, base({ ...readHold,
      record: record('read-only', { waitKind }) })];
  }
  for (const unmigrated of [true, false]) {
    for (const { case: label, input } of waits(unmigrated)) {
      yield [`fixture ${label} legacy=${unmigrated}`,
        base(fixtureHold(input))];
    }
  }
  for (const [path, how, input] of mutations(base())) {
    yield [`${how} ${path.join('.')}`, input];
  }
}

test('snapshot sweep preserves owner verdicts', () => {
  const dir = runDir();
  const request = join(dir, 'handoff-input.json');
  const payload = join(dir, 'decisions-input.json');
  const store = join(dir, 'decisions.json');
  const path = snapshot(dir);
  // Keep the real classifier and decision writer. Replace subprocess
  // transport so thousands of cases can run through the same writer.
  const subprocess = spyOn(Bun, 'spawnSync').mockImplementation(
    ([,, scriptPath, ...args], { stdin }) => {
      const tool = scriptPath.split('/').at(-1).slice(0, -3);
      if (tool === 'hold-check') {
        try {
          const out = classifyInput(JSON.parse(stdin.toString()));
          return { exitCode: out.decision === 'hold' ? 2 : 0,
            stdout: Buffer.from(JSON.stringify(out)) };
        } catch {
          return { exitCode: 1, stdout: Buffer.alloc(0) };
        }
      }
      if (tool === 'decision-record') {
        writeFileSync(payload, stdin);
        let out = '';
        const exitCode = recordDecisions(
          args.map((arg) => arg === '-' ? payload : arg),
          { stdout: (value) => { out = value; }, stderr: () => {} });
        return { exitCode, stdout: Buffer.from(out) };
      }
      return { exitCode: 2, stdout: Buffer.alloc(0) };
    });
  let written = 0;
  let skipped = 0;
  let mismatches = 0;
  const examples = new Set();
  try {
    for (const [label, sample] of replayCorpus()) {
      const requestBytes = JSON.stringify({
        ...sample, decisions: [decision()],
      });
      writeFileSync(request, requestBytes);
      let err = '';
      mod.main(['check', '--input', request, '--decisions', store,
        '--json'], {
        stdout: () => {}, stderr: (value) => { err = value; },
      });
      if (err.includes('unexpected failure')) throw new Error(label);
      if (!existsSync(path)) {
        skipped++;
        continue;
      }
      written++;
      const saved = JSON.parse(readFileSync(path, 'utf8'));
      unlinkSync(path);
      try {
        const input = JSON.parse(requestBytes);
        const { record } = input.hold;
        const replay = { record, step: saved.step,
          grants: saved.grants };
        const original = verdict(classifyInput(input.hold));
        expect(verdict(classifyInput(replay))).toEqual(original);
        if (input.tracker) {
          expect(saved.tracker).toEqual({
            expect: input.tracker.expect,
          });
          expect(() => parseExpect(saved.tracker.expect)).not.toThrow();
        } else {
          expect(saved.tracker).toBeNull();
        }
      } catch {
        mismatches++;
        if (examples.size < 8) examples.add(label);
      }
    }
  } finally {
    subprocess.mockRestore();
  }
  console.log(`Snapshot sweep: ${written} written, ${skipped} skipped, `
    + `${mismatches} mismatches`);
  expect(Math.min(written, skipped)).toBeGreaterThan(0);
  expect([mismatches, [...examples]]).toEqual([0, []]);
}, 90_000);

// Disabling the sync makes this fail: a Return step that stops naming the handoff check drops the call.
const lifecycle = `${repo}/skills/axstack/references/lifecycle.md`;
const returnStep = () => { const text = readFileSync(lifecycle, 'utf8'); return text.slice(text.indexOf('5. **Return.**')); };
test('lifecycle Return step requires handoff-check.js before a hold or question reaches a parent', () => {
  const ret = returnStep();
  expect(ret.startsWith('5. **Return.**')).toBe(true);
  expect(ret).toContain('handoff-check.js');
  expect(ret).toMatch(/hold or question/);
});

// The Return step points at building the Wait record (wait-v2.md), because handoff-check reads its dependency.pr.
test('lifecycle Return step points to building the Wait record before a waiting stop', () => {
  const ret = returnStep().replace(/\s+/g, ' ');
  expect(ret).toContain('Before a waiting stop, build the Wait record ([wait-v2](wait-v2.md)).');
  expect(ret.indexOf('wait-v2.md')).toBeLessThan(ret.indexOf('handoff-check.js'));
});

// The Return step's standing rules stay verbatim, so that a byte trim cannot silently drop one.
test('lifecycle Return step keeps its standing rules verbatim', () => {
  const ret = returnStep().replace(/\s+/g, ' ');
  for (const rule of ['Report the outcome, proof and remaining risks in T3.',
    'If blocked, name the exact dependency and continue independent work.',
    'Leave the owner able to resume from native thread history, Git and the forge.']) expect(ret).toContain(rule);
});
