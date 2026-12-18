#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { compareQuietPRs } from './pr-digest.js';
import policy from '../references/schedule-policy.json';

const HELP = `schedule-drift — canonical schedule comparison (R2 fact mode)
  quiet-facts --help  Saved-input review-manager observations (separate fact mode).
  bun schedule-drift.js --export FILE --bindings FILE [--prompts DIR] [--now ISO] [--max-age-seconds N]
  --export FILE   Saved JSON: {version:1,host,exportedAt,complete:true,tasks:[{scheduledTaskId,
                  projectId,prompt,schedule,enabled}]}. Export every relevant project; never use a live database.
  --bindings FILE Private JSON: {host,schedules:[{promptFile,scheduledTaskId,projectId,enabled,schedule,
                  values:{HOST_TOKEN:"literal value"}}]}. Declare all three packaged prompt filenames exactly once.
                  For intentional host exclusions use {promptFile,absent:true,scheduledTaskId?:expectedId}.
                  Fresh complete matching-host coverage yields n/a; any matching declared task ID fails.
                  Without a task ID, absent:true is an explicit host-scope declaration, not identity discovery.
                  Values substitute only explicit {{HOST_TOKEN}} placeholders.
                  Prompt comparison ignores trailing LF characters only; all other whitespace remains exact.
                  A live prompt containing any unfilled {{HOST_ prefix fails, even if bound bytes match.
                  Schedule is the exact host declaration; review-manager additionally requires interval 1800000.
                  The review-manager row can declare workflow:{mode:"shadow"|"report"}.
                  The same export then includes registry and journal from workflow observe input.
                  Workflow coverage and the enabled native predecessor are separate activation facts.
  --prompts DIR   Directory containing the three packaged prompt files; default: installed ../references.
  --now ISO       Observation time with timezone; default: current UTC. Saved times prove no live delivery.
  --max-age-seconds N Maximum export age, inclusive; positive integer, default 300. Future exports are unknown.
  --help         Show flags, schema, effects and limitations.
No writes, subprocesses, network, database access, schedule mutations or persistent state.
Stdout reports per-term pass/fail/unknown/n/a with evidence and counts only; no aggregate verdict or authority.
Exports and bindings stay private. Output contains hashes and filenames, never prompts, IDs or host values.
Missing, malformed, unavailable, stale or incomplete evidence is unknown; no comparison passes without fresh coverage.
Exit: 0 measured (including failed facts), 1 invalid CLI/error, 2 incomplete (unknown facts).
`;
const files = ['review-manager-prompt.md', 'pr-triage-nightly.md', 'test-audit-weekly.md'];
const sha256 = (bytes) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const time = (value) => typeof value === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonempty = (v) => typeof v === 'string' && v.length > 0;
const ordered = (value) => Array.isArray(value) ? value.map(ordered) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered(value[key])])) : value;
const equal = (a, b) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));

function options(argv) {
  const args = { '--prompts': `${import.meta.dir}/../references`, '--now': new Date().toISOString(), '--max-age-seconds': '300' };
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!['--export', '--bindings', '--prompts', '--now', '--max-age-seconds'].includes(key) || !argv[i + 1] || seen.has(key)) {
      throw new Error(`invalid argument: ${key}`);
    }
    seen.add(key);
    args[key] = argv[i + 1];
  }
  if (!args['--export'] || !args['--bindings'] || !Number.isFinite(time(args['--now'])) ||
      !/^[1-9]\d*$/.test(args['--max-age-seconds']) || !Number.isSafeInteger(Number(args['--max-age-seconds']))) {
    throw new Error('expected --export, --bindings, timezone-qualified --now and positive --max-age-seconds');
  }
  return args;
}

function compare(args) {
  const terms = [];
  const term = (id, status, evidence) => terms.push({ id, status, evidence });
  let source, bindings, exportSha256 = null, bindingsSha256 = null;
  try {
    const bytes = readFileSync(args['--export']);
    exportSha256 = sha256(bytes);
    source = JSON.parse(bytes.toString());
    const declared = readFileSync(args['--bindings']);
    bindingsSha256 = sha256(declared);
    bindings = JSON.parse(declared.toString());
  } catch { /* A missing or malformed saved export/binding is unavailable evidence. */ }
  const age = (time(args['--now']) - time(source?.exportedAt)) / 1000;
  const fresh = source?.version === 1 && source.complete === true && nonempty(source.host) &&
    Array.isArray(source.tasks) && Number.isFinite(age) && age >= 0 && age <= Number(args['--max-age-seconds']);
  const declared = object(bindings) && nonempty(bindings.host) && Array.isArray(bindings.schedules);
  term('export', fresh ? 'pass' : 'unknown', fresh ? `complete export; age ${age}s; sha256 ${exportSha256}` : 'unavailable, incomplete, malformed, stale or future export');
  term('host', !fresh || !declared ? 'unknown' : source.host === bindings.host ? 'pass' : 'fail', 'export host compared with private declared host');
  for (const file of files) {
    const rows = declared ? bindings.schedules.filter((b) => b?.promptFile === file) : [];
    const binding = rows.length === 1 ? rows[0] : null;
    const tasks = fresh && nonempty(binding?.scheduledTaskId)
      ? source.tasks.filter((t) => t?.scheduledTaskId === binding.scheduledTaskId) : [];
    const task = tasks.length === 1 ? tasks[0] : null;
    if (binding?.absent === true) {
      const status = !fresh || source.host !== bindings.host ? 'unknown' : tasks.length ? 'fail' : 'n/a';
      for (const suffix of ['binding', 'prompt', 'cadence', 'enabled']) {
        term(`${file}.${suffix}`, status, 'explicit host exclusion; fresh complete matching-host export required; any declared task ID must be absent');
      }
      continue;
    }
    const usable = fresh && declared && rows.length === 1 && task !== null;
    const fact = (suffix, known, matches, evidence) => term(`${file}.${suffix}`,
      !usable || !known ? 'unknown' : matches ? 'pass' : 'fail', evidence);
    fact('binding', nonempty(binding?.projectId) && nonempty(task?.projectId),
      task?.projectId === binding?.projectId, 'exact schedule ID and project binding; missing or duplicate identities are unknown');
    let expected = null, packagedSha256 = null;
    try {
      const bytes = readFileSync(`${args['--prompts']}/${file}`);
      packagedSha256 = sha256(bytes);
      expected = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      expected = expected.replace(/\{\{(HOST_[A-Z_]+)\}\}/g, (_, key) => {
        if (!object(binding?.values) || typeof binding.values[key] !== 'string') throw new Error('unbound host token');
        return binding.values[key];
      });
    } catch { expected = null; }
    const unfilled = nonempty(task?.prompt) && task.prompt.includes('{{HOST_');
    fact('prompt', nonempty(task?.prompt) && (unfilled || expected !== null),
      !unfilled && expected !== null && nonempty(task?.prompt) && expected.replace(/\n+$/, '') === task.prompt.replace(/\n+$/, ''),
      `live host tokens must be filled; exact UTF-8 bytes after declared host-token substitution, excluding trailing LF; packaged sha256 ${packagedSha256 ?? 'unavailable'}`);
    const scheduleKnown = validSchedule(binding?.schedule) && validSchedule(task?.schedule);
    const canonical = file !== files[0] || equal(binding?.schedule, { type: 'interval', everyMs: 1800000 });
    fact('cadence', scheduleKnown, canonical && equal(task?.schedule, binding?.schedule), 'exact declared schedule; review-manager interval fixed at 1800000ms');
    fact('enabled', typeof binding?.enabled === 'boolean' && typeof task?.enabled === 'boolean',
      task?.enabled === binding?.enabled, 'enabled state compared with private declaration');
    if (file === files[0] && binding?.workflow) {
      const usable = fresh && declared && source.host === bindings.host;
      for (const [id, status, evidence] of reviewWorkflowFacts(usable ? source : null, binding, task, time(args['--now']))) {
        term(`review-manager-workflow.${id}`, status, evidence);
      }
    }
  }
  const counts = Object.fromEntries(['pass', 'fail', 'unknown', 'n/a'].map((s) => [s, terms.filter((t) => t.status === s).length]));
  return { version: 1, observedAt: args['--now'], exportSha256, bindingsSha256, terms, counts };
}

function reviewWorkflowFacts(source, binding, task, now) {
  const { name, version, host, trigger, intervalMs, modes } = policy.workflow;
  const rows = source?.registry?.workflows;
  const defined = Array.isArray(rows) && Object.hasOwn(source.registry.definition ?? {}, 'problem');
  const matches = defined ? rows.filter((row) => row?.name === name) : [];
  const exact = matches.length === 1 && matches[0].version === version;
  const registration = !defined ? 'unknown' : exact && source.host === host &&
    source.registry.definition.problem === null ? 'pass' : 'fail';
  const triggers = source?.journal?.complete === true && Array.isArray(source.journal.triggers)
    ? source.journal.triggers.filter((row) => row?.triggerId?.startsWith?.(name + '/')) : null;
  const next = triggers?.length === 1 ? time(triggers[0].nextAt) : NaN;
  const cadence = !triggers || !defined ? 'unknown' : exact && equal(matches[0].triggers, [trigger]) &&
    triggers.length === 1 && triggers[0].triggerId === `${name}/every:${intervalMs}` && next > now &&
    next <= now + intervalMs ? 'pass' : 'fail';
  const predecessor = !source || typeof task?.enabled !== 'boolean' ? 'unknown' :
    task.enabled && binding.enabled === true && source.host === host && task.projectId === binding.projectId ? 'pass' : 'fail';
  return [
    ['registry', registration, 'expected live version, host and loader status from the native registry'],
    ['cadence', cadence, 'canonical registry cadence and one next due trigger in the current interval'],
    ['predecessor', predecessor, 'native Review manager remains enabled during shadow or report testing'],
    ['cutover', modes.includes(binding.workflow.mode) ? 'n/a' : 'fail', 'project coverage remains unknown on T3 0.1.12'],
  ];
}

function validSchedule(s) {
  if (!object(s)) return false;
  if (s.type === 'interval') return Number.isSafeInteger(s.everyMs) && s.everyMs > 0;
  if (s.type !== 'fixed_time' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s.timeOfDay)) return false;
  return s.weekdays === undefined || s.weekdays === null || Array.isArray(s.weekdays) && s.weekdays.length > 0 &&
    s.weekdays.every((d) => Number.isSafeInteger(d) && d >= 0 && d <= 6);
}

const QUIET_HELP = `schedule-drift quiet-facts — raw saved-input observations
  bun --no-env-file <installed>/schedule-drift.js quiet-facts --input FILE --continuity FILE [--now ISO]
  --input FILE JSON enclosing raw outputs without projecting or inventing row fields:
    {observedAt,repository:"owner/name",login,reap:{exitCode,dockerAvailable},
     searches:[REVIEW_REQUESTED_ARRAY,INVOLVES_ARRAY],inventory:{args,value},prior:READ_RESPONSE}.
    observedAt is the UTC collection time; repository/login/reap are the existing pass context/results.
    searches are the two gh search prs --limit 1000 JSON arrays exactly as printed:
      number, repository.nameWithOwner, updatedAt, isDraft, author.login; headRefOid when returned.
    Completeness is array length <1000 for BOTH searches; errors/missing arrays are unknown.
    Omitted head OIDs stay unobserved, never synthesized. Compare repository/number/updatedAt
    and only returned OIDs via pr-digest; new/changed fingerprints fail even without an OID.
    inventory is the T29 t3_thread_list {args,value} contract: merged pages, nextCursor:null,
    total matching threads.length; first args include includeSubagents:true and projectId
    (or allProjects:true), cursor absent/0. statuses may be exactly the five busy statuses below;
    no settled/snoozed/titleContains filters. Completeness covers that query, not all history.
    Keep native threadId/projectId/parentThreadId/status/settled/latestRunId and currentThreadId.
    prior is ONE raw t3_thread_read of the recorded prior thread, including its thread metadata;
    no other thread reads or caller-derived guard/liveness/completeness fields are required.
    Raw MCP structuredContent or text-content wrappers are also accepted.
    Native preparing/queued/starting/running/waiting are busy regardless of settlement/guards;
    completed/failed/cancelled/interrupted/rolled_back are terminal. Idle has no active run.
    Unknown status is unknown. Descendants come from native parentThreadId relationships.
  --continuity FILE Saved progress.md with Lane state, Open holds, Watermarks, Last pass.
    Lane state uses run-record.md's scheduledTaskId, threadId/runId, workspace and exact
    terminal receipt: SCHEDULE, THREAD/RUN, WORKSPACE, RECEIPT; read before replacement.
    Active PR jobs and descendants: none, or PR, TASK/CHILD/RUN, OWNER, REVISION, STATE.
    Recorded pass/job IDs and native parent edges define the lane, never project membership.
    Native scheduledTaskId, when present, identifies other passes; unknown lineage stays unknown.
    Native user-created roots and their descendants are outside this lane.
    The legacy '- threadId: ID' record is accepted during migration. Guards use recorded '- ID: held|flagged', '; state:' / '; guard:'
    or '; resume: user decision only' on that exact thread's line, never agent judgment.
    Open holds: '- none' or one line per hold; '; resume: user decision only' (optional final period) is user-only.
    Pending rows in Lane state/Watermarks/Open holds start with unserved/capacity-deferred/
    INCOMPLETE/re-eligible or use '; status: STATE'. Historical Last pass prose is not pending.
    Watermarks: '- Quiet gate: JSON [repo#number,headRefOid,updatedAt] triples';
    '- Last full pass: UTC ISO'. Optional '- Non-lane roots: JSON threadId array' records
    roots proven unrelated during full reconciliation, including omitted idle parents.
    Missing/malformed continuity stays unknown; exclusions never override a recorded lane root.
  --now ISO Observation time with timezone; default current UTC; collection age must be 0..300s.
  --help Show flags, input contract, effects and limitations.
No writes, subprocesses, network, T3 calls, database access or persistent state. Run from cwd /.
Facts only; counts, no aggregate verdict or authority. Driver applies quiet/full/hold rules.
Exit: 0 measured (including fail), 1 invalid CLI, 2 incomplete/unknown, including read/JSON failure.
`;

const terminalRuns = ['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'];
const activeRuns = ['preparing', 'queued', 'starting', 'running', 'waiting'];
const repoName = (v) => typeof v === 'string' && /^[\w.-]+\/[\w.-]+$/.test(v);
const section = (text, name) => text.match(new RegExp(`^## ${name}\\s*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm'))?.[1];
function quietOptions(argv) {
  const args = { '--now': new Date().toISOString() }, seen = new Set();
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--input', '--continuity', '--now'].includes(argv[i]) || !argv[i + 1] || seen.has(argv[i])) throw Error('invalid quiet-facts argument');
    seen.add(argv[i]); args[argv[i]] = argv[i + 1];
  }
  if (!args['--input'] || !args['--continuity'] || !Number.isFinite(time(args['--now']))) throw Error('expected --input, --continuity and timezone-qualified --now');
  return args;
}
// Preserve tool outputs: unwrap MCP packaging, never project caller-invented row fields.
function nativeValue(value) {
  if (value?.isError) return null;
  if (value?.structuredContent) return value.structuredContent;
  if (Array.isArray(value?.content)) {
    try { return JSON.parse(value.content.find(item => item.type === 'text')?.text); } catch { return null; }
  }
  return value;
}
function rawQuietFacts(args, input, continuity, inputSha256, continuitySha256) {
  const terms = [], term = (id, status, evidence) => terms.push({ id, status, evidence });
  const age = (time(args['--now']) - time(input.observedAt)) / 1000;
  const fresh = Number.isFinite(age) && age >= 0 && age <= 300;
  term('observations', fresh ? 'pass' : 'unknown', { ageSeconds: Number.isFinite(age) ? age : null, inputSha256 });
  const sections = Object.fromEntries(['Lane state', 'Open holds', 'Watermarks', 'Last pass'].map(name => [name, section(continuity, name)]));
  const continuityKnown = Object.values(sections).every(nonempty);
  term('continuity', continuityKnown ? 'pass' : 'unknown', { continuitySha256 });
  const snapshot = input.inventory, call = snapshot?.args, value = nativeValue(snapshot?.value), rows = value?.threads;
  const byId = new Map();
  let complete = fresh && call && Array.isArray(rows) && !snapshot.isError && !value.isError && value.complete !== false && !value.truncated && !value.hasMore &&
    value.nextCursor === null && value.total === rows.length && call.includeSubagents === true &&
    (call.cursor === undefined || call.cursor === 0) && !['settled', 'snoozed', 'titleContains'].some(key => Object.hasOwn(call, key)) &&
    (call.statuses === undefined || Array.isArray(call.statuses) && equal([...call.statuses].sort(), [...activeRuns].sort()));
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!nonempty(row?.threadId) || !nonempty(row?.projectId) || byId.has(row.threadId) ||
      !(row.parentThreadId === null || nonempty(row.parentThreadId)) || row.parentThreadId === row.threadId) { complete = false; continue; }
    byId.set(row.threadId, row);
  }
  for (const row of byId.values()) {
    const seen = new Set([row.threadId]); let parent = row.parentThreadId;
    while (byId.has(parent)) {
      if (seen.has(parent)) { complete = false; break; }
      seen.add(parent); parent = byId.get(parent).parentThreadId;
    }
  }
  const self = byId.get(value?.currentThreadId), projectId = self?.projectId;
  const scoped = complete && self && (call.allProjects === true || nonempty(call.projectId) && call.projectId === projectId &&
    [...byId.values()].every(row => row.projectId === projectId));
  const identity = !!scoped && repoName(input.repository);
  term('identity', identity ? 'pass' : 'unknown', { repository: input.repository ?? null, projectId: projectId ?? null, selfThreadId: self?.threadId ?? null });
  const reap = input.reap;
  term('reap', !Number.isInteger(reap?.exitCode) || typeof reap?.dockerAvailable !== 'boolean' ? 'unknown' :
    reap.exitCode === 0 && reap.dockerAvailable ? 'pass' : 'fail', reap ?? 'no saved reap result');
  let discovery = fresh && nonempty(input.login) && Array.isArray(input.searches) && input.searches.length === 2;
  const prs = new Map();
  for (const raw of Array.isArray(input.searches) ? input.searches : []) {
    const found = nativeValue(raw), seen = new Set();
    if (!Array.isArray(found) || found.length >= 1000) { discovery = false; continue; }
    for (const pr of found) {
      const repository = pr?.repository?.nameWithOwner, key = `${repository}#${pr?.number}`;
      if (!repoName(repository) || !Number.isSafeInteger(pr?.number) || pr.number < 1 || seen.has(key) ||
        !nonempty(pr.author?.login) || typeof pr.isDraft !== 'boolean' || !Number.isFinite(time(pr.updatedAt)) ||
        time(pr.updatedAt) > time(args['--now']) || pr.headRefOid !== undefined && !/^[a-f0-9]{40,64}$/.test(pr.headRefOid)) {
        discovery = false; continue;
      }
      seen.add(key);
      if (pr.author.login.toLowerCase() === input.login?.toLowerCase?.() || pr.isDraft || pr.state && pr.state.toLowerCase() !== 'open') continue;
      const row = [key, pr.headRefOid ?? null, pr.updatedAt];
      if (prs.has(key) && !equal(prs.get(key), row)) discovery = false;
      prs.set(key, row);
    }
  }
  term('discovery', discovery ? 'pass' : 'unknown', { eligible: prs.size, resultCounts: input.searches?.map?.(r => nativeValue(r)?.length ?? null) ?? [] });
  let previous;
  try { previous = JSON.parse(sections.Watermarks?.match(/^- Quiet gate: (.+)$/m)?.[1]); } catch { /* unknown watermark */ }
  const comparison = compareQuietPRs(previous, [...prs.values()], { optionalHeads: true });
  term('pr-list', discovery && continuityKnown ? comparison.status : 'unknown', comparison.evidence);
  const elapsed = time(args['--now']) - time(sections.Watermarks?.match(/^- Last full pass: (.+)$/m)?.[1]);
  term('full-pass-age', !continuityKnown || !Number.isFinite(elapsed) ? 'unknown' : elapsed >= 0 && elapsed < 14400000 ? 'pass' : 'fail',
    { ageSeconds: Number.isFinite(elapsed) ? elapsed / 1000 : null });
  const laneText = sections['Lane state'] ?? '';
  const passRecords = [...laneText.matchAll(/^- scheduledTaskId, threadId\/runId, workspace and exact terminal receipt: ([^,]+), ([^/\s,]+)\/([^,]+), ([^,]+), (.+)$/gm)];
  const priorIds = passRecords.length ? passRecords.map(m => m[2]) : [...laneText.matchAll(/^- threadId: (\S+)$/gm)].map(m => m[1]);
  const schedules = new Set(passRecords.map(m => m[1]));
  const jobs = laneText.match(/^- Active PR jobs and descendants: (.+)$/m)?.[1];
  const jobRecords = jobs === 'none' ? [] : jobs?.split(/;\s*(?=[\w.-]+\/[\w.-]+#\d+,)/).map(row => row.match(/^[\w.-]+\/[\w.-]+#\d+, [^/\s,]+\/([^/\s,]+)\/[^,]+, [^,]+, [^,]+, .+$/));
  const jobsKnown = jobs === 'none' || Array.isArray(jobRecords) && jobRecords.length > 0 && jobRecords.every(Boolean);
  const read = nativeValue(input.prior?.value ?? input.prior), prior = read?.thread;
  const knownStatus = row => row && [...terminalRuns, ...activeRuns, 'idle'].includes(row.status);
  const priorKnown = identity && priorIds.length > 0 && prior?.threadId === priorIds[0] && prior.threadId !== self.threadId &&
    prior.projectId === projectId && typeof prior.settled === 'boolean' && knownStatus(prior);
  const laneIds = new Set([...priorIds, ...(jobRecords ?? []).filter(Boolean).map(m => m[1])]);
  let outsideRoots = [], outsideKnown = true;
  const outsideRecords = [...(sections.Watermarks ?? '').matchAll(/^- Non-lane roots: (.*)$/gm)];
  if (outsideRecords.length) {
    try { outsideRoots = JSON.parse(outsideRecords[0][1]); } catch { outsideRoots = null; }
    outsideKnown = outsideRecords.length === 1 && Array.isArray(outsideRoots) && outsideRoots.every(nonempty) &&
      new Set(outsideRoots).size === outsideRoots.length && outsideRoots.every(id => !laneIds.has(id) && id !== self?.threadId &&
        !schedules.has(byId.get(id)?.scheduledTaskId) &&
        (!byId.has(id) || byId.get(id).parentThreadId === null));
  }
  const outsideIds = new Set(outsideKnown ? outsideRoots : []);
  const membership = new Map();
  function member(row, seen = new Set()) {
    if (membership.has(row.threadId)) return membership.get(row.threadId);
    if (laneIds.has(row.threadId)) return true;
    if (outsideIds.has(row.threadId)) return false;
    if (nonempty(row.scheduledTaskId) && schedules.size) return schedules.has(row.scheduledTaskId);
    if (seen.has(row.threadId)) return null;
    seen.add(row.threadId);
    if (laneIds.has(row.parentThreadId)) return true;
    if (outsideIds.has(row.parentThreadId)) return false;
    if (byId.has(row.parentThreadId)) return member(byId.get(row.parentThreadId), seen);
    if (row.parentThreadId !== null) return null;
    if (row.projectId !== projectId || row.scheduledTaskId === null ||
      row.createdBy === 'user' || ['web', 'mobile'].includes(row.creationSource)) return false;
    return null;
  }
  for (const row of byId.values()) membership.set(row.threadId, member(row));
  const candidates = [...byId.values()].filter(row => row.threadId !== self?.threadId);
  const laneRows = candidates.filter(row => membership.get(row.threadId) === true);
  const ambiguous = candidates.filter(row => membership.get(row.threadId) === null && !terminalRuns.includes(row.status) && row.status !== 'idle');
  const laneKnown = identity && priorIds.length > 0 && jobsKnown && outsideKnown && ambiguous.length === 0 && laneRows.every(knownStatus);
  const threadsKnown = laneKnown && priorKnown;
  const descendants = laneRows.filter(row => row.parentThreadId !== null).map(row => row.threadId);
  term('thread-readbacks', threadsKnown ? 'pass' : 'unknown', { listed: laneRows.length, descendantThreadIds: descendants, priorThreadId: prior?.threadId ?? null, priorReads: prior ? 1 : 0 });
  term('ownership', threadsKnown && continuityKnown ? 'pass' : 'unknown', { completeInventory: !!scoped, projectId: projectId ?? null, total: value?.total ?? null, recordedNonLaneRoots: outsideKnown ? outsideRoots : null, ambiguousThreadIds: ambiguous.map(row => row.threadId) });
  const holds = sections['Open holds']?.trim().split('\n').filter(nonempty) ?? [];
  const userOnly = line => /; resume: user decision only\.?$/i.test(line);
  const holdKnown = holds.length > 0 && (holds.length === 1 && holds[0] === '- none' || holds.every(line => /^- .+: .+; resume: [^;]+$/.test(line)));
  const priorLines = [...laneText.split('\n'), ...holds].filter(line => priorIds[0] &&
    (line.startsWith(`- ${priorIds[0]}:`) || line === `- threadId: ${priorIds[0]}` || passRecords.some(m => m[2] === priorIds[0] && m[0] === line)));
  const guarded = priorLines.some(line => /(?:^- \S+:\s*|;\s*(?:state|guard):\s*)(?:held|flagged|owned watch|pending receipt|wedged|stalled owner|protected)\b/i.test(line) || userOnly(line));
  const terminal = row => terminalRuns.includes(row.status);
  term('prior-pass', !priorKnown || !continuityKnown || !holdKnown ? 'unknown' : prior.settled || terminal(prior) && guarded ? 'pass' : 'fail',
    { threadId: prior?.threadId ?? null, status: prior?.status ?? null, settled: prior?.settled ?? null, recordedGuard: guarded });
  const nonterminal = row => activeRuns.includes(row.status);
  const busy = [...laneRows, ...(priorKnown ? [prior] : [])].filter(row => row.threadId !== self?.threadId && nonterminal(row)).map(row => row.threadId);
  term('lane-idle', identity && busy.length ? 'fail' : !laneKnown ? 'unknown' : 'pass', { nonterminalThreadIds: [...new Set(busy)], ambiguousThreadIds: ambiguous.map(row => row.threadId) });
  const recorded = [sections['Lane state'], sections.Watermarks, sections['Open holds']].filter(Boolean).join('\n');
  const event = /^- (?:unserved|capacity-deferred|INCOMPLETE|re-eligible)\b|;\s*status:\s*(?:unserved|capacity-deferred|INCOMPLETE|re-eligible)\b/gm;
  const pendingEvent = event.test(recorded);
  const pending = pendingEvent || jobs !== 'none' || holds.some(line =>
    !/^- none$/i.test(line) && !userOnly(line));
  term('pending-work', continuityKnown && pendingEvent ? 'fail' : !continuityKnown || !holdKnown || !nonempty(jobs) ? 'unknown' : pending ? 'fail' : 'pass',
    { activeJobs: jobs ?? null, holds, pending });
  const counts = Object.fromEntries(['pass', 'fail', 'unknown', 'n/a'].map(s => [s, terms.filter(t => t.status === s).length]));
  return { version: 2, observedAt: args['--now'], terms, counts };
}

function quietFacts(args) {
  let input, continuity = '', inputSha256 = null, continuitySha256 = null;
  try { const bytes = readFileSync(args['--input']); inputSha256 = sha256(bytes); input = JSON.parse(bytes.toString()); } catch { /* unknown input */ }
  try { const bytes = readFileSync(args['--continuity']); continuitySha256 = sha256(bytes); continuity = bytes.toString(); } catch { /* unknown continuity */ }
  return rawQuietFacts(args, input ?? {}, continuity, inputSha256, continuitySha256);
}

const AUDIT_HELP = `schedule-drift audit — five-host schedule, trigger and run receipt audit
  bun schedule-drift.js audit --export FILE ... --now ISO [--max-age-seconds N] [--run-window-seconds N] [--json]
  --export FILE  Repeatable saved host export, one per host:
                 {version:1,host,exportedAt,complete:true,tasks:[{scheduledTaskId,enabled,...}],
                  declared:{schedules:[{scheduledTaskId,enabled}],workflows:[{name,version,triggers:[...]}]},
                  registry:{definition:{problem},workflows:[{name,version,triggers}]},
                  journal:{complete:true,triggers:[{triggerId,nextAt}]},
                  runs:{complete:true,receipts:[{triggerId|scheduledTaskId,runId,status,at}]}}.
                 declared comes from the host's private binding. registry and journal are the
                 native workflow observe input; runs are saved run receipts for the same host.
                 An export naming a host outside the five exits 1; an unreadable one is ignored.
  --now ISO      Observation time with timezone. Required.
  --max-age-seconds N     Maximum export age, inclusive; default 300. Future exports are unknown.
  --run-window-seconds N  A receipt counts as recent when its at is within N seconds before
                          --now; default 86400.
  --json         Print the JSON report (default output is also JSON).
  --help         Show this help.
Rows: one required row per host io, iobook, iobox, iosatellite, axat-vps, in that order,
each with terms HOST.export, HOST.schedules, HOST.triggers, HOST.runs.
  export     one fresh complete export for the host; missing, duplicate, stale, future,
             incomplete or malformed is unknown and makes the host's other terms unknown.
  schedules  each declared schedule exists exactly once with its declared enabled state.
             No declaration is unknown; an empty declaration is n/a.
  triggers   loader problem is null, each declared workflow is registered once at its version
             and triggers, and no undeclared workflow is registered. Each registered trigger
             "every N<s|m|h|d>" has exactly one journal entry NAME/every:<ms> whose nextAt is
             after exportedAt and at most one interval later, and no other journal entry exists.
             A missing registry, an incomplete or malformed journal, or a trigger in any other
             form is unknown.
  runs       each active trigger (every registered trigger, every journal trigger and every
             enabled task) has its own receipt within the run window. A receipt carries exactly
             one of triggerId or scheduledTaskId plus runId, status and a timezone-qualified at.
             A registered trigger without one fails; an incomplete list or any malformed receipt
             is unknown; no active trigger is n/a. Receipt status is recorded, not judged.
  When terms disagree, fail outranks unknown, which outranks pass.
No writes, subprocesses, network, database access, schedule mutations or persistent state.
Evidence prints counts, workflow names and hashed schedule IDs, never prompts or host values.
Output: {schemaVersion:1, tool, mode, observedAt, terms:[{term, state, evidence}], counts,
grantsAuthority:false}. Output never grants authority.
Exit: 0 every term passes or is n/a, 1 invalid usage, 2 any fail or unknown.
`;
const AUDIT_HOSTS = ['io', 'iobook', 'iobox', 'iosatellite', 'axat-vps'];
const idHash = (value) => sha256(String(value)).slice(0, 12);
const worst = (states) => states.includes('fail') ? 'fail' : states.includes('unknown') ? 'unknown' : 'pass';

function auditOptions(argv) {
  const args = { '--export': [], '--max-age-seconds': '300', '--run-window-seconds': '86400' }, seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--json') continue;
    const value = argv[++i];
    if (!['--export', '--now', '--max-age-seconds', '--run-window-seconds'].includes(key) || !value || value.startsWith('--') ||
        key !== '--export' && seen.has(key)) throw Error(`invalid audit argument: ${key}`);
    seen.add(key);
    if (key === '--export') args[key].push(value);
    else args[key] = value;
  }
  const positive = (value) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
  if (!args['--export'].length || !Number.isFinite(time(args['--now'])) ||
      !positive(args['--max-age-seconds']) || !positive(args['--run-window-seconds'])) {
    throw Error('expected --export FILE ..., timezone-qualified --now and positive --max-age-seconds and --run-window-seconds');
  }
  return args;
}

function auditSchedules(source) {
  const declared = source.declared?.schedules;
  if (!Array.isArray(declared) || !declared.every((d) => nonempty(d?.scheduledTaskId) && typeof d.enabled === 'boolean')) {
    return ['unknown', 'schedule declaration missing or malformed'];
  }
  if (!declared.length) return ['n/a', 'no declared schedules'];
  const states = [], missing = [], mismatched = [];
  for (const want of declared) {
    const found = source.tasks.filter((task) => task?.scheduledTaskId === want.scheduledTaskId);
    if (found.length !== 1) { missing.push(idHash(want.scheduledTaskId)); states.push('fail'); }
    else if (typeof found[0].enabled !== 'boolean') states.push('unknown');
    else if (found[0].enabled !== want.enabled) { mismatched.push(idHash(want.scheduledTaskId)); states.push('fail'); }
    else states.push('pass');
  }
  return [worst(states), { declared: declared.length, missing, enabledMismatch: mismatched }];
}

const UNIT_MS = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
// A registry trigger "every 30m" has the journal identity NAME/every:1800000; other forms are unknown.
const intervalMs = (trigger) => {
  const match = typeof trigger === 'string' ? /^every ([1-9]\d*)([smhd])$/.exec(trigger) : null;
  return match ? Number(match[1]) * UNIT_MS[match[2]] : null;
};

// Journal identities every registered trigger must have, or null when any registry row or trigger is malformed.
function expectedTriggers(registry) {
  const out = [];
  for (const row of registry.workflows) {
    if (!nonempty(row?.name) || !Array.isArray(row.triggers)) return null;
    for (const trigger of row.triggers) {
      const ms = intervalMs(trigger);
      if (!ms) return null;
      out.push({ id: `${row.name}/every:${ms}`, ms });
    }
  }
  return out;
}

const validJournal = (journal) => journal?.complete === true && Array.isArray(journal.triggers) &&
  journal.triggers.every((t) => nonempty(t?.triggerId) && Number.isFinite(time(t.nextAt)));

function auditTriggers(source) {
  const declared = source.declared?.workflows, registry = source.registry, journal = source.journal;
  const validDeclared = Array.isArray(declared) && declared.every((w) => nonempty(w?.name) && Number.isSafeInteger(w.version) &&
    Array.isArray(w.triggers));
  if (!validDeclared || !object(registry?.definition) || !Object.hasOwn(registry.definition, 'problem') ||
      !Array.isArray(registry.workflows) || !validJournal(journal)) {
    return ['unknown', 'workflow declaration, registry or complete journal missing or malformed'];
  }
  const expected = expectedTriggers(registry);
  if (!expected) return ['unknown', 'a registered trigger is not an every-N interval or a registry row is malformed'];
  const names = declared.map((w) => w.name);
  const drift = declared.filter((want) => {
    const rows = registry.workflows.filter((row) => row?.name === want.name);
    return rows.length !== 1 || rows[0].version !== want.version || !equal(rows[0].triggers, want.triggers);
  }).map((w) => w.name);
  const undeclared = registry.workflows.filter((row) => !names.includes(row.name)).map((row) => String(row.name));
  const exportedAt = time(source.exportedAt);
  const ids = expected.map((t) => t.id);
  const unscheduled = [], offCadence = [];
  for (const { id, ms } of expected) {
    const rows = journal.triggers.filter((t) => t.triggerId === id);
    const next = rows.length === 1 ? time(rows[0].nextAt) : NaN;
    if (rows.length !== 1 || ids.filter((other) => other === id).length !== 1) unscheduled.push(id);
    else if (!(next > exportedAt && next <= exportedAt + ms)) offCadence.push(id);
  }
  const unregistered = journal.triggers.filter((t) => !ids.includes(t.triggerId)).map((t) => t.triggerId);
  const problem = registry.definition.problem !== null;
  if (!problem && !declared.length && !registry.workflows.length && !journal.triggers.length) return ['n/a', 'no declared or registered workflows'];
  const state = problem || drift.length || undeclared.length || unscheduled.length || offCadence.length || unregistered.length ? 'fail' : 'pass';
  return [state, { loaderProblem: problem, drift, undeclared, unscheduled, offCadence, unregistered }];
}

// A receipt has exactly one identity, a runId, a status and a timezone-qualified time.
const validReceipt = (r) => object(r) && nonempty(r.runId) && nonempty(r.status) && Number.isFinite(time(r.at)) &&
  ['triggerId', 'scheduledTaskId'].filter((key) => Object.hasOwn(r, key)).length === 1 &&
  (nonempty(r.triggerId) || nonempty(r.scheduledTaskId));

function auditRuns(source, now, windowMs) {
  const expected = Array.isArray(source.registry?.workflows) ? expectedTriggers(source.registry) : null;
  if (!expected || !validJournal(source.journal)) return ['unknown', 'active trigger inventory unknown'];
  const triggerIds = [...new Set([...expected.map((t) => t.id), ...source.journal.triggers.map((t) => t.triggerId)])];
  const active = [
    ...triggerIds.map((id) => ['triggerId', id]),
    ...source.tasks.filter((task) => task?.enabled === true && nonempty(task.scheduledTaskId)).map((task) => ['scheduledTaskId', task.scheduledTaskId]),
  ];
  if (!active.length) return ['n/a', 'no active triggers'];
  const receipts = source.runs?.complete === true && Array.isArray(source.runs.receipts) ? source.runs.receipts : null;
  if (!receipts?.every(validReceipt)) return ['unknown', { active: active.length, receipts: 'incomplete, missing or malformed' }];
  const recent = (r) => time(r.at) <= now && time(r.at) >= now - windowMs;
  const missing = active.filter(([key, id]) => !receipts.some((r) => r[key] === id && recent(r)))
    .map(([key, id]) => key === 'triggerId' ? id : `schedule:${idHash(id)}`);
  return [missing.length ? 'fail' : 'pass', { active: active.length, withoutRecentReceipt: missing, windowSeconds: windowMs / 1000 }];
}

function auditHosts(args) {
  const byHost = new Map(AUDIT_HOSTS.map((host) => [host, []]));
  let unreadable = 0;
  for (const path of args['--export']) {
    let source;
    try { source = JSON.parse(readFileSync(path, 'utf8')); } catch { unreadable++; continue; }
    if (!object(source) || !nonempty(source.host)) { unreadable++; continue; }
    if (!byHost.has(source.host)) throw Error('export names a host outside io, iobook, iobox, iosatellite, axat-vps');
    byHost.get(source.host).push(source);
  }
  const now = time(args['--now']), maxAge = Number(args['--max-age-seconds']), windowMs = Number(args['--run-window-seconds']) * 1000;
  const terms = [];
  for (const [host, rows] of byHost) {
    const source = rows.length === 1 ? rows[0] : null;
    const age = (now - time(source?.exportedAt)) / 1000;
    const fresh = source?.version === 1 && source.complete === true && Array.isArray(source.tasks) &&
      Number.isFinite(age) && age >= 0 && age <= maxAge;
    terms.push({ term: `${host}.export`, state: fresh ? 'pass' : 'unknown', evidence: { exports: rows.length, ageSeconds: Number.isFinite(age) ? age : null } });
    const facts = fresh ? [auditSchedules(source), auditTriggers(source), auditRuns(source, now, windowMs)]
      : Array(3).fill(['unknown', 'no single fresh complete export for this host']);
    for (const [i, name] of ['schedules', 'triggers', 'runs'].entries()) {
      terms.push({ term: `${host}.${name}`, state: facts[i][0], evidence: facts[i][1] });
    }
  }
  const counts = Object.fromEntries(['pass', 'fail', 'unknown', 'n/a'].map((s) => [s, terms.filter((t) => t.state === s).length]));
  return { schemaVersion: 1, tool: 'schedule-drift', mode: 'audit', observedAt: args['--now'], unreadableExports: unreadable,
    terms, counts, grantsAuthority: false };
}

try {
  if (process.argv[2] === 'audit') {
    if (process.argv.length === 4 && process.argv[3] === '--help') console.log(AUDIT_HELP);
    else {
      const report = auditHosts(auditOptions(process.argv.slice(3)));
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.counts.fail || report.counts.unknown ? 2 : 0;
    }
  }
  else if (process.argv[2] === 'quiet-facts') {
    if (process.argv.length === 4 && process.argv[3] === '--help') console.log(QUIET_HELP);
    else {
      const report = quietFacts(quietOptions(process.argv.slice(3)));
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.counts.unknown ? 2 : 0;
    }
  }
  else if (process.argv.slice(2).length === 1 && process.argv[2] === '--help') console.log(HELP);
  else {
    const report = compare(options(process.argv.slice(2)));
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.counts.unknown ? 2 : 0;
  }
} catch (error) {
  console.error(`schedule-drift: ${error.message}`);
  process.exitCode = 1;
}
