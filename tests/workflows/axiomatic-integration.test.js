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

test('installed Spec checks a nested contradictory matrix from a downstream project', () => {
  const scratch = makeTempRoot('axstack-spec-handoff-');
  const skills = installedSkills(scratch);
  const project = `${scratch}/downstream-project`;
  mkdirSync(project, { mode: 0o700 });

  const specEntry = `${skills}/axstack-spec/SKILL.md`;
  const specLink = loadedReferences(readFileSync(specEntry, 'utf8')).find((href) => href === `${shared}#spec`);
  expect(specLink).toBeDefined();
  const specReference = new URL(specLink, Bun.pathToFileURL(specEntry));
  const spec = readFileSync(specReference, 'utf8').match(/^## Spec\n([\s\S]*?)(?=^## )/m)?.[1];
  expect(spec).toBeDefined();
  const checkerLink = spec.match(/\[[^\]]+\]\(([^)\s]*\/design-matrix\.js)\)/)?.[1];
  expect(checkerLink).toBeDefined();
  const command = spec.replace(/\s+/g, ' ').match(/`bun (?:--no-env-file )?"\$checker" --input ([^\s`]+)`/);
  expect(command).toBeDefined();
  const checker = Bun.fileURLToPath(new URL(checkerLink, specReference));
  expect(checker).toBe(`${skills}/axstack/scripts/design-matrix.js`);

  const [title, check, ...fence] = report('uncoupled', true).trimEnd().split('\n');
  const card = [title, '', check, '', '- Design', '    - Split', '', ...fence.map((line) => `      ${line}`), ''].join('\n');
  writeFileSync(`${project}/spec.md`, card);

  const facts = JSON.parse(run([bun, '--no-env-file', checker, '--input', command[1]], project));
  expect(facts.documentSha256).toBe(digest(card));
  expect({
    applicability: facts.terms.find((term) => term.id === 'applicability'),
    claim: facts.terms.find((term) => term.id === 'claim' && term.split === 'report'),
  }).toMatchObject({
    applicability: { status: 'pass' },
    claim: { status: 'fail', evidence: { declared: 'uncoupled', computed: 'coupled' } },
  });
}, 15_000);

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
  const brainstorm = readFileSync(`${skills}/axstack-brainstorm/SKILL.md`, 'utf8');
  expect(loadedReferences(brainstorm)).toContain('references/arena.md');
  const arenaPath = `${skills}/axstack-brainstorm/references/arena.md`;
  const arena = readFileSync(arenaPath, 'utf8');
  const checkerLink = arena.match(/\[[^\]]+\]\(([^)\s]*\/design-matrix\.js)\)/)?.[1];
  expect(checkerLink).toBeDefined();
  const helper = Bun.fileURLToPath(new URL(checkerLink, Bun.pathToFileURL(arenaPath)));
  expect(helper).toBe(`${skills}/axstack/scripts/design-matrix.js`);
  const approval = `${scratch}/approval.md`;
  const approvalBytes = report('uncoupled', false);
  writeFileSync(approval, approvalBytes);
  const check = (input) => JSON.parse(run([bun, '--no-env-file', helper, '--input', input], scratch));
  const fact = (receipt, id, split = 'report') =>
    receipt.terms.find((term) => term.id === id && term.split === split);

  const phaseExample = check(`${skills}/axstack/references/axiomatic-design.md`);
  expect(fact(phaseExample, 'classification', 'calculation')).toMatchObject({
    status: 'pass', evidence: { value: 'ordered' },
  });
  expect(fact(phaseExample, 'claim', 'display')).toMatchObject({
    status: 'pass', evidence: { declared: 'coupled', computed: 'coupled' },
  });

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
  expect(fact(baseline, 'claim')).toMatchObject({ status: 'pass', evidence: { computed: 'uncoupled' } });
  expect(fact(graft, 'claim')).toMatchObject({
    status: 'fail', evidence: { declared: 'uncoupled', computed: 'coupled' },
  });

  const coupledBytes = report('coupled', true);
  writeFileSync(synthesis, coupledBytes);
  const coupled = check(synthesis);
  expect(coupled.documentSha256).toBe(digest(coupledBytes));
  expect(fact(coupled, 'claim')).toMatchObject({
    status: 'pass', evidence: { declared: 'coupled', computed: 'coupled' },
  });
  const cycle = fact(coupled, 'classification').evidence.cycle;
  expect(cycle[0]).toBe(cycle.at(-1));
  expect(new Set(cycle.slice(0, -1))).toEqual(new Set(['total', 'precision']));
  expect(readFileSync(approval, 'utf8')).toBe(approvalBytes);
  expect(readFileSync(receiptPath, 'utf8')).toBe(receiptBytes);
}, 15_000);
