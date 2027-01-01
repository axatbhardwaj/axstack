// Use the policy and pacing code from this checkout, including its model IDs.
import { pacePools, pacePoolViews, rank } from '../../runtime/allocation/quota-pace.mjs';
import assert from 'node:assert/strict';
import { dispatch, parseArgs } from '../../runtime/allocation/dispatch.mjs';
import { COUNCIL_PHASES, modelSpec, rebalanceLab, ROLES } from '../../runtime/allocation/quota-pick.mjs';

const now = Date.parse('2026-01-01T05:00:00Z');
const iso = t => new Date(t).toISOString();
const drivers = { claude: 'claudeAgent', openai: 'codex', google: 'antigravity' };
const labs = Object.keys(drivers);
function account(lab, used, hours = 50, sessionUsed = 10, id = lab) {
  const resetsAt = iso(now + hours * 3600e3);
  return {
    id, driver: drivers[lab], attempt: { ok: true },
    usageLimits: {
      checkedAt: iso(now - 5000),
      windows: [
        { id: 'weekly', kind: 'weekly', usedPercent: used, windowDurationMins: 10080, resetsAt },
        { id: 'session', kind: 'session', usedPercent: sessionUsed, windowDurationMins: 300, resetsAt },
        ...(lab === 'claude' ? [{ id: 'seven_day_fable', kind: 'weekly',
          usedPercent: used > 90 ? 50 : 30, windowDurationMins: 10080, resetsAt }] : []),
      ],
    },
  };
}

const cases = [];
function add(name, role, healthy, { mode, security = false, tier = 'standard', authorLabs, accounts,
  flags = [], invalid = false, expanded = false, expected } = {}) {
  const rows = accounts ?? labs.map(lab => account(lab, healthy.includes(lab) ? 30 : 99.5));
  const pools = {};
  const workPools = {};
  for (const lab of labs) {
    const { pool, workPool } = pacePoolViews(lab, rows.filter(row => row.driver === drivers[lab]), { now });
    pools[lab] = pool;
    workPools[lab] = workPool;
  }
  const args = ['--role', role, ...flags];
  if (mode) args.push('--mode', mode);
  if (security) args.push('--security');
  for (const lab of authorLabs ?? []) args.push('--author-lab', lab);
  const scope = ['--role', 'axstack-' + role, ...args.slice(2)];
  // Scout security is a CLI tier override only. Dispatch panels reject it.
  if (role === 'scout' && security) scope.splice(scope.indexOf('--security'), 1);
  if (expanded) args.push('--allow-expanded-models');
  cases.push({ name, args, tier, quota: { action: 'status', now: iso(now), source: 'fixture', pools,
    ...(labs.some(lab => workPools[lab] !== pools[lab]) ? { workPools } : {}) },
    scope, invalid, expected, allowed: [] });
}

// Dispatch returns one binding. Remove only that winner and replay until held.
// Reusing the request preserves writer exclusions and the original preference.
async function compare(c) {
  if (c.invalid) {
    assert.throws(() => parseArgs(c.scope), Error, c.name);
    return;
  }
  const f = parseArgs(c.scope);
  const pools = { ...c.quota.pools };
  const workPools = c.quota.workPools ? { ...c.quota.workPools } : pools;
  const read = async () => ({ g: { pools, ...(c.quota.workPools ? { workPools } : {}) } });
  const { code, result } = await dispatch(f, { read });
  c.action = result.action;
  assert.equal(code, result.action === 'pick' ? 0 : 2);
  if (c.expected !== undefined) assert.equal(result.lab ?? null, c.expected, c.name);
  if (f.role === 'axstack-council') {
    // No single binding exists for this role. Both panel outcomes are tested.
    assert.equal(result.action, ['council', 'council-reserve'].includes(c.name) ? 'pick' : 'held');
    if (!code) assert.equal(result.proposals.length + result.judges.length, 6);
    c.panelOnly = true;
  } else if (f.role === 'axstack-scout') {
    // Even an incomplete panel can have eligible individual proposal seats.
    const { effort, seats } = COUNCIL_PHASES.scout;
    if (Number(f['--tokens']) <= 80000) {
      const eligible = Object.values(seats).map(modelSpec)
        .filter(spec => !result.excluded.some(row => row.lab === spec.lab && row.model === spec.model));
      c.allowed = rank(eligible.map(spec => workPools[spec.lab])).map(({ lab }) => {
        const { provider, model, option } = modelSpec(seats[lab]);
        return { provider, model, options: { [option]: effort } };
      });
    }
    assert.equal(code === 0, c.allowed.length === 3);
    if (c.name === 'scout-reserve') assert.equal(c.allowed.length, 2);
  } else {
    // Removing a winner can unlock a reserve reviewer or the owner's floor
    // fallback in a *new* decision. Compare only the original eligibility tier.
    const tier = lab => {
      const pool = workPools[lab];
      if (f.role === 'axstack-reviewer') return Math.min(pool.remaining, pool.sessionRemaining ?? 100) <= 10 + 1e-9;
      return f.role === 'axstack-owner' && pool.quotaPressure < 0.6 - 1e-9;
    };
    const firstTier = result.action === 'pick' && tier(result.lab);
    let choice = result;
    while (choice.action === 'pick') {
      if (tier(choice.lab) !== firstTier) break;
      assert.ok(c.allowed.length < labs.length, c.name);
      c.allowed.push(choice.modelSelection);
      pools[choice.lab] = { ...pools[choice.lab], state: 'exhausted' };
      workPools[choice.lab] = { ...workPools[choice.lab], state: 'exhausted' };
      choice = (await dispatch(f, { read })).result;
    }
  }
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
add('owner-floor-fallback', 'owner', [], { accounts: [account('openai', 85, 100)], expected: 'openai' });
const ownerBelowFloor = account('openai', 78, 84); // 22% weekly remaining at 0.44x.
const ownerAboveFloor = account('google', 68, 84); // 32% weekly remaining at 0.64x.
add('owner-pin-below-floor-with-alternative', 'owner', [], {
  accounts: [ownerBelowFloor, ownerAboveFloor, account('claude', 96, 84)],
  flags: ['--lab', 'openai'], expected: null,
});
add('owner-pin-below-floor-without-alternative', 'owner', [], {
  accounts: [ownerBelowFloor, account('google', 72, 84)],
  flags: ['--lab', 'openai'], expected: 'openai',
});
add('owner-pin-above-floor', 'owner', [], {
  accounts: [ownerBelowFloor, ownerAboveFloor, account('claude', 70)],
  flags: ['--lab', 'google'], expanded: true, expected: 'google',
});
const reserve = account('google', 92.41); // A weekly reserve is identical in both views.
const strongerReserve = account('google', 30, 50, 92.41);
const healthyOpus = account('claude', 70, 100);
const healthyAstra = account('openai', 30);
const outsideOpenAI = { authorLabs: ['openai'] };
add('review-essential-weekly', 'reviewer', [], { ...outsideOpenAI, accounts: [reserve], expected: 'google' });
add('review-essential-session', 'reviewer', [], { ...outsideOpenAI, accounts: [strongerReserve], expected: 'google' });
add('review-healthy-before-reserve', 'reviewer', [], {
  ...outsideOpenAI, accounts: [strongerReserve, healthyOpus], expected: 'claude',
});
add('review-pin-cannot-promote-reserve', 'reviewer', [], {
  ...outsideOpenAI, accounts: [strongerReserve, healthyOpus], flags: ['--lab', 'google'], expected: null,
});
add('review-optional-second-held', 'reviewer', [], {
  ...outsideOpenAI, accounts: [reserve], flags: ['--exclude', 'claude', '--lab', 'google'], expected: null,
});
add('review-peer-required-second', 'reviewer', [], {
  ...outsideOpenAI, accounts: [reserve], flags: ['--exclude', 'claude', '--lab', 'google', '--purpose', 'peer'], expected: 'google',
});
add('council-reserve', 'council', [], { accounts: [reserve, healthyOpus, healthyAstra] });
add('scout-reserve', 'scout', [], {
  accounts: [reserve, healthyOpus, healthyAstra], flags: ['--tokens', '80000'],
});
for (const low of [0, 1]) {
  const accounts = [account('openai', 100 - low), account('openai', 86, 50, 10, 'another')];
  add(`driver-mixed-${low}-and-14`, 'driver', [], { accounts, expected: low ? null : 'openai' });
}
add('review-release-required-second', 'reviewer', [], {
  ...outsideOpenAI, accounts: [reserve], flags: ['--exclude', 'claude', '--lab', 'google', '--purpose', 'release'], expected: 'google',
});

for (const lab of labs) {
  for (const security of [false, true]) {
    for (const role of ['owner', 'driver', 'author', 'reviewer', 'scout', 'verifier', 'sweeper']) {
      const modes = role === 'verifier' ? ['browser', 'device', 'video'] : [undefined];
      const tiers = role === 'author' ? ['standard', 'frontier', 'light'] : ['standard'];
      for (const mode of modes) for (const tier of tiers) {
        const authorLabs = role === 'reviewer' ? [labs.find(k => k !== lab)] : undefined;
        add([role, lab, security, mode, tier].join('-'), role, [lab], { mode, security, tier, authorLabs,
          flags: role === 'scout' ? ['--tokens', '80000'] : [] });
      }
    }
  }
}
for (const id of ROLES) {
  const role = id.slice('axstack-'.length);
  const flags = role === 'scout' ? ['--tokens', '80000'] : role === 'reviewer' ? ['--author-lab', 'openai'] : [];
  add(role, role, labs, { flags });
  add(role + '-blocked', role, [], { flags });
  if (role !== 'council') add(role + '-unknown', role, [], { flags, accounts: [] });
  for (const lab of labs) {
    add(role + '-pin-' + lab, role, labs, { flags: [...flags, '--lab', lab],
      invalid: ['scout', 'council'].includes(role) || (role === 'verifier' && lab !== 'claude')
        || (role === 'reviewer' && lab === 'openai') });
  }
  add(role + '-exclude', role, labs, { flags: [...flags, '--exclude', 'google'], invalid: role !== 'reviewer' });
}
for (const role of ['driver', 'author']) {
  for (const purpose of ['performance', 'investigation']) {
    add(role + '-' + purpose, role, labs, { flags: ['--purpose', purpose] });
    add(role + '-' + purpose + '-pin', role, labs, { flags: ['--purpose', purpose, '--lab', 'openai'] });
  }
}
for (const [role, flags] of [
  ['author', '--purpose complex'], ['author', '--purpose complex --lab openai --security'],
  ['reviewer', '--purpose peer'], ['reviewer', '--exclude claude'],
  ['reviewer', '--author-lab gpt-6.2-sol --exclude gemini-4-neon'],
  ['reviewer', '--author-lab claude --author-lab google --exclude openai'],
  ['reviewer', '--author-lab google --exclude claude --lab openai'],
  ['verifier', '--mode video --lab openai'], ['sweeper', '--purpose maintenance --tokens 80000'],
  ['sweeper', '--purpose maintenance --tokens 80001'], ['scout', '--tokens 80001'],
]) add(role + ' ' + flags, role, labs, { flags: flags.split(' '), expanded: true });
for (const [role, flags] of [
  ['driver', '--lab google --lab openai'], ['driver', '--purpose performance --purpose investigation'],
  ['sweeper', '--purpose maintenance --tokens 80001 --tokens 1'],
  ['owner', '--purpose performance'], ['driver', '--purpose peer'], ['driver', '--lab codex'],
  ['author', '--purpose planning'], ['author', '--purpose complex --lab google'],
  ['reviewer', '--author-lab codex'], ['reviewer', '--purpose peer --exclude google --lab google'],
  ['scout', '--tokens -1'], ['verifier', '--mode video --lab claude'],
  ['sweeper', '--purpose maintenance'], ['sweeper', '--purpose maintenance --tokens 2 --lab google'],
]) add(role + ' ' + flags, role, labs, { flags: flags.split(' '), invalid: true });
add('sweep-fallback', 'sweeper', ['claude', 'openai']);
add('sweep-match', 'sweeper', ['claude', 'openai'], { flags: ['--lab', 'claude'] });
add('sweep-behind', 'sweeper', [], { accounts: labs.map(lab => account(lab, 70, 100)) });
add('sweep-mixed', 'sweeper', [], { accounts: [account('google', 70, 100), account('openai', 30)] });
// With neutral cards Claude's larger share breaks the tie even though
// Google has slightly higher pressure. Check both the pick and the tail.
for (const used of [99.5, 30]) {
  add('driver-share-openai-used-' + used, 'driver', [], {
    accounts: [account('claude', 32), account('openai', used), account('google', 30)],
  });
}
add('driver-inside-scaled-band', 'driver', [], { accounts: [account('openai', 34), account('google', 30)] });
add('driver-outside-band', 'driver', [], { accounts: [account('openai', 50), account('google', 30)] });
add('driver-pin-blocked', 'driver', ['google'], { flags: ['--lab', 'openai'] });
add('complex-blocked', 'author', ['google'], { flags: ['--purpose', 'complex'] });
for (const c of cases) await compare(c);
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
