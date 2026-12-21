// Host capabilities: a raw-record probe and a strict parser. Every line of
// probe output must match one global grammar, or the whole observation is
// unknown. Placement itself is tested in host-placement.test.js.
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
import {
  classify,
  FACT_TYPES,
  PROBE,
  parseObservation,
  REQUIRED_FACTS,
  TASK_CLASSES,
} from '../../src/host-capabilities.js';
import * as placement from '../../src/host-placement.js';
import { join } from '../../src/posixpath.js';

const NOW = 1_800_000_000_000;
const AT = NOW - 1000;
const TMP = process.env.TMPDIR ?? '/tmp';

// ---------- raw probe text in the probe's own order ----------

const RAW = {
  hostname: 'io',
  'pgrep.rc': '0',
  'ardia.cli.f': '0',
  'ardia.cli.x': '0',
  'ardia.ready.rc': '0',
  'ardia.personal.n': '1',
  'ardia.work.n': '1',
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
  'mem.total': 'MemTotal:       16000000 kB',
  'mem.available': 'MemAvailable:    8000000 kB',
  'ps.ls': '0',
  ps: ['AC type ok Mains', 'AC online ok 1', 'AC scope absent'],
  'ps.end': 'ok',
};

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
  'container-access': true,
};

// Renders records in RAW order with the probe's trailing newline; an array
// value repeats its key and undefined drops it.
function rawLines(overrides = {}) {
  const lines = [];
  for (const [key, value] of Object.entries({ ...RAW, ...overrides })) {
    if (value === undefined) continue;
    for (const one of [].concat(value)) lines.push(`${key}=${one}`);
  }
  return lines;
}
const raw = (overrides) => `${rawLines(overrides).join('\n')}\n`;

const parse = (overrides, at = AT) => parseObservation(raw(overrides), { receivedAtMs: at });
const verdict = (fact) => (fact.state === 'observed' ? fact.value : 'unknown');
const fact = (overrides, name) => verdict(parse(overrides).facts[name]);

// True when the parser rejected the whole sample.
const rejected = (obs) => obs.host === null && Object.values(obs.facts).every((f) => f.state === 'unknown');
const rejects = (text) => rejected(parseObservation(text, AT));

// Every record whose value is an exit status.
const EXIT_KEYS = [
  'pgrep.rc',
  'ardia.cli.f',
  'ardia.cli.x',
  'ardia.ready.rc',
  'sock.run.rc',
  'sock.x11.rc',
  'kvm.c',
  'kvm.r',
  'kvm.w',
  'gpu.rc',
  'ps.ls',
];

// One supply as three records; 'err' and 'absent' are statuses, anything else is an ok value.
function supply(name, type, online = 'absent', scope = 'absent') {
  const record = (attr, value) => `${name} ${attr} ${value === 'err' || value === 'absent' ? value : `ok ${value}`}`;
  return [record('type', type), record('online', online), record('scope', scope)];
}

const acOf = (ps, extra = {}) => fact({ ps, ...extra }, 'ac');

// Replaces the supply section with the given lines, verbatim and in order.
function withSection(sectionLines, extra = {}) {
  const head = rawLines({ 'ps.ls': undefined, ps: undefined, 'ps.end': undefined, ...extra });
  return `${[...head, ...sectionLines].join('\n')}\n`;
}
const asLines = (records) => records.map((record) => `ps=${record}`);

function card(host) {
  return { host, accepts: [...placement.TASK_CLASSES], denies: [] };
}

describe('entry point', () => {
  test('re-exports the placement rule so callers have one module', () => {
    expect(TASK_CLASSES).toBe(placement.TASK_CLASSES);
    expect(REQUIRED_FACTS).toBe(placement.REQUIRED_FACTS);
    expect(FACT_TYPES).toBe(placement.FACT_TYPES);
    expect(classify).toBe(placement.classify);
  });
});

describe('parseObservation on valid samples', () => {
  test('derives every fact with the collector receive time on the envelope and each fact', () => {
    const obs = parse();
    expect(obs.host).toBe('io');
    expect(obs.observedAt).toBe(AT);
    const values = Object.fromEntries(Object.entries(obs.facts).map(([name, f]) => [name, verdict(f)]));
    expect(values).toEqual(GOOD);
    for (const f of Object.values(obs.facts)) expect(f.observedAt).toBe(AT);
    expect(parseObservation(raw(), AT).observedAt).toBe(AT);
    expect(parseObservation(raw().slice(0, -1), AT).host).toBe('io');
  });

  test('builds a fresh object per fact so one fact cannot alias another', () => {
    const obs = parseObservation('', { receivedAtMs: AT });
    expect(obs.facts.kvm).toEqual({ value: null, state: 'unknown', observedAt: AT });
    expect(obs.facts.kvm).not.toBe(obs.facts.gpu);
    obs.facts.kvm.state = 'observed';
    expect(parseObservation('', { receivedAtMs: AT }).facts.kvm.state).toBe('unknown');
  });

  test('exit codes map 0 to true and 1 to false and other codes to unknown', () => {
    expect(fact({ 'pgrep.rc': '1' }, 'ardia.running')).toBe(false);
    expect(fact({ 'pgrep.rc': '2' }, 'ardia.running')).toBe('unknown');
    expect(parse({ 'pgrep.rc': '2' }).host).toBe('io');
    expect(fact({ 'gpu.rc': '1' }, 'gpu')).toBe(false);
    expect(fact({ 'gpu.rc': '127' }, 'gpu')).toBe('unknown');
    expect(fact({ 'gpu.rc': '255' }, 'gpu')).toBe('unknown');
    expect(parse({ 'gpu.rc': '255' }).host).toBe('io');
  });

  test('the Ardia CLI must be a regular executable file that answers methods', () => {
    const cli = (o) => fact(o, 'ardia.cli');
    expect(cli({})).toBe(true);
    expect(cli({ 'ardia.cli.f': '1', 'ardia.ready.rc': 'skip' })).toBe(false);
    expect(cli({ 'ardia.cli.x': '1', 'ardia.ready.rc': 'skip' })).toBe(false);
    expect(cli({ 'ardia.cli.f': '2', 'ardia.ready.rc': 'skip' })).toBe('unknown');
    for (const rc of ['124', '127', '137', '1', 'skip']) expect(cli({ 'ardia.ready.rc': rc })).toBe('unknown');
    expect(cli({ 'ardia.cli.f': '1', 'ardia.ready.rc': '0' })).toBe('unknown');
    expect(cli({ 'ardia.cli.x': '1', 'ardia.ready.rc': '124' })).toBe('unknown');
  });

  test('container-access needs a ready CLI and exactly one Work container in exactly one Personal profile', () => {
    const access = (o) => fact(o, 'container-access');
    expect(access({})).toBe(true);
    expect(access({ 'ardia.work.n': '0' })).toBe(false);
    expect(access({ 'ardia.personal.n': '0', 'ardia.work.n': 'skip' })).toBe(false);
    for (const o of [
      { 'ardia.work.n': '2' },
      { 'ardia.work.n': 'err' },
      { 'ardia.work.n': 'skip' },
      { 'ardia.personal.n': '2', 'ardia.work.n': 'skip' },
      { 'ardia.personal.n': 'err', 'ardia.work.n': 'skip' },
      { 'ardia.personal.n': 'skip', 'ardia.work.n': 'skip' },
      { 'ardia.personal.n': '0', 'ardia.work.n': '1' },
      { 'ardia.personal.n': '2', 'ardia.work.n': '1' },
      // The CLI must answer methods too, so container counts never outrank a failed or skipped readiness check.
      { 'ardia.ready.rc': '1' },
      { 'ardia.ready.rc': '124' },
      { 'ardia.ready.rc': 'skip' },
      { 'ardia.cli.x': '1' },
    ]) {
      expect(access(o)).toBe('unknown');
    }
    // A ready CLI alone is no evidence of the Work container.
    expect(access({ 'ardia.personal.n': 'skip', 'ardia.work.n': 'skip' })).toBe('unknown');
    expect(fact({ 'ardia.personal.n': 'skip', 'ardia.work.n': 'skip' }, 'ardia.cli')).toBe(true);
  });

  test('kvm must be a readable and writable character device', () => {
    expect(fact({ 'kvm.c': '1' }, 'kvm')).toBe(false);
    expect(fact({ 'kvm.r': '1' }, 'kvm')).toBe(false);
    expect(fact({ 'kvm.w': '1' }, 'kvm')).toBe(false);
    expect(fact({ 'kvm.w': '2' }, 'kvm')).toBe('unknown');
  });

  test('display rejects every contradictory or failed status and count pair', () => {
    const display = (o) => fact(o, 'display');
    expect(display({ 'sock.run.n': '0' })).toBe(false);
    expect(display({ 'sock.run.rc': 'absent', 'sock.run.n': '0' })).toBe(false);
    expect(display({ 'sock.x11.rc': '0', 'sock.x11.n': '2' })).toBe(true);
    expect(display({ 'sock.run.rc': 'absent', 'sock.run.n': '1' })).toBe('unknown');
    expect(display({ 'sock.run.rc': '1', 'sock.run.n': '1' })).toBe('unknown');
    expect(display({ 'sock.run.rc': '1', 'sock.run.n': '0' })).toBe('unknown');
    expect(display({ 'sock.run.rc': 'uid', 'sock.run.n': '0' })).toBe('unknown');
    expect(display({ 'sock.x11.rc': '127' })).toBe('unknown');
  });

  test('lid reads the ACPI state word', () => {
    expect(fact({ lid: 'state:      closed' }, 'lid')).toBe('closed');
    for (const lid of ['state: ajar', 'absent', 'err', 'multiple']) {
      expect(fact({ lid }, 'lid')).toBe('unknown');
      expect(parse({ lid }).host).toBe('io');
    }
  });

  test('counts come only from a source that exited 0', () => {
    expect(fact({ cpus: 'err' }, 'cpus')).toBe('unknown');
    expect(fact({ cpus: '0' }, 'cpus')).toBe('unknown');
    expect(rejects(raw({ 'cpus.rc': '0' }))).toBe(true);
    expect(fact({ 'mem.total': 'err', 'mem.available': 'err' }, 'mem.total.kib')).toBe('unknown');
    expect(parse({ 'mem.total': 'err', 'mem.available': 'err' }).host).toBe('io');
    expect(rejects(raw({ 'mem.rc': '0' }))).toBe(true);
    expect(fact({ 'mem.available': 'MemAvailable:          0 kB' }, 'mem.available.kib')).toBe(0);
    expect(fact({ 'mem.available': 'MemAvailable: 3500 kB' }, 'mem.available.kib')).toBe(3500);
  });

  test('a half memory read counts for neither memory fact', () => {
    const good = { 'mem.total': 'MemTotal: 16 kB', 'mem.available': 'MemAvailable: 8 kB' };
    for (const broken of ['mem.total', 'mem.available']) {
      const obs = parse({ ...good, [broken]: 'err' });
      const memory = [verdict(obs.facts['mem.total.kib']), verdict(obs.facts['mem.available.kib'])];
      const heavy = classify(JSON.stringify({ card: card('io'), observation: obs, task: 'heavy-cpu', nowMs: NOW }));
      expect([broken, memory, heavy]).toEqual([broken, ['unknown', 'unknown'], { state: 'unknown', reason: 'mem.available.kib is unknown' }]);
      // Facts from other sources stay observed.
      expect([broken, obs.host, verdict(obs.facts.cpus), verdict(obs.facts.ac)]).toEqual([broken, 'io', 8, true]);
    }
    expect([verdict(parse(good).facts['mem.total.kib']), verdict(parse(good).facts['mem.available.kib'])]).toEqual([16, 8]);
  });

  test('a hostname outside the card name grammar leaves the host unknown', () => {
    for (const hostname of ['IO', 'io.lan', 'Io', 'a'.repeat(64), '-io']) {
      const obs = parse({ hostname });
      expect([hostname, obs.host]).toEqual([hostname, null]);
      expect(classify(JSON.stringify({ card: card('io'), observation: obs, task: 'heavy-cpu', nowMs: NOW })).state).toBe('unknown');
    }
    // Names the record grammar accepts keep their other facts; the rest reject the whole sample.
    for (const hostname of ['IO', 'io.lan', 'Io']) expect(verdict(parse({ hostname }).facts.cpus)).toBe(8);
    for (const hostname of ['a'.repeat(64), '-io']) expect(rejects(raw({ hostname }))).toBe(true);
    expect(parse({ hostname: 'io-2' }).host).toBe('io-2');
  });

  test('a real host named err is a host and only the dash marks a failed read', () => {
    expect(parse({ hostname: 'err' }).host).toBe('err');
    const obs = parse({ hostname: 'err' });
    expect(classify(JSON.stringify({ card: card('err'), observation: obs, task: 'gpu', nowMs: NOW })).state).toBe('eligible');
    expect(rejects(raw({ hostname: '' }))).toBe(true);
    expect(rejects(raw({ hostname: '--' }))).toBe(true);
  });

  test('an unreadable hostname leaves the host unknown but keeps the other facts', () => {
    const obs = parse({ hostname: '-' });
    expect(obs.host).toBeNull();
    expect(verdict(obs.facts.cpus)).toBe(8);
  });

  test('hostname and both memory records are required', () => {
    for (const key of ['hostname', 'mem.total', 'mem.available']) {
      expect([key, rejects(raw({ [key]: undefined }))]).toEqual([key, true]);
    }
  });
});

describe('the strict grammar rejects the whole observation', () => {
  test('for any memory record that is not exactly `<name>: <int> kB`', () => {
    for (const value of [
      'MemAvailable: 3500 garbage',
      'MemAvailable: 3500',
      'MemAvailable:3500 kB',
      'MemAvailable: 3500 kB ',
      'MemAvailable: 03500 kB',
      'MemAvailable: 3500 KB',
      'MemTotal: 3500 kB',
      `MemAvailable: ${'9'.repeat(16)} kB`,
    ]) {
      expect(rejects(raw({ 'mem.available': value }))).toBe(true);
    }
  });

  test('for counts, codes and markers outside their exact value grammar', () => {
    const bad = [
      { cpus: '9'.repeat(310) },
      { cpus: '08' },
      { cpus: '8 ' },
      { cpus: '?multiline' },
      { cpus: '' },
      { 'gpu.rc': '256' },
      { 'pgrep.rc': '999' },
      { 'mem.rc': '0' },
      { 'mem.total': '' },
      { hostname: '' },
      { 'kvm.w': '260' },
      { 'ardia.ready.rc': '256' },
      { 'sock.run.rc': '256' },
      { 'mem.available': 'MemAvailable: 3500 kB ?unterminated' },
      { 'cpus.rc': '0' },
      { 'pgrep.rc': '00' },
      { 'pgrep.rc': ' 0' },
      { 'gpu.rc': '1000' },
      { 'ardia.ready.rc': 'later' },
      { 'ardia.personal.n': 'yes' },
      { 'ardia.personal.n': '01' },
      { 'ardia.personal.n': '-1' },
      { 'ardia.work.n': 'true' },
      { 'ardia.work.n': '1 ' },
      { 'ardia.work.n': 'Work' },
      { 'ardia.work.n': undefined },
      { 'ardia.personal.n': undefined },
      { 'sock.run.rc': '00' },
      { 'sock.run.n': '01' },
      { 'sock.run.n': 'many' },
      { 'sock.x11.rc': 'uid' },
      { lid: 'state:      open ' },
      { lid: 'state: Open' },
      { chassis: '03' },
      { chassis: '3 ' },
      { hostname: 'io ' },
      { hostname: 'io_box' },
      { 'ps.ls': 'x' },
      { 'ps.end': 'done' },
    ];
    for (const overrides of bad) expect([overrides, rejects(raw(overrides))]).toEqual([overrides, true]);
  });

  test('for stray, blank, unknown, keyless, duplicate or reordered lines', () => {
    const lines = rawLines();
    const variants = [
      '',
      '\n',
      `${raw()}\n`,
      `\n${raw()}`,
      `${raw()}stray\n`,
      `${raw()}gpu.rc=1\n`,
      raw().replace('gpu.rc=0\n', 'gpu.rc=0\nbash -c pgrep -f /x/ardia\n'),
      raw().replace('gpu.rc=0\n', 'gpu.rc=0\nfuture.key=1\n'),
      raw().replace('pgrep.rc=0\n', 'pgrep.rc=0\nardia.running=yes\n'),
      raw().replace('pgrep.rc=0\n', 'pgrep.rc=0\r\n'),
      raw().replace('gpu.rc=0\n', 'gpu.rc=0\ngpu.rc=1\rgarbage\n'),
      `${[lines[1], lines[0], ...lines.slice(2)].join('\n')}\n`,
      `${[lines[0], lines[2], lines[1], ...lines.slice(3)].join('\n')}\n`,
      raw({ 'kvm.c': undefined }),
      raw({ 'ps.ls': undefined }),
    ];
    for (const text of variants) expect([JSON.stringify(text.slice(0, 60)), rejects(text)]).toEqual([JSON.stringify(text.slice(0, 60)), true]);
    expect(rejects(null)).toBe(true);
    expect(rejects(42)).toBe(true);
  });

  test('for supply records outside one well-ordered frame or off the triple grammar', () => {
    const BATTERY = asLines(supply('BAT0', 'Battery'));
    const MAINS_ON = asLines(supply('AC', 'Mains', '1'));
    expect(fact({ ps: supply('BAT0', 'Battery'), chassis: '3' }, 'ac')).toBe(false);
    const bad = [
      ['ps.ls=0', ...BATTERY, 'ps.end=ok', ...MAINS_ON],
      [...MAINS_ON, 'ps.ls=0', ...BATTERY, 'ps.end=ok'],
      ['ps.end=ok', ...MAINS_ON, 'ps.ls=0'],
      ['ps.ls=0', 'ps.ls=0', ...MAINS_ON, 'ps.end=ok'],
      ['ps.ls=0', ...MAINS_ON, 'ps.end=ok', 'ps.end=ok'],
      ['ps.ls=0', ...MAINS_ON, 'ps.ls=0', 'ps.end=ok'],
      ['ps.ls=0', ...MAINS_ON],
      [...MAINS_ON, 'ps.end=ok'],
      ['ps.ls=0', ...BATTERY.map((line) => ` ${line}`), 'ps.end=ok'],
      ['ps.ls=0', ...MAINS_ON, ...MAINS_ON, 'ps.end=ok'],
      ['ps.ls=0', ...MAINS_ON.slice(0, 2), 'ps.end=ok'],
      ['ps.ls=0', MAINS_ON[1], MAINS_ON[0], MAINS_ON[2], 'ps.end=ok'],
      ['ps.ls=0', 'ps=AC type ok Mains', 'ps=AD online ok 1', 'ps=AC scope absent', 'ps.end=ok'],
      ['ps.ls=0', ...MAINS_ON, 'ps BAT1 type ok Battery', 'ps.end=ok'],
      ['ps.ls=0', ...MAINS_ON, 'ps.extra=x', 'ps.end=ok'],
      ['ps.ls=0', ...asLines(supply(' ', 'Battery')), 'ps.end=ok'],
      ['ps.ls=0', ...asLines(supply('BAT 1', 'Battery')), 'ps.end=ok'],
      ['ps.ls=0', ...asLines(supply('AC', 'Mains', ' 1 ')), 'ps.end=ok'],
      ['ps.ls=0', ...asLines(supply('AC', 'Mains', '1 ')), 'ps.end=ok'],
      ['ps.ls=0', ...asLines(supply('BAT1', 'Battery', 'absent', '?multiline')), 'ps.end=ok'],
      ['ps.ls=0', `${MAINS_ON[0]} extra`, ...MAINS_ON.slice(1), 'ps.end=ok'],
      ['ps.ls=0', ...asLines(supply('.', 'Battery')), 'ps.end=ok'],
      ['ps.ls=0', ...asLines(supply('..', 'Battery')), 'ps.end=ok'],
      ['ps.ls=0', ...asLines(supply('a'.repeat(256), 'Battery')), 'ps.end=ok'],
      ['ps.ls=0', ...asLines(supply('a'.repeat(1_000_000), 'Battery')), 'ps.end=ok'],
    ];
    for (const section of bad) {
      const label = section.map((line) => line.slice(0, 40));
      expect([label, rejects(withSection(section))]).toEqual([label, true]);
    }
    expect(rejects(withSection(['ps.ls=0', ...asLines(supply('a'.repeat(255), 'Battery')), 'ps.end=ok']))).toBe(false);
  });

  test('for every single-line mutation of a valid sample', () => {
    const valid = rawLines();
    expect(rejects(`${valid.join('\n')}\n`)).toBe(false);
    const mutants = [];
    valid.forEach((line, i) => {
      const replace = (lines) => [...valid.slice(0, i), ...lines, ...valid.slice(i + 1)];
      mutants.push([`prefix space ${i}`, replace([` ${line}`])]);
      mutants.push([`append garbage ${i}`, replace([`${line} garbage`])]);
      mutants.push([`duplicate ${i}`, replace([line, line])]);
      if (line.endsWith(' kB')) mutants.push([`drop unit ${i}`, replace([line.slice(0, -3)])]);
    });
    const open = valid.indexOf('ps.ls=0');
    const close = valid.indexOf('ps.end=ok');
    const swapped = [...valid];
    [swapped[open], swapped[close]] = [swapped[close], swapped[open]];
    mutants.push(['swap frame markers', swapped]);
    const swapLine = (key, line) => valid.map((old) => (old.startsWith(`${key}=`) ? line : old));
    mutants.push(['exit status 256', swapLine('gpu.rc', 'gpu.rc=256')]);
    mutants.push(['exit status 999', swapLine('pgrep.rc', 'pgrep.rc=999')]);
    for (const name of ['.', '..', 'a'.repeat(256), 'a'.repeat(1_000_000)]) {
      mutants.push([`supply name of ${name.length} chars`, valid.map((line) => line.replace(/^ps=AC /, `ps=${name} `))]);
    }
    valid.forEach((_line, i) => {
      mutants.push([`delete record ${i}`, [...valid.slice(0, i), ...valid.slice(i + 1)]]);
      mutants.push([`trailing CR ${i}`, valid.map((old, j) => (j === i ? `${old}\r` : old))]);
      mutants.push([`trailing space ${i}`, valid.map((old, j) => (j === i ? `${old} ` : old))]);
    });
    for (const key of EXIT_KEYS) mutants.push([`${key} 256`, swapLine(key, `${key}=256`)]);
    const survivors = mutants.filter(([, lines]) => !rejects(`${lines.join('\n')}\n`)).map(([name]) => name);
    expect(survivors).toEqual([]);
    // Five per-line edits, every deletion, two unit drops, the frame swap, two codes and four names.
    const units = valid.filter((line) => line.endsWith(' kB')).length;
    expect(units).toBe(2);
    expect(mutants.length).toBe(valid.length * 6 + units + 1 + 2 + 4 + EXIT_KEYS.length);
  });
});

describe('ac inventory on valid frames (first matching row wins)', () => {
  const LAPTOP = [
    ...supply('AC', 'Mains', '1'),
    ...supply('ucsi-source-psy-USBC000:001', 'USB', '0'),
    ...supply('BAT0', 'Battery'),
    ...supply('hid-00:11:22:33:44:55-battery', 'Battery', '1', 'Device'),
  ];
  const BATTERY = supply('BAT0', 'Battery');
  const MAINS_ON = supply('AC', 'Mains', '1');

  test('row 1: a failed listing is unknown', () => {
    expect(acOf(LAPTOP, { 'ps.ls': '2' })).toBe('unknown');
    expect(parse({ ps: LAPTOP, 'ps.ls': '2' }).host).toBe('io');
  });

  test('row 2: an unreadable or unlisted type is unknown', () => {
    expect(acOf([...LAPTOP, ...supply('BAT1', 'err')])).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT1', 'absent')])).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT1', 'Batter')])).toBe('unknown');
  });

  test('row 2: scope must be valid for every supply that is not USB', () => {
    expect(acOf([...LAPTOP, ...supply('BAT1', 'Battery', 'absent', 'err')])).toBe('unknown');
    expect(acOf([...LAPTOP, ...supply('BAT1', 'Battery', 'absent', 'Nearby')])).toBe('unknown');
    expect(acOf(supply('AC', 'Mains', '1', 'err'))).toBe('unknown');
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

  test('a Device-scoped Mains never powers the host', () => {
    const battery = supply('BAT0', 'Battery', 'absent', 'System');
    expect(acOf([...battery, ...supply('DEV0', 'Mains', '1', 'Device')], { chassis: '3' })).toBe(false);
    expect(acOf(supply('DEV0', 'Mains', '1', 'Device'), { chassis: '3' })).toBe(true);
    expect(acOf(supply('DEV0', 'Mains', '1', 'Device'), { chassis: '1' })).toBe('unknown');
    expect(acOf(supply('DEV0', 'Mains', '7', 'Device'), { chassis: '3' })).toBe(true);
  });

  test('row 7: anything else is unknown', () => {
    for (const chassis of ['1', 'err']) expect(acOf([], { chassis })).toBe('unknown');
    expect(acOf(supply('AC', 'Mains', '0'), { chassis: '3' })).toBe('unknown');
    expect(acOf(supply('UPS0', 'UPS'), { chassis: '3' })).toBe('unknown');
  });
});

// The ac table written out independently over supply labels. First matching row wins.
const TYPES = ['Mains', 'Battery', 'USB', 'UPS', 'Batter', 'err'];
const SCOPES = ['absent', 'System', 'Device', 'Unknown', 'err', 'Bogus'];
const ONLINES = ['absent', '0', '1', '2', 'err'];
const CHASSIS = ['3', '1', 'err'];
const KNOWN_TYPES = new Set(['Mains', 'Battery', 'USB', 'UPS']);
function acOracle(list, chassis) {
  if (list.some((s) => !KNOWN_TYPES.has(s.type))) return 'unknown';
  const nonUsb = list.filter((s) => s.type !== 'USB');
  if (nonUsb.some((s) => s.scope === 'err' || s.scope === 'Bogus')) return 'unknown';
  const system = nonUsb.filter((s) => s.scope !== 'Device');
  const mains = system.filter((s) => s.type === 'Mains');
  if (mains.some((s) => s.online !== '0' && s.online !== '1')) return 'unknown';
  if (mains.some((s) => s.online === '1')) return true;
  if (system.some((s) => s.type === 'Battery')) return false;
  if (system.length === 0 && chassis === '3') return true;
  return 'unknown';
}

describe('ac Cartesian oracle', () => {
  test('matches the table for zero, one and two supplies over type, scope, online and chassis', () => {
    const singles = TYPES.flatMap((type) => SCOPES.flatMap((scope) => ONLINES.map((online) => ({ type, scope, online }))));
    const inventories = [[], ...singles.map((one) => [one]), ...singles.flatMap((a) => singles.map((b) => [a, b]))];
    let checked = 0;
    const mismatches = [];
    for (const list of inventories) {
      const ps = list.flatMap((s, i) => supply(`S${i}`, s.type, s.online, s.scope));
      for (const chassis of CHASSIS) {
        const got = acOf(ps, { chassis });
        const want = acOracle(list, chassis);
        checked += 1;
        if (got !== want && mismatches.length < 5) mismatches.push({ list, chassis, got, want });
      }
    }
    expect(mismatches).toEqual([]);
    expect(checked).toBe((1 + 180 + 180 * 180) * 3);
  });
});

describe('classify through the single entry point', () => {
  test('a parsed sample is eligible and a rejected one is unknown', () => {
    expect(classify(JSON.stringify({ card: card('io'), observation: parse(), task: 'unattended', nowMs: NOW })).state).toBe('eligible');
    const rejectedObs = parseObservation(raw({ 'mem.available': 'MemAvailable: 3500 garbage' }), AT);
    expect(classify(JSON.stringify({ card: card('io'), observation: rejectedObs, task: 'heavy-cpu', nowMs: NOW })).state).toBe('unknown');
  });
});

// ---------- the probe under real shells ----------

const SHELLS = ['sh', 'bash', 'fish'].filter((shell) => Bun.which(shell));
const PROBE_TOOLS = ['id', 'jq', 'ls', 'nproc', 'pgrep', 'sleep', 'timeout', 'tr'];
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

const readArgs = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

// Runs PROBE with fixture paths swapped in and a PATH holding only the probe's tools.
// setup(root, home) may build fixtures and returns path replacements.
function runProbe({ shell = 'sh', hide = [], fakes = {}, setup, inspect, binSh, env = {} } = {}) {
  const root = mkdtempSync(join(TMP, 'probe-fix-'));
  try {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const tool of PROBE_TOOLS) {
      if (!hide.includes(tool) && !fakes[tool]) symlinkSync(Bun.which(tool), join(bin, tool));
    }
    for (const [tool, script] of Object.entries(fakes)) {
      const body = typeof script === 'function' ? script(root) : script;
      writeFileSync(join(bin, tool), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, tool), 0o755);
    }
    const home = join(root, 'home');
    mkdirSync(home);
    let command = binSh ? PROBE.replace('/bin/sh -c ', `${binSh} -c `) : PROBE;
    for (const [from, to] of Object.entries(setup?.(root, home) ?? {})) command = command.replaceAll(from, to);
    const run = Bun.spawnSync([Bun.which(shell), '-c', command], {
      cwd: home,
      env: {
        PATH: bin,
        HOME: home,
        XDG_CONFIG_HOME: join(root, 'xdg'),
        XDG_DATA_HOME: join(root, 'xdg'),
        XDG_STATE_HOME: join(root, 'xdg'),
        XDG_CACHE_HOME: join(root, 'xdg'),
        ...env,
      },
    });
    const text = run.stdout.toString();
    return inspect ? { text, inspected: inspect() } : text;
  } finally {
    removeFixture(root);
  }
}

const probeFact = (name, options) => verdict(parseObservation(runProbe(options), { receivedAtMs: AT }).facts[name]);

// Builds a power_supply tree. An entry is a record of attribute files, { link } for a
// symlinked entry, or { loop: true } to add a subsystem link back to the class directory.
// Attribute values are written verbatim, so a test controls every byte.
function supplies(tree, { chassis = null, unreadable = [], classMode = null, classFile = false } = {}) {
  return (root) => {
    const sysfs = join(root, 'power_supply');
    if (classFile) {
      writeFileSync(sysfs, '');
      chmodSync(sysfs, 0o755);
    } else if (tree) {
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
function displays({ ownUnreadable = false, otherUnreadable = false, x11Unreadable = false, missing = false } = {}) {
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
      if (x11Unreadable) chmodSync(x11, 0o000);
    }
    return { '/run/user': runUser, '/tmp/.X11-unix': x11 };
  };
}

// Builds ACPI lid dirs with the given state file contents; { link } makes `state` a symlink.
function lids(states) {
  return (root) => {
    const dir = join(root, 'lid');
    mkdirSync(dir);
    states.forEach((state, i) => {
      mkdirSync(join(dir, `LID${i}`));
      if (typeof state === 'object') symlinkSync(state.link, join(dir, `LID${i}`, 'state'));
      else writeFileSync(join(dir, `LID${i}`, 'state'), `state:      ${state}\n`);
    });
    return { '/proc/acpi/button/lid': dir };
  };
}

// A fake tool that runs `first` on its first call and `then` afterwards, so a
// second invocation of the same source would read a different answer.
const alternating = (tool, first, then) => (root) =>
  `f=${join(root, `calls-${tool}`)}; n=0; if [ -f "$f" ]; then read n < "$f"; fi; n=$((n+1)); echo "$n" > "$f"; if [ "$n" -eq 1 ]; then ${first}; else ${then}; fi`;
// A tr stand-in that copies its input unchanged and then fails.
const PASS_THEN_FAIL = 'while IFS= read -r l; do printf "%s\\n" "$l"; done; exit 1';

// Probes display with real Unix sockets (and plain files) in the runtime and X11 dirs.
function probeSockets(shell, { run = [], x11 = [], runFiles = [], x11Files = [] }, probeOptions = {}) {
  const root = mkdtempSync(join(TMP, 'probe-sock-'));
  const servers = [];
  try {
    const runDir = join(root, 'run-user', UID);
    const x11Dir = join(root, 'x11');
    mkdirSync(runDir, { recursive: true });
    mkdirSync(x11Dir);
    for (const name of run) servers.push(Bun.listen({ unix: join(runDir, name), socket: { data() {} } }));
    for (const name of x11) servers.push(Bun.listen({ unix: join(x11Dir, name), socket: { data() {} } }));
    for (const name of runFiles) writeFileSync(join(runDir, name), '');
    for (const name of x11Files) writeFileSync(join(x11Dir, name), '');
    const setup = () => ({ '/run/user': join(root, 'run-user'), '/tmp/.X11-unix': x11Dir });
    return probeFact('display', { shell, setup, ...probeOptions });
  } finally {
    for (const server of servers) server.stop(true);
    removeFixture(root);
  }
}

// Runs the probe's own helper definitions with a test command, so body can be checked directly.
const HELPERS = PROBE.slice(SCRIPT_PREFIX.length, PROBE.indexOf('one() {'));
function runBody(input, count) {
  const command = `${HELPERS}printf "%s" "$IN" | { if body ${count}; then printf "ok:%s" "$b"; else printf "fail"; fi; }`;
  return Bun.spawnSync(['/bin/sh', '-c', command], { env: { PATH: process.env.PATH, IN: input } }).stdout.toString();
}

describe('PROBE', () => {
  test('body takes only the final status lines and rejects any earlier status line', () => {
    expect(HELPERS).toContain('body() {');
    expect(runBody('v\n=0\n', 1)).toBe('ok:v\n');
    expect(runBody('a\nb\n=0\n=0\n', 2)).toBe('ok:a\nb\n');
    expect(runBody('=0\n', 1)).toBe('ok:');
    expect(runBody('a\n=0\nb\n=0\n', 1)).toBe('fail');
    expect(runBody('=0\nb\n=0\n', 1)).toBe('fail');
    expect(runBody('v\n=0\n=0\n', 1)).toBe('fail');
    expect(runBody('v\n=1\n', 1)).toBe('fail');
    expect(runBody('v=0\n', 1)).toBe('fail');
    expect(runBody('v\n', 1)).toBe('fail');
  });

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
    expect(script).toContain('timeout -k 1 5 "$A" methods </dev/null >/dev/null 2>&1');
    expect(script.startsWith('set -f; LC_ALL=C; export LC_ALL; ')).toBe(true);
    expect(script).toContain('for p in "$2/$3"*;');
    expect(script).toContain('test -d "$P" && ls -1A "$P"');
    // The CLI path is only ever file-tested or asked for `methods` and the two read-only profile methods.
    expect(script).toContain('timeout -k 1 5 "$A" call profiles.list --json </dev/null');
    expect(script).toContain('timeout -k 1 5 "$A" call profiles.containers -p "profile=$pid" --json </dev/null');
    const otherUses = script
      .replaceAll('test -f "$A"', '')
      .replaceAll('test -x "$A"', '')
      .replaceAll('timeout -k 1 5 "$A" methods', '')
      .replaceAll('timeout -k 1 5 "$A" call profiles.list --json', '')
      .replaceAll('timeout -k 1 5 "$A" call profiles.containers -p "profile=$pid" --json', '');
    expect(otherUses).not.toContain('"$A"');
    // A redirect target ends at whitespace, `;`, `)` or a closing quote.
    const writes = script.match(/>+\s*[^&\s;)"]+/g) ?? [];
    expect(writes.every((w) => /^>\s*\/dev\/null$/.test(w))).toBe(true);
  });

  for (const shell of SHELLS) {
    test(`${shell} hands /bin/sh the identical script bytes`, () => {
      const home = mkdtempSync(join(TMP, 'probe-echo-'));
      try {
        const echo = PROBE.replace('/bin/sh -c ', 'printf %s ');
        const env = { PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: join(home, 'state') };
        const run = Bun.spawnSync([Bun.which(shell), '-c', echo], { env });
        expect(run.stdout.toString()).toBe(PROBE.slice(SCRIPT_PREFIX.length, -1));
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });

    test(`runs under ${shell}, passes the strict grammar on this host and writes nothing`, () => {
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
            XDG_STATE_HOME: join(shellState, 'state'),
          },
        });
        expect(run.exitCode).toBe(0);
        const text = run.stdout.toString();
        const keys = text
          .split('\n')
          .filter(Boolean)
          .map((line) => line.slice(0, line.indexOf('=')))
          .filter((key) => key !== 'ps');
        expect(keys).toEqual(Object.keys(RAW).filter((key) => key !== 'ps'));
        expect(readdirSync(dir)).toEqual([]);
        const obs = parseObservation(text, { receivedAtMs: AT });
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

    test(`lid emits one record for zero, one or several lids under ${shell}`, () => {
      const lid = (states) => {
        const obs = parseObservation(runProbe({ shell, setup: lids(states) }), AT);
        return { host: obs.host !== null, lid: verdict(obs.facts.lid) };
      };
      expect(lid([])).toEqual({ host: true, lid: 'unknown' });
      expect(lid(['open'])).toEqual({ host: true, lid: 'open' });
      expect(lid(['closed'])).toEqual({ host: true, lid: 'closed' });
      expect(lid(['open', 'open'])).toEqual({ host: true, lid: 'unknown' });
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
    const readiness = (body, hide = []) => {
      let args = null;
      const setup = (root, home) => {
        const path = join(home, CLI);
        mkdirSync(join(path, '..'), { recursive: true });
        args = join(root, 'cli-args');
        writeFileSync(path, `#!/bin/sh\nprintf "%s|" "$@" >> ${args}\n${body}\n`);
        chmodSync(path, 0o755);
        return {};
      };
      const out = runProbe({ shell, setup, hide, inspect: () => readArgs(args) });
      return { cli: verdict(parseObservation(out.text, AT).facts['ardia.cli']), args: out.inspected };
    };

    // A fake CLI that logs its arguments outside HOME, answers methods with
    // `ready` and the two profile methods with fixture JSON. Every name and id
    // carries a canary, so a test can prove none reaches probe output.
    const PROFILES = [
      { id: 'pid-CANARY-1', name: 'Personal', color: 'blue', icon: null, theme: {}, default: true },
      { id: 'pid-CANARY-2', name: 'Other-CANARY', color: 'red', icon: null, theme: {}, default: false },
    ];
    const containersOf = (profile, names) => ({
      profile,
      containers: names.map((name, i) => ({ id: `cid-CANARY-${i}`, name, color: 'red', icon: 'briefcase' })),
    });
    const CONTAINERS = containersOf('pid-CANARY-1', ['Work', 'Shop-CANARY', 'Bank-CANARY']);
    const cliJson = (value) => (typeof value === 'string' ? value : JSON.stringify(value));
    function containerProbe({ ready = 'exit 0', profiles = PROFILES, containers = CONTAINERS, listExit = 0, hide = [] } = {}) {
      let args = null;
      const setup = (root, home) => {
        const path = join(home, CLI);
        mkdirSync(join(path, '..'), { recursive: true });
        args = join(root, 'cli-args');
        const body = [
          `printf "%s|" "$@" >> ${args}`,
          `if [ "$1" = methods ]; then ${ready}; fi`,
          `if [ "$1 $2" = "call profiles.list" ]; then printf "%s" '${cliJson(profiles)}'; exit ${listExit}; fi`,
          `if [ "$1 $2" = "call profiles.containers" ]; then printf "%s" '${cliJson(containers)}'; exit 0; fi`,
          'exit 3',
        ].join('\n');
        writeFileSync(path, `#!/bin/sh\n${body}\n`);
        chmodSync(path, 0o755);
        return {};
      };
      const out = runProbe({ shell, setup, hide, inspect: () => readArgs(args) });
      const obs = parseObservation(out.text, AT);
      return { text: out.text, access: verdict(obs.facts['container-access']), args: out.inspected };
    }
    const LIST_ARGS = 'methods|call|profiles.list|--json|';
    const ALL_ARGS = `${LIST_ARGS}call|profiles.containers|-p|profile=pid-CANARY-1|--json|`;

    test(`container-access reads the Personal profile Work container and prints no names or ids under ${shell}`, () => {
      const run = containerProbe();
      expect(run.access).toBe(true);
      expect(run.args).toBe(ALL_ARGS);
      expect(run.text).toContain('ardia.personal.n=1\nardia.work.n=1\n');
      expect(run.text).not.toContain('CANARY');
      expect(run.text).not.toContain('Personal');
      expect(run.text).not.toMatch(/Work/);
    });

    test(`container-access is false only on a valid answer without the Work container under ${shell}`, () => {
      expect(containerProbe({ containers: containersOf('pid-CANARY-1', ['Shop-CANARY']) })).toMatchObject({ access: false, args: ALL_ARGS });
      expect(containerProbe({ containers: containersOf('pid-CANARY-1', []) }).access).toBe(false);
      const noPersonal = containerProbe({ profiles: [PROFILES[1]] });
      expect(noPersonal).toMatchObject({ access: false, args: LIST_ARGS });
      expect(noPersonal.text).not.toContain('CANARY');
    });

    test(`ambiguous, malformed or failed profile reads leave container-access unknown under ${shell}`, () => {
      const unknown = (options, args = ALL_ARGS) => {
        const run = containerProbe(options);
        expect(run.access).toBe('unknown');
        expect(run.args).toBe(args);
        expect(run.text).not.toContain('CANARY');
      };
      // The containers call never runs without exactly one Personal profile with a plain id.
      unknown({ profiles: [PROFILES[0], { ...PROFILES[1], name: 'Personal' }] }, LIST_ARGS);
      unknown({ profiles: [{ ...PROFILES[0], id: 'pid CANARY;x' }] }, LIST_ARGS);
      unknown({ profiles: [{ ...PROFILES[0], id: '' }] }, LIST_ARGS);
      unknown({ profiles: [{ ...PROFILES[0], id: 'p'.repeat(129) }] }, LIST_ARGS);
      unknown({ profiles: [{ ...PROFILES[0], id: 7 }] }, LIST_ARGS);
      unknown({ profiles: [PROFILES[0], { ...PROFILES[1], name: 3 }] }, LIST_ARGS);
      unknown({ profiles: [PROFILES[0], 'CANARY'] }, LIST_ARGS);
      unknown({ profiles: { CANARY: PROFILES } }, LIST_ARGS);
      unknown({ profiles: '[{"id":"pid-CANARY-1","name":"Personal"' }, LIST_ARGS);
      unknown({ listExit: 1 }, LIST_ARGS);
      unknown({ profiles: [{ ...PROFILES[0], id: `pid-CANARY-1\nmore` }] }, LIST_ARGS);
      // The containers answer must name the same profile and carry unique non-empty ids and names.
      unknown({ containers: containersOf('pid-CANARY-2', ['Work']) });
      unknown({ containers: { containers: CONTAINERS.containers } });
      unknown({ containers: containersOf('pid-CANARY-1', ['Work', 'Work']) });
      unknown({ containers: { ...CONTAINERS, containers: [...CONTAINERS.containers, { ...CONTAINERS.containers[1], name: 'Spare-CANARY' }] } });
      unknown({ containers: { ...CONTAINERS, containers: [{ ...CONTAINERS.containers[0], id: '' }] } });
      unknown({ containers: { ...CONTAINERS, containers: [{ ...CONTAINERS.containers[0], name: '' }] } });
      unknown({ containers: { ...CONTAINERS, containers: [{ name: 'Work' }] } });
      unknown({ containers: { ...CONTAINERS, containers: 'CANARY' } });
      unknown({ containers: 'not json CANARY' });
      // Without jq nothing is reduced, so nothing is observed.
      unknown({ hide: ['jq'] }, LIST_ARGS);
    });

    test(`container profiles are never read unless methods answers under ${shell}`, () => {
      expect(containerProbe({ ready: 'exit 1' })).toMatchObject({ access: 'unknown', args: 'methods|' });
      expect(containerProbe({ ready: 'exit 0', hide: ['timeout'] })).toMatchObject({ access: 'unknown' });
    });

    test(`ardia.cli needs methods to answer before it reads true under ${shell}`, () => {
      expect(readiness('exit 0')).toEqual({ cli: true, args: LIST_ARGS });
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
      const missing = (root) => ({ '/proc/meminfo': join(root, 'missing-meminfo') });
      expect(probeFact('mem.available.kib', { shell, setup: missing })).toBe('unknown');
      const odd = (root) => {
        writeFileSync(join(root, 'meminfo'), 'MemTotal:       16000000 kB\nMemAvailable:    3500 garbage\n');
        return { '/proc/meminfo': join(root, 'meminfo') };
      };
      expect(probeFact('mem.available.kib', { shell, setup: odd })).toBe('unknown');
      const good = (root) => {
        writeFileSync(join(root, 'meminfo'), 'MemTotal:       16000000 kB\nMemFree: 1 kB\nMemAvailable:    3500 kB\n');
        return { '/proc/meminfo': join(root, 'meminfo') };
      };
      expect(probeFact('mem.available.kib', { shell, setup: good })).toBe(3500);
    });

    test(`NUL bytes and broken framing turn values into err under ${shell}`, () => {
      const ac = (tree) => probeFact('ac', { shell, setup: supplies(tree, { chassis: 3 }) });
      expect(ac({ AC: { type: 'Mains', online: '1\0\n' } })).toBe('unknown');
      expect(ac({ AC: { type: 'Mains\0\n', online: 1 } })).toBe('unknown');
      expect(ac({ BAT0: { type: 'Battery', scope: 'Device\0\n' } })).toBe('unknown');
      expect(ac({ AC: { type: 'Mains', online: '1\n\n' } })).toBe('unknown');
      expect(ac({ AC: { type: 'Mains', online: '\n' } })).toBe('unknown');
      expect(ac({ AC: { type: 'Mains', online: 1 } })).toBe(true);
      const cpus = (script) => probeFact('cpus', { shell, fakes: { nproc: script } });
      expect(cpus('printf "8\\000\\n"')).toBe('unknown');
      expect(cpus('printf "8\\n\\n"')).toBe('unknown');
      expect(cpus('printf "8"')).toBe('unknown');
      expect(cpus('printf "8\\n"')).toBe(8);
      const memory = (text) =>
        probeFact('mem.available.kib', {
          shell,
          setup: (root) => {
            writeFileSync(join(root, 'meminfo'), text);
            return { '/proc/meminfo': join(root, 'meminfo') };
          },
        });
      expect(memory('MemTotal:  16000000 kB\nMemAvailable:  3500 kB\n')).toBe(3500);
      expect(memory('MemTotal:  16000000 kB\nMemAvailable:  35\u000000 kB\n')).toBe('unknown');
      expect(memory('MemTotal:  16000000 kB\nMemAvailable:  3500 kB\nMemAvailable:  99')).toBe('unknown');
      expect(memory('MemTotal:  16000000 kB\nMemAvailable:  3500 kB')).toBe('unknown');
      const host = (text) =>
        parseObservation(
          runProbe({
            shell,
            setup: (root) => {
              writeFileSync(join(root, 'hostname'), text);
              return { '/proc/sys/kernel/hostname': join(root, 'hostname') };
            },
          }),
          AT,
        ).host;
      expect(host('io\n')).toBe('io');
      expect(host('io\0\n')).toBeNull();
      expect(host('i\0o\n')).toBeNull();
    });

    test(`odd supply names and a plain class file never read as mains under ${shell}`, () => {
      const ac = (tree, opts) => probeFact('ac', { shell, setup: supplies(tree, { chassis: 3, ...opts }) });
      expect(ac({ 'BAT\n0': { type: 'Battery' } })).toBe('unknown');
      expect(ac({ '..dots': { type: 'Battery' } })).toBe(false);
      expect(ac(null, { classFile: true })).toBe('unknown');
    });

    test(`multi-line socket names never count under ${shell}`, () => {
      expect(probeSockets(shell, { run: ['wayland-0\n1'] })).toBe(false);
      expect(probeSockets(shell, { x11: ['X0\n1'] })).toBe(false);
    });

    test(`each source runs once so a second answer cannot replace a failure under ${shell}`, () => {
      const observe = (fakes, setup) => parseObservation(runProbe({ shell, fakes, setup }), AT);
      const nproc = observe({ nproc: alternating('nproc', 'echo 8; exit 1', 'echo 4; exit 0') });
      expect(verdict(nproc.facts.cpus)).toBe('unknown');
      const id = observe({ id: alternating('id', `echo ${UID}; exit 1`, `echo ${UID}; exit 0`) }, displays({}));
      expect(verdict(id.facts.display)).toBe('unknown');
      const pgrepAbsent = observe({ pgrep: alternating('pgrep', 'exit 1', 'exit 0') });
      expect(verdict(pgrepAbsent.facts['ardia.running'])).toBe(false);
      const pgrepFound = observe({ pgrep: alternating('pgrep', 'exit 0', 'exit 1') });
      expect(verdict(pgrepFound.facts['ardia.running'])).toBe(true);
      const ls = observe({ ls: alternating('ls', 'exit 2', 'exit 0') }, supplies({}, { chassis: 3 }));
      expect(verdict(ls.facts.ac)).toBe('unknown');
      const text = runProbe({ shell, fakes: { nproc: alternating('nproc', 'echo 8; exit 1', 'echo 4; exit 0') } });
      expect(text).toContain('\ncpus=err\n');
      expect(text).not.toContain('cpus.rc=');
    });

    test(`valid bytes followed by a failed exit never count under ${shell}`, () => {
      const observe = (fakes, setup) => parseObservation(runProbe({ shell, fakes, setup }), AT);
      expect(verdict(observe({ nproc: 'echo 8; exit 1' }).facts.cpus)).toBe('unknown');
      expect(verdict(observe({ id: `echo ${UID}; exit 1` }, displays({})).facts.display)).toBe('unknown');
      const tr = observe({ tr: PASS_THEN_FAIL }, supplies({ AC: { type: 'Mains', online: 1 } }, { chassis: 3 }));
      expect(tr.host).toBeNull();
      for (const name of ['cpus', 'mem.available.kib', 'mem.total.kib', 'ac', 'lid']) {
        expect([name, verdict(tr.facts[name])]).toEqual([name, 'unknown']);
      }
      const unreadable = (root) => {
        writeFileSync(join(root, 'meminfo'), 'MemTotal:  16000000 kB\nMemAvailable:  3500 kB\n');
        chmodSync(join(root, 'meminfo'), 0o000);
        return { '/proc/meminfo': join(root, 'meminfo') };
      };
      expect(verdict(observe({}, unreadable).facts['mem.available.kib'])).toBe('unknown');
      const healthy = observe({}, supplies({ AC: { type: 'Mains', online: 1 } }, { chassis: 3 }));
      expect([verdict(healthy.facts.ac), healthy.facts.cpus.state]).toEqual([true, 'observed']);
    });

    test(`a forged status line inside a value never passes the frame under ${shell}`, () => {
      const ac = probeFact('ac', { shell, setup: supplies({ AC: { type: 'Mains', online: '1\n=0\n' } }, { chassis: 3 }) });
      expect(ac).toBe('unknown');
      expect(probeFact('cpus', { shell, fakes: { nproc: 'printf "8\\n=0\\n"' } })).toBe('unknown');
      expect(probeFact('cpus', { shell, fakes: { nproc: 'printf "8\\n=0\\n=0\\n"' } })).toBe('unknown');
    });

    test(`a host named err reads as err and a failed read as the dash under ${shell}`, () => {
      const probeHost = (text) =>
        runProbe({
          shell,
          setup: (root) => {
            writeFileSync(join(root, 'hostname'), text);
            return { '/proc/sys/kernel/hostname': join(root, 'hostname') };
          },
        });
      const ok = probeHost('err\n');
      expect(ok).toContain('\nhostname=err\n'.slice(1));
      expect(parseObservation(ok, AT).host).toBe('err');
      const failed = probeHost('');
      expect(failed.startsWith('hostname=-\n')).toBe(true);
      expect(parseObservation(failed, AT).host).toBeNull();
    });

    test(`memory keeps the shared framing invariant under ${shell}`, () => {
      const REAL_TR = Bun.which('tr');
      // A tr that forges the memory read only, and behaves normally for every other source.
      const memoryTr = (bytes, rc) => (root) =>
        `if [ /dev/stdin -ef ${join(root, 'meminfo')} ]; then printf "${bytes}"; exit ${rc}; fi; exec ${REAL_TR} "$@"`;
      const observe = (fakes, text = 'MemTotal: 16 kB\nMemAvailable: 8 kB\n') =>
        parseObservation(
          runProbe({
            shell,
            fakes,
            setup: (root) => {
              writeFileSync(join(root, 'meminfo'), text);
              return { '/proc/meminfo': join(root, 'meminfo') };
            },
          }),
          AT,
        );
      const memory = (obs) => [verdict(obs.facts['mem.total.kib']), verdict(obs.facts['mem.available.kib'])];
      const heavy = (obs) => classify(JSON.stringify({ card: card(obs.host), observation: obs, task: 'heavy-cpu', nowMs: NOW })).state;
      const forged = 'MemTotal: 16 kB\\nMemAvailable: 8 kB\\n=0\\npartial';
      for (const [label, tr, text] of [
        ['forged status then a failed read', memoryTr(forged, 1)],
        ['forged status then a clean read', memoryTr(forged, 0)],
        ['unterminated tail', memoryTr('MemTotal: 16 kB\\nMemAvailable: 8 kB', 0)],
        ['embedded status line', memoryTr('MemTotal: 16 kB\\n=0\\nMemAvailable: 8 kB\\n', 0)],
        ['embedded status in the file', null, 'MemTotal: 16 kB\n=0\nMemAvailable: 8 kB\n'],
        ['unterminated file', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB'],
        ['duplicate record in the file', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nMemAvailable: 9 kB\n'],
        ['duplicate MemTotal in the file', null, 'MemTotal: 16 kB\nMemTotal: 32 kB\nMemAvailable: 8 kB\n'],
        ['NUL inside a memory line', null, 'MemTotal: 16 kB\nMemAvailable: 8\u0000 kB\n'],
        ['NUL in an unrelated line', null, 'Cached: \u0000\nMemTotal: 16 kB\nMemAvailable: 8 kB\n'],
        // Every line must match the kernel meminfo grammar, not just the two lines read.
        ['indented repeat of a record', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\n MemAvailable: 0 kB\n'],
        ['trailing blank line', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\n\n'],
        ['junk line', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\njunk\n'],
        ['line without a colon value', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nCached:\n'],
        ['line without a space after the colon', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nCached:4 kB\n'],
        ['line with a trailing space', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nCached: 4 kB \n'],
        ['line with a bad unit', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nCached: 4 MB\n'],
        ['line with a bad name', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nCa-ched: 4 kB\n'],
        // The name must be non-empty and start with a letter.
        ['empty name', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\n: 4 kB\n'],
        ['name starting with a digit', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\n9Cached: 4 kB\n'],
        ['name starting with an underscore', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\n_Cached: 4 kB\n'],
        ['name starting with a parenthesis', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\n(anon): 4 kB\n'],
        // Only a colon separates the name from the value.
        ['equals delimiter', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nCached= 4 kB\n'],
        ['semicolon delimiter', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nCached; 4 kB\n'],
        ['space delimiter', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nCached 4 kB\n'],
        ['space delimiter with padding', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nCached  4 kB\n'],
        ['equals delimiter on a record', null, 'MemTotal: 16 kB\nMemAvailable= 8 kB\n'],
        // The value must hold at least one digit.
        ['empty numeric value', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nCached: \n'],
        ['empty numeric value with a unit', null, 'MemTotal: 16 kB\nMemAvailable: 8 kB\nCached:  kB\n'],
        ['tab instead of spaces', null, 'MemTotal: 16 kB\nMemAvailable:\t8 kB\n'],
        ['empty read', null, ''],
        // The two records also need their exact form, so they never reach the grammar damaged.
        ['record without a unit', null, 'MemTotal: 16 kB\nMemAvailable: 8\n'],
        ['record with a leading zero', null, 'MemTotal: 16 kB\nMemAvailable: 08 kB\n'],
        ['record past fifteen digits', null, `MemTotal: 16 kB\nMemAvailable: ${'9'.repeat(16)} kB\n`],
        ['missing MemTotal', null, 'MemAvailable: 8 kB\n'],
        ['missing MemAvailable', null, 'MemTotal: 16 kB\n'],
      ]) {
        const obs = observe(tr ? { tr } : {}, text);
        expect([label, memory(obs), heavy(obs)]).toEqual([label, ['unknown', 'unknown'], 'unknown']);
        // A failed source blocks only the tasks that need it.
        expect([label, obs.host !== null, obs.facts.cpus.state]).toEqual([label, true, 'observed']);
      }
      const healthy = observe({ tr: memoryTr('MemTotal: 16 kB\\nMemAvailable: 8 kB\\n', 0) });
      expect([memory(healthy), heavy(healthy)]).toEqual([[16, 8], 'eligible']);
      // A full kernel-shaped read with other keys, parentheses and unit-less counts stays observed.
      const full = observe(
        {},
        [
          'MemTotal:       16 kB',
          'MemFree:         4 kB',
          'MemAvailable:    8 kB',
          'Buffers:         1 kB',
          'Active(anon):    2 kB',
          'HugePages_Total:       0',
          'Hugepagesize:       2048 kB',
          '',
        ].join('\n'),
      );
      expect([memory(full), heavy(full)]).toEqual([[16, 8], 'eligible']);
    });

    test(`an unreadable hostname fails only the host under ${shell}`, () => {
      for (const text of ['io\u0000\n', '', 'io']) {
        const obs = parseObservation(
          runProbe({
            shell,
            setup: (root) => {
              writeFileSync(join(root, 'hostname'), text);
              return { '/proc/sys/kernel/hostname': join(root, 'hostname') };
            },
          }),
          AT,
        );
        expect([JSON.stringify(text), obs.host, obs.facts.cpus.state]).toEqual([JSON.stringify(text), null, 'observed']);
      }
    });

    test(`a broken lid state symlink still counts as a lid under ${shell}`, () => {
      const text = runProbe({ shell, setup: lids([{ link: '/nonexistent/state' }, 'open']) });
      expect(text).toContain('\nlid=multiple\n');
      expect(runProbe({ shell, setup: lids([{ link: '/nonexistent/state' }]) })).toContain('\nlid=err\n');
    });

    test(`each socket dir counts only its own family under ${shell}`, () => {
      expect(probeSockets(shell, { run: ['wayland-0'] })).toBe(true);
      expect(probeSockets(shell, { x11: ['X0'] })).toBe(true);
      expect(probeSockets(shell, { run: ['wayland-12'], x11: ['X12'] })).toBe(true);
      expect(probeSockets(shell, { x11: ['X0-backup'] })).toBe(false);
      expect(probeSockets(shell, { run: ['X12'] })).toBe(false);
      expect(probeSockets(shell, { x11: ['wayland-7'] })).toBe(false);
      expect(probeSockets(shell, { run: ['wayland-'] })).toBe(false);
      expect(probeSockets(shell, { run: ['wayland-0x'] })).toBe(false);
      expect(probeSockets(shell, { x11: ['X'] })).toBe(false);
      expect(probeSockets(shell, { runFiles: ['wayland-0'], x11Files: ['X0'] })).toBe(false);
    });

    test(`display reads only the own runtime dir and fails closed under ${shell}`, () => {
      const display = (opts, hide) => probeFact('display', { shell, setup: displays(opts), hide });
      expect(display({})).toBe(false);
      expect(display({ missing: true })).toBe(false);
      expect(display({ otherUnreadable: true })).toBe(false);
      expect(display({ ownUnreadable: true })).toBe('unknown');
      expect(display({}, ['id'])).toBe('unknown');
      expect(display({ x11Unreadable: true })).toBe('unknown');
    });

    test(`a stale fact spliced into a fresh probe observation is unknown under ${shell}`, () => {
      const options = { shell, setup: supplies({}, { chassis: 3 }) };
      const fresh = parseObservation(runProbe(options), { receivedAtMs: AT });
      const old = parseObservation(runProbe(options), { receivedAtMs: AT - 1 });
      expect(classify(JSON.stringify({ card: card(fresh.host), observation: fresh, task: 'unattended', nowMs: NOW })).state).toBe(
        'eligible',
      );
      const spliced = { ...fresh, facts: { ...fresh.facts, ac: old.facts.ac } };
      expect(classify(JSON.stringify({ card: card(fresh.host), observation: spliced, task: 'unattended', nowMs: NOW }))).toEqual({
        state: 'unknown',
        reason: 'ac is unknown',
      });
    });
  }

  const BASH = Bun.which('bash');
  // Bash with locale-aware ranges, so that [0-9] follows the locale's collation.
  const LOCALE_BASH = `${BASH} --posix +O globasciiranges`;
  // Locales where that bash matches a non-ASCII character such as `²` with [0-9].
  // Only they can prove the probe forces the C locale, because elsewhere the range stays ASCII.
  const DISCRIMINATING = !BASH
    ? []
    : ['en_US.UTF-8', 'de_DE.UTF-8', 'C.UTF-8'].filter((locale) => {
        const check = 'case "X\u00B2" in X*[!0-9]*) echo ascii;; *) echo locale;; esac';
        const run = Bun.spawnSync([BASH, '--posix', '+O', 'globasciiranges', '-c', check], { env: { LC_ALL: locale } });
        return run.stdout.toString().trim() === 'locale';
      });
  test.skipIf(DISCRIMINATING.length === 0)(
    'non-ASCII digits never count as sockets under locale-aware bash ranges (skipped without a discriminating locale)',
    () => {
      for (const locale of DISCRIMINATING) {
        const options = { binSh: LOCALE_BASH, env: { LC_ALL: locale, LANG: locale } };
        for (const name of ['wayland-\u00B2', 'wayland-\u00BD', 'wayland-\u0660']) {
          expect([locale, name, probeSockets('sh', { run: [name] }, options)]).toEqual([locale, name, false]);
        }
        for (const name of ['X\u00B2', 'X\uFF10']) {
          expect([locale, name, probeSockets('sh', { x11: [name] }, options)]).toEqual([locale, name, false]);
        }
        expect(probeSockets('sh', { run: ['wayland-0'] }, options)).toBe(true);
      }
    },
  );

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
