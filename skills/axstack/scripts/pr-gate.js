#!/usr/bin/env bun
import { existsSync, readFileSync } from 'node:fs';
import { reviewHistory, fullReview } from './review-marker.js';
import { entrypointEvidence } from './entrypoint-evidence.js';
import { authorIsolation, HELP as isolationHelp } from './author-isolation.js';
import { logicalScope, HELP as scopeHelp, BRIEF as sweeperBrief } from './logical-scope.js';
import { prLane, strictest } from './lane-vote.js';
import { canonicalDigest } from './lib/canonical-digest.js';
import { decodeUtf8, githubPrUrl } from './lib/strict-input.js';
import { validateDecision } from './council-evidence.js';
import { validateProof } from './pr-scope-audit.js';
import { checkRecord, fingerprint } from './proof-record.js';
import { compareTable } from './proof-table.js';
import { labOf } from './quota-pick.js';
import { checkReceipts, packetScope, validateResults } from './review-packet.js';
import { reviewBudget, reviewOverrun } from './review-budget.js';
import { gitArgv, gitEnv } from './git-argv.js';

const authStops = ['**/*auth*', '**/*auth*/**'];
const policyPath = '.axstack/stops.json';
// Axstack's checks reach into every part of its own repository, so all of it is sensitive.
const ownCheck = 'skills/axstack/scripts/pr-gate.js';
// A frozen backstop for every repository, which excludeStops cannot switch off for the lane. No list can name
// every migration or deploy, so the vote and the reviewer's lane decide the rest. Do not add paths.
const alwaysSensitive = [
  '**/migrations/**', '**/migration/**', '**/*migration*', '**/*migration*/**',
  '**/prod/**', '**/production/**', '**/*.prod.*', '**/deploy/prod*', '**/deploy/prod*/**',
  '**/.github/workflows/**', policyPath,
];
const builtinStops = [
  ...alwaysSensitive,
  ...authStops, '**/*secret*', '**/*secret*/**', '**/*.env', '**/*.env.*',
  '**/billing/**', '**/payment*/**', '**/wallet*/**', '**/swap*/**', '**/bridge*/**',
];

export const matchGlob = (pattern, path) => new Bun.Glob(pattern).match(path);
const fact = (status, evidence) => ({ status, evidence });
const noMetadata = () => fact('n/a', { reason: 'no --pr-file supplied' });
const list = value => value.split(',').map(item => item.trim()).filter(Boolean);
// Size limits that trigger the architectural step-back hold.
const MAX_COMMITS = 40;
const MAX_CHANGED_LINES = 1500;

function stopPaths(paths, stops, excludeStops, allowPolicyMerge) {
  const patterns = [...new Set([...builtinStops, ...stops])];
  const matches = [], excluded = [], blockedPaths = [];
  for (const path of paths) {
    const hasAuth = path.toLowerCase().split(/[-./_]/).some(word => word.includes('auth') && !/^author(?:s|ed|ship)?$/.test(word));
    const explicit = pattern => stops.includes(pattern) && matchGlob(pattern, path);
    const matched = patterns.filter(pattern => explicit(pattern) || (builtinStops.includes(pattern)
      && matchGlob(pattern, path.toLowerCase()) && (hasAuth || !authStops.includes(pattern))));
    if (!matched.length) continue;
    const policyEdit = path === policyPath;
    const exemptions = policyEdit ? [] : excludeStops.filter(pattern => matchGlob(pattern, path));
    const restricted = (policyEdit && !allowPolicyMerge) || matched.some(explicit);
    if (restricted) blockedPaths.push(path);
    if (exemptions.length && !restricted) excluded.push({ path, patterns: exemptions });
    else matches.push({ path, patterns: matched });
  }
  return fact(blockedPaths.length ? 'fail' : 'pass', { pathsChecked: paths.length, matches, excluded, blockedPaths });
}

function mergeEffect(effect) {
  if (effect === 'below-staging') return fact('pass', { effect });
  if (effect === 'staging-or-higher' || effect === 'live') return fact('fail', { effect, reason: 'human consent required' });
  return fact('unknown', { reason: 'verify target and actual effects before merge' });
}

function prBody({ body }) {
  if (body === undefined) return fact('n/a', { reason: 'body omitted' });
  if (typeof body !== 'string') return fact('unknown', { reason: 'invalid PR body' });
  const lines = body.split('\n').length;
  return fact(lines > 80 ? 'fail' : 'pass', { lines, maxLines: 80 });
}

function reviewers({ requestedReviewers, requestedTeams }) {
  if (requestedReviewers === undefined && requestedTeams === undefined) return fact('n/a', { reason: 'review requests omitted' });
  const count = value => value === undefined ? 0 : Array.isArray(value) ? value.length : null;
  const people = count(requestedReviewers), teams = count(requestedTeams);
  const evidence = { requestedReviewers: people, requestedTeams: teams };
  if (people > 1 || teams > 0) return fact('fail', evidence);
  return fact(people === null || teams === null ? 'unknown' : 'pass', evidence);
}

function mergeQueue({ mergeQueueEnabled, autoMergeEnabled, mergeQueueEntry }) {
  if (mergeQueueEnabled === undefined) return fact('n/a', { reason: 'mergeQueueEnabled omitted' });
  if (typeof mergeQueueEnabled !== 'boolean') return fact('unknown', { reason: 'invalid mergeQueueEnabled' });
  const deadlocked = mergeQueueEnabled && autoMergeEnabled === true && !mergeQueueEntry;
  return fact(deadlocked ? 'fail' : 'pass', {
    mergeQueueEnabled, mergeMethod: 'merge', deadlocked,
    forbiddenFlags: mergeQueueEnabled ? ['--delete-branch', '-d', '--match-head-commit'] : [],
  });
}

function scopeLock(paths, body) {
  if (body != null && typeof body !== 'string') return fact('unknown', { reason: 'invalid PR body' });
  const declarations = [];
  for (const [, comment] of (body ?? '').matchAll(/<!--([\s\S]*?)-->/g)) {
    const direct = /^\s*axstack-scope:\s*([\s\S]*)$/.exec(comment);
    if (direct) declarations.push(list(direct[1]));
    if (!/^\s*axstack-meta\b/.test(comment)) continue;
    const lines = comment.trim().slice('axstack-meta'.length).split(/\r?\n/);
    for (const [i, line] of lines.entries()) {
      const field = /^\s*scope:\s*(.*?)\s*$/.exec(line);
      if (!field) continue;
      const globs = list(field[1].replace(/^\[(.*)\]$/, '$1'));
      for (const next of lines.slice(i + 1)) {
        const item = /^\s*-\s+(.+?)\s*$/.exec(next);
        if (!item) break;
        globs.push(item[1]);
      }
      declarations.push(globs.map(glob => glob.replace(/^(["'])(.*)\1$/, '$2')));
    }
  }
  if (!declarations.length) return fact('n/a', { reason: 'no scope declared' });
  if (declarations.length > 1) return fact('unknown', { reason: 'multiple scope declarations' });
  const [scope] = declarations;
  const outOfScope = paths.filter(path => !scope.some(pattern => matchGlob(pattern, path)));
  return fact(outOfScope.length ? 'fail' : 'pass', { scope, outOfScope });
}

function headMatch(head, headRefOid) {
  if (!headRefOid) return fact('unknown', { head, reason: 'missing headRefOid' });
  return fact(head === headRefOid ? 'pass' : 'fail', { head, headRefOid });
}

function checkRuns(pr) {
  if (pr.checksTruncated === true || pr.truncated === true || !Array.isArray(pr.checks)) return fact('unknown', { reason: 'incomplete check list' });
  const blocking = [], incomplete = [];
  let successes = 0;
  for (const check of pr.checks) {
    const status = check?.status?.toUpperCase?.();
    const conclusion = check?.conclusion?.toUpperCase?.();
    if (!status || (status === 'COMPLETED' && !conclusion)) incomplete.push(check?.name ?? null);
    else if (status !== 'COMPLETED' || !['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(conclusion)) blocking.push({ name: check?.name ?? null, status, conclusion });
    else if (conclusion === 'SUCCESS') successes++;
  }
  const evidence = { total: pr.checks.length, successes, blocking, incomplete };
  if (blocking.length) return fact('fail', evidence);
  if (incomplete.length) return fact('unknown', evidence);
  return fact(successes ? 'pass' : 'fail', evidence);
}

const fullSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const positiveInt = value => Number.isSafeInteger(value) && value > 0;

function validCiRun(run) {
  return run && typeof run.workflow === 'string' && run.workflow.trim() !== ''
    && (run.workflowId === undefined || positiveInt(run.workflowId)) && typeof run.event === 'string' && positiveInt(run.id) && positiveInt(run.attempt)
    && fullSha(run.headSha) && (run.testedBaseSha == null || fullSha(run.testedBaseSha));
}

const names = value => Array.isArray(value) && value.every(name => typeof name === 'string' && name.trim() !== '');

function ciFresh({ baseTipOid, ciRuns, ciRunsTruncated, ciRequired, truncated }, base, head) {
  if (ciRequired != null) {
    const { contexts, missing, optional } = ciRequired;
    if (![contexts, missing, optional].every(names)) return fact('unknown', { reason: 'malformed ciRequired' });
    if (missing.length) return fact('unknown', { missing, reason: 'required checks without a pull_request CI run for this head' });
  }
  if (truncated === true || ciRunsTruncated !== false || !Array.isArray(ciRuns)) {
    return fact('unknown', { reason: 'incomplete CI run list. Collect with forge-collect collect --ci-runs' });
  }
  if (!ciRuns.every(validCiRun)) return fact('unknown', { reason: 'malformed CI run' });
  if (!fullSha(baseTipOid)) return fact('unknown', { reason: 'missing or invalid baseTipOid' });
  if (baseTipOid !== base) {
    return fact('unknown', { baseTipOid, base, reason: 'resolved base differs from baseTipOid; fetch and rerun facts' });
  }

  const runs = ciRuns.filter(run => run.event === 'pull_request' && run.headSha === head);
  if (!runs.length) return fact('unknown', { head, reason: 'no pull_request CI run for this head' });
  // Two workflow files can share a display name, so prefer the id.
  const latestIds = new Map(), key = run => run.workflowId ?? run.workflow;
  for (const run of runs) latestIds.set(key(run), Math.max(run.id, latestIds.get(key(run)) ?? 0));
  const latestRuns = runs.filter(run => latestIds.get(key(run)) === run.id)
    .map(({ workflow, id, attempt, testedBaseSha }) => ({ workflow, id, attempt, testedBaseSha }));
  if (latestRuns.some(run => run.testedBaseSha == null)) {
    return fact('unknown', { baseTipOid, latestRuns, reason: 'missing testedBaseSha for latest CI run' });
  }
  const staleRuns = latestRuns.filter(run => run.testedBaseSha !== baseTipOid);
  if (staleRuns.length) return fact('fail', { baseTipOid, staleRuns,
    // Retarget a stalled merge ref, because even a clean PR can retain an outdated first parent.
    hint: "wait until the PR's merge_commit_sha has the current base tip as first parent"
      + " (if it does not within a few minutes, retarget the base away and back), then close and reopen"
      + " the PR to get a fresh event; a re-run reuses the old event's merge commit" });
  return fact('pass', { baseTipOid, latestRuns, ...(ciRequired && { optionalWorkflows: ciRequired.optional }) });
}

export { parseMarkers } from './review-marker.js';

function reviewLogin(entry) {
  const login = entry.author?.login ?? entry.author ?? entry.user?.login;
  return typeof login === 'string' ? login.toLowerCase() : '';
}

function isBotReview(entry) {
  if (!entry || entry.isBot === false) return false;
  const types = [entry.authorType, entry.author?.__typename, entry.author?.type, entry.user?.type];
  if (types.some(type => typeof type === 'string' && type && type !== 'Bot')) return false;
  return entry.isBot === true || types.includes('Bot') || /\[bot\]$/i.test(reviewLogin(entry));
}

function latestBotReview(entries, author) {
  // Include the request itself so only a strictly later review can supersede it.
  const reviews = entries.filter(next => isBotReview(next) && reviewLogin(next) === author);
  const submitted = entry => entry.submittedAt ?? entry.submitted_at;
  if (reviews.every(entry => submitted(entry) == null)) return reviews.at(-1);
  let latest, latestTime = -Infinity;
  for (const review of reviews) {
    const time = Date.parse(submitted(review));
    if (!Number.isFinite(time)) return;
    if (time === latestTime) latest = undefined;
    if (time > latestTime) {
      latest = review;
      latestTime = time;
    }
  }
  return latest;
}

function cleanReview(entry) {
  if (!['COMMENTED', 'APPROVED'].includes(entry?.state)) return false;
  const counts = [entry.findings, entry.blockers].filter(value => value !== undefined);
  return counts.length > 0 && counts.every(value => value === 0 || (Array.isArray(value) && !value.length));
}

function changeRequests(entries, atHead) {
  const humanChangesRequested = [], botChangesRequestedCurrent = [], botChangesRequestedStale = [];
  const commitOf = entry => entry.commit?.oid ?? entry.commit_id;
  for (const entry of entries) {
    if (entry?.state !== 'CHANGES_REQUESTED') continue;
    const author = reviewLogin(entry);
    const commit = commitOf(entry);
    const request = { id: entry.id, author, commit };
    if (!isBotReview(entry)) {
      humanChangesRequested.push(request);
      continue;
    }
    const old = typeof commit === 'string' && /^[a-f\d]{7,64}$/i.test(commit) && !atHead(commit);
    const latest = old && author && latestBotReview(entries, author);
    const superseded = cleanReview(latest) && atHead(commitOf(latest));
    (superseded ? botChangesRequestedStale : botChangesRequestedCurrent).push(request);
  }
  const staleBotDismissable = botChangesRequestedStale.length > 0;
  return { humanChangesRequested, botChangesRequestedCurrent, botChangesRequestedStale,
    staleBotDismissable, dismissRequiresComment: staleBotDismissable };
}

function crossLabReview(pr, head, budget) {
  if (pr.reviewsTruncated === true || pr.commentsTruncated === true || pr.truncated === true) {
    return fact('unknown', { reason: 'incomplete review or comment list' });
  }
  const { unresolvedThreads } = pr;
  const atHead = sha => typeof sha === 'string' && sha.length >= 7 && head.startsWith(sha.toLowerCase());
  const savedReviews = pr.reviews === undefined ? [] : pr.reviews;
  if (!Array.isArray(savedReviews)) return fact('unknown', { reason: 'invalid review list' });
  const requests = changeRequests(savedReviews, atHead);
  const requestEvidence = { head, ...budget, unresolvedThreads, ...requests };
  if (savedReviews.some(entry => entry?.state === 'CHANGES_REQUESTED')) return fact('fail', requestEvidence);
  if (!Number.isSafeInteger(unresolvedThreads) || unresolvedThreads < 0) return fact('unknown', { reason: 'invalid unresolvedThreads' });
  if (unresolvedThreads > 0) return fact('fail', requestEvidence);
  const history = reviewHistory(pr);
  if (history.status) return history;
  const { labs, reviews, highestRound } = history;
  const evidence = { ...requestEvidence, authorLabs: [...labs], reviews };
  if (!labs.size) return fact('unknown', { ...evidence, reason: 'missing author labs' });
  if (!reviews.length) return fact('unknown', evidence);
  if (!Number.isSafeInteger(highestRound)) return fact('fail', { ...evidence, reason: 'review round is too large' });
  const overrun = reviewOverrun(highestRound, budget);
  if (overrun) return fact('fail', { ...evidence, ...overrun });
  const current = reviews.filter(({ sha }) => atHead(sha));
  if (!current.length) return fact('fail', { ...evidence, reason: 'no review at head' });
  if (!current.some(review => review.round === highestRound)) {
    return fact('fail', { ...evidence, reason: 'round predates review history' });
  }
  const conflicts = current.filter(({ round, lab }) => round < 1 || labs.has(lab));
  return fact(conflicts.length ? 'fail' : 'pass', { ...evidence, conflicts });
}

const proofKeys = ['proofRecord', 'proofExceptions', 'receipts'];
const attempt = check => {
  try {
    return check();
  } catch (error) {
    return fact('unknown', { reason: `evidence cannot be checked: ${error.message}` });
  }
};

/** Excuse only what three judges granted. validateDecision refuses any exception that covers a screenshot. */
function applyExceptions({ record, exceptions, head, missing }) {
  if (!Array.isArray(exceptions)) return { excused: [], errors: ['proofExceptions must be an array'] };
  const digests = exceptions.map(item => item?.exception ? canonicalDigest(item.exception) : null);
  const named = record.requirements.filter(entry => entry.exception);
  const errors = digests.filter(digest => !named.some(entry => entry.exception === digest))
    .map(digest => `no record names the supplied exception ${digest}`);
  const excused = [];
  for (const { requirement, exception } of named) {
    const found = exceptions.filter((_, i) => digests[i] === exception);
    if (found.length !== 1) {
      errors.push(`${requirement} needs exactly one supplied exception ${exception}`);
      continue;
    }
    const decision = validateDecision({ evidence: found[0], requirement, head, ticketDigest: record.ticketDigest });
    const absent = missing[requirement] ?? [];
    errors.push(...decision.errors.map(error => `${requirement}: ${error}`));
    if (!decision.covers.every(role => absent.includes(role))) errors.push(`${requirement}: exception covers proof that is not missing`);
    const left = absent.filter(role => !decision.covers.includes(role));
    if (left.length) missing[requirement] = left;
    else delete missing[requirement];
    if (decision.granted) excused.push(requirement);
  }
  return { excused, errors };
}

/** A shallow clone, a graft or a replaced commit can hide that part of the PR already landed. */
const wholeHistory = repo => git(repo, 'rev-parse', '--is-shallow-repository').trim() === 'false'
  && !existsSync(git(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'info/grafts').replace(/\n$/, ''))
  && git(repo, 'replace', '--list').trim() === '';

function proofTerm({ repo, reviewed, base, head, pr, evidence, terms }) {
  const { proofRecord: record, proofBlockHtml: blockHtml, proofExceptions: exceptions = [], ticket } = evidence ?? {};
  if (!pr || !record) return fact('unknown', { reason: `missing ${pr ? 'proofRecord in --evidence' : '--pr-file'}` });
  if (terms.lane.status !== 'pass') return fact('unknown', { reason: 'needs a passing lane term' });
  const checked = checkRecord({ ticket, record, base, head,
    samePatch: oldBase => wholeHistory(repo) && reviewed(oldBase)?.identical === true });
  const { missing, moved } = checked;
  const errors = [...validateProof(ticket), ...checked.errors];
  const result = { ticket: ticket.id, fingerprint: fingerprint(record), moved, missing, excused: [], errors };
  if (errors.length) return fact('fail', result);

  const applied = applyExceptions({ record, exceptions, head, missing });
  result.excused = applied.excused;
  errors.push(...applied.errors);
  const table = compareTable({ ticket, record, body: pr.body, html: pr.bodyHTML, blockHtml });
  if (table) errors.push(table);
  if (errors.length || Object.keys(missing).length) return fact('fail', result);
  const ci = moved ? [terms.checks.status, terms['ci-fresh'].status] : [];
  if (ci.every(status => status === 'pass')) return fact('pass', result);
  return fact(ci.includes('fail') ? 'fail' : 'unknown', { ...result, reason: 'the base moved, so checks and ci-fresh must pass' });
}

const labName = value => {
  try {
    return labOf(value);
  } catch {
    return null;
  }
};

/** An accepted full-review marker already proves an independent lab, this head and the highest round. */
function receiptsTerm({ repo, head, pr, evidence, terms, proof, waiver }) {
  const { receipts, ticket } = evidence ?? {};
  if (receipts === undefined) return fact('unknown', { reason: 'missing receipts in --evidence' });
  if (proof.status !== 'pass') return fact('unknown', { reason: 'needs a passing proof term' });
  if (terms['full-review'].status === 'unknown') return fact('unknown', { reason: 'needs complete review data for full-review' });
  if (!Array.isArray(receipts) || ![1, 2].includes(receipts.length)) return fact('fail', { errors: ['expected one or two receipts'] });
  const { highestRound: round, markers = [] } = terms['full-review'].evidence;
  const history = reviewHistory(pr);
  if (history.status) return history;
  // Names and model ids resolve to one lab, so that no lab counts twice or reviews its own work.
  const authors = [...history.labs].map(labName), labs = receipts.map(receipt => labName(String(receipt?.lab).toLowerCase()));
  const reviews = receipts.map((receipt, i) => ({ lab: labs[i] ?? receipt?.lab, run: receipt?.run }));
  const errors = [...history.labs, ...reviews.map(({ lab }) => lab)].filter(lab => !labName(lab)).map(lab => `invalid lab ${lab}`);
  errors.push(...labs.filter(lab => authors.includes(lab)).map(lab => `${lab} is an author lab`));
  if (receipts.length === 2) {
    if (labs[0] === labs[1]) errors.push('receipts need distinct labs');
    if (reviews[0].run === reviews[1].run) errors.push('receipts need distinct runs');
    if (receipts[0]?.digest !== receipts[1]?.digest) errors.push('receipts need the same digest');
  }
  const lane = strictest([terms.lane.evidence.lane, ...receipts.map(receipt => receipt?.lane)]);
  if (lane === 'sensitive' && receipts.length < 2 && !waiver) errors.push('sensitive work needs two outside reviews');
  if (waiver && !githubPrUrl(pr.url)) errors.push('a waiver needs the verified PR url');
  const flags = [];
  for (const [i, receipt] of receipts.entries()) {
    const { lab } = reviews[i];
    const marker = markers.find(item => !item.reasons.length && labName(item.lab) === lab
      && item.round === receipt?.round && item.digest === receipt?.digest);
    if (!marker) {
      errors.push(`${lab}: no accepted review marker for this round and digest`);
      continue;
    }
    const { fingerprint: judged, excused } = proof.evidence;
    const results = validateResults({ ticket, receipt, proof: judged, excused });
    const [coverage] = checkReceipts(repo, marker.base, head, [receipt]);
    const found = [...coverage.evidence.errors, ...results.errors];
    if (!found.length && !results.approves) found.push('does not approve');
    errors.push(...found.map(error => `${lab}: ${error}`));
    flags.push(...results.flags.map(flag => `${lab}: ${flag}`));
  }
  return fact(errors.length ? 'fail' : 'pass', { round, lane, ...(waiver && { waiver }), reviews, flags, errors });
}

/** Evaluate one resolved Git comparison and its optional saved PR metadata. */
export function evaluatePrGate({ paths, base, head, repo, scope, evidence, pr = null, stops = [], excludeStops = [], security = false,
  allowPolicyMerge = false, afterCouncil = false, effect = undefined, comparisonError = '', hygiene = null, ready = false, waiver = null }) {
  const unknownPaths = comparisonError ? fact('unknown', { reason: comparisonError }) : null;
  const ambiguous = scope && !scope.digest ? fact('unknown', { reason: 'no unique merge-base', bases: scope.bases }) : null;
  const stopped = unknownPaths ?? stopPaths(paths, stops, excludeStops, allowPolicyMerge === true);
  const local = !pr && !evidence ? fact('n/a', { reason: 'no --pr-file or --evidence supplied' }) : null;
  const always = unknownPaths ? [] : paths.filter(path => alwaysSensitive.some(pattern => matchGlob(pattern, path.toLowerCase())));
  const own = repo && base && git(repo, 'ls-tree', '--name-only', base, '--', ownCheck);
  const planned = Array.isArray(evidence?.ticket?.proof) ? evidence.ticket.proof.flatMap(entry => entry?.kinds ?? []) : [];
  const raisedBy = [...(own ? ["Axstack's own repository"] : []), ...(planned.includes('migration') ? ['planned migration'] : []), ...new Set([...always, ...(stopped.evidence.matches ?? []).map(({ path }) => path)]),
    ...(['staging-or-higher', 'live'].includes(effect) ? [`effect ${effect}`] : []), ...(security ? ['--security'] : [])];
  const lane = local ?? ambiguous ?? unknownPaths ?? prLane({ ticket: evidence?.ticket, laneVote: evidence?.laneVote, paths, raisedBy });
  // An identical change keeps its one-deliverable verdict when only the base moved.
  const swept = scope?.digest && evidence?.logicalScope?.base ? reviewedPatch(repo, scope, evidence.logicalScope.base) : null;
  const budget = reviewBudget(raisedBy.length > 0 || lane.evidence.lane === 'sensitive', afterCouncil);
  const unknownRoundBudget = security ? null : unknownPaths;
  const terms = {
    'stop-paths': stopped,
    effect: pr || effect !== undefined ? mergeEffect(effect) : noMetadata(),
    'commit-hygiene': unknownPaths ?? hygiene ?? fact('unknown', { reason: 'missing commit history' }),
    'pr-body': pr ? prBody(pr) : noMetadata(),
    reviewers: pr ? reviewers(pr) : noMetadata(),
    'merge-queue': pr ? mergeQueue(pr) : noMetadata(),
    'scope-lock': pr ? (unknownPaths ?? scopeLock(paths, pr.body)) : noMetadata(),
    'head-match': pr ? headMatch(head, pr.headRefOid) : noMetadata(),
    checks: pr ? checkRuns(pr) : noMetadata(),
    'ci-fresh': pr ? ciFresh(pr, base, head) : noMetadata(),
    'full-review': local ?? fullReview(pr, scope, oldBase => reviewedPatch(repo, scope, oldBase)),
    'entrypoint-evidence': local ?? ambiguous ?? unknownPaths ?? entrypointEvidence(repo, head, paths, evidence?.entrypoints),
    'author-isolation': local ?? authorIsolation({ repo, roster: evidence?.isolation }),
    lane,
    'logical-scope': local ?? logicalScope({ result: evidence?.logicalScope, digest: swept?.identical ? swept.digest : scope?.digest }),
    'cross-lab-review': pr ? (unknownRoundBudget ?? crossLabReview(pr, head, budget)) : noMetadata(),
  };
  const proving = ready || proofKeys.some(key => Object.hasOwn(evidence ?? {}, key));
  const unchecked = proving ? null : fact('n/a', { reason: 'not checked without --ready or new proof evidence' });
  const proof = unchecked ?? attempt(() => proofTerm({ repo, reviewed: oldBase => reviewedPatch(repo, scope, oldBase), base, head, pr, evidence, terms }));
  const receipts = unchecked ?? attempt(() => receiptsTerm({ repo, head, pr, evidence, terms, proof, waiver }));
  Object.assign(terms, { proof, receipts });
  const summary = { pass: 0, fail: 0, unknown: 0, na: 0 };
  for (const { status } of Object.values(terms)) summary[status === 'n/a' ? 'na' : status]++;
  const held = summary.fail || summary.unknown;
  return { terms, summary, ready: !ready ? 'not-checked' : held ? 'hold' : 'pass' };
}

const help = `Usage: bun skills/axstack/scripts/pr-gate.js facts --repo <path> --base <ref> --head <ref>
       [--pr-file <json>] [--evidence FILE] [--effect <value>] [--stops <file>] [--security] [--after-council]
       [--allow-large] [--ready] [--waiver LINK] [--json]
--repo, --base, --head  Compare the merge-base to the resolved head in this checkout.
--pr-file  Read saved scope, head, checks, reviews, body, reviewer requests and merge queue metadata.
           Review order uses submittedAt or submitted_at, or oldest-first input without timestamps.
           Supply commit.oid or commit_id and explicit findings/blockers counts or lists
           to identify clean bot follow-ups. All open change requests still block.
--evidence Read driver JSON {entrypoints: [{subsystem, paths: [changed paths],
           entrypoint: {path, line}, tests: [{path, start, end}], command, result: {head, exitCode}}]}.
           Use positive 1-based inclusive lines in head files and a zero exit at that full SHA.
           Cover deletions and both rename sides. Exempt test/, tests/, __tests__/ at any depth
           and code filenames *.test.X, *.spec.X, *_test.X, test_*.X from changed path accounting,
           where X is js, mjs, cjs, jsx, ts, mts, cts, tsx, py, rb, go, rs, java, kt, swift, php,
           ex, exs, cs, dart, scala or lua (api.spec.yaml still needs proof).
           Reviewers verify the real call chain, because this checks completeness only.
           ticket and laneVote ({summary, votes}): copy both from the approved ticket map. Ticket
           paths must cover all packet paths. The lane is the strictest of the votes, sensitive
           files, --security, a staging or live --effect and each receipt. Nothing lowers it.
           Either snapshot enables the snapshot terms. Missing proof holds.
${isolationHelp.replace(/^/gm, '           ')}
${scopeHelp.replace(/^/gm, '           ')}
           Sweeper brief (axstack dispatch --role axstack-sweeper --purpose maintenance --tokens N, N <= 80000):
${sweeperBrief.replace(/^/gm, '             ')}
           proofRecord: one axstack-proof/1 record. proofExceptions: Council evidence for each exception a
           record names (optional). receipts: outside reviewer receipts made with pr review --requirements.
           One is enough on fast and normal work. Sensitive work needs two.
           proofBlockHtml: GitHub's rendering of the text that proof-record.js table prints from this record.
           Render that output (see proof-table.js --help), never a copy from the PR, which may be edited.
           proofRecord, proofExceptions or receipts turns on the proof and receipts terms, so a draft can be checked early.
--ready    Require proof and receipts to pass. Use it before marking a PR Ready and again before merging.
           Prints ready: pass, hold or not-checked (without the flag). Missing evidence holds.
           Requirements come from the evidence ticket, never PR text. The generated table links each public
           attachment. This command cannot fetch them or see how a comment shows them, so the driver must
           download each one and compare its SHA-256 with the record before trusting a pass.
--waiver   Link to Axat's own T3 message (t3-thread://...) that accepts one review for this sensitive PR.
           It needs the PR url in the snapshot and clears nothing else.
--stops    Read {"stops":[...],"excludeStops":[...]} (default: .axstack/stops.json in the resolved base commit).
           Exclusions apply only to built-ins other than the policy file. Explicit stops always win.
           Migrations, production and workflows still make the lane sensitive, in any letter case, and so does
           every change to Axstack's own repository. Paths cannot reveal every migration or deploy. The lane
           vote and the reviewer's lane cover those.
           Policy edits require enhanced review. Only the resolved base policy can opt in to agent
           merges with "allowPolicyMerge": true. With --stops, the policy-file hold stays in force.
--effect   Trusted driver assessment: below-staging | staging-or-higher | live | unknown.
           With --pr-file, missing or unknown holds. Include releases on any branch under live.
--security Review cap 3 instead of 2. Sensitive paths imply this even without a repository hold.
--after-council  Owner verified three proposals and three judgments against T3 history. Later rounds then
           have no limit. Never approval or merge authority.
--allow-large  Disclose but waive the ${MAX_COMMITS} non-merge commit and ${MAX_CHANGED_LINES} non-lockfile line limits.
           Single-file and Conventional Commit checks still apply to every non-merge commit.
--json     Emit compact JSON (default: indented JSON).
--help     Show this help.

Collect complete, current, paginated evidence. Include these fields in a JSON object.

- url from verified forge reads, headRefOid, baseRefOid, body, requestedReviewers, requestedTeams. The proof
  term also reads bodyHTML, the page GitHub rendered from body (GraphQL bodyHTML, REST body_html). Check team
  and individual requests against authority. Never re-request on each push.
- checks with name, status and conclusion, and unresolvedThreads as a
  count. Preserve truncation flags, because partial data cannot prove green.
- baseTipOid is the current base branch tip from GraphQL
  repository.ref(qualifiedName: "refs/heads/<baseRefName>").target.oid.
  PR baseRefOid and REST run pull_requests[].base.sha reflect the PR's last
  event. A run's pull_requests[] reflects current PR state and can change.
- ciRuns lists required CI workflow runs as {workflow, workflowId?, event, id,
  attempt, headSha, testedBaseSha}. Each workflow name must contain non-whitespace.
  workflowId is GitHub's numeric id and tells apart workflows that share a name.
  Read the run's own head and the first parent of
  the checked-out merge commit (the base in the checkout log's "Merge <head>
  into <base>"). Set ciRunsTruncated to false only for a complete list,
  because ci-fresh is unknown if that flag is missing or any other value
  or if top-level truncated is true.
  ci-fresh requires the latest pull_request run per workflow at this exact
  head to have tested baseTipOid. Run id orders events. Re-runs keep the id.
- ciRequired from forge-collect names the required checks, those missing a
  pull_request run and the optional workflows left out of ciRuns. A missing
  check makes ci-fresh unknown. Null or omitted means every run counts.
- authorLabs from all actual writers, integrators who edited and repairers.
  Include comments and reviews with bodies and real review states. For
  bot classification retain author identity and type, commit SHA, submission
  time and explicit finding or blocker counts. Mark incomplete reads unknown.
- mergeQueueEnabled, autoMergeEnabled and mergeQueueEntry from current
  repository rules and the PR. Missing queue visibility blocks enqueue.

A passing independent review is represented in comments or reviews by
<!-- axstack-review r=N sha=FULLHEAD lab=L base=B scope=full digest=D -->
Use the highest round N, independent lab L, full head and forge base SHAs
and digest D from axstack pr review. Legacy and short markers count for history.
An earlier base qualifies at the same head only when the new base contains it,
with its own verified digest and identical raw changes from both merge-bases.
The driver verifies the actual T3 run, because markers can be copied.

See axstack pr review --help for the review packet and receipt.
Read-only Git via git-argv.js and optional JSON input files. Writes nothing and retains no state.
Run from a trusted cwd with bun --no-env-file when inspecting another checkout.
Facts describe the supplied snapshots only. No merge or grant of authority.
Exit 0: every term is pass or n/a. Exit 1: invalid arguments, Git or input error.
Exit 2: hold or incomplete (one or more fail or unknown terms).`;

function options([command, ...argv]) {
  if (command !== 'facts') throw Error('expected facts; see --help');
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (key === '--json' || key === '--security' || key === '--after-council' || key === '--allow-large' || key === '--ready') args[key] = true;
    else if (['--repo', '--base', '--head', '--pr-file', '--evidence', '--stops', '--effect', '--waiver'].includes(key)) {
      const value = argv[++i];
      if (!value || value.startsWith('-')) throw Error(`missing value for ${key}`);
      args[key] = value;
    } else throw Error(`unexpected argument: ${key}`);
  }
  for (const key of ['--repo', '--base', '--head']) if (!args[key]) throw Error(`missing ${key}`);
  if (args['--effect'] && !['below-staging', 'staging-or-higher', 'live', 'unknown'].includes(args['--effect'])) {
    throw Error('invalid --effect');
  }
  if (args['--waiver'] && !/^t3-thread:\/\/v2\/[\w-]+\/[\w:%.-]+$/.test(args['--waiver'])) throw Error('--waiver must be a t3-thread link');
  return args;
}

function runGit(repo, ...args) {
  return Bun.spawnSync(gitArgv('-C', repo, ...args), {
    env: { ...gitEnv(), GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  });
}

function git(repo, ...args) {
  const result = runGit(repo, ...args);
  if (result.exitCode !== 0 || result.signalCode) throw Error(`git ${args[0]} failed: ${result.stderr.toString().trim()}`);
  return new TextDecoder('utf-8', { fatal: true }).decode(result.stdout);
}

const statFlags = ['--numstat', '-z', '-M', '--no-relative', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none'];
const lockfiles = ['bun.lock', 'bun.lockb', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'];
const lockfile = path => lockfiles.includes(path.split('/').at(-1));
const conventional = /^(feat|fix|chore|docs|test|refactor|perf|ci|build|style|revert)(\([^)]+\))?!?: .+/;

// Git log prefixes each group of numstat rows with a NUL-delimited SHA and message.
function* stats(output, history = false) {
  const records = output.split('\0');
  if (records.pop() !== '') throw Error('incomplete Git numstat output');
  let i = 0;
  while (i < records.length) {
    const row = records[i++];
    const counts = /^\n?(\d+|-)\t(\d+|-)\t/.exec(row);
    if (!counts) {
      if (!history || !/^[a-f\d]{40,64}$/.test(row) || i === records.length) throw Error('invalid Git numstat output');
      yield { sha: row, message: records[i++] };
      continue;
    }
    // A rename counts as one file but both endpoints need policy checks.
    const path = row.slice(counts[0].length);
    const paths = path ? [path] : [records[i++], records[i++]];
    if (!paths.every(Boolean)) throw Error('incomplete Git rename');
    const lines = counts[1] === '-' ? 0 : Number(counts[1]) + Number(counts[2]);
    yield { paths, lines };
  }
}

function messageProblems(message) {
  const [subject, ...body] = message.split(/\r?\n/);
  const problems = [];
  if (!conventional.test(subject)) problems.push('non-conventional subject');
  if ([...subject].length > 72) problems.push('subject exceeds 72 characters');
  for (const [i, line] of body.entries()) {
    if ([...line].length > 72 && !/https?:\/\/\S+/i.test(line)) problems.push(`line ${i + 2} exceeds 72 characters`);
  }
  return problems;
}

function commitHygiene(repo, range, changedLines, allowLarge) {
  const history = git(repo, 'log', '--no-merges', '--no-show-signature', '--no-notes', '--format=%H%x00%B',
    ...statFlags, range, '--');
  const commits = [], invalidMessages = [], multiFileCommits = [], largeCommits = [];
  for (const record of stats(history, true)) {
    if (record.sha) {
      const problems = messageProblems(record.message);
      if (problems.length) invalidMessages.push({ sha: record.sha, problems });
      commits.push({ sha: record.sha, fileCount: 0, lines: 0 });
    } else {
      const commit = commits.at(-1);
      commit.fileCount++;
      commit.lines += record.lines;
    }
  }
  for (const { sha, fileCount, lines } of commits) {
    if (fileCount > 1) multiFileCommits.push({ sha, fileCount });
    if (lines > 200) largeCommits.push({ sha, changedLines: lines });
  }
  const commitCount = commits.length;
  const oversized = commitCount > MAX_COMMITS || changedLines > MAX_CHANGED_LINES;
  const failed = invalidMessages.length || multiFileCommits.length || (oversized && !allowLarge);
  return fact(failed ? 'fail' : 'pass', {
    commitCount, changedLines, invalidMessages, multiFileCommits, largeCommits, allowLarge,
    ...(oversized && { reason: 'architectural-step-back', maxCommits: MAX_COMMITS, maxChangedLines: MAX_CHANGED_LINES }),
  });
}

function compareHistory(repo, mergeBase, head, allowLarge) {
  const paths = new Set();
  let changedLines = 0;
  for (const file of stats(git(repo, 'diff', ...statFlags, mergeBase, head, '--'))) {
    for (const path of file.paths) paths.add(path);
    if (!file.paths.every(lockfile)) changedLines += file.lines;
  }
  const hygiene = commitHygiene(repo, `${mergeBase}..${head}`, changedLines, allowLarge);
  return { paths: [...paths].sort(), hygiene };
}

function reviewedPatch(repo, { base, head, mergeBase }, oldBase) {
  if (oldBase?.length !== head.length || !/^[a-f\d]+$/.test(oldBase)) return null;
  try {
    if (git(repo, 'cat-file', '-t', oldBase).trim() !== 'commit') return null;
    // Only a base the new base contains (a merged parent) can carry its review forward.
    if (oldBase === base || runGit(repo, 'merge-base', '--is-ancestor', oldBase, base).exitCode !== 0) return null;
    const reviewed = packetScope(repo, oldBase, head);
    if (!('digest' in reviewed)) return null;
    const raw = from => git(repo, 'diff', '--raw', '--no-abbrev', '-z', '--no-renames',
      '--no-relative', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', from, head, '--');
    const identical = reviewed.mergeBase === mergeBase || raw(reviewed.mergeBase) === raw(mergeBase);
    return { digest: reviewed.digest, identical };
  } catch {
    // Missing historical objects cannot establish patch equivalence.
    return null;
  }
}

function parseObject(bytes, file) {
  const value = JSON.parse(bytes);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error(`expected JSON object in ${file}`);
  return value;
}

function readObject(file) {
  const input = decodeUtf8(readFileSync(file));
  if (input === null) throw Error(`expected valid UTF-8 without BOM in ${file}`);
  return parseObject(input, file);
}

function baseStops(repo, base) {
  if (!git(repo, 'ls-tree', '-z', '--name-only', base, '--', policyPath)) return { stops: [] };
  const blob = `${base}:${policyPath}`;
  return parseObject(git(repo, 'show', blob), blob);
}

export function main(argv) {
  try {
    if (argv.join(' ') === '--help' || argv.join(' ') === 'facts --help') {
      console.log(help);
      return 0;
    }
    const args = options(argv);
    const repo = git(args['--repo'], 'rev-parse', '--show-toplevel').replace(/\n$/, '');
    const resolve = ref => git(repo, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
    const base = resolve(args['--base']), head = resolve(args['--head']);
    const merge = runGit(repo, 'merge-base', base, head);
    const mergeBase = merge.exitCode === 0 && !merge.signalCode ? merge.stdout.toString().trim() : null;
    const comparisonError = mergeBase ? '' : merge.stderr.toString().trim() || 'no common ancestor';
    const comparison = mergeBase ? compareHistory(repo, mergeBase, head, !!args['--allow-large']) : { paths: [] };
    const override = args['--stops'];
    const { stops, excludeStops = [], allowPolicyMerge } = override ? readObject(override) : baseStops(repo, base);
    for (const [name, patterns] of Object.entries({ stops, excludeStops })) {
      if (!Array.isArray(patterns) || !patterns.every(pattern => typeof pattern === 'string' && pattern.trim())) {
        throw Error(`${name} must be an array of non-empty glob strings`);
      }
    }
    const pr = args['--pr-file'] ? readObject(args['--pr-file']) : null;
    const evidence = args['--evidence'] ? readObject(args['--evidence']) : undefined;
    const scope = pr || evidence ? packetScope(repo, base, head) : undefined;
    const facts = evaluatePrGate({ ...comparison, repo, scope, evidence, base, head, stops, excludeStops, pr, comparisonError,
      allowPolicyMerge: !override && allowPolicyMerge,
      security: args['--security'], afterCouncil: args['--after-council'], effect: args['--effect'],
      ready: args['--ready'], waiver: args['--waiver'] });
    console.log(JSON.stringify({ base, head, mergeBase, ...facts }, null, args['--json'] ? 0 : 2));
    return facts.summary.fail || facts.summary.unknown ? 2 : 0;
  } catch (error) {
    console.error(`pr-gate: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
