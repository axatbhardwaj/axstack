// Adapted from Axstack 12.0.0, skills/axstack/scripts/review-budget.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// The owner reconciles actual rounds and completed seats in T3. Neither
// dispatch command infers Council completion from PR text or stores state.
export function reviewBudget(security = false, afterCouncil = false) {
  // Null means no limit, so that rounds continue until the required reviewers approve.
  return { security, afterCouncil, maxRounds: afterCouncil ? null : security ? 3 : 2 };
}

export function reviewOverrun(round, { maxRounds }) {
  if (maxRounds !== null && round > maxRounds) return {
    circuitBreaker: 'escalate-to-council',
    reason: `review round ${round} exceeds cap ${maxRounds}; escalate to Council`,
  };
  return null;
}
