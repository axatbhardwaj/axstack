import { runSync, syncBinding } from '../context-sync-runtime.mjs';
import { activity, classify, nextStep, pauseMessage, summarize, version, workflow } from '../context-sync.mjs';

const { every, step, store } = T3;
const base = decodeURIComponent(new URL('../', import.meta.url).pathname).replace(/\/$/, '');
class Hold extends Error {}

// Keep the key across versions, so that an upgrade does not forget a seen hold.
const seenHold = () => store.entry(workflow + ':seen-hold', Schema.NullOr(Schema.String));

export default T3.workflow(workflow, {
  version, payload: T3.Tick, returns: Schema.Json, triggers: [every('5 minutes')], resumeAfter: [],
}, (_tick, { id: runId }) => Effect.gen(function* () {
  const busy = yield* step('read-active-runs', { returns: Schema.Boolean }, Effect.gen(function* () {
    return activity(yield* T3.runs({ workflow }), runId);
  }));
  if (busy) return { decision: 'skipped' };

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
      const entry = seenHold();
      const stored = yield* entry.get;
      const prior = Option.isSome(stored) ? stored.value : null;
      const next = nextStep(prior, summary);
      if (next.seen !== prior) yield* entry.set(next.seen);
      return next.action;
    }));
    if (action === 'pause') return yield* Effect.fail(new Hold(pauseMessage));
    const decision = summary.status === 'ok' ? 'ok' : 'seen';
    return { decision, revision: summary.revision, key: summary.key, gapCount: summary.gapCount };
  }));
}));
