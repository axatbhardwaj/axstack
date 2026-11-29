// Synthetic, sanitized driver-selection facts. The usage payload mirrors the
// observed `agy -p "/usage" --output-format json` shape (agy 1.5.20); values are fixtures.
export const NOW = Date.parse('2026-11-29T13:40:00Z');
export const ACCOUNT = `sha256:${'a'.repeat(64)}`;
export const OTHER_ACCOUNT = `sha256:${'b'.repeat(64)}`;

export function usagePayload(fiveHour = 0.68, weekly = 0.55) {
  return { status: 'SUCCESS', num_turns: 0, conversation_id: '',
    command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models',
        description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Argon, Gemini 4 Hydrogen, Orchestrator (Neon), Gemini 3.8 Flash',
        buckets: [
          { id: 'gemini-weekly', window: 'weekly', remaining_fraction: weekly, reset_time: '2026-12-06T05:49:50Z' },
          { id: 'gemini-5h', window: '5h', remaining_fraction: fiveHour, reset_time: '2026-11-29T15:49:50Z' }] },
      { name: 'Claude and GPT models',
        description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B',
        buckets: [
          { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
          { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] }] } } };
}

export function catalog({ neon = true, opus = true, neonLevels = ['low', 'medium', 'high', 'xhigh'], neonModel = 'gemini-4-neon' } = {}) {
  return { runtimeMode: 'full-access', providers: [
    ...(opus ? [{ providerInstanceId: 'claudeAgent', driverKind: 'claudeAgent', canRunChildTask: true, constraints: [],
      runtimeModes: ['full-access'], models: [{ id: 'claude-opus-5-5', options: [{ id: 'effort',
        options: [{ id: 'medium' }, { id: 'high' }] }] }] }] : []),
    ...(neon ? [{ providerInstanceId: 'antigravity', driverKind: 'antigravity', canRunChildTask: true, constraints: [],
      runtimeModes: ['full-access'], models: [
        { id: neonModel, options: [{ id: 'thought_level', options: neonLevels.map((id) => ({ id })) }] },
        { id: 'gemini-pro-orchestrator-neon', options: [] }] }] : []),
    { providerInstanceId: 'codex', driverKind: 'codex', canRunChildTask: true, constraints: [], runtimeModes: ['full-access'],
      models: [{ id: 'gpt-6.2-sol', options: [{ id: 'reasoningEffort', options: [{ id: 'high' }] }] }] },
  ] };
}

// One destination's observation: live capture stamp, sanitized payload and a
// separately verified identity pair. Identity is never inferred from host/binary/auth.
export function observation({ fiveHour, weekly, environmentId = 'env-local', capturedAt = NOW - 30000 } = {}) {
  return {
    usage: { capture: { method: 'agy-usage-json', environmentId, providerInstanceId: 'antigravity',
      capturedAt, agyVersion: '1.5.20', exitCode: 0 },
    payload: usagePayload(fiveHour, weekly) },
    identity: { environmentId, providerInstanceId: 'antigravity',
      quota: { accountRef: ACCOUNT, capturedAt, evidence: 'fixture://quota-identity' },
      // Independent read of the account serving the T3 instance, stamped by its caller.
      dispatch: { accountRef: ACCOUNT, observedAt: capturedAt, evidence: 'fixture://dispatch-identity' } },
  };
}

// Reviewed account-local config bytes; automatic Neon activation is off unless set.
export function config(automaticNeon = true) {
  const configText = JSON.stringify({ schemaVersion: 1,
    driverSelection: { automaticNeon, evidence: 'fixture://driver-proof' } });
  return { configText, configDigest: new Bun.CryptoHasher('sha256').update(configText).digest('hex') };
}

export function facts(overrides = {}) {
  return { schemaVersion: 1, kind: 'driver-selection', preset: 'mixed', entry: 'new-thread',
    environmentId: 'env-local', ...observation(), ...config(), ...overrides };
}
