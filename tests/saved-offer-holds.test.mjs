import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createPlacementAdmission, derivePlacement } from '../runtime/reserve/placement-reserve.mjs';
import { hold, syncHolds, thisHost } from './fleet-holds.test.mjs';

const worker = 'saved-worker';
const tailnet = 'saved.example';
const task = 'heavy-cpu';
const reason = /Battery fault.*device owner \(device\)/;
const unknown = /hold state unknown/;
const unconfirmed = /host identity not confirmed/;
const entry = (path) => join(import.meta.dirname, '../runtime', path);
const iso = (time) => new Date(time).toISOString();
const policy = { hosts: [thisHost, worker], localOnlyOrigins: [], closedLidHosts: [] };
const holdRecord = '.config/axstack/context/modules/yonkos/host-holds.md';
const syncTime = '.local/state/axstack/context/last-sync.json';
const probe = `command -p cat <<'PROBE'
0.50 0.50 0.50 1/100 1
MemTotal: 16777216 kB
MemAvailable: 12582912 kB
4
---IO---
full avg10=0 avg60=0 avg300=0 total=0
---DISK1---
100.00 50.00
8 0 sda 0 0 0 0 0 0 0
---DISK2---
101.00 50.00
8 0 sda 0 0 0 0 0 0 0
PROBE
`;

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'axstack-saved-offer-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  const env = { HOME: home, TMPDIR: home, PATH: bin };
  function save(path, data, mode = 0o600) {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data), { mode });
    return file;
  }
  const manifest = (hosts = policy.hosts) => save('.config/axstack/fleet.json', {
    ...policy, tailnet, hosts: hosts.map(hostname => ({ hostname })),
  });
  const stub = (name, body) => save('bin/' + name, '#!/bin/sh\n' + body + '\n', 0o700);
  const contacts = save('ssh.log', '');
  stub('ssh', `while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
printf '%s\\n' "$2" >> "${contacts}"
[ "$2" = ${worker} ] || exit 99
${probe}`);
  stub('sh', probe);
  manifest();
  save('.config/axstack/fleet-routing.json', { pool: policy.hosts });
  syncHolds(home);
  function json(path, args) {
    const result = spawnSync(process.execPath, [entry(path), ...args, '--json'], {
      cwd: home, env, encoding: 'utf8', timeout: 5000,
    });
    assert.ifError(result.error);
    assert.ok(result.status === 0 || result.status === 2, result.stderr);
    return { status: result.status, ...JSON.parse(result.stdout) };
  }
  return {
    home, env, save, stub, json, manifest,
    holds: (...entries) => syncHolds(home, entries),
    forgetHolds: () => rmSync(join(home, holdRecord)),
    staleSync: (at) => {
      const current = JSON.parse(readFileSync(join(home, syncTime), 'utf8'));
      save(syncTime, { ...current, syncedAt: iso(at) });
    },
    contacted: () => readFileSync(contacts, 'utf8').trim().split('\n').filter(Boolean),
  };
}

function snapshot(host, observedAt) {
  return { card: { host, accepts: [task], denies: [] }, observation: {
    host, observedAt, facts: {
      cpus: { state: 'observed', value: 4, observedAt },
      'mem.available.kib': { state: 'observed', value: 12 * 1024 ** 2, observedAt },
    },
  } };
}

function view(f, hosts, observedAt, name) {
  const file = f.save('snapshot.json', { hosts, rows: [], threads: [], prs: [], events: [], watches: [] });
  return f.json('fleet/view.mjs', ['--snapshot', file, '--task', task,
    '--now', iso(observedAt), ...(name ? ['--host', name] : [])]);
}

for (const missing of [false, true]) {
  test('fleet view excludes a held host ' + (missing ? 'absent from the snapshot' : 'in a saved snapshot'), (t) => {
    const f = fixture(t);
    const at = Date.now() - 3 * 60 * 60_000;
    const hosts = [snapshot(worker, at)];
    assert.equal(view(f, hosts, at, worker).rows[0].state, 'eligible');
    f.holds(hold(worker));
    const selected = missing ? `fixture-user@${worker.toUpperCase()}.${tailnet}` : worker;
    const { rows, status } = view(f, missing ? [] : hosts, at, selected);
    assert.equal(rows[0]?.state, 'excluded', JSON.stringify(rows));
    assert.match(rows[0].reason, reason);
    assert.equal(status, 0);
    assert.deepEqual(f.contacted(), []);
  });
}

test('fleet view excludes a held SSH alias in a saved snapshot', (t) => {
  const f = fixture(t);
  const at = Date.now() - 3 * 60 * 60_000;
  const alias = `fixture-user@${worker.toUpperCase()}.${tailnet}`;
  const hosts = [snapshot(alias, at)];

  f.holds(hold(worker));
  for (const selected of [alias, undefined]) {
    const { rows, status } = view(f, hosts, at, selected);
    assert.equal(rows[0]?.state, 'excluded', JSON.stringify(rows));
    assert.deepEqual(rows[0].hold, { kind: 'full', reason: 'Battery fault', source: 'device owner (device)' });
    assert.equal(rows[0].host, alias);
    assert.match(rows[0].reason, reason);
    assert.equal(status, 0);
  }

  const malformed = `fixture user@${worker}.${tailnet}`;
  const result = view(f, [snapshot(malformed, at)], at, malformed);
  assert.deepEqual(result, { status: 2, rows: [
    { host: malformed, task, state: 'unknown', reason: 'host identity not confirmed' },
  ] });

  f.holds();
  assert.partialDeepStrictEqual(view(f, hosts, at, alias).rows[0], {
    host: alias, state: 'unknown', reason: 'malformed host card',
  });
  assert.deepEqual(f.contacted(), []);
});

test('fleet view uses current sync time even when the saved snapshot clock would pass', (t) => {
  const f = fixture(t);
  const at = Date.now() - 3 * 60 * 60_000;
  f.staleSync(at);
  const { rows, status } = view(f, [snapshot(worker, at), snapshot(thisHost, at)], at);
  assert.deepEqual(rows.map(({ state }) => state), ['unknown', 'unknown']);
  for (const row of rows) assert.match(row.reason, unknown);
  assert.equal(status, 2);
  assert.deepEqual(f.contacted(), []);
});

test('fleet view keeps a healthy but unconfirmed identity unknown', (t) => {
  const f = fixture(t);
  const at = Date.now();
  const { rows, status } = view(f, [snapshot('saved-alias', at)], at);
  assert.equal(rows[0].state, 'unknown');
  assert.match(rows[0].reason, unconfirmed);
  assert.equal(status, 2);
  assert.deepEqual(f.contacted(), []);
});

for (const outcome of ['held', 'unknown', 'unconfirmed']) {
  test('brief refuses saved admission when ' + outcome + ' while assigned work continues', (t) => {
    const f = fixture(t);
    const at = iso(Date.now());
    const host = `fixture-user@${worker.toUpperCase()}.${tailnet}`;
    const admission = { host, projectPresent: true, author: 0, reviewer: 0 };
    const authority = { sourceThreadId: 'running', quote: 'Fixture approval' };
    const file = f.save('brief.json', {
      observedAt: at,
      rows: [{ id: 'assigned', threadId: 'running', admission, authority,
        statusLine: 'axstack-status/1 spec=assigned@first state=active prs=- wait=- hold=- next=Continue',
      }, { id: 'unassigned', admission, authority }],
      threads: [{ id: 'running', state: 'running', messages: [authority.quote] }], prs: [], events: [], watches: [],
    });
    const check = () => f.json('brief/fleet.mjs', ['facts', '--snapshot', file, '--now', at]);
    const before = check();
    assert.equal(before.status, 0);
    assert.equal(before.rows[1].terms.admission.value, 'pass');
    if (outcome === 'held') f.holds(hold(worker, 'light'));
    if (outcome === 'unknown') f.forgetHolds();
    if (outcome === 'unconfirmed') f.manifest([thisHost]);
    const after = check();
    assert.deepEqual(after.rows[0], before.rows[0]);
    assert.deepEqual(after.rows[0].terms.admission, { value: 'n/a', detail: '-' });
    assert.equal(after.rows[1].terms.admission.value, outcome === 'held' ? 'fail' : 'unknown');
    assert.match(after.rows[1].terms.admission.detail, { held: reason, unknown, unconfirmed }[outcome]);
    assert.equal(after.status, 2);
    assert.deepEqual(f.contacted(), []);
  });
}

for (const kind of ['full', 'light', 'unknown']) {
  test('local host check changes only placement facts when ' + kind, (t) => {
    const f = fixture(t);
    f.save(`.config/axstack/context/hosts/${thisHost}.md`,
      `---\nhost: ${thisHost}\nrole: fixture\nsummary: Diagnostic fixture\naccepts: ${task}\n---\nFixture host card.\n`);
    for (const name of ['id', 'ls']) symlinkSync('/usr/bin/' + name, join(f.env.PATH, name));
    f.stub('pgrep', 'exit 1');
    f.stub('nproc', 'echo 4');
    f.stub('tr', `if [ "$(/usr/bin/readlink /proc/$$/fd/0)" = /proc/meminfo ]; then
  printf '%s\\n' 'MemTotal: 16777216 kB' 'MemAvailable: 12582912 kB'
else
  exec /usr/bin/tr "$@"
fi`);
    // Keep host.mjs' baseline commands local, including its identity checks.
    symlinkSync(process.execPath, join(f.env.PATH, 'node'));
    f.stub('git', 'exit 1');
    f.stub('gh', 'if [ "$1" = api ]; then echo fixture; else echo "account fixture"; fi');
    const check = () => f.json('fleet/host.mjs', []);
    const before = check();
    const baseline = before.groups.capability;
    assert.equal(baseline.placement[task].state, 'eligible', JSON.stringify(baseline));
    assert.equal(baseline.observation.facts['mem.available.kib'].value, 12 * 1024 ** 2);
    if (kind === 'unknown') f.forgetHolds();
    else f.holds(hold(thisHost, kind));
    const after = check();
    const result = after.groups.capability;
    const measured = ({ facts }) => facts.filter(({ name }) => !name.startsWith('placement.'));
    const values = ({ facts }) => Object.fromEntries(Object.entries(facts)
      .map(([name, { state, value }]) => [name, { state, value }]));
    assert.deepEqual(measured(result), measured(baseline));
    assert.deepEqual(values(result.observation), values(baseline.observation));
    assert.deepEqual(result.card, baseline.card);
    assert.deepEqual(Object.keys(result.placement), Object.keys(baseline.placement));
    const verdicts = [result.placement[task], ...Object.entries(result.placement)
      .filter(([name]) => name !== task).map(([, verdict]) => verdict)];
    for (const { state, reason: why } of verdicts) {
      assert.equal(state, kind === 'unknown' ? 'unknown' : 'excluded');
      assert.match(why, kind === 'unknown' ? unknown : reason);
    }
    assert.equal(after.status, before.status);
    assert.deepEqual(f.contacted(), []);
  });
}

function placementFixture(now, records = [], name = 'session') {
  const identity = (host) => ({ host, environmentId: host + '-env', projectId: host + '-project' });
  const local = { ...identity(thisHost), checkoutPath: '/scratch/origin' };
  const peer = identity(worker);
  const checkoutPath = '/scratch/worker';
  const iso = (offset) => new Date(now + offset).toISOString();
  const provider = { providerInstanceId: 'fixture-codex', lab: 'openai', quotaPoolId: 'openai' };
  const target = { role: 'axstack-scout', model: 'gpt-6.3-astra', options: {}, runtimeMode: 'full-access' };
  const driver = { environmentId: local.environmentId, projectId: local.projectId,
    threadId: 'driver-' + name, runId: 'driver-run', batch: 'fixture-batch' };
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
  const placementPolicy = policy;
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

function rank(f, input, at) {
  const report = derivePlacement({ ...input, now: at });
  assert.equal(report.hold, null);
  const file = f.save('rank-input.json', report.evidence);
  const ranked = f.json('fleet/load.mjs', ['--local', thisHost, '--placement-evidence', file]);
  assert.equal(ranked.status, 0, JSON.stringify(ranked.placement));
  assert.deepEqual(ranked.placement.routes.map(({ host }) => host), [worker]);
  return { report, ranked, at: Date.parse(ranked.generatedAt) };
}

for (const change of ['prepare', 'target', 'local', 'unknown', 'unconfirmed']) {
  test('direct admission rechecks current holds against a saved rank at ' + change, async (t) => {
    const f = fixture(t);
    const oldHome = process.env.HOME;
    process.env.HOME = f.home;
    t.after(() => {
      if (oldHome === undefined) delete process.env.HOME;
      else process.env.HOME = oldHome;
    });
    const exercise = async (name) => {
      const at = Date.now();
      let clock = at - 200;
      const admission = createPlacementAdmission(() => clock);
      const input = (when, records) => placementFixture(when, records, name);
      const { records, request, save } = placementRecords(input(at), at);
      const first = rank(f, input(at, records), at);
      clock = first.at;
      if (name === 'prepare') {
        f.holds(hold(worker));
        assert.equal(admission.prepare(first.report, first.ranked, request), false);
        return null;
      }
      f.holds(hold(thisHost, 'light'));
      assert.equal(admission.prepare(first.report, first.ranked, request), true);
      await delay(110);
      const later = Date.now();
      const second = rank(f, input(later, [...records, save(first.at)]), later);
      clock = second.at;
      return () => admission.consume(second.report, second.ranked, request);
    };
    if (change === 'local') {
      const consumeLight = await exercise('light-control');
      assert.equal(consumeLight(), true, 'a light local hold allows placing work on a peer');
      assert.equal(consumeLight(), false, 'a successful consume spends the admission');
    }
    const consume = await exercise(change);
    if (!consume) return;
    if (change === 'target') f.holds(hold(worker));
    if (change === 'local') f.holds(hold(thisHost));
    if (change === 'unknown') f.forgetHolds();
    if (change === 'unconfirmed') f.manifest([thisHost]);
    assert.equal(consume(), false);
    f.holds();
    f.manifest();
    assert.equal(consume(), false, 'a refusal spends the admission');
    assert.deepEqual(f.contacted(), Array(change === 'local' ? 4 : 2).fill(worker));
  });
}

async function startSession(t, f) {
  const child = spawn(process.execPath, [entry('reserve/placement-session.mjs')], {
    cwd: f.home, env: f.env, stdio: ['pipe', 'pipe', 'pipe'], timeout: 6000,
  });
  t.after(() => child.kill());
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function answer(op) {
    const line = await lines.next();
    assert.equal(line.done, false, stderr || 'session closed before its response');
    const result = JSON.parse(line.value);
    assert.equal(result.op, op);
    assert.equal(result.grantsAuthority, false);
    return result;
  }
  assert.equal((await answer('ready')).ok, true);
  return {
    send(op, input, request) {
      child.stdin.write(JSON.stringify({ op, input, request }) + '\n');
      return answer(op);
    },
    async finish(code) {
      child.stdin.end();
      assert.equal((await answer('exit')).ok, code === 0);
      assert.deepEqual(await closed, [code, null], stderr);
    },
  };
}

for (const change of ['target', 'local', 'unknown']) {
  test('placement session explains a late ' + change + ' hold refusal', { timeout: 8000 }, async (t) => {
    const f = fixture(t);
    const session = await startSession(t, f);
    await delay(110);
    const at = Date.now();
    const { records, request, save } = placementRecords(placementFixture(at), at);
    f.holds(hold(thisHost, 'light'));
    const prepared = await session.send('prepare', placementFixture(at, records), request);
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    assert.equal(prepared.exitCode, 0);
    const saved = save(Date.now());
    if (change === 'target') f.holds(hold(worker));
    if (change === 'local') f.holds(hold(thisHost));
    if (change === 'unknown') f.forgetHolds();
    await delay(110);
    const input = placementFixture(Date.now(), [...records, saved]);
    const consumed = await session.send('consume', input, request);
    assert.equal(consumed.ok, false, JSON.stringify(consumed));
    assert.equal(consumed.exitCode, 2);
    assert.match(consumed.hold, { target: reason, local: /this machine is fully held/, unknown }[change]);
    if (change !== 'local') assert.deepEqual(f.contacted(), [worker]);
    f.holds(hold(thisHost, 'light'));
    const repeat = await session.send('consume', input, request);
    assert.equal(repeat.ok, false, 'clearing a hold does not revive the prepared request');
    await session.finish(2);
  });
}
