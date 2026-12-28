import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { BUN_BIN, makeTempRoot, runCli } from './helpers.js';

const cli = join(import.meta.dir, '../../bin/axstack.js');
function fixture() {
  const home = makeTempRoot('voa-');
  const settings = join(home, 'desktop-settings.json');
  const frontend = join(home, 'web');
  const run = (args, expectFail = false) =>
    runCli(cli, ['voa', ...args], {
      env: { HOME: home },
      unset: ['AXSTACK_VOA_DIR'],
      expectFail,
    }).out;
  return { home, settings, frontend, run };
}

test('VOA is dormant until an explicit report directory is selected', () => {
  const { home, run } = fixture();
  expect(run(['--help'])).toContain('AXSTACK_VOA_DIR');
  expect(run(['week'], true)).toContain('state-dir');
  expect(run(['status', '--state-dir', 'relative'], true)).toContain('absolute');
  expect(readdirSync(home).filter((entry) => entry !== '.bun')).toEqual([]);
});

test('read-only reporting works with local files and no optional weekly report', () => {
  const { home, run } = fixture();
  const file = join(home, 'snapshot.json');
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      at: Date.now(),
      feeds: { Demo: [] },
      slices: [],
      notes: [],
      gaps: [],
    }),
  );
  expect(JSON.parse(run(['list', '--json', '--state-dir', home]))).toEqual([]);
  expect(run(['dashboard', '--state-dir', home]).toLowerCase()).toContain('<!doctype html>');
  expect(run(['list', '--state-dir', home, '--extra'], true)).toContain('Unknown');
  expect(run(['week', '--state-dir', home], true)).not.toContain('Demo');
  expect(readdirSync(home).filter((entry) => entry !== '.bun')).toEqual(['snapshot.json']);
});

test('VOA help lists only available commands', () => {
  const help = fixture().run(['--help']);
  expect(help).toContain('axstack voa disable --settings FILE');
  expect(help).not.toMatch(/axstack voa (release|verify|install|enable)\b/);
});

for (const command of ['release', 'verify', 'install', 'enable']) {
  test(`retired ${command} always gives rollback and report guidance without writing`, () => {
    const { home, settings, frontend } = fixture();
    mkdirSync(frontend);
    const index = join(frontend, 'index.html');
    writeFileSync(index, 'test');
    writeFileSync(settings, '{}');
    const flags = {
      release: ['--json'],
      verify: ['--frontend', frontend],
      install: ['--frontend', frontend, '--settings', settings],
      enable: ['--settings', settings, '--frontend', frontend],
    };
    for (const args of [flags[command], [], ['--help'], ['--unknown']]) {
      const result = Bun.spawnSync([BUN_BIN, cli, 'voa', command, ...args], { env: { HOME: home } });
      expect(result.exitCode).not.toBe(0);
      expect(result.stdout.toString()).toBe('');
      const error = result.stderr.toString();
      expect(error).toContain('Axstack Now for T3 Desktop is retired');
      expect(error).toContain('Close T3 Desktop');
      expect(error).toContain('axstack voa disable --settings FILE');
      expect(error).toContain('earlier desktop setting');
      expect(error).toContain('axstack voa dashboard');
      expect(error).toContain('offline report');
      expect(readFileSync(settings, 'utf8')).toBe('{}');
      expect(readFileSync(index, 'utf8')).toBe('test');
      expect(readdirSync(frontend)).toEqual(['index.html']);
      expect(
        readdirSync(home)
          .filter((entry) => entry !== '.bun')
          .sort(),
      ).toEqual(['desktop-settings.json', 'web']);
    }
  });
}

test('dashboard rejects corrupt reports instead of masking stale or missing coverage', () => {
  const { home, run } = fixture();
  const args = ['dashboard', '--state-dir', home];
  const snapshot = { at: Date.now(), feeds: {}, slices: [] };
  for (const change of [{ at: '2020-01-01' }, { gaps: {} }]) {
    writeFileSync(join(home, 'snapshot.json'), JSON.stringify({ ...snapshot, ...change }));
    run(args, true);
  }
  writeFileSync(join(home, 'snapshot.json'), JSON.stringify(snapshot));
  for (const report of [null, { at: '2020-01-01', goals: [], blockers: [] }]) {
    writeFileSync(join(home, 'week.json'), JSON.stringify(report));
    run(args, true);
  }
});

test('both views count anonymous tickets separately and accept sparse week details', () => {
  const { home, run } = fixture();
  const args = ['--state-dir', home];
  const at = Date.now();
  const ticket = { id: 'TEST-1', done: true };
  writeFileSync(join(home, 'snapshot.json'), JSON.stringify({ at, feeds: {}, slices: [] }));
  writeFileSync(
    join(home, 'week.json'),
    JSON.stringify({
      at,
      plan: 'Plan',
      cycle: 'Cycle',
      start: 'Mon',
      end: 'Sun',
      goals: [{ title: 'Ship', owner: 'Jo', tickets: [ticket, ticket, { done: false }, { done: true }] }],
      blockers: [{ id: 'TEST-2', since: at - 8 * 3600000, owner: 'Jo' }],
    }),
  );
  expect(run(['week', ...args])).toContain('2/3');
  const html = run(['dashboard', ...args]);
  expect(html).toContain('2/3 tickets done');
  expect(html).toContain('TEST-2');
  expect(html).not.toContain('undefined');
});
