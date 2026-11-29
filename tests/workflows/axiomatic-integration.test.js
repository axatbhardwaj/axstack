import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { makeTempRoot, runCli } from '../installer/helpers.js';
import { loadedReferences } from './prose-contract.js';

const root = `${import.meta.dir}/../..`;
const bun = process.execPath;
const shared = '../axstack/references/axiomatic-design.md';

function run(args, cwd) {
  const result = Bun.spawnSync(args, { cwd, stdout: 'pipe', stderr: 'pipe', timeout: 10_000 });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return result.stdout.toString();
}

function installedSkills(scratch) {
  run([bun, 'pm', 'pack', '--destination', scratch], root);
  const archives = readdirSync(scratch).filter((file) => file.endsWith('.tgz'));
  expect(archives).toHaveLength(1);
  run(['tar', '-xzf', archives[0]], scratch);
  const pkg = `${scratch}/package`;
  const skills = `${scratch}/skills`;
  const home = `${scratch}/home`;
  mkdirSync(home, { mode: 0o700 });
  runCli(`${pkg}/bin/axstack.js`, ['install', '--preset', 'mixed', '--bundle', pkg, '--skills-dir', skills], {
    cwd: scratch,
    env: { HOME: home },
  });
  return skills;
}

function report(claim, coupled) {
  const matrix = {
    version: 1,
    split: 'report',
    parent: null,
    claim,
    columns: ['accumulate', 'format'],
    rows: [
      { fr: 'total', dp: 'accumulate', cells: { accumulate: 'X', format: coupled ? 'X' : '0' } },
      { fr: 'precision', dp: 'format', cells: { accumulate: coupled ? 'X' : '0', format: 'X' } },
    ],
    evidence: coupled
      ? 'A precision-dependent rounded bucket and its exact residual must be rebuilt together.'
      : 'The calculator returns an exact decimal and formatting changes only its representation.',
  };
  return [
    '# Report design',
    'For 0.004 + 0.004, show 0.01 at two places and 0.008 at three, preserving the exact total of 0.008.',
    '```axstack-matrix',
    JSON.stringify(matrix),
    '```',
    '',
  ].join('\n');
}

const digest = (bytes) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

test('installed Arena and delivery phases can hand off the checked report design', () => {
  const scratch = makeTempRoot('axstack-axiomatic-');
  const skills = installedSkills(scratch);
  for (const phase of ['spec', 'tickets', 'implement']) {
    const entry = readFileSync(`${skills}/axstack-${phase}/SKILL.md`, 'utf8');
    const loadsDesignHandoff = (source) => loadedReferences(source).some((link) => link.split('#')[0] === shared);
    expect(loadsDesignHandoff(entry), `Installed ${phase} must direct readers to use the checked design handoff.`)
      .toBe(true);
    const paragraphs = entry.split(/\n\s*\n/);
    const replaceDirective = (replacement) => paragraphs
      .map((paragraph) => loadsDesignHandoff(paragraph) ? replacement : paragraph).join('\n\n');
    const equivalent = `Consult [the design handoff](${shared}) before using a split design.`;
    expect(loadsDesignHandoff(replaceDirective(''))).toBe(false);
    expect(loadsDesignHandoff(replaceDirective(`Never ${equivalent}`))).toBe(false);
    expect(loadsDesignHandoff(replaceDirective(equivalent))).toBe(true);
  }
  expect(readFileSync(`${skills}/axstack/references/axiomatic-design.md`, 'utf8').trim().length).toBeGreaterThan(0);

  const brainstorm = readFileSync(`${skills}/axstack-brainstorm/SKILL.md`, 'utf8');
  expect(loadedReferences(brainstorm)).toContain('references/arena.md');
  const arena = readFileSync(`${skills}/axstack-brainstorm/references/arena.md`, 'utf8');
  expect(arena.replace(/\s+/g, ' ')).toMatch(/design-matrix\.js`? --input/);
  const helper = `${skills}/axstack/scripts/design-matrix.js`;
  const approval = `${scratch}/approval.md`;
  const approvalBytes = report('uncoupled', false);
  writeFileSync(approval, approvalBytes);
  const check = (input) => JSON.parse(run([bun, '--no-env-file', helper, '--input', input], scratch));

  const baseline = check(approval);
  expect(baseline.documentSha256).toBe(digest(approvalBytes));
  expect(baseline.helperVersion).toBeTruthy();
  const receiptPath = `${scratch}/approval-receipt.json`;
  const receiptBytes = JSON.stringify(baseline);
  writeFileSync(receiptPath, receiptBytes);
  expect(check(approval)).toEqual(baseline);

  const synthesis = `${scratch}/synthesis.md`;
  const graftBytes = report('uncoupled', true);
  writeFileSync(synthesis, graftBytes);
  const graft = check(synthesis);
  expect(graft.documentSha256).toBe(digest(graftBytes));
  expect(graft.documentSha256).not.toBe(baseline.documentSha256);
  expect(graft.helperVersion).toBe(baseline.helperVersion);
  const claim = (receipt) => receipt.terms.find((term) => term.id === 'claim' && term.split === 'report');
  expect(claim(baseline)).toMatchObject({ status: 'pass' });
  expect(claim(graft)).toMatchObject({ status: 'fail' });

  const coupledBytes = report('coupled', true);
  writeFileSync(synthesis, coupledBytes);
  const coupled = check(synthesis);
  expect(coupled.documentSha256).toBe(digest(coupledBytes));
  expect(claim(coupled)).toMatchObject({ status: 'pass' });
  expect(readFileSync(approval, 'utf8')).toBe(approvalBytes);
  expect(readFileSync(receiptPath, 'utf8')).toBe(receiptBytes);
});
