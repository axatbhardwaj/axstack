// Sanitized quota fixtures. Shapes mirror hub-usage.js accounts and agy `/usage` buckets.
export const NOW = Date.parse('2026-12-12T12:00:00Z');
export const iso = (ms) => new Date(ms).toISOString();
const hours = (h) => iso(NOW + h * 3600000);

// Default 84h left of a 168h week: steady weekly pace 100%/168h, so quotaPressure = (100 - used) / 50.
export const weekly = (used, left = 84, id = 'seven_day') => ({ id, kind: 'weekly', label: id, usedPercent: used,
  ...(left === null ? {} : { resetsAt: hours(left) }), windowDurationMins: 10080 });
export const session = (used, left = 2.5) => ({ id: 'five_hour', kind: 'session', label: 'five_hour', usedPercent: used,
  ...(left === null ? {} : { resetsAt: hours(left) }), windowDurationMins: 300 });
export const scoped = (name, used, left = 84) => ({ id: `seven_day_${name.toLowerCase()}`, kind: 'weekly',
  label: `Weekly · ${name}`, usedPercent: used, resetsAt: hours(left), windowDurationMins: 10080 });

// Hub seats without a 5h window carry the corroboration hub-usage.js emits for verified weekly-only responses.
export const WEEKLY_ONLY = { claudeAgent: 'verified Claude weekly-only response', codex: 'verified Codex weekly-only response' };
const corroborate = (driver, windows) => (WEEKLY_ONLY[driver] && !windows.some((w) => w?.kind === 'session')
  ? { notApplicable: { session: WEEKLY_ONLY[driver] } } : {});
export const account = (id, driver, windows, extra = {}) => ({ id, driver, attempt: { at: iso(NOW), ok: true }, ...extra,
  usageLimits: { checkedAt: iso(NOW), windows, ...corroborate(driver, windows) } });
// The same seat without corroboration: a missing 5h window is then corrupt telemetry.
export const uncorroborated = (id, driver, windows, extra = {}) => ({ id, driver, ...extra,
  usageLimits: { checkedAt: iso(NOW), windows } });
export const failed = (id, driver, extra = {}) => ({ id, driver, ...extra,
  usageLimits: { checkedAt: iso(NOW), windows: [], unavailable: { reason: 'probeFailed' } } });

// Live io shape (2026-12): two weekly-only Claude seats and two weekly-only Codex seats.
export const liveIo = () => [
  account('c1', 'claudeAgent', [weekly(100), scoped('Fable', 60)], { email: 'seat1@example.test' }),
  account('c2', 'claudeAgent', [weekly(42), scoped('Fable', 34)], { email: 'seat2@example.test' }),
  account('x1', 'codex', [weekly(20, 84, 'primary')], { workspaceId: 'ws-1' }),
  account('x2', 'codex', [weekly(16, 84, 'primary')], { workspaceId: 'ws-2' }),
];

export const hub = (accounts, checkedAt = NOW) => ({ id: 'hub', kind: 'cliproxy', checkedAt: iso(checkedAt), accounts });

// agy `/usage` groups. The 3p buckets describe Claude/GPT via Antigravity and never pace Google.
export const agy = ({ neonWeekly = null, threeP = true } = {}) => ({ id: 'agy', kind: 'antigravity', checkedAt: iso(NOW),
  groups: [
    ...(neonWeekly === null ? [] : [{ name: 'Gemini Models', buckets: [
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: neonWeekly, reset_time: hours(84) },
      { id: 'gemini-5h', window: '5h', remaining_fraction: 0.8, reset_time: hours(2) }] }]),
    ...(threeP ? [{ name: 'Claude and GPT models', buckets: [
      { id: '3p-weekly', window: 'weekly', remaining_fraction: 0, reset_time: '1970-01-01T00:00:00Z' },
      { id: '3p-5h', window: '5h', remaining_fraction: 0, reset_time: '1970-01-01T00:00:00Z' }] }] : []),
  ] });

export const settings = () => ({
  defaultModelSelection: { instanceId: 'antigravity', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'high' }] },
  providerInstances: { claudeAgent: { driver: 'claudeAgent', enabled: true }, codex: { driver: 'codex', enabled: true },
    antigravity: { driver: 'antigravity', enabled: true } },
  projectSettingsOverrides: { project: { defaultModelSelection: { instanceId: 'custom', model: 'keep' } } },
  unrelated: { secret: 'fixture-secret' },
});

const models = {
  claudeAgent: ['effort', ['claude-opus-5-6', 'claude-fable-5-2', 'claude-haiku-5-5', 'claude-sonnet-5-6']],
  codex: ['reasoningEffort', ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna', 'gpt-6.1-terra']],
  antigravity: ['thought_level', ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-helium']],
};
export const catalogs = (omit = []) => Object.entries(models).map(([driver, [option, slugs]]) => ({
  instanceId: driver, driver, checkedAt: iso(NOW), enabled: true, installed: true, status: 'ready',
  models: slugs.filter((slug) => !omit.includes(slug)).map((slug) => ({ slug, capabilities: { optionDescriptors: [
    { id: option, options: ['low', 'medium', 'high', 'xhigh'].map((id) => ({ id })) }] } })) }));
