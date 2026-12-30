// Adapted from Axstack 12.0.0, scripts/decision-record.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Decision record in a dedicated private JSON file: record appends decisions under a lock; resume reads changes.
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync, renameSync, unlinkSync,
  writeSync } from 'node:fs';

const help = `Usage:
  node runtime/brief/decision-record.mjs record --file PATH --input FILE|- [--json]
  node runtime/brief/decision-record.mjs resume --file PATH --previous FILE [--json]
  node runtime/brief/decision-record.mjs [record|resume] --help
--help counts only alone or right after the mode; anywhere else, like any flag where a value belongs, it exits 1.

The decision store is a dedicated JSON file that no other tool writes (for example <run-dir>/decisions.json):
  {schemaVersion:1, decisions:[decision, ...]}, written canonically (two-space JSON, fixed key order, final newline).
record reads {decisions: [decision, ...]} from --input (- for stdin) and appends the new records to --file, creating
  it when missing. Records identical to a stored one are skipped, so that a retried batch stays exit 0; a repeat
  inside one batch is not skipped. The merged log is replayed and written only when every term passes.
resume compares --file with a --previous snapshot (an earlier copy of the store; a missing snapshot counts as empty)
  and prints only changed heads plus one pending list (proposed, open and unresolved items).
decision (strings; unknown keys are invalid):
  {id ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$, state settled|proposed|open, summary, source (pointer to the words that
   settled it; may be blank unless settled), scope, revision, supersedes? (the revision it replaces), quote? (the
   verbatim words for this record), grantsAuthority? (false only; stored as false on every record)}
Strings: no string may hold U+FFFD, a lone surrogate or a control character, except line breaks and tabs inside quote.
  summary, scope, revision and supersedes must contain a Unicode letter or digit.
Files: --file and --previous must be named *.json and be normal paths: an empty (//), . or .. segment is a
  file-safety fail, so that a symlinked parent cannot hide behind one. An existing one must be a regular,
  owner-only 0600 file of this uid (not a symlink); its parent directory must not be a symlink, must be owned by
  this uid and must not be group or world writable. This holds for record and resume alike. record creates new
  files 0600.
Sources: before grouping, a T3 link in angle brackets (<t3-thread://...>) counts as the same source as the bare link
  (the threadLink rule of wait-record.js); surrounding spaces are ignored.
Terms, in order (state pass|fail|unknown|n/a), for both modes:
  file-safety     the file rules above, the lock and every filesystem step. A rule broken or a filesystem error
                  (permission denied, read-only directory, short write) fails; a held or stale lock is unknown;
                  resume of a missing --file is unknown.
  file-structure  the store must be UTF-8 JSON of exactly {schemaVersion:1, decisions:[valid decisions]} that
                  byte-equals its canonical rendering (no duplicate or reordered keys, no stray bytes), else unknown.
                  record fails when the written file would exceed 1 MiB.
  settled-source  every settled decision in the merged log (record) or either snapshot (resume) has a source that
                  contains a Unicode letter or digit, else fail.
  heads           one replay walks the records in array order (the index is the sequence number) and judges each only
                  against earlier records: a new id has no supersedes; a later record of an id supersedes that id's
                  current head with a revision the id has not used. resume also needs --previous to equal --file record
                  for record over its length (history is append-only; a missing --previous is the empty prefix).
  settlement      every settled record is a settlement, except an exact carry-forward (it supersedes a settled head
                  with the same source and quote). A settlement that reuses any earlier settlement's source needs a
                  distinct non-blank quote on both, so that a terse "go" cannot settle two items or re-settle one, in
                  one write or across writes; otherwise unknown.
resume view: only when every term passes, changed lists heads that differ from the --previous heads and pending lists
  proposed and open heads. Any failing term fails the whole view closed: changed is empty and every id from either
  readable snapshot is pending as "unresolved" with its last known summary; removed lists --previous ids missing from
  --file as a diagnostic (empty on success).
Output (--json): {schemaVersion:1, tool:"decision-record", mode, file, terms, grantsAuthority:false, ...};
  record adds written and added (ids); resume adds changed [{...head, previousState}], removed (ids) and pending.
Limits: --input, --file and --previous are read through one bounded reader that stops after 1 MiB, then decoded
  as fatal UTF-8 and JSON. --input at most 1 MiB and 500 decisions; every decision string at most 1024 characters;
  --file and --previous at most 1 MiB, and a write whose result would exceed 1 MiB is refused.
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
const passing = (terms) => terms.every((t) => t.state === 'pass' || t.state === 'n/a');

// String rule: no U+FFFD, lone surrogate or control character (quote may hold line breaks and tabs).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const CONTROL = /\p{Cc}/u;
const QUOTE_CONTROL = /(?![\t\n\r])\p{Cc}/u;
const clean = (v, controls = CONTROL) => typeof v === 'string' && v.length <= 1024 && !v.includes('\uFFFD')
  && !LONE_SURROGATE.test(v) && !controls.test(v);
const meaningful = (v) => /[\p{L}\p{N}]/u.test(v);
const required = (v) => clean(v) && meaningful(v);

// Returns the normalized record or null when invalid.
function normalize(r) {
  if (!isObj(r) || Object.keys(r).some((k) => ![...KEYS, 'grantsAuthority'].includes(k))) return null;
  if (!(typeof r.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(r.id)) || !STATES.includes(r.state)) return null;
  if (![r.summary, r.scope, r.revision].every(required) || !(r.supersedes === undefined || required(r.supersedes))) return null;
  if (!(r.source === undefined || clean(r.source)) || !(r.quote === undefined || clean(r.quote, QUOTE_CONTROL))) return null;
  if (!(r.grantsAuthority === undefined || r.grantsAuthority === false)) return null;
  const out = { id: r.id, state: r.state, summary: r.summary, source: r.source ?? '', scope: r.scope, revision: r.revision };
  if (r.supersedes !== undefined) out.supersedes = r.supersedes;
  if (r.quote !== undefined) out.quote = r.quote;
  return { ...out, grantsAuthority: false };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const render = (records) => `${JSON.stringify({ schemaVersion: 1, decisions: records }, null, 2)}\n`;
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
  // Only a normal path, so that lstat of its parent cannot follow a symlink through a trailing slash, . or .. segment.
  if (path.split('/').slice(path.startsWith('/') ? 1 : 0).some((s) => s === '' || s === '.' || s === '..')) {
    throw new Held('file-safety', 'fail', `${path} is not a normal path (empty, . or .. segment)`);
  }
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
// Reads at most 1 MiB from fd; null when it holds more.
function readBounded(fd) {
  const buf = Buffer.alloc(MAX_BYTES + 1);
  let size = 0;
  while (size < buf.length) {
    const got = readSync(fd, buf, size, buf.length - size, null);
    if (!got) break;
    size += got;
  }
  return size > MAX_BYTES ? null : buf.subarray(0, size);
}
// The one decoder: fatal UTF-8, then JSON; undefined when either fails.
function decode(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return undefined; }
}
function parseStore(bytes, what) {
  const data = decode(bytes);
  if (data === undefined) throw new Held('file-structure', 'unknown', `${what} is not UTF-8 JSON`);
  if (!isObj(data) || Object.keys(data).sort().join() !== 'decisions,schemaVersion' || data.schemaVersion !== 1
    || !Array.isArray(data.decisions)) throw new Held('file-structure', 'unknown', `${what} is not {schemaVersion:1, decisions:[...]}`);
  const records = data.decisions.map(normalize);
  if (records.includes(null)) throw new Held('file-structure', 'unknown', `${what} holds an invalid decision`);
  // Duplicate keys, reordered keys or stray bytes would let two readers see different stores.
  if (!Buffer.from(render(records), 'utf8').equals(bytes)) {
    throw new Held('file-structure', 'unknown', `${what} is not in canonical form`);
  }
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
    const bytes = readBounded(fd);
    if (!bytes) throw new Held('file-structure', 'unknown', `${what} is over 1 MiB`);
    if (bytes.length !== st.size) throw new Held('file-safety', 'fail', `${what} changed while reading`);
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
const quoteOf = (r) => (text(r.quote) ? r.quote.trim() : '');
const settling = (source) => meaningful(sourceKey(source));
// One forward pass: each record is judged only against the records before it; its array index is its sequence number.
export function replay(records) {
  const heads = new Map();
  const revisions = new Map();
  const settlements = [];
  const problems = { 'settled-source': [], heads: [], settlement: [] };
  let settled = 0;
  records.forEach((r, i) => {
    const at = `#${i} ${r.id}@${r.revision}`;
    const head = heads.get(r.id);
    if (!head && r.supersedes !== undefined) problems.heads.push(`${at} supersedes ${r.supersedes} of a new id`);
    if (head && r.supersedes !== head.revision) problems.heads.push(`${at} does not supersede its head ${head.revision}`);
    if (head && revisions.get(r.id).has(r.revision)) problems.heads.push(`${at} reuses a revision`);
    if (r.state === 'settled') {
      settled++;
      if (!settling(r.source)) problems['settled-source'].push(`${at} has no source`);
      else if (!(head?.state === 'settled' && sourceKey(head.source) === sourceKey(r.source) && quoteOf(head) === quoteOf(r))) {
        // Every settled record settles anew unless it carries its settled head forward with the same source and quote,
        // and a settlement reusing an earlier settlement's source needs a distinct quote on each.
        const key = sourceKey(r.source);
        const quote = quoteOf(r);
        const clash = settlements.filter((s) => s.key === key);
        if (clash.length && (!quote || clash.some((s) => !s.quote || s.quote === quote))) {
          problems.settlement.push(`${at} shares a source with ${clash.map((s) => s.at).join(', ')}`);
        }
        settlements.push({ key, quote, at });
      }
    }
    heads.set(r.id, r);
    revisions.set(r.id, (revisions.get(r.id) ?? new Set()).add(r.revision));
  });
  return { heads: [...heads.values()], problems, settled, settlements: settlements.length };
}
// The settled-source, heads and settlement terms of replay runs (the first is the main log) plus history problems.
function ruleTerms(runs, history = []) {
  const list = (k) => runs.flatMap(({ label, run }) => run.problems[k].map((p) => `${label}${p}`));
  const [{ run }] = runs;
  const source = list('settled-source');
  const heads = [...list('heads'), ...history];
  const ambiguous = list('settlement');
  return [source.length ? term('settled-source', 'fail', `settled without a source: ${source.join('; ')}`)
    : run.settled ? term('settled-source', 'pass', `${run.settled} settled with a source`)
      : term('settled-source', 'n/a', 'no settled decision to check'),
  heads.length ? term('heads', 'fail', heads.join('; ')) : term('heads', 'pass', 'every record extends its id head'),
  ambiguous.length ? term('settlement', 'unknown', `one source settles several items without a distinct quote each: ${ambiguous.join('; ')}`)
    : run.settlements ? term('settlement', 'pass', `${run.settlements} settlement(s) each traceable to its own words`)
      : term('settlement', 'n/a', 'no settlement')];
}
// History is append-only: --previous must equal --file record for record over its length.
function prefixProblems(before, now) {
  const at = before.findIndex((r, i) => i >= now.length || !same(r, now[i]));
  return at < 0 ? [] : [`--previous record #${at} is not record #${at} of --file; history is append-only`];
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
  let fd;
  try {
    fd = path === '-' ? 0 : openSync(path, constants.O_RDONLY);
    raw = readBounded(fd);
  } catch { throw new Usage('--input is unreadable'); } finally {
    if (fd) closeSync(fd);
  }
  if (!raw) throw new Usage('--input is over 1 MiB');
  const data = decode(raw);
  if (data === undefined) throw new Usage('--input is not UTF-8 JSON');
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
    // Skip only records already stored so that a retried batch stays exit 0; repeats inside the batch meet the replay.
    const added = incoming.filter((r) => !existing.some((x) => same(x, r)));
    const merged = [...existing, ...added];
    const content = added.length ? render(merged) : null;
    const terms = [term('file-safety', 'pass', current ? 'owner-only regular file, locked' : 'absent; will be created 0600'),
      content !== null && Buffer.byteLength(content) > MAX_BYTES ? term('file-structure', 'fail', 'the written file would exceed 1 MiB')
        : term('file-structure', 'pass', current ? 'valid store' : 'new store'),
      ...ruleTerms([{ label: '', run: replay(merged) }])];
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

// A store's records, null when absent, or the Held error that stopped the read.
function readSnapshot(path, what) {
  try {
    return { records: checkParent(path) ? readStore(path, what)?.records ?? null : null };
  } catch (error) {
    if (!(error instanceof Held)) throw error;
    return { error };
  }
}
function resumeMode(o) {
  checkName(o.file, '--file');
  checkName(o.previous, '--previous');
  const base = { schemaVersion: 1, tool: 'decision-record', mode: 'resume', file: o.file, grantsAuthority: false };
  const current = readSnapshot(o.file, '--file');
  const previous = readSnapshot(o.previous, '--previous');
  const now = current.records ?? null;
  const before = previous.error ? null : previous.records ?? [];
  // Fail closed as a whole: nothing changed, every readable id unresolved with its last summary.
  const closed = (terms) => {
    const ids = [...new Set([...(now ?? []), ...(before ?? [])].map((r) => r.id))];
    const last = (id) => [...(before ?? []), ...(now ?? [])].findLast((r) => r.id === id).summary;
    const removed = now && before ? ids.filter((id) => !now.some((r) => r.id === id)) : [];
    return { out: { ...base, terms, changed: [], removed, pending: ids.map((id) => ({ id, state: 'unresolved', summary: last(id) })) },
      code: 2 };
  };
  const error = current.error ?? (now ? previous.error : new Held('file-safety', 'unknown', '--file is missing'));
  if (error) return closed(heldTerms(error));
  const prior = replay(before);
  const next = replay(now);
  const terms = [term('file-safety', 'pass', 'owner-only files'), term('file-structure', 'pass', 'valid store'),
    ...ruleTerms([{ label: '', run: next }, { label: 'previous ', run: prior }], prefixProblems(before, now))];
  if (!passing(terms)) return closed(terms);
  const old = new Map(prior.heads.map((h) => [h.id, h]));
  const changed = next.heads.filter((h) => !(old.has(h.id) && same(old.get(h.id), h)))
    .map((h) => ({ ...h, previousState: old.get(h.id)?.state ?? null }));
  const pending = next.heads.filter((h) => PENDING.includes(h.state)).map(({ id, state, summary }) => ({ id, state, summary }));
  return { out: { ...base, terms, changed, removed: [], pending }, code: 0 };
}

const FLAGS = { record: ['--file', '--input'], resume: ['--file', '--previous'] };
function parseArgs(argv) {
  const [mode, ...rest] = argv;
  if (!Object.hasOwn(FLAGS, mode)) throw new Usage('pass record or resume; use --help');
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
    // --help counts only alone or as <mode> --help; anywhere else it is a usage error.
    if (argv.length === 1 ? argv[0] === '--help' : argv.length === 2 && Object.hasOwn(FLAGS, argv[0]) && argv[1] === '--help') {
      io.stdout(help);
      return 0;
    }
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
