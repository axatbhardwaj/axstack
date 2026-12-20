import { expect, test } from 'bun:test';
import {
  appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync,
  writeFileSync,
} from 'node:fs';
import { makeTempRoot } from '../installer/helpers.js';
import { derivePlacement } from
  '../../skills/axstack/scripts/placement-reserve.js';
import { rankPlacement } from '../../tools/axnet-load/lib.js';
import { parsePlacementEvidence } from
  '../../tools/axnet-load/placement-evidence.js';

const scripts = new URL('../../skills/axstack/scripts/', import.meta.url)
  .pathname;
const hash = (bytes) => Bun.CryptoHasher.hash('sha256', bytes, 'hex');
const origin = 'https://github.com/example/disposable.git';
const move = ['new/in.txt', 'old/in.txt'];
const version = (file) => hash(readFileSync(file));
const quarantineVersion = (dir) => hash(JSON.stringify([
  ['placement-quarantine.js', version(dir + 'placement-quarantine.js')],
  ['lib/strict-input.js', version(dir + 'lib/strict-input.js')],
]));
const iso = (ms) => new Date(ms).toISOString();
const json = (file, value) =>
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
const packs = (dir) => readdirSync(dir + '/objects/pack');
const expectPack = (dir) => {
  expect(packs(dir).filter((file) => !file.endsWith('.rev'))
    .map((file) => file.slice(file.lastIndexOf('.'))).sort())
    .toEqual(['.idx', '.pack']);
};

function run(script, args, stdin, env) {
  return Bun.spawnSync([process.execPath, '--no-env-file', script, ...args],
    { stdin, env, timeout: 20_000 });
}

function fixture(paths = move, id = 'writer-move', trusted = scripts, previous) {
  const verifier = trusted + 'placement-verify-return.js';
  const transfer = trusted + 'placement-transfer.js';
  const root = makeTempRoot('writer-return-');
  const repo = previous?.repo ?? root + '/repo';
  const worktree = root + '/' + id;
  const scratchRoot = root + '/scratch';
  const emptyConfig = root + '/gitconfig';
  writeFileSync(emptyConfig, '', { mode: 0o600 });
  const stamp = '2025-01-01T00:00:00Z';
  const fixtureEnv = {
    PATH: '/usr/bin:/bin', HOME: root, XDG_CONFIG_HOME: root,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_AUTHOR_NAME: 'Fixture', GIT_COMMITTER_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.com',
    GIT_COMMITTER_EMAIL: 'fixture@example.com',
    GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp,
  };
  const git = (cwd, ...args) => {
    const result = Bun.spawnSync(['/usr/bin/git', '-C', cwd,
      '-c', 'core.fsmonitor=false', '-c', 'filter.fixture.clean=cat',
      ...args], { env: fixtureEnv });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return result.stdout.toString().trim();
  };
  mkdirSync(scratchRoot, { mode: 0o700 });
  if (!previous) {
    mkdirSync(repo);
    git(repo, 'init', '-qb', 'main', '--template=', '--object-format=sha1');
    git(repo, 'remote', 'add', 'origin', origin);
    mkdirSync(repo + '/old');
    writeFileSync(repo + '/old/in.txt', 'unchanged blob\n');
    writeFileSync(repo + '/sibling.txt', 'base\n');
    writeFileSync(repo + '/.gitattributes', '*.txt filter=fixture\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'published base fixture');
  }
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'worktree', 'add', '-qb', id, worktree, base);
  const gitDir = repo + '/.git/worktrees/' + id;

  const now = Date.now();
  const attempt = {
    schemaVersion: 1, attemptId: id, clientRequestId: 'request-' + id,
    marker: 'marker-' + id, savedAt: iso(now - 4_000), writerLabs: [],
    parent: {
      environmentId: 'origin-env', threadId: 'driver', runId: 'driver-run',
    },
    target: {
      environmentId: 'fixture-peer', projectId: 'peer-project',
      label: 'Fixture peer', projectPath: repo, role: 'implementation',
      isolation: 'worktree', providerInstanceId: 'codex',
      model: 'gpt-6.3-astra', options: { reasoningEffort: 'high' },
      runtimeMode: 'full-access',
    },
    inputs: {
      grantId: 'fixture-grant', briefSha256: 'a'.repeat(64),
      repository: 'example/disposable', base, head: base, paths,
    },
  };
  const proof = {
    originEnvironmentId: attempt.parent.environmentId,
    environmentId: attempt.target.environmentId,
    projectId: attempt.target.projectId,
    repository: 'github.com/example/disposable', defaultTip: base,
    exporter: version(transfer),
    quarantine: quarantineVersion(trusted),
    host: Bun.spawnSync(['/usr/bin/hostname', '-s']).stdout.toString().trim(),
    observedAt: iso(now - 5_000), expiresAt: iso(now + 50_000),
    isolatedAccess: true, commitCount: 1,
  };
  const request = {
    schemaVersion: 1, attempt, proof,
    transfer: {
      version: 1, attempt: id, base, tip: base, maxBytes: 65_536,
      headRef: 'refs/heads/' + id,
      route: {
        proof: hash(JSON.stringify(proof)), origin, worktree, gitDir,
        commonDir: repo + '/.git', scratchRoot, script: transfer,
        host: proof.host, exporter: proof.exporter, quarantine: proof.quarantine,
        address: '100.100.10.11', user: 'fixture',
        isolation: {
          inspector: true, exporter: true, config: true, scratch: true,
          snapshot: true,
        },
      },
    },
  };
  const requestFile = root + '/request';
  json(requestFile, request);
  const projection = (tip, files = paths) => {
    const completed = Boolean(tip);
    const status = completed ? 'completed' : 'running';
    const { environmentId, projectId, label, model, providerInstanceId,
      projectPath, runtimeMode, role, isolation } = attempt.target;
    const threadId = 'thread-' + id;
    const runId = 'run-' + id;
    const link = `t3-thread://v2/${environmentId}/${threadId}`;
    const remoteChild = { environmentId, threadId, runId, label };
    const task = {
      taskId: 'task-' + id, remoteChild, link,
      childThreadId: null, childRunId: null, latestTerminalRunId: null,
      status, workState: completed ? 'result_available' : 'working',
      latestTerminalStatus: completed ? status : null,
      hasPendingChildRuns: false, providerInstanceId, model,
      options: [{ id: 'reasoningEffort', value: 'high' }],
      executedModel: completed ? model : null,
    };
    const observedAt = iso(Date.now());
    const thread = {
      threadId, projectId, link, delegatedFrom: attempt.parent,
      status, providerInstanceId, model, runtimeMode, worktreePath: worktree,
      latestRunId: runId, activeRunId: completed ? null : runId,
      pendingRequestCount: 0, pendingBackgroundTasks: [],
      runCount: 1, itemCount: completed ? 2 : 1,
    };
    const item = {
      sourceThreadId: threadId, visibility: 'local', runId,
      textTruncated: false,
    };
    const items = [{
      ...item, itemId: 'prompt', position: 0, type: 'user_message',
      text: 'Task text\nPlacement-Original: ' + attempt.marker,
    }];
    const bound = { attemptId: id, environmentId, threadId, runId, observedAt };
    const witnesses = {
      inputs: {
        ...bound, source: 'verified-inputs',
        assignment: { ...attempt.inputs, parent: attempt.parent, role },
        workspace: { projectId, projectPath, worktreePath: worktree, isolation },
      },
    };
    if (completed) {
      const text = 'Final fixture commit ' + tip;
      items.push({
        ...item, itemId: 'output', position: 1, type: 'assistant_message',
        status, text,
      });
      Object.assign(witnesses, {
        output: {
          ...bound, source: 'verified-output', itemId: 'output',
          textSha256: hash(text), head: tip, paths: files,
        },
        execution: {
          ...bound, source: 'provider-turn', providerInstanceId, model,
          effort: 'high',
        },
      });
    }
    const startedAt = iso(now - 3_000);
    const recentRuns = [{
      ...item, ordinal: 1, status, providerInstanceId, model,
      executedModel: task.executedModel, requestedAt: startedAt, startedAt,
      completedAt: completed ? observedAt : null,
    }];
    return {
      receipt: {
        attemptId: id, parent: attempt.parent, marker: attempt.marker,
        clientRequestId: attempt.clientRequestId, result: {
          ...task, status: 'running', workState: 'working',
          latestTerminalStatus: null, executedModel: null,
        },
      },
      task, witnesses,
      peer: {
        environmentId, label, observedAt,
        pages: [{
          afterPosition: -1,
          read: { thread, recentRuns, items, nextPosition: items.length - 1,
            hasMore: false },
        }],
      },
    };
  };
  const peer = (action, tip = base, env = fixtureEnv) => {
    const result = run(transfer, [action],
      Buffer.from(JSON.stringify({ ...request.transfer, tip })), env);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const frame = root + '/' + action;
    writeFileSync(frame, result.stdout, { mode: 0o600 });
    return frame;
  };
  const start = (frame, witness = projection()) => {
    json(root + '/initial', witness);
    return run(verifier, ['check-start', '--request', requestFile,
      '--projection', root + '/initial', '--frame', frame], 'ignore', fixtureEnv);
  };
  const begin = (env = fixtureEnv) => {
    const result = start(peer('inspect', base, env));
    expect(result.exitCode, result.stdout.toString() + result.stderr.toString())
      .toBe(0);
    const saved = root + '/start';
    writeFileSync(saved, result.stdout, { mode: 0o600 });
    return saved;
  };
  const commit = () => {
    if (id === 'writer-sibling') {
      writeFileSync(worktree + '/sibling.txt', 'writer\n');
      git(worktree, 'add', 'sibling.txt');
    } else {
      mkdirSync(worktree + '/new');
      git(worktree, 'mv', move[1], move[0]);
    }
    git(worktree, 'commit', '-qm', 'single writer commit');
    return git(worktree, 'rev-parse', 'HEAD');
  };
  const quarantine = (name = 'quarantine') => {
    const dir = root + '/' + name;
    mkdirSync(dir, { mode: 0o700 });
    git(dir, 'init', '-q', '--bare', '--template=', '--object-format=sha1');
    git(dir, 'fetch', '-q', repo, base);
    return dir;
  };
  const verify = (startFile, frame, witness, dir, file = verifier, env = fixtureEnv) => {
    json(root + '/final', witness);
    return run(file, ['verify', '--request', requestFile,
      '--projection', root + '/final', '--frame', frame, '--start', startFile,
      '--git-dir', dir], 'ignore', env);
  };
  return { root, repo, worktree, scratchRoot, base, request, requestFile, git,
    fixtureEnv, peer, start, begin, projection, commit, quarantine, verify };
}

const report = (result) => JSON.parse(result.stdout.toString());

test('a clean pinned writer starts and its last-file move verifies through the shipped CLI', () => {
  const f = fixture();
  const start = f.begin();
  const tip = f.commit();
  const frame = f.peer('export', tip);
  const dir = f.quarantine();
  const result = f.verify(start, frame, f.projection(tip), dir);
  expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0);
  expect(report(result)).toMatchObject({
    status: 'accepted', grantsAuthority: false,
    quarantine: { status: 'verified', start: f.base, tip, changedPaths: move },
    final: { ok: true, state: 'terminal' },
  });
  const expected = f.git(f.repo, 'rev-list', '--objects', '--no-object-names',
    tip, '^' + f.base).split('\n').sort();
  expect(expected).toHaveLength(2);
  expect(report(result).quarantine.retainedObjects).toEqual(expected);
  expectPack(dir);
  expect(existsSync(f.scratchRoot + '/writer-move')).toBe(false);
});

test.each(move)('quarantine rejects a move when only %s is reserved', (path) => {
  const f = fixture([path]);
  const start = f.begin();
  const tip = f.commit();
  const dir = f.quarantine();
  const rejected = f.verify(start, f.peer('export', tip), f.projection(tip), dir);
  expect(rejected.exitCode).toBe(2);
  expect(report(rejected)).toMatchObject({
    status: 'rejected', reason: 'out-of-scope-path',
  });
  expect(report(rejected).final).toBeUndefined();
  expect(readdirSync(dir + '/objects/pack')).toEqual([]);
});

test('wrong published tip, missing proof and drift each hold before work', () => {
  const f = fixture();
  const frame = f.peer('inspect');
  const startWith = (proof) => {
    const request = structuredClone(f.request);
    request.proof = proof;
    request.transfer.route.proof = hash(JSON.stringify(proof));
    json(f.requestFile, request);
    return f.start(frame);
  };
  const wrongBase = startWith({ ...f.request.proof, defaultTip: 'f'.repeat(40) });
  expect(report(wrongBase).reason).toBe('route-version-or-published-base-unverified');
  const missing = startWith(null);
  expect(report(missing).reason).toBe('invalid-transfer-request');
  json(f.requestFile, f.request);
  const witness = f.projection();
  witness.witnesses.inputs.assignment.grantId = 'different-grant';
  witness.witnesses.inputs.assignment.briefSha256 = 'f'.repeat(64);
  const drift = f.start(frame, witness);
  expect(drift.exitCode).toBe(2);
  expect(report(drift)).toMatchObject({ status: 'hold',
    reason: 'initial-comparison-failed', initial: { ok: false } });
  expect(f.git(f.worktree, 'rev-parse', 'HEAD')).toBe(f.base);
});

function renewProof(f, defaultTip) {
  const renewed = structuredClone(f.request);
  const now = Date.now();
  Object.assign(renewed.proof, {
    defaultTip, observedAt: iso(now), expiresAt: iso(now + 50_000),
  });
  renewed.transfer.route.proof = hash(JSON.stringify(renewed.proof));
  return renewed;
}

test.each([['unchanged', false], ['advanced', true]])(
  'a refreshed default-tip proof verifies the original return with %s main',
  (_label, advance) => {
    const f = fixture();
    const start = f.begin();
    if (advance) f.git(f.repo, 'commit', '--allow-empty', '-qm', 'main advanced');
    const defaultTip = f.git(f.repo, 'rev-parse', 'refs/heads/main');
    expect(defaultTip === f.base).toBe(!advance);
    json(f.requestFile, renewProof(f, defaultTip));
    if (advance) {
      // Check-start still requires the current tip for a new writer.
      const newStart = f.start(f.peer('inspect'));
      expect(newStart.exitCode).toBe(2);
      expect(report(newStart).reason).toBe('route-version-or-published-base-unverified');
    }

    const tip = f.commit();
    const verified = f.verify(start, f.peer('export', tip), f.projection(tip), f.quarantine());
    expect(verified.exitCode, verified.stdout.toString()).toBe(0);
    expect(report(verified)).toMatchObject({
      status: 'accepted', quarantine: { start: f.base, tip },
    });
  },
);

test('default-tip renewal requires a current proof digest and the original start binding', () => {
  const f = fixture();
  const start = f.begin();
  f.git(f.repo, 'commit', '--allow-empty', '-qm', 'main advanced');
  const defaultTip = f.git(f.repo, 'rev-parse', 'refs/heads/main');
  const renewed = renewProof(f, defaultTip);
  const tip = f.commit();
  const frame = f.peer('export', tip);
  const projection = f.projection(tip);
  const dir = f.quarantine();

  const staleDigest = structuredClone(renewed);
  staleDigest.transfer.route.proof = f.request.transfer.route.proof;
  json(f.requestFile, staleDigest);
  const refusedDigest = f.verify(start, frame, projection, dir);
  expect(refusedDigest.exitCode).toBe(2);
  expect(report(refusedDigest).reason).toBe('route-version-or-published-base-unverified');

  const wrongTip = renewProof(f, 'refs/heads/main');
  json(f.requestFile, wrongTip);
  const refusedTip = f.verify(start, frame, projection, dir);
  expect(refusedTip.exitCode).toBe(2);
  expect(report(refusedTip).reason).toBe('route-version-or-published-base-unverified');

  const expired = structuredClone(renewed);
  const now = Date.now();
  expired.proof.observedAt = iso(now - 70_000);
  expired.proof.expiresAt = iso(now - 10_000);
  expired.transfer.route.proof = hash(JSON.stringify(expired.proof));
  json(f.requestFile, expired);
  const refusedTime = f.verify(start, frame, projection, dir);
  expect(refusedTime.exitCode).toBe(2);
  expect(report(refusedTime).reason).toBe('route-version-or-published-base-unverified');

  const changedParent = structuredClone(renewed);
  changedParent.attempt.parent.runId = 'different-driver-run';
  json(f.requestFile, changedParent);
  const refusedParent = f.verify(start, frame, projection, dir);
  expect(refusedParent.exitCode).toBe(2);
  expect(report(refusedParent).reason).toBe('verified-start-required');

  renewed.transfer.route.scratchRoot = f.root + '/other-scratch';
  json(f.requestFile, renewed);
  const drift = f.verify(start, frame, projection, dir);
  expect(drift.exitCode).toBe(2);
  expect(report(drift).reason).toBe('verified-start-required');
  expect(existsSync(dir + '.placement-return')).toBe(false);
  expect(packs(dir)).toEqual([]);
});

test('a directory reservation does not widen the quarantine file allowlist', () => {
  const f = fixture(['new', 'old']);
  const start = f.begin();
  const tip = f.commit();
  const dir = f.quarantine();
  const rejected = f.verify(start, f.peer('export', tip), f.projection(tip, move), dir);
  expect(rejected.exitCode).toBe(2);
  expect(report(rejected)).toMatchObject({
    status: 'rejected', reason: 'out-of-scope-path',
  });
  expect(report(rejected).final).toBeUndefined();
  expect(packs(dir)).toEqual([]);
});

test('a report with a different tip holds and a rejected bundle stops before final comparison', () => {
  const f = fixture();
  const start = f.begin();
  const tip = f.commit();
  const frame = f.peer('export', tip);
  const dir = f.quarantine();
  const mismatch = f.verify(start, frame, f.projection('f'.repeat(40)), dir);
  expect(mismatch.exitCode).toBe(2);
  expect(report(mismatch).reason).toBe('reported-tip-mismatch');
  expect(existsSync(dir + '.placement-return')).toBe(false);

  const corrupt = readFileSync(frame);
  const ref = corrupt.indexOf('refs/heads/axstack-transfer/');
  expect(ref).toBeGreaterThan(0);
  corrupt[ref] = 'x'.charCodeAt(0);
  writeFileSync(frame, corrupt);
  const rejected = f.verify(start, frame, f.projection(tip), dir);
  expect(rejected.exitCode).toBe(2);
  expect(report(rejected)).toMatchObject({
    status: 'rejected', reason: 'unexpected-bundle-header',
  });
  expect(report(rejected).final).toBeUndefined();
  expect(readdirSync(dir + '/objects/pack')).toEqual([]);
});

function disposablePackage() {
  const copy = makeTempRoot('writer-package-') + '/scripts/';
  cpSync(scripts, copy, { recursive: true });
  return copy;
}

test('a disposable package missing its trusted runner cannot reach final comparison', () => {
  const f = fixture();
  const start = f.begin();
  const tip = f.commit();
  const frame = f.peer('export', tip);
  const dir = f.quarantine();
  const copy = disposablePackage();
  unlinkSync(copy + 'placement-transfer.js');
  const rejected = f.verify(start, frame, f.projection(tip), dir,
    copy + 'placement-verify-return.js');
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stdout.toString()).toBe('');
  expect(rejected.stderr.toString()).toContain('placement-transfer.js');
  expect(existsSync(dir + '.placement-return')).toBe(false);
  expect(readdirSync(dir + '/objects/pack')).toEqual([]);
});

test('a change only to strict-input invalidates the installed quarantine proof', () => {
  const copy = disposablePackage();
  const f = fixture(move, 'writer-move', copy);
  const start = f.begin();
  const tip = f.commit();
  const frame = f.peer('export', tip);
  const dir = f.quarantine();
  appendFileSync(copy + 'lib/strict-input.js', '\n// Fixture version drift.\n');

  const rejected = f.verify(start, frame, f.projection(tip), dir);
  expect(rejected.exitCode, rejected.stdout.toString()).toBe(2);
  expect(report(rejected)).toMatchObject({
    status: 'hold', reason: 'installed-version-mismatch',
  });
  expect(report(rejected).final).toBeUndefined();
  expect(existsSync(dir + '.placement-return')).toBe(false);
  expect(packs(dir)).toEqual([]);
});

test('an entry-only quarantine digest cannot verify writer start', () => {
  const f = fixture();
  const frame = f.peer('inspect');
  const legacy = version(scripts + 'placement-quarantine.js');
  f.request.proof.quarantine = legacy;
  f.request.transfer.route.quarantine = legacy;
  f.request.transfer.route.proof = hash(JSON.stringify(f.request.proof));
  json(f.requestFile, f.request);

  const rejected = f.start(frame);
  expect(rejected.exitCode, rejected.stdout.toString()).toBe(2);
  expect(report(rejected)).toMatchObject({
    status: 'hold', reason: 'installed-version-mismatch',
  });
});

test('an unsettled bounded call retains the quarantine and optional group evidence', () => {
  const copy = disposablePackage();
  const runner = copy + 'placement-transfer.js';
  const original = readFileSync(runner, 'utf8');
  // Change only a private package copy. The real bounded operation runs
  // before the fixture simulates an absent settlement receipt.
  const signature = 'export async function runTrustedGit(input) {';
  expect(original).toContain(signature);
  const gitGroup = { id: 8777, bootId: '01234567-89ab-cdef-0123-456789abcdef' };
  const wrapper = `export async function runTrustedGit(input) {
  const result = await runFixtureGit(input);
  if (input.gitDir.endsWith('/quarantine') && input.args[0] === 'index-pack') {
    throw Object.assign(Error('no settlement receipt'), {
      code: 'GIT_UNSETTLED', gitGroup: ${JSON.stringify(gitGroup)},
    });
  }
  return result;
}
async function runFixtureGit(input) {`;
  writeFileSync(runner, original.replace(signature, wrapper));
  const f = fixture(move, 'writer-move', copy);
  const start = f.begin();
  const tip = f.commit();
  const dir = f.quarantine();
  const frame = f.peer('export', tip);
  const rejected = f.verify(start, frame, f.projection(tip), dir);
  expect(rejected.exitCode).toBe(2);
  expect(report(rejected)).toMatchObject({
    status: 'rejected', reason: 'git-unsettled', code: 'GIT_UNSETTLED',
    gitGroup, gitDir: dir,
  });
  expect(report(rejected).final).toBeUndefined();
  expectPack(dir);
  const retained = packs(dir);
  const retry = f.verify(start, frame, f.projection(tip), dir);
  expect(report(retry).reason).toBe('quarantine-already-claimed');
  expect(packs(dir)).toEqual(retained);
});

test('checkout and quarantine ignore incidental Git includes and external commands', () => {
  const f = fixture();
  const marker = f.root + '/external-command-ran';
  const sentinel = f.root + '/sentinel.sh';
  writeFileSync(sentinel, `#!/bin/sh\nprintf 'fixture\n' > '${marker}'\ncat\n`,
    { mode: 0o700 });
  const commands = f.root + '/commands.gitconfig';
  writeFileSync(commands,
    `[core]\n\tfsmonitor = ${sentinel}\n[filter "fixture"]\n\tclean = ${sentinel}\n`,
    { mode: 0o600 });
  const env = { ...f.fixtureEnv, GIT_CONFIG_GLOBAL: f.root + '/ambient.gitconfig' };
  writeFileSync(env.GIT_CONFIG_GLOBAL, `[include]\n\tpath = ${commands}\n`,
    { mode: 0o600 });
  f.git(f.repo, 'config', '--local', 'include.path', commands);
  const start = f.begin(env);
  const tip = f.commit();
  const frame = f.peer('export', tip, env);
  const dir = f.quarantine();
  const accepted = f.verify(start, frame, f.projection(tip), dir, undefined, env);
  expect(accepted.exitCode, accepted.stdout.toString()).toBe(0);
  expect(existsSync(marker)).toBe(false);

  const refusedDir = f.quarantine('quarantine-private-config');
  cpSync(env.GIT_CONFIG_GLOBAL, refusedDir + '/.gitconfig');
  const refused = f.verify(start, frame, f.projection(tip), refusedDir);
  expect(report(refused)).toMatchObject({
    status: 'rejected', reason: 'trusted-base-unavailable',
  });
  expect(report(refused).final).toBeUndefined();
  expect(readdirSync(refusedDir + '/objects/pack')).toEqual([]);
  expect(existsSync(marker)).toBe(false);
});

function reserveWriter(history, { request: { attempt, proof } }) {
  const { parent, inputs, target } = attempt;
  const { environmentId, threadId, runId } = parent;
  const local = {
    host: 'fixture-origin', environmentId, projectId: 'origin-project',
    checkoutPath: '/fixture/origin',
  };
  const scope = {
    parentThreadId: threadId, grantId: inputs.grantId,
    briefDigest: inputs.briefSha256, repo: proof.repository,
    base: inputs.base, requiredHead: inputs.head,
    ref: 'refs/heads/main', paths: inputs.paths, dependencies: [],
  };
  const desired = {
    role: 'axstack-author', model: target.model, options: target.options,
    runtimeMode: target.runtimeMode,
  };
  const binding = {
    ...desired, projectId: target.projectId, environmentId: target.environmentId,
    lab: 'openai', quotaPoolId: 'fixture-quota', isolation: 'worktree',
    providerInstanceId: target.providerInstanceId,
  };
  const saved = Date.parse(attempt.savedAt);
  const stamp = { clock: 'driver', observedAt: saved - 10_000,
    expiresAt: saved + 49_000 };
  const slot = (scope) => ({
    ...stamp, scope, limit: 3, occupied: 0, reserved: 0,
    source: 'placement-fixture', authority: 'fixture',
  });
  const versions = { exporterVersion: proof.exporter,
    quarantineVersion: proof.quarantine };
  const route = {
    host: proof.host, environmentId: target.environmentId,
    projectId: target.projectId, binding,
    clockBrackets: [saved - 10_000, saved + 1].map((time) => ({
      sentAt: time, receivedAt: time, peerAt: time,
    })),
    fleet: {
      ...stamp, clock: 'peer',
      policy: { state: 'observed', accepts: [], denies: [] },
      projects: [{
        cursor: null, nextCursor: null,
        entries: [{ id: target.projectId, repo: proof.repository,
          checkoutPath: target.projectPath }],
      }],
      access: { parentEnvironmentId: environmentId, tailnet: true,
        delegate: true, parentRead: true },
      inputs: {
        scope, checkoutPath: target.projectPath, immutable: true,
        basePublished: true, headPublished: true, stacked: false,
        defaultTip: proof.defaultTip,
      },
    },
    dispatch: { ...stamp, source: 'axstack-dispatch', binding },
    installedTransfer: versions,
    transfer: {
      ...stamp, ...versions, host: proof.host, projectId: target.projectId,
      environmentId: target.environmentId, originHost: local.host,
      originEnvironmentId: environmentId, originProjectId: local.projectId,
      isolatedAccess: proof.isolatedAccess, commitCount: proof.commitCount,
    },
  };
  const slots = [slot({ host: proof.host }), slot({ lab: 'openai' })];
  const pool = {
    ...stamp, id: binding.quotaPoolId, lab: binding.lab,
    source: 'axstack-quota', state: 'ok', windowElapsedPct: 60, usedPct: 30,
  };
  const evidence = parsePlacementEvidence(Buffer.from(JSON.stringify({
    schemaVersion: 1, local, routes: [route], slots, quotaPools: [pool],
    work: {
      actor: 'driver', grantVerified: true, remoteAllowed: true,
      scope, target: desired, runtime: 'standard', heavyCpu: false,
      unattended: false, additionalClasses: [], writerLabs: attempt.writerLabs,
    },
  })));
  const cover = { observedAt: stamp.observedAt, expiresAt: stamp.expiresAt,
    limit: 3, occupied: 0, disjoint: 0, included: [] };
  const derive = (forReservation) => {
    const now = saved + 1;
    const last = history.at(-1);
    const captured = {
      boundary: { position: last?.position ?? -1, itemId: last?.itemId ?? null,
        observedAt: now },
      pages: [{
        afterPosition: -1,
        read: { thread: { threadId, itemCount: history.length },
          items: history, nextPosition: last?.position ?? null, hasMore: false },
      }],
    };
    return derivePlacement({
      evidence, driver: { environmentId, threadId }, now, history: captured,
      verifiedRuns: [parent], forReservation,
      coverage: { slots: slots.map(({ scope: scoped }) => ({
        ...cover, scope: scoped,
      })), pools: [{ ...cover, id: pool.id }] },
    });
  };
  const rank = (derived) => {
    expect(derived.hold).toBeNull();
    const now = saved + 1;
    const selected = rankPlacement({
      evidence: derived.evidence, localHost: local.host, now,
      pool: [local.host, proof.host], manifest: [{ hostname: proof.host }],
      samples: { [proof.host]: {
        ok: true, probe: 'ssh', cpus: 8, load: [0, 0, 0],
        memTotalBytes: 32 * 1024 ** 3, memAvailableBytes: 30 * 1024 ** 3,
        ioPsi: [0, 0, 0], diskIops: 0, sampledAt: now,
      } }, maxLoad: 0.8, minMemGib: 8,
    }).placement.routes[0];
    expect(selected, JSON.stringify(derived.slots)).toMatchObject({
      host: proof.host, binding,
    });
  };
  const reservationId = attempt.attemptId;
  const append = (kind, fields, at) => {
    const position = history.length;
    const item = {
      position, itemId: 'item-' + position, sourceThreadId: threadId,
      runId, type: 'assistant_message', visibility: 'local',
      createdBy: 'agent', creationSource: 'provider', status: 'completed',
      textTruncated: false, updatedAt: iso(at),
      text: JSON.stringify({ schema: 'axstack-placement/1',
        kind, reservationId, ...fields }),
    };
    history.push(item);
    return item;
  };
  rank(derive());
  const reserve = append('reserve', { scope, binding,
    host: proof.host, projectPath: target.projectPath, label: target.label,
    writerLabs: attempt.writerLabs }, saved - 2);
  rank(derive(reservationId));
  const recheck = append('recheck', { reservationItemId: reserve.itemId,
    outcome: 'pass', expiresAt: saved + 1_000 }, saved - 1);
  append('save', { recheckItemId: recheck.itemId, attempt }, saved);
  const fresh = derive(reservationId);
  rank(fresh);
  expect(fresh.reservations.find(({ id }) => id === reservationId))
    .toMatchObject({ submissionCount: 0, conflict: false, charged: true,
      save: { record: { attempt } } });
  const call = append('activity', {}, saved + 1);
  call.type = 'dynamic_tool';
  call.text = JSON.stringify({
    toolName: 't3-code-direct.delegate_task',
    input: {
      clientRequestId: attempt.clientRequestId, role: target.role,
      isolation: target.isolation, runtimeMode: target.runtimeMode,
      target: {
        environmentId: target.environmentId, projectId: target.projectId,
        providerInstanceId: target.providerInstanceId, model: target.model,
        options: target.options,
      },
      task: ['Fixture launch', 'Placement-Reservation: ' + reservationId,
        'Placement-Original: ' + attempt.marker].join('\n'),
    },
  });
  expect(derive(reservationId).reservations
    .find(({ id }) => id === reservationId)).toMatchObject({
    submissionCount: 1, charged: true, conflict: false,
  });
}

test('reserved writer with wrong final effort is rejected after quarantine while its sibling verifies', () => {
  const history = [];
  const f = fixture();
  reserveWriter(history, f);
  rejectWrongEffort(f);

  const sibling = fixture(['sibling.txt'], 'writer-sibling', scripts, f);
  expect(sibling.base).toBe(f.base);
  reserveWriter(history, sibling);
  const siblingStart = sibling.begin();
  const siblingTip = sibling.commit();
  const accepted = sibling.verify(siblingStart,
    sibling.peer('export', siblingTip), sibling.projection(siblingTip),
    sibling.quarantine());
  expect(accepted.exitCode, accepted.stdout.toString()).toBe(0);
  expect(report(accepted)).toMatchObject({
    status: 'accepted', grantsAuthority: false,
    quarantine: { changedPaths: ['sibling.txt'] },
  });
});

function rejectWrongEffort(f) {
  const start = f.begin();
  const tip = f.commit();
  const final = f.projection(tip);
  final.witnesses.execution.effort = 'medium';
  const dir = f.quarantine();
  const rejected = f.verify(start, f.peer('export', tip), final, dir);
  expect(rejected.exitCode).toBe(2);
  expect(report(rejected)).toMatchObject({
    status: 'rejected', reason: 'final-comparison-failed',
    quarantine: { status: 'verified', tip }, final: { ok: false },
  });
  expect(report(rejected).final.terms).toContainEqual(
    expect.objectContaining({ term: 'execution', state: 'fail' }),
  );
  expectPack(dir);
}

test('quarantine retains verified objects when original executed effort drifts', () => {
  rejectWrongEffort(fixture());
});

test('draft guidance follows the shipped command order and retains rollout gates', () => {
  const read = (file) =>
    readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
  const docs = read('docs/workflows.md');
  const draft = docs.split('### Draft writer return procedure')[1]
    .split('\n## ')[0];
  const steps = ['placement-transfer.js inspect',
    'placement-verify-return.js check-start', 'placement-transfer.js export',
    'placement-verify-return.js verify', 'final comparison checks'];
  const offsets = steps.map((step) => draft.indexOf(step));
  expect(offsets.every((at, i) => at >= 0 && (i === 0 || at > offsets[i - 1])))
    .toBe(true);
  expect(draft).toMatch(/Rank[^.]+reserve[^.]+recheck[^.]+sav[^.]+submit/);
  for (const phrase of ['inert fixtures', 'core.md', 'rollout consent',
    'distinct-host overlap trial', 'verified capacity source',
    'stop new remote placement', 'retain receipts and writer objects',
    'exact file paths', 'both endpoints', 'currently observed default tip']) {
    expect(draft).toContain(phrase);
  }
  for (const guide of [docs, read('docs/host-operations.md')]) {
    expect(guide).toContain(
      "keep writers on their driver's host, because remote writers lack transfer proof.",
    );
    expect(guide).toContain('skills/axstack/references/worker-placement.md');
    expect(guide).not.toContain('pending rollout');
  }
  const transferHelp = run(scripts + 'placement-transfer.js',
    ['--help'], 'ignore', { PATH: '/usr/bin:/bin' });
  const verifierHelp = run(scripts + 'placement-verify-return.js',
    ['--help'], 'ignore', { PATH: '/usr/bin:/bin' });
  const launchHelp = run(scripts + 'launch-check.js',
    ['--help'], 'ignore', { PATH: '/usr/bin:/bin' });
  for (const help of [transferHelp, verifierHelp, launchHelp]) {
    expect(help.exitCode).toBe(0);
  }
  for (const mode of ['inspect', 'pull inspect', 'export', 'pull export']) {
    expect(transferHelp.stdout.toString()).toContain(mode);
    expect(draft).toContain('placement-transfer.js ' + mode);
  }
  for (const option of ['check-start', 'verify', '--request', '--projection',
    '--frame', '--start', '--git-dir', 'Exit 0', 'Exit 2', 'scratch',
    '.placement-return', 'lib/strict-input.js', 'no JSON stdout',
    'exact writer file paths', 'default branch advanced']) {
    expect(verifierHelp.stdout.toString()).toContain(option);
  }
  expect(launchHelp.stdout.toString()).toContain('compare-initial, compare-final');
});
