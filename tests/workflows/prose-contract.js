import { expect } from 'bun:test';

// Declared instruction checks only; these do not prove live agent compliance.
// A rule may state its reason as "<rule>, because <reason>" or "<rule>, so that
// <purpose>"; the reason ends at the next comma and is never read as rule text.
// Markdown link syntax is opaque to reason detection: a marker or comma inside a
// link's label, destination or title neither starts nor ends a reason. sentences()
// marks each stripped label with \uE000..\uE001 internally so the same rule holds.
const opaque = String.raw`\[[^\]]*\]\([^)]*\)|\uE000[^\uE001]*\uE001`;
const reason = new RegExp(`(${opaque})|,\\s+(?:because|so that)\\s+((?:${opaque}|[^,])*)`, 'gi');
// Most sentences hold no marker; testing for one first keeps the helpers fast.
const marker = /,\s+(?:because|so that)\s/i;
const reasons = (sentence) => (marker.test(sentence)
  ? [...sentence.matchAll(reason)].filter(([, link]) => link === undefined) : []);
export const ruleText = (sentence) => (marker.test(sentence)
  ? sentence.replace(reason, (_, link) => link ?? '') : sentence);
export const reasonOf = (sentence) => reasons(sentence)
  .map(([, , text]) => text.replace(/[.!?;]\s*$/, '').trim());

// Split at "and never" only in rule text, so a reason is never promoted to a rule.
const splitRule = (sentence) => {
  if (!marker.test(sentence)) return sentence.split(/\s+and (?=never\b)/i);
  const held = [];
  return sentence.replace(reason, (segment, link) => link ?? `\0${held.push(segment) - 1}\0`)
    .split(/\s+and (?=never\b)/i)
    .map((part) => part.replace(/\0(\d+)\0/g, (_, index) => held[index]));
};
const unmark = (text) => text.replace(/[\uE000\uE001]/g, '');
const marked = (text) => text
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '\uE000$1\uE001')
  .replace(/\s+/g, ' ')
  .split(/[.!?;]\s+/)
  .flatMap(splitRule);
export const sentences = (text) => marked(text).map(unmark);
// Rule text of each clause, read before link markup is dropped. Mutation checks
// re-read the same clauses many times, so results are memoised (bounded, read-only).
const ruleCache = new Map();
const rules = (text) => {
  let cached = ruleCache.get(text);
  if (cached === undefined) {
    cached = marked(text).map((clause) => unmark(ruleText(clause)));
    if (ruleCache.size >= 50000) ruleCache.clear();
    ruleCache.set(text, cached);
  }
  return cached;
};

export const denied = /\b(?:no|not|never|skip|avoid\w*|optional(?:ly)?|may)\b/i;
const pattern = (expression, global = false) => new RegExp(expression.source,
  expression.flags.replace(/[gy]/g, '') + (global ? 'g' : ''));
// Concepts start at a word boundary; explicit stems may still match inflections.
// This excludes "settled" inside "unsettled" and "expected" inside "unexpected".
const matches = (text, concept) => new RegExp(`(?<!\\w)(?:${concept.source})`,
  concept.flags.replace(/[gy]/g, '')).test(text);
export const requires = (text, ...concepts) => rules(text).some((sentence) =>
  !denied.test(sentence) && concepts.every((concept) => matches(sentence, concept)));

// A prohibition must state its negative concept explicitly. Mask only that
// expected phrase, then apply the denial guard to the rest of the rule text
// without parsing reasons again, so masking cannot create a reason.
export const prohibits = (text, prohibition, ...concepts) => rules(text).some((sentence) =>
  matches(sentence, prohibition) && concepts.every((concept) => matches(sentence, concept))
  && !denied.test(sentence.replace(pattern(prohibition, prohibition.global), '')));

// Mutate normalized clauses in memory, so wrapped Markdown and links cannot
// prevent substitution. Keep every sibling clause in each mutated document.
export function checkRule(text, accepts, rewording, inversions, concepts = []) {
  expect(accepts(text)).toBe(true);
  const clauses = sentences(text);
  const targets = clauses.filter(accepts);
  expect(targets.length).toBeGreaterThan(0);
  const substitute = (transform) => clauses.map((clause) =>
    targets.includes(clause) ? transform(clause) : clause).join('. ');
  expect(accepts(substitute(() => ''))).toBe(false);
  for (const concept of concepts) {
    const occurrences = pattern(concept, true);
    expect(accepts(substitute((target) => target.replace(occurrences, '')))).toBe(false);
  }
  expect(accepts(substitute(() => rewording))).toBe(true);
  for (const [direction, inversion] of inversions) {
    const invert = (target) => {
      const mutated = target.replace(pattern(direction, true), inversion);
      expect(mutated).not.toBe(target);
      return mutated;
    };
    expect(accepts(substitute(invert))).toBe(false);
    expect(accepts(substitute(() => invert(rewording)))).toBe(false);
  }
}

// Preserve the linked target: a positive load/read directive owns its links,
// including a list introduced by a colon, rather than every link in a paragraph.
export function loadedReferences(text) {
  const references = [];
  const paragraphs = text.split(/\n\s*\n/);
  for (let index = 0; index < paragraphs.length; index++) {
    for (const sentence of paragraphs[index].replace(/\s+/g, ' ').split(/[.!?;]\s+/)) {
      if (!requires(sentence, /\b(?:load(?:s|ed)?|read|consult|follow)\b/i)) continue;
      let links = ruleText(sentence);
      if (links.endsWith(':') && /^\s*[-*]\s+\[/m.test(paragraphs[index + 1] ?? '')) {
        links += paragraphs[index + 1];
      }
      for (const [, link] of links.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) references.push(link);
    }
  }
  return [...new Set(references)];
}
