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

// Clause ranges [start, end) of flattened text: split at sentence ends, then at
// "and never" outside a reason, so a reason is never promoted to a rule.
// sentences() and loadedReferences() share it, so both read the same clauses.
const clauseRanges = (text) => {
  const ranges = [];
  let start = 0;
  for (const end of [...text.matchAll(/[.!?;]\s+/g), null]) {
    const stop = end ? end.index : text.length;
    const sentence = text.slice(start, stop);
    const held = spans(sentence);
    let from = 0;
    for (const match of sentence.matchAll(/\s+and (?=never\b)/gi)) {
      if (inside(held, match.index)) continue;
      ranges.push([start + from, start + match.index]);
      from = match.index + match[0].length;
    }
    ranges.push([start + from, stop]);
    if (end) start = end.index + end[0].length;
  }
  return ranges;
};
export const sentences = (text) => {
  const flat = flatten(text);
  return clauseRanges(flat).map(([start, end]) => flat.slice(start, end));
};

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

// Flatten exactly as flatten() does (links, then whitespace), keeping each link's
// raw target and the index where its label starts in the flattened text.
const project = (text) => {
  const links = [];
  let shift = 0;
  const linked = text.replace(link, (whole, label, target, at) => {
    links.push({ at: at - shift, target });
    shift += whole.length - label.length;
    return label;
  });
  let removed = 0;
  let next = 0;
  const flat = linked.replace(/\s+/g, (run, at) => {
    for (; next < links.length && links[next].at < at + run.length; next++) {
      links[next].at -= removed + Math.min(Math.max(links[next].at - at - 1, 0), run.length - 1);
    }
    removed += run.length - 1;
    return ' ';
  });
  for (; next < links.length; next++) links[next].at -= removed;
  return { flat, links };
};

// Each clause of a paragraph, as sentences() returns it, with the targets of the
// links whose labels start in that clause outside every reason.
export const referenceClauses = (paragraph) => {
  const { flat, links } = project(paragraph);
  return clauseRanges(flat).map(([start, end]) => {
    const clause = flat.slice(start, end);
    const held = spans(clause);
    return { clause, links: links.filter(({ at }) => at >= start && at < end && !inside(held, at - start))
      .map(({ target }) => target) };
  });
};

// Preserve the linked target: a positive load/read directive owns the links in
// its own clause, rather than every link in a paragraph. Only a paragraph's last
// clause can own the list that follows it, when that clause is positive and its
// rule text ends in a colon. That attached list is read once, item by item, so an
// item without a closing full stop cannot run into the next one; other lists are
// read as ordinary paragraphs. An attached item is skipped when the rule text of
// any of its clauses holds a denied word. That is deliberately conservative:
// `- [Guide](guide.md). Never skip this file.` is not loaded either, so a test that
// needs the reference fails loudly instead of passing wrongly.
const directive = /\b(?:load(?:s|ed)?|read|consult|follow)\b/i;
// Whether a paragraph's last clause is a positive read directive whose rule text ends
// in a colon, so the paragraph owns the list that follows it.
export const attaches = (paragraph) => {
  const last = referenceClauses(paragraph).at(-1).clause;
  return requires(last, directive) && strip(last).endsWith(':');
};

// Each attached list as [paragraph index, item strings], as loadedReferences() reads it.
const attachments = (paragraphs) => {
  const found = [];
  for (let index = 0; index < paragraphs.length; index++) {
    const list = paragraphs[index + 1] ?? '';
    if (!attaches(paragraphs[index]) || !/^\s*[-*]\s+\[/m.test(list)) continue;
    found.push([index, list.split(/\n(?=\s*[-*]\s)/)]);
    index++; // The attached list is read once, so skip it as a paragraph.
  }
  return found;
};

// The item strings of every attached list, in document order.
export const attachedLists = (text) => attachments(text.split(/\n\s*\n/)).map(([, items]) => items);

export function loadedReferences(text) {
  const references = [];
  const paragraphs = text.split(/\n\s*\n/);
  const attached = new Map(attachments(paragraphs));
  for (let index = 0; index < paragraphs.length; index++) {
    for (const { clause, links } of referenceClauses(paragraphs[index])) {
      if (requires(clause, directive)) references.push(...links);
    }
    if (!attached.has(index)) continue;
    for (const item of attached.get(index)) {
      const owned = referenceClauses(item);
      if (owned.some(({ clause }) => denied.test(strip(clause)))) continue;
      for (const { links } of owned) references.push(...links);
    }
    index++; // The attached list is read once, so skip it as a paragraph.
  }
  return [...new Set(references)];
}
