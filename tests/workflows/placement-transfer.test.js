import { expect, spyOn, test } from 'bun:test';
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { makeTempRoot } from '../installer/helpers.js';
import {
  exportBundle,
  inspectCheckout,
  pullPlacement,
  runTrustedGit,
} from '../../skills/axstack/scripts/placement-transfer.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const limits = { addressSpaceBytes: 536870912, cpuSeconds: 15,
  wallMs: 30000 };
const script = new URL(
  '../../skills/axstack/scripts/placement-transfer.js',
  import.meta.url,
).pathname;
function runFixtureGit(config, repo, ...args) {
  const result = Bun.spawnSync(['/usr/bin/git', '-C', repo, ...args], {
    env: {
      PATH: '/usr/bin:/bin',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: config,
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.com',
      GIT_COMMITTER_EMAIL: 'fixture@example.com',
      GIT_AUTHOR_DATE: '2025-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2025-01-01T00:00:00Z',
    },
  });
  if (result.exitCode !== 0) throw Error(decoder.decode(result.stderr));
  return decoder.decode(result.stdout).trim();
}

async function fixture() {
  const root = makeTempRoot('placement-');
  const config = `${root}/gitconfig`;
  const git = (repo, ...args) => runFixtureGit(config, repo, ...args);
  await writeFile(config, '', { mode: 0o600 });
  const repo = `${root}/repo`;
  const worktree = `${root}/checkout`;
  const scratch = `${root}/scratch`;
  const origin = 'https://github.com/example/disposable.git';
  await mkdir(repo);
  await mkdir(scratch, { mode: 0o700 });
  git(repo, 'init', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', origin);
  await writeFile(
    `${repo}/.gitattributes`, 'work.txt filter=fixture\n',
  );
  await writeFile(`${repo}/work.txt`, 'base fixture\n');
  await writeFile(`${repo}/run.sh`, '#!/bin/sh\n');
  await chmod(`${repo}/run.sh`, 0o755);
  await symlink('work.txt', `${repo}/link`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'worktree', 'add', '-b', 'fixture-work', worktree, base);
  await writeFile(`${worktree}/work.txt`, 'writer fixture\n');
  git(worktree, 'add', 'work.txt');
  git(worktree, 'commit', '-m', 'writer');
  const tip = git(worktree, 'rev-parse', 'HEAD');
  const gitDir = `${repo}/.git/worktrees/checkout`;
  const source = await readFile(script);
  const exporter = Bun.CryptoHasher.hash('sha256', source, 'hex');
  const input = {
    version: 1,
    attempt: 'placement-test',
    base,
    tip,
    headRef: 'refs/heads/fixture-work',
    maxBytes: 64 * 1024,
    route: {
      proof: 'a'.repeat(64),
      exporter,
      quarantine: 'b'.repeat(64),
      isolation: {
        inspector: true, exporter: true, config: true,
        scratch: true, snapshot: true,
      },
      host: Bun.spawnSync(['/usr/bin/hostname'])
        .stdout.toString()
        .trim(),
      address: '100.100.10.11',
      user: 'fixture',
      script,
      origin,
      worktree,
      gitDir,
      commonDir: `${repo}/.git`,
      scratchRoot: scratch,
    },
  };
  return { input, root, repo, worktree, scratch, gitDir, git };
}

test('observes clean packed HEAD and exact starting base', async () => {
  const { input, repo, scratch, git } = await fixture();
  git(repo, 'pack-refs', '--all');
  git(repo, 'gc', '--prune=now');
  expect(await inspectCheckout(input)).toMatchObject({
    status: 'verified',
    head: input.tip,
    worktree: input.route.worktree,
  });
  expect(
    await inspectCheckout({
      ...input,
      tip: input.base,
      headRef: 'refs/heads/main',
      route: {
        ...input.route,
        worktree: repo,
        gitDir: input.route.commonDir,
      },
    }),
  ).toMatchObject({ status: 'verified', head: input.base });
  expect(await readdir(scratch)).toEqual([]);
});

test('exports one v2 ref and ignores worker config', async () => {
  const { input, root, gitDir, scratch } = await fixture();
  const marker = `${root}/external-command-ran`;
  const sentinel = `${root}/sentinel`;
  await writeFile(sentinel, `#!/bin/sh\ntouch ${marker}\n`, {
    mode: 0o755,
  });
  await writeFile(
    `${root}/include`,
    `[filter "fixture"]\n clean = ${sentinel}\n required = true\n`,
  );
  const common = input.route.commonDir;
  await writeFile(
    `${common}/config`,
    `\n[include]\n path = ${root}/include\n` +
      `[core]\n fsmonitor = ${sentinel}\n hooksPath = ${root}\n`,
    { flag: 'a' },
  );
  await writeFile(
    `${root}/reference-transaction`, `#!/bin/sh\ntouch ${marker}\n`,
    { mode: 0o755 },
  );
  await writeFile(
    `${gitDir}/config.worktree`, `[core]\n fsmonitor = ${sentinel}\n`,
  );
  await mkdir(`${common}/refs/replace`);
  await writeFile(
    `${common}/refs/replace/${input.tip}`, `${input.base}\n`,
  );
  const result = await exportBundle(input);
  expect(result).toMatchObject({ status: 'verified', head: input.tip });
  const data = decoder.decode(result.bundle);
  expect(data.startsWith('# v2 git bundle\n')).toBe(true);
  expect(data).toContain(`-${input.base} base\n`);
  expect(data).toContain(
    `${input.tip} refs/heads/axstack-transfer/${input.attempt}\n\nPACK`,
  );
  await expect(lstat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readdir(scratch)).toEqual([]);
  expect(
    await readFile(`${common}/refs/heads/fixture-work`, 'utf8'),
  ).toBe(`${input.tip}\n`);
});

test('holds dirty data or wrong identity', async () => {
  const { input, worktree, scratch, git } = await fixture();
  for (const route of [
    { isolation: { ...input.route.isolation, snapshot: false } },
    { proof: '' },
    { exporter: 'a'.repeat(64) },
    { host: 'wrong-host' },
    { origin: 'https://github.com/example/wrong' },
    { gitDir: input.route.commonDir },
    { worktree: `${worktree}/..` },
    { script: `${script};false` },
    { script: `/tmp\n${script}` },
  ]) {
    expect(
      await inspectCheckout({
        ...input,
        route: {
          ...input.route,
          ...route,
        },
      }),
    ).toMatchObject({ status: 'hold' });
  }
  expect(
    await inspectCheckout({ ...input, tip: input.base }),
  ).toMatchObject({ status: 'hold' });
  const workFile = `${worktree}/work.txt`;
  await writeFile(workFile, 'dirty fixture\n');
  expect(await inspectCheckout(input)).toMatchObject({
    status: 'hold',
  });
  git(worktree, 'add', 'work.txt');
  await writeFile(workFile, 'writer fixture\n');
  expect(await inspectCheckout(input)).toMatchObject({
    status: 'hold',
  });
  git(worktree, 'reset', '--', 'work.txt');
  await chmod(workFile, 0o755);
  expect(await inspectCheckout(input)).toMatchObject({
    status: 'hold',
  });
  await chmod(workFile, 0o644);
  await writeFile(`${worktree}/extra`, 'extra fixture\n');
  expect(await exportBundle(input)).toMatchObject({ status: 'hold' });
  expect(await readdir(scratch)).toEqual([]);
});

test('settled export failures clean scratch', async () => {
  const { input, scratch } = await fixture();
  for (const [request, reason] of [
    [{ ...input, maxBytes: 16 }, /byte bound/],
    [{ ...input, maxBytes: 256 }, /output bound/],
    [{ ...input, base: input.tip }, /sole parent/],
  ]) {
    expect(await exportBundle(request)).toMatchObject({
      status: 'hold', reason: expect.stringMatching(reason),
    });
    expect(await readdir(scratch)).toEqual([]);
  }
});

test('a killed exporter leaves scratch reserved', async () => {
  const { input, worktree, scratch, git } = await fixture();
  for (let i = 0; i < 32; i++) {
    await writeFile(`${worktree}/fixture-${i}`, `fixture ${i}\n`);
  }
  git(worktree, 'add', '.');
  git(worktree, 'commit', '--amend', '--no-edit');
  input.tip = git(worktree, 'rev-parse', 'HEAD');
  const child = Bun.spawn(
    [process.execPath, '--no-env-file', script, 'export'],
    {
      stdin: encoder.encode(JSON.stringify(input)),
      stdout: 'ignore',
      stderr: 'ignore',
    },
  );
  const path = `${scratch}/${input.attempt}`;
  try {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (await lstat(path).catch(() => null)) break;
      await Bun.sleep(1);
    }
    child.kill('SIGSTOP');
    expect((await lstat(path)).isDirectory()).toBe(true);
    const processDir = `/proc/${child.pid}/task/${child.pid}`;
    expect(await readFile(`${processDir}/children`, 'utf8')).toBe('');
    const held = await exportBundle(input);
    expect(held).toMatchObject({
      status: 'hold',
      reason: expect.stringMatching(/reconcile/),
    });
  } finally {
    child.kill('SIGKILL');
    await child.exited;
  }
  expect(await exportBundle(input)).toMatchObject({
    status: 'hold',
    reason: expect.stringMatching(/reconcile/),
  });
  expect(await readdir(scratch)).toEqual([input.attempt]);
});

test('pull pins SSH and rejects invalid frames', async () => {
  const { input } = await fixture();
  const result = await exportBundle(input);
  expect(result.status).toBe('verified');
  const { bundle, ...identity } = result;
  const framed = (data) => {
    const header = JSON.stringify({ ...identity, bytes: data.length });
    return Buffer.concat([Buffer.from(`${header}\n`), data]);
  };
  const frame = framed(bundle);
  const pull = (data, exitCode = 0, stderr = '') =>
    pullPlacement(input, 'export', (argv, options) => {
      expect(argv[0]).toBe('/usr/bin/ssh');
      expect(argv).toContain('ForwardAgent=no');
      expect(argv).toContain('StrictHostKeyChecking=yes');
      expect(argv).toContain(`HostName=${input.route.address}`);
      expect(argv).toContain(`HostKeyAlias=${input.route.host}`);
      expect(argv.slice(-4)).toEqual([
        input.route.host,
        '/usr/bin/bun', '--no-env-file', `${script} export`,
      ]);
      expect(JSON.parse(decoder.decode(options.stdin))).toEqual(input);
      return {
        stdout: new Blob([data]).stream(),
        stderr: new Blob([stderr]).stream(),
        exited: Promise.resolve(exitCode),
        kill() {},
      };
    });
  const pulled = await pull(frame);
  expect(pulled).toMatchObject({ status: 'verified', head: input.tip });
  expect(Buffer.from(pulled.bundle).equals(bundle)).toBe(true);
  const wrong = Buffer.from(frame);
  const pos = wrong.indexOf(input.tip);
  wrong[pos] = wrong[pos] === 97 ? 98 : 97;
  const short = framed(bundle.subarray(0, -1));
  for (const data of [
    wrong,
    frame.subarray(0, -1),
    short,
    Buffer.concat([frame, new Uint8Array(input.maxBytes + 8192)]),
  ]) {
    expect(await pull(data)).toMatchObject({ status: 'hold' });
  }
  expect(await pull(frame, 255)).toMatchObject({
    status: 'hold', code: 'GIT_UNSETTLED',
  });
  const gitGroup = {
    id: 120, bootId: '01234567-89ab-cdef-0123-456789abcdef',
  };
  const interrupted = JSON.stringify({
    status: 'hold', code: 'GIT_UNSETTLED', gitGroup,
  });
  expect(await pull('', 2, interrupted)).toMatchObject({
    status: 'hold', code: 'GIT_UNSETTLED', gitGroup,
  });
  let spawned = false;
  expect(
    await pullPlacement(
      {
        ...input,
        route: { ...input.route, address: '192.0.2.1' },
      },
      'export',
      () => {
        spawned = true;
      },
    ),
  ).toMatchObject({ status: 'hold' });
  expect(spawned).toBe(false);
});

async function bareFixture() {
  const context = await fixture();
  const { repo, root, git } = context;
  const gitDir = `${root}/isolated`;
  await mkdir(gitDir, { mode: 0o700 });
  git(repo, 'clone', '--bare', '--no-local', repo, gitDir);
  git(gitDir, 'config', '--remove-section', 'remote.origin');
  return { ...context, gitDir };
}

function childResult({ data = '', exitCode = 0, signalCode = null }) {
  return {
    pid: 2147483647, signalCode, exited: Promise.resolve(exitCode),
    stdout: new Blob([data]).stream(), stderr: new Blob([]).stream(),
  };
}

test('Ubuntu uses the fixed GNU supervisor when timeout is uutils',
  async () => {
    const { input, gitDir } = await bareFixture();
    const runner = await import(`${script}?ubuntu-supervisor`);
    const probe = spyOn(Bun, 'spawnSync');
    const spawn = spyOn(Bun, 'spawn').mockReturnValue(
      childResult({ data: 'commit\n' }),
    );
    const uutils = {
      exitCode: 0,
      stdout: encoder.encode('timeout (uutils coreutils)\n'),
    };
    try {
      probe.mockReturnValueOnce(uutils).mockReturnValueOnce({
        exitCode: 0,
        stdout: encoder.encode('timeout (GNU coreutils) 9.7\n'),
      });
      const request = { gitDir, args: ['cat-file', '-t', input.tip],
        maxBytes: 8192, limits };
      expect(await runner.runTrustedGit(request)).toMatchObject({
        exitCode: 0, limitsApplied: true,
      });
      expect(probe.mock.calls.map(([argv]) => argv)).toEqual([
        ['/usr/bin/timeout', '--version'],
        ['/usr/bin/gnutimeout', '--version'],
      ]);
      const [argv, options] = spawn.mock.calls[0];
      expect(argv.slice(0, 4)).toEqual([
        '/usr/bin/gnutimeout', '--signal=KILL', '30s',
        '/usr/bin/prlimit',
      ]);
      expect(options.detached).toBe(true);

      const unsupported = await import(`${script}?no-gnu-supervisor`);
      probe.mockReturnValue(uutils);
      await expect(unsupported.runTrustedGit(request)).rejects
        .toThrow(/supervisor unavailable/);
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      probe.mockRestore();
      spawn.mockRestore();
    }
  });

test('trusted Git spawns with the fixed limits and private session',
  async () => {
    const { input, gitDir } = await bareFixture();
    const spawn = Bun.spawn;
    const spy = spyOn(Bun, 'spawn');
    spy.mockImplementation((argv, options) => {
      expect(argv[0]).toMatch(/^\/usr\/bin\/(?:gnu)?timeout$/);
      expect(argv.slice(1, 9)).toEqual([
        '--signal=KILL', '30s', '/usr/bin/prlimit',
        '--as=536870912:536870912', '--cpu=15:15', '--fsize=536870912',
        '--nofile=256', '--',
      ]);
      expect(argv[9]).toBe('/usr/bin/git');
      expect(options).toMatchObject({ cwd: gitDir, detached: true });
      expect(options.env).toEqual({
        PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: gitDir,
        XDG_CONFIG_HOME: gitDir, GIT_CONFIG_NOSYSTEM: '1',
        GIT_ATTR_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '',
        GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0',
      });
      return spawn(argv, options);
    });
    try {
      const args = ['cat-file', '-t', input.tip];
      const result = await runTrustedGit({
        gitDir, args, maxBytes: 8192, limits,
      });
      expect(result.limitsApplied).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

test('runner rejects unconfirmed launcher exits', async () => {
  const { input, gitDir } = await bareFixture();
  const args = ['cat-file', '-t', input.tip];
  const spy = spyOn(Bun, 'spawn');
  try {
    for (const exitCode of [1, 125, 126, 127]) {
      spy.mockReturnValue(childResult({ exitCode }));
      const request = { gitDir, args, maxBytes: 8192, limits };
      await expect(runTrustedGit(request)).rejects
        .toThrow(/unconfirmed/);
    }
  } finally {
    spy.mockRestore();
  }
});

test('unsettled Git keeps the active attempt reserved', async () => {
  const { input, scratch } = await fixture();
  const spy = spyOn(Bun, 'spawn').mockReturnValue(childResult({
    exitCode: 139, signalCode: 'SIGSEGV',
  }));
  try {
    const result = await exportBundle(input);
    expect(await readdir(scratch)).toEqual([input.attempt]);
    expect(result).toMatchObject({
      status: 'hold', code: 'GIT_UNSETTLED',
      reason: expect.stringMatching(/reconcile/),
      gitGroup: { id: 2147483647, bootId: expect.any(String) },
    });
    expect(await exportBundle(input)).toMatchObject({
      status: 'hold', code: 'GIT_UNSETTLED',
      reason: expect.stringMatching(/attempt scratch exists/),
    });
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

test('a remaining Git group holds without signaling', async () => {
  const { input, gitDir } = await bareFixture();
  const child = childResult({ data: 'commit\n' });
  const spawn = spyOn(Bun, 'spawn').mockReturnValue(child);
  const probe = spyOn(process, 'kill').mockImplementation(() => true);
  try {
    const args = ['cat-file', '-t', input.tip];
    const request = { gitDir, args, maxBytes: 8192, limits };
    await expect(runTrustedGit(request))
      .rejects.toMatchObject({ code: 'GIT_UNSETTLED' });
    expect(probe.mock.calls).toEqual([[-child.pid, 0]]);
  } finally {
    probe.mockRestore();
    spawn.mockRestore();
  }
});

test('export rejects a pack count that differs from its inventory',
  async () => {
    const { input, scratch } = await fixture();
    const result = await exportBundle(input);
    expect(result.status).toBe('verified');
    const data = Buffer.from(result.bundle);
    const pack = data.subarray(data.indexOf('\n\n') + 2);
    pack.writeUInt32BE(pack.readUInt32BE(8) + 1, 8);
    const hash = new Bun.CryptoHasher('sha1')
      .update(pack.subarray(0, -20)).digest();
    Buffer.from(hash).copy(pack, pack.length - 20);
    const spawn = Bun.spawn;
    const spy = spyOn(Bun, 'spawn');
    spy.mockImplementation((argv, options) =>
      argv.includes('pack-objects') ? childResult({ data: pack }) :
        spawn(argv, options));
    try {
      expect(await exportBundle(input)).toMatchObject({
        status: 'hold', reason: expect.stringMatching(/object count/),
      });
      expect(await readdir(scratch)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

test('runner constrains quarantine argv', async () => {
  const { input, gitDir } = await bareFixture();
  const args = ['cat-file', '-t', input.tip];
  await expect(runTrustedGit({ gitDir, args, maxBytes: 8192 }))
    .rejects.toThrow(/limits/);
  for (const change of [{ cpuSeconds: 16 }, { wallMs: 100 },
    { addressSpaceBytes: 1024 }]) {
    await expect(runTrustedGit({
      gitDir, args, maxBytes: 8192, limits: { ...limits, ...change },
    })).rejects.toThrow(/limits/);
  }
  const call = (args, stdin, maxBytes = 8192) =>
    runTrustedGit({ gitDir, args, stdin, maxBytes, limits });
  const result = await call(args);
  expect(result.stdout).toBeInstanceOf(Uint8Array);
  expect(result.stderr).toBeInstanceOf(Uint8Array);
  expect(result.exitCode).toBe(0);
  expect(result.limitsApplied).toBe(true);
  expect(decoder.decode(result.stdout)).toBe('commit\n');
  const missing = await call(['cat-file', '-t', 'e'.repeat(40)]);
  expect(missing.exitCode).not.toBe(0);
  expect(missing.limitsApplied).toBe(true);
  const walk = ['rev-list', '--objects', '--no-object-names',
    input.tip, `^${input.base}`];
  const objects = decoder.decode((await call(walk)).stdout);
  expect(objects).toContain(input.tip);
  const sizes = ['cat-file',
    '--batch-check=%(objectname) %(objecttype) %(objectsize)'];
  expect(
    decoder.decode((await call(sizes, encoder.encode(objects))).stdout),
  ).toMatch(new RegExp(`${input.tip} commit [0-9]+\n`));
  const diff = ['diff-tree', '-r', '-t', '--raw', '-z', '--no-renames',
    '--no-commit-id', input.base, input.tip, '--'];
  expect(decoder.decode((await call(diff)).stdout)).toContain(
    'work.txt\0',
  );
  await expect(call(['-c', 'core.hooksPath=/tmp', ...walk]))
    .rejects.toThrow();
  await expect(call(['cat-file', '-t', 'HEAD'])).rejects.toThrow();
  await expect(call(['cat-file', '-t', `${input.tip}\n`]))
    .rejects.toThrow();
  await expect(call(sizes, encoder.encode('HEAD\n'))).rejects.toThrow();
  await expect(call(walk, undefined, 1)).rejects.toThrow(/bound/);
  await chmod(gitDir, 0o777);
  await expect(call(walk)).rejects.toThrow(/permissions/);
  await chmod(gitDir, 0o700);
  await mkdir(`${gitDir}/git`);
  for (const relative of ['.gitconfig', 'git/config']) {
    const path = `${gitDir}/${relative}`;
    await writeFile(path, '[color]\n ui = auto\n');
    await expect(call(walk)).rejects.toThrow(/global config/);
    await rm(path);
  }
  const config = `${gitDir}/config`;
  await writeFile(config, '[include]\n path = /dev/null\n', {
    flag: 'a',
  });
  await expect(call(walk)).rejects.toThrow(/config/);
});

test('exports exact objects across a move', async () => {
  const { input, repo, worktree, root, git } = await fixture();
  git(worktree, 'reset', '--hard', input.base);
  await mkdir(`${worktree}/docs`);
  await writeFile(
    `${worktree}/docs/in.txt`, 'same blob after rename\n',
  );
  git(worktree, 'add', 'docs');
  git(worktree, 'commit', '-m', 'base with nested file');
  input.base = git(worktree, 'rev-parse', 'HEAD');
  git(worktree, 'mv', 'docs/in.txt', 'in.txt');
  git(worktree, 'commit', '-m', 'move the last file');
  input.tip = git(worktree, 'rev-parse', 'HEAD');
  git(repo, 'update-ref', 'refs/heads/fixture-base', input.base);
  const exportRun = Bun.spawnSync(
    [process.execPath, '--no-env-file', script, 'export'],
    { stdin: encoder.encode(JSON.stringify(input)) },
  );
  expect(exportRun.stderr.toString()).toBe('');
  expect(exportRun.exitCode).toBe(0);
  const headerEnd = exportRun.stdout.indexOf('\n');
  const bundle = exportRun.stdout.subarray(headerEnd + 1);
  const pack = bundle.subarray(bundle.indexOf('\n\n') + 2);
  const gitDir = `${root}/bare`;
  await mkdir(gitDir, { mode: 0o700 });
  git(gitDir, 'init', '--bare');
  git(gitDir, 'fetch', repo, 'refs/heads/fixture-base');
  const call = (args, stdin) =>
    runTrustedGit({ gitDir, args, stdin, maxBytes: 8192, limits });
  const unpack = ['index-pack', '--stdin', '--strict', '--fix-thin'];
  const indexed = await call(unpack, pack);
  expect(decoder.decode(indexed.stderr)).toBe('');
  expect(indexed.exitCode).toBe(0);
  const hash = decoder.decode(indexed.stdout).trim().split(/\s+/).pop();
  const verify = await call([
    'verify-pack', '-v', `${gitDir}/objects/pack/pack-${hash}.idx`,
  ]);
  expect(verify.exitCode).toBe(0);
  const packed = decoder.decode(verify.stdout).match(/^[0-9a-f]{40}/gm);
  const walk = await call(['rev-list', '--objects', '--no-object-names',
    input.tip, `^${input.base}`]);
  expect(packed.sort()).toEqual(
    decoder.decode(walk.stdout).trim().split('\n').sort(),
  );
  const diff = await call(['diff-tree', '-r', '-t', '--raw', '-z',
    '--no-renames', '--no-commit-id', input.base, input.tip, '--']);
  expect(decoder.decode(diff.stdout)).toContain('docs/in.txt\0');
  expect(decoder.decode(diff.stdout)).toContain('\0in.txt\0');
});

test('help describes packaged effects', () => {
  const result = Bun.spawnSync([
    process.execPath,
    '--no-env-file',
    script,
    '--help',
  ]);
  expect(result.exitCode).toBe(0);
  const help = decoder.decode(result.stdout);
  for (const phrase of [
    'inspect', 'export', 'pull', 'SSH', 'scratch', 'interrupted',
    'services', 'Exit',
  ]) {
    expect(help).toContain(phrase);
  }
});
