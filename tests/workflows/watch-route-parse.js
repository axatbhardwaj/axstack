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
const atx = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const fenceOpen = /^( {0,3})(`{3,}|~{3,})(.*)$/;

// Line scan outside fenced code: genuine ATX headings and labelled fences.
function scan(markdown) {
  const headings = [];
  const blocks = [];
  let offset = 0;
  let fence = null;
  for (const line of markdown.split('\n')) {
    if (fence) {
      const close = line.match(/^( {0,3})(`{3,}|~{3,})[ \t]*$/);
      if (close && close[2][0] === fence.marker[0] && close[2].length >= fence.marker.length) {
        if (fence.block) Object.assign(fence.block, { closed: line === '```', end: offset + line.length });
        fence = null;
      } else if (fence.block) fence.block.lines.push(line);
    } else {
      const open = line.match(fenceOpen);
      if (open && !(open[2][0] === '`' && open[3].includes('`'))) {
        const labelled = open[3].trim().split(/\s/)[0] === LABEL;
        const block = labelled ? { start: offset, exact: line === `\`\`\`${LABEL}`, lines: [], closed: false } : null;
        if (block) blocks.push(block);
        fence = { marker: open[2], block };
      } else {
        const heading = line.match(atx);
        if (heading) headings.push({ level: heading[1].length, text: heading[2] ?? '', start: offset });
      }
    }
    offset += line.length + 1;
  }
  for (const block of blocks) block.body = block.lines.join('\n');
  return { headings, blocks };
}

// Bun passes inline HTML tags and comments through as raw heading text, after
// decoding entities and flattening Markdown emphasis, links and code spans.
// Compare the visible label: drop that markup and collapse whitespace.
const visible = (text) =>
  text
    .replace(/<!--[\s\S]*?-->|<\/?[A-Za-z][^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function rendered(markdown) {
  const headings = [];
  let blocks = 0;
  Bun.markdown.render(markdown, {
    heading: (children, meta) => {
      headings.push(`${meta.level} ${visible(children)}`);
      return '';
    },
    code: (_, meta) => {
      if (meta?.language === LABEL) blocks += 1;
      return '';
    },
  });
  return { headings, blocks };
}

// Unique genuine headings, with Feedback routing as the very next heading.
export function extractSection4(markdown) {
  const { headings } = scan(markdown);
  const fail = (evidence) => ({ ok: false, evidence });
  const at = (level, text) => headings.filter((h) => h.level === level && h.text === text);
  const [start, end] = [at(2, START.slice(3)), at(3, END.slice(4))];
  if (start.length !== 1 || end.length !== 1) return fail(`headings: ${start.length} start, ${end.length} end`);
  const next = headings[headings.indexOf(start[0]) + 1];
  if (next !== end[0]) return fail(`next heading after start: ${next ? next.text : 'none'}`);
  // Rendered copies count too: entity, emphasis or blockquote spellings.
  const view = rendered(markdown).headings;
  const [first, last] = [`2 ${START.slice(3)}`, `3 ${END.slice(4)}`];
  const copies = [first, last].map((heading) => view.filter((h) => h === heading).length);
  if (copies.some((count) => count !== 1) || view[view.indexOf(first) + 1] !== last) {
    return fail(`rendered headings: ${copies[0]} start, ${copies[1]} end`);
  }
  return { ok: true, start: start[0].start, end: end[0].start, section: markdown.slice(start[0].start, end[0].start) };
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
const strings = (value) =>
  typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(strings)
      : isObject(value)
        ? Object.entries(value).flatMap(([key, item]) => [key, ...strings(item)])
        : [];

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
  const section = extractSection4(markdown);
  term('headings', section.ok, section.evidence);

  const { blocks } = scan(markdown);
  const renderedBlocks = rendered(markdown).blocks;
  const block = blocks.length === 1 && blocks[0].closed && blocks[0].exact ? blocks[0] : null;
  const inside = Boolean(block && section.ok && block.start > section.start && block.end < section.end);
  term('block', inside && renderedBlocks === 1, `${blocks.length} scanned, ${renderedBlocks} rendered`);

  const fenceText = block ? markdown.slice(block.start, block.end) : null;
  term('layout', inside && section.section === `${BEFORE}${fenceText}${AFTER}`);
  const lead = inside ? markdown.slice(section.start, block.start).trimEnd().split('\n\n').at(-1) : '';
  term('directive', lead === DIRECTIVE && !lead.startsWith('Load and follow '), lead);

  let route = null;
  try {
    route = block ? parseWatchRoute(block.body) : null;
    term('json', route !== null, block ? '' : 'no single closed block');
  } catch (error) {
    term('json', false, error.message);
  }
  for (const [name, check] of Object.entries(schema)) term(name, isObject(route) && check(route));

  const links = [...lead.matchAll(/\]\(([^)\s]*)\)/g)].map((match) => match[1]);
  const reference = route?.modes?.authorized_maintenance?.reference;
  term(
    'reference',
    links.length === 1 && links[0] === reference && contained(skillDir, reference),
    `${links.join(', ')} -> ${reference}`,
  );

  const body = block?.body ?? '';
  const values = route === null ? [] : strings(route);
  term('hygiene_backslash', block !== null && !body.includes('\\'));
  term('hygiene_denied', block !== null && !denied.test(body));
  term('hygiene_forbidden', section.ok && !forbidden.test(section.section) && !forbidden.test(body));
  term('hygiene_links', block !== null && !body.includes(']('));
  term('hygiene_sentences', route !== null && !values.some((value) => /[.!?;]\s/.test(value)));

  return { ok: Object.values(terms).every((t) => t.status === 'pass'), terms, route };
}
