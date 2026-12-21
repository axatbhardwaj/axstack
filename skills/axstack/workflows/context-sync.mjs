import { createHash } from 'node:crypto';

export const workflow = 'axstack-context-sync';
export const version = 1;
export const identity = workflow + '@' + version;
export const syncTimeoutMs = 120_000;
// The CLI already refuses local edits and interrupted writers. Never add recover, restore or install here.
export const syncArgs = ['context', 'sync', '--apply', '--json'];
// Keep the pause detail fixed and path-free, because workflow health and run lists show it.
export const pauseMessage = 'context sync held twice with the same gaps; run axstack context doctor --json and' +
  ' axstack context sync --json on this host, reconcile, then resume or cancel this run';
const sha = (value) => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const hold = (revision, gaps) => ({ status: 'hold', revision: sha(revision) ? revision : null, gaps });

// Any unknown is a hold, because code skips a pause only when every fact passes.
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

// Pause on the second consecutive identical hold, because a single network blip should not alert.
// The key stays stored after a pause, so that a cancelled run without a fix pauses again on the next tick.
export function nextStep(seen, { status, key }) {
  if (status === 'ok') return { action: seen ? 'clear' : 'quiet', seen: null };
  return { action: key === seen ? 'pause' : 'seen', seen: key };
}

// A paused run is the standing alert, so later ticks skip instead of stacking pauses.
export const activity = (runs, runId) =>
  runs.some((other) => other.id !== runId && ['running', 'waiting', 'paused'].includes(other.status));
