import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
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
