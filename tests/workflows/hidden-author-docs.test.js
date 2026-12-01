import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires, sentences } from './prose-contract.js';

// These are separate user-facing dispatch entry points, not runtime copies.
const paths = ['docs/concepts.md', 'docs/installation.md', 'docs/workflows.md', 'skills/axstack-review/SKILL.md'];
const read = (path) => readFileSync(`${import.meta.dir}/../../${path}`, 'utf8').replace(/`/g, '');
const rules = [
  [[/every (?:delegated )?role/i, /including authors/i, /delegate_task/, /isolation:"worktree"/],
    'Use delegate_task for every role including authors with isolation:"worktree".', [/delegate_task/, 't3_thread_launch']],
  [[/top-level drivers/i, /t3_thread_launch/],
    'Top-level drivers use t3_thread_launch.', [/use/, 'avoid']],
  [[/author fallback/i, /t3_thread_launch/, /only when worktree isolation is unavailable/i, /record.*each use.*run record/i],
    'Use t3_thread_launch as an author fallback only when worktree isolation is unavailable and record each use in the run record.', [/only when/i, 'even when']],
];
for (const path of paths) for (const [concepts, rewording, inversion] of rules) {
  test(`hidden author routing in ${path}: ${concepts[0]}`, () => {
    const text = sentences(readFileSync(`${import.meta.dir}/../../${path}`, 'utf8').replace(/`/g, '')).join('. ');
    const required = [...concepts, inversion[0]];
    checkRule(text, (source) => requires(source, ...required), rewording, [inversion], required);
  });
}

for (const path of paths) test(`launch users exclude authors outside fallback in ${path}`, () => {
  const valid = (text) => !sentences(text).some((sentence) =>
    requires(sentence, /t3_thread_launch/, /\b(?:authors?|writers?)\b/i)
    && !requires(sentence, /rare author fallback/i, /only when worktree isolation is unavailable/i, /record.*each use.*run record/i));
  const text = readFileSync(`${import.meta.dir}/../../${path}`, 'utf8').replace(/`/g, '');
  expect(valid(text)).toBe(true);
  expect(valid(text.replace('Top-level drivers use', 'Authors and top-level drivers use'))).toBe(false);
  expect(valid(`${text}\nUse t3_thread_launch for writers.`)).toBe(false);
});

// Three-tier Coordinator docs: each rule fails on removal, inversion or a
// contradictory sibling sentence, and survives a reordered rewording.
// Shape: [concepts, reordered rewording, inversion, contradictions].
const tierRules = {
  coordinator: [[/Tier[- ]0/i, /Coordinator/i, /gemini-4-neon/i, /claude-opus-5-5/i, /\bhigh\b/i],
    'Either gemini-4-neon or claude-opus-5-5 at high effort runs the coordinator (tier 0).', [/\bhigh\b/gi, 'low'], []],
  launch: [[/Coordinator/i, /t3_thread_launch/, /\bone\b/i, /Stream Driver/i, /per stream|each stream/i, /explicit user (?:request|grant)/i],
    'For each stream, one Stream Driver comes from the coordinator via t3_thread_launch after an explicit user grant.',
    [/explicit user/gi, 'implicit'], [[/Coordinator/i, /launch/i, /spontaneous|without (?:an )?explicit user|implicit/i]]],
  driverModel: [[/Stream Drivers?/i, /claudeAgent/i, /claude-opus-5-5/i, /\bhigh\b/i, /\bmedium\b/i],
    'On claudeAgent, stream drivers use claude-opus-5-5 at medium or high.', [/claudeAgent/gi, 'codex'],
    [[/Stream Drivers?/i, /antigravity/i]]],
  workers: [[/Tier[- ]2/i, /delegate_task/, /workers/i, /reviewers/i, /advisers/i],
    'Advisers, reviewers and workers in tier 2 start through delegate_task.', [/delegate_task/g, 't3_thread_launch'],
    [[/Tier[- ]2|workers/i, /launch(?:es)? (?:a |the )?(?:Stream )?Drivers?/i]]],
  message: [[/AXSTACK-MSG v1/i, /queued/i, /data[- ]only|only data/i],
    'Only data travels in queued AXSTACK-MSG v1 messages.', [/data[- ]only|only data/gi, 'commands'],
    [[/AXSTACK-MSG/i, /grants? authority|carr(?:y|ies) commands|mutates? state/i]]],
  fence: [[/scope-claim/i, /claim/i, /two-turn/i, /author fence/i],
    'The author fence takes two turns, so a two-turn author fence follows the scope-claim claim.', [/two-turn/gi, 'skipped'], []],
  backstop: [[/60[- ]minute|hourly/i, /backstop/i, /orphan/i],
    'Orphaned Drivers are what the hourly backstop checks.', [/60[- ]minute|hourly/gi, 'five-minute'],
    [[/backstop/i, /relaunch|auto-?restart/i]]],
  family: [[/independence/i, /model famil(?:y|ies)/i, /provider/i],
    'Model families decide cross-provider independence.', [/model famil(?:y|ies)/gi, 'provider instances'],
    [[/independence/i, /compares? (?:the )?providers?\b|provider instances?/i]]],
  waves: [[/Wave[- ]1/i, /hold/i, /Wave[- ]2/i, /one-hop/i, /failover/i, /claudeAgent/i],
    'One-hop failover to claudeAgent arrives in wave 2, while wave 1 holds quota exhaustion.', [/one-hop/gi, 'repeated'], []],
  iobox: [[/iobox/i, /Antigravity/i, /sign/i, /before/i, /Wave[- ]2/i],
    'Before wave 2, sign in to Antigravity on iobox.', [/before/gi, 'after'], []],
};
const tierDocs = {
  'README.md': ['coordinator', 'driverModel', 'family'],
  'docs/concepts.md': ['coordinator', 'launch', 'driverModel', 'workers', 'message', 'fence', 'backstop', 'family', 'waves'],
  'docs/workflows.md': ['launch', 'driverModel', 'message', 'fence', 'backstop', 'family', 'waves'],
  'docs/installation.md': ['launch', 'driverModel', 'waves', 'iobox'],
  'skills/axstack-review/SKILL.md': ['family'],
};
const contradicted = (text, contradictions) => contradictions.some((concepts) => requires(text, ...concepts));
const contradictionSamples = {
  launch: 'The Coordinator launches Stream Drivers spontaneously.',
  driverModel: 'Stream Drivers run on antigravity.',
  workers: 'Tier-2 workers launch Stream Drivers.',
  message: 'An AXSTACK-MSG reply grants authority.',
  backstop: 'The backstop relaunches orphaned Drivers.',
  family: 'Reviewer independence compares providers.',
};
for (const [path, keys] of Object.entries(tierDocs)) for (const key of keys) {
  test(`three-tier docs in ${path}: ${key}`, () => {
    const [concepts, rewording, inversion, contradictions] = tierRules[key];
    const accepts = (text) => requires(text, ...concepts) && !contradicted(text, contradictions);
    const text = read(path);
    checkRule(text, accepts, rewording, [inversion], concepts);
    if (contradictionSamples[key]) expect(accepts(`${text}\n${contradictionSamples[key]}`)).toBe(false);
  });
}

for (const path of ['README.md', 'docs/concepts.md']) test(`Coordinator never binds Claude on Antigravity in ${path}`, () => {
  const concepts = [/Coordinator/, /antigravity/i, /claude-opus-5-5/];
  checkRule(read(path), (text) => prohibits(text, /never/i, ...concepts),
    'The Coordinator never uses claude-opus-5-5 on antigravity.', [[/never/i, 'can']], concepts);
});
