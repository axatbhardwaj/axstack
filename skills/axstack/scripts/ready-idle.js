// Read-only ready-idle check: lists tickets whose dependencies merged but which have no running author, reviewer
// or Council child, from saved inputs. Children match by exact ticket id only, never by title. It never grants
// authority and makes no T3, network or Git call.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { time } from './fleet.js';

export const ROLES = ['author', 'reviewer', 'council', 'sweeper', 'other'];
export const BUSY_ROLES = ['author', 'reviewer', 'council'];
// T3 task statuses, as launch-check.js and the review-manager t3_thread_list filter use them.
export const ACTIVE_STATUSES = ['preparing', 'queued', 'starting', 'running', 'waiting'];
export const STOPPED_STATUSES = ['idle', 'completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'];
export const TERM_IDS = ['snapshot', 'children', 'merged', 'ready-idle'];
export const FRESH_MS = 10 * 60 * 1000;
const SKEW_MS = 60 * 1000;
const MAX_BYTES = 1024 * 1024;

const help = `Usage:
  bun skills/axstack/scripts/ready-idle.js list --map FILE --children FILE --merged FILE [--now ISO] [--json]

list prints the tickets that are ready but idle: not merged, every dependency merged, and no running author,
reviewer or council child for that exact ticket id.

Flags:
  --map FILE       The ticket map ticket-check reads. Only tickets[].id and tickets[].dependencies are read:
                   ids are unique grammar ids (see Ids); dependencies
                   are unique map ticket ids other than the ticket itself and must be acyclic.
  --children FILE  {format:"axstack-children/1", capturedAt:ISO, children:[{ticket, role, status, run}]}, which the
                   driver saves from its own task_status and t3_thread_list reads. ticket is an exact map id; role
                   is author|reviewer|council|sweeper|other; status is the T3 task status. run, titles and any
                   other field are not read and never printed. A child is never matched by title.
  --merged FILE    {format:"axstack-merged/1", tickets:[id, ...]}.
  Ids:             every id in all three files matches ^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$ exactly and is not
                   "none" or "unknown" in any letter case. Nothing is trimmed or normalised and matching is
                   case-sensitive. Any other id is invalid input (exit 1), except a child with a missing or
                   non-string ticket, which is unknown.
  --now ISO        The clock for freshness (default: the current time).
  --json           Print the JSON report instead of the one text line.
  --help           Show this help.

Running statuses: ${ACTIVE_STATUSES.join(' ')}. Stopped statuses: ${STOPPED_STATUSES.join(' ')}.
  A ticket is busy only while an author, reviewer or council child for its exact id has a running status.
Times: capturedAt and --now are ISO times with Z or a +HH:MM offset, read by fleet.js time(); impossible dates
  such as 2026-02-30 are not times. An invalid capturedAt is unknown; an invalid --now is invalid input.
Freshness: capturedAt must be at most 10 minutes before --now and at most 1 minute after it, else snapshot is unknown.
Terms, in order (state pass|fail|unknown):
  snapshot    capturedAt parses and is fresh.
  children    every child is an object with a map ticket id, a known role and a known status.
  merged      every merged id is a map ticket.
  ready-idle  pass when no ticket is ready and idle, fail when any is, unknown when an earlier term is unknown.
Output: text prints exactly one line, "READY-IDLE <id> <id>..." in map order, "READY-IDLE none", or
  "READY-IDLE unknown". --json prints {schemaVersion:1, tool:"ready-idle", mode:"list", terms, grantsAuthority:false,
  readyIdle:[ids] | null when unknown}. Output never includes thread text, run ids or titles; evidence names child
  positions and fields only.
Files: each of --map, --children and --merged must be a regular file (not a symlink, FIFO or device) of at most
  1 MiB, checked with lstat before any read and opened without following links; the file read must be the one
  checked (same dev, ino and size), else invalid input (exit 1).
Decoding: each file must be strict UTF-8 with no BOM and valid JSON, else invalid input (exit 1), even when the bad
  bytes sit in a field list never reads.
Side effects: none. Reads only the three files (at most 1 MiB each); writes nothing; no T3, network, Git or SSH call.
Output never grants authority: every report carries grantsAuthority:false.
Exit codes: 0 READY-IDLE none, 1 invalid input or usage, 2 any ready-idle ticket or any unknown term.
`;

class Usage extends Error {}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---- Strict input: the shared strict-input interface (decodeUtf8, readStrictJson, ticketId) ----------
// Kept as one block with the shared names and behaviour, so that one commit can swap it for
// `import { decodeUtf8, readStrictJson, ticketId } from './lib/strict-input.js'` and re-export them.

// Fatal UTF-8 with an explicit BOM rejection: ignoreBOM keeps a BOM in the text, so it is refused here, never stripped.
/** @param {Uint8Array} bytes @returns {string | null} */
export function decodeUtf8(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return null;
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
}

// An exact ASCII allow-list, with none and unknown reserved in any case so that no id reads as a reserved line.
// Nothing is trimmed or normalised, and matching stays exact and case-sensitive.
const TICKET_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$/;
const RESERVED = new Set(['none', 'unknown']);
/** @param {unknown} s @returns {string | null} */
export function ticketId(s) {
  return typeof s === 'string' && TICKET_ID.test(s) && !RESERVED.has(s.toLowerCase()) ? s : null;
}
// Reads JSON only from what lstat showed to be a regular file of at most maxBytes. The file is opened without
// following links or blocking, then fstat must show the same dev, ino and size, so that a swap between the
// check and the read is refused. Returns {value} or {reason}, where reason is a fixed code and never input text.
/** @param {string} path @param {{maxBytes: number}} opts @returns {{value: unknown} | {reason: string}} */
export function readStrictJson(path, { maxBytes }) {
  let fd;
  try {
    const checked = lstatSync(path);
    if (!checked.isFile()) return { reason: 'not-regular-file' };
    if (checked.size > maxBytes) return { reason: 'too-large' };
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== checked.dev || opened.ino !== checked.ino || opened.size !== checked.size) {
      return { reason: 'changed' };
    }
    const bytes = Buffer.alloc(checked.size);
    let read = 0;
    while (read < bytes.length) {
      const n = readSync(fd, bytes, read, bytes.length - read, read);
      if (n === 0) return { reason: 'changed' };
      read += n;
    }
    // A byte past the checked size means the file grew after the check.
    if (readSync(fd, Buffer.alloc(1), 0, 1, read) !== 0) return { reason: 'changed' };
    const text = decodeUtf8(bytes);
    if (text === null) return { reason: 'not-utf8' };
    try { return { value: JSON.parse(text) }; } catch { return { reason: 'not-json' }; }
  } catch {
    return { reason: 'unreadable' };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
// ---- End of strict input ------------------------------------------------------------------------------

const isId = (v) => ticketId(v) !== null;
const term = (name, state, evidence) => ({ term: name, state, evidence });

function parseMap(data) {
  if (!isObj(data) || !Array.isArray(data.tickets) || data.tickets.length === 0) throw new Usage('--map needs a non-empty tickets array');
  const ids = data.tickets.map((t, i) => {
    if (!isObj(t) || !isId(t.id)) throw new Usage(`--map ticket ${i + 1} needs a usable id`);
    return t.id;
  });
  if (new Set(ids).size !== ids.length) throw new Usage('--map ticket ids must be unique');
  const known = new Set(ids);
  const tickets = data.tickets.map((t, i) => {
    const deps = t.dependencies;
    if (!Array.isArray(deps) || !deps.every((d) => isId(d) && known.has(d)) || new Set(deps).size !== deps.length || deps.includes(t.id)) {
      throw new Usage(`--map ticket ${i + 1} dependencies must be unique map tickets other than itself`);
    }
    return { id: t.id, dependencies: deps };
  });
  assertAcyclic(tickets);
  return tickets;
}

// Depth-first walk over dependencies with an explicit stack, as ticket-check's checkCycles does, so that a long
// chain cannot overflow the call stack. A ticket met again while still on the path closes a cycle.
function assertAcyclic(tickets) {
  const deps = new Map(tickets.map((t) => [t.id, t.dependencies]));
  const visited = new Set();
  const active = new Set();
  for (const { id: root } of tickets) {
    if (visited.has(root)) continue;
    visited.add(root);
    active.add(root);
    const stack = [{ id: root, edges: deps.get(root).values() }];
    while (stack.length) {
      const top = stack[stack.length - 1];
      const { value: next, done } = top.edges.next();
      if (done) {
        active.delete(top.id);
        stack.pop();
      } else if (active.has(next)) throw new Usage('--map dependencies must be acyclic');
      else if (!visited.has(next)) {
        visited.add(next);
        active.add(next);
        stack.push({ id: next, edges: deps.get(next).values() });
      }
    }
  }
}

function childProblem(c, known) {
  if (!isObj(c)) return 'is not an object';
  if (typeof c.ticket !== 'string' || !known.has(c.ticket)) return 'ticket is not a map id';
  if (!ROLES.includes(c.role)) return 'role is unknown';
  if (![...ACTIVE_STATUSES, ...STOPPED_STATUSES].includes(c.status)) return 'status is unknown';
  return null;
}

// Pure check over parsed inputs; throws Usage on invalid input.
export function listReadyIdle({ map, children, merged, now }) {
  const tickets = parseMap(map);
  if (!isObj(children) || children.format !== 'axstack-children/1' || !Array.isArray(children.children)) {
    throw new Usage('--children must be axstack-children/1 with a children array');
  }
  if (!isObj(merged) || merged.format !== 'axstack-merged/1' || !Array.isArray(merged.tickets) || !merged.tickets.every(isId)) {
    throw new Usage('--merged must be axstack-merged/1 with a tickets array of ids');
  }
  // A string ticket that breaks the id grammar is malformed input, not an unreadable child.
  if (children.children.some((c) => isObj(c) && typeof c.ticket === 'string' && !isId(c.ticket))) {
    throw new Usage('--children ticket ids must follow the id grammar');
  }
  const known = new Set(tickets.map((t) => t.id));
  const captured = time(children.capturedAt);
  const age = now - captured;
  const snapshot = Number.isNaN(captured) ? term('snapshot', 'unknown', 'capturedAt is missing or not a valid ISO time')
    : age > FRESH_MS ? term('snapshot', 'unknown', `capturedAt is older than ${FRESH_MS / 60000} minutes`)
      : age < -SKEW_MS ? term('snapshot', 'unknown', 'capturedAt is in the future')
        : term('snapshot', 'pass', 'capturedAt is fresh');
  const problems = children.children.map((c, i) => [i + 1, childProblem(c, known)]).filter(([, p]) => p !== null);
  const kids = problems.length ? term('children', 'unknown', problems.map(([i, p]) => `child ${i} ${p}`).join('; '))
    : term('children', 'pass', `${children.children.length} children readable`);
  const strays = merged.tickets.filter((id) => !known.has(id)).length;
  const done = strays ? term('merged', 'unknown', `${strays} merged ids are not map tickets`)
    : term('merged', 'pass', `${merged.tickets.length} merged`);
  const terms = [snapshot, kids, done];
  let readyIdle = null;
  if (terms.some((t) => t.state === 'unknown')) terms.push(term('ready-idle', 'unknown', 'an earlier term is unknown'));
  else {
    const isMerged = new Set(merged.tickets);
    const busy = new Set(children.children.filter((c) => BUSY_ROLES.includes(c.role) && ACTIVE_STATUSES.includes(c.status))
      .map((c) => c.ticket));
    readyIdle = tickets.filter((t) => !isMerged.has(t.id) && t.dependencies.every((d) => isMerged.has(d)) && !busy.has(t.id))
      .map((t) => t.id);
    terms.push(readyIdle.length ? term('ready-idle', 'fail', `${readyIdle.length} ready tickets have no running child`)
      : term('ready-idle', 'pass', 'every ready ticket has a running child'));
  }
  return { schemaVersion: 1, tool: 'ready-idle', mode: 'list', terms, grantsAuthority: false, readyIdle };
}

const READ_ERRORS = {
  unreadable: 'could not be read',
  'not-regular-file': 'is not a regular file (no symlink, FIFO or device)',
  'too-large': 'is over 1 MiB',
  changed: 'changed while it was read',
  'not-utf8': 'is not strict UTF-8 without a BOM',
  'not-json': 'is not JSON',
};
function readJson(path, flag) {
  const result = readStrictJson(path, { maxBytes: MAX_BYTES });
  if ('reason' in result) throw new Usage(`${flag} ${READ_ERRORS[result.reason] ?? 'could not be read'}`);
  return result.value;
}

const VALUE_FLAGS = ['--map', '--children', '--merged', '--now'];
function parseArgs(args) {
  const [mode, ...rest] = args;
  if (mode !== 'list') throw new Usage('pass list; use --help');
  const o = { json: false };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--json') o.json = true;
    else if (VALUE_FLAGS.includes(flag) && o[flag] === undefined && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--')) {
      o[flag] = rest[++i];
    } else throw new Usage('unexpected argument; use --help');
  }
  for (const flag of VALUE_FLAGS.slice(0, 3)) if (o[flag] === undefined) throw new Usage(`list needs ${flag} FILE`);
  const now = o['--now'] === undefined ? Date.now() : time(o['--now']);
  if (Number.isNaN(now)) throw new Usage('--now must be an ISO time');
  return { ...o, now };
}

export function main(args, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  try {
    if (args.includes('--help')) { io.stdout(help); return 0; }
    const o = parseArgs(args);
    const out = listReadyIdle({ map: readJson(o['--map'], '--map'), children: readJson(o['--children'], '--children'),
      merged: readJson(o['--merged'], '--merged'), now: o.now });
    const line = out.readyIdle === null ? 'unknown' : out.readyIdle.length ? out.readyIdle.join(' ') : 'none';
    io.stdout(o.json ? `${JSON.stringify(out)}\n` : `READY-IDLE ${line}\n`);
    return out.readyIdle?.length === 0 ? 0 : 2;
  } catch (error) {
    // Usage messages are fixed or name flags and positions; anything else is fixed, so that no input value echoes.
    io.stderr(`ready-idle error: ${error instanceof Usage ? error.message : 'unexpected failure'}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
