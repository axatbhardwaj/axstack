import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';
import * as review from '../../skills/axstack/scripts/review-packet.js';

const { checkReceipts, validateResults } = review;

const repo = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/comparison-`);
const script = `${import.meta.dir}/../../skills/axstack/scripts/review-packet.js`;
const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: `${repo}/.gitconfig`, GIT_CONFIG_NOSYSTEM: '1' };
const [proof, replaced] = ['a'.repeat(64), 'b'.repeat(64)];
const ticket = {
  id: 'invites',
  requirementIds: ['expired-invite', 'invite-page', 'invite-email'],
  proof: [
    { requirement: 'expired-invite', name: 'Expired invite is refused', kinds: ['endpoint'], expected: '410' },
    { requirement: 'invite-page', name: 'Invite page explains it', kinds: ['ui', 'ui-motion'], expected: 'Notice' },
    { requirement: 'invite-email', name: 'Invite email is sent', kinds: ['background'], expected: 'Sent', laterPr: 'email-ticket' },
  ],
};
const row = (result = 'Met') => ({ result, checked: 'repeated the request' });
const answer = (changes = {}) => ({
  verdict: 'APPROVE', lane: 'normal', proof, unrequested: [],
  results: { 'expired-invite': row(), 'invite-page': row(), 'invite-email': row('Not proven') }, ...changes,
});
const answerWith = (results, changes = {}) => answer({ results: { ...answer().results, ...results }, ...changes });
const judge = (receipt, changes = {}) => validateResults({ ticket, receipt, proof, ...changes });
const incomplete = (receipt, reason, changes = {}) => {
  const outcome = judge(receipt, changes);
  expect(outcome.approves).toBe(false);
  expect(outcome.errors.join('\n')).toContain(reason);
};

let receiptBase;
function git(...args) {
  const r = Bun.spawnSync(gitArgv('-C', repo, '-c', 'user.name=Tester', '-c', 'user.email=test@example.test', ...args), { env });
  expect(r.exitCode, r.stderr.toString()).toBe(0);
}
function run(requirements, receipt) {
  const args = ['--repo', repo, '--base', 'HEAD', '--head', 'HEAD', '--json'];
  for (const [flag, data] of [['--requirements', requirements], ['--receipt', receipt]]) {
    if (data === undefined) continue;
    const file = `${repo}/${flag}.json`;
    writeFileSync(file, typeof data === 'string' || data instanceof Uint8Array ? data : JSON.stringify(data));
    args.push(flag, file);
  }
  const r = Bun.spawnSync([process.execPath, script, ...args], { env });
  return { code: r.exitCode, error: r.stderr.toString(), packet: r.exitCode === 1 ? null : JSON.parse(r.stdout.toString()) };
}
const input = (changes = {}) => ({ ticket, proof, excused: [], ...changes });
const compare = (receipt, changes) => {
  const { code, packet } = run(input(changes), { ...receiptBase, ...receipt });
  expect(packet.terms.receipt.status).toBe('pass');
  return { code, ...packet.terms.comparison };
};
beforeAll(() => {
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'root');
  const { packet } = run();
  receiptBase = {
    digest: packet.digest, round: 1, lab: 'google', run: 'run-1', paths: {}, signals: {},
    angles: Object.fromEntries(Object.keys(packet.rubric).map(id => [id, 'checked'])),
  };
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

test('packet prints the requirements and proof the reviewer must judge', () => {
  const { code, packet } = run(input());
  expect(code).toBe(0);
  expect(packet.requirements).toEqual(ticket.proof.map(({ requirement: id, ...rest }) => ({ id, ...rest })));
  expect(packet.proof).toBe(proof);
  expect(packet.terms.comparison).toBeUndefined();
});

test('CLI holds a receipt missing one requirement and passes a complete one', () => {
  const { 'invite-page': _, ...results } = answer().results;
  expect(compare(answer({ results }))).toMatchObject({
    code: 2, status: 'fail', evidence: { approves: false, errors: ['missing result: invite-page'] },
  });
  expect(compare(answer())).toEqual({ code: 0, status: 'pass', evidence: { errors: [], approves: true, flags: [] } });
  expect(compare({}).code).toBe(2);
});

test('changing the proof cancels the receipt', () => {
  expect(compare(answer(), { proof: replaced })).toMatchObject({
    code: 2, status: 'fail', evidence: { approves: false, errors: ['proof mismatch'] },
  });
});

test('a complete request for changes passes completeness without approving', () => {
  const receipt = answerWith({ 'expired-invite': row('Not met') }, { verdict: 'REQUEST_CHANGES' });
  expect(compare(receipt)).toMatchObject({ code: 0, status: 'pass', evidence: { approves: false, errors: [] } });
});

test('a peer PR without a ticket is flagged and can still be approved', () => {
  const peer = { ticket: null, proof: null };
  const receipt = answer({ proof: null, results: { 'Adds a retry': row() } });
  expect(compare(receipt, peer)).toEqual({
    code: 0, status: 'pass', evidence: { errors: [], approves: true, flags: ['missing ticket'] },
  });
  expect(run(input(peer)).packet).toMatchObject({ requirements: null, proof: null });
  incomplete({ ...receipt, results: {} }, 'at least one', peer);
  incomplete({ ...receipt, results: { 'Adds a retry': row('Not proven') } }, 'APPROVE with Not proven', peer);
  incomplete(receipt, 'excused', { ...peer, excused: ['Adds a retry'] });
});

test('results match the ticket requirements exactly', () => {
  incomplete(answerWith({ 'unknown-requirement': row() }), 'unexpected result: unknown-requirement');
  for (const bad of [row('met'), { result: 'Met' }, { ...row(), checked: ' ' }, { ...row(), checked: '\ud800' }, { ...row(), note: 'x' }, null]) {
    incomplete(answerWith({ 'invite-page': bad }), 'invalid result: invite-page');
  }
  for (const results of [undefined, null, [], 'Met']) incomplete(answer({ results }), 'missing result: expired-invite');
});

test('only an exception or a later PR lets Not proven through and Not met never passes', () => {
  const unproven = answerWith({ 'expired-invite': row('Not proven') });
  incomplete(unproven, 'APPROVE with Not proven: expired-invite');
  incomplete(unproven, 'APPROVE with Not proven: expired-invite', { excused: ['invite-page'] });
  expect(judge(unproven, { excused: ['expired-invite'] })).toEqual({ errors: [], approves: true, flags: [] });
  incomplete(answerWith({ 'expired-invite': row('Not met') }), 'APPROVE with Not met', { excused: ['expired-invite'] });
  incomplete(answerWith({ 'invite-email': row('Not met') }), 'APPROVE with Not met: invite-email');
});

test('the verdict must be known and unrequested changes are listed without blocking', () => {
  incomplete(answer({ verdict: 'INCOMPLETE' }), 'INCOMPLETE');
  for (const verdict of [undefined, 'approve']) incomplete(answer({ verdict }), 'invalid verdict');
  for (const unrequested of [undefined, {}, [{ change: 'x' }], [{ change: 'x', note: 'y', extra: 1 }]]) {
    incomplete(answer({ unrequested }), 'unrequested');
  }
  expect(judge(answer({ unrequested: [{ change: 'New flag', note: 'harmless' }] })))
    .toEqual({ errors: [], approves: true, flags: ['unrequested change: New flag'] });
  for (const receipt of [undefined, null, [], 'x']) incomplete(receipt, 'invalid verdict');
});

test('an unusable requirements file is an input error', () => {
  const { proof: entries, ...bare } = ticket;
  const [first, ...others] = entries;
  const withProof = list => ({ ticket: { ...ticket, proof: list } });
  for (const changes of [
    { ticket: bare }, { ticket: undefined }, withProof([]), withProof(others), withProof([first, first, ...others]),
    withProof([{ ...first, expected: ' ' }, ...others]), withProof([{ ...first, kinds: [] }, ...others]),
    withProof(entries.map(entry => ({ ...entry, laterPr: ' ' }))),
    { proof: null }, { proof: 'A'.repeat(64) }, { excused: ['unknown'] }, { excused: undefined }, { typo: 1 },
  ]) {
    const { code, error } = run(input(changes));
    expect(code, JSON.stringify(changes)).toBe(1);
    expect(error).toStartWith('pr review: invalid --requirements:');
  }
  for (const raw of ['null', '[]', '{']) expect(run(raw).code).toBe(1);
  incomplete(answer(), 'usable proof', { ticket: bare });
  incomplete(answer(), 'excused', { excused: ['unknown'] });
});

test('missing input returns errors instead of throwing', () => {
  for (const input of [undefined, null, 1, []]) {
    const { errors, approves } = validateResults(input);
    expect(errors.length).toBeGreaterThan(0);
    expect(approves).toBe(false);
  }
});

test('a receipt or requirements file with invalid UTF-8 is an input error', () => {
  const receipt = { ...receiptBase, ...answerWith({ 'invite-page': { result: 'Met', checked: '~' } }) };
  const broken = value => {
    const bytes = Buffer.from(JSON.stringify(value));
    bytes[bytes.indexOf('~')] = 0xff;
    return bytes;
  };
  expect(run(input(), receipt).code).toBe(0);
  for (const files of [[input(), broken(receipt)], [broken({ ...input(), note: '~' })]]) {
    const { code, error } = run(...files);
    expect(code).toBe(1);
    expect(error).toContain('must be UTF-8');
  }
});

test('callers can only check receipts against a packet built from the real revisions', () => {
  const check = (receipts, base = 'HEAD', head = 'HEAD') => checkReceipts(repo, base, head, receipts);
  expect(check([receiptBase, { ...receiptBase, angles: {} }]).map(({ status }) => status)).toEqual(['pass', 'fail']);
  const { digest: _, ...undigested } = receiptBase;
  for (const receipt of [null, undefined, 1, {}, undigested, { ...receiptBase, digest: 'a'.repeat(64) }]) {
    expect(check([receipt])).toEqual([{ status: 'fail', evidence: expect.objectContaining({ errors: expect.arrayContaining(['digest mismatch']) }) }]);
  }
  // A prepared packet can never replace the revisions.
  expect(Object.keys(review).sort()).toEqual(['checkReceipts', 'main', 'packetScope', 'validateResults']);
});

test('receipts for histories without one merge base fail with the reason', () => {
  const commit = (...parents) => {
    const r = Bun.spawnSync(gitArgv('-C', repo, '-c', 'user.name=Tester', '-c', 'user.email=test@example.test', 'commit-tree', 'HEAD^{tree}',
      ...parents.flatMap(parent => ['-p', parent]), '-m', `fixture ${parents.length} ${parents.at(-1) ?? ''}`), { env });
    expect(r.exitCode, r.stderr.toString()).toBe(0);
    return r.stdout.toString().trim();
  };
  const orphan = commit(), left = commit('HEAD', orphan), right = commit(orphan, 'HEAD');
  const two = [commit(left, right), commit(right, left)];
  for (const [base, head] of [['HEAD', orphan], two]) {
    for (const { status, evidence } of checkReceipts(repo, base, head, [receiptBase, null])) {
      expect(status).toBe('fail');
      expect(evidence.errors).toEqual(['no unique merge-base']);
      expect(Array.isArray(evidence.bases)).toBe(true);
    }
  }
  expect(checkReceipts(repo, 'missing-ref', 'HEAD', [receiptBase])).toEqual([{ status: 'fail',
    evidence: { errors: [expect.stringContaining('rev-parse')] } }]);
});

test('unreadable text never counts as an answer in a comparison', () => {
  const lone = '\ud800';
  for (const change of [{ lab: lone }, { run: `run${lone}` }, { angles: { ...receiptBase.angles, [Object.keys(receiptBase.angles)[0]]: lone } }]) {
    const receipt = { ...receiptBase, ...answer(), ...change };
    const { code, packet } = run(input(), receipt);
    expect({ code, status: packet.terms.receipt.status }, JSON.stringify(change).slice(0, 60)).toEqual({ code: 2, status: 'fail' });
    expect(checkReceipts(repo, 'HEAD', 'HEAD', [receipt])[0].status).toBe('fail');
    // Plain mode keeps its earlier result.
    expect(run(undefined, receipt).code).toBe(0);
  }
});

test('a missing or malformed list of receipts is one failed term', () => {
  for (const [base, extra] of [['HEAD', []], ['missing-ref', []], ['HEAD', [null]], ['missing-ref', [{}]], ['HEAD', ['x']]]) {
    expect(checkReceipts(repo, base, 'HEAD', ...extra)).toEqual([{ status: 'fail', evidence: { errors: ['receipts must be an array'] } }]);
  }
  expect(checkReceipts(repo, 'HEAD', 'HEAD', [])).toEqual([]);
});

test('missing revisions, an empty repository path and holes in a list never pass', () => {
  for (const name of ['undefined', 'null']) git('branch', '-f', name);
  const { digest } = receiptBase;
  for (const [where, base, head] of [['', 'HEAD', 'HEAD'], [undefined, 'HEAD', 'HEAD'], [repo, undefined, 'HEAD'], [repo, 'HEAD', null], [repo, '', 'HEAD'], [repo, ['HEAD'], 'HEAD']]) {
    const r = Bun.spawnSync([process.execPath, '-e', `const { checkReceipts } = await import(${JSON.stringify(script)});
      console.log(JSON.stringify(checkReceipts(${[where, base, head].map(value => JSON.stringify(value) ?? 'undefined').join()}, [${JSON.stringify(receiptBase)}])));`], { cwd: repo, env });
    expect(JSON.parse(r.stdout.toString()), String([where, base, head])).toEqual([{ status: 'fail', evidence: { errors: ['repository, base and head must be nonblank text'] } }]);
  }
  expect(checkReceipts(repo, 'HEAD', 'HEAD', new Array(2)).filter(({ status }) => status === 'fail')).toHaveLength(2);
  expect(checkReceipts(repo, 'HEAD', 'HEAD', [receiptBase])).toEqual([{ status: 'pass', evidence: { errors: [], digest } }]);
  incomplete(answer({ unrequested: new Array(1) }), 'unrequested');
  incomplete(answer(), 'excused', { excused: new Array(1) });
});
