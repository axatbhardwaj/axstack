import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { makeTempRoot } from '../installer/helpers.js';
// Shares the capacity fixtures; running this file alone also runs those tests.
import {
  activity, directRequest, fakeLoadProbes, fixture, HOSTS, plannedAttempt, reserve, save,
} from './worker-placement-capacity.test.js';

const TEMP = makeTempRoot('placement-session-');
const CLI = resolve('bin/axstack-entry.js');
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
  const config = (path, value) => {
    mkdirSync(dirname(`${home}/.config/${path}`), { recursive: true });
    writeFileSync(`${home}/.config/${path}`, JSON.stringify(value), { mode: 0o600 });
  };
  config('haoshoku/fleet.json', { hosts: HOSTS.map((hostname) => ({ hostname })) });
  config('axstack/fleet-routing.json', { pool: HOSTS });
  fakeLoadProbes(probes);
  return { scratch, env: { ...Bun.env, HOME: home, FIXTURE: probes, TMPDIR: scratch,
    PATH: `${probes}:${dirname(process.execPath)}:${Bun.env.PATH}` } };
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

function start({ env }) {
  const child = Bun.spawn([process.execPath, SESSION, '--cli', CLI],
    { env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  const reader = lines(child.stdout);
  return {
    child,
    next: async () => (await reader.next()).value,
    async call(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      child.stdin.flush();
      return (await reader.next()).value;
    },
  };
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
