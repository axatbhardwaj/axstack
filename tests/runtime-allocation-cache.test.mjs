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
const answers = ' --hold openai=' + until + ' --release google --release claude';
const hold = 'quota hold --lab google --until ' + until;
const commands = [
  'quota status', 'quota status --no-cache', pick, pick + ' --security', 'quota default', 'quota default --apply',
  timer, timer, hold, 'quota clear-hold --lab openai', 'quota rebalance --threads threads',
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

for (const held of [true, false]) test('every caller stops on damage, prior hold ' + held, t => {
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
      assert.match(r.stderr, /host administrator.*regular file.*set.*holds again/s);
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
    for (const cmd of commands) stopped(call(cmd), cmd);
    fs.chmodSync(cache, 0o600);
    assert.deepEqual(JSON.parse(bytes(cache)).holds, prior);
  }
});
