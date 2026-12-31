// Observe planning only. Dispatch owns the read-only settings, quota cache, probes and capability catalogs.
import * as fs from 'node:fs';
import { instantOf, readInputs } from '../allocation/dispatch.mjs';
import { bindPinned, BLOCKED, MAINTENANCE_TOKENS, measuredPool } from '../allocation/quota-pick.mjs';
import { rank } from '../allocation/quota-pace.mjs';
import { instant, own, poolConcurrencyCeiling, record } from '../fleet/capacity-policy.mjs';
import { planReadOnlySpread, validateReadOnlyRequest } from '../fleet/read-only-spread.mjs';

const WAVE_SIZE = 15;
const MAX_JSON_BYTES = 1024 * 1024;
const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HOST_FLAGS = ['--mission', '--fleet-report', '--fleet-started-at', '--quota-file', '--active-file', '--spread-policy'];
const REQUIRED_SNAPSHOTS = [
  ['--fleet-report', 'fleet report'],
  ['--quota-file', 'quota snapshot'],
  ['--active-file', 'active run scan'],
];

const help = `Usage: node runtime/swarm/plan.mjs --slices N --tokens MAX --capabilities FILE [--wave-size 15]
  [--mission ID --fleet-report FILE --quota-file FILE --active-file FILE]
  [--fleet-started-at ISO|MS] [--spread-policy FILE]
  [--settings FILE] [--usage-file FILE] [--cache-file FILE] [--now ISO] [--json]
Plan only 15 or 30 Observe Swarm slices in fixed waves of 15.
For fewer than 15 slices, use regular Observe or Council. Use --now only with offline usage.
Host-aware wave planning requires fresh fleet, quota and active run snapshots and emits
deterministic <mission>-w<wave>-<slice> clientRequestId values via read-only-spread preview.
Exit 0 plan, 1 invalid input, 2 held. No launches, writes or authority.`;

function parse(argv) {
  const values = ['--slices', '--tokens', '--capabilities', '--wave-size', '--settings',
    '--usage-file', '--cache-file', '--now', ...HOST_FLAGS];
  const f = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (Object.hasOwn(f, k)) throw Error('duplicate flag');
    if (k === '--json') f[k] = true;
    else if (values.includes(k) && argv[i + 1] && !argv[i + 1].startsWith('--')) f[k] = argv[++i];
    else throw Error('unknown flag or missing value');
  }
  if (!f['--capabilities']) throw Error('missing --capabilities');
  const hasHostFlags = HOST_FLAGS.some((k) => Object.hasOwn(f, k));
  const offlineSizingOnly = Object.hasOwn(f, '--usage-file') && !hasHostFlags;
  const parsedNow = f['--now'] ? instantOf(f['--now']) : null;
  const nowMs = parsedNow ? parsedNow.s * 1000 + Number(parsedNow.f.slice(0, 3).padEnd(3, '0')) : null;
  if (f['--now'] && (!parsedNow || !f['--usage-file'] || (!offlineSizingOnly && instant(nowMs) !== nowMs))) {
    throw Error('invalid offline --now');
  }
  if (!['15', '30'].includes(f['--slices'])) {
    throw Error('Observe Swarm accepts only 15 or 30 slices. For fewer than 15, use regular Observe or Council.');
  }
  if (Object.hasOwn(f, '--wave-size') && f['--wave-size'] !== String(WAVE_SIZE)) {
    throw Error('--wave-size must be 15 for Observe Swarm.');
  }
  const tokens = Number(f['--tokens']);
  if (!/^\d+$/.test(f['--tokens']) || !Number.isSafeInteger(tokens)) throw Error('invalid --tokens');
  if (Object.hasOwn(f, '--mission') && !MISSION_ID.test(f['--mission'])) {
    throw Error('invalid --mission');
  }
  let fleetStartedAt;
  if (Object.hasOwn(f, '--fleet-started-at')) {
    const raw = /^\d+$/.test(f['--fleet-started-at']) ? Number(f['--fleet-started-at']) : f['--fleet-started-at'];
    fleetStartedAt = instant(raw);
    if (Number.isNaN(fleetStartedAt)) throw Error('invalid --fleet-started-at');
  }
  return { f, slices: Number(f['--slices']), tokens, nowMs, fleetStartedAt, offlineSizingOnly };
}

const held = reason => ({ action: 'held', grantsAuthority: false, reason });
const boardProtocol = {
  scouts: 'Share leads, questions, replies and source-checked findings or corrections on one private board.',
  freeze: 'Settle scouts and freeze before synthesis. Verify packet digest and check claims at source.',
  disprovers: 'Give each only the frozen packet and draft. No board, peer output or joint discussion.',
};

// Bounded regular-file JSON reader refusing symlinks, oversized inputs, bad UTF-8 and duplicate keys.
function readJsonFile(path, label) {
  let fd = null;
  let keys = 0;
  let size = 0;
  try {
    fd = fs.openSync(path, fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw Error(`${label} must be a regular file`);
    const buf = Buffer.alloc(MAX_JSON_BYTES + 1);
    for (let n = 1; n > 0 && size < buf.length; size += n) {
      n = fs.readSync(fd, buf, size, buf.length - size, null);
    }
    if (size > MAX_JSON_BYTES) throw Error(`${label} larger than ${MAX_JSON_BYTES} bytes`);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, size));
    const value = JSON.parse(text, (_, v) => { keys += record(v) ? Object.keys(v).length : 0; return v; });
    const written = (text.match(/"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?/g) ?? []).filter((token) => token.endsWith(':'));
    if (written.length !== keys) throw Error(`${label} has duplicate JSON key`);
    return value;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function loadSpreadPolicy(path) {
  if (path === undefined) return { waveSize: WAVE_SIZE };
  const parsed = readJsonFile(path, 'spread policy');
  if (!record(parsed)) throw Error('invalid --spread-policy');
  if (Object.hasOwn(parsed, 'waveSize') && parsed.waveSize !== WAVE_SIZE) {
    throw Error('--wave-size must be 15 for Observe Swarm.');
  }
  const policy = { ...parsed, waveSize: WAVE_SIZE };
  validateReadOnlyRequest({
    role: 'axstack-scout',
    isolation: 'shared',
    remoteWriters: false,
    purpose: 'research',
    peerReview: false,
    workers: [{ id: 'policy-check', role: 'axstack-scout', lab: 'claude' }],
    policy,
  });
  return policy;
}

function loadHostEvidence(f) {
  const policy = loadSpreadPolicy(f['--spread-policy']);
  const missingFlags = REQUIRED_SNAPSHOTS.filter(([flag]) => !Object.hasOwn(f, flag)).map(([flag]) => flag);
  if (missingFlags.length) {
    return { hold: held(`missing required host planning evidence: ${missingFlags.join(', ')}`) };
  }
  if (!f['--mission']) throw Error('missing --mission');
  const snapshots = {};
  for (const [flag, label] of REQUIRED_SNAPSHOTS) {
    try {
      snapshots[flag] = readJsonFile(f[flag], label);
    } catch {
      return { hold: held(`${label} unavailable or invalid`) };
    }
  }
  return {
    policy,
    mission: f['--mission'],
    fleetReport: snapshots['--fleet-report'],
    quotaStatus: snapshots['--quota-file'],
    activeRuns: snapshots['--active-file'],
  };
}

// Smooth weighted round robin carries remainders across waves.
function schedule(entries, slices) {
  const total = entries.reduce((sum, e) => sum + e.weight, 0);
  const waves = [];
  const scouts = [];
  for (let i = 0; i < slices; i++) {
    if (i % WAVE_SIZE === 0) waves.push({ wave: waves.length + 1, slices: [] });
    for (const e of entries) e.credit += e.weight;
    const next = entries.reduce((a, b) => a.credit >= b.credit ? a : b);
    next.credit -= total;
    const slice = 's' + (i + 1);
    waves.at(-1).slices.push(slice);
    scouts.push({ ...next.seat, slice, wave: waves.length, boardAccess: 'read-post' });
  }
  return { waves, scouts };
}

// Bound each wave pool by the stricter of dispatch capacity and caller policy before quota snapshot and active runs.
function boundPoolCeilings(policy, labs, dispatchPools, dispatchHolds) {
  const callerCeilings = own(policy, 'poolCeilings');
  const poolCeilings = { ...(callerCeilings ?? {}) };
  for (const lab of labs) {
    const callerCap = own(callerCeilings, lab);
    const cap = own(dispatchHolds, lab) !== undefined
      ? 0
      : poolConcurrencyCeiling(own(dispatchPools, lab), callerCap);
    if (cap === 0) return { hold: held(`${lab} pool has no dispatch concurrency capacity`) };
    poolCeilings[lab] = cap;
  }
  return { policy: { ...policy, poolCeilings } };
}

function spreadWaves({ waves, scouts }, evidence, { fleetStartedAt, nowMs, dispatchPools, dispatchHolds }) {
  const spreadNow = nowMs ?? Date.now();
  const plannedWaves = [];
  const plannedScouts = [];
  for (const w of waves) {
    const waveScouts = scouts
      .filter((s) => s.wave === w.wave)
      .map((s) => ({ ...s, clientRequestId: `${evidence.mission}-w${w.wave}-${s.slice}` }));
    const waveLabs = [...new Set(waveScouts.map((s) => s.lab))];
    const bounded = boundPoolCeilings(evidence.policy, waveLabs, dispatchPools, dispatchHolds);
    if (bounded.hold) return bounded;
    const spread = planReadOnlySpread({
      request: {
        role: 'axstack-scout',
        isolation: 'shared',
        remoteWriters: false,
        purpose: 'research',
        peerReview: false,
        workers: waveScouts.map((s) => ({ id: s.clientRequestId, role: 'axstack-scout', lab: s.lab })),
        policy: bounded.policy,
      },
      fleetReport: evidence.fleetReport,
      quotaStatus: evidence.quotaStatus,
      activeRuns: evidence.activeRuns,
      ...(fleetStartedAt !== undefined ? { fleetStartedAt } : {}),
    }, spreadNow);
    if (spread.action !== 'pick') return { hold: held(spread.reason ?? 'host spread held') };

    const byId = new Map(spread.assignments.map((a) => [a.id, a]));
    const assignedSlices = [];
    const deferredSlices = [];
    for (const s of waveScouts) {
      const assigned = byId.get(s.clientRequestId);
      const delegateArgs = { ...s.delegateArgs, clientRequestId: s.clientRequestId };
      if (assigned) {
        assignedSlices.push(s.slice);
        plannedScouts.push({
          ...s,
          delegateArgs,
          status: 'assigned',
          host: assigned.host,
          projectedLoad: assigned.projectedLoad,
          utilization: assigned.utilization,
          usableMemGib: assigned.usableMemGib,
        });
      } else {
        deferredSlices.push(s.slice);
        plannedScouts.push({ ...s, delegateArgs, status: 'queued', host: null });
      }
    }
    plannedWaves.push({
      wave: w.wave,
      slices: w.slices,
      immediateCount: spread.immediateCount,
      deferredCount: spread.deferredCount,
      subBatched: spread.subBatched,
      poolHeadroom: spread.poolHeadroom,
      assignedSlices,
      deferredSlices,
    });
  }
  return { waves: plannedWaves, scouts: plannedScouts };
}

export async function plan(argv) {
  const { f, slices, tokens, nowMs, fleetStartedAt, offlineSizingOnly } = parse(argv);
  const hostEvidence = offlineSizingOnly ? null : loadHostEvidence(f);
  if (hostEvidence?.hold) return hostEvidence.hold;

  const { g: { pools, holds, warnings }, loaded, catalogs } = await readInputs(f);
  if (warnings?.length) {
    if (warnings.some(w => /quota cache invalid/i.test(w))) return held('quota cache invalid');
    if (warnings.some(w => /symlink/i.test(w))) return held('quota cache symlink refused');
    return held('quota cache unavailable');
  }
  function bind(key, effort, scope) {
    const c = bindPinned({ key, effort, scope, pools, settings: loaded?.settings, catalogs });
    if (c.action !== 'pick') return { reason: key + ': ' + c.reason };
    if (BLOCKED.has(c.pool.state) || !measuredPool(c.pool)) return { reason: key + ': pool ' + c.pool.state };
    const { lab, model, target } = c;
    return { lab, model, effort, delegateArgs: { role: 'research', isolation: 'shared', target } };
  }

  const trio = ['sonnet', 'sol', 'neon'].map(key => bind(key, 'high', 'swarm:synthesize'));
  const gap = trio.find(s => s.reason);
  if (gap) return held(gap.reason);
  const [first] = rank([pools.claude, pools.openai]);
  const frozen = { boardAccess: 'frozen-read-only' };
  const synthesizer = { ...trio.find(s => s.lab === first.lab), ...frozen };
  const disprovers = trio.filter(s => s.lab !== first.lab).map(s => ({ ...s, ...frozen, blindToPeerDisprover: true }));

  const entries = [];
  const excluded = [];
  for (const [key, weight] of [['haiku', 3], ['terra', 2], ['helium', 1]]) {
    if (key === 'haiku' && tokens > MAINTENANCE_TOKENS / 2) excluded.push('haiku: tool headroom');
    else if (key === 'helium' && pools.google.state === 'behind') excluded.push('helium: reserve Google for Neon');
    else {
      const seat = bind(key, 'medium', 'swarm:scout');
      if (seat.reason) excluded.push(seat.reason);
      else entries.push({ seat, weight, credit: 0 });
    }
  }
  if (!entries.length) return held('no usable scouts: ' + excluded.join(', '));
  const scheduled = schedule(entries, slices);
  if (offlineSizingOnly) {
    return {
      action: 'pick',
      grantsAuthority: false,
      slices,
      waveSize: WAVE_SIZE,
      ...scheduled,
      boardProtocol,
      synthesizer,
      disprovers,
      excluded,
    };
  }
  const distributed = spreadWaves(scheduled, hostEvidence, {
    fleetStartedAt,
    nowMs,
    dispatchPools: pools,
    dispatchHolds: holds,
  });
  if (distributed.hold) return distributed.hold;
  return {
    action: 'pick',
    admitted: false,
    grantsAuthority: false,
    remoteWriters: false,
    mission: hostEvidence.mission,
    slices,
    waveSize: WAVE_SIZE,
    ...distributed,
    boardProtocol,
    synthesizer,
    disprovers,
    excluded,
  };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--help') console.log(help);
  else {
    try {
      const result = await plan(argv);
      console.log(JSON.stringify(result, null, argv.includes('--json') ? 0 : 2));
      process.exitCode = result.action === 'pick' ? 0 : 2;
    } catch (error) {
      console.error(JSON.stringify({ grantsAuthority: false, reason: error instanceof SyntaxError ? 'invalid JSON' : error.message }));
      process.exitCode = 1;
    }
  }
}
