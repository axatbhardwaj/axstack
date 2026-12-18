import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { validateWaitRecord } from '../../skills/axstack/scripts/wait-record.js';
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

// Each scenario's normalized exit code, stdout and stderr, pinned from origin/main before build existed.
const SCENARIOS = {
  'read finds a valid waiting-turn': () => run(readArgs(stateWith(v2()))),
  'read finds an archived closing record': () => run(readArgs(stateWith(v2({ recordType: 'closing', outcome: 'completed',
    evidence: ['commit-def'], cleanup: [], waitKind: undefined }), 'Archived'))),
  'read holds on a v1 record': () => run(readArgs(stateWith({ ...v2(), schemaVersion: 1 }))),
  'read holds on a schema-invalid v2 record': () => run(readArgs(stateWith(v2({ snoozeUntil: null })))),
  'read holds when no record exists': () => run(readArgs(stateWith(null))),
  'read rejects an invalid thread': () => run(['read', '--thread', '../x', '--run', 'run-B', '--state-dir', tmp]),
  'read rejects an unknown flag': () => run(['read', '--thread', T, '--bogus', 'x']),
  'read needs a value': () => run(['read', '--thread']),
  'ssh-argv prints a plan': () => run(['ssh-argv', '--host', 'iosatellite', '--binding', bindingFile(), '--thread', T, '--run', 'run-B']),
  'ssh-argv rejects a host': () => run(['ssh-argv', '--host', 'elsewhere', '--binding', bindingFile(), '--thread', T, '--run', 'run-B']),
  'ssh-argv rejects a shared binding': () =>
    run(['ssh-argv', '--host', 'iosatellite', '--binding', bindingFile(0o640), '--thread', T, '--run', 'run-B']),
  'ssh-argv needs --binding': () => run(['ssh-argv', '--host', 'iosatellite', '--thread', T, '--run', 'run-B']),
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
    const got = Object.fromEntries(Object.entries(SCENARIOS).map(([name, scenario]) => [name, normalize(scenario())]));
    const digests = Object.fromEntries(Object.entries(got).map(([name, text]) => [name, sha(text)]));
    if (process.env.WAIT_RECORD_PRINT_PINS) console.log(JSON.stringify({ digests, got }, null, 1));
    expect(digests).toEqual(PINNED);
  });
});

// ---- build: typed facts in, one Wait v2 record out ----------------------------------------------

const fixtureDir = `${import.meta.dir}/fixtures/wait-v1-typed`;
const CASES = readdirSync(fixtureDir).sort().flatMap((name) => JSON.parse(readFileSync(`${fixtureDir}/${name}`, 'utf8')));
const facts = (over = {}) => { const { schemaVersion, ...rest } = v2(over); return rest; };
const closingFacts = () => ({ ...facts({ recordType: 'closing', outcome: 'completed', evidence: ['commit-def'], cleanup: [] }),
  waitKind: undefined, pause: undefined, dependency: undefined, lastMeaningfulProgress: undefined, nextEligibleCheck: undefined });
const json = (value) => JSON.stringify(value, (_k, v) => (v === undefined ? undefined : v));
const build = (input, ...extra) => run(['build', '--input', '-', ...extra], typeof input === 'string' ? input : json(input));
const parsed = (r) => { try { return JSON.parse(r.out); } catch { return null; } };
let m = 0;
function runDir(text) {
  const dir = `${tmp}/b${++m}`;
  mkdirSync(`${dir}/runs/r1`, { recursive: true, mode: 0o700 });
  mkdirSync(`${dir}/coordinator-runs`, { mode: 0o700 });
  for (const d of [dir, `${dir}/runs`, `${dir}/runs/r1`]) chmodSync(d, 0o700);
  const path = `${dir}/runs/r1/progress.md`;
  if (text !== null) { writeFileSync(path, text); chmodSync(path, 0o600); }
  return { dir, path };
}
const header = (thread) => `# Run\n\nRun: x\nDriver: ${thread} (sole writer)\nStatus: Active\n`;
const SECTION = (record) => `## Wait\n\n\`\`\`json\n${JSON.stringify(record, null, 2)}\n\`\`\`\n`;

describe('build turns typed facts into a valid Wait v2 record', () => {
  test('every converted real v1 case builds a record validateWaitRecord accepts and read finds', () => {
    expect(CASES).toHaveLength(27);
    const wrong = [];
    for (const c of CASES) {
      const printed = build(c.input, '--json');
      const out = parsed(printed);
      const record = { schemaVersion: 2, ...c.input };
      if (printed.code !== 0 || !Bun.deepEquals(out?.record, record) || validateWaitRecord(out?.record).length) {
        wrong.push(`${c.case} print exit ${printed.code}`);
        continue;
      }
      const { dir, path } = runDir(header(c.input.owner.threadId));
      const written = build(c.input, '--out', path);
      const back = run(['read', '--thread', c.input.owner.threadId, '--run', c.input.runId, '--state-dir', dir, '--host-for-test', 'io']);
      if (written.code !== 0 || back.code !== 0 || !Bun.deepEquals(parsed(back)?.record, record)) {
        wrong.push(`${c.case} write exit ${written.code} read exit ${back.code}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test('text output is exactly the ## Wait section and JSON output never grants authority', () => {
    const text = build(facts());
    expect([text.code, text.out, text.err]).toEqual([0, SECTION(v2()), '']);
    const out = parsed(build(closingFacts(), '--json'));
    expect(out).toMatchObject({ schemaVersion: 1, tool: 'wait-record', mode: 'build', grantsAuthority: false, written: false, path: null });
    expect(out.terms.map((t) => [t.term, t.state])).toEqual([['facts', 'pass'], ['target', 'n/a'], ['write', 'n/a']]);
    expect(validateWaitRecord(out.record)).toEqual([]);
    expect(out.section).toBe(SECTION(out.record));
  });

  test('--help documents build, its flags and its only write', () => {
    const help = run(['--help']).out;
    for (const word of ['build --input FILE|- [--out <progress.md>] [--json]', '--out', 'temporary file', 'rename', 'writes nothing'])
      expect(help).toContain(word);
  });
});

describe('a missing or invalid fact exits 2, names the fact and writes nothing', () => {
  const SECRET = 'sekrit-value-xyz';
  const drop = (o, path) => { const copy = structuredClone(o); const keys = path.split('.'); const last = keys.pop();
    delete keys.reduce((v, k) => v[k], copy)[last]; return copy; };
  const set = (o, path, value) => { const copy = structuredClone(o); const keys = path.split('.'); const last = keys.pop();
    keys.reduce((v, k) => v[k], copy)[last] = value; return copy; };
  const waitingKeys = ['recordType', 'runId', 'recordedAt', 'owner', 'conditionId', 'diagnosis', 'authority', 'nextAction', 'wake',
    'lifetime', 'cleanupOwner', 'waitKind', 'pause', 'dependency', 'lastMeaningfulProgress', 'nextEligibleCheck'];
  const cases = [
    ...waitingKeys.map((k) => [`missing ${k}`, drop(facts(), k), k === 'recordType' ? 'recordType' : k]),
    ...['outcome', 'evidence', 'cleanup'].map((k) => [`missing closing ${k}`, drop(JSON.parse(json(closingFacts())), k), k]),
    ['missing owner.threadLink', drop(facts(), 'owner.threadLink'), 'owner'],
    ['missing dependency.evidence', drop(facts(), 'dependency.evidence'), 'dependency'],
    ['invalid runId', set(facts(), 'runId', `../${SECRET}`), 'runId'],
    ['invalid recordedAt', set(facts(), 'recordedAt', SECRET), 'recordedAt'],
    ['invalid owner.host', set(facts(), 'owner.host', SECRET), 'owner'],
    ['prose in a pointer', set(facts(), 'authority.evidence', `user said ${SECRET}`), 'authority'],
    ['blank diagnosis', set(facts(), 'diagnosis', '  '), 'diagnosis'],
    ['unknown waitKind', set(facts(), 'waitKind', SECRET), 'waitKind'],
    ['shorthand PR wake id', set(facts(), 'wake.id', 'pr-8'), 'wake'],
    ['legacy snoozeUntil', { ...facts(), snoozeUntil: SECRET }, 'snoozeUntil'],
    ['caller-supplied schemaVersion', { ...facts(), schemaVersion: 2 }, 'schemaVersion'],
    ['unknown top-level key', { ...facts(), [SECRET]: 1 }, 'an unknown key'],
    ['unknown nested key', set(facts(), `owner.${SECRET}`, 'x'), 'owner has an unknown key'],
    ['closing key on a waiting turn', { ...facts(), outcome: 'completed' }, 'outcome'],
    ['waiting key on a closing record', { ...JSON.parse(json(closingFacts())), waitKind: 'unknown' }, 'waitKind'],
  ];

  test('each case exits 2 naming the fact, never echoing the value, and leaves --out byte-identical', () => {
    const wrong = [];
    for (const [label, input, fact] of cases) {
      const original = `${header(T)}\nNotes: keep\n`;
      const { dir, path } = runDir(original);
      const before = readdirSync(`${dir}/runs/r1`);
      const r = build(input, '--out', path, '--json');
      const out = parsed(r);
      const evidence = JSON.stringify(out?.terms ?? r.out);
      if (r.code !== 2 || !evidence.includes(fact) || `${r.out}${r.err}`.includes(SECRET) || out?.written !== false
        || readFileSync(path, 'utf8') !== original || !Bun.deepEquals(readdirSync(`${dir}/runs/r1`), before)) {
        wrong.push(`${label}: exit ${r.code} ${evidence.slice(0, 160)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test('without --out a failing build prints no section', () => {
    const r = build(drop(facts(), 'runId'));
    expect(r.code).toBe(2);
    expect(r.out).not.toContain('## Wait');
    expect(r.out).toContain('runId');
  });

  test('input that is not one strict JSON object is usage (exit 1)', () => {
    for (const input of ['', '{', '[]', 'null', '"x"', '\ufeff{}']) expect(build(input).code, JSON.stringify(input)).toBe(1);
    expect(run(['build', '--input', '-', '--bogus', 'x'], '{}').code).toBe(1);
    expect(run(['build'], '{}').code).toBe(1);
    expect(run(['build', '--input', `${tmp}/absent.json`]).code).toBe(1);
  });
});

describe('--out replaces or inserts only the ## Wait section, atomically', () => {
  const before = `${header(T)}\n## Plan\n\n- one\n- two\n`;
  const after = '# Appendix\n\nkeep this \u00e9 byte for byte\n';

  test('an existing ## Wait section is replaced and every other byte is unchanged', () => {
    const old = '## Wait\n\n```json\n{"schemaVersion":1,"recordType":"waiting-turn"}\n```\n\nold prose\n\n';
    const { path } = runDir(`${before}\n${old}${after}`);
    const r = build(facts(), '--out', path, '--json');
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(`${before}\n${SECTION(v2())}\n${after}`);
    expect(parsed(r)).toMatchObject({ written: true, path });
    expect(lstatSync(path).mode & 0o777).toBe(0o600);
  });

  test('a file without ## Wait gets the section appended and keeps its bytes as a prefix', () => {
    const { dir, path } = runDir(`${before}${after}`);
    expect(build(facts(), '--out', path).code).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(`${before}${after}\n${SECTION(v2())}`);
    expect(readdirSync(`${dir}/runs/r1`)).toEqual(['progress.md']);
    expect(run(readArgs(dir)).code).toBe(0);
  });

  test('a rebuilt record replaces the previous one in place', () => {
    const { path } = runDir(`${before}${after}`);
    expect(build(facts(), '--out', path).code).toBe(0);
    expect(build(facts({ runId: 'run-C', conditionId: 'cond-2' }), '--out', path).code).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(`${before}${after}\n${SECTION(v2({ runId: 'run-C', conditionId: 'cond-2' }))}`);
  });

  test('an unsafe or unreadable target, or one read would not find, exits 2 and is left unchanged', () => {
    const wrong = [];
    const check = (label, path, original) => {
      const r = build(facts(), '--out', path, '--json');
      const out = parsed(r);
      const target = out?.terms?.find((t) => t.term === 'target');
      const unchanged = original === null ? !existsSync(path) : readFileSync(path, 'utf8') === original;
      if (r.code !== 2 || target?.state !== 'fail' || out?.written !== false || !unchanged) wrong.push(`${label}: exit ${r.code} ${JSON.stringify(target)}`);
    };
    const missing = runDir(null);
    check('missing file', missing.path, null);
    const real = runDir(`${before}${after}`);
    const link = `${tmp}/link-progress.md`;
    symlinkSync(real.path, link);
    check('symlink', link, `${before}${after}`);
    const shared = runDir(`${before}${after}`);
    chmodSync(shared.path, 0o620);
    check('group-writable file', shared.path, `${before}${after}`);
    const otherOwner = runDir(`${header('thr-other')}\n`);
    check('header binds another thread', otherOwner.path, `${header('thr-other')}\n`);
    const twoWaits = `${before}\n## Wait\n\nx\n\n## Wait\n\ny\n`;
    check('two ## Wait headings', runDir(twoWaits).path, twoWaits);
    const html = `${before}\n<div>\n\n## Wait\n\n</div>\n`;
    check('unmodeled HTML', runDir(html).path, html);
    const notUtf8 = runDir('x');
    writeFileSync(notUtf8.path, Buffer.from([0x44, 0x72, 0xff, 0x0a]));
    check('invalid UTF-8', notUtf8.path, readFileSync(notUtf8.path, 'utf8'));
    check('relative path', 'runs/r1/progress.md', null);
    expect(wrong).toEqual([]);
  });
});

describe('skill prose tells a waiting run to build Wait v2 with the helper', () => {
  const doc = `${import.meta.dir}/../../skills/axstack/references/wait-v2.md`;

  test('wait-v2.md names the build command exactly as --help documents it and fits the prose headroom', () => {
    expect(existsSync(doc)).toBe(true);
    const text = readFileSync(doc, 'utf8');
    const command = /`(wait-record\.js build [^`]+)`/.exec(text)?.[1];
    expect(command).toBe('wait-record.js build --input - --out <progress.md>');
    expect(run(['--help']).out).toContain('build --input FILE|- [--out <progress.md>]');
    expect(text).toMatch(/exit 2/);
    expect(text).not.toMatch(/```json|"schemaVersion"/);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(343);
  });
});
