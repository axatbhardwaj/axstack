import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempDir } from '../temp-dir.js';

// Integration fixture: handoff-check spawns the real hold-check, tracker-receipt, consent-ref, forge-collect and
// decision-record CLIs. Every value is synthetic, and a stub gh first on PATH stands in for the forge.
const repo = `${import.meta.dir}/../..`;
const script = `${repo}/skills/axstack/scripts/handoff-check.js`;
const lifecycle = `${repo}/skills/axstack/references/lifecycle.md`;
const TERMS = ['hold', 'tracker', 'consent', 'forge', 'record'];
// lifecycle.md's size on main before this change: the Return step is replaced, never extended.
const LIFECYCLE_BYTES_ON_MAIN = 1663;
const R = 'sample-dev/sample-repo';
const SECRET = 'SECRET-SENTINEL-93';

const root = makeTempDir(join(process.env.TMPDIR ?? '/tmp', 'axstack-handoff-check-'));
let seq = 0;
const runDir = () => { const dir = join(root, `run-${++seq}`); mkdirSync(dir, { mode: 0o700 }); return dir; };

// ---- forge stub: one canned graphql response per call, every call logged ----
const STUB = `#!/bin/sh
echo "$1 $2" >> "$STUB_DIR/calls"
cat "$STUB_DIR/out"
exit "$(cat "$STUB_DIR/code")"
`;
const bin = join(root, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'gh'), STUB, { mode: 0o700 });
const HEAD = 'a'.repeat(40);
const page = (nodes) => ({ pageInfo: { hasNextPage: false }, nodes });
const pullRequest = () => ({
  number: 7, headRefOid: HEAD, baseRefOid: 'b'.repeat(40), baseRefName: 'dev', body: 'Synthetic change.', state: 'OPEN',
  isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED',
  isMergeQueueEnabled: false, autoMergeRequest: null, mergeQueueEntry: null, reviewRequests: page([]),
  reviews: page([{ id: 'rv1', state: 'APPROVED', body: 'ok', submittedAt: '2026-12-18T09:00:00Z',
    author: { login: 'reviewer-one', __typename: 'User' }, commit: { oid: HEAD } }]),
  comments: page([]), reviewThreads: page([{ isResolved: true }]),
  commits: { nodes: [{ commit: { oid: HEAD, statusCheckRollup: { contexts: page([
    { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }]) } } }] },
});
function forgeStub(dir, { code = 0, out = JSON.stringify({ data: { repository: { pullRequest: pullRequest() } } }) } = {}) {
  const stub = join(dir, 'stub');
  mkdirSync(stub);
  writeFileSync(join(stub, 'out'), out);
  writeFileSync(join(stub, 'code'), String(code));
  return stub;
}

// ---- hold-check: a synthetic waiting-turn Wait v2 record ----
function record(scope = 'read-only', extra = {}) {
  const who = { host: 'io', environmentId: 'env-1', threadId: 'thr-1', threadLink: 't3-thread://env-1/thr-1' };
  return {
    schemaVersion: 2, recordType: 'waiting-turn', runId: 'run-1', recordedAt: '2026-12-18T10:00:00Z', owner: who,
    conditionId: 'cond-1', diagnosis: 'driver is about to stop', authority: { scope, evidence: 't3-thread://env-1/thr-0' },
    nextAction: { action: 'next step', mode: 'agent', evidence: 'progress.md' }, wake: { mechanism: 'none', id: null, scope: 'none' },
    lifetime: { scope: 'run', expiresAt: '2026-12-19T10:00:00Z' }, cleanupOwner: { ...who }, waitKind: 'human-approval',
    pause: false, dependency: { kind: 'none', id: 'none', evidence: ['none'] },
    lastMeaningfulProgress: { at: '2026-12-18T09:00:00Z', evidence: 'progress.md' }, nextEligibleCheck: null, ...extra,
  };
}
const step = { class: 'read-only', target: { repo: R, path: 'docs/flow.md' }, undo: [], description: 'Read the flow notes',
  assumption: 'The recommended default holds' };
const readHold = { record: record(), step, grants: [] };
// A read under a non-read-only scope holds with holdCode consent: the run needs the owner's consent.
const consentHold = { record: record('merge into dev'), step, grants: [] };
// A structured PR wait: the wait kind, the PR watch URL and the typed PR target all name one pull request.
const prStep = (repo = R, pr = 7) => ({ ...step, target: { repo, pr }, description: 'Read the PR state' });
const prRecord = (scope = 'read-only', url = `https://github.com/${R}/pull/7`) => record(scope, { waitKind: 'own-pr-ci-review',
  wake: { mechanism: 'native-event', id: url, scope: 'PR watch' } });
const prHold = { record: prRecord(), step: prStep(), grants: [] };

// ---- tracker-receipt: a fresh complete personal GitHub read ----
const EXPECT = `github:${R}#7`;
const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
const receipt = () => ({
  system: 'github', via: 'gh', account: 'sample-dev', scope: 'personal',
  item: { id: '7', url: `https://github.com/${R}/issues/7`, updatedAt: ago(3600) },
  readAt: ago(60), complete: true, links: [`https://github.com/${R}/issues/7`],
});

// ---- consent-ref: the owner's whole saved message from a captured thread read ----
const QUOTE = `You may merge ${R} into dev without asking again.`;
const consent = () => ({
  reference: { action: 'merge', repo: R, target: 'dev', quote: QUOTE, source: { threadId: 'thread-owner-1', messageId: 'msg-1' },
    expiresAt: '2999-12-31T00:00:00Z' },
  request: { threadId: 'thread-owner-1', view: 'messages', afterPosition: -1 },
  read: { thread: { threadId: 'thread-owner-1' }, hasMore: false, items: [{
    position: 1, visibility: 'local', sourceThreadId: 'thread-owner-1', itemId: 'item-1', runId: 'run-0',
    messageId: 'msg-1', createdBy: 'user', creationSource: 'web', type: 'user_message', status: 'completed',
    title: null, text: QUOTE, textTruncated: false, nextTextOffset: null, updatedAt: '2026-12-17T09:00:00Z' }] },
});

// ---- decision-record ----
const decision = (id = 'merge-into-dev') => ({ id, state: 'open', summary: 'Merge the reviewed PR into dev', source: '',
  scope: `${R} run`, revision: '1' });

function check(input, { dir = runDir(), stub, args = ['--json'] } = {}) {
  const store = join(dir, 'decisions.json');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_DIR: stub ?? forgeStub(dir) };
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, 'check', '--input', '-', '--decisions', store, ...args], {
    cwd: dir, env, stdin: Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)), stdout: 'pipe', stderr: 'pipe',
  });
  const out = r.stdout.toString();
  let json = null;
  try { json = JSON.parse(out); } catch { json = null; }
  const terms = Object.fromEntries((json?.terms ?? []).map((t) => [t.term, t]));
  const states = Object.fromEntries(Object.entries(terms).map(([k, t]) => [k, t.state]));
  const calls = existsSync(join(env.STUB_DIR, 'calls')) ? readFileSync(join(env.STUB_DIR, 'calls'), 'utf8').trim().split('\n') : [];
  return { code: r.exitCode, out, err: r.stderr.toString(), json, terms, states, store, dir, calls };
}

test('help documents the flags, input schema, term order, files and services touched, and no authority', () => {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, '--help']);
  const text = r.stdout.toString();
  expect(r.exitCode).toBe(0);
  for (const s of ['--input', '--decisions', '--json', 'hold-check.js', 'tracker-receipt.js', 'consent-ref.js',
    'forge-collect.js', 'decision-record.js', 'gh api graphql', 'Freshness', 'never a grant', 'never grants authority',
    'Exit codes']) expect(text).toContain(s);
  expect(text).toContain(TERMS.join(', '));
});

test('acceptance: a tracker question without a passing receipt exits 2 and names the missing read', () => {
  const r = check({ hold: readHold, tracker: { expect: EXPECT }, decisions: [decision()] });
  expect(r.code).toBe(2);
  expect(r.json.terms.map((t) => t.term)).toEqual(TERMS);
  expect(r.states.tracker).toBe('unknown');
  expect(r.terms.tracker.evidence.missing).toBe(`tracker read of ${EXPECT}`);
  // The decisions are still recorded before the question reaches a parent.
  expect(r.states.record).toBe('pass');
  expect(JSON.parse(readFileSync(r.store, 'utf8')).decisions.map((d) => d.id)).toEqual(['merge-into-dev']);
});

test('a tracker question with a stale receipt fails and is never a pass', () => {
  const r = check({ hold: readHold, tracker: { expect: EXPECT, receipt: { ...receipt(), readAt: ago(7200) } }, decisions: [decision()] });
  expect(r.code).toBe(2);
  expect(r.states.tracker).toBe('fail');
  expect(r.terms.tracker.evidence.failed).toEqual(['fresh']);
});

test('success: a reversible read with a passing receipt exits 0 with only the applicable checks', () => {
  const r = check({ hold: readHold, tracker: { expect: EXPECT, receipt: receipt() }, decisions: [decision()] });
  expect([r.code, r.err]).toEqual([0, '']);
  expect(r.states).toEqual({ hold: 'pass', tracker: 'pass', consent: 'n/a', forge: 'n/a', record: 'pass' });
  expect(r.json).toMatchObject({ schemaVersion: 1, tool: 'handoff-check', mode: 'check', grantsAuthority: false });
  expect(r.terms.hold.evidence).toMatchObject({ decision: 'reversible-step', holdCode: null });
  expect(r.calls).toEqual([]);
});

test('acceptance: a consent hold with a passing consent-ref reports evidence for the parent, never a grant', () => {
  const r = check({ hold: consentHold, consent: consent(), decisions: [decision()] });
  expect(r.code).toBe(2);
  expect(r.states).toEqual({ hold: 'fail', tracker: 'n/a', consent: 'pass', forge: 'n/a', record: 'pass' });
  expect(r.terms.hold.evidence).toMatchObject({ decision: 'hold', holdCode: 'consent' });
  expect(r.terms.consent.evidence.use).toBe('evidence for the parent, never a grant');
  expect(r.json.grantsAuthority).toBe(false);
  // The owner's words are cited by the parent from the thread, never echoed or stored here.
  expect(r.out).not.toContain(QUOTE);
  expect(readFileSync(r.store, 'utf8')).not.toContain(QUOTE);
});

test('integration: all four checks run through the real CLIs and record the decision', () => {
  const r = check({ hold: { record: prRecord('merge into dev'), step: prStep(), grants: [] }, tracker: { expect: EXPECT, receipt: receipt() }, consent: consent(),
    forge: { repo: R, pr: 7 }, decisions: [decision(), decision('rebase-first')] });
  expect(r.code).toBe(2);
  expect(r.states).toEqual({ hold: 'fail', tracker: 'pass', consent: 'pass', forge: 'pass', record: 'pass' });
  expect(r.calls).toEqual(['api graphql', 'api graphql']);
  expect(r.terms.forge.evidence.blockers).toEqual([]);
  expect(r.terms.record.evidence).toMatchObject({ written: true, added: ['merge-into-dev', 'rebase-first'] });
  const text = check({ hold: consentHold, consent: consent(), decisions: [decision()] }, { args: [] });
  expect(text.code).toBe(2);
  expect(text.out.trim().split('\n').map((l) => l.split(' ')[0])).toEqual([...TERMS, 'grantsAuthority']);
  expect(text.out).toContain('consent pass');
});

test('a missing or failing input is unknown or fail, never a pass', () => {
  const noRef = check({ hold: consentHold, decisions: [decision()] });
  expect([noRef.code, noRef.states.consent, noRef.terms.consent.evidence.missing]).toEqual([2, 'unknown', 'consent reference read']);
  const forged = check({ hold: readHold, consent: { ...consent(), reference: { ...consent().reference, quote: `${QUOTE} ` } },
    decisions: [decision()] });
  expect(forged.states.consent).toBe('n/a');
  const badQuote = check({ hold: consentHold, consent: { ...consent(), reference: { ...consent().reference, quote: `${QUOTE} ` } },
    decisions: [decision()] });
  expect([badQuote.code, badQuote.states.consent]).toEqual([2, 'fail']);
  const dir = runDir();
  const down = check({ hold: readHold, forge: { repo: R, pr: 7 }, decisions: [decision()] },
    { dir, stub: forgeStub(dir, { code: 1, out: '' }) });
  expect([down.code, down.states.forge]).toEqual([2, 'unknown']);
  expect(down.terms.forge.evidence.blockers.length).toBeGreaterThan(0);
  const none = check({ hold: readHold, decisions: [] });
  expect([none.code, none.states.record, none.terms.record.evidence.missing]).toEqual([2, 'unknown', 'no decision to record']);
  expect(existsSync(none.store)).toBe(false);
  const open = runDir();
  chmodSync(open, 0o777);
  const unsafe = check({ hold: readHold, decisions: [decision()] }, { dir: open });
  expect([unsafe.code, unsafe.states.record]).toEqual([2, 'fail']);
  expect(existsSync(unsafe.store)).toBe(false);
  const badRecord = check({ hold: { ...readHold, record: { ...record(), recordType: 7 } }, decisions: [decision()] });
  expect([badRecord.code, badRecord.states.hold]).toEqual([2, 'unknown']);
});

test('an invalid envelope exits 1, writes nothing and never echoes a value', () => {
  for (const input of ['not json', [], {}, { hold: readHold }, { hold: readHold, decisions: [], extra: SECRET },
    { hold: readHold, decisions: [], tracker: { expect: SECRET } }, { hold: readHold, decisions: [], tracker: { expect: EXPECT, x: 1 } },
    { hold: readHold, decisions: [], forge: { repo: SECRET, pr: '7' } }, { hold: SECRET, decisions: [] }]) {
    const r = check(input);
    expect([JSON.stringify(input).slice(0, 40), r.code]).toEqual([JSON.stringify(input).slice(0, 40), 1]);
    expect(r.out + r.err).not.toContain(SECRET);
    expect(readdirSync(r.dir)).toEqual(['stub']);
  }
});

test('review 1: an explicit PR wait never skips the forge check', () => {
  const missing = check({ hold: prHold, decisions: [decision()] });
  expect([missing.code, missing.states.forge]).toEqual([2, 'unknown']);
  expect(missing.terms.forge.evidence.missing).toBe(`forge read of ${R}#7`);
  expect(missing.calls).toEqual([]);
  const mismatched = check({ hold: prHold, forge: { repo: R, pr: 8 }, decisions: [decision()] });
  expect([mismatched.code, mismatched.states.forge]).toEqual([2, 'unknown']);
  expect(mismatched.terms.forge.evidence.reason).toBe('forge coordinates do not match the PR wait');
  expect(mismatched.calls).toEqual([]);
  // Each structured source alone makes the forge check applicable.
  const targetOnly = check({ hold: { ...readHold, step: prStep() }, decisions: [decision()] });
  expect([targetOnly.code, targetOnly.states.forge]).toEqual([2, 'unknown']);
  const urlOnly = check({ hold: { ...readHold, record: record('read-only', { wake: prRecord().wake }) }, decisions: [decision()] });
  expect([urlOnly.code, urlOnly.states.forge]).toEqual([2, 'unknown']);
  const kindOnly = check({ hold: { ...readHold, record: record('read-only', { waitKind: 'own-pr-ci-review' }) },
    forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([kindOnly.code, kindOnly.states.forge, kindOnly.terms.forge.evidence.reason])
    .toEqual([2, 'unknown', 'the PR wait names no comparable pull request']);
  const conflicting = check({ hold: { ...prHold, step: prStep(R, 9) }, forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([conflicting.code, conflicting.states.forge, conflicting.terms.forge.evidence.reason])
    .toEqual([2, 'unknown', 'the PR wait names more than one pull request']);
  const matched = check({ hold: prHold, forge: { repo: R.toUpperCase(), pr: 7 }, decisions: [decision()] });
  expect([matched.code, matched.states.forge, matched.calls.length]).toEqual([0, 'pass', 2]);
});

test('review 1: consent for another repository fails and never passes as evidence', () => {
  const other = { ...consentHold, step: { ...step, target: { repo: 'other-dev/other-repo', path: 'docs/flow.md' } } };
  const r = check({ hold: other, consent: consent(), decisions: [decision()] });
  expect([r.code, r.states.consent]).toEqual([2, 'fail']);
  expect(r.terms.consent.evidence.scope).toEqual({ repo: 'mismatch', target: 'not in hold' });
  expect(r.out).not.toContain('other-dev');
  const wrongRef = check({ hold: { ...consentHold, step: { ...step, target: { repo: R, ref: 'main' } } }, consent: consent(),
    decisions: [decision()] });
  expect([wrongRef.states.consent, wrongRef.terms.consent.evidence.scope]).toEqual(['fail', { repo: 'match', target: 'mismatch' }]);
  const same = check({ hold: { ...consentHold, step: { ...step, target: { repo: R, ref: 'dev' } } }, consent: consent(),
    decisions: [decision()] });
  expect([same.states.consent, same.terms.consent.evidence.scope]).toEqual(['pass', { repo: 'match', target: 'match' }]);
  const unshaped = check({ hold: { ...consentHold, step: { ...step, target: {} } }, consent: consent(), decisions: [decision()] });
  expect([unshaped.states.consent, unshaped.terms.consent.evidence.scope.repo]).toEqual(['unknown', 'not in hold']);
});

test('review 1: a helper that cannot start is unknown and the decisions are still recorded', () => {
  // One argv string over the kernel limit makes the tracker-receipt launch itself fail.
  const r = check({ hold: readHold, tracker: { expect: EXPECT, receipt: receipt(), accounts: { personal: 'a'.repeat(150000) } },
    decisions: [decision()] });
  expect([r.code, r.states.tracker, r.terms.tracker?.evidence.reason]).toEqual([2, 'unknown', 'helper could not start']);
  expect(r.states.record).toBe('pass');
  expect(JSON.parse(readFileSync(r.store, 'utf8')).decisions.map((d) => d.id)).toEqual(['merge-into-dev']);
  expect(r.out).not.toContain('a'.repeat(100));
});

// Disabling the sync makes this fail: a Return step that stops naming the handoff check drops the call.
test('lifecycle Return step requires handoff-check.js before a hold or question reaches a parent', () => {
  const text = readFileSync(lifecycle, 'utf8');
  const ret = text.slice(text.indexOf('5. **Return.**'));
  expect(ret.startsWith('5. **Return.**')).toBe(true);
  expect(ret).toContain('handoff-check.js');
  expect(ret).toMatch(/hold or question/);
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(LIFECYCLE_BYTES_ON_MAIN);
});
