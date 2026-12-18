// Decision record in a dedicated private JSON file: record appends decisions under a lock; resume reads changes.
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync, readFileSync, renameSync, unlinkSync,
  writeSync } from 'node:fs';

const help = `Usage:
  bun skills/axstack/scripts/decision-record.js record --file PATH --input FILE|- [--json]
  bun skills/axstack/scripts/decision-record.js resume --file PATH --previous FILE [--json]

The decision store is a dedicated JSON file that no other tool writes (for example <run-dir>/decisions.json):
  {schemaVersion:1, decisions:[decision, ...]}, written canonically (two-space JSON, fixed key order, final newline).
record reads {decisions: [decision, ...]} from --input (- for stdin) and appends the new records to --file, creating
  it when missing. Identical records are skipped.
resume compares --file with a --previous snapshot (an earlier copy of the store; a missing snapshot counts as empty)
  and prints only changed heads plus one pending list (proposed, open and unresolved items).
decision (strings; unknown keys are invalid):
  {id ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$, state settled|proposed|open, summary, source (pointer to the words that
   settled it; may be blank unless settled), scope, revision, supersedes? (the revision it replaces), quote? (the
   verbatim words for this record), grantsAuthority? (false only; stored as false on every record)}
Files: --file and --previous must be named *.json. An existing one must be a regular, owner-only 0600 file of this uid
  (not a symlink); its parent directory must not be a symlink, must be owned by this uid and must not be group or world
  writable. This holds for record and resume alike. record creates new files 0600.
Sources: before grouping, a T3 link in angle brackets (<t3-thread://...>) counts as the same source as the bare link
  (the threadLink rule of wait-record.js); surrounding spaces are ignored.
Terms, in order (state pass|fail|unknown|n/a), for both modes:
  file-safety     the file rules above, the lock and every filesystem step. A rule broken or a filesystem error
                  (permission denied, read-only directory, short write) fails; a held or stale lock is unknown;
                  resume of a missing --file is unknown.
  file-structure  the store must be UTF-8 JSON of exactly {schemaVersion:1, decisions:[valid decisions]}, else unknown.
                  record fails when the written file would exceed 1 MiB.
  settled-source  every settled decision in the resulting record set (record) or the --file history (resume) has a
                  non-blank source, else fail.
  heads           per id the revisions form one chain: unique revisions, one root, each supersedes names an earlier
                  revision and none is superseded twice. resume checks both snapshots and fails when a --previous record
                  is missing or changed in --file (history is append-only; replace a revision only through supersedes).
  settlement      across the whole record set, two or more settlements (a settled record that does not supersede a
                  settled revision) from one source need a distinct non-blank quote each, so that a terse "go" cannot
                  settle two items, in one write or across writes; otherwise unknown.
resume view: settled records without a source and settlements left unknown are rejected; an id's head is its last record
  before the first rejected one, so a rejected settlement never shows as settled and its item stays pending. Ids with a
  broken chain or rewritten history are listed as pending with state "unresolved" and never as changed.
Output (--json): {schemaVersion:1, tool:"decision-record", mode, file, terms, grantsAuthority:false, ...};
  record adds written and added (ids); resume adds changed [{...head, previousState}], removed (ids) and pending.
Limits: --input at most 1 MiB and 500 decisions; every decision string at most 1024 characters; --file and --previous
  at most 1 MiB, and a write whose result would exceed 1 MiB is refused.
Write procedure (record): take PATH.lock (O_CREAT|O_EXCL, 0600; removed in finally; a lock older than 60 s is reported
  as stale and unknown, never removed), read and validate --file under the lock, render, write a 0600 temporary file in
  the same directory in a loop that checks every write's byte count, fsync, check its length and that it parses back to
  the same decisions, check --file was not replaced, then rename it over --file. Every failure removes the temporary
  file and leaves --file untouched.
Freshness: none; records carry their own revisions and resume compares only the two snapshots given.
Side effects: Only writes: the --file JSON file (record, only when every term passes), its temporary file and PATH.lock,
  both removed before exit. resume writes nothing. No network, Git, SSH or T3 calls.
Output never grants authority: a recorded decision is evidence of what was said, not permission to act.
Exit codes: 0 every term passes, 1 invalid input or usage (including a flag where a value belongs or a name not ending
  in .json), 2 any fail or unknown (nothing is written).
`;

class Usage extends Error {}
// An expected stop reported as a term rather than a crash.
class Held extends Error {
  constructor(name, state, message) {
    super(message);
    this.termName = name;
    this.state = state;
  }
}
const MAX_BYTES = 1024 * 1024;
const MAX_DECISIONS = 500;
const STALE_MS = 60 * 1000;
const STATES = ['settled', 'proposed', 'open'];
const PENDING = ['proposed', 'open'];
const KEYS = ['id', 'state', 'summary', 'source', 'scope', 'revision', 'supersedes', 'quote'];
const TERMS = ['file-safety', 'file-structure', 'settled-source', 'heads', 'settlement'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' && v.trim().length > 0;
const term = (name, state, evidence) => ({ term: name, state, evidence });
const short = (v) => typeof v === 'string' && v.length <= 1024;
const passing = (terms) => terms.every((t) => t.state === 'pass' || t.state === 'n/a');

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
// One key per source: a T3 link in angle brackets is the bare link, as in wait-record.js's threadLink rule.
export const sourceKey = (source) => {
  const s = source.trim();
  return /^<t3-thread:\/\/[^<>\s]+>$/.test(s) ? s.slice(1, -1) : s;
};

// ---- files ----------------------------------------------------------------------------------------
const parentOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) || '/' : '.');
const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const FS_CODES = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT', 'EFBIG', 'EIO', 'ENOTDIR', 'EISDIR', 'ELOOP',
  'EEXIST', 'ENOENT', 'EBUSY', 'EMFILE', 'ENFILE', 'ENAMETOOLONG', 'EXDEV']);
const fsHeld = (error, what) => (FS_CODES.has(error?.code) ? new Held('file-safety', 'fail', `${what}: ${error.code}`) : error);
function checkName(path, flag) {
  if (!/^[^/]+\.json$/.test(nameOf(path)) || nameOf(path) === '.json') throw new Usage(`${flag} must name a .json file`);
}
// False when the parent is missing; throws Held when it is unsafe.
function checkParent(path) {
  let st;
  try { st = lstatSync(parentOf(path)); } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw fsHeld(error, 'parent directory');
  }
  if (st.isSymbolicLink()) throw new Held('file-safety', 'fail', 'parent directory is a symlink');
  if (!st.isDirectory()) throw new Held('file-safety', 'fail', 'parent is not a directory');
  if (st.uid !== process.getuid()) throw new Held('file-safety', 'fail', 'parent directory is not owned by this uid');
  if ((st.mode & 0o022) !== 0) throw new Held('file-safety', 'fail', 'parent directory is group or world writable');
  return true;
}
function parseStore(bytes, what) {
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch {
    throw new Held('file-structure', 'unknown', `${what} is not UTF-8 JSON`);
  }
  if (!isObj(data) || Object.keys(data).sort().join() !== 'decisions,schemaVersion' || data.schemaVersion !== 1
    || !Array.isArray(data.decisions)) throw new Held('file-structure', 'unknown', `${what} is not {schemaVersion:1, decisions:[...]}`);
  const records = data.decisions.map(normalize);
  if (records.includes(null)) throw new Held('file-structure', 'unknown', `${what} holds an invalid decision`);
  return records;
}
// Reads a store without following a symlink; null when absent.
function readStore(path, what) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error.code === 'ELOOP') throw new Held('file-safety', 'fail', `${what} is a symlink`);
    throw fsHeld(error, what);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Held('file-safety', 'fail', `${what} is not a regular file`);
    if (st.uid !== process.getuid()) throw new Held('file-safety', 'fail', `${what} is not owned by this uid`);
    if ((st.mode & 0o777) !== 0o600) throw new Held('file-safety', 'fail', `${what} is not owner-only 0600`);
    if (st.size > MAX_BYTES) throw new Held('file-structure', 'unknown', `${what} is over 1 MiB`);
    const bytes = Buffer.alloc(st.size);
    let size = 0;
    while (size < st.size) {
      const got = readSync(fd, bytes, size, st.size - size, null);
      if (!got) break;
      size += got;
    }
    if (size !== st.size) throw new Held('file-safety', 'fail', `${what} changed while reading`);
    return { records: parseStore(bytes, what), ino: st.ino, dev: st.dev };
  } catch (error) {
    throw error instanceof Held ? error : fsHeld(error, what);
  } finally {
    closeSync(fd);
  }
}
function acquireLock(path) {
  const lock = `${path}.lock`;
  try {
    closeSync(openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600));
    return lock;
  } catch (error) {
    if (error.code !== 'EEXIST') throw fsHeld(error, 'lock');
    let age = 0;
    try { age = Date.now() - lstatSync(lock).mtimeMs; } catch { age = 0; }
    throw new Held('file-safety', 'unknown', age > STALE_MS
      ? `stale lock ${lock} is older than 60 s; remove it only after checking that no writer runs`
      : `lock ${lock} is held by another writer`);
  }
}
const render = (records) => `${JSON.stringify({ schemaVersion: 1, decisions: records }, null, 2)}\n`;
// Writes the full buffer to a temporary file, verifies it and renames it over path; the original survives any failure.
function writeVerified(path, content, records, previous) {
  const buf = Buffer.from(content, 'utf8');
  const tmp = `${parentOf(path)}/.${nameOf(path)}.${process.pid}.${Date.now()}.tmp`;
  let fd;
  let created = false;
  try {
    fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    created = true;
    for (let offset = 0; offset < buf.length;) {
      const wrote = writeSync(fd, buf, offset, buf.length - offset);
      if (!(wrote > 0)) throw new Held('file-safety', 'fail', 'short write to the temporary file');
      offset += wrote;
    }
    fsyncSync(fd);
    if (fstatSync(fd).size !== buf.length) throw new Held('file-safety', 'fail', 'temporary file length does not match');
    closeSync(fd);
    fd = undefined;
    if (!same(readStore(tmp, 'temporary file')?.records, records)) {
      throw new Held('file-safety', 'fail', 'temporary file does not parse back to the same decisions');
    }
    let now = null;
    try { now = lstatSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (now ? !previous || now.isSymbolicLink() || now.ino !== previous.ino || now.dev !== previous.dev : previous) {
      throw new Held('file-safety', 'fail', '--file changed while recording');
    }
    renameSync(tmp, path);
    created = false;
  } catch (error) {
    throw error instanceof Held ? error : fsHeld(error, 'write');
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (created) try { unlinkSync(tmp); } catch { /* already gone */ }
  }
}

// ---- rules --------------------------------------------------------------------------------------
// Per id in first-seen order: the chain root..head and whether it is broken, plus every conflict.
export function chains(records) {
  const out = [];
  const conflicts = [];
  for (const id of [...new Set(records.map((r) => r.id))]) {
    const group = records.filter((r) => r.id === id);
    const problems = [];
    const byRev = new Map();
    for (const r of group) {
      if (byRev.has(r.revision)) problems.push(`${id}: revision ${r.revision} recorded twice with different content`);
      byRev.set(r.revision, r);
    }
    const next = new Map();
    for (const r of group.filter((x) => x.supersedes !== undefined)) {
      if (!byRev.has(r.supersedes)) problems.push(`${id}: revision ${r.revision} supersedes unknown ${r.supersedes}`);
      else if (next.has(r.supersedes)) problems.push(`${id}: revision ${r.supersedes} superseded twice`);
      next.set(r.supersedes, r);
    }
    const roots = group.filter((r) => r.supersedes === undefined);
    if (roots.length !== 1) problems.push(`${id}: ${roots.length} heads without a supersedes chain`);
    const chain = roots.length === 1 ? [roots[0]] : [];
    while (chain.length && chain.length <= group.length && next.has(chain.at(-1).revision)) chain.push(next.get(chain.at(-1).revision));
    if (roots.length === 1 && chain.length !== group.length) problems.push(`${id}: revisions do not form one chain`);
    conflicts.push(...problems);
    out.push({ id, chain, broken: problems.length > 0 });
  }
  return { chains: out, conflicts };
}
const settlementsOf = (records) => records.filter((r) => r.state === 'settled'
  && records.find((x) => x.id === r.id && x.revision === r.supersedes)?.state !== 'settled');
function settledSource(records) {
  const settled = records.filter((r) => r.state === 'settled');
  const bad = settled.filter((r) => !text(sourceKey(r.source)));
  const t = !settled.length ? term('settled-source', 'n/a', 'no settled decision to check')
    : bad.length ? term('settled-source', 'fail', `settled without a source: ${bad.map((r) => r.id).join(', ')}`)
      : term('settled-source', 'pass', `${settled.length} settled with a source`);
  return { term: t, rejected: bad };
}
function settlement(records) {
  const all = settlementsOf(records);
  if (!all.length) return { term: term('settlement', 'n/a', 'no settlement'), rejected: [] };
  const ambiguous = [...Map.groupBy(all, (r) => sourceKey(r.source))].map(([, rs]) => rs).filter((rs) => {
    if (rs.length < 2) return false;
    const quotes = rs.map((r) => (text(r.quote) ? r.quote.trim() : null));
    return quotes.includes(null) || new Set(quotes).size !== quotes.length;
  });
  if (!ambiguous.length) return { term: term('settlement', 'pass', `${all.length} settlement(s) each traceable to its own words`), rejected: [] };
  const names = ambiguous.map((rs) => rs.map((r) => r.id).join(', ')).join('; ');
  return { term: term('settlement', 'unknown', `one source settles several items without a quote each: ${names}`), rejected: ambiguous.flat() };
}
// Accepted head per id: the last record before the first rejected one. Broken or fully rejected ids are unresolved.
function view(records, extraUnresolved = new Set()) {
  const rejected = new Set([...settledSource(records).rejected, ...settlement(records).rejected]);
  const heads = [];
  const unresolved = [];
  for (const { id, chain, broken } of chains(records).chains) {
    const kept = [];
    for (const r of chain) {
      if (rejected.has(r)) break;
      kept.push(r);
    }
    const last = records.filter((r) => r.id === id).at(-1);
    if (broken || extraUnresolved.has(id) || !kept.length) unresolved.push({ id, state: 'unresolved', summary: last.summary });
    else heads.push(kept.at(-1));
  }
  return { heads, unresolved };
}
// Terms for an early stop: earlier terms passed, the stopping term carries the reason, later terms were not evaluated.
const heldTerms = (error) => TERMS.map((name, i) => {
  const at = TERMS.indexOf(error.termName);
  return i === at ? term(name, error.state, error.message) : i < at ? term(name, 'pass', 'checked')
    : term(name, 'unknown', 'not evaluated');
});

// ---- modes --------------------------------------------------------------------------------------
function readInput(path) {
  let raw;
  try { raw = readFileSync(path === '-' ? 0 : path); } catch { throw new Usage('--input is unreadable'); }
  if (raw.length > MAX_BYTES) throw new Usage('--input is over 1 MiB');
  let data;
  try { data = JSON.parse(raw.toString('utf8')); } catch { throw new Usage('--input is not JSON'); }
  if (!isObj(data) || !Array.isArray(data.decisions) || !data.decisions.length || data.decisions.length > MAX_DECISIONS) {
    throw new Usage(`--input must be {decisions: [1..${MAX_DECISIONS} decisions]}`);
  }
  const records = data.decisions.map(normalize);
  const bad = records.indexOf(null);
  if (bad >= 0) throw new Usage(`decisions[${bad}] is invalid; see --help`);
  return records;
}

function recordMode(o) {
  checkName(o.file, '--file');
  const incoming = readInput(o.input);
  const base = { schemaVersion: 1, tool: 'decision-record', mode: 'record', file: o.file, grantsAuthority: false };
  const held = (terms) => ({ out: { ...base, terms, written: false, added: [] }, code: 2 });
  let lock = null;
  try {
    if (!checkParent(o.file)) throw new Held('file-safety', 'fail', 'parent directory is missing');
    lock = acquireLock(o.file);
    const current = readStore(o.file, '--file');
    const existing = current?.records ?? [];
    const added = [];
    for (const r of incoming) if (![...existing, ...added].some((x) => same(x, r))) added.push(r);
    const merged = [...existing, ...added];
    const content = added.length ? render(merged) : null;
    const { conflicts } = chains(merged);
    const terms = [term('file-safety', 'pass', current ? 'owner-only regular file, locked' : 'absent; will be created 0600'),
      content !== null && Buffer.byteLength(content) > MAX_BYTES ? term('file-structure', 'fail', 'the written file would exceed 1 MiB')
        : term('file-structure', 'pass', current ? 'valid store' : 'new store'),
      settledSource(merged).term,
      conflicts.length ? term('heads', 'fail', conflicts.join('; ')) : term('heads', 'pass', 'one chain per id'),
      settlement(merged).term];
    if (!passing(terms)) return held(terms);
    if (content !== null) {
      try { writeVerified(o.file, content, merged, current); } catch (error) {
        if (!(error instanceof Held)) throw error;
        return held([term('file-safety', error.state, error.message), ...terms.slice(1)]);
      }
    }
    return { out: { ...base, terms, written: content !== null, added: added.map((r) => r.id) }, code: 0 };
  } catch (error) {
    if (!(error instanceof Held)) throw error;
    return held(heldTerms(error));
  } finally {
    if (lock) try { unlinkSync(lock); } catch { /* already gone */ }
  }
}

function resumeMode(o) {
  checkName(o.file, '--file');
  checkName(o.previous, '--previous');
  const base = { schemaVersion: 1, tool: 'decision-record', mode: 'resume', file: o.file, grantsAuthority: false };
  const held = (terms) => ({ out: { ...base, terms, changed: [], removed: [], pending: [] }, code: 2 });
  let now;
  let before;
  try {
    const current = checkParent(o.file) ? readStore(o.file, '--file') : null;
    if (!current) throw new Held('file-safety', 'unknown', '--file is missing');
    const previous = checkParent(o.previous) ? readStore(o.previous, '--previous') : null;
    now = current.records;
    before = previous?.records ?? [];
  } catch (error) {
    if (!(error instanceof Held)) throw error;
    return held(heldTerms(error));
  }
  const prior = chains(before);
  const { conflicts } = chains(now);
  // History is append-only: every --previous record must still be in --file unchanged.
  const rewritten = before.filter((p) => !now.some((r) => same(p, r)));
  const problems = [...conflicts, ...prior.conflicts.map((c) => `previous: ${c}`),
    ...rewritten.map((p) => `${p.id} revision ${p.revision} replaced or removed`)];
  const terms = [term('file-safety', 'pass', 'owner-only files'), term('file-structure', 'pass', 'valid store'),
    settledSource(now).term,
    problems.length ? term('heads', 'fail', problems.join('; ')) : term('heads', 'pass', 'one chain per id; history append-only'),
    settlement(now).term];
  const current = view(now, new Set(rewritten.map((p) => p.id)));
  const old = view(before).heads;
  const changed = current.heads.filter((h) => !old.some((p) => same(p, h)))
    .map((h) => ({ ...h, previousState: old.find((p) => p.id === h.id)?.state ?? null }));
  const order = [...new Set(now.map((r) => r.id))];
  const pending = [...current.heads.filter((h) => PENDING.includes(h.state)).map(({ id, state, summary }) => ({ id, state, summary })),
    ...current.unresolved].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const removed = [...new Set(before.map((r) => r.id))].filter((id) => !now.some((r) => r.id === id));
  return { out: { ...base, terms, changed, removed, pending }, code: passing(terms) ? 0 : 2 };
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
    const value = rest[i + 1];
    if (!FLAGS[mode].includes(flag) || key in o) throw new Usage(`unexpected or repeated ${flag}; use --help`);
    if (!text(value) || value.startsWith('--')) throw new Usage(`${flag} needs a value, not ${value ?? 'nothing'}`);
    o[key] = value;
    i++;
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
