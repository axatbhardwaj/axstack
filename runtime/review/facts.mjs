#!/usr/bin/env node
// Adapted from Axstack 12.0.0, skills/axstack/scripts/pr-gate.js (MIT, see LICENSE).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { entrypointEvidence } from './entrypoint-evidence.mjs';
import { authorIsolation, HELP as isolationHelp } from './author-isolation.mjs';
import { asciiLower, baseCodeownersForPaths, isValidRequestedReviewerLogin } from './codeowners.mjs';
import { LANES, prLane, strictest } from './lane-vote.mjs';
import { decodeUtf8, githubPrUrl } from './strict-input.mjs';
import { labOf, REVIEWER_MODELS } from './labs.mjs';
import { packetScope } from './packet.mjs';
import { isBotReview, partitionHumanChangeRequests, reviewCommitOid, reviewLogin } from './review-supersession.mjs';
import { readReview as defaultReadReview } from './t3-review.mjs';
import { gitArgv, gitEnv, runGit } from './git-argv.mjs';
import { matchGlob } from './glob.mjs';
import { mergeEffect } from './standing-consent.mjs';
import {
  ABSENT_REASON, asciiFold, closedOnly, EXTERNAL_CI_PATHS, githubSha,
  MANAGED_INERT, MAX_WORKFLOW_BYTES, MAX_WORKFLOW_FILES, WORKFLOW_NAME,
} from '../monitor/lib/ci-absence.mjs';

export { matchGlob };

const authStops = ['**/*auth*', '**/*auth*/**'];
const policyPath = '.axstack/stops.json';
// Axstack's checks reach into every part of its own repository, so all of it is sensitive.
// The old marker was retired with the CLI. Keep it for earlier bases.
const ownChecks = ['skills/axstack/scripts/pr-gate.js', 'native/skills/axstack-act/SKILL.md'];
// A frozen backstop for every repository, which excludeStops cannot switch off for the lane. No list can name
// every migration or deploy, so the vote and the reviewer's lane decide the rest. Do not add paths.
const alwaysSensitive = [
  '**/migrations/**', '**/migration/**', '**/*migration*', '**/*migration*/**',
  '**/prod/**', '**/production/**', '**/*.prod.*', '**/deploy/prod*', '**/deploy/prod*/**',
  '**/.github/workflows/**', policyPath,
];
const builtinStops = [
  ...alwaysSensitive,
  ...authStops, '**/*secret*', '**/*secret*/**', '**/*.env', '**/*.env.*',
  '**/billing/**', '**/payment*/**', '**/wallet*/**', '**/swap*/**', '**/bridge*/**',
];

const fact = (status, evidence) => ({ status, evidence });
const noMetadata = () => fact('n/a', { reason: 'no --pr-file supplied' });
const list = value => value.split(',').map(item => item.trim()).filter(Boolean);
// Size limits that trigger the architectural step-back hold.
const MAX_COMMITS = 40;
const MAX_CHANGED_LINES = 1500;

function stopPaths(paths, stops, excludeStops, allowPolicyMerge) {
  const patterns = [...new Set([...builtinStops, ...stops])];
  const matches = [], excluded = [], blockedPaths = [];
  for (const path of paths) {
    const hasAuth = path.toLowerCase().split(/[-./_]/).some(word => word.includes('auth') && !/^author(?:s|ed|ship)?$/.test(word));
    const explicit = pattern => stops.includes(pattern) && matchGlob(pattern, path);
    const matched = patterns.filter(pattern => explicit(pattern) || (builtinStops.includes(pattern)
      && matchGlob(pattern, path.toLowerCase()) && (hasAuth || !authStops.includes(pattern))));
    if (!matched.length) continue;
    const policyEdit = path === policyPath;
    const exemptions = policyEdit ? [] : excludeStops.filter(pattern => matchGlob(pattern, path));
    const restricted = (policyEdit && !allowPolicyMerge) || matched.some(explicit);
    if (restricted) blockedPaths.push(path);
    if (exemptions.length && !restricted) excluded.push({ path, patterns: exemptions });
    else matches.push({ path, patterns: matched });
  }
  return fact(blockedPaths.length ? 'fail' : 'pass', { pathsChecked: paths.length, matches, excluded, blockedPaths });
}

function prBody({ body }, ready = false) {
  if (body === undefined) return ready ? fact('unknown', { reason: 'missing PR body' }) : fact('n/a', { reason: 'body omitted' });
  if (typeof body !== 'string') return fact('unknown', { reason: 'invalid PR body' });
  const lines = body.split('\n').length;
  if (ready && body.replace(/<!--[\s\S]*?(?:-->|$)/g, '').trim() === '') {
    return fact('fail', { lines, maxLines: 80, reason: 'PR body is empty' });
  }
  return fact(lines > 80 ? 'fail' : 'pass', { lines, maxLines: 80 });
}

function reviewers({ requestedReviewers, requestedTeams, requiredSides }, { repo, base, paths, comparisonError } = {}) {
  const count = value => value === undefined ? 0 : Array.isArray(value) ? value.length : null;
  const people = count(requestedReviewers), teams = count(requestedTeams);
  const maxReviewers = requiredSides === undefined ? 1 : requiredSides;
  const validSides = Number.isSafeInteger(maxReviewers) && maxReviewers >= 1;
  const evidence = {
    requestedReviewers: people, requestedTeams: teams, maxReviewers: validSides ? maxReviewers : null,
    matchedCodeowners: [], deliberateReviewers: [], codeownersFile: null,
  };
  if (teams > 0) return fact('fail', evidence);
  if (people === null || teams === null || !validSides) return fact('unknown', evidence);
  if (requestedReviewers === undefined && requestedTeams === undefined) return fact('n/a', { reason: 'review requests omitted' });

  const requests = [];
  for (const entry of requestedReviewers ?? []) {
    const login = entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? entry.login : entry;
    if (!isValidRequestedReviewerLogin(login)) {
      return fact('unknown', { ...evidence, reason: 'unreadable requested reviewer login' });
    }
    const isBot = login.endsWith('[bot]') || (typeof entry === 'object'
      && (entry.__typename === 'Bot' || entry.type === 'Bot' || entry.isBot === true));
    requests.push({ login, isBot });
  }
  if (new Set(requests.map(({ login }) => asciiLower(login))).size !== requests.length) {
    return fact('unknown', { ...evidence, reason: 'duplicate requested reviewer login' });
  }

  const co = !comparisonError && repo && base ? baseCodeownersForPaths(repo, base, Array.isArray(paths) ? paths : []) : null;
  if (co) evidence.codeownersFile = co.codeownersFile;
  if (co?.error) evidence.codeownersError = co.error;
  const error = comparisonError || co?.error;
  if (error) {
    // Missing ownership evidence matters only when a request needs an exemption.
    evidence.deliberateReviewers = requests.map(({ login }) => login);
    return requests.length > maxReviewers ? fact('unknown', { ...evidence, reason: error }) : fact('pass', evidence);
  }
  for (const { login, isBot } of requests) {
    if (!isBot && co?.owners.has(asciiLower(login))) evidence.matchedCodeowners.push(login);
    else evidence.deliberateReviewers.push(login);
  }
  return fact(evidence.deliberateReviewers.length > maxReviewers ? 'fail' : 'pass', evidence);
}

function mergeQueue({ mergeQueueEnabled, autoMergeEnabled, mergeQueueEntry }) {
  if (mergeQueueEnabled === undefined) return fact('n/a', { reason: 'mergeQueueEnabled omitted' });
  if (typeof mergeQueueEnabled !== 'boolean') return fact('unknown', { reason: 'invalid mergeQueueEnabled' });
  const deadlocked = mergeQueueEnabled && autoMergeEnabled === true && !mergeQueueEntry;
  return fact(deadlocked ? 'fail' : 'pass', {
    mergeQueueEnabled, mergeMethod: 'merge', deadlocked,
    forbiddenFlags: mergeQueueEnabled ? ['--delete-branch', '-d', '--match-head-commit'] : [],
  });
}

function scopeLock(paths, body) {
  if (body != null && typeof body !== 'string') return fact('unknown', { reason: 'invalid PR body' });
  const declarations = [];
  for (const [, comment] of (body ?? '').matchAll(/<!--([\s\S]*?)-->/g)) {
    const direct = /^\s*axstack-scope:\s*([\s\S]*)$/.exec(comment);
    if (direct) declarations.push(list(direct[1]));
    if (!/^\s*axstack-meta\b/.test(comment)) continue;
    const lines = comment.trim().slice('axstack-meta'.length).split(/\r?\n/);
    for (const [i, line] of lines.entries()) {
      const field = /^\s*scope:\s*(.*?)\s*$/.exec(line);
      if (!field) continue;
      const globs = list(field[1].replace(/^\[(.*)\]$/, '$1'));
      for (const next of lines.slice(i + 1)) {
        const item = /^\s*-\s+(.+?)\s*$/.exec(next);
        if (!item) break;
        globs.push(item[1]);
      }
      declarations.push(globs.map(glob => glob.replace(/^(["'])(.*)\1$/, '$2')));
    }
  }
  if (!declarations.length) return fact('n/a', { reason: 'no scope declared' });
  if (declarations.length > 1) return fact('unknown', { reason: 'multiple scope declarations' });
  const [scope] = declarations;
  const outOfScope = paths.filter(path => !scope.some(pattern => matchGlob(pattern, path)));
  return fact(outOfScope.length ? 'fail' : 'pass', { scope, outOfScope });
}

function headMatch(head, headRefOid) {
  if (!headRefOid) return fact('unknown', { head, reason: 'missing headRefOid' });
  return fact(head === headRefOid ? 'pass' : 'fail', { head, headRefOid });
}

const emptyList = value => Array.isArray(value) && value.length === 0;
const invalidAbsence = reason => ({ status: 'invalid', reason });

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [null, Object.prototype].includes(Object.getPrototypeOf(value))
    && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function workflowFileError(workflowFiles, revisions) {
  if (!exactKeys(workflowFiles, revisions)) return 'ciAbsent.workflowFiles does not match commits';
  const byName = new Map(), blobs = new Set();
  for (const sha of revisions) {
    const files = workflowFiles[sha];
    if (!Array.isArray(files) || files.length > MAX_WORKFLOW_FILES) return 'invalid ciAbsent workflow list';
    const seen = new Set();
    let previous = '';
    for (const file of files) {
      if (!exactKeys(file, ['name', 'blob']) || typeof file.name !== 'string'
        || !WORKFLOW_NAME.test(file.name) || !githubSha(file.blob)) return 'invalid ciAbsent workflow file';
      const folded = asciiFold(file.name);
      if (file.name <= previous || seen.has(folded)) return 'duplicate or unsorted ciAbsent workflow name';
      previous = file.name;
      seen.add(folded);
      // Different versions of a file could merge into a workflow neither tip contains.
      const prior = byName.get(folded);
      if (prior && (prior.name !== file.name || prior.blob !== file.blob)) return 'conflicting ciAbsent workflow versions';
      byName.set(folded, file);
      blobs.add(file.blob);
    }
  }
  return blobs.size > MAX_WORKFLOW_FILES ? 'too many distinct ciAbsent workflow blobs' : null;
}

function localTree(read, sha, sizes = false) {
  const output = read('ls-tree', '-z', ...(sizes ? ['-l'] : []), '--full-tree', sha);
  const listing = decodeUtf8(output);
  if (listing === '') return [];
  if (!listing?.endsWith('\0')) throw Error('incomplete local git tree');
  return listing.slice(0, -1).split('\0').map(row => {
    const entry = /^([0-7]{6}) (tree|blob|commit) ([0-9a-f]{40})(?: +(-|[0-9]+))?\t([^/\0]+)$/.exec(row);
    if (!entry || sizes !== (entry[4] !== undefined)) throw Error('malformed local git tree entry');
    const [, mode, type, sha, size, name] = entry;
    return { mode, type, sha, name, size: Number(size) };
  });
}

function localWorkflows(read, commit) {
  // Inspect each parent directly. A recursive pathspec can hide a symlink or case collision.
  let entries = localTree(read, commit);
  if (entries.some(entry => EXTERNAL_CI_PATHS.includes(asciiFold(entry.name)))) {
    throw Error('external CI configuration present at repository root');
  }
  for (const directory of ['.github', 'workflows']) {
    const matches = entries.filter(entry => asciiFold(entry.name) === directory);
    if (!matches.length) return [];
    const [entry] = matches;
    if (matches.length !== 1 || entry.name !== directory || entry.mode !== '040000' || entry.type !== 'tree') {
      const path = directory === '.github' ? directory : '.github/workflows';
      throw Error(`unexpected ${path} entry in local git tree`);
    }
    entries = localTree(read, entry.sha, directory === 'workflows');
  }
  if (entries.length > MAX_WORKFLOW_FILES) throw Error('too many local workflow files');
  return entries.map(({ mode, type, sha, name, size }) => {
    if (type !== 'blob' || !['100644', '100755'].includes(mode)) throw Error('unexpected local workflow entry');
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_WORKFLOW_BYTES) throw Error('invalid or oversized local workflow blob');
    return { name, blob: sha, size };
  }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

function verifyLocalTree(read, tree, expected, verified) {
  const files = localWorkflows(read, tree);
  if (files.length !== expected.length || files.some(({ name, blob }, i) =>
    name !== expected[i].name || blob !== expected[i].blob)) throw Error('local git workflow tree differs from ciAbsent');
  for (const { blob, size } of files) {
    if (verified.has(blob)) continue;
    const bytes = read('cat-file', 'blob', blob);
    if (bytes.length !== size) throw Error('local workflow blob size mismatch');
    const result = closedOnly(bytes);
    if (!result.inert) throw Error(`local workflow blob is not inert: ${result.reason}`);
    verified.add(blob);
  }
}

function verifyMergedTree(repo, { baseTip, head }, expected, verified) {
  const repoObjectsDir = git(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'objects').replace(/\n$/, '');
  if (!isAbsolute(repoObjectsDir) || /[\0\r\n]/.test(repoObjectsDir)) throw Error('cannot resolve local git object directory');
  // Use only the source objects. Local drivers, attributes and rename settings can hide conflicts.
  const temp = mkdtempSync(join(tmpdir(), 'axstack-merge-'));
  try {
    const objects = join(temp, 'objects');
    mkdirSync(join(objects, 'info'), { recursive: true });
    mkdirSync(join(temp, 'refs'));
    writeFileSync(join(temp, 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(temp, 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = true\n\tattributesFile = /dev/null\n');
    writeFileSync(join(objects, 'info', 'alternates'), repoObjectsDir + '\n');
    const env = {
      ...gitEnv(), HOME: temp, XDG_CONFIG_HOME: temp,
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
      GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_OBJECT_DIRECTORY: objects,
    };
    const read = (...args) => {
      const [command, ...argv] = gitArgv('--git-dir=' + temp, ...args);
      const result = spawnSync(command, argv, {
        cwd: temp, env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: Infinity,
      });
      if (result.error || result.signal || result.status !== 0) {
        if (args[0] === 'merge-base' || args[0] === 'merge-tree') throw Error('3-way merge of base and head failed or conflicted');
        throw Error('cannot read local merge tree');
      }
      return result.stdout;
    };
    // Rewriting a fast-forward tree can refresh the original loose object or pack's mtime.
    // Only a single merge base equal to one of the tips proves the other tip is the result.
    const bases = decodeUtf8(read('merge-base', '--all', baseTip, head));
    if (bases === baseTip + '\n') return verifyLocalTree(read, head, expected, verified);
    if (bases === head + '\n') return verifyLocalTree(read, baseTip, expected, verified);
    const tree = decodeUtf8(read('merge-tree', '--write-tree', '--no-messages', baseTip, head))?.split('\n', 1)[0];
    if (!githubSha(tree)) throw Error('3-way merge of base and head failed or conflicted');
    verifyLocalTree(read, tree, expected, verified);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function verifyLocalWorkflows(repo, { commits, workflowFiles }) {
  const { head, baseTip, defaultTip, merge } = commits;
  const read = (...args) => {
    const result = runGit(repo, ...args);
    if (result.status !== 0 || result.signal) throw Error('cannot read local git tree or workflow blob');
    return result.stdout;
  };
  const verified = new Set();
  let defaultTipVerified = false;
  for (const sha of new Set([head, baseTip, defaultTip])) {
    const type = runGit(repo, 'cat-file', '-t', sha);
    if (type.signal) throw Error('local commit lookup interrupted');
    if (type.status !== 0 || type.stdout.toString().trim() !== 'commit') {
      if (sha === head || sha === baseTip) throw Error('missing local commit object; fetch and rerun facts');
      // Only a genuinely absent default tip is optional. Do not ignore other Git errors.
      if (type.status !== 0) {
        const exists = runGit(repo, 'cat-file', '-e', sha);
        if (exists.status === 1 && !exists.signal && !exists.stderr.length) continue;
      }
      throw Error('cannot verify local default tip commit');
    }
    verifyLocalTree(read, sha, workflowFiles[sha], verified);
    if (sha === defaultTip) defaultTipVerified = true;
  }
  verifyMergedTree(repo, commits, workflowFiles[merge], verified);
  return defaultTipVerified;
}

function validateCiAbsent(pr, repo, base, head) {
  const { ciAbsent } = pr;
  if (ciAbsent === undefined || ciAbsent === null) return { status: 'none' };
  if (!exactKeys(ciAbsent, ['commits', 'managedWorkflows', 'workflowFiles'])) return invalidAbsence('malformed ciAbsent');
  const { commits, managedWorkflows, workflowFiles } = ciAbsent;
  const refs = ['baseTip', 'defaultTip', 'head', 'merge'];
  if (!exactKeys(commits, refs) || !refs.every(ref => githubSha(commits[ref]))) {
    return invalidAbsence('malformed ciAbsent.commits');
  }
  if (commits.head !== head || pr.headRefOid !== head) return invalidAbsence('ciAbsent head mismatch');
  if (commits.baseTip !== base || pr.baseTipOid !== base) return invalidAbsence('ciAbsent base tip mismatch');
  if (pr.truncated === true || pr.checksTruncated !== false || !emptyList(pr.checks)) {
    return invalidAbsence('ciAbsent requires a complete empty check list');
  }
  if (pr.ciRunsTruncated !== false || !emptyList(pr.ciRuns)) return invalidAbsence('ciAbsent requires a complete empty CI run list');
  const required = ['contexts', 'missing', 'optional'];
  if (!exactKeys(pr.ciRequired, required) || !required.every(key => emptyList(pr.ciRequired[key]))) {
    return invalidAbsence('ciAbsent requires complete empty ciRequired lists');
  }
  if (!githubPrUrl(pr.url)) return invalidAbsence('ciAbsent requires a verified GitHub PR URL');
  if (!Array.isArray(managedWorkflows) || managedWorkflows.length > MANAGED_INERT.length
    || !Array.from(managedWorkflows).every((path, i) => MANAGED_INERT.includes(path) && (!i || managedWorkflows[i - 1] < path))) {
    return invalidAbsence('invalid ciAbsent.managedWorkflows');
  }
  const revisions = [...new Set(refs.map(ref => commits[ref]))];
  const error = workflowFileError(workflowFiles, revisions);
  if (error) return invalidAbsence(error);
  if (typeof repo !== 'string' || !repo.trim()) return invalidAbsence('ciAbsent requires a local repository');
  try {
    const defaultTipVerified = verifyLocalWorkflows(repo, ciAbsent);
    return { status: 'valid', ciAbsent, defaultTipVerified };
  } catch (error) {
    return invalidAbsence(error.message);
  }
}

function checkRuns(pr, absence) {
  if (absence.status === 'invalid') return fact('unknown', { reason: absence.reason });
  if (absence.status === 'valid') return fact('n/a', {
    total: 0, successes: 0, blocking: [], pending: [], incomplete: [], reason: ABSENT_REASON,
    ciAbsent: absence.ciAbsent, defaultTipVerified: absence.defaultTipVerified,
  });
  if (pr.checksTruncated === true || pr.truncated === true || !Array.isArray(pr.checks)) return fact('unknown', { reason: 'incomplete check list' });
  const blocking = [], incomplete = [];
  let successes = 0;
  for (const check of pr.checks) {
    const status = check?.status?.toUpperCase?.();
    const conclusion = check?.conclusion?.toUpperCase?.();
    if (!status || (status === 'COMPLETED' && !conclusion)) incomplete.push(check?.name ?? null);
    else if (status !== 'COMPLETED' || !['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(conclusion)) blocking.push({ name: check?.name ?? null, status, conclusion });
    else if (conclusion === 'SUCCESS') successes++;
  }
  const evidence = { total: pr.checks.length, successes, blocking, incomplete };
  if (blocking.length) return fact('fail', evidence);
  if (incomplete.length) return fact('unknown', evidence);
  return fact(successes ? 'pass' : 'fail', evidence);
}

const positiveInt = value => Number.isSafeInteger(value) && value > 0;

// Match forge-collect's startTime. Reject dates that JavaScript would normalize.
function strictIsoMs(value) {
  if (typeof value !== 'string') return NaN;
  const iso = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!iso || iso[0] !== value) return NaN;
  const canonical = `${iso[1]}.${(iso[2] ?? '').padEnd(3, '0')}Z`;
  const date = new Date(canonical);
  return Number.isFinite(date.getTime()) && date.toISOString() === canonical ? date.getTime() : NaN;
}

function validCiRun(run) {
  const valid = run && typeof run.workflow === 'string' && run.workflow.trim() !== ''
    && (run.workflowId === undefined || positiveInt(run.workflowId)) && typeof run.event === 'string' && positiveInt(run.id) && positiveInt(run.attempt)
    && githubSha(run.headSha) && (run.testedBaseSha == null || githubSha(run.testedBaseSha));
  if (!valid || run.event !== 'pull_request_review') return valid;
  return typeof run.status === 'string' && run.status.trim() !== ''
    && (run.conclusion === null || (typeof run.conclusion === 'string' && run.conclusion.trim() !== ''))
    && Number.isFinite(strictIsoMs(run.createdAt))
    && (run.runStartedAt == null || Number.isFinite(strictIsoMs(run.runStartedAt)))
    && ['merge', 'none', 'conflict', 'unverified'].includes(run.checkoutMode)
    && typeof run.requiredJobsSucceeded === 'boolean'
    && typeof run.reportsRequired === 'boolean'
    && (run.checkoutMode === 'merge' ? githubSha(run.testedBaseSha) : run.testedBaseSha === null);
}

function validMergeCommit(mc) {
  return exactKeys(mc, ['committedDate', 'oid', 'parents', 'signedByGitHub']) && githubSha(mc.oid)
    && Array.isArray(mc.parents) && mc.parents.length === 2 && githubSha(mc.parents[0]) && githubSha(mc.parents[1])
    && Number.isFinite(strictIsoMs(mc.committedDate)) && typeof mc.signedByGitHub === 'boolean';
}

function verifyLocalMergeCommit(repo, mc, base, head) {
  if (typeof repo !== 'string' || !repo.trim()) return { ok: true, verified: false };
  try {
    const type = runGit(repo, 'cat-file', '-t', mc.oid);
    if (type.signal) return { ok: false, reason: 'local mergeCommit lookup interrupted' };
    if (type.status === 0) {
      if (decodeUtf8(type.stdout)?.trim() !== 'commit') return { ok: false, reason: 'local mergeCommit object is not a commit' };
      const parents = runGit(repo, 'rev-list', '--parents', '-n', '1', mc.oid);
      const time = runGit(repo, 'show', '-s', '--format=%ct', mc.oid);
      const seconds = decodeUtf8(time.stdout)?.trim();
      if (parents.status !== 0 || parents.signal || decodeUtf8(parents.stdout)?.trim() !== `${mc.oid} ${base} ${head}`
          || time.status !== 0 || time.signal || !/^\d+$/.test(seconds)
          || Number(seconds) !== Math.floor(strictIsoMs(mc.committedDate) / 1000)) {
        return { ok: false, reason: 'local mergeCommit disagrees with snapshot' };
      }
      return { ok: true, verified: true };
    }
    // A test merge can be absent locally. Only accept Git's clean missing-object result.
    const exists = runGit(repo, 'cat-file', '-e', mc.oid);
    if (exists.status === 1 && !exists.signal && !exists.stderr.length) return { ok: true, verified: false };
  } catch {
    // A failed Git invocation cannot prove absence.
  }
  return { ok: false, reason: 'cannot verify local mergeCommit' };
}

function reviewClocks(pr, repo, base, head) {
  const mc = pr.mergeCommit;
  if (!validMergeCommit(mc) || !mc.signedByGitHub || mc.parents[0] !== base || mc.parents[1] !== head) {
    return { reason: 'missing, unsigned, or stale test mergeCommit for pull_request_review CI run' };
  }
  const local = verifyLocalMergeCommit(repo, mc, base, head);
  if (!local.ok) return local;
  const activityMs = strictIsoMs(pr.baseTipUpdatedAt);
  if (!Number.isFinite(activityMs)) return { reason: 'missing or invalid baseTipUpdatedAt for pull_request_review CI run' };
  return { mergeMs: strictIsoMs(mc.committedDate), activityMs, mergeCommitVerified: local.verified };
}

const names = value => Array.isArray(value) && value.every(name => typeof name === 'string' && name.trim() !== '');

function ciFresh(pr, base, head, absence, repo) {
  if (absence.status === 'invalid') return fact('unknown', { reason: absence.reason });
  if (absence.status === 'valid') return fact('n/a', {
    baseTipOid: pr.baseTipOid, reason: ABSENT_REASON,
    ciAbsent: absence.ciAbsent, defaultTipVerified: absence.defaultTipVerified,
  });
  const { baseTipOid, ciRuns, ciRunsTruncated, ciRequired, truncated } = pr;
  if (ciRequired != null) {
    const { contexts, missing, optional } = ciRequired;
    if (![contexts, missing, optional].every(names)) return fact('unknown', { reason: 'malformed ciRequired' });
    if (missing.length) return fact('unknown', { missing, reason: 'required checks without a verified CI run for this head' });
  }
  if (truncated === true || ciRunsTruncated !== false || !Array.isArray(ciRuns)) {
    return fact('unknown', { reason: 'incomplete CI run list. Collect with forge-collect collect --ci-runs' });
  }
  if (!ciRuns.every(validCiRun)) return fact('unknown', { reason: 'malformed CI run' });
  if (new Set(ciRuns.map(run => run.id)).size !== ciRuns.length) return fact('unknown', { reason: 'duplicate CI run id' });
  if (!githubSha(baseTipOid)) return fact('unknown', { reason: 'missing or invalid baseTipOid' });
  if (baseTipOid !== base) {
    return fact('unknown', { baseTipOid, base, reason: 'resolved base differs from baseTipOid; fetch and rerun facts' });
  }

  const runs = ciRuns.filter(run => (run.event === 'pull_request' || run.event === 'pull_request_review') && run.headSha === head);
  if (!runs.length) return fact('unknown', { head, reason: 'no CI run for this head' });
  // Keep workflow IDs distinct from fallback names and count each event separately.
  const key = run => JSON.stringify([run.workflowId !== undefined ? 1 : 0, run.workflowId ?? run.workflow, run.event]);
  const latestIds = new Map();
  for (const run of runs) {
    const identity = key(run);
    latestIds.set(identity, Math.max(run.id, latestIds.get(identity) ?? 0));
  }
  const latest = runs.filter(run => latestIds.get(key(run)) === run.id);
  const hasPullRequest = runs.some(run => run.event === 'pull_request');
  if (!hasPullRequest) {
    const hasRequiredReview = ciRequired != null && ciRequired.contexts.length > 0
      && latest.some(run => run.event === 'pull_request_review' && run.reportsRequired === true);
    if (!hasRequiredReview) {
      return fact('unknown', { head, reason: 'no pull_request CI run or required pull_request_review CI run for this head' });
    }
  }
  const latestRuns = [], unknownRuns = [], failedReviewRuns = [], staleRuns = [];
  let clocks;
  for (const run of latest) {
    const { workflow, id, attempt, testedBaseSha, event } = run;
    const summary = { workflow, id, attempt, testedBaseSha, ...(event === 'pull_request_review' && { event }) };
    latestRuns.push(summary);
    if (event === 'pull_request') {
      if (testedBaseSha == null) unknownRuns.push({ ...summary, reason: 'missing testedBaseSha for latest CI run' });
      else if (testedBaseSha !== baseTipOid) staleRuns.push(summary);
      continue;
    }

    const createdMs = strictIsoMs(run.createdAt);
    if (run.status !== 'completed') {
      unknownRuns.push({ ...summary, reason: 'pull_request_review CI run is not completed' });
    } else if (run.runStartedAt != null && strictIsoMs(run.runStartedAt) < createdMs) {
      unknownRuns.push({ ...summary, reason: 'pull_request_review runStartedAt predates createdAt' });
    } else if (run.checkoutMode === 'conflict' || run.checkoutMode === 'unverified') {
      unknownRuns.push({ ...summary, reason: 'unverified or conflicting checkout in pull_request_review CI run' });
    } else if (run.conclusion !== 'success' || !run.requiredJobsSucceeded) {
      failedReviewRuns.push({ ...summary, reason: 'pull_request_review CI run or required job did not succeed' });
    } else if (run.checkoutMode === 'merge') {
      if (testedBaseSha !== baseTipOid) staleRuns.push(summary);
    } else if (run.checkoutMode === 'none') {
      // Check the shared snapshot once, but compare each workflow's original event time.
      clocks ??= reviewClocks(pr, repo, base, head);
      if (clocks.reason) unknownRuns.push({ ...summary, reason: clocks.reason });
      else if (createdMs <= clocks.mergeMs || createdMs <= clocks.activityMs) {
        staleRuns.push({ ...summary, createdAt: run.createdAt,
          mergeCommitDate: pr.mergeCommit.committedDate, baseTipUpdatedAt: pr.baseTipUpdatedAt });
      }
    }
  }
  if (unknownRuns.length) return fact('unknown', { baseTipOid, latestRuns, unknownRuns, reason: unknownRuns[0].reason });
  if (failedReviewRuns.length) return fact('fail', { baseTipOid, failedReviewRuns,
    ...(staleRuns.length && { staleRuns }), reason: failedReviewRuns[0].reason });
  if (staleRuns.length) return fact('fail', { baseTipOid, staleRuns,
    // Retarget a stalled merge ref, because even a clean PR can retain an outdated first parent.
    hint: "wait until the PR's merge_commit_sha has the current base tip as first parent"
      + " (if it does not within a few minutes, retarget the base away and back), then re-trigger CI"
      + " (close/reopen for pull_request, or submit a fresh review for pull_request_review);"
      + " a re-run reuses the old event's merge commit and created_at" });
  return fact('pass', { baseTipOid, latestRuns, ...(ciRequired && { optionalWorkflows: ciRequired.optional }),
    ...(clocks && { mergeCommitVerified: clocks.mergeCommitVerified }) });
}

function latestBotReview(entries, author) {
  // Include the request itself so only a strictly later review can supersede it.
  const reviews = entries.filter(next => isBotReview(next) && reviewLogin(next) === author);
  const submitted = entry => entry.submittedAt ?? entry.submitted_at;
  if (reviews.every(entry => submitted(entry) == null)) return reviews.at(-1);
  let latest, latestTime = -Infinity;
  for (const review of reviews) {
    const time = Date.parse(submitted(review));
    if (!Number.isFinite(time)) return;
    if (time === latestTime) latest = undefined;
    if (time > latestTime) {
      latest = review;
      latestTime = time;
    }
  }
  return latest;
}

function cleanReview(entry) {
  if (!['COMMENTED', 'APPROVED'].includes(entry?.state)) return false;
  const counts = [entry.findings, entry.blockers].filter(value => value !== undefined);
  return counts.length > 0 && counts.every(value => value === 0 || (Array.isArray(value) && !value.length));
}

function changeRequests(entries, head, atHead) {
  const { active, superseded } = partitionHumanChangeRequests(entries, head);
  const humanChangesRequested = active.map(({ id, author, commit }) => ({ id, author, commit }));
  const humanChangesRequestedSuperseded = superseded.map(({ id, author, commit, supersededBy }) =>
    ({ id, author, commit, supersededBy }));
  const botChangesRequestedCurrent = [], botChangesRequestedStale = [];
  for (const entry of entries) {
    if (entry?.state !== 'CHANGES_REQUESTED' || !isBotReview(entry)) continue;
    const author = reviewLogin(entry);
    const commit = reviewCommitOid(entry);
    const request = { id: entry.id, author, commit };
    const old = typeof commit === 'string' && /^[a-f\d]{7,64}$/i.test(commit) && !atHead(commit);
    const latest = old && author && latestBotReview(entries, author);
    const superseded = cleanReview(latest) && atHead(reviewCommitOid(latest));
    (superseded ? botChangesRequestedStale : botChangesRequestedCurrent).push(request);
  }
  const staleBotDismissable = botChangesRequestedStale.length > 0;
  return { humanChangesRequested, humanChangesRequestedSuperseded, botChangesRequestedCurrent, botChangesRequestedStale,
    staleBotDismissable, dismissRequiresComment: staleBotDismissable };
}

const REVIEW_STATES = Object.freeze(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING']);

function feedback(pr, head) {
  if ([pr.reviewsTruncated, pr.commentsTruncated, pr.truncated].some(flag => flag !== undefined && flag !== false)) {
    return fact('unknown', { reason: 'incomplete review or comment list' });
  }
  const { unresolvedThreads } = pr;
  const atHead = sha => typeof sha === 'string' && sha.length >= 7 && head.startsWith(sha.toLowerCase());
  const savedReviews = pr.reviews === undefined ? [] : pr.reviews;
  if (!Array.isArray(savedReviews)) return fact('unknown', { reason: 'invalid review list' });
  if ([...savedReviews].some(entry => entry === null || typeof entry !== 'object' || Array.isArray(entry) || !REVIEW_STATES.includes(entry.state))) {
    return fact('unknown', { reason: 'malformed review entry' });
  }
  const requests = changeRequests(savedReviews, head, atHead);
  const requestEvidence = { head, unresolvedThreads, ...requests };
  if (requests.humanChangesRequested.length > 0 || requests.botChangesRequestedCurrent.length > 0
    || requests.botChangesRequestedStale.length > 0) return fact('fail', requestEvidence);
  if (!Number.isSafeInteger(unresolvedThreads) || unresolvedThreads < 0) return fact('unknown', { reason: 'invalid unresolvedThreads' });
  if (unresolvedThreads > 0) return fact('fail', requestEvidence);
  return fact('pass', requestEvidence);
}

const attempt = check => {
  try {
    return check();
  } catch (error) {
    return fact('unknown', { reason: `evidence cannot be checked: ${error.message}` });
  }
};

const labName = value => {
  try {
    return labOf(value);
  } catch {
    return null;
  }
};

function outsideReviewTerm({ repo, base, head, scope, pr, evidence, laneTerm, raisedBy, waiver, readReview }) {
  if (!pr) return fact('unknown', { reason: 'missing --pr-file' });
  if (!scope?.digest) return fact('unknown', { reason: 'no unique review scope', bases: scope?.bases });
  const { baseRefOid } = pr;
  if (typeof baseRefOid !== 'string' || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(baseRefOid)) {
    return fact('unknown', { reason: 'missing or invalid baseRefOid' });
  }
  if (baseRefOid.toLowerCase() !== base) return fact('fail', { reason: 'forge base mismatch', baseRefOid, base });
  const rawAuthors = pr.authorLabs;
  if (rawAuthors === undefined || (Array.isArray(rawAuthors) && rawAuthors.length === 0)) {
    return fact('unknown', { reason: 'missing author labs' });
  }
  if (!Array.isArray(rawAuthors) || !rawAuthors.every(lab => typeof lab === 'string' && lab.trim())) {
    return fact('unknown', { reason: 'invalid authorLabs' });
  }
  const authorLabs = [];
  const errors = [];
  for (const raw of rawAuthors) {
    const resolved = labName(raw.trim().toLowerCase());
    if (!resolved) errors.push(`invalid lab ${raw}`);
    else if (!authorLabs.includes(resolved)) authorLabs.push(resolved);
  }
  const threadIds = evidence?.reviews;
  if (threadIds === undefined) return fact('unknown', { reason: 'missing reviews in --evidence' });
  if (!Array.isArray(threadIds) || ![1, 2].includes(threadIds.length)) {
    return fact('fail', { errors: ['expected one or two review thread IDs'] });
  }
  const ids = [...threadIds];
  if (ids.length === 2 && ids[0] === ids[1]) errors.push('reviews need distinct threads');

  const unknowns = [];
  const results = [];
  for (const id of ids) {
    const review = readReview(id);
    if (review.status === 'unknown') {
      unknowns.push(`${String(id)}: ${review.reason}`);
      results.push(review);
      continue;
    }
    if (review.status === 'fail') {
      errors.push(`${String(id)}: ${review.reason}`);
      results.push(review);
      continue;
    }
    const itemErrors = [];
    let patchEquivalent = false;
    if (review.head !== head) itemErrors.push('head mismatch');
    const reviewed = review.base !== base && review.head === head && reviewedPatch(repo, scope, review.base);
    if (reviewed?.identical && reviewed.digest === review.digest) patchEquivalent = true;
    if (review.base !== base && !patchEquivalent) itemErrors.push('base mismatch');
    if (review.digest !== scope.digest && !patchEquivalent) itemErrors.push('digest mismatch');
    if (authorLabs.includes(review.lab)) itemErrors.push(`${review.lab} is an author lab`);
    for (const err of itemErrors) errors.push(`${review.lab}: ${err}`);
    results.push({ ...review, ...(patchEquivalent && { patchEquivalent }), ...(itemErrors.length && { status: 'fail', reason: itemErrors.join('; ') }) });
  }

  const labs = results.map(r => r.lab).filter(Boolean);
  if (ids.length === 2 && labs.length === 2 && labs[0] === labs[1]) errors.push('reviews need distinct labs');
  if (ids.length === 2 && results[0]?.latestRunId && results[1]?.latestRunId && results[0].latestRunId === results[1].latestRunId) {
    errors.push('reviews need distinct runs');
  }
  if (ids.length === 2 && results[0]?.digest && results[1]?.digest && results[0].digest !== results[1].digest) {
    errors.push('reviews need the same digest');
  }

  const reviewLanes = results.map(r => r.lane).filter(l => LANES.includes(l));
  let lane;
  if (laneTerm.status === 'pass') {
    lane = strictest([laneTerm.evidence.lane, ...reviewLanes]);
  } else if (raisedBy.length > 0 || reviewLanes.includes('sensitive')) {
    lane = 'sensitive';
  }
  if (lane === 'sensitive' && ids.length < 2 && !waiver) errors.push('sensitive work needs two outside reviews');
  if (waiver && !githubPrUrl(pr.url)) errors.push('a waiver needs the verified PR url');

  const output = {
    base,
    head,
    digest: scope.digest,
    authorLabs,
    ...(lane && { lane }),
    ...(waiver && { waiver }),
    reviews: results,
    ...(errors.length && { errors }),
    ...(unknowns.length && { unknowns }),
  };
  if (errors.length) return fact('fail', output);
  if (unknowns.length) return fact('unknown', { ...output, reason: unknowns.join('; ') });
  if (laneTerm.status !== 'pass') return fact('unknown', { ...output, reason: 'needs a passing lane term' });
  return fact('pass', output);
}

/** Evaluate one resolved Git comparison and its optional saved PR metadata. */
export function evaluatePrGate({ paths, base, head, repo, scope, evidence, pr = null, stops = [], excludeStops = [], security = false,
  allowPolicyMerge = false, effect = undefined, comparisonError = '', hygiene = null, ready = false, waiver = null,
  readReview = defaultReadReview, consent }) {
  const absence = pr ? validateCiAbsent(pr, repo, base, head) : { status: 'none' };
  let own;
  try {
    own = repo && base && git(repo, 'ls-tree', '--name-only', base, '--', ...ownChecks);
  } catch (error) {
    // A missing local base must still report both invalid absence terms.
    if (absence.status !== 'invalid') throw error;
    comparisonError ||= error.message;
  }
  const unknownPaths = comparisonError ? fact('unknown', { reason: comparisonError }) : null;
  const ambiguous = scope && !scope.digest ? fact('unknown', { reason: 'no unique merge-base', bases: scope.bases }) : null;
  const stopped = unknownPaths ?? stopPaths(paths, stops, excludeStops, allowPolicyMerge === true);
  const local = !pr && !evidence && !ready ? fact('n/a', { reason: 'no --pr-file or --evidence supplied' }) : null;
  const always = unknownPaths ? [] : paths.filter(path => alwaysSensitive.some(pattern => matchGlob(pattern, path.toLowerCase())));
  const planned = Array.isArray(evidence?.ticket?.proof) ? evidence.ticket.proof.flatMap(entry => entry?.kinds ?? []) : [];
  const raisedBy = [...(own ? ["Axstack's own repository"] : []), ...(planned.includes('migration') ? ['planned migration'] : []), ...new Set([...always, ...(stopped.evidence.matches ?? []).map(({ path }) => path)]),
    ...(['staging-or-higher', 'live'].includes(effect) ? [`effect ${effect}`] : []), ...(security ? ['--security'] : [])];
  const lane = local ?? ambiguous ?? unknownPaths ?? prLane({ ticket: evidence?.ticket, laneVote: evidence?.laneVote, paths, raisedBy, requireProof: true });
  const outside = local ?? attempt(() => outsideReviewTerm({ repo, base, head, scope, pr, evidence, laneTerm: lane, raisedBy, waiver, readReview }));
  const terms = {
    'stop-paths': stopped,
    effect: pr || effect !== undefined
      ? mergeEffect({ effect, pr, repo, base, head, scope, paths, comparisonError, wholeHistory }, consent) : noMetadata(),
    'commit-hygiene': unknownPaths ?? hygiene ?? fact('unknown', { reason: 'missing commit history' }),
    'pr-body': pr ? prBody(pr, ready) : noMetadata(),
    reviewers: pr ? reviewers(pr, { repo, base, paths, comparisonError }) : noMetadata(),
    'merge-queue': pr ? mergeQueue(pr) : noMetadata(),
    'scope-lock': pr ? (unknownPaths ?? scopeLock(paths, pr.body)) : noMetadata(),
    'head-match': pr ? headMatch(head, pr.headRefOid) : noMetadata(),
    checks: pr ? checkRuns(pr, absence) : noMetadata(),
    'ci-fresh': pr ? ciFresh(pr, base, head, absence, repo) : noMetadata(),
    'outside-review': outside,
    'entrypoint-evidence': local ?? ambiguous ?? unknownPaths ?? entrypointEvidence(repo, head, paths, evidence?.entrypoints),
    'author-isolation': local ?? authorIsolation({ repo, roster: evidence?.isolation }),
    lane,
    feedback: pr ? feedback(pr, head) : noMetadata(),
  };
  const summary = { pass: 0, fail: 0, unknown: 0, na: 0 };
  for (const { status } of Object.values(terms)) summary[status === 'n/a' ? 'na' : status]++;
  const held = summary.fail || summary.unknown || (ready && terms['outside-review'].status !== 'pass');
  return { terms, summary, ready: !ready ? 'not-checked' : held ? 'hold' : 'pass' };
}

const help = `Usage: node facts.mjs --repo <path> --base <ref> --head <ref>
       [--pr-file <json>] [--evidence FILE] [--effect <value>] [--stops <file>] [--security]
       [--allow-large] [--ready] [--waiver LINK] [--json]
--repo, --base, --head  Compare the merge-base to the resolved head in this checkout.
--pr-file  Read saved scope, head, checks, reviews, body, reviewer requests and merge queue metadata.
           A human CHANGES_REQUESTED review is superseded only when complete history shows the same
           non-bot reviewer later approved the exact 40-character head SHA. That APPROVED review must
           be strictly later than all their other APPROVED and CHANGES_REQUESTED reviews. Each needs
           a valid ISO-8601 timestamp with a time zone (submittedAt or submitted_at), with no ties.
           Each decisive review requires an explicit User actor type. Missing or conflicting
           author types, or a bot identity anywhere in that login's history, keep the request active.
           humanChangesRequestedSuperseded retains all superseded requests and their approvals.
           Active human requests, current and stale bot requests, and unresolved threads still block.
           Bot reviews use submittedAt or submitted_at, or oldest-first input without timestamps.
           Supply commit.oid or commit_id and explicit findings/blockers counts or lists
           to identify clean bot follow-ups.
--evidence Read driver JSON {entrypoints: [{subsystem, paths: [changed paths],
           entrypoint: {path, line}, tests: [{path, start, end}], command, result: {head, exitCode}}]}.
           Use positive 1-based inclusive lines in head files and a zero exit at that full SHA.
           Cover deletions and both rename sides. Exempt test/, tests/, __tests__/ at any depth
           and code filenames *.test.X, *.spec.X, *_test.X, test_*.X from changed path accounting,
           where X is js, mjs, cjs, jsx, ts, mts, cts, tsx, py, rb, go, rs, java, kt, swift, php,
           ex, exs, cs, dart, scala or lua (api.spec.yaml still needs proof).
           Reviewers verify the real call chain, because this checks completeness only.
           ticket and laneVote ({summary, votes}): copy both from the approved ticket map. Ticket
           paths must cover all packet paths. The lane is the strictest of the votes, sensitive
           files, --security, a staging or live --effect and what the reviewers wrote. Nothing lowers it.
           reviews: one or two T3 thread IDs of completed outside reviewer subagent runs on this host.
           Dispatch chooses among three reviewer models; four count (${REVIEWER_MODELS.join(', ')}),
           because Fable holds Claude's judge seat and a driver can pick it by hand.
           Fast needs one; normal prefers two and accepts one when the second cannot run; sensitive needs two (or --waiver).
           Either snapshot enables the snapshot terms. Missing proof holds.
${isolationHelp.replace(/^/gm, '           ')}
--ready    Require outside-review and all supplied terms to pass before marking a PR Ready or merging.
           Requires a nonblank PR body (missing is unknown; empty, blank or HTML-comment-only fails).
           Prints ready: pass, hold or not-checked (without the flag). Missing evidence holds.
--waiver   Link to Axat's own T3 message (t3-thread://...) that accepts one review for this sensitive PR.
           It needs the PR url in the snapshot and clears nothing else.
--stops    Read {"stops":[...],"excludeStops":[...]} (default: .axstack/stops.json in the resolved base commit).
           Exclusions apply only to built-ins other than the policy file. Explicit stops always win.
           Migrations, production and workflows still make the lane sensitive, in any letter case, and so does
           every change to Axstack's own repository. Paths cannot reveal every migration or deploy. The lane
           vote and the reviewer's lane cover those.
           Policy edits require enhanced review. Only the resolved base policy can opt in to agent
           merges with "allowPolicyMerge": true. With --stops, the policy-file hold stays in force.
--effect   Trusted driver assessment: below-staging | staging-or-higher | live | unknown.
           With --pr-file, missing or unknown holds. Include releases on any branch under live.
           Staging-or-higher always needs human consent. A live grant can clear only the effect term.
           A listed branch cannot use below-staging, even after expiry. Invalid policy holds both.
           Without --pr-file, a usable policy leaves below-staging passing and live requiring
           human consent. With --pr-file and a nonempty policy, a missing or invalid PR URL
           makes both effects unknown because the repository cannot be identified.
           Supply url and baseRefName from the verified PR snapshot. Keep policy and evidence private.

--security Raise the lane to sensitive, requiring two outside reviews unless waived.
--allow-large  Disclose but waive the ${MAX_COMMITS} non-merge commit and ${MAX_CHANGED_LINES} non-lockfile line limits.
           Single-file and Conventional Commit checks still apply to every non-merge commit.
--json     Emit compact JSON (default: indented JSON).
--help     Show this help.

Standing consent for personal deployments
  Verify the repository and every destination are personal before granting consent. Use only
  ~/.config/axstack/standing-consent.json in the OS account home (independent of $HOME).
  Require a regular file owned by the account, mode 0600, at most 1 MiB, no symlinks,
  and a directory without group or other write access. No CLI or environment overrides.
  Use exactly these fields, one grant per repository and base branch, positive numeric IDs,
  a future ISO timestamp with time zone and a source note of up to 256 characters.
  Example with fictional values
{
  "version": 1,
  "entries": [{
    "repository": "example-owner/example-site",
    "repositoryId": 123,
    "ownerId": 456,
    "baseBranch": "main",
    "effect": "live",
    "expiresAt": "2032-03-01T00:00:00Z",
    "source": "Owner approved personal site deployment",
    "protectedGlobs": ["scripts/**"],
    "protectedFiles": [{
      "path": "scripts/build",
      "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }]
  }]
}
  Both lists must be nonempty and unique. Pin raw base file bytes with lowercase SHA-256.
  Paths use ASCII letters, digits, dot, underscore and hyphen in slash-separated components.
  No absolute paths, empty components, single-dot components or double dots. Globs also allow
  * within a component and ** as a whole component. Always protect .github/workflows/**.
  Pin every matching base file. Additional exact pins are allowed. A change to either set holds.
  This prevents mistakes and stops a PR from authorizing itself. It cannot stop an agent
  with the same OS account or detect changes to a GitHub secret or mutable external dependency.

Collect complete, current, paginated evidence. Include these fields in a JSON object.

- url from verified forge reads, headRefOid, baseRefOid, body, requestedReviewers, requestedTeams. Check team
  and individual requests against authority. Never re-request on each push.
- Optional requiredSides sets maxReviewers, the deliberate reviewer limit (positive safe integer, default 1).
  Individual @username owners matching changed paths count separately as matchedCodeowners and use no slots.
  Managed user logins may contain underscores. Bot objects and logins ending in [bot] always use a slot.
  Only the resolved <base> commit supplies owners (.github/CODEOWNERS > CODEOWNERS > docs/CODEOWNERS).
  Head and working-tree edits are ignored. Any requestedTeams entry fails. Unreadable or duplicate logins
  and unreadable or ambiguous CODEOWNERS needed for an exemption return unknown.
- checks with name, status and conclusion, and unresolvedThreads as a
  count. Preserve truncation flags, because partial data cannot prove green.
- baseTipOid is the current base branch tip from GraphQL
  repository.ref(qualifiedName: "refs/heads/<baseRefName>").target.oid.
  PR baseRefOid and REST run pull_requests[].base.sha reflect the PR's last
  event. A run's pull_requests[] reflects current PR state and can change.
- ciRuns lists required CI workflow runs as {workflow, workflowId?, event, id,
  attempt, headSha, testedBaseSha}. Each workflow name must contain non-whitespace.
  workflowId is GitHub's numeric id and tells apart workflows that share a name.
  Read the run's own head and the first parent of
  the checked-out merge commit (the base in the checkout log's "Merge <head>
  into <base>"). Set ciRunsTruncated to false only for a complete list,
  because ci-fresh is unknown if that flag is missing or any other value
  or if top-level truncated is true.
  ci-fresh checks the highest run id per workflow and event at this exact
  head. Re-runs keep the id and createdAt. pull_request requires a merge
  checkout at baseTipOid. pull_request_review requires status completed,
  conclusion success, requiredJobsSucceeded true and a boolean reportsRequired.
  Without pull_request CI, ciRequired.contexts must be nonempty and a latest
  pull_request_review run must report a required check (reportsRequired true).
  If supplied, runStartedAt must be at or after createdAt.
  checkoutMode must prove a merge at baseTipOid or no checkout (none).
  For none, createdAt must be strictly later than both
  baseTipUpdatedAt (GitHub activity) and mergeCommit.committedDate. The merge
  must be signed by GitHub with parents [baseTipOid, head]. Local Git checks
  its parents and time when available. After a base change, wait for GitHub
  to recompute potentialMergeCommit before submitting a fresh review.
  Fork runs with empty pull_requests[] stay unknown. These clocks cannot
  prove github.event.pull_request.base.sha was current if a workflow reads
  that payload instead of querying $BASE_REF.
- ciRequired from forge-collect names the required checks, those missing a
  verified run and the optional workflows left out of ciRuns. A missing
  check makes ci-fresh unknown. Null or omitted means every run counts.
- ciAbsent from forge-collect collect --ci-runs makes checks and ci-fresh
  n/a only with verified evidence of no applicable workflows, checks, runs
  or required checks. Local Git rechecks workflow trees and triggers at
  the head, base and available default tip. Both terms report
  defaultTipVerified as false if the distinct default tip is absent locally.
  A local 3-way merge must succeed and match the workflow list for
  commits.merge. Known external CI configurations at any root invalidate
  the proof. GitHub's read-only API cannot rule out unlisted or unconfigured
  external CI providers without reported checks. Invalid claims make both
  terms unknown. Omit ciAbsent or set it to null for normal CI checks.
- authorLabs from all actual writers, integrators who edited and repairers.
  Include reviews with real review states for the feedback term. For
  bot classification retain author identity and type, commit SHA, submission
  time and explicit finding or blocker counts. Mark incomplete reads unknown.
- mergeQueueEnabled, autoMergeEnabled and mergeQueueEntry from current
  repository rules and the PR. Missing queue visibility blocks enqueue.

Outside approvals are read directly from T3 via \`t3 thread show ID --messages 1000 --json\`.
Paste requestLine from \`node packet.mjs\` exactly once into each reviewer's prompt (a second line
starting with \`Axstack-Review: base=\`, indented too, holds the review; a line that quotes it after
other characters does not), and have the reviewer start its final message with the matching
replyLine (and start any later message with it too if anything wakes the reviewer afterwards). An
earlier base qualifies at the same head only with whole git history when the new base contains it,
with its own verified digest, identical raw changes from both merge-bases, and one shared digest
across both reviews.

See node packet.mjs --help for the review packet and prompt lines.
Read-only Git via git-argv.mjs, read-only T3 via t3 thread show, optional JSON inputs and local policy.
Only a matching unexpired live grant triggers read-only gh api calls to github.com to check
repository ownership, the open PR, its head and base, and the current base branch tip.
Writes nothing and retains no state.
Run from a trusted cwd when inspecting another checkout.
Facts describe the supplied snapshots and checks at evaluation time. No merge or grant of authority.
Exit 0: every term is pass or n/a. Exit 1: invalid arguments, Git or input error.
Exit 2: hold or incomplete (one or more fail or unknown terms).`;

function options(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (key === '--json' || key === '--security' || key === '--allow-large' || key === '--ready') args[key] = true;
    else if (['--repo', '--base', '--head', '--pr-file', '--evidence', '--stops', '--effect', '--waiver'].includes(key)) {
      const value = argv[++i];
      if (!value || value.startsWith('-')) throw Error(`missing value for ${key}`);
      args[key] = value;
    } else throw Error(`unexpected argument: ${key}`);
  }
  for (const key of ['--repo', '--base', '--head']) if (!args[key]) throw Error(`missing ${key}`);
  if (args['--effect'] && !['below-staging', 'staging-or-higher', 'live', 'unknown'].includes(args['--effect'])) {
    throw Error('invalid --effect');
  }
  if (args['--waiver'] && !/^t3-thread:\/\/v2\/[\w-]+\/[\w:%.-]+$/.test(args['--waiver'])) throw Error('--waiver must be a t3-thread link');
  return args;
}

function git(repo, ...args) {
  const result = runGit(repo, ...args);
  if (result.status !== 0 || result.signal) throw Error(`git ${args[0]} failed: ${result.stderr.toString().trim()}`);
  return new TextDecoder('utf-8', { fatal: true }).decode(result.stdout);
}

const statFlags = ['--numstat', '-z', '-M', '--no-relative', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none'];
const lockfiles = ['bun.lock', 'bun.lockb', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'];
const lockfile = path => lockfiles.includes(path.split('/').at(-1));
const conventional = /^(feat|fix|chore|docs|test|refactor|perf|ci|build|style|revert)(\([^)]+\))?!?: .+/;

// Git log prefixes each group of numstat rows with a NUL-delimited SHA and message.
function* stats(output, history = false) {
  const records = output.split('\0');
  if (records.pop() !== '') throw Error('incomplete Git numstat output');
  let i = 0;
  while (i < records.length) {
    const row = records[i++];
    const counts = /^\n?(\d+|-)\t(\d+|-)\t/.exec(row);
    if (!counts) {
      if (!history || !/^[a-f\d]{40,64}$/.test(row) || i === records.length) throw Error('invalid Git numstat output');
      yield { sha: row, message: records[i++] };
      continue;
    }
    // A rename counts as one file but both endpoints need policy checks.
    const path = row.slice(counts[0].length);
    const paths = path ? [path] : [records[i++], records[i++]];
    if (!paths.every(Boolean)) throw Error('incomplete Git rename');
    const lines = counts[1] === '-' ? 0 : Number(counts[1]) + Number(counts[2]);
    yield { paths, lines };
  }
}

function messageProblems(message) {
  const [subject, ...body] = message.split(/\r?\n/);
  const problems = [];
  if (!conventional.test(subject)) problems.push('non-conventional subject');
  if ([...subject].length > 72) problems.push('subject exceeds 72 characters');
  for (const [i, line] of body.entries()) {
    if ([...line].length > 72 && !/https?:\/\/\S+/i.test(line)) problems.push(`line ${i + 2} exceeds 72 characters`);
  }
  return problems;
}

function commitHygiene(repo, range, changedLines, allowLarge) {
  const history = git(repo, 'log', '--no-merges', '--no-show-signature', '--no-notes', '--format=%H%x00%B',
    ...statFlags, range, '--');
  const commits = [], invalidMessages = [], multiFileCommits = [], largeCommits = [];
  for (const record of stats(history, true)) {
    if (record.sha) {
      const problems = messageProblems(record.message);
      if (problems.length) invalidMessages.push({ sha: record.sha, problems });
      commits.push({ sha: record.sha, fileCount: 0, lines: 0 });
    } else {
      const commit = commits.at(-1);
      commit.fileCount++;
      commit.lines += record.lines;
    }
  }
  for (const { sha, fileCount, lines } of commits) {
    if (fileCount > 1) multiFileCommits.push({ sha, fileCount });
    if (lines > 200) largeCommits.push({ sha, changedLines: lines });
  }
  const commitCount = commits.length;
  const oversized = commitCount > MAX_COMMITS || changedLines > MAX_CHANGED_LINES;
  const failed = invalidMessages.length || multiFileCommits.length || (oversized && !allowLarge);
  return fact(failed ? 'fail' : 'pass', {
    commitCount, changedLines, invalidMessages, multiFileCommits, largeCommits, allowLarge,
    ...(oversized && { reason: 'architectural-step-back', maxCommits: MAX_COMMITS, maxChangedLines: MAX_CHANGED_LINES }),
  });
}

function compareHistory(repo, mergeBase, head, allowLarge) {
  const paths = new Set();
  let changedLines = 0;
  for (const file of stats(git(repo, 'diff', ...statFlags, mergeBase, head, '--'))) {
    for (const path of file.paths) paths.add(path);
    if (!file.paths.every(lockfile)) changedLines += file.lines;
  }
  const hygiene = commitHygiene(repo, `${mergeBase}..${head}`, changedLines, allowLarge);
  return { paths: [...paths].sort(), hygiene };
}

/** A shallow clone, a graft or a replaced commit can hide that part of the PR already landed. */
const wholeHistory = repo => git(repo, 'rev-parse', '--is-shallow-repository').trim() === 'false'
  && !existsSync(git(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'info/grafts').replace(/\n$/, ''))
  && git(repo, 'replace', '--list').trim() === '';

function reviewedPatch(repo, { base, head, mergeBase }, oldBase) {
  if (oldBase?.length !== head.length || !/^[a-f\d]+$/.test(oldBase)) return null;
  try {
    if (!wholeHistory(repo)) return null;
    if (git(repo, 'cat-file', '-t', oldBase).trim() !== 'commit') return null;
    // Only a base the new base contains (a merged parent) can carry its review forward.
    if (oldBase === base || runGit(repo, 'merge-base', '--is-ancestor', oldBase, base).status !== 0) return null;
    const reviewed = packetScope(repo, oldBase, head);
    if (!('digest' in reviewed)) return null;
    const raw = from => git(repo, 'diff', '--raw', '--no-abbrev', '-z', '--no-renames',
      '--no-relative', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', from, head, '--');
    const identical = reviewed.mergeBase === mergeBase || raw(reviewed.mergeBase) === raw(mergeBase);
    return { digest: reviewed.digest, identical };
  } catch {
    // Missing historical objects cannot establish patch equivalence.
    return null;
  }
}

function parseObject(bytes, file) {
  const value = JSON.parse(bytes);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error(`expected JSON object in ${file}`);
  return value;
}

function readObject(file) {
  const input = decodeUtf8(readFileSync(file));
  if (input === null) throw Error(`expected valid UTF-8 without BOM in ${file}`);
  return parseObject(input, file);
}

function baseStops(repo, base) {
  if (!git(repo, 'ls-tree', '-z', '--name-only', base, '--', policyPath)) return { stops: [] };
  const blob = `${base}:${policyPath}`;
  return parseObject(git(repo, 'show', blob), blob);
}

export function main(argv) {
  try {
    if (argv.join(' ') === '--help') {
      console.log(help);
      return 0;
    }
    const args = options(argv);
    const repo = git(args['--repo'], 'rev-parse', '--show-toplevel').replace(/\n$/, '');
    const resolve = ref => git(repo, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
    const base = resolve(args['--base']), head = resolve(args['--head']);
    const merge = runGit(repo, 'merge-base', base, head);
    const mergeBase = merge.status === 0 && !merge.signal ? merge.stdout.toString().trim() : null;
    const comparisonError = mergeBase ? '' : merge.stderr.toString().trim() || 'no common ancestor';
    const comparison = mergeBase ? compareHistory(repo, mergeBase, head, !!args['--allow-large']) : { paths: [] };
    const override = args['--stops'];
    const { stops, excludeStops = [], allowPolicyMerge } = override ? readObject(override) : baseStops(repo, base);
    for (const [name, patterns] of Object.entries({ stops, excludeStops })) {
      if (!Array.isArray(patterns) || !patterns.every(pattern => typeof pattern === 'string' && pattern.trim())) {
        throw Error(`${name} must be an array of non-empty glob strings`);
      }
    }
    const pr = args['--pr-file'] ? readObject(args['--pr-file']) : null;
    const evidence = args['--evidence'] ? readObject(args['--evidence']) : undefined;
    const scope = pr || evidence ? packetScope(repo, base, head) : undefined;
    const facts = evaluatePrGate({ ...comparison, repo, scope, evidence, base, head, stops, excludeStops, pr, comparisonError,
      allowPolicyMerge: !override && allowPolicyMerge,
      security: args['--security'], effect: args['--effect'],
      ready: args['--ready'], waiver: args['--waiver'] });
    console.log(JSON.stringify({ base, head, mergeBase, ...facts }, null, args['--json'] ? 0 : 2));
    return facts.summary.fail || facts.summary.unknown ? 2 : 0;
  } catch (error) {
    console.error(`pr-gate: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
