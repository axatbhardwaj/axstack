import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { localHostname, parseHostCard } from '../../src/context-hosts.js';
import { parseObservation, PROBE } from '../../src/host-capabilities.js';
import { classify, FACT_TYPES, TASK_CLASSES } from '../../src/host-placement.js';
import { join } from '../../src/posixpath.js';
import { runHostCheck } from '../../skills/axstack/scripts/host-check.js';

const ROOT = realpathSync(join(import.meta.dir, '../..'));
const ENTRY = join(ROOT, JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).bin.axstack);
const BUN_BIN = process.execPath;
const tmpParent = Bun.env.TMPDIR && !Bun.env.TMPDIR.startsWith(Bun.env.HOME ?? '\0') ? Bun.env.TMPDIR : '/tmp';
const SCRATCH = realpathSync(mkdtempSync(join(tmpParent, 'axstack-host-sync-')));
chmodSync(SCRATCH, 0o700);
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

let counter = 0;

function makeHomeWithCard(host, { accepts, denies }) {
  const dir = join(SCRATCH, `sync-${++counter}`);
  const home = join(dir, 'home');
  const hostsDir = join(home, '.config/axstack/context/hosts');
  mkdirSync(hostsDir, { recursive: true, mode: 0o700 });
  for (const rel of ['', '.config', '.config/axstack', '.config/axstack/context', '.config/axstack/context/hosts']) {
    chmodSync(rel ? join(home, rel) : home, 0o700);
  }
  const cardText = [
    '---', `host: ${host}`, 'role: worker', 'summary: sync fixture host',
    `accepts: ${accepts.join(', ')}`, `denies: ${denies.join(', ')}`, '---',
    'Run `axstack host check --json` before asking Axat about host facts, because the local preflight can answer them directly.', '',
  ].join('\n');
  writeFileSync(join(hostsDir, `${host}.md`), cardText, { mode: 0o600 });
  return { dir, home, cardText };
}

function sampleProbeOutput({
  host = 'axat-vps', ardiaRunning = true, ardiaCli = true, display = true,
  kvm = false, gpu = false, cpus = 12, memTotal = 32000000, memAvailable = 16000000, chassis = '3',
} = {}) {
  return [
    `hostname=${host}`, `pgrep.rc=${ardiaRunning ? 0 : 1}`,
    `ardia.cli.f=${ardiaCli ? 0 : 1}`, `ardia.cli.x=${ardiaCli ? 0 : 1}`, `ardia.ready.rc=${ardiaCli ? 0 : 'skip'}`,
    'sock.run.rc=0', `sock.run.n=${display ? 1 : 0}`, 'sock.x11.rc=absent', 'sock.x11.n=0',
    `kvm.c=${kvm ? 0 : 1}`, `kvm.r=${kvm ? 0 : 1}`, `kvm.w=${kvm ? 0 : 1}`, `gpu.rc=${gpu ? 0 : 1}`,
    'lid=absent', `chassis=${chassis}`, `cpus=${cpus}`,
    `mem.total=MemTotal:       ${memTotal} kB`, `mem.available=MemAvailable:   ${memAvailable} kB`,
    'ps.ls=0', 'ps.end=ok', '',
  ].join('\n');
}

describe('host check sync with host-capabilities, context-hosts and host-placement (S4)', () => {

  test('probe facts match parseObservation and card denies override observed capabilities via classify', () => {
    const host = 'axat-vps';
    const { home, cardText } = makeHomeWithCard(host, { accepts: ['heavy-cpu', 'unattended'], denies: ['browser-test', 'teams-read', 'gpu'] });
    const parsedCard = parseHostCard(`${host}.md`, cardText);
    const rawProbe = sampleProbeOutput({ host, ardiaRunning: true, ardiaCli: true, display: true, kvm: false, gpu: true });
    const nowMs = 1_797_590_000_000;
    const expectedObs = parseObservation(rawProbe, { receivedAtMs: nowMs });
    const report = runHostCheck({
      home, env: { HOME: home, PATH: '' }, hostname: host, now: () => nowMs,
      runProbe: () => ({ ok: true, exitCode: 0, stdout: rawProbe }),
    });

    const cap = report.groups.capability;
    expect(cap.observation).toEqual(expectedObs);
    for (const factName of Object.keys(FACT_TYPES)) {
      const expected = expectedObs.facts[factName];
      const reported = cap.facts.find((f) => f.name === `probe.${factName}`);
      expect(reported, `missing probe.${factName}`).toBeDefined();
      expect(reported.status).toBe(expected.state === 'observed' ? 'pass' : 'unknown');
      expect(reported.value).toEqual(expected.state === 'observed' ? expected.value : null);
    }
    expect(cap.facts.find((f) => f.name === 'card.denies')).toMatchObject({ status: 'pass', value: ['browser-test', 'teams-read', 'gpu'] });

    for (const task of TASK_CLASSES) {
      expect(cap.placement[task]).toEqual(classify(JSON.stringify({ card: parsedCard, observation: expectedObs, task, nowMs })));
    }
    expect(cap.placement['browser-test']).toEqual({ state: 'excluded', reason: 'denied by host card' });
    expect(cap.placement['teams-read']).toEqual({ state: 'excluded', reason: 'denied by host card' });
    expect(cap.placement.gpu).toEqual({ state: 'excluded', reason: 'denied by host card' });
    expect(cap.placement['heavy-cpu']).toEqual({ state: 'eligible', reason: 'required facts observed' });
    expect(cap.placement.unattended).toEqual({ state: 'eligible', reason: 'required facts observed' });
    expect(cap.placement['android-emulator']).toEqual({ state: 'excluded', reason: 'not accepted by host card' });
  });

  test('host check and classify agree on teams-read for observed Work container counts', () => {
    const host = 'io';
    const { home, cardText } = makeHomeWithCard(host, { accepts: ['teams-read'], denies: ['gpu'] });
    const parsedCard = parseHostCard(`${host}.md`, cardText);
    const cli = join(home, '.local/share/ardia-gpui/ProgramsV3/cli/current/bin/ardia');
    mkdirSync(join(cli, '..'), { recursive: true, mode: 0o700 });
    const profiles = JSON.stringify([{ id: 'pid-1', name: 'Personal' }]);
    const nowMs = 1_797_590_000_000;
    const rawProbe = sampleProbeOutput({ host });
    for (const [names, expected] of [
      [['Work'], { state: 'eligible', reason: 'required facts observed' }],
      [['Shop'], { state: 'excluded', reason: 'container-access is false' }],
      [['Work', 'Work'], { state: 'unknown', reason: 'container-access is unknown' }],
    ]) {
      const containers = JSON.stringify({ profile: 'pid-1', containers: names.map((name, i) => ({ id: `c${i}`, name })) });
      writeFileSync(cli, [
        '#!/bin/sh',
        `if [ "$2" = profiles.list ]; then printf "%s" '${profiles}'; exit 0; fi`,
        `if [ "$2" = profiles.containers ]; then printf "%s" '${containers}'; exit 0; fi`,
        'exit 3', '',
      ].join('\n'), { mode: 0o755 });
      chmodSync(cli, 0o755);
      const report = runHostCheck({
        home, env: { HOME: home, PATH: '' }, hostname: host, now: () => nowMs, probeArdia: true,
        runProbe: () => ({ ok: true, exitCode: 0, stdout: rawProbe }),
      });
      const cap = report.groups.capability;
      expect(cap.placement['teams-read']).toEqual(expected);
      expect(classify(JSON.stringify({ card: parsedCard, observation: cap.observation, task: 'teams-read', nowMs }))).toEqual(expected);
    }
    // Without the flag the same fixture is never read.
    const skipped = runHostCheck({
      home, env: { HOME: home, PATH: '' }, hostname: host, now: () => nowMs,
      runProbe: () => ({ ok: true, exitCode: 0, stdout: rawProbe }),
    });
    expect(skipped.groups.capability.placement['teams-read']).toEqual({ state: 'unknown', reason: 'container-access is unknown' });
  });

  test('damaged probe output degrades every probe fact to unknown while card denies still apply', () => {
    const host = 'axat-vps';
    const { home } = makeHomeWithCard(host, { accepts: ['heavy-cpu'], denies: ['browser-test'] });
    const nowMs = 1_797_590_000_000;
    const damaged = `${sampleProbeOutput({ host })}extra=forged\n`;
    const report = runHostCheck({
      home, env: { HOME: home, PATH: '' }, hostname: host, now: () => nowMs,
      runProbe: () => ({ ok: true, exitCode: 0, stdout: damaged }),
    });
    const cap = report.groups.capability;
    expect(cap.observation).toEqual(parseObservation(damaged, { receivedAtMs: nowMs }));
    for (const factName of Object.keys(FACT_TYPES)) {
      expect(cap.facts.find((f) => f.name === `probe.${factName}`)?.status, factName).toBe('unknown');
    }
    expect(cap.placement['browser-test']).toEqual({ state: 'excluded', reason: 'denied by host card' });
    expect(cap.placement['heavy-cpu'].state).toBe('unknown');
  });

  test('live CLI execution matches real PROBE + parseObservation and surfaces local card denies', () => {
    const host = localHostname();
    expect(host).toBeTruthy();
    const { dir, home } = makeHomeWithCard(host, { accepts: ['heavy-cpu'], denies: ['browser-test', 'teams-read'] });
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true, mode: 0o700 });
    for (const [name, script] of [
      ['bun', `exec "${BUN_BIN}" "$@"`],
      ['git', 'echo "git version 2.47.0"'],
      ['gh', 'if [ "$1" = "api" ]; then echo fixtureuser; else echo "Logged in to github.com account fixtureuser"; fi; exit 0'],
      ['axstack', 'echo "axstack 5.0.0"'],
    ]) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
      chmodSync(join(bin, name), 0o755);
    }
    const liveProbe = Bun.spawnSync(['/bin/sh', '-c', PROBE], {
      env: { HOME: home, PATH: process.env.PATH, LC_ALL: 'C' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 10000,
    });
    expect(liveProbe.exitCode).toBe(0);
    const expected = parseObservation(liveProbe.stdout.toString(), { receivedAtMs: Date.now() });

    const res = Bun.spawnSync([BUN_BIN, ENTRY, 'host', 'check', '--json'], {
      cwd: ROOT, env: { HOME: home, PATH: `${bin}:${process.env.PATH}`, LC_ALL: 'C' },
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 15000,
    });
    expect(res.exitCode, res.stderr.toString()).toBe(0);
    const cap = JSON.parse(res.stdout.toString()).groups.capability;
    expect(cap.observation.host).toBe(expected.host);
    for (const key of ['ardia.running', 'ardia.cli', 'display', 'kvm', 'gpu', 'lid', 'ac', 'cpus', 'mem.total.kib']) {
      expect(cap.observation.facts[key].state, key).toBe(expected.facts[key].state);
      expect(cap.observation.facts[key].value, key).toEqual(expected.facts[key].value);
    }
    expect(cap.facts.find((f) => f.name === 'card.denies')?.value).toEqual(['browser-test', 'teams-read']);
    expect(cap.placement['browser-test']).toEqual({ state: 'excluded', reason: 'denied by host card' });
    expect(cap.placement['teams-read']).toEqual({ state: 'excluded', reason: 'denied by host card' });

    // When an executable ardia binary exists, host check skips `ardia methods` (never executes ardia) and reports probe.ardia.cli unknown.
    const ardiaDir = join(home, '.local/share/ardia-gpui/ProgramsV3/cli/current/bin');
    mkdirSync(ardiaDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(ardiaDir, 'ardia'), '#!/bin/sh\nprintf x > "$HOME/sync-ardia-ran"\nexit 0\n', { mode: 0o755 });
    chmodSync(join(ardiaDir, 'ardia'), 0o755);
    const withArdia = Bun.spawnSync([BUN_BIN, ENTRY, 'host', 'check', '--json'], {
      cwd: ROOT, env: { HOME: home, PATH: `${bin}:${process.env.PATH}`, LC_ALL: 'C' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 15000,
    });
    expect(withArdia.exitCode, withArdia.stderr.toString()).toBe(0);
    const withArdiaFacts = JSON.parse(withArdia.stdout.toString()).groups.capability.facts;
    expect(withArdiaFacts.find((f) => f.name === 'probe.ardia.cli')).toMatchObject({ status: 'unknown', value: null });
    expect(withArdiaFacts.find((f) => f.name === 'probe.container-access')).toMatchObject({ status: 'unknown', value: null });
    expect(() => readFileSync(join(home, 'sync-ardia-ran'))).toThrow();
  });
});
