import { afterAll, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { BUN_BIN, makeTempRoot } from '../installer/helpers.js';
import { formatTable, PROBE_COMMAND, parseProbe, rankHosts, sshArgs } from '../../tools/axnet-load/lib.js';
import * as lib from '../../tools/axnet-load/lib.js';

const CLI = `${import.meta.dir}/../../tools/axnet-load/axnet-load.js`;
const created = [];
// Remove only the exact fixture roots this file created.
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});
const GIB = 1024 ** 3;

function probeOutput({ load = [0, 0, 0], cpus = 4, totalKb = 16 * 1024 * 1024, availKb = 8 * 1024 * 1024 } = {}) {
  return [
    `${load.join(' ')} 2/345 6789`,
    `MemTotal:       ${totalKb} kB`,
    'MemFree:          123456 kB',
    `MemAvailable:   ${availKb} kB`,
    `${cpus}`,
  ].join('\n');
}

function sample(load, cpus, availGib = 8, totalGib = 16) {
  return {
    ok: true,
    probe: 'ssh',
    cpus,
    load,
    memTotalBytes: totalGib * GIB,
    memAvailableBytes: availGib * GIB,
  };
}

const manifest = [
  { hostname: 'io', role: 'control' },
  { hostname: 'iobook', role: 'access' },
  { hostname: 'iobox', role: 'worker' },
  { hostname: 'iosatellite', role: 'worker' },
  { hostname: 'axat-vps', role: 'control' },
];
const pool = ['axat-vps', 'iobox', 'iosatellite'];
const limits = { maxLoad: 0.8, minMemGib: 2 };

test('probe output parses kernel load averages, CPU count and MemAvailable, ignoring shell noise', () => {
  const parsed = parseProbe(`Welcome to fish\n${probeOutput({ load: [1.5, 2.25, 3], cpus: 6, availKb: 2048 })}\n`);
  expect(parsed).toEqual({ cpus: 6, load: [1.5, 2.25, 3], memTotalBytes: 16 * GIB, memAvailableBytes: 2048 * 1024, diskIops: null, ioPsi: null });
  expect(() => parseProbe(probeOutput().replace(/MemAvailable.*\n/, ''))).toThrow(/MemAvailable/);
  expect(() => parseProbe('MemTotal: 1 kB\n4')).toThrow(/loadavg/);
});

test('the probe command is read-only, fish and POSIX sh portable, and parses on this host', () => {
  expect(PROBE_COMMAND).not.toMatch(/\$\(|`|&&|\|\||>|\brm\b|\bsudo\b/);
  for (const shell of ['sh', 'fish']) {
    if (!Bun.which(shell)) continue;
    const child = Bun.spawnSync([shell, '-c', PROBE_COMMAND], { stdout: 'pipe', stderr: 'pipe' });
    expect(child.exitCode).toBe(0);
    const parsed = parseProbe(child.stdout.toString());
    expect(parsed.cpus).toBeGreaterThan(0);
    expect(parsed.load).toHaveLength(3);
    expect(parsed.memAvailableBytes).toBeGreaterThan(0);
  }
});

test('ssh arguments are bounded, non-interactive and reject option-shaped host names', () => {
  const args = sshArgs('iobox', 5);
  const optionPairs = args.flatMap((arg, i) => (arg === '-o' ? [args[i + 1]] : []));
  expect(args).toEqual(expect.arrayContaining(['-n', '-T']));
  expect(optionPairs).toEqual(expect.arrayContaining(['BatchMode=yes', 'StrictHostKeyChecking=yes', 'UpdateHostKeys=no', 'ConnectTimeout=5']));
  expect(args.slice(-3)).toEqual(['--', 'iobox', PROBE_COMMAND]);
  expect(args.join(' ')).not.toMatch(/StrictHostKeyChecking=no|ForwardAgent=yes/);
  for (const bad of ['-oProxyCommand=touch x', 'io box', 'iobox;id', '', 'a'.repeat(70)]) {
    expect(() => sshArgs(bad, 5)).toThrow(/host name/);
  }
});

test('ranking normalizes load by CPUs and recommends only routing-pool hosts with headroom', () => {
  const samples = {
    io: sample([0.1, 0.1, 0.1], 16),
    iobook: sample([0, 0, 0], 8),
    iobox: sample([4, 4, 4], 8),
    iosatellite: { ok: false, probe: 'ssh', error: 'ssh exit 255: Connection timed out' },
    'axat-vps': sample([2, 2, 2], 4),
  };
  const result = rankHosts({ manifest, pool, samples, ...limits });
  expect(result.recommendation.host).toBe('iobox');
  expect(result.hosts.map((row) => row.host)).toEqual(['iobox', 'axat-vps', 'io', 'iobook', 'iosatellite']);
  const byName = Object.fromEntries(result.hosts.map((row) => [row.host, row]));
  expect(byName.iobox.loadPerCpu).toEqual([0.5, 0.5, 0.5]);
  expect(byName.iobook.eligible).toBe(false);
  expect(byName.iobook.reason).toMatch(/not in routing pool/);
  expect(byName.iosatellite.reachable).toBe(false);
  expect(byName.iosatellite.reason).toMatch(/unreachable.*255/);
  expect(byName.iobox.rank).toBe(1);
  expect(byName['axat-vps'].rank).toBe(2);
});

test('pool hosts missing from the manifest are never eligible', () => {
  const result = rankHosts({
    manifest: [{ hostname: 'iobox', role: 'worker' }],
    pool: ['ghost', 'iobox'],
    samples: { iobox: sample([9, 9, 9], 4) },
    ...limits,
  });
  expect(result.recommendation).toBeNull();
  expect(result.warnings.join('\n')).toMatch(/ghost.*not in the manifest/);
});

test('no recommendation when every eligible host lacks CPU or memory headroom, with reasons', () => {
  const samples = {
    iobox: sample([7, 7, 7], 8),
    'axat-vps': sample([0.1, 0.1, 0.1], 4, 1),
    iosatellite: sample([0, 0, 0], 4),
  };
  const result = rankHosts({ manifest, pool: ['axat-vps', 'iobox'], samples, ...limits });
  expect(result.recommendation).toBeNull();
  expect(result.noHeadroom).toMatch(/no eligible host has headroom/);
  const byName = Object.fromEntries(result.hosts.map((row) => [row.host, row]));
  expect(byName.iobox.reason).toMatch(/load .* > 0\.8/);
  expect(byName['axat-vps'].reason).toMatch(/memory .* < 2/);
});

test('table labels load per CPU (never CPU %) and explains every row', () => {
  const samples = {
    iobox: sample([1, 2, 3], 4),
    iosatellite: { ok: false, probe: 'ssh', error: 'timed out after 5s' },
  };
  const text = formatTable(rankHosts({ manifest, pool, samples, ...limits }));
  expect(text).toMatch(/load\/CPU 1m 5m 15m/);
  expect(text).not.toMatch(/CPU ?%/);
  expect(text).toMatch(/iosatellite.*timed out after 5s/);
  expect(text).toMatch(/Recommendation: iobox/);
});

function fixture() {
  const dir = makeTempRoot('axnet-load-');
  created.push(dir);
  writeFileSync(`${dir}/fleet.json`, JSON.stringify({ hosts: manifest.map((h) => ({ ...h, sshUser: 'x' })) }));
  writeFileSync(`${dir}/routing.json`, JSON.stringify({ schemaVersion: 1, pool }));
  const outputs = {
    io: probeOutput({ load: [0.1, 0.1, 0.1], cpus: 16 }),
    iobook: probeOutput({ load: [0, 0, 0], cpus: 8 }),
    iobox: probeOutput({ load: [4, 4, 4], cpus: 8 }),
    'axat-vps': probeOutput({ load: [3, 3, 3], cpus: 4 }),
  };
  for (const [host, text] of Object.entries(outputs)) writeFileSync(`${dir}/${host}.out`, text);
  writeFileSync(
    `${dir}/ssh`,
    `#!/bin/sh
printf '%s\\n' "$*" >> "${dir}/ssh.log"
for arg; do host=$prev; prev=$arg; done
case "$host" in
  iosatellite) [ -f "${dir}/$host.out" ] || { echo 'ssh: connect to host iosatellite port 22: Connection refused' >&2; exit 255; } ;;
  hang) exec sleep 30 ;;
esac
cat "${dir}/$host.out"
`,
  );
  chmodSync(`${dir}/ssh`, 0o755);
  return dir;
}

function run(dir, args, program = [BUN_BIN, CLI]) {
  return invoke(dir, [...program, '--fleet', `${dir}/fleet.json`, '--routing', `${dir}/routing.json`, ...args]);
}

function invoke(dir, command) {
  const child = Bun.spawnSync(
    command,
    {
      env: { PATH: `${dir}:${Bun.env.PATH}`, HOME: dir },
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 20000,
    },
  );
  return { code: child.exitCode, out: child.stdout.toString(), err: child.stderr.toString() };
}

function routingFixture(program = [BUN_BIN, CLI]) {
  const dir = fixture();
  const legacy = `${dir}/.config/haoshoku/fleet-routing.json`;
  const primary = `${dir}/.config/axstack/fleet-routing.json`;
  mkdirSync(`${dir}/.config/haoshoku`, { recursive: true });
  writeFileSync(`${dir}/.config/haoshoku/fleet.json`, readFileSync(`${dir}/fleet.json`));
  writeFileSync(legacy, '{"pool":["io"],"custom":true}');
  const load = (...args) => invoke(dir, [...program, '--json', '--local', 'none', '--min-mem-gib', '1', ...args]);
  return { dir, legacy, primary, load };
}

function checkRouting(program = [BUN_BIN, CLI]) {
  const { dir, legacy, primary, load } = routingFixture(program);
  const original = statSync(legacy, { bigint: true }).ctimeNs;
  expect(JSON.parse(load().out).recommendation.host).toBe('io');
  expect(existsSync(`${dir}/.config/axstack`)).toBe(false);
  mkdirSync(`${dir}/.config/axstack`);
  expect(JSON.parse(load().out).recommendation.host).toBe('io');
  writeFileSync(primary, '{"pool":["iobook"]}');
  const before = statSync(primary, { bigint: true }).ctimeNs;
  expect(JSON.parse(load().out).recommendation.host).toBe('iobook');
  expect(statSync(primary, { bigint: true }).ctimeNs).toBe(before);
  writeFileSync(primary, '{"private-value":');
  expect(load().code).toBe(1);
  symlinkSync(`${dir}/routing.json`, `${dir}/override`);
  expect(JSON.parse(load('--routing', `${dir}/override`).out).recommendation.host).toBe('iobox');
  expect(load('--routing', `${dir}/missing`).code).toBe(1);
  expect(statSync(legacy, { bigint: true }).ctimeNs).toBe(original);
}

test('routing prefers Axstack, falls back read-only and respects explicit paths', () => checkRouting());

for (const [kind, setup] of Object.entries({
  malformed: path => writeFileSync(path, '{"private-value":'),
  invalid: path => writeFileSync(path, '{"pool":[null]}'),
  unreadable: path => writeFileSync(path, '{"pool":["io"]}', { mode: 0 }),
  directory: path => mkdirSync(path),
  fifo: path => expect(Bun.spawnSync(['mkfifo', path]).exitCode).toBe(0),
  dangling: path => symlinkSync('missing', path),
  linked: (path, legacy) => symlinkSync(legacy, path),
})) {
  test(`routing rejects ${kind} primary before probing`, () => {
    const { dir, legacy, primary, load } = routingFixture();
    mkdirSync(`${dir}/.config/axstack`);
    setup(primary, legacy);
    const result = load();
    expect(result.code).toBe(1);
    expect(result.err).toContain(primary);
    expect(result.err).not.toContain('private-value');
    expect(existsSync(`${dir}/ssh.log`)).toBe(false);
  });
}

test('a linked config directory needs an explicit routing choice before probing', () => {
  const { dir, legacy, load } = routingFixture();
  renameSync(`${dir}/.config`, `${dir}/dotfiles`);
  symlinkSync('dotfiles', `${dir}/.config`);
  const result = load();
  expect(result.code).toBe(1);
  expect(result.err).toContain('--routing');
  expect(existsSync(`${dir}/ssh.log`)).toBe(false);
  expect(JSON.parse(load('--routing', legacy).out).recommendation.host).toBe('io');
});

for (const flag of ['--routing', '--fleet']) {
  test(`explicit ${flag} refuses a FIFO without waiting for a writer`, () => {
    const { dir, load } = routingFixture();
    const fifo = `${dir}/pipe`;
    expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0);
    const result = load(flag, fifo);
    expect(result.code).toBe(1);
    expect(result.err).toContain('regular file');
    expect(existsSync(`${dir}/ssh.log`)).toBe(false);
  });
}

test('bad routing JSON is distinct from file errors and never echoes content', () => {
  const { dir, load } = routingFixture();
  writeFileSync(`${dir}/bad`, '{"private-value":');
  const result = load('--routing', `${dir}/bad`);
  expect(result.code).toBe(1);
  expect(result.err).toContain('invalid JSON');
  expect(result.err).not.toContain('private-value');
  expect(existsSync(`${dir}/ssh.log`)).toBe(false);
});

test('implicit routing rejects linked directories and legacy files', () => {
  const { dir, legacy, load } = routingFixture();
  const parent = `${dir}/.config/axstack`;
  symlinkSync('missing', parent);
  expect(load().code).toBe(1);
  rmSync(parent);
  rmSync(legacy);
  symlinkSync(`${dir}/routing.json`, legacy);
  expect(load().code).toBe(1);
  expect(existsSync(`${dir}/ssh.log`)).toBe(false);
});

test('CLI samples all hosts in parallel over ssh, reports unreachable ones and still recommends', () => {
  const dir = fixture();
  const { code, out } = run(dir, ['--json', '--local', 'not-a-fleet-host']);
  expect(code).toBe(0);
  const report = JSON.parse(out);
  expect(report.recommendation.host).toBe('iobox');
  expect(report.hosts).toHaveLength(5);
  const sat = report.hosts.find((row) => row.host === 'iosatellite');
  expect(sat.reachable).toBe(false);
  expect(sat.reason).toMatch(/Connection refused/);
  const log = readFileSync(`${dir}/ssh.log`, 'utf8');
  for (const host of ['io', 'iobook', 'iobox', 'iosatellite', 'axat-vps']) expect(log).toContain(`-- ${host} `);
  expect(log).toContain('BatchMode=yes');
});

test('CLI probes the local host without ssh and prints a human table by default', () => {
  const dir = fixture();
  const { code, out } = run(dir, ['--local', 'iobook']);
  expect([0, 2]).toContain(code);
  expect(out).toMatch(/iobook\s.*local/);
  expect(readFileSync(`${dir}/ssh.log`, 'utf8')).not.toContain('-- iobook ');
});

test('CLI bounds a hanging probe with the timeout and keeps the other rows', () => {
  const dir = fixture();
  const hosts = JSON.parse(readFileSync(`${dir}/fleet.json`, 'utf8')).hosts;
  hosts.push({ hostname: 'hang', role: 'worker' });
  writeFileSync(`${dir}/fleet.json`, JSON.stringify({ hosts }));
  const started = Date.now();
  const { code, out } = run(dir, ['--json', '--local', 'none', '--timeout', '1']);
  expect(Date.now() - started).toBeLessThan(10000);
  expect(code).toBe(0);
  const hang = JSON.parse(out).hosts.find((row) => row.host === 'hang');
  expect(hang.reason).toMatch(/timed out after 1s/);
});

test('CLI exits 2 with an explanation when no eligible host has headroom', () => {
  const dir = fixture();
  const { code, out } = run(dir, ['--local', 'none', '--max-load', '0.1']);
  expect(code).toBe(2);
  expect(out).toMatch(/no eligible host has headroom/);
});

test('CLI help documents run, compile and output modes; bad input fails cleanly', () => {
  const dir = fixture();
  const help = run(dir, ['--help']);
  expect(help.code).toBe(0);
  expect(help.out).toMatch(/bun build --compile --bytecode/);
  expect(help.out).toMatch(/--json/);
  expect(help.out).toContain('--fleet and --routing require regular files');
  expect(help.out).toContain('~/.config/axstack/fleet-routing.json');
  expect(help.out).toMatch(/1\/5\/15-minute/);
  const bad = run(dir, ['--bogus']);
  expect(bad.code).toBe(1);
  expect(bad.err).toMatch(/unknown option --bogus/);
  const missing = run(dir, ['--fleet', `${dir}/absent.json`]);
  expect(missing.code).toBe(1);
  expect(missing.err).toMatch(/absent\.json/);
});

test('the documented bytecode compile yields a standalone executable running the same CLI', () => {
  const dir = fixture();
  const build = Bun.spawnSync(
    [BUN_BIN, 'build', '--compile', '--bytecode', '--target=bun-linux-x64', CLI, '--outfile', `${dir}/axnet-load`],
    { stdout: 'pipe', stderr: 'pipe', timeout: 60000 },
  );
  expect(build.exitCode, build.stderr.toString()).toBe(0);
  checkRouting([`${dir}/axnet-load`]);
  const help = run(dir, ['--help'], [`${dir}/axnet-load`]);
  expect(help.code).toBe(0);
  expect(help.out).toMatch(/^Usage: axstack load/);
  expect(help.out).toContain('axnet-load [options]');
  expect(help.out).toContain('--placement-evidence <file>');
  expect(help.out).toMatch(/advisory only/i);
  expect(help.out).toMatch(/eligible read-only workers/i);
  expect(help.out).not.toMatch(/inactive for worker launch/i);
  const { code, out } = run(dir, ['--json', '--local', 'none'], [`${dir}/axnet-load`]);
  expect(code).toBe(0);
  expect(JSON.parse(out).recommendation.host).toBe('iobox');
}, 90000);

test('headroom and ordering use unrounded readings and admit access-role hosts when in the pool', () => {
  const inputs = { manifest, pool: [...pool, 'iobook'], ...limits };
  const fallback = rankHosts({ ...inputs, samples: {
    iobook: sample([0, 0, 0], 1, 10, 16),
    iobox: sample([8.04, 8.04, 8.04], 10),
    iosatellite: sample([0, 0, 0], 8, 1.9999),
  } });
  expect(fallback.recommendation?.host).toBe('iobook');
  const overCap = rankHosts({ ...inputs, samples: {
    iobook: sample([0.601, 0.601, 0.601], 1, 10, 16),
    iobox: sample([8.04, 8.04, 8.04], 10),
    iosatellite: sample([0, 0, 0], 8, 1.9999),
  } });
  expect(overCap.recommendation).toBeNull();
  const close = rankHosts({ ...inputs, hostPriority: [], samples: {
    iobox: sample([1.01, 1.01, 1.01], 10, 4),
    iosatellite: sample([1.04, 1.04, 1.04], 10, 15),
  } });
  expect(close.recommendation.host).toBe('iobox');
});

test('missing ssh leaves remote rows unavailable and preserves the local measurement', () => {
  const dir = fixture();
  const onlyLocal = makeTempRoot('axnet-local-bin-');
  created.push(onlyLocal);
  for (const name of ['sh', 'cat', 'nproc']) symlinkSync(Bun.which(name), `${onlyLocal}/${name}`);
  const result = Bun.spawnSync([BUN_BIN, CLI, '--fleet', `${dir}/fleet.json`, '--routing', `${dir}/routing.json`,
    '--local', 'iobox', '--max-load', '10000', '--min-mem-gib', '0.001', '--max-iops', '1000000', '--max-io-psi', '100', '--json'], {
    env: { ...process.env, PATH: onlyLocal }, stdout: 'pipe', stderr: 'pipe',
  });
  expect(result.exitCode).toBe(0);
  const report = JSON.parse(result.stdout.toString());
  expect(report.recommendation.host).toBe('iobox');
  expect(report.hosts.filter(row => !row.reachable)).toHaveLength(4);
});

test('exact decimal pressure equality passes cutoff and tie-breaks by available memory', () => {
  const exactParsed = parseProbe(
    '2.74 3.70 3.60 2/345 6789\nMemTotal: 16777216 kB\nMemAvailable: 4194304 kB\n4\n',
  );
  const atCutoff = rankHosts({
    manifest,
    pool: ['iobox'],
    samples: { iobox: { ok: true, probe: 'ssh', ...exactParsed } },
    ...limits,
  });
  expect(atCutoff.recommendation?.host).toBe('iobox');
  expect(atCutoff.hosts[0].pressure).toBe(0.8);
  expect(atCutoff.hosts[0].headroom).toBe(true);

  const eightGibParsed = parseProbe(
    '2.74 3.70 3.60 2/345 6789\nMemTotal: 16777216 kB\nMemAvailable: 8388608 kB\n4\n',
  );
  const tieParsed = parseProbe(
    '3.20 3.20 3.20 2/345 6789\nMemTotal: 16777216 kB\nMemAvailable: 4194304 kB\n4\n',
  );
  const tieBreak = rankHosts({
    manifest,
    pool: ['iobox', 'iosatellite'],
    samples: {
      iobox: { ok: true, probe: 'ssh', ...tieParsed },
      iosatellite: { ok: true, probe: 'ssh', ...eightGibParsed },
    },
    maxLoad: 1,
    minMemGib: 2,
    hostPriority: [],
  });
  // Usable memory wins over both priority and alphabetical host order.
  expect(tieBreak.recommendation?.host).toBe('iosatellite');
  expect(tieBreak.hosts[0].pressure).toBe(0.8);
  expect(tieBreak.hosts[1].pressure).toBe(0.8);
});

test('disk IOPS and I/O stall PSI penalize ranking and enforce headroom cutoffs', () => {
  const highIopsProbe = parseProbe([
    '0.20 0.20 0.20 1/100 1234',
    'MemTotal: 16777216 kB',
    'MemAvailable: 12582912 kB',
    '8',
    '---IO---',
    'some avg10=12.00 avg60=10.00 avg300=8.00 total=100',
    'full avg10=10.00 avg60=8.00 avg300=6.00 total=80',
    '---DISK1---',
    '1000.00 500.00',
    ' 254       0 vda 1000 0 0 0 2000 0 0 0 0 0 0',
    ' 254       1 vda1 1000 0 0 0 2000 0 0 0 0 0 0',
    '---DISK2---',
    '1000.50 500.50',
    ' 254       0 vda 1300 0 0 0 2450 0 0 0 0 0 0',
    ' 254       1 vda1 1300 0 0 0 2450 0 0 0 0 0 0',
  ].join('\n'));
  expect(highIopsProbe.diskIops).toBe(1500);
  expect(highIopsProbe.ioPsi).toEqual([10, 8, 6]);

  const quietProbe = parseProbe([
    '0.80 0.80 0.80 1/100 1234',
    'MemTotal: 16777216 kB',
    'MemAvailable: 8388608 kB',
    '8',
    '---IO---',
    'some avg10=0.00 avg60=0.00 avg300=0.00 total=0',
    'full avg10=0.00 avg60=0.00 avg300=0.00 total=0',
    '---DISK1---',
    '1000.00 500.00',
    ' 254       0 vda 1000 0 0 0 2000 0 0 0 0 0 0',
    '---DISK2---',
    '1000.50 500.50',
    ' 254       0 vda 1005 0 0 0 2005 0 0 0 0 0 0',
  ].join('\n'));
  expect(quietProbe.diskIops).toBe(20);

  const ranked = rankHosts({
    manifest,
    pool: ['iobox', 'iosatellite'],
    hostPriority: [],
    samples: {
      iobox: { ok: true, probe: 'ssh', ...highIopsProbe },
      iosatellite: { ok: true, probe: 'ssh', ...quietProbe },
    },
    ...limits,
  });
  expect(ranked.recommendation?.host).toBe('iosatellite');

  const overIops = rankHosts({
    manifest,
    pool: ['iobox'],
    samples: { iobox: { ok: true, probe: 'ssh', ...highIopsProbe } },
    ...limits,
    maxIops: 1000,
  });
  expect(overIops.recommendation).toBeNull();
  expect(overIops.hosts[0].reason).toMatch(/disk 1500 IOPS > 1000/);

  const overPsi = rankHosts({
    manifest,
    pool: ['iobox'],
    samples: { iobox: { ok: true, probe: 'ssh', ...highIopsProbe } },
    ...limits,
    maxIoPsi: 5,
  });
  expect(overPsi.recommendation).toBeNull();
  expect(overPsi.hosts[0].reason).toMatch(/io stall 8\.6% > 5%/);
});

test('io defaults to a 60% ceiling that scales pressure, reserves 40% RAM, and deprioritizes io', () => {
  // io at 0.36 raw load/CPU scales to 0.60; iobox at 0.50 beats io.
  const deprioritized = rankHosts({
    manifest,
    pool: ['io', 'iobox'],
    samples: {
      io: sample([3.6, 3.6, 3.6], 10, 40, 60),
      iobox: sample([4, 4, 4], 8, 10, 16),
    },
    ...limits,
    hostPriority: [],
  });
  expect(deprioritized.recommendation?.host).toBe('iobox');
  const byHost = Object.fromEntries(deprioritized.hosts.map((row) => [row.host, row]));
  expect(byHost.io.ceiling).toBe(0.6);
  expect(byHost.io.rawPressure).toBeCloseTo(0.36, 6);
  expect(byHost.io.pressure).toBeCloseTo(0.6, 6);
  expect(byHost.io.usableMemGib).toBeCloseTo(16, 6);
  expect(byHost.io.reason).toMatch(/cap 60%/);
  expect(byHost.iobox.ceiling).toBe(1);

  // Exact boundary: 0.48 raw pressure / 0.6 = 0.80 <= 0.8 passes; 0.481 fails; 0.60 = 1.00 fails.
  const atBoundary = rankHosts({
    manifest,
    pool: ['io'],
    samples: { io: sample([4.8, 4.8, 4.8], 10, 26, 60) },
    ...limits,
  });
  expect(atBoundary.recommendation?.host).toBe('io');
  expect(atBoundary.hosts[0].pressure).toBe(0.8);
  expect(atBoundary.hosts[0].usableMemGib).toBe(2);

  const overCpu = rankHosts({
    manifest,
    pool: ['io'],
    samples: { io: sample([4.81, 4.81, 4.81], 10, 40, 60) },
    ...limits,
  });
  expect(overCpu.recommendation).toBeNull();
  expect(overCpu.hosts[0].reason).toMatch(/cap 60%/);

  const atSixty = rankHosts({
    manifest,
    pool: ['io'],
    samples: { io: sample([6, 6, 6], 10, 40, 60) },
    ...limits,
  });
  expect(atSixty.recommendation).toBeNull();
  expect(atSixty.hosts[0].pressure).toBe(1);

  // Memory reserve: 60 GiB total * 40% = 24 GiB reserved; 25.9 GiB avail -> 1.9 GiB usable < 2 GiB.
  const overMem = rankHosts({
    manifest,
    pool: ['io'],
    samples: { io: sample([0, 0, 0], 10, 25.9, 60) },
    ...limits,
  });
  expect(overMem.recommendation).toBeNull();
  expect(overMem.hosts[0].reason).toMatch(/memory .* usable < 2 GiB.*cap 60%/);

  // Tie-break on equal zero pressure uses usable RAM (io: 30 - 24 = 6 GiB vs iobox: 10 GiB).
  const tieBreak = rankHosts({
    manifest,
    pool: ['io', 'iobox'],
    samples: {
      io: sample([0, 0, 0], 10, 30, 60),
      iobox: sample([0, 0, 0], 8, 10, 16),
    },
    ...limits,
    hostPriority: [],
  });
  expect(tieBreak.recommendation?.host).toBe('iobox');

  // Disk IOPS and IO PSI cutoffs also scale by 0.6 (1200 IOPS, 15% PSI).
  const overDisk = rankHosts({
    manifest,
    pool: ['io'],
    samples: { io: { ...sample([0, 0, 0], 10, 40, 60), diskIops: 1201, ioPsi: [5, 5, 5] } },
    ...limits,
  });
  expect(overDisk.recommendation).toBeNull();
  expect(overDisk.hosts[0].reason).toMatch(/disk 1201 IOPS > 1200.*cap 60%/);

  const overPsi = rankHosts({
    manifest,
    pool: ['io'],
    samples: { io: { ...sample([0, 0, 0], 10, 40, 60), diskIops: 0, ioPsi: [15.1, 15.1, 15.1] } },
    ...limits,
  });
  expect(overPsi.recommendation).toBeNull();
  expect(overPsi.hosts[0].reason).toMatch(/io stall 15\.1% > 15%.*cap 60%/);

  // Table footer documents active host ceilings.
  const table = formatTable(deprioritized);
  expect(table).toMatch(/Host ceilings: io=60%/);
});

test('CLI --ceiling overrides default host ceilings and rejects invalid values', () => {
  const dir = fixture();
  writeFileSync(`${dir}/routing.json`, JSON.stringify({ schemaVersion: 1, pool: ['io', 'iobox'] }));
  // io raw load 0.36 (scaled 0.60 at default 60%), iobox raw load 0.50.
  writeFileSync(`${dir}/io.out`, probeOutput({ load: [3.6, 3.6, 3.6], cpus: 10, totalKb: 60 * 1024 * 1024, availKb: 40 * 1024 * 1024 }));
  writeFileSync(`${dir}/iobox.out`, probeOutput({ load: [4, 4, 4], cpus: 8, totalKb: 16 * 1024 * 1024, availKb: 10 * 1024 * 1024 }));

  const defaultRun = run(dir, ['--json', '--local', 'none', '--priority', 'none']);
  expect(defaultRun.code).toBe(0);
  expect(JSON.parse(defaultRun.out).recommendation.host).toBe('iobox');

  // Uncapping io with --ceiling io=100 and --priority none lets io (0.36) beat iobox (0.50).
  const uncapped = run(dir, ['--json', '--local', 'none', '--ceiling', 'io=100', '--priority', 'none']);
  expect(uncapped.code).toBe(0);
  expect(JSON.parse(uncapped.out).recommendation.host).toBe('io');

  // Capping iobox at 50% makes iobox 0.50/0.5 = 1.00 (no headroom), so io wins even under default priority.
  const cappedIobox = run(dir, ['--json', '--local', 'none', '--ceiling', 'iobox=50']);
  expect(cappedIobox.code).toBe(0);
  expect(JSON.parse(cappedIobox.out).recommendation.host).toBe('io');

  for (const bad of ['io', 'io=0', 'io=101', 'io=abc', '-bad=60']) {
    const res = run(dir, ['--ceiling', bad]);
    expect(res.code).toBe(1);
    expect(res.err).toMatch(/--ceiling/);
  }
});

test('default priority order cascades iobox > iosatellite > axat-vps (75%) > iobook (75%) > io (60%)', () => {
  const fullPool = ['iobox', 'iosatellite', 'axat-vps', 'iobook', 'io'];

  // 1. iobox wins even when lower-priority hosts are completely idle.
  const pickIobox = rankHosts({
    manifest,
    pool: fullPool,
    samples: {
      iobox: sample([5, 5, 5], 8, 10, 16),
      'axat-vps': sample([0, 0, 0], 12, 24, 32),
      io: sample([0, 0, 0], 28, 48, 60),
      iosatellite: sample([0, 0, 0], 8, 12, 16),
      iobook: sample([0, 0, 0], 22, 12, 16),
    },
    ...limits,
  });
  expect(pickIobox.recommendation?.host).toBe('iobox');
  expect(pickIobox.hosts.map((row) => row.host)).toEqual(['iobox', 'iosatellite', 'axat-vps', 'iobook', 'io']);
  expect(pickIobox.thresholds.hostPriority).toEqual(['iobox', 'iosatellite', 'axat-vps', 'iobook', 'io']);
  expect(pickIobox.thresholds.hostCeilings).toEqual({ io: 0.6, iobook: 0.75, 'axat-vps': 0.75 });

  // Table footer documents both priority order and all three default ceilings.
  const table = formatTable(pickIobox);
  expect(table).toMatch(/Host priority: iobox > iosatellite > axat-vps > iobook > io/);
  expect(table).toMatch(/Host ceilings:.*axat-vps=75%/);
  expect(table).toMatch(/Host ceilings:.*io=60%/);
  expect(table).toMatch(/Host ceilings:.*iobook=75%/);

  // 2. When iobox lacks headroom, iosatellite wins (uncapped) over idle axat-vps, io and iobook.
  const pickSat = rankHosts({
    manifest,
    pool: fullPool,
    samples: {
      iobox: sample([7, 7, 7], 8, 10, 16),
      'axat-vps': sample([0, 0, 0], 12, 24, 32),
      io: sample([0, 0, 0], 28, 48, 60),
      iosatellite: sample([6, 6, 6], 8, 10, 16),
      iobook: sample([0, 0, 0], 22, 12, 16),
    },
    ...limits,
  });
  expect(pickSat.recommendation?.host).toBe('iosatellite');
  expect(pickSat.hosts.find((row) => row.host === 'iosatellite').ceiling).toBe(1);

  // 3. When iosatellite is full too, axat-vps wins (up to 75% ceiling) over idle io/iobook.
  const pickVps = rankHosts({
    manifest,
    pool: fullPool,
    samples: {
      iobox: sample([7, 7, 7], 8, 10, 16),
      'axat-vps': sample([6, 6, 6], 10, 10, 32),
      io: sample([0, 0, 0], 28, 48, 60),
      iosatellite: sample([7, 7, 7], 8, 10, 16),
      iobook: sample([0, 0, 0], 22, 12, 16),
    },
    ...limits,
  });
  expect(pickVps.recommendation?.host).toBe('axat-vps');
  const vpsRow = pickVps.hosts.find((row) => row.host === 'axat-vps');
  expect(vpsRow.ceiling).toBe(0.75);
  expect(vpsRow.rawPressure).toBeCloseTo(0.6, 6);
  expect(vpsRow.pressure).toBe(0.8);
  expect(vpsRow.usableMemGib).toBe(2);

  // 4. When axat-vps exceeds its 75% ceiling (0.601 raw -> 0.8013 scaled > 0.8), iobook wins (up to 75%) over idle io.
  const pickBook = rankHosts({
    manifest,
    pool: fullPool,
    samples: {
      iobox: sample([7, 7, 7], 8, 10, 16),
      'axat-vps': sample([6.01, 6.01, 6.01], 10, 24, 32),
      io: sample([0, 0, 0], 28, 48, 60),
      iosatellite: sample([7, 7, 7], 8, 10, 16),
      iobook: sample([6, 6, 6], 10, 6, 16),
    },
    ...limits,
  });
  expect(pickBook.recommendation?.host).toBe('iobook');
  expect(pickBook.hosts.find((row) => row.host === 'axat-vps').reason).toMatch(/cap 75%/);
  const bookRow = pickBook.hosts.find((row) => row.host === 'iobook');
  expect(bookRow.ceiling).toBe(0.75);
  expect(bookRow.pressure).toBe(0.8);
  expect(bookRow.usableMemGib).toBe(2);

  // 5. When 1-4 all lack headroom, io wins up to its 60% ceiling.
  const pickIo = rankHosts({
    manifest,
    pool: fullPool,
    samples: {
      iobox: sample([7, 7, 7], 8, 10, 16),
      'axat-vps': sample([6.01, 6.01, 6.01], 10, 24, 32),
      io: sample([4.8, 4.8, 4.8], 10, 26, 60),
      iosatellite: sample([7, 7, 7], 8, 10, 16),
      iobook: sample([6.01, 6.01, 6.01], 10, 12, 16),
    },
    ...limits,
  });
  expect(pickIo.recommendation?.host).toBe('io');
  expect(pickIo.hosts.find((row) => row.host === 'iobook').reason).toMatch(/cap 75%/);

  // 6. iobook short of its 25% RAM reserve (4 of 16 GiB; 5.9 avail -> 1.9 usable < 2) and a busy io leave none.
  const noneLeft = rankHosts({
    manifest,
    pool: fullPool,
    samples: {
      iobox: sample([7, 7, 7], 8, 10, 16),
      'axat-vps': sample([6.01, 6.01, 6.01], 10, 24, 32),
      io: sample([4.81, 4.81, 4.81], 10, 40, 60),
      iosatellite: sample([7, 7, 7], 8, 10, 16),
      iobook: sample([0, 0, 0], 10, 5.9, 16),
    },
    ...limits,
  });
  expect(noneLeft.recommendation).toBeNull();
  expect(noneLeft.hosts.find((row) => row.host === 'iobook').reason).toMatch(/memory .* usable < 2 GiB.*cap 75%/);
});

test('axat-vps 75% ceiling scales RAM reserve, disk IOPS and IO PSI cutoffs', () => {
  // 25% of 32 GiB = 8 GiB reserved; 9.9 avail -> 1.9 GiB usable < 2 GiB.
  const overMem = rankHosts({
    manifest,
    pool: ['axat-vps'],
    samples: { 'axat-vps': sample([0, 0, 0], 12, 9.9, 32) },
    ...limits,
  });
  expect(overMem.recommendation).toBeNull();
  expect(overMem.hosts[0].reason).toMatch(/memory .* usable < 2 GiB.*cap 75%/);

  // Disk IOPS cutoff: 2000 * 0.75 = 1500.
  const overDisk = rankHosts({
    manifest,
    pool: ['axat-vps'],
    samples: { 'axat-vps': { ...sample([0, 0, 0], 12, 24, 32), diskIops: 1501, ioPsi: [5, 5, 5] } },
    ...limits,
  });
  expect(overDisk.recommendation).toBeNull();
  expect(overDisk.hosts[0].reason).toMatch(/disk 1501 IOPS > 1500.*cap 75%/);

  // IO PSI cutoff: 25% * 0.75 = 18.75%.
  const overPsi = rankHosts({
    manifest,
    pool: ['axat-vps'],
    samples: { 'axat-vps': { ...sample([0, 0, 0], 12, 24, 32), diskIops: 0, ioPsi: [18.8, 18.8, 18.8] } },
    ...limits,
  });
  expect(overPsi.recommendation).toBeNull();
  expect(overPsi.hosts[0].reason).toMatch(/io stall 18\.8% > 18\.75%.*cap 75%/);
});

test('CLI --priority overrides default priority order and rejects invalid values', () => {
  const dir = fixture();
  writeFileSync(`${dir}/routing.json`, JSON.stringify({ schemaVersion: 1, pool: ['iobox', 'io', 'iobook'] }));
  writeFileSync(`${dir}/iobox.out`, probeOutput({ load: [4, 4, 4], cpus: 8, totalKb: 16 * 1024 * 1024, availKb: 10 * 1024 * 1024 }));
  writeFileSync(`${dir}/io.out`, probeOutput({ load: [1, 1, 1], cpus: 10, totalKb: 60 * 1024 * 1024, availKb: 40 * 1024 * 1024 }));
  writeFileSync(`${dir}/iobook.out`, probeOutput({ load: [0, 0, 0], cpus: 8, totalKb: 16 * 1024 * 1024, availKb: 12 * 1024 * 1024 }));

  // Default priority picks iobox despite higher pressure.
  const def = run(dir, ['--json', '--local', 'none']);
  expect(def.code).toBe(0);
  expect(JSON.parse(def.out).recommendation.host).toBe('iobox');

  // Custom --priority puts io first.
  const custom = run(dir, ['--json', '--local', 'none', '--priority', 'io,iobox']);
  expect(custom.code).toBe(0);
  const customReport = JSON.parse(custom.out);
  expect(customReport.recommendation.host).toBe('io');
  expect(customReport.thresholds.hostPriority).toEqual(['io', 'iobox']);

  // --priority none ranks purely by pressure (iobook at 0 beats io at 0.167 and iobox at 0.5).
  const noPrio = run(dir, ['--json', '--local', 'none', '--priority', 'none']);
  expect(noPrio.code).toBe(0);
  expect(JSON.parse(noPrio.out).recommendation.host).toBe('iobook');

  for (const bad of ['', 'io,,iobox', '-bad']) {
    const res = run(dir, ['--priority', bad]);
    expect(res.code).toBe(1);
    expect(res.err).toMatch(/--priority/);
  }
});

test.each([
  [1224, [0, 0, 0], true],
  [3599, [9.99, 0, 0], true],
  [1224, [10, 0, 0], false],
  [1224, null, false],
  [3600, [0, 0, 0], false],
])('io at %i IOPS with PSI %p distinguishes spikes from disk pressure', (diskIops, ioPsi, headroom) => {
  const result = rankHosts({
    manifest, pool: ['io'], ...limits,
    samples: { io: { ...sample([0, 0, 0], 28, 48, 60), diskIops, ioPsi } },
  });
  const row = result.hosts[0];
  expect(row.headroom).toBe(headroom);
  if (headroom) {
    expect(result.recommendation.host).toBe('io');
    expect(row.problems).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/io.*IOPS.*PSI/);
    expect(formatTable(result)).toContain(result.warnings[0]);
  } else {
    expect(result.recommendation).toBeNull();
    expect(row.reason).toContain(`disk ${diskIops} IOPS > 1200`);
  }
});

const HOSTS = ['iobox', 'iosatellite', 'axat-vps', 'iobook', 'io'];

// 100 CPUs make a flat load of 90 read as exactly 0.9 per CPU.
function hostProbe({ load = 0, iops = 0, psi = 0, availKb = 90 * 1024 * 1024 } = {}) {
  const stall = `avg10=${psi} avg60=${psi} avg300=${psi} total=0`;
  return [
    probeOutput({ load: [load, load, load], cpus: 100, totalKb: 100 * 1024 * 1024, availKb }),
    '---IO---', `some ${stall}`, `full ${stall}`,
    '---DISK1---', '100.00 50.00', '8 0 sda 0 0 0 0 0 0 0',
    '---DISK2---', '101.00 51.00', `8 0 sda ${iops} 0 0 0 0 0 0`,
  ].join('\n');
}

// Hosts missing from `probes` are idle; one set to `null` answers with no reading.
function loadCli(probes, args = [], routed = HOSTS) {
  const dir = fixture();
  writeFileSync(`${dir}/routing.json`, JSON.stringify({ pool: routed }));
  for (const host of HOSTS) writeFileSync(`${dir}/${host}.out`, probes[host] === null ? '' : hostProbe(probes[host]));
  return run(dir, ['--local', 'none', ...args]);
}

function loadReport(...input) {
  const { code, out, err } = loadCli(input[0], ['--json', ...(input[1] ?? [])], input[2]);
  expect(err).toBe('');
  return { code, ...JSON.parse(out) };
}

// The host alone in the pool passes at `at` and is refused at `over` for exactly `problem`.
function expectEdge(host, at, over, problem, args = []) {
  const accepted = loadReport({ [host]: at }, args, [host]);
  expect(accepted.recommendation?.host, accepted.noHeadroom).toBe(host);
  const refused = loadReport({ [host]: over }, args, [host]);
  expect(refused.code).toBe(2);
  expect(refused.hosts[0].problems).toEqual([problem]);
}

test.each([
  ['iobox', 2000, 25, 0, ''],
  ['iosatellite', 2000, 25, 0, ''],
  ['axat-vps', 1500, 18.75, 25, ' (cap 75%)'],
  ['iobook', 1500, 18.75, 25, ' (cap 75%)'],
  ['io', 1200, 15, 40, ' (cap 60%)'],
])('%s has %i IOPS, %d%% stall and %i GiB reserve limits', (host, iops, psi, reserveGib, cap) => {
  expectEdge(host, { iops, psi: 5 }, { iops: iops + 1, psi: 5 }, `disk ${iops + 1} IOPS > ${iops}${cap}`);
  // Low stall lets a burst pass, but never from three times the limit.
  expectEdge(host, { iops: 3 * iops - 1, psi: 4.99 }, { iops: 3 * iops, psi: 4.99 },
    `disk ${3 * iops} IOPS > ${iops}${cap}`);
  expectEdge(host, { psi }, { psi: psi + 0.01 }, `io stall ${psi + 0.01}% > ${psi}%${cap}`);
  const availKb = (reserveGib + 2) * 1024 * 1024;
  expectEdge(host, { availKb }, { availKb: availKb - 1024 }, reserveGib
    ? `memory 1.999 GiB usable < 2 GiB (${reserveGib + 1.999} GiB avail, cap ${100 - reserveGib}%)`
    : 'memory 1.9990234375 GiB < 2 GiB');
});

test.each([
  ['iobox', ['--max-load', '0.9'], 90, 'load 0.9001/CPU > 0.9'],
  ['io', ['--max-load', '0.9'], 54, 'load 0.9/CPU > 0.9 (raw 0.54/CPU, cap 60%)'],
  ['iosatellite', ['--max-load', '0.8'], 80, 'load 0.8001/CPU > 0.8'],
  ['axat-vps', ['--max-load', '0.8'], 60, 'load 0.8/CPU > 0.8 (raw 0.6/CPU, cap 75%)'],
  ['iobook', ['--max-load', '0.8'], 60, 'load 0.8/CPU > 0.8 (raw 0.6/CPU, cap 75%)'],
  ['iobook', ['--ceiling', 'iobook=60'], 48, 'load 0.8/CPU > 0.8 (raw 0.48/CPU, cap 60%)'],
  ['iobox', ['--ceiling', 'iobox=50'], 40, 'load 0.8/CPU > 0.8 (raw 0.4/CPU, cap 50%)'],
  ['iosatellite', ['--ceiling', 'iosatellite=100'], 80, 'load 0.8001/CPU > 0.8'],
  ['io', ['--ceiling', 'io=60'], 48, 'load 0.8/CPU > 0.8 (raw 0.48/CPU, cap 60%)'],
])('%s with explicit %p keeps the ceiling-scaled load limit', (host, args, load, problem) => {
  expectEdge(host, { load }, { load: load + 0.01 }, problem, args);
});

test('explicit --max-load with --ceiling scales every limit in either flag order', () => {
  const flags = ['--max-load', '0.9', '--ceiling', 'axat-vps=83.33'];
  const cap = 'cap 83%)';
  for (const args of [flags, [...flags.slice(2), ...flags.slice(0, 2)]]) {
    expectEdge('axat-vps', { load: 74.99 }, { load: 75 }, `load 0.9/CPU > 0.9 (raw 0.75/CPU, ${cap}`, args);
  }
  expectEdge('axat-vps', { iops: 1666, psi: 5 }, { iops: 1667, psi: 5 }, `disk 1667 IOPS > 1666.6 (${cap}`, flags);
  expectEdge('axat-vps', { psi: 20.83 }, { psi: 20.84 }, `io stall 20.84% > 20.832% (${cap}`, flags);
  expect(loadCli({}, flags).out).toContain('headroom needs <= 0.9,');
});

test('by default hosts fill in order, iobook before io, and io comes last', () => {
  const caps = { iobox: 90, iosatellite: 90, 'axat-vps': 75, iobook: 75, io: 50 };
  const full = {};
  for (const host of HOSTS) {
    const report = loadReport(full);
    expect(report.recommendation?.host).toBe(host);
    expect(report.thresholds.hostPriority).toEqual(HOSTS);
    full[host] = { load: caps[host] + 0.01 };
  }
  expect(loadReport(full).code).toBe(2);
  const down = Object.fromEntries(HOSTS.slice(0, -1).map((host) => [host, null]));
  expect(loadReport(down).recommendation?.host).toBe('io');
});

test.each([
  ['iobox', 0.9],
  ['iosatellite', 0.9],
  ['axat-vps', 0.75],
  ['iobook', 0.75],
  ['io', 0.5],
])('%s takes work up to exactly %d load per CPU by default', (host, cap) => {
  const load = 100 * cap;
  expectEdge(host, { load }, { load: load + 0.01 }, `load ${cap + 0.0001}/CPU > ${cap}`);
  const report = loadReport({ [host]: { load } }, [], [host]);
  expect(report.hosts[0]).toMatchObject({ host, loadCap: cap, pressure: cap, rawPressure: cap });
  expect(report.thresholds.loadCaps[host]).toBe(cap);
  expect(report.recommendation.reason).toContain(`load ${cap}/CPU (cap ${load}%)`);
});

test('the table states each load cap and what the ceilings cover', () => {
  const { out } = loadCli({});
  expect(out).toContain('Load caps per CPU: iobox=90%, iosatellite=90%, axat-vps=75%, iobook=75%, io=50%.');
  expect(out).toMatch(/Host ceilings: .*axat-vps=75%.*disk IOPS, I\/O stall and memory/);
  expect(out).not.toContain('0.8');
  const mixed = loadCli({}, ['--ceiling', 'io=60']).out;
  expect(mixed).toContain('Load caps per CPU: iobox=90%, iosatellite=90%, axat-vps=75%, iobook=75%.');
  expect(mixed).toContain('Without a load cap, load / ceiling must be <= 0.8: io.');
  expect(loadCli({}, ['--max-load', '0.8']).out).not.toContain('Load caps');
});

test('an explicit ceiling frees only its own host from the load cap', () => {
  const report = loadReport({}, ['--ceiling', 'io=60']);
  expect(Object.fromEntries(report.hosts.map((row) => [row.host, row.loadCap])))
    .toEqual({ iobox: 0.9, iosatellite: 0.9, 'axat-vps': 0.75, iobook: 0.75, io: null });
  expect(loadReport({}, ['--max-load', '0.8']).hosts.map((row) => row.loadCap)).toEqual(Array(5).fill(null));
});

test('without a priority hosts compare by the share of their own limits in use', () => {
  const none = ['--priority', 'none'];
  // 0.45 of 0.5 is fuller than 0.72 of 0.9.
  expect(loadReport({ io: { load: 45 }, iobox: { load: 72 } }, none, ['io', 'iobox']).recommendation.host).toBe('iobox');
  // 1200 of 1500 IOPS (80%) is fuller than 0.7 of 0.9 load (78%).
  expect(loadReport({ 'axat-vps': { iops: 1200 }, iobox: { load: 70 } }, none, ['axat-vps', 'iobox'])
    .recommendation.host).toBe('iobox');
  expect(loadReport({ 'axat-vps': { iops: 1150 }, iobox: { load: 70 } }, none, ['axat-vps', 'iobox'])
    .recommendation.host).toBe('axat-vps');
});

test('placement evidence reports the load limit each host is compared with', () => {
  const evidence = `${makeTempRoot('axnet-evidence-')}/evidence.json`;
  created.push(evidence.slice(0, evidence.lastIndexOf('/')));
  const sha = 'a'.repeat(40);
  writeFileSync(evidence, JSON.stringify({
    schemaVersion: 1, routes: [],
    local: { host: 'io', environmentId: 'env-io', projectId: 'project-io', checkoutPath: '/scratch/axstack' },
    work: {
      actor: 'driver', grantVerified: true, remoteAllowed: true, runtime: 'standard', heavyCpu: false,
      unattended: false, additionalClasses: [], writerLabs: [],
      target: { role: 'axstack-scout', model: 'model', options: {}, runtimeMode: 'full-access' },
      scope: { parentThreadId: 'driver', grantId: 'grant', briefDigest: 'c'.repeat(64),
        repo: 'github.com/owner/axstack', base: sha, requiredHead: sha, ref: 'refs/heads/main',
        dependencies: [], paths: ['src/a.js'] },
    },
  }), { mode: 0o600 });
  const loadLimits = (...args) => Object.fromEntries(
    loadReport({ io: { load: 30 } }, ['--placement-evidence', evidence, ...args]).placement.excluded
      .map(({ host, hostHeadroom }) => [host, [hostHeadroom.cpuPressure, hostHeadroom.maxCpuPressure]]));
  expect(loadLimits()).toEqual({
    iobox: [0, 0.9], iosatellite: [0, 0.9], 'axat-vps': [0, 0.75], iobook: [0, 0.75], io: [0.3, 0.5],
  });
  expect(loadLimits('--ceiling', 'io=60').io).toEqual([0.5, 0.8]);
  expect(loadLimits('--max-load', '0.7').iobox).toEqual([0, 0.7]);
});

test('help states the real default order, load caps and ceilings', () => {
  const { out } = loadCli({}, ['--help']);
  const percents = (limits) => Object.entries(limits).map(([host, value]) => `${host}=${100 * value}`).join(', ');
  expect(out).toContain('iobox=90, iosatellite=90, axat-vps=75, iobook=75, io=50');
  expect(out).toContain(percents(lib.DEFAULT_LOAD_CAPS));
  expect(out).toContain(percents(lib.DEFAULT_HOST_CEILINGS));
  expect(out).toContain(lib.DEFAULT_HOST_PRIORITY.join(' > '));
  expect(out).toContain(lib.DEFAULT_HOST_PRIORITY.join(','));
  expect(out).toMatch(/--max-load <n>[\s\S]*turns every load cap off[\s\S]*--min-mem-gib <n>/);
  expect(out).toMatch(/--ceiling <host=pct>[\s\S]*turns that host's load cap off[\s\S]*--priority <hosts>/);
});

test('placement table renders quotaPressure multiplier and remaining percentage', () => {
  const now = 2_000_000;
  const base = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  const scope = {
    parentThreadId: 'driver', grantId: 'grant', briefDigest: 'c'.repeat(64),
    repo: 'github.com/owner/axstack', base, requiredHead: head, ref: 'refs/heads/main',
    dependencies: [], paths: ['src/a.js'],
  };
  const target = {
    role: 'axstack-reviewer', model: 'gemini-4-neon',
    options: { thought_level: 'high' }, runtimeMode: 'full-access',
  };
  const binding = {
    ...target, environmentId: 'env-io', projectId: 'project-io',
    providerInstanceId: 'antigravity-io', lab: 'google', quotaPoolId: 'google', isolation: 'shared',
  };
  const stamp = { clock: 'driver', observedAt: now - 100, expiresAt: now + 59_900 };
  const evidence = {
    schemaVersion: 1,
    local: { host: 'io', environmentId: 'env-io', projectId: 'project-io', checkoutPath: '/scratch/axstack' },
    work: {
      actor: 'driver', grantVerified: true, remoteAllowed: true, scope, target,
      runtime: 'standard', heavyCpu: false, unattended: false, additionalClasses: [], writerLabs: ['claude'],
    },
    routes: [{
      host: 'io', environmentId: 'env-io', projectId: 'project-io', binding,
      fleet: {
        ...stamp, policy: { state: 'observed', accepts: [], denies: [] },
        projects: [{ cursor: null, nextCursor: null, entries: [{ id: 'project-io', repo: scope.repo, checkoutPath: '/scratch/axstack' }] }],
        inputs: { scope, checkoutPath: '/scratch/axstack', immutable: true, clean: true },
      },
      dispatch: { ...stamp, source: 'axstack-dispatch', binding },
    }],
    slots: [{ host: 'io' }, { lab: 'google' }].map((scoped) => ({
      ...stamp, scope: scoped, authority: 'fixture', source: 'placement-fixture', limit: 2, occupied: 0, reserved: 0,
    })),
    quotaPools: [{
      clock: 'driver', observedAt: now - 240_000, expiresAt: now + 150_000,
      id: 'google', lab: 'google', source: 't3-cache', state: 'ok',
      quotaPressure: 4.63, remainingPct: 68.2,
    }],
  };
  const ranked = lib.rankPlacement({
    evidence, localHost: 'io', now, manifest: [{ hostname: 'io', role: 'control' }], pool: ['io'],
    samples: {
      io: {
        ok: true, probe: 'local', cpus: 10, load: [0, 0, 0],
        memTotalBytes: 32 * GIB, memAvailableBytes: 30 * GIB, diskIops: 0, ioPsi: [0, 0, 0], sampledAt: now,
      },
    },
    ...limits,
  });
  const table = formatTable(ranked);
  expect(table).toContain(
    '  Quota google: 4.63x pace, 68.2% left; evidence ages (ms): fleet=100, dispatch=100, quota=240000, hostSlots=100, labSlots=100, probe=0',
  );
  expect(table).not.toContain('points;');
});
