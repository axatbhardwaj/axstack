// Private per-driver measurements. Use the same healthy seats and clock as the displayed pool.
import { createHash } from 'node:crypto';

const HOUR = 3600000;
const GAP = 5 * 60000;
const LIMIT = 80;
const MAX_MEMBERS = 32; // Hub inventory limit.
const canonical = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;

// Reject one damaged series as a unit. Never discard the surrounding cache or salvage a misleading slope.
export function validSeries(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3) return false;
  const { set, resets, samples } = value;
  if (typeof set !== 'string' || !/^[a-f0-9]{64}$/.test(set)
    || !Array.isArray(resets) || !resets.length || resets.length > MAX_MEMBERS || !resets.every(canonical)
    || !Array.isArray(samples) || !samples.length || samples.length > LIMIT) return false;
  for (const [i, pair] of samples.entries()) {
    if (!Array.isArray(pair) || pair.length !== 2 || !canonical(pair[0])
      || !Number.isFinite(pair[1]) || pair[1] <= 1 || pair[1] > 100) return false;
    if (!i) continue;
    const gap = Date.parse(pair[0]) - Date.parse(samples[i - 1][0]);
    // Small rises can accumulate during compaction. Check the two-point limit only at ingestion.
    if (gap <= 0 || (gap < GAP && i < samples.length - 1)) return false;
  }
  const last = Date.parse(samples.at(-1)[0]);
  return last - Date.parse(samples[0][0]) <= 6 * HOUR && resets.every((r) => Date.parse(r) + HOUR > last);
}

function membership(viable, keyOf) {
  const members = viable.map(({ account, paced }) => [keyOf(account), paced.weeklyResetAt]).sort();
  const set = createHash('sha256').update(members.map(([key]) => key).join('')).digest('hex');
  return { set, resets: members.map(([, reset]) => reset) };
}

function sameWindow(series, current) {
  return series.set === current.set && series.resets.length === current.resets.length
    && series.resets.every((reset, i) => Math.abs(Date.parse(reset) - Date.parse(current.resets[i])) <= HOUR);
}

export function advanceSeries(previous, basis, keyOf, now) {
  const { viable, degraded, remaining, oldestCheckedAt } = basis;
  if (degraded.length || !viable.length || viable.length > MAX_MEMBERS || viable.some(({ paced }) => !paced.timed)) return previous;
  const time = Date.parse(oldestCheckedAt);
  const last = previous?.samples.at(-1);
  const lastTime = Date.parse(last?.[0]);
  const bogus = lastTime > now + GAP;
  if (!bogus && time <= lastTime) return previous;

  const current = membership(viable, keyOf);
  const sample = [oldestCheckedAt, remaining];
  if (!previous || bogus || !sameWindow(previous, current) || remaining > last[1] + 2) {
    return { ...current, samples: [sample] };
  }
  const samples = previous.samples.filter(([at]) => time - Date.parse(at) <= 6 * HOUR);
  // Preserve the start of each interval and a moving endpoint between intervals.
  if (samples.length > 1 && lastTime - Date.parse(samples.at(-2)[0]) < GAP) samples.pop();
  samples.push(sample);
  return { ...previous, samples: samples.slice(-LIMIT) };
}

export function seriesFields(pool, basis, { series, keyOf }) {
  const { viable, healthy, oldestCheckedAt } = basis;
  const contributors = viable.length ? viable : healthy;
  const timed = contributors.length > 0 && contributors.every(({ paced }) => paced.timed);
  const resets = timed ? contributors.map(({ paced }) => Date.parse(paced.weeklyResetAt)) : [];
  const earliest = Math.min(...resets);
  const common = timed && Math.max(...resets) - earliest <= HOUR;
  const fields = {
    pressureEstimated: pool.quotaPressure === null ? null : !timed,
    weeklyResetAt: common ? new Date(earliest).toISOString() : null,
    burnRatePerHour: null,
    projectedExhaustionAt: null,
    runsOutBeforeReset: null,
  };
  const entry = series?.[basis.driver];
  if (!entry || !timed || !viable.length || pool.hold || pool.degraded || entry.samples.length < 3) return fields;
  const [start, first] = entry.samples[0];
  const [end, last] = entry.samples.at(-1);
  const elapsed = Date.parse(end) - Date.parse(start);
  if (elapsed < 2 * HOUR || end !== oldestCheckedAt || Math.abs(last - pool.remaining) > 1e-6
    || !sameWindow(entry, membership(viable, keyOf))) return fields;

  const spent = Math.max(0, first - last);
  fields.burnRatePerHour = spent / (elapsed / HOUR);
  // Dividing by a rounded hourly rate can turn an exact tie into an early warning.
  const duration = spent ? last * elapsed / spent : Infinity;
  const exhaustion = new Date(Date.parse(end) + duration);
  if (Number.isFinite(exhaustion.getTime())) fields.projectedExhaustionAt = exhaustion.toISOString();
  fields.runsOutBeforeReset = duration < earliest - Date.parse(end) ? true : common ? false : null;
  return fields;
}

export const outlookHelp = `Quota outlook (quota.mjs status --json):
  weeklyResetAt is the earliest reset if all agree within 1h. pressureEstimated marks untimed pressure.
  burnRatePerHour (points/hour) needs 3 complete readings spanning at least 2h within 6h, the newest
  fresh (90s hub, 390s Google). Membership changes, reset shifts over 1h or rises over 2 points restart it.
  Keep up to 80 samples, 5 minutes apart except the newest. projectedExhaustionAt needs positive burn.
  runsOutBeforeReset is true before the earliest reset, false only with a common reset. Missing resets
  give no rate. Unknown does not mean fine.
  Only cache-writing calls (status without --no-cache, pick, default, rebalance --record) keep history.
  Dispatch and --no-cache never store a reading.`;
