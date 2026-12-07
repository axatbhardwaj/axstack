import { readSkillFile as readFileSync } from './skill-source.js';
import { test, expect } from 'bun:test';

import { checkRule, requires, sentences } from './prose-contract.js';
import { deriveModelClass } from '../../src/roles.js';

const root = import.meta.dir.slice(0, -'/tests/workflows'.length);
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');
const compact = (path) => read(path).replace(/\s+/g, ' ');

// Scenario assertions validate raw inputs and expected policy decisions. They
// do not execute a model and are not model-behavior evidence.
test('review modes: raw scenario contracts cover the amendments', () => {
  const data = JSON.parse(read('tests/workflows/review-modes-scenarios.json'));
  expect(data.version).toBe(1);
  expect(data.cases.map(({ id }) => id)).toEqual([
    'sol-authored-own',
    'opus-authored-own',
    'peer',
    'unknown-author',
    'unavailable-cross-model-reviewer',
    'stale-authoring-change',
    'automation-verdict-publication',
    'binding-deviation',
    'automation-incomplete-publishes-nothing',
  ]);
  for (const scenario of data.cases) {
    expect(scenario.skill_ref).toBe('axstack-review');
    expect(scenario.input.actual_author).toBeTruthy();
    expect(scenario.input.candidate).toBeTruthy();
    expect(scenario.expected).toBeTruthy();
  }
  const automation = data.cases.find((c) => c.id === 'automation-verdict-publication');
  expect(automation.input.caller).toMatch(/review manager|bounded PR coordinator/i);
  expect(automation.expected.publication).toMatch(/APPROVE|REQUEST_CHANGES/);
  expect(JSON.stringify(automation)).not.toMatch(/gate token/i);
  expect(automation.expected.publication).not.toMatch(/COMMENT/i);
});

// The remaining checks are shipped prompt-policy structure, not proof that a
// future agent will follow the prompts.
test('review modes: first peer dispatch requires the preset first seat and the peer seat', () => {
  const raw = read('skills/axstack-review/SKILL.md');
  const peer = raw.slice(raw.indexOf('- **Peer:**'), raw.indexOf('- **Authored:**')).replace(/\s+/g, ' ');
  const concepts = [/peer/i, /exactly two/i, /axstack-reviewer-peer-neon`? in `?mixed/, /axstack-reviewer-primary`? in single-provider/,
    /axstack-reviewer-peer(?!-neon)/];
  const swap = [/axstack-reviewer-peer-neon`? in `?mixed`? or `?axstack-reviewer-primary`? in single-provider/,
    'axstack-reviewer-primary in mixed or axstack-reviewer-peer-neon in single-provider'];
  checkRule(peer, (text) => requires(text, ...concepts),
  'Peer mode requires exactly two reviewers: axstack-reviewer-peer-neon in mixed or axstack-reviewer-primary in single-provider presets, plus axstack-reviewer-peer.',
  [[/axstack-reviewer-peer-neon/, 'axstack-reviewer-secondary'], [/exactly two/i, 'exactly one'], swap], concepts);
});

test('review modes: resumed mixed snapshots lacking the Neon seat keep the recorded primary seat', () => {
  const raw = read('skills/axstack-review/SKILL.md');
  const peer = raw.slice(raw.indexOf('- **Peer:**'), raw.indexOf('- **Authored:**')).replace(/\s+/g, ' ');
  const concepts = [/routing snapshot/i, /axstack-reviewer-peer-neon`? in `?mixed/,
    /axstack-reviewer-primary`? in single-provider presets or `?mixed`? snapshots (?:lacking|without|omitting|missing) it/i];
  checkRule(peer, (text) => requires(text, ...concepts),
    'Use the routing snapshot: axstack-reviewer-peer-neon in mixed, or axstack-reviewer-primary in single-provider presets or mixed snapshots without it.',
    [[/(?:lacking|without|omitting|missing) it/i, 'containing it'], [/presets or `?mixed`? snapshots/i, 'presets, never mixed snapshots']], concepts);
});

test('review modes: corroborating teams use their own independence rules, not the Codex-plus-Claude floor', () => {
  const routing = read('skills/axstack/references/routing.md');
  const concepts = [/peer first-pass reviewers/i, /remain required/i, /configured independence/i,
    /(?:instead of|in place of|rather than) that floor/i];
  checkRule(routing, (text) => requires(text, ...concepts),
    'Peer first-pass reviewers and the other corroborating teams remain required under their configured independence rules in place of that floor.',
    [[/(?:instead of|in place of|rather than) that floor/i, 'in addition to that floor'], [/configured independence/i, 'Codex and Claude']], concepts);
  // The residual floor itself stays in force; keep its semicolon-linked hold with the minimum.
  expect(sentences(routing.replace(/;\s*(?=otherwise\b)/gi, ', ')).some((text) => requires(text, /every other mixed fan-out/i, /at least one Codex and one Claude/i,
    /otherwise hold/i))).toBe(true);
});

test('review modes: roster binds the peer pair to its preset', () => {
  const roster = read('skills/axstack/references/role-roster.md').replace(/\s+/g, ' ');
  const single = [/single-provider presets keep/i, /`?axstack-reviewer-primary`? and `?axstack-reviewer-peer(?!-neon)/];
  checkRule(roster, (text) => requires(text, ...single),
    'Single-provider presets keep axstack-reviewer-primary and axstack-reviewer-peer as the ordered peer pair.',
    [[/single-provider presets keep `?axstack-reviewer-primary/i, 'Single-provider presets keep axstack-reviewer-peer-neon']], single);
  const mixed = [/in `?mixed`?, the cross-family pair is `?axstack-reviewer-peer-neon/i];
  checkRule(roster, (text) => requires(text, ...mixed),
    'In mixed, the cross-family pair is axstack-reviewer-peer-neon followed by axstack-reviewer-peer.',
    [[/the cross-family pair is `?axstack-reviewer-peer-neon/i, 'the cross-family pair is axstack-reviewer-primary']], mixed);
  expect(roster).toMatch(/in `?mixed`?, the cross-family pair is `?axstack-reviewer-peer-neon[^.]*resumed run whose recorded snapshot (?:lacks|omits|is missing)[^.]*keeps its recorded pair without re-resolving/i);
});

test('review modes: mixed cross-family peer independence requires isolated sessions', () => {
  const raw = read('skills/axstack-review/SKILL.md');
  const peer = raw.slice(raw.indexOf('- **Peer:**'), raw.indexOf('- **Authored:**')).replace(/\s+/g, ' ');
  checkRule(peer, (text) => requires(text,
    /mixed/i, /cross-family/i, /Neon[- ]medium/i, /Opus[- ]medium/i, /independence/i,
    /separate sessions/i, /identical brief/i, /isolated first pass/i),
  'The mixed cross-family peer pair uses Neon-medium and Opus-medium, with independence requiring separate sessions, the identical brief and an isolated first pass.',
  [[/cross-family/i, 'same-family'], [/Neon[- ]medium/i, 'Sol high'],
    [/Opus[- ]medium/i, 'Opus high'], [/separate sessions/i, 'shared sessions'],
    [/identical brief/i, 'different briefs'], [/isolated first pass/i, 'shared first pass']],
  [/cross-family/i, /Neon[- ]medium/i, /Opus[- ]medium/i, /separate sessions/i,
    /identical brief/i, /isolated first pass/i]);
});

test('review modes: authored routing follows actual author provenance', () => {
  const review = compact('skills/axstack-review/SKILL.md');
  expect(read('skills/axstack-review/SKILL.md')).toMatch(/^description: When .*use axstack-review/m);
  expect(review).toMatch(/actual author provenance/i);
  expect(review).toMatch(/routing snapshot|recorded snapshot/i);
  expect(review).toMatch(/eligible reviewer[^.]*actual author|actual author[^.]*eligible reviewer/i);
  expect(review).toMatch(/orchestrator[^.]*not[^.]*author|not[^.]*orchestrator/i);
  expect(review).toMatch(/author session[^.]*never[^.]*review|no author session[^.]*review/i);
  expect(review).toMatch(/owner session[^.]*may not[^.]*review|no owner session[^.]*review/i);
});

test('review modes: authored routing enumerates only the accepted preset mappings', () => {
  const review = compact('skills/axstack-review/SKILL.md');
  const routing = compact('skills/axstack/references/routing.md');
  expect(review).toMatch(/any other author provenance[^.]*INCOMPLETE/i);
  expect(review).toMatch(/never[^.]*derive[^.]*reverse pairing[^.]*slot position/i);
  expect(review).not.toMatch(/matches the configured primary reviewer's model[^.]*reviewer-secondary/i);
  const routes = [
    ['mixed', 'codex/sol', 'axstack-reviewer-secondary', 'claude/opus', 'medium'],
    ['mixed', 'claude/opus', 'axstack-reviewer-primary', 'codex/sol', 'high'],
    ['codex-only', 'codex/sol', 'axstack-reviewer-secondary', 'codex/terra', 'high'],
    ['claude-only', 'claude/opus', 'axstack-reviewer-secondary', 'claude/sonnet', 'medium'],
  ];
  for (const path of ['skills/axstack-review/SKILL.md', 'skills/axstack/references/role-roster.md', 'skills/axstack-audit/SKILL.md']) {
    const source = read(path);
    for (const [preset, author, role, reviewer, effort] of routes) {
      const concepts = [preset, author, role, reviewer, effort]
        .map((term) => new RegExp(`(?<![\\w/-])${term}(?![\\w/-])`));
      const accepts = (text) => requires(text, ...concepts)
        && new RegExp(`${author}.*${role}.*${reviewer}.*${effort}`).test(text);
      const row = source.split('\n').filter(accepts).join('. ');
      checkRule(row, accepts,
        `For ${preset}, ${author} authors receive ${role} using ${reviewer} ${effort}.`,
        [[new RegExp(reviewer), 'unavailable/model'],
          [new RegExp(`${author}(.*?)${reviewer}`), `${reviewer}$1${author}`]], concepts);
    }
  }
  expect(review).toMatch(/recorded exact model ID[^.]*derive[^.]*class/i);
  expect(review).toMatch(/no class[^.]*INCOMPLETE/i);
  expect(routing).toMatch(/provenance is matched on provider\/model class/i);
});

test('review modes: authored review is one complete exact-revision review', () => {
  const review = compact('skills/axstack-review/SKILL.md');
  expect(review).toMatch(/authored[\s\S]*exactly one|authored[\s\S]*one independent/i);
  expect(review).toMatch(/authored[\s\S]*all six angles/i);
  expect(review).toMatch(/spec[^.]*ticket[^.]*intent[^.]*acceptance|acceptance[^.]*spec[^.]*ticket[^.]*intent/i);
  expect(review).toMatch(/exact[^.]*candidate[^.]*current base|exact SHA[^.]*current base/i);
  expect(review).toMatch(/Ticket criterion:[\s\S]*expired invite[\s\S]*410/i);
  expect(review).toMatch(/Observed:[\s\S]*200[\s\S]*session/i);
  expect(review).toMatch(/Consequence:[\s\S]*expired links/i);
});

test('review modes: provenance and availability gaps stop without fallback', () => {
  const review = compact('skills/axstack-review/SKILL.md');
  expect(review).toMatch(/unknown|mixed/i);
  expect(review).toMatch(/exact[^.]*gap[^.]*ask the user/i);
  expect(review).toMatch(/never assume[^.]*author|do not assume[^.]*author/i);
  expect(review).toMatch(/no[^.]*invent[^.]*pair|never[^.]*invent[^.]*pair/i);
  expect(review).toMatch(/unavailable[^.]*ask the user|ask the user[^.]*unavailable/i);
  expect(review).toContain('do not lower effort or choose any automatic fallback');
});

test('review modes: eligible high-stakes checkpoint is revalidated, not duplicated', () => {
  const contracts = compact('skills/axstack/references/contracts.md');
  const review = compact('skills/axstack-review/SKILL.md');
  expect(contracts).toMatch(/Opus high author[^.]*Sol high checkpoint/i);
  expect(contracts).toMatch(/satisfy[^.]*authored final review[^.]*revalid/i);
  expect(contracts).toMatch(/not[^.]*lower[^.]*effort|preserv[^.]*effort/i);
  expect(review).toMatch(/checkpoint[^.]*revalid/i);
  expect(review).toMatch(/no redundant|without[^.]*redundant/i);
});

test('review modes: preset boundaries and Sonnet explanation exception stay explicit', () => {
  const routing = compact('skills/axstack/references/routing.md');
  const review = compact('skills/axstack-review/SKILL.md');
  expect(routing).toMatch(/preset change[^.]*new runs only|new runs[^.]*preset change/i);
  expect(routing).toMatch(/active runs?[^.]*snapshot/i);
  expect(routing).toMatch(/Replacing a session needs an explicit user decision/i);
  expect(routing).toContain("holds that role with no substitution");
  expect(routing).toMatch(/provider[^.]*model[^.]*effort[^.]*no substitution/i);
  expect(review).toMatch(/single-provider[^.]*not[^.]*cross-provider/i);
  expect(review).toMatch(/claude-only explanation exception[^.]*session independence only/i);
  expect(review).toMatch(/never[^.]*same-model code review|does not permit[^.]*same-model code review/i);
});

test('review modes: status questions without a watch request route to observation-only', () => {
  const routing = compact('skills/axstack/references/routing.md');
  expect(routing).toMatch(/status question[^.]*own open PR or stack[^.]*"check now"[^.]*"what's left"[^.]*"are we done"[^.]*"is it approved"[^.]*axstack-watch[^.]*observation-only/i);
  expect(routing).toMatch(/observation-only[^.]*only[^.]*explicit observe-only[^.]*status questions without a watch request[^.]*peers. PRs/i);
});

test('review modes: new runs discover one preset and snapshot all role states', () => {
  const routing = compact('skills/axstack/references/routing.md');
  expect(routing).toMatch(/skills\/axstack\/roles\.json/i);
  expect(routing).toMatch(/read the `preset`/i);
  expect(routing).toMatch(/actually loaded[^.]*skills root|skills root[^.]*actually loaded/i);
  expect(routing).toMatch(/explicit user selection[^.]*run record|run record[^.]*explicit user selection/i);
  expect(routing).toMatch(/missing or contradictory[^.]*setup gap[^.]*hold|setup gap[^.]*missing or contradictory[^.]*hold/i);
  expect(routing).toMatch(/all role IDs/i);
  expect(routing).toMatch(/absent or unconfigured[^.]*recorded explicitly|recorded explicitly[^.]*absent or unconfigured/i);
  expect(routing).toMatch(/Such a role[^.]*holds only its work/i);
  expect(routing).toMatch(/later installed or changed roles[^.]*explicit user decision[^.]*snapshot/i);
});

test('review modes: watch repairs and completeness use the selected mode', () => {
  const watch = compact('skills/axstack-watch/SKILL.md');
  const repair = compact('skills/axstack-watch/references/repair-publication.md');
  const lifecycle = compact('skills/axstack/references/lifecycle.md');
  expect(watch).toMatch(/actual author/i);
  expect(watch).toMatch(/never assume[^.]*author|do not assume[^.]*author/i);
  expect(repair).toMatch(/authored[^.]*review rule/i);
  expect(repair).toMatch(/current authored[^.]*receipt|authored[^.]*current receipt/i);
  expect(lifecycle).toMatch(/first peer review[^.]*two configured roles[^.]*same brief[^.]*isolated/i);
  expect(lifecycle).toMatch(/authored[^.]*one eligible role[^.]*author provenance/i);
});

test('review modes: neutral reviewer IDs carry each ordered preset pair', () => {
  const pairs = {
    mixed: [['axstack-reviewer-peer-neon', 'antigravity', 'gemini-4-neon', 'medium'],
      ['axstack-reviewer-peer', 'claude', 'opus', 'medium']],
    'codex-only': [['axstack-reviewer-primary', 'codex', 'sol', 'high'], ['axstack-reviewer-peer', 'codex', 'luna', 'xhigh']],
    'claude-only': [['axstack-reviewer-primary', 'claude', 'opus', 'medium'], ['axstack-reviewer-peer', 'claude', 'sonnet', 'medium']],
  };
  for (const [preset, pair] of Object.entries(pairs)) {
    const profiles = JSON.parse(read(`profiles/presets/${preset}.json`)).roles;
    const byId = Object.fromEntries(profiles.map((profile) => [profile.id, profile]));
    for (const [id, provider, model, effort] of pair) {
      expect(byId[id], `${preset}: ${id}`).toBeDefined();
      const { provider: actualProvider, modelClass, model: pin, thinkingOptionId } = byId[id];
      expect([actualProvider, modelClass ?? pin, thinkingOptionId], `${preset}: ${id}`).toEqual([provider, model, effort]);
      expect(byId[id].notes).toMatch(/peer/i);
    }
  }
});

test('review modes: automation verdicts bind the reviewed commit and carry the marker', () => {
  const review = compact('skills/axstack-review/SKILL.md');
  const raw = read('skills/axstack-review/SKILL.md');
  expect(raw).toMatch(/^## Authorized submission \(peer review\)/m);
  expect(review).toMatch(/Submit a consolidated peer review only within explicit user authority and only for a complete `APPROVE` or `REQUEST_CHANGES` verdict/);
  expect(raw).toMatch(/^## Automation exception$/m);
  expect(review).toMatch(/same complete-review and exact-commit requirements/i);
  expect(review).toMatch(/immediately before `gh pr review`[^.]*re-read self's reviews/i);
  expect(review).toMatch(/re-check authorship and allowlist/i);
  expect(review).toContain('<!-- axstack-automation verdict head=<sha> -->');
  expect(review).toMatch(/`INCOMPLETE`[^.]*unknown GitHub state submits nothing/i);
  expect(review).toMatch(/serious-risk escalation[^.]*holds submission[^.]*durable decision location/i);
  expect(review).toMatch(/`APPROVE` requires no validated blocker/i);
  expect(review).toMatch(/`REQUEST_CHANGES` requires at least one evidenced validated blocker/i);
  expect(review).toMatch(/never submits a `COMMENT` review/i);
});

test('review modes: reviewer brief ends with the required escalation field', () => {
  const raw = read('skills/axstack-review/SKILL.md');
  expect(raw).toContain('Escalate to user: yes | no — <criterion> — <reason>');
  const brief = raw.slice(raw.indexOf('## Template: candidate review brief'), raw.indexOf('## Template: review receipt'));
  expect(brief).toContain('Escalate to user: yes | no — <criterion> — <reason>');
  const provenance = brief.split('\n').find((line) => line.includes('Actual author:')) ?? '';
  const contributorFields = [/every|all/i, /package/i, /integration/i, /repair/i,
    /contributor/i, /provider\/model|provider and model/i, /T3 launch receipt/i, /session/i];
  checkRule(provenance, (text) => requires(text, /Actual author:/, ...contributorFields),
    'Actual author: <all package, integration and repair contributors: provider and model, T3 launch receipt and session>.',
    [[/every|all/i, 'selected'], [/T3 launch receipt/i, 'unverified attribution']], contributorFields);
  expect(brief).toMatch(/Claude-Session[^.]*attribution[^.]*not provenance/i);
  const receipt = raw.slice(raw.indexOf('## Template: review receipt'), raw.indexOf('## Prompt-only urgent escalation'));
  expect(receipt).toMatch(/Escalate to user: <yes \| no> — <criterion> — <reason>/);
  expect(compact('skills/axstack-review/SKILL.md')).toMatch(/security concern[^.]*permanent on-chain state change[^.]*architectural change in approach/i);
  expect(compact('skills/axstack-review/SKILL.md')).toMatch(/Health is not a reviewer criterion/i);
});

test('review modes: peer and owner fixtures match the selected preset', () => {
  const problems = [];
  for (const file of ['scenarios', 'owned-scenarios', 'review-modes-scenarios', 'routing-scenarios']) {
    for (const scenario of JSON.parse(read(`tests/workflows/${file}.json`)).cases) {
      if (scenario.input.preset === 'mixed' && scenario.input.owner) {
        const roles = JSON.parse(read('profiles/presets/mixed.json')).roles;
        const owner = roles.find(({ id }) => id === 'axstack-owner');
        const [provider, model, effort] = scenario.input.owner.split(/[\/ ]/);
        expect([provider, deriveModelClass(model), effort], `${file}/${scenario.id}: owner`)
          .toEqual([owner.provider, owner.modelClass, owner.thinkingOptionId]);
        if (scenario.input.actualWriter === 'same owner session' && owner.modelClass === 'sonnet') {
          // Mixed has no authored route for Sonnet, so an owner-written candidate holds.
          expect(scenario.expected.recordedAuthor).toContain(scenario.input.owner);
          expect(scenario.expected.status).toBe('INCOMPLETE');
          expect(scenario.expected.reviewers).toBeUndefined();
        } else if (scenario.input.actualWriter === 'same owner session') {
          expect(scenario.expected.recordedAuthor).toContain(scenario.input.owner);
          const reviewer = roles.find(({ id }) => id === 'axstack-reviewer-secondary');
          const actual = scenario.expected.reviewers.map((route) => {
            const [id, provider, model, effort] = route.split(/[:/\s]+/);
            return [id, provider, deriveModelClass(model), effort];
          });
          expect(actual).toEqual([
            [reviewer.id, reviewer.provider, reviewer.modelClass, reviewer.thinkingOptionId],
          ]);
        }
      }
      const input = JSON.stringify(scenario.input);
      const peer = scenario.input.mode === 'peer'
        || (!scenario.input.mode && /\bpeer (?:PR|review)\b/i.test(input));
      if (!peer) continue;
      const preset = scenario.input.preset ?? 'mixed';
      const roles = JSON.parse(read(`profiles/presets/${preset}.json`)).roles;
      const text = JSON.stringify(scenario);
      const context = `${file}/${scenario.id}`;
      const firstSeat = preset === 'mixed' ? 'peer-neon' : 'primary';
      for (const [, seat] of text.matchAll(/(?:axstack-)?reviewer-(primary|peer-neon|peer|secondary)\b/gi)) {
        if (![firstSeat, 'peer'].includes(seat.toLowerCase())) problems.push(`${context}: invalid ${preset} peer seat ${seat}`);
      }
      for (const [, seat, provider, model, effort] of text.matchAll(
        /(?:axstack-)?reviewer-(primary|peer-neon|peer)(?:[=:]|\s+runs)\s*(codex|claude|antigravity)\/([a-z0-9.-]+)(?:\s+(high|medium|xhigh|low))?/gi,
      )) {
        const role = roles.find(({ id }) => id === `axstack-reviewer-${seat.toLowerCase()}`);
        const sameModel = role?.modelClass ? deriveModelClass(model) === role.modelClass : model === role?.model;
        if (!role || provider !== role.provider || !sameModel
          || (effort && effort !== role.thinkingOptionId)) {
          problems.push(`${context}: ${seat} route contradicts ${preset}`);
        }
      }
    }
  }
  expect(problems).toEqual([]);
});
