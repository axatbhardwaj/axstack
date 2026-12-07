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
// A claim is its slots, each exactly once, plus commas; any other word is residue, so it fails closed.
const skeleton = (clause, slots) => slots.reduce((rest, [slot, mark]) => rest.replace(slot, mark),
  clause.trim().toLowerCase().replace(/[.]$/, '')).replace(/,/g, ' , ').replace(/\s+/g, ' ').trim();
const fills = (shape, marks) => shape.replace(/[ ,]/g, '').split('').sort().join('') === marks;
// A focus word inside the purpose ("for only one", "to only start", "to start only one", "one Stream Driver only per stream")
// attaches to the target, so it becomes an R mark before T.
const focus = '(only |solely |exclusively )?';
// The target names the stream's rotation successor; P places the launch on the Coordinator's host or a linked worker.
const coordinatorSlots = [
  [new RegExp(`\\b(?:for ${focus}|to ${focus}(?:start|launch) ${focus})(?:one|a single) stream driver ${focus}(?:per|for each) stream or (?:its|that stream's) rotation successor\\b`, 'g'),
    (...groups) => ` ${'R '.repeat(groups.slice(1, 5).filter(Boolean).length)}T `],
  [/\bon (?:its|the coordinator's) (?:own )?host or a linked (?:fleet )?worker\b/g, ' P '],
  [/\b(?:an? |the )?coordinators?\b/g, ' A '],
  [/\b(?:uses?|calls?|invokes?|runs?) t3_thread_launch\b/g, ' V '],
  [/\b(?:only|solely|exclusively)\b/g, ' R '],
  [/\b(?:does|may|can)\b/g, ' '],
];
// The restriction must attach to the target or the verb, never to the actor, the tool or the placement.
const coordinatorClaim = (clause) => {
  const shape = skeleton(clause, coordinatorSlots);
  const core = shape.replace(/\s*,?\s*\bP\b\s*,?/g, ' ').trim();
  return fills(shape, 'APRTV') && /R [TV]|T(?: ,)? R(?! A)/.test(core);
};
const delegateSlots = [
  [/\b(?:for )?\b(?:(?:every|each) delegated role|all delegated roles)\b/g, ' Q '],
  [/\bincluding authors\b/g, ' I '],
  [/(?:\bwith )?\(?isolation:"worktree"\)?/g, ' W '],
  [/\b(?:uses?|runs?|invokes?|calls?) delegate_task\b/g, ' U '],
  [/\b(?:routes?|dispatch(?:es)?)\b(.*?)\b(?:via|through|using|with) delegate_task\b/g, ' U $1'],
];
// Isolation must qualify the author inclusion; attached to the tool it would cover every delegated role.
const delegateClaim = (clause) => {
  const shape = skeleton(clause, delegateSlots);
  return fills(shape, 'IQUW') && /I W/.test(shape);
};
// Closed-class anaphors, conjunctions and additive or exceptive particles: such a clause continues the one before it.
// Subject and object pronouns count anywhere ("Then it …"); "its" does not, so possessive neighbours stay independent.
const continues = /^(?:it|its|they|their|this|that|these|those|such|same|the same|and|or|but|plus)\b|\b(?:it|they|them|also|too|as well|likewise|similarly|additionally|except\w*|exempt\w*|exclud\w*)\b/i;
// Retry the start-anchored list after a leading modifier ("For reviewers, this is optional").
const continuesClause = (clause) => continues.test(clause) || continues.test(clause.replace(/^[^,]*,\s*/, ''));
// Split "…, and it/they/also …" at the clause boundary while keeping noun lists intact.
const clausesOf = (text) => sentences(text).flatMap((sentence) => sentence.split(/,?\s+and\s+(?=(?:it|they|also|additionally)\b)/i));
// Ownership: every clause on the topic, and every clause continuing one, must be a complete claim.
const owns = (topic, claim) => (text) => {
  let open = false;
  const owned = clausesOf(text).map((clause) => clause.trim()).filter((clause) => {
    open = topic.test(clause) || (open && continuesClause(clause));
    return open;
  });
  return owned.length > 0 && owned.every(claim);
};
// A Coordinator stream placement belongs to the cross-host hand-off sentence, owned by its own fleet rule.
const coordinatorLaunches = owns(/(?<!-)\bcoordinat\w*\b(?! stream placement)/i, coordinatorClaim);
const delegatesEveryRole = owns(/\bdelegate_task\b/, delegateClaim);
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
  delegates: ['Use delegate_task for every delegated role, including authors with isolation:"worktree".',
    'For each delegated role, including authors with isolation:"worktree", use delegate_task.',
    'Route all delegated roles, including authors (isolation:"worktree"), through delegate_task.'],
  drivers: ['Use t3_thread_launch for top-level drivers only on explicit user request.', 'Only following an explicit user request, top-level drivers run using t3_thread_launch.'],
  coordinator: ['The Coordinator calls t3_thread_launch solely to start a single Stream Driver for each stream or its rotation successor, on its own host or a linked worker.',
    'A Coordinator calls t3_thread_launch only to start a single Stream Driver for each stream or its rotation successor, on its host or a linked worker.',
    'Only for one Stream Driver per stream or its rotation successor, a Coordinator uses t3_thread_launch on its host or a linked worker.',
    'For a single Stream Driver per stream or its rotation successor only, a Coordinator calls t3_thread_launch on its host or a linked worker.',
    'Coordinator uses t3_thread_launch for one Stream Driver per stream or its rotation successor only, on the Coordinator\'s host or a linked fleet worker.',
    'On its host or a linked worker, only for one Stream Driver per stream or its rotation successor does a Coordinator use t3_thread_launch.',
    'A Coordinator may use t3_thread_launch only for one Stream Driver per stream or its rotation successor, on its host or a linked worker.'],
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
  text.replace(/\brotation successor\b/gi, 'replacement'),
  text.replace(/\ba linked (worker)\b/gi, 'any $1'),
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

describe('Coordinator and delegated-role rules over the rendered block', () => {
  const block = renderInstructionBlock().replaceAll('`', '');
  const clauses = sentences(block);
  const shipped = {
    coordinator: 'A Coordinator uses t3_thread_launch only for one Stream Driver per stream or its rotation successor, on its host or a linked worker',
    delegates: 'Use delegate_task for every delegated role, including authors with isolation:"worktree"',
  };
  // Derive the owning clause through the rule, as checkRule does, and keep every sibling clause.
  const swap = (name, change) => {
    const targets = clauses.filter(rules[name]);
    expect(targets.length, name).toBeGreaterThan(0);
    return clauses.map((clause) => (targets.includes(clause) ? change(clause) : clause)).join('. ');
  };
  // Collect every wrong verdict so one run reports the whole class.
  const mismatches = (name, cases) => cases
    .filter(([change, expected]) => rules[name](swap(name, change)) !== expected)
    .map(([change, expected]) => `${expected ? 'rejected' : 'accepted'}: ${change(shipped[name])}`);
  const replace = (text, expected) => [() => text, expected];

  test('the intact rendered block satisfies both rules', () => {
    expect(rules.coordinator(block), 'coordinator').toBe(true);
    expect(rules.delegates(block), 'delegates').toBe(true);
  });

  test('placement class: the restriction may attach to the target or the verb, never to the actor or the tool', () => {
    const where = ', on its host or a linked worker';
    const placements = [
      [true, (a, v, r, t) => `${a} ${v}s t3_thread_launch ${r} ${t}`],
      [true, (a, v, r, t) => `${a} ${v}s t3_thread_launch ${t} ${r}`],
      [true, (a, v, r, t) => `${a} ${r} ${v}s t3_thread_launch ${t}`],
      [true, (a, v, r, t) => `${r} ${t}, ${a} ${v}s t3_thread_launch`],
      [true, (a, v, r, t) => `${t} ${r}, ${a} ${v}s t3_thread_launch`],
      [true, (a, v, r, t) => `${r} ${t} does ${a} ${v} t3_thread_launch`],
      [true, (a, v, r) => `${a} ${v}s t3_thread_launch to ${r} start a single Stream Driver for each stream or its rotation successor`],
      [true, (a, v, r) => `${a} ${v}s t3_thread_launch to start ${r} one Stream Driver per stream or its rotation successor`],
      [true, (a, v, r) => `${a} ${v}s t3_thread_launch for one Stream Driver ${r} per stream or its rotation successor`],
      [true, (a, v, r) => `${a} ${v}s t3_thread_launch for ${r} one Stream Driver per stream or its rotation successor`],
      [false, (a, v, r, t) => `${r} ${a} ${v}s t3_thread_launch ${t}`],
      [false, (a, v, r, t) => `${t}, ${r} ${a} ${v}s t3_thread_launch`],
      [false, (a, v, r, t) => `${a} ${v}s ${r} t3_thread_launch ${t}`],
      [false, (a, v, _r, t) => `${a} ${v}s t3_thread_launch ${t}`],
      [false, (a, v, r) => `${a} ${v}s t3_thread_launch ${r} to ${r} start one Stream Driver per stream or its rotation successor`],
      [false, (a, v, r, t) => `${a} ${v}s t3_thread_launch ${r} ${t} during dry runs`],
    ];
    const cases = [];
    for (const [expected, place] of placements) {
      for (const a of ['a Coordinator', 'Coordinator', 'the Coordinator']) {
        for (const v of ['use', 'call', 'invoke', 'run']) {
          for (const r of ['only', 'solely', 'exclusively']) {
            for (const t of ['for one Stream Driver per stream or its rotation successor',
              'to start a single Stream Driver for each stream or its rotation successor']) {
              cases.push(replace(`${place(a, v, r, t)}${where}`, expected));
            }
          }
        }
      }
    }
    expect(mismatches('coordinator', cases)).toEqual([]);
  });

  test('named wording: equivalents pass and inversions, narrowing and broadening fail', () => {
    const named = {
      coordinator: [
        ...['Coordinator calls t3_thread_launch only for one Stream Driver per stream or its rotation successor, on its host or a linked worker',
          'The Coordinator calls t3_thread_launch solely to start a single Stream Driver for each stream or its rotation successor, on its own host or a linked worker',
          'Coordinator uses t3_thread_launch for one Stream Driver per stream or its rotation successor only, on its host or a linked worker',
          'On its host or a linked worker, only for one Stream Driver per stream or its rotation successor does a Coordinator use t3_thread_launch',
          'A Coordinator only uses t3_thread_launch for one Stream Driver per stream or its rotation successor, on its host or a linked worker',
          'Coordinators use t3_thread_launch only for one Stream Driver per stream or that stream\'s rotation successor, on its host or a linked worker',
          'A Coordinator uses t3_thread_launch for one Stream Driver per stream or its rotation successor, only, on its host or a linked worker'].map((text) => replace(text, true)),
        ...['', 'A Coordinator only bars t3_thread_launch for one Stream Driver per stream or its rotation successor, on its host or a linked worker',
          'A Coordinator uses t3_thread_launch for one Stream Driver per stream or its rotation successor only during dry runs, on its host or a linked worker',
          'A Coordinator uses t3_thread_launch only for one Stream Driver per stream or its rotation successor or reviewers, on its host or a linked worker',
          'A Coordinator uses t3_thread_launch also for one Stream Driver per stream or its rotation successor, on its host or a linked worker',
          'A Coordinator uses t3_thread_launch only for many Stream Drivers per stream or its rotation successor, on its host or a linked worker',
          'A Coordinator uses t3_thread_launch only for one Stream Driver per stream or any replacement, on its host or a linked worker',
          'A Coordinator uses t3_thread_launch only for one Stream Driver per stream or its rotation successor, on any host',
          'A Coordinator uses t3_thread_launch only for one Stream Driver per stream or its rotation successor',
          'A Coordinator uses t3_thread_launch only for one Stream Driver per stream, on its host or a linked worker',
          'A cross-host Coordinator uses t3_thread_launch only for one Stream Driver per stream or its rotation successor, on its host or a linked worker',
          'Only a Coordinator uses t3_thread_launch for one Stream Driver per stream or its rotation successor, on its host or a linked worker',
          'Only on its host or a linked worker, a Coordinator uses t3_thread_launch for one Stream Driver per stream or its rotation successor',
          'A Coordinator uses only t3_thread_launch for one Stream Driver per stream or its rotation successor, on its host or a linked worker'].map((text) => replace(text, false)),
      ],
      delegates: [
        ...['For every delegated role, including authors with isolation:"worktree", run delegate_task',
          'For each delegated role, including authors with isolation:"worktree", use delegate_task',
          'Route all delegated roles, including authors (isolation:"worktree"), through delegate_task'].map((text) => replace(text, true)),
        // Isolation attached to the tool puts every delegated role in a worktree, not only authors.
        ...['', 'For every delegated role including authors, run delegate_task with isolation:"worktree"',
          'Use delegate_task with isolation:"worktree" for every delegated role, including authors',
          'Ban delegate_task use for all delegated roles including authors (isolation:"worktree")',
          'Use delegate_task for every role, including authors with isolation:"worktree"',
          'Use delegate_task for small delegated roles including authors (isolation:"worktree")',
          'Use delegate_task for overall delegated roles including authors (isolation:"worktree")',
          'Use delegate_task for every delegated role except reviewers, including authors with isolation:"worktree"',
          'Use delegate_task for every delegated role, including authors with isolation:"worktree" only during dry runs',
          'Waive delegate_task for every delegated role, including authors with isolation:"worktree"'].map((text) => replace(text, false)),
      ],
    };
    for (const [name, cases] of Object.entries(named)) expect(mismatches(name, cases), name).toEqual([]);
  });

  test('residue and whole-word classes: a foreign word in any gap, or a letter fused to any word, fails closed', () => {
    for (const name of ['coordinator', 'delegates']) {
      const words = shipped[name].split(' ');
      const cases = [];
      for (let gap = 0; gap <= words.length; gap++) {
        for (const foreign of ['never', 'reviewers', 'small']) cases.push(replace(words.toSpliced(gap, 0, foreign).join(' '), false));
      }
      for (let index = 0; index < words.length; index++) {
        for (const fused of [`sm${words[index]}`, `${words[index]}ow`]) cases.push(replace(words.with(index, fused).join(' '), false));
      }
      expect(mismatches(name, cases), name).toEqual([]);
    }
  });

  test('sibling class: contradicting clauses before or after the claim fail, unrelated clauses pass', () => {
    const siblings = {
      coordinator: {
        after: ['A Coordinator also launches reviewers with t3_thread_launch', 'Coordinators may use t3_thread_launch for reviewers',
          'The Coordinator may open reviewer threads', 'It also launches reviewers', 'They may open reviewer threads',
          'This covers reviewers', 'And reviewers', 'Reviewers likewise', 'Reviewers are exempt', 'Then it launches reviewers',
          'For reviewers, they may launch them'],
        before: ['A Coordinator also launches reviewers with t3_thread_launch', 'Coordinators may use t3_thread_launch for reviewers',
          'The Coordinator may open reviewer threads'],
        joined: [', and it also launches reviewers', '; reviewers too'],
      },
      delegates: {
        after: ['Ban delegate_task for authors', 'Do not run delegate_task for reviewers', 'Exclude reviewers from delegate_task',
          'Keep reviewers off delegate_task', 'Except reviewers', 'It is optional for reviewers', 'Reviewers are excluded',
          'Waive delegate_task for reviewers', 'For reviewers, it is optional', 'For reviewers, this is optional'],
        before: ['Exclude reviewers from delegate_task', 'Ban delegate_task for authors', 'Waive delegate_task for reviewers'],
        joined: [', and it is optional for reviewers', '; reviewers too'],
      },
    };
    const unrelated = 'Never use harness-native subagent tools for delegated work';
    for (const [name, { after, before, joined }] of Object.entries(siblings)) {
      expect(mismatches(name, [
        ...after.map((sibling) => [(clause) => `${clause}. ${sibling}`, false]),
        ...before.map((sibling) => [(clause) => `${sibling}. ${clause}`, false]),
        ...joined.map((tail) => [(clause) => `${clause}${tail}`, false]),
        [(clause) => `${clause}. ${unrelated}`, true],
        [(clause) => `${unrelated}. ${clause}`, true],
      ]), name).toEqual([]);
    }
  });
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
