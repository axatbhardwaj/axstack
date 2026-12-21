import { runSync, syncBinding } from '../context-sync-runtime.mjs';
import { workflowBinding } from '../role-binding.mjs';
import { classify, nextStep, otherActive, version, wakeBrief, workflow } from '../context-sync.mjs';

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

export default T3.workflow(workflow, {
  version, payload: T3.Tick, returns: Schema.Json, triggers: [every('5 minutes')], resumeAfter: [],
}, (_tick, { id: runId }) => Effect.gen(function* () {
  const active = yield* step('read-active-runs', { returns: Schema.Boolean }, Effect.gen(function* () {
    return otherActive(yield* T3.runs({ workflow }), runId);
  }));
  if (active) return { decision: 'skipped' };

  const observation = yield* readStep('sync', async () => {
    const binding = await syncBinding(base);
    if (!binding) return { status: 'hold', revision: null, gaps: [unbound] };
    return classify(await runSync(binding));
  });
  const next = yield* step('record-state', { returns: Schema.Json }, store.transaction(Effect.gen(function* () {
    const entry = holdState();
    const stored = yield* entry.get;
    const prior = Option.isSome(stored) ? stored.value : null;
    const decided = nextStep(prior, observation);
    // Record before waking, so that a failed wake pauses once instead of every five minutes.
    if (JSON.stringify(decided.state) !== JSON.stringify(prior)) yield* entry.set(decided.state);
    return decided;
  })));
  if (next.action !== 'wake') {
    const decision = observation.status === 'ok' ? 'ok' : next.action === 'pending' ? 'pending-hold' : 'known-hold';
    return { decision, revision: observation.revision };
  }

  const { project, seat } = yield* readStep('resolve-owner', async () => {
    const binding = await syncBinding(base);
    if (!binding) throw new Hold(unbound);
    const resolved = await workflowBinding(base, binding, 'axstack-owner');
    if (!resolved) throw new Hold('context sync owner binding could not be resolved');
    return { project: binding.project, seat: resolved };
  });
  const report = yield* agent.try('report-hold', {
    project, ...seat, title: 'Context sync hold', timeout: '30 minutes', brief: wakeBrief(runId, observation),
  });
  yield* readStep('verify-report', async () => {
    if (report.outcome !== 'done' || report.value?.trim() !== 'AXSTACK-REPORTED') {
      throw new Hold('context sync owner did not return AXSTACK-REPORTED');
    }
    return true;
  });
  return { decision: 'reported', revision: observation.revision, threadId: report.thread?.threadId ?? null };
}));
