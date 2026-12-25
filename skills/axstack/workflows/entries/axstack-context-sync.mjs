import { runSync, syncBinding } from '../context-sync-runtime.mjs';
import { activeQueries, busyRuns, classify, nextStep, pauseDetail, summarize, version, workflow } from '../context-sync.mjs';

const { every, step, store } = T3;
const base = decodeURIComponent(new URL('../', import.meta.url).pathname).replace(/\/$/, '');
class Hold extends Error {}

// Use a new key for the Boolean flag, because the earlier string value would fail this schema.
const heldOnce = () => store.entry(workflow + ':held-once', Schema.Boolean);

export default T3.workflow(workflow, {
  version, payload: T3.Tick, returns: Schema.Json, triggers: [every('5 minutes')], resumeAfter: [],
}, (_tick, { id: runId }) => Effect.gen(function* () {
  // A failed query fails this step, so that no sync runs without a complete active check.
  const busy = yield* step('read-active-runs', { returns: Schema.Boolean }, Effect.gen(function* () {
    const lists = [];
    for (const query of activeQueries(workflow)) lists.push(yield* T3.runs(query));
    return busyRuns(lists, runId);
  }));
  if (busy) return yield* T3.skip('an earlier context sync run is active');

  // One step runs the CLI and raises the hold, so that resuming a paused run syncs again.
  // It returns only the summary, because gap text and paths must stay out of the run journal.
  return yield* step('sync', { returns: Schema.Json }, Effect.gen(function* () {
    const summary = yield* Effect.tryPromise({
      try: async () => {
        const binding = await syncBinding(base);
        if (!binding) throw new Hold('private binding is missing, invalid, or changed');
        return summarize(classify(await runSync(binding)));
      },
      catch: (error) => error instanceof Hold ? error : new Hold('context sync evidence is unavailable'),
    });
    const action = yield* store.transaction(Effect.gen(function* () {
      const entry = heldOnce();
      const stored = yield* entry.get;
      const prior = Option.isSome(stored) && stored.value === true;
      const next = nextStep(prior, summary);
      if (next.heldOnce !== prior) yield* entry.set(next.heldOnce);
      return next.action;
    }));
    if (action === 'pause') return yield* Effect.fail(new Hold(pauseDetail(summary)));
    return summary;
  }));
}));
