// V2 single-policy role contract: 7 quota roles + axstack-council.
// Mirrors skills/axstack/scripts/model-binding.js and quota-pick.js ROLES
// without importing skills/ so src/ ships standalone (model-binding-parity.test.js).

export const QUOTA_ROLE_IDS = Object.freeze([
  'axstack-owner',
  'axstack-driver',
  'axstack-author',
  'axstack-reviewer',
  'axstack-scout',
  'axstack-verifier',
  'axstack-sweeper',
]);

export const COUNCIL_ROLE_ID = 'axstack-council';
export const COUNCIL_MODES = Object.freeze(['fast-council', 'arena-judge']);

export const V2_ROLE_IDS = Object.freeze([...QUOTA_ROLE_IDS, COUNCIL_ROLE_ID]);
const V2_ROLE_SET = new Set(V2_ROLE_IDS);

export const ALLOWED_EFFORTS = Object.freeze(['medium', 'high']);
export const HAIKU_EFFORTS = Object.freeze(['medium']);

export const ANTIGRAVITY_BINDINGS = Object.freeze({
  'gemini-4-neon': Object.freeze(['medium', 'high']),
});

const MIXED_PROVIDERS = new Set(['codex', 'claude', 'antigravity']);
const CLASS_PROVIDERS = Object.freeze({
  fable: 'claude', opus: 'claude', haiku: 'claude',
  astra: 'codex', sol: 'codex',
});
// The provider that serves each model family, so that a proxy never serves another lab's model.
const FAMILY_PROVIDERS = Object.freeze({ claude: 'claude', codex: 'codex', google: 'antigravity' });
const COUNCIL_LAB_FAMILY = Object.freeze({
  claude: 'claude',
  google: 'google',
  openai: 'codex',
});
const ASTRA_MEDIUM_ROLES = new Set(['axstack-scout', 'axstack-verifier']);
const CODING_NEON_HIGH_ROLES = new Set([
  'axstack-owner', 'axstack-driver', 'axstack-author', 'axstack-reviewer',
]);
const HIGH_ROLES = new Set(['axstack-owner', 'axstack-driver', 'axstack-reviewer']);

/** Allowed efforts for a model under v2 policy, or null when the model is banned. */
export function allowedEfforts(model, modelClass = null) {
  if ((typeof model === 'string' && /^claude-sonnet-/.test(model)) || modelClass === 'sonnet') return null;
  if ((typeof model === 'string' && /^claude-haiku-/.test(model)) || modelClass === 'haiku') return HAIKU_EFFORTS;
  return ALLOWED_EFFORTS;
}

/** Model family by model ID, independent of the provider that serves it. */
export function modelFamily(model) {
  if (typeof model !== 'string') return null;
  if (model === 'gemini-4-neon') return 'google';
  if (model.startsWith('claude-')) return 'claude';
  if (model.startsWith('gpt-')) return 'codex';
  if (model.startsWith('grok-')) return 'grok';
  return null;
}

/** Role family from its model pin, else its model class; never the serving provider. */
export function roleFamily(role) {
  const modelClass = role?.modelClass;
  return modelFamily(role?.model)
    ?? (typeof modelClass === 'string' && Object.hasOwn(CLASS_PROVIDERS, modelClass) ? CLASS_PROVIDERS[modelClass] : null);
}

export function deriveModelClass(model) {
  if (typeof model !== 'string') return null;
  return model.match(/^gpt-(\d+(?:\.\d+)*)-(astra|sol|luna|terra)$/)?.[2]
    ?? model.match(/^claude-(fable|opus|sonnet|haiku)-/)?.[1]
    ?? null;
}

const roleClass = (role) => role?.modelClass ?? deriveModelClass(role?.model);

function assertEffortCeiling(id, model, modelClass, effort) {
  const allowed = allowedEfforts(model, modelClass);
  if (allowed === null) {
    throw new Error(`invalid bundle roles: ${id} Sonnet models are banned in v2`);
  }
  if (effort !== undefined && !allowed.includes(effort)) {
    throw new Error(
      `invalid bundle roles: ${id} effort ${JSON.stringify(effort)} exceeds v2 ceiling (allowed: ${allowed.join(', ')})`,
    );
  }
}

function assertAntigravityRole(role, hasClass) {
  if (hasClass) throw new Error(`invalid bundle roles: ${role.id} Antigravity takes no modelClass`);
  if (role.modeId !== 'full-access') {
    throw new Error(`invalid bundle roles: ${role.id} Antigravity requires modeId full-access`);
  }
  const efforts = Object.hasOwn(ANTIGRAVITY_BINDINGS, role.model) ? ANTIGRAVITY_BINDINGS[role.model] : null;
  if (!efforts) {
    throw new Error(
      `invalid bundle roles: ${role.id} Antigravity requires an exact pin: ${Object.keys(ANTIGRAVITY_BINDINGS).join(', ')}`,
    );
  }
  if (!efforts.includes(role.thinkingOptionId)) {
    throw new Error(
      `invalid bundle roles: ${role.id} Antigravity ${role.model} requires thought_level ${efforts.join(' or ')}`,
    );
  }
}

function assertModelClass(id, provider, model, modelClass) {
  if (typeof modelClass !== 'string' || !Object.hasOwn(CLASS_PROVIDERS, modelClass)) {
    throw new Error(`invalid bundle roles: ${id} has an unsupported modelClass`);
  }
  if (provider !== CLASS_PROVIDERS[modelClass]) {
    throw new Error(`invalid bundle roles: ${id} model class does not match provider`);
  }
  if (typeof model === 'string' && deriveModelClass(model) !== modelClass) {
    throw new Error(`invalid bundle roles: ${id} model pin does not match model class`);
  }
}

function assertCouncilConfig(role) {
  const cfg = role.council;
  if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) {
    throw new Error(`invalid bundle roles: ${role.id} council must be an object`);
  }
  if (!Array.isArray(cfg.modes) || cfg.modes.length === 0 ||
    cfg.modes.some((mode) => !COUNCIL_MODES.includes(mode))) {
    throw new Error(`invalid bundle roles: ${role.id} council modes must use ${COUNCIL_MODES.join(', ')}`);
  }
  if (!Array.isArray(cfg.seats) || cfg.seats.length !== 3) {
    throw new Error(`invalid bundle roles: ${role.id} council requires exactly 3 blind high seats`);
  }
  const labs = new Set();
  const families = new Set();
  for (const seat of cfg.seats) {
    if (!seat || typeof seat !== 'object' || Array.isArray(seat)) {
      throw new Error(`invalid bundle roles: ${role.id} every council seat must be an object`);
    }
    if (!Object.hasOwn(COUNCIL_LAB_FAMILY, seat.lab) || labs.has(seat.lab)) {
      throw new Error(`invalid bundle roles: ${role.id} council seats must cover claude, google, openai once each`);
    }
    labs.add(seat.lab);
    if (!MIXED_PROVIDERS.has(seat.provider)) {
      throw new Error(`invalid bundle roles: ${role.id} council seat ${seat.lab} has unsupported provider`);
    }
    if (typeof seat.model !== 'string' || seat.model.trim() === '') {
      throw new Error(`invalid bundle roles: ${role.id} council seat ${seat.lab} requires a model`);
    }
    if (seat.thinkingOptionId !== 'high') {
      throw new Error(`invalid bundle roles: ${role.id} council seat ${seat.lab} requires high effort`);
    }
    assertEffortCeiling(`${role.id}[${seat.lab}]`, seat.model, seat.modelClass, seat.thinkingOptionId);
    if (seat.provider === 'antigravity') {
      assertAntigravityRole({ ...seat, id: `${role.id}[${seat.lab}]` }, Object.hasOwn(seat, 'modelClass'));
    } else if (Object.hasOwn(seat, 'modelClass')) {
      assertModelClass(`${role.id}[${seat.lab}]`, seat.provider, seat.model, seat.modelClass);
    }
    const family = roleFamily(seat);
    if (family !== COUNCIL_LAB_FAMILY[seat.lab] || families.has(family)) {
      throw new Error(`invalid bundle roles: ${role.id} council seats must use 3 distinct model families matching their labs`);
    }
    families.add(family);
    if (seat.fallbackModel !== undefined) {
      if (typeof seat.fallbackModel !== 'string' || seat.fallbackModel.trim() === '') {
        throw new Error(`invalid bundle roles: ${role.id} council seat ${seat.lab} fallbackModel must be a non-empty string`);
      }
      assertEffortCeiling(`${role.id}[${seat.lab}].fallbackModel`, seat.fallbackModel, null, seat.thinkingOptionId);
      if (modelFamily(seat.fallbackModel) !== family) {
        throw new Error(`invalid bundle roles: ${role.id} council seat ${seat.lab} fallbackModel must match seat family`);
      }
    }
  }
}

export function assertBundleRoles(roles) {
  if (!Array.isArray(roles) || roles.length === 0) {
    throw new Error('invalid bundle roles: expected a non-empty roles array');
  }
  const ids = new Set();
  for (const role of roles) {
    if (!role || typeof role !== 'object' || Array.isArray(role)) {
      throw new Error('invalid bundle roles: every role must be an object');
    }
    for (const field of ['id', 'name', 'provider']) {
      if (typeof role[field] !== 'string' || role[field].trim() === '') {
        throw new Error(`invalid bundle roles: every role needs a non-empty ${field} string`);
      }
    }
    if (!role.id.startsWith('axstack-')) {
      throw new Error('invalid bundle roles: every role needs a namespaced axstack-* id');
    }
    if (!V2_ROLE_SET.has(role.id)) {
      throw new Error(`invalid bundle roles: unknown or legacy v1 role ID ${role.id}; v2 roles are ${V2_ROLE_IDS.join(', ')}`);
    }
    if (ids.has(role.id)) throw new Error(`invalid bundle roles: duplicate role ID ${role.id}`);
    ids.add(role.id);
    if (Object.hasOwn(role, 'failover')) {
      throw new Error(`invalid bundle roles: ${role.id} failover is removed in v2`);
    }
    if (!MIXED_PROVIDERS.has(role.provider)) {
      throw new Error(`invalid bundle roles: ${role.id} unsupported provider ${JSON.stringify(role.provider)}`);
    }
    const hasClass = Object.hasOwn(role, 'modelClass');
    if (hasClass) assertModelClass(role.id, role.provider, role.model, role.modelClass);
    if (!hasClass && !Object.hasOwn(role, 'model')) {
      throw new Error('invalid bundle roles: model must be a non-empty string or explicit null');
    }
    if (Object.hasOwn(role, 'model') && role.model !== null && (typeof role.model !== 'string' || role.model.trim() === '')) {
      throw new Error('invalid bundle roles: model must be a non-empty string or explicit null');
    }
    for (const field of ['icon', 'color', 'modeId', 'thinkingOptionId', 'notes']) {
      if (role[field] !== undefined && typeof role[field] !== 'string') {
        throw new Error(`invalid bundle roles: ${field} must be a string when present`);
      }
    }
    if (
      role.featureValues !== undefined &&
      (typeof role.featureValues !== 'object' || role.featureValues === null || Array.isArray(role.featureValues))
    ) {
      throw new Error('invalid bundle roles: featureValues must be an object when present');
    }
    assertEffortCeiling(role.id, role.model, role.modelClass, role.thinkingOptionId);
    if (role.provider === 'antigravity') assertAntigravityRole(role, hasClass);
    const family = modelFamily(role.model);
    if (family && FAMILY_PROVIDERS[family] !== role.provider) {
      throw new Error(`invalid bundle roles: ${role.id} model family does not match provider`);
    }
    if (Object.hasOwn(role, 'council')) {
      if (role.id !== COUNCIL_ROLE_ID) {
        throw new Error(`invalid bundle roles: ${role.id} cannot declare council configuration`);
      }
      assertCouncilConfig(role);
    }
  }
}

function distinctFamilies(a, b) {
  const families = [roleFamily(a), roleFamily(b)];
  return !families.includes(null) && families[0] !== families[1];
}

export function assessRoleReadiness(roles, preset) {
  if (preset !== 'mixed') {
    throw new Error(`cannot assess readiness for unknown preset: ${preset} (v2 supports only mixed)`);
  }
  if (!Array.isArray(roles) || roles.length === 0) {
    return { ready: false, gaps: ['expected a non-empty roles array'] };
  }
  const gaps = [];
  const validRoles = [];
  for (const role of roles) {
    if (!role || typeof role !== 'object' || Array.isArray(role)) {
      gaps.push('invalid role entry: expected an object');
      continue;
    }
    if (typeof role.id === 'string' && !V2_ROLE_SET.has(role.id)) {
      gaps.push(`retired or unknown v1 role remains: ${role.id}`);
      continue;
    }
    try {
      assertBundleRoles([role]);
      validRoles.push(role);
    } catch (error) {
      gaps.push(error.message);
    }
  }
  const seen = new Set();
  for (const role of validRoles) {
    if (seen.has(role.id)) gaps.push(`duplicate role ID: ${role.id}`);
    seen.add(role.id);
    if (!Object.hasOwn(role, 'modelClass') && (typeof role.model !== 'string' || role.model.trim() === '')) {
      gaps.push(`${role.id} requires a configured model`);
    }
    if (CODING_NEON_HIGH_ROLES.has(role.id) && role.model === 'gemini-4-neon' && role.thinkingOptionId !== 'high') {
      gaps.push(`${role.id} must not bind gemini-4-neon below high`);
    }
    // Sol writes routine changes only, so that it never reviews, drives or sweeps.
    if (role.id !== 'axstack-author' && roleClass(role) === 'sol') {
      gaps.push(`${role.id} may bind Sol only as axstack-author`);
    }
    // Owner, driver and formal review run at high, so that a medium or Haiku seat never decides alone.
    if (HIGH_ROLES.has(role.id) && role.thinkingOptionId !== 'high') {
      gaps.push(`${role.id} requires high effort`);
    }
    // Only an explicit complex author runs Astra medium, so that routine Sol writing stays at high.
    if (role.id === 'axstack-author' && role.thinkingOptionId !== 'high'
      && !(roleClass(role) === 'astra' && role.thinkingOptionId === 'medium')) {
      gaps.push('axstack-author requires high effort except Astra medium');
    }
    // Video verification switches to Astra high at dispatch, so that the installed binding stays medium.
    if (ASTRA_MEDIUM_ROLES.has(role.id)
      && (role.provider !== 'codex' || roleClass(role) !== 'astra' || role.thinkingOptionId !== 'medium')) {
      gaps.push(`${role.id} requires Codex Astra at medium effort`);
    }
    if (role.id === 'axstack-sweeper' && role.thinkingOptionId && role.thinkingOptionId !== 'medium') {
      gaps.push('axstack-sweeper requires medium effort');
    }
    if (role.id === COUNCIL_ROLE_ID && role.thinkingOptionId && role.thinkingOptionId !== 'high') {
      gaps.push('axstack-council requires high effort');
    }
  }
  const byId = new Map(validRoles.map((role) => [role.id, role]));
  const author = byId.get('axstack-author');
  const reviewer = byId.get('axstack-reviewer');
  if (author && reviewer && !distinctFamilies(author, reviewer)) {
    gaps.push('axstack-reviewer must use a distinct model family from axstack-author');
  }
  return { ready: gaps.length === 0, gaps };
}

export function installedRoleBytes(preset, roles) {
  return Buffer.from(JSON.stringify({ version: 1, preset, roles }, null, 2) + '\n');
}

export function assessInstalledRoleSnapshot(bytes, expectedPreset, expectedRoles) {
  let snapshot;
  try {
    snapshot = JSON.parse(bytes.toString());
  } catch {
    return { ready: false, gaps: ['installed axstack/roles.json is not valid JSON'] };
  }
  if (snapshot?.version !== 1 || snapshot?.preset !== expectedPreset || !Array.isArray(snapshot?.roles)) {
    return {
      ready: false,
      gaps: [`installed role snapshot must be version 1 for preset ${expectedPreset}`],
    };
  }
  try {
    assertBundleRoles(expectedRoles);
    const installedIds = new Set(snapshot.roles.filter((role) => role?.id).map((role) => role.id));
    const expectedIds = new Set(expectedRoles.map((role) => role.id));
    const gaps = [];
    for (const role of expectedRoles) {
      if (!installedIds.has(role.id)) gaps.push(`missing selected bundle role: ${role.id}`);
    }
    for (const role of snapshot.roles) {
      if (role?.id && !expectedIds.has(role.id)) gaps.push(`unexpected installed role: ${role.id}`);
    }
    const readiness = assessRoleReadiness(snapshot.roles, expectedPreset);
    for (const gap of readiness.gaps) {
      if (!gaps.includes(gap)) gaps.push(gap);
    }
    return { ready: gaps.length === 0, gaps };
  } catch (error) {
    return { ready: false, gaps: [error.message] };
  }
}
