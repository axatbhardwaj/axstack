import { isDeepStrictEqual } from 'node:util';
import { verifyCouncilRecord } from './council-record.mjs';
import { readPriorReleaseHistory, readPriorReviewHistory } from './council-t3.mjs';
import { instantOf } from './lib/instant.mjs';
import { DRIVERS, LABS, freshTtlFor, normalizeWindow, pacePoolViews, poolBasis } from './quota-pace.mjs';
import { REVIEWER_MODELS, labOf, modelSpec, pick } from './quota-pick.mjs';
import { reviewBudget } from './review-budget.mjs';
import { approved, releasePacket } from './release-review.mjs';

const OPERATIONS = ['reviewer', 'launch', 'named-launch', 'standard-race', 'budget-race'];
const LOCATION = ['parentThreadId', 'projectId', 'environmentId', 'worktreePath'];
const TERMINAL = ['completed', 'failed', 'interrupted', 'cancelled', 'rolled_back'];
const LANES = ['fast', 'normal', 'sensitive'];
const REVIEW_MODELS_BY_LAB = { claude: 'opus', openai: 'astra', google: 'neon' };
const HISTORICAL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_KEYS = ['effort', 'reasoningEffort', 'thought_level'];
const ID = /^[A-Za-z0-9](?:[A-Za-z0-9._~:-]|%[0-9A-Fa-f]{2})*$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DIGEST = /^[0-9a-f]{64}$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.isWellFormed() && value.trim() !== '';
const id = value => typeof value === 'string' && value.length <= 2048 && ID.test(value);
const hash = (pattern, value) => typeof value === 'string' && pattern.test(value);
const arrayOf = (value, check) => Array.isArray(value) && [...value].every(check);
const empty = value => Array.isArray(value) && value.length === 0;
const sameLocation = (left, right) => LOCATION.every(field => left?.[field] === right?.[field]);
const hasLocation = value => LOCATION.slice(0, 3).every(field => id(value?.[field]))
  && text(value?.worktreePath) && value.worktreePath.startsWith('/');
const labList = (value, minimum = 0) => arrayOf(value, lab => LABS.includes(lab))
  && value.length >= minimum && new Set(value).size === value.length;
const strictest = lanes => LANES[Math.max(...lanes.map(lane => LANES.indexOf(lane)))];
const runIdOf = (threadId, ordinal) => `run:thread:${encodeURIComponent(threadId)}:ordinal:${ordinal}`;
const held = (...errors) => ({ action: 'held', authority: false, errors });

function time(value) {
  if (Number.isSafeInteger(value) && value >= 0) return value;
  const parsed = typeof value === 'string' && UTC_TIME.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
}

function validTarget(target) {
  return hash(SHA, target?.base) && hash(SHA, target.head) && target.base.length === target.head.length
    && hash(DIGEST, target.digest);
}

function validReleaseInvocation(invocation) {
  const { operation, requestedAt, selection, target, writerLabs, excludeLabs } = invocation;
  const packet = releasePacket(target);
  const { lab, target: binding, reduced, onlyLab, launch, task, model } = selection ?? {};
  const spec = LABS.includes(lab) ? modelSpec(REVIEW_MODELS_BY_LAB[lab]) : null;
  return packet && spec && sameLocation(target, invocation.location) && time(requestedAt) >= target.notBefore
    && time(requestedAt) < target.notAfter
    && sameAuthors(packet, writerLabs) && !writerLabs.includes(lab) && !excludeLabs.includes(lab)
    && typeof reduced === 'boolean' && (onlyLab === undefined || onlyLab === lab)
    && id(binding?.providerInstanceId) && binding.model === spec.model
    && isDeepStrictEqual(binding.options, { [spec.option]: 'high' })
    && (operation === 'reviewer' ? launch === undefined && task === undefined
      : ['launch', 'named-launch'].includes(operation) && launch === 'subagent' && text(task))
    && (operation === 'named-launch' ? model === binding.model : model === undefined);
}

const sameAuthors = (packet, labs) => packet.authors.length === labs.length && packet.authors.every(lab => labs.includes(lab));
const retainsWriters = (earlier, later) => earlier.every(writer => later.some(row => isDeepStrictEqual(writer, row)));

function validInvocation(invocation) {
  return object(invocation) && OPERATIONS.includes(invocation.operation)
    && ['own', 'peer', 'release'].includes(invocation.purpose)
    && id(invocation.requestId) && text(invocation.workId) && hasLocation(invocation.location)
    && labList(invocation.writerLabs, invocation.purpose === 'peer' ? 0 : 1)
    && labList(invocation.excludeLabs) && typeof invocation.security === 'boolean'
    && invocation.afterCouncil === true && Number.isSafeInteger(invocation.round)
    && invocation.round > reviewBudget(invocation.security).maxRounds && Number.isFinite(time(invocation.requestedAt))
    && (invocation.operation !== 'named-launch' || text(invocation.selection?.model))
    && (invocation.purpose === 'release' ? validReleaseInvocation(invocation) : validTarget(invocation.target));
}

// Intervals come from the owner's complete review stream across coordinator assignments.
// A transfer must identify the external T3 handoff. A different parent alone proves nothing.
function validCustody(custody, invocation) {
  if (!arrayOf(custody, entry => hasLocation(entry) && time(entry.from) < time(entry.through))
    || !custody.length) return false;
  const current = custody.at(-1);
  const requestedAt = time(invocation.requestedAt);
  if (!sameLocation(current, invocation.location)
    || !(time(current.from) <= requestedAt && requestedAt <= time(current.through))) return false;
  return custody.every((entry, index) => !index || (
    text(entry.transferRef) && time(custody[index - 1].through) === time(entry.from)
    && !sameLocation(custody[index - 1], entry)
  ));
}

function inCustody(custody, location, from, through) {
  return custody.some(entry => sameLocation(entry, location)
    && time(entry.from) <= from && from < time(entry.through) && through <= time(entry.through));
}

function addIdentities(history, ...identities) {
  for (const identity of identities) {
    if (!id(identity) || history.identities.has(identity)) return false;
    history.identities.add(identity);
  }
  return true;
}

function terminalRun(run, threadId, index, effort, attempt, earliest, latest) {
  if (!object(run) || run.runId !== runIdOf(threadId, index + 1)
    || !TERMINAL.includes(run.status) || run.providerInstanceId !== attempt.providerInstanceId
    || run.model !== attempt.model || !optionMap(run.options) || !isDeepStrictEqual(run.options, attempt.options)) return false;
  const requested = time(run.requestedAt);
  const completed = time(run.completedAt);
  if (!(earliest <= requested && requested <= completed && completed <= latest)) return false;
  if (run.startedAt === null) return run.status !== 'completed' && run.executedModel === null;
  return requested <= time(run.startedAt) && time(run.startedAt) <= completed
    && [attempt.model, `${attempt.model}-${effort}`].includes(run.executedModel);
}

const initialEnd = attempt => time(attempt.threadId === null ? attempt.endedAt : attempt.runs[0]?.completedAt);

function readbackMatches(observed, attempt, latest) {
  return observed.status === 'pass' && observed.runCount === attempt.runs.length
    && time(attempt.launchedAt) <= time(observed.createdAt)
    && time(attempt.runs[0].requestedAt) >= time(observed.createdAt)
    && time(latest.completedAt) <= time(observed.settledAt ?? observed.updatedAt);
}

const resolved = (resolution, since, through) => text(resolution?.sourceRef)
  && time(since) <= time(resolution.at) && time(resolution.at) <= through;

const replyFor = (replies, run) => replies.findLast(reply => reply.runId === run?.runId);
const verdictOf = (run, reply) => run?.status === 'completed' && reply?.kind === 'verdict' ? reply : null;

function checkReleaseReadback(attempt, round, latest, history, eligible) {
  const observed = readPriorReleaseHistory({ ...attempt, status: latest.status, runId: latest.runId }, { location: attempt });
  if (!readbackMatches(observed, attempt, latest)) return 'direct T3 prior release differs from reconciled history';
  const last = observed.replies.at(-1);
  const currentApproval = eligible && latest.status === 'completed' && attempt.runs.length === 1 && !observed.invalidatedByFollowUp
    && time(latest.completedAt) < round.target.notAfter && isDeepStrictEqual(round.target, history.release) && approved(last?.text);
  if (!currentApproval && !resolved(attempt.resolution, attempt.endedAt, history.invokedAt))
    return 'prior release attempt lacks a sourced disposition';
  const runs = new Map(attempt.runs.map(run => [run.runId, run]));
  if (observed.replies.some((reply, index) => !(currentApproval && reply === last)
    && !resolved(attempt.replies[index].resolution, runs.get(reply.runId)?.completedAt, history.invokedAt)))
    return 'prior release reply lacks a sourced disposition';
  return { lane: attempt.dispatchedLane };
}

function checkReviewReadback(attempt, round, latest, invokedAt, eligible, close) {
  const { threadId, parentThreadId, projectId, providerInstanceId, model, role, request, markerReplies } = attempt;
  const observed = readPriorReviewHistory({
    threadId, parentThreadId, projectId, providerInstanceId, model, role, request, markerReplies,
    followUpRequests: attempt.followUpRequests,
    status: latest.status, runId: latest.runId, target: round.target,
  }, { location: attempt });
  if (!readbackMatches(observed, attempt, latest)) return 'direct T3 prior review differs from reconciled history';

  const current = verdictOf(latest, observed.replies.at(-1));
  const timelyFinal = eligible && current && time(latest.completedAt) <= close;
  const inRound = attempt.runs.findLast(run => time(run.completedAt) <= close);
  if (attempt.formalReview !== null || timelyFinal) {
    if (!current || !object(attempt.formalReview)
      || attempt.formalReview.verdict !== current.verdict || attempt.formalReview.lane !== current.lane)
      return 'prior review verdict or lane differs from direct T3 readback';
  }
  if (!(eligible && verdictOf(inRound, replyFor(observed.replies, inRound))) && !text(attempt.noReviewRef))
    return 'prior review has no matching formal verdict or no-verdict disposition';

  const lanes = [attempt.dispatchedLane];
  const runs = new Map(attempt.runs.map(run => [run.runId, run]));
  let markerIndex = 0;
  for (const reply of observed.replies) {
    if (reply.lane !== undefined) lanes.push(reply.lane);
    if (reply.kind === 'absent') continue;
    const { resolution } = markerReplies[markerIndex++];
    if (timelyFinal && reply === current && reply.verdict === 'APPROVE') continue;
    if (!resolved(resolution, runs.get(reply.runId)?.completedAt, invokedAt))
      return 'prior review reply lacks a sourced resolution';
  }
  return { lane: strictest(lanes), eligible, replies: observed.replies };
}

function optionMap(options) {
  return object(options) && [Object.prototype, null].includes(Object.getPrototypeOf(options))
    && Reflect.ownKeys(options).every(key => {
      const { enumerable, value } = Object.getOwnPropertyDescriptor(options, key);
      return enumerable && text(key) && (text(value) || typeof value === 'boolean');
    });
}

function checkAttempt(attempt, round, earliest, latest, history, packet) {
  const replies = packet ? attempt?.replies : attempt?.markerReplies;
  if (!hasLocation(attempt) || !addIdentities(history, attempt.taskId)
    || !id(attempt.model) || LABS.includes(attempt.model) || !id(attempt.providerInstanceId)
    || !Array.isArray(attempt.runs) || !Array.isArray(replies)
    || !LANES.includes(attempt.dispatchedLane) || !text(attempt.request)) return 'invalid or repeated prior review attempt';
  const lab = labOf(attempt.model);
  const effortKey = modelSpec(REVIEW_MODELS_BY_LAB[lab]).option;
  const effort = attempt.options?.[effortKey];
  const eligible = REVIEWER_MODELS.includes(attempt.model) && effort === 'high';
  const launchedAt = time(attempt.launchedAt);
  const endedAt = time(attempt.endedAt);
  const firstEnd = initialEnd(attempt);
  const claimedStandIn = history.purpose === 'peer' && round.standIn?.taskId === attempt.taskId;
  if ((round.writerLabs.includes(lab) && !claimedStandIn) || round.excludeLabs.includes(lab) || attempt.lab !== lab
    || attempt.role !== 'review' || attempt.purpose !== history.purpose
    || !optionMap(attempt.options) || !Object.hasOwn(attempt.options, effortKey) || !HISTORICAL_EFFORTS.includes(effort)
    || EFFORT_KEYS.some(key => key !== effortKey && Object.hasOwn(attempt.options, key))
    || !(earliest <= launchedAt && launchedAt <= firstEnd && firstEnd <= latest
      && firstEnd <= endedAt && endedAt <= history.invokedAt)
    || !inCustody(history.custody, attempt, launchedAt, endedAt)) return 'prior review binding or timing differs';
  if (packet && (!sameLocation(round.target, attempt) || attempt.request !== packet.request || attempt.formalReview != null
    || !(round.target.notBefore <= launchedAt && launchedAt < round.target.notAfter)))
    return 'prior release request or launch window differs from the frozen candidate';
  if (attempt.threadId === null) {
    const { followUpRequests = [] } = attempt;
    const disposed = packet ? resolved(attempt.resolution, endedAt, history.invokedAt)
      : attempt.formalReview === null && text(attempt.noReviewRef);
    return empty(attempt.runs) && empty(replies) && empty(followUpRequests) && disposed
      ? { lane: attempt.dispatchedLane, eligible, replies: [] } : 'unreconciled prior launch without a T3 thread';
  }
  if (!addIdentities(history, attempt.threadId) || !attempt.runs.length)
    return 'missing or repeated prior review thread';
  let previous = launchedAt;
  for (const [index, run] of attempt.runs.entries()) {
    if (!terminalRun(run, attempt.threadId, index, effort, attempt, previous, endedAt)
      || !addIdentities(history, run.runId))
      return 'incomplete or misordered prior review runs';
    previous = time(run.completedAt);
  }
  const final = attempt.runs.at(-1);
  return packet ? checkReleaseReadback(attempt, round, final, history, eligible)
    : checkReviewReadback(attempt, round, final, history.invokedAt, eligible, latest);
}

function validStandInTrigger(trigger, refused, replacementTime) {
  if (!['refusal', 'flag'].includes(trigger?.kind) || !text(trigger.sourceRef) || !text(trigger.evidence)
    || trigger.sourceRef === refused.noReviewRef
    || refused.markerReplies.some(reply => reply.resolution?.sourceRef === trigger.sourceRef)
    || !(initialEnd(refused) <= replacementTime)) return false;
  const run = refused.runs.find(run => run.runId === trigger.runId);
  const since = refused.threadId === null && trigger.runId === null ? refused.launchedAt : run?.requestedAt;
  return time(since) <= time(trigger.at) && time(trigger.at) <= replacementTime;
}

function hasPartnerSecurityProof(checks, run, close) {
  if (run?.status !== 'completed' || !(time(run.completedAt) <= close)) return false;
  return Array.isArray(checks) && checks.length > 0 && [...checks].every(check => {
    if (!text(check?.check) || !text(check.result) || !text(check.sourceRef)) return false;
    return check.runId === run.runId && time(run.startedAt) <= time(check.at) && time(check.at) <= time(run.completedAt);
  });
}

function reviewerAt({ attempt, replies }, at) {
  if (time(attempt.launchedAt) > at) return null;
  const run = attempt.runs.findLast(run => time(run.requestedAt) <= at);
  if (run ? time(run.completedAt) > at : initialEnd(attempt) > at) return 'active';
  const reply = replyFor(replies, run);
  // A later follow-up can mask an earlier verdict in the direct readback.
  if (reply?.kind === 'malformed' && attempt.followUpRequests?.some(({ runId }) =>
    attempt.runs.some(run => run.runId === runId && time(run.requestedAt) > at))) return 'uncertain';
  return verdictOf(run, reply)?.verdict ?? null;
}

const substantiveVerdict = verdict => ['APPROVE', 'REQUEST_CHANGES'].includes(verdict);

// The owner verifies the actual provider event and security tool evidence in
// T3. The projection must bind them to this round's observed attempts.
function validPeerStandIn(round, checked, purpose, close) {
  const { standIn } = round;
  if (purpose !== 'peer' || !object(standIn)) return false;
  const substituteCheck = checked.get(standIn.taskId);
  const substitute = substituteCheck?.attempt;
  const partnerCheck = checked.get(standIn.partnerTaskId);
  const refusalCheck = checked.get(standIn.trigger?.taskId);
  const partner = partnerCheck?.attempt;
  const refused = refusalCheck?.attempt;
  if (!substitute?.threadId || !partner?.threadId || !refused || !round.writerLabs.includes(substitute.lab)
    || !substituteCheck.eligible || !partnerCheck.eligible || !refusalCheck.eligible
    || partner.request !== substitute.request || refused.request !== substitute.request) return false;

  const replacementTime = time(substitute.launchedAt);
  const partnerRun = partner.runs.findLast(run => time(run.requestedAt) <= replacementTime);
  const partnerVerdict = verdictOf(partnerRun, replyFor(partnerCheck.replies, partnerRun))?.verdict;
  const refusal = reviewerAt(refusalCheck, replacementTime);
  const otherAvailable = [...checked.values()].some(check => {
    if (!check.eligible || check.attempt === refused || check.attempt.lab !== refused.lab) return false;
    const state = reviewerAt(check, replacementTime);
    return ['active', 'uncertain'].includes(state) || substantiveVerdict(state);
  });
  const outside = LABS.filter(lab => !round.writerLabs.includes(lab) && !round.excludeLabs.includes(lab));
  return partner.lab !== refused.lab && outside.includes(partner.lab) && outside.includes(refused.lab)
    && outside.every(lab => lab === partner.lab || lab === refused.lab)
    && !otherAvailable && !['active', 'uncertain', 'APPROVE'].includes(refusal)
    && substantiveVerdict(partnerVerdict)
    && validStandInTrigger(standIn.trigger, refused, replacementTime)
    && hasPartnerSecurityProof(standIn.securityChecks, partnerRun, close);
}

function checkHistory(owner, invocation, councilOpen, councilClosed) {
  const release = invocation.purpose === 'release' ? invocation.target : null;
  const history = { custody: owner.custody, invokedAt: time(invocation.requestedAt), purpose: invocation.purpose,
    identities: new Set([invocation.requestId]), release };
  const { recoveryRound } = owner.council;
  if (!validCustody(owner.custody, invocation) || !Array.isArray(owner.rounds)
    || owner.rounds.length !== invocation.round - 1) return 'complete cumulative T3 review history is required';
  if (release && !empty(owner.unresolvedObjections)) return 'cumulative release or PR objections remain unverified';
  const releaseRequests = new Map(release ? [[release.reviewId, releasePacket(release).request]] : []);
  let writers = [];
  let previous = time(owner.custody[0].from);
  for (const [index, round] of owner.rounds.entries()) {
    const packet = release ? releasePacket(round?.target) : null;
    if (round?.round !== index + 1 || (release ? !packet : !validTarget(round.target))
      || !labList(round.writerLabs, invocation.purpose === 'peer' ? 0 : 1) || !labList(round.excludeLabs)
      || !round.writerLabs.every(lab => invocation.writerLabs.includes(lab))
      || !LANES.includes(round.lane) || !Array.isArray(round.attempts) || !round.attempts.length)
      return 'missing, unrelated or malformed prior review round';
    if (packet) {
      const { target } = round;
      if (!sameAuthors(packet, round.writerLabs) || target.source.repo !== release.source.repo
        || !retainsWriters(writers, target.writerHistory)
        || (releaseRequests.has(target.reviewId) && releaseRequests.get(target.reviewId) !== packet.request))
        return 'prior release candidate identity or cumulative writers differ';
      writers = target.writerHistory;
      releaseRequests.set(target.reviewId, packet.request);
    }
    const beforeCouncil = round.round < recoveryRound;
    const earliest = beforeCouncil ? previous : Math.max(previous, councilClosed);
    const nextLaunch = index + 1 < owner.rounds.length ? time(owner.rounds[index + 1]?.attempts?.[0]?.launchedAt) : Infinity;
    const latest = Math.min(beforeCouncil ? councilOpen : history.invokedAt, nextLaunch);
    const checked = new Map();
    let lane = round.lane;
    let lastLaunch = earliest;
    for (const attempt of round.attempts) {
      const observed = checkAttempt(attempt, round, lastLaunch, latest, history, packet);
      if (typeof observed === 'string') return observed;
      lastLaunch = time(attempt.launchedAt);
      checked.set(attempt.taskId, { ...observed, attempt });
      lane = strictest([lane, observed.lane]);
    }
    if (!release && !round.attempts.some(attempt => attempt.threadId !== null)) return 'prior review round lacks a launched review';
    if (lane === 'sensitive' && !invocation.security) return 'current invocation cannot downgrade a sensitive review history';
    if (round.standIn != null && !validPeerStandIn(round, checked, invocation.purpose, latest))
      return 'historical peer stand-in lacks a verified refusal, eligible pair or independent security work';
    previous = round.attempts.reduce((end, attempt) => Math.max(end, initialEnd(attempt)), earliest);
  }
  if (release && !retainsWriters(writers, release.writerHistory)) return 'current release is missing cumulative writers';
  return history;
}

function validHolds(holds) {
  return object(holds) && [Object.prototype, null].includes(Object.getPrototypeOf(holds))
    && Object.entries(holds).every(([lab, until]) =>
      LABS.includes(lab) && instantOf(until) !== null && Number.isFinite(Date.parse(until)));
}

function fullFamilyDeadline(lab, accounts, { now, inventory, workBlocked }) {
  const { driver, healthy, oldestCheckedAt } = poolBasis(lab, accounts, { now, inventory });
  if (!healthy.some(({ account, paced }) => paced.workViable && !workBlocked.has(account.id))) return NaN;
  let deadline = time(oldestCheckedAt) + freshTtlFor(driver);
  for (const { account } of healthy) {
    for (const window of account.usageLimits.windows) {
      const { kind, resetsAt } = window;
      if (resetsAt == null || (kind !== 'weekly' && kind !== 'session')) continue;
      // Only Fable and Opus scoped weekly windows affect the recovery picker.
      if (kind === 'weekly' && normalizeWindow(window).id === 'seven_day_other') continue;
      if (instantOf(resetsAt) === null) return NaN;
      const reset = Date.parse(resetsAt);
      if (!Number.isFinite(reset)) return NaN;
      // An already elapsed reset is untimed in the full-panel replay.
      if (reset > now) deadline = Math.min(deadline, reset);
    }
  }
  return deadline;
}

function samePanel(left, right) {
  return isDeepStrictEqual(left.roster.labs, right.roster.labs)
    && isDeepStrictEqual(left.proposals, right.proposals)
    && isDeepStrictEqual(left.judges, right.judges);
}

function replayStage(stage) {
  const now = time(stage?.checkedAt);
  const validUntil = time(stage?.validUntil);
  if (!(now < validUntil) || !object(stage.settings) || !Array.isArray(stage.catalogs)
    || !object(stage.inventory) || !validHolds(stage.holds) || !arrayOf(stage.accounts, account =>
      object(account) && Object.values(DRIVERS).includes(account.driver) && text(account.id)
      && arrayOf(account.usageLimits?.windows, object))) return null;

  const g = stage.g;
  const effective = g?.workPools ?? g?.pools;
  const evidence = object(g) && Object.getOwnPropertyDescriptor(g, 'familyEvidence');
  if (!object(effective) || evidence?.enumerable !== false || !object(evidence.value)
    || !validHolds(g.holds) || !isDeepStrictEqual(stage.holds, g.holds)) return null;

  const pools = {};
  const familyEvidence = {};
  for (const lab of LABS) {
    const driver = DRIVERS[lab];
    const accounts = stage.accounts.filter(account => account.driver === driver);
    const blocked = stage.workBlocked?.[driver] ?? [];
    if (stage.inventory[driver]?.ok !== true || !arrayOf(blocked, text)) return null;
    const replayOptions = {
      now, inventory: stage.inventory, holdUntil: stage.holds[lab],
      workBlocked: new Set(blocked),
    };
    const view = pacePoolViews(lab, accounts, replayOptions);
    const window = view.familyEvidence;
    if (!Object.hasOwn(evidence.value, lab)) return null;
    const recorded = evidence.value[lab];
    if (recorded !== null && !isDeepStrictEqual(window, recorded)) return null;
    let deadline = window === null ? Infinity : time(window.validUntil);
    // Missing reduction evidence can only be an explicit null on a full panel.
    // Keep the raw deadline and independently bound the original launch window.
    if (recorded === null) deadline = Math.min(deadline, fullFamilyDeadline(lab, accounts, replayOptions));
    if (!(validUntil <= deadline)) return null;
    pools[lab] = view.workPool;
    familyEvidence[lab] = window;
  }

  const options = { role: 'axstack-council', phase: 'recovery', budget: false, newWork: true,
    now, settings: stage.settings, catalogs: stage.catalogs };
  const numerical = pick({ ...options, pools, familyEvidence });
  // Keep the original pools so cache and model-specific vetoes remain attached to their identities.
  const result = pick({ ...options, pools: effective, familyEvidence: evidence.value });
  if (numerical.action !== 'pick' || result.action !== 'pick' || !samePanel(numerical, result)) return null;
  if (result.roster.omittedLab !== null && LABS.some(lab => familyEvidence[lab] === null || evidence.value[lab] === null))
    return null;
  return { now, validUntil, result };
}

function derivePlan(council, history, start, end) {
  if (!inCustody(history.custody, council.location, start, end)
    || !hasLocation(council.location) || !text(council.work) || !text(council.brief)
    || !hash(SHA, council.baseRef) || !council.brief.includes(council.baseRef)
    || !arrayOf(council.activity?.attempts, object)) return null;
  const proposals = replayStage(council.proposals);
  const judges = replayStage(council.judges);
  const proposalEnd = Math.max(...council.activity.attempts.filter(attempt => attempt.kind === 'proposal')
    .map(attempt => time(attempt.completedAt)));
  if (!proposals || !judges || !(proposals.now <= proposalEnd && proposalEnd <= judges.now)
    || !samePanel(proposals.result, judges.result)
    || !council.activity.attempts.every(attempt => {
      const stage = attempt.kind === 'proposal' ? proposals : judges;
      const requested = time(attempt.requestedAt);
      return stage.now <= requested && requested < stage.validUntil
        && addIdentities(history, attempt.taskId, attempt.threadId, attempt.runId);
    })) return null;

  const cohort = proposals.result.roster.omittedLab === null ? undefined : {
    proposals: { checkedAt: proposals.now, validUntil: proposals.validUntil },
    judges: { checkedAt: judges.now, validUntil: judges.validUntil },
  };
  return { ...council.location, phase: 'recovery', budget: false, work: council.work, brief: council.brief,
    judgeRequest: council.judgeRequest, proposalRole: 'design', notBefore: start, notAfter: end, cohort,
    proposals: proposals.result.proposals, judges: judges.result.judges };
}

/**
 * Check recovery evidence for a real, over-cap review invocation. The consumer
 * captures its actual arguments in invocation, including any selection fields.
 * Only record comes from the evidence submitter. The owner-side reconcile
 * callback independently obtains the exact invocation, complete prior review
 * stream and original Council launch facts, including the original gather
 * result (`g`) for each stage without copying its pools. It must page T3 activity across
 * coordinators and all children, check attempts, transfer and work continuity,
 * reconcile actual effects, catalog/capability rereads, quotas and dissent, and
 * reject missing sources. For a historical peer stand-in, the owner also checks
 * the separate refusal or flag and the partner's check-specific security work.
 * The callback must never be constructed from the submitted file, a digest, or
 * a self-attestation. Direct readers cross-check all prior requests and marker
 * replies and all Council seats. Verification conveys no action authority.
 */
export async function verifyReviewRecovery(invocation, record, reconcile) {
  if (!validInvocation(invocation) || !object(record) || typeof reconcile !== 'function')
    return held('recovery requires an actual later review and independent owner reconciliation');
  try {
    const expected = structuredClone(invocation);
    const candidate = structuredClone(record);
    const owner = await reconcile(structuredClone(expected));
    if (!isDeepStrictEqual(owner?.invocation, expected) || !object(owner.council))
      return held('owner reconciliation does not bind this review invocation');
    const { council } = owner;
    const start = time(council.notBefore);
    const end = time(council.notAfter);
    if (!Number.isSafeInteger(council.recoveryRound)
      || !(reviewBudget(expected.security).maxRounds < council.recoveryRound && council.recoveryRound <= expected.round)
      || !(start < end && end <= time(expected.requestedAt)) || council.workId !== expected.workId
      || council.purpose !== expected.purpose || council.security !== expected.security)
      return held('recovery Council is unrelated, premature or out of order');
    const history = checkHistory(owner, expected, start, end);
    if (typeof history === 'string') return held(history);
    const plan = derivePlan(council, history, start, end);
    if (!plan) return held('Council launch eligibility, roster or custody could not be reproduced');
    const result = verifyCouncilRecord(candidate, plan, council.activity);
    return result.action === 'verified' ? { action: 'verified', authority: false, errors: [] } : held(...result.errors);
  } catch {
    return held('recovery evidence or its independent source could not be verified');
  }
}
