// Capability contract: a raw-record probe, a pure parser that derives every
// fact, and fail-closed R6 placement.
import { describe, expect, test } from 'bun:test';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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
  'ardia.cli.f': '0',
  'ardia.cli.x': '0',
  'ardia.ready.rc': '0',
  'sock.run.rc': '0',
  'sock.run.n': '1',
  'sock.x11.rc': 'absent',
  'sock.x11.n': '0',
  'kvm.c': '0',
  'kvm.r': '0',
  'kvm.w': '0',
  'gpu.rc': '0',
  lid: 'state:      open',
  chassis: '10',
  cpus: '8',
  'cpus.rc': '0',
  'mem.total.kib': '16000000',
  'mem.available.kib': '8000000',
  'mem.rc': '0',
  'ps.ls': '0',
  ps: ['AC type ok Mains', 'AC online ok 1', 'AC scope absent'],
  'ps.end': 'ok',
};

// Renders records in RAW order; an array value repeats its key, undefined drops it.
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

// Puts the supply section in the exact order given, after every other record.
function framed(sectionLines, extra = {}) {
  const head = raw({ 'ps.ls': undefined, ps: undefined, 'ps.end': undefined, ...extra });
  return verdict(parseObservation(`${head}\n${sectionLines.join('\n')}`, AT).facts.ac);
}
const asLines = (records) => records.map((record) => `ps=${record}`);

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
    const fact = (o, name) => verdict(parse(o).facts[name]);
    expect(fact({ 'pgrep.rc': '1' }, 'ardia.running')).toBe(false);
    expect(fact({ 'pgrep.rc': '2' }, 'ardia.running')).toBe('unknown');
    expect(fact({ 'pgrep.rc': '00' }, 'ardia.running')).toBe('unknown');
    expect(fact({ 'gpu.rc': '1' }, 'gpu')).toBe(false);
    expect(fact({ 'gpu.rc': undefined }, 'gpu')).toBe('unknown');
    expect(fact({ 'gpu.rc': ' 0' }, 'gpu')).toBe('unknown');
  });

  test('the Ardia CLI must be a regular executable file that answers methods', () => {
    const cli = (o) => verdict(parse(o).facts['ardia.cli']);
    expect(cli({})).toBe(true);
    expect(cli({ 'ardia.cli.f': '1', 'ardia.ready.rc': 'skip' })).toBe(false);
    expect(cli({ 'ardia.cli.x': '1', 'ardia.ready.rc': 'skip' })).toBe(false);
    expect(cli({ 'ardia.cli.f': '2', 'ardia.ready.rc': 'skip' })).toBe('unknown');
    expect(cli({ 'ardia.cli.x': undefined })).toBe('unknown');
    expect(cli({ 'ardia.cli.f': ['0', '0'] })).toBe('unknown');
  });

  test('a present CLI that has not answered methods is unknown, never false', () => {
    const cli = (o) => verdict(parse(o).facts['ardia.cli']);
    for (const rc of ['124', '127', '137', '1', '00', ' 0', 'skip', '']) {
      expect(cli({ 'ardia.ready.rc': rc })).toBe('unknown');
    }
    expect(cli({ 'ardia.ready.rc': undefined })).toBe('unknown');
    expect(cli({ 'ardia.ready.rc': ['0', '0'] })).toBe('unknown');
    // Contradictory pairs: a failed file check with a readiness result.
    expect(cli({ 'ardia.cli.f': '1', 'ardia.ready.rc': '0' })).toBe('unknown');
    expect(cli({ 'ardia.cli.x': '1', 'ardia.ready.rc': '124' })).toBe('unknown');
    expect(cli({ 'ardia.cli.f': '1' })).toBe('unknown');
  });

  test('kvm must be a readable and writable character device', () => {
    const kvm = (o) => verdict(parse(o).facts.kvm);
    expect(kvm({ 'kvm.c': '1' })).toBe(false);
    expect(kvm({ 'kvm.r': '1' })).toBe(false);
    expect(kvm({ 'kvm.w': '1' })).toBe(false);
    expect(kvm({ 'kvm.c': undefined })).toBe('unknown');
    expect(kvm({ 'kvm.w': '2' })).toBe('unknown');
  });

  test('display rejects every contradictory or failed status and count pair', () => {
    const display = (o) => verdict(parse(o).facts.display);
    expect(display({})).toBe(true);
    expect(display({ 'sock.run.n': '0' })).toBe(false);
    expect(display({ 'sock.run.rc': 'absent', 'sock.run.n': '0' })).toBe(false);
    expect(display({ 'sock.x11.rc': '0', 'sock.x11.n': '2' })).toBe(true);
    expect(display({ 'sock.run.rc': 'absent', 'sock.run.n': '1' })).toBe('unknown');
    expect(display({ 'sock.run.rc': '1', 'sock.run.n': '1' })).toBe('unknown');
    expect(display({ 'sock.run.rc': '1', 'sock.run.n': '0' })).toBe('unknown');
    expect(display({ 'sock.run.rc': 'uid', 'sock.run.n': '0' })).toBe('unknown');
    expect(display({ 'sock.x11.rc': '127' })).toBe('unknown');
    expect(display({ 'sock.run.rc': '00' })).toBe('unknown');
    expect(display({ 'sock.run.n': '01' })).toBe('unknown');
    expect(display({ 'sock.x11.n': undefined })).toBe('unknown');
    expect(display({ 'sock.run.n': 'many' })).toBe('unknown');
  });

  test('lid reads the ACPI state word exactly', () => {
    expect(verdict(parse({ lid: 'state:      closed' }).facts.lid)).toBe('closed');
    expect(verdict(parse({ lid: 'state:      open ' }).facts.lid)).toBe('unknown');
    expect(verdict(parse({ lid: 'absent' }).facts.lid)).toBe('unknown');
    expect(verdict(parse({ lid: 'err' }).facts.lid)).toBe('unknown');
    expect(verdict(parse({ lid: ['state: open', 'state: open'] }).facts.lid)).toBe('unknown');
  });

  test('counts must be canonical safe integers from a source that exited 0', () => {
    const fact = (o, name) => verdict(parse(o).facts[name]);
    expect(fact({ cpus: '9'.repeat(310) }, 'cpus')).toBe('unknown');
    expect(fact({ 'mem.available.kib': '9007199254740993' }, 'mem.available.kib')).toBe('unknown');
    expect(fact({ cpus: '0' }, 'cpus')).toBe('unknown');
    expect(fact({ cpus: '' }, 'cpus')).toBe('unknown');
    expect(fact({ cpus: '08' }, 'cpus')).toBe('unknown');
    expect(fact({ cpus: '8 ' }, 'cpus')).toBe('unknown');
    expect(fact({ cpus: '?multiline' }, 'cpus')).toBe('unknown');
    expect(fact({ 'cpus.rc': '1' }, 'cpus')).toBe('unknown');
    expect(fact({ 'cpus.rc': undefined }, 'cpus')).toBe('unknown');
    expect(fact({ 'mem.rc': '2' }, 'mem.available.kib')).toBe('unknown');
    expect(fact({ 'mem.rc': '2' }, 'mem.total.kib')).toBe('unknown');
    expect(fact({ 'mem.available.kib': '0' }, 'mem.available.kib')).toBe(0);
  });

  test('a duplicate key reads unknown even when the second line is malformed', () => {
    const obs = parseObservation(`${raw()}\ngpu.rc=1\rgarbage`, { receivedAtMs: AT });
    expect(verdict(obs.facts.gpu)).toBe('unknown');
    expect(parseObservation(`${raw()}\nhostname=io\rx`, { receivedAtMs: AT }).host).toBeNull();
    expect(parse({ hostname: 'io ' }).host).toBeNull();
  });

  test('stray lines and old verdict keys never set a fact', () => {
    const text = [
      'hostname=io',
      'bash -c pgrep -f /home/u/.local/share/ardia-gpui/bin/ardia',
      'ardia.running=yes',
      ' pgrep.rc=0',
      'display=yes',
      'ardia.cli.rc=0',
    ].join('\n');
    const obs = parseObservation(text, { receivedAtMs: AT });
    expect(verdict(obs.facts['ardia.running'])).toBe('unknown');
    expect(verdict(obs.facts.display)).toBe('unknown');
    expect(verdict(obs.facts['ardia.cli'])).toBe('unknown');
  });
});

describe('ac inventory (first matching row wins)', () => {
  const LAPTOP = [
    ...supply('AC', 'Mains', '1'),
    ...supply('ucsi-source-psy-USBC000:001', 'USB', '0'),
    ...supply('BAT0', 'Battery'),
    ...supply('hid-00:11:22:33:44:55-battery', 'Battery', '1', 'Device'),
  ];
  const BATTERY = supply('BAT0', 'Battery');
  const MAINS_ON = supply('AC', 'Mains', '1');

  test('row 1: the supply frame must open once, close once and hold every record', () => {
    expect(framed(['ps.ls=0', ...asLines(BATTERY), 'ps.end=ok'], { chassis: '3' })).toBe(false);
    expect(framed(['ps.ls=0', ...asLines(BATTERY), 'ps.end=ok', ...asLines(MAINS_ON)], { chassis: '3' })).toBe('unknown');
    expect(framed([...asLines(MAINS_ON), 'ps.ls=0', ...asLines(BATTERY), 'ps.end=ok'], { chassis: '3' })).toBe('unknown');
    expect(framed(['ps.end=ok', ...asLines(MAINS_ON), 'ps.ls=0'], { chassis: '3' })).toBe('unknown');
    expect(framed(['ps.ls=0', 'ps.ls=0', ...asLines(MAINS_ON), 'ps.end=ok'])).toBe('unknown');
    expect(framed(['ps.ls=0', ...asLines(MAINS_ON), 'ps.end=ok', 'ps.end=ok'])).toBe('unknown');
    expect(framed(['ps.ls=0', ...asLines(MAINS_ON), 'ps.ls=0', 'ps.end=ok'])).toBe('unknown');
    expect(framed(['ps.ls=0', ...asLines(MAINS_ON)])).toBe('unknown');
    expect(framed([...asLines(MAINS_ON), 'ps.end=ok'])).toBe('unknown');
    expect(acOf(LAPTOP, { 'ps.ls': '2' })).toBe('unknown');
    expect(acOf(LAPTOP, { 'ps.end': 'done' })).toBe('unknown');
    expect(acOf([...LAPTOP, 'AC2 type ok Mains extra'])).toBe('unknown');
    expect(acOf([...LAPTOP, 'AC type ok Mains'])).toBe('unknown');
    expect(acOf(LAPTOP.filter((line) => line !== 'BAT0 scope absent'))).toBe('unknown');
    expect(acOf(LAPTOP, { 'ps.extra': 'x' })).toBe('unknown');
    expect(parseObservation(`${raw({ ps: LAPTOP })}\nps BAT1 type ok Battery`, AT).facts.ac.state).toBe('unknown');
  });

  test('row 1: names and values off the grammar are unknown, never dropped or trimmed', () => {
    expect(acOf([...LAPTOP, ...supply(' ', 'Battery')], { chassis: '3' })).toBe('unknown');
    expect(acOf([...supply('', 'Battery')], { chassis: '3' })).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT 1', 'Battery')])).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT1', 'Battery', 'absent', '?multiline')])).toBe('unknown');
    for (const online of [' 1 ', '1 ', ' 1']) expect(acOf(supply('AC', 'Mains', online))).toBe('unknown');
  });

  test('row 2: an unreadable or unlisted type is unknown', () => {
    expect(acOf([...LAPTOP, ...supply('BAT1', 'err')])).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT1', 'absent')])).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT1', 'Batter')])).toBe('unknown');
  });

  test('row 2: scope must be valid for every supply that is not USB', () => {
    expect(acOf([...LAPTOP, ...supply('BAT1', 'Battery', 'absent', 'err')])).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT1', 'Battery', 'absent', 'Nearby')])).toBe('unknown');
    expect(acOf([...supply('AC', 'Mains', '1', 'err')])).toBe('unknown');
    expect(acOf(supply('ucsi-source-psy-USBC000:001', 'USB', 'err', 'err'), { chassis: '3' })).toBe(true);
    expect(acOf(supply('usb0', 'USB_PD_DRP', '2', 'Bogus'), { chassis: '3' })).toBe(true);
  });

  test('row 3: a Mains online value other than exactly 0 or 1 is unknown', () => {
    for (const online of ['2', '01', 'err', 'absent']) {
      expect(acOf([...MAINS_ON, ...supply('ADP1', 'Mains', online)])).toBe('unknown');
    }
  });

  test('row 4: an online Mains is yes on the real laptop shape', () => {
    expect(acOf(LAPTOP)).toBe(true);
    expect(acOf([...supply('AC', 'Mains', '0'), ...supply('ADP1', 'Mains', '1'), ...BATTERY])).toBe(true);
  });

  test('row 5: a system battery without online Mains is no', () => {
    expect(acOf([...supply('AC', 'Mains', '0'), ...BATTERY])).toBe(false);
    expect(acOf(supply('BAT0', 'Battery', 'absent', 'System'), { chassis: '3' })).toBe(false);
    expect(acOf(supply('BAT0', 'Battery', 'absent', 'Unknown'), { chassis: '3' })).toBe(false);
    expect(acOf(supply('.hidden', 'Battery'), { chassis: '3' })).toBe(false);
  });

  test('row 6: no system supplies on a desktop or server chassis is yes', () => {
    for (const chassis of ['3', '17', '23']) expect(acOf([], { chassis })).toBe(true);
    const hid = supply('hid-00:11:22:33:44:55-battery', 'Battery', '1', 'Device');
    expect(acOf(hid, { chassis: '3' })).toBe(true);
    expect(acOf([...hid, ...supply('ucsi-source-psy-USBC000:001', 'USB_PD', '0')], { chassis: '3' })).toBe(true);
  });

  test('row 7: anything else is unknown', () => {
    for (const chassis of ['1', 'err', undefined, '03', '3 ']) expect(acOf([], { chassis })).toBe('unknown');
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
    let expectedCount = 0;
    const mismatches = [];
    for (const task of TASK_CLASSES) {
      const observable = REQUIRED_FACTS[task].filter((name) => name !== 'container-access');
      expectedCount +=
        observable.reduce((product, name) => product * factStates(name).length, 1) * CARD_STATES.length * ENVELOPE_STATES.length;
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
    // (125 + 25 + 5 + 16 + 5 + 5) fact combinations x 4 card states x 8 envelope states.
    expect(expectedCount).toBe(5792);
    expect(checked).toBe(5792);
  });
});

// ---------- the probe under real shells ----------

const SHELLS = ['sh', 'bash', 'fish'].filter((shell) => Bun.which(shell));
const PROBE_TOOLS = ['find', 'id', 'ls', 'nproc', 'pgrep', 'sleep', 'timeout'];
const SCRIPT_PREFIX = "/bin/sh -c '";
const UID = String(process.getuid());
const CLI = '.local/share/ardia-gpui/ProgramsV3/cli/current/bin/ardia';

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
  chmodSync(root, 0o700);
  restore(root);
  rmSync(root, { recursive: true, force: true });
}

// Runs PROBE with fixture paths swapped in and a PATH holding only the probe's tools.
// setup(root, home) may build fixtures and returns path replacements.
function runProbe({ shell = 'sh', hide = [], fakes = {}, setup, inspect } = {}) {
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
    const home = join(root, 'home');
    mkdirSync(home);
    let command = PROBE;
    for (const [from, to] of Object.entries(setup?.(root, home) ?? {})) command = command.replaceAll(from, to);
    const run = Bun.spawnSync([Bun.which(shell), '-c', command], {
      cwd: home,
      env: { PATH: bin, HOME: home, XDG_CONFIG_HOME: join(root, 'xdg'), XDG_DATA_HOME: join(root, 'xdg') },
    });
    const text = run.stdout.toString();
    return inspect ? { text, inspected: inspect() } : text;
  } finally {
    removeFixture(root);
  }
}

const readArgs = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

const probeFact = (name, options) => verdict(parseObservation(runProbe(options), { receivedAtMs: AT }).facts[name]);

// Builds a power_supply tree. An entry is a record of attribute files, { link } for a
// symlinked entry, or { loop: true } to add a subsystem link back to the class directory.
// Attribute values are written verbatim, so a test controls every byte.
function supplies(tree, { chassis = null, unreadable = [], classMode = null } = {}) {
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
          else writeFileSync(join(sysfs, name, attr), typeof value === 'string' && value.endsWith('\n') ? value : `${value}\n`);
        }
      }
      for (const path of unreadable) chmodSync(join(sysfs, path), 0o000);
      if (classMode !== null) chmodSync(sysfs, classMode);
    }
    const chassisFile = join(root, 'chassis_type');
    if (chassis !== null) writeFileSync(chassisFile, `${chassis}\n`);
    return { '/sys/class/power_supply': sysfs, '/sys/class/dmi/id/chassis_type': chassisFile };
  };
}

// Builds the probing user's runtime dir and the X11 dir; other users' dirs are never searched.
function displays({ ownUnreadable = false, otherUnreadable = false, missing = false } = {}) {
  return (root) => {
    const runUser = join(root, 'run-user');
    const x11 = join(root, 'x11');
    if (!missing) {
      mkdirSync(join(runUser, UID), { recursive: true });
      mkdirSync(x11);
      if (otherUnreadable) {
        mkdirSync(join(runUser, '4242'));
        chmodSync(join(runUser, '4242'), 0o000);
      }
      if (ownUnreadable) chmodSync(join(runUser, UID), 0o000);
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
    expect(script).toContain('timeout -k 1 5 "$A" methods </dev/null >/dev/null 2>&1');
    // The CLI path is only ever file-tested or asked for `methods`.
    const otherUses = script
      .replaceAll('test -f "$A"', '')
      .replaceAll('test -x "$A"', '')
      .replaceAll('timeout -k 1 5 "$A" methods', '');
    expect(otherUses).not.toContain('"$A"');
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
            'ardia.cli.f',
            'ardia.cli.x',
            'ardia.ready.rc',
            'sock.run.rc',
            'sock.run.n',
            'sock.x11.rc',
            'sock.x11.n',
            'kvm.c',
            'kvm.r',
            'kvm.w',
            'gpu.rc',
            'lid',
            'chassis',
            'cpus',
            'cpus.rc',
            'mem.total.kib',
            'mem.available.kib',
            'mem.rc',
            'ps.ls',
            'ps.end',
          ].sort(),
        );
        expect(readdirSync(dir)).toEqual([]);
        const obs = parseObservation(run.stdout.toString(), { receivedAtMs: AT });
        expect(obs.host).toBeTruthy();
        expect(obs.facts.cpus.state).toBe('observed');
        expect(obs.facts['mem.available.kib'].state).toBe('observed');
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
      expect(ac({ AC: { type: 'Mains', online: '1\n0\n' } }, { chassis: 3 })).toBe('unknown');
      expect(ac(null, { chassis: 3 })).toBe('unknown');
    });

    test(`ac never drops or trims odd supply names and values under ${shell}`, () => {
      const ac = (tree, opts) => probeFact('ac', { shell, setup: supplies(tree, opts) });
      expect(ac({ ' ': { type: 'Battery' } }, { chassis: 3 })).toBe('unknown');
      expect(ac({ 'BAT 1': { type: 'Battery' } }, { chassis: 3 })).toBe('unknown');
      expect(ac({ '.hidden': { type: 'Battery' } }, { chassis: 3 })).toBe(false);
      for (const online of [' 1 \n', '1 \n', '01\n', ' 1\n']) {
        expect(ac({ AC: { type: 'Mains', online } }, { chassis: 3 })).toBe('unknown');
      }
      expect(ac({ BAT0: { type: ' Battery\n' } }, { chassis: 3 })).toBe('unknown');
      // A listable but unsearchable class dir must not turn its entries into an empty inventory.
      expect(ac({ BAT0: { type: 'Battery' } }, { chassis: 3, classMode: 0o444 })).toBe('unknown');
      expect(ac({ BAT0: { type: 'Battery' } }, { chassis: 3, classMode: 0o111 })).toBe('unknown');
    });

    test(`USB scope never matters under ${shell}`, () => {
      const ac = (tree, opts) => probeFact('ac', { shell, setup: supplies(tree, opts) });
      const usb = { 'ucsi-source-psy-USBC000:001': { type: 'USB', online: 0, scope: 'Unknown' } };
      expect(ac(usb, { chassis: 3, unreadable: ['ucsi-source-psy-USBC000:001/scope'] })).toBe(true);
      const battery = { BAT0: { type: 'Battery', scope: 'System' } };
      expect(ac(battery, { chassis: 3, unreadable: ['BAT0/scope'] })).toBe('unknown');
    });

    test(`ardia.running separates absence from pgrep failure under ${shell}`, () => {
      const running = (fakes, hide) => probeFact('ardia.running', { shell, fakes, hide });
      expect(running({ pgrep: 'exit 1' })).toBe(false);
      expect(running({ pgrep: 'exit 0' })).toBe(true);
      expect(running({ pgrep: 'echo "pgrep: bad" >&2; exit 2' })).toBe('unknown');
      expect(running({}, ['pgrep'])).toBe('unknown');
    });

    test(`ardia.cli needs a regular executable file under ${shell}`, () => {
      const setupWith = (make) => (_root, home) => {
        make(join(home, CLI));
        return {};
      };
      const cli = (make) => probeFact('ardia.cli', { shell, setup: setupWith(make) });
      expect(cli(() => {})).toBe(false);
      expect(cli((path) => mkdirSync(path, { recursive: true }))).toBe(false);
      const file = (mode) => (path) => {
        mkdirSync(join(path, '..'), { recursive: true });
        writeFileSync(path, '#!/bin/sh\n');
        chmodSync(path, mode);
      };
      expect(cli(file(0o644))).toBe(false);
      expect(cli(file(0o755))).toBe(true);
    });

    // A fake CLI that logs its arguments outside HOME and then runs `body`.
    const fakeCli = (body) => (root, home) => {
      const path = join(home, CLI);
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, `#!/bin/sh\nprintf "%s|" "$@" >> ${join(root, 'cli-args')}\n${body}\n`);
      chmodSync(path, 0o755);
      return {};
    };
    const readiness = (body, hide = []) => {
      let args = null;
      const setup = (root, home) => {
        const result = fakeCli(body)(root, home);
        args = join(root, 'cli-args');
        return result;
      };
      const out = runProbe({ shell, setup, hide, inspect: () => readArgs(args) });
      return { cli: verdict(parseObservation(out.text, AT).facts['ardia.cli']), args: out.inspected };
    };

    test(`ardia.cli needs methods to answer before it reads true under ${shell}`, () => {
      expect(readiness('exit 0')).toEqual({ cli: true, args: 'methods|' });
      expect(readiness('exit 1')).toEqual({ cli: 'unknown', args: 'methods|' });
      expect(readiness('exit 0', ['timeout']).cli).toBe('unknown');
      expect(probeFact('ardia.cli', { shell })).toBe(false);
    });

    test(
      `a CLI that blocks on the pending Allow click times out to unknown under ${shell}`,
      () => {
        expect(readiness('exec sleep 30')).toEqual({ cli: 'unknown', args: 'methods|' });
      },
      30_000,
    );

    test(`cpus and memory need their sources to exit 0 under ${shell}`, () => {
      const cpus = (fakes, hide) => probeFact('cpus', { shell, fakes, hide });
      expect(cpus({ nproc: 'echo 8' })).toBe(8);
      expect(cpus({ nproc: 'echo 8; exit 1' })).toBe('unknown');
      expect(cpus({ nproc: 'echo 8; echo 9' })).toBe('unknown');
      expect(cpus({}, ['nproc'])).toBe('unknown');
      const setup = (root) => ({ '/proc/meminfo': join(root, 'missing-meminfo') });
      expect(probeFact('mem.available.kib', { shell, setup })).toBe('unknown');
    });

    test(`display reads only the own runtime dir and fails closed under ${shell}`, () => {
      const display = (opts, hide) => probeFact('display', { shell, setup: displays(opts), hide });
      expect(display({})).toBe(false);
      expect(display({ missing: true })).toBe(false);
      expect(display({ otherUnreadable: true })).toBe(false);
      expect(display({ ownUnreadable: true })).toBe('unknown');
      expect(display({}, ['find'])).toBe('unknown');
      expect(display({}, ['id'])).toBe('unknown');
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

  test.skipIf(!Bun.which('sh'))('display reads yes when the own Wayland socket exists (skipped without sh)', () => {
    const root = mkdtempSync(join(TMP, 'probe-sock-'));
    try {
      const runUser = join(root, 'run-user');
      mkdirSync(join(runUser, UID), { recursive: true });
      const server = Bun.listen({ unix: join(runUser, UID, 'wayland-0'), socket: { data() {} } });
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
