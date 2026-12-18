import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { checkReference, validRefname } from '../../skills/axstack/scripts/consent-ref.js';
import * as forgeCollect from '../../skills/axstack/scripts/forge-collect.js';
import { compare as compareScope, main as consentMain } from '../../skills/axstack/scripts/handoff-check-consent.js';
import { CLASSES } from '../../skills/axstack/scripts/hold-check.js';
import { branchName, repoSlug } from '../../skills/axstack/scripts/lib/strict-input.js';
import { applyLookalike, LOOKALIKES } from './fixtures/strict-input-lookalikes.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/handoff-check-consent.js`;
const TERMS = ['repo', 'branch'];
const REPO = 'sample-dev/sample-repo';
// Sweeps run hundreds of inputs, so each gets its own timeout sized for Bun 1.3.14 runners.
const SWEEP_TIMEOUT_MS = 60_000;
const dir = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/handoff-consent-`);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(args, input) {
  const child = Bun.spawnSync([process.execPath, '--no-env-file', script, ...args], {
    cwd: dir, stdin: input === undefined ? 'ignore'
      : Buffer.isBuffer(input) ? input : Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)),
  });
  return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}

const parsed = result => {
  const out = result.code === 1 ? null : JSON.parse(result.stdout);
  const states = out ? Object.fromEntries(out.terms.map(t => [t.term, t.state])) : null;
  return { ...result, out, states };
};
// Spawns the CLI.
const compare = input => parsed(run(['compare', '--input', '-', '--json'], input));
// Runs the same CLI entry point (argv, stdout, exit code) in process, so that sweeps stay fast on slow runners.
let seq = 0;
function fast(input) {
  const path = `${dir}/sweep-${++seq}.json`;
  writeFileSync(path, JSON.stringify(input));
  let stdout = '';
  let stderr = '';
  const code = consentMain(['compare', '--input', path, '--json'], { stdout: t => { stdout += t; }, stderr: t => { stderr += t; } });
  return parsed({ code, stdout, stderr });
}

const reference = (target = 'dev', repo = REPO) => ({
  action: 'merge', repo, target, quote: `You may merge ${repo} into ${target} without asking again.`,
  source: { threadId: 'thread-owner-1', messageId: 'msg-2' },
});
const REF_TARGET = { repo: REPO, ref: 'dev' };
const PR_TARGET = { repo: REPO, pr: 7 };

// Forge input is the saved two-read pair forge-collect --input reads, built from synthetic GraphQL snapshots.
const HEAD = 'a'.repeat(40);
const page = nodes => ({ pageInfo: { hasNextPage: false }, nodes });
const pullRequest = (change = {}, repo = REPO) => ({
  number: 7, url: `https://github.com/${repo}/pull/${change.number ?? 7}`, headRefOid: HEAD, baseRefOid: 'b'.repeat(40),
  baseRefName: 'dev', body: 'Synthetic change.', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
  reviewDecision: 'APPROVED', isMergeQueueEnabled: false, autoMergeRequest: null, mergeQueueEntry: null,
  reviewRequests: page([]), reviews: page([]), comments: page([]), reviewThreads: page([]),
  commits: { nodes: [{ commit: { oid: HEAD, statusCheckRollup: { contexts: page([
    { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }]) } } }] },
  ...change,
});
const gqlRead = (change = {}, repo = REPO) => ({ data: { repository: { nameWithOwner: repo, pullRequest: pullRequest(change, repo) } } });
const pair = (first = {}, second = first, repo = REPO) => ({ pullRequest: gqlRead(first, repo), recheck: second && gqlRead(second, repo) });
const CONFLICT = { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' };
const FORGE = {
  stable: base => pair({ baseRefName: base }),
  unstable: base => pair({ baseRefName: base }, { baseRefName: base, mergeStateStatus: 'BLOCKED' }),
  conflicting: base => pair({ baseRefName: base, ...CONFLICT }),
  absent: () => null,
};

// ---- Owners as the oracle: a pass needs every owner of every compared value to accept it ----
const holdTarget = CLASSES.get('read-only').target;
const ownersBranch = s => branchName(s) !== null && validRefname(s) && holdTarget({ repo: 'sample-owner/sample-repo', ref: s });
const ownersReference = r => {
  try { checkReference({ reference: r, read: {} }, { now: 0 }); return true; } catch { return false; }
};
const asciiLower = s => Array.from(s, c => (c >= 'A' && c <= 'Z' ? String.fromCharCode(c.charCodeAt(0) + 32) : c)).join('');
// Part 1 oracle: only a typed {repo, ref} target with no forge read can pass.
function ownersPass({ reference: r, target: t, forge }) {
  // An absent forge key means no read, as the input schema says.
  if (!ownersReference(r) || !holdTarget(t) || (forge !== null && forge !== undefined) || !Object.hasOwn(t, 'ref')) return false;
  if (!repoSlug(r.repo) || !repoSlug(t.repo) || asciiLower(r.repo) !== asciiLower(t.repo)) return false;
  return ownersBranch(r.target) && ownersBranch(t.ref) && r.target === t.ref;
}

// ---- One named test per acceptance check ----
test('Consent for dev fails when the verified base is main, including on a conflicting PR', () => {
  const typed = compare({ reference: reference('dev'), target: { repo: REPO, ref: 'main' }, forge: null });
  expect([typed.code, typed.states]).toEqual([2, { repo: 'pass', branch: 'fail' }]);
  expect(typed.out.terms[1].evidence.comparison).toBe('mismatch');
  for (const forge of [FORGE.stable('main'), FORGE.conflicting('main')]) {
    const result = compare({ reference: reference('dev'), target: PR_TARGET, forge });
    expect([result.code, result.states]).toEqual([2, { repo: 'pass', branch: 'fail' }]);
    expect(result.out.terms[1].evidence.comparison).toBe('mismatch');
  }
  // A forge read beside a typed ref is unknown even when its base differs: only a pull request target reads it.
  const beside = compare({ reference: reference('dev'), target: REF_TARGET, forge: FORGE.stable('main') });
  expect([beside.code, beside.states]).toEqual([2, { repo: 'pass', branch: 'unknown' }]);
});

test('A null ref, a path-only target or an unverified forge read leaves consent unknown', () => {
  const cases = {
    'null ref': [{ repo: REPO, ref: null }, null],
    'invalid ref': [{ repo: REPO, ref: 'dev/' }, null],
    'path-only target': [{ repo: REPO, path: 'README.md' }, FORGE.stable('dev')],
    'run target': [{ repo: REPO, runId: 9 }, FORGE.stable('dev')],
    'null target': [null, FORGE.stable('dev')],
    'PR without a read': [PR_TARGET, null],
    'unstable read': [PR_TARGET, FORGE.unstable('dev')],
    'failed re-read': [PR_TARGET, pair({ baseRefName: 'dev' }, null)],
    'unavailable first read': [PR_TARGET, { pullRequest: { unavailable: 'offline' }, recheck: gqlRead() }],
    'malformed read': [PR_TARGET, pair({ reviewDecision: 5 })],
    'invalid base refname': [PR_TARGET, FORGE.stable('dev..x')],
    'forge read is not an object': [PR_TARGET, 'dev'],
  };
  for (const [name, [scope, forge]] of Object.entries(cases)) {
    const result = compare({ reference: reference(), target: scope, forge });
    expect({ name, code: result.code, branch: result.states?.branch }).toEqual({ name, code: 2, branch: 'unknown' });
  }
  const noRef = compare({ reference: { ...reference(), target: null }, target: REF_TARGET, forge: null });
  expect([noRef.code, noRef.states]).toEqual([2, { repo: 'unknown', branch: 'unknown' }]);
  expect(compare({ target: REF_TARGET }).states).toEqual({ repo: 'unknown', branch: 'unknown' });
});

test('Consent passes only when repository and branch both match a verified scope, and stays evidence only', () => {
  for (const [scope, forge] of [[{ repo: REPO.toUpperCase(), ref: 'dev' }, null], [{ repo: REPO.toUpperCase(), pr: 7 }, FORGE.stable('dev')],
    [PR_TARGET, FORGE.conflicting('dev')]]) {
    const { code, out } = compare({ reference: reference(), target: scope, forge });
    expect({ scope, code }).toEqual({ scope, code: 0 });
    expect(out).toMatchObject({ schemaVersion: 1, tool: 'handoff-check-consent', mode: 'compare', grantsAuthority: false,
      note: 'evidence only, never a grant' });
    expect(out.terms.map(t => [t.term, t.state, t.evidence.comparison])).toEqual([['repo', 'pass', 'match'], ['branch', 'pass', 'match']]);
  }
  // Branch names compare exactly: git refs are case sensitive.
  expect(compare({ reference: reference(), target: { repo: REPO, ref: 'Dev' } }).states.branch).toBe('fail');
  const text = run(['compare', '--input', '-'], { reference: reference(), target: REF_TARGET, forge: null });
  expect(text.code).toBe(0);
  expect(text.stdout).toMatch(/^repo pass \{.*\}\nbranch pass \{.*\}\nevidence only, never a grant\ngrantsAuthority false\n$/);
});

test('false success: a matching repository never passes while the branch was never verified', () => {
  for (const [scope, forge] of [[PR_TARGET, null], [PR_TARGET, FORGE.unstable('dev')], [{ repo: REPO }, null],
    [{ repo: REPO, path: 'dev' }, FORGE.stable('dev')], [{ repo: REPO, ref: 'dev', pr: 7 }, FORGE.stable('dev')],
    [REF_TARGET, FORGE.stable('dev')]]) {
    const { code, states } = compare({ reference: reference(), target: scope, forge });
    expect({ scope, code, branch: states.branch }).toEqual({ scope, code: 2, branch: 'unknown' });
  }
});

// ---- Council: owners decide first ----
test('target first: a target hold-check rejects leaves both axes unknown, even beside a differing base', () => {
  const rejected = [
    { repo: REPO, ref: null }, { repo: REPO, pr: -1 }, { repo: REPO, pr: 0 }, { repo: REPO, pr: 1.5 }, { repo: REPO, pr: '7' },
    { repo: REPO, ref: 'HEAD' }, { repo: 'octo/.github', ref: 'dev' }, { repo: REPO, ref: 'dev', extra: 1 },
    { repo: REPO, path: 'README.md', ref: 'dev' }, { repo: REPO, runId: 9, pr: 7 }, { repo: REPO }, { ref: 'dev' }, null, 'dev', [],
  ];
  for (const scope of rejected) {
    expect(holdTarget(scope)).toBe(false);
    for (const forge of [null, FORGE.stable('main'), FORGE.conflicting('main')]) {
      const { code, states } = compare({ reference: reference(), target: scope, forge });
      expect({ scope, code, states }).toEqual({ scope, code: 2, states: { repo: 'unknown', branch: 'unknown' } });
    }
  }
});

test('reference first: a reference consent-ref rejects leaves both axes unknown', () => {
  const rejected = [
    { ...reference(), action: 'deploy' }, { ...reference(), quote: 7 }, { ...reference(), source: { threadId: 'thread-owner-1' } },
    { ...reference(), extra: true }, { ...reference(), expiresAt: 'tomorrow' }, { ...reference(), target: 'dev/' },
  ];
  for (const ref of rejected) {
    const { code, states } = compare({ reference: ref, target: REF_TARGET, forge: null });
    expect({ ref, code, states }).toEqual({ ref, code: 2, states: { repo: 'unknown', branch: 'unknown' } });
  }
  // consent-ref accepts a double hyphen in an owner, but strict-input's GitHub rules do not, so only the repo is unknown.
  const doubled = compare({ reference: reference('dev', 'own--er/repo'), target: { repo: 'own--er/repo', ref: 'dev' }, forge: null });
  expect([doubled.code, doubled.states]).toEqual([2, { repo: 'unknown', branch: 'pass' }]);
});

test('branch: HEAD, FETCH_HEAD, tags and other reserved refs never pass on any side', () => {
  const reserved = ['HEAD', 'FETCH_HEAD', 'ORIG_HEAD', 'MERGE_HEAD', 'refs/tags/v1', 'refs/heads/dev', 'heads/dev', 'tags/v1',
    'remotes/origin/dev', 'notes/x', 'stash', 'auto_merge', 'feature/head', 'my_head'];
  for (const value of reserved) {
    for (const [side, input] of Object.entries({
      'every side': { reference: reference(value), target: { repo: REPO, ref: value }, forge: null },
      'reference only': { reference: reference(value), target: REF_TARGET, forge: null },
      'typed ref only': { reference: reference(), target: { repo: REPO, ref: value }, forge: null },
    })) {
      const { code, states } = compare(input);
      expect({ value, side, code, branch: states.branch }).toEqual({ value, side, code: 2, branch: 'unknown' });
    }
  }
});

test('repository: ASCII case folds over parsed slugs, and a target hold-check rejects stays unknown', () => {
  const mixedCase = compare({ reference: reference('dev', 'Sample-Dev/Sample-Repo'), target: { repo: REPO, ref: 'dev' }, forge: null });
  expect([mixedCase.code, mixedCase.states.repo]).toEqual([0, 'pass']);
  // strict-input accepts a dot-led GitHub name, but hold-check rejects it as a target, so the scope is unknown.
  const dotted = compare({ reference: reference('dev', 'octo/.github'), target: { repo: 'octo/.github', ref: 'dev' }, forge: null });
  expect([dotted.code, dotted.states]).toEqual([2, { repo: 'unknown', branch: 'unknown' }]);
});

test('forge beside a target that is not {repo, pr} leaves the branch unknown', () => {
  for (const [scope, forge] of [[REF_TARGET, FORGE.stable('dev')], [REF_TARGET, FORGE.conflicting('dev')],
    [{ repo: REPO, path: 'README.md' }, FORGE.stable('dev')], [{ repo: REPO, runId: 9 }, FORGE.stable('dev')]]) {
    const { code, states } = compare({ reference: reference(), target: scope, forge });
    expect({ scope, code, branch: states.branch }).toEqual({ scope, code: 2, branch: 'unknown' });
  }
});

// ---- Council graft: owner-as-oracle mutation sweep over reference and target ----
const MUTATIONS = {
  'reference.action': ['merge'], 'reference.repo': ['other-owner/other-repo', REPO.toUpperCase(), 'octo/.github'],
  'reference.target': ['main', 'DEV', 'HEAD', 'feature/x-1.2'], 'reference.quote': ['Other words.', ''],
  'reference.source': [{ threadId: 'thread-2', messageId: 'msg-9' }], 'reference.source.threadId': ['thread-2'],
  'reference.source.messageId': ['msg-9'], 'reference.expiresAt': ['2999-01-01T00:00:00Z', '1999-01-01T00:00:00Z'],
  'reference.extra': ['x'], 'target.repo': ['other-owner/other-repo', REPO.toUpperCase(), 'octo/.github'],
  'target.ref': ['main', 'DEV', 'HEAD', 'refs/heads/dev'], 'target.pr': [7], 'target.path': ['README.md'],
  'target.runId': [9], 'target.extra': ['x'], forge: [FORGE.stable('dev')],
};
const WRONG = [undefined, null, 7, true, '', [], {}];
function mutate(input, path, value) {
  const copy = structuredClone(input);
  const keys = path.split('.');
  const last = keys.pop();
  const parent = keys.reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), copy);
  if (parent && typeof parent === 'object') {
    if (value === undefined) delete parent[last];
    else parent[last] = value;
  }
  return copy;
}

test('mutation sweep: no reference or target mutant is more permissive than its owners', () => {
  const base = { reference: reference(), target: { ...REF_TARGET }, forge: null };
  expect(fast(base).code).toBe(0);
  let passes = 0;
  let total = 0;
  for (const [path, values] of Object.entries(MUTATIONS)) {
    for (const value of [...WRONG, ...values]) {
      const input = mutate(base, path, value);
      const { code } = fast(input);
      expect({ path, value, code: code === 0 }).toEqual({ path, value, code: ownersPass(input) });
      expect({ path, value, code }).not.toEqual({ path, value, code: 1 });
      total++;
      if (code === 0) passes++;
    }
  }
  expect(total).toBe(140);
  expect(passes).toBeGreaterThan(5);
}, SWEEP_TIMEOUT_MS);

// ---- Council graft: git parity ----
const BAD_BRANCHES = ['-dev', '_dev', 'a'.repeat(201), 'dev/', '/dev', 'dev.', '.dev', 'a/.b', 'dev.lock', 'a/b.lock/c',
  'a//b', 'a..b', 'a@{b', 'de v', 'dev~1', 'dev^', 'de:v', 'de\\v', 'dev*', 'dev?', 'dev['];
test('git parity: every accepted branch passes git check-ref-format --branch', () => {
  const candidates = ['dev', 'main', 'Dev', 'feature/x-1.2', 'release/2026.12', 'a-b_c.d/e', 'v1.0', 'a'.repeat(200),
    'HEAD', 'FETCH_HEAD', 'refs/tags/v1', '@', 'dev@x', ...BAD_BRANCHES, ...LOOKALIKES.map(v => applyLookalike(v, 'dev'))];
  const accepted = candidates.filter(v => fast({ reference: reference(v), target: { repo: REPO, ref: v }, forge: null }).code === 0);
  expect(accepted).toContain('feature/x-1.2');
  expect(accepted).not.toContain('HEAD');
  for (const value of accepted) {
    const git = Bun.spawnSync(['git', 'check-ref-format', '--branch', value], { cwd: dir, stdin: 'ignore' });
    expect({ value, git: git.exitCode }).toEqual({ value, git: 0 });
  }
}, SWEEP_TIMEOUT_MS);

// ---- Strict repository and branch grammar on every side ----
const repoCase = (ref, tgt) => fast({ reference: reference('dev', ref), target: { repo: tgt, ref: 'dev' }, forge: null });
const branchCases = value => ({
  'every side, typed ref': fast({ reference: reference(value), target: { repo: REPO, ref: value }, forge: null }),
  'reference only': fast({ reference: reference(value), target: REF_TARGET, forge: null }),
  'typed ref only': fast({ reference: reference(), target: { repo: REPO, ref: value }, forge: null }),
});

test('grammar: matching invalid repositories and branches on any side are unknown, never a pass', () => {
  // strict-input's repoSlug follows GitHub: owners are 1-39 alphanumerics with single inner hyphens.
  const badRepos = ['owner/.', 'owner/..', '-owner/repo', '_owner/repo', 'owner-/repo', 'own--er/repo', 'a_b/repo',
    'a.b/repo', `${'a'.repeat(40)}/repo`, `owner/${'a'.repeat(101)}`, 'owner/repo/x', 'owner', '/repo', 'owner/', 'owner/re po'];
  for (const bad of badRepos) {
    for (const [name, result] of Object.entries({ both: repoCase(bad, bad), reference: repoCase(bad, REPO), target: repoCase(REPO, bad) })) {
      expect({ bad, name, code: result.code, repo: result.states.repo }).toEqual({ bad, name, code: 2, repo: 'unknown' });
    }
  }
  for (const bad of BAD_BRANCHES) {
    for (const [name, result] of Object.entries(branchCases(bad))) {
      expect({ bad, name, code: result.code, branch: result.states.branch }).toEqual({ bad, name, code: 2, branch: 'unknown' });
    }
  }
  // The grammar bounds are inclusive.
  const longRepo = `${'a'.repeat(39)}/${'b'.repeat(100)}`;
  expect(repoCase(longRepo, longRepo.toUpperCase()).code).toBe(0);
  expect(repoCase('a-b-c/x-y.z', 'a-b-c/x-y.z').code).toBe(0);
  // Dot-led and underscore-led names are valid GitHub names, so a reference naming one compares as a value.
  for (const valid of ['octo/.github', 'owner/_private']) expect(repoCase(valid, REPO).states.repo).toBe('fail');
  expect(branchCases('a'.repeat(200))['every side, typed ref'].code).toBe(0);
  expect(run(['--help']).stdout).toContain('never trimmed, case-folded, decoded or normalised');
}, SWEEP_TIMEOUT_MS);

test('look-alike sweep: no shared look-alike repository or branch on any side passes', () => {
  for (const vector of LOOKALIKES) {
    const repo = applyLookalike(vector, REPO);
    for (const [side, result] of Object.entries({ both: repoCase(repo, repo), reference: repoCase(repo, REPO), target: repoCase(REPO, repo) })) {
      expect({ vector: vector.name, side, code: result.code, repo: result.states.repo })
        .toEqual({ vector: vector.name, side, code: 2, repo: 'unknown' });
    }
    for (const [side, result] of Object.entries(branchCases(applyLookalike(vector, 'dev')))) {
      expect({ vector: vector.name, side, code: result.code, branch: result.states.branch })
        .toEqual({ vector: vector.name, side, code: 2, branch: 'unknown' });
    }
  }
  // ASCII case: repositories match by design, while a branch differing in case on one side is a mismatch.
  expect(repoCase(REPO.toUpperCase(), REPO).code).toBe(0);
  for (const [side, result] of Object.entries(branchCases('DEV')).slice(1)) {
    expect({ side, code: result.code, branch: result.states.branch }).toEqual({ side, code: 2, branch: 'fail' });
  }
}, SWEEP_TIMEOUT_MS);

// ---- Helper contract ----
test('output never echoes compared values', () => {
  const secret = { reference: reference('sentinel-branch-41', 'sentinel-owner/sentinel-repo'),
    target: { repo: 'sentinel-owner/sentinel-other', ref: 'sentinel-branch-42' }, forge: null };
  for (const input of [secret, { ...secret, target: { repo: 'sentinel-owner/sentinel-repo', pr: 7 }, forge: FORGE.stable('sentinel-base-43') }]) {
    for (const args of [['compare', '--input', '-', '--json'], ['compare', '--input', '-']]) {
      const result = run(args, input);
      expect(result.code).toBe(2);
      expect(`${result.stdout}${result.stderr}`).not.toContain('sentinel');
    }
  }
});

test('usage errors exit 1 with fixed messages that echo nothing', () => {
  const good = JSON.stringify({ reference: reference(), target: REF_TARGET });
  const path = `${dir}/good.json`;
  writeFileSync(path, good);
  expect(run(['compare', '--input', path, '--json']).code).toBe(0);
  const bad = [
    [[], good], [['check', '--input', '-'], good], [['compare'], good], [['compare', '--input'], good],
    [['compare', '--input', '-', '--sentinel-flag'], good], [['compare', '--input', '-', '--json', '--json'], good],
    [['compare', '--input', '-'], 'not json sentinel'], [['compare', '--input', '-'], '[1]'],
    [['compare', '--input', '-'], JSON.stringify({ reference: reference(), sentinelKey: 1 })],
    [['compare', '--input', '-'], 'x'.repeat(4 * 1024 * 1024 + 1)],
  ];
  for (const [args, input] of bad) {
    const result = run(args, input);
    expect({ args, code: result.code, stdout: result.stdout }).toEqual({ args, code: 1, stdout: '' });
    expect(result.stderr).toStartWith('handoff-check-consent error: ');
    expect(result.stderr).not.toContain('sentinel');
  }
});

test('--help exits 0 and documents flags, input, owners, effects and authority', () => {
  for (const args of [['--help'], ['compare', '--help']]) {
    const { code, stdout } = run(args);
    expect(code).toBe(0);
    for (const text of ['--input', '--json', 'reference', 'target', 'forge', 'pullRequest', 'recheck', 'hold-check', 'consent-ref',
      'strict-input', 'case-insensitive', 'caller owns the reads', 'no network', 'writes nothing', 'strict UTF-8',
      'grantsAuthority:false', 'never grants authority', 'exactly {repo, ref} or {repo, pr}', 'stableScope', ...TERMS]) {
      expect({ text, found: stdout.includes(text) }).toEqual({ text, found: true });
    }
  }
});

test('source pin: read-only owner imports, no collector summary fields and no regex literals', () => {
  const source = readFileSync(script, 'utf8');
  const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map(m => m[1]);
  expect(imports.sort()).toEqual(['./consent-ref.js', './forge-collect.js', './hold-check.js', './lib/strict-input.js', 'node:fs']);
  expect(source).toMatch(/import \{ stableScope \} from '\.\/forge-collect\.js'/);
  expect(source).toMatch(/import \{[^}]*\bvalidRefname\b[^}]*\} from '\.\/consent-ref\.js'/);
  expect(source).not.toMatch(/Bun\.spawn|fetch\(|writeFile|child_process|\bgh\b/);
  expect(source).not.toMatch(/\.(?:terms|blockers|firstState|reads|prFile)\b/);
  expect(source).not.toMatch(/(?:^|[=(,:;!&|?{}[\]]|\breturn)\s*\/(?![/*\s])(?:\\.|[^/\n\\])+\/[dgimsuy]*/m);
});

// ---- Input bytes must be strict UTF-8 with no byte order mark ----
test('raw bytes: invalid UTF-8 or a byte order mark exits 1 with a fixed message, even in an ignored field', () => {
  const good = { reference: { ...reference(), quote: 'QUOTE' }, target: REF_TARGET, forge: null };
  const bytes = (patch, at = 'QUOTE') => {
    const [head, tail] = JSON.stringify(good).split(at);
    return Buffer.concat([Buffer.from(head), Buffer.from(patch), Buffer.from(tail)]);
  };
  expect(run(['compare', '--input', '-'], bytes([0x51])).code).toBe(0);
  expect(run(['compare', '--input', '-'], bytes([0xc3, 0xa9])).code).toBe(0);
  const bad = {
    'stray 0xFF in the quote': bytes([0xff]),
    'overlong slash': bytes([0xc0, 0xaf]),
    'encoded surrogate': bytes([0xed, 0xa0, 0x80]),
    'truncated sequence': bytes([0xe2, 0x82]),
    'above U+10FFFF': bytes([0xf4, 0x90, 0x80, 0x80]),
    'byte order mark': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(good))]),
  };
  for (const [name, input] of Object.entries(bad)) {
    const path = `${dir}/raw-${name.replaceAll(' ', '-')}.json`;
    writeFileSync(path, input);
    for (const args of [['compare', '--input', '-', '--json'], ['compare', '--input', path]]) {
      const result = run(args, args.includes('-') ? input : undefined);
      expect({ name, code: result.code, stdout: result.stdout, stderr: result.stderr })
        .toEqual({ name, code: 1, stdout: '', stderr: 'handoff-check-consent error: input is not valid UTF-8\n' });
    }
  }
  // A bad byte inside an ignored forge field is still refused.
  const [head, tail] = JSON.stringify({ ...good, forge: { ...FORGE.stable('dev'), note: 'X' } }).split('"X"');
  expect(run(['compare', '--input', '-'], Buffer.concat([Buffer.from(`${head}"`), Buffer.from([0xff]), Buffer.from(`"${tail}`)])).code).toBe(1);
});

// ---- Part 2: the forge read is the saved pair, verified only by forge-collect's stableScope ----
const REPO_AXIS = { same: REPO, 'other case': REPO.toUpperCase(), different: 'other-owner/other-repo', absent: undefined };
const BRANCH_AXIS = { same: { ref: 'dev' }, different: { ref: 'main' }, absent: { pr: 7 }, null: { ref: null } };
const tableTarget = (r, b) => ({ ...(REPO_AXIS[r] === undefined ? {} : { repo: REPO_AXIS[r] }), ...BRANCH_AXIS[b] });
// The rule, row by row: owners first, a ref beside a read is unknown unless the verified base differs,
// and a pull request target needs a stable read of that same pull request in that same repository.
function tableExpect(r, b, f) {
  if (r === 'absent' || b === 'null') return { repo: 'unknown', branch: 'unknown' };
  const repo = r === 'different' ? 'fail' : 'pass';
  const verified = ['stable', 'conflicting'].includes(f);
  if (b === 'different') return { repo, branch: 'fail' };
  if (b === 'same') return { repo, branch: f === 'absent' ? 'pass' : 'unknown' };
  return { repo, branch: verified && r !== 'different' ? 'pass' : 'unknown' };
}
const ROWS = Object.keys(REPO_AXIS).flatMap(r => Object.keys(BRANCH_AXIS).flatMap(b => Object.keys(FORGE).map(f => [r, b, f])));

test('scope product table: every row matches the rule and only all-match rows pass', () => {
  const passing = [];
  for (const [r, b, f] of ROWS) {
    const { code, states } = fast({ reference: reference(), target: tableTarget(r, b), forge: FORGE[f]('dev') });
    const expected = tableExpect(r, b, f);
    expect({ row: [r, b, f], states }).toEqual({ row: [r, b, f], states: expected });
    const all = Object.values(expected).every(state => state === 'pass');
    expect({ row: [r, b, f], code }).toEqual({ row: [r, b, f], code: all ? 0 : 2 });
    if (code === 0) passing.push([r, b, f].join(' | '));
  }
  expect(ROWS.length).toBe(64);
  expect(passing.sort()).toEqual([
    'other case | absent | conflicting', 'other case | absent | stable', 'other case | same | absent',
    'same | absent | conflicting', 'same | absent | stable', 'same | same | absent',
  ]);
}, SWEEP_TIMEOUT_MS);

test('A read of PR 5, or of another repository, never verifies target PR 7', () => {
  expect(compare({ reference: reference(), target: PR_TARGET, forge: FORGE.stable('dev') }).code).toBe(0);
  const other = 'other-owner/other-repo';
  const cases = {
    'PR 5': pair({ number: 5 }),
    'PR 5 in the url only': pair({ url: `https://github.com/${REPO}/pull/5` }),
    'another repository': pair({}, {}, other),
    'another repository in the url only': pair({ url: `https://github.com/${other}/pull/7` }),
    'first read of PR 5': { pullRequest: gqlRead({ number: 5 }), recheck: gqlRead() },
    're-read of another repository': { pullRequest: gqlRead(), recheck: gqlRead({}, other) },
  };
  for (const [name, forge] of Object.entries(cases)) {
    const result = compare({ reference: reference(), target: PR_TARGET, forge });
    expect({ name, code: result.code, branch: result.states.branch }).toEqual({ name, code: 2, branch: 'unknown' });
  }
  // The read of PR 5 does verify PR 5, so the request decides, not the read.
  expect(compare({ reference: reference(), target: { repo: REPO, pr: 5 }, forge: pair({ number: 5 }) }).code).toBe(0);
});

test('forge base: only a base every branch owner accepts verifies the pull request', () => {
  const values = ['HEAD', 'FETCH_HEAD', 'refs/tags/v1', 'heads/dev', ...BAD_BRANCHES, ...LOOKALIKES.map(v => applyLookalike(v, 'dev'))];
  for (const value of values) {
    for (const [side, input] of Object.entries({
      'every side': { reference: reference(value), target: PR_TARGET, forge: FORGE.stable(value) },
      'forge base only': { reference: reference(), target: PR_TARGET, forge: FORGE.stable(value) },
    })) {
      const { code, states } = fast(input);
      expect({ value, side, code, branch: states.branch }).toEqual({ value, side, code: 2, branch: 'unknown' });
    }
  }
  expect(fast({ reference: reference('a'.repeat(200)), target: PR_TARGET, forge: FORGE.stable('a'.repeat(200)) }).code).toBe(0);
}, SWEEP_TIMEOUT_MS);

// Forge-path mutation sweep over every path of the passing read: a change to one read, or an identity or base
// change to both, never passes. The same harmless change to both reads (head, mergeability or state) still verifies.
function readPaths(value, prefix = '') {
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return [path, ...readPaths(inner, path)];
  });
}
const FORGE_PATHS = ['', ...readPaths(FORGE.stable('dev').pullRequest)];
const OTHER_VALUES = { 'data.repository.nameWithOwner': 'other-owner/other-repo', 'data.repository.pullRequest.number': 5,
  'data.repository.pullRequest.url': `https://github.com/${REPO}/pull/5`, 'data.repository.pullRequest.baseRefName': 'main',
  'data.repository.pullRequest.headRefOid': 'c'.repeat(40), 'data.repository.pullRequest.mergeable': 'CONFLICTING',
  'data.repository.pullRequest.state': 'CLOSED' };
const READ_PATH_COUNT = 50;
const HARMLESS_BOTH = ['data.repository.pullRequest.headRefOid', 'data.repository.pullRequest.mergeable', 'data.repository.pullRequest.state'];
const IDENTITY_PATHS = ['data', 'data.repository', 'data.repository.nameWithOwner', 'data.repository.pullRequest',
  'data.repository.pullRequest.number', 'data.repository.pullRequest.url', 'data.repository.pullRequest.baseRefName'];
function mutateRead(read, path, value) {
  if (path === '') return value;
  return mutate({ read }, `read.${path}`, value).read;
}

test('forge mutation sweep: no read mutant is more permissive than the collector', () => {
  const base = { reference: reference(), target: PR_TARGET, forge: FORGE.stable('dev') };
  expect(fast(base).code).toBe(0);
  let total = 0;
  for (const path of FORGE_PATHS) {
    const values = [...WRONG, ...(path in OTHER_VALUES ? [OTHER_VALUES[path]] : [])];
    for (const value of values) {
      for (const which of ['pullRequest', 'recheck', 'both']) {
        const forge = structuredClone(base.forge);
        for (const key of which === 'both' ? ['pullRequest', 'recheck'] : [which]) forge[key] = mutateRead(forge[key], path, value);
        // A value equal to the original (such as number 7 on PR 7) is not a mutant.
        if (JSON.stringify(forge) === JSON.stringify(base.forge)) continue;
        const { code } = fast({ ...base, forge });
        const pass = code === 0;
        // The collector is the oracle: a mutant passes exactly when stableScope still verifies base dev.
        const verified = forgeCollect.stableScope(forge, { repo: REPO, number: 7 })?.baseRefName === 'dev';
        expect({ path, value, which, pass }).toEqual({ path, value, which, pass: verified });
        // Independent of the oracle: one changed read, or an identity or base change, never verifies.
        if (which !== 'both' || IDENTITY_PATHS.includes(path) || path === '') {
          expect({ path, value, which, pass }).toEqual({ path, value, which, pass: false });
        }
        if (which === 'both' && HARMLESS_BOTH.includes(path) && value === OTHER_VALUES[path]) {
          expect({ path, value, which, pass }).toEqual({ path, value, which, pass: true });
        }
        total++;
      }
    }
  }
  // Every path of the read is swept (the whole read plus 49 nested paths), including ones no identity rule names.
  expect(FORGE_PATHS).toContain('data.repository.pullRequest.isDraft');
  expect(FORGE_PATHS).toContain('data.repository.pullRequest.commits.nodes.0.commit.statusCheckRollup.contexts.nodes.0.conclusion');
  expect(FORGE_PATHS.length).toBe(READ_PATH_COUNT);
  // Swapped reads of two different snapshots never verify.
  const swapped = { pullRequest: gqlRead({ baseRefName: 'main' }), recheck: gqlRead({ baseRefName: 'dev' }) };
  expect(fast({ ...base, forge: swapped }).states.branch).toBe('unknown');
  expect(total).toBeGreaterThan(900);
}, SWEEP_TIMEOUT_MS);

// ---- Review round 3: hostile failure markers stay unknown instead of throwing ----
// JSON can carry objects whose string conversion throws; JSON cannot carry real symbols, so these are the shapes.
const HOSTILE = [{ toString: 0 }, { valueOf: 0 }, { toString: 0, valueOf: 0 }, { toString: null, valueOf: null },
  { toString: {} }, { 'Symbol(Symbol.toPrimitive)': 0, toString: 0 }, { '@@toPrimitive': 0, toString: [] }];
const hostileForges = () => ['pullRequest', 'recheck'].flatMap(which => ['unavailable', 'httpStatus'].flatMap(field =>
  HOSTILE.map(value => {
    const forge = { pullRequest: gqlRead(), recheck: gqlRead() };
    forge[which] = field === 'unavailable' ? { unavailable: value } : { ...gqlRead(), httpStatus: value };
    return { name: `${which}.${field} = ${JSON.stringify(value)}`, forge };
  })));

test('hostile forge markers: the CLI exits 2 with full terms and the branch unknown', () => {
  const trigger = { pullRequest: { unavailable: { toString: 0 } }, recheck: null };
  for (const { name, forge } of [{ name: 'review trigger', forge: trigger }, ...hostileForges()]) {
    const result = compare({ reference: reference(), target: PR_TARGET, forge });
    expect({ name, code: result.code, states: result.states, stderr: result.stderr })
      .toEqual({ name, code: 2, states: { repo: 'pass', branch: 'unknown' }, stderr: '' });
  }
});

test('hostile forge markers: the exported compare returns unknown instead of throwing', () => {
  for (const { name, forge } of hostileForges()) {
    let terms;
    expect(() => { terms = compareScope({ reference: reference(), target: PR_TARGET, forge }); }).not.toThrow();
    expect({ name, states: terms.map(t => [t.term, t.state]) }).toEqual({ name, states: [['repo', 'pass'], ['branch', 'unknown']] });
  }
});
