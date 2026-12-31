import assert from 'node:assert/strict';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.mjs';
import { ROLES } from './quota-pick.mjs';

const MAX_BYTES = 1024 * 1024;
const WINDOW_MS = 30 * 60 * 1000;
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
List every launch and dispatcher run from "from" through "to". An omitted launch can make a pick look unused.
Launch positions must be unique within a coordinator. The collector judges each launch's role.
Collectors must list in read.cut the position of every shell command they could not read in full.
Dispatch role is null or ${ROLES.join('|')}.
result is pick|held|error|cut. Use "cut" when the dispatcher result was not fully visible.
For pick, include at least one entry in picks, one per seat, with nonblank strings. Otherwise use [].
Launch role also allows lane-vote|other. child may be null. outcome is started|failed|unclear.
stated is null or brief|role-rule|review-rule|own-choice. returned is null or shaped like requested.
Both use the pick fields, each a nonblank string or null. Returned settings fill missing requests.

Count each child once at its first position. Exclude failed launches and report them separately.
Use earlier picks for the same coordinator and role once each, up to 30 minutes old.
Followed    Exact provider, model and effort matches take priority over all departures.
            A newer different pick preserves a match. A newer hold or hidden run makes it uncertain.
Overridden  The latest decision was a hold or a differing pick remained.
            Compare lab by provider. Count only the first difference (lab, model, effort).
Bypassed    The record is complete, the choice is stated and no earlier run exists for the role.
Unknown     The record cannot establish a route. Reasons include
  records conflict, launch not confirmed, settings missing or role unclear
  record incomplete (missing history, hidden role, cut result or inconsistent time)
  earlier launch unclear (it may have taken a pick), dispatcher run failed
  later hold unclear, picks already used, dispatcher run too old
  complete record, no dispatcher run found for that role.
Reads only the named input files, writes nothing and prints no input values.
Exit 0 for a report or help, 1 for invalid usage or input.`;
const NOTE = 'This is a chosen sample, it describes these coordinators only, and unknown is not evidence of a bypass.';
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
    for (const run of c.dispatches) {
      requireField(inside(run.position), 'coordinators[].dispatches[].position');
      const key = run.position + '/' + run.order;
      requireField(!seen.has(key), 'coordinators[].dispatches[].order');
      seen.add(key);
      requireField((run.result === 'pick') === (run.picks.length > 0), 'coordinators[].dispatches[].picks');
      run.time = Date.parse(run.at);
    }
    const positions = new Set();
    for (const { position } of c.launches) {
      requireField(inside(position) && !positions.has(position), 'coordinators[].launches[].position');
      positions.add(position);
    }
    c.dispatches.sort((a, b) => b.position - a.position || b.order - a.order);
    c.launches.sort((a, b) => a.position - b.position);
    coordinators.set(c.id, c);
  }
}

function fill(record, key, value) {
  if (value == null) return;
  if (record[key] != null && record[key] !== value) record.conflict = true;
  record[key] = value;
}

// Reconcile all children before spending picks. A later file can invalidate an earlier match.
function distinct(coordinators, counts) {
  const children = new Map();
  const records = [];
  for (const c of coordinators.values()) {
    const local = new Map();
    c.history = [];
    for (const launch of c.launches) {
      if (launch.outcome === 'failed') {
        counts.failed++;
        continue;
      }
      let record = local.get(launch.child);
      if (record) {
        counts.repeats++;
        if (launch.outcome === 'started') record.outcome = 'started';
        if (record.role && launch.role && record.role !== launch.role) record.roleConflict = true;
        fill(record, 'role', launch.role);
        fill(record, 'stated', launch.stated);
      } else {
        record = { ...launch, coordinator: c };
        c.history.push(record);
        if (launch.child !== null) local.set(launch.child, record);
        const prior = children.get(launch.child);
        if (prior) {
          counts.repeats++;
          prior.conflict = record.conflict = true;
        } else {
          if (launch.child !== null) children.set(launch.child, record);
          records.push(record);
        }
      }
      for (const key of FIELDS) {
        fill(record, key, launch.requested[key]);
        fill(record, key, launch.returned?.[key]);
      }
    }
  }
  return records;
}

function unresolved(launch) {
  if (launch.conflict) return 'records conflict';
  if (launch.outcome !== 'started' || !launch.child) return 'launch not confirmed';
  if (FIELDS.some((key) => !launch[key])) return 'settings missing';
  if (!launch.role) return 'role unclear';
}

function reserve(launch) {
  const reason = unresolved(launch);
  if (reason) return ['unknown', reason];
  const { dispatches, unclear, read } = launch.coordinator;
  const gap = unclear.findLast((other) => other.position < launch.position &&
    (!other.role || other.roleConflict || other.role === launch.role));
  launch.gap = gap?.position ?? -1;
  const time = Date.parse(launch.at);
  // Runs are newest first, so only decisions after the matching pick can obscure it.
  let hidden = false;
  let held = false;
  for (const run of dispatches) {
    if (run.position >= launch.position || (run.role && run.role !== launch.role)) continue;
    if (!run.role || run.result === 'cut' || run.time > time) {
      hidden = true;
      continue;
    }
    if (time - run.time > WINDOW_MS) continue;
    if (run.result === 'held') held = true;
    const index = run.picks.findIndex((p) => FIELDS.every((key) => p[key] === launch[key]));
    if (index < 0) continue;
    if (launch.gap > run.position) return ['unknown', 'earlier launch unclear'];
    // A cut can hide a later run in the very same shell command.
    if (hidden || read.cut.some((p) => run.position <= p && p < launch.position)) {
      return ['unknown', 'record incomplete'];
    }
    if (held) return ['unknown', 'later hold unclear'];
    run.picks.splice(index, 1);
    return ['followed'];
  }
}

function departure(launch) {
  const { read, dispatches } = launch.coordinator;
  const time = Date.parse(launch.at);
  const prior = dispatches.filter((r) => r.position < launch.position && (!r.role || r.role === launch.role));
  const recent = prior.filter((r) => time - r.time <= WINDOW_MS);
  if (read.from || read.cut.some((p) => p < launch.position) || prior.some((r) => !r.role || r.time > time)
      || recent.some((r) => r.result === 'cut')) return ['unknown', 'record incomplete'];
  if (recent.some((r) => r.picks.length && launch.gap > r.position)) return ['unknown', 'earlier launch unclear'];
  const decision = recent.find((r) => r.result === 'pick' || r.result === 'held');
  const error = recent.find((r) => r.result === 'error');
  if (error && (!decision || decision.position <= error.position)) return ['unknown', 'dispatcher run failed'];
  if (decision?.result === 'held') return ['overridden', 'launched despite a hold'];
  const open = recent.find((r) => r.picks.length);
  if (open) {
    const sameProvider = (p) => p.provider === launch.provider;
    const pick = open.picks.find((p) => sameProvider(p) && p.model === launch.model)
      ?? open.picks.find(sameProvider) ?? open.picks[0];
    open.picks.splice(open.picks.indexOf(pick), 1);
    const key = FIELDS.find((key) => pick[key] !== launch[key]);
    return ['overridden', key === 'provider' ? 'lab' : key];
  }
  if (recent.length) return ['unknown', 'picks already used'];
  if (prior.length) return ['unknown', 'dispatcher run too old'];
  if (launch.stated) return ['bypassed'];
  return ['unknown', NO_RUN];
}

function measure(coordinators) {
  const stated = () => ({ 'on purpose': 0, 'own choice': 0, 'none given': 0 });
  const counts = {
    coordinators: coordinators.size, launches: 0, followed: 0, bypassed: 0, overridden: 0, unknown: 0,
    headlines: {}, failed: 0, repeats: 0,
    reasons: {
      'records conflict': 0, 'settings missing': 0, 'launch not confirmed': 0, 'role unclear': 0,
      'record incomplete': 0, 'earlier launch unclear': 0, 'dispatcher run failed': 0,
      'later hold unclear': 0, 'picks already used': 0, 'dispatcher run too old': 0, [NO_RUN]: 0,
    },
    stated: { bypassed: stated(), overridden: stated() },
    differences: { lab: 0, model: 0, effort: 0, 'launched despite a hold': 0 },
    note: NOTE,
  };
  const records = distinct(coordinators, counts);
  counts.launches = records.length;
  for (const c of coordinators.values()) c.unclear = c.history.filter(unresolved);
  // Reserve every exact match before a departure can claim its seat.
  for (const launch of records) launch.match = reserve(launch);
  for (const launch of records) {
    const [label, reason] = launch.match ?? departure(launch);
    counts[label]++;
    if (label === 'unknown') counts.reasons[reason]++;
    if (label === 'overridden') counts.differences[reason]++;
    if (label === 'bypassed' || label === 'overridden') {
      const purpose = !launch.stated ? 'none given' : launch.stated === 'own-choice' ? 'own choice' : 'on purpose';
      counts.stated[label][purpose]++;
    }
  }
  const { followed, bypassed, overridden, unknown, reasons } = counts;
  assert.equal(followed + bypassed + overridden + unknown, records.length);
  counts.headlines = {
    'Departures with no stated purpose': bypassed + overridden
      - counts.stated.bypassed['on purpose'] - counts.stated.overridden['on purpose'],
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
    data.message, row({ coordinators, 'distinct launches': launches, followed, bypassed, overridden, unknown }),
    row(data.headlines), row({ 'failed launches': failed, 'repeats folded in': repeats }),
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

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Invalid ? error.message : 'Unable to measure launches.');
  process.exitCode = 1;
}
