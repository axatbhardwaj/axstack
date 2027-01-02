// Adapted from Axstack 12.0.0, skills/axstack/scripts/review-budget.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { isDeepStrictEqual } from 'node:util';
import { labOf } from './quota-pick.mjs';
import { verifyReviewRecovery } from './review-recovery.mjs';

// A successful request cannot be reused in this process. The owner checks
// prior launches and request identities across processes in T3.
const verifiedRequests = new Set();
const labList = (labs) => [...new Set(labs.map(labOf))];

export function checkReviewRound(round) {
  if (round !== undefined && (!/^[1-9]\d*$/.test(round) || !Number.isSafeInteger(Number(round)))) {
    throw Error('--round must be a positive integer');
  }
}

export function reviewBudget(security = false) {
  return { security, afterCouncil: false, maxRounds: security ? 3 : 2 };
}

export function reviewOverrun(round, { maxRounds }) {
  if (maxRounds !== null && round > maxRounds) return {
    circuitBreaker: 'escalate-to-council',
    reason: `review round ${round} exceeds cap ${maxRounds}; escalate to Council`,
  };
  return null;
}

export async function reviewGate(flags, operation, recovery, {
  selection, release, writerLabs = flags['--author-lab'] ?? [], excludeLabs = flags['--exclude'] ?? [],
} = {}) {
  checkReviewRound(flags['--round']);
  const round = Number(flags['--round'] ?? 1);
  const budget = { round, ...reviewBudget(flags['--security'] === true) };
  const overrun = reviewOverrun(round, budget);
  if (!flags['--after-council']) return { budget, hold: overrun };
  if (flags['--round'] === undefined) throw Error('--after-council requires --round');
  const stopped = (reason) => ({ budget, hold: { circuitBreaker: 'escalate-to-council', reason } });

  const { work, record, reconcileOwner } = recovery ?? {};
  const purpose = flags['--purpose'] ?? 'own';
  if (!overrun || (purpose === 'release' && !release) || !work || !record || typeof reconcileOwner !== 'function') {
    return stopped('later review requires Council evidence and independent owner reconciliation');
  }
  const { workId, requestId, location, target, requestedAt } = work;
  const requestTime = typeof requestedAt === 'string' ? Date.parse(requestedAt) : requestedAt;
  const withinWindow = () => {
    if (!release) return true;
    const now = release.clock();
    return requestTime <= now && now < release.validUntil;
  };
  if (release && (!isDeepStrictEqual(target, release.expected) || !withinWindow())) {
    return stopped('release recovery does not match the current candidate or assignment window');
  }
  const invocation = {
    operation, purpose,
    workId, requestId, location, target, requestedAt, round, security: budget.security, afterCouncil: true,
    writerLabs: labList(writerLabs), excludeLabs: labList(excludeLabs), ...(selection && { selection }),
  };
  if (verifiedRequests.has(requestId)) return stopped('Council recovery request already used');
  const checked = await verifyReviewRecovery(invocation, record, reconcileOwner);
  if (checked.action !== 'verified') return stopped('Council recovery evidence could not be verified');
  if (!withinWindow()) return stopped('release recovery assignment window expired');
  if (verifiedRequests.has(requestId)) return stopped('Council recovery request already used');
  verifiedRequests.add(requestId);
  return { budget: { ...budget, afterCouncil: true, maxRounds: null }, hold: null };
}
