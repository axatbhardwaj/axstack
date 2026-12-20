import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createLauncher } from '../../skills/axstack/sandbox/launcher.js';
import { inspectEvidence } from '../../skills/axstack/scripts/evidence-inspector.js';
import { fixture, planners } from './sandbox-launcher-fixture.js';

const temporary = realpathSync(mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/sandbox-adoption-`));
afterAll(() => rmSync(temporary, { recursive: true }));

const maintenanceLock = '.git/objects/maintenance.lock';

function cloneInventory(repo, readEntry = readFileSync) {
  return readdirSync(repo, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).flatMap(entry => {
      const path = `${entry.parentPath}/${entry.name}`;
      try {
        return [[path, readEntry(path).toString('base64')]];
      } catch (error) {
        // Git can remove this lock between listing the directory and reading it.
        if (path === `${repo}/${maintenanceLock}` && error.code === 'ENOENT') return [];
        throw error;
      }
    }).sort((a, b) => a[0].localeCompare(b[0]));
}

test('clone inventory tolerates a disappearing Git maintenance lock and detects real changes', () => {
  const repo = `${temporary}/inventory`;
  mkdirSync(`${repo}/.git/objects`, { recursive: true });
  const lock = `${repo}/${maintenanceLock}`;
  const source = `${repo}/README`, head = `${repo}/.git/HEAD`;
  writeFileSync(source, 'source');
  writeFileSync(head, 'ref: refs/heads/main\n');
  const before = cloneInventory(repo);

  writeFileSync(lock, 'maintenance');
  expect(cloneInventory(repo, path => {
    if (path === lock) rmSync(path);
    return readFileSync(path);
  })).toEqual(before);
  expect(existsSync(lock)).toBe(false);

  writeFileSync(head, 'ref: refs/heads/next\n');
  const changedHead = cloneInventory(repo);
  expect(changedHead).not.toEqual(before);
  writeFileSync(source, 'changed source');
  expect(cloneInventory(repo)).not.toEqual(changedHead);
  expect(() => cloneInventory(repo, path => {
    if (path === source) rmSync(path);
    return readFileSync(path);
  })).toThrow(/ENOENT/);
});

test.each([
  ['.git/objects', 'other.lock'],
  ['.git', 'maintenance.lock'],
  ['nested/.git/objects', 'maintenance.lock'],
])('clone inventory reports a disappearing %s/%s', (directory, name) => {
  const repo = mkdtempSync(`${temporary}/nearby-lock-`);
  const lock = `${repo}/${directory}/${name}`;
  mkdirSync(`${repo}/${directory}`, { recursive: true });
  writeFileSync(lock, 'fixture lock');

  let failure;
  try {
    cloneInventory(repo, path => {
      if (path === lock) rmSync(path);
      return readFileSync(path);
    });
  } catch (error) {
    failure = error;
  }
  expect(failure?.code).toBe('ENOENT');
  expect(failure?.path).toBe(lock);
});

test('clone inventory includes a present maintenance lock and propagates its read error', () => {
  const repo = `${temporary}/present-lock`;
  const lock = `${repo}/${maintenanceLock}`;
  const contents = Buffer.from('fixture lock');
  mkdirSync(`${repo}/.git/objects`, { recursive: true });
  writeFileSync(lock, contents);
  expect(cloneInventory(repo)).toContainEqual([lock, contents.toString('base64')]);

  const denied = Object.assign(new Error('fixture read denied'), { code: 'EACCES', path: lock });
  let failure;
  try {
    cloneInventory(repo, path => {
      if (path === lock) throw denied;
      return readFileSync(path);
    });
  } catch (error) {
    failure = error;
  }
  expect(failure).toBe(denied);
});

test('held peer sandbox records a limitation without changing host clone or containers (fake runner)', async () => {
  const repo = `${temporary}/clone`; mkdirSync(repo);
  const git = (...args) => {
    // Commits start detached auto-maintenance, which races the inventory with maintenance.lock.
    const result = Bun.spawnSync(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'maintenance.auto=false',
      '-c', 'gc.auto=0', ...args], { cwd: repo });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  };
  git('init', '-q');
  writeFileSync(`${repo}/README`, 'tracked source'); writeFileSync(`${repo}/.gitignore`, 'ignored\n');
  git('add', '.'); git('-c', 'user.name=Fixture', '-c', 'user.email=f@x', 'commit', '-qm', 'fixture');
  writeFileSync(`${repo}/ignored`, 'ignored source'); writeFileSync(`${repo}/untracked`, 'untracked source');
  const before = cloneInventory(repo), containers = ['unrelated-container'], originalContainers = [...containers], calls = [];
  const input = fixture(); input.request.repo = repo;
  const launcher = createLauncher({ ...planners(), loadAssets: async () => input.assets,
    observeHost: async () => ({ ...input.host, hostname: 'wrong-host' }),
    execute: async argv => { calls.push(argv); containers.push('unexpected'); writeFileSync(`${repo}/README`, 'changed'); return { exitCode: 0 }; } });
  let limitation;
  try { await launcher.run({ plan: launcher.plan(input), evidenceDir: `${temporary}/evidence` }); }
  catch (error) { expect(error.sandboxHold).toBe(true); limitation = error.message; }
  expect(limitation).toMatch(/host/i);
  const report = inspectEvidence({ schemaVersion: 1, repository: input.request.repository,
    head: input.request.head, base: input.request.base, items: [], dispositions: [],
    review: { mode: 'peer', localTests: false, limitation, hold: 'host binding' } });
  expect(report.terms[0]).toMatchObject({ status: 'unknown', evidence: { limitation, hold: 'host binding' } });
  expect(cloneInventory(repo)).toEqual(before); expect(containers).toEqual(originalContainers); expect(calls).toEqual([]);
});
