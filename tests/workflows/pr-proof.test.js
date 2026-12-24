import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { exceptionBlock, seatRules } from '../../skills/axstack/scripts/council-evidence.js';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';
import { PROOF_KINDS } from '../../skills/axstack/scripts/pr-scope-audit.js';
import { PROOF_ROLES, fingerprint, writeTable } from '../../skills/axstack/scripts/proof-record.js';
import { packetScope } from '../../skills/axstack/scripts/review-packet.js';
import rubric from '../../skills/axstack/scripts/review-rubric.json';
import { ticketDigest } from '../../skills/axstack/scripts/scope-audit.js';
import { ABSENT, FIELDS, UNCHECKED } from '../../skills/axstack/scripts/review-read.js';
import { fullReview } from '../../skills/axstack/scripts/review-marker.js';
import { bindingLine, receiptLine, runOf, T3_0_1_17 } from './private-review-fixture.js';
import { audited } from './scope-audit-fixture.js';

const dir = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/pr-proof-`);
const repo = `${dir}/repo`;
const cli = `${import.meta.dir}/../../bin/axstack-entry.js`;
const env = { ...gitEnv(), HOME: dir, GIT_CONFIG_GLOBAL: `${dir}/.gitconfig`, GIT_CONFIG_NOSYSTEM: '1', TZ: 'UTC' };
const url = 'https://github.com/example/repo/pull/7';
const asset = name => `https://github.com/user-attachments/assets/${name}`;
const sha = value => new Bun.CryptoHasher('sha256').update(value).digest('hex');
let base, head, later, movedBase;

function git(...args) {
  const run = Bun.spawnSync(gitArgv('-C', repo, '-c', 'user.name=Tester', '-c', 'user.email=test@example.test', ...args), { env });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  return run.stdout.toString().trim();
}
function commit(path, text, message) {
  writeFileSync(`${repo}/${path}`, text);
  git('add', '-A');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
}
beforeAll(() => {
  mkdirSync(repo);
  git('init', '-q');
  base = commit('invites.test.js', 'test\n', 'test: start fixture');
  head = commit('invites.js', 'export const expired = 410;\n', 'feat: refuse expired invites');
  later = commit('invites.js', '// Gone\nexport const expired = 410;\n', 'docs: explain the status');
  git('checkout', '-q', '--detach', base);
  movedBase = commit('other.js', 'export {};\n', 'feat: add unrelated work');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function council(exception, decision = 'grant') {
  const brief = `${seatRules}\nCan this proof be excused?`;
  const packet = `${seatRules}\n${exceptionBlock(exception)}\n`;
  const seats = [['openai', 'gpt-6.3-astra'], ['claude', 'claude-fable-5-2'], ['google', 'gemini-4-neon']];
  const seat = (kind, i) => ({ lab: seats[i][0], model: seats[i][1], effort: 'high', run: `run:thread:${kind}${i}:ordinal:1` });
  return {
    format: 'axstack-council-evidence/1', phase: 'recovery', brief, briefDigest: sha(brief), packet, packetDigest: sha(packet), exception,
    proposals: [0, 1, 2].map(i => ({ ...seat('p', i), label: 'ABC'[i], briefDigest: sha(brief) })),
    judges: [0, 1, 2].map(i => ({
      ...seat('j', i), packetDigest: sha(packet), rank: ['A', 'B', 'C'], strongestIdea: 'Replay it',
      objections: [{ label: 'C', evidence: 'invites.js:1 has no replay' }],
      decision: i === 2 ? decision : 'grant', decisionReason: 'No sandbox exists', exceptionDigest: ticketDigest(exception),
    })),
  };
}

const plan = [
  { requirement: 'expired-invite', name: 'Expired invite is refused', kinds: ['endpoint'], expected: '410' },
  { requirement: 'invite-page', name: 'Invite page explains it', kinds: ['ui-motion'], expected: 'Notice' },
  { requirement: 'invite-email', name: 'Invite email is sent', kinds: ['background'], expected: 'Sent', laterPr: 'email-ticket' },
];
const shot = (role, more = {}) => ({ role, summary: `Shows ${role}`, url: asset(role), sha256: sha(role), ...more });

/** One otherwise green PR. Later values derive from earlier ones, so each option changes one thing. */
function build({ proof = plan, to = head, forge = base, drop = [], items = [shot('screenshot'), shot('video')], cover, round = 1 } = {}) {
  const ticket = {
    id: 'invites', revision: 'v1', source: 'spec', outcome: 'Refuse expired invites', owner: 'Tester', target: 'fixture',
    paths: ['*.js'], testPaths: ['invites.test.js'], dependencies: [], exclusions: [], acceptanceChecks: ['Open an old invite'],
    falseSuccess: 'No change', evidence: ['Test output'], requirementIds: ['expired-invite', 'invite-page', 'invite-email'],
    ...(proof && { proof, requirementIds: proof.map(({ requirement }) => requirement) }),
  };
  const exception = cover && {
    format: 'axstack-proof-exception/1', requirement: 'invite-page', head: to, ticketDigest: ticketDigest(ticket), covers: cover,
    impossible: 'No device can record it', couldBreak: 'The notice may not move', weakerProof: 'A still image',
    followUp: { who: 'Release owner', how: 'Record it', when: 'Within a day' },
  };
  const shown = { 'expired-invite': ['request-response', 'failure-response'].map(role => ({ role, summary: '410' })), 'invite-page': items };
  const record = {
    format: 'axstack-proof/1', base, head: to, ticketDigest: ticketDigest(ticket),
    requirements: Object.entries(shown).filter(([requirement]) => ticket.requirementIds.includes(requirement)).map(([requirement, all]) => ({
      requirement, builtIn: ['invites.js'], commit: to, result: 'As expected', proof: all.filter(({ role }) => !drop.includes(role)),
      ...(exception && requirement === 'invite-page' && { exception: ticketDigest(exception) }),
    })),
  };
  const reviewed = packetScope(repo, base, to), { digest } = packetScope(repo, forge, to);
  // Missing proof without an exception has no table, so the PR shows an empty one.
  let table = 'No table';
  try {
    table = writeTable({ ticket, record });
  } catch {}
  // GitHub leaves comments out of the page.
  const html = Bun.markdown.html(table).replace(/<!--[\s\S]*?-->/g, '').replaceAll('<table>', '<markdown-accessiblity-table><table role="table">').replaceAll('</table>', '</table></markdown-accessiblity-table>');
  const receipt = lab => ({
    digest: reviewed.digest, round, lab, run: `run-${lab}`, verdict: 'APPROVE', proof: fingerprint(record), unrequested: [], signals: {},
    angles: Object.fromEntries(Object.keys(rubric).map(id => [id, 'checked'])), paths: { 'invites.js': 'checked' },
    results: Object.fromEntries(ticket.requirementIds.map(id => [id, { checked: 'repeated it',
      result: id === 'invite-email' || (cover && id === 'invite-page') ? 'Not proven' : 'Met' }])),
  });
  const { scopeAudit } = audited({ tickets: [ticket] });
  const marker = lab => `<!-- axstack-review r=${round} sha=${to} lab=${lab} base=${base} scope=full digest=${reviewed.digest} -->`;
  return {
    pr: {
      url, createdAt: '2026-12-01T00:00:00Z', headRefOid: to, baseRefOid: forge, baseTipOid: forge, authorLabs: ['openai'], unresolvedThreads: 0,
      body: proof ? `Refuse expired invites\n\n${table}\n` : 'Refuse expired invites', bodyHTML: `<p dir="auto">Refuse expired invites</p>\n${html}`,
      comments: [`Proof\n${items.map(item => `![proof](${item.url})`).join('\n')}`, marker('google'), marker('claude')].map(body => ({ body })),
      ciRuns: [{ workflow: 'ci', event: 'pull_request', id: 1, attempt: 1, headSha: to, testedBaseSha: forge }], ciRunsTruncated: false,
      checks: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    },
    evidence: {
      scopeAudit: { ...scopeAudit, votes: scopeAudit.votes.invites, ticket, url, digest }, isolation: { groups: [] },
      entrypoints: [{ subsystem: 'invites', paths: ['invites.js'], entrypoint: { path: 'invites.js', line: 1 },
        tests: [{ path: 'invites.test.js', start: 1, end: 1 }], command: 'bun test', result: { head: to, exitCode: 0 } }],
      logicalScope: { digest, run: 'run-1', status: 'completed', provider: 'claudeAgent', model: 'claude-haiku-5-5', effort: 'medium',
        verdict: 'one', splitPoints: [], reason: 'one deliverable' },
      proofRecord: record, proofBlockHtml: html, receipts: [receipt('google'), receipt('claude')], ...(exception && { proofExceptions: [council(exception)] }),
    },
  };
}
const without = (value, ...keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
const older = evidence => without(evidence, 'proofRecord', 'proofBlockHtml', 'proofExceptions', 'receipts');

function facts({ pr, evidence }, ...flags) {
  const args = ['pr', 'facts', '--repo', repo, '--base', pr?.baseRefOid ?? base, '--head', pr?.headRefOid ?? head,
    '--effect', 'below-staging', '--json', ...flags];
  for (const [flag, data] of [['--pr-file', pr], ['--evidence', evidence]]) {
    if (!data) continue;
    writeFileSync(`${dir}/${flag}.json`, JSON.stringify(data));
    args.push(flag, `${dir}/${flag}.json`);
  }
  const run = Bun.spawnSync([process.execPath, '--no-env-file', cli, ...args], { env, cwd: dir });
  expect([0, 2], run.stderr.toString()).toContain(run.exitCode);
  return { code: run.exitCode, ...JSON.parse(run.stdout.toString()) };
}
const ready = state => {
  const { code, ready, terms: { proof, receipts } } = facts(state, '--ready');
  return { code, ready, proof: proof.status, receipts: receipts.status, seen: { proof: proof.evidence, receipts: receipts.evidence } };
};
const passes = { code: 0, ready: 'pass', proof: 'pass', receipts: 'pass' };
const held = (proof, receipts = 'unknown') => ({ code: 2, ready: 'hold', proof, receipts });
const errors = (term, ...found) => ({ seen: { [term]: { errors: expect.arrayContaining(found.map(text => expect.stringContaining(text))) } } });

test('the help names every field that the proof terms read', () => {
  const { stdout } = Bun.spawnSync([process.execPath, '--no-env-file', cli, 'pr', 'facts', '--help'], { env });
  for (const name of ['--ready', 'proofRecord', 'proofBlockHtml', 'proofExceptions', 'receipts', 'bodyHTML']) expect(stdout.toString()).toContain(name);
});

test('without the new evidence every earlier term, count and exit code stays the same', () => {
  const { pr, evidence } = build();
  const na = ['reviewers', 'merge-queue', 'scope-lock'];
  const earlier = ['stop-paths', 'effect', 'commit-hygiene', 'pr-body', 'reviewers', 'merge-queue', 'scope-lock', 'head-match', 'checks',
    'ci-fresh', 'full-review', 'entrypoint-evidence', 'author-isolation', 'scope-audit', 'logical-scope', 'cross-lab-review'];
  const snapshot = ['entrypoint-evidence', 'author-isolation', 'scope-audit', 'logical-scope'];
  for (const [state, code, unknown] of [
    [{ pr, evidence: older(evidence) }, 0, []],
    [{ pr }, 2, snapshot],
    [{ pr: { ...pr, comments: [] } }, 2, [...snapshot, 'full-review', 'cross-lab-review']],
  ]) {
    const result = facts(state);
    const statuses = Object.entries(without(result.terms, 'proof', 'receipts')).map(([name, { status }]) => [name, status]);
    expect(statuses).toEqual(earlier.map(name => [name, na.includes(name) ? 'n/a' : unknown.includes(name) ? 'unknown' : 'pass']));
    expect(result).toMatchObject({ code, base, head, mergeBase: base, summary: { pass: 13 - unknown.length, fail: 0, unknown: unknown.length } });
    expect(Object.keys(result)).toEqual(expect.arrayContaining(['code', 'base', 'head', 'mergeBase', 'terms', 'summary']));
  }
});

test('every kind of proof a ticket can name has its roles', () => {
  expect(Object.keys(PROOF_ROLES)).toEqual([...PROOF_KINDS]);
});

test('a complete PR passes and leaving out any part of the evidence holds Ready', () => {
  const state = build(), { pr, evidence } = state;
  expect(ready(state)).toMatchObject({ ...passes, seen: {
    proof: { ticket: 'invites', fingerprint: fingerprint(evidence.proofRecord), moved: false, missing: {}, excused: [], errors: [] },
    receipts: { round: 1, reviews: [{ lab: 'google', run: 'run-google' }, { lab: 'claude', run: 'run-claude' }], flags: [], errors: [] },
  } });
  for (const partial of [{}, { pr }, { evidence }, { pr, evidence: older(evidence) }, { pr, evidence: without(evidence, 'proofRecord') },
    { pr, evidence: without(evidence, 'scopeAudit') }]) expect(ready(partial)).toMatchObject(held('unknown'));
  expect(ready({ pr, evidence: without(evidence, 'receipts') })).toMatchObject(held('pass'));
  const unapproved = { ...evidence.scopeAudit, votes: evidence.scopeAudit.votes.slice(1) };
  expect(ready({ pr, evidence: { ...evidence, scopeAudit: unapproved } })).toMatchObject(held('unknown'));
});

test('a draft continues without proof and can check new evidence early', () => {
  const { pr, evidence } = build();
  const draft = facts({ pr, evidence: older(evidence) });
  expect(draft).toMatchObject({ code: 0, ready: 'not-checked', summary: { na: 5 } });
  for (const name of ['proof', 'receipts']) {
    expect(draft.terms[name]).toMatchObject({ status: 'n/a', evidence: { reason: expect.stringContaining('not checked') } });
  }
  expect(facts({ pr, evidence })).toMatchObject({ code: 0, ready: 'not-checked', terms: { proof: { status: 'pass' }, receipts: { status: 'pass' } } });
  expect(facts({ pr, evidence: without(evidence, 'receipts') })).toMatchObject({ code: 2, ready: 'not-checked',
    terms: { proof: { status: 'pass' }, receipts: { status: 'unknown' } } });
});

test('Ready never waives another term', () => {
  const state = build();
  state.pr.checks[0].conclusion = 'FAILURE';
  expect(ready(state)).toMatchObject({ ...passes, code: 2, ready: 'hold' });
});

test('the approved ticket sets the required list, not the PR text', () => {
  const { pr, evidence } = build(), small = build({ proof: plan.slice(0, 1) });
  const proofRecord = { ...evidence.proofRecord, requirements: evidence.proofRecord.requirements.slice(0, 1) };
  expect(ready({ pr: { ...pr, body: small.pr.body }, evidence: { ...evidence, proofRecord } }))
    .toMatchObject({ ...held('fail'), ...errors('proof', 'invite-page needs exactly one record') });
  expect(ready(build({ proof: null }))).toMatchObject({ ...held('fail'), ...errors('proof', 'proof must be', 'has no proof entry') });
});

test('a later commit and an edited visible table fail', () => {
  const old = build(), next = build({ to: later });
  expect(ready(next)).toMatchObject(passes);
  next.pr.body = old.pr.body;
  next.evidence.proofRecord = old.evidence.proofRecord;
  expect(ready(next)).toMatchObject({ ...held('fail'), ...errors('proof', 'record head is not the PR head') });
  old.pr.body = old.pr.body.replace('As expected', 'Better than expected');
  expect(ready(old)).toMatchObject({ ...held('fail'), ...errors('proof', 'PR table differs') });
  const page = build();
  page.pr.bodyHTML = page.pr.bodyHTML.replace('As expected', 'Better than expected');
  expect(ready(page)).toMatchObject({ ...held('fail'), ...errors('proof', 'GitHub does not show the proof table') });
  page.pr.bodyHTML = null;
  expect(ready(page)).toMatchObject({ ...held('fail'), ...errors('proof', 'GitHub rendering of the PR body is missing') });
  const { pr, evidence } = build();
  expect(ready({ pr, evidence: without(evidence, 'proofBlockHtml') })).toMatchObject({ ...held('fail'), ...errors('proof', 'GitHub rendering of the proof block is missing') });
  // A rendering of an older table cannot stand in for the current one.
  const stale = { ...evidence, proofBlockHtml: evidence.proofBlockHtml.replace('As expected', 'Better than expected') };
  expect(ready({ pr, evidence: stale })).toMatchObject({ ...held('fail'), ...errors('proof', 'GitHub does not show the proof table') });
});

test('the table links each public attachment, and the driver checks the file itself', () => {
  const { pr, evidence } = build();
  for (const role of ['screenshot', 'video']) expect(pr.bodyHTML).toContain(`href="${asset(role)}"`);
  // GitHub shows attachments at signed addresses, so the script does not judge how a comment shows them.
  expect(ready({ pr: { ...pr, comments: pr.comments.slice(1) }, evidence })).toMatchObject(passes);
  const linked = pr.bodyHTML.replace(`href="${asset('video')}"`, `href="${asset('other')}"`);
  expect(ready({ pr: { ...pr, bodyHTML: linked }, evidence })).toMatchObject({ ...held('fail'), ...errors('proof', 'GitHub does not show the proof table') });
  const help = Bun.spawnSync([process.execPath, '--no-env-file', cli, 'pr', 'facts', '--help'], { env }).stdout.toString().replace(/\s+/g, ' ');
  expect(help).toContain('must download each one and compare its SHA-256 with the record');
  const kept = build({ items: [shot('screenshot', { url: undefined, private: true }), shot('video')] });
  expect(ready(kept)).toMatchObject(passes);
});

test('a missing screenshot fails even with a Council exception', () => {
  expect(ready(build({ drop: ['screenshot'] }))).toMatchObject({ ...held('fail'), seen: { proof: { missing: { 'invite-page': ['screenshot'] } } } });
  for (const [drop, cover] of [[['screenshot'], ['screenshot']], [['screenshot', 'video'], ['video']]]) {
    const result = ready(build({ drop, cover }));
    expect(result).toMatchObject(held('fail'));
    expect(result.seen.proof.missing['invite-page']).toContain('screenshot');
  }
});

test('one granted exception excuses only its own missing proof', () => {
  const excused = (changes = {}, options = {}) => {
    const state = build({ drop: ['video'], cover: ['video'], ...options });
    return ready({ ...state, evidence: { ...state.evidence, ...changes } });
  };
  const [granted] = build({ drop: ['video'], cover: ['video'] }).evidence.proofExceptions, { exception } = granted;
  expect(excused()).toMatchObject({ ...passes, seen: { proof: { missing: {}, excused: ['invite-page'] } } });
  for (const proofExceptions of [
    undefined, [], [null], 'granted', [granted, granted], [council(exception, 'refuse')],
    ...[{ head: base }, { requirement: 'expired-invite' }, { ticketDigest: sha('other') }].map(change => [council({ ...exception, ...change })]),
    [granted, council({ ...exception, impossible: 'Another reason' })],
  ]) expect(excused({ proofExceptions }), JSON.stringify(proofExceptions)?.slice(0, 80)).toMatchObject(held('fail'));
  // Named by a record but the proof is present, refused or granted, then supplied without any record naming it.
  expect(excused({ proofExceptions: [council(exception, 'refuse')] }, { drop: [] }))
    .toMatchObject({ ...held('fail'), ...errors('proof', 'judge google refused') });
  expect(excused({}, { drop: [] })).toMatchObject({ ...held('fail'), ...errors('proof', 'covers proof that is not missing') });
  const unused = build();
  expect(ready({ ...unused, evidence: { ...unused.evidence, proofExceptions: [granted] } }))
    .toMatchObject({ ...held('fail'), ...errors('proof', 'no record names') });
});

test('an identical PR on a moved base keeps its proof only when CI passes there', () => {
  const moved = changes => {
    const state = build({ forge: movedBase });
    return ready({ ...state, pr: { ...state.pr, ...changes } });
  };
  const { ciRuns: [run] } = build({ forge: movedBase }).pr;
  expect(moved()).toMatchObject({ ...passes, seen: { proof: { moved: true } } });
  expect(moved({ ciRuns: [{ ...run, testedBaseSha: base }] })).toMatchObject(held('fail'));
  expect(moved({ ciRunsTruncated: true })).toMatchObject(held('unknown'));
  expect(moved({ checks: [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }] })).toMatchObject(held('fail'));
  // Incomplete or rewritten history cannot show that nothing of the PR landed.
  const unproven = { ...held('fail'), ...errors('proof', 'record base differs') };
  for (const file of ['shallow', 'info/grafts']) {
    mkdirSync(`${repo}/.git/info`, { recursive: true });
    writeFileSync(`${repo}/.git/${file}`, `${base}\n`);
    expect(moved(), file).toMatchObject(unproven);
    expect(ready(build()), file).toMatchObject(passes);
    rmSync(`${repo}/.git/${file}`);
  }
  git('replace', '--graft', head, movedBase);
  expect(moved()).toMatchObject(unproven);
  git('replace', '-d', head);
  expect(moved()).toMatchObject(passes);
});

test('replacing a screenshot after approval cancels both receipts', () => {
  const approved = build(), replaced = build({ items: [shot('screenshot', { sha256: sha('new') }), shot('video')] });
  replaced.evidence.receipts = approved.evidence.receipts;
  expect(ready(replaced)).toMatchObject({ ...held('pass', 'fail'), ...errors('receipts', 'google: proof mismatch', 'claude: proof mismatch') });
});

test('approval needs two current receipts from separate independent reviewers', () => {
  const { pr, evidence } = build(), [first, second] = evidence.receipts;
  const failed = (receipts, message, changes = {}) => {
    const result = ready({ pr: { ...pr, ...changes }, evidence: { ...evidence, receipts } });
    expect(result, message).toMatchObject(held('pass', 'fail'));
    expect(result.seen.receipts.errors.join('\n')).toContain(message);
  };
  failed([first], 'exactly two');
  failed([first, second, second], 'exactly two');
  failed([first, { ...second, lab: 'Google' }], 'distinct labs');
  failed([first, { ...second, run: first.run }], 'distinct runs');
  // A receipt may name the model while its marker names the lab.
  expect(ready({ pr, evidence: { ...evidence, receipts: [{ ...first, lab: 'gemini-4-neon' }, second] } })).toMatchObject(passes);
  // A model id names its lab, so one lab never counts twice and an author never reviews.
  const named = (lab, changes) => {
    const [proof, one, two] = pr.comments;
    failed([first, { ...second, lab }], changes.message, { comments: [proof, one, { body: two.body.replace('lab=claude', `lab=${lab}`) }], ...changes.pr });
  };
  named('gemini-4-neon', { message: 'distinct labs' });
  named('gpt-6.3-astra', { message: 'openai is an author lab' });
  named('claude-fable-5-2', { message: 'claude is an author lab', pr: { authorLabs: ['claude-opus-5-6'] } });
  named('someone', { message: 'invalid lab someone' });
  failed([first, second], 'invalid lab mystery', { authorLabs: ['openai', 'mystery'] });
  failed([first, second], 'google: no accepted review', { authorLabs: ['google'] });
  failed([first, second], 'claude: no accepted review', { comments: pr.comments.slice(0, 2) });
  const [, ...markers] = build({ round: 2 }).pr.comments;
  failed([first, second], 'google: no accepted review', { comments: [...pr.comments, ...markers] });
  failed([first, { ...second, digest: sha('other') }], 'claude: no accepted review');
  failed([first, { ...second, paths: {} }], 'claude: missing or invalid paths');
  failed([first, { ...second, verdict: 'REQUEST_CHANGES' }], 'claude: does not approve');
  failed([first, null], 'no accepted review');
  expect(ready({ pr: { ...pr, reviewsTruncated: true, unresolvedThreads: 1 }, evidence })).toMatchObject(held('pass'));
  // Missing review data is unknown, so nobody repeats a review that was never missing.
  expect(ready({ pr: { ...pr, reviewsTruncated: true }, evidence })).toMatchObject(held('pass'));
  // Open feedback holds the PR on its own, and the receipts still say what is wrong with them.
  for (const open of [{ unresolvedThreads: 1 }, { reviews: [{ id: 'r', state: 'CHANGES_REQUESTED', author: { login: 'person', __typename: 'User' }, commit: { oid: head } }] }]) {
    expect(ready({ pr: { ...pr, ...open }, evidence })).toMatchObject({ ...held('pass', 'pass') });
    failed([first, { ...second, proof: sha('old') }], 'claude: proof mismatch', open);
  }
  const flagged = { ...second, unrequested: [{ change: 'Renamed a file', note: 'Harmless' }] };
  expect(ready({ pr, evidence: { ...evidence, receipts: [first, flagged] } }))
    .toMatchObject({ ...passes, seen: { receipts: { flags: ['claude: unrequested change: Renamed a file'] } } });
});

test('both receipts judge the same review packet', () => {
  // Each reviewer passes against its own base here, so only the pair shows the difference.
  const old = build({ forge: movedBase }), { digest } = packetScope(repo, movedBase, head);
  const renew = (state, ...labs) => {
    const { pr, evidence } = structuredClone(state), before = evidence.receipts[0].digest;
    for (const lab of labs) {
      const entry = pr.comments.find(({ body }) => body.includes(`lab=${lab} `));
      entry.body = entry.body.replace(`base=${base}`, `base=${movedBase}`).replace(before, digest);
      evidence.receipts.find(receipt => receipt.lab === lab).digest = digest;
    }
    return { pr, evidence };
  };
  expect(digest).not.toBe(old.evidence.receipts[0].digest);
  expect(ready(old)).toMatchObject(passes);
  expect(ready(renew(old, 'google', 'claude'))).toMatchObject(passes);
  for (const lab of ['google', 'claude']) expect(ready(renew(old, lab))).toMatchObject({ ...held('pass', 'fail'), ...errors('receipts', 'receipts need the same digest') });
});

test('two merge-bases leave private reviews unknown with the reason', () => {
  const merge = (...parents) => git('commit-tree', 'HEAD^{tree}', '-m', 'merge', ...parents.flatMap(parent => ['-p', parent]));
  const state = privately();
  Object.assign(state.pr, { baseRefOid: merge(head, movedBase), headRefOid: merge(movedBase, head) });
  const { terms } = facts(state);
  for (const name of ['full-review', 'cross-lab-review']) {
    expect(terms[name], name).toMatchObject({ status: 'unknown', evidence: { reason: 'no unique review scope' } });
    expect(terms[name].evidence.bases.toSorted(), name).toEqual([head, movedBase].toSorted());
  }
});

test('malformed evidence holds instead of crashing or passing', () => {
  const { pr, evidence } = build();
  for (const proofRecord of [null, 1, 'x', [], {}, { ...evidence.proofRecord, requirements: [null] }]) {
    expect(ready({ pr, evidence: { ...evidence, proofRecord } })).toMatchObject({ code: 2, ready: 'hold', receipts: 'unknown' });
  }
  for (const receipts of [null, 1, 'x', {}, [1, 'x']]) {
    expect(ready({ pr, evidence: { ...evidence, receipts } })).toMatchObject({ code: 2, ready: 'hold', proof: 'pass' });
  }
  for (const comments of [[null, 7], {}]) {
    expect(ready({ pr: { ...pr, comments }, evidence })).toMatchObject({ code: 2, ready: 'hold', receipts: 'unknown' });
  }
});

/** The same PR with its reviews kept private: no marker and both saved T3 runs. `runs` changes one part of either. */
function privately(state = build(), { runs = [{}, {}] } = {}) {
  const { pr, evidence } = state;
  const reviewRuns = evidence.receipts.map((receipt, i) => {
    const { round, digest } = receipt;
    return runOf({ receipt, binding: bindingLine({ round, base, head: pr.headRefOid, digest }), ...runs[i] });
  });
  const complete = { reviews: [], reviewsTruncated: false, commentsTruncated: false };
  return {
    pr: { ...pr, ...complete, createdAt: '2027-02-01T00:00:00Z', comments: pr.comments.slice(0, 1) },
    evidence: { ...evidence, reviewRuns },
  };
}
const review = (state, ...flags) => {
  const { terms } = facts(state, '--ready', ...flags);
  return [terms['full-review'].status, terms['cross-lab-review'].status, terms.receipts.status];
};

test('two private approvals pass with nothing about the review on the PR', () => {
  const state = privately();
  expect(JSON.stringify(state.pr)).not.toContain('axstack-review');
  expect(ready(state)).toMatchObject(passes);
  const bare = privately(), [{ task }] = bare.evidence.reviewRuns;
  task.link = task.link.slice(9, -1);
  expect(ready(bare)).toMatchObject(passes);
  expect(ready(privately(build(), { runs: [{ executed: 'gemini-4-neon-high' }, {}] }))).toMatchObject(passes);
});

test('private approvals cover only the exact base they judged', () => {
  const state = privately(build({ forge: movedBase }));
  expect(ready(state)).toMatchObject({ ...held('pass', 'fail') });
  expect(review(state)).toEqual(['fail', 'fail', 'fail']);
});

test('both prompts must name the revision and round that are judged now', () => {
  const { digest } = build().evidence.receipts[0], now = { round: 1, base, head, digest };
  for (const change of [{ base: movedBase }, { head: later }, { digest: sha('x') }, { round: 2 }]) {
    const other = { binding: bindingLine({ ...now, ...change }) };
    for (const runs of [[other, {}], [{}, other], [other, other]]) {
      expect(review(privately(build(), { runs })), JSON.stringify(change)).not.toContain('pass');
    }
  }
  // Receipts and prompts that agree with each other still cover only what they judged.
  const foreign = build();
  for (const receipt of foreign.evidence.receipts) receipt.digest = sha('x');
  expect(review(privately(foreign))).not.toContain('pass');
  const right = { binding: bindingLine(now) };
  expect(review(privately(foreign, { runs: [right, right] }))).not.toContain('pass');
  const { evidence } = privately(build({ to: later }));
  expect(review({ ...privately(), evidence })).not.toContain('pass');
});

test('each prompt holds the binding line once, whole and on its own', () => {
  const { digest } = build().evidence.receipts[0], now = { round: 1, base, head, digest };
  const line = bindingLine(now);
  for (const binding of ['', `${line}\n${line}`, `${line}\n${bindingLine({ ...now, round: 2 })}`, `${line} please`,
    `Use ${line}`, line.replace(head, head.slice(0, 12)), line.replace(' round=1', ''), line.toUpperCase()]) {
    expect(review(privately(build(), { runs: [{}, { binding }] })), binding).not.toContain('pass');
  }
});

test('both seats judge the same round', () => {
  const state = build();
  state.evidence.receipts[1].round = 2;
  expect(review(privately(state))).not.toContain('pass');
  for (const round of [0, -1, 1.5, '1', null]) {
    expect(review(privately(build({ round }))), String(round)).not.toContain('pass');
  }
});

test('the round limit applies to the round that both seats judged', () => {
  const at = (round, ...flags) => review(privately(build({ round })), ...flags);
  expect(at(2)).toEqual(['pass', 'pass', 'pass']);
  expect(at(3)).toEqual(['pass', 'fail', 'pass']);
  expect(at(3, '--security')).toEqual(['pass', 'pass', 'pass']);
  expect(at(4, '--security')).toEqual(['pass', 'fail', 'pass']);
  expect(at(4, '--security', '--after-council')).toEqual(['pass', 'pass', 'pass']);
});

test('missing or invalid author labs hold', () => {
  for (const authorLabs of [undefined, null, [], 'openai', [''], [7], ['openai', 'mystery'], ['claude'], ['claude-opus-5-6']]) {
    const state = privately();
    state.pr.authorLabs = authorLabs;
    expect(review(state), JSON.stringify(authorLabs)).not.toContain('pass');
  }
  // A lab that an older PR names itself is added to the snapshot's list and never replaces it.
  const older = privately();
  Object.assign(older.pr, { createdAt: '2026-12-01T00:00:00Z', authorLabs: [], body: `${older.pr.body}\n<!-- axstack-author labs=openai -->` });
  expect(review(older)).not.toContain('pass');
});

test('a reviewer asked again counts by its latest reply, and an arrangement that T3 never shows holds', () => {
  const receipt = build().evidence.receipts[0], again = { earlier: `Approved.\n\n${receiptLine(receipt)}` };
  expect(ready(privately(build(), { runs: [again, {}] }))).toMatchObject(passes);
  const ids = run => run.thread.recentRuns.map(({ runId }) => runId);
  for (const edit of [
    // The second reply takes the first approval back, although task_status still shows the first.
    run => { run.thread.items.at(-1).text = 'I found a defect. REQUEST_CHANGES.'; },
    // The second run gave no reply, so the first approval must not count for it.
    run => { run.thread.items.splice(2); },
    // A later message was cut from the copy, or a whole exchange in the middle was.
    run => { run.thread.nextPosition += 2; }, run => { run.thread.earlierPosition = 3; },
    run => { run.thread.items.splice(1, 2); }, run => { run.thread.items.splice(1, 1); }, run => { run.thread.items.splice(2, 1); },
    run => { for (const item of run.thread.items) [item.runId] = ids(run); },
    run => { const { items } = run.thread; [items[1].runId, items[2].runId] = [items[2].runId, items[1].runId]; },
    run => { run.thread.items[0].type = 'assistant_message'; }, run => { run.thread.items.at(-1).type = 'user_message'; },
    run => { run.thread.items[2].position = run.thread.items[1].position; },
    run => { run.task.link = run.task.link.replace('env-1', 'env-2'); }, run => { run.task.link = run.task.link.slice(run.task.link.indexOf('(')); },
  ]) {
    const state = privately(build(), { runs: [again, {}] });
    edit(state.evidence.reviewRuns[0]);
    expect(review(state), String(edit)).not.toContain('pass');
  }
});

const remote = { remote: true };

test('reviewers that ran on another host count like local ones', () => {
  for (const runs of [[remote, {}], [{}, remote], [remote, remote]]) expect(ready(privately(build(), { runs }))).toMatchObject(passes);
  // task_status may leave out every optional field.
  const bare = privately(build(), { runs: [remote, {}] }), [{ task }] = bare.evidence.reviewRuns;
  task.remoteChild = without(task.remoteChild, 'runId', 'title', 'stoppedThere', 'stopCount');
  expect(ready(bare)).toMatchObject(passes);
});

test('a remote reviewer asked again counts by its latest run', () => {
  const runs = [{ ...remote, earlier: 'Approved for now.' }, {}], state = privately(build(), { runs });
  expect(ready(state)).toMatchObject(passes);
  // The thread read and the receipt both name the first run, although a second one is listed.
  const [{ thread: { thread, recentRuns } }] = state.evidence.reviewRuns;
  const first = recentRuns.find(run => run.ordinal === 1).runId;
  thread.latestRunId = first;
  state.evidence.receipts[0].run = first;
  expect(review(state)).not.toContain('pass');
});

/** Change the first of two saved runs, which is remote unless `runs` says otherwise, and expect a hold. */
function hold(label, edit, runs = [remote, {}]) {
  const state = privately(build(), { runs });
  edit(state.evidence.reviewRuns[0]);
  expect(review(state), label).not.toContain('pass');
}

test('a remote read about another thread or run holds', () => {
  const relink = (from, to) => value => value.replace(from, to);
  const otherHost = relink('env-2', 'env-3'), otherThread = relink('child-google', 'child-other');
  const child = values => ({ task }) => Object.assign(task.remoteChild, values);
  hold('wrong environment', child({ environmentId: 'env-3' }));
  hold('wrong thread', child({ threadId: 'child-other' }));
  hold('task link to another thread', ({ task }) => { task.link = otherThread(task.link); });
  hold('thread link to another thread', ({ thread: { thread } }) => { thread.link = otherThread(thread.link); });
  hold('both links to another host', ({ task, thread: { thread } }) => {
    for (const read of [task, thread]) read.link = otherHost(read.link);
  });
  hold('run that is not listed', child({ runId: 'run-other' }));
  hold('echoed request', child({ target: {} }));
  hold('one thread in both seats', () => {}, [{ ...remote, child: 'child-one' }, { ...remote, child: 'child-one' }]);
});

const ONCE = ['local', 'remote'], AGAIN = ['local asked again', 'remote asked again'];
const LOCAL = ['local', 'local asked again'], REMOTE = ['remote', 'remote asked again'];
const ORIGIN = { environmentId: 'env-3', threadId: 'thread-9', title: 'Driver' };
const secondRequest = (creationSource, more) => ({ items }) => { items[2] = { ...without(items[2], 'senderThreadId'), creationSource, ...more }; };
const inLast = values => ({ items }) => { Object.assign(items.at(-1), values); };
const inFirst = values => ({ items }) => { Object.assign(items[0], values); };
const inEarlier = values => ({ items }) => { Object.assign(items[1], values); };
const inThread = values => ({ thread }) => { Object.assign(thread, values); };
const inTask = values => ({ task }) => { Object.assign(task, values); };
const inRun = values => ({ runs }) => { Object.assign(runs[0], values); };
const drop = (part, key) => read => { delete read[part][key]; };
const count = change => ({ thread, items }) => { thread.itemCount = change(items.at(-1).position); };

/** Each row was typed by hand from what T3 0.1.17 writes. Never compute a row or its result from the reader's own rules. */
const CASES = [
  ['pass', 'nothing changed', [...ONCE, ...AGAIN], () => {}],
  ['pass', 'later request from server without a sender', AGAIN, secondRequest('server')],
  ['pass', 'later request from provider without a sender', AGAIN, secondRequest('provider')],
  ['pass', 'local thread with an origin', LOCAL, inThread({ delegatedFrom: ORIGIN })],
  ['pass', 'local thread with a null origin', LOCAL, inThread({ delegatedFrom: null })],
  ['pass', 'first request without a sender', ONCE, ({ items }) => { delete items[0].senderThreadId; }],
  ['pass', 'first request with a null sender', ONCE, inFirst({ senderThreadId: null })],
  ['pass', 'reply with a null sender', ONCE, inLast({ senderThreadId: null })],
  ['pass', 'gaps between positions', ONCE, ({ thread, read, items }) => {
    items.at(-1).position = 40;
    read.nextPosition = 40;
    thread.itemCount = 41;
  }],
  ['pass', 'other display state', ONCE, inThread({ title: 'Renamed', group: { id: 'g', name: 'Mine' }, pinned: false, settled: false, settledAt: null,
    snoozed: true, snoozedUntil: '2027-01-03T01:00:00.000Z', archived: true, linkedPullRequest: { number: 7 } })],
  ['pass', 'status call that timed out', ONCE, inTask({ waitTimedOut: true })],
  ['pass', 'child that stopped on its host six times', REMOTE, ({ task }) => { Object.assign(task.remoteChild, { stoppedThere: true, stopCount: 6 }); }],

  ['hold', 'last reply from server', ONCE, inLast({ creationSource: 'server' })],
  ['hold', 'last reply from mcp', ONCE, inLast({ creationSource: 'mcp' })],
  ['hold', 'last reply with a sender', ONCE, inLast({ senderThreadId: 'thread-9' })],
  ['hold', 'earlier reply from server', AGAIN, inEarlier({ creationSource: 'server' })],
  ['hold', 'earlier reply from mcp', AGAIN, inEarlier({ creationSource: 'mcp' })],
  ['hold', 'earlier reply with a sender', AGAIN, inEarlier({ senderThreadId: 'thread-9' })],
  ['hold', 'first request from server', ONCE, inFirst({ creationSource: 'server' })],
  ['hold', 'first request from provider', ONCE, inFirst({ creationSource: 'provider' })],
  ['hold', 'first request from an unknown source', ONCE, inFirst({ creationSource: 'elsewhere' })],
  ['hold', 'later request from an unknown source', AGAIN, secondRequest('elsewhere')],
  ['hold', 'later request from web', AGAIN, secondRequest('web')],
  ['hold', 'later request by a user', AGAIN, secondRequest('server', { createdBy: 'user' })],
  ['hold', 'request with a malformed sender', ONCE, inFirst({ senderThreadId: 7 })],
  ['hold', 'thread created by a user', ONCE, inThread({ createdBy: 'user' })],
  ['hold', 'thread from server', ONCE, inThread({ creationSource: 'server' })],
  ['hold', 'thread from web', ONCE, inThread({ creationSource: 'web' })],
  ['hold', 'local thread without a parent', LOCAL, inThread({ parentThreadId: null })],
  ['hold', 'local thread that is no subagent', LOCAL, inThread({ relationshipToParent: null })],
  ['hold', 'local thread with a malformed origin', LOCAL, inThread({ delegatedFrom: { environmentId: 'env-3' } })],
  ['hold', 'fork', ONCE, inThread({ parentThreadId: 'thread-9', relationshipToParent: 'fork' })],
  ['hold', 'remote thread with a parent', REMOTE, inThread({ parentThreadId: 'thread-9' })],
  ['hold', 'remote thread with a relationship', REMOTE, inThread({ relationshipToParent: 'subagent' })],
  ['hold', 'remote thread without an origin', REMOTE, drop('thread', 'delegatedFrom')],
  ['hold', 'remote thread with a null origin', REMOTE, inThread({ delegatedFrom: null })],
  ['hold', 'remote thread with an empty origin', REMOTE, inThread({ delegatedFrom: {} })],
  ['hold', 'remote thread with an origin without a thread', REMOTE, inThread({ delegatedFrom: { environmentId: 'env-3' } })],
  ['hold', 'remote thread with a text origin', REMOTE, inThread({ delegatedFrom: 'env-3' })],
  ['hold', 'item count equal to the last position', ONCE, count(last => last)],
  ['hold', 'item count below the last position', ONCE, count(last => last - 1)],
  ['hold', 'item count that is no whole number', ONCE, count(last => last + 1.5)],
  ['hold', 'item count as text', ONCE, count(last => String(last + 1))],
  ['hold', 'completed run without an end', ONCE, inRun({ completedAt: null })],
  ['hold', 'completed run with no end field', ONCE, ({ runs }) => { delete runs[0].completedAt; }],
  ['hold', 'earlier completed run without an end', AGAIN, ({ runs }) => { runs.find(run => run.ordinal === 1).completedAt = null; }],
  ['hold', 'open question', ONCE, inThread({ pendingQuestionRequestIds: ['request-1'] })],
  ['hold', 'wait for another thread', ONCE, inThread({ blockedOnThreadWait: true })],
  ['hold', 'background task', ONCE, inThread({ pendingBackgroundTasks: [{ taskId: 'task-1', kind: 'command' }] })],
  ['hold', 'running run', ONCE, inRun({ status: 'running', completedAt: null })],
  ['hold', 'cancelled run', ONCE, inRun({ status: 'cancelled' })],
  ['hold', 'interrupted run', ONCE, inRun({ status: 'interrupted' })],
  ['hold', 'failed run', ONCE, inRun({ status: 'failed' })],
  ['hold', 'interrupted thread', ONCE, inThread({ status: 'interrupted' })],
  ['hold', 'failed task', ONCE, inTask({ status: 'failed' })],
  ['hold', 'interrupted latest terminal run', ONCE, inTask({ latestTerminalStatus: 'interrupted' })],
  ['hold', 'task without a result', ONCE, inTask({ workState: 'working' })],
  ['hold', 'thread that a provider started itself', ONCE, inThread({ readOnly: true })],
  ['hold', 'message of a subagent', ONCE, inLast({ subagentId: 'node-1' })],
  ['hold', 'file change', ONCE, inLast({ fileOperation: 'edit' })],
  ['hold', 'command description', ONCE, inLast({ commandDescription: 'List files' })],
  ['hold', 'cut command description', ONCE, inLast({ commandDescriptionTruncated: true })],
  ['hold', 'command input', ONCE, inLast({ commandInput: 'ls' })],
  ['hold', 'command output', ONCE, inLast({ commandOutput: '' })],
];

test.each(CASES.flatMap(([expected, name, reads, edit]) => reads.map(read => [read, name, expected, edit])))('%s read, %s: %s', (kind, _, expected, edit) => {
  const options = { remote: kind.startsWith('remote'), ...(kind.endsWith('again') && { earlier: 'Approved for now.' }) };
  const state = privately(build(), { runs: [options, {}] }), [{ task, thread: read }] = state.evidence.reviewRuns;
  edit({ task, read, thread: read.thread, items: read.items, runs: read.recentRuns });
  if (expected === 'pass') expect(ready(state)).toMatchObject(passes);
  else expect(review(state)).not.toContain('pass');
});

test('every field that T3 0.1.17 prints has exactly one meaning', () => {
  const meanings = (kind, field) => Number(Object.hasOwn(FIELDS[kind], field)) + Number(ABSENT[kind]?.includes(field) ?? false);
  const wrong = Object.entries(T3_0_1_17).flatMap(([kind, fields]) => fields.filter(field => meanings(kind, field) !== 1).map(field => `${kind}.${field}`));
  expect(wrong).toEqual([]);
});

test('a task that is neither fully local nor fully remote holds', () => {
  for (const remoteChild of [undefined, null, {}, [], 'env-2', { environmentId: 'env-2' }, { threadId: 'child-google' }]) {
    hold(`remoteChild ${JSON.stringify(remoteChild)}`, ({ task }) => { task.remoteChild = remoteChild; });
  }
  const local = privately().evidence.reviewRuns[0].task;
  for (const key of ['childThreadId', 'childRunId', 'latestTerminalRunId']) {
    hold(`remote with ${key}`, ({ task }) => { task[key] = local[key]; });
    hold(`local without ${key}`, ({ task }) => { task[key] = null; }, [{}, {}]);
  }
  const remoteChild = { environmentId: 'env-1', threadId: 'child-google', label: 'io' };
  hold('local with a remoteChild', ({ task }) => { task.remoteChild = remoteChild; }, [{}, {}]);
});

test('two runs of one lab and a former author named on the PR hold', () => {
  const twice = build();
  twice.evidence.receipts[1].lab = 'google';
  expect(review(privately(twice, { runs: [{}, { child: 'child-other' }] }))).not.toContain('pass');
  const former = privately();
  former.pr.createdAt = '2026-12-01T00:00:00Z';
  expect(review(former)[0]).toBe('pass');
  former.pr.body += '\n<!-- axstack-author labs=claude -->';
  expect(review(former)[0]).not.toBe('pass');
});

test('the receipt line survives a rewrite that only reorders keys', () => {
  const state = privately(), [receipt] = state.evidence.receipts;
  state.evidence.receipts[0] = Object.fromEntries(Object.entries(receipt).reverse());
  expect(ready(state)).toMatchObject(passes);
});

test('both approvals are required even without --ready', () => {
  const { pr, evidence } = privately();
  for (const part of ['receipts', 'reviewRuns']) {
    const one = facts({ pr, evidence: { ...evidence, [part]: evidence[part].slice(0, 1) } });
    expect(one.code).toBe(2);
    expect(one.terms['full-review'].status).not.toBe('pass');
  }
});

test('every mismatch between a receipt and its T3 run holds', () => {
  for (const run of [{ model: 'gpt-6.3-astra' }, { model: 'claude-sonnet-5-6' }, { model: 'claude-opus-5-5' }, { executed: 'claude-haiku-5-5' }, { executed: null },
    { effort: 'medium' }, { option: 'thought_level' }, { executed: 'claude-opus-5-6-low' }, { child: 'child-google' }]) {
    expect(review(privately(build(), { runs: [{}, run] })), JSON.stringify(run)).not.toContain('pass');
  }
  // The field walker below covers single fields. These change what the messages say or how they are arranged.
  for (const edit of [run => { run.thread.items.at(-1).text = 'Approved.'; }, run => { run.thread.items.at(-1).text += '\n\nOn reflection I withdraw this approval.'; },
    run => { run.thread.items.at(-1).text += `\nReceipt-SHA256: ${sha('second')}`; }, run => { run.thread.items.at(-1).nextTextOffset = 9; },
    run => { run.thread.items.pop(); }, run => { run.thread.items.shift(); }, run => { run.thread.items = []; }, run => { run.thread.items.push(null); },
    run => { run.thread.items.reverse(); }, run => { run.thread.items.push({ ...run.thread.items[0], position: 99 }); }, run => { run.thread.recentRuns = []; },
    run => { run.thread.recentRuns.push({ ...run.thread.recentRuns[0], ordinal: 2 }); }, run => { run.target = {}; }, run => { run.task.target = {}; }]) {
    const state = privately();
    edit(state.evidence.reviewRuns[1]);
    expect(review(state), String(edit)).not.toContain('pass');
  }
});

test('an edited receipt, a rejection and a dependent reviewer hold', () => {
  for (const edit of [receipt => { receipt.angles[Object.keys(receipt.angles)[0]] = 'edited later'; }, receipt => { receipt.run = 'copied'; }]) {
    const state = privately();
    edit(state.evidence.receipts[1]);
    expect(review(state), String(edit)).not.toContain('pass');
  }
  const claimed = build();
  claimed.evidence.receipts[1].lab = 'google';
  expect(review(privately(claimed, { runs: [{}, { model: 'claude-opus-5-6', child: 'child-claude' }] }))).not.toContain('pass');
  const rejected = build();
  Object.assign(rejected.evidence.receipts[1], { verdict: 'REQUEST_CHANGES' });
  expect(review(privately(rejected))[0]).toBe('fail');
});

/** An older PR with private evidence that also holds this text in one place that people can write to. */
function olderWith(place, text, round = 1) {
  const state = privately(build({ round })), { pr } = state;
  pr.createdAt = '2026-12-01T00:00:00Z';
  if (place === 'body') pr.body += `\n${text}`;
  else if (place === 'comment') pr.comments.push({ body: text });
  else pr.reviews.push({ state: place, body: text });
  return review(state, '--after-council');
}
const places = ['body', 'comment', 'APPROVED', 'COMMENTED', 'DISMISSED', 'PENDING'];

test('a private round must be higher than every marker round on an older PR', () => {
  const marker = build({ round: 3 }).pr.comments[1].body;
  expect(olderWith('body', marker, 2)).not.toContain('pass');
  for (const place of places) {
    expect(olderWith(place, marker, 3), place).not.toContain('pass');
    expect(olderWith(place, marker, 4), place).toEqual(['pass', 'pass', 'pass']);
  }
});

test('an author lab counts wherever an older PR names it', () => {
  expect(olderWith('body', '')).toEqual(['pass', 'pass', 'pass']);
  for (const place of places) expect(olderWith(place, '<!-- axstack-author labs=claude -->'), place).not.toContain('pass');
});

test('private evidence needs complete and valid lists on a PR of any age', () => {
  for (const createdAt of ['2026-12-01T00:00:00Z', '2027-02-01T00:00:00Z']) {
    const judge = change => {
      const state = privately();
      Object.assign(state.pr, { createdAt }, change);
      return review(state);
    };
    expect(judge({ reviews: [{ state: 'DISMISSED', body: '' }], comments: [{ body: '' }] })).toEqual(['pass', 'pass', 'pass']);
    for (const change of [{ reviews: [null] }, { reviews: undefined }, { reviews: ['text'] }, { reviews: [{ state: 'DISMISSED' }] }, { reviews: [{ body: '' }] }, { reviews: [{ state: 'NEW', body: '' }] },
      { comments: [null] }, { comments: undefined }, { comments: ['text'] }, { comments: [{}] }, { reviewsTruncated: true }, { truncated: true }, { reviewsTruncated: undefined }, { commentsTruncated: undefined }]) {
      expect(judge(change), JSON.stringify(change)).not.toContain('pass');
    }
  }
});

test('markers count only on PRs created before the cutoff and never undercount rounds', () => {
  const old = build();
  expect(ready(old)).toMatchObject(passes);
  for (const createdAt of ['2027-01-01T00:00:00Z', undefined, null, 'soon', '0', 0, '2026', '2026-12-01', '2026-12-01T00:00:00', '2026-02-30T00:00:00Z']) {
    expect(review({ pr: { ...old.pr, createdAt }, evidence: old.evidence }), createdAt).not.toContain('pass');
  }
  const moved = privately(build({ round: 2 }));
  Object.assign(moved.pr, { comments: old.pr.comments, createdAt: old.pr.createdAt });
  expect(ready(moved)).toMatchObject(passes);
  for (const part of ['.000', '.1', '.123456']) expect(ready({ ...moved, pr: { ...moved.pr, createdAt: `2026-12-01T00:00:00${part}Z` } })).toMatchObject(passes);
  // Earlier rounds and author labs live in these lists, so a list that was not read cannot count as empty.
  for (const key of ['comments', 'reviews', 'body', 'commentsTruncated', 'reviewsTruncated']) {
    expect(review({ ...moved, pr: without(moved.pr, key) }), key).not.toContain('pass');
  }
  // A comment on a newer PR is not history, so it cannot hold private approvals.
  const newer = privately();
  newer.pr.comments = [...newer.pr.comments, build({ round: 2 }).pr.comments[1], { body: '<!-- axstack-author labs=claude -->' }];
  newer.pr.body += '\n<!-- axstack-author labs=someone -->';
  expect(ready(newer)).toMatchObject(passes);
  newer.pr.createdAt = undefined;
  expect(review(newer)).not.toContain('pass');
  const forgotten = privately();
  forgotten.pr.createdAt = old.pr.createdAt;
  forgotten.pr.comments = build({ round: 2 }).pr.comments;
  expect(review(forgotten)).not.toContain('pass');
});

test('pr review prints the line that ties a complete receipt to its run', () => {
  const { evidence } = build(), [receipt] = evidence.receipts;
  const print = given => {
    writeFileSync(`${dir}/requirements.json`, JSON.stringify({ ticket: evidence.scopeAudit.ticket, proof: receipt.proof, excused: [] }));
    writeFileSync(`${dir}/receipt.json`, JSON.stringify(given, null, 2));
    const { stdout } = Bun.spawnSync([process.execPath, '--no-env-file', cli, 'pr', 'review', '--repo', repo, '--base', base, '--head', head,
      '--requirements', `${dir}/requirements.json`, '--receipt', `${dir}/receipt.json`, '--json'], { env, cwd: dir });
    return JSON.parse(stdout.toString()).receiptLine;
  };
  expect(print(receipt)).toBe(receiptLine(receipt));
  expect(print({ ...receipt, run: 'run:filled-in-later' })).toBe(receiptLine(receipt));
  expect(print({ ...receipt, results: {} })).toBeUndefined();
});

test('pr review --round prints the line for both launch prompts', () => {
  const run = (...args) => Bun.spawnSync([process.execPath, '--no-env-file', cli, 'pr', 'review', '--repo', repo,
    '--base', base.slice(0, 12), '--head', head.slice(0, 12), '--json', ...args], { env, cwd: dir });
  const { digest } = packetScope(repo, base, head);
  const packet = JSON.parse(run('--round', '3').stdout.toString());
  expect(packet.bindingLine).toBe(bindingLine({ round: 3, base, head, digest }));
  expect(JSON.parse(run().stdout.toString())).toEqual(without(packet, 'bindingLine'));
  for (const round of ['0', '-1', '01', '1.5', '1e3', 'two', '', '9007199254740993']) {
    const { exitCode, stdout, stderr } = run('--round', round);
    expect({ round, exitCode, stdout: stdout.toString() }).toEqual({ round, exitCode: 1, stdout: '' });
    expect(stderr.toString()).toContain('--round');
  }
});

/** Every leaf of a value as a path. */
function* leaves(value, path = []) {
  if (value === null || typeof value !== 'object' || !Object.keys(value).length) yield path;
  else for (const [key, child] of Object.entries(value)) yield* leaves(child, [...path, key]);
}
/** The name that FIELDS gives a leaf of one {task, thread} pair, such as item.status. */
function fieldName([read, key, ...rest]) {
  if (read === 'task') return rest.length && key === 'remoteChild' ? `remoteChild.${rest[0]}` : `task.${key}`;
  if (key === 'thread') return rest.length > 1 && rest[0] === 'delegatedFrom' ? `delegatedFrom.${rest[1]}` : `thread.${rest[0]}`;
  const kind = { recentRuns: 'run', items: 'item' }[key];
  return kind ? `${kind}.${rest[1]}` : `read.${key}`;
}
/** Every object of one {task, thread} pair as [kind, path, object]. */
const objectsOf = ({ task, thread: read }) => [
  ['task', ['task'], task], ...(task.remoteChild ? [['remoteChild', ['task', 'remoteChild'], task.remoteChild]] : []),
  ['read', ['thread'], read], ['thread', ['thread', 'thread'], read.thread],
  ...(read.thread.delegatedFrom ? [['delegatedFrom', ['thread', 'thread', 'delegatedFrom'], read.thread.delegatedFrom]] : []),
  ...read.recentRuns.map((run, i) => ['run', ['thread', 'recentRuns', i], run]),
  ...read.items.map((item, i) => ['item', ['thread', 'items', i], item]),
];
// Checked fields where another value of the right type is fine too. The table above covers what they refuse.
const OPEN = ['item.text', 'item.senderThreadId', 'thread.parentThreadId', 'thread.itemCount', 'run.completedAt',
  'delegatedFrom.environmentId', 'delegatedFrom.threadId'];
const mayBe = (name, value, { type }) => (value === null && ['task.remoteChild', 'thread.delegatedFrom', 'item.senderThreadId'].includes(name))
  || (value === 'x' && name === 'item.senderThreadId' && type === 'user_message');
const at = (root, path) => path.reduce((value, key) => value?.[key], root);
const put = (root, path, value) => {
  const parent = at(root, path.slice(0, -1));
  if (value === undefined) delete parent[path.at(-1)];
  else parent[path.at(-1)] = value;
};

test.each([
  ['one run', {}],
  ['a second run', { runs: [{ earlier: 'Approved for now.' }, { earlier: 'Approved for now.' }] }],
  ['one remote run', { runs: [{ remote: true }, { remote: true }] }],
])('changing any field of real T3 reads with %s holds unless it is unchecked', (_, options) => {
  const { pr, evidence } = privately(build(), options), scope = packetScope(repo, base, head);
  const judge = changed => fullReview(pr, scope, null, { ...evidence, ...changed }).status;
  expect(judge({})).toBe('pass');
  const survivors = [], refused = [], unclassified = new Set(), seen = new Set();
  const attempt = (part, path, value) => {
    const changed = structuredClone(evidence[part]);
    put(changed, path, value);
    return judge({ [part]: changed });
  };
  for (const [seat, run] of evidence.reviewRuns.entries()) {
    for (const path of leaves(run)) {
      const name = fieldName(path), [kind, field] = name.split('.'), rule = FIELDS[kind]?.[field], full = [seat, ...path], now = at(run, path);
      if (rule === undefined) { unclassified.add(name); continue; }
      seen.add(name);
      const other = typeof now === 'boolean' ? !now : typeof now === 'number' ? now + 1 : now === null ? 'x' : `${now}x`;
      const foreign = at(evidence.reviewRuns[1 - seat], path);
      if (rule === UNCHECKED) {
        for (const value of [undefined, null, other]) if (attempt('reviewRuns', full, value) !== 'pass') refused.push(`${name} ${value}`);
        continue;
      }
      // Later positions may have gaps, so the arrangement tests above cover those values.
      const free = OPEN.includes(name) || (name === 'item.position' && path.at(-2) !== '0');
      const optional = rule(undefined), differs = foreign !== undefined && JSON.stringify(foreign) !== JSON.stringify(now);
      if (optional && attempt('reviewRuns', full, undefined) !== 'pass') refused.push(`${name} left out`);
      const values = [...(optional ? [] : [undefined]), now === null ? 0 : null, typeof now === 'string' ? 7 : 'x', [now],
        ...(free ? [] : [other, ...(differs ? [foreign] : [])])].filter(value => !mayBe(name, value, at(run, path.slice(0, -1))));
      for (const value of values) if (attempt('reviewRuns', full, value) === 'pass') survivors.push(`${full.join('.')} = ${JSON.stringify(value)}`);
    }
  }
  // A field that this read leaves out must decide, or not decide, just the same when T3 prints it.
  for (const [seat, run] of evidence.reviewRuns.entries()) {
    for (const [kind, path, object] of objectsOf(run)) {
      for (const field of T3_0_1_17[kind].filter(key => !Object.hasOwn(object, key))) {
        const unchecked = FIELDS[kind][field] === UNCHECKED, name = `${kind}.${field}`;
        for (const value of ['x', 7, true, ['x'], null].filter(value => !mayBe(name, value, object))) {
          const passed = attempt('reviewRuns', [seat, ...path, field], value) === 'pass';
          if (passed !== unchecked) (unchecked ? refused : survivors).push(`${name} added as ${JSON.stringify(value)}`);
        }
      }
    }
  }
  for (const path of leaves(evidence.receipts)) {
    const now = at(evidence.receipts, path);
    for (const value of [undefined, null, 7, [now], `${now}x`]) {
      if (value !== now && attempt('receipts', path, value) === 'pass') survivors.push(`receipts.${path.join('.')} = ${value}`);
    }
  }
  if (attempt('reviewRuns', [0, 'extra'], 1) === 'pass') survivors.push('reviewRuns extra');
  expect({ survivors, refused, unclassified: [...unclassified] }).toEqual({ survivors: [], refused: [], unclassified: [] });
  expect(seen.size).toBeGreaterThan(60);
});

test('a field that a newer T3 adds is reported and never decides', () => {
  const state = privately(), [{ task, thread }] = state.evidence.reviewRuns;
  for (const object of [task, thread, thread.thread, thread.recentRuns[0], thread.items[0]]) object.newField = { any: 'value' };
  expect(ready(state)).toMatchObject(passes);
  expect(facts(state).terms['full-review'].evidence.unknownT3Fields).toEqual(['task.newField', 'read.newField', 'thread.newField', 'run.newField', 'item.newField']);
});

test('a whole review with the real commands is ready, writes nothing on GitHub and the recording catches a write', () => {
  const bin = `${dir}/bin`, log = `${dir}/calls.log`;
  mkdirSync(bin);
  // Both programs record every call. gh then does nothing and git runs for real.
  const program = (name, body) => writeFileSync(`${bin}/${name}`, `#!/bin/bash\necho "${name} $*" >> ${log}\n${body}\n`, { mode: 0o755 });
  program('gh', 'exit 1');
  program('git', `exec ${Bun.which('git')} "$@"`);
  const recorded = { ...env, PATH: `${bin}:${Bun.env.PATH}`, TMPDIR: dir };
  const command = (...args) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, '--no-env-file', cli, ...args], { env: recorded, cwd: dir });
    expect(exitCode, `${args.slice(0, 2)} ${stdout} ${stderr}`).toBe(0);
    return JSON.parse(stdout.toString());
  };
  const range = ['--repo', repo, '--base', base, '--head', head], file = (name, value) => {
    writeFileSync(`${dir}/${name}`, JSON.stringify(value));
    return `${dir}/${name}`;
  };
  /** Every file of the reviewed repository, Git's own included. */
  const files = () => Object.fromEntries([...new Bun.Glob('**/*').scanSync({ cwd: repo, dot: true })].sort()
    .map(path => [path, sha(readFileSync(`${repo}/${path}`))]));
  const before = files();
  const { bindingLine: binding } = command('pr', 'review', ...range, '--round', '1');
  const { pr, evidence } = privately();
  const requirements = file('needs.json', { ticket: evidence.scopeAudit.ticket, proof: evidence.receipts[0].proof, excused: [] });
  const reviewRuns = evidence.receipts.map(receipt => {
    const run = runOf({ receipt, binding });
    const checked = command('pr', 'review', ...range, '--requirements', requirements, '--receipt', file('one.json', receipt));
    run.thread.items.at(-1).text = `Approved.\n\n${checked.receiptLine}`;
    return run;
  });
  const result = command('pr', 'facts', ...range, '--effect', 'below-staging', '--ready',
    '--pr-file', file('pr.json', pr), '--evidence', file('all.json', { ...evidence, reviewRuns }));
  expect(result.ready).toBe('pass');
  const writes = () => readFileSync(log, 'utf8').trim().split('\n')
    .filter(line => line.startsWith('gh ') || line.split(' ').includes('push'));
  expect(readFileSync(log, 'utf8')).toContain('merge-base');
  expect(writes()).toEqual([]);
  expect(files()).toEqual(before);
  // A local write leaves no call to GitHub, so the file comparison must see it.
  Bun.spawnSync(['git', 'tag', 'left-behind'], { env: recorded, cwd: repo });
  expect(files()).not.toEqual(before);
  Bun.spawnSync(['git', 'tag', '-d', 'left-behind'], { env: recorded, cwd: repo });
  // The same programs, log and filter must see a comment, a review, an API write, an edit and a push.
  const bad = ['gh pr comment 7 --body x', 'gh pr review 7 --approve', 'gh api repos/example/repo/issues/7/comments -f body=x',
    'gh pr edit 7 --body x', 'git push https://github.com/example/repo.git HEAD'];
  for (const line of bad) Bun.spawnSync(['bash', '-c', line], { env: { ...recorded, GIT_ALLOW_PROTOCOL: 'none' }, cwd: repo });
  expect(writes()).toEqual(bad);
});
