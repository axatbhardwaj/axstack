import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');
const compact = (path) => read(path).replace(/\s+/g, ' ');
const readJson = (path) => JSON.parse(read(path));

// Structural checks for the arena procedure owned by brainstorm: who authors, who judges,
// how the pick and graft are bounded, and where the synthesis is recorded.

test('align research: dispatches source-specific branches with one owner each', () => {
  const text = compact('skills/axstack-align/SKILL.md');
  expect(text).toMatch(/not derivable[^.]*local repo[^.]*ordinary reading[^.]*dispatch[^.]*`axstack-research` branches[^.]*through T3/i);
  expect(text).toMatch(/requirements, code and web\./i);
  expect(text).not.toMatch(/\bX\b/);
  expect(text).toMatch(/one owner per branch[^.]*cross-harness[^.]*roles allow/i);
  expect(text).toMatch(/cited note[^.]*research skill.s source standards/i);
  expect(text).toMatch(/folds verified claims into the frontier[^.]*records the receipts/i);
  expect(text).toMatch(/ordinary reading stays in-chat[^.]*single factual lookup never dispatches/i);
});

test('brainstorm arena: Rung 2 judges replace critique for that question', () => {
  const text = compact('skills/axstack-brainstorm/references/arena.md');
  expect(text).toMatch(/Rung 2[^.]*judge rounds[^.]*hard-to-reverse choices[^.]*replace the critique round for that question/i);
});

test('align arena: advisers author, judges judge, driver picks and grafts', () => {
  const text = compact('skills/axstack-brainstorm/references/arena.md');
  for (const phase of ['Frame', 'Fan out', 'Cross-judge (Rung 2 only)', 'Pick', 'Graft', 'Present']) {
    expect(text, `phase ${phase}`).toMatch(new RegExp(`\\d\\. \\*\\*${phase.replace(/[()]/g, '\\$&')}\\.\\*\\*`));
  }
  expect(text).toMatch(/three to six gradeable rubric criteria/i);
  expect(text).toMatch(/candidates receive only the brief/i);
  for (const id of ['axstack-advisor-codex', 'axstack-advisor-claude', 'axstack-arena-candidate-opus',
    'axstack-arena-candidate-neon']) expect(text).toContain(id);
  expect(text).toMatch(/one candidate per configured family[^.]*same brief[^.]*without cross-reading/i);
  expect(text).toMatch(/the driver authors no candidate/i);
  expect(text).toMatch(/round 1[^.]*axstack-escalation-fable[^.]*score/i);
  expect(text).toMatch(/round 2[^.]*axstack-arena-judge-neon[^.]*axstack-arena-judge-astra[^.]*independently score/i);
  expect(text).not.toContain('axstack-arena-judge-opus');
  expect(text).toMatch(/driver and the Fable judge disagree on the base[^.]*caller re-invokes with the user.s rejection of the round-1 synthesis/i);
  expect(text).toMatch(/same anonymized candidates and rubric/i);
  expect(text).toMatch(/after round-2 verdicts return[^.]*re-picks in step 4[^.]*re-presents in step 6/i);
  expect(text).toMatch(/anonymized[^.]*relabeled candidates[^.]*rubric/i);
  expect(text).toMatch(/judges never author, never cross-read/i);
  expect(text).toMatch(/reads every candidate end to end/i);
  expect(text).toMatch(/never average verdicts or fabricate consensus/i);
  expect(text).toMatch(/convergence[^.]*adopt the consensus shape, no graft/i);
  expect(text).toMatch(/wide divergence[^.]*reframe and rerun once/i);
  expect(text).toMatch(/spec approval remains the one human checkpoint/i);
});

test('align arena: synthesis lands in Decisions rows and absent seats hold only that question', () => {
  const text = compact('skills/axstack-brainstorm/references/arena.md');
  expect(text).toMatch(/synthesis note[^.]*judge verdicts per round[^.]*`Decisions` rows/i);
  expect(text).toMatch(/confirmed Neon exhaustion or unavailability[^.]*missing proposal[^.]*synthesis[^.]*continue/i);
  expect(text).toMatch(/required adviser, candidate, or judge[^.]*unavailable[^.]*holds that question/i);
  expect(text).toMatch(/uncertain dispatch[^.]*reconcile[^.]*never treated as absent/i);
});

test('align arena: judge seats use configured efforts and mirror adviser availability', () => {
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    const roles = readJson(`profiles/presets/${preset}.json`).roles;
    expect(roles.find(({ id }) => id === 'axstack-arena-judge-opus')).toBeUndefined();
    const neonJudge = roles.find(({ id }) => id === 'axstack-arena-judge-neon');
    if (preset === 'mixed') {
      expect(neonJudge, 'mixed: missing Neon judge').toBeTruthy();
      expect(neonJudge.provider).toBe('antigravity');
      expect(neonJudge.model).toBe('gemini-4-neon');
      expect(neonJudge.modeId).toBe('full-access');
      expect(neonJudge.thinkingOptionId).toBe('high');
      expect(neonJudge.notes).toMatch(/required read-only panel judge[^.]*Fable[^.]*Astra/i);
    } else {
      expect(neonJudge, `${preset}: unexpected Neon judge`).toBeUndefined();
    }
    for (const seat of ['astra', 'fable']) {
      const judge = roles.find(({ id }) => id === (seat === 'astra' ? 'axstack-arena-judge-astra' : 'axstack-escalation-fable'));
      const adviser = roles.find(({ id }) => id === (seat === 'astra' ? 'axstack-advisor-codex' : 'axstack-advisor-claude'));
      expect(judge, `${preset}: missing judge ${seat}`).toBeTruthy();
      expect(judge.thinkingOptionId).toBe(seat === 'fable' && preset !== 'codex-only' ? 'high' : 'xhigh');
      expect(judge.provider).toBe(adviser.provider);
      expect(judge.modelClass ?? judge.model).toBe(seat === 'astra' ? (adviser.modelClass ?? adviser.model) : preset === 'codex-only' ? null : 'fable');
      expect(judge.notes).toMatch(/read-only/i);
      if (seat === 'fable') expect(judge.notes).toMatch(preset === 'mixed' ? /read-only panel judge/i : /read-only.*round 1/i);
      expect(judge.notes).toMatch(/never authors a candidate/i);
    }
  }
  const routing = compact('skills/axstack/references/role-roster.md');
  expect(routing).toMatch(/axstack-escalation-fable[^.]*round 1[^.]*axstack-arena-judge-neon[^.]*axstack-arena-judge-astra[^.]*round 2[^.]*all three[^.]*one panel in mixed/i);
  expect(routing).toMatch(/Mixed adds `axstack-advisor-neon`[^.]*`axstack-arena-candidate-opus`[^.]*required[^.]*`axstack-arena-candidate-neon`/i);
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    const roles = readJson(`profiles/presets/${preset}.json`).roles;
    for (const arenaRole of roles.filter(({ id }) => id.startsWith('axstack-arena-'))) {
      expect(arenaRole.thinkingOptionId).not.toBe('max');
      if (arenaRole.id.startsWith('axstack-arena-judge-')) {
        expect(arenaRole.notes).toMatch(/every candidate by label/i);
      }
    }
  }
});

test('align arena: scenario corpus covers three families and availability holds', () => {
  const cases = readJson('tests/workflows/align-grilling-scenarios.json').cases;
  const byId = Object.fromEntries(cases.map((item) => [item.id, item]));
  expect(byId['design-rung-2'].expected.join(' ')).toMatch(/Astra[^.]*Fable 5\.2[^.]*Opus[^.]*Neon/i);
  expect(byId['arena-neon-unavailable'].expected.join(' ')).toMatch(/missing Neon proposal[^.]*synthesis[^.]*Continue/i);
  expect(byId['arena-single-provider-hold'].expected.join(' ')).toMatch(/Hold[^.]*single-provider/i);
});

test('installation guide holds only the judge seats needed by each arena round', () => {
  const installation = compact('docs/installation.md');
  expect(installation).toMatch(/judges only for Rung 2 hard-to-reverse choices[^.]*round 1[^.]*Fable[^.]*round 2[^.]*Neon[^.]*Astra[^.]*required seat[^.]*unavailable[^.]*holds/i);
  expect(installation).toMatch(/judges only for Rung 2 hard-to-reverse choices[^.]*mixed runs one panel[^.]*Fable[^.]*Astra[^.]*Neon/i);
  expect(compact('docs/workflows.md')).toMatch(/mixed runs one Fable\/Astra\/Neon panel[^.]*axstack-escalation-fable[^.]*round 1[^.]*fresh Neon\/Astra round 2/i);
  expect(compact('docs/workflows.md')).not.toMatch(/swaps the round-2 judge/i);
  expect(compact('skills/axstack/references/contracts.md')).toMatch(/axstack-escalation-fable[^.]*only for arena judging/i);
  expect(compact('skills/axstack/references/lifecycle.md')).not.toMatch(/conditional rounds/i);
  expect(compact('skills/axstack/references/local-artifacts.md')).toMatch(/Rung 2 uses one panel in mixed/i);
  expect(compact('skills/axstack/references/local-artifacts.md')).toMatch(/Fable[^.]*required judge in each panel and round 1/i);
  expect(installation).not.toMatch(/arena-grade Align question holds until both judge seats can/i);
});
