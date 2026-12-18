import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { validateWaitRecord } from '../../skills/axstack/scripts/wait-record.js';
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

// ---- forge stub: one canned graphql response per call (out2, when present, answers the re-read) for the requested
// PR number. Every call is logged with its GitHub host, repository and number and whether enterprise variables leaked.
const STUB = `#!/bin/sh
owner=; name=; number=
for a in "$@"; do case "$a" in owner=*) owner=\${a#owner=};; name=*) name=\${a#name=};; number=*) number=\${a#number=};; esac; done
echo "$1 $2 host=\${GH_HOST:-unset} repo=$owner/$name pr=$number enterprise=\${GH_ENTERPRISE_TOKEN:+set} ghrepo=\${GH_REPO:+set}" >> "$STUB_DIR/calls"
if [ "$(grep -c . "$STUB_DIR/calls")" -ge 2 ] && [ -f "$STUB_DIR/out2" ]; then f=out2; else f=out; fi
sed 's/"number":7,/"number":'"$number"',/' "$STUB_DIR/$f"
exit "$(cat "$STUB_DIR/code")"
`;
const call = (pr = 7, repo = R) => `api graphql host=github.com repo=${repo} pr=${pr} enterprise= ghrepo=`;
const bin = join(root, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'gh'), STUB, { mode: 0o700 });
const HEAD = 'a'.repeat(40);
const page = (nodes) => ({ pageInfo: { hasNextPage: false }, nodes });
const pullRequest = (change = {}) => ({
  number: 7, headRefOid: HEAD, baseRefOid: 'b'.repeat(40), baseRefName: 'dev', body: 'Synthetic change.', state: 'OPEN',
  isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED',
  isMergeQueueEnabled: false, autoMergeRequest: null, mergeQueueEntry: null, reviewRequests: page([]),
  reviews: page([{ id: 'rv1', state: 'APPROVED', body: 'ok', submittedAt: '2026-12-18T09:00:00Z',
    author: { login: 'reviewer-one', __typename: 'User' }, commit: { oid: HEAD } }]),
  comments: page([]), reviewThreads: page([{ isResolved: true }]),
  commits: { nodes: [{ commit: { oid: HEAD, statusCheckRollup: { contexts: page([
    { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }]) } } }] }, ...change,
});
const gql = (change) => JSON.stringify({ data: { repository: { pullRequest: pullRequest(change) } } });
// pr changes the first read and pr2 the re-read; an unchanged re-read is the stable double read.
function forgeStub(dir, { code = 0, pr = {}, pr2, out = gql(pr) } = {}) {
  const stub = join(dir, 'stub');
  mkdirSync(stub);
  writeFileSync(join(stub, 'out'), out);
  if (pr2) writeFileSync(join(stub, 'out2'), gql(pr2));
  writeFileSync(join(stub, 'code'), String(code));
  return stub;
}
const stubbed = (change) => { const dir = runDir(); return { dir, stub: forgeStub(dir, change) }; };

// ---- hold-check: a synthetic waiting-turn Wait v2 record ----
function record(scope = 'read-only', extra = {}) {
  const who = { host: 'io', environmentId: 'env-1', threadId: 'thr-1', threadLink: 't3-thread://env-1/thr-1' };
  return {
    schemaVersion: 2, recordType: 'waiting-turn', runId: 'run-1', recordedAt: '2026-12-18T10:00:00Z', owner: who,
    conditionId: 'cond-1', diagnosis: 'driver is about to stop', authority: { scope, evidence: 't3-thread://env-1/thr-0' },
    nextAction: { action: 'next step', mode: 'agent', evidence: 'progress.md' }, wake: { mechanism: 'none', id: null, scope: 'none' },
    lifetime: { scope: 'run', expiresAt: '2026-12-19T10:00:00Z' }, cleanupOwner: { ...who }, waitKind: 'human-approval',
    pause: false, dependency: { kind: 'none', id: 'none', evidence: ['none', 'progress.md'] },
    lastMeaningfulProgress: { at: '2026-12-18T09:00:00Z', evidence: 'progress.md' }, nextEligibleCheck: null, ...extra,
  };
}
const step = { class: 'read-only', target: { repo: R, path: 'docs/flow.md' }, undo: [], description: 'Read the flow notes',
  assumption: 'The recommended default holds' };
const readHold = { record: record(), step, grants: [] };
// A read under a non-read-only scope holds with holdCode consent: the run needs the owner's consent. Its typed
// {repo, ref} target is what consent compares with the reference's repo and target branch.
const refStep = (ref = 'dev', repo = R) => ({ ...step, target: { repo, ref } });
const consentHold = { record: record('merge into dev'), step: refStep(), grants: [] };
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

function check(input, { dir = runDir(), stub, args = ['--json'], env: extraEnv = {} } = {}) {
  const store = join(dir, 'decisions.json');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_DIR: stub ?? forgeStub(dir), ...extraEnv };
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
    'Exit codes', 'Scope', 'comparable', 'recognized non-forge', 'unresolved', 'Open gap', 'dependency.id',
    'validRefname', 'canonicalPrUrl']) expect(text).toContain(s);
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
  expect(r.calls).toEqual([call(), call()]);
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
  expect(r.terms.consent.evidence.scope).toEqual({ repo: 'mismatch', branch: 'unknown' });
  expect(r.out).not.toContain('other-dev');
  const wrongRef = check({ hold: { ...consentHold, step: refStep('main') }, consent: consent(), decisions: [decision()] });
  expect([wrongRef.states.consent, wrongRef.terms.consent.evidence.scope]).toEqual(['fail', { repo: 'match', branch: 'mismatch' }]);
  const same = check({ hold: consentHold, consent: consent(), decisions: [decision()] });
  expect([same.states.consent, same.terms.consent.evidence.scope]).toEqual(['pass', { repo: 'match', branch: 'match' }]);
  const unshaped = check({ hold: { ...consentHold, step: { ...step, target: {} } }, consent: consent(), decisions: [decision()] });
  expect([unshaped.states.consent, unshaped.terms.consent.evidence.scope]).toEqual(['unknown', { repo: 'unknown', branch: 'unknown' }]);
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

// ---- Council decision: one scope from the whole record, pass only on a verified match ----
const mod = await import(script);
const PR8 = `https://github.com/${R}/pull/8`;
const FOREIGN8 = `https://git.example.org/${R}/pull/8`;
const SHORT8 = `${R}#8`;
// Review 3 spellings: a percent-encoded p in pull, shorthand after an underscore, and that shorthand percent-encoded.
const PCT8 = `https://github.com/${R}/%70ull/8`;
const UNDERSCORE8 = 'upstream_pr-8';
const ENCODED_UNDERSCORE8 = 'upstream%5Fpr-8';

test('decision: the copied PR URL grammar matches wait-record.js on shared vectors', () => {
  const vectors = [`https://github.com/${R}/pull/7`, `https://github.com/${R}/pull/07`, `https://github.com/${R}/pull/7/`,
    `https://github.com/${R}/pull/7?x=1`, `https://github.com/${R}/pull/7#top`, `http://github.com/${R}/pull/7`,
    `https://GitHub.com/${R}/pull/7`, `https://github.com:443/${R}/pull/7`, `https://user@github.com/${R}/pull/7`,
    `https://git.example.org/${R}/pull/7`, `https://github.com/${R}/pulls/7`, `https://github.com/${R}/pull/0`,
    `https://github.com/${R}/issues/7`, `https://10.0.0.1/${R}/pull/7`, `https://github.com/a/b/c/pull/7`, 'pr-7', SHORT8];
  for (const id of vectors) {
    const accepted = validateWaitRecord(record('read-only', { wake: { mechanism: 'native-event', id, scope: 'PR watch' } })).length === 0;
    expect([id, mod.canonicalPrUrl?.(id)]).toEqual([id, accepted]);
  }
});

// Extractor-independent: every string leaf of a valid waiting-turn record and its step target, found by recursion.
const PROSE = ['record.diagnosis', 'record.nextAction.action', 'record.wake.scope', 'record.lifetime.scope', 'record.dependency.kind'];
function stringLeaves(value, path, out = []) {
  if (typeof value === 'string') out.push(path);
  else if (Array.isArray(value)) for (const [i, v] of value.entries()) stringLeaves(v, `${path}[${i}]`, out);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) stringLeaves(v, `${path}.${k}`, out);
  return out;
}
function setLeaf(root, path, value) {
  const parts = path.match(/[^.[\]]+/g);
  let at = root;
  for (const part of parts.slice(0, -1)) at = at[part];
  at[parts.at(-1)] = value;
}
const scheduled = { mechanism: 'named-external-check', id: 'sched-1', scope: 'nightly check' };
const sweepHold = () => ({ record: record('read-only', { wake: { ...scheduled } }), step: structuredClone(step), grants: [] });

test('decision: a PR in any non-prose leaf never exits 0, never leaves forge n/a and never reads the forge', () => {
  const base = check({ hold: sweepHold(), decisions: [decision()] });
  expect([base.code, base.states.forge, base.calls]).toEqual([0, 'n/a', []]);
  const hold = sweepHold();
  const leaves = [...stringLeaves(hold.record, 'record'), ...stringLeaves(hold.step.target, 'step.target')]
    .filter((path) => !PROSE.includes(path));
  expect(leaves).toEqual(expect.arrayContaining(['record.owner.environmentId', 'record.owner.threadId',
    'record.cleanupOwner.environmentId', 'record.cleanupOwner.threadId', 'record.conditionId', 'record.authority.evidence',
    'record.nextAction.evidence', 'record.wake.id', 'record.dependency.id', 'record.dependency.evidence[0]',
    'record.dependency.evidence[1]', 'record.lastMeaningfulProgress.evidence', 'step.target.repo', 'step.target.path']));
  const escaped = [];
  for (const path of leaves) {
    for (const [label, value, forge] of [['canonical', PR8], ['canonical beside PR 7', PR8, { repo: R, pr: 7 }],
      ['foreign host', FOREIGN8], ['shorthand', SHORT8], ['percent-encoded beside PR 7', PCT8, { repo: R, pr: 7 }],
      ['underscore shorthand beside PR 7', UNDERSCORE8, { repo: R, pr: 7 }],
      ['encoded underscore shorthand beside PR 7', ENCODED_UNDERSCORE8, { repo: R, pr: 7 }]]) {
      const injected = sweepHold();
      setLeaf(injected, path, value);
      const r = check({ hold: injected, forge, decisions: [decision()] });
      if (r.code === 0 || r.states.forge === 'n/a' || r.calls.length) escaped.push(`${path} ${label}: ${r.code} ${r.states.forge}`);
    }
  }
  expect(escaped).toEqual([]);
}, 180000);

test('decision: consent passes only when repository and branch both match a verified scope', () => {
  const repos = { same: R, upper: R.toUpperCase(), other: 'other-dev/other-repo' };
  const branches = { 'ref dev': { ref: 'dev' }, 'ref main': { ref: 'main' }, 'ref null': { ref: null }, path: { path: 'docs/flow.md' } };
  const forges = { none: null, 'base dev': { pr: { baseRefName: 'dev' } }, 'base main': { pr: { baseRefName: 'main' } },
    unstable: { pr: { baseRefName: 'dev' }, pr2: { baseRefName: 'dev', body: 'Changed between reads.' } } };
  const rows = [];
  for (const [x, repoName] of Object.entries(repos)) {
    for (const [b, branch] of Object.entries(branches)) {
      for (const [f, change] of Object.entries(forges)) {
        // The expected product: a typed target and a PR each add a known value; any known mismatch fails, and an
        // untyped target, an unverified base or no branch at all is unknown.
        const typed = b !== 'ref null';
        const repoAxis = x === 'other' ? (typed || change ? 'mismatch' : 'unknown') : typed ? 'match' : 'unknown';
        const refs = [...(typed && branch.ref ? [branch.ref] : []), ...(f === 'base dev' ? ['dev'] : f === 'base main' ? ['main'] : [])];
        const branchAxis = refs.some((ref) => ref !== 'dev') ? 'mismatch' : typed && f !== 'unstable' && refs.length ? 'match' : 'unknown';
        const want = [repoAxis, branchAxis].includes('mismatch') ? 'fail' : repoAxis === 'match' && branchAxis === 'match' ? 'pass' : 'unknown';
        const { dir, stub } = stubbed(change ?? {});
        const hold = { record: change ? prRecord('merge into dev', `https://github.com/${repoName}/pull/7`) : record('merge into dev'),
          step: { ...step, target: { repo: repoName, ...branch } }, grants: [] };
        const r = check({ hold, consent: consent(), forge: change ? { repo: repoName, pr: 7 } : undefined, decisions: [decision()] },
          { dir, stub });
        rows.push([x, b, f, r.code, r.states.consent, r.terms.consent?.evidence.scope, r.calls.length]);
        expect([x, b, f, r.code, r.states.consent, r.terms.consent?.evidence.scope, r.calls.length])
          .toEqual([x, b, f, 2, want, { repo: repoAxis, branch: branchAxis }, change ? 2 : 0]);
      }
    }
  }
  expect(rows.filter((row) => row[4] === 'pass').map((row) => row.slice(0, 3))).toEqual([
    ['same', 'ref dev', 'none'], ['same', 'ref dev', 'base dev'], ['same', 'path', 'base dev'],
    ['upper', 'ref dev', 'none'], ['upper', 'ref dev', 'base dev'], ['upper', 'path', 'base dev']]);
}, 180000);

const persisted = (r) => (existsSync(r.store) ? JSON.parse(readFileSync(r.store, 'utf8')).decisions.map((d) => d.id) : []);

test('review 2: an upstream PR named by dependency.id needs a forge read of that PR', () => {
  const upstream = { record: record('read-only', { waitKind: 'external-dependency', wake: { ...scheduled },
    dependency: { kind: 'upstream-pr', id: PR8, evidence: ['none', 'progress.md'] } }), step, grants: [] };
  const missing = check({ hold: upstream, decisions: [decision()] });
  expect([missing.code, missing.states, missing.terms.forge.evidence.missing, missing.calls.length, persisted(missing)])
    .toEqual([2, { hold: 'pass', tracker: 'n/a', consent: 'n/a', forge: 'unknown', record: 'pass' }, `forge read of ${R}#8`, 0,
      ['merge-into-dev']]);
  const other = check({ hold: upstream, forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([other.code, other.states.forge, other.terms.forge.evidence.reason, other.calls.length, persisted(other)])
    .toEqual([2, 'unknown', 'forge coordinates do not match the PR wait', 0, ['merge-into-dev']]);
  const read = check({ hold: upstream, forge: { repo: R, pr: 8 }, decisions: [decision()] });
  expect([read.code, read.states.forge, read.calls.length, persisted(read)]).toEqual([0, 'pass', 2, ['merge-into-dev']]);
});

test('review 2: consent for dev fails when the verified forge base is main', () => {
  const { dir, stub } = stubbed({ pr: { baseRefName: 'main' } });
  const r = check({ hold: { record: prRecord('merge into dev'), step: prStep(), grants: [] }, consent: consent(),
    forge: { repo: R, pr: 7 }, decisions: [decision()] }, { dir, stub });
  expect([r.code, r.states, r.terms.consent.evidence.scope, r.calls.length, persisted(r), r.json.grantsAuthority]).toEqual([2,
    { hold: 'fail', tracker: 'n/a', consent: 'fail', forge: 'pass', record: 'pass' }, { repo: 'match', branch: 'mismatch' }, 2,
    ['merge-into-dev'], false]);
});

test('review 2: a null ref or a path beside an unsupported-host PR never passes consent', () => {
  const nullRef = check({ hold: { ...consentHold, step: { ...step, target: { repo: R, ref: null } } }, consent: consent(),
    decisions: [decision()] });
  expect([nullRef.code, nullRef.states.consent, nullRef.terms.consent.evidence.scope, nullRef.calls.length, persisted(nullRef)])
    .toEqual([2, 'unknown', { repo: 'unknown', branch: 'unknown' }, 0, ['merge-into-dev']]);
  const foreign = { record: record('merge into dev', { wake: { mechanism: 'native-event', id: `https://git.example.org/${R}/pull/7`,
    scope: 'PR watch' } }), step, grants: [] };
  for (const forge of [undefined, { repo: R, pr: 7 }]) {
    const r = check({ hold: foreign, consent: consent(), forge, decisions: [decision()] });
    expect([r.code, r.states.consent, r.states.forge, r.terms.forge.evidence.paths, r.calls.length, persisted(r)])
      .toEqual([2, 'unknown', 'unknown', ['record.wake.id'], 0, ['merge-into-dev']]);
  }
});

test('decision: a conflicting PR still verifies its base, so wrong-branch consent fails', () => {
  const conflicting = { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' };
  const hold = { record: prRecord('merge into dev'), step: prStep(), grants: [] };
  for (const [base, want, branch] of [['main', 'fail', 'mismatch'], ['dev', 'pass', 'match']]) {
    const { dir, stub } = stubbed({ pr: { ...conflicting, baseRefName: base } });
    const r = check({ hold, consent: consent(), forge: { repo: R, pr: 7 }, decisions: [decision()] }, { dir, stub });
    expect([base, r.code, r.states.forge, r.terms.forge.evidence.failed.includes('head-base'), r.states.consent,
      r.terms.consent.evidence.scope, r.calls.length, persisted(r)])
      .toEqual([base, 2, 'fail', true, want, { repo: 'match', branch }, 2, ['merge-into-dev']]);
  }
});

test('decision: an unknown extra key leaves the scope unresolved, so consent never passes', () => {
  const extraRecord = { ...consentHold, record: { ...record('merge into dev'), owner: { ...record().owner, extra: 'x' } } };
  const extraTarget = { ...consentHold, step: { ...step, target: { repo: R, ref: 'dev', extra: 'x' } } };
  const extraInput = { ...consentHold, extra: 'x' };
  for (const hold of [extraRecord, extraTarget, extraInput]) {
    const r = check({ hold, consent: consent(), decisions: [decision()] });
    expect([r.code, r.states.consent, r.calls.length, persisted(r)]).toEqual([2, 'unknown', 0, ['merge-into-dev']]);
  }
  const unresolved = check({ hold: extraRecord, consent: consent(), decisions: [decision()] });
  expect(unresolved.states.forge).toBe('unknown');
});

// ---- review 3 ----
const upstreamHold = (id, scope = 'read-only', target = step.target) => ({ record: record(scope, { waitKind: 'external-dependency',
  wake: { ...scheduled }, dependency: { kind: 'upstream-pr', id, evidence: ['none', 'progress.md'] } }),
  step: { ...step, target }, grants: [] });

test('review 3: percent-encoded and underscore PR spellings never escape classification', () => {
  for (const id of [PCT8, UNDERSCORE8, ENCODED_UNDERSCORE8]) {
    const missing = check({ hold: upstreamHold(id), decisions: [decision()] });
    expect([id, missing.code, missing.states.forge, missing.calls.length, persisted(missing)])
      .toEqual([id, 2, 'unknown', 0, ['merge-into-dev']]);
    const beside = check({ hold: upstreamHold(id), forge: { repo: R, pr: 7 }, decisions: [decision()] });
    expect([id, beside.code, beside.states.forge, beside.terms.forge.evidence.paths, beside.calls.length])
      .toEqual([id, 2, 'unknown', ['record.dependency.id'], 0]);
    const withConsent = check({ hold: upstreamHold(id, 'merge into dev', { repo: R, ref: 'dev' }), consent: consent(),
      forge: { repo: R, pr: 7 }, decisions: [decision()] });
    expect([id, withConsent.states.consent, withConsent.states.forge, withConsent.calls.length]).toEqual([id, 'unknown', 'unknown', 0]);
  }
  // The decoded canonical URL names PR 8, so coordinates for PR 7 still never read the forge.
  const decoded = check({ hold: upstreamHold(PR8), forge: { repo: R, pr: 7 }, decisions: [decision()] });
  expect([decoded.code, decoded.states.forge, decoded.terms.forge.evidence.reason, decoded.calls.length])
    .toEqual([2, 'unknown', 'forge coordinates do not match the PR wait', 0]);
});

test('review 3: a missing, empty or blank authority.evidence leaves the scope unresolved', () => {
  for (const evidence of [undefined, '', '   ']) {
    const base = record('merge into dev', { waitKind: 'own-pr-ci-review', wake: prRecord().wake });
    const authority = evidence === undefined ? { scope: 'merge into dev' } : { scope: 'merge into dev', evidence };
    const hold = { record: { ...base, authority }, step: refStep(), grants: [] };
    // The ref target and the PR wake both name sample-repo, and the stub's base is dev: everything else matches.
    const r = check({ hold, consent: consent(),
      forge: { repo: R, pr: 7 }, decisions: [decision()] });
    expect([String(evidence), r.code, r.states.hold, r.states.consent, r.states.forge, r.calls.length, persisted(r)])
      .toEqual([String(evidence), 2, 'fail', 'unknown', 'unknown', 0, ['merge-into-dev']]);
  }
});

test('review 3: forge reads are pinned to github.com whatever the gh environment says', () => {
  const env = { GH_HOST: 'git.example.org', GH_REPO: 'other-dev/other-repo', GH_ENTERPRISE_TOKEN: SECRET };
  const r = check({ hold: prHold, forge: { repo: R, pr: 7 }, decisions: [decision()] }, { env });
  expect([r.code, r.states.forge, r.calls, persisted(r)]).toEqual([0, 'pass', [call(), call()], ['merge-into-dev']]);
  expect(r.out + r.err).not.toContain(SECRET);
  const upstream = check({ hold: upstreamHold(PR8), forge: { repo: R, pr: 8 }, decisions: [decision()] }, { env });
  expect([upstream.code, upstream.states.forge, upstream.calls]).toEqual([0, 'pass', [call(8), call(8)]]);
  // The stub answers with the PR it was asked for, not always PR 7.
  const dir = runDir();
  const stub = forgeStub(dir);
  const answer = Bun.spawnSync([join(bin, 'gh'), 'api', 'graphql', '-f', `owner=${R.split('/')[0]}`, '-f', 'name=sample-repo',
    '-F', 'number=8'], { env: { ...process.env, STUB_DIR: stub } });
  expect(JSON.parse(answer.stdout.toString()).data.repository.pullRequest.number).toBe(8);
});

// 2 ** 53 + 1 written as raw JSON digits, because a JavaScript number literal cannot hold it.
const bigPr = (input) => JSON.stringify(input).replaceAll('"pr":-1', '"pr":9007199254740993');

test('review 3: a PR number beyond the safe integer range is unresolved and never read', () => {
  const big = `https://github.com/${R}/pull/9007199254740993`;
  const pointer = check(bigPr({ hold: upstreamHold(big), forge: { repo: R, pr: -1 }, decisions: [decision()] }));
  expect([pointer.code, pointer.states.forge, pointer.calls.length, persisted(pointer)]).toEqual([2, 'unknown', 0, ['merge-into-dev']]);
  const target = check(bigPr({ hold: { ...readHold, step: { ...step, target: { repo: R, pr: -1 } } },
    forge: { repo: R, pr: -1 }, decisions: [decision()] }));
  expect([target.code, target.states.forge, target.calls.length, persisted(target)]).toEqual([2, 'unknown', 0, ['merge-into-dev']]);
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
