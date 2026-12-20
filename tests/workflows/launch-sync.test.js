import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';
import { ACTIVE_PLACEMENT_STATUSES } from '../../skills/axstack/scripts/placement-capacity.js';
import { modelFamily } from '../../skills/axstack/scripts/model-binding.js';
import { isSavedAttempt } from '../../skills/axstack/scripts/remote-reconcile.js';
import { assertAllowed } from '../../skills/axstack/scripts/quota-pick.js';
import { account, agy, catalogs, hub, iso, NOW, scoped, settings, weekly } from './quota-fixtures.js';

// The launch re-check sync: t3-runtime.md step 4 tells a parent to run these, in this order, on every return.
const root = `${import.meta.dir}/../..`;
const scripts = `${root}/skills/axstack/scripts`;
const placementPath = `${root}/skills/axstack/references/worker-placement.md`;

// Synthetic ids in the captured T3 formats (see launch-check.test.js).
const SUFFIX = 'delegated-task:command%3Amcp%3Aparent-0001%3Adelegate-task%3Achild-0001';
const TASK = `node:${SUFFIX}`;
const THREAD = `thread:${SUFFIX}`;
const ENV = '00000000-0000-4000-8000-000000000001';
const LINK = `t3-thread://v2/${ENV}/${THREAD}`;
const RUN = (n) => `run:thread:${encodeURIComponent(THREAD)}:ordinal:${n}`;

const request = () => ({
  taskId: TASK, childThreadId: THREAD, parentWorktreePath: '/fixture/parent',
  environmentId: ENV, projectId: 'project-0001', runtimeMode: 'full-access',
  delegateArgs: {
    role: 'implementation', isolation: 'worktree',
    target: { providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: { thought_level: 'high' } },
  },
});
const runRow = (n, status) => ({
  runId: RUN(n), ordinal: n, status, providerInstanceId: 'antigravity', model: 'gemini-4-neon', executedModel: 'gemini-4-neon-high',
});
const projection = () => ({
  task: {
    taskId: TASK, childThreadId: THREAD, link: LINK, status: 'running', workState: 'working', latestTerminalStatus: null,
    providerInstanceId: 'antigravity', model: 'gemini-4-neon', executedModel: 'gemini-4-neon-high',
    options: [{ id: 'thought_level', value: 'high' }],
  },
  thread: {
    thread: {
      threadId: THREAD, projectId: 'project-0001', link: LINK, status: 'running', latestRunId: RUN(2), activeRunId: RUN(2),
      runCount: 2, providerInstanceId: 'antigravity', model: 'gemini-4-neon', runtimeMode: 'full-access', worktreePath: '/fixture/child',
    },
    recentRuns: [runRow(2, 'running'), runRow(1, 'completed')],
  },
});
// The child launched into the wrong project.
const mismatched = () => {
  const p = projection();
  p.thread.thread.projectId = 'project-0002';
  return p;
};
// The read after task_cancel: every source shows the child stopped.
const stopped = () => {
  const p = mismatched();
  Object.assign(p.task, { status: 'cancelled', workState: 'result_available', latestTerminalStatus: 'cancelled' });
  Object.assign(p.thread.thread, { status: 'cancelled', activeRunId: null });
  p.thread.recentRuns[0].status = 'cancelled';
  return p;
};

function run(script, args) {
  const result = Bun.spawnSync([process.execPath, `${scripts}/${script}`, ...args], { stdout: 'pipe', stderr: 'pipe' });
  const output = result.stdout.toString();
  let report = null;
  try { report = JSON.parse(output); } catch { /* non-JSON output stays null */ }
  return { code: result.exitCode, report, error: result.stderr.toString() };
}

// The parent's side of the sync, run through the real CLIs: compare, and on a fail
// verify the cancellation the parent made and record an open decision naming the task.
function launchSync(dir, launched, afterCancel) {
  const file = (name, value) => {
    writeFileSync(`${dir}/${name}.json`, JSON.stringify(value));
    return `${dir}/${name}.json`;
  };
  const store = `${dir}/decisions.json`;
  const compared = run('launch-check.js', ['compare', '--request', file('request', request()),
    '--projection', file('launched', launched), '--json']);
  if (compared.code === 0) return { store, compared };
  const taskId = compared.report?.cancel?.taskId;
  const cancelled = run('launch-check.js', ['verify-cancel', '--projection', file('stopped', afterCancel),
    '--task', taskId, '--json']);
  const decision = {
    id: 'launch-mismatch-child-0001', state: 'open', summary: `Cancelled ${taskId} after a launch mismatch`,
    source: LINK, scope: 'launch-recheck', revision: 'first',
  };
  const recorded = run('decision-record.js', ['record', '--file', store,
    '--input', file('decision', { decisions: [decision] }), '--json']);
  return { store, compared, cancelled, recorded };
}

const tempDir = () => makeTempDir(`${process.env.AXSTACK_TEST_TMP_ROOT ?? process.env.TMPDIR ?? '/tmp'}/axstack-launch-sync-`);

const guideText = () => readFileSync(placementPath, 'utf8');
const section = (text, heading) => text.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? '';
// Fences may sit indented inside a list item; strip that indent from the body.
const blocks = (text, lang) => [...text.matchAll(new RegExp('^( *)```' + lang + '\\n([\\s\\S]*?)\\n\\1```', 'gm'))]
  .map(([, indent, body]) => body.split('\n').map((line) => line.slice(indent.length)).join('\n'));
const jsonBlocks = (text) => blocks(text, 'json').map((body) => JSON.parse(body));
const procedure = () => section(guideText(), 'Driver procedure');

test('placement guide names only shipped scripts and no private paths', () => {
  const guide = guideText();
  const named = [...guide.matchAll(/scripts\/([a-z-]+\.js)/g)].map(([, file]) => file);
  expect(named).toContain('placement-session.js');
  for (const file of new Set(named)) expect([file, existsSync(`${scripts}/${file}`)]).toEqual([file, true]);
  expect(guide).not.toMatch(/\/root\/|~\/\.local\/state|activation-driver|\.claude/);
});

const guardRecipe = () => {
  const [start, request, close] = blocks(procedure(), 'bash');
  return { start, request, close };
};
// Absolute bash, so that the missing-CLI case can run with PATH limited to the fixture bin.
const BASH = Bun.which('bash');
function runRecipe(script, withCli = true) {
  const dir = tempDir();
  mkdirSync(`${dir}/bin`);
  if (withCli) {
    writeFileSync(`${dir}/bin/axstack`, '#!/bin/sh\nexit 3\n');
    chmodSync(`${dir}/bin/axstack`, 0o755);
  }
  const bunDir = process.execPath.slice(0, process.execPath.lastIndexOf('/'));
  // Without a CLI, PATH holds only the fixture bin, because Bun's own directory can hold axstack.
  const path = withCli ? `${dir}/bin:${bunDir}:/usr/bin:/bin` : `${dir}/bin`;
  const result = Bun.spawnSync([BASH, '-c', script], {
    stdout: 'pipe', stderr: 'pipe', timeout: 60_000,
    env: { PATH: path, HOME: dir, TMPDIR: dir, SKILLS: `${root}/skills` },
  });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString(), timedOut: result.exitedDueToTimeout === true };
}

test('documented guard recipe drives the shipped guard and closes it cleanly', () => {
  const { start, request, close } = guardRecipe();
  for (const part of [start, request, close]) expect(part).toBeDefined();
  const run = runRecipe([start, `printf '%s\\n' '{"op":"rank","input":{}}' >"$d/line"`, request,
    'printf "REPLY %s\\n" "$(cat "$d/line.reply")"', close, 'printf "STATUS %s D %s\\n" "$status" "$d"',
    'kill -0 "$pid" 2>/dev/null || echo GONE'].join('\n'));
  expect(run.code, run.err).toBe(0);
  const reply = JSON.parse(run.out.match(/^REPLY (.*)$/m)[1]);
  expect(reply).toMatchObject({ op: 'rank', ok: false, grantsAuthority: false });
  expect(run.out).toMatch(/^STATUS 0 D /m);
  expect(existsSync(run.out.match(/^STATUS 0 D (.*)$/m)[1])).toBe(false);
  expect(run.out).toContain('GONE');
});

test('documented guard recipe fails closed without a CLI or after the guard exits', () => {
  const { start, request } = guardRecipe();
  expect(BASH).toStartWith('/');
  const missing = runRecipe(`echo SHELL_UP\n${start}\necho STARTED`, false);
  expect(missing.out).toMatch(/^SHELL_UP$/m);
  expect(missing.code).not.toBe(0);
  expect(missing.out).not.toMatch(/^STARTED$/m);
  expect(missing.timedOut).toBe(false);
  const dead = runRecipe([start, 'echo "D=$d"', 'kill "$pid"; wait "$pid" || true',
    `printf '%s\\n' '{"op":"rank","input":{}}' >"$d/line"`, request, 'echo SENT'].join('\n'));
  expect(dead.code).not.toBe(0);
  expect(dead.out).not.toContain('SENT');
  expect(dead.timedOut).toBe(false);
  expect(existsSync(dead.out.match(/^D=(.*)$/m)[1])).toBe(false);
});

test('guide launch-check modes are accepted by the shipped CLI', () => {
  const text = procedure();
  const modes = [...new Set([...text.matchAll(/launch-check\.js ([a-z-]+)/g)].map(([, mode]) => mode))];
  expect(modes).toEqual(expect.arrayContaining(['compare-initial', 'compare-final', 'verify-remote-cancel']));
  for (const mode of modes) {
    const result = Bun.spawnSync([process.execPath, `${scripts}/launch-check.js`, mode,
      '--request', `${root}/missing-request`, '--projection', `${root}/missing-projection`],
    { stdout: 'pipe', stderr: 'pipe' });
    expect([mode, result.stderr.toString()]).not.toEqual([mode, expect.stringMatching(/expected compare or cancel mode/)]);
  }
});

test('documented fleet view call and snapshot shape pass the shipped CLI', () => {
  const text = procedure();
  const command = blocks(text, 'sh').flatMap((body) => body.split('\n'))
    .find((line) => line.trimStart().startsWith('axstack fleet view'));
  expect(command).toBeDefined();
  const snapshot = jsonBlocks(text).find((block) => Array.isArray(block.hosts) && Array.isArray(block.rows));
  expect(snapshot).toBeDefined();
  const now = Date.now() - 1_000;
  for (const { observation } of snapshot.hosts) {
    observation.observedAt = now;
    for (const fact of Object.values(observation.facts)) fact.observedAt = now;
  }
  const [{ card }] = snapshot.hosts;
  const dir = tempDir();
  writeFileSync(`${dir}/snapshot.json`, JSON.stringify(snapshot));
  const values = { SNAPSHOT: `${dir}/snapshot.json`, CLASS: card.accepts[0], HOST: card.host };
  const args = command.trim().split(/\s+/).slice(1)
    .map((arg) => arg.replace(/^"\$(\w+)"$/, (_, name) => values[name]));
  const result = Bun.spawnSync([process.execPath, `${root}/bin/axstack.js`, ...args], { stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(JSON.parse(result.stdout.toString()).rows).toEqual([
    { host: card.host, task: card.accepts[0], state: 'eligible', reason: 'required facts observed' }]);
});

test('input map matches the installed live placement schema', () => {
  const map = jsonBlocks(procedure()).find((block) => block.trustedOrigin);
  expect(map).toBeDefined();
  expect(Object.keys(map).sort()).toEqual(['classObservations', 'driver', 'evidence', 'forReservation',
    'history', 'live', 'nonRepositories', 'trustedOrigin', 'verifiedRuns']);
  expect(Object.keys(map.driver).sort()).toEqual(['batch', 'environmentId', 'projectId', 'runId', 'threadId']);
  expect(Object.keys(map.live).sort()).toEqual(['hosts', 'origin', 'quota']);
  expect(map.evidence.schemaVersion).toBe(1);
  expect(Object.keys(map.evidence).sort()).toEqual(['local', 'routes', 'schemaVersion', 'work']);
  expect(Object.keys(map.history).sort()).toEqual(['boundary', 'pages']);
  expect(Object.keys(map.history.boundary).sort()).toEqual(['itemId', 'observedAt', 'position']);
  const [host] = map.live.hosts;
  const [page] = host.scans[0];
  expect(Object.keys(page.request).sort()).toEqual(['allProjects', 'cursor', 'environmentId',
    'includeSubagents', 'limit', 'statuses']);
  expect(page.request.statuses).toEqual([...ACTIVE_PLACEMENT_STATUSES]);
  expect(host.scans).toHaveLength(2);
  expect(Object.keys(map.live.origin).sort()).toEqual(['environmentId', 'grant', 'project', 'receivedAt',
    'run', 'sentAt', 'thread']);
  expect(map.live.origin.grant).toMatchObject({ createdBy: 'agent', creationSource: 'mcp',
    type: 'user_message', visibility: 'local', status: 'completed', textTruncated: false });
  expect(Object.keys(map.live.quota).sort()).toEqual(['host', 'receivedAt', 'sentAt', 'status']);
  const origin = map.trustedOrigin;
  expect(origin.remoteWriters).toBe(false);
  expect(origin.maxPlacementWorkersPerHost).toBeLessThanOrEqual(1);
  expect(origin.maxPlacementWorkersFleet).toBeLessThanOrEqual(2);
  expect(origin.maxTotalActiveRunsPerLab).toBeLessThanOrEqual(4);
  expect(origin.maxTotalActiveRunsPerSharedPool).toBeLessThanOrEqual(4);
  for (const key of Object.keys(map.driver)) expect(origin).toHaveProperty(key);
  const [route] = map.evidence.routes;
  expect(route.binding.isolation).toBe('shared');
  // tools/axnet-load/placement-evidence.js: a reviewer needs high effort outside every writer lab.
  const family = modelFamily(route.binding.model);
  const lab = family === 'codex' ? 'openai' : family;
  expect(route.binding.lab).toBe(lab);
  expect(Object.values(route.binding.options)).toEqual(['high']);
  expect(map.evidence.work.target.options).toEqual(route.binding.options);
  expect(map.evidence.work.target.model).toBe(route.binding.model);
  expect(map.evidence.work.writerLabs.length).toBeGreaterThan(0);
  expect(map.evidence.work.writerLabs).not.toContain(lab);
  expect(map.evidence.work.scope.requiredHead).not.toBe(map.evidence.work.scope.base);
  // Production dispatch policy, not only family and effort.
  const { role, model, options } = map.evidence.work.target;
  expect(() => assertAllowed({ model, options }, role)).not.toThrow();
  expect(() => assertAllowed({ model: 'gpt-6.2-sol', options }, role)).toThrow();
  expect(route.dispatch.source).toBe('axstack-dispatch');
  expect(map.evidence.work.target.role).not.toBe('axstack-author');
  expect(Object.keys(map.classObservations[0]).sort()).toEqual(['clock', 'environmentId', 'host', 'observation']);
  expect(JSON.stringify(map)).not.toMatch(/"now"|"slots"|"quotaPools"/);
});

// Real dispatch CLI over fixture settings, usage and catalogs with a temporary HOME.
function dispatchCli() {
  const dir = tempDir();
  mkdirSync(`${dir}/caches`);
  writeFileSync(`${dir}/settings.json`, JSON.stringify(settings()));
  writeFileSync(`${dir}/usage.json`, JSON.stringify([hub([account('c1', 'claudeAgent', [weekly(30), scoped('Fable', 20)]),
    account('x1', 'codex', [weekly(20, 84, 'primary')])]), agy({ neonWeekly: 0.7 })]));
  for (const c of catalogs([])) writeFileSync(`${dir}/caches/${c.instanceId}.json`, JSON.stringify(c));
  return (...args) => {
    const result = Bun.spawnSync([process.execPath, `${scripts}/dispatch.js`, ...args, '--settings', `${dir}/settings.json`,
      '--usage-file', `${dir}/usage.json`, '--catalog-dir', `${dir}/caches`, '--now', iso(NOW), '--json'],
    { stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir } });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return JSON.parse(result.stdout.toString());
  };
}
const tableRows = (text, header) => {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`| ${header} | Field |`));
  if (start < 0) return [];
  const rows = [];
  for (const line of lines.slice(start + 2)) {
    const row = line.match(/^\| `([\w.]+)` \| `([\w.]+)` \|$/);
    if (!row) break;
    rows.push([row[1], row[2]]);
  }
  return rows;
};
const mapRows = (rows, root, seat) => Object.fromEntries(rows.map(([from, to]) => {
  const [source, path] = from.startsWith('seat.') ? [seat, from.slice(5)] : [root, from.slice(1)];
  return [to, path.split('.').reduce((value, key) => value?.[key], source)];
}));
const seatAttempt = (mapped, { writerLabs = [], head = 'b'.repeat(40) } = {}) => ({
  schemaVersion: 1, attemptId: 'attempt-1', clientRequestId: 'client-1', marker: 'marker-1',
  savedAt: new Date().toISOString(), parent: { environmentId: 'env-io', threadId: 'driver', runId: 'run-1' },
  target: { environmentId: 'env-peer', projectId: 'project-peer', providerInstanceId: mapped.providerInstanceId,
    model: mapped.model, options: mapped.options, runtimeMode: 'full-access', isolation: mapped.isolation,
    role: mapped['attempt.target.role'], label: 'Peer seat', projectPath: '/scratch/peer/axstack' },
  inputs: { grantId: 'grant-item', briefSha256: 'a'.repeat(64), repository: 'owner/axstack',
    base: 'b'.repeat(40), head, paths: ['src/first.js'] },
  writerLabs,
});

test('flat picks map reviewer, read-only verifier and sweeper from the real dispatch CLI', () => {
  const text = procedure();
  const flat = tableRows(text, 'Flat pick path');
  expect(flat.map(([, to]) => to)).not.toContain('runtimeMode');
  const dispatch = dispatchCli();
  for (const [args, delegateRole] of [[['--role', 'axstack-reviewer', '--author-lab', 'claude', '--round', '1'], 'review'],
    [['--role', 'axstack-verifier', '--mode', 'browser'], 'test'], [['--role', 'axstack-sweeper', '--tokens', '5000'], 'general']]) {
    const out = dispatch(...args);
    const mapped = mapRows(flat, out);
    expect([args[1], Object.values(mapped).every((value) => value !== undefined)]).toEqual([args[1], true]);
    expect(mapped).toMatchObject({ role: out.role, lab: out.lab, quotaPoolId: out.lab, isolation: 'shared',
      'attempt.target.role': delegateRole });
    expect(() => assertAllowed({ model: mapped.model, options: mapped.options }, mapped.role)).not.toThrow();
    const review = delegateRole === 'review' ? { writerLabs: ['claude'], head: 'c'.repeat(40) } : {};
    expect([args[1], isSavedAttempt(seatAttempt(mapped, review))]).toEqual([args[1], true]);
  }
  expect(mapRows(flat, dispatch('--council')).lab).toBeUndefined();
});

test('panel seats map from the root role and each real seat through the shipped checker', () => {
  const text = procedure();
  const panel = tableRows(text, 'Panel seat path');
  expect(panel.length).toBeGreaterThan(0);
  const dispatch = dispatchCli();
  for (const out of [dispatch('--role', 'axstack-scout', '--tokens', '80000'), dispatch('--council')]) {
    expect(out).not.toHaveProperty('lab');
    for (const seat of [...out.proposals, ...out.judges]) {
      const mapped = mapRows(panel, out, seat);
      expect(Object.values(mapped).every((value) => value !== undefined)).toBe(true);
      expect(mapped).toMatchObject({ role: out.role, lab: seat.lab, quotaPoolId: seat.lab, isolation: 'shared',
        options: seat.delegateArgs.target.options, 'attempt.target.role': seat.delegateArgs.role });
      // A review seat without writer labs and a distinct head is rejected, so it needs the reviewer rules.
      expect(isSavedAttempt(seatAttempt(mapped))).toBe(seat.delegateArgs.role !== 'review');
    }
  }
});

test('guide save attempt mapping passes the shipped checker', () => {
  const map = jsonBlocks(procedure()).find((block) => block.trustedOrigin);
  const { lab, quotaPoolId, ...binding } = { ...map.evidence.routes[0].binding,
    environmentId: 'env-peer', projectId: 'project-peer', providerInstanceId: 'codex-peer' };
  expect([lab, quotaPoolId]).toEqual(['openai', 'openai']);
  const repo = 'github.com/owner/axstack';
  const attempt = (change = {}) => ({
    schemaVersion: 1, attemptId: 'attempt-1', clientRequestId: 'client-1', marker: 'marker-1',
    savedAt: new Date().toISOString(), parent: { environmentId: 'env-io', threadId: 'driver', runId: 'run-1' },
    target: { ...binding, role: 'review', label: 'Review peer', projectPath: '/scratch/peer/axstack' },
    inputs: { grantId: 'grant-item', briefSha256: 'a'.repeat(64), repository: repo.split('/').slice(1).join('/'),
      base: 'b'.repeat(40), head: 'c'.repeat(40), paths: ['src/first.js'] },
    writerLabs: map.evidence.work.writerLabs, ...change,
  });
  expect(isSavedAttempt(attempt())).toBe(true);
  expect(isSavedAttempt(attempt({ savedAt: String(Date.now()) }))).toBe(false);
  expect(isSavedAttempt(attempt({ inputs: { ...attempt().inputs, repository: repo } }))).toBe(false);
});

const walkJson = (value, keys = [], strings = []) => {
  if (typeof value === 'string') strings.push(value);
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) { keys.push(key); walkJson(child, keys, strings); }
  }
  return { keys, strings };
};
const PRIVATE_KEY = /environment|thread|project|host|account|email|path|link|url|task|model|repo/i;
const PRIVATE_TEXT = /:\/\/|^[~/]|\/[\w.-]+\/|@|[0-9a-f]{8}-[0-9a-f]{4}|^[0-9a-f]{40}$/i;

test('assignment records capture decisions and outcomes privately and apart from placement records', () => {
  const week = section(guideText(), 'Week-one measurement');
  const records = jsonBlocks(week).filter((block) => block.schema === 'axstack-assignment/1');
  expect([...new Set(records.map(({ phase }) => phase))].sort()).toEqual(['decision', 'outcome']);
  for (const record of records) {
    // placement-reserve.js treats only axstack-placement schemas as placement records.
    expect(record.schema).not.toMatch(/^axstack-placement(?:\/|$)/);
    expect(JSON.stringify(record)).not.toMatch(/"schema"\s*:\s*"axstack-placement(?:\/|")/);
    const { keys, strings } = walkJson(record);
    expect(keys.filter((key) => PRIVATE_KEY.test(key))).toEqual([]);
    expect(strings.filter((text) => PRIVATE_TEXT.test(text))).toEqual([]);
    expect(JSON.stringify(record).length).toBeLessThan(512);
  }
  const decisions = records.filter(({ phase }) => phase === 'decision');
  expect(new Set(decisions.map(({ route }) => route))).toEqual(new Set(['peer', 'local', 'held']));
  expect(new Set(decisions.map(({ stage }) => stage))).toEqual(new Set(['before-rank', 'rank', 'recheck']));
  const recheck = decisions.find(({ stage }) => stage === 'recheck');
  expect(decisions.some((d) => d.stage === 'rank' && d.key === recheck.key)).toBe(true);
  const outcome = records.find(({ phase }) => phase === 'outcome');
  for (const key of ['start', 'finish']) {
    expect(outcome[key]).toHaveLength(2);
    expect(outcome[key][1] - outcome[key][0]).toBeGreaterThanOrEqual(0);
    expect(outcome[key][1] - outcome[key][0]).toBeLessThanOrEqual(1000);
  }
  for (const key of ['dest', 'clock', 'rankMs', 'verifyMs', 'result', 'partial']) expect(outcome).toHaveProperty(key);
});

test('week-one report counts each assignment once from the verified rollout instant', () => {
  const week = section(guideText(), 'Week-one measurement');
  const report = jsonBlocks(week).find((block) => block.schema === 'axstack-assignment-week/1');
  expect(report).toBeDefined();
  expect(Date.parse(report.window.to) - Date.parse(report.window.from)).toBe(7 * 86_400_000);
  const { assignments, held } = report;
  expect(assignments.total).toBe(assignments.peer + assignments.local + assignments.held);
  expect(held.beforeRank + held.rank + held.recheck).toBe(assignments.held);
  const sum = (counts) => Object.values(counts).reduce((total, n) => total + n, 0);
  expect(sum(held.reasons)).toBe(assignments.held);
  expect(sum(report.outcomes)).toBe(assignments.peer + assignments.local);
  expect(report.clock.partial).toBeLessThanOrEqual(assignments.peer + assignments.local);
  for (const key of ['rechecks', 'outcomes', 'duplicates', 'clock', 'overlap', 'overheadMs', 'remoteWriters']) {
    expect(report).toHaveProperty(key);
  }
  expect(report.overheadMs).toHaveProperty('total');
  expect(report.outcomes).toHaveProperty('unknown');
  expect(report.overlap.strict + report.overlap.unproven).toBe(report.overlap.pairs);
  expect(report.remoteWriters).toBe(0);
  const { keys, strings } = walkJson(report);
  expect(keys.filter((key) => PRIVATE_KEY.test(key))).toEqual([]);
  expect(strings.filter((text) => PRIVATE_TEXT.test(text))).toEqual([]);
});

test('a mismatched launch is cancelled, verified and left as an open decision naming the task', () => {
  const dir = tempDir();
  const { store, compared, cancelled, recorded } = launchSync(dir, mismatched(), stopped());

  expect(compared.code, compared.error).toBe(2);
  expect(compared.report.terms.find((row) => row.term === 'project')?.state).toBe('fail');
  expect(compared.report.cancel).toEqual({ taskId: TASK, threadId: THREAD });

  expect(cancelled.code, cancelled.error).toBe(0);
  expect(cancelled.report.terms.map((row) => row.state)).toEqual(['pass', 'pass']);

  expect(recorded.code, recorded.error).toBe(0);
  expect(recorded.report.added).toEqual(['launch-mismatch-child-0001']);

  const resumed = run('decision-record.js', ['resume', '--file', store, '--previous', `${dir}/previous.json`, '--json']);
  expect(resumed.code, resumed.error).toBe(0);
  expect(resumed.report.pending).toEqual([
    { id: 'launch-mismatch-child-0001', state: 'open', summary: `Cancelled ${TASK} after a launch mismatch` },
  ]);
  expect([compared, cancelled, recorded, resumed].map((step) => step.report.grantsAuthority)).toEqual([false, false, false, false]);
});

test('a matching launch records nothing', () => {
  const dir = tempDir();
  const result = launchSync(dir, projection(), null);
  expect(result.compared.code, result.compared.error).toBe(0);
  expect(result.compared.report.cancel).toBeNull();
  expect(result.cancelled).toBeUndefined();
  expect(existsSync(result.store)).toBe(false);
});
