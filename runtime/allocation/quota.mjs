#!/usr/bin/env -S -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u NODE_V8_COVERAGE node
// Adapted from Axstack 12.0.0, skills/axstack/scripts/quota.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// axstack-quota: paced subscription status, role picks, saved default and manual holds.
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { commit } from './default-settings.mjs';
import { activeHolds, checkEarlyHold, clearHold, defaultCachePath, readCacheState, repairCache, setHold, updateCache } from './quota-cache.mjs';
import { outlookHelp } from './quota-series.mjs';
import { LABS } from './quota-pace.mjs';
import {
  checkRequest, LAB_OPTIONS_HELP, labOf, PHASES, pick,
  provenanceGap, PURPOSES, ROLES,
} from './quota-pick.mjs';
import { planRebalance } from './quota-rebalance.mjs';
import { finalizeQuota, gather, loadCatalogs, loadSettings, mergeProbeIntoDisk, probeQuota } from './quota-sources.mjs';

export const help = `Usage: node runtime/allocation/quota.mjs <command> [flags]
Commands:
  status       Paced pool state for claude, openai and google; --json pools carry oldestCheckedAt, the ISO
               time of the oldest fresh healthy reading in the pool (null when none is proven, no identities)
  pick         One role target (--role ID) or a judged Council panel (--role axstack-council | --council);
               each selected seat has target (delegate_task) and modelSelection (t3_thread_launch)
  rebalance    Plan idle thread changes for t3_thread_configure (never changes threads)
  default      Saved New-chat default via axstack-owner pacing (Opus medium); dry-run unless --apply
  hold         Treat --lab as exhausted until --until ISO
  clear-hold   Remove the manual hold for --lab
  repair       Inspect damage without writing. Add --apply to save a private original and replace the cache.
               Give one --hold LAB=TIME (future date-time with zone) or --release LAB per unproven lab.
               Only a person may decide release. The tool cannot verify who decides.
               Deleting the cache loses all holds. A missing file counts as first use.
  spend report  Price-weighted turn spend by work, lab and host from export files (spend --help)
${outlookHelp}
Flags:
  --settings FILE     T3 settings (default ~/.t3/userdata/settings.json)
  --usage-file FILE   Snapshot array (cliproxy accounts, antigravity buckets) instead of live hub and local Antigravity cache reads
  --cache-file FILE   Quota cache (default $XDG_CACHE_HOME or ~/.cache, /axstack/quota.json; with
                      --usage-file only when given)
  --no-cache          Skip the 90s hub fresh-cache read and never write quota.json; local Antigravity cache (390s), 6h stale fallback and holds still apply
  --catalog-dir DIR   T3 provider caches; verifies model, option and ready instance
                      (default for default: caches beside userdata; pick and rebalance verify only when given)
  --now ISO           Fixture clock; requires --usage-file
  --json              JSON output (status prints a table otherwise)
  --role ID           ${ROLES.join('|')}; axstack-council and axstack-scout select panels
  --council           Alias of --role axstack-council. One proposal and one fresh blind high judge per family,
                      normally three families. Two require provider catalogs and fresh quota evidence: only
                      quota blocks one family below 5%, and both others are independently eligible above 10%.
                      Percentages use the tighter applicable quota window. Holds unless every seat in the
                      selected roster is available. Single-role filters are invalid on panels.
  --phase P           Council phase (${PHASES.join('|')}), default spec
  --budget            Budget research proposals with --phase research
  --author-lab LAB    Repeatable lab or complete writer model ID; reviewer never shares an author lab; providers,
                      lists and proxies exit 1; a reviewer without one holds before probing unless --purpose peer
  --lab LAB           Lab for pick, hold or clear-hold
  --tokens N          Context size for maintenance sweeps and Haiku Council seats (scout and budget research);
                      above 80000 holds; axstack-scout is the scouting panel
  --mode M            Verifier: browser | device | video; holds on exhausted, throttled or reserve pools
  --purpose P         Pick only, ${PURPOSES.join('|')}. Driver and author take performance and investigation
                      and prefer Neon inside the 0.06x band. Reviewer takes peer (prefers Neon) or release.
                      Release or installation reviewer picks require all writer labs and prefer healthy pools
                      to reserves. Picks are advisory. Release and installation approval gates apply separately.
                      Author complex pins Astra medium. Sweeper maintenance pins Haiku medium with --tokens
                      up to 80000. Planning uses --council.
  --current MODEL     Owner hysteresis: keep any eligible incumbent unless a challenger leads by 0.20x quotaPressure
  --security          Owner or driver pick only: use Opus high instead of routine Opus medium
  --threads FILE      T3 thread reads annotated with role axstack-owner or axstack-driver
  --cooldown-mins N   Minimum minutes since last recorded switch (default 180)
  --threshold D       Minimum scaled quotaPressure lead (decimal 0.00..9.99, default 0.40); blocked pools override both guards
  --record            Record planned thread IDs and switch times in the active cache, prune after 7 days
                      (rebalance is read-only by default; --usage-file needs --cache-file to record)
  --apply | --dry-run Default or repair; dry-run is the default
  --until ISO         Hold expiry
${LAB_OPTIONS_HELP}
Labs: ${LABS.join('|')}. Effort ceiling high; low and Ultrafast are banned. Sol, Sonnet, Haiku, Terra and
Helium serve only their scoped roles, Swarm seats or Council proposal seats. Hydrogen remains valid for existing pins.
Exit: 0 ok, 1 error, 2 hold (no eligible target, or default kept).
Reads: settings, provider catalogs, usage and thread files, quota cache, T3's published local Antigravity cache
(<t3Base>/caches/<instanceId>.json, 390s fresh, read-only, zero CLI probe) and the configured cliproxy hub
(read-only usage endpoints; masked keys resolved in memory, never printed).
Writes: only the quota cache file (0600, new dirs 0700, sibling .lock dir, atomic, hashed account keys, no emails
or secrets; skipped by --no-cache and read-only calls; refused when it names --settings, --threads, --usage-file or T3's Antigravity cache;
refuses to overwrite a corrupt cache file except by explicit repair) and, on default --apply, the global defaultModelSelection in settings (lock + atomic rename).`;

const VALUE = ['--settings', '--usage-file', '--cache-file', '--now', '--catalog-dir', '--role', '--lab', '--tokens',
  '--mode', '--current', '--until', '--threads', '--threshold', '--cooldown-mins', '--purpose', '--phase'];
const MULTI = ['--author-lab', '--exclude'];
const BOOL = ['--no-cache', '--json', '--apply', '--dry-run', '--council', '--record', '--budget', '--security'];

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const multi = command === 'repair' ? ['--hold', '--release'] : MULTI;
  const f = { command, '--author-lab': [], '--exclude': [] };
  if (command === 'repair') Object.assign(f, { '--hold': [], '--release': [] });
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (BOOL.includes(flag)) {
      if (f[flag]) throw Error(`duplicate ${flag}`);
      f[flag] = true;
    } else if (VALUE.includes(flag) || multi.includes(flag)) {
      const value = rest[++i];
      if (value === undefined || value === '' || value.startsWith('--')) throw Error(`missing value for ${flag}`);
      if (multi.includes(flag)) f[flag].push(value);
      else if (Object.hasOwn(f, flag)) throw Error(`duplicate ${flag}`);
      else f[flag] = value;
    } else throw Error(`unknown argument ${flag}`);
  }
  if (f['--lab'] && !LABS.includes(f['--lab'])) throw Error(`invalid lab ${f['--lab']}`);
  // Writer model IDs resolve by family, so that no alias evades a review exclusion.
  f['--author-lab'] = f['--author-lab'].map(labOf);
  f['--exclude'] = f['--exclude'].map(labOf);
  if (f['--apply'] && f['--dry-run']) throw Error('conflicting --apply and --dry-run');
  for (const flag of ['--role', '--council', '--purpose', '--phase', '--budget', '--security']) {
    if (f[flag] && command !== 'pick') throw Error(`${flag} requires pick`);
  }
  if (command === 'pick') {
    for (const flag of ['--apply', '--dry-run', '--until']) if (f[flag]) throw Error(`${flag} does not apply to pick`);
  }
  if (command === 'rebalance') {
    if (!f['--threads']) throw Error('rebalance needs --threads');
    if (f['--cooldown-mins'] !== undefined
      && (!/^\d+$/.test(f['--cooldown-mins']) || !Number.isSafeInteger(Number(f['--cooldown-mins'])))) {
      throw Error('--cooldown-mins must be a non-negative integer');
    }
    if (f['--threshold'] !== undefined) {
      const parsed = Number(f['--threshold']);
      if (!/^\d+\.\d{1,2}$/.test(f['--threshold']) || !Number.isFinite(parsed) || parsed < 0 || parsed > 9.99) {
        throw Error('--threshold must be a decimal between 0.00 and 9.99');
      }
    }
    if (f['--apply'] || f['--dry-run']) throw Error('rebalance is read-only unless --record is supplied');
  } else if (f['--record'] || f['--threads'] || f['--cooldown-mins'] || f['--threshold']) {
    throw Error('rebalance flags require rebalance');
  }
  if (f['--record'] && f['--usage-file'] && !f['--cache-file']) throw Error('--record with --usage-file requires --cache-file');
  if (f['--no-cache'] && (f['--record'] || f.command === 'repair' || f.command === 'hold' || f.command === 'clear-hold')) {
    throw Error('--no-cache conflicts with cache-writing commands');
  }
  if (f['--now'] && !Object.hasOwn(f, '--usage-file')) throw Error('--now requires --usage-file');
  if (f['--tokens'] !== undefined && !/^\d+$/.test(f['--tokens'])) throw Error('--tokens must be a non-negative integer');
  if (f['--mode'] && !['browser', 'device', 'video'].includes(f['--mode'])) throw Error('invalid --mode');
  return f;
}

const settingsDefault = () => (process.env.HOME ? `${process.env.HOME}/.t3/userdata/settings.json` : null);

function resolveExistingPrefix(p) {
  let cur = nodePath.resolve(p);
  const tail = [];
  for (;;) {
    try {
      const real = fs.realpathSync(cur);
      return tail.length ? nodePath.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = nodePath.dirname(cur);
      if (parent === cur) return nodePath.resolve(p);
      tail.push(nodePath.basename(cur));
      cur = parent;
    }
  }
}

function pathForms(p) {
  return [...new Set([nodePath.resolve(p), resolveExistingPrefix(p)])];
}

function sameFile(a, b) {
  for (const stat of [fs.statSync, fs.lstatSync]) {
    try {
      const x = stat(a);
      const y = stat(b);
      if (x.dev === y.dev && x.ino === y.ino) return true;
    } catch { /* fall through to dual-form path comparison */ }
  }
  const formsB = new Set(pathForms(b));
  return pathForms(a).some((form) => formsB.has(form));
}

function nativeCacheDirs(settingsPaths, catalogDir) {
  const dirs = [];
  for (const sPath of settingsPaths) {
    if (!sPath) continue;
    for (const form of pathForms(sPath)) {
      const cacheDir = nodePath.join(nodePath.dirname(nodePath.dirname(form)), 'caches');
      dirs.push(...pathForms(cacheDir));
    }
  }
  if (catalogDir) dirs.push(...pathForms(catalogDir));
  return [...new Set(dirs)];
}

// Checked before any cache write, so that a dry-run, hold or status can never overwrite an input or T3 cache file.
function guardCacheWrite(cachePath, { settingsPath, loadedPath, agySettingsPath, usagePath, threadsPath, catalogDir }) {
  if (!cachePath) return;
  const message = '--cache-file must differ from --settings, --usage-file, --threads and T3 Antigravity cache';
  const defaultSettings = settingsDefault();
  for (const input of [settingsPath, loadedPath, agySettingsPath, defaultSettings, usagePath, threadsPath]) {
    if (input && sameFile(cachePath, input)) throw Error(message);
  }
  const targetForms = pathForms(cachePath);
  const protectedDirs = nativeCacheDirs([settingsPath, loadedPath, agySettingsPath, defaultSettings], catalogDir);
  for (const dirForm of protectedDirs) {
    for (const targetForm of targetForms) {
      const rel = nodePath.relative(dirForm, targetForm);
      if (rel === '' || (rel !== '..' && !rel.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(rel))) {
        throw Error(message);
      }
    }
    let entries = [];
    try { entries = fs.readdirSync(dirForm); } catch { /* cache dir may not exist */ }
    for (const entry of entries) {
      if (entry.endsWith('.json') && sameFile(cachePath, nodePath.join(dirForm, entry))) {
        throw Error(message);
      }
    }
  }
}

// An empty value is no path, so that it never falls back to a default or the live hub.
function value(f, flag) {
  if (Object.hasOwn(f, flag) && (typeof f[flag] !== 'string' || f[flag] === '')) throw Error(`missing value for ${flag}`);
  return f[flag];
}

async function resolveBaseInputs(f, required) {
  let loaded = null;
  const settingsPath = value(f, '--settings');
  const usagePath = value(f, '--usage-file');
  const hasUsage = Object.hasOwn(f, '--usage-file');
  const agySettingsPath = settingsPath ?? settingsDefault();
  if (agySettingsPath) {
    try { loaded = loadSettings(agySettingsPath); }
    catch (error) { if (settingsPath || required) throw error; }
  } else if (required) {
    throw Error('settings path unavailable');
  }
  const usage = hasUsage ? JSON.parse(fs.readFileSync(usagePath, 'utf8')) : null;
  // A supplied usage file is the only source, so that a null or object never falls through to the live hub.
  if (hasUsage && !Array.isArray(usage)) throw Error('--usage-file must hold a snapshot array');
  const cachePath = value(f, '--cache-file') ?? (hasUsage ? null : defaultCachePath());
  guardCacheWrite(cachePath, {
    settingsPath,
    loadedPath: loaded?.path,
    agySettingsPath,
    usagePath,
    threadsPath: f['--threads'],
    catalogDir: f['--catalog-dir'],
  });
  const now = f['--now'] ? Date.parse(f['--now']) : Date.now();
  if (!Number.isFinite(now)) throw Error('invalid --now');
  return { now, loaded, usage, cachePath, agySettingsPath };
}

async function inputs(f, required, onHubFailure) {
  const { now, loaded, usage, cachePath, agySettingsPath } = await resolveBaseInputs(f, required);
  let cachePresent;
  const g = await gather({
    settings: loaded?.settings,
    settingsPath: loaded?.path,
    usage,
    cachePath,
    agySettingsPath,
    noCache: f['--no-cache'] === true,
    readOnly: f['--no-cache'] === true,
    readingClock: f.command === 'status',
    outlook: f.command === 'status',
    onHubFailure,
    now,
  }, present => { cachePresent = present; });
  const verify = () => { if (cachePath) readCacheState(cachePath, cachePresent); };
  return { now, loaded, g, verify };
}

async function inputsWithHubDiagnostics(f, required) {
  const lines = [];
  try {
    return await inputs(f, required, failure => { lines.push(JSON.stringify(failure)); });
  } finally {
    // Emit together in content order so neither request order nor completion order is exposed.
    if (lines.length) console.error(lines.sort().join('\n'));
  }
}

async function runRebalance(f) {
  const threads = JSON.parse(fs.readFileSync(f['--threads'], 'utf8'));
  if (!Array.isArray(threads) || threads.some((t) => typeof t?.threadId !== 'string' || !t.threadId.trim() || t.threadId !== t.threadId.trim())) {
    throw Error('--threads must hold an array of thread summaries with threadId');
  }
  const { now, loaded, usage, cachePath, agySettingsPath } = await resolveBaseInputs(f, false);
  const settings = loaded?.settings;
  const catalogs = f['--catalog-dir'] ? loadCatalogs(settings, f['--catalog-dir']) : null;
  const record = Boolean(f['--record']);
  const cooldownMs = f['--cooldown-mins'] === undefined ? undefined : Number(f['--cooldown-mins']) * 60000;
  const threshold = f['--threshold'] === undefined ? undefined : Number(f['--threshold']);

  const probe = await probeQuota({
    settings,
    settingsPath: loaded?.path,
    usage,
    cachePath,
    agySettingsPath,
    noCache: f['--no-cache'] === true,
    readOnly: !record || f['--no-cache'] === true,
    readingClock: false,
    now,
  });

  let g;
  let result;
  if (record && cachePath) {
    updateCache(cachePath, (disk) => {
      const merged = mergeProbeIntoDisk(probe, disk, true);
      const holds = activeHolds(merged, now);
      g = finalizeQuota(probe, merged, holds);
      const history = merged.rebalance ?? {};
      result = planRebalance({ threads, pools: g.pools, settings, catalogs, now, lastSwitched: history, cooldownMs, threshold });
      const keep = Object.entries(history).filter(([, at]) => Date.parse(at) >= now - 7 * 86400000);
      const changes = result.switches.map(({ threadId }) => [threadId, new Date(now).toISOString()]);
      return { ...merged, rebalance: Object.fromEntries([...keep, ...changes]) };
    }, { requireValid: probe.initialCachePresent });
  } else if (cachePath) {
    const state = readCacheState(cachePath, probe.initialCachePresent);
    const merged = mergeProbeIntoDisk(probe, state.cache, false);
    const holds = activeHolds(merged, now);
    g = finalizeQuota(probe, merged, holds);
    result = planRebalance({
      threads,
      pools: g.pools,
      settings,
      catalogs,
      now,
      lastSwitched: merged.rebalance ?? {},
      cooldownMs,
      threshold,
    });
  } else {
    g = finalizeQuota(probe, null, {});
    result = planRebalance({ threads, pools: g.pools, settings, catalogs, now, lastSwitched: {}, cooldownMs, threshold });
  }
  return { action: 'rebalance', recorded: record, ...result, ...g };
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
  const { loaded, g, verify } = await inputsWithHubDiagnostics(f, true);
  const dir = loaded.path.slice(0, loaded.path.lastIndexOf('/'));
  const catalogs = loadCatalogs(loaded.settings, f['--catalog-dir'] ?? `${dir}/../caches`);
  /** @type {any} */
  const result = { ...decideDefault(loaded.settings, g.pools, catalogs), ...g,
    mode: f['--apply'] ? 'apply' : 'dry-run' };
  if (result.action === 'update' && f['--apply']) {
    const status = commit(loaded.path, loaded.original, result.selection, verify);
    result.action = status === 'updated' ? 'updated' : 'held';
    if (status !== 'updated') result.reason = status;
  }
  return result;
}

const fmtPressure = (v) => (v === null ? 'n/a' : `${v.toFixed(2)}x`);
const fmtPct = (v) => (v === null ? 'n/a' : `${v.toFixed(1)}%`);
const fmtBurn = (v) => (v === null ? 'unknown' : `${Number(v.toPrecision(3))} pt/h`);
function table(pools) {
  return Object.values(pools).map((p) => `${p.lab.padEnd(7)} ${p.state.padEnd(10)} P ${fmtPressure(p.quotaPressure)}`
    + (p.pressureEstimated ? ' estimated' : '')
    + `  R ${fmtPct(p.remaining)}  5h ${fmtPct(p.sessionRemaining)}`
    + `  seats ${p.viableAccounts}/${p.knownAccounts} viable${p.hold ? ` hold until ${p.hold}` : ''}`
    + `${p.degraded ? ' degraded' : ''}${p.stale ? ' stale' : ''}${p.fable?.used != null ? ` fable ${p.fable.used.toFixed(0)}%` : ''}`
    + `  reset ${p.weeklyResetAt ?? 'unknown'}  burn ${fmtBurn(p.burnRatePerHour)}`
    + `  run-out ${p.burnRatePerHour === 0 ? 'none' : p.projectedExhaustionAt ?? 'unknown'}`
    + `  before reset ${p.runsOutBeforeReset ?? 'unknown'}`)
    .join('\n');
}

async function run(f) {
  const print = (value) => console.log(JSON.stringify(value, null, f['--json'] ? 0 : 2));
  switch (f.command) {
    case 'rebalance':
      print(await runRebalance(f));
      return 0;
    case 'status': {
      const { now, g } = await inputsWithHubDiagnostics(f, false);
      if (f['--json']) print({ action: 'status', now: new Date(now).toISOString(), ...g });
      else console.log(table(g.pools));
      return 0;
    }
    case 'pick': {
      if (f['--council'] && f['--role'] && f['--role'] !== 'axstack-council') throw Error('conflicting --council and --role');
      const role = f['--council'] ? 'axstack-council' : f['--role'];
      if (!role) throw Error('pick needs --role or --council');
      if (!ROLES.includes(role)) throw Error(`unknown role ${role}`);
      if (f['--security'] && !['axstack-owner', 'axstack-driver'].includes(role)) throw Error('--security requires an owner or driver pick');
      const request = { role, current: f['--current'], lab: f['--lab'], authorLabs: f['--author-lab'], exclude: f['--exclude'],
        mode: f['--mode'], purpose: f['--purpose'], tokens: f['--tokens'] === undefined ? undefined : Number(f['--tokens']),
        phase: f['--phase'], budget: f['--budget'], security: f['--security'] };
      checkRequest(request);
      // A reviewer without writer provenance holds before probing, so that no telemetry is read for it.
      const gap = provenanceGap(request);
      if (gap) {
        checkEarlyHold(f);
        print({ role, action: 'held', reason: gap, excluded: [] });
        return 2;
      }
      const { now, loaded, g } = await inputs(f, false);
      const catalogs = f['--catalog-dir'] ? loadCatalogs(loaded?.settings, f['--catalog-dir']) : null;
      const r = pick({
        ...request, newWork: true, now, pools: g.workPools ?? g.pools, familyEvidence: g.familyEvidence,
        settings: loaded?.settings, catalogs,
      });
      print(r);
      return r.action === 'held' ? 2 : 0;
    }
    case 'default': {
      const r = await runDefault(f);
      print(r);
      return r.action === 'held' ? 2 : 0;
    }
    case 'repair':
    case 'hold':
    case 'clear-hold': {
      if (f.command !== 'repair' && !f['--lab']) throw Error(`${f.command} needs --lab`);
      const path = value(f, '--cache-file') ?? defaultCachePath();
      const settingsPath = value(f, '--settings');
      const agySettingsPath = settingsPath ?? settingsDefault();
      let loaded = null;
      if (agySettingsPath) {
        try { loaded = loadSettings(agySettingsPath); } catch { /* settings may not exist */ }
      }
      guardCacheWrite(path, {
        settingsPath,
        loadedPath: loaded?.path,
        agySettingsPath,
        usagePath: value(f, '--usage-file'),
        threadsPath: undefined,
        catalogDir: f['--catalog-dir'],
      });
      const now = Date.now();
      if (f.command === 'repair') {
        console.log(repairCache(path, f['--apply'], f['--hold'], f['--release']));
        return 0;
      }
      const next = updateCache(path, cache => f.command === 'hold' ? setHold(cache, f['--lab'], f['--until'], now)
        : clearHold(cache, f['--lab']));
      print({ action: f.command, lab: f['--lab'], holds: next.holds });
      return 0;
    }
    default: throw Error(`unknown command ${f.command ?? ''}`.trim());
  }
}

export async function main(argv) {
  // spend has its own flags and help, so that its --exclude never meets the reviewer lab parser.
  if (argv[0] === 'spend') return (await import('./quota-spend.mjs')).main(argv.slice(1));
  if (argv.length === 0 || argv.includes('--help')) { console.log(help); return 0; }
  try { return await run(parseArgs(argv)); }
  catch (error) {
    // Parser messages can quote input bytes, so that JSON errors are reported generically.
    console.error(`axstack-quota: ${error instanceof SyntaxError ? 'invalid JSON input' : error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
