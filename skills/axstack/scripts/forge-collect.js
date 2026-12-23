#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { branchName, decodeUtf8, githubPrUrl, repoSlug } from './lib/strict-input.js';

export const TERMS = ['pagination', 'head-base', 'checks', 'reviews', 'threads', 'merge-queue', 'merge-state'];

const help = `Usage:
  bun skills/axstack/scripts/forge-collect.js collect --repo OWNER/NAME --pr N [--ci-runs] [--json]
  bun skills/axstack/scripts/forge-collect.js collect --input FILE [--json]

Read one pull request snapshot twice, read-only, and name its first real merge blocker.
For check runs sharing an app slug, workflow id and job name, keep the run with
the latest startedAt. For equal start times the larger numeric databaseId wins.
Keep runs whose app or workflow is unknown, and keep ties when run ids do not
prove an order.
Missing or invalid startedAt makes checks unknown and sets prFile.checks to
null, so axstack pr facts also reports unknown. Status contexts are unchanged.
Live and offline reads use the same CheckRun fields.
--repo, --pr  Live mode. Runs the same read-only gh api graphql query twice:
              repository nameWithOwner and repository.pullRequest(number) with
              number, url, head, base and base branch, current baseRef target
              oid, body, bodyHTML, state, isDraft, mergeable, mergeStateStatus,
              reviewDecision, isMergeQueueEnabled, autoMergeRequest,
              mergeQueueEntry, reviewRequests, reviews, comments, reviewThreads
              and the last commit's statusCheckRollup contexts (first 100 of
              each), including check run startedAt, databaseId, app slug and
              workflow id. The second read is the re-read. No REST call is made
              unless --ci-runs is set.
              --repo must pass the shared strict-input repoSlug grammar and
              --pr must be a decimal safe positive integer whose canonical URL
              passes githubPrUrl (1-15 digits); otherwise exit 1 before any gh
              call. gh stdout must be strict UTF-8. Only job logs may start with
              a byte order mark.
              Each read must return a number that is a safe positive integer of
              at most 15 digits, a nameWithOwner passing repoSlug and a url
              passing githubPrUrl: exactly
              https://github.com/<owner>/<name>/pull/<n> with no query,
              fragment, port, userinfo, percent-escape or trailing slash, where
              n has 1-15 digits and no leading zero. All of them must name the
              requested repository and number. Owner/name compare with an
              ASCII-only case fold (A-Z to a-z), never a Unicode one. A
              mismatch fails that read as "returned pull request mismatch:
              <fields>", naming number, repository, url, url repository or url
              number and never the requested or returned values.
--ci-runs     Live mode only. Include CI evidence required by pr facts.
              Between GraphQL reads, gh api --method GET reads
              repos/<owner>/<name>/actions/runs?event=pull_request&head_sha=<head>&per_page=100
              for a valid head. For the highest run id per workflow name it also
              reads actions/runs/<id>/attempts/<attempt>/jobs?per_page=100 and
              actions/jobs/<jobId>/logs for completed non-skipped jobs. A log that
              gh refuses for terminal codes is read once more with its
              --allow-escape-sequences flag.
              It reads at most three logs per workflow, because each log
              costs a separate API request.
--input FILE  Offline mode. Reads strict UTF-8 JSON without BOM (- for stdin):
              {pullRequest: <first read>, recheck: <re-read>, actions?: {
                runs: <runs listing>, jobs: {"<runId>": <attempt jobs listing>},
                logs: {"<jobId>": "<job log text>"}}}. Other keys are
              ignored. A failed call is saved as its error body plus
              {"httpStatus": N} from gh's stderr, and an unreachable one as
              {"unavailable": "<reason>"}. Offline mode has no request, so it
              does not check the returned number, repository or host.
--json        Emit compact JSON (default: indented JSON).
--help        Show this help.

Output: {schemaVersion: 1, tool: "forge-collect", mode: "collect",
  terms: [{term, state, evidence}], grantsAuthority: false, blockers: [term],
  reads: {pullRequest, recheck}, prFile}
reads names each failed read (null when it succeeded).
prFile is the --pr-file JSON for pr-gate.js facts, built from the first read.
It adds baseTipOid (the current base ref target or null), ciRuns (rows of
{workflow, event, id, attempt, headSha, testedBaseSha}) and ciRunsTruncated
(true if a complete valid runs listing was unavailable). Live mode without
--ci-runs and offline mode without Actions input set ciRuns to null.
testedBaseSha comes from matching checkout Merge lines in the latest attempt's
sampled job logs. It is null if no log proves the base or the logs disagree.
Only stable reads checked against a request supply prFile.url, because offline
input alone cannot verify the intended PR. Author labs are not forge facts, so
prFile omits authorLabs and adds bodyHTML, or null when a saved read lacks it. Truncated lists keep their truncation flag, checks from a commit
other than the head become null, and incomplete queue evidence sets
mergeQueueEnabled null, so pr-gate holds too.
Terms, in this fixed order (state pass|fail|unknown|n/a):
  pagination    Every connection reports hasNextPage false, and every field
                copied only into prFile is well typed.
  head-base     mergeable is MERGEABLE. CONFLICTING or a DIRTY mergeStateStatus
                fails. UNKNOWN or missing mergeable is unknown.
  checks        Every retained check at head completed with success, neutral
                or skipped and at least one succeeded. Pending is unknown.
  reviews       From GitHub's reviewDecision only, never counted locally:
                CHANGES_REQUESTED or REVIEW_REQUIRED fails, and so does any
                review requesting changes (matching pr-gate). APPROVED or null
                passes. Any other value is unknown.
  threads       No unresolved review thread.
  merge-queue   isMergeQueueEnabled is a boolean, no entry is UNMERGEABLE and an
                enabled queue with auto-merge has an entry. An omitted or
                malformed autoMergeRequest, mergeQueueEntry or entry state is
                unknown. Explicit null means none.
  merge-state   GitHub's verdict, a required second key: state OPEN, isDraft
                false, mergeable MERGEABLE and mergeStateStatus CLEAN pass.
                CLOSED, MERGED, a draft, CONFLICTING, BLOCKED, DRAFT, DIRTY or
                BEHIND fails. UNKNOWN, HAS_HOOKS, UNSTABLE, null, missing or an
                unrecognised value is unknown. evidence.cause names closed,
                draft, conflict or behind from the snapshot; otherwise it is
                "see earlier blockers", or "GitHub blocked, cause not read" when
                every other term passes. evidence.unexplained is true whenever
                merge-state is the only non-pass term, even beside a named cause.
Snapshot gate: exit 0 needs two identical, complete, successful reads. A failed,
missing or different re-read makes every term unknown, with the first-read
state in evidence.firstState and the first read kept in prFile.
Decoding: both reads are classified and every field read is type-checked
before any term reads it. A read failed when it carries any httpStatus that is
not an integer from 200 to 299 (so a string "200" fails), an unavailable marker,
GraphQL errors or no response. A non-zero gh exit is never success: it keeps
its body only beside a non-2xx status from stderr or non-empty GraphQL errors,
and is otherwise unavailable. A failed or malformed first read (containers, head, base or
base branch) makes every term unknown with prFile null. Any other present value
of the wrong type, a blank name, login, id or enum, a review state outside
APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED and PENDING, or a missing
queried field makes the terms that read it unknown, listed in evidence.malformed.
For run ids, app slugs and workflow ids, missing or malformed values follow
the supersession rules above.
GitHub-nullable fields stay valid when null: a ghost review or comment author, a
review commit that no longer exists, autoMergeRequest.enabledAt, and a deleted
requested reviewer, which prFile.requestedReviewers skips.
blockers lists every fail or unknown term in that order. The first is the real
blocker, because an unproven term blocks a merge as much as a failed one.
Branch rules, repository merge settings and approval counts are not read;
GitHub's CLEAN verdict covers them, and an unexplained block says its cause was
not read.
Effects: live mode runs the two gh api graphql queries. --ci-runs adds the
GET-only Actions REST reads above. No writes, no files, no state.
Offline mode reads FILE only.
Output never grants authority: exit 0 means no term failed on these facts.
Exit 0: every term passes. Exit 1: invalid arguments or an unreadable input FILE.
Exit 2: one or more fail or unknown terms, including any failed read.`;

function options([mode, ...argv]) {
  if (mode !== 'collect') throw Error('expected collect; see --help');
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (key === '--json' || key === '--ci-runs') args[key] = true;
    else if (['--repo', '--pr', '--input'].includes(key)) {
      const value = argv[++i];
      if (!value || (value.startsWith('-') && value !== '-')) throw Error(`missing value for ${key}`);
      args[key] = value;
    } else throw Error(`unexpected argument: ${key}`);
  }
  const live = '--repo' in args || '--pr' in args;
  if (live === '--input' in args) throw Error('use either --input or --repo with --pr');
  if (!live && args['--ci-runs']) throw Error('--ci-runs requires live mode');
  if (live && !(/^[1-9][0-9]*$/.test(args['--pr'] ?? '') && parseRequest(requestOf(args)))) {
    throw Error('expected --repo OWNER/NAME and --pr N');
  }
  return args;
}

const requestOf = args => ({ repo: args['--repo'], number: Number(args['--pr']) });

function readInput(file) {
  const input = decodeUtf8(readFileSync(file === '-' ? 0 : file));
  if (input === null) throw Error('expected valid UTF-8 without BOM');
  const value = JSON.parse(input);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('expected a JSON object');
  return value;
}

const hex = /^(?:[a-f\d]{40}|[a-f\d]{64})$/i;
const githubSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const term = (name, state, evidence) => ({ term: name, state, evidence });
const complete = connection => connection?.pageInfo?.hasNextPage === false && Array.isArray(connection.nodes);
const nodes = connection => (Array.isArray(connection?.nodes) ? connection.nodes : []);
const GREEN = ['SUCCESS', 'NEUTRAL', 'SKIPPED'];
const DECISIONS = ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED', null];
const ENTRY_STATES = ['AWAITING_CHECKS', 'LOCKED', 'MERGEABLE', 'QUEUED', 'UNMERGEABLE'];

// A read failed when it carries an httpStatus other than an integer 2xx, an unavailable marker or GraphQL errors.
function failure(response) {
  if (!record(response)) return response == null ? 'no response' : null;
  if ('unavailable' in response) {
    const reason = response.unavailable;
    return typeof reason === 'string' ? `unavailable: ${reason}` : 'unavailable: malformed value';
  }
  if ('httpStatus' in response) {
    const status = response.httpStatus;
    if (!Number.isInteger(status)) return 'HTTP malformed value';
    if (status < 200 || status >= 300) return `HTTP ${status}`;
  }
  if ('errors' in response && !(Array.isArray(response.errors) && !response.errors.length)) return 'GraphQL errors';
  return null;
}

const PREDICATES = {
  string: value => typeof value === 'string' && value.trim() !== '',
  text: value => typeof value === 'string',
  boolean: value => typeof value === 'boolean',
  integer: value => Number.isInteger(value),
  hex: value => typeof value === 'string' && hex.test(value),
  checkKind: value => value === 'CheckRun' || value === 'StatusContext',
  reviewState: value => ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'].includes(value),
};

// Return every path whose value does not match its shape. A shape is a predicate name ('?' allows null),
// [shape] for an array, a function choosing a shape from the value, or a record of field shapes where
// every field is required, because the query selects each one, and $nullable allows null.
function malformed(value, shape, path, out = []) {
  if (typeof shape === 'function') return malformed(value, shape(value), path, out);
  if (typeof shape === 'string') {
    if (!(shape.endsWith('?') && value === null) && !PREDICATES[shape.replace('?', '')](value)) out.push(path);
  } else if (Array.isArray(shape)) {
    if (!Array.isArray(value)) out.push(path);
    else for (const [index, item] of value.entries()) malformed(item, shape[0], `${path}.${index}`, out);
  } else if (!(shape.$nullable && value === null)) {
    if (!record(value)) out.push(path);
    else {
      for (const [key, inner] of Object.entries(shape)) {
        if (key.startsWith('$')) continue;
        if (key in value) malformed(value[key], inner, `${path}.${key}`, out);
        else out.push(`${path}.${key}`);
      }
    }
  }
  return out;
}

const connection = node => ({ pageInfo: { hasNextPage: 'boolean' }, nodes: [node] });
// GitHub returns null for a deleted (ghost) author or requested reviewer, so both are nullable.
const AUTHOR = { $nullable: true, login: 'string', __typename: 'string' };
const REVIEWER = reviewer => (reviewer?.__typename === 'Team' ? { $nullable: true, __typename: 'string', slug: 'string' }
  : { $nullable: true, __typename: 'string', login: 'string' });
const REVIEW = review => ({ id: 'string', state: 'reviewState', body: 'text',
  submittedAt: review?.state === 'PENDING' ? 'string?' : 'string', author: AUTHOR, commit: { $nullable: true, oid: 'hex' } });
const CHECK = node => (node?.__typename === 'StatusContext'
  ? { __typename: 'checkKind', context: 'string', state: 'string' }
  : { __typename: 'checkKind', name: 'string', status: 'string', conclusion: 'string?' });
const IDENTITY = ['headRefOid', 'baseRefOid', 'baseRefName'];
const PULL_REQUEST = {
  headRefOid: 'hex', baseRefOid: 'hex', baseRefName: 'string', number: 'integer', body: 'text',
  state: 'string?', isDraft: 'boolean?', mergeable: 'string?', mergeStateStatus: 'string?', reviewDecision: 'string?',
  isMergeQueueEnabled: 'boolean?',
  autoMergeRequest: { $nullable: true, enabledAt: 'string?' },
  mergeQueueEntry: { $nullable: true, state: 'string', position: 'integer' },
  reviewRequests: connection({ requestedReviewer: REVIEWER }),
  reviews: connection(REVIEW), comments: connection({ body: 'text', author: AUTHOR }),
  reviewThreads: connection({ isResolved: 'boolean' }),
  commits: { nodes: [{ commit: { oid: 'hex',
    statusCheckRollup: { $nullable: true, contexts: connection(CHECK) } } }] },
};

// Which terms read each field; fields only copied into prFile count against pagination.
const AFFECTS = [
  { field: /^(state|isDraft)\b/, terms: ['merge-state'] }, { field: /^mergeable\b/, terms: ['head-base', 'merge-state'] },
  { field: /^mergeStateStatus\b/, terms: ['head-base', 'merge-state'] }, { field: /^reviewDecision\b/, terms: ['reviews'] },
  { field: /^(isMergeQueueEnabled|autoMergeRequest|mergeQueueEntry)\b/, terms: ['merge-queue'] },
  { field: /^reviews\b/, terms: ['reviews'] }, { field: /^reviewThreads\b/, terms: ['threads'] },
  { field: /^commits\b/, terms: ['checks'] }, { field: /^/, terms: ['pagination'] },
];

// Fold ASCII A-Z only, because a Unicode case mapping lands look-alikes such as the Kelvin sign on ASCII.
const asciiFold = text => text.replace(/[A-Z]/g, letter => String.fromCharCode(letter.charCodeAt(0) + 32));
const sameSlug = (a, b) => asciiFold(a.owner) === asciiFold(b.owner) && asciiFold(a.name) === asciiFold(b.name);
const prNumber = value => Number.isSafeInteger(value) && value > 0 && value < 1e15;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const INVALID_REQUEST = 'invalid request';

// Validate before any join: repoSlug on the raw repo and a safe positive number, then the canonical URL through
// githubPrUrl. Returns {repo: {owner, name}, pr: '<digits>'} or null.
export function parseRequest(request) {
  const slug = repoSlug(request?.repo), number = request?.number;
  if (!slug || !Number.isSafeInteger(number) || number < 1) return null;
  return githubPrUrl(`https://github.com/${slug.owner}/${slug.name}/pull/${number}`);
}

// Name the request fields a read does not match, never their values. Each field passes its grammar before any
// comparison, so only parsed values are compared; a missing or malformed field mismatches.
function mismatches(response, { repo, pr }) {
  const repository = response.data?.repository, number = repository?.pullRequest?.number;
  const slug = repoSlug(repository?.nameWithOwner), url = githubPrUrl(repository?.pullRequest?.url);
  return [
    !(prNumber(number) && String(number) === pr) && 'number',
    !(slug && sameSlug(slug, repo)) && 'repository',
    !url && 'url',
    url && !sameSlug(url.repo, repo) && 'url repository',
    url && url.pr !== pr && 'url number',
  ].filter(Boolean);
}

// Decode one read: why it failed, or the pull request with malformed paths grouped by the terms that read them.
// With a request, a read for another pull request, repository or host fails, because it is not this PR's evidence.
function decode(response, request) {
  const failed = failure(response);
  if (failed) return { failed };
  const fields = request ? mismatches(response, request) : [];
  if (fields.length) return { failed: `returned pull request mismatch: ${fields.join(', ')}` };
  const pr = response.data?.repository?.pullRequest;
  if (!record(pr)) return { failed: 'malformed pullRequest' };
  const problems = malformed(pr, PULL_REQUEST, '');
  const broken = problems.filter(path => IDENTITY.includes(path.slice(1)));
  if (broken.length) return { failed: `malformed ${broken.map(path => path.slice(1)).join(', ')}` };
  const byTerm = {};
  for (const path of problems) {
    for (const name of AFFECTS.find(({ field }) => field.test(path.slice(1))).terms) {
      byTerm[name] = [...(byTerm[name] ?? []), path.slice(1)];
    }
  }
  return { failed: null, pr, byTerm };
}

// The last commit is the head; its rollup is null when no check has reported.
function connections(pr) {
  const rollup = nodes(pr.commits).at(-1)?.commit?.statusCheckRollup;
  const checks = rollup === null ? { pageInfo: { hasNextPage: false }, nodes: [] } : rollup?.contexts;
  const { reviewRequests, reviews, comments, reviewThreads } = pr;
  return { reviewRequests, reviews, comments, reviewThreads, checks };
}

function startTime(value) {
  if (typeof value !== 'string') return NaN;
  const iso = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!iso || iso[0] !== value) return NaN;
  const canonicalTime = `${iso[1]}.${(iso[2] ?? '').padEnd(3, '0')}Z`;
  const date = new Date(canonicalTime);
  // Round trip the timestamp, because Date can normalize an invalid day.
  return Number.isFinite(date.getTime()) && date.toISOString() === canonicalTime ? date.getTime() : NaN;
}

const compareRunOrder = (left, right) => left.time - right.time || left.id - right.id;

function latestCheckRuns(checks) {
  const latest = new Map(), unorderedRuns = [];
  const entries = checks.map(node => {
    if (node?.__typename !== 'CheckRun') return { node };
    const time = startTime(node.startedAt);
    if (!Number.isFinite(time)) {
      unorderedRuns.push(PREDICATES.string(node.name) ? node.name : null);
      return { node };
    }
    const app = node.checkSuite?.app?.slug;
    const workflow = node.checkSuite?.workflowRun?.workflow?.id;
    if (![app, workflow, node.name].every(PREDICATES.string)) return { node };
    const key = JSON.stringify([app, workflow, node.name]);
    const id = Number.isSafeInteger(node.databaseId) && node.databaseId > 0 ? node.databaseId : 0;
    const entry = { node, key, time, id };
    const best = latest.get(key);
    if (!best || compareRunOrder(entry, best) > 0) latest.set(key, entry);
    return entry;
  });
  const runs = entries.filter(entry => {
    const best = latest.get(entry.key);
    if (!best) return true;
    // Keep an id-less run at the latest timestamp, because its tie is unresolved.
    if (best.time === entry.time && entry.id === 0) return true;
    return compareRunOrder(best, entry) <= 0;
  }).map(({ node }) => node);
  return { runs, unorderedRuns };
}

function toCheck(node) {
  if (node?.__typename !== 'StatusContext') {
    return { name: node?.name ?? null, status: node?.status ?? null, conclusion: node?.conclusion ?? null };
  }
  const done = ['SUCCESS', 'FAILURE', 'ERROR'].includes(node.state);
  return { name: node.context ?? null, status: done ? 'COMPLETED' : (node.state ?? null), conclusion: done ? node.state : null };
}

function headBase(pr) {
  const { headRefOid, baseRefOid, baseRefName, mergeable = null, mergeStateStatus = null } = pr;
  const evidence = { headRefOid, baseRefOid, baseRefName, mergeable, mergeStateStatus };
  if (mergeable === 'CONFLICTING' || mergeStateStatus === 'DIRTY') return term('head-base', 'fail', { ...evidence, reason: 'merge conflict' });
  if (mergeable !== 'MERGEABLE') return term('head-base', 'unknown', { ...evidence, reason: 'mergeability not computed' });
  return term('head-base', 'pass', evidence);
}

function checksTerm(pr, checks, truncated) {
  if (truncated) return term('checks', 'unknown', { reason: 'incomplete check list' });
  const oid = nodes(pr.commits).at(-1)?.commit?.oid;
  if (oid !== pr.headRefOid) return term('checks', 'unknown', { reason: 'check rollup is not at head', oid: oid ?? null });
  const pending = checks.filter(check => check.status !== 'COMPLETED' || !check.conclusion).map(check => check.name);
  const blocking = checks.filter(check => check.status === 'COMPLETED' && check.conclusion && !GREEN.includes(check.conclusion));
  const successes = checks.filter(check => check.status === 'COMPLETED' && check.conclusion === 'SUCCESS').length;
  const evidence = { total: checks.length, successes, blocking, pending };
  if (blocking.length) return term('checks', 'fail', evidence);
  if (pending.length) return term('checks', 'unknown', evidence);
  return term('checks', successes ? 'pass' : 'fail', successes ? evidence : { ...evidence, reason: 'no successful check' });
}

// Approval comes only from GitHub's reviewDecision; any change request blocks, matching pr-gate.
function reviewsTerm(pr, truncated) {
  if (truncated) return term('reviews', 'unknown', { reason: 'incomplete review list' });
  if (!DECISIONS.includes(pr.reviewDecision)) return term('reviews', 'unknown', { reason: 'invalid reviewDecision' });
  const changesRequested = nodes(pr.reviews).filter(review => review?.state === 'CHANGES_REQUESTED').map(review => review.id ?? null);
  const blocked = changesRequested.length || ['CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(pr.reviewDecision);
  return term('reviews', blocked ? 'fail' : 'pass', { reviewDecision: pr.reviewDecision, changesRequested });
}

function threadsTerm(unresolvedThreads) {
  if (unresolvedThreads === null) return term('threads', 'unknown', { reason: 'incomplete thread list' });
  return term('threads', unresolvedThreads ? 'fail' : 'pass', { unresolvedThreads });
}

// Explicit null means none, while an omitted or malformed field proves nothing.
function queueProblems(pr) {
  const problems = [];
  if (typeof pr.isMergeQueueEnabled !== 'boolean') problems.push('isMergeQueueEnabled unread');
  if (!('autoMergeRequest' in pr)) problems.push('autoMergeRequest omitted');
  else if (pr.autoMergeRequest !== null && !record(pr.autoMergeRequest)) problems.push('invalid autoMergeRequest');
  if (!('mergeQueueEntry' in pr)) problems.push('mergeQueueEntry omitted');
  else if (pr.mergeQueueEntry !== null && !ENTRY_STATES.includes(pr.mergeQueueEntry?.state)) problems.push('invalid mergeQueueEntry');
  return problems;
}

function mergeQueueTerm(pr) {
  const entry = pr.mergeQueueEntry ?? null, problems = queueProblems(pr), autoMergeEnabled = record(pr.autoMergeRequest);
  const evidence = { mergeQueueEnabled: pr.isMergeQueueEnabled ?? null, autoMergeEnabled, entryState: entry?.state ?? null, problems };
  if (entry?.state === 'UNMERGEABLE') return term('merge-queue', 'fail', evidence);
  if (problems.length) return term('merge-queue', 'unknown', evidence);
  if (pr.isMergeQueueEnabled && autoMergeEnabled && !entry) {
    return term('merge-queue', 'fail', { ...evidence, reason: 'auto-merge armed without a queue entry' });
  }
  return term('merge-queue', 'pass', evidence);
}

// GitHub's own verdict: only OPEN, not draft, MERGEABLE and CLEAN passes; unrecognised values are unknown.
function mergeState(pr) {
  const { state = null, isDraft = null, mergeable = null, mergeStateStatus = null } = pr;
  const verdicts = [
    state === 'OPEN' ? 'pass' : ['CLOSED', 'MERGED'].includes(state) ? 'fail' : 'unknown',
    isDraft === false ? 'pass' : isDraft === true ? 'fail' : 'unknown',
    mergeable === 'MERGEABLE' ? 'pass' : mergeable === 'CONFLICTING' ? 'fail' : 'unknown',
    mergeStateStatus === 'CLEAN' ? 'pass' : ['BLOCKED', 'DRAFT', 'DIRTY', 'BEHIND'].includes(mergeStateStatus) ? 'fail' : 'unknown',
  ];
  const verdict = verdicts.includes('fail') ? 'fail' : verdicts.includes('unknown') ? 'unknown' : 'pass';
  const cause = ['CLOSED', 'MERGED'].includes(state) ? 'closed'
    : isDraft === true || mergeStateStatus === 'DRAFT' ? 'draft'
      : mergeable === 'CONFLICTING' || mergeStateStatus === 'DIRTY' ? 'conflict'
        : mergeStateStatus === 'BEHIND' ? 'behind' : null;
  return term('merge-state', verdict, { state, isDraft, mergeable, mergeStateStatus, ...(cause && { cause }) });
}

const NO_CI_RUNS = { ciRuns: null, ciRunsTruncated: true };
const MAX_JOB_LOGS = 3;

function testedBaseFromLog(log, headSha) {
  // Undefined means no evidence. Null means conflicting checkout lines.
  if (typeof log !== 'string') return undefined;
  const checkout = /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z )?HEAD is now at (\S+ Merge\b.*)$/;
  let mergeLine;
  for (const line of log.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const candidate = checkout.exec(line)?.[1];
    if (!candidate) continue;
    if (mergeLine && candidate !== mergeLine) return null;
    mergeLine = candidate;
  }
  const merge = /^[a-f0-9]{4,40} Merge ([a-f0-9]{40}) into ([a-f0-9]{40})$/.exec(mergeLine ?? '');
  return merge?.[1] === headSha ? merge[2] : undefined;
}

function testedBaseForRun(response, run, logFor) {
  if (failure(response) || !Array.isArray(response?.jobs)) return null;
  const jobs = response.jobs.filter(job => record(job) && positiveInteger(job.id)
    && job.status === 'completed' && job.conclusion !== 'skipped'
    && (!Object.hasOwn(job, 'run_id') || job.run_id === run.id)
    && (!Object.hasOwn(job, 'run_attempt') || job.run_attempt === run.attempt));
  let testedBaseSha = null;
  for (const { id } of jobs.slice(0, MAX_JOB_LOGS)) {
    const base = testedBaseFromLog(logFor(id), run.headSha);
    if (base === undefined) continue;
    if (base === null || (testedBaseSha !== null && testedBaseSha !== base)) return null;
    testedBaseSha = base;
  }
  return testedBaseSha;
}

const ACTIONS_PAGE_SIZE = 100;

function ciEvidence(head, listing, jobsFor, logFor) {
  if (!githubSha(head) || failure(listing) || !Array.isArray(listing?.workflow_runs)) return NO_CI_RUNS;
  const { workflow_runs: rows, total_count: total } = listing;
  const ciRuns = [], latest = new Map(), ids = new Set();
  let ciRunsTruncated = total !== rows.length || rows.length > ACTIONS_PAGE_SIZE;
  for (const row of rows.slice(0, ACTIONS_PAGE_SIZE)) {
    if (!record(row) || !positiveInteger(row.id) || !positiveInteger(row.run_attempt) || ids.has(row.id)
      || !PREDICATES.string(row.name) || row.event !== 'pull_request' || row.head_sha !== head) {
      ciRunsTruncated = true;
      continue;
    }
    const run = { workflow: row.name, event: row.event, id: row.id, attempt: row.run_attempt,
      headSha: row.head_sha, testedBaseSha: null };
    ciRuns.push(run);
    ids.add(run.id);
    if ((latest.get(run.workflow)?.id ?? 0) < run.id) latest.set(run.workflow, run);
  }
  for (const run of latest.values()) {
    run.testedBaseSha = testedBaseForRun(jobsFor(run), run, logFor);
  }
  return { ciRuns, ciRunsTruncated };
}

function prFileOf(pr, lists, truncated, checks, ci) {
  const cut = name => truncated.includes(name);
  // A deleted requested reviewer is null and is not counted as a person.
  const requested = nodes(lists.reviewRequests).map(node => node?.requestedReviewer).filter(record);
  const teams = requested.filter(reviewer => reviewer?.__typename === 'Team');
  const people = requested.filter(reviewer => reviewer?.__typename !== 'Team');
  const tip = pr.baseRef?.target?.oid;
  return {
    headRefOid: pr.headRefOid, baseRefOid: pr.baseRefOid, body: pr.body,
    // The page GitHub rendered from this body, or null when a saved read lacks it.
    bodyHTML: PREDICATES.text(pr.bodyHTML) ? pr.bodyHTML : null,
    baseTipOid: githubSha(tip) ? tip : null, ...ci,
    requestedReviewers: cut('reviewRequests') ? null : people.map(reviewer => reviewer?.login ?? null),
    requestedTeams: cut('reviewRequests') ? null : teams.map(team => team.slug ?? null),
    checks,
    checksTruncated: cut('checks'),
    unresolvedThreads: cut('reviewThreads') ? null : nodes(lists.reviewThreads).filter(thread => thread?.isResolved !== true).length,
    reviews: nodes(lists.reviews), reviewsTruncated: cut('reviews'),
    comments: nodes(lists.comments), commentsTruncated: cut('comments'),
    // Null makes pr-gate hold when the queue evidence is incomplete.
    mergeQueueEnabled: queueProblems(pr).length ? null : pr.isMergeQueueEnabled,
    autoMergeEnabled: record(pr.autoMergeRequest), mergeQueueEntry: pr.mergeQueueEntry ?? null,
  };
}

// Key-sorted JSON, so two reads compare by content rather than key order.
const canonical = value => JSON.stringify(value, (_key, inner) => (record(inner)
  ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : inner));

function gate(first, second) {
  if (second.failed) return `re-read failed: ${second.failed}`;
  // GitHub writes new ids into each rendering, so only the body itself shows a change.
  const changed = Object.keys({ ...first.pr, ...second.pr }).filter(key => key !== 'bodyHTML').filter(key =>
    Object.hasOwn(first.pr, key) !== Object.hasOwn(second.pr, key) || canonical(first.pr[key]) !== canonical(second.pr[key]));
  return changed.length ? `pull request changed during collection: ${changed.join(', ')}` : null;
}

/** Return the requested PR's repository, number and base when two saved reads establish its scope. */
export function stableScope(reads, request) {
  const wanted = parseRequest(request);
  if (!wanted || !record(reads)) return null;
  const { pullRequest, recheck } = reads;
  const first = decode(pullRequest, wanted), second = decode(recheck, wanted);
  if (first.failed || gate(first, second)) return null;
  if (Object.keys(first.byTerm).length || Object.keys(second.byTerm).length) return null;
  // The repository name lives outside the PR snapshot, so compare it separately.
  if (pullRequest.data.repository.nameWithOwner !== recheck.data.repository.nameWithOwner) return null;
  const baseRefName = branchName(first.pr.baseRefName);
  return baseRefName === null ? null : { ...wanted, baseRefName };
}

const blockersOf = terms => terms.filter(({ state }) => state === 'fail' || state === 'unknown').map(({ term }) => term);

/**
 * Evaluate two saved snapshot reads into ordered terms, blockers, failed reads and a pr-gate --pr-file object.
 * An optional request {repo, number} fails each read that returned another pull request. Only an absent
 * request (undefined or null) is offline; any other request that fails the grammar holds every term.
 */
export function collect(reads, request = null) {
  const wanted = request == null ? null : parseRequest(request);
  if (request != null && !wanted) {
    const terms = TERMS.map(name => term(name, 'unknown', { reason: INVALID_REQUEST }));
    return { terms, blockers: blockersOf(terms), reads: { pullRequest: INVALID_REQUEST, recheck: INVALID_REQUEST }, prFile: null };
  }
  const { pullRequest, recheck, actions } = record(reads) ? reads : {};
  const first = decode(pullRequest, wanted), second = decode(recheck, wanted);
  const ci = first.failed ? NO_CI_RUNS : ciEvidence(first.pr.headRefOid, actions?.runs,
    run => actions?.jobs?.[run.id], jobId => actions?.logs?.[jobId]);
  return collectDecoded(first, second, ci, wanted);
}

function collectDecoded(first, second, ci, wanted) {
  const readFailures = { pullRequest: first.failed, recheck: second.failed };
  if (first.failed) {
    const terms = TERMS.map(name => term(name, 'unknown', { reason: `pullRequest: ${first.failed}` }));
    return { terms, blockers: blockersOf(terms), reads: readFailures, prFile: null };
  }
  const { pr, byTerm } = first;
  const lists = connections(pr);
  const truncated = Object.keys(lists).filter(name => !complete(lists[name]));
  const { runs, unorderedRuns } = latestCheckRuns(nodes(lists.checks));
  const checks = runs.map(toCheck);
  const atHead = nodes(pr.commits).at(-1)?.commit?.oid === pr.headRefOid;
  const unordered = unorderedRuns.length > 0;
  // Only ordered, well-formed checks from this head can prove it is green.
  const prFile = prFileOf(pr, lists, truncated, atHead && !unordered && !byTerm.checks ? checks : null, ci);
  const checkTerm = unordered
    ? term('checks', 'unknown', { reason: 'missing or invalid check run startedAt', unorderedRuns })
    : checksTerm(pr, checks, truncated.includes('checks'));
  const terms = [
    term('pagination', truncated.length ? 'unknown' : 'pass', { truncated }),
    headBase(pr),
    checkTerm,
    reviewsTerm(pr, truncated.includes('reviews')),
    threadsTerm(prFile.unresolvedThreads),
    mergeQueueTerm(pr),
    mergeState(pr),
  ];
  // A term that read a malformed value proves nothing, so it only becomes unknown.
  for (const entry of terms) {
    if (byTerm[entry.term]) Object.assign(entry, { state: 'unknown', evidence: { ...entry.evidence, malformed: byTerm[entry.term] } });
  }
  // Local terms only subtract, so a GitHub block nothing local explains is flagged and never cleared.
  const merge = terms.at(-1);
  if (merge.state !== 'pass') {
    const unexplained = terms.slice(0, -1).every(({ state }) => state === 'pass');
    merge.evidence.cause ??= unexplained ? 'GitHub blocked, cause not read' : 'see earlier blockers';
    if (unexplained) merge.evidence.unexplained = true;
  }
  // Exit 0 needs two identical complete reads, so a failed or changed re-read holds every term.
  const unstable = gate(first, second);
  if (unstable) {
    for (const entry of terms) Object.assign(entry, { state: 'unknown', evidence: { ...entry.evidence, firstState: entry.state, reason: unstable } });
  }
  if (wanted && !unstable) Object.assign(prFile, { url: pr.url });
  return { terms, blockers: blockersOf(terms), reads: readFailures, prFile };
}

const PAGE = 'pageInfo { hasNextPage }';
const ACTOR = 'author { login __typename }';
const QUERY = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  nameWithOwner pullRequest(number: $number) {
  number url headRefOid baseRefOid baseRefName body bodyHTML state isDraft reviewDecision mergeable mergeStateStatus
  baseRef { target { oid } }
  isMergeQueueEnabled autoMergeRequest { enabledAt } mergeQueueEntry { state position }
  reviewRequests(first: 100) { ${PAGE} nodes { requestedReviewer { __typename
    ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { slug } } } }
  reviews(first: 100) { ${PAGE} nodes { id state body submittedAt ${ACTOR} commit { oid } } }
  comments(first: 100) { ${PAGE} nodes { body ${ACTOR} } }
  reviewThreads(first: 100) { ${PAGE} nodes { isResolved } }
  commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { ${PAGE} nodes { __typename
    ... on CheckRun { name status conclusion startedAt databaseId
      checkSuite { app { slug } workflowRun { workflow { id } } } }
    ... on StatusContext { context state } } } } } } }
} } }`;

/**
 * Turn one gh api result into a response. A non-zero exit is never success: its body is kept only
 * beside a non-2xx httpStatus from stderr or a non-empty GraphQL errors array, else the read is unavailable.
 */
export function normalize(exitCode, stdout, stderr) {
  if (exitCode === 0) return JSON.parse(stdout);
  let body = null;
  try {
    body = JSON.parse(stdout);
  } catch {}
  const status = [...stderr.matchAll(/HTTP (\d{3})/g)].map(match => Number(match[1])).find(code => code < 200 || code > 299);
  if (status) return { ...(record(body) ? body : {}), httpStatus: status };
  if (Array.isArray(body?.errors) && body.errors.length) return body;
  throw Error(`gh api exited ${exitCode}: ${stderr.trim().split('\n')[0]}`);
}

// One GraphQL query, never a write. An unreachable or unparseable read is marked unavailable, never thrown.
function read(variables) {
  try {
    const result = Bun.spawnSync(['gh', 'api', 'graphql', '-f', `query=${QUERY}`, ...variables],
      { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    // Strict UTF-8, so invalid bytes never become U+FFFD that both reads agree on.
    const stdout = decodeUtf8(result.stdout);
    if (stdout === null) return { unavailable: 'gh output is not valid UTF-8' };
    return normalize(result.signalCode ? -1 : result.exitCode, stdout, result.stderr.toString());
  } catch (error) {
    return { unavailable: error.message.slice(0, 200) };
  }
}

function readActions(path, log = false) {
  try {
    const get = (...flags) => Bun.spawnSync(['gh', 'api', '--method', 'GET', path, ...flags], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    let result = get();
    // Newer gh refuses colored job logs without this flag, and older gh does not know it.
    if (log && result.exitCode === 1 && /^the response contains terminal escape sequences; pass --allow-escape-sequences\b/m.test(result.stderr.toString())) result = get('--allow-escape-sequences');
    if (result.signalCode || result.exitCode !== 0) return null;
    // Logs can start with a BOM, because GitHub serves valid UTF-8 logs with that marker.
    if (log) return new TextDecoder('utf-8', { fatal: true }).decode(result.stdout);
    return JSON.parse(decodeUtf8(result.stdout) ?? 'null');
  } catch {
    return null;
  }
}

function collectLive(wanted, includeCiRuns) {
  const { repo: { owner, name }, pr } = wanted;
  const variables = ['-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${pr}`];
  const first = decode(read(variables), wanted);
  const head = first.pr?.headRefOid;
  let ci = NO_CI_RUNS;
  if (includeCiRuns && githubSha(head)) {
    // Only the parsed repository and validated head, run and job values reach REST paths.
    const actions = `repos/${owner}/${name}/actions`;
    ci = ciEvidence(head, readActions(`${actions}/runs?event=pull_request&head_sha=${head}&per_page=${ACTIONS_PAGE_SIZE}`),
      ({ id, attempt }) => readActions(`${actions}/runs/${id}/attempts/${attempt}/jobs?per_page=${ACTIONS_PAGE_SIZE}`),
      jobId => readActions(`${actions}/jobs/${jobId}/logs`, true));
  }
  return collectDecoded(first, decode(read(variables), wanted), ci, wanted);
}

export function main(argv) {
  try {
    if (argv.join(' ') === '--help' || argv.join(' ') === 'collect --help') {
      console.log(help);
      return 0;
    }
    const args = options(argv);
    const request = args['--input'] ? null : requestOf(args);
    const { terms, blockers, reads, prFile } = request
      ? collectLive(parseRequest(request), args['--ci-runs'] === true) : collect(readInput(args['--input']));
    const output = { schemaVersion: 1, tool: 'forge-collect', mode: 'collect', terms, grantsAuthority: false, blockers, reads, prFile };
    console.log(JSON.stringify(output, null, args['--json'] ? 0 : 2));
    return blockers.length ? 2 : 0;
  } catch (error) {
    console.error(`forge-collect: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
