import { expect, test } from 'bun:test';

test('the standalone installer mirrors the packaged TOML helper byte for byte', async () => {
  const installer = Bun.file(new URL('../../src/toml-strict.js', import.meta.url));
  const packaged = Bun.file(new URL('../../skills/axstack/scripts/toml-strict.js', import.meta.url));
  expect(await installer.exists()).toBe(true);
  expect(await installer.bytes()).toEqual(await packaged.bytes());
});
