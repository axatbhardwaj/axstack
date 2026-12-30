import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const now = '2026-01-02T03:04:05Z';

function run(entry, args, options = {}) {
  const script = fileURLToPath(new URL('../runtime/' + entry, import.meta.url));
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    ...options,
  });
  assert.ifError(error);
  return { status, stdout, stderr };
}

function fixtureDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-tickets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixtures(t) {
  const dir = fixtureDir(t);
  return (name, value) => {
    const path = join(dir, name);
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    return path;
  };
}

function ticketMap() {
  const requirements = ['record-request', 'read-result'];
  const tickets = [
    { id: 'record', requirement: requirements[0], action: 'save' },
    { id: 'results', requirement: requirements[1], action: 'read' },
  ].map(({ id, requirement, action }) => ({
    id,
    revision: 'first-draft',
    kind: 'concept',
    actions: [action],
    outcome: 'Support ' + requirement,
    owner: 'Example owner',
    target: 'Node CLI',
    falseSuccess: 'The result lacks its expected value.',
    acceptanceChecks: ['Check the expected output.'],
    exclusions: [],
    evidence: ['CLI test report'],
    requirementIds: [requirement],
    dependencies: [],
    paths: [`src/${id}/**`],
    testPaths: [`src/${id}/cli.test.mjs`],
    proof: [{ requirement, name: 'CLI test', kinds: ['endpoint'], expected: 'Expected value is present.' }],
  }));
  return {
    acceptedRevision: 'first-draft',
    requirements,
    glossary: [],
    proposedTerms: [],
    tickets,
    laneVotes: Object.fromEntries(tickets.map(({ id }) => [id, {
      summary: 'Ship the command. Without a check, callers may see incomplete results.',
      votes: ['gemini-helium', 'claude-sonnet-5-6', 'gpt-6.2-sol'].map((model, index) => ({
        model, run: `fixture-${id}-${index}`, needed: true, lane: 'normal',
      })),
    }])),
  };
}

function checkTicketMap(t) {
  const file = fixtures(t);
  const draft = ticketMap();
  const diagram = run('tickets/check.mjs', [file('map.json', draft), '--mermaid']);
  assert.equal(diagram.status, 0, diagram.stderr);
  assert.match(diagram.stdout, /flowchart TB/);
  draft.designDiagram = diagram.stdout.trimEnd();
  return {
    draft, file,
    check: (...args) => run('tickets/check.mjs', [file('map.json', draft), ...args]),
  };
}

test('ticket check admits a map with a rendered diagram, proof and votes', (t) => {
  const { check } = checkTicketMap(t);
  const result = check();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Checked 2 tickets, 2 accepted requirements/);
});

test('ticket check rejects nested path ownership', (t) => {
  const { check, draft } = checkTicketMap(t);
  draft.tickets[1].paths = ['src/record/results/**'];
  draft.tickets[1].testPaths = ['src/record/results/cli.test.mjs'];
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /path .* nests with /);
});

test('ticket check rejects dependency cycles', (t) => {
  const { check, draft } = checkTicketMap(t);
  draft.tickets[0].dependencies = ['results'];
  draft.tickets[1].dependencies = ['record'];
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /dependency cycle: "record" -> "results" -> "record"/);
});

test('ticket check rejects missing proof for a requirement', (t) => {
  const { check, draft } = checkTicketMap(t);
  delete draft.tickets[0].proof;
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /requirement "record-request" has no proof entry/);
});

test('ticket check holds for invalid or rejected lane votes', (t) => {
  const { check, draft } = checkTicketMap(t);
  const { votes } = draft.laneVotes.record;
  const [first, second, third] = votes;
  votes[1] = { ...second, run: first.run };
  const duplicate = check();
  assert.equal(duplicate.status, 1, duplicate.stderr);
  assert.match(duplicate.stderr, /lane vote "record": votes\[1\] needs its own T3 run/);

  votes[1] = { ...second, needed: false };
  third.needed = false;
  const rejected = check();
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /lane vote "record": drop, because no majority sees a need/);
});

test('ticket check rejects a stale design diagram after the revision changes', (t) => {
  const { check, draft } = checkTicketMap(t);
  draft.acceptedRevision = 'second-draft';
  for (const ticket of draft.tickets) ticket.revision = draft.acceptedRevision;
  const result = check();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /designDiagram does not match the generated diagram/);
});

test('ticket change check admits owned paths and rejects a rename outside scope', (t) => {
  const { check, file } = checkTicketMap(t);
  const changed = (paths) => check('--ticket', 'record', '--changed', file('changes.txt', paths));

  const owned = changed('M\tsrc/record/cli.mjs\n');
  assert.equal(owned.status, 0, owned.stderr);
  assert.match(owned.stdout, /Ticket record owns 1 changed paths?\./);

  const outside = changed('R100\tsrc/record/cli.mjs\tsrc/results/cli.mjs\n');
  assert.equal(outside.status, 1, outside.stderr);
  assert.match(outside.stderr, /changed path "src\/results\/cli\.mjs" is outside ticket "record"/);
});

test('ticket check rejects deferred proof when the named ticket does not prove it', (t) => {
  const { check, draft } = checkTicketMap(t);
  const [proof] = draft.tickets[0].proof;
  proof.laterPr = 'missing-ticket';
  const missing = check();
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /laterPr must be the exact id of another ticket in this map/);

  proof.laterPr = 'results';
  const unproven = check();
  assert.equal(unproven.status, 1, unproven.stderr);
  assert.match(unproven.stderr, /requirement "record-request": ticket "results" must prove it itself/);
});

const specSections = [
  `## Containers

The command sends a result to the store.

~~~mermaid
---
config:
  layout: elk
  flowchart:
    nodeSpacing: 60
    rankSpacing: 60
---
flowchart TB
accTitle: Result containers
accDescr: The command writes to the store.
subgraph app[Result tool]
  cli["Command (CLI)"] -->|Writes| store["Store (JSON)"]
end
~~~`,
  `## States

A result moves from pending to saved.

~~~mermaid
---
config:
  layout: elk
---
stateDiagram-v2
accTitle: Result states
accDescr: Pending results become saved.
Pending --> Saved
~~~`,
  `## Sequence

The store responds with success or an error.

~~~mermaid
---
config:
  sequence:
    actorMargin: 60
    messageMargin: 60
---
sequenceDiagram
accTitle: Result sequence
accDescr: The store acknowledges or rejects the write.
participant CLI
participant Store
CLI->>Store: Write result
alt Saved
  Store-->>CLI: Acknowledge
else Failed
  Store-->>CLI: Report error
end
~~~`,
];

test('spec check renders all three diagrams and rejects missing or invalid diagrams', (t) => {
  const file = fixtures(t);
  const check = (source) => run('tickets/check.mjs', ['--spec', file('spec.md', source)]);
  const source = specSections.join('\n\n');
  const valid = check(source);
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /Spec diagram ok\./);

  const missing = check(specSections.slice(0, 2).join('\n\n'));
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /Missing sequence diagram/);

  const invalid = check(source.replace('Pending --> Saved', 'Pending -->'));
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /state diagram: Pele parse\/render failure/);
});

test('ticket budget counts real tokens and enforces the provider ceiling', (t) => {
  const file = fixtures(t);
  const input = file('note.md', 'hello world');
  for (const [limit, status] of [[2, 0], [1, 2]]) {
    const result = run('tickets/budget.mjs', ['owner', input], {
      env: { ...process.env, AXSTACK_CONTEXT_TOKEN_LIMIT: String(limit) },
    });
    assert.equal(result.status, status, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { unit: 'owner', count: 2, limit });
  }
});

test('brief binds the inputs and rejects grants wider than its parent', (t) => {
  const file = fixtures(t);
  const spec = 'Record the result.\n';
  const map = JSON.stringify(ticketMap());
  const args = [
    'brief', '--spec', 'record-result', '--rev', 'first-draft',
    '--spec-file', file('spec.md', spec), '--map', file('map.json', map), '--base', 'a'.repeat(40),
    '--env', 'example-environment', '--project', 'example-project', '--source', 't3-thread://example',
    '--authority-file', file('authority.txt', 'Implement within the ticket paths.\n'),
  ];
  const grant = ['--grant', 'Read fixtures'];
  const parent = run('brief/fleet.mjs', [...args, ...grant, '--exclude', 'Publish results']);
  assert.equal(parent.status, 0, parent.stderr);
  const digest = (text) => createHash('sha256').update(text).digest('hex');
  assert.ok(parent.stdout.includes('- spec sha256: ' + digest(spec)));
  assert.ok(parent.stdout.includes('- map sha256: ' + digest(map)));
  assert.match(parent.stdout, /^> Implement within the ticket paths\.$/m);

  const inherited = ['--parent-brief', file('parent.txt', parent.stdout)];
  const child = run('brief/fleet.mjs', [...args, ...inherited, ...grant]);
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /^- exclude: Publish results$/m);

  const wider = run('brief/fleet.mjs', [...args, ...inherited, '--grant', 'Publish results']);
  assert.equal(wider.status, 2, wider.stderr);
  assert.match(wider.stderr, /widens parent/);
  assert.equal(wider.stdout, '');
});

function jsonReport(result, status) {
  assert.equal(result.status, status, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function termStates(report) {
  return Object.fromEntries(report.terms.map(({ term, state }) => [term, state]));
}

test('consent check holds on later owner words, expired evidence, or mismatched scope or quote', (t) => {
  const file = fixtures(t);
  const threadId = 'example-thread';
  const quote = 'You may merge example/project into dev without asking again.';
  const ownerMessage = (position, text) => ({
    position, text, visibility: 'local', sourceThreadId: threadId, itemId: `item-${position}`,
    runId: `run-${position}`, messageId: `message-${position}`, createdBy: 'user',
    creationSource: 'web', type: 'user_message', status: 'completed', title: null,
    textTruncated: false, updatedAt: now,
  });
  const input = {
    reference: {
      action: 'merge', repo: 'example/project', target: 'dev', quote,
      source: { threadId, messageId: 'message-1' },
      expiresAt: '9999-12-31T23:59:59Z',
    },
    request: { threadId, view: 'messages' },
    read: { thread: { threadId }, items: [ownerMessage(1, quote)], hasMore: false },
  };
  const check = (fixture, status) => {
    const report = jsonReport(run('brief/consent-ref.mjs', [
      'check', '--input', file('consent.json', fixture), '--json',
    ]), status);
    assert.equal(report.grantsAuthority, false);
    return termStates(report);
  };
  const passes = {
    source: 'pass', author: 'pass', quote: 'pass', scope: 'pass', expiry: 'pass', revocation: 'pass',
  };
  assert.deepEqual(check(input, 0), passes);

  const revoked = structuredClone(input);
  revoked.read.items.unshift(ownerMessage(2, 'I revoke standing consent for this merge.'));
  assert.deepEqual(check(revoked, 2), { ...passes, revocation: 'unknown' });
  for (const [change, expected] of [
    [{ expiresAt: '1970-01-01T00:00:00Z' }, { expiry: 'fail' }],
    [{ target: 'staging' }, { scope: 'unknown' }],
    [{ quote: quote + ' ' }, { quote: 'fail' }],
  ]) {
    const reference = { ...input.reference, ...change };
    assert.deepEqual(check({ ...input, reference }, 2), { ...passes, ...expected });
  }
});

function decisionStore(t) {
  const dir = fixtureDir(t);
  const path = join(dir, 'decisions.json');
  const inputPath = join(dir, 'decision-input.json');
  const previous = join(dir, 'previous.json');
  const decisions = [
    { id: 'retain-results', state: 'settled', source: 't3-thread://example/first', summary: 'Retain results' },
    { id: 'label-results', state: 'open', source: '', summary: 'Choose a result label' },
  ].map((decision) => ({ ...decision, scope: 'Result tool', revision: 'first-draft' }));
  const record = (input, status) => {
    writeFileSync(inputPath, JSON.stringify({ decisions: input }));
    return jsonReport(run('brief/decision-record.mjs', [
      'record', '--file', path, '--input', inputPath, '--json',
    ]), status);
  };
  const resume = (status) => jsonReport(run('brief/decision-record.mjs', [
    'resume', '--file', path, '--previous', previous, '--json',
  ]), status);
  return { path, decisions, record, resume };
}

test('decision record persists an owner-only batch and resumes its heads', (t) => {
  const { path, decisions, record, resume } = decisionStore(t);
  const written = record(decisions, 0);
  assert.equal(written.written, true);
  assert.deepEqual(written.added, decisions.map(({ id }) => id));
  assert.equal(statSync(path).mode & 0o777, 0o600);

  const expected = decisions.map((decision) => ({ ...decision, grantsAuthority: false }));
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { schemaVersion: 1, decisions: expected });
  const resumed = resume(0);
  assert.equal(resumed.grantsAuthority, false);
  assert.deepEqual(resumed.changed, expected.map((decision) => ({ ...decision, previousState: null })));
  const { id, state, summary } = decisions[1];
  assert.deepEqual(resumed.pending, [{ id, state, summary }]);
});

test('decision record accepts a retried batch without adding or rewriting records', (t) => {
  const { path, decisions, record } = decisionStore(t);
  assert.equal(record(decisions, 0).written, true);
  const before = readFileSync(path);
  const inode = statSync(path).ino;
  const retry = record(decisions, 0);
  assert.equal(retry.written, false);
  assert.deepEqual(retry.added, []);
  assert.deepEqual(readFileSync(path), before);
  assert.equal(statSync(path).ino, inode);
});

test('decision record rejects settling a second decision with the same source', (t) => {
  const { path, decisions, record } = decisionStore(t);
  assert.equal(record(decisions, 0).written, true);
  const before = readFileSync(path);
  const reused = { ...decisions[0], id: 'publish-results', source: `<${decisions[0].source}>` };
  const rejected = record([reused], 2);
  assert.equal(termStates(rejected).settlement, 'unknown');
  assert.equal(rejected.written, false);
  assert.deepEqual(rejected.added, []);
  assert.deepEqual(readFileSync(path), before);
});

test('decision record and resume reject a store with mode 0644', (t) => {
  const { path, decisions, record, resume } = decisionStore(t);
  assert.equal(record(decisions, 0).written, true);
  const before = readFileSync(path);
  chmodSync(path, 0o644);

  const newDecision = { ...decisions[1], id: 'archive-results' };
  const rejected = record([newDecision], 2);
  assert.equal(termStates(rejected)['file-safety'], 'fail');
  assert.equal(rejected.written, false);
  assert.deepEqual(rejected.added, []);

  const resumed = resume(2);
  assert.equal(termStates(resumed)['file-safety'], 'fail');
  assert.deepEqual(resumed.changed, []);
  assert.deepEqual(readFileSync(path), before);
  assert.equal(statSync(path).mode & 0o777, 0o644);
});

test('fleet facts holds when the cited source omits the authority quote', (t) => {
  const file = fixtures(t);
  const quote = 'Implement the ticket within the assigned paths.';
  const data = {
    observedAt: now,
    rows: [{
      id: 'example', threadId: 'worker',
      statusLine: 'axstack-status/1 spec=example@first-draft state=done prs=- wait=- hold=- next=Return proof',
      authority: { sourceThreadId: 'owner', quote },
    }],
    threads: [
      { id: 'owner', state: 'idle', messages: [quote] },
      { id: 'worker', parentId: 'owner', state: 'completed', messages: [quote] },
    ],
    prs: [], watches: [], events: [],
  };
  const check = (status) => jsonReport(run('brief/fleet.mjs', [
    'facts', '--snapshot', file('fleet.json', data), '--now', now, '--json',
  ]), status).rows[0].terms;
  const valid = check(0);
  assert.deepEqual(valid.authority, { value: 'pass', detail: 'verbatim' });

  data.threads[0].messages = ['Implement the ticket.'];
  assert.deepEqual(check(2), { ...valid, authority: { value: 'fail', detail: 'quote absent' } });
});

test('quiet check compares valid watermarks and holds on ambiguous input', async () => {
  const { compareQuietPRs } = await import('../runtime/quiet/check.mjs');
  const first = ['example/project#1', 'a'.repeat(40), now];
  const second = ['example/project#2', 'b'.repeat(40), now];
  assert.equal(compareQuietPRs([first, second], [second, first]).status, 'pass');
  assert.equal(compareQuietPRs([first], [[first[0], 'b'.repeat(40), now]]).status, 'fail');
  assert.equal(compareQuietPRs([first], [first, first]).status, 'unknown');
  assert.equal(compareQuietPRs([first], [[first[0], null, now]]).status, 'unknown');
});

test('quiet CLI holds on duplicate snapshot keys', (t) => {
  const file = fixtures(t);
  const input = file('input.json', `{"observedAt":"${now}","observedAt":"${now}"}`);
  const result = run('quiet/check.mjs', [
    '--input', input, '--continuity', file('progress.md', ''), '--now', now,
  ]);
  assert.equal(result.status, 2, result.stderr);
  const { terms } = JSON.parse(result.stdout);
  assert.equal(terms.find(({ id }) => id === 'observations').status, 'unknown');
});

function quietFixture(t) {
  const file = fixtures(t);
  const lane = {
    v: 4, schedule: 'current-schedule', captain: 'captain', project: 'project', everyMs: 1800000,
    retired: 'retired-schedule',
  };
  const thread = {
    threadId: lane.captain, projectId: lane.project, status: 'running', settled: false,
    archived: false, activeRunId: 'current-run',
  };
  const prior = '2026-01-02T03:00:00Z';
  const input = {
    observedAt: now, repository: 'example/project', login: 'example', searches: [[], []], ancestors: {
      vice: { thread: { threadId: 'vice', projectId: lane.project, parentThreadId: lane.captain,
        status: 'completed', archived: false } },
    },
    inventory: {
      args: { projectId: lane.project, includeSubagents: true },
      value: {
        threads: [thread], projectId: lane.project, currentThreadId: lane.captain, total: 1, nextCursor: null,
      },
    },
    self: {
      thread,
      recentRuns: [
        { runId: 'current-run', ordinal: 2, status: 'running', startedAt: now },
        { runId: 'prior-run', ordinal: 1, status: 'completed', startedAt: prior, completedAt: prior },
      ],
    },
    schedules: { tasks: [{
      scheduledTaskId: lane.schedule, projectId: lane.project, title: 'Review manager', enabled: true,
      boundThreadId: lane.captain, freshSession: true, sendMode: 'queue',
      schedule: { type: 'interval', everyMs: lane.everyMs },
    }] },
  };
  const holds = [];
  const check = (status) => {
    const continuity = [
      '## Lane state',
      '- Lane: ' + JSON.stringify(lane),
      '- Vice Captain: {"threadId":"vice","order":null,"state":"idle"}',
      '- Pass checkpoint: ' + JSON.stringify({
        threadId: lane.captain, runId: 'prior-run', ordinal: 1,
        checkpoint: 'genesis', workspace: 'none', recordedAt: prior,
      }),
      '- Last verified pass: null',
      '- Commanders: []',
      '- Active PR jobs and descendants: []',
      '- Pending writes: []',
      '- INCOMPLETE merge: []',
      '## Open holds',
      ...(holds.length ? holds : ['- none']),
      '## Watermarks',
      '- Quiet gate: []',
      '- Last full pass: ' + prior,
      '## Last pass',
    ].join('\n');
    return jsonReport(run('quiet/check.mjs', [
      '--input', file('quiet-input.json', input), '--continuity', file('quiet-progress.md', continuity),
      '--now', now,
    ]), status);
  };
  return { input, holds, check };
}

test('quiet CLI identifies a rival schedule, overlap, and actionable work in otherwise valid input', (t) => {
  const { input, holds, check } = quietFixture(t);
  const baseline = check(0);
  assert.deepEqual(baseline.counts, { pass: 12, fail: 0, unknown: 0 });
  const verify = (report, id, reason, evidence, unknown = []) => {
    assert.deepEqual(report.terms.filter((term) => term.status === 'fail').map((term) => term.id), [id]);
    assert.deepEqual(report.terms.filter((term) => term.status === 'unknown').map((term) => term.id), unknown);
    const failed = report.terms.find((term) => term.id === id);
    assert.equal(failed.evidence.reason, reason);
    for (const [key, value] of Object.entries(evidence)) assert.deepEqual(failed.evidence[key], value);
  };

  const { tasks } = input.schedules;
  tasks.push({ ...tasks[0], scheduledTaskId: 'retired-schedule' });
  verify(check(0), 'binding', 'competing publisher', { rivals: ['retired-schedule'] });
  tasks.pop();

  input.self.recentRuns.push({ runId: 'rival-run', ordinal: 3, status: 'queued' });
  verify(check(2), 'run-sequence', 'overlapping busy runs', {
    overlap: true, active: ['current-run', 'rival-run'],
  }, ['prior-pass']);
  input.self.recentRuns.pop();

  holds.push('- follow-up: Review is waiting for proof; resume: collect verification');
  verify(check(0), 'pending-work', 'unresolved work', { actionableHolds: 1 });
});

test('ready-idle CLI reports eligible tickets and holds on stale snapshots', () => {
  const input = {
    format: 'axstack-ready-idle-input/1',
    map: { tickets: [
      { id: 'record', dependencies: [] },
      { id: 'write-tests', dependencies: ['record'] },
      { id: 'results', dependencies: ['record'] },
      { id: 'publish', dependencies: ['results'] },
    ] },
    children: {
      format: 'axstack-children/1',
      capturedAt: now,
      children: [{ ticket: 'write-tests', role: 'reviewer', status: 'waiting' }],
    },
    merged: { format: 'axstack-merged/1', tickets: ['record'] },
  };
  const check = () => {
    const result = run('ready-idle.mjs', ['list', '--json', '--now', now], { input: JSON.stringify(input) });
    assert.equal(result.status, 2, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.grantsAuthority, false);
    return report;
  };
  assert.deepEqual(check().readyIdle, ['results']);
  input.children.capturedAt = '2026-01-02T02:00:00Z';
  const report = check();
  assert.equal(report.readyIdle, null);
  assert.equal(report.terms.find(({ term }) => term === 'snapshot').state, 'unknown');
});
