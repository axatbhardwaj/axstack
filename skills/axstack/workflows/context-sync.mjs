import { createHash } from 'node:crypto';
import { sameReportBinding } from './pr-triage.mjs';

export const workflow = 'axstack-context-sync';
export const version = 1;
export const identity = workflow + '@' + version;
export const marker = 'AXSTACK-REPORTED';
// Same pattern as fleet-cleanup id(), named apart so that the bundle renames identically under every supported Bun.
export const validId = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,159}$/.test(value);
// Keep both timeouts inside four intervals, because workflow health marks older active runs stale.
export const intervalMs = 300_000;
export const syncTimeoutMs = 120_000;
export const agentTimeout = '10 minutes';
export const agentTimeoutMs = 600_000;
// The CLI already refuses local edits and interrupted writers. Never add recover, restore or install here.
export const syncArgs = ['context', 'sync', '--apply', '--json'];
const sha = (value) => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const hold = (revision, gaps) => ({ status: 'hold', revision: sha(revision) ? revision : null, gaps });

// Any unknown is a hold, because code skips a wake only when every fact passes.
export function classify({ exitCode, timedOut, stdout }) {
  if (timedOut) return hold(null, ['context sync timed out']);
  if (exitCode !== 0 && exitCode !== 2) return hold(null, ['context sync exited unexpectedly']);
  let result;
  try {
    result = JSON.parse(stdout);
  } catch {
    return hold(null, ['context sync printed no JSON']);
  }
  const gaps = Array.isArray(result?.gaps) && result.gaps.every((gap) => typeof gap === 'string') ? result.gaps : null;
  if (exitCode === 0 && ['applied', 'unchanged'].includes(result?.action) && gaps?.length === 0 && sha(result.revision)) {
    return { status: 'ok', revision: result.revision, gaps: [] };
  }
  if (exitCode === 2 && result?.action === 'held' && gaps?.length) return hold(result.revision, gaps);
  return hold(result?.revision, ['context sync result was unexpected', ...(gaps ?? [])]);
}

// The key hashes the CLI facts only, so that durable state keeps no gap text or paths.
export const holdKey = ({ revision, gaps }) =>
  createHash('sha256').update(JSON.stringify([revision, [...gaps].sort()])).digest('hex');

// Durable steps return this summary instead of gap text, because run journals outlive the hold.
export const summarize = (observation) => ({
  status: observation.status,
  revision: observation.revision,
  key: observation.status === 'ok' ? null : holdKey(observation),
  gapCount: observation.gaps.length,
});

const empty = { seen: null, reported: null };

// Wake on the second consecutive identical hold, because a single network blip should not wake the owner.
// Only acknowledge() records `reported`, so that a failed wake retries on the next tick.
export function nextStep(state, { status, key }, busy = false) {
  const prior = state ?? empty;
  if (status === 'ok') return { action: prior.seen || prior.reported ? 'clear' : 'quiet', state: empty };
  const next = { seen: key, reported: prior.reported };
  if (key === prior.reported) return { action: 'quiet', state: next };
  if (key !== prior.seen) return { action: 'pending', state: next };
  // A paused or waiting run may still finish its own wake, so defer instead of duplicating it.
  return { action: busy ? 'deferred' : 'wake', state: next };
}

export const acknowledge = (state, key) =>
  state?.seen === key ? { seen: key, reported: key } : (state ?? empty);

export function activity(runs, runId) {
  const others = runs.filter((other) => other.id !== runId);
  if (others.some((other) => other.status === 'running')) return 'running';
  return others.some((other) => ['paused', 'waiting'].includes(other.status)) ? 'busy' : 'free';
}

export const seatMatches = (seat, thread) =>
  sameReportBinding(seat, { model: thread?.modelSelection, runtimeMode: thread?.runtimeMode });

export function wakeBrief(runId, gapCount) {
  if (!validId(runId)) return null;
  return [
    `AXSTACK-WAKE ${identity} run ${runId}`,
    `Context sync held on this host with ${gapCount} gaps. This wake grants no authority.`,
    'Run `axstack context doctor --json` and `axstack context sync --json` locally for details.',
    'Reconcile the local profile with the bound repository (publish wanted edits to its main branch or drop them),' +
      ' then run `axstack context sync --apply`.',
    `Return ${marker} once you have reconciled or reported the hold.`,
  ].join('\n');
}
