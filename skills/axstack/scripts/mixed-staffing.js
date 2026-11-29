// Mixed whole-task staffing derived from the run-pinned role snapshot and resolved
// against one destination's own catalog. No I/O or state.
import { executable, offered, optionValues } from './t3-catalog.js';

const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha256 = (v) => new Bun.CryptoHasher('sha256').update(v).digest('hex');
const DRIVER = { claude: 'claudeAgent', codex: 'codex' };
const EFFORT_IDS = ['reasoningEffort', 'effort', 'thought_level'];
// The accepted mixed preset (r4 §2): Opus High author, independent Sol High reviewer.
const REQUIRED = {
  author: { id: 'axstack-author', provider: 'claude', model: 'claude-opus-5-5', effort: 'high' },
  reviewer: { id: 'axstack-reviewer-primary', provider: 'codex', modelClass: 'sol', effort: 'high' },
};
const ADVISER = /^axstack-(?:advisor-[a-z]+|escalation-[a-z]+)$/;

// Exact snapshot bytes and digest; malformed or mismatched input is an error.
export function parseRoleSnapshot(snapshot) {
  if (snapshot === undefined) return null;
  if (!record(snapshot) || typeof snapshot.text !== 'string' || typeof snapshot.digest !== 'string') throw new Error('role-snapshot-schema');
  if (sha256(snapshot.text) !== snapshot.digest) throw new Error('role-snapshot-digest');
  let parsed;
  try { parsed = JSON.parse(snapshot.text); } catch { throw new Error('role-snapshot-json'); }
  if (parsed?.version !== 1 || !Array.isArray(parsed.roles)) throw new Error('role-snapshot-schema');
  return { ...parsed, digest: snapshot.digest };
}

const versionOf = (id, pattern) => id.match(pattern)[1].split(/[.-]/).map(Number);
const compare = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0); return 0; };

// One role -> this host's exact pin: exactly one executable instance of the provider
// offering the role model (or the newest model of its class) with the role effort advertised.
function resolveRole(catalog, role, serverVersion) {
  const driverKind = DRIVER[role?.provider];
  const pattern = typeof role?.model === 'string' ? null : typeof role?.modelClass === 'string' && /^[a-z]+$/.test(role.modelClass)
    ? (role.provider === 'codex' ? new RegExp(`^gpt-(\\d+(?:\\.\\d+)*)-${role.modelClass}$`) : new RegExp(`^claude-${role.modelClass}-(\\d+-\\d+)$`)) : null;
  if (!driverKind || (!pattern && typeof role?.model !== 'string')) return null;
  const candidates = [];
  for (const p of Array.isArray(catalog?.providers) ? catalog.providers : []) {
    if (p?.driverKind !== driverKind || !executable(catalog, p.providerInstanceId, 'full-access', serverVersion)) continue;
    for (const m of Array.isArray(p.models) ? p.models : []) {
      if (pattern ? pattern.test(m?.id ?? '') : m?.id === role.model) candidates.push({ provider: p, model: m });
    }
  }
  const newest = pattern ? candidates.map((c) => c.model.id).sort((a, b) => compare(versionOf(b, pattern), versionOf(a, pattern)))[0] : role.model;
  const chosen = candidates.filter((c) => c.model.id === newest);
  if (chosen.length !== 1) return null;
  const { provider, model } = chosen[0];
  const effortId = EFFORT_IDS.find((id) => optionValues(model, id).includes(role.thinkingOptionId));
  if (!effortId) return null;
  const pin = { providerInstanceId: provider.providerInstanceId, model: model.id,
    options: { [effortId]: role.thinkingOptionId }, runtimeMode: 'full-access' };
  return offered(catalog, pin, serverVersion) ? pin : null;
}

const fits = (role, required) => role?.provider === required.provider && role.thinkingOptionId === required.effort
  && (required.model ? role.model === required.model : role.modelClass === required.modelClass);
// A historical global pin may restate a host pin (instance aside), never weaken it.
const restates = (pin, global) => global === undefined || (record(global) && global.model === pin.model
  && record(global.options) && JSON.stringify(Object.entries(global.options).sort()) === JSON.stringify(Object.entries(pin.options).sort()));

// Returns { state: pass|fail|unknown, evidence } for one destination.
export function mixedStaffing(snapshot, staffing, catalog, serverVersion) {
  if (!snapshot) return { state: 'unknown', evidence: { reason: 'role-snapshot-missing' } };
  const evidence = { roleSnapshotDigest: snapshot.digest, preset: snapshot.preset ?? null };
  const role = (id) => { const r = snapshot.roles.filter((v) => v?.id === id); return r.length === 1 ? r[0] : null; };
  if (snapshot.preset !== 'mixed') return { state: 'fail', evidence: { ...evidence, reason: 'role-snapshot-not-mixed' } };
  for (const [name, required] of Object.entries(REQUIRED)) {
    if (!fits(role(required.id), required)) return { state: 'fail', evidence: { ...evidence, reason: `${name}-role-not-accepted` } };
  }
  const advisers = staffing?.advisers ?? [];
  if (!Array.isArray(advisers) || !advisers.every((id) => typeof id === 'string' && ADVISER.test(id) && role(id))) {
    return { state: 'fail', evidence: { ...evidence, reason: 'adviser-roles-invalid' } };
  }
  const pins = { author: resolveRole(catalog, role(REQUIRED.author.id), serverVersion),
    reviewer: resolveRole(catalog, role(REQUIRED.reviewer.id), serverVersion),
    advisers: advisers.map((id) => resolveRole(catalog, role(id), serverVersion)) };
  // REQUIRED keeps author and reviewer on different providers (independent review).
  const resolved = pins.author && pins.reviewer && pins.advisers.every(Boolean);
  const restated = resolved && restates(pins.author, staffing?.author) && restates(pins.reviewer, staffing?.reviewer);
  return { state: resolved && restated ? 'pass' : 'fail',
    evidence: { ...evidence, pins, ...(resolved && !restated ? { reason: 'global-pin-differs' } : {}) } };
}
