// Local read-only host preflight (`axstack host check`). Reports host facts as
// pass, fail or unknown with a detail, never printing secret values, never
// writing to HOME via the installed `axstack host` command, and never
// refreshing sudo credentials.
import { accessSync, constants, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { contextFiles } from '../../../src/context-files.js';
import { localHostname, readHosts } from '../../../src/context-hosts.js';
import { ARDIA_ANSWER_MAX_BYTES, parseObservation, PROBE, personalProfile } from '../../../src/host-capabilities.js';
import { classify, TASK_CLASSES } from '../../../src/host-placement.js';
import { harnessLocations } from '../../../src/locations.js';
import { join, resolve } from '../../../src/posixpath.js';
import { parseTomlStrict } from './toml-strict.js';

export const BASELINE_TOOLS = Object.freeze(['bun', 'git', 'gh', 'axstack']);
export const READERS = Object.freeze([
  'tools', 'identity', 'envFiles', 'mcpServers', 'limits', 't3Settings', 'timers', 'capability', 'runtimeMode',
]);
const PROBE_FACT_ORDER = Object.freeze([
  'display', 'ardia.running', 'ardia.cli', 'container-access', 'kvm', 'gpu', 'ac', 'lid', 'cpus', 'mem.total.kib', 'mem.available.kib',
]);
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const GH_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const SEMVER_2 = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SUDO_NO_N_RE = /(?:invalid|illegal|unrecognized|unknown)\s+option\b|usage:\s*sudo\b/i;
const WEEKDAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
const TIMER_DATE = String.raw`(?:n/a|-|(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s+(?:[A-Z]{2,5}|[+-]\d{2}(?::?\d{2})?))`;
const TIMER_DATE_PARTS = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s+(?:[A-Z]{2,5}|[+-](\d{2})(?::?(\d{2}))?)$/;
const TIMER_DUR_PART = String.raw`(?:\d+(?:y|yr|w|d|h|hr|min|s|ms|us)|\d+\s+(?:year|years|month|months|week|weeks|day|days))`;
const TIMER_LEFT = String.raw`(?:n/a|-|${TIMER_DUR_PART}(?:\s+${TIMER_DUR_PART})*(?:\s+left)?)`;
const TIMER_PASSED = String.raw`(?:n/a|-|${TIMER_DUR_PART}(?:\s+${TIMER_DUR_PART})*\s+ago)`;
const TIMER_LINE_RE = new RegExp(`^\\s*(${TIMER_DATE})\\s+${TIMER_LEFT}\\s+(${TIMER_DATE})\\s+${TIMER_PASSED}\\s+([A-Za-z0-9_.@-]+\\.timer)\\s+([A-Za-z0-9_.@-]+\\.service)\\s*$`);
const ARDIA_METHODS_CMD = 'timeout -k 1 5 "$A" methods </dev/null >/dev/null 2>&1; o ardia.ready.rc "$?"';
const ARDIA_CLI_PATH = '.local/share/ardia-gpui/ProgramsV3/cli/current/bin/ardia';

// Non-secret base allowlist for every child command.
export const BASE_ENV_ALLOW = Object.freeze(['PATH', 'HOME', 'LANG']);
// Explicit credential/network tier forwarded to `gh` children only.
export const GH_AUTH_ENV_ALLOW = Object.freeze([
  'GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
]);
const SUDO_ENV_ALLOW = Object.freeze(['USER', 'LOGNAME']);
const SYSTEMCTL_ENV_ALLOW = Object.freeze(['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'USER']);
const PROBE_ENV_ALLOW = Object.freeze(['XDG_RUNTIME_DIR']);

export const HELP = `Usage:
  axstack host check [--require <tool>]... [--probe-ardia] [--json]
  axstack host --help

Read-only local host preflight reporting every fact as pass, fail or unknown.

Flags:
  --require <tool>  Require an additional executable on PATH (repeatable).
  --probe-ardia     Also run the Ardia CLI to observe ardia.cli and
                    container-access (see below).
  --json            Print structured JSON instead of plain text.
  --help            Print this help and exit 0.

Side effects & isolation:
  Without --probe-ardia the installed \`axstack host\` command writes nothing to HOME
  (re-executes with --config=/dev/null, --no-env-file, cwd '/', and BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
  for itself and every child), performs no network mutations, never refreshes sudo
  credentials (uses sudo -Nnv), ignores relative PATH entries (reporting
  path.relative as unknown), and never runs git. Checkout drift is not checked yet.
  The caller's environment is trusted input (BUN_OPTIONS is excluded from the
  restart allowlist). Never executes the Ardia CLI without --probe-ardia (reports
  ardia.cli as unknown when installed using non-mutating control-socket lstat
  only, and container-access as unknown), creates no temporary files, and
  reports relative CODEX_HOME/CLAUDE_CONFIG_DIR as unknown.
  --probe-ardia runs the installed Ardia CLI with \`methods\` and, once that
  answers, \`call profiles.list\` and \`call profiles.containers\` for the
  Personal profile. Each is a read-only method under a five second timeout.
  All three use one Ardia data directory: ARDIA_DATA_DIR when set, else
  $XDG_DATA_HOME/ardia-gpui when set, else ~/.local/share/ardia-gpui. A
  relative selection runs no Ardia call and reads unknown.
  The two metadata answers must be at most 1 MiB of strict UTF-8 holding one
  JSON document (a larger answer stops the call).
  Output carries no profile or container names or ids. It never opens tabs,
  signs in, sends or changes permissions. The Ardia CLI may write its own usage
  and telemetry files under that data directory and the XDG data home
  (default ~/.local/share). container-access=true means the Personal profile
  has exactly one Work container and proves no sign-in, so verify the account
  in an owned Work tab before Teams work.
  Credential exception: GH_TOKEN, GITHUB_TOKEN, GH_HOST, GH_CONFIG_DIR,
  XDG_CONFIG_HOME, proxy and SSL cert variables pass through the launcher to
  \`gh\` children only (with GH_NO_UPDATE_NOTIFIER=1), never to other children or output.
  Reads PATH entries, ~/*.env (key names only), harness MCP configs (server
  names only), /proc/self/limits, ~/.t3/userdata/settings.json,
  ~/.t3/userdata/server-runtime.json, and ~/.config/axstack/context/hosts/*.md.
  Runs read-only probes: gh api user, gh auth status, sudo -Nnv,
  axstack --version, t3 --version, systemctl --user list-timers, and the shared
  capability PROBE.

Exit codes:
  0  Nothing required fails (unknowns and optional findings exit 0).
  2  Any required fact fails (missing baseline/--require tool or failing gh).
  1  Bad arguments or unknown subcommand.`;

const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const makeFact = (name, status, detail, extra = {}) => ({ name, status, required: Boolean(extra.required), detail, ...extra });

/** @param {Record<string, string | undefined>} rawEnv @param {readonly string[]} [allow] @param {Record<string, string>} [fixed] */
function childEnv(rawEnv, allow = [], fixed = {}) {
  const out = {};
  for (const key of [...BASE_ENV_ALLOW, ...allow]) {
    if (typeof rawEnv?.[key] === 'string') out[key] = rawEnv[key];
  }
  out.LC_ALL = 'C';
  out.BUN_RUNTIME_TRANSPILER_CACHE_PATH = '0';
  return Object.assign(out, fixed);
}

function summarizeGroup(facts, detailOverride) {
  let pass = 0;
  let fail = 0;
  let unknown = 0;
  for (const fact of facts) {
    if (fact.status === 'fail') fail += 1;
    else if (fact.status === 'unknown') unknown += 1;
    else pass += 1;
  }
  const status = fail > 0 ? 'fail' : unknown > 0 ? 'unknown' : 'pass';
  const detail = detailOverride ?? ([pass && `${pass} passed`, fail && `${fail} failed`, unknown && `${unknown} unknown`].filter(Boolean).join(', ') || 'no facts');
  return { status, detail, facts };
}

function sanitizePath(pathValue, droppedFlag = false) {
  if (typeof pathValue !== 'string' || !pathValue) return { path: '', dropped: Boolean(droppedFlag) };
  const parts = pathValue.split(':');
  const abs = parts.filter((entry) => entry.startsWith('/'));
  return { path: abs.join(':'), dropped: Boolean(droppedFlag) || abs.length !== parts.length };
}

function findOnPath(name, pathValue) {
  if (typeof pathValue !== 'string' || !pathValue) return null;
  for (const entry of pathValue.split(':')) {
    if (!entry.startsWith('/')) continue;
    const candidate = join(entry, name);
    try {
      const st = statSync(candidate);
      if (!st.isFile() || (st.mode & 0o111) === 0) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* ignore inaccessible or non-executable entries */ }
  }
  return null;
}

/** @param {string[]} argv @param {Record<string, string | undefined>} rawEnv @param {{ allow?: readonly string[], fixed?: Record<string, string>, timeout?: number }} [opts] */
function runCmd(argv, rawEnv, { allow = [], fixed = {}, timeout = 5000 } = {}) {
  try {
    const r = Bun.spawnSync(argv, { env: childEnv(rawEnv, allow, fixed), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout });
    if (r.signalCode || r.exitCode === null) return { ok: false, exitCode: null, stdout: '', stderr: '' };
    return { ok: true, exitCode: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  } catch {
    return { ok: false, exitCode: null, stdout: '', stderr: '' };
  }
}

function readTextFile(filePath, { noFollow = false } = {}) {
  let st;
  try { st = noFollow ? lstatSync(filePath) : statSync(filePath); } catch (err) {
    return { ok: false, absent: err?.code === 'ENOENT' };
  }
  if ((noFollow && st.isSymbolicLink()) || !st.isFile() || (st.mode & 0o444) === 0) return { ok: false, absent: false };
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(filePath));
    return text.includes('\0') ? { ok: false, absent: false } : { ok: true, text };
  } catch {
    return { ok: false, absent: false };
  }
}

function checkTools(requireTools, env, droppedRelativePath = false) {
  const facts = [...new Set([...BASELINE_TOOLS, ...requireTools])].map((name) => {
    const resolved = findOnPath(name, env.PATH);
    return resolved ? makeFact(name, 'pass', resolved, { required: true }) : makeFact(name, 'fail', 'not found on PATH', { required: true });
  });
  if (droppedRelativePath) facts.push(makeFact('path.relative', 'unknown', 'relative PATH entries were ignored'));
  return summarizeGroup(facts);
}

function checkIdentity(env) {
  const facts = [];
  const ghBin = findOnPath('gh', env.PATH);
  const ghOpts = { allow: GH_AUTH_ENV_ALLOW, fixed: { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' } };
  if (!ghBin) {
    facts.push(makeFact('gh.user', 'unknown', 'gh not found on PATH', { required: true }), makeFact('gh.auth', 'unknown', 'gh not found on PATH', { required: true }));
  } else {
    const userRes = runCmd([ghBin, 'api', 'user', '--jq', '.login'], env, ghOpts);
    const login = userRes.stdout.trim();
    facts.push(!userRes.ok
      ? makeFact('gh.user', 'unknown', 'gh api user could not complete', { required: true })
      : userRes.exitCode !== 0
        ? makeFact('gh.user', 'fail', `gh api user failed (exit ${userRes.exitCode})`, { required: true })
        : GH_LOGIN.test(login)
          ? makeFact('gh.user', 'pass', `login ${login}`, { required: true, value: login })
          : makeFact('gh.user', 'unknown', 'unexpected gh api user response', { required: true }));
    const authRes = runCmd([ghBin, 'auth', 'status'], env, ghOpts);
    const account = /\baccount\s+([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\b/.exec(`${authRes.stdout}\n${authRes.stderr}`)?.[1];
    facts.push(!authRes.ok
      ? makeFact('gh.auth', 'unknown', 'gh auth status could not complete', { required: true })
      : authRes.exitCode !== 0
        ? makeFact('gh.auth', 'fail', `gh auth status failed (exit ${authRes.exitCode})`, { required: true })
        : makeFact('gh.auth', 'pass', account ? `authenticated as ${account}` : 'authenticated', { required: true }));
  }

  const sudoBin = findOnPath('sudo', env.PATH);
  if (!sudoBin) {
    facts.push(makeFact('sudo', 'unknown', 'sudo not found on PATH'));
  } else {
    const sudoRes = runCmd([sudoBin, '-Nnv'], env, { allow: SUDO_ENV_ALLOW });
    facts.push(!sudoRes.ok
      ? makeFact('sudo', 'unknown', 'sudo -Nnv could not complete')
      : sudoRes.exitCode === 0
        ? makeFact('sudo', 'pass', 'non-interactive sudo available (sudo -Nnv)')
        : SUDO_NO_N_RE.test(sudoRes.stderr)
          ? makeFact('sudo', 'unknown', 'sudo -N is unsupported; skipped without refreshing credentials')
          : makeFact('sudo', 'fail', `non-interactive sudo unavailable (sudo -Nnv exited ${sudoRes.exitCode})`));
  }
  return summarizeGroup(facts);
}

export function parseEnvKeys(text) {
  const keys = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (!match) return { ok: false };
    const rest = line.slice(match[0].length).trim();
    if (rest.startsWith('"') && !/^"(?:\\.|[^"\\])*"(?:\s+#.*)?$/.test(rest)) return { ok: false };
    if (rest.startsWith("'") && !/^'[^']*'(?:\s+#.*)?$/.test(rest)) return { ok: false };
    keys.add(match[1]);
  }
  return { ok: true, keys: [...keys].sort() };
}

function checkEnvFiles(home) {
  if (!home?.startsWith('/')) return summarizeGroup([makeFact('env.files', 'unknown', 'HOME is unset or relative')]);
  let entries;
  try {
    entries = readdirSync(home, { withFileTypes: true }).filter((e) => e.name.endsWith('.env')).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch {
    return summarizeGroup([makeFact('env.files', 'unknown', 'HOME directory unreadable')]);
  }
  if (!entries.length) return summarizeGroup([makeFact('env.files', 'pass', 'no ~/*.env files found', { keys: [] })]);
  return summarizeGroup(entries.map((entry) => {
    const read = readTextFile(join(home, entry.name), { noFollow: true });
    if (!read.ok) return makeFact(entry.name, 'unknown', 'unreadable env file');
    const parsed = parseEnvKeys(read.text);
    if (!parsed.ok) return makeFact(entry.name, 'unknown', 'malformed env file');
    return makeFact(entry.name, 'pass', parsed.keys.length ? `keys: ${parsed.keys.join(', ')}` : 'no env keys', { keys: parsed.keys });
  }));
}

export function parseJsonMcpServers(text, { allowMcpKey = false } = {}) {
  let data;
  try { data = JSON.parse(text); } catch { return { ok: false }; }
  if (!isRecord(data)) return { ok: false };
  const raw = allowMcpKey && Object.hasOwn(data, 'mcp') ? data.mcp : data.mcpServers;
  if (raw === undefined) return { ok: true, servers: [] };
  if (isRecord(raw)) {
    const names = Object.keys(raw);
    if (names.some((name) => !name.trim()) || Object.values(raw).some((entry) => !isRecord(entry))) return { ok: false };
    return { ok: true, servers: names.sort() };
  }
  if (Array.isArray(raw)) {
    const names = [];
    for (const item of raw) {
      const name = isRecord(item) ? (item.name ?? item.id) : null;
      if (typeof name !== 'string' || !name.trim()) return { ok: false };
      names.push(name);
    }
    return { ok: true, servers: [...new Set(names)].sort() };
  }
  return { ok: false };
}

export function parseTomlMcpServers(text) {
  let data;
  try { data = parseTomlStrict(text); } catch { return { ok: false }; }
  if (!isRecord(data)) return { ok: false };
  const raw = data.mcp_servers;
  if (raw === undefined) return { ok: true, servers: [] };
  if (!isRecord(raw)) return { ok: false };
  const names = Object.keys(raw);
  if (names.some((name) => !name.trim()) || Object.values(raw).some((entry) => !isRecord(entry))) return { ok: false };
  return { ok: true, servers: names.sort() };
}

function antigravityConfigDir(home) {
  const skillsDir = harnessLocations().find((entry) => entry.harness === 'antigravity')?.skillsDir;
  const top = skillsDir?.startsWith('~/') ? skillsDir.slice(2).split('/')[0] : null;
  return top ? join(home, top) : null;
}

function checkMcpServers(home, env) {
  if (!home?.startsWith('/')) return summarizeGroup([makeFact('mcp.configs', 'unknown', 'HOME is unset or relative')]);
  const relClaude = typeof env.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.length > 0 && !env.CLAUDE_CONFIG_DIR.startsWith('/');
  const relCodex = typeof env.CODEX_HOME === 'string' && env.CODEX_HOME.length > 0 && !env.CODEX_HOME.startsWith('/');
  const claudeDir = !relClaude && env.CLAUDE_CONFIG_DIR ? resolve(env.CLAUDE_CONFIG_DIR) : join(home, '.claude');
  const codexDir = !relCodex && env.CODEX_HOME ? resolve(env.CODEX_HOME) : join(home, '.codex');
  const agyDir = antigravityConfigDir(home);
  const sources = [
    { name: 't3', path: join(home, '.t3/userdata/settings.json'), format: 'json' },
    { name: 'claude.user', path: join(home, '.claude.json'), format: 'json' },
    { name: 'claude.settings', path: join(claudeDir, 'settings.json'), format: 'json', relVar: relClaude ? 'CLAUDE_CONFIG_DIR' : null },
    { name: 'codex', path: join(codexDir, 'config.toml'), format: 'toml', relVar: relCodex ? 'CODEX_HOME' : null },
    ...(agyDir ? [{ name: 'antigravity', path: join(agyDir, 'settings.json'), format: 'json' }] : []),
    { name: 'opencode', path: join(home, '.config/opencode/opencode.json'), format: 'opencode' },
  ];
  const facts = [];
  for (const src of sources) {
    if (src.relVar) {
      facts.push(makeFact(src.name, 'unknown', `${src.relVar} is relative and was ignored`));
      continue;
    }
    const read = readTextFile(src.path);
    if (!read.ok) {
      if (!read.absent) facts.push(makeFact(src.name, 'unknown', 'config unreadable'));
      continue;
    }
    const parsed = src.format === 'toml' ? parseTomlMcpServers(read.text) : parseJsonMcpServers(read.text, { allowMcpKey: src.format === 'opencode' });
    facts.push(!parsed.ok
      ? makeFact(src.name, 'unknown', 'malformed MCP config')
      : makeFact(src.name, 'pass', parsed.servers.length ? `servers: ${parsed.servers.join(', ')}` : 'no MCP servers configured', { servers: parsed.servers }));
  }
  if (!facts.length) facts.push(makeFact('mcp.configs', 'unknown', 'no harness MCP config files found'));
  return summarizeGroup(facts);
}

function readUlimit(flag, procLabel, env, procLimitsPath) {
  const proc = readTextFile(procLimitsPath);
  if (proc.ok) {
    for (const line of proc.text.split('\n')) {
      if (!line.startsWith(procLabel)) continue;
      const soft = line.slice(procLabel.length).trim().split(/\s+/)[0];
      return soft && (/^\d+$/.test(soft) || soft === 'unlimited') ? soft : null;
    }
    return null;
  }
  if (!proc.absent) return null;
  const bashBin = findOnPath('bash', env.PATH);
  if (!bashBin) return null;
  const res = runCmd([bashBin, '-c', `ulimit -${flag}`], env);
  const val = res.ok && res.exitCode === 0 ? res.stdout.trim() : '';
  return /^\d+$/.test(val) || val === 'unlimited' ? val : null;
}

function parsePrefixedSemver(line, prefix) {
  const trimmed = line.trim();
  const stripped = prefix && trimmed.startsWith(`${prefix} `) ? trimmed.slice(prefix.length).trim() : trimmed;
  const bare = stripped.startsWith('v') ? stripped.slice(1) : stripped;
  return SEMVER_2.test(bare) ? trimmed : null;
}

function parseSingleLineSemver(stdout, prefix) {
  const trimmed = stdout.replace(/\r?\n$/, '');
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;
  return parsePrefixedSemver(trimmed, prefix);
}

function checkLimits(home, env, procLimitsPath) {
  const nofile = readUlimit('n', 'Max open files', env, procLimitsPath);
  const nproc = readUlimit('u', 'Max processes', env, procLimitsPath);
  const axstackBin = findOnPath('axstack', env.PATH);
  const axRes = axstackBin ? runCmd([axstackBin, '--version'], env) : null;
  const axVer = axRes?.ok && axRes.exitCode === 0 ? parseSingleLineSemver(axRes.stdout, 'axstack') : null;

  const t3Bin = findOnPath('t3', env.PATH);
  let t3Fact;
  if (t3Bin) {
    // Do not fall back to server-runtime.json when an installed `t3` fails or emits invalid SemVer.
    const t3Res = runCmd([t3Bin, '--version'], env);
    const t3Ver = t3Res.ok && t3Res.exitCode === 0 ? parseSingleLineSemver(t3Res.stdout, 't3') : null;
    t3Fact = t3Ver
      ? makeFact('t3.version', 'pass', t3Ver, { value: t3Ver })
      : makeFact('t3.version', 'unknown', 't3 --version unreadable or invalid SemVer');
  } else if (home?.startsWith('/')) {
    const rt = readTextFile(join(home, '.t3/userdata/server-runtime.json'));
    let rtVer = null;
    if (rt.ok) {
      try {
        const ver = JSON.parse(rt.text)?.serverVersion;
        if (typeof ver === 'string' && SEMVER_2.test(ver)) rtVer = ver;
      } catch { /* malformed runtime json -> unknown */ }
    }
    t3Fact = rtVer
      ? makeFact('t3.version', 'pass', rtVer, { value: rtVer })
      : makeFact('t3.version', 'unknown', 't3 version unavailable or invalid SemVer');
  } else {
    t3Fact = makeFact('t3.version', 'unknown', 't3 version unavailable');
  }

  return summarizeGroup([
    nofile ? makeFact('ulimit.nofile', 'pass', `ulimit -n: ${nofile}`, { value: nofile }) : makeFact('ulimit.nofile', 'unknown', 'ulimit -n unreadable'),
    nproc ? makeFact('ulimit.nproc', 'pass', `ulimit -u: ${nproc}`, { value: nproc }) : makeFact('ulimit.nproc', 'unknown', 'ulimit -u unreadable'),
    axVer ? makeFact('axstack.version', 'pass', axVer, { value: axVer }) : makeFact('axstack.version', 'unknown', axstackBin ? 'axstack --version unreadable or invalid SemVer' : 'axstack not found on PATH'),
    t3Fact,
  ]);
}

function mapHiddenModels(settings) {
  const hasPrefs = Object.hasOwn(settings, 'providerModelPreferences');
  const hasTop = Object.hasOwn(settings, 'hiddenModels');
  const facts = [];
  if (hasPrefs) {
    if (!isRecord(settings.providerModelPreferences)) {
      facts.push(makeFact('t3.hiddenModels', 'unknown', 'malformed providerModelPreferences in T3 settings'));
    } else {
      const providers = Object.keys(settings.providerModelPreferences).sort();
      if (!providers.length) {
        facts.push(makeFact('t3.hiddenModels', 'pass', '0 hidden model(s)', { value: {} }));
      } else {
        for (const provider of providers) {
          const pref = settings.providerModelPreferences[provider];
          if (!isRecord(pref)) {
            facts.push(makeFact(`t3.hiddenModels.${provider}`, 'unknown', `malformed providerModelPreferences.${provider}`));
            continue;
          }
          if (!Object.hasOwn(pref, 'hiddenModels') || pref.hiddenModels === undefined) {
            facts.push(makeFact(`t3.hiddenModels.${provider}`, 'pass', '0 hidden model(s)', { value: [] }));
            continue;
          }
          if (!Array.isArray(pref.hiddenModels) || !pref.hiddenModels.every((m) => typeof m === 'string')) {
            facts.push(makeFact(`t3.hiddenModels.${provider}`, 'unknown', `malformed hiddenModels for ${provider}`));
            continue;
          }
          facts.push(makeFact(`t3.hiddenModels.${provider}`, 'pass', `${pref.hiddenModels.length} hidden model(s)`, { value: [...pref.hiddenModels] }));
        }
      }
    }
  }
  if (hasTop) {
    facts.push(Array.isArray(settings.hiddenModels) && settings.hiddenModels.every((m) => typeof m === 'string')
      ? makeFact('t3.hiddenModels', 'pass', `${settings.hiddenModels.length} hidden model(s)`, { value: [...settings.hiddenModels] })
      : makeFact('t3.hiddenModels', 'unknown', 'malformed hiddenModels in T3 settings'));
  }
  if (!facts.length) facts.push(makeFact('t3.hiddenModels', 'unknown', 'hidden models not configured in T3 settings'));
  return facts;
}

function checkT3Settings(home) {
  const unknownPair = (detail) => summarizeGroup([makeFact('t3.autoPull', 'unknown', detail), makeFact('t3.hiddenModels', 'unknown', detail)]);
  if (!home?.startsWith('/')) return unknownPair('HOME is unset or relative');
  const read = readTextFile(join(home, '.t3/userdata/settings.json'));
  if (!read.ok) return unknownPair(read.absent ? 'T3 settings absent' : 'T3 settings unreadable');
  let settings;
  try { settings = JSON.parse(read.text); } catch { return unknownPair('T3 settings malformed JSON'); }
  if (!isRecord(settings)) return unknownPair('T3 settings root is not an object');

  const autoKey = Object.hasOwn(settings, 'defaultAutoPull') ? 'defaultAutoPull' : Object.hasOwn(settings, 'autoPull') ? 'autoPull' : null;
  const autoPull = !autoKey
    ? makeFact('t3.autoPull', 'unknown', 'autoPull not configured in T3 settings')
    : typeof settings[autoKey] === 'boolean'
      ? makeFact('t3.autoPull', 'pass', `${autoKey}=${settings[autoKey]}`, { value: settings[autoKey] })
      : makeFact('t3.autoPull', 'unknown', `malformed ${autoKey} in T3 settings`);
  return summarizeGroup([autoPull, ...mapHiddenModels(settings)]);
}

function validTimerDate(field) {
  if (field === '-' || field === 'n/a') return true;
  const m = TIMER_DATE_PARTS.exec(field);
  if (!m) return false;
  const dow = WEEKDAYS.indexOf(m[1]);
  const [y, mo, d, h, mi, s, oh, om] = m.slice(2).map((v) => (v === undefined ? 0 : Number(v)));
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59 || oh > 23 || om > 59) return false;
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d && dt.getUTCDay() === dow;
}

function parseSystemdTimerLine(line) {
  const match = TIMER_LINE_RE.exec(line);
  if (!match || !validTimerDate(match[1]) || !validTimerDate(match[2])) return null;
  return { unit: match[3], activates: match[4] };
}

function checkTimers(env) {
  const systemctlBin = findOnPath('systemctl', env.PATH);
  if (!systemctlBin) return summarizeGroup([makeFact('systemd.timers', 'unknown', 'systemctl not found on PATH')]);
  const res = runCmd([systemctlBin, '--user', 'list-timers', '--all', '--full', '--no-pager', '--no-legend'], env, { allow: SYSTEMCTL_ENV_ALLOW, fixed: { TZ: 'UTC' } });
  if (!res.ok || res.exitCode !== 0) {
    return summarizeGroup([makeFact('systemd.timers', 'unknown', `systemctl --user list-timers unavailable${res.ok ? ` (exit ${res.exitCode})` : ''}`)]);
  }
  const rawLines = res.stdout.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (!rawLines.length) {
    return summarizeGroup([makeFact('systemd.timers', 'pass', 'no axstack-* user timers', { timers: [] })]);
  }
  const axstackTimers = new Set();
  const invalidFacts = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const parsed = parseSystemdTimerLine(rawLines[i]);
    if (!parsed) {
      invalidFacts.push(makeFact(`systemd.timers.line.${i + 1}`, 'unknown', 'unparseable systemctl timer line'));
    } else if (parsed.unit.startsWith('axstack-')) {
      axstackTimers.add(parsed.unit);
    }
  }
  const validFacts = [...axstackTimers].sort().map((unit) => makeFact(`timer.${unit}`, 'pass', `listed timer ${unit}`, { unit }));
  if (!validFacts.length && !invalidFacts.length) {
    return summarizeGroup([makeFact('systemd.timers', 'pass', 'no axstack-* user timers', { timers: [] })]);
  }
  return summarizeGroup([...validFacts, ...invalidFacts]);
}

function loadLocalCard(home, host) {
  if (!home?.startsWith('/')) return { state: 'unreadable', card: null };
  try {
    const cards = readHosts(contextFiles(home));
    if (cards === null) return { state: 'absent', card: null };
    const card = host ? cards.find((item) => item.host === host) ?? null : null;
    return card ? { state: 'present', card } : { state: 'missing', card: null };
  } catch { return { state: 'unreadable', card: null }; }
}

function buildReadOnlyProbe(probeText = PROBE) {
  if (!probeText.includes(ARDIA_METHODS_CMD)) return null;
  const safe = probeText.replaceAll(ARDIA_METHODS_CMD, 'o ardia.ready.rc 2');
  return safe.includes('"$A" methods') ? null : safe;
}

// One read-only Ardia call as { ok, stdout }. Output past the byte bound stops
// the call, so capture stays bounded, and stderr is never read.
function callArdia(cli, args, env, ardiaEnv) {
  try {
    const r = Bun.spawnSync([cli, 'call', ...args, '--json'], {
      env: childEnv(env, PROBE_ENV_ALLOW, ardiaEnv), stdin: 'ignore', stdout: 'pipe', stderr: 'ignore',
      timeout: 5000, maxBuffer: ARDIA_ANSWER_MAX_BYTES,
    });
    const ok = r.exitCode === 0 && !r.signalCode && !r.exitedDueToTimeout && !r.exitedDueToMaxBuffer;
    return { ok, stdout: ok ? r.stdout : new Uint8Array() };
  } catch {
    return { ok: false, stdout: new Uint8Array() };
  }
}

// Reads Personal profile metadata. The containers call runs only for one
// Personal profile whose id passed the plain id grammar.
function readArdiaMetadata(env, home, ardiaEnv) {
  const cli = join(home, ARDIA_CLI_PATH);
  const profiles = callArdia(cli, ['profiles.list'], env, ardiaEnv);
  const profile = personalProfile(profiles);
  const containers = profile?.count === 1
    ? callArdia(cli, ['profiles.containers', '-p', `profile=${profile.id}`], env, ardiaEnv) : undefined;
  return { profiles, containers };
}

const selected = (env, key) => typeof env?.[key] === 'string' && env[key] !== '';

// The one Ardia data directory the socket check and every Ardia call use, or
// null for a relative selection, because a fallback could read another session.
function deriveArdiaDataDir(env, home) {
  if (selected(env, 'ARDIA_DATA_DIR')) return env.ARDIA_DATA_DIR.startsWith('/') ? env.ARDIA_DATA_DIR : null;
  if (selected(env, 'XDG_DATA_HOME')) return env.XDG_DATA_HOME.startsWith('/') ? join(env.XDG_DATA_HOME, 'ardia-gpui') : null;
  return home?.startsWith('/') ? join(home, '.local/share/ardia-gpui') : null;
}

// The environment that pins every Ardia call to one data directory, or null
// when the selection is invalid and Ardia must not run.
function ardiaCallEnv(env, home) {
  const dir = deriveArdiaDataDir(env, home);
  if (!dir) return null;
  const xdg = selected(env, 'XDG_DATA_HOME') && env.XDG_DATA_HOME.startsWith('/') ? { XDG_DATA_HOME: env.XDG_DATA_HOME } : {};
  return { ARDIA_DATA_DIR: dir, ...xdg };
}

function probeArdiaSocket(env, home, getUid = () => process.getuid?.()) {
  const dir = deriveArdiaDataDir(env, home);
  if (!dir) return 'unknown';
  try {
    const st = lstatSync(join(dir, 'ArdiaControl.sock'));
    const uid = getUid();
    return st.isSocket() && (uid === undefined || st.uid === uid) ? 'present' : 'absent';
  } catch (err) {
    return err?.code === 'ENOENT' ? 'absent' : 'unknown';
  }
}

function checkCapability({ home, env, host, runProbe, probeText, probeArdia, getUid, now }) {
  const ardiaEnv = probeArdia ? ardiaCallEnv(env, home) : null;
  const script = runProbe ? null : ardiaEnv ? probeText : buildReadOnlyProbe(probeText);
  const probeRes = runProbe
    ? runProbe()
    : script
      ? runCmd(['/bin/sh', '-c', script], env, { allow: PROBE_ENV_ALLOW, fixed: ardiaEnv ?? {}, timeout: 10000 })
      : { ok: false, exitCode: null, stdout: '', stderr: '' };
  const skipped = !runProbe && !ardiaEnv;
  const skipReason = probeArdia ? 'Ardia data directory selection is invalid' : 'read-only check skips Ardia; pass --probe-ardia';
  const probeOut = probeRes?.ok && probeRes.exitCode === 0 ? probeRes.stdout : '';
  let observation = parseObservation(probeOut, { receivedAtMs: now() });
  // Metadata is read only after methods answered, and the sample is re-read at its receive time.
  if (ardiaEnv && home?.startsWith('/') && observation.facts['ardia.cli'].value === true) {
    const ardia = readArdiaMetadata(env, home, ardiaEnv);
    observation = parseObservation(probeOut, { receivedAtMs: now(), ardia });
  }
  const receivedAtMs = observation.observedAt;
  const localCard = loadLocalCard(home, host);
  const facts = PROBE_FACT_ORDER.map((name) => {
    const fact = observation.facts[name];
    if (name === 'ardia.cli' && skipped && fact?.state !== 'observed') {
      const sock = probeArdiaSocket(env, home, getUid);
      return makeFact('probe.ardia.cli', 'unknown', `ardia.cli is unknown (read-only check skips ardia methods; control socket ${sock})`, { value: null });
    }
    if (name === 'container-access' && skipped && fact?.state !== 'observed') {
      return makeFact('probe.container-access', 'unknown', `container-access is unknown (${skipReason})`, { value: null });
    }
    return fact?.state === 'observed'
      ? makeFact(`probe.${name}`, 'pass', `${name}=${String(fact.value)}`, { value: fact.value })
      : makeFact(`probe.${name}`, 'unknown', `${name} is unknown`, { value: null });
  });
  if (localCard.card) {
    const denies = [...localCard.card.denies];
    facts.push(makeFact('card.denies', 'pass', denies.length ? `denies: ${denies.join(', ')}` : 'denies: none', { value: denies }));
  } else {
    const detail = localCard.state === 'absent' ? 'no host cards directory'
      : localCard.state === 'missing' ? `no local host card for ${host ?? 'unknown host'}` : 'local host card unreadable';
    facts.push(makeFact('card.denies', 'unknown', detail, { value: null }));
  }
  const placement = {};
  for (const task of TASK_CLASSES) {
    const verdict = classify(JSON.stringify({ card: localCard.card, observation, task, nowMs: receivedAtMs }));
    placement[task] = verdict;
    facts.push(makeFact(`placement.${task}`, verdict.state === 'unknown' ? 'unknown' : 'pass', `${verdict.state}: ${verdict.reason}`, { value: verdict.state }));
  }
  return {
    ...summarizeGroup(facts),
    card: localCard.card
      ? { state: 'present', host: localCard.card.host, accepts: [...localCard.card.accepts], denies: [...localCard.card.denies] }
      : { state: localCard.state, host: host ?? null, accepts: null, denies: null },
    observation,
    placement,
  };
}

function checkRuntimeMode() {
  const detail = 'agent runtime mode is a per-thread T3 property; check thread settings';
  return summarizeGroup([makeFact('runtimeMode', 'unknown', detail)], detail);
}

function resolveLocalHost(env, { readKernelHostname, hostnameTimeoutMs }) {
  const boundedUname = () => {
    const unameBin = findOnPath('uname', env.PATH);
    if (!unameBin) throw new Error('uname not found');
    return Bun.spawnSync([unameBin, '-n'], { env: childEnv(env), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: hostnameTimeoutMs });
  };
  return localHostname(readKernelHostname, boundedUname);
}

/**
 * @param {{
 *   requireTools?: string[], env?: Record<string, string | undefined>, home?: string,
 *   hostname?: string | (() => string | null), readKernelHostname?: () => string,
 *   hostnameTimeoutMs?: number, procLimitsPath?: string, probeText?: string, probeArdia?: boolean,
 *   getUid?: () => number | undefined,
 *   runProbe?: () => { ok: boolean, exitCode: number | null, stdout: string, stderr?: string },
 *   now?: () => number,
 * }} [options]
 */
export function runHostCheck({
  requireTools = [], env = process.env, home = env.HOME, hostname = undefined,
  readKernelHostname = undefined, hostnameTimeoutMs = 5000, procLimitsPath = '/proc/self/limits',
  probeText = PROBE, probeArdia = false, getUid = undefined, runProbe = undefined, now = () => Date.now(),
} = {}) {
  const { path: safePath, dropped: droppedRelativePath } = sanitizePath(env.PATH, env.AXSTACK_RELATIVE_PATH_DROPPED === '1');
  const cleanEnv = { ...env, PATH: safePath };
  const host = typeof hostname === 'function' ? hostname() : (hostname ?? resolveLocalHost(cleanEnv, { readKernelHostname, hostnameTimeoutMs }));
  const observedAt = now();
  const groups = {
    tools: checkTools(requireTools, cleanEnv, droppedRelativePath),
    identity: checkIdentity(cleanEnv),
    envFiles: checkEnvFiles(home),
    mcpServers: checkMcpServers(home, cleanEnv),
    limits: checkLimits(home, cleanEnv, procLimitsPath),
    t3Settings: checkT3Settings(home),
    timers: checkTimers(cleanEnv),
    capability: checkCapability({ home, env: cleanEnv, host, runProbe, probeText, probeArdia: probeArdia === true, getUid, now }),
    runtimeMode: checkRuntimeMode(),
  };
  const summary = { pass: 0, fail: 0, unknown: 0, requiredFail: 0 };
  for (const group of Object.values(groups)) {
    for (const fact of group.facts) {
      if (fact.status === 'fail') {
        summary.fail += 1;
        if (fact.required) summary.requiredFail += 1;
      } else if (fact.status === 'unknown') summary.unknown += 1;
      else summary.pass += 1;
    }
  }
  return { host: host ?? null, observedAt, status: summary.requiredFail > 0 ? 'fail' : summary.unknown > 0 ? 'unknown' : 'pass', summary, groups };
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if ((command === '--help' && rest.length === 0) || (command === 'check' && rest.length === 1 && rest[0] === '--help')) return { help: true };
  if (command !== 'check') throw new Error('expected check or --help');
  const requireTools = [];
  let json = false;
  let probeArdia = false;
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--json') {
      if (json) throw new Error('duplicate --json');
      json = true;
    } else if (token === '--probe-ardia') {
      if (probeArdia) throw new Error('duplicate --probe-ardia');
      probeArdia = true;
    } else if (token === '--require') {
      const tool = rest[++i];
      if (!tool || !TOOL_NAME.test(tool)) throw new Error('invalid --require tool name');
      if (!requireTools.includes(tool)) requireTools.push(tool);
    } else throw new Error(`unexpected argument: ${token}`);
  }
  return { help: false, json, probeArdia, requireTools };
}

function formatText(report) {
  const lines = [`host: ${report.host ?? 'unknown'} (${report.status})`];
  for (const [groupName, group] of Object.entries(report.groups)) {
    lines.push(`[${group.status}] ${groupName}: ${group.detail}`);
    for (const fact of group.facts) lines.push(`  [${fact.status}] ${fact.name}: ${fact.detail}`);
  }
  return lines.join('\n');
}

export function main(argv) {
  let opts;
  try { opts = parseArgs(argv); } catch (error) {
    console.error(`host: ${error.message}`);
    return 1;
  }
  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  const report = runHostCheck({ requireTools: opts.requireTools, probeArdia: opts.probeArdia });
  console.log(opts.json ? JSON.stringify(report, null, 2) : formatText(report));
  return report.summary.requiredFail > 0 ? 2 : 0;
}
