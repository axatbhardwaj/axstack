import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import os from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { githubSha } from '../monitor/lib/ci-absence.mjs';
import { parseSaved } from '../monitor/lib/saved-input.mjs';
import { branchName, repoSlug } from '../monitor/lib/strict-input.mjs';
import { runGit } from './git-argv.mjs';
import { compileGlob } from './glob.mjs';
import { packetScope } from './packet.mjs';
import { parseIsoTimestampNs } from './review-supersession.mjs';
import { decodeUtf8, githubPrUrl } from './strict-input.mjs';

const maxBytes = 1024 * 1024;
const hash = data => createHash('sha256').update(data).digest('hex');
const id = value => Number.isSafeInteger(value) && value > 0;
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));
const unique = items => new Set(items).size === items.length;

function requireEvidence(ok) {
  if (!ok) throw Error('unusable evidence');
}

function readPolicy(file) {
  const dir = dirname(file);
  requireEvidence(isAbsolute(file));
  const folder = lstatSync(dir, { throwIfNoEntry: false });
  if (!folder) return null;
  requireEvidence(folder.isDirectory() && realpathSync(dir) === dir);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return null;
  requireEvidence(info.isFile() && !(folder.mode & 0o022));
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    requireEvidence(stat.isFile() && stat.uid === process.getuid() && (stat.mode & 0o7777) === 0o600
      && stat.dev === info.dev && stat.ino === info.ino && stat.size <= maxBytes);
    const data = Buffer.alloc(stat.size + 1);
    let read = 0;
    while (read < data.length) {
      const n = readSync(fd, data, read, data.length - read);
      if (!n) break;
      read += n;
    }
    requireEvidence(read === stat.size && fstatSync(fd).ctimeMs === stat.ctimeMs);
    return data.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

// JSON.parse checks syntax but silently keeps the last spelling of duplicate keys.
function json(bytes) {
  const value = parseSaved(bytes);
  const text = decodeUtf8(bytes);
  requireEvidence(text !== null && value && typeof value === 'object' && !Array.isArray(value));
  const stack = [];
  for (const [token, brace, colon] of text.matchAll(/([{}])|"(?:[^"\\]|\\.)*"(\s*:)?/g)) {
    if (brace === '{') stack.push(new Set());
    else if (brace === '}') stack.pop();
    else if (colon) {
      const key = JSON.parse(token.slice(0, -1));
      requireEvidence(!stack.at(-1).has(key));
      stack.at(-1).add(key);
    }
  }
  return value;
}

function safePath(path, glob = false) {
  return typeof path === 'string' && !path.includes('..') && path.split('/').every(part =>
    part !== '.' && (/^[A-Za-z0-9._-]+$/.test(part)
      || (glob && (part === '**' || (/^[A-Za-z0-9._*-]+$/.test(part) && !part.includes('**'))))));
}

function validGrant(entry) {
  if (!exact(entry, ['repository', 'repositoryId', 'ownerId', 'baseBranch', 'effect', 'expiresAt', 'source',
    'protectedGlobs', 'protectedFiles'])) return false;
  const { repository, repositoryId, ownerId, baseBranch, effect, expiresAt, source, protectedGlobs, protectedFiles } = entry;
  return repoSlug(repository) && id(repositoryId) && id(ownerId) && branchName(baseBranch) && effect === 'live'
    && parseIsoTimestampNs(expiresAt) !== null && typeof source === 'string' && source.isWellFormed()
    && source.trim() && source.length <= 256 && !/\p{Cc}/u.test(source)
    && Array.isArray(protectedGlobs) && protectedGlobs.length && unique(protectedGlobs)
    && protectedGlobs.every(pattern => safePath(pattern, true))
    && Array.isArray(protectedFiles) && protectedFiles.length
    && protectedFiles.every(file => exact(file, ['path', 'sha256']) && safePath(file.path)
      && typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256))
    && unique(protectedFiles.map(file => file.path));
}

function grants(bytes) {
  const policy = json(bytes);
  const { version, entries } = policy;
  requireEvidence(exact(policy, ['version', 'entries']) && version === 1 && Array.isArray(entries)
    && entries.every(validGrant) && unique(entries.map(e => e.repository.toLowerCase() + ':' + e.baseBranch))
    && unique(entries.map(e => e.repositoryId + ':' + e.baseBranch)));
  return entries;
}

function github(endpoint) {
  const result = spawnSync('gh', ['api', '--hostname', 'github.com', '--method', 'GET', endpoint], {
    timeout: 15_000, maxBuffer: 8 * maxBytes, stdio: ['ignore', 'pipe', 'pipe'],
  });
  requireEvidence(!result.error && result.status === 0 && !result.signal);
  return result.stdout;
}

function checkGithub(read, entry, number, base, head) {
  const { repository, repositoryId, ownerId, baseBranch } = entry;
  const get = suffix => json(read(`repos/${repository}${suffix}`));
  function matches(repo) {
    requireEvidence(id(repo?.id) && repoSlug(repo.full_name));
    return repo.id === repositoryId && repo.full_name === repository;
  }
  const remote = get('');
  requireEvidence(id(remote.owner?.id) && typeof remote.owner.type === 'string' && typeof remote.fork === 'boolean');
  if (!matches(remote)) return 'repository identity mismatch';
  if (remote.owner.id !== ownerId || remote.owner.type !== 'User' || remote.fork) return 'owner or fork mismatch';

  const pull = get(`/pulls/${number}`);
  requireEvidence(id(pull.number) && ['open', 'closed'].includes(pull.state)
    && branchName(pull.base?.ref) && githubSha(pull.head?.sha));
  if (pull.number !== Number(number) || pull.state !== 'open') return 'PR number or state mismatch';
  if (!matches(pull.base.repo) || !matches(pull.head.repo)) return 'PR repository mismatch';
  if (pull.head.sha !== head) return 'PR head mismatch';
  if (pull.base.ref !== baseBranch) return 'PR base mismatch';

  // The PR's base SHA can lag behind the branch. Verify the current ref directly.
  const tip = get(`/git/ref/heads/${baseBranch}`);
  requireEvidence(typeof tip.ref === 'string' && tip.object?.type === 'commit' && githubSha(tip.object.sha));
  if (tip.ref !== `refs/heads/${baseBranch}` || tip.object.sha !== base) return 'base branch tip mismatch';
}

function checkFiles({ repo, base, paths }, entry) {
  const pins = new Map(entry.protectedFiles.map(file => [file.path, file.sha256]));
  const patterns = [...entry.protectedGlobs, '.github/workflows/**'].map(compileGlob);
  const covered = path => patterns.some(matches => matches(path));
  if (paths.some(path => pins.has(path) || covered(path))) return 'protected path changed';

  function git(...args) {
    const result = runGit(repo, ...args);
    requireEvidence(result.status === 0 && !result.signal);
    return result.stdout;
  }
  const tree = decodeUtf8(git('ls-tree', '-rz', '--full-tree', base)).split('\0');
  requireEvidence(tree.pop() === '');
  const seen = new Set();
  for (const row of tree) {
    const [, mode, kind, oid, path] = /^([0-7]{6}) (blob|commit) ([a-f0-9]{40})\t(.+)$/s.exec(row);
    requireEvidence(!seen.has(path));
    seen.add(path);
    if (!pins.has(path)) {
      if (covered(path)) return 'unpinned base file';
      continue;
    }
    requireEvidence(kind === 'blob' && ['100644', '100755'].includes(mode));
    if (hash(git('cat-file', 'blob', oid)) !== pins.get(path)) return 'base file hash mismatch';
    pins.delete(path);
  }
  if (pins.size) return 'pinned file missing at base';
}

export function mergeEffect(context, { policyPath, readGithub = github, now = Date.now } = {}) {
  const { effect, repo, pr, base, head, scope, paths, comparisonError, wholeHistory } = context;
  const evidence = { effect };
  const result = (status, reason) => ({ status, evidence: { ...evidence, reason } });
  const held = { status: 'fail', evidence: { effect, reason: 'human consent required' } };
  if (effect === 'staging-or-higher') return held;
  if (effect !== 'below-staging' && effect !== 'live') {
    return { status: 'unknown', evidence: { reason: 'verify target and actual effects before merge' } };
  }
  const fallback = effect === 'live' ? held : { status: 'pass', evidence: { effect } };
  let check = 'policy';
  try {
    const data = readPolicy(policyPath ?? join(os.userInfo().homedir, '.config/axstack/standing-consent.json'));
    if (!data) return fallback;
    evidence.policySha256 = hash(data);
    const entries = grants(data);
    if (!entries.length) return fallback;
    check = 'PR identity';
    const target = githubPrUrl(pr?.url);
    requireEvidence(target);
    const name = `${target.repo.owner}/${target.repo.name}`.toLowerCase();
    const listed = entries.filter(e => e.repository.toLowerCase() === name);
    if (!listed.length) return fallback;
    requireEvidence(branchName(pr.baseRefName));
    const entry = listed.find(e => e.baseBranch === pr.baseRefName);
    if (!entry) return fallback;
    evidence.expiresAt = entry.expiresAt;
    if (effect === 'below-staging') return result('fail', 'listed live branch');

    check = 'expiry';
    const expired = () => parseIsoTimestampNs(entry.expiresAt) <= BigInt(now()) * 1_000_000n;
    if (expired()) return result('fail', 'standing consent expired');
    check = 'Git comparison';
    // A caller can supply two matching but partial path lists. Check the unique Git scope itself.
    requireEvidence(!comparisonError && githubSha(base) && githubSha(head) && scope?.digest
      && wholeHistory(repo) && isDeepStrictEqual(scope, packetScope(repo, base, head))
      && isDeepStrictEqual(scope.paths, paths));
    check = 'GitHub';
    const mismatch = checkGithub(readGithub, entry, target.pr, base, head);
    if (mismatch) return result('fail', mismatch);
    check = 'protected files';
    const drift = checkFiles(context, entry);
    if (drift) return result('fail', drift);
    check = 'expiry';
    if (expired()) return result('fail', 'standing consent expired');
    return result('pass', 'standing consent verified');
  } catch {
    return result('unknown', `unusable ${check} evidence`);
  }
}
