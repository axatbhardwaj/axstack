import assert from 'node:assert/strict';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.mjs';
import { ROLES } from './quota-pick.mjs';

const MAX_BYTES = 1024 * 1024;
const USAGE = 'Usage: node launch-routing.mjs --input FILE [--input FILE]... [--json]';
const HELP = `${USAGE}
Report launch counts as text or, with --json, as JSON. Example input file:
{"format":"axstack-launch-routing/1","coordinators":[{
  "id":"c1","read":{"from":0,"to":10,"cut":[]},
  "dispatches":[{"position":1,"order":0,"at":"2026-01-01T00:00:00.000Z",
    "role":"axstack-author","result":"pick",
    "picks":[{"provider":"codex","model":"gpt-6.3-astra","effort":"high"}]}],
  "launches":[{"position":2,"at":"2026-01-01T00:01:00.000Z","child":"w1",
    "outcome":"started","role":"axstack-author","stated":null,
    "requested":{"provider":"codex","model":"gpt-6.3-astra","effort":"high"},"returned":null}]
}]}
Use regular UTF-8 JSON files up to 1 MiB each. Include every field shown and no others.
Coordinator id and child match ^[a-z0-9-]{1,40}$. Coordinator ids must be unique across files.
Give distinct children unique ids across all files. The same id always counts as one child.
Use UTC times with milliseconds as shown. Positions and order are nonnegative integers.
Keep positions within from through to inclusive. Each dispatch position/order pair is unique per coordinator.
List every launch and dispatcher run from "from" through "to". List a race plan once per role it names.
Omit runs refused for a nonexistent role, saved evidence checks (--evidence) and classification (--classify).
Launch positions must be unique within a coordinator and cannot overlap a dispatcher run or read.cut.
This includes failed launches. The collector judges each launch's role.
Collectors must list in read.cut the position of every shell command they could not read in full.
Dispatch role is null or ${ROLES.join('|')}.
result is pick|held|error|cut. Use "cut" when the dispatcher result was not fully visible.
For pick, include at least one entry in picks, one per seat, with nonblank strings. Otherwise use [].
Launch role also allows lane-vote|other. child may be null. outcome is started|failed|unclear.
stated is null or brief|role-rule|review-rule|own-choice. returned is null or shaped like requested.
Use stated only when the record says where the model came from. A purpose alone means null.
Both settings objects use the pick fields, each a nonblank string or null. Returned values fill gaps.
For both picks and launches, provider is the T3 provider instance ID (providerInstanceId).

Count each child once at its first position. Exclude failed launches and report them separately.
The latest call includes every run for that role at the last shell position before the launch.
Followed    Settings match a pick of the latest call. Any number of launches can match one pick.
Overridden  The latest call returned only picks, history is complete and no pick ever matched.
            Compare lab by provider. Report only the first difference (lab, model, effort).
Bypassed    The record is complete, the source is stated and no earlier run exists for the role.
Unknown     The record cannot establish a route. Reasons include
  records conflict (including own-choice on a match), launch not confirmed, settings missing,
  role unclear, outside the dispatcher's roles, record incomplete, latest call held,
  dispatcher run failed, matches an earlier pick only,
  differs from every visible pick, earlier record incomplete,
  complete record, no dispatcher run found for that role.
Times never change labels. The over 30 minutes count includes future or inconsistent call times.
Shared picks are minimum counts across identical picks in the same call.
Reads only the named input files, writes nothing and prints no input values.
Exit 0 for a report or help, 1 for invalid usage or input.`;
const NOTE = 'This is a chosen sample describing these coordinators only. Departures are a minimum count. ' +
  'Unknown is not evidence of a bypass.';
const AGE = 'Compared with a call over 30 minutes old';
const OUTSIDE = "outside the dispatcher's roles";
const OLDER = 'differs from every visible pick, earlier record incomplete';
const NO_RUN = 'complete record, no dispatcher run found for that role';
const FIELDS = ['provider', 'model', 'effort'];

class Invalid extends Error {}

function requireField(ok, field) {
  if (!ok) throw new Invalid(field || 'file');
}

function readFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    requireField(stat.isFile() && stat.size <= MAX_BYTES, 'file');
    const bytes = Buffer.alloc(stat.size);
    for (let offset = 0; offset < bytes.length;) {
      const n = readSync(fd, bytes, offset, bytes.length - offset);
      requireField(n > 0, 'file');
      offset += n;
    }
    requireField(fstatSync(fd).size === bytes.length, 'file');
    const text = decodeUtf8(bytes);
    requireField(text !== null, 'file');
    return JSON.parse(text);
  } finally {
    closeSync(fd);
  }
}

const oneOf = (...values) => (v) => values.includes(v);
const id = (v) => typeof v === 'string' && /^[a-z0-9-]{1,40}$/.test(v);
const number = (v) => Number.isSafeInteger(v) && v >= 0;
const string = (v) => typeof v === 'string' && v.trim().length > 0;
const optional = (v) => v === null || string(v);
const at = (v) => string(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const pick = { provider: string, model: string, effort: string };
const settings = { provider: optional, model: optional, effort: optional };

const schema = {
  format: oneOf('axstack-launch-routing/1'),
  coordinators: [{
    id, read: { from: number, to: number, cut: [number] },
    dispatches: [{
      position: number, order: number, at, role: oneOf(...ROLES, null),
      result: oneOf('pick', 'held', 'error', 'cut'), picks: [pick],
    }],
    launches: [{
      position: number, at, child: (v) => v === null || id(v),
      outcome: oneOf('started', 'failed', 'unclear'), role: oneOf(...ROLES, 'lane-vote', 'other', null),
      requested: settings, returned: (v, path) => v === null || validate(v, settings, path),
      stated: oneOf(null, 'brief', 'role-rule', 'review-rule', 'own-choice'),
    }],
  }],
};

// Only schema keys can reach diagnostics, even for an unexpected property.
function validate(value, shape, path = '') {
  if (typeof shape === 'function') {
    requireField(shape(value, path), path);
  } else if (Array.isArray(shape)) {
    requireField(Array.isArray(value), path);
    for (const item of value) validate(item, shape[0], path + '[]');
  } else {
    requireField(value && typeof value === 'object' && !Array.isArray(value), path);
    requireField(Object.keys(value).every((key) => Object.hasOwn(shape, key)), path);
    for (const [key, field] of Object.entries(shape)) {
      validate(value[key], field, path ? path + '.' + key : key);
    }
  }
  return true;
}

function load(path, coordinators) {
  const data = readFile(path);
  validate(data, schema);
  for (const c of data.coordinators) {
    requireField(!coordinators.has(c.id), 'coordinators[].id');
    const { from, to, cut } = c.read;
    const inside = (p) => p >= from && p <= to;
    requireField(from <= to, 'coordinators[].read.to');
    requireField(cut.every(inside), 'coordinators[].read.cut[]');
    const seen = new Set();
    const positions = new Set(cut);
    for (const run of c.dispatches) {
      requireField(inside(run.position), 'coordinators[].dispatches[].position');
      positions.add(run.position);
      const key = run.position + '/' + run.order;
      requireField(!seen.has(key), 'coordinators[].dispatches[].order');
      seen.add(key);
      requireField((run.result === 'pick') === (run.picks.length > 0), 'coordinators[].dispatches[].picks');
    }
    for (const { position } of c.launches) {
      requireField(inside(position) && !positions.has(position), 'coordinators[].launches[].position');
      positions.add(position);
    }
    coordinators.set(c.id, c);
  }
}

function fill(record, key, value) {
  if (value == null) return;
  if (record[key] != null && record[key] !== value) record.conflict = true;
  record[key] = value;
}

// Reconcile retries first. A child seen under two coordinators contributes one conflict.
function distinct(coordinators) {
  const children = new Map();
  let failed = 0, repeats = 0;
  for (const coordinator of coordinators) {
    for (const row of coordinator.launches.toSorted((a, b) => a.position - b.position)) {
      if (row.outcome === 'failed') { failed++; continue; }
      const key = row.child ?? row;
      if (children.has(key)) repeats++;
      const launch = children.get(key) ?? { ...row, coordinator };
      if (launch.coordinator !== coordinator) launch.conflict = true;
      if (row.outcome === 'started') launch.outcome = 'started';
      fill(launch, 'role', row.role);
      fill(launch, 'stated', row.stated);
      for (const field of FIELDS) {
        fill(launch, field, row.requested[field]);
        fill(launch, field, row.returned?.[field]);
      }
      children.set(key, launch);
    }
  }
  return { records: [...children.values()], failed, repeats };
}

const unknown = (reason) => ({ label: 'unknown', reason });

function classify(launch) {
  const { coordinator, role, position, stated } = launch;
  if (launch.conflict) return unknown('records conflict');
  if (launch.outcome !== 'started' || !launch.child) return unknown('launch not confirmed');
  if (FIELDS.some((key) => !launch[key])) return unknown('settings missing');
  if (!role) return unknown('role unclear');
  if (!ROLES.includes(role)) return unknown(OUTSIDE);

  const prior = coordinator.dispatches.filter((r) => r.position < position);
  const runs = prior.filter((r) => r.role === role);
  const latest = runs.reduce((last, r) => Math.max(last, r.position), -1);
  // Only the most recent hidden position matters relative to the latest call.
  let hidden = coordinator.read.from - 1;
  for (const p of coordinator.read.cut) if (p < position) hidden = Math.max(hidden, p);
  for (const r of prior) {
    if (!r.role || (r.role === role && r.result === 'cut')) hidden = Math.max(hidden, r.position);
  }
  if (hidden > latest) return unknown('record incomplete');
  if (!runs.length) return stated ? { label: 'bypassed' } : unknown(NO_RUN);

  const call = runs.filter((r) => r.position === latest);
  const picks = call.flatMap((r) => r.picks);
  const matches = (p) => FIELDS.every((field) => p[field] === launch[field]);
  const copies = picks.filter(matches).length;
  if (copies) {
    if (stated === 'own-choice') return unknown('records conflict');
    return {
      label: 'followed', call, copies: hidden === latest ? null : copies,
    };
  }
  if (hidden === latest) return unknown('record incomplete');
  if (call.some((r) => r.result === 'held')) return unknown('latest call held');
  if (call.some((r) => r.result === 'error')) return unknown('dispatcher run failed');
  if (runs.some((r) => r.position < latest && r.picks.some(matches))) return unknown('matches an earlier pick only');
  if (hidden >= 0) return unknown(OLDER);

  const provider = picks.filter((p) => p.provider === launch.provider);
  const reason = provider.some((p) => p.model === launch.model) ? 'effort' : provider.length ? 'model' : 'lab';
  return { label: 'overridden', reason, call };
}

export function labelLaunches(coordinator) {
  return distinct([coordinator]).records.map((launch) => {
    const { label, reason = null } = classify(launch);
    return { position: launch.position, label, reason };
  });
}

function sharedPicks(followed) {
  const groups = Map.groupBy(followed, ({ launch: l, position }) =>
    JSON.stringify([l.coordinator.id, l.role, position, l.provider, l.model, l.effort]));
  let beyond = 0, most = 0, within = 0;
  for (const group of groups.values()) {
    const { copies } = group[0];
    // Unseen picks could account for every additional launch.
    if (copies === null) {
      most = Math.max(most, 1);
      within = Math.max(within, 1);
      continue;
    }
    const times = group.map(({ launch }) => Date.parse(launch.at)).sort((a, b) => a - b);
    beyond += Math.max(0, times.length - copies);
    most = Math.max(most, Math.ceil(times.length / copies));
    for (let i = 0, j = 0; j < times.length; j++) {
      while (times[j] - times[i] > 10 * 60000) i++;
      within = Math.max(within, Math.ceil((j - i + 1) / copies));
    }
  }
  return {
    'Launches beyond the first per pick, at least': beyond,
    'Most launches from one pick, at least': most,
    'Most launches from one pick within 10 minutes, at least': within,
  };
}

function measure(coordinators) {
  const stated = () => ({ 'on purpose': 0, 'own choice': 0, 'none given': 0 });
  const { records, failed, repeats } = distinct(coordinators.values());
  const counts = {
    coordinators: coordinators.size, launches: records.length, followed: 0, bypassed: 0, overridden: 0, unknown: 0,
    headlines: {}, failed, repeats, [AGE]: 0,
    reasons: {
      'records conflict': 0, 'settings missing': 0, 'launch not confirmed': 0, 'role unclear': 0,
      [OUTSIDE]: 0, 'record incomplete': 0, [NO_RUN]: 0, 'latest call held': 0, 'dispatcher run failed': 0,
      'matches an earlier pick only': 0, [OLDER]: 0,
    },
    stated: { bypassed: stated(), overridden: stated() },
    differences: { lab: 0, model: 0, effort: 0 }, note: NOTE,
  };
  const matches = [];
  for (const launch of records) {
    const { label, reason, call, copies } = classify(launch);
    counts[label]++;
    if (label === 'unknown') counts.reasons[reason]++;
    if (label === 'overridden') counts.differences[reason]++;
    if (label === 'followed') matches.push({ launch, position: call[0].position, copies });
    if (call) {
      const age = Date.parse(launch.at) - Date.parse(call[0].at);
      if (age < 0 || age > 30 * 60000 || call.some((r) => r.at !== call[0].at)) counts[AGE]++;
    }
    if (label === 'bypassed' || label === 'overridden') {
      const purpose = !launch.stated ? 'none given' : launch.stated === 'own-choice' ? 'own choice' : 'on purpose';
      counts.stated[label][purpose]++;
    }
  }
  counts.shared = sharedPicks(matches);
  const { followed, bypassed, overridden, unknown, reasons } = counts;
  assert.equal(followed + bypassed + overridden + unknown, records.length);
  counts.headlines = {
    'Departures with no stated purpose': bypassed + overridden
      - counts.stated.bypassed['on purpose'] - counts.stated.overridden['on purpose'],
    'Latest call held': reasons['latest call held'],
    'Differs from every visible pick, earlier record incomplete': reasons[OLDER],
    'Complete record, no dispatcher run found for that role': reasons[NO_RUN],
    'Record incomplete': reasons['record incomplete'],
  };
  if (!records.length) counts.message = 'Nothing was measured.';
  return counts;
}

function row(values) {
  return Object.entries(values).map(([name, count]) => name + ': ' + count).join(' | ');
}

function render(data) {
  const { coordinators, launches, followed, bypassed, overridden, unknown, failed, repeats } = data;
  return [
    data.message, row(data.headlines),
    row({ coordinators, 'distinct launches': launches, followed, bypassed, overridden, unknown }),
    row({ 'failed launches': failed, 'repeats folded in': repeats, [AGE]: data[AGE] }),
    'Shared picks | ' + row(data.shared),
    'Unknown reasons | ' + row(data.reasons),
    'Bypassed, stated | ' + row(data.stated.bypassed),
    'Overridden, stated | ' + row(data.stated.overridden),
    'Differences | ' + row(data.differences), data.note,
  ].filter(Boolean).join('\n');
}

function main(args) {
  if (args.length === 1 && args[0] === '--help') return console.log(HELP);
  const files = [];
  let json = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json' && !json) json = true;
    else if (args[i] === '--input' && args[i + 1] && !args[i + 1].startsWith('--')) files.push(args[++i]);
    else throw new Invalid(USAGE);
  }
  if (!files.length) throw new Invalid(USAGE);
  const coordinators = new Map();
  for (const [i, file] of files.entries()) {
    try {
      load(file, coordinators);
    } catch (error) {
      throw new Invalid('--input ' + (i + 1) + ': ' + (error instanceof Invalid ? error.message : 'file'));
    }
  }
  const data = measure(coordinators);
  console.log(json ? JSON.stringify(data) : render(data));
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Invalid ? error.message : 'Unable to measure launches.');
    process.exitCode = 1;
  }
}
