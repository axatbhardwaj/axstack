import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { OUTPUTS, PROFILE, STATE, card, createSyncFixture } from './context-gh-fixture.js';

let fx;

function runChild(code) {
  return Bun.spawnSync([process.execPath, '-e', code], {
    env: { HOME: fx.home, PATH: `${fx.binDir}:${Bun.env.PATH}`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    stdout: 'pipe', stderr: 'pipe',
  });
}

beforeEach(() => {
  fx = createSyncFixture('axstack-s1-');
  fx.writeBinding();
  fx.writeFakeGh();
});
afterEach(() => { fx?.cleanup(); });

test('S1: a card change in the synced commit appears in all four outputs after one apply', () => {
  fx.commitTree({
    'core.md': 'Core policy.\n',
    'hosts/io.md': card('io', 'desktop v1', 'browser-test, heavy-cpu', 'teams-read'),
    'hosts/vps.md': card('vps', 'cloud node', 'unattended', 'browser-test, teams-read'),
  });
  const first = runChild(`
    import { runContextSync } from ${JSON.stringify(`${import.meta.dir}/../../src/context.js`)};
    if (runContextSync({ home: ${JSON.stringify(fx.home)}, apply: true, hostname: 'io' }).action !== 'applied') process.exit(2);
  `);
  expect(first.exitCode).toBe(0);
  for (const out of OUTPUTS) {
    const text = readFileSync(`${fx.home}/${out}`, 'utf8');
    expect(text).toContain('io · worker · desktop v1');
    expect(text).toContain('- vps: worker, cloud node; accepts unattended; denies browser-test, teams-read');
  }

  fx.commitTree({
    'core.md': 'Core policy.\n',
    'hosts/io.md': card('io', 'desktop v2', 'browser-test, gpu', 'teams-read'),
    'hosts/vps.md': card('vps', 'cloud node v2', 'unattended', 'browser-test, teams-read'),
  });
  const second = runChild(`
    import { runContextSync } from ${JSON.stringify(`${import.meta.dir}/../../src/context.js`)};
    if (runContextSync({ home: ${JSON.stringify(fx.home)}, apply: true, hostname: 'io' }).action !== 'applied') process.exit(2);
  `);
  expect(second.exitCode).toBe(0);
  for (const out of OUTPUTS) {
    const text = readFileSync(`${fx.home}/${out}`, 'utf8');
    expect(text).toContain('io · worker · desktop v2');
    expect(text).toContain('Accepts (declared): browser-test, gpu');
    expect(text).toContain('- vps: worker, cloud node v2;');
    expect(text).not.toContain('desktop v1');
  }
});

test('S1: a crash between card write and output render recovers to all-before', () => {
  fx.commitTree({ 'core.md': 'Core policy.\n', 'hosts/io.md': card('io', 'desktop v1') });
  expect(runChild(`
    import { runContextSync } from ${JSON.stringify(`${import.meta.dir}/../../src/context.js`)};
    if (runContextSync({ home: ${JSON.stringify(fx.home)}, apply: true, hostname: 'io' }).action !== 'applied') process.exit(2);
  `).exitCode).toBe(0);
  const beforeCard = readFileSync(`${fx.home}/${PROFILE}/hosts/io.md`, 'utf8');
  const beforeOutputs = Object.fromEntries(OUTPUTS.map(p => [p, readFileSync(`${fx.home}/${p}`, 'utf8')]));
  const beforeSource = readFileSync(`${fx.home}/${STATE}/source.json`, 'utf8');

  fx.commitTree({ 'core.md': 'Core policy.\n', 'hosts/io.md': card('io', 'desktop v2') });
  const crashed = runChild(`
    import { runContextSync } from ${JSON.stringify(`${import.meta.dir}/../../src/context.js`)};
    runContextSync({
      home: ${JSON.stringify(fx.home)}, apply: true, hostname: 'io',
      afterWrite(p) { if (p === ${JSON.stringify(`${PROFILE}/hosts/io.md`)}) process.kill(process.pid, 'SIGKILL'); },
    });
  `);
  expect(crashed.exitCode).not.toBe(0);
  expect(readFileSync(`${fx.home}/${PROFILE}/hosts/io.md`, 'utf8')).toContain('desktop v2');
  expect(readFileSync(`${fx.home}/${OUTPUTS[0]}`, 'utf8')).toBe(beforeOutputs[OUTPUTS[0]]);

  expect(fx.runCli(['recover', '--apply', '--json']).code).toBe(0);
  expect(existsSync(`${fx.home}/${STATE}/writer`)).toBe(false);
  expect(readFileSync(`${fx.home}/${PROFILE}/hosts/io.md`, 'utf8')).toBe(beforeCard);
  for (const out of OUTPUTS) expect(readFileSync(`${fx.home}/${out}`, 'utf8')).toBe(beforeOutputs[out]);
  expect(readFileSync(`${fx.home}/${STATE}/source.json`, 'utf8')).toBe(beforeSource);
});
