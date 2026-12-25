const defaultProof = ({ requirementIds }) => requirementIds.map(requirement => ({
  requirement, name: `Requirement ${requirement}`, kinds: ['bug-fix'], expected: 'The fixture passes',
}));

export const laneVote = (...lanes) => ({
  summary: 'Checks the fixture. A mistake would only break this test.',
  votes: ['gemini-helium', 'claude-sonnet-5-6', 'gpt-6.2-sol'].slice(0, lanes.length || 3)
    .map((model, i) => ({ model, run: `run-${model}`, needed: true, lane: lanes[i] ?? 'normal' })),
});

// Complete maps need proof on every ticket. Bare tickets keep their exact shape.
export function voted(input) {
  const tickets = input.acceptedRevision === undefined ? input.tickets
    : input.tickets.map(ticket => ({ proof: defaultProof(ticket), ...ticket }));
  return { ...input, tickets, laneVotes: Object.fromEntries(tickets.map(({ id }) => [id, laneVote()])) };
}
