import { isDeepStrictEqual } from 'node:util';
import {
  LABELS, checkAttribution, checkDigest, checkJudgment, outsideLabPoints, permutation, seatRules, sha256, slices,
} from './council-evidence.mjs';
import { readCouncilSeat } from './council-t3.mjs';
import { LABS } from './quota-pace.mjs';
import { COUNCIL_PHASES, JUDGES, councilPhase, modelSpec } from './quota-pick.mjs';

export const COUNCIL_RECORD_FORMAT = 'axstack-council-record/1';
const LOCATION = ['parentThreadId', 'projectId', 'environmentId', 'worktreePath'];
const GROUPS = ['proposals', 'judges'];
const EFFORT_OPTIONS = ['effort', 'reasoningEffort', 'thought_level'];
const ID = /^[A-Za-z0-9](?:[A-Za-z0-9._~:-]|%[0-9A-Fa-f]{2})*$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.isWellFormed() && value.trim() !== '';
const id = value => typeof value === 'string' && value.length <= 2048 && ID.test(value);
const sameFields = (a, b, fields) => fields.every(field => a[field] === b[field]);

function time(value) {
  if (Number.isSafeInteger(value) && value >= 0) return value;
  const parsed = typeof value === 'string' && UTC_TIME.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
}

function panel(seats, labs) {
  return Array.isArray(seats) && seats.length === labs.length
    && labs.every(lab => seats.some(seat => seat?.lab === lab));
}

function matchingPlanBinding(binding, models, effort) {
  const preferred = modelSpec(models[binding.lab]);
  const { model, target, modelSelection, fallback } = binding;
  const usesFallback = models[binding.lab] === 'fable' && model === modelSpec('opus').model;
  const spec = usesFallback ? modelSpec('opus') : preferred;
  if (usesFallback ? !object(fallback) || fallback.from !== preferred.model || !text(fallback.reason)
    : fallback !== undefined) return false;
  return model === spec.model && target?.model === model && id(target.providerInstanceId)
    && modelSelection?.provider === spec.provider && modelSelection.instanceId === target.providerInstanceId
    && modelSelection.model === model && isDeepStrictEqual(modelSelection.options, target.options)
    && isDeepStrictEqual(target.options, { [spec.option]: effort });
}

function quotaWindow(bounds, requestedAt) {
  const checkedAt = time(bounds?.checkedAt);
  const validUntil = time(bounds?.validUntil);
  return checkedAt <= requestedAt && requestedAt < validUntil;
}

function validCohort(cohort) {
  const proposal = time(cohort?.proposals?.checkedAt);
  const judge = time(cohort?.judges?.checkedAt);
  return proposal < time(cohort?.proposals?.validUntil)
    && proposal <= judge && judge < time(cohort?.judges?.validUntil);
}

function boundsFor(plan) {
  if (!object(plan) || typeof plan.phase !== 'string' || typeof plan.budget !== 'boolean'
    || !text(plan.work) || !text(plan.brief) || !plan.brief.includes(plan.work)
    || !text(plan.judgeRequest) || !plan.judgeRequest.includes(seatRules)
    || !LOCATION.slice(0, 3).every(key => id(plan[key]))
    || !text(plan.worktreePath) || !plan.worktreePath.startsWith('/')) return null;
  let key;
  try {
    key = councilPhase({ role: 'axstack-council', phase: plan.phase, budget: plan.budget, tokens: 0 });
  } catch {
    return null;
  }
  const proposalRole = ['scout', 'research'].includes(plan.phase) ? 'research' : 'design';
  if (plan.proposalRole !== proposalRole) return null;
  // The target clause travels in the identical proposal input and in every judge's packet.
  const phase = new RegExp(`^${plan.budget ? 'budget ' : ''}${plan.phase} Council\\b`, 'i');
  if (!phase.test(plan.work)) return null;
  const start = time(plan.notBefore);
  const end = time(plan.notAfter);
  if (!(start < end)) return null;
  if (!Array.isArray(plan.proposals)) return null;
  const labs = LABS.filter(lab => plan.proposals.some(seat => seat?.lab === lab));
  if (labs.length < 2 || !GROUPS.every(group => panel(plan[group], labs))) return null;
  const { effort, seats } = COUNCIL_PHASES[key];
  if (!plan.proposals.every(binding => matchingPlanBinding(binding, seats, effort))
    || !plan.judges.every(binding => matchingPlanBinding(binding, JUDGES, 'high'))) return null;
  if (labs.length === 2 ? !validCohort(plan.cohort) : plan.cohort !== undefined) return null;
  return { start, end, labs };
}

function parsedJudgment(output) {
  const trimmed = output.trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
  try {
    const value = JSON.parse(fenced?.[1] ?? trimmed);
    return object(value) ? value : null;
  } catch {
    return null;
  }
}

function matchedExecution(attempt, binding, effort) {
  if (!isDeepStrictEqual(attempt.target, binding.target) || !Array.isArray(attempt.options)
    || !attempt.options.every(option => text(option?.id))
    || new Set(attempt.options.map(option => option.id)).size !== attempt.options.length) return false;
  const observed = attempt.options.filter(option => EFFORT_OPTIONS.includes(option.id));
  const [[option]] = Object.entries(binding.target.options);
  const allowedModel = value => value === binding.model || value === `${binding.model}-${effort}`;
  return observed.length === 1 && observed[0].id === option && observed[0].value === effort
    // Recognize the requested effort suffix as in launch-check; other variants are mismatches.
    && allowedModel(attempt.executedModel) && allowedModel(attempt.taskExecutedModel);
}

function matchSeat(seat, attempt, plan, group, earliest, end) {
  const proposal = group === 'proposals';
  const binding = plan[group].find(item => item.lab === seat.lab);
  const { model, target, fallback } = binding;
  const [effort] = Object.values(target.options);
  const { threadId, runId } = seat;
  const requested = time(attempt.requestedAt);
  const started = time(seat.startedAt);
  const completed = time(seat.completedAt);
  const role = proposal ? plan.proposalRole : 'review';
  const request = proposal ? plan.brief : plan.judgeRequest;
  if (!id(threadId) || runId !== `run:thread:${encodeURIComponent(threadId)}:ordinal:1`
    || seat.model !== model || seat.providerInstanceId !== target.providerInstanceId
    || seat.effort !== effort || !isDeepStrictEqual(seat.fallback, fallback)
    || seat.role !== role || seat.request !== request || !text(seat.output)
    || sha256(seat.output) !== seat.outputDigest) return false;
  // Quota must be fresh when assigned; a valid run may complete after that quote expires.
  return requested >= earliest && requested <= started && started <= completed && completed <= end
    && started === time(attempt.startedAt) && completed === time(attempt.completedAt)
    && (plan.cohort === undefined || quotaWindow(plan.cohort[group], requested))
    && attempt.status === 'completed' && attempt.isolation === 'shared'
    && attempt.kind === (proposal ? 'proposal' : 'judge') && attempt.role === role
    && sameFields(attempt, seat, ['lab', 'threadId', 'runId'])
    && sameFields(attempt, plan, LOCATION) && matchedExecution(attempt, binding, effort);
}

function completeActivity(activity, seats, plan, start, end) {
  if (!object(activity) || !sameFields(activity, plan, LOCATION)
    || !(time(activity.from) <= start && end <= time(activity.through))
    || !Array.isArray(activity.attempts) || activity.attempts.length !== seats.length
    || ![...activity.attempts].every(attempt => id(attempt?.taskId) && id(attempt.threadId))
    || new Set(activity.attempts.map(attempt => attempt.taskId)).size !== seats.length
    || new Set(activity.attempts.map(attempt => attempt.threadId)).size !== seats.length) return null;
  return new Map(activity.attempts.map(attempt => [attempt.threadId, attempt]));
}

function resolvedDissent(dissent, judges) {
  // The exact reply binds all its objections and any dissent in free text to the owner's disposition.
  return Array.isArray(dissent) && dissent.length === judges.length && judges.every(judge =>
    dissent.some(entry => entry?.runId === judge.runId && entry.output === judge.output
      && entry.status === 'resolved' && text(entry.reason) && Array.isArray(entry.evidence)
      && entry.evidence.length > 0 && [...entry.evidence].every(text)));
}

/**
 * Verify a completed two- or three-family Council. The caller derives plan and its
 * assignment windows independently from the work and original picks. The owner
 * separately reconciles the complete coordinator and child T3 activity, effort,
 * actual tool outputs and dissent. A submitted record must never supply those
 * expectations or stand in for that source check. This verifier grants no authority.
 */
export function verifyCouncilRecord(record, plan, ownerActivity) {
  const held = (...errors) => ({ action: 'held', authority: false, errors });
  const bounds = boundsFor(plan);
  if (!bounds) return held('missing or invalid independent Council plan');
  const { start, end, labs } = bounds;
  const labels = LABELS.slice(0, labs.length);
  if (!object(record) || record.format !== COUNCIL_RECORD_FORMAT
    || !sameFields(record, plan, [...LOCATION, 'phase', 'budget', 'work', 'brief'])
    || !GROUPS.every(group => panel(record[group], labs))
    || !permutation(record.proposals.map(seat => seat.label), labels)) {
    return held('Council record differs from the frozen work, phase or roster');
  }
  const { proposals, judges } = record;
  const allSeats = [...proposals, ...judges];
  if (!allSeats.every(seat => text(seat.output))) return held('Council seat output must be exact UTF-8 text');
  if (new Set(allSeats.map(seat => seat.threadId)).size !== allSeats.length) {
    return held('Council needs a distinct first T3 session per seat');
  }
  const attempts = completeActivity(ownerActivity, allSeats, plan, start, end);
  if (!attempts) return held('complete coordinator and child T3 activity must be reconciled');
  if (!resolvedDissent(ownerActivity.dissent, judges)) return held('Council dissent remains unresolved');

  const errors = [];
  checkDigest(record, 'brief', errors);
  checkDigest(record, 'packet', errors);
  const packet = [plan.brief, ...labels.map(label =>
    `Proposal ${label}\n${proposals.find(seat => seat.label === label).output}`)].join('\n\n');
  if (record.packet !== packet || !packet.isWellFormed()) errors.push('anonymous packet differs from the original proposals');
  checkAttribution(record, [], errors);
  const references = allSeats.flatMap(seat => [seat.threadId, seat.runId, attempts.get(seat.threadId)?.taskId]);
  if (references.some(ref => text(ref) && (packet.includes(ref) || plan.judgeRequest.includes(ref)))) {
    errors.push('attribution leak in Council judge inputs');
  }

  const expectedReads = slices(packet);
  const proposalEnd = Math.max(...proposals.map(seat => time(seat.completedAt)));
  const ranked = [];
  for (const group of GROUPS) {
    const earliest = group === 'proposals' ? start : proposalEnd + 1;
    for (const seat of record[group]) {
      const attempt = attempts.get(seat.threadId);
      if (!attempt || !matchSeat(seat, attempt, plan, group, earliest, end)) {
        return held('Council seat binding, input, output or timing differs from its plan and observed activity');
      }
      if (group === 'proposals') continue;
      if (!isDeepStrictEqual(seat.reads, expectedReads) || !isDeepStrictEqual(attempt.reads, expectedReads)) {
        errors.push('judge reads differ from the ordered frozen packet slices');
      }
      const judgment = parsedJudgment(seat.output);
      checkJudgment(judgment && { ...judgment, lab: seat.lab }, errors, labels);
      if (!text(judgment?.resolution)) errors.push('judge resolution is missing');
      if (judgment) ranked.push({ lab: seat.lab, rank: judgment.rank });
    }
  }
  if (errors.length) return held(...errors);

  const { parentThreadId, projectId, worktreePath, environmentId } = plan;
  const location = { worktreePath, environmentId };
  for (const seat of allSeats) {
    const observed = readCouncilSeat({ ...seat, parentThreadId, projectId }, { location });
    if (observed.status !== 'pass' || !(time(observed.createdAt) <= time(attempts.get(seat.threadId).requestedAt))) {
      return held('direct T3 Council evidence is unavailable or does not match');
    }
  }
  return { action: 'verified', authority: false, errors, outsideLabPoints: outsideLabPoints(proposals, ranked) };
}
