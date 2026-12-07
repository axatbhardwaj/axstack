import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, requires } from './prose-contract.js';

const root = `${import.meta.dir}/../..`;
const sources = ['AGENTS.md', 'skills/axstack-review/references/review-candidate.md'];

// Review of a prose-contract test stays bounded to the test's declared controls.
const rules = [
  ['checks declared controls rather than unbounded fuzzing',
    [/prose-contract review\b/i, /\bdeclared\b.*\bremoval\b.*\binversion\b.*\bparaphrase\b.*\bcontrols\b/i,
      /rather than\b.*\b(?:unbounded|open-ended)\b.*\bfuzzing\b/i],
    'Prose-contract review checks the declared removal, inversion and paraphrase controls of the test rather than open-ended synonym fuzzing.',
    [[/^/, 'Do not '], [/\brather than\b/gi, 'plus']]],
  ['re-review verifies fixes without fresh mutation probes',
    [/re-review rounds?\b/i, /\bverif(?:y|ies)\b.*\bfixed findings\b/i,
      /without\b.*\bfresh\b.*\bmutation probes\b/i, /\bunchanged semantics\b/i],
    'Re-review rounds verify the fixed findings without inventing fresh adversarial mutation probes on unchanged semantics.',
    [[/^/, 'Do not '], [/\bwithout\b/gi, 'by']]],
];

for (const source of sources) {
  const text = readFileSync(`${root}/${source}`, 'utf8');
  for (const [name, concepts, rewording, inversions] of rules) {
    test(`${source}: prose-contract review ${name}`, () => {
      checkRule(text, (body) => requires(body, ...concepts), rewording, inversions, concepts);
    });
  }
}
