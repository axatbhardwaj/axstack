import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { exceptionBlock, seatRules } from '../../skills/axstack/scripts/council-evidence.js';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';
import { canonicalDigest } from '../../skills/axstack/scripts/lib/canonical-digest.js';
import { PROOF_KINDS } from '../../skills/axstack/scripts/pr-scope-audit.js';
import { PROOF_ROLES, fingerprint, writeTable } from '../../skills/axstack/scripts/proof-record.js';
import { packetScope } from '../../skills/axstack/scripts/review-packet.js';
import rubric from '../../skills/axstack/scripts/review-rubric.json';
import { laneVote } from './lane-vote-fixture.js';

const dir = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/pr-proof-`);
const repo = `${dir}/repo`;
const cli = `${import.meta.dir}/../../bin/axstack-entry.js`;
const env = { ...gitEnv(), HOME: dir, GIT_CONFIG_GLOBAL: `${dir}/.gitconfig`, GIT_CONFIG_NOSYSTEM: '1' };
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
      decision: i === 2 ? decision : 'grant', decisionReason: 'No sandbox exists', exceptionDigest: canonicalDigest(exception),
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
function build({ proof = plan, to = head, lanes = [], forge = base, drop = [], items = [shot('screenshot'), shot('video')], cover, round = 1 } = {}) {
  const ticket = {
    id: 'invites', revision: 'v1', source: 'spec', outcome: 'Refuse expired invites', owner: 'Tester', target: 'fixture',
    paths: ['*.js'], testPaths: ['invites.test.js'], dependencies: [], exclusions: [], acceptanceChecks: ['Open an old invite'],
    falseSuccess: 'No change', evidence: ['Test output'], requirementIds: ['expired-invite', 'invite-page', 'invite-email'],
    ...(proof && { proof, requirementIds: proof.map(({ requirement }) => requirement) }),
  };
  const exception = cover && {
    format: 'axstack-proof-exception/1', requirement: 'invite-page', head: to, ticketDigest: canonicalDigest(ticket), covers: cover,
    impossible: 'No device can record it', couldBreak: 'The notice may not move', weakerProof: 'A still image',
    followUp: { who: 'Release owner', how: 'Record it', when: 'Within a day' },
  };
  const shown = { 'expired-invite': ['request-response', 'failure-response'].map(role => ({ role, summary: '410' })), 'invite-page': items };
  const record = {
    format: 'axstack-proof/1', base, head: to, ticketDigest: canonicalDigest(ticket),
    requirements: Object.entries(shown).filter(([requirement]) => ticket.requirementIds.includes(requirement)).map(([requirement, all]) => ({
      requirement, builtIn: ['invites.js'], commit: to, result: 'As expected', proof: all.filter(({ role }) => !drop.includes(role)),
      ...(exception && requirement === 'invite-page' && { exception: canonicalDigest(exception) }),
    })),
  };
  const { digest } = packetScope(repo, base, to);
  // Missing proof without an exception has no table, so the PR shows an empty one.
  let table = 'No table';
  try {
    table = writeTable({ ticket, record });
  } catch {}
  // GitHub leaves comments out of the page.
  const html = Bun.markdown.html(table).replace(/<!--[\s\S]*?-->/g, '').replaceAll('<table>', '<markdown-accessiblity-table><table role="table">').replaceAll('</table>', '</table></markdown-accessiblity-table>');
  const receipt = lab => ({
    digest: digest, round, lab, run: `run-${lab}`, verdict: 'APPROVE', lane: 'normal', proof: fingerprint(record), unrequested: [], signals: {},
    angles: Object.fromEntries(Object.keys(rubric).map(id => [id, 'checked'])), paths: { 'invites.js': 'checked' },
    results: Object.fromEntries(ticket.requirementIds.map(id => [id, { checked: 'repeated it',
      result: id === 'invite-email' || (cover && id === 'invite-page') ? 'Not proven' : 'Met' }])),
  });
  const marker = lab => `<!-- axstack-review r=${round} sha=${to} lab=${lab} base=${base} scope=full digest=${digest} -->`;
  return {
    pr: {
      url, headRefOid: to, baseRefOid: forge, baseTipOid: forge, authorLabs: ['openai'], unresolvedThreads: 0,
      body: proof ? `Refuse expired invites\n\n${table}\n` : 'Refuse expired invites', bodyHTML: `<p dir="auto">Refuse expired invites</p>\n${html}`,
      comments: [`Proof\n${items.map(item => `![proof](${item.url})`).join('\n')}`, marker('google'), marker('claude')].map(body => ({ body })),
      ciRuns: [{ workflow: 'ci', event: 'pull_request', id: 1, attempt: 1, headSha: to, testedBaseSha: forge }], ciRunsTruncated: false,
      checks: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    },
    evidence: {
      ticket, laneVote: laneVote(...lanes), isolation: { groups: [] },
      entrypoints: [{ subsystem: 'invites', paths: ['invites.js'], entrypoint: { path: 'invites.js', line: 1 },
        tests: [{ path: 'invites.test.js', start: 1, end: 1 }], command: 'bun test', result: { head: to, exitCode: 0 } }],
      logicalScope: { base, digest, run: 'run-1', status: 'completed', provider: 'claudeAgent', model: 'claude-haiku-5-5', effort: 'medium',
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
    'ci-fresh', 'full-review', 'entrypoint-evidence', 'author-isolation', 'lane', 'logical-scope', 'cross-lab-review'];
  const snapshot = ['entrypoint-evidence', 'author-isolation', 'lane', 'logical-scope'];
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
    { pr, evidence: without(evidence, 'laneVote') }]) expect(ready(partial)).toMatchObject(held('unknown'));
  expect(ready({ pr, evidence: without(evidence, 'receipts') })).toMatchObject(held('pass'));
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
  // A later review on the new base leaves the one-deliverable verdict valid on its own base.
  const again = build({ forge: movedBase }), fresh = packetScope(repo, movedBase, head).digest;
  for (const comment of again.pr.comments) comment.body = comment.body.replace(`base=${base}`, `base=${movedBase}`).replace(/digest=\w+/, `digest=${fresh}`);
  for (const receipt of again.evidence.receipts) receipt.digest = fresh;
  expect(ready(again)).toMatchObject(passes);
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

test('two receipts must be current and come from separate independent reviewers', () => {
  const { pr, evidence } = build(), [first, second] = evidence.receipts;
  const failed = (receipts, message, changes = {}) => {
    const result = ready({ pr: { ...pr, ...changes }, evidence: { ...evidence, receipts } });
    expect(result, message).toMatchObject(held('pass', 'fail'));
    expect(result.seen.receipts.errors.join('\n')).toContain(message);
  };
  failed([], 'one or two');
  failed([first, second, second], 'one or two');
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
  failed([first, second], 'google: no accepted review marker', { authorLabs: ['google'] });
  failed([first, second], 'claude: no accepted review marker', { comments: pr.comments.slice(0, 2) });
  const [, ...markers] = build({ round: 2 }).pr.comments;
  failed([first, second], 'google: no accepted review marker', { comments: [...pr.comments, ...markers] });
  failed([first, { ...second, digest: sha('other') }], 'claude: no accepted review marker');
  failed([first, { ...second, paths: {} }], 'claude: missing or invalid paths');
  failed([first, { ...second, verdict: 'REQUEST_CHANGES' }], 'claude: does not approve');
  failed([first, null], 'no accepted review marker');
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

const receiptsFor = (options, change = () => {}, ...flags) => {
  const state = build(options);
  state.evidence.receipts.pop();
  change(state);
  const { ready: result, terms: { lane, receipts } } = facts(state, '--ready', ...flags);
  return { ready: result, lane: receipts.evidence.lane ?? lane.evidence.lane, receipts: receipts.status, errors: receipts.evidence.errors };
};
const waiver = 't3-thread://v2/environment/thread';

test('one outside review is enough on fast and normal work', () => {
  for (const [lanes, lane] of [[[], 'normal'], [['fast', 'fast', 'fast'], 'fast'], [['fast', 'fast'], 'normal']]) {
    const agrees = ({ evidence }) => { evidence.receipts[0].lane = lane; };
    expect(receiptsFor({ lanes }, agrees)).toMatchObject({ ready: 'pass', lane, receipts: 'pass' });
  }
  expect(receiptsFor({}, ({ pr }) => { pr.authorLabs = ['google']; })).toMatchObject({ ready: 'hold', receipts: 'fail' });
  expect(receiptsFor({}, ({ evidence }) => { evidence.receipts[0].verdict = 'REQUEST_CHANGES'; }))
    .toMatchObject({ ready: 'hold', receipts: 'fail', errors: ['google: does not approve'] });
});

test('anything that marks work sensitive asks for a second review or a waiver', () => {
  const reviewer = ({ evidence }) => { evidence.receipts[0].lane = 'sensitive'; };
  for (const [options, change, ...flags] of [
    [{ lanes: ['normal', 'sensitive', 'normal'] }], [{}, reviewer], [{}, undefined, '--security'],
  ]) {
    expect(receiptsFor(options, change, ...flags)).toMatchObject({ ready: 'hold', lane: 'sensitive', receipts: 'fail',
      errors: ['sensitive work needs two outside reviews'] });
    expect(receiptsFor(options, change, ...flags, '--waiver', waiver)).toMatchObject({ ready: 'pass', lane: 'sensitive' });
    const pair = build(options);
    change?.(pair);
    expect(facts(pair, '--ready', ...flags).ready).toBe('pass');
  }
  // A ticket that plans a migration is sensitive wherever its files live.
  const plain = structuredClone(build());
  plain.evidence.ticket.proof[0].kinds = ['migration'];
  expect(facts(plain).terms.lane.evidence).toMatchObject({ lane: 'sensitive', raisedBy: ['planned migration'] });
  // A waiver covers one PR, so the snapshot must name it.
  expect(receiptsFor({}, ({ pr }) => { delete pr.url; }, '--security', '--waiver', waiver)).toMatchObject({ ready: 'hold', errors: ['a waiver needs the verified PR url'] });
  // One dissenting reviewer blocks even when Axat waived the missing second review.
  expect(receiptsFor({}, state => { reviewer(state); state.evidence.receipts[0].verdict = 'REQUEST_CHANGES'; }, '--waiver', waiver).ready).toBe('hold');
});

test('nothing the author writes lowers a lane, and a reviewer can only raise it', () => {
  const claim = ({ pr, evidence }) => {
    pr.body += '\nLane: fast\n<!-- axstack-lane: fast -->';
    pr.bodyHTML += '<p dir="auto">Lane: fast</p>';
    evidence.lane = 'fast';
    evidence.receipts[0].lane = 'fast';
  };
  expect(receiptsFor({ lanes: ['sensitive', 'fast', 'fast'] }, claim)).toMatchObject({ ready: 'hold', lane: 'sensitive' });
  expect(receiptsFor({}, claim)).toMatchObject({ ready: 'pass', lane: 'normal' });
  for (const lane of [undefined, 'safe']) {
    expect(receiptsFor({}, ({ evidence }) => { evidence.receipts[0].lane = lane; })).toMatchObject({ ready: 'hold', errors: ['google: invalid lane'] });
  }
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
