import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { accountKey } from '../../skills/axstack/scripts/quota-cache.js';
import { makeTempRoot } from '../installer/helpers.js';

// Runs the shipped pr-triage-binding.js CLI against a loopback T3 stub, native Antigravity cache and fixture quota caches.
const CLI = `${import.meta.dir}/../../skills/axstack/scripts/pr-triage-binding.js`;
const threadId = 'report-thread';
const selection = { instanceId: 'antigravity', model: 'gemini-helium', options: [{ id: 'thought_level', value: 'medium' }] };
const SWEEPER = { id: 'axstack-sweeper', provider: 'antigravity', modeId: 'full-access', model: 'gemini-4-neon', thinkingOptionId: 'medium' };
const HELD = 'report catalog or Google quota requires verification';

function nativeAgy({ quotaAge = 0, usedPercent = 10, weekly = {}, extraWindows = [] } = {}) {
  const checkedAt = new Date(Date.now() - quotaAge).toISOString();
  const resetsAt = new Date(Date.now() + 84 * 3600_000).toISOString();
  return JSON.stringify({
    instanceId: 'antigravity',
    driver: 'antigravity',
    checkedAt: new Date().toISOString(),
    enabled: true,
    installed: true,
    status: 'ready',
    usageLimits: {
      checkedAt,
      windows: [
        { id: 'gemini-weekly', kind: 'weekly', usedPercent, resetsAt, windowDurationMins: 10080, ...weekly },
        { id: 'gemini-5h', kind: 'session', usedPercent: Math.min(usedPercent, 85), windowDurationMins: 300 },
        { id: '3p-weekly', kind: 'weekly', usedPercent: 100, windowDurationMins: 10080 },
        ...extraWindows,
      ],
    },
  });
}

function quotaCache({ quotaAge = 0, usedPercent = 10, holds = {} } = {}) {
  const checkedAt = new Date(Date.now() - quotaAge).toISOString();
  return JSON.stringify({
    version: 1,
    fetchedAt: checkedAt,
    holds,
    inventory: { antigravity: { at: checkedAt, ok: true } },
    accounts: {
      fixture: {
        driver: 'antigravity',
        checkedAt,
        attempt: { at: checkedAt, ok: true },
        usageLimits: {
          checkedAt,
          windows: [
            { id: 'gemini_weekly', kind: 'weekly', usedPercent, windowDurationMins: 10080 },
            { id: 'gemini_5h', kind: 'session', usedPercent, windowDurationMins: 300 },
          ],
        },
      },
    },
  });
}

async function binding({
  models = ['gemini-helium', 'gemini-4-neon'], options = ['medium'], providers = null, roles = [SWEEPER],
  effective = selection, quota = {}, agy = undefined, noQuota = false, noAgy = false, xdgHold = false,
  tokenMode = 0o600, thread = undefined, args = null,
} = {}) {
  const root = makeTempRoot('axstack-triage-binding-');
  const home = `${root}/home`;
  const xdg = `${root}/xdg`;
  for (const directory of [`${home}/.cache/axstack`, `${xdg}/axstack`, `${root}/userdata`, `${root}/caches`]) {
    mkdirSync(directory, { recursive: true });
  }
  const bytes = noQuota ? null : (typeof quota === 'string' ? quota : quotaCache(quota));
  if (bytes) writeFileSync(`${home}/.cache/axstack/quota.json`, bytes, { mode: 0o600 });
  const xdgBytes = bytes && xdgHold
    ? JSON.stringify({ ...JSON.parse(bytes), holds: { google: new Date(Date.now() + 60_000).toISOString() } }) : null;
  if (xdgBytes) writeFileSync(`${xdg}/axstack/quota.json`, xdgBytes, { mode: 0o600 });
  if (!noAgy) {
    const agyBytes = typeof agy === 'string' ? agy : nativeAgy(agy ?? quota);
    writeFileSync(`${root}/caches/antigravity.json`, agyBytes, { mode: 0o600 });
  }
  writeFileSync(`${root}/roles.json`, JSON.stringify({ version: 1, roles }));
  writeFileSync(`${root}/token`, 'fixture-read-token', { mode: 0o600 });
  // Set the fixture mode after creation, because a restrictive umask can hide unsafe permissions.
  chmodSync(`${root}/token`, tokenMode);

  const rpcReads = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      if (request.headers.get('authorization') === 'Bearer fixture-read-token' && server.upgrade(request)) return;
      return new Response(null, { status: 403 });
    },
    websocket: {
      message(socket, raw) {
        const { id, tag, payload } = JSON.parse(String(raw));
        rpcReads.push(tag);
        const value = tag === 'server.getConfig' ? { providers: providers ?? [{
          instanceId: 'antigravity', driver: 'antigravity', installed: true, enabled: true, status: 'ready', models: models.map((slug) => ({
            slug, capabilities: { optionDescriptors: [{ id: 'thought_level', options: options.map((option) => ({ id: option })) }] },
          })),
        }] } : tag === 'orchestration.getThreadProjection' && payload.threadId === threadId ? {
          thread: { id: threadId, modelSelection: effective, runtimeMode: 'full-access' },
        } : null;
        socket.send(JSON.stringify({ _tag: 'Exit', requestId: id, exit: { _tag: 'Success', value } }));
      },
    },
  });
  const runtimePath = `${root}/userdata/server-runtime.json`;
  writeFileSync(runtimePath, JSON.stringify({ origin: String(server.url) }));
  try {
    const argv = args ?? [runtimePath, `${root}/token`, `${root}/roles.json`, ...(thread ? [thread] : [])];
    // Async spawn keeps this process free to answer the CLI's loopback RPC.
    const child = Bun.spawn([process.execPath, '--no-env-file', CLI, ...argv], {
      env: { PATH: process.env.PATH ?? '', HOME: home, ...(xdgHold ? { XDG_CACHE_HOME: xdg } : {}) },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const after = bytes ? await Bun.file(`${home}/.cache/axstack/quota.json`).text() : null;
    const xdgAfter = xdgBytes ? await Bun.file(`${xdg}/axstack/quota.json`).text() : null;
    return { exitCode, stdout, stderr, rpcReads, out: stdout.startsWith('{') ? JSON.parse(stdout) : null,
      unchanged: after === bytes && xdgAfter === xdgBytes };
  } finally {
    await server.stop(true);
  }
}

test('help documents arguments, side effects and exits without reading anything', async () => {
  const { exitCode, stdout, rpcReads } = await binding({ args: ['--help'] });
  expect(exitCode).toBe(0);
  expect(stdout).toContain('Usage: bun --no-env-file pr-triage-binding.js RUNTIME_JSON REGISTRY_TOKEN_FILE ROLES_JSON [THREAD_ID]');
  expect(stdout).toContain('Exit 0 for an observed binding, 2 for incomplete evidence, 1 for invalid arguments.');
  expect(rpcReads).toEqual([]);
});

test.each([[[]], [['runtime.json', '/token', '/roles.json']], [['/a', '/b']], [['/a', '/b', '/c', 'thread', 'extra']], [['--help', 'extra']]])(
  'invalid arguments %j exit 1 without querying T3', async (args) => {
    const { exitCode, stdout, stderr, rpcReads } = await binding({ args });
    expect(exitCode).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain('Expected three absolute file paths');
    expect(rpcReads).toEqual([]);
  });

test('a fresh catalog and native Antigravity cache resolve the report seat over loopback without writing quota.json', async () => {
  const { exitCode, out, rpcReads, unchanged } = await binding();
  expect(exitCode).toBe(0);
  expect(out).toEqual({ status: 'pass', binding: { model: selection, runtimeMode: 'full-access' } });
  expect(rpcReads).toEqual(['server.getConfig']);
  expect(unchanged).toBe(true);
});

test('stale quota.json with 301s native antigravity.json resolves Google cleanly without writing quota.json', async () => {
  const { exitCode, out, unchanged } = await binding({
    quota: { quotaAge: 10 * 60_000 },
    agy: { quotaAge: 301_000, usedPercent: 30 },
  });
  expect(exitCode).toBe(0);
  expect(out).toEqual({ status: 'pass', binding: { model: selection, runtimeMode: 'full-access' } });
  expect(unchanged).toBe(true);
});

test('a thread ID reads the effective binding and rejects invalid or unknown threads', async () => {
  const low = { ...selection, options: [{ id: 'thought_level', value: 'low' }] };
  const read = await binding({ thread: threadId, effective: low });
  expect(read.exitCode).toBe(0);
  expect(read.out).toEqual({ status: 'pass', binding: { model: low, runtimeMode: 'full-access' } });
  expect(read.rpcReads).toEqual(['orchestration.getThreadProjection']);
  const invalid = await binding({ thread: 'bad thread!' });
  expect(invalid.exitCode).toBe(2);
  expect(invalid.out).toEqual({ status: 'unknown', reason: 'report thread ID is invalid' });
  expect(invalid.rpcReads).toEqual([]);
  const missing = await binding({ thread: 'other-thread' });
  expect(missing.exitCode).toBe(2);
  expect(missing.out.reason).toBe('effective report thread binding is unreadable');
});

test('a group- or world-readable token holds before connecting', async () => {
  const { exitCode, out, rpcReads } = await binding({ tokenMode: 0o644 });
  expect(exitCode).toBe(2);
  expect(out).toEqual({ status: 'unknown', reason: HELD });
  expect(rpcReads).toEqual([]);
});

test.each([
  ['unavailable effort', { options: ['low'] }],
  ['duplicate catalog model', { models: ['gemini-helium', 'gemini-helium'] }],
  ['auto runtime mode role', { roles: [{ ...SWEEPER, modeId: 'auto' }] }],
  ['wrong role effort', { roles: [{ ...SWEEPER, thinkingOptionId: 'high' }] }],
  ['duplicate sweeper role', { roles: [SWEEPER, SWEEPER] }],
  ['duplicate provider instance', { providers: [1, 2].map(() => ({ instanceId: 'antigravity', driver: 'antigravity', installed: true,
    enabled: true, status: 'ready', models: [{ slug: 'gemini-helium', capabilities: { optionDescriptors: [
      { id: 'thought_level', options: [{ id: 'medium' }] }] } }] })) }],
  ['missing native antigravity cache', { noAgy: true }],
])('%s holds with exit 2', async (_label, options) => {
  const { exitCode, out, unchanged } = await binding(options);
  expect(exitCode).toBe(2);
  expect(out).toEqual({ status: 'unknown', reason: HELD });
  expect(unchanged).toBe(true);
});

test('Neon fallback resolves when it is the only report model', async () => {
  const { exitCode, out } = await binding({ models: ['gemini-4-neon'] });
  expect(exitCode).toBe(0);
  expect(out.binding.model).toEqual({ ...selection, model: 'gemini-4-neon' });
});

test('the XDG Google hold wins over a fresh native Antigravity cache', async () => {
  const { exitCode, out, unchanged } = await binding({ xdgHold: true });
  expect(exitCode).toBe(2);
  expect(out.reason).toBe(HELD);
  expect(unchanged).toBe(true);
});

test('a Google reading four minutes into the sync interval still resolves', async () => {
  expect((await binding({ agy: { quotaAge: 240_000 } })).exitCode).toBe(0);
});

test.each([
  { agy: { quotaAge: 391_000 } },
  { agy: { quotaAge: 240_000, usedPercent: 100 } },
  { agy: { quotaAge: 240_000, usedPercent: 95 } },
  { agy: { quotaAge: 240_000, usedPercent: 93 } },
  { agy: { quotaAge: -60_000 } },
  { agy: { extraWindows: [{ id: 'gemini_weekly', kind: 'weekly', usedPercent: 20, windowDurationMins: 10080 }] } },
  { agy: 'not json' },
])('stale, future, reserve, blocked or malformed native Google quota holds %j', async (opts) => {
  const { exitCode, out, unchanged } = await binding(opts);
  expect(exitCode).toBe(2);
  expect(out.reason).toBe(HELD);
  expect(unchanged).toBe(true);
});

test('workflowSeat overlays native antigravity.json from t3BaseDir over stale quota.json without writing', async () => {
  const { workflowSeat } = await import('../../skills/axstack/scripts/pr-triage-binding.js');
  const root = makeTempRoot('workflow-seats-');
  const cache = `${root}/quota.json`;
  mkdirSync(`${root}/caches`, { recursive: true });
  const role = (id, thinkingOptionId) => ({
    id, provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId, modeId: 'full-access',
  });
  const owner = role('axstack-owner', 'high');
  const sweeper = role('axstack-sweeper', 'medium');
  const snapshot = { version: 1, roles: [owner, sweeper] };
  const provider = (driver, slug, id) => ({
    instanceId: `${driver}-pool`, driver, enabled: true, installed: true, status: 'ready',
    models: [{ slug, capabilities: { optionDescriptors: [{ id, options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  });
  const neon = provider('antigravity', owner.model, 'thought_level');
  const opus = provider('claudeAgent', 'claude-opus-5-6', 'effort');
  const astra = provider('codex', 'gpt-6.3-astra', 'reasoningEffort');
  for (const roles of [[sweeper], [owner, owner], [{ ...owner, modeId: 'auto' }], [{ ...owner, thinkingOptionId: 'medium' }]]) {
    expect(workflowSeat({ version: 1, roles }, [neon], owner.id, cache)).toBeNull();
  }
  for (const providers of [[neon, neon], [{ ...neon, supportedRuntimeModes: ['auto'] }],
    [{ ...neon, availability: 'unavailable' }], [{ ...neon, supportsTextGeneration: false }]]) {
    expect(workflowSeat(snapshot, providers, owner.id, cache)).toBeNull();
  }
  const providers = [astra, opus, neon];
  const seat = (id, baseDir = undefined) => workflowSeat(snapshot, providers, id, cache, baseDir)?.model;
  expect(seat(owner.id)).toEqual({ instanceId: 'antigravity-pool', model: owner.model,
    options: [{ id: 'thought_level', value: 'high' }] });
  expect(seat(sweeper.id).model).toBe(owner.model);

  const until = new Date(Date.now() + 60_000).toISOString();
  const bytes = JSON.stringify({ version: 1, accounts: {}, inventory: {}, holds: { google: until } });
  writeFileSync(cache, bytes, { mode: 0o600 });
  // With Neon held and no measured pool the owner's Opus near-tie preference stands.
  expect(seat(owner.id)).toEqual({ instanceId: 'claudeAgent-pool', model: 'claude-opus-5-6',
    options: [{ id: 'effort', value: 'high' }] });
  expect(seat(sweeper.id)).toEqual({ instanceId: 'claudeAgent-pool', model: 'claude-opus-5-6',
    options: [{ id: 'effort', value: 'medium' }] });
  expect(await Bun.file(cache).text()).toBe(bytes);

  // Verified measured Opus at 1.80x (>= 1.20x) takes the owner seat from an unknown Neon incumbent,
  // and beats unknown Neon in sweeper (ok -> unknown -> behind).
  const at = new Date().toISOString();
  const resets = new Date(Date.now() + 84 * 3600_000).toISOString();
  const opusLead = JSON.stringify({
    version: 1,
    holds: {},
    inventory: { claudeAgent: { at, ok: true } },
    accounts: {
      seat: {
        driver: 'claudeAgent',
        checkedAt: at,
        attempt: { at, ok: true },
        usageLimits: {
          checkedAt: at,
          notApplicable: { session: 'verified Claude weekly-only response' },
          windows: [{ id: 'seven_day', kind: 'weekly', label: 'seven_day', usedPercent: 10, resetsAt: resets, windowDurationMins: 10080 }],
        },
      },
    },
  });
  writeFileSync(cache, opusLead, { mode: 0o600 });
  expect(seat(owner.id)).toEqual({ instanceId: 'claudeAgent-pool', model: 'claude-opus-5-6',
    options: [{ id: 'effort', value: 'high' }] });
  expect(seat(sweeper.id).model).toBe('claude-opus-5-6');

  // With t3BaseDir providing a 301s native antigravity-pool.json (4.42x), Neon overlays read-only over stale quota.json!
  const agyAt = new Date(Date.now() - 301_000).toISOString();
  const agyReset = new Date(Date.now() + 27 * 3600_000).toISOString();
  writeFileSync(`${root}/caches/antigravity-pool.json`, JSON.stringify({
    instanceId: 'antigravity-pool',
    driver: 'antigravity',
    checkedAt: at,
    usageLimits: {
      checkedAt: agyAt,
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 29, resetsAt: agyReset, windowDurationMins: 10080 }],
    },
  }));
  expect(seat(owner.id, root)).toEqual({ instanceId: 'antigravity-pool', model: owner.model,
    options: [{ id: 'thought_level', value: 'high' }] });
  expect(seat(sweeper.id, root)).toEqual({ instanceId: 'antigravity-pool', model: owner.model,
    options: [{ id: 'thought_level', value: 'medium' }] });
  expect(await Bun.file(cache).text()).toBe(opusLead);
});

test('ambiguous enabled Antigravity instances (one ready, one unavailable) reject Google identically to agy-usage', async () => {
  const readyAgy = {
    instanceId: 'antigravity',
    driver: 'antigravity',
    installed: true,
    enabled: true,
    status: 'ready',
    models: ['gemini-helium', 'gemini-4-neon'].map((slug) => ({
      slug,
      capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }] }] },
    })),
  };
  const unavailableAgy = {
    instanceId: 'antigravity-secondary',
    driver: 'antigravity',
    installed: true,
    enabled: true,
    status: 'error',
    availability: 'unavailable',
    models: [],
  };
  const { exitCode, out, unchanged } = await binding({ providers: [readyAgy, unavailableAgy] });
  expect(exitCode).toBe(2);
  expect(out).toEqual({ status: 'unknown', reason: HELD });
  expect(unchanged).toBe(true);
});

test('workflowSeat rejects ambiguous enabled Antigravity instances (one ready exhausted, one unavailable) and allows disabled sibling', async () => {
  const { workflowSeat } = await import('../../skills/axstack/scripts/pr-triage-binding.js');
  const root = makeTempRoot('workflow-ambiguous-agy-');
  const cache = `${root}/quota.json`;
  mkdirSync(`${root}/caches`, { recursive: true });
  const owner = { id: 'axstack-owner', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'high', modeId: 'full-access' };
  const sweeper = { id: 'axstack-sweeper', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'medium', modeId: 'full-access' };
  const snapshot = { version: 1, roles: [owner, sweeper] };
  const readyAgy = {
    instanceId: 'antigravity-pool',
    driver: 'antigravity',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'gemini-4-neon', capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };
  const unavailableAgy = {
    instanceId: 'antigravity-secondary',
    driver: 'antigravity',
    enabled: true,
    installed: true,
    status: 'error',
    availability: 'unavailable',
    models: [],
  };
  const opus = {
    instanceId: 'claudeAgent-pool',
    driver: 'claudeAgent',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'claude-opus-5-6', capabilities: { optionDescriptors: [{ id: 'effort', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };
  const at = new Date().toISOString();
  const resets = new Date(Date.now() + 84 * 3600_000).toISOString();
  writeFileSync(`${root}/caches/antigravity-pool.json`, JSON.stringify({
    instanceId: 'antigravity-pool',
    driver: 'antigravity',
    checkedAt: at,
    usageLimits: {
      checkedAt: at,
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 100, resetsAt: resets, windowDurationMins: 10080 }],
    },
  }));
  writeFileSync(cache, JSON.stringify({
    version: 1,
    fetchedAt: at,
    holds: {},
    inventory: { claudeAgent: { at, ok: true } },
    accounts: {
      claudeSeat: {
        driver: 'claudeAgent',
        checkedAt: at,
        attempt: { at, ok: true },
        usageLimits: {
          checkedAt: at,
          notApplicable: { session: 'verified Claude weekly-only response' },
          windows: [{ id: 'seven_day', kind: 'weekly', label: 'seven_day', usedPercent: 20, resetsAt: resets, windowDurationMins: 10080 }],
        },
      },
    },
  }), { mode: 0o600 });

  // Ambiguous enabled Antigravity with no hub providers must hold (return null) for both owner and sweeper.
  expect(workflowSeat(snapshot, [readyAgy, unavailableAgy], 'axstack-owner', cache, root)).toBeNull();
  expect(workflowSeat(snapshot, [readyAgy, unavailableAgy], 'axstack-sweeper', cache, root)).toBeNull();

  // With healthy Claude Opus present, both roles pick Opus (never exhausted Neon).
  expect(workflowSeat(snapshot, [readyAgy, unavailableAgy, opus], 'axstack-owner', cache, root)?.model).toEqual({
    instanceId: 'claudeAgent-pool', model: 'claude-opus-5-6', options: [{ id: 'effort', value: 'high' }],
  });
  expect(workflowSeat(snapshot, [readyAgy, unavailableAgy, opus], 'axstack-sweeper', cache, root)?.model).toEqual({
    instanceId: 'claudeAgent-pool', model: 'claude-opus-5-6', options: [{ id: 'effort', value: 'medium' }],
  });

  // With the secondary Antigravity sibling disabled and a healthy native cache, ready Antigravity resolves normally.
  const disabledAgy = { ...unavailableAgy, enabled: false };
  writeFileSync(`${root}/caches/antigravity-pool.json`, JSON.stringify({
    instanceId: 'antigravity-pool',
    driver: 'antigravity',
    checkedAt: at,
    usageLimits: {
      checkedAt: at,
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: resets, windowDurationMins: 10080 }],
    },
  }));
  expect(workflowSeat(snapshot, [readyAgy, disabledAgy], 'axstack-owner', cache, root)?.model).toEqual({
    instanceId: 'antigravity-pool', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'high' }],
  });
  expect(workflowSeat(snapshot, [readyAgy, disabledAgy], 'axstack-sweeper', cache, root)?.model).toEqual({
    instanceId: 'antigravity-pool', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'medium' }],
  });
});

test('workflowSeat honors persisted cohort manifest for historical exhausted block and invalidated cohort', async () => {
  const { workflowSeat } = await import('../../skills/axstack/scripts/pr-triage-binding.js');
  const root = makeTempRoot('workflow-cohort-parity-');
  const cache = `${root}/quota.json`;
  const owner = { id: 'axstack-owner', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'high', modeId: 'full-access' };
  const snapshot = { version: 1, roles: [owner] };
  const opus = {
    instanceId: 'claudeAgent-pool',
    driver: 'claudeAgent',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'claude-opus-5-6', capabilities: { optionDescriptors: [{ id: 'effort', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };
  const astra = {
    instanceId: 'codex-pool',
    driver: 'codex',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'gpt-6.3-astra', capabilities: { optionDescriptors: [{ id: 'reasoningEffort', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };
  const now = Date.now();
  const t0 = new Date(now - 20 * 60_000).toISOString();
  const t10m = new Date(now - 10 * 60_000).toISOString();
  const t20m = new Date(now - 1_000).toISOString();
  const resets = new Date(now + 70 * 3600_000).toISOString();

  // Repro A parity: seat A had 10% at T0, seat B had 100% exhausted at T10m (cohort=[B]), both failed at T20m.
  // OpenAI must stay exhausted via cohort=[B] so workflowSeat holds when OpenAI is the only provider.
  writeFileSync(cache, JSON.stringify({
    version: 1,
    fetchedAt: t20m,
    holds: {},
    inventory: { codex: { at: t20m, ok: true } },
    cohorts: { codex: { at: t10m, members: [{ key: 'seat-b', checkedAt: t10m }] } },
    accounts: {
      'seat-a': {
        driver: 'codex',
        checkedAt: t0,
        attempt: { at: t20m, ok: false },
        usageLimits: {
          checkedAt: t0,
          notApplicable: { session: 'verified Codex weekly-only response' },
          windows: [{ id: 'primary', kind: 'weekly', label: 'primary', usedPercent: 10, resetsAt: resets, windowDurationMins: 10080 }],
        },
      },
      'seat-b': {
        driver: 'codex',
        checkedAt: t10m,
        attempt: { at: t20m, ok: false },
        usageLimits: {
          checkedAt: t10m,
          notApplicable: { session: 'verified Codex weekly-only response' },
          windows: [{ id: 'primary', kind: 'weekly', label: 'primary', usedPercent: 100, resetsAt: resets, windowDurationMins: 10080 }],
        },
      },
    },
  }), { mode: 0o600 });

  expect(workflowSeat(snapshot, [astra], 'axstack-owner', cache)).toBeNull();
  expect(workflowSeat(snapshot, [astra, opus], 'axstack-owner', cache)?.model).toEqual({
    instanceId: 'claudeAgent-pool', model: 'claude-opus-5-6', options: [{ id: 'effort', value: 'high' }],
  });

  // Invalidated cohort (cohorts: {} with 95% seat remaining after sibling prune) drops to unknown (eligible), never reserve.
  writeFileSync(cache, JSON.stringify({
    version: 1,
    fetchedAt: t20m,
    holds: {},
    inventory: { codex: { at: t20m, ok: true } },
    cohorts: {},
    accounts: {
      'seat-a': {
        driver: 'codex',
        checkedAt: t0,
        attempt: { at: t20m, ok: false },
        usageLimits: {
          checkedAt: t0,
          notApplicable: { session: 'verified Codex weekly-only response' },
          windows: [{ id: 'primary', kind: 'weekly', label: 'primary', usedPercent: 95, resetsAt: resets, windowDurationMins: 10080 }],
        },
      },
    },
  }), { mode: 0o600 });
  expect(workflowSeat(snapshot, [astra], 'axstack-owner', cache)?.model).toEqual({
    instanceId: 'codex-pool', model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'high' }],
  });
});

test('workflowSeat and readBinding refuse Neon on verified newer or future Google blocks without writing, while ignoring unverified legacy caches', async () => {
  const { workflowSeat } = await import('../../skills/axstack/scripts/pr-triage-binding.js');
  const root = makeTempRoot('workflow-reconcile-google-');
  const cache = `${root}/quota.json`;
  mkdirSync(`${root}/caches`, { recursive: true });
  const owner = { id: 'axstack-owner', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'high', modeId: 'full-access' };
  const sweeper = { id: 'axstack-sweeper', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'medium', modeId: 'full-access' };
  const snapshot = { version: 1, roles: [owner, sweeper] };
  const neon = {
    instanceId: 'antigravity-pool',
    driver: 'antigravity',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'gemini-4-neon', capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };
  const opus = {
    instanceId: 'claudeAgent-pool',
    driver: 'claudeAgent',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'claude-opus-5-6', capabilities: { optionDescriptors: [{ id: 'effort', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };
  const now = Date.now();
  const tOld = new Date(now - 60_000).toISOString();
  const tNewer = new Date(now - 10_000).toISOString();
  const tFuture = new Date(now + 10_000).toISOString();
  const resets = new Date(now + 84 * 3600_000).toISOString();

  // Older healthy native publication (10% used at T - 60s).
  writeFileSync(`${root}/caches/antigravity-pool.json`, JSON.stringify({
    instanceId: 'antigravity-pool',
    driver: 'antigravity',
    checkedAt: tOld,
    usageLimits: {
      checkedAt: tOld,
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 10, resetsAt: resets, windowDurationMins: 10080 }],
    },
  }));

  const makeVerifiedCache = (instanceId, usedPercent, atIso) => {
    const key = accountKey({ driver: 'antigravity', id: instanceId });
    return JSON.stringify({
      version: 1,
      fetchedAt: atIso,
      holds: {},
      inventory: { antigravity: { at: atIso, ok: true } },
      cohorts: { antigravity: { at: atIso, members: [{ key, checkedAt: atIso }] } },
      accounts: {
        [key]: {
          driver: 'antigravity',
          checkedAt: atIso,
          attempt: { at: atIso, ok: true },
          usageLimits: {
            checkedAt: atIso,
            windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent, resetsAt: resets, windowDurationMins: 10080 }],
          },
        },
      },
    });
  };

  for (const [blockLabel, usedPercent] of [['exhausted', 100], ['reserve', 95]]) {
    for (const [clockLabel, atIso] of [['newer<=now', tNewer], ['future+10s', tFuture]]) {
      const wsBytes = makeVerifiedCache('antigravity-pool', usedPercent, atIso);
      writeFileSync(cache, wsBytes, { mode: 0o600 });
      expect(workflowSeat(snapshot, [neon], 'axstack-owner', cache, root), `owner ${blockLabel} ${clockLabel}`).toBeNull();
      expect(workflowSeat(snapshot, [neon], 'axstack-sweeper', cache, root), `sweeper ${blockLabel} ${clockLabel}`).toBeNull();
      expect(workflowSeat(snapshot, [neon, opus], 'axstack-owner', cache, root)?.model, `owner fallback ${blockLabel} ${clockLabel}`).toEqual({
        instanceId: 'claudeAgent-pool', model: 'claude-opus-5-6', options: [{ id: 'effort', value: 'high' }],
      });
      expect(workflowSeat(snapshot, [neon, opus], 'axstack-sweeper', cache, root)?.model, `sweeper fallback ${blockLabel} ${clockLabel}`).toEqual({
        instanceId: 'claudeAgent-pool', model: 'claude-opus-5-6', options: [{ id: 'effort', value: 'medium' }],
      });
      expect(await Bun.file(cache).text(), `no write ${blockLabel} ${clockLabel}`).toBe(wsBytes);

      const cliBytes = makeVerifiedCache('antigravity', usedPercent, atIso);
      const res = await binding({
        quota: cliBytes,
        agy: { quotaAge: 60_000, usedPercent: 10 },
      });
      expect(res.exitCode, `readBinding exit ${blockLabel} ${clockLabel}`).toBe(2);
      expect(res.out, `readBinding out ${blockLabel} ${clockLabel}`).toEqual({ status: 'unknown', reason: HELD });
      expect(res.unchanged, `readBinding unchanged ${blockLabel} ${clockLabel}`).toBe(true);
    }
  }

  // Unverified 10.2.1 legacy Google cache (no inventory/attempt/cohorts) never overrides a healthy native overlay.
  const makeLegacyCache = (instanceId, usedPercent) => {
    const key = accountKey({ driver: 'antigravity', id: instanceId });
    return JSON.stringify({
      version: 1,
      fetchedAt: tNewer,
      holds: {},
      accounts: {
        [key]: {
          driver: 'antigravity',
          checkedAt: tNewer,
          usageLimits: {
            checkedAt: tNewer,
            windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent, resetsAt: resets, windowDurationMins: 10080 }],
          },
        },
      },
    });
  };
  for (const [legacyLabel, usedPercent] of [['legacy-exhausted', 100], ['legacy-healthy', 20]]) {
    const wsBytes = makeLegacyCache('antigravity-pool', usedPercent);
    writeFileSync(cache, wsBytes, { mode: 0o600 });
    expect(workflowSeat(snapshot, [neon], 'axstack-owner', cache, root)?.model.model, `owner ${legacyLabel}`).toBe('gemini-4-neon');
    expect(workflowSeat(snapshot, [neon], 'axstack-sweeper', cache, root)?.model.model, `sweeper ${legacyLabel}`).toBe('gemini-4-neon');
    expect(await Bun.file(cache).text(), `legacy no write ${legacyLabel}`).toBe(wsBytes);

    const cliBytes = makeLegacyCache('antigravity', usedPercent);
    const res = await binding({
      quota: cliBytes,
      agy: { quotaAge: 60_000, usedPercent: 10 },
    });
    expect(res.exitCode, `readBinding ${legacyLabel}`).toBe(0);
    expect(res.out.status, `readBinding status ${legacyLabel}`).toBe('pass');
    expect(res.unchanged, `readBinding unchanged ${legacyLabel}`).toBe(true);
  }
});

test('built role-binding bundle has zero Bun.CryptoHasher/node:crypto and runs workflowBinding under Node', async () => {
  const root = makeTempRoot('workflow-node-bundle-');
  const outBundle = `${root}/role-binding.bundle.mjs`;
  const build = Bun.spawnSync([
    process.execPath, 'build', `${import.meta.dir}/../../skills/axstack/workflows/role-binding.mjs`,
    '--target=node', '--outfile', outBundle,
  ], { stdout: 'pipe', stderr: 'pipe' });
  expect(build.exitCode, new TextDecoder().decode(build.stderr)).toBe(0);
  const bundleCode = await Bun.file(outBundle).text();
  expect(bundleCode).not.toContain('Bun.CryptoHasher');
  expect(bundleCode).not.toContain('Bun.sleepSync');
  expect(bundleCode).not.toContain('node:crypto');
  // Strip embedded Bun RPC script string literals (passed to binding.bun -e); zero Bun. references may remain in Node code.
  const withoutEmbeddedRpc = bundleCode
    .replace(/var t3_workflow_read_default = `[\s\S]*?`;/, '')
    .replace(/var rpcScript = t3_workflow_read_default \+ `[\s\S]*?`;/, '');
  expect(withoutEmbeddedRpc).not.toMatch(/\bBun\./);

  const base = `${root}/t3`;
  mkdirSync(`${base}/userdata`, { recursive: true });
  mkdirSync(`${base}/caches`, { recursive: true });
  const owner = { id: 'axstack-owner', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'high', modeId: 'full-access' };
  const sweeper = { id: 'axstack-sweeper', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'medium', modeId: 'full-access' };
  const rolesPath = `${root}/roles.json`;
  writeFileSync(rolesPath, JSON.stringify({ version: 1, roles: [owner, sweeper] }));
  const tokenPath = `${root}/token`;
  writeFileSync(tokenPath, 'fixture-read-token', { mode: 0o600 });
  chmodSync(tokenPath, 0o600);

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, srv) {
      if (request.headers.get('authorization') === 'Bearer fixture-read-token' && srv.upgrade(request)) return;
      return new Response(null, { status: 403 });
    },
    websocket: {
      message(socket, raw) {
        const { id, tag } = JSON.parse(String(raw));
        const value = tag === 'server.getConfig' ? {
          providers: [{
            instanceId: 'antigravity-pool',
            driver: 'antigravity',
            installed: true,
            enabled: true,
            status: 'ready',
            models: [{
              slug: 'gemini-4-neon',
              capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }, { id: 'high' }] }] },
            }],
          }],
        } : null;
        socket.send(JSON.stringify({ _tag: 'Exit', requestId: id, exit: { _tag: 'Success', value } }));
      },
    },
  });

  const runtimePath = `${base}/userdata/server-runtime.json`;
  writeFileSync(runtimePath, JSON.stringify({ origin: String(server.url), pid: 12345, startedAt: '2026-12-26T00:00:00.000Z' }));
  const runnerPath = `${root}/run-node.mjs`;
  writeFileSync(runnerPath, `
import { workflowBinding } from ${JSON.stringify(outBundle)};
const [base, roles, token, bunBin, role, cachePath] = process.argv.slice(2);
if (typeof globalThis.Bun !== 'undefined') throw new Error('expected Node without Bun global');
const seat = await workflowBinding(base, { roles, registryTokenFile: token, bun: bunBin }, role, cachePath);
console.log(JSON.stringify(seat));
`);

  const runUnderNode = async (role, cachePath) => {
    const child = Bun.spawn(['node', runnerPath, base, rolesPath, tokenPath, process.execPath, role, cachePath], {
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exitCode, `node stderr: ${stderr}`).toBe(0);
    return JSON.parse(stdout.trim());
  };

  try {
    const now = Date.now();
    const resets = new Date(now + 84 * 3600_000).toISOString();
    const keyG = accountKey({ driver: 'antigravity', id: 'antigravity-pool' });
    const agyPath = `${base}/caches/antigravity-pool.json`;
    const cachePath = `${root}/quota.json`;

    // Case 1: valid 301s antigravity.json with stale quota.json resolves gemini-4-neon under Node (NOT null).
    const t301 = new Date(now - 301_000).toISOString();
    const tStale = new Date(now - 600_000).toISOString();
    writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity-pool',
      driver: 'antigravity',
      checkedAt: t301,
      usageLimits: {
        checkedAt: t301,
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: resets, windowDurationMins: 10080 }],
      },
    }));
    writeFileSync(cachePath, JSON.stringify({
      version: 1,
      fetchedAt: tStale,
      holds: {},
      inventory: { antigravity: { at: tStale, ok: true } },
      accounts: {},
    }), { mode: 0o600 });

    const okOwner = await runUnderNode('axstack-owner', cachePath);
    expect(okOwner?.model).toEqual({
      instanceId: 'antigravity-pool',
      model: 'gemini-4-neon',
      options: [{ id: 'thought_level', value: 'high' }],
    });

    // Case 2: newer verified exhaustion / reserve in quota.json vs older healthy antigravity.json returns null under Node.
    const tOld = new Date(now - 80_000).toISOString();
    const tNewer = new Date(now - 20_000).toISOString();
    writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity-pool',
      driver: 'antigravity',
      checkedAt: tOld,
      usageLimits: {
        checkedAt: tOld,
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 10, resetsAt: resets, windowDurationMins: 10080 }],
      },
    }));
    for (const [label, usedPercent] of [['exhausted', 100], ['reserve', 95]]) {
      writeFileSync(cachePath, JSON.stringify({
        version: 1,
        fetchedAt: tNewer,
        holds: {},
        inventory: { antigravity: { at: tNewer, ok: true } },
        cohorts: { antigravity: { at: tNewer, members: [{ key: keyG, checkedAt: tNewer }] } },
        accounts: {
          [keyG]: {
            driver: 'antigravity',
            checkedAt: tNewer,
            verified: true,
            attempt: { at: tNewer, ok: true },
            usageLimits: {
              checkedAt: tNewer,
              windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent, resetsAt: resets, windowDurationMins: 10080 }],
            },
          },
        },
      }), { mode: 0o600 });
      expect(await runUnderNode('axstack-owner', cachePath), `node reconcile ${label}`).toBeNull();
    }

    // Case 3: failed Google publication (inventory.antigravity.ok = false) after verified exhaustion still blocks older healthy antigravity.json.
    const tFailed = new Date(now - 10_000).toISOString();
    writeFileSync(cachePath, JSON.stringify({
      version: 1,
      fetchedAt: tNewer,
      holds: {},
      inventory: { antigravity: { at: tFailed, ok: false } },
      cohorts: { antigravity: { at: tNewer, members: [{ key: keyG, checkedAt: tNewer }] } },
      accounts: {
        [keyG]: {
          driver: 'antigravity',
          checkedAt: tNewer,
          verified: true,
          attempt: { at: tNewer, ok: true },
          usageLimits: {
            checkedAt: tNewer,
            windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 100, resetsAt: resets, windowDurationMins: 10080 }],
          },
        },
      },
    }), { mode: 0o600 });
    expect(await runUnderNode('axstack-owner', cachePath), 'node failed publication').toBeNull();

    // Also verify direct resolveWorkflowSeat bundle has literally zero Bun. tokens anywhere and executes under Node.
    const seatEntry = `${root}/seat-entry.mjs`;
    const seatBundle = `${root}/seat.bundle.mjs`;
    writeFileSync(seatEntry, `export { resolveWorkflowSeat } from ${JSON.stringify(CLI)};\n`);
    const seatBuild = Bun.spawnSync([
      process.execPath, 'build', seatEntry, '--target=node', '--outfile', seatBundle,
    ], { stdout: 'pipe', stderr: 'pipe' });
    expect(seatBuild.exitCode, new TextDecoder().decode(seatBuild.stderr)).toBe(0);
    const seatCode = await Bun.file(seatBundle).text();
    expect(seatCode).not.toMatch(/\bBun\./);
    expect(seatCode).not.toContain('node:crypto');

    const directRunner = `${root}/run-direct-node.mjs`;
    writeFileSync(directRunner, `
import { readFileSync } from 'node:fs';
import { resolveWorkflowSeat } from ${JSON.stringify(seatBundle)};
if (typeof globalThis.Bun !== 'undefined') throw new Error('expected Node without Bun global');
const [rolesPath, cachePath, base] = process.argv.slice(2);
const snapshot = JSON.parse(readFileSync(rolesPath, 'utf8'));
const providers = [{
  instanceId: 'antigravity-pool', driver: 'antigravity', installed: true, enabled: true, status: 'ready',
  models: [{ slug: 'gemini-4-neon', capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
}];
console.log(JSON.stringify(await resolveWorkflowSeat(snapshot, providers, 'axstack-owner', cachePath, base)));
`);
    const directBlocked = Bun.spawnSync(['node', directRunner, rolesPath, cachePath, base], { stdout: 'pipe', stderr: 'pipe' });
    expect(directBlocked.exitCode, new TextDecoder().decode(directBlocked.stderr)).toBe(0);
    expect(JSON.parse(new TextDecoder().decode(directBlocked.stdout).trim())).toBeNull();

    // Verify all 3 workflow entrypoints build cleanly for Node with zero Bun.CryptoHasher, Bun.sleepSync, or node:crypto.
    for (const entryName of ['axstack-dependabot-merge.mjs', 'axstack-fleet-cleanup.mjs', 'axstack-release-reinstall.mjs']) {
      const entryPath = `${import.meta.dir}/../../skills/axstack/workflows/entries/${entryName}`;
      const builtPath = `${root}/${entryName}.bundle.mjs`;
      const built = Bun.spawnSync([
        process.execPath, 'build', entryPath, '--target=node', '--outfile', builtPath,
      ], { stdout: 'pipe', stderr: 'pipe' });
      expect(built.exitCode, `${entryName}: ${new TextDecoder().decode(built.stderr)}`).toBe(0);
      const code = await Bun.file(builtPath).text();
      expect(code, `${entryName} zero Bun.CryptoHasher`).not.toContain('Bun.CryptoHasher');
      expect(code, `${entryName} zero Bun.sleepSync`).not.toContain('Bun.sleepSync');
      expect(code, `${entryName} zero node:crypto`).not.toContain('node:crypto');
    }

    // Verify pure mergeCache, reconcileDriverPool, and supersededClock export cleanly for Node with zero Bun.* or node:crypto.
    const mergeEntry = `${root}/merge-cache-entry.mjs`;
    const mergeBundle = `${root}/merge-cache.bundle.mjs`;
    writeFileSync(
      mergeEntry,
      `export { mergeCache, reconcileDriverPool, supersededClock } from ${JSON.stringify(`${import.meta.dir}/../../skills/axstack/scripts/quota-cache.js`)};\n`,
    );
    const mergeBuild = Bun.spawnSync([
      process.execPath, 'build', mergeEntry, '--target=node', '--format=esm', '--outfile', mergeBundle,
    ], { stdout: 'pipe', stderr: 'pipe' });
    expect(mergeBuild.exitCode, new TextDecoder().decode(mergeBuild.stderr)).toBe(0);
    const mergeCode = await Bun.file(mergeBundle).text();
    expect(mergeCode).not.toMatch(/\bBun\./);
    expect(mergeCode).not.toContain('node:crypto');
  } finally {
    await server.stop(true);
  }
});

test('resolveWorkflowSeat under Node preserves verified weekly Google blocks after shorter session reset and missing publication', async () => {
  const { gather } = await import('../../skills/axstack/scripts/quota-sources.js');
  const root = makeTempRoot('workflow-google-window-block-');
  const base = `${root}/t3`;
  mkdirSync(`${base}/userdata`, { recursive: true });
  mkdirSync(`${base}/caches`, { recursive: true });

  const seatEntry = `${root}/seat-entry.mjs`;
  const seatBundle = `${root}/seat.bundle.mjs`;
  writeFileSync(seatEntry, `export { resolveWorkflowSeat } from ${JSON.stringify(CLI)};\n`);
  const built = Bun.spawnSync([
    process.execPath, 'build', seatEntry, '--target=node', '--format=esm', '--outfile', seatBundle,
  ], { stdout: 'pipe', stderr: 'pipe' });
  expect(built.exitCode, new TextDecoder().decode(built.stderr)).toBe(0);
  const seatCode = await Bun.file(seatBundle).text();
  expect(seatCode).not.toMatch(/\bBun\./);
  expect(seatCode).not.toContain('node:crypto');

  const owner = { id: 'axstack-owner', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'high', modeId: 'full-access' };
  const sweeper = { id: 'axstack-sweeper', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'medium', modeId: 'full-access' };
  const rolesPath = `${root}/roles.json`;
  writeFileSync(rolesPath, JSON.stringify({ version: 1, roles: [owner, sweeper] }));
  const settingsPath = `${base}/userdata/settings.json`;
  const agyPath = `${base}/caches/antigravity.json`;
  const t3Settings = {
    providerInstances: { antigravity: { enabled: true, driver: 'antigravity' } },
    usageLimitSources: {},
  };
  writeFileSync(settingsPath, JSON.stringify(t3Settings));

  const runnerPath = `${root}/run-node-google.mjs`;
  writeFileSync(runnerPath, `
import { readFileSync } from 'node:fs';
import { resolveWorkflowSeat } from ${JSON.stringify(seatBundle)};
if (typeof globalThis.Bun !== 'undefined') throw new Error('expected Node without Bun global');
const [rolesPath, cachePath, baseDir, role] = process.argv.slice(2);
const snapshot = JSON.parse(readFileSync(rolesPath, 'utf8'));
const providers = [{
  instanceId: 'antigravity', driver: 'antigravity', installed: true, enabled: true, status: 'ready',
  models: [{ slug: 'gemini-4-neon', capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
}];
console.log(JSON.stringify(await resolveWorkflowSeat(snapshot, providers, role, cachePath, baseDir)));
`);

  const now = Date.now();
  const t0 = now - 40_000;
  const tOld = t0 - 60_000;
  const t1 = t0 + 1_000;
  const tSessionReset = new Date(t0 + 36_000).toISOString();
  const tWeeklyReset = new Date(t0 + 84 * 3600_000).toISOString();

  const writeAgy = (atMs, weeklyUsed, sessionUsed = null) => {
    const windows = [
      { id: 'gemini-weekly', kind: 'weekly', usedPercent: weeklyUsed, resetsAt: tWeeklyReset, windowDurationMins: 10080 },
    ];
    if (sessionUsed !== null) {
      windows.push({ id: 'gemini-5h', kind: 'session', usedPercent: sessionUsed, resetsAt: tSessionReset, windowDurationMins: 300 });
    }
    writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: new Date(atMs).toISOString(),
      usageLimits: { checkedAt: new Date(atMs).toISOString(), windows },
    }));
  };

  const scenarios = [
    { label: 'equal-rank-exhausted', seed: [100, 100], older: [90, 100] },
    { label: 'weekly-reserve-vs-session-throttle', seed: [95, null], older: [50, 95] },
  ];

  for (const sc of scenarios) {
    const cachePath = `${root}/${sc.label}.json`;
    writeAgy(t0, sc.seed[0], sc.seed[1]);
    await gather({ settings: t3Settings, settingsPath, agySettingsPath: settingsPath, cachePath, now: t0 });
    writeAgy(tOld, sc.older[0], sc.older[1]);
    await gather({ settings: t3Settings, settingsPath, agySettingsPath: settingsPath, cachePath, now: t1 });
    await Bun.file(agyPath).delete();

    for (const role of ['axstack-owner', 'axstack-sweeper']) {
      const proc = Bun.spawnSync(['node', runnerPath, rolesPath, cachePath, base, role], { stdout: 'pipe', stderr: 'pipe' });
      expect(proc.exitCode, `${sc.label} ${role}: ${new TextDecoder().decode(proc.stderr)}`).toBe(0);
      expect(JSON.parse(new TextDecoder().decode(proc.stdout).trim()), `${sc.label} ${role}`).toBeNull();
    }
  }
});

test('resolveWorkflowSeat reconciles future-stamped hub caches across clock rollback and catch-up under Bun and Node', async () => {
  const { resolveWorkflowSeat, workflowSeat } = await import('../../skills/axstack/scripts/pr-triage-binding.js');
  const { readCache, reconcileDriverPool } = await import('../../skills/axstack/scripts/quota-cache.js');
  const { pacePool } = await import('../../skills/axstack/scripts/quota-pace.js');
  const root = makeTempRoot('workflow-hub-clock-skew-');
  const owner = { id: 'axstack-owner', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'high', modeId: 'full-access' };
  const sweeper = { id: 'axstack-sweeper', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'medium', modeId: 'full-access' };
  const snapshot = { version: 1, roles: [owner, sweeper] };
  const neon = {
    instanceId: 'antigravity-pool',
    driver: 'antigravity',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'gemini-4-neon', capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };
  const astra = {
    instanceId: 'codex-pool',
    driver: 'codex',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'gpt-6.3-astra', capabilities: { optionDescriptors: [{ id: 'reasoningEffort', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };
  const opus = {
    instanceId: 'claudeAgent-pool',
    driver: 'claudeAgent',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'claude-opus-5-6', capabilities: { optionDescriptors: [{ id: 'effort', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };

  const writeHubCache = (cachePath, driver, usedPercent, seedMs) => {
    const atIso = new Date(seedMs).toISOString();
    const resetsIso = new Date(seedMs + 84 * 3600_000).toISOString();
    const key = accountKey({ driver, id: `${driver}-seat` });
    const windows = driver === 'codex'
      ? [{ id: 'primary', kind: 'weekly', label: 'primary', usedPercent, resetsAt: resetsIso, windowDurationMins: 10080 }]
      : [
          { id: 'seven_day', kind: 'weekly', label: 'seven_day', usedPercent, resetsAt: resetsIso, windowDurationMins: 10080 },
          { id: 'seven_day_fable', kind: 'weekly', label: 'seven_day_fable', usedPercent: 35, resetsAt: resetsIso, windowDurationMins: 10080 },
        ];
    const corroboration = driver === 'codex'
      ? 'verified Codex weekly-only response'
      : 'verified Claude weekly-only response';
    writeFileSync(cachePath, JSON.stringify({
      version: 1,
      fetchedAt: atIso,
      holds: {},
      inventory: { [driver]: { at: atIso, ok: true } },
      cohorts: { [driver]: { at: atIso, members: [{ key, checkedAt: atIso }] } },
      accounts: {
        [key]: {
          driver,
          checkedAt: atIso,
          verified: true,
          attempt: { at: atIso, ok: true },
          usageLimits: {
            checkedAt: atIso,
            notApplicable: { session: corroboration },
            windows,
          },
        },
      },
    }), { mode: 0o600 });
  };

  // Build pure Node bundle for resolveWorkflowSeat and verify zero Bun.* or node:crypto.
  const seatEntry = `${root}/hub-seat-entry.mjs`;
  const seatBundle = `${root}/hub-seat.bundle.mjs`;
  writeFileSync(seatEntry, `export { resolveWorkflowSeat } from ${JSON.stringify(CLI)};\n`);
  const built = Bun.spawnSync([
    process.execPath, 'build', seatEntry, '--target=node', '--format=esm', '--outfile', seatBundle,
  ], { stdout: 'pipe', stderr: 'pipe' });
  expect(built.exitCode, new TextDecoder().decode(built.stderr)).toBe(0);
  const code = await Bun.file(seatBundle).text();
  expect(code).not.toMatch(/\bBun\./);
  expect(code).not.toContain('node:crypto');

  const nodeRunner = `${root}/run-hub-node.mjs`;
  writeFileSync(nodeRunner, `
import { writeFileSync } from 'node:fs';
import { resolveWorkflowSeat } from ${JSON.stringify(seatBundle)};
if (typeof globalThis.Bun !== 'undefined') throw new Error('expected Node without Bun global');
const cfg = JSON.parse(process.argv[2]);
const seedMs = Date.now() - cfg.clockOffsetMs;
const atIso = new Date(seedMs).toISOString();
const resetsIso = new Date(seedMs + 84 * 3600_000).toISOString();
const windows = cfg.driver === 'codex'
  ? [{ id: 'primary', kind: 'weekly', label: 'primary', usedPercent: cfg.usedPercent, resetsAt: resetsIso, windowDurationMins: 10080 }]
  : [
      { id: 'seven_day', kind: 'weekly', label: 'seven_day', usedPercent: cfg.usedPercent, resetsAt: resetsIso, windowDurationMins: 10080 },
      { id: 'seven_day_fable', kind: 'weekly', label: 'seven_day_fable', usedPercent: 35, resetsAt: resetsIso, windowDurationMins: 10080 },
    ];
const corroboration = cfg.driver === 'codex'
  ? 'verified Codex weekly-only response'
  : 'verified Claude weekly-only response';
writeFileSync(cfg.cachePath, JSON.stringify({
  version: 1,
  fetchedAt: atIso,
  holds: {},
  inventory: { [cfg.driver]: { at: atIso, ok: true } },
  cohorts: { [cfg.driver]: { at: atIso, members: [{ key: cfg.key, checkedAt: atIso }] } },
  accounts: {
    [cfg.key]: {
      driver: cfg.driver,
      checkedAt: atIso,
      verified: true,
      attempt: { at: atIso, ok: true },
      usageLimits: {
        checkedAt: atIso,
        notApplicable: { session: corroboration },
        windows,
      },
    },
  },
}), { mode: 0o600 });
const result = await resolveWorkflowSeat(cfg.snapshot, cfg.providers, cfg.role, cfg.cachePath);
console.log(JSON.stringify(result));
`);

  const runNodeCase = (cfg) => {
    const proc = Bun.spawnSync(['node', nodeRunner, JSON.stringify(cfg)], { stdout: 'pipe', stderr: 'pipe' });
    expect(proc.exitCode, new TextDecoder().decode(proc.stderr)).toBe(0);
    return JSON.parse(new TextDecoder().decode(proc.stdout).trim());
  };

  const offsets = [
    { label: '-60s', offsetMs: -60_000, future: true },
    { label: '-1s', offsetMs: -1_000, future: true },
    { label: '0s', offsetMs: 0, future: false },
    { label: '+1s', offsetMs: 1_000, future: false },
  ];

  const drivers = [
    { label: 'codex-hub', driver: 'codex', provider: astra, model: 'gpt-6.3-astra', key: accountKey({ driver: 'codex', id: 'codex-seat' }) },
    { label: 'anthropic-hub', driver: 'claudeAgent', provider: opus, model: 'claude-opus-5-6', key: accountKey({ driver: 'claudeAgent', id: 'claudeAgent-seat' }) },
  ];

  for (const d of drivers) {
    for (const role of ['axstack-owner', 'axstack-sweeper']) {
      for (const off of offsets) {
        // 1. Blocked future/present hub seat (95% weekly reserve): holds across all offsets (-60s, -1s, 0s, +1s).
        const blockedCache = `${root}/blocked-${d.label}-${role}-${off.label}.json`;
        writeHubCache(blockedCache, d.driver, 95, Date.now() - off.offsetMs);
        expect(workflowSeat(snapshot, [d.provider], role, blockedCache), `bun sync blocked ${d.label} ${role} ${off.label}`).toBeNull();
        expect(await resolveWorkflowSeat(snapshot, [d.provider], role, blockedCache), `bun async blocked ${d.label} ${role} ${off.label}`).toBeNull();
        expect(runNodeCase({
          driver: d.driver, usedPercent: 95, clockOffsetMs: off.offsetMs, cachePath: `${root}/node-blocked-${d.label}-${role}-${off.label}.json`,
          key: d.key, snapshot, providers: [d.provider], role,
        }), `node blocked ${d.label} ${role} ${off.label}`).toBeNull();

        // 2. Healthy future hub seat (10% weekly, 1.80x) stays unmeasured at -60s/-1s (incumbent Neon kept) and beats unknown Neon at 0s/+1s.
        const healthyCache = `${root}/healthy-${d.label}-${role}-${off.label}.json`;
        writeHubCache(healthyCache, d.driver, 10, Date.now() - off.offsetMs);
        const expectedModel = off.future ? 'gemini-4-neon' : d.model;
        expect(workflowSeat(snapshot, [d.provider, neon], role, healthyCache)?.model.model,
          `bun sync healthy ${d.label} ${role} ${off.label}`).toBe(expectedModel);
        expect((await resolveWorkflowSeat(snapshot, [d.provider, neon], role, healthyCache))?.model.model,
          `bun async healthy ${d.label} ${role} ${off.label}`).toBe(expectedModel);
        expect(runNodeCase({
          driver: d.driver, usedPercent: 10, clockOffsetMs: off.offsetMs, cachePath: `${root}/node-healthy-${d.label}-${role}-${off.label}.json`,
          key: d.key, snapshot, providers: [d.provider, neon], role,
        })?.model.model, `node healthy ${d.label} ${role} ${off.label}`).toBe(expectedModel);
      }
    }
  }

  // Verify future Anthropic seat sanitizes fable gate without leaking future used/elapsed on both blocked and healthy caches.
  for (const [label, usedPercent, expectedState] of [['blocked', 95, 'reserve'], ['healthy', 10, 'unknown']]) {
    const cachePath = `${root}/fable-sanitize-${label}.json`;
    const now = Date.now();
    writeHubCache(cachePath, 'claudeAgent', usedPercent, now + 10_000);
    const localUnknown = pacePool('claude', [], { now });
    const reconciled = reconcileDriverPool('claudeAgent', localUnknown, readCache(cachePath), [], now, null, { live: false }).pool;
    expect(reconciled.state, `fable sanitize state ${label}`).toBe(expectedState);
    expect(reconciled.fable.used, `fable sanitize used ${label}`).toBeNull();
    expect(reconciled.fable.elapsed, `fable sanitize elapsed ${label}`).toBe(0);
    expect(reconciled.fable.autoOk, `fable sanitize autoOk ${label}`).toBe(false);
  }
});

test('workflowSeat and resolveWorkflowSeat block exhausted, reserve, or throttled Google overlays under future failed inventory', async () => {
  const { resolveWorkflowSeat, workflowSeat } = await import('../../skills/axstack/scripts/pr-triage-binding.js');
  const root = makeTempRoot('workflow-google-future-fail-');
  const base = `${root}/t3`;
  mkdirSync(`${base}/caches`, { recursive: true });
  const owner = { id: 'axstack-owner', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'high', modeId: 'full-access' };
  const sweeper = { id: 'axstack-sweeper', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'medium', modeId: 'full-access' };
  const snapshot = { version: 1, roles: [owner, sweeper] };
  const neon = {
    instanceId: 'antigravity-pool',
    driver: 'antigravity',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'gemini-4-neon', capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };
  const opus = {
    instanceId: 'claudeAgent-pool',
    driver: 'claudeAgent',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'claude-opus-5-6', capabilities: { optionDescriptors: [{ id: 'effort', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };

  const now = Date.now();
  const tFutureFail = new Date(now + 60_000).toISOString();
  const tOld = new Date(now - 30_000).toISOString();
  const tFresh = new Date(now - 2_000).toISOString();
  const weeklyReset = new Date(now + 84 * 3600_000).toISOString();
  const sessionReset = new Date(now + 2 * 3600_000).toISOString();
  const keyG = accountKey({ driver: 'antigravity', id: 'antigravity-pool' });

  const cacheBackgrounds = [
    ['empty', {
      version: 1,
      fetchedAt: tOld,
      holds: {},
      inventory: { antigravity: { at: tFutureFail, ok: false } },
      accounts: {},
    }],
    ['older-healthy', {
      version: 1,
      fetchedAt: tOld,
      holds: {},
      inventory: { antigravity: { at: tFutureFail, ok: false } },
      accounts: {
        [keyG]: {
          driver: 'antigravity',
          checkedAt: tOld,
          verified: true,
          attempt: { at: tOld, ok: true },
          usageLimits: {
            checkedAt: tOld,
            windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 10, resetsAt: weeklyReset, windowDurationMins: 10080 }],
          },
        },
      },
    }],
    ['missing-cohort-reserve', {
      version: 1,
      fetchedAt: tOld,
      holds: {},
      inventory: { antigravity: { at: tFutureFail, ok: false } },
      cohorts: {},
      accounts: {
        [keyG]: {
          driver: 'antigravity',
          checkedAt: tOld,
          verified: true,
          attempt: { at: tOld, ok: true },
          usageLimits: {
            checkedAt: tOld,
            windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 95, resetsAt: weeklyReset, windowDurationMins: 10080 }],
          },
        },
      },
    }],
  ];

  const publications = [
    ['timed-exhausted', [
      { id: 'gemini-weekly', kind: 'weekly', usedPercent: 100, resetsAt: weeklyReset, windowDurationMins: 10080 },
    ]],
    ['untimed-exhausted', [
      { id: 'gemini-weekly', kind: 'weekly', usedPercent: 100, windowDurationMins: 10080 },
    ]],
    ['timed-reserve', [
      { id: 'gemini-weekly', kind: 'weekly', usedPercent: 95, resetsAt: weeklyReset, windowDurationMins: 10080 },
    ]],
    ['timed-session-throttle', [
      { id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: weeklyReset, windowDurationMins: 10080 },
      { id: 'gemini-5h', kind: 'session', usedPercent: 95, resetsAt: sessionReset, windowDurationMins: 300 },
    ]],
  ];

  // Build pure Node bundle for resolveWorkflowSeat to confirm Node parity as well.
  const seatEntry = `${root}/future-fail-entry.mjs`;
  const seatBundle = `${root}/future-fail.bundle.mjs`;
  writeFileSync(seatEntry, `export { resolveWorkflowSeat } from ${JSON.stringify(CLI)};\n`);
  const built = Bun.spawnSync([
    process.execPath, 'build', seatEntry, '--target=node', '--format=esm', '--outfile', seatBundle,
  ], { stdout: 'pipe', stderr: 'pipe' });
  expect(built.exitCode, new TextDecoder().decode(built.stderr)).toBe(0);
  const bundleCode = await Bun.file(seatBundle).text();
  expect(bundleCode).not.toMatch(/\bBun\./);
  expect(bundleCode).not.toContain('node:crypto');

  const nodeRunner = `${root}/run-future-fail-node.mjs`;
  writeFileSync(nodeRunner, `
import { resolveWorkflowSeat } from ${JSON.stringify(seatBundle)};
if (typeof globalThis.Bun !== 'undefined') throw new Error('expected Node without Bun global');
const cfg = JSON.parse(process.argv[2]);
console.log(JSON.stringify(await resolveWorkflowSeat(cfg.snapshot, cfg.providers, cfg.role, cfg.cachePath, cfg.base)));
`);
  const runNode = (providers, role, cachePath) => {
    const proc = Bun.spawnSync(['node', nodeRunner, JSON.stringify({ snapshot, providers, role, cachePath, base })], {
      stdout: 'pipe', stderr: 'pipe',
    });
    expect(proc.exitCode, new TextDecoder().decode(proc.stderr)).toBe(0);
    return JSON.parse(new TextDecoder().decode(proc.stdout).trim());
  };

  const agyPath = `${base}/caches/antigravity-pool.json`;
  for (const [pubLabel, windows] of publications) {
    writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity-pool',
      driver: 'antigravity',
      checkedAt: tFresh,
      usageLimits: { checkedAt: tFresh, windows },
    }));
    for (const [bgLabel, cacheObj] of cacheBackgrounds) {
      const cachePath = `${root}/cache-${pubLabel}-${bgLabel}.json`;
      const cacheBytes = JSON.stringify(cacheObj);
      writeFileSync(cachePath, cacheBytes, { mode: 0o600 });
      for (const role of ['axstack-owner', 'axstack-sweeper']) {
        const tag = `${pubLabel}/${bgLabel}/${role}`;
        expect(workflowSeat(snapshot, [neon], role, cachePath, base), `sync alone ${tag}`).toBeNull();
        expect(await resolveWorkflowSeat(snapshot, [neon], role, cachePath, base), `async alone ${tag}`).toBeNull();
        expect(workflowSeat(snapshot, [neon, opus], role, cachePath, base)?.model.model, `sync fallback ${tag}`).toBe('claude-opus-5-6');
        expect((await resolveWorkflowSeat(snapshot, [neon, opus], role, cachePath, base))?.model.model, `async fallback ${tag}`).toBe('claude-opus-5-6');
        expect(await Bun.file(cachePath).text(), `read-only ${tag}`).toBe(cacheBytes);
      }
      if (pubLabel === 'timed-exhausted' || pubLabel === 'untimed-exhausted') {
        expect(runNode([neon], 'axstack-owner', cachePath), `node alone ${pubLabel}/${bgLabel}`).toBeNull();
        expect(runNode([neon, opus], 'axstack-owner', cachePath)?.model.model, `node fallback ${pubLabel}/${bgLabel}`).toBe('claude-opus-5-6');
      }
    }
  }
});

test('workflowSeat and resolveWorkflowSeat hold Neon at T+61s after merged crossed-window weekly exhaustion under future failed inventory', async () => {
  const { resolveWorkflowSeat, workflowSeat } = await import('../../skills/axstack/scripts/pr-triage-binding.js');
  const { remember } = await import('../../skills/axstack/scripts/quota-cache.js');
  const root = makeTempRoot('workflow-crossed-window-');
  const base = `${root}/t3`;
  mkdirSync(`${base}/caches`, { recursive: true });
  const owner = { id: 'axstack-owner', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'high', modeId: 'full-access' };
  const sweeper = { id: 'axstack-sweeper', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'medium', modeId: 'full-access' };
  const snapshot = { version: 1, roles: [owner, sweeper] };
  const neon = {
    instanceId: 'antigravity-pool',
    driver: 'antigravity',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'gemini-4-neon', capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };
  const opus = {
    instanceId: 'claudeAgent-pool',
    driver: 'claudeAgent',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'claude-opus-5-6', capabilities: { optionDescriptors: [{ id: 'effort', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };

  // Place T at now - 61s so workflowSeat/resolveWorkflowSeat run at T+61s (after old T+30s session reset, with antigravity.json missing).
  const now = Date.now();
  const t = now - 61_000;
  const tOld = t - 100_000;
  const tPub = t - 2_000;
  const tSessionReset = t + 30_000;
  const tFutureFail = t + 60_000;
  const tWeeklyReset = t + 24 * 3600_000;
  const tNewSessionReset = t + 5 * 3600_000;
  const keyG = accountKey({ driver: 'antigravity', id: 'antigravity-pool' });

  const prevCache = {
    version: 1,
    fetchedAt: new Date(tOld).toISOString(),
    holds: {},
    inventory: { antigravity: { at: new Date(tFutureFail).toISOString(), ok: false } },
    cohorts: { antigravity: { at: new Date(tOld).toISOString(), members: [{ key: keyG, checkedAt: new Date(tOld).toISOString() }] } },
    accounts: {
      [keyG]: {
        driver: 'antigravity',
        checkedAt: new Date(tOld).toISOString(),
        verified: true,
        attempt: { at: new Date(tOld).toISOString(), ok: true },
        usageLimits: {
          checkedAt: new Date(tOld).toISOString(),
          windows: [
            { id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 50, resetsAt: new Date(tWeeklyReset).toISOString(), windowDurationMins: 10080 },
            { id: 'gemini_5h', kind: 'session', label: 'gemini_5h', usedPercent: 95, resetsAt: new Date(tSessionReset).toISOString(), windowDurationMins: 300 },
          ],
        },
      },
    },
  };

  const newerExhausted = {
    id: 'antigravity-pool',
    driver: 'antigravity',
    attempt: { at: new Date(t).toISOString(), ok: true },
    usageLimits: {
      checkedAt: new Date(tPub).toISOString(),
      windows: [
        { id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 100, resetsAt: new Date(tWeeklyReset).toISOString(), windowDurationMins: 10080 },
        { id: 'gemini_5h', kind: 'session', label: 'gemini_5h', usedPercent: 0, resetsAt: new Date(tNewSessionReset).toISOString(), windowDurationMins: 300 },
      ],
    },
  };

  const merged = remember(prevCache, [newerExhausted], t, ['antigravity'], {
    antigravity: { at: new Date(t).toISOString(), ok: true },
  });
  const cachePath = `${root}/crossed-window-quota.json`;
  writeFileSync(cachePath, JSON.stringify(merged), { mode: 0o600 });

  // No antigravity.json in base/caches: both scheduled roles must hold Neon and never select it.
  for (const role of ['axstack-owner', 'axstack-sweeper']) {
    expect(workflowSeat(snapshot, [neon], role, cachePath, base), `sync alone ${role}`).toBeNull();
    expect(await resolveWorkflowSeat(snapshot, [neon], role, cachePath, base), `async alone ${role}`).toBeNull();
    expect(workflowSeat(snapshot, [neon, opus], role, cachePath, base)?.model.model, `sync fallback ${role}`).toBe('claude-opus-5-6');
    expect((await resolveWorkflowSeat(snapshot, [neon, opus], role, cachePath, base))?.model.model, `async fallback ${role}`).toBe('claude-opus-5-6');
  }
});

test('workflowBinding forwards base so an exhausted 301s native antigravity.json holds Google on an empty quota.json', async () => {
  const { workflowBinding } = await import('../../skills/axstack/workflows/role-binding.mjs');
  const root = makeTempRoot('workflow-binding-base-forward-');
  const base = `${root}/t3`;
  mkdirSync(`${base}/userdata`, { recursive: true });
  mkdirSync(`${base}/caches`, { recursive: true });
  const owner = { id: 'axstack-owner', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'high', modeId: 'full-access' };
  const sweeper = { id: 'axstack-sweeper', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'medium', modeId: 'full-access' };
  const rolesPath = `${root}/roles.json`;
  writeFileSync(rolesPath, JSON.stringify({ version: 1, roles: [owner, sweeper] }));
  const tokenPath = `${root}/token`;
  writeFileSync(tokenPath, 'fixture-read-token', { mode: 0o600 });
  chmodSync(tokenPath, 0o600);

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, srv) {
      if (request.headers.get('authorization') === 'Bearer fixture-read-token' && srv.upgrade(request)) return;
      return new Response(null, { status: 403 });
    },
    websocket: {
      message(socket, raw) {
        const { id, tag } = JSON.parse(String(raw));
        const value = tag === 'server.getConfig' ? {
          providers: [{
            instanceId: 'antigravity',
            driver: 'antigravity',
            installed: true,
            enabled: true,
            status: 'ready',
            models: [{
              slug: 'gemini-4-neon',
              capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }, { id: 'high' }] }] },
            }],
          }],
        } : null;
        socket.send(JSON.stringify({ _tag: 'Exit', requestId: id, exit: { _tag: 'Success', value } }));
      },
    },
  });

  writeFileSync(`${base}/userdata/server-runtime.json`, JSON.stringify({
    origin: String(server.url),
    pid: 12345,
    startedAt: '2026-12-26T00:00:00.000Z',
  }));
  const cachePath = `${root}/quota.json`;
  writeFileSync(cachePath, JSON.stringify({
    version: 1,
    fetchedAt: null,
    accounts: {},
    inventory: {},
    holds: {},
  }), { mode: 0o600 });

  const bindingCfg = { roles: rolesPath, registryTokenFile: tokenPath, bun: process.execPath };
  const agyPath = `${base}/caches/antigravity.json`;
  const now = Date.now();
  const t301 = new Date(now - 301_000).toISOString();
  const resets = new Date(now + 84 * 3600_000).toISOString();

  try {
    // Positive sanity check: healthy 301s native antigravity.json resolves gemini-4-neon through workflowBinding.
    writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: t301,
      usageLimits: {
        checkedAt: t301,
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: resets, windowDurationMins: 10080 }],
      },
    }));
    const healthy = await workflowBinding(base, bindingCfg, 'axstack-owner', cachePath);
    expect(healthy?.model).toEqual({
      instanceId: 'antigravity',
      model: 'gemini-4-neon',
      options: [{ id: 'thought_level', value: 'high' }],
    });

    // Regression check: exhausted 301s native antigravity.json with empty quota.json MUST return null
    // (dropping base forwarding in role-binding.mjs would fall back to unknown Google and pick gemini-4-neon).
    writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: t301,
      usageLimits: {
        checkedAt: t301,
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 100, resetsAt: resets, windowDurationMins: 10080 }],
      },
    }));
    expect(await workflowBinding(base, bindingCfg, 'axstack-owner', cachePath)).toBeNull();
    expect(await workflowBinding(base, bindingCfg, 'axstack-sweeper', cachePath)).toBeNull();
  } finally {
    await server.stop(true);
  }
});

test('workflowSeat and resolveWorkflowSeat fail closed on corrupt or unreadable quota.json while missing ENOENT still overlays native Antigravity', async () => {
  const { resolveWorkflowSeat, workflowSeat } = await import('../../skills/axstack/scripts/pr-triage-binding.js');
  const root = makeTempRoot('workflow-corrupt-quota-');
  const base = `${root}/t3`;
  mkdirSync(`${base}/caches`, { recursive: true });
  const owner = { id: 'axstack-owner', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'high', modeId: 'full-access' };
  const sweeper = { id: 'axstack-sweeper', provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId: 'medium', modeId: 'full-access' };
  const snapshot = { version: 1, roles: [owner, sweeper] };
  const neon = {
    instanceId: 'antigravity-pool',
    driver: 'antigravity',
    enabled: true,
    installed: true,
    status: 'ready',
    models: [{ slug: 'gemini-4-neon', capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  };

  const now = Date.now();
  const t301 = new Date(now - 301_000).toISOString();
  const resets = new Date(now + 84 * 3600_000).toISOString();
  const futureHold = new Date(now + 3600_000).toISOString();
  writeFileSync(`${base}/caches/antigravity-pool.json`, JSON.stringify({
    instanceId: 'antigravity-pool',
    driver: 'antigravity',
    checkedAt: t301,
    usageLimits: {
      checkedAt: t301,
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: resets, windowDurationMins: 10080 }],
    },
  }));

  // 1. Genuine missing quota.json (ENOENT) still resolves native 301s Antigravity Neon binding.
  const missingCache = `${root}/missing-quota.json`;
  expect(workflowSeat(snapshot, [neon], 'axstack-owner', missingCache, base)?.model).toEqual({
    instanceId: 'antigravity-pool',
    model: 'gemini-4-neon',
    options: [{ id: 'thought_level', value: 'high' }],
  });
  expect((await resolveWorkflowSeat(snapshot, [neon], 'axstack-sweeper', missingCache, base))?.model).toEqual({
    instanceId: 'antigravity-pool',
    model: 'gemini-4-neon',
    options: [{ id: 'thought_level', value: 'medium' }],
  });

  // 2. Existing corrupt, invalid-schema, malformed-field, or directory quota.json fails closed (returns null).
  const invalidCases = [
    ['invalid-json', '{not-json}'],
    ['version-2', JSON.stringify({ version: 2, accounts: {}, holds: {} })],
    ['accounts-null-with-hold', JSON.stringify({ version: 1, accounts: null, inventory: {}, holds: { claude: futureHold } })],
    ['holds-null', JSON.stringify({ version: 1, accounts: {}, inventory: {}, holds: null })],
  ];
  for (const [label, payload] of invalidCases) {
    const badPath = `${root}/bad-${label}.json`;
    writeFileSync(badPath, payload, { mode: 0o600 });
    for (const role of ['axstack-owner', 'axstack-sweeper']) {
      expect(workflowSeat(snapshot, [neon], role, badPath, base), `workflowSeat ${label} ${role}`).toBeNull();
      expect(await resolveWorkflowSeat(snapshot, [neon], role, badPath, base), `resolveWorkflowSeat ${label} ${role}`).toBeNull();
    }
    expect(await Bun.file(badPath).text(), `${label} unchanged`).toBe(payload);
  }

  const dirPath = `${root}/quota-dir.json`;
  mkdirSync(dirPath, { mode: 0o700 });
  for (const role of ['axstack-owner', 'axstack-sweeper']) {
    expect(workflowSeat(snapshot, [neon], role, dirPath, base), `workflowSeat dir ${role}`).toBeNull();
    expect(await resolveWorkflowSeat(snapshot, [neon], role, dirPath, base), `resolveWorkflowSeat dir ${role}`).toBeNull();
  }

  // 3. CLI readBinding also fails closed on corrupt quota.json while resolving when quota.json is missing (ENOENT).
  const missingCli = await binding({ noQuota: true, agy: { quotaAge: 301_000, usedPercent: 20 } });
  expect(missingCli.exitCode).toBe(0);
  expect(missingCli.out).toEqual({ status: 'pass', binding: { model: selection, runtimeMode: 'full-access' } });

  for (const [label, payload] of invalidCases) {
    const res = await binding({ quota: payload, agy: { quotaAge: 301_000, usedPercent: 20 } });
    expect(res.exitCode, `readBinding ${label} exit`).toBe(2);
    expect(res.out, `readBinding ${label} out`).toEqual({ status: 'unknown', reason: HELD });
    expect(res.unchanged, `readBinding ${label} unchanged`).toBe(true);
  }
});
