import { catalog, observation } from './driver-select-fixture.js';
import { intakeFixture, NOW } from './fleet-route-intake-fixture.js';

export const sha = (v) => new Bun.CryptoHasher('sha256').update(v).digest('hex');
export const neon = { providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: { thought_level: 'medium' }, runtimeMode: 'full-access' };
export const opus = { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' }, runtimeMode: 'full-access' };

// One destination's own account-bound reading, timed against the fleet fixture clock.
export function reading(environmentId, [fiveHour, weekly]) {
  const o = observation({ fiveHour, weekly, environmentId, capturedAt: NOW - 1000 });
  for (const bucket of o.usage.payload.command.data.groups[0].buckets) {
    bucket.reset_time = new Date(NOW + (bucket.window === '5h' ? 3600000 : 86400000)).toISOString();
  }
  return o;
}

// Two eligible worker hosts; each carries only its own account-bound reading.
// Fixture readings are captured relative to the fleet fixture clock.
export function driverFixture({ a = [0.8, 0.8], b = [0.2, 0.2], automaticNeon = true } = {}) {
  const f = intakeFixture();
  if (automaticNeon !== null) f.config.driverSelection = { automaticNeon, evidence: 'fixture://driver-proof' };
  // Mixed staffing pins carry their exact advertised effort.
  f.input.staffing = { author: { providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: { reasoningEffort: 'high' } },
    reviewer: { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' } }, advisers: [] };
  const valueText = JSON.stringify(catalog());
  for (const d of f.input.destinations) {
    d.capabilitiesDigest = sha(valueText);
    f.input.nativeDestinations[d.environmentId].capabilities.valueText = valueText;
  }
  f.input.driverSelection = { preset: 'mixed',
    destinations: { 'env-worker-a': reading('env-worker-a', a), 'env-worker-b': reading('env-worker-b', b) } };
  f.only = (...hosts) => { for (const h of f.config.hosts) if (!hosts.includes(h.id)) f.input.exclusions.hosts[h.id] = 'fixture: two-host case'; };
  f.only('worker-a', 'worker-b');
  return f;
}
