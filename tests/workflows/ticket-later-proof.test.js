import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { laterIssues, prScopeAudit, validateProof } from '../../skills/axstack/scripts/pr-scope-audit.js';
import { validateResults } from '../../skills/axstack/scripts/review-packet.js';
import { audited } from './scope-audit-fixture.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/ticket-check.js`;
const scratch = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/axstack-later-proof-`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const entry = (requirement, more) => ({ requirement, name: `Shows ${requirement}`, kinds: ['endpoint'], expected: '410', ...more });
const ticket = (id, requirementIds, proof) => ({
  id, revision: 'spec-v1', source: 'spec', kind: 'concept', outcome: `Deliver ${id}`, owner: 'Tester', target: 'fixture',
  paths: [`src/${id}/**`], testPaths: [`src/${id}/a.test.js`], dependencies: [], exclusions: [], requirementIds,
  acceptanceChecks: ['Use an expired invite'], falseSuccess: 'Another reason', evidence: ['Response'], actions: [`${id}-run`], proof,
});
// The store ticket builds part of the refusal. The page ticket shows it working.
const store = laterPr => ticket('store', ['stored', 'refused'], [entry('stored'), entry('refused', { laterPr })]);
const page = (proof = [entry('refused')], ids = ['refused']) => ticket('page', ids, proof);

function run(tickets, ...args) {
  const plan = { acceptedRevision: 'spec-v1', requirements: ['stored', 'refused'], glossary: [], proposedTerms: [], tickets,
    scopeAudit: audited({ tickets }).scopeAudit };
  const check = (map, ...more) => {
    writeFileSync(`${scratch}/map.json`, JSON.stringify(map));
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, script, `${scratch}/map.json`, ...more]);
    return { code: exitCode, out: stdout.toString(), err: stderr.toString() };
  };
  return check({ ...plan, designDiagram: check(plan, '--mermaid').out }, ...args);
}

test('a requirement may be left to another ticket in the map that proves it', () => {
  for (const args of [[], ['--audit-packet']]) {
    expect(run([store('page'), page()], ...args)).toMatchObject({ code: 0, err: '' });
    expect(run([page(), store('page')], ...args)).toMatchObject({ code: 0, err: '' });
  }
});

test('every other value fails and names the requirement', () => {
  const other = 'tickets[0]: requirement "refused": laterPr must be the exact id of another ticket in this map';
  const unproven = 'tickets[0]: requirement "refused": ticket "page" must prove it itself';
  for (const [laterPr, second, message] of [
    ['Page', page(), other], [' page', page(), other], ['page\n', page(), other], ['pagе', page(), other], ['missing', page(), other],
    ['https://github.com/example/repo/pull/9', page(), other], ['example/repo#9', page(), other], ['none', page(), other],
    ['page', page([entry('stored')], ['stored']), unproven],
  ]) {
    const tickets = [store(laterPr), second];
    expect(laterIssues(tickets), laterPr).toContain(message);
    for (const args of [[], ['--audit-packet']]) expect(run(tickets, ...args), laterPr).toMatchObject({ code: 1, out: '', err: expect.stringContaining(message) });
  }
  for (const laterPr of ['store', '', ' ', null, 7, ['page'], '\ud800']) {
    const tickets = [store(laterPr), page()], message = 'requirement "refused": laterPr must be the id of another ticket';
    expect(validateProof(tickets[0]).join('\n'), String(laterPr)).toContain(message);
    expect(run(tickets)).toMatchObject({ code: 1, err: expect.stringContaining(message) });
  }
  // Two tickets that point at each other, and a chain, prove nothing.
  const chain = [store('page'), page([entry('refused', { laterPr: 'last' })]), ticket('last', ['refused'], [entry('refused')])];
  expect(laterIssues(chain)).toEqual([unproven]);
  expect(run(chain).code).toBe(1);
  const both = [store('page'), page([entry('stored'), entry('refused', { laterPr: 'store' })], ['stored', 'refused'])];
  expect(laterIssues(both)).toEqual([unproven, unproven.replace('tickets[0]', 'tickets[1]').replace('"page"', '"store"')]);
  expect(run(both).code).toBe(1);
});

test('a large map is checked quickly', () => {
  const ids = Array.from({ length: 40_000 }, (_, i) => `need-${i}`);
  const tickets = [ticket('first', ids, ids.map(id => entry(id, { laterPr: 'last' }))), ...ids.map(id => ({ id })), ticket('last', ids, ids.map(id => entry(id)))];
  const started = performance.now();
  expect(laterIssues(tickets)).toEqual([]);
  expect(performance.now() - started).toBeLessThan(2_000);
}, 60_000);

test('bad maps return issues instead of throwing', () => {
  for (const tickets of [undefined, null, 7, [], [null], [{}], [{ proof: 'x' }], [{ proof: [null, 1] }]]) expect(laterIssues(tickets)).toEqual([]);
  // The requirement itself is checked elsewhere, so an unusable one must not hide those messages.
  const nested = JSON.parse('['.repeat(50_000) + ']'.repeat(50_000));
  for (const requirement of [nested, null, 7, '', { a: 1 }]) {
    const broken = store('page');
    broken.proof[1].requirement = requirement;
    expect(laterIssues([broken, page()])).toEqual([]);
    expect(validateProof(broken)).toEqual(['proof[1].requirement must be nonempty text', 'requirement "refused" has no proof entry']);
  }
  for (const second of [null, {}, { id: 'page' }, { id: 'page', proof: [null] }]) expect(laterIssues([store('page'), second])).toHaveLength(1);
});

test('a ticket that leaves its only requirement to another passes and its receipt can be complete', () => {
  const only = ticket('groundwork', ['refused'], [entry('refused', { laterPr: 'page' })]);
  const tickets = [only, page([entry('refused'), entry('stored')], ['refused', 'stored'])];
  expect(run(tickets)).toMatchObject({ code: 0, err: '' });
  const receipt = { verdict: 'APPROVE', proof: 'a'.repeat(64), unrequested: [], results: { refused: { result: 'Not proven', checked: 'Left to page' } } };
  const result = change => validateResults({ ticket: only, proof: 'a'.repeat(64), receipt: { ...receipt, ...change } });
  expect(result()).toEqual({ errors: [], approves: true, flags: [] });
  expect(result({ results: {} })).toMatchObject({ approves: false, errors: ['missing result: refused'] });
  expect(result({ results: { refused: { result: 'Not met', checked: 'Breaks it' } } }).approves).toBe(false);
});

test('changing the later ticket makes the votes stale', () => {
  const url = 'https://github.com/example/repo/pull/7', scope = { digest: 'a'.repeat(64), paths: ['src/store/a.js'] };
  const { spec, approvalRef, votes } = audited({ tickets: [store('page')] }).scopeAudit;
  const facts = submitted => prScopeAudit({ url }, scope, { url, digest: scope.digest, ticket: submitted, spec, approvalRef, votes: votes.store });
  expect(facts(store('page')).status).toBe('pass');
  expect(facts(store('last'))).toMatchObject({ status: 'unknown', evidence: { reason: expect.stringContaining('stale binding') } });
  expect(facts(store(undefined))).toMatchObject({ status: 'unknown', evidence: { reason: expect.stringContaining('stale binding') } });
});

test('help documents how to leave a requirement to a later ticket', () => {
  expect(Bun.spawnSync([process.execPath, script, '--help']).stdout.toString()).toContain('laterPr');
});
