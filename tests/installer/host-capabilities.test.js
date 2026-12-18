// Capability contract: a raw-record probe, a pure parser that derives every
// fact, and fail-closed R6 placement.
import { describe, expect, test } from 'bun:test';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import {
  classify,
  PROBE,
  parseObservation,
  REQUIRED_FACTS,
  TASK_CLASSES,
} from '../../src/host-capabilities.js';

const NOW = 1_800_000_000_000;
const AT = NOW - 1000;
const TMP = process.env.TMPDIR ?? '/tmp';

// ---------- raw probe text ----------

const RAW = {
  hostname: 'io',
  'pgrep.rc': '0',
  'ardia.cli.rc': '0',
  'sock.run.rc': '0',
  'sock.run.n': '1',
  'sock.x11.rc': 'absent',
  'sock.x11.n': '0',
  'kvm.r': '0',
  'kvm.w': '0',
  'gpu.rc': '0',
  lid: 'state:      open',
  chassis: '10',
  cpus: '8',
  'mem.total.kib': '16000000',
  'mem.available.kib': '8000000',
  'ps.ls': '0',
  ps: ['AC type ok Mains', 'AC online ok 1', 'AC scope absent'],
  'ps.end': 'ok',
};

function raw(overrides = {}) {
  const lines = [];
  for (const [key, value] of Object.entries({ ...RAW, ...overrides })) {
    if (value === undefined) continue;
    for (const one of [].concat(value)) lines.push(`${key}=${one}`);
  }
  return lines.join('\n');
}

const parse = (overrides, at = AT) => parseObservation(raw(overrides), { receivedAtMs: at });
const verdict = (fact) => (fact.state === 'observed' ? fact.value : 'unknown');

// One supply as three records; 'err' and 'absent' are statuses, anything else is an ok value.
function supply(name, type, online = 'absent', scope = 'absent') {
  const record = (attr, value) => `${name} ${attr} ${value === 'err' || value === 'absent' ? value : `ok ${value}`}`;
  return [record('type', type), record('online', online), record('scope', scope)];
}

const acOf = (ps, extra = {}) => verdict(parse({ ps, ...extra }).facts.ac);

// ---------- envelopes for classify ----------

const GOOD = {
  'ardia.running': true,
  'ardia.cli': true,
  display: true,
  kvm: true,
  gpu: true,
  lid: 'open',
  ac: true,
  cpus: 8,
  'mem.total.kib': 16000000,
  'mem.available.kib': 8000000,
};

function envelope(host = 'io', facts = {}, observedAt = AT) {
  const all = {};
  for (const [name, value] of Object.entries({ ...GOOD, ...facts })) {
    if (value === undefined) continue;
    all[name] = value !== null && typeof value === 'object' ? value : { value, state: 'observed', observedAt };
  }
  return { host, observedAt, facts: all };
}

function card(host, accepts = TASK_CLASSES, denies = []) {
  return { host, accepts: [...accepts], denies: [...denies] };
}

const place = (task, observation = envelope(), extra = {}) =>
  classify({ card: card('io'), observation, task, nowMs: NOW, ...extra });

describe('task classes', () => {
  test('share one list and required facts with the fleet driver', () => {
    expect(TASK_CLASSES).toEqual(['browser-test', 'teams-read', 'android-emulator', 'heavy-cpu', 'gpu', 'unattended']);
    expect(REQUIRED_FACTS).toEqual({
      'browser-test': ['ardia.running', 'ardia.cli', 'display'],
      'teams-read': ['ardia.cli', 'display', 'container-access'],
      'android-emulator': ['kvm'],
      'heavy-cpu': ['cpus', 'mem.available.kib'],
      gpu: ['gpu'],
      unattended: ['ac'],
    });
  });
});

describe('parseObservation', () => {
  test('derives every fact with the collector receive time on the envelope and each fact', () => {
    const obs = parse();
    expect(obs.host).toBe('io');
    expect(obs.observedAt).toBe(AT);
    const values = Object.fromEntries(Object.entries(obs.facts).map(([name, fact]) => [name, verdict(fact)]));
    expect(values).toEqual(GOOD);
    for (const fact of Object.values(obs.facts)) expect(fact.observedAt).toBe(AT);
    expect(parseObservation(raw(), AT).observedAt).toBe(AT);
  });

  test('builds a fresh object per fact so one fact cannot alias another', () => {
    const obs = parseObservation('', { receivedAtMs: AT });
    expect(obs.facts.kvm).toEqual({ value: null, state: 'unknown', observedAt: AT });
    expect(obs.facts.kvm).not.toBe(obs.facts.gpu);
    obs.facts.kvm.state = 'observed';
    expect(parseObservation('', { receivedAtMs: AT }).facts.kvm.state).toBe('unknown');
  });

  test('exit codes map 0 to true and 1 to false and anything else to unknown', () => {
    const facts = (o) => parse(o).facts;
    expect(verdict(facts({ 'pgrep.rc': '1' })['ardia.running'])).toBe(false);
    expect(verdict(facts({ 'pgrep.rc': '2' })['ardia.running'])).toBe('unknown');
    expect(verdict(facts({ 'ardia.cli.rc': '1' })['ardia.cli'])).toBe(false);
    expect(verdict(facts({ 'ardia.cli.rc': '127' })['ardia.cli'])).toBe('unknown');
    expect(verdict(facts({ 'gpu.rc': '1' }).gpu)).toBe(false);
    expect(verdict(facts({ 'gpu.rc': undefined }).gpu)).toBe('unknown');
    expect(verdict(facts({ 'kvm.r': '1' }).kvm)).toBe(false);
    expect(verdict(facts({ 'kvm.w': '1' }).kvm)).toBe(false);
    expect(verdict(facts({ 'kvm.w': '2' }).kvm)).toBe('unknown');
  });

  test('display needs a socket or clean discovery of every directory', () => {
    const display = (o) => verdict(parse(o).facts.display);
    expect(display({ 'sock.run.rc': '1', 'sock.run.n': '1' })).toBe(true);
    expect(display({ 'sock.run.n': '0' })).toBe(false);
    expect(display({ 'sock.run.rc': 'absent', 'sock.run.n': '0' })).toBe(false);
    expect(display({ 'sock.run.rc': '1', 'sock.run.n': '0' })).toBe('unknown');
    expect(display({ 'sock.run.rc': '127', 'sock.run.n': '0' })).toBe('unknown');
    expect(display({ 'sock.x11.n': undefined })).toBe('unknown');
    expect(display({ 'sock.run.n': 'many' })).toBe('unknown');
  });

  test('lid reads the ACPI state word and nothing else', () => {
    expect(verdict(parse({ lid: 'state:      closed' }).facts.lid)).toBe('closed');
    expect(verdict(parse({ lid: 'absent' }).facts.lid)).toBe('unknown');
    expect(verdict(parse({ lid: 'err' }).facts.lid)).toBe('unknown');
    expect(verdict(parse({ lid: ['state: open', 'state: open'] }).facts.lid)).toBe('unknown');
  });

  test('counts must be safe integers and cpus at least one', () => {
    const facts = (o) => parse(o).facts;
    expect(verdict(facts({ cpus: '9'.repeat(310) }).cpus)).toBe('unknown');
    expect(verdict(facts({ 'mem.available.kib': '9007199254740993' })['mem.available.kib'])).toBe('unknown');
    expect(verdict(facts({ cpus: '0' }).cpus)).toBe('unknown');
    expect(verdict(facts({ cpus: '' }).cpus)).toBe('unknown');
    expect(verdict(facts({ 'mem.available.kib': '0' })['mem.available.kib'])).toBe(0);
  });

  test('a duplicate key reads unknown even when the second line is malformed', () => {
    const obs = parseObservation(`${raw()}\ngpu.rc=1\rgarbage`, { receivedAtMs: AT });
    expect(verdict(obs.facts.gpu)).toBe('unknown');
    expect(parseObservation(`${raw()}\nhostname=io\rx`, { receivedAtMs: AT }).host).toBeNull();
  });

  test('stray lines and old verdict keys never set a fact', () => {
    const text = [
      'hostname=io',
      'bash -c pgrep -f /home/u/.local/share/ardia-gpui/bin/ardia',
      'ardia.running=yes',
      ' pgrep.rc=0',
      'display=yes',
    ].join('\n');
    const obs = parseObservation(text, { receivedAtMs: AT });
    expect(verdict(obs.facts['ardia.running'])).toBe('unknown');
    expect(verdict(obs.facts.display)).toBe('unknown');
  });
});

describe('ac inventory (first matching row wins)', () => {
  const LAPTOP = [
    ...supply('AC', 'Mains', '1'),
    ...supply('ucsi-source-psy-USBC000:001', 'USB', '0'),
    ...supply('BAT0', 'Battery'),
    ...supply('hid-00:11:22:33:44:55-battery', 'Battery', '1', 'Device'),
  ];

  test('row 1: an incomplete frame or off-grammar supply record is unknown', () => {
    expect(acOf(LAPTOP, { 'ps.end': undefined })).toBe('unknown');
    expect(acOf(LAPTOP, { 'ps.ls': '2' })).toBe('unknown');
    expect(acOf(LAPTOP, { 'ps.ls': undefined })).toBe('unknown');
    expect(acOf(LAPTOP, { 'ps.ls': ['0', '0'] })).toBe('unknown');
    expect(acOf(LAPTOP, { 'ps.end': ['ok', 'ok'] })).toBe('unknown');
    expect(acOf([...LAPTOP, 'AC2 type ok Mains extra'])).toBe('unknown');
    expect(acOf([...LAPTOP, 'bad name type ok Mains'])).toBe('unknown');
    expect(acOf([...LAPTOP, 'AC type ok Mains'])).toBe('unknown');
    expect(acOf(LAPTOP.filter((line) => line !== 'BAT0 scope absent'))).toBe('unknown');
    expect(acOf(LAPTOP, { 'ps.extra': 'x' })).toBe('unknown');
    expect(parseObservation(`${raw({ ps: LAPTOP })}\nps BAT1 type ok Battery`, AT).facts.ac.state).toBe('unknown');
  });

  test('row 2: an unreadable or unlisted type or scope is unknown', () => {
    expect(acOf([...LAPTOP, ...supply('BAT1', 'err')])).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT1', 'absent')])).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT1', 'Batter')])).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT1', 'Battery', 'absent', 'err')])).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT1', 'Battery', 'absent', 'Nearby')])).toBe('unknown');
  });

  test('row 3: a Mains online value other than 0 or 1 is unknown', () => {
    expect(acOf([...supply('AC', 'Mains', '1'), ...supply('ADP1', 'Mains', '2')])).toBe('unknown');
    expect(acOf([...supply('AC', 'Mains', '1'), ...supply('ADP1', 'Mains', 'err')])).toBe('unknown');
    expect(acOf([...supply('AC', 'Mains', '1'), ...supply('ADP1', 'Mains', 'absent')])).toBe('unknown');
  });

  test('row 4: an online Mains is yes on the real laptop shape', () => {
    expect(acOf(LAPTOP)).toBe(true);
    expect(acOf([...supply('AC', 'Mains', '0'), ...supply('ADP1', 'Mains', '1'), ...supply('BAT0', 'Battery')])).toBe(true);
  });

  test('row 5: a system battery without online Mains is no', () => {
    expect(acOf([...supply('AC', 'Mains', '0'), ...supply('BAT0', 'Battery')])).toBe(false);
    expect(acOf(supply('BAT0', 'Battery', 'absent', 'System'), { chassis: '3' })).toBe(false);
    expect(acOf(supply('BAT0', 'Battery', 'absent', 'Unknown'), { chassis: '3' })).toBe(false);
  });

  test('row 6: no system supplies on a desktop or server chassis is yes', () => {
    for (const chassis of ['3', '17', '23']) expect(acOf([], { chassis })).toBe(true);
    const hid = supply('hid-00:11:22:33:44:55-battery', 'Battery', '1', 'Device');
    expect(acOf(hid, { chassis: '3' })).toBe(true);
    expect(acOf([...hid, ...supply('ucsi-source-psy-USBC000:001', 'USB_PD', '0')], { chassis: '3' })).toBe(true);
  });

  test('row 7: anything else is unknown', () => {
    expect(acOf([], { chassis: '1' })).toBe('unknown');
    expect(acOf([], { chassis: 'err' })).toBe('unknown');
    expect(acOf([], { chassis: undefined })).toBe('unknown');
    expect(acOf(supply('AC', 'Mains', '0'), { chassis: '3' })).toBe('unknown');
    expect(acOf(supply('UPS0', 'UPS'), { chassis: '3' })).toBe('unknown');
  });
});

describe('classify', () => {
  test('an unknown task class is a programming error', () => {
    expect(() => place('mining')).toThrow(/unknown task class/);
  });

  test('no card reads unknown', () => {
    expect(classify({ card: null, observation: envelope(), task: 'heavy-cpu', nowMs: NOW })).toEqual({
      state: 'unknown',
      reason: 'no host card',
    });
  });

  test('a card that denies browser and Teams work wins over observed Ardia', () => {
    const vps = card('axat-vps', TASK_CLASSES, ['browser-test', 'teams-read']);
    for (const task of ['browser-test', 'teams-read']) {
      expect(classify({ card: vps, observation: envelope('axat-vps'), task, nowMs: NOW })).toEqual({
        state: 'excluded',
        reason: 'denied by host card',
      });
    }
  });

  test('a task the card does not accept is excluded', () => {
    const result = classify({ card: card('io', ['heavy-cpu']), observation: envelope(), task: 'gpu', nowMs: NOW });
    expect(result).toEqual({ state: 'excluded', reason: 'not accepted by host card' });
  });

  test('card rows come before time validation', () => {
    const vps = card('io', TASK_CLASSES, ['gpu']);
    expect(classify({ card: vps, observation: envelope(), task: 'gpu', nowMs: Number.NaN }).state).toBe('excluded');
    expect(classify({ card: null, observation: envelope(), task: 'gpu', nowMs: 'now' }).state).toBe('unknown');
  });

  test('invalid times read unknown without throwing', () => {
    for (const nowMs of [Number.NaN, '1', -1, 1.5, undefined, Number.MAX_SAFE_INTEGER + 2]) {
      expect(place('heavy-cpu', envelope(), { nowMs }).state).toBe('unknown');
    }
    for (const maxAgeMs of [Number.NaN, '60000', -1, 0.5, null, Infinity]) {
      expect(place('heavy-cpu', envelope(), { maxAgeMs }).state).toBe('unknown');
    }
    for (const observedAt of [Number.NaN, '1', -1, undefined, null]) {
      expect(place('heavy-cpu', { ...envelope(), observedAt }).state).toBe('unknown');
    }
    expect(place('heavy-cpu', envelope(), { maxAgeMs: Number.NaN }).reason).toMatch(/maxAgeMs/);
  });

  test('freshness is inclusive at both ends and maxAgeMs may be zero', () => {
    expect(place('heavy-cpu', envelope('io', {}, NOW - 60_000)).state).toBe('eligible');
    expect(place('heavy-cpu', envelope('io', {}, NOW - 60_001))).toEqual({
      state: 'unknown',
      reason: 'observation is older than 60000 ms',
    });
    expect(place('heavy-cpu', envelope('io', {}, NOW + 1))).toEqual({
      state: 'unknown',
      reason: 'observation is from the future',
    });
    expect(place('heavy-cpu', envelope('io', {}, NOW), { maxAgeMs: 0 }).state).toBe('eligible');
    expect(place('heavy-cpu', envelope('io', {}, NOW - 1), { maxAgeMs: 0 }).state).toBe('unknown');
    expect(place('heavy-cpu', envelope('io', {}, NOW - 60_001), { maxAgeMs: 120_000 }).state).toBe('eligible');
    expect(place('heavy-cpu', null)).toEqual({ state: 'unknown', reason: 'no observation' });
  });

  test('a host mismatch between card and observation reads unknown', () => {
    const result = place('heavy-cpu', envelope('iobox'));
    expect(result.state).toBe('unknown');
    expect(result.reason).toContain('iobox');
    expect(place('heavy-cpu', { ...envelope(), host: null }).state).toBe('unknown');
  });

  test('a stale fact spliced into a fresh observation reads unknown', () => {
    const fresh = parse();
    const stale = parse({}, AT - 5000);
    const spliced = { ...fresh, facts: { ...fresh.facts, display: stale.facts.display } };
    expect(place('browser-test', spliced)).toEqual({ state: 'unknown', reason: 'display is unknown' });
    const staleFalse = parse({ 'gpu.rc': '1' }, AT - 5000).facts.gpu;
    expect(place('gpu', { ...fresh, facts: { ...fresh.facts, gpu: staleFalse } }).state).toBe('unknown');
  });

  test('a false required fact excludes and wins over an unknown one', () => {
    const mixed = envelope('io', { display: false, 'ardia.cli': undefined });
    expect(place('browser-test', mixed)).toEqual({ state: 'excluded', reason: 'display is false' });
    expect(place('android-emulator', envelope('io', { kvm: false }))).toEqual({ state: 'excluded', reason: 'kvm is false' });
    expect(place('gpu', envelope('io', { gpu: false }))).toEqual({ state: 'excluded', reason: 'gpu is false' });
    expect(place('unattended', envelope('io', { ac: false }))).toEqual({ state: 'excluded', reason: 'ac is false' });
  });

  test('observed facts without a valid value read unknown', () => {
    const forged = (facts) => envelope('io', facts);
    expect(place('browser-test', forged({ display: { state: 'observed', observedAt: AT } }))).toEqual({
      state: 'unknown',
      reason: 'display is unknown',
    });
    expect(place('browser-test', forged({ 'ardia.cli': 'yes' })).state).toBe('unknown');
    for (const value of [Infinity, -1, 1.5, '8', true, 0]) {
      expect(place('heavy-cpu', forged({ cpus: value })).state).toBe('unknown');
    }
    expect(place('heavy-cpu', forged({ 'mem.available.kib': 'lots' }))).toEqual({
      state: 'unknown',
      reason: 'mem.available.kib is unknown',
    });
  });

  test('teams-read excludes on a false prerequisite and is otherwise unknown', () => {
    expect(place('teams-read', envelope('io', { display: false }))).toEqual({ state: 'excluded', reason: 'display is false' });
    expect(place('teams-read', envelope('io', { 'ardia.cli': false }))).toEqual({
      state: 'excluded',
      reason: 'ardia.cli is false',
    });
    for (const value of [true, false, undefined]) {
      const result = place('teams-read', envelope('io', { 'container-access': value }));
      expect(result.state).toBe('unknown');
      expect(result.reason).toContain('Ardia CLI cannot reach the Work container');
    }
  });

  test('all required facts true on an accepting card is eligible', () => {
    for (const task of ['browser-test', 'android-emulator', 'heavy-cpu', 'gpu', 'unattended']) {
      expect(place(task)).toEqual({ state: 'eligible', reason: 'required facts observed' });
    }
  });
});

// ---------- generated R6 matrix ----------

const CARD_STATES = ['none', 'denies', 'not-accepted', 'accepts'];
const ENVELOPE_STATES = ['fresh', 'missing', 'stale', 'future', 'other-host', 'bad-now', 'bad-max', 'bad-observed'];
const COUNT_FACTS = new Set(['cpus', 'mem.available.kib']);
const factStates = (name) =>
  COUNT_FACTS.has(name) ? ['true', 'missing', 'malformed', 'stale'] : ['true', 'false', 'missing', 'malformed', 'stale'];

// R6 as written in the spec, over generator labels. First matching row wins.
const R6_ROWS = [
  [(c) => c.card === 'none', 'unknown'],
  [(c) => c.card === 'denies', 'excluded'],
  [(c) => c.card === 'not-accepted', 'excluded'],
  [(c) => c.envelope !== 'fresh', 'unknown'],
  [(c) => Object.values(c.facts).includes('false'), 'excluded'],
  [(c) => Object.values(c.facts).some((s) => s !== 'true'), 'unknown'],
  [(c) => c.task === 'teams-read', 'unknown'],
  [() => true, 'eligible'],
];
const oracle = (c) => R6_ROWS.find(([match]) => match(c))[1];

function combos(names) {
  if (names.length === 0) return [{}];
  const [first, ...rest] = names;
  return factStates(first).flatMap((state) => combos(rest).map((tail) => ({ [first]: state, ...tail })));
}

function materialize(c) {
  const cards = {
    none: null,
    denies: card('io', TASK_CLASSES, [c.task]),
    'not-accepted': card('io', TASK_CLASSES.filter((t) => t !== c.task)),
    accepts: card('io'),
  };
  const at = { stale: NOW - 60_001, future: NOW + 1, 'bad-observed': Number.NaN }[c.envelope] ?? AT;
  const facts = {};
  for (const [name, state] of Object.entries(c.facts)) {
    if (state === 'missing') continue;
    const good = COUNT_FACTS.has(name) ? 8 : true;
    const value = { true: good, false: false, malformed: COUNT_FACTS.has(name) ? Infinity : 'yes', stale: good }[state];
    facts[name] = { value, state: 'observed', observedAt: state === 'stale' ? at - 1 : at };
  }
  return {
    card: cards[c.card],
    observation: c.envelope === 'missing' ? null : { host: c.envelope === 'other-host' ? 'iobox' : 'io', observedAt: at, facts },
    task: c.task,
    nowMs: c.envelope === 'bad-now' ? Number.NaN : NOW,
    ...(c.envelope === 'bad-max' ? { maxAgeMs: '60000' } : {}),
  };
}

describe('generated R6 matrix', () => {
  test('classify matches the row-ordered R6 table for every label combination', () => {
    let checked = 0;
    const mismatches = [];
    for (const task of TASK_CLASSES) {
      const observable = REQUIRED_FACTS[task].filter((name) => name !== 'container-access');
      for (const facts of combos(observable)) {
        for (const cardState of CARD_STATES) {
          for (const envelopeState of ENVELOPE_STATES) {
            const c = { task, card: cardState, envelope: envelopeState, facts };
            const got = classify(materialize(c)).state;
            checked += 1;
            if (got !== oracle(c)) mismatches.push({ ...c, got, want: oracle(c) });
          }
        }
      }
    }
    expect(mismatches.slice(0, 5)).toEqual([]);
    expect(checked).toBeGreaterThan(5000);
  });
});

// ---------- the probe under real shells ----------

const SHELLS = ['sh', 'bash', 'fish'].filter((shell) => Bun.which(shell));
const PROBE_TOOLS = ['find', 'ls', 'nproc', 'pgrep'];
const SCRIPT_PREFIX = "/bin/sh -c '";

// Fixtures chmod entries to 000 to force read failures; restore them so cleanup works without root.
function removeFixture(root) {
  const restore = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) continue;
      chmodSync(path, stat.isDirectory() ? 0o700 : 0o600);
      if (stat.isDirectory()) restore(path);
    }
  };
  restore(root);
  rmSync(root, { recursive: true, force: true });
}

// Runs PROBE with fixture paths swapped in and a PATH holding only the probe's tools.
function runProbe({ shell = 'sh', hide = [], fakes = {}, setup } = {}) {
  const root = mkdtempSync(join(TMP, 'probe-fix-'));
  try {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const tool of PROBE_TOOLS) {
      if (!hide.includes(tool) && !fakes[tool]) symlinkSync(Bun.which(tool), join(bin, tool));
    }
    for (const [tool, script] of Object.entries(fakes)) {
      writeFileSync(join(bin, tool), `#!/bin/sh\n${script}\n`);
      chmodSync(join(bin, tool), 0o755);
    }
    let command = PROBE;
    for (const [from, to] of Object.entries(setup?.(root) ?? {})) command = command.replaceAll(from, to);
    const home = join(root, 'home');
    mkdirSync(home);
    const run = Bun.spawnSync([Bun.which(shell), '-c', command], {
      cwd: home,
      env: { PATH: bin, HOME: home, XDG_CONFIG_HOME: join(root, 'xdg'), XDG_DATA_HOME: join(root, 'xdg') },
    });
    return run.stdout.toString();
  } finally {
    removeFixture(root);
  }
}

const probeFact = (name, options) => verdict(parseObservation(runProbe(options), { receivedAtMs: AT }).facts[name]);

// Builds a power_supply tree. An entry is a record of attribute files, { link } for a
// symlinked entry, or { loop: true } to add a subsystem link back to the class directory.
function supplies(tree, { chassis = null, unreadable = [] } = {}) {
  return (root) => {
    const sysfs = join(root, 'power_supply');
    if (tree) {
      mkdirSync(sysfs);
      for (const [name, entry] of Object.entries(tree)) {
        if (entry.link) {
          symlinkSync(entry.link, join(sysfs, name));
          continue;
        }
        mkdirSync(join(sysfs, name));
        for (const [attr, value] of Object.entries(entry)) {
          if (attr === 'loop') symlinkSync(sysfs, join(sysfs, name, 'subsystem'));
          else writeFileSync(join(sysfs, name, attr), `${value}\n`);
        }
      }
      for (const path of unreadable) chmodSync(join(sysfs, path), 0o000);
    }
    const chassisFile = join(root, 'chassis_type');
    if (chassis !== null) writeFileSync(chassisFile, `${chassis}\n`);
    return { '/sys/class/power_supply': sysfs, '/sys/class/dmi/id/chassis_type': chassisFile };
  };
}

function displays({ unreadable = [], missing = false } = {}) {
  return (root) => {
    const runUser = join(root, 'run-user');
    const x11 = join(root, 'x11');
    if (!missing) {
      mkdirSync(join(runUser, '1000'), { recursive: true });
      mkdirSync(x11);
      for (const path of unreadable) {
        mkdirSync(join(runUser, path));
        chmodSync(join(runUser, path), 0o000);
      }
    }
    return { '/run/user': runUser, '/tmp/.X11-unix': x11 };
  };
}

describe('PROBE', () => {
  test('is one /bin/sh script with no single quote, backslash, verdict or link-following find', () => {
    expect(PROBE.startsWith(SCRIPT_PREFIX)).toBe(true);
    expect(PROBE.endsWith("'")).toBe(true);
    const script = PROBE.slice(SCRIPT_PREFIX.length, -1);
    expect(script).not.toMatch(/['\\]/);
    expect(script).toContain('pgrep -x ardia');
    expect(script).not.toContain('pgrep -f');
    expect(script).not.toContain('find -L');
    expect(script).not.toMatch(/\b(awk|sed)\b/);
    expect(script).not.toMatch(/=(yes|no|unknown)\b/);
    // A redirect target ends at whitespace, `;`, `)` or a closing quote.
    const writes = script.match(/>+\s*[^&\s;)"]+/g) ?? [];
    expect(writes.every((w) => /^>\s*\/dev\/null$/.test(w))).toBe(true);
  });

  for (const shell of SHELLS) {
    test(`${shell} hands /bin/sh the identical script bytes`, () => {
      const home = mkdtempSync(join(TMP, 'probe-echo-'));
      try {
        const echo = PROBE.replace('/bin/sh -c ', 'printf %s ');
        const run = Bun.spawnSync([Bun.which(shell), '-c', echo], { env: { PATH: process.env.PATH, HOME: home } });
        expect(run.stdout.toString()).toBe(PROBE.slice(SCRIPT_PREFIX.length, -1));
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });

    test(`runs under ${shell} with raw records only and writes nothing`, () => {
      const dir = mkdtempSync(join(TMP, 'probe-'));
      const shellState = mkdtempSync(join(TMP, 'probe-shell-'));
      try {
        const run = Bun.spawnSync([Bun.which(shell), '-c', PROBE], {
          cwd: dir,
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            XDG_CONFIG_HOME: join(shellState, 'config'),
            XDG_DATA_HOME: join(shellState, 'data'),
            XDG_CACHE_HOME: join(shellState, 'cache'),
          },
        });
        expect(run.exitCode).toBe(0);
        const lines = run.stdout.toString().split('\n').filter(Boolean);
        for (const line of lines) expect(line).toMatch(/^[a-z][a-z0-9.]*=/);
        const keys = lines.map((line) => line.slice(0, line.indexOf('='))).filter((key) => key !== 'ps');
        expect(keys.sort()).toEqual(
          [
            'hostname',
            'pgrep.rc',
            'ardia.cli.rc',
            'sock.run.rc',
            'sock.run.n',
            'sock.x11.rc',
            'sock.x11.n',
            'kvm.r',
            'kvm.w',
            'gpu.rc',
            'lid',
            'chassis',
            'cpus',
            'mem.total.kib',
            'mem.available.kib',
            'ps.ls',
            'ps.end',
          ].sort(),
        );
        expect(readdirSync(dir)).toEqual([]);
        const obs = parseObservation(run.stdout.toString(), { receivedAtMs: AT });
        expect(obs.host).toBeTruthy();
        expect(obs.facts.cpus.state).toBe('observed');
        expect(obs.facts['ardia.cli']).toEqual({ value: false, state: 'observed', observedAt: AT });
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(shellState, { recursive: true, force: true });
      }
    });

    test(`ac fixtures read through the whole inventory under ${shell}`, () => {
      const ac = (tree, opts) => probeFact('ac', { shell, setup: supplies(tree, opts) });
      const laptop = {
        AC: { type: 'Mains', online: 1 },
        'ucsi-source-psy-USBC000:001': { type: 'USB', online: 0 },
        BAT0: { type: 'Battery', status: 'Discharging' },
        'hid-00:11:22:33:44:55-battery': { type: 'Battery', online: 1, scope: 'Device' },
      };
      expect(ac(laptop, { chassis: 10 })).toBe(true);
      expect(ac({ AC: { type: 'Mains', online: 1, loop: true } }, { chassis: 10 })).toBe(true);
      expect(ac({ 'hid-00:11:22:33:44:55-battery': { type: 'Battery', scope: 'Device' } }, { chassis: 3 })).toBe(true);
      expect(ac({}, { chassis: 3 })).toBe(true);
      expect(ac({}, { chassis: 1 })).toBe('unknown');
      expect(ac({ AC: { type: 'Mains', online: 0 }, BAT0: { type: 'Battery' } }, { chassis: 10 })).toBe(false);
      expect(ac({ ...laptop, BAT1: {} }, { chassis: 3 })).toBe('unknown');
      expect(ac({ ...laptop, BAT9: { link: '/nonexistent/BAT9' } }, { chassis: 3 })).toBe('unknown');
      expect(ac({ ...laptop, BAT1: { type: 'Batter' } }, { chassis: 3 })).toBe('unknown');
      expect(ac(laptop, { chassis: 3, unreadable: ['BAT0/type'] })).toBe('unknown');
      expect(ac(laptop, { chassis: 3, unreadable: ['BAT0'] })).toBe('unknown');
      expect(ac({ AC: { type: 'Mains', online: '1\n0' } }, { chassis: 3 })).toBe('unknown');
      expect(ac(null, { chassis: 3 })).toBe('unknown');
    });

    test(`ardia.running separates absence from pgrep failure under ${shell}`, () => {
      const running = (fakes, hide) => probeFact('ardia.running', { shell, fakes, hide });
      expect(running({ pgrep: 'exit 1' })).toBe(false);
      expect(running({ pgrep: 'exit 0' })).toBe(true);
      expect(running({ pgrep: 'echo "pgrep: bad" >&2; exit 2' })).toBe('unknown');
      expect(running({}, ['pgrep'])).toBe('unknown');
    });

    test(`display reads unknown when discovery fails under ${shell}`, () => {
      const display = (opts, hide) => probeFact('display', { shell, setup: displays(opts), hide });
      expect(display({})).toBe(false);
      expect(display({ missing: true })).toBe(false);
      expect(display({ unreadable: ['120'] })).toBe('unknown');
      expect(display({}, ['find'])).toBe('unknown');
    });

    test(`a stale fact spliced into a fresh probe observation is unknown under ${shell}`, () => {
      const options = { shell, setup: supplies({}, { chassis: 3 }) };
      const fresh = parseObservation(runProbe(options), { receivedAtMs: AT });
      const old = parseObservation(runProbe(options), { receivedAtMs: AT - 1 });
      expect(classify({ card: card(fresh.host), observation: fresh, task: 'unattended', nowMs: NOW }).state).toBe(
        'eligible',
      );
      const spliced = { ...fresh, facts: { ...fresh.facts, ac: old.facts.ac } };
      expect(classify({ card: card(fresh.host), observation: spliced, task: 'unattended', nowMs: NOW })).toEqual({
        state: 'unknown',
        reason: 'ac is unknown',
      });
    });
  }

  test.skipIf(!Bun.which('sh'))('display reads yes when a Wayland socket exists (skipped without sh)', () => {
    const root = mkdtempSync(join(TMP, 'probe-sock-'));
    try {
      const runUser = join(root, 'run-user');
      mkdirSync(join(runUser, '1000'), { recursive: true });
      const server = Bun.listen({ unix: join(runUser, '1000', 'wayland-0'), socket: { data() {} } });
      try {
        const setup = () => ({ '/run/user': runUser, '/tmp/.X11-unix': join(root, 'none') });
        expect(probeFact('display', { setup })).toBe(true);
      } finally {
        server.stop(true);
      }
    } finally {
      removeFixture(root);
    }
  });
});
