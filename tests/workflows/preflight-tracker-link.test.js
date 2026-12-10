import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires } from './prose-contract.js';

// Declared driver instruction checks only, not live T3 compliance proof:
// version preflight runs at start and resume only, and executor-reached
// tickets are recorded instead of natively linked. Under R-REASON these tests read
// only the rule text; a reason's wording or presence is never asserted here.
const read = (path) => readFileSync(`${import.meta.dir}/../../skills/axstack/references/${path}`, 'utf8');
const runtime = () => read('t3-runtime.md');
const requiresRule = (rule) => (text) => requires(text, ...rule);
const forbidsRule = (prohibition, rule) => (text) => prohibits(text, prohibition, ...rule);
// Each rule must survive two independent rewordings; every inversion applies to both.
const check = (text, accepts, rewordings, inversions, concepts) => {
  for (const rewording of rewordings) checkRule(text, accepts, rewording, inversions, concepts);
};

test('the driver checks the installed version at run start and on resume', () => {
  const rule = [/run start/i, /\bresume\b/i, /\bdriver\b/i, /axstack --version/i, /installed version/i, /check time/i,
    /run record/i];
  check(runtime(), requiresRule(rule), [
    'On resume and at run start, the driver must execute axstack --version and save the installed version and check time in the run record, because a version changes only when a release gets installed.',
    'The driver runs axstack --version at run start and on every resume and saves the installed version and check time in the run record, because a version changes only on a release install.',
  ], [[/\bresume\b/i, 'every watch wake']], rule);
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
  check(runtime(), forbidsRule(/\bskips\b/i, rule), [
    'Each run-watch wake skips that check, because per-wake checking repeats reference reads.',
    'A run-watch wake skips the version check, because per-wake checks only repeat reference reads.',
  ], [[/\bskips\b/i, 'repeats']], rule);
});

test('a missing read or a version change since the last read re-reads the used guidance before acting', () => {
  const rule = [/lacks a reference read/i, /\bor (?:the installed version|this run lacks)/i, /installed version/i,
    /differs|changes/i, /last reference read/i, /\bdriver\b/i, /re-read/i, /phase SKILL\.md/i, /only the references/i,
    /current path/i, /\bbefore\b/i, /next dispatch/i, /receipt consumption/i, /settlement/i, /\bmerge\b/i];
  check(runtime(), requiresRule(rule), [
    'When this run lacks a reference read or the installed version differs from the version recorded at the last reference read, the driver must re-read the phase SKILL.md and only the references the current path will use before its next dispatch, receipt consumption, settlement or merge, so that it never acts on an older in-context copy.',
    'If the installed version changes from the version recorded at the last reference read or this run lacks a reference read, the driver re-reads the phase SKILL.md and only the references its current path needs before the next dispatch, receipt consumption, settlement or merge, so that it never acts on stale guidance.',
  ], [[/\bor(?= (?:the installed version|this run lacks))/i, 'and'], [/differs|changes/i, 'matches'],
    [/\blacks\b/i, 'has'], [/\bbefore\b/i, 'after']], rule);
});

test('the last reference read is recorded only after re-reading', () => {
  const rule = [/after re-reading/i, /\bdriver\b/i, /installed version/i, /reference read time/i, /last reference read/i,
    /run record/i];
  check(runtime(), requiresRule(rule), [
    'After re-reading, the driver saves the installed version and reference read time as the last reference read in the run record, so that a broken reread repeats.',
    'After re-reading, the driver stores the installed version with the reference read time in the run record as its last reference read, because an interrupted reread must run again.',
  ], [[/after re-reading/i, 'before re-reading']], rule);
});

test('an executor-reached ticket is recorded in place of native linking', () => {
  const rule = [/tracker/i, /executor/i, /\bdriver\b/i, /canonical ID/i, /\bURL\b/i,
    /run record/i, /PR body/i, /in place of|instead of/i, /link_issue/i];
  check(runtime(), requiresRule(rule), [
    'When the executor MCP reaches a project tracker, the driver writes the canonical ID and URL of the ticket to the run record and the PR body in place of native link_issue, because the native call lacks credentials for that tracker.',
    'For a tracker reached through the executor MCP, the driver records the canonical ID and URL of the ticket in the run record and PR body instead of calling native link_issue, because that call lacks the tracker credentials.',
  ], [[/in place of|instead of/i, 'as well as'], [/\b(?:records|writes)\b/i, 'never records']], rule);
});

test('a harness-forced native link attempt is made once and recorded', () => {
  const rule = [/harness/i, /forces? (?:an )?attempt/i, /\bdriver\b/i, /\bonce\b/i, /records? (?:its|the) result/i,
    /executor record/i];
  check(runtime(), requiresRule(rule), [
    'Where the harness still forces an attempt, the driver keeps the executor record, makes it once and records its result, because this repository cannot change that harness.',
    'If the T3 harness forces an attempt, the driver makes that attempt once, records the result and keeps the executor record, because this repository cannot change the harness.',
  ], [[/\bonce\b/i, 'repeatedly']], rule);
});

test('the driver never claims a missing native T3 link', () => {
  const rule = [/\bdriver\b/i, /missing/i, /\bnative\b/i, /\blink\b/i];
  check(runtime(), forbidsRule(/never claims/i, rule), [
    'The driver never claims a link to T3 that is a missing native link, because reviewers trust that claim.',
    'The driver never claims a native T3 link that is missing, because reviewers trust the claim.',
  ], [[/never claims/i, 'always claims']], rule);
});

test('GitHub issues keep native linking', () => {
  const rule = [/GitHub/i, /\bissues\b/i, /\bkeep\b/i, /\bnative\b/i, /link_issue/i];
  check(runtime(), requiresRule(rule), [
    'GitHub issues keep native link_issue, because for GitHub the native call works.',
    'Issues on GitHub keep native link_issue, because the native call works there.',
  ], [[/\bkeep\b/i, 'skip']], rule);
});

test('autopilot follows provider bindings at start and on resume', () => {
  const rule = [/\bfollow\b/i, /Provider bindings/i, /\bstart\b/i, /\bresume\b/i];
  check(read('autopilot.md'), requiresRule(rule), [
    'At start and on resume, follow Provider bindings, because a version changes only on a release install.',
    'Follow Provider bindings on resume and at start, because the version changes only with a release install.',
  ], [[/\bresume\b/i, 'every wake']], rule);
});

// The watch runbook must not reintroduce a per-wake version check.
const watchRuntime = () => readFileSync(`${import.meta.dir}/../../skills/axstack-watch/references/watch-runtime.md`, 'utf8');

test('each watch driver wake reuses the recorded provider binding without a version check', () => {
  const rule = [/each driver wake/i, /\breus(?:e|ing)\b/i, /recorded provider binding/i, /without a version check/i];
  check(watchRuntime(), requiresRule(rule), [
    'At the start of each driver wake, reuse the recorded provider binding without a version check, because that check runs at run start and on resume.',
    'Each driver wake starts by reusing the recorded provider binding without a version check, so that wakes stay cheap.',
  ], [[/without a version check/i, 'with a version check']], rule);
});

test('a resumed watch driver follows provider bindings in full', () => {
  const rule = [/\bon resume\b/i, /\bfollow\b/i, /Provider bindings/i, /in full/i];
  check(watchRuntime(), requiresRule(rule), [
    'On resume, follow Provider bindings in full, because a resumed driver may hold older guidance.',
    'Follow Provider bindings in full on resume, so that a rebuilt context reads current guidance.',
  ], [[/\bon resume\b/i, 'on every wake']], rule);
});
