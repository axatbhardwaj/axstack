// The owner reconciles actual rounds and completed seats in T3. Neither
// command infers Council completion from a review marker or stores state.
export function reviewBudget(security = false, afterCouncil = false) {
  const ordinaryLimit = security ? 3 : 2;
  const absoluteLimit = ordinaryLimit + 2;
  return { security, afterCouncil, maxRounds: afterCouncil ? absoluteLimit : ordinaryLimit, absoluteLimit };
}

export function reviewOverrun(round, { maxRounds, absoluteLimit }) {
  if (round > absoluteLimit) return {
    circuitBreaker: 'recovery-exhausted',
    reason: `review round ${round} exceeds absolute limit ${absoluteLimit}; replan or split the work`,
  };
  if (round > maxRounds) return {
    circuitBreaker: 'escalate-to-council',
    reason: `review round ${round} exceeds cap ${maxRounds}; escalate to Council`,
  };
  return null;
}
