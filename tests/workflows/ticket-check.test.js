import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';

const script = `${import.meta.dir}/../../skills/axstack/scripts/ticket-check.js`;
const scratch = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/axstack-ticket-check-`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const revision = 'spec-v1';
const glossary = [
  { term: 'Target', definition: 'A path a harness reads' },
  { term: 'Destination', definition: 'The underlying file to update' },
];

function draft() {
  const ticket = (id, outcome, dependencies) => ({
    id, revision, outcome, dependencies, requirementIds: ['R1'],
    exclusions: ['Live configuration'], owner: 'Example integration owner',
    target: 'Disposable harness fixture', acceptanceChecks: ['Observe the expected fixture path'],
    falseSuccess: 'The command exits zero without checking the fixture',
    evidence: ['Command output and the observed fixture path'],
  });
  return {
    acceptedRevision: revision, requirements: ['R1'], glossary, proposedTerms: [],
    tickets: [
      ticket('T1', 'Identify the path read by the harness', []),
      ticket('T2', 'Identify the file updated through an alias', ['T1']),
    ],
  };
}

function invoke(...args) {
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, script, ...args]);
  return { exitCode, out: stdout.toString(), err: stderr.toString() };
}

function check(value) {
  const file = `${scratch}/draft.json`;
  writeFileSync(file, JSON.stringify(value));
  return invoke(file);
}

function rejected(value, ...messages) {
  const { exitCode, out, err } = check(value);
  expect(exitCode).toBe(1);
  expect(out).toBe('');
  for (const message of messages) expect(err).toContain(message);
  return err;
}

test('one requirement can have two distinct tickets, including a root with no dependencies', () => {
  const { exitCode, out, err } = check(draft());
  expect(exitCode).toBe(0);
  expect(err).toBe('');
  expect(out).toContain('2 tickets, 1 accepted requirement');
});

test('swapped target and destination definitions conflict with the accepted glossary', () => {
  const plan = draft();
  plan.proposedTerms = [
    { term: ' target ', definition: glossary[1].definition },
    { term: 'DESTINATION', definition: glossary[0].definition },
  ];
  const err = rejected(plan, 'conflicting definition for term "target"', 'conflicting definition for term "destination"');
  for (const { definition } of glossary) expect(err).not.toContain(definition);
});

test('missing requirement links and uncovered accepted requirements are reported', () => {
  const plan = draft();
  plan.requirements.push('R2');
  plan.tickets[1].requirementIds = ['UNKNOWN'];
  rejected(plan, 'dangling requirement "UNKNOWN"', 'orphaned requirement "R2"');
  plan.tickets[1].requirementIds = [];
  rejected(plan, 'tickets[1].requirementIds must be a nonempty array');
});

test('dependency cycles report a closed path, including self-dependencies', () => {
  const plan = draft();
  plan.tickets[0].dependencies = ['T2'];
  rejected(plan, 'dependency cycle: "T1" -> "T2" -> "T1"');
  plan.tickets[0].dependencies = ['T1'];
  rejected(plan, 'dependency cycle: "T1" -> "T1"');
});

test('duplicate IDs and links are distinct from shared requirement coverage', () => {
  const plan = draft();
  plan.requirements.push('R1');
  plan.tickets[0].requirementIds.push('R1');
  plan.tickets[1].dependencies.push('T1');
  plan.tickets.push({ ...plan.tickets[0] });
  rejected(plan, 'requirements[1] duplicates "R1"', 'requirementIds[1] duplicates "R1"',
    'dependencies[1] duplicates "T1"', 'duplicate ticket ID "T1"');
});

test('new terms are allowed and duplicate or conflicting entries are reported', () => {
  const plan = draft();
  const term = { term: 'Alias', definition: 'A second name for the same file' };
  plan.proposedTerms = [term, { ...glossary[0], definition: ` ${glossary[0].definition} ` }];
  expect(check(plan).exitCode).toBe(0);
  plan.proposedTerms.push({ ...term, definition: 'An unrelated file' });
  rejected(plan, 'duplicate proposedTerms term "alias"', 'conflicting definition for term "alias"');
});

test('each ticket revision must match and stale links cannot cover a requirement', () => {
  const plan = draft();
  plan.requirements.push('R2');
  plan.tickets[1].requirementIds = ['R2'];
  plan.tickets[1].revision = 'spec-v0';
  plan.tickets[1].dependencies = ['UNKNOWN'];
  rejected(plan, 'tickets[1].revision does not match acceptedRevision',
    'dangling dependency "UNKNOWN"', 'orphaned requirement "R2"');
});

test('all ticket evidence and scope fields are required', () => {
  const plan = draft();
  const required = ['revision', 'outcome', 'owner', 'target', 'falseSuccess',
    'exclusions', 'dependencies', 'acceptanceChecks', 'evidence'];
  for (const field of required) delete plan.tickets[0][field];
  rejected(plan, ...required.map((field) => `tickets[0].${field}`));
});

test('malformed field types and list entries get field-level diagnostics', () => {
  rejected(null, 'draft must be a JSON object');
  const plan = draft();
  plan.acceptedRevision = ' ';
  plan.requirements = [null];
  plan.glossary = [null, { term: 'Staged target', definition: {} }];
  plan.tickets[0].id = ['T1'];
  plan.tickets[0].acceptanceChecks = ['Valid text', 1];
  rejected(plan, 'acceptedRevision', 'requirements[0]', 'glossary[0]', 'glossary[1].definition',
    'tickets[0].id', 'tickets[0].acceptanceChecks[1]');
});

test('help and input errors avoid printing the input or parser internals', () => {
  expect(invoke('--help')).toMatchObject({ exitCode: 0, out: expect.stringContaining('Side effects:') });
  expect(invoke()).toMatchObject({ exitCode: 2, err: expect.stringContaining('Usage:') });
  expect(invoke(`${scratch}/missing.json`).exitCode).toBe(2);
  const file = `${scratch}/malformed.json`;
  writeFileSync(file, '{"private draft text"');
  expect(invoke(file)).toEqual({ exitCode: 2, out: '', err: 'Could not read the draft as JSON.\n' });
});
