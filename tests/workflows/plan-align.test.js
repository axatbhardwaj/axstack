import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { requires, ruleText } from './prose-contract.js';

const skills = `${import.meta.dir}/../../skills`;
const read = (path) => readFileSync(`${skills}/${path}.md`, 'utf8');
const plan = read('axstack-plan/SKILL');
const spec = plan.split('## Spec and tickets')[1]
  .split('## Before writing')[0];
const parallel = read('axstack/references/parallel-first');
const runtime = read('axstack/references/t3-runtime');

test('Align opens intake and scopes design before building', () => {
  const first = ruleText(plan.split('## Intake')[1].split('2. ')[0]);
  expect(first.trim()).toMatch(/^1\. (?:\*\*)?Align\b/);
  expect(first).toMatch(/observed problem.*scope.*exclusions.*decisions.*design rung/);
  expect(first).toContain('stop before building');
  expect(first).toMatch(/rung 0.*one module.s existing interface.*one ticket.*no fan-out/i);
  expect(first).toMatch(/rungs 1–2.*sketch.*concept map/i);
});

test('plan keeps one generated design diagram per ticket map', () => {
  const rules = ruleText(spec);
  expect(rules).toMatch(/multi-ticket.*concepts and syncs/);
  expect(rules).toMatch(/ticket-check.*until it passes/);
  expect(requires(spec, /one/, /designDiagram/, /--mermaid/))
    .toBe(true);
  expect(requires(spec, /map diagram inline/, /owner/)).toBe(true);
});

test('new or amended specs require three explained views', () => {
  expect(requires(spec, /new or amended spec/, /exactly three Mermaid/))
    .toBe(true);
  expect(requires(spec, /each view/, /own Markdown section/,
    /explanatory prose/)).toBe(true);
  expect(requires(spec, /C4 container.*first/, /ELK/, /flowchart TB/,
    /named system boundary/, /types in parentheses/,
    /labeled relationships/)).toBe(true);
  expect(requires(spec, /stateDiagram-v2/, /actual transitions/))
    .toBe(true);
  expect(requires(spec, /sequenceDiagram/, /domain/, /`alt`/, /`else`/,
    /main.*failure/, /message.*each branch/)).toBe(true);
});

test('spec review checks structure and reconciles meaning', () => {
  expect(requires(spec, /ticket-check/, /--spec/, /before.*acceptance/))
    .toBe(true);
  expect(requires(spec, /show all three.*inline/i, /owner/)).toBe(true);
  expect(requires(spec, /reconcile/, /diagrams/, /prose/, /glossary/,
    /actual failure behavior/)).toBe(true);
  expect(requires(spec, /ticket acceptance checks/, /diagram elements/,
    /glossary names/)).toBe(true);
});

test('the matrix controls writers and every author diff is checked', () => {
  const rules = ruleText(parallel);
  expect(rules).toMatch(/ticket-check.*uncoupled.*parallel worktrees.*decoupled.*merge order/);
  expect(rules).toMatch(/one same-lab author.*syncs after their concepts/i);
  expect(rules).toMatch(/every author diff.*ticket-check.*--ticket ID --changed FILE/);
  expect(rules).toContain('driver writes nothing');
});

test('drivers verify grants and report up an event-driven tree', () => {
  const rules = ruleText(runtime);
  expect(rules).toMatch(/spawn drivers.*axstack fleet brief/i);
  expect(rules).toMatch(/child verifies.*authority.*t3_thread_read/);
  expect(rules).toMatch(/driver.*last line.*axstack-status\/1/i);
  expect(rules).toMatch(/orchestrators and drivers wake only on delegate completion, a relayed PR event, an owner message or the backstop timer/i);
  expect(rules).toMatch(/each wake.*one snapshot.*axstack fleet facts/i);
  expect(rules).toMatch(/only the root watches PRs.*relay.*down/i);
});

test('only authority holds reach the owner', () => {
  const rules = ruleText(runtime);
  expect(rules).toMatch(/hold for the owner only.*`consent`, `credential` or `irreversible`/i);
  expect(rules).toMatch(/resolve.*source, a script or standing consent/i);
});

for (const [script, prose] of [
  ['ticket-check', plan + parallel],
  ['fleet', runtime.split('## Brief and return')[1]],
]) {
  test(`${script} advertises the flags used in its guidance`, () => {
    const result = Bun.spawnSync([process.execPath, `${skills}/axstack/scripts/${script}.js`, '--help']);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const flags = /--[a-z][a-z0-9-]*/g;
    const advertised = result.stdout.toString().match(flags);
    const cited = prose.match(flags) ?? [];
    expect(cited.length).toBeGreaterThan(0);
    for (const flag of cited) expect(advertised).toContain(flag);
  });
}

test('specs name integration boundaries and proof', () => {
  expect(requires(spec, /name/i, /consumed and produced interfaces/i,
    /parallel slices/i, /integration check/i)).toBe(true);
});

test('read-only workers report gaps without changing source', () => {
  expect(requires(parallel, /read-only workers?/i, /report.*gaps to the driver/i,
    /leave.*source alone/i)).toBe(true);
});

test('blocked dependencies leave unrelated work moving', () => {
  expect(requires(parallel, /keep unrelated work moving/i, /blocked dependency|dependency is blocked/i)).toBe(true);
});

const brief = runtime.split('## Brief and return')[1].split('## Completion and restart')[0];

test('workers stay within the brief', () => {
  expect(requires(brief, /workers stay in scope/i)).toBe(true);
});

test('children return pending PR waits up the tree', () => {
  expect(requires(brief, /children return/i, /pending PR waits/i, /parent/i, /wait=/)).toBe(true);
});

test('packaged links to parallel delivery resolve to headings', () => {
  const anchors = new Set(Array.from(parallel.matchAll(/^#{1,6} +(.+)$/gm),
    ([, heading]) => heading.trim().toLowerCase().replace(/ +/g, '-')));
  const broken = [];
  for (const path of readdirSync(skills, { recursive: true })) {
    if (!path.endsWith('.md')) continue;
    const markdown = readFileSync(`${skills}/${path}`, 'utf8');
    for (const [, anchor] of markdown.matchAll(/parallel-first\.md#([^\s)>"']+)/g)) {
      if (!anchors.has(anchor)) broken.push(`${path}: #${anchor}`);
    }
  }
  expect(broken).toEqual([]);
});

test('spec edits reopen acceptance and renew scope votes', () => {
  expect(requires(spec, /diagram or text edit/i, /accepted spec/,
    /draft/i, /pin amendments separately/i,
    /renew acceptance and scope votes/i, /before dependent work/i))
    .toBe(true);
});

test('local documents use a digest without a PR', () => {
  expect(ruleText(brief)).toContain('local documents with SHA-256, not a PR.');
});

test('nested grants narrow against the parent brief', () => {
  expect(requires(brief, /narrow grants with `--parent-brief`/i)).toBe(true);
});

test('intake identifies users alongside the observed problem', () => {
  expect(plan.split('## Intake')[1].split('## Decide')[0]).toContain('observed problem, users, scope');
});

test('matching drivers are reused across projects', () => {
  expect(runtime).toContain('Reuse matching drivers even from another project');
});

test('planning decisions get independent scrutiny', () => {
  expect(plan.split('## Decide')[1].split('## Prototype')[0]).toContain('independent peers weigh options');
});
