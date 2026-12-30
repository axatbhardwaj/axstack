import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

function fixtures(t) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-tickets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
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
    draft,
    check: () => run('tickets/check.mjs', [file('map.json', draft)]),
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
