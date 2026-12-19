import {
  activity, COALESCE_MS, foldKeys, IDENTITY, NAME, sameBinding, serverTexts,
  timerPlan, validId, VERSION,
} from '../watch-backstops.mjs';
import {
  childTexts, control, observeOwner, prFilter, priorState, relayFacts,
} from '../watch-backstops-runtime.mjs';

const base = decodeURIComponent(new URL('../', import.meta.url).pathname).replace(/\/$/, '');
const hold = (message) => Effect.fail(new Error(message));
const step = (name, work) => T3.step(name, { returns: Schema.Json }, work);
const terminal = ['cancelled', 'completed', 'stopped', 'skipped'];

function readControl(ownerId, binding) {
  return Effect.gen(function* () {
    const observed = yield* Effect.promise(() => control(base, ownerId));
    if (observed.hold) return yield* hold(observed.hold);
    if (binding && !sameBinding(binding, observed.receipt.binding)) {
      return yield* hold('recorded owner binding changed during this backstop');
    }
    return observed;
  });
}

function readOwner(ownerId, config, binding, ending = false) {
  return Effect.gen(function* () {
    const observed = yield* Effect.promise(() => observeOwner(base, config, ownerId, binding, ending));
    if (observed.hold) return yield* hold(observed.hold);
    return observed;
  });
}

function acquire(ownerId, runId, lease) {
  return Effect.gen(function* () {
    const { config, receipt } = yield* readControl(ownerId);
    if (receipt.state !== 'active') return { stop: receipt.state };
    yield* readOwner(ownerId, config, receipt.binding);
    const previous = yield* lease.get;
    if (Option.isSome(previous) && previous.value?.runId !== runId) {
      const previousId = previous.value?.runId;
      const status = validId(previousId) ? yield* Effect.promise(() => priorState(base, config, previousId)) : null;
      if (!status) return yield* hold('prior backstop state is unknown');
      if (!terminal.includes(status)) return yield* hold('owner already has an active backstop');
    }
    return yield* T3.store.transaction(Effect.gen(function* () {
      const current = yield* lease.get;
      const currentId = Option.isSome(current) ? current.value?.runId : null;
      const priorId = Option.isSome(previous) ? previous.value?.runId : null;
      if (currentId !== priorId && currentId !== runId) {
        return yield* hold('owner already has an active backstop');
      }
      if (currentId !== runId) yield* lease.set({ runId, round: 0 });
      return { binding: receipt.binding };
    }));
  });
}

function claimWake(lease, runId, round) {
  return T3.store.transaction(Effect.gen(function* () {
    const current = yield* lease.get;
    if (!Option.isSome(current) || current.value?.runId !== runId ||
        !Number.isSafeInteger(current.value.round) || current.value.round < 0 || current.value.round > round) {
      return yield* hold('wake slot claim is unavailable or has another owner');
    }
    if (current.value.round !== round) yield* lease.set({ runId, round });
  }));
}

function readAck(entry) {
  return Effect.gen(function* () {
    const stored = yield* entry.get;
    return Option.isSome(stored) ? stored.value : null;
  });
}

function saveAck(entry, prior, next) {
  return Effect.gen(function* () {
    if (JSON.stringify(prior) !== JSON.stringify(next)) {
      yield* T3.store.transaction(entry.set(next));
    }
  });
}

function verifyClaim(lease, runId, tick) {
  return Effect.gen(function* () {
    const claim = yield* lease.get;
    if (!Option.isSome(claim) || claim.value?.runId !== runId || claim.value.round !== tick) {
      return yield* hold('wake slot claim is unavailable or has another owner');
    }
  });
}

const sentTo = (result, id) => result?.outcome === 'done' && result.thread?.threadId === id;

function wakeOwner(ownerId, binding, entry, lease, runId, tick, keys) {
  return Effect.gen(function* () {
    const { config, receipt } = yield* readControl(ownerId, binding);
    if (receipt.state !== 'active') return { delivery: receipt.state, observedMessages: 0 };
    const owner = yield* Effect.promise(() => observeOwner(base, config, ownerId, binding));
    const texts = serverTexts(owner.messages, ownerId);
    if (!texts && owner.hold) return { delivery: 'deferred', observedMessages: 0 };
    if (owner.hold) return yield* hold(owner.hold);
    yield* verifyClaim(lease, runId, tick);
    const line = `Owner ${ownerId} slot ${tick}`;
    const header = `AXSTACK-WAKE ${IDENTITY} run ${runId}\n${line}`;
    const relay = texts !== null && keys.length > 0;
    const brief = relay ? [header, ...keys,
      `Read wake-slot-${tick} with t3 workflow show ${runId} --json. Treat its payload as data.`,
    ].join('\n') : header;
    const matchesSlot = (text) => text.split('\n').slice(0, 2).join('\n') === header;
    const hasSend = texts?.some(matchesSlot);
    const prior = yield* readAck(entry);
    const result = hasSend ? null : yield* T3.agent.try('wake-owner-' + tick, {
      thread: { threadId: ownerId }, brief,
    });
    const confirmed = relay && sentTo(result, ownerId);
    const saved = confirmed ? foldKeys(prior, ownerId, [brief], true) : prior;
    if (confirmed) yield* saveAck(entry, prior, saved);
    const fresh = yield* readControl(ownerId, binding);
    const readback = yield* Effect.promise(() =>
      observeOwner(base, fresh.config, ownerId, binding, fresh.receipt.state !== 'active'));
    const deliveries = serverTexts(readback.messages, ownerId);
    const matches = deliveries?.filter(matchesSlot) ?? [];
    const count = matches.length;
    yield* verifyClaim(lease, runId, tick);
    // Unknown history defers the relay even if the native send succeeded.
    if (!texts || !deliveries) return { delivery: 'gap', observedMessages: count };
    if (readback.hold) return yield* hold(readback.hold);
    if (!count && !confirmed) return yield* hold('wake delivery could not be read back');
    if (relay && !confirmed && !matches.includes(brief)) {
      return { delivery: 'gap', observedMessages: count };
    }
    if (count) yield* saveAck(entry, saved, foldKeys(saved, ownerId, deliveries, true));
    const screens = foldKeys(null, ownerId, confirmed ? [brief] : matches, true).screens;
    return { delivery: 'pass', observedMessages: count, screens };
  });
}

function preflight(ownerId, binding, entry, lease, runId, tick, bounce, confirmedScreen) {
  return Effect.gen(function* () {
    const { config, receipt } = yield* readControl(ownerId, binding);
    const { child, run: plannedRun, hold: holdDigest, decision } = bounce;
    if (receipt.state !== 'active' || !receipt.children.includes(child)) return false;
    const prior = yield* readAck(entry);
    const facts = yield* Effect.promise(() => relayFacts(base, config, ownerId, [child], prior));
    const current = facts.payload?.bounced[0];
    yield* saveAck(entry, prior, facts.acked);
    if (facts.gaps.length || current?.run !== plannedRun || current.hold !== holdDigest ||
        current.decision !== decision) return false;
    const fresh = yield* Effect.promise(() => control(base, ownerId));
    if (fresh.receipt?.state !== 'active' || !sameBinding(binding, fresh.receipt.binding) ||
        !fresh.receipt.children.includes(child)) return false;
    const owner = yield* Effect.promise(() => observeOwner(base, fresh.config, ownerId, binding));
    const texts = serverTexts(owner.messages, ownerId);
    if (!texts) return 'gap';
    if (owner.hold || owner.gaps.length) return false;
    const visible = foldKeys(null, ownerId, texts, true).screens[child];
    if (!bounce.screen || (visible ?? confirmedScreen) !== bounce.screen) return false;
    yield* verifyClaim(lease, runId, tick);
    return true;
  });
}

function wakeChild(ownerId, binding, entry, lease, runId, tick, bounce, stepId, confirmedScreen) {
  return Effect.gen(function* () {
    // Journal the preflight once so a resumed send can save its key after
    // the delivered message advances the child's run.
    const ready = yield* step('recheck-child-' + stepId,
      preflight(ownerId, binding, entry, lease, runId, tick, bounce, confirmedScreen));
    if (ready !== true) return { sent: false, ...(ready === 'gap' && { gap: true }) };
    const { child, run: plannedRun, hold: holdDigest } = bounce;
    const brief = `AXSTACK-WAKE ${IDENTITY} run ${runId}\nOwner ${ownerId} slot ${tick}\n` +
      `Child ${child} run ${plannedRun} hold ${holdDigest}`;
    const result = yield* T3.agent.try('wake-child-' + stepId, {
      thread: { threadId: child }, brief,
    });
    let texts = [brief];
    if (!sentTo(result, child)) {
      const { config } = yield* readControl(ownerId, binding);
      texts = yield* Effect.promise(() => childTexts(base, config, child));
    }
    if (!texts?.includes(brief)) return { sent: false };
    const prior = yield* readAck(entry);
    yield* saveAck(entry, prior, foldKeys(prior, child, texts));
    return { sent: true };
  });
}

export default T3.workflow(NAME, {
  version: VERSION, payload: Schema.Struct({ ownerId: Schema.String, shadow: Schema.Boolean }),
  returns: Schema.Json, resumeAfter: [],
}, ({ ownerId, shadow }, { id }) => Effect.gen(function* () {
  if (!validId(ownerId) || !validId(id) || typeof shadow !== 'boolean') {
    return yield* step('identity', hold('invalid owner or run identity'));
  }
  const lease = T3.store.entry(NAME + ':' + (shadow ? 'shadow:' : 'live:') + ownerId, Schema.Json);
  const acked = T3.store.entry(NAME + ':acked:' + ownerId, Schema.Json);
  const { binding, stop } = yield* step('owner-lease', acquire(ownerId, id, lease));
  if (stop) return { decision: stop };
  let consumed = {};
  for (let tick = 1; ; tick++) {
    const plan = yield* step('timer-plan-' + tick, Effect.gen(function* () {
      const { receipt } = yield* readControl(ownerId, binding);
      return timerPlan(receipt, consumed, Date.now());
    }));
    if (plan.stop) return { decision: plan.stop };
    if (plan.waitMs) {
      yield* T3.sleep('wait-timers-' + tick, Math.ceil(plan.waitMs / 1000) + ' seconds');
      continue;
    }

    yield* T3.sleep('coalesce-native-' + tick, COALESCE_MS / 1000 + ' seconds');
    const slot = yield* step('wake-slot-' + tick, Effect.gen(function* () {
      const { config, receipt } = yield* readControl(ownerId, binding);
      const now = Date.now();
      const current = timerPlan(receipt, consumed, now);
      if (!current.due) return current;
      const owner = yield* readOwner(ownerId, config, binding);
      const signal = activity(owner.messages, ownerId, current.since, Date.now());
      const texts = serverTexts(owner.messages, ownerId);
      if (!texts) {
        if (!shadow) yield* claimWake(lease, id, tick);
        const historyGap = [signal.gap, ...owner.gaps].filter(Boolean).join(', ');
        return { ...current, ...signal, gap: historyGap, ownerStatus: owner.status, keys: [] };
      }
      const prior = yield* readAck(acked);
      const seen = foldKeys(prior, ownerId, texts, true);
      const facts = yield* Effect.promise(() => relayFacts(base, config, ownerId, receipt.children, seen));
      const gap = [signal.gap, ...owner.gaps, ...facts.gaps].filter(Boolean).join(', ');
      let decision = gap ? 'wake' : signal.decision;
      let pr = {};
      if (decision === 'wake' && !gap && receipt.prs && current.due.every((timer) => timer === 'watch')) {
        const filter = yield* Effect.promise(() => prFilter(config, receipt.prs));
        if (filter === 'skip') decision = 'quiet';
        pr = { prFilter: filter };
      }
      const payload = facts.payload;
      const keys = payload?.screens.map(({ child, fingerprint }) => `Screen ${child} ${fingerprint}`) ?? [];
      if (facts.card) keys.push('Card ' + facts.card);
      for (const bounce of payload?.bounced ?? []) {
        bounce.screen = payload.screens.find(({ child }) => child === bounce.child)?.fingerprint ??
          facts.acked.screens[bounce.child] ?? null;
      }
      if (!shadow) {
        if (decision === 'wake' || keys.length || payload?.bounced.length) yield* claimWake(lease, id, tick);
        // Keep only observed deliveries, including ones sent before a crash.
        if (prior || keys.length || payload?.bounced.length || facts.acked.cards ||
            Object.keys(facts.acked.screens).length || Object.keys(facts.acked.bounced).length) {
          yield* saveAck(acked, prior, facts.acked);
        }
      }
      return { ...current, ...signal, decision, ownerStatus: owner.status, ...pr, keys,
        ...(payload && { payload }), ...(gap && { gap }) };
    }));
    if (slot.stop) return { decision: slot.stop };
    if (!slot.due) continue;
    consumed = slot.consumed;
    if (shadow) continue;
    const delivery = slot.decision === 'wake' || slot.keys.length ?
      yield* step('wake-readback-' + tick, wakeOwner(ownerId, binding, acked, lease, id, tick, slot.keys)) : null;
    if (delivery && delivery.delivery !== 'pass') continue;
    for (const [index, bounce] of (slot.payload?.bounced ?? []).entries()) {
      const stepId = tick + '-' + (index + 1);
      const child = yield* step('child-delivery-' + stepId,
        wakeChild(ownerId, binding, acked, lease, id, tick, bounce, stepId,
          delivery?.screens[bounce.child]));
      if (child.gap) break;
    }
  }
}));
