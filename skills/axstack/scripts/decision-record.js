// Decision record for a private run file: record writes one ## Decisions block; resume reads changes.
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeSync,
} from 'node:fs';
import { parseMarkdown } from './wait-record.js';

const help = `Usage:
  bun skills/axstack/scripts/decision-record.js record --file PATH --input FILE|- [--json]
  bun skills/axstack/scripts/decision-record.js resume --file PATH --previous FILE [--json]

record reads {decisions: [decision, ...]} from --input (- for stdin) and appends the new
  records to the one fenced JSON block under the "## Decisions" heading of the private run file --file.
  It creates the file, or appends the section, when missing. Identical records are skipped.
resume compares the --file heads with a --previous snapshot (an earlier copy of the run file; a missing
  snapshot counts as empty) and prints only changed heads plus one pending list (proposed and open).
decision (strings; unknown keys are invalid):
  {id ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$, state settled|proposed|open, summary, source (pointer to the
   words that settled it; may be blank unless settled), scope, revision, supersedes? (the revision it
   replaces), quote? (the verbatim words for this record), grantsAuthority? (false only)}
Stored block: {schemaVersion:1, grantsAuthority:false, decisions:[... each with grantsAuthority:false]}.
Terms, in order (state pass|fail|unknown|n/a), for both modes:
  file-safety     --file (and --previous) must be a regular non-symlink file owned by this uid and not group or
                  world writable; record also needs its parent directory owned by this uid and not group or world
                  writable. resume of a missing --file is unknown.
  file-structure  at most one visible "## Decisions" heading with at most one visible, closed json fence holding a
                  valid block; fences inside HTML comments are ignored; an unterminated fence or comment anywhere,
                  or anything else, is unknown. record re-parses the rendered file and fails unless the block
                  round-trips and the result stays within 1 MiB; the original file is then kept unchanged.
  settled-source  every settled decision in the resulting record set (record) or the whole --file history (resume)
                  has a non-blank source, else fail.
  heads           per id the revisions form one chain: unique revisions, one root, each supersedes names an earlier
                  revision and none is superseded twice. Same id with different content and no chain fails. resume
                  checks both snapshots and fails when a --previous record is missing or changed in --file
                  (history is append-only; replace a revision only through supersedes).
  settlement      across the whole record set, two or more settlements (a settled record that does not supersede a
                  settled revision) from one source need a distinct non-blank quote each, so that a terse "go"
                  cannot settle two items, in one write or across writes; otherwise unknown.
Output (--json): {schemaVersion:1, tool:"decision-record", mode, file, terms, grantsAuthority:false, ...};
  record adds written and added (ids); resume adds changed [{...head, previousState}], removed (ids) and pending.
Limits: --input at most 1 MiB and 500 decisions; every decision string at most 1024 characters; --file and
  --previous at most 1 MiB, and a write whose result would exceed 1 MiB is refused.
Freshness: none; records carry their own revisions and resume compares only the two snapshots given.
Side effects: Only write: the --file run file, in record mode, and only when every term passes. It is written
  atomically (0600 temporary file in the same directory, then rename) and keeps every other line byte for byte.
  resume writes nothing. No network, Git, SSH or T3 calls.
Output never grants authority: a recorded decision is evidence of what was said, not permission to act.
Exit codes: 0 every term passes, 1 invalid input or usage, 2 any fail or unknown (nothing is written).
`;

class Usage extends Error {}
const MAX_BYTES = 1024 * 1024;
const STATES = ['settled', 'proposed', 'open'];
const PENDING = ['proposed', 'open'];
const KEYS = ['id', 'state', 'summary', 'source', 'scope', 'revision', 'supersedes', 'quote'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' && v.trim().length > 0;
const term = (name, state, evidence) => ({ term: name, state, evidence });
const short = (v) => typeof v === 'string' && v.length <= 1024;

// Returns the normalized record or null when invalid.
function normalize(r) {
  if (!isObj(r) || Object.keys(r).some((k) => ![...KEYS, 'grantsAuthority'].includes(k))) return null;
  if (!(typeof r.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(r.id)) || !STATES.includes(r.state)) return null;
  if (![r.summary, r.scope, r.revision].every((v) => text(v) && short(v))) return null;
  if (!(r.source === undefined || short(r.source)) || !(r.quote === undefined || short(r.quote))) return null;
  if (!(r.supersedes === undefined || (text(r.supersedes) && short(r.supersedes)))) return null;
  if (!(r.grantsAuthority === undefined || r.grantsAuthority === false)) return null;
  const out = { id: r.id, state: r.state, summary: r.summary, source: r.source ?? '', scope: r.scope, revision: r.revision };
  if (r.supersedes !== undefined) out.supersedes = r.supersedes;
  if (r.quote !== undefined) out.quote = r.quote;
  return { ...out, grantsAuthority: false };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- file access -------------------------------------------------------------------------------
// POSIX parent directory and file name, kept inline so that the script needs no node:path.
const parentOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) || '/' : '.');
const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);
class Unsafe extends Error {}
const privateStat = (st, what) => {
  if (st.uid !== process.getuid()) throw new Unsafe(`${what} is not owned by this uid`);
  if ((st.mode & 0o022) !== 0) throw new Unsafe(`${what} is group or world writable`);
};
// Reads a run file without following a symlink; null when absent.
function readPrivate(path, what) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Unsafe(`${what}: ${error.code === 'ELOOP' ? 'symlink' : error.code ?? 'open failed'}`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Unsafe(`${what} is not a regular file`);
    privateStat(st, what);
    if (st.size > MAX_BYTES) throw new Unsafe(`${what} is over 1 MiB`);
    const bytes = Buffer.alloc(st.size);
    let size = 0;
    while (size < st.size) {
      const got = readSync(fd, bytes, size, st.size - size, null);
      if (!got) break;
      size += got;
    }
    return { text: bytes.subarray(0, size).toString('utf8'), ino: st.ino, dev: st.dev };
  } finally {
    closeSync(fd);
  }
}
function checkParent(path) {
  let st;
  try { st = lstatSync(parentOf(path)); } catch { throw new Unsafe('parent directory is missing'); }
  if (!st.isDirectory()) throw new Unsafe('parent is not a directory');
  privateStat(st, 'parent directory');
}
function writeAtomic(path, content, previous) {
  const tmp = `${parentOf(path)}/.${nameOf(path)}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    // Refuse a file swapped in (or a symlink planted) since it was read.
    let now = null;
    try { now = lstatSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (now ? !previous || now.isSymbolicLink() || now.ino !== previous.ino || now.dev !== previous.dev : previous) {
      throw new Unsafe('--file changed while recording');
    }
    renameSync(tmp, path);
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
}

// ---- Markdown section ---------------------------------------------------------------------------
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const END_PROBE = 'AXSTACK-DECISIONS-END-OF-FILE-PROBE';
// Locates the Decisions section and its visible json fence: {lines, heading, fence:{open, close}|null, records}.
function locate(markdown) {
  // An unterminated fence or HTML comment hides the rest of the file, so a probe line appended at the end stays hidden.
  const probe = parseMarkdown(`${markdown}\n${END_PROBE}`);
  if (probe.visible.at(-1)?.index !== probe.lines.length - 1) throw new Unsafe('unterminated fence or HTML comment');
  const parsed = parseMarkdown(markdown);
  const headings = parsed.visible.filter(({ line }) => /^## Decisions[ \t]*$/.test(line));
  if (headings.length > 1) throw new Unsafe('more than one ## Decisions heading');
  const lines = parsed.lines;
  if (!headings.length) return { lines, heading: null, fence: null, records: [] };
  const start = headings[0].index;
  const end = parsed.visible.find(({ line, index }) => index > start && /^#{1,6} /.test(line))?.index ?? lines.length;
  // Only fences the Markdown parser sees as visible; those inside HTML comments are ignored.
  const fences = parsed.fences.filter((f) => f.index > start && f.index < end && /^(?:json)?$/.test(f.info));
  if (fences.length > 1) throw new Unsafe('more than one json fence in ## Decisions');
  if (!fences.length) return { lines, heading: start, fence: null, records: [] };
  const open = fences[0].index;
  const marker = lines[open].replace(/\r$/, '').match(FENCE)[1];
  let close = open + 1;
  for (; close < end; close++) {
    const m = lines[close].replace(/\r$/, '').match(FENCE);
    if (m && /^[ \t]*$/.test(m[2]) && m[1][0] === marker[0] && m[1].length >= marker.length) break;
  }
  if (close >= end) throw new Unsafe('unclosed fence in ## Decisions');
  let block;
  try { block = JSON.parse(lines.slice(open + 1, close).join('\n')); } catch { throw new Unsafe('Decisions block is not JSON'); }
  if (!isObj(block) || block.schemaVersion !== 1 || !Array.isArray(block.decisions)
    || !(block.grantsAuthority === undefined || block.grantsAuthority === false)) throw new Unsafe('Decisions block has the wrong shape');
  const records = block.decisions.map(normalize);
  if (records.some((r) => r === null)) throw new Unsafe('Decisions block holds an invalid decision');
  return { lines, heading: start, fence: { open, close }, records };
}
function render(loc, records) {
  const block = ['```json', JSON.stringify({ schemaVersion: 1, grantsAuthority: false, decisions: records }, null, 2), '```'];
  const lines = [...loc.lines];
  if (loc.fence) lines.splice(loc.fence.open, loc.fence.close - loc.fence.open + 1, ...block);
  else if (loc.heading !== null) lines.splice(loc.heading + 1, 0, '', ...block);
  else {
    const body = lines.join('\n');
    const lead = body === '' ? '' : body.endsWith('\n') ? '\n' : '\n\n';
    return `${body}${lead}## Decisions\n\n${block.join('\n')}\n`;
  }
  return lines.join('\n');
}

// ---- rules --------------------------------------------------------------------------------------
// Heads per id in first-seen order, or the list of conflicts.
export function chainHeads(records) {
  const ids = [...new Set(records.map((r) => r.id))];
  const conflicts = [];
  const heads = [];
  for (const id of ids) {
    const group = records.filter((r) => r.id === id);
    const byRev = new Map();
    for (const r of group) {
      if (byRev.has(r.revision)) conflicts.push(`${id}: revision ${r.revision} recorded twice with different content`);
      byRev.set(r.revision, r);
    }
    const roots = group.filter((r) => r.supersedes === undefined);
    const next = new Map();
    for (const r of group.filter((x) => x.supersedes !== undefined)) {
      if (!byRev.has(r.supersedes)) conflicts.push(`${id}: revision ${r.revision} supersedes unknown ${r.supersedes}`);
      else if (next.has(r.supersedes)) conflicts.push(`${id}: revision ${r.supersedes} superseded twice`);
      next.set(r.supersedes, r);
    }
    if (roots.length !== 1) conflicts.push(`${id}: ${roots.length} heads without a supersedes chain`);
    let head = roots[0];
    let seen = head ? 1 : 0;
    while (head && next.has(head.revision) && seen <= group.length) { head = next.get(head.revision); seen++; }
    if (roots.length === 1 && seen !== group.length) conflicts.push(`${id}: revisions do not form one chain`);
    if (head) heads.push(head);
  }
  return { heads, conflicts };
}
function settledSourceTerm(settled) {
  const bad = settled.filter((r) => !text(r.source)).map((r) => r.id);
  if (!settled.length) return term('settled-source', 'n/a', 'no settled decision to check');
  return bad.length ? term('settled-source', 'fail', `settled without a source: ${bad.join(', ')}`)
    : term('settled-source', 'pass', `${settled.length} settled with a source`);
}
// Settlements: settled records that do not supersede an already settled revision of the same id.
const settlementsOf = (records) => records.filter((r) => r.state === 'settled'
  && records.find((x) => x.id === r.id && x.revision === r.supersedes)?.state !== 'settled');
function settlementTerm(transitions) {
  if (!transitions.length) return term('settlement', 'n/a', 'no pending decision settled');
  const groups = Map.groupBy(transitions, (r) => r.source.trim());
  const ambiguous = [...groups].filter(([, rs]) => {
    if (rs.length < 2) return false;
    const quotes = rs.map((r) => (text(r.quote) ? r.quote.trim() : null));
    return quotes.includes(null) || new Set(quotes).size !== quotes.length;
  }).map(([, rs]) => rs.map((r) => r.id).join(', '));
  return ambiguous.length ? term('settlement', 'unknown', `one source settles several items without a quote each: ${ambiguous.join('; ')}`)
    : term('settlement', 'pass', `${transitions.length} settlement(s) each traceable to its own words`);
}
const heldTerms = (safety, structure) => [safety, structure, ...['settled-source', 'heads', 'settlement']
  .map((name) => term(name, 'unknown', 'file not read safely'))];

// ---- modes --------------------------------------------------------------------------------------
function readInput(path) {
  let raw;
  try { raw = readFileSync(path === '-' ? 0 : path); } catch {
    throw new Usage('--input is unreadable');
  }
  if (raw.length > MAX_BYTES) throw new Usage('--input is over 1 MiB');
  let data;
  try { data = JSON.parse(raw.toString('utf8')); } catch { throw new Usage('--input is not JSON'); }
  if (!isObj(data) || !Array.isArray(data.decisions) || !data.decisions.length || data.decisions.length > 500) {
    throw new Usage('--input must be {decisions: [1..500 decisions]}');
  }
  const records = data.decisions.map(normalize);
  const bad = records.indexOf(null);
  if (bad >= 0) throw new Usage(`decisions[${bad}] is invalid; see --help`);
  return records;
}

// The rendered file must stay within the read limit and parse back to exactly the merged records.
function structureAfterWrite(content, merged, loc) {
  const ok = term('file-structure', 'pass', loc.heading === null ? 'no ## Decisions yet' : 'one ## Decisions block');
  if (content === null) return ok;
  if (Buffer.byteLength(content) > MAX_BYTES) return term('file-structure', 'fail', 'the written file would exceed 1 MiB');
  let back;
  try { back = locate(content).records; } catch (error) {
    if (!(error instanceof Unsafe)) throw error;
    return term('file-structure', 'fail', `the written block would not parse back: ${error.message}`);
  }
  return same(back, merged) ? ok : term('file-structure', 'fail', 'the written block would not round-trip');
}

function recordMode(o) {
  const incoming = readInput(o.input);
  const base = { schemaVersion: 1, tool: 'decision-record', mode: 'record', file: o.file, grantsAuthority: false };
  const held = (terms) => ({ out: { ...base, terms, written: false, added: [] }, code: 2 });
  let current;
  let loc;
  try {
    checkParent(o.file);
    current = readPrivate(o.file, '--file');
  } catch (error) {
    if (!(error instanceof Unsafe)) throw error;
    return held(heldTerms(term('file-safety', 'fail', error.message), term('file-structure', 'unknown', 'not read')));
  }
  const safety = term('file-safety', 'pass', current ? 'private regular file' : 'absent; will be created 0600');
  try { loc = locate(current?.text ?? ''); } catch (error) {
    if (!(error instanceof Unsafe)) throw error;
    return held(heldTerms(safety, term('file-structure', 'unknown', error.message)));
  }
  const existing = loc.records;
  const added = [];
  for (const r of incoming) if (![...existing, ...added].some((x) => same(x, r))) added.push(r);
  const merged = [...existing, ...added];
  const { conflicts } = chainHeads(merged);
  const content = added.length ? render(loc, merged) : null;
  const terms = [safety, structureAfterWrite(content, merged, loc),
    settledSourceTerm(merged.filter((r) => r.state === 'settled')),
    conflicts.length ? term('heads', 'fail', conflicts.join('; ')) : term('heads', 'pass', 'one chain per id'),
    settlementTerm(settlementsOf(merged))];
  if (!terms.every((t) => t.state === 'pass' || t.state === 'n/a')) return held(terms);
  if (content !== null) {
    try { writeAtomic(o.file, content, current); } catch (error) {
      if (!(error instanceof Unsafe)) throw error;
      return held([term('file-safety', 'fail', error.message), ...terms.slice(1)]);
    }
  }
  return { out: { ...base, terms, written: added.length > 0, added: added.map((r) => r.id) }, code: 0 };
}

function resumeMode(o) {
  const base = { schemaVersion: 1, tool: 'decision-record', mode: 'resume', file: o.file, grantsAuthority: false };
  const held = (terms) => ({ out: { ...base, terms, changed: [], removed: [], pending: [] }, code: 2 });
  let current;
  let previous;
  try {
    current = readPrivate(o.file, '--file');
    previous = readPrivate(o.previous, '--previous');
  } catch (error) {
    if (!(error instanceof Unsafe)) throw error;
    return held(heldTerms(term('file-safety', 'fail', error.message), term('file-structure', 'unknown', 'not read')));
  }
  if (!current) return held(heldTerms(term('file-safety', 'unknown', '--file is missing'), term('file-structure', 'unknown', 'not read')));
  const safety = term('file-safety', 'pass', previous ? 'both files private' : '--file private; no previous snapshot');
  let now;
  let before;
  try {
    now = locate(current.text).records;
    before = previous ? locate(previous.text).records : [];
  } catch (error) {
    if (!(error instanceof Unsafe)) throw error;
    return held(heldTerms(safety, term('file-structure', 'unknown', error.message)));
  }
  const { heads, conflicts } = chainHeads(now);
  const prior = chainHeads(before);
  const old = prior.heads;
  // History is append-only: every --previous record must still be in --file unchanged.
  const rewritten = before.filter((p) => !now.some((r) => same(p, r))).map((p) => `${p.id} revision ${p.revision} replaced or removed`);
  const problems = [...conflicts, ...prior.conflicts.map((c) => `previous: ${c}`), ...rewritten];
  const changed = heads.filter((h) => !old.some((p) => same(p, h)))
    .map((h) => ({ ...h, previousState: old.find((p) => p.id === h.id)?.state ?? null }));
  const terms = [safety, term('file-structure', 'pass', 'one ## Decisions block'),
    settledSourceTerm(now.filter((r) => r.state === 'settled')),
    problems.length ? term('heads', 'fail', problems.join('; ')) : term('heads', 'pass', 'one chain per id; history append-only'),
    settlementTerm(settlementsOf(now))];
  const out = { ...base, terms, changed, removed: old.filter((p) => !heads.some((h) => h.id === p.id)).map((p) => p.id),
    pending: heads.filter((h) => PENDING.includes(h.state)).map(({ id, state, summary }) => ({ id, state, summary })) };
  return { out, code: terms.every((t) => t.state === 'pass' || t.state === 'n/a') ? 0 : 2 };
}

const FLAGS = { record: ['--file', '--input'], resume: ['--file', '--previous'] };
function parseArgs(argv) {
  const [mode, ...rest] = argv;
  if (!FLAGS[mode]) throw new Usage('pass record or resume; use --help');
  const o = { mode, json: false };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--json') { o.json = true; continue; }
    const key = flag.slice(2);
    if (!FLAGS[mode].includes(flag) || key in o || !text(rest[i + 1])) throw new Usage(`unexpected or repeated ${flag}; use --help`);
    o[key] = rest[++i];
  }
  for (const flag of FLAGS[mode]) if (!(flag.slice(2) in o)) throw new Usage(`${mode} needs ${flag}`);
  return o;
}

function textOutput(out) {
  const lines = out.terms.map((t) => `${t.term} ${t.state} ${JSON.stringify(t.evidence)}`);
  if (out.mode === 'record') lines.push(`written ${out.written} added ${out.added.join(',') || '-'} grantsAuthority false`);
  else {
    for (const c of out.changed) lines.push(`changed ${c.id} ${c.previousState ?? '-'} -> ${c.state} ${JSON.stringify(c.summary)}`);
    for (const id of out.removed) lines.push(`removed ${id}`);
    for (const p of out.pending) lines.push(`pending ${p.id} ${p.state} ${JSON.stringify(p.summary)}`);
    lines.push(`changed ${out.changed.length} pending ${out.pending.length} grantsAuthority false`);
  }
  return `${lines.join('\n')}\n`;
}

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  try {
    if (argv.includes('--help')) { io.stdout(help); return 0; }
    const o = parseArgs(argv);
    const { out, code } = o.mode === 'record' ? recordMode(o) : resumeMode(o);
    io.stdout(o.json ? `${JSON.stringify(out)}\n` : textOutput(out));
    return code;
  } catch (error) {
    io.stderr(`decision-record error: ${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
