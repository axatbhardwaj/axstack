#!/usr/bin/env bun
import { readFileSync } from 'node:fs';

export const TERMS = ['pagination', 'head-base', 'checks', 'reviews', 'threads', 'merge-method', 'rulesets', 'merge-queue',
  'merge-state'];

const help = `Usage:
  bun skills/axstack/scripts/forge-collect.js collect --repo OWNER/NAME --pr N [--json]
  bun skills/axstack/scripts/forge-collect.js collect --input FILE [--json]

Read one pull request read-only and name its first real merge blocker.
--repo, --pr  Live mode. Runs read-only gh api calls in this order:
              1. gh api graphql: repository.pullRequest(number) with head, base,
                 body, state, isDraft, reviewDecision, mergeable,
                 mergeStateStatus, autoMergeRequest, mergeQueueEntry,
                 reviewRequests, reviews, comments, reviewThreads and the last
                 commit's statusCheckRollup contexts (first 100 of each).
              2. gh api repos/OWNER/NAME (allow_merge_commit, allow_squash_merge,
                 allow_rebase_merge).
              3. gh api repos/OWNER/NAME/rules/branches/BASE?per_page=100
                 (rulesets active on the base branch).
              4. gh api graphql again after collection for the snapshot tuple:
                 headRefOid, baseRefOid, baseRefName, state, isDraft, mergeable,
                 mergeStateStatus and reviewDecision.
--input FILE  Offline mode. Reads the saved responses of those calls (- for stdin):
              {pullRequest: <response 1>, repository: <response 2>,
               rules: <response 3>, recheck: <response 4>}
              A failed call is saved as its error body plus {"httpStatus": N},
              taken from gh's stderr. A pull request read denied by HTTP 401,
              403, 404, 429 or 5xx, or a FORBIDDEN GraphQL error, exits 2 with
              every term unknown, prFile null and merge-method from settings and
              rules. Other GraphQL errors or statuses are invalid input (exit 1).
--json        Emit compact JSON (default: indented JSON).
--help        Show this help.

Output: {schemaVersion: 1, tool: "forge-collect", mode: "collect",
  terms: [{term, state, evidence}], grantsAuthority: false, blockers: [term], prFile}
prFile is the --pr-file JSON that pr-gate.js facts accepts, unchanged schema.
Author labs are not forge facts, so prFile omits authorLabs. Truncated lists
keep their truncation flag, checks from a commit other than the head become
null, and unreadable rules or incomplete queue evidence set mergeQueueEnabled null,
so pr-gate holds too.
Terms, in this fixed order (state pass|fail|unknown|n/a):
  pagination    Every connection read reports hasNextPage false.
  head-base     mergeable is MERGEABLE. CONFLICTING or a DIRTY mergeStateStatus
                fails. UNKNOWN or missing mergeable is unknown.
  checks        Every check completed with success, neutral or skipped and at
                least one succeeded. Pending is unknown.
  reviews       No review requests changes, matching pr-gate, and reviewDecision
                is not CHANGES_REQUESTED. required is the largest
                required_approving_review_count among pull_request rules. With
                required 0, REVIEW_REQUIRED fails. With required above 0, fewer
                distinct approving authors in a complete list fails, APPROVED
                passes, and null or REVIEW_REQUIRED is unknown; so is any decision
                but APPROVED while rules are unread.
  threads       No unresolved review thread.
  merge-method  A merge commit (gh pr merge --merge) is allowed by repository
                settings, pull_request allowed_merge_methods, merge_queue
                merge_method and the absence of required_linear_history. Any
                unread input makes it unknown; proven restrictions stay in
                evidence.reasons.
  rulesets      Every check run and status context with a required name (from
                the rule's integration_id when set) is SUCCESS. Skipped, neutral,
                failing or absent fails; pending
                or a check without app provenance is unknown, and so is every
                required check while the check list is incomplete or not at
                head (evidence.unread). Every active rule
                type is one this collector evaluates; update and others are unknown.
                Under strict_required_status_checks_policy a BEHIND mergeStateStatus
                fails and a state other than CLEAN, UNSTABLE or HAS_HOOKS is unknown.
                BEHIND without a strict ruleset is unknown. Too few distinct
                approvers fails here too; a truncated review list under a
                required count is unknown (evidence.approvals).
  merge-queue   An enabled queue with auto-merge has a live entry, and no entry
                is UNMERGEABLE. Under an active queue rule an omitted
                autoMergeRequest or mergeQueueEntry, or an entry state outside
                AWAITING_CHECKS, LOCKED, MERGEABLE, QUEUED and UNMERGEABLE, is
                unknown. Explicit null means none.
  merge-state   GitHub's verdict, a required second key: state OPEN, isDraft
                false, mergeable MERGEABLE and mergeStateStatus CLEAN pass.
                CLOSED, MERGED, a draft, CONFLICTING, BLOCKED, DRAFT, DIRTY or
                BEHIND fails. UNKNOWN, HAS_HOOKS, UNSTABLE, null, missing or an
                unrecognised value is unknown, with no queue or ruleset exception.
                When it is the only non-pass term, evidence.unexplained is true:
                GitHub blocks for a reason no local term models.
Snapshot gate: both reads must carry every tuple field and the re-read must
return the same values. A denied, missing or changed re-read, or a field
omitted from either read (explicit null is a value), makes head-base, reviews,
rulesets and merge-state unknown, with the first read in evidence.stale. Local terms can only add blockers.
blockers lists every fail or unknown term in that order. The first is the real
blocker, because an unproven term blocks a merge as much as a failed one.
Malformed evidence: a present modelled rule parameter of the wrong type is
unknown, never dropped: required_approving_review_count (non-negative integer),
required_status_checks context (string) and integration_id (integer),
strict_required_status_checks_policy (boolean), allowed_merge_methods (array of
merge, squash or rebase) and merge_queue merge_method (MERGE, SQUASH or REBASE).
Other parameters are not modelled and are left to merge-state's CLEAN.
Freshness: facts describe one collection. Any hasNextPage true, a rules page of
100 entries, or any HTTP status on settings or rules makes the affected term
unknown, never pass. Classic branch protection is not read; only merge-state's
CLEAN requirement covers what it enforces.
Effects: live mode calls only the gh api endpoints above with GET and GraphQL
queries. No writes, no files, no state. Offline mode reads FILE only.
Output never grants authority: exit 0 means no term failed on these facts.
Exit 0: every term passes. Exit 1: invalid arguments or input.
Exit 2: one or more fail or unknown terms, including a denied pull request read.`;

function options([mode, ...argv]) {
  if (mode !== 'collect') throw Error('expected collect; see --help');
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (key === '--json') args[key] = true;
    else if (['--repo', '--pr', '--input'].includes(key)) {
      const value = argv[++i];
      if (!value || (value.startsWith('-') && value !== '-')) throw Error(`missing value for ${key}`);
      args[key] = value;
    } else throw Error(`unexpected argument: ${key}`);
  }
  const live = '--repo' in args || '--pr' in args;
  if (live === '--input' in args) throw Error('use either --input or --repo with --pr');
  if (live && !(/^[\w.-]+\/[\w.-]+$/.test(args['--repo'] ?? '') && /^[1-9]\d*$/.test(args['--pr'] ?? ''))) {
    throw Error('expected --repo OWNER/NAME and --pr N');
  }
  return args;
}

function readInput(file) {
  const value = JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf8'));
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('expected a JSON object');
  return value;
}

const hex = /^(?:[a-f\d]{40}|[a-f\d]{64})$/i;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const term = (name, state, evidence) => ({ term: name, state, evidence });
const complete = connection => connection?.pageInfo?.hasNextPage === false && Array.isArray(connection.nodes);
const nodes = connection => (Array.isArray(connection?.nodes) ? connection.nodes : []);
const GREEN = ['SUCCESS', 'NEUTRAL', 'SKIPPED'];
const has = (parameters, key) => record(parameters) && key in parameters;
const METHODS = ['merge', 'squash', 'rebase'];
const QUEUE_METHODS = ['MERGE', 'SQUASH', 'REBASE'];
const DECISIONS = ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED', null];

function pullRequestOf(response) {
  const pr = response?.data?.repository?.pullRequest;
  if (response?.errors?.length || !record(pr)) throw Error('invalid pullRequest response');
  if (!hex.test(pr.headRefOid ?? '') || !hex.test(pr.baseRefOid ?? '') || typeof pr.baseRefName !== 'string') {
    throw Error('invalid pullRequest head or base');
  }
  return pr;
}

// The last commit is the head; its rollup is null when no check has reported.
function connections(pr) {
  const rollup = pr.commits?.nodes?.at(-1)?.commit?.statusCheckRollup;
  const checks = rollup === null ? { pageInfo: { hasNextPage: false }, nodes: [] } : rollup?.contexts;
  const { reviewRequests, reviews, comments, reviewThreads } = pr;
  return { reviewRequests, reviews, comments, reviewThreads, checks };
}

// appId is the check's GitHub App, or null when the forge does not prove one.
function toCheck(node) {
  if (node?.__typename !== 'StatusContext') {
    const appId = node?.checkSuite?.app?.databaseId;
    return { kind: 'CheckRun', name: node?.name ?? null, status: node?.status ?? null, conclusion: node?.conclusion ?? null,
      appId: Number.isInteger(appId) ? appId : null };
  }
  const done = ['SUCCESS', 'FAILURE', 'ERROR'].includes(node.state);
  return { kind: 'StatusContext', name: node.context ?? null, status: done ? 'COMPLETED' : (node.state ?? null),
    conclusion: done ? node.state : null, appId: null };
}

// A required check needs SUCCESS from its rule's integration, because skipped or neutral proves nothing ran.
// Every matching check run and status context must succeed, so one kind cannot cover for the other.
function requiredCheck({ context, integration_id: app }, checks) {
  const named = checks.filter(check => check.name === context);
  const matching = Number.isInteger(app) ? named.filter(check => check.appId === app) : named;
  const pending = check => check.status !== 'COMPLETED' || !check.conclusion;
  if (matching.some(check => !pending(check) && check.conclusion !== 'SUCCESS')) return 'missing';
  if (matching.some(pending)) return 'pending';
  if (matching.length) return 'satisfied';
  return named.some(check => check.appId === null) && Number.isInteger(app) ? 'unproven' : 'missing';
}

function ruleList(rules) {
  if (Array.isArray(rules)) return rules.length >= 100 ? { reason: 'rules page may continue', count: rules.length } : { rules };
  if (record(rules) && Number.isInteger(rules.httpStatus)) return { reason: `HTTP ${rules.httpStatus}` };
  return { reason: 'missing rules response' };
}

// Identity and verdict fields that must read the same before and after collection.
const SNAPSHOT = ['headRefOid', 'baseRefOid', 'baseRefName', 'state', 'isDraft', 'mergeable', 'mergeStateStatus', 'reviewDecision'];

function snapshot(pr, recheck) {
  const stale = Object.fromEntries(SNAPSHOT.map(key => [key, pr[key] ?? null]));
  const again = recheck?.data?.repository?.pullRequest;
  const denied = denial(recheck);
  if (denied || recheck?.errors?.length || !record(again)) {
    return { stable: false, reason: denied ? `re-read denied: ${denied}` : 'missing re-read', moved: null, omitted: null, stale };
  }
  // An omitted field is not an explicit null, so presence is checked on both reads before comparing.
  const omitted = SNAPSHOT.filter(key => !(key in pr) || !(key in again));
  const moved = SNAPSHOT.filter(key => !omitted.includes(key) && again[key] !== pr[key]);
  const reason = omitted.length ? 'snapshot field omitted' : moved.length ? 'pull request changed during collection' : null;
  return { stable: !reason, reason, moved, omitted, stale };
}

// An unstable snapshot proves nothing about PR state, so the first read is kept only as evidence.
const staleTerm = (name, { reason, moved, omitted, stale }) => term(name, 'unknown', { reason, moved, omitted, stale });

function headBase(pr) {
  const { headRefOid, baseRefOid, baseRefName, mergeable = null, mergeStateStatus = null } = pr;
  const evidence = { headRefOid, baseRefOid, baseRefName, mergeable, mergeStateStatus };
  if (mergeable === 'CONFLICTING' || mergeStateStatus === 'DIRTY') return term('head-base', 'fail', { ...evidence, reason: 'merge conflict' });
  if (mergeable !== 'MERGEABLE') return term('head-base', 'unknown', { ...evidence, reason: 'mergeability not computed' });
  return term('head-base', 'pass', evidence);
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
  return term('merge-state', verdict, { state, isDraft, mergeable, mergeStateStatus });
}

function checksTerm(pr, checks, truncated) {
  if (truncated) return term('checks', 'unknown', { reason: 'incomplete check list' });
  const oid = pr.commits?.nodes?.at(-1)?.commit?.oid;
  if (oid !== pr.headRefOid) return term('checks', 'unknown', { reason: 'check rollup is not at head', oid: oid ?? null });
  const pending = checks.filter(check => check.status !== 'COMPLETED' || !check.conclusion).map(check => check.name);
  const blocking = checks.filter(check => check.status === 'COMPLETED' && check.conclusion && !GREEN.includes(check.conclusion));
  const successes = checks.filter(check => check.status === 'COMPLETED' && check.conclusion === 'SUCCESS').length;
  const evidence = { total: checks.length, successes, blocking, pending };
  if (blocking.length) return term('checks', 'fail', evidence);
  if (pending.length) return term('checks', 'unknown', evidence);
  return term('checks', successes ? 'pass' : 'fail', successes ? evidence : { ...evidence, reason: 'no successful check' });
}

// The approval lower bound: the largest required count among the base branch's pull_request rules.
// required is null when rules are unread; approvers is null when the review list is incomplete.
// A present count that is not a non-negative integer is malformed, so the bound is unknown.
function approvals(rules, pr, truncated) {
  const counts = (rules.rules ?? []).filter(rule => rule?.type === 'pull_request' && has(rule.parameters, 'required_approving_review_count'))
    .map(rule => rule.parameters.required_approving_review_count);
  const valid = counts.filter(count => Number.isInteger(count) && count >= 0);
  const required = rules.rules ? Math.max(0, ...valid) : null;
  const authors = nodes(pr.reviews).filter(review => review?.state === 'APPROVED').map(review => review.author?.login);
  const approvers = truncated ? null : new Set(authors.filter(Boolean)).size;
  const malformed = valid.length < counts.length;
  return { required, approvers, malformed, short: required > 0 && approvers !== null && approvers < required };
}

// Any change request blocks, matching pr-gate, because GitHub keeps one until it is dismissed.
// Under a required count only GitHub's APPROVED passes, because this never synthesises approval.
function reviewsTerm(pr, truncated, need) {
  if (truncated) return term('reviews', 'unknown', { reason: 'incomplete review list' });
  if (!DECISIONS.includes(pr.reviewDecision)) return term('reviews', 'unknown', { reason: 'invalid reviewDecision' });
  const changesRequested = nodes(pr.reviews).filter(review => review?.state === 'CHANGES_REQUESTED').map(review => review.id ?? null);
  const evidence = { reviewDecision: pr.reviewDecision, changesRequested, required: need.required, approvers: need.approvers };
  if (changesRequested.length || pr.reviewDecision === 'CHANGES_REQUESTED' || need.short) return term('reviews', 'fail', evidence);
  if (need.malformed) return term('reviews', 'unknown', { ...evidence, reason: 'malformed required_approving_review_count' });
  if (need.required === 0) return term('reviews', pr.reviewDecision === 'REVIEW_REQUIRED' ? 'fail' : 'pass', evidence);
  if (pr.reviewDecision === 'APPROVED') return term('reviews', 'pass', evidence);
  return term('reviews', 'unknown', { ...evidence, reason: 'GitHub has not approved' });
}

function threadsTerm(unresolvedThreads) {
  if (unresolvedThreads === null) return term('threads', 'unknown', { reason: 'incomplete thread list' });
  return term('threads', unresolvedThreads ? 'fail' : 'pass', { unresolvedThreads });
}

const ENTRY_STATES = ['AWAITING_CHECKS', 'LOCKED', 'MERGEABLE', 'QUEUED', 'UNMERGEABLE'];
const queueRule = rules => (rules.rules ? rules.rules.some(rule => rule?.type === 'merge_queue') : null);

// Explicit null means none, while an omitted or malformed field proves nothing.
function queueProblems(pr) {
  const problems = [];
  if (!('autoMergeRequest' in pr)) problems.push('autoMergeRequest omitted');
  else if (pr.autoMergeRequest !== null && !record(pr.autoMergeRequest)) problems.push('invalid autoMergeRequest');
  if (!('mergeQueueEntry' in pr)) problems.push('mergeQueueEntry omitted');
  else if (pr.mergeQueueEntry !== null && !ENTRY_STATES.includes(pr.mergeQueueEntry?.state)) problems.push('invalid mergeQueueEntry');
  return problems;
}

function prFileOf(pr, lists, truncated, checks, rules, atHead) {
  const cut = name => truncated.includes(name);
  const requested = nodes(lists.reviewRequests).map(node => node?.requestedReviewer);
  const teams = requested.filter(reviewer => reviewer?.__typename === 'Team');
  const people = requested.filter(reviewer => reviewer?.__typename !== 'Team');
  return {
    headRefOid: pr.headRefOid, baseRefOid: pr.baseRefOid, body: pr.body,
    requestedReviewers: cut('reviewRequests') ? null : people.map(reviewer => reviewer?.login ?? null),
    requestedTeams: cut('reviewRequests') ? null : teams.map(team => team.slug ?? null),
    // Checks from another commit are not this head's checks, so pr-gate sees none.
    checks: atHead ? checks.map(({ name, status, conclusion }) => ({ name, status, conclusion })) : null,
    checksTruncated: cut('checks'),
    unresolvedThreads: cut('reviewThreads') ? null : nodes(lists.reviewThreads).filter(thread => thread?.isResolved !== true).length,
    reviews: nodes(lists.reviews), reviewsTruncated: cut('reviews'),
    comments: nodes(lists.comments), commentsTruncated: cut('comments'),
    // Null makes pr-gate hold when the queue is unreadable or its evidence is incomplete.
    mergeQueueEnabled: queueRule(rules) && queueProblems(pr).length ? null : queueRule(rules),
    autoMergeEnabled: record(pr.autoMergeRequest), mergeQueueEntry: pr.mergeQueueEntry ?? null,
  };
}

// Axstack merges with a merge commit, so any rule or setting that forbids one is the blocker.
function mergeMethod(repository, rules, unread = []) {
  const reasons = new Set(), unknown = [...unread];
  for (const rule of rules.rules ?? []) {
    const { allowed_merge_methods: allowed, merge_method: queued } = rule?.parameters ?? {};
    if (rule?.type === 'required_linear_history') reasons.add('required_linear_history');
    if (rule?.type === 'pull_request' && has(rule.parameters, 'allowed_merge_methods')) {
      if (!Array.isArray(allowed) || !allowed.every(method => METHODS.includes(method))) {
        unknown.push('pull_request: malformed allowed_merge_methods');
      } else if (!allowed.includes('merge')) reasons.add('allowed_merge_methods');
    }
    if (rule?.type === 'merge_queue' && !QUEUE_METHODS.includes(queued)) unknown.push('merge_queue: missing or unknown merge_method');
    else if (rule?.type === 'merge_queue' && queued !== 'MERGE') reasons.add('merge_queue');
  }
  if (!rules.rules) unknown.push(`rules: ${rules.reason}`);
  // A failed read proves nothing, so its body never counts as a setting.
  if (Number.isInteger(repository?.httpStatus)) unknown.push(`settings: HTTP ${repository.httpStatus}`);
  else if (repository?.allow_merge_commit === false) reasons.add('allow_merge_commit');
  else if (repository?.allow_merge_commit !== true) unknown.push('settings: missing allow_merge_commit');
  // An unread input could hide more restrictions, so proven ones stay evidence of an unknown.
  const evidence = { method: 'merge', reasons: [...reasons], unknown };
  return term('merge-method', unknown.length ? 'unknown' : reasons.size ? 'fail' : 'pass', evidence);
}

// Rule types that either cannot block a merge or that another term evaluates.
const EVALUATED = ['required_linear_history', 'pull_request', 'merge_queue', 'required_status_checks',
  'creation', 'deletion', 'non_fast_forward'];

// States GitHub reports only when the head is not behind a required up-to-date base.
const UP_TO_DATE = ['CLEAN', 'UNSTABLE', 'HAS_HOOKS'];

function upToDate(rules, mergeStateStatus) {
  const strict = rules.some(rule => rule?.type === 'required_status_checks'
    && rule.parameters?.strict_required_status_checks_policy === true);
  if (strict && mergeStateStatus === 'BEHIND') return { strict, state: 'fail', reason: 'head is behind a strict base' };
  if (strict && !UP_TO_DATE.includes(mergeStateStatus)) return { strict, state: 'unknown', reason: 'cannot prove head is up to date' };
  if (mergeStateStatus === 'BEHIND') return { strict, state: 'unknown', reason: 'behind under a rule outside rulesets' };
  return { strict, state: 'pass' };
}

// checks is null when the list is incomplete or not at head, so no required check can be judged.
function rulesetsTerm(rules, checks, mergeStateStatus, need) {
  if (!rules.rules) return term('rulesets', 'unknown', { reason: rules.reason });
  const types = rules.rules.map(rule => rule?.type ?? null);
  const unevaluated = new Set(types.filter(type => !EVALUATED.includes(type)));
  const found = { missing: new Set(), pending: new Set(), unproven: new Set(), unread: new Set() };
  // A present modelled parameter of the wrong type cannot be judged, so it is unknown.
  const malformed = new Set(need.malformed ? ['pull_request.required_approving_review_count'] : []);
  for (const rule of rules.rules.filter(rule => rule?.type === 'required_status_checks')) {
    const required = rule.parameters?.required_status_checks;
    const policy = rule.parameters?.strict_required_status_checks_policy;
    if (has(rule.parameters, 'strict_required_status_checks_policy') && typeof policy !== 'boolean') {
      malformed.add('required_status_checks.strict_required_status_checks_policy');
    }
    if (!Array.isArray(required)) unevaluated.add('required_status_checks');
    for (const check of Array.isArray(required) ? required : []) {
      if (typeof check?.context !== 'string') malformed.add('required_status_checks.context');
      else if (has(check, 'integration_id') && !Number.isInteger(check.integration_id)) malformed.add(`${check.context}.integration_id`);
      else {
        const state = checks ? requiredCheck(check, checks) : 'unread';
        if (state !== 'satisfied') found[state].add(check.context);
      }
    }
  }
  const base = upToDate(rules.rules, mergeStateStatus);
  const approvalsUnread = need.required > 0 && need.approvers === null;
  const evidence = { types, ...Object.fromEntries(Object.entries(found).map(([key, set]) => [key, [...set]])),
    unevaluated: [...unevaluated], malformed: [...malformed], mergeStateStatus, strict: base.strict,
    ...(base.reason && { reason: base.reason }),
    approvals: { required: need.required, approvers: need.approvers } };
  const unsure = found.pending.size || found.unproven.size || found.unread.size || unevaluated.size
    || malformed.size || base.state === 'unknown' || approvalsUnread;
  const failed = found.missing.size || base.state === 'fail' || need.short;
  return term('rulesets', failed ? 'fail' : unsure ? 'unknown' : 'pass', evidence);
}

function mergeQueueTerm(rules, pr) {
  if (!rules.rules) return term('merge-queue', 'unknown', { reason: rules.reason });
  const mergeQueueEnabled = queueRule(rules), autoMergeEnabled = record(pr.autoMergeRequest);
  const entry = pr.mergeQueueEntry ?? null, problems = queueProblems(pr);
  const evidence = { mergeQueueEnabled, autoMergeEnabled, entryState: entry?.state ?? null, problems };
  if (entry?.state === 'UNMERGEABLE') return term('merge-queue', 'fail', evidence);
  if (mergeQueueEnabled && problems.length) return term('merge-queue', 'unknown', evidence);
  if (mergeQueueEnabled && autoMergeEnabled && !entry) {
    return term('merge-queue', 'fail', { ...evidence, reason: 'auto-merge armed without a queue entry' });
  }
  return term('merge-queue', 'pass', evidence);
}

// A denied read is an access, rate or server failure or a FORBIDDEN GraphQL error, not invalid input.
const DENIED = status => [401, 403, 404, 429].includes(status) || (status >= 500 && status <= 599);

function denial(response) {
  if (DENIED(response?.httpStatus)) return `HTTP ${response.httpStatus}`;
  return Array.isArray(response?.errors) && response.errors.some(error => error?.type === 'FORBIDDEN') ? 'FORBIDDEN' : null;
}

/** Evaluate saved forge responses into ordered terms, blockers and a pr-gate --pr-file object. */
export function collect({ pullRequest, repository, rules, recheck }) {
  const denied = denial(pullRequest) && `pullRequest: ${denial(pullRequest)}`;
  if (denied) {
    // Without the pull request its base branch is unread, so rules cannot be tied to it.
    const terms = TERMS.map(name => (name === 'merge-method' ? mergeMethod(repository, ruleList(rules), [denied])
      : term(name, 'unknown', { reason: denied })));
    return { terms, blockers: blockersOf(terms), prFile: null };
  }
  const pr = pullRequestOf(pullRequest);
  const lists = connections(pr);
  const truncated = Object.keys(lists).filter(name => !complete(lists[name]));
  const checks = nodes(lists.checks).map(toCheck);
  const ruleset = ruleList(rules);
  const atHead = pr.commits?.nodes?.at(-1)?.commit?.oid === pr.headRefOid;
  const headChecks = atHead && !truncated.includes('checks') ? checks : null;
  const prFile = prFileOf(pr, lists, truncated, checks, ruleset, atHead);
  const snap = snapshot(pr, recheck);
  const need = approvals(ruleset, pr, truncated.includes('reviews'));
  const fresh = (name, evaluate) => (snap.stable ? evaluate() : staleTerm(name, snap));
  const terms = [
    term('pagination', truncated.length ? 'unknown' : 'pass', { truncated }),
    fresh('head-base', () => headBase(pr)),
    checksTerm(pr, checks, truncated.includes('checks')),
    fresh('reviews', () => reviewsTerm(pr, truncated.includes('reviews'), need)),
    threadsTerm(prFile.unresolvedThreads),
    mergeMethod(repository, ruleset),
    fresh('rulesets', () => rulesetsTerm(ruleset, headChecks, pr.mergeStateStatus ?? null, need)),
    mergeQueueTerm(ruleset, pr),
    fresh('merge-state', () => mergeState(pr)),
  ];
  // Local terms only subtract, so a GitHub block nothing local explains is flagged, never cleared.
  const merge = terms.at(-1);
  if (merge.state !== 'pass' && terms.slice(0, -1).every(({ state }) => state === 'pass')) merge.evidence.unexplained = true;
  return { terms, blockers: blockersOf(terms), prFile };
}

const blockersOf = terms => terms.filter(({ state }) => state === 'fail' || state === 'unknown').map(({ term }) => term);

const PAGE = 'pageInfo { hasNextPage }';
const ACTOR = 'author { login __typename }';
const VARIABLES = 'query($owner: String!, $name: String!, $number: Int!)';
const QUERY = `${VARIABLES} { repository(owner: $owner, name: $name) { pullRequest(number: $number) {
  number headRefOid baseRefOid baseRefName body state isDraft reviewDecision mergeable mergeStateStatus
  autoMergeRequest { enabledAt mergeMethod } mergeQueueEntry { state position }
  reviewRequests(first: 100) { ${PAGE} nodes { requestedReviewer { __typename
    ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { slug } } } }
  reviews(first: 100) { ${PAGE} nodes { id state body submittedAt ${ACTOR} commit { oid } } }
  comments(first: 100) { ${PAGE} nodes { body ${ACTOR} } }
  reviewThreads(first: 100) { ${PAGE} nodes { isResolved } }
  commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { ${PAGE} nodes { __typename
    ... on CheckRun { name status conclusion checkSuite { app { databaseId } } }
    ... on StatusContext { context state } } } } } } }
} } }`;
const RECHECK = `${VARIABLES} { repository(owner: $owner, name: $name) { pullRequest(number: $number) {
  headRefOid baseRefOid baseRefName state isDraft mergeable mergeStateStatus reviewDecision } } }`;

/** Turn one gh api result into a response: the parsed body, with httpStatus from stderr whenever gh reported one. */
export function normalize(exitCode, stdout, stderr) {
  if (exitCode === 0) return JSON.parse(stdout);
  let body = null;
  try {
    body = JSON.parse(stdout);
  } catch {}
  const status = Number(/HTTP (\d{3})/.exec(stderr)?.[1]);
  if (status) return { ...(record(body) ? body : {}), httpStatus: status };
  if (Array.isArray(body?.errors)) return body;
  throw Error(`gh api failed: ${stderr.trim().split('\n')[0]}`);
}

// GET or GraphQL query only.
function gh(args) {
  const result = Bun.spawnSync(['gh', 'api', ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  return normalize(result.signalCode ? -1 : result.exitCode, result.stdout.toString(), result.stderr.toString());
}

function fetchLive(repo, number) {
  const [owner, name] = repo.split('/');
  const variables = ['-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`];
  const pullRequest = gh(['graphql', '-f', `query=${QUERY}`, ...variables]);
  const base = pullRequest?.data?.repository?.pullRequest?.baseRefName;
  const branch = typeof base === 'string' ? base.split('/').map(encodeURIComponent).join('/') : null;
  const repository = gh([`repos/${repo}`]);
  const rules = branch ? gh([`repos/${repo}/rules/branches/${branch}?per_page=100`]) : null;
  const recheck = gh(['graphql', '-f', `query=${RECHECK}`, ...variables]);
  return { pullRequest, repository, rules, recheck };
}

export function main(argv) {
  try {
    if (argv.join(' ') === '--help' || argv.join(' ') === 'collect --help') {
      console.log(help);
      return 0;
    }
    const args = options(argv);
    const responses = args['--input'] ? readInput(args['--input']) : fetchLive(args['--repo'], args['--pr']);
    const { terms, blockers, prFile } = collect(responses);
    const output = { schemaVersion: 1, tool: 'forge-collect', mode: 'collect', terms, grantsAuthority: false, blockers, prFile };
    console.log(JSON.stringify(output, null, args['--json'] ? 0 : 2));
    return blockers.length ? 2 : 0;
  } catch (error) {
    console.error(`forge-collect: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
