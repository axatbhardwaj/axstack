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
// An array, not the scan's one-shot iterator, so every test below reads every file.
const shipped = [...new Bun.Glob('**/*.md').scanSync(skillsRoot)].filter((path) => !path.includes('/vendor/'));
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
  multiSentenceDenied: 'Read these references:\n\n- [Old guide](old.md). This guide is optional.\n- [Current guide](current.md).',
  sameClauseDenied: 'Read these references:\n\n- [Old guide](old.md) is optional.\n- [Current guide](current.md).',
  periodlessThreeItems: 'Read these references:\n\n- Read [Guide](guide.md), because maintainers may be offline\n- For optional background, see [Archive](archive.md).\n- [FAQ](faq.md).',
  fullStopThreeItems: 'Read these references:\n\n- Read [Guide](guide.md), because maintainers may be offline.\n- For optional background, see [Archive](archive.md).\n- [FAQ](faq.md).',
  nonFinalColon: 'Read [Guide](guide.md): and never use the following examples:\n\n- [Draft](draft.md).',
  ownVerbLaterDenial: 'Read these references:\n\n- Read [Old guide](old.md). Never use it now.\n- [Current guide](current.md).',
  listInsideList: 'Read these references:\n\n- [A](a.md).\n- Read these as well:\n\n- [B](b.md).',
  neverSkipItem: 'Read these references:\n\n- [Guide](guide.md). Never skip this file.\n- [FAQ](faq.md).',
  andNeverItem: 'Read these references:\n\n- [Guide](guide.md) and never open [Draft](draft.md).\n- [FAQ](faq.md).',
  skipThenRead: 'Read these references:\n\n- Skip [Old](old.md). Read [New](new.md).\n- [FAQ](faq.md).',
  notLongItem: 'Read these references:\n\n- [Guide](guide.md). It is not long.\n- [FAQ](faq.md).',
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
  [referenceInputs.multiSentenceDenied, ['current.md'], ['old.md', 'current.md']],
  [referenceInputs.sameClauseDenied, ['current.md'], ['old.md', 'current.md']],
  [referenceInputs.periodlessThreeItems, ['guide.md', 'faq.md'], ['guide.md', 'archive.md', 'faq.md']],
  [referenceInputs.fullStopThreeItems, ['guide.md', 'faq.md'], ['guide.md', 'archive.md', 'faq.md']],
  [referenceInputs.nonFinalColon, ['guide.md'], ['guide.md', 'draft.md']],
  [referenceInputs.ownVerbLaterDenial, ['current.md'], ['old.md', 'current.md']],
  [referenceInputs.listInsideList, ['a.md'], ['a.md', 'b.md']],
  // Conservative by design: a denied word anywhere in an attached item skips the
  // whole item, so a test that needs the reference fails loudly instead of passing.
  [referenceInputs.neverSkipItem, ['faq.md'], ['guide.md', 'faq.md']],
  [referenceInputs.andNeverItem, ['faq.md'], ['guide.md', 'draft.md', 'faq.md']],
  [referenceInputs.skipThenRead, ['faq.md'], ['old.md', 'new.md', 'faq.md']],
  [referenceInputs.notLongItem, ['faq.md'], ['guide.md', 'faq.md']],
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

// A reason has no notion of a Markdown block: without a closing full stop it runs
// into the next list item, row or paragraph and hides that text's rule. The helper
// does not model blocks, so shipped text must not hold such a reason. The blocks are
// as Bun's parser reads them (Bun.markdown.render), not a hand-written model: the
// leaves are paragraphs, headings, table cells, list-item text and each line of a
// code block. An HTML block is not read, so a reason inside one is flagged. There is
// no fallback: if the parser is missing or throws, the test fails.
// Known limits: a footnote definition or definition-list line directly under a
// paragraph is one paragraph to Bun, so a reason running into it is not flagged.
// Flagged although nothing crosses: an entity or a reference-style link inside a
// reason, a closed reason inside an HTML block, and a reason wrapped across lines in
// a code block.

// Characters absent from the text and from its rendering, so the markers the walkers
// insert never collide with a caller's characters.
const freeCharacters = (text, count) => {
  const plain = Bun.markdown.render(text, {});
  const free = [];
  for (let code = 0xe000; free.length < count; code++) {
    const character = String.fromCodePoint(code);
    if (!text.includes(character) && !plain.includes(character)) free.push(character);
  }
  return free;
};

// The text of each leaf block, in document order.
const leaves = (text) => {
  const [cut] = freeCharacters(text, 1);
  const leaf = (children) => `${cut}${children}${cut}`;
  return Bun.markdown.render(text, {
    paragraph: leaf, heading: leaf, th: leaf, td: leaf, listItem: leaf,
    code: (children) => children.split('\n').map(leaf).join(''), html: () => cut, hr: () => cut,
  }).split(cut);
};

// Rendering drops inline syntax, so text is compared on letters and digits only.
const words = (text) => text.replace(/[^\p{L}\p{N}]/gu, '');

// The i-th reason of the raw text must lie inside the leaf holding the i-th reason
// of the leaves; otherwise a reason crossed a block or has no leaf at all.
const crossesBlock = (text) => {
  const owners = leaves(text).flatMap((leaf) => contract.reasonOf(leaf).map(() => words(leaf)));
  const reasons = contract.reasonOf(text).map(words);
  return reasons.length !== owners.length || reasons.some((reason, index) => !owners[index].includes(reason));
};

// Every list as Bun reads it, in document order: the last leaf before it, whether it
// is a bullet list, whether an item opens with a link, and each item's whole text.
const lists = (text) => {
  const marks = freeCharacters(text, 6);
  const [leafMark, orderedMark, bulletMark, endMark, itemMark, linkMark] = marks;
  const leaf = (children) => `${leafMark}${children}${leafMark}`;
  const stream = Bun.markdown.render(text, {
    paragraph: leaf, heading: leaf, th: leaf, td: leaf, code: leaf, html: leaf, hr: () => leafMark,
    link: (children) => `${linkMark}${children}`, listItem: (children) => `${itemMark}${children}`,
    list: (children, { ordered }) => `${ordered ? orderedMark : bulletMark}${children}${endMark}`,
  });
  const found = [];
  const open = [];
  let current = '';
  let lead = '';
  let opening = false;
  for (const piece of stream.split(new RegExp(`([${marks.join('')}])`, 'u'))) {
    if (piece === linkMark) {
      if (opening && open.length > 0) open.at(-1).linked = true;
      continue;
    }
    if (marks.includes(piece)) {
      if (current.trim()) lead = current;
      current = '';
    }
    if (piece === orderedMark || piece === bulletMark) {
      open.push({ lead, bullet: piece === bulletMark, linked: false, items: [] });
      found.push(open.at(-1));
    } else if (piece === endMark) open.pop();
    else if (piece === itemMark) {
      open.at(-1).items.push('');
      opening = true;
    } else if (piece !== leafMark && piece !== '') {
      current += piece;
      if (piece.trim()) opening = false;
      for (const list of open) list.items[list.items.length - 1] += ` ${piece}`;
    }
  }
  return found;
};

// The helper's attached lists must equal, item for item, Bun's bullet lists that open
// an item with a link after an attaching leaf, in both directions. So a list the
// helper reads with other item bounds than Bun is rejected in shipped text rather
// than read; a `+`, task or loosely spaced list under a lead-in is flagged as well.
const itemWords = (item) => words(contract.sentences(item).join(' '));
const shape = (found) => JSON.stringify(found.map((items) => items.map(itemWords)));
const parserAttached = (text) => lists(text)
  .filter(({ lead, bullet, linked }) => bullet && linked && contract.attaches(lead)).map(({ items }) => items);
const listsDiffer = (text) => shape(contract.attachedLists(text)) !== shape(parserAttached(text));
const guards = (text) => crossesBlock(text) || listsDiffer(text);

test('a reason that runs past its Markdown block is flagged', () => {
  const flagged = [
    '- Run the check, because it is slow\n- Never push to main',
    '1. Run the check, because it is slow\n2. Never push to main',
    '+ Run the check, because it is slow\n+ Never push to main',
    '- Run the check, because it is slow\n  - Never push to main',
    '| Step | Rule |\n| --- | --- |\n| 1 | Run the check, because it is slow |\n| 2 | Never push to main |',
    'Run the check, because it is slow\n## Never push to main',
    '## Rules, because they matter\nNever push to main.',
    'Run the check, because it is slow\n\nNever push to main',
    'Run the check, because it is slow\n> Never push to main',
    'Run the check, because it is slow\n```\nNever push to main\n```',
    'Run the check, because it is slow\n~~~\nNever push to main\n~~~',
    'Run the check, because it is slow\n- Never push to main',
    'Run the check, because it is slow\n1. Never push to main',
    'Run the check, because it is slow\n---\nNever push to main',
    'Run the check, because it is slow\n<details>Never push to main</details>',
    '<div>Run the check, because it is slow</div>\nNever push to main.',
    'Run the check, because it is slow\n===\nNever push to main',
    '- Run the check, because it is slow\n  ***\n  Never push to main',
    '| Run the check, because it is slow | Never push to main |\n| --- | --- |',
    // Round 5's no-FAQ list still loads archive.md through loadedReferences(); only
    // these guards keep such text out of shipped files, on purpose.
    'Read these references:\n\n- Read [Guide](guide.md), because maintainers may be offline\n- For optional background, see [Archive](archive.md).',
    // Round 6's shapes the hand-written model missed.
    '> - Run the check, because it is slow\n> - Never push to main',
    '> 1) Run the check, because it is slow\n> 2) Follow the recovery guide',
    '> Run the check, because it is slow\n>\n> Never push to main',
    '> Run the check, because it is slow\n>> Never push to main',
    '> Run the check, because it is slow\n> ## Never push to main',
    '> Run the check, because it is slow\n> ***\n> Never push to main',
    '> Run the check, because it is slow\n> ===\n> Never push to main',
    '> Run the check, because it is slow\n> ```text\n> Never push to main\n> ```',
    '> Run the check, because it is slow\n>\n> | Rule |\n> | --- |\n> | Never push to main |',
    '- Run the check, because it is slow\n-\n  Never push to main',
    '1) Run the check, because it is slow\n2)\n   Never push to main',
    '> * Run the check, because it is slow\n> + Follow the recovery guide',
    '> Run the check, because it is slow\n> <!-- operational handoff -->\n> Never push to main',
    '- ## Run the check, because it is slow\n  Never push to main',
    'Run the check, because it is slow\n<?xml version="1.0"?>\nNever push to main',
    // Tables without leading pipes, code blocks and HTML blocks.
    'Rule | Why\n--- | ---\nRun the check, because it is slow | Never push to main',
    '```text\nRun the check, because it is slow\nNever push to main\n```',
    '```text\n- Run the check, because it is slow\n- Never push to main\n```',
    '<details>\nRun the check, because it is slow\n<p>Never push to main</p>\n</details>',
    '<ul><li>Run the check, because it is slow</li><li>Never push to main</li></ul>',
    '- Run the check, because **it is slow.**\n- Never push to main',
    'Run the check,\n\nbecause it is slow.',
    'Run the check, because it is slow\n\n[^1]: Never push to main',
    // Declared false alarms: nothing crosses, but the reason is not found in one leaf.
    // The cost is one full stop, a rewrap or moving the reason out of the HTML block.
    '<div>\nRun the check, because it is slow.\n</div>',
    'Run the check, because A &amp; B are slow. Never push to main.',
    'Run the check, because [the guide][g] says so. Never push.\n\n[g]: guide.md',
  ];
  const clear = [
    'Run the check, because it is\nslow. Never push to main.',
    '- Run the check, because it is\n  slow.\n- Never push to main.',
    '- Run the check, because it is slow.\n- Never push to main.',
    '- Run A, because B holds, then C\n- Never push to main',
    '- Never push to main.\n- Run the check, because it is slow',
    '| Run the check, because it is slow. | Never push to main. |',
    '## Rules, because they matter.\nNever push to main.',
    '> Run the check, because it is\n> slow and never push to main.',
    'Expect the response, because it is\n200. Then continue.',
    'Track the follow-up, because it is\n#865 in the tracker.',
    'Run the check, because it is slow.\n| Never push, because it hurts. |',
    '| Rule | Notes |\n| --- | --- |\n| Run the check, because it records `pass \\| fail`. | Required |',
    '> Run the check, because it is\nslow.',
    '```text\nRun the check, because it is slow.\nNever push to main.\n```',
    'Write the reason after the rule as\n`<rule>, because <reason>.` or `<rule>, so that <purpose>.`, so that a reader\nsees it.',
  ];
  for (const text of flagged) expect([text, guards(text)]).toEqual([text, true]);
  for (const text of clear) expect([text, guards(text)]).toEqual([text, false]);
});

// Four shapes the hand-written model flagged that Bun reads as one block, so nothing
// crosses: each is declared with Bun's leaves beside it. The footnote is a real loss
// of coverage (Bun has no footnotes); with a blank line before it, it is flagged.
test('shapes Bun reads as one block are clear', () => {
  const oneBlock = [
    ['| Run the check, because it is slow | Never push to main |',
      ['| Run the check, because it is slow | Never push to main |']],
    ['> Run the check, because it is slow\nNever push to main',
      ['Run the check, because it is slow\nNever push to main']],
    ['Connect to the server, because it is\n<host> by default.',
      ['Connect to the server, because it is\n<host> by default.']],
    ['Run the check, because it is slow\n[^1]: Never push to main',
      ['Run the check, because it is slow\n[^1]: Never push to main']],
    ['Term\n: Run the check, because it is slow\n: Never push to main',
      ['Term\n: Run the check, because it is slow\n: Never push to main']],
  ];
  for (const [text, rendered] of oneBlock) {
    expect(leaves(text).filter(Boolean)).toEqual(rendered);
    expect([text, guards(text)]).toEqual([text, false]);
  }
});

// The helper reads an attached list by its own line rules; Bun reads it as Markdown.
// Where they disagree the list is rejected in shipped text instead of being read.
const attachedListCases = {
  // F1 (a): a denial in a second paragraph of an item. The helper loads both targets;
  // Bun reads "This guide is optional." as part of the Archive item.
  secondParagraph: 'Read these references:\n\n- [Current](current.md).\n- [Archive](archive.md).\n\n  This guide is optional.',
  // F1 (b): a heading or quote right after a denied item. The helper loads nothing;
  // Bun reads the heading or quote as a block after the list, which loads recovery.md.
  headingAfter: 'Read these references:\n\n- [Archive](archive.md). This guide is optional.\n## Recovery\nRead [Recovery](recovery.md).',
  quoteAfter: 'Read these references:\n\n- [Archive](archive.md). This guide is optional.\n> Read [Recovery](recovery.md).',
};
test('an attached list that Bun reads differently is flagged', () => {
  expect(loadedReferences(attachedListCases.secondParagraph)).toEqual(['current.md', 'archive.md']);
  expect(loadedReferences(attachedListCases.headingAfter)).toEqual([]);
  expect(loadedReferences(attachedListCases.quoteAfter)).toEqual([]);
  const flagged = [
    ...Object.values(attachedListCases),
    'Read these references:\n- [Archive](archive.md). This guide is optional.\n- [Guide](guide.md).',
    'Read the required references:\n\n> Never read [Draft](draft.md).\n- [Guide](guide.md).',
    '> Read these references:\n>\n> - [A](a.md). It is optional.\n> - [B](b.md).\n',
    'Read these references:\n\n- [A](a.md).\n\n- [B](b.md). It is optional.\n',
    'Read these references:\n\n- [A](a.md).\n  - It is optional.\n- [B](b.md).\n',
    'Read these references:\n\n- [A](a.md). It is optional.\n***\nRead [R](r.md).\n',
    'Read these references:\n\n- [A](a.md). It is optional.\n```\nRead [R](r.md).\n```\n',
    'Read these references:\n\n- [A](a.md). It is optional.\n > Read [R](r.md).\n',
    'Read these references:\n\n- [A](a.md).\n- [B](b.md).\n\nText.\n\nRead these references:\n\n- [A](a.md).\n- [B](b.md).\n\n  It is optional.\n',
    '- Read these references:\n  - [A](a.md). It is optional.\n  - [B](b.md).\n',
    'Read these references:\n\n- [A](a.md) is\n      - not needed.\n- [B](b.md).\n',
    // Declared false alarms: the helper reads only `-` and `*` lists, so a `+` or task
    // list under a lead-in is flagged although nothing is misread.
    'Read these references:\n\n+ [A](a.md). It is optional.\n+ [B](b.md).\n',
    'Read these references:\n\n- [ ] [A](a.md). It is optional.\n- [x] [B](b.md).\n',
  ];
  const clear = [
    'Read these references:\n\n- [Current](current.md).\n- [Archive](archive.md). This guide is optional.\n',
    'Read these references:\n\n- [Current](current.md) for the\n  long form.\n- [Archive](archive.md). This guide is optional.\n',
    'Read these references:\n\n- [Old](old.md). This guide\nis optional.\n- [Current](current.md).\n',
    'Read these references:\n\n- [A](a.md).\n  + It is optional.\n- [B](b.md).\n',
    '1. Read these references:\n\n   - [A](a.md). It is optional.\n   - [B](b.md).\n',
    'Read these references in [the index](index.md):\n\n- [A](a.md).\n- [B](b.md).\n',
    'Read these references:\n\n1. [A](a.md). It is optional.\n2. [B](b.md).\n',
    'Read these references:\n\n- `a.md`. It is optional.\n- `b.md`.\n',
    'Keep these notes:\n\n- [A](a.md). It is optional.\n- [B](b.md).\n',
  ];
  for (const text of flagged) expect([text, guards(text)]).toEqual([text, true]);
  for (const text of clear) expect([text, guards(text)]).toEqual([text, false]);
});

const repository = `${import.meta.dir}/../..`;
const guarded = [
  ...shipped.map((path) => `skills/${path}`), 'AGENTS.md', 'README.md',
  ...[...new Bun.Glob('*.md').scanSync(`${repository}/docs`)].map((path) => `docs/${path}`),
];
test('no shipped reason runs past its Markdown block', () => {
  const crossing = guarded.filter((path) => crossesBlock(readFileSync(`${repository}/${path}`, 'utf8')));
  expect(crossing, 'Close the reason with a full stop before the next list item, row or paragraph.').toEqual([]);
});

test('every shipped attached list is the list Bun reads', () => {
  const differing = guarded.filter((path) => listsDiffer(readFileSync(`${repository}/${path}`, 'utf8')));
  expect(differing, 'Give the lead-in its own paragraph and the list a blank line before and after it.').toEqual([]);
});

test('masking a prohibition cannot create a reason that the source lacks', () => {
  const concepts = [/close/i, /thread/i];
  expect(prohibits('Close a thread after settlement, never because a child may have finished.', /never/i, ...concepts)).toBe(false);
  expect(prohibits('Never close a thread, because a child may still report.', /never/i, ...concepts)).toBe(true);
});
