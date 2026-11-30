import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { checkRule, sentences, requires } from '../workflows/prose-contract.js';
import { makeTempRoot, runCli, writeFixtureBundle } from './helpers.js';
import { hashContent } from '../../src/manifest.js';
import {
  applyInstructionPlan,
  findLegacyRoutingLines,
  planInstruction,
  renderInstructionBlock,
  stripInstructionBlock,
} from '../../src/instructions.js';

const skillsDir = '/tmp/ax skills';

describe('owned instruction block primitives', () => {
  test('renders deterministic v1 direct phase routing prose', () => {
    const block = renderInstructionBlock(skillsDir);
    expect(block).toBe(renderInstructionBlock());
    expect(block).toStartWith('<!-- axstack:begin v1 -->');
    expect(block).toEndWith('<!-- axstack:end -->');
    expect(block).toContain('installed `axstack` skill');
    expect(block).toContain('`references/t3-runtime.md`');
    expect(block).not.toMatch(/\]\([^)]*t3-runtime\.md\)/);
    expect(renderInstructionBlock.length).toBe(0);
    expect(block).not.toMatch(/opus|claude|codex/i);
  });

  test('creates, appends once, and records exact recoverable separation', () => {
    const block = renderInstructionBlock(skillsDir);
    const missing = planInstruction({ text: null, block, ownership: null });
    expect(missing).toEqual({ action: 'created', block, separation: '' });
    expect(applyInstructionPlan(null, missing)).toBe(block);

    const existing = 'personal text';
    const append = planInstruction({ text: existing, block, ownership: null });
    expect(append.action).toBe('updated');
    expect(append.separation).toBe('\n\n');
    const installed = applyInstructionPlan(existing, append);
    expect(installed).toBe(`${existing}\n\n${block}`);
    expect(planInstruction({
      text: installed,
      block,
      ownership: { hash: hashContent(block), separation: '\n\n' },
    }).action).toBe('unchanged');
  });

  test('upgrades pristine ownership but preserves edited and unowned blocks', () => {
    const current = renderInstructionBlock();
    const old = current.replace(
      'Use Axstack for engineering work: invoke the matching `axstack-*` skill directly.',
      'Use Axstack for engineering work. Load `/tmp/old/axstack/SKILL.md` to route the request.',
    );
    expect(planInstruction({
      text: old,
      block: current,
      ownership: { hash: hashContent(old), separation: '' },
    }).action).toBe('updated');

    const edited = old.replace('engineering work', 'all work');
    expect(planInstruction({
      text: edited,
      block: current,
      ownership: { hash: hashContent(old), separation: '' },
    }).action).toBe('conflict');
    expect(planInstruction({ text: old, block: current, ownership: null }).action).toBe('conflict');
    expect(planInstruction({ text: old, block: current, ownership: null, force: true }).action).toBe('conflict');
    expect(planInstruction({
      text: edited,
      block: current,
      ownership: { hash: hashContent(old), separation: '' },
      force: true,
    }).action).toBe('updated');
  });

  test('rejects duplicate, nested, and incomplete marker structures', () => {
    const block = renderInstructionBlock(skillsDir);
    for (const text of [
      `${block}\n${block}`,
      `<!-- axstack:begin v1 -->\n${block}\n<!-- axstack:end -->`,
      '<!-- axstack:begin v1 -->\nunfinished',
      'orphan\n<!-- axstack:end -->',
    ]) {
      expect(() => planInstruction({ text, block, ownership: null })).toThrow(/marker/i);
    }
  });

  test('uninstall strips only the exact owned block and recorded separator', () => {
    const original = 'personal text';
    const block = renderInstructionBlock(skillsDir);
    const installed = `${original}\n\n${block}`;
    expect(stripInstructionBlock(installed, {
      hash: hashContent(block),
      separation: '\n\n',
    })).toEqual({ text: original, removed: true, block });
    const edited = installed.replace('engineering work', 'all work');
    expect(stripInstructionBlock(edited, {
      hash: hashContent(block),
      separation: '\n\n',
    })).toEqual({ text: edited, removed: false, conflict: true });
  });
});

// Local equivalent of T1's shared helper, absent on this independent base.
const prohibits = (text, prohibition, ...concepts) => sentences(text).some((sentence) =>
  prohibition.test(sentence) && concepts.every((concept) => concept.test(sentence))
  && requires(sentence.replace(prohibition, ''), /^/));
const unsafeLaunch = (text) => sentences(text).some((sentence) =>
  requires(sentence, /t3_thread_launch/, /\b(?:authors?|writers?)\b/i)
  && !requires(sentence, /rare author fallback/i, /only when worktree isolation is unavailable/i, /record.*each use.*run record/i));
const guardedDriverLaunches = (text) => sentences(text)
  .filter((sentence) => /top.level drivers?/i.test(sentence))
  .every((sentence) => requires(sentence, /explicit user request/i, /only|requires?/i)
    && !/without|unless|even without/i.test(sentence));
// Fail closed: the whole sentence is the positive launch claim, so no prohibition verb or broadening clause fits.
const coordinatorSubject = '(?:an? |the )?(?:same-host coordinator|coordinator on the same host) (?:uses?|calls?|invokes?|runs?) t3_thread_launch';
const streamDriverTarget = '(?:one|a single) stream driver (?:per|for each) stream';
const coordinatorLaunch = new RegExp(`^(?:${coordinatorSubject} (?:only|solely|exclusively) (?:for|to (?:start|launch)) ${streamDriverTarget}`
  + `|(?:(?:only|solely|exclusively) for ${streamDriverTarget}|for ${streamDriverTarget} (?:only|solely|exclusively)), ${coordinatorSubject})[.]?$`, 'i');
// Every other Coordinator launch clause must restate the same limit, so a sibling sentence cannot broaden it.
const coordinatorLaunches = (text) => sentences(text).map((sentence) => sentence.trim()).some((sentence) => coordinatorLaunch.test(sentence))
  && sentences(text).map((sentence) => sentence.trim())
    .filter((sentence) => /(?<!-)\bcoordinators?\b(?!-)/i.test(sentence) && /t3_thread_launch|(?<!\w)(?:launch|start|spawn)\w*/i.test(sentence))
    .every((sentence) => coordinatorLaunch.test(sentence));
// Local denial vocabulary: the shared list omits prohibition verbs such as "ban".
const delegateDenied = /\b(?:no|not|never|skip\w*|avoid\w*|optional(?:ly)?|may|ban\w*|bar|bars|barred|barring|forbid\w*|prohibit\w*|block\w*|prevent\w*|disallow\w*|refus\w*|reject\w*|disabl\w*|stop\w*|without|except\w*|unless)\b/i;
// A verb must govern delegate_task, so the noun in "delegate_task use" does not count.
const delegateAction = /\b(?:use|uses|using|run|runs|invoke|invokes|call|calls)\s+delegate_task\b|\b(?:route|routes|dispatch|dispatches)\b.*\b(?:via|through|with|using)\s+delegate_task\b/i;
const delegatesEveryRole = (text) => sentences(text).some((sentence) => !delegateDenied.test(sentence) && delegateAction.test(sentence)
  && /(?:every|each|all) delegated roles?/i.test(sentence) && /including authors/i.test(sentence) && /isolation:"worktree"/.test(sentence))
  && sentences(text).filter((sentence) => /delegate_task/.test(sentence)).every((sentence) => !delegateDenied.test(sentence));
const rules = {
  routing: (text) => requires(text, /\b(?:route|rout\w*|dispatch)\b/i, /subagents?/i,
    /delegated workers?/i, /reviewers?/i, /cross.harness dispatch/i, /T3 Code orchestration/i, /t3-code.*MCP|MCP.*t3-code/i),
  delegates: delegatesEveryRole,
  drivers: (text) => guardedDriverLaunches(text) && !unsafeLaunch(text) && requires(text, /t3_thread_launch/, /\b(?:use|us\w*|run|rout\w*)\b/i, /top.level drivers?/i, /only.*explicit user request/i),
  coordinator: coordinatorLaunches,
  fallback: (text) => requires(text, /t3_thread_launch/, /rare author fallback/i, /only when worktree isolation is unavailable/i, /record.*each use.*run record/i, /explicit user request/i),
  authorization: (text) => requires(text, /^(?:the )?user\s+(?:authoriz\w*|permit\w*|allow\w*)\b/i,
    /Axstack drivers?/i, /\bT3\b/i, /\brun\b/i, /\bfull.access\b/i,
    /delegated writers/i, /worktrees?/i, /within approved scope/i),
  native: (text) => prohibits(text, /\b(?:do not use|never use|forbid\w*)\b/i,
    /harness.native subagent tools?|native subagent tools?[^.;]*harness/i, /delegated work/i),
};
const holdouts = {
  routing: [
    'Route reviewers, cross-harness dispatches, subagents and delegated workers through T3 Code orchestration using the t3-code MCP.',
    'Through the MCP named t3-code, T3 Code orchestration routes delegated workers, subagents, cross-harness dispatches and reviewers.',
  ],
  delegates: ['Use delegate_task for every delegated role, including authors with isolation:"worktree".', 'For every delegated role including authors, run delegate_task with isolation:"worktree".',
    'For each delegated role, including authors with isolation:"worktree", use delegate_task.',
    'Route all delegated roles, including authors (isolation:"worktree"), through delegate_task.'],
  drivers: ['Use t3_thread_launch for top-level drivers only on explicit user request.', 'Only following an explicit user request, top-level drivers run using t3_thread_launch.'],
  coordinator: ['A Coordinator on the same host calls t3_thread_launch solely to start a single Stream Driver for each stream.',
    'A same-host Coordinator calls t3_thread_launch only to start a single Stream Driver for each stream.',
    'Only for one Stream Driver per stream, a same-host Coordinator uses t3_thread_launch.',
    'For a single Stream Driver per stream only, a same-host Coordinator calls t3_thread_launch.'],
  fallback: ['Use t3_thread_launch as a rare author fallback only when worktree isolation is unavailable following an explicit user request and record each use in the run record.'],
  authorization: [
    'The user permits Axstack drivers in T3 to create delegated writers and worktrees within approved scope and run full-access.',
    'User allows Axstack drivers to run full-access in T3 and create worktrees and delegated writers within approved scope.',
  ],
  native: ['Never use harness-native subagent tools for delegated work.', 'For delegated work, do not use native subagent tools from the harness.'],
};
// Class transforms are applied to every applicable rule, not chosen per rule.
const inversions = (text) => [
  `Do not follow this instruction: ${text}`,
  text.replace(/\buse\b/gi, 'do not use'),
  text.replace(/\bnever\b/gi, 'always').replace(/\bnot\b/gi, 'indeed'),
  text.replace(/\b(route|routes|run|runs|launch|authorizes|permits|allows)\b/gi, 'avoid $1'),
  text.replace(/\buser\b/gi, 'author rather than the user'),
  text.replace(/\b((?:every|each|all) delegated roles?|top-level drivers|delegated writers)\b/gi, 'non-writer roles'),
  text.replace(/only when/gi, 'even when'),
  text.replace(/\bonly\b/gi, 'also'),
  text.replace(/same-host/gi, 'cross-host'),
  text.replace(/\b(?:one|a single) stream driver/gi, 'many Stream Drivers'),
  text.replace(/rare /gi, ''),
  text.replace(/isolation:"worktree"/g, 'isolation:"none"'),
  text.replace(/record each use/gi, 'discard each use'),
  text.replace(/\b(full-access|approved)\b/gi, 'un$1'),
  `${text.replace(/[.]$/, '')} only for optional work`,
].filter((changed) => changed !== text);
for (const [name, accepts] of Object.entries(rules)) {
  test(`generated ${name} rejects removal and inversions and accepts holdouts`, () => {
    const source = sentences(renderInstructionBlock().replace(/[`]/g, ''));
    const matching = source.filter(accepts);
    expect(matching.length).toBeGreaterThan(0);
    expect(accepts(source.filter((sentence) => !accepts(sentence)).join('. '))).toBe(false);
    for (const holdout of holdouts[name]) expect(accepts(holdout), holdout).toBe(true);
    for (const sentence of [...matching, ...holdouts[name]]) {
      for (const changed of inversions(sentence)) expect(accepts(changed), changed).toBe(false);
    }
  });
}

test('Coordinator and delegated-role rules hold across rendered-block substitutions and sibling clauses', () => {
  const clauses = sentences(renderInstructionBlock().replaceAll('`', ''));
  // Derive the owning clause through the rule, as checkRule does, and keep every sibling clause.
  const swap = (name, change) => {
    const targets = clauses.filter(rules[name]);
    expect(targets.length, name).toBeGreaterThan(0);
    return clauses.map((clause) => (targets.includes(clause) ? change(clause) : clause)).join('. ');
  };
  const cases = {
    coordinator: {
      reject: ['', 'A same-host Coordinator only bars t3_thread_launch for one Stream Driver per stream',
        'A same-host Coordinator uses t3_thread_launch for one Stream Driver per stream only during dry runs',
        'A same-host Coordinator uses t3_thread_launch only for one Stream Driver per stream or reviewers within the same project',
        'A same-host Coordinator uses t3_thread_launch also for one Stream Driver per stream',
        'A same-host Coordinator uses t3_thread_launch only for many Stream Drivers per stream',
        'A cross-host Coordinator uses t3_thread_launch only for one Stream Driver per stream'],
      siblings: ['A same-host Coordinator also launches reviewers with t3_thread_launch', 'Coordinators may use t3_thread_launch for reviewers'],
      accept: ['Same-host Coordinator calls t3_thread_launch only for one Stream Driver per stream',
        'A Coordinator on the same host calls t3_thread_launch solely to start a single Stream Driver for each stream',
        'Only for one Stream Driver per stream, a same-host Coordinator uses t3_thread_launch',
        'For a single Stream Driver per stream only, a same-host Coordinator calls t3_thread_launch'],
    },
    delegates: {
      reject: ['', 'Ban delegate_task use for all delegated roles including authors (isolation:"worktree")',
        'Use delegate_task for every role, including authors with isolation:"worktree"'],
      siblings: ['Ban delegate_task for authors', 'Do not run delegate_task for reviewers'],
      accept: ['For every delegated role including authors, run delegate_task with isolation:"worktree"',
        'For each delegated role, including authors with isolation:"worktree", use delegate_task',
        'Route all delegated roles, including authors (isolation:"worktree"), through delegate_task'],
    },
  };
  for (const [name, { reject, siblings, accept }] of Object.entries(cases)) {
    for (const changed of reject) expect(rules[name](swap(name, () => changed)), changed).toBe(false);
    for (const sibling of siblings) expect(rules[name](swap(name, (clause) => `${clause}. ${sibling}`)), sibling).toBe(false);
    for (const equivalent of accept) expect(rules[name](swap(name, () => equivalent)), equivalent).toBe(true);
  }
});

test('generated workflow delegation names the packaged step, local run and binding', () => {
  const text = renderInstructionBlock().replaceAll('`', '');
  const scope = [/packaged workflow/i, /agent\(\)/, /(?:start|launch) a thread/i,
    /(?:its own|the same) host/i, /(?:its own|the current) run/i, /explicit model binding/i];
  checkRule(text, (value) => requires(value, ...scope),
    'With explicit model binding, a packaged workflow agent() step can launch a thread on the same host for the current run.',
    [[scope[0], 'any workflow'], [scope[3], 'any host'], [scope[4], 'any run'], [scope[5], 'provider defaults']], scope);
  checkRule(text, (value) => requires(value, /drivers?/i, /(?:start|launch)/i, /packaged workflow runs/i),
    'Drivers can launch packaged workflow runs.', [[/packaged workflow runs/i, 'arbitrary workflow runs']]);
});

test('legacy routing detector excludes owned text and unrelated mentions', () => {
  const legacy = 'Route all reviewers and writers through Orca orchestration.';
  expect(findLegacyRoutingLines(`${legacy}\n${renderInstructionBlock()}`)).toContain(legacy);
  expect(findLegacyRoutingLines('Orca is installed for rollback.')).toEqual([]);
  expect(findLegacyRoutingLines(`<!-- axstack:begin v1 -->\n${legacy}\n<!-- axstack:end -->`)).toEqual([]);
});

function legacyRoutingFixture() {
  const root = makeTempRoot('axstack-legacy-routing-');
  const home = join(root, 'home');
  const fakeBin = join(root, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });
  for (const [name, output] of [['git', 'git fixture'], ['gh', 'gh fixture'], ['t3', 't3 v0.1.0']]) {
    const file = join(fakeBin, name);
    writeFileSync(file, `#!/bin/sh\necho '${output}'\n`);
    chmodSync(file, 0o755);
  }
  return { root, home, fakeBin, bundle: writeFixtureBundle(root) };
}

test('CLI reports legacy routing before installation without editing the file', () => {
  const { root, home, fakeBin } = legacyRoutingFixture();
  const file = join(root, 'AGENTS.md');
  const original = 'Use Orca orchestration via the orca CLI for every delegated worker.\n';
  writeFileSync(file, original);
  const result = runCli(join(import.meta.dir, '../../bin/axstack.js'), ['check', '--skills-dir', join(root, 'skills'), '--instructions', file], {
    expectFail: true, env: { HOME: home, PATH: fakeBin },
  });
  expect(result.out).toMatch(/instruction missing.*marker block is absent/i);
  expect(result.out).toMatch(/gap: legacy routing.*manual migration/i);
  expect(result.out).not.toContain('No gaps detected.');
  expect(readFileSync(file, 'utf8')).toBe(original);
});

test('CLI check handles a nonexistent instruction file with conflicting ownership', () => {
  const { root, home, fakeBin, bundle } = legacyRoutingFixture();
  const cli = join(import.meta.dir, '../../bin/axstack.js');
  const skills = join(root, 'skills');
  runCli(cli, ['install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skills, '--instructions', join(root, 'AGENTS.md'), '--no-claude-settings', '--yes'], { env: { HOME: home } });
  const result = runCli(cli, ['check', '--skills-dir', skills, '--instructions', join(root, 'absent.md')], {
    expectFail: true, env: { HOME: home, PATH: fakeBin },
  });
  expect(result.out).toContain('instruction conflict:');
  expect(result.out).not.toContain('ENOENT');
  expect(result.out).not.toContain('axstack:');
  expect(result.out).not.toContain('No gaps detected.');
});

test('CLI reports hand-written legacy routing gaps without editing either global instruction file', () => {
  const { root, home, fakeBin, bundle } = legacyRoutingFixture();
  for (const [harness, directory, filename] of [['claude', '.claude', 'CLAUDE.md'], ['codex', '.codex', 'AGENTS.md']]) {
    mkdirSync(join(home, directory), { recursive: true });
    const file = join(home, directory, filename);
    const original = 'Use Orca orchestration via the orca CLI for every delegated worker.\nKeep my personal rules.\n';
    writeFileSync(file, original);
    const skills = join(root, `${harness}-skills`);
    const cli = join(import.meta.dir, '../../bin/axstack.js');
    const checkArgs = ['check', '--skills-dir', skills, '--harness', harness];
    const checkOptions = { expectFail: true, env: { HOME: home, CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'), PATH: fakeBin } };
    const install = runCli(cli, ['install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skills,
      '--instructions', file, '--no-claude-settings', '--yes'], { env: { HOME: home } });
    const installed = readFileSync(file, 'utf8');
    expect(installed).toStartWith(original);
    const result = runCli(cli, checkArgs, checkOptions);
    expect(result.out).not.toContain('No gaps detected.');
    expect(result.out).toMatch(/gap: legacy routing.*manual migration/i);
    expect(install.out).toContain('legacy routing text remains outside the Axstack block; preserved for manual migration');
    expect(readFileSync(file, 'utf8')).toBe(installed);
    writeFileSync(`${file}.other`, original);
    const existingConflict = runCli(cli, ['check', '--skills-dir', skills, '--instructions', `${file}.other`], checkOptions);
    expect(existingConflict.out).toContain('instruction conflict:');
    expect(existingConflict.out).toMatch(/gap: legacy routing.*manual migration/i);
    expect(readFileSync(`${file}.other`, 'utf8')).toBe(original);
    runCli(cli, ['uninstall', '--skills-dir', skills, '--instructions', file, '--no-claude-settings', '--yes'], { env: { HOME: home } });
    expect(readFileSync(file, 'utf8')).toBe(original);
  }
});

test('installed block rejects additional launched author or writer routes', () => {
  const text = renderInstructionBlock().replace(/`/g, '');
  expect(rules.drivers(text)).toBe(true);
  for (const extra of ['Use t3_thread_launch for writers.', 'Authors and top-level drivers use t3_thread_launch.']) {
    expect(rules.drivers(`${text}\n${extra}`)).toBe(false);
  }
});

test('top-level permission cannot be restored beside the restricted instruction', () => {
  const text = renderInstructionBlock().replace(/`/g, '');
  expect(rules.drivers(text)).toBe(true);
  for (const extra of [
    'The user authorizes Axstack drivers to launch top-level driver threads.',
    'Use t3_thread_launch for top-level drivers.',
    'Top-level drivers may use t3_thread_launch without an explicit user request.',
  ]) expect(rules.drivers(`${text}\n${extra}`), extra).toBe(false);
});

test('driver launch guard accepts equivalent restrictions and rejects inversions', () => {
  const equivalent = 'Only after an explicit user request, top-level drivers launch through t3_thread_launch.';
  expect(guardedDriverLaunches(equivalent)).toBe(true);
  expect(guardedDriverLaunches('Top-level drivers require an explicit user request before launching.')).toBe(true);
  for (const changed of [equivalent.replace('Only after', 'Without'),
    equivalent.replace('explicit user request', 'implicit consent'),
    'Top-level drivers do not require an explicit user request.']) {
    expect(guardedDriverLaunches(changed), changed).toBe(false);
  }
});
