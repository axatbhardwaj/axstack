import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

// Runs docs/upgrading-v4.md as written: every `json <file>` block becomes an input
// file and every `sh exit=N` line runs against the real helpers with exit N. A
// following `text` block lists diagnostics that output must contain. Only $NAME
// placeholders for paths, SHAs and digests are substituted, and only these
// entrypoints run, so that the page cannot execute anything else.
// Set UPGRADE_GUIDE_BEFORE_ROOT to an extracted `git archive v3.0.2` to also
// check that every *-before.json command exits 0 on 3.0.2. No command may warn,
// because the guide's examples should model readable ids.
const root = `${import.meta.dir}/../..`;
const guide = readFileSync(`${root}/docs/upgrading-v4.md`, 'utf8');
const entrypoints = {
  'axstack pr facts': ['bin/axstack.js', 'pr', 'facts'],
  'axstack pr review': ['bin/axstack.js', 'pr', 'review'],
  'axstack dispatch': ['bin/axstack.js', 'dispatch'],
  'bun skills/axstack/scripts/ticket-check.js': ['skills/axstack/scripts/ticket-check.js'],
};
const sha256 = text => new Bun.CryptoHasher('sha256').update(text).digest('hex');

const blocks = [...guide.matchAll(/^```(\w+)([^\n]*)\n([\s\S]*?)^```$/gm)]
  .map(([, lang, info, body]) => ({ lang, info: info.trim(), body }));

function fixture(dir) {
  const repo = `${dir}/repo`;
  mkdirSync(`${repo}/src`, { recursive: true });
  mkdirSync(`${repo}/tests`);
  const git = (...args) => {
    const result = Bun.spawnSync(['git', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, env: { HOME: dir, PATH: process.env.PATH } });
    if (result.exitCode) throw Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  const commit = (path, text, message) => {
    writeFileSync(`${repo}/${path}`, text);
    git('add', path);
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const base = commit('README.md', '# Fixture\n', 'chore: start fixture');
  commit('src/greet.js', "export const greet = name => 'Hello, ' + name;\n", 'feat: add greeting');
  const head = commit('tests/greet.test.js', "import { greet } from '../src/greet.js';\n", 'test: cover greeting');
  return { REPO: repo, BASE: base, HEAD: head };
}

function argv(line, values, helpers) {
  const prefix = Object.keys(entrypoints).find(name => line === name || line.startsWith(`${name} `));
  expect(prefix, line).toBeDefined();
  const args = line.slice(prefix.length).trim().split(/\s+/).filter(Boolean).map(token => {
    expect(token, line).toMatch(/^(\$[A-Z_]+|[\w./=-]+)$/);
    if (!token.startsWith('$')) return token;
    expect(values[token.slice(1)], token).toBeString();
    return values[token.slice(1)];
  });
  const [script, ...fixed] = entrypoints[prefix];
  return [process.execPath, '--no-env-file', `${helpers}/${script}`, ...fixed, ...args];
}

function run(command, cwd, dir) {
  const result = Bun.spawnSync(command, { cwd, env: { HOME: dir, PATH: process.env.PATH, TMPDIR: dir } });
  return { code: result.exitCode, out: `${result.stdout}${result.stderr}` };
}

function writeInputs(work, values) {
  for (const { lang, info, body } of blocks) {
    if (lang !== 'json') continue;
    let text = body.replace(/\$(REPO|BASE|HEAD|DIGEST)\b/g, (_, name) => values[name]);
    const data = JSON.parse(text.replace(/\$(BRIEF|PACKET)_DIGEST\b/g, '0'.repeat(64)));
    text = text.replace(/\$BRIEF_DIGEST\b/g, sha256(data.brief ?? ''))
      .replace(/\$PACKET_DIGEST\b/g, sha256(data.packet ?? ''));
    expect(text).not.toContain('$');
    writeFileSync(`${work}/${info}`, text);
  }
}

test('every upgrade guide input and command behaves as the guide states', () => {
  const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/upgrading-v4-`);
  try {
    const values = fixture(dir);
    const review = run(argv('axstack pr review --repo $REPO --base $BASE --head $HEAD --json', values, root), dir, dir);
    expect(review.code, review.out).toBe(0);
    values.DIGEST = JSON.parse(review.out).digest;
    const work = `${dir}/work`;
    mkdirSync(work);
    writeInputs(work, values);

    const pairs = new Map();
    let ran = 0;
    for (const [index, block] of blocks.entries()) {
      if (block.lang !== 'sh') continue;
      const exit = Number(/^exit=(\d)$/.exec(block.info)?.[1]);
      expect(exit, block.info).toBeOneOf([0, 1, 2]);
      const next = blocks[index + 1];
      const diagnostics = next?.lang === 'text' ? next.body.split('\n').filter(Boolean) : [];
      if (exit) expect(diagnostics.length, block.body).toBeGreaterThan(0);
      for (const line of block.body.split('\n').filter(Boolean)) {
        const result = run(argv(line, values, root), work, dir);
        expect(result.code, `${line}\n${result.out}`).toBe(exit);
        for (const diagnostic of diagnostics) expect(result.out, line).toContain(diagnostic);
        expect(result.out, line).not.toContain('warning:');
        ran++;
        const input = /(\S+)-(before|after)\.json/.exec(line);
        if (input) pairs.set(`${input[1]} ${input[2]}`, exit);
      }
    }
    expect(ran).toBe(11);
    for (const name of ['ticket-one', 'ticket-two', 'pr', 'council']) {
      expect(pairs.get(`${name} before`), name).toBeGreaterThan(0);
      expect(pairs.get(`${name} after`), name).toBe(0);
    }

    const before = process.env.UPGRADE_GUIDE_BEFORE_ROOT;
    if (before) {
      for (const block of blocks.filter(({ lang }) => lang === 'sh')) {
        for (const line of block.body.split('\n').filter(text => text.includes('-before.json'))) {
          const result = run(argv(line, values, before), work, dir);
          expect(result.code, `3.0.2: ${line}\n${result.out}`).toBe(0);
        }
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the greeting example binds the audited ticket to the example PR and review', async () => {
  const { evaluateScopeAudit } = await import('../../skills/axstack/scripts/scope-audit.js');
  const example = name => JSON.parse(blocks.find(block => block.info === name).body);
  const proof = example('evidence.json').scopeAudit;
  expect(proof.url).toBe(example('pr-after.json').url);
  expect(proof.digest).toBe('$DIGEST');
  expect(proof.ticket.paths).toEqual(['src/greet.js', 'tests/greet.test.js']);
  expect(evaluateScopeAudit(proof)).toEqual({ verdict: 'proceed' });
});
