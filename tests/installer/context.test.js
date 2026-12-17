import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, linkSync, lstatSync, mkdirSync, readdirSync, readlinkSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { projectContext } from '../../src/context.js';
import { makeTempRoot } from './helpers.js';

const cli = `${import.meta.dir}/../../bin/axstack.js`;
const profile = '.config/axstack/context';
const claude = '.claude/CLAUDE.md';
const codex = '.codex/AGENTS.md';
const gemini = '.gemini/GEMINI.md';
const core = 'private 🐝\n';
const block = `<!-- axstack-context:begin v1 -->\n${core}<!-- axstack-context:end -->\n`;
let home;

function put(path, text) {
  mkdirSync(`${home}/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true });
  writeFileSync(`${home}/${path}`, text, { mode: 0o600 });
}

beforeEach(() => {
  home = makeTempRoot();
  put(`${profile}/core.md`, core);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(...args) {
  const result = Bun.spawnSync([process.execPath, cli, 'context', ...args], {
    env: { HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, timeout: 5000,
  });
  const output = result.stdout.toString() + result.stderr.toString();
  expect(output).not.toContain('private');
  expect(output).not.toContain(home);
  return { code: result.exitCode, output };
}

function snapshot(file = home) {
  const stat = lstatSync(file, { bigint: true });
  const children = stat.isDirectory()
    ? readdirSync(file).sort().map(name => snapshot(`${file}/${name}`))
    : stat.isSymbolicLink() && readlinkSync(file);
  return [file, stat.ino, stat.mode, stat.ctimeNs, children];
}

function preview(code = 0) {
  const before = snapshot();
  const result = run('install', '--json');
  expect(snapshot()).toEqual(before);
  expect(result.code).toBe(code);
  const plan = JSON.parse(result.output);
  expect(plan.action).toBe(code ? 'held' : 'preview');
  expect(plan.gaps.length > 0).toBe(Boolean(code));
  return plan;
}

test('four primaries, then six targets but still four destinations', () => {
  const paths = [claude, codex, '.config/opencode/AGENTS.md', gemini];
  expect(preview().destinations).toEqual(paths.map(path => ({
    path, targets: [path], bytes: Buffer.byteLength(block),
  })));
  put(claude, 'private');
  put(codex, 'private');
  mkdirSync(`${home}/.claude-alt`);
  mkdirSync(`${home}/.codex-alt`);
  symlinkSync(`../${claude}`, `${home}/.claude-alt/CLAUDE.md`);
  symlinkSync(`${home}/${codex}`, `${home}/.codex-alt/AGENTS.md`);
  const { destinations } = preview();
  expect(destinations).toHaveLength(4);
  expect(destinations[0].targets).toEqual([claude, '.claude-alt/CLAUDE.md']);
  expect(destinations[1].targets).toEqual([codex, '.codex-alt/AGENTS.md']);
  expect(run('install').code).toBe(0);
});

test('legacy prefix requires a line boundary and preserves routing and overrides', () => {
  const suffix = '\r\n<!-- axstack:begin v2 -->\nroute\n<!-- axstack:end -->\nprivate';
  expect(projectContext(`old${suffix}`, core, 'old')).toBe(`${block}${suffix}`);
  expect(projectContext(suffix, core, null)).toBe(`${suffix}\n\n${block}`);
  put(`${profile}/legacy.md`, 'old');
  put(claude, 'old' + suffix);
  expect(preview().destinations[0].bytes).toBe(Buffer.byteLength(block + suffix));
  for (const bad of ['older', 'Old', 'private\nold']) {
    put(claude, bad);
    preview(2);
  }
});

test('inclusive whole-file Antigravity limit counts UTF-8 bytes', () => {
  const prefix = 'x'.repeat(24000 - Buffer.byteLength(block) - 2);
  put(gemini, prefix);
  expect(preview().destinations.at(-1).bytes).toBe(24000);
  put(gemini, prefix + 'x');
  preview(2);
});

test('invalid input, unowned blocks and ambiguous markers hold', () => {
  for (const bad of [Buffer.from([255]), 'abc\0', block, '<!-- axstack:end -->',
    '<!-- axstack-context:begin v2 -->', '<!--axstack-context:end-->', '<!-- axstack-context begin -->']) {
    put(claude, bad);
    preview(2);
  }
  put(claude, '');
  for (const bad of ['', Buffer.from([255]), block]) {
    put(`${profile}/core.md`, bad);
    preview(2);
  }
  rmSync(`${home}/${profile}/core.md`);
  preview(2);
});

test('preflight reports independent unsafe paths together', () => {
  put('.codex-alt/AGENTS.md', 'private');
  mkdirSync(`${home}/.claude-alt`);
  symlinkSync(`../${claude}`, `${home}/.claude-alt/CLAUDE.md`);
  symlinkSync('..', `${home}/.gemini`);
  expect(preview(2).gaps.length).toBeGreaterThanOrEqual(3);
});

test('reject redirected reads, shared inodes and writable ancestors', () => {
  put(claude, 'private');
  mkdirSync(`${home}/.codex`);
  symlinkSync(`../${claude}`, `${home}/${codex}`);
  preview(2);
  rmSync(`${home}/${codex}`);
  linkSync(`${home}/${claude}`, `${home}/${codex}`);
  preview(2);
  rmSync(`${home}/${codex}`);
  chmodSync(`${home}/.config`, 0o777);
  preview(2);
});

test('help describes preview and rejects malformed commands', () => {
  expect(run('install', '--help').output).toContain('preview');
  for (const args of [[], ['doctor', '--apply'], ['restore', '--apply', '--apply'], ['unknown'], ['install', '--bad'], ['install', '--json', '--json']]) {
    expect(run(...args).code).toBe(1);
  }
});

test('legacy matching never splits a CRLF pair', () => {
  put(claude, 'old\r\nmore\n');
  put(`${profile}/legacy.md`, 'old\r');
  preview(2);
  for (const legacy of ['old', 'old\r\n']) {
    put(`${profile}/legacy.md`, legacy);
    preview();
  }
});

test('ambiguous marker spellings hold while unrelated comments survive', () => {
  put(claude, '<!-- axstack-review example -->\n');
  preview();
  for (const token of ['axstack begin v2', 'axstack end', 'axstack-context_v1', 'axstack-context1:begin']) {
    put(claude, `<!-- ${token} -->\n`);
    preview(2);
  }
});

test('UTF-8 BOM bytes count toward the cap and exact legacy identity', () => {
  const size = 24000 - Buffer.byteLength(block) - 2;
  put(gemini, '\uFEFF' + 'x'.repeat(size));
  expect(preview(2).destinations.at(-1).bytes).toBe(24003);
  put(gemini, '\uFEFFold\n');
  put(`${profile}/legacy.md`, 'old\n');
  preview(2);
  put(`${profile}/legacy.md`, '\uFEFFold\n');
  preview();
});

test('private inputs cannot create or consume routing markers', () => {
  const route = '<!-- axstack:begin v2 -->\nroute\n<!-- axstack:end -->\n';
  put(claude, route);
  put(`${profile}/core.md`, route);
  preview(2);
  put(`${profile}/core.md`, core);
  put(`${profile}/legacy.md`, route);
  preview(2);
});

test('only canonical routing markers may delimit an existing block', () => {
  const opening = '<!-- axstack:begin v2 -->\nroute\n';
  for (const end of ['<!--axstack:end-->', '<!--\naxstack:end\n-->', '<!-- axstack:end  -->']) {
    put(claude, opening + end);
    preview(2);
  }
  put(claude, opening + '<!-- axstack:end -->\n');
  preview();
});

test('reject ambiguous Axstack delimiters in destinations and profile inputs', () => {
  for (const delimiter of ['axstack context:begin v1', 'axstack_context:end',
    'axstack-begin v2', 'axstack-end', 'Axstack.context:begin v1', 'axstack:unknown']) {
    const comment = `<!-- ${delimiter} -->\n`;
    expect(() => projectContext(comment, core, null)).toThrow();
    put(`${profile}/core.md`, comment + core);
    preview(2);
    put(`${profile}/core.md`, core);
    put(`${profile}/legacy.md`, comment);
    preview(2);
    rmSync(`${home}/${profile}/legacy.md`);
  }
});

test('unrelated comments and review metadata retain their bytes', () => {
  for (const tag of ['note', 'axstack-review r=1', 'axstack-scope: docs/**', 'axstack-author lab=google']) {
    const comment = `<!-- ${tag} -->\n`;
    expect(projectContext(comment, core, null)).toBe(comment + '\n' + block);
  }
});
