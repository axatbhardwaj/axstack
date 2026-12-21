import { ownerReadback, runSync, syncBinding } from '../context-sync-runtime.mjs';
import { workflowBinding } from '../role-binding.mjs';
import {
  acknowledge, activity, agentTimeout, classify, marker, nextStep, seatMatches, summarize, version, wakeBrief, workflow,
} from '../context-sync.mjs';

const { agent, every, step, store } = T3;
const base = decodeURIComponent(new URL('../', import.meta.url).pathname).replace(/\/$/, '');
const unbound = 'private binding is missing, invalid, or changed';
class Hold extends Error {}

const readStep = (name, work) => step(name, { returns: Schema.Json }, Effect.tryPromise({
  try: work,
  catch: (error) => error instanceof Hold ? error : new Error('context sync evidence is unavailable'),
}));

// Keep the key across versions, so that an upgrade does not repeat a known hold.
const holdState = () => store.entry(workflow + ':hold-state', Schema.Json);
const update = (name, change) => step(name, { returns: Schema.Json }, store.transaction(Effect.gen(function* () {
  const entry = holdState();
  const stored = yield* entry.get;
  const prior = Option.isSome(stored) ? stored.value : null;
  const { result, state } = change(prior);
  if (JSON.stringify(state) !== JSON.stringify(prior)) yield* entry.set(state);
  return result;
})));

export default T3.workflow(workflow, {
  version, payload: T3.Tick, returns: Schema.Json, triggers: [every('5 minutes')], resumeAfter: [],
}, (_tick, { id: runId }) => Effect.gen(function* () {
  const others = yield* step('read-active-runs', { returns: Schema.String }, Effect.gen(function* () {
    return activity(yield* T3.runs({ workflow }), runId);
  }));
  if (others === 'running') return { decision: 'skipped' };

  // Return only the summary, because gap text and paths must stay out of the run journal.
  const summary = yield* readStep('sync', async () => {
    const binding = await syncBinding(base);
    return summarize(binding ? classify(await runSync(binding)) : { status: 'hold', revision: null, gaps: [unbound] });
  });
  const action = yield* update('record-state', (prior) => {
    const next = nextStep(prior, summary, others === 'busy');
    return { result: next.action, state: next.state };
  });
  const { revision } = summary;
  if (action !== 'wake') {
    const decisions = { clear: 'ok', pending: 'pending-hold', deferred: 'wake-deferred' };
    return { decision: decisions[action] ?? (summary.status === 'ok' ? 'ok' : 'known-hold'), revision };
  }

  // A failed wake leaves `reported` unset and completes, so that the next tick retries.
  const brief = wakeBrief(runId, summary.gapCount);
  if (!brief) return { decision: 'wake-failed', reason: 'invalid run ID', revision };
  const owner = yield* readStep('resolve-owner', async () => {
    const binding = await syncBinding(base);
    const seat = binding && await workflowBinding(base, binding, 'axstack-owner');
    return seat ? { project: binding.project, seat } : { failed: binding ? 'owner seat unavailable' : unbound };
  });
  if (owner.failed) return { decision: 'wake-failed', reason: owner.failed, revision };
  const report = yield* agent.try('report-hold', {
    project: owner.project, ...owner.seat, title: 'Context sync hold', timeout: agentTimeout, brief,
  });
  const threadId = report.thread?.threadId ?? null;
  // Pause on any mismatch or unknown, because a full-access thread must run the bound seat.
  yield* readStep('verify-owner-binding', async () => {
    if (!threadId) return false;
    const binding = await syncBinding(base);
    if (!binding || !seatMatches(owner.seat, await ownerReadback(base, binding, threadId))) {
      throw new Hold('context sync owner binding mismatched or unreadable');
    }
    return true;
  });
  if (report.outcome !== 'done' || report.value?.trim() !== marker) {
    return { decision: 'wake-failed', reason: 'owner did not return ' + marker, revision, threadId };
  }
  yield* update('record-report', (prior) => ({ result: true, state: acknowledge(prior, summary.key) }));
  return { decision: 'reported', revision, threadId };
}));
