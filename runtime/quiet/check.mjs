import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
// Quiet discovery owns completeness and identity; this function only compares PR tuples.
export function compareQuietPRs(previous, current, { optionalHeads = false } = {}) {
  const valid = (rows, optional = false) => Array.isArray(rows) && rows.every((row) => Array.isArray(row) && row.length === 3 &&
    row.every((value, index) => optional && index === 1 && value === null || typeof value === 'string' && value.length > 0) &&
    /^[\w.-]+\/[\w.-]+#[1-9]\d*$/.test(row[0]) && (optional && row[1] === null || /^[a-f0-9]{40,64}$/.test(row[1])) &&
    /T.*(?:Z|[+-]\d\d:\d\d)$/.test(row[2]) && Number.isFinite(Date.parse(row[2]))) &&
    new Set(rows.map(row => row[0])).size === rows.length;
  if (!valid(previous) || !valid(current, optionalHeads)) return { status: 'unknown', evidence: 'missing or malformed PR-list watermark' };
  const byId = (a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  const before = previous.map(row => [...row]).sort(byId);
  const after = current.map(row => [...row]).sort(byId);
  const same = before.length === after.length && before.every((row, i) => row[0] === after[i][0] && row[2] === after[i][2] &&
    (optionalHeads && after[i][1] === null || row[1] === after[i][1]));
  return { status: same ? 'pass' : 'fail', evidence: { previous: before, current: after,
    headScope: optionalHeads ? 'compare returned OIDs only; omitted OIDs remain unobserved' : 'all OIDs compared' } };
}

const QUIET_HELP = `Quiet checker v4 — offline facts for the persistent Review Manager Captain
  node runtime/quiet/check.mjs --input FILE --continuity FILE [--now ISO]
  node runtime/quiet/check.mjs --help
  --input FILE  UTF-8 JSON with observedAt, repository (owner/name), login and:
    searches: two raw gh search prs arrays (review-requested then involves, limit 1000).
      Both must return <1000 rows. Compare only returned heads, never invent missing OIDs.
    inventory: {args,value} from t3_thread_list. Include subagents, projectId or allProjects,
      all pages merged through nextCursor:null, no filters except the exact five busy statuses.
    self: required t3_thread_read of this Captain with limit >= 1 and runLimit 50.
    schedules: list_scheduled_tasks for the project without a task ID filter.
    ancestors: thread ID to t3_thread_read for the Vice Captain, each Commander unless closed
      without a job for its PR, every job and recorded parent (Captain uses self), and missing
      parents recursively to roots. Preserve status, projectId, parentThreadId and archived
      on every read, including self and settled children.
    Preserve raw results, MCP structuredContent or JSON text content.
  --continuity FILE  Active UTF-8 progress.md, at most 262,144 bytes (256 KiB) inclusive.
    In order: ## Lane state, ## Open holds, ## Watermarks, ## Last pass.
    Use v4 single-line JSON records, exact hold lines and UTC Last full pass.
    Only Last pass permits prose. Verify the preceding checkpoint against native runs.
  --now ISO  Timezone-qualified clock (default current UTC). Collection age 0..300s.
  --help     Show this contract.
12 terms: observations, continuity, identity, binding, discovery, pr-list, full-pass-age,
  run-sequence, prior-pass, ownership, lane-idle, pending-work.
No writes, subprocesses or network. No aggregate permission or verdict.
Exit 0 measured (including fail), 1 invalid CLI, 2 unknown (including read or JSON errors).
`;

export const continuityCap = 256 * 1024;
const busy = new Set(['preparing', 'queued', 'starting', 'running', 'waiting']);
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const repoName = value => nonempty(value) && /^[\w.-]+\/[\w.-]+$/.test(value);
const prKey = value => nonempty(value) && /^[\w.-]+\/[\w.-]+#[1-9]\d*$/.test(value);
const oid = value => nonempty(value) && /^[a-f0-9]{40,64}$/.test(value);
const nullableId = value => value === null || nonempty(value);
const unique = (rows, key) => new Set(rows.map(row => row[key])).size === rows.length;
const pass = evidence => ({ status: 'pass', evidence });
const fail = (reason, evidence) => ({ status: 'fail', evidence: { ...evidence, reason } });
const unknown = (reason, evidence) => ({ status: 'unknown', evidence: { ...evidence, reason } });

function time(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
  // Date.parse normalizes impossible dates such as February 30.
  const day = value.slice(0, 10);
  const date = new Date(day);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day) ? Date.parse(value) : NaN;
}
const utc = value => Number.isFinite(time(value)) && value.endsWith('Z');

function quietOptions(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i], value = argv[i + 1];
    if (!['--input', '--continuity', '--now'].includes(key) || !value || value.startsWith('--') || Object.hasOwn(args, key)) {
      throw Error('invalid quiet checker argument');
    }
    args[key] = value;
  }
  args['--now'] ??= new Date().toISOString();
  if (!args['--input'] || !args['--continuity'] || !Number.isFinite(time(args['--now']))) {
    throw Error('expected --input, --continuity and timezone-qualified --now');
  }
  return args;
}

// JSON.parse silently keeps the last copy of a key. Check keys in each object,
// including escaped spellings, after the native parser has verified the syntax.
export function parseJson(text) {
  const value = JSON.parse(text);
  const keys = [];
  for (const [token] of text.matchAll(/[{}]|"(?:[^"\\]|\\.)*"\s*:?/g)) {
    if (token === '{') keys.push(new Set());
    else if (token === '}') keys.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1));
      if (keys.at(-1).has(key)) throw Error('duplicate JSON key');
      keys.at(-1).add(key);
    }
  }
  return value;
}

export function readFile(path, limit = Infinity) {
  let bytes, digest;
  try {
    bytes = readFileSync(path);
    digest = sha256(bytes);
  } catch {
    return { error: 'unreadable file' };
  }
  const info = { sha256: digest, bytes: bytes.length };
  if (bytes.length > limit) return { ...info, error: 'continuity exceeds 262144 bytes' };
  try {
    return { ...info, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ...info, error: 'invalid UTF-8' };
  }
}

const usable = value => value != null && !value.isError && !value.truncated && !value.trimmed &&
  !value.clipped && value.complete !== false;

function nativeValue(raw) {
  if (!usable(raw)) return null;
  let value = raw;
  if (Object.hasOwn(raw, 'structuredContent')) {
    value = raw.structuredContent;
  } else if (Object.hasOwn(raw, 'content')) {
    const parts = raw.content;
    if (!Array.isArray(parts) || parts.length !== 1 || parts[0]?.type !== 'text' || !usable(parts[0]) ||
        !nonempty(parts[0].text)) return null;
    try { value = parseJson(parts[0].text); } catch { return null; }
  }
  return usable(value) ? value : null;
}

function readInput(file) {
  const fields = ['observedAt', 'repository', 'login', 'searches', 'inventory', 'self', 'schedules', 'ancestors'];
  if (file.error) return { error: file.error };
  try {
    const data = parseJson(file.text);
    if (!object(data) || Object.keys(data).some(key => !fields.includes(key))) return { error: 'unexpected input shape' };
    return data;
  } catch {
    return { error: 'invalid input JSON' };
  }
}

const shape = schema => value => object(value) && Object.keys(value).length === Object.keys(schema).length &&
  Object.entries(schema).every(([key, valid]) => Object.hasOwn(value, key) && valid(value[key]));
const records = (schema, ...keys) => value => Array.isArray(value) && value.every(shape(schema)) &&
  keys.every(key => unique(value, key));
const checkpointKind = value => ['quiet', 'full', 'held', 'genesis'].includes(value);
const passFields = { threadId: nonempty, runId: nonempty, ordinal: positive, checkpoint: checkpointKind };
const jobFields = { pr: prKey, threadId: nonempty, taskId: nonempty, head: oid };
const runFields = { pr: prKey, commander: nullableId, previous: nullableId, head: oid, base: nonempty,
  round: positive, flags: value => Array.isArray(value) && value.every(nonempty) };
const order = shape({
  id: nonempty, cutoff: utc,
  run: rows => records(runFields, 'pr')(rows) && rows.length <= 2,
  collect: rows => Array.isArray(rows) && rows.length <= 4 && rows.every(prKey) && new Set(rows).size === rows.length,
});
const viceFields = shape({ threadId: id => nonempty(id) && /^\S+$/.test(id), order: value => value === null || order(value),
  state: s => ['idle', 'running', 'returned'].includes(s) });
const laneFields = {
  'Vice Captain': v => viceFields(v) && (v.state === 'idle') === (v.order === null),
  Lane: shape({ v: v => v === 4, schedule: nonempty, captain: nonempty, project: nonempty,
    everyMs: ms => ms === 1800000, retired: nullableId }),
  'Pass checkpoint': shape({ ...passFields, workspace: v => v === 'none' || nonempty(v) && v.startsWith('/'), recordedAt: utc }),
  'Last verified pass': v => v === null || shape({ ...passFields, status: s => terminal.has(s), completedAt: utc })(v),
  Commanders: records({ ...jobFields, parent: nonempty, base: nonempty, round: positive,
    state: s => ['draining', 'running', 'returned', 'idle', 'closed'].includes(s) }, 'pr', 'threadId', 'taskId'),
  'Active PR jobs and descendants': records({ ...jobFields, runId: nullableId, owner: nonempty, state: nonempty },
    'threadId', 'taskId'),
  'Pending writes': records({ kind: k => ['review', 'dismiss', 'comment', 'queue', 'merge'].includes(k),
    pr: prKey, head: oid, disposition: nonempty, intentAt: utc, receipt: nullableId }),
  'INCOMPLETE merge': records({ pr: prKey, head: oid, owner: nonempty }, 'pr'),
};
const watermarkFields = {
  'Quiet gate': rows => Array.isArray(rows) && rows.every(row => Array.isArray(row) && row.length === 3 &&
    prKey(row[0]) && oid(row[1]) && utc(row[2])) && unique(rows, 0),
  'Last full pass': utc,
};

function parseHolds(lines) {
  if (lines.length === 1 && lines[0] === '- none') return [];
  if (lines.length && new Set(lines).size === lines.length &&
      lines.every(line => /^- (?!threadId:)[A-Za-z0-9._#-]+: .+; resume: [^;]+$/.test(line))) return lines;
}

function assignmentErrors(lane, vice, commanders, jobs) {
  const errors = [];
  const coordinators = new Set([lane.captain, vice.threadId, ...commanders.map(c => c.parent)]);
  const threads = new Map(commanders.map(c => [c.threadId, c]));
  const tasks = new Map(commanders.map(c => [c.taskId, c]));
  if (vice.threadId === lane.captain) errors.push(vice.threadId + ' is also Captain');
  for (const row of [...commanders, ...jobs]) {
    if (coordinators.has(row.threadId)) errors.push(row.threadId + ' is a coordinator');
  }
  for (const c of commanders) {
    if (c.state === 'idle' && c.parent !== vice.threadId) errors.push(c.threadId + ' idle under another parent');
  }
  for (const job of jobs) {
    const assigned = threads.get(job.threadId), task = tasks.get(job.taskId);
    if (task && task !== assigned) errors.push(job.threadId + ' reuses a Commander task');
    if (assigned) {
      for (const key of ['pr', 'taskId', 'head']) {
        if (assigned[key] !== job[key]) errors.push(job.threadId + ' conflicts with Commander ' + key);
      }
    }
  }
  return errors;
}

// Keep independently validated fields available when an unrelated term needs repair.
export function parseContinuity(file) {
  const errors = new Set();
  const evidence = { continuitySha256: file.sha256, bytes: file.bytes };
  if (file.error) return { result: unknown(file.error, evidence) };
  const headings = ['## Lane state', '## Open holds', '## Watermarks', '## Last pass'];
  const fields = new Map(), holds = [];
  const declaration = /^\s*-\s*(Lane|Vice Captain)\s*:/;
  let section = -1;
  for (const line of file.text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const coordinator = declaration.exec(line)?.[1];
    if (section === 3) {
      // Only a level-two heading ends the prose. Keep unique lane evidence
      // available for reconciliation, but reject a second declaration.
      if (/^##(?:\s|$)/.test(line)) errors.add('unexpected heading');
      if (errors.has('unexpected heading') && coordinator) errors.add(coordinator);
      continue;
    }
    if (/^\s*#{1,6}(?:\s|$)/.test(line)) {
      if (line !== headings[++section]) return { result: unknown('unexpected or out-of-order heading', evidence) };
      continue;
    }
    if (section === 1) {
      if (coordinator) errors.add(coordinator);
      holds.push(line);
      continue;
    }
    const schema = section === 0 ? laneFields : section === 2 ? watermarkFields : {};
    const match = /^- ([^:]+): (.+)$/.exec(line);
    if (!match || !Object.hasOwn(schema, match[1])) {
      errors.add(coordinator ?? 'unrecognized line');
      continue;
    }
    const [, name, payload] = match;
    if (fields.has(name)) {
      errors.add(name);
      fields.set(name, undefined);
      continue;
    }
    let value;
    try { value = name === 'Last full pass' ? payload : parseJson(payload); } catch { errors.add(name); }
    fields.set(name, schema[name](value) ? value : undefined);
  }
  if (section !== 3) errors.add('missing heading');
  for (const name of [...Object.keys(laneFields), ...Object.keys(watermarkFields)]) {
    if (fields.get(name) === undefined) errors.add(name);
  }
  const lane = fields.get('Lane'), checkpoint = fields.get('Pass checkpoint'), verified = fields.get('Last verified pass');
  const commanders = fields.get('Commanders'), jobs = fields.get('Active PR jobs and descendants');
  const writes = fields.get('Pending writes'), merges = fields.get('INCOMPLETE merge');
  const open = parseHolds(holds);
  if (!open) errors.add('Open holds');
  if (lane && lane.retired === lane.schedule) errors.add('Lane');
  const vice = fields.get('Vice Captain');
  const conflicts = lane && vice && commanders && jobs ? assignmentErrors(lane, vice, commanders, jobs) : [];
  for (const conflict of conflicts) errors.add(conflict);
  if (checkpoint && checkpoint.threadId !== lane?.captain) errors.add('Pass checkpoint');
  if (checkpoint && (checkpoint.checkpoint === 'genesis' ? verified !== null :
      !verified || verified.threadId !== lane?.captain || verified.runId === checkpoint.runId ||
      verified.ordinal >= checkpoint.ordinal || time(verified.completedAt) > time(checkpoint.recordedAt))) {
    errors.add('Last verified pass');
  }
  if (writes && new Set(writes.map(w => JSON.stringify([w.pr, w.head, w.kind, w.disposition]))).size !== writes.length) {
    errors.add('Pending writes');
  }
  const result = errors.size ? unknown('invalid continuity', { ...evidence, errors: [...errors] }) : pass(evidence);
  return { result, lane: errors.has('Lane') ? undefined : lane,
    checkpoint: errors.has('Pass checkpoint') ? undefined : checkpoint,
    vice: conflicts.length || errors.has('Vice Captain') ? undefined : vice, commanders,
    jobs, writes: errors.has('Pending writes') ? undefined : writes, merges, holds: open,
    gate: fields.get('Quiet gate'), full: fields.get('Last full pass') };
}

function inventory(snapshot) {
  const call = snapshot?.args, value = nativeValue(snapshot?.value);
  const rows = value?.threads;
  if (!usable(snapshot) || snapshot.hasMore || !object(call) || !Array.isArray(rows) || value.hasMore || value.nextCursor !== null ||
      value.total !== rows.length || !nonempty(value.currentThreadId)) return { error: 'incomplete thread inventory' };
  const global = call.allProjects === true;
  if (call.includeSubagents !== true || (call.allProjects !== undefined && typeof call.allProjects !== 'boolean') ||
      (call.cursor !== undefined && call.cursor !== 0) || (call.limit !== undefined && !positive(call.limit)) ||
      Object.keys(call).some(key => !['projectId', 'allProjects', 'includeSubagents', 'statuses', 'cursor', 'limit'].includes(key)) ||
      (call.statuses !== undefined && (!Array.isArray(call.statuses) || call.statuses.length !== busy.size ||
        new Set(call.statuses).size !== busy.size || !call.statuses.every(s => busy.has(s))))) {
    return { error: 'filtered or partial thread query' };
  }
  if (global ? call.projectId != null || value.projectId != null :
      !nonempty(call.projectId) || (value.projectId !== undefined && value.projectId !== call.projectId)) {
    return { error: 'inconsistent inventory scope' };
  }
  const byId = new Map();
  for (const row of rows) {
    const id = row?.threadId;
    const projectId = row?.projectId ?? (!global && value.projectId === call.projectId ? value.projectId : null);
    if (!usable(row) || !nonempty(id) || byId.has(id) || !nonempty(projectId) || (!global && projectId !== call.projectId) ||
        (row.parentThreadId != null && (!nonempty(row.parentThreadId) || row.parentThreadId === id))) {
      return { error: 'invalid thread row, duplicate ID or inconsistent project' };
    }
    if (id === value.currentThreadId && (!busy.has(row.status) || row.settled === true || row.settledAt != null ||
        row.archived === true || row.archivedAt != null)) {
      return { error: 'current thread inventory contradicts an active invocation' };
    }
    byId.set(id, { threadId: id, projectId, parentThreadId: row.parentThreadId ?? null,
      status: row.status, archived: row.archived, archivedAt: row.archivedAt });
  }
  const current = byId.get(value.currentThreadId);
  if (!current) return { error: 'current thread absent from inventory' };
  return { byId, current, global };
}

function identity(input, list, thread, lane) {
  if (list.error) return unknown(list.error);
  if (!lane || !repoName(input.repository) || !usable(thread) || !nonempty(thread.threadId) ||
      !nonempty(thread.projectId) || thread.settled !== false || thread.archived !== false) {
    return unknown('missing or invalid lane, repository or unsettled Captain readback');
  }
  const { current } = list;
  if (thread.threadId === current.threadId && (thread.parentThreadId ?? null) !== current.parentThreadId) {
    return unknown('conflicting Captain parent');
  }
  const evidence = { repository: input.repository, currentThreadId: current.threadId, projectId: current.projectId,
    selfThreadId: thread.threadId, selfProjectId: thread.projectId, captain: lane.captain, project: lane.project };
  if ([current, thread].some(row => row.threadId !== lane.captain || row.projectId !== lane.project)) {
    return fail('wrong Captain or project', evidence);
  }
  return pass(evidence);
}

export const isBusyStatus = status => busy.has(status);
const knownStatus = status => status === 'idle' || isBusyStatus(status) || terminal.has(status);
const compatibleStatus = (a, b) => a === b ||
  (knownStatus(a) && knownStatus(b) && (isBusyStatus(a) || isBusyStatus(b)));

export function readback(raw, id, project) {
  const row = nativeValue(raw)?.thread;
  if (usable(row) && nonempty(id) && row.threadId === id && nonempty(row.projectId) &&
      (project === null || row.projectId === project) &&
      (row.parentThreadId == null || nonempty(row.parentThreadId)) &&
      knownStatus(row.status) && typeof row.archived === 'boolean') return row;
}

function ownership(record, graph, active) {
  const { lane, vice, commanders, jobs } = record;
  const violations = [];
  const byPr = new Map(commanders.map(c => [c.pr, c]));
  const current = new Set();
  const parents = new Set([vice.threadId, ...commanders.map(c => c.parent)]);
  const parentOf = id => graph.get(id)?.parentThreadId;
  for (const id of parents) {
    if (id !== lane.captain && parentOf(id) !== lane.captain) {
      violations.push({ threadId: id, reason: 'coordinator is not a child of the Captain' });
    }
  }
  for (const c of commanders) {
    if (graph.has(c.threadId) && parentOf(c.threadId) !== c.parent) {
      violations.push({ threadId: c.threadId, reason: 'Commander parent differs from record' });
    } else if (c.parent === vice.threadId) current.add(c.threadId);
  }
  for (const job of jobs) {
    const commander = byPr.get(job.pr);
    if (!commander || (job.threadId !== commander.threadId && parentOf(job.threadId) !== commander.threadId)) {
      violations.push({ threadId: job.threadId, reason: 'job outside its Commander' });
    }
  }
  const strict = active.every(id => id === vice.threadId || current.has(id) || current.has(parentOf(id)));
  return { violations, strict, draining: commanders.filter(c => c.state === 'draining').length };
}

function archiveConflict(existing, parent) {
  return (existing.archived !== undefined && existing.archived !== parent.archived) ||
    (existing.archivedAt !== undefined && (existing.archivedAt !== null) !== parent.archived);
}

function membership(list, { ancestors, self }, record) {
  const { lane, vice, commanders, jobs } = record;
  if (list.error) return { error: list.error };
  if (!lane || !vice || !commanders || !jobs) return { error: 'missing structural ownership evidence' };
  const reads = object(ancestors) ? ancestors : {};
  const jobPRs = new Set(jobs.map(j => j.pr));
  const required = new Set([lane.captain, vice.threadId, ...commanders.map(c => c.parent),
    ...commanders.filter(c => c.state !== 'closed' || jobPRs.has(c.pr)).map(c => c.threadId), ...jobs.map(j => j.threadId)]);
  const roots = new Set([...required, ...commanders.map(c => c.threadId)]);
  const graph = new Map(list.byId), archivedReads = new Set(), missing = new Set();
  let conflict;
  for (const id of roots) {
    if (id === lane.captain || Object.hasOwn(reads, id)) continue;
    const listed = graph.get(id);
    if (listed && listed.projectId !== lane.project) {
      graph.delete(id);
      missing.add(id);
    } else if (required.has(id)) missing.add(id);
  }
  for (const [id, raw] of [[lane.captain, self], ...Object.entries(reads)]) {
    // Only unrecorded ancestors in a global inventory may belong to another project.
    const project = list.global && !roots.has(id) ? null : lane.project;
    const parent = readback(raw, id, project);
    const existing = graph.get(id);
    if (!parent || (existing && (!compatibleStatus(existing.status, parent.status) || existing.projectId !== parent.projectId ||
        (existing.parentThreadId ?? null) !== (parent.parentThreadId ?? null) || archiveConflict(existing, parent)))) {
      if (existing) conflict ??= id;
      missing.add(id);
      graph.delete(id);
      continue;
    }
    if (parent.archived) archivedReads.add(id);
    // A busy observation at either instant precludes quiet, even if the other has already settled.
    graph.set(id, { ...parent,
      status: existing && !busy.has(parent.status) ? existing.status : parent.status });
  }
  // Walk each path once, including above recorded roots. A registered owner
  // cannot hide a cycle or substitute for a missing parent.
  const members = new Set(), resolved = new Set();
  for (const row of graph.values()) {
    const path = new Set();
    let id = row.threadId;
    while (id != null && graph.has(id) && !resolved.has(id)) {
      if (path.has(id)) return { error: 'parent cycle', threadId: id };
      path.add(id);
      id = graph.get(id).parentThreadId;
    }
    if (id != null && !graph.has(id)) missing.add(id);
    let inLane = members.has(id) || roots.has(id);
    for (const child of [...path].reverse()) {
      if (roots.has(child)) inLane = true;
      if (inLane) members.add(child);
      resolved.add(child);
    }
  }
  if (!object(ancestors)) return { error: 'missing structural ownership evidence', missing: [...missing] };
  const active = [], uncertain = [];
  for (const id of members) {
    if (id === list.current.threadId) continue;
    const { status } = graph.get(id);
    if (busy.has(status)) active.push(id);
    else if (!terminal.has(status) && status !== 'idle') uncertain.push(id);
  }
  const replaceable = [vice.threadId, ...commanders.filter(c => c.state === 'idle').map(c => c.threadId)];
  const archived = replaceable.filter(id => archivedReads.has(id));
  const evidence = { total: list.byId.size, members: [...members] };
  if (missing.size) return { error: conflict ? 'missing or conflicting ancestor readback' : 'missing or invalid required readback',
    threadId: conflict, missing: [...missing], active, archived };
  return { active, uncertain, archived, evidence: { ...evidence, ...ownership(record, graph, active) } };
}

function validTask(task) {
  const cadence = task?.schedule;
  return usable(task) && nonempty(task.scheduledTaskId) && nonempty(task.projectId) && nonempty(task.title) &&
    typeof task.enabled === 'boolean' && nullableId(task.boundThreadId) && typeof task.freshSession === 'boolean' &&
    (task.sendMode == null || ['queue', 'auto'].includes(task.sendMode)) && object(cadence) &&
    (cadence.type === 'interval' ? positive(cadence.everyMs) : ['once', 'fixed_time', 'webhook'].includes(cadence.type));
}

function binding(schedules, lane) {
  const tasks = schedules?.tasks;
  if (!lane || !Array.isArray(tasks) || schedules.hasMore || schedules.nextCursor != null ||
      schedules.scheduledTaskId != null || schedules.args?.scheduledTaskId != null ||
      (schedules.total !== undefined && schedules.total !== tasks.length) ||
      !tasks.every(validTask) || !unique(tasks, 'scheduledTaskId') || tasks.some(t => t.prompt != null)) {
    return unknown('missing lane or incomplete, filtered or malformed schedule list');
  }
  const target = tasks.find(t => t.scheduledTaskId === lane.schedule);
  const rivals = tasks.filter(t => t !== target && t.enabled && (t.scheduledTaskId === lane.retired ||
    t.boundThreadId === lane.captain || t.title.trim().toLowerCase() === 'axstack review manager')).map(t => t.scheduledTaskId);
  const evidence = { scheduledTaskId: lane.schedule, count: tasks.length, rivals };
  if (!target) return fail('target schedule missing', evidence);
  if (!nonempty(target.sendMode)) return unknown('missing target send mode', evidence);
  const expected = { enabled: true, projectId: lane.project, boundThreadId: lane.captain,
    freshSession: true, sendMode: 'queue' };
  const drift = Object.keys(expected).filter(key => target[key] !== expected[key]);
  if (target.schedule.type !== 'interval' || target.schedule.everyMs !== lane.everyMs) drift.push('schedule');
  if (rivals.length || drift.length) return fail(rivals.length ? 'competing publisher' : 'binding drift', { ...evidence, drift });
  return pass({ ...evidence, ...expected, everyMs: lane.everyMs });
}

function discovery(input, fresh, now) {
  const { login, searches } = input;
  if (!fresh || !nonempty(login) || !Array.isArray(searches) || searches.length !== 2) {
    return { error: 'need fresh observations, login and exactly two searches' };
  }
  const results = searches.map(nativeValue);
  const counts = results.map(rows => Array.isArray(rows) ? rows.length : null);
  if (counts.some(n => n === null || n >= 1000)) return { error: 'incomplete searches', counts };
  const eligible = [], observed = new Map();
  for (const rows of results) {
    const seen = new Set();
    for (const pr of rows) {
      const repository = pr?.repository?.nameWithOwner;
      if (!repoName(repository) || !positive(pr.number) || !nonempty(pr.author?.login) ||
          typeof pr.isDraft !== 'boolean' || !(time(pr.updatedAt) <= now) ||
          (pr.headRefOid !== undefined && !oid(pr.headRefOid)) ||
          (pr.state !== undefined && (!nonempty(pr.state) || !['open', 'closed', 'merged'].includes(pr.state.toLowerCase())))) {
        return { error: 'invalid search result', counts };
      }
      const key = repository + '#' + pr.number;
      const row = [key, pr.headRefOid ?? null, pr.updatedAt];
      const author = pr.author.login.toLowerCase(), open = (pr.state ?? 'open').toLowerCase() === 'open';
      const fingerprint = JSON.stringify([row, author, pr.isDraft, open]);
      if (seen.has(key) || (observed.has(key) && observed.get(key) !== fingerprint)) {
        return { error: 'duplicate or contradictory PR', key, counts };
      }
      seen.add(key);
      if (!observed.has(key) && open && !pr.isDraft && author !== login.toLowerCase()) eligible.push(row);
      observed.set(key, fingerprint);
    }
  }
  return { eligible, counts };
}

function sequence(self, record, now) {
  const thread = self?.thread, runs = self?.recentRuns;
  const { lane, checkpoint } = record;
  const currentId = thread?.activeRunId ?? thread?.latestRunId;
  if (!usable(thread) || !Array.isArray(runs) || !nonempty(currentId)) return unknown('missing native run history or active ID');
  const current = runs.find(r => r?.runId === currentId);
  const evidence = { threadId: thread.threadId, currentId, currentOrdinal: current?.ordinal,
    startedAt: current?.startedAt, checkpointId: checkpoint?.runId, checkpointOrdinal: checkpoint?.ordinal,
    window: runs.length };

  // A queued rival can lack a start time. Check competitors before asking
  // whether the previous checkpoint exists or is within the returned window.
  const active = runs.filter(r => busy.has(r?.status));
  if (new Set(active.map(r => r.runId).filter(nonempty)).size > 1) {
    return fail('overlapping busy runs', { ...evidence, overlap: true, active: active.map(r => r.runId) });
  }
  const currentStart = time(current?.startedAt);
  if (!lane || thread.threadId !== lane.captain || thread.projectId !== lane.project || !current ||
      !busy.has(current.status) || !(currentStart <= now) || current.completedAt != null ||
      (thread.status !== undefined && !busy.has(thread.status))) {
    return unknown('unproven current Captain run', evidence);
  }
  if (runs.length > 50 || !runs.every(r => usable(r) && nonempty(r.runId) && positive(r.ordinal) &&
      (r.threadId === undefined || r.threadId === thread.threadId) && (terminal.has(r.status) || busy.has(r.status))) ||
      !unique(runs, 'runId') || !unique(runs, 'ordinal')) return unknown('malformed or ambiguous run history', evidence);
  // hasMore refers to messages, independently of the recentRuns window.
  // Run ordinals can have gaps, so compare runCount with the returned rows.
  if ((self.runLimit !== undefined && (!positive(self.runLimit) || self.runLimit < 50)) ||
      (self.limit !== undefined && !positive(self.limit)) ||
      (thread.runCount !== undefined && (!positive(thread.runCount) || thread.runCount < runs.length ||
        runs.length < Math.min(thread.runCount, 50)))) {
    return unknown('incomplete native run window', evidence);
  }
  for (const r of runs) {
    if (r === current) continue;
    const completed = time(r.completedAt), started = time(r.startedAt);
    if (!Number.isFinite(completed) || (r.startedAt != null && (!Number.isFinite(started) || started > completed))) {
      return unknown('missing or invalid native terminal receipt', { ...evidence, runId: r.runId });
    }
    if (completed > currentStart) {
      return fail('run completed after current start', { ...evidence, overlap: true,
        overlappingRunId: r.runId, completedAt: r.completedAt });
    }
  }
  if (!checkpoint) return unknown('missing or invalid checkpoint', evidence);
  if (checkpoint.runId === currentId) return fail('self-referential checkpoint', evidence);
  const prior = runs.find(r => r.runId === checkpoint.runId);
  if (prior && prior.ordinal === checkpoint.ordinal && prior.ordinal >= current.ordinal) {
    return fail('invalid checkpoint order', evidence);
  }
  if (runs.some(r => r.ordinal > current.ordinal)) return unknown('newer run contradicts active invocation', evidence);
  if (!prior) {
    const lowest = Math.min(...runs.map(r => r.ordinal));
    const evicted = runs.length >= 50 && checkpoint.ordinal < lowest;
    return unknown(evicted ? 'checkpoint evicted from complete 50-run window' : 'checkpoint run not found',
      { ...evidence, lowest, evicted });
  }
  if (prior.ordinal !== checkpoint.ordinal) return unknown('checkpoint ordinal mismatch', evidence);
  return pass({ ...evidence, status: prior.status, completedAt: prior.completedAt, checkpoint: checkpoint.checkpoint });
}

function priorPass(sequenceResult, runs, record) {
  if (sequenceResult.status !== 'pass') return unknown('unverified run sequence');
  const { currentOrdinal, checkpointOrdinal, checkpointId, status, checkpoint } = sequenceResult.evidence;
  const between = runs.filter(r => checkpointOrdinal < r.ordinal && r.ordinal < currentOrdinal);
  const missing = currentOrdinal - checkpointOrdinal - 1 - between.length;
  const evidence = { runId: checkpointId, status, checkpoint, missing };
  if (between.length) return fail('intervening runs', { ...evidence, intervening: between.map(r => r.runId) });
  if (missing) return unknown('missing intervening history', evidence);
  if (status === 'completed' && checkpoint !== 'held') return pass(evidence);
  if (!record.holds || !record.writes) return unknown('missing guard or write evidence', evidence);
  const guards = record.holds.filter(line => line.startsWith('- guard: '));
  const guard = /^- guard: runId=(\S+) effects=verified resolution=verified receipt=(\S+); resume: reconcile guarded run$/;
  const match = guards.length === 1 && guard.exec(guards[0]);
  if (!match || match[1] !== checkpointId || record.writes.length) return fail('unresolved checkpoint', evidence);
  return pass({ ...evidence, receipt: match[2] });
}

function pendingWork(record) {
  if (record.result.status !== 'pass') return unknown('invalid continuity');
  const { commanders, jobs, writes, merges, holds } = record;
  const counts = {
    pendingViceCaptain: Number(record.vice.state !== 'idle'),
    pendingCommanders: commanders.filter(c => ['running', 'returned'].includes(c.state)).length,
    activeJobs: jobs.length, pendingWrites: writes.length, incompleteMerges: merges.length,
    actionableHolds: holds.filter(line => !/; resume: user decision only\.?$/.test(line)).length,
  };
  return Object.values(counts).some(Boolean) ? fail('unresolved work', counts) : pass(counts);
}

export function quietFacts(args) {
  const inputFile = readFile(args['--input']);
  const input = readInput(inputFile);
  const record = parseContinuity(readFile(args['--continuity'], continuityCap));
  const observedAt = args['--now'], now = time(observedAt);
  const age = now - time(input.observedAt), fresh = age >= 0 && age <= 300000;
  const observation = { inputSha256: inputFile.sha256, collectedAt: input.observedAt, ageSeconds: age / 1000 };
  const self = nativeValue(input.self), list = inventory(input.inventory);
  const found = discovery(input, fresh, now);
  const elapsed = now - time(record.full);
  const full = { lastFullPass: record.full, ageSeconds: elapsed / 1000 };
  const runs = sequence(self, record, now);
  const members = membership(list, input, record);
  const terms = [];
  const add = (id, result) => terms.push({ id, ...result });
  add('observations', fresh ? pass(observation) : unknown(input.error ?? 'invalid or stale observation time', observation));
  add('continuity', record.result);
  add('identity', identity(input, list, self?.thread, record.lane));
  add('binding', binding(nativeValue(input.schedules), record.lane));
  add('discovery', found.error ? unknown(found.error, found) : pass({ eligible: found.eligible.length, resultCounts: found.counts }));
  add('pr-list', found.error ? unknown('discovery unavailable') :
    compareQuietPRs(record.gate, found.eligible, { optionalHeads: true }));
  add('full-pass-age', !Number.isFinite(elapsed) ? unknown('invalid full-pass timestamp') :
    elapsed >= 0 && elapsed < 14400000 ? pass(full) : fail('expired or future full pass', full));
  add('run-sequence', runs);
  add('prior-pass', priorPass(runs, self?.recentRuns, record));
  const { error, evidence, active, archived, uncertain } = members;
  add('ownership', error ? unknown(error, members) :
    evidence.violations.length ? fail('ownership violations', evidence) : pass(evidence));
  add('lane-idle', active?.length ? fail('busy lane members', { active, archived }) :
    archived?.length ? fail('archived coordinator', { archived }) :
    error ? unknown(error) : uncertain.length ? unknown('unknown lane status', { uncertain }) : pass({ active }));
  add('pending-work', pendingWork(record));
  const counts = { pass: 0, fail: 0, unknown: 0 };
  for (const term of terms) counts[term.status]++;
  return { version: 4, observedAt, terms, counts };
}

if (import.meta.main) {
  if (process.argv.length === 3 && process.argv[2] === '--help') console.log(QUIET_HELP);
  else {
    let args;
    try { args = quietOptions(process.argv.slice(2)); }
    catch (error) {
      console.error('quiet-facts: ' + error.message);
      process.exitCode = 1;
    }
    if (args) {
      const report = quietFacts(args);
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.counts.unknown ? 2 : 0;
    }
  }
}
