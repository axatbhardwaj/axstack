import { HOSTS, identity, instant, isObj, pointer, sameOwner } from './observations.js';

const text = (value) => typeof value === 'string' && value.trim().length > 0;
const referenceList = (value) => Array.isArray(value) && value.length > 0 && value.every(pointer);
const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9:._%@+-]{0,255}$/.test(value) && !value.includes('..');
const waitKinds = new Set(['active-worker', 'own-pr-ci-review', 'external-dependency', 'human-approval',
  'explicit-pause', 'failed-interrupted', 'completed-cleanup', 'unknown']);
export const TERM_IDS = ['inputs', 'scan-safety', 'discovery', 'file-safety', 'driver-binding', 'run-binding', 'schema'];

// ---- v2 "## Wait" schema, kept in parity with wait-record.js validateWaitRecord ------------------
const PR_SCOPE = /\b(?:pr|pull[- ]?request)(?:\s+#?\d+)?\s+watch\b|\bpr[-_ ]?watch\b|\bwatch_pull_request\b/i;
function canonicalPrUrl(id) {
  let url;
  try { url = new URL(id); } catch { return false; }
  return url.protocol === 'https:' && url.href === id && !url.username && !url.password && !url.port
    && !url.search && !url.hash && url.hostname.length <= 253
    && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(url.hostname)
    && !/^\d+$/.test(url.hostname.split('.').at(-1))
    && /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/pull\/[1-9]\d*$/.test(url.pathname);
}
function validWake(wake) {
  if (!isObj(wake) || !['native-event', 'named-external-check', 'user-reply', 'none'].includes(wake.mechanism)
    || !text(wake.scope) || !(wake.id === null || pointer(wake.id))) return false;
  const prWatch = wake.mechanism === 'native-event' && typeof wake.id === 'string'
    && (PR_SCOPE.test(wake.scope) || /^https?:\/\//i.test(wake.id) || /^(?:pr|pull)[-#]\d+$/i.test(wake.id));
  return !prWatch || canonicalPrUrl(wake.id);
}
const longString = (value) => (typeof value === 'string' ? value.length > 1024
  : Array.isArray(value) || isObj(value) ? Object.values(value).some(longString) : false);
const owned = (value) => isObj(value) && identity(value);

// Match forge-collect's request grammar locally, so that the VOA skill runs on its own.
const GITHUB_REPO = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9._-]{1,100})$/;
const GITHUB_PR_URL = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9][0-9]{0,14})$/;
// Match wait-record.js classifyDependencyId locally for standalone VOA reads.
const NON_PR_DEPENDENCY_IDS = [
  /^none$/,
  /^mcp:launch:[0-9a-f]{64}$/,
  /^[0-9]{8}-[A-Za-z0-9-]+(?::[A-Za-z0-9-]+)+$/,
  /^node:delegated-task:[A-Za-z0-9-]+(?:(?::|%(?:25)*3A)[A-Za-z0-9-]+)*$/,
];
function validGithubRepo(repo) {
  const parts = typeof repo === 'string' ? GITHUB_REPO.exec(repo) : null;
  return parts !== null && !parts[1].includes('--') && parts[2] !== '.' && parts[2] !== '..';
}
function validDependencyPr(r) {
  if (r.dependency == null || !Object.hasOwn(r.dependency, 'pr')) return true;
  if (r.recordType !== 'waiting-turn') return false;
  const { pr, id } = r.dependency;
  if (typeof id !== 'string') return false;
  const url = GITHUB_PR_URL.exec(id);
  const linked = url && validGithubRepo(url[1]) ? url : null;
  if (!linked && !NON_PR_DEPENDENCY_IDS.some((pattern) => pattern.test(id))) return false;
  if (pr === null) return r.waitKind !== 'own-pr-ci-review' && linked === null;
  return isObj(pr) && Reflect.ownKeys(pr).length === 2 && Object.hasOwn(pr, 'repo') && Object.hasOwn(pr, 'number')
    && validGithubRepo(pr.repo) && Number.isSafeInteger(pr.number) && pr.number >= 1 && pr.number <= 999999999999999
    && (linked === null || pr.number === Number(linked[2]) && pr.repo.toLowerCase() === linked[1].toLowerCase());
}

export function validRecord(r) {
  if (!isObj(r) || r.schemaVersion !== 2 || !validId(r.runId) || !instant(r.recordedAt) || !owned(r.owner)
    || !pointer(r.conditionId) || !text(r.diagnosis) || !isObj(r.authority) || !text(r.authority.scope)
    || !pointer(r.authority.evidence) || !isObj(r.nextAction) || !text(r.nextAction.action) || !text(r.nextAction.mode)
    || !pointer(r.nextAction.evidence) || !validWake(r.wake) || !isObj(r.lifetime) || !text(r.lifetime.scope)
    || !instant(r.lifetime.expiresAt) || !owned(r.cleanupOwner) || longString(r) || !validDependencyPr(r)) return false;
  if (r.recordType === 'closing') {
    return ['resolved', 'completed', 'cancelled', 'accepted-handoff'].includes(r.outcome) && referenceList(r.evidence)
      && Array.isArray(r.cleanup) && r.cleanup.every((c) => isObj(c) && pointer(c.id) && text(c.scope)
        && ['absent', 'stopped', 'preserved-shared', 'unknown'].includes(c.state) && pointer(c.receipt));
  }
  return r.recordType === 'waiting-turn' && waitKinds.has(r.waitKind) && typeof r.pause === 'boolean'
    && isObj(r.dependency) && text(r.dependency.kind) && pointer(r.dependency.id) && referenceList(r.dependency.evidence)
    && isObj(r.lastMeaningfulProgress) && instant(r.lastMeaningfulProgress.at) && pointer(r.lastMeaningfulProgress.evidence)
    && (r.nextEligibleCheck === null || instant(r.nextEligibleCheck)) && !Object.hasOwn(r, 'snoozeUntil');
}

// ---- wait-record.js read envelope and its native activity receipt -------------------------------
// A schemaVersion 1 read envelope whose exactly seven named terms all pass.
export function envelopeOk(env) {
  const ids = Array.isArray(env?.terms) ? env.terms.map((entry) => entry?.term) : [];
  return isObj(env) && env.schemaVersion === 1 && HOSTS.includes(env.host)
    && typeof env.path === 'string' && /^\/[A-Za-z0-9._/@+-]+$/.test(env.path) && /^[0-9a-f]{64}$/.test(env.sha256 ?? '')
    && instant(env.hostReadAt) && validId(env.runId) && pointer(env.conditionId) && ['waiting-turn', 'closing'].includes(env.recordType)
    && ids.length === TERM_IDS.length && new Set(ids).size === ids.length && TERM_IDS.every((id) => ids.includes(id))
    && env.terms.every((entry) => entry.state === 'pass');
}
export const sameRun = (a, b) => ['runId', 'conditionId', 'recordType'].every((field) => a[field] === b[field]);

// An absolute installed <root>/scripts/wait-record.js path with no ".." segment.
export const helperPath = (path) => typeof path === 'string' && /^\/[A-Za-z0-9._/-]+\/scripts\/wait-record\.js$/.test(path)
  && !path.split('/').includes('..');
const WRAPPER = /^(?:\/usr\/bin\/|\/bin\/)?(?:bash -lc|sh -c) (?:'([^']*)'|"([^"$`\\]*)")$/;
// True for exactly `bun --no-env-file <allowed helper> read --thread <thread> --run <run>` plus optional
// --workspace/--state-dir, after an optional bash -lc / sh -c wrapper and an optional `cd / &&` prefix.
function selfCheck(command, helpers, thread, run) {
  const wrapped = command.match(WRAPPER);
  const line = (wrapped ? wrapped[1] ?? wrapped[2] : command).replace(/^cd \/ && /, '');
  if (!/^[A-Za-z0-9 /._:%@+'-]+$/.test(line)) return false;
  const words = line.split(' ').filter(Boolean).map((word) => (/^'[^']*'$/.test(word) ? word.slice(1, -1) : word));
  const [bun, noEnv, script, sub, ...flags] = words;
  if (words.some((word) => word.includes("'")) || !(bun === 'bun' || /^\/[A-Za-z0-9._/-]*\/bun$/.test(bun))
    || noEnv !== '--no-env-file' || !helpers.includes(script) || sub !== 'read' || flags.length % 2) return false;
  const seen = {};
  for (let index = 0; index < flags.length; index += 2) {
    if (!['--thread', '--run', '--workspace', '--state-dir'].includes(flags[index]) || flags[index] in seen) return false;
    seen[flags[index]] = flags[index + 1];
  }
  return seen['--thread'] === thread && seen['--run'] === run;
}
// Splits "$ <command>\n<stdout>" (Claude Agent, Codex) or the Antigravity "Created At ... Command output:" form.
function commandOutput(body) {
  if (typeof body !== 'string' || !body.startsWith('$ ')) return null;
  const lines = body.replace(/\r/g, '').split('\n');
  let rest = lines.slice(1);
  if (rest[0]?.startsWith('Created At:')) {
    const start = rest.indexOf('Command output:');
    if (start < 0 || !rest.slice(0, start).includes('Command exited with code 0.')) return null;
    rest = rest.slice(start + 1);
  }
  return { command: lines[0].slice(2), stdout: rest.join('\n').trim() };
}

// The owner's last command in latestRunId must be the completed, untruncated self-check of an installed
// helper, followed only by reasoning, checkpoints and at most one assistant message.
export function extractActivityReceipt(activity, owner, latestRunId, allowedHelperPaths, activityComplete) {
  if (activityComplete !== true || !Array.isArray(activity) || !Array.isArray(allowedHelperPaths)
    || allowedHelperPaths.length === 0 || !allowedHelperPaths.every(helperPath)) return null;
  const items = activity.filter((entry) => entry?.runId === latestRunId);
  if (!items.every((entry, index) => Number.isFinite(entry.position)
    && (index === 0 || entry.position > items[index - 1].position))) return null;
  const at = items.findLastIndex((entry) => entry.type === 'command_execution');
  const check = items[at];
  const suffix = items.slice(at + 1);
  if (!check || check.sourceThreadId !== owner.threadId || check.status !== 'completed' || check.textTruncated === true
    || check.nextTextOffset != null || suffix.some((entry) => !['reasoning', 'checkpoint', 'assistant_message'].includes(entry.type)
      || (entry.type === 'assistant_message' && entry.sourceThreadId !== owner.threadId))
    || suffix.filter((entry) => entry.type === 'assistant_message').length > 1) return null;
  const parsed = commandOutput(check.text);
  if (!parsed || !selfCheck(parsed.command, allowedHelperPaths, owner.threadId, latestRunId)) return null;
  let receipt = null;
  try { receipt = JSON.parse(parsed.stdout); } catch { return null; }
  return envelopeOk(receipt) && receipt.host === owner.host ? receipt : null;
}

// ---- current registration ------------------------------------------------------------------
// The owner's v2 record, only when native run state, message tail, helper envelope, record, receipt
// (when required) and both clocks agree. Anything else is null: current-record unknown, report-only.
export function currentRecord(raw, owner, maxMessages, clock) {
  if (raw.activeRunId !== null || raw.latestRunStatus !== 'completed' || !validId(raw.latestRunId)) return null;
  const messages = raw.messages;
  if (raw.historyKnown !== true || !Array.isArray(messages) || messages.length === 0 || messages.length > maxMessages) return null;
  const last = messages.at(-1);
  const ownerTurn = last?.role === 'assistant' && last.source === 'native' && sameOwner(last.author, owner);
  const scheduledWake = last?.role === 'user' && last.source === 'schedule';
  if (!pointer(last?.id) || !(ownerTurn || scheduledWake) || last.runId !== raw.latestRunId) return null;
  const env = raw.waitRecord;
  const record = env?.record;
  if (!envelopeOk(env) || env.host !== owner.host || env.destinationHost !== owner.host
    || env.destinationEnvironmentId !== owner.environmentId || !instant(env.readAt)
    || !validRecord(record) || !sameOwner(record.owner, owner) || record.runId !== raw.latestRunId || !sameRun(env, record)) return null;
  if (clock.provenance) {
    const receipt = extractActivityReceipt(raw.activity, owner, raw.latestRunId, raw.allowedHelperPaths, raw.activityComplete);
    if (!receipt || receipt.path !== env.path || receipt.sha256 !== env.sha256 || !sameRun(receipt, record)) return null;
  }
  // Owner clock: run start truncated to the second, record, helper read and run completion.
  const completed = raw.latestRunCompletedAt;
  if (!instant(raw.latestRunStartedAt) || !(completed == null || instant(completed))) return null;
  const recorded = Date.parse(record.recordedAt);
  if (Math.floor(Date.parse(raw.latestRunStartedAt) / 1000) * 1000 > recorded || recorded > Date.parse(env.hostReadAt)
    || (completed != null && recorded > Date.parse(completed))) return null;
  // VOA clock: collection, collector read, evaluation and deadline.
  const readAt = Date.parse(env.readAt);
  return clock.collectedAt <= readAt && readAt <= clock.at && clock.at < clock.deadlineAt ? record : null;
}

export function condition(record, blocker, at) {
  if (record?.recordType !== 'waiting-turn' || !blocker
    || blocker.nonHuman !== true || blocker.kind !== record.dependency.kind || blocker.id !== record.dependency.id
    || !['check', 'review', 'upstream-pr', 'dependency'].includes(blocker.kind)
    || !pointer(blocker.evidence) || !instant(blocker.inspectedAt)
    || Date.parse(blocker.inspectedAt) > at || Date.parse(blocker.inspectedAt) < at - 1800000) return null;
  if (record.waitKind === 'external-dependency' && blocker.state === 'cleared') return 'dependency-cleared';
  if (['own-pr-ci-review', 'external-dependency', 'human-approval'].includes(record.waitKind)
    && record.diagnosis === 'none' && blocker.state === 'unexplained'
    && record.nextAction.mode === 'read-only') return 'missing-diagnosis';
  return null;
}
