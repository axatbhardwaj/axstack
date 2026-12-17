import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';
import { checkRule, reasonOf, requires, sentences } from './prose-contract.js';
import { BRIEF, HELP, logicalScope } from '../../skills/axstack/scripts/logical-scope.js';

const repo = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/logical-scope-`);
const env = { ...gitEnv(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${repo}/gitconfig`, GIT_NO_LAZY_FETCH: '1' };
const packet = `${import.meta.dir}/../../skills/axstack/scripts/review-packet.js`;
let digest, previous;

function run(args) {
  const child = Bun.spawnSync(args, { cwd: repo, env });
  expect(child.exitCode, child.stderr.toString()).toBe(0);
  return child.stdout.toString().trim();
}

function commit(path) {
  writeFileSync(`${repo}/${path}`, path);
  run(gitArgv('add', path));
  run(gitArgv('-c', 'user.name=Fixture', '-c', 'user.email=test@example.test', 'commit', '-qm', path));
  return run(gitArgv('rev-parse', 'HEAD'));
}

beforeAll(() => {
  run(gitArgv('init', '-q'));
  const base = commit('README.md');
  const review = head => JSON.parse(run([process.execPath, '--no-env-file', packet,
    '--repo', repo, '--base', base, '--head', head, '--json'])).digest;
  previous = review(commit('parser.js'));
  digest = review(commit('printer.js'));
  expect(digest).not.toBe(previous);
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

function completed(overrides = {}) {
  return {
    digest, run: 'run-1', status: 'completed', provider: 'claudeAgent', model: 'claude-haiku-5-5', effort: 'medium',
    verdict: 'one', splitPoints: [], reason: 'One format change', ...overrides,
  };
}

test('one deliverable passes for the completed pinned run on this packet', () => {
  expect(logicalScope({ digest, result: completed() }).status).toBe('pass');
});

test('split fails with actionable evidence even if run metadata is incomplete', () => {
  const splitPoints = ['parser.js', 'printer.js'];
  const reason = 'Independent changes to parsing and formatting';
  for (const run of ['run-1', '']) {
    const result = completed({ run, verdict: 'split', splitPoints, reason });
    const fact = logicalScope({ digest, result });
    expect(fact.status).toBe('fail');
    expect(fact.evidence).toMatchObject({ splitPoints, reason });
  }
});

test('a stale packet fails even with unavailable run evidence', () => {
  for (const status of ['completed', 'unavailable']) {
    const result = completed({ digest: previous, status });
    expect(logicalScope({ digest, result }).status).toBe('fail');
  }
});

test('missing evidence or ambiguous ancestry holds Ready', () => {
  for (const result of [undefined, null, [], 'one', {}, completed({ digest: undefined })]) {
    expect(logicalScope({ result, digest }).status).toBe('unknown');
  }
  for (const current of [undefined, null, '']) {
    expect(logicalScope({ result: completed(), digest: current }).status).toBe('unknown');
  }
});

test('incomplete runs and substitutions hold Ready while Draft can continue', () => {
  for (const patch of [
    { status: 'unavailable' }, { status: 'running' }, { run: '  ' }, { run: 1 },
    { provider: undefined }, { provider: 'other' }, { model: undefined },
    { model: 'claude-opus-4-7' }, { verdict: 'maybe' }, { effort: undefined }, { effort: 'low' }, { effort: 'high' },
    { splitPoints: ['a.js', 'b.js'] }, { splitPoints: 'none' }, { splitPoints: undefined },
    { reason: '' }, { reason: undefined },
  ]) {
    const fact = logicalScope({ result: completed(patch), digest });
    expect(fact.status).toBe('unknown');
    expect(fact.evidence.hold).toContain('Draft');
    expect(fact.evidence).toMatchObject({ run: completed(patch).run, status: completed(patch).status });
  }
});

test('driver help and sweeper brief fit the inline contract', () => {
  expect(HELP).toContain('logicalScope');
  expect(HELP.split('\n').length).toBeLessThanOrEqual(8);
  expect(BRIEF).toContain('splitPoints');
  expect(BRIEF.split('\n').length).toBeLessThanOrEqual(12);
});

test('pr guidance requires the sweeper scope verdict before Ready with a reason', async () => {
  const text = await Bun.file(`${import.meta.dir}/../../skills/axstack-implement/references/pr.md`).text();
  const concepts = [/record/i, /axstack-sweeper/, /logicalScope/, /Ready/];
  const accepts = clause => requires(clause, ...concepts);
  checkRule(text, accepts, 'Record the axstack-sweeper verdict as logicalScope evidence before Ready',
    [[/record/i, 'never $&']], concepts);
  expect(sentences(text).filter(accepts).flatMap(reasonOf).length).toBeGreaterThan(0);
});
