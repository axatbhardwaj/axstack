import { expect, test } from 'bun:test';
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { BUN_BIN, makeTempRoot } from './helpers.js';

const ROOT = join(import.meta.dir, '../..');

test('installed axnet-load ignores project dotenv and preserves explicit settings', () => {
  const root = makeTempRoot('axnet-load-env-');
  const bin = join(root, 'bin');
  const home = join(root, 'home');
  const consumer = join(root, 'consumer');
  const clean = join(root, 'clean');
  const project = join(root, 'project');
  for (const dir of [bin, home, consumer, clean, project]) mkdirSync(dir);

  const env = { HOME: home, PATH: bin, TMPDIR: root, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
  symlinkSync(BUN_BIN, join(bin, 'bun'));
  const run = (command, cwd, overrides = {}) => {
    const result = Bun.spawnSync(command, { cwd, env: { ...env, ...overrides }, timeout: 10000 });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return result.stdout.toString();
  };
  run([BUN_BIN, '--config=/dev/null', 'pm', 'pack', '--destination', root], ROOT);
  const archive = readdirSync(root).find((name) => name.endsWith('.tgz'));
  expect(archive).toBeDefined();
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ dependencies: { axstack: `file:../${archive}` } }));
  run([BUN_BIN, '--config=/dev/null', 'install', '--ignore-scripts', '--registry', 'http://127.0.0.1:0'], consumer);

  // Only the fake shell is on PATH for probing. It ignores the probe command and prints fixed data.
  writeFileSync(join(bin, 'sh'), [
    '#!/bin/sh',
    'printf "%s\\n" "0.10 0.10 0.10 1/100 1" "MemTotal: 8388608 kB" "MemAvailable: 6291456 kB"',
    `printf "%s\\n" "\${AXSTACK_LOAD_FIXTURE_CPUS:-4}"`,
    'printf "%s\\n" "---IO---" "full avg10=0.00 avg60=0.00 avg300=0.00 total=0"',
    'printf "%s\\n" "---DISK1---" "10.0 0.0" "8 0 sda 1 0 0 0 1"',
    'printf "%s\\n" "---DISK2---" "11.0 0.0" "8 0 sda 1 0 0 0 1"',
    '',
  ].join('\n'), { mode: 0o700 });
  const host = 'fixture-local';
  const fleet = join(root, 'fleet.json');
  const routing = join(root, 'routing.json');
  writeFileSync(fleet, JSON.stringify({ hosts: [{ hostname: host }] }));
  writeFileSync(routing, JSON.stringify({ pool: [host] }));
  writeFileSync(join(project, '.env'), 'AXSTACK_LOAD_FIXTURE_CPUS=8\n');

  const installed = join(consumer, 'node_modules', '.bin', 'axnet-load');
  const command = [installed, '--json', '--fleet', fleet, '--routing', routing, '--local', host];
  const probeCpus = (cwd, overrides) => {
    const report = JSON.parse(run(command, cwd, overrides));
    expect(report.recommendation?.host).toBe(host);
    expect(report.hosts[0].probe).toBe('local');
    return report.hosts[0].cpus;
  };
  expect(probeCpus(clean)).toBe(4);
  expect(probeCpus(project, { AXSTACK_LOAD_FIXTURE_CPUS: '6' })).toBe(6);
  expect(probeCpus(project), 'project dotenv must not change probe input').toBe(4);
}, 20000);
