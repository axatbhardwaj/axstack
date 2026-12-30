// Read-only ready-idle check: lists tickets whose dependencies merged but which have no running author, reviewer
// or Council child, from one JSON document on stdin. It takes no file path, so it opens no file. Children match by
// exact ticket id only, never by title. It never grants authority and makes no T3, network or Git call.
export function time(iso) {
  const timestamp = typeof iso === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(iso)
    ? Date.parse(iso) : NaN;
  if (!Number.isFinite(timestamp)) return NaN;
  const day = iso.slice(0, 10);
  return new Date(day).toISOString().startsWith(day) ? timestamp : NaN;
}

export const ROLES = ['author', 'reviewer', 'council', 'sweeper', 'other'];
export const BUSY_ROLES = ['author', 'reviewer', 'council'];
// T3 task statuses, as launch-check.js and the review-manager t3_thread_list filter use them.
export const ACTIVE_STATUSES = ['preparing', 'queued', 'starting', 'running', 'waiting'];
export const STOPPED_STATUSES = ['idle', 'completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'];
export const TERM_IDS = ['snapshot', 'children', 'merged', 'ready-idle'];
export const FRESH_MS = 10 * 60 * 1000;
const SKEW_MS = 60 * 1000;
export const INPUT_FORMAT = 'axstack-ready-idle-input/1';
const MAX_STDIN = 3 * 1024 * 1024;

const help = `Usage:
  node runtime/ready-idle.mjs list [--now ISO] [--json] < input.json

list prints the tickets that are ready but idle: not merged, every dependency merged, and no running author,
reviewer or council child for that exact ticket id. It reads exactly one JSON document from stdin and takes no file
path: any other argument, a path or an old --map, --children or --merged flag is invalid input (exit 1).

stdin (at most 3 MiB, strict UTF-8 with no BOM, one JSON value):
  {format:"${INPUT_FORMAT}", map, children, merged}
  map        The ticket map ticket-check reads. Only tickets[].id and tickets[].dependencies are read: ids are
             unique grammar ids (see Ids); dependencies are unique map ticket ids other than the ticket itself and
             must be acyclic.
  children   {format:"axstack-children/1", capturedAt:ISO, children:[{ticket, role, status, run}]}, which the
             driver builds from its own task_status and t3_thread_list reads. ticket is an exact map id; role is
             author|reviewer|council|sweeper|other; status is the T3 task status. run, titles and any other field
             are not read and never printed. A child is never matched by title.
  merged     {format:"axstack-merged/1", tickets:[id, ...]}.
  Other keys are ignored. Invalid bytes anywhere, even in an ignored field, are invalid input.
Example, with the driver's saved parts:
  jq -n --slurpfile m map.json --slurpfile c children.json --slurpfile d merged.json \\
    '{format:"${INPUT_FORMAT}", map:$m[0], children:$c[0], merged:$d[0]}' \\
    | node runtime/ready-idle.mjs list

Flags (each at most once, in any order):
  --now ISO        The clock for freshness. Without it the current time is read once, after stdin ends, so that a
                   slow writer is judged when its input is complete.
  --json           Print the JSON report instead of the one text line.
  --help           Show this help; only as "--help" or "list --help", never beside other
                   arguments.

Ids: every id matches ^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$ exactly and is not "none" or "unknown" in any letter case.
  Nothing is trimmed or normalised and matching is case-sensitive. Any other id is invalid input (exit 1), except a
  child with a missing or non-string ticket, which is unknown.
Running statuses: ${ACTIVE_STATUSES.join(' ')}. Stopped statuses: ${STOPPED_STATUSES.join(' ')}.
  A ticket is busy only while an author, reviewer or council child for its exact id has a running status.
Times: capturedAt and --now are ISO times with Z or a +HH:MM offset; impossible dates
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
Side effects: none. Reads only stdin (at most 3 MiB); opens no file; writes nothing; no T3, network, Git or SSH call.
Output never grants authority: every report carries grantsAuthority:false.
Exit codes: 0 READY-IDLE none, 1 invalid input or usage, 2 any ready-idle ticket or any unknown term.
`;

class Usage extends Error {}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---- Strict input: the shared strict-input interface (decodeUtf8, ticketId) ----------------------------
// Kept as one block with the shared names and behaviour, so that one commit can swap it for
// `import { decodeUtf8, ticketId } from './lib/strict-input.js'` and re-export them.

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
// ---- End of strict input ------------------------------------------------------------------------------

const isId = (v) => ticketId(v) !== null;
const term = (name, state, evidence) => ({ term: name, state, evidence });

function parseMap(data) {
  if (!isObj(data) || !Array.isArray(data.tickets) || data.tickets.length === 0) throw new Usage('map needs a non-empty tickets array');
  const ids = data.tickets.map((t, i) => {
    if (!isObj(t) || !isId(t.id)) throw new Usage(`map ticket ${i + 1} needs a usable id`);
    return t.id;
  });
  if (new Set(ids).size !== ids.length) throw new Usage('map ticket ids must be unique');
  const known = new Set(ids);
  const tickets = data.tickets.map((t, i) => {
    const deps = t.dependencies;
    if (!Array.isArray(deps) || !deps.every((d) => isId(d) && known.has(d)) || new Set(deps).size !== deps.length || deps.includes(t.id)) {
      throw new Usage(`map ticket ${i + 1} dependencies must be unique map tickets other than itself`);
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
      } else if (active.has(next)) throw new Usage('map dependencies must be acyclic');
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
    throw new Usage('children must be axstack-children/1 with a children array');
  }
  if (!isObj(merged) || merged.format !== 'axstack-merged/1' || !Array.isArray(merged.tickets) || !merged.tickets.every(isId)) {
    throw new Usage('merged must be axstack-merged/1 with a tickets array of ids');
  }
  // A string ticket that breaks the id grammar is malformed input, not an unreadable child.
  if (children.children.some((c) => isObj(c) && typeof c.ticket === 'string' && !isId(c.ticket))) {
    throw new Usage('children ticket ids must follow the id grammar');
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

// Reads stdin as bytes up to the cap, then decodes strictly; stdin is not a path, so no file is ever opened.
/** @param {AsyncIterable<Uint8Array>} stream */
async function readInput(stream) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > MAX_STDIN) throw new Usage('stdin is over 3 MiB');
    chunks.push(chunk);
  }
  if (total === 0) throw new Usage('stdin is empty');
  const text = decodeUtf8(Buffer.concat(chunks));
  if (text === null) throw new Usage('stdin is not strict UTF-8 without a BOM');
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Usage('stdin is not JSON'); }
  if (!isObj(doc) || doc.format !== INPUT_FORMAT || !['map', 'children', 'merged'].every((k) => Object.hasOwn(doc, k))) {
    throw new Usage(`stdin must be ${INPUT_FORMAT} with map, children and merged`);
  }
  return doc;
}

// --help counts only as the whole command line (--help or list --help), so that it never hides another argument.
const isHelp = (args) => (args.length === 1 && args[0] === '--help') || (args.length === 2 && args[0] === 'list' && args[1] === '--help');

// Validates an explicit --now here; the default clock is read only after stdin ends.
function parseArgs(args) {
  const [mode, ...rest] = args;
  if (mode !== 'list') throw new Usage('pass list; use --help');
  const o = { json: false, now: undefined };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--json' && !o.json) o.json = true;
    else if (rest[i] === '--now' && o.now === undefined && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--')) o.now = rest[++i];
    // A path, an old file flag, a repeated flag or anything else: list reads stdin only.
    else throw new Usage('unexpected argument; list reads stdin only; use --help');
  }
  const now = o.now === undefined ? undefined : time(o.now);
  if (Number.isNaN(now)) throw new Usage('--now must be an ISO time');
  return { json: o.json, now };
}

/**
 * @param {string[]} args
 * @param {AsyncIterable<Uint8Array>} [stdin]
 * @param {() => number} [clock] read once, after stdin ends, when --now is absent
 */
export async function main(args, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) },
  stdin = process.stdin, clock = Date.now) {
  try {
    if (isHelp(args)) { io.stdout(help); return 0; }
    const o = parseArgs(args);
    const doc = await readInput(stdin);
    // Freshness is judged when the input is complete, so that a slow writer cannot pass a stale snapshot.
    const now = o.now ?? clock();
    const out = listReadyIdle({ map: doc.map, children: doc.children, merged: doc.merged, now });
    const line = out.readyIdle === null ? 'unknown' : out.readyIdle.length ? out.readyIdle.join(' ') : 'none';
    io.stdout(o.json ? `${JSON.stringify(out)}\n` : `READY-IDLE ${line}\n`);
    return out.readyIdle?.length === 0 ? 0 : 2;
  } catch (error) {
    // Usage messages are fixed or name fields and positions; anything else is fixed, so that no input value echoes.
    io.stderr(`ready-idle error: ${error instanceof Usage ? error.message : 'unexpected failure'}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
