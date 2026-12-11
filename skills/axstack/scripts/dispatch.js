#!/usr/bin/env bun
// Deterministic v2 dispatch CLI: wraps quota-pick.js with worktree isolation,
// cross-lab review round caps, live capabilities validation, and council modes.
import * as fs from 'node:fs';
import { activeHolds, defaultCachePath, FRESH_TTL, readCache } from './quota-cache.js';
import { DRIVERS, LABS } from './quota-pace.js';
import { pick, ROLES } from './quota-pick.js';
import { gather, loadCatalogs, loadSettings } from './quota-sources.js';

export const help = `Usage:
  axstack dispatch --role <id> [--author-lab LAB]... [--lab LAB] [--exclude LAB]...
                   [--tokens N] [--mode browser|device|video] [--round N] [--security]
                   [--capabilities FILE] [--settings FILE] [--usage-file FILE]
                   [--catalog-dir DIR] [--cache-file FILE] [--now ISO] [--json]
  axstack dispatch --council [--judge] [--capabilities FILE] [...] [--json]
Flags: --role (${ROLES.join('|')}), --council, --judge, --author-lab, --lab, --exclude,
  --tokens, --mode (browser|device|video), --round, --security, --capabilities,
  --settings, --usage-file, --catalog-dir, --cache-file, --now, --json, --help.
Read-only: reads settings, usage snapshots, quota cache, catalogs, and capabilities JSON;
writes nothing and retains no state.
Exit codes: 0 ok, 1 error, 2 hold/blocked.`;

const VALUE = ['--role', '--lab', '--tokens', '--mode', '--round', '--capabilities',
  '--settings', '--usage-file', '--catalog-dir', '--cache-file', '--now'];
const MULTI = ['--author-lab', '--exclude'];
const BOOL = ['--council', '--judge', '--security', '--json'];
const DELEGATE_ROLE = {
  'axstack-author': 'implementation', 'axstack-reviewer': 'review',
  'axstack-scout': 'research', 'axstack-verifier': 'test', 'axstack-sweeper': 'general',
};

export function parseArgs(argv) {
  const f = { '--author-lab': [], '--exclude': [] };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (BOOL.includes(flag)) {
      if (f[flag]) throw Error(`duplicate ${flag}`);
      f[flag] = true;
    } else if (VALUE.includes(flag) || MULTI.includes(flag)) {
      const val = argv[++i];
      if (val === undefined || val === '' || val.startsWith('--')) throw Error(`missing value for ${flag}`);
      if (MULTI.includes(flag)) f[flag].push(val);
      else if (Object.hasOwn(f, flag)) throw Error(`duplicate ${flag}`);
      else f[flag] = val;
    } else throw Error(`unknown argument ${flag}`);
  }
  for (const lab of [...f['--author-lab'], ...f['--exclude'], ...(f['--lab'] ? [f['--lab']] : [])]) {
    if (!LABS.includes(lab)) throw Error(`invalid lab ${lab}`);
  }
  if (f['--council'] && f['--role'] && f['--role'] !== 'axstack-council') throw Error('conflicting --council and --role');
  const role = f['--council'] ? 'axstack-council' : f['--role'];
  if (!role) throw Error('dispatch requires --role or --council');
  if (!ROLES.includes(role)) throw Error(`unknown role ${role}`);
  if (f['--judge'] && role !== 'axstack-council') throw Error('--judge requires --council');
  if (f['--now'] && !Object.hasOwn(f, '--usage-file')) throw Error('--now requires --usage-file');
  if (f['--tokens'] !== undefined && !/^\d+$/.test(f['--tokens'])) throw Error('--tokens must be a non-negative integer');
  if (f['--round'] !== undefined && !/^[1-9]\d*$/.test(f['--round'])) throw Error('--round must be a positive integer');
  if (f['--mode'] && !['browser', 'device', 'video'].includes(f['--mode'])) throw Error('invalid --mode');
  return { ...f, role };
}

export function capabilityMismatch(capabilities, target, driver = null) {
  if (!Array.isArray(capabilities?.providers)) return 'invalid capabilities payload: missing providers array';
  const p = capabilities.providers.find((x) => x?.providerInstanceId === target.providerInstanceId);
  if (!p) return `capabilities missing providerInstanceId ${target.providerInstanceId}`;
  if (driver && p.driverKind && p.driverKind !== driver) return `capabilities driver mismatch for ${target.providerInstanceId}`;
  if (p.canRunChildTask !== true) return `capabilities ${target.providerInstanceId} canRunChildTask is not true`;
  const m = Array.isArray(p.models) ? p.models.find((x) => x?.id === target.model) : null;
  if (!m) return `capabilities ${target.providerInstanceId} lacks model ${target.model}`;
  for (const [k, v] of Object.entries(target.options ?? {})) {
    const opt = Array.isArray(m.options) ? m.options.find((o) => o?.id === k) : null;
    if (!opt || !Array.isArray(opt.values) || !opt.values.includes(v)) {
      return `capabilities ${target.providerInstanceId}/${target.model} lacks option ${k}=${v}`;
    }
  }
  return null;
}

function capabilitiesToCatalogs(capabilities) {
  if (!Array.isArray(capabilities?.providers)) throw Error('--capabilities must contain a providers array');
  return capabilities.providers.map((p) => ({
    instanceId: p.providerInstanceId, driver: p.driverKind,
    enabled: p.canRunChildTask === true, installed: p.canRunChildTask === true,
    status: p.canRunChildTask === true ? 'ready' : 'unavailable',
    models: (Array.isArray(p.models) ? p.models : []).map((m) => ({
      slug: m.id,
      capabilities: {
        optionDescriptors: (Array.isArray(m.options) ? m.options : []).map((o) => ({
          id: o.id, options: (Array.isArray(o.values) ? o.values : []).map((id) => ({ id })),
        })),
      },
    })),
  }));
}

function intersectCatalogs(a, b) {
  return a.map((ca) => {
    const cb = b.find((x) => x?.instanceId === ca?.instanceId && x?.driver === ca?.driver);
    if (cb?.status !== 'ready' || ca.status !== 'ready') return { ...ca, enabled: false, status: 'unavailable', models: [] };
    const models = (ca.models ?? []).flatMap((ma) => {
      const mb = (cb.models ?? []).find((x) => x.slug === ma.slug);
      if (!mb) return [];
      const optionDescriptors = (ma.capabilities?.optionDescriptors ?? []).flatMap((oa) => {
        const ob = (mb.capabilities?.optionDescriptors ?? []).find((x) => x.id === oa.id);
        const allowed = new Set((ob?.options ?? []).map((v) => v.id));
        const options = (oa.options ?? []).filter((v) => allowed.has(v.id));
        return options.length ? [{ id: oa.id, options }] : [];
      });
      return [{ slug: ma.slug, capabilities: { optionDescriptors } }];
    });
    return { ...ca, models };
  });
}

function annotateCapabilities(excluded, capabilities, settings) {
  if (!capabilities) return excluded;
  return excluded.map((e) => {
    if (!e.reason?.startsWith('catalog')) return e;
    const driver = DRIVERS[e.lab];
    const id = settings
      ? Object.entries(settings.providerInstances ?? {}).find(([, p]) => p?.enabled === true && p.driver === driver)?.[0] ?? driver
      : driver;
    const opt = e.reason.match(/^catalog lacks ([^=]+)=(.+)$/);
    const detail = capabilityMismatch(capabilities, {
      providerInstanceId: id, model: e.model, options: opt ? { [opt[1]]: opt[2] } : {},
    }, driver);
    return detail ? { ...e, reason: `capability mismatch: ${detail}` } : e;
  });
}

async function readInputs(f) {
  const now = f['--now'] ? Date.parse(f['--now']) : Date.now();
  if (!Number.isFinite(now)) throw Error('invalid --now');
  let loaded = null;
  try { loaded = loadSettings(f['--settings'] ?? `${process.env.HOME}/.t3/userdata/settings.json`); }
  catch (err) { if (f['--settings']) throw err; }
  const hasUsage = Object.hasOwn(f, '--usage-file');
  const usage = hasUsage ? JSON.parse(fs.readFileSync(f['--usage-file'], 'utf8')) : null;
  if (hasUsage && !Array.isArray(usage)) throw Error('--usage-file must hold a snapshot array');
  const cachePath = f['--cache-file'] ?? (hasUsage ? null : defaultCachePath());
  let cache = null;
  if (cachePath) { try { cache = readCache(cachePath); } catch { cache = null; } }
  const holds = cache ? activeHolds(cache, now) : {};
  const freshHit = !hasUsage && cache?.fetchedAt && now - Date.parse(cache.fetchedAt) >= 0 && now - Date.parse(cache.fetchedAt) <= FRESH_TTL;
  const g = await gather({
    settings: loaded?.settings, settingsPath: loaded?.path, usage,
    cachePath: freshHit ? cachePath : null, noCache: !freshHit, now,
  });
  for (const [lab, until] of Object.entries(holds)) {
    if (!g.pools[lab]) continue;
    g.pools[lab].hold = until;
    g.pools[lab].state = 'exhausted';
    if (lab === 'claude' && g.pools[lab].fable) Object.assign(g.pools[lab].fable, { autoOk: false, councilOk: false });
  }
  const capabilities = f['--capabilities'] ? JSON.parse(fs.readFileSync(f['--capabilities'], 'utf8')) : null;
  const dirCatalogs = f['--catalog-dir'] ? loadCatalogs(loaded?.settings, f['--catalog-dir']) : null;
  const capCatalogs = capabilities ? capabilitiesToCatalogs(capabilities) : null;
  return { loaded, g, capabilities, catalogs: dirCatalogs && capCatalogs ? intersectCatalogs(dirCatalogs, capCatalogs) : (capCatalogs ?? dirCatalogs) };
}

export async function dispatch(f) {
  const { role } = f;
  if (role === 'axstack-reviewer') {
    if (!f['--author-lab'].length) return { code: 2, result: { action: 'held', role, reason: 'missing --author-lab', excluded: [] } };
    const round = f['--round'] === undefined ? 1 : Number(f['--round']);
    const maxRounds = f['--security'] ? 3 : 2;
    if (round > maxRounds) {
      return {
        code: 2,
        result: {
          action: 'held', role, round, maxRounds, security: !!f['--security'],
          circuitBreaker: 'escalate-to-council', reason: `review round ${round} exceeds cap ${maxRounds}; escalate to council`, excluded: [],
        },
      };
    }
  }
  const { loaded, g, capabilities, catalogs } = await readInputs(f);
  /** @type {any} */
  const picked = pick({
    role, pools: g.pools, settings: loaded?.settings, catalogs, lab: f['--lab'], authorLabs: f['--author-lab'],
    exclude: f['--exclude'], mode: f['--mode'], tokens: f['--tokens'] === undefined ? undefined : Number(f['--tokens']),
  });
  const excluded = annotateCapabilities(picked.excluded, capabilities, loaded?.settings);
  if (picked.action !== 'pick') {
    const capReasons = excluded.filter((e) => e.reason?.startsWith('capability mismatch:')).map((e) => e.reason);
    return { code: 2, result: { ...picked, excluded, reason: capReasons.length ? `${picked.reason} (${capReasons.join('; ')})` : picked.reason } };
  }
  if (role === 'axstack-council') {
    const seats = picked.seats.map((seat) => ({ ...seat, delegateArgs: { role: 'design', isolation: 'shared', target: seat.target } }));
    const blindLabels = f['--judge'] ? ['A', 'B', 'C'].slice(0, seats.length) : undefined;
    const judgeRubric = blindLabels ? {
      forcedRank: blindLabels.map((_, i) => `#${i + 1}`),
      requiredSections: ['forced-rank', 'dealbreakers', 'best-idea-to-steal'], bannedScoring: '1-10',
    } : undefined;
    return { code: 0, result: { ...picked, excluded, seats, mode: f['--judge'] ? 'arena-judge' : 'fast-council', ...(blindLabels ? { blindLabels, judgeRubric } : {}) } };
  }
  if (capabilities) {
    const err = capabilityMismatch(capabilities, picked.target, DRIVERS[picked.lab]);
    if (err) return { code: 2, result: { ...picked, action: 'held', excluded, reason: `capability mismatch: ${err}` } };
  }
  if (role === 'axstack-driver') {
    const workspaceStrategy = { type: 'worktree', startFromOrigin: true };
    return {
      code: 0,
      result: { ...picked, excluded, launchMode: 't3_thread_launch', isolation: 'worktree', workspaceStrategy, launchArgs: { modelSelection: picked.modelSelection, workspaceStrategy } },
    };
  }
  if (role === 'axstack-owner') return { code: 0, result: { ...picked, excluded, launchMode: 'session' } };
  const isolation = role === 'axstack-author' ? 'worktree' : 'shared';
  const delegateArgs = { role: DELEGATE_ROLE[role], isolation, target: picked.target };
  const extra = role === 'axstack-reviewer'
    ? { round: f['--round'] === undefined ? 1 : Number(f['--round']), maxRounds: f['--security'] ? 3 : 2, security: !!f['--security'] } : {};
  return { code: 0, result: { ...picked, excluded, ...extra, launchMode: 'delegate_task', isolation, delegateArgs } };
}

export async function main(argv) {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) { console.log(help); return 0; }
  try {
    const f = parseArgs(argv);
    const { code, result } = await dispatch(f);
    console.log(JSON.stringify(result, null, f['--json'] ? 0 : 2));
    return code;
  } catch (err) {
    console.error(`axstack-dispatch: ${err instanceof SyntaxError ? 'invalid JSON input' : err.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
