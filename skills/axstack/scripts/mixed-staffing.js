// Mixed whole-task staffing: requirements come from the run-pinned role snapshot;
// each destination resolves them with the ordinary dispatch resolver against its own
// catalog. A destination's own selected role snapshot may add explicit
// providerInstanceId pins; nothing else may differ. No I/O or state.
import { offered } from './t3-catalog.js';
import { resolveModel } from './resolve-models.js';

const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha256 = (v) => new Bun.CryptoHasher('sha256').update(v).digest('hex');
// The accepted mixed preset (r4 §2): Opus High author, independent Sol High reviewer.
const REQUIRED = {
  author: { id: 'axstack-author', provider: 'claude', model: 'claude-opus-5-5', effort: 'high' },
  reviewer: { id: 'axstack-reviewer-primary', provider: 'codex', modelClass: 'sol', effort: 'high' },
};
const ADVISER = /^axstack-(?:advisor-[a-z]+|escalation-[a-z]+)$/;
// Mirrors dispatch-plan's mode gate: full access, or Claude's bypassPermissions.
const MODES = { codex: ['full-access'], claude: ['full-access', 'bypassPermissions'] };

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

// One role -> this host's exact pin through the same resolver and arguments as
// dispatch-plan (plus the class check), then executable in full access here.
function resolveRole(catalog, role, serverVersion) {
  if (!role || !MODES[role.provider]?.includes(role.modeId)) return null;
  if (Object.hasOwn(role, 'providerInstanceId') && (typeof role.providerInstanceId !== 'string' || !role.providerInstanceId.trim())) return null;
  let r;
  try {
    r = resolveModel(catalog, { provider: role.provider, effort: role.thinkingOptionId, excluded: [],
      ...(typeof role.model === 'string' ? { model: role.model } : {}),
      ...(typeof role.modelClass === 'string' ? { class: role.modelClass } : {}),
      ...(Object.hasOwn(role, 'providerInstanceId') ? { instance: role.providerInstanceId } : {}) });
  } catch { return null; }
  const pin = { providerInstanceId: r.providerInstanceId, model: r.model,
    options: { [r.effortOption.id]: r.effortOption.value }, runtimeMode: 'full-access' };
  return offered(catalog, pin, serverVersion) ? pin : null;
}

const fits = (role, required) => role?.provider === required.provider && role.thinkingOptionId === required.effort
  && (required.model ? role.model === required.model : role.modelClass === required.modelClass);
// A historical global pin may restate a host pin's model and options, never weaken
// them, and never chooses the instance.
const restates = (pin, global) => global === undefined || (record(global) && global.model === pin.model
  && record(global.options) && JSON.stringify(Object.entries(global.options).sort()) === JSON.stringify(Object.entries(pin.options).sort()));
const withoutPins = (roles) => JSON.stringify(roles.map(({ providerInstanceId, ...rest }) => rest));

// Snapshot admission for one destination of a mixed plan, shared by pre-ranking
// eligibility and the launch binder. Run roles with any explicit providerInstanceId
// are pinned for their own host; another destination is admitted only with its own
// validated snapshot. The origin's own snapshot is the run snapshot. Unpinned runs
// admit the canonical fallback.
// runRoles: the run snapshot's roles array; hasOwnSnapshot: the destination supplied
// its own validated snapshot (or is the origin).
export function snapshotAdmission(runRoles, hasOwnSnapshot) {
  if (!Array.isArray(runRoles)) return { admitted: false, reason: 'role-snapshot-schema' };
  if (hasOwnSnapshot === true || !runRoles.some((r) => Object.hasOwn(r ?? {}, 'providerInstanceId'))) {
    return { admitted: true, reason: null };
  }
  return { admitted: false, reason: 'destination-role-snapshot-required' };
}

// Returns { state: pass|fail|unknown, evidence } for one destination. `own` is that
// destination's selected role snapshot, if supplied; it must match the run roles
// except for providerInstanceId. Without it, run-pinned instance metadata is dropped
// and the canonical instances bind, unless the run roles carry pins (see snapshotAdmission).
export function mixedStaffing(snapshot, staffing, catalog, serverVersion, own = null) {
  if (!snapshot) return { state: 'unknown', evidence: { reason: 'role-snapshot-missing' } };
  const evidence = { roleSnapshotDigest: snapshot.digest, destinationRoleSnapshotDigest: own?.digest ?? null, preset: snapshot.preset ?? null };
  if (snapshot.preset !== 'mixed' || (own && own.preset !== 'mixed')) return { state: 'fail', evidence: { ...evidence, reason: 'role-snapshot-not-mixed' } };
  const admission = snapshotAdmission(snapshot.roles, !!own);
  if (!admission.admitted) return { state: 'unknown', evidence: { ...evidence, reason: admission.reason } };
  if (own && withoutPins(own.roles) !== withoutPins(snapshot.roles)) {
    return { state: 'fail', evidence: { ...evidence, reason: 'destination-roles-differ' } };
  }
  const roles = own ? own.roles : snapshot.roles.map(({ providerInstanceId, ...rest }) => rest);
  const role = (id) => { const r = roles.filter((v) => v?.id === id); return r.length === 1 ? r[0] : null; };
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
