import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';

// Runs docs/upgrading-v6.md as written. Each heading starts a scenario with a
// fresh home and work directory. A `json` or `markdown` block named by a path
// becomes that file in the work directory; a longer fence lets a markdown file
// hold its own Mermaid fence. Each `sh exit=N` line must exit N, and a
// following `text` block lists output the line must contain. `before=M` marks
// the 5.0.0 behavior of that line. Nothing is substituted and only the
// entrypoints below run, so that the page cannot execute anything else.
// Set UPGRADE_V6_BEFORE_ROOT to an extracted `git archive v5.0.0` to replay
// each scenario on 5.0.0 through its last `before=` line.
const root = `${import.meta.dir}/../..`;
const guide = readFileSync(`${root}/docs/upgrading-v6.md`, 'utf8');
const titles = ['Dispatch inputs', 'Fleet snapshots with hosts', 'Dense overviews in LR', 'Council packet credits'];
const entrypoints = {
  'axstack dispatch': ['bin/axstack.js', 'dispatch'],
  'axstack fleet facts': ['bin/axstack.js', 'fleet', 'facts'],
  'bun skills/axstack/scripts/mermaid-check.js': ['skills/axstack/scripts/mermaid-check.js'],
};

const scenarios = guide.split(/^## /m).slice(1).map(section => ({
  title: section.split('\n')[0],
  blocks: [...section.matchAll(/^(`{3,})(\w+)([^\n]*)\n([\s\S]*?)^\1$/gm)]
    .map(([, , lang, info, body]) => ({ lang, info: info.trim(), body })),
})).filter(({ blocks }) => blocks.some(({ lang }) => lang === 'sh'));

const isFile = ({ lang }) => lang === 'json' || lang === 'markdown';
const stated = ({ info }) => Object.fromEntries(info.split(/\s+/).map(pair => pair.split('=')));
// A file path is one plain relative name, so that no block writes outside its work directory.
const safePath = (path) => /^[\w-]+\.(json|md)$/.test(path);

function command(line, helpers) {
  const prefix = Object.keys(entrypoints).find(name => line === name || line.startsWith(`${name} `));
  if (!prefix) throw Error(`not an allowlisted command: ${line}`);
  const args = line.slice(prefix.length).trim().split(/\s+/).filter(Boolean);
  for (const arg of args) if (!/^[\w./:=-]+$/.test(arg)) throw Error(`unsafe argument: ${line}`);
  const [script, ...fixed] = entrypoints[prefix];
  return [process.execPath, '--no-env-file', `${helpers}/${script}`, ...fixed, ...args];
}

// Play one scenario, stopping after `last` blocks, and return each line's exit.
function play({ blocks }, helpers, last = blocks.length, before = false) {
  const dir = realpathSync(mkdtempSync(`${(process.env.TMPDIR || '/tmp').replace(/\/+$/, '')}/upgrading-v6-`));
  const home = `${dir}/home`;
  const work = `${dir}/work`;
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(work);
  const env = { HOME: home, PATH: process.env.PATH, TMPDIR: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
  const exits = [];
  try {
    for (const [index, block] of blocks.slice(0, last).entries()) {
      if (isFile(block)) {
        expect(safePath(block.info), block.info).toBe(true);
        writeFileSync(`${work}/${block.info}`, block.body, { mode: 0o600 });
      }
      if (block.lang !== 'sh') continue;
      const { exit: now, before: then } = stated(block);
      const exit = Number(before && then !== undefined ? then : now);
      const next = blocks[index + 1];
      const diagnostics = !before && next?.lang === 'text' ? next.body.split('\n').filter(Boolean) : [];
      if (!before && exit) expect(diagnostics.length, block.body).toBeGreaterThan(0);
      for (const line of block.body.split('\n').filter(Boolean)) {
        const result = Bun.spawnSync(command(line, helpers), { cwd: work, env });
        const out = `${result.stdout}${result.stderr}`;
        expect(result.exitCode, `${line}\n${out}`).toBe(exit);
        for (const diagnostic of diagnostics) expect(out, line).toContain(diagnostic);
        if (!before) expect(out, line).not.toContain('warning:');
        exits.push(exit);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return exits;
}

test('the upgrade guide has four scenarios with safe files, allowlisted commands and stated exits', () => {
  expect(scenarios.map(({ title }) => title)).toEqual(titles);
  for (const { title, blocks } of scenarios) {
    expect(blocks.some(({ info }) => /\bbefore=0\b/.test(info)), title).toBe(true);
    for (const block of blocks) {
      if (isFile(block)) expect(safePath(block.info), block.info).toBe(true);
      if (block.lang !== 'sh') continue;
      for (const value of Object.values(stated(block))) expect([0, 1, 2], block.info).toContain(Number(value));
      for (const line of block.body.split('\n').filter(Boolean)) expect(() => command(line, root)).not.toThrow();
    }
  }
});

for (const title of titles) {
  test(`upgrade guide scenario: ${title}`, () => {
    const scenario = scenarios.find(item => item.title === title);
    const exits = play(scenario, root);
    expect(exits.some(Boolean), title).toBe(true);
    expect(exits.at(-1), title).toBe(0);
    const before = process.env.UPGRADE_V6_BEFORE_ROOT;
    if (before) play(scenario, before, scenario.blocks.findLastIndex(({ info }) => /\bbefore=/.test(info)) + 1, true);
  });
}
