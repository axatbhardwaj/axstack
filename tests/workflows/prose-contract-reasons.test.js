import { expect, test } from 'bun:test';
import * as contract from './prose-contract.js';

const { loadedReferences, prohibits, requires, sentences } = contract;

// A rule states its reason after ", because " or ", so that"; the reason ends at
// the next comma. Only the remaining rule text is read as an instruction.
const hooks = [/run/i, /hooks-check/i, /first commit/i];

test('a rule whose reason holds a negation is accepted', () => {
  expect(requires('Run hooks-check before the first commit in a worktree, because a nonzero exit means the commit checks are not installed.', ...hooks)).toBe(true);
  expect(requires('Run hooks-check before the first commit, so that a commit never lands without checks.', ...hooks)).toBe(true);
});

test('a prohibition that appears only in a reason is rejected', () => {
  expect(prohibits('Push to main, because operators stage locally and never push to main.', /never push/i, /main/i)).toBe(false);
  expect(prohibits('Push to main, so that operators never push to main.', /never push/i, /main/i)).toBe(false);
  expect(prohibits('Never push to main, because operators stage locally.', /never push/i, /main/i)).toBe(true);
});

test('a concept that appears only in a reason is rejected', () => {
  expect(requires('Stage changes locally, because the reviewer reads the diff.', /stage/i, /reviewer/i)).toBe(false);
  expect(requires('Stage changes locally, because the reviewer reads the diff.', /stage/i, /locally/i)).toBe(true);
});

test('a link that appears only in a reason is not loaded', () => {
  expect(loadedReferences('Read [Rules](rules.md), because [Format](format.md) explains the layout.')).toEqual(['rules.md']);
});

test('a negation in the rule text is rejected', () => {
  expect(requires('Do not run hooks-check before the first commit, because the checks are installed.', ...hooks)).toBe(false);
});

test('a negation after the reason closing comma is rejected', () => {
  expect(requires('Run hooks-check before the first commit, because checks matter, but not on docs branches.', ...hooks)).toBe(false);
});

test('a bare because hides nothing', () => {
  const retry = [/retry/i, /rate limit/i];
  expect(requires('Retry when the call fails because the rate limit is exhausted.', ...retry)).toBe(true);
  expect(requires('Retry when the call fails because the rate limit is not reset.', ...retry)).toBe(false);
});

test('sentences keep their reasons and split only rule text at "and never"', () => {
  expect(sentences('Run A and never run B. Push C.')).toEqual(['Run A', 'never run B', 'Push C.']);
  expect(sentences('Push to main, because operators stage locally and never push to main.'))
    .toEqual(['Push to main, because operators stage locally and never push to main.']);
});

test('reasonOf and ruleText separate a rule from its reasons', () => {
  const sentence = 'Run A, because B holds, then C, so that D is not lost.';
  expect(contract.reasonOf?.(sentence)).toEqual(['B holds', 'D is not lost']);
  expect(contract.reasonOf?.('Run A because B holds.')).toEqual([]);
  expect(contract.ruleText?.(sentence)).toBe('Run A, then C');
});

// A directive owns the links in its rule text: a reason neither introduces a
// link list nor splits a link label that happens to hold a reason marker.
test('a colon inside a reason does not hand the next list to the directive', () => {
  const text = 'Read [Rules](rules.md), because these examples are not prerequisites:\n\n- [Example](example.md)';
  expect(loadedReferences(text)).toEqual(['rules.md']);
  expect(loadedReferences('Read these rules:\n\n- [Rules](rules.md)')).toEqual(['rules.md']);
});

// Markdown link syntax (label, destination and title) is opaque to reason
// detection, so every helper finds the same rule boundary for the same input.
test('a marker inside a link label is rule text for every helper', () => {
  const text = 'Read [Use labels, so that tests are clear](rules.md).';
  expect(sentences(text)).toEqual(['Read Use labels, so that tests are clear.']);
  expect(contract.ruleText(text)).toBe(text);
  expect(contract.reasonOf(text)).toEqual([]);
  expect(requires(text, /read/i, /tests are clear/i)).toBe(true);
  expect(prohibits('Never read [Use labels, so that tests may pass](rules.md).', /never/i, /read/i)).toBe(false);
  expect(loadedReferences(text)).toEqual(['rules.md']);
});

test('a marker inside a link title is rule text for every helper', () => {
  const text = 'Read [Rules](rules.md "Why, because it helps").';
  expect(sentences(text)).toEqual(['Read Rules.']);
  expect(contract.ruleText(text)).toBe(text);
  expect(contract.reasonOf(text)).toEqual([]);
  expect(requires(text, /read/i, /rules/i)).toBe(true);
  // The destination keeps its title, as it did before reasons existed.
  expect(loadedReferences(text)).toEqual(['rules.md "Why, because it helps"']);
});

test('a link before a real reason keeps its own boundary', () => {
  const text = 'Read [Rules](rules.md), because [Format, in short](format.md) is not required.';
  expect(sentences(text)).toEqual(['Read Rules, because Format, in short is not required.']);
  expect(contract.ruleText(text)).toBe('Read [Rules](rules.md)');
  expect(contract.reasonOf(text)).toEqual(['[Format, in short](format.md) is not required']);
  expect(requires(text, /read/i, /rules/i)).toBe(true);
  expect(requires(text, /read/i, /format/i)).toBe(false);
  expect(loadedReferences(text)).toEqual(['rules.md']);
});

test('masking a prohibition cannot create a reason that the source lacks', () => {
  const concepts = [/close/i, /thread/i];
  expect(prohibits('Close a thread after settlement, never because a child may have finished.', /never/i, ...concepts)).toBe(false);
  expect(prohibits('Never close a thread, because a child may still report.', /never/i, ...concepts)).toBe(true);
});
