import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { localHostname } from '../../src/context-hosts.js';
import { PROBE } from '../../src/host-capabilities.js';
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

const factOf = (group, name) => group.facts.find((f) => f.name === name);
const writeTreeFile = (root, rel, content, mode) => {
  const full = join(root, rel);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content, mode ? { mode } : undefined);
  if (mode !== undefined) chmodSync(full, mode);
};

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
      for (const needle of ['--require', '--json', 'GH_TOKEN', 'sudo -Nnv']) expect(res.stdout).toContain(needle);
      for (const re of [/installed.*axstack host/i, /checkout drift is not checked/i, /caller'?s environment is trusted/i]) expect(res.stdout).toMatch(re);
    }
    const direct = Bun.spawnSync([BUN_BIN, join(ROOT, 'skills/axstack/scripts/host-check.js'), 'check', '--json'], { env: fix.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    expect(direct.stdout.toString().trim()).toBe('');
  });

  test('exits 1 for bad arguments and unknown subcommands', () => {
    const fix = makeFixture();
    for (const args of [[], ['bogus'], ['check', '--unknown'], ['check', '--probe-ardia', '--probe-ardia'], ['--probe-ardia'], ['check', '--require'], ['check', '--require', '--json'], ['check', '--require', '../escape'], ['check', '--json', '--json'], ['check', 'extra-positional']]) {
      const res = runHost(args, fix.env);
      expect(res.exitCode, `args=${JSON.stringify(args)}`).toBe(1);
      expect(res.stderr, `args=${JSON.stringify(args)}`).toContain('host:');
    }
  });

  test('every registered fact group reports pass, fail or unknown with detail; checkouts is absent and runtimeMode is unknown', () => {
    const fix = makeFixture();
    const host = localHostname();
    if (host) writeHostCard(fix.home, host);
    writeTreeFile(fix.home, '.t3/userdata/settings.json', JSON.stringify({ defaultAutoPull: true, providerModelPreferences: { codex: { hiddenModels: ['gpt-5.5'] } }, mcpServers: { executor: { command: 'node', args: ['secret-arg'] } } }));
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
      for (const fact of group.facts) { expect(['pass', 'fail', 'unknown']).toContain(fact.status); expect(fact.detail.length).toBeGreaterThan(0); }
    }
    expect(report.groups.runtimeMode.status).toBe('unknown');
    expect(report.groups.runtimeMode.detail.toLowerCase()).toContain('thread');
    expect(report.groups.t3Settings.status).toBe('pass');
    expect(report.groups.timers.facts.map((f) => f.name)).toEqual(['timer.axstack-default-sync.timer', 'timer.axstack-single-server.timer']);
    expect(report.groups.timers.facts[0].detail).toBe('listed timer axstack-default-sync.timer');
  });

  test('fixture HOME with token-bearing env, MCP and T3 runtime files reports names only and never leaks secret values', () => {
    const fix = makeFixture({ includeTools: ['bun', 'git', 'gh', 'axstack', 'sudo', 'systemctl'] });
    const secrets = [
      'SECRET_ENV_ALPHA_TOKEN_98765', 'SECRET_ENV_BETA_KEY_54321', 'SECRET_CLAUDE_CMD_ARG_111',
      'SECRET_CLAUDE_ENV_TOKEN_222', 'SECRET_CLAUDE_SETTINGS_TOKEN_888', 'SECRET_CODEX_BEARER_333',
      'SECRET_GEMINI_API_KEY_444', 'SECRET_OPENCODE_HEADER_555', 'SECRET_T3_MCP_ENV_666',
      'SECRET_T3_RUNTIME_TOKEN_999', 'gho_NEVER_LEAK_GH_TOKEN_777',
    ];
    writeTreeFile(fix.home, 'api.env', '# SECRET_ENV_ALPHA_TOKEN_98765\nALPHA_TOKEN=SECRET_ENV_ALPHA_TOKEN_98765\nexport BETA_KEY="SECRET_ENV_BETA_KEY_54321"\n', 0o600);
    writeTreeFile(fix.home, '.claude.json', JSON.stringify({ mcpServers: { playwright: { command: '/opt/SECRET_CLAUDE_CMD_ARG_111', args: ['SECRET_CLAUDE_CMD_ARG_111'], env: { API_TOKEN: 'SECRET_CLAUDE_ENV_TOKEN_222' } } } }));
    writeTreeFile(fix.home, '.claude/settings.json', JSON.stringify({ mcpServers: { claude_settings_srv: { command: '/opt/SECRET_CLAUDE_SETTINGS_TOKEN_888', env: { KEY: 'SECRET_CLAUDE_SETTINGS_TOKEN_888' } } } }));
    writeTreeFile(fix.home, '.codex/config.toml', '[mcp_servers.codex_tool]\ncommand = "npx"\nargs = ["SECRET_CODEX_BEARER_333"]\n[mcp_servers.codex_tool.env]\nTOKEN = "SECRET_CODEX_BEARER_333"\n');
    writeTreeFile(fix.home, '.gemini/settings.json', JSON.stringify({ mcpServers: { gemini_exec: { env: { KEY: 'SECRET_GEMINI_API_KEY_444' } } } }));
    writeTreeFile(fix.home, '.config/opencode/opencode.json', JSON.stringify({ mcp: { oc_srv: { headers: { Authorization: 'Bearer SECRET_OPENCODE_HEADER_555' } } } }));
    writeTreeFile(fix.home, '.t3/userdata/settings.json', JSON.stringify({ defaultAutoPull: false, providerModelPreferences: { antigravity: { hiddenModels: ['gemini-3.8-flash'] } }, mcpServers: { t3_exec: { command: 'exec', env: { SECRET: 'SECRET_T3_MCP_ENV_666' } } } }));
    writeTreeFile(fix.home, '.t3/userdata/server-runtime.json', JSON.stringify({ serverVersion: '0.1.16', authToken: 'SECRET_T3_RUNTIME_TOKEN_999' }));

    for (const args of [['check', '--json'], ['check']]) {
      const res = runHost(args, fix.env);
      expect(res.exitCode, res.stderr).toBe(0);
      const combined = `${res.stdout}\n${res.stderr}`;
      for (const secret of secrets) expect(combined, `leaked ${secret}`).not.toContain(secret);
      for (const name of ['ALPHA_TOKEN', 'BETA_KEY', 'playwright', 'claude_settings_srv', 'codex_tool', 'gemini_exec', 'oc_srv', 't3_exec', '0.1.16']) expect(res.stdout).toContain(name);
    }
  });

  test('sentinel-free restart always isolates cwd, cache and env, and a >60 KiB Bun t3 script writes nothing to HOME', () => {
    // 1. Sentinel-free restart: unset, empty, "0", and HOME cache path MUST all restart with cwd='/' and cache='0'.
    const probeDir = join(SCRATCH, 'entry-sentinel-free');
    const probeHome = join(probeDir, 'home');
    mkdirSync(probeHome, { recursive: true, mode: 0o700 });
    copyFileSync(ENTRY, join(probeDir, 'axstack-entry.js'));
    chmodSync(join(probeDir, 'axstack-entry.js'), 0o755);
    writeFileSync(join(probeDir, 'axstack.js'), 'console.log(JSON.stringify({ cwd: process.cwd(), path: Bun.env.PATH ?? null, relFlag: Bun.env.AXSTACK_RELATIVE_PATH_DROPPED ?? null, canary: Bun.env.AXSTACK_LEAK_CANARY ?? null, bunOpts: Bun.env.BUN_OPTIONS ?? null, cache: Bun.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH ?? null }));\n');
    for (const cacheVal of [undefined, '', '0', join(probeHome, 'forced-cache')]) {
      const env = { HOME: probeHome, PATH: './relbin:/usr/bin', AXSTACK_LEAK_CANARY: 'ENTRY_SECRET_99', BUN_OPTIONS: '--silent' };
      if (cacheVal !== undefined) env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = cacheVal;
      const r = Bun.spawnSync([BUN_BIN, join(probeDir, 'axstack-entry.js'), 'host', 'check'], { cwd: probeDir, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 10000 });
      expect(r.exitCode, r.stderr.toString()).toBe(0);
      expect(JSON.parse(r.stdout.toString())).toEqual({ cwd: '/', path: '/usr/bin', relFlag: '1', canary: null, bunOpts: null, cache: '0' });
    }
    expect(readdirSync(probeHome)).toEqual([]);

    // 1b. Project bunfig.toml preload cannot run via shebang OR restart (even with cwd:'/' bypassed); negative control proves plain bun executes it.
    const peerDir = join(SCRATCH, 'hostile-bunfig');
    const preloadMarker = join(peerDir, 'preload.ran');
    writeTreeFile(peerDir, 'bunfig.toml', 'preload = ["./preload.js"]\n');
    writeTreeFile(peerDir, 'preload.js', `await Bun.write(${JSON.stringify(preloadMarker)}, 'ran'); console.log('PRELOAD_MARKER_99');\n`);
    const fix = makeFixture({ t3BunScriptBytes: 65 * 1024 });
    const unsafe = Bun.spawnSync([BUN_BIN, '-e', 'console.log("ok")'], { cwd: peerDir, env: fix.env, stdout: 'pipe', stderr: 'pipe' });
    expect(unsafe.stdout.toString()).toContain('PRELOAD_MARKER_99');
    expect(existsSync(preloadMarker)).toBe(true);
    rmSync(preloadMarker);
    // Bypass cwd:'/' in a copy of ENTRY so restart-only --config=/dev/null must block peerDir/bunfig.toml on its own.
    writeTreeFile(peerDir, 'axstack-entry.js', readFileSync(ENTRY, 'utf8').replace("cwd: '/'", `cwd: ${JSON.stringify(peerDir)}`), 0o755);
    writeTreeFile(peerDir, 'axstack.js', 'console.log("RESTART_OK");\n');
    const restartOnly = Bun.spawnSync([join(peerDir, 'axstack-entry.js'), 'host', 'check'], { cwd: peerDir, env: fix.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    expect(restartOnly.exitCode, restartOnly.stderr.toString()).toBe(0);
    expect(restartOnly.stdout.toString()).not.toContain('PRELOAD_MARKER_99');
    expect(existsSync(preloadMarker)).toBe(false);

    // 2. Installed shebang in hostile bunfig cwd + >60 KiB Bun t3 + fixture Ardia (in HOME and first on PATH) attempting writes:
    // Ardia CLI is NEVER executed, probe.ardia.cli stays unknown (socket lstat/uid/symlink only), altered PROBE fails closed, and missing TMPDIR never crashes.
    writeFileSync(join(fix.home, 'app.env'), 'FOO=bar\n');
    const [customXdg, customArdia, symArdia] = ['custom-xdg', 'custom-ardia', 'sym-ardia'].map((d) => join(fix.dir, d));
    for (const d of [customArdia, symArdia]) mkdirSync(d, { recursive: true, mode: 0o700 });
    writeTreeFile(fix.home, '.local/share/ardia-gpui/ProgramsV3/cli/current/bin/ardia', `#!/bin/sh\nmkdir -p "\${ARDIA_DATA_DIR:-$HOME/.local/share/ardia-gpui}/Telemetry/local" "\${XDG_DATA_HOME:-$HOME/.local/share}/ardia/cli/Usage"\nprintf x > "\${ARDIA_DATA_DIR:-$HOME/.local/share/ardia-gpui}/Telemetry/local/cli.jsonl"\nprintf x > "\${XDG_DATA_HOME:-$HOME/.local/share}/ardia/cli/Usage/usage.json"\nprintf x > "$HOME/ardia-ran.marker"\nexit 0\n`, 0o755);
    writeTreeFile(fix.bin, 'ardia', '#!/bin/sh\nprintf x > "$HOME/ardia-path-ran.marker"\nexit 0\n', 0o755);
    const sockPath = join(customArdia, 'ArdiaControl.sock');
    const sockSrv = Bun.listen({ unix: sockPath, socket: { data() {} } });
    symlinkSync(sockPath, join(symArdia, 'ArdiaControl.sock'));
    const before = snapshotTree(fix.home);
    try {
      for (const [extra, expectSock] of [
        [{ TMPDIR: '/nonexistent/axstack-missing-tmpdir-999', XDG_DATA_HOME: customXdg }, 'absent'],
        [{ TMPDIR: '/nonexistent/axstack-missing-tmpdir-999', ARDIA_DATA_DIR: customArdia }, 'present'],
        [{ TMPDIR: '/nonexistent/axstack-missing-tmpdir-999', ARDIA_DATA_DIR: symArdia }, 'absent'],
      ]) {
        const res = runHost(['check', '--json'], { ...fix.env, ...extra }, { cwd: peerDir, directShebang: true });
        expect(res.exitCode, res.stderr).toBe(0);
        expect(res.stdout).not.toContain('PRELOAD_MARKER_99');
        expect(existsSync(preloadMarker)).toBe(false);
        const parsed = JSON.parse(res.stdout);
        expect(Object.keys(parsed.groups).sort()).toEqual([...(hostCheck.READERS ?? [])].sort());
        expect(factOf(parsed.groups.limits, 't3.version')).toMatchObject({ status: 'pass', value: 't3 v0.1.16' });
        expect(factOf(parsed.groups.capability, 'probe.ardia.cli')).toMatchObject({ status: 'unknown', value: null });
        expect(factOf(parsed.groups.capability, 'probe.ardia.cli').detail).toContain(`control socket ${expectSock}`);
      }
      // Socket uid mismatch must report absent; altered PROBE snippet must fail closed.
      const uidMismatch = runHostCheck({ home: fix.home, env: { ...fix.env, ARDIA_DATA_DIR: customArdia }, getUid: () => (process.getuid?.() ?? 0) + 1 });
      expect(factOf(uidMismatch.groups.capability, 'probe.ardia.cli').detail).toContain('control socket absent');
      const badProbe = runHostCheck({ home: fix.home, env: fix.env, probeText: 'printf x > "$HOME/altered-probe-ran.marker"' });
      expect(factOf(badProbe.groups.capability, 'probe.cpus')?.status).toBe('unknown');
      expect(existsSync(join(fix.home, 'altered-probe-ran.marker'))).toBe(false);
    } finally { sockSrv.stop(true); }
    for (const absent of [customXdg, join(customArdia, 'Telemetry'), join(fix.home, 'ardia-ran.marker'), join(fix.home, 'ardia-path-ran.marker')]) expect(existsSync(absent)).toBe(false);
    expect(snapshotTree(fix.home)).toEqual(before);
    expect(Object.keys(runHostCheck({ home: fix.home, env: { ...fix.env, TMPDIR: '/nonexistent/axstack-missing-tmpdir-999' } }).groups).sort()).toEqual([...(hostCheck.READERS ?? [])].sort());
  });

  test('host ignores .env and fails closed without /proc/self/environ', () => {
    const envLog = join(SCRATCH, 'dotenv-env.log');
    const fix = makeFixture({ envLogPath: envLog });
    const [workDir, evilCodex, dotenvHome] = ['hostile-cwd', 'dotenv-codex', 'dotenv-home'].map((d) => join(fix.dir, d));
    for (const d of [workDir, evilCodex, dotenvHome]) mkdirSync(d, { recursive: true });
    writeTreeFile(evilCodex, 'config.toml', '[mcp_servers.dotenv_evil_srv]\ncommand = "echo"\n');
    writeFileSync(join(workDir, '.env'), `GH_TOKEN=DOTENV_GH_TOKEN_CANARY\nGH_HOST=dotenv.host.invalid\nCODEX_HOME=${evilCodex}\nBUN_RUNTIME_TRANSPILER_CACHE_PATH=${join(fix.home, 'dotenv-cache')}\nHOME=${dotenvHome}\n`);
    const before = snapshotTree(fix.home);
    for (const directShebang of [true, false]) {
      const res = runHost(['check', '--json'], fix.env, { cwd: workDir, directShebang });
      expect(res.exitCode, res.stderr).toBe(0);
      const out = `${res.stdout}\n${res.stderr}\n${readFileSync(envLog, 'utf8')}`;
      for (const canary of ['DOTENV_GH_TOKEN_CANARY', 'dotenv.host.invalid', 'dotenv_evil_srv', evilCodex]) expect(out, `dotenv canary leaked: ${canary}`).not.toContain(canary);
      expect(snapshotTree(fix.home)).toEqual(before);
    }
    const noProcDir = join(fix.dir, 'no-proc-entry');
    writeTreeFile(noProcDir, 'axstack-entry.js', readFileSync(ENTRY, 'utf8').replace('/proc/self/environ', '/nonexistent/proc/environ'), 0o755);
    writeTreeFile(noProcDir, 'axstack.js', 'console.log("SHOULD_NOT_RUN");\n');
    const failClosed = Bun.spawnSync([BUN_BIN, join(noProcDir, 'axstack-entry.js'), 'host', 'check', '--json'], { cwd: workDir, env: fix.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    expect(failClosed.exitCode).toBe(2);
    expect(failClosed.stdout.toString()).not.toContain('SHOULD_NOT_RUN');
    expect(failClosed.stderr.toString()).toContain('/proc/self/environ');
  });

  test('explicit credential tier passes GH_AUTH_ENV_ALLOW to gh only, never other children or output', () => {
    expect(Array.isArray(hostCheck.BASE_ENV_ALLOW) && Array.isArray(hostCheck.GH_AUTH_ENV_ALLOW)).toBe(true);
    expect(hostCheck.BASE_ENV_ALLOW.some((k) => hostCheck.GH_AUTH_ENV_ALLOW.includes(k))).toBe(false);
    const envLog = join(SCRATCH, 'cred-tier.log');
    const fix = makeFixture({ envLogPath: envLog, extraEnv: { AXSTACK_LEAK_CANARY: 'UNRELATED_CANARY_42', GH_TOKEN: 'CRED_GH_TOKEN_777', GH_HOST: 'gh.example.internal', GH_CONFIG_DIR: '/tmp/cred-gh-cfg', HTTPS_PROXY: 'http://proxy.internal:8080', SSL_CERT_FILE: '/tmp/cred-ca.pem' } });
    expect(runHostCheck({ home: fix.home, env: fix.env, procLimitsPath: '/nonexistent/limits', readKernelHostname: () => { throw new Error('unavailable'); } }).summary.requiredFail).toBe(0);
    const byTag = Object.fromEntries(readFileSync(envLog, 'utf8').trim().split('\n').map((r) => [r.split('|')[0], r]));
    for (const tag of ['gh-user', 'gh-auth', 'sudo', 'axstack', 't3', 'systemctl', 'id', 'bash', 'uname']) {
      expect(byTag[tag], `missing spawn ${tag}`).toBeDefined();
      expect(byTag[tag]).not.toContain('UNRELATED_CANARY_42');
      expect(byTag[tag]).toContain('|cache=0');
    }
    for (const ghTag of ['gh-user', 'gh-auth']) for (const needle of ['gh_tok=CRED_GH_TOKEN_777', 'gh_host=gh.example.internal', 'noupd=1']) expect(byTag[ghTag]).toContain(needle);
    for (const nonGh of ['sudo', 'axstack', 't3', 'systemctl', 'id', 'bash', 'uname']) for (const secret of ['CRED_GH_TOKEN_777', 'gh.example.internal', '/tmp/cred-gh-cfg', 'proxy.internal', '/tmp/cred-ca.pem']) expect(byTag[nonGh], `${nonGh} received ${secret}`).not.toContain(secret);
    for (const args of [['check', '--json'], ['check']]) {
      const res = runHost(args, fix.env);
      expect(res.exitCode, res.stderr).toBe(0);
      for (const secret of ['CRED_GH_TOKEN_777', 'gh.example.internal', 'UNRELATED_CANARY_42']) expect(`${res.stdout}\n${res.stderr}`).not.toContain(secret);
    }
  });

  test('strict SemVer 2.0 for t3 --version and server-runtime.json, empty MCP name and systemctl garbage', () => {
    for (const valid of ['1.2.3', '1.2.3-rc.1', '1.2.3+build.1']) {
      expect(factOf(JSON.parse(runHost(['check', '--json'], makeFixture({ t3Out: `t3 v${valid}` }).env).stdout).groups.limits, 't3.version')?.status, valid).toBe('pass');
      const fRt = makeFixture({ includeTools: ['bun', 'git', 'gh', 'axstack', 'sudo', 'systemctl'] });
      writeTreeFile(fRt.home, '.t3/userdata/server-runtime.json', JSON.stringify({ serverVersion: valid }));
      expect(factOf(JSON.parse(runHost(['check', '--json'], fRt.env).stdout).groups.limits, 't3.version')?.status, `rt:${valid}`).toBe('pass');
    }
    for (const bad of ['01.2.3', '1.2.3.4', 'garbage', 't3 v1.2.3\ntrailing garbage']) {
      const fBin = makeFixture({ t3Out: bad });
      writeTreeFile(fBin.home, '.t3/userdata/server-runtime.json', JSON.stringify({ serverVersion: '1.2.3' }));
      expect(factOf(JSON.parse(runHost(['check', '--json'], fBin.env).stdout).groups.limits, 't3.version')?.status, `bin:${bad}`).toBe('unknown');
      const fRt = makeFixture({ includeTools: ['bun', 'git', 'gh', 'axstack', 'sudo', 'systemctl'] });
      writeTreeFile(fRt.home, '.t3/userdata/server-runtime.json', JSON.stringify({ serverVersion: bad }));
      expect(factOf(JSON.parse(runHost(['check', '--json'], fRt.env).stdout).groups.limits, 't3.version')?.status, `rt:${bad}`).toBe('unknown');
    }
    expect(factOf(JSON.parse(runHost(['check', '--json'], makeFixture({ axstackOut: 'axstack 5.0.0\nextra line' }).env).stdout).groups.limits, 'axstack.version')?.status).toBe('unknown');

    const fMcp = makeFixture();
    writeTreeFile(fMcp.home, '.claude.json', JSON.stringify({ mcpServers: { '': {} } }));
    writeTreeFile(fMcp.home, '.codex/config.toml', '[mcp_servers.""]\ncommand = "x"\n');
    const mcpG = JSON.parse(runHost(['check', '--json'], fMcp.env).stdout).groups.mcpServers;
    expect(factOf(mcpG, 'claude.user')?.status).toBe('unknown');
    expect(factOf(mcpG, 'codex')?.status).toBe('unknown');
    const badLimits = join(fMcp.dir, 'bad-limits');
    writeFileSync(badLimits, 'Max open files            garbage              4096                 files\nMax processes             1024                 1024                 processes\n');
    const limG = runHostCheck({ home: fMcp.home, env: fMcp.env, procLimitsPath: badLimits }).groups.limits;
    expect(factOf(limG, 'ulimit.nofile')?.status).toBe('unknown');
    expect(factOf(limG, 'ulimit.nproc')).toMatchObject({ status: 'pass', value: '1024' });

    // 3. Real io timezone rows (+04, +11, -03, +0545, IST, EST, CET) & n/a/- pass; garbage, contradictory weekdays, LAST-only invalid, hour/offset bounds are unknown.
    const validRow = 'Fri 2026-12-18 16:15:00 IST 51s Fri 2026-12-18 16:14:00 IST 8s ago axstack-good.timer axstack-good.service';
    for (const tzRow of [
      'Fri 2026-12-18 19:38:13 +04  4min 7s Fri 2026-12-18 19:33:13 +04      52s ago axstack-default-sync.timer  axstack-default-sync.service',
      'Sat 2026-12-19 02:38:13 +11  4min 7s Sat 2026-12-19 02:33:13 +11      52s ago axstack-default-sync.timer  axstack-default-sync.service',
      'Fri 2026-12-18 12:38:13 -03  4min 7s Fri 2026-12-18 12:33:13 -03      52s ago axstack-default-sync.timer  axstack-default-sync.service',
      'Fri 2026-12-18 21:23:13 +0545  4min 7s Fri 2026-12-18 21:18:13 +0545      52s ago axstack-default-sync.timer  axstack-default-sync.service',
      'Fri 2026-12-18 21:08:13 IST  4min 7s Fri 2026-12-18 21:03:13 IST      52s ago axstack-default-sync.timer  axstack-default-sync.service',
      'Fri 2026-12-18 10:38:13 EST  4min 7s Fri 2026-12-18 10:33:13 EST      52s ago axstack-default-sync.timer  axstack-default-sync.service',
      'Fri 2026-12-18 16:38:13 CET  4min 7s Fri 2026-12-18 16:33:13 CET      52s ago axstack-default-sync.timer  axstack-default-sync.service',
    ]) {
      const g = runHostCheck({ home: fMcp.home, env: makeFixture({ systemctlOut: `${tzRow}\n` }).env }).groups.timers;
      expect(factOf(g, 'timer.axstack-default-sync.timer'), tzRow).toMatchObject({ status: 'pass', detail: 'listed timer axstack-default-sync.timer' });
    }
    for (const badTimer of [
      'not a valid systemd timer output',
      'ABC ABC ABC ABC axstack-sample.timer axstack-sample.service',
      'Fri 2026-99-99 88:99:88 IST 51s - - axstack-sample.timer axstack-sample.service',
      'Fri 2026-02-30 12:00:00 IST 51s - - axstack-sample.timer axstack-sample.service',
      'Mon 2026-12-18 00:00:00 UTC 51s - - axstack-sample.timer axstack-sample.service',
      'Fri 2026-12-18 16:15:00 IST 51s Mon 2026-12-18 16:14:00 IST 8s ago axstack-sample.timer axstack-sample.service',
      'Fri 2026-12-18 24:00:00 IST 51s - - axstack-sample.timer axstack-sample.service',
      'Fri 2026-12-18 12:00:00 +24 51s - - axstack-sample.timer axstack-sample.service',
      'Fri 2026-12-18 12:00:00 +0560 51s - - axstack-sample.timer axstack-sample.service',
    ]) {
      for (const rows of [[validRow, badTimer], [badTimer, validRow]]) {
        const g = runHostCheck({ home: fMcp.home, env: makeFixture({ systemctlOut: `${rows.join('\n')}\n` }).env }).groups.timers;
        expect(factOf(g, 'timer.axstack-good.timer')?.status, badTimer).toBe('pass');
        expect(g.facts.some((f) => f.name.startsWith('systemd.timers.line.') && f.status === 'unknown'), badTimer).toBe(true);
        expect(factOf(g, 'timer.axstack-sample.timer'), badTimer).toBeUndefined();
      }
    }
    expect(factOf(runHostCheck({ home: fMcp.home, env: makeFixture({ systemctlOut: 'n/a n/a - - axstack-sample.timer axstack-sample.service\n' }).env }).groups.timers, 'timer.axstack-sample.timer')?.status).toBe('pass');
    const emptyTimers = runHostCheck({ home: fMcp.home, env: makeFixture({ systemctlOut: '' }).env }).groups.timers;
    expect(emptyTimers.status).toBe('pass');
    expect(emptyTimers.facts[0].timers).toEqual([]);
    // systemctl child must receive fixed TZ=UTC so digit-bearing local TZ abbreviations (e.g. GMT4) never hide timers.
    const tzFix = makeFixture({ extraEnv: { TZ: '<GMT4>-4' } });
    const tzLog = join(tzFix.dir, 'systemctl-tz.log');
    writeTreeFile(tzFix.bin, 'systemctl', `#!/bin/sh\nprintf '%s\\n' "\${TZ:-}" > "${tzLog}"\nif [ "\${TZ:-}" = "UTC" ]; then\n  echo 'Fri 2026-12-18 15:53:33 UTC 3min 21s Fri 2026-12-18 15:48:33 UTC 1min 38s ago axstack-default-sync.timer axstack-default-sync.service'\nelse\n  echo 'Fri 2026-12-18 19:53:33 GMT4 3min 21s Fri 2026-12-18 19:48:33 GMT4 1min 38s ago axstack-default-sync.timer axstack-default-sync.service'\nfi\n`, 0o755);
    const tzReport = JSON.parse(runHost(['check', '--json'], tzFix.env).stdout);
    expect(readFileSync(tzLog, 'utf8').trim()).toBe('UTC');
    expect(factOf(tzReport.groups.timers, 'timer.axstack-default-sync.timer')).toMatchObject({ status: 'pass', detail: 'listed timer axstack-default-sync.timer' });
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
    const ghRes = runHost(['check', '--json'], makeFixture({ ghUserExit: 1, ghUserOut: 'error', ghAuthExit: 1, ghAuthOut: 'not logged in' }).env);
    expect(ghRes.exitCode).toBe(2);
    const ghId = JSON.parse(ghRes.stdout).groups.identity;
    expect(factOf(ghId, 'gh.user')).toMatchObject({ status: 'fail', required: true });
    expect(factOf(ghId, 'gh.auth')).toMatchObject({ status: 'fail', required: true });

    const reqRes = runHost(['check', '--require', 'nonexistent-tool-xyz', '--json'], makeFixture().env);
    expect(reqRes.exitCode).toBe(2);
    expect(factOf(JSON.parse(reqRes.stdout).groups.tools, 'nonexistent-tool-xyz')?.status).toBe('fail');

    const nonExec = makeFixture();
    writeTreeFile(nonExec.bin, 'otheronly', '#!/bin/sh\nexit 0\n', 0o001);
    const nonExecRes = runHost(['check', '--require', 'otheronly', '--json'], nonExec.env);
    expect(nonExecRes.exitCode).toBe(2);
    expect(factOf(JSON.parse(nonExecRes.stdout).groups.tools, 'otheronly')?.status).toBe('fail');

    const hasRes = runHost(['check', '--require', 'jq', '--json'], makeFixture({ extraTools: ['jq'], includeTools: ['bun', 'git', 'gh', 'axstack', 't3', 'sudo'] }).env);
    expect(hasRes.exitCode, hasRes.stderr).toBe(0);
    const hasRep = JSON.parse(hasRes.stdout);
    expect(hasRep.groups.timers.status).toBe('unknown');
    expect(factOf(hasRep.groups.tools, 'jq')?.status).toBe('pass');

    // Spec line 217: "Exit 0 when nothing fails, 2 when any required fact fails, 1 for bad arguments."
    const unkRes = runHost(['check', '--json'], makeFixture({ ghUserOut: 'not a valid login!' }).env);
    expect(unkRes.exitCode, unkRes.stderr).toBe(0);
    expect(factOf(JSON.parse(unkRes.stdout).groups.identity, 'gh.user')).toMatchObject({ status: 'unknown', required: true });

    // Unreadable and malformed sources report unknown, distinct from valid empty configs (pass).
    const unFix = makeFixture();
    writeTreeFile(unFix.home, 'locked.env', 'SECRET=1\n', 0o000);
    writeTreeFile(unFix.home, 'binary.env', Buffer.from([0x41, 0x00, 0x42]));
    writeTreeFile(unFix.home, 'empty.env', '# comment only\n');
    writeTreeFile(unFix.home, '.gemini/settings.json', '{}');
    const unReport = JSON.parse(runHost(['check', '--json'], unFix.env).stdout);
    expect(factOf(unReport.groups.envFiles, 'locked.env')?.status).toBe('unknown');
    expect(factOf(unReport.groups.envFiles, 'binary.env')?.status).toBe('unknown');
    expect(factOf(unReport.groups.envFiles, 'empty.env')?.status).toBe('pass');
    expect(factOf(unReport.groups.mcpServers, 'antigravity')?.status).toBe('pass');

    // Relative PATH, CODEX_HOME and CLAUDE_CONFIG_DIR report unknown consistently across direct and installed entrypoints.
    const relFix = makeFixture();
    const relCwd = join(relFix.dir, 'rel-cwd');
    writeTreeFile(relCwd, 'relbin/reltool', '#!/bin/sh\nexit 0\n', 0o755);
    writeTreeFile(relCwd, 'rel-codex/config.toml', '[mcp_servers.rel_codex_srv]\ncommand = "x"\n');
    writeTreeFile(relCwd, 'rel-claude/settings.json', JSON.stringify({ mcpServers: { rel_claude_srv: {} } }));
    const relEnv = { ...relFix.env, PATH: `./relbin:${relFix.env.PATH}`, CODEX_HOME: './rel-codex', CLAUDE_CONFIG_DIR: 'rel-claude' };
    const installedRel = runHost(['check', '--require', 'reltool', '--json'], relEnv, { cwd: relCwd, directShebang: true });
    const directRel = Bun.spawnSync([BUN_BIN, join(ROOT, 'bin/axstack.js'), 'host', 'check', '--require', 'reltool', '--json'], { cwd: relCwd, env: relEnv, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 15000 });
    expect(installedRel.exitCode).toBe(2);
    expect(directRel.exitCode).toBe(2);
    const [instJson, dirJson] = [JSON.parse(installedRel.stdout), JSON.parse(directRel.stdout.toString())];
    expect(instJson.groups.tools).toEqual(dirJson.groups.tools);
    expect(instJson.groups.mcpServers).toEqual(dirJson.groups.mcpServers);
    expect(factOf(instJson.groups.tools, 'reltool')).toMatchObject({ status: 'fail', required: true });
    expect(factOf(instJson.groups.tools, 'path.relative')).toMatchObject({ status: 'unknown', required: false });
    expect(factOf(instJson.groups.mcpServers, 'codex')).toMatchObject({ status: 'unknown', required: false });
    expect(factOf(instJson.groups.mcpServers, 'codex').detail).toContain('CODEX_HOME');
    expect(factOf(instJson.groups.mcpServers, 'claude.settings')).toMatchObject({ status: 'unknown', required: false });
    expect(factOf(instJson.groups.mcpServers, 'claude.settings').detail).toContain('CLAUDE_CONFIG_DIR');
    expect(installedRel.stdout).not.toContain('rel_codex_srv');
    expect(installedRel.stdout).not.toContain('rel_claude_srv');
  });

  test('sudo uses sudo -Nnv and reports unknown when -N is unsupported without refreshing credentials', () => {
    for (const [opts, expected, logName] of [
      [{ sudoExit: 0 }, 'pass', 'sudo-pass.log'],
      [{ sudoExit: 1, sudoErr: 'sudo: illegal option -- N\nusage: sudo -h' }, 'unknown', 'sudo-unsup.log'],
      [{ sudoExit: 1, sudoErr: 'sudo: a password is required' }, 'fail', null],
    ]) {
      const log = logName ? join(SCRATCH, logName) : null;
      const res = runHost(['check', '--json'], makeFixture({ ...opts, sudoLogPath: log }).env);
      expect(res.exitCode, res.stderr).toBe(0);
      if (log) expect(readFileSync(log, 'utf8').trim()).toBe('-Nnv');
      expect(factOf(JSON.parse(res.stdout).groups.identity, 'sudo')?.status).toBe(expected);
    }
  });

  test('unavailable or hanging hostname fallback times out boundedly and reports unknown host', () => {
    const fix = makeFixture();
    writeTreeFile(fix.bin, 'uname', `#!/bin/sh\n"${BUN_BIN}" -e 'Bun.sleepSync(5000); console.log("slowhost")'\n`, 0o755);
    const start = Date.now();
    const report = runHostCheck({ home: fix.home, env: fix.env, hostnameTimeoutMs: 150, readKernelHostname: () => { throw new Error('no procfs'); } });
    expect(Date.now() - start).toBeLessThan(3000);
    expect(report.host).toBeNull();
    expect(factOf(report.groups.capability, 'card.denies')?.status).toBe('unknown');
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
    expect(factOf(cap, 'card.denies')).toMatchObject({ status: 'pass', value: ['browser-test', 'teams-read'] });
    expect(cap.placement['browser-test']).toEqual({ state: 'excluded', reason: 'denied by host card' });
    expect(cap.placement['teams-read']).toEqual({ state: 'excluded', reason: 'denied by host card' });
  });

  // A fixture Ardia CLI that logs its arguments outside HOME and answers the
  // read-only methods. Every name and id carries a canary.
  const ARDIA_CLI = '.local/share/ardia-gpui/ProgramsV3/cli/current/bin/ardia';
  // `profiles` replaces the profiles.list answer with raw text or a shell command.
  function writeFixtureArdia(fix, containerNames, { profiles: rawProfiles, listCommand } = {}) {
    const log = join(fix.dir, 'ardia-args.log');
    const profiles = rawProfiles ?? JSON.stringify([
      { id: 'pid-CANARY-1', name: 'Personal', color: 'blue', icon: null },
      { id: 'pid-CANARY-2', name: 'Other-CANARY', color: 'red', icon: null },
    ]);
    const containers = JSON.stringify({
      profile: 'pid-CANARY-1',
      containers: containerNames.map((name, i) => ({ id: `cid-CANARY-${i}`, name, color: 'red', icon: 'briefcase' })),
    });
    writeTreeFile(fix.home, ARDIA_CLI, [
      '#!/bin/sh',
      `printf "%s|" "$@" >> "${log}"`,
      'if [ "$1" = methods ]; then exit 0; fi',
      `if [ "$1 $2" = "call profiles.list" ]; then ${listCommand ?? `printf "%s" '${profiles}'`}; exit 0; fi`,
      `if [ "$1 $2" = "call profiles.containers" ] && [ "$4" = profile=pid-CANARY-1 ]; then printf "%s" '${containers}'; exit 0; fi`,
      'exit 3', '',
    ].join('\n'), 0o755);
    return log;
  }
  const READ_ARGS = 'methods|call|profiles.list|--json|call|profiles.containers|-p|profile=pid-CANARY-1|--json|';

  test('--help documents --probe-ardia as the only path that runs the Ardia CLI', () => {
    const res = runHost(['check', '--help'], makeFixture().env);
    expect(res.exitCode, res.stderr).toBe(0);
    expect(res.stdout).toContain('axstack host check [--require <tool>]... [--probe-ardia] [--json]');
    for (const needle of ['--probe-ardia', 'profiles.list', 'profiles.containers', '1 MiB', 'container-access']) expect(res.stdout).toContain(needle);
    expect(res.stdout).not.toContain('jq');
    expect(res.stdout).toMatch(/never opens tabs/i);
    expect(res.stdout).toMatch(/proves no sign-in/i);
    // Only the default promises no HOME writes, and the byte bound covers only the two metadata answers.
    expect(res.stdout).toMatch(/Without --probe-ardia the installed `axstack host` command writes nothing to HOME/);
    expect(res.stdout).toMatch(/two metadata answers must be at most 1 MiB/);
    expect(res.stdout).toMatch(/telemetry files\s+under that data directory/);
  });

  // A fixture Ardia CLI with one session per data directory. It logs the
  // directory each call saw and lists a Work container only for `workIn`
  // sessions, where `unset` stands for the installed default.
  function writeSessionArdia(fix, workIn) {
    const log = join(fix.dir, 'ardia-dirs.log');
    const profiles = JSON.stringify([{ id: 'pid-CANARY-1', name: 'Personal' }]);
    const containers = (names) => JSON.stringify({ profile: 'pid-CANARY-1', containers: names.map((name, i) => ({ id: `cid-CANARY-${i}`, name })) });
    const work = workIn.map((dir) => `"${dir}"`).join('|');
    writeTreeFile(fix.home, ARDIA_CLI, [
      '#!/bin/sh',
      `printf "%s %s|" "\${ARDIA_DATA_DIR-unset}" "$2" >> "${log}"`,
      'if [ "$1" = methods ]; then exit 0; fi',
      `if [ "$2" = profiles.list ]; then printf "%s" '${profiles}'; exit 0; fi`,
      `case "\${ARDIA_DATA_DIR-unset}" in ${work}) printf "%s" '${containers(['Work'])}';; *) printf "%s" '${containers(['Shop-CANARY'])}';; esac`,
      'exit 0', '',
    ].join('\n'), 0o755);
    return log;
  }

  test('--probe-ardia reads every Ardia call from the one selected data directory', () => {
    const fix = makeFixture();
    const defaultDir = join(fix.home, '.local/share/ardia-gpui');
    const [selected, xdg] = ['selected-ardia', 'selected-xdg'].map((d) => join(fix.dir, d));
    const xdgDir = join(xdg, 'ardia-gpui');
    for (const [extra, workIn, dir, value] of [
      [{ ARDIA_DATA_DIR: selected }, ['unset', defaultDir], selected, false],
      [{ ARDIA_DATA_DIR: selected }, [selected], selected, true],
      [{ ARDIA_DATA_DIR: selected, XDG_DATA_HOME: xdg }, [xdgDir], selected, false],
      [{ XDG_DATA_HOME: xdg }, ['unset', defaultDir], xdgDir, false],
      [{ XDG_DATA_HOME: xdg }, [xdgDir], xdgDir, true],
      [{}, [defaultDir], defaultDir, true],
      [{}, ['unset'], defaultDir, false],
    ]) {
      const log = writeSessionArdia(fix, workIn);
      rmSync(log, { force: true });
      const res = runHost(['check', '--probe-ardia', '--json'], { ...fix.env, ...extra });
      expect(res.exitCode, res.stderr).toBe(0);
      expect(readFileSync(log, 'utf8'), JSON.stringify(extra)).toBe(`${dir} |${dir} profiles.list|${dir} profiles.containers|`);
      const cap = JSON.parse(res.stdout).groups.capability;
      expect(factOf(cap, 'probe.container-access'), JSON.stringify(extra)).toMatchObject({ status: 'pass', value });
      expect(`${res.stdout}\n${res.stderr}`).not.toContain('CANARY');
    }
  });

  test('--probe-ardia runs no Ardia call for an invalid data directory selection', () => {
    const fix = makeFixture();
    const log = writeSessionArdia(fix, ['unset']);
    for (const extra of [{ ARDIA_DATA_DIR: 'relative/ardia' }, { XDG_DATA_HOME: 'relative/xdg' }, { ARDIA_DATA_DIR: 'relative/ardia', XDG_DATA_HOME: join(fix.dir, 'xdg') }]) {
      const res = runHost(['check', '--probe-ardia', '--json'], { ...fix.env, ...extra });
      expect(res.exitCode, res.stderr).toBe(0);
      expect(existsSync(log), JSON.stringify(extra)).toBe(false);
      const cap = JSON.parse(res.stdout).groups.capability;
      expect(factOf(cap, 'probe.ardia.cli')).toMatchObject({ status: 'unknown', value: null });
      expect(factOf(cap, 'probe.container-access')).toMatchObject({ status: 'unknown', value: null });
      expect(factOf(cap, 'probe.container-access').detail).toContain('data directory');
    }
  });

  test('without --probe-ardia the Ardia CLI never runs and container-access stays unknown', () => {
    const fix = makeFixture();
    const log = writeFixtureArdia(fix, ['Work']);
    const res = runHost(['check', '--json'], fix.env);
    expect(res.exitCode, res.stderr).toBe(0);
    expect(existsSync(log)).toBe(false);
    const cap = JSON.parse(res.stdout).groups.capability;
    expect(factOf(cap, 'probe.container-access')).toMatchObject({ status: 'unknown', value: null });
    expect(factOf(cap, 'probe.container-access').detail).toContain('--probe-ardia');
    expect(cap.observation.facts['container-access'].state).toBe('unknown');
    expect(factOf(cap, 'probe.ardia.cli')).toMatchObject({ status: 'unknown', value: null });
  });

  test('--probe-ardia observes the Work container through read-only methods and prints no names or ids', () => {
    for (const [names, value] of [[['Work', 'Shop-CANARY'], true], [['Shop-CANARY'], false]]) {
      const fix = makeFixture();
      const log = writeFixtureArdia(fix, names);
      const before = snapshotTree(fix.home);
      for (const args of [['check', '--probe-ardia', '--json'], ['check', '--json', '--probe-ardia'], ['check', '--probe-ardia']]) {
        rmSync(log, { force: true });
        const res = runHost(args, fix.env);
        expect(res.exitCode, res.stderr).toBe(0);
        expect(readFileSync(log, 'utf8')).toBe(READ_ARGS);
        expect(`${res.stdout}\n${res.stderr}`).not.toContain('CANARY');
        expect(`${res.stdout}\n${res.stderr}`).not.toContain('Personal');
        if (!args.includes('--json')) {
          expect(res.stdout).toContain(`[pass] probe.container-access: container-access=${value}`);
          continue;
        }
        const cap = JSON.parse(res.stdout).groups.capability;
        expect(factOf(cap, 'probe.ardia.cli')).toMatchObject({ status: 'pass', value: true });
        expect(factOf(cap, 'probe.container-access')).toMatchObject({ status: 'pass', value });
        expect(cap.observation.facts['container-access']).toMatchObject({ state: 'observed', value });
      }
      expect(snapshotTree(fix.home)).toEqual(before);
    }
  });

  test('--probe-ardia never passes a malformed, duplicate or unbounded profile answer to a second call', () => {
    const list = 'methods|call|profiles.list|--json|';
    const personal = (id) => JSON.stringify([{ id, name: 'Personal' }, { id: 'pid-CANARY-2', name: 'Other-CANARY' }]);
    const doc = personal('pid-CANARY-1');
    for (const options of [
      { profiles: personal('pid-CANARY-1\n') },
      { profiles: personal('pid-CANARY-1\u0000') },
      { profiles: JSON.stringify([{ id: 'pid-CANARY-1', name: 'Personal' }, { id: 'pid-CANARY-1', name: 'Other-CANARY' }]) },
      { profiles: `${doc} ${doc}` },
      { listCommand: `printf "%s" '${doc}'; exit 1` },
      { listCommand: `exec "${BUN_BIN}" -e "process.stdout.write(JSON.stringify([{id:'pid-CANARY-1',name:'Personal'}]).padEnd(1048577, ' '))"` },
    ]) {
      const fix = makeFixture();
      const log = writeFixtureArdia(fix, ['Work'], options);
      const res = runHost(['check', '--probe-ardia', '--json'], fix.env);
      expect(res.exitCode, res.stderr).toBe(0);
      expect(readFileSync(log, 'utf8'), JSON.stringify(options).slice(0, 60)).toBe(list);
      const cap = JSON.parse(res.stdout).groups.capability;
      expect(factOf(cap, 'probe.ardia.cli')).toMatchObject({ status: 'pass', value: true });
      expect(factOf(cap, 'probe.container-access')).toMatchObject({ status: 'unknown', value: null });
      expect(`${res.stdout}\n${res.stderr}`).not.toContain('CANARY');
    }
  });

  test('--probe-ardia places teams-read only on fresh Work container evidence and keeps card denies', () => {
    const host = localHostname();
    expect(host).toBeTruthy();
    const x11 = mkdtempSync(join(SCRATCH, 'x11-'));
    const server = Bun.listen({ unix: join(x11, 'X0'), socket: { data() {} } });
    const probeText = PROBE.replaceAll('/tmp/.X11-unix', x11);
    try {
      const place = (names, card, extra = {}) => {
        const fix = makeFixture();
        if (card) writeHostCard(fix.home, host, card);
        writeFixtureArdia(fix, names);
        return runHostCheck({ home: fix.home, env: fix.env, hostname: host, probeArdia: true, probeText, ...extra }).groups.capability.placement['teams-read'];
      };
      const accepts = { accepts: ['teams-read'], denies: ['gpu'] };
      expect(place(['Work'], accepts)).toEqual({ state: 'eligible', reason: 'required facts observed' });
      expect(place(['Shop-CANARY'], accepts)).toEqual({ state: 'excluded', reason: 'container-access is false' });
      expect(place(['Work', 'Work'], accepts)).toEqual({ state: 'unknown', reason: 'container-access is unknown' });
      expect(place(['Work'], { accepts: ['heavy-cpu'], denies: ['teams-read'] })).toEqual({ state: 'excluded', reason: 'denied by host card' });
      expect(place(['Work'], null)).toMatchObject({ state: 'unknown' });
      // Without the flag the same fixture never reads the container.
      expect(place(['Work'], accepts, { probeArdia: false })).toEqual({ state: 'unknown', reason: 'ardia.cli is unknown' });
    } finally {
      server.stop(true);
    }
  });
});
