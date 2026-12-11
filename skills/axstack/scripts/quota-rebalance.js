// Plan only. The caller owns t3_thread_configure and decides when to record a batch.
import { LAB_OF } from './quota-pace.js';
import { BLOCKED, pick } from './quota-pick.js';

const busy = ['running', 'starting', 'preparing', 'queued'];

function skipReason(t) {
  if (t.settled || t.archived || t.parentThreadId != null) return 'inactive-or-subagent';
  if (t.activeRunId != null || busy.includes(t.status)) return 'busy';
  if (t.pinnedModel === true || t.model === 'gpt-6.2-sol') return 'pinned';
  return null;
}

function currentLab({ providerInstanceId, model }, settings) {
  const driver = settings?.providerInstances?.[providerInstanceId]?.driver ?? providerInstanceId;
  if (Object.hasOwn(LAB_OF, driver)) return LAB_OF[driver];
  if (/^claude-/i.test(model)) return 'claude';
  if (/^gpt-/i.test(model)) return 'openai';
  if (/^(gemini-|neon)/i.test(model)) return 'google';
  return null;
}

export function planRebalance({ threads, pools, settings, catalogs, now, lastSwitched = {},
  cooldownMs = 180 * 60_000, threshold = 20 }) {
  const switches = [];
  const skipped = [];
  for (const t of threads) {
    const { threadId, environmentId, title, model } = t;
    const skip = (reason) => skipped.push({ threadId, environmentId, title, reason });
    const reason = skipReason(t);
    if (reason) { skip(reason); continue; }
    const role = t.role === 'axstack-driver' || /^Driver:/i.test(title) ? 'axstack-driver' : 'axstack-owner';
    const current = currentLab(t, settings);
    const pool = pools[current];
    const emergency = BLOCKED.has(pool?.state);
    // No incumbent here: the rebalance threshold replaces the saved default's 10-point hysteresis.
    const choice = pick({ role, pools, settings, catalogs, rebalance: emergency ? 'emergency' : 'normal' });
    if (choice.action === 'held' && choice.excluded.some((x) => x.reason === 'pool unknown')) {
      skip('all-pools-unknown');
      continue;
    }
    if (!current) { skip('unknown-current-lab'); continue; }
    if (!emergency && now - Date.parse(lastSwitched[threadId]) < cooldownMs) { skip('cooldown'); continue; }
    if (!('lab' in choice)) { skip('no-eligible-target'); continue; }
    const { lab, target, modelSelection } = choice;
    if (lab === current) { skip('same-lab'); continue; }
    if (!emergency && !(pools[lab].headroom >= (pool?.headroom ?? 0) + threshold)) {
      skip('insufficient-headroom');
      continue;
    }
    switches.push({ threadId, environmentId, title, role, reason: emergency ? 'emergency-pool-blocked' : 'headroom-gap',
      from: { lab: current, model }, to: { lab, target, modelSelection } });
  }
  return { switches, skipped };
}
