#!/usr/bin/env bun
// Local read-only host preflight (`axstack host check`). Reports host facts as
// pass, fail or unknown with a detail, never printing secret values, never
// writing to HOME, never refreshing sudo credentials and never running git.
import { Database } from 'bun:sqlite';
import { accessSync, closeSync, constants, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { contextFiles } from '../../../src/context-files.js';
import { localHostname, readHosts } from '../../../src/context-hosts.js';
import { parseObservation, PROBE } from '../../../src/host-capabilities.js';
import { classify, TASK_CLASSES } from '../../../src/host-placement.js';
import { harnessLocations } from '../../../src/locations.js';
import { basename, join, resolve } from '../../../src/posixpath.js';

export const BASELINE_TOOLS = Object.freeze(['bun', 'git', 'gh', 'axstack']);
const PROBE_FACT_ORDER = Object.freeze([
  'display', 'ardia.running', 'ardia.cli', 'kvm', 'gpu', 'ac', 'lid', 'cpus', 'mem.total.kib', 'mem.available.kib',
]);
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const GH_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const OID_RE = /^[0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?$/;
const SUDO_NO_N_RE = /(?:invalid|illegal|unrecognized|unknown)\s+option\b|usage:\s*sudo\b/i;

const BASE_ENV_ALLOW = Object.freeze(['PATH', 'HOME', 'LANG']);
const GH_ENV_ALLOW = Object.freeze([
  'GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
]);
const SUDO_ENV_ALLOW = Object.freeze(['USER', 'LOGNAME']);
const SYSTEMCTL_ENV_ALLOW = Object.freeze(['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'USER']);
const PROBE_ENV_ALLOW = Object.freeze(['XDG_RUNTIME_DIR']);

export const HELP = `Usage:
  axstack host check [--require <tool>]... [--json]
  axstack host --help

Read-only local host preflight reporting every fact as pass, fail or unknown.

Flags:
  --require <tool>  Require an additional executable on PATH (repeatable).
  --json            Print structured JSON instead of plain text.
  --help            Print this help and exit 0.

Side effects:
  Read-only: writes nothing to HOME or disk, performs no network mutations,
  never refreshes sudo credentials (uses sudo -Nnv), never runs git, and runs
  every child command with an explicit minimal environment allowlist.
  Reads PATH entries, ~/*.env (key names only), harness MCP configs (server
  names only), /proc/self/limits, ~/.t3/userdata/settings.json,
  ~/.t3/userdata/server-runtime.json, ~/.t3/userdata/statev2.sqlite (immutable
  read-only; uncheckpointed -wal reads unknown), checkout .git ref/config files,
  and ~/.config/axstack/context/hosts/*.md.
  Runs read-only probes: gh api user, gh auth status, sudo -Nnv,
  axstack --version, t3 --version, systemctl --user list-timers, and the shared
  capability PROBE.

Exit codes:
  0  No required fact failed (unknowns and optional findings still exit 0).
  2  One or more required facts failed (missing baseline/--require tool or gh).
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

function findOnPath(name, pathValue) {
  if (typeof pathValue !== 'string' || !pathValue) return null;
  for (const entry of pathValue.split(':')) {
    if (!entry) continue;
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
  // Treat mode 0000 as unreadable even under root, so unreadable fixtures stay unknown.
  if ((noFollow && st.isSymbolicLink()) || !st.isFile() || (st.mode & 0o444) === 0) return { ok: false, absent: false };
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(filePath));
    return text.includes('\0') ? { ok: false, absent: false } : { ok: true, text };
  } catch {
    return { ok: false, absent: false };
  }
}

function checkTools(requireTools, env) {
  return summarizeGroup([...new Set([...BASELINE_TOOLS, ...requireTools])].map((name) => {
    const resolved = findOnPath(name, env.PATH);
    return resolved ? makeFact(name, 'pass', resolved, { required: true }) : makeFact(name, 'fail', 'not found on PATH', { required: true });
  }));
}

function checkIdentity(env) {
  const facts = [];
  const ghBin = findOnPath('gh', env.PATH);
  const ghOpts = { allow: GH_ENV_ALLOW, fixed: { GH_PROMPT_DISABLED: '1' } };
  if (!ghBin) {
    facts.push(makeFact('gh.user', 'unknown', 'gh not found on PATH'), makeFact('gh.auth', 'unknown', 'gh not found on PATH'));
  } else {
    const userRes = runCmd([ghBin, 'api', 'user', '--jq', '.login'], env, ghOpts);
    const login = userRes.stdout.trim();
    facts.push(!userRes.ok
      ? makeFact('gh.user', 'unknown', 'gh api user could not complete')
      : userRes.exitCode !== 0
        ? makeFact('gh.user', 'fail', `gh api user failed (exit ${userRes.exitCode})`, { required: true })
        : GH_LOGIN.test(login)
          ? makeFact('gh.user', 'pass', `login ${login}`, { required: true, value: login })
          : makeFact('gh.user', 'unknown', 'unexpected gh api user response'));
    const authRes = runCmd([ghBin, 'auth', 'status'], env, ghOpts);
    const account = /\baccount\s+([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\b/.exec(`${authRes.stdout}\n${authRes.stderr}`)?.[1];
    facts.push(!authRes.ok
      ? makeFact('gh.auth', 'unknown', 'gh auth status could not complete')
      : authRes.exitCode !== 0
        ? makeFact('gh.auth', 'fail', `gh auth status failed (exit ${authRes.exitCode})`, { required: true })
        : makeFact('gh.auth', 'pass', account ? `authenticated as ${account}` : 'authenticated', { required: true }));
  }

  const sudoBin = findOnPath('sudo', env.PATH);
  if (!sudoBin) {
    facts.push(makeFact('sudo', 'unknown', 'sudo not found on PATH'));
  } else {
    // Use sudo -Nnv so cached credentials are never refreshed.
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
    return Object.values(raw).some((entry) => !isRecord(entry)) ? { ok: false } : { ok: true, servers: Object.keys(raw).sort() };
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
  try { data = Bun.TOML.parse(text); } catch { return { ok: false }; }
  if (!isRecord(data)) return { ok: false };
  const raw = data.mcp_servers;
  if (raw === undefined) return { ok: true, servers: [] };
  return !isRecord(raw) || Object.values(raw).some((entry) => !isRecord(entry)) ? { ok: false } : { ok: true, servers: Object.keys(raw).sort() };
}

function antigravityConfigDir(home) {
  const skillsDir = harnessLocations().find((entry) => entry.harness === 'antigravity')?.skillsDir;
  const top = skillsDir?.startsWith('~/') ? skillsDir.slice(2).split('/')[0] : null;
  return top ? join(home, top) : null;
}

function checkMcpServers(home, env) {
  if (!home?.startsWith('/')) return summarizeGroup([makeFact('mcp.configs', 'unknown', 'HOME is unset or relative')]);
  const claudeDir = env.CLAUDE_CONFIG_DIR ? resolve(env.CLAUDE_CONFIG_DIR) : join(home, '.claude');
  const codexDir = env.CODEX_HOME ? resolve(env.CODEX_HOME) : join(home, '.codex');
  const agyDir = antigravityConfigDir(home);
  const sources = [
    { name: 't3', path: join(home, '.t3/userdata/settings.json'), format: 'json' },
    { name: 'claude.user', path: join(home, '.claude.json'), format: 'json' },
    { name: 'claude.settings', path: join(claudeDir, 'settings.json'), format: 'json' },
    { name: 'codex', path: join(codexDir, 'config.toml'), format: 'toml' },
    ...(agyDir ? [{ name: 'antigravity', path: join(agyDir, 'settings.json'), format: 'json' }] : []),
    { name: 'opencode', path: join(home, '.config/opencode/opencode.json'), format: 'opencode' },
  ];
  const facts = [];
  for (const src of sources) {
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
      if (soft && (/^\d+$/.test(soft) || soft === 'unlimited')) return soft;
    }
  }
  const bashBin = findOnPath('bash', env.PATH);
  if (!bashBin) return null;
  const res = runCmd([bashBin, '-c', `ulimit -${flag}`], env);
  const val = res.ok && res.exitCode === 0 ? res.stdout.trim() : '';
  return /^\d+$/.test(val) || val === 'unlimited' ? val : null;
}

function checkLimits(home, env, procLimitsPath) {
  const nofile = readUlimit('n', 'Max open files', env, procLimitsPath);
  const nproc = readUlimit('u', 'Max processes', env, procLimitsPath);
  const axstackBin = findOnPath('axstack', env.PATH);
  const axRes = axstackBin ? runCmd([axstackBin, '--version'], env, { fixed: { BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' } }) : null;
  const axVer = axRes?.ok && axRes.exitCode === 0 ? axRes.stdout.trim().split('\n')[0]?.trim() : '';
  const t3Bin = findOnPath('t3', env.PATH);
  const t3Res = t3Bin ? runCmd([t3Bin, '--version'], env) : null;
  let t3Ver = t3Res?.ok && t3Res.exitCode === 0 ? t3Res.stdout.trim().split('\n')[0]?.trim() || null : null;
  if (!t3Ver && home?.startsWith('/')) {
    const rt = readTextFile(join(home, '.t3/userdata/server-runtime.json'));
    if (rt.ok) {
      try {
        const ver = JSON.parse(rt.text)?.serverVersion;
        if (typeof ver === 'string' && /^v?\d+\.\d+\.\d+(?:[.-][A-Za-z0-9.+-]{1,32})?$/.test(ver.trim())) t3Ver = ver.trim();
      } catch { /* ignore malformed runtime json */ }
    }
  }
  return summarizeGroup([
    nofile ? makeFact('ulimit.nofile', 'pass', `ulimit -n: ${nofile}`, { value: nofile }) : makeFact('ulimit.nofile', 'unknown', 'ulimit -n unreadable'),
    nproc ? makeFact('ulimit.nproc', 'pass', `ulimit -u: ${nproc}`, { value: nproc }) : makeFact('ulimit.nproc', 'unknown', 'ulimit -u unreadable'),
    axVer ? makeFact('axstack.version', 'pass', axVer, { value: axVer }) : makeFact('axstack.version', 'unknown', axstackBin ? 'axstack --version unreadable' : 'axstack not found on PATH'),
    t3Ver ? makeFact('t3.version', 'pass', t3Ver, { value: t3Ver }) : makeFact('t3.version', 'unknown', 't3 version unavailable'),
  ]);
}

// ---------- checkout drift without running git ----------

const isSafeRef = (ref) => typeof ref === 'string' && ref.startsWith('refs/')
  && !ref.includes('\0') && !ref.split('/').some((part) => !part || part === '.' || part === '..');

function resolveRefOid(gitDir, commonDir, refName, depth = 0) {
  if (depth > 5 || !isSafeRef(refName)) return null;
  for (const base of gitDir === commonDir ? [gitDir] : [gitDir, commonDir]) {
    const loose = readTextFile(join(base, refName));
    if (loose.ok) {
      const line = loose.text.trim();
      if (line.startsWith('ref:')) return resolveRefOid(gitDir, commonDir, line.slice(4).trim(), depth + 1);
      return OID_RE.test(line) ? line.toLowerCase() : null;
    }
    if (!loose.absent) return null;
  }
  const packed = readTextFile(join(commonDir, 'packed-refs'));
  if (!packed.ok) return null;
  for (const line of packed.text.split(/\r?\n/)) {
    if (!line || line.startsWith('#') || line.startsWith('^')) continue;
    const m = /^([0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?)\s+(\S+)$/.exec(line);
    if (m && m[2] === refName) return m[1].toLowerCase();
  }
  return null;
}

function matchRefspecPattern(pattern, ref) {
  const star = pattern.indexOf('*');
  if (star === -1) return pattern === ref ? '' : null;
  if (pattern.indexOf('*', star + 1) !== -1) return null;
  const [pre, post] = [pattern.slice(0, star), pattern.slice(star + 1)];
  return ref.startsWith(pre) && ref.endsWith(post) && ref.length >= pre.length + post.length
    ? ref.slice(pre.length, ref.length - post.length)
    : null;
}

function parseGitConfigValue(raw) {
  let out = '';
  let inQuote = false;
  let unquotedTrail = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (!inQuote && (ch === '#' || ch === ';')) break;
    if (ch === '"') {
      inQuote = !inQuote;
      unquotedTrail = 0;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 >= raw.length) return null; // line continuation unsupported
      const esc = raw[++i];
      const mapped = esc === '\\' ? '\\' : esc === '"' ? '"' : esc === 'n' ? '\n' : esc === 't' ? '\t' : esc === 'b' ? '\b' : null;
      if (mapped === null) return null;
      out += mapped;
      unquotedTrail = 0;
      continue;
    }
    out += ch;
    unquotedTrail = !inQuote && (ch === ' ' || ch === '\t') ? unquotedTrail + 1 : 0;
  }
  if (inQuote) return null;
  return unquotedTrail > 0 ? out.slice(0, -unquotedTrail) : out;
}

function parseGitTrackingConfig(configText, branch) {
  let sectionType = '';
  let sectionName = '';
  let remote = null;
  let merge = null;
  const fetches = new Map();
  for (const rawLine of configText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      const sec = /^\[\s*([A-Za-z][A-Za-z0-9-]*)(?:\s+"((?:\\.|[^"\\])*)"|\s*\.\s*([A-Za-z0-9.-]+))?\s*\](?:\s*[#;].*)?$/.exec(line);
      if (!sec) return null;
      sectionType = sec[1].toLowerCase();
      if (sectionType === 'include' || sectionType === 'includeif') return null;
      sectionName = sec[2] !== undefined ? sec[2].replace(/\\(.)/g, '$1') : (sec[3] ?? '');
      continue;
    }
    if (!sectionType) return null;
    const eq = line.indexOf('=');
    const rawKey = (eq === -1 ? line.replace(/\s*[#;].*$/, '') : line.slice(0, eq)).trim();
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(rawKey)) return null;
    const val = eq === -1 ? 'true' : parseGitConfigValue(line.slice(eq + 1).trimStart());
    if (val === null) return null;
    const key = rawKey.toLowerCase();
    if (sectionType === 'branch' && sectionName === branch) {
      if (key === 'remote') remote = val;
      else if (key === 'merge') merge = val;
    } else if (sectionType === 'remote' && key === 'fetch') {
      fetches.set(sectionName, [...(fetches.get(sectionName) ?? []), val]);
    }
  }
  if (!remote || !merge) return null;
  const fullMerge = merge.startsWith('refs/') ? merge : `refs/heads/${merge}`;
  if (remote === '.') return fullMerge;
  const specs = fetches.get(remote);
  if (!specs?.length) return null;
  for (const spec of specs) {
    if (spec.startsWith('^') && matchRefspecPattern(spec.slice(1), fullMerge) !== null) return null;
  }
  for (const spec of specs) {
    if (spec.startsWith('^')) continue;
    const cleaned = spec.replace(/^\+/, '');
    const colon = cleaned.indexOf(':');
    if (colon <= 0) return null;
    const [src, dst] = [cleaned.slice(0, colon), cleaned.slice(colon + 1)];
    const captured = matchRefspecPattern(src, fullMerge);
    if (captured === null) continue;
    if (!src.includes('*')) return dst.includes('*') ? null : dst;
    const dstStar = dst.indexOf('*');
    if (dstStar === -1 || dst.indexOf('*', dstStar + 1) !== -1) return null;
    return `${dst.slice(0, dstStar)}${captured}${dst.slice(dstStar + 1)}`;
  }
  return null;
}

export function checkCheckoutDrift(workspaceRoot, label = basename(workspaceRoot)) {
  const dotGit = join(workspaceRoot, '.git');
  let st;
  try { st = lstatSync(dotGit); } catch (err) {
    return makeFact(label, 'unknown', err?.code === 'ENOENT' ? 'not a git checkout' : 'unreadable .git', { path: workspaceRoot });
  }
  let gitDir = dotGit;
  let commonDir = dotGit;
  if (st.isFile()) {
    const ptr = readTextFile(dotGit);
    const match = ptr.ok ? /^gitdir:\s*(.+)$/.exec(ptr.text.trim()) : null;
    if (!match) return makeFact(label, 'unknown', 'unreadable .git pointer', { path: workspaceRoot });
    gitDir = resolve(workspaceRoot, match[1].trim());
    const common = readTextFile(join(gitDir, 'commondir'));
    commonDir = common.ok && common.text.trim() ? resolve(gitDir, common.text.trim()) : gitDir;
  } else if (!st.isDirectory()) return makeFact(label, 'unknown', 'unsupported .git entry', { path: workspaceRoot });

  const head = readTextFile(join(gitDir, 'HEAD'));
  if (!head.ok) return makeFact(label, 'unknown', 'unreadable HEAD', { path: workspaceRoot });
  const headText = head.text.trim();
  if (OID_RE.test(headText)) return makeFact(label, 'unknown', 'detached HEAD (no upstream ref)', { path: workspaceRoot });
  if (!headText.startsWith('ref:')) return makeFact(label, 'unknown', 'malformed HEAD', { path: workspaceRoot });
  const headRef = headText.slice(4).trim();
  if (!headRef.startsWith('refs/heads/') || !isSafeRef(headRef)) return makeFact(label, 'unknown', 'HEAD is not on a local branch', { path: workspaceRoot });
  const branch = headRef.slice('refs/heads/'.length);
  const headOid = resolveRefOid(gitDir, commonDir, headRef);
  if (!headOid) return makeFact(label, 'unknown', `HEAD ref ${branch} unreadable or unborn`, { path: workspaceRoot });

  const cfg = readTextFile(join(commonDir, 'config'));
  if (!cfg.ok) return makeFact(label, 'unknown', 'git config unreadable', { path: workspaceRoot });
  const upstreamRef = parseGitTrackingConfig(cfg.text, branch);
  if (!upstreamRef || !isSafeRef(upstreamRef)) return makeFact(label, 'unknown', `branch ${branch} has no mapped upstream`, { path: workspaceRoot });
  const upstreamOid = resolveRefOid(gitDir, commonDir, upstreamRef);
  if (!upstreamOid) return makeFact(label, 'unknown', `upstream ref ${upstreamRef} missing or unreadable`, { path: workspaceRoot });
  const shortUpstream = upstreamRef.replace(/^refs\/(?:remotes|heads)\//, '');
  return headOid === upstreamOid
    ? makeFact(label, 'pass', `${branch} matches ${shortUpstream} (${headOid.slice(0, 8)})`, { path: workspaceRoot })
    : makeFact(label, 'fail', `${branch} (${headOid.slice(0, 8)}) differs from ${shortUpstream} (${upstreamOid.slice(0, 8)})`, { path: workspaceRoot });
}

function readSqliteHeaderMode(dbPath) {
  let fd;
  try {
    const st = statSync(dbPath);
    if (!st.isFile() || (st.mode & 0o444) === 0 || st.size < 20) return { ok: false };
    fd = openSync(dbPath, 'r');
    const buf = Buffer.alloc(20);
    if (readSync(fd, buf, 0, 20, 0) < 20 || buf.subarray(0, 16).toString('utf8') !== 'SQLite format 3\0') return { ok: false };
    return { ok: true, wal: buf[18] === 2 || buf[19] === 2 };
  } catch (err) {
    return { ok: false, absent: err?.code === 'ENOENT' };
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
  }
}

function snapshotDbState(dbPath) {
  try {
    const st = statSync(dbPath);
    if (!st.isFile()) return { ok: false, detail: 'T3 project database unreadable or invalid' };
    const walStat = lstatSync(`${dbPath}-wal`, { throwIfNoEntry: false });
    if (walStat && (!walStat.isFile() || walStat.size > 0)) {
      return { ok: false, detail: 'T3 project database has uncheckpointed writes (-wal); freshness cannot be established' };
    }
    return { ok: true, id: `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}` };
  } catch {
    return { ok: false, detail: 'T3 project database WAL state unreadable' };
  }
}

function readT3Projects(home, env) {
  const dbPath = join(home, '.t3/userdata/statev2.sqlite');
  const header = readSqliteHeaderMode(dbPath);
  if (!header.ok) return { ok: false, detail: header.absent ? 'T3 project database not found' : 'T3 project database unreadable or invalid' };
  const before = snapshotDbState(dbPath);
  if (!before.ok) return before;

  const sql = 'SELECT title, workspace_root FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL ORDER BY workspace_root';
  let result;
  if (header.wal) {
    // WAL DBs opened normally create -shm/-wal; use -init /dev/null and immutable URI so HOME stays untouched.
    const sqliteBin = findOnPath('sqlite3', env.PATH);
    if (!sqliteBin) return { ok: false, detail: 'WAL T3 project database requires sqlite3 for zero-write read' };
    const uri = `file:${dbPath.replace(/%/g, '%25').replace(/\?/g, '%3f').replace(/#/g, '%23')}?mode=ro&immutable=1`;
    const res = runCmd([sqliteBin, '-init', '/dev/null', '-json', uri, sql], env);
    if (!res.ok || res.exitCode !== 0) return { ok: false, detail: 'T3 project database unreadable' };
    if (!res.stdout.trim()) result = { ok: true, projects: [] };
    else {
      try {
        const rows = JSON.parse(res.stdout);
        result = Array.isArray(rows) ? { ok: true, projects: rows } : { ok: false, detail: 'T3 project query malformed' };
      } catch { result = { ok: false, detail: 'T3 project query malformed' }; }
    }
  } else {
    let db;
    try {
      db = new Database(dbPath, { readonly: true });
      result = { ok: true, projects: db.query(sql).all() };
    } catch { result = { ok: false, detail: 'T3 project database unreadable' }; }
    finally { try { db?.close(); } catch { /* ignore */ } }
  }
  if (!result.ok) return result;
  const after = snapshotDbState(dbPath);
  if (!after.ok || after.id !== before.id) {
    return { ok: false, detail: 'T3 project database changed during read; freshness cannot be established' };
  }
  return result;
}

function checkCheckouts(home, env) {
  if (!home?.startsWith('/')) return summarizeGroup([makeFact('checkouts', 'unknown', 'HOME is unset or relative')]);
  const query = readT3Projects(home, env);
  if (!query.ok) return summarizeGroup([makeFact('checkouts', 'unknown', query.detail)]);
  const projects = query.projects.filter((row) => typeof row?.workspace_root === 'string' && row.workspace_root.startsWith('/'));
  if (!projects.length) return summarizeGroup([makeFact('checkouts', 'unknown', 'no active T3 project checkouts found')]);
  return summarizeGroup(projects.map((row) => checkCheckoutDrift(row.workspace_root, row.title || basename(row.workspace_root))));
}

function parseHiddenModels(settings) {
  const hasPrefs = Object.hasOwn(settings, 'providerModelPreferences');
  const hasTop = Object.hasOwn(settings, 'hiddenModels');
  if (hasTop && (!Array.isArray(settings.hiddenModels) || !settings.hiddenModels.every((m) => typeof m === 'string'))) {
    return makeFact('t3.hiddenModels', 'unknown', 'malformed hiddenModels in T3 settings');
  }
  if (hasPrefs) {
    if (!isRecord(settings.providerModelPreferences)) return makeFact('t3.hiddenModels', 'unknown', 'malformed providerModelPreferences in T3 settings');
    const hiddenByProvider = {};
    let total = 0;
    for (const [provider, pref] of Object.entries(settings.providerModelPreferences)) {
      if (!isRecord(pref)) return makeFact('t3.hiddenModels', 'unknown', 'malformed providerModelPreferences entry');
      if (!Object.hasOwn(pref, 'hiddenModels') || pref.hiddenModels === undefined) continue;
      if (!Array.isArray(pref.hiddenModels) || !pref.hiddenModels.every((m) => typeof m === 'string')) {
        return makeFact('t3.hiddenModels', 'unknown', 'malformed hiddenModels in T3 settings');
      }
      hiddenByProvider[provider] = [...pref.hiddenModels];
      total += pref.hiddenModels.length;
    }
    return makeFact('t3.hiddenModels', 'pass', `${total} hidden model(s) across ${Object.keys(hiddenByProvider).length} provider(s)`, { value: hiddenByProvider });
  }
  return hasTop
    ? makeFact('t3.hiddenModels', 'pass', `${settings.hiddenModels.length} hidden model(s)`, { value: [...settings.hiddenModels] })
    : makeFact('t3.hiddenModels', 'unknown', 'hidden models not configured in T3 settings');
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
  return summarizeGroup([autoPull, parseHiddenModels(settings)]);
}

function checkTimers(env) {
  const systemctlBin = findOnPath('systemctl', env.PATH);
  if (!systemctlBin) return summarizeGroup([makeFact('systemd.timers', 'unknown', 'systemctl not found on PATH')]);
  const res = runCmd([systemctlBin, '--user', 'list-timers', '--all', '--full', '--no-pager', '--no-legend'], env, { allow: SYSTEMCTL_ENV_ALLOW });
  if (!res.ok || res.exitCode !== 0) {
    return summarizeGroup([makeFact('systemd.timers', 'unknown', `systemctl --user list-timers unavailable${res.ok ? ` (exit ${res.exitCode})` : ''}`)]);
  }
  const timers = new Set();
  for (const line of res.stdout.split(/\r?\n/)) {
    for (const token of line.trim().split(/\s+/)) {
      if (/^axstack-[A-Za-z0-9_.@-]+\.timer$/.test(token)) timers.add(token);
    }
  }
  const sorted = [...timers].sort();
  return summarizeGroup([makeFact('systemd.timers', 'pass', sorted.length ? `timers: ${sorted.join(', ')}` : 'no axstack-* user timers', { timers: sorted })]);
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

function checkCapability({ home, env, host, runProbe, now }) {
  const probeRes = runProbe ? runProbe() : runCmd(['/bin/sh', '-c', PROBE], env, { allow: PROBE_ENV_ALLOW, timeout: 10000 });
  const receivedAtMs = now();
  const observation = parseObservation(probeRes?.ok && probeRes.exitCode === 0 ? probeRes.stdout : '', { receivedAtMs });
  const localCard = loadLocalCard(home, host);
  const facts = PROBE_FACT_ORDER.map((name) => {
    const fact = observation.facts[name];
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
 *   hostnameTimeoutMs?: number, procLimitsPath?: string,
 *   runProbe?: () => { ok: boolean, exitCode: number | null, stdout: string, stderr?: string },
 *   now?: () => number,
 * }} [options]
 */
export function runHostCheck({
  requireTools = [], env = process.env, home = env.HOME, hostname = undefined,
  readKernelHostname = undefined, hostnameTimeoutMs = 5000, procLimitsPath = '/proc/self/limits',
  runProbe = undefined, now = () => Date.now(),
} = {}) {
  const host = typeof hostname === 'function' ? hostname() : (hostname ?? resolveLocalHost(env, { readKernelHostname, hostnameTimeoutMs }));
  const observedAt = now();
  const groups = {
    tools: checkTools(requireTools, env),
    identity: checkIdentity(env),
    envFiles: checkEnvFiles(home),
    mcpServers: checkMcpServers(home, env),
    limits: checkLimits(home, env, procLimitsPath),
    checkouts: checkCheckouts(home, env),
    t3Settings: checkT3Settings(home),
    timers: checkTimers(env),
    capability: checkCapability({ home, env, host, runProbe, now }),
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
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--json') {
      if (json) throw new Error('duplicate --json');
      json = true;
    } else if (token === '--require') {
      const tool = rest[++i];
      if (!tool || !TOOL_NAME.test(tool)) throw new Error('invalid --require tool name');
      if (!requireTools.includes(tool)) requireTools.push(tool);
    } else throw new Error(`unexpected argument: ${token}`);
  }
  return { help: false, json, requireTools };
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
  const report = runHostCheck({ requireTools: opts.requireTools });
  console.log(opts.json ? JSON.stringify(report, null, 2) : formatText(report));
  return report.summary.requiredFail > 0 ? 2 : 0;
}

if (import.meta.main) process.exitCode = main(Bun.argv.slice(2));
