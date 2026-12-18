// Capability contract: read-time probe, parser and fail-closed placement.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import {
  classify,
  PROBE,
  parseObservation,
  REQUIRED_FACTS,
  TASK_CLASSES,
} from '../../src/host-capabilities.js';

const NOW = 1_800_000_000_000;
const PROBE_KEYS = [
  'hostname',
  'ardia.running',
  'ardia.cli',
  'display',
  'kvm',
  'gpu',
  'lid',
  'ac',
  'cpus',
  'mem.total.kib',
  'mem.available.kib',
];

function sample(host, overrides = {}) {
  const values = {
    hostname: host,
    'ardia.running': 'yes',
    'ardia.cli': 'yes',
    display: 'yes',
    kvm: 'yes',
    gpu: 'yes',
    lid: 'open',
    ac: 'yes',
    cpus: '8',
    'mem.total.kib': '16000000',
    'mem.available.kib': '8000000',
    ...overrides,
  };
  return Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
}

function observe(host, overrides, receivedAtMs = NOW) {
  return parseObservation(sample(host, overrides), { receivedAtMs });
}

function card(host, accepts = TASK_CLASSES, denies = []) {
  return { host, accepts: [...accepts], denies: [...denies] };
}

describe('task classes', () => {
  test('share one list and required facts with the fleet driver', () => {
    expect(TASK_CLASSES).toEqual([
      'browser-test',
      'teams-read',
      'android-emulator',
      'heavy-cpu',
      'gpu',
      'unattended',
    ]);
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
  test('stamps the collector receive time and types each fact', () => {
    const obs = observe('io');
    expect(obs.host).toBe('io');
    expect(obs.observedAt).toBe(NOW);
    expect(obs.facts['ardia.running']).toEqual({ value: true, state: 'observed' });
    expect(obs.facts.display).toEqual({ value: true, state: 'observed' });
    expect(obs.facts.lid).toEqual({ value: 'open', state: 'observed' });
    expect(obs.facts.cpus).toEqual({ value: 8, state: 'observed' });
    expect(obs.facts['mem.available.kib']).toEqual({ value: 8000000, state: 'observed' });
    expect(observe('io', { kvm: 'no' }).facts.kvm).toEqual({ value: false, state: 'observed' });
    expect(observe('io', { gpu: 'no' }).facts.gpu).toEqual({ value: false, state: 'observed' });
  });

  test('accepts the receive time as a bare number too', () => {
    expect(parseObservation(sample('io'), NOW).observedAt).toBe(NOW);
  });

  test('missing malformed and duplicate keys read unknown', () => {
    const text = [
      'hostname=io',
      'ardia.running=maybe',
      'ardia.cli=yes',
      'ardia.cli=yes',
      'cpus=eight',
      'lid=unknown',
      'ac=',
      'display=toString',
      'kvm=__proto__',
    ].join('\n');
    const obs = parseObservation(text, { receivedAtMs: NOW });
    for (const name of ['ardia.running', 'ardia.cli', 'display', 'cpus', 'lid', 'ac', 'kvm']) {
      expect(obs.facts[name]).toEqual({ value: null, state: 'unknown' });
    }
  });

  test('a stray process line never sets ardia.running', () => {
    const text = [
      'hostname=io',
      'bash -c pgrep -f /home/u/.local/share/ardia-gpui/bin/ardia',
      'ardia.running yes',
      ' ardia.running=yes',
    ].join('\n');
    const obs = parseObservation(text, { receivedAtMs: NOW });
    expect(obs.facts['ardia.running']).toEqual({ value: null, state: 'unknown' });
  });

  test('a duplicate hostname leaves the observation without a host', () => {
    const obs = parseObservation('hostname=io\nhostname=iobox\n', { receivedAtMs: NOW });
    expect(obs.host).toBeNull();
  });
});

describe('classify', () => {
  test('an unknown task class is a programming error', () => {
    expect(() => classify({ card: card('io'), observation: observe('io'), task: 'mining', nowMs: NOW })).toThrow(
      /unknown task class/,
    );
  });

  test('no card reads unknown', () => {
    expect(classify({ card: null, observation: observe('io'), task: 'heavy-cpu', nowMs: NOW })).toEqual({
      state: 'unknown',
      reason: 'no host card',
    });
  });

  test('a card that denies browser tests wins over observed Ardia', () => {
    const vps = card('axat-vps', TASK_CLASSES, ['browser-test', 'teams-read']);
    const observation = observe('axat-vps');
    expect(classify({ card: vps, observation, task: 'browser-test', nowMs: NOW })).toEqual({
      state: 'excluded',
      reason: 'denied by host card',
    });
    expect(classify({ card: vps, observation, task: 'teams-read', nowMs: NOW }).state).toBe('excluded');
  });

  test('a task the card does not accept is excluded', () => {
    const result = classify({
      card: card('io', ['heavy-cpu']),
      observation: observe('io'),
      task: 'gpu',
      nowMs: NOW,
    });
    expect(result).toEqual({ state: 'excluded', reason: 'not accepted by host card' });
  });

  test('stale future and missing samples read unknown', () => {
    const io = card('io');
    const stale = observe('io', {}, NOW - 60_001);
    const edge = observe('io', {}, NOW - 60_000);
    const future = observe('io', {}, NOW + 1);
    expect(classify({ card: io, observation: stale, task: 'heavy-cpu', nowMs: NOW }).state).toBe('unknown');
    expect(classify({ card: io, observation: edge, task: 'heavy-cpu', nowMs: NOW }).state).toBe('eligible');
    expect(classify({ card: io, observation: future, task: 'heavy-cpu', nowMs: NOW }).state).toBe('unknown');
    expect(classify({ card: io, observation: null, task: 'heavy-cpu', nowMs: NOW }).state).toBe('unknown');
    const custom = classify({ card: io, observation: stale, task: 'heavy-cpu', nowMs: NOW, maxAgeMs: 120_000 });
    expect(custom.state).toBe('eligible');
  });

  test('a malformed sample reads unknown for the facts it needs', () => {
    const observation = parseObservation('hostname=io\nardia.running=yes\ngarbage', { receivedAtMs: NOW });
    const result = classify({ card: card('io'), observation, task: 'browser-test', nowMs: NOW });
    expect(result.state).toBe('unknown');
    expect(result.reason).toContain('ardia.cli');
  });

  test('a host mismatch between card and observation reads unknown', () => {
    const result = classify({ card: card('io'), observation: observe('iobox'), task: 'heavy-cpu', nowMs: NOW });
    expect(result.state).toBe('unknown');
    expect(result.reason).toContain('iobox');
    const nameless = parseObservation('cpus=4', { receivedAtMs: NOW });
    expect(classify({ card: card('io'), observation: nameless, task: 'heavy-cpu', nowMs: NOW }).state).toBe(
      'unknown',
    );
  });

  test('a false required fact excludes and names the fact', () => {
    const observation = observe('io', { display: 'no', 'ardia.cli': 'unknown' });
    expect(classify({ card: card('io'), observation, task: 'browser-test', nowMs: NOW })).toEqual({
      state: 'excluded',
      reason: 'display is false',
    });
    const noKvm = classify({ card: card('io'), observation: observe('io', { kvm: 'no' }), task: 'android-emulator', nowMs: NOW });
    expect(noKvm).toEqual({ state: 'excluded', reason: 'kvm is false' });
  });

  test('gpu without nvidiactl is excluded', () => {
    const result = classify({ card: card('io'), observation: observe('io', { gpu: 'no' }), task: 'gpu', nowMs: NOW });
    expect(result).toEqual({ state: 'excluded', reason: 'gpu is false' });
  });

  test('unattended on battery is excluded and unreadable power is unknown', () => {
    const io = card('io');
    expect(classify({ card: io, observation: observe('io', { ac: 'no' }), task: 'unattended', nowMs: NOW })).toEqual({
      state: 'excluded',
      reason: 'ac is false',
    });
    const unreadable = observe('io', { ac: 'unknown' });
    expect(classify({ card: io, observation: unreadable, task: 'unattended', nowMs: NOW })).toEqual({
      state: 'unknown',
      reason: 'ac is unknown',
    });
  });

  test('heavy-cpu needs observed cpu and memory counts', () => {
    const observation = observe('io', { 'mem.available.kib': 'lots' });
    expect(classify({ card: card('io'), observation, task: 'heavy-cpu', nowMs: NOW })).toEqual({
      state: 'unknown',
      reason: 'mem.available.kib is unknown',
    });
  });

  test('teams-read excludes on an observed false prerequisite', () => {
    const io = card('io');
    const noDisplay = classify({ card: io, observation: observe('io', { display: 'no' }), task: 'teams-read', nowMs: NOW });
    expect(noDisplay).toEqual({ state: 'excluded', reason: 'display is false' });
    const noCli = classify({ card: io, observation: observe('io', { 'ardia.cli': 'no' }), task: 'teams-read', nowMs: NOW });
    expect(noCli).toEqual({ state: 'excluded', reason: 'ardia.cli is false' });
  });

  test('teams-read stays unknown because the Work container is unobservable', () => {
    const result = classify({ card: card('io'), observation: observe('io'), task: 'teams-read', nowMs: NOW });
    expect(result.state).toBe('unknown');
    expect(result.reason).toContain('container-access');
    expect(result.reason).toContain('Ardia CLI cannot reach the Work container');
  });

  test('all required facts true on an accepting card is eligible', () => {
    for (const task of ['browser-test', 'android-emulator', 'heavy-cpu', 'gpu', 'unattended']) {
      expect(classify({ card: card('io'), observation: observe('io'), task, nowMs: NOW })).toEqual({
        state: 'eligible',
        reason: 'required facts observed',
      });
    }
  });
});

function probeAc(supplies) {
  const root = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'probe-ac-'));
  try {
    const sysfs = join(root, 'power_supply');
    if (supplies) {
      mkdirSync(sysfs);
      for (const [name, files] of Object.entries(supplies)) {
        mkdirSync(join(sysfs, name));
        for (const [file, value] of Object.entries(files)) writeFileSync(join(sysfs, name, file), `${value}\n`);
      }
    }
    const command = PROBE.replaceAll('/sys/class/power_supply', sysfs);
    const out = Bun.spawnSync(['sh', '-c', command]).stdout.toString();
    return out.split('\n').find((line) => line.startsWith('ac='));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('PROBE', () => {
  test.skipIf(!Bun.which('sh'))('reads ac from mains and battery supplies (skipped without sh)', () => {
    expect(probeAc({})).toBe('ac=yes');
    expect(probeAc({ AC: { type: 'Mains', online: 0 } })).toBe('ac=yes');
    expect(probeAc({ AC: { type: 'Mains', online: 0 }, BAT0: { type: 'Battery', online: 1 } })).toBe('ac=no');
    expect(probeAc({ BAT0: { type: 'Battery' } })).toBe('ac=no');
    expect(probeAc({ AC: { type: 'Mains', online: 0 }, ADP1: { type: 'Mains', online: 1 }, BAT0: { type: 'Battery' } })).toBe(
      'ac=yes',
    );
    expect(probeAc(null)).toBe('ac=unknown');
  });

  test('is one read-only string that fish and POSIX shells parse alike', () => {
    expect(typeof PROBE).toBe('string');
    expect(PROBE).toContain('pgrep -x ardia');
    expect(PROBE).not.toContain('pgrep -f');
    expect(PROBE).not.toMatch(/\\/);
    const writes = PROBE.match(/>+\s*[^&\s]+/g) ?? [];
    expect(writes.every((w) => /^>\s*\/dev\/null$/.test(w))).toBe(true);
  });

  for (const shell of ['bash', 'sh', 'fish']) {
    const path = Bun.which(shell);
    test.skipIf(!path)(`runs under ${shell} -c with every key exactly once (skipped when ${shell} is missing)`, () => {
      const dir = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'probe-'));
      // fish keeps its own startup state under XDG dirs; isolate it so dir catches only probe writes.
      const shellState = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'probe-shell-'));
      try {
        const run = Bun.spawnSync([path, '-c', PROBE], {
          cwd: dir,
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            XDG_CONFIG_HOME: join(shellState, 'config'),
            XDG_DATA_HOME: join(shellState, 'data'),
            XDG_CACHE_HOME: join(shellState, 'cache'),
          },
        });
        const out = run.stdout.toString();
        expect(run.exitCode).toBe(0);
        const keys = out
          .split('\n')
          .filter(Boolean)
          .map((line) => line.slice(0, line.indexOf('=')));
        expect(keys.sort()).toEqual([...PROBE_KEYS].sort());
        expect(readdirSync(dir)).toEqual([]);
        const obs = parseObservation(out, { receivedAtMs: NOW });
        expect(obs.host).toBeTruthy();
        expect(obs.facts.cpus.state).toBe('observed');
        expect(obs.facts['ardia.cli']).toEqual({ value: false, state: 'observed' });
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(shellState, { recursive: true, force: true });
      }
    });
  }
});
