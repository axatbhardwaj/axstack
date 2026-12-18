import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';

// Runs docs/upgrading-v7.md as written, under the owner's two-tier audit rule.
// Real input (configs, records our tools write, normal CLI use, real hosts) gets
// one runnable before/after case per changed exit or output: a guide block tagged
// `case=ID`, or a test-owned probe when the input cannot sit on the page. Hostile
// or malformed input is one closed class per input channel: one row in the
// guide's class table and exactly one probe, a guide block tagged `class=ID` or a
// test-owned probe. Both manifests below are compared as exact multisets, and
// every case binds its command, exits and diagnostic, so that deleting,
// duplicating or swapping a case fails here.
// Each heading starts a scenario with a fresh home and work directory. A `json`
// or `markdown` block named by a path becomes that file. A test-owned gh first
// on PATH answers reads from github.json, so that no line reaches GitHub. Only
// $STATE is substituted, and only the entrypoints below run.
// Set UPGRADE_V7_BEFORE_ROOT to an extracted `git archive v6.0.0` to replay
// every `before=` line and probe on 6.0.0.
const root = `${import.meta.dir}/../..`;
const guide = readFileSync(`${root}/docs/upgrading-v7.md`, 'utf8');
const before6 = process.env.UPGRADE_V7_BEFORE_ROOT;
const F = 'bun skills/axstack/scripts/forge-collect.js collect';

const W = 'bun skills/axstack/scripts/wait-record.js read --thread thr-1 --run run-B --state-dir $STATE --host-for-test io';
const H = 'bun skills/axstack/scripts/hold-check.js classify';

// Real input: each case once, with its exact command, both exits and the 7.0.0 output it must show. An output-only
// change also binds the 6.0.0 output (saysBefore, or lacksBefore for added text), so that the replay proves the
// change. A probe case instead binds what its runner observes on each version.
const REAL = [
  { id: 'forge-renamed', before: 0, exit: 2, command: `${F} --repo old-owner/app --pr 7 --json`,
    says: 'returned pull request mismatch: repository, url repository' },
  { id: 'forge-enterprise', before: 0, exit: 2, command: `${F} --repo corp/app --pr 7 --json`,
    says: 'returned pull request mismatch: url' },
  { id: 'forge-renamed-pending', before: 2, exit: 2, command: `${F} --repo old-owner/app --pr 8 --json`,
    says: 'returned pull request mismatch: repository, url repository', saysBefore: '"blockers":["checks"]' },
  { id: 'forge-enterprise-pending', before: 2, exit: 2, command: `${F} --repo corp/app --pr 8 --json`,
    says: 'returned pull request mismatch: url', saysBefore: '"blockers":["checks"]' },
  { id: 'forge-owner-refused', before: 2, exit: 1, command: `${F} --repo my-org-/other --pr 7 --json`,
    says: 'expected --repo OWNER/NAME and --pr N' },
  { id: 'forge-number-refused', before: 2, exit: 1, command: `${F} --repo new-owner/app --pr 9999999999999999 --json`,
    says: 'expected --repo OWNER/NAME and --pr N' },
  { id: 'forge-help', before: 0, exit: 0, command: 'bun skills/axstack/scripts/forge-collect.js --help',
    says: 'repository nameWithOwner and repository.pullRequest(number)',
    saysBefore: 'repository.pullRequest(number) with number, head, base' },
  { id: 'hold-pr-valid', before: 2, exit: 0, command: `${H} --input hold-pr.json --json`, says: '"decision":"reversible-step"' },
  { id: 'hold-pr-null', before: 2, exit: 0, command: `${H} --input hold-pr-null.json --json`,
    says: '"decision":"reversible-step"' },
  { id: 'hold-pr-paused', before: 2, exit: 2, command: `${H} --input hold-pr-paused.json --json`,
    says: '"term":"shape","state":"pass"', saysBefore: '"evidence":"an unknown key under record.dependency"' },
  { id: 'hold-pr-explicit-pause', before: 2, exit: 2, command: `${H} --input hold-pr-explicit-pause.json --json`,
    says: '"evidence":"record.waitKind is outside its closed set"}',
    saysBefore: 'record.waitKind is outside its closed set; an unknown key under record.dependency' },
  { id: 'hold-pr-no-assumption', before: 2, exit: 2, command: `${H} --input hold-pr-no-assumption.json --json`,
    says: '"holdCode":null', saysBefore: '"holdCode":"consent"' },
  { id: 'hold-help', before: 0, exit: 0, command: 'bun skills/axstack/scripts/hold-check.js --help',
    says: 'dependency.pr may be absent on legacy records', lacksBefore: 'dependency.pr may be absent' },
  { id: 'wait-help', before: 0, exit: 0, command: 'bun skills/axstack/scripts/wait-record.js --help',
    says: '16 levels deep and 16,384 values', saysBefore: 'at most 16 KiB, every string at most 1024 chars' },
  { id: 'host-short-help', before: 0, exit: 1, command: 'axstack host -h', says: 'host: expected check or --help' },
  { id: 'host-mixed-help', before: 0, exit: 1, command: 'axstack host --yes --help', says: 'host: expected check or --help' },
  { id: 'host-check-help', before: 1, exit: 0, command: 'axstack host check --help', says: 'axstack host check [--require <tool>]' },
  { id: 'host-check-short-help', before: 1, exit: 1, command: 'axstack host check -h', says: 'host: unexpected argument: -h',
    saysBefore: 'unknown argument: check' },
  { id: 'host-help-text', before: 0, exit: 0, command: 'axstack host --help', says: 'axstack host check [--require <tool>]',
    saysBefore: 'Axstack setup CLI' },
  { id: 'host-bare', before: 1, exit: 1, command: 'axstack host', says: 'host: expected check or --help',
    saysBefore: 'unknown command: host' },
  { id: 'workflow-late', probe: { before: { exit: 1, starts: 1 }, after: { exit: 0, starts: 3, cancelled: false } } },
  { id: 'workflow-clock-forward', probe: { before: { exit: 1, starts: 1, cancelled: true },
    after: { exit: 0, starts: 1, cancelled: false } } },
  { id: 'workflow-clock-back', probe: { before: { exit: 0, starts: 1, cancelled: false },
    after: { exit: 1, starts: 1, cancelled: true } } },
  { id: 'bin-gnu-old-env', probe: { before: { exit: 0 }, after: { exit: 125, has: "env: invalid option -- 'S'" } } },
  { id: 'bin-busybox-env', probe: { before: { exit: 0 }, after: { exit: 1, has: "env: invalid option -- 'S'" } } },
];
// Hostile or malformed input: one class per input channel, each with exactly one probe bound like a case.
const CLASSES = [
  { id: 'github-answer', before: 0, exit: 2, command: `${F} --repo new-owner/app --pr 9 --json`,
    says: 'returned pull request mismatch: number' },
  { id: 'saved-read', before: 0, exit: 2, command: `${F} --input proto-once.json --json`,
    says: 'pull request changed during collection: __proto__' },
  { id: 'wait-record', before: 0, exit: 2, command: W, says: 'nesting depth' },
  { id: 'toml', probe: { before: { exit: () => (Bun.version.startsWith('1.3.') ? 0 : 2) }, after: { exit: 2, has: 'held' } } },
  { id: 'proc-environ', probe: { before: { exit: 0 }, after: { exit: 2, has: '/proc/self/environ unreadable' } } },
  { id: 'cwd-bunfig', probe: { before: { exit: 0, preloadRan: true }, after: { exit: 0, preloadRan: false } } },
];

// Each entrypoint allows only the flags its scenarios need, and every file argument is one plain fixture name.
const FILE = /^[\w-]+\.(json|md)$/;
const STATE_FILE = /^state\/runs\/[\w-]+\/progress\.md$/;
const WORD = /^[A-Za-z0-9][\w.-]*$/;
const SLUG = /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/;
const entrypoints = {
  'bun skills/axstack/scripts/forge-collect.js collect': {
    script: ['skills/axstack/scripts/forge-collect.js', 'collect'],
    flags: { '--repo': SLUG, '--pr': /^[1-9]\d{0,19}$/, '--input': FILE, '--json': null },
  },
  'bun skills/axstack/scripts/wait-record.js read': {
    script: ['skills/axstack/scripts/wait-record.js', 'read'],
    flags: { '--thread': WORD, '--run': WORD, '--state-dir': /^\$STATE$/, '--host-for-test': WORD },
  },
  'bun skills/axstack/scripts/hold-check.js classify': {
    script: ['skills/axstack/scripts/hold-check.js', 'classify'], flags: { '--input': FILE, '--json': null },
  },
  // A script line without a verb may only print its help, so that no line runs it with other input.
  'bun skills/axstack/scripts/forge-collect.js': {
    script: ['skills/axstack/scripts/forge-collect.js'], flags: { '--help': null }, required: ['--help'],
  },
  'bun skills/axstack/scripts/hold-check.js': {
    script: ['skills/axstack/scripts/hold-check.js'], flags: { '--help': null }, required: ['--help'],
  },
  'bun skills/axstack/scripts/wait-record.js': {
    script: ['skills/axstack/scripts/wait-record.js'], flags: { '--help': null }, required: ['--help'],
  },
  // `axstack` runs the package's own npm bin through its shebang, as an installed command does, and may only print
  // help or the bare-host diagnostic, so that no line runs host checks against the real machine.
  'axstack host': { bin: true, prefix: ['host'], flags: { '--yes': null, '--help': null, '-h': null } },
  'axstack host check': { bin: true, prefix: ['host', 'check'], flags: { '--help': null, '-h': null },
    requiredOneOf: ['--help', '-h'] },
};

// Headings and fences are read line by line, so that a `## Wait` inside a fixture never starts a scenario.
function parse(text) {
  const sections = [];
  let fence = null;
  let block = null;
  for (const line of text.split('\n')) {
    if (!fence && line.startsWith('## ')) {
      sections.push({ title: line.slice(3), blocks: [], text: '' });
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
    else if (sections.length) sections.at(-1).text += `${line}\n`;
  }
  return sections;
}
const sections = parse(guide);
const scenarios = sections.filter(({ blocks }) => blocks.some(({ lang }) => lang === 'sh'));
const allBlocks = sections.flatMap(({ blocks }) => blocks);
const lines = (block) => block.body.split('\n').filter(line => line.trim());
const isFile = ({ lang }) => lang === 'json' || lang === 'markdown';
const stated = ({ info }) => Object.fromEntries(info.split(/\s+/).filter(Boolean).map(pair => pair.split('=')));
const safePath = (path) => FILE.test(path) || STATE_FILE.test(path);
const binOf = (helpers) => JSON.parse(readFileSync(`${helpers}/package.json`, 'utf8')).bin.axstack;

function command(line, helpers, state = '$STATE') {
  // The longest matching name wins, so that a shorter prefix never claims another entrypoint's flags.
  const prefix = Object.keys(entrypoints).filter(name => line === name || line.startsWith(`${name} `))
    .sort((a, b) => b.length - a.length)[0];
  if (!prefix) throw Error(`not an allowlisted command: ${line}`);
  const { script, flags, required = [], requiredOneOf, bin, prefix: words } = entrypoints[prefix];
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
  if (requiredOneOf && !requiredOneOf.some(flag => seen.has(flag))) throw Error(`missing one of ${requiredOneOf}: ${line}`);
  const filled = args.map(arg => arg.replaceAll('$STATE', state));
  if (bin) return [`${helpers}/${binOf(helpers)}`, ...words, ...filled];
  return [process.execPath, '--config=/dev/null', '--no-env-file', `${helpers}/${script[0]}`, ...script.slice(1), ...filled];
}

// A test-owned gh answers each GraphQL read from github.json by owner/name#number, and anything else is GitHub's
// not-found, so that every answer is fixed data and nothing reaches the network. Every query is logged.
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
console.log(JSON.stringify(hit));
`;

// The top-level fields of the selection set that follows `name(...)` or `name`, so that a field is told apart
// from an argument of the same name and from a field of a nested selection.
function selection(query, name) {
  const at = new RegExp(`\\b${name}\\s*(\\([^)]*\\))?\\s*\\{`).exec(query);
  if (!at) return [];
  const fields = [];
  let depth = 0;
  for (let i = at.index + at[0].length - 1; i < query.length; i++) {
    if (query[i] === '{') depth++;
    else if (query[i] === '}' && --depth === 0) break;
    else if (query[i] === '(') i = query.indexOf(')', i);
    else if (depth === 1 && /[A-Za-z_]/.test(query[i])) {
      const word = /^[A-Za-z_]\w*/.exec(query.slice(i))[0];
      fields.push(word);
      i += word.length - 1;
    }
  }
  return fields;
}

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
  writeFileSync(target, block.body.replaceAll('$STATE', state), { mode: 0o600 });
}

// Every spawn gets a fresh cwd, HOME and TMPDIR and only PATH from the caller, so that no caller config or
// environment reaches the commands under test.
const bunDir = process.execPath.slice(0, process.execPath.lastIndexOf('/'));
const isolatedEnv = (dir, extra = {}) => ({ PATH: `${bunDir}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir, ...extra });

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
  const env = isolatedEnv(home, { PATH: `${dir}/bin:${bunDir}:/usr/bin:/bin`, GITHUB_FIXTURE: `${work}/github.json`,
    GH_LOG: `${dir}/gh.log`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' });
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
      const real = before ? REAL.find(({ id }) => id === stated(block).case) : undefined;
      for (const line of lines(block)) {
        const result = Bun.spawnSync(command(line, helpers, state), { cwd: work, env });
        const out = `${result.stdout}${result.stderr}`;
        expect(result.exitCode, `${line}\n${out}`).toBe(exit);
        for (const diagnostic of diagnostics) expect(out, line).toContain(diagnostic);
        if (real?.saysBefore) expect(out, `6.0.0 ${line}`).toContain(real.saysBefore);
        if (real?.lacksBefore) expect(out, `6.0.0 ${line}`).not.toContain(real.lacksBefore);
        exits.push(exit);
      }
    }
    // The release must still select the identity it compares, so that the fake cannot hide a broken query.
    if (!before && existsSync(env.GH_LOG)) {
      for (const query of readFileSync(env.GH_LOG, 'utf8').trim().split('\n').map(JSON.parse)) {
        expect(selection(query, 'repository'), 'repository fields').toContain('nameWithOwner');
        expect(selection(query, 'pullRequest'), 'pull request fields').toEqual(expect.arrayContaining(['number', 'url']));
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return exits;
}

// ---- Test-owned probes for inputs that cannot sit on the page --------------------------------------------
// Each runner returns what it observed, so that the manifest binds the input and its result, not just an exit.

// A fake t3 refuses `start` NOT_LOADED_STARTS times with T3's exact not-loaded message, then completes the run after
// COMPLETE_MS, and records its starts and any cancel; CLOCK_STEP_MS steps the wall clock after its first reading,
// as an NTP correction would.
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
} else {
  if (verb === 'cancel') fs.writeFileSync(dir + '/cancelled', '1');
  console.log('{}');
}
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
    const state = `${dir}/t3-state`;
    mkdirSync(state);
    const env = isolatedEnv(dir, { FAKE_T3_DIR: state, NOT_LOADED_STARTS: String(refusals),
      CLOCK_STEP_MS: String(step), COMPLETE_MS: String(completeMs) });
    const result = Bun.spawnSync([process.execPath, '--config=/dev/null', '--no-env-file', '--preload', `${dir}/clock.js`,
      `${dir}/probe.js`], { cwd: dir, env });
    return { exit: result.exitCode, starts: Number(readFileSync(`${state}/starts`, 'utf8')),
      cancelled: existsSync(`${state}/cancelled`), out: `${result.stdout}${result.stderr}` };
  };
}

// The kernel passes a shebang's interpreter one argument holding the rest of the line. An env without -S takes
// "-S bun ..." as an unknown option: GNU coreutils before 8.30 exits 125 (EXIT_CANCELED), BusyBox exits 1.
const OLD_ENV = (code) => `#!${process.execPath}
const [first, ...rest] = process.argv.slice(2);
if (first.startsWith('-')) { process.stderr.write("env: invalid option -- '" + first[1] + "'\\\\n"); process.exit(${code}); }
process.exit(Bun.spawnSync([Bun.which(first), ...rest], { stdio: ['inherit', 'inherit', 'inherit'] }).exitCode);
`;
function shebangProbe(oldCode) {
  return (helpers, dir) => {
    const bin = binOf(helpers);
    const [interpreter, ...arg] = readFileSync(`${helpers}/${bin}`, 'utf8').split('\n')[0].slice(2).trim().split(' ');
    expect(interpreter).toBe('/usr/bin/env');
    let env = interpreter;
    if (oldCode !== undefined) {
      env = `${dir}/env`;
      writeFileSync(env, OLD_ENV(oldCode), { mode: 0o700 });
    }
    const argv = [env, ...(arg.length ? [arg.join(' ')] : []), `${helpers}/${bin}`, '--version'];
    const result = Bun.spawnSync(argv, { cwd: dir, env: isolatedEnv(dir) });
    return { exit: result.exitCode, out: `${result.stdout}${result.stderr}` };
  };
}

// The Codex status-line harness parses ~/.codex/config.toml. Bun 1.3.14 accepted some malformed headers that the
// strict header check holds, while later Bun rejects them on both versions, so that the 6.0.0 exit depends on Bun.
function tomlProbe(config) {
  return (helpers, dir) => {
    for (const sub of ['.config', '.config/axstack', '.config/axstack/harness', '.codex']) mkdirSync(`${dir}/${sub}`, { mode: 0o700 });
    writeFileSync(`${dir}/.config/axstack/harness/codex-status-line.toml`, '[tui]\nstatus_line = ["model"]\n', { mode: 0o600 });
    writeFileSync(`${dir}/.codex/config.toml`, config, { mode: 0o600 });
    const result = Bun.spawnSync([process.execPath, '--config=/dev/null', '--no-env-file', `${helpers}/bin/axstack.js`,
      'harness', 'doctor', '--json'], { cwd: dir, env: isolatedEnv(dir) });
    return { exit: result.exitCode, out: `${result.stdout}${result.stderr}` };
  };
}

// A locked-down host can refuse /proc/self/environ. BUN_OPTIONS reaches the npm bin's own process, so that a
// preload there makes the read fail the way such a host would.
const NO_ENVIRON = `const fs = require('fs'); const real = fs.readFileSync;
fs.readFileSync = function (path, ...rest) {
  if (String(path) === '/proc/self/environ') { const e = new Error('EACCES'); e.code = 'EACCES'; throw e; }
  return real.call(this, path, ...rest);
};
`;
function procProbe(helpers, dir) {
  writeFileSync(`${dir}/no-environ.js`, NO_ENVIRON);
  const env = isolatedEnv(dir, { BUN_OPTIONS: `--preload=${dir}/no-environ.js` });
  const result = Bun.spawnSync([`${helpers}/${binOf(helpers)}`, 'host', '--help'], { cwd: dir, env });
  return { exit: result.exitCode, out: `${result.stdout}${result.stderr}` };
}

// A bunfig.toml in the working directory preloads code into Bun. The probe runs the npm bin through its shebang
// from such a directory and reports whether the preload ran.
function bunfigProbe(helpers, dir) {
  writeFileSync(`${dir}/bunfig.toml`, 'preload = ["./canary.js"]\n');
  writeFileSync(`${dir}/canary.js`, `require('fs').writeFileSync(${JSON.stringify(`${dir}/ran`)}, '1');\n`);
  const result = Bun.spawnSync([`${helpers}/${binOf(helpers)}`, '--version'], { cwd: dir, env: isolatedEnv(dir) });
  return { exit: result.exitCode, preloadRan: existsSync(`${dir}/ran`) };
}

// Each probe runner, keyed by the case or class it shows. Controls show an unchanged input on both versions.
const RUNNERS = {
  'workflow-late': workflowProbe({ refusals: 2, completeMs: 300 }),
  'workflow-clock-forward': workflowProbe({ step: 20000, completeMs: 1000 }),
  'workflow-clock-back': workflowProbe({ step: -5000, completeMs: 15800 }),
  'bin-gnu-old-env': shebangProbe(125),
  'bin-busybox-env': shebangProbe(1),
  toml: tomlProbe('[tui]\nstatus_line = ["model"]\n[a] x = 1\n'),
  'proc-environ': procProbe,
  'cwd-bunfig': bunfigProbe,
};
const CONTROLS = [
  { name: 'workflow', run: workflowProbe({ completeMs: 1000 }), expect: { exit: 0, starts: 1, cancelled: false } },
  { name: 'Codex config', run: tomlProbe('[tui]\nstatus_line = ["model"]\n'), expect: { exit: 0 } },
  { name: 'npm bin under GNU env', run: shebangProbe(), expect: { exit: 0 } },
];

function observe(result, expected, label) {
  for (const [key, value] of Object.entries(expected)) {
    if (key === 'has') expect(result.out, label).toContain(value);
    else expect(result[key], `${label} ${key}`).toBe(typeof value === 'function' ? value() : value);
  }
}

// ---- Manifest checks ---------------------------------------------------------------------------------------

const sorted = (values) => [...values].sort();
const taggedBlocks = (tag) => allBlocks.filter(block => block.lang === 'sh' && stated(block)[tag] !== undefined);

// A guide block bound to a manifest entry must run exactly its command with its exits and show its output.
function bound(block, entry, id) {
  const { before, exit } = stated(block);
  expect(entry.probe, id).toBeUndefined();
  expect(lines(block), id).toEqual([entry.command]);
  expect([before, exit].map(Number), id).toEqual([entry.before, entry.exit]);
  const next = allBlocks[allBlocks.indexOf(block) + 1];
  expect(next?.lang === 'text' ? next.body : '', id).toContain(entry.says);
}

test('every output-only real case binds its 6.0.0 output', () => {
  for (const entry of REAL.filter(r => !r.probe && r.before === r.exit)) {
    expect(Boolean(entry.saysBefore || entry.lacksBefore), entry.id).toBe(true);
  }
});

test('every real case appears exactly once, bound to its command, exits and output', () => {
  const blocks = taggedBlocks('case');
  const seen = [...blocks.map(block => stated(block).case), ...REAL.filter(r => r.probe).map(r => r.id)];
  expect(sorted(seen)).toEqual(sorted(REAL.map(({ id }) => id)));
  for (const block of blocks) bound(block, REAL.find(entry => entry.id === stated(block).case), stated(block).case);
  for (const id of REAL.filter(r => r.probe).map(r => r.id)) expect(Object.hasOwn(RUNNERS, id), id).toBe(true);
});

test('every hostile class has exactly one table row and exactly one bound probe', () => {
  const table = sections.find(({ title }) => title === 'Malformed and hostile input');
  const rows = [...(table?.text ?? '').matchAll(/^\| `([\w-]+)` \|.*\| ([^|]+) \|$/gm)];
  const ids = CLASSES.map(({ id }) => id);
  expect(sorted(rows.map(([, id]) => id))).toEqual(sorted(ids));
  // Each row's probe cell names its own class, so that swapping two rows' labels fails.
  for (const [, id, probe] of rows) expect(probe, id).toMatch(new RegExp(`(class=|probe \`)${id}(?![\\w-])`));
  const blocks = taggedBlocks('class');
  const probes = [...blocks.map(block => stated(block).class), ...CLASSES.filter(c => c.probe).map(c => c.id)];
  expect(sorted(probes)).toEqual(sorted(ids));
  for (const block of blocks) bound(block, CLASSES.find(entry => entry.id === stated(block).class), stated(block).class);
  for (const id of CLASSES.filter(c => c.probe).map(c => c.id)) expect(Object.hasOwn(RUNNERS, id), id).toBe(true);
});

test('every guide block with a before= is exactly one real case or class probe, and every tag has a before=', () => {
  for (const block of allBlocks.filter(b => b.lang === 'sh')) {
    const { case: id, class: cls, before } = stated(block);
    if (before !== undefined) expect(Boolean(id) !== Boolean(cls), block.info).toBe(true);
    if (id || cls) expect(before, block.info).toBeDefined();
  }
});

test('every scenario block uses safe files, allowlisted commands and stated exits', () => {
  for (const block of allBlocks) {
    if (isFile(block)) expect(safePath(block.info), block.info).toBe(true);
    if (block.lang !== 'sh') continue;
    const { exit, before } = stated(block);
    for (const value of [exit, before].filter(v => v !== undefined)) expect([0, 1, 2], block.info).toContain(Number(value));
    expect(lines(block).length, block.info).toBeGreaterThan(0);
    for (const line of lines(block)) expect(() => command(line, root)).not.toThrow();
  }
});

test('the guide runner refuses flags, paths and values outside its scenarios', () => {
  for (const line of [
    `${F} --repo o/r --pr 7 --input ../reads.json`,
    `${F} --repo o/r --pr -h`,
    `${F} --repo --help --pr 7`,
    `${F} --repo o/r --repo p/q --pr 7`,
    'bun skills/axstack/scripts/forge-collect.js',
    'bun skills/axstack/scripts/forge-collect.js --input reads.json',
    'bun skills/axstack/scripts/wait-record.js read --thread t --run r --state-dir /etc',
    'bun skills/axstack/scripts/wait-record.js build --input -',
    'bun skills/axstack/scripts/hold-check.js classify --input /etc/passwd',
    'bun skills/axstack/scripts/hold-check.js',
    'bun skills/axstack/scripts/other.js',
    'axstack host check',
    'axstack host check --json',
    'axstack host --apply',
    'axstack install --yes',
  ]) expect(() => command(line, root), line).toThrow();
});

test('the selection reader tells a field from an argument and from a nested field', () => {
  const query = 'query { repository(owner: $o, name: $n) { nameWithOwner pullRequest(number: $number) { url '
    + 'autoMergeRequest { number } } } }';
  expect(selection(query, 'pullRequest')).toEqual(['url', 'autoMergeRequest']);
  expect(selection(query, 'repository')).toEqual(['nameWithOwner', 'pullRequest']);
});

test('a fixture heading inside a fence never starts a scenario', () => {
  const text = '## One\n\n````markdown note.md\n## Wait\n````\n\n```sh exit=0\nbun skills/axstack/scripts/other.js\n```\n';
  expect(parse(text).map(({ title }) => title)).toEqual(['One']);
});

// ---- Runs ----------------------------------------------------------------------------------------------------

for (const entry of [...REAL, ...CLASSES].filter(e => e.probe)) {
  test(`probe: ${entry.id}`, () => {
    for (const [helpers, expected] of [[root, entry.probe.after], [before6, entry.probe.before]].filter(([path]) => path)) {
      const dir = tempDir('upgrading-v7-probe-');
      try {
        observe(RUNNERS[entry.id](helpers, dir), expected, `${helpers} ${entry.id}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 60_000);
}

for (const control of CONTROLS) {
  test(`control: ${control.name}`, () => {
    for (const helpers of [root, before6].filter(Boolean)) {
      const dir = tempDir('upgrading-v7-control-');
      try {
        observe(control.run(helpers, dir), control.expect, `${helpers} ${control.name}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 60_000);
}

for (const scenario of scenarios) {
  test(`upgrade guide scenario: ${scenario.title}`, () => {
    const exits = play(scenario, root);
    expect(exits.at(-1), scenario.title).toBe(0);
    if (before6) play(scenario, before6, scenario.blocks.findLastIndex(({ info }) => /\bbefore=/.test(info)) + 1, true);
  });
}
