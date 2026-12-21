import { afterAll, expect, test } from 'bun:test';
import { chmodSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempRoot } from '../installer/helpers.js';
import { syncArgs, syncTimeoutMs } from '../../skills/axstack/workflows/context-sync.mjs';
import { runSync, syncBinding } from '../../skills/axstack/workflows/context-sync-runtime.mjs';

const sha = 'a'.repeat(40);
// Mirrors PASS_ENV in src/repo-binding.js so that gh keeps session-keyring auth and no config redirect.
const ghEnvironment = ['PATH', 'HOME', 'TMPDIR', 'USER', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'GH_TOKEN', 'GITHUB_TOKEN'];

test('the sync spawns only the installed CLI with context sync --apply --json and the gh environment', async () => {
  const calls = [];
  const exec = (program, args, options, done) => {
    calls.push({ program, args, options });
    done(Object.assign(new Error('held'), { code: 2 }), JSON.stringify({ action: 'held', revision: sha, gaps: ['g'] }));
    return { stdin: { on() {}, end() {} } };
  };
  const names = [...ghEnvironment, 'XDG_CONFIG_HOME', 'GH_CONFIG_DIR', 'AXSTACK_SECRET_FIXTURE'];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) process.env[name] = 'fixture-' + name;
  try {
    const result = await runSync({ bun: '/opt/bun', axstack: '/opt/axstack/bin/axstack-entry.js' }, exec);
    expect(result).toEqual({ exitCode: 2, timedOut: false, stdout: JSON.stringify({ action: 'held', revision: sha, gaps: ['g'] }) });
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
  expect(syncArgs).toEqual(['context', 'sync', '--apply', '--json']);
  expect(calls).toHaveLength(1);
  const [{ program, args, options }] = calls;
  expect(program).toBe('/opt/bun');
  expect(args).toEqual(['--config=/dev/null', '--no-env-file', '/opt/axstack/bin/axstack-entry.js', ...syncArgs]);
  expect(options.timeout).toBe(syncTimeoutMs);
  expect(options.cwd).toBe('/');
  expect(Object.keys(options.env).sort()).toEqual([...ghEnvironment].sort());
  const timeout = await runSync({ bun: '/b', axstack: '/a' }, (_program, _args, _options, done) => {
    done(Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' }), '');
    return {};
  });
  expect(timeout).toEqual({ exitCode: null, timedOut: true, stdout: '' });
});

const created = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function fixture(fields = {}, { mode = 0o600, link = false, digest } = {}) {
  const base = makeTempRoot('axstack-context-sync-');
  created.push(base);
  chmodSync(base, 0o700);
  const config = typeof fields === 'string' ? null : {
    project: 'project-1', bun: '/opt/bun', axstack: '/opt/axstack/bin/axstack-entry.js',
    roles: '/opt/axstack/roles.json', registryTokenFile: '/private/token', ...fields,
  };
  const bytes = config ? JSON.stringify(config) : fields;
  const file = join(base, 'binding.json');
  writeFileSync(file, bytes, { mode });
  chmodSync(file, mode);
  const named = link ? join(base, 'binding-link.json') : file;
  if (link) symlinkSync(file, named);
  const bindingDigest = digest ?? new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  writeFileSync(join(base, '.axstack-workflows.json'), JSON.stringify({
    version: 1, workflows: { 'axstack-context-sync@1': { binding: named, bindingDigest } },
  }), { mode: 0o600 });
  return { base, config };
}

test('a private digest-pinned binding with a project ID and absolute paths loads', async () => {
  const { base, config } = fixture();
  expect(await syncBinding(base)).toEqual(config);
});

test('unsafe, drifted or malformed bindings never load', async () => {
  const cases = [
    fixture({}, { mode: 0o644 }),
    fixture({}, { link: true }),
    fixture({}, { digest: 'b'.repeat(64) }),
    fixture({ bun: undefined }),
    fixture({ axstack: 'bin/axstack-entry.js' }),
    fixture({ roles: '/opt/axstack/../roles.json' }),
    fixture({ project: '/home/user/project' }),
    fixture({ project: '' }),
    fixture({ pad: 'x'.repeat(8 * 1024 * 1024) }),
  ];
  for (const { base } of cases) expect(await syncBinding(base)).toBeNull();
  expect(await syncBinding(join(fixture().base, 'missing'))).toBeNull();
});
