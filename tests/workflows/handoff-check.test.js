import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { collect, parseRequest } from '../../skills/axstack/scripts/forge-collect.js';
import { CLASSES, classifyInput } from '../../skills/axstack/scripts/hold-check.js';
import { githubPrUrl } from '../../skills/axstack/scripts/lib/strict-input.js';
import { validateWaitRecord } from '../../skills/axstack/scripts/wait-record.js';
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
    statusCheckRollup: { contexts: page([{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }]) } } }] } });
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
function check(input, { dir = runDir(), stub, args = ['--json'], env = {}, store = join(dir, 'decisions.json') } = {}) {
  const stubDir = stub ?? forgeStub(dir);
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(typeof input === 'string' ? input : JSON.stringify(input));
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, 'check', '--input', '-', '--decisions', store, ...args], {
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
    'scope not compared here', 'dependency.pr', 'parseRequest', 'legacy', 'The retired forge key', 'Trust boundary', TERMS.join(', ')]) {
    expect(text).toContain(s);
  }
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

test('a typed target or a githubPrUrl dependency.id only vetoes: another PR holds, never selects', () => {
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
  for (const [label, hold, want] of cases) expect([label, sweepCase({ hold, decisions: [] })]).toEqual([label, want]);
  for (const hold of [cases[0][1], cases[2][1], ...cases.slice(7, 11).map(([, h]) => h)]) {
    const r = check({ hold, decisions: [decision()] });
    expect([JSON.stringify(hold.step.target), r.code, r.states.forge, r.calls, r.persisted])
      .toEqual([JSON.stringify(hold.step.target), 2, 'unknown', [], ['merge-into-dev']]);
  }
});

// The parser domain: every {repo, pr} target hold-check's read shape accepts but forge-collect's parseRequest rejects.
test('a target hold-check accepts but parseRequest rejects holds with zero reads beside PR 7 and null', () => {
  const owners = ['sample-dev', 'other_dev', 'other.dev', 'other--dev', '-x', 'a'.repeat(40), 'Other_Dev', 'OTHER.DEV', '_dev'];
  const names = ['sample-repo', 'n'.repeat(101), 'Sample-Repo', 'sample_repo', 'repo.git'];
  const numbers = [7, 8, 999999999999999, 1000000000000000, Number.MAX_SAFE_INTEGER];
  const targets = owners.flatMap((o) => names.flatMap((n) => numbers.map((pr) => ({ repo: `${o}/${n}`, pr }))))
    .filter((t) => CLASSES.get('read-only').target(t) && parseRequest({ repo: t.repo, number: t.pr }) === null);
  expect(targets.length).toBeGreaterThan(60);
  for (const target of targets) {
    for (const [dep, hold] of [['PR 7', prHold], ['null', readHold]]) {
      const label = `${JSON.stringify(target)} beside ${dep}`;
      expect([label, sweepCase({ hold: { ...hold, step: { ...step, target } }, decisions: [] })]).toEqual([label, HELD]);
    }
  }
});

test('the tracker never selects or vetoes forge scope', () => {
  const tracker = { expect: `github:${R}#8`, receipt: { ...receipt(), item: { id: '8', url: PR8, updatedAt: ago(3600) }, links: [PR8] } };
  for (const [label, hold, want] of [['PR 7 wait', prHold, READ7], ['null wait', readHold, { state: 'n/a', reads: [] }],
    ['legacy wait', PRECONDITIONS[0][1], HELD]]) {
    for (const t of [tracker, { expect: EXPECT, receipt: receipt() }, { expect: `github:${R}#8` }]) {
      expect([label, t.expect, sweepCase({ hold, tracker: t, decisions: [] })]).toEqual([label, t.expect, want]);
    }
  }
  const pr = check({ hold: prHold, tracker, decisions: [decision()] });
  expect([pr.states.tracker, pr.states.forge, pr.calls]).toEqual(['pass', 'pass', [call(), call()]]);
  const none = check({ hold: readHold, tracker, decisions: [decision()] });
  expect([none.code, none.states.tracker, none.states.forge, none.calls]).toEqual([0, 'pass', 'n/a', []]);
});

// ---- council recovery for #1007 round 2: dependency.id is a canonical PR URL or a named non-PR id, else it holds ----
const idHold = (id, pr7) => (pr7 ? { ...prHold, record: prRecord('read-only', { repo: R, number: 7 }, id) }
  : withPr(null, { dependency: { ...record().dependency, id } }));
// One dependency.id beside PR 7 or null; masked says validateWaitRecord refused the record before the id veto.
const idCase = (id, pr7) => ({ ...sweepCase({ hold: idHold(id, pr7), decisions: [] }), masked: validateWaitRecord(idHold(id, pr7).record).length > 0 });
const CANON8 = `https://github.com/${R}/pull/8`;
const pct = (c, depth, upper) => `%${'25'.repeat(depth - 1)}${c.charCodeAt(0).toString(16).padStart(2, '0')[upper ? 'toUpperCase' : 'toLowerCase']()}`;
const flip = (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase());
function prVariants() {
  const out = new Set([CANON8, CANON8.toUpperCase(), encodeURIComponent(CANON8), encodeURIComponent(encodeURIComponent(CANON8)),
    `https://github.com/${R}/issues/8`, `${R}#8`, `${CANON8}/`, `${CANON8}?x`, `${CANON8}#x`, '#8', 'GH-8', 'gh-8', 'pr-8', 'PR-8', '8',
    'pull/8', 'DEF-123', 'hold-1', 'check-1']);
  for (const [i, c] of [...CANON8].entries()) {
    for (const depth of [1, 2, 3]) for (const upper of [true, false]) out.add(CANON8.slice(0, i) + pct(c, depth, upper) + CANON8.slice(i + 1));
    out.add(CANON8.slice(0, i) + flip(c) + CANON8.slice(i + 1));
  }
  const at = CANON8.indexOf('/pull/') + 1;
  for (const seg of ['pull', 'pulls']) {
    for (let mask = 0; mask < 1 << seg.length; mask++) {
      const pick = (fn) => [...seg].map((c, j) => ((mask >> j) & 1 ? fn(c) : c)).join('');
      for (const s of [pick((c) => pct(c, 1, true)), pick((c) => pct(c, 1, false)), pick(flip)]) out.add(`${CANON8.slice(0, at)}${s}/8`);
    }
  }
  return [...out];
}
test('round 2: a percent-encoded /%70ull/8 dependency.id holds beside PR 7 and null', () => {
  const id = `https://github.com/${R}/%70ull/8`;
  for (const pr7 of [true, false]) {
    expect([pr7, idCase(id, pr7)]).toEqual([pr7, { ...HELD, masked: false }]);
    const r = check({ hold: idHold(id, pr7), decisions: [decision()] });
    expect([pr7, r.code, r.states.forge, r.calls, r.persisted]).toEqual([pr7, 2, 'unknown', [], ['merge-into-dev']]);
  }
});

test('property: every encoding, case and shape of PR 8 in dependency.id holds beside PR 7 and null', () => {
  const variants = prVariants();
  let unmasked = 0;
  for (const id of variants) {
    for (const pr7 of [true, false]) {
      const { masked, ...c } = idCase(id, pr7);
      if (!masked) unmasked++;
      expect([id, pr7, c]).toEqual([id, pr7, HELD]);
    }
  }
  // 376 variants; 704 of the 752 cases reach the id rule itself rather than an earlier validateWaitRecord refusal.
  expect([variants.length, unmasked]).toEqual([376, 704]);
});

// Each named grammar admits its sample and refuses every ASCII character outside its set and every %XX but %3A.
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const GRAMMARS = [
  ['none', 'none', '', (s, x) => s + x],
  ['launch id', `mcp:launch:${'0a'.repeat(32)}`, '0123456789abcdef', (s, x) => s.slice(0, -1) + x],
  ['dated workflow task id', '20261101-sample-run-a:step-1:a1', `${ALNUM}-:`, (s, x) => s.slice(0, -1) + x],
  ['delegated-task node id', 'node:delegated-task:command%3Amcp%3Aa1b2%3Adelegate-task%3A20261101-run%253Astep-1', `${ALNUM}-:`,
    (s, x) => (x.startsWith('%') ? s.replace('%3A', x) : s.slice(0, -1) + x)],
];
test('alphabet guard: each named non-PR grammar refuses every character and escape outside its set', () => {
  const hexes = Array.from({ length: 256 }, (_, n) => n.toString(16).padStart(2, '0').toUpperCase());
  for (const [name, sample, set, put] of GRAMMARS) {
    expect([name, idCase(sample, false)]).toEqual([name, { state: 'n/a', reads: [], masked: false }]);
    const bad = [];
    for (let code = 0; code < 128; code++) if (!set.includes(String.fromCharCode(code))) bad.push(put(sample, String.fromCharCode(code)));
    for (const xx of new Set([...hexes, ...hexes.map((h) => h.toLowerCase()), ...hexes.map((h) => h[0] + h[1].toLowerCase())])) {
      if (xx === '3A' && name === 'delegated-task node id') continue;
      for (let depth = 0; depth <= 3; depth++) bad.push(put(sample, `%${'25'.repeat(depth)}${xx}`));
    }
    for (const id of bad) expect([name, id, sweepCase({ hold: idHold(id, false), decisions: [] })]).toEqual([name, id, HELD]);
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
