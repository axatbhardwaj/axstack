import { gitArgv, gitEnv } from './git-argv.js';

const text = value => typeof value === 'string' && value.trim().length > 0;
const testPath = path => /(?:^|\/)(?:tests?|__tests__)\//.test(path)
  || /(?:\.(?:test|spec)|_test|(?:^|\/)test_[^/]*)\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx|py|rb|go|rs|java|kt|swift|php|ex|exs|cs|dart|scala|lua)$/.test(path);

function git(repo, ...args) {
  const result = Bun.spawnSync(gitArgv('-C', repo, ...args), {
    env: { ...gitEnv(), GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' }, stdin: 'ignore',
  });
  if (result.exitCode !== 0 || result.signalCode) throw Error(`git ${args[0]} failed: ${result.stderr.toString().trim()}`);
  return result.stdout;
}

function headLines(repo, head, path) {
  if (path.includes('\0') || path.split('/').some(part => !part || part === '.' || part === '..')) return null;
  const row = git(repo, 'ls-tree', '-z', head, '--', ':(literal)' + path).toString();
  const blob = /^100\d+ blob ([a-f\d]+)\t/.exec(row);
  if (!blob) return null;
  const bytes = git(repo, 'cat-file', 'blob', blob[1]);
  let lines = bytes.length && bytes.at(-1) !== 10 ? 1 : 0;
  for (const byte of bytes) if (byte === 10) lines++;
  return lines;
}

export function entrypointEvidence(repo, head, paths, entries) {
  const errors = [], missing = [], covered = new Set(), counts = new Map();
  function cite(ref, label, start, end) {
    if (!text(ref?.path)) {
      missing.push(label + '.path');
      return;
    }
    const { path } = ref;
    if (!counts.has(path)) counts.set(path, headLines(repo, head, path));
    const lines = counts.get(path);
    if (lines === null) errors.push({ label, path, reason: 'missing file at head' });
    else if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || start > end || end > lines) {
      errors.push({ label, path, start, end, lines, reason: 'invalid line range' });
    }
  }

  if (!Array.isArray(entries)) missing.push('entrypoints');
  else for (const [i, entry] of entries.entries()) {
    const label = `entrypoints[${i}]`;
    for (const key of ['subsystem', 'command']) if (!text(entry?.[key])) missing.push(label + '.' + key);
    if (!Array.isArray(entry?.paths) || !entry.paths.length || !entry.paths.every(text)) missing.push(label + '.paths');
    else for (const path of entry.paths) covered.add(path);
    const point = entry?.entrypoint;
    cite(point, label + '.entrypoint', point?.line, point?.line);
    if (!Array.isArray(entry?.tests) || !entry.tests.length) missing.push(label + '.tests');
    else for (const [index, test] of entry.tests.entries()) {
      cite(test, `${label}.tests[${index}]`, test?.start, test?.end);
    }
    const result = entry?.result;
    if (result == null) missing.push(label + '.result');
    else {
      if (result.head !== head) errors.push({ label, reason: 'result head mismatch', expected: head, actual: result.head });
      if (result.exitCode !== 0) errors.push({ label, reason: 'unsuccessful result', exitCode: result.exitCode });
    }
  }
  const uncovered = paths.filter(path => !testPath(path) && !covered.has(path));
  const status = errors.length ? 'fail' : missing.length || uncovered.length ? 'unknown' : 'pass';
  return { status, evidence: { errors, missing, uncovered, head } };
}
