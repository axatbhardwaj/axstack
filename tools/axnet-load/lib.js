// Pure helpers for axnet-load: probe parsing, ssh arguments, ranking and output.

// Read-only probe. Plain `cat` plus `;` runs unchanged under fish, bash and sh.
export const PROBE_COMMAND = 'cat /proc/loadavg /proc/meminfo; nproc';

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
  const cpuLine = lines.findLast((line) => /^\d+$/.test(line));
  const cpus = Number(cpuLine);
  if (!cpus) throw new Error('probe output has no nproc CPU count');
  return {
    cpus,
    load: loadLine.split(' ').slice(0, 3).map(Number),
    memTotalBytes: memKb('MemTotal'),
    memAvailableBytes: memKb('MemAvailable'),
  };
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

function measure(row, sample, { maxLoad, minMemGib }) {
  const loadPerCpu = sample.load.map((value) => value / sample.cpus);
  const pressure = sample.load.reduce((sum, value, i) => sum + WEIGHTS[i] * value, 0) / (10 * sample.cpus);
  const memAvailableGib = sample.memAvailableBytes / GIB;
  const memAvailablePct = Math.round((100 * sample.memAvailableBytes) / sample.memTotalBytes);
  const problems = [];
  if (pressure > maxLoad) problems.push(`load ${pressure}/CPU > ${maxLoad}`);
  if (memAvailableGib < minMemGib) problems.push(`memory ${memAvailableGib} GiB < ${minMemGib} GiB`);
  return {
    ...row,
    reachable: true,
    cpus: sample.cpus,
    load: sample.load,
    loadPerCpu,
    pressure,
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
  const facts = `load ${display(row.pressure)}/CPU, ${display(row.memAvailableGib)} GiB available`;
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
  return a.pressure - b.pressure || b.memAvailableBytes - a.memAvailableBytes || a.host.localeCompare(b.host);
}

export function rankHosts({ manifest, pool, samples, maxLoad, minMemGib }) {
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
    return sample.ok ? measure(row, sample, { maxLoad, minMemGib }) : { ...row, reachable: false, error: sample.error };
  });
  rows.sort(compare);
  let rank = 0;
  for (const row of rows) {
    if (group(row) === 0) row.rank = ++rank;
    row.reason = explain(row);
    delete row.order;
  }
  const best = rows.find((row) => group(row) === 0);
  const recommendation = best ? { host: best.host, reason: best.reason } : null;
  const noHeadroom = best
    ? null
    : rows.some((row) => group(row) === 1)
      ? 'no eligible host has headroom; wait or free capacity before starting a thread'
      : 'no eligible host has headroom: no reachable routing-pool host was sampled';
  return { hosts: rows, recommendation, noHeadroom, warnings, thresholds: { maxLoad, minMemGib } };
}

function pad(cells, widths) {
  return cells
    .map((cell, i) => (i === cells.length - 1 ? cell : String(cell).padEnd(widths[i])))
    .join('  ')
    .trimEnd();
}

export function formatTable(result) {
  const header = ['host', 'role', 'pool', 'probe', 'CPUs', 'load/CPU 1m 5m 15m', 'pressure', 'mem avail', 'reason'];
  const body = result.hosts.map((row) => [
    row.host,
    row.role,
    row.inPool ? 'yes' : 'no',
    row.probe,
    row.reachable ? row.cpus : '-',
    row.reachable ? row.loadPerCpu.map((value) => value.toFixed(2)).join(' ') : '-',
    row.reachable ? row.pressure.toFixed(2) : '-',
    row.reachable ? `${row.memAvailableGib.toFixed(1)} GiB (${row.memAvailablePct}% of RAM)` : '-',
    row.reason,
  ]);
  const widths = header.map((cell, i) => Math.max(cell.length, ...body.map((cells) => String(cells[i]).length)));
  const { maxLoad, minMemGib } = result.thresholds;
  const lines = [pad(header, widths), ...body.map((cells) => pad(cells, widths)), ''];
  lines.push(`Pressure = (0.5*1m + 0.3*5m + 0.2*15m) kernel load average / CPUs; headroom needs <= ${maxLoad}`);
  lines.push(`and >= ${minMemGib} GiB MemAvailable. Only routing-pool hosts in the manifest are eligible.`);
  for (const warning of result.warnings) lines.push(`Warning: ${warning}`);
  lines.push(
    result.recommendation
      ? `Recommendation: ${result.recommendation.host} (${result.recommendation.reason})`
      : `Recommendation: none (${result.noHeadroom})`,
  );
  return `${lines.join('\n')}\n`;
}
