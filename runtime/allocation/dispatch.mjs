#!/usr/bin/env -S -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u NODE_V8_COVERAGE node
// Adapted from Axstack 12.0.0, skills/axstack/scripts/dispatch.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Deterministic v2 dispatch CLI: wraps quota-pick.mjs with worktree isolation,
// cross-lab review round caps, live capabilities validation, and judged Council phase panels.
import * as fs from 'node:fs';
import { instantOf } from './lib/instant.mjs';
import { decodeUtf8 } from './lib/strict-input.mjs';
import { classificationTarget, completeFacts } from './classification.mjs';
import { checkEvidence, seatRules } from './council-evidence.mjs';
import { invalidRaceFlag, RACE_FORMAT, RACE_MODES, raceEvidence, racePlan } from './race-dispatch.mjs';
import { planReleaseRecovery, planReleaseReview, verifyReleaseReview } from './release-review.mjs';
import { checkReviewRound, reviewBudget, reviewGate } from './review-budget.mjs';
import { checkEarlyHold, defaultCachePath } from './quota-cache.mjs';
import { DRIVERS, LABS } from './quota-pace.mjs';
import {
  catalogReason, checkRequest, COUNCIL_PICK_REASON, councilPhase, EMERGENCY_ONLY,
  LAB_OPTIONS_HELP, labOf, modelSpec, PHASES, pick, planCouncil, PURPOSES,
  provenanceGap, ROLES,
} from './quota-pick.mjs';
import { outlookHelp } from './quota-series.mjs';
import { gather, loadCatalogs, loadSettings } from './quota-sources.mjs';

export const help = `Usage:
  node runtime/allocation/dispatch.mjs --classify FILE --capabilities FILE [--settings FILE] [--json]
  node runtime/allocation/dispatch.mjs --role <id> [--author-lab LAB]... [--lab LAB] [--exclude LAB]...
                   [--purpose P] [--tokens N] [--mode browser|device|video] [--round N] [--security] [--after-council]
                   [--capabilities FILE] [--settings FILE] [--usage-file FILE]
                   [--catalog-dir DIR] [--cache-file FILE] [--now ISO] [--json]
  node runtime/allocation/dispatch.mjs --council [--phase P] [--arena] [--budget] [--judge] [--tokens N] [--capabilities FILE]
                   [--capabilities-reread FILE] [...] [--json]
  node runtime/allocation/dispatch.mjs --council [--phase P] [--arena] [--budget] --evidence FILE [--json]
  node runtime/allocation/dispatch.mjs --race standard|budget [--round N] [--security] [--after-council]
                   (--capabilities FILE | --catalog-dir DIR) [...] [--json]
  node runtime/allocation/dispatch.mjs --race standard|budget --evidence FILE [--json]
Classification: read a JSON file of already collected status, monitoring, triage or sweep facts:
  {"kind":"status","coverage":"complete","ambiguous":false,"facts":[{"id":"ci","state":"pass"}]}
  Use unique IDs and pass, fail or pending. A target grants no authority. Hold uncertain results for verification.
Flags: --role (${ROLES.join('|')}), --council, --arena, --phase (${PHASES.join('|')}), --budget, --judge,
  --race (${RACE_MODES.join('|')}), --evidence, --author-lab, --lab, --exclude, --purpose, --tokens, --mode (browser|device|video),
  --round, --security, --capabilities, --capabilities-reread, --settings, --usage-file,
  --catalog-dir, --cache-file, --now, --json, --help.
Council: --phase defaults to spec. --budget selects budget research. Every phase is always judged:
  one proposal per lab on identical inputs, then one fresh blind high judge per lab
  (Fable or a disclosed Opus fallback, Astra, Neon). Normally this is six calls. For new Council
  work, verified quota below 5% can omit one lab when both other labs are above 10% and the omitted
  bindings pass every other check. This plans four calls and ranks A and B. Arena and Scout keep
  all three labs. --judge is a compatible no-op alias.
  Scout and budget research need --tokens up to 80000 for the Haiku seat. --role axstack-scout
  is the scouting panel. Any missing seat holds. Proposals and judges return separate delegateArgs.
  A plan is never completed calls. --evidence FILE checks supplied three-lab records offline
  (seats, labs, runs, digests, attribution, ranks): exit 0 valid, 2 held, 1 unreadable.
Evidence JSON: { format: "axstack-council-evidence/1", phase, budget?, briefDigest, brief,
  packetDigest, packet, proposals[]: { label A|B|C, lab, model, effort, run, briefDigest,
  fallback? }, judges[]: { lab, model, effort, run, packetDigest, rank [3 labels],
  objections [{ label, evidence }], strongestIdea, fallback? } }. Digests are SHA-256 hex.
  Each judge needs at least one objection with evidence.
  fallback is { from, reason } for Opus replacing Fable. Each run is one whitespace-free run
  reference. Include seatRules verbatim in both brief and packet. The packet must hold no run
  reference, metadata line or self-identification. Valid output adds outsideLabPoints.
Arena: --arena requires Council phase spec. It inserts three fresh challenges using
  the proposal bindings. Pass --arena to --evidence to require nine completed runs.
  Add arena: true, challengePacket, challengePacketDigest and challenges[] like proposals
  with challengePacketDigest instead of briefDigest. Use separate A/B/C labels per group.
  Every seat adds stage (proposal|challenge|judge), startedAt and completedAt (Unix ms),
  reads (ordered slice objects from council-evidence.mjs), output and outputDigest.
  Use the first turn (ordinal:1) of nine distinct fresh T3 threads.
  Each stage starts after the prior one completes.
  Use anonymous output strings. Judge output is JSON.stringify({rank,objections,strongestIdea}).
  challengePacket is JSON.stringify({brief,proposals}) and packet adds challenges last.
  Both groups in packets are objects {A,B,C} mapping labels in order to exact output strings.
Re-read: --capabilities-reread FILE (Council only; needs --capabilities) is a second read of the
  driver host in the same capabilities shape, taken at least 30 seconds after --capabilities,
  because catalogs blink. The first read, intersected with --catalog-dir when given, plans once
  and alone decides which seats are missing and why. Policy comes first: a missing instance, a
  blocked pool or the Haiku 80k ceiling holds and never asks for a re-read, and
  a closed Fable gate excludes Fable while the disclosed Opus fallback stays eligible.
  Seats the first read serves, including a disclosed Opus fallback, are frozen. Only a seat whose
  eligible target is absent (provider, model or option, or canRunChildTask not true) is a blink
  gap; a routing, driver or catalog-dir gap holds as before whatever else is passed. Without a
  re-read, blink gaps exit 2 with action "reread", rereadAfterSeconds 30, seats[]: { kind
  proposal|judge, lab, model } naming every gap seat and a fixed next naming the retry. Exit 2
  stays a hold for callers that do not know the action. With a re-read, each gap seat tries its
  policy-eligible targets in priority order (Fable before the disclosed Opus fallback) against the
  re-read alone, intersected with --catalog-dir and routed by the first read's parent
  (inheritedProviderInstanceId). The first target served exactly binds on the driver host with
  reason "catalog re-read" and a true fallback reason; if any gap is not served the plan holds as
  before. A model, provider or option is never substituted.
Capabilities: every role checks --capabilities and the re-read with one strict validator: unique
  non-empty providerInstanceId, both canRunChildTask and canRunCrossProviderChildTask booleans, a
  models array (may be empty) with unique model ids, options absent, null or an array with unique
  option ids, and option values that are strings or booleans. An invalid --capabilities or
  re-read exits 1 while parsing, before any hold or probe. The --catalog-dir check reuses pick's
  catalog predicate (enabled, installed, ready); a target it excludes is no blink gap and asks for
  no re-read. --now takes RFC 3339 with Z, +HH:MM or +HHMM and a real calendar time; any other form
  exits 1 while parsing, before any hold or probe. Results with the re-read, and every reread
  result, carry grantsAuthority: false. Dispatch only reads these files and calls no T3 or
  network service for them.
Race: supply --capabilities FILE or --catalog-dir DIR and use enabled settings instances.
  Unknown quota holds the race. Standard binds Astra medium and Neon medium authors. Budget binds Sol high
  and Helium medium. Both add fresh read-only high cross-challenges by the opposing writing lab,
  an Opus medium verifier and an Opus high formal review outside both writing labs. Any blocked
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
Purpose: ${PURPOSES.join('|')}. Driver and author take performance and investigation and prefer
  Neon inside the 0.06x band. Reviewer takes peer (prefers Neon) or release. A release or
  installation review requires all writer labs and prefers eligible healthy pools to reserves.
  --purpose release selects a reviewer and grants no release or installation authority. Author
  takes complex for one Astra medium binding that holds instead of substituting. Sweeper takes
  maintenance for Haiku medium with --tokens up to 80000. Purpose planning uses --council.
${LAB_OPTIONS_HELP}
Reviewer: supply every --author-lab as a lab or complete writer model ID; providers, lists and
  proxies exit 1. Without --author-lab it holds before probing, even with --exclude; only
  --purpose peer permits human work without a lab.
Output: every pick names a sanitized reason (preference, pacing, pin or incumbent).
  delegateArgs intentionally omits runtimeMode so delegate_task inherits the parent's authorized mode.
  Read-only children must inherit or match it. Never substitute approval-required for read-only
  unless the owner explicitly asks for a supervised child.
  Owner and driver Opus targets use medium, including lab pins.
  --security keeps these targets at high.
  Reviewer --round counts all attempts. Cap 2, or 3 for --security (including sensitive paths).
  CLI --after-council holds without independent owner reconciliation. For a later round use
  dispatch(parseArgs(argv), { recovery: { work, record, reconcileOwner } }) in the owner's process.
  Supply workId, requestId, location, target and requestedAt in work from actual request and work
  facts. Supply the Council record separately. reconcileOwner receives the actual invocation and
  independently checks full T3 review history, Council and custody. Use one fresh requestId per
  assignment. Verified later rounds have no limit. Recovery never grants approval.
  For a qualifying --purpose release use dispatch(parseArgs(argv), { releaseReview }) where
  releaseReview({ flags, selection }) checks the actual selection inputs and returns the
  independently frozen release candidate after owner preflight.
  The result includes the exact review task and deadline. Verify the completed seat with the returned
  verifyReleaseReview(seat, ownerActivity, asOf) using independent activity and the original selection.
  At later release rounds supply both options. Use the full independent candidate for work.target
  and reconcile the separate cumulative release series. Only a reduced release plan returns the
  one-seat verifier. An ordinary release plan keeps its full review count.
${outlookHelp}
  Results with pools include quotaWarnings only for early exhaustion. These do not change picks.
Read-only: reads settings, quota cache (90s hub / 390s Antigravity fresh / 6h stale fallback and holds),
  T3's local published Antigravity cache (zero CLI probe), catalogs, capabilities and re-read capabilities JSON.
  Without --usage-file, may query the cliproxy hub. No cache writes.
Exit codes: 0 ok, 1 error, 2 hold/blocked.`;

const VALUE = ['--classify', '--race', '--role', '--lab', '--purpose', '--tokens', '--mode', '--round', '--capabilities',
  '--settings', '--usage-file', '--catalog-dir', '--cache-file', '--now', '--phase', '--evidence',
  '--capabilities-reread'];
const MULTI = ['--author-lab', '--exclude'];
const BOOL = ['--arena', '--council', '--judge', '--budget', '--security', '--after-council', '--json'];
// Single-role flags that a Council panel rejects, so that no flag silently narrows or skips a seat.
const NOT_PANEL = ['--round', '--security', '--after-council'];
const EVIDENCE_ONLY = ['--arena', '--council', '--phase', '--budget', '--judge', '--evidence', '--json'];
const REREAD_AFTER_SECONDS = 30;
const REREAD_NEXT = 'Re-read the same host\'s capabilities at least 30 s later and rerun with --capabilities-reread FILE.';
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
  // --now syntax is checked before any branch, so that no early hold or probe hides a malformed value.
  if (f['--now'] !== undefined && !instantOf(f['--now'])) throw Error('invalid --now: use RFC 3339 with Z, +HH:MM or +HHMM');
  if (f['--classify']) {
    const allowed = ['--classify', '--capabilities', '--settings', '--usage-file', '--catalog-dir', '--cache-file', '--now', '--json'];
    const extra = Object.keys(f).find((key) => given(f, key) && !allowed.includes(key));
    if (extra) throw Error(`--classify does not take ${extra}`);
    if (f['--now'] && !f['--usage-file']) throw Error('--now requires --usage-file');
    return { ...f, role: null, reads: readCapabilities(f) };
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
  if (f['--arena'] && (role !== 'axstack-council' || (f['--phase'] ?? 'spec') !== 'spec')) {
    throw Error('--arena requires --council --phase spec');
  }
  if (f['--judge'] && role !== 'axstack-council') throw Error('--judge requires --council');
  if (f['--capabilities-reread'] !== undefined && role !== 'axstack-council') {
    throw Error('--capabilities-reread applies only to --council');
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
  if (f['--capabilities-reread'] !== undefined && f['--capabilities'] === undefined) {
    throw Error('--capabilities-reread requires --capabilities');
  }
  if (f['--now'] && !Object.hasOwn(f, '--usage-file')) throw Error('--now requires --usage-file');
  if (f['--tokens'] !== undefined && !/^\d+$/.test(f['--tokens'])) throw Error('--tokens must be a non-negative integer');
  const request = { role, mode: f['--mode'], purpose: f['--purpose'], lab: f['--lab'], authorLabs: f['--author-lab'], exclude: f['--exclude'],
    phase: f['--phase'], budget: f['--budget'], tokens: f['--tokens'] === undefined ? undefined : Number(f['--tokens']) };
  // Evidence checks need no context size, so that only the phase table is validated here.
  if (f['--evidence']) councilPhase({ ...request, tokens: 0 });
  else checkRequest(request);
  checkReviewRound(f['--round']);
  if (f['--after-council'] && (role !== 'axstack-reviewer' || !f['--round'])) {
    throw Error('--after-council requires --role axstack-reviewer and --round');
  }
  if (f['--mode'] && !['browser', 'device', 'video'].includes(f['--mode'])) throw Error('invalid --mode');
  return { ...f, role, reads: readCapabilities(f) };
}

// Supplied capabilities are read and validated last while parsing, so that no early hold hides a malformed read.
// Flag-combination errors stay first, so that a bad combination never reads a file.
function readCapabilities(f) {
  const reads = {};
  for (const flag of ['--capabilities', '--capabilities-reread']) {
    if (f[flag] === undefined) continue;
    reads[flag] = JSON.parse(fs.readFileSync(f[flag], 'utf8'));
    validateCapabilities(reads[flag], flag);
  }
  return reads;
}

const given = (f, k) => (Array.isArray(f[k]) ? f[k].length > 0 : f[k] !== undefined);

// Race flags are checked before any input is read, so that a bad combination never probes usage.
function raceArgs(f) {
  if (!RACE_MODES.includes(f['--race'])) throw Error(`invalid --race; use ${RACE_MODES.join(' or ')}`);
  const bad = invalidRaceFlag(f);
  if (bad) throw Error(`--race does not take ${bad}`);
  if (f['--evidence']) {
    const extra = Object.keys(f).filter((k) => given(f, k) && !RACE_EVIDENCE.includes(k));
    if (extra.length) throw Error(`--race --evidence takes only ${RACE_EVIDENCE.join(', ')}`);
  }
  checkReviewRound(f['--round']);
  if (f['--after-council'] && !f['--round']) throw Error('--after-council requires --round');
  if (f['--now'] && !Object.hasOwn(f, '--usage-file')) throw Error('--now requires --usage-file');
  return { ...f, role: null, reads: readCapabilities(f) };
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

export { instantOf };

const msOf = (t) => t.s * 1000 + Number(t.f.slice(0, 3).padEnd(3, '0'));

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

export async function readInputs(f, checkCrossProvider = true, outlook = false) {
  // parseArgs already rejected a malformed --now, so that this only converts it.
  const now = f['--now'] ? msOf(instantOf(f['--now'])) : Date.now();
  // Callers that skip parseArgs still get the same validated reads, so that dispatch() never trusts an unchecked file.
  const reads = f.reads ?? readCapabilities(f);
  const hasCapabilities = Object.hasOwn(reads, '--capabilities');
  const capabilities = reads['--capabilities'] ?? null;
  const reread = reads['--capabilities-reread'] ?? null;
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
    cachePath, readOnly: true, outlook, now,
  });
  const dirCatalogs = f['--catalog-dir'] ? loadCatalogs(loaded?.settings, f['--catalog-dir']) : null;
  const capCatalogs = hasCapabilities ? capabilitiesToCatalogs(capabilities, { checkCrossProvider }) : null;
  return { loaded, g, now, capabilities, reread, dirCatalogs,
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

// Why the re-read cannot serve this exact target under the first read parent, so that a fallback reason is true.
// The --catalog-dir check is pick's own catalogReason, so that enabled installed and ready mean the same here.
function rereadGap(reread, first, target, driver, dirCatalogs) {
  const id = target.providerInstanceId;
  const err = capabilityMismatch(reread, target, driver, { checkCrossProvider: false });
  if (err) return `re-read: ${err}`;
  if (parentDenies(first, id)) return `first read parent ${parentOf(first)} canRunCrossProviderChildTask is not true`;
  if (parentOf(first) !== id && providerOf(reread, id).canRunCrossProviderChildTask !== true) {
    return `re-read: capabilities ${id} canRunCrossProviderChildTask is not true`;
  }
  return dirReason(dirCatalogs, target, driver);
}

// Why --catalog-dir excludes a target through pick's own catalogReason, or null when it serves it or is absent.
function dirReason(dirCatalogs, target, driver) {
  const dir = dirCatalogs && Object.entries(target.options)
    .map(([k, v]) => catalogReason(dirCatalogs, target.providerInstanceId, driver, target.model, k, v)).find(Boolean);
  return dir ? `--catalog-dir: ${dir}` : null;
}

// Missing seats whose eligible targets include a blink gap, or none when any missing seat is a permanent hold.
// A target --catalog-dir excludes is no blink, so that no re-read is asked for that cannot succeed.
// Every eligible candidate stays on the gap, so that fallback evaluation still sees Fable.
function gapSeats(plan, first, dirCatalogs) {
  const missing = plan.seats.filter((s) => !s.seat);
  const blinks = (s) => s.candidates.filter((c) => blinkGap(first, c.target, DRIVERS[s.lab])
    && !dirReason(dirCatalogs, c.target, DRIVERS[s.lab]));
  const gaps = missing.map((s) => ({ ...s, blink: blinks(s) }));
  return missing.length && gaps.every((g) => g.blink.length) ? gaps : [];
}

// Policy-eligible targets in priority order against the re-read alone, so that Fable is tried first and each miss is recorded.
function bindGap(gap, reads, dirCatalogs) {
  const driver = DRIVERS[gap.lab];
  const misses = new Map();
  for (const c of gap.candidates) {
    const why = rereadGap(reads.reread, reads.capabilities, c.target, driver, dirCatalogs);
    if (why) { misses.set(c.key, why); continue; }
    const fable = modelSpec('fable').model;
    const fallback = gap.policyKey === 'fable' && c.key === 'opus'
      ? { fallback: { from: fable, reason: gap.fableHold ?? misses.get('fable') } } : {};
    return { lab: gap.lab, model: c.model, target: c.target, modelSelection: c.modelSelection, ...fallback, reason: 'catalog re-read' };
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

function councilResult(picked, roster, excluded, capabilities, checkCrossProvider, extras, arena) {
  const { proposals, judges, ...base } = picked;
  for (const seat of [...proposals, ...judges]) {
    const err = capabilities && capabilityMismatch(capabilities, seat.target, DRIVERS[seat.lab], { checkCrossProvider });
    if (err) return { code: 2, result: { ...base, action: 'held', excluded, reason: `capability mismatch: ${err}`, ...extras } };
  }
  const proposalRole = ['scout', 'research'].includes(picked.phase) ? 'research' : 'design';
  const evidence = roster.omittedLab ? { grantsAuthority: false } : {
    evidenceCheck: `node runtime/allocation/dispatch.mjs --council --phase ${picked.phase}${picked.budget ? ' --budget' : ''}${arena ? ' --arena' : ''} --evidence FILE`,
  };
  const blindLabels = ['A', 'B', 'C'].slice(0, roster.labs.length);
  const requiredCalls = proposals.length + judges.length + (arena ? proposals.length : 0);
  return { code: 0, result: { ...base, excluded, mode: 'judged', requiredCalls, seatRules,
    ...(arena ? { arena: true, challenges: proposals.map(seat => panelSeat(seat, 'review')) } : {}),
    proposals: proposals.map((seat) => panelSeat(seat, proposalRole)),
    judges: judges.map((seat) => panelSeat(seat, 'review')),
    blindLabels,
    judgeRubric: { forcedRank: blindLabels.map((_, i) => `#${i + 1}`),
      requiredSections: ['forced-rank', 'objections-with-evidence', 'strongest-idea'], bannedScoring: '1-10' },
    ...evidence, ...extras } };
}

// A race checks catalogs and capabilities separately, so that each hold names its fixed code.
async function race(f, read, recovery) {
  if (f['--evidence']) return raceEvidence(f['--race'], JSON.parse(fs.readFileSync(f['--evidence'], 'utf8')));
  return racePlan(f, async () => {
    if (!f['--capabilities'] && !f['--catalog-dir']) return { gap: 'race: provide --capabilities or --catalog-dir' };
    const inputs = await read(f, true);
    if (!inputs) return null;
    const { loaded, g, capabilities, dirCatalogs } = inputs;
    return { pools: g.workPools ?? g.pools, settings: loaded?.settings, catalogs: dirCatalogs,
      capabilityGap: (c) => capabilities && capabilityMismatch(capabilities, c.target, DRIVERS[c.lab]) };
  }, recovery);
}

async function classify(f) {
  const held = { code: 2, result: { action: 'held', reason: 'classification requires verification', grantsAuthority: false } };
  let packet;
  try { packet = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(f['--classify']))); }
  catch { return held; }
  if (!completeFacts(packet) || !f['--capabilities']) return held;
  const { loaded, g, catalogs } = await readInputs(f, true);
  const pools = g.workPools ?? g.pools;
  if (pools.google?.state === 'emergency') {
    held.result.reason += ` (${EMERGENCY_ONLY})`;
    return held;
  }
  const target = classificationTarget({ pools, settings: loaded?.settings, catalogs });
  if (!target || g.warnings) return held;
  return { code: 0, result: { action: 'pick', kind: packet.kind, target, grantsAuthority: false } };
}

// A caller comparing single-role picks can reuse one read and ask which binding
// survives with only one lab's instances enabled. Keep every other gate intact.
function restrictInstances(settings, onlyLab) {
  if (onlyLab === undefined) return settings;
  if (!LABS.includes(onlyLab)) throw Error('invalid lab restriction');
  const driver = DRIVERS[onlyLab];
  const instances = settings ? settings.providerInstances ?? {} : { [driver]: { driver, enabled: true } };
  return { ...settings, providerInstances: Object.fromEntries(
    Object.entries(instances).filter(([, instance]) => instance?.driver === driver),
  ) };
}

function releaseHold(reason, budget) {
  return { code: 2, result: { ...budget, action: 'held', role: 'axstack-reviewer', purpose: 'release',
    reason, excluded: [], grantsAuthority: false } };
}

async function releaseSelection(reconcile, flags, inputs, budget, { onlyLab, recovery, releaseLaunch, clock }) {
  const { loaded, g, now, catalogs, capabilities } = inputs;
  if (typeof reconcile !== 'function' || !loaded?.settings || !Array.isArray(catalogs)) {
    return releaseHold('release review needs owner preflight, verified settings and effective catalogs');
  }
  const pin = flags['--lab'];
  const selection = { g, now, settings: loaded.settings, catalogs, lab: onlyLab ?? pin, exclude: flags['--exclude'].slice() };
  const authorLabs = new Set(flags['--author-lab']);
  let expected;
  try {
    expected = structuredClone(await reconcile({ flags: structuredClone(flags),
      selection: { ...selection, exclude: selection.exclude.slice() } }));
    const writers = new Set(expected.writerHistory.map(({ model }) => labOf(model)));
    if (writers.size !== authorLabs.size || !writers.isSubsetOf(authorLabs)) {
      return releaseHold('release writer history differs from --author-lab');
    }
  } catch {
    return releaseHold('independent release preflight could not be verified');
  }
  const plan = recovery ? planReleaseRecovery(expected, selection) : planReleaseReview(expected, selection);
  if (plan.action !== 'pick') return releaseHold(plan.reason);
  const { target } = plan;
  const gap = capabilities && capabilityMismatch(capabilities, target, DRIVERS[plan.lab]);
  if (gap) return releaseHold(`capability mismatch: ${gap}`);
  const { launch, task, model } = releaseLaunch ?? {};
  if (model && model !== target.model) {
    return releaseHold('named model differs from the eligible independent release reviewer');
  }
  if (recovery) {
    const operation = model ? 'named-launch' : releaseLaunch ? 'launch' : 'reviewer';
    const binding = { lab: plan.lab, target, reduced: plan.reduced };
    const gate = await reviewGate(flags, operation, recovery, {
      selection: { ...binding, ...(releaseLaunch && { launch, task }), ...(model && { model }),
        ...(pin && { pin }), ...(onlyLab && { onlyLab }) },
      release: { expected, validUntil: plan.validUntil, clock },
    });
    if (gate.hold) return releaseHold(gate.hold.reason, { ...gate.budget, ...gate.hold });
    budget = gate.budget;
  }
  const delegateArgs = { role: 'review', isolation: 'shared', target, task: plan.request };
  return {
    code: 0,
    result: { ...budget, action: 'pick', role: 'axstack-reviewer', purpose: 'release',
      reason: 'eligible independent release reviewer', lab: plan.lab, target, delegateArgs,
      releaseReview: plan, launchMode: 'delegate_task', isolation: 'shared', grantsAuthority: false },
    ...(plan.reduced !== false && {
      verifyReleaseReview: (seat, activity, asOf) => verifyReleaseReview(seat, expected, activity, selection, asOf),
    }),
  };
}

export async function dispatch(f, options = {}) {
  const flags = { ...f, '--author-lab': [...(f['--author-lab'] ?? [])].map(labOf),
    '--exclude': [...(f['--exclude'] ?? [])].map(labOf) };
  const answer = await decide(flags, options);
  if (answer.code === 2 && !flags['--evidence']) checkEarlyHold(flags);
  return answer;
}

async function decide(f, { read = readInputs, onlyLab, recovery, releaseReview, releaseLaunch } = {}) {
  const { role } = f;
  if (releaseReview !== undefined && (role !== 'axstack-reviewer' || f['--purpose'] !== 'release')) {
    throw Error('release review preflight requires --role axstack-reviewer and --purpose release');
  }
  if (f['--classify']) return classify(f);
  if (f['--race'] !== undefined) return race(f, read, recovery);
  if (f['--after-council'] && role !== 'axstack-reviewer') throw Error('--after-council requires --role axstack-reviewer and --round');
  if (f['--evidence']) {
    const source = decodeUtf8(fs.readFileSync(f['--evidence']));
    if (source === null) throw Error('Council evidence requires UTF-8');
    const result = checkEvidence(JSON.parse(source),
      { phase: f['--phase'] ?? 'spec', budget: f['--budget'] === true, arena: f['--arena'] === true });
    return { code: result.action === 'valid' ? 0 : 2, result };
  }
  const reviewLab = role === 'axstack-reviewer' ? onlyLab : undefined;
  if (reviewLab && f['--lab'] && f['--lab'] !== reviewLab) throw Error('conflicting lab restriction');
  const laterRelease = f['--purpose'] === 'release' && f['--after-council'] === true
    && typeof releaseReview === 'function' && typeof recovery?.reconcileOwner === 'function'
    && recovery.work && recovery.record && Number(f['--round']) > reviewBudget(f['--security']).maxRounds;
  let review;
  if (role === 'axstack-reviewer') {
    const gap = provenanceGap({ role, authorLabs: f['--author-lab'], purpose: f['--purpose'] });
    if (gap) return { code: 2, result: { action: 'held', role, reason: gap, excluded: [] } };
  }
  if (laterRelease) checkReviewRound(f['--round']);
  else if (role === 'axstack-reviewer') {
    const selection = { ...(f['--lab'] && { lab: f['--lab'] }), ...(reviewLab && { onlyLab: reviewLab }) };
    const { budget, hold } = await reviewGate(f, 'reviewer', recovery,
      Object.keys(selection).length ? { selection } : undefined);
    if (hold) return { code: 2, result: { action: 'held', role, ...budget, ...hold, excluded: [] } };
    review = budget;
  }
  const checkCrossProvider = role !== 'axstack-owner';
  const inputs = await read(f, checkCrossProvider, true);
  if (releaseReview !== undefined) {
    return releaseSelection(releaseReview, f, inputs, review, {
      onlyLab: reviewLab, recovery: laterRelease ? recovery : undefined, releaseLaunch,
      clock: f['--now'] ? () => inputs.now : Date.now,
    });
  }
  const { loaded, g, now, capabilities, reread, catalogs, reviewCatalogs } = inputs;
  // Comparing one reviewer lab still checks whether a healthy alternative can fill the required seat.
  const request = {
    role, newWork: true, pools: g.workPools ?? g.pools, reviewCatalogs,
    settings: restrictInstances(loaded?.settings, reviewLab ? undefined : onlyLab), lab: reviewLab ?? f['--lab'], authorLabs: f['--author-lab'],
    exclude: f['--exclude'], mode: f['--mode'], purpose: f['--purpose'], tokens: f['--tokens'] === undefined ? undefined : Number(f['--tokens']),
    phase: f['--phase'], budget: f['--budget'], security: f['--security'],
  };
  // The first read picks once and alone decides which seats are missing and why; no catalog is ever merged.
  const plan = role === 'axstack-council' || role === 'axstack-scout'
    ? planCouncil({ ...request, catalogs, familyEvidence: g.familyEvidence, now, arena: f['--arena'] }) : null;
  /** @type {any} */
  const picked = plan ? plan.result : pick({ ...request, catalogs });
  const quotaWarnings = Object.values(picked.pools ?? {}).filter((p) => p.runsOutBeforeReset)
    .map(({ lab, projectedExhaustionAt, weeklyResetAt }) => ({
      lab, reason: 'runs-out-before-reset', projectedExhaustionAt, weeklyResetAt,
    }));
  if (quotaWarnings.length) picked.quotaWarnings = quotaWarnings;
  const excluded = annotateCapabilities(picked.excluded, capabilities, loaded?.settings, checkCrossProvider);
  const extras = reread ? { grantsAuthority: false } : {};
  if (picked.action !== 'pick') {
    const gaps = role === 'axstack-council' && capabilities ? gapSeats(plan, capabilities, inputs.dirCatalogs) : [];
    if (gaps.length && !reread) return rereadResult(picked, excluded, gaps, extras);
    // Seats the first read serves stay frozen and each gap binds to the re-read alone, so that no other seat changes.
    const panel = gaps.length ? plan.seats.map(({ kind, lab, seat }) => ({ kind, seat: seat ??
      bindGap(gaps.find((gap) => gap.kind === kind && gap.lab === lab), { capabilities, reread }, inputs.dirCatalogs) })) : [];
    if (panel.length && panel.every(({ seat }) => seat)) {
      const byKind = (kind) => panel.filter((entry) => entry.kind === kind).map(({ seat }) => seat);
      return councilResult({ ...picked, action: 'pick', reason: COUNCIL_PICK_REASON, effort: plan.effort,
        proposals: byKind('proposal'), judges: byKind('judge') }, plan.roster, excluded, null, checkCrossProvider, extras, f['--arena']);
    }
    const capReasons = excluded.filter((e) => e.reason?.startsWith('capability mismatch:')).map((e) => e.reason);
    return { code: 2, result: { ...picked, excluded, reason: capReasons.length ? `${picked.reason} (${capReasons.join('; ')})` : picked.reason,
      ...extras } };
  }
  if (plan) {
    return councilResult(picked, plan.roster, excluded, capabilities, checkCrossProvider, extras, f['--arena']);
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
