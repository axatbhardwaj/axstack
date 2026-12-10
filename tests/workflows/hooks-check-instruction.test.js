import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, reasonOf, requires, sentences } from './prose-contract.js';

const skill = readFileSync(`${import.meta.dir}/../../skills/axstack-implement/SKILL.md`, 'utf8');
const section = skill.split(/^## 4\. /m)[1].split(/^## 5\. /m)[0]
  .replace(/--no-verify/g, 'noverifyflag').replace(/--no-env-file/g, 'noenvfileflag');
const prohibition = /\b(?:never|do not) (?:pass|use|override)\b/i;
const no = /\b(?:never|must not|do not)\b/i;
const nonzero = /\b(?:non[- ]?zero .*exit|exit (?:1 or 2|2 or 1))\b/i;
const trusted = /trusted (?:cwd|working directory)/i;
const envFlag = /noenvfileflag/;
const rules = [
  ['one successful check before the first commit in each worktree',
    (text) => requires(text, /before the first commit/i, /(?:each|every) worktree/i, /author|writer/i,
      /runs?|executes?/i, /hooks-check/i, trusted, /bun\s+noenvfileflag/i, /--repo/i),
    'In every worktree the writer executes hooks-check before the first commit from a trusted working directory using bun noenvfileflag <helper> --repo <checkout>.',
    [[/before/i, 'after'], [/runs?|executes?/i, 'skips'], [trusted, 'the target checkout'],
      [/(?:each|every) worktree/i, 'one run']],
    [/first commit/i, trusted, envFlag, /--repo/i]],
  ['one exit 0 covers later commits only while hook setup is unchanged',
    (text) => requires(text, /exit 0/i, /covers?|serves?/i, /later commits/i, /(?:that|the same) worktree/i,
      /while/i, /hook setup/i, /\bunchanged\b/i),
    'A single exit 0 serves all later commits in the same worktree while the hook setup stays unchanged.',
    [[/later commits/i, 'the first commit only'], [/covers?|serves?/i, 'is ignored for'], [/\bunchanged\b/i, 'changed']],
    [/exit 0/i, /later commits/i, /\bunchanged\b/i]],
  ['nonzero exits hold the commit and cite JSON',
    (text) => requires(text, nonzero, /hooks-check/i, /hold|stop/i, /commit/i, /AXSTACK-QUESTION/, /JSON/),
    'If a non-zero exit comes from hooks-check, stop the commit and return AXSTACK-QUESTION citing the JSON.',
    [[nonzero, 'exit 0'], [/hold|stop/i, 'proceed with']], [/AXSTACK-QUESTION/, /JSON/]],
  ['authors cannot install hooks or write shared metadata',
    (text) => prohibits(text, no, /authors?|writers?/i, /install|set up/i, /hooks/i,
      /writ\w*|modif\w*/i, /shared Git metadata/i),
    'Writers must not set up hooks or modify shared Git metadata.',
    [[no, 'may']], [/install|set up/i, /shared Git metadata/i]],
  ['driver owns documented hook setup and resumes the author',
    (text) => requires(text, /driver/i, /appl\w*|performs?/i, /documented/i, /hook setup/i, /resum\w*/i, /author|writer/i),
    'The driver performs the documented hook setup before resuming the writer.',
    [[/driver/i, 'author'], [/resum\w*/i, 'canceling']]],
  ['author reruns the check and requires exit zero',
    (text) => requires(text, /author|writer/i, /reruns?|checks? again/i, /hooks-check/i, /commit/i, /only/i, /exit 0/i),
    'The writer reruns hooks-check and commits only after exit 0.',
    [[/exit 0/i, 'exit 2'], [/reruns?|checks? again/i, 'skips']]],
  ['commit flags cannot bypass hooks',
    (text) => prohibits(text, prohibition, /commit/i, /noverifyflag/, /-n\b/),
    'For commits, do not pass -n or noverifyflag.',
    [[prohibition, 'may use']], [/noverifyflag/, /-n\b/]],
  ['hooks path cannot be overridden on commit',
    (text) => prohibits(text, prohibition, /commit/i, /core\.hooksPath/, /override/i),
    'Do not override core.hooksPath when committing.',
    [[/\b(?:never|do not) /i, 'always ']]],
];

for (const [name, accepts, rewording, inversions, concepts] of rules) {
  test(`implement hooks check: ${name}`, () => {
    checkRule(section, accepts, rewording, inversions, concepts);
  });
}

test('implement hooks check: the first-commit rule states its reason', () => {
  const rule = sentences(section).find((clause) => requires(clause, /before the first commit/i, /hooks-check/i));
  const [why] = reasonOf(rule ?? '');
  expect(why, 'missing ", because" or ", so that" reason').toMatch(/hooks?/i);
  expect(why).toMatch(/later commits|stay/i);
});

test('implement commit review: file structure and responsibilities before each commit, with a reason', () => {
  const concepts = [/review/i, /file structure/i, /responsibilities/i, /before (?:each|every) commit/i];
  const accepts = (text) => sentences(text).some((clause) => requires(clause, ...concepts) && reasonOf(clause).length > 0);
  checkRule(section, accepts, 'Before every commit review responsibilities and file structure, so that each file keeps one job.',
    [[/review/i, 'skip'], [/before/i, 'after']], concepts);
});

test('implement hooks check: a hook-relevant change requires a rerun, with a reason', () => {
  const concepts = [/\brerun\b/i, /hooks-check/i, /next commit/i, /hook file/i, /executable mode/i,
    /core\.hooksPath/, /revision/i];
  const accepts = (text) => sentences(text).some((clause) => requires(clause, ...concepts) && reasonOf(clause).length > 0);
  checkRule(section, accepts,
    'Before the next commit rerun hooks-check whenever a hook file, the executable mode of a hook, core.hooksPath or a revision touching hooks changes, because such a change can turn a hook off silently.',
    [[/\brerun\b/i, 'skip'], [/next commit/i, 'release']], concepts);
});
