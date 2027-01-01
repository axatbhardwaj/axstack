import { isDeepStrictEqual } from 'node:util';
import { verifyCouncilRecord } from './council-record.mjs';
import { readPriorReview } from './council-t3.mjs';
import { DRIVERS, LABS, pacePoolViews } from './quota-pace.mjs';
import { REVIEWER_MODELS, labOf, modelSpec, pick } from './quota-pick.mjs';
import { reviewBudget } from './review-budget.mjs';

const OPERATIONS = ['reviewer', 'launch', 'named-launch', 'standard-race', 'budget-race'];
const LOCATION = ['parentThreadId', 'projectId', 'environmentId', 'worktreePath'];
const TERMINAL = ['completed', 'failed', 'interrupted', 'cancelled', 'rolled_back'];
const LANES = ['fast', 'normal', 'sensitive'];
const REVIEW_MODELS_BY_LAB = { claude: 'opus', openai: 'astra', google: 'neon' };
const ID = /^[A-Za-z0-9](?:[A-Za-z0-9._~:-]|%[0-9A-Fa-f]{2})*$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DIGEST = /^[0-9a-f]{64}$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.isWellFormed() && value.trim() !== '';
const id = value => typeof value === 'string' && value.length <= 2048 && ID.test(value);
const hash = (pattern, value) => typeof value === 'string' && pattern.test(value);
const arrayOf = (value, check) => Array.isArray(value) && [...value].every(check);
const sameLocation = (left, right) => LOCATION.every(field => left?.[field] === right?.[field]);
const hasLocation = value => LOCATION.slice(0, 3).every(field => id(value?.[field]))
  && text(value?.worktreePath) && value.worktreePath.startsWith('/');
const labList = (value, minimum = 0) => arrayOf(value, lab => LABS.includes(lab))
  && value.length >= minimum && new Set(value).size === value.length;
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

function validInvocation(invocation) {
  return object(invocation) && OPERATIONS.includes(invocation.operation)
    && ['own', 'peer'].includes(invocation.purpose)
    && id(invocation.requestId) && text(invocation.workId) && hasLocation(invocation.location)
    && validTarget(invocation.target) && labList(invocation.writerLabs, invocation.purpose === 'own' ? 1 : 0)
    && labList(invocation.excludeLabs) && typeof invocation.security === 'boolean'
    && invocation.afterCouncil === true && Number.isSafeInteger(invocation.round)
    && invocation.round > reviewBudget(invocation.security).maxRounds && Number.isFinite(time(invocation.requestedAt))
    && (invocation.operation !== 'named-launch' || text(invocation.selection?.model));
}

// Intervals come from the owner's complete review stream across coordinator assignments.
// A transfer must identify the external T3 handoff. A different parent alone proves nothing.
function validCustody(custody, invocation) {
  if (!arrayOf(custody, entry => hasLocation(entry) && time(entry.from) < time(entry.through))
    || !custody.length || !sameLocation(custody.at(-1), invocation.location)
    || !(time(custody.at(-1).through) >= time(invocation.requestedAt))) return false;
  return custody.every((entry, index) => !index || (
    text(entry.transferRef) && time(custody[index - 1].through) === time(entry.from)
    && !sameLocation(custody[index - 1], entry)
  ));
}

function inCustody(custody, location, from, through) {
  return custody.some(entry => sameLocation(entry, location)
    && time(entry.from) <= from && from < time(entry.through) && through <= time(entry.through));
}

function terminalRun(run, threadId, index, effortKey, attempt, earliest, latest) {
  if (!object(run) || run.runId !== runIdOf(threadId, index + 1)
    || !TERMINAL.includes(run.status) || run.providerInstanceId !== attempt.providerInstanceId
    || run.model !== attempt.model || !isDeepStrictEqual(run.options, { [effortKey]: 'high' })) return false;
  const requested = time(run.requestedAt);
  const completed = time(run.completedAt);
  if (!(earliest <= requested && requested <= completed && completed <= latest)) return false;
  if (run.startedAt === null) return run.status !== 'completed' && run.executedModel === null;
  return requested <= time(run.startedAt) && time(run.startedAt) <= completed
    && [attempt.model, `${attempt.model}-high`].includes(run.executedModel);
}

function checkFormalReview(attempt, round, latest, invokedAt) {
  const { threadId, parentThreadId, projectId, providerInstanceId, model } = attempt;
  const { verdict, resolution } = attempt.formalReview;
  if (latest.status !== 'completed' || !['APPROVE', 'REQUEST_CHANGES', 'INCOMPLETE'].includes(verdict))
    return 'formal review requires a completed run and a recognized verdict';
  if (verdict === 'REQUEST_CHANGES' && !(time(latest.completedAt) <= time(resolution?.at)
      && time(resolution?.at) <= invokedAt && text(resolution?.sourceRef)))
    return 'prior review dissent is unresolved';
  const { base, head, digest } = round.target;
  const target = `base=${base} head=${head} digest=${digest}`;
  const observed = readPriorReview({
    threadId, parentThreadId, projectId, providerInstanceId, model, runId: latest.runId,
    requestLine: `Axstack-Review: ${target}`,
    replyLine: `Axstack-Review: ${verdict} lane=${round.lane} ${target}`,
  });
  return observed.status === 'pass' && observed.runCount === attempt.runs.length
    && time(attempt.launchedAt) <= time(observed.createdAt)
    && time(attempt.runs[0].requestedAt) >= time(observed.createdAt)
    && time(latest.completedAt) <= time(observed.settledAt ?? observed.updatedAt)
    ? null : 'direct T3 prior review readback differs from reconciled history';
}

function checkAttempt(attempt, round, earliest, latest, history) {
  if (!hasLocation(attempt) || !id(attempt.taskId) || history.tasks.has(attempt.taskId)
    || !REVIEWER_MODELS.includes(attempt.model) || !id(attempt.providerInstanceId)
    || !Array.isArray(attempt.runs)) return 'invalid or repeated prior review attempt';
  const lab = labOf(attempt.model);
  const effortKey = modelSpec(REVIEW_MODELS_BY_LAB[lab]).option;
  const launchedAt = time(attempt.launchedAt);
  const endedAt = time(attempt.endedAt);
  if (round.writerLabs.includes(lab) || round.excludeLabs.includes(lab) || attempt.lab !== lab
    || attempt.role !== 'review' || attempt.purpose !== history.purpose
    || !isDeepStrictEqual(attempt.options, { [effortKey]: 'high' })
    || !(earliest <= launchedAt && launchedAt <= endedAt && endedAt <= latest)
    || !inCustody(history.custody, attempt, launchedAt, endedAt)) return 'prior review binding or timing differs';
  history.tasks.add(attempt.taskId);
  if (attempt.threadId === null) {
    return attempt.runs.length === 0 && attempt.formalReview === null && text(attempt.noReviewRef)
      ? null : 'unreconciled prior launch without a T3 thread';
  }
  if (!id(attempt.threadId) || history.threads.has(attempt.threadId) || !attempt.runs.length)
    return 'missing or repeated prior review thread';
  history.threads.add(attempt.threadId);
  let previous = launchedAt;
  for (const [index, run] of attempt.runs.entries()) {
    if (!terminalRun(run, attempt.threadId, index, effortKey, attempt, previous, endedAt))
      return 'incomplete or misordered prior review runs';
    previous = time(run.completedAt);
  }
  if (attempt.formalReview === null)
    return text(attempt.noReviewRef) ? null : 'prior review attempt has no reconciled disposition';
  if (!object(attempt.formalReview)) return 'missing prior formal review verdict';
  return checkFormalReview(attempt, round, attempt.runs.at(-1), history.invokedAt);
}

function checkHistory(owner, invocation, councilOpen, councilClosed) {
  const history = { custody: owner.custody, invokedAt: time(invocation.requestedAt), purpose: invocation.purpose,
    tasks: new Set(), threads: new Set() };
  const { recoveryRound } = owner.council;
  if (!validCustody(owner.custody, invocation) || !Array.isArray(owner.rounds)
    || owner.rounds.length !== invocation.round - 1) return 'complete cumulative T3 review history is required';
  let previous = time(owner.custody[0].from);
  for (const [index, round] of owner.rounds.entries()) {
    if (round?.round !== index + 1 || !validTarget(round.target)
      || !labList(round.writerLabs, invocation.purpose === 'own' ? 1 : 0) || !labList(round.excludeLabs)
      || !round.writerLabs.every(lab => invocation.writerLabs.includes(lab))
      || !LANES.includes(round.lane) || !Array.isArray(round.attempts) || !round.attempts.length)
      return 'missing, unrelated or malformed prior review round';
    const beforeCouncil = round.round < recoveryRound;
    const earliest = beforeCouncil ? previous : Math.max(previous, councilClosed);
    const latest = beforeCouncil ? councilOpen : history.invokedAt;
    for (const attempt of round.attempts) {
      const problem = checkAttempt(attempt, round, earliest, latest, history);
      if (problem) return problem;
    }
    if (!round.attempts.some(attempt => attempt.threadId !== null)) return 'prior review round lacks a launched review';
    previous = round.attempts.reduce((end, attempt) => Math.max(end, time(attempt.endedAt)), earliest);
  }
  return history;
}

function replayStage(stage) {
  const now = time(stage?.checkedAt);
  const validUntil = time(stage?.validUntil);
  if (!(now < validUntil) || !object(stage.settings) || !Array.isArray(stage.catalogs)
    || !object(stage.inventory) || !object(stage.holds) || !arrayOf(stage.accounts, account =>
      object(account) && Object.values(DRIVERS).includes(account.driver) && text(account.id)
      && arrayOf(account.usageLimits?.windows, object))) return null;

  const pools = {};
  const familyEvidence = {};
  for (const lab of LABS) {
    const driver = DRIVERS[lab];
    const accounts = stage.accounts.filter(account => account.driver === driver);
    const blocked = stage.workBlocked?.[driver] ?? [];
    if (stage.inventory[driver]?.ok !== true || !arrayOf(blocked, text)) return null;
    const view = pacePoolViews(lab, accounts, {
      now, inventory: stage.inventory, holdUntil: stage.holds[lab],
      workBlocked: new Set(blocked),
    });
    const window = view.familyEvidence;
    if (!window || validUntil > time(window.validUntil)) return null;
    pools[lab] = view.workPool;
    familyEvidence[lab] = window;
  }

  const result = pick({ role: 'axstack-council', phase: 'recovery', budget: false, newWork: true,
    now, pools, familyEvidence, settings: stage.settings, catalogs: stage.catalogs });
  return result.action === 'pick' ? { now, validUntil, result } : null;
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
    || !isDeepStrictEqual(proposals.result.roster.labs, judges.result.roster.labs)
    || !isDeepStrictEqual(proposals.result.proposals, judges.result.proposals)
    || !isDeepStrictEqual(proposals.result.judges, judges.result.judges)
    || !council.activity.attempts.every(attempt => {
      const stage = attempt.kind === 'proposal' ? proposals : judges;
      const requested = time(attempt.requestedAt);
      return stage.now <= requested && requested < stage.validUntil
        && !history.threads.has(attempt.threadId) && !history.tasks.has(attempt.taskId);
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
 * stream and original Council launch facts. It must page T3 activity across
 * coordinators and all children, check attempts, transfer and work continuity,
 * reconcile actual effects, catalog/capability rereads, quotas and dissent, and
 * reject missing sources. It must never be constructed from the submitted file,
 * a digest, or a self-attestation. The direct readers below cross-check the
 * formal reviews and Council seats. Verification conveys no action authority.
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
