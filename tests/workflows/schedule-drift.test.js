import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
const script = `${import.meta.dir}/../../skills/axstack/scripts/schedule-drift.js`;
const fixture = await Bun.file(`${import.meta.dir}/fixtures/schedule-drift.json`).json();
const roots = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true }); });
function snapshot(dir) {
  return readdirSync(dir, { withFileTypes: true }).map((e) => [e.name,
    e.isDirectory() ? snapshot(`${dir}/${e.name}`) : readFileSync(`${dir}/${e.name}`, 'utf8')]);
}
function run(change = () => {}) {
  const data = structuredClone(fixture);
  change(data);
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/schedule-drift-`);
  roots.push(dir);
  for (const [name, prompt] of Object.entries(data.prompts)) writeFileSync(`${dir}/${name}`, prompt);
  for (const name of ['export', 'bindings']) writeFileSync(`${dir}/${name}.json`, JSON.stringify(data[name]));
  mkdirSync(`${dir}/.bun/install/cache`, { recursive: true }); // Bun creates its empty runtime cache on startup.
  const before = snapshot(dir);
  const result = Bun.spawnSync([process.execPath, script, '--export', `${dir}/export.json`,
    '--bindings', `${dir}/bindings.json`, '--prompts', dir, '--now', data.now],
  { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, HOME: dir, BUN_INSTALL_CACHE_DIR: dir, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' } });
  expect(snapshot(dir)).toEqual(before);
  return { code: result.exitCode, report: JSON.parse(result.stdout.toString()), dir };
}
const status = (report, id) => report.terms.find((t) => t.id === id)?.status;
for (const value of ['{{HOST_HOME}}', '{{HOST_INCOMPLETE']) {
  test(`unfilled live host token fails even when bound bytes match: ${value}`, () => {
    const { code, report } = run((d) => {
      d.bindings.schedules[0].values.HOST_HOME = value;
      d.export.tasks[0].prompt = d.prompts['review-manager-prompt.md'].replace('{{HOST_HOME}}', value);
    });
    expect(code).toBe(0);
    expect(status(report, 'review-manager-prompt.md.prompt')).toBe('fail');
  });
}
test('unfilled live host token fails even when the host binding is missing a value', () => {
  const { code, report } = run((d) => {
    delete d.bindings.schedules[0].values.HOST_HOME;
    d.export.tasks[0].prompt = d.prompts['review-manager-prompt.md'];
  });
  expect(code).toBe(0);
  expect(status(report, 'review-manager-prompt.md.prompt')).toBe('fail');
});
test('fresh complete export compares bound bytes, cadence and enabled state without writes', () => {
  const { code, report } = run();
  expect(code).toBe(0);
  expect(report.terms.every((t) => t.status === 'pass')).toBe(true);
  expect(report.terms.length).toBeGreaterThanOrEqual(13);
  expect(report.exportSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(report).not.toHaveProperty('verdict');
});
for (const [name, packagedSuffix, liveSuffix] of [
  ['live final newline stripped', '\n', ''],
  ['multiple packaged trailing newlines', '\n\n\n', ''],
  ['multiple live trailing newlines', '', '\n\n\n'],
]) test(`${name} preserves prompt equality`, () => {
  const { code, report } = run((d) => {
    d.prompts['review-manager-prompt.md'] = '# Review\n\nContinuity: {{HOST_HOME}}/state.' + packagedSuffix;
    d.export.tasks[0].prompt = '# Review\n\nContinuity: /fixture/home/state.' + liveSuffix;
  });
  expect(code).toBe(0);
  expect(report.terms.every((t) => t.status === 'pass')).toBe(true);
});
for (const [name, livePrompt] of [
  ['interior text change', '# Review\n\nContinuity: /fixture/home/other.'],
  ['extra interior blank line', '# Review\n\n\nContinuity: /fixture/home/state.'],
  ['removed interior blank line', '# Review\nContinuity: /fixture/home/state.'],
  ['leading whitespace', ' # Review\n\nContinuity: /fixture/home/state.'],
  ['trailing space', '# Review\n\nContinuity: /fixture/home/state. '],
  ['CRLF line endings', '# Review\r\n\r\nContinuity: /fixture/home/state.\r\n'],
  ['trailing CRLF only', '# Review\n\nContinuity: /fixture/home/state.\r\n'],
]) test(`${name} still fails prompt comparison`, () => {
  const { code, report } = run((d) => {
    d.prompts['review-manager-prompt.md'] = '# Review\n\nContinuity: {{HOST_HOME}}/state.\n';
    d.export.tasks[0].prompt = livePrompt;
  });
  expect(code).toBe(0);
  expect(status(report, 'review-manager-prompt.md.prompt')).toBe('fail');
  expect(report.counts).toEqual({ pass: 13, fail: 1, unknown: 0, 'n/a': 0 });
});
for (const [name, change, id] of [
  ['added UTF-8 BOM', (d) => { d.prompts['review-manager-prompt.md'] = `\uFEFF${d.prompts['review-manager-prompt.md']}`; }, 'review-manager-prompt.md.prompt'],
  ['edited packaged bytes', (d) => { d.prompts['review-manager-prompt.md'] += 'extra'; }, 'review-manager-prompt.md.prompt'],
  ['edited prompt', (d) => { d.export.tasks[0].prompt += 'extra'; }, 'review-manager-prompt.md.prompt'],
  ['cadence mismatch', (d) => { d.export.tasks[0].schedule.everyMs = 3600000; }, 'review-manager-prompt.md.cadence'],
  ['false host cadence declaration', (d) => { d.bindings.schedules[0].schedule.everyMs = d.export.tasks[0].schedule.everyMs = 3600000; }, 'review-manager-prompt.md.cadence'],
  ['disabled schedule', (d) => { d.export.tasks[0].enabled = false; }, 'review-manager-prompt.md.enabled'],
  ['project mismatch', (d) => { d.export.tasks[0].projectId = 'other-project'; }, 'review-manager-prompt.md.binding'],
  ['host mismatch', (d) => { d.export.host = 'other-host'; }, 'host'],
]) test(name, () => {
  const { code, report } = run(change);
  expect(code).toBe(0); // Failed facts are measured, never an aggregate authority verdict.
  expect(status(report, id)).toBe('fail');
});
for (const [name, change] of [
  ['stale', (d) => { d.export.exportedAt = '2026-11-15T23:00:00Z'; }],
  ['future', (d) => { d.export.exportedAt = '2026-11-16T00:00:01Z'; }],
  ['incomplete', (d) => { d.export.complete = false; }],
  ['unavailable', (d) => { d.export = null; }],
  ['missing schedule', (d) => { d.export.tasks.pop(); }],
  ['missing prompt', (d) => { delete d.export.tasks[0].prompt; }],
  ['missing enabled', (d) => { delete d.export.tasks[0].enabled; }],
  ['duplicate identity', (d) => { d.export.tasks.push(d.export.tasks[0]); }],
  ['missing binding', (d) => { d.bindings.schedules.pop(); }],
  ['unbound host token', (d) => { delete d.bindings.schedules[0].values.HOST_HOME; }],
]) test(`${name} evidence cannot pass`, () => {
  const { code, report } = run(change);
  expect(code).toBe(2);
  expect(report.terms.some((t) => t.status === 'unknown')).toBe(true);
  if (['stale', 'future', 'incomplete', 'unavailable'].includes(name)) {
    expect(report.terms.some((t) => t.status === 'pass')).toBe(false);
  }
});
test('help documents flags and effects; invalid options exit 1', () => {
  const help = Bun.spawnSync([process.execPath, script, '--help']);
  expect(help.exitCode).toBe(0);
  for (const flag of ['--export', '--bindings', '--prompts', '--now', '--max-age-seconds', '--help']) expect(help.stdout.toString()).toContain(flag);
  expect(help.stdout.toString()).toContain('No writes');
  expect(Bun.spawnSync([process.execPath, script, '--bad']).exitCode).toBe(1);
});

for (const [name, keepTask, expected] of [
  ['declared absent', false, 'n/a'],
  ['declared absent identity exists', true, 'fail'],
  ['undeclared missing', false, 'unknown'],
]) test(`${name} schedule has explicit per-term facts`, () => {
  const { code, report } = run((d) => {
    if (name !== 'undeclared missing') d.bindings.schedules[2].absent = true;
    if (!keepTask) d.export.tasks.pop();
  });
  expect(code).toBe(expected === 'unknown' ? 2 : 0);
  for (const suffix of ['binding', 'prompt', 'cadence', 'enabled']) {
    expect(status(report, `test-audit-weekly.md.${suffix}`)).toBe(expected);
  }
  expect(report.counts['n/a']).toBe(expected === 'n/a' ? 4 : 0);
});
test('host may exclude a never-created schedule without inventing a task ID', () => {
  const { code, report } = run((d) => {
    d.bindings.schedules[2] = { promptFile: 'test-audit-weekly.md', absent: true };
    d.export.tasks.pop();
  });
  expect(code).toBe(0);
  expect(report.counts['n/a']).toBe(4);
});
for (const [name, change] of [
  ['stale', (d) => { d.export.exportedAt = '2026-11-15T23:00:00Z'; }],
  ['incomplete', (d) => { d.export.complete = false; }],
  ['unavailable', (d) => { d.export = null; }],
  ['different host', (d) => { d.export.host = 'different-host'; }],
]) test(`declared absence stays unknown with ${name} export`, () => {
  const { code, report } = run((d) => {
    d.bindings.schedules[2].absent = true;
    change(d);
  });
  expect(code).toBe(2);
  for (const suffix of ['binding', 'prompt', 'cadence', 'enabled']) {
    expect(status(report, `test-audit-weekly.md.${suffix}`)).toBe('unknown');
  }
});

const reviewWorkflow = 'axstack-review-manager';
const activate = (data, mode = 'shadow') => {
  const binding = data.bindings.schedules[0];
  data.export.host = data.bindings.host = 'axat-vps';
  binding.workflow = { mode };
  data.export.tasks[0].enabled = mode === 'shadow';
  data.export.registry = { definition: { problem: null }, workflows: [
    { name: reviewWorkflow, version: 1, triggers: ['every 30m'] },
  ] };
  data.export.journal = { complete: true, triggers: [
    { triggerId: reviewWorkflow + '/every:1800000', nextAt: '2026-11-16T00:01:00Z' },
  ] };
};

for (const [label, change, id, expected] of [
  ['shadow and native schedule', () => {}, 'predecessor', 'pass'],
  ['missing registry', (data) => { delete data.export.registry; }, 'registry', 'unknown'],
  ['wrong exact version', (data) => { data.export.registry.workflows[0].version = 2; }, 'registry', 'fail'],
  ['wrong interval', (data) => { data.export.registry.workflows[0].triggers = ['every 1h']; }, 'cadence', 'fail'],
  ['stale next slot', (data) => { data.export.journal.triggers[0].nextAt = '2026-11-15T22:00:00Z'; }, 'cadence', 'fail'],
  ['unknown trigger inventory', (data) => { data.export.journal.complete = false; }, 'cadence', 'unknown'],
  ['disabled predecessor during shadow', (data) => { data.export.tasks[0].enabled = false; }, 'predecessor', 'fail'],
  ['unproved cutover', (data) => { activate(data, 'active'); }, 'cutover', 'fail'],
]) {
  test('Review manager workflow drift checks ' + label, () => {
    const { report } = run((data) => { activate(data); change(data); });
    expect(status(report, 'review-manager-workflow.' + id)).toBe(expected);
  });
}

test('native predecessor comparison includes every byte of the packaged native prompt', () => {
  const { report } = run((data) => {
    data.prompts['review-manager-prompt.md'] += '\n## Workflow report\n\nUnexpected extra native instructions.\n';
  });
  expect(status(report, 'review-manager-prompt.md.prompt')).toBe('fail');
});

// Characterisation of the existing modes: exact bytes and exit codes stay unchanged.
const sha256 = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const raw = (args) => {
  const result = Bun.spawnSync([process.execPath, script, ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
};
test('existing help, compare and quiet-facts keep their bytes and exit contract', () => {
  const help = raw(['--help']);
  expect([help.code, sha256(help.out)]).toEqual([0, 'b14de2f54e1a9133b6b6bcbe4369c498d1a826dfdb515f24141bc79512d9d10b']);
  const quiet = raw(['quiet-facts', '--help']);
  expect([quiet.code, sha256(quiet.out)]).toEqual([0, 'a0611cfbe5763f427adebf637b819c743011a1ad6a0f6578c3dba106a659b37d']);
  expect(raw(['quiet-facts', '--bogus', 'x'])).toEqual({ code: 1, out: '', err: 'schedule-drift: invalid quiet-facts argument\n' });
  expect(raw(['--bogus', 'x'])).toEqual({ code: 1, out: '', err: 'schedule-drift: invalid argument: --bogus\n' });
  const { code, dir } = run();
  expect(code).toBe(0);
  const data = structuredClone(fixture);
  const compare = raw(['--export', `${dir}/export.json`, '--bindings', `${dir}/bindings.json`, '--prompts', dir, '--now', data.now]);
  expect([compare.code, sha256(compare.out)]).toEqual([0, '6cac16c437ae626b73dbfa844c4b4e05b5b9aea3004671000e451aaa28906bb1']);
});

// Audit mode: one required row per host, never a pass for a host without an export.
const HOSTS = ['io', 'iobook', 'iobox', 'iosatellite', 'axat-vps'];
const AUDIT_TERMS = ['export', 'schedules', 'triggers', 'runs'];
const AUDIT_NOW = '2026-12-18T12:00:00Z';
const TRIGGER = 'axstack-backstop/every:1800000';
const hostExport = (host) => ({
  version: 1, host, exportedAt: '2026-12-18T11:59:00Z', complete: true,
  tasks: [{ scheduledTaskId: `synthetic-${host}-0`, projectId: 'synthetic-project',
    schedule: { type: 'interval', everyMs: 1800000 }, enabled: true }],
  declared: {
    schedules: [{ scheduledTaskId: `synthetic-${host}-0`, enabled: true }],
    workflows: [{ name: 'axstack-backstop', version: 1, triggers: ['every 30m'] }],
  },
  registry: { definition: { problem: null }, workflows: [{ name: 'axstack-backstop', version: 1, triggers: ['every 30m'] }] },
  journal: { complete: true, triggers: [{ triggerId: TRIGGER, nextAt: '2026-12-18T12:10:00Z' }] },
  runs: { complete: true, receipts: [
    { triggerId: TRIGGER, runId: 'run-1', status: 'completed', at: '2026-12-18T11:40:00Z' },
    { scheduledTaskId: `synthetic-${host}-0`, runId: 'run-2', status: 'completed', at: '2026-12-18T11:45:00Z' },
  ] },
});
function audit(change = () => {}, extra = []) {
  const exports = Object.fromEntries(HOSTS.map((host) => [host, hostExport(host)]));
  change(exports);
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/schedule-audit-`);
  roots.push(dir);
  const args = ['audit'];
  for (const [name, data] of Object.entries(exports)) {
    if (data === undefined) continue;
    writeFileSync(`${dir}/${name}.json`, typeof data === 'string' ? data : JSON.stringify(data));
    args.push('--export', `${dir}/${name}.json`);
  }
  const result = raw([...args, '--now', AUDIT_NOW, ...extra, '--json']);
  let report = null;
  try { report = JSON.parse(result.out); } catch { /* stays null */ }
  return { ...result, report };
}
const auditState = (report, term) => report.terms.find((row) => row.term === term)?.state;

test('audit passes five fresh hosts in fixed host and term order', () => {
  const { code, report } = audit();
  expect(code).toBe(0);
  expect(report).toMatchObject({ schemaVersion: 1, tool: 'schedule-drift', mode: 'audit', grantsAuthority: false });
  expect(report.terms.map((row) => row.term)).toEqual(HOSTS.flatMap((host) => AUDIT_TERMS.map((term) => `${host}.${term}`)));
  expect(report.terms.every((row) => row.state === 'pass')).toBe(true);
});

test('a missing host export is unknown on every term, never pass', () => {
  const { code, report } = audit((e) => { e.iosatellite = undefined; });
  expect(code).toBe(2);
  for (const term of AUDIT_TERMS) expect(auditState(report, `iosatellite.${term}`)).toBe('unknown');
  expect(auditState(report, 'io.runs')).toBe('pass');
});

test('two exported hosts leave the other three rows unknown', () => {
  const { code, report } = audit((e) => { e.iobook = e.iobox = e.iosatellite = undefined; });
  expect(code).toBe(2);
  expect(report.terms).toHaveLength(20);
  expect(report.terms.filter((row) => row.state === 'unknown')).toHaveLength(12);
});

for (const [name, change] of [
  ['no receipt', (e) => { e['axat-vps'].runs.receipts.shift(); }],
  ['a receipt older than the window', (e) => { e['axat-vps'].runs.receipts[0].at = '2026-12-16T11:40:00Z'; }],
  ['an enabled schedule without a receipt', (e) => { e['axat-vps'].runs.receipts.pop(); }],
]) test(`a registered trigger with ${name} fails runs`, () => {
  const { code, report } = audit(change);
  expect(code).toBe(2);
  expect(auditState(report, 'axat-vps.runs')).toBe('fail');
});

test('the run window flag narrows recent receipts', () => {
  const change = (e) => { e.io.runs.receipts[0].at = '2026-12-18T10:00:00Z'; };
  expect(auditState(audit(change).report, 'io.runs')).toBe('pass');
  expect(auditState(audit(change, ['--run-window-seconds', '3600']).report, 'io.runs')).toBe('fail');
});

test('an incomplete run receipt list is unknown', () => {
  const { code, report } = audit((e) => { e.io.runs.complete = false; });
  expect(code).toBe(2);
  expect(auditState(report, 'io.runs')).toBe('unknown');
});

for (const [name, change, term, expected] of [
  ['disabled declared schedule', (e) => { e.iobox.tasks[0].enabled = false; }, 'schedules', 'fail'],
  ['missing declared schedule', (e) => { e.iobox.tasks = []; }, 'schedules', 'fail'],
  ['missing declaration', (e) => { delete e.iobox.declared; }, 'schedules', 'unknown'],
  ['registry version drift', (e) => { e.iobox.registry.workflows[0].version = 2; }, 'triggers', 'fail'],
  ['undeclared registered workflow', (e) => { e.iobox.registry.workflows.push({ name: 'extra', version: 1, triggers: [] }); }, 'triggers', 'fail'],
  ['registry loader problem', (e) => { e.iobox.registry.definition.problem = 'parse error'; }, 'triggers', 'fail'],
  ['missing registry', (e) => { delete e.iobox.registry; }, 'triggers', 'unknown'],
  ['incomplete journal', (e) => { e.iobox.journal.complete = false; }, 'triggers', 'unknown'],
]) test(`audit reports ${name} as ${expected}`, () => {
  const { code, report } = audit(change);
  expect(code).toBe(2);
  expect(auditState(report, `iobox.${term}`)).toBe(expected);
});

for (const [name, change] of [
  ['stale', (e) => { e.iobook.exportedAt = '2026-12-18T11:00:00Z'; }],
  ['future', (e) => { e.iobook.exportedAt = '2026-12-18T12:00:01Z'; }],
  ['incomplete', (e) => { e.iobook.complete = false; }],
  ['malformed', (e) => { e.iobook = '{'; }],
]) test(`a ${name} export makes that host unknown`, () => {
  const { code, report } = audit(change);
  expect(code).toBe(2);
  for (const term of AUDIT_TERMS) expect(auditState(report, `iobook.${term}`)).toBe('unknown');
});

test('duplicate exports for one host are unknown', () => {
  const { code, report } = audit((e) => { e.copy = hostExport('io'); });
  expect(code).toBe(2);
  expect(auditState(report, 'io.export')).toBe('unknown');
});

test('audit help documents flags; invalid usage exits 1', () => {
  const help = raw(['audit', '--help']);
  expect(help.code).toBe(0);
  for (const text of ['--export', '--now', '--max-age-seconds', '--run-window-seconds', '--json', 'io, iobook, iobox, iosatellite, axat-vps',
    'No writes', 'never grants authority']) expect(help.out).toContain(text);
  expect(raw(['audit', '--export']).code).toBe(1);
  expect(audit((e) => { e.extra = hostExport('elsewhere'); }).code).toBe(1);
  expect(raw(['audit', '--export', '/nonexistent.json']).code).toBe(1);
});

// Every registered trigger needs its exact journal identity, cadence and own receipt.
const HOURLY = 'axstack-backstop/every:3600000';
const twoTriggers = (e) => { for (const key of ['declared', 'registry']) e.io[key].workflows[0].triggers = ['every 30m', 'every 1h']; };
test('a second registered trigger without a journal entry or receipt fails triggers and runs', () => {
  const { code, report } = audit(twoTriggers);
  expect(code).toBe(2);
  expect(auditState(report, 'io.triggers')).toBe('fail');
  expect(auditState(report, 'io.runs')).toBe('fail');
});
test('a second registered trigger with its journal entry and receipt passes', () => {
  const { code, report } = audit((e) => {
    twoTriggers(e);
    e.io.journal.triggers.push({ triggerId: HOURLY, nextAt: '2026-12-18T12:30:00Z' });
    e.io.runs.receipts.push({ triggerId: HOURLY, runId: 'run-3', status: 'completed', at: '2026-12-18T11:30:00Z' });
  });
  expect(code).toBe(0);
  expect(auditState(report, 'io.triggers')).toBe('pass');
});
for (const [name, change, expected] of [
  ['a journal cadence that differs from the registered one', (e) => {
    e.io.journal.triggers[0].triggerId = HOURLY;
    e.io.runs.receipts[0].triggerId = HOURLY;
  }, 'fail'],
  ['a stale next due time', (e) => { e.io.journal.triggers[0].nextAt = '2026-12-18T11:00:00Z'; }, 'fail'],
  ['a next due time beyond one interval', (e) => { e.io.journal.triggers[0].nextAt = '2026-12-18T13:00:00Z'; }, 'fail'],
  ['a duplicate journal entry', (e) => { e.io.journal.triggers.push({ ...e.io.journal.triggers[0] }); }, 'fail'],
  ['an unparseable trigger', (e) => { for (const key of ['declared', 'registry']) e.io[key].workflows[0].triggers = ['at 02:00']; }, 'unknown'],
]) test(`audit reports ${name} as ${expected} triggers`, () => {
  const { code, report } = audit(change);
  expect(code).toBe(2);
  expect(auditState(report, 'io.triggers')).toBe(expected);
});

for (const [name, change] of [
  ['a receipt without runId', (e) => { delete e.io.runs.receipts[0].runId; }],
  ['a receipt without status', (e) => { delete e.io.runs.receipts[0].status; }],
  ['a receipt with a malformed time', (e) => { e.io.runs.receipts[0].at = 'yesterday'; }],
  ['a receipt without an identity', (e) => { delete e.io.runs.receipts[0].triggerId; }],
  ['one receipt claiming both identities', (e) => {
    e.io.runs.receipts = [{ triggerId: TRIGGER, scheduledTaskId: 'synthetic-io-0', runId: 'run-1', status: 'completed', at: '2026-12-18T11:40:00Z' }];
  }],
]) test(`${name} makes runs unknown`, () => {
  const { code, report } = audit(change);
  expect(code).toBe(2);
  expect(auditState(report, 'io.runs')).toBe('unknown');
});
