import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const now = Date.parse('2027-01-01T00:00:00Z');
const runtime = fileURLToPath(new URL('../runtime/allocation/', import.meta.url));
const body = (remaining) => ({
  five_hour: { utilization: 20 }, seven_day: { utilization: 100 - remaining },
});
const wrapped = (value, status_code = 200, header = {}) => ({
  status_code, header, body: JSON.stringify(value),
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-hub-diagnostics-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const settings = join(dir, 'settings.json');
  const cache = join(dir, 'quota.json');
  const catalogs = join(dir, 'catalogs');
  mkdirSync(catalogs);
  writeFileSync(join(catalogs, 'claudeAgent.json'), JSON.stringify({
    instanceId: 'claudeAgent', driver: 'claudeAgent', enabled: true, installed: true, status: 'ready',
    models: [{ slug: 'claude-opus-5-6', capabilities: {
      optionDescriptors: [{ id: 'effort', options: [{ id: 'medium' }] }],
    } }],
  }));
  writeFileSync(settings, JSON.stringify({
    providerInstances: { claudeAgent: { driver: 'claudeAgent', enabled: true } },
    usageLimitSources: { demo: { enabled: true, kind: 'cliproxy', url: 'https://hub.example.test', managementKey: 'fixture-key' } },
  }));
  function run(answers, entry = 'quota.mjs', args = ['status', '--json']) {
    const setup = `
      Date.now = () => ${now};
      const answers = ${JSON.stringify(answers)};
      const files = answers.map((_, n) => ({ provider: 'claude', auth_index: String(n),
        id: 'marker-account-id-' + n, email: 'marker-account-email-' + n }));
      globalThis.fetch = async (url, opts) => {
        if (url.pathname.endsWith('/auth-files')) return Response.json({ files });
        if (!url.pathname.endsWith('/api-call')) throw Error('unexpected fixture URL');
        const answer = answers[JSON.parse(opts.body).auth_index];
        if (answer.transport) throw Object.assign(Error('marker-error-message'), {
          status: 425, code: 'marker-error-code', headers: { 'Retry-After': 'marker-error-header' },
          cause: 'marker-error-cause',
        });
        if (answer.interruptedBody) {
          const stream = new ReadableStream({
            start(controller) { controller.enqueue(new TextEncoder().encode('marker-partial-body')); },
            pull(controller) { controller.error(new TypeError('marker-body-transport-error')); },
          });
          return new Response(stream, { status: 200, headers: answer.headers });
        }
        return new Response(answer.raw ?? JSON.stringify(answer.wrapper), {
          status: answer.status ?? 200, headers: answer.headers,
        });
      };
    `;
    const result = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(setup)}`,
      join(runtime, entry), ...args, '--settings', settings, '--cache-file', cache, '--catalog-dir', catalogs], {
      encoding: 'utf8', env: { PATH: process.env.PATH, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir },
    });
    assert.equal(result.error, undefined);
    return result;
  }
  function assertPrivate({ stdout, stderr }) {
    assert.doesNotMatch(stdout, /marker-/);
    assert.doesNotMatch(stderr, /marker-/);
    for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      assert.doesNotMatch(file.name, /marker-/);
      if (file.isFile()) assert.doesNotMatch(readFileSync(join(file.parentPath, file.name), 'utf8'), /marker-/);
    }
  }
  return { run, assertPrivate };
}

const diagnostic = (category, status, retryAfter = false) =>
  `${JSON.stringify({ category, status, retryAfter })}\n`;

test('ordinary status reports only the allowed facts about a failed subscription', async (t) => {
  const cases = [
    ['transport', { transport: true }, 'transport-error'],
    ['transport after management headers', { interruptedBody: true, headers: {
      'Retry-After': 'marker-interrupted-body-retry',
    } }, 'transport-error', 200, true],
    ['management refusal', { status: 503, raw: 'marker-management-refusal', headers: {
      'rEtRy-AfTeR': 'marker-management-retry', 'X-Fixture': 'marker-management-header',
    } }, 'management-refused', 503, true],
    ['management JSON', { raw: 'marker-invalid-management-json' }, 'invalid-answer', 200],
    ['provider refusal', { wrapper: wrapped({ error: 'marker-provider-body' }, 429, {
      'ReTrY-AfTeR': ['marker-provider-retry'], 'X-Fixture': ['marker-provider-header'],
    }) }, 'provider-refused', 429, true],
    ['provider JSON', { wrapper: { ...wrapped({}), body: 'marker-invalid-provider-json' } }, 'invalid-answer', 200],
    ['unusable weekly window', { wrapper: wrapped(body(-20)) }, 'unusable-window', 200],
    ...['marker-status', 99, 600, 429.5].map(status => [
      `malformed status ${status}`, { wrapper: wrapped({}, status) }, 'invalid-answer', undefined,
    ]),
  ];
  for (const [label, failure, category, status, retryAfter] of cases) {
    await t.test(label, (t) => {
      const { run, assertPrivate } = fixture(t);
      const result = run([failure, { wrapper: wrapped(body(90)) }]);
      assert.equal(result.status, 0, result.stderr);
      const { pools } = JSON.parse(result.stdout);
      assert.equal(pools.claude.remaining, 90);
      assert.equal(pools.claude.partial, true);
      assertPrivate(result);
      assert.equal(result.stderr, diagnostic(category, status, retryAfter));
    });
  }
});

test('status sorts live failures, and prints nothing for a cache hit or recovery', async (t) => {
  const low = { wrapper: wrapped(body(6)) };
  const high = { wrapper: wrapped(body(90)) };
  const provider = { wrapper: wrapped({}, 429) };
  const management = { status: 503 };
  const cases = [
    [[low, provider], 6, diagnostic('provider-refused', 429)],
    [[provider, management], null, diagnostic('management-refused', 503) + diagnostic('provider-refused', 429)],
    [[management, provider], null, diagnostic('management-refused', 503) + diagnostic('provider-refused', 429)],
    [[low, high], 48, ''],
  ];
  const diagnostics = cases.map(([answers, remaining]) => {
    const { run } = fixture(t);
    const result = run(answers);
    assert.equal(result.status, 0);
    assert.equal(JSON.parse(result.stdout).pools.claude.remaining, remaining);
    const cached = run(answers);
    assert.equal(JSON.parse(cached.stdout).sources.hub, 'cache');
    assert.equal(cached.stderr, '');
    return result.stderr;
  });
  assert.deepEqual(diagnostics, cases.map(([, , stderr]) => stderr));
});

test('default --apply reports a live failure and ignores the same one on a cache hit', (t) => {
  const { run, assertPrivate } = fixture(t);
  const answers = [{ wrapper: wrapped(body(90)) }, { status: 403 }];
  const result = run(answers, 'default.mjs', ['--apply']);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(JSON.parse(result.stdout).action, 'updated');
  assertPrivate(result);
  const cached = run(answers, 'default.mjs', ['--apply']);
  assert.equal(cached.status, 0, cached.stdout);
  assert.equal(JSON.parse(cached.stdout).sources.hub, 'cache');
  assert.equal(cached.stderr, '');
  assert.equal(result.stderr, diagnostic('management-refused', 403));
});
