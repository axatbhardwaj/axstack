import { isDeepStrictEqual } from 'node:util';
import { readCouncilSeat } from './council-t3.mjs';
import { duplicateKeys } from './lib/duplicate-keys.mjs';
import { freshTtlFor } from './quota-pace.mjs';
import { labOf, pick, releaseReviewEligibility } from './quota-pick.mjs';

const ID = /^[A-Za-z0-9](?:[A-Za-z0-9._~:-]|%[0-9A-Fa-f]{2})*$/;
const DIGEST = /^[0-9a-f]{64}$/;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const LOCATION = ['parentThreadId', 'projectId', 'environmentId', 'worktreePath'];
const EFFORT_OPTIONS = ['effort', 'reasoningEffort', 'thought_level'];
const WRITER_ACTIONS = ['write', 'repair', 'integration-edit'];

const text = value => typeof value === 'string' && value.isWellFormed() && value.trim() !== '';
const id = value => typeof value === 'string' && value.length <= 2048 && ID.test(value);
const clock = value => Number.isSafeInteger(value) && value >= 0;
const exact = (a, b, keys) => keys.every(key => a?.[key] === b[key]);
const held = reason => ({ action: 'held', authority: false, reason });
const reference = value => text(value?.ref) && typeof value.sha256 === 'string' && DIGEST.test(value.sha256);
const material = ({ ref, sha256 }) => ({ ref, sha256 });

function writerLabs(history) {
  if (!Array.isArray(history) || !history.length) return null;
  const runs = new Set();
  const labs = new Set();
  for (const writer of history) {
    if (!id(writer?.runId) || runs.has(writer.runId) || !WRITER_ACTIONS.includes(writer.action)) return null;
    try {
      const family = labOf(writer.model);
      if (family === writer.model) return null;
      labs.add(family);
    } catch {
      return null;
    }
    runs.add(writer.runId);
  }
  return [...labs];
}

export function releasePacket(expected) {
  if (expected?.purpose !== 'release' || !id(expected.reviewId) ||
      !LOCATION.slice(0, 3).every(key => id(expected[key])) ||
      !text(expected.worktreePath) || !expected.worktreePath.startsWith('/') ||
      !clock(expected.notBefore) || !clock(expected.notAfter) || expected.notBefore >= expected.notAfter ||
      !text(expected.source?.repo) || typeof expected.source.commit !== 'string' ||
      !COMMIT.test(expected.source.commit) || !text(expected.target) ||
      ![expected.artifact, expected.proof, expected.rollback].every(reference)) return null;
  const authors = writerLabs(expected.writerHistory);
  if (!authors) return null;
  const { reviewId, purpose, source, artifact, proof, rollback, target, writerHistory } = expected;
  const request = 'Independently review this exact release candidate, proof, rollback, and complete writer history. '
    + 'Reply with a JSON object with decision (approve, request-changes, or incomplete), findings (an array), '
    + 'and summary (your review rationale). Approve only when there are no open findings.\n\n'
    + JSON.stringify({ reviewId, purpose, source: { repo: source.repo, commit: source.commit },
      artifact: material(artifact), target, proof: material(proof), rollback: material(rollback),
      writerHistory: writerHistory.map(({ runId, model, action }) => ({ runId, model, action })) }, null, 2);
  return { authors, request };
}

function releaseSelection(expected, { g, now, settings, catalogs, lab, exclude, scheduled } = {}) {
  const packet = releasePacket(expected);
  if (!packet) return held('missing or invalid independent release candidate');
  if (!clock(now) || now < expected.notBefore || now >= expected.notAfter || scheduled) {
    return held('selection is outside the release review window or uses scheduled review');
  }
  const options = { role: 'axstack-reviewer', purpose: 'release', newWork: true, now, settings, catalogs,
    lab, exclude, authorLabs: packet.authors, pools: g?.workPools ?? g?.pools, familyEvidence: g?.familyEvidence };
  return { options, request: packet.request };
}

/**
 * Plan one advisory high-effort release review from the independent expected
 * candidate, original gather result g, selection time and effective catalogs.
 */
export function planReleaseReview(expected, selection) {
  const { options, request, reason } = releaseSelection(expected, selection);
  if (!options) return held(reason);
  try {
    const eligibility = releaseReviewEligibility(options);
    if (!eligibility) return held('family quota or reviewer eligibility does not qualify');
    const choice = pick(options);
    if (choice.action !== 'pick' || !eligibility.eligibleLabs.includes(choice.lab)) {
      return held('no eligible independent high-effort release reviewer');
    }
    const { labs, omittedLab, evidence } = eligibility.roster;
    const quotaEnd = Math.min(...[...labs, omittedLab].map(family => Date.parse(evidence[family].validUntil)));
    return { action: 'pick', authority: false, lab: choice.lab, target: choice.target, request,
      validUntil: Math.min(quotaEnd, expected.notAfter) };
  } catch {
    return held('invalid release reviewer bindings or quota inputs');
  }
}

/** Advisory later-round preflight. An ordinary pick retains the ordinary review count. */
export function planReleaseRecovery(expected, selection) {
  const reduced = planReleaseReview(expected, selection);
  if (reduced.action === 'pick') return { ...reduced, reduced: true };
  const { options, request, reason } = releaseSelection(expected, selection);
  if (!options) return held(reason);
  if (!options.settings || !Array.isArray(options.catalogs)) return held('release review needs verified bindings');
  try {
    const choice = pick(options);
    if (choice.action !== 'pick') return held(choice.reason);
    const pool = options.pools[choice.lab];
    const evidence = options.familyEvidence?.[choice.lab];
    const checkedAt = Date.parse(evidence?.oldestCheckedAt);
    const deadline = Date.parse(evidence?.validUntil);
    if (pool.hold || !(checkedAt <= options.now && options.now < deadline &&
        deadline <= checkedAt + freshTtlFor(pool.driver)) ||
        new Date(checkedAt).toISOString() !== evidence.oldestCheckedAt ||
        new Date(deadline).toISOString() !== evidence.validUntil ||
        (pool.oldestCheckedAt !== undefined && pool.oldestCheckedAt !== evidence.oldestCheckedAt)) {
      return held('ordinary release reviewer needs a current verified quota reading');
    }
    return { action: 'pick', authority: false, lab: choice.lab, target: choice.target, request, reduced: false,
      validUntil: Math.min(deadline, expected.notAfter) };
  } catch {
    return held('invalid release reviewer bindings or quota inputs');
  }
}

export function approved(output) {
  if (!text(output)) return false;
  const trimmed = output.trim();
  const json = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed)?.[1] ?? trimmed;
  try {
    const value = JSON.parse(json);
    return value?.decision === 'approve' && Array.isArray(value.findings) && !value.findings.length
      && text(value.summary) && Object.keys(value).length === 3 && !duplicateKeys(json);
  } catch {
    return false;
  }
}

function sameExecution(attempt, target) {
  const actual = model => model === target.model || model === `${target.model}-high`;
  if (!isDeepStrictEqual(attempt.target, target) || !Array.isArray(attempt.options)
      || !attempt.options.every(option => text(option?.id))
      || new Set(attempt.options.map(option => option.id)).size !== attempt.options.length) return false;
  const evidence = attempt.options.filter(option => EFFORT_OPTIONS.includes(option.id));
  const [option] = Object.keys(target.options);
  return evidence.length === 1 && evidence[0].id === option && evidence[0].value === 'high'
    && actual(attempt.executedModel) && actual(attempt.taskExecutedModel);
}

/**
 * Verify the one completed release review against the original selection input,
 * the independent expectation, and direct T3. The owner separately reconciles
 * all coordinator/child activity, including every attempt and actual execution,
 * complete writer history, and objections through the supplied asOf time.
 * The submitted seat cannot supply those independent facts.
 */
export function verifyReleaseReview(seat, expected, ownerActivity, selection, asOf = Date.now()) {
  const plan = planReleaseReview(expected, selection);
  if (plan.action !== 'pick') return plan;
  const { parentThreadId, projectId, environmentId, worktreePath, notBefore, notAfter } = expected;
  if (!clock(asOf) || asOf >= notAfter || !exact(ownerActivity, expected, [...LOCATION, 'reviewId', 'purpose'])
      || !clock(ownerActivity.from) || ownerActivity.from > notBefore
      || !clock(ownerActivity.through) || ownerActivity.through < asOf
      || !isDeepStrictEqual(ownerActivity.writerHistory, expected.writerHistory)
      || !Array.isArray(ownerActivity.attempts) || ownerActivity.attempts.length !== 1) {
    return held('missing, stale or ambiguous release review activity or writer history');
  }
  const [attempt] = ownerActivity.attempts;
  if (!seat || !id(attempt?.taskId) || !id(seat.threadId) || seat.role !== 'review' || attempt.role !== 'review'
      || attempt.kind !== 'release-review' || attempt.isolation !== 'shared' || attempt.status !== 'completed'
      || !exact(attempt, expected, [...LOCATION, 'reviewId', 'purpose'])
      || !exact(attempt, seat, ['threadId', 'runId', 'startedAt', 'completedAt', 'output'])
      || seat.runId !== `run:thread:${encodeURIComponent(seat.threadId)}:ordinal:1`
      || expected.writerHistory.some(writer => writer.runId === seat.runId)
      || seat.request !== plan.request || seat.lab !== plan.lab || attempt.lab !== plan.lab
      || seat.model !== plan.target.model || seat.providerInstanceId !== plan.target.providerInstanceId
      || !sameExecution(attempt, plan.target)) {
    return held('release review does not match the candidate, independent binding or observed execution');
  }
  if (![attempt.requestedAt, seat.startedAt, seat.completedAt].every(clock)
      || !(selection.now <= attempt.requestedAt && attempt.requestedAt < plan.validUntil
        && attempt.requestedAt <= seat.startedAt && seat.startedAt <= seat.completedAt && seat.completedAt <= asOf)) {
    return held('release review timing does not match its assignment or verification window');
  }
  if (!Array.isArray(attempt.unresolvedObjections) || attempt.unresolvedObjections.length || !approved(seat.output)) {
    return held('release approval is missing or objections remain open');
  }
  const observed = readCouncilSeat({ ...seat, parentThreadId, projectId }, { location: { environmentId, worktreePath } });
  const created = Date.parse(observed.createdAt);
  if (observed.status !== 'pass' || !(notBefore <= created && created <= attempt.requestedAt)) {
    return held('direct T3 release review evidence is unavailable or does not match');
  }
  return { action: 'verified', authority: false, reviewId: expected.reviewId, lab: plan.lab, runId: seat.runId };
}
