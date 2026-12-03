// Static checks for the structured Watch wake-route contract in
// skills/axstack-watch/SKILL.md section 4. The surrounding prose is an exempt
// exact-text safety contract (AGENTS.md exact-text exemption, user decision Q4=A).
// Declared checks only; they do not prove live agent compliance.
import { realpathSync, statSync } from 'node:fs';

export const START = '## 4. Route each wake';
export const END = '### Feedback routing';
export const LABEL = 'axstack-watch-route';
export const DIRECTIVE =
  'Route each wake by the contract below; for an authorized maintenance wake that could require a repair or public reply, read and follow [Repair and publication](references/repair-publication.md).';
export const BEFORE = `${START}\n\nFollow [Bounded recovery boundary](../axstack/references/t3-runtime.md#bounded-recovery-boundary)
for recovery continuations and waiting-turn records.\n\n${DIRECTIVE}\n\n`;
export const AFTER = `\n\nEvery user-facing update is actionable: name the current milestone, the next
wake or condition, and an ETA when the forge exposes one, such as CI median.
A healthy unchanged observation produces no user-facing message.\n\n`;

const denied = /\b(?:no|not|never|skip|avoid\w*|optional(?:ly)?|may)\b/i;
const forbidden = /state machine|programmatic gate|decision engine|daemon|transition|\bgate\b/i;
const OPEN = `\`\`\`${LABEL}\n`;
const CLOSE = `\n\`\`\`${AFTER}`;
const [startLabel, endLabel] = [START.slice(3), END.slice(4)];

// Ask Bun whether a single render text chunk is one raw inline-HTML token.
// Indenting continuation lines by 4 spaces stops stripped setext-heading lines
// (`- b`, `> b`, `# b`, a fence) from interrupting the probe paragraph, and
// requiring both an exact HTML echo and a 3-chunk render rejects multi-token
// input such as `<i>shown</i>`.
function isRawInlineChunk(text) {
  if (text.length < 3 || text[0] !== '<' || text.at(-1) !== '>') return false;
  const norm = text.replace(/\r\n?/g, '\n');
  const carrier = `Q${norm.replaceAll('\n', '\n    ')}Z`;
  if (Bun.markdown.html(carrier) !== `<p>Q${norm}Z</p>\n`) return false;
  const parts = [];
  Bun.markdown.render(carrier, {
    text(part) {
      parts.push(part);
      return '';
    },
  });
  return parts.length === 3 && parts[0] === 'Q' && parts[1] === norm && parts[2] === 'Z';
}

// Ask Bun whether a raw fence language renders as the route label: render hands
// over the raw token, while HTML decodes entities and backslash escapes. The
// space after the tilde fence keeps a leading '~' out of the fence opener, and
// tilde fences allow backticks in the info string.
const isRouteLanguage = (lang) =>
  typeof lang === 'string' &&
  lang.length > 0 &&
  !/[\r\n]/.test(lang) &&
  Bun.markdown.html(`~~~ ${lang}\n~~~\n`) === `<pre><code class="language-${LABEL}"></code></pre>\n`;

// Bun's CommonMark parse is the only classifier. One render pass records leaf
// blocks in document order, marks blockquote and list nesting, and keeps each
// text chunk so a heading's visible label comes from the same parse: Bun hands
// every inline-HTML token over as its own chunk, escaped '<' as a lone chunk
// and code-span text inside codespan. A raw <br> counts as a space.
function events(markdown) {
  const out = [];
  const chunks = [];
  const hrefs = [];
  const chunk = /\uE001(\d+)\uE001/g;
  const link = /\uE003(\d+)\uE004/g;
  const mark = (kind) => (children) => {
    for (const match of children.matchAll(chunk)) chunks[Number(match[1])].kind = kind;
    return children;
  };
  const visible = (children) =>
    children
      .replace(/\uE002|\uE003\d+\uE004/g, '')
      .replace(chunk, (_, index) => {
        const { text, kind } = chunks[Number(index)];
        if (kind === 'hidden') return '';
        if (kind !== 'literal' && isRawInlineChunk(text)) return /^<br(?=[\t\n\f\r />])/i.test(text) ? ' ' : '';
        return text;
      })
      .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
  const leaf = (kind) => (children, meta) => {
    out.push({
      kind,
      text: children
        .replace(chunk, (_, index) => chunks[Number(index)].text)
        .replace(/\uE002/g, '[')
        .replace(link, (_, index) => `](${hrefs[Number(index)]})`),
      label: kind === 'heading' ? visible(children) : undefined,
      level: meta?.level,
      language: meta?.language,
      links: [...children.matchAll(link)].map((match) => hrefs[Number(match[1])]),
      nested: false,
    });
    return `\0${out.length - 1}\0`;
  };
  const nest = (children) => {
    for (const match of children.matchAll(/\0(\d+)\0/g)) out[Number(match[1])].nested = true;
    return children;
  };
  Bun.markdown.render(markdown, {
    ...Object.fromEntries(['heading', 'paragraph', 'code', 'html', 'hr', 'table'].map((kind) => [kind, leaf(kind)])),
    text: (text) => {
      chunks.push({ text, kind: 'text' });
      return `\uE001${chunks.length - 1}\uE001`;
    },
    codespan: mark('literal'),
    image: mark('hidden'),
    // Link destinations stay out of the marker stream; markers carry an index.
    link: (children, meta) => {
      hrefs.push(String(meta?.href ?? ''));
      return `\uE002${children}\uE003${hrefs.length - 1}\uE004`;
    },
    blockquote: nest,
    list: nest,
    listItem: nest,
  });
  return out;
}

// Unique genuine boundary headings, with Feedback routing as the very next heading.
function boundaries(doc) {
  const headings = doc.filter((e) => e.kind === 'heading');
  const starts = headings.filter((h) => h.level === 2 && h.label === startLabel);
  const ends = headings.filter((h) => h.level === 3 && h.label === endLabel);
  if (starts.length !== 1 || ends.length !== 1) {
    return { ok: false, evidence: `headings: ${starts.length} start, ${ends.length} end` };
  }
  const next = headings[headings.indexOf(starts[0]) + 1];
  if (next !== ends[0]) return { ok: false, evidence: `next heading after start: ${next ? next.label : 'none'}` };
  if (starts[0].nested || ends[0].nested) return { ok: false, evidence: 'nested boundary heading' };
  return { ok: true, start: starts[0], end: ends[0] };
}

// Exact witness bytes bound to the parse: the located span must render alone
// as the same blocks the whole document parses at that position, between the
// genuine boundary headings, with the fence body equal to Bun's code text.
const SHAPE = ['heading', 'paragraph', 'paragraph', 'code', 'paragraph'];
// For parity only: Bun normalizes line endings, then expands tabs in leading
// indentation to tab stop 4, in the code event.
const indented = (body) =>
  body.replace(/^[ \t]+/gm, (lead) =>
    [...lead].reduce((out, c) => out + (c === ' ' ? ' ' : ' '.repeat(4 - (out.length % 4))), ''),
  );
function locate(markdown, doc, bounds) {
  const open = `${BEFORE}${OPEN}`;
  for (let at = markdown.indexOf(open); at >= 0; at = markdown.indexOf(open, at + 1)) {
    if (at > 0 && !'\n\r'.includes(markdown[at - 1])) continue;
    const stop = markdown.indexOf(CLOSE, at + open.length);
    if (stop < 0) return null;
    const end = stop + CLOSE.length;
    const body = markdown.slice(at + open.length, stop);
    const [head, alone, through] = [markdown.slice(0, at), markdown.slice(at, end), markdown.slice(0, end)].map(events);
    if (
      Bun.deepEquals(
        alone.map((e) => e.kind),
        SHAPE,
      ) &&
      alone[3].language === LABEL &&
      alone[3].text === indented(`${body}\n`.replace(/\r\n?/g, '\n')) &&
      Bun.deepEquals(through, [...head, ...alone]) &&
      Bun.deepEquals(doc.slice(head.length, through.length), alone) &&
      doc[head.length] === bounds.start &&
      doc[through.length] === bounds.end &&
      /^ {0,3}###[ \t]+Feedback routing(?:[ \t]+#+)?[ \t]*(?:\r\n?|\n|$)/.test(markdown.slice(end))
    ) {
      return { start: at, end, body, section: markdown.slice(at, end) };
    }
  }
  return null;
}

// Reserved marker characters fail closed before the render pass sees them.
function analyze(markdown) {
  if (/[\0\uE001-\uE004]/.test(markdown)) {
    return { doc: [], bounds: { ok: false, evidence: 'reserved marker characters in source' }, located: null };
  }
  const doc = events(markdown);
  const bounds = boundaries(doc);
  return { doc, bounds, located: bounds.ok ? locate(markdown, doc, bounds) : null };
}

// Section 4 from the genuine boundary headings; offsets only when the exact
// witness layout binds to the parse.
export function extractSection4(markdown) {
  const { bounds, located } = analyze(markdown);
  if (!bounds.ok) return { ok: false, evidence: bounds.evidence };
  return { ok: true, start: located?.start ?? null, end: located?.end ?? null, section: located?.section ?? null };
}

// Strict recursive-descent JSON parser: rejects duplicate decoded keys at
// every depth and any trailing content.
export function parseWatchRoute(jsonText) {
  let i = 0;
  const error = (message) => {
    throw new SyntaxError(`${message} at ${i}`);
  };
  const ws = () => {
    while (i < jsonText.length && ' \t\n\r'.includes(jsonText[i])) i += 1;
  };
  const expect = (literal) => {
    if (jsonText.slice(i, i + literal.length) !== literal) error(`expected ${literal}`);
    i += literal.length;
  };
  const closes = (c) => {
    ws();
    if (jsonText[i] !== c) return false;
    i += 1;
    return true;
  };
  const escapes = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
  const string = () => {
    expect('"');
    let out = '';
    for (;;) {
      const c = jsonText[i];
      if (c === undefined) error('unterminated string');
      i += 1;
      if (c === '"') return out;
      if (c < ' ') error('control character in string');
      if (c !== '\\') out += c;
      else if (jsonText[i] === 'u') {
        const hex = jsonText.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) error('bad unicode escape');
        out += String.fromCharCode(Number.parseInt(hex, 16));
        i += 5;
      } else if (Object.hasOwn(escapes, jsonText[i])) {
        out += escapes[jsonText[i]];
        i += 1;
      } else error('bad escape');
    }
  };
  const number = () => {
    const match = jsonText.slice(i).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (!match) error('bad value');
    i += match[0].length;
    return Number(match[0]);
  };
  const value = () => {
    ws();
    const c = jsonText[i];
    if (c === '{') return object();
    if (c === '[') return array();
    if (c === '"') return string();
    for (const [literal, result] of [
      ['true', true],
      ['false', false],
      ['null', null],
    ]) {
      if (jsonText.startsWith(literal, i)) {
        i += literal.length;
        return result;
      }
    }
    return number();
  };
  const object = () => {
    expect('{');
    const out = {};
    const keys = new Set();
    if (closes('}')) return out;
    for (;;) {
      ws();
      const key = string();
      if (keys.has(key)) error(`duplicate key ${JSON.stringify(key)}`);
      keys.add(key);
      ws();
      expect(':');
      Object.defineProperty(out, key, { value: value(), enumerable: true, writable: true, configurable: true });
      if (closes('}')) return out;
      expect(',');
    }
  };
  const array = () => {
    expect('[');
    const out = [];
    if (closes(']')) return out;
    for (;;) {
      out.push(value());
      if (closes(']')) return out;
      expect(',');
    }
  };
  const result = value();
  ws();
  if (i !== jsonText.length) error('trailing content');
  if (!Bun.deepEquals(result, JSON.parse(jsonText), true)) error('differs from JSON.parse');
  return result;
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const exactObject = (value, expected) =>
  isObject(value) &&
  Object.keys(value).length === Object.keys(expected).length &&
  Object.entries(expected).every(([key, want]) => Object.hasOwn(value, key) && value[key] === want);
const exactSet = (value, expected) =>
  Array.isArray(value) &&
  value.length === expected.length &&
  new Set(value).size === value.length &&
  expected.every((item) => value.includes(item));
// Iterative walk, so deeply nested parsed JSON cannot overflow the call
// stack: true at the first string value or object key holding a sentence break.
function hasMultiSentence(root) {
  const sentence = /[.!?;]\s/;
  const stack = [root];
  while (stack.length > 0) {
    const value = stack.pop();
    if (typeof value === 'string') {
      if (sentence.test(value)) return true;
    } else if (Array.isArray(value)) {
      for (const item of value) stack.push(item);
    } else if (isObject(value)) {
      for (const [key, item] of Object.entries(value)) {
        if (sentence.test(key)) return true;
        stack.push(item);
      }
    }
  }
  return false;
}

const readOnly = { outcome: 'read_only_report_and_stop', forge_mutations: 'none', public_replies: 'none' };
const schema = {
  version: (r) => r.version === 1,
  top_level_keys: (r) =>
    Object.keys(r).length === 6 &&
    [
      'version',
      'actor',
      'sequence',
      'events_granting_zero_repair_authority',
      'observations_authorizing_nothing',
      'modes',
    ].every((key) => Object.hasOwn(r, key)),
  actor: (r) =>
    exactObject(r.actor, {
      chat_run_wake: 'original_driver',
      reconcile_and_act: 'original_driver_alone',
      authority: 'recorded_authority_only',
    }),
  sequence: (r) =>
    Array.isArray(r.sequence) &&
    Bun.deepEquals(r.sequence, [
      'reread_remote_head_and_base',
      'reconcile_event_against_acknowledged_ids_and_recorded_mode',
      'apply_recorded_mode',
    ]),
  events_granting_zero_repair_authority: (r) =>
    exactSet(r.events_granting_zero_repair_authority, ['changed_head', 'ci_result', 'review_comment']),
  observations_authorizing_nothing: (r) => exactSet(r.observations_authorizing_nothing, ['stale', 'ambiguous']),
  modes: (r) =>
    isObject(r.modes) &&
    Object.keys(r.modes).length === 3 &&
    ['observation_only', 'peer', 'authorized_maintenance'].every((key) => Object.hasOwn(r.modes, key)),
  observation_only: (r) => exactObject(r.modes?.observation_only, readOnly),
  peer: (r) => exactObject(r.modes?.peer, readOnly),
  authorized_maintenance: (r) =>
    exactObject(r.modes?.authorized_maintenance, {
      outcome: 'follow_repair_and_publication',
      condition: 'repair_or_public_reply_possible',
      reference: 'references/repair-publication.md',
    }),
};

// The reference must resolve, through any symlinks, to a regular file
// physically inside the resolved skill directory.
function contained(skillDir, reference) {
  if (typeof reference !== 'string' || reference.startsWith('/')) return false;
  try {
    const root = realpathSync(skillDir);
    const target = realpathSync(`${skillDir}/${reference}`);
    return target.startsWith(`${root}/`) && statSync(target).isFile();
  } catch {
    return false;
  }
}

// Validate the full Watch SKILL.md text; every term reports pass or fail.
export function validateWatchRoute(markdown, skillDir) {
  const terms = {};
  const term = (name, passed, evidence = '') => {
    terms[name] = { status: passed ? 'pass' : 'fail', evidence };
  };
  const { doc, bounds, located } = analyze(markdown);
  term('headings', bounds.ok, bounds.evidence ?? '');

  const codes = doc.filter((e) => e.kind === 'code' && isRouteLanguage(e.language));
  const sole = codes.length === 1 ? codes[0] : null;
  const index = sole ? doc.indexOf(sole) : -1;
  const inside = bounds.ok && index > doc.indexOf(bounds.start) && index < doc.indexOf(bounds.end);
  term('block', Boolean(sole && !sole.nested && inside && located), `${codes.length} labelled code blocks`);
  term('layout', located !== null);

  const lead = sole && doc[index - 1]?.kind === 'paragraph' ? doc[index - 1] : null;
  const directive = lead && !lead.nested ? lead.text : '';
  term('directive', directive === DIRECTIVE && !directive.startsWith('Load and follow '), directive);

  const body = located ? located.body : sole ? sole.text.replace(/\n$/, '') : null;
  let route = null;
  try {
    route = body === null ? null : parseWatchRoute(body);
    term('json', route !== null, body === null ? 'no single route block' : '');
  } catch (error) {
    term('json', false, error.message);
  }
  for (const [name, check] of Object.entries(schema)) term(name, isObject(route) && check(route));

  const links = lead ? lead.links : [];
  const reference = route?.modes?.authorized_maintenance?.reference;
  term(
    'reference',
    links.length === 1 && links[0] === reference && contained(skillDir, reference),
    // Parsed values are untrusted: only a string reference enters the evidence.
    `${links.join(', ')} -> ${typeof reference === 'string' ? reference : 'missing or invalid reference'}`,
  );

  term('hygiene_backslash', body !== null && !body.includes('\\'));
  term('hygiene_denied', body !== null && !denied.test(body));
  term('hygiene_forbidden', located !== null && !forbidden.test(located.section));
  term('hygiene_links', body !== null && !body.includes(']('));
  term('hygiene_sentences', route !== null && !hasMultiSentence(route));

  return { ok: Object.values(terms).every((t) => t.status === 'pass'), terms, route };
}
