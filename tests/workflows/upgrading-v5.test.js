import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { localHostname } from '../../src/context-hosts.js';

// Runs docs/upgrading-v5.md as written. Each heading starts a scenario with a
// fresh home and work directory. A `json` or `markdown` block named by a path
// becomes that file: `~/` paths land in the fixture home with private modes.
// Each `sh exit=N` line must exit N, and a following `text` block lists output
// the line must contain. `before=M` marks the 4.0.0 behavior of that line.
// Only $HOSTNAME is substituted and only the entrypoints below run, so that the
// page cannot execute anything else.
// Set UPGRADE_V5_BEFORE_ROOT to an extracted `git archive v4.0.0` to replay
// each scenario on 4.0.0 through its last `before=` line.
// A kernel hostname that cannot name a card, or that equals the guide's other
// card, skips only the add-card run, because no card can fix that host.
const root = `${import.meta.dir}/../..`;
const guide = readFileSync(`${root}/docs/upgrading-v5.md`, 'utf8');
const hostname = localHostname();
const titles = ['Large ticket maps', "Another host's card only", 'An empty hosts directory'];
const cardable = hostname !== null && hostname !== 'other-box';
const hostsDir = '~/.config/axstack/context/hosts';
const entrypoints = {
  'axstack context install': ['bin/axstack.js', 'context', 'install'],
  'axstack context doctor': ['bin/axstack.js', 'context', 'doctor'],
  'bun skills/axstack/scripts/ticket-check.js': ['skills/axstack/scripts/ticket-check.js'],
};

const scenarios = guide.split(/^#{2,3} /m).slice(1).map(section => ({
  title: section.split('\n')[0],
  blocks: [...section.matchAll(/^```(\w+)([^\n]*)\n([\s\S]*?)^```$/gm)]
    .map(([, lang, info, body]) => ({ lang, info: info.trim(), body })),
})).filter(({ blocks }) => blocks.some(({ lang }) => lang === 'sh'));

const fill = (text) => {
  if (text.includes('$HOSTNAME') && hostname === null) throw Error('$HOSTNAME needs a cardable kernel hostname');
  return text.replaceAll('$HOSTNAME', hostname);
};
const local = (home, path) => (path.startsWith('~/') ? `${home}/${path.slice(2)}` : null);
const isFile = ({ lang }) => lang === 'json' || lang === 'markdown';
const stated = ({ info }) => Object.fromEntries(info.split(/\s+/).map(pair => pair.split('=')));

// A file path is `~/` or relative, with plain segments only, so that no block writes outside its temp dir.
function safePath(path) {
  const segments = (path.startsWith('~/') ? path.slice(2) : path).split('/');
  return path !== '' && !path.startsWith('/') && segments.every(part => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..');
}

function command(line, helpers, home) {
  if (line === `mkdir ${hostsDir}`) return () => mkdirSync(local(home, hostsDir), { mode: 0o700 });
  if (line === `rmdir ${hostsDir}`) return () => rmdirSync(local(home, hostsDir));
  const prefix = Object.keys(entrypoints).find(name => line === name || line.startsWith(`${name} `));
  if (!prefix) throw Error(`not an allowlisted command: ${line}`);
  const args = line.slice(prefix.length).trim().split(/\s+/).filter(Boolean);
  for (const arg of args) if (!/^[\w./=-]+$/.test(arg)) throw Error(`unsafe argument: ${line}`);
  const [script, ...fixed] = entrypoints[prefix];
  return [process.execPath, '--no-env-file', `${helpers}/${script}`, ...fixed, ...args];
}

function run(line, helpers, home, work) {
  const step = command(line, helpers, home);
  if (typeof step === 'function') {
    step();
    return { code: 0, out: '' };
  }
  const env = { HOME: home, PATH: process.env.PATH, TMPDIR: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
  const result = Bun.spawnSync(step, { cwd: work, env });
  return { code: result.exitCode, out: `${result.stdout}${result.stderr}` };
}

function write(block, home, work) {
  const path = fill(block.info);
  expect(safePath(path), block.info).toBe(true);
  const target = local(home, path) ?? `${work}/${path}`;
  mkdirSync(target.slice(0, target.lastIndexOf('/')), { recursive: true, mode: 0o700 });
  writeFileSync(target, fill(block.body), { mode: 0o600 });
}

// Play one scenario, stopping after `last` blocks, and return each line's exit.
function play({ blocks }, helpers, last = blocks.length, before = false) {
  // Context homes must be canonical, so that a trailing slash or symlink in TMPDIR cannot read as unsafe.
  const dir = realpathSync(mkdtempSync(`${(process.env.TMPDIR || '/tmp').replace(/\/+$/, '')}/upgrading-v5-`));
  const home = `${dir}/home`;
  const work = `${dir}/work`;
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(work);
  const exits = [];
  try {
    for (const [index, block] of blocks.slice(0, last).entries()) {
      if (isFile(block)) write(block, home, work);
      if (block.lang !== 'sh') continue;
      const { exit: now, before: then } = stated(block);
      const exit = Number(before && then !== undefined ? then : now);
      const next = blocks[index + 1];
      const diagnostics = !before && next?.lang === 'text' ? next.body.split('\n').filter(Boolean) : [];
      if (!before && exit) expect(diagnostics.length, block.body).toBeGreaterThan(0);
      for (const line of block.body.split('\n').filter(Boolean)) {
        const result = run(line, helpers, home, work);
        expect(result.code, `${line}\n${result.out}`).toBe(exit);
        for (const diagnostic of diagnostics) expect(result.out, line).toContain(diagnostic);
        // The guide's own examples follow the release's naming advice.
        if (!before) expect(result.out, line).not.toContain('warning:');
        exits.push(exit);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return exits;
}

// Checked on every host without running anything, so that a skipped run still has its structure proven.
test('the upgrade guide has three scenarios with safe files, allowlisted commands and stated exits', () => {
  expect(scenarios.map(({ title }) => title)).toEqual(titles);
  for (const { title, blocks } of scenarios) {
    expect(blocks.some(({ info }) => /\bbefore=0\b/.test(info)), title).toBe(true);
    for (const block of blocks) {
      if (isFile(block)) expect(safePath(block.info.replaceAll('$HOSTNAME', 'host')), block.info).toBe(true);
      if (block.lang !== 'sh') continue;
      for (const value of Object.values(stated(block))) expect([0, 1, 2], block.info).toContain(Number(value));
      for (const line of block.body.split('\n').filter(Boolean)) expect(() => command(line, root, '/nonexistent')).not.toThrow();
    }
  }
});

// The large map uses the vote format of its own release, so only the other scenarios run on current code.
for (const title of titles.slice(1)) {
  test.skipIf(title === titles[1] && !cardable)(`upgrade guide scenario: ${title}`, () => {
    const scenario = scenarios.find(item => item.title === title);
    const exits = play(scenario, root);
    expect(exits.some(Boolean), title).toBe(true);
    expect(exits.at(-1), title).toBe(0);
    const before = process.env.UPGRADE_V5_BEFORE_ROOT;
    if (before) play(scenario, before, scenario.blocks.findLastIndex(({ info }) => /\bbefore=/.test(info)) + 1, true);
  });
}
