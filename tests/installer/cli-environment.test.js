import { beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { BUN_BIN, makeTempRoot } from './helpers.js';

const ROOT = join(import.meta.dir, '../..');

function run(argv, { cwd, env }, code = 0) {
  const result = Bun.spawnSync(argv, { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 40000 });
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  expect(result.exitCode, `${argv.join(' ')} in ${cwd}\n${stdout}${stderr}`).toBe(code);
  return { stdout, stderr };
}

for (const runtime of ['installed', 'compiled']) {
  describe(runtime, () => {
    const dir = makeTempRoot('axstack-cli-env-');
    let bin, clean, project, env, state, projectCache;
    beforeAll(() => {
      const home = join(dir, 'home');
      bin = join(dir, 'bin');
      clean = join(dir, 'clean');
      project = join(dir, 'project');
      state = join(dir, 'voa');
      projectCache = join(dir, 'project-cache');
      for (const path of [home, bin, clean, project, state]) mkdirSync(path, { mode: 0o700 });
      symlinkSync(BUN_BIN, join(bin, 'bun'));
      env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
      writeFileSync(join(state, 'snapshot.json'), '{"at":0,"slices":[]}\n');
      writeFileSync(join(project, '.env'), [
        `AXSTACK_VOA_DIR=${state}`,
        `T3CODE_HOME=${join(dir, 'redirected')}`,
        `XDG_CACHE_HOME=${projectCache}`,
        'AXSTACK_TEST_PROBE_CPUS=99',
      ].join('\n'));

      const build = { cwd: ROOT, env };
      if (runtime === 'installed') {
        const tarball = join(dir, 'axstack.tgz');
        run([BUN_BIN, 'pm', 'pack', '--ignore-scripts', '--filename', tarball], build);
        run([BUN_BIN, 'add', '--global', '--ignore-scripts', tarball], {
          cwd: clean,
          env: { ...env, BUN_INSTALL_GLOBAL_DIR: join(dir, 'global'), BUN_INSTALL_BIN: bin },
        });
      } else {
        const binary = join(bin, 'axstack');
        const built = run([BUN_BIN, 'run', 'build:aot', '--outfile', binary], build);
        expect(existsSync(binary), built.stdout + built.stderr).toBe(true);
        for (const alias of ['axstack-quota', 'axnet-load']) symlinkSync(binary, join(bin, alias));
      }
    }, 45000);

    test('VOA requires explicit state and gives the flag precedence over the environment', () => {
      const cmd = [join(bin, 'axstack'), 'voa', 'list', '--json'];
      for (const cwd of [clean, project]) {
        expect(run(cmd, { cwd, env }, 1).stderr).toContain('Set --state-dir or AXSTACK_VOA_DIR');
        expect(run(cmd, { cwd, env: { ...env, AXSTACK_VOA_DIR: state } }).stdout).toBe('[]\n');
        const overridden = { ...env, AXSTACK_VOA_DIR: join(dir, 'missing') };
        expect(run([...cmd, '--state-dir', state], { cwd, env: overridden }).stdout).toBe('[]\n');
      }
    });

    test('Desktop previews with a clean environment and holds for an explicit redirect or existing settings', () => {
      const cmd = [join(bin, 'axstack'), 'desktop', 'install', '--json'];
      const settings = join(env.HOME, '.t3/userdata/desktop-settings.json');
      for (const cwd of [clean, project]) {
        expect(JSON.parse(run(cmd, { cwd, env }).stdout).action).toBe('preview');
        const redirected = { ...env, T3CODE_HOME: join(dir, 'redirected') };
        expect(JSON.parse(run(cmd, { cwd, env: redirected }, 2).stdout).action).toBe('held');
      }
      expect(existsSync(join(env.HOME, '.t3'))).toBe(false);
      mkdirSync(join(env.HOME, '.t3/userdata'), { recursive: true, mode: 0o700 });
      const settingsBytes = '{"localEnvironmentEnabled":true}\n';
      writeFileSync(settings, settingsBytes, { mode: 0o600 });
      expect(JSON.parse(run([...cmd, '--apply'], { cwd: project, env }, 2).stdout).action).toBe('held');
      expect(readFileSync(settings, 'utf8')).toBe(settingsBytes);
    });

    for (const [command, subcommands] of [['axstack', ['quota']], ['axstack-quota', []]]) {
      test(`${[command, ...subcommands].join(' ')} uses only explicit or default cache paths`, () => {
        const cmd = [join(bin, command), ...subcommands, 'clear-hold', '--lab', 'openai', '--json'];
        const cache = join(env.HOME, '.cache/axstack/quota.json');
        rmSync(projectCache, { recursive: true, force: true });
        for (const cwd of [clean, project]) {
          rmSync(cache, { force: true });
          run(cmd, { cwd, env });
          expect(existsSync(cache), cwd).toBe(true);
          expect(existsSync(projectCache), cwd).toBe(false);
        }
        run(cmd, { cwd: project, env: { ...env, XDG_CACHE_HOME: join(dir, 'explicit-cache') } });
        expect(existsSync(join(dir, 'explicit-cache/axstack/quota.json'))).toBe(true);
      });
    }

    for (const [command, subcommands] of runtime === 'compiled' ? [['axstack', ['load']], ['axnet-load', []]] : [['axstack', ['load']]]) {
      test(`${[command, ...subcommands].join(' ')} keeps project settings out of its probe process`, () => {
        const fleet = join(dir, 'fleet.json');
        const routing = join(dir, 'routing.json');
        const probeBin = join(dir, 'probe-bin');
        mkdirSync(probeBin, { recursive: true });
        writeFileSync(fleet, '{"hosts":[{"hostname":"fixture-host"}]}\n');
        writeFileSync(routing, '{"pool":["fixture-host"]}\n');
        writeFileSync(join(probeBin, 'sh'), [
          '#!/bin/sh',
          `printf "%s\\n" "0 0 0 1/2 3" "MemTotal: 16777216 kB" "MemAvailable: 8388608 kB" "\${AXSTACK_TEST_PROBE_CPUS:-4}"`,
          '',
        ].join('\n'), { mode: 0o755 });
        const cmd = [join(bin, command), ...subcommands, '--fleet', fleet, '--routing', routing, '--local', 'fixture-host', '--json'];
        const probeEnv = { ...env, PATH: `${probeBin}:${env.PATH}` };
        for (const cwd of [clean, project]) {
          const output = run(cmd, { cwd, env: probeEnv }).stdout;
          expect(JSON.parse(output).hosts[0]).toMatchObject({ host: 'fixture-host', probe: 'local', cpus: 4 });
        }
        const explicit = run(cmd, { cwd: project, env: { ...probeEnv, AXSTACK_TEST_PROBE_CPUS: '6' } }).stdout;
        expect(JSON.parse(explicit).hosts[0].cpus).toBe(6);
      });
    }

    if (runtime === 'installed') {
      test('direct Bun invocation uses the caller’s Bun flags', () => {
        const cmd = [join(bin, 'axstack'), 'voa', 'list', '--json'];
        expect(run([BUN_BIN, ...cmd], { cwd: project, env }).stdout).toBe('[]\n');
        expect(run([BUN_BIN, '--no-env-file', ...cmd], { cwd: project, env }, 1).stderr)
          .toContain('Set --state-dir or AXSTACK_VOA_DIR');
      });
    }
  });
}
