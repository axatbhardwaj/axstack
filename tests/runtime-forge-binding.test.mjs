import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const now = '2026-03-01T10:00:00.000Z';
const until = '2099-03-01T12:00:00+02:00';
const privateMarker = 'PRIVATE_FIXTURE';
const healthy = { version: 1, accounts: {}, holds: {},
  rebalance: { keep: now }, extra: privateMarker };
const unknownQuota = { status: 'unknown',
  reason: 'report catalog or Google quota requires verification' };
const json = JSON.stringify;

function fixture(t) {
  const tmp = fs.realpathSync(tmpdir());
  const dir = fs.mkdtempSync(join(tmp, "forge '"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const release = join(dir, 'releases', 'candidate');
  const current = join(dir, 'current');
  fs.mkdirSync(join(release, 'forge'), { recursive: true });
  fs.symlinkSync(release, current);
  const source = new URL('../runtime/', import.meta.url);
  fs.cpSync(new URL('allocation/', source), join(release, 'allocation'),
    { recursive: true });
  for (const file of ['binding.mjs', 'roles.json']) {
    fs.copyFileSync(new URL('forge/' + file, source),
      join(release, 'forge', file));
  }
  const data = (file, value) => fs.writeFileSync(join(dir, file),
    json(value), { mode: 0o600 });
  const instance = 'fixture-agy';
  const slug = 'gemini-helium';
  const option = { id: 'thought_level', options: [{ id: 'medium' }] };
  const model = { slug, capabilities: { optionDescriptors: [option] } };
  const provider = { instanceId: instance, driver: 'antigravity',
    enabled: true, installed: true, status: 'ready', models: [model] };
  fs.writeFileSync(join(release, 'forge', 'read.mjs'), `
    export function readWorkflowRpc(origin, tokenFile, tag, payload) {
      if (origin !== 'http://fixture.invalid'
          || tag !== 'server.getConfig'
          || tokenFile !== ${json(join(dir, 'token'))}
          || Object.keys(payload).length) throw Error('unexpected RPC');
      return { providers: [${json(provider)}] };
    }`);
  fs.mkdirSync(join(dir, 'userdata'));
  data('userdata/runtime.json', { origin: 'http://fixture.invalid' });
  fs.writeFileSync(join(dir, 'token'), 'fixture-token', {
    mode: 0o600,
  });
  fs.mkdirSync(join(dir, 'caches'));
  data(`caches/${instance}.json`, { instanceId: instance,
    usageLimits: { checkedAt: now, windows: [{ id: 'gemini_weekly',
      kind: 'weekly', windowDurationMins: 10080, usedPercent: 20,
    }] } });

  const defaultCache = join(dir, '.cache');
  const pathFor = base => join(base, 'axstack', 'quota.json');
  const cache = pathFor(defaultCache);
  fs.mkdirSync(dirname(cache), { recursive: true });
  const seed = raw => fs.writeFileSync(cache, raw);
  const env = { HOME: dir, PATH: dirname(process.execPath) };
  function run(args, base = defaultCache, readError = '') {
    const clock = `Date.now = () => Date.parse(${json(now)});`;
    // Inject at the quota file read to exercise EACCES as root.
    const fault = readError ? `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const read = fs.readFileSync;
      fs.readFileSync = (path, ...args) => {
        if (path === ${json(pathFor(base))}) {
          throw Object.assign(Error(${json(privateMarker)}),
            { code: ${json(readError)} });
        }
        return read(path, ...args);
      };
      syncBuiltinESMExports();` : '';
    const preload = '--import=data:text/javascript,' +
      encodeURIComponent(clock + fault);
    const childEnv = base === defaultCache ? env : {
      ...env, XDG_CACHE_HOME: base,
    };
    const result = spawnSync(process.execPath, [preload, ...args], {
      cwd: dir, env: childEnv,
      encoding: 'utf8', timeout: 5000,
    });
    assert.ifError(result.error);
    return result;
  }
  const oraclePath = join(current, 'allocation', 'quota-cache.mjs');
  function binding(base, readError) {
    const args = [join(current, 'forge', 'binding.mjs'),
      join(dir, 'userdata', 'runtime.json'), join(dir, 'token'),
      join(current, 'forge', 'roles.json')];
    const { status, stdout, stderr } = run(args, base, readError);
    assert.doesNotMatch(stdout + stderr, /PRIVATE_FIXTURE|2099-03-01/);
    return { status, observation: JSON.parse(stdout), stderr };
  }
  function agreesOnDamage(base = defaultCache, readError) {
    const check = `
      import { CacheDamage, readCacheState }
        from ${json(pathToFileURL(oraclePath).href)};
      try { readCacheState(process.argv[1]); }
      catch (error) {
        if (!(error instanceof CacheDamage)) throw error;
        console.log(error.message);
        process.exitCode = 1;
      }`;
    const path = pathFor(base);
    const args = ['--input-type=module', '--eval', check, path];
    const result = run(args, base, readError);
    assert.equal(result.status, 1, result.stderr);
    const reason = result.stdout.trimEnd();
    assert.match(reason, /^holds unknown, repair needed\.\n/);
    const command = /quota\.mjs repair --cache-file .*inspect holds/;
    assert.match(reason, command);
    assert.deepEqual(binding(base, readError), {
      status: 2, observation: { status: 'unknown', reason }, stderr: '',
    });
    return reason;
  }
  return { dir, cache, seed, binding, agreesOnDamage, data, env,
    instance, slug };
}

test('binding decisions for intact and missing caches', t => {
  const { cache, seed, binding, data, instance, slug } = fixture(t);
  const seat = {
    model: { instanceId: instance, model: slug,
      options: [{ id: 'thought_level', value: 'medium' }] },
    runtimeMode: 'full-access',
  };
  const observation = { status: 'pass', binding: seat };
  const expected = { status: 0, observation, stderr: '' };
  assert.deepEqual(binding(), expected, 'missing cache');
  assert.equal(fs.existsSync(cache), false);
  seed(json(healthy));
  assert.deepEqual(binding(), expected, 'intact cache');
  seed(json({ ...healthy, holds: { google: now } }));
  assert.deepEqual(binding(), expected, 'expired hold');
  const held = json({ ...healthy, holds: { google: until } });
  seed(held);
  assert.deepEqual(binding(), { status: 2, observation: unknownQuota,
    stderr: '' }, 'active hold');
  assert.equal(fs.readFileSync(cache, 'utf8'), held);

  data('userdata/runtime.json', {
    origin: 'http://unexpected.invalid',
  });
  assert.deepEqual(binding(), { status: 2, stderr: '', observation: {
    status: 'unknown', reason: 'report binding evidence is unreadable',
  } }, 'unrelated error');
});

test('binding honors the classifier in the staged release', t => {
  const { dir, binding } = fixture(t);
  assert.equal(binding().status, 0);

  const classifier = join(dir, 'current', 'allocation',
    'classification.mjs');
  fs.writeFileSync(classifier,
    'export function classificationTarget() { return null; }\n');

  assert.deepEqual(binding(), {
    status: 2, observation: unknownQuota, stderr: '',
  });
});

for (const held of [true, false]) {
  const prior = held ? 'a' : 'no';
  test(`binding agrees on damage with ${prior} prior hold`, async t => {
    const { dir, cache, seed, agreesOnDamage } = fixture(t);
    const holds = held ? { google: until } : {};
    const good = { ...healthy, holds };
    const raw = json(good);
    const change = fields => json({ ...good, ...fields });
    const damaged = {
      empty: '', 'truncated after opening': raw.slice(0, 1),
      'truncated inside record': raw.slice(0, 21),
      'truncated at end': raw.slice(0, -1), 'null root': 'null',
      'array root': '[]', version: change({ version: 2 }),
      'missing accounts': change({ accounts: undefined }),
      'array accounts': change({ accounts: [] }),
      'null accounts': change({ accounts: null }),
      'missing holds': change({ holds: undefined }),
      'array holds': change({ holds: [privateMarker] }),
      'unknown lab': change({
        holds: { ...holds, [privateMarker]: until },
      }),
      'array rebalance': change({ rebalance: [] }),
      'bad rebalance': change({
        rebalance: { [privateMarker]: 'bad' },
      }),
      'bad hold and rebalance': change({
        holds: { ...holds, openai: privateMarker + '\n\x1b' },
        rebalance: { keep: now, lost: 2 },
      }),
      ...Object.fromEntries([null, '2026', now.slice(0, -1),
        '2026-02-29T00:00:00Z', privateMarker].map(time => [
        `invalid hold time ${time}`,
        change({ holds: { ...holds, openai: time } }),
      ])),
      'replaced held lab': change({
        holds: { ...holds, google: '2026' },
      }),
      'repeated holds last': raw.slice(0, -1) + ',"holds":{}}',
      'repeated holds first': '{"holds":{},' + raw.slice(1),
      'escaped repeated key': raw.slice(0, -1) +
        ',"x":[{"id":1,"\\u0069d":2}]}',
      'parser error': raw.slice(0, -1) + ',"x":' + privateMarker + '}',
      'extra brace': raw + '}',
      'invalid UTF-8': Buffer.concat([
        Buffer.from(raw.slice(0, -1) + ',"x":"'),
        Buffer.from([255]), Buffer.from('"}')]),
    };
    for (const [label, bytes] of Object.entries(damaged)) {
      await t.test(label, () => {
        seed(bytes);
        agreesOnDamage();
        assert.deepEqual(fs.readFileSync(cache), Buffer.from(bytes));
      });
    }
    seed(raw);
    const pathCases = [
      ['parent symlink', path => {
        fs.symlinkSync(dirname(cache), dirname(path));
      }],
      ['cache symlink', path => {
        fs.mkdirSync(dirname(path));
        fs.symlinkSync(cache, path);
      }],
      ['cache directory', path => fs.mkdirSync(path, {
        recursive: true,
      })],
      ['parent file', path => fs.writeFileSync(dirname(path), raw)],
    ];
    for (const [label, prepare] of pathCases) {
      await t.test(label, () => {
        const base = fs.mkdtempSync(join(dir, 'xdg-'));
        prepare(join(base, 'axstack', 'quota.json'));
        agreesOnDamage(base);
        assert.equal(fs.readFileSync(cache, 'utf8'), raw);
      });
    }
    for (const code of ['EACCES', 'ENOENT']) {
      await t.test(`read error ${code}`, () => {
        agreesOnDamage(undefined, code);
        assert.equal(fs.readFileSync(cache, 'utf8'), raw);
      });
    }
  });
}

test('binding repair command works from the staged release', t => {
  const { cache, seed, agreesOnDamage, dir, env } = fixture(t);
  seed('{');
  const reason = agreesOnDamage();
  const command = reason.match(/^Run (.+) to inspect holds/m)[1];
  const result = spawnSync('/bin/sh', ['-c', command], {
    cwd: dir, env, encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Invalid JSON\n/);
  const answers = /^Answers needed: claude, openai, google$/m;
  assert.match(result.stdout, answers);
  assert.equal(fs.readFileSync(cache, 'utf8'), '{');
});
