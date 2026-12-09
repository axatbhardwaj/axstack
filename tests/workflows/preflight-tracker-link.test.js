import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, reasonOf, requires, sentences } from './prose-contract.js';

// Declared driver instruction checks only, not live T3 compliance proof:
// version preflight runs at start and resume only, and executor-reached
// tickets are recorded instead of natively linked. Each rule carries its reason.
const runtime = () => readFileSync(`${import.meta.dir}/../../skills/axstack/references/t3-runtime.md`, 'utf8');
const because = (why) => (clause) => reasonOf(clause).some((reason) => why.every((concept) => concept.test(reason)));
const withReason = (rule, why) => (text) => sentences(text)
  .some((clause) => requires(clause, ...rule) && because(why)(clause));
const forbidsWithReason = (prohibition, rule, why) => (text) => sentences(text)
  .some((clause) => prohibits(clause, prohibition, ...rule) && because(why)(clause));

test('the driver checks the installed version at run start and on resume', () => {
  const rule = [/run start/i, /\bresume\b/i, /\bdriver\b/i, /axstack --version/i, /installed version/i, /run record/i];
  const why = [/version changes only/i, /release/i];
  checkRule(runtime(), withReason(rule, why),
    'On resume and at run start, the driver must execute axstack --version and save the installed version in the run record, because a version changes only when a release gets installed.',
    [[/\bmust\b/i, 'may']], [...rule, ...why]);
});

test('resume covers rebuilt context and parked user-reply holds', () => {
  const rule = [/resume means/i, /new chat/i, /compaction/i, /thread rotation/i, /parked user-reply hold/i];
  checkRule(runtime(), (text) => requires(text, ...rule),
    'Resume means continuing a run after a thread rotation, a compaction or a new chat, or after a parked user-reply hold.',
    [[/\bmeans\b/i, 'never means']], rule);
});

test('a run-watch wake skips the version check', () => {
  const rule = [/run-watch wake/i, /\bcheck\b/i];
  const why = [/per-wake/i, /reference/i];
  checkRule(runtime(), forbidsWithReason(/\bskips\b/i, rule, why),
    'Each run-watch wake skips that check, because per-wake checking repeats reference reads.',
    [[/\bskips\b/i, 'repeats']], [...rule, ...why]);
});

test('a changed or missing reference read re-reads the used guidance before acting', () => {
  const rule = [/lacks a reference read/i, /installed version differs/i, /\bdriver\b/i, /re-read/i,
    /phase SKILL\.md/i, /only the references the current path (?:is about to|will) use/i, /before its next dispatch/i,
    /receipt consumption/i, /settlement/i, /\bmerge\b/i, /record the reference read time/i, /run record/i];
  const why = [/older/i, /in-context copy/i];
  checkRule(runtime(), withReason(rule, why),
    'When the installed version differs from the recorded one or this run lacks a reference read, the driver must re-read the phase SKILL.md and only the references the current path will use before its next dispatch, receipt consumption, settlement or merge and record the reference read time in the run record, so that it never acts on an older in-context copy.',
    [[/\bdiffers\b/i, 'matches'], [/\blacks\b/i, 'has'], [/\bbefore\b/i, 'after']], [...rule, ...why]);
});

test('an executor-reached ticket is recorded in place of native linking', () => {
  const rule = [/tracker/i, /`?executor`? MCP/i, /\bdriver\b/i, /canonical ID/i, /\bURL\b/i,
    /run record/i, /PR body/i, /in place of native `?link_issue/i];
  const why = [/credentials/i, /tracker/i];
  checkRule(runtime(), withReason(rule, why),
    'When the executor MCP reaches a project tracker, the driver writes the canonical ID and URL of the ticket to the run record and the PR body in place of native link_issue, because the native call lacks credentials for that tracker.',
    [[/in place of/i, 'as well as'], [/\b(?:records|writes)\b/i, 'never records']], [...rule, ...why]);
});

test('a harness-forced native link attempt is made once and recorded', () => {
  const rule = [/harness/i, /forces an attempt/i, /\bdriver\b/i, /makes it once/i, /records its result/i,
    /keeps the executor record/i];
  const why = [/cannot change/i, /harness/i];
  checkRule(runtime(), withReason(rule, why),
    'Where the harness still forces an attempt, the driver keeps the executor record, makes it once and records its result, because this repository cannot change that harness.',
    [[/\bonce\b/i, 'repeatedly']], [...rule, ...why]);
});

test('the driver never claims a missing native T3 link', () => {
  const rule = [/\bdriver\b/i, /missing native/i, /\blink\b/i];
  const why = [/reviewers/i, /trust/i];
  checkRule(runtime(), forbidsWithReason(/never claims/i, rule, why),
    'The driver never claims a link to T3 that is a missing native link, because reviewers trust that claim.',
    [[/never claims/i, 'always claims']], [...rule, ...why]);
});

test('GitHub issues keep native linking', () => {
  const rule = [/GitHub issues/i, /keep native/i, /link_issue/i];
  const why = [/works/i, /GitHub/i];
  checkRule(runtime(), withReason(rule, why),
    'GitHub issues keep native link_issue, because for GitHub the native call works.',
    [[/\bkeep\b/i, 'skip']], [...rule, ...why]);
});
