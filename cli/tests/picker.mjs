// Use the policy and pacing code from this checkout, including its model IDs.
import { pacePools } from '../../runtime/allocation/quota-pace.mjs';
import { rebalanceLab, pick, COUNCIL_PHASES, bindPinned } from '../../runtime/allocation/quota-pick.mjs';

const now = Date.parse('2026-01-01T05:00:00Z');
const iso = t => new Date(t).toISOString();
const drivers = { claude: 'claudeAgent', openai: 'codex', google: 'antigravity' };
const labs = Object.keys(drivers);
function account(lab, used, hours = 50) {
  const resetsAt = iso(now + hours * 3600e3);
  return {
    id: lab, driver: drivers[lab], attempt: { ok: true },
    usageLimits: {
      checkedAt: iso(now - 5000),
      windows: [
        { id: 'weekly', kind: 'weekly', usedPercent: used, windowDurationMins: 10080, resetsAt },
        { id: 'session', kind: 'session', usedPercent: 10, windowDurationMins: 300, resetsAt },
        ...(lab === 'claude' ? [{ id: 'seven_day_fable', kind: 'weekly',
          usedPercent: used > 90 ? 50 : 30, windowDurationMins: 10080, resetsAt }] : []),
      ],
    },
  };
}

const cases = [];
function add(name, role, healthy, { mode, security = false, tier = 'standard', authorLabs, accounts } = {}) {
  const pools = pacePools(accounts ?? labs.map(lab => account(lab, healthy.includes(lab) ? 30 : 99.5)), { now });
  const options = { role: 'axstack-' + role, mode, security, authorLabs, pools };
  const args = ['--role', role];
  if (mode) args.push('--mode', mode);
  if (security) args.push('--security');
  if (authorLabs) args.push('--exclude-lab', ...authorLabs);
  const allowed = [];
  if (role === 'scout') {
    // Compare individual proposal seats, since dispatch requires a complete panel.
    const { seats, effort } = COUNCIL_PHASES.scout;
    for (const lab of healthy) {
      const bound = bindPinned({ key: seats[lab], effort, scope: 'proposal:scout', pools });
      if (bound.action !== 'pick') throw Error(name);
      allowed.push(bound.modelSelection);
    }
  } else {
    const result = pick(options);
    if (healthy.length === 1) {
      if (result.action === 'pick') allowed.push(result.modelSelection);
    } else {
      // Isolate each lab so the picker can tell us which choices are legal.
      for (const lab of healthy) {
        const isolated = Object.fromEntries(labs.map(k => [k, k === lab ? pools[k] : { state: 'exhausted' }]));
        const binding = pick({ ...options, pools: isolated });
        if (binding.action === 'pick') allowed.push(binding.modelSelection);
      }
      if ((result.action === 'pick') !== Boolean(allowed.length)) throw Error(name);
    }
  }
  cases.push({ name, args, tier, quota: { action: 'status', now: iso(now), source: 'fixture', pools }, allowed });
}

// The original nine combinations of pins, exclusions, exhaustion and the owner floor.
for (const mode of ['browser', 'device', 'video']) add('all-' + mode, 'verifier', labs, { mode });
add('no-claude-browser', 'verifier', ['openai', 'google'], { mode: 'browser' });
add('no-openai-video', 'verifier', ['claude', 'google'], { mode: 'video' });
add('no-claude-driver', 'driver', ['openai', 'google']);
add('openai-sweeper', 'sweeper', ['openai']);
add('reviewer-no-exclusion', 'reviewer', labs);
add('owner-floor', 'owner', labs, {
  accounts: [account('claude', 90, 150), account('openai', 30, 30), account('google', 90, 150)],
});

for (const lab of labs) {
  for (const security of [false, true]) {
    for (const role of ['owner', 'driver', 'author', 'reviewer', 'scout', 'verifier', 'sweeper']) {
      const modes = role === 'verifier' ? ['browser', 'device', 'video'] : [undefined];
      const tiers = role === 'author' ? ['standard', 'frontier', 'light'] : ['standard'];
      for (const mode of modes) for (const tier of tiers) {
        const authorLabs = role === 'reviewer' ? [labs.find(k => k !== lab)] : undefined;
        add([role, lab, security, mode, tier].join('-'), role, [lab], { mode, security, tier, authorLabs });
      }
    }
  }
}
const partial = pacePools([
  ...labs.map(lab => account(lab, 30)),
  { id: 'unread', driver: drivers.google, attempt: { ok: false } },
], { now });
const pairs = [];
for (const lab of labs) {
  const model = cases.find(c => c.name === `owner-${lab}-false--standard`).allowed[0].model;
  for (const driver of [...Object.values(drivers), 'renamed', null]) {
    pairs.push({ lab, model, driver, expected: rebalanceLab(driver, model) ?? null });
  }
}
console.log(JSON.stringify({ cases, partial, pairs }));
