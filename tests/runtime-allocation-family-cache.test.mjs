import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DRIVERS, FRESH_TTL } from '../runtime/allocation/quota-pace.mjs';
import { MODEL_IDS, modelSpec, planCouncil } from '../runtime/allocation/quota-pick.mjs';
import { gather } from '../runtime/allocation/quota-sources.mjs';
import { planReleaseReview } from '../runtime/allocation/release-review.mjs';

const now = Date.parse('2027-01-01T10:00:00Z');
const iso = ms => new Date(ms).toISOString();
const reset = iso(now + 3_600_000);
const root = new URL('../', import.meta.url);
const dispatch = new URL('runtime/allocation/dispatch.mjs', root);
const releaseReview = new URL('runtime/allocation/release-review.mjs', root);
const quotaPick = new URL('runtime/allocation/quota-pick.mjs', root);
const labs = Object.keys(DRIVERS);
const settings = {
  providerInstances: Object.fromEntries(labs.map(lab => [
    lab, { driver: DRIVERS[lab], enabled: true },
  ])),
  usageLimitSources: {
    mock: { enabled: true, kind: 'cliproxy', url: 'https://synthetic.invalid', managementKey: 'fixture' },
  },
};
const catalogs = labs.map(lab => ({
  instanceId: lab, driver: DRIVERS[lab], enabled: true, installed: true, status: 'ready',
  models: Object.keys(MODEL_IDS).map(modelSpec).filter(model => model.lab === lab)
    .map(({ model, option }) => ({
      slug: model, capabilities: { optionDescriptors: [{ id: option, options: [{ id: 'high' }] }] },
    })),
}));
const material = { ref: 'synthetic', sha256: 'a'.repeat(64) };
const release = {
  purpose: 'release', reviewId: 'cache-fixture', notBefore: now, notAfter: now + 240_000,
  parentThreadId: 'fixture', projectId: 'fixture', environmentId: 'fixture',
  worktreePath: fileURLToPath(root), source: { repo: 'fixture', commit: 'b'.repeat(40) },
  artifact: material, proof: material, rollback: material, target: 'fixture',
  writerHistory: [{ runId: 'write', model: 'gpt-6.2-sol', action: 'write' }],
};

function decide(councilPlanner, releasePlanner, g, options) {
  const council = councilPlanner({
    ...options, role: 'axstack-council', phase: 'recovery', newWork: true,
    pools: g.workPools ?? g.pools, familyEvidence: g.familyEvidence,
  });
  const review = releasePlanner(options.release, { ...options, g });
  return {
    sources: g.sources,
    evidence: g.familyEvidence,
    council: council.result.action,
    roster: council.roster,
    release: review.action,
    authority: review.authority,
  };
}

function providerUsage(lab, remaining) {
  if (lab === 'claude') return {
    five_hour: { utilization: 30, resets_at: reset },
    seven_day: { utilization: 100 - remaining, resets_at: reset },
  };
  const window = (used_percent, limit_window_seconds) => ({
    used_percent, limit_window_seconds, reset_at: Date.parse(reset) / 1000,
  });
  return { rate_limit: {
    primary_window: window(30, 18000), secondary_window: window(100 - remaining, 604800),
  } };
}

function fixture(t, googleRemaining) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'axstack-family-cache-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settingsPath = join(dir, 'userdata', 'settings.json');
  const cachePath = join(dir, 'quota.json');
  const catalogDir = join(dir, 'catalogs');
  const nativeCache = join(dir, 'caches');
  for (const subdir of [join(dir, 'userdata'), catalogDir, nativeCache]) mkdirSync(subdir);
  writeFileSync(settingsPath, JSON.stringify(settings));
  for (const catalog of catalogs) writeFileSync(join(catalogDir, catalog.instanceId + '.json'), JSON.stringify(catalog));

  function publishGoogle(at) {
    const window = (id, kind, usedPercent, windowDurationMins) =>
      ({ id, kind, usedPercent, windowDurationMins, resetsAt: reset });
    writeFileSync(join(nativeCache, 'google.json'), JSON.stringify({ usageLimits: {
      checkedAt: iso(at),
      windows: [window('gemini_weekly', 'weekly', 100 - googleRemaining, 10080),
        window('gemini_5h', 'session', 30, 300)],
    } }));
  }

  let rows;
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'https://synthetic.invalid');
    if (url.pathname.endsWith('/auth-files')) return Response.json({ files: rows.map(([lab], i) => ({
      id: 'login' + i, auth_index: String(i), provider: lab === 'claude' ? 'claude' : 'codex',
      ...(lab === 'claude' ? { email: 'shared@example.invalid' } : { id_token: { chatgpt_account_id: 'shared' } }),
    })) });
    assert.ok(url.pathname.endsWith('/api-call'));
    const [lab, remaining] = rows[Number(JSON.parse(options.body).auth_index)];
    return remaining === 'failed' ? Response.json({ status_code: 503, body: '{}' })
      : Response.json({ status_code: 200, body: JSON.stringify(providerUsage(lab, remaining)) });
  });

  async function observe(at, batch) {
    rows = batch;
    publishGoogle(at);
    const count = fetch.mock.callCount();
    const g = await gather({ now: at, settingsPath, settings, cachePath });
    assert.equal(fetch.mock.callCount() - count, batch.length + 1);
    return decide(planCouncil, planReleaseReview, g, { release, now: at, settings, catalogs });
  }

  function restore(at) {
    const original = readFileSync(cachePath);
    const googleCheckedAt = iso(at - 1);
    publishGoogle(at - 1);
    const argv = ['--council', '--phase', 'recovery', '--settings', settingsPath,
      '--cache-file', cachePath, '--catalog-dir', catalogDir, '--json'];
    const preload = 'data:text/javascript,' + encodeURIComponent(
      `Date.now = () => ${at}; globalThis.fetch = () => process.exit(87);`,
    );
    const run = (...args) => spawnSync(process.execPath, ['--import', preload, ...args], { encoding: 'utf8' });
    const source = `
      import { parseArgs, readInputs } from ${JSON.stringify(dispatch.href)};
      import { planCouncil } from ${JSON.stringify(quotaPick.href)};
      import { planReleaseReview } from ${JSON.stringify(releaseReview.href)};
      const { g, now, loaded, catalogs } = await readInputs(parseArgs(process.argv.slice(1)));
      const decide = ${decide.toString()};
      const result = decide(planCouncil, planReleaseReview, g,
        { now, settings: loaded.settings, catalogs, release: ${JSON.stringify(release)} });
      console.log(JSON.stringify(result));
    `;
    const decision = run('--input-type=module', '--eval', source, '--', ...argv);
    assert.equal(decision.status, 0, decision.stderr);
    const cli = run(fileURLToPath(dispatch), ...argv);
    assert.ok(cli.status === 0 || cli.status === 2, `dispatch exited ${cli.status}: ${cli.stderr}`);
    const result = JSON.parse(decision.stdout);
    assert.deepEqual(result.sources, { hub: 'cache', agy: 't3-cache' });
    assert.equal(result.evidence.google.oldestCheckedAt, googleCheckedAt);
    assert.deepEqual(readFileSync(cachePath), original);
    return { result, cli: JSON.parse(cli.stdout), code: cli.status };
  }
  return { observe, restore };
}

function assertDecision(result, council, release, omittedLab = null) {
  assert.deepEqual({
    council: result.council, release: result.release, authority: result.authority,
    omittedLab: result.roster.omittedLab, labs: [...result.roster.labs].sort(),
  }, { council, release, authority: false, omittedLab, labs: labs.filter(lab => lab !== omittedLab).sort() });
}

const orders = [[4, 15], [15, 4], [4, 'failed'], ['failed', 4], [15, 'failed'], ['failed', 15], [4], [15]];
for (const lab of ['claude', 'openai']) {
  const other = lab === 'claude' ? 'openai' : 'claude';
  for (const order of orders) {
    test(`${lab} ${order.join('/')} cannot support a smaller roster on a restored read`, async t => {
      const complete = order.find(value => value !== 'failed');
      const omitted = complete === 4 ? lab : 'google';
      const { observe, restore } = fixture(t, omitted === 'google' ? 4 : 70);
      const first = await observe(now, [[other, 30], ...order.map(value => [lab, value])]);
      assert.equal(first.sources.hub, 'live');
      if (order.length === 1) assertDecision(first, 'pick', 'pick', omitted);
      else {
        assert.equal(first.evidence[lab], null);
        assertDecision(first, 'held', 'held');
      }

      const { result, cli, code } = restore(now + 500);
      assert.equal(result.evidence[lab]?.remaining ?? null, order[0] === 'failed' ? null : complete);
      assert.equal(result.evidence[other].remaining, 30);
      assert.deepEqual({
        council: result.council, release: result.release, cli: cli.action, code,
      }, { council: 'held', release: 'held', cli: 'held', code: 2 });
      assertDecision(result, 'held', 'held');

      const refreshed = await observe(now + FRESH_TTL + 1, [[other, 30], [lab, complete]]);
      assert.equal(refreshed.sources.hub, 'live');
      assertDecision(refreshed, 'pick', 'pick', omitted);
    });
  }
}

test('a healthy restored cohort still serves the ordinary three-family Council', async t => {
  const { observe, restore } = fixture(t, 70);
  const first = await observe(now, [['claude', 45], ['openai', 30]]);
  assertDecision(first, 'pick', 'held');
  const { result, cli, code } = restore(now + 500);
  assertDecision(result, 'pick', 'held');
  assert.equal(code, 0);
  for (const kind of ['proposals', 'judges']) assert.deepEqual(cli[kind].map(seat => seat.lab).sort(), [...labs].sort());
});
