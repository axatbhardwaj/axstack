import { afterAll, expect, test } from 'bun:test';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { checkRule, prohibits, requires, ruleText, sentences } from './prose-contract.js';
import { isVendored } from './vendored-paths.js';
import {
  changeList, changedPaths, commit, containsBase, fixtureRoot, maskedBodyHash, ok, overlap,
  patchId, proof, sameChange, write,
} from './carry-over-fixture.js';

// Declared instruction checks plus Git fixtures for review carry-over on a
// base-only move. Each rule rejects removal and inversion and accepts rewording.
const root = `${import.meta.dir}/../..`;
const raw = (path) => readFileSync(`${root}/${path}`, 'utf8');
// A Git flag such as --no-renames is a command, not a negated rule.
const plain = (text) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '')
  .replace(/--no-([a-z-]+)/g, '--$1-off').replace(/\s+/g, ' ');
const readiness = () => plain(raw('skills/axstack-watch/references/readiness.md'));

// Rules written with a reason are checked on their rule text only, never on the
// reason's wording, so that a reason can be reworded freely (R-REASON).
function rule(name, concepts, wording, inversions, ban, path) {
  test(`carry-over: ${name}`, () => {
    const accepts = (text) => ban ? prohibits(text, ban, ...concepts) : requires(text, ...concepts);
    checkRule(path ? plain(raw(path)) : readiness(), accepts, wording, inversions, concepts);
  });
}

// Scope and fail-safe.
rule('a passing authored review with Scope: PASS carries over only under this section',
  [/passing authored review with Scope: PASS/i, /carries over/i, /new head and base/i, /only under this section/i],
  'A passing authored review with Scope: PASS carries over to a new head and base only under this section, so that a clean base move skips a repeat review.',
  [[/only under this section/i, 'by default']]);
rule('a new commit on the PR always needs a fresh review',
  [/new commit on the PR, other than a base-update merge or a rebased reviewed commit/i, /always needs a fresh review/i],
  'A new commit on the PR, other than a base-update merge or a rebased reviewed commit, always needs a fresh review, because it holds unreviewed code.',
  [[/always needs a fresh review/i, 'keeps the old review']]);
rule('any failed or unknown guard or exclusion means a fresh review',
  [/any failed or unknown guard or exclusion/i, /means a fresh review/i],
  'Any failed or unknown guard or exclusion means a fresh review, because only a proven equal change carries.',
  [[/means a fresh review/i, 'still carries over']]);

// Exclusions.
rule('exclusion: never for a risk PR', [/carry-over/i, /risk PR/i],
  'Carry-over never applies to any risk PR, because risk needs a second reading.',
  [[/never applies/i, 'applies']], /never applies/i);
rule('exclusion: never after a PR body change outside the proof block or a reviewed commit message change',
  [/carry-over/i, /PR body outside its generated proof block/i, /reviewed commit.s message changed/i],
  "Carry-over never applies when the PR body outside its generated proof block or a reviewed commit's message changed, because the review read those words.",
  [[/never applies/i, 'applies']], /never applies/i);
rule('a base-update merge commit is not a reviewed commit', [/base-update merge commit/i],
  'A base-update merge commit is not a reviewed commit.', [[/is not a reviewed commit/i, 'is a reviewed commit']],
  /is not a reviewed commit/i);
rule('a regenerated proof block counts as unchanged only for fact values that pass proof mode',
  [/regenerated proof block/i, /only when its six generated fact values are its only difference/i,
    /old and new blocks each pass proof mode/i, /their own head and base/i],
  'A regenerated proof block leaves the body unchanged only when its six generated fact values are its only difference and the old and new blocks each pass proof mode at their own head and base, so that only generated facts differ.',
  [[/each pass proof mode/i, 'are unchecked']]);
rule('exclusion: never for a PR that weakens a check gating its own merge',
  [/carry-over/i, /removes or weakens a check, test-runner setting or ruleset/i, /gates its own merge/i],
  'Carry-over never applies to a PR that removes or weakens a check, test-runner setting or ruleset that gates its own merge, because it changes what green CI proves.',
  [[/never applies/i, 'applies']], /never applies/i);
rule('a separate diligence receipt never carries over', [/separate diligence receipt/i],
  'A separate diligence receipt never carries over, because diligence is a fresh reading.',
  [[/never carries over/i, 'carries over']], /never carries over/i);
// Masked body hash recipe.
rule('the masked body hash recipe',
  [/masked body hash/i, /SHA-256 hex digest/i, /UTF-8/i, /CRLF or CR turned into LF/i, /six fact lines/i,
    /single proof block/i, /reads exactly <field>: <value>/i, /a single space and the value ending the line/i, /turned into <field>: <masked>/i],
  'The masked body hash is the SHA-256 hex digest of the UTF-8 PR body with each CRLF or CR turned into LF and each of the six fact lines inside the single proof block that reads exactly <field>: <value> with a single space and the value ending the line turned into <field>: <masked>, so that facts can regenerate.',
  [[/turned into <field>: <masked>/i, 'kept'], [/a single space and the value ending the line/i, 'any spacing']]);
rule('any other proof-block line or spacing stays as written in the hash',
  [/any other line or spacing stays as written/i],
  'Any other line or spacing stays as written in the hashed body.',
  [[/stays as written/i, 'is ignored']]);
rule('a body without exactly one proof block has an unknown hash',
  [/without exactly one proof block/i, /unknown hash/i],
  'Any body without exactly one proof block has an unknown hash.', [[/unknown hash/i, 'empty hash']]);
rule('the reviewer records the body hash and the driver compares it twice',
  [/reviewer records the masked body hash/i, /receipt/i, /driver compares the live body hash/i,
    /when it consumes the receipt/i, /again at carry-over/i],
  'The reviewer records the masked body hash of the body it read in its receipt, and the driver compares the live body hash with it when it consumes the receipt and again at carry-over, so that an unreviewed body edit is caught.',
  [[/again at carry-over/i, 'once only']]);
rule('a body hash mismatch requires a fresh review', [/body hash mismatch/i, /requires a fresh review/i],
  'A body hash mismatch requires a fresh review, because the review read a different body.',
  [[/requires a fresh review/i, 'keeps the review']]);

// The five guards.
rule('all five guards are required', [/requires all five guards/i],
  'Otherwise carry-over requires all five guards at the new head and base.', [[/all five guards/i, 'any one guard']]);
rule('guard 1: same change by raw diff with renames off',
  [/same change, exactly/i, /git diff --raw -z --renames-off --full-index --abbrev-off <merge-base> <head>/i, /same non-empty list/i,
    /paths, modes and full pre- and post-change blob IDs/i, /old merge base to the old head/i, /new merge base to the new head/i],
  'Same change, exactly: git diff --raw -z --renames-off --full-index --abbrev-off <merge-base> <head> gives the same non-empty list of paths, modes and full pre- and post-change blob IDs from the old merge base to the old head as from the new merge base to the new head.',
  [[/--renames-off/i, '-M']]);
rule('a patch-id is not enough', [/patch-id/i],
  'A patch-id is not enough, because it ignores whitespace.', [[/is not enough/i, 'is enough']], /is not enough/i);
rule('guard 2: clean operation from the reviewed head',
  [/clean operation/i, /started from the reviewed head/i, /forge branch update, a rebase or a merge/i, /records zero conflicts/i],
  'Clean operation: the update started from the reviewed head and was a forge branch update, a rebase or a merge whose receipt records zero conflicts, because a resolved conflict is new code.',
  [[/started from the reviewed head/i, 'started anywhere']]);
rule('guard 2: the reviewed head is checkable',
  [/started from the reviewed head/i, /branch-update or merge commit.s first parent/i, /rebase receipt.s recorded start/i], "Clean operation: the update started from the reviewed head (a branch-update or merge commit's first parent, or a rebase receipt's recorded start) and recorded zero conflicts.",
  [[/first parent/i, 'second parent']]);
rule('guard 3: no overlap with the base move',
  [/git diff --name-only -z --renames-off <old-base-sha> <new-base-sha>/i, /without trimming/i, /path the PR changes/i, /both sides of a rename or delete/i],
  'No overlap: no path listed without trimming by git diff --name-only -z --renames-off <old-base-sha> <new-base-sha> is a path the PR changes in guard 1 counting both sides of a rename or delete, because a base edit there changes the PR.',
  [[/no overlap: no path/i, 'Overlap: some path']], /no overlap: no path/i);
rule('guard 4: CI on the new base at a head containing it',
  [/git merge-base --is-ancestor <new-base-sha> <new-head>/i, /CI term above holds on that head/i, /workflows the new base adds/i],
  'CI on the new base: git merge-base --is-ancestor <new-base-sha> <new-head> succeeds and the CI term above holds on that head including workflows the new base adds, because the old CI ran on the old base.',
  [[/CI term above holds/i, 'CI term above is waived']]);
rule('guard 4: an unchanged head on a moved base is updated first',
  [/unchanged head on a moved base/i, /branch update first/i],
  'Any unchanged head on a moved base gets a branch update first.', [[/branch update first/i, 'carry as is']]);
rule('guard 5: the run record binds every carry-over fact',
  [/run record binds/i, /original receipt/i, /original receipt, the PR, both heads/i, /both heads/i, /both base refs and SHAs/i, /both change lists/i,
    /overlap result/i, /clean-operation evidence/i, /CI run IDs/i, /reviewed commit messages/i,
    /digests of any artifact a carried check is bound to/i, /masked body hash/i, /new head and base/i],
  'Recorded: the run record binds the original receipt, the PR, both heads, both base refs and SHAs, both change lists, the overlap result, the clean-operation evidence, the CI run IDs, the reviewed commit messages, the digests of any artifact a carried check is bound to and the masked body hash to the new head and base, so that anyone can recheck it.',
  [[/run record binds/i, 'run record forgets']]);
rule('after a carry-over the receipt is bound to the new head',
  [/carry-over/i, /reviewed head is the head the receipt is now bound to/i],
  'After a carry-over, the reviewed head is the head the receipt is now bound to.', [[/now bound to/i, 'unrelated to']]);

// Base movement routes decide carry-over before a repeat review (M2).
rule('watch decides carry-over before a repeat review on base movement',
  [/base movement/i, /decide review carry-over before dispatching a repeat review/i], 'On base movement, decide review carry-over before dispatching a repeat review.',
  [[/before dispatching/i, 'after dispatching']], undefined, 'skills/axstack-watch/references/watch-runtime.md');
rule('watch repeats review after base movement only without carry-over',
  [/base movement without carry-over/i, /repeat repair/i, /independent review steps/i],
  'On new comments, failed checks or base movement without carry-over, repeat repair and the independent review steps.',
  [[/base movement without carry-over/i, 'any base movement']], undefined, 'skills/axstack-watch/references/watch-runtime.md');
rule('watch entry skill refreshes review after a base update only when carry-over fails',
  [/base update/i, /refreshed review only when review carry-over fails/i],
  'A base update gets refreshed review only when review carry-over fails.',
  [[/only when review carry-over fails/i, 'always']], undefined, 'skills/axstack-watch/SKILL.md');
rule('adopted repairs and replies keep their exact pre-publication review',
  [/adopted-PR repair or reply/i, /exact pre-publication review/i],
  'Every adopted-PR repair or reply still gets its exact pre-publication review.',
  [[/exact pre-publication review/i, 'post-publication review']], undefined, 'skills/axstack-watch/SKILL.md');
rule('review step 5 refreshes receipts except a carried authored receipt',
  [/refresh each mode-required receipt/i, /except a passing authored receipt carried under review carry-over/i],
  'Refresh each mode-required receipt for the new exact SHA and current base except a passing authored receipt carried under review carry-over.',
  [[/except a passing authored receipt carried/i, 'including a passing authored receipt carried']], undefined,
  'skills/axstack-review/references/review-candidate.md');

// Proven-verification requirements name the carry-over exception (M3).
for (const path of ['skills/axstack-watch/references/proven-verification.md', 'docs/workflows.md']) {
  rule(`${path}: the final-head check may be one carried with the review`,
    [/check the reviewer ran at the final head or one carried with the review under review carry-over/i],
    'A check the reviewer ran at the final head or one carried with the review under review carry-over satisfies this.',
    [[/or one carried with the review/i, 'only']], undefined, path);
  rule(`${path}: the feature drive may be one carried with the review`,
    [/local drive at that head or a drive carried with the review under review carry-over/i],
    "The passing result comes from the reviewer's local drive at that head or a drive carried with the review under review carry-over.",
    [[/or a drive carried with the review/i, 'only']], undefined, path);
  rule(`${path}: an artifact-bound drive carries only under the digest rule`,
    [/drive bound to a built or rendered artifact/i, /carries only under the digest rule/i],
    'Any drive bound to a built or rendered artifact carries only under the digest rule.',
    [[/carries only under the digest rule/i, 'always carries']], undefined, path);
}
rule('pr-chain: the authored review carries with its eligible proof receipts',
  [/only the authored review and its eligible final-head and verify-<app> receipts can carry over/i],
  'Only the authored review and its eligible final-head and verify-<app> receipts can carry over.',
  [[/only the authored review and its eligible/i, 'diligence and']], undefined, 'skills/axstack/references/pr-chain.md');

// What carries with the review and what is evaluated again.
rule('verification receipts carry with the review',
  [/final-head check and verify-<app> receipts carry over with it/i, /guard 5/i],
  'Final-head check and verify-<app> receipts carry over with it through guard 5.',
  [[/carry over with it/i, 'lapse']]);
rule('a user-accepted unproven acceptance still lapses',
  [/user-accepted unproven acceptance still lapses/i, /new head or base/i],
  'Every user-accepted unproven acceptance still lapses on a new head or base.', [[/still lapses/i, 'carries']]);
rule('an artifact-bound receipt carries only on an equal digest',
  [/receipt bound to the exact bytes of a built or rendered artifact/i, /only when the artifact rebuilt at the new head has the same digest/i],
  'A receipt bound to the exact bytes of a built or rendered artifact carries over only when the artifact rebuilt at the new head has the same digest, because the check judged those bytes.',
  [[/same digest/i, 'any digest']]);
rule('a changed or uncomparable digest returns the check while the review carries',
  [/digest differs or cannot be compared/i, /including a receipt pinned only by a build SHA/i, /goes back to the seat that ran it/i, /authored review still carries/i], 'When the digest differs or cannot be compared, including a receipt pinned only by a build SHA, that check goes back to the seat that ran it and the authored review still carries.',
  [[/goes back to the seat that ran it/i, 'carries too']]);
rule('readiness refreshes review and Scope evidence unless carried over',
  [/require CI on every new head/i, /fresh authored review and Scope evidence/i, /unless carried over/i],
  'Require CI on every new head and fresh authored review and Scope evidence unless carried over.',
  [[/unless carried over/i, 'even when carried over']]);
rule('docs: a passing authored review can carry over a clean base-only move',
  [/passing authored review can carry over a clean base-only move/i, /review carry-over/i],
  'Every head or base change needs fresh evidence, except that a passing authored review can carry over a clean base-only move under review carry-over.',
  [[/can carry over a clean base-only move/i, 'needs a fresh review on a clean base-only move']], undefined, 'docs/workflows.md');
rule('docs: only the authored review can carry over a base update',
  [/only the authored review and its eligible final-head and verify-<app> receipts can carry over/i, /review carry-over/i],
  'A retarget or base update needs fresh diligence, shape and CI, where only the authored review and its eligible final-head and verify-<app> receipts can carry over under review carry-over.',
  [[/only the authored review/i, 'diligence and CI receipts and the authored review']], undefined, 'docs/workflows.md');
rule('verification identity accepts the carried head and base pair',
  [/compare #\/requested\/head and #\/requested\/base/i, /candidate head\/base or a carried pair/i],
  'Compare #/requested/head and #/requested/base with candidate head/base or a carried pair.',
  [[/or a carried pair/i, 'only']], undefined, 'skills/axstack-watch/references/proven-verification.md');
rule('the driver rebuilds and compares', [/driver rebuilds and compares/i],
  'The driver rebuilds and compares.', [[/driver rebuilds/i, 'reviewer guesses']]);
rule('shape, proof mode and comment ratings are evaluated at the new head',
  [/PR shape, proof mode and the ratings of non-agent comments/i, /evaluated at the new head/i],
  'PR shape, proof mode and the ratings of non-agent comments are evaluated at the new head, because a base change can remove what justified a rating.',
  [[/evaluated at the new head/i, 'copied from the old head']]);
rule('a rating-only dispatch leaves the carried review in force',
  [/non-agent item exists/i, /dispatches the authored reviewer for rating only/i, /leaves the carried review in force/i], 'Where a non-agent item exists, the driver dispatches the authored reviewer for rating only and that rating dispatch leaves the carried review in force.',
  [[/leaves the carried review in force/i, 'voids the carried review']]);
// Fixtures: Git comparisons and proof mode on small repositories.
const fixtures = fixtureRoot('carry-over');
afterAll(() => rmSync(fixtures, { recursive: true }));

function rebaseFixture() {
  const repo = `${fixtures}/repo-${Math.random().toString(36).slice(2)}`;
  ok(fixtures, 'init', '-qb', 'main', repo);
  write(repo, { 'app.py': 'def total(a, b):\n    return a + b\n', 'notes.txt': 'v1\n' });
  const oldBase = commit(repo, 'base');
  ok(repo, 'switch', '-qc', 'pr');
  write(repo, { 'app.py': 'def total(a, b):\n    return a + b\n\n\ndef double(a):\n    return a * 2\n' });
  const oldHead = commit(repo, 'feat: add double');
  ok(repo, 'switch', '-q', 'main');
  write(repo, { 'notes.txt': 'v2\n' });
  const newBase = commit(repo, 'docs: unrelated');
  ok(repo, 'switch', '-q', 'pr');
  ok(repo, 'rebase', '-q', 'main');
  const newHead = ok(repo, 'rev-parse', 'HEAD');
  return { repo, oldBase, oldHead, newBase, newHead };
}
const body = (block, extra = '') => `Adds double().${extra}\n\n## Proof\n${block}\n\nCreated with a model in a harness\n`;

test('example 1: a clean rebase with a regenerated proof block carries over', () => {
  const f = rebaseFixture();
  const before = changeList(f.repo, f.oldBase, f.oldHead);
  const after = changeList(f.repo, f.newBase, f.newHead);
  expect(f.newHead).not.toBe(f.oldHead);
  expect(sameChange(before, after)).toBe(true);
  expect(overlap(f.repo, f.oldBase, f.newBase, changedPaths(before))).toEqual([]);
  expect(containsBase(f.repo, f.newBase, f.newHead)).toBe(true);
  expect(ok(f.repo, 'log', '--format=%B', `${f.oldBase}..${f.oldHead}`))
    .toBe(ok(f.repo, 'log', '--format=%B', `${f.newBase}..${f.newHead}`));
  const oldBody = body(proof(fixtures, f.repo, f.oldBase, f.oldHead).block);
  const newBody = body(proof(fixtures, f.repo, f.newBase, f.newHead).block);
  expect(newBody).not.toBe(oldBody);
  expect(maskedBodyHash(newBody)).toBe(maskedBodyHash(oldBody));
  expect(maskedBodyHash(newBody.replace(/\n/g, '\r\n'))).toBe(maskedBodyHash(oldBody));
  expect(proof(fixtures, f.repo, f.oldBase, f.oldHead, oldBody).pass).toBe(true);
  expect(proof(fixtures, f.repo, f.newBase, f.newHead, newBody).pass).toBe(true);
});

test('example 2: the same rebase with one more edited sentence in the PR body does not carry over', () => {
  const f = rebaseFixture();
  const oldBody = body(proof(fixtures, f.repo, f.oldBase, f.oldHead).block);
  const newBody = body(proof(fixtures, f.repo, f.newBase, f.newHead).block, ' It also handles negatives.');
  expect(proof(fixtures, f.repo, f.newBase, f.newHead, newBody).pass).toBe(true);
  expect(maskedBodyHash(newBody)).not.toBe(maskedBodyHash(oldBody));
});

test('example 3: an edit inside the proof block that is not a generated fact line does not carry over', () => {
  const f = rebaseFixture();
  const oldBody = body(proof(fixtures, f.repo, f.oldBase, f.oldHead).block);
  const block = proof(fixtures, f.repo, f.newBase, f.newHead).block
    .replace('\n<!-- /axstack:proof -->', '\nVerified: by hand\n<!-- /axstack:proof -->');
  const newBody = body(block);
  // Proof mode ignores other prose, so only the masked hash catches this edit.
  expect(proof(fixtures, f.repo, f.newBase, f.newHead, newBody).pass).toBe(true);
  expect(maskedBodyHash(newBody)).not.toBe(maskedBodyHash(oldBody));
  expect(maskedBodyHash(`${newBody}${block}`)).toBeNull();
});

test('example 3b: a proof-valid formatting-only edit of a fact line does not carry over', () => {
  const f = rebaseFixture();
  const oldBody = body(proof(fixtures, f.repo, f.oldBase, f.oldHead).block);
  const block = proof(fixtures, f.repo, f.newBase, f.newHead).block.replace(/^Files: (\d+)$/m, 'Files:  $1 ');
  const newBody = body(block);
  expect(block).not.toBe(proof(fixtures, f.repo, f.newBase, f.newHead).block);
  // Proof mode parses the value and passes; the exact-form mask keeps the extra spaces.
  expect(proof(fixtures, f.repo, f.newBase, f.newHead, newBody).pass).toBe(true);
  expect(maskedBodyHash(newBody)).not.toBe(maskedBodyHash(oldBody));
});

test('guard 1 records full 40-character object IDs', () => {
  const f = rebaseFixture();
  const list = changeList(f.repo, f.oldBase, f.oldHead);
  expect(list.length).toBeGreaterThan(0);
  for (const entry of list) {
    const ids = entry.split('\t')[0].split(' ').slice(2, 4);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{40}$/);
  }
});

test('guard 3 keeps significant trailing spaces in paths', () => {
  const repo = `${fixtures}/space-${Math.random().toString(36).slice(2)}`;
  ok(fixtures, 'init', '-qb', 'main', repo);
  write(repo, { 'a ': 'one\n', z: 'one\n' });
  const oldBase = commit(repo, 'base');
  ok(repo, 'switch', '-qc', 'pr');
  write(repo, { 'a ': 'two\n', z: 'two\n' });
  const head = commit(repo, 'pr');
  ok(repo, 'switch', '-q', 'main');
  write(repo, { 'a ': 'three\n' });
  const newBase = commit(repo, 'base edit');
  const prPaths = changedPaths(changeList(repo, oldBase, head));
  expect([...prPaths].sort()).toEqual(['a ', 'z']);
  expect(overlap(repo, oldBase, newBase, prPaths)).toEqual(['a ']);
});

// Linux paths may hold any non-NUL byte; the comparisons must keep each one.
const bytePath = (repo, byte) => Buffer.concat([Buffer.from(`${repo}/path-`), Buffer.from([byte])]);
const pathName = (byte) => `path-${String.fromCharCode(byte)}`;
function bytesRepo() {
  const repo = `${fixtures}/bytes-${Math.random().toString(36).slice(2)}`;
  ok(fixtures, 'init', '-qb', 'main', repo);
  write(repo, { 'base.txt': 'v1\n' });
  return { repo, oldBase: commit(repo, 'base') };
}

test('guard 1 tells non-UTF-8 pathname bytes apart', () => {
  const { repo, oldBase } = bytesRepo();
  ok(repo, 'switch', '-qc', 'old', oldBase);
  writeFileSync(bytePath(repo, 0xff), 'same\n');
  const oldHead = commit(repo, 'add ff');
  ok(repo, 'switch', '-q', 'main');
  write(repo, { 'base.txt': 'v2\n' });
  const newBase = commit(repo, 'base move');
  ok(repo, 'switch', '-qc', 'new', newBase);
  writeFileSync(bytePath(repo, 0xfe), 'same\n');
  const newHead = commit(repo, 'add fe');
  const before = changeList(repo, oldBase, oldHead);
  const after = changeList(repo, newBase, newHead);
  expect([...changedPaths(before)]).toEqual([pathName(0xff)]);
  expect([...changedPaths(after)]).toEqual([pathName(0xfe)]);
  expect(sameChange(before, after)).toBe(false);
});

test('guard 3 tells non-UTF-8 pathname bytes apart', () => {
  const { repo, oldBase } = bytesRepo();
  ok(repo, 'switch', '-qc', 'pr', oldBase);
  writeFileSync(bytePath(repo, 0xff), 'pr\n');
  const head = commit(repo, 'pr adds ff');
  const prPaths = changedPaths(changeList(repo, oldBase, head));
  ok(repo, 'switch', '-qc', 'other', oldBase);
  writeFileSync(bytePath(repo, 0xfe), 'base\n');
  const otherBase = commit(repo, 'base adds fe');
  expect(overlap(repo, oldBase, otherBase, prPaths)).toEqual([]);
  ok(repo, 'switch', '-qc', 'same', oldBase);
  writeFileSync(bytePath(repo, 0xff), 'base\n');
  const sameBase = commit(repo, 'base adds ff');
  expect(overlap(repo, oldBase, sameBase, prPaths)).toEqual([pathName(0xff)]);
});

test('example 4: a whitespace-only difference in a Python block does not carry over', () => {
  const f = rebaseFixture();
  ok(f.repo, 'switch', '-qc', 'respaced', f.newBase);
  write(f.repo, { 'app.py': 'def total(a, b):\n    return a + b\n\n\ndef double(a):\n        return a * 2\n' });
  const respaced = commit(f.repo, 'feat: add double');
  expect(patchId(f.repo, f.newBase, respaced)).toBe(patchId(f.repo, f.oldBase, f.oldHead));
  expect(sameChange(changeList(f.repo, f.oldBase, f.oldHead), changeList(f.repo, f.newBase, respaced))).toBe(false);
});

test('example 5: an unchanged head retargeted to a new base without a CI run on that base does not carry over', () => {
  const f = rebaseFixture();
  // The head is unchanged and lacks the new base, so guard 4 fails until a branch update.
  expect(containsBase(f.repo, f.newBase, f.oldHead)).toBe(false);
  expect(requires(readiness(), /git merge-base --is-ancestor <new-base-sha> <new-head>/i, /CI term above holds on that head/i)).toBe(true);
  expect(requires(readiness(), /unchanged head on a moved base/i, /branch update first/i)).toBe(true);
});

test('example 6: an unchanged change list without green CI does not carry over', () => {
  const f = rebaseFixture();
  // Guards 1 to 3 pass on this fixture; the CI term is the remaining fact and it is red.
  expect(sameChange(changeList(f.repo, f.oldBase, f.oldHead), changeList(f.repo, f.newBase, f.newHead))).toBe(true);
  const text = readiness();
  expect(requires(text, /requires all five guards/i)).toBe(true);
  expect(requires(text, /CI term above holds on that head/i)).toBe(true);
  expect(requires(text.replace(/CI term above holds on that head/gi, ''), /CI term above holds on that head/i)).toBe(false);
});

test('example 7: a rebuilt page with a different digest re-runs its UI check while the review carries', () => {
  const digest = (bytes) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  expect(digest('<main>total</main>\n')).not.toBe(digest('<main>total </main>\n'));
  const text = readiness();
  expect(requires(text, /only when the artifact rebuilt at the new head has the same digest/i)).toBe(true);
  expect(requires(text, /goes back to the seat that ran it/i, /authored review still carries/i)).toBe(true);
});

test('guard 3 counts both sides of a rename and catches a base edit to a PR path', () => {
  const f = rebaseFixture();
  ok(f.repo, 'switch', '-q', 'main');
  ok(f.repo, 'mv', 'app.py', 'calc.py');
  const renamedBase = commit(f.repo, 'refactor: rename');
  const prPaths = changedPaths(changeList(f.repo, f.oldBase, f.oldHead));
  expect(overlap(f.repo, f.oldBase, renamedBase, prPaths)).toEqual(['app.py']);
  ok(f.repo, 'switch', '-qc', 'gone', f.oldHead);
  ok(f.repo, 'mv', 'app.py', 'calc.py');
  const renamed = changedPaths(changeList(f.repo, f.oldBase, commit(f.repo, 'move')));
  expect([...renamed].sort()).toEqual(['app.py', 'calc.py']);
});

// Every shipped sentence that refreshes review after a head or base change names
// the carry-over exception; a head-only change keeps its fresh review.
const shippedSentences = () => [
  ...readdirSync(`${root}/skills`, { recursive: true }).filter((path) => path.endsWith('.md')
    && !isVendored(`skills/${path}`) && !path.startsWith('axstack/sandbox/')).map((path) => `skills/${path}`),
  ...readdirSync(`${root}/docs`).filter((path) => path.endsWith('.md')).map((path) => `docs/${path}`),
].flatMap((path) => sentences(plain(raw(path))).map((text) => [path, ruleText(text)]));
const baseChange = /head or base change|base updates?|base-only retarget|base move|base movement|moved base|retarget|old-base|new head|new base|\brebase|changed tips|, base,/i;
const freshReview = /fresh (?:\w+ )?review|refresh\w* (?:both|evidence|receipts|the Scope)|refreshed (?:receipts|review)|refresh each (?:\w+ )?receipt|broaden review|repeat (?:[\w-]+,? ){0,6}review|invalidat\w* [^.]*(?:review|receipt)|reuse [^.]*receipts|voids? (?:the )?(?:\w+ )?review|review\w* (?:\w+ ){0,2}again/i;
const namesException = /carry-over|carries over|carried/i;
// A new commit on the PR is a head change with its own always-fresh rule, tested above.
const headOnly = /new commit on the PR/i;
// A required authored receipt bound to the current base also needs a fresh review
// after a base move; carry-over is authored-only, so peer sentences are exempt.
const currentBaseReceipt = /(?:receipt|review)\w* [^.]*(?:for|at) the exact candidate SHA and current base/i;
const peer = /\bpeer\b/i;
const unnamed = (list) => list.map(([path, text]) => [path, ruleText(text)]).filter(([, text]) => ((baseChange.test(text) && freshReview.test(text))
  || (currentBaseReceipt.test(text) && !peer.test(text)))
  && !namesException.test(text) && !headOnly.test(text));

test('carry-over: every fresh-review sentence after a base change names the exception', () => {
  const list = shippedSentences();
  expect(unnamed(list).map(([path, text]) => `${path}: ${text}`)).toEqual([]);
  // Paraphrase controls: other wordings of the same requirement are caught too.
  for (const injected of ['Every head or base change requires a fresh review',
    'After a rebase onto a new base the reviewer must review the PR again',
    'A base update voids the authored review',
    'Authored complete: the reviewer has a current verified receipt for the exact candidate SHA and current base']) {
    expect(unnamed([...list, ['injected', injected]]).length, injected).toBe(1);
  }
  expect(unnamed([['injected', 'After a rebase the review carries over under carry-over']]).length).toBe(0);
  // An exception named only in a reason is no exception.
  expect(unnamed([['injected', 'Every head or base change requires a fresh review, because carry-over is unsafe.']]).length).toBe(1);
  // Route wording that repeats review on base movement is caught too.
  expect(unnamed([['injected', 'On base movement, repeat repair and the independent review steps above']]).length).toBe(1);
  expect(unnamed([['injected', 'Refresh each mode-required receipt and broaden review after a larger scope, base, or behavior change']]).length).toBe(1);
  expect(list.filter(([, text]) => baseChange.test(text) && freshReview.test(text)).length).toBeGreaterThan(5);
  // A head-only change (a new commit on the PR) is never a base-only move.
  expect(requires(readiness(), /new commit on the PR/i, /always needs a fresh review/i)).toBe(true);
  expect(requires(readiness().replace(/always needs a fresh review/gi, 'can carry over'), /new commit on the PR/i,
    /always needs a fresh review/i)).toBe(false);
});

test('carry-over: the review receipt records the masked PR body hash', () => {
  const source = raw('skills/axstack-review/references/review-receipt.md');
  const line = 'PR body hash: <authored: masked body hash of the body read | peer: n/a>';
  const accepts = (text) => text.split('\n').filter((entry) => entry.startsWith('PR body hash:')).length === 1
    && text.split('\n').includes(line);
  expect(accepts(source)).toBe(true);
  expect(accepts(source.replace(line, ''))).toBe(false);
  expect(accepts(source.replace(line, line.replace('masked body hash', 'raw body')))).toBe(false);
  expect(accepts(source.replace(line, `${line}\n${line}`))).toBe(false);
});

test('carry-over: the adopted-PR repair route states that carry-over saves nothing there', () => {
  const concepts = [/base update here waits for that review/i, /carry-over saves nothing/i];
  checkRule(plain(raw('skills/axstack-watch/references/repair-publication.md')),
    (text) => requires(text, ...concepts),
    'A base update here waits for that review so carry-over saves nothing, because publication follows review.',
    [[/waits for that review/i, 'skips that review']], concepts);
});
