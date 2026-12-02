import { expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { checkRule, loadedReferences, prohibits, requires, sentences } from './prose-contract.js';
import { readSkillFile } from './skill-source.js';

const root = `${import.meta.dir}/../..`;
const read = (path) => existsSync(`${root}/${path}`) ? readFileSync(`${root}/${path}`, 'utf8') : '';
// A missing reference is a contract failure, not an import or setup error.
const ooda = () => read('skills/axstack/references/ooda.md');
const link = '../axstack/references/ooda.md';
const hook = `Follow [OODA](${link}) at each step.`;
const targets = ['align', 'audit', 'debug', 'implement', 'improve', 'perf', 'review', 'spec', 'tickets', 'watch']
  .map((name) => `axstack-${name}`);
// Mirrors the denial guard in prose-contract.js.
const denied = /\b(?:no|not|never|skip|avoid\w*|optional(?:ly)?|may)\b/i;

// Each conflict is a positive sentence that contradicts a guard when appended.
const conflicts = {
  adviser: [[/\badvis(?:er|or)s?\b[\s\S]*\b(?:decid|approv|clear)\w*/i]],
  brief: [[/\bworkers?\b[\s\S]*\b(?:use|follow|apply|run)\w*\b[\s\S]*\bOODA\b/i],
    [/\bOODA\b[\s\S]*\b(?:overrides?|governs?|supersedes?|outranks?|replaces?)\b/i]],
  userHold: [[/\buser holds?\b/i, /\b(?:reserve|limit|restrict|narrow|clear|convert|lift|release)\w*/i]],
  poll: [[/\bpoll\w*/i, /\bdelegates?\b/i], [/\bsleep\w*/i]],
  budget: [[/\bdiagnostic probes?\b/i, /\b(?:count|charg)\w*/i],
    [/\bcandidate-effect probes?\b/i, /\b(?:exempt|exclud|uncount|ignor|waiv)\w*/i],
    [/\b(?:reset|expand|extend|refresh|raise)\w*/i, /\bbudgets?\b/i]],
  reportOnly: [[/\breport-only\b/i, /\b(?:mutat|push|merg|edit|commit|repair|fix)\w*/i],
    [/\breport-only\b/i, /\b(?:block|stop|halt|forbid|bar|prevent)\w*/i, /\b(?:dispatch|maintenance|merge|authorized)\b/i],
    [/\b(?:authorized maintenance|maintenance wake|dispatch)\b/i, /\breport-only\b|\breports? only\b/i],
    [/\b(?:every|all|each)\b/i, /\breport-only\b/i]],
  stop: [[/\b(?:stop|halt|pause|block|freez)\w*\s+(?:the\s+|all\s+|any\s+)?independent\b/i],
    [/\b(?:run-wide holds?|user stops?)\b/i, /\b(?:only|just|affected|continue|independent)\b/i],
    [/\bserializ\w*|\bone at a time\b/i, /\bready batch\b|\bindependent\b/i]],
};
const conflicted = (text, keys = []) => keys.some((key) => conflicts[key].some((terms) => requires(text, ...terms)));

const definedBeforeUse = (text) => {
  const definition = text.search(/Observe-Orient-Decide-Act \(OODA\)/i);
  const use = text.search(/(?<!\()\bOODA\b/);
  return definition >= 0 && (use < 0 || definition < use);
};

// [name, concepts, rewording, inversions, options]; options.bind holds a
// directional regex that ties the subject to its rule.
const rules = [
  ['drivers use OODA', [/\bdrivers?\b/i, /\b(?:use|follow|apply)\b/i, /\bOODA\b/],
    'Driver threads follow OODA', [[/\bdrivers?\b/gi, 'workers']],
    { bind: /\bdrivers?\b[\s\S]*\b(?:use|follow|apply)\b[\s\S]*\bOODA\b/i, conflicts: ['brief'] }],
  ['workers follow their brief', [/\bworkers?\b/i, /\bfollow\w*/i, /\bbriefs?\b/i],
    'Dispatched workers follow their dispatch brief', [[/\bbrief\b/gi, 'OODA']],
    { bind: /\bworkers?\b[\s\S]*\bfollow\w*[\s\S]*\bbriefs?\b/i, conflicts: ['brief'] }],
  ['grants no authority change',
    [/\bauthority\b/i, /\brole\b/i, /\bdispatch\b/i, /\bwake\b/i, /\brecord\b/i, /\battempt\b/i, /\bhold\b/i, /\bchanges?\b/i],
    'OODA grants no authority, role, dispatch, wake, record, attempt, or hold change',
    [[/\bgrants? no\b/gi, 'grants']], { prohibition: /\bgrants? no\b/i }],
  ['phase contract or dispatch brief governs on conflict',
    [/\bconflicts?\b/i, /\bphase contracts?\b/i, /\bdispatch briefs?\b/i, /\b(?:governs?|prevails?|wins?)\b/i],
    'When they conflict, the phase contract or the dispatch brief prevails',
    [[/\b(?:phase contract|dispatch brief)\b/gi, 'OODA']], { conflicts: ['brief'] }],
  ['observe current authorized phase sources',
    [/\bobserve\b/i, /\bcurrent\b/i, /\bauthorized\b/i, /\bphase\b/i, /\brepo\b/i, /\bforge\b/i, /\bruntime\b/i,
      /\blogs?\b/i, /\bexisting advice\b/i, /\brun record\b/i, /\bas applicable\b/i],
    'Observe: read the current authorized phase sources (repo, forge, runtime, logs, existing advice and run record) as applicable',
    [[/\bcurrent\b/gi, 'remembered'], [/\bauthorized\b/gi, 'any']]],
  ['memory, prior reads and guesses are not facts', [/\bmemory\b/i, /\bprior reads\b/i, /\bguess\w*/i, /\bfacts?\b/i],
    'Memory, prior reads and guesses do not count as facts', [[/\bnot /gi, '']], { prohibition: /\bnot\b/i }],
  ['unreadable facts are unknown', [/\b(?:mark|record|treat)\w*/i, /\bunreadable\b/i, /\bfacts?\b/i, /\bunknown\b/i],
    'Record each unreadable fact as unknown', [[/\bunknown\b/gi, 'known']]],
  ['valid unchanged receipts are readable facts', [/\bvalid\b/i, /\bunchanged\b/i, /\breceipts?\b/i, /\breadable facts?\b/i],
    'A valid, unchanged receipt counts as a readable fact', [[/\bunchanged\b/gi, 'changed']]],
  ['orient compares facts',
    [/\borient\b/i, /\bcompar\w*/i, /\bfacts\b/i, /\bscope\b/i, /\bspec\b/i, /\binvariants\b/i, /\bprior failures\b/i,
      /\breceipts\b/i, /\bas applicable\b/i],
    'Orient: compare facts with the scope, spec, invariants, prior failures and receipts as applicable',
    [[/\bcompar\w*/gi, 'ignore']]],
  ['route scope mismatches to owner', [/\b(?:route|send)\w*/i, /\bscope\b/i, /\bmismatch\w*/i, /\bowners?\b/i],
    'Send each scope mismatch to its owner', [[/\bowners?\b/gi, 'worker']]],
  ['changed inputs invalidate affected receipts', [/\bchanged inputs?\b/i, /\binvalidat\w*/i, /\baffected\b/i, /\breceipts?\b/i],
    'A changed input invalidates the affected receipts', [[/\binvalidat\w*/gi, 'confirm']]],
  ['decide one bounded step', [/\bdecide\b/i, /\bone\b/i, /\bbounded\b/i, /\bstep\b/i, /\bready batch\b/i, /\bcheck\b/i],
    'Decide: choose one bounded step or ready batch with its check', [[/\bbounded\b/gi, 'open-ended']]],
  ['contracts set who decides',
    [/\bcontracts?\b/i, /\b(?:set|define)s?\b/i, /\bwho decides\b/i, /\bdriver\b/i, /\buser\b/i, /\badvice\b/i, /\binforms?\b/i],
    'Contracts define who decides (driver or user) and when advice informs that decision',
    [[/\bdriver or user\b/gi, 'advisers']], { conflicts: ['adviser'] }],
  ['advisers never decide, approve or clear holds',
    [/\badvis(?:er|or)s?\b/i, /\bdecid\w*/i, /\bapprov\w*/i, /\bclear\w*/i, /\bholds?\b/i],
    'An adviser never decides, approves or clears holds', [[/\bnever\b/gi, 'always']],
    { prohibition: /\bnever\b/i, conflicts: ['adviser'] }],
  ['OODA never converts or clears user holds', [/\bOODA\b/, /\bconverts?\b/i, /\bclears?\b/i, /\buser holds?\b/i],
    'OODA never clears or converts a user hold', [[/\bnever\b/gi, 'always']],
    { prohibition: /\bnever\b/i, conflicts: ['userHold'] }],
  ['act on the smallest checkable step', [/\bact\b/i, /\bsmallest\b/i, /\bcheckable\b/i, /\bstep\b/i],
    'Act: perform the smallest checkable step', [[/\bsmallest\b/gi, 'largest']]],
  ['report-only work reports', [/\breport-only\b/i, /(?<![\w-])report(?![\w-])/i],
    'During report-only work, report findings', [[/(?<![\w-])report(?![\w-])/gi, 'merge']], { conflicts: ['reportOnly'] }],
  ['observe results when next permitted', [/\bobserve\b/i, /\bresults?\b/i, /\bnext permitted\b/i],
    'Observe the results at the next permitted point', [[/\bnext permitted\b/gi, 'continuous']]],
  ['never poll running delegates or sleep-loop', [/\bpoll\w*/i, /\brunning delegates?\b/i, /\bsleep-loop\w*|\bsleep loops?\b/i],
    'Never poll a running delegate or run a sleep loop', [[/\bnever\b/gi, 'always']],
    { prohibition: /\bnever\b/i, conflicts: ['poll'] }],
  ['owning phase sets attempt or round budget counts',
    [/\bowning phase\b/i, /\b(?:sets?|owns?|defines?)\b/i, /\battempt\b/i, /\bround\b/i, /\bbudgets?\b/i, /\bcounts?\b/i],
    'The owning phase defines attempt and round budget counts', [[/\bowning phase\b/gi, 'OODA']],
    { bind: /\bowning phase\b[\s\S]*\b(?:sets?|owns?|defines?)\b/i, conflicts: ['budget'] }],
  ['OODA never resets or expands budgets', [/\bOODA\b/, /\breset\w*/i, /\bexpand\w*/i, /\bbudgets?\b/i],
    'OODA never expands or resets a budget', [[/\bnever\b/gi, 'always']],
    { prohibition: /\bnever\b/i, conflicts: ['budget'] }],
  ['stop affected work at exit, hold or budget end',
    [/\bexit\b/i, /\bhold\b/i, /\bbudget end\b/i, /\bstop\b/i, /\baffected\b/i, /\bwork\b/i],
    'At an exit, a hold or the budget end, stop the affected work', [[/\baffected\b/gi, 'all']], { conflicts: ['stop'] }],
  ['continue independent authorized work', [/\bcontinue\b/i, /\bindependent\b/i, /\bauthorized\b/i, /\bwork\b/i],
    'Continue the independent authorized work', [[/\bcontinue\b/gi, 'halt']], { conflicts: ['stop'] }],
];

const accepts = ([, concepts, , , { bind, prohibition, conflicts: keys } = {}]) => (text) => {
  const terms = bind ? [...concepts, bind] : concepts;
  return (prohibition ? prohibits(text, prohibition, ...terms) : requires(text, ...terms)) && !conflicted(text, keys);
};
const rule = (name) => rules.find(([key]) => key === name);

test('OODA reference: title defines the term before use', () => {
  const text = ooda();
  const check = (source) => requires(source, /Observe-Orient-Decide-Act \(OODA\)/i) && definedBeforeUse(source);
  checkRule(text, check, '# Observe-Orient-Decide-Act (OODA) loop',
    [[/Observe-Orient-Decide-Act \(OODA\)/gi, 'OODA']], [/Observe-Orient-Decide-Act/i]);
  expect(check(`Drivers use OODA. ${text}`), 'use before definition').toBe(false);
});

for (const row of rules) {
  const [name, concepts, rewording, inversions, { prohibition } = {}] = row;
  test(`OODA reference: ${name}`, () => {
    const text = ooda();
    const check = accepts(row);
    expect(sentences(text).filter(check), 'missing or ambiguous instruction').toHaveLength(1);
    checkRule(text, check, rewording, [...inversions, ...(prohibition ? [] : [[/^/, 'Do not ']])], concepts);
  });
}

const appended = (name, sentence) => accepts(rule(name))(`${ooda()}\n${sentence}\n`);

test('OODA reference: advisers never decide, approve or clear holds', () => {
  for (const sentence of ['Advisers decide the next step.', 'Advisers approve the spec.', 'Advisers clear holds.']) {
    expect(appended('advisers never decide, approve or clear holds', sentence), sentence).toBe(false);
    expect(appended('contracts set who decides', sentence), sentence).toBe(false);
  }
  expect(appended('advisers never decide, approve or clear holds', 'The driver reads existing advice.')).toBe(true);
});

test('OODA reference: the dispatch brief outranks OODA for workers', () => {
  for (const sentence of ['Workers follow OODA over their brief.', 'OODA overrides the dispatch brief.', 'On conflict, OODA governs.']) {
    expect(appended('workers follow their brief', sentence), sentence).toBe(false);
    expect(appended('phase contract or dispatch brief governs on conflict', sentence), sentence).toBe(false);
  }
});

test('OODA reference: user holds stay with their owner', () => {
  const text = ooda();
  expect(text).not.toMatch(/reserve user holds/i);
  for (const sentence of ['Reserve user holds strictly for recorded safety or policy gates.', 'OODA clears user holds after a green check.']) {
    expect(appended('OODA never converts or clears user holds', sentence), sentence).toBe(false);
  }
});

test('OODA reference: owning phase budget accounting cannot be inverted', () => {
  const name = 'owning phase sets attempt or round budget counts';
  // Debug keeps diagnostic probes outside fix attempts; Perf counts failed candidate-effect probes.
  expect(appended(name, 'Count Debug diagnostic probes as fix attempts.'), 'uncounted Debug probe charged').toBe(false);
  expect(appended(name, 'Exempt failed Perf candidate-effect probes from attempt counts.'), 'counted Perf probe exempted').toBe(false);
  expect(appended(name, 'Debug keeps diagnostic probes outside fix attempts.')).toBe(true);
  expect(appended(name, 'Perf counts failed candidate-effect probes as attempts.')).toBe(true);
  expect(appended('OODA never resets or expands budgets', 'Reset the attempt budget after each observation.')).toBe(false);
});

test('OODA reference: report-only scope binds only the report-only step', () => {
  const name = 'report-only work reports';
  // The same non-author Watch driver reports on a peer wake and maintains on an authorized wake.
  for (const sentence of [
    'A non-author Watch driver on a report-only peer wake merges the PR.',
    'A non-author Watch driver on an authorized maintenance wake reports only.',
    'Report-only work blocks authorized dispatch and Watch maintenance.',
    'Treat every Watch wake as report-only.',
  ]) expect(appended(name, sentence), sentence).toBe(false);
  for (const sentence of [
    'A non-author Watch driver on a report-only peer wake reports findings.',
    'A non-author Watch driver on an authorized maintenance wake runs that maintenance.',
  ]) expect(appended(name, sentence), sentence).toBe(true);
});

test('OODA reference: stops stay scoped without narrowing run-wide holds', () => {
  for (const name of ['stop affected work at exit, hold or budget end', 'continue independent authorized work']) {
    for (const sentence of [
      'A scoped hold stops independent authorized work.',
      'A run-wide hold or user stop halts only affected work.',
      'At a hold, serialize the ready batch.',
    ]) expect(appended(name, sentence), `${name}: ${sentence}`).toBe(false);
    expect(appended(name, 'A run-wide hold or user stop halts all work.'), name).toBe(true);
  }
});

test('OODA reference: size and writing limits', () => {
  const text = ooda();
  expect(text.length).toBeGreaterThan(0);
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1201);
  expect(text).not.toMatch(/\bmay\b/i);
  expect(text).not.toContain('/');
  expect(text).not.toMatch(/axstack-(?:advisor|escalation)-/);
});

// Only phase prose collisions with perf.test.js rules matter for the shared hook.
const perfClauses = /Performance loop|routed phase|entry point|regression|optimization discovery|accepted change|make X faster|acceptance checks/i;
const readyWork = 'Drivers follow [Parallel-first ready work](../axstack/references/parallel-first.md#ready-work). '
  + 'Workers keep their assigned\nscope and never dispatch.';
const hookAccepts = (text) => loadedReferences(text).includes(link) && !sentences(text).some((sentence) =>
  /\bOODA\b/.test(sentence) && (denied.test(sentence) || /\b(?:workers?|subagents?|delegates?|reviewers?)\b/i.test(sentence)));

for (const name of targets) {
  test(`OODA hook: ${name} drivers load the reference`, () => {
    const source = read(`skills/${name}/SKILL.md`);
    expect(hookAccepts(source)).toBe(true);
    expect(existsSync(`${root}/skills/${name}/${link}`)).toBe(true);
    expect(loadedReferences(source.replace(hook, ''))).not.toContain(link);
    expect(loadedReferences(source.replace(hook, `Never follow [OODA](${link}) at each step.`))).not.toContain(link);
    expect(loadedReferences(source.replace(hook, `Consult [OODA](${link}) at each step.`))).toContain(link);
    expect(hookAccepts(`${source}\nNever follow [OODA](${link}).\n`), 'appended conflict').toBe(false);
    expect(hookAccepts(`${source}\nWorkers follow [OODA](${link}) at each step.\n`), 'recipient drift').toBe(false);
  });

  // Exempt exact prompt-byte contract (AGENTS.md; precedent perf.test.js:36):
  // the shared Usage paragraph keeps fixed bytes and placement.
  test(`OODA hook: ${name} exact Usage paragraph after Ready work`, () => {
    const source = read(`skills/${name}/SKILL.md`);
    expect(Buffer.byteLength(hook)).toBe(58);
    expect(hook).not.toMatch(denied);
    expect(hook).not.toMatch(perfClauses);
    const paragraphs = source.split('\n\n');
    const index = paragraphs.indexOf(readyWork);
    expect(index, 'Ready-work paragraph').toBeGreaterThan(-1);
    expect(paragraphs[index + 1]).toBe(hook);
    expect(paragraphs[index + 2] ?? '').not.toMatch(/^Load and follow /);
    expect(source.split(hook)).toHaveLength(2);
  });
}

test('OODA stays out of always-loaded references and non-target skills', () => {
  const skills = readdirSync(`${root}/skills`).filter((name) => existsSync(`${root}/skills/${name}/SKILL.md`));
  for (const name of targets) expect(skills).toContain(name);
  const others = skills.filter((name) => !targets.includes(name));
  expect(others.length).toBeGreaterThan(0);
  for (const name of others) expect(read(`skills/${name}/SKILL.md`), name).not.toMatch(/ooda\.md|\bOODA\b/);
  for (const name of ['contracts.md', 'lifecycle.md', 'routing.md']) {
    expect(read(`skills/axstack/references/${name}`), name).not.toMatch(/ooda\.md|\bOODA\b/);
  }
});

for (const name of ['axstack-review', 'axstack-watch']) {
  test(`OODA hook survives split loading: ${name}`, () => {
    const path = `${root}/skills/${name}/SKILL.md`;
    const loaded = readSkillFile(path, 'utf8');
    expect(loaded).not.toMatch(/^Load and follow \[[^\]]+\]\(references\//m);
    const references = [...readFileSync(path, 'utf8').matchAll(/^Load and follow \[[^\]]+\]\((references\/[^)]+)\)/gm)];
    expect(references.length).toBeGreaterThan(0);
    for (const [, reference] of references) {
      const body = readFileSync(`${root}/skills/${name}/${reference}`, 'utf8').replace(/^#{2,3} [^\n]+\n\n/, '');
      const line = body.split('\n').find((text) => text.trim() && !text.includes(']('));
      expect(loaded, reference).toContain(line);
    }
    expect(loaded.split(hook)).toHaveLength(2);
  });
}
