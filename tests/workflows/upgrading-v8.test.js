import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';
import { laneVote, voted } from './lane-vote-fixture.js';
import { createFakeT3 } from './t3-review-fixture.js';

// Set UPGRADE_V8_BEFORE_ROOT to an extracted git archive of v7.0.0 to replay the old inputs.
const root = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const before = process.env.UPGRADE_V8_BEFORE_ROOT;
const guide = readFileSync(`${root}/docs/upgrading-v8.md`, 'utf8');
const scripts = 'skills/axstack/scripts';
const url = 'https://github.com/example/repo/pull/7';
const write = (dir, name, value) => writeFileSync(`${dir}/${name}`, JSON.stringify(value));
const scratch = () => makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/upgrade-v8-`);

function run(dir, argv, pathPrefix = '') {
  const { exitCode, stdout, stderr } = Bun.spawnSync(argv, {
    cwd: dir, env: { HOME: dir, PATH: pathPrefix ? `${pathPrefix}:/usr/bin:/bin` : '/usr/bin:/bin', TMPDIR: dir, GIT_CONFIG_NOSYSTEM: '1' },
  });
  return { code: exitCode, out: stdout.toString(), err: stderr.toString() };
}

function check(result, code) {
  expect(result.code, result.err || result.out).toBe(code);
  return result.out;
}

function bun(dir, tree, script, ...args) {
  return run(dir, [process.execPath, '--no-env-file', `${tree}/${script}`, ...args]);
}

function example(dir, tree, id, command, vars = {}, pathPrefix = '') {
  const marker = '```sh case=' + id + '\n';
  const snippet = guide.split(marker)[1]?.split('\n```')[0];
  expect(snippet).toBe(command);
  // Only the fixed argv declared by the test runs. The guide never executes as shell.
  const [runner, ...words] = command.split(' ');
  const [script, ...args] = runner === 'bun' ? words : ['bin/axstack-entry.js', ...words];
  return run(dir, [process.execPath, '--no-env-file', `${tree}/${script}`, ...args.map(word => vars[word] ?? word)], pathPrefix);
}

const ticket = {
  id: 'update-greeting', revision: 'v1', source: 'spec',
  outcome: 'Update the greeting', owner: 'Example owner', target: 'Example app',
  falseSuccess: 'The old greeting remains', paths: ['greeting.txt'], testPaths: ['greeting.txt'],
  acceptanceChecks: ['Check the greeting'], evidence: ['Test output'],
  requirementIds: ['greeting'], exclusions: [], dependencies: [],
};

test('PR facts holds an otherwise green v7 snapshot until both proofs pass', () => {
  const dir = scratch();
  const git = (...args) => check(run(dir, ['git', '-c', 'user.name=Fixture', '-c',
    'user.email=fixture@example.invalid', ...args]), 0).trim();
  git('init', '-q');
  git('commit', '-qm', 'chore: start fixture', '--allow-empty');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(`${dir}/greeting.txt`, 'Hello\n');
  git('add', 'greeting.txt');
  git('commit', '-qm', 'feat: add greeting');
  const head = git('rev-parse', 'HEAD');
  const { digest } = JSON.parse(check(bun(dir, root, `${scripts}/review-packet.js`,
    '--repo', '.', '--base', base, '--head', head), 0));
  const t3 = createFakeT3(dir);
  const reviewId = t3.putThread({ id: 'thread-v8-review', base, head, digest, model: 'claude-opus-5-6' });
  const pr = { url, headRefOid: head, baseRefOid: base, authorLabs: ['openai'], unresolvedThreads: 0,
    checks: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  };
  const evidence = {
    reviews: [reviewId],
    entrypoints: [{ subsystem: 'greeting', paths: ['greeting.txt'], entrypoint: { path: 'greeting.txt', line: 1 },
      tests: [{ path: 'greeting.txt', start: 1, end: 1 }], command: 'check greeting', result: { head, exitCode: 0 } }],
    isolation: { groups: [] },
  };
  const facts = (tree, code) => JSON.parse(check(example(dir, tree, 'pr-facts',
    'axstack pr facts --repo . --base "$BASE" --head "$HEAD" --pr-file pr.json --evidence evidence.json --effect below-staging --json',
    { '"$BASE"': base, '"$HEAD"': head }, t3.binDir), code)).terms;
  if (before) {
    const { reviews: _, ...legacyEvidence } = evidence;
    write(dir, 'pr.json', {
      ...pr,
      comments: [{ body: `<!-- axstack-review r=1 sha=${head} lab=anthropic base=${base} scope=full digest=${digest} -->` }],
    });
    write(dir, 'evidence.json', {
      ...legacyEvidence,
      logicalScope: { digest, run: 'fixture-sweep', status: 'completed', provider: 'claudeAgent',
        model: 'claude-haiku-5-5', effort: 'medium', verdict: 'one', splitPoints: [], reason: 'One greeting' },
    });
    facts(before, 0);
  }
  write(dir, 'pr.json', pr);
  write(dir, 'evidence.json', evidence);
  const blocked = entries => Object.fromEntries(Object.entries(entries)
    .filter(([, { status }]) => status === 'unknown' || status === 'fail').map(([name, { status }]) => [name, status]));
  expect(blocked(facts(root, 2))).toEqual({ 'ci-fresh': 'unknown', 'outside-review': 'unknown', lane: 'unknown' });

  const ticketWithProof = {
    ...ticket,
    proof: [{ requirement: 'greeting', name: 'Update greeting', kinds: ['bug-fix'], expected: 'Greeting shows Hello' }],
  };
  write(dir, 'evidence.json', { ...evidence, ticket: ticketWithProof, laneVote: laneVote() });
  expect(blocked(facts(root, 2))).toEqual({ 'ci-fresh': 'unknown' });
  const latest = { workflow: 'ci', event: 'pull_request', id: 8, attempt: 2, headSha: head, testedBaseSha: base };
  write(dir, 'pr.json', { ...pr, baseTipOid: base, ciRunsTruncated: false,
    ciRuns: [{ ...latest, testedBaseSha: head }] });
  expect(blocked(facts(root, 2))).toEqual({ 'ci-fresh': 'fail' });
  write(dir, 'pr.json', { ...pr, baseTipOid: base, ciRunsTruncated: false, ciRuns: [latest] });
  const terms = facts(root, 0);
  expect([terms['ci-fresh'].status, terms.lane.status]).toEqual(['pass', 'pass']);
});

test('ticket admission and changed-path checks require a lane vote', () => {
  const dir = scratch();
  const { source, ...legacyTicket } = ticket;
  const legacy = { acceptedRevision: ticket.revision, requirements: ticket.requirementIds, glossary: [],
    proposedTerms: [], tickets: [legacyTicket] };
  write(dir, 'map.json', legacy);
  const designDiagram = check(bun(dir, root, `${scripts}/ticket-check.js`, 'map.json', '--mermaid'), 0);
  write(dir, 'map.json', { ...legacy, designDiagram });
  writeFileSync(`${dir}/changed.txt`, 'greeting.txt\n');
  const admit = tree => example(dir, tree, 'ticket-map', `bun ${scripts}/ticket-check.js map.json`);
  const changed = tree => bun(dir, tree, `${scripts}/ticket-check.js`, 'map.json',
    '--ticket', ticket.id, '--changed', 'changed.txt');
  if (before) {
    check(admit(before), 0);
    check(changed(before), 0);
  }
  for (const result of [admit(root), changed(root)]) {
    check(result, 1);
    expect(result.err).toContain('lane vote "update-greeting": missing summary');
  }
  const map = voted({ ...legacy, designDiagram, tickets: [{ ...legacyTicket, source }] });
  write(dir, 'map.json', map);
  check(admit(root), 0);
  check(changed(root), 0);
});

test('the v7 spec overview passes after adding its state and sequence views', () => {
  const dir = scratch();
  const view = (title, config, body) => `## ${title}\n\nThe ${title} view explains the greeting.\n\n`
    + `~~~mermaid\n---\nconfig:\n${config}\n---\n${body}\n~~~\n\n`;
  const elk = '  layout: elk';
  const overview = view('Containers', `${elk}\n  flowchart:\n    nodeSpacing: 90\n    rankSpacing: 110`,
    'flowchart TB\n  accTitle: Greeting\n  accDescr: The reader opens the greeting.\n'
    + '  subgraph App\n    R["Reader (service)"]\n    G["Greeting (file)"]\n  end\n  R -->|opens| G');
  const state = view('State', elk,
    'stateDiagram-v2\n  accTitle: Greeting states\n  accDescr: A greeting becomes ready.\n  Draft --> Ready');
  const sequence = view('Sequence', '  sequence:\n    actorMargin: 50\n    messageMargin: 42',
    'sequenceDiagram\n  accTitle: Greeting request\n  accDescr: The reader asks for a greeting.\n'
    + '  Reader->>App: Read\n  alt Ready\n    App-->>Reader: Hello\n  else Missing\n    App-->>Reader: Retry\n  end');
  const validate = tree => example(dir, tree, 'spec', `bun ${scripts}/ticket-check.js --spec spec.md`);
  writeFileSync(`${dir}/spec.md`, overview);
  if (before) check(validate(before), 0);
  const result = validate(root);
  check(result, 1);
  expect(result.err).toContain('Missing state diagram');
  expect(result.err).toContain('Missing sequence diagram');
  writeFileSync(`${dir}/spec.md`, overview + state + sequence);
  check(validate(root), 0);
});

test('saved forge reads need a check start time', () => {
  const dir = scratch();
  const head = 'a'.repeat(40);
  const page = (nodes = []) => ({ pageInfo: { hasNextPage: false }, nodes });
  const checkRun = { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' };
  const response = { data: { repository: { pullRequest: {
    number: 7, headRefOid: head, baseRefOid: 'b'.repeat(40), baseRefName: 'main', body: 'Example',
    state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null,
    isMergeQueueEnabled: false, autoMergeRequest: null, mergeQueueEntry: null,
    reviewRequests: page(), reviews: page(), comments: page(), reviewThreads: page(),
    commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { contexts: page([checkRun]) } } }] },
  } } } };
  const save = () => write(dir, 'forge.json', { pullRequest: response, recheck: response });
  const collect = (tree, code) => JSON.parse(check(example(dir, tree, 'forge-collect',
    `bun ${scripts}/forge-collect.js collect --input forge.json --json`), code));
  save();
  if (before) expect(collect(before, 0).prFile.checks).toHaveLength(1);
  const held = collect(root, 2);
  expect(held.blockers).toEqual(['checks']);
  expect(held.prFile.checks).toBeNull();
  checkRun.startedAt = '2026-12-19T10:00:00Z';
  save();
  expect(collect(root, 0).prFile.checks).toMatchObject([{ name: 'ci', conclusion: 'SUCCESS' }]);
});

test('typed wait facts build with the observed native dependency ID', () => {
  const dir = scratch();
  const at = '2026-12-19T10:00:00Z';
  const owner = { host: 'io', environmentId: 'env-1', threadId: 'thr-1', threadLink: 't3-thread://thr-1' };
  const facts = { recordType: 'waiting-turn', runId: 'run-B', recordedAt: at, conditionId: 'condition',
    waitKind: 'active-worker', diagnosis: 'none', pause: false,
    dependency: { kind: 'delegated-tasks', id: 'task-1', evidence: ['record.md'], pr: null },
    owner, lastMeaningfulProgress: { at, evidence: 'record.md' },
    authority: { scope: 'Greeting', evidence: 'record.md' },
    nextAction: { action: 'Read worker status', mode: 'read-only', evidence: 'record.md' },
    wake: { mechanism: 'native-event', id: 'task-1', scope: 'delegated task' }, nextEligibleCheck: null,
    lifetime: { scope: 'run', expiresAt: '2026-12-20T10:00:00Z' }, cleanupOwner: owner,
  };
  const build = (tree, code) => JSON.parse(check(example(dir, tree, 'wait-record',
    `bun ${scripts}/wait-record.js build --input wait.json --json`), code));
  write(dir, 'wait.json', facts);
  if (before) expect(build(before, 0).record.dependency.id).toBe('task-1');
  expect(build(root, 2)).toMatchObject({ ok: false, record: null, grantsAuthority: false });
  facts.wake.id = facts.dependency.id = 'node:delegated-task:task-1';
  write(dir, 'wait.json', facts);
  expect(build(root, 0)).toMatchObject({ ok: true, record: { dependency: facts.dependency }, grantsAuthority: false });
});
