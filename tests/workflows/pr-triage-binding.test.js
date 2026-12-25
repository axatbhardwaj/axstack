import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { makeTempRoot } from '../installer/helpers.js';

// Runs the shipped pr-triage-binding.js CLI against a loopback T3 stub and fixture quota caches.
const CLI = `${import.meta.dir}/../../skills/axstack/scripts/pr-triage-binding.js`;
const threadId = 'report-thread';
const selection = { instanceId: 'antigravity', model: 'gemini-helium', options: [{ id: 'thought_level', value: 'medium' }] };
const SWEEPER = { id: 'axstack-sweeper', provider: 'antigravity', modeId: 'full-access', model: 'gemini-4-neon', thinkingOptionId: 'medium' };
const HELD = 'report catalog or Google quota requires verification';

function quotaCache({ quotaAge = 0, usedPercent = 10, weekly = {}, extraReading = null, holds = {} } = {}) {
  const checkedAt = new Date(Date.now() - quotaAge).toISOString();
  const fixture = { driver: 'antigravity', checkedAt, usageLimits: { checkedAt, windows: [
    { id: 'weekly', kind: 'weekly', usedPercent, windowDurationMins: 10080, ...weekly },
    { id: 'session', kind: 'session', usedPercent, windowDurationMins: 300 },
  ] } };
  const accounts = extraReading ? { fixture, other: { ...fixture, ...extraReading } } : { fixture };
  return JSON.stringify({ version: 1, fetchedAt: new Date().toISOString(), holds, accounts });
}

async function binding({
  models = ['gemini-helium', 'gemini-4-neon'], options = ['medium'], providers = null, roles = [SWEEPER],
  effective = selection, quota = {}, noQuota = false, xdgHold = false, tokenMode = 0o600, thread = undefined, args = null,
} = {}) {
  const root = makeTempRoot('axstack-triage-binding-');
  const home = `${root}/home`;
  const xdg = `${root}/xdg`;
  for (const directory of [`${home}/.cache/axstack`, `${xdg}/axstack`]) mkdirSync(directory, { recursive: true });
  const bytes = noQuota ? null : quotaCache(quota);
  if (bytes) writeFileSync(`${home}/.cache/axstack/quota.json`, bytes, { mode: 0o600 });
  const xdgBytes = bytes && xdgHold
    ? JSON.stringify({ ...JSON.parse(bytes), holds: { google: new Date(Date.now() + 60_000).toISOString() } }) : null;
  if (xdgBytes) writeFileSync(`${xdg}/axstack/quota.json`, xdgBytes, { mode: 0o600 });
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
  writeFileSync(`${root}/runtime.json`, JSON.stringify({ origin: String(server.url) }));
  try {
    const argv = args ?? [`${root}/runtime.json`, `${root}/token`, `${root}/roles.json`, ...(thread ? [thread] : [])];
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

test('a fresh catalog and Google quota resolve the report seat over loopback and leave the cache unchanged', async () => {
  const { exitCode, out, rpcReads, unchanged } = await binding();
  expect(exitCode).toBe(0);
  expect(out).toEqual({ status: 'pass', binding: { model: selection, runtimeMode: 'full-access' } });
  expect(rpcReads).toEqual(['server.getConfig']);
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
  ['missing quota cache', { noQuota: true }],
])('%s holds with exit 2', async (_label, options) => {
  const { exitCode, out, unchanged } = await binding(options);
  expect(exitCode).toBe(2);
  expect(out).toEqual({ status: 'unknown', reason: HELD });
  expect(unchanged).toBe(true);
});

// T3 clears supportsTextGeneration when Antigravity has an MCP server or hook, but its agent threads still run.
const AGENT_ONLY = { instanceId: 'antigravity', driver: 'antigravity', installed: true, enabled: true, status: 'ready',
  auth: { status: 'authenticated' }, supportedRuntimeModes: ['auto', 'full-access'], supportsTextGeneration: false,
  models: [{ slug: 'gemini-4-neon', capabilities: { optionDescriptors: [{ id: 'thought_level', options: [{ id: 'medium' }] }] } }] };

test('a ready provider without T3 background text generation still resolves the report seat', async () => {
  const { exitCode, out } = await binding({ providers: [AGENT_ONLY] });
  expect(out).toEqual({ status: 'pass', binding: { model: { ...selection, model: 'gemini-4-neon' }, runtimeMode: 'full-access' } });
  expect(exitCode).toBe(0);
});

test.each([
  ['disabled', { enabled: false }], ['uninstalled', { installed: false }], ['not ready', { status: 'warning' }],
  ['unavailable', { availability: 'unavailable' }], ['unauthenticated', { auth: { status: 'unauthenticated' } }],
  ['without full access', { supportedRuntimeModes: ['auto'] }],
])('a provider that is %s still holds', async (_label, state) => {
  const { exitCode, out } = await binding({ providers: [{ ...AGENT_ONLY, ...state, supportsTextGeneration: true }] });
  expect(exitCode).toBe(2);
  expect(out).toEqual({ status: 'unknown', reason: HELD });
});

test('a model that T3 marks without text generation still holds', async () => {
  const models = AGENT_ONLY.models.map((model) => ({ ...model, supportsTextGeneration: false }));
  const { exitCode, out } = await binding({ providers: [{ ...AGENT_ONLY, models }] });
  expect(exitCode).toBe(2);
  expect(out).toEqual({ status: 'unknown', reason: HELD });
});

test('Neon fallback resolves when it is the only report model', async () => {
  const { exitCode, out } = await binding({ models: ['gemini-4-neon'] });
  expect(exitCode).toBe(0);
  expect(out.binding.model).toEqual({ ...selection, model: 'gemini-4-neon' });
});

test('the XDG Google hold wins over a fresh unheld default cache', async () => {
  const { exitCode, out, unchanged } = await binding({ xdgHold: true });
  expect(exitCode).toBe(2);
  expect(out.reason).toBe(HELD);
  expect(unchanged).toBe(true);
});

test('a Google reading four minutes into the sync interval still resolves', async () => {
  expect((await binding({ quota: { quotaAge: 240_000 } })).exitCode).toBe(0);
});

// T3 probes Google with its own login and publishes the result, including third-party windows.
const publishedLimits = (age, { weekly = 10, windows = null } = {}) => ({ checkedAt: new Date(Date.now() - age).toISOString(), windows: windows ?? [
  { id: 'gemini-5h', kind: 'session', label: 'Session', usedPercent: 10, windowDurationMins: 300 },
  { id: 'gemini-weekly', kind: 'weekly', label: 'Weekly', usedPercent: weekly, windowDurationMins: 10080 },
  { id: '3p-weekly', kind: 'weekly', label: 'Claude and GPT', usedPercent: 100, windowDurationMins: 10080 },
] });

test.each([['stale', { quota: { quotaAge: 3600_000 } }], ['missing', { noQuota: true }]])(
  'a recent T3 Google reading resolves the report seat when the quota cache is %s', async (_label, cache) => {
    const { exitCode, out, unchanged } = await binding({ ...cache, providers: [{ ...AGENT_ONLY, usageLimits: publishedLimits(240_000) }] });
    expect(out.binding?.model.model).toBe('gemini-4-neon');
    expect(exitCode).toBe(0);
    expect(unchanged).toBe(true);
  });

test.each([
  ['old', publishedLimits(391_000)], ['future', publishedLimits(-60_000)], ['exhausted', publishedLimits(1000, { weekly: 100 })],
  ['third-party only', publishedLimits(1000, { windows: [{ id: '3p-weekly', kind: 'weekly', usedPercent: 1, windowDurationMins: 10080 }] })],
  ['undated', { ...publishedLimits(1000), checkedAt: undefined }],
  ['malformed', publishedLimits(1000, { windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: '10' }] })],
])('a T3 Google reading that is %s does not rescue a stale cache', async (_label, usageLimits) => {
  const { exitCode, out } = await binding({ quota: { quotaAge: 3600_000 }, providers: [{ ...AGENT_ONLY, usageLimits }] });
  expect(exitCode).toBe(2);
  expect(out.reason).toBe(HELD);
});

test('a manual Google hold beats a recent T3 reading', async () => {
  const { exitCode } = await binding({ xdgHold: true, providers: [{ ...AGENT_ONLY, usageLimits: publishedLimits(1000) }] });
  expect(exitCode).toBe(2);
});

test.each([
  { quotaAge: 391_000 }, { quotaAge: 240_000, usedPercent: 100 }, { quotaAge: 240_000, usedPercent: 95 },
  { extraReading: { checkedAt: 'invalid' } }, { extraReading: { checkedAt: undefined } },
  { extraReading: { usageLimits: { windows: [] } } }, { quotaAge: -60_000 },
])('stale, future, blocked or malformed Google quota beside a fresh reading holds %j', async (quota) => {
  const { exitCode, out, unchanged } = await binding({ quota });
  expect(exitCode).toBe(2);
  expect(out.reason).toBe(HELD);
  expect(unchanged).toBe(true);
});

test('the freshness allowance keeps the stale headroom penalty at reserve', async () => {
  // At 95% elapsed and 93% used the five-point penalty turns +2 headroom into -3.
  const weekly = { usedPercent: 93, resetsAt: new Date(Date.now() + 0.05 * 10080 * 60_000).toISOString() };
  expect((await binding({ quota: { weekly } })).exitCode).toBe(0);
  expect((await binding({ quota: { weekly, quotaAge: 240_000 } })).exitCode).toBe(2);
});

test('workflow seats respect installed authority, live modes and quota holds without writing the cache', async () => {
  const { workflowSeat } = await import('../../skills/axstack/scripts/pr-triage-binding.js');
  const root = makeTempRoot('workflow-seats-');
  const cache = root + '/quota.json';
  const role = (id, thinkingOptionId) => ({
    id, provider: 'antigravity', model: 'gemini-4-neon', thinkingOptionId, modeId: 'full-access',
  });
  const owner = role('axstack-owner', 'high');
  const sweeper = role('axstack-sweeper', 'medium');
  const snapshot = { version: 1, roles: [owner, sweeper] };
  const provider = (driver, slug, id) => ({
    instanceId: driver + '-pool', driver, enabled: true, installed: true, status: 'ready',
    models: [{ slug, capabilities: { optionDescriptors: [{ id, options: [{ id: 'medium' }, { id: 'high' }] }] } }],
  });
  const neon = provider('antigravity', owner.model, 'thought_level');
  const opus = provider('claudeAgent', 'claude-opus-5-6', 'effort');
  const astra = provider('codex', 'gpt-6.3-astra', 'reasoningEffort');
  for (const roles of [[sweeper], [owner, owner], [{ ...owner, modeId: 'auto' }], [{ ...owner, thinkingOptionId: 'medium' }]]) {
    expect(workflowSeat({ version: 1, roles }, [neon], owner.id, cache)).toBeNull();
  }
  for (const providers of [[neon, neon], [{ ...neon, supportedRuntimeModes: ['auto'] }],
    [{ ...neon, availability: 'unavailable' }], [{ ...neon, auth: { status: 'unauthenticated' } }]]) {
    expect(workflowSeat(snapshot, providers, owner.id, cache)).toBeNull();
  }
  for (const id of [owner.id, sweeper.id]) {
    expect(workflowSeat(snapshot, [{ ...neon, supportsTextGeneration: false }], id, cache)?.model.model).toBe(owner.model);
  }
  const providers = [astra, opus, neon];
  const seat = (id) => workflowSeat(snapshot, providers, id, cache)?.model;
  expect(seat(owner.id)).toEqual({ instanceId: 'antigravity-pool', model: owner.model,
    options: [{ id: 'thought_level', value: 'high' }] });
  expect(seat(sweeper.id).model).toBe(owner.model);
  const until = new Date(Date.now() + 60_000).toISOString();
  const bytes = JSON.stringify({ version: 1, accounts: {}, holds: { google: until } });
  writeFileSync(cache, bytes, { mode: 0o600 });
  // With Neon held and no measured pool the owner's Opus near-tie preference stands.
  expect(seat(owner.id)).toEqual({ instanceId: 'claudeAgent-pool', model: 'claude-opus-5-6',
    options: [{ id: 'effort', value: 'high' }] });
  expect(seat(sweeper.id)).toEqual({ instanceId: 'claudeAgent-pool', model: 'claude-opus-5-6',
    options: [{ id: 'effort', value: 'medium' }] });
  expect(await Bun.file(cache).text()).toBe(bytes);
  // A measured Opus lead of 10 or more takes the owner seat from an unknown Neon incumbent.
  const at = new Date().toISOString();
  const resets = new Date(Date.now() + 84 * 3600_000).toISOString();
  const opusLead = JSON.stringify({ version: 1, holds: {}, accounts: { seat: { driver: 'claudeAgent', checkedAt: at,
    usageLimits: { checkedAt: at, notApplicable: { session: 'verified Claude weekly-only response' },
      windows: [{ id: 'seven_day', kind: 'weekly', label: 'seven_day', usedPercent: 10, resetsAt: resets, windowDurationMins: 10080 }] } } } });
  writeFileSync(cache, opusLead, { mode: 0o600 });
  expect(seat(owner.id)).toEqual({ instanceId: 'claudeAgent-pool', model: 'claude-opus-5-6',
    options: [{ id: 'effort', value: 'high' }] });
  expect(seat(sweeper.id).model).toBe(owner.model);
  expect(await Bun.file(cache).text()).toBe(opusLead);
});
