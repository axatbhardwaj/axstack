export const workflow = 'axstack-context-sync';
export const version = 2;
export const identity = workflow + '@' + version;
export const syncTimeoutMs = 120_000;
// The CLI already refuses local edits and interrupted writers. Never add recover, restore or install here.
export const syncArgs = ['context', 'sync', '--apply', '--json'];
// Keep the pause detail fixed and path-free, because workflow health and run lists show it.
export const pauseMessage = 'context sync failed on two consecutive runs; run axstack context doctor --json and' +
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

// The fixed text that src/context-remote.js returns for a refusal. It holds no path, name or gh output.
const rateLimitGap =
  /^GitHub API rate limit reached; (?:resets at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z|reset time unknown)$/;

// Durable steps return this summary instead of gap text, because run journals outlive the hold.
export function summarize({ status, revision, gaps }) {
  const cause = gaps.find((gap) => rateLimitGap.test(gap));
  return { status, revision, gapCount: gaps.length, ...(cause && { cause }) };
}

export const pauseDetail = ({ cause }) => cause ? `${pauseMessage}. Last cause: ${cause}` : pauseMessage;

// Pause on the second consecutive failure whatever its gaps, because alternating holds are still persistent.
// The flag stays set after a pause, so that a cancelled run without a fix pauses again on the next tick.
export function nextStep(heldOnce, { status }) {
  if (status === 'ok') return { action: heldOnce ? 'clear' : 'quiet', heldOnce: false };
  return { action: heldOnce ? 'pause' : 'seen', heldOnce: true };
}

// Query each active status separately, because an unfiltered run list keeps only the newest 500 rows.
// A paused run is the standing alert, so later ticks skip instead of stacking pauses.
export const activeQueries = (name) =>
  ['running', 'waiting', 'paused'].map((status) => ({ workflow: name, status, limit: 2 }));
export const busyRuns = (lists, runId) => lists.some((runs) => runs.some((other) => other.id !== runId));
