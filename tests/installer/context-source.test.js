import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { runContext, runContextSync } from '../../src/context.js';
import { FILES, PROFILE } from '../../src/context-files.js';
import { localHostname } from '../../src/context-hosts.js';
import { SOURCE_STATE } from '../../src/context-journal.js';
import { LOCK, MANIFEST } from '../../src/context-state.js';
import {
  contextGhFixture, contextRevision, coreText, hostText, moduleText,
} from './context-gh-fixture.js';
import { makeTempRoot } from './helpers.js';

const cli = `${import.meta.dir}/../../bin/axstack.js`;
const older = '2'.repeat(40);
const newer = '3'.repeat(40);
const modulePath = 'modules/run-checks.md';
const profileSources = new Map([['core.md', coreText], [modulePath, moduleText]]);
const sources = new Map([
  ...profileSources,
  ['hosts/io.md', hostText],
  ['hosts/io-lab.md', hostText.replace('host: io', 'host: io-lab')],
]);
const hostname = localHostname();
const localCard = hostname && `hosts/${hostname}.md`;
const unknownHostLine = hostname
  ? `This host: unknown (no hosts/${hostname}.md).`
  : 'This host: unknown (hostname is not a valid card name).';
let root, home, bin, log, remote;

const file = path => `${home}/${path}`;
const read = path => readFileSync(file(path), 'utf8');
const mode = path => lstatSync(file(path)).mode & 0o777;

function put(path, text, permissions = 0o600) {
  const target = file(path);
  mkdirSync(target.slice(0, target.lastIndexOf('/')), {
    mode: 0o700, recursive: true,
  });
  writeFileSync(target, text, { mode: permissions });
}

function snapshot(path = home) {
  const stat = lstatSync(path, { bigint: true });
  return [stat.ino, stat.ctimeNs, stat.isDirectory() &&
    readdirSync(path).sort().map(name => snapshot(`${path}/${name}`))];
}

function command(...args) {
  const result = Bun.spawnSync([process.execPath, cli, 'context', ...args], {
    env: { HOME: home, PATH: bin, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    timeout: 10000,
  });
  const stdout = result.stdout.toString();
  const output = stdout + result.stderr.toString();
  for (const secret of [home, coreText.trim(), 'fixture-secret-payload']) {
    expect(output).not.toContain(secret);
  }
  return {
    code: result.exitCode, output,
    json: stdout.startsWith('{') ? JSON.parse(stdout) : undefined,
  };
}

function sync(...args) {
  return command('sync', '--json', ...args);
}

function expectReadOnly(expected, run) {
  const before = snapshot();
  const result = run();
  expect(result.code).toBe(expected);
  expect(snapshot()).toEqual(before);
  return result.json;
}

function installGh() {
  remote.installGh(bin, log);
}

function seedSources(profile = sources) {
  remote = contextGhFixture(home, profile);
  installGh();
  for (const [path, text] of profile) put(`${PROFILE}/${path}`, text, 0o644);
}

beforeEach(() => {
  root = makeTempRoot();
  home = `${root}/home`;
  bin = `${root}/bin`;
  log = `${root}/requests`;
  mkdirSync(home, { mode: 0o700 });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test('sync previews, adopts at 0600, renders four files and repeats without writes', () => {
  const profile = new Map(sources);
  if (localCard) profile.set(localCard, hostText.replace('host: io', `host: ${hostname}`));
  seedSources(profile);
  expect(expectReadOnly(0, sync)).toMatchObject({
    action: 'preview', revision: contextRevision,
    sources: expect.arrayContaining([{
      path: `${PROFILE}/core.md`, status: 'updated',
    }]),
  });
  expect(sync('--apply')).toMatchObject({
    code: 0, json: { action: 'applied', revision: contextRevision },
  });
  for (const path of profile.keys()) expect(mode(`${PROFILE}/${path}`)).toBe(0o600);
  for (const [path] of FILES) {
    const rendered = read(path);
    expect(rendered).toContain(coreText);
    expect(rendered).toContain('- io:');
    expect(rendered.indexOf('- io:')).toBeLessThan(rendered.indexOf('- io-lab:'));
    expect(rendered).toContain(hostname ? `${hostname} · desktop · Test host` : unknownHostLine);
  }
  expect(mode(SOURCE_STATE)).toBe(0o600);
  expect(expectReadOnly(0, () => sync('--apply')).action).toBe('unchanged');
  expect(expectReadOnly(2, () => command('doctor', '--json'))).toMatchObject({
    action: 'held',
    hostCard: hostname ? 'present' : 'missing',
    gaps: ['Context source: unknown', ...(hostname ? [] : ['Host card missing'])],
    source: { state: 'unknown', commit: contextRevision, canonical: null },
  });
});

test('doctor reads a synced matching card for an explicit valid hostname', () => {
  seedSources();
  expect(runContextSync({ home, hostname: 'io', run: remote.run, apply: true }).action)
    .toBe('applied');
  for (const [path] of FILES) expect(read(path)).toContain('io · desktop · Test host');
  const before = snapshot();
  expect(runContext(home, 'doctor', false, undefined, 'io')).toMatchObject({
    action: 'held', hostCard: 'present', gaps: ['Context source: unknown'],
    source: { state: 'unknown', commit: contextRevision, canonical: null },
    destinations: FILES.map(([path]) => ({ path, status: 'current' })),
  });
  expect(snapshot()).toEqual(before);
});

test('doctor holds a synced CLI profile missing the kernel hostname card', () => {
  const profile = new Map(sources);
  if (localCard) profile.delete(localCard);
  seedSources(profile);
  expect(sync('--apply').code).toBe(0);
  for (const [path] of FILES) expect(read(path)).toContain(unknownHostLine);
  rmSync(log);
  expect(expectReadOnly(2, () => command('doctor', '--json'))).toMatchObject({
    action: 'held', hostCard: 'missing', gaps: ['Context source: unknown', 'Host card missing'],
    source: { state: 'unknown', commit: contextRevision, canonical: null },
    destinations: FILES.map(([path]) => ({ path, status: 'current' })),
  });
  expect(existsSync(log)).toBeFalse();
});

test('older explicit revision removes tracked sources and can be reversed', () => {
  seedSources();
  expect(sync('--apply').code).toBe(0);
  remote.addRevision(older, new Map([['core.md', 'Older rules.\n']]));
  installGh();
  expect(sync('--revision', older, '--apply').code).toBe(0);
  expect(read(`${PROFILE}/core.md`)).toBe('Older rules.\n');
  expect(existsSync(file(`${PROFILE}/hosts`))).toBeFalse();
  expect(existsSync(file(`${PROFILE}/modules`))).toBeFalse();
  expect(JSON.parse(read(SOURCE_STATE))).toMatchObject({
    commit: older, previousCommit: contextRevision,
  });
  expect(command('doctor', '--json')).toMatchObject({
    code: 2, json: { hostCard: 'absent', source: {
      state: 'unknown', commit: older, canonical: null,
    } },
  });
  expect(sync('--apply').code).toBe(0);
  expect(read(`${PROFILE}/core.md`)).toBe(coreText);
});

test('source-only apply establishes the restore boundary using the v1 manifest', () => {
  seedSources();
  expect(command('install', '--apply').code).toBe(0);
  const oldManifest = JSON.parse(read(MANIFEST));
  expect(sync('--apply').code).toBe(0);
  remote.addRevision(newer, new Map(sources).set(modulePath,
    moduleText + 'New module body.\n'), { main: true });
  installGh();
  const outputs = FILES.map(([path]) => read(path));
  expect(sync('--apply').code).toBe(0);
  const manifest = JSON.parse(read(MANIFEST));
  expect(Object.keys(manifest)).toEqual(Object.keys(oldManifest));
  expect(manifest.version).toBe(1);
  expect(expectReadOnly(0, () => command('restore', '--apply', '--json')).action)
    .toBe('unchanged');
  expect(FILES.map(([path]) => read(path))).toEqual(outputs);
  expect(read(`${PROFILE}/${modulePath}`)).toContain('New module body.');
  expect(JSON.parse(read(SOURCE_STATE)).commit).toBe(newer);
});

for (const path of ['unexpected.txt', 'modules/extra.md', 'hosts/.extra']) {
  test(`sync seals source membership for adoption and a repeated apply: ${path}`, () => {
    seedSources();
    const extra = `${PROFILE}/${path}`;
    put(extra, 'fixture-secret-payload');
    for (const flags of [[], ['--apply']]) {
      expect(expectReadOnly(2, () => sync(...flags)).action).toBe('held');
    }
    rmSync(file(extra));
    expect(sync('--apply').code).toBe(0);
    put(extra, 'fixture-secret-payload');
    for (const flags of [[], ['--apply']]) {
      expect(expectReadOnly(2, () => sync(...flags)).action).toBe('held');
    }
    expect(command('doctor', '--json').json.source.state)
      .toBe('locally-modified');
  });
}

test('sync rejects local edits, nonregular sources and retained special modes', () => {
  seedSources();
  const core = `${PROFILE}/core.md`;
  put(core, 'fixture-secret-payload');
  expect(expectReadOnly(2, sync).action).toBe('held');
  put(core, coreText);
  expect(sync('--apply').code).toBe(0);
  rmSync(file(core));
  symlinkSync(file(`${PROFILE}/${modulePath}`), file(core));
  expect(expectReadOnly(2, () => sync('--apply')).action).toBe('held');
  rmSync(file(core));
  put(core, coreText);
  // Bun 1.3.14 strips special bits from chmodSync.
  expect(Bun.spawnSync(['chmod', '2700', file('.claude')]).exitCode).toBe(0);
  expect(lstatSync(file('.claude')).mode & 0o7777).toBe(0o2700);
  expect(expectReadOnly(2, sync).action).toBe('held');
});

test('doctor uses local evidence in order without calling gh', () => {
  seedSources(profileSources);
  const doctor = () => command('doctor', '--json');
  expect(doctor().json.source.state).toBe('pending-render');
  expect(existsSync(log)).toBeFalse();
  expect(command('install', '--apply').code).toBe(0);
  expect(doctor()).toMatchObject({
    code: 0, json: { hostCard: 'absent', source: { state: 'unmanaged' } },
  });
  expect(existsSync(log)).toBeFalse();
  expect(sync('--apply').code).toBe(0);
  rmSync(log);
  expect(doctor()).toMatchObject({
    code: 2, json: { source: { state: 'unknown', canonical: null } },
  });
  const core = `${PROFILE}/core.md`;
  put(core, 'fixture-secret-payload');
  expect(doctor().json.source.state).toBe('locally-modified');
  mkdirSync(file(LOCK), { mode: 0o700 });
  expect(doctor().json.source.state).toBe('interrupted');
  expect(existsSync(log)).toBeFalse();
  rmSync(file(LOCK), { recursive: true });
  put(core, coreText);
  rmSync(file(FILES[0][0]));
  expect(doctor().json.source.state).toBe('pending-render');
  expect(existsSync(log)).toBeFalse();
});

test('doctor holds unknown on a synced home when fixture main advances', () => {
  seedSources(profileSources);
  expect(sync('--apply').code).toBe(0);
  expect(JSON.parse(read(SOURCE_STATE)).commit).toBe(contextRevision);
  remote.addRevision(newer, new Map(profileSources).set('core.md', 'New rules.\n'), {
    main: true,
  });
  installGh();
  rmSync(log);
  const report = expectReadOnly(2, () => command('doctor', '--json'));
  expect(report).toMatchObject({
    action: 'held',
    hostCard: 'absent',
    source: { state: 'unknown', commit: contextRevision, canonical: null },
    destinations: FILES.map(([path]) => ({ path, status: 'current' })),
  });
  expect(existsSync(log)).toBeFalse();
});

test('doctor holds unknown on a damaged sync record', () => {
  seedSources();
  expect(sync('--apply').code).toBe(0);
  put(SOURCE_STATE, 'fixture-secret-payload');
  rmSync(log);
  const report = expectReadOnly(2, () => command('doctor', '--json'));
  expect(report.source).toEqual({ state: 'unknown', commit: null, canonical: null });
  expect(existsSync(log)).toBeFalse();
});

test('recover is read-only by default and can clear an old empty lock', () => {
  mkdirSync(file(LOCK), { recursive: true, mode: 0o700 });
  const past = new Date(Date.now() - 61000);
  utimesSync(file(LOCK), past, past);
  expect(expectReadOnly(0, () => command('recover', '--json')))
    .toEqual({ action: 'preview', recovery: 'clear-lock', gaps: [] });
  expect(command('recover', '--apply', '--json').json.action).toBe('cleared');
  expect(existsSync(file(LOCK))).toBeFalse();
});

test('context help describes sync and recover and rejects invalid flags', () => {
  const help = command('--help');
  expect(help.code).toBe(0);
  expect(help.output).toContain('context sync [--revision <sha>]');
  expect(help.output).toContain('context recover');
  for (const args of [
    ['sync', '--revision'], ['sync', '--revision', 'main'],
    ['recover', '--offline'], ['doctor', '--apply'],
    ['install', '--revision', older], ['sync', '--json', '--json'],
  ]) expect(command(...args).code).toBe(1);
  expect(existsSync(log)).toBeFalse();
});

test('root help lists sync and recover beside the existing context verbs', () => {
  const result = Bun.spawnSync([process.execPath, cli, '--help'], {
    env: { HOME: home, PATH: bin, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain(
    'axstack context install|doctor|uninstall|restore  See context --help.\n' +
    '  axstack context sync|recover  See context --help.',
  );
});

test('adoption lists every validated differing path without contents or writes', () => {
  seedSources();
  const changed = `${PROFILE}/core.md`;
  const missing = `${PROFILE}/${modulePath}`;
  const extra = `${PROFILE}/modules/extra.md`;
  put(changed, 'fixture-secret-payload');
  put(extra, 'fixture-secret-payload');
  rmSync(file(missing));
  for (const flags of [[], ['--apply']]) {
    const report = expectReadOnly(2, () => sync(...flags));
    expect(report.action).toBe('held');
    expect(report.gaps).toEqual(expect.arrayContaining([
      `Differs from target: ${changed}`,
      `Differs from target: ${missing}`,
      `Differs from target: ${extra}`,
    ]));
  }
  put(`${PROFILE}/modules/fixture-secret-payload.txt`, 'extra content');
  const report = expectReadOnly(2, sync);
  expect(report.gaps).toEqual([
    'Cannot safely inventory context sources or destination directories',
  ]);
});
