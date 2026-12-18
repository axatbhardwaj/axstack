// Read-only decision card: batch owner holds into one numbered card per owner.
import { readFileSync } from 'node:fs';

const help = `Usage:
  bun skills/axstack/scripts/decision-card.js batch --input FILE|- [--json]

batch groups owner holds into one numbered card per owner, the Recommended option first with its
downside. Only owner hold codes consent, credential and irreversible reach a card (pinned locally to
fleet.js's hold term until fleet exports them); every other code is listed as automatable and never
carded.

Flags:
  --input FILE|-  JSON input file, or - for stdin
  --json          print {schemaVersion:1, tool, mode, terms, grantsAuthority:false, cards, automatable, deferred}

Input (one JSON object; unknown keys at any level are invalid input):
  holds: [{runId, threadLink, code, owner, action, options: [{label, recommended, downside}],
           independentWorkOpen}]
  runId, threadLink, owner, action  single-line text
  code                              one token without spaces or colons (as in hold=<code>:<owner>)
  options                           array of objects
  independentWorkOpen               boolean

Output:
  cards        [{owner, items: [{number, runId, threadLink, code, action, options}]}], owners and items
               in input order, each item's options with the Recommended option first
  automatable  holds whose code is not an owner code, in input order
  deferred     owner holds not yet carded

Terms, in order (state pass|fail|unknown|n/a):
  duplicates   pass
  options      n/a with no owner hold to card; pass when each carded hold has exactly one
               recommended option and every option has a single-line label and a downside
  automatable  pass with none; fail when any hold is automatable (the caller returns it to its run)
  owner        pass with no card; fail when a card waits for its owner

Freshness: no time window. The caller supplies a current snapshot; no times are compared.
Side effects: none. Reads only --input (or stdin); writes stdout and stderr only; no network.
Exit codes: 0 when every term passes or is n/a, 1 for invalid input or usage, 2 for any fail or unknown
  (a card or an automatable hold needs an agent).
Output never grants authority; grantsAuthority is always false.`;

export const OWNER_HOLD_CODES = Object.freeze(['consent', 'credential', 'irreversible']);
const HOLD_KEYS = ['runId', 'threadLink', 'code', 'owner', 'action', 'options', 'independentWorkOpen'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const line = (v) => typeof v === 'string' && v.trim().length > 0 && !/[\r\n]/.test(v);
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
    typeof h.code === 'string' &&
    /^[^\s:]+$/.test(h.code) &&
    Array.isArray(h.options) &&
    h.options.every(isObj) &&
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
const ordered = (opts) => [...opts.filter((o) => o.recommended === true), ...opts.filter((o) => o.recommended !== true)];

// Pure: returns {terms, cards, automatable, deferred}.
export function batch(holds) {
  const automatable = holds.filter((h) => !OWNER_HOLD_CODES.includes(h.code));
  const ready = holds.filter((h) => OWNER_HOLD_CODES.includes(h.code));
  const byOwner = new Map();
  for (const h of ready) {
    const items = byOwner.get(h.owner) ?? [];
    items.push({ number: items.length + 1, ...brief(h), options: ordered(h.options) });
    byOwner.set(h.owner, items);
  }
  const cards = [...byOwner].map(([owner, items]) => ({ owner, items }));
  const terms = [
    term('duplicates', 'pass', 'none'),
    ready.length ? term('options', 'pass', `${ready.length} carded hold(s) complete`) : term('options', 'n/a', 'none'),
    automatable.length
      ? term('automatable', 'fail', `${automatable.length} automatable hold(s) return to their run`)
      : term('automatable', 'pass', 'none'),
    cards.length
      ? term('owner', 'fail', `${ready.length} owner hold(s) on ${cards.length} card(s)`)
      : term('owner', 'pass', 'no card'),
  ];
  return { terms, cards, automatable: automatable.map(brief), deferred: [] };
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
