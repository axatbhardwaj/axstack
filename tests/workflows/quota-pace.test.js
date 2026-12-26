import { expect, test } from 'bun:test';
import {
  inBand, leads, normalizeWindow, paceAccount, pacePool, pacePools, poolBasis, rank,
} from '../../skills/axstack/scripts/quota-pace.js';
import { account, failed, iso, liveIo, NOW, scoped, session, uncorroborated, weekly } from './quota-fixtures.js';

const one = (windows, extra) => paceAccount(account('a', 'claudeAgent', windows, extra), NOW);

test('remnant-guarded quotaPressure: timed uses 16.8h floor, untimed uses remaining / 50, no headroom alias', () => {
  const timed = one([weekly(20)]); // 80% remaining, 84h -> 1.60x
  expect(timed.quotaPressure).toBeCloseTo(1.6);
  expect(timed.timed).toBe(true);
  expect(timed).not.toHaveProperty('headroom');

  const untimed = one([weekly(20, null)]); // 80% remaining -> 1.60x
  expect(untimed.quotaPressure).toBeCloseTo(1.6);
  expect(untimed.timed).toBe(false);
  expect(one([weekly(10, null)]).quotaPressure).toBeCloseTo(1.8);
  expect(one([weekly(50, null)]).quotaPressure).toBeCloseTo(1.0);
  expect(one([weekly(80, null)]).quotaPressure).toBeCloseTo(0.4);
  expect(one([weekly(92, null)]).quotaPressure).toBeCloseTo(0.16);

  const past = weekly(10);
  past.resetsAt = iso(NOW - 1000);
  const far = weekly(10);
  far.resetsAt = iso(NOW + 8 * 86400000);
  expect(one([past]).quotaPressure).toBeCloseTo(1.8);
  expect(one([past]).timed).toBe(false);
  expect(one([far]).quotaPressure).toBeCloseTo(1.8);
  expect(one([far]).timed).toBe(false);
  expect(one([weekly(10, 1)]).timed).toBe(true);
});

for (const bad of [-1, 101, Number.NaN, '20']) {
  test(`malformed usedPercent ${bad} makes the account unavailable`, () => {
    expect(one([weekly(bad)]).unavailable).toBe(true);
  });
}

test('5h session is isolated from weekly quotaPressure and remaining, governing only throttle and viability', () => {
  for (const sessionRem of [94, 75, 11, 10]) {
    const a = account('g', 'antigravity', [weekly(29, 27, 'gemini_weekly'), session(100 - sessionRem)]);
    const paced = paceAccount(a, NOW);
    expect(paced.quotaPressure).toBeCloseTo(71 * 1.68 / 27, 4);
    expect(paced.remaining).toBeCloseTo(71);
    expect(paced.sessionRemaining).toBeCloseTo(sessionRem);
    expect(paced.viable).toBe(true);
    const pool = pacePool('google', [a], { now: NOW });
    expect(pool.state).toBe('ok');
    expect(pool.quotaPressure).toBeCloseTo(4.4178, 3);
    expect(pool.remaining).toBeCloseTo(71);
    expect(pool).not.toHaveProperty('headroom');
  }
  const throttled = pacePool('google', [account('g', 'antigravity', [weekly(29, 27, 'gemini_weekly'), session(91)])], { now: NOW });
  expect(throttled.state).toBe('throttled');
  expect(throttled.quotaPressure).toBeCloseTo(4.4178, 3);
  expect(throttled.sessionRemaining).toBeCloseTo(9);

  const nonViable = pacePool('google', [account('g', 'antigravity', [weekly(29, 27, 'gemini_weekly'), session(99.5)])], { now: NOW });
  expect(nonViable.state).toBe('exhausted');
  expect(nonViable.viableAccounts).toBe(0);
  expect(nonViable.quotaPressure).toBeNull();
});

test('spec worked benchmark cases (F = 16.8h) and all six lab symmetry permutations', () => {
  const cases = [
    ['live Google', 68.21, 24.73, 4.63, 'ok'],
    ['live Claude healthy', 89.0, 157.65, 0.95, 'ok'],
    ['equal legacy headroom early', 35, 8, 3.5, 'ok'],
    ['equal legacy headroom mid', 60, 50, 2.02, 'ok'],
    ['late-week surplus', 50, 12, 5.0, 'ok'],
    ['dying remnant 0.5h', 11, 0.5, 1.1, 'ok'],
    ['dying remnant 1h', 11, 1, 1.1, 'ok'],
    ['dying remnant 2h', 11, 2, 1.1, 'ok'],
    ['sub-10% dying remnant', 5, 0.5, 0.5, 'reserve'],
    ['moderate remnant 15%/1h', 15, 1, 1.5, 'ok'],
    ['moderate remnant 20%/2h', 20, 2, 2.0, 'ok'],
    ['exact weekly pace 11%/18.48h', 11, 18.48, 1.0, 'ok'],
    ['exact weekly pace 10%/16.8h', 10, 16.8, 1.0, 'ok'],
    ['anchor 71%/27h', 71, 27, 4.42, 'ok'],
    ['anchor 92%/160h', 92, 160, 0.97, 'ok'],
    ['mid-week ok boundary', 40, 84, 0.8, 'ok'],
    ['mid-week behind owner floor', 30, 84, 0.6, 'behind'],
    ['early-week 50%/117.6h', 50, 117.6, 0.71, 'behind'],
    ['early-week 40%/117.6h', 40, 117.6, 0.57, 'behind'],
    ['early-week 30%/117.6h', 30, 117.6, 0.43, 'behind'],
  ];
  for (const [label, rem, left, expectedPressure, expectedState] of cases) {
    const p = pacePool('claude', [account('a', 'claudeAgent', [weekly(100 - rem, left)])], { now: NOW });
    expect(p.quotaPressure, label).toBeCloseTo(expectedPressure, 2);
    expect(p.state, label).toBe(expectedState);
  }

  // Live Codex two-seat mean: 31% @ 88h and 17% @ 136.86h -> 0.40x, 24.0%, behind.
  const codex = pacePool('openai', [
    account('x1', 'codex', [weekly(69, 88.0, 'primary')]),
    account('x2', 'codex', [weekly(83, 136.86, 'primary')]),
  ], { now: NOW });
  expect(codex.quotaPressure).toBeCloseTo(0.4, 2);
  expect(codex.remaining).toBeCloseTo(24.0, 1);
  expect(codex.state).toBe('behind');

  // Equal legacy headroom contrast: 35%/8h (3.50x) beats 60%/50h (2.02x) outside band.
  const early = pacePool('google', [account('g', 'antigravity', [weekly(65, 8, 'gemini_weekly')])], { now: NOW });
  const mid = pacePool('openai', [account('x', 'codex', [weekly(40, 50, 'primary')])], { now: NOW });
  expect(rank([mid, early])[0].lab).toBe('google');
  expect(inBand(mid.quotaPressure, early.quotaPressure, 0.06)).toBe(false);

  // Genuine late-week surplus 50%/12h (5.00x) beats 71%/27h (4.42x).
  const late = pacePool('claude', [account('c', 'claudeAgent', [weekly(50, 12)])], { now: NOW });
  const anchor = pacePool('google', [account('g', 'antigravity', [weekly(29, 27, 'gemini_weekly')])], { now: NOW });
  expect(rank([anchor, late])[0].lab).toBe('claude');

  // Symmetry permutation across all 6 lab orders: same input wins under every lab name.
  const inputs = [
    { key: 'high', rows: (driver) => [account('a', driver, [weekly(100 - 68.21, 24.73)])] },
    { key: 'mid', rows: (driver) => [account('b', driver, [weekly(11, 157.65)])] },
    { key: 'low', rows: (driver) => [account('c1', driver, [weekly(69, 88.0)]), account('c2', driver, [weekly(83, 136.86)])] },
  ];
  const labs = ['claude', 'openai', 'google'];
  const drivers = { claude: 'claudeAgent', openai: 'codex', google: 'antigravity' };
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const perm of perms) {
    const accounts = perm.flatMap((inputIdx, labIdx) => inputs[inputIdx].rows(drivers[labs[labIdx]]));
    const paced = pacePools(accounts, { now: NOW });
    const highLab = labs[perm.indexOf(0)];
    const midLab = labs[perm.indexOf(1)];
    const lowLab = labs[perm.indexOf(2)];
    expect(paced[highLab].quotaPressure).toBeCloseTo(4.63, 2);
    expect(paced[midLab].quotaPressure).toBeCloseTo(0.95, 2);
    expect(paced[lowLab].quotaPressure).toBeCloseTo(0.4, 2);
    expect(rank(Object.values(paced)).map((p) => p.lab)).toEqual([highLab, midLab, lowLab]);
  }
});

test('viability: any applicable window at 99% or scoped Opus at 100% blocks the account', () => {
  expect(one([weekly(98.9)]).viable).toBe(true);
  expect(one([weekly(99)]).viable).toBe(false);
  expect(one([weekly(10), session(99)]).viable).toBe(false);
  expect(one([weekly(10), scoped('Opus', 100)]).viable).toBe(false);
  expect(one([weekly(10), scoped('Fable', 100)]).viable).toBe(true);
  expect(one([scoped('Fable', 10)]).unavailable).toBe(true);
});

test('live io: Claude 100%+42% paces strictly on viable seat; Codex 20%+16% is ok; Google unknown has null pressure', () => {
  const pools = pacePools(liveIo(), { now: NOW });
  expect(pools.claude).toMatchObject({ state: 'ok', knownAccounts: 2, viableAccounts: 1, degraded: false });
  expect(pools.claude.remaining).toBeCloseTo(58);
  expect(pools.claude.quotaPressure).toBeCloseTo(1.16);
  expect(pools.claude.fable).toMatchObject({ used: 34, autoOk: true, councilOk: true });
  expect(pools.openai).toMatchObject({ state: 'ok', knownAccounts: 2, viableAccounts: 2, degraded: false });
  expect(pools.openai.quotaPressure).toBeCloseTo(1.64);
  expect(pools.openai.remaining).toBeCloseTo(82);
  expect(pools.google).toMatchObject({ state: 'unknown', quotaPressure: null, remaining: null, knownAccounts: 0 });
  for (const pool of Object.values(pools)) expect(pool).not.toHaveProperty('headroom');
});

test('duplicate identities are counted once and never hold', () => {
  const dup = account('other-id', 'claudeAgent', [weekly(0)], { email: 'seat2@example.test' });
  const pool = pacePools([...liveIo(), dup], { now: NOW }).claude;
  expect(pool.knownAccounts).toBe(2);
  expect(pool.duplicates).toBe(1);
});

test('failed probe or failed attempt provenance excludes seat from healthy mean; all failed is unknown or historicalBlock', () => {
  const failedBackfill = {
    ...account('x1', 'codex', [weekly(90, 9, 'primary')]),
    attempt: { at: iso(NOW), ok: false },
  };
  const partial = pacePool('openai', [failedBackfill, account('x2', 'codex', [weekly(16)])], { now: NOW });
  expect(partial).toMatchObject({ state: 'ok', partial: true, degraded: true, degradedAccounts: 1, knownAccounts: 1, stale: false });
  expect(partial.quotaPressure).toBeCloseTo(1.68);
  expect(partial.remaining).toBeCloseTo(84);

  const none = pacePool('openai', [failed('x1', 'codex'), failed('x2', 'codex')], { now: NOW });
  expect(none).toMatchObject({ state: 'unknown', quotaPressure: null, remaining: null, degradedAccounts: 2, degraded: true, stale: false });

  // All failed with non-blocking cached reading -> unknown, stale: true, degraded: true, quotaPressure: null.
  const cachedNonBlocking = {
    ...account('x1', 'codex', [weekly(20)]),
    attempt: { at: iso(NOW), ok: false },
  };
  const allNonBlocking = pacePool('openai', [cachedNonBlocking], { now: NOW, readingClock: true });
  expect(allNonBlocking).toMatchObject({
    state: 'unknown', knownAccounts: 0, viableAccounts: 0, degradedAccounts: 1,
    stale: true, degraded: true, quotaPressure: null, remaining: null, oldestCheckedAt: null,
  });
  expect(allNonBlocking.historicalBlock).toBeUndefined();

  // All failed with unexpired historical blocking state -> preserved with historicalBlock: true.
  for (const [label, windows, expectedState] of [
    ['exhausted', [weekly(100, 10)], 'exhausted'],
    ['throttled', [weekly(20, 84), session(95, 2)], 'throttled'],
    ['reserve', [weekly(95, 10)], 'reserve'],
  ]) {
    const cached = {
      ...account('x1', 'codex', windows),
      usageLimits: {
        ...account('x1', 'codex', windows).usageLimits,
        checkedAt: iso(NOW - 300_000),
      },
      attempt: { at: iso(NOW), ok: false },
    };
    const pool = pacePool('openai', [cached], { now: NOW, readingClock: true });
    expect(pool, label).toMatchObject({
      state: expectedState, knownAccounts: 0, viableAccounts: 0, degradedAccounts: 1,
      stale: true, degraded: true, quotaPressure: null, oldestCheckedAt: null, historicalBlock: true,
    });
  }

  // Once the blocking window has reset (resetsAt <= now), historical block expires to unknown.
  const resetWindows = [weekly(95, 10)];
  resetWindows[0].resetsAt = iso(NOW - 1);
  const expired = {
    ...account('x1', 'codex', resetWindows),
    usageLimits: {
      ...account('x1', 'codex', resetWindows).usageLimits,
      checkedAt: iso(NOW - 300_000),
    },
    attempt: { at: iso(NOW), ok: false },
  };
  const afterReset = pacePool('openai', [expired], { now: NOW, readingClock: true });
  expect(afterReset).toMatchObject({ state: 'unknown', stale: true, degraded: true, quotaPressure: null, oldestCheckedAt: null });
  expect(afterReset.historicalBlock).toBeUndefined();
});

test('poolBasis respects driver-specific fresh TTL (90s hub vs 390s native Google)', () => {
  const google240s = {
    ...account('g', 'antigravity', [weekly(30, 84, 'gemini_weekly')]),
    usageLimits: {
      checkedAt: iso(NOW - 240_000),
      windows: [weekly(30, 84, 'gemini_weekly')],
    },
    attempt: { at: iso(NOW), ok: true },
  };
  const hub240s = {
    ...account('x', 'codex', [weekly(30, 84, 'primary')]),
    usageLimits: {
      checkedAt: iso(NOW - 240_000),
      windows: [weekly(30, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
    attempt: { at: iso(NOW), ok: true },
  };
  expect(poolBasis('google', [google240s], { now: NOW }).healthy).toHaveLength(1);
  expect(poolBasis('openai', [hub240s], { now: NOW }).healthy).toHaveLength(0);
});

for (const [name, windows, state] of [
  ['all seats blocked', [[weekly(99.5)], [weekly(100)]], 'exhausted'],
  ['5h nearly spent', [[weekly(10), session(95)]], 'throttled'],
  ['low remaining behind pace', [[weekly(95)]], 'reserve'],
  ['low remaining near reset is still reserve (< 10%)', [[weekly(95, 1)]], 'reserve'],
  ['behind pace (< 0.80x)', [[weekly(70)]], 'behind'],
  ['on pace (>= 0.80x)', [[weekly(50)]], 'ok'],
]) {
  test(`pool state: ${name} -> ${state}`, () => {
    const accounts = windows.map((w, i) => account(`a${i}`, 'claudeAgent', w));
    expect(pacePool('claude', accounts, { now: NOW }).state).toBe(state);
  });
}

test('manual hold exhausts until it expires; stale reading never supplies numeric pressure', () => {
  const accounts = [account('a', 'codex', [weekly(20)])];
  expect(pacePool('openai', accounts, { now: NOW, holdUntil: iso(NOW + 60000) }).state).toBe('exhausted');
  expect(pacePool('openai', accounts, { now: NOW, holdUntil: iso(NOW - 1) }).state).toBe('ok');
  const stale = pacePool('openai', [{ ...accounts[0], stale: true }], { now: NOW });
  expect(stale).toMatchObject({ state: 'unknown', quotaPressure: null, stale: true, degraded: true });
});

for (const [used, auto, council] of [[69, true, true], [70, false, true], [94, false, true], [95, false, false]]) {
  test(`Fable gate at ${used}% of its cap with half the week elapsed`, () => {
    const pool = pacePool('claude', [account('a', 'claudeAgent', [weekly(10), scoped('Fable', used)])], { now: NOW });
    expect(pool.fable).toMatchObject({ used, autoOk: auto, councilOk: council });
  });
}

test('Fable gate caps at 80% late in the week and needs 20% weekly remaining (unaffected by 5h > 10%)', () => {
  const late = pacePool('claude', [account('a', 'claudeAgent', [weekly(10), scoped('Fable', 79, 1)])], { now: NOW });
  expect(late.fable.autoOk).toBe(true);
  const capped = pacePool('claude', [account('a', 'claudeAgent', [weekly(10), scoped('Fable', 80, 1)])], { now: NOW });
  expect(capped.fable.autoOk).toBe(false);
  const low = pacePool('claude', [account('a', 'claudeAgent', [weekly(85, 1), scoped('Fable', 5)])], { now: NOW });
  expect(low.fable.autoOk).toBe(false);
  // 5h at 15% remaining no longer lowers weekly remaining (90%), so Fable autoOk stays open.
  const lowSession = pacePool('claude', [account('a', 'claudeAgent', [weekly(10), session(85), scoped('Fable', 5)])], { now: NOW });
  expect(lowSession.fable.autoOk).toBe(true);
  const none = pacePool('claude', [account('a', 'claudeAgent', [weekly(10)])], { now: NOW });
  expect(none.fable).toMatchObject({ used: null, autoOk: false, councilOk: true });
});

test('scaled comparative gates leads() and inBand() match spec table at 0.30x, 0.60x, 1.00x and 4.50x', () => {
  for (const [ref, bandEdge, ownerEdge, rebEdge] of [
    [0.3, 0.24, 0.5, 0.7],
    [0.6, 0.54, 0.8, 1.0],
    [1.0, 0.94, 1.2, 1.4],
    [4.5, 4.23, 5.4, 6.3],
  ]) {
    expect(inBand(bandEdge, ref, 0.06)).toBe(true);
    expect(inBand(bandEdge - 0.001, ref, 0.06)).toBe(false);
    expect(leads(ownerEdge, ref, 0.2)).toBe(true);
    expect(leads(ownerEdge - 0.001, ref, 0.2)).toBe(false);
    expect(leads(rebEdge, ref, 0.4)).toBe(true);
    expect(leads(rebEdge - 0.001, ref, 0.4)).toBe(false);
  }
});

const p = (lab, quotaPressure, remaining) => ({ lab, quotaPressure, remaining });
test('rank prefers quotaPressure; within 0.06x scaled band larger weight x remaining wins; measured beats unknown', () => {
  expect(rank([p('google', 1.2, 90), p('openai', 1.4, 10)]).map((x) => x.lab)).toEqual(['openai', 'google']);
  expect(rank([p('openai', 1.24, 90), p('claude', 1.2, 50)]).map((x) => x.lab)).toEqual(['claude', 'openai']);
  expect(rank([p('google', null, null), p('openai', 0.4, 20)]).map((x) => x.lab)).toEqual(['openai', 'google']);
});

test('rank is transitive: only the band within 0.06x of top quotaPressure competes on weight x remaining', () => {
  const three = [p('google', 1.2, 95), p('openai', 1.24, 80), p('claude', 1.28, 25)];
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    expect(rank(order.map((i) => three[i])).map((x) => x.lab)).toEqual(['openai', 'claude', 'google']);
  }
  expect(rank(three, 'claude')[0].lab).toBe('claude');
  expect(rank([p('google', 1.1, 50), p('openai', 1.1, 50)], 'openai')[0].lab).toBe('openai');
  expect(rank([p('google', 1.1, 50), p('openai', 1.1, 50)]).map((x) => x.lab))
    .toEqual(rank([p('openai', 1.1, 50), p('google', 1.1, 50)]).map((x) => x.lab));
});

for (const [name, windows] of [['null', [weekly(20), null]], ['string', [weekly(20), 'seven_day']],
  ['array', [weekly(20), []]], ['only null', [null]]]) {
  test(`a ${name} window degrades the account instead of crashing`, () => {
    expect(one(windows).unavailable).toBe(true);
    const pool = pacePool('claude', [account('a', 'claudeAgent', windows), account('b', 'claudeAgent', [weekly(10)])], { now: NOW });
    expect(pool).toMatchObject({ knownAccounts: 1, degradedAccounts: 1, degraded: true });
  });
}

test('a hub seat with no 5h window needs verified weekly-only corroboration', () => {
  for (const driver of ['claudeAgent', 'codex']) {
    expect(paceAccount(uncorroborated('a', driver, [weekly(20)]), NOW).unavailable).toBe(true);
    expect(paceAccount(account('a', driver, [weekly(20)]), NOW).unavailable).toBeUndefined();
    const wrong = account('a', driver, [weekly(20)]);
    wrong.usageLimits.notApplicable = { session: 'plan says weekly' };
    expect(paceAccount(wrong, NOW).unavailable).toBe(true);
  }
  const swapped = account('a', 'codex', [weekly(20)]);
  swapped.usageLimits.notApplicable = { session: 'verified Claude weekly-only response' };
  expect(paceAccount(swapped, NOW).unavailable).toBe(true);
  expect(paceAccount(uncorroborated('a', 'claudeAgent', [weekly(20), session(10)]), NOW).unavailable).toBeUndefined();
  expect(paceAccount(uncorroborated('g', 'antigravity', [weekly(20)]), NOW).unavailable).toBeUndefined();
  const pool = pacePool('claude', [uncorroborated('a', 'claudeAgent', [weekly(0)]), account('b', 'claudeAgent', [weekly(40)])], { now: NOW });
  expect(pool).toMatchObject({ knownAccounts: 1, viableAccounts: 1, degradedAccounts: 1, degraded: true });
  expect(pool.quotaPressure).toBeCloseTo(1.2);
});

test('duplicate identities keep the first reading', () => {
  const first = account('a', 'codex', [weekly(10)], { workspaceId: 'w' });
  const second = account('b', 'codex', [weekly(90)], { workspaceId: 'w' });
  expect(pacePool('openai', [first, second], { now: NOW }).remaining).toBeCloseTo(90);
  expect(pacePool('openai', [second, first], { now: NOW }).remaining).toBeCloseTo(10);
});

test('normalized windows keep only fixed id and label tokens', () => {
  const raw = { id: 'seven_day_fable_5_2', kind: 'weekly', label: 'Weekly · secret-label', usedPercent: 5,
    resetsAt: iso(NOW + 1000), windowDurationMins: 10080, token: 'tok' };
  expect(normalizeWindow(raw)).toEqual({ id: 'seven_day_fable', kind: 'weekly', label: 'seven_day_fable', usedPercent: 5,
    resetsAt: iso(NOW + 1000), windowDurationMins: 10080 });
  expect(normalizeWindow({ ...raw, id: 'seven_day_secret', label: 'x' }).id).toBe('seven_day_other');
  expect(normalizeWindow({ ...raw, id: 'seven_day_opus', label: 'x' }).id).toBe('seven_day_opus');
  expect(normalizeWindow({ ...raw, id: 'upstream-secret', kind: 'weekly' })).toMatchObject({ id: 'weekly', label: 'weekly' });
  expect(normalizeWindow({ ...raw, id: 'x', kind: 'upstream-kind' })).toMatchObject({ id: 'other', kind: 'other' });
  for (const id of ['five_hour', 'seven_day', 'primary', 'secondary', 'gemini_weekly', 'gemini_5h']) {
    expect(normalizeWindow({ ...raw, id }).id).toBe(id);
  }
  expect(normalizeWindow({ ...raw, resetsAt: 'secret' }).resetsAt).toBeUndefined();
  expect(normalizeWindow(null)).toBeNull();
});

test('a malformed scoped Opus window makes the account unavailable rather than viable', () => {
  const { usedPercent, ...noUsage } = scoped('Opus', 0);
  expect(usedPercent).toBe(0);
  for (const bad of [noUsage, { ...scoped('Opus', 0), usedPercent: null }, { ...scoped('Opus', 0), usedPercent: 101 },
    { ...scoped('Opus', 0), windowDurationMins: 0 }]) {
    expect(one([weekly(10), bad]).unavailable).toBe(true);
  }
  expect(one([weekly(10), scoped('Opus', 50)]).viable).toBe(true);
});

test('previously healthy two-seat pool never becomes reserve when one seat resets and both fail', () => {
  const healthyReset = {
    ...account('x1', 'codex', [weekly(20, 10, 'primary')]),
    usageLimits: {
      checkedAt: iso(NOW - 300_000),
      windows: [{ ...weekly(20, 10, 'primary'), resetsAt: iso(NOW - 1000) }],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
    attempt: { at: iso(NOW), ok: false },
  };
  const lowUnreset = {
    ...account('x2', 'codex', [weekly(95, 10, 'primary')]),
    usageLimits: {
      checkedAt: iso(NOW - 300_000),
      windows: [weekly(95, 10, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
    attempt: { at: iso(NOW), ok: false },
  };
  // Original pool mean was (80% + 5%) / 2 = 42.5% (healthy), so failure must drop to unknown, never reserve.
  const pool = pacePool('openai', [healthyReset, lowUnreset], { now: NOW });
  expect(pool).toMatchObject({ state: 'unknown', stale: true, degraded: true, knownAccounts: 0, degradedAccounts: 2 });
  expect(pool.historicalBlock).toBeUndefined();
});

test('missing resetsAt never preserves historical exhausted, throttled or reserve blocks', () => {
  for (const [label, windows] of [
    ['exhausted without reset', [weekly(100, null)]],
    ['throttled without reset', [weekly(20, 84), session(95, null)]],
    ['reserve without reset', [weekly(95, null)]],
  ]) {
    const cached = {
      ...account('x1', 'codex', windows),
      usageLimits: {
        ...account('x1', 'codex', windows).usageLimits,
        checkedAt: iso(NOW - 300_000),
      },
      attempt: { at: iso(NOW), ok: false },
    };
    const pool = pacePool('openai', [cached], { now: NOW });
    expect(pool, label).toMatchObject({ state: 'unknown', stale: true, degraded: true, knownAccounts: 0, quotaPressure: null });
    expect(pool.historicalBlock, label).toBeUndefined();
  }
});

test('poolBasis requires explicit attempt.ok === true and excludes rows missing attempt provenance', () => {
  const { attempt: _drop, ...unverified } = account('x1', 'codex', [weekly(20)]);
  const basis = poolBasis('openai', [unverified], { now: NOW });
  expect(basis.healthy).toHaveLength(0);
  expect(basis.degraded).toHaveLength(1);
  expect(pacePool('openai', [unverified], { now: NOW })).toMatchObject({
    state: 'unknown', knownAccounts: 0, degradedAccounts: 1, degraded: true,
  });
});

test('expired higher-precedence historical block cascades to unexpired reserve or throttled without breaking healthy mean guard', () => {
  const twoHoursLater = NOW + 2 * 3600_000;
  const failedAt = (id, windows) => ({
    ...account(id, 'codex', windows),
    usageLimits: {
      checkedAt: iso(NOW),
      windows,
    },
    attempt: { at: iso(twoHoursLater), ok: false },
  });

  // 1. 5% weekly (+70h) and 5% 5h (+1h); at +2h (5h reset, weekly still +68h) -> reserve + historicalBlock.
  const throttledThenReserve = pacePool(
    'openai',
    [failedAt('x1', [weekly(95, 70, 'primary'), session(95, 1)])],
    { now: twoHoursLater },
  );
  expect(throttledThenReserve).toMatchObject({
    state: 'reserve', stale: true, degraded: true, knownAccounts: 0, quotaPressure: null, historicalBlock: true,
  });

  // 2. 99.5% 5h (+1h, non-viable) and 5% weekly (+70h); at +2h -> reserve + historicalBlock.
  const exhausted5hThenReserve = pacePool(
    'openai',
    [failedAt('x1', [weekly(95, 70, 'primary'), session(99.5, 1)])],
    { now: twoHoursLater },
  );
  expect(exhausted5hThenReserve).toMatchObject({
    state: 'reserve', stale: true, degraded: true, knownAccounts: 0, quotaPressure: null, historicalBlock: true,
  });

  // 3. 99.5% weekly (+1h, non-viable) and 5% 5h (+4h); at +2h -> throttled + historicalBlock.
  const exhaustedWeeklyThenThrottled = pacePool(
    'openai',
    [failedAt('x1', [weekly(99.5, 1, 'primary'), session(95, 4)])],
    { now: twoHoursLater },
  );
  expect(exhaustedWeeklyThenThrottled).toMatchObject({
    state: 'throttled', stale: true, degraded: true, knownAccounts: 0, quotaPressure: null, historicalBlock: true,
  });

  // 4. Regression guard: 42.5% mean weekly (5% unreset + 80% reset) still yields unknown, NOT reserve.
  const mixed = pacePool(
    'openai',
    [
      {
        ...failedAt('x1', [{ ...weekly(20, 1, 'primary'), resetsAt: iso(NOW + 3600_000) }]),
        usageLimits: {
          checkedAt: iso(NOW),
          windows: [{ ...weekly(20, 1, 'primary'), resetsAt: iso(NOW + 3600_000) }],
          notApplicable: { session: 'verified Codex weekly-only response' },
        },
      },
      {
        ...failedAt('x2', [weekly(95, 70, 'primary')]),
        usageLimits: {
          checkedAt: iso(NOW),
          windows: [weekly(95, 70, 'primary')],
          notApplicable: { session: 'verified Codex weekly-only response' },
        },
      },
    ],
    { now: twoHoursLater },
  );
  expect(mixed).toMatchObject({ state: 'unknown', stale: true, degraded: true, knownAccounts: 0 });
  expect(mixed.historicalBlock).toBeUndefined();
});

test('historicalBlockState honors explicit cohort, preserves all-exhausted seats on null cohort, and refuses mixed epochs without cohort metadata', () => {
  const seatAt = (id, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 70, 'primary')]),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 70, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
    attempt: { at: iso(NOW + 20 * 60_000), ok: false },
  });
  const aHealthyOld = seatAt('a', 10, NOW);
  const bExhaustedNew = seatAt('b', 100, NOW + 10 * 60_000);
  const readAt = NOW + 20 * 60_000;

  // Without cohort metadata (10.2.1 fallback), mixed epochs refuse to fabricate a historical block,
  // even when both seats alone are in reserve (95% and 92% used -> 6.5% mean remaining).
  const noCohortMixed = pacePool('openai', [aHealthyOld, bExhaustedNew], { now: readAt });
  expect(noCohortMixed).toMatchObject({ state: 'unknown', stale: true, degraded: true, knownAccounts: 0 });
  expect(noCohortMixed.historicalBlock).toBeUndefined();

  const mixedReserve = pacePool('openai', [seatAt('r1', 95, NOW), seatAt('r2', 92, NOW + 60_000)], { now: readAt });
  expect(mixedReserve).toMatchObject({ state: 'unknown', stale: true, degraded: true, knownAccounts: 0 });
  expect(mixedReserve.historicalBlock).toBeUndefined();

  // With explicit cohort containing only the later exhausted seat B, preserves exhausted historicalBlock.
  const withCohort = pacePool('openai', [aHealthyOld, bExhaustedNew], { now: readAt, cohort: [bExhaustedNew] });
  expect(withCohort).toMatchObject({
    state: 'exhausted', stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
  });

  // With cohort: null (invalidated/pruned cohort on upgraded cache), individually exhausted remaining seat(s)
  // stay exhausted (removing a sibling cannot fabricate exhaustion), while reserve and mixed-failed sets stay unknown.
  const nullCohort = pacePool('openai', [bExhaustedNew], { now: readAt, cohort: null });
  expect(nullCohort).toMatchObject({
    state: 'exhausted', stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
  });

  const nullCohortReserve = pacePool('openai', [seatAt('r', 95, NOW + 10 * 60_000)], { now: readAt, cohort: null });
  expect(nullCohortReserve).toMatchObject({ state: 'unknown', stale: true, degraded: true, knownAccounts: 0 });
  expect(nullCohortReserve.historicalBlock).toBeUndefined();

  const nullCohortWithWindowless = pacePool('openai', [bExhaustedNew, failed('c', 'codex')], { now: readAt, cohort: null });
  expect(nullCohortWithWindowless).toMatchObject({ state: 'unknown', stale: true, degraded: true, knownAccounts: 0 });
  expect(nullCohortWithWindowless.historicalBlock).toBeUndefined();

  // Multi-timestamp cohort containing both A (95% at T-10s) and B (10% at T-2s) evaluates both -> unknown.
  const aLow = seatAt('a', 95, NOW - 10_000);
  const bHigh = seatAt('b', 10, NOW - 2_000);
  const multiCohort = pacePool('openai', [aLow, bHigh], { now: readAt, cohort: [aLow, bHigh] });
  expect(multiCohort).toMatchObject({ state: 'unknown', stale: true, degraded: true, knownAccounts: 0 });
  expect(multiCohort.historicalBlock).toBeUndefined();
});
