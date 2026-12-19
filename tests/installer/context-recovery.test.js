import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  readlinkSync, rmSync, rmdirSync, symlinkSync, writeFileSync,
} from 'node:fs';
import * as context from '../../src/context.js';
import { makeTempRoot } from './helpers.js';

const cli = `${import.meta.dir}/../../bin/axstack.js`;
const profile = '.config/axstack/context';
const state = '.local/state/axstack/context';
const paths = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.config/opencode/AGENTS.md', '.gemini/GEMINI.md'];
const [claude, codex, open, gemini] = paths;
const suffix = '\r\n<!-- axstack:begin v2 -->\nroute\n<!-- axstack:end -->\nprivate';
let home;
let command;
const file = path => `${home}/${path}`;
const read = path => readFileSync(file(path), 'utf8');
const mode = path => lstatSync(file(path)).mode & 0o777;
function put(path, text) {
  mkdirSync(file(path.slice(0, path.lastIndexOf('/'))), { recursive: true });
  writeFileSync(file(path), text, { mode: 0o600 });
}
function snapshot(path = home) {
  const stat = lstatSync(path, { bigint: true });
  return [path, stat.ino, stat.ctimeNs, stat.isDirectory() &&
    readdirSync(path).sort().map(name => snapshot(`${path}/${name}`))];
}
beforeEach(() => {
  home = makeTempRoot();
  command = [process.execPath, cli];
  put(`${profile}/core.md`, 'private rules');
  for (const path of [claude, codex]) {
    put(path, 'old' + suffix);
    const alias = path.replace('/', '-alt/');
    mkdirSync(file(alias.split('/')[0]));
    symlinkSync('../' + path, file(alias));
  }
  chmodSync(file(claude), 0o640);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(verb, apply = false, code = 0) {
  const before = snapshot();
  const result = Bun.spawnSync([...command, 'context', verb, '--json', ...(apply ? ['--apply'] : [])], {
    env: { HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
  });
  const output = result.stdout.toString() + result.stderr.toString();
  expect(output).not.toContain(home);
  expect(output).not.toContain('private');
  expect(result.exitCode).toBe(code);
  if (!apply) expect(snapshot()).toEqual(before);
  return JSON.parse(output);
}
const statuses = code => run('doctor', false, code).destinations.map(item => item.status);

for (const runtime of ['source', 'compiled']) {
  test(`${runtime} restores exact legacy, modes, absence and ownership`, () => {
    if (runtime === 'compiled') {
      command = [file('axstack')];
      expect(Bun.spawnSync([process.execPath, 'build', '--compile',
        cli.replace('axstack.js', 'axstack-aot.js'), '--outfile', command[0]]).exitCode).toBe(0);
    }
    put(`${profile}/legacy.md`, 'old');
    expect(statuses(2)).toEqual(paths.map(() => 'missing'));
    expect(run('install', true).destinations.flatMap(d => d.targets)).toHaveLength(6);
    expect(mode(claude)).toBe(0o640);
    expect(read(claude).endsWith(suffix)).toBeTrue();
    expect(statuses(0)).toEqual(paths.map(() => 'current'));
    const before = snapshot();
    run('install', true);
    expect(snapshot()).toEqual(before);
    rmSync(file(profile), { recursive: true });
    run('doctor', false, 2);
    run('install', true, 2);
    run('uninstall');
    run('uninstall', true);
    expect(read(claude)).toBe(suffix);
    run('restore');
    run('restore', true);
    expect(read(claude)).toContain('private rules');
    run('uninstall', true);
  }, 30000);
}

test('restore checks complete outputs and recovers prior absence', () => {
  put(`${profile}/legacy.md`, 'old');
  run('install', true);
  const bytes = read(codex);
  put(codex, bytes + 'override');
  run('restore', true, 2);
  expect(read(codex)).toBe(bytes + 'override');
  put(codex, bytes);
  chmodSync(file(codex), 0o640);
  run('restore', true, 2);
  chmodSync(file(codex), 0o600);
  rmSync(file(profile), { recursive: true });
  run('restore', true);
  expect(read(claude)).toBe('old' + suffix);
  expect(mode(claude)).toBe(0o640);
  expect(existsSync(file(open))).toBeFalse();
});

test('source drift, managed drift, conflicting markers and unrelated edits', () => {
  run('install', true);
  put(`${profile}/core.md`, 'new');
  expect(statuses(2)).toEqual(paths.map(() => 'outdated'));
  put(claude, read(claude) + 'later');
  run('install', true);
  expect(read(claude)).toContain('new');
  run('restore', true);
  expect(statuses(2)[0]).toBe('outdated');
  const bytes = read(claude);
  put(claude, bytes.replace('private rules', 'local'));
  put(codex, read(codex).repeat(2));
  expect(statuses(2).slice(0, 2)).toEqual(['locally modified', 'conflicting']);
  run('install', true, 2);
  run('uninstall', true, 2);
  put(claude, bytes);
  put(codex, read(codex).slice(0, read(codex).length / 2));
  run('uninstall', true);
  expect(read(claude)).toBe('old' + suffix + 'later');
  put(open, read(gemini) + bytes);
  expect(statuses(2)[2]).toBe('conflicting');
});

for (const corrupt of ['backup', 'manifest.json']) {
  test(`private state rejects damaged ${corrupt} before writes`, () => {
    run('install', true);
    expect(mode(state)).toBe(0o700);
    expect(mode(state + '/backups')).toBe(0o700);
    const manifest = JSON.parse(read(state + '/manifest.json'));
    const name = corrupt === 'backup' ?
      'backups/' + manifest.entries[0].before.hash : corrupt;
    expect(mode(state + '/' + name)).toBe(0o600);
    put(state + '/' + name, '{}');
    const before = snapshot();
    for (const verb of ['install', 'uninstall', 'restore']) run(verb, true, 2);
    expect(snapshot()).toEqual(before);
  });
}

test('four writes, no alias replacements and no second writer', () => {
  const seen = [];
  run('install');
  const result = context.runContext(home, 'install', true, path => {
    seen.push(path);
    expect(context.runContext(home, 'install', true).action).toBe('held');
  });
  expect(result.action).toBe('applied');
  expect(seen).toEqual(paths);
  expect(readlinkSync(file('.codex-alt/AGENTS.md'))).toBe('../' + codex);
});

for (const fault of ['throw', 'input', 'concurrent', 'alias']) {
  test(`partial failure guards rollback on ${fault}`, () => {
    run('install');
    const before = read(claude);
    const result = context.runContext(home, 'install', true, path => {
      if (path !== claude) return;
      if (fault === 'input') put(`${profile}/core.md`, 'changed');
      if (fault === 'concurrent') put(claude, 'later');
      if (fault === 'alias') rmSync(file('.codex-alt/AGENTS.md'));
      if (fault === 'throw') throw new Error('injected');
    });
    expect(result.action).toBe('held');
    expect(read(claude)).toBe(fault === 'concurrent' ? 'later' : before);
    expect(read(codex)).toBe(before);
    expect(mode(claude)).toBe(0o640);
    if (fault === 'concurrent') expect(result.gaps.join()).toContain('reconciliation');
  });
}

test('reject duplicate routing across the managed block', () => {
  run('install', true);
  put(claude, read(claude) + suffix);
  expect(statuses(2)[0]).toBe('conflicting');
  run('uninstall', true, 2);
});

test('doctor checks the full live Antigravity file at the inclusive limit', () => {
  run('install', true);
  const bytes = read(gemini);
  put(gemini, bytes.padEnd(24000, 'x'));
  expect(statuses(0)[3]).toBe('current');
  put(gemini, bytes.padEnd(24001, 'x'));
  expect(run('doctor', false, 2).gaps.join()).toContain('24000');
});

test('a later destination mode change holds and rolls back earlier writes', () => {
  const seen = [];
  const result = context.runContext(home, 'install', true, path => {
    seen.push(path);
    if (path === claude) chmodSync(file(codex), 0o400);
  });
  expect(seen).toEqual([claude]);
  expect(result.action).toBe('held');
  expect(result.gaps).toContain(`${codex} needs reconciliation`);
  expect(mode(codex)).toBe(0o400);
  expect(read(codex)).toBe('old' + suffix);
  expect(read(claude)).toBe('old' + suffix);
  expect(mode(claude)).toBe(0o640);
  expect(existsSync(file(open))).toBeFalse();
  expect(existsSync(file(gemini))).toBeFalse();
  expect(existsSync(file(state + '/manifest.json'))).toBeFalse();
  expect(existsSync(file(state + '/writer/pending.json'))).toBeTrue();
});

test('a redirected parent holds and rolls back earlier writes', () => {
  const aliasBefore = snapshot(file('.codex-alt'));
  const seen = [];
  const result = context.runContext(home, 'install', true, path => {
    seen.push(path);
    if (path === claude) {
      rmdirSync(file('.gemini'));
      symlinkSync('.codex-alt', file('.gemini'));
    }
  });
  expect(seen).toEqual([claude]);
  expect(readlinkSync(file('.gemini'))).toBe('.codex-alt');
  expect(result.action).toBe('held');
  expect(result.gaps.find(gap => gap.endsWith('needs reconciliation')))
    .toContain('.gemini');
  expect(read(claude)).toBe('old' + suffix);
  expect(mode(claude)).toBe(0o640);
  expect(read(codex)).toBe('old' + suffix);
  expect(existsSync(file(open))).toBeFalse();
  expect(snapshot(file('.codex-alt'))).toEqual(aliasBefore);
  expect(existsSync(file(state + '/manifest.json'))).toBeFalse();
  expect(existsSync(file(state + '/writer/pending.json'))).toBeTrue();
});

test('late rollback preserves a concurrent edit and undoes other replacements', () => {
  const result = context.runContext(home, 'install', true, path => {
    if (path === open) {
      put(codex, 'later');
      throw new Error('injected');
    }
  });
  expect(result.action).toBe('held');
  expect(result.gaps.join()).toContain('reconciliation');
  expect(read(codex)).toBe('later');
  expect(read(claude)).toBe('old' + suffix);
  expect(existsSync(file(open))).toBeFalse();
  expect(existsSync(file(state + '/writer/pending.json'))).toBeTrue();
  run('install', true, 2);
});

for (const drift of [false, true]) {
  test(`rollback ${drift ? 'preserves drift in' : 'prunes'} a new directory`, () => {
    const result = context.runContext(home, 'install', true, path => {
      if (path !== open) return;
      if (drift) chmodSync(file('.config/opencode'), 0o755);
      throw new Error('injected after writing a new destination');
    });
    expect(result.action).toBe('held');
    expect(read(claude)).toBe('old' + suffix);
    expect(existsSync(file(state + '/writer/pending.json'))).toBe(drift);
    expect(existsSync(file('.config/opencode'))).toBe(drift);
    if (drift) {
      expect(mode('.config/opencode')).toBe(0o755);
      expect(result.gaps.join()).toContain('.config/opencode');
      const journal = JSON.parse(read(state + '/writer/pending.json'));
      expect(journal.dirs).toContainEqual({
        path: '.config/opencode', before: null,
        after: { mode: 0o700, gid: process.getegid() },
      });
    }
  });
}

test('reject redirected state and a rehashed manifest with a foreign path', () => {
  symlinkSync('.codex-alt', file('.local'));
  const before = snapshot();
  run('install', true, 2);
  expect(snapshot()).toEqual(before);
  rmSync(file('.local'));
  run('install', true);
  const manifest = state + '/manifest.json';
  const data = JSON.parse(read(manifest));
  delete data.checksum;
  data.entries[0].path = '.codex-alt/AGENTS.md';
  data.checksum = new Bun.CryptoHasher('sha256').update(JSON.stringify(data)).digest('hex');
  put(manifest, JSON.stringify(data));
  const corrupt = snapshot();
  run('restore', true, 2);
  expect(snapshot()).toEqual(corrupt);
});

test('reject a migration whose previous Gemini bytes cannot be restored', () => {
  for (const size of [24001, 24000]) {
    const legacy = 'Ω'.repeat(11999) + 'x'.repeat(size - 23998);
    put(`${profile}/legacy.md`, legacy);
    for (const path of paths) put(path, legacy);
    const before = snapshot();
    if (size > 24000) {
      expect(run('install', false, 2).gaps.join()).toContain('24000');
      run('install', true, 2);
      expect(snapshot()).toEqual(before);
    } else {
      run('install', true);
      run('restore', true);
      expect(read(gemini)).toBe(legacy);
    }
  }
});

test('a checksummed recovery manifest from another home cannot claim files', () => {
  run('install', true);
  const manifest = state + '/manifest.json';
  const data = JSON.parse(read(manifest));
  const digest = text => new Bun.CryptoHasher('sha256').update(text).digest('hex');
  delete data.checksum;
  data.home = digest(home + '/another-home');
  data.checksum = digest(JSON.stringify(data));
  put(manifest, JSON.stringify(data));
  const before = snapshot();
  run('doctor', false, 2);
  for (const verb of ['install', 'uninstall', 'restore']) run(verb, true, 2);
  expect(snapshot()).toEqual(before);
});

test('help identifies created directories and the writer lock', () => {
  const result = Bun.spawnSync([...command, 'context', '--help'], {
    env: { HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
  });
  const help = result.stdout.toString();
  expect(help).toContain('missing directories');
  expect(help).toContain('writer/');
});

test('a shadow directory cannot serve as the context home', () => {
  for (const root of ['.codex-alt', '.claude-alt/nested']) {
    put(`${root}/${profile}/core.md`, 'private rules');
    const before = snapshot();
    const result = context.runContext(file(root), 'install', true);
    expect(result.action).toBe('held');
    expect(snapshot()).toEqual(before);
  }
});
