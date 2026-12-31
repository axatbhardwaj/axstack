#!/usr/bin/env -S -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u NODE_V8_COVERAGE node
// Adapted from Axstack 12.0.0, tools/axnet-load/axnet-load.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { execFile } from 'node:child_process';
// axnet-load: sample past load on every axnet host and recommend where to start a thread.
import { closeSync, constants, fstatSync, lstatSync, openSync,
  readSync } from 'node:fs';
import {
  DEFAULT_HOST_CEILINGS,
  DEFAULT_HOST_PRIORITY,
  DEFAULT_LOAD_CAPS,
  formatTable,
  PROBE_COMMAND,
  parseProbe,
  rankHosts,
  rankPlacement,
  validHostName,
} from './ranking.mjs';
import { clip, formatHolds, formatJsonReport, holdWarnings, isHostName, kernelHostName, loadProbeArgs, readBounded, readHolds, sampleFleet } from './holds.mjs';
import { MAX_PLACEMENT_EVIDENCE_BYTES, parsePlacementEvidence } from './placement-evidence.mjs';
import { validPlacementPolicy } from './placement-capacity.mjs';

const HELP = `Usage: node load.mjs [options]

Samples every host in the fleet manifest in parallel and recommends the
highest-priority routing-pool host with headroom for starting a new thread.

Past load is the kernel 1/5/15-minute load average (/proc/loadavg), divided
by the host's available CPUs (nproc); it is not an instant CPU percentage.
Memory headroom is MemAvailable from /proc/meminfo. The pressure column is
(0.5*1m + 0.3*5m + 0.2*15m) / CPUs. The fleet manifest may set per-host
loadCaps and hostCeilings as fractions (for example 0.75), plus an ordered
hostPriority list.
Host ceilings scale the disk IOPS, I/O stall and memory limits. On a host
without a load cap, pressure is divided by its ceiling and must stay
<= --max-load.
Eligible hosts with headroom are ranked by priority order first. Hosts with equal priority
(unlisted hosts, or all hosts under --priority none) are then ranked by
effective resource pressure: the highest of CPU pressure, disk IOPS and
I/O stall PSI, each as a share of that host's own limit. Remaining ties
go to more usable memory, then host name.
A host also needs io PSI within the scaled --max-io-psi and usable
MemAvailable >= --min-mem-gib. Disk IOPS above the scaled --max-iops limit
block headroom unless weighted IO PSI is below 5% and IOPS are below 3x
that limit. These brief spikes still affect ranking and emit a warning.
Every manifest host is listed; hosts in both the manifest and the
routing pool are eligible. Unreachable hosts are reported and the others are
still ranked.

Host holds are read before sampling and again before ranking. A fully held host
is listed but never contacted, and a lightly held host is never recommended. If
the hold record or its last context sync can't be trusted, hold state is
unknown: no other host is contacted and none is recommended. No option bypasses
a hold. While this machine is fully held, no host is recommended.
A host must also be confirmed by the default fleet manifest, as its exact short
name or that name plus the manifest's tailnet. IP addresses and other aliases
are listed but never contacted.

Probes are read-only: '${PROBE_COMMAND}'.
The local host is read directly; others use 'ssh <short-name>' with
BatchMode=yes, a connect timeout, no forwarding and your ssh config's host keys.
SSH config can't redirect, proxy or share these connections.
No files or scratch are written. No T3 calls, worker launches, scheduling,
or service changes occur. Placement evidence is read once per invocation.

Options:
  --json               Print the JSON report instead of the table
  --holds              Print only the host holds and the hosts that may be
                       offered. Contacts nothing and reads no load. Combine only
                       with --json and --local. Exits 2 if hold state is unknown
  --fleet and --routing require regular files containing UTF-8 JSON.
                       Neither file may exceed 64 KiB
  --fleet <path>       Fleet manifest. Default ~/.config/axstack/fleet.json
                       Only if absent, read ~/.config/haoshoku/fleet.json
                       Implicit manifests reject symlinks. Use an explicit
                       --fleet path for intentional links. The default manifest
                       still decides which of its hosts are confirmed.
  --routing <path>     Override both defaults, including invalid ones.
                       Default ~/.config/axstack/fleet-routing.json
                       Only if absent, read ~/.config/haoshoku/fleet-routing.json
                       Implicit pools reject symlinks. Every pool entry
                       must be a valid host name. Invalid or unreadable
                       pools stop before probes. No migration writes.
  --local <host>       Name of this host (default: kernel hostname); a name not in
                       the manifest probes every host over ssh
                       (holds always follow the kernel hostname)
  --timeout <sec>      Per-host probe limit in seconds (default 8)
  --max-load <n>       Use one pressure limit for all hosts, scaled by ceilings.
                       Setting it turns every load cap off. Hosts without a
                       load cap otherwise use 0.8
  --min-mem-gib <n>    Lowest MemAvailable GiB with headroom (default 2)
  --max-iops <n>       Disk IOPS threshold before host ceilings (default 2000)
  --max-io-psi <pct>   Highest weighted I/O stall PSI % with headroom (default 25)
  --ceiling <host=pct> Per-host capacity ceiling in (0, 100], repeatable
                       (default 100% unless the manifest specifies a ceiling).
                       Setting it turns that host's load cap off, so that
                       the ceiling scales its load limit too
  --priority <hosts>   Comma-separated host priority order, or "none".
                       Load caps still apply
  --placement-evidence <file>
                       Read private UTF-8 JSON (at most 1 MiB)
                       from a caller-owned regular file with no group or
                       other access and no final symlink. Accepts version 1 fixture
                       evidence and version 2 derived live evidence. Filter supplied
                       work, fleet, dispatch, quota and slot evidence before
                       ranking peers; use exact local fallback when none pass.
                       The fleet manifest must explicitly list localOnlyOrigins
                       and closedLidHosts, which may be empty arrays.
                       Advisory only: ranking grants no authority and
                       launches nothing. Drivers act on it only for
                       eligible read-only workers; remote writers stay
                       disabled.
                       No evidence collection beyond load probes.
  --help               Show this help

Exit codes: 0 recommendation made, 1 invalid input or error,
            2 no eligible host has headroom, no eligible placement route, every
            eligible host is held or hold state is unknown.

Run: node load.mjs --json
`;

const NUMBER_FLAGS = { '--timeout': 'timeout', '--max-load': 'maxLoad', '--min-mem-gib': 'minMemGib', '--max-iops': 'maxIops', '--max-io-psi': 'maxIoPsi' };
const PATH_FLAGS = { '--fleet': 'fleet', '--routing': 'routing', '--local': 'local' };

function parseCeiling(spec) {
  const eq = spec.indexOf('=');
  if (eq <= 0 || eq === spec.length - 1) throw new Error(`--ceiling expects <host=pct>, got ${JSON.stringify(spec)}`);
  const host = spec.slice(0, eq);
  const pct = Number(spec.slice(eq + 1));
  if (!validHostName(host)) throw new Error(`--ceiling has invalid host name: ${JSON.stringify(host)}`);
  if (!Number.isFinite(pct) || pct <= 0 || pct > 100) throw new Error(`--ceiling pct must be in (0, 100], got ${JSON.stringify(spec)}`);
  return [host, pct / 100];
}

function parsePriority(spec) {
  if (spec === 'none') return [];
  const hosts = spec.split(',');
  if (hosts.some((host) => !validHostName(host))) {
    throw new Error(`--priority expects comma-separated host names or "none", got ${JSON.stringify(spec)}`);
  }
  return hosts;
}

function parseArgs(argv) {
  const opts = {
    json: false,
    help: false,
    holds: false,
    fleet: null,
    routing: null,
    local: null,
    placementEvidence: null,
    timeout: 8,
    maxLoad: 0.8,
    minMemGib: 2,
    maxIops: 2000,
    maxIoPsi: 25,
    hostCeilings: Object.create(null),
    useLoadCaps: true,
    hostPriority: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--json') opts.json = true;
    else if (flag === '--help' || flag === '-h') opts.help = true;
    else if (flag === '--holds') opts.holds = true;
    else if (flag === '--placement-evidence') {
      if (opts.placementEvidence !== null) throw new Error(`duplicate ${flag}`);
      const path = argv[++i];
      if (!path || path.startsWith('--')) throw new Error(`${flag} needs a file`);
      opts.placementEvidence = path;
    }
    else if (flag === '--ceiling') {
      const value = argv[++i];
      if (value === undefined) throw new Error('--ceiling needs a value');
      const [host, ceiling] = parseCeiling(value);
      opts.hostCeilings[host] = ceiling;
    } else if (flag === '--priority') {
      const value = argv[++i];
      if (value === undefined) throw new Error('--priority needs a value');
      opts.hostPriority = parsePriority(value);
    } else if (Object.hasOwn(NUMBER_FLAGS, flag) || Object.hasOwn(PATH_FLAGS, flag)) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error(`${flag} needs a value`);
      if (flag === '--local' && !isHostName(value)) throw new Error('--local needs a valid host name');
      if (Object.hasOwn(PATH_FLAGS, flag)) opts[PATH_FLAGS[flag]] = value;
      else {
        const number = Number(value);
        if (!Number.isFinite(number) || number <= 0) throw new Error(`${flag} needs a positive number`);
        opts[NUMBER_FLAGS[flag]] = number;
        if (flag === '--max-load') opts.useLoadCaps = false;
      }
    } else throw new Error(`unknown option ${flag}`);
  }
  const allowed = ['--holds', '--json', '--help', '-h', '--local'];
  if (opts.holds && argv.some((flag, i) => !allowed.includes(flag) && argv[i - 1] !== '--local')) {
    throw new Error('--holds accepts only --json and --local');
  }
  return opts;
}

function defaultConfigPath(filename, label, flag) {
  const config = `${process.env.HOME ?? ''}/.config`;
  for (const owner of ['axstack', 'haoshoku']) {
    const directory = `${config}/${owner}`;
    const path = `${directory}/${filename}`;
    // Inspect parents too, because a dangling directory link also yields ENOENT.
    try {
      for (const parent of [config, directory]) {
        if (!lstatSync(parent).isDirectory()) {
          throw new Error(`unsafe directory, use ${flag} for intentional links`);
        }
      }
      if (!lstatSync(path).isFile()) {
        throw new Error(`unsafe file, use ${flag} for intentional links`);
      }
      return path;
    } catch (error) {
      if (owner === 'axstack' && error.code === 'ENOENT') continue;
      throw new Error(`cannot read ${label} ${path}: ${error.code ?? error.message}`);
    }
  }
}

function defaultFleet() {
  return defaultConfigPath('fleet.json', 'fleet manifest', '--fleet');
}

function defaultRouting() {
  return defaultConfigPath('fleet-routing.json', 'routing pool', '--routing');
}

function readJson(path, what, implicit = false) {
  let fd;
  let reason = 'expected a regular file';
  try {
    const flags = constants.O_RDONLY | constants.O_NONBLOCK | (implicit ? constants.O_NOFOLLOW : 0);
    fd = openSync(path, flags);
    if (!fstatSync(fd).isFile()) throw new Error(reason);
    reason = 'file is over 64 KiB or changed while reading';
    const bytes = readBounded(fd);
    reason = 'invalid JSON or UTF-8';
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    throw new Error(`cannot read ${what} ${path}: ${error.code ?? reason}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readPlacementEvidence(path) {
  let fd;
  let bytes;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.uid !== BigInt(process.getuid())
      || (stat.mode & 0o077n) !== 0n) {
      throw new Error('expected a private, caller-owned regular file');
    }
    if (stat.size > MAX_PLACEMENT_EVIDENCE_BYTES) {
      throw new Error('file exceeds 1 MiB');
    }
    const buffer = new Uint8Array(MAX_PLACEMENT_EVIDENCE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const size = readSync(fd, buffer, length, buffer.length - length, null);
      if (size === 0) break;
      length += size;
    }
    const after = fstatSync(fd, { bigint: true });
    if (after.size !== BigInt(length) || after.ctimeNs !== stat.ctimeNs
      || after.mtimeNs !== stat.mtimeNs) {
      throw new Error('file changed while reading');
    }
    bytes = buffer.subarray(0, length);
  } catch (error) {
    throw new Error(`cannot read placement evidence: ${error.code ?? error.message}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return parsePlacementEvidence(bytes);
}

function loadConfig(opts) {
  const fleetPath = opts.fleet ?? defaultFleet();
  const fleet = readJson(fleetPath, 'fleet manifest', opts.fleet === null);
  const path = opts.routing ?? defaultRouting();
  const routing = readJson(path, 'routing pool', opts.routing === null);
  if (!Array.isArray(fleet?.hosts)) throw new Error(`fleet manifest ${fleetPath} has no hosts array`);
  if (!Array.isArray(routing?.pool) || !routing.pool.every(validHostName)) {
    throw new Error(`routing pool ${path} requires a pool array of host names`);
  }
  const manifest = fleet.hosts.filter((host) => validHostName(host?.hostname));
  if (manifest.length !== fleet.hosts.length) throw new Error(`fleet manifest ${fleetPath} has an invalid hostname`);

  const hosts = manifest.map(({ hostname }) => hostname);
  const known = new Set(hosts);
  function hostList(field, fallback) {
    if (!Object.hasOwn(fleet, field)) return fallback;
    const list = fleet[field];
    if (!Array.isArray(list) || !list.every(name => known.has(name)) || new Set(list).size !== list.length) {
      throw new Error(`fleet manifest ${fleetPath}: ${field} requires a list of distinct fleet host names`);
    }
    return list;
  }
  function hostLimits(field, fallback, max) {
    if (!Object.hasOwn(fleet, field)) return fallback;
    const limits = fleet[field];
    if (!limits || typeof limits !== 'object' || Array.isArray(limits)
      || !Object.entries(limits).every(([name, value]) =>
        known.has(name) && Number.isFinite(value) && value > 0 && value <= max)) {
      throw new Error(`fleet manifest ${fleetPath}: ${field} requires positive limits for fleet hosts (max ${max})`);
    }
    return limits;
  }
  const hostPriority = hostList('hostPriority', DEFAULT_HOST_PRIORITY);
  const hostCeilings = hostLimits('hostCeilings', DEFAULT_HOST_CEILINGS, 1);
  const loadCaps = hostLimits('loadCaps', DEFAULT_LOAD_CAPS, 10);
  const localOnlyOrigins = hostList('localOnlyOrigins', null);
  const closedLidHosts = hostList('closedLidHosts', null);
  const placementPolicy = localOnlyOrigins && closedLidHosts ? { hosts, localOnlyOrigins, closedLidHosts } : null;
  if (placementPolicy && !validPlacementPolicy(placementPolicy)) {
    throw new Error(`fleet manifest ${fleetPath}: placement requires up to 64 distinct short host names`);
  }
  return { manifest, pool: routing.pool, hostCeilings, loadCaps, hostPriority, placementPolicy };
}

// Runs one probe, bounded by a hard kill; output is ignored after a timeout.
async function runProbe(command, timeoutSec) {
  const { stdout, stderr, error } = await new Promise((resolve) => {
    const child = execFile(command[0], command.slice(1), {
      timeout: Math.ceil(timeoutSec * 1000), killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
    }, (error, stdout, stderr) => resolve({ stdout, stderr,
      // A subprocess that still holds the pipes at the deadline counts as a timeout.
      error: error ?? (child.stdout.readableEnded && child.stderr.readableEnded ? null : { killed: true }) }));
    child.stdin?.end();
  });
  if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { ok: false, error: 'probe output exceeded 1 MiB' };
  if (error?.killed || error?.signal) return { ok: false, error: `timed out after ${timeoutSec}s` };
  const code = error ? error.code : 0;
  if (code !== 0) {
    const detail = clip(stderr.trim().split('\n').pop() || 'no error output', 256);
    return { ok: false, error: `exit ${code}: ${detail}` };
  }
  try {
    return { ok: true, ...parseProbe(stdout) };
  } catch (error) {
    return { ok: false, error: clip(error.message, 256) };
  }
}

async function sample(host, probe, timeoutSec, settings) {
  const sampledAt = Date.now();
  const command = probe === 'local'
    ? ['sh', '-c', PROBE_COMMAND]
    : ['ssh', ...loadProbeArgs(host, timeoutSec, PROBE_COMMAND, settings)];
  return { ...(await runProbe(command, timeoutSec)), probe, sampledAt };
}

function printHolds(json, localLabel) {
  const holds = readHolds({ localLabel });
  for (const warning of holdWarnings(holds)) process.stderr.write(`Warning: ${warning}\n`);
  process.stdout.write(json ? `${JSON.stringify({ schemaVersion: 1, ...holds }, null, 2)}\n` : `${formatHolds(holds).join('\n')}\n`);
  return holds.state === 'valid' ? 0 : 2;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (opts.holds) return printHolds(opts.json, opts.local);
  const evidence = opts.placementEvidence
    ? readPlacementEvidence(opts.placementEvidence) : null;
  const config = loadConfig(opts);
  const { manifest, pool, placementPolicy } = config;
  const local = opts.local ?? kernelHostName();
  const { entries, holds } = await sampleFleet(manifest,
    (host, probe, settings) => sample(host, probe, opts.timeout, settings), { localLabel: opts.local });
  const capacity = {
    manifest,
    pool,
    samples: Object.fromEntries(entries),
    maxLoad: opts.maxLoad,
    minMemGib: opts.minMemGib,
    maxIops: opts.maxIops,
    maxIoPsi: opts.maxIoPsi,
    hostCeilings: { ...config.hostCeilings, ...opts.hostCeilings },
    loadCaps: opts.useLoadCaps ? Object.fromEntries(Object.entries(config.loadCaps)
      .filter(([host]) => !Object.hasOwn(opts.hostCeilings, host))) : {},
    hostPriority: opts.hostPriority ?? config.hostPriority,
    holds,
  };
  const now = Date.now();
  const result = evidence
    ? rankPlacement({ ...capacity, evidence, localHost: local, now, placementPolicy })
    : rankHosts(capacity);
  const report = { generatedAt: new Date(now).toISOString(), localHost: local, probeCommand: PROBE_COMMAND, ...result };
  process.stdout.write(opts.json ? formatJsonReport(report) : formatTable(report));
  return result.recommendation ? 0 : 2;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`axnet-load: ${error.message}\n`);
    process.exitCode = 1;
  },
);
