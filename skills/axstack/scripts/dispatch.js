#!/usr/bin/env bun
// Deterministic v2 dispatch CLI: wraps quota-pick.js with worktree isolation,
// cross-lab review round caps, live capabilities validation, and judged Council phase panels.
import * as fs from 'node:fs';
import { checkEvidence, seatRules } from './council-evidence.js';
import { RACE_FORMAT, RACE_MODES, raceCapHold, raceEvidence, racePlan } from './race-dispatch.js';
import { reviewBudget, reviewOverrun } from './review-budget.js';
import { defaultCachePath } from './quota-cache.js';
import { DRIVERS, LABS } from './quota-pace.js';
import { checkRequest, councilPhase, labOf, PHASES, pick, provenanceGap, ROLES } from './quota-pick.js';
import { gather, loadCatalogs, loadSettings } from './quota-sources.js';

export const help = `Usage:
  axstack dispatch --role <id> [--author-lab LAB]... [--lab LAB] [--exclude LAB]...
                   [--purpose P] [--tokens N] [--mode browser|device|video] [--round N] [--security] [--after-council]
                   [--capabilities FILE] [--settings FILE] [--usage-file FILE]
                   [--catalog-dir DIR] [--cache-file FILE] [--now ISO] [--json]
  axstack dispatch --council [--phase P] [--budget] [--judge] [--tokens N] [--capabilities FILE] [...] [--json]
  axstack dispatch --council [--phase P] [--budget] --evidence FILE [--json]
  axstack dispatch --race standard|budget [--round N] [--security] [--after-council]
                   (--capabilities FILE | --catalog-dir DIR) [...] [--json]
  axstack dispatch --race standard|budget --evidence FILE [--json]
Flags: --role (${ROLES.join('|')}), --council, --phase (${PHASES.join('|')}), --budget, --judge,
  --race (${RACE_MODES.join('|')}), --evidence, --author-lab, --lab, --exclude, --purpose, --tokens, --mode (browser|device|video),
  --round, --security, --capabilities, --settings, --usage-file, --catalog-dir, --cache-file,
  --now, --json, --help.
Council: --phase defaults to spec. --budget selects budget research. Every phase is always judged:
  three proposals from distinct labs on identical inputs, then three fresh blind high judges
  (Fable or a disclosed Opus fallback, Astra, Neon). --judge is a compatible no-op alias.
  Scout and budget research need --tokens up to 80000 for the Haiku seat. --role axstack-scout
  is the scouting panel. Any missing seat holds. Proposals and judges return separate delegateArgs.
  A plan is never completed calls. --evidence FILE checks supplied records offline
  (seats, labs, runs, digests, attribution, ranks): exit 0 valid, 2 held, 1 unreadable.
Evidence JSON: { format: "axstack-council-evidence/1", phase, budget?, briefDigest, brief,
  packetDigest, packet, proposals[]: { label A|B|C, lab, model, effort, run, briefDigest,
  fallback? }, judges[]: { lab, model, effort, run, packetDigest, rank [3 labels],
  objections [{ label, evidence }], strongestIdea, fallback? } }. Digests are SHA-256 hex.
  Each judge needs at least one objection with evidence.
  fallback is { from, reason } for Opus replacing Fable. Each run is one whitespace-free run
  reference. Include seatRules verbatim in both brief and packet. The packet must hold no run
  reference, metadata line or self-identification. Valid output adds outsideLabPoints.
Race: supply --capabilities FILE or --catalog-dir DIR and use enabled settings instances.
  Unknown quota holds the race. Standard binds Astra medium and Neon medium authors. Budget binds Sol high
  and Hydrogen medium. Both add fresh read-only high cross-challenges by the opposing writing lab,
  an Astra medium verifier and an Opus high formal review outside both writing labs. Any blocked
  model, effort, provider, capability, instance, quota or review cap holds every slot with fixed
  codes. Only the two authors get worktree delegateArgs. Rerun before each delegate_task. A plan
  never launches, selects or approves. A recorded review is optional pre-review; an independent
  formal review is still required before merge. --evidence FILE checks { format: "${RACE_FORMAT}",
  plan (this command's output), evidence: { base, brief (sha256), contributors[], candidates[]:
  { slot, runId, lab, model, effort, base, brief, head, isolation, workspace }, challenges[]:
  { ..., subject, head, verdict pass|fail }, verification: { ..., subject, head, artifactDigest,
  environment, commands[], observed, links[], limits[] (may be empty) }, review? } } offline:
  exit 0 valid, 2 held, 1 malformed. Run IDs are visible ASCII. Workspaces are canonical absolute
  paths. Links and limits stay private. The owner verifies T3 history and real paths.
Purpose: performance|investigation|peer|complex|maintenance. Driver and author take the first
  two and prefer Neon inside the 3-point band. Reviewer takes peer and prefers Neon. Author
  takes complex for one Astra medium binding that holds instead of substituting. Sweeper takes
  maintenance for Haiku medium with --tokens up to 80000. Purpose planning uses --council.
Reviewer: supply every --author-lab as a lab or complete writer model ID; providers, lists and
  proxies exit 1. Without --author-lab it holds before probing, even with --exclude; only
  --purpose peer permits human work without a lab.
Output: every pick names a sanitized reason (preference, pacing, pin or incumbent).
  --round counts all attempts. Cap 2, or 3 for --security (including sensitive paths).
  --after-council requires --round and owner verification of three proposals and three judgments against T3 history.
  One extra window only (absolute 4 or 5). Recovery never grants approval.
Read-only: reads settings, quota cache (90s fresh / 6h stale fallback and holds),
  catalogs and capabilities JSON. Without --usage-file, may query the cliproxy hub
  and run agy usage --json in the T3 usage home (10s timeout). No cache writes.
Exit codes: 0 ok, 1 error, 2 hold/blocked.`;

const VALUE = ['--race', '--role', '--lab', '--purpose', '--tokens', '--mode', '--round', '--capabilities',
  '--settings', '--usage-file', '--catalog-dir', '--cache-file', '--now', '--phase', '--evidence',
  '--linked-capabilities'];
const MULTI = ['--author-lab', '--exclude'];
const BOOL = ['--council', '--judge', '--budget', '--security', '--after-council', '--json'];
// Single-role flags that a Council panel rejects, so that no flag silently narrows or skips a seat.
const NOT_PANEL = ['--round', '--security', '--after-council'];
const EVIDENCE_ONLY = ['--council', '--phase', '--budget', '--judge', '--evidence', '--json'];
// Flags a race plan never takes, so that no single-role or panel flag narrows or skips a race slot.
const NOT_RACE = ['--role', '--council', '--phase', '--budget', '--judge', '--author-lab', '--exclude', '--lab', '--purpose',
  '--tokens', '--mode'];
const RACE_EVIDENCE = ['--race', '--evidence', '--json'];
const DELEGATE_ROLE = {
  'axstack-driver': 'general',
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
  if (f['--race'] !== undefined) return raceArgs(f);
  if (f['--lab'] && !LABS.includes(f['--lab'])) throw Error(`invalid lab ${f['--lab']}`);
  // Writer model IDs resolve by family, so that no alias evades a review exclusion.
  f['--author-lab'] = f['--author-lab'].map(labOf);
  f['--exclude'] = f['--exclude'].map(labOf);
  if (f['--council'] && f['--role'] && f['--role'] !== 'axstack-council') throw Error('conflicting --council and --role');
  const role = f['--council'] ? 'axstack-council' : f['--role'];
  if (!role) throw Error('dispatch requires --role or --council');
  if (!ROLES.includes(role)) throw Error(`unknown role ${role}`);
  if (f['--judge'] && role !== 'axstack-council') throw Error('--judge requires --council');
  if (f['--evidence']) {
    if (role !== 'axstack-council') throw Error('--evidence requires --council');
    const extra = Object.keys(f).filter((k) => k.startsWith('--') && !EVIDENCE_ONLY.includes(k)
      && (Array.isArray(f[k]) ? f[k].length : f[k] !== undefined));
    if (extra.length) throw Error(`--evidence takes only ${EVIDENCE_ONLY.join(', ')} (got ${extra.join(', ')})`);
  }
  if (role === 'axstack-council' || role === 'axstack-scout') {
    for (const flag of NOT_PANEL) {
      if (f[flag] !== undefined) throw Error(`${flag} does not apply to a Council panel`);
    }
  }
  if (f['--now'] && !Object.hasOwn(f, '--usage-file')) throw Error('--now requires --usage-file');
  if (f['--tokens'] !== undefined && !/^\d+$/.test(f['--tokens'])) throw Error('--tokens must be a non-negative integer');
  const request = { role, mode: f['--mode'], purpose: f['--purpose'], lab: f['--lab'], authorLabs: f['--author-lab'], exclude: f['--exclude'],
    phase: f['--phase'], budget: f['--budget'], tokens: f['--tokens'] === undefined ? undefined : Number(f['--tokens']) };
  // Evidence checks need no context size, so that only the phase table is validated here.
  if (f['--evidence']) councilPhase({ ...request, tokens: 0 });
  else checkRequest(request);
  if (f['--round'] !== undefined && !/^[1-9]\d*$/.test(f['--round'])) throw Error('--round must be a positive integer');
  if (f['--after-council'] && (role !== 'axstack-reviewer' || !f['--round'])) {
    throw Error('--after-council requires --role axstack-reviewer and --round');
  }
  if (f['--mode'] && !['browser', 'device', 'video'].includes(f['--mode'])) throw Error('invalid --mode');
  return { ...f, role };
}

const given = (f, k) => (Array.isArray(f[k]) ? f[k].length > 0 : f[k] !== undefined);

// Race flags are checked before any input is read, so that a bad combination never probes usage.
function raceArgs(f) {
  if (!RACE_MODES.includes(f['--race'])) throw Error(`invalid --race; use ${RACE_MODES.join(' or ')}`);
  const bad = NOT_RACE.find((k) => given(f, k));
  if (bad) throw Error(`--race does not take ${bad}`);
  if (f['--evidence']) {
    const extra = Object.keys(f).filter((k) => given(f, k) && !RACE_EVIDENCE.includes(k));
    if (extra.length) throw Error(`--race --evidence takes only ${RACE_EVIDENCE.join(', ')}`);
  }
  if (f['--round'] !== undefined && !/^[1-9]\d*$/.test(f['--round'])) throw Error('--round must be a positive integer');
  if (f['--after-council'] && !f['--round']) throw Error('--after-council requires --round');
  if (f['--now'] && !Object.hasOwn(f, '--usage-file')) throw Error('--now requires --usage-file');
  return { ...f, role: null };
}

function isCapabilitiesObject(capabilities) {
  return capabilities !== null && typeof capabilities === 'object' && !Array.isArray(capabilities)
    && Array.isArray(capabilities.providers);
}

function validateCapabilities(capabilities) {
  if (!isCapabilitiesObject(capabilities)) {
    throw Error('--capabilities must contain a JSON object with a providers array');
  }
  for (const p of capabilities.providers) {
    if (p === null || typeof p !== 'object' || Array.isArray(p)) {
      throw Error('--capabilities providers entries must be JSON objects');
    }
  }
}

function crossProviderError(capabilities, targetProvider, checkCrossProvider) {
  if (!checkCrossProvider) return null;
  const inheritedId = typeof capabilities?.inheritedProviderInstanceId === 'string' && capabilities.inheritedProviderInstanceId.trim()
    ? capabilities.inheritedProviderInstanceId
    : null;
  if (inheritedId && targetProvider.providerInstanceId === inheritedId) return null;
  const inherited = capabilities.providers.find((x) => x?.providerInstanceId === inheritedId);
  if (inheritedId && inherited?.canRunCrossProviderChildTask !== true) {
    return `capabilities ${inheritedId} canRunCrossProviderChildTask is not true`;
  }
  if (targetProvider.canRunCrossProviderChildTask !== true) {
    return `capabilities ${targetProvider.providerInstanceId} canRunCrossProviderChildTask is not true`;
  }
  return null;
}

export function capabilityMismatch(capabilities, target, driver = null, { checkCrossProvider = true } = {}) {
  if (!isCapabilitiesObject(capabilities)) {
    return 'invalid capabilities payload: missing providers array';
  }
  const p = capabilities.providers.find((x) => x?.providerInstanceId === target.providerInstanceId);
  if (!p) return `capabilities missing providerInstanceId ${target.providerInstanceId}`;
  if (driver && p.driverKind !== driver) return `capabilities driver mismatch for ${target.providerInstanceId}`;
  if (p.canRunChildTask !== true) return `capabilities ${target.providerInstanceId} canRunChildTask is not true`;
  const crossErr = crossProviderError(capabilities, p, checkCrossProvider);
  if (crossErr) return crossErr;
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

function capabilitiesToCatalogs(capabilities, { checkCrossProvider = true } = {}) {
  validateCapabilities(capabilities);
  return capabilities.providers.map((p) => {
    const ready = p.canRunChildTask === true && !crossProviderError(capabilities, p, checkCrossProvider);
    return {
      instanceId: p.providerInstanceId, driver: p.driverKind,
      enabled: ready, installed: ready,
      status: ready ? 'ready' : 'unavailable',
      models: ready ? (Array.isArray(p.models) ? p.models : []).map((m) => ({
        slug: m.id,
        capabilities: {
          optionDescriptors: (Array.isArray(m.options) ? m.options : []).map((o) => ({
            id: o.id, options: (Array.isArray(o.values) ? o.values : []).map((id) => ({ id })),
          })),
        },
      })) : [],
    };
  });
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

function annotateCapabilities(excluded, capabilities, settings, checkCrossProvider) {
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
    }, driver, { checkCrossProvider });
    return detail ? { ...e, reason: `capability mismatch: ${detail}` } : e;
  });
}

async function readInputs(f, checkCrossProvider) {
  const now = f['--now'] ? Date.parse(f['--now']) : Date.now();
  if (!Number.isFinite(now)) throw Error('invalid --now');
  const hasCapabilities = Object.hasOwn(f, '--capabilities');
  const capabilities = hasCapabilities ? JSON.parse(fs.readFileSync(f['--capabilities'], 'utf8')) : null;
  if (hasCapabilities) validateCapabilities(capabilities);
  let loaded = null;
  const agySettingsPath = f['--settings'] ?? `${process.env.HOME}/.t3/userdata/settings.json`;
  try { loaded = loadSettings(agySettingsPath); }
  catch (err) { if (f['--settings']) throw err; }
  if (f['--race'] && !loaded?.settings) return null;
  const hasUsage = Object.hasOwn(f, '--usage-file');
  const usage = hasUsage ? JSON.parse(fs.readFileSync(f['--usage-file'], 'utf8')) : null;
  if (hasUsage && !Array.isArray(usage)) throw Error('--usage-file must hold a snapshot array');
  const cachePath = f['--cache-file'] ?? (hasUsage ? null : defaultCachePath());
  const g = await gather({
    settings: loaded?.settings, settingsPath: loaded?.path, agySettingsPath, usage,
    cachePath, readOnly: true, now,
  });
  const dirCatalogs = f['--catalog-dir'] ? loadCatalogs(loaded?.settings, f['--catalog-dir']) : null;
  const capCatalogs = hasCapabilities ? capabilitiesToCatalogs(capabilities, { checkCrossProvider }) : null;
  return { loaded, g, capabilities, dirCatalogs,
    catalogs: dirCatalogs && capCatalogs ? intersectCatalogs(dirCatalogs, capCatalogs) : (capCatalogs ?? dirCatalogs) };
}

// Delegate roles per seat: discovery proposals research, decisions design and judges review.
function panelSeat(seat, delegateRole) {
  return { ...seat, delegateArgs: { role: delegateRole, isolation: 'shared', target: seat.target } };
}

function councilResult(picked, excluded, capabilities, checkCrossProvider) {
  const { proposals, judges, ...base } = picked;
  for (const seat of [...proposals, ...judges]) {
    const err = capabilities && capabilityMismatch(capabilities, seat.target, DRIVERS[seat.lab], { checkCrossProvider });
    if (err) return { code: 2, result: { ...base, action: 'held', excluded, reason: `capability mismatch: ${err}` } };
  }
  const proposalRole = ['scout', 'research'].includes(picked.phase) ? 'research' : 'design';
  const evidenceCheck = `axstack dispatch --council --phase ${picked.phase}${picked.budget ? ' --budget' : ''} --evidence FILE`;
  return { code: 0, result: { ...base, excluded, mode: 'judged', requiredCalls: 6, seatRules,
    proposals: proposals.map((seat) => panelSeat(seat, proposalRole)),
    judges: judges.map((seat) => panelSeat(seat, 'review')),
    blindLabels: ['A', 'B', 'C'],
    judgeRubric: { forcedRank: ['#1', '#2', '#3'],
      requiredSections: ['forced-rank', 'objections-with-evidence', 'strongest-idea'], bannedScoring: '1-10' },
    evidenceCheck } };
}

// A race checks catalogs and capabilities separately, so that each hold names its fixed code.
async function race(f) {
  if (f['--evidence']) return raceEvidence(f['--race'], JSON.parse(fs.readFileSync(f['--evidence'], 'utf8')));
  const hold = raceCapHold(f);
  if (hold) return hold;
  const missing = (gap) => ({ code: 2, result: { action: 'held', mode: f['--race'], slots: [], gaps: [gap] } });
  if (!f['--capabilities'] && !f['--catalog-dir']) return missing('race: provide --capabilities or --catalog-dir');
  const inputs = await readInputs(f, true);
  if (!inputs) return missing('race: enabled instances unknown');
  const { loaded, g, capabilities, dirCatalogs } = inputs;
  return racePlan(f, { pools: g.pools, settings: loaded?.settings, catalogs: dirCatalogs,
    capabilityGap: (c) => capabilities && capabilityMismatch(capabilities, c.target, DRIVERS[c.lab]) });
}

export async function dispatch(f) {
  if (f['--race'] !== undefined) return race(f);
  const { role } = f;
  if (f['--evidence']) {
    const result = checkEvidence(JSON.parse(fs.readFileSync(f['--evidence'], 'utf8')),
      { phase: f['--phase'] ?? 'spec', budget: f['--budget'] === true });
    return { code: result.action === 'valid' ? 0 : 2, result };
  }
  let review;
  if (role === 'axstack-reviewer') {
    const gap = provenanceGap({ role, authorLabs: f['--author-lab'], purpose: f['--purpose'] });
    if (gap) return { code: 2, result: { action: 'held', role, reason: gap, excluded: [] } };
    const round = Number(f['--round'] ?? 1);
    review = { round, ...reviewBudget(f['--security'], f['--after-council']) };
    const overrun = reviewOverrun(round, review);
    if (overrun) return { code: 2, result: { action: 'held', role, ...review, ...overrun, excluded: [] } };
  }
  const checkCrossProvider = role !== 'axstack-owner';
  const { loaded, g, capabilities, catalogs } = await readInputs(f, checkCrossProvider);
  /** @type {any} */
  const picked = pick({
    role, pools: g.pools, settings: loaded?.settings, catalogs, lab: f['--lab'], authorLabs: f['--author-lab'],
    exclude: f['--exclude'], mode: f['--mode'], purpose: f['--purpose'], tokens: f['--tokens'] === undefined ? undefined : Number(f['--tokens']),
    phase: f['--phase'], budget: f['--budget'],
  });
  const excluded = annotateCapabilities(picked.excluded, capabilities, loaded?.settings, checkCrossProvider);
  if (picked.action !== 'pick') {
    const capReasons = excluded.filter((e) => e.reason?.startsWith('capability mismatch:')).map((e) => e.reason);
    return { code: 2, result: { ...picked, excluded, reason: capReasons.length ? `${picked.reason} (${capReasons.join('; ')})` : picked.reason } };
  }
  if (role === 'axstack-council' || role === 'axstack-scout') return councilResult(picked, excluded, capabilities, checkCrossProvider);
  if (capabilities) {
    const err = capabilityMismatch(capabilities, picked.target, DRIVERS[picked.lab], { checkCrossProvider });
    if (err) return { code: 2, result: { ...picked, action: 'held', excluded, reason: `capability mismatch: ${err}` } };
  }
  if (role === 'axstack-owner') return { code: 0, result: { ...picked, excluded, launchMode: 'session' } };
  const isolation = role === 'axstack-author' || role === 'axstack-driver' ? 'worktree' : 'shared';
  const delegateArgs = { role: DELEGATE_ROLE[role], isolation, target: picked.target };
  return { code: 0, result: { ...picked, excluded, ...review, launchMode: 'delegate_task', isolation, delegateArgs } };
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
