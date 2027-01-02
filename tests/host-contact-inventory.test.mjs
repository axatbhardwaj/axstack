import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HOLD = 'runtime/fleet/hold.mjs';
const READER = 'runtime/fleet/holds.mjs';
const SWEEP = 'runtime/monitor/sweep-read.mjs';
const PUBLISH = 'native/skills/axstack-publish/SKILL.md';
const SCHEDULER = 'runtime/fleet/read-only-spread.mjs';

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'axstack-host-inventory-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  git(root, 'init', '--quiet');
  const write = (file, source, tracked = false) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
    if (tracked) git(root, 'add', '--', file);
  };
  return { root, write };
}

const sampleCommand = `
import { sshArgs } from './holds.mjs';
const args = sshArgs(host, purpose);
spawnSync('ssh', args);
`;

test('new executable sources cannot introduce contact commands', t => {
  const { root, write } = fixture(t);
  const additions = {
    'runtime/new.mjs': "spawn(\n  '/usr/bin/ssh', ['worker-a']);",
    'scripts/copy': '#!/bin/sh\ncommand scp file worker-a:out',
    'cli/new.blood': 'std.sys.Process.run("sftp", ["worker-a"])',
    'tools/new.py': "subprocess.run(['rsync', 'in', 'worker-a:out'])",
    '.github/workflows/example.yml': 'steps:\n- run: mosh worker-a',
    'scripts/embedded.js': 'execSync("true && ssh worker-a")',
    'scripts/wrapped.sh': 'sudo -n /usr/bin/ssh worker-a',
  };
  for (const [file, body] of Object.entries(additions)) {
    write(file, body, file === 'runtime/new.mjs');
  }
  write('.gitignore', 'build/');
  write('build/generated.sh', 'ssh worker-a');
  write('runtime/description.mjs', '// an ssh read\nconst state = "local";');
  assert.deepEqual(inventory(root, []).map(issue => issue.split(':')[0]).sort(),
    Object.keys(additions).sort());
});

test('a second contact in a guarded file needs its own reader arguments', t => {
  const { root, write } = fixture(t);
  write(HOLD, sampleCommand);
  assert.deepEqual(inventory(root, [HOLD]), []);
  write(HOLD, sampleCommand + "spawnSync('ssh', sshArgs(host, purpose));");
  assert.deepEqual(inventory(root, [HOLD]), []);
  for (const changed of [
    sampleCommand + "spawnSync('ssh', ['worker-a']);",
    sampleCommand + "spawnSync('ssh', args);",
    sampleCommand + "runSync(['ssh', args]);",
    sampleCommand.replace('spawnSync(', "args = ['worker-a'];\nspawnSync("),
  ]) {
    write(HOLD, changed);
    assert.ok(inventory(root, [HOLD]).some(issue => issue.includes('unchecked ssh')));
  }
});

test('contact callers and offer paths must keep using the reader', t => {
  const { root, write } = fixture(t);
  const ranking = 'runtime/fleet/ranking.mjs';
  const cli = 'cli/runtime.blood';
  const listed = [HOLD, ranking, cli];
  write(HOLD, sampleCommand.replace("from './holds.mjs'", "from './other.mjs'"));
  write(ranking, `import { hostDecision } from './holds.mjs';
export const eligible = true;
`);
  write(cli, 'pub fn host_holds(paths: Locations) { return cached_report }');
  assert.deepEqual(inventory(root, listed).filter(issue => issue.includes('reader'))
    .map(issue => issue.split(':')[0]).sort(), listed.toSorted());
});

test('publishing has one approved call and the scheduler reads reports', t => {
  const { root, write } = fixture(t);
  const publishing = 'ssh -T "$HOST" notes publish --mode "$MODE" --slug "$SLUG" < final.html';
  write(PUBLISH, '\x60\x60\x60sh\n' + publishing + '\n\x60\x60\x60\n');
  write(SCHEDULER, 'export const report = readFileSync(reportPath);');
  assert.deepEqual(inventory(root, [SCHEDULER]), []);
  write(PUBLISH, '\x60\x60\x60sh\n' + publishing + '\nssh worker-a\n\x60\x60\x60\n');
  write(SCHEDULER, "spawnSync('ssh', ['worker-a']);");
  assert.deepEqual(inventory(root, [SCHEDULER]).map(issue => issue.split(':')[0]).sort(),
    [PUBLISH, SCHEDULER].sort());
});

const readers = new Map([
  [HOLD, ['sshArgs']],
  ['runtime/fleet/load.mjs', ['loadProbeArgs', 'sampleFleet', 'readHolds']],
  ['runtime/forge/fleet.mjs', ['loadProbeArgs', 'sampleFleet', 'hostDecision']],
  [SWEEP, ['sshArgs', 'readHolds', 'contactDecision']],
  ['runtime/monitor/wait.mjs', ['sshArgs', 'readHolds', 'contactDecision']],
  ['runtime/monitor/observe.mjs', ['readHolds']],
  ['runtime/swarm/relay.mjs', ['sshArgs', 'readHolds', 'contactDecision']],
  ['runtime/voa/refresh.ts', ['sshArgs',
    /fleet\/holds\.mjs"\)\);\s*const\s*\{[^}]*\breadHolds\b[^}]*\}\s*=\s*await import\(reader\)/,
    /contactDecision\(readHolds\(\),\s*PURPOSES\.teamsHistoryRead/]],
  ['runtime/fleet/host-check.mjs', ['readHolds', 'hostDecision']],
  ['runtime/fleet/ranking.mjs', ['hostDecision']],
  ['runtime/fleet/view.mjs', ['readHolds', 'hostDecision']],
  ['runtime/brief/fleet.mjs', ['readHolds', 'hostDecision']],
  ['runtime/reserve/placement-reserve.mjs', ['readHolds', 'hostDecision']],
  // These entry points route through reader-backed programs or reports.
  ['runtime/reserve/placement-session.mjs',
    [/from ['"]\.\/placement-reserve\.mjs['"]/, /\bcreatePlacementAdmission\s*\(/]],
  ['runtime/monitor/voa.mjs', [
    /\bHELPER\s*=\s*[^;]*\bwait\.mjs\b/,
    /spawn\(\[process\.execPath,\s*HELPER,\s*'ssh-argv'/,
    /command === 'ssh-read'/, /\bawait run\(plan\.argv,/]],
  ['runtime/monitor/watchdog.txt',
    [/monitor\/sweep-read\.mjs/, /fleet\/load\.mjs\s+--holds --json/]],
  ['cli/runtime.blood', [
    /script_output\(paths,\s*flag,\s*paths\.load_script,\s*\["--holds",\s*"--json"\]/]],
  ['cli/main.blood', [
    /let holds\s*=\s*if probe_load\s*\{\s*host_holds\(paths\)/,
    /else if probe_load\s*&&\s*holds\.report\.is_some\(\)/,
    /holds\s*=\s*try\s*\{\s*host_holds\(paths\)/,
    new RegExp(
      /\ballocate\(mut decision,\s*paths,\s*dispatcher,\s*forwarded\)\?\s*\}\s*/.source +
      /if holds\.report\.is_some\(\)\s*\{\s*holds\s*=\s*try\s*\{\s*host_holds\(paths\)\?\s*\}/.source +
      /\s*catch\s*\{\s*InputError\s*\{\s*\.\.\s*\}\s*=>\s*FleetHoldCheck\s*\{\s*\}\s*\}\s*\}\s*/.source +
      /let device\s*=\s*pick_device\(\s*pred\.host_placement,\s*load_opt,\s*aliases,\s*holds\s*\)/.source)]],
  ['cli/selector.blood', [
    /contains_str\(open\.offerable,\s*name\)/,
    /pub fn pick_device\([^)]*\bholds:\s*FleetHoldCheck\b[^)]*\)\s*->\s*DeviceDecision\s*\{(?:(?!\b(?:pub|priv)\s+fn\b)[\s\S])*?let\s+\.Some\(open\)\s*=\s*holds\.report\s+else\s*\{\s*return\s+DeviceDecision\s*\{\s*status:\s*"hold_unknown_host_holds",/]],
]);

// #1195 owns these files. Its scheduler consumes guarded load reports and
// has its own tests. The production files still get the raw command check.
const reportOnly = new Set([
  'runtime/fleet/capacity-policy.mjs', SCHEDULER, 'tests/read-only-spread.test.mjs',
]);

const command = String.raw`(?:[\w./-]+/)?(ssh|scp|sftp|rsync|mosh)`;
const shellPrefix = String.raw`(?:(?:exec|command|sudo|env|then|do|time)[ \t]+` +
  String.raw`(?:(?:[\w.-]+=[^\s]+|-[\w-]+)[ \t]+)*)*`;
const tokens = new RegExp([
  String.raw`['"\x60]${command}(?=['"\x60\s])`,
  String.raw`(?<=^|[;&|(]|\brun:)[ \t]*` +
    String.raw`${shellPrefix}${command}(?=[\s;&|<>)'"]|$)`,
  // Relay uses an injected executable. Wait resolves the SSH binary first.
  /\b(?:spawn(?:Sync)?|execFile(?:Sync)?)\(\s*sshBin\b/.source,
  /\bexecve\(\s*executable\b/.source,
].join('|'), 'gm');

function sourceText(path, source) {
  if (path.endsWith('.md')) {
    let fence = '';
    return source.split('\n').map(line => {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker && (!fence || marker.startsWith(fence))) {
        fence = fence ? '' : marker;
        return ' '.repeat(line.length);
      }
      return fence ? line : ' '.repeat(line.length);
    }).join('\n');
  }
  return source.replace(/^[ \t]*(?:\/\/|#(?!\!)).*$/gm,
    line => ' '.repeat(line.length));
}

function quotedMarker(file, before, after) {
  if (file === READER) {
    // The reader emits the probe kind as data and compares it when ranking.
    return /(?:===|!==|:\s*)\s*$/.test(before) && /^['"]/.test(after);
  }
  if (file === 'runtime/fleet/load.mjs') {
    return /use $/.test(before) && /^ <short-name>['"]/.test(after);
  }
  if (file === 'runtime/swarm/relay.mjs') {
    return /\bsshBin\s*=\s*$/.test(before) && /^['"]/.test(after);
  }
  if (file === 'runtime/monitor/wait.mjs') {
    return /\bresolve\(dir,\s*$/.test(before) && /^['"]\)/.test(after);
  }
  return false;
}

function guardedArguments(before, argv, builder, used) {
  const builderCall = new RegExp(String.raw`^${builder}\s*\(`);
  if (builderCall.test(argv)) return true;
  const name = /^[a-zA-Z_$][\w$]*(?=\s*(?:,|\]|\)))/.exec(argv)?.[0];
  if (!name) return false;
  const assignments = [...before.matchAll(
    new RegExp(String.raw`(?<![\w$.])${name.replaceAll('$', '\\$')}\s*=(?!=)\s*`, 'g'),
  )];
  const last = assignments.at(-1);
  if (!last || used.has(last.index)) return false;
  const supplied = before.slice(last.index + last[0].length);
  if (!builderCall.test(supplied)) return false;
  used.add(last.index);
  return true;
}

function uncheckedContacts(file, source) {
  const issues = [];
  const used = new Set();
  const builder = readers.get(file)?.find(name =>
    name === 'sshArgs' || name === 'loadProbeArgs');
  for (const token of source.matchAll(tokens)) {
    const [text, quoted, shell] = token;
    const before = source.slice(0, token.index);
    const after = source.slice(token.index + text.length);
    const commandName = quoted ?? shell ?? 'ssh';
    // Publishing is explicitly user-requested (#1262). Only its documented
    // command gets this exception, once. New publishing calls need review.
    if (file === PUBLISH && !used.has(PUBLISH) && shell === 'ssh'
        && /^ -T "\$HOST" notes publish --mode "\$MODE" --slug "\$SLUG" < final\.html$/m.test(after)) {
      used.add(PUBLISH);
      continue;
    }
    if (quoted === 'ssh' && quotedMarker(file, before, after)) continue;
    if (builder && commandName === 'ssh') {
      const array = /\[\s*$/.test(before);
      const argv = (array ? /^['"\x60]\s*,\s*\.\.\.\s*/ : /^['"\x60]\s*,\s*/).exec(after);
      if (argv && (array || /\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*$/.test(before))
          && guardedArguments(before, after.slice(argv[0].length), builder, used)) continue;
      if (!quoted && !shell && file === 'runtime/swarm/relay.mjs'
          && /^,\s*/.test(after)
          && guardedArguments(before, after.replace(/^,\s*/, ''), builder, used)) continue;
      if (file === 'runtime/monitor/wait.mjs' && text.startsWith('execve')
          && /^,\s*\[['"]ssh['"],\s*\.\.\./.test(after)
          && /\bconst executable = sshExecutable\(\)/.test(before)) continue;
    }
    const line = before.split('\n').length;
    issues.push(`${file}:${line}: unchecked ${commandName} command`);
  }
  return issues;
}

function missingReaderUses(file, source) {
  const path = relative(dirname(file), READER);
  const localImport = path.startsWith('.') ? path : './' + path;
  const imported = [...source.matchAll(/\bimport\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)]
    .filter(match => match[2] === localImport).map(match => match[1]).join(',');
  return readers.get(file).flatMap(requirement => {
    const used = requirement instanceof RegExp ? requirement.test(source)
      : new RegExp(String.raw`\b${requirement}\b`).test(imported) &&
        new RegExp(String.raw`\b${requirement}\s*\(`).test(source);
    return used ? [] : [`${file}: missing hold reader use (${requirement})`];
  });
}

function inventory(root, required = [...readers.keys()]) {
  const issues = [];
  const paths = new Set(git(root, 'ls-files', '-z', '--cached', '--others',
    '--exclude-standard').split('\0').filter(Boolean));
  for (const file of required) paths.add(file);
  for (const file of paths) {
    const path = join(root, file);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) {
      if (required.includes(file)) issues.push(`${file}: missing hold reader caller`);
      continue;
    }
    // Test suites contain recording stubs, deliberate bypass mutations and
    // command data. The inventory covers production code and entry points.
    if (/^(?:cli\/)?tests\//.test(file)) continue;
    const raw = readFileSync(path, 'utf8');
    const executable = /\.(?:[cm]?[jt]sx?|blood|py|sh|bash|zsh|fish|rb|pl|lua|go|rs|ya?ml|md|txt)$/.test(file)
      || (stat.mode & 0o111) !== 0 || raw.startsWith('#!');
    if (!required.includes(file) && !executable) continue;
    const source = sourceText(file, raw);
    if (required.includes(file) && !reportOnly.has(file)) {
      issues.push(...missingReaderUses(file, source));
    }
    issues.push(...uncheckedContacts(file, source));
  }
  return issues;
}

test('repository contact and offer paths use the fleet hold reader', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  assert.deepEqual(inventory(root), []);
});
