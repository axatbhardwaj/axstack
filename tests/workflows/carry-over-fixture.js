import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';

// Test-only Git and body comparisons for review carry-over, written from the
// commands readiness.md names. Not a shipped helper.
const script = `${import.meta.dir}/../../skills/axstack/scripts/pr-shape.js`;

export function fixtureRoot(prefix) {
  const root = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/${prefix}-`);
  chmodSync(root, 0o700);
  return root;
}

export function git(repo, ...args) {
  const result = Bun.spawnSync(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture',
    '-c', 'user.email=f@example.invalid', ...args], { cwd: repo });
  return { code: result.exitCode, out: result.stdout.toString().trim(), err: result.stderr.toString() };
}

// Output as Git wrote it: NUL-framed results keep leading and trailing spaces, and
// latin1 maps each byte to one character, so any non-NUL pathname byte survives.
export function raw(repo, ...args) {
  const result = Bun.spawnSync(['git', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo });
  if (result.exitCode) throw Error(result.stderr.toString());
  return result.stdout.toString('latin1');
}

export function ok(repo, ...args) {
  const result = git(repo, ...args);
  if (result.code) throw Error(result.err);
  return result.out;
}

export function write(repo, files) {
  for (const [path, text] of Object.entries(files)) writeFileSync(`${repo}/${path}`, text);
}

export function commit(repo, message = 'fixture') {
  ok(repo, 'add', '-A');
  ok(repo, 'commit', '-qm', message);
  return ok(repo, 'rev-parse', 'HEAD');
}

// Guard 1: `git diff --raw -z --no-renames --full-index --no-abbrev <merge-base> <head>`.
// Each entry is the metadata field, a tab and its one path (renames are off).
export function changeList(repo, base, head) {
  const mergeBase = ok(repo, 'merge-base', base, head);
  const fields = raw(repo, 'diff', '--raw', '-z', '--no-renames', '--full-index', '--no-abbrev', mergeBase, head).split('\0');
  const entries = [];
  for (let index = 0; index + 1 < fields.length; index += 2) entries.push(`${fields[index]}\t${fields[index + 1]}`);
  return entries;
}

export const sameChange = (before, after) => before.length > 0
  && before.length === after.length && before.every((line, index) => line === after[index]);

// Paths on both sides of each raw line; with renames off a rename is a delete and an add.
export const changedPaths = (lines) => new Set(lines.map((line) => line.slice(line.indexOf('\t') + 1)));

// Guard 3: `git diff --name-only -z --no-renames <old-base-sha> <new-base-sha>`, read without trimming.
export function overlap(repo, oldBase, newBase, prPaths) {
  return raw(repo, 'diff', '--name-only', '-z', '--no-renames', oldBase, newBase)
    .split('\0').filter((path) => path !== '' && prPaths.has(path));
}

// Guard 4: `git merge-base --is-ancestor <new-base-sha> <new-head>`.
export const containsBase = (repo, base, head) => git(repo, 'merge-base', '--is-ancestor', base, head).code === 0;

export const patchId = (repo, base, head) => {
  const diff = ok(repo, 'diff', `${ok(repo, 'merge-base', base, head)}..${head}`);
  const result = Bun.spawnSync(['git', 'patch-id', '--stable'], { cwd: repo, stdin: Buffer.from(`${diff}\n`) });
  return result.stdout.toString().split(' ')[0];
};

// Masked body hash: SHA-256 hex of the UTF-8 body with CRLF and CR turned into LF
// and each fact line inside the single proof block that reads exactly
// `<field>: <value>` (a single space, the value ending the line) turned into `<field>: <masked>`.
const facts = ['Files', 'Lines added', 'Lines removed', 'Commits', 'Head SHA', 'Base SHA'];
const canonical = (name, value) => (name.endsWith('SHA') ? /^[0-9a-f]{7,40}$/ : /^[0-9]+$/).test(value);
export function maskedBodyHash(body) {
  const text = body.replace(/\r\n?/g, '\n');
  const blocks = [...text.matchAll(/<!-- axstack:proof -->\n[\s\S]*?\n<!-- \/axstack:proof -->/g)];
  if (blocks.length !== 1) return null;
  const masked = blocks[0][0].split('\n').map((line) => {
    const field = facts.find((name) => line.startsWith(`${name}: `) && canonical(name, line.slice(name.length + 2)));
    return field ? `${field}: <masked>` : line;
  }).join('\n');
  const result = text.replace(blocks[0][0], masked);
  return new Bun.CryptoHasher('sha256').update(result).digest('hex');
}

export function proof(root, repo, base, head, body) {
  const args = ['--proof', '--repo', repo, '--base', base, '--head', head];
  if (body !== undefined) {
    const path = `${mkdtempSync(`${root}/body-`)}/body.md`;
    writeFileSync(path, body);
    args.push('--body', path);
  }
  const result = Bun.spawnSync([process.execPath, '--no-env-file', script, ...args], { cwd: '/' });
  const data = JSON.parse(result.stdout.toString());
  return { code: result.exitCode, block: data.block,
    pass: result.exitCode === 0 && data.terms.every((term) => term.status === 'pass') };
}
