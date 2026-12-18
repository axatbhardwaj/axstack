import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { localHostname } from '../../src/context-hosts.js';
import { HOSTS } from '../../skills/voa/scripts/observations.js';

// Runs docs/upgrading-v7.md as written. Each heading starts a scenario with a
// fresh home and work directory. A `json` or `markdown` block named by a path
// becomes that file: a plain name in the work directory, or a progress file
// under state/runs/<dir>/ with owner-only modes. Each `sh exit=N` line must exit
// N, and a following `text` block lists output the line must contain.
// `before=M` marks the 6.0.0 behavior of that line, and `check=NAME` ties it to
// one cell of the grid below. A test-owned gh first on PATH answers reads from
// github.json, so that no line reaches GitHub. Only $STATE (a private state
// directory) and $HOSTNAME (this host's short name) are substituted, in command
// lines and file bodies, and only the entrypoints below run, so that the page
// cannot execute anything else.
// Set UPGRADE_V7_BEFORE_ROOT to an extracted `git archive v6.0.0` to replay
// each scenario and probe on 6.0.0 through its last `before=` line.
const root = `${import.meta.dir}/../..`;
const guide = readFileSync(`${root}/docs/upgrading-v7.md`, 'utf8');
const before6 = process.env.UPGRADE_V7_BEFORE_ROOT;
const HOST = localHostname();
// VOA reads back only for its five fleet hosts, so that its scenario runs where VOA can and skips elsewhere, such as CI.
const VOA_HOST = HOSTS.includes(HOST);
const titles = ['Renamed repositories', 'GitHub Enterprise hosts', 'Returned pull request identity',
  'Invalid UTF-8 from gh', 'Requests outside GitHub names', 'Malformed saved reads', 'Deeply nested wait records',
  'Typed pull request dependencies', 'VOA readback of a nested record', 'The host subcommand', 'Workflow probe timing',
  'Codex config headers on Bun 1.3.14', 'The npm bin entry'];
// Sections whose inputs run only as probes below, because they need a T3 run, a Bun version or an old env.
const PROBE_SECTIONS = ['Workflow probe timing', 'Codex config headers on Bun 1.3.14', 'The npm bin entry'];
// Each changed check lists every 6.0.0 outcome it now changes, as `before>after`, so that a missing cell fails
// here. A cell whose input cannot sit on the page (a generated size, a T3 run or a clock step) is a probe below.
const GRID = {
  'forge-renamed': ['0>2'],
  'forge-host': ['0>2'],
  'forge-identity': ['0>2'],
  'forge-utf8': ['0>2'],
  'forge-owner': ['0>1', '2>1'],
  'forge-number': ['0>1', '2>1'],
  'forge-nodes': ['1>2'],
  'forge-markers': ['1>2'],
  'forge-proto': ['0>2'],
  'wait-depth': ['0>2'],
  'status-depth': ['0>2'],
  'status-size': ['0>2', '1>2'],
  'hold-depth': ['2>1'],
  'voa-depth': ['0>2'],
  'wait-pr': ['0>2'],
  'voa-pr': ['0>2'],
  'hold-pr': ['2>0', '2>1'],
  'host-help': ['0>1'],
  'host-check-help': ['1>0'],
  'toml-header': ['0>2'],
  'bin-shebang': ['0>1'],
  'workflow-late': ['1>0'],
  'workflow-clock': ['0>1', '1>0'],
};
// Each entrypoint allows only the flags its scenarios need, and every file argument is one plain fixture name.
const FILE = /^[\w-]+\.(json|md)$/;
const STATE_FILE = /^state\/runs\/[\w-]+\/progress\.md$/;
const WORD = /^[A-Za-z0-9][\w.-]*$/;
const SLUG = /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const entrypoints = {
  'bun skills/axstack/scripts/forge-collect.js collect': {
    script: ['skills/axstack/scripts/forge-collect.js', 'collect'],
    flags: { '--repo': SLUG, '--pr': /^[1-9]\d{0,19}$/, '--input': FILE, '--json': null },
  },
  'bun skills/axstack/scripts/wait-record.js read': {
    script: ['skills/axstack/scripts/wait-record.js', 'read'],
    flags: { '--thread': WORD, '--run': WORD, '--state-dir': /^\$STATE$/, '--host-for-test': WORD },
  },
  'bun skills/axstack/scripts/status-screen.js render': {
    script: ['skills/axstack/scripts/status-screen.js', 'render'], flags: { '--input': FILE, '--now': TIME },
  },
  'bun skills/axstack/scripts/status-screen.js changed': {
    script: ['skills/axstack/scripts/status-screen.js', 'changed'],
    flags: { '--input': FILE, '--now': TIME, '--previous': /^-$/ },
  },
  'bun skills/axstack/scripts/hold-check.js classify': {
    script: ['skills/axstack/scripts/hold-check.js', 'classify'], flags: { '--input': FILE, '--json': null },
  },
  // VOA reads only through its local route here, because the input names `local: true` and a fixture stateDir.
  // host may only print help here, so that no line runs host checks against the real machine.
  'axstack host': { script: ['bin/axstack.js', 'host'], flags: { '--yes': null, '--help': null } },
  'axstack host check': { script: ['bin/axstack.js', 'host', 'check'], flags: { '--help': null }, required: ['--help'] },
  'bun skills/voa/scripts/voa.js': {
    script: ['skills/voa/scripts/voa.js'], flags: { '--mode': /^readback$/, '--input': FILE },
  },
};

// Headings and fences are read line by line, so that a `## Wait` inside a fixture never starts a scenario.
function parse(text) {
  const sections = [];
  let fence = null;
  let block = null;
  for (const line of text.split('\n')) {
    if (!fence && line.startsWith('## ')) {
      sections.push({ title: line.slice(3), blocks: [] });
      continue;
    }
    const open = /^(`{3,})(\w+)(.*)$/.exec(line);
    if (!fence && open) {
      fence = open[1];
      block = { lang: open[2], info: open[3].trim(), body: '' };
      continue;
    }
    if (fence && line === fence) {
      sections.at(-1)?.blocks.push(block);
      fence = null;
      continue;
    }
    if (fence) block.body += `${line}\n`;
  }
  return sections;
}
const sections = parse(guide);
const scenarios = sections.filter(({ blocks }) => blocks.some(({ lang }) => lang === 'sh'));
const lines = (block) => block.body.split('\n').filter(line => line.trim());
const isFile = ({ lang }) => lang === 'json' || lang === 'markdown';
const stated = ({ info }) => Object.fromEntries(info.split(/\s+/).filter(Boolean).map(pair => pair.split('=')));
const safePath = (path) => FILE.test(path) || STATE_FILE.test(path);
const changed = (block) => {
  const { exit, before } = stated(block);
  return block.lang === 'sh' && before !== undefined && before !== exit;
};
const fill = (text, state) => text.replaceAll('$STATE', state).replaceAll('$HOSTNAME', HOST ?? 'unknown-host');

function command(line, helpers, state = '$STATE') {
  // The longest matching name wins, so that a shorter prefix never claims another entrypoint's flags.
  const prefix = Object.keys(entrypoints).filter(name => line === name || line.startsWith(`${name} `))
    .sort((a, b) => b.length - a.length)[0];
  if (!prefix) throw Error(`not an allowlisted command: ${line}`);
  const { script, flags, required = [] } = entrypoints[prefix];
  const args = line.slice(prefix.length).trim().split(/\s+/).filter(Boolean);
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!Object.hasOwn(flags, arg) || seen.has(arg)) throw Error(`unsafe argument ${arg}: ${line}`);
    seen.add(arg);
    if (flags[arg] === null) continue;
    if (!flags[arg].test(args[i + 1] ?? '')) throw Error(`unsafe value for ${arg}: ${line}`);
    i++;
  }
  for (const flag of required) if (!seen.has(flag)) throw Error(`missing ${flag}: ${line}`);
  return [process.execPath, '--no-env-file', `${helpers}/${script[0]}`, ...script.slice(1), ...args.map(a => fill(a, state))];
}

// A test-owned gh answers each GraphQL read from github.json by owner/name#number, and anything else is GitHub's
// not-found, so that every answer is fixed data and nothing reaches the network. An entry {rawBase64} is written as
// raw bytes. Every query is logged, so that the test can check the release still selects the fields it compares.
const FAKE_GH = `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
const value = (key) => args.find((arg) => arg.startsWith(key + '='))?.slice(key.length + 1);
fs.appendFileSync(process.env.GH_LOG, JSON.stringify(value('query') ?? '') + '\\n');
const reads = JSON.parse(fs.readFileSync(process.env.GITHUB_FIXTURE, 'utf8'));
const key = value('owner') + '/' + value('name') + '#' + value('number');
const hit = Object.hasOwn(reads, key) ? reads[key] : null;
if (args[0] !== 'api' || args[1] !== 'graphql' || hit === null) {
  console.log(JSON.stringify({ errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a Repository' }] }));
  process.exit(1);
}
if (Object.hasOwn(hit, 'rawBase64')) process.stdout.write(Buffer.from(hit.rawBase64, 'base64'));
else console.log(JSON.stringify(hit));
`;

function tempDir(prefix) {
  return realpathSync(mkdtempSync(`${(process.env.TMPDIR || '/tmp').replace(/\/+$/, '')}/${prefix}`));
}

function write(block, work, state) {
  expect(safePath(block.info), block.info).toBe(true);
  const target = `${work}/${block.info}`;
  if (STATE_FILE.test(block.info)) {
    const run = target.slice(0, target.lastIndexOf('/'));
    for (const dir of [state, `${state}/runs`, `${state}/coordinator-runs`, run]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  writeFileSync(target, fill(block.body, state), { mode: 0o600 });
}

// Play one scenario, stopping after `last` blocks, and return each line's exit.
function play({ blocks }, helpers, last = blocks.length, before = false) {
  const dir = tempDir('upgrading-v7-');
  const home = `${dir}/home`;
  const work = `${dir}/work`;
  const state = `${work}/state`;
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(work);
  mkdirSync(`${dir}/bin`);
  writeFileSync(`${dir}/bin/gh`, FAKE_GH, { mode: 0o700 });
  const env = { HOME: home, PATH: `${dir}/bin:${process.env.PATH}`, TMPDIR: home, GITHUB_FIXTURE: `${work}/github.json`,
    GH_LOG: `${dir}/gh.log`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
  const exits = [];
  try {
    for (const [index, block] of blocks.slice(0, last).entries()) {
      if (isFile(block)) write(block, work, state);
      if (block.lang !== 'sh') continue;
      const { exit: now, before: then } = stated(block);
      const exit = Number(before && then !== undefined ? then : now);
      const next = blocks[index + 1];
      const diagnostics = !before && next?.lang === 'text' ? lines(next) : [];
      if (!before && exit) expect(diagnostics.length, block.body).toBeGreaterThan(0);
      for (const line of lines(block)) {
        const result = Bun.spawnSync(command(line, helpers, state), { cwd: work, env });
        const out = `${result.stdout}${result.stderr}`;
        expect(result.exitCode, `${line}\n${out}`).toBe(exit);
        for (const diagnostic of diagnostics) expect(out, line).toContain(diagnostic);
        exits.push(exit);
      }
    }
    // The release must still ask GitHub for the identity it compares, so that the fake cannot hide a broken query.
    if (!before && existsSync(env.GH_LOG)) {
      for (const query of readFileSync(env.GH_LOG, 'utf8').trim().split('\n').map(JSON.parse)) {
        expect(query, 'live query').toMatch(/\bnameWithOwner\b/);
        expect(query, 'live query').toMatch(/\burl\b/);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return exits;
}

// Probes run inputs that cannot sit on the page. Each names its cell and both exits, and runs against each root.
const page = (name) => sections.flatMap(({ blocks }) => blocks).find(({ info }) => info === name).body;
const nest = (depth) => { let value = 0; for (let i = 0; i < depth; i++) value = [value]; return value; };

function screenProbe(extra) {
  return (helpers, dir) => {
    const input = JSON.parse(page('status.json'));
    input.record = { ...input.record, notes: extra() };
    writeFileSync(`${dir}/input.json`, JSON.stringify(input));
    const script = `${helpers}/skills/axstack/scripts/status-screen.js`;
    return ['render', 'changed'].map(mode => Bun.spawnSync([process.execPath, '--no-env-file', script, mode,
      '--input', `${dir}/input.json`, '--now', '2026-12-11T10:00:00Z', ...(mode === 'changed' ? ['--previous', '-'] : [])])
      .exitCode);
  };
}

// A fake t3 refuses `start` NOT_LOADED_STARTS times with T3's exact not-loaded message, then completes the run after
// COMPLETE_MS; CLOCK_STEP_MS steps the wall clock after its first reading, as an NTP correction would.
const FAKE_T3 = `#!${process.execPath}
const fs = require('fs');
const dir = process.env.FAKE_T3_DIR, verb = process.argv[3];
const count = (f) => { const p = dir + '/' + f; const n = (fs.existsSync(p) ? Number(fs.readFileSync(p, 'utf8')) : 0) + 1; fs.writeFileSync(p, String(n)); return n; };
const run = (status) => ({ runId: 'run-1', workflow: 'axstack-probe', version: '1.0.0', status,
  result: status === 'completed' ? { workflow: 'axstack-probe@1.0.0', binding: 'pass' } : null });
if (verb === 'start') {
  if (count('starts') <= Number(process.env.NOT_LOADED_STARTS)) {
    process.stderr.write('This server defines no workflows yet. Add a file to the workflows folder of its T3 home.\\n');
    process.exit(1);
  }
  fs.writeFileSync(dir + '/started', String(Date.now()));
  console.log(JSON.stringify({ run: run('running') }));
} else if (verb === 'show') {
  const done = Date.now() - Number(fs.readFileSync(dir + '/started', 'utf8')) >= Number(process.env.COMPLETE_MS);
  console.log(JSON.stringify({ run: run(done ? 'completed' : 'running') }));
} else console.log('{}');
`;
const CLOCK = `const real = Date.now.bind(Date); let reads = 0; const step = Number(process.env.CLOCK_STEP_MS);
Date.now = () => real() + (++reads > 1 ? step : 0);
`;
function workflowProbe({ refusals = 0, step = 0, completeMs }) {
  return (helpers, dir) => {
    writeFileSync(`${dir}/t3`, FAKE_T3, { mode: 0o700 });
    writeFileSync(`${dir}/clock.js`, CLOCK);
    writeFileSync(`${dir}/probe.js`, `const { requireProbe } = await import(${JSON.stringify(`${helpers}/src/workflow-t3.js`)});
try { await requireProbe(${JSON.stringify(`${dir}/t3`)}, '/nonexistent-base', 'axstack-probe', '1.0.0'); process.exit(0); }
catch { process.exit(1); }
`);
    mkdirSync(`${dir}/t3-state`);
    const env = { PATH: process.env.PATH, HOME: dir, FAKE_T3_DIR: `${dir}/t3-state`, NOT_LOADED_STARTS: String(refusals),
      CLOCK_STEP_MS: String(step), COMPLETE_MS: String(completeMs) };
    return [Bun.spawnSync([process.execPath, '--no-env-file', '--preload', `${dir}/clock.js`, `${dir}/probe.js`],
      { cwd: dir, env }).exitCode];
  };
}

// The Codex status-line harness parses ~/.codex/config.toml. Bun 1.3.14 accepted some malformed headers that 7.0.0's
// strict header check holds, while later Bun rejects them on both versions, so that the 6.0.0 exit depends on Bun.
function tomlProbe(config) {
  return (helpers, dir) => {
    for (const sub of ['.config', '.config/axstack', '.config/axstack/harness', '.codex']) mkdirSync(`${dir}/${sub}`, { mode: 0o700 });
    writeFileSync(`${dir}/.config/axstack/harness/codex-status-line.toml`, '[tui]\nstatus_line = ["model"]\n', { mode: 0o600 });
    writeFileSync(`${dir}/.codex/config.toml`, config, { mode: 0o600 });
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir };
    return [Bun.spawnSync([process.execPath, '--no-env-file', `${helpers}/bin/axstack.js`, 'harness', 'doctor', '--json'],
      { cwd: dir, env }).exitCode];
  };
}

// The kernel passes a shebang's interpreter one argument holding the rest of the line. An env without -S (BusyBox,
// coreutils before 8.30) takes "-S bun ..." as an unknown option, so that the npm bin fails before Bun starts.
const OLD_ENV = `#!${process.execPath}
const [first, ...rest] = process.argv.slice(2);
if (first.startsWith('-')) { process.stderr.write("env: invalid option -- '" + first[1] + "'\\n"); process.exit(1); }
process.exit(Bun.spawnSync([Bun.which(first), ...rest], { stdio: ['inherit', 'inherit', 'inherit'] }).exitCode);
`;
function shebangProbe(envPath) {
  return (helpers, dir) => {
    const bin = JSON.parse(readFileSync(`${helpers}/package.json`, 'utf8')).bin.axstack;
    const line = readFileSync(`${helpers}/${bin}`, 'utf8').split('\n')[0];
    const [interpreter, ...arg] = line.slice(2).trim().split(' ');
    expect(interpreter).toBe('/usr/bin/env');
    let env = interpreter;
    if (envPath === 'old') {
      env = `${dir}/env`;
      writeFileSync(env, OLD_ENV, { mode: 0o700 });
    }
    const argv = [env, ...(arg.length ? [arg.join(' ')] : []), `${helpers}/${bin}`, '--version'];
    return [Bun.spawnSync(argv, { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir } }).exitCode];
  };
}

const PROBES = [
  { check: 'status-size', before: 0, exit: 2, name: 'a record of 16,400 values', run: screenProbe(() => new Array(16400).fill(0)) },
  { check: 'status-size', before: 1, exit: 2, name: '30,000 nested arrays', run: screenProbe(() => nest(30000)) },
  { check: 'workflow-late', before: 1, exit: 0, name: 'two not-loaded refusals', run: workflowProbe({ refusals: 2, completeMs: 300 }) },
  { check: 'workflow-clock', before: 1, exit: 0, name: 'wall clock steps 20 s forward',
    run: workflowProbe({ step: 20000, completeMs: 1000 }) },
  { check: 'workflow-clock', before: 0, exit: 1, name: 'wall clock steps 5 s back',
    run: workflowProbe({ step: -5000, completeMs: 15800 }) },
  { check: 'toml-header', before: 0, exit: 2, name: 'a header followed by a key on its line',
    beforeHere: () => (Bun.version.startsWith('1.3.') ? 0 : 2), run: tomlProbe('[tui]\nstatus_line = ["model"]\n[a] x = 1\n') },
  { check: 'bin-shebang', before: 0, exit: 1, name: 'the npm bin under an env without -S', run: shebangProbe('old') },
  // Controls: an unchanged input keeps its exit on both versions.
  { before: 0, exit: 0, name: 'workflow control', run: workflowProbe({ completeMs: 1000 }) },
  { before: 0, exit: 0, name: 'Codex config control', run: tomlProbe('[tui]\nstatus_line = ["model"]\n') },
  { before: 0, exit: 0, name: 'npm bin under GNU env', run: shebangProbe('gnu') },
];

// One cell per runnable command or probe, so that a changed block without a command covers nothing.
function gridCells(list, probes = PROBES) {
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
  for (const { check, before, exit } of probes) if (check) found.push(`${check} ${before}>${exit}`);
  return [...new Set(found)].sort();
}

test('the upgrade guide has its scenarios with safe files, allowlisted commands and stated exits', () => {
  expect(scenarios.map(({ title }) => title)).toEqual(titles.filter(title => !PROBE_SECTIONS.includes(title)));
  for (const title of PROBE_SECTIONS) expect(sections.map(({ title: t }) => t)).toContain(title);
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

test('the guide runner refuses flags, paths and values outside its scenarios', () => {
  for (const line of [
    'bun skills/axstack/scripts/forge-collect.js collect --repo o/r --pr 7 --input ../reads.json',
    'bun skills/axstack/scripts/forge-collect.js collect --repo o/r --pr -h',
    'bun skills/axstack/scripts/forge-collect.js collect --repo --help --pr 7',
    'bun skills/axstack/scripts/forge-collect.js collect --repo o/r --repo p/q --pr 7',
    'bun skills/axstack/scripts/forge-collect.js',
    'bun skills/axstack/scripts/wait-record.js read --thread t --run r --state-dir /etc',
    'bun skills/axstack/scripts/wait-record.js read --thread t --run r --workspace /',
    'bun skills/axstack/scripts/wait-record.js build --input -',
    'bun skills/axstack/scripts/wait-record.js ssh-argv --host io',
    'bun skills/axstack/scripts/status-screen.js render --input - --now 2026-12-11T10:00:00Z',
    'bun skills/axstack/scripts/status-screen.js changed --input s.json --now 2026 --previous -',
    'bun skills/axstack/scripts/hold-check.js classify --input /etc/passwd',
    'bun skills/voa/scripts/voa.js --mode recovery --input voa.json',
    'bun skills/voa/scripts/voa.js --mode -h --input voa.json',
    'bun skills/axstack/scripts/other.js',
    'axstack host check',
    'axstack host --apply',
    'axstack host check --json',
  ]) expect(() => command(line, root), line).toThrow();
});

test('every changed exit is one declared grid cell, and every grid cell is covered', () => {
  const declared = Object.entries(GRID).flatMap(([check, cells]) => cells.map(cell => `${check} ${cell}`));
  expect(gridCells(scenarios)).toEqual(declared.sort());
});

test('a changed block without a runnable command covers no cell', () => {
  const empty = '## Empty\n\n```sh exit=2 before=0 check=wait-depth\n\n```\n';
  expect(() => gridCells(parse(empty), [])).toThrow('changed block has no command');
});

test('a fixture heading inside a fence never starts a scenario', () => {
  const text = '## One\n\n````markdown note.md\n## Wait\n````\n\n```sh exit=0\nbun skills/axstack/scripts/other.js\n```\n';
  expect(parse(text).map(({ title }) => title)).toEqual(['One']);
});

for (const probe of PROBES) {
  test(`probe: ${probe.name}`, () => {
    const old = probe.beforeHere ? probe.beforeHere() : probe.before;
    for (const [helpers, exit] of [[root, probe.exit], [before6, old]].filter(([path]) => path)) {
      const dir = tempDir('upgrading-v7-probe-');
      try {
        for (const code of probe.run(helpers, dir)) expect(code, `${helpers} ${probe.name}`).toBe(exit);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 60_000);
}

for (const title of titles.filter(title => !PROBE_SECTIONS.includes(title))) {
  test.skipIf(title === 'VOA readback of a nested record' && !VOA_HOST)(`upgrade guide scenario: ${title}`, () => {
    const scenario = scenarios.find(item => item.title === title);
    const exits = play(scenario, root);
    expect(exits.at(-1), title).toBe(0);
    if (before6) play(scenario, before6, scenario.blocks.findLastIndex(({ info }) => /\bbefore=/.test(info)) + 1, true);
  });
}
