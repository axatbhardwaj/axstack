import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { managementKey } from '../runtime/allocation/hub-secret.mjs';
import { readHub } from '../runtime/allocation/hub-usage.mjs';

const now = Date.parse('2026-12-12T12:00:00Z');
const iso = (offset = 0) => new Date(now + offset).toISOString();
const masked = '••••••';
const key = 'fixture-management-key';
const unsafe = { message: 'hub management key missing or unsafe' };

function tempDirectory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-allocation-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

function secretFixture(t) {
  const dir = tempDirectory(t);
  const secrets = join(dir, 'secrets');
  mkdirSync(secrets, { mode: 0o700 });
  const sourceId = 'hub/utf8-é';
  const file = join(secrets, `usage-limit-source-${Buffer.from(sourceId).toString('base64url')}.bin`);
  const settings = join(dir, 'settings.json');
  return { dir, secrets, file, read: (id = sourceId) => managementKey(masked, id, settings) };
}

test('masked hub keys accept a regular 0600 file for the matching source', (t) => {
  const { file, read } = secretFixture(t);
  writeFileSync(file, key, { mode: 0o600 });
  assert.equal(read(), key);
  for (const id of ['', null, '\uD800', 'a'.repeat(513), 'other-source']) {
    assert.throws(() => read(id), unsafe);
  }
});

test('masked hub keys reject symlinked files and secret directories', (t) => {
  const { dir, secrets, file, read } = secretFixture(t);
  const targetFile = join(dir, 'target');
  writeFileSync(targetFile, key, { mode: 0o600 });
  symlinkSync(targetFile, file);
  assert.throws(read, unsafe);

  rmSync(file);
  writeFileSync(file, key, { mode: 0o600 });
  const moved = join(dir, 'moved');
  renameSync(secrets, moved);
  symlinkSync(moved, secrets);
  assert.throws(read, unsafe);
});

test('masked hub keys reject group or world access and unsafe contents', (t) => {
  const { file, read } = secretFixture(t);
  for (const [body, mode] of [
    [key, 0o640], [key, 0o604], [`${key}\n`, 0o600], [`${key}\u0000`, 0o600],
    ['a'.repeat(4097), 0o600],
  ]) {
    writeFileSync(file, body, { mode });
    assert.throws(read, unsafe);
    rmSync(file);
  }
});

async function hub(url) {
  const [snapshot] = await readHub({
    usageLimitSources: { demo: { enabled: true, kind: 'cliproxy', url, managementKey: key } },
  }, now);
  return snapshot;
}

test('hub requires HTTPS for remote URLs and disables redirects on HTTPS', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ files: [] }));
  for (const url of ['http://example.test', 'ftp://example.test']) {
    assert.equal((await hub(url)).error, 'hub usage unavailable');
  }
  assert.equal(fetch.mock.callCount(), 0);

  const snapshot = await hub('https://example.test');
  assert.equal(snapshot.error, undefined);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url.href, 'https://example.test/v0/management/auth-files');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.Authorization, `Bearer ${key}`);
});

test('hub reads loopback HTTP and rejects a redirect before reaching its target', async (t) => {
  let redirect = false;
  const calls = [];
  const server = createServer((req, res) => {
    calls.push([req.url, req.headers.authorization]);
    if (redirect && req.url === '/v0/management/auth-files') {
      res.writeHead(302, { Location: '/redirect-target' }).end();
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"files":[]}');
    }
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await hub(url)).error, undefined);
  redirect = true;
  assert.equal((await hub(url)).error, 'hub usage unavailable');
  assert.deepEqual(calls, Array(2).fill(['/v0/management/auth-files', `Bearer ${key}`]));
});

function dispatchFixture(t) {
  const home = tempDirectory(t);
  const providers = [
    ['codex', 'reasoningEffort', 'gpt-6.3-astra'],
    ['claudeAgent', 'effort', 'claude-opus-5-6'],
    ['antigravity', 'thought_level', 'gemini-4-neon'],
  ].map(([id, option, model]) => ({
    providerInstanceId: id, driverKind: id, canRunChildTask: true, canRunCrossProviderChildTask: true,
    models: [{ id: model, options: [{ id: option, values: ['medium', 'high'] }] }],
  }));
  function write(name, value) {
    const path = join(home, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  }
  const settings = write('settings.json', {
    providerInstances: Object.fromEntries(providers.map(({ driverKind }) =>
      [driverKind, { driver: driverKind, enabled: true }])),
  });
  function usage(age, remaining, sessionRemaining, fableUsed) {
    const reset = iso(84 * 3600000);
    return [{
      kind: 'cliproxy', checkedAt: iso(-age), accounts: ['codex', 'claudeAgent'].map((driver) => ({
        id: driver, driver, usageLimits: { checkedAt: iso(-age),
          windows: [{ id: 'weekly', kind: 'weekly', label: 'weekly', usedPercent: 100 - (remaining[driver] ?? 80),
            resetsAt: reset, windowDurationMins: 10080 },
          { id: 'session', kind: 'session', label: 'session', usedPercent: 100 - (sessionRemaining[driver] ?? 90),
            resetsAt: iso(2 * 3600000), windowDurationMins: 300 },
          ...(driver === 'claudeAgent' && fableUsed !== undefined ? [
            { id: 'seven_day_fable', kind: 'weekly', usedPercent: fableUsed, resetsAt: reset, windowDurationMins: 10080 },
          ] : [])],
        },
      })),
    }, {
      kind: 'antigravity', checkedAt: iso(-age), groups: [{ name: 'Gemini Models', buckets: [
        { id: 'gemini-weekly', window: 'weekly', remaining_fraction: (remaining.antigravity ?? 70) / 100, reset_time: reset },
        { id: 'gemini-5h', window: '5h', remaining_fraction: 0.8, reset_time: iso(2 * 3600000) },
      ] }],
    }];
  }
  return (args, { age = 0, missingUsage = false, capabilities = providers, reread, status = 0,
    remaining = {}, sessionRemaining = {}, classify, fableUsed } = {}) => {
    const command = fileURLToPath(new URL('../runtime/allocation/dispatch.mjs', import.meta.url));
    const input = write('usage.json', missingUsage ? [] : usage(age, remaining, sessionRemaining, fableUsed));
    const caps = capabilities === null ? [] : ['--capabilities', write('caps.json', { providers: capabilities })];
    if (reread) caps.push('--capabilities-reread', write('reread.json', { providers: reread }));
    const facts = classify ? ['--classify', write('facts.json', classify)] : [];
    const result = spawnSync(process.execPath, [command, ...args, ...facts, ...caps, '--settings', settings,
      '--usage-file', input, '--now', iso(), '--json'], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
}

const reviewer = ['--role', 'axstack-reviewer', '--author-lab', 'openai', '--author-lab', 'google'];

test('dispatch excludes every author lab and holds if no independent lab remains', (t) => {
  const dispatch = dispatchFixture(t);
  assert.equal(dispatch(reviewer).lab, 'claude');
  const held = dispatch([...reviewer, '--author-lab', 'claude'], { status: 2 });
  assert.equal(held.action, 'held');
  assert.equal(held.target, undefined);
});

test('dispatch enforces normal and security review round caps', (t) => {
  const dispatch = dispatchFixture(t);
  for (const [maxRounds, flags] of [[2, []], [3, ['--security']]]) {
    assert.equal(dispatch([...reviewer, ...flags, '--round', String(maxRounds)]).maxRounds, maxRounds);
    const held = dispatch([...reviewer, ...flags, '--round', String(maxRounds + 1)], { status: 2 });
    assert.equal(held.circuitBreaker, 'escalate-to-council');
    assert.equal(held.target, undefined);
  }
});

test('dispatch holds a review when the eligible provider is missing from capabilities', (t) => {
  const held = dispatchFixture(t)(reviewer, { capabilities: [], status: 2 });
  assert.equal(held.action, 'held');
  assert.match(held.reason, /capabilit/i);
  assert.equal(held.target, undefined);
});

test('capability-checked dispatch uses review reserves only when healthy alternatives cannot bind', (t) => {
  const dispatch = dispatchFixture(t);
  const flags = ['--role', 'axstack-reviewer', '--author-lab', 'openai'];
  const input = { remaining: { antigravity: 10.01 }, sessionRemaining: { claudeAgent: 7.59 } };
  const healthy = dispatch(flags, input);
  assert.equal(healthy.lab, 'google');
  assert.ok(healthy.pools.claude.quotaPressure > healthy.pools.google.quotaPressure);
  const pin = [...flags, '--lab', 'claude'];
  assert.equal(dispatch(pin, { ...input, status: 2 }).target, undefined);
  const claude = [{ providerInstanceId: 'claudeAgent', driverKind: 'claudeAgent', canRunChildTask: true,
    canRunCrossProviderChildTask: true,
    models: [{ id: 'claude-opus-5-6', options: [{ id: 'effort', values: ['high'] }] }] }];
  assert.equal(dispatch(pin, { ...input, capabilities: claude }).lab, 'claude');
});

test('security release review preserves capability and round gates', (t) => {
  const dispatch = dispatchFixture(t);
  const flags = [...reviewer, '--purpose', 'release', '--security'];
  const input = { remaining: { claudeAgent: 7.59 } };
  const result = dispatch([...flags, '--round', '3'], input);
  assert.equal(result.maxRounds, 3);
  assert.deepEqual(result.delegateArgs.target.options, { effort: 'high' });
  const cap = dispatch([...flags, '--round', '4'], { ...input, status: 2 });
  assert.equal(cap.circuitBreaker, 'escalate-to-council');
  assert.equal(cap.target, undefined);
  const unavailable = dispatch(flags, { ...input, capabilities: [], status: 2 });
  assert.match(unavailable.reason, /capability mismatch/);
  assert.equal(unavailable.target, undefined);
});

test('Council needs capability proof to omit a family and reserves cannot scout', (t) => {
  const dispatch = dispatchFixture(t);
  const council = ['--council', '--phase', 'alignment'];
  for (const remaining of [0, 1, 4.99, 5, 7.59, 10, 10.01]) {
    for (const caps of [{}, { capabilities: null }]) {
      const held = remaining < 5 && caps.capabilities === null;
      const result = dispatch(council, { ...caps, remaining: { antigravity: remaining }, status: held ? 2 : 0 });
      if (held) {
        assert.match(result.reason, /incomplete council.*proposal google.*judge google/);
        assert.equal(result.proposals, undefined);
        assert.equal(result.judges, undefined);
      } else {
        const labs = remaining < 5 ? ['claude', 'openai'] : ['claude', 'openai', 'google'];
        for (const panel of [result.proposals, result.judges]) assert.deepEqual(panel.map(({ lab }) => lab), labs);
      }
    }
  }
  const options = { remaining: { antigravity: 7.59 }, status: 2 };
  const scout = dispatch(['--role', 'axstack-scout', '--tokens', '100'], { ...options, capabilities: null });
  assert.match(scout.reason, /incomplete council.*proposal google/);
  assert.equal(scout.proposals, undefined);
});

test('Council Fable uses the same reserve limits for weekly and session quota', (t) => {
  const dispatch = dispatchFixture(t);
  const council = ['--council', '--phase', 'spec'];
  for (const window of ['sessionRemaining', 'remaining']) {
    for (const remaining of [5, 7.59, 10]) {
      const input = { [window]: { claudeAgent: remaining }, capabilities: null };
      for (const used of [20, 95]) {
        const result = dispatch(council, { ...input, fableUsed: used });
        assert.equal(result.pools.claude.state, 'reserve');
        assert.equal(result.pools.claude.fable.autoOk, false);
        for (const panel of [result.proposals, result.judges]) {
          const claude = panel.find(({ lab }) => lab === 'claude');
          if (used < 95) {
            assert.equal(claude.delegateArgs.target.model, 'claude-fable-5-2', `${window} at ${remaining}%`);
            assert.equal(claude.fallback, undefined);
          } else {
            assert.equal(claude.delegateArgs.target.model, 'claude-opus-5-6');
            assert.equal(claude.fallback.reason, 'Fable council gate closed');
          }
        }
      }
      const ordinary = dispatch(['--role', 'axstack-driver', '--lab', 'claude'], { ...input, status: 2, fableUsed: 20 });
      assert.equal(ordinary.delegateArgs, undefined);
    }
    const emergency = dispatch(council, { [window]: { claudeAgent: 4.99 }, capabilities: null, status: 2, fableUsed: 20 });
    assert.equal(emergency.pools.claude.state, 'emergency');
    assert.equal(emergency.pools.claude.fable.councilOk, false);
    assert.equal(emergency.proposals, undefined);
    assert.equal(emergency.judges, undefined);
  }
});

test('Council capability re-read recovers a reserve seat and preserves quota holds', (t) => {
  const dispatch = dispatchFixture(t);
  const council = ['--council', '--phase', 'alignment'];
  const planned = dispatch(council);
  const reread = planned.proposals.map(({ target }) => ({ providerInstanceId: target.providerInstanceId,
    driverKind: target.providerInstanceId, canRunChildTask: true, canRunCrossProviderChildTask: true,
    models: [{ id: target.model, options: Object.entries(target.options).map(([id, value]) => ({ id, values: [value] })) }] }));
  const capabilities = reread.filter(({ driverKind }) => driverKind !== 'antigravity');
  const reserve = { capabilities, remaining: { antigravity: 7.59 } };
  assert.equal(dispatch(council, { ...reserve, status: 2 }).action, 'reread');
  assert.equal(dispatch(council, { ...reserve, reread }).judges.length, 3);
  for (const input of [{ remaining: { antigravity: 4.99 } }, { missingUsage: true }, { age: 600_000 }]) {
    for (const next of [undefined, reread]) {
      const result = dispatch(council, { ...input, capabilities, reread: next, status: 2 });
      assert.equal(result.action, 'held');
      assert.match(result.reason, /incomplete council.*proposal google.*judge google/);
      assert.equal(result.proposals, undefined);
      assert.equal(result.judges, undefined);
    }
  }
});

test('an unexpired historical reserve stays held for review', (t) => {
  const dispatch = dispatchFixture(t);
  const result = dispatch(reviewer, { age: 600_000, remaining: { claudeAgent: 7.59 }, status: 2 });
  assert.equal(result.pools.claude.historicalBlock, true);
  assert.equal(result.target, undefined);
});

test('classification and atomic writer races use the new-work pool tier', (t) => {
  const dispatch = dispatchFixture(t);
  const classify = { kind: 'status', coverage: 'complete', ambiguous: false, facts: [{ id: 'build', state: 'pass' }] };
  const race = ['--race', 'standard'];
  const reserve = { remaining: { antigravity: 10 }, status: 2 };
  assert.equal(dispatch([], { ...reserve, classify }).target, undefined);
  assert.deepEqual(dispatch(race, reserve).slots, []);
  const above = { remaining: { antigravity: 10.01 } };
  assert.equal(dispatch([], { ...above, classify }).target.model, 'gemini-4-neon');
  assert.equal(dispatch(race, above).slots.length, 6);
});

test('race dispatch holds every slot with missing quota, stale quota, or missing capabilities', (t) => {
  const dispatch = dispatchFixture(t);
  const race = ['--race', 'standard'];
  assert.equal(dispatch(race).slots.length, 6);
  for (const [input, gap] of [
    [{ missingUsage: true }, 'formal-review: pool unknown'],
    [{ age: 600_000 }, 'formal-review: pool stale'],
    [{ capabilities: null }, 'race: provide --capabilities or --catalog-dir'],
  ]) {
    const held = dispatch(race, { ...input, status: 2 });
    assert.equal(held.action, 'held');
    assert.deepEqual(held.slots, []);
    assert.ok(held.gaps.includes(gap), JSON.stringify(held.gaps));
  }
});
