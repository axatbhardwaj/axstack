import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { collect } from '../../skills/axstack/scripts/forge-collect.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/handoff-check-consent.js`;
const TERMS = ['repo', 'branch'];
const REPO = 'sample-dev/sample-repo';
const dir = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/handoff-consent-`);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(args, input) {
  const child = Bun.spawnSync([process.execPath, '--no-env-file', script, ...args], {
    cwd: dir, stdin: input === undefined ? 'ignore'
      : Buffer.isBuffer(input) ? input : Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)),
  });
  return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}

function compare(input) {
  const result = run(['compare', '--input', '-', '--json'], input);
  const out = result.code === 1 ? null : JSON.parse(result.stdout);
  const states = out ? Object.fromEntries(out.terms.map(t => [t.term, t.state])) : null;
  return { ...result, out, states };
}

const reference = (target = 'dev', repo = REPO) => ({
  action: 'merge', repo, target, quote: `You may merge ${repo} into ${target} without asking again.`,
  source: { threadId: 'thread-owner-1', messageId: 'msg-2' },
});

// Forge reads are real forge-collect output built from synthetic GraphQL snapshots.
const HEAD = 'a'.repeat(40);
const page = nodes => ({ pageInfo: { hasNextPage: false }, nodes });
const pullRequest = (change = {}) => ({
  number: 7, headRefOid: HEAD, baseRefOid: 'b'.repeat(40), baseRefName: 'dev', body: 'Synthetic change.',
  state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED',
  isMergeQueueEnabled: false, autoMergeRequest: null, mergeQueueEntry: null, reviewRequests: page([]), reviews: page([]),
  comments: page([]), reviewThreads: page([]),
  commits: { nodes: [{ commit: { oid: HEAD, statusCheckRollup: { contexts: page([
    { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }]) } } }] },
  ...change,
});
const gql = pr => ({ data: { repository: { pullRequest: pr } } });
function forgeRead(first = {}, second = first) {
  const result = collect({ pullRequest: gql(pullRequest(first)), recheck: second && gql(pullRequest(second)) });
  return { schemaVersion: 1, tool: 'forge-collect', mode: 'collect', ...result, grantsAuthority: false };
}
const CONFLICT = { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' };
const FORGE = {
  stable: base => forgeRead({ baseRefName: base }),
  unstable: base => forgeRead({ baseRefName: base }, { baseRefName: base, mergeStateStatus: 'BLOCKED' }),
  conflicting: base => forgeRead({ baseRefName: base, ...CONFLICT }),
  absent: () => null,
};

// ---- Scope product table: repo x branch x forge. Only all-match rows pass. ----
const REPO_AXIS = { same: REPO, 'other case': REPO.toUpperCase(), different: 'other-owner/other-repo', absent: undefined };
const BRANCH_AXIS = { same: { ref: 'dev' }, different: { ref: 'main' }, absent: { pr: 7 }, null: { ref: null } };
const target = (repoKey, branchKey) => {
  const repo = REPO_AXIS[repoKey];
  return { ...(repo === undefined ? {} : { repo }), ...BRANCH_AXIS[branchKey] };
};
// The rule: each axis fails on a mismatch, else is unknown when any source is unverified or none exists.
const REPO_STATE = { same: 'pass', 'other case': 'pass', different: 'fail', absent: 'unknown' };
const TYPED_STATE = { same: ['pass'], different: ['fail'], absent: [], null: ['unknown'] };
const FORGE_STATE = { stable: ['pass'], conflicting: ['pass'], unstable: ['unknown'], absent: [] };
const combine = states => (states.includes('fail') ? 'fail' : !states.length || states.includes('unknown') ? 'unknown' : 'pass');
const ROWS = Object.keys(REPO_AXIS).flatMap(r => Object.keys(BRANCH_AXIS).flatMap(b => Object.keys(FORGE).map(f => [r, b, f])));

test('scope product table: every row matches the rule and only all-match rows pass', () => {
  const passing = [];
  for (const [r, b, f] of ROWS) {
    const { code, states } = compare({ reference: reference(), target: target(r, b), forge: FORGE[f]('dev') });
    // A target without its repo is not a typed scope, so neither axis reads it.
    const branch = r === 'absent' ? 'unknown' : combine([...TYPED_STATE[b], ...FORGE_STATE[f]]);
    const expected = { repo: REPO_STATE[r], branch };
    expect({ row: [r, b, f], states }).toEqual({ row: [r, b, f], states: expected });
    expect({ row: [r, b, f], code }).toEqual({ row: [r, b, f], code: combine(Object.values(expected)) === 'pass' ? 0 : 2 });
    if (code === 0) passing.push([r, b, f].join(' | '));
  }
  expect(ROWS.length).toBe(64);
  expect(passing.sort()).toEqual([
    'other case | absent | conflicting', 'other case | absent | stable', 'other case | same | absent',
    'other case | same | conflicting', 'other case | same | stable', 'same | absent | conflicting',
    'same | absent | stable', 'same | same | absent', 'same | same | conflicting', 'same | same | stable',
  ]);
});

// ---- One named test per acceptance check ----
test('Consent for dev fails when the verified base is main, including on a conflicting PR', () => {
  for (const forge of [FORGE.stable('main'), FORGE.conflicting('main')]) {
    const result = compare({ reference: reference('dev'), target: { repo: REPO, pr: 7 }, forge });
    expect(result.code).toBe(2);
    expect(result.states).toEqual({ repo: 'pass', branch: 'fail' });
    expect(result.out.terms[1].evidence.comparison).toBe('mismatch');
  }
  expect(compare({ reference: reference('dev'), target: { repo: REPO, ref: 'main' }, forge: null }).states.branch).toBe('fail');
  // A typed ref and a forge base that disagree are a mismatch, never a pass.
  const mixed = compare({ reference: reference('dev'), target: { repo: REPO, ref: 'dev' }, forge: FORGE.stable('main') });
  expect([mixed.code, mixed.states.branch]).toEqual([2, 'fail']);
});

test('A null ref, a path-only target or an unverified forge read leaves consent unknown', () => {
  const failedRecheck = { ...FORGE.stable('dev') };
  const unread = forgeRead({ baseRefName: 'dev' }, null);
  const malformed = forgeRead({ baseRefName: 'dev', reviewDecision: 5 });
  const badBase = forgeRead({ baseRefName: 'dev..x' });
  const cases = {
    'null ref': [{ repo: REPO, ref: null }, null],
    'invalid ref': [{ repo: REPO, ref: 'dev/' }, null],
    'path-only target': [{ repo: REPO, path: 'README.md' }, FORGE.stable('dev')],
    'run target': [{ repo: REPO, runId: 9 }, FORGE.stable('dev')],
    'null target': [null, FORGE.stable('dev')],
    'PR without a read': [{ repo: REPO, pr: 7 }, null],
    'unstable read': [{ repo: REPO, pr: 7 }, FORGE.unstable('dev')],
    'failed re-read': [{ repo: REPO, pr: 7 }, unread],
    'failed first read': [{ repo: REPO, pr: 7 }, { ...failedRecheck, reads: { pullRequest: 'HTTP 502', recheck: null } }],
    'malformed read': [{ repo: REPO, pr: 7 }, malformed],
    'invalid base refname': [{ repo: REPO, pr: 7 }, badBase],
    'not a forge read': [{ repo: REPO, pr: 7 }, { ...failedRecheck, tool: 'pr-gate' }],
    'forge read is not an object': [{ repo: REPO, pr: 7 }, 'dev'],
  };
  for (const [name, [scope, forge]] of Object.entries(cases)) {
    const result = compare({ reference: reference(), target: scope, forge });
    expect({ name, code: result.code, branch: result.states?.branch }).toEqual({ name, code: 2, branch: 'unknown' });
  }
  // A malformed reference is incomparable, not a mismatch.
  const noRef = compare({ reference: { ...reference(), target: null, repo: 'not a repo' }, target: { repo: REPO, ref: 'dev' }, forge: null });
  expect([noRef.code, noRef.states]).toEqual([2, { repo: 'unknown', branch: 'unknown' }]);
  expect(compare({ target: { repo: REPO, ref: 'dev' } }).states).toEqual({ repo: 'unknown', branch: 'unknown' });
});

test('Consent passes only when repository and branch both match a verified scope, and stays evidence only', () => {
  for (const [scope, forge] of [[{ repo: REPO, ref: 'dev' }, null], [{ repo: REPO.toUpperCase(), pr: 7 }, FORGE.stable('dev')]]) {
    const { code, out } = compare({ reference: reference(), target: scope, forge });
    expect(code).toBe(0);
    expect(out).toMatchObject({ schemaVersion: 1, tool: 'handoff-check-consent', mode: 'compare', grantsAuthority: false,
      note: 'evidence only, never a grant' });
    expect(out.terms.map(t => [t.term, t.state, t.evidence.comparison])).toEqual([['repo', 'pass', 'match'], ['branch', 'pass', 'match']]);
  }
  // Branch names compare exactly: git refs are case sensitive.
  expect(compare({ reference: reference(), target: { repo: REPO, ref: 'Dev' } }).states.branch).toBe('fail');
  const text = run(['compare', '--input', '-'], { reference: reference(), target: { repo: REPO, ref: 'dev' }, forge: null });
  expect(text.code).toBe(0);
  expect(text.stdout).toMatch(/^repo pass \{.*\}\nbranch pass \{.*\}\nevidence only, never a grant\ngrantsAuthority false\n$/);
});

test('false success: a matching repository never passes while the branch was never verified', () => {
  for (const [scope, forge] of [[{ repo: REPO, pr: 7 }, null], [{ repo: REPO, pr: 7 }, FORGE.unstable('dev')],
    [{ repo: REPO }, null], [{ repo: REPO, path: 'dev' }, FORGE.stable('dev')], [{ repo: REPO, ref: 'dev', pr: 7 }, FORGE.stable('dev')]]) {
    const { code, states } = compare({ reference: reference(), target: scope, forge });
    expect({ scope, code, branch: states.branch }).toEqual({ scope, code: 2, branch: 'unknown' });
  }
});

// ---- Helper contract ----
test('output never echoes compared values', () => {
  const secret = { reference: reference('sentinel-branch-41', 'sentinel-owner/sentinel-repo'),
    target: { repo: 'sentinel-owner/sentinel-other', ref: 'sentinel-branch-42' }, forge: forgeRead({ baseRefName: 'sentinel-base-43' }) };
  for (const args of [['compare', '--input', '-', '--json'], ['compare', '--input', '-']]) {
    const result = run(args, secret);
    expect(result.code).toBe(2);
    expect(`${result.stdout}${result.stderr}`).not.toContain('sentinel');
  }
});

test('usage errors exit 1 with fixed messages that echo nothing', () => {
  const good = JSON.stringify({ reference: reference(), target: { repo: REPO, ref: 'dev' } });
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

test('--help exits 0 and documents flags, input, freshness, effects and authority', () => {
  for (const args of [['--help'], ['compare', '--help']]) {
    const { code, stdout } = run(args);
    expect(code).toBe(0);
    for (const text of ['--input', '--json', 'reference', 'target', 'forge', 'stable', 'firstState', 'malformed',
      'case-insensitive', 'no network', 'writes nothing', 'grantsAuthority:false', 'never grants authority', ...TERMS]) {
      expect(stdout).toContain(text);
    }
  }
});

test('the helper is read-only and reuses consent-ref refname validation', () => {
  const source = readFileSync(script, 'utf8');
  const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map(m => m[1]);
  expect(imports.sort()).toEqual(['./consent-ref.js', './forge-collect.js', './lib/strict-input.js', 'node:fs']);
  expect(source).toMatch(/import \{[^}]*\bvalidRefname\b[^}]*\} from '\.\/consent-ref\.js'/);
  expect(source).not.toMatch(/Bun\.spawn|fetch\(|writeFile|child_process|\bgh\b/);
});

// ---- Review round 1: forge evidence must be forge-collect's complete term set ----
const PR_TARGET = { repo: REPO, pr: 7 };
const withTerms = (forge, terms) => ({ ...forge, terms, blockers: terms.filter(t => ['fail', 'unknown'].includes(t.state)).map(t => t.term) });
const branchOf = forge => compare({ reference: reference(), target: PR_TARGET, forge });

test('forge read: a removed malformed term or a duplicate head-base never passes', () => {
  const malformed = forgeRead({ baseRefName: 'dev', reviewDecision: 5 });
  expect(branchOf(malformed).states.branch).toBe('unknown');
  const stripped = withTerms(malformed, malformed.terms.filter(t => t.term !== 'reviews'));
  expect([branchOf(stripped).code, branchOf(stripped).states.branch]).toEqual([2, 'unknown']);
  const genuine = FORGE.stable('main');
  const forged = { ...genuine.terms[1], evidence: { ...genuine.terms[1].evidence, baseRefName: 'dev' } };
  const prepended = withTerms(genuine, [forged, ...genuine.terms]);
  expect([branchOf(prepended).code, branchOf(prepended).states.branch]).toEqual([2, 'unknown']);
});

test('forge read: missing, duplicate, reordered, extra or misshapen terms leave the branch unknown', () => {
  const { terms } = FORGE.stable('dev');
  expect(branchOf(withTerms(FORGE.stable('dev'), terms)).code).toBe(0);
  const cases = {
    missing: terms.slice(0, -1),
    'missing head-base': terms.filter(t => t.term !== 'head-base'),
    duplicate: [...terms, terms[2]],
    'duplicate head-base last': [...terms, terms[1]],
    reordered: [terms[1], terms[0], ...terms.slice(2)],
    extra: [...terms, { term: 'extra', state: 'pass', evidence: {} }],
    'bad state': terms.map((t, i) => (i === 3 ? { ...t, state: 'maybe' } : t)),
    'extra key': terms.map((t, i) => (i === 3 ? { ...t, grantsAuthority: true } : t)),
    'evidence not an object': terms.map((t, i) => (i === 3 ? { ...t, evidence: [] } : t)),
    'term not an object': terms.map((t, i) => (i === 3 ? 'reviews' : t)),
  };
  for (const [name, list] of Object.entries(cases)) {
    const result = branchOf(withTerms(FORGE.stable('dev'), list));
    expect({ name, code: result.code, branch: result.states.branch }).toEqual({ name, code: 2, branch: 'unknown' });
  }
  // Blockers must agree with the terms, so a read cannot hide a failing term from its blocker list.
  const hidden = { ...FORGE.conflicting('dev'), blockers: [] };
  expect(branchOf(hidden).states.branch).toBe('unknown');
  // Stable conflicting pull requests still verify their base.
  expect(branchOf(FORGE.conflicting('dev')).code).toBe(0);
  expect(run(['--help']).stdout).toContain('complete term set');
});

// ---- Review round 1: only exact {repo, ref} or {repo, pr} targets carry a branch ----
test('target: mixed shapes, extra keys and invalid values leave the scope unknown', () => {
  const stable = FORGE.stable('dev');
  const mixed = [
    [{ repo: REPO, path: 'README.md', ref: 'dev' }, null], [{ repo: REPO, runId: 9, pr: 7 }, stable],
    [{ repo: REPO, ref: 'dev', pr: 7 }, stable], [{ repo: REPO, ref: 'dev', extra: 1 }, null],
    [{ repo: REPO, pr: 7, note: 'x' }, stable], [{ repo: REPO, ref: 'dev', path: 'dev' }, stable],
  ];
  for (const [scope, forge] of mixed) {
    const { code, states } = compare({ reference: reference(), target: scope, forge });
    expect({ scope, code, states }).toEqual({ scope, code: 2, states: { repo: 'unknown', branch: 'unknown' } });
  }
  const invalid = [
    ...[0, -1, 1.5, '7', 2 ** 53, null, true, [7]].map(pr => [{ repo: REPO, pr }, stable]),
    ...[5, ['dev'], {}, null, true].map(ref => [{ repo: REPO, ref }, null]),
  ];
  for (const [scope, forge] of invalid) {
    const { code, states } = compare({ reference: reference(), target: scope, forge });
    expect({ scope, code, states }).toEqual({ scope, code: 2, states: { repo: 'pass', branch: 'unknown' } });
  }
  expect(run(['--help']).stdout).toContain('exactly {repo, ref} or {repo, pr}');
});

// ---- Review round 1: strict repository and branch grammar on every side ----
const repoCase = (ref, tgt) => compare({ reference: reference('dev', ref), target: { repo: tgt, ref: 'dev' }, forge: null });
const branchCases = value => ({
  'every side, typed ref': compare({ reference: reference(value), target: { repo: REPO, ref: value }, forge: FORGE.stable(value) }),
  'every side, pr': compare({ reference: reference(value), target: PR_TARGET, forge: FORGE.stable(value) }),
  'reference only': compare({ reference: reference(value), target: { repo: REPO, ref: 'dev' }, forge: null }),
  'typed ref only': compare({ reference: reference(), target: { repo: REPO, ref: value }, forge: null }),
  'forge base only': compare({ reference: reference(), target: PR_TARGET, forge: FORGE.stable(value) }),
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
  const badBranches = ['-dev', '_dev', 'a'.repeat(201), 'dev/', '/dev', 'dev.', '.dev', 'a/.b', 'dev.lock', 'a/b.lock/c',
    'a//b', 'a..b', 'a@{b', 'de v', 'dev~1', 'dev^', 'de:v', 'de\\v', 'dev*'];
  for (const bad of badBranches) {
    for (const [name, result] of Object.entries(branchCases(bad))) {
      expect({ bad, name, code: result.code, branch: result.states.branch }).toEqual({ bad, name, code: 2, branch: 'unknown' });
    }
  }
  // The grammar bounds are inclusive.
  const longRepo = `${'a'.repeat(39)}/${'b'.repeat(100)}`;
  expect(repoCase(longRepo, longRepo.toUpperCase()).code).toBe(0);
  expect(repoCase('a-b-c/x-y.z', 'a-b-c/x-y.z').code).toBe(0);
  // Dot-led and underscore-led names are valid GitHub names, so they compare as values rather than staying unknown.
  for (const valid of ['octo/.github', 'owner/_private']) expect(repoCase(valid, REPO).states.repo).toBe('fail');
  for (const result of Object.values(branchCases('a'.repeat(200))).slice(0, 2)) expect(result.code).toBe(0);
  expect(run(['--help']).stdout).toContain('never trimmed, case-folded, decoded or normalised');
});

// Look-alike vectors, kept local until the shared strict-input fixtures merge.
const LOOKALIKES = [
  { name: 'zero-width space', suffix: '\u200b' }, { name: 'zero-width joiner', suffix: '\u200d' },
  { name: 'word joiner', suffix: '\u2060' }, { name: 'soft hyphen', suffix: '\u00ad' }, { name: 'right-to-left mark', suffix: '\u200f' },
  { name: 'variation selector', suffix: '\ufe0f' }, { name: 'combining acute', suffix: '\u0301' },
  { name: 'byte order mark', suffix: '\ufeff' }, { name: 'no-break space', suffix: '\u00a0' },
  { name: 'full-width e', replace: ['e', '\uff45'] }, { name: 'Cyrillic e', replace: ['e', '\u0435'] },
  { name: 'replacement character', suffix: '\ufffd' }, { name: 'lone surrogate', suffix: '\ud800' },
  { name: 'percent-escape', replace: ['e', '%65'] }, { name: 'case', upper: true },
];
const apply = (value, v) => (v.upper ? value.toUpperCase() : v.replace ? value.replace(...v.replace) : `${value}${v.suffix}`);

test('look-alike sweep: no repository or branch variant on any side passes', () => {
  for (const vector of LOOKALIKES) {
    const repo = apply(REPO, vector);
    const repoResults = { both: repoCase(repo, repo), reference: repoCase(repo, REPO), target: repoCase(REPO, repo) };
    for (const [side, result] of Object.entries(repoResults)) {
      // Repositories compare case-insensitively by design, so only the case vector may match there.
      const want = vector.upper ? 0 : 2;
      expect({ vector: vector.name, side, code: result.code }).toEqual({ vector: vector.name, side, code: want });
    }
    for (const [side, result] of Object.entries(branchCases(apply('dev', vector)))) {
      // An upper-case branch on every side is another valid branch, so the case vector is judged one side at a time.
      if (vector.upper && side.startsWith('every side')) continue;
      const want = vector.upper ? 'fail' : 'unknown';
      expect({ vector: vector.name, side, code: result.code, branch: result.states.branch })
        .toEqual({ vector: vector.name, side, code: 2, branch: want });
    }
  }
});

// ---- Review round 1: input bytes must be strict UTF-8 with no byte order mark ----
test('raw bytes: invalid UTF-8 or a byte order mark exits 1 with a fixed message, even in an ignored field', () => {
  const good = { reference: { ...reference(), quote: 'QUOTE' }, target: { repo: REPO, ref: 'dev' }, forge: null };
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
  expect(run(['--help']).stdout).toContain('strict UTF-8');
});
