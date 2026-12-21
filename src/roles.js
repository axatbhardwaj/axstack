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
// Council is always judged, so that no preset can install an unjudged mode.
export const COUNCIL_MODES = Object.freeze(['judged']);
// Mirrors quota-pick.js COUNCIL_PHASES: proposal models per lab and effort for each phase.
const phase = (effort, claude, openai, google) => Object.freeze({ effort, models: Object.freeze({ claude, openai, google }) });
export const COUNCIL_PHASE_MODELS = Object.freeze({
  scout: phase('medium', 'claude-haiku-5-5', 'gpt-6-luna', 'gemini-helium'),
  research: phase('medium', 'claude-sonnet-5-6', 'gpt-6.2-sol', 'gemini-helium'),
  'budget-research': phase('medium', 'claude-haiku-5-5', 'gpt-6.1-terra', 'gemini-helium'),
  alignment: phase('high', 'claude-opus-5-6', 'gpt-6.3-astra', 'gemini-4-neon'),
  spec: phase('high', 'claude-fable-5-2', 'gpt-6.3-astra', 'gemini-4-neon'),
  tickets: phase('high', 'claude-opus-5-6', 'gpt-6.3-astra', 'gemini-4-neon'),
  recovery: phase('high', 'claude-fable-5-2', 'gpt-6.3-astra', 'gemini-4-neon'),
});

export const V2_ROLE_IDS = Object.freeze([...QUOTA_ROLE_IDS, COUNCIL_ROLE_ID]);
const V2_ROLE_SET = new Set(V2_ROLE_IDS);

export const ALLOWED_EFFORTS = Object.freeze(['medium', 'high']);
const MEDIUM_ONLY = Object.freeze(['medium']);
export const HAIKU_EFFORTS = MEDIUM_ONLY;

export const ANTIGRAVITY_BINDINGS = Object.freeze({
  'gemini-4-neon': Object.freeze(['medium', 'high']),
});

const MIXED_PROVIDERS = new Set(['codex', 'claude', 'antigravity']);
const CLASS_PROVIDERS = Object.freeze({
  fable: 'claude', opus: 'claude', haiku: 'claude',
  astra: 'codex', sol: 'codex', luna: 'codex', terra: 'codex',
});
// The provider that serves each model family, so that a proxy never serves another lab's model.
const FAMILY_PROVIDERS = Object.freeze({ claude: 'claude', codex: 'codex', google: 'antigravity' });

// Every model Axstack binds, by exact provider, model pin and class, so that a prefix or proxy never matches.
export const BINDINGS = Object.freeze({
  neon: Object.freeze({ provider: 'antigravity', model: 'gemini-4-neon' }),
  astra: Object.freeze({ provider: 'codex', model: 'gpt-6.3-astra', modelClass: 'astra' }),
  sol: Object.freeze({ provider: 'codex', model: 'gpt-6.2-sol', modelClass: 'sol' }), // axstack-author only
  opus: Object.freeze({ provider: 'claude', model: 'claude-opus-5-6', modelClass: 'opus' }),
  fable: Object.freeze({ provider: 'claude', model: 'claude-fable-5-2', modelClass: 'fable' }),
  haiku: Object.freeze({ provider: 'claude', model: 'claude-haiku-5-5', modelClass: 'haiku' }),
  luna: Object.freeze({ provider: 'codex', model: 'gpt-6-luna', modelClass: 'luna' }), // axstack-scout only
});

// The only installed binding and effort each role accepts, mirroring the quota-pick pools,
// so that readiness and install hold any binding dispatch would never pick.
export const ROLE_BINDINGS = Object.freeze({
  'axstack-owner': Object.freeze(['neon high', 'astra high', 'opus high', 'opus medium']),
  'axstack-driver': Object.freeze(['astra high', 'opus high', 'opus medium', 'neon high']),
  'axstack-author': Object.freeze(['sol high', 'astra high', 'opus high', 'neon high', 'astra medium']),
  'axstack-reviewer': Object.freeze(['neon high', 'astra high', 'opus high']),
  'axstack-scout': Object.freeze(['luna medium']),
  'axstack-verifier': Object.freeze(['astra medium']),
  'axstack-sweeper': Object.freeze(['neon medium', 'opus medium', 'astra medium', 'haiku medium']),
  'axstack-council': Object.freeze(['fable high', 'opus high']),
});

// Each Council lab seats one exact high binding, so that only that lab's own model takes a seat.
export const COUNCIL_SEAT_BINDINGS = Object.freeze({
  claude: Object.freeze(['fable high', 'opus high']),
  google: Object.freeze(['neon high']),
  openai: Object.freeze(['astra high']),
});
// Only the Claude seat degrades, and only to Opus, so that a gated Fable keeps its lab.
const COUNCIL_FALLBACK = Object.freeze({ claude: BINDINGS.opus.model });

/**
 * Binding name and effort of a role or seat row, like "astra high", or null when unsupported.
 * A row pins an exact model, a class, or both; a class alone resolves to its one model.
 */
export function bindingOf(row) {
  if (typeof row?.thinkingOptionId !== 'string') return null;
  const pinned = row?.model !== undefined && row?.model !== null;
  const hasClass = row?.modelClass !== undefined && row?.modelClass !== null;
  const name = Object.keys(BINDINGS).find((key) => {
    const binding = BINDINGS[key];
    return row?.provider === binding.provider
      && (pinned ? row.model === binding.model : hasClass)
      && (!hasClass || row.modelClass === binding.modelClass);
  });
  return name ? `${name} ${row.thinkingOptionId}` : null;
}

// Spell out provider and model for a binding entry, so that a gap names the exact target.
function describeBindings(entries) {
  return entries.map((entry) => {
    const [name, effort] = entry.split(' ');
    return `${BINDINGS[name].provider} ${BINDINGS[name].model} ${effort}`;
  }).join(', ');
}

/** Allowed efforts for a model under v2 policy, or null when the model is banned. */
export function allowedEfforts(model, modelClass = null) {
  if ((typeof model === 'string' && /^claude-sonnet-/.test(model)) || modelClass === 'sonnet') return null;
  if ((typeof model === 'string' && /^claude-haiku-/.test(model)) || modelClass === 'haiku') return HAIKU_EFFORTS;
  if (typeof model === 'string' && model.startsWith('gemini-') && !modelFamily(model)) return null;
  if (model === 'gemini-helium') return MEDIUM_ONLY;
  return ALLOWED_EFFORTS;
}

/** Model family by model ID, independent of the provider that serves it. */
export function modelFamily(model) {
  if (typeof model !== 'string') return null;
  if (model === 'gemini-4-neon' || model === 'gemini-helium' || model === 'gemini-4-hydrogen') return 'google';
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

function antigravityPinError(id) {
  const pins = Object.keys(ANTIGRAVITY_BINDINGS).join(', ');
  return new Error(`invalid bundle roles: ${id} Antigravity requires an exact pin: ${pins}`);
}

function assertEffortCeiling(id, model, modelClass, effort) {
  const allowed = allowedEfforts(model, modelClass);
  if (allowed === null) {
    if (typeof model === 'string' && model.startsWith('gemini-')) throw antigravityPinError(id);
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
  if (!efforts) throw antigravityPinError(role.id);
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
  if (JSON.stringify(cfg.modes) !== JSON.stringify(COUNCIL_MODES)) {
    throw new Error(`invalid bundle roles: ${role.id} council modes must be exactly ${COUNCIL_MODES.join(', ')}`);
  }
  // Accept existing Hydrogen pins for discovery, because validation must preserve installed choices.
  const expected = { ...COUNCIL_PHASE_MODELS };
  for (const [name, phase] of Object.entries(COUNCIL_PHASE_MODELS)) {
    if (phase.models.google === 'gemini-helium' && cfg.phases?.[name]?.models?.google === 'gemini-4-hydrogen') {
      expected[name] = { ...phase, models: { ...phase.models, google: 'gemini-4-hydrogen' } };
    }
  }
  if (!Bun.deepEquals(cfg.phases, expected, true)) {
    throw new Error(`invalid bundle roles: ${role.id} council phases must match the judged phase table`);
  }
  if (Object.hasOwn(cfg, 'seats') || !Array.isArray(cfg.judges) || cfg.judges.length !== 3) {
    throw new Error(`invalid bundle roles: ${role.id} council requires exactly 3 blind high judges`);
  }
  const labs = new Set();
  for (const seat of cfg.judges) {
    if (!seat || typeof seat !== 'object' || Array.isArray(seat)) {
      throw new Error(`invalid bundle roles: ${role.id} every council seat must be an object`);
    }
    if (typeof seat.lab !== 'string' || !Object.hasOwn(COUNCIL_SEAT_BINDINGS, seat.lab) || labs.has(seat.lab)) {
      throw new Error(`invalid bundle roles: ${role.id} council seats must cover claude, google, openai once each`);
    }
    labs.add(seat.lab);
    // Distinct labs with one exact binding each imply three distinct model families.
    const allowed = COUNCIL_SEAT_BINDINGS[seat.lab];
    if (!allowed.includes(bindingOf(seat))) {
      throw new Error(`invalid bundle roles: ${role.id} council seat ${seat.lab} requires one of: ${describeBindings(allowed)}`);
    }
    if (seat.provider === 'antigravity') {
      assertAntigravityRole({ ...seat, id: `${role.id}[${seat.lab}]` }, Object.hasOwn(seat, 'modelClass'));
    }
    if (seat.fallbackModel !== undefined && seat.fallbackModel !== COUNCIL_FALLBACK[seat.lab]) {
      throw new Error(`invalid bundle roles: ${role.id} council seat ${seat.lab} fallbackModel must be `
        + (COUNCIL_FALLBACK[seat.lab] ?? 'absent'));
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
    if (role.id === COUNCIL_ROLE_ID || Object.hasOwn(role, 'council')) {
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
    // One exact allow-list per role, so that any binding outside it holds.
    const allowed = ROLE_BINDINGS[role.id];
    if (!allowed.includes(bindingOf(role))) {
      gaps.push(`${role.id} requires a supported binding: ${describeBindings(allowed)}`);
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
