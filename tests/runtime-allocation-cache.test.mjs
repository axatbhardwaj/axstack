import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MODEL_IDS } from '../runtime/allocation/quota-pick.mjs';

const now = '2026-03-01T10:00:00Z';
const until = '2099-03-01T12:00:00+02:00';
const holds = { openai: until };
const healthy = { version: 1, accounts: {}, holds, rebalance: { keep: now } };
const pick = 'quota pick --role axstack-driver --lab openai';
const dispatch = 'dispatch --role axstack-driver --lab openai';
const timer = 'default --apply';
const repair = 'quota repair';
const apply = repair + ' --apply';
const decide = ' --release google --release claude';
const applyRest = apply + decide;
const answers = ' --hold openai=' + until + ' --release google --release claude';
const hold = 'quota hold --lab google --until ' + until;
const commands = [
  'quota status', 'quota status --no-cache', pick, pick + ' --security', 'quota default', 'quota default --apply',
  timer, timer, // Consecutive timer runs must leave the same evidence for the next attempt.
  hold, 'quota clear-hold --lab openai', 'quota rebalance --threads threads',
  'quota rebalance --threads threads --record', dispatch, dispatch + ' --security', 'dispatch --council',
  'dispatch --race standard', 'dispatch --race budget', 'dispatch --classify facts',
  'launch --role axstack-driver --task other --user-model ' + MODEL_IDS.astra, 'plan --slices 15 --tokens 100',
];
const json = JSON.stringify;
const bytes = path => fs.readFileSync(path, 'utf8');

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'quota-damage-')));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const cache = join(dir, 'cache');
  const settings = join(dir, 'userdata/settings');
  const seed = data => fs.writeFileSync(cache, typeof data === 'string' || Buffer.isBuffer(data) ? data : json(data));
  fs.mkdirSync(join(dir, 'userdata'));
  fs.mkdirSync(join(dir, 'caches'));
  fs.writeFileSync(settings, json({ providerInstances: { codex: { driver: 'codex', enabled: true } } }));
  fs.writeFileSync(join(dir, 'threads'), '[]');
  fs.writeFileSync(join(dir, 'facts'), json({ kind: 'status', coverage: 'complete', ambiguous: false,
    facts: [{ id: 'ci', state: 'pass' }] }));
  fs.writeFileSync(join(dir, 'caps'), json({ providers: [{ driverKind: 'codex', providerInstanceId: 'codex',
    canRunChildTask: true, canRunCrossProviderChildTask: true,
    models: [{ id: MODEL_IDS.astra, options: [{ id: 'reasoningEffort', values: ['medium', 'high'] }] }] }] }));
  fs.writeFileSync(join(dir, 'caches/codex.json'), json({ instanceId: 'codex', driver: 'codex', enabled: true,
    installed: true, status: 'ready', models: [{ slug: MODEL_IDS.astra, capabilities: { optionDescriptors: [
      { id: 'reasoningEffort', options: [{ id: 'high' }, { id: 'medium' }] }] } }] }));
  fs.writeFileSync(join(dir, 'usage'), json([{ kind: 'cliproxy', checkedAt: now, accounts: [{ driver: 'codex',
    id: 'demo', usageLimits: { checkedAt: now, windows: [{ kind: 'weekly', id: 'primary', windowDurationMins: 10080,
      usedPercent: 20, resetsAt: '2026-03-04T22:00:00Z' }], notApplicable: { session: 'verified Codex weekly-only response' } } }] }]));
  function call(command, { hook = '', async = false, path = cache, offline = true, runtime = 'runtime' } = {}) {
    const [name, ...args] = command.split(' ');
    const script = join(process.cwd(), runtime, name === 'plan' ? 'swarm' : 'allocation', name + '.mjs');
    args.push('--settings', settings, '--cache-file', path);
    if (offline && !command.startsWith(repair)) args.push('--usage-file', 'usage', '--now', now);
    if (name !== 'default') args.push('--json');
    if (!['default', 'quota'].includes(name)) args.push('--capabilities', 'caps');
    const pre = 'Date.now=()=>Date.parse("' + now + '");' + hook;
    return (async ? spawn : spawnSync)(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(pre),
      script, ...args], { cwd: dir, env: { HOME: dir }, encoding: 'utf8', timeout: 10000 });
  }
  return { dir, cache, settings, seed, call, disk: () => JSON.parse(bytes(cache)) };
}

function stopped(r, label = '') {
  if (/quota |default --apply/.test(label)) assert.match(r.stderr, /^axstack-quota: holds unknown, repair needed\.\n/);
  assert.equal(r.status, 1, label + ' ' + r.stderr);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /holds unknown.+quota\.mjs repair/s, label + ' ' + r.stderr);
}

test('quota pick exits 0 with a missing cache, 2 with the only lab held, 1 without a pick on damage', t => {
  const { seed, call } = fixture(t);
  const missing = call(pick);
  assert.equal(missing.status, 0, missing.stderr);
  assert.equal(JSON.parse(missing.stdout).lab, 'openai');
  seed(healthy);
  assert.equal(call(pick).status, 2);
  seed(json(healthy).slice(0, -1));
  stopped(call(pick));
});

for (const held of [true, false]) test('stable holds unknown prefix across every caller and damage, prior hold ' + held, t => {
  const { dir, cache, settings, seed, call } = fixture(t);
  const before = bytes(settings);
  const good = { ...healthy, holds: held ? holds : {} };
  const raw = json(good);
  const change = fields => json({ ...good, ...fields });
  const bad = ['', ...[1, 21, -1].map(n => raw.slice(0, n)), 'null', '[]', change({ version: 2 }),
    change({ accounts: undefined }), change({ accounts: [] }), change({ holds: undefined }), change({ holds: [] }),
    change({ holds: { ...good.holds, typo: until } }), change({ rebalance: [] }), change({ rebalance: { x: 'bad' } }),
    ...[null, '2026', now.slice(0, -1), '2026-02-29T00:00:00Z'].map(google => change({ holds: { ...good.holds, google } })),
    raw.slice(0, -1) + ',"holds":{}}', '{"holds":{},' + raw.slice(1),
    raw.slice(0, -1) + ',"x":[{"id":1,"\\u0069d":2}]}',
    Buffer.concat([Buffer.from(raw.slice(0, -1) + ',"x":"'), Buffer.from([255]), Buffer.from('"}')])];
  for (const [i, data] of bad.entries()) {
    seed(data);
    for (const command of commands) {
      stopped(call(command), i + ' ' + command);
      assert.deepEqual(fs.readFileSync(cache), Buffer.from(data));
      assert.equal(bytes(settings), before);
    }
  }
  const link = join(dir, 'alias');
  fs.symlinkSync(dir, link);
  seed(good);
  for (const path of [link + '/cache', dir + '/folder', dir + '/link']) {
    if (path.endsWith('folder')) fs.mkdirSync(path);
    if (path.endsWith('link')) fs.symlinkSync(cache, path);
    const original = fs.lstatSync(path).ino;
    for (const cmd of [...commands, repair, apply + answers]) {
      const r = call(cmd, { path });
      stopped(r, cmd);
      assert.match(r.stderr, /host administrator.*who put it there.*regular file.*set.*holds again/s);
      assert.equal(fs.lstatSync(path).ino, original);
      assert.equal(bytes(cache), raw);
      assert.equal(bytes(settings), before);
    }
  }
});

test('unreadable cache', { skip: process.getuid?.() === 0 && 'root can read mode 000' }, t => {
  const { call, cache, seed } = fixture(t);
  for (const prior of [holds, {}]) {
    seed({ ...healthy, holds: prior });
    fs.chmodSync(cache, 0);
    for (const cmd of commands) {
      const r = call(cmd);
      stopped(r, cmd);
      assert.doesNotMatch(r.stderr, /who put it there/);
      assert.match(r.stderr, /set the holds again/);
    }
    fs.chmodSync(cache, 0o600);
    assert.deepEqual(JSON.parse(bytes(cache)).holds, prior);
  }
});

test('settings damage without a usage file never signals unknown holds', t => {
  const { call, settings } = fixture(t);
  fs.writeFileSync(settings, '{');
  const r = call('quota default --apply', { offline: false });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^axstack-quota: invalid JSON input/);
  assert.equal(bytes(settings), '{');
});

test('measurements can be dropped individually while holds and extensions survive', t => {
  const { seed, call, disk } = fixture(t);
  seed({ ...healthy, future: { tag: 1 } });
  assert.equal(call(pick).status, 2);
  const intact = disk();
  for (const field of ['inventory', 'cohorts', 'history', 'series']) {
    seed({ ...intact, [field]: 'bad' });
    assert.equal(call(pick).status, 2);
    assert.deepEqual(disk(), intact);
    assert.deepEqual(disk().future, { tag: 1 });
  }
});

test('repair previews decisions and keeps proven holds, switch times and private originals', t => {
  const { call, cache, seed, disk, dir } = fixture(t);
  assert.equal(call(repair).status, 1);
  seed(healthy);
  assert.equal(call(apply).status, 1);
  assert.equal(bytes(cache), json(healthy));
  const raw = json({ ...healthy, holds: { ...holds, google: 'bad\n\x1b' }, rebalance: { keep: now, lost: 2 } });
  seed(raw);
  const before = fs.readdirSync(dir);
  const view = call(repair);
  assert.equal(view.status, 0, view.stderr);
  for (const part of [until, 'Switches kept: 1', 'Switches lost: 1', 'quota.mjs repair', '--apply', 'claude', 'google']) {
    assert.ok(view.stdout.includes(part), part + ' ' + view.stdout);
  }
  assert.equal(call(repair + answers).status, 0);
  for (const args of ['', answers, decide + ' --release openai', ' --release all', ' --release google',
    decide + ' --release google', decide + ' --hold google=' + until, ' --release google --hold claude=2027']) {
    assert.equal(call(apply + args).status, 1, args);
    assert.equal(bytes(cache), raw);
  }
  assert.deepEqual(fs.readdirSync(dir), before);
  const fixed = call(apply + decide);
  assert.equal(fixed.status, 0, fixed.stderr);
  const [backup] = fs.readdirSync(dir).filter(name => !before.includes(name));
  const original = join(dir, backup);
  assert.ok(fixed.stdout.includes(backup));
  assert.equal(fs.statSync(original).mode & 0o777, 0o600);
  assert.equal(bytes(original), raw);
  assert.deepEqual(disk().holds, holds);
  assert.deepEqual(disk().rebalance, healthy.rebalance);
  seed({ ...healthy, accounts: undefined });
  assert.equal(call(apply).status, 1);
  assert.equal(call(applyRest).status, 0);
  assert.deepEqual(disk().holds, holds);
  assert.equal(bytes(original), raw);
  assert.equal(call(pick).status, 2);
});

test('unparseable or repeated keys require all three decisions and keep confirmed holds', t => {
  const { call, seed, disk, cache } = fixture(t);
  for (const raw of [json(healthy).slice(0, -7), json(healthy).slice(0, -1) + ',"holds":{}}', '{"holds":{},' + json(healthy).slice(1)]) {
    seed(raw);
    assert.equal(call(apply + ' --release claude --release google').status, 1);
    assert.equal(bytes(cache), raw);
    const r = call(apply + answers);
    assert.equal(r.status, 0, r.stderr);
    const original = r.stdout.match(/Private original: (.+)/)[1];
    assert.equal(fs.statSync(original).mode & 0o777, 0o600);
    assert.equal(bytes(original), raw);
    assert.deepEqual(disk().holds, { openai: new Date(until).toISOString() });
    assert.equal(call(dispatch).status, 2);
    assert.equal(call(pick).status, 2);
  }
});

// Interpose only in the child. Real locks, files and processes exercise the public commands.
function after(method, condition, action) {
  return `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
    const original=fs.${method}; let ran=false;
    fs.${method}=(...args)=>{ const result=original(...args);
      if(!ran && (${condition})){ran=true; ${action}} return result; }; syncBuiltinESMExports();`;
}

test('disappearance and damage between reads stop readers, writers and the timer', t => {
  const { call, cache, seed, settings } = fixture(t);
  const before = bytes(settings);
  for (const action of ["fs.unlinkSync('cache')", "fs.writeFileSync('cache','{')"]) {
    for (const cmd of [pick, dispatch, timer, hold, 'quota rebalance --threads threads', 'quota rebalance --threads threads --record']) {
      seed({ ...healthy, holds: {} });
      const r = call(cmd, { hook: after('readFileSync', 'args[0]===' + json(cache), action) });
      stopped(r, cmd);
      if (action.includes('unlink')) assert.doesNotMatch(r.stderr, /who put it there/);
      assert.equal(fs.existsSync(cache) ? bytes(cache) : '', action.includes('unlink') ? '' : '{');
      assert.equal(bytes(settings), before);
    }
  }
});

test('repair detects changed evidence under lock and checks replacement before unlocking', t => {
  const { seed, cache, call, dir } = fixture(t);
  seed('{');
  const before = fs.readdirSync(dir);
  const changed = call(apply + answers, { hook: after('mkdirSync', "args[0].endsWith('.lock')",
    'fs.writeFileSync("cache",' + json(json({ ...healthy, accounts: null })) + ')') });
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /changed/i);
  assert.ok(changed.stderr.includes(until));
  assert.equal(JSON.parse(bytes(cache)).accounts, null);
  assert.deepEqual(fs.readdirSync(dir), before);
  const r = call(applyRest, { hook: after('renameSync', "fs.existsSync('cache.lock')", "fs.writeFileSync('cache','{')") });
  stopped(r);
});

test('repair competing with timer, repair or hold preserves every committed hold', async t => {
  const { call, seed, disk, dir } = fixture(t);
  const raw = json({ ...healthy, accounts: null });
  const before = fs.readdirSync(dir);
  for (const other of [timer, applyRest, hold]) {
    seed(raw);
    const codes = await Promise.all([applyRest, other].map(async cmd => {
      const child = call(cmd, { async: true });
      const [code] = await once(child, 'close');
      return code;
    }));
    if (other === applyRest) assert.deepEqual(codes.sort(), [0, 1]);
    else {
      assert.equal(codes[0], 0);
      assert.ok([0, 1, ...(other === timer ? [2] : [])].includes(codes[1]));
      if (other === hold && !codes[1]) assert.equal(Date.parse(disk().holds.google), Date.parse(until));
    }
    assert.equal(disk().holds.openai, until);
    assert.equal(call(dispatch).status, 2);
  }
  const copies = fs.readdirSync(dir).filter(name => !before.includes(name) && name !== 'cache');
  assert.equal(copies.length, 3);
  for (const copy of copies) assert.equal(bytes(join(dir, copy)), raw);
});

test('killing repair at each write boundary never exposes an empty cache to dispatch', t => {
  const raw = json({ ...healthy, accounts: null });
  for (const [method, condition] of [['mkdirSync', "args[0].endsWith('.lock')"], ['fsyncSync', 'true'],
    ['linkSync', 'true'], ['writeFileSync', "fs.readdirSync('.').some(p=>p.startsWith('cache.original-'))"],
    ['fsyncSync', "fs.readdirSync('.').some(p=>p.startsWith('cache.original-'))"], ['renameSync', "args[1].endsWith('/cache')"]]) {
    const { call, cache, seed, disk, dir } = fixture(t);
    seed(raw);
    const r = call(applyRest, { hook: after(method, condition, "process.kill(process.pid,'SIGKILL')") });
    assert.equal(r.signal, 'SIGKILL', method);
    const backup = fs.readdirSync(dir).find(name => name.startsWith('cache.original-'));
    if (method === 'linkSync' || method === 'renameSync' || condition.includes('cache.original-')) {
      assert.equal(bytes(join(dir, backup)), raw);
    }
    if (method === 'renameSync') {
      assert.deepEqual(disk().holds, holds);
      assert.equal(call(dispatch).status, 2);
    } else {
      assert.equal(bytes(cache), raw);
      stopped(call(dispatch));
    }
  }
});

test('damage after cache refresh still prevents the final timer settings rename', t => {
  const { call, cache, settings, seed } = fixture(t);
  const original = bytes(settings);
  for (const action of ["fs.unlinkSync('cache')", "fs.writeFileSync('cache','{')"]) {
    seed({ ...healthy, holds: {} });
    stopped(call(timer, { hook: after('renameSync', 'args[1]===' + json(cache), action) }), timer);
    assert.equal(bytes(settings), original);
  }
});

test('early role holds also stop on damage without probing live inputs', t => {
  const { call, seed } = fixture(t);
  seed('{');
  for (const cmd of ['quota pick --role axstack-reviewer', 'dispatch --role axstack-reviewer',
    'dispatch --race standard --round 100', 'launch --role axstack-reviewer --task other',
    'launch --role axstack-driver --task unknown']) {
    stopped(call(cmd, { offline: false }), cmd);
  }
});

test('healthy lock contention stays a warning and cannot free a held lab', t => {
  const { call, cache, seed } = fixture(t);
  seed(healthy);
  fs.mkdirSync(cache + '.lock');
  const r = call(pick);
  assert.equal(r.status, 2);
  assert.deepEqual(JSON.parse(call('quota status').stdout).warnings, ['quota cache locked']);
  assert.equal(bytes(cache), json(healthy));
});

test('a repair cannot mistake an incomplete private copy for a saved original', t => {
  const { call, cache, seed, dir } = fixture(t);
  seed('{');
  const r = call(apply + answers, { hook: after('openSync', "args[1]==='wx'", "process.kill(process.pid,'SIGKILL')") });
  assert.equal(r.signal, 'SIGKILL');
  assert.equal(bytes(cache), '{');
  assert.ok(!fs.readdirSync(dir).some(name => name.startsWith('cache.original-')));
  stopped(call(dispatch));
});

test('healthy repair preview succeeds without applying answers', t => {
  const { call, cache, seed } = fixture(t);
  seed(healthy);
  const view = call(repair);
  assert.equal(view.status, 0, view.stderr);
  assert.equal(view.stdout, 'Cache is healthy. No repair needed.\n');
  assert.equal(view.stderr, '');
  assert.equal(call(apply).status, 1);
  assert.equal(bytes(cache), json(healthy));
});

const marker = name => 'PRIVATE_' + name + '\x1b\x7f\x80\x9b\r\n';
const ambiguous = json({ first: marker('start'), ...healthy, middle: marker('middle'),
  holds: { ...holds, [marker('lab')]: until, google: marker('time') },
  rebalance: { [marker('kept')]: now, [marker('lost')]: false }, last: marker('end') });
for (const [label, raw, fault] of [
  ['cut-off file', ambiguous.slice(0, -1), 'Invalid JSON'],
  ['parser error', '{"holds":PRIVATE_PARSER}', 'Invalid JSON'],
  ['extra brace and garbled lab', ambiguous.replace('"openai"', '"ope#ai"') + '}', 'Invalid JSON'],
  ['invalid bytes', Buffer.concat([Buffer.from(ambiguous), Buffer.from([255])]), 'Invalid UTF-8'],
  ['repeated key', ambiguous.slice(0, -1) + ',"holds":{}}', 'Repeated JSON key'], ['empty file', '', 'Empty cache'],
  ['unusable holds', json({ ...healthy, holds: [marker('list')] }), 'Missing or invalid holds'],
  ['unclear entries', ambiguous, 'Unknown lab or invalid hold time'],
]) test('repair keeps evidence private for ' + label, t => {
  const { call, cache, seed } = fixture(t);
  seed(raw);
  const success = raw === ambiguous ? applyRest : apply + answers;
  for (const cmd of [pick, dispatch, repair, apply, success]) {
    const r = call(cmd);
    const output = r.stdout + r.stderr;
    assert.doesNotMatch(output, /PRIVATE_|[^\x20-\x7e\n]/);
    if (cmd === success || cmd === repair) assert.equal(r.status, 0, r.stderr);
    else stopped(r, cmd);
    if (cmd === success) continue;
    assert.deepEqual(fs.readFileSync(cache), Buffer.from(raw));
    if (cmd === pick || cmd === dispatch) { assert.ok(output.includes(fault)); continue; }
    assert.ok(output.includes('Private file: ' + cache));
    assert.match(output, /person must open and read.*on this host before releasing any lab/);
    if (raw === ambiguous) {
      assert.ok(output.includes(json(holds)));
      assert.match(output, /Unclear hold: google\n/);
      assert.match(output, /entry for an unknown lab.*Switches kept: 1.*Switches lost: 1.*Answers needed: claude, google/s);
    } else {
      assert.ok(output.includes(fault));
      assert.match(output, /holds unknown.*Answers needed: claude, openai, google/s);
      assert.ok(!output.includes(until));
    }
  }
});

test('empty holds in an unknown version authorize no releases', t => {
  const { call, cache, seed } = fixture(t);
  const raw = json({ version: 2, accounts: {}, holds: {} });
  seed(raw);
  assert.equal(call(apply).status, 1);
  assert.equal(bytes(cache), raw);
});

test('repair preserves extensions and proven offsets but writes new holds in UTC', t => {
  const { call, disk, seed, cache } = fixture(t);
  const raw = json({ ...healthy, holds: { ...holds, claude: 'bad' }, future: { tag: 1 } });
  seed(raw);
  assert.equal(call(apply + ' --release google --hold claude=2001-01-01T00:00:00Z').status, 1);
  assert.equal(bytes(cache), raw);
  assert.equal(call(apply + ' --release google --hold claude=2099-03-01T12:00:00+0200').status, 0);
  assert.deepEqual(disk().future, { tag: 1 });
  assert.deepEqual(disk().holds, { ...holds, claude: '2099-03-01T10:00:00.000Z' });
});

test('another successful repair makes stale answers unnecessary', t => {
  const { call, seed, disk } = fixture(t);
  seed('{');
  const r = call(apply + answers, { hook: after('mkdirSync', "args[0].endsWith('.lock')",
    'fs.writeFileSync("cache",' + json(json(healthy)) + ')') });
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /holds unknown/);
  assert.match(r.stderr, /changed.*healthy.*not applied/i);
  assert.deepEqual(disk(), healthy);
});

for (const cmd of [hold, apply + answers]) test('last check before rename protects ' + cmd, t => {
  const { call, seed, cache } = fixture(t);
  seed(cmd === hold ? healthy : '{');
  const condition = cmd === hold ? 'true' : "fs.readdirSync('.').some(p=>p.startsWith('cache.original-'))";
  stopped(call(cmd, { hook: after('fsyncSync', condition, "fs.writeFileSync('cache','[')") }), cmd);
  assert.equal(bytes(cache), '[');
});

test('a cache lost after lstat cannot pass as first use', t => {
  const { call, cache, seed } = fixture(t);
  seed(healthy);
  const r = call(dispatch, { path: 'cache', hook: after('lstatSync', "args[0]==='cache'", "fs.unlinkSync('cache')") });
  stopped(r);
  assert.equal(fs.existsSync(cache), false);
  assert.doesNotMatch(r.stderr, /who put it there/);
  assert.match(r.stderr, /set the holds again/);
});

test('repair commands work outside the starting directory', t => {
  const { call, cache, seed } = fixture(t);
  seed('{');
  for (const cmd of [pick, repair]) {
    const r = call(cmd, { path: 'cache' });
    assert.ok((r.stdout + r.stderr).includes("quota.mjs repair --cache-file '" + cache + "'"));
  }
});

const expired = '2020-01-01T00:00:00Z';
test('an expired hold allows healthy picks and can be renewed during repair', t => {
  const { call, seed, disk } = fixture(t);
  seed({ ...healthy, holds: { openai: expired } });
  assert.equal(call(pick).status, 0);
  seed({ version: 1, accounts: {}, holds: { openai: expired, openAI: until } });
  const view = call(repair);
  assert.doesNotMatch(view.stdout, /Unclear hold: openai/);
  assert.match(view.stdout, /Answers needed: claude, openai, google/);
  assert.equal(call(apply + answers).status, 0);
  assert.deepEqual(disk().holds, { openai: new Date(until).toISOString() });
  assert.equal(call(pick).status, 2);
});

test('three expired holds cannot authorize repair without answers', t => {
  const { call, seed, disk } = fixture(t);
  const bad = { version: 2, accounts: {}, holds: { claude: expired, openai: expired, google: expired } };
  seed(bad);
  assert.equal(call(apply).status, 1);
  assert.deepEqual(disk(), bad);
});
