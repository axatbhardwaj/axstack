import { applyContext } from './context-apply.js';
import { profileText, projectFile } from './context-block.js';
import { FILES, GEMINI, PROFILE, contextFiles, requireSafe } from './context-files.js';
import { localHostname, parseHostCard, validHostname, withHosts } from './context-hosts.js';
import { frontMatter, indexedCore } from './context-modules.js';
import {
  LOCK, MANIFEST, PENDING, SOURCE, encode, encodeSource, isCommitSha, isSourcePath,
  listDirSafe, loadSource, loadState, sameFile, snapshot,
} from './context-state.js';
import { hashContent } from './manifest.js';
import { boundRepo, defaultRun, verifyBound } from './repo-binding.js';

const RUNTIMES = ['claude', 'codex', 'opencode', 'antigravity'];
const REVISION = /^(?:main|[0-9a-f]{7,40})$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function readLocalSources(files) {
  const rootStat = files.inspect(PROFILE);
  if (!rootStat) return { exists: false, files: new Map(), dirs: new Set() };
  requireSafe(rootStat.isDirectory());
  const found = new Map();
  const dirs = new Set();
  for (const name of listDirSafe(files, PROFILE)) {
    if (name === 'core.md' || name === 'legacy.md') {
      const file = files.read(`${PROFILE}/${name}`);
      requireSafe(file !== null);
      found.set(name, file);
    } else if (name === 'modules' || name === 'hosts') {
      dirs.add(name);
      for (const child of listDirSafe(files, `${PROFILE}/${name}`)) {
        const rel = `${name}/${child}`;
        requireSafe(isSourcePath(rel));
        const file = files.read(`${PROFILE}/${rel}`);
        requireSafe(file !== null);
        found.set(rel, file);
      }
    } else requireSafe(false);
  }
  files.inspect(PROFILE);
  return { exists: true, files: found, dirs };
}

function unexpectedSourceEntries(files, expectedFiles, activeStage, initialDirs) {
  const extra = [];
  let rootStat;
  try { rootStat = files.inspect(PROFILE); } catch { return [PROFILE]; }
  if (!rootStat) return extra;
  if (!rootStat.isDirectory()) return [PROFILE];
  let rootNames;
  try { rootNames = listDirSafe(files, PROFILE); } catch { return [PROFILE]; }
  for (const name of rootNames) {
    const rel = `${PROFILE}/${name}`;
    if (rel === activeStage) continue;
    if (name === 'modules' || name === 'hosts') {
      let subStat;
      try { subStat = files.inspect(rel); } catch { extra.push(rel); continue; }
      if (!subStat?.isDirectory()) { extra.push(rel); continue; }
      let children;
      try { children = listDirSafe(files, rel); } catch { extra.push(rel); continue; }
      for (const child of children) {
        const childRel = `${rel}/${child}`;
        if (childRel === activeStage || expectedFiles.has(childRel)) continue;
        extra.push(childRel);
      }
      if (!children.length && !initialDirs.has(name) &&
        ![...expectedFiles].some(p => p.startsWith(`${rel}/`)) &&
        !activeStage?.startsWith(`${rel}/`)) {
        extra.push(rel);
      }
      continue;
    }
    if (!expectedFiles.has(rel)) extra.push(rel);
  }
  return extra;
}

function ghJson(run, endpoint) {
  let reply;
  try { reply = run(['gh', 'api', endpoint]); } catch { return { hold: `gh api ${endpoint} failed` }; }
  if (reply.spawnError || reply.code) return { hold: `gh api ${endpoint} failed` };
  try { return { data: JSON.parse(reply.stdout) }; } catch { return { hold: `gh api ${endpoint} returned invalid JSON` }; }
}

function boundGhJson(run, record, endpoint) {
  const verified = verifyBound(run, record);
  if ('hold' in verified) return { hold: verified.hold };
  return ghJson(run, endpoint);
}

export function resolveCanonicalCommit(home, run = defaultRun, revision = 'main') {
  if (typeof revision !== 'string' || !REVISION.test(revision)) {
    return { hold: 'Invalid revision; pass main or a 7 to 40 character hex commit SHA' };
  }
  const bound = boundRepo(home, 'context');
  if ('hold' in bound) return bound;
  const reply = boundGhJson(run, bound.record, `repos/${bound.record.fullName}/commits/${revision}`);
  if ('hold' in reply) return reply;
  const commit = reply.data?.sha;
  const treeSha = reply.data?.commit?.tree?.sha;
  if (!isCommitSha(commit) || !isCommitSha(treeSha) || (revision !== 'main' && !commit.startsWith(revision))) {
    return { hold: 'Resolved commit metadata is invalid' };
  }
  return { record: bound.record, commit, treeSha };
}

function decodeGitBlob(blob, expectedSha) {
  if (blob?.sha !== expectedSha || blob?.encoding !== 'base64' || typeof blob?.content !== 'string') {
    return { hold: 'Blob response is malformed' };
  }
  const clean = blob.content.replace(/[\r\n]/g, '');
  if (!BASE64.test(clean)) return { hold: 'Blob base64 encoding is invalid' };
  const bytes = Buffer.from(clean, 'base64');
  if (blob.size !== undefined && bytes.byteLength !== blob.size) return { hold: 'Blob size does not match metadata' };
  const actualSha = new Bun.CryptoHasher('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
  if (actualSha !== expectedSha) return { hold: 'Blob digest does not match tree SHA' };
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.includes('\0') ? { hold: 'Blob contains NUL bytes' } : { text };
  } catch { return { hold: 'Blob is not valid UTF-8' }; }
}

export function fetchCommitTree(run, record, treeSha) {
  const treeReply = boundGhJson(run, record, `repos/${record.fullName}/git/trees/${treeSha}?recursive=1`);
  if ('hold' in treeReply) return treeReply;
  const { sha, truncated, tree } = treeReply.data ?? {};
  if (sha !== treeSha || truncated !== false || !Array.isArray(tree)) {
    return { hold: 'Incomplete or truncated repository tree' };
  }
  const seen = new Set();
  const blobs = [];
  for (const entry of tree) {
    if (!entry || typeof entry.path !== 'string' || seen.has(entry.path)) return { hold: 'Malformed or duplicate tree entry' };
    seen.add(entry.path);
    if (entry.type === 'tree') {
      if ((entry.path !== 'modules' && entry.path !== 'hosts') || entry.mode !== '040000') {
        return { hold: `Disallowed tree directory: ${entry.path}` };
      }
      continue;
    }
    if (entry.type !== 'blob') return { hold: `Disallowed entry type: ${entry.path}` };
    if (entry.mode === '120000') return { hold: `Symlink entry disallowed: ${entry.path}` };
    if (entry.mode !== '100644') return { hold: `Disallowed file mode: ${entry.path}` };
    if (!isSourcePath(entry.path)) return { hold: `Disallowed source path: ${entry.path}` };
    if (!isCommitSha(entry.sha)) return { hold: `Invalid blob SHA: ${entry.path}` };
    blobs.push(entry);
  }
  blobs.sort((a, b) => (a.path < b.path ? -1 : 1));
  if (!blobs.some(entry => entry.path === 'core.md')) return { hold: 'Incomplete repository tree: missing core.md' };
  const files = new Map();
  for (const entry of blobs) {
    const reply = boundGhJson(run, record, `repos/${record.fullName}/git/blobs/${entry.sha}`);
    if ('hold' in reply) return { hold: `Failed to fetch ${entry.path}: ${reply.hold}` };
    const decoded = decodeGitBlob(reply.data, entry.sha);
    if ('hold' in decoded) return { hold: `${entry.path}: ${decoded.hold}` };
    files.set(entry.path, decoded.text);
  }
  return { files };
}

function parseModuleInMemory(name, text) {
  const { fields } = frontMatter(text, ['when', 'inline', 'runtimes']);
  const when = fields.get('when');
  const inline = fields.get('inline');
  const targets = fields.get('runtimes')?.split(',').map(v => v.trim()) ?? RUNTIMES;
  requireSafe(when && targets.every(v => RUNTIMES.includes(v)) && new Set(targets).size === targets.length);
  const line = `- ${when} → \`~/${PROFILE}/modules/${name}\`${inline ? ` — ${inline}` : ''}`;
  return { name, hash: hashContent(text), line, targets };
}

function validateInMemoryProfile(remoteFiles, hostname) {
  const memFiles = {
    read(path) {
      if (!path.startsWith(`${PROFILE}/`)) return null;
      const text = remoteFiles.get(path.slice(PROFILE.length + 1));
      return text === undefined ? null : { text, mode: 0o600, gid: process.getegid() };
    },
  };
  const core = profileText(memFiles, 'core');
  const legacy = profileText(memFiles, 'legacy');
  const modules = [];
  const hostCards = [];
  for (const rel of [...remoteFiles.keys()].sort()) {
    if (rel.startsWith('modules/')) {
      const name = rel.slice('modules/'.length);
      modules.push(parseModuleInMemory(name, profileText(memFiles, `modules/${name.slice(0, -3)}`)));
    } else if (rel.startsWith('hosts/')) {
      const name = rel.slice('hosts/'.length);
      hostCards.push(parseHostCard(name, profileText(memFiles, `hosts/${name.slice(0, -3)}`)));
    }
  }
  const hosts = hostCards.length ? hostCards.sort((a, b) => (a.host < b.host ? -1 : 1)) : null;
  return { core, modules, legacy, hosts, hostname: hostname === undefined ? localHostname() : validHostname(hostname) };
}

const sourcesMatchHashes = (local, tracked) => {
  const keys = Object.keys(tracked);
  return local.exists && local.files.size === keys.length &&
    keys.every(key => local.files.has(key) && hashContent(local.files.get(key).text) === tracked[key]);
};

export function evaluateSourceState(home, planResult, { offline = false, run = defaultRun } = {}) {
  let files, source;
  try {
    files = contextFiles(home);
    if (files.inspect(LOCK) || files.inspect(PENDING)) {
      return { source: 'interrupted', gap: 'Source interrupted: writer lock or journal exists' };
    }
    source = loadSource(files);
  } catch { return { source: 'unknown', gap: 'Cannot safely read context source state' }; }
  if (source.raw === null) return { source: 'unmanaged' };

  const { commit } = source.data;
  try {
    if (!sourcesMatchHashes(readLocalSources(files), source.data.files)) {
      return { source: 'locally-modified', gap: 'Managed sources differ from source.json', commit };
    }
  } catch { return { source: 'locally-modified', gap: 'Managed sources differ from source.json', commit }; }

  const outputsCurrent = planResult.destinations.length === FILES.length &&
    planResult.destinations.every(item => item.status === 'current') && planResult.gaps.length === 0;
  if (!outputsCurrent) {
    return { source: 'pending-render', gap: 'Sources match source.json but outputs are not current', commit };
  }
  if (offline) return { source: 'unknown', gap: 'Canonical commit unknown (--offline)', commit };
  const resolved = resolveCanonicalCommit(home, run, 'main');
  if ('hold' in resolved) return { source: 'unknown', gap: `Canonical commit unknown: ${resolved.hold}`, commit };
  if (resolved.commit !== commit) {
    return { source: 'behind', gap: 'Applied commit is behind canonical main', commit, canonicalCommit: resolved.commit };
  }
  return { source: 'current', commit, canonicalCommit: resolved.commit };
}

export function runContextSync({
  home, revision = 'main', apply = false, hostname = undefined, run = defaultRun, afterWrite = undefined,
}) {
  const held = (reason, extra = {}) => ({
    action: 'held', commit: null, previousCommit: null, repo: null, sources: [], destinations: [], ...extra, gaps: [reason],
  });
  const resolved = resolveCanonicalCommit(home, run, revision);
  if ('hold' in resolved) return held(resolved.hold);
  const { record, commit, treeSha } = resolved;
  const meta = { commit, repo: record.fullName };

  const fetched = fetchCommitTree(run, record, treeSha);
  if ('hold' in fetched) return held(fetched.hold, meta);
  const remoteFiles = fetched.files;

  let profile, files, state, source, local;
  try { profile = validateInMemoryProfile(remoteFiles, hostname); } catch {
    return held('Fetched context tree failed content validation', meta);
  }
  try {
    files = contextFiles(home);
    requireSafe(!files.inspect(LOCK) && !files.inspect(PENDING));
    state = loadState(files);
    source = loadSource(files);
    local = readLocalSources(files);
  } catch { return held('Unsafe home, busy writer, unmanaged local file or damaged recovery state', meta); }

  if (source.raw === null) {
    if (local.exists && (local.files.size !== remoteFiles.size ||
      [...remoteFiles.entries()].some(([rel, text]) => local.files.get(rel)?.text !== text))) {
      return held('Adoption requires byte-identical local sources', meta);
    }
  } else {
    const sameRepo = source.data.repo.id === record.id && source.data.repo.ownerId === record.ownerId &&
      source.data.repo.fullName === record.fullName;
    if (!sameRepo) return held('Existing source.json is bound to a different repository', meta);
    if (!sourcesMatchHashes(local, source.data.files)) {
      return held('Local sources differ from source.json; reconcile before sync', meta);
    }
  }

  const destinations = [];
  const outputChanges = [];
  const gaps = [];
  for (const [index, pair] of FILES.entries()) {
    const [path] = pair;
    let before, targets;
    try { before = files.read(path); targets = files.targets(pair, !!before); } catch {
      gaps.push(`Cannot safely preview ${path}`);
      continue;
    }
    const item = { path, targets, bytes: Buffer.byteLength(before?.text ?? '') };
    try {
      const owner = state.rows[index]?.current.owner;
      const plan = projectFile(before, owner, 'install', withHosts(indexedCore(profile, path), profile), profile.legacy);
      if (path === GEMINI && item.bytes > 24000) { gaps.push(`${path} already exceeds 24000 bytes`); continue; }
      requireSafe(plan.text !== undefined);
      const after = plan.text === null ? null : {
        text: plan.text, mode: before?.mode ?? 0o600, gid: before?.gid ?? process.getegid(),
      };
      item.bytes = Buffer.byteLength(after?.text ?? '');
      destinations.push(item);
      if (path === GEMINI && item.bytes > 24000) gaps.push(`${path} exceeds 24000 bytes`);
      outputChanges.push({ path, pair, targets, before, after, oldSeparator: owner?.separator ?? null, separator: plan.separator });
    } catch { gaps.push(`Cannot safely preview ${path}`); }
  }
  if (gaps.length) {
    return { action: 'held', commit, previousCommit: source.data?.commit ?? null, repo: record.fullName, sources: [], destinations, gaps };
  }

  const egid = process.getegid();
  const allRel = [...new Set([...local.files.keys(), ...remoteFiles.keys()])].sort();
  const sourceChanges = allRel.map(rel => ({
    path: `${PROFILE}/${rel}`,
    before: local.files.get(rel) ?? null,
    after: remoteFiles.has(rel) ? { text: remoteFiles.get(rel), mode: 0o600, gid: egid } : null,
  }));
  const removeDirs = ['hosts', 'modules']
    .filter(dir => local.dirs.has(dir) && ![...remoteFiles.keys()].some(rel => rel.startsWith(`${dir}/`)))
    .map(dir => `${PROFILE}/${dir}`);
  for (const dir of removeDirs) {
    const stat = files.inspect(dir);
    if (stat && (stat.mode & 0o7000)) return held(`${dir}: special directory mode not supported`, meta);
  }

  const outputsChanged = outputChanges.some(c => !sameFile(c.before, c.after));
  const sourcesChanged = sourceChanges.some(c => !sameFile(c.before, c.after));
  const previousCommit = source.data ? (source.data.commit === commit ? source.data.previousCommit : source.data.commit) : null;
  const sourceStateBefore = files.read(SOURCE);
  const sourceStateAfter = {
    text: encodeSource(home, {
      repo: record, commit, previousCommit,
      files: Object.fromEntries([...remoteFiles.entries()].map(([k, v]) => [k, hashContent(v)])),
    }),
    mode: 0o600, gid: egid,
  };
  const nonManifestChanged = sourcesChanged || outputsChanged ||
    !sameFile(sourceStateBefore, sourceStateAfter) || removeDirs.length > 0;
  const manifestBefore = files.read(MANIFEST);
  const manifestAfter = state.raw !== null && !nonManifestChanged ? manifestBefore : {
    text: encode(home, outputChanges.map(c => ({
      path: c.path, before: snapshot(c.before, c.oldSeparator), after: snapshot(c.after, c.separator),
    })), false),
    mode: 0o600, gid: egid,
  };
  const sources = sourceChanges.map(c => ({
    path: c.path,
    status: !c.before ? 'add' : !c.after ? 'delete' : sameFile(c.before, c.after) ? 'unchanged' : 'update',
  }));
  const anyChanged = nonManifestChanged || !sameFile(manifestBefore, manifestAfter);
  const summary = { commit, previousCommit, repo: record.fullName, sources, destinations };
  if (!anyChanged) return { action: 'unchanged', ...summary, gaps: [] };
  if (!apply) return { action: 'preview', ...summary, gaps: [] };
  try {
    applyContext(files, state, outputChanges, profile, false, afterWrite, gaps, {
      kind: 'sync', sourceChanges,
      sourceState: { before: sourceStateBefore, after: sourceStateAfter },
      manifestChange: { before: manifestBefore, after: manifestAfter },
      removeDirs,
      checkSources: (fs, expectedFiles, activeStage) =>
        unexpectedSourceEntries(fs, expectedFiles, activeStage, local.dirs),
    });
  } catch {
    gaps.push('Context sync transaction stopped');
    return { action: 'held', ...summary, gaps };
  }
  return { action: 'applied', ...summary, gaps: [] };
}
