import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, chownSync, lstatSync, mkdirSync, readdirSync, readFileSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import {
  PROFILE, STATE, contextFiles,
} from '../../src/context-files.js';
import { observeInventory } from '../../src/context-inventory.js';
import { runContext } from '../../src/context.js';
import { makeTempRoot } from './helpers.js';

const core = `${PROFILE}/core.md`;
const hosts = `${PROFILE}/hosts`;
const modules = `${PROFILE}/modules`;
let home;

beforeEach(() => {
  home = makeTempRoot('axstack-context-directories-');
  mkdirSync(`${home}/${PROFILE}`, { recursive: true });
  writeFileSync(`${home}/${core}`, 'Core rule.\n');
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function snapshot(path = home) {
  const stat = lstatSync(path, { bigint: true });
  const contents = stat.isDirectory()
    ? readdirSync(path).sort()
      .map(name => [name, snapshot(`${path}/${name}`)])
    : readFileSync(path);
  return [stat.ino, stat.mode, stat.gid, stat.ctimeNs, contents];
}

const targets = ['.claude', '.config', '.local/state', STATE, hosts];
for (const path of targets) {
  for (const mode of [0o2755, 0o1755]) {
    const octal = mode.toString(8);
    test(`install holds before writes for ${path} at ${octal}`, () => {
      mkdirSync(`${home}/${path}`, { recursive: true });
      // Use chmod, because Bun 1.3.14 strips special bits in chmodSync.
      const chmod = Bun.spawnSync(
        ['chmod', octal, `${home}/${path}`], { timeout: 5000 },
      );
      expect(chmod.exitCode).toBe(0);
      expect(lstatSync(`${home}/${path}`).mode & 0o7777).toBe(mode);
      const before = snapshot();
      const preview = runContext(
        home, 'install', false, undefined, 'io',
      );
      const previewUnchanged = Bun.deepEquals(snapshot(), before, true);
      const apply = runContext(home, 'install', true, undefined, 'io');
      expect({
        preview: preview.action,
        previewUnchanged,
        apply: apply.action,
        applyUnchanged: Bun.deepEquals(snapshot(), before, true),
      }).toEqual({
        preview: 'held', previewUnchanged: true,
        apply: 'held', applyUnchanged: true,
      });
    });
  }
}

test('inventory records exact images and sync members', () => {
  const primaryGid = process.getegid();
  const gid = process.getgroups().find(group => group !== primaryGid)
    ?? primaryGid;
  mkdirSync(`${home}/${modules}`);
  chownSync(`${home}/${modules}`, process.geteuid(), gid);
  chmodSync(`${home}/${modules}`, 0o751);
  writeFileSync(`${home}/${PROFILE}/extra`, '');
  chownSync(`${home}/${core}`, process.geteuid(), gid);
  chmodSync(`${home}/${core}`, 0o640);
  const paths = [core, `${PROFILE}/legacy.md`];
  const dirs = [modules, hosts];
  const files = contextFiles(home);
  const observed = observeInventory(files, paths, dirs, true);
  expect(observed.files).toEqual(new Map([
    [core, { text: 'Core rule.\n', mode: 0o640, gid }],
    [paths[1], null],
  ]));
  expect(observed.dirs).toEqual(new Map([
    [modules, { mode: 0o751, gid }],
    [hosts, null],
  ]));
  expect(observed.listings).toEqual(new Map([
    [PROFILE, ['core.md', 'extra', 'modules']],
    [modules, []],
  ]));

  mkdirSync(`${home}/${hosts}`);
  writeFileSync(`${home}/${hosts}/.notes`, '');
  writeFileSync(`${home}/${hosts}/io.md`, '');
  writeFileSync(`${home}/${hosts}/\ufeffio.md`, '');
  const sync = observeInventory(contextFiles(home), [], [], true);
  expect(sync.listings.get(hosts)).toEqual([
    '.notes', 'io.md', '\ufeffio.md',
  ]);
  const render = observeInventory(contextFiles(home), [], dirs, false);
  expect(render.listings.size).toBe(0);
});

test('sync holds on a source basename with invalid UTF-8', () => {
  mkdirSync(`${home}/${modules}`);
  const bad = Buffer.concat([Buffer.from(`${home}/${modules}/`),
    Buffer.from([0xff])]);
  writeFileSync(bad, '');
  expect(readdirSync(`${home}/${modules}`, { encoding: 'buffer' }))
    .toEqual([Buffer.from([0xff])]);
  expect(() => observeInventory(contextFiles(home), [], [], true))
    .toThrow(`Cannot safely observe ${modules}`);
});

test('inventory records HOME only as a directory image', () => {
  const mode = 0o750;
  chmodSync(home, mode);
  const files = contextFiles(home);
  const observed = observeInventory(files, [], [''], false);
  expect(observed.dirs).toEqual(new Map([
    ['', { mode, gid: lstatSync(home).gid }],
  ]));
  expect(observed.listings.size).toBe(0);
  expect(() => observeInventory(files, [''], [], false))
    .toThrow(/^unsafe context input$/);
  for (const bad of ['/.config', '.config//axstack', '.config/']) {
    expect(() => observeInventory(files, [bad], [], false))
      .toThrow(/^unsafe context input$/);
    expect(() => observeInventory(files, [], [bad], false))
      .toThrow(/^unsafe context input$/);
  }
});

test('inventory safely reports redirected and invalid requests', () => {
  symlinkSync('..', `${home}/${hosts}`);
  const files = contextFiles(home);
  expect(() => observeInventory(files, [], [], true))
    .toThrow(`Cannot safely observe ${hosts}`);
  expect(() => observeInventory(files, [], [hosts], false))
    .toThrow(`Cannot safely observe ${hosts}`);
  expect(() => observeInventory(files, ['../private\nfile'], [], false))
    .toThrow(/^unsafe context input$/);
});
