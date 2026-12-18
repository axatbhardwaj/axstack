import { afterAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { localHostname } from '../../src/context-hosts.js';
import { join } from '../../src/posixpath.js';
import { runHostCheck } from '../../skills/axstack/scripts/host-check.js';

const ROOT = realpathSync(join(import.meta.dir, '../..'));
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const ENTRY = join(ROOT, PKG.bin.axstack);
const BUN_BIN = process.execPath;
const tmpParent = Bun.env.TMPDIR && !Bun.env.TMPDIR.startsWith(Bun.env.HOME ?? '\0') ? Bun.env.TMPDIR : '/tmp';
const SCRATCH = realpathSync(mkdtempSync(join(tmpParent, 'axstack-host-check-')));
chmodSync(SCRATCH, 0o700);
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

let fixtureCounter = 0;

function makeFixture({
  includeTools = ['bun', 'git', 'gh', 'axstack', 't3', 'sudo', 'systemctl'],
  ghUserExit = 0, ghUserOut = 'fixtureuser', ghAuthExit = 0,
  ghAuthOut = 'github.com\n  Logged in to github.com account fixtureuser\n  Token: gho_NEVER_LEAK_GH_TOKEN_777',
  sudoExit = 0, sudoErr = '', sudoLogPath = null, systemctlExit = 0,
  systemctlOut = 'Fri 2026-12-18 16:15:00 IST 51s Fri 2026-12-18 16:14:00 IST 8s ago axstack-single-server.timer axstack-single-server.service\nFri 2026-12-18 16:15:39 IST 1min Fri 2026-12-18 16:10:39 IST 3min ago axstack-default-sync.timer axstack-default-sync.service\nSat 2026-12-19 00:25:32 IST 8h Fri 2026-12-18 00:36:37 IST 15h ago unrelated.timer unrelated.service\n',
  gitMarkerPath = null, sqliteLogPath = null, envLogPath = null, extraTools = [], extraEnv = {},
} = {}) {
  const dir = join(SCRATCH, `fix-${++fixtureCounter}`);
  const [home, bin, posixBin] = ['home', 'bin', 'posix-bin'].map((d) => join(dir, d));
  for (const d of [home, bin, posixBin]) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); }
  const envLog = (tag) => (envLogPath ? `printf '%s:%s\\n' ${JSON.stringify(tag)} "\${AXSTACK_LEAK_CANARY:-}" >> "${envLogPath}"; ` : '');
  const writeBin = (name, body) => { const p = join(bin, name); writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); chmodSync(p, 0o755); };
  if (includeTools.includes('bun')) writeBin('bun', `exec "${BUN_BIN}" "$@"`);
  if (includeTools.includes('git')) writeBin('git', gitMarkerPath ? `printf "GIT_CALLED:%s\\n" "$*" > "${gitMarkerPath}"\nexit 99` : 'echo "git version 2.47.0"');
  if (includeTools.includes('gh')) {
    writeBin('gh', [
      `if [ "$1" = "api" ] && [ "$2" = "user" ]; then ${envLog('gh-user')}printf '%s\\n' ${JSON.stringify(ghUserOut)}; exit ${ghUserExit}; fi`,
      `if [ "$1" = "auth" ] && [ "$2" = "status" ]; then ${envLog('gh-auth')}printf '%s\\n' ${JSON.stringify(ghAuthOut)}; exit ${ghAuthExit}; fi`,
      'exit 1',
    ].join('\n'));
  }
  if (includeTools.includes('axstack')) writeBin('axstack', `${envLog('axstack')}\necho "axstack 5.0.0"`);
  if (includeTools.includes('t3')) writeBin('t3', `${envLog('t3')}\necho "t3 v0.1.16"`);
  if (includeTools.includes('sudo')) {
    writeBin('sudo', [envLog('sudo'), sudoLogPath ? `printf '%s\\n' "$*" >> "${sudoLogPath}"` : '', sudoErr ? `printf '%s\\n' ${JSON.stringify(sudoErr)} >&2` : '', `exit ${sudoExit}`].filter(Boolean).join('\n'));
  }
  if (includeTools.includes('systemctl')) writeBin('systemctl', `${envLog('systemctl')}\nprintf '%s' ${JSON.stringify(systemctlOut)}\nexit ${systemctlExit}`);
  for (const name of extraTools) writeBin(name, 'exit 0');
  for (const util of ['tr', 'pgrep', 'timeout', 'id', 'nproc', 'ls', 'bash', 'sqlite3', 'uname']) {
    const resolved = Bun.which(util);
    if (!resolved) continue;
    const extra = util === 'sqlite3' && sqliteLogPath ? `printf '%s\\n' "$*" >> "${sqliteLogPath}"\n` : '';
    const log = ['id', 'bash', 'sqlite3', 'uname'].includes(util) && envLogPath ? `${envLog(util)}\n` : '';
    writeFileSync(join(posixBin, util), `#!/bin/sh\n${log}${extra}exec "${resolved}" "$@"\n`, { mode: 0o755 });
    chmodSync(join(posixBin, util), 0o755);
  }
  return { dir, home, bin, posixBin, env: { HOME: home, PATH: `${bin}:${posixBin}`, LC_ALL: 'C', ...extraEnv } };
}

function runHost(args, env, cli = ENTRY) {
  const r = Bun.spawnSync([BUN_BIN, cli, 'host', ...args], { cwd: ROOT, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 15000 });
  return { exitCode: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

function snapshotTree(root) {
  const entries = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const st = lstatSync(full);
      const rel = full.slice(root.length + 1);
      if (st.isDirectory()) {
        entries.push({ rel, kind: 'dir', mode: st.mode });
        walk(full);
      } else if (st.isSymbolicLink()) {
        entries.push({ rel, kind: 'symlink', mode: st.mode });
      } else {
        const hash = new Bun.CryptoHasher('sha256').update(readFileSync(full)).digest('hex');
        entries.push({ rel, kind: 'file', size: st.size, mtimeMs: st.mtimeMs, mode: st.mode, hash });
      }
    }
  };
  walk(root);
  return entries;
}

function writeHostCard(home, host, { accepts = ['heavy-cpu'], denies = ['browser-test', 'teams-read'] } = {}) {
  const hostsDir = join(home, '.config/axstack/context/hosts');
  mkdirSync(hostsDir, { recursive: true, mode: 0o700 });
  for (const rel of ['.config', '.config/axstack', '.config/axstack/context', '.config/axstack/context/hosts']) {
    chmodSync(join(home, rel), 0o700);
  }
  writeFileSync(join(hostsDir, `${host}.md`), [
    '---', `host: ${host}`, 'role: test-host', 'summary: fixture host card',
    `accepts: ${accepts.join(', ')}`, `denies: ${denies.join(', ')}`, '---',
    'Run `axstack host check --json` before asking Axat about host facts, because the local preflight can answer them directly.', '',
  ].join('\n'), { mode: 0o600 });
}

function writeFakeGitRepo(repoDir, {
  branch = 'main', headSha = 'a'.repeat(40), upstreamSha = 'a'.repeat(40), remote = 'origin',
  mergeRef = 'refs/heads/main', fetchSpec = `+refs/heads/*:refs/remotes/${remote}/*`,
  extraFetchSpecs = [], extraConfigLines = [], packed = false, detached = false, noUpstream = false, worktreeOf = null,
} = {}) {
  mkdirSync(repoDir, { recursive: true });
  const commonDir = worktreeOf ? join(worktreeOf, '.git') : join(repoDir, '.git');
  const gitDir = worktreeOf ? join(commonDir, 'worktrees/wt1') : commonDir;
  mkdirSync(gitDir, { recursive: true });
  if (worktreeOf) {
    writeFileSync(join(repoDir, '.git'), `gitdir: ${gitDir}\n`);
    writeFileSync(join(gitDir, 'commondir'), '../..\n');
  }
  writeFileSync(join(gitDir, 'HEAD'), detached ? `${headSha}\n` : `ref: refs/heads/${branch}\n`);
  const headRefFile = join(commonDir, 'refs/heads', branch);
  mkdirSync(headRefFile.slice(0, headRefFile.lastIndexOf('/')), { recursive: true });
  writeFileSync(headRefFile, `${headSha}\n`);
  const cfg = [
    '[core]', '\trepositoryformatversion = 0', `[remote "${remote}"]`,
    '\turl = https://SECRET_GIT_TOKEN_SHOULD_NEVER_LEAK@github.com/example/repo.git',
    ...(fetchSpec === null ? [] : [`\tfetch = ${fetchSpec}`]),
    ...extraFetchSpecs.map((spec) => `\tfetch = ${spec}`),
    ...(noUpstream ? [] : [`[branch "${branch}"]`, `\tremote = ${remote}`, `\tmerge = ${mergeRef}`]),
    ...extraConfigLines,
  ];
  writeFileSync(join(commonDir, 'config'), `${cfg.join('\n')}\n`);
  if (!noUpstream && upstreamSha) {
    const upstreamRef = `refs/remotes/${remote}/${mergeRef.replace(/^refs\/heads\//, '')}`;
    if (packed) {
      writeFileSync(join(commonDir, 'packed-refs'), `# pack-refs\n${upstreamSha} ${upstreamRef}\n`);
    } else {
      const refPath = join(commonDir, upstreamRef);
      mkdirSync(refPath.slice(0, refPath.lastIndexOf('/')), { recursive: true });
      writeFileSync(refPath, `${upstreamSha}\n`);
    }
  }
  writeFileSync(join(repoDir, 'README.md'), 'SECRET_WORKTREE_FILE_CONTENT_999\n');
}

function writeT3ProjectsDb(home, projects, { wal = false, keepWal = false } = {}) {
  const userdata = join(home, '.t3/userdata');
  mkdirSync(userdata, { recursive: true, mode: 0o700 });
  const dbPath = join(userdata, 'statev2.sqlite');
  const db = new Database(dbPath);
  if (wal) db.run('PRAGMA journal_mode=WAL');
  db.run('CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, deleted_at TEXT, archived_at TEXT)');
  for (let i = 0; i < projects.length; i += 1) {
    const p = projects[i];
    db.run('INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?)', [`proj-${i}`, p.title, p.workspaceRoot, p.deletedAt ?? null, p.archivedAt ?? null]);
  }
  if (wal && !keepWal) db.run('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  if (!keepWal) {
    for (const suffix of ['-wal', '-shm']) {
      try { rmSync(`${dbPath}${suffix}`); } catch { /* ignore */ }
    }
  }
  return dbPath;
}

describe('axstack host check', () => {
  test('--help documents flags, exit codes and read-only side effects', () => {
    const fix = makeFixture();
    for (const args of [['--help'], ['check', '--help']]) {
      const res = runHost(args, fix.env);
      expect(res.exitCode, res.stderr).toBe(0);
      expect(res.stdout).toContain('--require');
      expect(res.stdout).toContain('--json');
      expect(res.stdout).toMatch(/read-only|writes nothing/i);
      expect(res.stdout).toContain('sudo -Nnv');
    }
  });

  test('exits 1 for bad arguments and unknown subcommands', () => {
    const fix = makeFixture();
    for (const args of [[], ['bogus'], ['check', '--unknown'], ['check', '--require'], ['check', '--require', '--json'], ['check', '--require', '../escape'], ['check', '--json', '--json'], ['check', 'extra-positional']]) {
      const res = runHost(args, fix.env);
      expect(res.exitCode, `args=${JSON.stringify(args)}`).toBe(1);
      expect(res.stderr, `args=${JSON.stringify(args)}`).toContain('host:');
    }
  });

  test('every fact group reports pass, fail or unknown with a detail, and runtimeMode is always unknown', () => {
    const fix = makeFixture();
    const host = localHostname();
    if (host) writeHostCard(fix.home, host);
    mkdirSync(join(fix.home, '.t3/userdata'), { recursive: true });
    writeFileSync(join(fix.home, '.t3/userdata/settings.json'), JSON.stringify({
      defaultAutoPull: true,
      providerModelPreferences: { codex: { hiddenModels: ['gpt-5.5'] } },
      mcpServers: { executor: { command: 'node', args: ['secret-arg'] } },
    }));

    const res = runHost(['check', '--json'], fix.env);
    expect(res.exitCode, res.stderr).toBe(0);
    const report = JSON.parse(res.stdout);
    for (const name of ['tools', 'identity', 'envFiles', 'mcpServers', 'limits', 'checkouts', 't3Settings', 'timers', 'capability', 'runtimeMode']) {
      const group = report.groups[name];
      expect(['pass', 'fail', 'unknown']).toContain(group.status);
      expect(group.detail.length).toBeGreaterThan(0);
      expect(group.facts.length).toBeGreaterThan(0);
      for (const fact of group.facts) {
        expect(['pass', 'fail', 'unknown']).toContain(fact.status);
        expect(fact.detail.length).toBeGreaterThan(0);
      }
    }
    expect(report.groups.runtimeMode.status).toBe('unknown');
    expect(report.groups.runtimeMode.detail.toLowerCase()).toContain('thread');
    expect(report.groups.t3Settings.status).toBe('pass');
    expect(report.groups.timers.facts[0].timers).toEqual(['axstack-default-sync.timer', 'axstack-single-server.timer']);
  });

  test('fixture HOME with token-bearing env, MCP and T3 runtime files reports names only and never leaks secret values', () => {
    // Omit t3 from PATH so the ~/.t3/userdata/server-runtime.json version fallback is exercised.
    const fix = makeFixture({ includeTools: ['bun', 'git', 'gh', 'axstack', 'sudo', 'systemctl'] });
    const secrets = [
      'SECRET_ENV_ALPHA_TOKEN_98765', 'SECRET_ENV_BETA_KEY_54321', 'SECRET_CLAUDE_CMD_ARG_111',
      'SECRET_CLAUDE_ENV_TOKEN_222', 'SECRET_CLAUDE_SETTINGS_TOKEN_888', 'SECRET_CODEX_BEARER_333',
      'SECRET_GEMINI_API_KEY_444', 'SECRET_OPENCODE_HEADER_555', 'SECRET_T3_MCP_ENV_666',
      'SECRET_T3_RUNTIME_TOKEN_999', 'gho_NEVER_LEAK_GH_TOKEN_777',
      'SECRET_GIT_TOKEN_SHOULD_NEVER_LEAK', 'SECRET_WORKTREE_FILE_CONTENT_999',
    ];
    writeFileSync(join(fix.home, 'api.env'), '# SECRET_ENV_ALPHA_TOKEN_98765\nALPHA_TOKEN=SECRET_ENV_ALPHA_TOKEN_98765\nexport BETA_KEY="SECRET_ENV_BETA_KEY_54321"\n', { mode: 0o600 });
    writeFileSync(join(fix.home, '.claude.json'), JSON.stringify({
      mcpServers: { playwright: { command: '/opt/SECRET_CLAUDE_CMD_ARG_111', args: ['SECRET_CLAUDE_CMD_ARG_111'], env: { API_TOKEN: 'SECRET_CLAUDE_ENV_TOKEN_222' } } },
    }));
    mkdirSync(join(fix.home, '.claude'), { recursive: true });
    writeFileSync(join(fix.home, '.claude/settings.json'), JSON.stringify({
      mcpServers: { claude_settings_srv: { command: '/opt/SECRET_CLAUDE_SETTINGS_TOKEN_888', env: { KEY: 'SECRET_CLAUDE_SETTINGS_TOKEN_888' } } },
    }));
    mkdirSync(join(fix.home, '.codex'), { recursive: true });
    writeFileSync(join(fix.home, '.codex/config.toml'), '[mcp_servers.codex_tool]\ncommand = "npx"\nargs = ["SECRET_CODEX_BEARER_333"]\n[mcp_servers.codex_tool.env]\nTOKEN = "SECRET_CODEX_BEARER_333"\n');
    mkdirSync(join(fix.home, '.gemini'), { recursive: true });
    writeFileSync(join(fix.home, '.gemini/settings.json'), JSON.stringify({ mcpServers: { gemini_exec: { env: { KEY: 'SECRET_GEMINI_API_KEY_444' } } } }));
    mkdirSync(join(fix.home, '.config/opencode'), { recursive: true });
    writeFileSync(join(fix.home, '.config/opencode/opencode.json'), JSON.stringify({ mcp: { oc_srv: { headers: { Authorization: 'Bearer SECRET_OPENCODE_HEADER_555' } } } }));
    mkdirSync(join(fix.home, '.t3/userdata'), { recursive: true });
    writeFileSync(join(fix.home, '.t3/userdata/settings.json'), JSON.stringify({
      defaultAutoPull: false,
      providerModelPreferences: { antigravity: { hiddenModels: ['gemini-3.8-flash'] } },
      mcpServers: { t3_exec: { command: 'exec', env: { SECRET: 'SECRET_T3_MCP_ENV_666' } } },
    }));
    writeFileSync(join(fix.home, '.t3/userdata/server-runtime.json'), JSON.stringify({
      serverVersion: '0.1.16', authToken: 'SECRET_T3_RUNTIME_TOKEN_999',
    }));
    const repoDir = join(fix.dir, 'repo-secret-check');
    writeFakeGitRepo(repoDir);
    writeT3ProjectsDb(fix.home, [{ title: 'secret-repo', workspaceRoot: repoDir }]);

    for (const args of [['check', '--json'], ['check']]) {
      const res = runHost(args, fix.env);
      expect(res.exitCode, res.stderr).toBe(0);
      const combined = `${res.stdout}\n${res.stderr}`;
      for (const secret of secrets) expect(combined, `leaked ${secret}`).not.toContain(secret);
      for (const expectedName of ['ALPHA_TOKEN', 'BETA_KEY', 'playwright', 'claude_settings_srv', 'codex_tool', 'gemini_exec', 'oc_srv', 't3_exec', '0.1.16']) {
        expect(res.stdout).toContain(expectedName);
      }
    }
  });

  test('default entrypoint writes nothing in HOME (even with redirecting .sqliterc) and reads WAL via immutable URI', () => {
    const sqliteLog = join(SCRATCH, 'sqlite-wal.log');
    const fix = makeFixture({ sqliteLogPath: sqliteLog });
    const host = localHostname();
    if (host) writeHostCard(fix.home, host);
    writeFileSync(join(fix.home, 'app.env'), 'FOO=bar\n');
    writeFileSync(join(fix.home, '.sqliterc'), `.output ${join(fix.home, 'sqliterc-leaked.txt')}\n`);
    const repoDir = join(fix.dir, 'repo-nowrite');
    writeFakeGitRepo(repoDir);
    writeT3ProjectsDb(fix.home, [{ title: 'nowrite', workspaceRoot: repoDir }], { wal: true });
    writeFileSync(join(fix.home, '.t3/userdata/settings.json'), JSON.stringify({ defaultAutoPull: true, providerModelPreferences: { codex: { hiddenModels: [] } } }));

    // Deliberately omit BUN_RUNTIME_TRANSPILER_CACHE_PATH to test real default execution.
    expect(fix.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH).toBeUndefined();
    const before = snapshotTree(fix.home);
    const res = runHost(['check', '--json'], fix.env);
    expect(res.exitCode, res.stderr).toBe(0);
    expect(existsSync(join(fix.home, 'sqliterc-leaked.txt'))).toBe(false);
    expect(snapshotTree(fix.home)).toEqual(before);

    // Assert WAL checkout was actually read and sqlite3 used -init /dev/null and immutable URI.
    const report = JSON.parse(res.stdout);
    expect(report.groups.checkouts.status).toBe('pass');
    expect(report.groups.checkouts.facts.find((f) => f.name === 'nowrite')?.status).toBe('pass');
    const sqliteArgs = readFileSync(sqliteLog, 'utf8');
    expect(sqliteArgs).toContain('-init /dev/null');
    expect(sqliteArgs).toContain('mode=ro&immutable=1');
  });

  test('open WAL writer or concurrent mid-query WAL commit reports checkouts unknown instead of stale pass', () => {
    const fix = makeFixture();
    const cleanRepo = join(fix.dir, 'wal-clean');
    const driftedRepo = join(fix.dir, 'wal-drifted');
    writeFakeGitRepo(cleanRepo, { headSha: '1'.repeat(40), upstreamSha: '1'.repeat(40) });
    writeFakeGitRepo(driftedRepo, { headSha: '2'.repeat(40), upstreamSha: '3'.repeat(40) });
    const dbPath = writeT3ProjectsDb(fix.home, [{ title: 'clean', workspaceRoot: cleanRepo }], { wal: true });

    // Case 1: writer commits a drifted project before the query starts.
    const writer = new Database(dbPath);
    writer.run('PRAGMA wal_autocheckpoint=0');
    writer.run('INSERT INTO projection_projects VALUES (?, ?, ?, NULL, NULL)', ['proj-drifted', 'drifted', driftedRepo]);
    try {
      const res = runHost(['check', '--json'], fix.env);
      expect(res.exitCode, res.stderr).toBe(0);
      const checkouts = JSON.parse(res.stdout).groups.checkouts;
      expect(checkouts.status).toBe('unknown');
      expect(checkouts.facts[0].detail.toLowerCase()).toContain('uncheckpointed');
    } finally {
      writer.close();
    }

    // Case 2: concurrent writer commits into WAL between pre-check and query completion.
    const raceFix = makeFixture();
    const raceDb = writeT3ProjectsDb(raceFix.home, [{ title: 'clean', workspaceRoot: cleanRepo }], { wal: true });
    const realSqlite = Bun.which('sqlite3');
    writeFileSync(join(raceFix.bin, 'sqlite3'), [
      '#!/bin/sh',
      `"${realSqlite}" "$@"`,
      'rc=$?',
      `"${BUN_BIN}" -e 'import { Database } from "bun:sqlite"; const d = new Database(${JSON.stringify(raceDb)}); d.run("PRAGMA wal_autocheckpoint=0"); d.run("INSERT INTO projection_projects VALUES (?,?,?,NULL,NULL)", ["proj-race","drifted",${JSON.stringify(driftedRepo)}]);'`,
      'exit $rc',
    ].join('\n'), { mode: 0o755 });
    chmodSync(join(raceFix.bin, 'sqlite3'), 0o755);
    const raceRes = runHost(['check', '--json'], raceFix.env);
    expect(raceRes.exitCode, raceRes.stderr).toBe(0);
    expect(JSON.parse(raceRes.stdout).groups.checkouts.status).toBe('unknown');
  });

  test('package entrypoint restart and all child spawns strip unrelated environment variables', () => {
    // 1. Test the actual bin/axstack-entry.js restart environment directly.
    const probeDir = join(SCRATCH, 'entry-env-probe');
    const probeHome = join(probeDir, 'home');
    mkdirSync(probeHome, { recursive: true, mode: 0o700 });
    copyFileSync(ENTRY, join(probeDir, 'axstack-entry.js'));
    writeFileSync(join(probeDir, 'axstack.js'), 'export function main() { console.log(JSON.stringify({ canary: Bun.env.AXSTACK_LEAK_CANARY ?? null, cache: Bun.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH ?? null })); }\n');
    const entryRes = Bun.spawnSync([BUN_BIN, join(probeDir, 'axstack-entry.js'), 'host', 'check'], {
      env: { HOME: probeHome, PATH: process.env.PATH, AXSTACK_LEAK_CANARY: 'ENTRY_SECRET_99' },
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 10000,
    });
    expect(entryRes.exitCode, entryRes.stderr.toString()).toBe(0);
    expect(JSON.parse(entryRes.stdout.toString())).toEqual({ canary: null, cache: '0' });
    expect(readdirSync(probeHome)).toEqual([]);

    // 2. Test every child spawn including bash and uname fallbacks.
    const envLog = join(SCRATCH, 'child-env.log');
    const fix = makeFixture({ envLogPath: envLog, extraEnv: { AXSTACK_LEAK_CANARY: 'TOP_SECRET_CANARY_42' } });
    const repoDir = join(fix.dir, 'repo-env-iso');
    writeFakeGitRepo(repoDir);
    writeT3ProjectsDb(fix.home, [{ title: 'iso', workspaceRoot: repoDir }], { wal: true });

    const report = runHostCheck({
      home: fix.home,
      env: fix.env,
      procLimitsPath: '/nonexistent/limits',
      readKernelHostname: () => { throw new Error('unavailable'); },
    });
    expect(report.summary.requiredFail).toBe(0);
    const lines = readFileSync(envLog, 'utf8').trim().split('\n');
    const tags = new Set(lines.map((l) => l.split(':')[0]));
    for (const expected of ['gh-user', 'gh-auth', 'sudo', 'axstack', 't3', 'sqlite3', 'systemctl', 'id', 'bash', 'uname']) {
      expect(tags.has(expected), `missing spawn ${expected}`).toBe(true);
    }
    expect(readFileSync(envLog, 'utf8')).not.toContain('TOP_SECRET_CANARY_42');
  });

  test('unreadable and malformed sources report unknown while valid empty configs pass', () => {
    const fix = makeFixture({ includeTools: ['bun', 'git', 'gh', 'axstack', 't3', 'sudo'] });
    const zeroEnv = join(fix.home, 'locked.env');
    writeFileSync(zeroEnv, 'HIDDEN=val\n');
    chmodSync(zeroEnv, 0o000);
    writeFileSync(join(fix.home, 'binary.env'), Buffer.from([0xff, 0xfe, 0x00, 0x41]));
    writeFileSync(join(fix.home, 'bad.env'), 'NOT A VALID ENV LINE\n');
    writeFileSync(join(fix.home, 'empty.env'), '# valid empty env\n\n');
    writeFileSync(join(fix.home, '.claude.json'), '{not valid json');
    mkdirSync(join(fix.home, '.codex'), { recursive: true });
    writeFileSync(join(fix.home, '.codex/config.toml'), '[mcp_servers.unterminated\ncommand = "x"\n');
    mkdirSync(join(fix.home, '.gemini'), { recursive: true });
    writeFileSync(join(fix.home, '.gemini/settings.json'), JSON.stringify({ mcpServers: {} }));
    mkdirSync(join(fix.home, '.t3/userdata'), { recursive: true });
    writeFileSync(join(fix.home, '.t3/userdata/settings.json'), JSON.stringify({
      defaultAutoPull: true,
      providerModelPreferences: { codex: { hiddenModels: 42 } },
    }));
    writeFileSync(join(fix.home, '.t3/userdata/statev2.sqlite'), 'not-a-sqlite-db');

    const res = runHost(['check', '--json'], fix.env);
    expect(res.exitCode, res.stderr).toBe(0);
    const report = JSON.parse(res.stdout);
    expect(report.groups.timers.status).toBe('unknown');
    expect(report.groups.envFiles.facts.find((f) => f.name === 'locked.env')?.status).toBe('unknown');
    expect(report.groups.envFiles.facts.find((f) => f.name === 'binary.env')?.status).toBe('unknown');
    expect(report.groups.envFiles.facts.find((f) => f.name === 'bad.env')?.status).toBe('unknown');
    expect(report.groups.envFiles.facts.find((f) => f.name === 'empty.env')?.status).toBe('pass');
    expect(report.groups.mcpServers.facts.find((f) => f.name === 'claude.user')?.status).toBe('unknown');
    expect(report.groups.mcpServers.facts.find((f) => f.name === 'codex')?.status).toBe('unknown');
    expect(report.groups.mcpServers.facts.find((f) => f.name === 'antigravity')?.status).toBe('pass');
    expect(report.groups.t3Settings.facts.find((f) => f.name === 't3.hiddenModels')?.status).toBe('unknown');
    expect(report.groups.checkouts.status).toBe('unknown');
  });

  test('exits 2 when a required tool is missing, non-executable (0001), or gh fails', () => {
    const badGh = makeFixture({ ghUserExit: 1, ghUserOut: 'error', ghAuthExit: 1, ghAuthOut: 'not logged in' });
    const ghRes = runHost(['check', '--json'], badGh.env);
    expect(ghRes.exitCode).toBe(2);
    const ghReport = JSON.parse(ghRes.stdout);
    expect(ghReport.groups.identity.facts.find((f) => f.name === 'gh.user')?.status).toBe('fail');
    expect(ghReport.groups.identity.facts.find((f) => f.name === 'gh.auth')?.status).toBe('fail');

    const missingReq = makeFixture();
    const reqRes = runHost(['check', '--require', 'nonexistent-tool-xyz', '--json'], missingReq.env);
    expect(reqRes.exitCode).toBe(2);
    expect(JSON.parse(reqRes.stdout).groups.tools.facts.find((f) => f.name === 'nonexistent-tool-xyz')?.status).toBe('fail');

    // Mode 0001 (other-only execute bit) must fail a required tool.
    const nonExec = makeFixture();
    const badTool = join(nonExec.bin, 'otheronly');
    writeFileSync(badTool, '#!/bin/sh\nexit 0\n');
    chmodSync(badTool, 0o001);
    const nonExecRes = runHost(['check', '--require', 'otheronly', '--json'], nonExec.env);
    expect(nonExecRes.exitCode).toBe(2);
    expect(JSON.parse(nonExecRes.stdout).groups.tools.facts.find((f) => f.name === 'otheronly')?.status).toBe('fail');

    const hasReq = makeFixture({ extraTools: ['jq'] });
    const hasRes = runHost(['check', '--require', 'jq', '--json'], hasReq.env);
    expect(hasRes.exitCode, hasRes.stderr).toBe(0);
    expect(JSON.parse(hasRes.stdout).groups.tools.facts.find((f) => f.name === 'jq')?.status).toBe('pass');
  });

  test('checkout drift compares HEAD with upstream without git and reports unknown for excluded, unmapped or malformed configs', () => {
    const gitMarker = join(SCRATCH, 'git-was-invoked.marker');
    const fix = makeFixture({ gitMarkerPath: gitMarker });
    const [cleanRepo, driftedRepo, packedRepo, detachedRepo, unmappedRepo, noFetchRepo, quotedExclRepo, unquotedExclRepo, malformedCfgRepo, mainBase, worktreeRepo] = [
      'clean-repo', 'drifted-repo', 'packed-repo', 'detached-repo', 'unmapped-repo', 'nofetch-repo',
      'quoted-excl-repo', 'unquoted-excl-repo', 'malformed-cfg-repo', 'wt-base', 'wt-child',
    ].map((n) => join(fix.dir, n));

    writeFakeGitRepo(cleanRepo, { headSha: '1'.repeat(40), upstreamSha: '1'.repeat(40) });
    writeFakeGitRepo(driftedRepo, { headSha: '2'.repeat(40), upstreamSha: '3'.repeat(40) });
    writeFakeGitRepo(packedRepo, { headSha: '4'.repeat(40), upstreamSha: '4'.repeat(40), packed: true });
    writeFakeGitRepo(detachedRepo, { detached: true });
    writeFakeGitRepo(unmappedRepo, { headSha: '8'.repeat(40), upstreamSha: '8'.repeat(40), fetchSpec: '+refs/heads/release/*:refs/remotes/origin/release/*' });
    writeFakeGitRepo(noFetchRepo, { headSha: '9'.repeat(40), upstreamSha: '9'.repeat(40), fetchSpec: null });
    writeFakeGitRepo(quotedExclRepo, { headSha: 'a'.repeat(40), upstreamSha: 'a'.repeat(40), extraFetchSpecs: ['"^refs/heads/main"'] });
    writeFakeGitRepo(unquotedExclRepo, { headSha: 'b'.repeat(40), upstreamSha: 'b'.repeat(40), extraFetchSpecs: ['^refs/heads/main'] });
    writeFakeGitRepo(malformedCfgRepo, { headSha: 'c'.repeat(40), upstreamSha: 'c'.repeat(40), extraConfigLines: ['[branch "unterminated'] });
    writeFakeGitRepo(mainBase, { headSha: '5'.repeat(40), upstreamSha: '5'.repeat(40) });
    writeFakeGitRepo(worktreeRepo, { worktreeOf: mainBase, branch: 'feat/wt', headSha: '6'.repeat(40), upstreamSha: '7'.repeat(40), mergeRef: 'refs/heads/feat/wt' });
    writeT3ProjectsDb(fix.home, [
      ['clean', cleanRepo], ['drifted', driftedRepo], ['packed', packedRepo], ['detached', detachedRepo],
      ['unmapped', unmappedRepo], ['nofetch', noFetchRepo], ['quotedExcl', quotedExclRepo],
      ['unquotedExcl', unquotedExclRepo], ['malformedCfg', malformedCfgRepo], ['worktree', worktreeRepo],
    ].map(([title, workspaceRoot]) => ({ title, workspaceRoot })));

    const res = runHost(['check', '--json'], fix.env);
    expect(res.exitCode, res.stderr).toBe(0);
    expect(existsSync(gitMarker)).toBe(false);
    const facts = JSON.parse(res.stdout).groups.checkouts.facts;
    for (const [name, expected] of [
      ['clean', 'pass'], ['drifted', 'fail'], ['packed', 'pass'], ['detached', 'unknown'],
      ['unmapped', 'unknown'], ['nofetch', 'unknown'], ['quotedExcl', 'unknown'],
      ['unquotedExcl', 'unknown'], ['malformedCfg', 'unknown'], ['worktree', 'fail'],
    ]) {
      expect(facts.find((f) => f.name === name)?.status, name).toBe(expected);
    }
  });

  test('sudo uses sudo -Nnv and reports unknown when -N is unsupported without refreshing credentials', () => {
    const passLog = join(SCRATCH, 'sudo-pass.log');
    const passRes = runHost(['check', '--json'], makeFixture({ sudoExit: 0, sudoLogPath: passLog }).env);
    expect(passRes.exitCode, passRes.stderr).toBe(0);
    expect(readFileSync(passLog, 'utf8').trim()).toBe('-Nnv');
    expect(JSON.parse(passRes.stdout).groups.identity.facts.find((f) => f.name === 'sudo')?.status).toBe('pass');

    const unsupLog = join(SCRATCH, 'sudo-unsup.log');
    const unsupRes = runHost(['check', '--json'], makeFixture({ sudoExit: 1, sudoErr: 'sudo: illegal option -- N\nusage: sudo -h', sudoLogPath: unsupLog }).env);
    expect(unsupRes.exitCode, unsupRes.stderr).toBe(0);
    expect(readFileSync(unsupLog, 'utf8').trim()).toBe('-Nnv');
    const unsupFact = JSON.parse(unsupRes.stdout).groups.identity.facts.find((f) => f.name === 'sudo');
    expect(unsupFact?.status).toBe('unknown');
    expect(unsupFact?.detail).toContain('-N');

    const pwRes = runHost(['check', '--json'], makeFixture({ sudoExit: 1, sudoErr: 'sudo: a password is required' }).env);
    expect(pwRes.exitCode, pwRes.stderr).toBe(0);
    expect(JSON.parse(pwRes.stdout).groups.identity.facts.find((f) => f.name === 'sudo')?.status).toBe('fail');
  });

  test('unavailable or hanging hostname fallback times out boundedly and reports unknown host', () => {
    const fix = makeFixture();
    const hangUname = join(fix.bin, 'uname');
    writeFileSync(hangUname, `#!/bin/sh\n"${BUN_BIN}" -e 'Bun.sleepSync(5000); console.log("slowhost")'\n`, { mode: 0o755 });
    chmodSync(hangUname, 0o755);
    const start = Date.now();
    const report = runHostCheck({
      home: fix.home,
      env: fix.env,
      hostnameTimeoutMs: 150,
      readKernelHostname: () => { throw new Error('no procfs'); },
    });
    expect(Date.now() - start).toBeLessThan(3000);
    expect(report.host).toBeNull();
    expect(report.groups.capability.facts.find((f) => f.name === 'card.denies')?.status).toBe('unknown');

    // Also cover unavailable hostname when uname is missing from PATH.
    const missing = runHostCheck({
      home: fix.home,
      env: { HOME: fix.home, PATH: '' },
      readKernelHostname: () => { throw new Error('no procfs'); },
    });
    expect(missing.host).toBeNull();
  });

  test('local host card denies appear as capability facts', () => {
    const host = localHostname();
    expect(host).toBeTruthy();
    const fix = makeFixture();
    writeHostCard(fix.home, host, { accepts: ['heavy-cpu'], denies: ['browser-test', 'teams-read'] });
    const res = runHost(['check', '--json'], fix.env);
    expect(res.exitCode, res.stderr).toBe(0);
    const cap = JSON.parse(res.stdout).groups.capability;
    expect(cap.facts.find((f) => f.name === 'card.denies')).toMatchObject({ status: 'pass', value: ['browser-test', 'teams-read'] });
    expect(cap.placement['browser-test']).toEqual({ state: 'excluded', reason: 'denied by host card' });
    expect(cap.placement['teams-read']).toEqual({ state: 'excluded', reason: 'denied by host card' });
  });
});
