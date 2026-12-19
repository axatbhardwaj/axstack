import { readdir, unlink } from 'node:fs/promises';
import { branchName, decodeUtf8 } from './lib/strict-input.js';

const MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 64 * 1024 * 1024;
const MAX_OBJECTS = 4096;
const MAX_HEADER_BYTES = 4096;
const MAX_GIT_OUTPUT = 4 * 1024 * 1024;
const GIT_LIMITS = Object.freeze({
  addressSpaceBytes: 536870912,
  cpuSeconds: 15,
  wallMs: 30000,
});
const PACK_HEADER_BYTES = 12;
const PACK_TRAILER_BYTES = 20;
const oid = '[0-9a-f]{40}';
const hash = new RegExp(`^${oid}$`);
const packResult = new RegExp(`^pack\\t(${oid})\\n$`);
const objectTypes = 'commit|tree|blob';
const packEntry = new RegExp(
  `^(${oid}) +(?:${objectTypes}) +[0-9]+ +[0-9]+ +([0-9]+)`
  + `(?: +[0-9]+ +${oid})?$`,
);
const sizedObject = new RegExp(
  `^(${oid}) (?:${objectTypes}) ([0-9]+)$`,
);
const batchSizes =
  '--batch-check=%(objectname) %(objecttype) %(objectsize)';
const diffEntry = new RegExp(
  `^:([0-7]{6}) ([0-7]{6}) ${oid} ${oid} [ADMT]$`,
);
const treeMode = '040000';
const absent = '000000';
const fileModes = new Set(['100644', '100755']);
const encode = new TextEncoder();
const rejected = (reason) => ({ status: 'rejected', reason });

class Rejection extends Error {}

function requireFact(condition, reason) {
  if (!condition) throw new Rejection(reason);
}

function objectId(value) {
  return typeof value === 'string' && value.length === 40
    && hash.test(value);
}

function safePath(path) {
  const reserved =
    /^(?:\.git|aux|con|nul|prn|com[1-9]|lpt[1-9])(?:\.|$)/i;
  return typeof path === 'string' && path.length <= 4096
    && path.split('/').every((part) => part && part.length <= 255
      && !/[^A-Za-z0-9._-]/.test(part) && !part.endsWith('.')
      && !reserved.test(part));
}

function pinInput(input) {
  const {
    gitDir, base, reportedTip, observedTip: tip, bundleRef, bundle,
    allowedPaths, allowedModes, maxBundleBytes = MAX_BUNDLE_BYTES,
    maxExpandedBytes = MAX_EXPANDED_BYTES, maxObjects = MAX_OBJECTS,
  } = input ?? {};
  const within = (value, ceiling) =>
    Number.isSafeInteger(value) && value > 0 && value <= ceiling;
  requireFact(
    typeof gitDir === 'string' && gitDir.startsWith('/')
      && gitDir !== '/' && !gitDir.includes('\0')
      && objectId(base)
      && branchName(bundleRef) && bundleRef.startsWith('refs/')
      && Array.isArray(allowedPaths) && allowedPaths.length > 0
      && [...allowedPaths].every(safePath)
      && Array.isArray(allowedModes) && allowedModes.length > 0
      && [...allowedModes].every((mode) => fileModes.has(mode))
      && within(maxBundleBytes, MAX_BUNDLE_BYTES)
      && within(maxExpandedBytes, MAX_EXPANDED_BYTES)
      && within(maxObjects, MAX_OBJECTS),
    'invalid-quarantine-input',
  );
  requireFact(
    objectId(tip) && base !== tip && tip === reportedTip,
    'tip-mismatch',
  );
  requireFact(
    bundle instanceof Uint8Array && bundle.length <= maxBundleBytes,
    'bundle-size-limit',
  );
  return {
    gitDir, base, tip, bundleRef, bundle: new Uint8Array(bundle),
    paths: new Set(allowedPaths), modes: new Set(allowedModes),
    maxObjects, maxExpandedBytes,
  };
}

function readBundle({ base, tip, bundleRef, bundle, maxObjects }) {
  // The verifier compares only the pinned IDs and ref.
  const header = bundle.subarray(0, MAX_HEADER_BYTES);
  const boundary = header.findIndex(
    (byte, offset) => byte === 10 && header[offset + 1] === 10,
  );
  const lines = boundary < 0 ? [] :
    decodeUtf8(header.subarray(0, boundary))?.split('\n') ?? [];
  requireFact(
    lines.length === 3 && lines[0] === '# v2 git bundle'
      && lines[1].startsWith(`-${base} `) && !/[\r\0]/.test(lines[1])
      && lines[2] === `${tip} ${bundleRef}`,
    'unexpected-bundle-header',
  );
  const pack = bundle.subarray(boundary + 2);
  requireFact(
    pack.length >= PACK_HEADER_BYTES + PACK_TRAILER_BYTES
      && decodeUtf8(pack.subarray(0, 4)) === 'PACK',
    'invalid-pack',
  );
  const prefix = new DataView(
    pack.buffer, pack.byteOffset, pack.length,
  );
  const version = prefix.getUint32(4);
  const count = prefix.getUint32(8);
  requireFact(version === 2 || version === 3, 'invalid-pack');
  requireFact(count > 0 && count <= maxObjects, 'object-count-limit');
  return { pack, count, trailer: pack.length - PACK_TRAILER_BYTES };
}

async function gitText(run, context, args, reason, stdin) {
  let result;
  try {
    result = await run({
      gitDir: context.gitDir, args, maxBytes: MAX_GIT_OUTPUT,
      limits: GIT_LIMITS,
      ...(stdin === undefined ? {} : { stdin }),
    });
  } catch (error) {
    throw new Rejection(
      error?.code === 'GIT_UNSETTLED' ? 'git-unsettled' : reason,
    );
  }
  requireFact(result?.limitsApplied === true, 'git-limits-unconfirmed');
  const output = decodeUtf8(result?.stdout);
  requireFact(result?.exitCode === 0 && output !== null, reason);
  return output;
}

function outputLines(output) {
  requireFact(output.endsWith('\n'), 'invalid-object-inventory');
  return output.slice(0, -1).split('\n');
}

function packedObjects(output, packFile, { count, trailer }) {
  const rows = outputLines(output);
  requireFact(rows.pop() === `${packFile}: ok`, 'invalid-pack');
  const all = new Set();
  const supplied = new Set();
  const offsets = new Set();
  for (const row of rows) {
    if (/^(?:non delta|chain length = [0-9]+): [0-9]+ objects?$/
      .test(row)) continue;
    const match = packEntry.exec(row);
    requireFact(match, 'invalid-object-inventory');
    const [, id, offsetText] = match;
    const offset = Number(offsetText);
    requireFact(
      Number.isSafeInteger(offset) && offset >= PACK_HEADER_BYTES
        && !all.has(id) && !offsets.has(offset),
      'invalid-object-inventory',
    );
    all.add(id);
    offsets.add(offset);
    // Git appends trusted delta bases where the original trailer began.
    if (offset < trailer) supplied.add(id);
  }
  requireFact(
    supplied.size === count && all.size <= count * 2,
    'invalid-object-inventory',
  );
  return { all, supplied };
}

function checkReachable(output, { supplied }, tip) {
  const reachable = new Set(outputLines(output));
  requireFact(
    reachable.has(tip) && reachable.size === supplied.size
      && [...reachable].every((id) => supplied.has(id)),
    'unexpected-pack-objects',
  );
}

function checkExpanded(output, { all }, limit) {
  const rows = outputLines(output);
  requireFact(rows.length === all.size, 'invalid-object-inventory');
  let total = 0;
  let index = 0;
  for (const id of all) {
    const match = sizedObject.exec(rows[index++]);
    requireFact(match && match[1] === id, 'invalid-object-inventory');
    total += Number(match[2]);
    requireFact(total <= limit, 'expanded-size-limit');
  }
}

function addAncestors(ancestors, path) {
  for (let slash = path.indexOf('/'); slash !== -1;) {
    ancestors.add(path.slice(0, slash));
    slash = path.indexOf('/', slash + 1);
  }
}

function checkChanges(output, { paths, modes }) {
  const fields = output.split('\0');
  requireFact(
    fields.pop() === '' && fields.length % 2 === 0,
    'invalid-path-inventory',
  );
  const changedPaths = new Set();
  const oldAncestors = new Set();
  const newAncestors = new Set();
  const trees = [];
  for (let i = 0; i < fields.length; i += 2) {
    const entry = diffEntry.exec(fields[i]);
    const path = fields[i + 1];
    requireFact(entry, 'invalid-path-inventory');
    requireFact(safePath(path), 'unsafe-path');
    const [, oldMode, newMode] = entry;
    if (oldMode === treeMode || newMode === treeMode) {
      requireFact(
        [oldMode, newMode].every(
          (mode) => mode === absent || mode === treeMode,
        ),
        'invalid-path-inventory',
      );
      trees.push({ path, oldMode, newMode });
      continue;
    }
    requireFact(paths.has(path), 'out-of-scope-path');
    requireFact(
      [oldMode, newMode].every(
        (mode) => mode === absent || modes.has(mode),
      ),
      'unexpected-mode',
    );
    changedPaths.add(path);
    if (oldMode !== absent) addAncestors(oldAncestors, path);
    if (newMode !== absent) addAncestors(newAncestors, path);
  }
  // Disabling rename detection exposes both paths as separate edits.
  for (const { path, oldMode, newMode } of trees) {
    requireFact(
      (oldMode === treeMode && oldAncestors.has(path))
        || (newMode === treeMode && newAncestors.has(path)),
      'out-of-scope-path',
    );
  }
  return [...changedPaths].sort();
}

async function removeAddedFiles(packDir, before) {
  try {
    for (const name of await readdir(packDir)) {
      if (!before.has(name)) await unlink(`${packDir}/${name}`);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The caller supplies a fresh driver-owned bare gitDir seeded with
 * the trusted base history and holds exclusive access until this
 * resolves. The pinned runner owns Git and config checks and must
 * enforce the fixed address-space, CPU and wall limits for each call.
 * Seven calls take at most 210 seconds of bounded Git execution.
 * The caller retains accepted objects and discards the quarantine
 * after cleanup failures. On git-unsettled, leave it in place until
 * Git has stopped.
 */
export async function verifyQuarantine(input, runTrustedGit) {
  let packDir;
  let before;
  try {
    const context = pinInput(input);
    const { gitDir, base, tip } = context;
    const bundle = readBundle(context);
    const git = (args, reason, stdin = undefined) =>
      gitText(runTrustedGit, context, args, reason, stdin);
    const baseType = await git(
      ['cat-file', '-t', base], 'trusted-base-unavailable',
    );
    requireFact(baseType === 'commit\n', 'trusted-base-unavailable');
    packDir = `${gitDir}/objects/pack`;
    before = new Set(await readdir(packDir));
    const indexed = await git(
      ['index-pack', '--stdin', '--strict', '--fix-thin'],
      'invalid-pack', bundle.pack,
    );
    const name = packResult.exec(indexed)?.[1];
    requireFact(
      name && indexed === `pack\t${name}\n`
        && !before.has(`pack-${name}.pack`),
      'invalid-pack',
    );
    const prefix = `${packDir}/pack-${name}`;
    const inventory = await git(
      ['verify-pack', '-v', `${prefix}.idx`], 'invalid-pack',
    );
    const objects = packedObjects(inventory, `${prefix}.pack`, bundle);
    const parents = await git(
      ['rev-list', '--parents', '-n', '1', tip], 'wrong-parent',
    );
    requireFact(parents === `${tip} ${base}\n`, 'wrong-parent');
    const reachable = await git(
      ['rev-list', '--objects', '--no-object-names', tip, `^${base}`],
      'invalid-object-inventory',
    );
    checkReachable(reachable, objects, tip);
    const sizes = await git(
      ['cat-file', batchSizes], 'invalid-object-inventory',
      encode.encode(`${[...objects.all].join('\n')}\n`),
    );
    checkExpanded(sizes, objects, context.maxExpandedBytes);
    const diff = await git(
      ['diff-tree', '-r', '-t', '--raw', '-z', '--no-renames',
        '--no-commit-id', base, tip, '--'],
      'invalid-path-inventory',
    );
    const changedPaths = checkChanges(diff, context);
    return {
      status: 'verified', start: base, tip, gitDir, changedPaths,
      retainedObjects: [...objects.supplied].sort(),
    };
  } catch (error) {
    const reason = error instanceof Rejection
      ? error.message
      : 'quarantine-unavailable';
    if (reason === 'git-unsettled') return rejected(reason);
    if (before && !await removeAddedFiles(packDir, before)) {
      return rejected('quarantine-cleanup-failed');
    }
    return rejected(reason);
  }
}
