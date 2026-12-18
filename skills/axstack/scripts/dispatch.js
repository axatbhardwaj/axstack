#!/usr/bin/env bun
// Deterministic v2 dispatch CLI: wraps quota-pick.js with worktree isolation,
// cross-lab review round caps, live capabilities validation, and judged Council phase panels.
import * as fs from 'node:fs';
import { checkEvidence, seatRules } from './council-evidence.js';
import { RACE_FORMAT, RACE_MODES, raceCapHold, raceEvidence, racePlan } from './race-dispatch.js';
import { reviewBudget, reviewOverrun } from './review-budget.js';
import { defaultCachePath } from './quota-cache.js';
import { DRIVERS, LABS } from './quota-pace.js';
import { catalogReason, checkRequest, COUNCIL_PICK_REASON, councilPhase, labOf, modelSpec, PHASES, pick, planCouncil, provenanceGap,
  ROLES } from './quota-pick.js';
import { gather, loadCatalogs, loadSettings } from './quota-sources.js';

export const help = `Usage:
  axstack dispatch --role <id> [--author-lab LAB]... [--lab LAB] [--exclude LAB]...
                   [--purpose P] [--tokens N] [--mode browser|device|video] [--round N] [--security] [--after-council]
                   [--capabilities FILE] [--settings FILE] [--usage-file FILE]
                   [--catalog-dir DIR] [--cache-file FILE] [--now ISO] [--json]
  axstack dispatch --council [--phase P] [--budget] [--judge] [--tokens N] [--capabilities FILE]
                   [--capabilities-reread FILE] [--linked-capabilities FILE] [...] [--json]
  axstack dispatch --council [--phase P] [--budget] --evidence FILE [--json]
  axstack dispatch --race standard|budget [--round N] [--security] [--after-council]
                   (--capabilities FILE | --catalog-dir DIR) [...] [--json]
  axstack dispatch --race standard|budget --evidence FILE [--json]
Flags: --role (${ROLES.join('|')}), --council, --phase (${PHASES.join('|')}), --budget, --judge,
  --race (${RACE_MODES.join('|')}), --evidence, --author-lab, --lab, --exclude, --purpose, --tokens, --mode (browser|device|video),
  --round, --security, --capabilities, --capabilities-reread, --linked-capabilities, --settings,
  --usage-file, --catalog-dir, --cache-file, --now, --json, --help.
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
Re-read: --capabilities-reread FILE (Council only; needs --capabilities) is a second read of the
  driver host in the same capabilities shape, taken at least 30 seconds after --capabilities,
  because catalogs blink. The first read, intersected with --catalog-dir when given, plans once
  and alone decides which seats are missing and why. Policy comes first: a missing instance, a
  blocked pool, the closed Fable gate or the Haiku 80k ceiling holds and never asks for a
  re-read. Seats it serves, including a disclosed Opus fallback, are frozen. Only a seat whose
  eligible target is absent (provider, model or option, or canRunChildTask not true) may be
  filled; a routing or driver gap and every other gap hold as before whatever else is passed.
  Without a re-read, such gaps exit 2 with action "reread", rereadAfterSeconds 30, seats[]:
  { kind proposal|judge, lab, model } naming every gap seat and a fixed next naming the retry,
  with or without --linked-capabilities. Exit 2 stays a hold for callers that do not know the
  action. With a re-read, each gap seat binds to one complete source, never a merged catalog:
  the re-read intersected with --catalog-dir, then linked hosts in file order, trying Fable
  before Opus within each source, so a local Opus beats a linked Fable. A re-read seat stays on
  the driver host, unplaced, with reason "catalog re-read". Routing always uses the first read's
  parent (inheritedProviderInstanceId). If any gap finds no source the plan holds as before.
Linked: --linked-capabilities FILE (Council only; needs --capabilities) places a gap seat on a
  linked host serving the same providerInstanceId, driver, model and options, whose provider sets
  canRunCrossProviderChildTask true (no same-provider exemption across hosts). FILE: { format:
  "axstack-linked-capabilities/1", hosts[]: { environmentId, label, projectId, readAt (RFC 3339
  with Z, +HH:MM or +HHMM), capabilities { providers[] } } }. Hosts are tried in file order. A host
  is fresh when readAt is a real calendar time within 15 minutes of --now (or the clock) and not
  in the future, compared as exact instants with every fractional digit of readAt and --now and
  four-digit years kept literal; leap seconds are rejected. --now takes the same forms, any other
  --now exits 1. A stale, future, malformed or projectless host, or one with invalid
  capabilities, is never used and is listed in linkedHosts as unknown with a reason. A placed
  seat's target gains environmentId and projectId and the seat gains placement { environmentId,
  label, projectId, reason }. A model, provider or option is never substituted.
Capabilities: every role checks --capabilities, the re-read and each linked host with one strict
  validator: unique non-empty providerInstanceId, both canRunChildTask and
  canRunCrossProviderChildTask booleans, a models array (may be empty) with unique model ids,
  options absent, null or an array with unique option ids, and option values that are strings or
  booleans. The --catalog-dir check reuses pick's catalog predicate (enabled, installed, ready). An invalid
  --capabilities or re-read, or an unreadable or malformed FILE, exits 1; an invalid linked host
  is unknown. Results with either flag, and every reread result, carry grantsAuthority: false.
  Dispatch only reads these files and calls no T3 or network service for them.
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
  catalogs, capabilities, re-read and linked capabilities JSON. Without --usage-file, may query the cliproxy hub
  and run agy usage --json in the T3 usage home (10s timeout). No cache writes.
Exit codes: 0 ok, 1 error, 2 hold/blocked.`;

const VALUE = ['--race', '--role', '--lab', '--purpose', '--tokens', '--mode', '--round', '--capabilities',
  '--settings', '--usage-file', '--catalog-dir', '--cache-file', '--now', '--phase', '--evidence',
  '--linked-capabilities', '--capabilities-reread'];
const MULTI = ['--author-lab', '--exclude'];
const BOOL = ['--council', '--judge', '--budget', '--security', '--after-council', '--json'];
// Single-role flags that a Council panel rejects, so that no flag silently narrows or skips a seat.
const NOT_PANEL = ['--round', '--security', '--after-council'];
const EVIDENCE_ONLY = ['--council', '--phase', '--budget', '--judge', '--evidence', '--json'];
// Flags a race plan never takes, so that no single-role or panel flag narrows or skips a race slot.
const NOT_RACE = ['--role', '--council', '--phase', '--budget', '--judge', '--author-lab', '--exclude', '--lab', '--purpose',
  '--tokens', '--mode', '--linked-capabilities', '--capabilities-reread'];
// Flags that only widen a Council plan beyond the first --capabilities read.
const COUNCIL_CATALOG = ['--linked-capabilities', '--capabilities-reread'];
const REREAD_AFTER_SECONDS = 30;
const REREAD_NEXT = 'Re-read the same host\'s capabilities at least 30 s later and rerun with --capabilities-reread FILE;'
  + ' optionally add --linked-capabilities FILE built from linked hosts\' orchestrator_capabilities.';
const LINKED_FORMAT = 'axstack-linked-capabilities/1';
const LINKED_FRESH_SECONDS = 15 * 60;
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
  for (const flag of COUNCIL_CATALOG) {
    if (f[flag] !== undefined && role !== 'axstack-council') throw Error(`${flag} applies only to --council`);
  }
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
  for (const flag of COUNCIL_CATALOG) {
    if (f[flag] !== undefined && f['--capabilities'] === undefined) throw Error(`${flag} requires --capabilities`);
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

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const optionValue = (v) => typeof v === 'string' || typeof v === 'boolean';
// Duplicate ids could disagree, so that a lookup taking the first one would trust an arbitrary entry.
const hasDuplicate = (ids) => new Set(ids).size !== ids.length;

// One strict check of the T3 capabilities shape for every role and input, so that no partial provider or option is used.
// A missing driverKind matches no driver and holds, so that it stays a capability mismatch rather than malformed input.
function capabilitiesShapeError(caps) {
  if (!isCapabilitiesObject(caps)) return 'must contain a JSON object with a providers array';
  const parent = caps.inheritedProviderInstanceId;
  if (parent !== undefined && parent !== null && typeof parent !== 'string') return 'inheritedProviderInstanceId must be a string or null';
  const seen = new Set();
  for (const p of caps.providers) {
    if (!isObject(p)) return 'providers entries must be JSON objects';
    const id = p.providerInstanceId;
    if (!nonEmpty(id)) return 'providers entries need a providerInstanceId string';
    if (seen.has(id)) return `duplicate providerInstanceId ${id}`;
    seen.add(id);
    if (p.driverKind !== undefined && !nonEmpty(p.driverKind)) return `provider ${id} driverKind must be a string`;
    for (const k of ['canRunChildTask', 'canRunCrossProviderChildTask']) {
      if (typeof p[k] !== 'boolean') return `provider ${id} needs a ${k} boolean`;
    }
    if (!Array.isArray(p.models)) return `provider ${id} needs a models array`;
    if (hasDuplicate(p.models.map((m) => m?.id))) return `provider ${id} has duplicate model ids`;
    for (const m of p.models) {
      if (!isObject(m) || !nonEmpty(m.id)) return `provider ${id} models entries need an id string`;
      if (m.options != null && !Array.isArray(m.options)) return `model ${id}/${m.id} options must be an array or null`;
      const bad = (m.options ?? []).some((o) => !isObject(o) || !nonEmpty(o.id) || !Array.isArray(o.values)
        || !o.values.every(optionValue));
      if (bad) return `model ${id}/${m.id} options need an id and string or boolean values`;
      if (hasDuplicate((m.options ?? []).map((o) => o.id))) return `model ${id}/${m.id} has duplicate option ids`;
    }
  }
  return null;
}

function validateCapabilities(capabilities, flag = '--capabilities') {
  const err = capabilitiesShapeError(capabilities);
  if (err) throw Error(`${flag} ${err}`);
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

// RFC 3339 with Z, +HH:MM or the compact +HHMM offset; every other form is rejected.
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):?(\d{2}))$/;

// An exact UTC instant as whole seconds and fraction digits, so that no rounding moves a freshness bound.
// It checks the calendar without Date normalisation and rejects leap seconds, so that each text maps to one instant.
function instantOf(text) {
  const m = typeof text === 'string' ? text.match(RFC3339) : null;
  if (!m) return null;
  const [y, mo, d, h, mi, sec] = m.slice(1, 7).map(Number);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  const [oh, om] = [Number(m[9] ?? 0), Number(m[10] ?? 0)];
  if (!days || d < 1 || d > days || h > 23 || mi > 59 || sec > 59 || oh > 23 || om > 59) return null;
  const offset = (m[8] === '-' ? -1 : 1) * (oh * 60 + om) * 60;
  // setUTCFullYear keeps a four-digit year literal, so that 0099 never aliases to 1999 as Date.UTC would.
  const midnight = new Date(0);
  midnight.setUTCFullYear(y, mo - 1, d);
  return { s: midnight.getTime() / 1000 + h * 3600 + mi * 60 + sec - offset, f: m[7] ?? '' };
}

const msOf = (t) => t.s * 1000 + Number(t.f.slice(0, 3).padEnd(3, '0'));

const instantFromMs = (ms) => ({ s: Math.floor(ms / 1000), f: String(ms % 1000).padStart(3, '0') });

function compareInstants(a, b) {
  if (a.s !== b.s) return a.s < b.s ? -1 : 1;
  const n = Math.max(a.f.length, b.f.length);
  const [x, y] = [a.f.padEnd(n, '0'), b.f.padEnd(n, '0')];
  return x === y ? 0 : x < y ? -1 : 1;
}

// A host is usable only when complete and fresh, so that no seat lands on a catalog nobody read recently.
function linkedHostGap(h, now) {
  if (!isObject(h)) return 'malformed host entry';
  for (const k of ['environmentId', 'label', 'projectId']) if (!nonEmpty(h[k])) return `missing ${k}`;
  const at = instantOf(h.readAt);
  if (!at) return 'invalid readAt (RFC 3339 required)';
  if (compareInstants(at, now) > 0) return 'future readAt';
  if (compareInstants(at, { s: now.s - LINKED_FRESH_SECONDS, f: now.f }) < 0) return 'stale readAt (over 15 minutes)';
  const shape = capabilitiesShapeError(h.capabilities);
  return shape ? `invalid capabilities: ${shape}` : null;
}

// Reads the linked catalogs file only, so that dispatch never calls T3 or the network for placement.
function readLinked(file, now) {
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isObject(doc) || doc.format !== LINKED_FORMAT || !Array.isArray(doc.hosts)) {
    throw Error(`--linked-capabilities must hold a ${LINKED_FORMAT} object with a hosts array`);
  }
  const report = doc.hosts.map((h, index) => {
    const gap = linkedHostGap(h, now);
    const named = Object.fromEntries(['environmentId', 'label'].filter((k) => nonEmpty(h?.[k])).map((k) => [k, h[k]]));
    return gap ? { index, ...named, state: 'unknown', reason: gap } : { index, ...named, state: 'pass' };
  });
  return { report, hosts: doc.hosts.filter((_, i) => report[i].state === 'pass') };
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
  // --now must be RFC 3339 and keeps every digit, so that no accepted form rounds or aliases across a bound.
  const exactNow = f['--now'] ? instantOf(f['--now']) : instantFromMs(Date.now());
  if (!exactNow) throw Error('invalid --now: use RFC 3339 with Z, +HH:MM or +HHMM');
  const now = msOf(exactNow);
  const hasCapabilities = Object.hasOwn(f, '--capabilities');
  const capabilities = hasCapabilities ? JSON.parse(fs.readFileSync(f['--capabilities'], 'utf8')) : null;
  if (hasCapabilities) validateCapabilities(capabilities);
  const hasReread = Object.hasOwn(f, '--capabilities-reread');
  const reread = hasReread ? JSON.parse(fs.readFileSync(f['--capabilities-reread'], 'utf8')) : null;
  if (hasReread) validateCapabilities(reread, '--capabilities-reread');
  const linked = f['--linked-capabilities'] ? readLinked(f['--linked-capabilities'], exactNow) : null;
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
  return { loaded, g, capabilities, reread, linked, dirCatalogs,
    catalogs: dirCatalogs && capCatalogs ? intersectCatalogs(dirCatalogs, capCatalogs) : (capCatalogs ?? dirCatalogs) };
}

// Delegate roles per seat: discovery proposals research, decisions design and judges review.
function panelSeat(seat, delegateRole) {
  return { ...seat, delegateArgs: { role: delegateRole, isolation: 'shared', target: seat.target } };
}

const parentOf = (first) => (nonEmpty(first.inheritedProviderInstanceId) ? first.inheritedProviderInstanceId : null);
const providerOf = (caps, id) => caps.providers.find((p) => p.providerInstanceId === id);

// The first read's parent must allow a child on another provider, so that no later catalog changes who launches it.
function parentDenies(first, id) {
  const parent = parentOf(first);
  return Boolean(parent) && parent !== id && providerOf(first, parent)?.canRunCrossProviderChildTask !== true;
}

function offers(p, target) {
  const m = p.models.find((x) => x.id === target.model);
  return Boolean(m) && Object.entries(target.options).every(([k, v]) => (m.options ?? []).some((o) => o.id === k && o.values.includes(v)));
}

// Only an absent provider model or option or an unready provider in the first read can blink.
// Routing and driver mismatches are permanent, so that no other source can clear them.
function blinkGap(first, target, driver) {
  const id = target.providerInstanceId;
  if (parentDenies(first, id)) return false;
  const p = providerOf(first, id);
  if (!p) return true;
  if (p.driverKind !== driver || (parentOf(first) !== id && p.canRunCrossProviderChildTask !== true)) return false;
  return p.canRunChildTask !== true || !offers(p, target);
}

// pick's own catalogReason, so that enabled, installed and ready mean the same for the catalog-dir check.
const servedBy = (catalogs, target, driver) => Object.entries(target.options)
  .every(([k, v]) => !catalogReason(catalogs, target.providerInstanceId, driver, target.model, k, v));

// One source serves one target exactly under the first read parent, so that no fact mixes across reads or hosts.
// A linked host always needs its own cross-provider permission, so that no same-provider exemption crosses hosts.
function sourceServes(source, target, driver, first, dirCatalogs) {
  const id = target.providerInstanceId;
  const p = providerOf(source.caps, id);
  if (!p || p.driverKind !== driver || p.canRunChildTask !== true || !offers(p, target) || parentDenies(first, id)) return false;
  if (source.host) return p.canRunCrossProviderChildTask === true;
  return (parentOf(first) === id || p.canRunCrossProviderChildTask === true) && (!dirCatalogs || servedBy(dirCatalogs, target, driver));
}

// Missing seats whose eligible targets include a blink gap, or none when any missing seat is a permanent hold.
function gapSeats(plan, first) {
  const missing = plan.seats.filter((s) => !s.seat);
  const gaps = missing.map((s) => ({ ...s, blink: s.candidates.filter((c) => blinkGap(first, c.target, DRIVERS[s.lab])) }));
  return missing.length && gaps.every((g) => g.blink.length) ? gaps : [];
}

// Sources in order, then Fable before Opus within each source, so that a local Opus beats a linked Fable.
function bindGap(gap, reads, dirCatalogs) {
  const driver = DRIVERS[gap.lab];
  const sources = [...(reads.reread ? [{ caps: reads.reread, name: 're-read' }] : []),
    ...(reads.linked?.hosts ?? []).map((h) => ({ caps: h.capabilities, host: h, name: h.label }))];
  for (const source of sources) {
    const c = gap.blink.find((x) => sourceServes(source, x.target, driver, reads.capabilities, dirCatalogs));
    if (!c) continue;
    const fable = modelSpec('fable').model;
    const fallback = gap.policyKey === 'fable' && c.key === 'opus'
      ? { fallback: { from: fable, reason: gap.fableHold ?? `${source.name} lacks ${fable}` } } : {};
    const seat = { lab: gap.lab, model: c.model, target: c.target, modelSelection: c.modelSelection, ...fallback };
    if (!source.host) return { ...seat, reason: 'catalog re-read' };
    const h = source.host;
    const err = capabilityMismatch(reads.capabilities, c.target, driver);
    return { ...seat, target: { ...c.target, environmentId: h.environmentId, projectId: h.projectId },
      placement: { environmentId: h.environmentId, label: h.label, projectId: h.projectId, reason: `driver capability mismatch: ${err}` } };
  }
  return null;
}

function rereadResult(base, excluded, gaps, extras) {
  const seats = gaps.map((g) => ({ kind: g.kind, lab: g.lab, model: g.blink[0].model }));
  const lacks = seats.map((s) => `${s.kind} ${s.lab} ${s.model}`).join(', ');
  return { code: 2, result: { ...base, action: 'reread', rereadAfterSeconds: REREAD_AFTER_SECONDS,
    reason: `catalog re-read needed: first read lacks ${lacks}`, next: REREAD_NEXT, seats, excluded, ...extras,
    grantsAuthority: false } };
}

function councilResult(picked, excluded, capabilities, checkCrossProvider, extras = {}) {
  const { proposals, judges, ...base } = picked;
  for (const seat of [...proposals, ...judges]) {
    const err = capabilities && capabilityMismatch(capabilities, seat.target, DRIVERS[seat.lab], { checkCrossProvider });
    if (err) return { code: 2, result: { ...base, action: 'held', excluded, reason: `capability mismatch: ${err}`, ...extras } };
  }
  const proposalRole = ['scout', 'research'].includes(picked.phase) ? 'research' : 'design';
  const evidenceCheck = `axstack dispatch --council --phase ${picked.phase}${picked.budget ? ' --budget' : ''} --evidence FILE`;
  return { code: 0, result: { ...base, excluded, mode: 'judged', requiredCalls: 6, seatRules,
    proposals: proposals.map((seat) => panelSeat(seat, proposalRole)),
    judges: judges.map((seat) => panelSeat(seat, 'review')),
    blindLabels: ['A', 'B', 'C'],
    judgeRubric: { forcedRank: ['#1', '#2', '#3'],
      requiredSections: ['forced-rank', 'objections-with-evidence', 'strongest-idea'], bannedScoring: '1-10' },
    evidenceCheck, ...extras } };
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
  const inputs = await readInputs(f, checkCrossProvider);
  const { loaded, g, capabilities, reread, linked, catalogs } = inputs;
  const request = {
    role, pools: g.pools, settings: loaded?.settings, lab: f['--lab'], authorLabs: f['--author-lab'],
    exclude: f['--exclude'], mode: f['--mode'], purpose: f['--purpose'], tokens: f['--tokens'] === undefined ? undefined : Number(f['--tokens']),
    phase: f['--phase'], budget: f['--budget'],
  };
  // The first read picks once and alone decides which seats are missing and why; no catalog is ever merged.
  const plan = role === 'axstack-council' || role === 'axstack-scout' ? planCouncil({ ...request, catalogs }) : null;
  /** @type {any} */
  const picked = plan ? plan.result : pick({ ...request, catalogs });
  const excluded = annotateCapabilities(picked.excluded, capabilities, loaded?.settings, checkCrossProvider);
  const extras = { ...(linked ? { linkedHosts: linked.report } : {}), ...(reread || linked ? { grantsAuthority: false } : {}) };
  if (picked.action !== 'pick') {
    const gaps = role === 'axstack-council' && capabilities ? gapSeats(plan, capabilities) : [];
    if (gaps.length && !reread) return rereadResult(picked, excluded, gaps, extras);
    // Seats the first read serves stay frozen and each gap binds to one source, so that no other seat changes.
    const panel = gaps.length ? plan.seats.map((s) => s.seat ?? bindGap(gaps.find((g) => g.kind === s.kind && g.lab === s.lab),
      { capabilities, reread, linked }, inputs.dirCatalogs)) : [];
    if (panel.length && panel.every(Boolean)) {
      return councilResult({ ...picked, action: 'pick', reason: COUNCIL_PICK_REASON, effort: plan.effort,
        proposals: panel.slice(0, 3), judges: panel.slice(3) }, excluded, null, checkCrossProvider, extras);
    }
    const capReasons = excluded.filter((e) => e.reason?.startsWith('capability mismatch:')).map((e) => e.reason);
    return { code: 2, result: { ...picked, excluded, reason: capReasons.length ? `${picked.reason} (${capReasons.join('; ')})` : picked.reason,
      ...extras } };
  }
  if (role === 'axstack-council' || role === 'axstack-scout') {
    return councilResult(picked, excluded, capabilities, checkCrossProvider, extras);
  }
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
