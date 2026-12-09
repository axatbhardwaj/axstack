import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as contract from './prose-contract.js';

const { checkRule, loadedReferences, prohibits, requires, sentences } = contract;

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

// One boundary: every helper reads the flattened text that sentences() returns.
// Link markup is dropped first, so a marker in a link label starts a reason and
// a destination or title is never read.
test('a marker inside a link label starts a reason for every helper', () => {
  const text = 'Read [Use labels, so that tests are clear](rules.md).';
  expect(sentences(text)).toEqual(['Read Use labels, so that tests are clear.']);
  expect(contract.ruleText(text)).toBe('Read Use labels');
  expect(contract.reasonOf(text)).toEqual(['tests are clear']);
  expect(sentences(text).flatMap(contract.reasonOf)).toEqual(['tests are clear']);
  expect(requires(text, /read/i, /tests are clear/i)).toBe(false);
  expect(prohibits('Never read [Use labels, so that tests may pass](rules.md).', /never/i, /read/i)).toBe(true);
  expect(loadedReferences(text)).toEqual(['rules.md']);
  checkRule(`Stage changes. ${text}`, (value) => requires(value, /read/i, /use labels/i),
    'Read and use labels.', [[/\bread\b/i, 'skip']], [/use labels/i]);
});

test('a marker inside a link title is never read', () => {
  const text = 'Read [Rules](rules.md "Why, because it helps").';
  expect(sentences(text)).toEqual(['Read Rules.']);
  expect(contract.ruleText(text)).toBe('Read Rules.');
  expect(contract.reasonOf(text)).toEqual([]);
  expect(requires(text, /read/i, /rules/i)).toBe(true);
  // The destination keeps its title, as it did before reasons existed.
  expect(loadedReferences(text)).toEqual(['rules.md "Why, because it helps"']);
});

// The Design's own failure flow: a comma in a reason ends it, so the tail is rule text.
test('a comma in a link label inside a reason ends the reason there', () => {
  const text = 'Read [Rules](rules.md), because [Format, in short](format.md) is not required.';
  expect(sentences(text)).toEqual(['Read Rules, because Format, in short is not required.']);
  expect(contract.ruleText(text)).toBe('Read Rules, in short is not required.');
  expect(contract.reasonOf(text)).toEqual(['Format']);
  expect(requires(text, /read/i, /rules/i)).toBe(false);
  expect(requires(text, /read/i, /format/i)).toBe(false);
  // "not" is now rule text, so the directive is no longer positive, as on base.
  expect(loadedReferences(text)).toEqual([]);
});

// Raw text and the clauses sentences() returns give the same answers.
const fixtures = [
  'Read [Use labels, so that tests are clear](rules.md).',
  'Never read [Use labels, so that tests may pass](rules.md).',
  'Read [Use labels, so that tests are clear and never skip setup](rules.md).',
  'Push to main, because see [Read these steps. Never push to main](rules.md).',
  'Read [Rules](rules.md "Why, because it helps").',
  'Read [Rules](rules.md "Why (context), because it helps").',
  'Read [Use \\] labels, because it may lag](rules.md).',
  'Read [Rules](rules.md), because [Format, in short](format.md) is not required.',
  'Read status \uE001 before merge.',
  'Read \uE000status\uE001, because it may lag.',
  'Read \u00000\u0000 status, because it may lag and never wait.',
  'Run hooks-check before the first commit, because checks matter, but not on docs branches.',
  'Run A and never run B. Push C, because D holds and never waits.\n\nRead E; skip F.',
];
const conceptSets = [[/^/], [/read/i], [/read/i, /tests are clear/i], [/push/i, /main/i], [/run/i, /hooks-check/i]];
const prohibitionSets = [[/never/i], [/never/i, /push/i], [/never/i, /read/i], [/skip/i]];
test('raw text and its clauses read the same', () => {
  for (const text of fixtures) {
    const clauses = sentences(text);
    for (const clause of clauses) expect(sentences(clause)).toEqual([clause]);
    for (const concepts of conceptSets) {
      expect(requires(text, ...concepts)).toBe(clauses.some((clause) => requires(clause, ...concepts)));
    }
    for (const [negative, ...concepts] of prohibitionSets) {
      expect(prohibits(text, negative, ...concepts))
        .toBe(clauses.some((clause) => prohibits(clause, negative, ...concepts)));
    }
    expect(contract.reasonOf(text)).toEqual(clauses.flatMap(contract.reasonOf));
    if (clauses.length === 1) expect(contract.ruleText(text)).toBe(contract.ruleText(clauses[0]));
  }
});

test('the caller characters come back unchanged', () => {
  expect(sentences('Read status \uE001 before merge.')).toEqual(['Read status \uE001 before merge.']);
  expect(sentences('Read \uE000status\uE001, because it may lag.')).toEqual(['Read \uE000status\uE001, because it may lag.']);
  expect(contract.reasonOf('Read \uE000status\uE001, because it may lag.')).toEqual(['it may lag']);
  const nul = 'Read \u00000\u0000 status, because it may lag and never wait.';
  expect(sentences(nul)).toEqual([nul]);
  expect(requires('Read status \uE001 before merge.', /status \uE001 before/)).toBe(true);
});

test('"and never" splits rule text only', () => {
  expect(sentences('Read [Use labels, so that tests are clear and never skip setup](rules.md).'))
    .toEqual(['Read Use labels, so that tests are clear and never skip setup.']);
  expect(sentences('Push C, because D holds and never waits.')).toEqual(['Push C, because D holds and never waits.']);
  expect(sentences('Run A and never run B, because C holds.')).toEqual(['Run A', 'never run B, because C holds.']);
});

test('a reason stops at the end of its sentence', () => {
  expect(contract.reasonOf('Push to main, because see [Read these steps. Never push to main](rules.md).'))
    .toEqual(['see Read these steps']);
  expect(contract.reasonOf('Run A, because B holds. Run C.')).toEqual(['B holds']);
  expect(contract.ruleText('Run A, because B holds. Run C.')).toBe('Run A. Run C.');
});

// Markdown beyond the base link pattern behaves as on base 81f8a843 (values written out).
test('escaped brackets, title parentheses and nested brackets read as on base', () => {
  const escaped = 'Read [Use \\] labels, because it may lag](rules.md).';
  expect(sentences(escaped)).toEqual([escaped]);
  expect(loadedReferences(escaped)).toEqual([]);
  const titled = 'Read [Rules](rules.md "Why (context), because it helps").';
  expect(sentences(titled)).toEqual(['Read Rules, because it helps").']);
  expect(loadedReferences(titled)).toEqual(['rules.md "Why (context']);
  const nested = 'Read [a [b](c)](d) now.';
  expect(sentences(nested)).toEqual(['Read a [b](d) now.']);
  expect(loadedReferences(nested)).toEqual(['c']);
});

// Every shipped skill reads back as itself, and no link label holds a reason marker:
// a marker in a label would hide the rest of the label from the denied-word guard.
const skillsRoot = `${import.meta.dir}/../../skills`;
const shipped = new Bun.Glob('**/*.md').scanSync(skillsRoot).filter((path) => !path.includes('/vendor/'));
test('shipped skills keep every clause and hold no reason inside a link label', () => {
  const labelled = [];
  for (const path of shipped) {
    const text = readFileSync(`${skillsRoot}/${path}`, 'utf8');
    for (const clause of sentences(text)) expect(sentences(clause)).toEqual([clause]);
    for (const [, label] of text.matchAll(/\[([^\]]+)\]\([^)]+\)/g)) {
      if (contract.reasonOf(label).length > 0) labelled.push(`${path}: [${label}]`);
    }
  }
  expect(labelled, 'Move each reason out of the link label into the sentence').toEqual([]);
});

// loadedReferences() reads the same flattened clauses as sentences(): a link is
// loaded when its label starts outside every reason of a positive read directive.
const referenceInputs = {
  directiveInTitle: 'See [Guide](guide.md "Details. Read the checks, because they may change"), then see [Examples](examples.md).',
  reasonInList: 'Read these references:\n\n- [Guide](guide.md), because [the checklist](checklist.md) explains why.\n- [FAQ](faq.md).',
  reasonInListNoStops: 'Read these references:\n\n- [Guide](guide.md), because [the checklist](checklist.md) explains why\n- [FAQ](faq.md)',
  prohibitedSibling: 'Read the [guide](guide.md), because it may help, and never open [the draft](draft.md).',
  prohibitedSiblingList: 'Read the [guide](guide.md), because it may help, and never open these drafts:\n\n- [Draft](draft.md)',
  adjacentLabels: 'Read [use the policy](policy.md), [so](why.md)  [ that](that.md) operators may reject [changes](changes.md).',
  andNever: 'Read [a](a.md) and never open [b](b.md).',
  labelSentenceEnd: 'Load and follow [5. State readiness precisely](references/readiness.md).',
  deniedListItem: 'Read these references:\n\n- Skip [the old guide](old.md) for now.\n- [The new guide](new.md)',
};
test('a link belongs to the flattened clause where its label starts', () => {
  expect(loadedReferences(referenceInputs.directiveInTitle)).toEqual([]);
  expect(loadedReferences(referenceInputs.reasonInList)).toEqual(['guide.md', 'faq.md']);
  expect(loadedReferences(referenceInputs.reasonInListNoStops)).toEqual(['guide.md', 'faq.md']);
  expect(loadedReferences(referenceInputs.prohibitedSibling)).toEqual(['guide.md']);
  expect(loadedReferences(referenceInputs.prohibitedSiblingList)).toEqual(['guide.md']);
  expect(loadedReferences(referenceInputs.adjacentLabels)).toEqual(['policy.md']);
});

// Every loadedReferences() result in this file that differs from main 81f8a843,
// with main's value written beside it (checked against main's helper). The other
// results here match main, including a directive inside a link title, which loads
// nothing on main and here (only the interim b00170cf loaded examples.md).
const differsFromMain = [
  ['Read [Rules](rules.md), because [Format](format.md) explains the layout.', ['rules.md'], ['rules.md', 'format.md']],
  ['Read [Rules](rules.md), because these examples are not prerequisites:\n\n- [Example](example.md)', ['rules.md'], []],
  [referenceInputs.reasonInList, ['guide.md', 'faq.md'], ['guide.md', 'checklist.md', 'faq.md']],
  [referenceInputs.reasonInListNoStops, ['guide.md', 'faq.md'], ['guide.md', 'checklist.md', 'faq.md']],
  [referenceInputs.prohibitedSibling, ['guide.md'], []],
  [referenceInputs.prohibitedSiblingList, ['guide.md'], []],
  [referenceInputs.adjacentLabels, ['policy.md'], []],
  [referenceInputs.andNever, ['a.md'], ['a.md', 'b.md']],
  [referenceInputs.labelSentenceEnd, ['references/readiness.md'], []],
  [referenceInputs.deniedListItem, ['new.md'], ['old.md', 'new.md']],
];
test('results that differ from main are declared', () => {
  for (const [text, here, main] of differsFromMain) {
    expect(loadedReferences(text)).toEqual(here);
    expect(here).not.toEqual(main);
  }
});

test('the reference walker reads exactly the clauses sentences() returns', () => {
  const paragraphs = [...Object.values(referenceInputs), ...fixtures].flatMap((text) => text.split(/\n\s*\n/));
  for (const path of shipped) paragraphs.push(...readFileSync(`${skillsRoot}/${path}`, 'utf8').split(/\n\s*\n/));
  for (const paragraph of paragraphs) {
    const walked = contract.referenceClauses?.(paragraph);
    expect(walked?.map(({ clause }) => clause)).toEqual(sentences(paragraph));
  }
});

test('masking a prohibition cannot create a reason that the source lacks', () => {
  const concepts = [/close/i, /thread/i];
  expect(prohibits('Close a thread after settlement, never because a child may have finished.', /never/i, ...concepts)).toBe(false);
  expect(prohibits('Never close a thread, because a child may still report.', /never/i, ...concepts)).toBe(true);
});
