import { describe, expect, test } from 'bun:test';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempRoot, runCli, writeFixtureBundle } from './helpers.js';

const ROOT = join(import.meta.dir, '../..');
const CLI = join(ROOT, 'bin/axstack.js');
const NAMES = ['axstack-quota', 'axstack-pr', 'axstack-dispatch', 'axnet-load'];
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

// A disposable home whose ~/.local/bin holds axstack, fake tools and the
// multicall aliases a test adds. Aliases log to a sentinel if anything runs them.
function fixture() {
  const home = makeTempRoot('axstack-alias-check-');
  const bin = join(home, '.local/bin');
  const tools = join(home, 'tools');
  mkdirSync(bin, { recursive: true });
  mkdirSync(tools);
  symlinkSync(CLI, join(bin, 'axstack'));
  symlinkSync(process.execPath, join(tools, 'bun'));
  writeFileSync(join(tools, 'git'), "#!/bin/sh\necho 'git version 2.45.0'\n", { mode: 0o755 });
  writeFileSync(join(tools, 'gh'), "#!/bin/sh\necho 'gh version 2.50.0'\n", { mode: 0o755 });
  writeFileSync(join(tools, 't3'), "#!/bin/sh\necho 't3 v0.1.0'\n", { mode: 0o755 });
  const sentinel = join(home, 'alias-ran');
  const old = join(home, '.local/share/axstack/releases/3.0.0/package');
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'package.json'), JSON.stringify({ name: 'axstack', version: '3.0.0' }));
  // Shell builtin redirection, so that the sentinel fires even on a PATH without touch.
  writeFileSync(join(old, 'axstack'), `#!/bin/sh\n: > '${sentinel}'\n`, { mode: 0o755 });
  const check = (path = `${bin}:${tools}`, expectFail = true, cwd = undefined) => runCli(CLI, ['check'], {
    expectFail, cwd, env: { HOME: home, PATH: path, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
  });
  return { home, bin, tools, old, sentinel, check };
}

const gaps = (out) => out.split('\n').filter(line => line.includes('multicall'));

describe('axstack check holds every multicall alias that is not this package\'s own bin', () => {
  test('the four 3.0.0 release links hold, each with its path, and none is executed', () => {
    const f = fixture();
    for (const name of NAMES) symlinkSync(join(f.old, 'axstack'), join(f.bin, name));
    const result = f.check();
    expect(result.ok).toBe(false);
    for (const name of NAMES) expect(result.out).toContain(join(f.bin, name));
    expect(existsSync(f.sentinel)).toBe(false);
  });

  test('a link to this package\'s own bin, or no alias at all, passes', () => {
    const f = fixture();
    const bare = f.check(undefined, false);
    expect(bare.ok).toBe(true);
    expect(bare.out).toContain('no multicall aliases on PATH');
    symlinkSync(join(ROOT, 'bin/axstack-quota.js'), join(f.bin, 'axstack-quota'));
    const result = f.check(undefined, false);
    expect(result.ok).toBe(true);
    expect(result.out).toContain("1/1 multicall aliases are this package's bins");
    expect(gaps(result.out).join('\n')).not.toMatch(/hold/i);
  });

  test('shims, dangling links, directories and foreign same-version packages hold', () => {
    const f = fixture();
    writeFileSync(join(f.bin, 'axstack-pr'), `#!/bin/sh\nexec '${join(f.bin, 'axstack')}' pr "$@"\n`, { mode: 0o755 });
    symlinkSync(join(f.home, 'missing'), join(f.bin, 'axstack-dispatch'));
    mkdirSync(join(f.old, 'dir'));
    symlinkSync(join(f.old, 'dir'), join(f.bin, 'axnet-load'));
    const other = join(f.home, 'other');
    mkdirSync(join(other, 'bin'), { recursive: true });
    writeFileSync(join(other, 'package.json'), JSON.stringify({ name: 'axstack', version: VERSION }));
    writeFileSync(join(other, 'bin/axstack-quota.js'), '#!/bin/sh\necho other\n', { mode: 0o755 });
    symlinkSync(join(other, 'bin/axstack-quota.js'), join(f.bin, 'axstack-quota'));
    const result = f.check();
    expect(result.ok).toBe(false);
    for (const name of NAMES) expect(result.out).toContain(join(f.bin, name));
  });

  test('the same stale target reached from two PATH directories is reported twice', () => {
    const f = fixture();
    const second = join(f.home, 'second-bin');
    mkdirSync(second);
    symlinkSync(join(f.old, 'axstack'), join(f.bin, 'axstack-pr'));
    symlinkSync(join(f.bin, 'axstack-pr'), join(second, 'axstack-pr'));
    const result = f.check(`${f.bin}:${second}:${f.tools}`);
    expect(result.out).toContain(join(f.bin, 'axstack-pr'));
    expect(result.out).toContain(join(second, 'axstack-pr'));
  });

  test('a harness install leaves every alias exactly as it was', () => {
    const f = fixture();
    for (const name of NAMES) symlinkSync(join(f.old, 'axstack'), join(f.bin, name));
    const before = NAMES.map(name => readlinkSync(join(f.bin, name)));
    const bundle = writeFixtureBundle(f.home);
    runCli(CLI, ['install', '--preset', 'mixed', '--bundle', bundle, '--harness', 'claude', '--no-claude-settings', '--yes'], {
      env: { HOME: f.home, PATH: `${f.bin}:${f.tools}`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    });
    expect(NAMES.map(name => lstatSync(join(f.bin, name)).isSymbolicLink() && readlinkSync(join(f.bin, name)))).toEqual(before);
    expect(existsSync(f.sentinel)).toBe(false);
  });
});

describe('the alias check is read-only and requires an executable declared bin', () => {
  test('a link to the declared bin that lost its executable bit holds', async () => {
    const { checkMulticallAliases } = await import('../../src/multicall-check.js');
    const f = fixture();
    const pkg = join(f.home, 'pkg');
    mkdirSync(join(pkg, 'bin'), { recursive: true });
    cpSync(join(ROOT, 'package.json'), join(pkg, 'package.json'));
    writeFileSync(join(pkg, 'bin/axstack-quota.js'), '// fixture\n', { mode: 0o755 });
    symlinkSync(join(pkg, 'bin/axstack-quota.js'), join(f.bin, 'axstack-quota'));
    expect(checkMulticallAliases({ pathEnv: f.bin, packageRoot: pkg }).ok).toBe(true);
    chmodSync(join(pkg, 'bin/axstack-quota.js'), 0o644);
    const result = checkMulticallAliases({ pathEnv: f.bin, packageRoot: pkg });
    expect(result.ok).toBe(false);
    expect(result.entries[0]).toMatchObject({ name: 'axstack-quota', ok: false });
  });

  test('the check module never writes, renames, links, removes or spawns', () => {
    const source = readFileSync(join(ROOT, 'src/multicall-check.js'), 'utf8');
    expect(source).not.toMatch(/\b(write|append|rename|chmod|chown|symlink|link|unlink|rm|mkdir|copy|cp|truncate|open)\w*Sync\b|spawn|exec\(|Bun\.write/);
  });
});

describe('round four: every PATH spelling is scanned and nothing aborts the scan', () => {
  test('the sentinel fires when an alias really runs, so a silent check proves nothing ran', () => {
    const f = fixture();
    symlinkSync(join(f.old, 'axstack'), join(f.bin, 'axstack-pr'));
    Bun.spawnSync([join(f.bin, 'axstack-pr')], { env: { PATH: f.tools } });
    expect(existsSync(f.sentinel)).toBe(true);
  });

  test('a PATH entry that walks through a symlinked directory is resolved by the kernel, not lexically', () => {
    const f = fixture();
    const real = join(f.home, 'real');
    mkdirSync(join(real, 'sub'), { recursive: true });
    symlinkSync(join(real, 'sub'), join(f.home, 'link'));
    symlinkSync(join(f.old, 'axstack'), join(real, 'axstack-pr'));
    const result = f.check(`${f.bin}:${join(f.home, 'link')}/..:${f.tools}`);
    expect(result.ok).toBe(false);
    expect(result.out).toContain(`${join(f.home, 'link')}/../axstack-pr`);
  });

  test('an empty PATH means the current directory', () => {
    const f = fixture();
    const cwd = join(f.home, 'cwd');
    mkdirSync(cwd);
    symlinkSync(join(f.old, 'axstack'), join(cwd, 'axstack-pr'));
    const result = f.check('', true, cwd);
    expect(result.out).toContain('axstack-pr');
    expect(gaps(result.out).join('\n')).toMatch(/hold/i);
  });

  test('a regular file listed in PATH is skipped and later aliases are still checked', () => {
    const f = fixture();
    const file = join(f.home, 'not-a-dir');
    writeFileSync(file, 'plain\n');
    symlinkSync(join(f.old, 'axstack'), join(f.bin, 'axstack-pr'));
    const result = f.check(`${file}:${f.bin}:${f.tools}`);
    expect(result.out).toContain('Capability check:');
    expect(result.out).toContain(join(f.bin, 'axstack-pr'));
  });

  test('a declared bin that is a directory holds as not a regular file', async () => {
    const { checkMulticallAliases } = await import('../../src/multicall-check.js');
    const f = fixture();
    const pkg = join(f.home, 'pkg');
    mkdirSync(join(pkg, 'bin/quota-dir'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'axstack', version: VERSION, bin: { 'axstack-quota': 'bin/quota-dir' } }));
    symlinkSync(join(pkg, 'bin/quota-dir'), join(f.bin, 'axstack-quota'));
    const result = checkMulticallAliases({ pathEnv: f.bin, packageRoot: pkg });
    expect(result.ok).toBe(false);
    expect(result.entries[0].reason).toMatch(/not a regular file/);
  });
});

describe('round five: identity follows the kernel, not lexical path text', () => {
  // real/sub is reached through link, so link/.. is real to the kernel but home to a lexical normalizer.
  async function declared() {
    const { checkMulticallAliases } = await import('../../src/multicall-check.js');
    const f = fixture();
    const pkg = join(f.home, 'pkg');
    mkdirSync(join(pkg, 'bin'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'axstack', version: VERSION, bin: { 'axstack-quota': 'bin/quota.js' } }));
    writeFileSync(join(pkg, 'bin/quota.js'), '// fixture\n', { mode: 0o755 });
    const real = join(f.home, 'real');
    mkdirSync(join(real, 'sub'), { recursive: true });
    symlinkSync(join(real, 'sub'), join(f.home, 'link'));
    return { checkMulticallAliases, f, pkg, real, dir: `${join(f.home, 'link')}/..` };
  }

  test('a stale declared alias behind link/.. holds even when the lexical twin is valid', async () => {
    const { checkMulticallAliases, f, pkg, real, dir } = await declared();
    symlinkSync(join(f.old, 'axstack'), join(real, 'axstack-quota'));
    symlinkSync(join(pkg, 'bin/quota.js'), join(f.home, 'axstack-quota'));
    const result = checkMulticallAliases({ pathEnv: dir, packageRoot: pkg });
    expect(result.ok).toBe(false);
    expect(result.entries).toHaveLength(1);
  });

  test('a valid declared alias behind link/.. passes even when the lexical twin is absent', async () => {
    const { checkMulticallAliases, pkg, real, dir } = await declared();
    symlinkSync(join(pkg, 'bin/quota.js'), join(real, 'axstack-quota'));
    const result = checkMulticallAliases({ pathEnv: dir, packageRoot: pkg });
    expect(result.ok, result.gap).toBe(true);
  });

});
