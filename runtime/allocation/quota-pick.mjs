// Adapted from Axstack 12.0.0, skills/axstack/scripts/quota-pick.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Pure role policy: paced pools + optional catalogs -> one T3 target, a council, or a hold.
import { atLeast, DRIVERS, freshTtlFor, LABS, leads, rank } from './quota-pace.mjs';

const MODELS = {
  neon: ['google', 'antigravity', 'gemini-4-neon', 'thought_level'],
  astra: ['openai', 'codex', 'gpt-6.3-astra', 'reasoningEffort'],
  opus: ['claude', 'claudeAgent', 'claude-opus-5-6', 'effort'],
  fable: ['claude', 'claudeAgent', 'claude-fable-5-2', 'effort'],
  // SCOPES limits these models to named roles or Council proposal seats.
  sol: ['openai', 'codex', 'gpt-6.2-sol', 'reasoningEffort'],
  haiku: ['claude', 'claudeAgent', 'claude-haiku-5-5', 'effort'],
  sonnet: ['claude', 'claudeAgent', 'claude-sonnet-5-6', 'effort'],
  terra: ['openai', 'codex', 'gpt-6.1-terra', 'reasoningEffort'],
  helium: ['google', 'antigravity', 'gemini-helium', 'thought_level'],
  hydrogen: ['google', 'antigravity', 'gemini-4-hydrogen', 'thought_level'],
};
// Scoped models serve only these roles or seats, so that a cheaper or narrower model never takes another role.
const DISCOVERY_SCOPES = ['proposal:scout', 'proposal:research', 'proposal:budget-research', 'race-author'];
const SCOPES = {
  sol: ['axstack-author', 'proposal:research', 'swarm:synthesize'],
  haiku: ['axstack-sweeper', 'proposal:scout', 'proposal:budget-research', 'swarm:scout'],
  sonnet: ['proposal:research', 'swarm:synthesize'],
  terra: ['proposal:scout', 'proposal:budget-research', 'swarm:scout'],
  helium: [...DISCOVERY_SCOPES, 'classification', 'swarm:scout'],
  hydrogen: DISCOVERY_SCOPES,
};
// Efforts a model may hold per scope, so that a race-only or research-only effort never reaches another role.
const SCOPED_EFFORTS = {
  sol: { 'axstack-author': ['high'], 'proposal:research': ['medium'], 'swarm:synthesize': ['high'] },
  sonnet: { 'proposal:research': ['medium'], 'swarm:synthesize': ['high'] },
  neon: { 'axstack-author': ['high'], 'race-author': ['medium'], 'swarm:synthesize': ['high'] },
  hydrogen: { 'race-author': ['medium'] },
};
export const MAINTENANCE_TOKENS = 80000;
// Proposal models per Council phase. Discovery proposes at medium while decisions and recovery use high.
export const COUNCIL_PHASES = {
  scout: { effort: 'medium', seats: { claude: 'haiku', openai: 'terra', google: 'helium' } },
  research: { effort: 'medium', seats: { claude: 'sonnet', openai: 'sol', google: 'helium' } },
  'budget-research': { effort: 'medium', seats: { claude: 'haiku', openai: 'terra', google: 'helium' } },
  alignment: { effort: 'high', seats: { claude: 'opus', openai: 'astra', google: 'neon' } },
  spec: { effort: 'high', seats: { claude: 'fable', openai: 'astra', google: 'neon' } },
  tickets: { effort: 'high', seats: { claude: 'opus', openai: 'astra', google: 'neon' } },
  recovery: { effort: 'high', seats: { claude: 'fable', openai: 'astra', google: 'neon' } },
};
export const PHASES = ['scout', 'research', 'alignment', 'spec', 'tickets', 'recovery'];
// Fresh blind judges for every phase, one per lab at high effort.
export const JUDGES = { claude: 'fable', openai: 'astra', google: 'neon' };
export const MODEL_IDS = Object.fromEntries(Object.entries(MODELS).map(([key, [, , slug]]) => [key, slug]));
const KEY_BY_MODEL = Object.fromEntries(Object.entries(MODELS).map(([key, [, , slug]]) => [slug, key]));
export const BLOCKED = new Set(['exhausted', 'throttled', 'reserve', 'emergency']);
export const EMERGENCY_ONLY = 'pool emergency-only';
const KEY_OF = { claude: 'opus', google: 'neon', openai: 'astra' };

export function measuredPool(pool) {
  return ['ok', 'behind'].includes(pool?.state) && Number.isFinite(pool.quotaPressure);
}

// Match both fields: Antigravity can also serve third-party models.
export function rebalanceLab(driver, model) {
  return Object.values(KEY_OF).map((key) => MODELS[key])
    .find(([, provider, slug]) => provider === driver && slug === model)?.[0];
}

// The three models that dispatch chooses among for formal review seats, one per lab.
const REVIEWER_KEYS = ['neon', 'astra', 'opus'];
// Four exact model IDs count for an outside review: dispatch chooses among the three above, and Fable also counts because it holds Claude's judge seat and a driver can pick it by hand.
export const REVIEWER_MODELS = Object.freeze(
  [...new Set([...REVIEWER_KEYS, JUDGES.claude])].map((key) => MODELS[key][2]),
);

export const ROLES = ['axstack-owner', 'axstack-driver', 'axstack-author', 'axstack-reviewer', 'axstack-scout',
  'axstack-verifier', 'axstack-sweeper', 'axstack-council'];
const PANEL_ROLES = ['axstack-scout', 'axstack-council'];

export const LAB_OPTIONS_HELP = `Lab options for role picks:
  --lab LAB names one of claude, openai or google.
  Owner: an eligible named lab takes priority over the current model.
  Driver and author: pin the lab within the role and purpose rules.
  Reviewer: pin an eligible lab outside all writer and excluded labs.
  Verifier: match the fixed lab (Claude, or OpenAI for video).
  Sweeper: match the collection winner or Claude for maintenance.
  If the collection winner differs, the named lab holds.
  Scout and Council panels reject both lab options.
  --exclude LAB is reviewer-only and repeatable. It accepts a lab or
  complete model ID and applies even when --lab is given.
  An invalid selection exits 1. A temporarily unavailable lab holds
  with exit 2. A named lab never causes a substitute pick.`;

// Labs each role prefers inside the 0.06x scaled band, by optional purpose. Nothing parses tasks for a purpose.
// The first lab outside every writer lab wins, so that an OpenAI writer moves the review preference to Neon.
const PREFER = {
  'axstack-owner': { '': ['claude'] },
  'axstack-driver': { '': ['openai'], performance: ['google'], investigation: ['google'] },
  'axstack-author': { '': ['openai'], complex: ['openai'], performance: ['google'], investigation: ['google'] },
  'axstack-reviewer': { '': ['openai', 'google'], peer: ['google'], release: ['openai', 'google'] },
  'axstack-sweeper': { maintenance: ['claude'] },
};
export const PURPOSES = ['performance', 'investigation', 'peer', 'release', 'complex', 'maintenance'];

// Planning is a council question, so that no single seat silently plans alone.
export function preferredLab(role, purpose, banned = new Set()) {
  if (purpose === 'planning') throw Error('purpose planning uses --council for three blind proposals');
  if (purpose !== undefined && !PURPOSES.includes(purpose)) throw Error(`invalid purpose ${purpose}`);
  const labs = PREFER[role]?.[purpose ?? ''];
  if (purpose !== undefined && !labs) throw Error(`purpose ${purpose} does not apply to ${role}`);
  return labs?.find((lab) => !banned.has(lab)) ?? null;
}

// Complete model IDs of each recognized family, so that a list, proxy or alias never passes as one.
/** @type {[string, RegExp][]} */
const LAB_PATTERNS = [
  ['openai', /^gpt-\d+(\.\d+)*-(astra|sol|luna|terra)$/],
  ['claude', /^claude-(fable|opus|sonnet|haiku)-\d+(-\d+)*$/],
  // Google has pinned models only, so that any other Google ID fails closed.
  ['google', new RegExp(`^(${MODELS.neon[2]}|${MODELS.helium[2]}|${MODELS.hydrogen[2]})$`)],
];

// A lab by exact name or by complete model ID, so that a provider, proxy or alias never stands in for a lab.
export function labOf(value) {
  if (LABS.includes(value)) return value;
  const lab = typeof value === 'string' ? LAB_PATTERNS.find(([, id]) => id.test(value))?.[0] : null;
  if (!lab) throw Error(`invalid lab ${value}`);
  return lab;
}

// A formal review needs the actual writer labs, so that an exclusion alone never implies independence.
export function provenanceGap(o) {
  const review = o.role === 'axstack-reviewer' && o.purpose !== 'peer';
  return review && !o.authorLabs?.length ? 'missing --author-lab' : null;
}

const verifierKey = (mode) => mode === 'video' ? 'astra' : 'opus';
const MAINTENANCE_KEY = 'haiku';

// Every input check that needs no usage data, so that callers reject malformed requests before probing.
export function checkRequest(o) {
  if (!ROLES.includes(o.role)) throw Error(`unknown role ${o.role}`);
  preferredLab(o.role, o.purpose);
  for (const lab of [...(o.authorLabs ?? []), ...(o.exclude ?? [])]) labOf(lab);
  if (o.lab != null && !LABS.includes(o.lab)) throw Error(`invalid lab ${o.lab}`);
  if (o.exclude?.length && o.role !== 'axstack-reviewer'
      && !PANEL_ROLES.includes(o.role)) {
    throw Error(`--exclude does not apply to ${o.role}; use --lab`);
  }
  if (o.purpose === 'complex' && o.lab != null && o.lab !== 'openai') {
    throw Error(`purpose complex pins Astra medium and conflicts with --lab ${o.lab}`);
  }
  if (o.purpose === 'maintenance' && !(Number.isSafeInteger(o.tokens) && o.tokens >= 0)) {
    throw Error('purpose maintenance requires --tokens');
  }
  councilPhase(o);
  if (!o.lab) return;
  if (o.role === 'axstack-reviewer') {
    if (o.authorLabs?.some((lab) => labOf(lab) === o.lab)) {
      throw Error(`--lab ${o.lab} matches a writer (--author-lab)`);
    }
    if (o.exclude?.some((lab) => labOf(lab) === o.lab)) {
      throw Error(`--lab ${o.lab} conflicts with --exclude`);
    }
  }
  const fixedKey = o.role === 'axstack-verifier' ? verifierKey(o.mode)
    : o.purpose === 'maintenance' ? MAINTENANCE_KEY : null;
  const fixedLab = fixedKey && MODELS[fixedKey][0];
  if (fixedLab && o.lab !== fixedLab) {
    const binding = o.purpose === 'maintenance' ? 'maintenance sweeper'
      : `${o.mode ?? 'default'} verifier`;
    throw Error(`--lab ${o.lab}: ${binding} requires ${fixedLab}`);
  }
}

// The phase table key for a Council or scout request, so that scout dispatch is always the scouting panel.
export function councilPhase(o) {
  const panel = PANEL_ROLES.includes(o.role);
  if (!panel) {
    if (o.phase !== undefined || o.budget) throw Error('--phase and --budget require --council');
    return null;
  }
  // Reject narrowing flags before telemetry, because every selected panel needs all three labs.
  for (const [flag, value] of [['--lab', o.lab], ['--mode', o.mode], ['--current', o.current],
    ['--author-lab', o.authorLabs], ['--exclude', o.exclude]]) {
    if (Array.isArray(value) ? value.length : value != null) throw Error(`${flag} does not apply to a Council panel`);
  }
  if (o.budget !== undefined && typeof o.budget !== 'boolean') throw Error('Council budget must be a boolean');
  const phase = o.phase ?? (o.role === 'axstack-scout' ? 'scout' : 'spec');
  if (!PHASES.includes(phase)) throw Error(`invalid phase ${phase}`);
  if (o.role === 'axstack-scout' && phase !== 'scout') throw Error('axstack-scout takes only --phase scout');
  if (o.budget && phase !== 'research') throw Error('--budget applies only to --phase research');
  const key = o.budget ? 'budget-research' : phase;
  // Haiku proposals need a stated context, so that a larger brief holds instead of overflowing 80k.
  if (Object.values(COUNCIL_PHASES[key].seats).includes('haiku') && !(Number.isSafeInteger(o.tokens) && o.tokens >= 0)) {
    throw Error(`--phase ${phase}${o.budget ? ' --budget' : ''} requires --tokens for its Haiku proposal`);
  }
  return key;
}

export function retirementReason(model) {
  return /^(?:gpt-[\d.]+-)?luna$/i.test(model) ? 'retired scouting model' : null;
}

// Code-level bans: no low/xhigh/max/Ultrafast, scoped models only in SCOPES, frontier ceiling high, Haiku medium only.
// Scope is a role ID, judge or proposal:<phase key>. T3 options are one { option: value } map entry.
export function assertAllowed(target, scope = undefined) {
  const options = target?.options;
  const entries = options && typeof options === 'object' && !Array.isArray(options) ? Object.entries(options) : [];
  const value = entries[0]?.[1];
  const family = /^claude-sonnet-/.test(target?.model) ? 'sonnet' : /^gpt-[\d.]+-sol$/.test(target?.model) ? 'sol'
    : KEY_BY_MODEL[target?.model];
  const retired = retirementReason(target?.model);
  if (retired) throw Error(retired);
  if (scope?.startsWith('swarm:')) {
    const pinned = KEY_BY_MODEL[target?.model];
    if (!pinned || !(SCOPES[pinned]?.includes(scope) || (pinned === 'neon' && scope === 'swarm:synthesize'))
        || entries[0]?.[0] !== MODELS[pinned][3]) throw Error('invalid Swarm binding');
  }
  if (/^gemini-/i.test(target?.model) && !family) throw Error('unknown Gemini model');
  if (scope === 'classification' && (!['helium', 'neon'].includes(family) ||
      entries[0]?.[0] !== 'thought_level' || value !== 'medium')) throw Error('invalid classification binding');
  if (SCOPES[family] && !SCOPES[family].includes(scope)) {
    throw Error(`${target.model} targets are limited to ${SCOPES[family].join(', ')}`);
  }
  if (family === 'helium' && entries[0]?.[0] !== 'thought_level') throw Error('Helium requires thought_level');
  const allowed = family === 'terra' || family === 'helium' || /^claude-haiku-/.test(target?.model) ? ['medium'] : ['medium', 'high'];
  if (entries.length !== 1 || !allowed.includes(value)) throw Error(`banned effort ${value} for ${target?.model}`);
  const scoped = SCOPED_EFFORTS[family]?.[scope];
  if (scoped && !scoped.includes(value)) throw Error(`${target.model} effort in ${scope} is limited to ${scoped.join(', ')}`);
  return target;
}

/** Lab, provider, model and option of a model key, or null, so that callers bind the shared table without a copy. */
export function modelSpec(key) {
  if (typeof key !== 'string' || !Object.hasOwn(MODELS, key)) return null;
  const [lab, provider, model, option] = MODELS[key];
  return { lab, provider, model, option };
}

/**
 * One pinned key at an exact effort under the shared policy, or a hold with a fixed code.
 * It never substitutes, so that a race slot binds its table entry or holds. The caller checks the returned pool.
 */
export function bindPinned({ key, effort, scope, pools = {}, settings = undefined, catalogs = null }) {
  if (!modelSpec(key)) return { action: 'held', reason: 'policy' };
  const ctx = { role: scope, pools, settings, catalogs, excluded: [] };
  let c;
  try { c = candidate(ctx, key, effort, scope); } catch { return { action: 'held', reason: 'policy' }; }
  if (!c) return { action: 'held', reason: ctx.excluded[0]?.reason.startsWith('catalog') ? 'catalog' : 'instance' };
  return { action: 'pick', ...c };
}

function instanceFor(settings, driver) {
  if (!settings) return { id: driver };
  const ids = Object.entries(settings.providerInstances ?? {}).filter(([, p]) => p?.enabled === true && p.driver === driver);
  if (ids.length !== 1) return { reason: ids.length ? `ambiguous enabled ${driver} instances` : `no enabled ${driver} instance` };
  return { id: ids[0][0] };
}

/** The one catalog predicate (instance, driver, enabled, installed, ready, model, option), so that dispatch shares it. */
export function catalogReason(catalogs, id, driver, model, option, value) {
  if (!Array.isArray(catalogs)) return null;
  const c = catalogs.find((x) => x?.instanceId === id);
  if (!c || c.driver !== driver) return `catalog missing for ${id}`;
  if (c.enabled !== true || c.installed !== true || c.status !== 'ready') return `catalog ${id} not ready`;
  const m = c.models?.find((x) => x.slug === model);
  if (!m) return `catalog lacks ${model}`;
  const ok = m.capabilities?.optionDescriptors?.some((o) => o.id === option && o.options?.some((v) => v.id === value));
  return ok ? null : `catalog lacks ${option}=${value}`;
}

function candidate(ctx, key, value, scope = ctx.role) {
  const [lab, driver, model, option] = MODELS[key];
  const instance = instanceFor(ctx.settings, driver);
  const reason = instance.reason ?? catalogReason(ctx.catalogs, instance.id, driver, model, option, value);
  if (reason) { ctx.excluded.push({ lab, model, reason }); return null; }
  const pool = { state: 'unknown', quotaPressure: null, remaining: null, ...ctx.pools?.[lab], lab };
  // An unknown pool is no evidence for a move. Exclude it like a catalog gap.
  if (ctx.rebalance && !BLOCKED.has(pool.state) && !measuredPool(ctx.pools?.[lab])) {
    ctx.excluded.push({ lab, model, reason: 'pool unknown' });
    return null;
  }
  const target = assertAllowed({ providerInstanceId: instance.id, model, options: { [option]: value } }, scope);
  // delegate_task takes target; t3_thread_launch takes modelSelection.
  return { lab, model, pool, target,
    modelSelection: { provider: driver, instanceId: instance.id, model, options: { ...target.options } } };
}

export function poolBlock(pool, { newWork = false, allowReserve = false } = {}) {
  if (newWork && (pool.stale || pool.historicalBlock)) return 'pool stale';
  if (pool.state === 'emergency') return EMERGENCY_ONLY;
  const reserve = pool.state === 'reserve';
  if (!reserve && BLOCKED.has(pool.state)) return `pool ${pool.state}`;
  if (newWork && (!Number.isFinite(pool.remaining)
    || (reserve ? !Number.isFinite(pool.quotaPressure) : !measuredPool(pool)))) return 'pool unknown';
  if (reserve && (!allowReserve || pool.stale || pool.historicalBlock || pool.hold)) return 'pool reserve';
  return null;
}

function usable(ctx, cands, allowReserve = false) {
  return cands.filter((c) => {
    if (!c) return false;
    const reason = poolBlock(c.pool, { newWork: ctx.newWork, allowReserve });
    if (reason) ctx.excluded.push({ lab: c.lab, model: c.model, reason });
    return !reason;
  });
}
const trusted = (c) => measuredPool(c.pool) && !c.pool.stale;
function best(ctx, cands, prefer = null) {
  // Emergency moves require a healthy destination before the normal tie-break applies.
  const eligible = ctx.rebalance === 'emergency' ? cands.filter((c) => c.pool.state === 'ok') : cands;
  const measured = eligible.filter((c) => measuredPool(c.pool));
  const poolSet = measured.length ? measured : eligible;
  const own = poolSet.find((c) => c.lab === prefer);
  // A preference yields when its pool is unknown or stale, so that it never beats measured quotaPressure.
  const yields = own && !trusted(own) && poolSet.some((c) => c !== own && trusted(c));
  const pools = poolSet.map((c) => c.pool);
  const leadingPool = rank(pools, yields ? null : prefer)[0];
  ctx.why = leadingPool && leadingPool !== rank(pools)[0] ? `preference: ${leadingPool.lab} inside 0.06x band`
    : 'pacing: best paced pool';
  return poolSet.find((c) => c.pool === leadingPool) ?? null;
}
// First healthy in priority order, otherwise the best-paced eligible candidate. Static lookups can lack quota.
function firstHealthy(ctx, cands) {
  const open = usable(ctx, cands);
  const healthy = open.find((c) => c.pool.state === 'ok') ?? open.find((c) => c.pool.state === 'unknown');
  if (!healthy) return best(ctx, open);
  ctx.why = 'preference: first healthy in the fixed chain';
  return healthy;
}
// A binding that never substitutes, so that its reason names the pin rather than pacing.
function pinned(ctx, cands, why = 'pin: required binding') {
  ctx.why = why;
  return usable(ctx, cands)[0] ?? null;
}

// A saved default on a retired pin keeps its successor's incumbency, so that a version upgrade never switches labs.
// It never selects the retired pin itself.
const RETIRED_PINS = { 'claude-opus-5-5': MODELS.opus[2] };

function ownerPick(ctx, { current, lab }, prefer, opusEffort) {
  const keys = lab && !ctx.newWork ? [KEY_OF[lab]] : ['neon', 'astra', 'opus'];
  const cands = usable(ctx, keys.map((key) =>
    candidate(ctx, key, key === 'opus' ? opusEffort : 'high')));
  const meetsFloor = (c) => !measuredPool(c.pool) || atLeast(c.pool.quotaPressure, 0.6);
  const above = cands.filter(meetsFloor);
  // A new owner may use a healthy pool below the pacing floor when no healthy choice meets it.
  const yieldFloor = ctx.newWork && !above.some(trusted) && cands.some(trusted);
  const live = yieldFloor ? cands : above;
  if (!yieldFloor) {
    for (const c of cands.filter((c) => !meetsFloor(c))) {
      ctx.excluded.push({ lab: c.lab, model: c.model, reason: 'quotaPressure below 0.60x' });
    }
  }
  if (lab) {
    ctx.why = `pin: --lab ${lab}`;
    return live.find((c) => c.lab === lab) ?? null;
  }
  // Measured incumbents stay until a scaled 0.20x lead; unknown incumbents stay until a measured challenger reaches 1.20x.
  // Only challengers that lead alone compete, so that a band preference never switches to a near lab.
  const incumbent = RETIRED_PINS[current] ?? current;
  const kept = live.find((c) => c.model === incumbent);
  const ahead = kept ? live.filter((c) => measuredPool(c.pool) && (
    measuredPool(kept.pool) ? leads(c.pool.quotaPressure, kept.pool.quotaPressure, 0.2)
      : atLeast(c.pool.quotaPressure, 1.2)
  )) : live;
  if (kept && !ahead.length) {
    ctx.why = 'incumbent: no challenger leads by 0.20x';
    return kept;
  }
  return best(ctx, ahead, prefer);
}

function choose(role, ctx, o) {
  const high = (keys) => keys.map((k) => candidate(ctx, k, 'high'));
  const prefer = preferredLab(role, o.purpose, ctx.banned);
  // Routine Opus coordination uses medium, because security and scheduled execution retain their high binding.
  const opusEffort = o.security || o.scheduled ? 'high' : 'medium';
  // A --lab pin never substitutes, so that its reason is the pin rather than pacing.
  const paced = (cands) => (o.lab ? pinned(ctx, cands, `pin: --lab ${o.lab}`) : best(ctx, usable(ctx, cands), prefer));
  switch (role) {
    case 'axstack-owner': return ownerPick(ctx, o, prefer, opusEffort);
    case 'axstack-driver':
      // A --lab pin never substitutes; otherwise quotaPressure paces and the role preference wins only inside the band.
      return paced((o.lab ? [KEY_OF[o.lab]] : ['astra', 'opus', 'neon'])
        .map((key) => candidate(ctx, key, key === 'opus' ? opusEffort : 'high')));
    case 'axstack-author': {
      // An explicit complex selection is one required binding, so that it holds rather than substitute.
      if (o.purpose === 'complex') return pinned(ctx, [candidate(ctx, 'astra', 'medium')]);
      // Routine writing binds Sol for OpenAI; performance and investigation keep Astra.
      const keys = o.purpose === undefined ? { ...KEY_OF, openai: 'sol' } : KEY_OF;
      return paced(high(o.lab ? [keys[o.lab]] : [keys.openai, 'opus', 'neon']));
    }
    case 'axstack-reviewer': {
      for (const k of REVIEWER_KEYS) {
        if (ctx.banned.has(MODELS[k][0])) ctx.excluded.push({ lab: MODELS[k][0], model: MODELS[k][2], reason: 'author or excluded lab' });
      }
      const keys = REVIEWER_KEYS.filter((key) => !ctx.banned.has(MODELS[key][0]));
      if (!ctx.newWork) return paced(high(keys.filter((key) => !o.lab || MODELS[key][0] === o.lab)));
      const cands = keys.map((key) => {
        // A named model may need a role binding without its catalog. Alternatives still need their actual catalogs.
        const source = o.reviewCatalogs && MODELS[key][0] !== o.lab ? { ...ctx, catalogs: o.reviewCatalogs } : ctx;
        return candidate(source, key, 'high');
      }).filter(Boolean);
      const required = o.purpose === 'peer' || o.purpose === 'release' || !o.exclude?.length;
      const eligible = usable(ctx, cands, required && !cands.some((c) => !poolBlock(c.pool, { newWork: true })));
      if (!o.lab) return best(ctx, eligible, prefer);
      ctx.why = `pin: --lab ${o.lab}`;
      return eligible.find((c) => c.lab === o.lab) ?? null;
    }
    case 'axstack-verifier':
      // Pinned model and effort: never substitute, because verification evidence must come from this binding.
      return pinned(ctx, [candidate(ctx, verifierKey(o.mode),
        o.mode === 'video' ? 'high' : 'medium')]);
    case 'axstack-sweeper':
      // Maintenance binds Haiku medium only within its context limit, so that a larger sweep holds.
      if (o.purpose === 'maintenance') {
        if (o.tokens > MAINTENANCE_TOKENS) { ctx.reason = 'maintenance sweep above 80k tokens'; return null; }
        return pinned(ctx, [candidate(ctx, MAINTENANCE_KEY, 'medium')]);
      }
      // Existing collection, triage and merge automation keeps the fixed Neon medium chain.
      return firstHealthy(ctx, ['neon', 'opus', 'astra'].map((k) => candidate(ctx, k, 'medium')));
    default: throw Error(`unknown role ${role}`);
  }
}

// Fable falls back to Opus high on a closed gate or a catalog gap and discloses it, so that Claude keeps its seat.
function councilSeat(ctx, lab, key, effort, scope) {
  const allowReserve = ctx.newWork && ctx.role === 'axstack-council';
  if (key !== 'fable') return usable(ctx, [candidate(ctx, key, effort, scope)], allowReserve)[0];
  const gate = ctx.pools?.claude?.fable?.councilOk !== false;
  const before = ctx.excluded.length;
  if (!gate) ctx.excluded.push({ lab, model: MODELS.fable[2], reason: 'Fable council gate closed' });
  const fable = gate && usable(ctx, [candidate(ctx, 'fable', 'high', scope)], allowReserve)[0];
  if (fable) return fable;
  const opus = usable(ctx, [candidate(ctx, 'opus', 'high', scope)], allowReserve)[0];
  return opus && { ...opus, fallback: { from: MODELS.fable[2], reason: ctx.excluded[before]?.reason ?? 'Fable unavailable' } };
}

const percent = (value) => Number.isFinite(value) && value >= 0 && value <= 100;

function matchesFamilyEvidence(lab, pool, evidence, now) {
  if (!pool || !evidence || pool.lab !== lab || pool.driver !== DRIVERS[lab] ||
      pool.hold || pool.stale || pool.historicalBlock || pool.partial || pool.degraded ||
      pool.degradedAccounts !== 0 || pool.duplicates !== 0 ||
      !Number.isSafeInteger(pool.knownAccounts) || pool.knownAccounts < 1 ||
      !Number.isSafeInteger(pool.viableAccounts) || pool.viableAccounts < 0 ||
      pool.viableAccounts > pool.knownAccounts || !percent(evidence.remaining)) return false;
  const checkedAt = Date.parse(evidence.oldestCheckedAt);
  const validUntil = Date.parse(evidence.validUntil);
  if (!(checkedAt <= now && now < validUntil && validUntil <= checkedAt + freshTtlFor(pool.driver)) ||
      (pool.oldestCheckedAt !== undefined && pool.oldestCheckedAt !== evidence.oldestCheckedAt)) return false;
  if (evidence.remaining === 0) {
    return pool.state === 'exhausted' && pool.viableAccounts === 0 && pool.remaining === null &&
      pool.sessionRemaining === null && pool.quotaPressure === null &&
      ['weekly', 'session', 'mixed'].includes(evidence.bindingWindow);
  }
  if (!pool.viableAccounts || !percent(pool.remaining) ||
      (pool.sessionRemaining !== null && !percent(pool.sessionRemaining))) return false;
  const sessionBinds = (pool.sessionRemaining ?? Infinity) < pool.remaining;
  if (evidence.bindingWindow !== (sessionBinds ? 'session' : 'weekly') ||
      evidence.remaining !== (sessionBinds ? pool.sessionRemaining : pool.remaining)) return false;
  return evidence.remaining < 5
    ? pool.state === 'emergency' && Number.isFinite(pool.quotaPressure)
    : evidence.remaining > 10 && !poolBlock(pool, { newWork: true });
}

function reducedRoster(o) {
  if (o.newWork !== true || o.arena || o.rebalance || !Number.isSafeInteger(o.now) ||
      !o.settings || !Array.isArray(o.catalogs) || !o.familyEvidence ||
      o.familyEvidence.missingCurrentHubInventory) return null;
  if (!LABS.every((lab) => matchesFamilyEvidence(lab, o.pools?.[lab], o.familyEvidence[lab], o.now))) return null;
  const omitted = LABS.filter((lab) => o.familyEvidence[lab].remaining < 5);
  if (omitted.length !== 1) return null;
  const [omittedLab] = omitted;
  return Object.defineProperty({
    labs: LABS.filter((lab) => lab !== omittedLab), omittedLab, reason: 'family quota below 5%',
  }, 'evidence', { value: o.familyEvidence });
}

// Inspect the exact binding without a pool override, fallback or runnable omitted seat.
function omissionBindingOpen(ctx, key, effort, scope) {
  const [lab, driver, model, option] = MODELS[key];
  // Fable's Council gate also closes for family quota. Its own allowance is a separate veto.
  const pool = ctx.pools[lab];
  if (key === 'fable' && !(pool.fable?.used === null || (percent(pool.fable?.used) && pool.fable.used < 95))) {
    return false;
  }
  const instance = instanceFor(ctx.settings, driver);
  if (instance.reason || catalogReason(ctx.catalogs, instance.id, driver, model, option, effort)) return false;
  return Boolean(assertAllowed({ model, options: { [option]: effort } }, scope));
}

function councilRoster(o, ctx, key) {
  const ordinary = { labs: [...LABS], omittedLab: null };
  if (o.role !== 'axstack-council') return ordinary;
  const { effort, seats } = COUNCIL_PHASES[key];
  if (Object.values(seats).includes('haiku') && o.tokens > MAINTENANCE_TOKENS) return ordinary;
  const reduced = reducedRoster(o);
  if (!reduced) return ordinary;
  const { omittedLab, labs } = reduced;
  if (!omissionBindingOpen(ctx, seats[omittedLab], effort, `proposal:${key}`) ||
      !omissionBindingOpen(ctx, JUDGES[omittedLab], 'high', 'judge')) return ordinary;
  // A retained seat can have a catalog reread gap, but every seat must pass the underlying policy.
  return labs.every((lab) => eligibility(ctx, seats[lab], effort, `proposal:${key}`).candidates.length &&
    eligibility(ctx, JUDGES[lab], 'high', 'judge').candidates.length) ? reduced : ordinary;
}

// The caller verifies the artifact, release purpose, writer history and approval separately.
// The advisory reviewer selector continues to cover both installation and releases.
/** @param {Parameters<typeof pick>[0]} o */
export function releaseReviewEligibility(o) {
  if (o.role !== 'axstack-reviewer' || o.purpose !== 'release' || o.scheduled || provenanceGap(o)) return null;
  checkRequest(o);
  const roster = reducedRoster(o);
  if (!roster || !LABS.every((lab) => omissionBindingOpen(o, KEY_OF[lab], 'high', o.role))) return null;
  const banned = new Set([...(o.authorLabs ?? []), ...(o.exclude ?? [])].map(labOf));
  const eligibleLabs = roster.labs.filter((lab) => !banned.has(lab) && (!o.lab || o.lab === lab));
  return eligibleLabs.length ? { roster, eligibleLabs } : null;
}

// A complete roster of proposals and fresh judges, or a hold.
function council(ctx, key, base, tokens, roster) {
  const { effort, seats } = COUNCIL_PHASES[key];
  if (Object.values(seats).includes('haiku') && tokens > MAINTENANCE_TOKENS) {
    return { ...base, action: 'held', reason: 'Haiku proposal above 80k tokens' };
  }
  const bound = (kind, table, value, scope) => roster.labs.map((lab) => {
    const c = councilSeat(ctx, lab, table[lab], value, scope);
    if (!c) return { missing: `${kind} ${lab}` };
    return { lab, model: c.model, target: c.target, modelSelection: c.modelSelection, ...(c.fallback ? { fallback: c.fallback } : {}) };
  });
  const proposals = bound('proposal', seats, effort, `proposal:${key}`);
  const judges = bound('judge', JUDGES, 'high', 'judge');
  const missing = [...proposals, ...judges].filter((s) => s.missing).map((s) => s.missing);
  if (missing.length) return { ...base, action: 'held', reason: `incomplete council: missing ${missing.join(', ')}` };
  return { ...base, action: 'pick', reason: 'pin: phase proposals and fresh judges', effort, proposals, judges };
}

/** @param {{ role: string, rebalance?: 'normal' | 'emergency', pools?: any, settings?: any, catalogs?: any[] | null, current?: string, lab?: string,
 *   authorLabs?: string[], exclude?: string[], tokens?: number, mode?: string, purpose?: string, phase?: string, budget?: boolean,
 *   security?: boolean, scheduled?: boolean, newWork?: boolean, reviewCatalogs?: any[] | null,
 *   familyEvidence?: any, now?: number, arena?: boolean }} o */
export function pick(o) {
  checkRequest(o);
  const gap = provenanceGap(o);
  if (gap) return { role: o.role, ...(o.purpose === undefined ? {} : { purpose: o.purpose }), action: 'held', reason: gap, excluded: [] };
  // Reviewers exclude every writer and excluded lab before pacing.
  const banned = new Set(o.role === 'axstack-reviewer' ? [...(o.authorLabs ?? []), ...(o.exclude ?? [])].map(labOf) : []);
  /** @type {any} */
  const ctx = { role: o.role, rebalance: o.rebalance, newWork: o.newWork, pools: o.pools ?? {}, settings: o.settings, catalogs: o.catalogs ?? null,
    excluded: [], banned, reason: null, why: null };
  const degraded = Object.values(ctx.pools).filter((p) => p?.degraded || p?.partial || p?.stale).map((p) => p.lab);
  const base = { role: o.role, ...(o.purpose === undefined ? {} : { purpose: o.purpose }), pools: ctx.pools,
    excluded: ctx.excluded, degraded };
  const key = councilPhase(o);
  if (key) {
    const roster = councilRoster(o, ctx, key);
    const result = council(ctx, key, { ...base, phase: key === 'budget-research' ? 'research' : key, budget: key === 'budget-research' },
      o.tokens, roster);
    return Object.defineProperty({ ...result, roster }, 'roster', { enumerable: roster.omittedLab !== null, writable: false });
  }
  const chosen = choose(o.role, ctx, o);
  if (chosen && o.lab && chosen.lab !== o.lab) {
    // Collection checks the ordinary winner after running the chain.
    const reason = `${o.role} would pick ${chosen.lab}; ` +
      `requested --lab ${o.lab}`;
    return { ...base, action: 'held', reason };
  }
  if (!chosen) {
    let reason = ctx.reason ?? `no eligible target for ${o.role}`;
    const legacyPin = ['axstack-driver', 'axstack-author']
      .includes(o.role);
    if (!ctx.reason && o.lab && !legacyPin) {
      const detail = ctx.pools[o.lab]?.hold ? 'manual hold'
        : ctx.excluded.find((entry) => entry.lab === o.lab)?.reason;
      if (detail) reason = `--lab ${o.lab}: ${detail}`;
    } else if (!ctx.reason && ctx.excluded.some((entry) => entry.reason === EMERGENCY_ONLY)) {
      reason += ` (${EMERGENCY_ONLY})`;
    }
    return { ...base, action: 'held', reason };
  }
  return { ...base, action: 'pick', reason: ctx.why, lab: chosen.lab, target: chosen.target, modelSelection: chosen.modelSelection };
}

export const COUNCIL_PICK_REASON = 'pin: phase proposals and fresh judges';

// Policy-eligible targets of one Council seat in try order, judged before any catalog, so that a gap never hides a hold.
// The gate, instance and blocked pool decide first, so that dispatch never asks a re-read to fix a policy hold.
function eligibility(ctx, key, value, scope) {
  const gate = ctx.pools?.claude?.fable?.councilOk !== false;
  const facts = (key === 'fable' ? ['fable', 'opus'] : [key]).map((k) => {
    const [lab, driver, model, option] = MODELS[k];
    const instance = instanceFor(ctx.settings, driver);
    const pool = { state: 'unknown', quotaPressure: null, remaining: null, ...ctx.pools?.[lab], lab };
    const unknownMove = ctx.rebalance && !BLOCKED.has(pool.state) && !measuredPool(ctx.pools?.[lab]);
    const hold = k === 'fable' && !gate ? 'Fable council gate closed' : instance.reason
      ?? poolBlock(pool, { newWork: ctx.newWork, allowReserve: ctx.newWork && ctx.role === 'axstack-council' })
      ?? (unknownMove ? 'pool unknown' : null);
    return { key: k, lab, driver, model, option, instance, pool, hold };
  });
  const effort = key === 'fable' ? 'high' : value;
  const candidates = facts.filter((x) => !x.hold).map((x) => {
    const target = assertAllowed({ providerInstanceId: x.instance.id, model: x.model, options: { [x.option]: effort } }, scope);
    return { key: x.key, lab: x.lab, model: x.model, pool: x.pool, target,
      modelSelection: { provider: x.driver, instanceId: x.instance.id, model: x.model, options: { ...target.options } } };
  });
  return { policyKey: key, candidates, fableHold: key === 'fable' ? facts[0].hold : null };
}

/**
 * The Council plan: pick()'s exact result plus each seat's outcome, its policy-eligible targets in try order and why
 * Fable is held, so that dispatch binds gaps from structure and never parses a hold reason. It replays councilSeat
 * in council() order on a fresh context, so that every seat and fallback reason equals pick()'s.
 * @param {Parameters<typeof pick>[0]} o
 */
export function planCouncil(o) {
  const result = pick(o);
  const roster = result.roster;
  const key = councilPhase(o);
  if (!key) throw Error('planCouncil needs a Council or scout request');
  const { effort, seats } = COUNCIL_PHASES[key];
  if (Object.values(seats).includes('haiku') && o.tokens > MAINTENANCE_TOKENS) return { result, roster, seats: [], effort };
  const ctx = { role: o.role, rebalance: o.rebalance, newWork: o.newWork, pools: o.pools ?? {}, settings: o.settings, catalogs: o.catalogs ?? null,
    excluded: [] };
  const plan = (kind, table, value, scope) => roster.labs.map((lab) => {
    const c = councilSeat(ctx, lab, table[lab], value, scope);
    /** @type {any} */
    const seat = c && { lab, model: c.model, target: c.target, modelSelection: c.modelSelection,
      ...(c.fallback ? { fallback: c.fallback } : {}) };
    return { kind, lab, seat, ...eligibility(ctx, table[lab], value, scope) };
  });
  return { result, roster, effort, seats: [...plan('proposal', seats, effort, `proposal:${key}`),
    ...plan('judge', JUDGES, 'high', 'judge')] };
}
