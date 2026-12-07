import { test } from 'bun:test';
import { checkRule, prohibits, requires } from './prose-contract.js';
import { readSkillFile } from './skill-source.js';

const root = `${import.meta.dir}/../..`;
const read = (path) => readSkillFile(`${root}/skills/axstack/references/${path}`, 'utf8');
const section = (text, heading) => text.split(`## ${heading}`)[1]?.split('\n## ')[0] ?? '';
const mode = () => section(read('test-value.md'), 'Delete-only purge mode');

// [name, prohibition or null, concepts, rewording, inversions]
const rules = [
  ['explicit authorization', null, [/explicitly/i, /authoriz/i, /delete-only/i, /purge/i],
    'Use it only for an explicitly authorized delete-only purge.', [[/explicitly/i, 'implicitly']]],
  ['delete low-value tests', null, [/delete/i, /low-value tests?/i],
    'Delete low-value tests.', [[/delete/i, 'rewrite']]],
  ['never rewrite', /never/i, [/rewrite/i, /tests?/i],
    'Never rewrite a test to keep it.', [[/never/i, 'freely']]],
  ['explicit targets', null,
    [/snapshots?/i, /renders without crashing/i, /copy/i, /class-name/i, /was it called/i,
      /over-mocked/i, /trivial code/i, /duplicates?/i, /same path/i],
    'Target snapshots, renders without crashing, copy and class-name checks, was it called assertions, over-mocked tests, tests of trivial code and duplicates of the same path.',
    []],
  ['name the bug each remaining test catches', null,
    [/every remaining test/i, /name/i, /specific bug or regression/i, /catches/i],
    'For every remaining test, name the specific bug or regression it catches.', [[/every/i, 'one']]],
  ['delete unnamed tests', null, [/delete/i, /cannot name/i, /bug|regression/i],
    'Delete any test whose caught bug you cannot name.', [[/delete/i, 'retain']]],
  ['safety floor', /never/i,
    [/delete/i, /authorization/i, /privacy|PII/i, /migrations?/i, /concurrency/i,
      /wire|contract/i, /persistence/i, /idempoten/i],
    'Never delete authorization, privacy, migration, concurrency, wire contract, persistence or idempotency tests.',
    [[/never/i, 'freely']]],
  ['receipt', null, [/receipt/i, /exact/i, /test count/i, /runtime/i, /before/i, /after/i],
    'Report a receipt with the exact test count and runtime before and after.', [[/exact/i, 'approximate']]],
];

for (const [name, prohibition, concepts, rewording, inversions] of rules) {
  test(`delete-only purge: ${name}`, () => {
    const accepts = prohibition
      ? (text) => prohibits(text, prohibition, ...concepts)
      : (text) => requires(text, ...concepts);
    checkRule(mode(), accepts, rewording, inversions, concepts);
  });
}

test('delete-only purge: campaign applies the mode and its receipt', () => {
  const campaign = read('test-audit-campaign.md');
  checkRule(campaign, (text) => requires(text, /delete-only purge/i, /mode/i, /safety floor/i),
    'A delete-only purge applies the mode and its safety floor.', [[/safety floor/i, 'quota']],
    [/delete-only purge/i, /safety floor/i]);
  checkRule(campaign, (text) => requires(text, /exact/i, /test count/i, /runtime/i, /before/i, /after/i),
    'Report exact test count and runtime before and after.', [[/exact/i, 'rough']],
    [/exact/i, /runtime/i]);
});
