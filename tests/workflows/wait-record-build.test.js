import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { githubPrUrl } from '../../skills/axstack/scripts/lib/strict-input.js';
import { main, validateWaitRecord } from '../../skills/axstack/scripts/wait-record.js';
import { validRecord } from '../../skills/voa/scripts/records.js';
import { makeTempDir } from '../temp-dir.js';

const helper = `${import.meta.dir}/../../skills/axstack/scripts/wait-record.js`;
const tmp = realpathSync(makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/wait-record-build-`));
chmodSync(tmp, 0o700);
const sha = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

function run(args, stdin) {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', helper, ...args], {
    cwd: '/', env, stdin: stdin === undefined ? 'ignore' : Buffer.from(stdin), stdout: 'pipe', stderr: 'pipe',
  });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

const T = 'thr-1';
const OWNER = { host: 'io', environmentId: 'env-1', threadId: T, threadLink: 't3-thread://thr-1' };
const v2 = (over = {}) => ({
  schemaVersion: 2, recordType: 'waiting-turn', runId: 'run-B', recordedAt: '2026-12-11T10:00:00Z', conditionId: 'cond-1',
  waitKind: 'own-pr-ci-review', diagnosis: 'none', pause: false,
  dependency: { kind: 'check', id: 'https://github.com/o/r/pull/1', evidence: ['https://github.com/o/r/pull/1'] },
  owner: OWNER, lastMeaningfulProgress: { at: '2026-12-11T09:00:00Z', evidence: 'commit-abc' },
  authority: { scope: 'PR-A', evidence: 'issue-864' }, nextAction: { action: 'Revalidate checks', mode: 'read-only', evidence: 'issue-864' },
  wake: { mechanism: 'native-event', id: 'https://github.com/o/r/pull/1', scope: 'PR watch' }, nextEligibleCheck: null,
  lifetime: { scope: 'run', expiresAt: '2026-12-12T10:00:00Z' }, cleanupOwner: OWNER, ...over,
});
const fence = (value) => `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\`\n`;
const progressText = (wait, status = 'Active') =>
  `# Run\n\nRun: x\nDriver: ${T} (sole writer)\nStatus: ${status}\n${wait === null ? '' : `\n## Wait\n\n${fence(wait)}`}`;
let n = 0;
function stateWith(wait, status) {
  const dir = `${tmp}/s${++n}`;
  mkdirSync(`${dir}/runs/r1`, { recursive: true, mode: 0o700 });
  mkdirSync(`${dir}/coordinator-runs`, { mode: 0o700 });
  for (const d of [dir, `${dir}/runs`, `${dir}/runs/r1`]) chmodSync(d, 0o700);
  writeFileSync(`${dir}/runs/r1/progress.md`, progressText(wait, status));
  chmodSync(`${dir}/runs/r1/progress.md`, 0o600);
  return dir;
}
function bindingFile(fileMode = 0o600) {
  const path = `${tmp}/binding-${++n}.json`;
  const dirs = ['/home/xzat/.claude/skills/axstack', '/home/xzat/.agents/skills/axstack'];
  writeFileSync(path, JSON.stringify({ waitReadback: { iosatellite: { sshTarget: 'xzat@iosatellite', environmentId: 'env-sat',
    bunPath: '/home/xzat/.bun/bin/bun', installedAxstackDir: dirs[1], installedAxstackDirs: dirs, stateDir: '/home/xzat/.local/state/axstack' } } }));
  chmodSync(path, fileMode);
  return path;
}
// Masks only what differs per run: the temp root, file mtime and the read clock.
const normalize = ({ code, out, err }) => `${code}\n${out}\n${err}`.replaceAll(tmp, '<tmp>')
  .replace(/"mtime":"[^"]*"/g, '"mtime":"<t>"').replace(/"hostReadAt":"[^"]*"/g, '"hostReadAt":"<t>"');
const readArgs = (dir, ...extra) => ['read', '--thread', T, '--run', 'run-B', '--state-dir', dir, '--host-for-test', 'io', ...extra];

// Each scenario builds its fixture and returns its argv. Its normalized exit code, stdout and stderr are pinned from
// origin/main before build existed.
const SCENARIOS = {
  'read finds a valid waiting-turn': () => readArgs(stateWith(v2())),
  'read finds an archived closing record': () => readArgs(stateWith(v2({ recordType: 'closing', outcome: 'completed',
    evidence: ['commit-def'], cleanup: [], waitKind: undefined }), 'Archived')),
  'read holds on a v1 record': () => readArgs(stateWith({ ...v2(), schemaVersion: 1 })),
  'read holds on a schema-invalid v2 record': () => readArgs(stateWith(v2({ snoozeUntil: null }))),
  'read holds when no record exists': () => readArgs(stateWith(null)),
  'read rejects an invalid thread': () => ['read', '--thread', '../x', '--run', 'run-B', '--state-dir', tmp, '--host-for-test', 'io'],
  'read rejects an unknown flag': () => ['read', '--thread', T, '--bogus', 'x'],
  'read needs a value': () => ['read', '--thread'],
  'ssh-argv prints a plan': () => ['ssh-argv', '--host', 'iosatellite', '--binding', bindingFile(), '--thread', T, '--run', 'run-B'],
  'ssh-argv rejects a host': () => ['ssh-argv', '--host', 'elsewhere', '--binding', bindingFile(), '--thread', T, '--run', 'run-B'],
  'ssh-argv rejects a shared binding': () =>
    ['ssh-argv', '--host', 'iosatellite', '--binding', bindingFile(0o640), '--thread', T, '--run', 'run-B'],
  'ssh-argv needs --binding': () => ['ssh-argv', '--host', 'iosatellite', '--thread', T, '--run', 'run-B'],
};
const PINNED = {
  'read finds a valid waiting-turn':
    'b1a2215a84ddcbf58fbfa2eefe3410efb611df6ce68c0300ab42c92d94fa55fb',
  'read finds an archived closing record':
    '2a2243b1caf1d8c2e0e6ade2df39c031fbb9154b4f4cc1f4ec2d7cb4e8bf8eb1',
  'read holds on a v1 record':
    '7b9bad0b864da3cb65ba60302b6710f04843de7712de16f2f2ae5cafb78763db',
  'read holds on a schema-invalid v2 record':
    'cafb3326382adb8b9def8174cf7ec2d7f6127c2c613babeac55f1c54e09bb367',
  'read holds when no record exists':
    '471106aec897a6ed467b2be44291ff982873a3823aeabde74911abe50894e5e7',
  'read rejects an invalid thread':
    '4efe1ed5bd054f3eb6f1897d3dcd3d5d1d1e3ae76b5581ddf6613a80cd2c8f86',
  'read rejects an unknown flag':
    'cd0ae8dd9d80382fa5f5c853d5f4e134a1ef0499dc7b713a0211d306da2a99f4',
  'read needs a value':
    '37079f4a9f0cea81823d6ca5980a764e7a16bff96526f9fcc613e8eec6fcc5f0',
  'ssh-argv prints a plan':
    'a7ebb83ecc4a1b34c3fd9256f7a65e5896e6054e38460a6b416e5bfa59e1e6b3',
  'ssh-argv rejects a host':
    'ba7cf193e941c37e7bcdeecb89bcd369765cf657d7a843abb0534e93b3a33613',
  'ssh-argv rejects a shared binding':
    'a55ef56fa368c39caeea30fb71d05d9c5bb7ea24f7b46e2838bf59ddb634d21e',
  'ssh-argv needs --binding':
    'ecc6c262747c1d835c7c303ec9e332a56c6195280900477f3e6c42b5a28738a1',
};

describe('read and ssh-argv stay byte-identical', () => {
  test('every scenario matches its pinned output digest', () => {
    const got = Object.fromEntries(Object.entries(SCENARIOS).map(([name, scenario]) => [name, normalize(run(scenario()))]));
    const digests = Object.fromEntries(Object.entries(got).map(([name, text]) => [name, sha(text)]));
    if (process.env.WAIT_RECORD_PRINT_PINS) console.log(JSON.stringify({ digests, got }, null, 1));
    expect(digests).toEqual(PINNED);
  });

  // read prints the short os.hostname() unless --host-for-test is given, so that value would differ per machine.
  test('every read scenario that prints a host pins it with --host-for-test', () => {
    const unpinned = Object.entries(SCENARIOS).filter(([, scenario]) => {
      const argv = scenario();
      const printsHost = /"host":/.test(run(argv).out);
      return argv[0] === 'read' && printsHost && !argv.includes('--host-for-test');
    }).map(([name]) => name);
    expect(unpinned).toEqual([]);
  });
});

// ---- build: typed facts in, one Wait v2 record printed --------------------------------------------
const fixtureDir = `${import.meta.dir}/fixtures/wait-v1-typed`;
const fixtures = (legacy) => readdirSync(fixtureDir).sort().filter((name) => name.endsWith('.legacy.json') === legacy)
  .flatMap((name) => JSON.parse(readFileSync(`${fixtureDir}/${name}`, 'utf8')));
const CASES = fixtures(false);
const PR = { repo: 'o/r', number: 1 };
const facts = (over = {}) => {
  const { schemaVersion, ...rest } = v2();
  return { ...rest, dependency: { ...rest.dependency, pr: PR }, ...over };
};
const closingFacts = () => ({ ...facts({ recordType: 'closing', outcome: 'completed', evidence: ['commit-def'], cleanup: [] }),
  waitKind: undefined, pause: undefined, dependency: undefined, lastMeaningfulProgress: undefined, nextEligibleCheck: undefined });
const json = (value) => JSON.stringify(value, (_k, v) => (v === undefined ? undefined : v));
const build = (input, ...extra) => run(['build', '--input', '-', ...extra], typeof input === 'string' ? input : json(input));
const parsed = (r) => { try { return JSON.parse(r.out); } catch { return null; } };
const SECTION = (record) => `## Wait\n\n\`\`\`json\n${JSON.stringify(record, null, 2)}\n\`\`\`\n`;
let m = 0;
// What an agent does with the printed section: paste it under its Driver header, then run read.
function readBack(section, threadId, runId) {
  const dir = `${tmp}/b${++m}`;
  mkdirSync(`${dir}/runs/r1`, { recursive: true, mode: 0o700 });
  mkdirSync(`${dir}/coordinator-runs`, { mode: 0o700 });
  for (const d of [dir, `${dir}/runs`, `${dir}/runs/r1`]) chmodSync(d, 0o700);
  writeFileSync(`${dir}/runs/r1/progress.md`, `# Run\n\nRun: x\nDriver: ${threadId} (sole writer)\nStatus: Active\n\n${section}`);
  chmodSync(`${dir}/runs/r1/progress.md`, 0o600);
  return run(['read', '--thread', threadId, '--run', runId, '--state-dir', dir, '--host-for-test', 'io']);
}
const schemaOf = (r) => parsed(r)?.terms?.find((t) => t.term === 'schema')?.state;

test('fixture labels match the declared dependency and the originals replay as legacy', () => {
  const typed = CASES.filter(({ input }) => input.recordType === 'waiting-turn');
  expect(typed.filter(({ prWait }) => prWait)).toHaveLength(7);
  expect(typed.filter(({ prWait }) => !prWait)).toHaveLength(17);
  const legacy = fixtures(true);
  const restored = CASES.map((row) => {
    if (row.input.recordType === 'closing') {
      expect(row.input, row.case).not.toHaveProperty('dependency');
      return row;
    }
    const { pr, ...dependency } = row.input.dependency;
    expect(Object.hasOwn(row.input.dependency, 'pr'), row.case).toBe(true);
    expect(pr !== null, row.case).toBe(row.prWait);
    const upstream = githubPrUrl(dependency.id);
    expect(pr, row.case).toEqual(row.prWait
      ? { repo: `${upstream.repo.owner}/${upstream.repo.name}`, number: Number(upstream.pr) } : null);
    return { ...row, input: { ...row.input, dependency } };
  });
  expect(restored).toEqual(legacy);
  for (const { case: label, input } of legacy) {
    const record = { schemaVersion: 2, ...input };
    const back = readBack(SECTION(record), input.owner.threadId, input.runId);
    expect([back.code, parsed(back)?.record], label).toEqual([0, record]);
  }
});

test('build requires dependency.pr and read preserves its absence', () => {
  const { schemaVersion, ...input } = v2();
  expect(tokens(receipt(build(input, '--json'), 2))).toEqual(['dependency.pr']);
  const readResult = run(readArgs(stateWith(v2())));
  expect([readResult.code, parsed(readResult)?.record, validRecord(v2())]).toEqual([0, v2(), true]);
});

test('closing build output without a dependency matches the pre-change section', () => {
  const input = JSON.parse(json(closingFacts()));
  const text = build(input);
  expect([text.code, text.out, text.err]).toEqual([0, SECTION({ schemaVersion: 2, ...input }), '']);
});

describe('dependency.pr parity across build, read and VOA', () => {
  const prFacts = (pr, dependencyOver = {}, over = {}) =>
    facts({ dependency: { ...v2().dependency, pr, ...dependencyOver }, ...over });
  const external = { waitKind: 'external-dependency' };
  const opaque = { id: 'node:delegated-task:check-1' };
  const cases = [
    ['explicit non-PR wait', prFacts(null, opaque, external), true],
    ['case-folds ASCII repo and ignores wake scope', prFacts({ ...PR, repo: 'O/R' }, {}, {
      wake: { mechanism: 'native-event', id: 'https://github.com/x/y/pull/42', scope: 'PR watch' },
    }), true],
    ['typed PR with opaque id', prFacts({ repo: 'a-b/.github', number: 999999999999999 }, opaque), true],
    ['own PR cannot be null', prFacts(null, opaque), false],
    ['PR id cannot be null', prFacts(null, {}, external), false],
    ['mismatched PR number', prFacts({ ...PR, number: 2 }), false],
    ['mismatched PR repo', prFacts({ ...PR, repo: 'o/x' }), false],
    ['rejects a noncanonical PR id', prFacts(PR, { id: 'https://github.com/o/x/pull/2/' }), false],
    ['unknown literal', prFacts('unknown', opaque), false],
    ['array', prFacts([PR], opaque), false],
    ['missing number', prFacts({ repo: PR.repo }, opaque), false],
    ['extra key', prFacts({ ...PR, extra: true }, opaque), false],
    ['own __proto__ key', prFacts(JSON.parse('{"repo":"o/r","number":1,"__proto__":{}}'), opaque), false],
    ['invalid owner', prFacts({ ...PR, repo: 'a--b/r' }, opaque), false],
    ['invalid repo', prFacts({ ...PR, repo: 'o/..' }, opaque), false],
    ['non-ASCII repo', prFacts({ ...PR, repo: 'o/K' }, opaque), false],
    ...[0, -1, 1.5, '1', 1000000000000000, Number.MAX_SAFE_INTEGER + 1]
      .map((number) => [`invalid number ${number} (${typeof number})`, prFacts({ ...PR, number }, opaque), false]),
    ['closing record', { ...closingFacts(), dependency: { pr: null } }, false],
  ];
  test.each(cases)('%s', (_label, input, ok) => {
    const record = { schemaVersion: 2, ...JSON.parse(json(input)) };
    const printed = build(input, '--json');
    const back = readBack(SECTION(record), record.owner.threadId, record.runId);
    expect({
      build: printed.code,
      buildField: tokens(parsed(printed)).includes('dependency.pr'),
      read: back.code,
      schema: schemaOf(back),
      helper: validateWaitRecord(record),
      voa: validRecord(record),
    }).toEqual({ build: ok ? 0 : 2, buildField: !ok, read: ok ? 0 : 2, schema: ok ? 'pass' : 'fail',
      helper: ok ? [] : ['dependency.pr'], voa: ok });
    if (ok) expect([parsed(printed).record, parsed(back).record]).toEqual([record, record]);
  });

  test('only exactly two own keys are accepted in memory', () => {
    for (const pr of [Object.create(PR), { ...PR, [Symbol('extra')]: true }, Object.defineProperty({ ...PR }, 'extra', { value: true })]) {
      const record = { schemaVersion: 2, ...prFacts(pr, opaque) };
      expect([validateWaitRecord(record), validRecord(record)]).toEqual([['dependency.pr'], false]);
    }
  });
});

// Keep wake.id canonical and fixed as the dependency id varies beside PR 7 or null.
const prRepo = 'sample-dev/sample-repo';
const dependencyIdFacts = (id, pr = null) => facts({ waitKind: pr ? 'own-pr-ci-review' : 'external-dependency',
  dependency: { ...v2().dependency, id, pr } });
// The sweeps use the same command dispatcher with a scratch input file to avoid thousands of processes.
const buildInput = `${tmp}/id-sweep.json`;
function buildInProcess(input) {
  writeFileSync(buildInput, json(input), { mode: 0o600 });
  let out = '';
  const code = main(['build', '--input', buildInput, '--json'], { stdout: (line) => { out += line; }, stderr: () => {} });
  return { code, out };
}
function expectBuildRefusesId(id, pr) {
  const r = buildInProcess(dependencyIdFacts(id, pr));
  const receipt = parsed(r);
  expect([r.code, receipt?.ok, receipt?.record, receipt?.section, tokens(receipt).includes('dependency.pr')], JSON.stringify({ id, pr }))
    .toEqual([2, false, null, null, true]);
}

const CANON8 = `https://github.com/${prRepo}/pull/8`;
const pct = (c, depth, upper) => `%${'25'.repeat(depth - 1)}${c.charCodeAt(0).toString(16).padStart(2, '0')[upper ? 'toUpperCase' : 'toLowerCase']()}`;
const flip = (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase());
function prVariants() {
  const out = new Set([CANON8, CANON8.toUpperCase(), encodeURIComponent(CANON8), encodeURIComponent(encodeURIComponent(CANON8)),
    `https://github.com/${prRepo}/issues/8`, `${prRepo}#8`, `${CANON8}/`, `${CANON8}?x`, `${CANON8}#x`, '#8', 'GH-8', 'gh-8', 'pr-8', 'PR-8', '8',
    'pull/8', 'DEF-123', 'hold-1', 'check-1']);
  for (const [i, c] of [...CANON8].entries()) {
    for (const depth of [1, 2, 3]) for (const upper of [true, false]) out.add(CANON8.slice(0, i) + pct(c, depth, upper) + CANON8.slice(i + 1));
    out.add(CANON8.slice(0, i) + flip(c) + CANON8.slice(i + 1));
  }
  const at = CANON8.indexOf('/pull/') + 1;
  for (const seg of ['pull', 'pulls']) {
    for (let mask = 0; mask < 1 << seg.length; mask++) {
      const pick = (fn) => [...seg].map((c, j) => ((mask >> j) & 1 ? fn(c) : c)).join('');
      for (const s of [pick((c) => pct(c, 1, true)), pick((c) => pct(c, 1, false)), pick(flip)]) out.add(`${CANON8.slice(0, at)}${s}/8`);
    }
  }
  return [...out];
}
test('build refuses 376 PR 8 spellings beside PR 7 and null', () => {
  const variants = prVariants();
  expect(variants).toHaveLength(376);
  for (const id of variants) {
    for (const pr of [{ repo: prRepo, number: 7 }, null]) expectBuildRefusesId(id, pr);
  }
});

// Each named grammar admits its sample and refuses every ASCII character outside its set and every %XX but %3A.
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const GRAMMARS = [
  ['none', 'none', '', (s, x) => s + x],
  ['launch id', `mcp:launch:${'0a'.repeat(32)}`, '0123456789abcdef', (s, x) => s.slice(0, -1) + x],
  ['dated workflow task id', '20261101-sample-run-a:step-1:a1', `${ALNUM}-:`, (s, x) => s.slice(0, -1) + x],
  ['delegated-task node id', 'node:delegated-task:command%3Amcp%3Aa1b2%3Adelegate-task%3A20261101-run%253Astep-1', `${ALNUM}-:`,
    (s, x) => (x.startsWith('%') ? s.replace('%3A', x) : s.slice(0, -1) + x)],
];
test('build alphabet guard refuses characters and escapes outside each dependency id grammar', () => {
  const hexes = Array.from({ length: 256 }, (_, n) => n.toString(16).padStart(2, '0').toUpperCase());
  const escapes = new Set(hexes.flatMap((h) => [h, h.toLowerCase(), h[0] + h[1].toLowerCase(), h[0].toLowerCase() + h[1]]));
  for (const [name, sample, set, put] of GRAMMARS) {
    expect(build(dependencyIdFacts(sample), '--json').code, name).toBe(0);
    for (let code = 0; code < 128; code++) {
      const char = String.fromCharCode(code);
      if (!set.includes(char)) expectBuildRefusesId(put(sample, char), null);
    }
    for (const xx of escapes) {
      if (xx === '3A' && name === 'delegated-task node id') continue;
      for (let depth = 0; depth <= 3; depth++) expectBuildRefusesId(put(sample, `%${'25'.repeat(depth)}${xx}`), null);
    }
  }
  for (const id of ['20261101-sam/ple:step', '20261101-sam.ple:step', 'node:delegated-task:com/mand:step',
    'node:delegated-task:com.mand:step']) expectBuildRefusesId(id, null);
});

describe('build turns typed facts into a Wait v2 record that read accepts', () => {
  test('every converted real v1 case builds a record validateWaitRecord accepts and read finds', () => {
    expect(CASES).toHaveLength(27);
    const wrong = [];
    for (const c of CASES) {
      const out = parsed(build(c.input, '--json'));
      const record = { schemaVersion: 2, ...c.input };
      if (out?.ok !== true || !Bun.deepEquals(out.record, record) || validateWaitRecord(out.record).length) {
        wrong.push(`${c.case} build`);
        continue;
      }
      const back = readBack(out.section, c.input.owner.threadId, c.input.runId);
      if (back.code !== 0 || schemaOf(back) !== 'pass' || !Bun.deepEquals(parsed(back)?.record, record)) wrong.push(`${c.case} read ${back.code}`);
    }
    expect(wrong).toEqual([]);
  });

  test('every identity variant build accepts also passes read, and the rest exit 2 naming the field', () => {
    const ids = ['t'.repeat(256), 't'.repeat(257), 'a..b', 'a/b', 'a#b', 'a?b', 'a=b', 'a&b', 'thread:x%3Ay', `mcp:launch:${'a'.repeat(64)}`,
      '9abc', 'a@b+c'];
    const wrong = [];
    for (const id of ids) {
      for (const [field, over] of [['owner', { owner: { ...OWNER, threadId: id } }], ['cleanupOwner', { cleanupOwner: { ...OWNER, threadId: id } }],
        ['runId', { runId: id }]]) {
        const input = facts(over);
        const r = build(input, '--json');
        const out = parsed(r);
        if (out?.ok) {
          const back = readBack(out.section, input.owner.threadId, input.runId);
          if (back.code !== 0 || schemaOf(back) !== 'pass') wrong.push(`${field}=${id.slice(0, 20)}: build ok but read exit ${back.code}`);
        } else if (r.code !== 2 || !JSON.stringify(out?.terms).includes(field)) wrong.push(`${field}=${id.slice(0, 20)}: exit ${r.code}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(build(facts({ owner: { ...OWNER, threadId: 't'.repeat(257) } })).code).toBe(2);
    expect(build(facts({ cleanupOwner: { ...OWNER, threadId: 'a..b' } })).code).toBe(2);
  });

  test('text output is exactly the ## Wait section and JSON output never grants authority', () => {
    const text = build(facts());
    expect([text.code, text.out, text.err]).toEqual([0, SECTION({ schemaVersion: 2, ...facts() }), '']);
    const out = parsed(build(closingFacts(), '--json'));
    expect(out).toMatchObject({ schemaVersion: 1, tool: 'wait-record', mode: 'build', ok: true, grantsAuthority: false });
    expect(out.terms.map((t) => [t.term, t.state])).toEqual([['facts', 'pass']]);
    expect(validateWaitRecord(out.record)).toEqual([]);
    expect(out.section).toBe(SECTION(out.record));
  });

  test('--help documents build as print-only and --out is gone', () => {
    const help = run(['--help']).out;
    for (const word of ['build --input FILE|- [--json]', 'prints', 'writes nothing']) expect(help).toContain(word);
    for (const word of ['dependency.pr', 'one wait per GitHub PR', 'non-GitHub PR']) expect(help).toContain(word);
    expect(help).not.toContain('--out');
    expect(run(['build', '--input', '-', '--out', `${tmp}/progress.md`], json(facts())).code).toBe(1);
  });
});

describe('a missing or invalid fact exits 2, names the fact and echoes nothing', () => {
  const SECRET = 'sekrit-value-xyz';
  const drop = (o, path) => { const copy = structuredClone(o); const keys = path.split('.'); const last = keys.pop();
    delete keys.reduce((v, k) => v[k], copy)[last]; return copy; };
  const set = (o, path, value) => { const copy = structuredClone(o); const keys = path.split('.'); const last = keys.pop();
    keys.reduce((v, k) => v[k], copy)[last] = value; return copy; };
  const waitingKeys = ['recordType', 'runId', 'recordedAt', 'owner', 'conditionId', 'diagnosis', 'authority', 'nextAction', 'wake',
    'lifetime', 'cleanupOwner', 'waitKind', 'pause', 'dependency', 'lastMeaningfulProgress', 'nextEligibleCheck'];
  // Every case carries the sentinel somewhere in its facts, so that any echo of the input shows up.
  const withSecret = (input) => ({ ...input, conditionId: `cond-${SECRET}` });
  const cases = [
    ...waitingKeys.filter((k) => k !== 'conditionId').map((k) => [`missing ${k}`, withSecret(drop(facts(), k)), k]),
    ['missing conditionId', { ...drop(facts(), 'conditionId'), diagnosis: SECRET }, 'conditionId'],
    ...['outcome', 'evidence', 'cleanup'].map((k) => [`missing closing ${k}`, withSecret(drop(JSON.parse(json(closingFacts())), k)), k]),
    ['missing owner.threadLink', withSecret(drop(facts(), 'owner.threadLink')), 'owner'],
    ['missing dependency.evidence', withSecret(drop(facts(), 'dependency.evidence')), 'dependency'],
    ['invalid runId', set(facts(), 'runId', `../${SECRET}`), 'runId'],
    ['invalid recordedAt', set(facts(), 'recordedAt', SECRET), 'recordedAt'],
    ['invalid owner.host', set(facts(), 'owner.host', SECRET), 'owner'],
    ['prose in a pointer', set(facts(), 'authority.evidence', `user said ${SECRET}`), 'authority'],
    ['blank diagnosis', withSecret(set(facts(), 'diagnosis', '  ')), 'diagnosis'],
    ['unknown waitKind', set(facts(), 'waitKind', SECRET), 'waitKind'],
    ['shorthand PR wake id', withSecret(set(facts(), 'wake.id', 'pr-8')), 'wake'],
    ['legacy snoozeUntil', { ...facts(), snoozeUntil: SECRET }, 'snoozeUntil'],
    ['caller-supplied schemaVersion', withSecret({ ...facts(), schemaVersion: 2 }), 'schemaVersion'],
    ['unknown top-level key', { ...facts(), [SECRET]: 1 }, 'an unknown key'],
    ['unknown nested key', set(facts(), `owner.${SECRET}`, 'x'), 'owner has an unknown key'],
    ['closing key on a waiting turn', withSecret({ ...facts(), outcome: 'completed' }), 'outcome'],
    ['waiting key on a closing record', withSecret({ ...JSON.parse(json(closingFacts())), waitKind: 'unknown' }), 'waitKind'],
    ['recordType constructor', withSecret({ ...facts(), recordType: 'constructor' }), 'recordType'],
    ['recordType __proto__', withSecret({ ...facts(), recordType: '__proto__' }), 'recordType'],
    ['recordType object', withSecret({ ...facts(), recordType: { toString: 'closing' } }), 'recordType'],
    ['recordType array', withSecret({ ...facts(), recordType: ['closing'] }), 'recordType'],
    ['1,025-character diagnosis', withSecret(set(facts(), 'diagnosis', `${SECRET}${'d'.repeat(1025)}`)), 'diagnosis'],
    ['1,025-character dependency evidence', withSecret(set(facts(), 'dependency.evidence', [`${SECRET}${'e'.repeat(1025)}`])), 'dependency'],
    ['owner.threadId over 256', withSecret(set(facts(), 'owner.threadId', `${SECRET}${'t'.repeat(256)}`)), 'owner'],
    ['cleanupOwner.threadId with ..', set(facts(), 'cleanupOwner.threadId', `${SECRET}..x`), 'cleanupOwner'],
  ];

  test('each case exits 2 with ok false, names the fact, and prints no record, section or sentinel', () => {
    const wrong = [];
    for (const [label, input, fact] of cases) {
      expect(JSON.stringify(input), label).toContain(SECRET);
      const r = build(input, '--json');
      const out = parsed(r);
      const evidence = JSON.stringify(out?.terms);
      if (r.code !== 2 || out?.ok !== false || out.record !== null || out.section !== null || !evidence.includes(fact)
        || `${r.out}${r.err}`.includes(SECRET)) wrong.push(`${label}: exit ${r.code} ${`${r.out}${r.err}`.slice(0, 160)}`);
      const text = build(input);
      if (text.code !== 2 || text.out.includes('## Wait') || `${text.out}${text.err}`.includes(SECRET)) wrong.push(`${label}: text exit ${text.code}`);
    }
    expect(wrong).toEqual([]);
  });

  test('input that is not one strict JSON object is usage (exit 1) and never echoes the input or a flag', () => {
    const inputs = ['', '{', '[]', 'null', '"x"', '\ufeff{}', `{"a":"${SECRET}"`, `["${SECRET}"]`, `"${SECRET}"`];
    for (const input of inputs) {
      const r = build(input, '--json');
      expect([r.code, `${r.out}${r.err}`.includes(SECRET)], JSON.stringify(input)).toEqual([1, false]);
    }
    for (const args of [['--input', '-', `--${SECRET}`, 'x'], ['--input', '-', '--input', SECRET], [`--${SECRET}`], ['--input', `/nonexistent/${SECRET}`]]) {
      const r = run(['build', ...args], json(facts()));
      expect([r.code, `${r.out}${r.err}`.includes(SECRET)], args.join(' ')).toEqual([1, false]);
    }
    expect(run(['build'], '{}').code).toBe(1);
  });
});

describe('skill prose tells a waiting run to build Wait v2 with the helper', () => {
  const doc = `${import.meta.dir}/../../skills/axstack/references/wait-v2.md`;

  test('wait-v2.md names the print-only build command, the paste and the read check', () => {
    expect(existsSync(doc)).toBe(true);
    const text = readFileSync(doc, 'utf8');
    const command = /`(wait-record\.js build [^`]+)`/.exec(text)?.[1];
    expect(command).toBe('wait-record.js build --input -');
    expect(run(['--help']).out).toContain('build --input FILE|- [--json]');
    expect(text).toContain('## Wait');
    expect(text).toMatch(/`wait-record\.js read`/);
    expect(text).toMatch(/exit 2/);
    expect(text).toMatch(/one wait per GitHub PR/);
    expect(text).toMatch(/non-GitHub PR/);
    expect(text).not.toMatch(/--out|```json|"schemaVersion"/);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(269);
  });
});

// ---- Council decision for #991: bounded shape pass, fixed vocabulary, one receipt writer ------------
// read keeps an open key surface: an overlong extra field reports "string length", and now a record deeper than 16
// levels or with more than 16,384 values fails its schema term. skills/voa/scripts/records.js keeps its own recursive
// validator in this PR, so on deep extras the two readers can diverge; that is intended until the follow-up ticket
// "bounded walk for the VOA records validator".
const factsJson = (input = facts()) => json(input).slice(0, -1);
const withRaw = (key, rawValue, input) => `${factsJson(input)},${JSON.stringify(key)}:${rawValue}}`;
const nest = (levels, leaf = '0') => `${'['.repeat(levels)}${leaf}${']'.repeat(levels)}`;
const countValues = (value) => {
  let n = 0;
  for (const stack = [value]; stack.length;) {
    const v = stack.pop();
    n += 1;
    if (v !== null && typeof v === 'object') stack.push(...Object.values(v));
  }
  return n;
};
const tokens = (out) => (out?.terms?.[0]?.evidence ?? '').replace(/^missing or invalid: /, '').split(', ');
function receipt(r, code) {
  const out = parsed(r);
  expect([r.code, r.err, r.out.split('\n').length], r.out.slice(0, 200)).toEqual([code, '', 2]);
  expect(out).toMatchObject({ schemaVersion: 1, tool: 'wait-record', mode: 'build', ok: code === 0, grantsAuthority: false });
  if (code !== 0) expect([out.record, out.section]).toEqual([null, null]);
  return out;
}

describe('round-2 reproductions get one fixed-vocabulary receipt', () => {
  test('an overlong value under an unknown key never prints the key name', () => {
    const input = withRaw('privateKeyName', JSON.stringify('v'.repeat(1025)));
    const out = receipt(build(input, '--json'), 2);
    expect(tokens(out)).toEqual(['an unknown key']);
    const text = build(input);
    expect([text.code, text.err, text.out]).toEqual([2, '', 'facts fail "missing or invalid: an unknown key"\n']);
  });

  test('50,000 nested arrays exit 2 with a nesting depth receipt in both modes', () => {
    const input = withRaw('x', nest(50000));
    expect(tokens(receipt(build(input, '--json'), 2))).toEqual(['nesting depth']);
    const text = build(input);
    expect([text.code, text.err, text.out]).toEqual([2, '', 'facts fail "missing or invalid: nesting depth"\n']);
  });

  test('read fails a deep extra field under 16 KiB on its schema term instead of passing or crashing', () => {
    const record = `${json(v2()).slice(0, -1)},"x":${nest(5000)}}`;
    expect(Buffer.byteLength(record)).toBeLessThan(16 * 1024);
    const dir = stateWith(null);
    writeFileSync(`${dir}/runs/r1/progress.md`, `${progressText(null)}\n## Wait\n\n\`\`\`json\n${record}\n\`\`\`\n`);
    const r = run(readArgs(dir));
    expect([r.code, r.err]).toEqual([2, '']);
    expect(parsed(r).terms.find((t) => t.term === 'schema')).toEqual({ term: 'schema', state: 'fail', evidence: 'invalid: nesting depth' });
  });
});

describe('both sides of every bound', () => {
  const readDeep = (levels) => {
    const dir = stateWith(null);
    writeFileSync(`${dir}/runs/r1/progress.md`, `${progressText(null)}\n## Wait\n\n\`\`\`json\n${json(v2()).slice(0, -1)},"x":${nest(levels)}}\n\`\`\`\n`);
    return run(readArgs(dir));
  };

  test('depth 16 passes and depth 17 is nesting depth, through build and read', () => {
    // The root object is level 1, so "x" with 15 arrays reaches 16.
    expect(tokens(receipt(build(withRaw('x', nest(15)), '--json'), 2))).toEqual(['an unknown key']);
    expect(tokens(receipt(build(withRaw('x', nest(16)), '--json'), 2))).toEqual(['nesting depth']);
    expect(readDeep(15).code).toBe(0);
    const deep = readDeep(16);
    expect([deep.code, parsed(deep).terms.at(-1).evidence]).toEqual([2, 'invalid: nesting depth']);
  });

  test('16,384 values pass and 16,385 are structure size', () => {
    const base = countValues({ ...facts(), x: [] });
    const at = (total) => withRaw('x', `[${Array(total - base).fill(0).join(',')}]`);
    expect(countValues(JSON.parse(at(16384)))).toBe(16384);
    expect(tokens(receipt(build(at(16384), '--json'), 2))).toEqual(['an unknown key']);
    expect(tokens(receipt(build(at(16385), '--json'), 2))).toEqual(['structure size']);
  });

  test('strings of 1,024 characters pass and 1,025 name only a schema field', () => {
    expect(receipt(build(facts({ diagnosis: 'd'.repeat(1024) }), '--json'), 0).ok).toBe(true);
    expect(tokens(receipt(build(facts({ diagnosis: 'd'.repeat(1025) }), '--json'), 2))).toEqual(['diagnosis (a string over 1024 characters)']);
    const owner = tokens(receipt(build(facts({ owner: { ...OWNER, environmentId: 'e'.repeat(1025) } }), '--json'), 2));
    expect(owner).toContain('owner (a string over 1024 characters)');
  });

  test('a record of 16,384 bytes builds and 16,385 is record over 16 KiB', () => {
    const sized = (target) => {
      const input = facts();
      const size = () => Buffer.byteLength(JSON.stringify({ schemaVersion: 2, ...input }, null, 2));
      const slots = 16;
      input.dependency.evidence = Array(slots).fill('');
      const bytes = target - size();
      const perSlot = Math.floor(bytes / slots);
      input.dependency.evidence = input.dependency.evidence.map((_, i) => 'e'.repeat(perSlot + (i < bytes % slots ? 1 : 0)));
      expect(size()).toBe(target);
      return input;
    };
    expect(receipt(build(sized(16384), '--json'), 0).ok).toBe(true);
    expect(tokens(receipt(build(sized(16385), '--json'), 2))).toEqual(['record over 16 KiB']);
  });

  test('input of 1 MiB is read and 1 MiB + 1 byte is an input receipt', () => {
    const padded = (bytes) => { const text = json(facts()); return `${text}${' '.repeat(bytes - Buffer.byteLength(text))}`; };
    expect(receipt(build(padded(1024 * 1024), '--json'), 0).ok).toBe(true);
    const over = receipt(build(padded(1024 * 1024 + 1), '--json'), 1);
    expect(over.terms).toEqual([{ term: 'input', state: 'fail', evidence: '--input is over 1 MiB' }]);
  });

  test('wide arrays and objects, __proto__ and constructor keys, bad UTF-8 and malformed JSON each get one receipt', () => {
    expect(tokens(receipt(build(withRaw('x', `[${Array(300000).fill(0).join(',')}]`), '--json'), 2))).toEqual(['structure size']);
    const wide = `{${Array.from({ length: 20000 }, (_, i) => `"k${i}":0`).join(',')}}`;
    expect(tokens(receipt(build(withRaw('x', wide), '--json'), 2))).toEqual(['structure size']);
    expect(tokens(receipt(build(withRaw('__proto__', JSON.stringify('v'.repeat(1025))), '--json'), 2))).toEqual(['an unknown key']);
    expect(tokens(receipt(build(withRaw('constructor', '{"a":1}'), '--json'), 2))).toEqual(['an unknown key']);
    const ownerProto = `${factsJson().replace('"owner":{', '"owner":{"__proto__":1,')}}`;
    expect(tokens(receipt(build(ownerProto, '--json'), 2))).toEqual(['owner has an unknown key']);
    const badUtf8 = run(['build', '--input', '-', '--json'], Buffer.from([0x7b, 0xff, 0x7d]));
    expect(receipt(badUtf8, 1).terms[0].evidence).toBe('--input is not strict UTF-8 without BOM');
    expect(receipt(build('{"a":', '--json'), 1).terms[0].evidence).toBe('--input is not JSON');
    expect(receipt(run(['build', '--json'], '{}'), 1).terms[0].evidence).toBe('build needs --input');
  });
});

describe('sentinel property: every invalid mutation gets one fixed-vocabulary receipt', () => {
  // Pinned literally rather than imported, so that a new phrase in wait-record.js fails here until it is reviewed.
  const FIELDS = ['recordType', 'runId', 'recordedAt', 'owner', 'conditionId', 'diagnosis', 'authority', 'nextAction', 'wake', 'lifetime',
    'cleanupOwner', 'waitKind', 'pause', 'dependency', 'lastMeaningfulProgress', 'nextEligibleCheck', 'outcome', 'evidence', 'cleanup',
    'snoozeUntil', 'schemaVersion', 'dependency.pr'];
  const NESTED = ['owner', 'cleanupOwner', 'authority', 'nextAction', 'wake', 'lifetime', 'dependency', 'lastMeaningfulProgress', 'cleanup'];
  const FACT_VOCAB = new Set([...FIELDS, ...FIELDS.map((f) => `${f} (a string over 1024 characters)`), ...NESTED.map((f) => `${f} has an unknown key`),
    'an unknown key', 'owner.threadId', 'cleanupOwner.threadId', 'nesting depth', 'structure size', 'record over 16 KiB',
    'schemaVersion (build supplies it)', 'snoozeUntil (legacy key; snooze is native T3 state)']);
  const INPUT_VOCAB = new Set(['build takes --input FILE|- once and --json; use --help', 'build needs --input', '--input could not be read',
    '--input is over 1 MiB', '--input is not strict UTF-8 without BOM', '--input is not JSON', '--input must be one JSON object']);
  const FALLBACKS = ['an unnamed fact problem', 'build could not check the facts'];
  const SEED = Number(process.env.WAIT_RECORD_SEED ?? 991);
  // mulberry32: a small seeded generator, so that a failing seed replays exactly.
  const rng = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const letters = (seed) => { const rand = rng(seed); return (n) => Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(rand() * 26))).join(''); };
  // Every kind here is invalid at every value path: overlong, too deep, too large, or an object without the fields any
  // schema position needs. s(n) draws an n-letter sentinel, so two sentinel streams give one shape and different bytes.
  const INVALID = {
    'long string': (s) => JSON.stringify(s(1025)),
    'sentinel-keyed object': (s) => `{${JSON.stringify(s(12))}:${JSON.stringify(s(1025))}}`,
    '__proto__ object': (s) => `{"__proto__":${JSON.stringify(s(12))}}`,
  };
  const BREACH = {
    '50,000 nested arrays': (s) => nest(50000, JSON.stringify(s(12))),
    'depth 17': (s) => nest(16, JSON.stringify(s(12))),
    'wide array': (s) => `[${Array(17000).fill(JSON.stringify(s(3))).join(',')}]`,
  };
  const TEMPLATES = {
    waiting: JSON.parse(json(facts())),
    closing: { ...JSON.parse(json(closingFacts())), cleanup: [{ id: 'sched-1', scope: 'run', state: 'absent', receipt: 'r-1' }] },
  };
  const valuePaths = (value, prefix = []) => Object.entries(value).flatMap(([k, v]) => [[...prefix, k],
    ...(v !== null && typeof v === 'object' ? valuePaths(v, [...prefix, k]) : [])]);
  const objectLevels = (value, prefix = []) => [...(Array.isArray(value) ? [] : [prefix]),
    ...Object.entries(value).flatMap(([k, v]) => (v !== null && typeof v === 'object' ? objectLevels(v, [...prefix, k]) : []))];
  const setAt = (root, path, value) => { const copy = structuredClone(root); path.slice(0, -1).reduce((v, k) => v[k], copy)[path.at(-1)] = value; return copy; };
  const name = (path) => path.join('.') || '(root)';
  // Each case: make(s) gives the stdin text, code the one allowed exit, and words tokens that must appear.
  const valueCase = (t, path, kind, gen) => ({ label: `${t} value ${name(path)} ${kind}`, code: 2,
    words: kind === 'long string' ? [`${path[0]} (a string over 1024 characters)`] : [],
    make: (s) => json(setAt(TEMPLATES[t], path, '@@HOLE@@')).replace('"@@HOLE@@"', gen(s)) });
  const keyCase = (t, level, kind, gen) => ({ label: `${t} key ${name(level)} ${kind}`, code: 2,
    words: [level.join('.') === 'dependency.pr' ? 'dependency.pr' : level.length ? `${level[0]} has an unknown key` : 'an unknown key'],
    make: (s) => json(setAt(TEMPLATES[t], [...level, '@@KEY@@'], '@@HOLE@@')).replace('"@@KEY@@":"@@HOLE@@"', `${JSON.stringify(s(12))}:${gen(s)}`) });
  const KEY_VALUES = { 'long string': (s) => JSON.stringify(s(1025)), 'short string': (s) => JSON.stringify(s(12)) };
  const INPUT = [
    ['bad UTF-8', (s) => `{"${s(12)}":"xy"}`, '--input is not strict UTF-8 without BOM', true],
    ['malformed JSON', (s) => `{"${s(12)}":`, '--input is not JSON'],
    ['a JSON array', (s) => `["${s(12)}"]`, '--input must be one JSON object'],
    ['a JSON string', (s) => `"${s(12)}"`, '--input must be one JSON object'],
    ['a byte order mark', (s) => `\ufeff{"${s(12)}":1}`, '--input is not strict UTF-8 without BOM'],
    ['over 1 MiB', (s) => `{"${s(12)}":"${'x'.repeat(1024 * 1024)}"}`, '--input is over 1 MiB'],
  ].map(([label, make, phrase, badBytes]) => ({ label: `input ${label}`, code: 1, words: [phrase], make, badBytes }));
  function invalidCases() {
    const out = [];
    for (const [t, template] of Object.entries(TEMPLATES)) {
      for (const path of valuePaths(template)) for (const [kind, gen] of Object.entries(INVALID)) out.push(valueCase(t, path, kind, gen));
      for (const level of objectLevels(template)) for (const [kind, gen] of Object.entries(KEY_VALUES)) out.push(keyCase(t, level, kind, gen));
    }
    // Seeded extra coverage: shape breaches at seeded paths of both templates.
    const rand = rng(SEED);
    for (const [kind, gen] of Object.entries(BREACH)) {
      for (const t of Object.keys(TEMPLATES)) {
        const paths = valuePaths(TEMPLATES[t]);
        out.push({ ...valueCase(t, paths[Math.floor(rand() * paths.length)], kind, gen), words: [kind === 'wide array' ? 'structure size' : 'nesting depth'] });
      }
    }
    return [...out, ...INPUT];
  }
  // Valid mutations: an in-grammar sentinel at a free-text or pointer path must build and appear in the record.
  const VALID = [['waiting', ['diagnosis']], ['waiting', ['conditionId']], ['waiting', ['runId']], ['waiting', ['authority', 'scope']],
    ['waiting', ['authority', 'evidence']], ['waiting', ['nextAction', 'evidence']], ['waiting', ['wake', 'scope']],
    ['waiting', ['dependency', 'kind']], ['waiting', ['dependency', 'evidence', '0']], ['waiting', ['lastMeaningfulProgress', 'evidence']],
    ['waiting', ['owner', 'environmentId']], ['waiting', ['cleanupOwner', 'threadId']], ['closing', ['evidence', '0']],
    ['closing', ['cleanup', '0', 'id']], ['closing', ['cleanup', '0', 'scope']], ['closing', ['cleanup', '0', 'receipt']]];
  const spawnBuild = async (stdin, asJson) => {
    const p = Bun.spawn([process.execPath, '--no-env-file', helper, 'build', '--input', '-', ...(asJson ? ['--json'] : [])],
      { cwd: '/', env, stdin: typeof stdin === 'string' ? Buffer.from(stdin) : stdin, stdout: 'pipe', stderr: 'pipe', timeout: 20000 });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    await p.exited;
    return { code: p.exitCode, signal: p.signalCode ?? null, out, err };
  };
  async function pool(items, width, fn) {
    const results = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: width }, async () => { while (next < items.length) { const i = next++; results[i] = await fn(items[i]); } }));
    return results;
  }
  // Every check an invalid receipt must pass; returns the problems for one run.
  function receiptProblems(r, asJson, c, used, tag) {
    if (r.signal !== null || r.code !== c.code) return [`${tag}: exit ${r.code} signal ${r.signal}, want ${c.code}`];
    const found = [];
    if (r.err !== '') found.push(`${tag}: stderr`);
    const lines = r.out.split('\n');
    if (lines.length !== 2 || lines[1] !== '') found.push(`${tag}: ${lines.length - 1} receipt lines`);
    const termName = c.code === 1 ? 'input' : 'facts';
    let evidence = null;
    if (asJson) {
      const out = parsed(r);
      const t = out?.terms?.length === 1 ? out.terms[0] : null;
      if (out?.ok !== false || out.record !== null || out.section !== null || out.grantsAuthority !== false || t?.term !== termName || t.state !== 'fail') {
        found.push(`${tag}: not one ${termName} failure receipt`);
      }
      evidence = t?.evidence ?? null;
    } else {
      const m = /^(\S+) fail (".*")$/.exec(lines[0]);
      if (m?.[1] !== termName) found.push(`${tag}: not one ${termName} failure line`);
      evidence = m ? JSON.parse(m[2]) : null;
    }
    const words = termName === 'facts' ? String(evidence).replace(/^missing or invalid: /, '').split(', ') : [evidence];
    const vocab = termName === 'facts' ? FACT_VOCAB : INPUT_VOCAB;
    for (const w of words) if (!vocab.has(w)) found.push(`${tag}: outside the vocabulary: ${String(w).slice(0, 60)}`);
    for (const w of c.words) if (!words.includes(w)) found.push(`${tag}: missing ${w}`);
    for (const f of FALLBACKS) if (`${r.out}${r.err}`.includes(f)) found.push(`${tag}: fallback phrase`);
    for (const s of used) if (`${r.out}${r.err}`.includes(s)) found.push(`${tag}: sentinel bytes in the output`);
    return found;
  }

  test(`every declared path and object level, both modes, two sentinel sets (seed ${SEED})`, async () => {
    const cases = invalidCases();
    const wrong = [];
    await pool(cases, 8, async (c) => {
      const runs = [];
      for (const seed of [SEED * 2 + 1, SEED * 2 + 2]) {
        const used = [];
        const draw = letters(seed);
        const text = c.make((n) => { const v = draw(n); if (n >= 12) used.push(v); return v; });
        const stdin = c.badBytes ? Buffer.concat([Buffer.from(text.slice(0, -2)), Buffer.from([0xff]), Buffer.from(text.slice(-2))]) : text;
        runs.push({ used, results: await Promise.all([spawnBuild(stdin, true), spawnBuild(stdin, false)]) });
      }
      for (const [m, asJson] of [[0, true], [1, false]]) {
        const tag = `seed ${SEED} ${asJson ? 'json' : 'text'} ${c.label}`;
        const [a, b] = runs.map((r) => r.results[m]);
        wrong.push(...receiptProblems(a, asJson, c, runs[0].used, tag), ...receiptProblems(b, asJson, c, runs[1].used, tag));
        if (a.code !== b.code || a.out !== b.out || a.err !== b.err) wrong.push(`${tag}: output depends on the sentinel`);
      }
    });
    expect(wrong).toEqual([]);
  }, 150000);

  test('positive controls: an in-grammar sentinel at a free-text or pointer path builds that exact record', async () => {
    const wrong = [];
    await pool(VALID, 8, async ([t, path]) => {
      const sentinel = letters(SEED)(12);
      const input = setAt(TEMPLATES[t], path, sentinel);
      const r = await spawnBuild(json(input), true);
      const out = parsed(r);
      if (r.code !== 0 || r.err !== '' || out?.ok !== true || !Bun.deepEquals(out.record, { schemaVersion: 2, ...input })
        || out.section !== SECTION(out.record) || !out.section.includes(sentinel)) wrong.push(`seed ${SEED} ${t} ${name(path)}: exit ${r.code}`);
    });
    for (const [t, template] of Object.entries(TEMPLATES)) expect(build(template).code, t).toBe(0);
    expect(wrong).toEqual([]);
  }, 60000);

  test('the enumeration covers every value path and object level of both templates, cleanup items included', () => {
    const labels = new Set(invalidCases().map((c) => c.label));
    for (const [t, template] of Object.entries(TEMPLATES)) {
      for (const path of valuePaths(template)) for (const kind of Object.keys(INVALID)) expect(labels.has(`${t} value ${name(path)} ${kind}`)).toBe(true);
      for (const level of objectLevels(template)) expect(labels.has(`${t} key ${name(level)} long string`)).toBe(true);
    }
    expect(valuePaths(TEMPLATES.closing).map(name)).toEqual(expect.arrayContaining(['cleanup.0', 'cleanup.0.id', 'cleanup.0.receipt']));
    expect(objectLevels(TEMPLATES.closing).map(name)).toContain('cleanup.0');
  });
});
