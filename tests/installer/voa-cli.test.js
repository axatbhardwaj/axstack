import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempRoot, runCli } from './helpers.js';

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

test('desktop switch is reversible and preserves unrelated changes', () => {
  const { settings, frontend, run } = fixture();
  const args = ['--settings', settings, '--frontend', frontend];
  const initial = { customFrontend: { directory: '/old' }, theme: 'dark' };
  const read = () => JSON.parse(readFileSync(settings, 'utf8'));
  writeFileSync(settings, JSON.stringify(initial));
  mkdirSync(frontend);
  expect(run(['enable', ...args], true)).toContain('nonempty index.html');
  expect(read()).toEqual(initial);
  writeFileSync(join(frontend, 'index.html'), '<!doctype html>');
  run(['enable', ...args]);
  run(['enable', ...args]);
  expect(read().customFrontend).toEqual({ directory: frontend });
  writeFileSync(settings, JSON.stringify({ ...read(), theme: 'light' }));
  run(['disable', '--settings', settings]);
  expect(read()).toEqual({ ...initial, theme: 'light' });
});

test('refuse to overwrite a manually changed frontend on rollback', () => {
  const { home, settings, frontend, run } = fixture();
  mkdirSync(frontend);
  writeFileSync(join(frontend, 'index.html'), '<!doctype html>');
  writeFileSync(settings, '{}');
  run(['enable', '--settings', settings, '--frontend', frontend]);
  const edited = '{"customFrontend":{"directory":"/manual"}}';
  writeFileSync(settings, edited);
  run(['disable', '--settings', settings], true);
  expect(readFileSync(settings, 'utf8')).toBe(edited);
  expect(existsSync(join(home, '.t3'))).toBe(false);
});

test('desktop rollback distinguishes absent and null bindings and leaves no receipt', () => {
  for (const prior of [{}, { customFrontend: null }]) {
    const { settings, frontend, run } = fixture();
    mkdirSync(frontend);
    writeFileSync(join(frontend, 'index.html'), 'test');
    writeFileSync(settings, JSON.stringify(prior));
    run(['enable', '--settings', settings, '--frontend', frontend]);
    run(['disable', '--settings', settings]);
    expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual(prior);
    expect(existsSync(settings + '.voa.json')).toBe(false);
  }
});

test('desktop saves the exact real directory T3 checks when starting up', () => {
  const { settings, frontend, run } = fixture();
  mkdirSync(frontend);
  writeFileSync(join(frontend, 'index.html'), 'test');
  writeFileSync(settings, '{}');
  run(['enable', '--settings', settings, '--frontend', frontend + '/']);
  run(['enable', '--settings', settings, '--frontend', frontend]);
  symlinkSync(frontend, frontend + '-link');
  run(['enable', '--settings', settings, '--frontend', frontend + '-link/'], true);
  expect(JSON.parse(readFileSync(settings, 'utf8')).customFrontend.directory).toBe(frontend);
  run(['disable', '--settings', settings]);
});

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
