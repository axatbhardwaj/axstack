import { ABSENT_REASON, asciiFold, githubSha, proveAbsent } from './ci-absence.mjs';
import { runSync } from './process.mjs';
import { readFileSync } from 'node:fs';
import { branchName, decodeUtf8, githubPrUrl, repoSlug } from './strict-input.mjs';
import { partitionHumanChangeRequests } from '../../review/review-supersession.mjs';

export const TERMS = ['pagination', 'head-base', 'checks', 'reviews', 'threads', 'merge-queue', 'merge-state'];

const help = `Usage:
  node forge-collect.mjs collect --repo OWNER/NAME --pr N [--ci-runs] [--json]
  node forge-collect.mjs collect --input FILE [--json]

Read one pull request snapshot twice, read-only, and name its first real merge blocker.
For check runs sharing an app slug, workflow id, event and job name, keep the run with
the latest startedAt. For equal start times the larger numeric databaseId wins.
Keep runs whose app or workflow is unknown, and keep ties when run ids do not
prove an order.
Missing or invalid startedAt makes checks unknown and sets prFile.checks to
null, so axstack pr facts also reports unknown. Status contexts are unchanged.
Live and offline reads use the same CheckRun fields.
--repo, --pr  Live mode. Runs the same read-only gh api graphql query twice:
              repository nameWithOwner and repository.pullRequest(number) with
              number, url, head and base oids and branch names, head repository,
              current base and default tips, potentialMergeCommit with parents,
              commit date and signature,
              body, bodyHTML, state, isDraft,
              mergeable, mergeStateStatus,
              reviewDecision, isMergeQueueEnabled, autoMergeRequest,
              mergeQueueEntry, reviewRequests, reviews, comments, reviewThreads
              and the last commit's statusCheckRollup contexts (first 100 of
              each), including check run startedAt, databaseId, app slug and
              workflow id. Up to nine more queries per read fetch the rest of
              the checks at head, 1000 in all. A page that fails, repeats, counts
              differently or belongs to another head leaves checks incomplete.
              The second read is the re-read. No REST call is made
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
              repos/<owner>/<name>/actions/runs?event=<event>&head_sha=<head>&per_page=100
              for pull_request and pull_request_review at a valid head,
              then rules/branches/<base>?per_page=100 and
              branches/<base> for the status checks the base branch requires. For
              the highest run id per workflow and event, any other run that reports a
              required check and every run of a workflow it may leave out, it
              also reads
              actions/runs/<id>/attempts/<attempt>/jobs?per_page=100. For the
              workflows that count it reads
              actions/jobs/<jobId>/logs for completed non-skipped jobs that carry
              that run id and attempt. A log that
              gh refuses for terminal codes is read once more with its
              --allow-escape-sequences flag.
              It samples up to three logs per pull_request run. Review runs
              need all executed job logs (at most ten). Only a counted review
              run without checkout needs the latest base update from /activity.
              Only when complete reads show no checks, PR runs or required
              checks and the base tip matches the branch, it can also read
              actions/workflows?per_page=100, git/trees/<sha> for the head,
              base and default tips, potential merge and their workflow trees, and
              git/blobs/<sha> for each distinct workflow file.
--input FILE  Offline mode. Reads strict UTF-8 JSON without BOM (- for stdin):
              {pullRequest: <first read>, recheck: <re-read>, actions?: {
                runs: <pull_request listing>, reviewRuns?: <pull_request_review listing>,
                baseActivity?: <latest base activity array>,
                rules: <branch rules>, branch: <branch>,
                jobs: {"<runId>": <attempt jobs listing>},
                logs: {"<jobId>": "<job log text>"},
                workflows: <workflow registry>, trees: {"<sha>": <Git tree>},
              blobs: {"<sha>": <Git blob>}}}. Older inputs may omit
              actions.reviewRuns and actions.baseActivity. A review check
              without its run leaves CI incomplete. Other keys are ignored.
              A failed call is saved as its error body plus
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
{workflow, workflowId?, event, id, attempt, headSha, testedBaseSha}) and
ciRunsTruncated (true on incomplete listings, unlisted PR or review runs at
head, unverified required reports or incomplete counted review job lists).
Review runs also include status, conclusion, createdAt, runStartedAt,
checkoutMode (merge, none, conflict or unverified), requiredJobsSucceeded
and reportsRequired. This flag requires complete branch rules and protection
data, verified job attribution and either a matching rule without an explicit
isRequired false flag or an explicit isRequired true flag.
For checkoutMode none, pr facts needs mergeCommit (oid, parents, committedDate,
signedByGitHub) and baseTipUpdatedAt. Missing evidence is null. Live
mode without --ci-runs and offline mode without Actions input set ciRuns to null.
With Actions data it adds ciRequired {contexts, missing, optional}: the required
checks, those without a verified latest run, and the optional workflows
left out of ciRuns. A check that only other apps report at head needs no run.
prFile.ciAbsent is null unless stable reads prove no applicable PR CI. The
proof lists commits (head, baseTip, defaultTip, merge), workflowFiles keyed
by commit and managedWorkflows. It walks potentialMergeCommit only with
ordered parents [baseTip, head]. Missing evidence or a known external CI
configuration at any root holds the check. Only known inert managed workflows
and files triggered solely by closed PRs qualify. GitHub's read-only API
cannot rule out unlisted or unconfigured external CI providers without
reported checks.
A workflow is left out only when all of this is proven, and any doubt keeps it:
- the branch rules, protection, run listing and checks at head were all read
- each workflow reporting a required check has a latest run that reports it, and
  every such report is a job of the run it names. A commit status or
  another app's check that is or could be required keeps every workflow
- each run of the workflow finished, and its latest run reported checks that all
  finished, all name this workflow and are not required by name or isRequired
- the complete job lists of its runs hold no job without a check at head
Saved input is trusted as GitHub's own bytes. Nothing here authenticates it.
testedBaseSha comes from matching checkout Merge lines in the latest attempt's
sampled job logs. It is null if no log proves the base or the logs disagree.
Only stable reads checked against a request supply prFile.url, because offline
input alone cannot verify the intended PR. Author labs are not forge facts, so
prFile omits authorLabs and adds bodyHTML, or null when a saved read lacks it.
Truncated lists keep their truncation flag, checks from a commit other than the
head become null, and incomplete queue evidence sets
mergeQueueEnabled null, so pr-gate holds too.
Terms, in this fixed order (state pass|fail|unknown|n/a):
  pagination    Every connection reports hasNextPage false, and every field
                copied only into prFile is well typed.
  head-base     mergeable is MERGEABLE. CONFLICTING or a DIRTY mergeStateStatus
                fails. UNKNOWN or missing mergeable is unknown.
  checks        Every retained check at head completed with success, neutral
                or skipped and at least one succeeded. Pending is unknown.
                Only a verified absence with zero checks yields checks: n/a.
  reviews       GitHub's reviewDecision must be APPROVED or null.
                CHANGES_REQUESTED or REVIEW_REQUIRED fails. Other values and
                incomplete review lists are unknown. Every change request blocks
                unless the same human later submits APPROVED on the exact full
                40-character head SHA. That approval must be the strictly latest
                decisive review (no ties). All decisive reviews by that person
                need valid ISO-8601 timestamps with time zones. The evidence
                lists superseded requests in supersededChangesRequested.
                Each decisive review requires an explicit User actor type.
                Missing or conflicting author types or any bot identity for
                that login keep the request active. Bot requests never clear.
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
                every other term passes or is n/a. evidence.unexplained is true
                when merge-state alone blocks, even beside a named cause.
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
If only review author fields are malformed, active change requests still fail
the reviews term and evidence.malformed lists the affected fields.
For run ids, app slugs and workflow ids, missing or malformed values follow
the supersession rules above.
GitHub-nullable fields stay valid when null: a ghost review or comment author, a
review commit that no longer exists, autoMergeRequest.enabledAt, and a deleted
requested reviewer, which prFile.requestedReviewers skips.
blockers lists every fail or unknown term in that order. The first is the real
blocker, because an unproven term blocks a merge as much as a failed one.
Branch rules inform CI evidence. GitHub's CLEAN verdict still covers repository
merge settings and approval counts. An unexplained block has no known cause.
Effects: live mode runs the gh api graphql queries above. --ci-runs adds the
GET-only REST reads above. No writes, no files, no state.
Offline mode reads FILE only.
Output never grants authority: exit 0 means no term failed on these facts.
Exit 0: every term passes or is n/a.
Exit 1: invalid arguments or an unreadable input FILE.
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

// The checks reported at head, or null unless the whole list was read for that commit.
function reportedAtHead(pr, byTerm) {
  const { checks } = connections(pr);
  return !byTerm?.checks && complete(checks) && nodes(pr.commits).at(-1)?.commit?.oid === pr.headRefOid ? checks.nodes : null;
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
    const key = JSON.stringify([app, workflow, node.checkSuite?.workflowRun?.event ?? '', node.name]);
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

function checksTerm(pr, checks, truncated, ciAbsent) {
  if (truncated) return term('checks', 'unknown', { reason: 'incomplete check list' });
  const oid = nodes(pr.commits).at(-1)?.commit?.oid;
  if (oid !== pr.headRefOid) return term('checks', 'unknown', { reason: 'check rollup is not at head', oid: oid ?? null });
  const pending = checks.filter(check => check.status !== 'COMPLETED' || !check.conclusion).map(check => check.name);
  const blocking = checks.filter(check => check.status === 'COMPLETED' && check.conclusion && !GREEN.includes(check.conclusion));
  const successes = checks.filter(check => check.status === 'COMPLETED' && check.conclusion === 'SUCCESS').length;
  const evidence = { total: checks.length, successes, blocking, pending };
  if (blocking.length) return term('checks', 'fail', evidence);
  if (pending.length) return term('checks', 'unknown', evidence);
  if (!checks.length && ciAbsent) return term('checks', 'n/a', { ...evidence, reason: ABSENT_REASON, ciAbsent });
  return term('checks', successes ? 'pass' : 'fail', successes ? evidence : { ...evidence, reason: 'no successful check' });
}

// Approval comes only from GitHub's reviewDecision. Active change requests still block.
function reviewsTerm(pr, truncated) {
  if (truncated) return term('reviews', 'unknown', { reason: 'incomplete review list' });
  if (!DECISIONS.includes(pr.reviewDecision)) return term('reviews', 'unknown', { reason: 'invalid reviewDecision' });
  const reviews = nodes(pr.reviews);
  const { superseded } = partitionHumanChangeRequests(reviews, pr.headRefOid);
  const supersededEntries = new Set(superseded.map(item => item.entry));
  const changesRequested = reviews
    .filter(review => review?.state === 'CHANGES_REQUESTED' && !supersededEntries.has(review))
    .map(review => review.id ?? null);
  const supersededChangesRequested = superseded.map(({ id, author, commit, supersededBy }) => ({
    id: id ?? null,
    author,
    commit: commit ?? null,
    supersededBy: {
      id: supersededBy.id ?? null,
      commit: supersededBy.commit,
      submittedAt: supersededBy.submittedAt,
    },
  }));
  const blocked = changesRequested.length > 0 || ['CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(pr.reviewDecision);
  return term('reviews', blocked ? 'fail' : 'pass', {
    reviewDecision: pr.reviewDecision,
    changesRequested,
    supersededChangesRequested,
  });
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

const NO_CI_RUNS = { ciRuns: null, ciRunsTruncated: true, ciAbsent: null, mergeCommit: null, baseTipUpdatedAt: null };
const MAX_JOB_LOGS = 3;
const MAX_REVIEW_JOB_LOGS = 10;

function testedBaseFromLog(log, headSha) {
  // Undefined means no evidence. Null means conflicting checkout lines.
  if (typeof log !== 'string') return undefined;
  const checkout = /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z )?HEAD is now at (\S+ Merge\b.*)$/;
  let mergeLine;
  for (const line of log.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const candidate = checkout.exec(line)?.[1];
    // An ordinary merge title belongs to another repository, because GitHub's test merge names two commits.
    if (!candidate || /^\S+ Merge (?:pull request #\d+ from |branch '|remote-tracking branch ')/.test(candidate)) continue;
    if (mergeLine && candidate !== mergeLine) return null;
    mergeLine = candidate;
  }
  const merge = /^[a-f0-9]{4,40} Merge ([a-f0-9]{40}) into ([a-f0-9]{40})$/.exec(mergeLine ?? '');
  return merge?.[1] === headSha ? merge[2] : undefined;
}

const RULES_PAGE_SIZE = 100;
// Rules that no workflow can satisfy. Any other type may need a workflow that no check names.
const PLAIN_RULES = ['creation', 'update', 'deletion', 'non_fast_forward', 'required_linear_history', 'required_signatures',
  'pull_request', 'merge_queue', 'commit_message_pattern', 'commit_author_email_pattern', 'committer_email_pattern',
  'branch_name_pattern', 'file_path_restriction', 'max_file_path_length', 'file_extension_restriction', 'max_file_size'];

// The status checks the base branch requires as {context, app}, from rulesets and classic branch protection.
// A null app is any reporter. No named app meets an unreadable one. complete is false when more could be required, and what was read still counts.
function requiredChecks(rules, branch, baseRefName) {
  const checks = [];
  let complete = true;
  const add = (listed, appOf) => {
    if (!Array.isArray(listed)) complete = false;
    else for (const check of listed) {
      const pin = appOf(check) ?? null;
      if (PREDICATES.string(check?.context)) checks.push({ context: check.context, app: pin === -1 ? null : pin });
      else complete = false;
    }
  };
  if (failure(rules) || !Array.isArray(rules) || rules.length >= RULES_PAGE_SIZE) complete = false;
  for (const rule of Array.isArray(rules) ? rules : []) {
    if (PLAIN_RULES.includes(rule?.type)) continue;
    if (rule?.type === 'required_status_checks') add(rule.parameters?.required_status_checks, check => check?.integration_id);
    else complete = false;
  }
  const { contexts, checks: classic } = branch?.protection?.required_status_checks ?? {};
  // GitHub answers for a renamed branch under its new name, so check whose protection this is.
  if (failure(branch) || branch?.name !== baseRefName || typeof branch?.protection?.enabled !== 'boolean') complete = false;
  add(classic, check => check?.app_id);
  // Both classic lists name the same checks, so a check in only one of them counts but is not understood.
  const named = Array.isArray(classic) ? classic.map(check => check?.context) : [];
  add(Array.isArray(contexts) ? contexts.filter(context => !named.includes(context)).map(context => ({ context })) : contexts, () => null);
  if (Array.isArray(contexts) && (contexts.some(context => !named.includes(context)) || named.some(name => !contexts.includes(name)))) complete = false;
  return { checks, complete };
}

// Who reported one check at head: a workflow run, another app, a commit status, or nothing that can be named.
function reportOf(node) {
  if (node.__typename === 'StatusContext') return { name: node.context, by: 'status', isRequired: node.isRequired };
  const { app, workflowRun } = node.checkSuite ?? {};
  // GitHub hides a private app. Its check names no app and no run, just as a commit status does.
  if (app === null && workflowRun === null) return { name: node.name, by: 'status', isRequired: node.isRequired };
  const slug = PREDICATES.string(app?.slug) ? app.slug.trim().toLowerCase() : null;
  const report = { name: node.name, id: node.databaseId, isRequired: node.isRequired, status: node.status, app: positiveInteger(app?.databaseId) ? app.databaseId : null };
  const runId = workflowRun?.databaseId, workflowId = workflowRun?.workflow?.databaseId;
  if (report.app !== null && positiveInteger(runId) && positiveInteger(workflowId)) return { ...report, by: 'run', runId, workflowId, event: workflowRun.event };
  // A reporter that cannot be named could be any app, so no app pin rules it out.
  return workflowRun === null && report.app !== null && slug !== null && slug !== 'github-actions' ? { ...report, by: 'app' } : { ...report, by: 'unknown', app: null };
}

// One workflow can run on both events, and two workflow files can share a display name.
const isCiEvent = event => event === 'pull_request' || event === 'pull_request_review';
const eventWorkflowKey = run => JSON.stringify([run.workflowId !== undefined ? 1 : 0, run.workflowId ?? run.workflow, run.event]);
const reportWorkflowKey = ({ workflowId, event }) => JSON.stringify([1, workflowId, event]);

/**
 * Name the required checks that no latest run reports, and the workflows that may be left out.
 * A workflow is left out only when every input was read, every required check comes from a latest run, and its own
 * runs all finished, reported checks and never reported a required one. Anything else keeps every workflow.
 * reporters lists every run's report of a required check, so the caller can match each one to a job.
 */
function selectWorkflows({ checks, complete }, { runs, latest, listed }, reports, unread) {
  const latestEvents = new Map(latest.map(run => [run.id, run.event]));
  // A pinned check is reported only by its app, or by an app that cannot be named. A commit status names no app, so it
  // meets a pin only when GitHub marks it required and the name has no second pin that it could belong to.
  const onePin = context => new Set(checks.filter(check => check.context === context).map(({ app }) => app)).size === 1;
  const reportsOf = ({ context, app }) => reports.filter(report => report.name === context
    && (app === null || report.app === app || report.app === null
      || (report.by === 'status' && report.isRequired === true && positiveInteger(app) && onePin(context))));
  // GitHub's own mark counts even when the rules were not read. An unreadable mark could be one, and only saved reads lack it.
  // A report that meets a rule adds nothing, because the rule already names the check with its app.
  const ruled = new Set(checks.flatMap(reportsOf)), marked = reports.filter(report => !ruled.has(report)
    && report.isRequired !== false && (report.isRequired !== undefined || report.by === 'run'));
  const known = [...checks, ...marked.map(({ name, app }) => ({ context: name, app: app ?? null }))];
  const inside = known.map(check => ({ check, own: reportsOf(check) })).filter(({ own }) => !own.length || own.some(({ by }) => by === 'run' || by === 'unknown'));
  // Every workflow that reports a required check needs a latest run that reports it, so each reporter must be named.
  const bound = own => {
    const by = own.filter(report => report.by === 'run');
    if (by.some(report => !PREDICATES.string(report.event))) return false;
    const ran = new Set(by.filter(report => latestEvents.get(report.runId) === report.event).map(reportWorkflowKey));
    // Only a pull_request run can cover the same workflow's check from another event such as push.
    const ranPrWorkflows = new Set(by.filter(report => latestEvents.get(report.runId) === 'pull_request')
      .map(report => report.workflowId));
    return by.length > 0 && by.every(report => (isCiEvent(report.event)
      ? ran.has(reportWorkflowKey(report)) : ranPrWorkflows.has(report.workflowId)))
      && !own.some(report => report.by === 'unknown');
  };
  const unique = list => [...new Set(list.map(({ context }) => context))];
  const missing = unread ? [] : unique(inside.filter(({ own }) => !bound(own)).map(({ check }) => check));
  const reporters = inside.flatMap(({ own }) => own);
  const required = new Set(reporters.filter(({ workflowId, event }) =>
    positiveInteger(workflowId) && PREDICATES.string(event)).map(reportWorkflowKey));
  // Any workflow can post a commit status, or a check as another app, so one that is or could be required keeps every workflow.
  const contexts = unique(known), posted = reports.some(({ by, name, isRequired }) => (by === 'status' || by === 'app') && (isRequired !== false || contexts.includes(name)));
  // GitHub may mark no check that no rule names.
  const explained = reports.every(report => report.by === 'status' || report.isRequired === false || ruled.has(report));
  const clear = complete && listed && required.size > 0 && !missing.length && !posted && explained;
  const finished = run =>
    runs.every(other => eventWorkflowKey(other) !== eventWorkflowKey(run) || other.status === 'completed')
    && reports.every(report => report.runId !== run.id
      || (report.workflowId === run.workflowId && report.event === run.event && report.status === 'COMPLETED'));
  const optional = latest.filter(run => clear && !required.has(eventWorkflowKey(run)) && finished(run));
  return { contexts, missing, optional, reporters, ruled };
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

function validJobsList(resp, run) {
  if (failure(resp) || !Array.isArray(resp?.jobs) || !Number.isSafeInteger(resp.total_count)
    || resp.total_count !== resp.jobs.length || !resp.jobs.length || resp.jobs.length >= ACTIONS_PAGE_SIZE) return false;
  return resp.jobs.every(job => record(job) && positiveInteger(job.id) && PREDICATES.string(job.status)
    && (!Object.hasOwn(job, 'run_id') || job.run_id === run.id)
    && (!Object.hasOwn(job, 'run_attempt') || job.run_attempt === run.attempt))
    && new Set(resp.jobs.map(job => job.id)).size === resp.jobs.length;
}

function reviewJobsSucceeded(jobs, run, reporters) {
  return jobs.every(job => job.status === 'completed' && ['success', 'skipped'].includes(job.conclusion))
    && jobs.some(job => job.conclusion === 'success')
    && reporters.every(report => report.runId !== run.id || jobs.some(job => job.id === report.id && job.conclusion === 'success'));
}

// Only a complete scan with no sign of checkout can use the server clocks instead of a tested base.
function reviewCheckoutEvidence({ jobs }, run, logFor) {
  const unverified = { checkoutMode: 'unverified', testedBaseSha: null };
  const executed = jobs.filter(job => job.status === 'completed' && job.conclusion !== 'skipped');
  if (!executed.length || executed.length > MAX_REVIEW_JOB_LOGS) return unverified;
  let mergeBase = null, sawNonMergeCheckout = false;
  for (const job of executed) {
    let jobSawCheckout = false, jobMergeBase = null;
    if (Array.isArray(job.steps) && job.steps.some(step => typeof step?.name === 'string' && /\bcheckout\b/i.test(step.name))) {
      jobSawCheckout = true;
    }
    const log = logFor(job.id);
    if (typeof log !== 'string') return unverified;
    for (const raw of log.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const line = raw.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z /, '');
      const checkout = /^HEAD is now at (.+)$/.exec(line);
      if (checkout) {
        const merge = /^[a-f0-9]{4,40} Merge ([a-f0-9]{40}) into ([a-f0-9]{40})$/.exec(checkout[1]);
        if (!merge) {
          sawNonMergeCheckout = true;
          continue;
        }
        if (merge[1] !== run.headSha || (mergeBase !== null && mergeBase !== merge[2])) {
          return { checkoutMode: 'conflict', testedBaseSha: null };
        }
        mergeBase = merge[2];
        jobMergeBase = merge[2];
      } else if (/^(?:Switched to(?: a new)? branch|Reset branch|Already on) '/.test(line) || line.startsWith('Cloning into ')) {
        sawNonMergeCheckout = true;
      } else if (/^##\[group\]Run actions\/checkout@/i.test(line)
        || line.startsWith('Syncing repository: ') || /^(?:##\[group\])?Getting Git version info$/.test(line)) {
        jobSawCheckout = true;
      }
    }
    if (jobSawCheckout && jobMergeBase === null) sawNonMergeCheckout = true;
  }
  if (sawNonMergeCheckout) return unverified;
  if (mergeBase !== null) return { checkoutMode: 'merge', testedBaseSha: mergeBase };
  return { checkoutMode: 'none', testedBaseSha: null };
}

function validReviewRow(row, pr, prHeadRepo) {
  const rowHeadRepo = repoSlug(row.head_repository?.full_name);
  const linked = Array.isArray(row.pull_requests) && row.pull_requests.length === 1 ? row.pull_requests[0] : null;
  return PREDICATES.string(row.status) && (row.conclusion === null || PREDICATES.string(row.conclusion))
    && Number.isFinite(startTime(row.created_at))
    && (!Object.hasOwn(row, 'run_started_at') || row.run_started_at === null || Number.isFinite(startTime(row.run_started_at)))
    && PREDICATES.string(pr.headRefName) && row.head_branch === pr.headRefName
    && prHeadRepo !== null && rowHeadRepo !== null && sameSlug(prHeadRepo, rowHeadRepo)
    && record(linked) && prNumber(linked.number) && linked.number === pr.number && linked.base?.ref === pr.baseRefName;
}

function mergeCommitOf(merge) {
  if (!record(merge) || !githubSha(merge.oid) || merge.parents?.totalCount !== 2
    || !Array.isArray(merge.parents.nodes) || merge.parents.nodes.length !== 2
    || !githubSha(merge.parents.nodes[0]?.oid) || !githubSha(merge.parents.nodes[1]?.oid)
    || !Number.isFinite(startTime(merge.committedDate)) || typeof merge.signature?.isValid !== 'boolean'
    || typeof merge.signature?.wasSignedByGitHub !== 'boolean') return null;
  return { oid: merge.oid, parents: merge.parents.nodes.map(parent => parent.oid), committedDate: merge.committedDate,
    signedByGitHub: merge.signature.isValid && merge.signature.wasSignedByGitHub };
}

function baseUpdateTime(activity, baseRefName, baseTipOid) {
  if (failure(activity) || !Array.isArray(activity) || activity.length !== 1) return null;
  const [update] = activity;
  return record(update) && update.ref === `refs/heads/${baseRefName}` && update.after === baseTipOid
    && Number.isFinite(startTime(update.timestamp)) ? update.timestamp : null;
}

function snapshotCi({ pr, byTerm }, sources) {
  // Older saved inputs omit totalCount. An explicit count must agree with an empty list.
  const { checks } = connections(pr);
  const allowAbsence = checks && (!Object.hasOwn(checks, 'totalCount') || checks.totalCount === 0);
  return ciEvidence(pr, reportedAtHead(pr, byTerm),
    allowAbsence ? sources : { ...sources, absenceFor: null });
}

function listedRuns(pr, listing, reviewListing) {
  const { workflow_runs: rows, total_count: total } = listing;
  const { workflow_runs: reviewRows, total_count: reviewTotal } = reviewListing ?? { workflow_runs: [], total_count: 0 };
  const prHeadRepo = repoSlug(pr.headRepository?.nameWithOwner);
  const ciRuns = [], latest = new Map(), statuses = new Map();
  let ciRunsTruncated = total !== rows.length || rows.length > ACTIONS_PAGE_SIZE
    || reviewTotal !== reviewRows.length || reviewRows.length >= ACTIONS_PAGE_SIZE;
  for (const [event, listingRows] of [['pull_request', rows], ['pull_request_review', reviewRows]]) {
    for (const row of listingRows.slice(0, ACTIONS_PAGE_SIZE)) {
      if (!record(row) || !positiveInteger(row.id) || !positiveInteger(row.run_attempt) || statuses.has(row.id)
        || !PREDICATES.string(row.name) || (Object.hasOwn(row, 'workflow_id') && !positiveInteger(row.workflow_id))
        || row.event !== event || row.head_sha !== pr.headRefOid
        || (event === 'pull_request_review' && !validReviewRow(row, pr, prHeadRepo))) {
        ciRunsTruncated = true;
        continue;
      }
      const run = { workflow: row.name, ...(Object.hasOwn(row, 'workflow_id') && { workflowId: row.workflow_id }),
        event, id: row.id, attempt: row.run_attempt, headSha: row.head_sha, testedBaseSha: null };
      if (event === 'pull_request_review') Object.assign(run, {
        status: row.status, conclusion: row.conclusion, createdAt: row.created_at,
        runStartedAt: Object.hasOwn(row, 'run_started_at') ? row.run_started_at : null,
        checkoutMode: 'unverified', requiredJobsSucceeded: false, reportsRequired: false,
      });
      ciRuns.push(run);
      statuses.set(run.id, row.status);
      const key = eventWorkflowKey(run);
      if ((latest.get(key)?.id ?? 0) < run.id) latest.set(key, run);
    }
  }
  return { ciRuns, latest, statuses, truncated: ciRunsTruncated };
}

const isReviewReporter = report => report.by === 'run' && report.event === 'pull_request_review';

// Reruns can retain earlier attempts' checks. Bind only active checks, but account for every required context.
function bindReviewReports(reporters, unorderedRuns, latest, jobsOf) {
  const allReviewReporters = reporters.filter(isReviewReporter);
  const latestReviewReporters = allReviewReporters.filter(report => report.isLatestCheck);
  const unproven = new Set();
  for (const { name, workflowId } of allReviewReporters) {
    if (unorderedRuns.length || !latestReviewReporters.some(report => report.name === name && report.workflowId === workflowId)) {
      unproven.add(name);
    }
  }
  for (const report of latestReviewReporters) {
    const run = latest.get(reportWorkflowKey(report));
    if (run === undefined || run.id !== report.runId || !positiveInteger(report.id) || !validJobsList(jobsOf(run), run)
      || !jobsOf(run).jobs.some(job => job.id === report.id)) unproven.add(report.name);
  }
  return { latestReviewReporters, unproven };
}

function ciEvidence(pr, reported, { listing, reviewListing, baseActivityFor, protectionFor, jobsFor, logFor, absenceFor }) {
  const { headRefOid: head, baseRefName, potentialMergeCommit: merge } = pr;
  const baseTipOid = pr.baseRef?.target?.oid, defaultTipOid = pr.baseRepository?.defaultBranchRef?.target?.oid;
  if (!githubSha(head) || failure(listing) || !Array.isArray(listing?.workflow_runs)) return NO_CI_RUNS;
  if (reviewListing !== undefined && (failure(reviewListing) || !Array.isArray(reviewListing?.workflow_runs))) return NO_CI_RUNS;
  const { ciRuns, latest, statuses, truncated } = listedRuns(pr, listing, reviewListing);
  let ciRunsTruncated = truncated;
  const { rules, branch } = protectionFor();
  const required = requiredChecks(rules, branch, baseRefName);
  const { runs: latestReportedNodes, unorderedRuns } = latestCheckRuns(reported ?? []);
  const latestNodes = new Set(latestReportedNodes), unread = reported === null;
  const reports = (reported ?? []).map(node => ({ ...reportOf(node), isLatestCheck: latestNodes.has(node) }));
  // A check can show a run before its event listing does, including in older snapshots without reviewRuns.
  if (reports.some(({ by, event, runId }) => by === 'run' && isCiEvent(event)
    && !ciRuns.some(run => run.id === runId && run.event === event))) ciRunsTruncated = true;
  const withStatus = runs => [...runs].map(run => ({ ...run, status: statuses.get(run.id) }));
  const { contexts, missing, reporters, optional, ruled } = selectWorkflows(required,
    { runs: withStatus(ciRuns), latest: withStatus(latest.values()), listed: !ciRunsTruncated }, reports, unread);
  // A workflow token can post a check under any workflow's run. Only a job with its id proves who reported it.
  const lists = new Map(), jobsOf = run => (lists.has(run.id) ? lists : lists.set(run.id, jobsFor(run))).get(run.id);
  const jobIds = run => (!failure(jobsOf(run)) && Array.isArray(jobsOf(run)?.jobs) ? jobsOf(run).jobs.map(job => job?.id) : []);
  // Required review checks need a real job even when there are no optional workflows to omit.
  const { latestReviewReporters, unproven } = bindReviewReports(reporters, unorderedRuns, latest, jobsOf);
  const reviewReportersProven = unproven.size === 0;
  if (!reviewReportersProven) {
    for (const name of unproven) if (!missing.includes(name)) missing.push(name);
    ciRunsTruncated = true;
  }
  const nonReviewReporters = reporters.filter(report => !isReviewReporter(report));
  const proven = reviewReportersProven && optional.length > 0 && nonReviewReporters.every(({ id, runId }) => {
    const run = ciRuns.find(row => row.id === runId);
    return run !== undefined && positiveInteger(id) && jobIds(run).includes(id);
  });
  // A job can finish before its check shows, so a workflow is left out only when the complete job lists of its runs have no other job.
  const shown = new Set(reports.map(({ id }) => id));
  const covered = run => (run.event === 'pull_request_review' ? validJobsList(jobsOf(run), run)
    : jobsOf(run)?.total_count === jobIds(run).length) && jobIds(run).every(id => positiveInteger(id) && shown.has(id));
  const omitted = optional.filter(run => proven && jobIds(run).length > 0
    && ciRuns.every(row => eventWorkflowKey(row) !== eventWorkflowKey(run) || covered(row)));
  const left = new Set(omitted.map(eventWorkflowKey)), counts = run => !left.has(eventWorkflowKey(run));
  const counted = [...latest.values()].filter(counts);
  for (const run of counted) {
    if (run.event === 'pull_request') {
      run.testedBaseSha = testedBaseForRun(jobsOf(run), run, logFor);
      continue;
    }
    const jobsResp = jobsOf(run);
    run.reportsRequired = required.complete === true && reviewReportersProven
      && latestReviewReporters.some(report => report.runId === run.id
        && (ruled.has(report) ? report.isRequired !== false : report.isRequired === true));
    if (!validJobsList(jobsResp, run)) {
      ciRunsTruncated = true;
      continue;
    }
    run.requiredJobsSucceeded = reviewJobsSucceeded(jobsResp.jobs, run, latestReviewReporters);
    Object.assign(run, reviewCheckoutEvidence(jobsResp, run, logFor));
  }
  const needsActivity = counted.some(run => run.event === 'pull_request_review' && run.checkoutMode === 'none');
  const baseTipUpdatedAt = needsActivity && typeof baseActivityFor === 'function' && githubSha(baseTipOid)
    ? baseUpdateTime(baseActivityFor(), baseRefName, baseTipOid) : null;
  // Without the checks at head nothing shows whether the required ones ran.
  if (missing.length || (unread && contexts.length)) ciRunsTruncated = true;
  // Check the raw run list, before any optional workflows are filtered out.
  let ciAbsent = null;
  if (reported !== null && reported.length === 0 && !ciRunsTruncated && ciRuns.length === 0
    && required.complete === true && required.checks.length === 0
    && githubSha(baseTipOid) && branch?.commit?.sha === baseTipOid && githubSha(defaultTipOid)
    && githubSha(merge?.oid) && merge.parents?.totalCount === 2
    && Array.isArray(merge.parents.nodes) && merge.parents.nodes.length === 2
    && merge.parents.nodes[0]?.oid === baseTipOid && merge.parents.nodes[1]?.oid === head
    && typeof absenceFor === 'function') {
    ciAbsent = proveAbsent({ head, baseTip: baseTipOid, defaultTip: defaultTipOid, merge: merge.oid }, absenceFor());
  }
  return { ciRuns: ciRuns.filter(counts), ciRunsTruncated, mergeCommit: mergeCommitOf(merge), baseTipUpdatedAt,
    ciRequired: { contexts, missing, optional: omitted.map(({ workflow }) => workflow) }, ciAbsent };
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
  const hasReviewListing = record(actions) && Object.hasOwn(actions, 'reviewRuns');
  const ci = first.failed ? NO_CI_RUNS : snapshotCi(first, {
    listing: actions?.runs, reviewListing: hasReviewListing ? actions.reviewRuns : undefined,
    baseActivityFor: () => (record(actions) && Object.hasOwn(actions, 'baseActivity') ? actions.baseActivity : null),
    protectionFor: () => ({ rules: actions?.rules, branch: actions?.branch }),
    jobsFor: run => actions?.jobs?.[run.id], logFor: jobId => actions?.logs?.[jobId],
    absenceFor: () => ({
      registry: actions?.workflows,
      treeFor: sha => (record(actions?.trees) && Object.hasOwn(actions.trees, sha) ? actions.trees[sha] : null),
      blobFor: sha => (record(actions?.blobs) && Object.hasOwn(actions.blobs, sha) ? actions.blobs[sha] : null),
    }),
  });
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
  const validChecks = atHead && !unordered && !byTerm.checks;
  const verifiedAbsent = validChecks && !truncated.includes('checks') && ci.ciAbsent ? ci.ciAbsent : null;
  const prFile = prFileOf(pr, lists, truncated, validChecks ? checks : null, { ...ci, ciAbsent: verifiedAbsent });
  const checkTerm = unordered
    ? term('checks', 'unknown', { reason: 'missing or invalid check run startedAt', unorderedRuns })
    : checksTerm(pr, checks, truncated.includes('checks'), verifiedAbsent);
  const terms = [
    term('pagination', truncated.length ? 'unknown' : 'pass', { truncated }),
    headBase(pr),
    checkTerm,
    reviewsTerm(pr, truncated.includes('reviews')),
    threadsTerm(prFile.unresolvedThreads),
    mergeQueueTerm(pr),
    mergeState(pr),
  ];
  for (const entry of terms) {
    const problems = byTerm[entry.term];
    if (!problems) continue;
    // A missing author cannot undo a known change request. Other malformed reads stay unknown.
    const activeRequest = entry.term === 'reviews' && entry.evidence.changesRequested?.length
      && problems.every(path => /^reviews\.nodes\.\d+\.author(?:\.|$)/.test(path));
    if (!activeRequest) entry.state = 'unknown';
    entry.evidence.malformed = problems;
  }
  // Local terms only subtract, so a GitHub block nothing local explains is flagged and never cleared.
  const merge = terms.at(-1);
  if (merge.state !== 'pass') {
    const unexplained = terms.slice(0, -1).every(({ state }) => state === 'pass' || state === 'n/a');
    merge.evidence.cause ??= unexplained ? 'GitHub blocked, cause not read' : 'see earlier blockers';
    if (unexplained) merge.evidence.unexplained = true;
  }
  // Exit 0 needs two identical complete reads, so a failed or changed re-read holds every term.
  const unstable = gate(first, second);
  if (unstable) {
    prFile.ciAbsent = null;
    for (const entry of terms) Object.assign(entry, { state: 'unknown', evidence: { ...entry.evidence, firstState: entry.state, reason: unstable } });
  }
  if (wanted && !unstable) Object.assign(prFile, { url: pr.url });
  return { terms, blockers: blockersOf(terms), reads: readFailures, prFile };
}

const PAGE = 'pageInfo { hasNextPage }';
const ACTOR = 'author { login __typename }';
const headChecks = after => `commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100${after}) {
    totalCount pageInfo { hasNextPage endCursor } nodes { __typename
    ... on CheckRun { id name status conclusion startedAt databaseId isRequired(pullRequestNumber: $number)
      checkSuite { app { slug databaseId } workflowRun { databaseId event workflow { id databaseId } } } }
    ... on StatusContext { id context state isRequired(pullRequestNumber: $number) } } } } } } }`;
const QUERY = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  nameWithOwner pullRequest(number: $number) {
  number url headRefOid baseRefOid baseRefName body bodyHTML state isDraft reviewDecision mergeable mergeStateStatus
  headRefName headRepository { nameWithOwner }
  baseRef { target { oid } }
  baseRepository { defaultBranchRef { target { oid } } }
  potentialMergeCommit { oid committedDate parents(first: 3) { totalCount nodes { oid } } signature { isValid wasSignedByGitHub } }
  isMergeQueueEnabled autoMergeRequest { enabledAt } mergeQueueEntry { state position }
  reviewRequests(first: 100) { ${PAGE} nodes { requestedReviewer { __typename
    ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { slug } } } }
  reviews(first: 100) { ${PAGE} nodes { id state body submittedAt ${ACTOR} commit { oid } } }
  comments(first: 100) { ${PAGE} nodes { body ${ACTOR} } }
  reviewThreads(first: 100) { ${PAGE} nodes { isResolved } }
  ${headChecks('')}
} } }`;
const CHECKS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String!) { repository(owner: $owner, name: $name) {
  pullRequest(number: $number) { headRefOid ${headChecks(', after: $after')} } } }`;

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

// Ten pages hold 1000 checks, which bounds the requests that one read can make.
const MAX_CHECK_PAGES = 10;

// The pull request read with every page of its checks at head. A page that fails, repeats or belongs to another head
// leaves hasNextPage true, so that the list stays incomplete.
function readPullRequest(variables) {
  const response = read(QUERY, variables), headOf = value => {
    const pr = value?.data?.repository?.pullRequest, commit = nodes(pr?.commits).at(-1)?.commit;
    return { head: pr?.headRefOid, commit, contexts: commit?.statusCheckRollup?.contexts };
  };
  const start = headOf(response), { contexts } = start;
  if (failure(response) || contexts?.pageInfo?.hasNextPage !== true || !Array.isArray(contexts.nodes)) return response;
  const all = [...contexts.nodes], cursors = new Set();
  let info = contexts.pageInfo;
  while (info?.hasNextPage === true && cursors.size < MAX_CHECK_PAGES - 1 && PREDICATES.string(info.endCursor)) {
    cursors.add(info.endCursor);
    const page = read(CHECKS_QUERY, [...variables, '-f', `after=${info.endCursor}`]), next = headOf(page);
    if (failure(page) || next.head !== start.head || next.commit?.oid !== start.commit.oid || !Array.isArray(next.contexts?.nodes)
      || next.contexts.totalCount !== contexts.totalCount || cursors.has(next.contexts.pageInfo?.endCursor)) break;
    all.push(...next.contexts.nodes);
    info = next.contexts.pageInfo;
  }
  const whole = info?.hasNextPage === false && contexts.totalCount === all.length && all.every(node => PREDICATES.string(node?.id))
    && new Set(all.map(({ id }) => id)).size === all.length;
  start.commit.statusCheckRollup.contexts = { pageInfo: { hasNextPage: !whole }, nodes: all };
  return response;
}

// One GraphQL query, never a write. An unreachable or unparseable read is marked unavailable, never thrown.
function read(query, variables) {
  try {
    const result = runSync(['gh', 'api', 'graphql', '-f', `query=${query}`, ...variables],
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
    const get = (...flags) => runSync(['gh', 'api', '--method', 'GET', path, ...flags], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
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
  const first = decode(readPullRequest(variables), wanted);
  const head = first.pr?.headRefOid;
  let ci = NO_CI_RUNS;
  if (includeCiRuns && githubSha(head)) {
    // Only the parsed repository and validated head, branch, run and job values reach REST paths.
    const repository = `repos/${owner}/${name}`, actions = `${repository}/actions`;
    const base = branchName(first.pr.baseRefName);
    const baseBranch = base === null ? null : encodeURIComponent(base);
    ci = snapshotCi(first, {
      listing: readActions(`${actions}/runs?event=pull_request&head_sha=${head}&per_page=${ACTIONS_PAGE_SIZE}`),
      reviewListing: readActions(`${actions}/runs?event=pull_request_review&head_sha=${head}&per_page=${ACTIONS_PAGE_SIZE}`),
      baseActivityFor: () => (base === null ? null
        : readActions(`${repository}/activity?ref=${encodeURIComponent(`refs/heads/${base}`)}&direction=desc&per_page=1`)),
      protectionFor: () => (baseBranch === null ? {} : {
        rules: readActions(`${repository}/rules/branches/${baseBranch}?per_page=${RULES_PAGE_SIZE}`),
        branch: readActions(`${repository}/branches/${baseBranch}`) }),
      jobsFor: ({ id, attempt }) => readActions(`${actions}/runs/${id}/attempts/${attempt}/jobs?per_page=${ACTIONS_PAGE_SIZE}`),
      logFor: jobId => readActions(`${actions}/jobs/${jobId}/logs`, true),
      absenceFor: () => ({
        registry: readActions(`${actions}/workflows?per_page=${ACTIONS_PAGE_SIZE}`),
        treeFor: sha => (githubSha(sha) ? readActions(`${repository}/git/trees/${sha}`) : null),
        blobFor: sha => (githubSha(sha) ? readActions(`${repository}/git/blobs/${sha}`) : null),
      }),
    });
  }
  return collectDecoded(first, decode(readPullRequest(variables), wanted), ci, wanted);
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
