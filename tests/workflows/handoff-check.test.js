import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { classifyInput } from '../../skills/axstack/scripts/hold-check.js';
import { checkReceipt, parseExpect } from '../../skills/axstack/scripts/tracker-receipt.js';
import { validateWaitRecord, validId } from '../../skills/axstack/scripts/wait-record.js';
import { githubPrUrl } from '../../skills/axstack/scripts/lib/strict-input.js';
import { makeTempDir } from '../temp-dir.js';
import { applyLookalike, LOOKALIKES } from './fixtures/strict-input-lookalikes.js';

// Integration fixture: handoff-check spawns the real hold-check, tracker-receipt, consent-ref, forge-collect and
// decision-record CLIs. Every value is synthetic, and a stub gh first on PATH stands in for the forge.
const repo = `${import.meta.dir}/../..`;
const script = `${repo}/skills/axstack/scripts/handoff-check.js`;
const lifecycle = `${repo}/skills/axstack/references/lifecycle.md`;
const TERMS = ['hold', 'tracker', 'consent', 'forge', 'record'];
// lifecycle.md's size on main before this change: the Return step is replaced, never extended.
const LIFECYCLE_BYTES_ON_MAIN = 1663;
const R = 'sample-dev/sample-repo';
const SECRET = 'SECRET-SENTINEL-93';

const root = makeTempDir(join(process.env.TMPDIR ?? '/tmp', 'axstack-handoff-check-'));
let seq = 0;
const runDir = () => { const dir = join(root, `run-${++seq}`); mkdirSync(dir, { mode: 0o700 }); return dir; };

// ---- forge stub: one canned graphql response per call (out2, when present, answers the re-read) for the requested
// PR number. Every call is logged with its GitHub host, repository and number and whether enterprise variables leaked.
const STUB = `#!/bin/sh
owner=; name=; number=
for a in "$@"; do case "$a" in owner=*) owner=\${a#owner=};; name=*) name=\${a#name=};; number=*) number=\${a#number=};; esac; done
echo "$1 $2 host=\${GH_HOST:-unset} repo=$owner/$name pr=$number enterprise=\${GH_ENTERPRISE_TOKEN:+set} ghrepo=\${GH_REPO:+set}" >> "$STUB_DIR/calls"
if [ "$(grep -c . "$STUB_DIR/calls")" -ge 2 ] && [ -f "$STUB_DIR/out2" ]; then f=out2; else f=out; fi
sed -e "s#__REPO__#$owner/$name#g" -e "s#__NUM__#$number#g" "$STUB_DIR/$f"
exit "$(cat "$STUB_DIR/code")"
`;
const call = (pr = 7, name = R) => `api graphql host=github.com repo=${name} pr=${pr} enterprise= ghrepo=`;
const bin = join(root, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'gh'), STUB, { mode: 0o700 });
const HEAD = 'a'.repeat(40);
const page = (nodes) => ({ pageInfo: { hasNextPage: false }, nodes });
// forge-collect checks that each read returns the requested number, nameWithOwner and url, so the stub fills them in.
const pullRequest = (change = {}) => ({
  number: '__NUM__', url: 'https://github.com/__REPO__/pull/__NUM__', headRefOid: HEAD, baseRefOid: 'b'.repeat(40), baseRefName: 'dev', body: 'Synthetic change.', state: 'OPEN',
  isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED',
  isMergeQueueEnabled: false, autoMergeRequest: null, mergeQueueEntry: null, reviewRequests: page([]),
  reviews: page([{ id: 'rv1', state: 'APPROVED', body: 'ok', submittedAt: '2026-12-18T09:00:00Z',
    author: { login: 'reviewer-one', __typename: 'User' }, commit: { oid: HEAD } }]),
  comments: page([]), reviewThreads: page([{ isResolved: true }]),
  commits: { nodes: [{ commit: { oid: HEAD, statusCheckRollup: { contexts: page([
    { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }]) } } }] }, ...change,
});
const gql = (change) => JSON.stringify({ data: { repository: { nameWithOwner: '__REPO__', pullRequest: pullRequest(change) } } })
  .replace('"number":"__NUM__"', '"number":__NUM__');
function forgeStub(dir, { code = 0, pr = {}, out = gql(pr) } = {}) {
  const stub = join(dir, 'stub');
  mkdirSync(stub);
  writeFileSync(join(stub, 'out'), out);
  writeFileSync(join(stub, 'code'), String(code));
  return stub;
}

// ---- hold-check: a synthetic waiting-turn Wait v2 record whose pointer leaves all fit the allow list ----
const who = { host: 'io', environmentId: 'env-alpha', threadId: 'thr-alpha', threadLink: 't3-thread://env-alpha/thr-alpha' };
function record(scope = 'read-only', extra = {}) {
  return {
    schemaVersion: 2, recordType: 'waiting-turn', runId: 'run-alpha', recordedAt: '2026-12-18T10:00:00Z', owner: { ...who },
    conditionId: 'cond-alpha', diagnosis: 'driver is about to stop', authority: { scope, evidence: 't3-thread://env-alpha/thr-zero' },
    nextAction: { action: 'next step', mode: 'agent', evidence: 'progress' },
    wake: { mechanism: 'named-external-check', id: 'sched-alpha', scope: 'nightly check' },
    lifetime: { scope: 'run', expiresAt: '2026-12-19T10:00:00Z' }, cleanupOwner: { ...who }, waitKind: 'human-approval',
    pause: false, dependency: { kind: 'none', id: 'none', evidence: ['none', 'progress'] },
    lastMeaningfulProgress: { at: '2026-12-18T09:00:00Z', evidence: 'progress' }, nextEligibleCheck: null, ...extra,
  };
}
const step = { class: 'read-only', target: { repo: R, path: 'docs/flow.md' }, undo: [], description: 'Read the flow notes',
  assumption: 'The recommended default holds' };
const readHold = { record: record(), step, grants: [] };
// A read under a non-read-only scope holds with holdCode consent: the run needs the owner's consent.
const consentHold = { record: record('merge-into-dev'), step: { ...step, target: { repo: R, ref: 'dev' } }, grants: [] };
// A structured PR wait: the wait kind, the PR watch URL and the typed PR target all name one pull request.
const PR7 = `https://github.com/${R}/pull/7`;
const PR8 = `https://github.com/${R}/pull/8`;
const prStep = (name = R, pr = 7) => ({ ...step, target: { repo: name, pr }, description: 'Read the PR state' });
const prRecord = (scope = 'read-only', url = PR7) => record(scope, { waitKind: 'own-pr-ci-review',
  wake: { mechanism: 'native-event', id: url, scope: 'PR watch' } });
const prHold = { record: prRecord(), step: prStep(), grants: [] };
const upstreamHold = (id) => ({ record: record('read-only', { waitKind: 'external-dependency',
  dependency: { kind: 'upstream-pr', id, evidence: ['none', 'progress'] } }), step, grants: [] });

// ---- tracker-receipt: a fresh complete personal GitHub read ----
const EXPECT = `github:${R}#7`;
const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
const receipt = () => ({
  system: 'github', via: 'gh', account: 'sample-dev', scope: 'personal',
  item: { id: '7', url: `https://github.com/${R}/issues/7`, updatedAt: ago(3600) },
  readAt: ago(60), complete: true, links: [`https://github.com/${R}/issues/7`],
});
// A Linear work item: tracker-receipt verifies it is on linear.app, so it cannot name a GitHub pull request.
const LINEAR = 'linear:example/ABC-12';
const linearReceipt = () => ({
  system: 'linear', via: 'executor', account: 'work-bot@example.test', scope: 'work',
  item: { id: 'ABC-12', url: 'https://linear.app/example/issue/ABC-12/sample-task', updatedAt: ago(3600) },
  readAt: ago(60), complete: true, links: ['https://linear.app/example/issue/ABC-12/sample-task'],
});

// ---- consent-ref: the owner's whole saved message from a captured thread read ----
const QUOTE = `You may merge ${R} into dev without asking again.`;
const consent = (quote = QUOTE) => ({
  reference: { action: 'merge', repo: R, target: 'dev', quote, source: { threadId: 'thread-owner-1', messageId: 'msg-1' },
    expiresAt: '2999-12-31T00:00:00Z' },
  request: { threadId: 'thread-owner-1', view: 'messages', afterPosition: -1 },
  read: { thread: { threadId: 'thread-owner-1' }, hasMore: false, items: [{
    position: 1, visibility: 'local', sourceThreadId: 'thread-owner-1', itemId: 'item-1', runId: 'run-0',
    messageId: 'msg-1', createdBy: 'user', creationSource: 'web', type: 'user_message', status: 'completed',
    title: null, text: QUOTE, textTruncated: false, nextTextOffset: null, updatedAt: '2026-12-17T09:00:00Z' }] },
});

// ---- decision-record ----
const decision = (id = 'merge-into-dev') => ({ id, state: 'open', summary: 'Merge the reviewed PR into dev', source: '',
  scope: `${R} run`, revision: '1' });

function finish(r, dir, store, stubDir) {
  const out = r.stdout.toString();
  let json = null;
  try { json = JSON.parse(out); } catch { json = null; }
  const terms = Object.fromEntries((json?.terms ?? []).map((t) => [t.term, t]));
  const states = Object.fromEntries(Object.entries(terms).map(([k, t]) => [k, t.state]));
  const calls = existsSync(join(stubDir, 'calls')) ? readFileSync(join(stubDir, 'calls'), 'utf8').trim().split('\n') : [];
  const persisted = existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')).decisions.map((d) => d.id) : [];
  return { code: r.exitCode, out, err: r.stderr.toString(), json, terms, states, store, dir, calls, persisted };
}
function prepare(input, { dir = runDir(), stub, args = ['--json'], env: extraEnv = {}, store = join(dir, 'decisions.json') } = {}) {
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_DIR: stub ?? forgeStub(dir), ...extraEnv };
  const argv = [process.execPath, '--no-env-file', script, 'check', '--input', '-', '--decisions', store, ...args];
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(typeof input === 'string' ? input : JSON.stringify(input));
  const opts = { cwd: dir, env, stdin: bytes, stdout: 'pipe', stderr: 'pipe' };
  return { argv, opts, dir, store, stubDir: env.STUB_DIR };
}
function check(input, options) {
  const { argv, opts, dir, store, stubDir } = prepare(input, options);
  return finish(Bun.spawnSync(argv, opts), dir, store, stubDir);
}
test('help documents the flags, input schema, term order, allow list, files and services touched, and no authority', () => {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, '--help']);
  const text = r.stdout.toString();
  expect(r.exitCode).toBe(0);
  for (const s of ['--input', '--decisions', '--json', 'hold-check.js', 'tracker-receipt.js', 'consent-ref.js',
    'forge-collect.js', 'decision-record.js', 'gh api graphql', 'GH_HOST', 'Freshness', 'never a grant',
    'never grants authority', 'Exit codes', 'Allow list', 'scope not compared here', 'Over-holding', 'Open gap']) {
    expect(text).toContain(s);
  }
  expect(text).toContain(TERMS.join(', '));
});

// ---- acceptance: tracker ----
test('acceptance: a tracker question without a passing receipt exits 2 and names the missing read', () => {
  const r = check({ hold: readHold, tracker: { expect: EXPECT }, decisions: [decision()] });
  expect([r.code, r.json?.terms.map((t) => t.term), r.states.tracker, r.terms.tracker?.evidence.missing, r.states.record, r.persisted])
    .toEqual([2, TERMS, 'unknown', `tracker read of ${EXPECT}`, 'pass', ['merge-into-dev']]);
});

test('a tracker question with a stale receipt fails and is never a pass', () => {
  const r = check({ hold: readHold, tracker: { expect: EXPECT, receipt: { ...receipt(), readAt: ago(7200) } }, decisions: [decision()] });
  expect([r.code, r.states.tracker, r.terms.tracker?.evidence.failed]).toEqual([2, 'fail', ['fresh']]);
});

// The success test: disabling the sync (an inert helper) makes it fail.
test('success: a reversible read with a passing receipt exits 0 with only the applicable checks', () => {
  const r = check({ hold: readHold, tracker: { expect: LINEAR, receipt: linearReceipt() }, decisions: [decision()] });
  expect([r.code, r.err, r.states, r.calls, r.persisted]).toEqual([0, '',
    { hold: 'pass', tracker: 'pass', consent: 'n/a', forge: 'n/a', record: 'pass' }, [], ['merge-into-dev']]);
  expect(r.json).toMatchObject({ schemaVersion: 1, tool: 'handoff-check', mode: 'check', grantsAuthority: false });
  expect(r.terms.hold.evidence).toMatchObject({ decision: 'reversible-step', holdCode: null });
});

// ---- acceptance: consent is evidence with its scope not compared ----
test('acceptance: a consent hold with a passing consent-ref is evidence, never a grant, and stays unknown', () => {
  const r = check({ hold: consentHold, consent: consent(), decisions: [decision()] });
  expect([r.code, r.states, r.calls, r.persisted]).toEqual([2,
    { hold: 'fail', tracker: 'n/a', consent: 'unknown', forge: 'n/a', record: 'pass' }, [], ['merge-into-dev']]);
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

test('integration: all four checks run through the real CLIs and record the decision', () => {
  const r = check({ hold: { record: prRecord('merge-into-dev'), step: prStep(), grants: [] }, tracker: { expect: LINEAR, receipt: linearReceipt() },
    consent: consent(), forge: { repo: R, pr: 7 }, decisions: [decision(), decision('rebase-first')] });
  expect([r.code, r.states, r.calls, r.persisted]).toEqual([2,
    { hold: 'fail', tracker: 'pass', consent: 'unknown', forge: 'pass', record: 'pass' }, [call(), call()],
    ['merge-into-dev', 'rebase-first']]);
  expect(r.terms.forge.evidence.blockers).toEqual([]);
  const text = check({ hold: consentHold, consent: consent(), decisions: [decision()] }, { args: [] });
  expect(text.code).toBe(2);
  expect(text.out.trim().split('\n').map((l) => l.split(' ')[0])).toEqual([...TERMS, 'grantsAuthority']);
  expect(text.out).toContain('consent unknown');
});

// ---- PR identity ----
test('a PR wait needs explicit forge coordinates that match its one pull request', () => {
  const missing = check({ hold: prHold, decisions: [decision()] });
  expect([missing.code, missing.states.forge, missing.terms.forge.evidence.missing, missing.calls, missing.persisted])
    .toEqual([2, 'unknown', `forge read of ${R}#7`, [], ['merge-into-dev']]);
  const mismatched = check({ hold: prHold, forge: { repo: R, pr: 8 }, decisions: [decision()] });
  expect([mismatched.code, mismatched.states.forge, mismatched.terms.forge.evidence.reason, mismatched.calls])
    .toEqual([2, 'unknown', 'forge coordinates do not match the PR wait', []]);
  const two = check({ hold: { ...prHold, step: prStep(R, 9) }, forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([two.code, two.states.forge, two.terms.forge.evidence.reason, two.calls])
    .toEqual([2, 'unknown', 'the PR wait names more than one pull request', []]);
  const kindOnly = check({ hold: { ...readHold, record: record('read-only', { waitKind: 'own-pr-ci-review' }) },
    forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([kindOnly.code, kindOnly.states.forge, kindOnly.terms.forge.evidence.reason, kindOnly.calls])
    .toEqual([2, 'unknown', 'the PR wait names no comparable pull request', []]);
  const matched = check({ hold: prHold, forge: { repo: R.toUpperCase(), pr: 7 }, decisions: [decision()] });
  expect([matched.code, matched.states.forge, matched.calls.length, matched.persisted]).toEqual([0, 'pass', 2, ['merge-into-dev']]);
  const upstream = check({ hold: upstreamHold(PR8), forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([upstream.code, upstream.states.forge, upstream.calls]).toEqual([2, 'unknown', []]);
  const read = check({ hold: upstreamHold(PR8), forge: { repo: R, pr: 8 }, decisions: [decision()] });
  expect([read.code, read.states.forge, read.calls]).toEqual([0, 'pass', [call(8), call(8)]]);
});

test('forge reads are pinned to github.com and the stub answers the requested PR', () => {
  const env = { GH_HOST: 'git.example.org', GH_REPO: 'other-dev/other-repo', GH_ENTERPRISE_TOKEN: SECRET };
  const r = check({ hold: prHold, forge: { repo: R, pr: 7 }, decisions: [decision()] }, { env });
  expect([r.code, r.states.forge, r.calls, r.persisted]).toEqual([0, 'pass', [call(), call()], ['merge-into-dev']]);
  expect(r.out + r.err).not.toContain(SECRET);
  const stub = forgeStub(runDir());
  const answer = Bun.spawnSync([join(bin, 'gh'), 'api', 'graphql', '-f', 'owner=sample-dev', '-f', 'name=sample-repo',
    '-F', 'number=8'], { env: { ...process.env, STUB_DIR: stub } });
  expect(JSON.parse(answer.stdout.toString()).data.repository.pullRequest.number).toBe(8);
});

// 2 ** 53 + 1 written as raw JSON digits, because a JavaScript number literal cannot hold it.
const bigPr = (input) => JSON.stringify(input).replaceAll('"pr":-1', '"pr":9007199254740993');
test('a PR number beyond the safe integer range is unresolved and never read', () => {
  const big = `https://github.com/${R}/pull/9007199254740993`;
  const pointer = check(bigPr({ hold: upstreamHold(big), forge: { repo: R, pr: -1 }, decisions: [decision()] }));
  expect([pointer.code, pointer.states.forge, pointer.calls, pointer.persisted]).toEqual([2, 'unknown', [], ['merge-into-dev']]);
  const target = check(bigPr({ hold: { ...readHold, step: { ...step, target: { repo: R, pr: -1 } } }, forge: { repo: R, pr: -1 },
    decisions: [decision()] }));
  expect([target.code, target.states.forge, target.calls, target.persisted]).toEqual([2, 'unknown', [], ['merge-into-dev']]);
});

test('a scope resolves only on a valid, evidenced, known-key waiting-turn record', () => {
  const holds = [];
  for (const evidence of [undefined, '', '   ']) {
    const authority = evidence === undefined ? { scope: 'read-only' } : { scope: 'read-only', evidence };
    holds.push({ ...prHold, record: { ...prRecord(), authority } });
  }
  holds.push({ ...prHold, record: { ...prRecord(), owner: { ...who, extra: 'x' } } }, { ...prHold, extra: 'x' });
  for (const hold of holds) {
    const r = check({ hold, forge: { repo: R, pr: 7 }, decisions: [decision()] });
    expect([r.code, r.states.forge, r.terms.forge.evidence.reason, r.calls, r.persisted])
      .toEqual([2, 'unknown', 'scope unresolved: no valid classified waiting-turn record', [], ['merge-into-dev']]);
  }
});

test('a missing or failing input is unknown or fail, never a pass', () => {
  const dir = runDir();
  const down = check({ hold: upstreamHold(PR7), forge: { repo: R, pr: 7 }, decisions: [decision()] },
    { dir, stub: forgeStub(dir, { code: 1, out: '' }) });
  expect([down.code, down.states.forge, down.terms.forge.evidence.blockers.length > 0]).toEqual([2, 'unknown', true]);
  const none = check({ hold: readHold, decisions: [] });
  expect([none.code, none.states.record, none.terms.record.evidence.missing, existsSync(none.store)])
    .toEqual([2, 'unknown', 'no decision to record', false]);
  const open = runDir();
  chmodSync(open, 0o777);
  const unsafe = check({ hold: readHold, decisions: [decision()] }, { dir: open });
  expect([unsafe.code, unsafe.states.record, existsSync(unsafe.store)]).toEqual([2, 'fail', false]);
  const badRecord = check({ hold: { ...readHold, record: { ...record(), recordType: 7 } }, decisions: [decision()] });
  expect([badRecord.code, badRecord.states.hold, badRecord.states.forge]).toEqual([2, 'unknown', 'unknown']);
  // One argv string over the kernel limit makes the tracker-receipt launch itself fail; recording still runs.
  const launch = check({ hold: readHold, tracker: { expect: EXPECT, receipt: receipt(), accounts: { personal: 'a'.repeat(150000) } },
    decisions: [decision()] });
  expect([launch.code, launch.states.tracker, launch.terms.tracker?.evidence.reason, launch.states.record, launch.persisted])
    .toEqual([2, 'unknown', 'helper could not start', 'pass', ['merge-into-dev']]);
  expect(launch.out).not.toContain('a'.repeat(100));
});

test('an invalid envelope exits 1, writes nothing and never echoes a value', () => {
  for (const input of ['not json', [], {}, { hold: readHold }, { hold: readHold, decisions: [], extra: SECRET },
    { hold: readHold, decisions: [], tracker: { expect: SECRET } }, { hold: readHold, decisions: [], tracker: { expect: EXPECT, x: 1 } },
    { hold: readHold, decisions: [], forge: { repo: SECRET, pr: '7' } }, { hold: SECRET, decisions: [] }]) {
    const r = check(input);
    expect([JSON.stringify(input).slice(0, 40), r.code]).toEqual([JSON.stringify(input).slice(0, 40), 1]);
    expect(r.out + r.err).not.toContain(SECRET);
    expect(readdirSync(r.dir)).toEqual(['stub']);
  }
});

// ---- the allow list ----
// The local strict-input section keeps the agreed lib/strict-input.js rows; each row is tested through the CLI only.
test('githubPrUrl: only the exact github.com PR URL row reads the forge, with its digits kept as given', () => {
  for (const [id, forge] of [[PR7, { repo: R, pr: 7 }],
    ['https://github.com/Sample-Dev/repo.js/pull/123456789012345', { repo: 'Sample-Dev/repo.js', pr: 123456789012345 }]]) {
    // Every comparable pointer is also a PR watch wait-record.js accepts.
    expect(validateWaitRecord(record('read-only', { wake: { mechanism: 'native-event', id, scope: 'PR watch' } }))).toEqual([]);
    const r = check({ hold: upstreamHold(id), forge, decisions: [decision()] });
    expect([id, r.code, r.states.forge, r.calls]).toEqual([id, 0, 'pass', [call(forge.pr, forge.repo), call(forge.pr, forge.repo)]]);
  }
  // With coordinates for PR 7, any looser reading of these would read the forge.
  for (const id of [`${PR7}/`, `${PR7}?x=1`, `${PR7}#top`, `https://github.com/${R}/pull/07`, `http://github.com/${R}/pull/7`,
    `https://GitHub.com/${R}/pull/7`, `https://github.com:443/${R}/pull/7`, `https://user@github.com/${R}/pull/7`,
    `https://git.example.org/${R}/pull/7`, `https://github.com/${R}/pulls/7`, `https://github.com/${R}/%70ull/7`,
    `https://github.com/${R}/pull/%37`, `https://github.com/a/b/c/pull/7`, `https://github.com/${R}/pull/7\u200b`, 'pr-7', `${R}#7`]) {
    const r = check({ hold: upstreamHold(id), forge: { repo: R, pr: 7 }, decisions: [decision()] });
    expect([id, r.code, r.states.forge, r.calls, r.persisted]).toEqual([id, 2, 'unknown', [], ['merge-into-dev']]);
  }
});

test('forge.repo follows the GitHub owner and repository rules of lib/strict-input.js', () => {
  // A dot-led repository name such as .github is a valid GitHub repository, so matching coordinates read it.
  const dotted = check({ hold: upstreamHold('https://github.com/octo/.github/pull/7'), forge: { repo: 'octo/.github', pr: 7 },
    decisions: [decision()] });
  expect([dotted.code, dotted.states.forge, dotted.calls]).toEqual([0, 'pass', [call(7, 'octo/.github'), call(7, 'octo/.github')]]);
  // A double hyphen, a trailing hyphen or a 40-character owner is not a GitHub owner.
  for (const name of ['oc--to/repo', 'octo-/repo', `${'o'.repeat(40)}/repo`, 'octo/re/po']) {
    const r = check({ hold: readHold, forge: { repo: name, pr: 7 }, decisions: [decision()] });
    expect([name, r.code, r.calls, readdirSync(r.dir)]).toEqual([name, 1, [], ['stub']]);
  }
});

test('repoSlug and branchName type a step target, but only token fields count as non-PR', () => {
  // A slug or refname with case, digits or dots is typed, yet could carry a PR (pull/8/head is GitHub's PR ref).
  for (const target of [{ repo: 'Sample-Dev/sample.repo1', path: 'docs/flow.md' }, { repo: R, ref: 'release/v1.2' },
    { repo: R, ref: 'pull/8/head' }, { repo: 'pull/8', path: 'docs/flow.md' }, { repo: R, path: 'docs/pr-8.md' },{ repo: '-dev/sample-repo', path: 'docs/flow.md' }, { repo: 'sample-dev/..', path: 'docs/flow.md' },
    { repo: 'a/b/c', path: 'docs/flow.md' }, { repo: R, ref: 'a..b' }, { repo: R, ref: 'flow.lock' }, { repo: R, ref: 'release/' },
    { repo: R, ref: 'release.' }]) {
    const r = check({ hold: { ...readHold, step: { ...step, target } }, decisions: [decision()] });
    expect([JSON.stringify(target), r.code, r.states.forge, r.calls]).toEqual([JSON.stringify(target), 2, 'unknown', []]);
  }
});

test('a PR URL outside the githubPrUrl row is unresolved even when coordinates match', () => {
  const long = check({ hold: upstreamHold(`https://github.com/${R}/pull/1234567890123456`), forge: { repo: R, pr: 1234567890123456 },
    decisions: [decision()] });
  expect([long.code, long.states.forge, long.calls, long.persisted]).toEqual([2, 'unknown', [], ['merge-into-dev']]);
});

test('--input must be strict UTF-8 and forge.repo a repoSlug, else exit 1 with nothing written', () => {
  const body = JSON.stringify({ hold: readHold, decisions: [decision()] });
  const at = body.indexOf('Merge the reviewed');
  for (const bytes of [Buffer.concat([Buffer.from(body.slice(0, at)), Buffer.from([0xff]), Buffer.from(body.slice(at))]),
    Buffer.from(`\ufeff${body}`)]) {
    const r = check(bytes);
    expect([r.code, r.persisted, readdirSync(r.dir)]).toEqual([1, [], ['stub']]);
  }
  for (const name of ['sample-dev/..', '-dev/sample-repo', 'sample-dev/.']) {
    const r = check({ hold: readHold, forge: { repo: name, pr: 7 }, decisions: [decision()] });
    expect([name, r.code, r.calls, readdirSync(r.dir)]).toEqual([name, 1, [], ['stub']]);
  }
});

const UUID_A = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const UUID_B = 'f0e1d2c3-b4a5-4968-8776-5a4b3c2d1e0f';
const SHA = 'c7d4b30aa880d94c04ae0d3527d3ef9e90d50486';
// A PR wait shaped like a real producer record (synthetic values): identity fields are typed, so that only the
// dependency, wake and evidence pointers decide whether the forge check can run.
const LAUNCH = `mcp:launch:${'0a79a382'.repeat(8)}`;
// Node ids: the task slot is a lowercase UUID or a T3 workflow step request label (<run>:<step label>:step-N:aN,
// its colons encoded as %253A), as in the scrubbed producer fixtures. A label holds when a segment is PR-like.
const nodeId = (verb = 'delegate-task', task = UUID_B) => `node:delegated-task:command%3Amcp%3A${UUID_A}%3A${verb}%3A${task}`;
const NODE = nodeId('delegate-task', 'sample-run%253Areviewer%253Astep-11%253Aa1');
const NODE_PR = nodeId('delegate-task', 'sample-run%253Apr-8%253Astep-11%253Aa1');
function producerPrWait(evidence = [SHA, PR7]) {
  const owner = { host: 'axat-vps', environmentId: UUID_A, threadId: LAUNCH, threadLink: `t3-thread://v2/${UUID_A}/${LAUNCH}` };
  return { record: record('read-only', { runId: `run:thread:mcp%3Alaunch%3A${'0a79a382'.repeat(8)}:ordinal:1`, owner, cleanupOwner: { ...owner },
    conditionId: '20261101-sample-run-a:step-3:step-4', authority: { scope: 'read-only', evidence: `t3-thread://v2/${UUID_A}/${UUID_B}` },
    waitKind: 'own-pr-ci-review', wake: { mechanism: 'native-event', id: PR7, scope: 'PR watch' },
    dependency: { kind: 'own-pr', id: PR7, evidence }, lastMeaningfulProgress: { at: '2026-12-18T09:00:00Z', evidence: PR7 } }),
    step: prStep(), grants: [] };
}

test('identity fields are typed, so a producer-shaped PR wait reaches the forge check', () => {
  expect(validateWaitRecord(producerPrWait().record)).toEqual([]);
  const missing = check({ hold: producerPrWait(), decisions: [decision()] });
  expect([missing.code, missing.states.forge, missing.terms.forge?.evidence, missing.calls])
    .toEqual([2, 'unknown', { missing: `forge read of ${R}#7` }, []]);
  const read = check({ hold: producerPrWait(), forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([read.code, read.states.forge, read.calls, read.persisted]).toEqual([0, 'pass', [call(), call()], ['merge-into-dev']]);
  // A node id whose label has a PR-like segment holds and names only its own path.
  const node = check({ hold: producerPrWait([SHA, NODE_PR]), forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([node.code, node.states.forge, node.terms.forge?.evidence.paths, node.calls])
    .toEqual([2, 'unknown', ['record.dependency.evidence[1]'], []]);
  // UUID and non-PR label node ids and run-relative evidence paths are non-PR, so such a wait reads the forge.
  const hold = producerPrWait([SHA, nodeId(), nodeId('thread-send'), NODE, 'evidence/stage-a/driver/record.md']);
  hold.record.nextAction.evidence = 'progress.md#next';
  const exact = check({ hold, forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([exact.code, exact.states.forge, exact.calls]).toEqual([0, 'pass', [call(), call()]]);
});

test('a node id label slot is non-PR unless a segment has a free digit or breaks its grammar', () => {
  // Digit-free segments and the named step-N and aN slots read the forge beside matching coordinates, so
  // reviewer-primary and pull-request words without a number are non-PR (digits only in named slots).
  for (const task of ['sample-run%253Areviewer%253Astep-11%253Aa1', '20261101-sample-run-b%253Aaxstack-author%253Astep-5%253Aa1%253Astep-7',
    'step-one', 'run%253Aaxstack-reviewer-primary%253Astep-1', 'merge-request-run', 'run%253Apull-request', 'run-', 'run--a']) {
    for (const verb of ['delegate-task', 'thread-send']) {
      const hold = structuredClone(readHold);
      hold.record.dependency.evidence[1] = nodeId(verb, task);
      // Proven non-PR with no coordinates is n/a; coordinates alone never name a PR.
      const r = check({ hold, decisions: [decision()] });
      expect([task, verb, r.code, r.states.forge, r.calls.length]).toEqual([task, verb, 0, 'n/a', 0]);
    }
  }
  // A free digit run holds, and so does a label that breaks the grammar.
  for (const task of ['run%253Apr-8', 'run%253A8', `${UUID_B}x`, 'run%253Amr-8', 'upstream-pr8', 'Run%253Astep', 'run%253astep', 'run%25step', 'run%2Fstep', 'run%253A%253Astep',
    'run%253A', '%253Arun', 'run_a', '-run', 'run\u00e9', 'run%253A\uff18', 'run\u200b']) {
    const hold = structuredClone(readHold);
    hold.record.dependency.evidence[1] = nodeId('delegate-task', task);
    const r = check({ hold, forge: { repo: R, pr: 7 }, decisions: [decision()] });
    const paths = validateWaitRecord(hold.record).length ? undefined : ['record.dependency.evidence[1]'];
    expect([task, r.code, r.states.forge, r.calls.length, r.terms.forge?.evidence.paths]).toEqual([task, 2, 'unknown', 0, paths]);
  }
});

test('run-relative paths and node ids hold unless they match their exact grammar', () => {
  for (const value of ['evidence/record-26.json', '../progress.md', 'evidence/../progress.md', 'progress.md#a1', 'progress.md#',
    'Progress.md', 'progress', 'progress.md#next#more', '/progress.md', 'progress.md/', 'docs//progress.md', 'pull-8.md',
    NODE_PR, nodeId('delegate-task', UUID_B.toUpperCase()), nodeId('send-thread'),
    `${nodeId()}%3Aa1`, nodeId().replace('command%3Amcp', 'command%3Ampc'),
    `x${nodeId()}`, nodeId().replace('%3A', '%3a')]) {
    const hold = structuredClone(readHold);
    hold.record.dependency.evidence[1] = value;
    const r = check({ hold, forge: value === 'progress' ? undefined : { repo: R, pr: 7 }, decisions: [decision()] });
    // A plain token such as progress is already non-PR. Every other value holds with no read: on its own path, or
    // through an unresolved scope when wait-record.js rejects it (such as ../progress.md).
    const want = value === 'progress' ? [0, 'n/a', 0] : [2, 'unknown', 0];
    expect([value, r.code, r.states.forge, r.calls.length]).toEqual([value, ...want]);
    const paths = validateWaitRecord(hold.record).length ? undefined : ['record.dependency.evidence[1]'];
    if (value !== 'progress') expect([value, r.terms.forge.evidence.paths]).toEqual([value, paths]);
  }
});

test('a PR-like value in a typed identity field still holds', () => {
  for (const [path, value] of [['record.runId', 'run-pr-8'], ['record.conditionId', `${R}#8`], ['record.owner.threadId', 'pull%2F8'],
    ['record.cleanupOwner.environmentId', '8'], ['record.owner.threadLink', 't3-thread://v2/env/pr-8'],
    ['record.authority.scope', 'merge PR 8 into dev'], ['record.conditionId', 'mr-8']]) {
    const hold = structuredClone(readHold);
    setLeaf(hold, path, value);
    const r = check({ hold, forge: { repo: R, pr: 7 }, decisions: [decision()] });
    expect([path, value, r.states.forge, r.terms.forge?.evidence.paths, r.calls]).toEqual([path, value, 'unknown', [path], []]);
  }
});

// Each allow-listed pointer grammar keeps forge n/a and exit 0, so that the sweeps below can see a pass.
const ALLOWED = [
  ['token', 'record.dependency.evidence[0]', 'own-pr-ci-review'],
  ['token with one colon', 'record.dependency.id', 'thread:delegated-task'],
  // wait-record.js threadLink's scheme (wait-record.test.js t3-thread://thr-1), with token ids only.
  ['T3 thread link with a token id', 'record.dependency.evidence[1]', 't3-thread://thr-one'],
  // launch-check.js t3-thread://v2/<environment>/<thread>, with both ids UUIDs.
  ['T3 v2 thread link with UUIDs', 'record.authority.evidence', `t3-thread://v2/${UUID_A}/${UUID_B}`],
  // pr-digest.js oid and race-evidence.js COMMIT: 40 lowercase hex.
  ['commit id', 'record.lastMeaningfulProgress.evidence', SHA],
  // Run-relative evidence paths, as in the producer fixtures: token segments, a dotted extension, an optional anchor.
  ['run-relative evidence path', 'record.nextAction.evidence', 'progress.md'],
  ['run-relative evidence path with an anchor', 'record.nextAction.evidence', 'progress.md#next'],
  ['nested run-relative evidence path', 'record.dependency.evidence[1]', 'evidence/stage-a/driver/record.md'],
  ['run-relative brief', 'record.authority.evidence', 'brief.md'],
  // Delegated-task node ids: launch-check.test.js delegated-task:command%3Amcp%3A<parent>%3Adelegate-task%3A<child>,
  // with both ids lowercase UUIDs, for delegate-task and thread-send.
  ['delegated-task node id', 'record.dependency.evidence[0]', nodeId()],
  ['delegated-task node id for thread-send', 'record.wake.id', nodeId('thread-send')],
  ['delegated-task node id with a step request label', 'record.dependency.evidence[1]', NODE],
  // Identity and typed fields are not pointers: wait-record.js validates them, and only a PR-like value holds.
  ['typed identity: UUID environment', 'record.owner.environmentId', UUID_A],
  ['typed identity: launch thread id', 'record.owner.threadId', `mcp:launch:${'0a79a382'.repeat(8)}`],
  ['typed identity: launch run id', 'record.runId', `run:thread:mcp%3Alaunch%3A${'0a79a382'.repeat(8)}:ordinal:1`],
  ['typed identity: dated condition id', 'record.conditionId', '20261101-sample-run-a:step-3:step-4'],
  ['typed identity: T3 v2 link to a launch thread', 'record.cleanupOwner.threadLink',
    `t3-thread://v2/${UUID_A}/mcp:launch:${'0a79a382'.repeat(8)}`],
  ['typed: free-text authority scope', 'record.authority.scope', 'read-only'],
  ['typed: instant', 'record.nextEligibleCheck', '2026-12-11T10:00:00.5+05:30'],
  ['typed {repo, ref} target with token segments', 'step.target', { repo: R, ref: 'feat/flow-notes' }],
  ['typed {repo, path} target with token segments and extensions', 'step.target', { repo: R, path: 'docs/flow.notes.md' }],
];
function setLeaf(target, path, value) {
  const parts = path.match(/[^.[\]]+/g);
  let at = target;
  for (const part of parts.slice(0, -1)) at = at[part];
  at[parts.at(-1)] = value;
}
test('each allow-listed grammar stays n/a with no forge and exits 0', () => {
  for (const [label, path, value] of ALLOWED) {
    const hold = structuredClone(readHold);
    setLeaf(hold, path, value);
    expect([label, validateWaitRecord(hold.record)]).toEqual([label, []]);
    const r = check({ hold, decisions: [decision()] });
    expect([label, r.code, r.states.forge, r.calls, r.persisted]).toEqual([label, 0, 'n/a', [], ['merge-into-dev']]);
  }
});

// Every PR spelling from review rounds 1 to 4 of #976.
const SPELLINGS = [
  // round 1 and 2
  PR8, `https://git.example.org/${R}/pull/8`, `${R}#8`,
  // round 3
  `${PR8}/`, `${PR8}?x=1`, `${PR8}#top`, `https://github.com/${R}/%70ull/8`, `https://github.com/${R}/pull/%38`,
  `https://github.com/${R}/%2570ull/8`, '%70%72-8', `https://GitHub.com/${R}/Pull/8`, `HTTPS://github.com/${R}/pull/8`,
  'https://github.com/SAMPLE-DEV/SAMPLE-REPO/pull/8', 'pr-8', 'PR_8', 'pr8', 'Pr 8', '#8', '!8', 'upstream_pr-8',
  'upstream%5Fpr-8', 'merge-request-8', 'PullRequest8', 'mr!8', `https://github.com/${R}/pulls/8`,
  `https://gitlab.example.org/${R}/-/merge_requests/8`, `ssh://github.com/${R}/pull/8`, `https://github.com/${R}/pull/9007199254740993`,
  // round 4
  'pullRequestNumber=8', 'pullRequestId=8', 'prNumber=8', 'upstreamPR-8', 'pullRequestNumber%3D8',
  // look-alikes: zero-width, non-breaking space, full-width digit, Cyrillic homoglyph, combining mark, 16 digits
  `${PR8}\u200b`, 'pr\u00a08', `https://github.com/${R}/pull/\uff18`, `https://gith\u0443b.com/${R}/pull/8`, 'p\u0301r-8',
  `https://github.com/${R}/pull/1234567890123456`,
  // GitHub's PR ref namespace and bare paths, which repoSlug or branchName accept as typed fields
  'pull/8/head', 'pull/8', `${R}/pull/8`, 'pr.8',
  // T3 thread links whose ids carry dots or digits
  't3-thread://github.com/pull-8', 't3-thread://pull-8', '<t3-thread://env-one/pr-8>',
  // a bare number, a v2 link whose thread is not a UUID, and an Actions run URL
  '8', `t3-thread://v2/${UUID_A}/pull-8`, `https://github.com/${R}/actions/runs/8`,
  // GitHub autolinked references: GH-N (also encoded), owner/repo#N and issue URLs with and without a scheme
  'GH-8', 'gh-8', 'GH%2D8', 'GH%25252D8', `https://github.com/${R}/issues/8`, `github.com/${R}/issues/8`, nodeId('delegate-task', 'run%253Agh-8%253Astep-1'),
  // PR-like, digit and non-ASCII variants inside run-relative path segments and node id UUID slots
  'pull/8.md', 'docs/pr-8.md', 'progress.md#pr-8', 'progress.md#pr8', 'pr8.md', 'progress.md#\u0440r', 'progr\u0435ss.md',
  'progress\uff0emd', 'progress.md\u200b', `node:delegated-task:command%3Amcp%3A${UUID_A}%3Adelegate-task%3Apull-8`,
  `node:delegated-task:command%3Amcp%3A${UUID_A}%3Adelegate-task%3A${UUID_B.replace('0', '\uff10')}`,
  `node:delegated-task:command%3Amcp%3A${UUID_A.replace('-', '\u200b-')}%3Adelegate-task%3A${UUID_B}`,
  `node:delegated-task:command%3Amcp%3A${UUID_A}%3Adelegate-task%3A${UUID_B}%2Fpull%2F8`,
  // PR-like and malformed segments inside node id label slots
  nodeId('delegate-task', 'run%253Apr-8'), nodeId('delegate-task', 'upstream-pr8'), nodeId('thread-send', 'run%253A8'),
  nodeId('delegate-task', 'run%253Apull%253A8'), nodeId('delegate-task', 'run%253Amr-8%253Aa1'), nodeId('delegate-task', 'run%253A\uff18'),
  nodeId('delegate-task', 'run\u200b%253Astep-1'), nodeId('delegate-task', 'run%253Apull%252F8'),
];
// The sweeps run in process: hold-check's pure classifyInput is the classification its CLI prints, and forgeCheck is
// the scope and forge term handoff-check runs, with a counting stub in place of the forge-collect read. A passing
// stub read means any case that reached the read would pass, so a case holds only when it never reads. One spawned
// case per sweep is the end-to-end control.
const mod = await import(script);
const { forgeCheck } = mod;
// Pinned measurements, filled in from the run that implements the decision.
// The free-digit exceptions all sit in named slots: ordinal:N in the run ids, step-N and aN in the labels and node
// ids, step-N in the evidence path and the Linear key in the link.
const FREE_DIGIT_EXCEPTIONS = 26;
const FREE_DIGIT_EXCEPTIONS_BY_PATH = { 'hold.record.conditionId': 2, 'hold.record.dependency.evidence[1]': 3,
  'hold.record.dependency.evidence[2]': 2, 'hold.record.dependency.id': 6, 'hold.record.runId': 3, 'hold.record.wake.id': 4,
  'tracker.receipt.links[0]': 6 };
// 16 of the 17 non-PR waits are n/a; case-19 holds on the GitHub Actions run URL in its dependency evidence.
const NON_PR_FIXTURE_STATES = { 'case-01': 'n/a', 'case-02': 'n/a', 'case-03': 'n/a', 'case-05': 'n/a', 'case-06': 'n/a',
  'case-07': 'n/a', 'case-10': 'n/a', 'case-11': 'n/a', 'case-15': 'n/a', 'case-16': 'n/a', 'case-17': 'n/a',
  'case-19': 'unknown', 'case-21': 'n/a', 'case-22': 'n/a', 'case-23': 'n/a', 'case-25': 'n/a', 'case-26': 'n/a' };
const PASSING_READ = { exit: 0, started: true, out: { tool: 'forge-collect', terms: [], grantsAuthority: false, blockers: [] } };
// tracker-receipt's pure checkReceipt decides verification in process, as its CLI does for the tracker term.
function trackerVerified(tracker) {
  if (!tracker?.receipt) return false;
  try {
    return checkReceipt(structuredClone(tracker.receipt), { now: Date.now(), expected: parseExpect(tracker.expect) })
      .every((t) => t.state === 'pass' || t.state === 'n/a');
  } catch { return false; }
}
// A case whose input is invalid (the CLI exits 1) reports state invalid: it never reads and is never n/a.
function sweepCase(input) {
  let calls = 0;
  let holdOut = null;
  try { holdOut = classifyInput(structuredClone(input.hold)); } catch { holdOut = null; }
  try {
    const t = forgeCheck(input, holdOut, trackerVerified(input.tracker), () => { calls++; return PASSING_READ; });
    return { state: t.state, calls };
  } catch { return { state: 'invalid', calls }; }
}
const PROSE = ['record.diagnosis', 'record.nextAction.action', 'record.wake.scope', 'record.lifetime.scope', 'record.dependency.kind'];
function stringLeaves(value, path, out = []) {
  if (typeof value === 'string') out.push(path);
  else if (Array.isArray(value)) for (const [i, v] of value.entries()) stringLeaves(v, `${path}[${i}]`, out);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) stringLeaves(v, `${path}.${k}`, out);
  return out;
}

test('acceptance: any pointer outside the allow list leaves forge unknown with zero gh calls', () => {
  // Controls: the clean hold is n/a in process and through the CLI, and one held spelling holds through the CLI too.
  expect(sweepCase({ hold: readHold, decisions: [] })).toEqual({ state: 'n/a', calls: 0 });
  const base = check({ hold: readHold, decisions: [decision()] });
  expect([base.code, base.states.forge, base.calls]).toEqual([0, 'n/a', []]);
  const control = structuredClone(readHold);
  control.record.dependency.id = 'GH-8';
  const held = check({ hold: control, forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([held.code, held.states.forge, held.calls, held.persisted]).toEqual([2, 'unknown', [], ['merge-into-dev']]);
  const leaves = [...stringLeaves(readHold.record, 'record'), ...stringLeaves(readHold.step.target, 'step.target')]
    .filter((path) => !PROSE.includes(path));
  expect(leaves).toEqual(expect.arrayContaining(['record.owner.environmentId', 'record.owner.threadId', 'record.cleanupOwner.threadId',
    'record.conditionId', 'record.authority.evidence', 'record.nextAction.evidence', 'record.wake.id', 'record.dependency.id',
    'record.dependency.evidence[0]', 'record.dependency.evidence[1]', 'record.lastMeaningfulProgress.evidence']));
  const holds = [];
  for (const path of leaves) {
    for (const value of SPELLINGS) {
      const hold = structuredClone(readHold);
      setLeaf(hold, path, value);
      holds.push([`${path} ${value}`, hold]);
    }
  }
  // The typed ref field of a {repo, ref} target is swept too.
  for (const value of SPELLINGS) {
    const hold = { ...structuredClone(readHold), step: { ...step, target: { repo: R, ref: value } } };
    holds.push([`step.target.ref ${value}`, hold]);
  }
  // Each hold runs alone and beside PR 7 coordinates: neither may be n/a, pass or read.
  const escaped = [];
  for (const [label, hold] of holds) {
    for (const forge of [undefined, { repo: R, pr: 7 }]) {
      const r = sweepCase({ hold, forge, decisions: [] });
      if (r.state !== 'unknown' || r.calls) escaped.push(`${label} ${forge ? 'beside PR 7' : 'alone'}: ${r.state} calls=${r.calls}`);
    }
  }
  expect([holds.length * 2 > 3000, escaped.slice(0, 20)]).toEqual([true, []]);
});

// Shared look-alike vectors over every pointer leaf, from multi-letter allow-listed bases, so that replace vectors
// collide with a real letter. Each base alone keeps forge n/a (a PR URL base reads its matching forge); each
// look-alike of it must leave forge unknown with zero gh calls.
test('shared LOOKALIKES over every pointer leaf never pass as non-PR or read the forge', () => {
  const POINTER_LEAVES = ['record.authority.evidence', 'record.nextAction.evidence', 'record.wake.id', 'record.dependency.id',
    'record.dependency.evidence[0]', 'record.dependency.evidence[1]', 'record.lastMeaningfulProgress.evidence'];
  const rows = [
    ...POINTER_LEAVES.map((path) => [path, 'kit-sit']), ['record.dependency.id', 'oak:ash'],
    ['record.dependency.evidence[0]', 't3-thread://kit/sit'], ['record.dependency.evidence[1]', SHA],
    ['record.authority.evidence', `t3-thread://v2/${UUID_A}/${UUID_B}`],
    ['record.nextAction.evidence', 'kit/sit.md#next'], ['record.dependency.evidence[0]', nodeId()],
    ['record.dependency.evidence[1]', nodeId('delegate-task', 'kit-sit%253Akit')],
    ['step.target', { repo: 'kit/sit', ref: 'kit/sit' }, 'ref'], ['step.target', { repo: 'kit/sit', ref: 'kit/sit' }, 'repo'],
    ['step.target', { repo: 'kit/sit', path: 'kit/sit.md' }, 'path'],
  ];
  const hold = (path, value, field) => {
    const h = structuredClone(readHold);
    if (field) setLeaf(h, path, { ...value });
    else setLeaf(h, path, value);
    return h;
  };
  // Controls: one base through the CLI is n/a, and one look-alike of it holds through the CLI.
  const cliBase = check({ hold: hold('record.dependency.id', 'kit-sit'), decisions: [decision()] });
  expect([cliBase.code, cliBase.states.forge, cliBase.calls]).toEqual([0, 'n/a', []]);
  const cliLook = check({ hold: hold('record.dependency.id', applyLookalike(LOOKALIKES[0], 'kit-sit')), forge: { repo: R, pr: 7 },
    decisions: [decision()] });
  expect([cliLook.code, cliLook.states.forge, cliLook.calls, cliLook.persisted]).toEqual([2, 'unknown', [], ['merge-into-dev']]);
  const leaks = [];
  let cases = 0;
  const run = (label, input) => {
    cases++;
    const r = sweepCase(input);
    if (r.state !== 'unknown' || r.calls) leaks.push(`${label}: ${r.state} calls=${r.calls}`);
  };
  for (const [path, base, field] of rows) {
    const base0 = field ? base[field] : base;
    expect([path, field, base0, sweepCase({ hold: hold(path, base, field), decisions: [] })])
      .toEqual([path, field, base0, { state: 'n/a', calls: 0 }]);
    for (const vector of LOOKALIKES) {
      const value = applyLookalike(vector, base0);
      const h = field ? hold(path, { ...base, [field]: value }, field) : hold(path, value);
      // Alone and beside PR 7 coordinates, a look-alike that slipped through would be n/a or read the forge.
      for (const forge of [undefined, { repo: R, pr: 7 }]) run(`${path}${field ? `.${field}` : ''} ${vector.name}`, { hold: h, forge, decisions: [] });
    }
  }
  // A canonical PR URL base reads only its own coordinates; each look-alike of it is unresolved.
  const prBase = 'https://github.com/kit/sit/pull/7';
  expect(sweepCase({ hold: upstreamHold(prBase), forge: { repo: 'kit/sit', pr: 7 }, decisions: [] })).toEqual({ state: 'pass', calls: 1 });
  const prRead = check({ hold: upstreamHold(prBase), forge: { repo: 'kit/sit', pr: 7 }, decisions: [decision()] });
  expect([prRead.code, prRead.states.forge, prRead.calls]).toEqual([0, 'pass', [call(7, 'kit/sit'), call(7, 'kit/sit')]]);
  for (const vector of LOOKALIKES) {
    run(`githubPrUrl ${vector.name}`, { hold: upstreamHold(applyLookalike(vector, prBase)), forge: { repo: 'kit/sit', pr: 7 }, decisions: [] });
  }
  expect([cases > 1500, leaks.slice(0, 20)]).toEqual([true, []]);
});

// ---- review round 1 of the handoff check ----
// Each case runs twice: with no coordinates and beside unrelated PR 7 coordinates. Neither may read or pass.
function expectHeld(label, hold, extra = {}) {
  for (const forge of [undefined, { repo: R, pr: 7 }]) {
    const r = check({ hold, forge, decisions: [decision()], ...extra });
    expect([label, forge ? 'beside PR 7' : 'alone', r.states.forge, r.calls, r.persisted])
      .toEqual([label, forge ? 'beside PR 7' : 'alone', 'unknown', [], ['merge-into-dev']]);
  }
}

// GitHub's autolinked references (docs.github.com, autolinked-references-and-urls): #N, GH-N, owner/repo#N, and
// issue and pull request URLs.
test('round 1: GitHub autolinked references hold in typed fields and node labels', () => {
  for (const [path, value] of [['record.conditionId', 'GH-8'], ['record.conditionId', 'GH%2D8'], ['record.conditionId', 'gh-8'],
    ['record.runId', 'run-GH%25252D8'], ['record.conditionId', '#8'], ['record.conditionId', `${R}#8`],
    ['record.authority.scope', 'see GH-8'], ['record.conditionId', `github.com/${R}/issues/8`],
    ['record.conditionId', `https://github.com/${R}/issues/8`], ['record.conditionId', 'run%E0%A4%A'],
    ['record.dependency.evidence[1]', nodeId('delegate-task', 'run%253Agh-8%253Astep-1')]]) {
    const hold = structuredClone(readHold);
    setLeaf(hold, path, value);
    expectHeld(`${path} ${value}`, hold);
  }
});

test('council: a target outside hold-check\'s four read shapes holds at step.target', () => {
  // In process for every shape, alone and beside PR 7 and PR 8; one spawned control.
  for (const target of [{ reviews: [{ pr: { id: 8 } }] }, { reviews: [{ pr: 8 }] }, { meta: { number: 8 } }, { count: 8 }, { item: 8 },
    { repo: R, pr: 8, extra: 1 }, { reviews: [{ pullRequest: { id: 'x' } }] }]) {
    for (const forge of [undefined, { repo: R, pr: 7 }, { repo: R, pr: 8 }]) {
      expect([JSON.stringify(target), forge?.pr, sweepCase({ hold: { ...readHold, step: { ...step, target } }, forge, decisions: [] })])
        .toEqual([JSON.stringify(target), forge?.pr, { state: 'unknown', calls: 0 }]);
    }
  }
  const hold = { ...readHold, step: { ...step, target: { reviews: [{ pr: { id: 8 } }] } } };
  expectHeld('spawned control', hold);
  const r = check({ hold, decisions: [decision()] });
  expect(r.terms.forge.evidence.paths).toEqual(['step.target']);
});

test('round 1: untyped target keys never reach the output', () => {
  const target = { repo: R, [`https://example.org/${SECRET}`]: 'x', nested: { [`k-${SECRET}`]: 'https://example.org/value' } };
  for (const args of [['--json'], []]) {
    const r = check({ hold: { ...readHold, step: { ...step, target } }, forge: { repo: R, pr: 7 }, decisions: [decision()] }, { args });
    expect([r.code, r.calls, r.out.includes(SECRET), r.err.includes(SECRET)]).toEqual([2, [], false, false]);
  }
  const r = check({ hold: { ...readHold, step: { ...step, target } }, decisions: [decision()] });
  // Known keys keep their schema name (repo holds as an untyped slug); other keys are [key N], whatever their text.
  // An untyped target is one fixed path, whatever its keys say.
  expect(r.terms.forge.evidence.paths).toEqual(['step.target']);
});

test('round 1: an invalid --decisions path exits 1 before any check, read or write', () => {
  for (const name of ['decisions.txt', '', 'a//decisions.json', 'a/../decisions.json', './decisions.json', 'decisions.json/', '.json']) {
    const dir = runDir();
    // A raw string path: join() would normalize the // . and .. segments this test needs.
    const r = check({ hold: prHold, forge: { repo: R, pr: 7 }, decisions: [decision()] }, { dir, store: name && `${dir}/${name}` });
    expect([name, r.code, r.calls, readdirSync(dir).sort()]).toEqual([name, 1, [], ['stub']]);
  }
});

test('round 1: a tracker item that names a pull request feeds the PR scope', () => {
  const prReceipt = () => ({ ...receipt(), item: { id: '8', url: PR8, updatedAt: ago(3600) }, links: [PR8] });
  expectHeld('verified PR receipt', readHold, { tracker: { expect: `github:${R}#8`, receipt: prReceipt() } });
  expectHeld('stale PR receipt', readHold, { tracker: { expect: `github:${R}#8`, receipt: { ...prReceipt(), readAt: ago(7200) } } });
  expectHeld('issue receipt', readHold, { tracker: { expect: EXPECT, receipt: receipt() } });
  expectHeld('no receipt', readHold, { tracker: { expect: `github:${R}#8` } });
  // A verified Linear item is not a GitHub pull request, so the forge check stays n/a.
  const linear = check({ hold: readHold, tracker: { expect: LINEAR, receipt: linearReceipt() }, decisions: [decision()] });
  expect([linear.code, linear.states.tracker, linear.states.forge, linear.calls]).toEqual([0, 'pass', 'n/a', []]);
});

// ---- council decision for #995 round 2: positive closed grammars over the whole surface ----
// A real-shaped non-PR wait (synthetic values) that touches every grammar row, with a verified Linear tracker.
const LAUNCH_HEX = '0a79a382'.repeat(8);
const STEP_LABEL = '20261101-sample-run-b%253Aaxstack-author%253Astep-5%253Aa1';
const richWho = { host: 'axat-vps', environmentId: UUID_A, threadId: UUID_B, threadLink: `t3-thread://v2/${UUID_A}/${UUID_B}` };
const richRecord = () => ({
  schemaVersion: 2, recordType: 'waiting-turn', runId: `run:thread:${UUID_A}:ordinal:12`, recordedAt: '2026-11-20T10:10:19Z',
  owner: { ...richWho }, conditionId: '20261101-sample-run-b:step-6', diagnosis: 'sample diagnosis',
  authority: { scope: 'sample authority scope', evidence: 'progress.md#authority' },
  nextAction: { action: 'sample next action', mode: 'agent', evidence: 'progress.md#next' },
  wake: { mechanism: 'native-event', id: nodeId('delegate-task', STEP_LABEL), scope: 'delegated task completion' },
  lifetime: { scope: 'run', expiresAt: '2026-11-21T10:10:00Z' }, cleanupOwner: { ...richWho }, waitKind: 'active-worker', pause: false,
  dependency: { kind: 'delegated-task', id: nodeId('thread-send', `${STEP_LABEL}%253Astep-7`),
    evidence: [SHA, 'evidence/driver/record-step-35.json', `run:thread:mcp%3Alaunch%3A${LAUNCH_HEX}:ordinal:1`] },
  lastMeaningfulProgress: { at: '2026-11-20T10:10:00Z', evidence: 'progress.md' }, nextEligibleCheck: '2026-11-20T12:45:00Z',
});
const richStep = () => ({ class: 'read-only', target: { repo: 'sample-owner/sample-repo-a', path: 'docs/flow.md' }, undo: [],
  description: 'Read the flow notes', assumption: 'The recommended default holds' });
const richInput = () => ({ hold: { record: richRecord(), step: richStep(), grants: [] }, tracker: { expect: LINEAR, receipt: linearReceipt() },
  decisions: [] });

test('council: PR 8 in step.class, step.undo, grants or a tracker leaf never reads another PR', () => {
  const withTracker = (tracker) => ({ ...readHold, _tracker: tracker });
  const cases = [
    ['step.class', { ...readHold, step: { ...step, class: PR8 } }],
    ['step.undo', { ...readHold, step: { ...step, undo: [PR8] } }],
    ['grants', { ...readHold, grants: [PR8] }],
    ['verified Linear links PR 8', withTracker({ expect: LINEAR, receipt: { ...linearReceipt(), links: [linearReceipt().links[0], PR8] } })],
    ['unverified item.url PR 8', withTracker({ expect: LINEAR, receipt: { ...linearReceipt(), item: { ...linearReceipt().item, url: PR8 } } })],
  ];
  // In process: alone and beside PR 7 never read; beside matching PR 8 a proven scope reads PR 8, while an unverified
  // tracker counts only its PR URL, so its other leaves stay unresolved and it never reads at all.
  for (const [label, { _tracker, ...hold }] of [...cases, ['unverified notion expect', { ...readHold,
    _tracker: { expect: `notion:${'a'.repeat(32)}` } }]]) {
    const extra = _tracker ? { tracker: _tracker } : {};
    for (const forge of [undefined, { repo: R, pr: 7 }]) {
      expect([label, forge?.pr, sweepCase({ hold, forge, decisions: [], ...extra })]).toEqual([label, forge?.pr, { state: 'unknown', calls: 0 }]);
    }
    const want = label.startsWith('unverified') ? { state: 'unknown', calls: 0 } : { state: 'pass', calls: 1 };
    expect([label, sweepCase({ hold, forge: { repo: R, pr: 8 }, decisions: [], ...extra })]).toEqual([label, want]);
  }
  // Spawned controls: PR 8 in grants holds beside PR 7 and reads PR 8 beside PR 8.
  expectHeld('spawned grants control', { ...readHold, grants: [PR8] });
  const read = check({ hold: { ...readHold, grants: [PR8] }, forge: { repo: R, pr: 8 }, decisions: [decision()] });
  expect([read.states.forge, read.calls]).toEqual(['pass', [call(8), call(8)]]);
});

test('council: a mutating hold keeps its typed {repo, pr} target and reads PR 7', () => {
  const hold = { record: record(), step: { class: 'merge-own-pr', target: { repo: R, pr: 7 }, undo: [], description: 'Merge the PR',
    assumption: 'The reviewed head is current' }, grants: [] };
  const r = check({ hold, forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([r.code, r.states.hold, r.terms.hold.evidence.holdCode, r.states.forge, r.calls]).toEqual([2, 'fail', 'irreversible', 'pass',
    [call(), call()]]);
});

test('council: every Object.prototype name, an unknown flag or a positional exits 1 before any I/O', () => {
  // In process for every name: a valid input that would write its decisions if the arguments were accepted.
  const { main } = mod;
  const dir = runDir();
  const input = join(dir, 'input.json');
  writeFileSync(input, JSON.stringify({ hold: readHold, decisions: [decision()] }));
  const extras = [...Object.getOwnPropertyNames(Object.prototype).flatMap((name) => [[name], [name, 'foo'], [`--${name}`, 'foo']]),
    ['--unknown', 'foo'], ['positional'], ['--json', '--json'], ['--input']];
  for (const extra of extras) {
    let err = '';
    const code = main(['check', '--input', input, '--decisions', join(dir, 'decisions.json'), ...extra], { stdout: () => {}, stderr: (t) => { err += t; } });
    expect([extra.join(' '), code, readdirSync(dir)]).toEqual([extra.join(' '), 1, ['input.json']]);
    expect(err).not.toContain('foo');
  }
  // Spawned controls: no forge read and no decision file.
  for (const extra of [['constructor'], ['__proto__', 'x'], ['positional']]) {
    const d = runDir();
    const r = check({ hold: prHold, forge: { repo: R, pr: 7 }, decisions: [decision()] }, { dir: d, args: ['--json', ...extra] });
    expect([extra.join(' '), r.code, r.calls, readdirSync(d)]).toEqual([extra.join(' '), 1, [], ['stub']]);
  }
});

// Every position of the whole surface: record leaves and containers (prose excepted), step class, target, undo and
// grants, and the tracker expect, item and links.
const PROSE_PATHS = new Set(['hold.record.diagnosis', 'hold.record.nextAction.action', 'hold.record.wake.scope',
  'hold.record.lifetime.scope', 'hold.record.dependency.kind']);
function surfacePositions(input) {
  const out = [];
  const walk = (value, path) => {
    if (!PROSE_PATHS.has(path)) out.push(path);
    if (Array.isArray(value)) for (const [i, v] of value.entries()) walk(v, `${path}[${i}]`);
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`);
  };
  walk(input.hold.record, 'hold.record');
  walk(input.hold.step.target, 'hold.step.target');
  out.push('hold.step.class', 'hold.step.undo', 'hold.step.undo[0]', 'hold.grants', 'hold.grants[0]', 'tracker.expect',
    'tracker.receipt.item.id', 'tracker.receipt.item.url', 'tracker.receipt.links', 'tracker.receipt.links[0]', 'tracker.receipt.links[1]');
  return out;
}
const encodeTimes = (text, n) => (n ? encodeTimes(encodeURIComponent(text), n - 1) : text);
const nest = (value, key, depth) => (depth ? nest(key === null ? [value] : { [key]: value }, key, depth - 1) : value);
function plantPayloads() {
  const forms = ['8', '#8', 'GH-8', 'pr-8', 'pull/8', `${R}#8`, PR8, `https://github.com/${R}/issues/8`];
  const payloads = [8];
  for (const form of forms) for (let n = 0; n <= 3; n++) payloads.push(encodeTimes(form, n));
  for (const base of [8, PR8]) for (const key of ['pr', 'id', 'number', 'note', null]) for (let d = 1; d <= 3; d++) payloads.push(nest(base, key, d));
  return payloads;
}

test('council: PR 8 planted anywhere on the surface is never n/a and never reads another PR', () => {
  const base = richInput();
  expect(sweepCase(base)).toEqual({ state: 'n/a', calls: 0 });
  const positions = surfacePositions(base);
  const payloads = plantPayloads();
  const escaped = [];
  let cases = 0;
  for (const path of positions) {
    for (const payload of payloads) {
      const input = structuredClone(base);
      setLeaf(input, path, structuredClone(payload));
      for (const forge of [undefined, { repo: R, pr: 7 }, { repo: R, pr: 8 }]) {
        cases++;
        const r = sweepCase({ ...input, forge });
        const readOther = forge?.pr !== 8 && r.calls > 0;
        if (r.state === 'n/a' || readOther) escaped.push(`${path} ${JSON.stringify(payload)} ${forge?.pr ?? 'none'}: ${r.state} calls=${r.calls}`);
      }
    }
  }
  expect([positions.length > 40, cases > 10000, escaped.slice(0, 20)]).toEqual([true, true, []]);
});

// Every non-prose string leaf of the surface, with an 8 inserted at every offset. Only named digit slots (step-N, aN,
// ordinal:N and the Linear key) may stay non-PR; the count of those exceptions is pinned.
function stringPositions(input) {
  const out = [];
  const walk = (value, path) => {
    if (typeof value === 'string') { if (!PROSE_PATHS.has(path)) out.push([path, value]); }
    else if (Array.isArray(value)) for (const [i, v] of value.entries()) walk(v, `${path}[${i}]`);
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`);
  };
  walk(input.hold.record, 'hold.record');
  walk(input.hold.step.target, 'hold.step.target');
  walk(input.hold.step.class, 'hold.step.class');
  walk(input.tracker.expect, 'tracker.expect');
  walk(input.tracker.receipt.item.id, 'tracker.receipt.item.id');
  walk(input.tracker.receipt.item.url, 'tracker.receipt.item.url');
  walk(input.tracker.receipt.links, 'tracker.receipt.links');
  return out;
}
test('council: a free digit anywhere but a named slot makes forge unknown', () => {
  const base = richInput();
  const exceptions = [];
  let cases = 0;
  for (const [path, value] of stringPositions(base)) {
    for (let i = 0; i <= value.length; i++) {
      const input = structuredClone(base);
      setLeaf(input, path, `${value.slice(0, i)}8${value.slice(i)}`);
      cases++;
      const r = sweepCase(input);
      expect(r.calls).toBe(0);
      // invalid is the CLI's exit 1 (an expect tracker-receipt cannot parse): held, never read.
      if (r.state !== 'unknown' && r.state !== 'invalid') exceptions.push(`${path}@${i}:${r.state}`);
    }
  }
  const byPath = {};
  for (const e of exceptions) { const path = e.slice(0, e.indexOf('@')); byPath[path] = (byPath[path] ?? 0) + 1; }
  expect([cases > 1000, exceptions.every((e) => e.endsWith(':n/a')), exceptions.length, byPath]).toEqual([true, true, FREE_DIGIT_EXCEPTIONS,
    FREE_DIGIT_EXCEPTIONS_BY_PATH]);
});

// The 27 scrubbed producer fixtures (tests/workflows/fixtures/wait-v1-typed), each record built as wait-record.js
// build does: the typed facts with schemaVersion 2. At least 6 of the 7 PR waits classify; case-18 holds on its
// GitHub Actions run URL.
const FIXTURES = `${repo}/tests/workflows/fixtures/wait-v1-typed`;
const fixtureCases = () => readdirSync(FIXTURES).sort().flatMap((f) => JSON.parse(readFileSync(join(FIXTURES, f), 'utf8')));
test('council: the 27 producer fixtures classify at least 6 of 7 PR waits', () => {
  const first = fixtureCases()[0];
  const built = Bun.spawnSync([process.execPath, '--no-env-file', `${repo}/skills/axstack/scripts/wait-record.js`, 'build', '--input', '-',
    '--json'], { stdin: Buffer.from(JSON.stringify(first.input)) });
  expect(JSON.parse(built.stdout.toString()).record).toEqual({ schemaVersion: 2, ...first.input });
  const pr = {};
  const other = {};
  for (const c of fixtureCases()) {
    if (c.input.recordType !== 'waiting-turn') continue;
    const record = { schemaVersion: 2, ...c.input };
    const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(String(record.wake.id));
    const hold = { record, step: { ...richStep(), target: { repo: 'sample-owner/sample-repo-a', path: 'docs/flow.md' } }, grants: [] };
    if (c.prWait) pr[c.case] = sweepCase({ hold, forge: { repo: m[1], pr: Number(m[2]) }, decisions: [] }).state;
    else other[c.case] = sweepCase({ hold, decisions: [] }).state;
  }
  const classified = Object.keys(pr).filter((k) => pr[k] === 'pass').sort();
  expect([Object.keys(pr).length, Object.keys(other).length]).toEqual([7, 17]);
  expect([classified, pr['case-18']]).toEqual([['case-08', 'case-09', 'case-12', 'case-13', 'case-14', 'case-27'], 'unknown']);
  expect(other).toEqual(NON_PR_FIXTURE_STATES);
});

// One positive control per grammar row: each value, alone in its leaf, keeps forge n/a in process.
test('council: each grammar row admits its cited form', () => {
  const rows = [
    ['token', 'hold.record.dependency.evidence[0]', 'own-pr-ci-review'],
    ['phrase', 'hold.record.authority.scope', 'sample authority scope'],
    ['UUID', 'hold.record.owner.environmentId', UUID_A],
    ['launch thread id', 'hold.record.owner.threadId', `mcp:launch:${LAUNCH_HEX}`],
    ['T3 token link', 'hold.record.dependency.evidence[0]', 't3-thread://thr-one'],
    ['T3 v2 link to a launch thread', 'hold.record.owner.threadLink', `t3-thread://v2/${UUID_A}/mcp:launch:${LAUNCH_HEX}`],
    ['instant', 'hold.record.nextEligibleCheck', '2026-12-11T10:00:00.5+05:30'],
    ['run id on a UUID thread', 'hold.record.runId', `run:thread:${UUID_B}:ordinal:9`],
    ['run id on a delegated-task thread', 'hold.record.dependency.evidence[2]',
      `run:thread:thread%3Adelegated-task%3Acommand%253Amcp%253A${UUID_A}%253Adelegate-task%253A20261101-sample-run-b%25253Aaxstack-author%25253Astep-5%25253Aa1:ordinal:1`],
    ['dated label', 'hold.record.dependency.id', '20261101-sample-run-a:axstack-advisor-x:step-2:a1'],
    ['node id with a UUID slot', 'hold.record.wake.id', nodeId()],
    ['scheduled task id', 'hold.record.nextAction.evidence', `scheduled-task:command:mcp:${UUID_A}:schedule-task:20261101-sample-run-c%3Astep-16%3Astep-17`],
    ['evidence path with a step slot', 'hold.record.lastMeaningfulProgress.evidence', 'evidence/driver/record-step-22.json'],
    ['commit id', 'hold.record.lastMeaningfulProgress.evidence', SHA],
    ['{repo, ref} target', 'hold.step.target', { repo: R, ref: 'feat/flow-notes' }],
    ['{repo, runId} target', 'hold.step.target', { repo: R, runId: 9001 }],
    ['notion tracker', 'tracker', null],
  ];
  for (const [label, path, value] of rows) {
    const input = richInput();
    if (path === 'tracker') {
      const id = '0123abcd0123456789ab0123456789ab';
      const url = `https://www.notion.so/sample-space/Sample-Page-${id}`;
      input.tracker = { expect: `notion:${id}`, receipt: { ...linearReceipt(), system: 'notion', item: { id, url, updatedAt: ago(3600) },
        links: [url] } };
    } else setLeaf(input, path, value);
    expect([label, sweepCase(input)]).toEqual([label, { state: 'n/a', calls: 0 }]);
  }
});

// ---- review round 3: owner parity for every semantic row, and no recursion on invalid records ----
test('round 3: an impossible instant is unresolved, alone and beside matching PR coordinates', () => {
  const impossible = '2026-99-99T99:99:99Z';
  const alone = structuredClone(readHold);
  alone.record.dependency.id = impossible;
  const r = check({ hold: alone, decisions: [decision()] });
  expect([r.code, r.states.forge, r.terms.forge.evidence.paths, r.calls]).toEqual([2, 'unknown', ['record.dependency.id'], []]);
  const beside = { ...structuredClone(alone), step: prStep() };
  const read = check({ hold: beside, forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([read.code, read.states.forge, read.calls, read.persisted]).toEqual([2, 'unknown', [], ['merge-into-dev']]);
});

// For every row naming a form an owner already validates, a sample the owner rejects is unresolved here. Each owner
// check is the owner's own: an exported predicate, or wait-record.js validateWaitRecord naming the field it rejects.
const waitRejects = (field, record) => validateWaitRecord(record).includes(field);
const OWNER_PARITY = [
  ['instant (wait-record.js instant)', (v) => waitRejects('recordedAt', { recordedAt: v }),
    ['2026-99-99T99:99:99Z', '2026-13-01T00:00:00Z', '2026-12-18T25:00:00Z', '2026-12-18T10:61:00Z', '2026-12-18T10:00:61Z']],
  ['run id (wait-record.js validId)', (v) => !validId(v),
    [`run:thread:thread%3Adelegated-task%3Acommand%253Amcp%253A${UUID_A}%253Adelegate-task%253A${Array(40).fill('step-1').join('%25253A')}:ordinal:1`]],
  ['T3 link (wait-record.js threadLink)', (v) => waitRejects('owner', { owner: { host: 'io', environmentId: 'e', threadId: 't', threadLink: v } }),
    [`t3-thread://${'a'.repeat(1100)}`, 't3-thread://thr one']],
  ['UUID (tracker-receipt.js parseExpect notion id)', (v) => { try { parseExpect(`notion:${v}`); return false; } catch { return true; } },
    [UUID_A.toUpperCase(), `${UUID_A}0`, UUID_A.replace('-', '')]],
  ['githubPrUrl (lib/strict-input.js)', (v) => githubPrUrl(v) === null, [`${PR8}/`, `https://github.com/${R}/pull/08`]],
];
test('round 3: a sample an owner rejects is unresolved for every semantic row', () => {
  for (const [row, ownerRejects, samples] of OWNER_PARITY) {
    for (const sample of samples) {
      const hold = structuredClone(readHold);
      hold.record.dependency.evidence[1] = sample;
      // Alone, an accepted sample would be n/a, so unknown proves the row refused it.
      const r = sweepCase({ hold, decisions: [] });
      expect([row, sample, ownerRejects(sample), r]).toEqual([row, sample, true, { state: 'unknown', calls: 0 }]);
    }
  }
});

test('round 3: a deeply nested invalid record still records the decision and never reads', () => {
  const deep = `${'['.repeat(50000)}${']'.repeat(50000)}`;
  const body = JSON.stringify({ hold: prHold, forge: { repo: R, pr: 7 }, decisions: [decision()] })
    .replace('"schemaVersion":2,', `"schemaVersion":2,"deep":${deep},`);
  expect(body.length > 100000).toBe(true);
  const r = check(body);
  expect([r.code, r.states.forge, r.calls, r.persisted]).toEqual([2, 'unknown', [], ['merge-into-dev']]);
});

// Disabling the sync makes this fail: a Return step that stops naming the handoff check drops the call.
test('lifecycle Return step requires handoff-check.js before a hold or question reaches a parent', () => {
  const text = readFileSync(lifecycle, 'utf8');
  const ret = text.slice(text.indexOf('5. **Return.**'));
  expect(ret.startsWith('5. **Return.**')).toBe(true);
  expect(ret).toContain('handoff-check.js');
  expect(ret).toMatch(/hold or question/);
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(LIFECYCLE_BYTES_ON_MAIN);
});

// The Return step points at building the Wait record before a waiting stop, because handoff-check reads that record.
// wait-v2.md ships with the Wait v2 producer; the link resolves once that change merges.
test('lifecycle Return step points to building the Wait record before a waiting stop', () => {
  const text = readFileSync(lifecycle, 'utf8');
  const ret = text.slice(text.indexOf('5. **Return.**'));
  expect(ret).toMatch(/Before a waiting stop, build\s+the Wait record \(\[wait-v2\]\(wait-v2\.md\)\)\./);
  expect(ret.indexOf('wait-v2.md')).toBeLessThan(ret.indexOf('handoff-check.js'));
});
