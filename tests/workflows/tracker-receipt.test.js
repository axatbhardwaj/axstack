import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';

const script = `${import.meta.dir}/../../skills/axstack/scripts/tracker-receipt.js`;
const NOW = '2026-12-18T12:00:00Z';
const TERMS = ['system', 'account', 'item', 'fresh', 'complete'];
const dir = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/tracker-receipt-`);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(args, input) {
  const child = Bun.spawnSync([process.execPath, '--no-env-file', script, ...args], {
    stdin: input === undefined ? 'ignore' : Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)),
  });
  return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}

function check(receipt, extra = []) {
  const result = run(['check', '--input', '-', '--now', NOW, '--json', ...extra], receipt);
  const out = result.stdout ? JSON.parse(result.stdout) : null;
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

test('help documents flags, schema, freshness, effects and no authority', () => {
  const { code, stdout } = run(['--help']);
  expect(code).toBe(0);
  for (const word of ['check', '--input', '--now', '--max-age-seconds', '900', '--account', '--json',
    'linear', 'notion', 'github', 'executor', 'readAt', 'updatedAt', 'links', 'writes nothing', 'never grants authority']) {
    expect(stdout).toContain(word);
  }
  expect(stdout).toContain(TERMS.join(', '));
});

test('a fresh complete work receipt via Executor passes with ordered terms', () => {
  const { code, out } = check(work(), ['--account', 'work=work-bot@example.test']);
  expect(code).toBe(0);
  expect(out).toMatchObject({ schemaVersion: 1, tool: 'tracker-receipt', mode: 'check', grantsAuthority: false });
  expect(out.terms.map(t => t.term)).toEqual(TERMS);
  expect(out.terms.every(t => t.state === 'pass')).toBe(true);
});

test('a Notion work receipt with a dashed page id passes', () => {
  const id = '0123abcd-0123-4567-89ab-0123456789ab';
  const url = 'https://www.notion.so/example/Sample-Page-0123abcd0123456789ab0123456789ab';
  const { code } = check(work({ system: 'notion', item: { id, url, updatedAt: '2026-12-18T11:00:00Z' } }));
  expect(code).toBe(0);
});

test('a personal GitHub receipt via gh passes', () => {
  expect(check(personal(), ['--account', 'personal=sample-dev']).code).toBe(0);
});

test('wrong-system receipts exit 2', () => {
  for (const receipt of [
    work({ system: 'github', item: personal().item, links: personal().links }),
    work({ via: 'gh' }),
    personal({ system: 'linear', via: 'executor', item: work().item, links: work().links }),
    personal({ via: 'executor' }),
    work({ scope: 'shared' }),
  ]) {
    const { code, states } = check(receipt);
    expect(code).toBe(2);
    expect(states.system).toBe('fail');
  }
});

test('a valid link to another account item fails the account term', () => {
  const { code, states } = check(work({ account: 'other-bot@example.test' }), ['--account', 'work=work-bot@example.test']);
  expect(code).toBe(2);
  expect(states).toMatchObject({ system: 'pass', account: 'fail', item: 'pass', fresh: 'pass', complete: 'pass' });
});

test('the declared account is matched for the receipt scope only', () => {
  const args = ['--account', 'work=work-bot@example.test', '--account', 'personal=sample-dev'];
  expect(check(personal(), args).code).toBe(0);
  expect(check(personal({ account: 'work-bot@example.test' }), args).states.account).toBe('fail');
  expect(check(work({ account: 'Work-Bot@Example.test' }), args).states.account).toBe('pass');
});

test('a blank or missing account exits 2', () => {
  expect(check(work({ account: '  ' })).states.account).toBe('fail');
  const { code, states } = check(work({ account: undefined }));
  expect(code).toBe(2);
  expect(states.account).toBe('unknown');
});

test('the URL id must match the item id as a whole path segment on the system host', () => {
  for (const item of [
    { ...work().item, id: 'ABC-1' },
    { ...work().item, id: 'ABC-99' },
    { ...work().item, url: 'https://example.test/example/issue/ABC-12' },
    { ...work().item, url: 'http://linear.app/example/issue/ABC-12' },
    { ...work().item, url: 'not a url' },
  ]) {
    const { code, states } = check(work({ item }));
    expect(code).toBe(2);
    expect(states.item).toBe('fail');
  }
});

test('item ids match only the system URL shape', () => {
  const gh = (id, url) => check(personal({ item: { ...personal().item, id, url } }));
  const lin = (id, url) => check(work({ item: { ...work().item, id, url } }));
  for (const result of [
    gh('7', 'https://github.com/sample-dev/sample-repo-7/issues/8'),
    gh('7', 'https://github.com/sample-dev/sample-repo/commit/7'),
    gh('7', 'https://github.com/sample-dev/7'),
    gh('#', 'https://github.com/sample-dev/sample-repo/issues/'),
    lin('ABC-12', 'https://linear.app/example/issue/ABC-13/followup-to-abc-12'),
    lin('ABC-12', 'https://linear.app/example/project/ABC-12'),
    lin('#', 'https://linear.app/example/issue/ABC-12/sample-'),
  ]) {
    expect(result.code).toBe(2);
    expect(result.states.item).toBe('fail');
  }
  for (const url of ['https://github.com/sample-dev/sample-repo/pull/7', 'https://github.com/sample-dev/sample-repo/discussions/7/']) {
    expect(gh('#7', url).code).toBe(0);
  }
});

test('a missing system leaves the item unknown', () => {
  const { code, states } = check(work({ system: undefined }));
  expect(code).toBe(2);
  expect(states).toMatchObject({ system: 'unknown', item: 'unknown' });
});

test('an undeclared scope, a duplicate --account and a notion.site page are handled', () => {
  const other = check(personal(), ['--account', 'work=work-bot@example.test']);
  expect(other.code).toBe(2);
  expect(other.states.account).toBe('unknown');
  expect(run(['check', '--input', '-', '--account', 'work=a@example.test', '--account', 'work=b@example.test'], work()).code).toBe(1);
  const url = 'https://example-space.notion.site/Sample-Page-0123abcd0123456789ab0123456789ab';
  const id = '0123abcd0123456789ab0123456789ab';
  expect(check(work({ system: 'notion', item: { id, url, updatedAt: '2026-12-18T11:00:00Z' } })).code).toBe(0);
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
  expect(check(work({ readAt: '2026-12-18T11:55:00Z' }), ['--max-age-seconds', '60']).states.fresh).toBe('fail');
});

test('a missing or unparseable read time is unknown', () => {
  expect(check(work({ readAt: undefined })).states.fresh).toBe('unknown');
  expect(check(work({ readAt: 'yesterday' })).states.fresh).toBe('unknown');
  expect(check(work({ item: { ...work().item, updatedAt: undefined } })).states.fresh).toBe('unknown');
});

test('link-less or incomplete receipts exit 2', () => {
  for (const patch of [{ links: [] }, { links: ['not a url'] }, { complete: false }]) {
    const { code, states } = check(work(patch));
    expect(code).toBe(2);
    expect(states.complete).toBe('fail');
  }
  expect(check(work({ complete: undefined })).states.complete).toBe('unknown');
});

test('a receipt file is read and text output lists every term', () => {
  const path = `${dir}/receipt.json`;
  writeFileSync(path, JSON.stringify(work()));
  const { code, stdout } = run(['check', '--input', path, '--now', NOW]);
  expect(code).toBe(0);
  for (const term of TERMS) expect(stdout).toContain(`${term} pass`);
  expect(stdout).toContain('grantsAuthority false');
});

test('invalid input or usage exits 1', () => {
  expect(run(['check', '--input', '-', '--now', NOW], '{').code).toBe(1);
  expect(run(['check', '--input', '-', '--now', NOW], '[]').code).toBe(1);
  expect(run(['check', '--input', '-', '--now', 'soon'], work()).code).toBe(1);
  expect(run(['check', '--input', '-', '--max-age-seconds', '0'], work()).code).toBe(1);
  expect(run(['check', '--input', '-', '--account', 'work-bot@example.test'], work()).code).toBe(1);
  expect(run(['check', '--input', '-', '--account', 'team=x'], work()).code).toBe(1);
  expect(run(['check'], work()).code).toBe(1);
  expect(run(['verify', '--input', '-'], work()).code).toBe(1);
  expect(run(['check', '--input', `${dir}/missing.json`]).code).toBe(1);
});
