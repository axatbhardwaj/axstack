import { configuredArtifact } from './fleet-artifact-fixture.js';

// Saved advertised models are synthetic availability, never live execution proof.
export const seats = [
  ['axstack-advisor-codex', 'codex', 'gpt-6-astra', 'reasoningEffort', 'high'],
  ['axstack-advisor-claude', 'claudeAgent', 'claude-fable-5-2', 'effort', 'high'],
  ['axstack-arena-judge-neon', 'antigravity', 'gemini-4-neon', 'thought_level', 'high'],
  ['axstack-escalation-fable', 'claudeAgent', 'claude-fable-5-1', 'effort', 'high'],
  ['axstack-arena-judge-astra', 'codex', 'gpt-6-astra', 'reasoningEffort', 'xhigh'],
];
export const configuredBrainstorm = (seat, preset = 'mixed') => configuredArtifact(seat, 'brainstorm', preset);
