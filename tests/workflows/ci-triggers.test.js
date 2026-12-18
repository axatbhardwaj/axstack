// Contract for when the ci workflow runs.
//
// Each PR head runs the matrix once through `pull_request`, and a newer head
// cancels the older run, because CI queue time is agent wait time. Pushes to
// main always run to completion. The job name and matrix stay fixed, so check
// names and the Dependabot merge rule keep matching.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';

const PATH_ = join(import.meta.dir, '../..', '.github/workflows/ci.yml');
// YAML 1.1 reads a bare `on` key as the boolean true; 1.2 keeps the string.
const parsed = () => {
  const doc = Bun.YAML.parse(readFileSync(PATH_, 'utf8'));
  return { ...doc, on: doc.on ?? doc[true] };
};

test('ci runs on pushes to main only and on every pull request', () => {
  const { on } = parsed();
  expect(Object.keys(on)).toEqual(['push', 'pull_request']);
  expect(on.push).toEqual({ branches: ['main'] });
  expect(on.pull_request).toBeNull();
});

// Evaluates a `prefix-${{ ... }}` group with GitHub's documented expression
// rules: `== !=` bind tighter than `&&` which binds tighter than `||`. `&&` and
// `||` return an operand. `false 0 '' null` are falsy. Mixed types compare as
// numbers and strings compare case-insensitively. Other syntax throws.
const resolveGroup = (expression, context) => {
  const match = /^([\w-]*)\$\{\{ (.+) \}\}$/.exec(expression);
  if (!match) throw new Error(`unsupported group expression: ${expression}`);
  const tokens = match[2].match(/'[^']*'|[\w.]+|&&|\|\||[!=]=|\S/g);
  const take = () => tokens.shift();
  const atom = () => {
    const token = take();
    if (token?.startsWith("'")) return token.slice(1, -1);
    if (!/^[a-z_][\w.]*$/.test(token ?? '')) throw new Error(`unsupported token: ${token}`);
    return token.split('.').reduce((value, key) => value?.[key], context) ?? null;
  };
  const number = (value) => (value === null ? 0 : Number(value));
  const equal = (a, b) => typeof a === 'string' && typeof b === 'string'
    ? a.toLowerCase() === b.toLowerCase() : number(a) === number(b);
  const compare = () => {
    const left = atom();
    if (tokens[0] !== '==' && tokens[0] !== '!=') return left;
    return (take() === '==') === equal(left, atom());
  };
  const both = () => {
    let value = compare();
    while (tokens[0] === '&&') { take(); const right = compare(); value = value ? right : value; }
    return value;
  };
  let value = both();
  while (tokens[0] === '||') { take(); const right = both(); value = value ? value : right; }
  if (tokens.length) throw new Error(`unsupported token: ${tokens[0]}`);
  return match[1] + String(value);
};
const pullRequest = (number, runId, action = 'synchronize') => ({ github: { event_name: 'pull_request',
  event: { action, pull_request: { number } }, ref: `refs/pull/${number}/merge`, run_id: runId } });
const mainPush = (runId) => ({ github: { event_name: 'push', event: {}, ref: 'refs/heads/main', run_id: runId } });

test('ci cancels a superseded pull request run but never a main push', () => {
  expect(parsed().concurrency).toEqual({
    group: `ci-\${{ github.event.action != 'reopened' && github.event.pull_request.number || github.run_id }}`,
    'cancel-in-progress': `\${{ github.event_name == 'pull_request' }}`,
  });
});

// GitHub keeps one pending run per group and cancels the older pending one
// even without cancel-in-progress, so a shared main group would drop pushes.
test('ci groups pull request heads together and gives every main push its own group', () => {
  const { group } = parsed().concurrency;
  const of = (context) => resolveGroup(group, context);
  expect(of(pullRequest(7, 101))).toBe(of(pullRequest(7, 102)));
  expect(of(pullRequest(7, 101, 'opened'))).toBe(of(pullRequest(7, 102)));
  expect(of(pullRequest(7, 101))).not.toBe(of(pullRequest(8, 101)));
  const pushes = [mainPush(201), mainPush(202), mainPush(203)].map(of);
  expect(new Set(pushes).size).toBe(pushes.length);
  expect(pushes).not.toContain(of(pullRequest(7, 101)));
});

// A reopen reruns the same head, so sharing a group would cancel that head's
// checks and leave a cancelled check the Dependabot rule rejects.
test('ci gives a reopened pull request run its own group', () => {
  const { group } = parsed().concurrency;
  const of = (context) => resolveGroup(group, context);
  const reopened = of(pullRequest(7, 301, 'reopened'));
  expect(reopened).not.toBe(of(pullRequest(7, 302, 'opened')));
  expect(reopened).not.toBe(of(pullRequest(7, 303, 'synchronize')));
  expect(reopened).not.toBe(of(pullRequest(7, 304, 'reopened')));
  expect([mainPush(201), mainPush(202)].map(of)).not.toContain(reopened);
});

test('ci keeps the single test job and its two-Bun matrix', () => {
  const { jobs } = parsed();
  expect(Object.keys(jobs)).toEqual(['test']);
  expect(jobs.test.name).toBeUndefined();
  expect(jobs.test.strategy.matrix).toEqual({ os: ['ubuntu-latest'], bun: ['1.3.14', '1.4.2'] });
});
