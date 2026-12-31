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
    || !Array.isArray(resets) || !resets.length || resets.length > MAX_MEMBERS
    || !resets.every((r) => r === null || canonical(r))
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
  return last - Date.parse(samples[0][0]) <= 6 * HOUR && resets.every((r) => r === null || Date.parse(r) + HOUR > last);
}

function membership(viable, keyOf) {
  const members = viable.map(({ account, paced }) => [keyOf(account), paced])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const set = createHash('sha256').update(members.map(([key]) => key).join('')).digest('hex');
  const windows = members.map(([, paced]) => paced);
  return { set, resets: windows.map((w) => w.weeklyResetAt), windows };
}

function sameWindow(series, current, time) {
  const first = Date.parse(series.samples[0][0]);
  return series.set === current.set && series.resets.length === current.resets.length
    && series.resets.every((reset, i) => {
      const { expiredResetMs, weeklyStartMs } = current.windows[i];
      // An expired reset can still prove a crossing even if earlier probes omitted it.
      if (expiredResetMs !== null && expiredResetMs > first && expiredResetMs <= time) return false;
      // Allow for reset drift when a newly reported window could overlap a prior week.
      if (reset === null) return weeklyStartMs === null || weeklyStartMs <= first - HOUR;
      // An omitted reset cannot bridge a renewal already observed in this series.
      if (current.resets[i] === null) return Date.parse(reset) > time;
      return Math.abs(Date.parse(reset) - Date.parse(current.resets[i])) <= HOUR;
    });
}

export function advanceSeries(previous, basis, keyOf, now) {
  const { viable, degraded, remaining, oldestCheckedAt } = basis;
  if (degraded.length || !viable.length || viable.length > MAX_MEMBERS) return previous;
  const time = Date.parse(oldestCheckedAt);
  const last = previous?.samples.at(-1);
  const lastTime = Date.parse(last?.[0]);
  const bogus = lastTime > now + GAP;
  if (!bogus && time <= lastTime) return previous;

  const current = membership(viable, keyOf);
  const sample = [oldestCheckedAt, remaining];
  if (!previous || bogus || !sameWindow(previous, current, time) || remaining > last[1] + 2) {
    return { set: current.set, resets: current.resets, samples: [sample] };
  }
  const samples = previous.samples.filter(([at]) => time - Date.parse(at) <= 6 * HOUR);
  // Preserve the start of each interval and a moving endpoint between intervals.
  if (samples.length > 1 && lastTime - Date.parse(samples.at(-2)[0]) < GAP) samples.pop();
  samples.push(sample);
  const resets = previous.resets.map((reset, i) => reset ?? current.resets[i]);
  return { ...previous, resets, samples: samples.slice(-LIMIT) };
}

export function seriesFields(pool, basis, { series, keyOf }) {
  const { viable, healthy, oldestCheckedAt } = basis;
  // Even an exhausted account can replenish the pool before the viable accounts run out.
  const timed = !pool.degraded && healthy.length > 0 && healthy.every(({ paced }) => paced.timed);
  const resets = timed ? healthy.map(({ paced }) => Date.parse(paced.weeklyResetAt)) : [];
  const earliest = Math.min(...resets);
  const common = timed && Math.max(...resets) - earliest <= HOUR;
  const fields = {
    pressureEstimated: pool.quotaPressure === null ? null : viable.some(({ paced }) => !paced.timed),
    weeklyResetAt: common ? new Date(earliest).toISOString() : null,
    burnRatePerHour: null,
    projectedExhaustionAt: null,
    runsOutBeforeReset: null,
  };
  const entry = series?.[basis.driver];
  if (!entry || !viable.length || pool.hold || pool.degraded || entry.samples.length < 3) return fields;
  const [start, first] = entry.samples[0];
  const [end, last] = entry.samples.at(-1);
  const elapsed = Date.parse(end) - Date.parse(start);
  if (elapsed < 2 * HOUR || last > first + 2 || end !== oldestCheckedAt || Math.abs(last - pool.remaining) > 1e-6
    || !sameWindow(entry, membership(viable, keyOf), Date.parse(end))) return fields;

  const spent = Math.max(0, first - last);
  fields.burnRatePerHour = spent / (elapsed / HOUR);
  if (!spent) {
    fields.runsOutBeforeReset = timed ? false : null;
    return fields;
  }
  // Dividing by a rounded hourly rate can turn an exact tie into an early warning.
  const duration = last * elapsed / spent;
  const exhaustion = new Date(Date.parse(end) + duration);
  if (exhaustion.getUTCFullYear() <= 9999) fields.projectedExhaustionAt = exhaustion.toISOString();
  if (timed) fields.runsOutBeforeReset = duration < earliest - Date.parse(end) ? true : common ? false : null;
  return fields;
}

export const outlookHelp = `Quota outlook (quota.mjs status --json):
  weeklyResetAt is the earliest reset if all accounts, including exhausted ones, agree within 1h.
  Burn and pressure use viable accounts only. pressureEstimated marks an untimed viable account.
  burnRatePerHour (points/hour) needs 3 complete readings spanning at least 2h within 6h, the newest
  fresh (90s hub, 390s Google). Keep up to 80 samples, 5 minutes apart except the newest. Start over
  on membership changes, a crossed reset, drift over 1h from a first known reset or a rise over 2 points
  in one step. A net rise over 2 points leaves burn unknown. projectedExhaustionAt needs positive burn.
  A newly known window must start at least 1h before the first sample to keep earlier readings.
  Whole percentages can hide slow use as zero, and drifting resets on idle accounts can restart the series.
  Status text shows burn to 3 significant digits and run-out as none for measured zero. JSON keeps full precision.
  A failed inventory, a degraded account or any missing or expired reset leaves weeklyResetAt and
  runsOutBeforeReset unknown. Missing reset times alone do not hide a measured rate.
  With every reset known, measured zero burn gives false. Positive burn gives true before the earliest
  reset, otherwise false for a common reset and unknown for separate resets. Unknown does not mean fine.
  Only cache-writing calls (status without --no-cache, pick, default, rebalance --record) keep history.
  Dispatch and --no-cache never store a reading.`;
