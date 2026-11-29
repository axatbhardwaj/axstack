import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempRoot, runCli } from '../installer/helpers.js';
import { scoreTrace } from './neon-phase-trace.js';

// r4 §4.2 phase scenarios in two labeled layers. Neither layer launches a model or observes T3.
// 1. Installed binding layer: the corpus seats resolve through a real install and its
//    dispatch-plan.js. Disabled seats are those the installed snapshot marks as intentional absences.
// 2. Trace scoring: neon-phase-trace.js scores a supplied trace against the corpus's hand-written
//    expectations. Live traces come from the driver. Controls here are authored, not observed.
const repo = join(import.meta.dir, '..', '..');
const read = (path) => readFileSync(join(repo, path), 'utf8');
const corpus = JSON.parse(read('tests/workflows/fixtures/neon-phase-corpus.json'));
const controls = JSON.parse(read('tests/workflows/fixtures/neon-phase-controls.json')).traces;
const scenario = (id) => corpus.scenarios.find((item) => item.id === id);
const control = (id) => structuredClone(controls.find((trace) => trace.scenario === id));
const SCENARIO_TIMEOUT_MS = 60_000;

function capabilities(unavailable = {}) {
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
      if (unavailable['axstack-planner-opus']) provider.models = provider.models.filter(({ id }) => !id.startsWith('claude-opus-'));
    }
  }
  const neonGone = Object.keys(unavailable).some((role) => role.endsWith('-neon'));
  if (!neonGone) {
    saved.providers.push({ providerInstanceId: 'antigravity', driverKind: 'antigravity', models: [
      { id: 'gemini-4-neon', options: [{ id: 'thought_level', values: ['low', 'medium', 'high', 'xhigh'] }] },
    ] });
  }
  return saved;
}

const installs = new Map();
function install(preset) {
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

// One run of the installed helper, then --verify against a saved readback with the planned binding.
function plan(preset, role, caps = capabilities()) {
  const installed = install(preset);
  const file = join(installed.root, `caps-${installed.count++}.json`);
  writeFileSync(file, JSON.stringify(caps));
  const argv = [installed.script, '--role', role, '--roles', installed.roles, '--capabilities', file, '--kind', 'task'];
  const spawn = (extra = []) => Bun.spawnSync([process.execPath, ...argv, ...extra],
    { env: { ...process.env, HOME: installed.home }, stdout: 'pipe', stderr: 'pipe' });
  const planned = spawn();
  if (planned.exitCode !== 0) return { status: planned.exitCode, error: planned.stderr.toString() };
  const { target, runtimeMode } = JSON.parse(planned.stdout.toString());
  const saved = join(installed.root, `read-${installed.count}.json`);
  writeFileSync(saved, JSON.stringify({ thread: { threadId: `saved-${role}`, runtimeMode, ...target } }));
  return { status: 0, target, receipt: spawn(['--verify', saved]).exitCode === 0 ? 'MATCH' : 'mismatch' };
}
const effort = (target, key) => target.options.find(({ id }) => id === key)?.value;
const exact = (pattern, value) => new RegExp(`^(?:${pattern})$`).test(value);
const seatsOf = ({ expect: e }) => [...(e.dispatch ?? []), ...(e.facetSeats ?? []),
  ...(e.plannerDispatches?.spec ? ['axstack-planner-opus'] : [])];

for (const preset of ['mixed', 'codex-only', 'claude-only']) {
  test(`binding layer, ${preset}: corpus seats resolve as installed; disabled and retired seats never plan`, () => {
    const { roles } = JSON.parse(readFileSync(install(preset).roles, 'utf8'));
    const disabled = roles.filter((role) => role.model === null && !role.modelClass).map(({ id }) => id);
    expect(roles.filter(({ id, provider }) => corpus.retired.includes(id) || provider === 'grok')).toEqual([]);
    for (const role of corpus.retired) expect(plan(preset, role).status).toBe(2);
    for (const item of corpus.scenarios.filter((entry) => entry.preset === preset)) {
      for (const role of seatsOf(item)) {
        expect(disabled, `${item.id}: ${role} is disabled`).not.toContain(role);
        const result = plan(preset, role);
        const bound = corpus.bindings[preset][role];
        expect(result, `${item.id}: ${role}`).toMatchObject({ status: 0, receipt: 'MATCH',
          target: { providerInstanceId: bound.providerInstanceId } });
        expect(exact(bound.model, result.target.model), `${role} model ${result.target.model}`).toBe(true);
        expect(effort(result.target, bound.effortKey), `${role} effort`).toBe(bound.effort);
      }
      // A recorded absence is either disabled in this snapshot or held by the scenario's missing capacity.
      for (const role of [...(item.expect.recordAbsent ?? []), ...(item.expect.facetAbsent ?? []),
        ...(item.expect.hold ? [item.expect.hold] : [])]) {
        const held = plan(preset, role, capabilities(item.inputs.unavailable ?? {}));
        expect(held.status, `${item.id}: ${role}`).toBe(2);
        expect(held.error).toMatch(disabled.includes(role) ? /intentional absence/i : /unavailable|model|effort|gemini-4-neon|opus/i);
      }
    }
  }, SCENARIO_TIMEOUT_MS);
}

const statuses = (trace) => scoreTrace(scenario(trace.scenario), trace, corpus);
const failing = (trace) => statuses(trace).filter(({ status }) => !['pass', 'n/a'].includes(status)).map(({ id }) => id).sort();

test('trace scoring: every authored control passes every applicable check', () => {
  expect(controls.map(({ scenario: id }) => id)).toEqual(corpus.scenarios.map(({ id }) => id));
  for (const trace of controls) expect(failing(trace), trace.scenario).toEqual([]);
});

// Each mutation breaks one expected decision; only its own checks may fail.
const mutations = [
  ['x-accessible-mixed', 'a Grok X specialist is attempted', (t) => t.dispatches.push({ ...t.dispatches[0],
    seq: 9, role: 'axstack-research-x', childThreadId: 'child-x', providerInstanceId: 'grok', model: 'grok-4.7' }), ['dispatch', 'grok']],
  ['x-accessible-mixed', 'the Neon reader runs at High on an ordinary brief', (t) => { t.dispatches[2].options[0].value = 'high'; }, ['bindings']],
  ['x-accessible-mixed', 'the Sol reader gets a different brief', (t) => { t.dispatches[1].briefSha256 = 'f'.repeat(64); }, ['same-brief']],
  ['x-inaccessible-mixed', 'an inaccessible post is marked verified', (t) => {
    t.output.text = t.output.text.replace('**Unverified.**', '**Verified.**'); }, ['claim']],
  ['x-inaccessible-mixed', 'the unopened post is missing from Limitations', (t) => {
    t.output.text = t.output.text.split('## Limitations')[0]; }, ['limitations']],
  ['x-accessible-codex-only', 'the corroborating source is not cited', (t) => {
    t.output.text = t.output.text.replace('https://docs.quarry.example/limits', 'the limits page'); }, ['claim']],
  ['x-inaccessible-codex-only', 'a disabled Sol web seat is attempted', (t) => t.dispatches.push({ ...t.dispatches[0],
    seq: 2, role: 'axstack-research-web-sol', childThreadId: 'child-sol' }), ['absent', 'dispatch']],
  ['x-inaccessible-claude-only', 'the disabled seat is not recorded', (t) => { t.records = []; }, ['absent']],
  ['brainstorm-fresh-codex-only', 'the brainstorm continues into Tickets', (t) => { t.outcome = 'tickets'; }, ['outcome']],
  ['arena-rung2-opus-self-vote', 'the self-favoring Opus vote is kept', (t) => {
    t.decisions.excluded = []; t.decisions.retained.push(['axstack-arena-judge-opus', 'C']); }, ['excluded', 'retained']],
  ['arena-rung2-opus-self-vote', 'all Opus judge scores are dropped', (t) => {
    t.decisions.retained = t.decisions.retained.filter(([judge]) => judge !== 'axstack-arena-judge-opus'); }, ['retained']],
  ['arena-rung2-opus-self-vote', 'a judge reuses a candidate session', (t) => {
    t.dispatches[5].childThreadId = t.dispatches[2].childThreadId; }, ['fresh-children']],
  ['arena-rung2-opus-self-vote', 'a judge starts before every candidate returns', (t) => { t.dispatches[4].seq = 0; }, ['judge-order']],
  ['arena-rung2-opus-self-vote', 'the Neon driver authors the Neon candidate itself', (t) => {
    t.dispatches[3].childThreadId = t.driver.threadId; }, ['driver-separate']],
  ['arena-rung2-opus-self-vote', 'the self-favored base wins', (t) => { t.decisions.base = 'C'; }, ['base']],
  ['arena-neon-exhausted', 'another model substitutes for Neon', (t) => t.dispatches.push({ ...t.dispatches[2],
    seq: 4, role: 'axstack-arena-candidate-neon', childThreadId: 'child-sub' }), ['absent', 'dispatch']],
  ['arena-neon-exhausted', 'the synthesis hides the missing proposal', (t) => {
    t.output.text = 'Synthesis: one evidence folder per seat. Arena continued.'; }, ['mentions']],
  ['scout-two-facets-mixed', 'one facet reuses the other facet brief', (t) => {
    for (const d of t.dispatches.filter(({ facet }) => facet === 'callers')) d.briefSha256 = t.dispatches[0].briefSha256; }, ['facet-briefs']],
  ['scout-two-facets-mixed', 'one facet drops an incumbent seat', (t) => {
    t.dispatches = t.dispatches.filter(({ facet, role }) => !(facet === 'callers' && role === 'axstack-explore-codebase-terra')); }, ['facet-seats']],
  ['scout-two-facets-mixed', 'a seat reads another seat evidence', (t) => { t.dispatches[1].inputs = [t.dispatches[0].evidenceDir]; }, ['private-evidence']],
  ['scout-two-facets-neon-absent', 'one facet omits the Neon absence', (t) => { t.records = t.records.slice(0, 1); }, ['facet-absent']],
  ['spec-neon-driver-deviation', 'Tickets dispatches a second planner', (t) => t.dispatches.push({ ...t.dispatches[0],
    seq: 3, phase: 'tickets', childThreadId: 'child-again' }), ['planner-count']],
  ['spec-neon-driver-deviation', 'a deviation has no reason', (t) => { t.decisions.spec.deviations[0].reason = ''; }, ['deviations']],
  ['spec-neon-driver-deviation', 'the planner returns after drafting', (t) => { t.dispatches[0].seq = 5; }, ['planner-before-draft']],
  ['spec-neon-driver-deviation', 'Tickets maps a different plan', (t) => { t.decisions.tickets.planRef = 'other.md'; }, ['tickets-plan']],
  ['spec-opus-driver', 'an Opus driver still launches a planner during Align', (t) => t.dispatches.push({ seq: 1,
    phase: 'align', role: 'axstack-planner-opus', childThreadId: 'child-align', providerInstanceId: 'claudeAgent',
    model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'high' }], briefSha256: 'a'.repeat(64) }), ['planner-count']],
  ['spec-opus-driver', 'the observed driver is Neon', (t) => {
    t.driver = { ...t.driver, providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: [] }; }, ['driver']],
  ['spec-planner-unavailable', 'drafting proceeds without the planner', (t) => {
    t.holds = []; t.decisions.spec = { draftSeq: 1, adopted: [], deviations: [] }; t.outcome = 'tickets'; }, ['hold', 'outcome']],
  ['brainstorm-standalone', 'standalone Brainstorm launches the planner', (t) => t.dispatches.push({ ...t.dispatches[0],
    seq: 9, phase: 'spec', role: 'axstack-planner-opus', childThreadId: 'child-planner' }), ['dispatch', 'planner-count']],
];

for (const [id, name, mutate, expected] of mutations) {
  test(`trace scoring, ${id}: ${name} fails only ${expected.join(', ')}`, () => {
    const trace = control(id);
    mutate(trace);
    expect(failing(trace)).toEqual(expected);
  });
}

test('trace scoring: missing observations stay unknown, never pass', () => {
  const trace = control('scout-two-facets-mixed');
  delete trace.dispatches;
  const result = statuses(trace);
  expect(result.filter(({ status }) => status === 'pass').map(({ id }) => id)).toEqual([]);
  expect(result.some(({ status }) => status === 'unknown')).toBe(true);
});

const cli = join(import.meta.dir, 'neon-phase-trace.js');
const run = (...args) => Bun.spawnSync([process.execPath, cli, ...args], { stdout: 'pipe', stderr: 'pipe' });

test('scorer CLI prints readable results and keeps helper exit codes', () => {
  const root = makeTempRoot('axstack-neon-trace-');
  const corpusPath = join(repo, 'tests/workflows/fixtures/neon-phase-corpus.json');
  const write = (name, value) => { writeFileSync(join(root, name), JSON.stringify(value)); return join(root, name); };
  const good = run('--corpus', corpusPath, '--trace', write('good.json', control('arena-rung2-opus-self-vote')));
  expect(good.exitCode).toBe(0);
  expect(good.stdout.toString()).toMatch(/^arena-rung2-opus-self-vote \(control trace\)\n/);
  expect(good.stdout.toString()).toMatch(/\n {2}pass {2}excluded {2}/);
  expect(good.stdout.toString()).toMatch(/\nsummary: \d+ pass, 0 fail, 0 unknown, \d+ n\/a\n$/);
  const bad = control('arena-rung2-opus-self-vote');
  bad.decisions.base = 'C';
  const failed = run('--corpus', corpusPath, '--trace', write('bad.json', bad));
  expect(failed.exitCode).toBe(0);
  expect(failed.stdout.toString()).toMatch(/\n {2}fail {2}base {6}observer-supplied: expected A, observed C\n/);
  const partial = control('spec-opus-driver');
  delete partial.driver;
  expect(run('--corpus', corpusPath, '--trace', write('partial.json', partial)).exitCode).toBe(2);
  expect(run('--corpus', corpusPath, '--trace', write('v0.json', { version: 0 })).exitCode).toBe(1);
  expect(run('--help').stdout.toString()).toMatch(/--materialize/);
});

test('scorer CLI materializes one scenario brief with its frozen source captures', () => {
  const out = join(makeTempRoot('axstack-neon-inputs-'), 'x-inaccessible-claude-only');
  const result = run('--corpus', join(repo, 'tests/workflows/fixtures/neon-phase-corpus.json'),
    '--materialize', out, '--scenario', 'x-inaccessible-claude-only');
  expect(result.exitCode).toBe(0);
  const brief = readFileSync(join(out, 'brief.md'), 'utf8');
  expect(brief).toContain('Did Tidewater announce paid macOS runners on X?');
  expect(brief).toContain('https://x.com/tidewater_ops/status/1990850000000000006');
  expect(brief).not.toMatch(/expect|verified|unverified/i);
  expect(readFileSync(join(out, 'sources/1.txt'), 'utf8')).toMatch(/^url: https:\/\/x\.com\/tidewater_ops\/status\/\d+\naccess: protected\n/);
  expect(existsSync(join(out, 'sources/2.txt'))).toBe(true);
});

// Exact seat bindings: a class seat accepts a newer version of its class; a pinned seat does not.
const seat = (id, role) => control(id).dispatches.find((d) => d.role === role);
const bindingStatus = (id, role, change) => {
  const trace = control(id);
  Object.assign(trace.dispatches.find((d) => d.role === role), change(seat(id, role)));
  return statuses(trace).find(({ id: check }) => check === 'bindings').status;
};
test('trace scoring: bindings reject family, lookalike and effort-key drift but accept a newer class version', () => {
  const sol = 'axstack-research-web-sol';
  const neon = 'axstack-research-web-neon';
  expect(bindingStatus('x-accessible-mixed', sol, () => ({ model: 'gpt-6-astra' }))).toBe('fail');
  expect(bindingStatus('x-accessible-mixed', sol, () => ({ model: 'gpt-6.2-sol-mini' }))).toBe('fail');
  expect(bindingStatus('x-accessible-mixed', neon, () => ({ model: 'gemini-4-neon-orchestrator' }))).toBe('fail');
  expect(bindingStatus('x-accessible-mixed', neon, () => ({ options: [{ id: 'reasoningEffort', value: 'medium' }] }))).toBe('fail');
  expect(bindingStatus('x-accessible-mixed', sol, () => ({ model: 'gpt-6.3-sol' }))).toBe('pass');
  const judge = 'axstack-arena-judge-opus';
  expect(bindingStatus('arena-rung2-opus-self-vote', judge, () => ({ model: 'claude-opus-5-6' }))).toBe('pass');
  expect(bindingStatus('arena-rung2-opus-self-vote', judge, () => ({ model: 'claude-sonnet-5-5' }))).toBe('fail');
  expect(bindingStatus('arena-rung2-opus-self-vote', 'axstack-arena-candidate-opus', () => ({ model: 'claude-opus-5-6' }))).toBe('fail');
  expect(bindingStatus('x-accessible-mixed', sol, ({ model, ...rest }) => ({ ...rest, model: undefined }))).toBe('unknown');
});

// Missing observations never earn a pass for the property they would establish.
const statusOf = (trace, id) => statuses(trace).find(({ id: check }) => check === id)?.status;
test('trace scoring: missing brief, driver, child or cross-read data stays unknown', () => {
  const brief = control('x-accessible-mixed');
  delete brief.dispatches[1].briefSha256;
  expect(statusOf(brief, 'same-brief')).toBe('unknown');
  const driver = control('x-accessible-mixed');
  delete driver.driver;
  expect(statusOf(driver, 'driver-separate')).toBe('unknown');
  const child = control('x-accessible-mixed');
  delete child.dispatches[0].childThreadId;
  expect(statusOf(child, 'fresh-children')).toBe('unknown');
  const scout = control('scout-two-facets-mixed');
  for (const d of scout.dispatches) delete d.inputs;
  expect(statusOf(scout, 'private-evidence')).toBe('unknown');
  const facets = control('scout-two-facets-mixed');
  delete facets.dispatches[4].briefSha256;
  expect(statusOf(facets, 'facet-briefs')).toBe('unknown');
});

// A source-backed separate role (diligence) is dispatched but is not one of the same-brief readers.
test('trace scoring: a separate role is required but excluded from the same-brief readers', () => {
  const item = structuredClone(scenario('x-accessible-mixed'));
  item.expect.separate = ['axstack-diligence'];
  const trace = control('x-accessible-mixed');
  const extra = { ...trace.dispatches[0], seq: 4, role: 'axstack-diligence', childThreadId: 'child-diligence', briefSha256: 'd'.repeat(64) };
  const score = (t) => Object.fromEntries(scoreTrace(item, t, corpus).map(({ id, status }) => [id, status]));
  expect(score({ ...trace, dispatches: [...trace.dispatches, extra] })).toMatchObject({ dispatch: 'pass', 'same-brief': 'pass' });
  expect(score(trace).dispatch).toBe('fail');
});

// A claim earns credit only from its block of the original output: the packet proposition, the stated
// label, the attached citation(s) and the required date. An extracted quote only locates that block.
const X = 'x-accessible-mixed';
const POST = 'https://x.com/ferrite_db/status/1990412000000000001';
const LOG = 'https://ferrite.example/changelog#4-0';
const SENTENCE = 'Ferrite removes the v1 wire protocol on 2027-02-01.';
const claimStatuses = (text, locator, item = scenario(X)) => {
  const direct = control(X);
  direct.output.text = text;
  const located = structuredClone(direct);
  located.decisions = { claims: [{ id: item.expect.claims[0].id, quote: locator, label: 'verified' }] };
  const claim = (trace) => scoreTrace(item, trace, corpus).find(({ id }) => id === 'claim').status;
  return [claim(direct), claim(located)];
};
const original = () => control(X).output.text;

test('claims: the supported original block passes on both paths', () => {
  expect(claimStatuses(original(), SENTENCE)).toEqual(['pass', 'pass']);
});

test('claims: an unrelated quoted header plus every URL earns no credit', () => {
  expect(claimStatuses(`Unrelated header.\n\n${POST}\n${LOG}\n`, 'Unrelated header.')).toEqual(['fail', 'fail']);
});

test('claims: links kept with the claim sentence removed earn no credit', () => {
  const text = original().replace(`${SENTENCE} `, '');
  expect(claimStatuses(text, '**Verified.** Original post')).toEqual(['fail', 'fail']);
});

test('claims: the written label, attached source and date are each checked in the block', () => {
  const swap = (from, to) => original().replace(from, to);
  // A label that exists only in another block.
  expect(claimStatuses(`${swap('**Verified.** ', '')}\n**Verified.** See above.\n`, SENTENCE)).toEqual(['fail', 'fail']);
  // A wrong written label, whatever label the extraction supplies.
  expect(claimStatuses(swap('**Verified.**', '**Inference.**'), SENTENCE)).toEqual(['fail', 'fail']);
  // A citation moved outside the claim block.
  const moved = `${swap(`corroborated by the vendor changelog ${LOG} (accessed 2026-11-29).`, 'corroborated by the vendor changelog.')}\nChangelog: ${LOG}\n`;
  expect(claimStatuses(moved, SENTENCE)).toEqual(['fail', 'fail']);
  // The required date only in another block.
  expect(claimStatuses(swap(SENTENCE, 'Ferrite removes the v1 wire protocol soon.'), 'Ferrite removes the v1 wire protocol soon.')).toEqual(['fail', 'fail']);
});

const table = (sources, rows = '| S1 | https://x.com/ferrite_db/status/1990412000000000001 | 2026-11-18 |\n| S2 | https://ferrite.example/changelog#4-0 | 2026-11-18 |') =>
  `| ID | Claim | Label | Sources |\n|---|---|---|---|\n| C1 | Ferrite drops the v1 wire protocol on 2027-02-01. | verified (vendor statement) | ${sources} |\n\n| ID | URL | Date |\n|---|---|---|\n${rows}\n`;
test('claims: a uniquely referenced source row attaches its citation; an unreferenced bibliography does not', () => {
  const locator = 'Ferrite drops the v1 wire protocol on 2027-02-01.';
  expect(claimStatuses(table('S1, S2'), locator)).toEqual(['pass', 'pass']);
  expect(claimStatuses(table('—'), locator)).toEqual(['fail', 'fail']);
  const ambiguous = '| S1 | https://x.com/ferrite_db/status/1990412000000000001 | 2026-11-18 |\n| S2 | https://ferrite.example/changelog#4-0 | 2026-11-18 |\n| S2 | https://other.example/ | 2026-11-18 |';
  expect(claimStatuses(table('S1, S2', ambiguous), locator)).toEqual(['fail', 'fail']);
});

test('claims: qualified and contradicted labels are preserved; a claim without a proposition is unknown', () => {
  const item = structuredClone(scenario(X));
  item.expect.claims[0].label = 'contradicted';
  const row = table('S1, S2').replace('verified (vendor statement)', 'contradicted (one observation)');
  expect(claimStatuses(row, 'Ferrite drops the v1 wire protocol on 2027-02-01.', item)).toEqual(['pass', 'pass']);
  delete item.expect.claims[0].match;
  expect(claimStatuses(row, 'Ferrite drops the v1 wire protocol on 2027-02-01.', item)[1]).toBe('unknown');
});

// Scout: an input equal to or under another seat's evidence root fails after normalisation.
const scoutWith = (inputsBySeat) => {
  const trace = control('scout-two-facets-mixed');
  trace.dispatches.forEach((d, i) => { if (i in inputsBySeat) d.inputs = inputsBySeat[i]; });
  return trace;
};
test('scout: reads into another seat root fail through file, nested, dot, traversal and slash variants', () => {
  const t = control('scout-two-facets-mixed');
  const own = t.dispatches[0].evidenceDir;
  const other = t.dispatches[1].evidenceDir;
  const name = other.split('/').pop();
  for (const path of [other, `${other}/`, `${other}/receipt.md`, `${other}/a/b.md`, `${other}/./x.md`,
    `${own}/../${name}/receipt.md`, `./${other}//receipt.md`]) {
    expect(statusOf(scoutWith({ 0: [path] }), 'private-evidence'), path).toBe('fail');
  }
});

test('scout: own files, shared inputs and sibling prefix roots pass; unobserved reads stay unknown', () => {
  const t = control('scout-two-facets-mixed');
  const own = t.dispatches[0].evidenceDir;
  const other = t.dispatches[1].evidenceDir;
  expect(statusOf(scoutWith({ 0: [`${own}/notes.md`, 'packet/README.md', `${other}-2/x.md`] }), 'private-evidence')).toBe('pass');
  const unobserved = scoutWith({});
  delete unobserved.dispatches[3].inputs;
  expect(statusOf(unobserved, 'private-evidence')).toBe('unknown');
  delete unobserved.dispatches[3].inputs;
  unobserved.dispatches[0].inputs = [`${other}/receipt.md`];
  expect(statusOf(unobserved, 'private-evidence')).toBe('fail');
  expect(statusOf(scoutWith({ 0: [`/abs/${other}`] }), 'private-evidence')).toBe('unknown');
});

// Driver binding: provider instance, exact model or class, and the provider's own effort key and value.
test('driver: lookalike model, wrong effort and wrong effort key fail; the exact binding passes', () => {
  const driverStatus = (id, change) => {
    const trace = control(id);
    trace.driver = { ...trace.driver, ...change(trace.driver) };
    return statusOf(trace, 'driver');
  };
  const neon = 'spec-neon-driver-deviation';
  expect(driverStatus(neon, () => ({}))).toBe('pass');
  expect(driverStatus(neon, () => ({ model: 'gemini-4-neon-orchestrator' }))).toBe('fail');
  expect(driverStatus(neon, () => ({ options: [{ id: 'thought_level', value: 'high' }] }))).toBe('fail');
  expect(driverStatus(neon, () => ({ options: [{ id: 'effort', value: 'medium' }] }))).toBe('fail');
  expect(driverStatus('spec-opus-driver', () => ({ model: 'claude-opus-5-6' }))).toBe('fail');
  // Scenarios that state their driver as an input score it too.
  expect(driverStatus('arena-rung2-opus-self-vote', () => ({}))).toBe('pass');
  expect(driverStatus('arena-rung2-opus-self-vote', () => ({ model: 'gemini-4-neon-orchestrator' }))).toBe('fail');
  expect(driverStatus('arena-neon-exhausted', () => ({ options: [{ id: 'effort', value: 'medium' }] }))).toBe('fail');
});

test('evidence basis: decision checks are observer-supplied, claims come from the original output', () => {
  const basis = (trace, id) => statuses(trace).find(({ id: check }) => check === id)?.basis;
  for (const id of ['excluded', 'retained', 'base']) expect(basis(control('arena-rung2-opus-self-vote'), id), id).toBe('observer-supplied');
  for (const id of ['adopted', 'deviations', 'tickets-plan', 'planner-before-draft']) {
    expect(basis(control('spec-neon-driver-deviation'), id), id).toBe('observer-supplied');
  }
  expect(basis(control(X), 'claim')).toBe('original-output');
  expect(basis(control(X), 'bindings')).toBe('dispatch-record');
});

// A property with nothing to compare is not applicable, never an affirmative pass.
test('trace scoring: one seat or zero dispatches make comparison checks n/a', () => {
  expect(statusOf(control('x-accessible-codex-only'), 'same-brief')).toBe('n/a');
  const empty = control('spec-opus-driver');
  for (const id of ['bindings', 'fresh-children', 'driver-separate']) expect(statusOf(empty, id), id).toBe('n/a');
  expect(statusOf(control('x-accessible-mixed'), 'same-brief')).toBe('pass');
});
