import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scope = ['runtime/', 'scripts/', 'tests/', 'native/', 'cli/'];
const signatures = [
  ['local home path', /\/(?:root\/|home\/[a-z0-9._-]+\/)/i],
  ['private binding', /(?:\.axstack-workflows|[\w.-]+-binding)\.json\b/i],
  ['private tailnet domain', /\btail[a-z0-9-]*\.ts\.net\b/i],
  ['private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  ['credential token', /\b(?:gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|sk-[a-z0-9_-]{20,}|xox[baprs]-[a-z0-9-]{12,}|AKIA[A-Z0-9]{16}|npm_[a-z0-9]{20,}|glpat-[a-z0-9_-]{20,})\b/i],
];
const quotedCredential = /(?<![a-z0-9])(?:api[-_]?key|(?:access|auth|refresh)[-_]?token|client[-_]?secret|management[-_]?key|password|token|secret)["']?[ \t]*[:=][ \t]*(["'])(.*?)\1/gi;
const envCredential = /^[ \t]*(?:export[ \t]+)?(?:[A-Z][A-Z0-9]*_)*(?:KEY|TOKEN|PASSWORD|SECRET)[ \t]*=[ \t]*([a-zA-Z0-9_./+~-]+)/gm;
const bearerCredential = /\bBearer[ \t]+([a-z0-9._~+/-]{16,})/gi;
const synthetic = /^(?:dummy|example|fake|fixture|placeholder|test)(?:[-_][a-z0-9_-]+)?$/i;

function contentIssues(content, isTest) {
  const issues = signatures.filter(([, pattern]) => pattern.test(content)).map(([label]) => label);
  const credentials = [
    ...Array.from(content.matchAll(quotedCredential), (match) => match[2]),
    ...Array.from(content.matchAll(envCredential), (match) => match[1]),
    ...Array.from(content.matchAll(bearerCredential), (match) => match[1]),
  ];
  if (credentials.some((value) => value.trim() && !(isTest && synthetic.test(value)))) {
    issues.push('literal credential');
  }
  return issues;
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function check(root) {
  if (git(root, ['rev-parse', '--show-prefix']).trim()) throw Error();
  const tracked = git(root, ['ls-files', '--cached', '-z', '--', ...scope]).split('\0').filter(Boolean);
  let failed = false;
  for (const path of new Set(tracked)) {
    const pathIssues = contentIssues(path, false);
    const display = pathIssues.some((issue) => issue !== 'private binding') ? '[redacted path]' : JSON.stringify(path);
    function report(issue) {
      console.error(display + ': ' + issue);
      failed = true;
    }
    for (const issue of pathIssues) report(issue);

    let content;
    try {
      const file = resolve(root, path);
      if (realpathSync(file) !== file || !statSync(file).isFile()) throw Error();
      content = readFileSync(file, 'utf8');
    } catch {
      report('tracked path is unavailable or is not a regular file');
      continue;
    }
    for (const issue of contentIssues(content, path.startsWith('tests/'))) report(issue);
  }
  return failed ? 1 : 0;
}

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--root' || !args[1])) {
  console.error('Usage: node scripts/check-no-private-config.mjs [--root DIR]');
  process.exitCode = 2;
} else {
  try {
    const root = realpathSync(args[1] ?? fileURLToPath(new URL('../', import.meta.url)));
    process.exitCode = check(root);
  } catch {
    console.error('Unable to scan tracked files from the repository root.');
    process.exitCode = 2;
  }
}
