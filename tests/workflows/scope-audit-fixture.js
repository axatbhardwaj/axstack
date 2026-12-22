import { blindPacket } from '../../skills/axstack/scripts/scope-audit.js';

const seats = [
  ['antigravity', 'gemini-helium', 'thought_level'],
  ['claudeAgent', 'claude-sonnet-5-6', 'effort'],
  ['codex', 'gpt-6.2-sol', 'reasoningEffort'],
];

export function audited(plan) {
  const spec = 'Check the fixture.\r\nKeep its aliases intact.\n';
  const approvalRef = 'records/approval.md';
  const { proposals } = blindPacket({ tickets: plan.tickets, scopeAudit: { spec, approvalRef } });
  const votes = Object.fromEntries(proposals.map(({ ticket, ...binding }) => [
    ticket.id, seats.map(([provider, model, option]) => ({
      ...binding, provider, model, options: { [option]: 'medium' }, run: 'run-' + provider,
      status: 'completed', specLine: 'Check the fixture.',
      need: { kind: 'approval', ref: approvalRef },
      cost: { prs: 1, lines: 20, reviewRounds: 0 }, verdict: 'proceed',
    })),
  ]));
  return { ...plan, scopeAudit: { spec, approvalRef, votes } };
}
