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

// Three-tier Coordinator docs: each rule fails on removal or inversion and survives rewording.
const tierRules = {
  coordinator: [[/Tier-0 Coordinator/i, /gemini-4-neon/, /claude-opus-5-5/, /high/],
    'A Tier-0 Coordinator runs gemini-4-neon high or claude-opus-5-5 high.', [/high/g, 'low']],
  launch: [[/Coordinator/, /t3_thread_launch/, /one (?:Tier-1 )?Stream Driver per stream/i, /explicit user (?:request|grant)/i],
    'Only on an explicit user grant, a Coordinator uses t3_thread_launch for one Stream Driver per stream.',
    [/explicit user/i, 'implicit']],
  driverModel: [[/Stream Drivers?/, /claudeAgent/, /claude-opus-5-5/, /high or medium/],
    'Stream Drivers bind claudeAgent with claude-opus-5-5 at high or medium.', [/claudeAgent/, 'antigravity']],
  workers: [[/Tier-2/, /delegate_task/, /workers/i, /reviewers/i, /advisers/i],
    'Tier-2 workers, reviewers and advisers start through delegate_task.', [/delegate_task/, 't3_thread_launch']],
  message: [[/AXSTACK-MSG v1/, /queued/i, /data only/i],
    'Queued AXSTACK-MSG v1 messages carry data only.', [/data only/i, 'commands']],
  fence: [[/scope-claim/, /claim/, /two-turn author fence/i],
    'A Driver uses scope-claim to claim scope and runs the two-turn author fence.', [/two-turn/i, 'skipped']],
  backstop: [[/60-minute/, /backstop/, /orphan/i],
    'A 60-minute backstop checks orphaned Drivers.', [/60-minute/, '5-minute']],
  family: [[/independence/i, /model famil(?:y|ies)/i, /provider/i],
    'Cross-provider independence compares model families.', [/model famil(?:y|ies)/i, 'provider instances']],
  waves: [[/Wave 1/, /hold/i, /Wave 2/, /one-hop/i, /failover/i, /claudeAgent/],
    'Wave 1 holds quota exhaustion, and Wave 2 adds one-hop failover to claudeAgent.', [/one-hop/i, 'repeated']],
  iobox: [[/iobox/, /Antigravity/, /sign/i, /before/i, /Wave 2/],
    'Sign iobox in to Antigravity before Wave 2.', [/before/i, 'after']],
};
const tierDocs = {
  'README.md': ['coordinator', 'driverModel', 'family'],
  'docs/concepts.md': ['coordinator', 'launch', 'driverModel', 'workers', 'message', 'fence', 'backstop', 'family', 'waves'],
  'docs/workflows.md': ['launch', 'driverModel', 'message', 'fence', 'backstop', 'family', 'waves'],
  'docs/installation.md': ['launch', 'driverModel', 'waves', 'iobox'],
  'skills/axstack-review/SKILL.md': ['family'],
};
for (const [path, keys] of Object.entries(tierDocs)) for (const key of keys) {
  test(`three-tier docs in ${path}: ${key}`, () => {
    const [concepts, rewording, inversion] = tierRules[key];
    checkRule(read(path), (text) => requires(text, ...concepts), rewording, [inversion], concepts);
  });
}

for (const path of ['README.md', 'docs/concepts.md']) test(`Coordinator never binds Claude on Antigravity in ${path}`, () => {
  const concepts = [/Coordinator/, /antigravity/i, /claude-opus-5-5/];
  checkRule(read(path), (text) => prohibits(text, /never/i, ...concepts),
    'The Coordinator never uses claude-opus-5-5 on antigravity.', [[/never/i, 'can']], concepts);
});
