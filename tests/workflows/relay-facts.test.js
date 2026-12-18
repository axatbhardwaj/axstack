import { expect, test } from 'bun:test';
import {
  chmodSync, existsSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, renameSync, statSync, symlinkSync, unlinkSync,
  writeFileSync,
} from 'node:fs';
import { handoffRoute } from
  '../../skills/axstack/scripts/relay-facts.js';
import { makeTempDir } from '../temp-dir.js';

const scripts = `${import.meta.dir}/../../skills/axstack/scripts`;
const now = '2026-12-19T10:00:00.000Z';
const repo = 'sample-owner/sample-repo';
const expectTracker = `github:${repo}#7`;
const secret = 'fixture-quote-keep-private';
const threadId = 'thread:delegated-task:command%3Amcp%3Afixture';
const runId = `run:${threadId}:${'a'.repeat(132)}`;
const ownerId = 'thread-owner';
const fixtureHost = 'iobox';
const readStep = {
  class: 'read-only', target: { repo, path: 'docs/flow.md' }, undo: [],
  assumption: 'Use the current flow',
};
const ownerStep = { ...readStep, class: 'push-own-branch' };
const decision = {
  id: 'check-flow', revision: 'first', state: 'open',
  summary: 'Check flow',
  scope: 'sample run', source: '', quote: secret,
};
const line = (hold = '-', next = 'Check flow') =>
  'axstack-status/1 spec=sample-flow@first state=waiting ' +
  'prs=- wait=- ' +
  `hold=${hold} next=${next}`;

function cli(tool, args, data, tmpdir, mask, dir = scripts) {
  const cmd = [
    process.execPath, '--no-env-file', `${dir}/${tool}.js`, ...args,
  ];
  const result = Bun.spawnSync({
    cmd: mask
      ? ['sh', '-c', 'umask "$1"; shift; exec "$@"', 'sh', mask, ...cmd]
      : cmd,
    env: { ...process.env, ...(tmpdir && { TMPDIR: tmpdir }) },
    stdin: data instanceof Uint8Array
      ? data : Buffer.from(JSON.stringify(data ?? null)),
    stdout: 'pipe', stderr: 'pipe',
  });
  const stdout = result.stdout.toString();
  let out = null;
  try { out = JSON.parse(stdout); } catch { /* --help is text */ }
  return { code: result.exitCode, out, stdout };
}

function fixture({ hold, git = false, thread = threadId, pr } = {}) {
  const { TMPDIR, TMP, TEMP } = Bun.env;
  const temp = TMPDIR || TMP || TEMP || '/tmp';
  const root = realpathSync(makeTempDir(`${temp}/ax-relay-`));
  const scratch = `${root}/scratch`;
  mkdirSync(scratch, { mode: 0o700 });
  const workspace = git ? `${root}/workspace` : undefined;
  if (workspace) {
    mkdirSync(workspace);
    expect(Bun.spawnSync(['git', 'init', '-q', workspace]).exitCode)
      .toBe(0);
  }
  const link = `t3-thread://env-sample/${thread}`;
  const run = thread === threadId ? runId : `run:${thread}`;
  const owner = {
    host: fixtureHost, environmentId: 'env-sample', threadId: thread,
    threadLink: link,
  };
  const prLink = `https://github.com/${repo}/pull/7`;
  const dependency = pr ? {
    kind: 'own-pr', id: prLink, evidence: ['run'],
    pr: { repo, number: 7 },
  } : { kind: 'none', id: 'none', evidence: ['run'], pr: null };
  const wake = pr
    ? { mechanism: 'native-event', id: prLink, scope: 'PR watch' }
    : { mechanism: 'none', id: null, scope: 'none' };
  const { out: wait, code } = cli('wait-record',
    ['build', '--input', '-', '--json'], {
      recordType: 'waiting-turn', runId: run, owner,
      cleanupOwner: owner,
      recordedAt: now, conditionId: 'sample-condition',
      diagnosis: 'Waiting for the example check',
      authority: { scope: 'read-only', evidence: ownerId },
      nextAction: {
        action: 'Check flow', mode: 'agent', evidence: 'run',
      },
      wake,
      lifetime: { scope: 'run', expiresAt: '2026-12-20T10:00:00Z' },
      waitKind: pr ? 'own-pr-ci-review' : 'human-approval',
      pause: false, nextEligibleCheck: null, dependency,
      lastMeaningfulProgress: { at: now, evidence: 'run' },
    });
  expect(code).toBe(0);
  const runsRoot = workspace ? `${workspace}/.git/axstack` : root;
  const dir = `${runsRoot}/runs/x`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const progress = `${dir}/progress.md`;
  writeFileSync(progress, `Driver: ${thread}\n\n${wait.section}`, {
    mode: 0o600,
  });
  const child = {
    threadId: thread, runId: run, host: fixtureHost, link,
    statusLine: line(hold),
    state: 'idle', ...(workspace && { workspace }),
  };
  return {
    child, root, scratch, progress, dir, record: wait.record,
    store: `${dir}/decisions.json`,
    snapshot: `${dir}/decisions.handoff.json`,
  };
}

function run(f, options = {}) {
  const { acked, children = [f.child], mask, scriptsDir } = options;
  const host = options.host ?? fixtureHost;
  const args = ['observe', '--input', '-', '--host-for-test', host,
    '--json'];
  return cli('relay-facts', args, {
    stateDir: f.root, ownerId, now, children, ...(acked && { acked }),
  }, f.scratch, mask, scriptsDir);
}

function childHandoff(f, step = ownerStep, tracker) {
  return cli('handoff-check',
    ['check', '--input', '-', '--decisions', f.store, '--json'], {
      hold: { record: f.record, step, grants: [] },
      decisions: [decision],
      ...(tracker && { tracker }),
    });
}

const canonical = (value) => {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  const entries = Object.keys(value).sort().map((key) =>
    `${JSON.stringify(key)}:${canonical(value[key])}`);
  return `{${entries.join(',')}}`;
};

function writeSnapshot(f, snapshot) {
  writeFileSync(f.snapshot, JSON.stringify(snapshot), { mode: 0o600 });
}

// Snapshot interface fixture for isolated checks on the pinned base.
// The real-producer cases never use this fixture.
function snapshotFixture(f, { step = ownerStep, tracker = null } = {}) {
  const result = cli('decision-record',
    ['record', '--file', f.store, '--input', '-', '--json'],
    { decisions: [decision] });
  expect(result.code).toBe(0);
  const snapshot = {
    schemaVersion: 1, runId: f.record.runId, step, grants: [], tracker,
    recordSha256: new Bun.CryptoHasher('sha256')
      .update(canonical(f.record)).digest('hex'),
    decisions: [{ id: decision.id, revision: decision.revision }],
    grantsAuthority: false,
  };
  writeSnapshot(f, snapshot);
  return snapshot;
}

function gap(result) {
  expect(result).toMatchObject({
    code: 2, out: {
      gaps: [expect.stringContaining('child')],
      recoveryWake: true, post: false, grantsAuthority: false,
      payload: { cards: [], screens: [], bounced: [] },
    },
  });
}

function routed(result, route, reason) {
  const bounced = route === 'bounce';
  const carded = route === 'card';
  expect(result).toMatchObject({
    code: bounced || carded ? 2 : 0,
    out: {
      schemaVersion: 1, tool: 'relay-facts', mode: 'observe',
      terms: [{ term: 'observations', state: 'pass' }, {
        term: 'routing', state: bounced || carded ? 'fail' : 'pass',
      }],
      grantsAuthority: false, gaps: [], recoveryWake: false, post: true,
    },
  });
  const { screens, bounced: bounces, cards } = result.out.payload;
  expect(screens).toHaveLength(1);
  expect(screens[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(screens[0]).toMatchObject({
    child: threadId,
    screen: {
      work: 'sample-flow@first', host: fixtureHost, next: 'Check flow',
    },
  });
  expect(bounces).toHaveLength(bounced ? 1 : 0);
  expect(cards).toHaveLength(carded ? 1 : 0);
  if (bounced) {
    expect(bounces[0]).toMatchObject({
      child: threadId, decision: reason,
    });
    expect(screens[0].screen.wait).toContain('hold irreversible:owner');
  }
  if (carded) {
    expect(cards[0]).toMatchObject({
      owner: 'owner',
      items: [{ number: 1, runId, code: 'irreversible' }],
    });
    expect(cards[0].items[0].options[0].recommended).toBe(true);
  }
  expect(result.stdout).not.toContain(secret);
}

test('help names inputs, freshness, files, services and exit codes',
  () => {
    const { code, stdout } = cli('relay-facts', ['--help']);
    expect(code).toBe(0);
    for (const word of [
      '--input', '--json', 'stateDir', 'workspace', 'decisions.json',
      'decisions.handoff.json', 'wait-record.js', 'handoff-check.js',
      'GitHub', 'Freshness', 'Exit codes', 'grantsAuthority:false',
      '--host-for-test', 'workflows never pass it',
    ]) expect(stdout).toContain(word);
  });

test('invalid CLI input exits 1 without leaking its contents', () => {
  for (const input of [
    Buffer.from([0xff]), { secret },
    { stateDir: '/tmp/../tmp', ownerId, now, children: [] },
  ]) {
    const args = ['observe', '--input', '-'];
    const result = cli('relay-facts', args, input);
    expect(result.code).toBe(1);
    expect(result.stdout).not.toContain(secret);
  }
});

test('the test host seam still verifies the recorded host', () => {
  const f = fixture();
  routed(run(f), 'screen');
  gap(run(f, { host: 'io' }));
  expect(run(f, { host: 'unknown-host' }).code).toBe(1);
});

const stateValues = ['pass', 'fail', 'unknown', 'n/a'];
const expectedRoutes = new Map([
  ['pass n/a pass n/a', 'reversible-step'],
  ['pass n/a pass pass', 'reversible-step'],
  ['pass unknown pass n/a', 'tracker'],
  ['pass unknown pass pass', 'tracker'],
  ['fail n/a pass n/a', 'card'],
  ['fail n/a pass pass', 'card'],
  ['fail unknown pass n/a', 'tracker'],
  ['fail unknown pass pass', 'tracker'],
]);

for (const hold of stateValues) {
  for (const tracker of stateValues) {
    for (const record of stateValues) {
      for (const forge of stateValues) {
        const key = [hold, tracker, record, forge].join(' ');
        const expected = expectedRoutes.get(key) ?? 'gap';
        test(`recheck states ${key} route to ${expected}`, () => {
          const holdCode = hold === 'pass' ? null : 'irreversible';
          const terms = [
            { term: 'hold', state: hold, evidence: { holdCode } },
            { term: 'tracker', state: tracker, evidence: {
              missing: `tracker read of ${expectTracker}`,
            } },
            { term: 'record', state: record },
            { term: 'forge', state: forge },
          ];
          const trackerExpect = tracker === 'unknown'
            ? expectTracker : null;
          const result = handoffRoute(
            terms, 'irreversible', trackerExpect);
          const actual = result.route === 'bounce'
            ? result.reason : result.route;
          expect(actual).toBe(expected);
        });
      }
    }
  }
}

test('tracker unknown without matching missing-receipt evidence gaps',
  () => {
    const terms = [
      { term: 'hold', state: 'fail',
        evidence: { holdCode: 'irreversible' } },
      { term: 'tracker', state: 'unknown',
        evidence: { reason: 'helper could not start' } },
      { term: 'record', state: 'pass' },
      { term: 'forge', state: 'n/a' },
    ];
    expect(handoffRoute(terms, 'irreversible', expectTracker).route)
      .toBe('gap');
  });

// The copied entry points inject a launch error or an actual short
// subprocess timeout. The remaining helpers load the installed sources.
function faultScripts(f, tool, fault) {
  const dir = `${f.root}/scripts`;
  mkdirSync(dir, { mode: 0o700 });
  const inject = `
const originalSpawn = Bun.spawnSync;
Bun.spawnSync = (first, options) => {
  const cmd = Array.isArray(first) ? first : first.cmd;
  if (!cmd[2]?.endsWith('/${tool}.js')) {
    return originalSpawn(first, options);
  }
  if (${JSON.stringify(fault)} === 'launch') throw Error('fixture');
  return originalSpawn([process.execPath, '-e', 'Bun.sleepSync(1000)'],
    { timeout: 25, stdout: 'pipe', stderr: 'pipe' });
};
`;
  for (const name of readdirSync(scripts)) {
    const source = `${scripts}/${name}`;
    const dest = `${dir}/${name}`;
    if (['relay-facts.js', 'handoff-check.js'].includes(name)) {
      writeFileSync(dest, inject + readFileSync(source, 'utf8'));
    } else symlinkSync(source, dest);
  }
  return dir;
}

for (const tool of ['wait-record', 'handoff-check', 'hold-check',
  'decision-record', 'forge-collect', 'decision-card']) {
  for (const fault of ['launch', 'timeout']) {
    test(`${tool} ${fault} failure wakes the owner`, () => {
      const pr = tool === 'forge-collect';
      const f = fixture({ hold: 'irreversible:owner', pr });
      const step = pr
        ? { ...readStep, target: { repo, pr: 7 } } : ownerStep;
      snapshotFixture(f, { step });
      const scriptsDir = faultScripts(f, tool, fault);
      const result = run(f, { scriptsDir });
      if (tool !== 'decision-card') {
        gap(result);
        return;
      }
      expect(result).toMatchObject({
        code: 2, out: { recoveryWake: true,
          gaps: ['child decision card is unknown'],
          payload: { cards: [], bounced: [] } },
      });
    });
  }
}

for (const status of [false, true]) {
  for (const handoff of [false, true]) {
    for (const record of [false, true]) {
      const expected = status === handoff && record;
      const name =
        `status ${status}, handoff ${handoff}, record ${record}`;
      test(name, () => {
        const hold = status ? 'irreversible:owner' : '-';
        const f = fixture({ hold });
        if (handoff) snapshotFixture(f);
        if (!record) unlinkSync(f.progress);
        const result = run(f);
        if (expected) routed(result, status ? 'card' : 'screen');
        else gap(result);
      });
    }
  }
}

for (const mask of ['002', '022', '077']) {
  test(`umask ${mask} keeps screen, card and bounce`, () => {
    const f = fixture({ hold: 'irreversible:owner' });
    snapshotFixture(f);
    const saved = readFileSync(f.store);
    routed(run(f, { mask }), 'card');
    snapshotFixture(f, { tracker: { expect: expectTracker } });
    routed(run(f, { mask }), 'bounce', 'tracker');
    f.child.statusLine = line();
    unlinkSync(f.snapshot);
    routed(run(f, { mask }), 'screen');
    expect(readFileSync(f.store)).toEqual(saved);
    expect(statSync(f.store).mode & 0o777).toBe(0o600);
    expect(readdirSync(f.dir).sort()).toEqual([
      'decisions.json', 'progress.md',
    ]);
    expect(readdirSync(f.scratch)).toEqual([]);
  });
}

test('git-runs uses the native workspace and status-screen fingerprint',
  () => {
    const f = fixture({ git: true });
    const result = run(f);
    routed(result, 'screen');
    const oracle = cli('status-screen',
      ['render', '--now', now, '--input', '-', '--json'], {
        record: f.record, statusLine: f.child.statusLine,
        work: 'sample-flow@first', host: f.child.host,
        link: f.child.link,
      });
    const [screen] = result.out.payload.screens;
    expect(screen.fingerprint).toBe(oracle.out.fingerprint);
    expect(screen.screen).toEqual(oracle.out.screen);
  });

test('retries keep a key and acknowledged A B A B posts stay distinct',
  () => {
    const f = fixture();
    let acked;
    const keys = new Set();
    for (const next of ['A', 'B', 'A', 'B']) {
      f.child.statusLine = line('-', next);
      const { out } = run(f, { acked });
      expect(out.post).toBe(true);
      expect(out.next.generation).toBe(keys.size + 1);
      expect(run(f, { acked }).out.key).toBe(out.key);
      expect(out.key).toMatch(/^[a-f0-9]{64}$/);
      keys.add(out.key);
      acked = out.next;
      expect(run(f, { acked }).out).toMatchObject({
        post: false, key: null, payload: { screens: [], bounced: [] },
      });
    }
    expect(keys.size).toBe(4);
  });

test('newer stored decision revisions remain valid evidence', () => {
  const f = fixture({ hold: 'irreversible:owner' });
  snapshotFixture(f);
  const update = cli('decision-record',
    ['record', '--file', f.store, '--input', '-', '--json'], {
      decisions: [
        { ...decision, revision: 'later', supersedes: 'first' },
      ],
    });
  expect(update.code).toBe(0);
  const result = run(f);
  routed(result, 'card');
  expect(result.out.payload.evidence[0].decisions).toEqual([
    { id: decision.id, revision: 'later', state: 'open' },
  ]);
});

for (const [name, tamper] of [
  ['edited Wait', (f) => {
    const old = readFileSync(f.progress, 'utf8');
    writeFileSync(f.progress, old.replace('Check flow', 'Check again'));
  }],
  ['swapped run', (f, s) => writeSnapshot(f, { ...s, runId: 'wrong' })],
  ['missing step', (f, s) => {
    writeSnapshot(f, { ...s, step: undefined });
  }],
  ['rejected step', (f, s) => writeSnapshot(f, { ...s, step: {} })],
  ['rejected grants', (f, s) => {
    writeSnapshot(f, { ...s, grants: [123] });
  }],
  ['rejected step with tracker', (f, s) => writeSnapshot(f, {
    ...s, step: {}, tracker: { expect: expectTracker },
  })],
  ['disagreeing hold code', (f) => {
    f.child.statusLine = line('consent:owner');
  }],
  ['disagreeing hold code with tracker', (f, s) => {
    f.child.statusLine = line('consent:owner');
    writeSnapshot(f, { ...s, tracker: { expect: expectTracker } });
  }],
  ['removed decisions', (f) => unlinkSync(f.store)],
  ['future revision', (f, s) => writeSnapshot(f, {
    ...s, decisions: [{ id: decision.id, revision: 'next' }],
  })],
  ['snapshot symlink', (f) => {
    renameSync(f.snapshot, `${f.snapshot}.bak`);
    symlinkSync(`${f.snapshot}.bak`, f.snapshot);
  }],
  ['store symlink', (f) => {
    renameSync(f.store, `${f.store}.bak`);
    symlinkSync(`${f.store}.bak`, f.store);
  }],
  ['public snapshot', (f) => chmodSync(f.snapshot, 0o644)],
  ['unsafe directory', (f) => chmodSync(f.dir, 0o777)],
  ['injected receipt', (f, s) => writeSnapshot(f, {
    ...s,
    tracker: { expect: expectTracker, receipt: { quote: secret } },
  })],
  ['injected tracker age', (f, s) => writeSnapshot(f, {
    ...s, tracker: { expect: expectTracker, maxAgeSeconds: 900 },
  })],
  ['injected tracker account', (f, s) => writeSnapshot(f, {
    ...s, tracker: {
      expect: expectTracker, accounts: { personal: 'sample-owner' },
    },
  })],
  ['duplicate snapshot key', (f) => {
    const old = readFileSync(f.snapshot, 'utf8');
    writeFileSync(f.snapshot, `{"step":null,${old.slice(1)}`);
  }],
  ['malformed UTF-8 snapshot', (f) => {
    writeFileSync(f.snapshot, Buffer.from([0xff]));
  }],
]) {
  test(`${name} triggers owner recovery and never makes a card`, () => {
    const f = fixture({ hold: 'irreversible:owner' });
    const snapshot = snapshotFixture(f);
    tamper(f, snapshot);
    gap(run(f));
  });
}

test('busy or unknown siblings defer cards, then holds batch by owner',
  () => {
    const first = fixture({ hold: 'irreversible:owner' });
    const second = fixture({
      hold: 'irreversible:owner', thread: 'thread-sibling',
    });
    const dir = `${first.root}/runs/sibling`;
    renameSync(second.dir, dir);
    snapshotFixture(first);
    snapshotFixture({
      ...second, store: `${dir}/decisions.json`,
      snapshot: `${dir}/decisions.handoff.json`,
    });
    const children = [first.child, second.child];
    for (const state of ['running', null]) {
      first.child.state = second.child.state = state;
      const { out } = run(first, { children });
      expect(out.payload.cards).toHaveLength(0);
    }
    first.child.state = second.child.state = 'completed';
    const result = run(first, { children });
    expect(result.out.payload.cards).toMatchObject([
      { owner: 'owner', items: [{ number: 1 }, { number: 2 }] },
    ]);
  });

const expiredReceipt = () => ({
  system: 'github', via: 'gh', account: 'sample-owner',
  scope: 'personal',
  item: { id: '7', url: `https://github.com/${repo}/issues/7`,
    updatedAt: '2020-01-01T00:00:00Z' },
  readAt: '2020-01-01T00:00:00Z', complete: true,
  links: [`https://github.com/${repo}/issues/7`],
});

for (const [name, step, tracker, route, reason] of [
  ['typed read', readStep, null, 'bounce', 'reversible-step'],
  ['typed read with tracker', readStep, { expect: expectTracker },
    'bounce', 'tracker'],
  ['missing tracker', ownerStep, { expect: expectTracker },
    'bounce', 'tracker'],
  ['owner hold', ownerStep, null, 'card'],
  ['expired tracker', ownerStep, {
    expect: expectTracker, receipt: expiredReceipt(),
    maxAgeSeconds: 900, accounts: { personal: 'sample-owner' },
  }, 'bounce', 'tracker'],
]) {
  test(`real producers: ${name} reaches the parent route`, () => {
    const f = fixture({ hold: 'irreversible:owner' });
    const result = childHandoff(f, step, tracker);
    expect(result.out.terms.find(({ term }) => term === 'record').state)
      .toBe('pass');
    if (name === 'expired tracker') {
      const terms = result.out.terms;
      const check = terms.find((row) => row.term === 'tracker');
      expect(check.state).toBe('fail');
    }
    expect(existsSync(f.snapshot)).toBe(true);
    const saved = [readFileSync(f.store), readFileSync(f.snapshot)];
    if (tracker) {
      expect(JSON.parse(saved[1].toString()).tracker)
        .toEqual({ expect: expectTracker });
    }
    routed(run(f), route, reason);
    const after = [readFileSync(f.store), readFileSync(f.snapshot)];
    expect(after).toEqual(saved);
    expect(readdirSync(f.scratch)).toEqual([]);
  });
}

// A sibling in the same state directory, so that its status and work state can change between ticks.
function sibling(f, next, state) {
  const thread = 'thread-sibling';
  const link = `t3-thread://env-sample/${thread}`;
  const owner = { host: 'io', environmentId: 'env-sample', threadId: thread, threadLink: link };
  const { out: wait } = cli('wait-record', ['build', '--input', '-', '--json'], {
    ...f.record, schemaVersion: undefined, runId: `run:${thread}`, owner, cleanupOwner: owner,
  });
  const dir = `${f.root}/runs/sibling`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(`${dir}/progress.md`, `Driver: ${thread}\n\n${wait.section}`, { mode: 0o600 });
  return { threadId: thread, runId: `run:${thread}`, host: 'io', link, statusLine: line('-', next), state };
}

test('a deferred card keeps its delivered digest, so settle, busy, settle delivers it once', () => {
  const f = fixture({ hold: 'irreversible:owner' });
  expect(childHandoff(f).code).toBe(2);
  const first = run(f, { children: [f.child, sibling(f, 'Step one', 'idle')] });
  expect(first.out.payload.cards).toHaveLength(1);
  const busy = run(f, { acked: first.out.next, children: [f.child, sibling(f, 'Step two', 'running')] });
  expect(busy.out.payload.cards).toEqual([]);
  expect(busy.out.next.cards).toBe(first.out.next.cards);
  const settled = run(f, { acked: busy.out.next, children: [f.child, sibling(f, 'Step two', 'idle')] });
  expect(settled.out.payload.cards).toEqual([]);
});
