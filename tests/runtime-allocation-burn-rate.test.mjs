import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { accountKey, mergeCache, readCache, updateCache } from '../runtime/allocation/quota-cache.mjs';
import { gather } from '../runtime/allocation/quota-sources.mjs';

const runtime = process.env.QUOTA_TEST_RUNTIME ?? fileURLToPath(new URL('../runtime/', import.meta.url));
// A fixture clock in the future would make another writer's real lock look stale.
const ms = (minute) => Date.UTC(2025, 0, 1) + minute * 60000;
const iso = (minute) => new Date(ms(minute)).toISOString();
const write = (file, value) => writeFileSync(file, JSON.stringify(value));
const role = ['--role', 'axstack-driver', '--lab', 'openai'];
const pick = ['pick', ...role, '--json'];
const dispatch = [...role, '--json'];
const status = ['status', '--json'];
const hold = ['hold', '--lab', 'google', '--until', iso(900)];
const clear = ['clear-hold', '--lab', 'google'];
const settings = { providerInstances: { codex: { driver: 'codex', enabled: true } } };

function hub(minute, remaining, resets = [600], ids = ['seat-a', 'seat-b'], driver = 'codex') {
  const checkedAt = iso(minute);
  const accounts = resets.map((reset, i) => {
    const weekly = { kind: 'weekly', id: driver === 'codex' ? 'primary' : 'seven_day', windowDurationMins: 10080,
      usedPercent: 100 - remaining, ...(reset === null ? {} : { resetsAt: iso(reset) }) };
    const windows = driver === 'codex' ? [weekly]
      : [{ ...weekly, id: 'seven_day_fable', resetsAt: iso(300), usedPercent: 80 }, weekly];
    const session = driver === 'codex' ? 'verified Codex weekly-only response' : 'verified Claude weekly-only response';
    return { driver, id: ids[i], usageLimits: { checkedAt, windows, notApplicable: { session } } };
  });
  return [{ kind: 'cliproxy', checkedAt, accounts }];
}

const google = (minute, fraction) => [{ kind: 'antigravity', checkedAt: iso(minute),
  buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: fraction, reset_time: iso(600) }] }];

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'quota-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cachePath = join(dir, 'cache');
  mkdirSync(join(dir, 'userdata'));
  const config = join(dir, 'userdata', 'settings');
  write(config, settings);
  const bytes = () => readFileSync(cachePath, 'utf8');
  const disk = () => JSON.parse(bytes());
  const seed = (data) => write(cachePath, data);
  let index = 0;
  async function run(args, minute, usage, code = 0, preload = '') {
    const script = args[0] === '--role' ? 'dispatch' : 'quota';
    const flags = [...args, '--settings', config, '--cache-file', cachePath];
    if (usage) {
      const file = join(dir, 'usage-' + index++);
      write(file, usage);
      flags.push('--usage-file', file, '--now', iso(minute));
    }
    const init = 'Date.now = () => ' + ms(minute) + ';' + preload;
    const command = ['--import', 'data:text/javascript,' + encodeURIComponent(init),
      join(runtime, 'allocation', script + '.mjs'), ...flags];
    const result = await promisify(execFile)(process.execPath, command, { env: { HOME: dir, TMPDIR: dir } })
      .catch((error) => { if (error.signal) throw error; return error; });
    assert.equal(result.code ?? 0, code, result.stderr || result.stdout);
    assert.doesNotMatch(result.stdout, /seat-|[a-f0-9]{64}/);
    return args.includes('--json') ? JSON.parse(result.stdout) : result.stdout;
  }
  const read = async (minute, usage) => (await gather({ now: ms(minute), cachePath, usage, outlook: true })).pools;
  const pool = async (minute, remaining, ...rest) => (await read(minute, hub(minute, remaining, ...rest))).openai;
  return { cachePath, config, disk, bytes, seed, run, read, pool };
}

function unknown(pool) {
  assert.equal(pool.burnRatePerHour, null);
  assert.equal(pool.projectedExhaustionAt, null);
  assert.equal(pool.runsOutBeforeReset, null);
}

test('weekly reset uses the earliest common unscoped window, even when exhausted', async (t) => {
  const { run } = fixture(t);
  for (const [second, expected] of [[600, iso(600)], [617, iso(600)], [659.99, iso(600)], [660, iso(600)],
    [660.01, null], [1740, null], [null, null], [0, null]]) {
    const p = (await run(status, 0, hub(0, 70, [second, 600], undefined, 'claudeAgent'))).pools.claude;
    assert.equal(p.weeklyResetAt, expected);
  }
  const p = (await run(status, 10, hub(10, 0))).pools.openai;
  assert.equal(p.weeklyResetAt, iso(600));
  assert.equal(p.pressureEstimated, null);
  unknown(p);
});

test('one untimed member marks estimated pressure in status JSON and text', async (t) => {
  const { run } = fixture(t);
  const usage = hub(0, 60, [600, null]);
  const p = (await run(status, 0, usage)).pools.openai;
  assert.equal(p.pressureEstimated, true);
  assert.match(await run(['status'], 0, usage), /openai.*estimated.*reset unknown.*burn unknown.*run-out unknown/i);
  unknown(p);
});

for (const reset of [null, -30]) {
  test(`a reset ${reset === null ? 'missing' : 'expired'} from the start leaves a supported projection visible`, async (t) => {
    const { pool, run, disk } = fixture(t);
    const resets = [600, reset];
    await pool(0, 60, resets);
    await pool(40, 52, resets);
    const usage = hub(120, 40, resets);
    for (const args of [status, dispatch]) {
      const result = await run(args, 120, usage);
      const p = result.pools.openai;
      assert.equal(p.burnRatePerHour, 10);
      assert.equal(p.projectedExhaustionAt, iso(360));
      assert.equal(p.pressureEstimated, true);
      assert.equal(p.weeklyResetAt, null);
      assert.equal(p.runsOutBeforeReset, null);
      assert.ok(!('quotaWarnings' in result));
    }
    assert.ok(disk().series.codex.resets.includes(null));
    const text = (await run(['status'], 120, usage)).split('\n').find((line) => line.startsWith('openai'));
    assert.match(text, /estimated.*reset unknown.*burn 10 pt\/h.*before reset unknown/);
    assert.ok(text.includes('run-out ' + iso(360)));
  });
}

test('rate and projection use distinct probe times, not calls, and expose only pool data', async (t) => {
  const { pool, run, disk } = fixture(t);
  unknown(await pool(0, 72));
  for (const minute of [0, 0.5, 1]) unknown((await run(status, minute, hub(0, 72))).pools.openai);
  assert.equal(disk().series.codex.samples.length, 1);
  unknown(await pool(43, 61));
  unknown(await pool(119, 49));
  // 72 to 48 over 2.4 hours = 10 points/hour. 48 lasts 288 more minutes.
  const p = (await run(status, 145, hub(144, 48))).pools.openai;
  assert.equal(p.burnRatePerHour, 10);
  assert.equal(p.projectedExhaustionAt, iso(432));
  assert.equal(p.pressureEstimated, false);
  assert.equal(JSON.stringify(p).match(/burnRatePerHour/g).length, 1);
  assert.doesNotMatch(JSON.stringify(p), /samples|resets|members|accounts":\[/i);
  const series = disk().series.codex;
  assert.deepEqual(Object.keys(series).sort(), ['resets', 'samples', 'set']);
  assert.match(series.set, /^[a-f0-9]{64}$/);
  for (const key of Object.keys(disk().accounts)) assert.ok(!JSON.stringify(series).includes(key));
});

test('flat use and fractional noise give zero, with no exhaustion time', async (t) => {
  const { read, run } = fixture(t);
  for (const [minute, fraction] of [[0, 0.5], [65, 0.49], [120, 0.504]]) {
    await read(minute, [...hub(minute, 40), ...google(minute, fraction)]);
  }
  const usage = [...hub(120, 40), ...google(120, 0.504)];
  const { pools } = await run(status, 120, usage);
  for (const p of [pools.openai, pools.google]) {
    assert.equal(p.burnRatePerHour, 0);
    assert.equal(p.projectedExhaustionAt, null);
    assert.equal(p.runsOutBeforeReset, false);
  }
  assert.match(await run(['status'], 120, usage), /openai.*burn 0 pt\/h.*run-out none/i);
  unknown((await read(127, google(120, 0.504))).google);
  unknown((await read(127, [{ kind: 'antigravity', error: 'unavailable' }])).google);
  assert.equal((await read(130, google(130, 0.5))).google.burnRatePerHour, 0);
});

test('zero burn rules out early exhaustion only if all resets are known', async (t) => {
  for (const [resets, risk] of [[[600, 1740], false], [[600, null], null], [[600, -30], null]]) {
    const { pool, run } = fixture(t);
    await pool(0, 40, resets);
    unknown(await pool(60, 40, resets));
    unknown(await pool(110, 40, resets));
    const result = await run(dispatch, 120, hub(120, 40, resets));
    assert.equal(result.pools.openai.burnRatePerHour, 0);
    assert.equal(result.pools.openai.projectedExhaustionAt, null);
    assert.equal(result.pools.openai.runsOutBeforeReset, risk);
    assert.ok(!('quotaWarnings' in result));
  }
});

test('accumulated rises above two points keep history but make burn unknown', async (t) => {
  const { pool, disk } = fixture(t);
  await pool(0, 50);
  await pool(60, 51);
  assert.equal((await pool(120, 52)).burnRatePerHour, 0);
  unknown(await pool(150, 53));
  assert.equal(disk().series.codex.samples.length, 4);
  assert.equal((await pool(180, 47)).burnRatePerHour, 1);
});

test('status rounds only the displayed rate to three significant digits, even for tiny burns', async (t) => {
  const { read, run } = fixture(t);
  await read(0, [...hub(0, 70), ...google(0, 0.6)]);
  await read(60, [...hub(60, 66), ...google(60, 0.599999)]);
  const usage = [...hub(180, 60), ...google(180, 0.599995)];
  const { pools } = await run(status, 180, usage);
  assert.equal(pools.openai.burnRatePerHour, 10 / 3);
  assert.ok(Math.abs(pools.google.burnRatePerHour - 0.0005 / 3) < 1e-12);
  const text = await run(['status'], 180, usage);
  assert.match(text, /openai.*burn 3\.33 pt\/h/);
  assert.match(text, /google.*burn 0\.000167 pt\/h/);
});

test('compaction keeps valid history across small consecutive rises', async (t) => {
  const { pool, disk } = fixture(t);
  await pool(0, 70);
  await pool(60, 50);
  await pool(62, 52);
  await pool(64, 53);
  assert.deepEqual(disk().series.codex.samples.at(-1), [iso(64), 53]);
  assert.equal((await pool(120, 50)).burnRatePerHour, 10);
});

test('sparse, stale, invalid, held or superseded readings never warn', async (t) => {
  const { pool, run, disk, seed } = fixture(t);
  await pool(0, 80);
  const sparse = await run(dispatch, 120, hub(120, 50));
  unknown(sparse.pools.openai);
  assert.ok(!('quotaWarnings' in sparse));
  unknown(await pool(120, 50));
  assert.equal((await pool(150, 40)).runsOutBeforeReset, true);
  const before = disk();
  for (const [minute, usage, code = 0] of [[152, hub(150, 40), 2], [150, hub(150, 41)], [151, hub(151, -1), 2],
    [151, [{ error: 'hub unavailable' }], 2], [149, hub(149, 40)],
    [150, hub(150, 40, [600], ['seat-b'])], [150, hub(150, 40, [700])]]) {
    const result = await run(dispatch, minute, usage, code);
    unknown(result.pools.openai);
    assert.ok(!('quotaWarnings' in result));
    if (code === 2) {
      assert.equal(result.action, 'held');
      assert.equal(result.delegateArgs, undefined);
    }
  }
  seed({ ...before, holds: { openai: iso(600) } });
  unknown((await run(dispatch, 150, hub(150, 40), 2)).pools.openai);
});

test('reset drift is measured from the first reading and a new window must qualify again', async (t) => {
  const { pool, run } = fixture(t);
  await pool(0, 70, [155]);
  await pool(60, 60, [190]);
  assert.equal((await pool(120, 50, [215])).burnRatePerHour, 10);
  unknown(await pool(130, 48, [216]));
  const usage = hub(220, 95, [900]);
  unknown((await run(status, 220, usage)).pools.openai);
  assert.match(await run(['status'], 220, usage), /openai.*burn unknown.*run-out unknown/i);
  unknown(await pool(300, 90, [900]));
  assert.equal((await pool(340, 85, [900])).burnRatePerHour, 5);
  unknown(await pool(350, 88, [900]));
});

for (const [kind, next] of [['omitted', null], ['expired', 150], ['renewed', 10230]]) {
  test(`one of two accounts crosses its reset, timestamp ${kind}`, async (t) => {
    const { pool, run } = fixture(t);
    await pool(0, 70, [150, 600]);
    await pool(60, 60, [150, 600]);
    assert.equal((await pool(120, 50, [150, 600])).burnRatePerHour, 10);
    const resets = [next, 600];
    const usage = hub(150, 49, resets);
    unknown((await run(status, 150, usage)).pools.openai);
    assert.match(await run(['status'], 150, usage), /openai.*burn unknown.*run-out unknown.*before reset unknown/);
    unknown(await pool(210, 45, resets));
    assert.equal((await pool(270, 39, resets)).burnRatePerHour, 5);
  });
}

test('keep first known resets through gaps and restart on drift from a late first reset', async (t) => {
  const { pool } = fixture(t);
  await pool(0, 70, [null, 700]);
  await pool(60, 60, [600, null]);
  const gap = await pool(120, 50, [null, 700]);
  assert.equal(gap.burnRatePerHour, 10);
  assert.equal(gap.runsOutBeforeReset, null);
  assert.equal((await pool(150, 45, [659, 700])).burnRatePerHour, 10);
  unknown(await pool(180, 40, [661, 700]));
});

for (const second of [617, 1740]) {
  test(`one failed account hides the reset until recovery (${second - 600} minutes apart)`, async (t) => {
    const { pool, run } = fixture(t);
    const pair = [600, second];
    const expected = second === 617 ? iso(600) : null;
    assert.equal((await pool(0, 80, pair)).weeklyResetAt, expected);
    await pool(60, 70, pair);
    const failed = hub(120, 60, pair);
    failed[0].accounts[1].usageLimits = { checkedAt: iso(120), windows: [], unavailable: { reason: 'probeFailed' } };
    const p = (await run(status, 120, failed)).pools.openai;
    assert.equal(p.weeklyResetAt, null);
    assert.equal(p.pressureEstimated, false);
    unknown(p);
    assert.match(await run(['status'], 120, failed), /openai.*reset unknown.*before reset unknown/);
    const recovered = await pool(150, 55, pair);
    assert.equal(recovered.weeklyResetAt, expected);
    assert.equal(recovered.runsOutBeforeReset, true);
  });
}

for (const [reset, flat, risk] of [[300, false, null], [420, false, true], [545, false, true],
  [null, false, null], [-1, false, null], [300, true, false], [null, true, null]]) {
  test(`exhausted account affects renewal but not burn (reset ${reset}, flat ${flat})`, async (t) => {
    const { read, run, disk } = fixture(t);
    // The viable account alone would run out at minute 360 unless usage is flat.
    const usage = (minute) => {
      const snapshot = hub(minute, flat ? 40 : 60 - minute / 6, [600, reset]);
      snapshot[0].accounts[1].usageLimits.windows[0].usedPercent = 100;
      return snapshot;
    };
    await read(0, usage(0));
    await read(60, usage(60));
    const decision = await run(dispatch, 120, usage(120));
    const report = await run(status, 120, usage(120));
    for (const p of [decision.pools.openai, report.pools.openai]) {
      assert.equal(p.remaining, 40);
      assert.equal(p.pressureEstimated, false);
      assert.equal(p.burnRatePerHour, flat ? 0 : 10);
      assert.equal(p.projectedExhaustionAt, flat ? null : iso(360));
      assert.equal(p.runsOutBeforeReset, risk);
      assert.equal(p.weeklyResetAt, reset === 545 ? iso(545) : null);
    }
    assert.deepEqual(disk().series.codex.resets, [iso(600)]);
    if (risk) assert.deepEqual(decision.quotaWarnings, [{ lab: 'openai', reason: 'runs-out-before-reset',
      projectedExhaustionAt: iso(360), weeklyResetAt: report.pools.openai.weeklyResetAt }]);
    else assert.ok(!('quotaWarnings' in decision));
  });
}

for (const [kind, initial] of [['expired', 120], ['omitted', null]]) {
  test(`late renewal after an ${kind} reset cannot turn new usage into zero burn`, async (t) => {
    const { pool, disk } = fixture(t);
    await pool(121, 40, [initial]);
    await pool(185, 42, [10205]);
    unknown(await pool(241, 40, [10205]));
    assert.equal(disk().series.codex.samples[0][0], iso(185));
    assert.equal((await pool(305, 32, [10205])).burnRatePerHour, 5);
  });
}

test('one late renewal after a failed probe cannot supply a pool warning', async (t) => {
  const { read, run } = fixture(t);
  const pair = (minute, first, second, reset) => {
    const usage = hub(minute, first, [reset, 6000]);
    usage[0].accounts[1].usageLimits.windows[0].usedPercent = 100 - second;
    return usage;
  };
  await read(121, pair(121, 98, 80, 120));
  await read(150, [{ error: 'hub unavailable' }]);
  await read(185, pair(185, 99, 70, 10205));
  const result = await run(dispatch, 241, pair(241, 99, 60, 10205));
  unknown(result.pools.openai);
  assert.ok(!('quotaWarnings' in result));
});

test('a late expired timestamp inside the series still identifies a crossed reset', async (t) => {
  const { pool } = fixture(t);
  await pool(0, 60, [null, 600]);
  await pool(60, 55, [null, 600]);
  unknown(await pool(121, 54, [120, 600]));
  unknown(await pool(181, 50, [120, 600]));
  assert.equal((await pool(241, 44, [120, 600])).burnRatePerHour, 5);
});

test('first known window must start at least an hour before the first sample', async (t) => {
  for (const [start, rate] of [[-59.99, null], [-60, 10], [-60.01, 10], [-3000, 10]]) {
    const { read } = fixture(t);
    for (const minute of [0, 60, 120]) {
      const usage = hub(minute, 70 - minute / 6, [minute ? 7200 + start : null]);
      usage[0].accounts[0].usageLimits.windows[0].windowDurationMins = 7200;
      const p = (await read(minute, usage)).openai;
      if (minute === 120) assert.equal(p.burnRatePerHour, rate, 'start ' + start);
    }
  }
});

test('very slow burn beyond year 9999 keeps the rate and warning without a timestamp', async (t) => {
  const { read } = fixture(t);
  await read(0, google(0, 0.6));
  await read(60, google(60, 0.6));
  const p = (await read(120, google(120, 0.59999999))).google;
  assert.ok(p.burnRatePerHour > 0);
  assert.equal(p.runsOutBeforeReset, false);
  assert.equal(p.projectedExhaustionAt, null);
});

test('direct cache merges canonicalize second-precision resets before persisting', (t) => {
  const { cachePath } = fixture(t);
  const [account] = hub(0, 70)[0].accounts;
  account.attempt = { ok: true, at: iso(0) };
  account.usageLimits.windows[0].resetsAt = iso(600).replace('.000Z', 'Z');
  updateCache(cachePath, (cache) => mergeCache(cache, [account], ms(0), {
    refreshed: ['codex'], inventoryUpdate: { codex: account.attempt }, keyOf: accountKey,
  }));
  assert.deepEqual(readCache(cachePath).series?.codex.resets, [iso(600)]);
});

test('older reading with unchanged remaining cannot borrow the newest sample', async (t) => {
  const { pool, read } = fixture(t);
  await pool(0, 70);
  await pool(60, 60);
  assert.equal((await pool(120, 50)).burnRatePerHour, 10);
  const older = (await read(120, hub(119, 50))).openai;
  assert.equal(older.remaining, 50);
  unknown(older);
});

test('a later inventory of the same reading suppresses the reconciled rate', async (t) => {
  const { pool, read, run } = fixture(t);
  await pool(0, 70);
  await pool(60, 60);
  const usage = hub(120, 50);
  assert.equal((await read(121, usage)).openai.burnRatePerHour, 10);
  const p = (await run(dispatch, 120, usage)).pools.openai;
  assert.equal(p.remaining, 50);
  assert.equal(p.degraded, false);
  unknown(p);
});

test('failed members preserve history, swaps, additions and removals start over', async (t) => {
  const { pool, read, disk } = fixture(t);
  const pair = [600, 1740];
  await pool(0, 80, pair);
  await pool(60, 70, pair);
  const before = disk().series;
  const failed = hub(120, 40, pair);
  failed[0].accounts[1].usageLimits = { checkedAt: iso(120), windows: [], unavailable: { reason: 'probeFailed' } };
  unknown((await read(120, failed)).openai);
  assert.deepEqual(disk().series, before);
  assert.equal((await pool(150, 55, [1740, 600], ['seat-b', 'seat-a'])).burnRatePerHour, 10);
  let minute = 150;
  for (const ids of [['seat-a', 'seat-c'], ['seat-a'], ['seat-a', 'seat-b']]) {
    minute += 10;
    unknown(await pool(minute, 54, pair.slice(0, ids.length), ids));
    assert.equal(disk().series.codex.samples.length, 1);
  }
});

test('dispatch warns only before the earliest reset without changing picks or writing', async (t) => {
  let decision;
  for (const [resets, risk] of [[[361], true], [[360], false], [[359], false], [[361, 1501], true],
    [[360, 1500], null], [[359, 1499], null]]) {
    const { pool, run, bytes } = fixture(t);
    await pool(0, 60, resets);
    await pool(37, 54, resets);
    const before = bytes();
    // 20 spent over 2 hours, 40 left: runs out at minute 360.
    const usage = hub(120, 40, resets);
    const result = await run(dispatch, 120, usage);
    const p = result.pools.openai;
    assert.equal(p.runsOutBeforeReset, risk);
    assert.equal(p.projectedExhaustionAt, iso(360));
    assert.equal((await run([...status, '--no-cache'], 120, usage)).pools.openai.burnRatePerHour, 10);
    assert.equal(bytes(), before);
    assert.ok(!('warnings' in result));
    if (risk) assert.deepEqual(result.quotaWarnings, [{ lab: 'openai', reason: 'runs-out-before-reset',
      projectedExhaustionAt: iso(360), weeklyResetAt: resets.length === 1 ? iso(361) : null }]);
    else assert.ok(!('quotaWarnings' in result));
    const { action, target, reason } = result;
    decision ??= { action, target, reason };
    assert.deepEqual({ action, target, reason }, decision);
  }
});

test('exact exhaustion at reset stays safe even with a repeating decimal rate', async (t) => {
  const { pool, run } = fixture(t);
  await pool(0, 40, [246]);
  await pool(60, 32, [246]);
  const result = await run(dispatch, 123, hub(123, 20, [246]));
  assert.equal(result.pools.openai.projectedExhaustionAt, iso(246));
  assert.equal(result.pools.openai.runsOutBeforeReset, false);
  assert.ok(!('quotaWarnings' in result));
});

test('legacy caches and null series preserve picks, holds and exit codes', async (t) => {
  const { seed, disk, run } = fixture(t);
  for (const held of [false, true]) {
    const holds = held ? { openai: iso(900) } : {};
    const old = { version: 1, accounts: {}, holds };
    let expected;
    for (const series of [undefined, null, { codex: null }]) {
      seed({ ...old, series });
      const result = await run(pick, 0, hub(0, 40), held ? 2 : 0);
      assert.equal(result.action, held ? 'held' : 'pick');
      assert.ok(!('burnRatePerHour' in result.pools.openai));
      expected ??= result;
      assert.deepEqual(result, expected);
      assert.deepEqual(disk().holds, holds);
    }
  }
});

test('pick, default and recorded rebalance build history without changing their pool output', async (t) => {
  const { run, disk, cachePath } = fixture(t);
  const threads = cachePath + '-threads';
  write(threads, []);
  const rebalance = ['rebalance', '--threads', threads, '--json'];
  for (const [minute, args, code] of [[0, pick, 0], [60, ['default', '--json'], 2], [120, [...rebalance, '--record'], 0]]) {
    const { pools } = await run(args, minute, hub(minute, 70 - minute / 6), code);
    assert.doesNotMatch(JSON.stringify(pools), /burnRate|projectedExhaustion|weeklyReset|pressureEstimated|runsOut/);
  }
  await run(rebalance, 160, hub(160, 45));
  assert.equal(disk().series.codex.samples.length, 3);
  assert.equal((await run(status, 120, hub(120, 50))).pools.openai.burnRatePerHour, 10);
});

test('holds survive valid, old, damaged and huge series across all cache writers', async (t) => {
  const { seed, disk, run, read, cachePath } = fixture(t);
  for (const minute of [0, 60, 120]) await read(minute, [...hub(minute, 60), ...google(minute, 0.6)]);
  const base = disk();
  const valid = base.series.codex;
  const old = { ...valid, samples: [[iso(-400), 70]] };
  const holds = { claude: iso(600) };
  for (const codex of [valid, old, null, [], { ...valid, extra: true }, { ...valid, set: 1 },
    { ...valid, resets: [null, false] }, { ...valid, samples: [...valid.samples].reverse() },
    ...[[], [[iso(120), '60']], [[iso(120), 101]], [['2025-01-01', 60]], [[iso(0), 40], [iso(0), 80]],
      [[iso(-400), 60], ...valid.samples], Array(30000).fill([iso(120), 60])].map((samples) => ({ ...valid, samples }))]) {
    const original = { ...base, holds, series: { ...base.series, codex } };
    seed(original);
    const parsed = readCache(cachePath);
    assert.deepEqual(parsed.series?.codex, codex === valid || codex === old ? codex : undefined);
    for (const args of [status, pick, hold, clear]) {
      seed(args === clear ? { ...original, holds: { ...holds, google: iso(900) } } : original);
      await run(args, 120, hub(120, 60));
      assert.deepEqual(disk().holds, args === hold ? { ...holds, google: iso(900) } : holds);
      assert.deepEqual(disk().series.antigravity, base.series.antigravity);
    }
  }
});

test('competing writers and a crash before rename preserve both holds and history', async (t) => {
  const { pool, run, disk, cachePath, bytes } = fixture(t);
  await pool(0, 80);
  await Promise.all([run(hold, 60, []), run(status, 60, hub(60, 70)), run(pick, 60, hub(60, 70))]);
  assert.deepEqual(disk().holds, { google: iso(900) });
  assert.equal(disk().series.codex.samples.length, 2);
  const before = bytes();
  await assert.rejects(run(status, 120, hub(120, 60), 0, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    fs.renameSync = () => process.kill(process.pid, 'SIGKILL');
    syncBuiltinESMExports();`), { signal: 'SIGKILL' });
  assert.equal(bytes(), before);
  utimesSync(cachePath + '.lock', 1, 1);
  assert.equal((await pool(120, 60)).burnRatePerHour, 10);
  assert.deepEqual(disk().holds, { google: iso(900) });
});

test('dense probes over days retain at most six hours and an extra close endpoint', async (t) => {
  const { pool, disk } = fixture(t);
  for (let minute = 0; minute <= 3000; minute += 2) await pool(minute, 60, [5000]);
  const { samples } = disk().series.codex;
  assert.ok(samples.length <= 80);
  assert.ok(Date.parse(samples[0][0]) >= ms(2640));
  assert.deepEqual(samples.at(-1), [iso(3000), 60]);
  assert.ok(samples.slice(1, -1).every(([time], i) => Date.parse(time) - Date.parse(samples[i][0]) >= 300000));
  assert.equal((await pool(3002, 60, [5000])).burnRatePerHour, 0);
});

test('future samples survive five minutes of skew but no more', async (t) => {
  const { pool, disk } = fixture(t);
  await pool(10, 40);
  await pool(5, 50);
  assert.deepEqual(disk().series.codex.samples, [[iso(10), 40]]);
  await pool(4, 50);
  assert.deepEqual(disk().series.codex.samples, [[iso(4), 50]]);
});

test('cache hits use measured history without rehashing restored accounts', async (t) => {
  const { pool, run, disk } = fixture(t);
  await pool(0, 70);
  await pool(60, 60);
  await pool(120, 50);
  const before = disk().series;
  const hit = await run(status, 121);
  assert.equal(hit.sources.hub, 'cache');
  assert.equal(hit.pools.openai.burnRatePerHour, 10);
  assert.deepEqual(disk().series, before);
});

test('provider requests over fresh read, hit, no-cache, refresh and dispatch', async (t) => {
  const { run, config, bytes } = fixture(t);
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url.split('/').at(-1));
    const primary_window = { used_percent: 30, limit_window_seconds: 604800, reset_at: ms(900) / 1000 };
    res.end(JSON.stringify(req.method === 'GET' ? { files: [{ provider: 'codex', auth_index: 'demo', id: 'seat-a' }] }
      : { status_code: 200, body: JSON.stringify({ rate_limit: { primary_window } }) }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  write(config, { ...settings, usageLimitSources: { demo: { enabled: true, kind: 'cliproxy', url, managementKey: 'fixture' } } });
  for (const [args, minute, expected] of [[status, 0, 1], [status, 1, 0], [[...status, '--no-cache'], 1, 1],
    [status, 60, 1], [dispatch, 120, 1]]) {
    const before = minute ? bytes() : null;
    const result = await run(args, minute);
    assert.equal(result.pools.openai.remaining, 70);
    assert.deepEqual(calls.splice(0), expected ? ['auth-files', 'api-call'] : []);
    if (args !== status) assert.equal(bytes(), before);
  }
});
