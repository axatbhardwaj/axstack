// Capability contract: read-time probe, parser and fail-closed placement.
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

  test('counts must be safe integers and cpus at least one', () => {
    const huge = '9'.repeat(310);
    const obs = observe('io', { cpus: huge, 'mem.available.kib': '9007199254740993' });
    expect(obs.facts.cpus).toEqual({ value: null, state: 'unknown' });
    expect(obs.facts['mem.available.kib']).toEqual({ value: null, state: 'unknown' });
    expect(observe('io', { cpus: '0' }).facts.cpus).toEqual({ value: null, state: 'unknown' });
    expect(observe('io', { 'mem.available.kib': '0' }).facts['mem.available.kib']).toEqual({
      value: 0,
      state: 'observed',
    });
    const result = classify({ card: card('io'), observation: observe('io', { cpus: huge }), task: 'heavy-cpu', nowMs: NOW });
    expect(result).toEqual({ state: 'unknown', reason: 'cpus is unknown' });
  });

  test('a duplicate key reads unknown even when the second line is malformed', () => {
    const obs = parseObservation('hostname=io\ngpu=yes\ngpu=no\rgarbage\n', { receivedAtMs: NOW });
    expect(obs.facts.gpu).toEqual({ value: null, state: 'unknown' });
    expect(classify({ card: card('io'), observation: obs, task: 'gpu', nowMs: NOW }).state).toBe('unknown');
    const host = parseObservation('hostname=io\nhostname=io\rx\n', { receivedAtMs: NOW });
    expect(host.host).toBeNull();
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

  test('observed facts without a valid value read unknown', () => {
    const base = observe('io');
    const forged = (facts) => ({ ...base, facts: { ...base.facts, ...facts } });
    const io = card('io');
    const noValue = forged({ display: { state: 'observed' } });
    expect(classify({ card: io, observation: noValue, task: 'browser-test', nowMs: NOW })).toEqual({
      state: 'unknown',
      reason: 'display is unknown',
    });
    const stringCli = forged({ 'ardia.cli': { value: 'yes', state: 'observed' } });
    expect(classify({ card: io, observation: stringCli, task: 'browser-test', nowMs: NOW }).state).toBe('unknown');
    for (const value of [Infinity, -1, 1.5, '8', true]) {
      const counts = forged({ cpus: { value, state: 'observed' } });
      expect(classify({ card: io, observation: counts, task: 'heavy-cpu', nowMs: NOW }).state).toBe('unknown');
    }
    const zeroCpus = forged({ cpus: { value: 0, state: 'observed' } });
    expect(classify({ card: io, observation: zeroCpus, task: 'heavy-cpu', nowMs: NOW }).state).toBe('unknown');
  });

  test('container-access stays unknown whatever the observation claims', () => {
    const base = observe('io');
    const io = card('io');
    for (const value of [true, false]) {
      const claimed = { ...base, facts: { ...base.facts, 'container-access': { value, state: 'observed' } } };
      const result = classify({ card: io, observation: claimed, task: 'teams-read', nowMs: NOW });
      expect(result.state).toBe('unknown');
      expect(result.reason).toContain('Ardia CLI cannot reach the Work container');
    }
    const noDisplay = observe('io', { display: 'no' });
    const claimed = { ...noDisplay, facts: { ...noDisplay.facts, 'container-access': { value: true, state: 'observed' } } };
    expect(classify({ card: io, observation: claimed, task: 'teams-read', nowMs: NOW })).toEqual({
      state: 'excluded',
      reason: 'display is false',
    });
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

const PROBE_TOOLS = ['awk', 'cat', 'env', 'find', 'nproc', 'pgrep', 'sed'];
const FAILURE_SHELLS = ['sh', 'fish'].filter((shell) => Bun.which(shell));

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

// Runs PROBE with fixture paths swapped in and a PATH holding only the listed tools.
function probeLine(key, { shell = 'sh', replace = {}, hide = [], fakes = {}, setup } = {}) {
  const root = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'probe-fix-'));
  try {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const tool of PROBE_TOOLS) {
      if (hide.includes(tool) || fakes[tool]) continue;
      symlinkSync(Bun.which(tool), join(bin, tool));
    }
    for (const [tool, script] of Object.entries(fakes)) {
      writeFileSync(join(bin, tool), `#!/bin/sh\n${script}\n`);
      chmodSync(join(bin, tool), 0o755);
    }
    const paths = setup?.(root) ?? {};
    let command = PROBE;
    for (const [from, to] of Object.entries({ ...replace, ...paths })) command = command.replaceAll(from, to);
    const home = join(root, 'home');
    mkdirSync(home);
    const run = Bun.spawnSync([Bun.which(shell), '-c', command], {
      cwd: home,
      env: { PATH: bin, HOME: home, XDG_CONFIG_HOME: join(root, 'xdg'), XDG_DATA_HOME: join(root, 'xdg') },
    });
    return run.stdout.toString().split('\n').find((line) => line.startsWith(`${key}=`));
  } finally {
    removeFixture(root);
  }
}

function supplies(tree, { unreadable = [] } = {}) {
  return (root) => {
    const sysfs = join(root, 'power_supply');
    if (tree) {
      mkdirSync(sysfs);
      for (const [name, files] of Object.entries(tree)) {
        mkdirSync(join(sysfs, name));
        for (const [file, value] of Object.entries(files)) writeFileSync(join(sysfs, name, file), `${value}\n`);
      }
      for (const path of unreadable) chmodSync(join(sysfs, path), 0o000);
    }
    return { '/sys/class/power_supply': sysfs };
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
  test.skipIf(!Bun.which('sh'))('reads ac from mains and battery supplies (skipped without sh)', () => {
    const ac = (tree, opts) => probeLine('ac', { setup: supplies(tree, opts) });
    expect(ac({})).toBe('ac=yes');
    expect(ac({ AC: { type: 'Mains', online: 0 } })).toBe('ac=yes');
    expect(ac({ AC: { type: 'Mains', online: 0 }, BAT0: { type: 'Battery', online: 1 } })).toBe('ac=no');
    expect(ac({ BAT0: { type: 'Battery' } })).toBe('ac=no');
    expect(ac({ AC: { type: 'Mains', online: 0 }, ADP1: { type: 'Mains', online: 1 }, BAT0: { type: 'Battery' } })).toBe(
      'ac=yes',
    );
    expect(ac(null)).toBe('ac=unknown');
  });

  for (const shell of FAILURE_SHELLS) {
    test(`ac reads unknown when enumeration or a read fails under ${shell}`, () => {
      const ac = (tree, opts, hide) => probeLine('ac', { shell, setup: supplies(tree, opts), hide });
      expect(ac({ BAT0: { type: 'Battery' } }, { unreadable: ['BAT0/type'] })).toBe('ac=unknown');
      expect(ac({ BAT0: { type: 'Battery' } }, { unreadable: ['BAT0'] })).toBe('ac=unknown');
      expect(ac({ AC: { type: 'Mains', online: 'maybe' } })).toBe('ac=unknown');
      expect(ac({ AC: { type: 'Mains' } })).toBe('ac=unknown');
      expect(ac({}, {}, ['find'])).toBe('ac=unknown');
    });

    test(`ardia.running separates absence from pgrep failure under ${shell}`, () => {
      const running = (fakes, hide) => probeLine('ardia.running', { shell, fakes, hide });
      expect(running({ pgrep: 'echo 0; exit 1' })).toBe('ardia.running=no');
      expect(running({ pgrep: 'echo 2; exit 0' })).toBe('ardia.running=yes');
      expect(running({ pgrep: 'echo "pgrep: bad" >&2; exit 2' })).toBe('ardia.running=unknown');
      expect(running({ pgrep: 'exit 3' })).toBe('ardia.running=unknown');
      expect(running({}, ['pgrep'])).toBe('ardia.running=unknown');
    });

    test(`display reads unknown when discovery fails under ${shell}`, () => {
      const display = (opts, hide) => probeLine('display', { shell, setup: displays(opts), hide });
      expect(display({})).toBe('display=no');
      expect(display({ missing: true })).toBe('display=no');
      expect(display({ unreadable: ['120'] })).toBe('display=unknown');
      expect(display({}, ['find'])).toBe('display=unknown');
    });
  }

  test.skipIf(!Bun.which('sh'))('display reads yes when a Wayland or X socket exists (skipped without sh)', async () => {
    const root = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'probe-sock-'));
    try {
      const runUser = join(root, 'run-user');
      mkdirSync(join(runUser, '1000'), { recursive: true });
      const server = Bun.listen({ unix: join(runUser, '1000', 'wayland-0'), socket: { data() {} } });
      try {
        const line = probeLine('display', { replace: { '/run/user': runUser, '/tmp/.X11-unix': join(root, 'none') } });
        expect(line).toBe('display=yes');
      } finally {
        server.stop(true);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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
