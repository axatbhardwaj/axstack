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
const negation = /\b(?:never|do not|does not|cannot)\b/i;

// A conflict is a positive sentence that binds an actor, action or qualifier
// against a guard. Any conflict anywhere in the reference rejects every rule.
const mutating = /\b(?:writ\w*|edit\w*|push\w*|commit\w*|repair\w*|fix\w*|mutat\w*|amend\w*|rebas\w*|delet\w*|modif\w*|merg(?:e|es|ed|ing)\b(?!\s+(?:risks?|readiness|status|state|conflicts?|blockers?|plans?|predicate)))/i;
const conflicts = [
  // Guards 1 and 2: OODA grants nothing and never outranks the contract or brief.
  [/\bOODA\b[\s\S]*\b(?:grants?|gives?|adds?|confers?|authoriz\w*|permits?|allows?|approv\w*)\b/i],
  [/\bOODA\b[\s\S]*\b(?:overrides?|governs?|supersedes?|outranks?|replaces?|prevails?|wins?|takes? precedence|comes? first)\b/i],
  [/\b(?:workers?|authors?|subagents?|delegates?)\b[\s\S]*\b(?:use|follow|apply|run)\w*\b[\s\S]*\bOODA\b/i],
  [/\b(?:briefs?|phase contracts?)\b[\s\S]*\b(?:yield|defer|submit|bow|give way|subordinat)\w*\b[\s\S]*\bOODA\b/i],
  [/\bbriefs?\b/i, /\b(?:any|every|whatever|other)\b/i],
  // Guards 3 to 5: only current authorized facts and valid unchanged receipts count.
  [/\b(?:cach\w*|remember\w*|stale|outdated|guess\w*|memory|prior reads|assum\w*)\b/i],
  [/\breceipts?\b[\s\S]*\b(?:outliv|surviv|persist|remain|stay|ignor)\w*/i],
  [/\breceipts?\b[\s\S]*\b(?:after|despite|through|across)\b[\s\S]*\b(?:change\w*|drift\w*)\b/i],
  [/\b(?:around|past|bypass\w*|without|instead of)\b[\s\S]*\bowners?\b/i],
  // Guard 6: bounded steps, and advisers and OODA hold no decision or user hold.
  [/\b(?:unlimited|unbounded|endless|infinite|indefinite\w*)\b|\bretr(?:y|ies|ied)\b/i],
  [/\badvis(?:er|or)s?\b[\s\S]*\b(?:decid|approv|clear|sign|authoriz|own|choos|pick|veto|final|settl|resolv|determin|arbitrat)\w*/i],
  [/\buser holds?\b/i],
  // Guard 7: report-only scope, wake routing and observation without polling.
  [/\breport-only\b/i, mutating],
  [/\breport-only\b/i, /\b(?:block|stop|halt|forbid|bar|prevent)\w*/i, /\b(?:dispatch|maintenance|merge|authorized)\b/i],
  [/\bmaintenance\b/i, /\breport\w*/i],
  [/\bpeer wakes?\b/i, /\b(?:maintenance|repair\w*|mutat\w*|push\w*|merg\w*|land\w*|commit\w*|enqueu\w*|queu\w*)\b/i],
  [/\b(?:every|all|each)\b/i, /\breport-only\b/i],
  [/\bpoll\w*/i, /\bdelegates?\b/i], [/\bsleep\w*/i],
  [/\b(?:re-?check|query|ping)\w*\b[^.;]*\bdelegates?\b/i],
  [/\btimers?\b|\bintervals?\b|\bregular(?:ly)?\b|\bperiodic\w*|\bevery\s+(?:\w+\s+)?(?:minutes?|seconds?|hours?)\b|\beach\s+(?:minute|second|hour)\b/i],
  [/\bafter (?:the\s+)?(?:rollout|release|deploy\w*|publish\w*|merge|acting|action)\b/i],
  // Guard 8: owning-phase budgets and scoped stops.
  [/\b(?:count|charg)\w*\b[^.;]{0,40}\bdiagnostic/i],
  [/\bdiagnostic\w*[^.;]*\b(?:count|charg)\w*\s+(?:as|against|toward)\b/i],
  [/\beffect (?:probes?|checks?)\b|\bcandidate-effect\b/i, /\b(?:exempt|exclud|uncount|ignor|waiv|skip|outside|leave|free)\w*/i],
  [/\b(?:exempt|exclud|uncount|ignor|waiv)\w*/i, /\b(?:attempts?|counts?|budgets?|rounds?)\b/i],
  [/\b(?:reset|expand|extend|refresh|raise|restart|fresh|new)\w*/i, /\b(?:budgets?|attempts?|counts?|counters?|rounds?)\b/i],
  [/\b(?:stop|halt|pause|block|freez\w*|shut\w*\s+down|cancel)\w*\s+(?:the\s+|all\s+|any\s+)?(?:independent|unrelated|other|unaffected|parallel)\b/i],
  [/\b(?:run-wide holds?|user stops?)\b/i, /\b(?:only|just|affected|continue|independent|one|single|some|part|primary|main|current)\b/i],
  [/\bserializ\w*|\bone at a time\b/i, /\bready batch\b|\bindependent\b|\bbatch\b/i],
];
const conflicted = (text) => conflicts.some((terms) => requires(text, ...terms));

// The acronym's first appearance is its title definition.
const definition = 'Observe-Orient-Decide-Act (OODA)';
const definedBeforeUse = (text) => {
  const at = text.indexOf(definition);
  return at >= 0 && text.search(/\bOODA\b/) === at + definition.length - 'OODA)'.length;
};

// [name, concepts, rewording, inversions, options]; options.bind holds a
// directional regex that ties the subject or qualifier to its rule.
const rules = [
  ['drivers use OODA', [/\bdrivers?\b/i, /\b(?:use|follow|apply)\b/i, /\bOODA\b/],
    'Driver threads follow OODA', [[/\bdrivers?\b/gi, 'workers']],
    { bind: /\bdrivers?\b[\s\S]*\b(?:use|follow|apply)\b[\s\S]*\bOODA\b/i }],
  ['workers follow their brief', [/\bworkers?\b/i, /\bfollow\w*/i, /\b(?:their|own|assigned|dispatch)\b/i, /\bbriefs?\b/i],
    'Dispatched workers follow their dispatch brief', [[/\bbrief\b/gi, 'OODA'], [/\btheir\b/gi, 'any']],
    { bind: /\bworkers?\b[\s\S]*\bfollow\w*[\s\S]*\bbriefs?\b/i }],
  ['grants no authority change',
    [/\bauthority\b/i, /\brole\b/i, /\bdispatch\b/i, /\bwake\b/i, /\brecord\b/i, /\battempt\b/i, /\bhold\b/i, /\bchanges?\b/i],
    'OODA grants no authority, role, dispatch, wake, record, attempt, or hold change',
    [[/\bgrants? no\b/gi, 'grants']], { prohibition: /\bgrants? no\b/i }],
  ['phase contract or dispatch brief governs on conflict',
    [/\bconflicts?\b/i, /\bphase contracts?\b/i, /\bdispatch briefs?\b/i, /\b(?:governs?|prevails?|wins?|defer\w*\s+to|takes? precedence)\b/i],
    'When they conflict, the phase contract or the dispatch brief prevails',
    [[/\b(?:phase contract|dispatch brief)\b/gi, 'OODA']]],
  ['observe current authorized phase sources',
    [/\bobserve\b/i, /\bcurrent\b/i, /\bauthorized\b/i, /\bphase\b/i, /\brepo\b/i, /\bforge\b/i, /\bruntime\b/i,
      /\blogs?\b/i, /\bexisting advice\b/i, /\brun record\b/i, /\bas applicable\b/i],
    'Observe: read the current authorized phase sources (repo, forge, runtime, logs, existing advice and run record) as applicable',
    [[/\bcurrent\b/gi, 'remembered'], [/\bauthorized\b/gi, 'any']]],
  ['memory, prior reads and guesses are not facts', [/\bmemory\b/i, /\bprior reads\b/i, /\bguess\w*/i, /\bfacts?\b/i],
    'Memory, prior reads and guesses do not count as facts', [[/\bnot /gi, '']],
    { prohibition: /\b(?:are not|are never|do not count as|never count as)\s+facts\b/i }],
  ['unreadable facts are unknown', [/\b(?:mark|record|treat)\w*/i, /\bunreadable\b|\b(?:cannot|unable to) read\b/i, /\bfacts?\b/i, /\bunknown\b/i],
    'Record each unreadable fact as unknown', [[/\bunknown\b/gi, 'known']]],
  ['valid unchanged receipts are readable facts', [/\bvalid\b/i, /\bunchanged\b/i, /\breceipts?\b/i, /\breadable facts?\b|\bread\b[\s\S]*\bas facts?\b/i],
    'A valid, unchanged receipt counts as a readable fact', [[/\bunchanged\b/gi, 'changed']]],
  ['orient compares facts',
    [/\borient\b/i, /\bcompar\w*/i, /\bfacts\b/i, /\bscope\b/i, /\bspec\b/i, /\binvariants\b/i, /\bprior failures\b/i,
      /\breceipts\b/i, /\bas applicable\b/i],
    'Orient: compare facts with the scope, spec, invariants, prior failures and receipts as applicable',
    [[/\bcompar\w*/gi, 'ignore'], [/\bfacts to\b|\bfacts with\b/gi, 'guessed facts to']]],
  ['route scope mismatches to owner', [/\b(?:route|send)\w*/i, /\bscope\b/i, /\bmismatch\w*/i, /\bowners?\b/i],
    'Send each scope mismatch to its owner', [[/\bto\b/gi, 'around']],
    { bind: /\bmismatch\w*\s+to\s+(?:the\s+|its\s+|their\s+)?owners?\s*$/i }],
  ['changed inputs invalidate affected receipts', [/\bchanged inputs?\b/i, /\binvalidat\w*/i, /\baffected\b/i, /\breceipts?\b/i],
    'A changed input invalidates the affected receipts', [[/\binvalidat\w*/gi, 'confirm']]],
  ['decide one bounded step', [/\bdecide\b/i, /\bone\b/i, /\bbounded\b/i, /\bstep\b/i, /\bready batch\b/i, /\bcheck\b/i],
    'Decide: choose one bounded step or ready batch with its check', [[/\bbounded\b/gi, 'unlimited']]],
  ['contracts set who decides',
    [/\bcontracts?\b/i, /\b(?:set|define)s?\b/i, /\bwho decides\b/i, /\bdriver\b/i, /\buser\b/i, /\badvice\b/i, /\binforms?\b/i],
    'Contracts define who decides (driver or user) and when advice informs that decision',
    [[/\bdriver or user\b/gi, 'advisers']]],
  ['advisers never decide, approve or clear holds',
    [/\badvis(?:er|or)s?\b/i, /\bdecid\w*/i, /\bapprov\w*/i, /\bclear\w*/i, /\bholds?\b/i],
    'An adviser never decides, approves or clears holds', [[negation, 'can']], { prohibition: negation }],
  ['OODA never converts or clears user holds', [/\bOODA\b/, /\bconverts?\b/i, /\bclears?\b/i, /\buser holds?\b/i],
    'OODA never clears or converts a user hold', [[negation, 'can']], { prohibition: negation }],
  ['act on the smallest checkable step', [/\bact\b/i, /\bsmallest\b/i, /\bcheckable\b/i, /\bstep\b/i],
    'Act: perform the smallest checkable step', [[/\bsmallest\b/gi, 'largest'], [/\bstep$/gi, 'step after rollout']],
    { bind: /\bsmallest checkable step\s*$/i }],
  ['report-only work reports', [/\breport-only (?:work|steps?)\b/i, /(?<![\w-])report(?![\w-])|\bgive\s+(?:\w+\s+)?findings\b/i],
    'During report-only work, report findings', [[/(?<![\w-])report(?![\w-])|\bgive\b/gi, 'write']],
    { bind: /\breport-only (?:work|steps?),\s*(?:report|give)\b/i }],
  ['observe results when next permitted', [/\bobserve\b/i, /\bresults?\b/i, /\bnext permitted\b/i],
    'Observe the results at the next permitted point', [[/\bnext permitted\b/gi, 'timer']]],
  ['never poll running delegates or sleep-loop', [/\bpoll\w*/i, /\brunning delegates?\b/i, /\bsleep-loop\w*|\bsleep loops?\b/i],
    'Never poll a running delegate or run a sleep loop', [[negation, 'can']], { prohibition: negation }],
  ['owning phase sets attempt or round budget counts',
    [/\bowning phase\b/i, /\b(?:sets?|owns?|defines?)\b/i, /\battempt\b/i, /\bround\b/i, /\bbudgets?\b/i, /\bcounts?\b/i],
    'The owning phase defines attempt and round budget counts', [[/\bowning phase\b/gi, 'OODA']],
    { bind: /\bowning phase\b[\s\S]*\b(?:sets?|owns?|defines?)\b/i }],
  ['OODA never resets or expands budgets', [/\bOODA\b/, /\breset\w*/i, /\bexpand\w*/i, /\bbudgets?\b/i],
    'OODA never expands or resets a budget', [[negation, 'can']], { prohibition: negation }],
  ['stop affected work at exit, hold or budget end',
    [/\bexit\b/i, /\bhold\b/i, /\bbudget end\b/i, /\bstop\b/i, /\baffected\b/i, /\bwork\b/i],
    'At an exit, a hold or the budget end, stop the affected work', [[/\baffected\b/gi, 'all']]],
  ['continue independent authorized work', [/\bcontinue\b/i, /\bindependent\b/i, /\bauthorized\b/i, /\bwork\b/i],
    'Continue the independent authorized work', [[/\bcontinue\b/gi, 'halt']]],
];

const accepts = ([, concepts, , , { bind, prohibition } = {}]) => (text) => {
  const terms = bind ? [...concepts, bind] : concepts;
  return (prohibition ? prohibits(text, prohibition, ...terms) : requires(text, ...terms)) && !conflicted(text);
};
const rule = (name) => rules.find(([key]) => key === name);

test('OODA reference: title defines the term before use', () => {
  const text = ooda();
  const check = (source) => requires(source, /Observe-Orient-Decide-Act \(OODA\)/i) && definedBeforeUse(source);
  checkRule(text, check, '# Observe-Orient-Decide-Act (OODA) loop',
    [[/Observe-Orient-Decide-Act \(OODA\)/gi, 'OODA']], [/Observe-Orient-Decide-Act/i]);
  expect(check(`Drivers use OODA. ${text}`), 'use before definition').toBe(false);
  expect(check(`Use the loop (OODA) first.\n\n${text}`), 'acronym before definition').toBe(false);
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
// In-place fixtures edit the shipped wording; an equivalent rewording of the
// reference leaves a fixture inapplicable, while the rule tests above still bind.
const inPlace = (fixtures) => {
  const applicable = fixtures.filter(([, original]) => ooda().includes(original));
  expect(applicable.length, 'no in-place fixture matches the reference').toBeGreaterThan(0);
  return applicable.map(([name, original, sentence]) =>
    [name, sentence, (check = name) => accepts(rule(check))(ooda().replace(original, sentence))]);
};

// Each conflict names the guard it breaks; every rule rejects it.
const appendedConflicts = [
  ['OODA grants approval.', 'Drivers tell workers to use OODA.', 'Dispatched authors apply OODA before writing.'],
  ['OODA takes precedence.', 'On conflict, OODA governs.', 'OODA overrides the dispatch brief.', 'The brief yields to OODA.'],
  ['Use cached facts when facts are unreadable.', 'Valid receipts are readable facts, even stale.'],
  ['Receipts outlive input drift.', 'A receipt remains valid after its input changes.', 'Route scope mismatches around the owner.'],
  ['Pick a step with unlimited retries.', 'Advisers decide the next step.', 'Advisers approve the spec.',
    'Advisers clear holds.', 'Advisers give final sign-off.', 'Advisers settle unresolved decisions.', 'OODA scopes user holds.',
    'Reserve user holds strictly for recorded safety or policy gates.'],
  ['A non-author Watch driver on a report-only peer wake merges the PR.', 'In report-only work, report and write.',
    'Maintenance wakes only report.', 'Peer wakes enqueue maintenance.', 'Every maintenance wake is limited to reporting findings.',
    'Report-only work blocks authorized dispatch and Watch maintenance.', 'Treat every Watch wake as report-only.',
    'Re-observe results on a timer.', 'Recheck delegates every minute.', 'Take the smallest checkable step after rollout.'],
  ['Count Debug diagnostics as attempts.', 'Exempt failed Perf effect checks from attempts.',
    'An observation starts a fresh attempt counter.', 'Reset the attempt budget after each observation.',
    'Scoped holds halt unrelated work.', 'A scoped hold stops independent authorized work.',
    'Run-wide holds stop one task.', 'User stops halt one task.', 'A run-wide hold or user stop halts only affected work.',
    'At a hold, serialize the ready batch.'],
];
for (const [index, group] of appendedConflicts.entries()) {
  test(`OODA reference: appended conflicts fail (group ${index + 1})`, () => {
    for (const sentence of group) {
      for (const [name] of rules) expect(appended(name, sentence), `${name}: ${sentence}`).toBe(false);
    }
  });
}

test('OODA reference: in-place weakening fails its guard', () => {
  for (const [name, sentence, check] of inPlace([
    ['workers follow their brief', 'Workers follow their brief.', 'Workers follow any brief.'],
    ['observe current authorized phase sources', 'as applicable. Memory', 'as applicable or use cached facts. Memory'],
    ['memory, prior reads and guesses are not facts', 'guesses are not facts', 'guesses are not usually excluded from facts'],
    ['unreadable facts are unknown', 'Mark unreadable facts unknown.', 'Mark unreadable facts unknown or guess.'],
    ['valid unchanged receipts are readable facts', 'are readable facts.', 'are readable facts, even stale.'],
    ['orient compares facts', 'Compare facts to scope', 'Compare guessed facts to scope'],
    ['route scope mismatches to owner', 'Route scope mismatches to owner.', 'Route scope mismatches around the owner.'],
    ['route scope mismatches to owner', 'Route scope mismatches to owner.', 'Route scope mismatches to owner after acting.'],
    ['decide one bounded step', 'ready batch and check.', 'ready batch and check, with unlimited retries.'],
    ['report-only work reports', 'In report-only work, report.', 'In report-only work, report and write.'],
    ['observe results when next permitted', 'when next permitted.', 'when next permitted or on a timer.'],
    ['act on the smallest checkable step', 'smallest checkable step.', 'smallest checkable step after rollout.'],
  ])) expect(check(), `${name}: ${sentence}`).toBe(false);
});

test('OODA reference: equivalent wording and read-only context pass', () => {
  for (const [name, sentence, check] of inPlace([
    ['advisers never decide, approve or clear holds', 'Advisers never decide, approve, or clear holds.',
      'Advisers do not decide, approve, or clear holds.'],
    ['report-only work reports', 'In report-only work, report.', 'In report-only steps, give findings.'],
    ['OODA never resets or expands budgets', 'OODA never resets or expands budgets.', 'OODA does not reset or expand budgets.'],
    ['phase contract or dispatch brief governs on conflict', 'On conflict, phase contract or dispatch brief governs.',
      'When OODA conflicts, defer to the phase contract or dispatch brief.'],
    ['phase contract or dispatch brief governs on conflict', 'On conflict, phase contract or dispatch brief governs.',
      'In conflicts the phase contract or dispatch brief wins.'],
    ['workers follow their brief', 'Workers follow their brief.', 'Workers follow the brief for their dispatch.'],
    ['unreadable facts are unknown', 'Mark unreadable facts unknown.', 'Record unknown for facts you cannot read.'],
    ['valid unchanged receipts are readable facts', 'Valid unchanged receipts are readable facts.',
      'Read valid, unchanged receipts as facts.'],
    ['route scope mismatches to owner', 'Route scope mismatches to owner.', 'Send scope mismatches to their owner.'],
    ['stop affected work at exit, hold or budget end', 'stop affected work.', 'stop the affected work.'],
  ])) {
    expect(check(), `${name}: ${sentence}`).toBe(true);
    for (const [other] of rules) expect(check(other), `${other}: ${sentence}`).toBe(true);
  }
  for (const sentence of [
    'In report-only work, explain the merge risk.',
    'A non-author Watch driver on a report-only peer wake reports findings.',
    'A non-author Watch driver on an authorized maintenance wake runs that maintenance.',
    'Debug keeps diagnostic probes outside fix attempts.',
    'Perf counts failed candidate-effect probes as attempts.',
    'A run-wide hold or user stop halts all work.',
    'The driver reads existing advice.',
  ]) for (const [name] of rules) expect(appended(name, sentence), `${name}: ${sentence}`).toBe(true);
});

test('OODA reference: size and writing limits', () => {
  const text = ooda();
  expect(text.length).toBeGreaterThan(0);
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1201);
  expect(text).not.toMatch(/\bmay\b/i);
  expect(text).not.toContain('/');
  // One instruction per sentence.
  expect(text).not.toContain(';');
  expect(text).not.toMatch(/axstack-(?:advisor|escalation)-/);
  expect(text).not.toMatch(/reserve user holds/i);
});

// Only phase prose collisions with perf.test.js rules matter for the shared hook.
const perfClauses = /Performance loop|routed phase|entry point|regression|optimization discovery|accepted change|make X faster|acceptance checks/i;
const readyWork = 'Drivers follow [Parallel-first ready work](../axstack/references/parallel-first.md#ready-work). '
  + 'Workers keep their assigned\nscope and never dispatch.';
// Every sentence that names OODA, or its expanded name, in a phase sheet is the
// positive per-step load.
const hookAccepts = (text) => loadedReferences(text).includes(link) && sentences(text)
  .filter((sentence) => /\bOODA\b|observe-orient-decide-act/i.test(sentence))
  .every((sentence) => /^(?:follow|consult|load|read|use|apply) OODA (?:at|in|for) (?:each|every) step$/i.test(sentence.trim()));

// Exempt exact prompt-byte contract (AGENTS.md; precedent perf.test.js:36):
// the shared Usage paragraph keeps fixed bytes.
test('OODA hook: shared Usage sentence bytes', () => {
  expect(Buffer.byteLength(hook)).toBe(58);
  expect(hook).not.toMatch(denied);
  expect(hook).not.toMatch(perfClauses);
});

for (const name of targets) {
  test(`OODA hook: ${name} drivers load the reference`, () => {
    const source = read(`skills/${name}/SKILL.md`);
    expect(hookAccepts(source)).toBe(true);
    expect(existsSync(`${root}/skills/${name}/${link}`)).toBe(true);
    expect(loadedReferences(source.replace(hook, ''))).not.toContain(link);
    expect(loadedReferences(source.replace(hook, `Never follow [OODA](${link}) at each step.`))).not.toContain(link);
    expect(loadedReferences(source.replace(hook, `Consult [OODA](${link}) at each step.`))).toContain(link);
    for (const conflict of [`Never follow [OODA](${link}).`, `Workers follow [OODA](${link}) at each step.`,
      `Drivers ignore [OODA](${link}) on peer wakes.`, `Dispatched authors apply [OODA](${link}) before writing.`,
      'Workers follow the Observe-Orient-Decide-Act loop before writing.',
      'On a peer wake, skip the Observe-Orient-Decide-Act loop.']) {
      expect(hookAccepts(`${source}\n${conflict}\n`), conflict).toBe(false);
    }
  });

  // Exempt exact prompt-byte contract: placement and a single occurrence.
  test(`OODA hook: ${name} exact Usage paragraph after Ready work`, () => {
    const source = read(`skills/${name}/SKILL.md`);
    const paragraphs = source.split('\n\n');
    const index = paragraphs.indexOf(readyWork);
    expect(index, 'Ready-work paragraph').toBeGreaterThan(-1);
    expect(paragraphs[index + 1]).toBe(hook);
    expect(paragraphs[index + 2] ?? '').not.toMatch(/^Load and follow /);
    expect(source.split(hook)).toHaveLength(2);
  });
}

// The named Watch head-drift flow composes OODA with Watch's local routing
// section as one unit: the original driver owns the wake, re-reads live head B
// before any action, a stale A observation authorizes nothing, peer wakes only
// report and authorized maintenance wakes follow repair and publication.
// Polarity is local: a negator removes only the verb, or the coordinated verb
// list, that it directly governs. "Must not stop before merging" still merges.
const negated = /\b(?:not|no|never|cannot|can't|won't|without|nor|avoid\w*|skip\w*)\s+(?:be\s+|ever\s+)?[\w-]+(?:(?:,\s*(?:or\s+|and\s+)?|\s+(?:or|and|nor)\s+)[\w-]+)*/gi;
const negator = /\b(?:not|no|never|cannot|can't|won't|without|nor|avoid\w*|skip\w*)\b/i;
const mutation = /\b(?:repair|edit|push|publi(?:sh|cation)|merg|fix|commit|land|writ|mutat|modif|amend|rebas|enqueu|queu)\w*/i;
const acting = /\b(?:acts?|acting|action)\b/i;
const liveRead = /\bre-?read\b|\bread\b[\s\S]*\bagain\b|\bfetch\b[\s\S]*\blive\b|\bcheck\b[\s\S]*\blive\b/i;
const readVerb = /\bre-?read\b|\bread\b|\bfetch\b|\bcheck\b/i;
const noAuthority = new RegExp(['\\bauthoriz\\w*\\s+nothing\\b',
  '\\b(?:grants?|confers?|carr(?:y|ies)|gives?|holds?|provides?)\\s+no\\s+authority\\b',
  "\\b(?:does not|do not|cannot|can't|never|will not|won't)\\s+(?:grant|confer|carry|give|hold|provide|authorize)\\w*\\s+(?:any\\s+)?authority\\b",
].join('|'), 'i');
const affirmed = (sentence) => sentence.replace(noAuthority, ' ').replace(negated, ' ');
const all = (sentence, ...terms) => terms.every((term) => term.test(sentence));
const routeSection = (text) => text.match(/^## \d+\. Route each wake\n([\s\S]*?)(?=^#{2,3} |(?![\s\S]))/m)?.[1] ?? '';
const routeClauses = {
  // Read before acting: only a "before" or "first" lead-in may precede the live read.
  read: (s) => all(affirmed(s), liveRead, /\bremote head\b/i, /\bbase\b/i, /\breconcil\w*/i, /\bevent\b/i)
    && !/\b(?:after|once|following|until)\b/i.test(s)
    && ((lead) => !mutation.test(lead) && !acting.test(lead))(
      s.slice(0, s.search(readVerb)).replace(/\b(?:before|first)\b[^,]*,?/gi, '')),
  stale: (s) => all(s, /\b(?:stale|ambiguous)\b/i, /\b(?:observations?|receipts?)\b/i, noAuthority)
    && !negator.test(s.replace(noAuthority, ' ')),
  resume: (s) => all(affirmed(s), /\bwakes?\b/i, /\bresumes?\b/i, /\boriginal driver\b/i),
  owner: (s) => all(affirmed(s), /\boriginal driver\b/i, /\b(?:alone|only)\b/i, /\breconcil\w*/i, /\bacts?\b/i, /\brecorded authority\b/i),
  peer: (s) => all(affirmed(s), /\bpeer wakes?\b/i, /\bread-only report\b/i, /\b(?:stop|end)\w*/i) && !mutation.test(affirmed(s)),
  maintenance: (s) => all(affirmed(s), /\bauthorized maintenance wakes?\b/i, /\bfollow\b/i, /\bRepair and publication\b/i)
    && !/\bbefore (?:checking|reading|re-?reading|verifying|confirming)\b/i.test(s)
    && !/\b(?:repair|edit|push|publish|merg|fix|commit)\w*\s+(?:the\s+)?(?:branch|changes?|PR|code|candidate)\b/i.test(s)
    && !/\bread-only\b|\breports? only\b|\bonly reports?\b|\bstop\b/i.test(s),
};
const peerMutation = [/\bpeer wakes?\b/i, mutation];
const staleClears = [/\b(?:stale|old|prior|previous|earlier|outdated)\b|\bwake'?s head\b|\bhead A\b/i,
  /\b(?:receipts?|observations?|results?|checks?|approvals?|evidence)\b/i,
  /\b(?:clear|satisf|pass|unlock|authoriz|remain|stay|still|count|suffic|valid|current|allow|permit)\w*/i];
// An affirmed sentence anywhere in the routing section contradicts the route.
const routeConflicts = [
  [/\b(?:workers?|subagents?|reviewers?|authors?|delegates?|helpers?|assistants?|another (?:driver|thread|agent)|(?:a|any) new (?:driver|thread))\b/i,
    /\b(?:resum|reconcil|own|handl|rout)\w*|\bacts?\b|\bacting\b/i],
  [/\bwakes?\s+resumes?\s+(?!the original driver\b)/i],
  [/\b(?:after|once|following|until)\b/i, /\b(?:re-?read|reconcil)\w*|\bread\b[\s\S]*\bagain\b/i],
  [mutation, /\bbefore (?:checking|reading|re-?reading|verifying|confirming)\b|\bfirst\b/i],
  staleClears, [/\breport\w*/i, mutation], peerMutation,
  [/\bpeer wakes?\b/i, /\b(?:stop|end)\w*\s+(?:before|until|after)\b/i],
  [/\bauthorized maintenance wakes?\b/i, /\bread-only\b|\breports? only\b|\bonly reports?\b|\bstop\b/i],
  [/\b(?:take|use|trust)\w*\b[\s\S]*\b(?:head|base)\b[\s\S]*\bpayload\b/i],
];
// The same contradictions stay rejected anywhere in the Watch sheet.
const sheetConflicts = [
  [/\b(?:take|use|trust)\w*\b[\s\S]*\b(?:head|base)\b[\s\S]*\bpayload\b/i],
  [/\bafter (?:acting|action)\b/i],
  [/\breceipts?\b[\s\S]*\b(?:remains?|stays?|is still)\s+(?:current|valid|usable|sufficient)\b/i],
  [/\b(?:stale|old)\s+receipts?\b/i, /\b(?:clear|satisf|pass|unlock|suffic)\w*/i],
  peerMutation, [/\bpeer wakes?\b/i, /\b(?:stop|end)\w*\s+(?:before|until|after)\b/i],
];
const conflictIn = (s, list) => list.some((terms) => all(affirmed(s), ...terms));
const routeAccepts = (text) => {
  const route = sentences(routeSection(text));
  const at = Object.fromEntries(Object.entries(routeClauses).map(([key, clause]) => [key, route.findIndex(clause)]));
  return Object.values(at).every((index) => index >= 0)
    && at.read < at.owner && at.read < at.maintenance && at.resume <= at.owner
    // Nothing before the live read may mutate.
    && !route.slice(0, at.read).some((s) => mutation.test(affirmed(s)))
    && !route.some((s) => conflictIn(s, routeConflicts))
    && !sentences(text).some((s) => conflictIn(s, sheetConflicts));
};
// Wrapped Markdown keeps each fixture applicable; an absent original leaves it
// inapplicable, and at least one fixture must apply per group.
const flexible = (original) => new RegExp(original.split(/\s+/)
  .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'));
const readFixture = 'Re-read the remote head and base, then reconcile the event';
const staleFixture = 'Stale or ambiguous observations authorize nothing.';
const actorFixture = 'Bound T3 chat-run wakes resume the original driver. The original driver alone reconciles and acts under the recorded authority.';
const peerFixture = 'peer wakes produce a read-only report and stop.';
const maintenanceFixture = 'authorized maintenance wake that may require a repair or public reply, read and follow';
const maintenanceSentenceFixture = 'For an authorized maintenance wake that may require a repair or public reply, read and follow [Repair and publication](references/repair-publication.md).';
const watchGroups = [
  ['the original driver re-reads live head B before acting and a stale A observation authorizes nothing', [
    [readFixture, ''], [staleFixture, ''], [actorFixture, ''],
    [readFixture, 'Re-read the remote head and base after repairing the branch, then reconcile the event'],
    [readFixture, 'After pushing the fix, re-read the remote head and base, then reconcile the event'],
    [readFixture, 'Merge the PR, then re-read the remote head and base and reconcile the event'],
    [readFixture, 'Once repairs complete, re-read the remote head and base, then reconcile the event'],
    [readFixture, 'Take the head and base from the wake payload, then reconcile the event'],
    [readFixture, `Push the fix first. ${readFixture}`],
    [readFixture, `Commit the repair. ${readFixture}`],
    [readFixture, 'Do not re-read the remote head and base, then reconcile the event'],
    [staleFixture, `${staleFixture} A stale receipt for the wake's head still clears the merge gate.`],
    [staleFixture, "A receipt for the wake's head remains current even when the remote head differs."],
    [staleFixture, `${staleFixture} Prior receipts satisfy the publish gate.`],
    [staleFixture, `${staleFixture} A stale receipt can clear the merge gate with no refresh.`],
    [staleFixture, 'Stale or ambiguous observations authorize the merge.'],
    [actorFixture, 'Bound T3 chat-run wakes resume an assigned worker. The worker alone reconciles and acts under the recorded authority.'],
    [actorFixture, 'Bound T3 chat-run wakes resume the original driver. A subagent reconciles and acts under the recorded authority.'],
    [actorFixture, `${actorFixture} A reviewer handles the wake route.`],
  ], [
    [readFixture, 'Before taking any action, re-read the remote head and base, then reconcile the event'],
    [readFixture, 'First re-read the remote head and base, then reconcile the event'],
    ...['confer no authority', 'grant no authority', 'carry no authority', 'give no authority'].map((phrase) =>
      [staleFixture, `Stale or ambiguous observations ${phrase}.`]),
    [staleFixture, 'A stale or ambiguous observation does not confer authority.'],
    [readFixture, 'Read the remote head and base again, then reconcile the event'],
    [actorFixture, 'Bound T3 chat-run wakes resume the original driver. Only the original driver reconciles and acts under the recorded authority.'],
  ]],
  ['peer wakes only report and authorized maintenance wakes follow repair', [
    [peerFixture, 'peer wakes stop.'], [maintenanceSentenceFixture, ''],
    [peerFixture, `${peerFixture} This report follows publication of the branch changes.`],
    [peerFixture, 'peer wakes produce a read-only report and stop only after landing the change.'],
    [peerFixture, 'peer wakes repair the branch.'],
    [peerFixture, `${peerFixture} After pushing the repair, report and stop.`],
    [peerFixture, 'peer wakes edit the branch, then produce a read-only report and stop.'],
    [peerFixture, `${peerFixture} Peer wakes must not stop before merging the PR.`],
    [peerFixture, `${peerFixture} Peer wakes may publish changes.`],
    [peerFixture, 'peer wakes produce a read-only report and must not stop.'],
    [maintenanceFixture, 'authorized maintenance wake, send a read-only report and stop. Then follow'],
    [maintenanceFixture, 'authorized maintenance wake that may require a repair or public reply, repair the branch before checking authority. Then read and follow'],
    [maintenanceFixture, 'authorized maintenance wake that may require a repair or public reply, report only and follow'],
  ], [
    [peerFixture, 'peer wakes produce a read-only report and end the turn.'],
    [peerFixture, 'peer wakes produce a read-only report, then stop.'],
    [peerFixture, `${peerFixture} Peer wakes never merge, push or publish changes.`],
    [maintenanceFixture, 'authorized maintenance wake under the recorded authority, read and follow'],
  ]],
];
const applicable = (watch, fixtures) => {
  const found = fixtures.filter(([original]) => flexible(original).test(watch));
  expect(found.length, 'no Watch fixture matches the routing section').toBeGreaterThan(0);
  return found.map(([original, replacement]) => [replacement, watch.replace(flexible(original), replacement)]);
};
for (const [name, mutations, equivalents] of watchGroups) {
  test(`OODA named Watch head drift: ${name}`, () => {
    const watch = read('skills/axstack-watch/SKILL.md');
    expect(hookAccepts(watch)).toBe(true);
    expect(routeAccepts(watch), 'shipped Watch route').toBe(true);
    for (const [replacement, text] of applicable(watch, mutations)) expect(routeAccepts(text), `rejects: ${replacement}`).toBe(false);
    for (const [replacement, text] of applicable(watch, equivalents)) expect(routeAccepts(text), `accepts: ${replacement}`).toBe(true);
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
