import { test, expect } from 'bun:test';
import { checkRule, reasonOf, requires, sentences } from './prose-contract.js';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(`${import.meta.dir}/../../${path}`, 'utf8');

test('review manager uses one fixed current-state template and a separate history file', () => {
  const record = read('skills/axstack/references/run-record.md');
  const manager = read('skills/axstack/references/automations.md');
  const prompt = read('skills/axstack/references/review-manager-prompt.md');
  const template = record.split('## Review-manager continuity template')[1]?.split('```markdown\n')[1]?.split('```')[0];

  expect(template, 'single Markdown template in run-record.md').toBeTruthy();
  for (const section of ['Lane state', 'Open holds', 'Watermarks', 'Last pass']) {
    expect(template).toContain(`## ${section}\n`);
  }
  expect(record).toMatch(/every admitted pass overwrites[^.]*four[^.]*sections/i);
  expect(record).toMatch(/read back[^.]*before[^.]*terminal close/i);
  expect(record).toMatch(/superseded history[^.]*once[^.]*separate[^.]*history file[^.]*beside/i);
  expect(record).toMatch(/no change[^.]*at most one line/i);
  expect(record).toMatch(/60 lines[^.]*normal budget[^.]*not a truncation rule/i);
  expect(record).toMatch(/open holds[^.]*watermarks[^.]*never dropped/i);
  expect(manager).toContain('[Review-manager continuity template](run-record.md#review-manager-continuity-template)');
  expect(prompt).toContain('run-record.md#review-manager-continuity-template');
});

test('T3 pass settlement preserves the current pass and separates metadata from removal', () => {
  const runtime = read('skills/axstack/references/t3-runtime.md').replace(/\s+/g, ' ');
  const hygiene = read('skills/axstack/references/workspace-hygiene.md').replace(/\s+/g, ' ');
  expect(runtime).toContain('Require T3 terminal run evidence before `t3_thread_organize` settle or archive; these metadata actions are not worktree removal.');
  expect(hygiene).toContain('Never remove the current driver, current pass, an active or unknown thread, an unsettled descendant, or a resource with ambiguous ownership.');
});

test('scheduled passes sweep recorded repositories after predecessor cleanup', () => {
  const hygiene = read('skills/axstack/references/workspace-hygiene.md').replace(/\s+/g, ' ');
  const manager = read('skills/axstack/references/automations.md').replace(/\s+/g, ' ');

  expect(hygiene).toMatch(/scheduled pass[^.]*recorded cleanup authority[^.]*lane's driver/i);
  expect(hygiene).toMatch(/project-scoped T3 threads[^.]*git worktree list --porcelain[^.]*run records/i);
  expect(hygiene).toMatch(/merged or closed author[\s\S]*head is retrievable from the forge[\s\S]*unverifiable state holds/i);
  expect(hygiene).toMatch(/Salvage an eligible dirty author first/i);
  expect(hygiene).toMatch(/silent when nothing was removed/i);
  expect(manager).toMatch(/Only the owner-of-record pass retires settled predecessor passes[\s\S]*?Then run the driver-start orphan sweep/i);
  expect(manager).toMatch(/Session admission[\s\S]*?owner-of-record performs guarded retirement[\s\S]*?before discovery or admission/i);
  expect(manager).toMatch(/sweep[^.]*silent when nothing was removed/i);
  expect(manager).toMatch(/sweep results[^.]*continuity[^.]*Open holds/i);
});

test('watch sweep needs cleanup authority independent of repair authority', () => {
  const watch = read('skills/axstack-watch/references/watch-runtime.md').replace(/\s+/g, ' ');
  expect(watch).toMatch(/task-owned watch[^.]*recorded cleanup authority[\s\S]*?driver-start orphan sweep/i);
  expect(watch).toMatch(/cleanup authority[^.]*separate from[^.]*does not imply[^.]*repair or maintenance authority/i);
});

test('lane-owning watch pass records its own sweep results', () => {
  const hygiene = read('skills/axstack/references/workspace-hygiene.md').replace(/\s+/g, ' ');
  const watch = read('skills/axstack-watch/references/watch-runtime.md').replace(/\s+/g, ' ');
  expect(hygiene).toMatch(/Cleanup-authorized scheduled passes[^.]*continuity[\s\S]*Open holds/i);
  expect(watch).toMatch(/cleanup-authorized[^.]*pass[^.]*silent when nothing was removed[^.]*continuity[^.]*Open holds/i);
});

test('author retention ends when its PR merges or closes', () => {
  expect(read('skills/axstack-cleanup/SKILL.md')).toMatch(/Keep an author worktree until its PR merges or closes/i);
  expect(read('skills/axstack-implement/SKILL.md')).toMatch(/Keep the author candidate until its PR merges or\s+closes/i);
});

test('task-owned T3 watch deletion preserves driver settlement', () => {
  const runtime = read('skills/axstack-watch/references/watch-runtime.md').replace(/\s+/g, ' ');
  expect(runtime).toContain('The initiating T3 thread remains the sole driver and `progress.md` writer.');
  expect(runtime).toContain('Delete only the recorded watch with `delete_scheduled_task` and read back its absence with `list_scheduled_tasks`.');
  expect(runtime).toContain('An uncertain delete preserves the hold and recorded schedule ID.');
  expect(runtime).toMatch(/cancellation prevents new work[^.]*does not prove running workers exited/i);
  expect(runtime).toMatch(/chat-run watch[^.]*defer[^.]*nothing remains unsettled[^.]*deletion[^.]*chat-run stop conditions/i);
  expect(runtime).toMatch(/driver separately settles workers[^.]*preserves evidence[^.]*archives the run/i);
  expect(runtime).toMatch(/unavailable driver leaves those steps pending/i);
  expect(runtime).not.toMatch(/save[^.]*observation continuity/i);
});

test('sweeping drivers also report in chat, with a reason', () => {
  const hygiene = read('skills/axstack/references/workspace-hygiene.md');
  const concepts = [/sweeping drivers/i, /\breport\b/i, /\bchat\b/i];
  const accepts = (text) => sentences(text).some((clause) => requires(clause, ...concepts) && reasonOf(clause).length > 0);
  checkRule(hygiene, accepts, 'In chat sweeping drivers report as well, because the user reads chat and not the run record.',
    [[/\balso report\b|\breport as well\b/i, 'never report']], concepts);
  expect(hygiene.replace(/\s+/g, ' ')).toMatch(/silent when nothing was removed/i);
});
