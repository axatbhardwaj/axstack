import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { makeTempRoot } from '../installer/helpers.js';

test('only gh receives the forge credential and neither helper inherits unrelated secrets', () => {
  const tmp = makeTempRoot('c10-env-');
  const module = `${import.meta.dir}/../../skills/axstack/workflows/dependabot-runtime.mjs`;
  writeFileSync(`${tmp}/gh`, '#!/bin/sh\nprintf \'HTTP/2 200 OK\\n\\n["%s","%s"]\\n\' "$GH_TOKEN" "$C10_SECRET"\n', {
    mode: 0o700,
  });
  const call = Bun.spawnSync(
    [
      process.execPath,
      '-e',
      `
    import {github, run} from ${JSON.stringify(module)};
    const helper = await run('sh', ['-c', 'printf "%s:%s" "$GH_TOKEN" "$C10_SECRET"']);
    console.log(JSON.stringify({helper, forge: (await github('fixture')).body}));
  `,
    ],
    {
      env: {
        ...process.env,
        PATH: `${tmp}:${process.env.PATH}`,
        GH_TOKEN: 'fixture-token',
        C10_SECRET: 'fixture-secret',
      },
    },
  );
  expect(call.exitCode).toBe(0);
  expect(JSON.parse(call.stdout.toString())).toEqual({ helper: ':', forge: ['fixture-token', ''] });
});

test('the shared T3 RPC bridge resolves the owner seat and checks its effective thread options', async () => {
  const { driverReadback } = await import('../../skills/axstack/workflows/dependabot-runtime.mjs');
  const { workflowBinding } = await import('../../skills/axstack/workflows/role-binding.mjs');
  const base = makeTempRoot('c10-owner-rpc-');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(`${base}/userdata`);
  const threadId = 'workflow:fixture';
  const worktreePath = `${base}/checkout`;
  const token = `${base}/token`;
  const roles = `${base}/roles.json`;
  const t3 = `${base}/t3`;
  const seat = { instanceId: 'antigravity', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'high' }] };
  let options = seat.options;
  const tags = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, listener) {
      if (request.headers.get('authorization') !== 'Bearer fixture-token' || !listener.upgrade(request)) {
        return new Response(null, { status: 403 });
      }
    },
    websocket: {
      message(socket, message) {
        const { id, tag, payload } = JSON.parse(message);
        tags.push(tag);
        const value =
          tag === 'server.getConfig'
            ? {
                providers: [
                  {
                    instanceId: 'antigravity',
                    driver: 'antigravity',
                    enabled: true,
                    installed: true,
                    status: 'ready',
                    models: [
                      {
                        slug: seat.model,
                        capabilities: {
                          optionDescriptors: [
                            {
                              id: 'thought_level',
                              options: [{ id: 'high' }],
                            },
                          ],
                        },
                      },
                    ],
                  },
                ],
              }
            : {
                thread: { id: payload.threadId, runtimeMode: 'full-access', modelSelection: { ...seat, options } },
              };
        socket.send(JSON.stringify({ _tag: 'Exit', requestId: id, exit: { _tag: 'Success', value } }));
      },
    },
  });
  try {
    writeFileSync(token, 'fixture-token', { mode: 0o600 });
    writeFileSync(
      roles,
      JSON.stringify({
        version: 1,
        roles: [
          {
            id: 'axstack-owner',
            provider: 'antigravity',
            modeId: 'full-access',
            model: 'gemini-4-neon',
            thinkingOptionId: 'high',
          },
        ],
      }),
    );
    writeFileSync(
      `${base}/userdata/server-runtime.json`,
      JSON.stringify({
        origin: server.url.origin,
        startedAt: 'fixture',
        pid: process.pid,
      }),
    );
    const view = {
      thread: {
        threadId,
        status: 'completed',
        archived: false,
        pinned: false,
        createdBy: 'system',
        creationSource: 'server',
        worktreePath,
        providerInstanceId: seat.instanceId,
        model: seat.model,
        runtimeMode: 'full-access',
      },
    };
    writeFileSync(t3, '#!/bin/sh\nprintf "%s\\n" ' + "'" + JSON.stringify(view) + "'\n", { mode: 0o700 });

    const binding = { bun: process.execPath, roles, registryTokenFile: token, t3 };
    const expected = await workflowBinding(base, binding, 'axstack-owner', base + '/quota.json');
    expect(expected).toEqual({ model: seat, runtimeMode: 'full-access' });
    expect(await driverReadback(base, binding, expected, worktreePath, threadId)).toEqual(view);
    options = [{ id: 'thought_level', value: 'low' }];
    expect(await driverReadback(base, binding, expected, worktreePath, threadId)).toBeNull();
    expect(tags).toEqual([
      'server.getConfig',
      'orchestration.getThreadProjection',
      'orchestration.getThreadProjection',
    ]);
  } finally {
    await server.stop(true);
  }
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
  const opus = provider('claudeAgent', 'claude-opus-5-5', 'effort');
  const astra = provider('codex', 'gpt-6.3-astra', 'reasoningEffort');
  for (const roles of [[sweeper], [owner, owner], [{ ...owner, modeId: 'auto' }], [{ ...owner, thinkingOptionId: 'medium' }]]) {
    expect(workflowSeat({ version: 1, roles }, [neon], owner.id, cache)).toBeNull();
  }
  for (const providers of [[neon, neon], [{ ...neon, supportedRuntimeModes: ['auto'] }],
    [{ ...neon, availability: 'unavailable' }], [{ ...neon, supportsTextGeneration: false }]]) {
    expect(workflowSeat(snapshot, providers, owner.id, cache)).toBeNull();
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
  expect(seat(owner.id)).toEqual({ instanceId: 'claudeAgent-pool', model: 'claude-opus-5-5',
    options: [{ id: 'effort', value: 'high' }] });
  expect(seat(sweeper.id)).toEqual({ instanceId: 'claudeAgent-pool', model: 'claude-opus-5-5',
    options: [{ id: 'effort', value: 'medium' }] });
  expect(await Bun.file(cache).text()).toBe(bytes);
  // A measured Opus lead of 10 or more takes the owner seat from an unknown Neon incumbent.
  const at = new Date().toISOString();
  const resets = new Date(Date.now() + 84 * 3600_000).toISOString();
  const opusLead = JSON.stringify({ version: 1, holds: {}, accounts: { seat: { driver: 'claudeAgent', checkedAt: at,
    usageLimits: { checkedAt: at, notApplicable: { session: 'verified Claude weekly-only response' },
      windows: [{ id: 'seven_day', kind: 'weekly', label: 'seven_day', usedPercent: 10, resetsAt: resets, windowDurationMins: 10080 }] } } } });
  writeFileSync(cache, opusLead, { mode: 0o600 });
  expect(seat(owner.id)).toEqual({ instanceId: 'claudeAgent-pool', model: 'claude-opus-5-5',
    options: [{ id: 'effort', value: 'high' }] });
  expect(seat(sweeper.id).model).toBe(owner.model);
  expect(await Bun.file(cache).text()).toBe(opusLead);
});
