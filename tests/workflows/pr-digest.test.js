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
  return { ...p, headRefOid: 'a'.repeat(40), baseRefOid: 'b'.repeat(40), mergeQueueEntry: { state: 'QUEUED', position: 2 },
    autoMergeRequest: null };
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
  ['head', (p) => { p.headRefOid = 'c'.repeat(40); }],
  ['base', (p) => { p.baseRefOid = 'd'.repeat(40); }],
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

// Generic evidence sweep. Every JSON path of real-shaped baselines is mutated; a declared per-path
// domain table, independent of the implementation, is the oracle:
//   invalid value -> wake (exit 2); valid change of a compared field -> wake;
//   ignored field or equivalent representation -> byte-identical stdout; same valid mutation on both sides -> skip.
const hex = (c) => c.repeat(40);
const at = (minute) => `2026-12-18T07:${String(minute).padStart(2, '0')}:00Z`;
const conn = (nodes) => ({ pageInfo: { hasNextPage: false }, nodes });
function sweepPR42() {
  return {
    number: 42, headRefOid: hex('a'), baseRefOid: hex('b'), body: 'Synthetic body', isDraft: false, state: 'OPEN',
    mergeable: 'MERGEABLE',
    commits: conn([{ commit: { statusCheckRollup: { contexts: conn([
      { id: 'CR_1', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: at(1), completedAt: at(2),
        checkSuite: { app: { slug: 'github-actions' }, workflowRun: { databaseId: 101, runNumber: 7, runAttempt: 1 } } },
      { id: 'SC_1', context: 'ci/legacy', state: 'SUCCESS', createdAt: at(3) },
    ]) } } }]),
    reviews: conn([
      { id: 'PRR_1', state: 'APPROVED', body: 'ok', updatedAt: at(4), submittedAt: at(4), author: { login: 'reviewer-one' } },
      { id: 'PRR_2', state: 'COMMENTED', body: '', updatedAt: at(5), submittedAt: null, author: null },
    ]),
    reviewRequests: conn([{ requestedReviewer: { login: 'reviewer-two' } }, { requestedReviewer: { slug: 'team-one' } }]),
    comments: conn([
      { id: 'IC_1', body: 'ping', updatedAt: at(6), isMinimized: false },
      { id: 'IC_2', body: 'pong', updatedAt: at(7), isMinimized: true },
    ]),
    reviewThreads: conn([
      { id: 'PRRT_1', isResolved: false, isCollapsed: false,
        comments: conn([{ id: 'PRRC_1', body: 'nit', updatedAt: at(8) }, { id: 'PRRC_2', body: 'done', updatedAt: at(9) }]) },
      { id: 'PRRT_2', isResolved: true, isCollapsed: true, comments: conn([]) },
    ]),
    labels: conn([{ id: 'LA_1', name: 'ready' }, { id: 'LA_2', name: 'do-not-merge' }]),
    mergeQueueEntry: { state: 'QUEUED', position: 2 },
    autoMergeRequest: null,
  };
}
function sweepPR43() {
  const p = sweepPR42();
  Object.assign(p, { number: 43, headRefOid: hex('c'), isDraft: true, mergeQueueEntry: null,
    autoMergeRequest: { mergeMethod: 'SQUASH', enabledAt: at(11) } });
  p.commits.nodes[0].commit.statusCheckRollup.contexts.nodes = [
    { id: 'CR_2', name: 'build', status: 'IN_PROGRESS', conclusion: null, startedAt: at(10), completedAt: null,
      checkSuite: { app: null, workflowRun: null } },
    { id: 'CR_3', name: 'lint', status: 'QUEUED', conclusion: null, startedAt: null, completedAt: null, checkSuite: null },
  ];
  p.reviewRequests.nodes = [{ requestedReviewer: null }, { requestedReviewer: {} }];
  return p;
}
const sweepResponse = () => ({ data: { repository: { pr0: sweepPR42(), pr1: sweepPR43() } } });

const OBJ = { t: 'object' };
const TEXT = { t: 'string', fmt: 'text' };
const ID = { ...TEXT, unique: true };
const ENUM = { t: 'string', fmt: 'enum' };
const TIME = { t: 'string', fmt: 'time' };
const OID = { t: 'string', fmt: 'oid' };
const BOOL = { t: 'boolean' };
const orNull = (d) => ({ ...d, null: true });
const opt = (d) => ({ ...d, optional: true });
const connectionOf = (path, node) => ({ [path]: OBJ, [`${path}.pageInfo`]: OBJ,
  [`${path}.pageInfo.hasNextPage`]: { t: 'false' }, [`${path}.nodes`]: { t: 'array' }, [`${path}.nodes[]`]: node });
const P = 'data.repository.*';
const CTX = `${P}.commits.nodes[].commit.statusCheckRollup.contexts`;
const RUN_KEYS = ['name', 'status', 'conclusion', 'startedAt', 'completedAt', 'checkSuite'];
const SUITE = `${CTX}.nodes[].checkSuite`;
// Saved GitHub reads are open: undeclared keys are ignored. `errors` must be absent.
const RESPONSE_DOMAIN = {
  '': OBJ, errors: { absent: true }, data: OBJ, 'data.repository': { t: 'object', nonEmpty: true }, [P]: OBJ,
  [`${P}.number`]: { t: 'int', min: 1, unique: true }, [`${P}.headRefOid`]: OID, [`${P}.baseRefOid`]: OID,
  [`${P}.body`]: { t: 'string' }, [`${P}.isDraft`]: BOOL, [`${P}.state`]: ENUM, [`${P}.mergeable`]: ENUM,
  ...connectionOf(`${P}.commits`, OBJ), [`${P}.commits.nodes`]: { t: 'array', length: 1 },
  [`${P}.commits.nodes[].commit`]: OBJ, [`${P}.commits.nodes[].commit.statusCheckRollup`]: orNull(OBJ),
  ...connectionOf(CTX, { t: 'object', union: [RUN_KEYS, ['context', 'state', 'createdAt']] }),
  [`${CTX}.nodes[].id`]: ID, [`${CTX}.nodes[].name`]: opt(TEXT), [`${CTX}.nodes[].status`]: opt(ENUM),
  [`${CTX}.nodes[].conclusion`]: opt(orNull(ENUM)), [`${CTX}.nodes[].startedAt`]: opt(orNull(TIME)),
  [`${CTX}.nodes[].completedAt`]: opt(orNull(TIME)), [SUITE]: opt(orNull(OBJ)), [`${SUITE}.app`]: orNull(OBJ),
  [`${SUITE}.app.slug`]: TEXT, [`${SUITE}.workflowRun`]: orNull(OBJ),
  [`${SUITE}.workflowRun.databaseId`]: { t: 'int', min: 1 }, [`${SUITE}.workflowRun.runNumber`]: { t: 'int', min: 1 },
  [`${SUITE}.workflowRun.runAttempt`]: { t: 'int', min: 1 },
  [`${CTX}.nodes[].context`]: opt(TEXT), [`${CTX}.nodes[].state`]: opt(ENUM), [`${CTX}.nodes[].createdAt`]: opt(TIME),
  ...connectionOf(`${P}.reviews`, OBJ), [`${P}.reviews.nodes[].id`]: ID, [`${P}.reviews.nodes[].state`]: ENUM,
  [`${P}.reviews.nodes[].body`]: { t: 'string' }, [`${P}.reviews.nodes[].updatedAt`]: TIME,
  [`${P}.reviews.nodes[].submittedAt`]: orNull(TIME), [`${P}.reviews.nodes[].author`]: orNull(OBJ),
  [`${P}.reviews.nodes[].author.login`]: TEXT,
  ...connectionOf(`${P}.reviewRequests`, OBJ),
  [`${P}.reviewRequests.nodes[].requestedReviewer`]: orNull({ t: 'object', atMostOne: ['login', 'slug'] }),
  [`${P}.reviewRequests.nodes[].requestedReviewer.login`]: opt(ID),
  [`${P}.reviewRequests.nodes[].requestedReviewer.slug`]: opt(ID),
  ...connectionOf(`${P}.comments`, OBJ), [`${P}.comments.nodes[].id`]: ID, [`${P}.comments.nodes[].body`]: { t: 'string' },
  [`${P}.comments.nodes[].updatedAt`]: TIME, [`${P}.comments.nodes[].isMinimized`]: BOOL,
  ...connectionOf(`${P}.reviewThreads`, OBJ), [`${P}.reviewThreads.nodes[].id`]: ID,
  [`${P}.reviewThreads.nodes[].isResolved`]: BOOL, [`${P}.reviewThreads.nodes[].isCollapsed`]: BOOL,
  ...connectionOf(`${P}.reviewThreads.nodes[].comments`, OBJ), [`${P}.reviewThreads.nodes[].comments.nodes[].id`]: ID,
  [`${P}.reviewThreads.nodes[].comments.nodes[].body`]: { t: 'string' },
  [`${P}.reviewThreads.nodes[].comments.nodes[].updatedAt`]: TIME,
  ...connectionOf(`${P}.labels`, OBJ), [`${P}.labels.nodes[].id`]: ID, [`${P}.labels.nodes[].name`]: TEXT,
  [`${P}.mergeQueueEntry`]: orNull(OBJ), [`${P}.mergeQueueEntry.state`]: ENUM,
  [`${P}.mergeQueueEntry.position`]: { t: 'int', min: 0 },
  [`${P}.autoMergeRequest`]: orNull(OBJ), [`${P}.autoMergeRequest.mergeMethod`]: ENUM,
  [`${P}.autoMergeRequest.enabledAt`]: orNull(TIME),
};
// The printed watermark is Axstack's own output: closed key sets; null marks an unknown term.
const DIGEST = orNull({ t: 'string', fmt: 'digest' });
const WATERMARK_DOMAIN = {
  '': { t: 'object', nonEmpty: true, keyed: true }, '*': OBJ,
  '*.head': orNull(OID), '*.base': orNull(OID), '*.state': DIGEST, '*.checks': DIGEST, '*.reviews': DIGEST,
  '*.threads': DIGEST, '*.labels': DIGEST,
  '*.merge-queue': orNull({ t: 'object', discriminant: 'queued', cases: { false: [], true: ['position', 'state'] } }),
  '*.merge-queue.queued': BOOL, '*.merge-queue.position': opt({ t: 'int', min: 0 }), '*.merge-queue.state': opt(ENUM),
  '*.auto-merge': orNull({ t: 'object', discriminant: 'enabled', cases: { false: [], true: ['enabledAt', 'mergeMethod'] } }),
  '*.auto-merge.enabled': BOOL, '*.auto-merge.enabledAt': opt(orNull(TIME)), '*.auto-merge.mergeMethod': opt(ENUM),
};

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function isZonedTime(v) {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:Z|[+-](\d\d):(\d\d))$/.exec(v);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return month >= 1 && month <= 12 && day >= 1 && day <= DAYS[month - 1] + (month === 2 && leap ? 1 : 0) &&
    hour <= 23 && minute <= 59 && second <= 59 && (m[7] === undefined || Number(m[7]) <= 23 && Number(m[8]) <= 59);
}
const FORMATS = { text: (v) => v.length > 0, enum: (v) => /^[_A-Za-z][_0-9A-Za-z]*$/.test(v),
  oid: (v) => /^[0-9a-f]{40}$/.test(v), time: isZonedTime, digest: (v) => /^[0-9a-f]{64}$/.test(v) };
function childrenOf(table) {
  const map = {};
  for (const pattern of Object.keys(table)) {
    if (!pattern || pattern.endsWith('[]')) continue;
    const cut = pattern.lastIndexOf('.');
    const parent = cut < 0 ? '' : pattern.slice(0, cut);
    map[parent] = [...map[parent] ?? [], [pattern.slice(cut + 1), pattern]];
  }
  return map;
}
// True when the document satisfies every declared domain; `closed` rejects undeclared keys.
function tableValid(table, doc, closed) {
  const kids = childrenOf(table);
  const uniques = (v, pattern) => !isPlain(v) ? [] : (kids[pattern] ?? []).flatMap(([key, child]) =>
    !Object.hasOwn(v, key) || key === '*' ? [] : table[child].unique ? [[child, v[key]]]
      : table[child].t === 'object' ? uniques(v[key], child) : []);
  const distinct = (items, pattern) => {
    const seen = new Set();
    for (const item of items) for (const [p, value] of uniques(item, pattern)) {
      const key = `${p} ${JSON.stringify(value)}`;
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  };
  const walk = (v, pattern) => {
    const d = table[pattern];
    if (v === null) return Boolean(d.null);
    if (d.t === 'array') return Array.isArray(v) && (d.length === undefined || v.length === d.length) &&
      v.every((item) => walk(item, `${pattern}[]`)) && distinct(v, `${pattern}[]`);
    if (d.t === 'string') return typeof v === 'string' && (!d.fmt || FORMATS[d.fmt](v));
    if (d.t === 'int') return Number.isSafeInteger(v) && v >= d.min;
    if (d.t === 'boolean') return typeof v === 'boolean';
    if (d.t === 'false') return v === false;
    if (!isPlain(v)) return false;
    const entries = kids[pattern] ?? [];
    if (entries[0]?.[0] === '*') {
      const values = Object.values(v);
      return (!d.nonEmpty || values.length > 0) && (!d.keyed || Object.keys(v).every((k) => /^[1-9]\d*$/.test(k))) &&
        values.every((item) => walk(item, entries[0][1])) && distinct(values, entries[0][1]);
    }
    if (closed && Object.keys(v).some((key) => !entries.some(([name]) => name === key))) return false;
    for (const [key, child] of entries) {
      if (!Object.hasOwn(v, key)) { if (!table[child].optional && !table[child].absent) return false; continue; }
      if (table[child].absent || !walk(v[key], child)) return false;
    }
    if (d.union) {
      const present = d.union.filter((group) => group.some((key) => Object.hasOwn(v, key)));
      if (present.length !== 1 || !present[0].every((key) => Object.hasOwn(v, key))) return false;
    }
    if (d.atMostOne && d.atMostOne.filter((key) => Object.hasOwn(v, key)).length > 1) return false;
    if (d.cases) {
      const keys = d.cases[String(v[d.discriminant])];
      if (!keys || Object.keys(v).sort().join() !== [d.discriminant, ...keys].sort().join()) return false;
    }
    return true;
  };
  return walk(doc, '');
}
const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : isPlain(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
    : JSON.stringify(v);
// Declared fields only; set-like lists sorted; alias keys dropped unless the table keys by them.
function project(table, v, pattern = '') {
  const d = table[pattern];
  if (v === null || d.t !== 'object' && d.t !== 'array') return v;
  if (d.t === 'array') return v.map((item) => project(table, item, `${pattern}[]`)).sort((a, b) =>
    canonical(a) < canonical(b) ? -1 : canonical(a) > canonical(b) ? 1 : 0);
  const entries = childrenOf(table)[pattern] ?? [];
  if (entries[0]?.[0] === '*') {
    const items = Object.entries(v).map(([k, item]) => [k, project(table, item, entries[0][1])]);
    return d.keyed ? Object.fromEntries(items) : items.map(([, item]) => item).sort((a, b) => a.number - b.number);
  }
  return Object.fromEntries(entries.filter(([key]) => Object.hasOwn(v, key))
    .map(([key, child]) => [key, project(table, v[key], child)]));
}

const getAt = (doc, path) => path.reduce((v, key) => v[key], doc);
const setAt = (doc, path, value) => {
  if (!path.length) return value;
  getAt(doc, path.slice(0, -1))[path.at(-1)] = value;
  return doc;
};
// [path, value] for every scalar inside one list member, not descending into nested lists.
const scalarsOf = (v, path = []) => !isPlain(v) ? [] : Object.entries(v).flatMap(([key, item]) =>
  isPlain(item) ? scalarsOf(item, [...path, key]) : Array.isArray(item) ? [] : [[[...path, key], item]]);
const kindOf = (v) => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
const WRONG = [['number', 7], ['string', 'wrong-type'], ['boolean', true], ['array', []], ['object', {}]];
const ERRORS_FORMS = [null, {}, [], 'x', [{ message: 'm' }]];
// Every mutation of every path: [label, edit(clone) -> doc]. Records patterns seen and undeclared paths.
function mutationsOf(table, doc, seen, undeclared) {
  const kids = childrenOf(table);
  const out = [];
  const visit = (v, path, pattern) => {
    if (!table[pattern]) { undeclared.push(pattern); return; }
    seen.add(pattern);
    const label = (what) => `${what} at ${path.join('.') || '(root)'}`;
    const edit = (what, fn) => out.push([label(what), fn]);
    const put = (what, value) => edit(what, (d) => setAt(d, path, structuredClone(value)));
    if (path.length) edit('delete', (d) => {
      const parent = getAt(d, path.slice(0, -1));
      Array.isArray(parent) ? parent.splice(path.at(-1), 1) : delete parent[path.at(-1)];
      return d;
    });
    if (v !== null) put('null', null);
    for (const [kind, sample] of WRONG) if (kindOf(v) !== kind) put(`wrong type ${kind}`, sample);
    if (typeof v === 'string') {
      for (const sample of ['', 'not a value!', 'ZZ_UNRECOGNISED']) if (v !== sample) put(`string ${JSON.stringify(sample)}`, sample);
    }
    if (typeof v === 'number') for (const sample of [0, -1, 1.5]) if (v !== sample) put(`number ${sample}`, sample);
    if (typeof v === 'boolean') put('boolean flip', !v);
    if (isPlain(v)) {
      edit('undeclared key', (d) => { getAt(d, path).zzUndeclared = 'SENTINEL-UNDECLARED'; return d; });
      if (Object.keys(v).length > 1) edit('shuffled keys', (d) => setAt(d, path,
        Object.fromEntries(Object.entries(getAt(d, path)).reverse())));
      for (const [key, child] of kids[pattern] ?? []) {
        if (table[child].absent) for (const form of ERRORS_FORMS) edit(`${key} ${JSON.stringify(form)}`,
          (d) => { getAt(d, path)[key] = structuredClone(form); return d; });
      }
      const wildcard = kids[pattern]?.[0]?.[0] === '*';
      for (const [key, item] of Object.entries(v)) visit(item, [...path, key], wildcard ? `${pattern}.*`.replace(/^\./, '')
        : pattern ? `${pattern}.${key}` : key);
    }
    if (Array.isArray(v)) {
      if (v.length > 1) {
        edit('reversed list', (d) => { getAt(d, path).reverse(); return d; });
        for (const [inner, value] of scalarsOf(v[0])) {
          const holder = inner.slice(0, -1);
          const reach = (keys) => keys.reduce((x, key) => isPlain(x) ? x[key] : undefined, v[1]);
          if (isPlain(reach(holder)) && reach(inner) !== value) {
            edit(`copy ${inner.join('.')} from member 0 to 1`, (d) => setAt(d, [...path, 1, ...inner], value));
          }
        }
      }
      for (const member of [null, 7, {}, { zzUndeclared: 1 }]) edit(`added member ${JSON.stringify(member)}`,
        (d) => { getAt(d, path).push(structuredClone(member)); return d; });
      if (v.length) edit('duplicated member 0', (d) => { const list = getAt(d, path); list.push(structuredClone(list[0])); return d; });
      for (const [i, item] of v.entries()) visit(item, [...path, i], `${pattern}[]`);
    }
  };
  visit(doc, [], '');
  return out;
}

async function sweepRun(dir, name, input, watermark) {
  const inputPath = `${dir}/${name}-input.json`;
  const watermarkPath = `${dir}/${name}-watermark.json`;
  writeFileSync(inputPath, JSON.stringify(input));
  writeFileSync(watermarkPath, JSON.stringify(watermark));
  const child = Bun.spawn(['bun', script, 'wake', '--input', inputPath, '--watermark', watermarkPath, '--json'],
    { stdout: 'pipe', stderr: 'pipe' });
  const [output] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  let decision = null;
  try { decision = JSON.parse(output).decision; } catch { /* stays null */ }
  return { status: child.exitCode, output, decision };
}
async function inPool(items, size, fn) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) { const i = next++; results[i] = await fn(items[i], i); }
  }));
  return results;
}
// Expectation for one case: 'wake', 'skip' or 'same' (exit 0 and stdout byte-identical to the baseline).
function judge(result, expected, baseline) {
  if (expected === 'wake') return result.status === 2 && result.decision === 'wake';
  if (expected === 'skip') return result.status === 0 && result.decision === 'skip';
  return result.status === 0 && result.output === baseline.output;
}

test('wake sweep: every mutated path wakes, is detected or is byte-identical', async () => {
  const dir = makeTempDir(`${process.env.AXSTACK_TEST_TMP_ROOT ?? process.env.TMPDIR ?? '/tmp'}/axstack-pr-digest-sweep-`);
  const base = sweepResponse();
  expect(tableValid(RESPONSE_DOMAIN, base, false)).toBe(true);
  const baseline = await sweepRun(dir, 'baseline', base, base);
  expect([baseline.status, baseline.decision]).toEqual([0, 'skip']);
  const printed = JSON.parse(baseline.output).watermark;
  expect(tableValid(WATERMARK_DOMAIN, printed, true)).toBe(true);
  const printedBaseline = await sweepRun(dir, 'printed', base, printed);
  expect([printedBaseline.status, printedBaseline.decision]).toEqual([0, 'skip']);

  const seen = new Set();
  const undeclared = [];
  const cases = [];
  const changed = (table, doc, closed, original) => !tableValid(table, doc, closed) ? 'invalid'
    : canonical(project(table, doc)) !== canonical(project(table, original)) ? 'changed' : 'equivalent';
  for (const [label, edit] of mutationsOf(RESPONSE_DOMAIN, base, seen, undeclared)) {
    const doc = edit(structuredClone(base));
    const kind = changed(RESPONSE_DOMAIN, doc, false, base);
    const expectOne = kind === 'equivalent' ? 'same' : 'wake';
    cases.push([`input: ${label} (${kind})`, doc, base, expectOne, baseline]);
    cases.push([`watermark: ${label} (${kind})`, base, doc, expectOne, baseline]);
    cases.push([`both: ${label} (${kind})`, doc, structuredClone(doc), kind === 'invalid' ? 'wake' : 'skip', baseline]);
  }
  for (const [label, edit] of mutationsOf(WATERMARK_DOMAIN, printed, seen, undeclared)) {
    const doc = edit(structuredClone(printed));
    const kind = changed(WATERMARK_DOMAIN, doc, true, printed);
    cases.push([`printed watermark: ${label} (${kind})`, base, doc, kind === 'equivalent' ? 'same' : 'wake', printedBaseline]);
  }
  expect(undeclared).toEqual([]);
  const unused = [...Object.keys(RESPONSE_DOMAIN), ...Object.keys(WATERMARK_DOMAIN)]
    .filter((pattern) => !seen.has(pattern) && !RESPONSE_DOMAIN[pattern]?.absent);
  expect(unused).toEqual([]);

  const results = await inPool(cases, 12, ([, input, watermark], i) => sweepRun(dir, `case-${i}`, input, watermark));
  const violations = cases.flatMap(([label, , , expected, reference], i) => judge(results[i], expected, reference) ? []
    : [`${label}: expected ${expected}, got exit ${results[i].status} ${results[i].decision}`]);
  if (process.env.AXSTACK_SWEEP_REPORT) writeFileSync(process.env.AXSTACK_SWEEP_REPORT,
    JSON.stringify({ cases: cases.length, violations }, null, 2));
  expect(violations).toEqual([]);
}, 300_000);

// Named regressions for the round-2 wake findings and the Council wake design.
function wakePair(input, watermark) {
  const result = flagRun(['wake', '--input', '@input.json', '--watermark', '@watermark.json'],
    { 'input.json': input, 'watermark.json': watermark });
  return { ...result, report: JSON.parse(result.output) };
}
const both = (edit) => { const doc = sweepResponse(); edit(doc.data.repository); return [doc, structuredClone(doc)]; };

for (const form of [null, {}, [], 'rate limited', [{ message: 'rate limited' }]]) {
  test(`GraphQL errors ${JSON.stringify(form)} beside data are unknown on either side`, () => {
    const withErrors = { ...sweepResponse(), errors: form };
    for (const [input, watermark, term] of [[withErrors, sweepResponse(), 'input'], [sweepResponse(), withErrors, 'watermark'],
      [withErrors, structuredClone(withErrors), 'input']]) {
      const { status, report } = wakePair(input, watermark);
      expect([status, report.decision, wakeState(report, term)]).toEqual([2, 'wake', 'unknown']);
    }
  });
}

for (const bad of ['2026-02-30T00:00:00Z', '2026-12-18', '2026-12-18T24:00:00Z', '2026-12-18T07:00:00', 'not a time']) {
  test(`identical malformed time ${bad} on both sides is unknown and wakes`, () => {
    const { status, report } = wakePair(...both((repo) => {
      repo.pr1.autoMergeRequest.enabledAt = bad;
      repo.pr0.reviews.nodes[0].updatedAt = bad;
    }));
    expect([status, wakeState(report, 'pr-43.auto-merge'), wakeState(report, 'pr-42.reviews')]).toEqual([2, 'unknown', 'unknown']);
  });
}

test('a valid zoned time with fractions and an offset skips when unchanged', () => {
  const { status } = wakePair(...both((repo) => { repo.pr1.autoMergeRequest.enabledAt = '2028-02-29T23:59:59.123+05:30'; }));
  expect(status).toBe(0);
});

test('the printed watermark is canonical and key order never wakes', () => {
  const first = wakePair(sweepResponse(), sweepResponse());
  const printed = first.report.watermark;
  expect(JSON.stringify(printed)).toBe(canonical(printed));
  const reorder = (v) => isPlain(v) ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reorder(x)])) : v;
  const plainRun = wakePair(sweepResponse(), printed);
  const shuffled = wakePair(sweepResponse(), reorder(printed));
  expect([plainRun.status, shuffled.status]).toEqual([0, 0]);
  expect(shuffled.output).toBe(plainRun.output);
});

test('a printed watermark with an undeclared key or term is unknown', () => {
  const printed = wakePair(sweepResponse(), sweepResponse()).report.watermark;
  for (const edit of [(w) => { w['42'].extra = null; }, (w) => { w['43']['merge-queue'] = { queued: false, position: 1 }; }]) {
    const watermark = structuredClone(printed);
    edit(watermark);
    const { status, report } = wakePair(sweepResponse(), watermark);
    expect([status, wakeState(report, 'watermark')]).toEqual([2, 'unknown']);
  }
});

test('a reviewer with both login and slug is malformed', () => {
  const { status, report } = wakePair(...both((repo) => { repo.pr0.reviewRequests.nodes[0].requestedReviewer.slug = 'team-two'; }));
  expect([status, wakeState(report, 'pr-42.reviews')]).toEqual([2, 'unknown']);
});

test('unrecognised enum names compare as strings; malformed ones are unknown', () => {
  expect(wakePair(...both((repo) => { repo.pr0.state = 'ZZ_NEW_STATE'; })).status).toBe(0);
  const changed = sweepResponse();
  changed.data.repository.pr0.mergeQueueEntry.state = 'ZZ_NEW_STATE';
  const moved = wakePair(changed, sweepResponse());
  expect([moved.status, wakeState(moved.report, 'pr-42.merge-queue')]).toEqual([2, 'fail']);
  const { status, report } = wakePair(...both((repo) => { repo.pr0.mergeable = 'not an enum!'; }));
  expect([status, wakeState(report, 'pr-42.state')]).toEqual([2, 'unknown']);
});

test('a non-hex OID and a duplicate node id are unknown even when identical', () => {
  const { status, report } = wakePair(...both((repo) => {
    repo.pr0.headRefOid = 'head-1';
    repo.pr0.labels.nodes[1].id = repo.pr0.labels.nodes[0].id;
  }));
  expect([status, wakeState(report, 'pr-42.head'), wakeState(report, 'pr-42.labels')]).toEqual([2, 'unknown', 'unknown']);
});

// Live reads use a stub gh on PATH that prints a saved response.
function liveWake(prs, repository, watermark) {
  const dir = makeTempDir(`${process.env.AXSTACK_TEST_TMP_ROOT ?? process.env.TMPDIR ?? '/tmp'}/axstack-pr-digest-gh-`);
  writeFileSync(`${dir}/response.json`, JSON.stringify({ data: { repository } }));
  writeFileSync(`${dir}/gh`, '#!/bin/sh\ncat "$(dirname "$0")/response.json"\n', { mode: 0o755 });
  writeFileSync(`${dir}/watermark.json`, JSON.stringify({ data: { repository: watermark } }));
  const result = Bun.spawnSync(['bun', script, 'wake', '--repo', 'example/repo', '--prs', prs, '--watermark',
    `${dir}/watermark.json`], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  let report = null;
  try { report = JSON.parse(result.stdout.toString()); } catch { /* stays null */ }
  return { status: result.exitCode, report };
}

test('a live read with every requested pull request skips', () => {
  const both42 = { pr0: sweepPR42(), pr1: sweepPR43() };
  expect(liveWake('42,43', both42, both42).status).toBe(0);
});

test('a requested pull request missing from a live read wakes', () => {
  const { status, report } = liveWake('42,43', { pr0: sweepPR42() }, { pr0: sweepPR42() });
  expect([status, report.decision, wakeState(report, 'input'), wakeState(report, 'pr-43.head')])
    .toEqual([2, 'wake', 'unknown', 'unknown']);
});

test('a live read answering with another pull request number fails', () => {
  const { status, report } = liveWake('42', { pr0: sweepPR43() }, { pr0: sweepPR43() });
  expect([status, wakeState(report, 'input'), wakeState(report, 'pr-42.head')]).toEqual([2, 'fail', 'unknown']);
});

test('duplicate requested pull requests are invalid usage', () => {
  expect(flagRun(['wake', '--repo', 'example/repo', '--prs', '42,42', '--watermark', '@w.json']).status).toBe(1);
});

test('wake help documents the decoding rules', () => {
  const help = flagRun(['wake', '--help']).output;
  for (const text of ['errors', 'every requested', '40 lowercase hex', 'GraphQL enum name', 'calendar', 'duplicate',
    'login and slug', 'sorted keys', 'exact key set']) expect(help).toContain(text);
});

test('live aliases answering for each other fail even when the set matches', () => {
  const swapped = { pr0: sweepPR43(), pr1: sweepPR42() };
  const { status, report } = liveWake('42,43', swapped, swapped);
  expect([status, wakeState(report, 'input')]).toEqual([2, 'fail']);
});
