import { expect } from 'bun:test';

// Declared instruction checks only; these do not prove live agent compliance.
// A rule may state its reason as "<rule>, because <reason>" or "<rule>, so that
// <purpose>". The reason ends at a comma, sentence end or Markdown block boundary.
// Drop link markup and find boundaries before normalising whitespace, so a wrap
// keeps its meaning. A marker in a link label starts a reason, because the label
// is then plain prose. A link belongs to the rule when its label starts there.
const link = /\[([^\]]+)\]\(([^)]+)\)/g;
const reason = /,\s+(?:because|so that)\s+((?:[^,.!?;]|[.!?;](?!\s))*)/gi;
// Most text holds no marker; testing for one first keeps the helpers fast.
const marker = /,\s+(?:because|so that)\s/i;
const spans = (text) => (marker.test(text)
  ? [...text.matchAll(reason)].map((match) => [match.index, match.index + match[0].length]) : []);
const inside = (held, at) => held.some(([start, end]) => at >= start && at < end);
const strip = (text) => (marker.test(text) ? text.replace(reason, '') : text);

const tableDivider = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?$/;
const pipes = (line) => [...line.matchAll(/(?<!\\)(?:\\\\)*\|/g)]
  .map(({ index, 0: match }) => index + match.length - 1);

// Find block boundaries in the source used by the prose checks. Keep a fence's
// contents together and treat lazy quote continuations as wraps.
function markdownBreaks(text) {
  const breaks = [];
  let quoteDepth = 0;
  let fence = '';
  let heading = false;
  let table = false;
  let ordered = false;
  let previous;
  for (const { 1: line, index: at } of text.matchAll(/([^\r\n]*)(?:\r\n|[\r\n]|$)/g)) {
    const quotes = /^[ \t]*(?:>[ \t]*)*/.exec(line)[0];
    const depth = quotes.split('>').length - 1;
    const body = line.slice(quotes.length);
    const item = /^(?:[-+*]|(\d{1,9})[.)])(?:[ \t]+|$)/.exec(body);
    const ordinal = item?.[1];
    const bullet = item && (!ordinal || Number(ordinal) === 1 || ordered || !previous?.content) ? item[0] : '';
    const content = body.slice(bullet.length).trimEnd();
    const opening = /^(`{3,})[^`]*$|^(~{3,})/.exec(content);
    const delimiter = opening?.[1] ?? opening?.[2] ?? '';
    const end = at + line.trimEnd().length;
    const separators = pipes(body);
    const cells = separators.map((pipe) => at + line.slice(0, quotes.length + pipe).trimEnd().length);
    const width = separators.length + 1 - Number(separators[0] === 0)
      - Number(separators.at(-1) === body.trimEnd().length - 1);
    if (fence) {
      if (delimiter.startsWith(fence) && content.slice(delimiter.length).trim() === '') {
        breaks.push(previous.end, end);
        fence = '';
      }
    } else {
      const nextHeading = /^#{1,6}(?:[ \t]|$)/.test(content);
      const divider = /^(?:=+|-+|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})$/.test(content);
      if (bullet || delimiter || heading || nextHeading || divider || !content || depth > quoteDepth) {
        if (previous) breaks.push(previous.end);
      }
      if (divider || !content) breaks.push(end);
      heading = nextHeading;
      fence = delimiter;
      if (!content || heading || divider || fence) ordered = false;
      if (bullet && content) ordered = Boolean(ordinal);
      if (!fence && cells.length && tableDivider.test(content)
        && previous?.cells.length && previous.width === width && depth === quoteDepth) {
        breaks.push(...previous.cells, previous.end, end);
        table = true;
      } else if (table && cells.length && !fence && !heading) {
        breaks.push(previous.end, ...cells, end);
      } else {
        table = false;
      }
    }
    if (depth || !content || heading || delimiter || bullet) quoteDepth = depth;
    previous = { end, cells, content, width };
  }
  return breaks.sort((a, b) => a - b);
}

function reasonBreaks(text) {
  if (!marker.test(text) || !/[\r\n]/.test(text)) return [];
  const breaks = markdownBreaks(text);
  const cuts = [];
  let next = 0;
  for (const { index, 0: match } of text.matchAll(reason)) {
    while (breaks[next] <= index) next++;
    const cut = breaks[next];
    if (cut < index + match.trimEnd().length) cuts.push({ at: cut });
  }
  return cuts;
}

// Clause ranges [start, end) of flattened text: split at sentence ends, then at
// "and never" outside a reason, so a reason is never promoted to a rule.
// sentences() and loadedReferences() share these ranges for directive matching.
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
  const projection = project(text);
  return projectedClauses(projection).map(([start, end]) => projection.flat.slice(start, end));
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

// Keep link and break offsets in the same flattened text used by every helper.
const project = (text) => {
  const links = [];
  let shift = 0;
  const linked = text.replace(link, (whole, label, target, at) => {
    links.push({ at: at - shift, target });
    shift += whole.length - label.length;
    return label;
  });
  const cuts = reasonBreaks(linked);
  const positions = cuts.length ? [...links, ...cuts].sort((a, b) => a.at - b.at) : links;
  let removed = 0;
  let next = 0;
  const flat = linked.replace(/\s+/g, (run, at) => {
    for (; next < positions.length && positions[next].at < at + run.length; next++) {
      const position = positions[next];
      position.at -= removed + Math.min(Math.max(position.at - at - 1, 0), run.length - 1);
    }
    removed += run.length - 1;
    return ' ';
  });
  for (; next < positions.length; next++) positions[next].at -= removed;
  let start = 0;
  const parts = cuts.map(({ at }) => {
    const part = [start, at];
    start = flat[at] === ' ' ? at + 1 : at;
    return part;
  });
  parts.push([start, flat.length]);
  return { flat, links, parts };
};

const projectedClauses = ({ flat, parts }) => parts.flatMap(([start, end]) =>
  clauseRanges(flat.slice(start, end)).map(([from, to]) => [start + from, start + to]));

export const ruleText = (text) => {
  const { flat, parts } = project(text);
  return parts.map(([start, end], index) => strip(flat.slice(start, end))
    + flat.slice(end, parts[index + 1]?.[0] ?? end)).join('');
};

export const reasonOf = (text) => {
  const { flat, parts } = project(text);
  return parts.flatMap(([start, end]) => [...flat.slice(start, end).matchAll(reason)]
    .map(([, why]) => why.replace(/[.!?;]\s*$/, '').trim()));
};

// Each clause of a paragraph, as sentences() returns it, with the targets of the
// links whose labels start in that clause outside every reason.
const referencesIn = (projection) => {
  const { flat, links } = projection;
  return projectedClauses(projection).map(([start, end]) => {
    const clause = flat.slice(start, end);
    const held = spans(clause);
    return { clause, links: links.filter(({ at }) => at >= start && at < end && !inside(held, at - start))
      .map(({ target }) => target) };
  });
};
export const referenceClauses = (paragraph) => referencesIn(project(paragraph));

// Preserve the linked target: a positive load/read directive owns the links in
// its own clause, rather than every link in a paragraph. A list attaches to the
// paragraph before it, as on main, when that paragraph's last clause is a read
// directive whose rule text ends in a colon and which holds no denied word, its
// reason included. So no list attaches that main would not attach, except after a
// lead-in whose link title holds ". ", where main splits the sentence inside the
// title. Attachment still adds every link in the next paragraph.
const directive = /\b(?:load(?:s|ed)?|read|consult|follow)\b/i;
export function loadedReferences(text) {
  const references = [];
  const paragraphs = text.split(/\n\s*\n/);
  for (let index = 0; index < paragraphs.length; index++) {
    const projection = project(paragraphs[index]);
    const clauses = referencesIn(projection);
    for (const { clause, links } of clauses) if (requires(clause, directive)) references.push(...links);
    // Keep the original paragraph projection for deciding whether a list attaches.
    const [start, end] = clauseRanges(projection.flat).at(-1);
    const last = projection.flat.slice(start, end);
    const list = paragraphs[index + 1] ?? '';
    if (!requires(last, directive) || denied.test(last) || !strip(last).endsWith(':') || !/^\s*[-*]\s+\[/m.test(list)) continue;
    for (const [, , target] of list.matchAll(link)) references.push(target);
  }
  return [...new Set(references)];
}
