#!/usr/bin/env bun
// axstack-quota: paced subscription status, role picks, saved default and manual holds.
import * as fs from 'node:fs';
import { commit } from './default-settings.js';
import { clearHold, defaultCachePath, setHold, updateCache } from './quota-cache.js';
import { LABS } from './quota-pace.js';
import { pick, ROLES } from './quota-pick.js';
import { gather, loadCatalogs, loadSettings } from './quota-sources.js';

export const help = `Usage: axstack-quota <command> [flags]
Commands:
  status       Paced pool state for claude, openai and google
  pick         One role target (--role ID) or blind high council (--role axstack-council | --council);
               each pick has target (delegate_task) and modelSelection (t3_thread_launch)
  default      Saved New-chat default via axstack-owner pacing; dry-run unless --apply
  hold         Treat --lab as exhausted until --until ISO
  clear-hold   Remove the manual hold for --lab
Flags:
  --settings FILE     T3 settings (default ~/.t3/userdata/settings.json)
  --usage-file FILE   Snapshot array (cliproxy accounts, antigravity buckets) instead of the live hub
  --cache-file FILE   Quota cache (default $XDG_CACHE_HOME or ~/.cache, /axstack/quota.json; with
                      --usage-file only when given)
  --no-cache          Skip the 90s fresh-cache read; 6h stale fallback and holds still apply
  --catalog-dir DIR   T3 provider caches; verifies model, option and ready instance
                      (default for default: caches beside userdata; pick verifies only when given)
  --now ISO           Fixture clock; requires --usage-file
  --json              JSON output (status prints a table otherwise)
  --role ID           ${ROLES.join('|')}
  --council           Alias of --role axstack-council: Fable (or Opus) / Neon / Astra high seats; needs two labs
  --author-lab LAB    Repeatable; reviewer never shares an author lab
  --exclude LAB       Repeatable; reviewer exclusion
  --lab LAB           Driver/author pin (holds rather than substitute); hold/clear-hold lab
  --tokens N          Scout context; above 80000 promotes Haiku to Opus medium
  --mode M            Verifier: browser | device | video
  --current MODEL     Owner hysteresis: keep any eligible incumbent unless a challenger leads by 10 headroom
  --apply | --dry-run Default only; dry-run is the default
  --until ISO         Hold expiry
Labs: ${LABS.join('|')}. Effort ceiling high; low, Ultrafast and Sonnet targets are banned.
Exit: 0 ok, 1 error, 2 hold (no eligible target, or default kept).
Reads: settings, provider catalogs, usage file, quota cache and the configured cliproxy hub
(read-only usage endpoints; masked keys resolved in memory, never printed).
Writes: only the quota cache file (0600, new dirs 0700, sibling .lock dir, atomic, hashed keys, no emails
or secrets; refused when it names --settings or --usage-file) and, on default --apply, the global defaultModelSelection in settings (lock + atomic rename).`;

const VALUE = ['--settings', '--usage-file', '--cache-file', '--now', '--catalog-dir', '--role', '--lab', '--tokens',
  '--mode', '--current', '--until'];
const MULTI = ['--author-lab', '--exclude'];
const BOOL = ['--no-cache', '--json', '--apply', '--dry-run', '--council'];

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const f = { command, '--author-lab': [], '--exclude': [] };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (BOOL.includes(flag)) {
      if (f[flag]) throw Error(`duplicate ${flag}`);
      f[flag] = true;
    } else if (VALUE.includes(flag) || MULTI.includes(flag)) {
      const value = rest[++i];
      if (value === undefined || value === '' || value.startsWith('--')) throw Error(`missing value for ${flag}`);
      if (MULTI.includes(flag)) f[flag].push(value);
      else if (Object.hasOwn(f, flag)) throw Error(`duplicate ${flag}`);
      else f[flag] = value;
    } else throw Error(`unknown argument ${flag}`);
  }
  for (const lab of [...f['--author-lab'], ...f['--exclude'], ...(f['--lab'] ? [f['--lab']] : [])]) {
    if (!LABS.includes(lab)) throw Error(`invalid lab ${lab}`);
  }
  if (f['--apply'] && f['--dry-run']) throw Error('conflicting --apply and --dry-run');
  if (f['--now'] && !Object.hasOwn(f, '--usage-file')) throw Error('--now requires --usage-file');
  if (f['--tokens'] !== undefined && !/^\d+$/.test(f['--tokens'])) throw Error('--tokens must be a non-negative integer');
  if (f['--mode'] && !['browser', 'device', 'video'].includes(f['--mode'])) throw Error('invalid --mode');
  return f;
}

const settingsDefault = () => `${process.env.HOME}/.t3/userdata/settings.json`;

function sameFile(a, b) {
  try {
    const x = fs.statSync(a);
    const y = fs.statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch { return false; }
}

// Checked before any cache write, so that a dry-run or hold can never overwrite an input file.
function refuseInputCache(cachePath, inputs) {
  for (const input of inputs) {
    if (cachePath && input && sameFile(cachePath, input)) throw Error('--cache-file must differ from --settings and --usage-file');
  }
}

// An empty value is no path, so that it never falls back to a default or the live hub.
function value(f, flag) {
  if (Object.hasOwn(f, flag) && (typeof f[flag] !== 'string' || f[flag] === '')) throw Error(`missing value for ${flag}`);
  return f[flag];
}

async function inputs(f, required) {
  const now = f['--now'] ? Date.parse(f['--now']) : Date.now();
  if (!Number.isFinite(now)) throw Error('invalid --now');
  let loaded = null;
  const settingsPath = value(f, '--settings');
  const usagePath = value(f, '--usage-file');
  const hasUsage = Object.hasOwn(f, '--usage-file');
  try { loaded = loadSettings(settingsPath ?? settingsDefault()); }
  catch (error) { if (settingsPath || required) throw error; }
  const usage = hasUsage ? JSON.parse(await Bun.file(usagePath).text()) : null;
  // A supplied usage file is the only source, so that a null or object never falls through to the live hub.
  if (hasUsage && !Array.isArray(usage)) throw Error('--usage-file must hold a snapshot array');
  const cachePath = value(f, '--cache-file') ?? (hasUsage ? null : defaultCachePath());
  refuseInputCache(cachePath, [loaded?.path, usagePath]);
  const g = await gather({ settings: loaded?.settings, settingsPath: loaded?.path, agySettingsPath: settingsPath ?? settingsDefault(), usage, cachePath,
    noCache: f['--no-cache'] === true, now });
  return { now, loaded, g };
}

export function decideDefault(settings, pools, catalogs) {
  const result = { action: 'held', selection: settings.defaultModelSelection,
    projectOverrides: Object.entries(settings.projectSettingsOverrides ?? {})
      .filter(([, p]) => p?.defaultModelSelection !== undefined).map(([id]) => id) };
  // No telemetry anywhere is no evidence; keep the saved default rather than guess.
  if (LABS.every((lab) => pools[lab]?.state === 'unknown')) return { ...result, reason: 'all pools unknown; default kept' };
  /** @type {any} */
  const r = pick({ role: 'axstack-owner', pools, settings, catalogs, current: settings.defaultModelSelection?.model });
  if (r.action !== 'pick') return { ...result, reason: r.reason, excluded: r.excluded };
  // settings.json keeps T3's [{ id, value }] option list, unlike the delegate and launch option map.
  const selection = { instanceId: r.target.providerInstanceId, model: r.target.model,
    options: Object.entries(r.target.options).map(([id, v]) => ({ id, value: v })) };
  const same = JSON.stringify(selection) === JSON.stringify(settings.defaultModelSelection);
  return { ...result, action: same ? 'unchanged' : 'update', reason: same ? 'stable default' : 'paced owner target',
    lab: r.lab, selection, excluded: r.excluded };
}

export async function runDefault(f) {
  const { loaded, g } = await inputs(f, true);
  const dir = loaded.path.slice(0, loaded.path.lastIndexOf('/'));
  const catalogs = loadCatalogs(loaded.settings, f['--catalog-dir'] ?? `${dir}/../caches`);
  /** @type {any} */
  const result = { ...decideDefault(loaded.settings, g.pools, catalogs), pools: g.pools, source: g.source,
    ...(g.hubError ? { hubError: g.hubError } : {}), mode: f['--apply'] ? 'apply' : 'dry-run' };
  if (result.action === 'update' && f['--apply']) {
    const status = commit(loaded.path, loaded.original, result.selection);
    result.action = status === 'updated' ? 'updated' : 'held';
    if (status !== 'updated') result.reason = status;
  }
  return result;
}

const fmt = (v) => (v === null ? '   n/a' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}`.padStart(6));
function table(pools) {
  return Object.values(pools).map((p) => `${p.lab.padEnd(7)} ${p.state.padEnd(10)} H ${fmt(p.headroom)}  R ${fmt(p.remaining)}`
    + `  seats ${p.viableAccounts}/${p.knownAccounts} viable${p.hold ? ` hold until ${p.hold}` : ''}`
    + `${p.degraded ? ' degraded' : ''}${p.stale ? ' stale' : ''}${p.fable?.used != null ? ` fable ${p.fable.used.toFixed(0)}%` : ''}`)
    .join('\n');
}

async function run(f) {
  const print = (value) => console.log(JSON.stringify(value, null, f['--json'] ? 0 : 2));
  switch (f.command) {
    case 'status': {
      const { now, g } = await inputs(f, false);
      if (f['--json']) print({ action: 'status', now: new Date(now).toISOString(), ...g });
      else console.log(table(g.pools));
      return 0;
    }
    case 'pick': {
      if (f['--council'] && f['--role'] && f['--role'] !== 'axstack-council') throw Error('conflicting --council and --role');
      const role = f['--council'] ? 'axstack-council' : f['--role'];
      if (!role) throw Error('pick needs --role or --council');
      const { loaded, g } = await inputs(f, false);
      const catalogs = f['--catalog-dir'] ? loadCatalogs(loaded?.settings, f['--catalog-dir']) : null;
      const r = pick({ role, pools: g.pools, settings: loaded?.settings, catalogs, current: f['--current'], lab: f['--lab'],
        authorLabs: f['--author-lab'], exclude: f['--exclude'], mode: f['--mode'],
        tokens: f['--tokens'] === undefined ? undefined : Number(f['--tokens']) });
      print(r);
      return r.action === 'held' ? 2 : 0;
    }
    case 'default': {
      const r = await runDefault(f);
      print(r);
      return r.action === 'held' ? 2 : 0;
    }
    case 'hold':
    case 'clear-hold': {
      if (!f['--lab']) throw Error(`${f.command} needs --lab`);
      const path = value(f, '--cache-file') ?? defaultCachePath();
      refuseInputCache(path, [value(f, '--settings') ?? settingsDefault(), value(f, '--usage-file')]);
      const now = Date.now();
      const next = updateCache(path, (cache) => (f.command === 'hold' ? setHold(cache, f['--lab'], f['--until'], now)
        : clearHold(cache, f['--lab'])));
      print({ action: f.command, lab: f['--lab'], holds: next.holds });
      return 0;
    }
    default: throw Error(`unknown command ${f.command ?? ''}`.trim());
  }
}

export async function main(argv) {
  if (argv.length === 0 || argv.includes('--help')) { console.log(help); return 0; }
  try { return await run(parseArgs(argv)); }
  catch (error) {
    // Parser messages can quote input bytes, so that JSON errors are reported generically.
    console.error(`axstack-quota: ${error instanceof SyntaxError ? 'invalid JSON input' : error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
