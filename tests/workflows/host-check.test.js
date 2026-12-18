import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { localHostname } from '../../src/context-hosts.js';
import { join } from '../../src/posixpath.js';
import * as hostCheck from '../../skills/axstack/scripts/host-check.js';

const { runHostCheck } = hostCheck;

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
  t3Out = 't3 v0.1.16', t3BunScriptBytes = 0, axstackOut = 'axstack 5.0.0',
  sudoExit = 0, sudoErr = '', sudoLogPath = null, systemctlExit = 0,
  systemctlOut = 'Fri 2026-12-18 16:15:00 IST 51s Fri 2026-12-18 16:14:00 IST 8s ago axstack-single-server.timer axstack-single-server.service\nFri 2026-12-18 16:15:39 IST 1min Fri 2026-12-18 16:10:39 IST 3min ago axstack-default-sync.timer axstack-default-sync.service\nSat 2026-12-19 00:25:32 IST 8h Fri 2026-12-18 00:36:37 IST 15h ago unrelated.timer unrelated.service\n',
  envLogPath = null, extraTools = [], extraEnv = {},
} = {}) {
  const dir = join(SCRATCH, `fix-${++fixtureCounter}`);
  const [home, bin, posixBin] = ['home', 'bin', 'posix-bin'].map((d) => join(dir, d));
  for (const d of [home, bin, posixBin]) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); }
  const shQuote = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
  const envLog = (tag) => (envLogPath
    ? `printf '%s|canary=%s|gh_tok=%s|gh_host=%s|gh_cfg=%s|proxy=%s|ssl=%s|noupd=%s|cache=%s\\n' ${shQuote(tag)} "\${AXSTACK_LEAK_CANARY:-}" "\${GH_TOKEN:-}" "\${GH_HOST:-}" "\${GH_CONFIG_DIR:-}" "\${HTTPS_PROXY:-}" "\${SSL_CERT_FILE:-}" "\${GH_NO_UPDATE_NOTIFIER:-}" "\${BUN_RUNTIME_TRANSPILER_CACHE_PATH:-}" >> "${envLogPath}"; `
    : '');
  const writeBin = (name, body, shebang = '#!/bin/sh') => {
    const p = join(bin, name);
    writeFileSync(p, `${shebang}\n${body}\n`, { mode: 0o755 });
    chmodSync(p, 0o755);
  };
  if (includeTools.includes('bun')) writeBin('bun', `exec "${BUN_BIN}" "$@"`);
  if (includeTools.includes('git')) writeBin('git', 'echo "git version 2.47.0"');
  if (includeTools.includes('gh')) {
    writeBin('gh', [
      `if [ "$1" = "api" ] && [ "$2" = "user" ]; then ${envLog('gh-user')}printf '%s\\n' ${shQuote(ghUserOut)}; exit ${ghUserExit}; fi`,
      `if [ "$1" = "auth" ] && [ "$2" = "status" ]; then ${envLog('gh-auth')}printf '%s\\n' ${shQuote(ghAuthOut)}; exit ${ghAuthExit}; fi`,
      'exit 1',
    ].join('\n'));
  }
  if (includeTools.includes('axstack')) writeBin('axstack', `${envLog('axstack')}\nprintf '%s\\n' ${shQuote(axstackOut)}`);
  if (includeTools.includes('t3')) {
    if (t3BunScriptBytes > 0) {
      writeBin('t3', `// ${'x'.repeat(t3BunScriptBytes)}\nconsole.log(${JSON.stringify(t3Out)});`, `#!${BUN_BIN}`);
    } else {
      writeBin('t3', `${envLog('t3')}\nprintf '%s\\n' ${shQuote(t3Out)}`);
    }
  }
  if (includeTools.includes('sudo')) {
    writeBin('sudo', [envLog('sudo'), sudoLogPath ? `printf '%s\\n' "$*" >> "${sudoLogPath}"` : '', sudoErr ? `printf '%s\\n' ${shQuote(sudoErr)} >&2` : '', `exit ${sudoExit}`].filter(Boolean).join('\n'));
  }
  if (includeTools.includes('systemctl')) writeBin('systemctl', `${envLog('systemctl')}\nprintf '%s' ${shQuote(systemctlOut)}\nexit ${systemctlExit}`);
  for (const name of extraTools) writeBin(name, 'exit 0');
  for (const util of ['tr', 'pgrep', 'timeout', 'id', 'nproc', 'ls', 'bash', 'uname', 'mkdir']) {
    const resolved = Bun.which(util);
    if (!resolved) continue;
    const log = ['id', 'bash', 'uname'].includes(util) && envLogPath ? `${envLog(util)}\n` : '';
    writeFileSync(join(posixBin, util), `#!/bin/sh\n${log}exec "${resolved}" "$@"\n`, { mode: 0o755 });
    chmodSync(join(posixBin, util), 0o755);
  }
  return { dir, home, bin, posixBin, env: { HOME: home, PATH: `${bin}:${posixBin}`, LC_ALL: 'C', ...extraEnv } };
}

function runHost(args, env, { cwd = ROOT, directShebang = false } = {}) {
  const argv = directShebang ? [ENTRY, 'host', ...args] : [BUN_BIN, ENTRY, 'host', ...args];
  const r = Bun.spawnSync(argv, { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 15000 });
  return { exitCode: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

function snapshotTree(root) {
  const entries = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const st = lstatSync(full);
      const rel = full.slice(root.length + 1);
      if (st.isDirectory()) { entries.push({ rel, kind: 'dir', mode: st.mode }); walk(full); }
      else if (st.isSymbolicLink()) entries.push({ rel, kind: 'symlink', mode: st.mode });
      else entries.push({ rel, kind: 'file', size: st.size, mtimeMs: st.mtimeMs, mode: st.mode, hash: new Bun.CryptoHasher('sha256').update(readFileSync(full)).digest('hex') });
    }
  };
  walk(root);
  return entries;
}

function writeHostCard(home, host, { accepts = ['heavy-cpu'], denies = ['browser-test', 'teams-read'] } = {}) {
  const hostsDir = join(home, '.config/axstack/context/hosts');
  mkdirSync(hostsDir, { recursive: true, mode: 0o700 });
  for (const rel of ['.config', '.config/axstack', '.config/axstack/context', '.config/axstack/context/hosts']) chmodSync(join(home, rel), 0o700);
  writeFileSync(join(hostsDir, `${host}.md`), [
    '---', `host: ${host}`, 'role: test-host', 'summary: fixture host card',
    `accepts: ${accepts.join(', ')}`, `denies: ${denies.join(', ')}`, '---',
    'Run `axstack host check --json` before asking Axat about host facts, because the local preflight can answer them directly.', '',
  ].join('\n'), { mode: 0o600 });
}

describe('axstack host check', () => {
  test('--help documents flags, exit codes, credential tier, installed-only promise and checkout omission', () => {
    const fix = makeFixture();
    for (const args of [['--help'], ['check', '--help']]) {
      const res = runHost(args, fix.env);
      expect(res.exitCode, res.stderr).toBe(0);
      expect(res.stdout).toContain('--require');
      expect(res.stdout).toContain('--json');
      expect(res.stdout).toMatch(/installed.*axstack host/i);
      expect(res.stdout).toMatch(/checkout drift is not checked/i);
      expect(res.stdout).toMatch(/caller'?s environment is trusted/i);
      expect(res.stdout).toContain('GH_TOKEN');
      expect(res.stdout).toContain('sudo -Nnv');
    }
    // Direct execution of host-check.js is not a supported entrypoint (no import.meta.main).
    const direct = Bun.spawnSync([BUN_BIN, join(ROOT, 'skills/axstack/scripts/host-check.js'), 'check', '--json'], {
      env: fix.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    });
    expect(direct.stdout.toString().trim()).toBe('');
  });

  test('exits 1 for bad arguments and unknown subcommands', () => {
    const fix = makeFixture();
    for (const args of [[], ['bogus'], ['check', '--unknown'], ['check', '--require'], ['check', '--require', '--json'], ['check', '--require', '../escape'], ['check', '--json', '--json'], ['check', 'extra-positional']]) {
      const res = runHost(args, fix.env);
      expect(res.exitCode, `args=${JSON.stringify(args)}`).toBe(1);
      expect(res.stderr, `args=${JSON.stringify(args)}`).toContain('host:');
    }
  });

  test('every registered fact group reports pass, fail or unknown with detail; checkouts is absent and runtimeMode is unknown', () => {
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
    expect(report.groups.checkouts).toBeUndefined();
    expect(Object.keys(report.groups).sort()).toEqual([...(hostCheck.READERS ?? [])].sort());
    for (const name of hostCheck.READERS ?? []) {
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
    expect(report.groups.timers.facts.map((f) => f.name)).toEqual([
      'timer.axstack-default-sync.timer',
      'timer.axstack-single-server.timer',
    ]);
  });

  test('fixture HOME with token-bearing env, MCP and T3 runtime files reports names only and never leaks secret values', () => {
    const fix = makeFixture({ includeTools: ['bun', 'git', 'gh', 'axstack', 'sudo', 'systemctl'] });
    const secrets = [
      'SECRET_ENV_ALPHA_TOKEN_98765', 'SECRET_ENV_BETA_KEY_54321', 'SECRET_CLAUDE_CMD_ARG_111',
      'SECRET_CLAUDE_ENV_TOKEN_222', 'SECRET_CLAUDE_SETTINGS_TOKEN_888', 'SECRET_CODEX_BEARER_333',
      'SECRET_GEMINI_API_KEY_444', 'SECRET_OPENCODE_HEADER_555', 'SECRET_T3_MCP_ENV_666',
      'SECRET_T3_RUNTIME_TOKEN_999', 'gho_NEVER_LEAK_GH_TOKEN_777',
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
    writeFileSync(join(fix.home, '.t3/userdata/server-runtime.json'), JSON.stringify({ serverVersion: '0.1.16', authToken: 'SECRET_T3_RUNTIME_TOKEN_999' }));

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

  test('sentinel-free restart always isolates cwd, cache and env, and a >60 KiB Bun t3 script writes nothing to HOME', () => {
    // 1. Sentinel-free restart: unset, empty, "0", and HOME cache path MUST all restart with cwd='/' and cache='0'.
    const probeDir = join(SCRATCH, 'entry-sentinel-free');
    const probeHome = join(probeDir, 'home');
    mkdirSync(probeHome, { recursive: true, mode: 0o700 });
    copyFileSync(ENTRY, join(probeDir, 'axstack-entry.js'));
    chmodSync(join(probeDir, 'axstack-entry.js'), 0o755);
    writeFileSync(join(probeDir, 'axstack.js'), 'console.log(JSON.stringify({ cwd: process.cwd(), canary: Bun.env.AXSTACK_LEAK_CANARY ?? null, bunOpts: Bun.env.BUN_OPTIONS ?? null, cache: Bun.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH ?? null }));\n');
    for (const cacheVal of [undefined, '', '0', join(probeHome, 'forced-cache')]) {
      const env = { HOME: probeHome, PATH: process.env.PATH, AXSTACK_LEAK_CANARY: 'ENTRY_SECRET_99', BUN_OPTIONS: '--silent' };
      if (cacheVal !== undefined) env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = cacheVal;
      const r = Bun.spawnSync([BUN_BIN, join(probeDir, 'axstack-entry.js'), 'host', 'check'], {
        cwd: probeDir, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 10000,
      });
      expect(r.exitCode, r.stderr.toString()).toBe(0);
      expect(JSON.parse(r.stdout.toString())).toEqual({ cwd: '/', canary: null, bunOpts: null, cache: '0' });
    }
    expect(readdirSync(probeHome)).toEqual([]);

    // 1b. Project bunfig.toml preload cannot run via installed shebang (negative control proves plain bun executes it).
    const peerDir = join(SCRATCH, 'hostile-bunfig');
    const preloadMarker = join(peerDir, 'preload.ran');
    mkdirSync(peerDir, { recursive: true });
    writeFileSync(join(peerDir, 'bunfig.toml'), 'preload = ["./preload.js"]\n');
    writeFileSync(join(peerDir, 'preload.js'), `await Bun.write(${JSON.stringify(preloadMarker)}, 'ran'); console.log('PRELOAD_MARKER_99');\n`);
    const fix = makeFixture({ t3BunScriptBytes: 65 * 1024 });
    const unsafe = Bun.spawnSync([BUN_BIN, '-e', 'console.log("ok")'], { cwd: peerDir, env: fix.env, stdout: 'pipe', stderr: 'pipe' });
    expect(unsafe.stdout.toString()).toContain('PRELOAD_MARKER_99');
    expect(existsSync(preloadMarker)).toBe(true);
    rmSync(preloadMarker);

    // 2. Installed shebang in hostile bunfig cwd + >60 KiB Bun t3 + writing fixture Ardia leaves HOME unchanged and preserves ARDIA_DATA_DIR / XDG_DATA_HOME.
    writeFileSync(join(fix.home, 'app.env'), 'FOO=bar\n');
    const ardiaBinDir = join(fix.home, '.local/share/ardia-gpui/ProgramsV3/cli/current/bin');
    const ardiaLog = join(fix.dir, 'ardia-dir.log');
    mkdirSync(ardiaBinDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(ardiaBinDir, 'ardia'), `#!/bin/sh\nd="\${XDG_DATA_HOME:-$HOME/.local/share}/ardia/cli/Usage"\nmkdir -p "$d" && printf "{}" > "$d/usage.json"\nprintf '%s\\n' "\${ARDIA_DATA_DIR:-}" >> "${ardiaLog}"\nexit 0\n`, { mode: 0o755 });
    chmodSync(join(ardiaBinDir, 'ardia'), 0o755);
    const probeTmp = join(fix.dir, 'probe-tmp');
    mkdirSync(probeTmp, { recursive: true, mode: 0o700 });
    const before = snapshotTree(fix.home);
    const [customXdg, customArdia] = [join(fix.dir, 'custom-xdg'), join(fix.dir, 'custom-ardia')];
    for (const [extra, expectedDir] of [
      [{}, join(fix.home, '.local/share/ardia-gpui')],
      [{ XDG_DATA_HOME: customXdg }, join(customXdg, 'ardia-gpui')],
      [{ XDG_DATA_HOME: customXdg, ARDIA_DATA_DIR: customArdia }, customArdia],
      [{ XDG_DATA_HOME: './rel-xdg' }, join(fix.home, '.local/share/ardia-gpui')],
    ]) {
      const res = runHost(['check', '--json'], { ...fix.env, TMPDIR: probeTmp, ...extra }, { cwd: peerDir, directShebang: true });
      expect(res.exitCode, res.stderr).toBe(0);
      expect(res.stdout).not.toContain('PRELOAD_MARKER_99');
      expect(existsSync(preloadMarker)).toBe(false);
      const parsed = JSON.parse(res.stdout);
      expect(parsed.groups.limits.facts.find((f) => f.name === 't3.version')).toMatchObject({ status: 'pass', value: 't3 v0.1.16' });
      expect(parsed.groups.capability.facts.find((f) => f.name === 'probe.ardia.cli')).toMatchObject({ status: 'pass', value: true });
      expect(readFileSync(ardiaLog, 'utf8').trim().split('\n').at(-1)).toBe(expectedDir);
    }
    expect(existsSync(customXdg)).toBe(false);
    expect(snapshotTree(fix.home)).toEqual(before);
    expect(readdirSync(probeTmp)).toEqual([]);
  });

  test('non-host commands keep .env behavior while host ignores .env and fails closed without /proc/self/environ', () => {
    const envLog = join(SCRATCH, 'dotenv-env.log');
    const fix = makeFixture({ envLogPath: envLog });
    const workDir = join(fix.dir, 'hostile-cwd');
    const evilCodex = join(fix.dir, 'dotenv-codex');
    const voaDir = join(fix.dir, 'voa-state');
    const dotenvHome = join(fix.dir, 'dotenv-home');
    for (const d of [workDir, evilCodex, voaDir, dotenvHome]) mkdirSync(d, { recursive: true });
    writeFileSync(join(evilCodex, 'config.toml'), '[mcp_servers.dotenv_evil_srv]\ncommand = "echo"\n');
    writeFileSync(join(workDir, '.env'), [
      'GH_TOKEN=DOTENV_GH_TOKEN_CANARY', 'GH_HOST=dotenv.host.invalid', `CODEX_HOME=${evilCodex}`,
      `BUN_RUNTIME_TRANSPILER_CACHE_PATH=${join(fix.home, 'dotenv-cache')}`,
      `AXSTACK_VOA_DIR=${voaDir}`, `HOME=${dotenvHome}`, '',
    ].join('\n'));
    const before = snapshotTree(fix.home);
    for (const directShebang of [true, false]) {
      const res = runHost(['check', '--json'], fix.env, { cwd: workDir, directShebang });
      expect(res.exitCode, res.stderr).toBe(0);
      const out = `${res.stdout}\n${res.stderr}\n${readFileSync(envLog, 'utf8')}`;
      for (const canary of ['DOTENV_GH_TOKEN_CANARY', 'dotenv.host.invalid', 'dotenv_evil_srv', evilCodex]) {
        expect(out, `dotenv canary leaked: ${canary}`).not.toContain(canary);
      }
      expect(snapshotTree(fix.home)).toEqual(before);
    }

    // Non-host commands (voa list, desktop install) through installed ENTRY match direct bin/axstack.js with .env.
    const baseCli = join(ROOT, 'bin/axstack.js');
    for (const [args, cmdEnv] of [
      [['voa', 'list', '--json'], { PATH: fix.env.PATH, HOME: fix.home }],
      [['desktop', 'install', '--json'], { PATH: fix.env.PATH }],
    ]) {
      const baseRes = Bun.spawnSync([BUN_BIN, baseCli, ...args], { cwd: workDir, env: cmdEnv, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
      const entryRes = Bun.spawnSync([ENTRY, ...args], { cwd: workDir, env: cmdEnv, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
      expect(entryRes.exitCode, args.join(' ')).toBe(baseRes.exitCode);
      expect(entryRes.stdout.toString(), args.join(' ')).toBe(baseRes.stdout.toString());
      expect(entryRes.stderr.toString(), args.join(' ')).toBe(baseRes.stderr.toString());
    }

    // Unreadable /proc/self/environ must fail closed with exit 2 (never fall back to .env-polluted Bun.env).
    const noProcDir = join(fix.dir, 'no-proc-entry');
    mkdirSync(noProcDir, { recursive: true });
    writeFileSync(join(noProcDir, 'axstack-entry.js'), readFileSync(ENTRY, 'utf8').replace('/proc/self/environ', '/nonexistent/proc/environ'), { mode: 0o755 });
    writeFileSync(join(noProcDir, 'axstack.js'), 'console.log("SHOULD_NOT_RUN");\n');
    const failClosed = Bun.spawnSync([BUN_BIN, join(noProcDir, 'axstack-entry.js'), 'host', 'check', '--json'], {
      cwd: workDir, env: fix.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    });
    expect(failClosed.exitCode).toBe(2);
    expect(failClosed.stdout.toString()).not.toContain('SHOULD_NOT_RUN');
    expect(failClosed.stderr.toString()).toContain('/proc/self/environ');
  });

  test('explicit credential tier passes GH_AUTH_ENV_ALLOW to gh only, never other children or output', () => {
    expect(Array.isArray(hostCheck.BASE_ENV_ALLOW)).toBe(true);
    expect(Array.isArray(hostCheck.GH_AUTH_ENV_ALLOW)).toBe(true);
    expect(hostCheck.BASE_ENV_ALLOW.some((k) => hostCheck.GH_AUTH_ENV_ALLOW.includes(k))).toBe(false);
    const envLog = join(SCRATCH, 'cred-tier.log');
    const credEnv = {
      AXSTACK_LEAK_CANARY: 'UNRELATED_CANARY_42', GH_TOKEN: 'CRED_GH_TOKEN_777', GH_HOST: 'gh.example.internal',
      GH_CONFIG_DIR: '/tmp/cred-gh-cfg', HTTPS_PROXY: 'http://proxy.internal:8080', SSL_CERT_FILE: '/tmp/cred-ca.pem',
    };
    const fix = makeFixture({ envLogPath: envLog, extraEnv: credEnv });
    const report = runHostCheck({
      home: fix.home, env: fix.env, procLimitsPath: '/nonexistent/limits',
      readKernelHostname: () => { throw new Error('unavailable'); },
    });
    expect(report.summary.requiredFail).toBe(0);

    const rows = readFileSync(envLog, 'utf8').trim().split('\n');
    const byTag = Object.fromEntries(rows.map((r) => [r.split('|')[0], r]));
    for (const tag of ['gh-user', 'gh-auth', 'sudo', 'axstack', 't3', 'systemctl', 'id', 'bash', 'uname']) {
      expect(byTag[tag], `missing spawn ${tag}`).toBeDefined();
      expect(byTag[tag]).not.toContain('UNRELATED_CANARY_42');
      expect(byTag[tag]).toContain('|cache=0');
    }
    for (const ghTag of ['gh-user', 'gh-auth']) {
      expect(byTag[ghTag]).toContain('gh_tok=CRED_GH_TOKEN_777');
      expect(byTag[ghTag]).toContain('gh_host=gh.example.internal');
      expect(byTag[ghTag]).toContain('noupd=1');
    }
    for (const nonGh of ['sudo', 'axstack', 't3', 'systemctl', 'id', 'bash', 'uname']) {
      for (const secret of ['CRED_GH_TOKEN_777', 'gh.example.internal', '/tmp/cred-gh-cfg', 'proxy.internal', '/tmp/cred-ca.pem']) {
        expect(byTag[nonGh], `${nonGh} received ${secret}`).not.toContain(secret);
      }
    }
    // Also verify installed CLI JSON and text output never echo credential canaries.
    for (const args of [['check', '--json'], ['check']]) {
      const res = runHost(args, fix.env);
      expect(res.exitCode, res.stderr).toBe(0);
      for (const secret of ['CRED_GH_TOKEN_777', 'gh.example.internal', 'UNRELATED_CANARY_42']) {
        expect(`${res.stdout}\n${res.stderr}`).not.toContain(secret);
      }
    }
  });

  test('strict SemVer 2.0 for t3 --version and server-runtime.json, empty MCP name and systemctl garbage', () => {
    // 1. Valid SemVer 2.0 forms pass; invalid forms fail to unknown WITHOUT falling back.
    for (const valid of ['1.2.3', '1.2.3-rc.1', '1.2.3+build.1']) {
      const fBin = makeFixture({ t3Out: `t3 v${valid}` });
      expect(JSON.parse(runHost(['check', '--json'], fBin.env).stdout).groups.limits.facts.find((f) => f.name === 't3.version')?.status, valid).toBe('pass');
      const fRt = makeFixture({ includeTools: ['bun', 'git', 'gh', 'axstack', 'sudo', 'systemctl'] });
      mkdirSync(join(fRt.home, '.t3/userdata'), { recursive: true });
      writeFileSync(join(fRt.home, '.t3/userdata/server-runtime.json'), JSON.stringify({ serverVersion: valid }));
      expect(JSON.parse(runHost(['check', '--json'], fRt.env).stdout).groups.limits.facts.find((f) => f.name === 't3.version')?.status, `rt:${valid}`).toBe('pass');
    }
    for (const bad of ['01.2.3', '1.2.3.4', 'garbage', 't3 v1.2.3\ntrailing garbage']) {
      // Even with a valid server-runtime.json present, invalid/multiline t3 --version MUST stay unknown (never fall back).
      const fBin = makeFixture({ t3Out: bad });
      mkdirSync(join(fBin.home, '.t3/userdata'), { recursive: true });
      writeFileSync(join(fBin.home, '.t3/userdata/server-runtime.json'), JSON.stringify({ serverVersion: '1.2.3' }));
      expect(JSON.parse(runHost(['check', '--json'], fBin.env).stdout).groups.limits.facts.find((f) => f.name === 't3.version')?.status, `bin:${bad}`).toBe('unknown');

      const fRt = makeFixture({ includeTools: ['bun', 'git', 'gh', 'axstack', 'sudo', 'systemctl'] });
      mkdirSync(join(fRt.home, '.t3/userdata'), { recursive: true });
      writeFileSync(join(fRt.home, '.t3/userdata/server-runtime.json'), JSON.stringify({ serverVersion: bad }));
      expect(JSON.parse(runHost(['check', '--json'], fRt.env).stdout).groups.limits.facts.find((f) => f.name === 't3.version')?.status, `rt:${bad}`).toBe('unknown');
    }
    const fMultiAx = makeFixture({ axstackOut: 'axstack 5.0.0\nextra line' });
    expect(JSON.parse(runHost(['check', '--json'], fMultiAx.env).stdout).groups.limits.facts.find((f) => f.name === 'axstack.version')?.status).toBe('unknown');

    // 2. Empty MCP server name {"mcpServers":{"":{}}} (JSON and TOML) is unknown.
    const fMcp = makeFixture();
    writeFileSync(join(fMcp.home, '.claude.json'), JSON.stringify({ mcpServers: { '': {} } }));
    mkdirSync(join(fMcp.home, '.codex'), { recursive: true });
    writeFileSync(join(fMcp.home, '.codex/config.toml'), '[mcp_servers.""]\ncommand = "x"\n');
    const mcpFacts = JSON.parse(runHost(['check', '--json'], fMcp.env).stdout).groups.mcpServers.facts;
    expect(mcpFacts.find((f) => f.name === 'claude.user')?.status).toBe('unknown');
    expect(mcpFacts.find((f) => f.name === 'codex')?.status).toBe('unknown');

    // 2b. Malformed /proc/self/limits stays unknown without falling back to bash ulimit.
    const badLimits = join(fMcp.dir, 'bad-limits');
    writeFileSync(badLimits, 'Max open files            garbage              4096                 files\nMax processes             1024                 1024                 processes\n');
    const limFacts = runHostCheck({ home: fMcp.home, env: fMcp.env, procLimitsPath: badLimits }).groups.limits.facts;
    expect(limFacts.find((f) => f.name === 'ulimit.nofile')?.status).toBe('unknown');
    expect(limFacts.find((f) => f.name === 'ulimit.nproc')).toMatchObject({ status: 'pass', value: '1024' });

    // 3. systemctl garbage (including ABC ABC ABC ABC ...) is unknown; valid n/a/- and empty stdout are pass.
    for (const badTimer of ['not a valid systemd timer output\n', 'ABC ABC ABC ABC axstack-sample.timer axstack-sample.service\n']) {
      const fGarbage = makeFixture({ systemctlOut: badTimer });
      expect(JSON.parse(runHost(['check', '--json'], fGarbage.env).stdout).groups.timers.status, badTimer).toBe('unknown');
    }
    const fNaTimer = makeFixture({ systemctlOut: 'n/a n/a - - axstack-sample.timer axstack-sample.service\n' });
    expect(JSON.parse(runHost(['check', '--json'], fNaTimer.env).stdout).groups.timers.facts.find((f) => f.name === 'timer.axstack-sample.timer')?.status).toBe('pass');
    const fEmpty = makeFixture({ systemctlOut: '' });
    const emptyTimers = JSON.parse(runHost(['check', '--json'], fEmpty.env).stdout).groups.timers;
    expect(emptyTimers.status).toBe('pass');
    expect(emptyTimers.facts[0].timers).toEqual([]);
  });

  test('table-driven poison test: every registered reader maps valid + invalid items in both orders without dropping', () => {
    const validTimer = 'Fri 2026-12-18 16:15:00 IST 51s Fri 2026-12-18 16:14:00 IST 8s ago axstack-single-server.timer axstack-single-server.service';
    const POISON_CASES = {
      tools: (order) => {
        const fix = makeFixture({ extraTools: ['goodtool'] });
        const bad = join(fix.bin, 'badtool');
        writeFileSync(bad, '#!/bin/sh\nexit 0\n');
        chmodSync(bad, 0o001);
        const req = order === 0 ? ['goodtool', 'badtool'] : ['badtool', 'goodtool'];
        const g = runHostCheck({ home: fix.home, env: fix.env, requireTools: req }).groups.tools;
        expect(g.facts.find((f) => f.name === 'goodtool')?.status).toBe('pass');
        expect(g.facts.find((f) => f.name === 'badtool')?.status).toBe('fail');
      },
      identity: (order) => {
        const fix = makeFixture(order === 0
          ? { ghUserOut: 'validuser', sudoExit: 1, sudoErr: 'sudo: illegal option -- N' }
          : { ghUserOut: 'not a valid login!', sudoExit: 0 });
        const g = runHostCheck({ home: fix.home, env: fix.env }).groups.identity;
        expect(g.facts.find((f) => f.name === (order === 0 ? 'gh.user' : 'sudo'))?.status).toBe('pass');
        expect(g.facts.find((f) => f.name === (order === 0 ? 'sudo' : 'gh.user'))?.status).toBe('unknown');
      },
      envFiles: (order) => {
        const fix = makeFixture();
        const [goodName, badName] = order === 0 ? ['a-good.env', 'z-bad.env'] : ['z-good.env', 'a-bad.env'];
        writeFileSync(join(fix.home, goodName), 'GOOD_KEY=ok\n');
        writeFileSync(join(fix.home, badName), 'NOT VALID SYNTAX\n');
        const g = runHostCheck({ home: fix.home, env: fix.env }).groups.envFiles;
        expect(g.facts.find((f) => f.name === goodName)).toMatchObject({ status: 'pass', keys: ['GOOD_KEY'] });
        expect(g.facts.find((f) => f.name === badName)?.status).toBe('unknown');
      },
      mcpServers: (order) => {
        const fix = makeFixture();
        mkdirSync(join(fix.home, '.codex'), { recursive: true });
        writeFileSync(join(fix.home, '.claude.json'), order === 0 ? JSON.stringify({ mcpServers: { ok_srv: {} } }) : JSON.stringify({ mcpServers: { '': {} } }));
        writeFileSync(join(fix.home, '.codex/config.toml'), order === 0 ? '[mcp_servers.broken\n' : '[mcp_servers.ok_codex]\ncommand = "x"\n');
        const g = runHostCheck({ home: fix.home, env: fix.env }).groups.mcpServers;
        expect(g.facts.find((f) => f.name === (order === 0 ? 'claude.user' : 'codex'))?.status).toBe('pass');
        expect(g.facts.find((f) => f.name === (order === 0 ? 'codex' : 'claude.user'))?.status).toBe('unknown');
      },
      limits: (order) => {
        const fix = makeFixture(order === 0 ? { axstackOut: 'axstack 5.0.0', t3Out: 'garbage' } : { axstackOut: 'garbage', t3Out: 't3 v0.1.16' });
        const g = runHostCheck({ home: fix.home, env: fix.env }).groups.limits;
        expect(g.facts.find((f) => f.name === (order === 0 ? 'axstack.version' : 't3.version'))?.status).toBe('pass');
        expect(g.facts.find((f) => f.name === (order === 0 ? 't3.version' : 'axstack.version'))?.status).toBe('unknown');
      },
      t3Settings: (order) => {
        const fix = makeFixture();
        mkdirSync(join(fix.home, '.t3/userdata'), { recursive: true });
        const prefs = order === 0
          ? { a_good: { hiddenModels: ['m1'] }, z_bad: { hiddenModels: 42 } }
          : { a_bad: { hiddenModels: 42 }, z_good: { hiddenModels: ['m1'] } };
        writeFileSync(join(fix.home, '.t3/userdata/settings.json'), JSON.stringify({ defaultAutoPull: true, providerModelPreferences: prefs }));
        const g = runHostCheck({ home: fix.home, env: fix.env }).groups.t3Settings;
        expect(g.facts.find((f) => f.name === `t3.hiddenModels.${order === 0 ? 'a_good' : 'z_good'}`)).toMatchObject({ status: 'pass', value: ['m1'] });
        expect(g.facts.find((f) => f.name === `t3.hiddenModels.${order === 0 ? 'z_bad' : 'a_bad'}`)?.status).toBe('unknown');
      },
      timers: (order) => {
        const lines = order === 0 ? [validTimer, 'not a timer row'] : ['not a timer row', validTimer];
        const fix = makeFixture({ systemctlOut: `${lines.join('\n')}\n` });
        const g = runHostCheck({ home: fix.home, env: fix.env }).groups.timers;
        expect(g.facts.find((f) => f.name === 'timer.axstack-single-server.timer')?.status).toBe('pass');
        expect(g.facts.some((f) => f.name.startsWith('systemd.timers.line.') && f.status === 'unknown')).toBe(true);
      },
      capability: (order) => {
        const fix = makeFixture();
        const raw = [
          'hostname=axat-vps', 'pgrep.rc=1', 'ardia.cli.f=1', 'ardia.cli.x=1', 'ardia.ready.rc=skip',
          'sock.run.rc=absent', 'sock.run.n=0', 'sock.x11.rc=absent', 'sock.x11.n=0',
          `kvm.c=${order === 0 ? 1 : 2}`, 'kvm.r=1', 'kvm.w=1', `gpu.rc=${order === 0 ? 2 : 0}`,
          'lid=absent', 'chassis=3', 'cpus=4', 'mem.total=MemTotal: 1024 kB', 'mem.available=MemAvailable: 512 kB',
          'ps.ls=0', 'ps.end=ok', '',
        ].join('\n');
        const g = runHostCheck({ home: fix.home, env: fix.env, hostname: 'axat-vps', runProbe: () => ({ ok: true, exitCode: 0, stdout: raw }) }).groups.capability;
        expect(g.facts.find((f) => f.name === (order === 0 ? 'probe.kvm' : 'probe.gpu'))?.status).toBe('pass');
        expect(g.facts.find((f) => f.name === (order === 0 ? 'probe.gpu' : 'probe.kvm'))?.status).toBe('unknown');
      },
      runtimeMode: () => {
        const fix = makeFixture();
        const g = runHostCheck({ home: fix.home, env: fix.env }).groups.runtimeMode;
        expect(g.status).toBe('unknown');
      },
    };
    // Meta-test: every registered reader MUST have a poison-test row.
    expect(Array.isArray(hostCheck.READERS)).toBe(true);
    expect(Object.keys(POISON_CASES).sort()).toEqual([...hostCheck.READERS].sort());
    for (const [, runCase] of Object.entries(POISON_CASES)) {
      runCase(0);
      runCase(1);
    }
  });

  test('exit codes match spec: 0 with no required failures, 2 when required tool/gh fails, 0001 fails X_OK', () => {
    const badGh = makeFixture({ ghUserExit: 1, ghUserOut: 'error', ghAuthExit: 1, ghAuthOut: 'not logged in' });
    const ghRes = runHost(['check', '--json'], badGh.env);
    expect(ghRes.exitCode).toBe(2);
    const ghReport = JSON.parse(ghRes.stdout);
    expect(ghReport.groups.identity.facts.find((f) => f.name === 'gh.user')).toMatchObject({ status: 'fail', required: true });
    expect(ghReport.groups.identity.facts.find((f) => f.name === 'gh.auth')).toMatchObject({ status: 'fail', required: true });

    const missingReq = makeFixture();
    const reqRes = runHost(['check', '--require', 'nonexistent-tool-xyz', '--json'], missingReq.env);
    expect(reqRes.exitCode).toBe(2);
    expect(JSON.parse(reqRes.stdout).groups.tools.facts.find((f) => f.name === 'nonexistent-tool-xyz')?.status).toBe('fail');

    const nonExec = makeFixture();
    const badTool = join(nonExec.bin, 'otheronly');
    writeFileSync(badTool, '#!/bin/sh\nexit 0\n');
    chmodSync(badTool, 0o001);
    const nonExecRes = runHost(['check', '--require', 'otheronly', '--json'], nonExec.env);
    expect(nonExecRes.exitCode).toBe(2);
    expect(JSON.parse(nonExecRes.stdout).groups.tools.facts.find((f) => f.name === 'otheronly')?.status).toBe('fail');

    const hasReq = makeFixture({ extraTools: ['jq'], includeTools: ['bun', 'git', 'gh', 'axstack', 't3', 'sudo'] });
    const hasRes = runHost(['check', '--require', 'jq', '--json'], hasReq.env);
    expect(hasRes.exitCode, hasRes.stderr).toBe(0);
    expect(JSON.parse(hasRes.stdout).groups.timers.status).toBe('unknown');
    expect(JSON.parse(hasRes.stdout).groups.tools.facts.find((f) => f.name === 'jq')?.status).toBe('pass');

    // Spec line 217: "Exit 0 when nothing fails, 2 when any required fact fails, 1 for bad arguments."
    // An unknown required fact (unexpected gh login) does not fail, so exit code stays 0.
    const unkReq = makeFixture({ ghUserOut: 'not a valid login!' });
    const unkRes = runHost(['check', '--json'], unkReq.env);
    expect(unkRes.exitCode, unkRes.stderr).toBe(0);
    expect(JSON.parse(unkRes.stdout).groups.identity.facts.find((f) => f.name === 'gh.user')).toMatchObject({ status: 'unknown', required: true });

    // Unreadable and malformed sources report unknown, distinct from valid empty configs (pass).
    const unFix = makeFixture();
    writeFileSync(join(unFix.home, 'locked.env'), 'SECRET=1\n');
    chmodSync(join(unFix.home, 'locked.env'), 0o000);
    writeFileSync(join(unFix.home, 'binary.env'), Buffer.from([0x41, 0x00, 0x42]));
    writeFileSync(join(unFix.home, 'empty.env'), '# comment only\n');
    mkdirSync(join(unFix.home, '.gemini'), { recursive: true });
    writeFileSync(join(unFix.home, '.gemini/settings.json'), '{}');
    const unReport = JSON.parse(runHost(['check', '--json'], unFix.env).stdout);
    expect(unReport.groups.envFiles.facts.find((f) => f.name === 'locked.env')?.status).toBe('unknown');
    expect(unReport.groups.envFiles.facts.find((f) => f.name === 'binary.env')?.status).toBe('unknown');
    expect(unReport.groups.envFiles.facts.find((f) => f.name === 'empty.env')?.status).toBe('pass');
    expect(unReport.groups.mcpServers.facts.find((f) => f.name === 'antigravity')?.status).toBe('pass');

    // Relative PATH entries are dropped before restart and reported as non-required path.relative unknown; direct and installed runs agree.
    const relFix = makeFixture();
    const relCwd = join(relFix.dir, 'rel-cwd');
    const relBin = join(relCwd, 'relbin');
    mkdirSync(relBin, { recursive: true });
    writeFileSync(join(relBin, 'reltool'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    chmodSync(join(relBin, 'reltool'), 0o755);
    const relEnv = { ...relFix.env, PATH: `./relbin:${relFix.env.PATH}` };
    const installedRel = runHost(['check', '--require', 'reltool', '--json'], relEnv, { cwd: relCwd, directShebang: true });
    const directRel = Bun.spawnSync([BUN_BIN, join(ROOT, 'bin/axstack.js'), 'host', 'check', '--require', 'reltool', '--json'], {
      cwd: relCwd, env: relEnv, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 15000,
    });
    expect(installedRel.exitCode).toBe(2);
    expect(directRel.exitCode).toBe(2);
    const installedTools = JSON.parse(installedRel.stdout).groups.tools;
    const directTools = JSON.parse(directRel.stdout.toString()).groups.tools;
    expect(installedTools).toEqual(directTools);
    expect(installedTools.facts.find((f) => f.name === 'reltool')).toMatchObject({ status: 'fail', required: true });
    expect(installedTools.facts.find((f) => f.name === 'path.relative')).toMatchObject({ status: 'unknown', required: false });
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
    expect(JSON.parse(unsupRes.stdout).groups.identity.facts.find((f) => f.name === 'sudo')?.status).toBe('unknown');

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
      home: fix.home, env: fix.env, hostnameTimeoutMs: 150,
      readKernelHostname: () => { throw new Error('no procfs'); },
    });
    expect(Date.now() - start).toBeLessThan(3000);
    expect(report.host).toBeNull();
    expect(report.groups.capability.facts.find((f) => f.name === 'card.denies')?.status).toBe('unknown');
    expect(runHostCheck({ home: fix.home, env: { HOME: fix.home, PATH: '' }, readKernelHostname: () => { throw new Error('no procfs'); } }).host).toBeNull();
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
