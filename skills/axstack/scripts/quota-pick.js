// Pure role policy: paced pools + optional catalogs -> one T3 target, a council, or a hold.
import { LABS, rank } from './quota-pace.js';

const MODELS = {
  neon: ['google', 'antigravity', 'gemini-4-neon', 'thought_level'],
  astra: ['openai', 'codex', 'gpt-6.3-astra', 'reasoningEffort'],
  opus: ['claude', 'claudeAgent', 'claude-opus-5-5', 'effort'],
  fable: ['claude', 'claudeAgent', 'claude-fable-5-2', 'effort'],
  // Routine author only: assertAllowed rejects Sol for every other role.
  sol: ['openai', 'codex', 'gpt-6.2-sol', 'reasoningEffort'],
  // Maintenance sweeps only, at medium effort and up to MAINTENANCE_TOKENS.
  haiku: ['claude', 'claudeAgent', 'claude-haiku-5-5', 'effort'],
};
export const MAINTENANCE_TOKENS = 80000;
export const BLOCKED = new Set(['exhausted', 'throttled', 'reserve']);
const HEALTHY = new Set(['ok', 'unknown']);
const KEY_OF = { claude: 'opus', google: 'neon', openai: 'astra' };

export function measuredPool(pool) {
  return ['ok', 'behind'].includes(pool?.state) && Number.isFinite(pool.headroom);
}

// Match both fields: Antigravity can also serve third-party models.
export function rebalanceLab(driver, model) {
  return Object.values(KEY_OF).map((key) => MODELS[key])
    .find(([, provider, slug]) => provider === driver && slug === model)?.[0];
}

export const ROLES = ['axstack-owner', 'axstack-driver', 'axstack-author', 'axstack-reviewer', 'axstack-scout',
  'axstack-verifier', 'axstack-sweeper', 'axstack-council'];

// Labs each role prefers inside the 3-point band, by optional purpose. Nothing parses tasks for a purpose.
// The first lab outside every writer lab wins, so that an OpenAI writer moves the review preference to Neon.
const PREFER = {
  'axstack-owner': { '': ['claude'] },
  'axstack-driver': { '': ['openai'], performance: ['google'], investigation: ['google'] },
  'axstack-author': { '': ['openai'], complex: ['openai'], performance: ['google'], investigation: ['google'] },
  'axstack-reviewer': { '': ['openai', 'google'], peer: ['google'] },
  'axstack-sweeper': { maintenance: ['claude'] },
};
export const PURPOSES = ['performance', 'investigation', 'peer', 'complex', 'maintenance'];

// Planning is a council question, so that no single seat silently plans alone.
export function preferredLab(role, purpose, banned = new Set()) {
  if (purpose === 'planning') throw Error('purpose planning uses --council for three blind proposals');
  if (purpose !== undefined && !PURPOSES.includes(purpose)) throw Error(`invalid purpose ${purpose}`);
  const labs = PREFER[role]?.[purpose ?? ''];
  if (purpose !== undefined && !labs) throw Error(`purpose ${purpose} does not apply to ${role}`);
  return labs?.find((lab) => !banned.has(lab)) ?? null;
}

// A lab by exact name or by model family, so that a provider, proxy or alias never stands in for a lab.
// Google has one pinned model, so that any other Google ID fails closed.
export function labOf(value) {
  if (LABS.includes(value)) return value;
  const lab = typeof value !== 'string' ? null : /^gpt-\d/.test(value) ? 'openai'
    : /^claude-[a-z]/.test(value) ? 'claude' : value === MODELS.neon[2] ? 'google' : null;
  if (!lab) throw Error(`invalid lab ${value}`);
  return lab;
}

// Every input check that needs no usage data, so that callers reject malformed requests before probing.
export function checkRequest(o) {
  if (!ROLES.includes(o.role)) throw Error(`unknown role ${o.role}`);
  preferredLab(o.role, o.purpose);
  for (const lab of [...(o.authorLabs ?? []), ...(o.exclude ?? [])]) labOf(lab);
  if (o.lab != null && !LABS.includes(o.lab)) throw Error(`invalid lab ${o.lab}`);
  if (o.purpose === 'complex' && o.lab != null && o.lab !== 'openai') {
    throw Error(`purpose complex pins Astra medium and conflicts with --lab ${o.lab}`);
  }
  if (o.purpose === 'maintenance' && !(Number.isSafeInteger(o.tokens) && o.tokens >= 0)) {
    throw Error('purpose maintenance requires --tokens');
  }
}

// Code-level bans: no low/xhigh/max/Ultrafast, no Sonnet, Sol for authors only, frontier ceiling high, Haiku medium only.
// T3 options are one { option: value } map entry.
export function assertAllowed(target, role = undefined) {
  const options = target?.options;
  const entries = options && typeof options === 'object' && !Array.isArray(options) ? Object.entries(options) : [];
  const value = entries[0]?.[1];
  if (/^claude-sonnet-/.test(target?.model)) throw Error('Sonnet targets are banned');
  if (/^gpt-[\d.]+-sol$/.test(target?.model) && role !== 'axstack-author') throw Error('Sol targets are limited to axstack-author');
  const allowed = /^claude-haiku-/.test(target?.model) ? ['medium'] : ['medium', 'high'];
  if (entries.length !== 1 || !allowed.includes(value)) throw Error(`banned effort ${value} for ${target?.model}`);
  return target;
}

function instanceFor(settings, driver) {
  if (!settings) return { id: driver };
  const ids = Object.entries(settings.providerInstances ?? {}).filter(([, p]) => p?.enabled === true && p.driver === driver);
  if (ids.length !== 1) return { reason: ids.length ? `ambiguous enabled ${driver} instances` : `no enabled ${driver} instance` };
  return { id: ids[0][0] };
}

function catalogReason(catalogs, id, driver, model, option, value) {
  if (!Array.isArray(catalogs)) return null;
  const c = catalogs.find((x) => x?.instanceId === id);
  if (!c || c.driver !== driver) return `catalog missing for ${id}`;
  if (c.enabled !== true || c.installed !== true || c.status !== 'ready') return `catalog ${id} not ready`;
  const m = c.models?.find((x) => x.slug === model);
  if (!m) return `catalog lacks ${model}`;
  const ok = m.capabilities?.optionDescriptors?.some((o) => o.id === option && o.options?.some((v) => v.id === value));
  return ok ? null : `catalog lacks ${option}=${value}`;
}

function candidate(ctx, key, value) {
  const [lab, driver, model, option] = MODELS[key];
  const instance = instanceFor(ctx.settings, driver);
  const reason = instance.reason ?? catalogReason(ctx.catalogs, instance.id, driver, model, option, value);
  if (reason) { ctx.excluded.push({ lab, model, reason }); return null; }
  const pool = { state: 'unknown', headroom: 0, remaining: null, ...ctx.pools?.[lab], lab };
  // An unknown pool is no evidence for a move. Exclude it like a catalog gap.
  if (ctx.rebalance && !BLOCKED.has(pool.state) && !measuredPool(ctx.pools?.[lab])) {
    ctx.excluded.push({ lab, model, reason: 'pool unknown' });
    return null;
  }
  const target = assertAllowed({ providerInstanceId: instance.id, model, options: { [option]: value } }, ctx.role);
  // delegate_task takes target; t3_thread_launch takes modelSelection.
  return { lab, model, pool, target,
    modelSelection: { provider: driver, instanceId: instance.id, model, options: { ...target.options } } };
}

function usable(ctx, cands, blocked = BLOCKED) {
  return cands.filter((c) => {
    if (c && blocked.has(c.pool.state)) ctx.excluded.push({ lab: c.lab, model: c.model, reason: `pool ${c.pool.state}` });
    return c && !blocked.has(c.pool.state);
  });
}
const trusted = (c) => measuredPool(c.pool) && !c.pool.stale;
function best(ctx, cands, prefer = null, guarded = false) {
  // Emergency moves require a healthy destination before the normal tie-break applies.
  const eligible = ctx.rebalance === 'emergency' ? cands.filter((c) => c.pool.state === 'ok') : cands;
  const own = eligible.find((c) => c.lab === prefer);
  // A guarded preference yields when its pool is unknown or stale, so that it never beats measured headroom.
  const yields = guarded && own && !trusted(own) && eligible.some((c) => c !== own && trusted(c));
  const leadingPool = rank(eligible.map((c) => c.pool), yields ? null : prefer)[0];
  return eligible.find((c) => c.pool === leadingPool) ?? null;
}
// First healthy in priority order; otherwise the best-paced behind candidate.
function firstHealthy(ctx, cands) {
  const open = usable(ctx, cands);
  return open.find((c) => HEALTHY.has(c.pool.state)) ?? best(ctx, open);
}

function ownerPick(ctx, current, prefer) {
  const cands = usable(ctx, [candidate(ctx, 'neon', 'high'), candidate(ctx, 'astra', 'high'), candidate(ctx, 'opus', 'high')]);
  // One -20 floor for every lab, so that Opus is a normal owner rather than an overflow.
  const live = cands.filter((c) => {
    if (c.pool.headroom >= -20) return true;
    ctx.excluded.push({ lab: c.lab, model: c.model, reason: 'headroom below -20' });
    return false;
  });
  // Every eligible incumbent (ok, unknown or behind) stays until a 10-point lead, so that the default never flaps.
  // Only challengers that lead alone compete, so that a band preference never switches to a near lab.
  const kept = live.find((c) => c.model === current);
  const ahead = kept ? live.filter((c) => c.pool.headroom >= kept.pool.headroom + 10) : live;
  if (kept && !ahead.length) return kept;
  return best(ctx, ahead, prefer, true);
}

function choose(role, ctx, o) {
  const high = (keys) => keys.map((k) => candidate(ctx, k, 'high'));
  const prefer = preferredLab(role, o.purpose, ctx.banned);
  // The driver's Astra tie-break predates the freshness guard and stays unguarded.
  const guarded = role !== 'axstack-driver' || o.purpose !== undefined;
  switch (role) {
    case 'axstack-owner': return ownerPick(ctx, o.current, prefer);
    case 'axstack-driver':
      // A --lab pin never substitutes; otherwise headroom paces and the role preference wins only inside the band.
      return best(ctx, usable(ctx, high(o.lab ? [KEY_OF[o.lab]] : ['astra', 'opus', 'neon'])), prefer, guarded);
    case 'axstack-author': {
      // An explicit complex selection is one required binding, so that it holds rather than substitute.
      if (o.purpose === 'complex') return usable(ctx, [candidate(ctx, 'astra', 'medium')])[0] ?? null;
      // Routine writing binds Sol for OpenAI; performance and investigation keep Astra.
      const keys = o.purpose === undefined ? { ...KEY_OF, openai: 'sol' } : KEY_OF;
      return best(ctx, usable(ctx, high(o.lab ? [keys[o.lab]] : [keys.openai, 'opus', 'neon'])), prefer, guarded);
    }
    case 'axstack-reviewer':
      for (const k of ['neon', 'astra', 'opus']) {
        if (ctx.banned.has(MODELS[k][0])) ctx.excluded.push({ lab: MODELS[k][0], model: MODELS[k][2], reason: 'author or excluded lab' });
      }
      return best(ctx, usable(ctx, high(['neon', 'astra', 'opus'].filter((k) => !ctx.banned.has(MODELS[k][0])))), prefer, true);
    case 'axstack-scout': return firstHealthy(ctx, [candidate(ctx, 'astra', 'medium')]);
    case 'axstack-verifier':
      // Pinned model and effort: never substitute, because verification evidence must come from this binding.
      return usable(ctx, [candidate(ctx, 'astra', o.mode === 'video' ? 'high' : 'medium')], new Set(['exhausted', 'throttled']))[0] ?? null;
    case 'axstack-sweeper':
      // Maintenance binds Haiku medium only within its context limit, so that a larger sweep holds.
      if (o.purpose === 'maintenance') {
        if (o.tokens > MAINTENANCE_TOKENS) { ctx.reason = 'maintenance sweep above 80k tokens'; return null; }
        return usable(ctx, [candidate(ctx, 'haiku', 'medium')])[0] ?? null;
      }
      // Existing collection, triage and merge automation keeps the fixed Neon medium chain.
      return firstHealthy(ctx, ['neon', 'opus', 'astra'].map((k) => candidate(ctx, k, 'medium')));
    default: throw Error(`unknown role ${role}`);
  }
}

// Fable falls back to Opus on a closed gate or a catalog gap, so that Claude keeps its council seat.
function council(ctx) {
  const gate = ctx.pools?.claude?.fable?.councilOk !== false;
  if (!gate) ctx.excluded.push({ lab: 'claude', model: MODELS.fable[2], reason: 'Fable council gate closed' });
  const claude = (gate && candidate(ctx, 'fable', 'high')) || candidate(ctx, 'opus', 'high');
  return usable(ctx, [claude, candidate(ctx, 'neon', 'high'), candidate(ctx, 'astra', 'high')]);
}

/** @param {{ role: string, rebalance?: 'normal' | 'emergency', pools?: any, settings?: any, catalogs?: any[] | null, current?: string, lab?: string,
 *   authorLabs?: string[], exclude?: string[], tokens?: number, mode?: string, purpose?: string }} o */
export function pick(o) {
  checkRequest(o);
  // Reviewers exclude every writer and excluded lab before pacing.
  const banned = new Set(o.role === 'axstack-reviewer' ? [...(o.authorLabs ?? []), ...(o.exclude ?? [])].map(labOf) : []);
  /** @type {any} */
  const ctx = { role: o.role, rebalance: o.rebalance, pools: o.pools ?? {}, settings: o.settings, catalogs: o.catalogs ?? null,
    excluded: [], banned, reason: null };
  const degraded = Object.values(ctx.pools).filter((p) => p?.degraded || p?.partial || p?.stale).map((p) => p.lab);
  const base = { role: o.role, ...(o.purpose === undefined ? {} : { purpose: o.purpose }), pools: ctx.pools,
    excluded: ctx.excluded, degraded };
  if (o.role === 'axstack-council') {
    const members = council(ctx);
    if (members.length < 2) return { ...base, action: 'held', reason: 'council needs at least two available labs' };
    return { ...base, action: 'pick', seats: members.map((c) => ({ lab: c.lab, target: c.target, modelSelection: c.modelSelection })) };
  }
  const chosen = choose(o.role, ctx, o);
  if (!chosen) return { ...base, action: 'held', reason: ctx.reason ?? `no eligible target for ${o.role}` };
  return { ...base, action: 'pick', lab: chosen.lab, target: chosen.target, modelSelection: chosen.modelSelection };
}
