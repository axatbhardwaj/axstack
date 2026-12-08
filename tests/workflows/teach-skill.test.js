import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { checkRule, loadedReferences, prohibits, requires } from './prose-contract.js';

const root = `${import.meta.dir}/../..`;
const teachPath = `${root}/skills/axstack-teach/SKILL.md`;
const alignPath = `${root}/skills/axstack-align/SKILL.md`;
const routingPath = `${root}/skills/axstack/references/routing.md`;

const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '');

test('axstack-teach loads the vendored SOCRATIC-TUTOR reference and standing contracts', () => {
  const teach = read(teachPath);
  expect(loadedReferences(teach)).toContain('SOCRATIC-TUTOR.md');
  expect(loadedReferences(teach)).toContain('../axstack/references/contracts.md');
});

test('axstack-teach keeps one-off explain questions out of Socratic tutoring', () => {
  const teach = read(teachPath);
  const concepts = [/one-off/i, /explain/i, /Socratic|tutoring|quiz/i];
  checkRule(
    teach,
    (text) => prohibits(text, /\b(?:never|do not|don't)\b/i, ...concepts),
    'Never start a Socratic tutoring quiz for one-off explain questions.',
    [[/\b(?:never|do not|don't)\b/i, 'always']],
    concepts,
  );
});

test('axstack-teach layers adversarial review via axstack-explainer-review on top of tutoring', () => {
  const teach = read(teachPath);
  const concepts = [/adversarial/i, /axstack-explainer-review/i, /tutoring|visual|artifact|map/i];
  checkRule(
    teach,
    (text) => requires(text, ...concepts),
    'Require independent adversarial review via axstack-explainer-review for tutoring artifacts, skill maps and visuals.',
    [[/adversarial/i, 'informal'], [/axstack-explainer-review/i, 'self-check']],
    concepts,
  );
});

test('axstack-teach shows skill maps and visuals in T3 inline visuals when possible', () => {
  const teach = read(teachPath);
  const concepts = [/T3 inline visuals?|inline HTML/i, /when possible/i, /skill maps?|visual/i];
  checkRule(
    teach,
    (text) => requires(text, ...concepts),
    'Show skill maps and visual explanations in T3 inline visuals when possible.',
    [[/T3 inline visuals?|inline HTML/i, 'plain chat text']],
    concepts,
  );
});

test('axstack-teach credits the vendored socratic-tutor provenance and MIT license', () => {
  const teach = read(teachPath);
  expect(teach).toContain('[socratic-tutor](PROVENANCE.md)');
  expect(teach).toMatch(/socratic-tutor.*MIT/i);
});

test('axstack-align can load axstack-teach inline when a learning loop is needed', () => {
  const align = read(alignPath);
  expect(loadedReferences(align)).toContain('../axstack-teach/SKILL.md');
  const concepts = [/Teach|axstack-teach/i, /inline/i, /frontier|decision|concept/i];
  checkRule(
    align,
    (text) => requires(text, ...concepts),
    'When an unfamiliar concept blocks a frontier decision or the user asks to be taught, load Teach inline.',
    [[/Teach|axstack-teach/i, 'plain chat']],
    concepts,
  );
});

test('axstack-align never lets a teaching check substitute for a user scope decision', () => {
  const align = read(alignPath);
  const concepts = [/teaching|tutoring/i, /substitute|replace/i, /scope decision|user decision/i];
  checkRule(
    align,
    (text) => prohibits(text, /\b(?:never|do not|don't)\b/i, ...concepts),
    'Never let a teaching check substitute for a user scope decision.',
    [[/\b(?:never|do not|don't)\b/i, 'always']],
    concepts,
  );
});

test('routing lists axstack-teach as a direct route', () => {
  const routing = read(routingPath);
  const concepts = [/teach|tutor|quiz|drill/i, /axstack-teach/i];
  checkRule(
    routing,
    (text) => requires(text, ...concepts),
    'Teach, tutor, quiz, or drill a topic -> axstack-teach.',
    [[/axstack-teach/i, 'axstack-explain']],
    concepts,
  );
});
