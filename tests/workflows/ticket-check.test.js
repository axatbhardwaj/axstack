import { audited } from './scope-audit-fixture.js';
import { afterAll, expect, test } from 'bun:test';
import { render } from '../../skills/axstack/vendor/pele/pele.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';

const script = `${import.meta.dir}/../../skills/axstack/scripts/ticket-check.js`;
const scratch = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/axstack-ticket-check-`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const effectField = 'then';
const revision = 'spec-v1';
const glossary = [
  { term: 'Target', definition: 'A path a harness reads' },
  { term: 'Destination', definition: 'The underlying file to update' },
];

function draft() {
  const ticket = (id, outcome, dependencies) => ({
    paths: [`${id}/**`], testPaths: [`${id}/test.js`],
    source: 'spec', id, revision, outcome, dependencies, requirementIds: ['R1'],
    exclusions: ['Live configuration'], owner: 'Example integration owner',
    target: 'Disposable harness fixture', acceptanceChecks: ['Observe the expected fixture path'],
    falseSuccess: 'The command exits zero without checking the fixture',
    evidence: ['Command output and the observed fixture path'],
  });
  return {
    acceptedRevision: revision, requirements: ['R1'], glossary, proposedTerms: [],
    tickets: [
      { ...ticket('T1', 'Identify the path read by the harness', []), kind: 'concept', actions: ['read'] },
      { ...ticket('T2', 'Identify the file updated through an alias', ['T1']),
        kind: 'sync', when: 'T1.read', where: 'alias exists', [effectField]: ['T1.read'] },
    ],
  };
}

function invoke(...args) {
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, script, ...args]);
  return { exitCode, out: stdout.toString(), err: stderr.toString() };
}

function check(value, ...args) {
  const file = `${scratch}/draft.json`;
  writeFileSync(file, JSON.stringify(value));
  return invoke(file, ...args);
}

function rejected(value, ...messages) {
  const { exitCode, out, err } = check(value);
  expect(exitCode).toBe(1);
  expect(out).toBe('');
  for (const message of messages) expect(err).toContain(message);
  return err;
}

const draftWarnings = `warning: requirements[0] "R1" is opaque; name it by a short plain phrase
warning: tickets[0].id "T1" is opaque; suggested: identify-path-read-harness
warning: tickets[1].id "T2" is opaque; suggested: identify-file-updated-alias
`;

test('short codes warn once per declaration with readable naming advice', () => {
  const plan = single();
  plan.requirements = ['T1', 'R3', 'D2', 'F11', 'PR-B', 'r1', 'T-12'];
  Object.assign(plan.tickets[0], {
    id: 'PR-B', requirementIds: plan.requirements,
    outcome: 'The ticket-check validates kinds, paths and other details.',
  });
  const result = withDiagram(plan);
  expect(result.exitCode).toBe(0);
  expect(result.out).toBe('Checked 1 ticket, 7 accepted requirements. Matrix uncoupled. Merge order: PR-B.\n');
  expect(result.err.trimEnd().split('\n')).toEqual([
    ...plan.requirements.map((id, index) =>
      `warning: requirements[${index}] "${id}" is opaque; name it by a short plain phrase`),
    'warning: tickets[0].id "PR-B" is opaque; suggested: ticket-check-validates-kinds-paths',
  ]);
});

test('readable names stay quiet even with a version prefix', () => {
  const plan = single();
  plan.requirements = ['ticket-check', 'fleet', 'design-matrix-check', 'align-first', 'v2-migration'];
  Object.assign(plan.tickets[0], { id: 'v2-migration', requirementIds: plan.requirements });
  expect(withDiagram(plan)).toMatchObject({ exitCode: 0, err: '' });
});

// The last name starts with Cyrillic capital Te (U+0422).
test.each(['ABCD1', 'A1234', 'step-1', 'x2y', 'Т1'])(
  'boundary name %s stays quiet as a ticket and requirement', (id) => {
    const plan = single();
    plan.requirements = [id];
    plan.tickets = [concept(id, id)];
    const { exitCode, err } = withDiagram(plan);
    expect(exitCode).toBe(0);
    expect(err).toBe('');
  },
);

test('one requirement can have two distinct tickets, including a root with no dependencies', () => {
  const { exitCode, out, err } = withDiagram(draft());
  expect(exitCode).toBe(0);
  expect(err).toBe(draftWarnings);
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
  plan.tickets.push({ ...plan.tickets[1], id: 'T3', paths: ['other'], testPaths: ['other'], dependencies: ['T1', 'T2'] });
  plan.tickets[1].dependencies.push('T3');
  rejected(plan, 'dependency cycle: "T2" -> "T3" -> "T2"');
  plan.tickets[1].dependencies = ['T1', 'T2'];
  rejected(plan, 'dependency cycle: "T2" -> "T2"');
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
  expect(withDiagram(plan).exitCode).toBe(0);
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

function single() {
  const plan = draft();
  plan.tickets.pop();
  return plan;
}

function concept(id, ...requirementIds) {
  return { ...draft().tickets[0], id, paths: [id], testPaths: [id], requirementIds };
}

for (const [field, value] of [
  ['kind', undefined], ['kind', 'invalid'], ['paths', []], ['paths', ['/abs']],
  ['paths', ['src/../file']], ['paths', ['a', 'a']], ['paths', ['a\\b']],
  ['actions', []], ['actions', ['read', 'read']], ['actions', ['1read']],
  ['testPaths', []], ['testPaths', ['elsewhere']],
]) {
  test(`reject concept ${field} = ${JSON.stringify(value)}`, () => {
    const plan = draft();
    plan.tickets[0][field] = value;
    rejected(plan, `tickets[0].${field}`);
  });
}

test('kind is optional only for one ticket and checked when present', () => {
  const plan = single();
  delete plan.tickets[0].kind;
  expect(withDiagram(plan).exitCode).toBe(0);
  plan.tickets[0].kind = null;
  rejected(plan, 'tickets[0].kind');
});

for (const pattern of ['T2', 'T2/a', 'T2/a*.js', 'T2/{a,b}', 'T2/?', 'T2/[abc]', '*.js', '!x', 'T2/+(a|b)', 'T2/@(a)']) {
  test(`path nesting uses the directory prefix of ${pattern}`, () => {
    const plan = draft();
    plan.tickets[0].paths = [pattern];
    rejected(plan, `tickets[0] path "${pattern}" nests with tickets[1] path "T2/**"`);
  });
}

test('segment boundaries and dotted concept ids', () => {
  const plan = draft();
  Object.assign(plan.tickets[0], { id: 'a.b', paths: ['src/a'], testPaths: ['src/a'] });
  Object.assign(plan.tickets[1], { dependencies: ['a.b'], when: 'a.b.read', [effectField]: ['a.b.read'],
    paths: ['src/ab'], testPaths: ['src/ab'] });
  expect(withDiagram(plan).exitCode).toBe(0);
});

test('concepts cannot depend on another ticket', () => {
  const plan = draft();
  plan.tickets[0].dependencies.push('T2');
  rejected(plan, 'concept "T1" must not depend on tickets');
});

for (const [field, value, message] of [
  ['when', ['T1.read']], ['when', 'T1.write', 'undeclared action "T1.write"'],
  ['then', []], ['then', ['T2.read'], 'undeclared action "T2.read"'],
  ['where', ' '], ['testPaths', ['T1/test.js']], ['dependencies', []],
]) {
  test(`reject sync ${field} = ${JSON.stringify(value)}`, () => {
    const plan = draft();
    plan.tickets[1][field] = value;
    rejected(plan, message ?? `tickets[1].${field}`);
  });
}

test('sync dependencies must match both trigger and effects', () => {
  const plan = draft();
  plan.tickets.push(concept('C', 'R1'));
  plan.tickets[1].dependencies.push('C');
  rejected(plan, 'tickets[1].dependencies');
  plan.tickets[1].then[0] = 'C.read';
  plan.tickets[1].dependencies.pop();
  rejected(plan, 'tickets[1].dependencies');
});

test('uncoupled concepts retain ticket order before dependency-ordered syncs', () => {
  const plan = draft();
  plan.requirements.unshift('R2');
  const sync = plan.tickets[1];
  plan.tickets.push(concept('B', 'R2'));
  for (const id of ['S', 'U']) {
    plan.tickets.push({ ...sync, id, paths: [id], testPaths: [id], dependencies: ['T1'] });
  }
  sync.dependencies.push('S');
  expect(withDiagram(plan).out).toContain('Matrix uncoupled. Merge order: T1, B, S, T2, U.');
});

test('peel the first singleton repeatedly, including sync effects but excluding triggers', () => {
  const plan = draft();
  plan.requirements.push('R2', 'R3');
  plan.tickets.push(concept('B', 'R2'), concept('C', 'R3'));
  Object.assign(plan.tickets[1], { when: 'C.read', [effectField]: ['B.read'], dependencies: ['C', 'B'] });
  expect(withDiagram(plan).out).toContain('Matrix decoupled. Merge order: B, T1, C, T2.');
});

test('a stalled peel reports only remaining rows and columns', () => {
  const plan = draft();
  plan.requirements.push('R2');
  plan.tickets.push(concept('B', 'R1'), concept('C', 'R1', 'R2'));
  const err = rejected(plan, 'design matrix is coupled: requirements', 'R1', 'share concepts', 'T1', 'B');
  expect(err.split('design matrix is coupled:')[1]).not.toContain('R2');
});

test('unmapped requirements hold even when orphan checks also fail', () => {
  const plan = draft();
  plan.requirements.push('F');
  rejected(plan, 'hold: requirement "F" maps to no concept', 'orphaned requirement "F"');
});

test('a kindless map keeps the original summary', () => {
  const plan = single();
  delete plan.tickets[0].kind;
  expect(withDiagram(plan).out).toBe('Checked 1 ticket, 1 accepted requirement.\n');
});

function withDiagram(plan, ...args) {
  return check(audited({ ...plan, designDiagram: check(plan, '--mermaid').out }), ...args);
}

const diagram = `---
config:
  layout: elk
  flowchart:
    nodeSpacing: 90
    rankSpacing: 110
---
flowchart TB
  accTitle: Ticket map spec-v1
  accDescr: Concept tickets carry their requirement links. Sync tickets join the concept actions they name. Matrix uncoupled.
  subgraph Concepts
    tkt_T1["T1<br/>R1"]
  end
  subgraph Syncs
    tkt_T2["T2<br/>R1"]
  end
  tkt_T1 -->|"read"| tkt_T2
  tkt_T2 -->|"read"| tkt_T1
`;

test('emit exact raw ELK source accepted by mermaid-check --overview', () => {
  const result = check(draft(), '--mermaid');
  expect(result).toEqual({ exitCode: 0, out: diagram, err: draftWarnings });
  const file = `${scratch}/map.mmd`;
  writeFileSync(file, result.out);
  const checker = script.replace('ticket-check.js', 'mermaid-check.js');
  const rendered = Bun.spawnSync([process.execPath, checker, '--overview', file]);
  expect(rendered.exitCode, rendered.stderr.toString()).toBe(0);
});

test('reject missing and stale diagrams, normalizing only CRLF and trailing whitespace', () => {
  const message = 'designDiagram does not match the generated diagram; run ticket-check --mermaid <draft>';
  rejected(draft(), message);
  rejected({ ...draft(), designDiagram: ` ${diagram}` }, message);
  expect(check(audited({ ...draft(), designDiagram: `${diagram.replaceAll('\n', '\r\n')} ` })).exitCode).toBe(0);
  expect(check({ ...draft(), designDiagram: 'old' }, '--mermaid').out).toBe(diagram);
  expect(check(null, '--mermaid').exitCode).toBe(1);
});

test('diagram uses declared row order, collision suffixes, escaped labels and sync dependencies', () => {
  const plan = draft();
  plan.requirements.unshift('R";');
  plan.tickets[1].requirementIds.push('R";');
  plan.tickets[1].id = 'a-b';
  plan.tickets.push({ ...plan.tickets[1], id: 'a.b', dependencies: ['T1', 'a-b'], paths: ['S'], testPaths: ['S'] });
  const { out } = check(plan, '--mermaid');
  expect(out).toContain('tkt_T1["T1<br/>R#quot;#59; R1"]');
  expect(out).toContain('tkt_a_b_2["a.b<br/>R#quot;#59; R1"]');
  expect(out).toEndWith('  tkt_a_b --> tkt_a_b_2\n');
});

test('single kindless diagrams have a Tickets group and no matrix class', () => {
  const plan = single();
  delete plan.tickets[0].kind;
  const { out } = check(plan, '--mermaid');
  expect(out).toContain('Matrix n/a.\n  subgraph Tickets');
});

function changed(text, id = 'T1', plan = draft()) {
  const file = `${scratch}/changes`;
  writeFileSync(file, text);
  return check(audited({ designDiagram: diagram, ...plan }), '--ticket', id, '--changed', file);
}

test('count plain paths, status records and both sides of copies and renames', () => {
  expect(changed('T1/a b\nM\tT1/c\nC080\tT1/d\tT1/e\nR100\tT1/f\tT1/g\n'))
    .toEqual({ exitCode: 0, out: 'Ticket T1 owns 6 changed paths.\n', err: draftWarnings });
});

for (const line of ['R100\tother\tT1/new', 'C090\tT1/old\tother', 'other', 'D\tother']) {
  test(`reject outside path in ${line}`, () => {
    expect(changed(line)).toEqual({ exitCode: 1, out: '', err: draftWarnings + 'changed path "other" is outside ticket "T1"\n' });
  });
}

test('validate map before ownership and distinguish empty, unknown and unreadable', () => {
  expect(changed('\n')).toMatchObject({ exitCode: 1, err: expect.stringContaining('--changed lists no paths') });
  expect(changed('T1/a', 'missing').exitCode).toBe(1);
  expect(changed('', 'missing', { ...draft(), designDiagram: '' }).err).toContain('designDiagram');
  expect(withDiagram(draft(), '--ticket', 'T1', '--changed', `${scratch}/absent`).exitCode).toBe(2);
  expect(check(draft(), '--changed', 'file').exitCode).toBe(2);
});

function spec(markdown) {
  const file = `${scratch}/spec.md`;
  writeFileSync(file, markdown);
  return invoke('--spec', file);
}

const fenced = source => `~~~mermaid\n${source}\n~~~\n`;

test('spec rejects an isolated ticket map and unreadable input holds', () => {
  expect(invoke('--spec', `${scratch}/absent.md`).exitCode).toBe(2);
  expect(spec('# no diagram').exitCode).toBe(1);
  expect(spec(fenced('sequenceDiagram') + fenced(diagram)).exitCode).toBe(1);
  const fallback = diagram.replace('  layout: elk\n', '').replace('flowchart TB', 'flowchart TB\n%% layout-fallback: legacy');
  expect(spec(fenced(fallback) + fenced(diagram)).exitCode).toBe(1);
  expect(spec(`~~~js\nx\n~~~\n${fenced(diagram)}`).exitCode).toBe(1);
});

test('pass overview errors through to the caller', () => {
  expect(spec(fenced(diagram.replace('flowchart TB', 'flowchart LR'))))
    .toMatchObject({ exitCode: 1, err: expect.stringContaining('overview block 1') });
});

test('help describes the complete schema and command forms', () => {
  const { out } = invoke('--help');
  for (const word of ['opaque', 'stderr', '1 to 3 ASCII letters', '--changed', '--ticket', '--spec', '--mermaid', 'actions', 'testPaths',
    'designDiagram', 'dependencies', 'Concept.action', 'uncoupled', 'decoupled', 'coupled']) {
    expect(out).toContain(word);
  }
});

test('reject a path masquerading as a status column', () => {
  expect(changed('other/evil.js\tT1/x.js').exitCode).toBe(1);
});

test('reject a rename missing its source', () => {
  expect(changed('R100\tT1/new').exitCode).toBe(1);
});

test('escape Markdown backticks in Mermaid labels', () => {
  const plan = draft();
  plan.tickets[1].id = '`md`';
  const { out } = check(plan, '--mermaid');
  expect(out).toContain('tkt__md_["#96;md#96;<br/>R1"]');
  const file = `${scratch}/escaped.mmd`;
  writeFileSync(file, out);
  const checker = script.replace('ticket-check.js', 'mermaid-check.js');
  const result = Bun.spawnSync([process.execPath, checker, '--overview', file]);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
});

test('missing sibling checker holds before spawning', async () => {
  const dir = mkdtempSync(`${scratch}/missing-`);
  const copy = `${dir}/ticket-check.js`;
  await Bun.write(copy, Bun.file(script));
  const file = `${dir}/valid.md`;
  writeFileSync(file, fenced(diagram));
  const result = Bun.spawnSync([process.execPath, copy, '--spec', file]);
  expect(result.exitCode).toBe(2);
  expect(result.stderr.toString()).toBe('hold: renderer unavailable\n');
});

for (const field of ['actions', 'when', 'where', 'then']) {
  test(`reject misplaced ${field} even when the map otherwise validates`, () => {
    const plan = draft();
    const index = field === 'actions' ? 1 : 0;
    const ticket = plan.tickets[index];
    ticket[field] = plan.tickets[1 - index][field];
    rejected({ ...plan, designDiagram: diagram }, `tickets[${index}].${field} is not allowed on a ${ticket.kind}`);
  });
}

for (const pattern of ['!none', 'src/+(a|b)/**', 'src/@(b)/**']) {
  test(`reject shared ownership of src/b through ${pattern}`, () => {
    const plan = draft();
    Object.assign(plan.tickets[0], { paths: [pattern, 'tests/a.js'], testPaths: ['tests/a.js'] });
    Object.assign(plan.tickets[1], { paths: ['src/b/**'], testPaths: ['src/b/x.js'] });
    rejected({ ...plan, designDiagram: diagram }, `tickets[0] path "${pattern}" nests with tickets[1] path "src/b/**"`);
  });
}

function ticketMap(size, syncCount = 3) {
  const plan = draft();
  const [concept, sync] = plan.tickets;
  const count = size - syncCount;
  plan.requirements = Array.from({ length: size }, (_, i) => `F${i + 1}`);
  plan.tickets = plan.requirements.map((ref, i) => {
    const n = i - count + 1;
    const id = n > 0 ? `sync-${n}` : `concept-${i + 1}`;
    const fields = { id, paths: [id], testPaths: [id], requirementIds: [ref] };
    if (n <= 0) return { ...concept, ...fields };
    const from = `concept-${n}`;
    const to = `concept-${n + 1}`;
    return { ...sync, ...fields, dependencies: [from, to], when: from + '.read', [effectField]: [to + '.read'] };
  });
  return plan;
}

const labelSize = source => 16 * 860 / render(source).width;

function overview(plan) {
  const { exitCode, out } = check(plan, '--mermaid');
  expect(exitCode).toBe(0);
  expect(check(plan, '--mermaid').out).toBe(out);
  const file = `${scratch}/map.md`;
  writeFileSync(file, fenced(out));
  const checker = script.replace('ticket-check.js', 'mermaid-check.js');
  const rendered = Bun.spawnSync([process.execPath, checker, '--overview', file]);
  expect(rendered.exitCode, rendered.stderr.toString()).toBe(0);
  expect(out.match(/^flowchart TB$/gm)).toHaveLength(1);
  const realEdges = out.match(/^ {2}tkt_\w+ -->/gm) ?? [];
  if (realEdges.length <= 25) expect(labelSize(out)).toBeGreaterThanOrEqual(12);
  expect(check(audited({ ...plan, designDiagram: out })).exitCode).toBe(0);
  return out;
}

for (const [size, syncs] of [[13, 3], [16, 6], [30, 3], [60, 3]]) {
  test(`overview renders all ${size} tickets and ${syncs} syncs`, () => {
    const plan = ticketMap(size, syncs);
    const lines = overview(plan).split('\n').map(line => line.trim());
    expect(lines.some(line => line.includes(' ~~~ '))).toBe(true);
    for (const [i, ticket] of plan.tickets.entries()) {
      const node = 'tkt_' + ticket.id.replace('-', '_');
      const n = i + 1 - (size - syncs);
      const extra = i > 0 && i <= syncs ? ` F${size - syncs + i}` : '';
      expect(lines).toContain(`${node}["${ticket.id}<br/>F${i + 1}${extra}"]`);
      if (ticket.kind === 'sync') {
        expect(lines).toContain(`tkt_concept_${n} -->|"read"| ${node}`);
        expect(lines).toContain(`${node} -->|"read"| tkt_concept_${n + 1}`);
      }
    }
    expect(lines.join('\n')).not.toMatch(/(Concepts|Syncs) (\d+)-\2"/);
  });
}

test('a legible 948px map retains every byte of the original source', () => {
  expect(overview(ticketMap(8))).toBe(diagram.slice(0, diagram.indexOf('  subgraph')) + `  subgraph Concepts
    tkt_concept_1["concept-1<br/>F1"]
    tkt_concept_2["concept-2<br/>F2 F6"]
    tkt_concept_3["concept-3<br/>F3 F7"]
    tkt_concept_4["concept-4<br/>F4 F8"]
    tkt_concept_5["concept-5<br/>F5"]
  end
  subgraph Syncs
    tkt_sync_1["sync-1<br/>F6"]
    tkt_sync_2["sync-2<br/>F7"]
    tkt_sync_3["sync-3<br/>F8"]
  end
  tkt_concept_1 -->|"read"| tkt_sync_1
  tkt_sync_1 -->|"read"| tkt_concept_2
  tkt_concept_2 -->|"read"| tkt_sync_2
  tkt_sync_2 -->|"read"| tkt_concept_3
  tkt_concept_3 -->|"read"| tkt_sync_3
  tkt_sync_3 -->|"read"| tkt_concept_4
`);
});

test('1144px fits at 860px while 1153px needs tiers', () => {
  const plan = ticketMap(9);
  expect(overview(plan)).toContain('  subgraph Concepts\n');
  plan.tickets[5].id += 'a';
  expect(overview(plan)).toContain(' ~~~ ');
});

test('25 real edges still require legible tiers', () => {
  const plan = ticketMap(30, 12);
  const deps = plan.tickets.at(-1).dependencies;
  deps.push('sync-1');
  const tiered = overview(plan);
  expect(tiered.match(/ -->/g)).toHaveLength(25);
  expect(tiered).toContain('  tkt_sync_1 --> tkt_sync_12\n');
  expect(tiered).toContain('subgraph concepts_1 ["Concepts 1-3"]');
  expect(labelSize(tiered)).toBeCloseTo(12.43, 2);
  deps.push('sync-2');
  rejected({ ...plan, designDiagram: tiered }, 'designDiagram does not match');
});

test('26 real edges preserve the natural source byte for byte', () => {
  const plan = ticketMap(30, 12);
  plan.tickets.at(-1).dependencies.push('sync-1', 'sync-2');
  const natural = overview(plan);
  expect(natural.match(/ -->/g)).toHaveLength(26);
  expect(natural).toContain('  subgraph Concepts\n');
  expect(natural).not.toContain(' ~~~ ');
  // Raw --mermaid stdout at 7e02f2f16, including the final newline.
  expect(Bun.SHA256.hash(natural, 'hex')).toBe('a38a2e46d4d06503ae9f3577df7618b0acef06d923a5a360ea5ad4a34689a8cc');
});

test('help identifies the overview threshold and where to find details', () => {
  const { out } = invoke('--help');
  for (const text of ['12px', '860px', 'Above 25 real edges', 'tiers', 'merge order', 'summary']) expect(out).toContain(text);
});

test('missing measurement renderer holds without printing draft details', async () => {
  const dir = mkdtempSync(`${scratch}/no-pele-`);
  const copy = `${dir}/ticket-check.js`;
  await Bun.write(copy, Bun.file(script));
  const plan = single();
  plan.requirements = ['read-path'];
  Object.assign(plan.tickets[0], { id: 'identify-path', requirementIds: plan.requirements });
  writeFileSync(`${dir}/draft.json`, JSON.stringify(plan));
  const result = Bun.spawnSync([process.execPath, copy, `${dir}/draft.json`, '--mermaid']);
  expect(result.exitCode).toBe(2);
  expect(result.stderr.toString()).toBe('hold: renderer unavailable\n');
});

test('when no tier fits, retain requirement and sync details in source and summary', () => {
  const plan = ticketMap(18, 8);
  for (const ticket of plan.tickets.slice(10)) {
    ticket.when = 'concept-1.read';
    ticket.dependencies[0] = 'concept-1';
  }
  plan.tickets.at(-1).dependencies.push('sync-1');
  const out = overview(plan);
  const summary = check(audited({ ...plan, designDiagram: out })).out;
  expect(summary).toContain('Checked 18 tickets, 18 accepted requirements.');
  for (const detail of [...plan.tickets.map(ticket => `${ticket.id}: ${ticket.requirementIds[0]}`),
    'concept-1.read -> sync-8 -> concept-9.read', 'sync-1 -> sync-8']) {
    expect(out).toContain(detail);
    expect(summary).toContain(detail);
  }
});

test('one sync gets a singular range label even in the compact fallback', () => {
  const plan = ticketMap(9, 1);
  const action = 'r'.repeat(120);
  for (const ticket of plan.tickets.slice(0, 2)) ticket.actions = [action];
  const sync = plan.tickets.at(-1);
  sync.when = `concept-1.${action}`;
  sync[effectField] = [`concept-2.${action}`];
  expect(overview(plan)).toContain('syncs["Sync 9"]');
});

function connect(plan, endpoints, action = 'read') {
  const concepts = plan.tickets.length - endpoints.length;
  for (const [i, [from, to]] of endpoints.entries()) {
    const sync = plan.tickets[concepts + i];
    const trigger = plan.tickets[from - 1].id;
    const effect = plan.tickets[to - 1].id;
    sync.dependencies = [trigger, effect];
    sync.when = `${trigger}.${action}`;
    sync[effectField] = [`${effect}.${action}`];
  }
}

test('51 concepts keep all nodes and visible edges in legible pairs', () => {
  const plan = ticketMap(56, 5);
  const ids = `c1xx c2 c3x c4x c5 c6xx c7xx c8xx c9xx c10x c11xx c12x c13 c14x c15xx c16x c17 c18
    c19xx c20 c21 c22x c23xx c24 c25xx c26x c27xx c28x c29 c30xx c31x c32x c33x c34xx c35x c36
    c37x c38xx c39 c40 c41 c42x c43 c44xx c45x c46x c47x c48 c49 c50xx c51 s1 s2yy s3yy s4yy s5`.split(/\s+/);
  for (const [i, ticket] of plan.tickets.entries()) {
    ticket.id = ids[i];
    if (ticket.kind === 'concept') ticket.actions = ['run'];
  }
  connect(plan, [[28, 2], [46, 43], [26, 15], [8, 27], [32, 29]], 'run');
  const out = overview(plan);
  expect(out).toContain('subgraph concepts_1 ["Concepts 1-2"]');
  expect(out.match(/^ {4}tkt_/gm)).toHaveLength(56);
  expect(out.match(/^ {2}tkt_\w+ -->/gm)).toHaveLength(10);
  expect(labelSize(out)).toBeCloseTo(12.86, 2);
});

test('60 tickets with 12 fan-out syncs retain every edge in compact comments and summary', () => {
  const plan = ticketMap(60, 12);
  connect(plan, Array.from({ length: 12 }, (_, i) => [1, i + 2]));
  const out = overview(plan);
  expect(out).toContain('  subgraph Merge order');
  expect(out).not.toContain(' ~~~ ');
  const summary = check(audited({ ...plan, designDiagram: out })).out;
  for (const sync of plan.tickets.slice(48)) {
    const edge = `${sync.when} -> ${sync.id} -> ${sync[effectField][0]}`;
    expect(out).toContain(`  %%   ${edge}\n`);
    expect(summary).toContain(`  ${edge}\n`);
  }
});

test('18 concepts and five syncs fall back to compact when even pairs with 21 total links fail', () => {
  const plan = ticketMap(23, 5);
  connect(plan, [[16, 2], [2, 18], [14, 7], [12, 10], [1, 8]]);
  expect(overview(plan)).toContain('  subgraph Merge order');
});

test('unaudited tickets cannot admit work or claim a path', () => {
  const plan = { ...draft(), designDiagram: diagram };
  const file = `${scratch}/owned`;
  writeFileSync(file, 'T1/a');
  const results = [check(plan), check(plan, '--ticket', 'T1', '--changed', file)];
  expect(results.map(result => result.exitCode)).toEqual([1, 1]);
  for (const result of results) expect(result.err).toContain('scope audit');
});

test('blind input includes the full ticket and excludes earlier answers and map metadata', () => {
  const map = audited(draft());
  const before = check(map, '--audit-packet');
  expect(before.exitCode).toBe(0);
  const packet = JSON.parse(before.out);
  expect(packet.proposals.map(item => item.ticket)).toEqual(map.tickets);
  expect(packet.proposals[0].ticketDigest).toBe(map.scopeAudit.votes.T1[0].ticketDigest);
  delete map.scopeAudit.votes;
  expect(check({ ...map, decision: 'drop' }, '--audit-packet')).toEqual(before);
  expect(check(map, '--mermaid').exitCode).toBe(0);
  map.tickets[0].scopeAudit = { votes: [] };
  expect(check(map, '--audit-packet').exitCode).toBe(1);
  delete map.tickets[0].scopeAudit;
  delete map.tickets[0].source;
  expect(check(map, '--audit-packet').exitCode).toBe(1);
});

for (const state of ['edited acceptance', 'changed source', 'missing seat', 'drop']) {
  test(`normal and path checks reject ${state} anywhere in the map`, () => {
    const plan = audited({ ...draft(), designDiagram: diagram });
    const votes = plan.scopeAudit.votes.T2;
    if (state === 'edited acceptance') plan.tickets[1].acceptanceChecks[0] += ' and expand scope';
    else if (state === 'changed source') plan.tickets[1].source = 'idea';
    else if (state === 'missing seat') votes.pop();
    else for (const vote of votes) {
      vote.verdict = state;
      vote.specLine = 'none';
      vote.need = 'none';
    }
    const file = `${scratch}/owned`;
    writeFileSync(file, 'T1/a');
    for (const result of [check(plan), check(plan, '--ticket', 'T1', '--changed', file)]) {
      expect(result.exitCode).toBe(1);
      expect(result.err).toContain('scope audit "T2"');
      expect(result.out).toBe('');
    }
  });
}

test.each(['covered', 'outside scope'])('one %s ask escalates normal and path checks to Council', coverage => {
  const plan = audited({ ...draft(), designDiagram: diagram });
  const vote = plan.scopeAudit.votes.T2[0];
  vote.verdict = 'ask-axat';
  if (coverage === 'outside scope') {
    vote.specLine = 'none';
    vote.need = { kind: 'external', ref: 'logs/failure.txt' };
  }
  const file = `${scratch}/owned`;
  writeFileSync(file, 'T1/a');
  for (const result of [check(plan), check(plan, '--ticket', 'T1', '--changed', file)]) {
    expect(result.err).toContain('scope audit "T2": escalate to Council');
    expect(result.exitCode).toBe(1);
    expect(result.out).toBe('');
  }
});

test('spec mode explains unsupported file extensions', () => {
  expect(invoke('--spec', 'spec.txt')).toMatchObject({
    exitCode: 2, err: expect.stringContaining('--spec requires a .md or .markdown file'),
  });
});

// Help names the Sonnet 5.6 seat and the CLI rejects a Sonnet 5.5 vote, so that a retired pin never admits work.
test('ticket-check requires the Sonnet 5.6 Claude seat', () => {
  expect(invoke('--help').out).toContain('claudeAgent claude-sonnet-5-6 effort');
  const plan = audited({ ...draft(), designDiagram: diagram });
  const claudeVotes = Object.values(plan.scopeAudit.votes).flat().filter(vote => vote.provider === 'claudeAgent');
  for (const vote of claudeVotes) vote.model = 'claude-sonnet-5-6';
  expect(check(plan).exitCode).toBe(0);
  for (const vote of claudeVotes) vote.model = 'claude-sonnet-5-5';
  const stale = check(plan);
  expect([stale.exitCode, stale.out]).toEqual([1, '']);
  expect(stale.err).toContain('scope audit "T1": invalid seat or run for claudeAgent');
});
