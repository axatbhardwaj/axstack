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
  ['help flag', ['--help'], 'PR digest incomplete: invalid argument: --help\n'],
  ['missing watermark flag', ['--input', '@input.json'],
    'PR digest incomplete: expected --watermark path and either --input path or --repo owner/name --prs 1,2\n'],
  ['unknown flag', ['--bogus', 'x'], 'PR digest incomplete: invalid argument: --bogus\n'],
]) test(`flag mode keeps exit 2 and its stderr for a ${name}`, () => {
  const result = flagRun(args, { 'input.json': response(pr()) });
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
  expect(result.error).toBe(error);
});
