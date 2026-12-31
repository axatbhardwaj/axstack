// Use the policy and pacing code from this checkout, including its model IDs.
import { pacePools } from '../../runtime/allocation/quota-pace.mjs';
import assert from 'node:assert/strict';
import { dispatch, parseArgs } from '../../runtime/allocation/dispatch.mjs';
import { rebalanceLab, planCouncil, ROLES } from '../../runtime/allocation/quota-pick.mjs';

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
function add(name, role, healthy, { mode, security = false, tier = 'standard', authorLabs, accounts,
  flags = [], invalid = false, expanded = false } = {}) {
  const pools = pacePools(accounts ?? labs.map(lab => account(lab, healthy.includes(lab) ? 30 : 99.5)), { now });
  const args = ['--role', role, ...flags];
  if (mode) args.push('--mode', mode);
  if (security) args.push('--security');
  for (const lab of authorLabs ?? []) args.push('--author-lab', lab);
  const scope = ['--role', 'axstack-' + role, ...args.slice(2)];
  // Scout security is a CLI tier override only. Dispatch panels reject it.
  if (role === 'scout' && security) scope.splice(scope.indexOf('--security'), 1);
  if (expanded) args.push('--allow-expanded-models');
  cases.push({ name, args, tier, quota: { action: 'status', now: iso(now), source: 'fixture', pools },
    scope, invalid, allowed: [] });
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
  const read = async () => ({ g: { pools } });
  const { code, result } = await dispatch(f, { read });
  c.action = result.action;
  assert.equal(code, result.action === 'pick' ? 0 : 2);
  if (f.role === 'axstack-council') {
    // No single binding exists for this role. Both panel outcomes are tested.
    assert.equal(result.action, c.name === 'council' ? 'pick' : 'held');
    if (!code) assert.equal(result.proposals.length + result.judges.length, 6);
    c.panelOnly = true;
  } else if (f.role === 'axstack-scout') {
    // Even an incomplete panel can have eligible individual proposal seats.
    const plan = planCouncil({ role: f.role, pools, tokens: Number(f['--tokens']) });
    c.allowed = plan.seats.filter(s => s.kind === 'proposal' && s.seat).map(s => s.seat.modelSelection);
    assert.equal(code === 0, c.allowed.length === 3);
  } else {
    let choice = result;
    while (choice.action === 'pick') {
      assert.ok(c.allowed.length < labs.length, c.name);
      c.allowed.push(choice.modelSelection);
      pools[choice.lab] = { ...pools[choice.lab], state: 'exhausted' };
      choice = (await dispatch(f, { read })).result;
    }
    assert.equal(choice.action, 'held');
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
