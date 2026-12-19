#!/usr/bin/env -S bun --no-env-file
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { decodeUtf8 } from './lib/strict-input.js';
import { verifyQuarantine } from './placement-quarantine.js';
import { runTrustedGit } from './placement-transfer.js';
import {
  compareFinal, compareInitial, isSavedAttempt,
} from './remote-reconcile.js';

const MiB = 1024 * 1024;
const frameHeaderLimit = 8192;
const leaseSuffix = '.placement-return';
const quarantineFiles = ['placement-quarantine.js', 'lib/strict-input.js'];
const usage = `Usage:
  bun --no-env-file placement-verify-return.js check-start --request FILE --projection FILE --frame FILE
  bun --no-env-file placement-verify-return.js verify --request FILE --projection FILE --frame FILE --start FILE --git-dir DIR
  bun --no-env-file placement-verify-return.js --help

Fixture-only driver command. Use private driver-owned regular files.
Request and projection are limited to 1 MiB and 8 MiB respectively.
--request: version 1 {schemaVersion, attempt, proof, transfer}. Use the
  saved worktree implementation attempt from launch-check.js, and the
  original placement-transfer.js request with tip equal to base. The
  driver independently validates the authority, reservation and route.
  Supply exact writer file paths in attempt.inputs.paths, including
  both endpoints of a move. Quarantine matches each path literally.
  Supply proof {originEnvironmentId, environmentId, projectId,
  repository (host/owner/name), defaultTip, exporter, quarantine, host,
  observedAt, expiresAt, isolatedAccess:true, commitCount:1}. Route
  proof is the SHA-256 of JSON.stringify(proof). Exporter version is
  the SHA-256 of placement-transfer.js. Quarantine version is the
  SHA-256 of the UTF-8 bytes of JSON.stringify of the ordered pairs
  [["placement-quarantine.js", "<digest>"], ["lib/strict-input.js", "<digest>"]].
  Each digest is the lowercase SHA-256 hex of the file's raw bytes.
  JSON.stringify uses no indentation or trailing newline. Pin the same
  quarantine version in the route and proof. Use current UTC ISO
  timestamps, with a window of at most 60 seconds. At check-start the
  observed published defaultTip must equal the assigned base. Renew
  expired proof at verify with the current defaultTip and timestamps,
  even if the default branch advanced. Keep the original assigned
  base and recompute transfer.route.proof from the full renewed proof.
--projection: independently collected initial or final launch-check.js
  projection for the original task and run. The driver owns provenance.
--frame: complete stdout of a successful trusted inspect or export/pull.
  The identity must match the pinned request. The bundle is untrusted.
--start: successful check-start JSON saved before the worker edits.
--git-dir: fresh private bare SHA-1 directory with only trusted base
  history, prepared by the driver outside the worker checkout.
  Verification claims an adjacent DIR${leaseSuffix} directory once.
  A repeat uses a new driver decision and fresh checks.

Exit 0 prints a verified start or accepted return. Exit 2 prints a hold
or rejected return. Invalid usage exits 1. A missing or unloadable
trusted import exits 1 with a runtime diagnostic and no JSON stdout.
Output grants no authority.
The command reads named files, uses fixed bounded Git in quarantine,
and keeps verified objects even if the final comparison rejects them.
No network, T3 calls, integration or service changes. Settled verifier
failures clean added pack files where possible. Keep the claim and
uncertain scratch until verified stop and settled effects. On interrupted
peer export, reconcile peer activity before removing peer scratch.
`;

const record = (value) => value !== null && typeof value === 'object'
  && !Array.isArray(value);
const sha = (data) => Bun.CryptoHasher.hash('sha256', data, 'hex');
async function installedDigest(file) {
  const bytes = await Bun.file(new URL(file, import.meta.url)).bytes();
  return sha(bytes);
}
function exact(pattern, value) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}
const isOid = (value) => exact(/^[a-f0-9]{40}$/, value);
const isDigest = (value) => exact(/^[a-f0-9]{64}$/, value);
const attemptKey = (value) => exact(/^[a-z0-9][a-z0-9-]{0,62}$/, value);

class Hold extends Error {}
function requireFact(condition, reason) {
  if (!condition) throw new Hold(reason);
}

function parseArguments([mode, ...rest]) {
  const keys = ['--request', '--projection', '--frame'];
  if (mode === 'verify') keys.push('--start', '--git-dir');
  if (!['check-start', 'verify'].includes(mode) ||
      rest.length !== keys.length * 2) return null;
  const files = new Map();
  for (let i = 0; i < rest.length; i += 2) {
    const [key, file] = [rest[i], rest[i + 1]];
    if (!keys.includes(key) || files.has(key) || !file ||
        file.startsWith('--')) return null;
    files.set(key, file);
  }
  return { mode, files };
}

async function readPrivate(file, limit) {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW
    | constants.O_NONBLOCK;
  const handle = await open(file, flags);
  try {
    const stat = await handle.stat();
    requireFact(stat.isFile() && stat.uid === process.getuid()
      && (stat.mode & 0o077) === 0 && stat.size <= limit,
    'input-file-not-private-or-bounded');
    const data = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(
        data, offset, data.length - offset, offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    requireFact(offset === stat.size, 'input-file-changed');
    return data.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

async function readJson(file, limit = 8 * MiB) {
  const text = decodeUtf8(await readPrivate(file, limit));
  requireFact(text !== null, 'invalid-input-encoding');
  return JSON.parse(text);
}

function observedTime(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value
    ? time : NaN;
}

function repositoryMatches(repository, origin, slug) {
  if (typeof repository !== 'string') return false;
  const slash = repository.indexOf('/');
  const host = repository.slice(0, slash);
  return exact(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/, host)
    && repository.slice(slash + 1) === slug
    && [`https://${host}/${slug}`, `ssh://git@${host}/${slug}`,
      `git@${host}:${slug}`]
      .some((url) => origin === url || origin === `${url}.git`);
}

async function pinRequest(input, now, starting) {
  const { schemaVersion, attempt, proof, transfer } = input ?? {};
  requireFact(schemaVersion === 1 && isSavedAttempt(attempt)
    && attempt.target.role === 'implementation'
    && attempt.target.isolation === 'worktree'
    && ['effort', 'reasoningEffort', 'thought_level']
      .some((key) => Object.hasOwn(attempt.target.options, key))
    && attempt.inputs.base === attempt.inputs.head
    && isOid(attempt.inputs.base) && attemptKey(attempt.attemptId),
  'invalid-writer-attempt');
  const route = transfer?.route;
  const { base, repository } = attempt.inputs;
  requireFact(record(proof) && route && transfer.version === 1
    && transfer.attempt === attempt.attemptId && transfer.base === base
    && transfer.tip === base && Number.isSafeInteger(transfer.maxBytes)
    && transfer.maxBytes > 0 && transfer.maxBytes <= 16 * MiB,
  'invalid-transfer-request');

  const { observedAt, expiresAt, ...proofBinding } = proof;
  const oldest = observedTime(observedAt);
  const expiry = observedTime(expiresAt);
  requireFact(oldest <= now && now < expiry && expiry - oldest <= 60_000
    && proof.originEnvironmentId === attempt.parent.environmentId
    && proof.environmentId === attempt.target.environmentId
    && proof.projectId === attempt.target.projectId
    && isOid(proof.defaultTip) && (!starting || proof.defaultTip === base)
    && proof.isolatedAccess === true
    && proof.commitCount === 1
    && repositoryMatches(proof.repository, route.origin, repository)
    && attemptKey(proof.host) && proof.host === route.host
    && isDigest(proof.exporter) && proof.exporter === route.exporter
    && isDigest(proof.quarantine) && proof.quarantine === route.quarantine
    && ['inspector', 'exporter', 'config', 'scratch', 'snapshot']
      .every((name) => route.isolation?.[name] === true)
    && route.proof === sha(JSON.stringify(proof)),
  'route-version-or-published-base-unverified');

  const [exporter, ...quarantine] = await Promise.all([
    installedDigest('placement-transfer.js'),
    ...quarantineFiles.map(async (file) => [file, await installedDigest(file)]),
  ]);
  requireFact(exporter === proof.exporter
    && sha(JSON.stringify(quarantine)) === proof.quarantine,
  'installed-version-mismatch');
  const { proof: _renewed, ...routeBinding } = route;
  // The full proof digest above covers the currently observed tip.
  // The start receipt still binds the tip observed at launch.
  const binding = sha(JSON.stringify({
    attempt,
    proof: { ...proofBinding, defaultTip: base },
    transfer: { ...transfer, route: routeBinding },
  }));
  return { attempt, transfer, binding, expiry };
}

function readFrame(data, transfer, start) {
  const newline = data.subarray(0, frameHeaderLimit).indexOf(10);
  requireFact(newline > 0, 'invalid-transfer-frame');
  const header = decodeUtf8(data.subarray(0, newline));
  requireFact(header !== null, 'invalid-transfer-frame');
  let head;
  try {
    head = JSON.parse(header)?.head;
  } catch {
    throw new Hold('invalid-transfer-frame');
  }
  const bundle = data.subarray(newline + 1);
  const { host, origin, worktree } = transfer.route;
  const expected = {
    status: 'verified', attempt: transfer.attempt, host, origin,
    worktree, head, base: transfer.base, bytes: bundle.length,
  };
  requireFact(isOid(head) && header === JSON.stringify(expected)
    && (start ? head === transfer.base && bundle.length === 0
      : head !== transfer.base && bundle.length > 0
        && bundle.length <= transfer.maxBytes),
  'transfer-frame-mismatch');
  return { head, bundle };
}

const result = (status, facts) => ({
  schemaVersion: 1, status, ...facts, grantsAuthority: false,
});

function checkStart({ attempt, binding, transfer }, projection, now) {
  const initial = compareInitial(attempt, projection, now);
  if (!initial.ok || initial.state !== 'live'
      || projection.witnesses?.inputs?.workspace?.worktreePath
        !== transfer.route.worktree) {
    return result('hold', { reason: 'initial-comparison-failed', initial });
  }
  return result('start-verified', {
    binding, original: initial.original, verifiedAt: now,
  });
}

function within(path, root) {
  return typeof root === 'string'
    && (path === root || path.startsWith(`${root}/`));
}

async function claimQuarantine(gitDir, route) {
  const protectedPaths = [
    route.worktree, route.gitDir, route.commonDir, route.scratchRoot,
  ];
  requireFact(
    exact(/^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/, gitDir)
      && !gitDir.split('/').some((part) => part === '.' || part === '..')
      && protectedPaths.every((path) =>
        !within(gitDir, path) && !within(path, gitDir)),
    'quarantine-path-not-isolated',
  );
  const parent = gitDir.slice(0, gitDir.lastIndexOf('/'));
  for (const dir of [parent, gitDir]) {
    const stat = await lstat(dir);
    requireFact(stat.isDirectory() && await realpath(dir) === dir
      && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o700,
    'quarantine-not-private');
  }
  try {
    await mkdir(gitDir + leaseSuffix, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Hold('quarantine-already-claimed');
    throw error;
  }
}

function unsettledEvidence(error) {
  const group = error.gitGroup;
  const valid = Number.isSafeInteger(group?.id)
    && group.id > 1 && group.id <= 2147483647
    && exact(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/, group.bootId);
  return {
    code: 'GIT_UNSETTLED',
    ...(valid ? { gitGroup: { id: group.id, bootId: group.bootId } } : {}),
  };
}

function sameOriginal(a, b) {
  return a && b && ['taskId', 'environmentId', 'threadId', 'runId']
    .every((key) => a[key] === b[key]);
}

function samePaths(reported, checked) {
  return Array.isArray(reported) && reported.length === checked.length
    && [...reported].sort().every((path, i) => path === checked[i]);
}

async function verifyReturn(pin, projection, frame, start, gitDir) {
  const { attempt, binding, expiry, transfer } = pin;
  requireFact(start?.schemaVersion === 1 && start.status === 'start-verified'
    && start.grantsAuthority === false && start.binding === binding
    && observedTime(start.verifiedAt) >= observedTime(attempt.savedAt)
    && observedTime(start.verifiedAt) <= Date.now(),
  'verified-start-required');
  const output = projection?.witnesses?.output;
  requireFact(output?.head === frame.head, 'reported-tip-mismatch');
  await claimQuarantine(gitDir, transfer.route);

  // Capture stop evidence before quarantine maps the error to its reason.
  let unsettled;
  const quarantine = await verifyQuarantine({
    gitDir, base: attempt.inputs.base, observedTip: frame.head,
    reportedTip: output.head, bundle: frame.bundle,
    bundleRef: `refs/heads/axstack-transfer/${attempt.attemptId}`,
    allowedPaths: attempt.inputs.paths, allowedModes: ['100644', '100755'],
    maxBundleBytes: transfer.maxBytes,
  }, async (request) => {
    try {
      return await runTrustedGit(request);
    } catch (error) {
      if (error?.code === 'GIT_UNSETTLED') unsettled = unsettledEvidence(error);
      throw error;
    }
  });
  if (quarantine.status !== 'verified') {
    return result('rejected', {
      reason: quarantine.reason, ...(unsettled ?? {}), gitDir,
    });
  }

  if (Date.now() >= expiry) {
    return result('rejected', { reason: 'route-proof-expired', quarantine });
  }
  const final = compareFinal(attempt, projection, new Date().toISOString());
  if (!final.ok || !sameOriginal(start.original, final.original)
      || projection.witnesses?.inputs?.workspace?.worktreePath
        !== transfer.route.worktree
      || observedTime(projection.peer?.observedAt)
        < observedTime(start.verifiedAt)
      || !samePaths(output.paths, quarantine.changedPaths)) {
    return result('rejected', { reason: 'final-comparison-failed',
      quarantine, final });
  }
  return result('accepted', { quarantine, final });
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(usage);
    return 0;
  }
  const parsed = parseArguments(args);
  if (!parsed) {
    process.stderr.write(usage);
    return 1;
  }
  const { mode, files } = parsed;
  const starting = mode === 'check-start';
  try {
    const input = await readJson(files.get('--request'), 1024 * 1024);
    const pin = await pinRequest(input, Date.now(), starting);
    const [projection, data] = await Promise.all([
      readJson(files.get('--projection')),
      readPrivate(files.get('--frame'), frameHeaderLimit
        + (starting ? 0 : pin.transfer.maxBytes)),
    ]);
    const frame = readFrame(data, pin.transfer, starting);
    requireFact(Date.now() < pin.expiry, 'route-proof-expired');
    const report = starting
      ? checkStart(pin, projection, new Date().toISOString())
      : await verifyReturn(pin, projection, frame,
        await readJson(files.get('--start'), 64 * 1024), files.get('--git-dir'));
    console.log(JSON.stringify(report));
    return ['start-verified', 'accepted'].includes(report.status) ? 0 : 2;
  } catch (error) {
    console.log(JSON.stringify(result('hold', {
      reason: error instanceof Hold ? error.message : 'inputs-unavailable',
    })));
    return 2;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
