import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, requires, sentences } from './prose-contract.js';

const root = import.meta.dir.slice(0, -'/tests/workflows'.length);
const readJson = (path) => JSON.parse(readFileSync(`${root}/${path}`, 'utf8'));
test('presets: no preset ships the retired X research or Grok candidate seat', () => {
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    const { roles } = readJson(`profiles/presets/${preset}.json`);
    for (const id of ['axstack-research-x', 'axstack-arena-candidate-grok']) {
      expect(roles.find((role) => role.id === id), `${preset}: ${id}`).toBeUndefined();
    }
  }
});

test('presets: X posts use the web readers, not a retired Grok route', () => {
  const research = readFileSync(`${root}/skills/axstack-research/SKILL.md`, 'utf8');
  expect(research).not.toMatch(/axstack-research-x|\bGrok\b/i);
  expect(research.replace(/\s+/g, ' ')).toMatch(/answer-changing X post[^.]*web readers open the original[^.]*URL and date/i);
});

test('presets: research sizes dispatch and readers to claims', () => {
  const research = readFileSync(`${root}/skills/axstack-research/SKILL.md`, 'utf8');
  const fanout = research.split(/2\. \*\*[^\n]+\*\*/)[1]?.split(/3\. \*\*/)[0];
  expect(fanout).toBeDefined();
  const text = sentences(fanout).join('. ');
  const rules = [
    {
      concepts: [/single factual lookup/i, /(?:stays?|remains?) in (?:the current )?chat/i],
      rewording: 'A single factual lookup remains in the current chat.',
      inversions: [[/stays?|remains?/i, 'dispatches']],
    },
    {
      concepts: [/dispatch/i, /delegate_task/, /only/i, /branches/i, /source class/i,
        /execution/i, /needed|needs?|requires?/i, /open/i, /answer-changing claim/i],
      rewording: 'Dispatch via T3 delegate_task only the branches whose source class (including execution) an open answer-changing claim requires.',
      inversions: [[/only/i, 'all'], [/open/i, 'settled']],
    },
    {
      concepts: [/(?:each|every) needed (?:source )?class/i, /(?:starts?|begins?) with (?:its|the|one) base seat/i,
        /adds? (?:readers|seats)/i, /only under/i, /Research and Scout readers/i, /(?:one|single) cited reading/i],
      rewording: ['Each needed class starts with its base seat and adds readers only under Research and Scout readers, because most claims settle on one cited reading.',
        'Every needed source class begins with one base seat and adds seats only under the Research and Scout readers rule, because a single cited reading settles most claims.'],
      inversions: [[/only under/i, 'regardless of'], [/(?:starts?|begins?) with (?:its|the|one) base seat/i, 'starts with every seat']],
    },
    {
      concepts: [/dispatch execution/i, /when/i, /claim/i, /depends? on|requires?/i, /runtime behavior/i],
      rewording: 'Dispatch execution when a claim requires runtime behavior evidence.',
      inversions: [[/when/i, 'unless']],
    },
    {
      concepts: [/requirements/i, /only when|only if/i, /scope/i, /unclear|ambiguous/i],
      rewording: 'Dispatch requirements only if scope is ambiguous.',
      inversions: [[/only when|only if/i, 'even if'], [/unclear|ambiguous/i, 'clear']],
    },
    {
      concepts: [/record/i, /each|every/i, /skipped branch/i, /not needed \(<reason>\)/i],
      rewording: 'Record every skipped branch as `not needed (<reason>)`.',
      inversions: [[/record/i, 'Do not record']],
    },
  ];
  for (const { concepts, rewording, inversions } of rules) {
    // Mask the required absence label so its "not" is not read as a negated directive.
    const accepts = (text) => sentences(text).some((sentence) =>
      concepts.every((concept) => concept.test(sentence))
      && requires(sentence.replace(/not needed \(<reason>\)/gi, 'absence label'), /^/));
    for (const variant of [rewording].flat()) checkRule(text, accepts, variant, inversions, concepts);
  }
  for (const pair of [
    [/code/i, /code-sol/i],
    [/`axstack-explore-execution`/, /`axstack-explore-execution-sol`/],
  ]) expect(requires(fanout, ...pair, /second seat/i)).toBe(true);
});

test('presets: research keeps web routing, citations and failure fencing', () => {
  const research = readFileSync(`${root}/skills/axstack-research/SKILL.md`, 'utf8');
  expect(research).toContain('`axstack-research-web`');
  expect(research).toMatch(/URL (?:\+|and) access date per claim/i);
  expect(research).toMatch(/re-open sources and never trust a search\s+summary/i);
  expect(research).toMatch(/reconciles agreements\/disagreements per claim/i);
  expect(research).toMatch(/unconfigured branch[^.]*intentionally absent/i);
  expect(research).toMatch(/configured\s+optional branch that malfunctions[^.]*is fenced, recorded `absent \(<reason>\)`/i);
  expect(research).toMatch(/without relay or substitution/i);

  const mixed = readJson('profiles/presets/mixed.json').roles;
  expect(mixed.find(({ id }) => id === 'axstack-checker')).toMatchObject({
    provider: 'claude', modelClass: 'sonnet', thinkingOptionId: 'low',
  });
});
for (const path of ['docs/installation.md', 'docs/workflows.md']) {
  test(`mixed checker documentation keeps configured Sonnet low: ${path}`, () => {
    const text = readFileSync(`${root}/${path}`, 'utf8').replace(/\s+/g, ' ');
    const concepts = [/mixed checker/i, /Claude/i, /Sonnet class/i, /low effort/i, /saved capabilities/i];
    checkRule(text, (source) => requires(source, ...concepts),
      'From saved capabilities, resolve the mixed checker with the Claude Sonnet class at low effort.',
      [[/low effort/i, 'high effort']], concepts);
  });
}
