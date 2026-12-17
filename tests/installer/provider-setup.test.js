import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { makeTempRoot } from './helpers.js';

let home, template, settings, binary, target, original;
const instance = driver => ({ driver, enabled: true, config: { optIn: false } });
const put = (path, data) => writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
const read = () => readFileSync(settings, 'utf8');

beforeEach(() => {
  home = makeTempRoot();
  template = `${home}/.config/axstack/harness/providers.json`;
  settings = `${home}/.t3/userdata/settings.json`;
  binary = `${home}/bin/vendor`;
  target = `${home}/lib/vendor`;
  for (const dir of ['.config/axstack/harness', '.t3/userdata', 'bin', 'lib', 'shims']) {
    mkdirSync(`${home}/${dir}`, { recursive: true });
  }
  writeFileSync(target, '#!/bin/sh\ntouch "$HOME/ran"\n', { mode: 0o700 });
  symlinkSync('../lib/vendor', binary);
  put(template, { codex: binary });
  original = { nested: ['hidden-value', null], providerInstances: {
    'hidden-id': instance('codex'), other: { ...instance('other'), enabled: false },
  } };
  put(settings, original);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(code, ...args) {
  const cli = [process.execPath, `${import.meta.dir}/../../bin/axstack.js`];
  const result = Bun.spawnSync([...cli, 'providers', ...args], {
    env: { HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, timeout: 5000,
  });
  const output = result.stdout.toString() + result.stderr.toString();
  expect(output).not.toContain(home);
  expect(output).not.toContain('hidden-');
  expect(readdirSync(home)).not.toContain('ran');
  expect(result.exitCode).toBe(code);
  return output;
}
const apply = (code = 2) => JSON.parse(run(code, 'install', '--apply', '--json')).action;

test('help and invalid arguments never expose input or change settings', () => {
  expect(run(0, '--help')).toContain('--apply');
  for (const args of [['doctor', '--apply'], ['install', '--json', '--json'], ['hidden-arg'], []]) {
    run(1, ...args);
  }
  expect(JSON.parse(read())).toEqual(original);
});

test('missing profile skips even unsafe settings', () => {
  rmSync(template);
  chmodSync(settings, 0o644);
  expect(apply(0)).toBe('skipped');
  expect(JSON.parse(run(0, 'doctor', '--json')).action).toBe('skipped');
});

test('preview, doctor, fill only absent paths once and preserve ownership', () => {
  put(template, { codex: binary, antigravity: target, claudeAgent: binary });
  original.providerInstances.second = instance('antigravity');
  original.providerInstances.third = instance('claudeAgent');
  original.providerInstances.third.config.binaryPath = binary;
  put(settings, original);
  const before = lstatSync(settings);
  expect(JSON.parse(run(0, 'install', '--json')).action).toBe('preview');
  expect(run(2, 'doctor')).toContain('missing');
  expect(lstatSync(settings).ino).toBe(before.ino);
  expect(apply(0)).toBe('applied');
  original.providerInstances['hidden-id'].config.binaryPath = binary;
  original.providerInstances.second.config.binaryPath = target;
  expect(JSON.parse(read())).toEqual(original);
  const after = lstatSync(settings);
  for (const key of ['uid', 'gid', 'mode']) expect(after[key]).toBe(before[key]);
  expect(run(0, 'doctor')).toContain('current');
  expect(apply(0)).toBe('current');
  expect(lstatSync(settings).ino).toBe(after.ino);
  expect(readdirSync(`${home}/.t3/userdata`)).toEqual(['settings.json']);
});

test('one disabled, ambiguous, absent or conflicting binding blocks every change', () => {
  put(template, { codex: binary, antigravity: target });
  const extra = instance('antigravity');
  for (const entries of [{}, { a: { ...extra, enabled: false } }, { a: extra, b: extra },
    { a: extra, b: { ...extra, enabled: false } }, { a: { ...extra, config: null } },
    ...[binary, '', null].map(binaryPath => ({ a: { ...extra, config: { binaryPath } } }))]) {
    put(settings, { providerInstances: { ...original.providerInstances, ...entries } });
    const before = read();
    expect(apply()).toBe('held');
    expect(read()).toBe(before);
  }
});

test('reject unsafe executables and malformed maps', () => {
  const shim = `${home}/shims/vendor`;
  symlinkSync(target, shim);
  for (const map of [[], {}, { other: binary }, { codex: [binary] }, { codex: binary, extra: true },
    ...['vendor', home, shim, binary + ' --arg', target + '$VAR'].map(codex => ({ codex }))]) {
    put(template, map);
    apply();
  }
  put(template, { codex: binary });
  for (const mode of [0o600, 0o777, 0o770]) {
    chmodSync(target, mode);
    apply();
  }
  chmodSync(target, 0o700);
  rmSync(shim);
  renameSync(target, shim);
  apply();
  symlinkSync(shim, target);
  apply();
  expect(JSON.parse(read())).toEqual(original);
});

test('reject duplicate keys, rounded numbers and invalid JSON without rewriting', () => {
  for (const suffix of ['"n":9007199254740993', '"n":1,"n":2', '"n":']) {
    const text = JSON.stringify(original).slice(0, -1) + ',' + suffix + '}';
    writeFileSync(settings, text);
    apply();
    expect(read()).toBe(text);
  }
});

for (const name of ['template', 'settings']) {
  test(`reject linked or unsafe ${name}`, () => {
    const file = name === 'template' ? template : settings;
    chmodSync(file, name === 'template' ? 0o666 : 0o644);
    apply();
    chmodSync(file, 0o600);
    const copy = `${home}/copy`;
    linkSync(file, copy);
    apply();
    rmSync(file);
    symlinkSync(copy, file);
    apply();
    expect(JSON.parse(read())).toEqual(original);
  });
}

test('recheck every input identity after staging and discard the temporary file on failure', async () => {
  const { setupProviders } = await import('../../src/provider-setup.js');
  for (const file of [template, settings, target, binary]) {
    const result = setupProviders(home, true, () => {
      renameSync(file, file + '.old');
      if (file === binary) symlinkSync('../lib/vendor', file);
      else writeFileSync(file, readFileSync(file + '.old'), { mode: lstatSync(file + '.old').mode });
    });
    expect(result.action).toBe('held');
    rmSync(file + '.old');
    expect(JSON.parse(read())).toEqual(original);
    expect(readdirSync(`${home}/.t3/userdata`)).toEqual(['settings.json']);
  }
});

test('reject command syntax even when a file with that name exists', () => {
  for (const suffix of [' --flag', ' argument', '$VAR', ';arg', '`arg`']) {
    symlinkSync(target, binary + suffix);
    put(template, { codex: binary + suffix });
    apply();
  }
});

for (const kind of ['shims', 'writable', 'parent']) {
  test(`reject an intermediate ${kind} hop even when the final binary is safe`, () => {
    const dir = `${home}/${kind}`;
    mkdirSync(dir, { recursive: true });
    if (kind !== 'shims') chmodSync(dir, 0o777);
    if (kind !== 'parent') symlinkSync('../lib/vendor', `${dir}/middle`);
    rmSync(binary);
    symlinkSync(kind === 'parent' ? '../parent/../lib/vendor' : `../${kind}/middle`, binary);
    expect(apply()).toBe('held');
    expect(JSON.parse(read())).toEqual(original);
  });
}

test('recheck intermediate links even when swapping them retains the same target', async () => {
  const { setupProviders } = await import('../../src/provider-setup.js');
  const middle = `${home}/bin/middle`;
  symlinkSync('../lib', middle);
  rmSync(binary);
  symlinkSync('middle/vendor', binary);
  expect(setupProviders(home, false).action).toBe('preview');
  const result = setupProviders(home, true, () => {
    renameSync(middle, middle + '.old');
    symlinkSync('../lib', middle);
  });
  expect(result.action).toBe('held');
  expect(JSON.parse(read())).toEqual(original);
  expect(apply(0)).toBe('applied');
});

test('hold on a redirected T3 home without changing the default settings', () => {
  const cli = [process.execPath, `${import.meta.dir}/../../bin/axstack.js`];
  const result = Bun.spawnSync([...cli, 'providers', 'install', '--apply', '--json'], {
    env: { HOME: home, T3CODE_HOME: `${home}/other`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
  });
  expect(result.exitCode).toBe(2);
  expect(JSON.parse(read())).toEqual(original);
});

test('provider help works for either verb only when used alone', () => {
  for (const verb of ['install', 'doctor']) {
    expect(run(0, verb, '--help')).toContain('--apply');
    run(1, verb, '--help', '--apply');
  }
});

test('compiled provider setup distinguishes safe, cyclic and shim chains', () => {
  const out = `${home}/cli`;
  const built = Bun.spawnSync([process.execPath, 'build', '--compile',
    `${import.meta.dir}/../../bin/axstack-aot.js`, '--outfile', out]);
  expect(built.exitCode).toBe(0);
  const check = () => Bun.spawnSync([out, 'providers', 'install', '--apply', '--json'],
    { env: { HOME: home }, timeout: 5000 }).exitCode;
  const middle = `${home}/bin/middle`;
  symlinkSync(target, `${home}/shims/vendor`);
  symlinkSync('../shims/vendor', middle);
  rmSync(binary);
  symlinkSync(middle, binary);
  expect(check()).toBe(2);
  rmSync(middle);
  symlinkSync('vendor', middle);
  expect(check()).toBe(2);
  expect(JSON.parse(read())).toEqual(original);
  rmSync(middle);
  symlinkSync(target, middle);
  expect(check()).toBe(0);
  expect(JSON.parse(read()).providerInstances['hidden-id'].config.binaryPath).toBe(binary);
}, 30000);
