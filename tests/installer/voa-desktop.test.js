import { expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempRoot, runCli } from './helpers.js';

const cli = join(import.meta.dir, '../../bin/axstack.js');
const directory = '/retired';
const manual = { version: 1, directory, present: false };
const managed = { ...manual, managed: true };
const custom = { ...manual, present: true, previous: { directory: '/old' } };

function setup(current, saved) {
  const home = makeTempRoot('voa-desktop-');
  const settings = join(home, 'desktop-settings.json');
  const receipt = settings + '.voa.json';
  const original = JSON.stringify({ customFrontend: current, theme: 'dark' });
  writeFileSync(settings, original);
  if (saved !== undefined) writeFileSync(receipt, saved);
  const disable = (expectFail = false) =>
    runCli(cli, ['voa', 'disable', '--settings', settings], { env: { HOME: home }, expectFail }).out;
  return { settings, receipt, original, disable };
}

test('disable restores the exact earlier binding and keeps other preferences', () => {
  for (const base of [manual, managed]) {
    for (const previous of [undefined, null, custom.previous, { server: 'https://example.org', publicKey: 'key' }]) {
      const saved = { ...base, present: previous !== undefined, previous };
      const { settings, receipt, disable } = setup({ directory }, JSON.stringify(saved));
      disable();
      const expected = previous === undefined ? {} : { customFrontend: previous };
      expect(JSON.parse(readFileSync(settings, 'utf8'))).toStrictEqual({ ...expected, theme: 'dark' });
      expect(existsSync(receipt)).toBe(false);
    }
  }
});

test('disable removes only the receipt when neither side has a custom frontend', () => {
  for (const current of [undefined, null]) {
    for (const saved of [manual, { ...managed, present: true, previous: null }]) {
      const { settings, receipt, original, disable } = setup(current, JSON.stringify(saved));
      expect(disable()).toContain('Nothing needed restoring');
      expect(readFileSync(settings, 'utf8')).toBe(original);
      expect(existsSync(receipt)).toBe(false);
    }
  }
});

function refuses(current, saved) {
  const { settings, receipt, original, disable } = setup(current, saved);
  expect(disable(true)).toContain('Check');
  expect(readFileSync(settings, 'utf8')).toBe(original);
  if (saved === undefined) expect(existsSync(receipt)).toBe(false);
  else expect(readFileSync(receipt, 'utf8')).toBe(saved);
}

test('disable preserves manual edits and never discards a saved custom frontend', () => {
  for (const current of [undefined, null, { directory: '/manual' }, { directory, extra: true }]) {
    refuses(current, JSON.stringify(custom));
  }
});

test('disable refuses missing or damaged receipts even when no frontend is set', () => {
  for (const current of [undefined, { directory }]) {
    for (const saved of [
      undefined,
      '{',
      JSON.stringify({ ...manual, version: 2 }),
      JSON.stringify({ ...manual, unexpected: true }),
      JSON.stringify({ ...manual, directory: 'relative' }),
      JSON.stringify({ ...manual, managed: false }),
      JSON.stringify({ ...manual, present: true }),
      JSON.stringify({ ...manual, previous: null }),
      JSON.stringify({ ...custom, previous: {} }),
      JSON.stringify({ ...custom, previous: 42 }),
    ])
      refuses(current, saved);
  }
});
