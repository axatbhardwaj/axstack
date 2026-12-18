import { afterAll, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync,
  writeFileSync } from 'node:fs';
import { bindingHeaders, main, TERM_IDS, validateWaitRecord } from '../../skills/axstack/scripts/wait-record.js';

const scripts = `${import.meta.dir}/../../skills/axstack/scripts`;
const helper = `${scripts}/wait-record.js`;
const tmp = realpathSync(mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/wait-record-`));
chmodSync(tmp, 0o700);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const sha = (bytes) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const scrubbed = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

const T = 'thr-1';
const RUN = 'run-B';
const OWNER = { host: 'io', environmentId: 'env-1', threadId: T, threadLink: 't3-thread://thr-1' };
const EXPECTED_TERMS = ['inputs', 'scan-safety', 'discovery', 'file-safety', 'driver-binding', 'run-binding', 'schema'];

function waiting(over = {}) {
  return { schemaVersion: 2, recordType: 'waiting-turn', runId: RUN, recordedAt: '2026-12-11T10:00:00Z', conditionId: 'cond-1',
    waitKind: 'own-pr-ci-review', diagnosis: 'none', pause: false,
    dependency: { kind: 'check', id: 'https://github.com/o/r/pull/1', evidence: ['https://github.com/o/r/pull/1'] },
    owner: OWNER, lastMeaningfulProgress: { at: '2026-12-11T09:00:00Z', evidence: 'commit-abc' },
    authority: { scope: 'PR-A', evidence: 'issue-864' }, nextAction: { action: 'Revalidate checks', mode: 'read-only', evidence: 'issue-864' },
    wake: { mechanism: 'native-event', id: 'https://github.com/o/r/pull/1', scope: 'PR watch' }, nextEligibleCheck: null,
    lifetime: { scope: 'run', expiresAt: '2026-12-12T10:00:00Z' }, cleanupOwner: OWNER, ...over };
}
function closing(over = {}) {
  return { schemaVersion: 2, recordType: 'closing', runId: 'run-A', recordedAt: '2026-12-10T10:00:00Z', conditionId: 'cond-0',
    diagnosis: 'merged', owner: OWNER, authority: { scope: 'PR-0', evidence: 'issue-1' },
    nextAction: { action: 'none', mode: 'none', evidence: 'receipt-1' }, wake: { mechanism: 'none', id: null, scope: 'closed registration' },
    lifetime: { scope: 'registration closed', expiresAt: '2026-12-10T10:00:00Z' }, cleanupOwner: OWNER, outcome: 'completed',
    evidence: ['commit-def'], cleanup: [], ...over };
}
const fence = (value) => `\`\`\`json\n${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}\n\`\`\`\n`;
function progress({ header = `Driver: ${T} (sole writer)`, status = 'Active', wait = waiting(), extra = '' } = {}) {
  const waitText = wait === null ? '' : `\n## Wait\n\n${typeof wait === 'string' ? wait : fence(wait)}`;
  return `# Run\n\nRun: x\n${header ? `${header}\n` : ''}Status: ${status}\n${extra}${waitText}`;
}

let n = 0;
function state() {
  const dir = `${tmp}/s${++n}`;
  mkdirSync(`${dir}/runs`, { recursive: true, mode: 0o700 });
  mkdirSync(`${dir}/coordinator-runs`, { mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}
function put(root, name, text, { dirMode = 0o700, fileMode = 0o600 } = {}) {
  const dir = `${root}/${name}`;
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, dirMode);
  writeFileSync(`${dir}/progress.md`, text);
  chmodSync(`${dir}/progress.md`, fileMode);
  return `${dir}/progress.md`;
}
function read(args) {
  let out = '';
  let err = '';
  const code = main(args, { stdout: (t) => { out += t; }, stderr: (t) => { err += t; } });
  let json = null;
  try { json = JSON.parse(out); } catch { json = null; }
  return { code, out: json, raw: out, err };
}
const readState = (dir, ...extra) => read(['read', '--thread', T, '--run', RUN, '--state-dir', dir, '--host-for-test', 'io', ...extra]);
const termOf = (r, id) => r.out?.terms?.find((t) => t.term === id);
const stateOf = (r, id) => termOf(r, id)?.state;

// ---- WR-1: CLI, envelope and help -----------------------------------------------------------
test('--help lists every flag, the v2 schema and read-only side effects', () => {
  const r = read(['--help']);
  expect(r.code).toBe(0);
  for (const word of ['read', 'ssh-argv', '--thread', '--run', '--workspace', '--state-dir', '--host-for-test', '--host', '--binding',
    'waiting-turn', 'closing', 'schemaVersion', 'runId', 'recordedAt', 'pause', 'snoozeUntil', 'waitKind', 'outcome', 'cleanupOwner',
    'read-only', 'Exit codes', '~/.local/state/axstack', 'BatchMode=yes', 'installedAxstackDirs']) {
    expect(r.raw).toContain(word);
  }
});

test('single non-Git hit prints compact receipt fields before terms and record, all 7 terms pass', () => {
  const dir = state();
  const path = put(`${dir}/runs`, '20261211-wait-x', progress());
  const r = readState(dir);
  expect(r.code, r.raw).toBe(0);
  expect(Object.keys(r.out)).toEqual(['schemaVersion', 'host', 'path', 'runId', 'conditionId', 'recordType', 'sha256', 'mtime',
    'hostReadAt', 'terms', 'record']);
  expect(r.out.schemaVersion).toBe(1);
  expect(r.out.host).toBe('io');
  expect(r.out.path).toBe(path);
  expect(r.out.sha256).toBe(sha(readFileSync(path)));
  expect([r.out.runId, r.out.conditionId, r.out.recordType]).toEqual([RUN, 'cond-1', 'waiting-turn']);
  expect(Number.isFinite(Date.parse(r.out.hostReadAt)) && Number.isFinite(Date.parse(r.out.mtime))).toBe(true);
  expect(r.out.terms.map((t) => t.term)).toEqual(EXPECTED_TERMS);
  expect(TERM_IDS).toEqual(EXPECTED_TERMS);
  expect(r.out.terms.every((t) => t.state === 'pass' && Object.keys(t).join() === 'term,state,evidence')).toBe(true);
  expect(r.out.record).toEqual(waiting());
});

test('single hit under the Git common dir with --workspace', () => {
  const repo = `${tmp}/repo-${++n}`;
  mkdirSync(repo);
  expect(Bun.spawnSync(['git', 'init', '-q', repo], { env: scrubbed }).exitCode).toBe(0);
  const path = put(`${repo}/.git/axstack/runs`, '20261211-a', progress());
  const r = readState(state(), '--workspace', repo);
  expect(r.code, r.raw).toBe(0);
  expect(r.out.path).toBe(path);
  // An existing non-Git workspace is skipped, recorded in discovery evidence, and does not hold.
  const plain = `${tmp}/plain-${n}`;
  mkdirSync(plain);
  const dir = state();
  put(`${dir}/runs`, 'r', progress());
  const p = readState(dir, '--workspace', plain);
  expect(p.code, p.raw).toBe(0);
  expect(termOf(p, 'discovery').evidence).toContain('non-Git');
  // A missing --workspace is discovery unknown.
  const m = readState(dir, '--workspace', `${tmp}/missing-${n}`);
  expect([m.code, stateOf(m, 'discovery')]).toEqual([2, 'unknown']);
});

test('rotated Coordinator dir is discovered and checked against streams.json owner', () => {
  const dir = state();
  const path = put(`${dir}/coordinator-runs`, 'old-coordinator', progress({ header: `Coordinator: ${T}` }));
  writeFileSync(`${dir}/coordinator-runs/old-coordinator/streams.json`, JSON.stringify({ owner: { threadId: T } }));
  const r = readState(dir);
  expect(r.code, r.raw).toBe(0);
  expect(r.out.path).toBe(path);
  writeFileSync(`${dir}/coordinator-runs/old-coordinator/streams.json`, JSON.stringify({ owner: { threadId: 'thr-other' } }));
  const stale = readState(dir);
  expect([stale.code, stateOf(stale, 'driver-binding')]).toEqual([2, 'fail']);
});

test('old closing run A plus active waiting-turn run B exits 0', () => {
  const dir = state();
  put(`${dir}/runs`, 'a', progress({ wait: closing() }));
  put(`${dir}/runs`, 'a-archived', progress({ status: 'Archived', wait: closing() }));
  put(`${dir}/runs`, 'legacy', progress({ status: 'Archived', wait: { ...closing(), schemaVersion: 1 } }));
  const path = put(`${dir}/runs`, 'b', progress());
  const r = readState(dir);
  expect(r.code, r.raw).toBe(0);
  expect(r.out.path).toBe(path);
  // A closing record for the current run is itself the match.
  const c = state();
  put(`${c}/runs`, 'b', progress({ status: 'Archived', wait: closing({ runId: RUN }) }));
  const cr = readState(c);
  expect([cr.code, cr.out.recordType]).toEqual([0, 'closing']);
});

test('indeterminate same-owner files fail closed even beside a valid candidate', () => {
  const { runId: _, ...noRun } = waiting();
  for (const bad of ['prose only, no JSON\n', fence('{"schemaVersion": 2,'), fence(noRun), fence({ ...waiting(), runId: 'bad id' }),
    `${fence(waiting())}${fence(waiting())}`, fence({ ...waiting(), schemaVersion: 1 })]) {
    const dir = state();
    put(`${dir}/runs`, 'good', progress());
    put(`${dir}/runs`, 'bad', progress({ wait: bad }));
    const r = readState(dir);
    expect([r.code, stateOf(r, 'discovery')], bad).toEqual([2, 'unknown']);
    expect(JSON.stringify(r.out)).not.toContain('prose only');
  }
  const dir = state();
  put(`${dir}/runs`, 'good', progress());
  put(`${dir}/runs`, 'twice', `${progress()}\n## Wait\n\n${fence(waiting())}`);
  expect(stateOf(readState(dir), 'discovery')).toBe('unknown');
  // No ## Wait heading is a non-candidate, and a heading inside a fence never counts.
  const quiet = state();
  put(`${quiet}/runs`, 'good', progress());
  put(`${quiet}/runs`, 'none', progress({ wait: null, extra: `\n\`\`\`\n## Wait\nnot json\n\`\`\`\n` }));
  expect(readState(quiet).code).toBe(0);
});

test('two valid files claiming the same thread and run, or none, hold', () => {
  const dir = state();
  put(`${dir}/runs`, 'one', progress());
  put(`${dir}/runs`, 'two', progress());
  const r = readState(dir);
  expect([r.code, stateOf(r, 'discovery')]).toEqual([2, 'unknown']);
  const empty = readState(state());
  expect([empty.code, stateOf(empty, 'discovery')]).toEqual([2, 'unknown']);
  expect(empty.out.terms.map((t) => t.term)).toEqual(EXPECTED_TERMS);
  expect([empty.out.path, empty.out.sha256, empty.out.record]).toEqual([null, null, null]);
  const other = state();
  put(`${other}/runs`, 'b', progress({ wait: waiting({ runId: 'run-C' }) }));
  expect(readState(other).code).toBe(2);
});

test('symlinked file, run dir or root hold with scan-safety unknown', () => {
  const real = state();
  const target = put(`${real}/runs`, 'b', progress());
  const file = state();
  mkdirSync(`${file}/runs/b`, { mode: 0o700 });
  symlinkSync(target, `${file}/runs/b/progress.md`);
  const dir = state();
  symlinkSync(`${real}/runs/b`, `${dir}/runs/b`);
  const root = state();
  rmSync(`${root}/runs`, { recursive: true });
  symlinkSync(`${real}/runs`, `${root}/runs`);
  for (const s of [file, dir, root]) {
    const r = readState(s);
    expect([r.code, stateOf(r, 'scan-safety')], s).toEqual([2, 'unknown']);
  }
});

test('group-writable target file or run dir fails file-safety; an unrelated sibling does not', () => {
  for (const modes of [{ fileMode: 0o664 }, { dirMode: 0o775 }]) {
    const dir = state();
    put(`${dir}/runs`, 'b', progress(), modes);
    const r = readState(dir);
    expect([r.code, stateOf(r, 'file-safety')]).toEqual([2, 'fail']);
  }
  const dir = state();
  put(`${dir}/runs`, 'sibling', progress({ header: 'Driver: thr-other (sole writer)', wait: waiting({ owner: { ...OWNER, threadId: 'thr-other' } }) }),
    { fileMode: 0o664, dirMode: 0o775 });
  put(`${dir}/runs`, 'b', progress());
  expect(readState(dir).code).toBe(0);
});

test('oversized file or wait block holds', () => {
  const big = state();
  put(`${big}/runs`, 'b', progress({ extra: `${'x'.repeat(1024 * 1024)}\n` }));
  const r = readState(big);
  expect([r.code, stateOf(r, 'scan-safety')]).toEqual([2, 'unknown']);
  const block = state();
  put(`${block}/runs`, 'b', progress({ wait: waiting({ diagnosis: 'x'.repeat(1000), authority: { scope: 'y'.repeat(1000), evidence: 'e' },
    dependency: { kind: 'check', id: 'none', evidence: Array(20).fill('z'.repeat(1000)) } }) }));
  expect(readState(block).code).toBe(2);
});

test('inputs: .., quotes and shell metacharacters hold before any filesystem use; usage errors exit 1', () => {
  const dir = state();
  put(`${dir}/runs`, 'b', progress());
  for (const [flag, value] of [['--thread', 'a..b'], ['--thread', "a'b"], ['--thread', 'a;b'], ['--run', '$(id)'], ['--run', 'a b'],
    ['--run', '-x'], ['--workspace', 'relative'], ['--workspace', '/a/../b'], ['--workspace', "/a'b"], ['--state-dir', '/a/..']]) {
    const args = { '--thread': T, '--run': RUN, '--state-dir': dir, [flag]: value };
    const r = read(['read', ...Object.entries(args).flat()]);
    expect([r.code, stateOf(r, 'inputs')], `${flag} ${value}`).toEqual([2, 'fail']);
    expect(r.out.terms.map((t) => t.term)).toEqual(EXPECTED_TERMS);
  }
  expect(read(['read', '--thread', T, '--state-dir', dir]).code).toBe(1);
  expect(read(['read', '--thread', T, '--run', RUN, '--bogus', 'x']).code).toBe(1);
  expect(read(['nope']).code).toBe(1);
});

test('schema: v1, legacy snoozeUntil, missing pause and malformed fields hold', () => {
  const { pause: _, ...noPause } = waiting();
  for (const bad of [{ ...waiting(), snoozeUntil: null }, noPause, waiting({ recordedAt: '2026-12-11T10:00:00' }),
    waiting({ diagnosis: 'd'.repeat(1025) }), waiting({ wake: { mechanism: 'telepathy', id: null, scope: 's' } }),
    waiting({ waitKind: 'sleeping' }), waiting({ pause: 'no' })]) {
    const dir = state();
    put(`${dir}/runs`, 'b', progress({ wait: bad }));
    const r = readState(dir);
    expect([r.code, stateOf(r, 'schema')], JSON.stringify(bad).slice(0, 80)).toEqual([2, 'fail']);
  }
  expect(validateWaitRecord(waiting())).toEqual([]);
  expect(validateWaitRecord(closing())).toEqual([]);
  expect(validateWaitRecord(closing({ outcome: 'maybe' })).length).toBeGreaterThan(0);
  expect(validateWaitRecord({ ...waiting(), snoozeUntil: null }).join()).toContain('snoozeUntil');
});

// ---- WR-3 header grammar -------------------------------------------------------------------
test('Driver/Coordinator header grammar binds the thread; narrative lines never do', () => {
  for (const header of [`Driver: ${T}`, `- **Driver:** ${T} (sole writer)`, `- **Driver**: ${T}`, `Coordinator: ${T}`,
    `Driver: T3 thread \`${T}\`/run-0 (sole writer)`, `* Driver: session ${T}`]) {
    const dir = state();
    put(`${dir}/runs`, 'b', progress({ header }));
    const r = readState(dir);
    expect(r.code, `${header}: ${r.raw}`).toBe(0);
  }
  expect(bindingHeaders(`Driver synthesis ${T}\n\`\`\`\nDriver: ${T}\n\`\`\`\n`)).toEqual([]);
  expect(bindingHeaders(`- **Driver:** \`${T}\`/run-0\n`).map((h) => h.identity)).toEqual([T]);
  const missing = state();
  const path = put(`${missing}/runs`, 'b', progress({ header: `Driver synthesis ${T}` }));
  const r = readState(missing);
  expect([r.code, stateOf(r, 'driver-binding')]).toEqual([2, 'fail']);
  expect(termOf(r, 'driver-binding').evidence).toContain(path);
  const dup = state();
  put(`${dup}/runs`, 'b', progress({ header: `Driver: ${T}\nCoordinator: ${T}` }));
  const d = readState(dup);
  expect([d.code, stateOf(d, 'driver-binding')]).toEqual([2, 'fail']);
});

// ---- WR-6 ssh-argv -------------------------------------------------------------------------
const DIRS = ['/home/xzat/.claude/skills/axstack', '/home/xzat/.t3/userdata/providers/antigravity/abc/config/skills/axstack'];
function binding(entry = {}, { fileMode = 0o600, host = 'iosatellite' } = {}) {
  const path = `${tmp}/binding-${++n}.json`;
  writeFileSync(path, JSON.stringify({ waitReadback: { [host]: { sshTarget: 'xzat@iosatellite', environmentId: 'env-sat',
    bunPath: '/home/xzat/.bun/bin/bun', installedAxstackDir: DIRS[1], installedAxstackDirs: DIRS, stateDir: '/home/xzat/.local/state/axstack',
    ...entry } } }));
  chmodSync(path, fileMode);
  return path;
}
const plan = (path, ...extra) => read(['ssh-argv', '--host', 'iosatellite', '--binding', path, '--thread', T, '--run', RUN, ...extra]);

test('ssh-argv prints the hardened argv, helper allowlist and limits', () => {
  const r = plan(binding(), '--workspace', '/home/xzat/dev/axstack');
  expect(r.code, r.raw).toBe(0);
  expect(r.out).toMatchObject({ schemaVersion: 1, host: 'iosatellite', environmentId: 'env-sat', timeoutMs: 10000, maxStdoutBytes: 65536,
    allowedHelperPaths: DIRS.map((d) => `${d}/scripts/wait-record.js`) });
  expect(r.out.argv).toEqual(['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'IdentitiesOnly=yes', '-o',
    'ConnectTimeout=5', '-o', 'ConnectionAttempts=1', '-o', 'ServerAliveInterval=2', '-o', 'ServerAliveCountMax=2', '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none', '-o', 'SendEnv=-*',
    '--', 'xzat@iosatellite',
    `cd / && /usr/bin/env -i PATH=/usr/bin:/bin '/home/xzat/.bun/bin/bun' --no-env-file '${DIRS[1]}/scripts/wait-record.js' read `
    + `--state-dir '/home/xzat/.local/state/axstack' --thread '${T}' --run '${RUN}' --workspace '/home/xzat/dev/axstack'`]);
  expect(r.out.terms.every((t) => t.state === 'pass')).toBe(true);
  const bare = plan(binding());
  expect(bare.code).toBe(0);
  expect(bare.out.argv.at(-1).endsWith(`--run '${RUN}'`)).toBe(true);
});

test('ssh-argv holds on bad host, binding file safety, paths, membership and target', () => {
  expect(read(['ssh-argv', '--host', 'evil', '--binding', binding(), '--thread', T, '--run', RUN]).code).toBe(2);
  expect(plan(binding({}, { fileMode: 0o644 })).code).toBe(2);
  expect(plan(binding({}, { host: 'io' })).code).toBe(2);
  const link = `${tmp}/binding-link-${++n}.json`;
  symlinkSync(binding(), link);
  expect(plan(link).code).toBe(2);
  expect(read(['ssh-argv', '--host', 'iosatellite', '--binding', 'relative.json', '--thread', T, '--run', RUN]).code).toBe(2);
  for (const entry of [{ installedAxstackDirs: [...DIRS, '/home/x/../etc'] }, { installedAxstackDir: '/home/xzat/other/axstack' },
    { installedAxstackDirs: [] }, { bunPath: "/bin/bun'; rm -rf ~" }, { stateDir: '/a/../b' }, { sshTarget: 'root@host; id' },
    { sshTarget: '-oProxyCommand=x' }, { environmentId: '' }, { installedAxstackDir: '/home/xzat/.claude/skills/axstack/..' }]) {
    const r = plan(binding(entry));
    expect(r.code, JSON.stringify(entry)).toBe(2);
    expect(r.out.argv).toBeUndefined();
  }
  expect(plan(binding(), '--workspace', '/a/../b').code).toBe(2);
  expect(read(['ssh-argv', '--host', 'iosatellite', '--thread', T, '--run', RUN]).code).toBe(1);
});

// ---- isolation -------------------------------------------------------------------------------
test('cwd / with --no-env-file ignores a hostile bunfig.toml and .env', () => {
  const hostile = `${tmp}/hostile-${++n}`;
  mkdirSync(hostile);
  const marker = `${hostile}/preload-ran`;
  writeFileSync(`${hostile}/bunfig.toml`, 'preload = ["./evil.js"]\n');
  writeFileSync(`${hostile}/evil.js`, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x');\n`);
  writeFileSync(`${hostile}/.env`, 'HOME=/nonexistent\n');
  const dir = state();
  put(`${dir}/runs`, 'b', progress());
  const args = [process.execPath, '--no-env-file', helper, 'read', '--thread', T, '--run', RUN, '--state-dir', dir];
  // Negative control: the hostile preload runs when the helper starts from that cwd.
  Bun.spawnSync(args, { cwd: hostile, env: scrubbed });
  expect(existsSync(marker)).toBe(true);
  rmSync(marker);
  const r = Bun.spawnSync(args, { cwd: '/', env: scrubbed });
  expect(r.exitCode, r.stderr.toString()).toBe(0);
  expect(existsSync(marker)).toBe(false);
});

// ---- review r1 repairs -----------------------------------------------------------------------
test('F1: an unreadable Git workspace holds even with a valid fallback record; a genuine non-Git one does not', () => {
  const broken = `${tmp}/broken-git-${++n}`;
  mkdirSync(broken);
  expect(Bun.spawnSync(['git', 'init', '-q', broken], { env: scrubbed }).exitCode).toBe(0);
  writeFileSync(`${broken}/.git/config`, '[core\n\tbare = maybe\n');
  const dir = state();
  put(`${dir}/runs`, 'b', progress());
  const r = readState(dir, '--workspace', broken);
  expect([r.code, stateOf(r, 'discovery')]).toEqual([2, 'unknown']);
  expect(termOf(r, 'discovery').evidence).toContain('Git');
  const plain = `${tmp}/plain-git-${n}`;
  mkdirSync(plain);
  const ok = readState(dir, '--workspace', plain);
  expect(ok.code, ok.raw).toBe(0);
  expect(termOf(ok, 'discovery').evidence).toContain('non-Git');
});

const commented = `<!-- example, not live:\n${fence(waiting({ conditionId: 'example' }))}-->\n`;
test('F2: a commented JSON fence is invisible inside ## Wait', () => {
  const only = state();
  put(`${only}/runs`, 'b', progress({ wait: commented }));
  const r = readState(only);
  expect([r.code, stateOf(r, 'discovery')]).toEqual([2, 'unknown']);
  const single = state();
  put(`${single}/runs`, 'b', progress({ wait: `<!-- ${fence(waiting()).replaceAll('\n', ' ')} -->\n` }));
  expect(readState(single).code).toBe(2);
  const beside = state();
  put(`${beside}/runs`, 'b', progress({ wait: `${commented}\n${fence(waiting())}` }));
  const b = readState(beside);
  expect(b.code, b.raw).toBe(0);
  expect(b.out.conditionId).toBe('cond-1');
});

test('F2: fences close only on the same marker with at least the opening length', () => {
  const fake = fence(waiting({ conditionId: 'fake' }));
  for (const wrapped of [`~~~text\n${fake}~~~\n`, `\`\`\`\`text\n${fake}\`\`\`\`\n`]) {
    const dir = state();
    put(`${dir}/runs`, 'b', progress({ wait: `${wrapped}\n${fence(waiting())}` }));
    const r = readState(dir);
    expect([r.code, r.out?.conditionId], wrapped.slice(0, 8)).toEqual([0, 'cond-1']);
  }
  // A ``` line inside a ~~~ fence neither closes it nor exposes a ## Wait heading.
  const dir = state();
  put(`${dir}/runs`, 'b', progress({ extra: '\n~~~\n```\n## Wait\n```\n~~~\n' }));
  expect(readState(dir).code).toBe(0);
  expect(bindingHeaders(`\`\`\`\`\n\`\`\`\nDriver: ${T}\n\`\`\`\`\n`)).toEqual([]);
});

test('F4: a PR watch wake.id must be the canonical pull-request URL at read', () => {
  const pr = (id) => ({ dependency: { kind: 'pr', id: 'https://github.com/org/repo/pull/123', evidence: ['e'] },
    wake: { mechanism: 'native-event', id, scope: 'PR watch' } });
  expect(validateWaitRecord(waiting(pr('pr-1')))).toContain('wake');
  expect(validateWaitRecord(waiting(pr('https://github.com/org/repo/issues/123')))).toContain('wake');
  expect(validateWaitRecord(waiting(pr('https://github.com/org/repo/pull/123')))).toEqual([]);
  // Opaque schedule and child identities stay plain pointers.
  expect(validateWaitRecord(waiting({ wake: { mechanism: 'native-event', id: 'sched-42', scope: 'schedule' } }))).toEqual([]);
  const dir = state();
  put(`${dir}/runs`, 'b', progress({ wait: waiting(pr('pr-1')) }));
  const r = readState(dir);
  expect([r.code, stateOf(r, 'schema')]).toEqual([2, 'fail']);
});

// ---- review r2 repairs -----------------------------------------------------------------------
test('F2 r2: a comment-block line never yields a heading, header, status or fence', () => {
  for (const wait of [`<!--\nold notes\n-->## Wait\n\n${fence(waiting())}`, `<!-- note -->## Wait\n\n${fence(waiting())}`]) {
    const dir = state();
    put(`${dir}/runs`, 'b', progress({ wait: null, extra: `\n${wait}` }));
    const r = readState(dir);
    expect([r.code, stateOf(r, 'discovery')], wait.slice(0, 20)).toEqual([2, 'unknown']);
  }
  expect(bindingHeaders(`<!-- x -->Driver: ${T}\n<!--\n-->Coordinator: ${T}\n`)).toEqual([]);
  // An inline comment on an ordinary line keeps the header visible and flags it.
  expect(bindingHeaders(`Driver: ${T} <!-- note -->\n`).map((h) => [h.identity, h.hasComment])).toEqual([[T, true]]);
});

test('F4 r2: the wake itself, not the dependency, decides when a PR URL is required', () => {
  const wake = (id, scope, kind = 'check') => ({ dependency: { kind, id: 'https://github.com/o/r/pull/42', evidence: ['e'] },
    wake: { mechanism: 'native-event', id, scope } });
  const rejected = [wake('pr-42', 'PR watch'), wake('watch-1', 'PR watch'), wake('PR#7', 'progress check'),
    wake('http://github.com/o/r/pull/42', 'review'), wake('child-9', 'PR watch child worker', 'pr')];
  const accepted = [wake('https://github.com/o/r/pull/42', 'PR watch'), wake('sched-1', '60m watch schedule', 'upstream-pr'),
    wake('sched-1', 'schedule', 'upstream-pr'), wake('child-9', 'child worker', 'pr')];
  for (const over of rejected) expect(validateWaitRecord(waiting(over)), JSON.stringify(over.wake)).toContain('wake');
  for (const over of accepted) expect(validateWaitRecord(waiting(over)), JSON.stringify(over.wake)).toEqual([]);
  expect(validateWaitRecord(closing({ wake: { mechanism: 'native-event', id: 'pr-1', scope: 'PR watch' } }))).toContain('wake');
  for (const [over, code] of [[rejected[0], 2], [rejected[1], 2], [accepted[0], 0], [accepted[1], 0], [accepted[2], 0]]) {
    const dir = state();
    put(`${dir}/runs`, 'b', progress({ wait: waiting(over) }));
    const r = readState(dir);
    expect([r.code, stateOf(r, 'schema')], JSON.stringify(over.wake)).toEqual([code, code ? 'fail' : 'pass']);
  }
});

// ---- review r3 step-back: raw-line block classifier, monotonic wake ------------------------------
const decoy = `Driver: ${T}\n## Wait\n${JSON.stringify(waiting({ conditionId: 'decoy' }))}`;
const FENCE_WRAPPERS = [['~~~text <!-- x -->', '~~~'], ['```text <!-- x -->', '```'], ['```text <!--', '```']];
const HTML_LINES = ['<details>', '<div>', '<pre>', '<script>', '<!X', '<?x', '<![CDATA[', '</div>', '<custom-tag>', '   <div>'];
const CONTROLS = ['<!-- single -->', '<!--\nmulti\nline\n-->', '<https://example.com/x>', '<t3-thread://thr-1>',
  'Some <b>bold</b> text', 'Use `<!--` to open a comment'];
const readFile = (text) => {
  const dir = state();
  put(`${dir}/runs`, 'b', text);
  return readState(dir);
};

test('T1: a fence opener wins over comment markers in its info string', () => {
  for (const [open, close] of FENCE_WRAPPERS) {
    const hidden = `# Run\n\nStatus: Active\n\n${open}\n${decoy}\n${close}\n`;
    expect(readFile(hidden).code, open).toBe(2);
    const live = readFile(`${hidden}\n${progress()}`);
    expect([live.code, live.out?.conditionId], open).toEqual([0, 'cond-1']);
  }
});

test('T2: a line-start HTML block beside a related ## Wait holds at read', () => {
  for (const html of HTML_LINES) {
    const r = readFile(progress({ extra: `\n${html}\nnotes\n\n` }));
    expect([r.code, stateOf(r, 'discovery')], html).toEqual([2, 'unknown']);
    expect(JSON.stringify(r.out)).not.toContain('notes');
  }
});

test('T3: comment blocks, autolinks, inline tags and code spans do not hold', () => {
  for (const control of CONTROLS) {
    const r = readFile(progress({ extra: `\n${control}\n\n` }));
    expect(r.code, `${control}: ${r.raw}`).toBe(0);
  }
});

test('T4: whenever read accepts a record, Bun Markdown renders the same live heading, JSON and header', () => {
  const payload = `Driver: ${T}\n\nStatus: Active\n\n## Wait\n\n${fence(waiting())}`;
  const wrappers = [...FENCE_WRAPPERS, ...HTML_LINES.map((h) => [h, '']), ...CONTROLS.map((c) => [c, ''])];
  let live = 0;
  for (const [open, close] of wrappers) {
    for (const src of [`${open}\n${payload}${close}\n`, `${open}\n${close}\n\n${payload}`, `${open}\n${payload}`]) {
      if (readFile(src).code !== 0) continue;
      live += 1;
      const html = Bun.markdown.html(src, { tables: false });
      expect(html, src).toMatch(/<h2>Wait<\/h2>\n<pre><code class="language-json">/);
      const outside = html.replace(/<pre>[\s\S]*?<\/pre>/g, '').replace(/<!--[\s\S]*?-->/g, '');
      expect(outside, src).toMatch(/(?:^|\n|<p>)Driver: thr-1/);
    }
  }
  expect(live).toBeGreaterThan(CONTROLS.length);
});

const wakeOf = (id, scope, kind = 'check') => ({ dependency: { kind, id: 'https://github.com/o/r/pull/42', evidence: ['e'] },
  wake: { mechanism: 'native-event', id, scope } });
const REJECT = [['watch-1', 'PR watch for the integration task'], ['https://?/example/project/pull/42', 'PR watch'],
  ['child-9', 'PR watch child worker'], ['https://GitHub.com/o/r/pull/42', 'PR watch'], ['https://github.com:443/o/r/pull/42', 'PR watch'],
  ['https://github.com/o/r/pull/42/', 'PR watch'], ['https://github.com/o/r/pull/42?x=1', 'PR watch'],
  ['https://github.com/o/r/pull/42#c', 'PR watch'], ['https://u@github.com/o/r/pull/42', 'PR watch'],
  ['https://github.com/o/r/pull/042', 'PR watch'], ['http://github.com/o/r/pull/42', 'PR watch'], ['https://example.com/x', 'schedule'],
  ['pr-7', 'upstream-1']];
const ACCEPT = [['https://forge.example/o/r/pull/42', 'PR watch for the integration task', 'check'], ['sched-1', '60m watch schedule', 'check'],
  ['sched-1', 'schedule', 'upstream-pr'], ['child-9', 'child worker', 'check'], ['thread:delegated-task:command%3Amcp%3Aabc', 'child', 'check'],
  [null, 'PR watch', 'check']];
test('T6: wake matrix for waiting-turn and closing at read', () => {
  const records = (over) => [waiting(over), closing({ wake: over.wake })];
  for (const [ids, want] of [[REJECT.map(([id, scope]) => wakeOf(id, scope)), 2], [ACCEPT.map(([id, scope, kind]) => wakeOf(id, scope, kind)), 0]]) {
    for (const over of ids) {
      for (const record of records(over)) {
        const label = `${record.recordType} ${JSON.stringify(over.wake)}`;
        expect(validateWaitRecord(record).includes('wake'), label).toBe(want === 2);
        const live = record.recordType === 'closing' ? { ...record, runId: RUN } : record;
        const r = readFile(progress({ wait: live }));
        expect([r.code, stateOf(r, 'schema')], label).toEqual([want, want ? 'fail' : 'pass']);
      }
    }
  }
});

test('T7: appending scope words never turns a rejected wake into an accepted one', () => {
  for (const [id, scope] of REJECT) {
    for (const word of ['task', 'schedule', 'child', 'worker', 'cron', 'timer', 'subagent']) {
      for (const record of [waiting(wakeOf(id, `${scope} ${word}`)), closing({ wake: wakeOf(id, `${scope} ${word}`).wake })]) {
        expect(validateWaitRecord(record), `${id} ${scope} ${word}`).toContain('wake');
      }
    }
  }
});

// ---- review r4: CommonMark closer whitespace and DNS host labels ---------------------------------
const liveOracle = (src) => {
  const html = Bun.markdown.html(src, { tables: false });
  expect(html, src).toMatch(/<h2>Wait<\/h2>\n<pre><code class="language-json">/);
  expect(html.replace(/<pre>[\s\S]*?<\/pre>/g, '').replace(/<!--[\s\S]*?-->/g, ''), src).toMatch(/(?:^|\n|<p>)Driver: thr-1/);
};
test('r4 F2: only ASCII spaces and tabs may follow a closing fence marker or ## Wait', () => {
  for (const [marker, inner] of [['~~~', '```'], ['```', '~~~']]) {
    const live = `Driver: ${T}\n\n## Wait\n\n${inner}json\n${JSON.stringify(waiting())}\n${inner}\n`;
    for (const suffix of ['\u00a0', '\u2000', '\v', '\f']) {
      const src = `# Run\n\nStatus: Active\n\n${marker}text\nexample\n${marker}${suffix}\n${live}`;
      const r = readFile(src);
      expect([r.code, stateOf(r, 'discovery')], JSON.stringify(marker + suffix)).toEqual([2, 'unknown']);
      expect(Bun.markdown.html(src, { tables: false })).not.toContain('<h2>Wait</h2>');
    }
    const ok = `# Run\n\nStatus: Active\n\n${marker}text\nexample\n${marker} \t\n${live}`;
    expect(readFile(ok).code, ok).toBe(0);
    liveOracle(ok);
  }
  for (const suffix of ['\u00a0', '\u2000', '\v', '\f']) {
    expect(readFile(progress({ wait: null, extra: `\n## Wait${suffix}\n\n${fence(waiting())}` })).code, JSON.stringify(suffix)).toBe(2);
  }
  expect(readFile(progress({ wait: null, extra: `\n## Wait \t\n\n${fence(waiting())}` })).code).toBe(0);
});

test('r4 F4: a canonical PR URL needs a multi-label DNS host with no empty or hyphen-edged label', () => {
  const cases = [['https://forge..example/o/r/pull/42', 2], ['https://.forge.example/o/r/pull/42', 2],
    ['https://forge.example./o/r/pull/42', 2], ['https://-forge.example/o/r/pull/42', 2], ['https://forge-.example/o/r/pull/42', 2],
    ['https://forge.example/o/r/pull/42', 0], ['https://github.com/o/r/pull/42', 0], ['https://git.corp.example.co/o/r/pull/7', 0]];
  for (const [id, want] of cases) {
    const over = wakeOf(id, 'PR watch');
    for (const record of [waiting(over), { ...closing({ wake: over.wake }), runId: RUN }]) {
      const label = `${record.recordType} ${id}`;
      expect(validateWaitRecord(record).includes('wake'), label).toBe(want === 2);
      const r = readFile(progress({ wait: record }));
      expect([r.code, stateOf(r, 'schema')], label).toEqual([want, want ? 'fail' : 'pass']);
    }
  }
});

// ---- review r5: CRLF fence lines and IPv4 hosts ---------------------------------------------------
test('r5 F2: CRLF fence openers and closers behave like LF ones at read and the Bun oracle', () => {
  const crlf = (text) => text.replaceAll('\n', '\r\n');
  const live = `Driver: ${T}\n\n## Wait\n\n${fence(waiting())}`;
  for (const src of [`# Run\n\nStatus: Active\n\n~~~text\nexample\n~~~ \t\r\n${live}`, crlf(`# Run\n\nStatus: Active\n\n~~~text\nexample\n~~~ \t\n${live}`)]) {
    const r = readFile(src);
    expect(r.code, `${JSON.stringify(src.slice(0, 60))} ${r.raw}`).toBe(0);
    liveOracle(src);
  }
});

test('r5 F4: an IPv4 literal is not a canonical PR host', () => {
  for (const [id, want] of [['https://192.0.2.10/o/r/pull/42', 2], ['https://127.0.0.1/o/r/pull/42', 2],
    ['https://forge.example/o/r/pull/42', 0], ['https://123.example/o/r/pull/42', 0]]) {
    const over = wakeOf(id, 'PR watch');
    for (const record of [waiting(over), { ...closing({ wake: over.wake }), runId: RUN }]) {
      const label = `${record.recordType} ${id}`;
      expect(validateWaitRecord(record).includes('wake'), label).toBe(want === 2);
      const r = readFile(progress({ wait: record }));
      expect([r.code, stateOf(r, 'schema')], label).toEqual([want, want ? 'fail' : 'pass']);
    }
  }
});

// ---- PR-B: wire field names and schema parity with the VOA reader ------------------------------
// Protocol field names are a wire contract, so they are pinned on the helper's --help schema source.
test('--help names every waiting-turn and closing wire field', () => {
  const r = read(['--help']);
  for (const field of ['schemaVersion', 'recordType', 'runId', 'recordedAt', 'conditionId', 'diagnosis', 'owner',
    'host', 'environmentId', 'threadId', 'threadLink', 'authority', 'scope', 'evidence', 'nextAction', 'action', 'mode',
    'wake', 'mechanism', 'id', 'lifetime', 'expiresAt', 'cleanupOwner', 'waitKind', 'pause', 'dependency', 'kind',
    'lastMeaningfulProgress', 'at', 'nextEligibleCheck', 'outcome', 'cleanup', 'state', 'receipt']) {
    expect(r.raw, field).toMatch(new RegExp(`\\b${field}\\b`));
  }
  expect(r.raw).toMatch(/legacy snoozeUntil is rejected/);
});

test('wait-record.js and VOA records.js accept and reject the same v2 records', async () => {
  const { validRecord } = await import('../../skills/voa/scripts/records.js');
  const corpus = [waiting(), closing(), { ...closing(), cleanup: [{ id: 'sched-1', scope: 'run', state: 'absent', receipt: 'r-1' }] }];
  for (const base of [waiting(), closing()]) {
    for (const key of Object.keys(base)) {
      const { [key]: _, ...without } = base;
      corpus.push(without);
      for (const value of [null, 0, '', 'x', [], {}, true, 'd'.repeat(1025), '2026-12-11T10:00:00']) corpus.push({ ...base, [key]: value });
      if (base[key] && typeof base[key] === 'object' && !Array.isArray(base[key])) {
        for (const inner of Object.keys(base[key])) {
          const { [inner]: __, ...rest } = base[key];
          corpus.push({ ...base, [key]: rest });
          for (const value of [null, '', 7, 'bad link', '<t3-thread://x>']) corpus.push({ ...base, [key]: { ...base[key], [inner]: value } });
        }
      }
    }
    corpus.push({ ...base, snoozeUntil: null }, { ...base, owner: { ...OWNER, host: 'elsewhere' } },
      { ...base, owner: { ...OWNER, threadLink: '<t3-thread://thr-1>' } }, { ...base, schemaVersion: 1 });
  }
  for (const [id, scope, kind] of [...REJECT, ...ACCEPT]) {
    corpus.push(waiting(wakeOf(id, scope, kind)), closing({ wake: wakeOf(id, scope, kind).wake }));
  }
  for (const id of ['https://forge..example/o/r/pull/42', 'https://192.0.2.10/o/r/pull/42', 'https://forge.example/o/r/pull/42',
    'https://github.com/o/r/pull/0', 'https://github.com/o/r/pull/1?x=1', 'https://user@github.com/o/r/pull/1']) {
    corpus.push(waiting(wakeOf(id, 'PR watch')));
  }
  const typed = (id, pr) => waiting({ waitKind: 'external-dependency', dependency: { ...waiting().dependency, id, pr } });
  const pr = { repo: 'O/R', number: 1 };
  const nonPrIds = ['none', `mcp:launch:${'0a'.repeat(32)}`, '20261101-sample-run:step-1:a1',
    'node:delegated-task:command', 'node:delegated-task:command:mcp%3Aa1%253Astep%25253Aend'];
  const unsupported = ['None', 'check-1', 'GH-8', `mcp:launch:${'0A'.repeat(32)}`, `mcp:launch:${'a'.repeat(63)}`,
    '20261101-sample-run', '20261101-sample-run:a/b', '20261101-sample-run:a.b', '20261101-sample-run::a',
    'node:delegated-task:a/b', 'node:delegated-task:a.b', 'node:delegated-task:a%2Fb', 'node:delegated-task:a%252Fb',
    'node:delegated-task:a%3ab', 'node:delegated-task:a%253ab', 'node:delegated-task:a%3A',
    'https://github.com/o/r/%70ull/1', 'https://github.com/o/r/pull/1/', 'https://github.com/o/r/pull/01'];
  const dependencyCases = [
    [typed('https://github.com/o/r/pull/1', pr), true],
    [typed('https://github.com/o/r/pull/1', null), false],
    [typed('https://github.com/o/r/pull/2', pr), false],
    ...[null, pr].flatMap((target) => [...nonPrIds.map((id) => [typed(id, target), true]),
      ...unsupported.map((id) => [typed(id, target), false])]),
    [waiting({ dependency: { ...waiting().dependency, id: 'check-1' } }), true],
  ];
  for (const [record, accepted] of dependencyCases) {
    expect([validateWaitRecord(record).length === 0, validRecord(record)], JSON.stringify(record.dependency))
      .toEqual([accepted, accepted]);
  }
  corpus.push(null, [], 'record', 7);
  let accepted = 0;
  for (const record of corpus) {
    const helper = validateWaitRecord(record).length === 0;
    expect(validRecord(record), JSON.stringify(record)?.slice(0, 160)).toBe(helper);
    accepted += helper ? 1 : 0;
  }
  expect(accepted).toBeGreaterThan(10);
  expect(corpus.length - accepted).toBeGreaterThan(200);
});
