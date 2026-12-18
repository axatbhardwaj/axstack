// Read-only wait-record fact helper (read), hardened SSH readback plan helper (ssh-argv) and the Wait v2 writer (build).
import { constants, closeSync, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, readSync,
  realpathSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { gitArgv, gitEnv } from './git-argv.js';

const help = `Usage:
  bun --no-env-file scripts/wait-record.js read --thread <threadId> --run <nativeRunId> [--workspace <abs-path>]
      [--state-dir <abs-path>] [--host-for-test <host>]
  bun --no-env-file scripts/wait-record.js ssh-argv --host <host> --binding <abs-path> --thread <threadId> --run <runId>
      [--workspace <abs-path>]
  bun --no-env-file scripts/wait-record.js build --input FILE|- [--out <progress.md>] [--json]
  Run from cwd / so that no peer bunfig.toml or .env loads.

read (fact) finds the one progress.md whose "## Wait" v2 record belongs to --thread and --run, and prints
  {schemaVersion:1, host, path, runId, conditionId, recordType, sha256, mtime, hostReadAt, terms, record}.
  The compact receipt fields come before terms and record. terms are exactly, in order:
  inputs, scan-safety, discovery, file-safety, driver-binding, run-binding, schema ({term, state, evidence};
  state pass|fail|unknown|n/a). Skipped or absent roots are listed in discovery evidence.
  --thread         ^[A-Za-z0-9][A-Za-z0-9:._%@+-]{0,255}$ with no ".."
  --run            native activeRunId; same pattern as --thread
  --workspace      absolute path ^/[A-Za-z0-9._/@+-]+$ with no ".." segment; adds <git-common-dir>/axstack/runs/
                   when it is a Git checkout (a non-Git directory is skipped; a missing one holds)
  --state-dir      same path pattern; scans <state-dir>/coordinator-runs/*/progress.md (a streams.json there must
                   name --thread as owner) and <state-dir>/runs/*/progress.md. Defaults to ~/.local/state/axstack
                   when omitted, for local driver self-checks; ssh-argv always passes it explicitly.
  --host-for-test  test-only host label (default: short os.hostname()); VOA never passes it
  Scan limits: 5000 run dirs per root, 1 MiB per file, 64 MiB in total. Root, run dir and file must be
  non-symlinks owned by this uid and contained in the canonical root; bytes are read and hashed from one
  O_NOFOLLOW descriptor. A file that binds --thread (header or owner.threadId) and its run dir must not be
  group or world writable. File content never appears in evidence.
  Header grammar (outside code fences): ^(?:[-*] )?(?:\\*\\*)?(?:Driver|Coordinator)(?::\\*\\*|\\*\\*:|:)\\s+ then an
  optional "T3 thread " or "session " prefix and an identity token; the part before any "/<run>" suffix must
  equal --thread. More than one header line, or a matching record without one, fails driver-binding.
  A non-Archived same-owner file whose "## Wait" is prose-only, malformed, multi-fence, over 16 KiB, non-v2
  or lacks a valid runId is an indeterminate claim: discovery unknown, even beside a valid candidate.
  Status: Archived files are excluded unless their v2 record matches --thread and --run.

ssh-argv (plan) reads waitReadback[--host] from the --binding JSON file (regular, O_NOFOLLOW, this uid,
  no group/world permission bits) and prints {schemaVersion:1, host, environmentId, allowedHelperPaths, argv,
  timeoutMs:10000, maxStdoutBytes:65536, terms}. Run argv directly with cwd / and no shell.
  --host     one of io, iobook, iobox, iosatellite, axat-vps
  --binding  absolute path; entry {sshTarget, environmentId, bunPath, installedAxstackDir, installedAxstackDirs, stateDir}
             sshTarget ^[a-z0-9_-]+@[a-z0-9.-]+$; installedAxstackDirs is a non-empty list of every installed
             harness skill root, each ^/[A-Za-z0-9._/-]+$ with no ".." segment; installedAxstackDir is one of them
  argv       ssh -T with BatchMode=yes, StrictHostKeyChecking=yes, IdentitiesOnly=yes, ConnectTimeout=5,
             ConnectionAttempts=1, ServerAliveInterval=2, ServerAliveCountMax=2, ControlMaster=no,
             ControlPath=none, ClearAllForwardings=yes, PermitLocalCommand=no, RemoteCommand=none, SendEnv=-*,
             then -- <sshTarget> "cd / && /usr/bin/env -i PATH=/usr/bin:/bin '<bunPath>' --no-env-file
             '<installedAxstackDir>/scripts/wait-record.js' read --state-dir '<stateDir>' --thread ... --run ...".

"## Wait" record (one fenced JSON block, schemaVersion 2, at most 16 KiB, every string at most 1024 chars):
  common   schemaVersion:2, recordType "waiting-turn"|"closing", runId (native activeRunId), recordedAt (zoned ISO),
           owner {host, environmentId, threadId, threadLink}, conditionId, diagnosis, authority {scope, evidence},
           nextAction {action, mode, evidence}, wake {mechanism native-event|named-external-check|user-reply|none,
           id string|null, scope; a native-event id whose scope names a PR watch, or that is an http(s) URL
           or pr-N/pull#N, must be exactly https://<host.tld>/<owner>/<repo>/pull/<n> with no port, user,
           query, fragment or trailing slash}, lifetime {scope, expiresAt zoned ISO}, cleanupOwner {host, environmentId,
           threadId, threadLink}
  waiting-turn  waitKind active-worker|own-pr-ci-review|external-dependency|human-approval|explicit-pause|
           failed-interrupted|completed-cleanup|unknown, pause boolean (owner pause intent),
           dependency {kind, id, evidence[]}, lastMeaningfulProgress {at, evidence}, nextEligibleCheck zoned ISO|null;
           legacy snoozeUntil is rejected (snooze is native T3 state). Canonical non-null wake.id: PR url,
           scheduledTaskId, taskId or childThreadId.
  closing  outcome resolved|completed|cancelled|accepted-handoff, evidence[], cleanup[{id, scope,
           state absent|stopped|preserved-shared|unknown, receipt}]

build (writer) turns typed facts into one "## Wait" v2 record, so that no agent hand-writes the JSON.
  --input  one JSON object (- for stdin, at most 1 MiB, strict UTF-8 without BOM): every field of the record above
           except schemaVersion, which build supplies as 2. Keys are closed per recordType: an unknown key, a
           schemaVersion, a legacy snoozeUntil or a key of the other recordType is a fact problem.
  --out    absolute path of an existing progress.md: a regular file (not a symlink) owned by this uid, not group or
           world writable, at most 1 MiB of strict UTF-8, in a directory with the same rules. build replaces its one
           "## Wait" section (heading to the next # or ## heading) or appends one, and leaves every other byte as it
           was. It writes a temporary file in that directory, then renames it over --out, and only after read's own
           classifier finds the result as this owner's current record (one header binds owner.threadId, runId
           matches, no second "## Wait", no unmodeled HTML, not Archived). Without --out build writes nothing.
  --json   print {schemaVersion:1, tool:"wait-record", mode:"build", terms, grantsAuthority:false, record, section,
           path, written} instead of the section text (or, on a hold, "term state evidence" lines).
  Terms, in order: facts (validateWaitRecord plus the closed keys), target (n/a without --out) and write (n/a without
  --out). A missing or invalid fact exits 2 naming the fact, never its value, and writes nothing.
  The output never grants authority.

Side effects: read and ssh-argv none: read-only; keep no state; read runs read-only git rev-parse for --workspace;
  never uses SSH. build writes only --out (temporary file, then rename) and touches nothing else.
Exit codes: 0 one match with all 7 terms pass (ssh-argv: valid plan; build: record built and any --out written),
  1 usage or runtime error (build: input that is not one strict JSON object),
  2 hold or incomplete (any non-pass term, 0 or >1 matches, indeterminate claim, scan cap, invalid input).
`;

class Usage extends Error {}
export const TERM_IDS = ['inputs', 'scan-safety', 'discovery', 'file-safety', 'driver-binding', 'run-binding', 'schema'];
export const HOSTS = ['io', 'iobook', 'iobox', 'iosatellite', 'axat-vps'];
const MAX_DIRS = 5000;
export const MAX_FILE = 1024 * 1024;
const MAX_TOTAL = 64 * 1024 * 1024;
export const MAX_BLOCK = 16 * 1024;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const noDots = (v) => !v.includes('..');
const noDotSegment = (p) => p.split('/').every((s) => s !== '..');
export const validId = (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9:._%@+-]{0,255}$/.test(v) && noDots(v);
const validAbs = (v) => typeof v === 'string' && /^\/[A-Za-z0-9._/@+-]+$/.test(v) && noDotSegment(v);
const validDir = (v) => typeof v === 'string' && /^\/[A-Za-z0-9._/-]+$/.test(v) && noDotSegment(v);
const term = (name, state, evidence) => ({ term: name, state, evidence });

// ---- WR-5: schema v2 -----------------------------------------------------------------------
const pointer = (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9:/._#?=&%+@-]{0,1023}$/.test(v);
const instant = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v)
  && Number.isFinite(Date.parse(v));
const text = (v) => typeof v === 'string' && v.trim().length > 0;
const pointers = (v) => Array.isArray(v) && v.length > 0 && v.every(pointer);
const threadLink = (v) => typeof v === 'string' && (pointer(v) && v.startsWith('t3-thread://')
  || v.startsWith('<t3-thread://') && v.endsWith('>') && pointer(v.slice(1, -1)));
const identity = (o) => isObj(o) && HOSTS.includes(o.host) && pointer(o.environmentId) && pointer(o.threadId) && threadLink(o.threadLink);
const WAIT_KINDS = ['active-worker', 'own-pr-ci-review', 'external-dependency', 'human-approval', 'explicit-pause',
  'failed-interrupted', 'completed-cleanup', 'unknown'];
const MECHANISMS = ['native-event', 'named-external-check', 'user-reply', 'none'];
const OUTCOMES = ['resolved', 'completed', 'cancelled', 'accepted-handoff'];
const CLEANUP_STATES = ['absent', 'stopped', 'preserved-shared', 'unknown'];
const PR_SCOPE = /\b(?:pr|pull[- ]?request)(?:\s+#?\d+)?\s+watch\b|\bpr[-_ ]?watch\b|\bwatch_pull_request\b/i;
// The exact https://<host>/<owner>/<repo>/pull/<n> form that URL parsing leaves unchanged.
function canonicalPrUrl(id) {
  let u;
  try { u = new URL(id); } catch { return false; }
  return u.protocol === 'https:' && u.href === id && !u.username && !u.password && !u.port
    && !u.search && !u.hash && u.hostname.length <= 253
    && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(u.hostname)
    && !/^\d+$/.test(u.hostname.split('.').at(-1))
    && /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/pull\/[1-9]\d*$/.test(u.pathname);
}
// A native wake whose scope names a PR watch, or whose id is a URL or PR shorthand, must be the canonical
// PR URL. Scope words only ever add this requirement; other ids (schedule, task, child) stay opaque pointers.
function validWake(w) {
  if (!isObj(w) || !MECHANISMS.includes(w.mechanism) || !text(w.scope) || !(w.id === null || pointer(w.id))) return false;
  const prWatch = w.mechanism === 'native-event' && typeof w.id === 'string'
    && (PR_SCOPE.test(w.scope) || /^https?:\/\//i.test(w.id) || /^(?:pr|pull)[-#]\d+$/i.test(w.id));
  return !prWatch || canonicalPrUrl(w.id);
}
const longString = (v) => (typeof v === 'string' ? v.length > 1024 : Array.isArray(v) || isObj(v) ? Object.values(v).some(longString) : false);

// Returns problem field names only, never field values.
export function validateWaitRecord(r) {
  if (!isObj(r)) return ['record is not an object'];
  const checks = [
    ['schemaVersion', r.schemaVersion === 2], ['recordType', ['waiting-turn', 'closing'].includes(r.recordType)],
    ['runId', validId(r.runId)], ['recordedAt', instant(r.recordedAt)], ['owner', identity(r.owner)],
    ['conditionId', pointer(r.conditionId)], ['diagnosis', text(r.diagnosis)],
    ['authority', isObj(r.authority) && text(r.authority.scope) && pointer(r.authority.evidence)],
    ['nextAction', isObj(r.nextAction) && text(r.nextAction.action) && text(r.nextAction.mode) && pointer(r.nextAction.evidence)],
    ['wake', validWake(r.wake)],
    ['lifetime', isObj(r.lifetime) && text(r.lifetime.scope) && instant(r.lifetime.expiresAt)],
    ['cleanupOwner', identity(r.cleanupOwner)], ['string length', !longString(r)],
  ];
  if (r.recordType === 'waiting-turn') {
    checks.push(['waitKind', WAIT_KINDS.includes(r.waitKind)], ['pause', typeof r.pause === 'boolean'],
      ['dependency', isObj(r.dependency) && text(r.dependency.kind) && pointer(r.dependency.id) && pointers(r.dependency.evidence)],
      ['lastMeaningfulProgress', isObj(r.lastMeaningfulProgress) && instant(r.lastMeaningfulProgress.at)
        && pointer(r.lastMeaningfulProgress.evidence)],
      ['nextEligibleCheck', r.nextEligibleCheck === null || instant(r.nextEligibleCheck)],
      ['snoozeUntil (legacy key; snooze is native T3 state)', !Object.hasOwn(r, 'snoozeUntil')]);
  } else if (r.recordType === 'closing') {
    checks.push(['outcome', OUTCOMES.includes(r.outcome)], ['evidence', pointers(r.evidence)],
      ['cleanup', Array.isArray(r.cleanup) && r.cleanup.every((c) => isObj(c) && pointer(c.id) && text(c.scope)
        && CLEANUP_STATES.includes(c.state) && pointer(c.receipt))]);
  }
  return checks.filter(([, ok]) => !ok).map(([name]) => name);
}

// ---- WR-3: Markdown structure --------------------------------------------------------------
// One pass over raw lines, never rewriting them, in this order: an open fence hides lines until a
// closer with its marker character and at least its length; an open HTML comment block hides lines
// through the one holding "-->"; a fence opener (even with comment markers in its info string) opens a
// fence; a line starting with "<!--" opens a comment block; anything else is visible. Visible lines
// carry hasComment (any comment marker) and html (a line-start HTML block this parser does not model).
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HTML_START = /^ {0,3}<(?:[A-Za-z][A-Za-z0-9-]*(?:[\s/>]|$)|\/[A-Za-z]|[?!])/;
export function parseMarkdown(markdown) {
  const lines = markdown.split('\n');
  const visible = [];
  const fences = [];
  let fence = null;
  let comment = false;
  lines.forEach((raw, index) => {
    // A CRLF line is matched without its \r; raw keeps the original bytes.
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (fence) {
      const close = line.match(FENCE);
      if (close && /^[ \t]*$/.test(close[2]) && close[1][0] === fence.marker[0] && close[1].length >= fence.marker.length) {
        fences.push({ index: fence.index, info: fence.info, body: lines.slice(fence.index + 1, index).join('\n') });
        fence = null;
      }
      return;
    }
    if (comment) { comment = !line.includes('-->'); return; }
    const open = line.match(FENCE);
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) { fence = { index, marker: open[1], info: open[2].trim() }; return; }
    if (/^ {0,3}<!--/.test(line)) { comment = !line.includes('-->'); return; }
    visible.push({ line, raw, index, hasComment: line.includes('<!--') || line.includes('-->'), html: HTML_START.test(line) });
  });
  if (fence) fences.push({ index: fence.index, info: fence.info, body: null });
  return { lines, visible, fences };
}
export const HEADER = /^(?:[-*] )?(?:\*\*)?(?:Driver|Coordinator)(?::\*\*|\*\*:|:)\s+/;
const headersOf = ({ visible }) => visible.flatMap(({ line, index, hasComment }) => {
  const m = line.match(HEADER);
  if (!m) return [];
  const rest = line.slice(m[0].length).replace(/^(?:T3 thread |session )/, '').replace(/^`/, '');
  const token = rest.match(/^[A-Za-z0-9:._%@+/-]+/)?.[0];
  return [{ index, line, identity: token ? token.split('/')[0] : null, hasComment }];
});
// Every visible Driver:/Coordinator: header line, with its bound identity (or null) and comment flag.
export const bindingHeaders = (markdown) => headersOf(parseMarkdown(markdown));
function sectionOf({ lines, visible, fences }) {
  const headings = visible.filter(({ line }) => /^## Wait[ \t]*\r?$/.test(line));
  if (headings.length !== 1) return { headings: headings.length, blocks: [] };
  const start = headings[0].index;
  const end = visible.find(({ line, index }) => index > start && /^#{1,2} /.test(line))?.index ?? lines.length;
  const blocks = fences.filter((f) => f.index > start && f.index < end && /^(?:json)?$/.test(f.info)).map((f) => f.body);
  return { headings: 1, start, end, blocks };
}
// The single visible "## Wait" section: heading count and its visible JSON fence bodies (null = unclosed).
export const waitSection = (markdown) => sectionOf(parseMarkdown(markdown));
const STATUS_ARCHIVED = /^(?:[-*] )?(?:\*\*)?Status(?::\*\*|\*\*:|:)\s+`?Archived\b/;

// Classifies one file for (thread, run). null = unrelated to --thread. headers and bound are header lists.
export function classify(markdown, thread, run) {
  const parsed = parseMarkdown(markdown);
  const headers = headersOf(parsed);
  const bound = headers.filter((h) => h.identity === thread);
  const wait = sectionOf(parsed);
  let record = null;
  let why = null;
  if (wait.headings === 0) why = 'none';
  else if (wait.headings > 1) why = 'more than one ## Wait heading';
  else if (wait.blocks.length !== 1 || wait.blocks[0] === null) why = wait.blocks.length ? 'not exactly one closed JSON fence' : 'prose-only ## Wait';
  else if (Buffer.byteLength(wait.blocks[0]) > MAX_BLOCK) why = '## Wait block over 16 KiB';
  else {
    try { record = JSON.parse(wait.blocks[0]); } catch { why = 'malformed ## Wait JSON'; }
    if (!why && (!isObj(record) || record.schemaVersion !== 2)) why = 'non-v2 ## Wait';
    else if (!why && !validId(record.runId)) why = 'missing or invalid runId';
  }
  const ownerMatch = isObj(record) && isObj(record.owner) && record.owner.threadId === thread;
  if (!bound.length && !ownerMatch) return null;
  const base = { headers, bound, record, why };
  // An HTML block can hide or expose lines in ways this parser does not model, so its visibility is unknown.
  const html = wait.headings ? parsed.visible.filter((v) => v.html).map((v) => v.index + 1) : [];
  if (html.length) return { ...base, kind: 'indeterminate', why: `unmodeled HTML outside code fences at line ${html.join(', ')}` };
  if (why === 'none') return { ...base, kind: 'none' };
  const matches = !why && ownerMatch && record.runId === run;
  if (parsed.visible.some(({ line }) => STATUS_ARCHIVED.test(line))) return { ...base, kind: matches ? 'candidate' : 'excluded' };
  return { ...base, kind: why ? 'indeterminate' : matches ? 'candidate' : 'other' };
}

// ---- WR-4: bounded, no-follow file reads ---------------------------------------------------
class Unsafe extends Error {}
const fdPath = (fd) => readlinkSync(`/proc/self/fd/${fd}`);
const within = (root, path) => path.startsWith(`${root}/`);
function readUpTo(fd, length) {
  const bytes = Buffer.alloc(length);
  let size = 0;
  while (size < length) {
    const got = readSync(fd, bytes, size, length - size, null);
    if (!got) break;
    size += got;
  }
  return bytes.subarray(0, size);
}
// Opens dirFd/name without following a final symlink; null when absent.
function readBelow(dirFd, name, root, budget) {
  let fd;
  try {
    fd = openSync(`/proc/self/fd/${dirFd}/${name}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Unsafe(`${name}: ${error.code === 'ELOOP' ? 'symlink' : error.code ?? 'open failed'}`);
  }
  try {
    const st = fstatSync(fd);
    const path = fdPath(fd);
    if (!st.isFile()) throw new Unsafe(`${path}: not a regular file`);
    if (st.uid !== process.getuid()) throw new Unsafe(`${path}: not owned by this uid`);
    if (!within(root, path)) throw new Unsafe(`${path}: outside canonical root`);
    if (st.size > MAX_FILE) throw new Unsafe(`${path}: over 1 MiB`);
    budget.bytes += st.size;
    if (budget.bytes > MAX_TOTAL) throw new Unsafe('scan read cap of 64 MiB reached');
    const bytes = readUpTo(fd, st.size + 1);
    if (bytes.length > st.size) throw new Unsafe(`${path}: grew while reading`);
    return { path, bytes, mode: st.mode, mtime: st.mtime };
  } finally {
    closeSync(fd);
  }
}
// Walk one component at a time through the pinned parent fd, so that a
// concurrent rename cannot substitute a symlink between inspection and open.
function openDirectory(path) {
  try {
    return openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch (error) {
    throw new Unsafe(`${path}: ${error.code ?? 'directory open failed'}`);
  }
}
function openCanonical(path) {
  let fd = openDirectory('/');
  for (const name of path.slice(1).split('/')) {
    const parent = fd;
    try {
      fd = openDirectory(`/proc/self/fd/${parent}/${name}`);
    } finally {
      closeSync(parent);
    }
  }
  return fd;
}
// Opens a root directory without following it; null when absent.
function openRoot(path) {
  let st;
  try { st = lstatSync(path); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Unsafe(`${path}: ${error.code}`);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Unsafe(`${path}: root is a symlink or not a directory`);
  const canonical = join(realpathSync(dirname(path)), basename(path));
  const fd = openCanonical(canonical);
  const real = fstatSync(fd);
  if (real.dev !== st.dev || real.ino !== st.ino || real.uid !== process.getuid()) {
    closeSync(fd);
    throw new Unsafe(`${path}: root changed or not owned by this uid`);
  }
  return { fd, canonical };
}

function scanRoot(rootPath, kind, ctx) {
  let root;
  try { root = openRoot(rootPath); } catch (error) {
    if (error instanceof Unsafe) return void ctx.unsafe.push(error.message);
    throw error;
  }
  if (!root) return void ctx.skipped.push(`${kind}: absent`);
  try {
    const names = readdirSync(`/proc/self/fd/${root.fd}`).sort();
    if (names.length > MAX_DIRS) return void ctx.unsafe.push(`${kind}: more than ${MAX_DIRS} run dirs`);
    ctx.scanned.push(`${kind}: ${names.length} entries`);
    for (const name of names) {
      if (name.startsWith('.')) continue;
      try { scanRun(root, name, kind, ctx); } catch (error) {
        if (error instanceof Unsafe) ctx.unsafe.push(error.message);
        else throw error;
      }
    }
  } finally {
    closeSync(root.fd);
  }
}
function scanRun(root, name, kind, ctx) {
  const path = `/proc/self/fd/${root.fd}/${name}`;
  let entry;
  try { entry = lstatSync(path); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw new Unsafe(`${path}: ${error.code}`);
  }
  if (entry.isSymbolicLink()) throw new Unsafe(`${root.canonical}/${name}: run dir is a symlink`);
  if (!entry.isDirectory()) return;
  const dirFd = openDirectory(path);
  try {
    const dir = fstatSync(dirFd);
    const dirPath = fdPath(dirFd);
    if (dir.uid !== process.getuid()) throw new Unsafe(`${dirPath}: not owned by this uid`);
    if (!within(root.canonical, dirPath)) throw new Unsafe(`${dirPath}: outside canonical root`);
    const file = readBelow(dirFd, 'progress.md', root.canonical, ctx.budget);
    if (!file) return;
    const c = classify(file.bytes.toString('utf8'), ctx.thread, ctx.run);
    if (!c) return;
    if (((file.mode | dir.mode) & 0o022) !== 0) ctx.modeFails.push(file.path);
    ctx.binding += 1;
    if (c.headers.length > 1) ctx.bindFails.push(`${file.path}: more than one Driver/Coordinator header`);
    if (kind === 'coordinator-runs') {
      const streams = readBelow(dirFd, 'streams.json', root.canonical, ctx.budget);
      let owner;
      try { owner = streams && JSON.parse(streams.bytes.toString('utf8'))?.owner?.threadId; } catch { owner = undefined; }
      if (streams && owner === undefined) ctx.bindUnknown.push(`${file.path}: streams.json owner unreadable`);
      else if (streams && owner !== ctx.thread) ctx.bindFails.push(`${file.path}: streams.json owner is not --thread`);
    }
    if (c.kind === 'indeterminate') ctx.indeterminate.push(`${file.path}: ${c.why}`);
    if (c.kind === 'candidate') {
      if (!c.bound.length) ctx.bindFails.push(`${file.path}: matching ## Wait without a bound Driver/Coordinator header`);
      ctx.candidates.push({ ...file, record: c.record });
    }
  } finally {
    closeSync(dirFd);
  }
}

// ---- read -----------------------------------------------------------------------------------
function envelope(host, terms, hit = null) {
  const ok = hit && terms.at(-1).state === 'pass';
  return { schemaVersion: 1, host, path: hit?.path ?? null, runId: ok ? hit.record.runId : null,
    conditionId: ok ? hit.record.conditionId : null, recordType: ok ? hit.record.recordType : null,
    sha256: hit ? new Bun.CryptoHasher('sha256').update(hit.bytes).digest('hex') : null,
    mtime: hit ? hit.mtime.toISOString() : null, hostReadAt: new Date().toISOString(), terms, record: ok ? hit.record : null };
}
// True when dir or an ancestor has a .git entry, or one cannot be ruled out.
function gitAncestor(dir) {
  for (let at = dir; ; at = dirname(at)) {
    try { lstatSync(join(at, '.git')); return true; } catch (error) { if (error.code !== 'ENOENT') return true; }
    if (at === '/') return false;
  }
}
// {dir} for a Git checkout, {nonGit} only when Git and the filesystem both confirm it, else {error}.
function gitCommonDir(workspace) {
  const r = Bun.spawnSync(gitArgv('-C', workspace, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    { env: gitEnv(), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 10000 });
  if (r.exitCode === 0) return { dir: r.stdout.toString().trim() };
  if (r.exitCode === 128 && /not a git repository/i.test(r.stderr.toString()) && !gitAncestor(workspace)) return { nonGit: true };
  return { error: `Git metadata lookup failed (exit ${r.exitCode ?? 'timeout'})` };
}
function readCommand(o, print) {
  if (!('--thread' in o) || !('--run' in o)) throw new Usage('read needs --thread <threadId> and --run <nativeRunId>');
  const host = o['--host-for-test'] ?? hostname().split('.')[0];
  const stateDir = o['--state-dir'] ?? join(homedir(), '.local/state/axstack');
  const bad = [['--thread', validId(o['--thread'])], ['--run', validId(o['--run'])],
    ['--workspace', !('--workspace' in o) || validAbs(o['--workspace'])], ['--state-dir', validAbs(stateDir)],
    ['--host-for-test', /^[a-z0-9][a-z0-9-]{0,62}$/.test(host)]].filter(([, ok]) => !ok).map(([flag]) => flag);
  if (bad.length) {
    const rest = TERM_IDS.slice(1).map((id) => term(id, 'unknown', 'inputs failed; nothing was read'));
    print(envelope(host, [term('inputs', 'fail', `invalid ${bad.join(', ')}`), ...rest]));
    return 2;
  }
  const ctx = { thread: o['--thread'], run: o['--run'], budget: { bytes: 0 }, unsafe: [], skipped: [], scanned: [], modeFails: [],
    bindFails: [], bindUnknown: [], indeterminate: [], candidates: [], binding: 0 };
  let workspaceHold = null;
  if ('--workspace' in o) {
    let isDir = false;
    try { isDir = statSync(o['--workspace']).isDirectory(); } catch { isDir = false; }
    const git = isDir ? gitCommonDir(o['--workspace']) : null;
    if (!git) workspaceHold = '--workspace is missing or inaccessible';
    else if (git.dir) scanRoot(join(git.dir, 'axstack/runs'), 'git-runs', ctx);
    else if (git.nonGit) ctx.skipped.push('git-runs: non-Git workspace');
    else workspaceHold = git.error;
  } else ctx.skipped.push('git-runs: no --workspace');
  scanRoot(join(stateDir, 'coordinator-runs'), 'coordinator-runs', ctx);
  scanRoot(join(stateDir, 'runs'), 'runs', ctx);

  const one = ctx.candidates.length === 1 ? ctx.candidates[0] : null;
  const roots = [...ctx.scanned, ...ctx.skipped].join('; ');
  const discovery = workspaceHold ? term('discovery', 'unknown', `${workspaceHold}; ${roots}`)
    : ctx.unsafe.length ? term('discovery', 'unknown', `scan incomplete; ${roots}`)
      : ctx.indeterminate.length ? term('discovery', 'unknown', `indeterminate same-owner claim: ${ctx.indeterminate.join('; ')}`)
        : one ? term('discovery', 'pass', `1 candidate; ${roots}`)
          : term('discovery', 'unknown', `${ctx.candidates.length} candidates for (--thread, --run); ${roots}`);
  const problems = one ? validateWaitRecord(one.record) : [];
  const terms = [
    term('inputs', 'pass', 'thread, run and paths match their allowlists'),
    ctx.unsafe.length ? term('scan-safety', 'unknown', ctx.unsafe.join('; ')) : term('scan-safety', 'pass', `${ctx.budget.bytes} bytes read`),
    discovery,
    ctx.modeFails.length ? term('file-safety', 'fail', `group/world writable: ${ctx.modeFails.join('; ')}`)
      : ctx.binding ? term('file-safety', 'pass', `${ctx.binding} bound files private`) : term('file-safety', 'n/a', 'no file binds --thread'),
    ctx.bindFails.length ? term('driver-binding', 'fail', ctx.bindFails.join('; '))
      : ctx.bindUnknown.length ? term('driver-binding', 'unknown', ctx.bindUnknown.join('; '))
        : one ? term('driver-binding', 'pass', `${one.path}: one header binds --thread`) : term('driver-binding', 'n/a', 'no single candidate'),
    one ? term('run-binding', 'pass', 'owner.threadId and runId match') : term('run-binding', 'unknown', 'no single candidate'),
    !one ? term('schema', 'unknown', 'no single candidate')
      : problems.length ? term('schema', 'fail', `invalid: ${problems.join(', ')}`) : term('schema', 'pass', 'schemaVersion 2'),
  ];
  print(envelope(host, terms, one));
  return terms.every((t) => t.state === 'pass') ? 0 : 2;
}

// ---- WR-6: ssh-argv -------------------------------------------------------------------------
const SSH_OPTIONS = ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'IdentitiesOnly=yes', 'ConnectTimeout=5', 'ConnectionAttempts=1',
  'ServerAliveInterval=2', 'ServerAliveCountMax=2', 'ControlMaster=no', 'ControlPath=none', 'ClearAllForwardings=yes',
  'PermitLocalCommand=no', 'RemoteCommand=none', 'SendEnv=-*'];
function readBinding(path) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (error) {
    throw new Unsafe(`binding: ${error.code === 'ELOOP' ? 'symlink' : error.code ?? 'open failed'}`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid() || (st.mode & 0o077) !== 0 || st.size > MAX_FILE) {
      throw new Unsafe('binding must be a regular 0600 file owned by this uid, at most 1 MiB');
    }
    try { return JSON.parse(readUpTo(fd, st.size).toString('utf8')); } catch { throw new Unsafe('binding is not JSON'); }
  } finally {
    closeSync(fd);
  }
}
function sshArgvCommand(o, print) {
  for (const flag of ['--host', '--binding', '--thread', '--run']) if (!(flag in o)) throw new Usage(`ssh-argv needs ${flag}`);
  const host = o['--host'];
  const hold = (terms) => { print({ schemaVersion: 1, host, terms }); return 2; };
  const bad = [['--host', HOSTS.includes(host)], ['--binding', validAbs(o['--binding'])], ['--thread', validId(o['--thread'])],
    ['--run', validId(o['--run'])], ['--workspace', !('--workspace' in o) || validAbs(o['--workspace'])]]
    .filter(([, ok]) => !ok).map(([flag]) => flag);
  if (bad.length) return hold([term('inputs', 'fail', `invalid ${bad.join(', ')}`), term('binding', 'unknown', 'not read'), term('entry', 'unknown', 'not read')]);
  const inputs = term('inputs', 'pass', 'host, binding path, thread, run and workspace match their allowlists');
  let doc;
  try { doc = readBinding(o['--binding']); } catch (error) {
    if (error instanceof Unsafe) return hold([inputs, term('binding', 'fail', error.message), term('entry', 'unknown', 'not read')]);
    throw error;
  }
  const binding = term('binding', 'pass', 'regular private file owned by this uid');
  const e = isObj(doc?.waitReadback) && Object.hasOwn(doc.waitReadback, host) ? doc.waitReadback[host] : null;
  const dirs = isObj(e) && Array.isArray(e.installedAxstackDirs) ? e.installedAxstackDirs : [];
  const problems = !isObj(e) ? [`waitReadback.${host} missing`] : [['sshTarget', typeof e.sshTarget === 'string' && /^[a-z0-9_-]+@[a-z0-9.-]+$/.test(e.sshTarget)],
    ['environmentId', validId(e.environmentId)], ['bunPath', validDir(e.bunPath)], ['stateDir', validDir(e.stateDir)],
    ['installedAxstackDirs', dirs.length > 0 && dirs.every(validDir)],
    ['installedAxstackDir', validDir(e.installedAxstackDir) && dirs.includes(e.installedAxstackDir)]].filter(([, ok]) => !ok).map(([k]) => k);
  if (problems.length) return hold([inputs, binding, term('entry', 'fail', `invalid ${problems.join(', ')}`)]);
  const q = (value) => `'${value}'`;
  const remote = [`cd / && /usr/bin/env -i PATH=/usr/bin:/bin ${q(e.bunPath)} --no-env-file ${q(`${e.installedAxstackDir}/scripts/wait-record.js`)} read`,
    `--state-dir ${q(e.stateDir)} --thread ${q(o['--thread'])} --run ${q(o['--run'])}`,
    ...('--workspace' in o ? [`--workspace ${q(o['--workspace'])}`] : [])].join(' ');
  print({ schemaVersion: 1, host, environmentId: e.environmentId, allowedHelperPaths: dirs.map((d) => `${d}/scripts/wait-record.js`),
    argv: ['ssh', '-T', ...SSH_OPTIONS.flatMap((opt) => ['-o', opt]), '--', e.sshTarget, remote], timeoutMs: 10000, maxStdoutBytes: 65536,
    terms: [inputs, binding, term('entry', 'pass', `waitReadback.${host} valid; installedAxstackDir is listed`)] });
  return 0;
}

// ---- build: typed facts in, one Wait v2 record out -------------------------------------------------
const COMMON_KEYS = ['recordType', 'runId', 'recordedAt', 'owner', 'conditionId', 'diagnosis', 'authority', 'nextAction', 'wake',
  'lifetime', 'cleanupOwner'];
const RECORD_KEYS = {
  'waiting-turn': [...COMMON_KEYS, 'waitKind', 'pause', 'dependency', 'lastMeaningfulProgress', 'nextEligibleCheck'],
  closing: [...COMMON_KEYS, 'outcome', 'evidence', 'cleanup'],
};
const WHO_KEYS = ['host', 'environmentId', 'threadId', 'threadLink'];
const NESTED_KEYS = { owner: WHO_KEYS, cleanupOwner: WHO_KEYS, authority: ['scope', 'evidence'], nextAction: ['action', 'mode', 'evidence'],
  wake: ['mechanism', 'id', 'scope'], lifetime: ['scope', 'expiresAt'], dependency: ['kind', 'id', 'evidence'],
  lastMeaningfulProgress: ['at', 'evidence'] };
const NAMED_KEYS = new Set([...RECORD_KEYS['waiting-turn'], ...RECORD_KEYS.closing, 'schemaVersion', 'snoozeUntil']);
const strictText = (bytes) => {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return null;
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
};
// Problem names only: a known field name or a fixed phrase, never an input value or an unknown key's name.
function factProblems(facts, record) {
  const allowed = RECORD_KEYS[facts.recordType] ?? RECORD_KEYS['waiting-turn'];
  const problems = Object.keys(facts).filter((k) => !allowed.includes(k))
    .map((k) => (k === 'schemaVersion' ? 'schemaVersion (build supplies it)' : NAMED_KEYS.has(k) ? k : 'an unknown key'));
  for (const [name, keys] of Object.entries(NESTED_KEYS)) {
    if (isObj(facts[name]) && Object.keys(facts[name]).some((k) => !keys.includes(k))) problems.push(`${name} has an unknown key`);
  }
  const cleanupKeys = ['id', 'scope', 'state', 'receipt'];
  if (Array.isArray(facts.cleanup) && facts.cleanup.some((c) => isObj(c) && Object.keys(c).some((k) => !cleanupKeys.includes(k)))) {
    problems.push('cleanup has an unknown key');
  }
  problems.push(...validateWaitRecord(record).map(String));
  return [...new Set(problems)];
}
export const waitSectionText = (record) => `## Wait\n\n\`\`\`json\n${JSON.stringify(record, null, 2)}\n\`\`\`\n`;
// Replaces the one "## Wait" section (heading to the next # or ## heading) or appends one; other bytes stay as they were.
function withSection(text, section) {
  const wait = waitSection(text);
  if (wait.headings > 1) return null;
  if (wait.headings === 0) return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}\n${section}`;
  const lines = text.split('\n');
  const prefix = lines.slice(0, wait.start).map((l) => `${l}\n`).join('');
  return wait.end < lines.length ? `${prefix}${section}\n${lines.slice(wait.end).join('\n')}` : `${prefix}${section}`;
}
const privateNode = (st, kind) => st[kind]() && !st.isSymbolicLink() && st.uid === process.getuid() && (st.mode & 0o022) === 0;
// Reads --out under the target rules and plans the new text; returns {fail} or {text, next, st}.
function planTarget(path, record) {
  if (!validAbs(path)) return { fail: '--out must be an absolute path with no .. segment' };
  let dirSt;
  let st;
  try { dirSt = lstatSync(dirname(path)); st = lstatSync(path); } catch { return { fail: '--out or its directory is missing' }; }
  if (!privateNode(dirSt, 'isDirectory')) return { fail: '--out directory must be a real directory of this uid, not group or world writable' };
  if (!privateNode(st, 'isFile') || st.size > MAX_FILE) return { fail: '--out must be a regular file of this uid, not group or world writable, at most 1 MiB' };
  let bytes;
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = fstatSync(fd);
    if (opened.ino !== st.ino || opened.dev !== st.dev) return { fail: '--out changed while it was read' };
    bytes = readUpTo(fd, MAX_FILE + 1);
  } catch {
    return { fail: '--out could not be read' };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const text = strictText(bytes);
  if (text === null) return { fail: '--out is not strict UTF-8 without BOM' };
  const next = withSection(text, waitSectionText(record));
  if (next === null) return { fail: '--out has more than one ## Wait heading' };
  if (Buffer.byteLength(next) > MAX_FILE) return { fail: '--out would exceed 1 MiB' };
  const found = classify(next, record.owner.threadId, record.runId);
  if (found?.kind !== 'candidate') {
    return { fail: `read would not find this record: ${found ? found.why ?? found.kind : 'no header binds owner.threadId'}` };
  }
  // read's driver-binding term: exactly one Driver/Coordinator header, and it binds owner.threadId.
  if (found.headers.length !== 1 || found.bound.length !== 1) {
    return { fail: 'read would not find this record: --out needs exactly one header and it must bind owner.threadId' };
  }
  return { next, st };
}
// Temporary file in the same directory, fsync, identity recheck, then rename over --out.
function writeAtomically(path, plan) {
  const { next, st } = plan;
  const tmpPath = join(dirname(path), `.${basename(path)}.build-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.tmp`);
  let fd;
  try {
    fd = openSync(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    const data = Buffer.from(next);
    for (let off = 0; off < data.length;) off += writeSync(fd, data, off, data.length - off);
    fchmodSync(fd, st.mode & 0o755);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    const now = lstatSync(path);
    if (now.ino !== st.ino || now.dev !== st.dev || now.size !== st.size || now.mtimeMs !== st.mtimeMs) throw new Unsafe('--out changed while building');
    renameSync(tmpPath, path);
    return null;
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(tmpPath); } catch { /* the temporary file may not exist */ }
    return error instanceof Unsafe ? error.message : 'the temporary file could not be written or renamed';
  }
}
function readFacts(source) {
  let bytes;
  try { bytes = readFileSync(source === '-' ? 0 : source); } catch { throw new Usage('--input could not be read'); }
  if (bytes.length > MAX_FILE) throw new Usage('--input is over 1 MiB');
  const text = strictText(bytes);
  if (text === null) throw new Usage('--input is not strict UTF-8 without BOM');
  let facts;
  try { facts = JSON.parse(text); } catch { throw new Usage('--input is not JSON'); }
  if (!isObj(facts)) throw new Usage('--input must be one JSON object');
  return facts;
}
function buildCommand(args, io) {
  /** @type {{json: boolean, input?: string, out?: string}} */
  const o = { json: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json' && !o.json) { o.json = true; continue; }
    const key = { '--input': 'input', '--out': 'out' }[args[i]];
    if (!key || key in o || args[i + 1] === undefined) throw new Usage(`unexpected, duplicate or valueless argument ${args[i]}; use --help`);
    o[key] = args[++i];
  }
  if (o.input === undefined) throw new Usage('build needs --input');
  const facts = readFacts(o.input);
  const { schemaVersion: _supplied, ...rest } = facts;
  const record = { schemaVersion: 2, ...rest };
  const problems = factProblems(facts, record);
  if (!problems.length && Buffer.byteLength(JSON.stringify(record, null, 2)) > MAX_BLOCK) problems.push('record over 16 KiB');
  const terms = [problems.length ? term('facts', 'fail', `missing or invalid: ${problems.join(', ')}`)
    : term('facts', 'pass', 'validateWaitRecord accepts the record and every key is known')];
  let written = false;
  if (o.out === undefined) terms.push(term('target', 'n/a', 'no --out'), term('write', 'n/a', 'no --out'));
  else if (problems.length) terms.push(term('target', 'unknown', 'not read: facts failed'), term('write', 'n/a', 'nothing written'));
  else {
    const plan = planTarget(o.out, record);
    if (plan.fail) terms.push(term('target', 'fail', plan.fail), term('write', 'n/a', 'nothing written'));
    else {
      terms.push(term('target', 'pass', 'safe file; read would find this record'));
      const failure = writeAtomically(o.out, plan);
      written = !failure;
      terms.push(failure ? term('write', 'fail', failure) : term('write', 'pass', 'temporary file renamed over --out'));
    }
  }
  const ok = terms.every((t) => t.state === 'pass' || t.state === 'n/a');
  const section = problems.length ? null : waitSectionText(record);
  if (o.json) {
    io.stdout(`${JSON.stringify({ schemaVersion: 1, tool: 'wait-record', mode: 'build', terms, grantsAuthority: false,
      record: problems.length ? null : record, section, path: o.out ?? null, written })}\n`);
  } else io.stdout(ok ? section : `${terms.map((t) => `${t.term} ${t.state} ${JSON.stringify(t.evidence)}`).join('\n')}\n`);
  return ok ? 0 : 2;
}

const FLAGS = {
  read: ['--thread', '--run', '--workspace', '--state-dir', '--host-for-test'],
  'ssh-argv': ['--host', '--binding', '--thread', '--run', '--workspace'],
};
function parse(sub, argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    if (!FLAGS[sub].includes(flag)) throw new Usage(`unexpected argument ${flag}; use --help`);
    if (flag in options) throw new Usage(`duplicate ${flag}`);
    if (argv[i + 1] === undefined) throw new Usage(`missing value for ${flag}`);
    options[flag] = argv[i + 1];
  }
  return options;
}

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  const print = (value) => io.stdout(`${JSON.stringify(value)}\n`);
  try {
    if (argv.includes('--help')) { io.stdout(help); return 0; }
    const sub = argv[0];
    if (sub === 'build') return buildCommand(argv.slice(1), io);
    if (!FLAGS[sub]) throw new Usage(`pass read or ssh-argv; use --help`);
    const options = parse(sub, argv.slice(1));
    return sub === 'read' ? readCommand(options, print) : sshArgvCommand(options, print);
  } catch (error) {
    io.stderr(`wait-record error: ${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
