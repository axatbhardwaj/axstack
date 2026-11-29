import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempRoot, runCli } from '../installer/helpers.js';

// r4 §4.2 bounded acceptance scenarios. Each seat comes from the shipped phase prose,
// resolves through the installed preset and the installed dispatch-plan.js, and its
// receipt is checked with dispatch-plan --verify. Native reads are saved fixtures.
// Deterministic scope: seats, bindings, plan/hold counts and receipt matches only.
// Candidate content, scores, synthesis and Spec drafts stay judgment-owned.
const repo = join(import.meta.dir, '..', '..');
const read = (path) => readFileSync(join(repo, path), 'utf8');
const ids = (text) => [...new Set([...text.matchAll(/`(axstack-[a-z0-9-]+)`/g)].map(([, id]) => id))];
// Sections are found by heading keywords, tolerant of renumbering and case; a missing heading fails loudly.
function section(path, start, end) {
  const text = read(path);
  const from = text.search(start);
  expect(from, `${path}: ${start}`).toBeGreaterThan(-1);
  const rest = text.slice(from + 1);
  const to = rest.search(end);
  return text.slice(from, to < 0 ? undefined : from + 1 + to);
}
const step = (word) => new RegExp(`^\\s*\\d+\\. \\*\\*${word}`, 'im');
const arena = 'skills/axstack-brainstorm/references/arena.md';
const fanOut = () => ids(section(arena, step('Fan[- ]?out'), /Before scoring/i));
const judges = () => ids(section(arena, step('Cross[- ]judge'), step('Pick')));
const webReaders = () => ids(section('skills/axstack-research/SKILL.md', step('Fan[- ]?out'), step('Gather')))
  .filter((id) => /^axstack-research-web(?:-|$)/.test(id));
const scoutSeats = (preset) => section('skills/axstack-scout/SKILL.md', /^## 2\./m, /^## 3\./m)
  .split(/\n(?=- )/).filter((bullet) => new RegExp(`^- in \`?${preset}\`?,`, 'i').test(bullet)).flatMap(ids);
const planner = () => ids(section('skills/axstack-spec/SKILL.md', step('Draft'), /\*\*\d+a\./))
  .filter((id) => id.startsWith('axstack-planner-'));
const retired = ['axstack-arena-candidate-grok', 'axstack-research-x'];

function capabilities({ opus = true, neon = true } = {}) {
  const saved = JSON.parse(read('tests/workflows/fixtures/t3-capabilities.json'));
  const efforts = (id, values) => ({ id, options: values.map((value) => ({ id: value })) });
  for (const provider of saved.providers) {
    if (provider.providerInstanceId === 'codex') {
      provider.models.push({ id: 'gpt-6.2-sol', options: [efforts('reasoningEffort', ['low', 'medium', 'high', 'xhigh'])] },
        { id: 'gpt-6-luna', options: [efforts('reasoningEffort', ['high', 'xhigh'])] });
    }
    if (provider.providerInstanceId === 'claudeAgent') {
      provider.models.push({ id: 'claude-fable-5-2', options: [efforts('effort', ['medium', 'high', 'xhigh'])] },
        { id: 'claude-haiku-5-5', options: [efforts('effort', ['low', 'medium', 'high'])] });
      if (!opus) provider.models = provider.models.filter(({ id }) => !id.startsWith('claude-opus-'));
    }
  }
  if (neon) {
    saved.providers.push({ providerInstanceId: 'antigravity', driverKind: 'antigravity', models: [
      { id: 'gemini-4-neon', options: [{ id: 'thought_level', values: ['low', 'medium', 'high', 'xhigh'] }] },
    ] });
  }
  return saved;
}

const installs = new Map();
function install(preset) {
  // Test temp roots are removed after each test, so reinstall when one is gone.
  if (existsSync(installs.get(preset)?.roles ?? '')) return installs.get(preset);
  const root = makeTempRoot(`axstack-neon-scenario-${preset}-`);
  const home = join(root, 'home');
  mkdirSync(home);
  const skills = join(home, '.agents/skills');
  runCli(join(repo, 'bin/axstack.js'), ['install', '--preset', preset, '--bundle', repo,
    '--skills-dir', skills, '--no-claude-settings', '--yes'], { env: { HOME: home } });
  const installed = { root, home, roles: join(skills, 'axstack/roles.json'),
    script: join(skills, 'axstack/scripts/dispatch-plan.js'), count: 0 };
  installs.set(preset, installed);
  return installed;
}

// One run of the installed helper; a plan is followed by its saved native readback.
function dispatch(preset, id, caps = capabilities(), readback = (target) => target) {
  const installed = install(preset);
  const file = join(installed.root, `caps-${installed.count++}.json`);
  writeFileSync(file, JSON.stringify(caps));
  const argv = [installed.script, '--role', id, '--roles', installed.roles, '--capabilities', file, '--kind', 'task'];
  const spawn = (extra = []) => Bun.spawnSync([process.execPath, ...argv, ...extra],
    { env: { ...process.env, HOME: installed.home }, stdout: 'pipe', stderr: 'pipe' });
  const planned = spawn();
  if (planned.exitCode !== 0) return { id, status: planned.exitCode, error: planned.stderr.toString() };
  const plan = JSON.parse(planned.stdout.toString());
  const nativeRead = join(installed.root, `read-${installed.count}.json`);
  writeFileSync(nativeRead, JSON.stringify({ thread: { threadId: `child-${id}`,
    runtimeMode: plan.runtimeMode, ...readback(plan.target) } }));
  const verified = spawn(['--verify', nativeRead]);
  return { id, status: 0, target: plan.target,
    receipt: verified.exitCode === 0 && /\nMATCH\n?$/.test(verified.stdout.toString()) ? 'MATCH' : 'mismatch' };
}
const tally = (results) => ({ plans: results.filter(({ status }) => status === 0).length,
  holds: results.filter(({ status }) => status === 2).length,
  receipts: results.filter(({ receipt }) => receipt === 'MATCH').length,
  grok: results.filter(({ target }) => target?.providerInstanceId === 'grok').length });
// Each scenario installs presets and spawns the installed helper many times; slow runners exceed 5s.
const SCENARIO_TIMEOUT_MS = 60_000;
const record = (name, value) => console.log(`scenario ${name} ${JSON.stringify(value)}`);

test('rung 2: Opus proposes and judges; only its own-model judging is excluded', () => {
  const candidates = fanOut();
  const panel = judges();
  expect(candidates).toEqual(expect.arrayContaining(['axstack-arena-candidate-opus', 'axstack-arena-candidate-neon']));
  const results = [...candidates, ...panel].map((id) => dispatch('mixed', id));
  const counts = tally(results);
  expect(counts).toEqual({ plans: candidates.length + panel.length, holds: 0, receipts: candidates.length + panel.length, grok: 0 });
  // The driver's private provenance map joins each anonymized label to its observed binding.
  const model = Object.fromEntries(results.map(({ id, target }) => [id, target.model]));
  const labels = Object.fromEntries(candidates.map((id, index) => [String.fromCharCode(65 + index), id]));
  const opusLabel = Object.keys(labels).find((label) => labels[label] === 'axstack-arena-candidate-opus');
  const roundTwo = panel.filter((id) => id !== 'axstack-escalation-fable');
  const ownModel = roundTwo.filter((judge) => model[judge] === model[labels[opusLabel]]);
  expect(ownModel).toEqual(['axstack-arena-judge-opus']);
  // A self-favoring Opus verdict for the Opus label leaves Astra and round-1 Fable as its assessment.
  const assessing = panel.filter((judge) => !ownModel.includes(judge));
  expect(assessing).toEqual(['axstack-escalation-fable', 'axstack-arena-judge-astra']);
  expect(new Set(assessing.map((judge) => model[judge])).has(model[labels[opusLabel]])).toBe(false);
  // The Opus judge still scores the other labels, whose bindings it does not share.
  expect(Object.values(labels).filter((id) => model[id] === model['axstack-arena-judge-opus'])).toEqual(['axstack-arena-candidate-opus']);
  // A receipt with the Opus judge at the wrong effort is rejected.
  const drift = dispatch('mixed', 'axstack-arena-judge-opus', capabilities(),
    (target) => ({ ...target, options: [{ id: 'effort', value: 'high' }] }));
  expect(drift.receipt).toBe('mismatch');
  record('rung2', { ...counts, ownModel, assessing, labels });
}, SCENARIO_TIMEOUT_MS);

test('brainstorm absences: an unavailable Opus holds, an exhausted Neon is absent', () => {
  const withoutOpus = fanOut().map((id) => dispatch('mixed', id, capabilities({ opus: false })));
  expect(withoutOpus.filter(({ status }) => status === 2).map(({ id }) => id)).toEqual(['axstack-arena-candidate-opus']);
  const withoutNeon = fanOut().map((id) => dispatch('mixed', id, capabilities({ neon: false })));
  const held = withoutNeon.filter(({ status }) => status === 2).map(({ id }) => id);
  expect(held).toEqual(['axstack-arena-candidate-neon']);
  // The remaining required candidates still span Codex and Claude, so the arena continues.
  const providers = new Set(withoutNeon.filter(({ status }) => status === 0).map(({ target }) => target.providerInstanceId));
  expect([...providers].sort()).toEqual(['claudeAgent', 'codex']);
  record('brainstorm-absence', { opusUnavailable: tally(withoutOpus), neonUnavailable: tally(withoutNeon) });
}, SCENARIO_TIMEOUT_MS);

for (const preset of ['mixed', 'codex-only', 'claude-only']) {
  test(`${preset}: a fresh brainstorm and an X question make zero Grok attempts`, () => {
    const { roles } = JSON.parse(readFileSync(install(preset).roles, 'utf8'));
    expect(roles.filter(({ id, provider }) => retired.includes(id) || provider === 'grok')).toEqual([]);
    for (const id of retired) expect(dispatch(preset, id).status).toBe(2);
    const brainstorm = fanOut().filter((id) => roles.some((role) => role.id === id)).map((id) => dispatch(preset, id));
    const web = webReaders().filter((id) => roles.some((role) => role.id === id)).map((id) => dispatch(preset, id));
    // Accessible and inaccessible X posts take the same web readers; no specialist seat exists.
    const counts = { brainstorm: tally(brainstorm), web: tally(web) };
    const expected = { mixed: [4, 3], 'codex-only': [1, 1], 'claude-only': [1, 1] }[preset];
    expect([counts.brainstorm.plans, counts.web.plans]).toEqual(expected);
    expect(counts.brainstorm.grok + counts.web.grok).toBe(0);
    expect(counts.web.receipts).toBe(counts.web.plans);
    record(`x-${preset}`, counts);
  }, SCENARIO_TIMEOUT_MS);
}

test('mixed research: Neon reader is Medium, -high for a hard brief, absent without Neon', () => {
  const ordinary = dispatch('mixed', 'axstack-research-web-neon');
  const hard = dispatch('mixed', 'axstack-research-web-neon-high');
  expect(ordinary.target.options).toEqual([{ id: 'thought_level', value: 'medium' }]);
  expect(hard.target.options).toEqual([{ id: 'thought_level', value: 'high' }]);
  const without = webReaders().map((id) => dispatch('mixed', id, capabilities({ neon: false })));
  expect(tally(without)).toMatchObject({ plans: 2, holds: 1, grok: 0 });
  record('research-neon', { ordinary: ordinary.target.options, hard: hard.target.options, withoutNeon: tally(without) });
}, SCENARIO_TIMEOUT_MS);

for (const [preset, incumbents] of [['mixed', 2], ['codex-only', 2], ['claude-only', 1]]) {
  test(`${preset}: two Scout facets each keep their incumbent seats`, () => {
    const seats = scoutSeats(preset);
    const facets = ['definitions', 'callers'].map((facet) => ({ facet, results: seats.map((id) => dispatch(preset, id)) }));
    for (const { results } of facets) {
      expect(results.filter(({ id, status }) => status === 0 && !id.endsWith('-neon'))).toHaveLength(incumbents);
      expect(tally(results).receipts).toBe(tally(results).plans);
    }
    const all = facets.flatMap(({ results }) => results);
    expect(tally(all).plans).toBe(2 * (incumbents + (preset === 'mixed' ? 1 : 0)));
    if (preset === 'mixed') {
      const exhausted = facets.map(() => seats.map((id) => dispatch(preset, id, capabilities({ neon: false }))));
      for (const results of exhausted) expect(tally(results)).toMatchObject({ plans: incumbents, holds: 1 });
      record('scout-mixed-neon-absent', tally(exhausted.flat()));
    }
    record(`scout-${preset}`, tally(all));
  }, SCENARIO_TIMEOUT_MS);
}

test('Spec entry: Neon driver gets one Opus planner; Opus driver, Brainstorm and Tickets add none', () => {
  const [seat] = planner();
  expect(planner()).toEqual(['axstack-planner-opus']);
  const neonDriven = dispatch('mixed', seat);
  expect(neonDriven).toMatchObject({ status: 0, receipt: 'MATCH',
    target: { model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'high' }] } });
  // An Opus driver already runs the planner's model, so it refines without a planner turn.
  const opusDriver = dispatch('mixed', 'axstack-arena-candidate-opus').target.model;
  expect(neonDriven.target.model).toBe(opusDriver);
  // Planner absence holds drafting; no other seat substitutes.
  const absent = dispatch('mixed', seat, capabilities({ opus: false }));
  expect(absent.status).toBe(2);
  expect(absent.error).toMatch(/opus|unavailable|model/i);
  for (const preset of ['codex-only', 'claude-only']) expect(dispatch(preset, seat).status).toBe(2);
  // Standalone Brainstorm and Tickets name no planner seat to dispatch.
  const standalone = ids(read('skills/axstack-brainstorm/SKILL.md') + read(arena));
  const tickets = ids(read('skills/axstack-tickets/SKILL.md'));
  expect(standalone.filter((id) => id.startsWith('axstack-planner-'))).toEqual([]);
  expect(tickets.filter((id) => id.startsWith('axstack-planner-'))).toEqual([]);
  record('spec-entry', { neonDriver: { planner: 1, receipt: neonDriven.receipt }, opusDriver: { planner: 0 },
    plannerAbsent: absent.status, standalonePlanner: 0, ticketsPlanner: 0 });
}, SCENARIO_TIMEOUT_MS);
