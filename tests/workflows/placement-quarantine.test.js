import { afterEach, expect, test } from 'bun:test';
import {
  chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync,
  renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { verifyQuarantine } from
  '../../skills/axstack/scripts/placement-quarantine.js';

const git = '/usr/bin/git';
const limits = {
  addressSpaceBytes: 536870912, cpuSeconds: 15, wallMs: 30000,
};
const bounded = [
  '/usr/bin/timeout', '--signal=KILL', '30s',
  '/usr/bin/prlimit', '--as=536870912:536870912', '--cpu=15:15', '--',
];
const ref = 'refs/heads/axstack-transfer/quarantine-fixture';
const oid = '[0-9a-f]{40}';
const sizes = '--batch-check=%(objectname) %(objecttype) %(objectsize)';
const config = [
  'core.hooksPath=/dev/null', 'core.fsmonitor=false',
  'core.attributesFile=/dev/null', 'protocol.allow=never',
];
const argv = [
  `cat-file -t ${oid}`,
  'index-pack --stdin --strict --fix-thin',
  `verify-pack -v /[^\n]+/objects/pack/pack-${oid}\\.idx`,
  `rev-list --parents -n 1 ${oid}`,
  `rev-list --objects --no-object-names ${oid} \\^${oid}`,
  `cat-file ${sizes.replaceAll('(', '\\(').replaceAll(')', '\\)')}`,
  'diff-tree -r -t --raw -z --no-renames --no-commit-id '
    + `${oid} ${oid} --`,
].map((pattern) => new RegExp(`^${pattern}$`));
const encoder = new TextEncoder();
const scratch = [];

afterEach(() => {
  for (const root of scratch.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function pinnedEnv(root) {
  return {
    PATH: '/usr/bin:/bin',
    HOME: root,
    XDG_CONFIG_HOME: root,
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_GLOBAL: `${root}/gitconfig`,
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_AUTHOR_DATE: '2000-01-01T00:00:00+00:00',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_DATE: '2000-01-01T00:00:00+00:00',
  };
}

function fixture(initialContent = 'old\n') {
  const tmp = (process.env.TMPDIR || '/tmp').replace(/\/+$/, '');
  const root = mkdtempSync(`${tmp}/quarantine-fixture-`);
  scratch.push(root);
  const writer = `${root}/writer`;
  const env = pinnedEnv(root);
  function raw(args, stdin) {
    const run = Bun.spawnSync([git, ...args], { env, stdin });
    if (run.exitCode !== 0) {
      throw new Error(run.stderr.toString());
    }
    return run.stdout;
  }
  mkdirSync(writer);
  raw(['init', '--object-format=sha1', '--template=', writer]);
  const writerRaw = (args, stdin) =>
    raw(['-C', writer, ...args], stdin);
  const command = (...args) => writerRaw(args).toString().trimEnd();
  const write = (path, data) =>
    writeFileSync(`${writer}/${path}`, data);
  function commit(message = 'Writer result') {
    command('add', '--all');
    command('commit', '-m', message);
    return command('rev-parse', 'HEAD');
  }
  mkdirSync(`${writer}/docs`);
  write('docs/in.txt', initialContent);
  write('outside.txt', 'outside\n');
  const base = commit('Trusted base');

  function bundle(tip) {
    command('update-ref', ref, tip);
    return writerRaw([
      'bundle', 'create', '--version=2', '-', ref, `^${base}`,
    ]);
  }
  function exactBundle(tip) {
    const header = [
      '# v2 git bundle', `-${base} base`, `${tip} ${ref}`,
      '', '',
    ].join('\n');
    const objects = writerRaw([
      'rev-list', '--objects', '--no-object-names', tip, `^${base}`,
    ]);
    const pack = writerRaw(['pack-objects', '--stdout'], objects);
    return Buffer.concat([Buffer.from(header), pack]);
  }
  function quarantine(tip, bundleBytes, overrides = {}) {
    const gitDir = mkdtempSync(`${root}/driver-`);
    raw(['init', '--bare', '--object-format=sha1',
      '--template=', gitDir]);
    const seed = writerRaw(
      ['pack-objects', '--stdout', '--revs'],
      encoder.encode(`${base}\n`),
    );
    raw([`--git-dir=${gitDir}`, 'index-pack', '--stdin'], seed);
    const packDir = `${gitDir}/objects/pack`;
    const initial = readdirSync(packDir).sort();
    const cleanConfig = readFileSync(`${gitDir}/config`).toString();
    const calls = [];
    async function runTrustedGit(request) {
      const { gitDir: dir, args, stdin, maxBytes } = request;
      const fields = ['gitDir', 'args', 'stdin', 'maxBytes', 'limits'];
      const extraField = Object.keys(request).some(
        (key) => !fields.includes(key),
      );
      if (dir !== gitDir || extraField) {
        throw new Error('Unapproved Git context');
      }
      expect(request.limits).toEqual(limits);
      if (readFileSync(`${dir}/config`).toString() !== cleanConfig) {
        throw new Error('Untrusted repository config');
      }
      if (!argv.some((pattern) => pattern.test(args.join(' ')))) {
        throw new Error(`Unapproved Git argv: ${args.join(' ')}`);
      }
      if (args[0] === 'verify-pack' &&
          !args[2].startsWith(`${packDir}/`)) {
        throw new Error('Unapproved pack path');
      }
      const inputExpected =
        args[0] === 'index-pack' || args[1] === sizes;
      expect(stdin instanceof Uint8Array).toBe(inputExpected);
      if (args[1] === sizes) {
        const ids = new TextDecoder().decode(stdin);
        expect(ids).toMatch(/^(?:[0-9a-f]{40}\n)+$/);
      }
      const command = [
        ...bounded, git, '--no-replace-objects', `--git-dir=${dir}`,
        ...config.flatMap((setting) => ['-c', setting]), ...args,
      ];
      calls.push(command);
      const run = Bun.spawnSync(command, {
        env, stdin: stdin ?? 'ignore',
      });
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 ||
          run.stdout.length + run.stderr.length > maxBytes) {
        throw new Error('Git output overflow');
      }
      if (run.exitCode !== 0) throw new Error('Bounded Git failed');
      return {
        exitCode: run.exitCode, stdout: run.stdout, stderr: run.stderr,
        limitsApplied: true,
      };
    }
    return {
      gitDir, calls, initial,
      files: () => readdirSync(packDir).sort(),
      hasObject: (id) => Bun.spawnSync([
        git, `--git-dir=${gitDir}`, 'cat-file', '-e', id,
      ], { env }).exitCode === 0,
      refs: () => raw([`--git-dir=${gitDir}`, 'for-each-ref']).length,
      runVerified: (input = {}, runner = runTrustedGit) =>
        verifyQuarantine({
          gitDir, base, reportedTip: tip, observedTip: tip,
          bundleRef: ref, bundle: bundleBytes,
          allowedPaths: ['docs/in.txt'], allowedModes: ['100644'],
          ...overrides, ...input,
        }, runner),
      runTrustedGit,
    };
  }
  function replacePack(bundleBytes, revisions) {
    const boundary = bundleBytes.indexOf('\n\n') + 2;
    const pack = writerRaw(
      ['pack-objects', '--stdout', '--revs'], encoder.encode(revisions),
    );
    return Buffer.concat([bundleBytes.subarray(0, boundary), pack]);
  }
  return {
    writer, write, base, bundle, exactBundle, commit, command,
    writerRaw, quarantine, replacePack,
  };
}

function edited(f, content = 'edited\n') {
  f.write('docs/in.txt', content);
  return f.commit();
}

async function rejects(q, reason, input) {
  expect(await q.runVerified(input)).toEqual({
    status: 'rejected', reason,
  });
  expect(q.files()).toEqual(q.initial);
  expect(q.refs()).toBe(0);
}

test('retains the exact one-commit result without refs', async () => {
  const f = fixture();
  const tip = edited(f);
  const q = f.quarantine(tip, f.bundle(tip));
  const result = await q.runVerified({ limits: { wallMs: 1 } });
  expect(result).toMatchObject({
    status: 'verified', start: f.base, tip, gitDir: q.gitDir,
    changedPaths: ['docs/in.txt'],
  });
  expect(result.retainedObjects).toContain(tip);
  expect(result.retainedObjects).not.toContain(f.base);
  expect(result.retainedObjects.every(q.hasObject)).toBe(true);
  expect(q.refs()).toBe(0);
  expect(q.calls).toHaveLength(7);
  for (const call of q.calls) {
    expect(call.slice(0, bounded.length)).toEqual(bounded);
    expect(call.slice(bounded.length, bounded.length + 3)).toEqual([
      git, '--no-replace-objects', `--git-dir=${q.gitDir}`,
    ]);
    expect(call.slice(bounded.length + 3, bounded.length + 11)).toEqual(
      config.flatMap((setting) => ['-c', setting]),
    );
  }
});

test('requires OS-limit confirmation before unpacking', async () => {
  const f = fixture();
  const tip = edited(f);
  const q = f.quarantine(tip, f.bundle(tip));
  const result = await q.runVerified({}, async (request) => {
    const { exitCode, stdout, stderr } = await q.runTrustedGit(request);
    return { exitCode, stdout, stderr };
  });
  expect(result).toEqual({
    status: 'rejected', reason: 'git-limits-unconfirmed',
  });
  expect(q.calls).toHaveLength(1);
  expect(q.files()).toEqual(q.initial);
});

for (const [phase, calls] of [['index-pack', 2], ['verify-pack', 3]]) {
  test(`requires OS-limit confirmation from ${phase}`, async () => {
    const f = fixture();
    const tip = edited(f);
    const q = f.quarantine(tip, f.bundle(tip));
    const result = await q.runVerified({}, async (request) => {
      const run = await q.runTrustedGit(request);
      return { ...run, limitsApplied: request.args[0] !== phase };
    });
    expect(result).toEqual({
      status: 'rejected', reason: 'git-limits-unconfirmed',
    });
    expect(q.calls).toHaveLength(calls);
    expect(q.files()).toEqual(q.initial);
    expect(q.hasObject(tip)).toBe(false);
  });
}

test('fixture Git limits are applied by the OS', () => {
  const result = Bun.spawnSync([
    ...bounded, '/usr/bin/cat', '/proc/self/limits',
  ], { env: { LC_ALL: 'C' } });
  expect(result.exitCode).toBe(0);
  const current = result.stdout.toString();
  expect(current).toMatch(/^Max cpu time +15 +15 +seconds *$/m);
  expect(current).toMatch(
    /^Max address space +536870912 +536870912 +bytes *$/m,
  );
});

test('accepts a scoped rename and directory deletion', async () => {
  const f = fixture();
  renameSync(`${f.writer}/docs/in.txt`, `${f.writer}/renamed.txt`);
  const tip = f.commit();
  const q = f.quarantine(tip, f.exactBundle(tip), {
    allowedPaths: ['renamed.txt', 'docs/in.txt'],
  });
  expect(await q.runVerified()).toMatchObject({
    status: 'verified',
    changedPaths: ['docs/in.txt', 'renamed.txt'],
  });
  f.command('reset', '--hard', f.base);
  rmSync(`${f.writer}/docs/in.txt`);
  const deletionTip = f.commit('Delete directory');
  expect(await f.quarantine(deletionTip, f.bundle(deletionTip))
    .runVerified()).toMatchObject({
    status: 'verified', changedPaths: ['docs/in.txt'],
  });
});

for (const direction of ['in', 'out']) {
  test(`rejects exact-tip rename ${direction} of scope`, async () => {
    const f = fixture();
    const [from, to] = direction === 'in'
      ? ['outside.txt', 'docs/renamed.txt']
      : ['docs/in.txt', 'moved.txt'];
    renameSync(`${f.writer}/${from}`, `${f.writer}/${to}`);
    const tip = f.commit();
    expect(f.command('diff', '-M', '--name-status', f.base, tip))
      .toBe(`R100\t${from}\t${to}`);
    const q = f.quarantine(tip, f.exactBundle(tip), {
      allowedPaths: ['docs/in.txt', 'docs/renamed.txt'],
    });
    await rejects(q, 'out-of-scope-path');
    expect(q.hasObject(tip)).toBe(false);
  });
}

test('rejects a matching tip with an unrelated object', async () => {
  const f = fixture();
  const tip = edited(f);
  const extra = f.writerRaw(
    ['hash-object', '-w', '--stdin'],
    encoder.encode('unrelated object'),
  ).toString().trim();
  const valid = f.bundle(tip);
  const poisoned =
    f.replacePack(valid, `${tip}\n^${f.base}\n${extra}\n`);
  const q = f.quarantine(tip, poisoned);
  await rejects(q, 'unexpected-pack-objects');
  expect(q.hasObject(tip)).toBe(false);
  expect(q.hasObject(extra)).toBe(false);
  const sibling = f.quarantine(tip, valid);
  expect(await sibling.runVerified()).toMatchObject({
    status: 'verified',
  });
});

test('rejects a pack that resupplies the trusted base', async () => {
  const f = fixture();
  const tip = edited(f);
  const q = f.quarantine(tip, f.replacePack(f.bundle(tip), `${tip}\n`));
  await rejects(q, 'unexpected-pack-objects');
  expect(q.hasObject(f.base)).toBe(true);
});

test('accepts a thin pack with a trusted delta base', async () => {
  const initial = Array.from({ length: 3000 }, (_, i) =>
    `Fixture content on line ${i} in a delta candidate.\n`).join('');
  const f = fixture(initial);
  const tip = edited(f, initial.replace('line 42 ', 'line forty-two '));
  const bytes = f.bundle(tip);
  const wireCount = bytes.readUInt32BE(bytes.indexOf('\n\n') + 10);
  const q = f.quarantine(tip, bytes);
  const baseBlob = f.command('rev-parse', `${f.base}:docs/in.txt`);
  const result = await q.runVerified();
  expect(result).toMatchObject({ status: 'verified', tip });
  expect(result.retainedObjects).toHaveLength(wireCount);
  expect(result.retainedObjects).not.toContain(baseBlob);
  const kept = q.files().find(
    (name) => name.endsWith('.pack') && !q.initial.includes(name),
  );
  const stored = readFileSync(`${q.gitDir}/objects/pack/${kept}`);
  expect(stored.readUInt32BE(8)).toBe(wireCount + 1);
});

test('cleans added pack files when indexing throws after a write',
  async () => {
    const f = fixture();
    const tip = edited(f);
    const q = f.quarantine(tip, f.bundle(tip));
    const result = await q.runVerified({}, async (request) => {
      const run = await q.runTrustedGit(request);
      if (request.args[0] === 'index-pack') {
        expect(run.exitCode).toBe(0);
        expect(q.hasObject(tip)).toBe(true);
        throw new Error('Git output overflow');
      }
      return run;
    });
    expect(result).toEqual({
      status: 'rejected', reason: 'invalid-pack',
    });
    expect(q.files()).toEqual(q.initial);
    expect(q.hasObject(tip)).toBe(false);
  });

test('preserves the pack while Git is unsettled', async () => {
  const f = fixture();
  const tip = edited(f);
  const q = f.quarantine(tip, f.bundle(tip));
  let written;
  const result = await q.runVerified({}, async (request) => {
    const run = await q.runTrustedGit(request);
    if (request.args[0] === 'index-pack') {
      written = q.files();
      expect(q.hasObject(tip)).toBe(true);
      throw Object.assign(new Error('Git exit is unconfirmed'), {
        code: 'GIT_UNSETTLED',
      });
    }
    return run;
  });
  expect({ result, files: q.files() }).toEqual({
    result: { status: 'rejected', reason: 'git-unsettled' },
    files: written,
  });
  expect(q.hasObject(tip)).toBe(true);
  expect(q.calls).toHaveLength(2);
  expect(q.refs()).toBe(0);
});

test('rejects an out-of-scope empty tree alongside an allowed edit',
  async () => {
    const f = fixture();
    const editedTip = edited(f);
    const docs = f.command('rev-parse', `${editedTip}:docs`);
    const outside = f.command('rev-parse', `${editedTip}:outside.txt`);
    const empty = f.writerRaw(['mktree'], encoder.encode(''))
      .toString().trim();
    const rows = [
      `040000 tree ${docs}\tdocs\n`,
      `040000 tree ${empty}\tempty\n`,
      `100644 blob ${outside}\toutside.txt\n`,
    ];
    const tree = f.writerRaw(['mktree'], encoder.encode(rows.join('')))
      .toString().trim();
    const tip = f.command(
      'commit-tree', tree, '-p', f.base, '-m', 'Tree',
    );
    await rejects(f.quarantine(tip, f.bundle(tip)),
      'out-of-scope-path');
  });

test('rejects unapproved modes, symlinks, gitlinks, and unsafe paths',
  async () => {
    const f = fixture();
    const path = `${f.writer}/docs/in.txt`;
    chmodSync(path, 0o755);
    const executable = f.commit('Executable');
    await rejects(f.quarantine(executable, f.bundle(executable)),
      'unexpected-mode');

    f.command('reset', '--hard', f.base);
    rmSync(path);
    symlinkSync('../outside.txt', path);
    const symlink = f.commit('Symlink');
    await rejects(f.quarantine(symlink, f.bundle(symlink)),
      'unexpected-mode');

    f.command('reset', '--hard', f.base);
    f.command('update-index', '--cacheinfo',
      `160000,${f.base},docs/in.txt`);
    f.command('commit', '-m', 'Gitlink');
    const gitlink = f.command('rev-parse', 'HEAD');
    await rejects(f.quarantine(gitlink, f.bundle(gitlink)),
      'unexpected-mode');

    f.command('reset', '--hard', f.base);
    renameSync(path, `${f.writer}/docs/unsafe\n`);
    const unsafe = f.commit('Unsafe path');
    await rejects(f.quarantine(unsafe, f.bundle(unsafe)),
      'unsafe-path');
  });

test('checks exact prerequisite, ref, observed tip, and reported tip',
  async () => {
    const f = fixture();
    const tip = edited(f);
    const bundle = f.bundle(tip);
    const asText = bundle.toString();
    const altered = (head) => {
      const end = bundle.indexOf('\n\n') + 2;
      return Buffer.concat([Buffer.from(head), bundle.subarray(end)]);
    };
    const exact = asText.slice(0, asText.indexOf('\n\n') + 2);
    const wrongBase = altered(exact.replace(f.base, '1'.repeat(40)));
    const missing = altered(exact.replace(/^-.*\n/m, ''));
    const extraRef = altered(exact.replace(
      '\n\n', `\n${tip} refs/heads/extra\n\n`,
    ));
    const wrongRef = altered(exact.replace(ref, 'refs/heads/extra'));
    for (const bad of [wrongBase, missing, extraRef, wrongRef]) {
      await rejects(f.quarantine(tip, bad), 'unexpected-bundle-header');
    }
    const q = f.quarantine(tip, bundle);
    await rejects(q, 'tip-mismatch', { observedTip: f.base });
    await rejects(q, 'tip-mismatch', {
      observedTip: f.base, reportedTip: f.base,
    });
    await rejects(q, 'unexpected-bundle-header', {
      observedTip: '1'.repeat(40), reportedTip: '1'.repeat(40),
    });
  });

test('rejects a missing trusted base before import', async () => {
  const f = fixture();
  const tip = edited(f);
  const q = f.quarantine(tip, f.bundle(tip));
  for (const name of q.initial) {
    rmSync(`${q.gitDir}/objects/pack/${name}`);
  }
  expect(await q.runVerified()).toEqual({
    status: 'rejected', reason: 'trusted-base-unavailable',
  });
  expect(q.calls).toHaveLength(1);
  expect(q.files()).toEqual([]);
});

test('rejects tip with a different sole parent or multiple parents',
  async () => {
    const f = fixture();
    const intermediate = edited(f);
    const wrongParent = edited(f, 'later\n');
    const tree = f.command('rev-parse', `${wrongParent}^{tree}`);
    const merge = f.command(
      'commit-tree', tree, '-p', intermediate, '-p', f.base,
      '-m', 'Merge',
    );
    for (const tip of [wrongParent, merge]) {
      await rejects(f.quarantine(tip, f.bundle(tip)), 'wrong-parent');
    }
  });

test('rejects corrupted packs and checks byte and object budgets',
  async () => {
    const f = fixture();
    const tip = edited(f, 'compressible\n'.repeat(2000));
    const valid = f.bundle(tip);
    const corrupted = Buffer.from(valid);
    corrupted[corrupted.length - 1] ^= 1;
    await rejects(f.quarantine(tip, corrupted), 'invalid-pack');
    const trailing = Buffer.concat([valid, Buffer.from('\n')]);
    await rejects(f.quarantine(tip, trailing), 'invalid-pack');
    const q = f.quarantine(tip, valid);
    await rejects(q, 'bundle-size-limit', { maxBundleBytes: 30 });
    await rejects(q, 'object-count-limit', { maxObjects: 1 });
    await rejects(q, 'expanded-size-limit', { maxExpandedBytes: 1024 });
  });

test('rejects repository config before Git runs', async () => {
  const f = fixture();
  const tip = edited(f);
  const q = f.quarantine(tip, f.bundle(tip));
  const include = `${q.gitDir}/sentinel.ini`;
  writeFileSync(include, [
    '[core]', '\tfsmonitor = /inert/quarantine-fsmonitor',
    '[filter "fixture"]', '\tprocess = /inert/quarantine-filter',
    '[diff "fixture"]', '\tcommand = /inert/quarantine-diff',
  ].join('\n'));
  const configPath = `${q.gitDir}/config`;
  writeFileSync(configPath, `\n[include]\n\tpath = ${include}\n`, {
    flag: 'a',
  });
  expect(await q.runVerified()).toEqual({
    status: 'rejected', reason: 'trusted-base-unavailable',
  });
  expect(q.calls).toEqual([]);
  expect(q.files()).toEqual(q.initial);
});
