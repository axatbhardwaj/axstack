import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, reasonOf, requires, sentences } from './prose-contract.js';

// Declared driver instruction checks only, not live T3 compliance proof:
// version preflight runs at start and resume only, and executor-reached
// tickets are recorded instead of natively linked. Each rule carries its reason.
const read = (path) => readFileSync(`${import.meta.dir}/../../skills/axstack/references/${path}`, 'utf8');
const runtime = () => read('t3-runtime.md');
const because = (why) => (clause) => reasonOf(clause).some((reason) => why.every((concept) => concept.test(reason)));
const withReason = (rule, why) => (text) => sentences(text)
  .some((clause) => requires(clause, ...rule) && because(why)(clause));
const forbidsWithReason = (prohibition, rule, why) => (text) => sentences(text)
  .some((clause) => prohibits(clause, prohibition, ...rule) && because(why)(clause));
// Each rule must survive two independent rewordings; every inversion applies to both.
const check = (text, accepts, rewordings, inversions, concepts) => {
  for (const rewording of rewordings) checkRule(text, accepts, rewording, inversions, concepts);
};

test('the driver checks the installed version at run start and on resume', () => {
  const rule = [/run start/i, /\bresume\b/i, /\bdriver\b/i, /axstack --version/i, /installed version/i, /run record/i];
  const why = [/version changes/i, /release/i];
  check(runtime(), withReason(rule, why), [
    'On resume and at run start, the driver must execute axstack --version and save the installed version in the run record, because a version changes only when a release gets installed.',
    'The driver runs axstack --version at run start and on every resume and saves the installed version in the run record, because a version changes only on a release install.',
  ], [[/\bresume\b/i, 'every watch wake']], [...rule, ...why]);
});

test('resume covers rebuilt context and parked user-reply holds', () => {
  const rule = [/resume means/i, /new chat/i, /compaction/i, /thread rotation/i, /parked user-reply hold/i];
  check(runtime(), (text) => requires(text, ...rule), [
    'Resume means continuing a run after a thread rotation, a compaction or a new chat, or after a parked user-reply hold.',
    'Resume means the driver continues a run after a compaction, a new chat or a thread rotation, or after a parked user-reply hold.',
  ], [[/\bmeans\b/i, 'never means']], rule);
});

test('a run-watch wake skips the version check', () => {
  const rule = [/run-watch wake/i, /\bcheck\b/i];
  const why = [/per-wake/i, /reference/i];
  check(runtime(), forbidsWithReason(/\bskips\b/i, rule, why), [
    'Each run-watch wake skips that check, because per-wake checking repeats reference reads.',
    'A run-watch wake skips the version check, because per-wake checks only repeat reference reads.',
  ], [[/\bskips\b/i, 'repeats']], [...rule, ...why]);
});

test('a changed or missing reference read re-reads the used guidance before acting', () => {
  const rule = [/lacks a reference read/i, /installed version/i, /differs|changes/i, /\bdriver\b/i, /re-read/i,
    /phase SKILL\.md/i, /only the references/i, /current path/i, /\bbefore\b/i, /next dispatch/i,
    /receipt consumption/i, /settlement/i, /\bmerge\b/i, /reference read time/i, /run record/i];
  const why = [/older/i, /in-context copy/i];
  check(runtime(), withReason(rule, why), [
    'When the installed version differs from the recorded one or this run lacks a reference read, the driver must re-read the phase SKILL.md and only the references the current path will use before its next dispatch, receipt consumption, settlement or merge and record the reference read time in the run record, so that it never acts on an older in-context copy.',
    'If the installed version changes from the recorded one or this run lacks a reference read, the driver re-reads the phase SKILL.md and only the references its current path needs before the next dispatch, receipt consumption, settlement or merge and records the reference read time in the run record, so that it never acts on an older in-context copy.',
  ], [[/differs|changes/i, 'matches'], [/\blacks\b/i, 'has'], [/\bbefore\b/i, 'after']], [...rule, ...why]);
});

test('an executor-reached ticket is recorded in place of native linking', () => {
  const rule = [/tracker/i, /executor/i, /\bdriver\b/i, /canonical ID/i, /\bURL\b/i,
    /run record/i, /PR body/i, /in place of|instead of/i, /link_issue/i];
  const why = [/credentials/i, /tracker/i];
  check(runtime(), withReason(rule, why), [
    'When the executor MCP reaches a project tracker, the driver writes the canonical ID and URL of the ticket to the run record and the PR body in place of native link_issue, because the native call lacks credentials for that tracker.',
    'For a tracker reached through the executor MCP, the driver records the canonical ID and URL of the ticket in the run record and PR body instead of calling native link_issue, because that call lacks the tracker credentials.',
  ], [[/in place of|instead of/i, 'as well as'], [/\b(?:records|writes)\b/i, 'never records']], [...rule, ...why]);
});

test('a harness-forced native link attempt is made once and recorded', () => {
  const rule = [/harness/i, /forces? (?:an )?attempt/i, /\bdriver\b/i, /\bonce\b/i, /records? (?:its|the) result/i,
    /executor record/i];
  const why = [/cannot change/i, /harness/i];
  check(runtime(), withReason(rule, why), [
    'Where the harness still forces an attempt, the driver keeps the executor record, makes it once and records its result, because this repository cannot change that harness.',
    'If the T3 harness forces an attempt, the driver makes that attempt once, records the result and keeps the executor record, because this repository cannot change the harness.',
  ], [[/\bonce\b/i, 'repeatedly']], [...rule, ...why]);
});

test('the driver never claims a missing native T3 link', () => {
  const rule = [/\bdriver\b/i, /missing/i, /\bnative\b/i, /\blink\b/i];
  const why = [/reviewers/i, /trust/i];
  check(runtime(), forbidsWithReason(/never claims/i, rule, why), [
    'The driver never claims a link to T3 that is a missing native link, because reviewers trust that claim.',
    'The driver never claims a native T3 link that is missing, because reviewers trust the claim.',
  ], [[/never claims/i, 'always claims']], [...rule, ...why]);
});

test('GitHub issues keep native linking', () => {
  const rule = [/GitHub/i, /\bissues\b/i, /\bkeep\b/i, /\bnative\b/i, /link_issue/i];
  const why = [/\bworks\b/i];
  check(runtime(), withReason(rule, why), [
    'GitHub issues keep native link_issue, because for GitHub the native call works.',
    'Issues on GitHub keep native link_issue, because the native call works there.',
  ], [[/\bkeep\b/i, 'skip']], [...rule, ...why]);
});

test('autopilot follows provider bindings at start and on resume', () => {
  const rule = [/\bfollow\b/i, /Provider bindings/i, /\bstart\b/i, /\bresume\b/i];
  const why = [/version changes/i, /release/i];
  check(read('autopilot.md'), withReason(rule, why), [
    'At start and on resume, follow Provider bindings, because a version changes only on a release install.',
    'Follow Provider bindings on resume and at start, because the version changes only with a release install.',
  ], [[/\bresume\b/i, 'every wake']], [...rule, ...why]);
});
