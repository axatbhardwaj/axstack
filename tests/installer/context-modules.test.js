import { beforeEach, expect, test } from 'bun:test';
import {
  linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { runContext } from '../../src/context.js';
import { makeTempRoot } from './helpers.js';

const profile = '.config/axstack/context';
const modules = `${profile}/modules`;
const codex = '.codex/AGENTS.md';
const claude = '.claude/CLAUDE.md';
const core = 'Require consent for sending, independent review and approved delegation.\n';
const trigger = 'Review a widget';
const rule = 'Check widget size.';
const body = 'Widget details 🐝';
const widget = `---\nwhen: ${trigger}\ninline: ${rule}\nruntimes: codex\n---\n${body}`;
const path = `${modules}/widget.md`;
let home;
const put = (file, text) => writeFileSync(`${home}/${file}`, text);
const read = file => readFileSync(`${home}/${file}`, 'utf8');
function run(verb = 'install', hook = undefined) {
  const result = runContext(home, verb, verb !== 'doctor', hook);
  for (const value of [home, trigger, rule, body, 'widget.md', core.trim()]) {
    expect(JSON.stringify(result)).not.toContain(value);
  }
  return result;
}

beforeEach(() => {
  home = makeTempRoot();
  mkdirSync(`${home}/${modules}`, { recursive: true });
  put(`${profile}/core.md`, core);
  put(path, widget);
});

function snapshot(dir = home) {
  const stat = lstatSync(dir, { bigint: true });
  return [stat.ino, stat.ctimeNs, stat.isDirectory() &&
    readdirSync(dir).sort().map(name => snapshot(`${dir}/${name}`))];
}

test('matching, unrelated and skipped reads preserve unconditional core', () => {
  put(`${modules}/design.md`, '---\r\nwhen: Design a bridge\r\n---\r\nPrinciples');
  const result = run();
  expect(result.action).toBe('applied');
  for (const item of result.destinations) {
    const text = read(item.path);
    expect(item.bytes).toBe(Buffer.byteLength(text));
    expect(text).toContain(core);
    expect(text).toContain(`~/${modules}/design.md`);
    expect(text).not.toContain('Principles');
    expect(text).not.toContain(body);
    expect(text.includes(rule)).toBe(item.path === codex);
    expect(text.includes(trigger)).toBe(item.path === codex);
    expect(text.includes(path)).toBe(item.path === codex);
  }
  const index = read(codex);
  expect(index.indexOf('design.md')).toBeLessThan(index.indexOf('widget.md'));
  expect(index).toContain('Hold');
  expect(index).toContain('grants authority');
  // Synthetic harness follows an exact prompt, with no authorization inference.
  function prompt(request, skip = false) {
    const line = index.split('\n').find(row => row.startsWith(`- ${request} → `));
    const file = line?.split('`~/')[1]?.split('`')[0];
    return file && !skip ? read(file) : null;
  }
  expect(prompt(trigger)).toBe(widget);
  expect(prompt('Translate a poem')).toBeNull();
  expect(prompt(trigger, true)).toBeNull();
  expect(index.indexOf(core)).toBeLessThan(index.indexOf(trigger));
  const before = snapshot();
  expect(run('doctor').action).toBe('current');
  expect(run().action).toBe('unchanged');
  expect(snapshot()).toEqual(before);
});

test('trigger drift affects only selected targets and recovery preserves overrides', () => {
  mkdirSync(`${home}/.codex`);
  put(codex, 'override');
  expect(run().action).toBe('applied');
  put(path, widget.replace(trigger, 'Test a widget'));
  expect(run('doctor').destinations.map(row => row.status))
    .toEqual(['current', 'outdated', 'current', 'current']);
  expect(run().action).toBe('applied');
  const updated = read(codex);
  expect(updated).toContain('Test a widget');
  expect(run('uninstall').action).toBe('applied');
  expect(read(codex)).toBe('override');
  expect(run('restore').action).toBe('applied');
  expect(read(codex)).toBe(updated);
});

test('unsafe metadata and paths hold before writing', () => {
  for (const text of [
    'no header', widget.replace('when:', 'other:'), widget.replace(trigger, ' '),
    widget.replace(trigger, 'x\nwhen: y'), widget.replace(rule, ''),
    widget.replace(rule, 'x\ny'), widget.replace(body, '  '),
    widget.replace(body, '<!-- axstack:end -->'), widget.replace(trigger, 'x\u2028y'),
    widget.replace(trigger, 'x\ty'), widget.replace(rule, 'x\x1by'),
    ...['', 'unknown', 'codex,', 'codex,codex'].map(value => widget.replace('codex', value)),
  ]) {
    put(path, text);
    expect(run().action).toBe('held');
    expect(run('doctor').action).toBe('held');
  }
  put(path, widget);
  renameSync(`${home}/${path}`, `${home}/${modules}/bad name.md`);
  expect(run().action).toBe('held');
  expect(readdirSync(home)).toEqual(['.config']);
});

test('reject linked module inputs and directory', () => {
  linkSync(`${home}/${path}`, `${home}/copy`);
  expect(run().action).toBe('held');
  renameSync(`${home}/${path}`, `${home}/original`);
  symlinkSync(`${home}/original`, `${home}/${path}`);
  expect(run().action).toBe('held');
  renameSync(`${home}/${modules}`, `${home}/old`);
  symlinkSync(`${home}/old`, `${home}/${modules}`);
  expect(run().action).toBe('held');
});

test('Antigravity counts UTF-8 index bytes after filtering', () => {
  put(path, widget.replace(rule, ' café'.repeat(4100)).replace('codex', 'claude,antigravity'));
  expect(run().action).toBe('held');
  expect(readdirSync(home)).toEqual(['.config']);
  put(path, widget.replace(rule, ' café'.repeat(4100)));
  expect(run().action).toBe('applied');
});

for (const file of [path, `${modules}/extra.md`]) {
  test(`recheck ${file} before replacing later files and roll back`, () => {
    const result = run('install', () => put(file, widget + '!'));
    expect(result.action).toBe('held');
    expect(() => read(claude)).toThrow();
    expect(() => read(codex)).toThrow();
  });
}

test('source and compiled module plans and installed bytes agree', () => {
  const cli = `${import.meta.dir}/../../bin/axstack`;
  const binary = `${makeTempRoot()}/axstack`;
  expect(Bun.spawnSync([process.execPath, 'build', '--compile',
    `${cli}-aot.js`, '--outfile', binary]).exitCode).toBe(0);
  function exercise(command) {
    const dir = makeTempRoot();
    mkdirSync(`${dir}/${modules}`, { recursive: true });
    writeFileSync(`${dir}/${profile}/core.md`, core);
    writeFileSync(`${dir}/${path}`, widget);
    const plans = [];
    for (const args of [['install'], ['install', '--apply'], ['doctor'], ['install', '--apply']]) {
      const result = Bun.spawnSync([...command, 'context', ...args, '--json'], {
        env: { HOME: dir, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).not.toContain(dir);
      plans.push(JSON.parse(result.stdout.toString()));
    }
    const text = readFileSync(`${dir}/${codex}`, 'utf8');
    expect(text).toContain(trigger);
    return { plans, text };
  }
  expect(exercise([binary])).toEqual(exercise([process.execPath, `${cli}.js`]));
});
