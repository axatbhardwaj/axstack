// Pure role policy: paced pools + optional catalogs -> one T3 target, a council, or a hold.
import { compare } from './quota-pace.js';

const MODELS = {
  neon: ['google', 'antigravity', 'gemini-4-neon', 'thought_level'],
  astra: ['openai', 'codex', 'gpt-6.3-astra', 'reasoningEffort'],
  sol: ['openai', 'codex', 'gpt-6.2-sol', 'reasoningEffort'],
  opus: ['claude', 'claudeAgent', 'claude-opus-5-5', 'effort'],
  fable: ['claude', 'claudeAgent', 'claude-fable-5-2', 'effort'],
  haiku: ['claude', 'claudeAgent', 'claude-haiku-5-5', 'effort'],
};
const BLOCKED = new Set(['exhausted', 'throttled', 'reserve']);
const HEALTHY = new Set(['ok', 'unknown']);
export const ROLES = ['axstack-owner', 'axstack-driver', 'axstack-author', 'axstack-reviewer', 'axstack-scout',
  'axstack-escalate', 'axstack-verifier', 'axstack-sweeper', 'council'];

// Code-level bans: no low/xhigh/max/Ultrafast, no Sonnet, frontier ceiling high, Haiku medium only.
export function assertAllowed(target) {
  const value = target?.options?.[0]?.value;
  if (/^claude-sonnet-/.test(target?.model)) throw Error('Sonnet targets are banned');
  const allowed = /^claude-haiku-/.test(target.model) ? ['medium'] : ['medium', 'high'];
  if (target.options.length !== 1 || !allowed.includes(value)) throw Error(`banned effort ${value} for ${target.model}`);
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
  return { lab, model, pool, target: assertAllowed({ providerInstanceId: instance.id, model, options: [{ id: option, value }] }) };
}

function usable(ctx, cands, blocked = BLOCKED) {
  return cands.filter((c) => {
    if (c && blocked.has(c.pool.state)) ctx.excluded.push({ lab: c.lab, model: c.model, reason: `pool ${c.pool.state}` });
    return c && !blocked.has(c.pool.state);
  });
}
const best = (cands) => [...cands].sort((a, b) => compare(a.pool, b.pool))[0] ?? null;
// First healthy in priority order; otherwise the best-paced behind candidate.
function firstHealthy(ctx, cands) {
  const open = usable(ctx, cands);
  return open.find((c) => HEALTHY.has(c.pool.state)) ?? best(open);
}

function owner(ctx, current) {
  const cands = [candidate(ctx, 'neon', 'high'), candidate(ctx, 'astra', 'high')];
  const live = usable(ctx, cands)
    .filter((c) => {
      if (c.pool.headroom >= -20) return true;
      ctx.excluded.push({ lab: c.lab, model: c.model, reason: 'headroom below -20' });
      return false;
    });
  // Overflow needs both labs out on pace evidence; a catalog gap holds instead.
  if (!live.length) return cands.every(Boolean) ? firstHealthy(ctx, [candidate(ctx, 'opus', 'high')]) : null;
  const kept = live.find((c) => c.model === current && HEALTHY.has(c.pool.state));
  // Unknown telemetry is no evidence for a switch, so an unknown current default stays.
  if (kept && (kept.pool.state === 'unknown' || !live.some((c) => c.pool.headroom - kept.pool.headroom >= 10))) return kept;
  return best(live);
}

const ORDER = { claude: ['opus', 'astra', 'neon'], google: ['neon', 'opus', 'astra'], openai: ['astra', 'opus', 'neon'] };

function choose(role, ctx, o) {
  const high = (keys) => keys.map((k) => candidate(ctx, k, 'high'));
  switch (role) {
    case 'axstack-owner': return owner(ctx, o.current);
    case 'axstack-driver': return firstHealthy(ctx, high(ORDER.claude));
    case 'axstack-author': return firstHealthy(ctx, high(ORDER[o.lab] ?? ORDER.claude));
    case 'axstack-reviewer': {
      const banned = new Set([...(o.authorLabs ?? []), ...(o.exclude ?? [])]);
      for (const k of ['neon', 'astra', 'opus']) {
        if (banned.has(MODELS[k][0])) ctx.excluded.push({ lab: MODELS[k][0], model: MODELS[k][2], reason: 'author or excluded lab' });
      }
      return best(usable(ctx, high(['neon', 'astra', 'opus'].filter((k) => !banned.has(MODELS[k][0])))));
    }
    case 'axstack-scout': return firstHealthy(ctx, [candidate(ctx, (o.tokens ?? 0) > 80000 ? 'opus' : 'haiku', 'medium')]);
    case 'axstack-escalate': {
      if (o.kind === 'concrete') return firstHealthy(ctx, high(['astra', 'neon']));
      const gate = ctx.pools?.claude?.fable?.autoOk === true;
      if (!gate) ctx.excluded.push({ lab: 'claude', model: MODELS.fable[2], reason: 'Fable auto gate closed' });
      const fable = gate ? usable(ctx, [candidate(ctx, 'fable', 'high')])[0] : null;
      return fable ?? best(usable(ctx, high(['astra', 'neon'])));
    }
    case 'axstack-verifier':
      // Pinned lab: never substitute, because verification evidence must come from this model.
      return usable(ctx, [candidate(ctx, o.mode === 'video' ? 'astra' : 'sol', 'high')], new Set(['exhausted', 'throttled']))[0] ?? null;
    case 'axstack-sweeper': return firstHealthy(ctx, ['neon', 'opus', 'astra'].map((k) => candidate(ctx, k, 'medium')));
    default: throw Error(`unknown role ${role}`);
  }
}

function council(ctx) {
  const claude = ctx.pools?.claude?.fable?.councilOk === false ? 'opus' : 'fable';
  if (claude === 'opus') ctx.excluded.push({ lab: 'claude', model: MODELS.fable[2], reason: 'Fable council gate closed' });
  return usable(ctx, [candidate(ctx, claude, 'high'), candidate(ctx, 'neon', 'high'), candidate(ctx, 'astra', 'high')]);
}

/** @param {{ role: string, pools?: any, settings?: any, catalogs?: any[] | null, current?: string, lab?: string,
 *   authorLabs?: string[], exclude?: string[], tokens?: number, kind?: string, mode?: string }} o */
export function pick(o) {
  if (!ROLES.includes(o.role)) throw Error(`unknown role ${o.role}`);
  const ctx = { pools: o.pools ?? {}, settings: o.settings, catalogs: o.catalogs ?? null, excluded: [] };
  const degraded = Object.values(ctx.pools).filter((p) => p?.degraded || p?.partial || p?.stale).map((p) => p.lab);
  const base = { role: o.role, pools: ctx.pools, excluded: ctx.excluded, degraded };
  if (o.role === 'council') {
    const members = council(ctx);
    if (members.length < 2) return { ...base, action: 'held', reason: 'council needs at least two available labs' };
    return { ...base, action: 'pick', labs: members.map((c) => c.lab), targets: members.map((c) => c.target) };
  }
  const chosen = choose(o.role, ctx, o);
  if (!chosen) return { ...base, action: 'held', reason: `no eligible target for ${o.role}` };
  return { ...base, action: 'pick', lab: chosen.lab, target: chosen.target };
}
