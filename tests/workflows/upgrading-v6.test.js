import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';

// Runs docs/upgrading-v6.md as written. Each heading starts a scenario with a
// fresh home and work directory. A `json` or `markdown` block named by a path
// becomes that file in the work directory; a longer fence lets a markdown file
// hold its own Mermaid fence. Each `sh exit=N` line must exit N, and a
// following `text` block lists output the line must contain. `before=M` marks
// the 5.0.0 behavior of that line. Nothing is substituted and only the
// entrypoints below run, so that the page cannot execute anything else.
// `check=NAME` ties a changed line to one cell of the grid below.
// Set UPGRADE_V6_BEFORE_ROOT to an extracted `git archive v5.0.0` to replay
// each scenario on 5.0.0 through its last `before=` line.
const root = `${import.meta.dir}/../..`;
const guide = readFileSync(`${root}/docs/upgrading-v6.md`, 'utf8');
const titles = ['Dispatch inputs', 'Fleet snapshots with hosts', 'Overviews that were dense', 'Council packet credits',
  'New subcommands', 'Relaxed inputs'];
// Each changed check lists every 5.0.0 outcome it now changes, as `before>after`, so that a missing cell fails
// here instead of in review. A cell with a flag runs as an export probe below.
const GRID = {
  'dispatch-capabilities': ['0>1', '2>1'],
  'dispatch-now': ['0>1', '2>1'],
  'fleet-hosts': ['0>1', '2>1'],
  'overview-shape': ['0>1', '3>1 --svg-out', '3>1 --figure-out'],
  'overview-labels': ['0>1', '3>1 --svg-out'],
  'council-credit': ['0>2'],
  'council-relaxed': ['2>0'],
  'digest-help': ['2>0'],
  'bind-help': ['0>1'],
  'bind-bare': ['1>2'],
  'fleet-view-help': ['1>0'],
  'state-help': ['0>1'],
  'state-backup': ['1>2'],
  'state-backup-help': ['1>0'],
};
// Export probes run outside the guide runner, so that its ban on --svg-out and --browser stays intact.
// Chromium is always missing. The last two are controls, because figure export skips the label check
// and a missing renderer still stops first.
const EXPORTS = [
  { check: 'overview-shape', file: 'overview-before.md', flag: '--svg-out', before: 3, exit: 1,
    says: 'must be a flowchart TB' },
  { check: 'overview-shape', file: 'overview-flat.md', flag: '--figure-out', before: 3, exit: 1,
    says: 'at least one subgraph' },
  { check: 'overview-labels', file: 'overview-wide.md', flag: '--svg-out', before: 3, exit: 1, says: 'is below 12px' },
  { file: 'overview-wide.md', flag: '--figure-out', before: 3, exit: 3, says: 'Chromium unavailable' },
  { file: 'overview-before.md', flag: '--pele', before: 3, exit: 3, says: 'renderer: missing' },
];
// Each entrypoint allows only the flags its scenarios need, and every file argument is one plain fixture
// name, so that the page cannot reach other paths, export files, start a browser or probe live services.
const FILE = /^[\w-]+\.(json|md)$/;
const TIME = /^\d{4}-\d\d-\d\d(T\d\d:\d\d:\d\dZ)?$/;
const WORD = /^[A-Za-z0-9][\w-]*$/;
const entrypoints = {
  'axstack dispatch': {
    script: ['bin/axstack.js', 'dispatch'],
    flags: { '--role': WORD, '--author-lab': WORD, '--settings': FILE, '--usage-file': FILE, '--capabilities': FILE,
      '--now': TIME, '--round': /^\d$/, '--phase': WORD, '--evidence': FILE, '--council': null, '--json': null },
    // Usage and settings files, or an evidence-only check, keep dispatch from probing live quota.
    offline: (seen) => seen.has('--evidence') || (seen.has('--settings') && seen.has('--usage-file')),
  },
  'axstack fleet facts': { script: ['bin/axstack.js', 'fleet', 'facts'], flags: { '--snapshot': FILE, '--now': TIME } },
  'axstack fleet view': { script: ['bin/axstack.js', 'fleet', 'view'], flags: { '--help': null } },
  // Bind may only print help or hold without naming a repository, so that it never reaches gh.
  'axstack bind': { script: ['bin/axstack.js', 'bind'], flags: { '--yes': null, '--help': null } },
  // State backup only previews the fixture home, so that nothing outside it is read or written.
  'axstack state': { script: ['bin/axstack.js', 'state'], flags: { '--yes': null, '--help': null } },
  'axstack state backup': { script: ['bin/axstack.js', 'state', 'backup'], flags: { '--help': null } },
  'bun skills/axstack/scripts/mermaid-check.js': {
    script: ['skills/axstack/scripts/mermaid-check.js'], flags: { '--overview': null }, positional: FILE,
  },
  'bun skills/axstack/scripts/ticket-check.js': {
    script: ['skills/axstack/scripts/ticket-check.js'], flags: { '--spec': FILE },
  },
  'bun skills/axstack/scripts/pr-digest.js': {
    script: ['skills/axstack/scripts/pr-digest.js'], flags: { '--help': null },
  },
};

const parse = (text) => text.split(/^## /m).slice(1).map(section => ({
  title: section.split('\n')[0],
  blocks: [...section.matchAll(/^(`{3,})(\w+)([^\n]*)\n([\s\S]*?)^\1$/gm)]
    .map(([, , lang, info, body]) => ({ lang, info: info.trim(), body })),
})).filter(({ blocks }) => blocks.some(({ lang }) => lang === 'sh'));
const scenarios = parse(guide);
const lines = (block) => block.body.split('\n').filter(line => line.trim());

const isFile = ({ lang }) => lang === 'json' || lang === 'markdown';
const stated = ({ info }) => Object.fromEntries(info.split(/\s+/).map(pair => pair.split('=')));
// A file path is one plain relative name, so that no block writes outside its work directory.
const safePath = (path) => FILE.test(path);

function command(line, helpers) {
  // The longest matching name wins, so that `axstack state backup` never reads as `axstack state`.
  const prefix = Object.keys(entrypoints).filter(name => line === name || line.startsWith(`${name} `))
    .sort((a, b) => b.length - a.length)[0];
  if (!prefix) throw Error(`not an allowlisted command: ${line}`);
  const { script, flags, positional, offline } = entrypoints[prefix];
  const args = line.slice(prefix.length).trim().split(/\s+/).filter(Boolean);
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (Object.hasOwn(flags, arg) && !seen.has(arg)) {
      seen.add(arg);
      if (flags[arg] === null) continue;
      if (!flags[arg].test(args[i + 1] ?? '')) throw Error(`unsafe value for ${arg}: ${line}`);
      i++;
    } else if (positional && !seen.has('positional') && positional.test(arg)) seen.add('positional');
    else throw Error(`unsafe argument ${arg}: ${line}`);
  }
  if (offline && !offline(seen)) throw Error(`not offline: ${line}`);
  return [process.execPath, '--no-env-file', `${helpers}/${script[0]}`, ...script.slice(1), ...args];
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
      for (const line of lines(block)) {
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

const changed = (block) => {
  const { exit, before } = stated(block);
  return block.lang === 'sh' && before !== undefined && before !== exit;
};

test('the upgrade guide has six scenarios with safe files, allowlisted commands and stated exits', () => {
  expect(scenarios.map(({ title }) => title)).toEqual(titles);
  for (const { title, blocks } of scenarios) {
    expect(blocks.some(changed), title).toBe(true);
    for (const block of blocks) {
      if (isFile(block)) expect(safePath(block.info), block.info).toBe(true);
      if (block.lang !== 'sh') continue;
      const { exit, before } = stated(block);
      for (const value of [exit, before].filter(v => v !== undefined)) {
        expect([0, 1, 2], block.info).toContain(Number(value));
      }
      for (const line of lines(block)) expect(() => command(line, root)).not.toThrow();
    }
  }
});

test('the guide runner refuses flags, paths and live probes outside its scenarios', () => {
  for (const line of [
    'axstack dispatch --role axstack-reviewer --json',
    'axstack dispatch --settings settings.json --usage-file usage.json --catalog-dir caches --json',
    'axstack dispatch --settings settings.json --usage-file usage.json --capabilities ../capabilities.json',
    'axstack dispatch --settings settings.json --settings other.json --usage-file usage.json',
    'axstack fleet facts --snapshot /etc/passwd',
    'bun skills/axstack/scripts/mermaid-check.js --overview --svg-out out overview.md',
    'bun skills/axstack/scripts/mermaid-check.js --overview --browser chromium overview.md',
    'bun skills/axstack/scripts/mermaid-check.js --overview overview.md other.md',
    'bun skills/axstack/scripts/ticket-check.js tickets.json',
    'bun skills/axstack/scripts/other.js',
    'axstack dispatch --settings settings.json --usage-file usage.json --phase -h --json',
    'axstack dispatch --settings settings.json --usage-file usage.json --role --help --json',
    'bun skills/axstack/scripts/pr-digest.js --input digest.json',
    'axstack bind --context owner/repo',
    'axstack bind --apply',
    'axstack state backup --json --yes',
    'axstack state restore',
  ]) expect(() => command(line, root), line).toThrow();
});

// One cell per runnable command, so that a changed block without a command covers nothing.
function gridCells(list) {
  const found = [];
  for (const block of list.flatMap(({ blocks }) => blocks)) {
    if (block.lang !== 'sh') continue;
    const { exit, before, check } = stated(block);
    if (!changed(block)) {
      if (check !== undefined) throw Error(`check on an unchanged block: ${block.info}`);
      continue;
    }
    if (!Object.hasOwn(GRID, check)) throw Error(`undeclared check: ${block.info}`);
    if (!lines(block).length) throw Error(`changed block has no command: ${block.info}`);
    for (const line of lines(block)) {
      command(line, root);
      found.push(`${check} ${before}>${exit}`);
    }
  }
  for (const { check, before, exit, flag } of EXPORTS) if (check) found.push(`${check} ${before}>${exit} ${flag}`);
  return [...new Set(found)].sort();
}

test('every changed exit is one declared grid cell, and every grid cell is covered', () => {
  const declared = Object.entries(GRID).flatMap(([check, cells]) => cells.map(cell => `${check} ${cell}`));
  expect(gridCells(scenarios)).toEqual(declared.sort());
});

test('a changed block without a runnable command covers no cell', () => {
  const empty = '## Empty\n\n```sh exit=1 before=0 check=fleet-hosts\n\n```\n';
  expect(() => gridCells(parse(empty))).toThrow('changed block has no command');
});

test('export probes change only where the grid says, and the controls keep exit 3', () => {
  const file = (name) => scenarios.flatMap(({ blocks }) => blocks).find(({ info }) => info === name).body;
  const tmp = (process.env.TMPDIR || '/tmp').replace(/\/+$/, '');
  const dir = realpathSync(mkdtempSync(`${tmp}/upgrading-v6-export-`));
  const env = { HOME: dir, PATH: process.env.PATH, TMPDIR: dir, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
  try {
    for (const probe of EXPORTS) {
      writeFileSync(`${dir}/${probe.file}`, file(probe.file), { mode: 0o600 });
      const args = probe.flag === '--pele' ? ['--pele', `${dir}/missing-pele.js`]
        : [probe.flag, `${dir}/out`, '--browser', `${dir}/missing-chromium`];
      const roots = [[root, probe.exit], [process.env.UPGRADE_V6_BEFORE_ROOT, probe.before]].filter(([path]) => path);
      for (const [helpers, exit] of roots) {
        const script = `${helpers}/skills/axstack/scripts/mermaid-check.js`;
        const argv = [process.execPath, '--no-env-file', script, '--overview', ...args, probe.file];
        const result = Bun.spawnSync(argv, { cwd: dir, env });
        const out = `${result.stdout}${result.stderr}`;
        expect(result.exitCode, `${helpers} ${probe.flag} ${probe.file}\n${out}`).toBe(exit);
        if (helpers === root) expect(out, probe.file).toContain(probe.says);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Changing the packet changes what the judges ranked, so that the fix must show three fresh judgments.
test('the council fix records fresh judges for the corrected packet', () => {
  const council = scenarios.find(({ title }) => title === 'Council packet credits');
  const file = (name) => JSON.parse(council.blocks.find(({ info }) => info === name).body);
  const [before, after] = [file('council-before.json'), file('council.json')];
  expect(after.packetDigest).not.toBe(before.packetDigest);
  expect(after.briefDigest).toBe(before.briefDigest);
  const oldRuns = new Set(before.judges.map(({ run }) => run));
  for (const judge of after.judges) {
    expect(oldRuns.has(judge.run), judge.run).toBe(false);
    expect(judge.packetDigest).toBe(after.packetDigest);
  }
});

for (const title of titles) {
  test(`upgrade guide scenario: ${title}`, () => {
    const scenario = scenarios.find(item => item.title === title);
    const exits = play(scenario, root);
    expect(exits.at(-1), title).toBe(0);
    const before = process.env.UPGRADE_V6_BEFORE_ROOT;
    if (before) play(scenario, before, scenario.blocks.findLastIndex(({ info }) => /\bbefore=/.test(info)) + 1, true);
  });
}
