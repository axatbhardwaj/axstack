import { test, expect } from 'bun:test';
import { isVendored } from './vendored-paths.js';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { loadedReferences } from './prose-contract.js';

const root = `${import.meta.dir}/../..`;
const referencePath = `${root}/skills/axstack/references/run-record.md`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');

function filesBelow(path) {
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = `${path}/${entry.name}`;
    return entry.isDirectory() ? filesBelow(child) : [child];
  });
}

test('run-record: shared reference exists and lifecycle links to it', () => {
  expect(existsSync(referencePath), 'missing shared run-record reference').toBe(true);
  expect(read('skills/axstack/references/lifecycle.md')).toContain('[Run record](run-record.md)');
});

// A chat-only wait has no path choice to reach the conditional pointer in
// contracts.md, so the shared waiting-turn rule loads the parking rules itself.
test('run-record: waiting-turn parking eligibility loads the parked-hold rules', () => {
  const section = read('skills/axstack/references/run-record.md')
    .split('## Waiting-turn and closing records')[1].split('\n## ')[0].replace(/\s+/g, ' ');
  const link = 'advised-holds.md#parked-user-reply-holds';
  expect(loadedReferences(section)).toContain(link);
  // Select the sentence by its destination so a reworded lead-in still counts.
  const directive = section.split(/(?<=[.!?;])\s+/).find((sentence) => sentence.includes(`(${link})`));
  expect(directive).toMatch(/parking eligibility/i);
  expect(loadedReferences(section.replace(directive, ''))).not.toContain(link);
  expect(loadedReferences(section.replace(directive, `Never ${directive}`))).not.toContain(link);
  expect(loadedReferences(section.replace(directive, directive.replace(/^\w+/, 'Consult')))).toContain(link);
});

test('run-record: initialization pointer, ownership, fallback and archive stay local', () => {
  const text = read('skills/axstack/references/run-record.md');
  // Documented run-init execution is covered by trusted-cwd.test.js.
  const output = text.match(/^(?:Prints|Returns|Emits)\b[^\n]*/m)?.[0] ?? '';
  expect(output).toMatch(/JSON.*record.*evidence.*scratch/i);
  expect(output).not.toMatch(/\b(?:no|not|never|without)\b/i);
  expect(text).toMatch(/driver[^.]*chooses[^.]*slug/i);
  expect(text).toMatch(/never[^.]*raw request text/i);
  expect(text).toMatch(/non-Git[^.]*private host state/i);
  expect(text).toMatch(/Archived[^.]*status/i);
  expect(text).toMatch(/never[^.]*move[^.]*delete|nothing[^.]*moved[^.]*deleted/i);
});

test('run-record: resume location names shared Git metadata and excludes tracking', () => {
  const text = read('skills/axstack/references/run-record.md');
  const location = text.split('## Location and identity')[1]?.split('\n## ')[0] ?? '';
  const statement = location.split(/\.\s+/).find((sentence) =>
    sentence.includes('<git-common-dir>/axstack/runs/<id>/progress.md')) ?? '';
  expect(statement).toContain('git rev-parse --path-format=absolute --git-common-dir');
  expect(statement).toMatch(/shared across\s+worktrees|worktrees\s+share/i);
  expect(statement).not.toMatch(/(?:not|never)\s+(?:live|reside|stored|shared)/i);
  expect(statement).toMatch(/never\s+(?:tracked|enters? the tracked tree)|(?:remain|stay)\s+untracked/i);
});

test('run-record: compact template carries required run and task fields', () => {
  const text = read('skills/axstack/references/run-record.md');
  const templates = [...text.matchAll(/```text\n([\s\S]*?)```/g)].map((match) => match[1]);
  const template = templates.find((block) => block.includes('Run:') && block.includes('| Task |'));
  expect(template, 'missing compact progress.md template').toBeTruthy();
  for (const field of ['Driver:', 'Scope:', 'Source base:', 'Updated:']) {
    expect(template).toContain(field);
  }
  for (const column of ['Dependencies', 'Owner', 'State', 'Revision evidence', 'Next action']) {
    expect(template).toContain(column);
  }
  expect(template).toMatch(/Driver:[^\n]*sole writer/i);
  const header = template.split('\n').find((line) => line.startsWith('| Task |'));
  const example = template.split('\n').find((line) => line.startsWith('| <task> |'));
  const cellCount = (line) => line.split('|').length - 2;
  expect(cellCount(example), 'task example must match header cell count').toBe(cellCount(header));
  expect(example).toContain('<role + session ID + worktree, or receipt ref>');
});

test('run-record: decision trail and learnings are reviewable and resumable', () => {
  const text = read('skills/axstack/references/run-record.md');
  const templates = [...text.matchAll(/```text\n([\s\S]*?)```/g)].map((match) => match[1]);
  const template = templates.find((block) => block.includes('Run:') && block.includes('| Task |'));
  expect(template).toContain('Learnings:');
  const header = template.split('\n').find((line) => line.startsWith('| When |'));
  const example = template.split('\n').find((line) => line.startsWith('| <UTC timestamp> |'));
  expect(header, 'decision table header').toBeTruthy();
  for (const column of ['Decision', 'Why', 'Evidence', 'Result']) expect(header).toContain(column);
  const cellCount = (line) => line.split('|').length - 2;
  expect(cellCount(example), 'decision example must match header cell count').toBe(cellCount(header));
  expect(text).toMatch(/evidence pointer[^.]*never a paragraph/i);
  expect(text).toMatch(/arena synthesis note[^.]*recorded as `Decisions` rows/i);
  expect(text).toMatch(/Learnings[^.]*next owner[^.]*code and history do not\s+show/i);
  expect(text).toMatch(/Read it on resume/i);
  expect(text).toMatch(/append, never rewrite/i);

  // The inclusion boundary is the rule, not the table: a choice a reviewer
  // cannot reconstruct from Git or PR state belongs; routine mechanics do not.
  const section = text.split('## Decision trail and learnings')[1].split('## Privacy')[0];
  expect(section.replace(/\s+/g, ' ')).toMatch(/could not reconstruct from Git or PR state belongs here; routine mechanics do not/);
  expect(section).toMatch(/one row per consequential choice/);
  for (const column of ['when', 'what was chosen', 'why in plain words', 'evidence pointer', 'result']) {
    expect(section, `Decisions must define ${column}`).toContain(column);
  }
  expect(section).toMatch(/\(`tests green`, `reverted`, `held`, `open`\)/);
  expect(section).toMatch(/SHA, PR, receipt,\s+`file:line`, or artifact path/);
  // Learnings names its content categories and their evidence pointer.
  expect(section).toMatch(/root causes, gotchas, patterns that held or failed, and where the\s+evidence lives/);
  expect(section).toMatch(/keep entries as short as the evidence pointer allows/);
});

test('run-record: reconciliation protects ownership and revision evidence', () => {
  const text = read('skills/axstack/references/run-record.md');
  expect(text).toMatch(/driver[^.]*sole writer/i);
  expect(text).toMatch(/prompt contract[^.]*not a lock/i);
  expect(text).toMatch(/discover[^.]*existing runs/i);
  expect(text).toMatch(/match[^.]*repo[^.]*scope|match[^.]*scope[^.]*repo/i);
  expect(text).toMatch(/never[^.]*blindly[^.]*latest/i);
  expect(text).toMatch(/duplicate writer/i);
  expect(text).toMatch(/approval[^.]*evidence[^.]*older\s+revision|stale[^.]*evidence[^.]*revision/i);
  expect(text).toMatch(/task completion[^.]*capability[^.]*merged/i);
  expect(text).toMatch(/prior driver[^.]*inactive|inactive[^.]*prior driver/i);
  expect(text).toMatch(/inactive[^.]*actual T3 thread[^.]*run state/i);
  expect(text).toMatch(/idle alone[^.]*never[^.]*reassign/i);
  expect(text).toMatch(/explicit[^.]*accepted transfer/i);
  expect(text).toMatch(/uncertain[^.]*live conflict[^.]*hold|live conflict[^.]*uncertain[^.]*hold/i);
  expect(text).toMatch(/never[^.]*overwrite/i);
  expect(text).toMatch(/prior driver[^.]*different valid accepted\s+owner[^.]*stop/i);
  expect(text).toMatch(/derived progress[^.]*not authority/i);
  for (const source of ['T3 threads and runs', 'Git revisions', 'forge/PR state', 'approved spec']) {
    expect(text).toContain(source);
  }
  expect(text).toMatch(/driver[^.]*verifies[^.]*exact SHAs[^.]*receipts[^.]*before recording a transition/i);
  expect(text).toMatch(/worker[^.]*claim[^.]*not verification/i);
});

test('run-record: use is proportional and content stays compact and private', () => {
  const text = read('skills/axstack/references/run-record.md');
  expect(text).toMatch(/required[^.]*substantive[^.]*delegated[^.]*resumable/i);
  expect(text).toMatch(/one-step direct[^.]*no|not required[^.]*one-step direct/i);
  for (const excluded of ['tokens', 'transcripts', 'full\\s+worker\\s+output']) {
    expect(text).toMatch(new RegExp(`no[^.]*${excluded}`, 'i'));
  }
  expect(text).toMatch(/Git metadata[^.]*not pushed/i);
  expect(text).toMatch(/copied|backed up/i);
});

test('run-record helpers stay in packaged skills; evidence archival has no runtime control', () => {
  const runtimeFiles = [
    ...filesBelow(`${root}/src`),
    ...filesBelow(`${root}/bin`),
  ];
  expect(runtimeFiles.filter((path) => /run-record|progress-ledger|progress\.md/i.test(path))).toEqual([]);
  // Anatomy scripts are pinned drawing sources, outside the runtime helper inventory.
  const skillScripts = filesBelow(`${root}/skills`).filter((path) => path.includes('/scripts/')
    && !isVendored(path.slice(root.length + 1))).sort();
  expect(skillScripts).toEqual([
    `${root}/skills/axstack/scripts/archive-evidence.js`,
    `${root}/skills/axstack/scripts/capture-identity.js`,
    `${root}/skills/axstack/scripts/check-run.js`, // Includes read-only R5 plan/trace; no new helper.
    `${root}/skills/axstack/scripts/command-capture.js`,
    `${root}/skills/axstack/scripts/git-argv.js`,
    `${root}/skills/axstack/scripts/default-settings.js`,
    `${root}/skills/axstack/scripts/design-matrix-ancestry.js`,
    `${root}/skills/axstack/scripts/design-matrix-classify.js`,
    `${root}/skills/axstack/scripts/design-matrix-parse.js`,
    `${root}/skills/axstack/scripts/design-matrix.js`,
    `${root}/skills/axstack/scripts/hub-secret.js`,
    `${root}/skills/axstack/scripts/hooks-check.js`,
    `${root}/skills/axstack/scripts/hub-usage.js`,
    `${root}/skills/axstack/scripts/image-evidence.js`,
    `${root}/skills/axstack/scripts/lane-owner.js`,
    `${root}/skills/axstack/scripts/ledger-reconcile.js`,
    `${root}/skills/axstack/scripts/mermaid-check.js`,
    `${root}/skills/axstack/scripts/model-binding.js`,
    `${root}/skills/axstack/scripts/mermaid-export.js`,
    `${root}/skills/axstack/scripts/mermaid-figure.js`,
    `${root}/skills/axstack/scripts/sync-default.js`,
    `${root}/skills/axstack/scripts/dispatch-plan.js`,
    `${root}/skills/axstack/scripts/dispatch.js`,
    `${root}/skills/axstack/scripts/evidence-inspector.js`,
    `${root}/skills/axstack/scripts/fleet-config.js`,
    `${root}/skills/axstack/scripts/fleet-destination.js`,
    `${root}/skills/axstack/scripts/fleet-inventory.js`,
    `${root}/skills/axstack/scripts/fleet-native-receipt.js`,
    `${root}/skills/axstack/scripts/fleet-receipt.js`,
    `${root}/skills/axstack/scripts/fleet-dispatch.js`,
    `${root}/skills/axstack/scripts/fleet-facts.js`,
    `${root}/skills/axstack/scripts/fleet-proc.js`,
    `${root}/skills/axstack/scripts/fleet-sample.js`,
    `${root}/skills/axstack/scripts/fleet-sample-cli.js`,
    `${root}/skills/axstack/scripts/fleet-sample-io.js`,
    `${root}/skills/axstack/scripts/fleet-sample-manifest.js`,
    `${root}/skills/axstack/scripts/fleet-route-cli.js`,
    `${root}/skills/axstack/scripts/fleet-route-plan.js`,
    `${root}/skills/axstack/scripts/fleet-route.js`,
    `${root}/skills/axstack/scripts/fleet-scope.js`,
    `${root}/skills/axstack/scripts/fs-lock.js`,
    `${root}/skills/axstack/scripts/envelope.js`,
    `${root}/skills/axstack/scripts/envelope-streams.js`,
    `${root}/skills/axstack/scripts/scope-claim.js`,
    `${root}/skills/axstack/scripts/scope-conflict.js`,
    `${root}/skills/axstack/scripts/pr-digest.js`,
    `${root}/skills/axstack/scripts/pr-fresh.js`,
    `${root}/skills/axstack/scripts/pr-gate.js`,
    `${root}/skills/axstack/scripts/pr-shape.js`,
    `${root}/skills/axstack/scripts/pr-triage-binding.js`,
    `${root}/skills/axstack/scripts/agy-usage.js`,
    `${root}/skills/axstack/scripts/quota-cache.js`,
    `${root}/skills/axstack/scripts/quota-pace.js`,
    `${root}/skills/axstack/scripts/quota-pick.js`,
    `${root}/skills/axstack/scripts/quota-rebalance.js`,
    `${root}/skills/axstack/scripts/quota-sources.js`,
    `${root}/skills/axstack/scripts/quota.js`,
    `${root}/skills/axstack/scripts/readiness-run.js`,
    `${root}/skills/axstack/scripts/readiness.js`,
    `${root}/skills/axstack/scripts/resolve-models.js`,
    `${root}/skills/axstack/scripts/run-init.js`,
    `${root}/skills/axstack/scripts/schedule-drift.js`,
    `${root}/skills/axstack/scripts/scratch.js`,
    `${root}/skills/axstack/scripts/single-server.js`,
    `${root}/skills/axstack/scripts/t3-workflow-read.js`,
    `${root}/skills/axstack/scripts/test-repository.js`,
    `${root}/skills/axstack/scripts/usage-split.js`,
    `${root}/skills/axstack/scripts/wait-record.js`,
    `${root}/skills/voa/scripts/cleanup.js`,
    `${root}/skills/voa/scripts/evaluate.js`,
    `${root}/skills/voa/scripts/observations.js`,
    `${root}/skills/voa/scripts/records.js`,
    `${root}/skills/voa/scripts/voa.js`,
  ].sort());
  expect(read('skills/axstack/scripts/archive-evidence.js')).not.toMatch(/t3_thread_\w+|terminal close|worktree remove/i);
});

test('descriptions: every shipped skill is one-line, intent-first, and named', () => {
  const skillFiles = filesBelow(`${root}/skills`).filter((path) => path.endsWith('/SKILL.md'));
  expect(skillFiles).toHaveLength(21);
  for (const path of skillFiles) {
    const lines = readFileSync(path, 'utf8').split('\n');
    const descriptions = lines.filter((line) => line.startsWith('description:'));
    expect(descriptions, `${path}: exactly one description line`).toHaveLength(1);
    expect(descriptions[0], `${path}: intent-first description`).toMatch(
      /^description: When .+, use (?:axstack(?:-[a-z-]+)?|voa) /,
    );
  }
  expect(read('skills/axstack-watch/SKILL.md')).toMatch(
    /^description: When .*babysit.*existing PR.*use axstack-watch /im,
  );
});

test('run-record scenarios: five bounded decisions have the owned scenario shape', () => {
  const data = JSON.parse(read('tests/workflows/run-record-scenarios.json'));
  expect(data.version).toBe(1);
  const ids = data.cases.map((entry) => entry.id);
  expect(ids).toEqual([
    'resume-no-duplicate-writer',
    'ownership-seize-refused',
    'stale-evidence-hold',
    'task-done-vs-capability-merged',
    'proportional-scope-identity',
  ]);
  expect(new Set(ids).size).toBe(ids.length);
  for (const entry of data.cases) {
    expect(entry.title && entry.skill_ref && entry.input && entry.expected).toBeTruthy();
    expect(entry.input.request && entry.input.facts).toBeTruthy();
  }
});
