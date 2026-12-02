// Pure helpers for axnet-load: probe parsing, ssh arguments, ranking and output.

// Read-only probe. Plain `cat` plus `;` runs unchanged under fish, bash and sh.
export const PROBE_COMMAND = 'cat /proc/loadavg /proc/meminfo; nproc; echo ---IO---; cat /proc/pressure/io; echo ---DISK1---; cat /proc/uptime /proc/diskstats; sleep 0.25; echo ---DISK2---; cat /proc/uptime /proc/diskstats';

// Weights for the 1/5/15-minute kernel load averages in the pressure score.
const WEIGHTS = [5, 3, 2];
const GIB = 1024 ** 3;
const HOST_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;

export function parseProbe(text) {
  const lines = text.split('\n').map((line) => line.trim());
  const loadLine = lines.find((line) => /^\d+(\.\d+)?( \d+(\.\d+)?){2} \d+\/\d+ \d+$/.test(line));
  if (!loadLine) throw new Error('probe output has no /proc/loadavg line');
  const memKb = (key) => {
    const line = lines.find((entry) => entry.startsWith(`${key}:`));
    const match = line?.match(/^\S+:\s+(\d+) kB$/);
    if (!match) throw new Error(`probe output has no ${key} in /proc/meminfo`);
    return Number(match[1]) * 1024;
  };
  const ioIdx = lines.indexOf('---IO---');
  const headLines = ioIdx === -1 ? lines : lines.slice(0, ioIdx);
  const cpuLine = headLines.findLast((line) => /^\d+$/.test(line));
  const cpus = Number(cpuLine);
  if (!cpus) throw new Error('probe output has no nproc CPU count');
  const ioPsi = parseIoPsi(lines);
  const diskIops = parseDiskIops(lines);
  return {
    cpus,
    load: loadLine.split(' ').slice(0, 3).map(Number),
    memTotalBytes: memKb('MemTotal'),
    memAvailableBytes: memKb('MemAvailable'),
    diskIops,
    ioPsi,
  };
}

const WHOLE_DISK = /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+)$/;

function parseIoPsi(lines) {
  const full = lines.find((line) => /^full\s+avg10=/.test(line));
  const some = lines.find((line) => /^some\s+avg10=/.test(line));
  const target = full ?? some;
  if (!target) return null;
  const match = target.match(/avg10=(\d+(?:\.\d+)?)\s+avg60=(\d+(?:\.\d+)?)\s+avg300=(\d+(?:\.\d+)?)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function parseDiskSnapshot(sectionLines) {
  let uptime = null;
  let ops = 0;
  let devices = 0;
  for (const line of sectionLines) {
    if (uptime === null && /^\d+(\.\d+)?\s+\d+(\.\d+)?$/.test(line)) {
      uptime = Number(line.split(/\s+/)[0]);
      continue;
    }
    const fields = line.split(/\s+/);
    if (fields.length >= 8 && WHOLE_DISK.test(fields[2])) {
      ops += Number(fields[3]) + Number(fields[7]);
      devices++;
    }
  }
  return uptime !== null && devices > 0 ? { uptime, ops } : null;
}

function parseDiskIops(lines) {
  const d1 = lines.indexOf('---DISK1---');
  const d2 = lines.indexOf('---DISK2---');
  if (d1 === -1 || d2 === -1 || d2 <= d1) return null;
  const first = parseDiskSnapshot(lines.slice(d1 + 1, d2));
  const second = parseDiskSnapshot(lines.slice(d2 + 1));
  if (!first || !second) return null;
  const dt = second.uptime - first.uptime;
  const deltaOps = second.ops - first.ops;
  if (dt <= 0 || deltaOps < 0) return null;
  return Math.round(deltaOps / dt);
}

export function validHostName(name) {
  return typeof name === 'string' && HOST_NAME.test(name);
}

// Non-interactive, bounded and forwarding-free; host keys stay strictly checked by ssh config.
export function sshArgs(host, connectTimeoutSec) {
  if (!validHostName(host)) throw new Error(`invalid host name: ${JSON.stringify(host)}`);
  const options = [
    'BatchMode=yes',
    'StrictHostKeyChecking=yes',
    'UpdateHostKeys=no',
    `ConnectTimeout=${connectTimeoutSec}`,
    'ServerAliveInterval=2',
    'ServerAliveCountMax=2',
    'ForwardAgent=no',
    'ForwardX11=no',
    'ClearAllForwardings=yes',
    'PermitLocalCommand=no',
    'RequestTTY=no',
  ];
  return ['-n', '-T', ...options.flatMap((option) => ['-o', option]), '--', host, PROBE_COMMAND];
}

const display = (value) => Number(value.toFixed(3));

function gcd(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x || 1n;
}

function toRational(value) {
  const [coeff, expStr] = String(value).split(/[eE]/);
  const exp = expStr ? Number(expStr) : 0;
  const [intPart, fracPart = ''] = coeff.split('.');
  const digits = BigInt(intPart + fracPart);
  const shift = exp - fracPart.length;
  const num = shift >= 0 ? digits * (10n ** BigInt(shift)) : digits;
  const den = shift >= 0 ? 1n : 10n ** BigInt(-shift);
  const d = gcd(num, den);
  return { num: num / d, den: den / d };
}

function addRational(a, b) {
  const num = a.num * b.den + b.num * a.den;
  const den = a.den * b.den;
  const d = gcd(num, den);
  return { num: num / d, den: den / d };
}

function cmpRational(a, b) {
  const diff = a.num * b.den - b.num * a.den;
  return diff < 0n ? -1 : diff > 0n ? 1 : 0;
}

function exactPressure(load, cpus) {
  let total = { num: 0n, den: 1n };
  for (let i = 0; i < WEIGHTS.length; i++) {
    const r = toRational(load[i]);
    total = addRational(total, { num: BigInt(WEIGHTS[i]) * r.num, den: r.den });
  }
  const den = total.den * 10n * BigInt(cpus);
  const d = gcd(total.num, den);
  return { num: total.num / d, den: den / d };
}

function maxRational(a, b) {
  return cmpRational(a, b) >= 0 ? a : b;
}

function mulDivRational(value, mult, div) {
  const num = value.num * mult.num * div.den;
  const den = value.den * mult.den * div.num;
  const d = gcd(num, den);
  return { num: num / d, den: den / d };
}

function measure(row, sample, { maxLoad, minMemGib, maxIops = 2000, maxIoPsi = 25 }) {
  const loadPerCpu = sample.load.map((value) => value / sample.cpus);
  const pressureExact = exactPressure(sample.load, sample.cpus);
  const pressure = Number(pressureExact.num) / Number(pressureExact.den);
  const diskIops = typeof sample.diskIops === 'number' && Number.isFinite(sample.diskIops) ? sample.diskIops : null;
  const ioPsi = Array.isArray(sample.ioPsi) && sample.ioPsi.length === 3 ? sample.ioPsi : null;
  const ioPsiExact = ioPsi ? exactPressure(ioPsi, 1) : null;
  const ioPsiPct = ioPsiExact ? Number(ioPsiExact.num) / Number(ioPsiExact.den) : null;
  const maxLoadExact = toRational(maxLoad);
  let effectiveExact = pressureExact;
  if (diskIops !== null) {
    effectiveExact = maxRational(effectiveExact, mulDivRational(toRational(diskIops), maxLoadExact, toRational(maxIops)));
  }
  if (ioPsiExact !== null) {
    effectiveExact = maxRational(effectiveExact, mulDivRational(ioPsiExact, maxLoadExact, toRational(maxIoPsi)));
  }
  const memAvailableGib = sample.memAvailableBytes / GIB;
  const memAvailablePct = Math.round((100 * sample.memAvailableBytes) / sample.memTotalBytes);
  const problems = [];
  if (cmpRational(pressureExact, maxLoadExact) > 0) problems.push(`load ${pressure}/CPU > ${maxLoad}`);
  if (diskIops !== null && cmpRational(toRational(diskIops), toRational(maxIops)) > 0) {
    problems.push(`disk ${diskIops} IOPS > ${maxIops}`);
  }
  if (ioPsiExact !== null && cmpRational(ioPsiExact, toRational(maxIoPsi)) > 0) {
    problems.push(`io stall ${display(ioPsiPct)}% > ${maxIoPsi}%`);
  }
  if (cmpRational(mulDivRational(toRational(sample.memAvailableBytes), { num: 1n, den: 1n }, toRational(GIB)), toRational(minMemGib)) < 0) {
    problems.push(`memory ${memAvailableGib} GiB < ${minMemGib} GiB`);
  }
  return {
    ...row,
    reachable: true,
    cpus: sample.cpus,
    load: sample.load,
    loadPerCpu,
    pressure,
    diskIops,
    ioPsi,
    ioPsiPct,
    effectiveExact,
    memTotalBytes: sample.memTotalBytes,
    memAvailableBytes: sample.memAvailableBytes,
    memAvailableGib,
    memAvailablePct,
    headroom: problems.length === 0,
    problems,
  };
}

function explain(row) {
  if (!row.reachable) return `unreachable: ${row.error}`;
  const diskFact = row.diskIops !== null ? `, ${row.diskIops} IOPS` : '';
  const ioFact = row.ioPsiPct !== null && row.ioPsiPct >= 1 ? `, io ${display(row.ioPsiPct)}%` : '';
  const facts = `load ${display(row.pressure)}/CPU${diskFact}${ioFact}, ${display(row.memAvailableGib)} GiB available`;
  if (!row.eligible) return `${row.ineligible}; sampled only (${facts})`;
  if (!row.headroom) return `no headroom: ${row.problems.join('; ')}`;
  return `rank ${row.rank}: ${facts}`;
}

// Group order: eligible with headroom, eligible without, ineligible, unreachable.
function group(row) {
  if (!row.reachable) return 3;
  if (!row.eligible) return 2;
  return row.headroom ? 0 : 1;
}

function compare(a, b) {
  const byGroup = group(a) - group(b);
  if (byGroup || group(a) > 1) return byGroup || a.order - b.order;
  return cmpRational(a.effectiveExact, b.effectiveExact) || b.memAvailableBytes - a.memAvailableBytes || a.host.localeCompare(b.host);
}

export function rankHosts({ manifest, pool, samples, maxLoad, minMemGib, maxIops = 2000, maxIoPsi = 25 }) {
  const known = new Set(manifest.map((host) => host.hostname));
  const poolSet = new Set(pool);
  const warnings = pool
    .filter((name) => !known.has(name))
    .map((name) => `${name} is in the routing pool but not in the manifest; never recommended`);
  const rows = manifest.map((entry, order) => {
    const host = entry.hostname;
    const sample = samples[host] ?? { ok: false, probe: 'none', error: 'not sampled' };
    const inPool = poolSet.has(host);
    const eligible = inPool && entry.role !== 'access';
    const row = {
      host,
      role: entry.role ?? 'unknown',
      order,
      probe: sample.probe,
      inPool,
      eligible,
      ineligible: !inPool ? `not in routing pool (role ${entry.role ?? 'unknown'})` : eligible ? null : 'access-only host',
    };
    return sample.ok ? measure(row, sample, { maxLoad, minMemGib, maxIops, maxIoPsi }) : { ...row, reachable: false, error: sample.error };
  });
  rows.sort(compare);
  let rank = 0;
  for (const row of rows) {
    if (group(row) === 0) row.rank = ++rank;
    row.reason = explain(row);
    delete row.order;
    delete row.effectiveExact;
  }
  const best = rows.find((row) => group(row) === 0);
  const recommendation = best ? { host: best.host, reason: best.reason } : null;
  const noHeadroom = best
    ? null
    : rows.some((row) => group(row) === 1)
      ? 'no eligible host has headroom; wait or free capacity before starting a thread'
      : 'no eligible host has headroom: no reachable routing-pool host was sampled';
  return { hosts: rows, recommendation, noHeadroom, warnings, thresholds: { maxLoad, minMemGib, maxIops, maxIoPsi } };
}

function pad(cells, widths) {
  return cells
    .map((cell, i) => (i === cells.length - 1 ? cell : String(cell).padEnd(widths[i])))
    .join('  ')
    .trimEnd();
}

export function formatTable(result) {
  const header = ['host', 'role', 'pool', 'probe', 'CPUs', 'load/CPU 1m 5m 15m', 'pressure', 'disk IOPS', 'io PSI', 'mem avail', 'reason'];
  const body = result.hosts.map((row) => [
    row.host,
    row.role,
    row.inPool ? 'yes' : 'no',
    row.probe,
    row.reachable ? row.cpus : '-',
    row.reachable ? row.loadPerCpu.map((value) => value.toFixed(2)).join(' ') : '-',
    row.reachable ? row.pressure.toFixed(2) : '-',
    row.reachable && row.diskIops !== null ? String(row.diskIops) : '-',
    row.reachable && row.ioPsiPct !== null ? `${row.ioPsiPct.toFixed(1)}%` : '-',
    row.reachable ? `${row.memAvailableGib.toFixed(1)} GiB (${row.memAvailablePct}% of RAM)` : '-',
    row.reason,
  ]);
  const widths = header.map((cell, i) => Math.max(cell.length, ...body.map((cells) => String(cells[i]).length)));
  const { maxLoad, minMemGib, maxIops = 2000, maxIoPsi = 25 } = result.thresholds;
  const lines = [pad(header, widths), ...body.map((cells) => pad(cells, widths)), ''];
  lines.push(`Pressure = (0.5*1m + 0.3*5m + 0.2*15m) kernel load average / CPUs; headroom needs <= ${maxLoad},`);
  lines.push(`disk <= ${maxIops} IOPS, io PSI <= ${maxIoPsi}%, and >= ${minMemGib} GiB MemAvailable. Only routing-pool hosts in the manifest are eligible.`);
  for (const warning of result.warnings) lines.push(`Warning: ${warning}`);
  lines.push(
    result.recommendation
      ? `Recommendation: ${result.recommendation.host} (${result.recommendation.reason})`
      : `Recommendation: none (${result.noHeadroom})`,
  );
  return `${lines.join('\n')}\n`;
}
