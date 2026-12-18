import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { makeTempRoot } from './helpers.js';

const root = `${import.meta.dir}/../..`;
const profile = '.config/axstack/harness';
const script = '.claude/statusline-command.sh';
const ignore = '.claude/.gitignore';
const config = '.codex/config.toml';
const template = `${profile}/codex-status-line.toml`;
const setting = '[tui]\nstatus_line = ["synthetic", "雪"]\n';
const shell = 'echo synthetic > "$HOME/executed"\n';
let home;
let command;
beforeEach(() => {
  home = makeTempRoot();
  command = [process.execPath, `${root}/bin/axstack.js`];
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function put(path, text) {
  mkdirSync(`${home}/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true });
  writeFileSync(`${home}/${path}`, text, { mode: 0o600 });
}
function seed() {
  put(`${profile}/claude-statusline.sh`, shell);
  put(`${profile}/claude-gitignore`, 'synthetic\n');
  put(template, setting);
}
const read = path => readFileSync(`${home}/${path}`, 'utf8');
const exists = path => !!lstatSync(`${home}/${path}`, { throwIfNoEntry: false });
function snapshot(path = home) {
  const stat = lstatSync(path, { bigint: true });
  return [path, stat.ino, stat.ctimeNs, stat.mode, stat.isDirectory() &&
    readdirSync(path).sort().map(name => snapshot(`${path}/${name}`))];
}
function run(args, code, env = {}) {
  const result = Bun.spawnSync([...command, 'harness', ...args.split(' ')], {
    env: { HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', ...env },
  });
  const output = result.stdout.toString() + result.stderr.toString();
  expect(output).not.toContain('synthetic');
  expect(output).not.toContain(home);
  expect(result.exitCode).toBe(code);
  if (args.includes('--json') && code !== 1) return JSON.parse(output);
  return output;
}
function held() {
  const before = snapshot();
  run('install --apply --json', 2);
  expect(snapshot()).toEqual(before);
}

for (const compiled of [false, true]) {
  test(compiled ? 'compiled lifecycle' : 'source lifecycle', () => {
    if (compiled) {
      command = [`${home}/axstack`];
      expect(Bun.spawnSync([process.execPath, 'build', '--compile',
        `${root}/bin/axstack-aot.js`, '--outfile', command[0]]).exitCode).toBe(0);
    }
    const empty = snapshot();
    run('install --apply --json', 0);
    expect(snapshot()).toEqual(empty);
    seed();
    const before = snapshot();
    expect(run('install --json', 0).action).toBe('preview');
    run('doctor --json', 2);
    expect(snapshot()).toEqual(before);
    run('install --apply', 0);
    expect(read(script)).toBe(shell);
    expect(read(ignore)).toBe('synthetic\n');
    expect(Bun.TOML.parse(read(config))).toEqual(Bun.TOML.parse(setting));
    expect(exists('executed')).toBe(false);
    for (const path of [script, ignore, config]) {
      expect(lstatSync(`${home}/${path}`).mode & 0o777).toBe(path === script ? 0o700 : 0o600);
    }
    const installed = snapshot();
    run('doctor', 0);
    run('install --apply', 0);
    expect(snapshot()).toEqual(installed);
  });
}

test('existing settings retain comments, tables, modes and unrelated bytes', () => {
  put(template, setting);
  const prefix = 'key = "synthetic" # keep\r\n[tui] # UI\r\n';
  const suffix = 'enabled = true\r\n[other]\r\nn = 5';
  put(config, prefix + suffix);
  chmodSync(`${home}/${config}`, 0o640);
  run('install --apply', 0);
  expect(read(config)).toBe(`${prefix}status_line = ["synthetic", "雪"]\r\n${suffix}`);
  expect(lstatSync(`${home}/${config}`).mode & 0o777).toBe(0o640);
  expect(exists('.claude')).toBe(false);
  put(config, "tui.status_line=['synthetic','雪'] # existing");
  const before = snapshot();
  run('install --apply', 0);
  expect(snapshot()).toEqual(before);
});

test('hold a truncated Codex table header before writing any settings', () => {
  seed();
  put(config, '[tui]\ntheme = "dark"\n[mcp_servers.broken\n');
  held();
});

test('hold a truncated Codex table header after a value on the same line', () => {
  seed();
  put(config, '[tui]\ntheme = "dark" [mcp_servers.broken\n');
  held();
});

test('reject ambiguous merges, extra template keys and custom assets before writing', () => {
  seed();
  for (const text of ['tui = {x=1}', '[[tui]]', '[tui]\nstatus_line=["custom"]',
    '[tui]\n[tui]', 'bad = ', 'a = """\n[tui]\n"""\n[tui]\nx = 1']) {
    put(config, text);
    held();
  }
  put(config, '# unchanged');
  for (const text of [`${setting}x=2`, `[other]\n${setting}`, '[tui]\nstatus_line=[" "]',
    '[tui]\nstatus_line=[1]', new Uint8Array([255])]) {
    put(template, text);
    held();
  }
  put(template, setting);
  put(ignore, 'custom');
  held();
  put(ignore, 'synthetic\n');
  put(script, 'custom');
  held();
});

test('refuse Git checkout, unsafe modes, links and redirects', () => {
  seed();
  put('.claude/.git', 'gitdir: synthetic');
  held();
  rmSync(`${home}/.claude/.git`);
  chmodSync(`${home}/.claude`, 0o777);
  held();
  chmodSync(`${home}/.claude`, 0o700);
  linkSync(`${home}/${template}`, `${home}/${script}`);
  held();
  rmSync(`${home}/${script}`);
  symlinkSync(`${home}/${template}`, `${home}/${script}`);
  held();
  rmSync(`${home}/${script}`);
  mkdirSync(`${home}/.codex-alt`);
  symlinkSync(`${home}/.codex-alt`, `${home}/.codex`);
  held();
  rmSync(`${home}/.codex`);
  run('install --apply', 2, { CODEX_HOME: `${home}/.codex-alt` });
  expect(exists(script)).toBe(false);
  run('doctor --apply', 1);
  run('install --home synthetic', 1);
  expect(run('--help', 0)).toContain('--apply');
});

test('rollback preserves concurrent changes and restores prior settings', async () => {
  const { runHarness } = await import('../../src/harness.js');
  seed();
  put(config, '# existing');
  const result = runHarness(home, 'install', true, path => {
    if (path === config) {
      put(script, 'local');
      throw new Error('synthetic');
    }
  });
  expect(result.action).toBe('held');
  expect(read(config)).toBe('# existing');
  expect(read(script)).toBe('local');
  expect(exists(ignore)).toBe(false);
  expect(JSON.stringify(result)).not.toContain('synthetic');
});

test('recheck templates and outputs even after the last replacement', async () => {
  const { runHarness } = await import('../../src/harness.js');
  seed();
  expect(runHarness(home, 'install', true, path => {
    if (path === script) put(template, '# changed');
  }).action).toBe('held');
  expect(exists(script)).toBe(false);
  expect(exists(config)).toBe(false);
  seed();
  expect(runHarness(home, 'install', true, path => {
    if (path === config) put(config, '# local');
  }).action).toBe('held');
  expect(read(config)).toBe('# local');
  expect(exists(script)).toBe(false);
  expect(exists(ignore)).toBe(false);
});

test('reject redirected templates, unsafe homes and malformed flags', () => {
  seed();
  rmSync(`${home}/${template}`);
  symlinkSync(`${home}/${profile}/claude-gitignore`, `${home}/${template}`);
  held();
  rmSync(`${home}/${template}`);
  run('install --apply', 2, { CLAUDE_CONFIG_DIR: `${home}/.claude-alt` });
  run('install --apply', 2, { HOME: 'relative' });
  run('install --apply --apply', 1);
  run('uninstall', 1);
  expect(exists('.claude')).toBe(false);
});
