import { afterEach, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { makeTempRoot } from '../installer/helpers.js';
// Shares the capacity fixtures; running this file alone also runs those tests.
import {
  activity, directRequest, fakeLoadProbes, fixture, HOSTS, plannedAttempt, reserve, save,
} from './worker-placement-capacity.test.js';

const TEMP = makeTempRoot('placement-session-');
const CLI = `${process.cwd()}/bin/axstack-entry.js`;
// Run an isolated copy of the skill scripts, as an installed skill would.
const SCRIPTS = `${TEMP}/skills/axstack/scripts`;
cpSync('skills/axstack/scripts', SCRIPTS, { recursive: true });
const SESSION = `${SCRIPTS}/placement-session.js`;
// The guard rejects observations captured before it started.
const SETTLE_MS = 150;

function environment() {
  const home = mkdtempSync(`${TEMP}/home-`);
  const probes = mkdtempSync(`${TEMP}/probes-`);
  const scratch = mkdtempSync(`${TEMP}/scratch-`);
  const config = (dir, name, value) => {
    mkdirSync(`${home}/.config/${dir}`, { recursive: true });
    writeFileSync(`${home}/.config/${dir}/${name}`, JSON.stringify(value), { mode: 0o600 });
  };
  config('haoshoku', 'fleet.json', { hosts: HOSTS.map((hostname) => ({ hostname })) });
  config('axstack', 'fleet-routing.json', { pool: HOSTS });
  fakeLoadProbes(probes);
  const bun = process.execPath.slice(0, process.execPath.lastIndexOf('/'));
  return { scratch, probes, env: { ...Bun.env, HOME: home, FIXTURE: probes, TMPDIR: scratch,
    PATH: `${probes}:${bun}:${Bun.env.PATH}` } };
}

async function* lines(stream) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    const parts = buffer.split('\n');
    buffer = parts.pop();
    for (const part of parts) yield JSON.parse(part);
  }
}

const sessions = [];
afterEach(async () => {
  for (const { child } of sessions.splice(0)) {
    child.kill('SIGKILL');
    await child.exited;
  }
});

function start({ env }, cli = CLI) {
  const child = Bun.spawn([process.execPath, SESSION, '--cli', cli],
    { env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  const reader = lines(child.stdout);
  const session = {
    child,
    next: async () => (await reader.next()).value,
    // Sends raw text or bytes, then one newline.
    async send(raw) {
      child.stdin.write(raw);
      child.stdin.write('\n');
      child.stdin.flush();
      return (await reader.next()).value;
    },
    call: (message) => session.send(JSON.stringify(message)),
  };
  sessions.push(session);
  return session;
}

// Live input at the real current time with the session clock left to the helper.
function live(items, reservationId) {
  const { now, ...input } = activity(fixture(Date.now()), items, { forReservation: reservationId });
  return input;
}

async function prepared(session) {
  expect(await session.next()).toMatchObject({ op: 'ready', ok: true, grantsAuthority: false });
  await Bun.sleep(SETTLE_MS);
  const items = [];
  const reservedAt = Date.now() - 10;
  const recheck = reserve(items, fixture(reservedAt), 'first', reservedAt, reservedAt + 100_000);
  const input = live(items, 'first');
  const request = directRequest(plannedAttempt(input, items[0].itemId, Date.now()), 'first');
  expect(await session.call({ op: 'prepare', input, request }))
    .toMatchObject({ op: 'prepare', ok: true, hold: null, grantsAuthority: false });
  const attempt = save(items, input, 'first', recheck, Date.now());
  await Bun.sleep(SETTLE_MS);
  return { items, request: directRequest(attempt, 'first') };
}

test('describes the newline JSON protocol in help', () => {
  const result = Bun.spawnSync([process.execPath, SESSION, '--help']);
  expect(result.exitCode).toBe(0);
  const help = result.stdout.toString();
  for (const text of ['--cli', '"op"', 'rank', 'prepare', 'consume', 'delegate_task', 'grants no authority']) {
    expect(help).toContain(text);
  }
});

test.each([[[]], [['--cli', 'bin/axstack-entry.js']], [['--cli', '/nonexistent/axstack']]])(
  'refuses %j without an absolute executable CLI', (args) => {
    const result = Bun.spawnSync([process.execPath, SESSION, ...args], { stdin: 'ignore' });
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe('');
  },
);

test('ranks, prepares and consumes one exact request through the real CLI', async () => {
  const fixtureEnv = environment();
  const session = start(fixtureEnv);
  expect(await session.next()).toMatchObject({ op: 'ready', ok: true });
  const [scratch] = readdirSync(fixtureEnv.scratch);
  expect(statSync(`${fixtureEnv.scratch}/${scratch}`).mode & 0o777).toBe(0o700);
  await Bun.sleep(SETTLE_MS);
  const items = [];
  const reservedAt = Date.now() - 10;
  const recheck = reserve(items, fixture(reservedAt), 'first', reservedAt, reservedAt + 100_000);
  const input = live(items, 'first');
  const rank = await session.call({ op: 'rank', input });
  expect(rank).toMatchObject({ op: 'rank', ok: true, hold: null, exitCode: 0, grantsAuthority: false });
  expect(rank.placement.routes.map(({ host }) => host)).toEqual(['iobook']);

  const planned = directRequest(plannedAttempt(input, items[0].itemId, Date.now()), 'first');
  expect(await session.call({ op: 'consume', input, request: planned })).toMatchObject({ ok: false });
  expect(await session.call({ op: 'prepare', input, request: planned })).toMatchObject({ ok: true });
  const attempt = save(items, input, 'first', recheck, Date.now());
  await Bun.sleep(SETTLE_MS);
  const request = directRequest(attempt, 'first');
  const changed = { ...request, role: 'review' };
  expect(await session.call({ op: 'consume', input: live(items, 'first'), request: changed }))
    .toMatchObject({ op: 'consume', ok: false });
  expect(await session.call({ op: 'prepare', input: live(items, 'first'), request }))
    .toMatchObject({ op: 'prepare', ok: false });
}, 30_000);

test('consumes once after prepare and save in one uninterrupted process', async () => {
  const fixtureEnv = environment();
  const session = start(fixtureEnv);
  const { items, request } = await prepared(session);
  expect(await session.call({ op: 'consume', input: live(items, 'first'), request }))
    .toMatchObject({ op: 'consume', ok: true, hold: null, grantsAuthority: false });
  expect(await session.call({ op: 'consume', input: live(items, 'first'), request }))
    .toMatchObject({ op: 'consume', ok: false });
  session.child.stdin.end();
  expect(await session.next()).toMatchObject({ op: 'exit', ok: true });
  expect(await session.child.exited).toBe(0);
  expect(readdirSync(fixtureEnv.scratch)).toEqual([]);
}, 30_000);

test.each(['SIGTERM', 'end of input'])('holds a prepared attempt after %s', async (how) => {
  const fixtureEnv = environment();
  const session = start(fixtureEnv);
  const { items, request } = await prepared(session);
  if (how === 'end of input') session.child.stdin.end();
  else session.child.kill(how);
  expect(await session.next()).toMatchObject({ op: 'exit', ok: false, hold: expect.stringMatching(/reconcile/) });
  expect(await session.child.exited).not.toBe(0);
  expect(readdirSync(fixtureEnv.scratch)).toEqual([]);

  const resumed = start(environment());
  expect(await resumed.next()).toMatchObject({ op: 'ready', ok: true });
  expect(await resumed.call({ op: 'consume', input: live(items, 'first'), request }))
    .toMatchObject({ op: 'consume', ok: false });
  resumed.child.stdin.end();
  await resumed.child.exited;
}, 30_000);

test.each([
  ['malformed JSON', 'not json'],
  ['unknown operation', { op: 'delegate', input: {} }],
  ['caller time', { op: 'rank', input: { now: 0 } }],
  ['rank with a request', { op: 'rank', input: {}, request: {} }],
  ['prepare without a request', { op: 'prepare', input: {} }],
])('holds %s and keeps serving', async (_name, message) => {
  const session = start(environment());
  expect(await session.next()).toMatchObject({ op: 'ready' });
  session.child.stdin.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`);
  session.child.stdin.flush();
  expect(await session.next()).toMatchObject({ ok: false, hold: expect.any(String), grantsAuthority: false });
  expect(await session.call({ op: 'rank', input: {} })).toMatchObject({ op: 'rank', ok: false });
  session.child.stdin.end();
  expect(await session.child.exited).toBe(0);
});

test.each([
  ['a consume without a request', ({ input }) => JSON.stringify({ op: 'consume', input })],
  ['malformed JSON', () => '{"op":"consume"'],
  ['duplicate keys', ({ input, request }) =>
    `{"op":"rank","op":"consume","input":${JSON.stringify(input)},"request":${JSON.stringify(request)}}`],
  ['caller time', ({ input, request }) => JSON.stringify({ op: 'consume', input: { ...input, now: Date.now() }, request })],
  ['invalid UTF-8', ({ input, request }) => {
    const [head, tail] = JSON.stringify({ op: 'consume', input: { ...input, note: '@' }, request }).split('"@"');
    return Buffer.concat([Buffer.from(`${head}"`), Buffer.from([0xff]), Buffer.from(`"${tail}`)]);
  }],
  ['an oversized line', () => `"${'x'.repeat(32 * 1024 * 1024)}"`],
  ['a rank gap', ({ input }) => JSON.stringify({ op: 'rank', input })],
])('forfeits a prepared request after %s', async (_name, line) => {
  const session = start(environment());
  const { items, request } = await prepared(session);
  const input = live(items, 'first');
  expect(await session.send(line({ input, request }))).toMatchObject({ ok: false, grantsAuthority: false });
  expect(await session.call({ op: 'consume', input: live(items, 'first'), request }))
    .toMatchObject({ op: 'consume', ok: false });
  session.child.stdin.end();
  expect(await session.next()).toMatchObject({ op: 'exit', ok: false, hold: expect.stringMatching(/reconcile/) });
  expect(await session.child.exited).toBe(2);
}, 30_000);

// Wrappers around the real CLI that alter only its exit or its first output line.
test.each([
  ['exits nonzero', '"$cli" "$@"\nexit 3', { exitCode: 3 }],
  ['prints a duplicate key', '"$cli" "$@" | sed \'1s/^{/{"localHost":"io",/\'', {}],
  ['prints invalid UTF-8', '"$cli" "$@" | sed \'1s/^{/{"note":"\\xff",/\'', {}],
])('refuses to prepare when the load CLI %s', async (_name, body, expected) => {
  const fixtureEnv = environment();
  const cli = `${fixtureEnv.probes}/axstack`;
  writeFileSync(cli, `#!/bin/bash\ncli='${CLI}'\n${body}\n`, { mode: 0o700 });
  const session = start(fixtureEnv, cli);
  expect(await session.next()).toMatchObject({ op: 'ready', ok: true });
  await Bun.sleep(SETTLE_MS);
  const items = [];
  const reservedAt = Date.now() - 10;
  reserve(items, fixture(reservedAt), 'first', reservedAt, reservedAt + 100_000);
  const input = live(items, 'first');
  const request = directRequest(plannedAttempt(input, items[0].itemId, Date.now()), 'first');
  expect(await session.call({ op: 'prepare', input, request }))
    .toMatchObject({ op: 'prepare', ok: false, ...expected });
}, 30_000);

test('rejects fixture-only input without live observations', async () => {
  const session = start(environment());
  expect(await session.next()).toMatchObject({ op: 'ready', ok: true });
  const input = live([]);
  for (const key of ['live', 'trustedOrigin', 'nonRepositories', 'classObservations']) delete input[key];
  const { evidence } = input;
  const [route] = evidence.routes;
  route.fleet.projects[0].entries.pop();
  const at = Date.now();
  const stamp = { clock: 'driver', observedAt: at - 1, expiresAt: at + 60_000 };
  const scopes = [{ host: route.host }, { lab: route.binding.lab }];
  evidence.slots = scopes.map((scope) => ({ ...stamp, scope, limit: 5, occupied: 0, reserved: 0,
    source: 'placement-fixture', authority: 'fixture' }));
  evidence.quotaPools = [{ ...stamp, id: 'openai', lab: 'openai', source: 'axstack-quota', state: 'ok',
    quotaPressure: 1.4, remainingPct: 70 }];
  const cover = { observedAt: stamp.observedAt, expiresAt: stamp.expiresAt, limit: 5, occupied: 0,
    disjoint: 0, included: [] };
  input.coverage = { slots: scopes.map((scope) => ({ ...cover, scope })), pools: [{ ...cover, id: 'openai' }] };
  expect(await session.call({ op: 'rank', input })).toMatchObject({ op: 'rank', ok: false, placement: null });
}, 30_000);

test('keeps a forfeited request owed after a later disjoint consume succeeds', async () => {
  const session = start(environment());
  const { items } = await prepared(session);
  expect(await session.send('not json')).toMatchObject({ ok: false });
  const local = (now) => {
    const input = fixture(now, 'io');
    input.evidence.work.scope.paths = ['src/second.js'];
    input.evidence.routes[0].fleet.inputs.scope.paths = ['src/second.js'];
    return input;
  };
  const localInput = () => {
    const { now, ...input } = activity(local(Date.now()), items, { forReservation: 'local' });
    return input;
  };
  const reservedAt = Date.now() - 10;
  const recheck = reserve(items, local(reservedAt), 'local', reservedAt, reservedAt + 100_000);
  const input = localInput();
  const planned = directRequest(plannedAttempt(input, items.at(-2).itemId, Date.now()), 'local');
  expect(await session.call({ op: 'prepare', input, request: planned })).toMatchObject({ ok: true });
  const attempt = save(items, input, 'local', recheck, Date.now());
  await Bun.sleep(SETTLE_MS);
  expect(await session.call({ op: 'consume', input: localInput(), request: directRequest(attempt, 'local') }))
    .toMatchObject({ op: 'consume', ok: true });
  session.child.stdin.end();
  expect(await session.next()).toMatchObject({ op: 'exit', ok: false, hold: expect.stringMatching(/reconcile/) });
  expect(await session.child.exited).toBe(2);
}, 30_000);
