import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, loadedReferences, prohibits, requires } from './prose-contract.js';

const read = (path) => readFileSync(`${import.meta.dir}/../../${path}`, 'utf8');
const compact = (text) => text.replace(/\s+/g, ' ');

test('Spec format loads outcome planning without adding an artifact', () => {
  const format = read('skills/axstack-spec/references/format.md');
  expect(loadedReferences(format)).toContain('../../axstack/references/independent-delivery.md');
  checkRule(compact(format), (text) => requires(text, /describe|state/i,
    /each outcome/i, /acceptance/i, /produced and consumed interfaces/i, /execution requirements/i),
  'In execution requirements, state each outcome with acceptance and produced and consumed interfaces.',
  [[/describe|state/i, 'omit']], [/each outcome/i, /acceptance/i, /produced and consumed interfaces/i]);
});

test('Tickets map carries scope, boundaries and milestone evidence into execution', () => {
  const tickets = read('skills/axstack-tickets/SKILL.md');
  const template = tickets.match(/## Template: capability to task map\s+```text\n([\s\S]*?)```/)?.[1] ?? '';
  // Template field contracts, not exact prompt bytes or a synthetic task planner.
  for (const field of [
    /outcome[^\n]*independently deliverable/i,
    /scope[^\n]*accepted boundar/i,
    /driver[^\n]*accepted or proposed/i,
    /writes[^\n]*resources[^\n]*boundar/i,
    /produces[^\n]*consumes[^\n]*(?:interfaces|artifacts)/i,
    /milestones[^\n]*acceptance state[^\n]*identity/i,
    /evidence[^\n]*invalidation[^\n]*receipt[^\n]*changes/i,
    /branch[^\n]*main[^\n]*integration[^\n]*reviewed[^\n]*code predecessor/i,
  ]) expect(template).toMatch(field);
});

test('Implement receipt binds the map to current execution evidence', () => {
  const implement = read('skills/axstack-implement/SKILL.md');
  const receipt = implement.match(/```text\n(Record:[\s\S]*?)```/)?.[1] ?? '';
  expect(receipt).toMatch(/Delivery map:[^\n]*record[^\n]*outcomes[^\n]*accepted scope drivers[^\n]*current milestone evidence[^\n]*held launches/i);
});

// Both sides of the Material-revision boundary for a producer milestone sync.
// Tests check the rule text only (R-REASON). Concepts are single terms, so
// each side is checked against independent rewordings.
const lifecycle = () => compact(read('skills/axstack-tickets/SKILL.md'));
const rule = (concepts) => (text) => requires(text, ...concepts);
const landed = /land(?:s|ed)\b/i;

test('Tickets: recording what a producer landed is ordinary execution while requirements are unchanged', () => {
  const base = [/(?:record|updat|writ)\w*/i, /producer/i, landed, /consumer/i, /ticket/i,
    /ordinary execution/i, /approved requirements?/i, /unchanged/i];
  // The spec's own "and not a Material revision" is a prohibition, so it is read with prohibits.
  const accepts = (text) => requires(text, ...base, /(?:rather than|instead of) an? Material revision/i)
    || prohibits(text, /not an? Material revision/i, ...base);
  const concepts = [...base, /(?:rather than|instead of|not) an? Material revision/i];
  for (const rewording of [
    'While approved requirements remain unchanged, recording what a producer landed in a consumer ticket is ordinary execution rather than a Material revision, because the ticket records what landed.',
    'While the approved requirements are unchanged, a consumer ticket update that records what a producer landed counts as ordinary execution instead of a Material revision, because the ticket only records what landed.',
    'Updating a consumer ticket with what a producer landed is ordinary execution and not a Material revision while approved requirements stay unchanged, because the ticket records what landed.',
    'Recording the interface a producer landed in the consumer ticket stays ordinary execution rather than a Material revision as long as approved requirements remain unchanged, so that the ticket records what landed.',
  ]) {
    checkRule(lifecycle(), accepts, rewording,
      [[/rather than|instead of|and not/i, 'and also'], [/unchanged/i, 'changed']], concepts);
  }
});

test('Tickets: a landed interface contradicting an approved requirement is a Material revision', () => {
  const concepts = [landed, /interface/i, /contradict/i, /approved requirement/i,
    /(?:is|counts as|becomes) an? Material revision/i];
  for (const rewording of [
    'Any landed interface that contradicts an approved requirement is a Material revision, because the approved scope must change.',
    'If an interface that landed contradicts an approved requirement, it counts as a Material revision, because the approved scope changes.',
    'A landed interface which contradicts an approved requirement becomes a Material revision, so that the approved scope is revised first.',
  ]) {
    checkRule(lifecycle(), rule(concepts), rewording,
      [[/Material revision/i, 'ordinary execution']], concepts);
  }
});
