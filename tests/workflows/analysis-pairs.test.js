import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, requires, sentences } from './prose-contract.js';

const root = import.meta.dir.slice(0, -'/tests/workflows'.length);
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');
const compact = (path) => read(path).replace(/\s+/g, ' ');

// These checks pin written dispatch contracts, not live agent behavior.
test('analysis pairs: audit dispatch keeps every reconciliation boundary', () => {
  const audit = compact('skills/axstack-audit/SKILL.md');
  expect(audit).toMatch(/Dispatch `axstack-auditor` and `axstack-auditor-sol` independently on the same bounded brief, without cross-reading/i);
  expect(audit).toMatch(/driver reconciles findings per claim/i);
  expect(audit).toMatch(/never average verdicts/i);
  expect(audit).toMatch(/intentionally absent Sol seat[^.]*continue[^.]*base auditor alone/i);
  expect(audit).toMatch(/auditor-sol` is optional[^.]*fails[^.]*fence/i);
  expect(audit).toMatch(/auditor: UNKNOWN \(unlaunchable\)/i);
  expect(audit).toMatch(/mixed fan-out[^.]*Codex[^.]*Claude[^.]*hold/i);
});

test('analysis pairs: code and execution research name their Sol second seats', () => {
  // Concepts, not sentence wording: each list item names its base and second seat.
  const items = read('skills/axstack-research/SKILL.md').split(/\n\s*- /);
  for (const [base, second] of [['axstack-research-code', 'axstack-research-code-sol'],
    ['axstack-explore-execution', 'axstack-explore-execution-sol']]) {
    const item = items.find((text) => text.startsWith(`\`${base}\``));
    expect(item, base).toBeDefined();
    expect(requires(item.replace(/\s+/g, ' '), /second seat/i, new RegExp(`\`${second}\``))).toBe(true);
  }
});

test('analysis pairs: routing and declared scenarios cover presence and absence', () => {
  const routing = compact('skills/axstack/references/routing.md');
  const roster = compact('skills/axstack/references/role-roster.md');
  // Select roster bullets by the roles they bind, not by their opening words.
  const bullets = read('skills/axstack/references/role-roster.md').split(/\n- /).map((text) => text.replace(/\s+/g, ' '));
  const sonnet = bullets.find((text) => text.includes('`axstack-research-requirements`'));
  const pairs = bullets.find((text) => text.includes('`axstack-auditor-sol`') && !/^Optional seats/i.test(text));
  expect(sonnet).toBeTruthy();
  for (const role of [
    'axstack-research-requirements', 'axstack-research-code',
    'axstack-research-web', 'axstack-explore-execution',
  ]) expect(sonnet).toContain(role);
  expect(sonnet).toContain('claude/sonnet');
  expect(pairs).toBeTruthy();
  for (const role of [
    'axstack-auditor-sol', 'axstack-research-code-sol', 'axstack-explore-execution-sol',
  ]) expect(pairs).toContain(role);
  expect(pairs).toMatch(/mixed\/codex-only[^.]*intentionally absent in claude-only/i);
  expect(pairs).toMatch(/independent[^.]*same bounded brief[^.]*without cross-reading/i);
  expect(pairs).toMatch(/reconcile[^.]*findings per claim[^.]*never averages/i);
  expect(pairs).toMatch(/intentional absence[^.]*continue with Sonnet alone/i);
  expect(roster).toMatch(/Optional seats:/i);
  expect(roster).toMatch(/fence the attempt, record `absent \(<reason>\)`/i);
  expect(routing).toMatch(/An unavailable provider, model, role, mode or effort holds that role with no substitution/i);

  const cases = JSON.parse(read('tests/workflows/routing-scenarios.json')).cases;
  const mixed = cases.find(({ id }) => id === 'mixed-analysis-sonnet-high');
  expect(mixed?.expected?.routes).toContain('axstack-research-code-sol: codex/gpt-6.2-sol high');
  expect(mixed?.expected?.routes).toContain('axstack-explore-execution-sol: codex/gpt-6.2-sol high');
  expect(mixed?.expected?.pairing).toMatch(/independent[^.]*without cross-reading[^.]*per claim[^.]*without averaging/i);
  const absent = cases.find(({ id }) => id === 'claude-only-sol-pairs-absent');
  expect(absent?.expected?.absent).toEqual([
    'axstack-auditor-sol', 'axstack-research-code-sol', 'axstack-explore-execution-sol',
  ]);
  expect(absent?.expected?.base).toMatch(/Sonnet medium proceeds alone/i);
  expect(absent?.expected?.forbidden).toContain('substitute a Sol model');
});

test('analysis pairs: improve dispatches code research with its Sol pair', () => {
  const improve = compact('skills/axstack-improve/SKILL.md');
  expect(improve).toMatch(/axstack-research-code[^.]*axstack-research-code-sol/i);
  expect(requires(improve,
    /axstack-research-code[^.]*axstack-research-code-sol/i,
    /independently[^.]*(?:same|identical) bounded brief[^.]*without cross-reading/i,
  )).toBe(true);
  expect(improve).toMatch(/driver reconciles[^.]*per claim[^.]*never averages/i);
  expect(improve).toMatch(/intentionally absent[^.]*base seat alone/i);
  expect(improve).toMatch(/configured optional[^.]*fails to launch[^.]*fenced/i);
  const terms = [/(?:every|all) (?:other|remaining) mixed fan[- ]?outs?/i,
    /except|apart from|other than|excluding/i, /same[- ]binding/i,
    /\b(?:writers?|authors?)\b/i, /distinct[- ]brief/i, /non[- ]?writer/i, /packages?/i,
    /retain|require|must include/i, /at least one/i, /Codex/i, /Claude/i,
    /otherwise|else|\bor\b/i, /holds?|blocks?/i];
  const writer = /^same[- ]binding (?:engineering )?(?:writers?|authors?)$/i;
  const nonwriter = /^distinct[- ]brief non[- ]?writer (?:work )?packages?$/i;
  const accepts = (text) => sentences(text).some((sentence) => {
    if (!requires(sentence, ...terms)) return false;
    const exceptions = sentence.match(
      /(?:except|apart from|other than|excluding)\s+(?:(?:precisely|only)\s+)?(.+?),?\s+(?:must\s+)?(?:retains?|requires?|includes?)\b/i,
    )?.[1].replace(/,$/, '').split(/\s*(?:,|\band\b|&)\s*/i);
    // Bound the complete exception list, so an extra class cannot silently
    // inherit an exemption merely because both approved classes are present.
    return exceptions?.length === 2
      && exceptions.some((entry) => writer.test(entry))
      && exceptions.some((entry) => nonwriter.test(entry))
      && /at least one (?:Codex|Claude) and (?:at least )?one (?:Codex|Claude)/i.test(sentence);
  });
  const equivalent = 'All remaining mixed fan-outs, except same-binding writers and distinct-brief nonwriter packages, require at least one Codex and one Claude seat, else block the affected work.';
  const reordered = 'Every other mixed fanout, apart from only distinct brief non-writer work packages and same binding engineering authors, must include at least one Claude and one Codex seat, otherwise hold the affected work.';
  expect(accepts(equivalent)).toBe(true);
  expect(accepts(reordered)).toBe(true);
  const extraExemption = [/non[- ]?writer (?:work )?packages?/i, '$& and unnamed work'];
  expect(accepts(equivalent.replace(...extraExemption))).toBe(false);
  expect(accepts(reordered.replace(...extraExemption))).toBe(false);
  const inversions = [
    [/at least one/i, 'zero'], [/Codex/i, 'another Claude'], [/Claude/i, 'another Codex'],
    [/holds?|blocks?/i, 'do not hold'],
    [/\b(?:retains?|requires?|must include)\b/i, 'may retain'],
    [/same[- ]binding/i, 'any-binding'],
    [/distinct[- ]brief/i, 'same-brief'], [/non[- ]?writer/i, 'reviewer'],
    [/(?:every|all) (?:other|remaining) mixed fan[- ]?outs?/i, 'Same-brief mixed corroboration'],
    extraExemption,
  ];
  // Validate the predicate's probes even while the real instruction is red.
  // This is test-harness evidence, not a passing production contract.
  checkRule(equivalent, accepts, reordered, inversions, terms);
  // Normalize links and keep a semicolon-linked hold with its own floor.
  const floor = sentences(improve.replace(/;\s*(?=(?:otherwise|else)\b)/gi, ', ')).join('. ');
  expect(accepts(floor), 'Improve must cover every residual mixed fan-out with exactly the approved exemptions').toBe(true);
  checkRule(floor, accepts, equivalent, inversions, terms);
});

test('primary auditor roster follows each preset policy', () => {
  const roster = read('skills/axstack/references/role-roster.md');
  const bullet = roster.match(/^- `axstack-auditor`:([\s\S]*?)(?=^- )/m)?.[0];
  expect(bullet).toBeTruthy();
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    const auditor = JSON.parse(read(`profiles/presets/${preset}.json`)).roles
      .find(({ id }) => id === 'axstack-auditor');
    const route = `${auditor.provider}/${auditor.modelClass}`;
    const concepts = [new RegExp(route), new RegExp(auditor.thinkingOptionId), new RegExp(`in ${preset}`)];
    checkRule(sentences(bullet).join('. '), (text) => requires(text, ...concepts),
      `The primary auditor uses ${route} at ${auditor.thinkingOptionId} effort in ${preset}.`,
      [[new RegExp(route), 'unavailable/model']], concepts);
  }
});

test('claude-only prose names its actual primary auditor class', () => {
  const auditor = JSON.parse(read('profiles/presets/claude-only.json')).roles
    .find(({ id }) => id === 'axstack-auditor');
  const concepts = [/claude-only/i, /axstack-auditor/i, new RegExp(`Claude ${auditor.modelClass}`, 'i'), new RegExp(auditor.thinkingOptionId)];
  checkRule(sentences(read('docs/workflows.md')).join('. '), (text) => requires(text, ...concepts),
    `In claude-only, axstack-auditor uses the Claude ${auditor.modelClass} class at ${auditor.thinkingOptionId} effort.`,
    [[new RegExp(auditor.modelClass, 'i'), 'other-class']], concepts);
});

test('analysis pairs: routing preserves original ownership and direct-route duties', () => {
  const routing = compact('skills/axstack/references/routing.md');
  const roster = compact('skills/axstack/references/role-roster.md');
  expect(roster).toMatch(/`axstack-owner` owns one PR/i);
  expect(routing).toMatch(/An unavailable provider, model, role, mode or effort holds that role with no substitution/i);
  expect(routing).toMatch(/verify primary sources and code/i);
  expect(routing).toMatch(/escalate via adviser-directed investigators/i);
  expect(routing).toMatch(/red loop wanted -> `axstack-debug`/i);
  expect(routing).toMatch(/rank bounded candidates with evidence/i);
  expect(routing).toMatch(/reconcile run record[^.]*launch no native handoff/i);
  expect(routing).toMatch(/ownership-transfer\s+contract[^.]*explicit recipient acceptance/i);
  expect(routing).toMatch(/Never infer the author from the orchestrator or assume an imported own PR's author/i);
});
