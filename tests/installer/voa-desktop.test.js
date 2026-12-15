import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { switchFrontend } from '../../src/voa-desktop.js';
import { makeTempRoot } from './helpers.js';

function setup() {
  const root = makeTempRoot('voa-desktop-');
  const settings = join(root, 'desktop-settings.json');
  const receipt = settings + '.voa.json';
  function build(name) {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'index.html'), 'test');
    return dir;
  }
  const install = (dir) => switchFrontend(settings, dir, { managed: true });
  const read = () => JSON.parse(readFileSync(settings, 'utf8'));
  return { settings, receipt, install, read, first: build('first'), next: build('next') };
}

test('reinstall leaves an identical unowned frontend and settings untouched', () => {
  const { settings, receipt, install, first } = setup();
  const original = JSON.stringify({ customFrontend: { directory: first } });
  writeFileSync(settings, original);
  install(first);
  expect(readFileSync(settings, 'utf8')).toBe(original);
  expect(existsSync(receipt)).toBe(false);
});

test('automatic setup leaves manual choices and extra frontend options alone', () => {
  const { settings, receipt, install, first, next } = setup();
  for (const customFrontend of [{ directory: next }, { directory: first, extra: true }]) {
    const original = JSON.stringify({ customFrontend });
    writeFileSync(settings, original);
    expect(() => install(first)).toThrow('frontend');
    expect(readFileSync(settings, 'utf8')).toBe(original);
    expect(existsSync(receipt)).toBe(false);
  }
});

test('managed upgrades preserve the original binding and unrelated preferences', () => {
  const { settings, receipt, install, first, next, read } = setup();
  for (const original of [{}, { customFrontend: null }]) {
    writeFileSync(settings, JSON.stringify(original));
    install(first);
    writeFileSync(settings, JSON.stringify({ ...read(), theme: 'dark' }));
    expect(() => switchFrontend(settings, next)).toThrow('Disable');
    install(next);
    expect(read()).toEqual({ customFrontend: { directory: next }, theme: 'dark' });
    const inode = statSync(settings).ino;
    install(next);
    expect(statSync(settings).ino).toBe(inode);
    expect(statSync(receipt).mode & 0o777).toBe(0o600);
    switchFrontend(settings);
    expect(read()).toEqual({ ...original, theme: 'dark' });
    expect(existsSync(receipt)).toBe(false);
  }
});

test('a later manual change blocks an automatic update', () => {
  const { settings, receipt, install, first, next } = setup();
  writeFileSync(settings, '{}');
  install(first);
  const saved = readFileSync(receipt, 'utf8');
  writeFileSync(settings, '{}');
  expect(() => install(next)).toThrow('frontend changed');
  expect(readFileSync(receipt, 'utf8')).toBe(saved);
  expect(readFileSync(settings, 'utf8')).toBe('{}');
});

test('automatic setup does not replace a different manually enabled build', () => {
  const { settings, receipt, install, first, next, read } = setup();
  writeFileSync(settings, '{}');
  switchFrontend(settings, first);
  const old = readFileSync(receipt, 'utf8');
  expect(() => install(next)).toThrow('Disable');
  expect(read().customFrontend).toEqual({ directory: first });
  expect(readFileSync(receipt, 'utf8')).toBe(old);
  // A verified match can upgrade an existing receipt without rewriting settings.
  const inode = statSync(settings).ino;
  install(first);
  expect(statSync(settings).ino).toBe(inode);
  install(next);
  switchFrontend(settings);
  expect(read()).toEqual({});
});
