// Read-only decision card: batch owner holds into one numbered card per owner.
import { readFileSync } from 'node:fs';
import { OWNER_HOLD_CODES } from './fleet.js';

const help = `Usage:
  bun skills/axstack/scripts/decision-card.js batch --input FILE|- [--json]

batch groups owner holds into one numbered card per owner, the Recommended option first with its
downside. Only owner hold codes consent, credential and irreversible reach a card (fleet.js's
exported OWNER_HOLD_CODES); every other code is listed as automatable and never carded.

Flags:
  --input FILE|-  JSON input file, or - for stdin
  --json          print {schemaVersion:1, tool, mode, terms, grantsAuthority:false, cards, automatable, deferred}

Input (one JSON object; unknown keys at any level are invalid input):
  holds: [{runId, threadLink, code, owner, action, options: [{label, recommended, downside}],
           independentWorkOpen}]
  runId, threadLink, owner, action  single-line text
  Single-line text has a visible character (not only spaces, zero-width, format or default-ignorable
  characters such as variation selectors), no control characters (C0 or C1, including U+0085) and
  no U+2028 or U+2029.
  code                              single-line text and one token without spaces or colons
                                    (as in hold=<code>:<owner>)
  options                           array of objects with no keys besides label, recommended and downside
                                    (their values are checked by the options term)
  independentWorkOpen               boolean

Output:
  cards        [{owner, items: [{number, runId, threadLink, code, owner, action, options}]}], owners and
               items in input order, each item's options with the Recommended option first
  automatable  holds whose code is not an owner code, in input order
  deferred     owner holds of a run where any hold reports independentWorkOpen true; they wait
               until that run's independent work ends
Duplicates by (action, runId) collapse to their first occurrence; independentWorkOpen is combined per run.
Conflicting duplicates are withheld from cards, automatable and deferred alike, because their code may
be an owner code; automatable and owner are then unknown.

Terms, in order (state pass|fail|unknown|n/a):
  duplicates   pass with "<n> collapsed" or "none"; unknown when duplicates differ in code, owner,
               threadLink or options, options compared with sorted keys
               (evidence "<runId> hold <n>", n counted from 1 in input order)
  options      n/a with no owner hold to card; pass when each carded hold has exactly one option with
               recommended true, every recommended is boolean, and every label and downside is
               single-line text;
               otherwise unknown (evidence "<runId> hold <n>")
  Any unknown term leaves cards null, so no partial card is posted.
  automatable  pass with none; fail when any hold is automatable (the caller returns it to its run);
               unknown when a conflicting duplicate is withheld
  owner        pass with no card; fail when a card waits for its owner; unknown when a conflicting
               duplicate is withheld

Freshness: no time window. The caller supplies a current snapshot; no times are compared.
Side effects: none. Reads only --input (or stdin); writes stdout and stderr only; no network.
Exit codes: 0 when every term passes or is n/a, 1 for invalid input or usage, 2 for any fail or unknown
  (a card or an automatable hold needs an agent).
Output never grants authority; grantsAuthority is always false.`;

export { OWNER_HOLD_CODES };
const HOLD_KEYS = ['runId', 'threadLink', 'code', 'owner', 'action', 'options', 'independentWorkOpen'];
const OPTION_KEYS = ['label', 'recommended', 'downside'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Single-line visible text: at least one character that is not a space, separator, format or
// default-ignorable character (variation selectors and fillers render as nothing),
// no control characters (\p{Cc} covers CR, LF, ESC, NUL and U+0085) and no line or paragraph
// separators, so that no card line can be blank, forged or hidden.
const line = (v) =>
  typeof v === 'string' &&
  /[^\s\p{Z}\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(v) &&
  !/[\p{Cc}\u2028\u2029]/u.test(v);
const term = (name, state, evidence) => ({ term: name, state, evidence });

function options(args) {
  const values = Object.create(null);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag !== '--input' && flag !== '--json') throw Error(`unexpected ${flag}`);
    if (flag.slice(2) in values) throw Error(`duplicate ${flag}`);
    if (flag === '--json') values.json = true;
    else if (line(args[i + 1]) && !args[i + 1].startsWith('--')) values.input = args[++i];
    else throw Error(`invalid ${flag}`);
  }
  if (!('input' in values)) throw Error('missing --input');
  return values;
}

function validHold(h) {
  return (
    isObj(h) &&
    Object.keys(h).every((key) => HOLD_KEYS.includes(key)) &&
    ['runId', 'threadLink', 'owner', 'action'].every((key) => line(h[key])) &&
    line(h.code) &&
    /^[^\s:]+$/.test(h.code) &&
    Array.isArray(h.options) &&
    h.options.every((o) => isObj(o) && Object.keys(o).every((key) => OPTION_KEYS.includes(key))) &&
    typeof h.independentWorkOpen === 'boolean'
  );
}

function readInput(path) {
  let data;
  try {
    data = JSON.parse(readFileSync(path === '-' ? 0 : path, 'utf8'));
  } catch {
    throw Error('input is not readable JSON');
  }
  if (!isObj(data) || !Array.isArray(data.holds) || Object.keys(data).length !== 1) {
    throw Error('input must be {holds: [...]}');
  }
  const bad = data.holds.findIndex((h) => !validHold(h));
  if (bad >= 0) throw Error(`invalid hold ${bad + 1}`);
  return data.holds;
}

const brief = ({ runId, threadLink, code, owner, action }) => ({ runId, threadLink, code, owner, action });
const complete = (opts) =>
  opts.filter((o) => o.recommended === true).length === 1 &&
  opts.every((o) => typeof o.recommended === 'boolean' && line(o.label) && line(o.downside));
// Options compare with sorted keys, so that key order in the input never reads as a conflict.
const sorted = (o) => Object.fromEntries(Object.keys(o).sort().map((key) => [key, o[key]]));
const sameHold = (h) => JSON.stringify([h.code, h.owner, h.threadLink, h.options.map(sorted)]);
const where = (h) => `${h.runId} hold ${h.index}`;
const ordered = (opts) => [...opts.filter((o) => o.recommended === true), ...opts.filter((o) => o.recommended !== true)];

// Pure: returns {terms, cards, automatable, deferred}; cards is null when any term is unknown.
export function batch(holds) {
  const unique = new Map();
  const conflicts = [];
  const withheld = new Set();
  holds.forEach((h, i) => {
    const key = JSON.stringify([h.runId, h.action]);
    const first = unique.get(key);
    if (!first) unique.set(key, { ...h, index: i + 1 });
    else if (sameHold(first) !== sameHold(h)) {
      conflicts.push(where({ ...h, index: i + 1 }));
      withheld.add(key);
    }
  });
  const collapsed = holds.length - unique.size;
  const kept = [...unique].filter(([key]) => !withheld.has(key)).map(([, h]) => h);
  const hidden = (name) => term(name, 'unknown', `${withheld.size} conflicting duplicate(s) withheld`);
  const openRuns = new Set(holds.filter((h) => h.independentWorkOpen).map((h) => h.runId));
  const automatable = kept.filter((h) => !OWNER_HOLD_CODES.includes(h.code));
  const owned = kept.filter((h) => OWNER_HOLD_CODES.includes(h.code));
  const deferred = owned.filter((h) => openRuns.has(h.runId));
  const ready = owned.filter((h) => !openRuns.has(h.runId));
  const incomplete = ready.filter((h) => !complete(h.options)).map(where);
  const byOwner = new Map();
  for (const h of ready) {
    const items = byOwner.get(h.owner) ?? [];
    items.push({ number: items.length + 1, ...brief(h), options: ordered(h.options) });
    byOwner.set(h.owner, items);
  }
  const terms = [
    conflicts.length
      ? term('duplicates', 'unknown', conflicts.join(', '))
      : term('duplicates', 'pass', collapsed ? `${collapsed} collapsed` : 'none'),
    !ready.length
      ? term('options', 'n/a', 'none')
      : incomplete.length
        ? term('options', 'unknown', incomplete.join(', '))
        : term('options', 'pass', `${ready.length} carded hold(s) complete`),
    withheld.size
      ? hidden('automatable')
      : automatable.length
        ? term('automatable', 'fail', `${automatable.length} automatable hold(s) return to their run`)
        : term('automatable', 'pass', 'none'),
    withheld.size
      ? hidden('owner')
      : ready.length
        ? term('owner', 'fail', `${ready.length} owner hold(s) for ${byOwner.size} owner(s)`)
        : term('owner', 'pass', `no card; ${deferred.length} deferred`),
  ];
  const known = terms.every((t) => t.state !== 'unknown');
  const cards = known ? [...byOwner].map(([owner, items]) => ({ owner, items })) : null;
  return { terms, cards, automatable: automatable.map(brief), deferred: deferred.map(brief) };
}

function text(result) {
  const lines = [];
  for (const card of result.cards ?? []) {
    lines.push(`Decision card for ${card.owner}`);
    for (const item of card.items) {
      lines.push(`${item.number}. ${item.action} [${item.code}, ${item.runId}, ${item.threadLink}]`);
      item.options.forEach((o, i) => {
        const mark = o.recommended === true ? ' (Recommended)' : '';
        lines.push(`   ${String.fromCharCode(97 + i)}. ${o.label}${mark}. Downside: ${o.downside}`);
      });
    }
  }
  for (const h of result.automatable) lines.push(`automatable ${h.code}:${h.owner} ${h.runId}: ${h.action}`);
  for (const h of result.deferred) lines.push(`deferred ${h.code}:${h.owner} ${h.runId}: ${h.action}`);
  for (const t of result.terms) if (t.state === 'unknown') lines.push(`${t.term} unknown: ${t.evidence}`);
  return lines.join('\n');
}

export function main(argv) {
  const [mode, ...args] = argv;
  try {
    if ((mode === '--help' && !args.length) || (mode === 'batch' && args.length === 1 && args[0] === '--help')) {
      console.log(help);
      return 0;
    }
    if (mode !== 'batch') throw Error('expected batch');
    const opts = options(args);
    const result = batch(readInput(opts.input));
    const out = { schemaVersion: 1, tool: 'decision-card', mode, terms: result.terms, grantsAuthority: false };
    Object.assign(out, { cards: result.cards, automatable: result.automatable, deferred: result.deferred });
    const body = opts.json ? JSON.stringify(out) : text(result);
    if (body) console.log(body);
    return result.terms.every((t) => t.state === 'pass' || t.state === 'n/a') ? 0 : 2;
  } catch (error) {
    console.error(`decision-card: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
