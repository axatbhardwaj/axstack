import { expect } from 'bun:test';

// Declared instruction checks only; these do not prove live agent compliance.
// A rule may state its reason as "<rule>, because <reason>" or "<rule>, so that
// <purpose>"; the reason runs to the next comma or the end of its sentence and is
// never read as rule text. One boundary: every helper reads the flattened text that
// sentences() returns. Link markup is dropped first with the one link pattern below,
// then whitespace is normalised; reasons are found on that text by index, and
// nothing is written into the caller's text. Two judgement calls follow from it:
// a marker in a link label starts a reason, because the label is then plain prose;
// and a link that runs from rule text into a reason belongs to the rule when its
// label starts in rule text.
const link = /\[([^\]]+)\]\(([^)]+)\)/g;
const flatten = (text) => text.replace(link, '$1').replace(/\s+/g, ' ');
const reason = /,\s+(?:because|so that)\s+((?:[^,.!?;]|[.!?;](?!\s))*)/gi;
// Most text holds no marker; testing for one first keeps the helpers fast.
const marker = /,\s+(?:because|so that)\s/i;
const spans = (text) => (marker.test(text)
  ? [...text.matchAll(reason)].map((match) => [match.index, match.index + match[0].length]) : []);
const inside = (held, at) => held.some(([start, end]) => at >= start && at < end);
const strip = (text) => (marker.test(text) ? text.replace(reason, '') : text);
export const ruleText = (text) => strip(flatten(text));
export const reasonOf = (text) => {
  const plain = flatten(text);
  return marker.test(plain)
    ? [...plain.matchAll(reason)].map(([, why]) => why.replace(/[.!?;]\s*$/, '').trim()) : [];
};

// Split at "and never" only outside a reason, so a reason is never promoted to a rule.
const splitRule = (sentence) => {
  if (!marker.test(sentence)) return sentence.split(/\s+and (?=never\b)/i);
  const held = spans(sentence);
  const parts = [];
  let from = 0;
  for (const match of sentence.matchAll(/\s+and (?=never\b)/gi)) {
    if (inside(held, match.index)) continue;
    parts.push(sentence.slice(from, match.index));
    from = match.index + match[0].length;
  }
  parts.push(sentence.slice(from));
  return parts;
};
export const sentences = (text) => flatten(text).split(/[.!?;]\s+/).flatMap(splitRule);

// Rule text of each clause. Mutation checks re-read the same text many times, so
// results are memoised (bounded, keyed on the input text, read-only callers).
const ruleCache = new Map();
const rules = (text) => {
  let cached = ruleCache.get(text);
  if (cached === undefined) {
    cached = sentences(text).map(strip);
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
// A link belongs to the directive when its label starts outside every reason.
export function loadedReferences(text) {
  const references = [];
  const paragraphs = text.split(/\n\s*\n/);
  for (let index = 0; index < paragraphs.length; index++) {
    for (const sentence of paragraphs[index].replace(/\s+/g, ' ').split(/[.!?;]\s+/)) {
      if (!requires(sentence, /\b(?:load(?:s|ed)?|read|consult|follow)\b/i)) continue;
      const found = [];
      let dropped = 0;
      const plain = sentence.replace(link, (whole, label, target, at) => {
        found.push([at - dropped, target]);
        dropped += whole.length - label.length;
        return label;
      });
      const held = spans(plain);
      for (const [at, target] of found) if (!inside(held, at)) references.push(target);
      if (strip(plain).endsWith(':') && /^\s*[-*]\s+\[/m.test(paragraphs[index + 1] ?? '')) {
        for (const [, , target] of paragraphs[index + 1].matchAll(link)) references.push(target);
      }
    }
  }
  return [...new Set(references)];
}
