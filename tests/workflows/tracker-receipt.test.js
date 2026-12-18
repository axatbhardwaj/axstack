import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';

const script = `${import.meta.dir}/../../skills/axstack/scripts/tracker-receipt.js`;
const NOW = '2026-12-18T12:00:00Z';
const TERMS = ['system', 'account', 'item', 'fresh', 'complete'];
const SECRET = 'SECRET-SENTINEL-77';
const NOTION_ID = '0123abcd0123456789ab0123456789ab';
const dir = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/tracker-receipt-`);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(args, input) {
  const child = Bun.spawnSync([process.execPath, '--no-env-file', script, ...args], {
    stdin: input === undefined ? 'ignore' : Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)),
  });
  return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}

const LINEAR = 'linear:example/ABC-12';
const GITHUB = 'github:sample-dev/sample-repo#7';
function check(receipt, expectId = LINEAR, extra = []) {
  const result = run(['check', '--input', '-', '--now', NOW, '--expect', expectId, '--json', ...extra], receipt);
  const out = result.code === 1 ? null : JSON.parse(result.stdout);
  const states = out ? Object.fromEntries(out.terms.map(t => [t.term, t.state])) : null;
  return { ...result, out, states };
}

const work = (patch = {}) => ({
  system: 'linear', via: 'executor', account: 'work-bot@example.test', scope: 'work',
  item: { id: 'ABC-12', url: 'https://linear.app/example/issue/ABC-12/sample-task', updatedAt: '2026-12-18T11:50:00Z' },
  readAt: '2026-12-18T11:55:00Z', complete: true, links: ['https://linear.app/example/issue/ABC-12/sample-task'],
  ...patch,
});
const personal = (patch = {}) => ({
  system: 'github', via: 'gh', account: 'sample-dev', scope: 'personal',
  item: { id: '7', url: 'https://github.com/sample-dev/sample-repo/issues/7', updatedAt: '2026-12-18T11:00:00Z' },
  readAt: '2026-12-18T11:59:00Z', complete: true, links: ['https://github.com/sample-dev/sample-repo/issues/7'],
  ...patch,
});
const notion = (url, id = NOTION_ID) => work({ system: 'notion', item: { id, url, updatedAt: '2026-12-18T11:00:00Z' } });
const withItem = (base, patch) => ({ ...base, item: { ...base.item, ...patch } });

function expectNoPass(result) {
  expect(result.code).not.toBe(0);
  expect(result.stdout + result.stderr).not.toContain(SECRET);
}

test('help documents flags, closed schema, grammars, times, effects and no authority', () => {
  const { code, stdout } = run(['--help']);
  expect(code).toBe(0);
  for (const word of ['check', '--input', '--now', '--max-age-seconds', '900', '86400', '--account', '--expect',
    'github:<owner>/<repo>#<number>', 'linear:<workspace>/<TEAM-123>', 'notion:<page id>', '--json', 'RFC 3339',
    'closed', 'userinfo', 'writes nothing', 'never grants authority', 'at most three fraction digits']) {
    expect(stdout).toContain(word);
  }
  expect(stdout).toContain(TERMS.join(', '));
});

test('a fresh complete work receipt via Executor passes with ordered terms', () => {
  const { code, out } = check(work(), LINEAR, ['--account', 'work=work-bot@example.test']);
  expect(code).toBe(0);
  expect(out).toMatchObject({ schemaVersion: 1, tool: 'tracker-receipt', mode: 'check', grantsAuthority: false });
  expect(out.terms.map(t => t.term)).toEqual(TERMS);
  expect(out.terms.every(t => t.state === 'pass')).toBe(true);
});

test('valid GitHub, Linear and Notion routes pass', () => {
  for (const url of ['https://github.com/sample-dev/sample-repo/pull/7', 'https://github.com/Sample-Dev/Sample-Repo/discussions/7/']) {
    expect(check(withItem(personal(), { url }), GITHUB).code).toBe(0);
  }
  expect(check(withItem(work(), { url: 'https://linear.app/example/issue/ABC-12' })).code).toBe(0);
  const dashed = '0123abcd-0123-4567-89ab-0123456789ab';
  for (const [url, id, expectId] of [
    [`https://www.notion.so/example/Sample-Page-${NOTION_ID}`, dashed, `notion:${NOTION_ID}`],
    [`https://example-space.notion.site/Sample-Page-${NOTION_ID}`, NOTION_ID, `notion:${dashed}`],
    [`https://www.notion.so/${dashed}`, NOTION_ID, `notion:${NOTION_ID}`],
    [`https://www.notion.so/${NOTION_ID}/`, NOTION_ID, `notion:${NOTION_ID}`],
  ]) expect(check(notion(url, id), expectId).code).toBe(0);
});

test('wrong-system receipts exit 2', () => {
  for (const [receipt, expectId] of [
    [work({ system: 'github', item: personal().item, links: personal().links }), GITHUB],
    [work({ via: 'gh' }), LINEAR],
    [personal({ system: 'linear', via: 'executor', item: work().item, links: work().links }), LINEAR],
    [personal({ via: 'executor' }), GITHUB],
    [work({ scope: 'shared' }), LINEAR],
    [work({ system: 'jira' }), LINEAR],
  ]) {
    const result = check(receipt, expectId);
    expect(result.code).toBe(2);
    expect(result.states.system).toBe('fail');
  }
});

test('accounts: another account fails, blank fails, missing or undeclared scope is unknown', () => {
  const declared = ['--account', 'work=work-bot@example.test'];
  expect(check(work({ account: 'other-bot@example.test' }), LINEAR, declared).states.account).toBe('fail');
  expect(check(work({ account: 'Work-Bot@Example.test' }), LINEAR, declared).states.account).toBe('pass');
  expect(check(work({ account: '  ' })).states.account).toBe('fail');
  expect(check(work({ account: undefined })).states.account).toBe('unknown');
  const other = check(personal(), GITHUB, declared);
  expect(other.code).toBe(2);
  expect(other.states.account).toBe('unknown');
});

test('the item must equal the expected identity in the system URL grammar', () => {
  const rows = [
    [withItem(personal(), { url: 'https://github.com/other-dev/other-repo/issues/7' }), GITHUB],
    [personal(), 'github:sample-dev/sample-repo#8'],
    [personal(), 'github:other-dev/sample-repo#7'],
    [withItem(personal(), { url: 'https://github.com/sample-dev/sample-repo-7/issues/8' }), GITHUB],
    [withItem(personal(), { url: 'https://github.com/sample-dev/sample-repo/commit/7' }), GITHUB],
    [withItem(personal(), { url: 'https://github.com/sample-dev/sample-repo/pull/7/files' }), GITHUB],
    [withItem(personal(), { url: 'https://github.com/sample-dev/sample-repo/issues/07' }), GITHUB],
    [withItem(personal(), { id: '#7' }), GITHUB],
    [withItem(personal(), { url: 'https://example.test/sample-dev/sample-repo/issues/7' }), GITHUB],
    [withItem(personal(), { url: 'http://github.com/sample-dev/sample-repo/issues/7' }), GITHUB],
    [withItem(work(), { url: 'https://linear.app/example/issue/ABC-13/followup-to-abc-12' }), LINEAR],
    [withItem(work(), { url: 'https://linear.app/example/project/ABC-12' }), LINEAR],
    [withItem(work(), { id: 'abc-12' }), LINEAR],
    [work(), 'linear:other/ABC-12'],
    [work(), GITHUB],
    [notion(`https://www.notion.so/example/Sample-Page-${NOTION_ID}`), `notion:${'f'.repeat(32)}`],
    [notion(`https://www.notion.so/example/${NOTION_ID}-tail`), `notion:${NOTION_ID}`],
  ];
  for (const [receipt, expectId] of rows) {
    const result = check(receipt, expectId);
    expectNoPass(result);
    expect(result.states.item).toBe('fail');
  }
});

test('mutation table: appended characters in the item URL never pass', () => {
  for (const suffix of ['+x', 'β', ',preview', '.x', ' ', '%20', '\n']) {
    expectNoPass(check(withItem(personal(), { url: `https://github.com/sample-dev/sample-repo/issues/7${suffix}` }), GITHUB));
    expectNoPass(check(withItem(work(), { url: `https://linear.app/example/issue/ABC-12${suffix}` })));
  }
});

test('a missing system or item leaves the item unknown', () => {
  expect(check(work({ system: undefined })).states).toMatchObject({ system: 'unknown', item: 'unknown' });
  expect(check(work({ item: undefined })).states.item).toBe('unknown');
});

test('stale, future or pre-update reads fail freshness', () => {
  const early = { ...work().item, updatedAt: '2026-12-18T11:00:00Z' };
  for (const patch of [
    { readAt: '2026-12-18T11:44:59Z', item: early },
    { readAt: '2026-12-18T12:00:01Z', item: early },
    { readAt: '2026-12-18T11:49:59Z' },
  ]) {
    const { code, states } = check(work(patch));
    expect(code).toBe(2);
    expect(states.fresh).toBe('fail');
  }
  expect(check(work({ readAt: '2026-12-18T11:45:00Z', item: early })).code).toBe(0);
  expect(check(work(), LINEAR, ['--max-age-seconds', '60']).states.fresh).toBe('fail');
});

test('link-less, incomplete or unsafe-link receipts exit 2', () => {
  for (const patch of [
    { links: [] }, { links: ['not a url'] }, { complete: false },
    { links: ['http://linear.app/example/issue/ABC-12'] },
    { links: [work().links[0], 'https://user:pw@linear.app/example/issue/ABC-12'] },
  ]) {
    const result = check(work(patch));
    expectNoPass(result);
    expect(result.states.complete).toBe('fail');
  }
  expect(check(work({ complete: undefined })).states.complete).toBe('unknown');
});

test('round 2: GitHub id "new" and a Notion word do not pass', () => {
  expectNoPass(check(withItem(personal(), { id: 'new', url: 'https://github.com/sample-dev/sample-repo/issues/new' }), GITHUB));
  expectNoPass(check(notion(`https://www.notion.so/example/Sample-Page-${NOTION_ID}`, 'page'), `notion:${NOTION_ID}`));
  expectNoPass(check(notion('https://www.notion.so/example/Sample-Page', 'page'), `notion:${NOTION_ID}`));
});

test('round 2: URL credentials, query and fragment secrets are never echoed', () => {
  const rows = [
    withItem(personal(), { url: `https://${SECRET}:x@github.com/sample-dev/sample-repo/issues/7` }),
    withItem(personal(), { url: `https://github.com/sample-dev/sample-repo/issues/7?token=${SECRET}#${SECRET}` }),
    withItem(personal(), { url: `not a url ${SECRET}` }),
    personal({ links: [`https://${SECRET}@github.com/sample-dev/sample-repo/issues/7`] }),
    personal({ links: [personal().links[0], `https://github.com/x?token=${SECRET}`] }),
  ];
  for (const receipt of rows) {
    for (const json of [true, false]) {
      const args = ['check', '--input', '-', '--now', NOW, '--expect', GITHUB, ...(json ? ['--json'] : [])];
      const result = run(args, receipt);
      expect(result.stdout + result.stderr).not.toContain(SECRET);
    }
  }
  expectNoPass(check(rows[0], GITHUB));
  expect(check(rows[0], GITHUB).states.item).toBe('fail');
});

test('round 2: wrong types are invalid input and never echoed', () => {
  const rows = [
    personal({ scope: ['personal'] }), personal({ system: ['github'] }), personal({ account: [SECRET] }),
    personal({ complete: 'true' }), personal({ links: SECRET }), personal({ links: [7] }),
    withItem(personal(), { id: 7 }), withItem(personal(), { url: [SECRET] }), personal({ readAt: 0 }),
    personal({ item: null }), personal({ extra: SECRET }), withItem(personal(), { extra: SECRET }),
  ];
  for (const receipt of rows) {
    const result = run(['check', '--input', '-', '--now', NOW, '--expect', GITHUB, '--json'], receipt);
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  }
});

test('round 2: non-ISO and impossible dates are rejected', () => {
  for (const readAt of ['2026-02-30T11:55:00Z', '2026-12-18 11:55:00Z', '2026-12-18T11:55:00', '2026-12-18t11:55:00z',
    '2026-12-18T24:00:00Z', '2026-12-18T11:55:60Z', 'yesterday']) {
    const result = check(work({ readAt }));
    expectNoPass(result);
    expect(result.states.fresh).toBe('unknown');
  }
  expect(check(withItem(work(), { updatedAt: '2025-02-29T00:00:00Z' })).states.fresh).toBe('unknown');
  for (const now of ['2026-02-30T00:00:00Z', '2026-12-18', 'now']) {
    expect(run(['check', '--input', '-', '--now', now, '--expect', LINEAR], work()).code).toBe(1);
  }
  expect(run(['check', '--input', '-', '--now', '2026-12-18T17:30:00+05:30', '--expect', LINEAR], work()).code).toBe(0);
});

test('round 3: only canonical item and link URLs pass', () => {
  const rows = [
    'https://github.com:8443/sample-dev/sample-repo/issues/7',
    'https://github.com:443/sample-dev/sample-repo/issues/7',
    'https://github.com/sample-dev/sample-repo/issues/8/../7',
    'https://github.com/other/../../sample-dev/sample-repo/issues/7',
    'https://github.com/sample-dev/sample-repo/issues/./7',
    'https://github.com/sample-dev\\sample-repo/issues/7',
    'https:\\\\github.com\\sample-dev\\sample-repo\\issues\\7',
    'https://@github.com/sample-dev/sample-repo/issues/7',
    'https://:@github.com/sample-dev/sample-repo/issues/7',
    'https://GitHub.com/sample-dev/sample-repo/issues/7',
    'HTTPS://github.com/sample-dev/sample-repo/issues/7',
    'https://github.com/sample-dev/sample-repo/issues/7?',
    'https://github.com/sample-dev/sample-repo/issues/7#',
    'https://github.com/sample-dev/sample-repo/issues/7?x=1',
    'https://github.com/sample-dev/sample-repo/issues/7#top',
  ];
  for (const url of rows) {
    const item = check(withItem(personal(), { url }), GITHUB);
    expectNoPass(item);
    expect(item.states.item).toBe('fail');
    const link = check(personal({ links: [personal().links[0], url] }), GITHUB);
    expectNoPass(link);
    expect(link.states.complete).toBe('fail');
  }
  for (const url of [`https://www.notion.so/${NOTION_ID}?pvs=4`, `https://-space.notion.site/Page-${NOTION_ID}`,
    `https://space-.notion.site/Page-${NOTION_ID}`]) {
    expect(check(notion(url), `notion:${NOTION_ID}`).states.item).toBe('fail');
  }
});

test('round 3: unknown, valueless or repeated flags are refused without echo', () => {
  const base = ['check', '--input', '-', '--now', NOW, '--expect', GITHUB];
  for (const extra of [[`--${SECRET}`], [`--${SECRET}`, 'x'], [SECRET], ['--now', NOW], ['--expect', GITHUB],
    ['--input', '-'], ['--max-age-seconds', '60', '--max-age-seconds', '60']]) {
    const result = run([...base, ...extra], personal());
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  }
  expect(run(['check', '--input', '-', '--now', NOW, '--expect', 'github:sample-dev/..#7'], personal()).code).toBe(1);
});

test('round 3: sub-millisecond times never order a read falsely', () => {
  const at = (readAt, updatedAt) => withItem(work({ readAt }), { updatedAt });
  for (const [receipt, now] of [
    [at('2026-12-18T11:55:00.0001Z', '2026-12-18T11:55:00.0005Z'), NOW],
    [at('2026-12-18T12:00:00.0009Z', '2026-12-18T11:00:00Z'), '2026-12-18T12:00:00.000Z'],
  ]) {
    const result = run(['check', '--input', '-', '--now', now, '--expect', LINEAR, '--json'], receipt);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout).terms[3].state).not.toBe('pass');
  }
  expect(run(['check', '--input', '-', '--now', '2026-12-18T12:00:00.0001Z', '--expect', LINEAR], work()).code).toBe(1);
  expect(check(at('2026-12-18T11:55:00.123Z', '2026-12-18T11:55:00.122Z')).code).toBe(0);
});

test('split review: account evidence carries flags only, never account values', () => {
  for (const [receipt, declared, state] of [
    [work({ account: `acct-${SECRET}@example.test` }), `work=decl-${SECRET}@example.test`, 'fail'],
    [work({ account: `acct-${SECRET}@example.test` }), `work=acct-${SECRET}@example.test`, 'pass'],
    [work({ account: `acct-${SECRET}@example.test` }), `personal=decl-${SECRET}@example.test`, 'unknown'],
  ]) {
    for (const json of [true, false]) {
      const args = ['check', '--input', '-', '--now', NOW, '--expect', LINEAR, '--account', declared, ...(json ? ['--json'] : [])];
      const result = run(args, receipt);
      expect((result.stdout + result.stderr).toLowerCase()).not.toContain(SECRET.toLowerCase());
      if (json) expect(JSON.parse(result.stdout).terms[1].state).toBe(state);
    }
  }
});

test('split review: --help counts only alone or after check', () => {
  expect(run(['--help']).code).toBe(0);
  expect(run(['check', '--help']).code).toBe(0);
  for (const args of [['check', '--input', '-', '--expect', '--help', '--json'], ['check', `--${SECRET}`, '--help'],
    ['check', '--input', '-', '--help'], ['--help', 'check'], ['verify', '--help']]) {
    const result = run(args, work());
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  }
});

test('split review: a well-formed but different item.id fails only the item term', () => {
  const { code, states } = check(withItem(personal(), { id: '8' }), GITHUB);
  expect(code).toBe(2);
  expect(states).toMatchObject({ system: 'pass', account: 'pass', item: 'fail', fresh: 'pass', complete: 'pass' });
});

test('a receipt file is read and text output lists every term', () => {
  const path = `${dir}/receipt.json`;
  writeFileSync(path, JSON.stringify(work()));
  const { code, stdout } = run(['check', '--input', path, '--now', NOW, '--expect', LINEAR]);
  expect(code).toBe(0);
  for (const term of TERMS) expect(stdout).toContain(`${term} pass`);
  expect(stdout).toContain('grantsAuthority false');
});

test('invalid input or usage exits 1', () => {
  const base = ['check', '--input', '-', '--now', NOW, '--expect', LINEAR];
  expect(run(base, '{').code).toBe(1);
  expect(run(base, '[]').code).toBe(1);
  expect(run(['check', '--input', '-', '--now', NOW], work()).code).toBe(1);
  for (const expectId of ['linear:ABC-12', 'github:sample-dev/sample-repo#new', 'notion:page', 'jira:ABC-12', `x:${SECRET}`]) {
    const result = run(['check', '--input', '-', '--now', NOW, '--expect', expectId], work());
    expect(result.code).toBe(1);
    expect(result.stderr).not.toContain(SECRET);
  }
  for (const age of ['0', '86401', '1e3', '-5', '9007199254740993']) expect(run([...base, '--max-age-seconds', age], work()).code).toBe(1);
  expect(run([...base, '--account', 'work-bot@example.test'], work()).code).toBe(1);
  expect(run([...base, '--account', 'team=x'], work()).code).toBe(1);
  expect(run([...base, '--account', 'work=a@example.test', '--account', 'work=b@example.test'], work()).code).toBe(1);
  expect(run(['check'], work()).code).toBe(1);
  expect(run(['verify', '--input', '-'], work()).code).toBe(1);
  expect(run(['check', '--input', `${dir}/missing.json`, '--expect', LINEAR]).code).toBe(1);
});
