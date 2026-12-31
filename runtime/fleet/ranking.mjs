// Adapted from Axstack 12.0.0, tools/axnet-load/lib.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Pure helpers for axnet-load: probe parsing, ranking and output.
import { coverageOf, holdWarnings, hostDecision, noOfferReason } from './holds.mjs';
import { evaluatePlacement, FLEET_MAX_AGE_MS } from './placement-evidence.mjs';

// Read-only probe. Plain `cat` plus `;` runs unchanged under fish, bash and sh.
export const PROBE_COMMAND = 'cat /proc/loadavg /proc/meminfo; nproc; echo ---IO---; cat /proc/pressure/io; echo ---DISK1---; cat /proc/uptime /proc/diskstats; sleep 0.25; echo ---DISK2---; cat /proc/uptime /proc/diskstats';

// Weights for the 1/5/15-minute kernel load averages in the pressure score.
const WEIGHTS = [5, 3, 2];
const GIB = 1024 ** 3;
const HOST_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;
const ONE = { num: 1n, den: 1n };

// Host-specific ranking policy comes from the user's fleet manifest.
export const DEFAULT_HOST_PRIORITY = Object.freeze([]);
export const DEFAULT_LOAD_CAPS = Object.freeze({});
export const DEFAULT_HOST_CEILINGS = Object.freeze({});

// BigInt throws on a reading that is not finite, and that would hide every other host too.
function validReadings({ cpus, load, memTotalBytes, memAvailableBytes, diskIops, ioPsi }) {
  const ok = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const triple = (value) => Array.isArray(value) && value.length === 3 && Array.from(value).every(ok);
  return Number.isSafeInteger(cpus) && cpus > 0 && triple(load)
    && Number.isSafeInteger(memTotalBytes) && memTotalBytes > 0
    && Number.isSafeInteger(memAvailableBytes) && memAvailableBytes >= 0 && memAvailableBytes <= memTotalBytes
    && (diskIops == null || ok(diskIops)) && (ioPsi == null || (triple(ioPsi) && ioPsi.every((v) => v <= 100)));
}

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
  const readings = {
    cpus,
    load: loadLine.split(' ').slice(0, 3).map(Number),
    memTotalBytes: memKb('MemTotal'),
    memAvailableBytes: memKb('MemAvailable'),
    diskIops,
    ioPsi,
  };
  if (!validReadings(readings)) throw new Error('invalid load probe readings');
  return readings;
}

const WHOLE_DISK = /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+)$/;

function parseIoPsi(lines) {
  const found = lines.filter((line) => /^(full|some)\s+avg10=/.test(line)).map((line) => {
    const match = line.match(/^(full|some)\s+avg10=(\d+(?:\.\d+)?)\s+avg60=(\d+(?:\.\d+)?)\s+avg300=(\d+(?:\.\d+)?)(?:\s+|$)/);
    const values = match?.slice(2).map(Number);
    if (!values || values.some((v) => !Number.isFinite(v) || v < 0 || v > 100)) throw new Error('probe output has invalid I/O PSI line');
    return [match[1], values];
  });
  return (found.find(([kind]) => kind === 'full') ?? found[0])?.[1] ?? null;
}

function parseDiskSnapshot(sectionLines) {
  let uptime = null;
  let ops = 0;
  let devices = 0;
  for (const line of sectionLines) {
    const fields = line ? line.split(/\s+/) : [];
    if (uptime === null && fields.length === 2) {
      const [u, idle] = /^\d+(\.\d+)?\s+\d+(\.\d+)?$/.test(line) ? fields.map(Number) : [NaN, NaN];
      if (!Number.isFinite(u) || !Number.isFinite(idle)) throw new Error('probe output has invalid disk snapshot');
      uptime = u;
      continue;
    }
    if (fields.length >= 3 && WHOLE_DISK.test(fields[2])) {
      const [r, w] = [fields[3], fields[7]].map((v) => (/^\d+$/.test(v ?? '') ? Number(v) : NaN));
      if (!Number.isFinite(r) || !Number.isFinite(w) || !Number.isFinite(ops + r + w)) throw new Error('probe output has invalid disk snapshot');
      ops += r + w;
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
  if (!Number.isFinite(dt) || !Number.isFinite(deltaOps)) throw new Error('probe output has invalid disk snapshot');
  if (dt <= 0 || deltaOps < 0) return null;
  const iops = Math.round(deltaOps / dt);
  if (!Number.isFinite(iops) || iops < 0) throw new Error('probe output has invalid disk snapshot');
  return iops;
}

export function validHostName(name) {
  return typeof name === 'string' && HOST_NAME.test(name);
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

function subRational(a, b) {
  const num = a.num * b.den - b.num * a.den;
  const den = a.den * b.den;
  const d = gcd(num, den);
  return { num: num / d, den: den / d };
}

function mulDivRational(value, mult, div) {
  const num = value.num * mult.num * div.den;
  const den = value.den * mult.den * div.num;
  const d = gcd(num, den);
  return { num: num / d, den: den / d };
}

function resolveCeiling(host, hostCeilings) {
  if (!hostCeilings || !Object.hasOwn(hostCeilings, host)) return 1;
  const value = hostCeilings[host];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1 ? value : 1;
}

function resolveLoadCap(host, loadCaps) {
  if (!loadCaps || !Object.hasOwn(loadCaps, host)) return null;
  const value = loadCaps[host];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function measure(row, sample, { maxLoad, minMemGib, maxIops = 2000, maxIoPsi = 25 }, warnings) {
  const { ceiling, loadCap } = row;
  const loadPerCpu = sample.load.map((value) => value / sample.cpus);
  const ceilingExact = toRational(ceiling);
  const capped = cmpRational(ceilingExact, ONE) < 0;
  const ceilingPct = Math.round(ceiling * 100);
  const rawPressureExact = exactPressure(sample.load, sample.cpus);
  const rawPressure = Number(rawPressureExact.num) / Number(rawPressureExact.den);
  const pressureExact = loadCap === null ? mulDivRational(rawPressureExact, ONE, ceilingExact) : rawPressureExact;
  const pressure = Number(pressureExact.num) / Number(pressureExact.den);
  const diskIops = typeof sample.diskIops === 'number' && Number.isFinite(sample.diskIops) ? sample.diskIops : null;
  const ioPsi = Array.isArray(sample.ioPsi) && sample.ioPsi.length === 3 ? sample.ioPsi : null;
  const ioPsiExact = ioPsi ? exactPressure(ioPsi, 1) : null;
  const ioPsiPct = ioPsiExact ? Number(ioPsiExact.num) / Number(ioPsiExact.den) : null;
  const loadLimit = loadCap ?? maxLoad;
  const loadLimitExact = toRational(loadLimit);
  const maxIopsExact = mulDivRational(toRational(maxIops), ceilingExact, ONE);
  const maxIoPsiExact = mulDivRational(toRational(maxIoPsi), ceilingExact, ONE);
  // Each reading counts as a share of this host's own limit, so differing caps stay comparable.
  let effectiveExact = mulDivRational(pressureExact, ONE, loadLimitExact);
  if (diskIops !== null) {
    effectiveExact = maxRational(effectiveExact, mulDivRational(toRational(diskIops), ONE, maxIopsExact));
  }
  if (ioPsiExact !== null) {
    effectiveExact = maxRational(effectiveExact, mulDivRational(ioPsiExact, ONE, maxIoPsiExact));
  }
  const memAvailableGib = sample.memAvailableBytes / GIB;
  const memAvailablePct = Math.round((100 * sample.memAvailableBytes) / sample.memTotalBytes);
  const reservedBytesExact = mulDivRational(
    toRational(sample.memTotalBytes),
    { num: ceilingExact.den - ceilingExact.num, den: ceilingExact.den },
    ONE,
  );
  const memAvailExact = toRational(sample.memAvailableBytes);
  const usableMemBytesExact = cmpRational(memAvailExact, reservedBytesExact) > 0
    ? subRational(memAvailExact, reservedBytesExact)
    : { num: 0n, den: 1n };
  const usableMemGib = Number(usableMemBytesExact.num) / Number(usableMemBytesExact.den) / GIB;
  const problems = [];
  if (cmpRational(pressureExact, loadLimitExact) > 0) {
    problems.push(
      capped && loadCap === null
        ? `load ${display(pressure)}/CPU > ${maxLoad} (raw ${display(rawPressure)}/CPU, cap ${ceilingPct}%)`
        : `load ${pressure}/CPU > ${loadLimit}`,
    );
  }
  if (diskIops !== null && cmpRational(toRational(diskIops), maxIopsExact) > 0) {
    const excess = capped
      ? `disk ${diskIops} IOPS > ${display(maxIops * ceiling)} (cap ${ceilingPct}%)`
      : `disk ${diskIops} IOPS > ${maxIops}`;
    const hardLimit = mulDivRational(maxIopsExact, toRational(3), ONE);
    // Keep short bursts in ranking but allow headroom below 3x when PSI confirms little stalling.
    if (ioPsiExact && cmpRational(ioPsiExact, toRational(5)) < 0 && cmpRational(toRational(diskIops), hardLimit) < 0) {
      warnings.push(`${row.host} ${excess} is non-blocking with IO PSI below 5%`);
    } else {
      problems.push(excess);
    }
  }
  if (ioPsiExact !== null && cmpRational(ioPsiExact, maxIoPsiExact) > 0) {
    problems.push(
      capped
        ? `io stall ${display(ioPsiPct)}% > ${display(maxIoPsi * ceiling)}% (cap ${ceilingPct}%)`
        : `io stall ${display(ioPsiPct)}% > ${maxIoPsi}%`,
    );
  }
  if (cmpRational(mulDivRational(usableMemBytesExact, ONE, toRational(GIB)), toRational(minMemGib)) < 0) {
    problems.push(
      capped
        ? `memory ${display(usableMemGib)} GiB usable < ${minMemGib} GiB (${display(memAvailableGib)} GiB avail, cap ${ceilingPct}%)`
        : `memory ${memAvailableGib} GiB < ${minMemGib} GiB`,
    );
  }
  return {
    ...row,
    reachable: true,
    cpus: sample.cpus,
    load: sample.load,
    loadPerCpu,
    rawPressure,
    pressure,
    diskIops,
    ioPsi,
    ioPsiPct,
    effectiveExact,
    memTotalBytes: sample.memTotalBytes,
    memAvailableBytes: sample.memAvailableBytes,
    memAvailableGib,
    memAvailablePct,
    usableMemGib,
    usableMemBytesExact,
    headroom: problems.length === 0,
    problems,
  };
}

function explain(row) {
  if (!row.reachable) return row.probe === 'none' ? row.error : `unreachable: ${row.error}`;
  const loadShare = row.loadCap ?? row.ceiling;
  const capNote = loadShare < 1 ? ` (cap ${Math.round(loadShare * 100)}%)` : '';
  const diskFact = row.diskIops !== null ? `, ${row.diskIops} IOPS` : '';
  const ioFact = row.ioPsiPct !== null && row.ioPsiPct >= 1 ? `, io ${display(row.ioPsiPct)}%` : '';
  const memFact = row.ceiling < 1
    ? `${display(row.usableMemGib)} GiB usable (${display(row.memAvailableGib)} GiB avail)`
    : `${display(row.memAvailableGib)} GiB available`;
  const facts = `load ${display(row.pressure)}/CPU${capNote}${diskFact}${ioFact}, ${memFact}`;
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
  return a.priorityRank - b.priorityRank
    || cmpRational(a.effectiveExact, b.effectiveExact)
    || cmpRational(b.usableMemBytesExact, a.usableMemBytesExact)
    || a.host.localeCompare(b.host);
}

function validPlacementProbe(sample) {
  const nonnegative = (value) => Number.isFinite(value) && value >= 0;
  const triple = (value) => Array.isArray(value) && value.length === 3
    && Array.from(value).every(nonnegative);
  return Number.isSafeInteger(sample.cpus) && sample.cpus > 0
    && triple(sample.load)
    && Number.isSafeInteger(sample.memTotalBytes) && sample.memTotalBytes > 0
    && Number.isSafeInteger(sample.memAvailableBytes)
    && sample.memAvailableBytes >= 0 && sample.memAvailableBytes <= sample.memTotalBytes
    && (sample.diskIops === null || nonnegative(sample.diskIops))
    && (sample.ioPsi === null || (triple(sample.ioPsi)
      && sample.ioPsi.every((value) => value <= 100)));
}

function measurePlacement(row, sample, check, now, limits, holdReason) {
  const reasons = [...(check?.reasons ?? ['missing route evidence'])];
  if (holdReason) reasons.unshift(holdReason);
  if (!row.inPool) reasons.push('host is outside the routing pool');
  const { sampledAt } = sample;
  if (!row.reachable || !Number.isSafeInteger(sampledAt) || sampledAt < 0
    || sampledAt > now || now - sampledAt >= FLEET_MAX_AGE_MS) {
    if (!holdReason || row.reachable) reasons.push('fresh load probe unavailable');
  }
  if (row.reachable && (row.diskIops === null || row.ioPsiPct === null)) {
    reasons.push('disk IOPS or I/O stall headroom unobserved');
  }
  reasons.push(...(row.problems ?? []));
  const hostHeadroom = row.reachable ? {
    cpuPressure: row.pressure, maxCpuPressure: row.loadCap ?? limits.maxLoad,
    usableMemoryGib: row.usableMemGib, minMemoryGib: limits.minMemGib,
    diskIops: row.diskIops, maxDiskIops: limits.maxIops * row.ceiling,
    ioStallPct: row.ioPsiPct, maxIoStallPct: limits.maxIoPsi * row.ceiling,
    withinLimits: row.headroom && row.diskIops !== null && row.ioPsiPct !== null,
  } : null;
  return {
    ...check, host: row.host, reasons, hostHeadroom,
    evidenceAgesMs: { ...check?.evidenceAgesMs,
      probe: Number.isSafeInteger(sampledAt) ? now - sampledAt : null },
  };
}

export function rankPlacement({ evidence, localHost, now, placementPolicy, ...capacity }) {
  const checks = evaluatePlacement(evidence, { localHost, now, placementPolicy });
  return rankHosts(capacity, { checks, localHost, now });
}

export function rankHosts({
  manifest,
  pool,
  samples,
  maxLoad,
  minMemGib,
  maxIops = 2000,
  maxIoPsi = 25,
  hostCeilings = DEFAULT_HOST_CEILINGS,
  hostPriority = DEFAULT_HOST_PRIORITY,
  loadCaps = null,
  holds,
}, placement = null) {
  const known = new Set(manifest.map((host) => host.hostname));
  if (placement && known.size !== manifest.length) {
    throw new Error('placement requires unique fleet manifest hosts');
  }
  const poolSet = new Set(pool);
  const warnings = pool
    .filter((name) => !known.has(name))
    .map((name) => `${name} is in the routing pool but not in the manifest; never recommended`);
  warnings.unshift(...holdWarnings(holds));
  const priorityList = Array.isArray(hostPriority)
    ? [...new Set(hostPriority.filter((name) => typeof name === 'string' && name.length > 0))]
    : [];
  const priorityIndex = new Map(priorityList.map((name, index) => [name, index]));
  const activeCeilings = {};
  const measured = new Map();
  const limits = { maxLoad, minMemGib, maxIops, maxIoPsi };
  const rows = manifest.map((entry, order) => {
    const host = entry.hostname;
    const { probe, offer, reason: holdReason, hold } = hostDecision(holds, host);
    const observed = (Object.hasOwn(samples, host) ? samples[host] : null)
      ?? { ok: false, probe: 'none', error: 'not sampled' };
    // Drop any reading taken before a hold arrived.
    const sample = probe === 'held' || probe === 'none' ? { ok: false, probe, error: holdReason }
      : observed.ok && !(validReadings(observed) && (!placement || validPlacementProbe(observed)))
      ? { ...observed, ok: false, error: 'invalid load probe readings' }
      : observed;
    const inPool = poolSet.has(host);
    const eligible = inPool && offer;
    const ceiling = resolveCeiling(host, hostCeilings);
    if (ceiling < 1) activeCeilings[host] = ceiling;
    const loadCap = resolveLoadCap(host, loadCaps);
    const index = priorityIndex.get(host);
    const priorityRank = index ?? priorityList.length;
    const priority = index === undefined ? null : index + 1;
    const row = {
      host,
      role: entry.role ?? 'unknown',
      order,
      priority,
      priorityRank,
      probe: sample.probe,
      inPool,
      eligible,
      ceiling,
      loadCap,
      ineligible: holdReason ?? (inPool ? null : `not in routing pool (role ${entry.role ?? 'unknown'})`),
      ...(hold && { hold }),
    };
    const result = sample.ok
      ? measure(row, sample, limits, warnings)
      : { ...row, reachable: false, headroom: false, error: sample.error };
    if (placement) {
      const check = measurePlacement(result, sample, placement.checks.get(host),
        placement.now, limits, holdReason);
      measured.set(host, check);
      result.eligible = check.reasons.length === 0;
      result.ineligible = check.reasons.length ? check.reasons.join('; ') : null;
    }
    return result;
  });
  rows.sort((a, b) => {
    if (placement && group(a) === 0 && group(b) === 0) {
      const localLast = Number(a.host === placement.localHost)
        - Number(b.host === placement.localHost);
      if (localLast) return localLast;
    }
    return compare(a, b);
  });
  const activeLoadCaps = Object.fromEntries(Object.keys(loadCaps ?? {})
    .map((host) => [host, rows.find((row) => row.host === host)?.loadCap ?? null])
    .filter(([, cap]) => cap !== null));
  const best = rows.find((row) => group(row) === 0);
  const routes = [];
  let rank = 0;
  for (const row of rows) {
    const deferred = placement && row.host === placement.localHost
      && best?.host !== row.host && group(row) === 0;
    if (group(row) === 0 && !deferred) {
      row.rank = ++rank;
      if (placement) routes.push({ ...measured.get(row.host), rank });
    }
    row.reason = deferred ? 'local fallback deferred while peers are eligible'
      : hostDecision(holds, row.host).reason ?? explain(row);
    delete row.order;
    delete row.priorityRank;
    delete row.effectiveExact;
    delete row.usableMemBytesExact;
  }
  const recommendation = best ? { host: best.host, reason: best.reason } : null;
  const noHeadroom = best
    ? null
    : placement
      ? 'no eligible placement route'
      : rows.some((row) => group(row) === 1)
      ? 'no eligible host has headroom; wait or free capacity before starting a thread'
      : 'no eligible host has headroom: no reachable routing-pool host was sampled';
  const report = placement ? {
    schemaVersion: 1, advisory: true, grantsAuthority: false, routes,
    excluded: [...measured.values()].filter(({ reasons }) => reasons.length > 0),
  } : null;
  if (report) {
    for (const [host, check] of placement.checks) {
      if (known.has(host)) continue;
      report.excluded.push({ ...check, host, hostHeadroom: null,
        reasons: [hostDecision(holds, host).reason ?? [], check.reasons, 'host is outside the fleet manifest'].flat() });
    }
  }
  return {
    hosts: rows,
    coverage: coverageOf(rows),
    holds,
    recommendation,
    noHeadroom: noHeadroom && noOfferReason(holds, rows, noHeadroom),
    warnings,
    thresholds: {
      maxLoad, minMemGib, maxIops, maxIoPsi,
      hostCeilings: activeCeilings, loadCaps: activeLoadCaps, hostPriority: priorityList,
    },
    ...(report ? { placement: report } : {}),
  };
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
  const { maxLoad, minMemGib, maxIops = 2000, maxIoPsi = 25, hostCeilings = {}, loadCaps = {}, hostPriority = [] } = result.thresholds;
  const lines = [pad(header, widths), ...body.map((cells) => pad(cells, widths)), ''];
  const percents = (limits) => limits.map(([host, value]) => `${host}=${Math.round(value * 100)}%`).join(', ');
  const loadCapEntries = Object.entries(loadCaps);
  const loadCapped = loadCapEntries.length > 0;
  const loadRule = loadCapped ? 'within the load cap' : `<= ${maxLoad}`;
  lines.push(`Pressure = (0.5*1m + 0.3*5m + 0.2*15m) kernel load average / CPUs; headroom needs ${loadRule},`);
  lines.push(`io PSI <= ${maxIoPsi}%, and >= ${minMemGib} GiB MemAvailable. Only routing-pool hosts in the manifest are eligible.`);
  lines.push(`Disk limit: ${maxIops} IOPS before host ceilings. Bursts below 3x the scaled limit only warn when IO PSI is below 5%.`);
  if (hostPriority.length > 0) {
    lines.push(`Host priority: ${hostPriority.join(' > ')} (highest-priority eligible host with headroom wins).`);
  }
  if (loadCapped) {
    lines.push(`Load caps per CPU: ${percents(loadCapEntries)}.`);
    const uncapped = result.hosts.filter((row) => row.loadCap === null).map((row) => row.host);
    if (uncapped.length > 0) {
      lines.push(`Without a load cap, load / ceiling must be <= ${maxLoad}: ${uncapped.join(', ')}.`);
    }
  }
  const ceilingEntries = Object.entries(hostCeilings).filter(([, value]) => value < 1);
  if (ceilingEntries.length > 0) {
    const covers = loadCapped
      ? 'scale disk IOPS, I/O stall and memory limits, and load only without a load cap'
      : 'effective capacity scaled to ceiling; remainder reserved';
    lines.push(`Host ceilings: ${percents(ceilingEntries)} (${covers}).`);
  }
  lines.push(`Coverage: ${result.coverage}. Hold state: ${result.holds.state}.`);
  for (const warning of result.warnings) lines.push(`Warning: ${warning}`);
  if (result.placement) {
    lines.push('Worker placement is advisory and inactive for launch.');
    for (const route of result.placement.routes) {
      const { host, binding, quotaPressure, evidenceAgesMs } = route;
      const ages = Object.entries(evidenceAgesMs).map(([fact, age]) => `${fact}=${age}`).join(', ');
      lines.push(`${host} ${binding.environmentId}/${binding.projectId}: ${binding.role}, ${binding.providerInstanceId}/${binding.model}`);
      lines.push(`  Quota ${quotaPressure.poolId}: ${quotaPressure.multiplier}x pace, ${quotaPressure.remainingPct}% left; evidence ages (ms): ${ages}`);
    }
    for (const { host, reasons, hostHeadroom } of result.placement.excluded) {
      if (hostHeadroom === null) lines.push(`${host} excluded: ${reasons.join('; ')}`);
    }
  }
  lines.push(
    result.recommendation
      ? `Recommendation: ${result.recommendation.host} (${result.recommendation.reason})`
      : `Recommendation: none (${result.noHeadroom})`,
  );
  return `${lines.join('\n')}\n`;
}
