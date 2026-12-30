// Adapted from Axstack 12.0.0, skills/axstack/scripts/quota-rebalance.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Plan only. The caller owns t3_thread_configure and decides when to record a batch.
import { LABS, leads } from './quota-pace.mjs';
import { BLOCKED, measuredPool, pick, rebalanceLab } from './quota-pick.mjs';

function skipReason(t) {
  if (t.settled !== false || t.archived !== false || t.snoozed !== false
    || t.parentThreadId !== null || t.relationshipToParent !== null
    || t.threadId.startsWith('thread:delegated-task:')) return 'inactive-or-subagent';
  if (!['idle', 'completed'].includes(t.status) || t.activeRunId !== null || t.blockedOnThreadWait !== false
    || t.pendingRequestCount !== 0 || !Array.isArray(t.pendingBackgroundTasks) || t.pendingBackgroundTasks.length) return 'busy';
  if (t.pinned !== false || (t.pinnedModel !== undefined && t.pinnedModel !== false)
    || t.model === 'gpt-6.2-sol') return 'pinned';
  if (typeof t.providerInstanceId !== 'string' || !t.providerInstanceId.trim()) return 'unknown-current-lab';
  // Ordinary manual chats also use Driver: titles. Only a caller can establish ownership.
  if (typeof t.title !== 'string' || !['axstack-driver', 'axstack-owner'].includes(t.role)
    || /^\s*(?:Worker|Reviewer|Researcher|Subagent|Needs you):/i.test(t.title)) return 'unrelated';
  return null;
}

export function planRebalance({ threads, pools, settings, catalogs, now, lastSwitched = {},
  cooldownMs = 180 * 60_000, threshold = 0.4 }) {
  const switches = [];
  const skipped = [];
  // Check the whole batch before planning: a later row may contradict the first.
  const counts = new Map();
  for (const { threadId } of threads) counts.set(threadId, (counts.get(threadId) ?? 0) + 1);
  for (const t of threads) {
    const { threadId, environmentId, title, model, role, providerInstanceId } = t;
    const skip = (reason) => skipped.push({ threadId, environmentId, title, reason });
    const reason = counts.get(threadId) > 1 ? 'duplicate-thread' : skipReason(t);
    if (reason) { skip(reason); continue; }
    const driver = settings ? settings.providerInstances?.[providerInstanceId]?.driver : providerInstanceId;
    const current = rebalanceLab(driver, model);
    if (!current) { skip('unknown-current-lab'); continue; }
    if (LABS.every((lab) => pools[lab]?.state === 'unknown')) { skip('all-pools-unknown'); continue; }
    const pool = pools[current];
    const emergency = BLOCKED.has(pool?.state) && pool?.historicalBlock !== true;
    if (!emergency && !measuredPool(pool)) {
      skip('unknown-current-pool');
      continue;
    }
    if (!emergency && now - Date.parse(lastSwitched[threadId]) < cooldownMs) { skip('cooldown'); continue; }
    // Apply the scaled lead first, so that a preferred pool below threshold cannot hide a valid move.
    const challengers = emergency ? pools : Object.fromEntries(Object.entries(pools).filter(([, other]) =>
      measuredPool(other) && leads(other.quotaPressure, pool.quotaPressure, threshold)));
    const select = (available) => pick({ role, pools: available, settings, catalogs, rebalance: emergency ? 'emergency' : 'normal' });
    const choice = select(challengers);
    if (!('lab' in choice)) {
      // Consult the full ranking only to explain a skipped move.
      const ranked = emergency ? choice : select(pools);
      if (!('lab' in ranked)) skip('no-eligible-target');
      else skip(ranked.lab === current ? 'same-lab' : 'insufficient-pressure');
      continue;
    }
    const { lab, target, modelSelection } = choice;
    if (lab === current) { skip('same-lab'); continue; }
    switches.push({ threadId, environmentId, title, role, reason: emergency ? 'emergency-pool-blocked' : 'pressure-gap',
      from: { lab: current, model }, to: { lab, target, modelSelection } });
  }
  return { switches, skipped };
}
