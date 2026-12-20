#!/usr/bin/env -S bun --no-env-file
import { constants } from 'node:fs';
import {
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  readlink,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encode = new TextEncoder();
const MiB = 1024 * 1024;
const maxBundle = 16 * MiB;
const maxGitBytes = 64 * MiB;
const maxSnapshot = 512 * MiB;
const maxEntries = 50_000;
const maxExportObjects = 4096;
const maxFrame = 8192;
const maxRequest = 32_768;
const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const gitTimeoutPaths = ['/usr/bin/timeout', '/usr/bin/gnutimeout'];
const unsettledCode = 'GIT_UNSETTLED';
const bootIdPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const gitLimits = {
  addressSpaceBytes: 536870912, cpuSeconds: 15, wallMs: 30000,
};
const oid = /^[0-9a-f]{40}$/;
const digest = /^[0-9a-f]{64}$/;
const attemptId = /^[a-z0-9][a-z0-9-]{0,62}$/;
const originHost = /^(?:https:\/\/|ssh:\/\/git@|git@)[a-z0-9.-]+$/;
const segment = /^[A-Za-z0-9._-]+$/;
const modePattern = /^(100644|100755|120000|040000)$/;
const objectPack = /^pack-[0-9a-f]{40}\.(pack|idx)$/;
const bareConfig = [
  '[core]', '\trepositoryformatversion = 0', '\tfilemode = true',
  '\tbare = true', '',
].join('\n');
const batchCheck =
  '--batch-check=%(objectname) %(objecttype) %(objectsize)';

class Hold extends Error {}
class Unsettled extends Hold {
  code = unsettledCode;
  /** @param {{id: number, bootId: string}=} gitGroup */
  constructor(reason, gitGroup) {
    super(reason);
    this.gitGroup = gitGroup;
  }
}

function requireFact(condition, reason) {
  if (!condition) throw new Hold(reason);
}

function exact(pattern, value) {
  return (
    typeof value === 'string' && pattern.exec(value)?.[0] === value
  );
}

function originUrl(value) {
  if (typeof value !== 'string' || value.length > 1024) return false;
  const lastSlash = value.lastIndexOf('/');
  const separator = value.startsWith('git@') ? ':' : '/';
  const boundary = value.lastIndexOf(separator, lastSlash - 1);
  return boundary > 0 && exact(originHost, value.slice(0, boundary)) &&
    relativePath(value.slice(boundary + 1));
}

function relativePath(value) {
  return typeof value === 'string' && value.length <= 2048 &&
    value.split('/').every((part) => exact(segment, part) &&
      !['.', '..', '.git'].includes(part.toLowerCase()));
}

function absolutePath(value) {
  return typeof value === 'string' && value.startsWith('/') &&
    value.length <= 2048 && value.slice(1).split('/').every((part) =>
      exact(segment, part) && part !== '.' && part !== '..');
}

function headRef(value) {
  return relativePath(value) && value.startsWith('refs/heads/') &&
    !value.includes('..') && value.split('/').every((part) =>
      !part.startsWith('.') && !part.endsWith('.lock') &&
      !part.endsWith('.'));
}

const transferPrefix = 'refs/heads/axstack-transfer/';
const transferRef = (attempt) => transferPrefix + attempt;
const exportRef = (value) => value?.startsWith(transferPrefix) &&
  exact(attemptId, value.slice(transferPrefix.length));
const caretOid = (value) =>
  value?.startsWith('^') && exact(oid, value.slice(1));
const same = (left, right) => left.join('\0') === right.join('\0');
const bounded = (value, limit) =>
  Number.isSafeInteger(value) && value > 0 && value <= limit;

function objectList(stdin) {
  if (!stdin?.length || stdin.length % 41 !== 0 ||
      stdin.length / 41 > maxEntries) return false;
  for (let i = 0; i < stdin.length; i++) {
    const byte = stdin[i];
    const hex = (byte >= 48 && byte <= 57) ||
      (byte >= 97 && byte <= 102);
    if (!(i % 41 === 40 ? byte === 10 : hex)) return false;
  }
  return true;
}

/** @param {string[]} args */
function permittedArgs(gitDir, args, stdin) {
  const [verb, ...rest] = args;
  const [first, second, third] = rest;
  if (verb === 'cat-file' && same(rest, [batchCheck])) {
    return objectList(stdin);
  }
  if (verb === 'pack-objects') {
    return same(rest, ['--stdout']) && objectList(stdin);
  }
  if (verb === 'index-pack') {
    return stdin?.length > 0 &&
      same(rest, ['--stdin', '--strict', '--fix-thin']);
  }
  if (stdin !== undefined) return false;
  switch (verb) {
    case 'cat-file':
      return rest.length === 2 && first === '-t' && exact(oid, second);
    case 'verify-pack':
      return rest.length === 2 && first === '-v' &&
        second.startsWith(`${gitDir}/objects/pack/`) &&
        exact(/^pack-[0-9a-f]{40}\.idx$/,
          second.slice(gitDir.length + '/objects/pack/'.length));
    case 'rev-list':
      return (
        (exact(oid, rest.at(-1)) &&
          same(rest.slice(0, -1), ['--parents', '-n', '1'])) ||
        (rest.length === 4 &&
          first === '--objects' &&
          second === '--no-object-names' &&
          exact(oid, third) &&
          caretOid(rest[3]))
      );
    case 'diff-tree':
      return rest.length === 9 && same(rest.slice(0, 6), [
        '-r', '-t', '--raw', '-z', '--no-renames', '--no-commit-id',
      ]) &&
        exact(oid, rest[6]) &&
        exact(oid, rest[7]) &&
        rest[8] === '--';
    case 'ls-files':
      return same(rest, ['--stage', '-z']);
    case 'ls-tree':
      return exact(oid, rest.at(-1)) &&
        same(rest.slice(0, -1), ['-r', '-t', '-z', '--full-tree']);
    case 'fsck':
      return exact(oid, rest.at(-1)) && same(rest.slice(0, -1), [
        '--full', '--strict', '--no-reflogs', '--no-dangling',
      ]);
    case 'update-ref':
      return rest.length === 2 && exportRef(first) &&
        exact(oid, second);
    case 'rev-parse':
      return rest.length === 2 && first === '--verify' &&
        exportRef(second);
    default:
      return false;
  }
}

async function absent(path) {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
}

async function directory(path) {
  requireFact(
    (await realpath(path)) === path &&
      (await lstat(path)).isDirectory(),
    'unsafe directory',
  );
}

async function readRegular(path, limit) {
  requireFact((await realpath(path)) === path, 'unsafe file path');
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = await file.stat({ bigint: true });
    requireFact(before.isFile() && before.size <= BigInt(limit),
      'file exceeds the byte bound or has an unsupported type');
    const data = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(
        data,
        offset,
        data.length - offset,
        offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    requireFact(
      offset === Number(before.size) &&
        before.size === after.size &&
        before.ctimeNs === after.ctimeNs &&
        before.mtimeNs === after.mtimeNs,
      'file changed during inspection',
    );
    return {
      data: data.subarray(0, offset),
      mode: Number(before.mode),
    };
  } finally {
    await file.close();
  }
}

const readText = async (path, limit = 64 * 1024) =>
  utf8.decode((await readRegular(path, limit)).data);

async function optionalText(path, limit) {
  return (await absent(path)) ? null : readText(path, limit);
}

async function checkBare(gitDir) {
  await directory(gitDir);
  const stat = await lstat(gitDir);
  requireFact(stat.uid === process.getuid() && !(stat.mode & 0o022),
    'trusted Git directory ownership or permissions differ');
  const local = await optionalText(`${gitDir}/config`, 1024);
  requireFact(local === bareConfig,
    'untrusted or unsupported bare config');
  requireFact(await absent(`${gitDir}/.gitconfig`) &&
    await absent(`${gitDir}/git/config`),
  'unexpected global config in trusted Git directory');
  const forbidden = [
    'commondir', 'config.worktree', 'shallow', 'info/grafts',
    'objects/info/alternates', 'objects/info/http-alternates',
  ];
  for (const name of forbidden) {
    requireFact(await absent(`${gitDir}/${name}`),
      'unsupported metadata in trusted Git directory');
  }
  for (const name of ['objects', 'objects/pack', 'refs']) {
    await directory(`${gitDir}/${name}`);
  }
}

/** @param {ReadableStream<Uint8Array>} stream */
async function readStream(stream, state) {
  /** @type {Uint8Array[]} */
  const chunks = [];
  for await (const chunk of stream) {
    state.remaining -= chunk.length;
    if (state.remaining >= 0) chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function validGroupId(id) {
  return id > 1 && bounded(id, 2147483647);
}

function groupGone(id) {
  try {
    process.kill(-id, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

function hasGnuTimeout(path) {
  try {
    const tool = Bun.spawnSync([path, '--version'], {
      env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
      timeout: 1000,
    });
    return tool.exitCode === 0 &&
      utf8.decode(tool.stdout).startsWith('timeout (GNU coreutils) ');
  } catch {
    return false;
  }
}

let gitSupervisor;
async function verifiedSupervisor() {
  if (gitSupervisor) return gitSupervisor;
  const executable = gitTimeoutPaths.find(hasGnuTimeout);
  requireFact(executable, 'trusted Git supervisor unavailable');
  const bootFile = '/proc/sys/kernel/random/boot_id';
  const bootId = (await readFile(bootFile, 'utf8')).trim();
  requireFact(exact(bootIdPattern, bootId), 'Git boot ID unavailable');
  gitSupervisor = { executable, bootId };
  return gitSupervisor;
}

/** @param {ReturnType<typeof Bun.spawn>} child */
async function collect(child, maxBytes, timeoutMs, gitGroup) {
  const state = { remaining: maxBytes };
  let timer;
  try {
    const streams = Promise.all([
      readStream(/** @type {ReadableStream} */ (child.stdout), state),
      readStream(/** @type {ReadableStream} */ (child.stderr), state),
      child.exited,
    ]);
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Unsettled('timeout, reconcile before cleanup',
          gitGroup));
      }, timeoutMs);
    });
    let result;
    try {
      result = /** @type {[Uint8Array, Uint8Array, number]} */ (
        await Promise.race([streams, deadline])
      );
    } catch (error) {
      // GNU timeout owns all deadline signals for the Git group.
      if (!gitGroup) {
        try {
          child.kill('SIGKILL');
          await Promise.race([child.exited, Bun.sleep(2000)]);
        } catch {
          // State remains uncertain if exit cannot be confirmed.
        }
      }
      if (error instanceof Unsettled) throw error;
      throw new Unsettled(
        'process state unknown, reconcile before cleanup', gitGroup,
      );
    }
    const [stdout, stderr, exitCode] = result;
    if (child.signalCode || gitGroup &&
        ([124, 137].includes(exitCode) || !groupGone(gitGroup.id))) {
      throw new Unsettled('interrupted, reconcile before cleanup',
        gitGroup);
    }
    requireFact(state.remaining >= 0, 'process exceeded output bound');
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run a fixed Git operation in a caller-owned bare repository.
 * @param {{gitDir: string, args: string[], stdin?: Uint8Array,
 *   maxBytes: number, limits: typeof gitLimits}} input
 */
export async function runTrustedGit(input) {
  const { gitDir, stdin, maxBytes, limits } = input;
  const { addressSpaceBytes: mem, cpuSeconds: cpu, wallMs } = gitLimits;
  const required = Object.entries(gitLimits);
  requireFact(process.platform === 'linux' && limits &&
    Object.keys(limits).length === required.length &&
    required.every(([key, value]) => limits[key] === value),
  'trusted Git execution limits missing or unsupported');
  const args = Array.isArray(input.args) ? [...input.args] : [];
  requireFact(
    absolutePath(gitDir) &&
      bounded(maxBytes, maxGitBytes) &&
      args.length > 0 &&
      args.every(
        (arg) =>
          typeof arg === 'string' &&
          arg.length > 0 &&
          arg.length <= 4096 &&
          !arg.includes('\0'),
      ) &&
      (stdin === undefined ||
        (stdin instanceof Uint8Array &&
          stdin.byteLength <= maxGitBytes)),
    'unsafe trusted Git request',
  );
  const data = stdin === undefined ? undefined : Uint8Array.from(stdin);
  requireFact(permittedArgs(gitDir, args, data),
    'unsafe Git arguments');
  await checkBare(gitDir);
  const { executable, bootId } = await verifiedSupervisor();
  const child = Bun.spawn(
    [
      executable, '--signal=KILL', `${wallMs / 1000}s`,
      '/usr/bin/prlimit', `--as=${mem}:${mem}`, `--cpu=${cpu}:${cpu}`,
      '--fsize=536870912', '--nofile=256', '--', '/usr/bin/git',
      `--git-dir=${gitDir}`, '--bare', '--no-optional-locks',
      '--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-c',
      'core.fsmonitor=false', '-c', 'core.attributesFile=/dev/null',
      '-c', 'core.commitGraph=false', '-c', 'pack.threads=1',
      ...args,
    ],
    {
      cwd: gitDir,
      detached: true,
      stdin: data ?? 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...env,
        HOME: gitDir, XDG_CONFIG_HOME: gitDir,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_ATTR_NOSYSTEM: '1',
        GIT_ALLOW_PROTOCOL: '',
        GIT_NO_LAZY_FETCH: '1',
        GIT_TERMINAL_PROMPT: '0',
      },
    },
  );
  if (!validGroupId(child.pid)) {
    throw new Unsettled('group unavailable, reconcile before cleanup');
  }
  const result = await collect(child, maxBytes, wallMs + 2000, {
    id: child.pid, bootId,
  });
  const { exitCode } = result;
  requireFact(Number.isInteger(exitCode) &&
    ![1, 125, 126, 127].includes(exitCode),
    'trusted Git execution unconfirmed');
  return { ...result, limitsApplied: true };
}

async function query(
  gitDir,
  args,
  maxBytes = 8 * MiB,
  stdin = undefined,
) {
  const result = await runTrustedGit({
    gitDir, args, stdin, maxBytes, limits: gitLimits,
  });
  requireFact(result.limitsApplied && !result.exitCode &&
    !result.stderr.length,
    'trusted Git could not verify the checkout or export');
  return result.stdout;
}

function isTailnetAddress(address) {
  if (!exact(/^100\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/, address)) {
    return false;
  }
  const octets = address.split('.').map(Number);
  return octets.join('.') === address && octets[1] >= 64 &&
    octets[1] <= 127 && octets[2] <= 255 && octets[3] <= 255;
}

function within(path, root) {
  return path === root || path.startsWith(`${root}/`);
}

async function validateRequest(input, action) {
  const route = input?.route;
  const surfaces = ['inspector', 'exporter', 'config',
    'scratch', 'snapshot'];
  requireFact(
    input?.version === 1 &&
      exact(digest, route?.proof) &&
      surfaces.every((name) => route.isolation?.[name] === true) &&
      exact(digest, route.exporter) &&
      exact(digest, route.quarantine),
    'route or version proof missing',
  );
  requireFact(
    ['inspect', 'export'].includes(action) &&
      exact(attemptId, input.attempt) &&
      exact(oid, input.base) &&
      exact(oid, input.tip) &&
      (input.headRef === null || headRef(input.headRef)) &&
      bounded(input.maxBytes, maxBundle),
    'invalid inspection request',
  );
  requireFact(
    exact(attemptId, route.host) &&
      exact(/^[a-z_][a-z0-9_-]{0,31}$/, route.user) &&
      isTailnetAddress(route.address) &&
      originUrl(route.origin) &&
      [route.worktree, route.gitDir, route.commonDir, route.scratchRoot,
        route.script].every(absolutePath) &&
      route.script.endsWith('/placement-transfer.js'),
    'invalid route identity',
  );
  for (const path of [route.worktree, route.gitDir, route.commonDir]) {
    requireFact(
      !within(route.scratchRoot, path) &&
        !within(path, route.scratchRoot) &&
        !within(route.script, path) &&
        !within(route.script, route.scratchRoot),
      'route is not isolated',
    );
  }
  const self = await readRegular(import.meta.path, MiB);
  requireFact(
    Bun.CryptoHasher.hash('sha256', self.data, 'hex') ===
      route.exporter,
    'transfer version does not match route proof',
  );
}

function readOrigin(config) {
  const origins = [];
  let origin = false;
  for (const line of config.split('\n').map((line) => line.trim())) {
    requireFact(!line.endsWith('\\'), 'ambiguous checkout origin');
    if (line.startsWith('[')) {
      origin = false;
      if (!/^\[[ \t]*remote\b/i.test(line)) continue;
      const match = /^\[[ \t]*remote[ \t]+"([^"\\]+)"[ \t]*\]$/i.exec(
        line,
      );
      requireFact(match, 'ambiguous checkout remote section');
      origin = match[1] === 'origin';
    } else if (origin && /^url\b/i.test(line)) {
      origins.push(line.match(/^url\s*=\s*(\S+)$/i)?.[1]);
    }
  }
  return origins.length === 1 ? origins[0] : null;
}

async function observeIdentity(input) {
  const { worktree, gitDir, commonDir, origin, host, script } =
    input.route;
  const hostname = Bun.spawnSync(['/usr/bin/hostname'], { env });
  requireFact(
    hostname.exitCode === 0 &&
      utf8.decode(hostname.stdout) === `${host}\n` &&
      script === import.meta.path,
    'wrong peer host or installed exporter',
  );
  for (const path of new Set([worktree, gitDir, commonDir])) {
    await directory(path);
  }
  if (`${worktree}/.git` === gitDir) {
    requireFact(
      gitDir === commonDir && (await absent(`${gitDir}/commondir`)),
      'wrong standalone Git directory',
    );
  } else {
    requireFact(
      gitDir.startsWith(`${commonDir}/worktrees/`) &&
        exact(
          segment,
          gitDir.slice(commonDir.length + '/worktrees/'.length),
        ) &&
        (await readText(`${worktree}/.git`, 4096)) ===
          `gitdir: ${gitDir}\n` &&
        (await readText(`${gitDir}/gitdir`, 4096)) ===
          `${worktree}/.git\n` &&
        (await readText(`${gitDir}/commondir`, 4096)) === '../..\n',
      'wrong linked Git worktree',
    );
  }
  requireFact(
    readOrigin(await readText(`${commonDir}/config`)) === origin,
    'wrong checkout origin',
  );
  const head = await readText(`${gitDir}/HEAD`, 4096);
  if (input.headRef === null) {
    requireFact(head === `${input.tip}\n`, 'wrong detached HEAD');
  } else {
    requireFact(head === `ref: ${input.headRef}\n`, 'wrong HEAD ref');
    const loose = await optionalText(
      `${commonDir}/${input.headRef}`,
      4096,
    );
    if (loose !== null) {
      requireFact(loose === `${input.tip}\n`, 'wrong peer HEAD');
    } else {
      const packed = await readText(`${commonDir}/packed-refs`, MiB);
      const matches = packed
        .split('\n')
        .filter((line) => line.slice(41) === input.headRef);
      requireFact(
        matches.length === 1 &&
          matches[0] === `${input.tip} ${input.headRef}`,
        'wrong packed HEAD',
      );
    }
  }
  requireFact(
    (await absent(`${gitDir}/index.lock`)) &&
      (await absent(`${commonDir}/shallow`)),
    'checkout metadata is unsettled',
  );
}

function snapshotBudget() {
  let remaining = maxSnapshot;
  let entries = maxEntries;
  return {
    entry() {
      requireFact(--entries >= 0, 'snapshot entry bound exceeded');
    },
    async read(path, limit = remaining) {
      const result = await readRegular(
        path,
        Math.min(remaining, limit),
      );
      remaining -= result.data.length;
      return result;
    },
  };
}

async function entriesAt(path, budget) {
  await directory(path);
  const names = [];
  for await (const entry of await opendir(path)) {
    budget.entry();
    names.push(entry.name);
  }
  return names;
}

async function isolate(input, gitDir, budget) {
  const workerObjects = `${input.route.commonDir}/objects`;
  await directory(workerObjects);
  for (const path of ['info/alternates', 'info/http-alternates']) {
    requireFact(await absent(`${workerObjects}/${path}`),
      'worker object store is not self-contained');
  }
  for (const name of [
    'objects', 'objects/pack', 'refs', 'refs/heads',
  ]) {
    await mkdir(`${gitDir}/${name}`);
  }
  await writeFile(`${gitDir}/config`, bareConfig);
  await writeFile(
    `${gitDir}/HEAD`, `ref: ${transferRef(input.attempt)}\n`,
  );
  const index = await budget.read(
    `${input.route.gitDir}/index`,
    8 * MiB,
  );
  await writeFile(`${gitDir}/index`, index.data);
  const copy = async (rel) => {
    const { data } = await budget.read(`${workerObjects}/${rel}`);
    await writeFile(`${gitDir}/objects/${rel}`, data);
  };
  for (const bucket of await entriesAt(workerObjects, budget)) {
    if (bucket === 'info') continue;
    if (bucket === 'pack') {
      const names = await entriesAt(`${workerObjects}/pack`, budget);
      const present = new Set(names);
      for (const name of names) {
        requireFact(!name.endsWith('.promisor'),
          'worker pack is promisor');
        if (!exact(objectPack, name)) continue;
        const sibling = name.endsWith('.pack') ? 'idx' : 'pack';
        requireFact(present.has(`${name.split('.')[0]}.${sibling}`),
          'worker pack or index missing');
        await copy(`pack/${name}`);
      }
      continue;
    }
    requireFact(exact(/^[0-9a-f]{2}$/, bucket),
      'unsafe object directory');
    await mkdir(`${gitDir}/objects/${bucket}`);
    for (const object of await entriesAt(
      `${workerObjects}/${bucket}`,
      budget,
    )) {
      requireFact(exact(/^[0-9a-f]{38}$/, object),
        'unsafe loose object');
      await copy(`${bucket}/${object}`);
    }
  }
}

function parseTree(bytes, index) {
  const entries = utf8.decode(bytes).split('\0');
  requireFact(entries.pop() === '', 'malformed tree or index');
  const result = new Map();
  const pattern = index
    ? /^(\d+) ([0-9a-f]{40}) 0$/
    : /^(\d+) (?:blob|tree) ([0-9a-f]{40})$/;
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    const name = entry.slice(tab + 1);
    const match = pattern.exec(entry.slice(0, tab));
    requireFact(
      tab > 0 &&
        match &&
        modePattern.test(match[1]) &&
        relativePath(name) &&
        !result.has(name),
      'unsafe tree or index entry',
    );
    requireFact(!index || match[1] !== '040000',
      'unsupported sparse index');
    result.set(name, { mode: match[1], hash: match[2] });
  }
  return result;
}

async function verifyClean(input, gitDir, budget) {
  const tree = parseTree(
    await query(gitDir, [
      'ls-tree', '-r', '-t', '-z', '--full-tree',
      input.tip,
    ]),
    false,
  );
  const index = parseTree(
    await query(gitDir, ['ls-files', '--stage', '-z']),
    true,
  );
  let files = 0;
  for (const [name, expected] of tree) {
    if (expected.mode === '040000') continue;
    files++;
    const entry = index.get(name);
    requireFact(
      entry?.mode === expected.mode && entry.hash === expected.hash,
      'index differs from observed HEAD',
    );
  }
  requireFact(index.size === files, 'index has unexpected entries');

  const worktree = input.route.worktree;
  const visited = new Set();
  const walk = async (relative, depth) => {
    requireFact(depth <= 64, 'checkout directory depth exceeds bound');
    const path = relative ? `${worktree}/${relative}` : worktree;
    for (const name of await entriesAt(path, budget)) {
      if (!relative && name === '.git') continue;
      const rel = relative ? `${relative}/${name}` : name;
      const expected = tree.get(rel);
      requireFact(relativePath(rel), 'unsafe checkout path');
      const filename = `${path}/${name}`;
      if (!expected) {
        requireFact((await lstat(filename)).isDirectory(),
          'unexpected checkout path');
        await walk(rel, depth + 1);
        continue;
      }
      visited.add(rel);
      if (expected.mode === '040000') {
        await walk(rel, depth + 1);
        continue;
      }
      const stat = await lstat(filename);
      let bytes;
      if (expected.mode === '120000') {
        requireFact(stat.isSymbolicLink(), 'checkout symlink differs');
        bytes = await readlink(filename, { encoding: 'buffer' });
      } else {
        requireFact(stat.isFile(), 'checkout file type differs');
        const result = await budget.read(filename);
        const mode = result.mode & 0o100 ? '100755' : '100644';
        requireFact(mode === expected.mode,
          'checkout file mode differs');
        bytes = result.data;
      }
      const hash = new Bun.CryptoHasher('sha1')
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest('hex');
      requireFact(hash === expected.hash, 'checkout content differs');
    }
  };
  await walk('', 0);
  requireFact(visited.size === tree.size, 'checkout paths missing');
}

function identity(input) {
  const { host, origin, worktree } = input.route;
  return {
    status: 'verified',
    attempt: input.attempt,
    host,
    origin,
    worktree,
    head: input.tip,
    base: input.base,
  };
}

function held(error) {
  const result = {
    status: 'hold',
    reason:
      error instanceof Hold
        ? error.message
        : 'transfer facts unavailable',
  };
  return error instanceof Unsettled ?
    { ...result, code: error.code, gitGroup: error.gitGroup } : result;
}

function bundleHeader(input) {
  return (
    `# v2 git bundle\n-${input.base} base\n` +
    `${input.tip} ${transferRef(input.attempt)}\n\n`
  );
}

async function makeBundle(input, gitDir) {
  const { base, tip, maxBytes } = input;
  const parents = await query(gitDir, [
    'rev-list', '--parents', '-n', '1',
    tip,
  ]);
  requireFact(utf8.decode(parents) === `${tip} ${base}\n`,
    'tip does not have the assigned base as sole parent');

  const objects = await query(
    gitDir,
    ['rev-list', '--objects', '--no-object-names', tip, `^${base}`],
    41 * maxExportObjects,
  );
  requireFact(objectList(objects),
    'invalid or oversized object inventory');
  const sizes = await query(
    gitDir,
    ['cat-file', batchCheck],
    MiB,
    objects,
  );
  const rows = utf8.decode(sizes).trimEnd().split('\n');
  requireFact(rows.length === objects.length / 41,
    'incomplete object size inventory');
  let total = 0;
  for (const [i, row] of rows.entries()) {
    const match = /^([0-9a-f]{40}) (commit|tree|blob) ([0-9]+)$/.exec(
      row,
    );
    requireFact(
      match &&
        match[1] === utf8.decode(objects.subarray(i * 41, i * 41 + 40)),
      'unexpected exported object',
    );
    total += Number(match[3]);
    requireFact(total <= 64 * MiB,
      'expanded export exceeds the byte bound');
  }
  const header = encode.encode(bundleHeader(input));
  requireFact(maxBytes > header.length,
    'bundle exceeds the byte bound');
  const pack = await query(
    gitDir,
    ['pack-objects', '--stdout'],
    maxBytes - header.length,
    objects,
  );
  const bundle = Buffer.concat([header, pack]);
  requireFact(pack.length >= 12 &&
    bundle.readUInt32BE(header.length + 8) === objects.length / 41,
  'pack object count differs from the inventory');
  requireFact(bundleBody(input, bundle),
    'invalid or incomplete bundle');
  return bundle;
}

async function inScratch(input, action) {
  let scratch;
  let settled = true;
  let result;
  try {
    await validateRequest(input, action);
    const root = input.route.scratchRoot;
    await directory(root);
    const stat = await lstat(root);
    requireFact(
      (stat.mode & 0o777) === 0o700 && stat.uid === process.getuid(),
      'scratch root is not private',
    );
    await observeIdentity(input);
    const path = `${root}/${input.attempt}`;
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (error.code === 'EEXIST') {
        throw new Unsettled(
          'attempt scratch exists, reconcile before cleanup',
        );
      }
      throw error;
    }
    scratch = path;
    const budget = snapshotBudget();
    await isolate(input, scratch, budget);
    const kind = await query(scratch, ['cat-file', '-t', input.tip]);
    requireFact(utf8.decode(kind) === 'commit\n',
      'peer HEAD is not a commit');
    const ref = transferRef(input.attempt);
    await query(scratch, ['update-ref', ref, input.tip]);
    const staged = await query(scratch, ['rev-parse', '--verify', ref]);
    requireFact(utf8.decode(staged) === `${input.tip}\n`,
      'staged tip differs');
    await query(scratch, [
      'fsck', '--full', '--strict', '--no-reflogs', '--no-dangling',
      input.tip,
    ]);
    await verifyClean(input, scratch, budget);
    await observeIdentity(input);
    result =
      action === 'inspect'
        ? identity(input)
        : {
            ...identity(input),
            bundle: await makeBundle(input, scratch),
          };
  } catch (error) {
    settled = !(error instanceof Unsettled);
    result = held(error);
  }
  if (scratch && settled) {
    try {
      await rm(scratch, { recursive: true, force: true });
    } catch {
      return held(
        new Hold('attempt scratch cleanup could not be verified'),
      );
    }
  }
  return result;
}

export const inspectCheckout = (input) => inScratch(input, 'inspect');
export const exportBundle = (input) => inScratch(input, 'export');

function bundleBody(input, bundle) {
  const header = Buffer.from(bundleHeader(input));
  if (
    bundle.length < header.length + 32 ||
    bundle.length > input.maxBytes
  )
    return false;
  const { buffer, byteOffset, length } = bundle;
  const bytes = Buffer.from(buffer, byteOffset, length);
  if (!bytes.subarray(0, header.length).equals(header)) return false;
  const pack = bytes.subarray(header.length);
  if (
    pack.toString('ascii', 0, 4) !== 'PACK' ||
    pack.readUInt32BE(4) !== 2 ||
    !bounded(pack.readUInt32BE(8), maxExportObjects)
  )
    return false;
  const data = pack.subarray(0, -20);
  return pack.subarray(-20).toString('hex') ===
    Bun.CryptoHasher.hash('sha1', data, 'hex');
}

function parseFrame(input, action, bytes) {
  const { buffer, byteOffset, length } = bytes;
  const frame = Buffer.from(buffer, byteOffset, length);
  const newline = frame.subarray(0, maxFrame).indexOf(10);
  requireFact(newline > 0, 'missing peer response header');
  const expected = identity(input);
  const bundle = frame.subarray(newline + 1);
  const header = JSON.stringify({ ...expected, bytes: bundle.length });
  const valid = action === 'inspect' ? !bundle.length :
    bundleBody(input, bundle);
  requireFact(valid && frame.subarray(0, newline).equals(
    Buffer.from(header)),
    'peer response differs from the verified request or is incomplete',
  );
  return action === 'inspect' ? expected : { ...expected, bundle };
}

function peerUnsettled(result) {
  if (result.exitCode === 255) {
    return new Unsettled('SSH failed, reconcile remote activity');
  }
  if (result.exitCode !== 2 || result.stderr.length > maxFrame) return;
  try {
    const report = JSON.parse(utf8.decode(result.stderr));
    if (report?.status !== 'hold' ||
        report.code !== unsettledCode) return;
    const { id, bootId } = report.gitGroup ?? {};
    const group = validGroupId(id) && exact(bootIdPattern, bootId) ?
      { id, bootId } : undefined;
    return new Unsettled('peer unsettled, reconcile remote activity',
      group);
  } catch {
    // Unstructured stderr supplies no remote runner proof.
  }
}

/**
 * Pull a result over the pinned route. Fixtures supply the test spawn.
 * @param {'inspect'|'export'} action
 * @param {typeof Bun.spawn} spawn
 */
export async function pullPlacement(input, action, spawn = Bun.spawn) {
  try {
    await validateRequest(input, action);
    const route = input.route;
    const request = encode.encode(JSON.stringify(input));
    requireFact(request.length <= maxRequest,
      'request exceeds the byte bound');
    const child = spawn(
      [
        '/usr/bin/ssh', '-F', '/dev/null', '-T', '-o', 'BatchMode=yes',
        '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no', '-o',
        'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no', '-o',
        'ConnectTimeout=10', '-o', 'ServerAliveInterval=10', '-o',
        'ServerAliveCountMax=2', '-o', `HostName=${route.address}`,
        '-o', `HostKeyAlias=${route.host}`, '-o', `User=${route.user}`,
        '--',
        route.host,
        '/usr/bin/bun', '--no-env-file', `${route.script} ${action}`,
      ],
      {
        env: { ...env, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK },
        stdin: request,
        stdout: 'pipe',
        stderr: 'pipe',
        cwd: '/',
      },
    );
    const maxOutput = input.maxBytes + maxFrame;
    const result = await collect(child, maxOutput, 60_000, undefined);
    const unsettled = peerUnsettled(result);
    if (unsettled) throw unsettled;
    requireFact(result.exitCode === 0 && !result.stderr.length,
      'peer pull failed, reconcile remote activity before cleanup');
    return parseFrame(input, action, result.stdout);
  } catch (error) {
    return held(error);
  }
}

const help = `Usage:
  bun --no-env-file placement-transfer.js COMMAND < request.json
  inspect        Verify a clean checkout and its assigned HEAD locally.
  export         Verify and return a bounded v2 bundle locally.
  pull inspect   Inspect over pinned existing tailnet SSH.
  pull export    Pull a bounded export over pinned existing tailnet SSH.
  --help         Print this help.

Read a version 1 trusted JSON request on stdin (up to 32 KiB). Supply
attempt, base, tip, headRef (null for detached HEAD), maxBytes (up to
16 MiB), and route with proof, exporter and quarantine SHA-256 digests,
host, tailnet IPv4 address, user, script, origin, worktree, gitDir,
commonDir and scratchRoot. In the route isolation object set inspector,
exporter, config, scratch and snapshot to true. Use facts from the
driver's separate route/version proof. Linux GNU timeout and prlimit
bound Git. The runner probes /usr/bin/timeout and /usr/bin/gnutimeout.

Exit 0 writes the observed identity and bundle length in a JSON header,
followed by that many raw bytes. Exit 2 holds the result.
CLI usage errors exit 1. SSH uses existing authentication, disables
agent forwarding, uses the pinned script and avoids host-key writes.
Inspect and export read the checkout and keep Git in private attempt
scratch. Settled calls remove their scratch. Reconcile an interrupted
attempt and verify it stopped before removing leftover scratch. Uses
existing authenticated access without creating or changing services.
`;

async function cli(args) {
  if (same(args, ['--help'])) {
    process.stdout.write(help);
    return 0;
  }
  const [command, subcommand] = args;
  const pull = command === 'pull';
  const action = pull ? subcommand : command;
  if (
    args.length !== (pull ? 2 : 1) ||
    !['inspect', 'export'].includes(action)
  ) {
    process.stderr.write(help);
    return 1;
  }
  try {
    const state = { remaining: maxRequest };
    const data = await readStream(Bun.stdin.stream(), state);
    requireFact(state.remaining >= 0, 'request exceeds the byte bound');
    const input = JSON.parse(utf8.decode(data));
    const result = pull
      ? await pullPlacement(input, action)
      : await inScratch(input, action);
    if (result.status !== 'verified') {
      process.stderr.write(`${JSON.stringify(result)}\n`);
      return 2;
    }
    const { bundle, ...observed } =
      /** @type {typeof result & {bundle?: Uint8Array}} */ (result);
    const bytes = bundle?.length ?? 0;
    const header = JSON.stringify({ ...observed, bytes });
    process.stdout.write(`${header}\n`);
    if (bundle) process.stdout.write(bundle);
    return 0;
  } catch (error) {
    process.stderr.write(`${JSON.stringify(held(error))}\n`);
    return 2;
  }
}

if (import.meta.main)
  process.exitCode = await cli(process.argv.slice(2));
