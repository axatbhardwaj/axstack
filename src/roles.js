const PROVIDER_BOUNDS = Object.freeze({
  mixed: new Set(['codex', 'claude', 'antigravity']),
  'codex-only': new Set(['codex']),
  'claude-only': new Set(['claude']),
});

// Mixed-preset seats that single-provider presets never request.
export const MIXED_ONLY_ROLE_IDS = Object.freeze([
  'axstack-planner-opus', 'axstack-arena-candidate-opus', 'axstack-arena-candidate-neon',
  'axstack-research-code-neon', 'axstack-research-code-neon-high',
  'axstack-research-web-neon', 'axstack-research-web-neon-high',
  'axstack-explore-codebase-neon', 'axstack-explore-codebase-neon-high',
  'axstack-advisor-neon', 'axstack-arena-judge-neon',
  'axstack-stream-driver', 'axstack-stream-driver-medium',
  'axstack-reviewer-peer-neon',
]);

// Retired seats: presets never ship them.
export const RETIRED_ROLE_IDS = Object.freeze([
  'axstack-arena-candidate-grok', 'axstack-research-x', 'axstack-arena-judge-opus',
]);

// Mirrors skills/axstack/scripts/model-binding.js; the installer ships src/ alone (model-binding-parity.test.js).
// The only Antigravity pins Axstack binds, each with its exact thought_level allowlist.
export const ANTIGRAVITY_BINDINGS = Object.freeze({
  'gemini-4-neon': Object.freeze(['medium', 'high']),
  'claude-sonnet-5-5': Object.freeze(['low', 'medium', 'high']),
  'claude-opus-5-5': Object.freeze(['low', 'medium', 'high']),
});

// Roles that may bind an Antigravity Claude pin, each with a one-hop Claude failover.
export const ANTIGRAVITY_CLAUDE_ROLE_IDS = Object.freeze([
  'axstack-research-requirements', 'axstack-research-code', 'axstack-research-web', 'axstack-explainer',
]);

// Exact Opus 5.5 binding per Stream Driver seat.
const STREAM_DRIVER_EFFORTS = Object.freeze({ 'axstack-stream-driver': 'high', 'axstack-stream-driver-medium': 'medium' });

// Model class -> provider, which is also the class's model family.
const CLASS_PROVIDERS = Object.freeze({
  fable: 'claude', opus: 'claude', sonnet: 'claude', haiku: 'claude',
  astra: 'codex', sol: 'codex', luna: 'codex', terra: 'codex',
});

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

const AUTHORED_ROUTES = Object.freeze({
  mixed: {
    'codex/sol': ['axstack-reviewer-secondary', 'claude/opus', 'high'],
    'claude/opus': ['axstack-reviewer-primary', 'codex/sol', 'high'],
  },
  'codex-only': {
    'codex/sol': ['axstack-reviewer-secondary', 'codex/terra', 'high'],
  },
  'claude-only': {
    'claude/opus': ['axstack-reviewer-secondary', 'claude/sonnet', 'medium'],
  },
});

const roleClass = (role) => role.modelClass ?? deriveModelClass(role.model);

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
    if (ids.has(role.id)) throw new Error(`invalid bundle roles: duplicate role ID ${role.id}`);
    ids.add(role.id);
    if (Object.hasOwn(STREAM_DRIVER_EFFORTS, role.id) && (role.provider !== 'claude' || role.modelClass !== 'opus' ||
      role.model !== 'claude-opus-5-5' || role.thinkingOptionId !== STREAM_DRIVER_EFFORTS[role.id] ||
      role.modeId !== 'bypassPermissions')) {
      throw new Error(`invalid bundle roles: ${role.id} Stream Driver requires claude/opus claude-opus-5-5 ` +
        `${STREAM_DRIVER_EFFORTS[role.id]} bypassPermissions`);
    }
    const hasClass = Object.hasOwn(role, 'modelClass');
    if (hasClass && (typeof role.modelClass !== 'string' || !Object.hasOwn(CLASS_PROVIDERS, role.modelClass))) {
      throw new Error(`invalid bundle roles: ${role.id} has an unsupported modelClass`);
    }
    if (hasClass && role.provider !== CLASS_PROVIDERS[role.modelClass]) {
      throw new Error(`invalid bundle roles: ${role.id} model class does not match provider`);
    }
    if (!hasClass && !Object.hasOwn(role, 'model')) {
      throw new Error('invalid bundle roles: model must be a non-empty string or explicit null');
    }
    if (Object.hasOwn(role, 'model') && role.model !== null && (typeof role.model !== 'string' || role.model.trim() === '')) {
      throw new Error('invalid bundle roles: model must be a non-empty string or explicit null');
    }
    if (hasClass && typeof role.model === 'string' && deriveModelClass(role.model) !== role.modelClass) {
      throw new Error(`invalid bundle roles: ${role.id} model pin does not match model class`);
    }
    if (role.provider === 'antigravity') assertAntigravityRole(role, hasClass);
    else if (Object.hasOwn(role, 'failover')) {
      throw new Error(`invalid bundle roles: ${role.id} failover is only valid on an Antigravity Claude seat`);
    }
    if (roleClass(role) === 'terra' && role.thinkingOptionId !== 'high') {
      throw new Error(`invalid bundle roles: ${role.id} Terra requires exactly high effort`);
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
  }
}

function assertAntigravityRole(role, hasClass) {
  if (hasClass) throw new Error(`invalid bundle roles: ${role.id} Antigravity takes no modelClass`);
  if (role.modeId !== 'full-access') throw new Error(`invalid bundle roles: ${role.id} Antigravity requires modeId full-access`);
  const efforts = Object.hasOwn(ANTIGRAVITY_BINDINGS, role.model) ? ANTIGRAVITY_BINDINGS[role.model] : null;
  if (!efforts) {
    throw new Error(`invalid bundle roles: ${role.id} Antigravity requires an exact pin: ${Object.keys(ANTIGRAVITY_BINDINGS).join(', ')}`);
  }
  if (!efforts.includes(role.thinkingOptionId)) {
    throw new Error(`invalid bundle roles: ${role.id} Antigravity ${role.model} requires thought_level ${efforts.join(' or ')}`);
  }
  const claude = modelFamily(role.model) === 'claude';
  if (claude && !ANTIGRAVITY_CLAUDE_ROLE_IDS.includes(role.id)) {
    throw new Error(`invalid bundle roles: ${role.id} is not an Antigravity Claude seat`);
  }
  if (claude ? role.failover !== 'claude' : Object.hasOwn(role, 'failover')) {
    throw new Error(`invalid bundle roles: ${role.id} failover "claude" is required on, and only on, Antigravity Claude seats`);
  }
  const keys = Object.keys(role);
  if (claude && keys.indexOf('failover') < keys.indexOf('model')) {
    throw new Error(`invalid bundle roles: ${role.id} failover must follow model`);
  }
}

// Two known, different model families; an unknown family cannot prove independence.
function distinctFamilies(a, b) {
  const families = [roleFamily(a), roleFamily(b)];
  return !families.includes(null) && families[0] !== families[1];
}

// The Claude image a failover seat runs as: failover stripped, served by claude in bypass mode.
function failoverImage(role) {
  const { failover: _, ...rest } = role;
  return { ...rest, provider: 'claude', modeId: 'bypassPermissions' };
}

export function assessRoleReadiness(roles, preset, { checkFailoverImage = true } = {}) {
  assertBundleRoles(roles);
  const bounds = PROVIDER_BOUNDS[preset];
  if (!bounds) throw new Error(`cannot assess readiness for unknown preset: ${preset}`);
  const byId = new Map(roles.map((role) => [role.id, role]));
  const gaps = [];
  const isIntentionalAbsence = (role) => role.model === null && (
    (preset === 'codex-only' && ['axstack-advisor-claude', 'axstack-escalation-fable', 'axstack-research-web-sol', 'axstack-ui-verifier-sonnet'].includes(role.id)) ||
    (preset === 'claude-only' && ['axstack-advisor-codex', 'axstack-arena-judge-astra', 'axstack-auditor-sol', 'axstack-research-code-sol', 'axstack-explore-execution-sol', 'axstack-explore-codebase-luna', 'axstack-research-web-sol', 'axstack-ui-verifier-sonnet'].includes(role.id))
  );
  for (const role of roles) {
    if (RETIRED_ROLE_IDS.includes(role.id)) {
      gaps.push(`retired role remains: ${role.id}`);
      continue;
    }
    if (preset !== 'mixed' && MIXED_ONLY_ROLE_IDS.includes(role.id)) {
      gaps.push(`mixed-only role in ${preset}: ${role.id}`);
    }
    if (!bounds.has(role.provider)) {
      gaps.push(`${role.id} provider ${JSON.stringify(role.provider)} is outside ${preset} bounds (${[...bounds].join('|')})`);
    }
    if (!isIntentionalAbsence(role) && !Object.hasOwn(role, 'modelClass') && (typeof role.model !== 'string' || role.model.trim() === '')) {
      gaps.push(`${role.id} requires a configured model`);
    }
  }

  for (const id of ['axstack-reviewer-opus', 'axstack-reviewer-sol']) {
    if (byId.has(id)) gaps.push(`legacy reviewer remains: ${id}`);
  }
  const primary = byId.get('axstack-reviewer-primary');
  const secondary = byId.get('axstack-reviewer-secondary');
  if (primary && secondary) {
    const bothResolved = typeof primary.model === 'string' && typeof secondary.model === 'string';
    const sameReviewer = bothResolved
      ? primary.model === secondary.model
      : roleClass(primary) !== null && roleClass(primary) === roleClass(secondary);
    if (sameReviewer) gaps.push('reviewer pair must use two distinct models');
    if (preset === 'mixed' && !distinctFamilies(primary, secondary)) {
      gaps.push('mixed reviewer pair must use two distinct model families');
    }
  }
  const peerNeon = byId.get('axstack-reviewer-peer-neon');
  const peer = byId.get('axstack-reviewer-peer');
  if (preset === 'mixed' && peerNeon && peer && !distinctFamilies(peerNeon, peer)) {
    gaps.push('mixed peer pair must use two distinct model families');
  }

  const author = byId.get('axstack-author');
  if (author) {
    const authorRoute = `${author.provider}/${roleClass(author) ?? author.model}`;
    const route = AUTHORED_ROUTES[preset]?.[authorRoute];
    if (!route) {
      gaps.push(`authored routing gap: unsupported axstack-author route ${authorRoute}`);
    } else {
      const [reviewerId, reviewerRoute, effort] = route;
      const reviewer = byId.get(reviewerId);
      if (!reviewer || `${reviewer.provider}/${roleClass(reviewer)}` !== reviewerRoute || reviewer.thinkingOptionId !== effort) {
        gaps.push(`authored routing gap: ${reviewerId} must be ${reviewerRoute}/${effort} for author ${authorRoute}`);
      }
    }
  }
  if (checkFailoverImage && roles.some((role) => role.failover === 'claude')) {
    const projected = roles.map((role) => (role.failover === 'claude' ? failoverImage(role) : role));
    try {
      const image = assessRoleReadiness(projected, preset, { checkFailoverImage: false });
      gaps.push(...image.gaps.map((gap) => `failover image: ${gap}`));
    } catch (error) {
      gaps.push(`failover image: ${error.message}`);
    }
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
    const readiness = assessRoleReadiness(snapshot.roles, expectedPreset);
    const installedIds = new Set(snapshot.roles.map((role) => role.id));
    const expectedIds = new Set(expectedRoles.map((role) => role.id));
    const gaps = [];
    for (const role of expectedRoles) {
      if (!installedIds.has(role.id)) gaps.push(`missing selected bundle role: ${role.id}`);
    }
    for (const role of snapshot.roles) {
      if (!expectedIds.has(role.id)) gaps.push(`unexpected installed role: ${role.id}`);
    }
    gaps.push(...readiness.gaps);
    return { ready: gaps.length === 0, gaps };
  } catch (error) {
    return { ready: false, gaps: [error.message] };
  }
}
