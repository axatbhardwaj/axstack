import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { makeTempRoot } from '../installer/helpers.js';

const skill = `${import.meta.dir}/../../skills/axstack`;
const identity = 'axstack-pr-triage@2';
const runId = '0'.repeat(32);
const threadId = 'report-thread';
const selection = { instanceId: 'antigravity', model: 'gemini-helium', options: [{ id: 'thought_level', value: 'medium' }] };

async function evaluate(generator) {
  let next = generator.next();
  while (!next.done) next = generator.next(await next.value());
  return next.value;
}

const effect = (run) => ({ *[Symbol.iterator]() { return yield run; }, run });

async function fixture(repositories, {
  models = ['gemini-helium', 'gemini-4-neon'], quota = true, options = ['medium'], effective = selection, age = 0, drift = false, repeat = false,
  quotaAge = 0, usedPercent = 10, weekly = {}, xdgHold = false, extraReading = null,
  report = { outcome: 'done', value: JSON.stringify({ status: 'complete', ranked: repositories.includes('four-normal/project')
    ? [{ url: 'https://github.com/four-normal/project/pull/16', ci: 'SUCCESS', reviews: 'APPROVED',
      mergeable: 'MERGEABLE', unresolvedThreads: 0, stale: false, reason: 'ci' }] : [] }), thread: { threadId } },
} = {}) {
  const root = makeTempRoot('axstack-triage-workflow-');
  const base = `${root}/base`;
  const work = `${base}/workflows`;
  const skills = `${root}/skills`;
  for (const directory of [work, `${base}/userdata`, `${skills}/scripts`]) mkdirSync(directory, { recursive: true });
  copyFileSync(`${skill}/workflows/bundles/${identity.replace('@', '-v')}.mjs`, `${work}/triage.mjs`);
  for (const script of ['classification.js', 'quota-cache.js', 'quota-pick.js', 'quota-pace.js', 'pr-triage-binding.js', 't3-workflow-read.js']) {
    copyFileSync(`${skill}/scripts/${script}`, `${skills}/scripts/${script}`);
  }
  if (quota) {
    mkdirSync(`${root}/.cache/axstack`, { recursive: true });
    const checkedAt = new Date(Date.now() - quotaAge).toISOString();
    const fixture = { driver: 'antigravity', checkedAt, usageLimits: { checkedAt, windows: [
      { id: 'weekly', kind: 'weekly', usedPercent, windowDurationMins: 10080, ...weekly },
      { id: 'session', kind: 'session', usedPercent, windowDurationMins: 300 },
    ] } };
    const accounts = extraReading ? { fixture, other: { ...fixture, ...extraReading } } : { fixture };
    const cache = { version: 1, fetchedAt: new Date().toISOString(), holds: {}, accounts };
    writeFileSync(`${root}/.cache/axstack/quota.json`, JSON.stringify(cache));
    if (xdgHold) {
      mkdirSync(`${root}/xdg/axstack`, { recursive: true });
      const holds = { google: new Date(Date.now() + 60_000).toISOString() };
      writeFileSync(`${root}/xdg/axstack/quota.json`, JSON.stringify({ ...cache, holds }));
    }
  }
  mkdirSync(`${skills}/references`);
  copyFileSync(`${skill}/references/pr-triage-collect.js`, `${skills}/references/pr-triage-collect.js`);
  writeFileSync(`${skills}/roles.json`, JSON.stringify({ version: 1, roles: [{
    id: 'axstack-sweeper', provider: 'antigravity', modeId: 'full-access', model: 'gemini-4-neon', thinkingOptionId: 'medium',
  }] }));
  writeFileSync(`${root}/gh`, `#!/bin/sh\nexec '${process.execPath}' --no-env-file '${import.meta.dir}/pr-triage-forge-fixture.js' "$@"\n`, { mode: 0o700 });
  writeFileSync(`${root}/bun`, `#!/bin/sh
printf '%s:%s:%s\\n' "\${AXSTACK_TRIAGE_TEST_SECRET:+set}" "\${GH_TOKEN:+set}" "\${XDG_CACHE_HOME:+set}" >> '${root}/helper-env'
HOME='${root}' PATH='${root}':"$PATH" TRIAGE_TEST_TRACE='${root}/forge.jsonl' exec '${process.execPath}' "$@"
`, { mode: 0o700 });
  writeFileSync(`${root}/registry-token`, 'fixture-read-token', { mode: 0o600 });
  const binding = JSON.stringify({ bun: `${root}/bun`, skillsDirectory: skills, project: 'fixture-project',
    registryTokenFile: `${root}/registry-token`, repositories });
  writeFileSync(`${root}/binding.json`, binding, { mode: 0o600 });
  const bindingDigest = new Bun.CryptoHasher('sha256').update(binding).digest('hex');
  writeFileSync(`${base}/.axstack-workflows.json`, JSON.stringify({
    workflows: { [identity]: { binding: `${root}/binding.json`, bindingDigest } },
  }), { mode: 0o600 });
  if (drift) writeFileSync(`${root}/binding.json`, binding + '\n');

  const rpcReads = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      if (request.headers.get('authorization') === 'Bearer fixture-read-token' && server.upgrade(request)) return;
      return new Response(null, { status: 403 });
    },
    websocket: {
      message(socket, raw) {
        const { id, tag, payload } = JSON.parse(raw);
        rpcReads.push(tag);
        const value = tag === 'server.getConfig' ? { providers: [{
          instanceId: 'antigravity', driver: 'antigravity', installed: true, enabled: true, status: 'ready', models: models.map((slug) => ({
            slug, capabilities: { optionDescriptors: [{ id: 'thought_level', options: options.map((id) => ({ id })) }] },
          })),
        }] } : tag === 'orchestration.getThreadProjection' && payload.threadId === threadId ? {
          thread: { id: threadId, modelSelection: effective, runtimeMode: 'full-access' },
        } : null;
        socket.send(JSON.stringify({ _tag: 'Exit', requestId: id, exit: { _tag: 'Success', value } }));
      },
    },
  });
  writeFileSync(`${base}/userdata/server-runtime.json`, JSON.stringify({ origin: String(server.url) }));

  const calls = [];
  const previous = Object.fromEntries(['Effect', 'Option', 'Schema', 'T3'].map((name) => [name, globalThis[name]]));
  const testEnv = { XDG_CACHE_HOME: xdgHold ? `${root}/xdg` : `${root}/.cache`, AXSTACK_TRIAGE_TEST_SECRET: 'fixture-secret', GH_TOKEN: 'fixture-forge-token' };
  const savedEnv = Object.fromEntries(Object.keys(testEnv).map((name) => [name, process.env[name]]));
  Object.assign(process.env, testEnv);
  const scheduledAt = new Date(Date.now() - age).toISOString();
  const runs = [{ status: 'running', key: `trigger:axstack-pr-triage/daily:02:00:all:${scheduledAt}`, id: runId }];
  let claim;
  Object.assign(globalThis, {
    Effect: {
      gen: (body) => effect(() => evaluate(body())),
      tryPromise: ({ try: read, catch: failure }) => effect(() => read().catch((error) => { throw failure(error); })),
    },
    Schema: { Json: {}, String: {}, Boolean: {}, Struct: () => ({}) }, Option: { isSome: Boolean },
    T3: {
      workflow: (name, options, body) => ({ name, options, body }), daily: (time) => time,
      step: (_name, _options, operation) => operation, runs: () => effect(() => runs),
      stop: (detail) => effect(() => ({ status: 'stopped', detail })),
      store: { entry: () => ({ get: effect(() => claim), set: (value) => effect(() => { claim = { value }; }) }), transaction: (operation) => operation },
      agent: { try: (name, request) => effect(() => {
        calls.push({ name, ...request });
        return report;
      }) },
    },
  });
  try {
    const { default: workflow } = await import(`${work}/triage.mjs`);
    expect(workflow.options.triggers).toEqual(['02:00']);
    const result = await workflow.body({ scheduledAt }).run().catch((error) => ({ status: 'paused', detail: error.message }));
    if (repeat) runs[0].id = '1'.repeat(32);
    const again = repeat ? await workflow.body({ scheduledAt }).run() : null;
    const helperEnv = (await Bun.file(`${root}/helper-env`).text().catch(() => '')).trim().split('\n');
    return { result, again, calls, rpcReads, scheduledAt, helperEnv, forge: await Bun.file(`${root}/forge.jsonl`).text().catch(() => '') };
  } finally {
    Object.assign(globalThis, previous);
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await server.stop(true);
  }
}

test.each([
  ['quiet', ['five/project'], [{ repo: 'five/project', coverage: { status: 'pass' }, prs: [] }]],
  ['normal', ['four-normal/project'], [{ repo: 'four-normal/project', coverage: { status: 'pass' }, prs: [{ number: 16 }] }]],
])('scheduled %s night sends one report with reconciled forge facts', async (decision, repositories, expected) => {
  const { result, again, calls, rpcReads, scheduledAt } = await fixture(repositories, { repeat: true });
  expect(result).toEqual({ decision, scheduledAt, threadId, binding: 'pass' });
  expect(again.detail).toContain('already claimed');
  expect(rpcReads).toEqual(['server.getConfig', 'orchestration.getThreadProjection']);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ model: selection, runtimeMode: 'full-access', project: 'fixture-project' });
  const { brief } = calls[0];
  expect(brief.startsWith(`AXSTACK-WAKE ${identity} run ${runId}\n`)).toBe(true);
  expect(brief).toContain('Report the top three PRs');
  expect(brief).not.toContain('UNTRUSTED_RAW_FORGE_TEXT');
  expect(JSON.parse(brief.split('Collected JSON data:\n')[1]).repositories).toMatchObject(expected);
});

test('unavailable configured effort holds before starting the report agent', async () => {
  const { result, calls, rpcReads } = await fixture(['five/project'], { options: ['low'] });
  expect(result).toEqual({ status: 'paused', detail: 'report catalog or Google quota requires verification' });
  expect(rpcReads).toEqual(['server.getConfig']);
  expect(calls).toEqual([]);
});

test('only the binding helper receives XDG_CACHE_HOME and only the forge helper receives the token', async () => {
  const { helperEnv } = await fixture(['five/project']);
  expect(helperEnv).toEqual([':set:', '::set', '::set']);
});

test('host binding drift and stale slots hold before consulting the forge or provider', async () => {
  for (const options of [{ drift: true }, { age: 601_000 }]) {
    const { result, calls, rpcReads, forge } = await fixture(['five/project'], options);
    expect(result.status).toBe(options.drift ? 'paused' : 'stopped');
    expect(result.detail).toMatch(/changed|stale/);
    expect(calls).toEqual([]);
    expect(rpcReads).toEqual([]);
    expect(forge).toBe('');
  }
});

test('an effective binding mismatch holds a started report', async () => {
  const { result, calls, rpcReads } = await fixture(['five/project'], {
    effective: { ...selection, options: [{ id: 'thought_level', value: 'low' }] },
  });
  expect(result).toEqual({ status: 'paused', detail: 'effective report agent binding mismatched' });
  expect(calls).toHaveLength(1);
  expect(rpcReads).toEqual(['server.getConfig', 'orchestration.getThreadProjection']);
});

test.each([
  ['report agent did not start', { outcome: 'failed' }],
  ['report agent did not return a report', { outcome: 'done', value: '', thread: { threadId } }],
])('nightly triage pauses when the %s', async (detail, report) => {
  const { result, calls } = await fixture(['five/project'], { report });
  expect(result).toEqual({ status: 'paused', detail });
  expect(calls).toHaveLength(1);
});

test.each(['two/project', 'field-unknown/project', 'four/project'])('partial coverage for %s stays visible without classification', async (repo) => {
  const { result, calls, rpcReads } = await fixture([repo]);
  expect(result.status).toBe('paused');
  expect(result.detail).toContain('verification');
  expect(result.detail).toContain(repo);
  expect(calls).toEqual([]);
  expect(rpcReads).toEqual([]);
});

test('nightly fallback checks the effective Neon binding and holds unknown quota', async () => {
  const neon = { ...selection, model: 'gemini-4-neon' };
  const { result, calls } = await fixture(['five/project'], { models: [neon.model], effective: neon });
  expect(result.binding).toBe('pass');
  expect(calls[0].model).toEqual(neon);
  const blocked = await fixture(['five/project'], { quota: false, models: [neon.model] });
  expect(blocked.result.status).toBe('paused');
  expect(blocked.calls).toEqual([]);
});

test.each(['unsure', '{"status":"ambiguous","ranked":[]}', '{"status":"complete","ranked":[]}'])(
  'unverified or incomplete report %s pauses after binding readback', async (value) => {
    const { result, calls } = await fixture(['four-normal/project'], { models: ['gemini-4-neon'], effective: { ...selection, model: 'gemini-4-neon' },
      report: { outcome: 'done', value, thread: { threadId } } });
    expect(calls).toHaveLength(1);
    expect(result.status).toBe('paused');
    expect(result.detail).toContain('verification');
  });

test('ambiguous report catalog holds before starting an agent', async () => {
  const { result, calls } = await fixture(['five/project'], { models: [selection.model, selection.model] });
  expect(result.status).toBe('paused');
  expect(calls).toEqual([]);
});

test('nightly report accepts a measured Google reading four minutes into the sync interval', async () => {
  const { result } = await fixture(['five/project'], { quotaAge: 240_000 });
  expect(result.binding).toBe('pass');
});

test('nightly report honors the XDG Google hold over a fresh unheld default cache', async () => {
  const { result, calls } = await fixture(['five/project'], { xdgHold: true });
  expect(result.status).toBe('paused');
  expect(calls).toEqual([]);
});

test.each([
  { quotaAge: 391_000 }, { quotaAge: 240_000, usedPercent: 100 }, { quotaAge: 240_000, usedPercent: 95 },
  { extraReading: { checkedAt: 'invalid' } }, { extraReading: { checkedAt: undefined } },
  { extraReading: { usageLimits: { windows: [] } } }, { quotaAge: -60_000 },
])('nightly report holds invalid, stale or blocked Google quota despite recent fetch %j', async (options) => {
  const { result, calls } = await fixture(['five/project'], options);
  expect(result.status).toBe('paused');
  expect(calls).toEqual([]);
});

test('nightly freshness allowance preserves the stale headroom penalty at reserve', async () => {
  // At 95% elapsed and 93% used the five-point penalty turns +2 headroom into -3.
  const weekly = { usedPercent: 93, resetsAt: new Date(Date.now() + 0.05 * 10080 * 60_000).toISOString() };
  expect((await fixture(['five/project'], { weekly })).result.binding).toBe('pass');
  const stale = await fixture(['five/project'], { weekly, quotaAge: 240_000 });
  expect(stale.result.status).toBe('paused');
  expect(stale.calls).toEqual([]);
});
