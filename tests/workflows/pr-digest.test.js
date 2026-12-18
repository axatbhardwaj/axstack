import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/pr-digest.js`;
const pageInfo = { hasNextPage: false };
const connection = (nodes) => ({ pageInfo, nodes });
const check = (id = 'check-1') => ({ id, name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-09-30T00:00:00Z' });
const pr = () => ({
  number: 42, headRefOid: 'head-1', baseRefOid: 'base-1', body: 'PR body',
  isDraft: false, state: 'OPEN', mergeable: 'MERGEABLE',
  commits: connection([{ commit: { statusCheckRollup: { contexts: connection([check()]) } } }]),
  reviews: connection([{ id: 'review-1', state: 'APPROVED', body: 'looks good', updatedAt: '2026-09-30T00:00:00Z' }]),
  reviewRequests: connection([]), comments: connection([]),
  reviewThreads: connection([{ id: 'thread-1', isResolved: false, comments: connection([]) }]),
  labels: connection([{ id: 'label-1', name: 'do-not-merge' }]),
});
const response = (pullRequest) => ({ data: { repository: { pr0: pullRequest } } });

function run(before, after) {
  const dir = makeTempDir(`${process.env.AXSTACK_TEST_TMP_ROOT ?? process.env.TMPDIR ?? '/tmp'}/axstack-pr-digest-`);
  const watermark = `${dir}/watermark.json`;
  const input = `${dir}/input.json`;
  writeFileSync(watermark, JSON.stringify(response(before)));
  writeFileSync(input, JSON.stringify(response(after)));
  const result = Bun.spawnSync(['bun', script, '--input', input, '--watermark', watermark], { stdout: 'pipe', stderr: 'pipe' });
  return { status: result.exitCode, output: result.stdout.toString(), error: result.stderr.toString() };
}

test('identical complete PR state is silent', () => {
  const result = run(pr(), pr());
  expect(result.status).toBe(0);
  expect(result.output).toBe('');
});

test('new CHANGES_REQUESTED wakes on an unchanged head and base', () => {
  const after = pr();
  after.reviews.nodes.push({ id: 'review-2', state: 'CHANGES_REQUESTED', body: 'fix', updatedAt: '2026-09-30T01:00:00Z' });
  const result = run(pr(), after);
  expect(result.status).toBe(10);
  expect(result.output).toContain('reviews');
});

test('new check attempt wakes on an unchanged head', () => {
  const after = pr();
  after.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0] = check('check-2');
  const result = run(pr(), after);
  expect(result.status).toBe(10);
  expect(result.output).toContain('checks');
});

test('resolved thread wakes on an unchanged head', () => {
  const after = pr();
  after.reviewThreads.nodes[0].isResolved = true;
  const result = run(pr(), after);
  expect(result.status).toBe(10);
  expect(result.output).toContain('reviewThreads');
});

test('removed do-not-merge label wakes on an unchanged head', () => {
  const after = pr();
  after.labels.nodes = [];
  const result = run(pr(), after);
  expect(result.status).toBe(10);
  expect(result.output).toContain('labels');
});

test('unfollowed pagination makes readiness incomplete', () => {
  const after = pr();
  after.reviewThreads.nodes[0].comments.pageInfo = { hasNextPage: true };
  const result = run(pr(), after);
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
});

test('GraphQL errors make readiness incomplete', () => {
  const dir = makeTempDir(`${process.env.AXSTACK_TEST_TMP_ROOT ?? process.env.TMPDIR ?? '/tmp'}/axstack-pr-digest-`);
  const input = `${dir}/error.json`;
  writeFileSync(input, JSON.stringify({ errors: [{ message: 'rate limited' }] }));
  const result = Bun.spawnSync(['bun', script, '--input', input, '--watermark', `${dir}/missing.json`], { stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode).toBe(2);
  expect(result.stdout.toString()).toBe('');
});

// Characterisation of the flag-only mode: stdout, stderr and exit codes stay byte for byte.
function flagRun(args, files = {}) {
  const dir = makeTempDir(`${process.env.AXSTACK_TEST_TMP_ROOT ?? process.env.TMPDIR ?? '/tmp'}/axstack-pr-digest-`);
  for (const [name, value] of Object.entries(files)) writeFileSync(`${dir}/${name}`, JSON.stringify(value));
  const result = Bun.spawnSync(['bun', script, ...args.map((arg) => arg.replace('@', `${dir}/`))], { stdout: 'pipe', stderr: 'pipe' });
  return { status: result.exitCode, output: result.stdout.toString(), error: result.stderr.toString() };
}
const sha256 = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');

test('flag mode keeps its exact exit 10 change bytes', () => {
  const after = pr();
  after.headRefOid = 'head-2';
  after.labels.nodes = [];
  const result = flagRun(['--input', '@input.json', '--watermark', '@watermark.json'],
    { 'input.json': response(after), 'watermark.json': response(pr()) });
  expect(result.status).toBe(10);
  expect(result.error).toBe('');
  expect(result.output).toBe('{"changes":[{"number":42,"fields":["headRefOid","labels"]}],"watermark":{"42":{"headRefOid":"head-2",' +
    '"baseRefOid":"base-1","bodyDigest":"ffc79dcc5c36f748d180a487859f0507a4c08e16ea832e35252127a0558ca9ec","isDraft":false,' +
    '"state":"OPEN","mergeable":"MERGEABLE","checks":[{"id":"check-1","name":"test","status":"COMPLETED","conclusion":"SUCCESS",' +
    '"startedAt":"2026-09-30T00:00:00Z"}],"reviews":[{"id":"review-1","state":"APPROVED","updatedAt":"2026-09-30T00:00:00Z",' +
    '"bodyDigest":"cada083c27dc6cd8a10e2ac665bb77ce681975913b7555bf3a82e5ce42382a04"}],"reviewRequests":[],"comments":[],' +
    '"reviewThreads":[{"id":"thread-1","isResolved":false,"comments":[]}],"labels":[]}}}\n');
});

test('flag mode treats a missing watermark as an exit 10 full change', () => {
  const result = flagRun(['--input', '@input.json', '--watermark', '@missing.json'], { 'input.json': response(pr()) });
  expect(result.status).toBe(10);
  expect(sha256(result.output)).toBe('6f5dbf60e8f9f5ffcea1a4480c49ec0c5afb32da0f5702a7840d2f9a6c7c59ec');
});

for (const [name, args, error] of [
  ['missing watermark flag', ['--input', '@input.json'],
    'PR digest incomplete: expected --watermark path and either --input path or --repo owner/name --prs 1,2\n'],
  ['unknown flag', ['--bogus', 'x'], 'PR digest incomplete: invalid argument: --bogus\n'],
]) test(`flag mode keeps exit 2 and its stderr for a ${name}`, () => {
  const result = flagRun(args, { 'input.json': response(pr()) });
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
  expect(result.error).toBe(error);
});

// Wake mode: skip only when every per-PR fact term passes.
const WAKE_TERMS = ['head', 'base', 'state', 'checks', 'reviews', 'threads', 'labels', 'merge-queue', 'auto-merge'];
// A complete wake-query PR: every queried field present, nullable ones explicit.
const fullCheck = (id = 'check-1') => ({ ...check(id), completedAt: '2026-09-30T00:05:00Z',
  checkSuite: { app: { slug: 'github-actions' }, workflowRun: { databaseId: 7, runNumber: 3, runAttempt: 1 } } });
const queued = () => {
  const p = pr();
  p.commits.nodes[0].commit.statusCheckRollup.contexts.nodes = [fullCheck()];
  p.reviews.nodes[0] = { ...p.reviews.nodes[0], submittedAt: '2026-09-30T00:00:00Z', author: { login: 'reviewer-1' } };
  p.reviewThreads.nodes[0].isCollapsed = false;
  return { ...p, mergeQueueEntry: { state: 'QUEUED', position: 2 }, autoMergeRequest: null };
};
function wake(before, after, extra = {}) {
  const files = { 'input.json': response(after), ...extra };
  if (before !== undefined) files['watermark.json'] = before === null ? null : response(before);
  const result = flagRun(['wake', '--input', '@input.json', '--watermark', '@watermark.json', '--json'], files);
  let report = null;
  try { report = JSON.parse(result.output); } catch { /* stays null */ }
  return { ...result, report };
}
const wakeState = (report, term) => report.terms.find((row) => row.term === term)?.state;

test('wake mode skips only when every term passes, in fixed order', () => {
  const { status, report } = wake(queued(), queued());
  expect(status).toBe(0);
  expect(report).toMatchObject({ schemaVersion: 1, tool: 'pr-digest', mode: 'wake', decision: 'skip', grantsAuthority: false });
  expect(report.terms.map((row) => row.term)).toEqual(['input', 'watermark', ...WAKE_TERMS.map((term) => `pr-42.${term}`)]);
  expect(report.terms.every((row) => row.state === 'pass')).toBe(true);
});

for (const [name, change] of [
  ['queue position', (p) => { p.mergeQueueEntry.position = 3; }],
  ['queue eviction', (p) => { p.mergeQueueEntry = null; }],
  ['queue state', (p) => { p.mergeQueueEntry.state = 'UNMERGEABLE'; }],
]) test(`a ${name} change alone wakes on the same head`, () => {
  const after = queued();
  change(after);
  const { status, report } = wake(queued(), after);
  expect(status).toBe(2);
  expect(report.decision).toBe('wake');
  expect(wakeState(report, 'pr-42.merge-queue')).toBe('fail');
  expect(wakeState(report, 'pr-42.head')).toBe('pass');
});

for (const [term, change] of [
  ['head', (p) => { p.headRefOid = 'head-2'; }],
  ['base', (p) => { p.baseRefOid = 'base-2'; }],
  ['state', (p) => { p.state = 'MERGED'; }],
  ['checks', (p) => { p.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0] = fullCheck('check-2'); }],
  ['reviews', (p) => { p.reviews.nodes[0].state = 'CHANGES_REQUESTED'; }],
  ['threads', (p) => { p.reviewThreads.nodes[0].isResolved = true; }],
  ['threads', (p) => { p.comments.nodes.push({ id: 'comment-1', body: 'ping', updatedAt: '2026-09-30T02:00:00Z', isMinimized: false }); }],
  ['labels', (p) => { p.labels.nodes = []; }],
  ['auto-merge', (p) => { p.autoMergeRequest = { mergeMethod: 'MERGE', enabledAt: '2026-09-30T03:00:00Z' }; }],
]) test(`a ${term} change wakes`, () => {
  const after = queued();
  change(after);
  const { status, report } = wake(queued(), after);
  expect(status).toBe(2);
  expect(wakeState(report, `pr-42.${term}`)).toBe('fail');
});

test('a truncated page is unknown and wakes', () => {
  const after = queued();
  after.commits.nodes[0].commit.statusCheckRollup.contexts.pageInfo = { hasNextPage: true };
  const { status, report } = wake(queued(), after);
  expect(status).toBe(2);
  expect(report.decision).toBe('wake');
  expect(wakeState(report, 'pr-42.checks')).toBe('unknown');
});

test('a missing watermark is unknown and wakes', () => {
  const { status, report } = wake(undefined, queued());
  expect(status).toBe(2);
  expect(report.decision).toBe('wake');
  expect(wakeState(report, 'watermark')).toBe('unknown');
  expect(report.terms.some((row) => row.state === 'pass' && row.term.startsWith('pr-'))).toBe(false);
});

test('a malformed watermark is unknown and wakes', () => {
  const { status, report } = wake(null, queued());
  expect(status).toBe(2);
  expect(wakeState(report, 'watermark')).toBe('unknown');
});

test('input without merge-queue fields cannot skip', () => {
  const { status, report } = wake(pr(), pr());
  expect(status).toBe(2);
  expect(wakeState(report, 'pr-42.merge-queue')).toBe('unknown');
  expect(wakeState(report, 'pr-42.auto-merge')).toBe('unknown');
});

test('GraphQL errors are unknown and wake', () => {
  const result = flagRun(['wake', '--input', '@input.json', '--watermark', '@watermark.json'],
    { 'input.json': { errors: [{ message: 'rate limited' }] }, 'watermark.json': response(queued()) });
  expect(result.status).toBe(2);
  expect(JSON.parse(result.output).decision).toBe('wake');
});

test('a new pull request missing from the watermark wakes', () => {
  const other = { ...queued(), number: 43 };
  const { status, report } = wake(queued(), queued(), { 'input.json': { data: { repository: { pr0: queued(), pr1: other } } } });
  expect(status).toBe(2);
  expect(wakeState(report, 'pr-43.head')).toBe('unknown');
});

test('the printed watermark round-trips to a skip', () => {
  const first = wake(queued(), queued());
  const { status, report } = wake(undefined, queued(), { 'watermark.json': first.report.watermark });
  expect(status).toBe(0);
  expect(report.decision).toBe('skip');
});

const INCOMPLETE = [
  ['a missing statusCheckRollup field', 'checks', (p) => { delete p.commits.nodes[0].commit.statusCheckRollup; }],
  ['zero commit nodes', 'checks', (p) => { p.commits.nodes = []; }],
  ['a check run missing completedAt', 'checks', (p) => { delete p.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0].completedAt; }],
  ['a review missing its state', 'reviews', (p) => { delete p.reviews.nodes[0].state; }],
  ['a review missing its author', 'reviews', (p) => { delete p.reviews.nodes[0].author; }],
  ['a missing isDraft', 'state', (p) => { delete p.isDraft; }],
  ['a thread missing isCollapsed', 'threads', (p) => { delete p.reviewThreads.nodes[0].isCollapsed; }],
  ['a queue entry missing its position', 'merge-queue', (p) => { delete p.mergeQueueEntry.position; }],
  ['an empty autoMergeRequest', 'auto-merge', (p) => { p.autoMergeRequest = {}; }],
];
for (const [name, term, change] of INCOMPLETE) {
  test(`${name} is unknown against a complete watermark`, () => {
    const after = queued();
    change(after);
    const { status, report } = wake(queued(), after);
    expect(status).toBe(2);
    expect(wakeState(report, `pr-42.${term}`)).toBe('unknown');
  });
  test(`${name} on both sides still wakes`, () => {
    const before = queued();
    const after = queued();
    change(before);
    change(after);
    const { status, report } = wake(before, after);
    expect(status).toBe(2);
    expect(report.decision).toBe('wake');
    expect(wakeState(report, `pr-42.${term}`)).toBe('unknown');
  });
}

test('a printed watermark with a malformed term value is unknown', () => {
  const first = wake(queued(), queued());
  const watermark = structuredClone(first.report.watermark);
  watermark['42'].checks = 'not-a-digest';
  const { status, report } = wake(undefined, queued(), { 'watermark.json': watermark });
  expect(status).toBe(2);
  expect(wakeState(report, 'pr-42.checks')).toBe('unknown');
});

const withSentinels = () => {
  const p = queued();
  p.reviews.nodes[0].author.email = 'SENTINEL-EMAIL';
  p.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0].output = { text: 'SENTINEL-OUTPUT' };
  p.labels.nodes[0].description = 'SENTINEL-LABEL';
  p.secretField = 'SENTINEL-PR';
  return p;
};
test('wake output never echoes unrequested or body input', () => {
  const after = withSentinels();
  after.body = 'SENTINEL-BODY';
  const { output } = wake(queued(), after);
  expect(output).not.toContain('SENTINEL');
});
test('unrequested input fields neither leak nor change the decision', () => {
  const { status, output, report } = wake(queued(), withSentinels());
  expect(output).not.toContain('SENTINEL');
  expect(status).toBe(0);
  expect(report.decision).toBe('skip');
});

test('wake help lists the required and nullable saved-input fields', () => {
  const help = flagRun(['wake', '--help']).output;
  for (const field of ['number', 'headRefOid', 'baseRefOid', 'body', 'isDraft', 'state', 'mergeable', 'commits(last: 1)',
    'statusCheckRollup|null', 'conclusion|null', 'startedAt|null', 'completedAt|null', 'checkSuite|null', 'app|null',
    'workflowRun|null', 'context', 'createdAt', 'submittedAt|null', 'author|null', 'requestedReviewer|null', 'isMinimized',
    'isResolved', 'isCollapsed', 'labels', 'mergeQueueEntry|null', 'position', 'autoMergeRequest|null', 'mergeMethod',
    'enabledAt|null', 'omitted field is unknown']) expect(help).toContain(field);
});

test('top-level help exits 0 and documents both modes', () => {
  const help = flagRun(['--help']);
  expect(help.status).toBe(0);
  expect(help.error).toBe('');
  for (const text of ['--input', '--watermark', '--repo', '--prs', 'exit 10', 'wake --help', 'never grants authority']) {
    expect(help.output).toContain(text);
  }
});

test('wake help documents flags and effects; bad wake arguments exit 1', () => {
  const help = flagRun(['wake', '--help']);
  expect(help.status).toBe(0);
  for (const text of ['--input', '--watermark', '--repo', '--prs', '--json', 'mergeQueueEntry', 'hasNextPage',
    'No writes', 'never grants authority']) expect(help.output).toContain(text);
  expect(flagRun(['wake', '--input']).status).toBe(1);
  expect(flagRun(['wake', '--bogus', 'x']).status).toBe(1);
});
