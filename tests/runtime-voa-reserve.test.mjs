import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { hold, syncHolds, thisHost } from './fleet-holds.test.mjs';

function scratch(t) {
  const home = mkdtempSync(join(tmpdir(), 'axstack-voa-reserve-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

const entryPath = (entry) => fileURLToPath(new URL('../runtime/' + entry, import.meta.url));
function run(home, entry, args = [], input, env = {}, nodeArgs = []) {
  const result = spawnSync(process.execPath, [...nodeArgs, entryPath(entry), ...args], {
    cwd: home, env: { HOME: home, TMPDIR: home, ...env }, input, encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(result.error);
  return result;
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
}

test('VOA saves a checked sweep privately and preserves it when input is rejected', (t) => {
  const home = scratch(t);
  const file = join(home, 'input.json');
  const snapshot = join(home, '.local/state/axstack-voa/sweep.json');
  const row = { title: 'Review update', detail: 'A complete row', rank: 2, at: Date.now() };
  const feeds = { Blockers: [
    { ...row, url: 'https://github.com/example/project/issues/42' },
    { ...row, url: 'https://user@github.com/example/project/issues/43' },
  ] };
  const sweep = { version: 1, stamp: '20260401T1200', at: row.at, feeds };
  writeFileSync(file, JSON.stringify(sweep));
  const invalid = run(home, 'voa/sweep.ts', [file]);
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /url/);
  assert.throws(() => statSync(snapshot), { code: 'ENOENT' });

  feeds.Blockers.pop();
  writeFileSync(file, JSON.stringify(sweep));
  const saved = run(home, 'voa/sweep.ts', [file]);
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(statSync(snapshot).mode & 0o777, 0o600);
  const contents = readFileSync(snapshot, 'utf8');
  assert.deepEqual(JSON.parse(contents).feeds, feeds);

  const invalidZone = run(home, 'voa/sweep.ts', [file], undefined, { AXSTACK_VOA_TIMEZONE: 'Invalid/Zone' });
  assert.equal(invalidZone.status, 1, invalidZone.stderr);
  assert.match(invalidZone.stderr, /invalid VOA timezone/i);
  assert.equal(readFileSync(snapshot, 'utf8'), contents);

  writeFileSync(file, JSON.stringify({ ...sweep, at: row.at - 3 * 3600000 }));
  const stale = run(home, 'voa/sweep.ts', [file]);
  assert.equal(stale.status, 1, stale.stderr);
  assert.match(stale.stderr, /out of date/);
  assert.equal(readFileSync(snapshot, 'utf8'), contents);
});

test('VOA ledger derives completion from leaves and rejects a duplicate edit', (t) => {
  const home = scratch(t);
  const file = join(home, 'ledger.json');
  const ledger = (...args) => run(home, 'voa/ledger.ts', ['--file', file, ...args]);
  for (const args of [
    ['init'], ['add-slice', 'slice', 'Project', 'Release'],
    ['add', 'slice', 'parent', 'Implementation'],
    ['add', 'parent', 'child', 'Verification'], ['done', 'child'],
  ]) {
    const result = ledger(...args);
    assert.equal(result.status, 0, result.stderr);
  }
  const contents = readFileSync(file, 'utf8');
  const listed = ledger('list', '--json');
  assert.equal(listed.status, 0, listed.stderr);
  const [slice] = JSON.parse(listed.stdout);
  assert.equal(slice.checkpoints[0].done, true);
  const duplicate = ledger('add', 'slice', 'child', 'Duplicate');
  assert.equal(duplicate.status, 1, duplicate.stderr);
  assert.match(duplicate.stderr, /Duplicate ID/);
  assert.equal(readFileSync(file, 'utf8'), contents);
  assert.throws(() => statSync(file + '.lock'), { code: 'ENOENT' });
});

test('VOA refuses an unconfigured Linear team and invalid tool names', async () => {
  const { currentCycle } = await import('../runtime/voa/linear.ts');
  const { read } = await import('../runtime/voa/source.ts');
  const run = () => assert.fail('an unverified connector must never be called');
  await assert.rejects(currentCycle(run, ''), /not configured/);
  await assert.rejects(read(run, 'fixture.org.connection.read()', {}), /invalid tool/i);
  const data = await read(async (code) => {
    assert.match(code, /^const r=await tools\.fixture\.org\.connection\.read\(\{"limit":1\}\)/);
    return { data: { rows: [] } };
  }, 'fixture.org.connection.read', { limit: 1 });
  assert.deepEqual(data, { rows: [] });
});

test('reserve uses configured unattended policy when checking route expiry', async () => {
  const { accountLiveCapacity, checkLiveTaskClasses, routeEvidenceExpiry } =
    await import('../runtime/reserve/placement-capacity.mjs');
  const now = 100_000;
  const host = 'fixture-worker';
  const policy = { hosts: [host], localOnlyOrigins: [], closedLidHosts: [host] };
  const observedAt = now - 50;
  const fact = (value) => ({ state: 'observed', observedAt, value });
  const window = { clock: 'driver', observedAt, expiresAt: now + 2000 };
  const route = {
    host, environmentId: 'environment',
    dispatch: { ...window, expiresAt: now + 1000 },
    fleet: {
      ...window,
      policy: { state: 'observed', accepts: ['unattended'], denies: [] },
      unattended: { ac: true, closedLid: true, ssh: true, t3: true },
    },
  };
  const work = { unattended: true };
  const observation = { host, observedAt, facts: { ac: fact(true), lid: fact('closed') } };
  const classObservations = [{ clock: 'driver', host, environmentId: 'environment', observation }];
  const evidence = { routes: [route], local: { host }, work, live: { classObservations } };

  assert.equal(routeEvidenceExpiry(evidence, now, policy), now + 1000);
  assert.equal(routeEvidenceExpiry(evidence, now + 1000, policy), now + 1000);
  for (const invalid of [undefined, { ...policy, hosts: [host, host] },
    { ...policy, hosts: ['other'], closedLidHosts: [] }]) {
    assert.equal(routeEvidenceExpiry(evidence, now, invalid), now);
  }
  assert.equal(accountLiveCapacity(evidence, now).hold, 'fleet placement policy unverified');
  assert.match(accountLiveCapacity(evidence, now, policy).hold, /origin or grant unverified/);

  observation.facts.lid = fact('open');
  assert.match(checkLiveTaskClasses(route, work, host, classObservations, now, policy).reasons[0],
    /requires observed closed lid/);
  assert.equal(routeEvidenceExpiry(evidence, now, policy), now);
  assert.equal(routeEvidenceExpiry(evidence, now, { ...policy, closedLidHosts: [] }), now + 1000);
});

test('reserve keeps a verified overlapping claim charged and refuses a forged admission', async () => {
  const { createPlacementAdmission, derivePlacement } =
    await import('../runtime/reserve/placement-reserve.mjs');
  const now = 100_000;
  const driver = { threadId: 'driver', environmentId: 'environment', runId: 'run' };
  const scope = {
    parentThreadId: driver.threadId, grantId: 'grant', briefDigest: 'a'.repeat(64),
    repo: 'github.com/example/project', base: 'a'.repeat(40), requiredHead: 'b'.repeat(40),
    ref: 'branch', dependencies: [], paths: ['src/component'],
  };
  const record = {
    schema: 'axstack-placement/1', kind: 'reserve', reservationId: 'fixture-claim', scope,
    host: 'fixture-worker', projectPath: '/scratch/project', label: 'Fixture review', writerLabs: [],
    binding: {
      environmentId: 'environment', projectId: 'project', lab: 'openai',
      quotaPoolId: 'pool', model: 'fixture-model', providerInstanceId: 'provider',
      runtimeMode: 'full-access', options: {}, isolation: 'shared', role: 'axstack-reviewer',
    },
  };
  const item = {
    type: 'assistant_message', visibility: 'local', createdBy: 'agent', creationSource: 'provider',
    sourceThreadId: driver.threadId, status: 'completed', textTruncated: false, runId: driver.runId,
    itemId: 'record', position: 0, updatedAt: new Date(now - 5).toISOString(),
    text: JSON.stringify(record),
  };
  const history = {
    boundary: { position: 0, itemId: item.itemId, observedAt: now - 1 },
    pages: [{ afterPosition: -1, read: {
      thread: { threadId: driver.threadId, itemCount: 1 },
      items: [item], hasMore: false, nextPosition: 0,
    } }],
  };
  const evidence = { schemaVersion: 1, local: { environmentId: driver.environmentId },
    routes: [], work: { scope: { ...scope, paths: ['src/component/file.js'] } } };
  const input = { evidence, driver, now, history, verifiedRuns: [driver] };
  const report = derivePlacement(input);
  assert.equal(report.hold, 'assignment overlaps a charged reservation');
  assert.equal(report.reservations[0].charged, true);
  assert.equal(report.evidence, null);
  assert.equal(report.grantsAuthority, false);
  assert.equal(derivePlacement({ ...input, verifiedRuns: [] }).hold,
    'placement history incomplete or unmatched');
  const admission = createPlacementAdmission(() => now);
  assert.equal(admission.prepare({ ...report, hold: null }, {}, {}), false);
  assert.equal(admission.consume(report, {}, {}), false);
});

test('reserve session rejects duplicate JSON, then holds a rank with no live evidence', (t) => {
  const home = scratch(t);
  const input = [
    '{"op":"rank","op":"rank","input":{}}',
    '{"op":"rank","input":{}}',
    JSON.stringify({ op: 'rank', input: {
      evidence: {
        schemaVersion: 1, local: { environmentId: 'environment' }, routes: [],
        work: { scope: { parentThreadId: 'driver' } },
      },
      driver: { environmentId: 'environment', threadId: 'driver' },
      live: { origin: {}, hosts: [], quota: {} }, trustedOrigin: {},
      verifiedRuns: [],
      history: { boundary: { position: -1, itemId: null, observedAt: Date.now() },
        pages: [{ afterPosition: -1, read: {
          thread: { threadId: 'driver', itemCount: 0 }, items: [],
          hasMore: false, nextPosition: null,
        } }],
      },
    } }),
    '',
  ].join('\n');
  const result = run(home, 'reserve/placement-session.mjs', [], input);
  assert.equal(result.status, 0, result.stderr);
  const [ready, invalid, missing, unconfigured, exit] = result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(ready.op, 'ready');
  assert.match(invalid.hold, /strict JSON/);
  assert.equal(missing.hold, 'live observations required');
  assert.equal(unconfigured.hold, 'fleet placement policy unverified');
  assert.equal(exit.op, 'exit');
  for (const entry of [ready, invalid, missing, unconfigured, exit]) assert.equal(entry.grantsAuthority, false);
});

const teamId = 'c0ffee00-1111-2222-3333-0123456789ab';
const planNow = Date.parse('2026-03-08T03:00:00Z');
const planText = [
  'Cycle Plan: 1 - 14 March',
  '# Objectives by person',
  '## Fixture User',
  '### Week 1',
  '- [Expected](https://linear.app/example-work/issue/EX-42)',
  '- [Other workspace](https://linear.app/other-work/issue/EX-43)',
  '- [Other team](https://linear.app/example-work/issue/DIFF-44)',
].join('\n');

function bindEnv(t, bindings) {
  for (const [key, value] of Object.entries(bindings)) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('VOA rejects malformed source bindings and rereads the Linear team', async (t) => {
  const { linearTeam, linearIssuePrefix, currentCycle } = await import('../runtime/voa/linear.ts');
  const { toolPrefix, read } = await import('../runtime/voa/source.ts');
  bindEnv(t, {
    AXSTACK_VOA_LINEAR_CONNECTION: 'fixture_conn',
    AXSTACK_VOA_LINEAR_ISSUE_PREFIX: 'EX2',
    AXSTACK_VOA_LINEAR_TEAM_ID: teamId,
  });
  const never = () => assert.fail('an invalid binding must not call a connector');
  assert.equal(toolPrefix('linear_app', 'org', 'AXSTACK_VOA_LINEAR_CONNECTION'),
    'linear_app.org.fixture_conn.');
  for (const value of ['', 'fixture.extra', 'fixture\n', 'constructor', '__proto__']) {
    process.env.AXSTACK_VOA_LINEAR_CONNECTION = value;
    assert.throws(() => toolPrefix('linear_app', 'org', 'AXSTACK_VOA_LINEAR_CONNECTION'),
      /AXSTACK_VOA_LINEAR_CONNECTION is not configured/);
  }
  for (const path of ['fixture.org.connection.read()', 'fixture.org.connection.constructor']) {
    await assert.rejects(read(never, path, {}), /invalid tool path/);
  }
  process.env.AXSTACK_VOA_LINEAR_CONNECTION = 'fixture_conn';
  assert.equal(linearIssuePrefix(), 'EX2');
  for (const value of ['', 'ex2', 'EX-2', 'EX2\n']) {
    process.env.AXSTACK_VOA_LINEAR_ISSUE_PREFIX = value;
    assert.throws(linearIssuePrefix, /AXSTACK_VOA_LINEAR_ISSUE_PREFIX is not configured/);
  }
  for (const id of [teamId, 'abcd1234-1111-2222-3333-0123456789ab']) {
    process.env.AXSTACK_VOA_LINEAR_TEAM_ID = id;
    assert.equal(linearTeam(), id);
    await currentCycle(async (code) => {
      assert.ok(code.startsWith('const r=await tools.linear_app.org.fixture_conn.listcycles('));
      assert.ok(code.includes(JSON.stringify({ team: { id }, selector: { type: 'active' } })));
      return { data: { cycles: [] } };
    });
  }
  for (const value of ['', 'fixture-team', teamId + '\n']) {
    process.env.AXSTACK_VOA_LINEAR_TEAM_ID = value;
    assert.throws(() => linearTeam(), /AXSTACK_VOA_LINEAR_TEAM_ID is not configured/);
    await assert.rejects(currentCycle(never), /AXSTACK_VOA_LINEAR_TEAM_ID is not configured/);
  }
});

test('VOA only collects the configured weekly plan and links from its workspace and team', async (t) => {
  const { collect } = await import('../runtime/voa/voa-cycle/collect.ts');
  const home = scratch(t);
  const snapshot = join(home, 'snapshot.json');
  writeJson(snapshot, { slices: [] });
  const collection = 'collection://fixture-plan';
  const now = Date.parse('2026-03-07T12:00:00Z');
  bindEnv(t, {
    AXSTACK_VOA_NOTION_CONNECTION: 'fixture_conn',
    AXSTACK_VOA_LINEAR_CONNECTION: 'fixture_conn',
    AXSTACK_VOA_LINEAR_TEAM_ID: teamId,
    AXSTACK_VOA_LINEAR_ISSUE_PREFIX: 'EX',
    AXSTACK_VOA_LINEAR_WORKSPACE: 'Example-Work',
    AXSTACK_VOA_PLAN_COLLECTION: collection,
    AXSTACK_VOA_TIMEZONE: 'UTC',
  });
  for (const [key, value] of [
    ['AXSTACK_VOA_PLAN_COLLECTION', 'https://example.test/plan'],
    ['AXSTACK_VOA_PLAN_COLLECTION', collection + '\n'],
    ['AXSTACK_VOA_LINEAR_WORKSPACE', 'example-work/extra'],
    ['AXSTACK_VOA_LINEAR_WORKSPACE', 'example-work\n'],
  ]) {
    const old = process.env[key];
    process.env[key] = value;
    await assert.rejects(collect(now, () => assert.fail('invalid plan binding called a source'), snapshot),
      new RegExp(key + ' is not configured'));
    process.env[key] = old;
  }

  let planCollection = collection;
  const calls = [];
  const run = async (code) => {
    const method = /^const r=await tools\.\w+\.\w+\.fixture_conn\.(\w+)\(/.exec(code)?.[1];
    calls.push(method);
    switch (method) {
      case 'notion_search':
        return { data: { results: [{ title: 'Cycle 1 Plan', id: 'plan', timestamp: '2026-03-01T00:00:00Z' }] } };
      case 'notion_fetch':
        return { data: { title: 'Cycle 1 Plan', url: 'https://example.test/plan',
          text: planCollection + '\n' + planText } };
      case 'listcycles':
        return { data: { cycles: [{ id: 'cycle', name: 'Cycle 1', isCurrent: true,
          startsAt: '2026-03-01T00:00:00Z', endsAt: '2026-03-15T00:00:00Z' }] } };
      case 'listissues':
        return { data: { issues: [{ identifier: 'EX-42', title: 'Expected', status: 'In Progress',
          statusType: 'started', priority: 'Normal', url: 'https://example.test/issue',
          updatedAt: '2026-03-02T00:00:00Z', cycle: { id: 'cycle' }, relations: [] }],
        page: { offset: 0, hasMore: false } } };
      default:
        assert.fail('unexpected weekly source ' + method);
    }
  };
  for (const mismatch of ['collection://another-plan', collection + '-old']) {
    planCollection = mismatch;
    await assert.rejects(collect(now, run, snapshot), /No matching weekly plan/);
    assert.ok(!calls.includes('listissues'));
  }
  planCollection = collection;
  const result = await collect(now, run, snapshot);
  assert.deepEqual(result.plan.goals.map(({ title }) => title),
    ['Expected EX-42', 'Other workspace', 'Other team']);
});

test('VOA checkpoint labels use an optional primary area', async (t) => {
  const { scopeLine } = await import('../runtime/voa/scopes.ts');
  const point = { id: 'one', title: 'Release', done: true, children: [], baseline: 1,
    mine: true, area: 'Backend' };
  const slice = { id: 'work', project: 'Fixture', title: 'Plan', checkpoints: [point], baseline: 1 };
  bindEnv(t, { AXSTACK_VOA_PRIMARY_AREA: undefined });
  assert.equal(scopeLine(slice), 'Mine 1/1 (100%) · End to end 1/1 (100%)');
  process.env.AXSTACK_VOA_PRIMARY_AREA = 'Backend';
  assert.equal(scopeLine(slice), 'Mine 1/1 (100%) · Backend 1/1 (100%) · End to end 1/1 (100%)');
  process.env.AXSTACK_VOA_PRIMARY_AREA = 'Frontend';
  assert.equal(scopeLine(slice), 'Mine 1/1 (100%) · End to end 1/1 (100%)');
});

test('VOA uses the configured timezone at calendar and cycle boundaries', async (t) => {
  const { normalizeCalendar } = await import('../runtime/voa/signal.ts');
  const { planWeek } = await import('../runtime/voa/voa-cycle/cycle.ts');
  const { stamp } = await import('../runtime/voa/sweep.ts');
  const data = { accounts: [{ calendars: [{ events: [{
    summary: 'All day', period: { start: { date: '2026-03-08' }, end: { date: '2026-03-09' } },
  }] }] }] };
  bindEnv(t, { AXSTACK_VOA_TIMEZONE: undefined, TZ: undefined });
  for (const [configured, fallback, start, end, week, time] of [
    [undefined, undefined, '00:00', '00:00', 2, '03:00'],
    [undefined, 'America/Los_Angeles', '08:00', '07:00', 1, '19:00'],
    ['UTC', 'America/Los_Angeles', '00:00', '00:00', 2, '03:00'],
  ]) {
    if (configured === undefined) delete process.env.AXSTACK_VOA_TIMEZONE;
    else process.env.AXSTACK_VOA_TIMEZONE = configured;
    if (fallback === undefined) delete process.env.TZ;
    else process.env.TZ = fallback;
    const [event] = normalizeCalendar(data, Date.parse('2026-03-07T00:00:00Z'));
    assert.equal(event.at, Date.parse('2026-03-08T' + start + ':00Z'));
    assert.equal(event.until, Date.parse('2026-03-09T' + end + ':00Z'));
    assert.equal(planWeek(planText, planNow).week, week);
    assert.ok(stamp(planNow).includes(time));
  }
  for (const [key, other] of [['AXSTACK_VOA_TIMEZONE', 'TZ'], ['TZ', 'AXSTACK_VOA_TIMEZONE']]) {
    delete process.env[other];
    process.env[key] = 'Invalid/Zone';
    assert.throws(() => normalizeCalendar(data, planNow), /invalid VOA timezone/i);
    assert.throws(() => planWeek(planText, planNow), /invalid VOA timezone/i);
    assert.throws(() => stamp(planNow), /invalid VOA timezone/i);
  }
});

test('VOA rejects a relative Node executable before invoking it', (t) => {
  const home = scratch(t);
  const launch = (runner) => spawnSync('bash', [entryPath('voa/axstack-voa'), 'help'], {
    cwd: home, env: { HOME: home, AXSTACK_VOA_NODE: runner }, encoding: 'utf8', timeout: 5000,
  });
  const relativeNode = relative(dirname(entryPath('voa/axstack-voa')), process.execPath);
  for (const runner of [relativeNode, './' + relativeNode]) {
    const result = launch(runner);
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /absolute path of a trusted Node 26 executable/);
    assert.ok(!result.stdout.includes('area ID NAME'));
  }
  const absolute = launch(process.execPath);
  assert.ifError(absolute.error);
  assert.equal(absolute.status, 0, absolute.stderr);
  assert.match(absolute.stdout, /AXSTACK_VOA_PLAN_COLLECTION/);
  assert.match(absolute.stdout, /area ID NAME/);
});

test('VOA refresh gates Teams and personal Linear reads, and today uses the same timezone', async (t) => {
  const home = scratch(t);
  const state = join(home, '.local/state/axstack-voa');
  const snapshot = join(state, 'snapshot.json');
  writeJson(join(state, 'work.json'), [{
    id: 'slice', project: 'Fixture', title: 'Plan', baseline: 1, checkpoints: [{
      id: 'check', title: 'Release', done: false, children: [], baseline: 1, issue: 'EX-42',
    }],
  }]);
  writeJson(join(home, '.t3/userdata/settings.json'), { mcpServers: { executor: { transport: {
    url: 'http://127.0.0.1:4788/mcp', headers: [],
  } } } });

  const fakeBin = join(home, 'bin');
  mkdirSync(fakeBin);
  const sshLog = join(home, 'ssh-args');
  const fixture = join(home, 'executor.mjs');
  const receiver = join(scratch(t), 'receiver home');
  const install = join(receiver, '.local/share/agent-ops');
  const legacyRefresh = join(install, 'current/voa/refresh.ts');
  const reader = join(install, 'current/fleet/holds.mjs');
  const legacyLog = join(receiver, 'legacy-refresh-invoked');
  const history = join(receiver, '.local/state/omarchy/notifications/history.json');
  const historyLog = join(receiver, 'history-reads');
  mkdirSync(dirname(legacyRefresh), { recursive: true });
  mkdirSync(dirname(reader), { recursive: true });
  symlinkSync(process.execPath, join(install, 'node'));
  // Detect any legacy invocation without running the old refresh.
  writeFileSync(legacyRefresh, `
    import { writeFileSync } from 'node:fs';
    writeFileSync(process.env.HOME + '/legacy-refresh-invoked', 'called');
    process.exitCode = 57;
  `);
  writeJson(join(receiver, '.config/axstack/fleet.json'), { hosts: [{ hostname: thisHost }] });
  writeJson(history, [{ app: 'Teams for Linux', summary: 'Test notice', body: 'From the receiver', ts: planNow / 1000 }]);
  syncHolds(receiver);
  writeJson(join(home, '.config/axstack/fleet.json'), {
    tailnet: 'fixture.example', hosts: [{ hostname: 'worker' }, { hostname: thisHost }],
  });
  const sync = (holds = []) => {
    syncHolds(home, holds);
    // Refresh uses a fixed clock for feed dates. Keep its context sync on that clock too.
    const path = join(home, '.local/state/axstack/context/last-sync.json');
    writeJson(path, { ...JSON.parse(readFileSync(path)), syncedAt: new Date(planNow).toISOString() });
  };
  sync();
  writeFileSync(join(fakeBin, 'ssh'), `#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
[ "$#" -eq 3 ] || exit 255
printf '%s\\n' "$2" >> "$HOME/ssh-args"
cd "$FIXTURE_RECEIVER" || exit 255
HOME="$FIXTURE_RECEIVER" exec /bin/sh -c "$3"
`, { mode: 0o700 });
  writeFileSync(join(fakeBin, 'jq'), `#!/bin/sh
printf '%s\\n' "$3" >> "$HOME/history-reads"
PATH="$FIXTURE_SYSTEM_PATH" exec jq "$@"
`, { mode: 0o700 });
  writeFileSync(fixture, `
    Date.now = () => ${planNow};
    const issue = {
      identifier: 'EX-42', title: 'Release', status: 'In Progress', statusType: 'started',
      updatedAt: '2026-03-07T04:00:00Z', priority: 'Normal', dueDate: '2026-03-08',
      url: 'https://example.test/issue', relations: [],
      ...(process.env.FIXTURE_ASSIGNED === 'yes' && { assignee: { name: 'Fixture User' } }),
    };
    globalThis.fetch = async (_url, { body }) => {
      const rpc = JSON.parse(body);
      if (rpc.method !== 'tools/call') return new Response('{"result":{}}');
      const code = rpc.params.arguments.code;
      let data;
      if (code.includes('.notion_calendar_list_events(')) {
        if (!code.includes('"timeZone":"America/Los_Angeles"')) throw Error('wrong calendar timezone');
        data = { accounts: [] };
      } else if (code.includes('.listcycles(')) {
        data = { cycles: [] };
      } else if (code.includes('.retrieveentities(')) {
        data = { entities: [issue] };
      } else if (code.includes('.listissues(')) {
        const assigned = code.includes('"assignee"');
        const other = { ...issue, identifier: 'EX-43', assignee: { name: 'Other User' } };
        data = { issues: assigned ? [issue, other] : [], page: { hasMore: false, offset: 0 } };
      } else throw Error('unexpected source');
      return Response.json({ result: { structuredContent: { status: 'completed', result: { data } } } });
    };
  `);
  const base = {
    PATH: fakeBin, FIXTURE_RECEIVER: receiver, FIXTURE_SYSTEM_PATH: process.env.PATH,
    AXSTACK_VOA_TIMEZONE: 'America/Los_Angeles',
    AXSTACK_VOA_LINEAR_CONNECTION: 'fixture_conn', AXSTACK_VOA_LINEAR_TEAM_ID: teamId,
    AXSTACK_VOA_CALENDAR_CONNECTION: 'fixture_conn',
  };
  const refresh = (extra) => run(home, 'voa/refresh.ts', [], undefined, { ...base, ...extra },
    ['--import', fixture]);
  for (const [host, assignee] of [['-o', undefined], ['-owrong', '   '], ['fixture\n', '']]) {
    const settings = { AXSTACK_VOA_TEAMS_HOST: host };
    if (assignee !== undefined) settings.AXSTACK_VOA_ASSIGNEE = assignee;
    const result = refresh(settings);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.ok(report.gaps.includes('Teams · AXSTACK_VOA_TEAMS_HOST is not configured'));
    assert.ok(report.gaps.includes('Linear · AXSTACK_VOA_ASSIGNEE is not configured'));
    assert.ok(!Object.hasOwn(report.counts, 'Linear'));
    assert.equal(JSON.parse(readFileSync(snapshot, 'utf8')).slices[0].checkpoints[0].mine, false);
    assert.throws(() => statSync(sshLog), { code: 'ENOENT' });
  }
  const target = 'fixture@worker.fixture.example';
  for (const hostname of ['worker', thisHost]) {
    await t.test(`Teams refuses a hold on the ${hostname === thisHost ? 'sender' : 'target'}`, () => {
      sync([hold(hostname, 'light')]);
      const refused = refresh({ AXSTACK_VOA_TEAMS_HOST: 'fixture@worker' });
      assert.equal(refused.status, 0, refused.stderr);
      assert.match(JSON.parse(refused.stdout).gaps.join('\n'), /Teams .*held.*Battery fault.*device owner/);
      assert.throws(() => statSync(sshLog), { code: 'ENOENT' });
    });
    rmSync(sshLog, { force: true });
  }
  sync();
  const checkReceiver = () => {
    assert.equal(readFileSync(sshLog, 'utf8'), 'fixture@worker\n');
    assert.throws(() => statSync(legacyLog), { code: 'ENOENT' }, 'SSH ran the installed legacy refresh');
  };
  const receiverRefuses = async (label, expectedGap) => {
    await t.test(label, () => {
      const refused = refresh({ AXSTACK_VOA_TEAMS_HOST: target });
      assert.equal(refused.status, 0, refused.stderr);
      checkReceiver();
      assert.match(JSON.parse(refused.stdout).gaps.join('\n'), expectedGap);
      assert.throws(() => statSync(historyLog), { code: 'ENOENT' });
    });
    rmSync(sshLog, { force: true });
    rmSync(legacyLog, { force: true });
  };
  await receiverRefuses('Teams refuses a receiver without the reader', /Teams .*hold state unknown/);
  copyFileSync(entryPath('fleet/holds.mjs'), reader);
  syncHolds(receiver, [hold(thisHost, 'light')]);
  await receiverRefuses('Teams refuses a lightly held receiver before reading history',
    /Teams .*held.*Battery fault.*source: device owner/);
  syncHolds(receiver);
  const ok = refresh({
    AXSTACK_VOA_TEAMS_HOST: target, AXSTACK_VOA_ASSIGNEE: ' Fixture User ',
    FIXTURE_ASSIGNED: 'yes',
  });
  assert.equal(ok.status, 0, ok.stderr);
  checkReceiver();
  assert.equal(readFileSync(historyLog, 'utf8'), history + '\n');
  const saved = readFileSync(snapshot, 'utf8');
  const { feeds, slices } = JSON.parse(saved);
  assert.deepEqual(feeds.Teams, [{ title: 'Test notice', detail: 'From the receiver', at: planNow, rank: 5 }]);
  assert.deepEqual(feeds.Calendar, []);
  assert.deepEqual(feeds.Linear.map(({ title, rank }) => [title, rank]), [['EX-42 · Release', 4]]);
  assert.equal(slices[0].checkpoints[0].mine, true);

  const today = (zone) => run(home, 'voa/today.ts', [], undefined,
    { AXSTACK_VOA_TIMEZONE: zone }, ['--import', fixture]);
  const view = today('America/Los_Angeles');
  assert.equal(view.status, 0, view.stderr);
  assert.match(view.stdout, /External feeds · 7 Mar 2026.*19:00/);
  const invalid = refresh({ AXSTACK_VOA_TIMEZONE: 'Invalid/Zone' });
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /invalid VOA timezone/i);
  assert.equal(readFileSync(snapshot, 'utf8'), saved);
  const invalidView = today('Invalid/Zone');
  assert.equal(invalidView.status, 1, invalidView.stderr);
  assert.match(invalidView.stderr, /invalid VOA timezone/i);
});

test('VOA only suggests unblockers owned by the configured assignee', async () => {
  const { unblockers } = await import('../runtime/voa/signal.ts');
  const up = { id: 'EX-1', status: 'In Progress', statusType: 'started',
    relations: { blockedBy: [] } };
  const downstream = { id: 'EX-2', relations: { blockedBy: [{ id: up.id }] } };
  const issues = new Map([[up.id, up]]);
  for (const [owner, configured] of [[undefined, undefined], ['', ''], ['Other User', 'Fixture User']]) {
    up.assignee = owner;
    assert.deepEqual(unblockers(issues, [downstream], configured), []);
  }
  up.assignee = 'Fixture User';
  assert.deepEqual(unblockers(issues, [downstream], 'Fixture User'),
    [{ id: up.id, downstream: [downstream.id] }]);
});

function placementFixture(now, records = []) {
  const identity = (host) => ({ host, environmentId: host + '-env', projectId: host + '-project' });
  const local = { ...identity('origin'), checkoutPath: '/scratch/origin' };
  const peer = identity('worker');
  const checkoutPath = '/scratch/worker';
  const iso = (offset) => new Date(now + offset).toISOString();
  const provider = { providerInstanceId: 'fixture-codex', lab: 'openai', quotaPoolId: 'openai' };
  const target = { role: 'axstack-scout', model: 'gpt-6.3-astra', options: {}, runtimeMode: 'full-access' };
  const driver = { environmentId: local.environmentId, projectId: local.projectId,
    threadId: 'driver', runId: 'driver-run', batch: 'fixture-batch' };
  const scope = {
    parentThreadId: driver.threadId, grantId: 'fixture-grant', briefDigest: 'a'.repeat(64),
    repo: 'github.com/example/project', base: 'b'.repeat(40), requiredHead: 'b'.repeat(40),
    ref: 'refs/heads/main', dependencies: [], paths: ['src/component'],
  };
  const trustedOrigin = {
    ...driver, originHost: local.host, base: scope.base, grantId: scope.grantId,
    parentEnvironmentId: local.environmentId, parentThreadId: 'owner',
    approvalMessageId: 'fixture-approval', remoteWriters: false,
    maxPlacementWorkersPerHost: 1, maxPlacementWorkersFleet: 2,
    maxTotalActiveRunsPerLab: 4, maxTotalActiveRunsPerSharedPool: 4,
  };
  const project = ({ projectId, checkoutPath }) => ({ id: projectId, repo: scope.repo, checkoutPath });
  const thread = {
    threadId: driver.threadId, projectId: driver.projectId, latestRunId: driver.runId,
    status: 'running', model: target.model, providerInstanceId: provider.providerInstanceId,
  };
  const origin = {
    environmentId: local.environmentId, sentAt: now - 60, receivedAt: now - 59,
    thread: {
      ...thread, activeRunId: driver.runId, archived: false, parentThreadId: trustedOrigin.parentThreadId,
      relationshipToParent: 'subagent', createdBy: 'agent', creationSource: 'mcp',
    },
    run: {
      runId: driver.runId, model: target.model, providerInstanceId: provider.providerInstanceId,
      status: 'running', requestedAt: iso(-400), startedAt: iso(-350), completedAt: null,
    },
    project: project(local),
    grant: {
      itemId: scope.grantId, runId: driver.runId, sourceThreadId: driver.threadId,
      senderThreadId: trustedOrigin.parentThreadId, createdBy: 'agent', creationSource: 'mcp',
      visibility: 'local', type: 'user_message', status: 'completed',
      textTruncated: false, updatedAt: iso(-300),
    },
  };
  const hosts = [local, peer].map(({ host, environmentId }) => {
    const threads = host === local.host ? [thread] : [];
    const scan = (sentAt) => [{
      request: { allProjects: true, includeSubagents: true,
        statuses: ['preparing', 'queued', 'starting', 'running', 'waiting'],
        limit: 100, cursor: 0, environmentId },
      result: { threads, total: threads.length, nextCursor: null, projectId: null },
      sentAt, receivedAt: sentAt + 1,
    }];
    return { host, environmentId, providers: [provider], scans: [scan(now - 50), scan(now - 40)] };
  });
  const quota = {
    host: local.host, sentAt: now - 30, receivedAt: now - 20,
    status: {
      action: 'status', now: iso(-25), source: 'hub', sources: { hub: 'live' }, holds: {},
      pools: { openai: {
        lab: 'openai', driver: 'codex', knownAccounts: 1, viableAccounts: 1,
        degradedAccounts: 0, partial: false, hold: null, stale: false,
        quotaPressure: 0.5, remaining: 90, state: 'ok', oldestCheckedAt: iso(-25),
      } },
    },
  };
  const binding = { ...target, ...provider, environmentId: peer.environmentId,
    projectId: peer.projectId, isolation: 'shared' };
  const stamp = { clock: 'peer', observedAt: now - 100, expiresAt: now + 60_000 };
  const route = {
    ...peer, binding,
    clockBrackets: [now - 150, now - 10].map(at => ({ sentAt: at, receivedAt: at, peerAt: at })),
    fleet: {
      ...stamp, policy: { state: 'observed', accepts: [], denies: [] },
      projects: [{ cursor: null, nextCursor: null, entries: [project({ ...peer, checkoutPath })] }],
      access: { parentEnvironmentId: local.environmentId, tailnet: true, delegate: true, parentRead: true },
      inputs: { scope, checkoutPath, immutable: true, basePublished: true, headPublished: true, stacked: false },
    },
    dispatch: { ...stamp, source: 'axstack-dispatch', binding },
  };
  const evidence = {
    schemaVersion: 1, local, routes: [route],
    work: { actor: 'driver', grantVerified: true, remoteAllowed: true, scope, target,
      runtime: 'standard', heavyCpu: false, unattended: false, additionalClasses: [], writerLabs: [] },
  };
  const placementPolicy = { hosts: [local.host, peer.host], localOnlyOrigins: [], closedLidHosts: [] };
  const items = records.map(({ at, record }, position) => ({
    type: 'assistant_message', visibility: 'local', createdBy: 'agent', creationSource: 'provider',
    sourceThreadId: driver.threadId, status: 'completed', textTruncated: false, runId: driver.runId,
    itemId: record.kind, position, updatedAt: new Date(at).toISOString(), text: JSON.stringify(record),
  }));
  const last = items.at(-1);
  const history = {
    boundary: { position: last?.position ?? -1, itemId: last?.itemId ?? null, observedAt: now - 1 },
    pages: [{ afterPosition: -1, read: {
      thread: { threadId: driver.threadId, itemCount: items.length },
      items, hasMore: false, nextPosition: last?.position ?? null,
    } }],
  };
  return { evidence, driver, trustedOrigin, live: { origin, hosts, quota }, placementPolicy,
    history, verifiedRuns: [driver], ...(items.length && { forReservation: 'fixture-claim' }) };
}

test('reserve requires complete fleet inventory and filters local-only origins at both layers', async () => {
  const { accountLiveCapacity, routeEvidenceExpiry } = await import('../runtime/reserve/placement-capacity.mjs');
  const { derivePlacement } = await import('../runtime/reserve/placement-reserve.mjs');
  const now = 100_000;
  const input = placementFixture(now);
  const report = derivePlacement({ ...input, now });
  assert.equal(report.hold, null);
  const { evidence } = report;
  const { placementPolicy } = input;
  const hold = accountLiveCapacity(evidence, now, placementPolicy);
  assert.equal(hold.hold, null);
  assert.deepEqual(hold.slots.map(({ host }) => host), ['origin', 'worker']);
  const missingPeer = { ...evidence, live: { ...evidence.live, hosts: evidence.live.hosts.slice(0, 1) } };
  const incomplete = accountLiveCapacity(missingPeer, now, placementPolicy);
  assert.equal(incomplete.hold, 'complete, stable configured fleet T3 demand unverified');
  assert.deepEqual(incomplete.slots, []);

  const restricted = { ...placementPolicy, localOnlyOrigins: ['origin'] };
  assert.ok(routeEvidenceExpiry(evidence, now, placementPolicy) > now);
  assert.equal(routeEvidenceExpiry(evidence, now, restricted), now);
  const restrictedReport = derivePlacement({ ...input, now, placementPolicy: restricted });
  assert.equal(restrictedReport.hold, 'no eligible live placement route');
  assert.equal(restrictedReport.evidence, null);
  assert.equal(derivePlacement({ ...input, now,
    placementPolicy: { ...placementPolicy, localOnlyOrigins: ['worker'] } }).hold, null);
});

function startPlacementSession(t) {
  const home = scratch(t);
  syncHolds(home);
  const config = join(home, '.config/axstack');
  const { placementPolicy } = placementFixture(100_000);
  writeJson(join(config, 'fleet.json'), {
    ...placementPolicy, hosts: placementPolicy.hosts.map(hostname => ({ hostname })),
  });
  writeJson(join(config, 'fleet-routing.json'), { pool: placementPolicy.hosts });
  const bin = join(home, 'bin');
  mkdirSync(bin);
  // Keep the real fleet loader and give its local and peer probes deterministic headroom.
  const probe = `#!/bin/sh
printf '%s\\n' '0.50 0.50 0.50 1/100 1' \\
  'MemTotal: 16777216 kB' 'MemAvailable: 12582912 kB' '4' \\
  '---IO---' 'full avg10=0 avg60=0 avg300=0 total=0' \\
  '---DISK1---' '100.00 50.00' '8 0 sda 0 0 0 0 0 0 0' \\
  '---DISK2---' '101.00 50.00' '8 0 sda 0 0 0 0 0 0 0'
`;
  for (const command of ['sh', 'ssh']) writeFileSync(join(bin, command), probe, { mode: 0o700 });
  const child = spawn(process.execPath, [entryPath('reserve/placement-session.mjs')], {
    cwd: home, env: { HOME: home, TMPDIR: home, PATH: bin },
    stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000,
  });
  t.after(() => child.kill());
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function answer() {
    const next = await lines.next();
    assert.equal(next.done, false, stderr || 'session closed before its response');
    const result = JSON.parse(next.value);
    assert.equal(result.grantsAuthority, false);
    return result;
  }
  async function request(op, input, task) {
    child.stdin.write(JSON.stringify({ op, input, request: task }) + '\n');
    const result = await answer();
    assert.equal(result.op, op);
    return result;
  }
  async function finish(code) {
    child.stdin.end();
    const result = await answer();
    assert.equal(result.op, 'exit');
    assert.equal(result.ok, code === 0);
    assert.deepEqual(await closed, [code, null], stderr);
  }
  return { answer, request, finish };
}

function placementRecords(input, at) {
  const schema = 'axstack-placement/1';
  const reservationId = 'fixture-claim';
  const { scope } = input.evidence.work;
  const [{ host, binding, fleet }] = input.evidence.routes;
  const projectPath = fleet.inputs.checkoutPath;
  const label = 'Fixture research';
  const records = [{
    at: at - 90,
    record: { schema, kind: 'reserve', reservationId, scope, binding,
      host, projectPath, label, writerLabs: [] },
  }, {
    at: at - 80,
    record: { schema, kind: 'recheck', reservationId, reservationItemId: 'reserve',
      outcome: 'pass', expiresAt: at + 60_000 },
  }];
  const { environmentId, projectId, providerInstanceId, model, options, isolation, runtimeMode } = binding;
  const target = { environmentId, projectId, providerInstanceId, model, options };
  const role = 'research';
  const marker = 'fixture-marker';
  const clientRequestId = 'fixture-request';
  const request = { role, isolation, runtimeMode, target, clientRequestId,
    task: ['Read the fixture.', 'Placement-Reservation: ' + reservationId,
      'Placement-Original: ' + marker].join('\n') };
  const save = (savedAt) => ({
    at: savedAt,
    record: { schema, kind: 'save', reservationId, recheckItemId: 'recheck', attempt: {
      schemaVersion: 1, attemptId: 'fixture-attempt', clientRequestId, marker,
      savedAt: new Date(savedAt).toISOString(),
      parent: { environmentId: input.driver.environmentId, threadId: input.driver.threadId,
        runId: input.driver.runId },
      target: { ...target, role, isolation, runtimeMode, label, projectPath },
      inputs: { grantId: scope.grantId, briefSha256: scope.briefDigest,
        repository: 'example/project', base: scope.base, head: scope.requiredHead, paths: scope.paths },
      writerLabs: [],
    } },
  });
  return { records, request, save };
}

for (const changedPolicy of [false, true]) {
  const expectation = changedPolicy ? 'refuses a changed placement policy' : 'consumes a prepared request exactly once';
  test('reserve session ' + expectation, { timeout: 8000 }, async (t) => {
    const session = startPlacementSession(t);
    assert.equal((await session.answer()).op, 'ready');
    // Bracket synthetic observations after the process has opened its admission window.
    await delay(110);
    const at = Date.now();
    const { records, request, save } = placementRecords(placementFixture(at), at);
    const prepared = await session.request('prepare', placementFixture(at, records), request);
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    const saved = save(Date.now());
    await delay(110);
    const input = placementFixture(Date.now(), [...records, saved]);
    // The host remains eligible under both policies, so the policy binding alone matters.
    if (changedPolicy) input.placementPolicy.closedLidHosts = ['worker'];
    const consumed = await session.request('consume', input, request);
    assert.equal(consumed.exitCode, 0, JSON.stringify(consumed));
    assert.equal(consumed.ok, !changedPolicy, JSON.stringify(consumed));
    if (changedPolicy) assert.equal(consumed.hold, 'consume refused by the placement admission');
    else {
      const second = await session.request('consume', input, request);
      assert.equal(second.exitCode, 0, JSON.stringify(second));
      assert.equal(second.ok, false, JSON.stringify(second));
      assert.equal(second.hold, 'consume refused by the placement admission');
    }
    await session.finish(changedPolicy ? 2 : 0);
  });
}
