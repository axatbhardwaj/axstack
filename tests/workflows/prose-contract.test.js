import { expect, test } from 'bun:test';
import { loadedReferences, prohibits, reasonOf, referenceClauses, requires, ruleText, sentences } from './prose-contract.js';

const runCheck = (text) => requires(text, /run/i, /check/i);
const neverPush = (text) => prohibits(text, /never push/i, /main/i);

for (const why of ['it may fail', 'it is slow']) {
  test(`a list item's open reason ends before the next item (${why})`, () => {
    const text = `Follow these steps:\n\n- Run the check, because ${why}\n- Never push to main`;
    expect(runCheck(text)).toBe(true);
    expect(neverPush(text)).toBe(true);
    expect(reasonOf(text)).toEqual([why]);
  });
}

test.each([
  ['blank line', 'Run the check, so that results stay current\n\nNever push to main'],
  ['heading start', 'Run the check, so that results stay current\n## Never push to main'],
  ['heading end', '## Run the check, so that results stay current\nNever push to main'],
  ['Setext heading', 'Run the check, so that results stay current\n---\nNever push to main'],
  ['quote start', 'Run the check, so that results stay current\n> Never push to main'],
  ['quoted paragraph', '> Run the check, so that results stay current\n>\n> Never push to main'],
  ['quoted ordered item', '> 1. Run the check, so that results stay current\n> 2. Never push to main'],
  ['table cell', 'Rule | Limit\n--- | ---\nRun the check, so that results stay current | Never push to main'],
  ['table row', '| Rule |\n| --- |\n| Run the check, so that results stay current |\n| Never push to main |'],
  ['opening fence', 'Run the check, so that results stay current\n```text\nNever push to main\n```'],
  ['closing fence', '~~~text\nRun the check, so that results stay current\n~~~\nNever push to main'],
])('an open reason ends at a Markdown %s', (_boundary, text) => {
  expect(runCheck(text)).toBe(true);
  expect(neverPush(text)).toBe(true);
  expect(reasonOf(text)).toEqual(['results stay current']);
  expect(ruleText(text)).toContain('Never push to main');
});

test('ordinary wraps stay within their clause and reason', () => {
  const text = '- Run the\n  check, because it may\n  fail with mode A | B';
  expect(runCheck(text)).toBe(true);
  expect(reasonOf(text)).toEqual(['it may fail with mode A | B']);
  expect(reasonOf('Run the check, because it records pass | fail\n---')).toEqual(['it records pass | fail']);
  expect(reasonOf('Expect the response, because it is\n200. Then continue.')).toEqual(['it is 200']);
  expect(reasonOf('> Run the check, because it is slow\nand never push to main')).toEqual([
    'it is slow and never push to main',
  ]);
  expect(reasonOf('```text\nRun the check, because it may\n- fail in fixtures\n```')).toEqual([
    'it may - fail in fixtures',
  ]);
});

test('reason-free and already terminated clauses keep their flattened shape', () => {
  expect(sentences('Run the check\n\n- Never push to main')).toEqual(['Run the check - Never push to main']);
  expect(sentences('Run the check, because it is slow.\n- Never push to main')).toEqual([
    'Run the check, because it is slow', '- Never push to main',
  ]);
  expect(sentences('Run the check, because it is slow, then record results\n- Never push to main')).toEqual([
    'Run the check, because it is slow, then record results - Never push to main',
  ]);
});

test('links in a later directive retain their offsets', () => {
  const list = '- Read [Setup](setup.md), because [it may help](why.md)\n- Read [Limits](limits.md)';
  expect(referenceClauses(list)).toEqual([
    { clause: '- Read Setup, because it may help', links: ['setup.md'] },
    { clause: '- Read Limits', links: ['limits.md'] },
  ]);
  expect(loadedReferences(list)).toEqual(['setup.md', 'limits.md']);
});

test('an attached list is read whole and a split lead-in cannot attach another list', () => {
  const list = '- [Setup](setup.md), because [it may help](why.md)\n- Never read [Limits](limits.md)';
  expect(loadedReferences(`Read these:\n\n${list}`)).toEqual(['setup.md', 'why.md', 'limits.md']);
  expect(loadedReferences(`Record evidence, because it may help\n## Read these:\n\n${list}`)).toEqual([]);
});
