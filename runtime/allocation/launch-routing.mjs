import assert from 'node:assert/strict';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.mjs';
import { ROLES } from './quota-pick.mjs';

const MAX_BYTES = 1024 * 1024;
const USAGE =
  'Run node launch-routing.mjs --input PATH [--input PATH]… [--json]';
const HELP = `${USAGE}
Text by default. Use regular UTF-8 JSON files up to 1 MiB, no links.
Use exactly these fields. Replace private IDs with local aliases.
{"format":"axstack-launch-routing/1","coordinators":[{
  "id":"a","read":{"from":0,"to":2,"cut":[]},
  "dispatches":[{"position":1,"order":0,"at":"2026-01-01T00:00:00.000Z",
    "role":"axstack-author","result":"pick","picks":[
      {"provider":"p","model":"m","effort":"high"}]}],
  "launches":[{"position":2,"at":"2026-01-01T00:01:00.000Z",
    "child":"b","role":"axstack-author","outcome":"started",
    "requested":{"provider":"p","model":"m","effort":"high"},
    "returned":null,"stated":null}]}]}
Across files, give each thread a unique id and each worker a stable,
distinct child. Both match ^[a-z0-9-]{1,40}$. Use null for unseen child.
Use UTC with milliseconds as above and nonnegative safe integers for
positions, bounds and order. Start at 0 for a full history.
List every attempt and run from read.from through read.to inclusive.
In read.cut list positions of shell commands you saw only in part.
Within each thread, number runs at one position with distinct orders.
Each launch needs its own position apart from runs and read.cut.
List one run per role in a race. Skip nonexistent role refusals,
saved checks (--evidence) and classification (--classify).
For dispatches use role null if unseen, otherwise one of
${ROLES.join(', ')}.
Set result to pick, held (wait), error or cut (incomplete reply).
List all seats in picks for pick (one or more), otherwise use [].
Each pick needs nonblank strings. provider is T3's providerInstanceId.
Infer the launch role from the job. Use the same roles or null,
plus lane-vote for risk assessment and other for remaining jobs.
Set outcome to started, failed or unclear. Use pick fields for requested
and returned, with null for missing values or the whole missing reply.
Set stated to brief, role-rule, review-rule or own-choice only for an
explicit model source. A task goal alone leaves stated null.
Count failed attempts separately. Merge retries at the first remaining
position per child. Replies can fill blanks. Conflicts stay unknown.
Compare confirmed workers with all runs in the last prior command
for their role. Missing details or a possible later run block a match.
followed    All settings match a pick there, even with earlier gaps.
overridden  Only picks there, complete history and no match anywhere.
            Count the first change in lab (provider), model or effort.
bypassed    Full history, no run for the role and an explicit source.
unknown     Evidence falls short, including own-choice on a match.
The summary counts overrides and bypasses with own-choice or null
separately from uncertain routes. Reuse counts give minimums because
identical or hidden picks could account for different launches.
Flag comparisons over 30 minutes old or with inconsistent times,
including future runs. Time never determines the route.
Only supplied files are analyzed. No writes and no raw values shown.
Exit 0 for help or results and 1 for argument or data errors.`;
const CAVEAT =
  'These counts cover only the selected threads. ' +
  'The total for overrides and bypasses without stated instructions ' +
  'is a minimum count. Unknown does not establish a bypass.';
const TIMING = 'Old or inconsistent timestamps';
const OUTSIDE = 'no dispatcher role for this work';
const OLDER = 'no visible match and gaps in prior history';
const NO_RUN = 'no run for this role and no model source';

const FIELDS = ['provider', 'model', 'effort'];

class Invalid extends Error {}

function requireField(ok, field) {
  if (!ok) throw new Invalid(field || 'document');
}

function readFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    requireField(stat.isFile() && stat.size <= MAX_BYTES, 'document');
    const bytes = Buffer.alloc(stat.size);
    for (let offset = 0; offset < bytes.length;) {
      const n = readSync(fd, bytes, offset, bytes.length - offset);
      requireField(n > 0, 'document');
      offset += n;
    }
    requireField(fstatSync(fd).size === bytes.length, 'document');
    const text = decodeUtf8(bytes);
    requireField(text !== null, 'document');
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
  if (launch.conflict) return unknown('contradictory evidence');
  if (launch.outcome !== 'started' || !launch.child) {
    return unknown('unverified start');
  }
  if (FIELDS.some((key) => !launch[key])) {
    return unknown('incomplete model settings');
  }
  if (!role) return unknown('unidentified role');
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
  if (hidden > latest) return unknown('latest decision uncertain');
  if (!runs.length) return stated ? { label: 'bypassed' } : unknown(NO_RUN);

  const call = runs.filter((r) => r.position === latest);
  const picks = call.flatMap((r) => r.picks);
  const matches = (p) => FIELDS.every((field) => p[field] === launch[field]);
  const copies = picks.filter(matches).length;
  if (copies) {
    if (stated === 'own-choice') {
      return unknown('contradictory evidence');
    }
    return {
      label: 'followed', call,
      copies: hidden === latest ? null : copies,
    };
  }
  if (hidden === latest) return unknown('latest decision uncertain');
  if (call.some((r) => r.result === 'held')) {
    return unknown('dispatcher advised waiting');
  }
  if (call.some((r) => r.result === 'error')) {
    return unknown('dispatcher failed');
  }
  if (runs.some((r) => r.position < latest && r.picks.some(matches))) {
    return unknown('only an older pick matches');
  }
  if (hidden >= 0) return unknown(OLDER);

  const provider = picks.filter((p) => p.provider === launch.provider);
  const reason = provider.some((p) => p.model === launch.model)
    ? 'different effort'
    : provider.length ? 'different model' : 'different lab';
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
    'additional launches after first use': beyond,
    'peak launches per pick': most,
    'peak per pick in ten minutes': within,
  };
}

function measure(coordinators) {
  const bySource = () => ({
    'by instruction': 0, 'by thread': 0, 'source absent': 0,
  });
  const { records, failed, repeats } = distinct(coordinators.values());
  const counts = {
    threadCount: coordinators.size, launchCount: records.length,
    followed: 0, bypassed: 0, overridden: 0, unknown: 0,
    summary: {},
    failedAttempts: failed, duplicates: repeats, [TIMING]: 0,
    unknownCauses: {
      'contradictory evidence': 0, 'incomplete model settings': 0,
      'unverified start': 0, 'unidentified role': 0,
      [OUTSIDE]: 0, 'latest decision uncertain': 0, [NO_RUN]: 0,
      'dispatcher advised waiting': 0, 'dispatcher failed': 0,
      'only an older pick matches': 0, [OLDER]: 0,
    },
    sources: { bypassed: bySource(), overridden: bySource() },
    changes: {
      'different lab': 0, 'different model': 0, 'different effort': 0,
    },
    caveat: CAVEAT,
  };
  const matches = [];
  for (const launch of records) {
    const { label, reason, call, copies } = classify(launch);
    counts[label]++;
    if (label === 'unknown') counts.unknownCauses[reason]++;
    if (label === 'overridden') counts.changes[reason]++;
    if (label === 'followed') matches.push({ launch, position: call[0].position, copies });
    if (call) {
      const age = Date.parse(launch.at) - Date.parse(call[0].at);
      if (age < 0 || age > 30 * 60000 ||
          call.some((r) => r.at !== call[0].at)) {
        counts[TIMING]++;
      }
    }
    if (label === 'bypassed' || label === 'overridden') {
      const source = !launch.stated ? 'source absent'
        : launch.stated === 'own-choice'
          ? 'by thread' : 'by instruction';
      counts.sources[label][source]++;
    }
  }
  counts.reuseMinimums = sharedPicks(matches);
  const {
    followed, bypassed, overridden, unknown, unknownCauses,
  } = counts;
  assert.equal(followed + bypassed + overridden + unknown, records.length);
  counts.summary = {
    'Overrides and bypasses without stated instructions':
      bypassed + overridden - counts.sources.bypassed['by instruction']
      - counts.sources.overridden['by instruction'],
    'Dispatcher asked to wait':
      unknownCauses['dispatcher advised waiting'],
    'No visible match with earlier gaps': unknownCauses[OLDER],
    'No run or source': unknownCauses[NO_RUN],
    'Gap may hide the latest decision':
      unknownCauses['latest decision uncertain'],
  };
  if (!records.length) counts.emptySample = 'No launches to count.';
  return counts;
}

function row(values) {
  return Object.entries(values).map(([name, count]) => name + ': ' + count).join(' | ');
}

function render(data) {
  const {
    threadCount, launchCount, followed, bypassed, overridden, unknown,
    failedAttempts, duplicates,
  } = data;
  return [
    data.emptySample, row(data.summary),
    row({
      'threads counted': threadCount, 'launches counted': launchCount,
      followed, bypassed, overridden, unknown,
    }),
    row({
      'failed attempts': failedAttempts,
      'duplicate entries': duplicates,
      [TIMING]: data[TIMING],
    }),
    'Minimum pick reuse | ' + row(data.reuseMinimums),
    'Why unknown | ' + row(data.unknownCauses),
    'Model source for bypassed | ' + row(data.sources.bypassed),
    'Model source for overridden | ' + row(data.sources.overridden),
    'First change | ' + row(data.changes), data.caveat,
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
      const issue = error instanceof Invalid
        ? error.message : 'document';
      throw new Invalid('Invalid input ' + (i + 1) + ' at ' + issue);
    }
  }
  const data = measure(coordinators);
  console.log(json ? JSON.stringify(data) : render(data));
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Invalid
      ? error.message : 'Could not calculate route totals.');
    process.exitCode = 1;
  }
}
