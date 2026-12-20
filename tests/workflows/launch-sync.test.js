import { expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';
import { ACTIVE_PLACEMENT_STATUSES } from '../../skills/axstack/scripts/placement-capacity.js';

// The launch re-check sync: t3-runtime.md step 4 tells a parent to run these, in this order, on every return.
const root = `${import.meta.dir}/../..`;
const scripts = `${root}/skills/axstack/scripts`;
const runtimePath = `${root}/skills/axstack/references/t3-runtime.md`;
const MAIN_RUNTIME_BYTES = 5395; // t3-runtime.md on main 81daec77c; the sync adds no net prose.
const placementPath = `${root}/skills/axstack/references/worker-placement.md`;
const ACTIVE_PLACEMENT =
  "keep writers on their driver's host, because remote writers lack transfer proof.";
const SYNC = [['launch-check.js', 'compare'], ['launch-check.js', 'verify-cancel'], ['decision-record.js', 'record']];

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

// Step 4 of the preflight list, up to the next section.
const stepFour = () => readFileSync(runtimePath, 'utf8').split('\n4. ')[1].split('\n## ')[0];

// The [script, mode] commands step 4 names in order; a bare mode belongs to the last named script.
function namedSync(text) {
  const steps = [];
  let script = null;
  for (const [, code] of text.matchAll(/`([^`]+)`/g)) {
    const [name, mode, ...rest] = code.split(' ');
    if (rest.length) continue;
    if (name.endsWith('.js')) {
      script = name;
      if (mode) steps.push([script, mode]);
    } else if (script && !mode && /^[a-z]+(-[a-z]+)+$/.test(name)) steps.push([script, name]);
  }
  return steps;
}

// Step 4 must order compare, then task_cancel, then verify-cancel, and record an open decision
// naming the task ID, so that a wrong launch never keeps running unnoticed.
function cancelsAndNamesTask(text) {
  const at = (needle) => text.indexOf(needle);
  const order = ['`launch-check.js compare`', '`task_cancel`', '`verify-cancel`', '`decision-record.js record`'].map(at);
  return order.every((i) => i >= 0) && order.every((i, k) => k === 0 || i > order[k - 1])
    && /`decision-record\.js record`[^.]*open[^.]*task ID/.test(text);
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

test('t3-runtime.md step 4 names compare, verify-cancel and record in order', () => {
  expect(namedSync(stepFour())).toEqual(SYNC);
  expect(stepFour()).toMatch(/`decision-record\.js record`[^.]*open[^.]*,\s+because\s+[^,.]+\./);
});

test('step 4 cancels a failed launch and names the task ID in the open decision', () => {
  const text = stepFour();
  expect(cancelsAndNamesTask(text)).toBe(true);
  // Regression evidence: each single deletion must make the check fail.
  for (const cut of ['`task_cancel`', 'task ID', '`verify-cancel`', '`launch-check.js compare`']) {
    expect([cut, cancelsAndNamesTask(text.replace(cut, ''))]).toEqual([cut, false]);
  }
});

test('the sync adds no net prose to t3-runtime.md', () => {
  expect(readFileSync(runtimePath).byteLength).toBeLessThanOrEqual(MAIN_RUNTIME_BYTES);
});

test('runtime guidance activates read-only placement and scopes local steps', () => {
  const runtime = readFileSync(runtimePath, 'utf8');
  expect(runtime).toContain('read-only workers by [placement](worker-placement.md)');
  expect(runtime).toContain(ACTIVE_PLACEMENT);
  expect(runtime).not.toContain('pending rollout');
  expect(runtime).toContain('`axstack load --json`');
  expect(runtime).toContain('project availability');
  expect(runtime).toContain('Follow delegate `next` without polling.');
  expect(runtime).toContain('`axstack quota status --json` once per local batch');
  expect(stepFour()).toContain('on local return `launch-check.js compare`');
  expect(runtime).toContain('Commit the required base before a local launch');
  expect(cancelsAndNamesTask(stepFour())).toBe(true);
});

const guideText = () => readFileSync(placementPath, 'utf8');
const section = (text, heading) => text.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? '';
const blocks = (text, lang) => [...text.matchAll(new RegExp('```' + lang + '\\n([\\s\\S]*?)\\n```', 'g'))]
  .map(([, body]) => body);
const jsonBlocks = (text) => blocks(text, 'json').map((body) => JSON.parse(body));
const procedure = () => section(guideText(), 'Driver procedure');

test('placement guide drives activation with shipped scripts and existing T3 tools', () => {
  const guide = guideText();
  expect(guide).toMatch(/^\*\*Active for eligible read-only workers\.\*\*/);
  expect(guide).not.toMatch(/inactive until rollout|keep unlinked/i);
  const steps = ['orchestrator_capabilities', 'axstack dispatch', 't3_environment_links',
    't3_project_list', 't3_thread_send', 'placement-session.js', '{"op":"ready"', 't3_thread_list',
    'axstack host check --json', 'axstack fleet view', 'axstack quota status --no-cache --json',
    'oldestCheckedAt', 'Send `rank`', 'Send `prepare`', 'Send `consume`', '`delegate_task`',
    'launch-check.js compare-initial', 'launch-check.js compare-final',
    'launch-check.js verify-remote-cancel'];
  const missing = [];
  let at = -1;
  for (const step of steps) {
    const next = procedure().indexOf(step, at + 1);
    if (next < 0) missing.push(step);
    else at = next;
  }
  expect(missing).toEqual([]);
  for (const phrase of ['remoteWriters: false', 'zero new submissions', 'exactly once',
    'Mixed installations', 'Rollback', 'no new telemetry', 'not a terminal', 'only on `io`',
    'Ardia', 'iosatellite', 'VOA', 'native', 'brief digest', 'immutable', 'schemaVersion 1',
    'schemaVersion 2', '60 seconds', 'parent-only']) expect([phrase, guide.includes(phrase)]).toEqual([phrase, true]);
  const named = [...guide.matchAll(/scripts\/([a-z-]+\.js)/g)].map(([, file]) => file);
  expect(named).toContain('placement-session.js');
  for (const file of new Set(named)) expect([file, existsSync(`${scripts}/${file}`)]).toEqual([file, true]);
  expect(guide).not.toMatch(/\/root\/|~\/\.local\/state|activation-driver|\.claude/);
});

test('session protocol omits now, waits for ready and refreshes captures before prepare and consume', () => {
  const text = procedure();
  for (const line of ['{"op":"rank","input":<derivePlacement input>}',
    '{"op":"prepare","input":<pre-save input>,"request":<exact delegate_task arguments>}',
    '{"op":"consume","input":<saved input>,"request":<the same delegate_task arguments>}']) {
    expect(text).toContain(line);
  }
  expect(text).not.toMatch(/"now"\s*:/);
  expect(text).toContain('[ -n "$AX" ]');
  expect(text).toContain('--cli "$AX"');
  expect(text).toMatch(/exit line[^.]*stop/i);
  expect(text).toMatch(/no other line between `prepare` and `consume`/);
  expect(text.indexOf('{"op":"ready"')).toBeLessThan(text.indexOf('{"op":"rank"'));
  const steps = text.slice(text.indexOf('{"op":"consume"') + 1);
  const at = (phrase) => steps.indexOf(phrase);
  const fresh = [...steps.matchAll(/new scans, origin, quota and history/g)].map(({ index }) => index);
  expect([at('Send `prepare`'), at('`save`'), at('Send `consume`')].every((i) => i > 0)).toBe(true);
  expect(fresh.some((i) => i < at('Send `prepare`'))).toBe(true);
  expect(fresh.some((i) => i > at('`save`') && i < at('Send `consume`'))).toBe(true);
});

test('remote verification uses remote launch-check modes and keeps local modes local', () => {
  const text = procedure();
  const modes = [...new Set([...text.matchAll(/launch-check\.js ([a-z-]+)/g)].map(([, mode]) => mode))];
  expect(modes).toEqual(expect.arrayContaining(['compare-initial', 'compare-final', 'verify-remote-cancel']));
  for (const mode of modes) {
    const result = Bun.spawnSync([process.execPath, `${scripts}/launch-check.js`, mode,
      '--request', `${root}/missing-request`, '--projection', `${root}/missing-projection`],
    { stdout: 'pipe', stderr: 'pipe' });
    expect([mode, result.stderr.toString()]).not.toEqual([mode, expect.stringMatching(/expected compare or cancel mode/)]);
  }
  const sentences = text.split(/(?<=\.)\s+/);
  for (const sentence of sentences.filter((s) => /`?verify-cancel`?|launch-check\.js compare(?![-\w])/.test(s))) {
    expect(sentence).toMatch(/local/i);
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
  expect(route.dispatch.source).toBe('axstack-dispatch');
  expect(map.evidence.work.target.role).not.toBe('axstack-author');
  expect(Object.keys(map.classObservations[0]).sort()).toEqual(['clock', 'environmentId', 'host', 'observation']);
  expect(JSON.stringify(map)).not.toMatch(/"now"|"slots"|"quotaPools"/);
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
  const phases = new Set(records.map(({ phase }) => phase));
  expect([...phases].sort()).toEqual(['decision', 'outcome']);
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
  expect(decisions.find(({ route }) => route === 'held')).toMatchObject({ stage: 'before-reserve' });
  const outcome = records.find(({ phase }) => phase === 'outcome');
  for (const key of ['start', 'finish']) {
    expect(outcome[key]).toHaveLength(2);
    expect(outcome[key][0]).toBeLessThanOrEqual(outcome[key][1]);
  }
  for (const key of ['rankMs', 'verifyMs', 'result']) expect(outcome).toHaveProperty(key);
  for (const phrase of ['unknown', 'partial', 'no new services', 'timers']) expect(week).toContain(phrase);
});

test('week-one report covers seven real days in aggregate counts without identities', () => {
  const week = section(guideText(), 'Week-one measurement');
  const report = jsonBlocks(week).find((block) => block.schema === 'axstack-assignment-week/1');
  expect(report).toBeDefined();
  expect(Date.parse(report.window.to) - Date.parse(report.window.from)).toBe(7 * 86_400_000);
  for (const key of ['decisions', 'held', 'outcomes', 'duplicates', 'clock', 'overlap',
    'overheadMs', 'remoteWriters']) expect(report).toHaveProperty(key);
  expect(report.held).toHaveProperty('beforeReserve');
  expect(report.outcomes).toHaveProperty('unknown');
  expect(report.remoteWriters).toBe(0);
  const { keys, strings } = walkJson(report);
  expect(keys.filter((key) => PRIVATE_KEY.test(key))).toEqual([]);
  expect(strings.filter((text) => PRIVATE_TEXT.test(text))).toEqual([]);
  for (const phrase of ['t3_thread_read', 'strict', 'unproven', 'no speedup']) expect(week).toContain(phrase);
});

test('a mismatched launch is cancelled, verified and left as an open decision naming the task', () => {
  expect(namedSync(stepFour())).toEqual(SYNC);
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
  expect(namedSync(stepFour())).toEqual(SYNC);
  const dir = tempDir();
  const result = launchSync(dir, projection(), null);
  expect(result.compared.code, result.compared.error).toBe(0);
  expect(result.compared.report.cancel).toBeNull();
  expect(result.cancelled).toBeUndefined();
  expect(existsSync(result.store)).toBe(false);
});
