// PATH shim drift detection for `axstack check`.
// Scans PATH for executable `axstack` binaries deduplicated by realpath so
// symlinked aliases never false-positive, while distinct shadowing binaries
// (such as a stale ~/.local/bin/axstack ahead of ~/.bun/bin/axstack) fail loudly.
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { join } from './posixpath.js';

export function findPathBinaries(command = 'axstack', pathEnv = Bun.env.PATH ?? '') {
  const raw = String(pathEnv ?? '');
  // POSIX PATH treats empty components in a non-empty PATH as the current working directory.
  const dirs = raw === '' ? [] : raw.split(':').map((d) => (d === '' ? '.' : d));
  const seen = new Set();
  const entries = [];
  for (const dir of dirs) {
    const candidate = dir === '.' ? `./${command}` : join(dir, command);
    let real;
    try {
      const info = statSync(candidate);
      if (!info.isFile()) continue;
      accessSync(candidate, constants.X_OK);
      real = realpathSync(candidate);
    } catch {
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);
    entries.push({ path: candidate, realpath: real });
  }
  return entries;
}

export function probeBinaryVersion(binPath) {
  try {
    const res = Bun.spawnSync([binPath, '--version'], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 5000,
    });
    if (res.exitCode !== 0) return 'unknown';
    const text = res.stdout.toString().trim();
    const match = /^axstack\s+(\S+)/.exec(text);
    return match ? match[1] : text || 'unknown';
  } catch {
    return 'unknown';
  }
}

export function checkPathShims({
  pathEnv = Bun.env.PATH ?? '',
  command = 'axstack',
  runningVersion = null,
  probe = probeBinaryVersion,
} = {}) {
  const found = findPathBinaries(command, pathEnv);
  if (found.length === 0) {
    return {
      ok: true,
      drift: false,
      versionMismatch: false,
      entries: [],
      detail: `no ${command} binary on PATH`,
      gap: null,
    };
  }
  if (found.length === 1) {
    return {
      ok: true,
      drift: false,
      versionMismatch: false,
      entries: found,
      detail: `single binary (${found[0].path})`,
      gap: null,
    };
  }
  const annotated = found.map((entry) => ({
    ...entry,
    version: probe(entry.path),
  }));
  const versions = new Set(annotated.map((e) => e.version));
  const versionMismatch = versions.size > 1
    || (runningVersion != null && annotated.some((e) => e.version !== runningVersion));
  const [first, ...rest] = annotated;
  const shadowed = rest.map((e) => `${e.path} (${e.version})`).join(', ');
  const detail = `${first.path} (${first.version}) shadows ${shadowed}`;
  return {
    ok: false,
    drift: true,
    versionMismatch,
    entries: annotated,
    detail,
    gap: `PATH shim drift: ${detail}`,
  };
}
