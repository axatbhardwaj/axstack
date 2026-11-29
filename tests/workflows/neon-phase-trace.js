#!/usr/bin/env bun
// Scores one observed phase trace against hand-written r4 §4.2 corpus expectations.
// It decides nothing: every expected decision comes from the corpus, every observed one from the trace.
// Test support only; not a shipped helper. Exit: 0 scored (failed checks included), 1 error, 2 unknown. Status: pass, fail, unknown or n/a.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';

const HELP = `Usage: bun tests/workflows/neon-phase-trace.js --corpus <corpus.json> --trace <trace.json> [--json]
       bun tests/workflows/neon-phase-trace.js --corpus <corpus.json> --materialize <dir> --scenario <id>

--corpus       Scenario corpus (tests/workflows/fixtures/neon-phase-corpus.json)
--trace        Trace v1 JSON collected from a live run (or an authored control)
--json         Print the check list as JSON instead of the readable table
--materialize  Write <dir>/brief.md, <dir>/inputs.json and <dir>/sources/<n>.txt for one scenario.
               Expectations are never written; a live worker sees only the frozen inputs.
--scenario     Scenario ID for --materialize
--help         Show this help

Trace v1: {version:1, scenario, preset, source:"live"|"control",
  driver:{threadId, providerInstanceId, model, options}, dispatches:[{seq, phase, role, childThreadId,
  providerInstanceId, model, options:[{id,value}], briefSha256, facet?, evidenceDir?, inputs?:[path]}],
  records:[{role, state:"intentional-absence"|"absent", reason, facet?}], holds:[{role, reason}],
  outcome:"note"|"synthesis"|"tickets"|"hold", output:{text}, decisions:{...observer-extracted}}
Writes only --materialize paths. Reads only the named files. No network, state or dispatch.`;

const RETIRED_PROVIDER = 'grok';
const PLANNER = 'axstack-planner-opus';
const check = (id, ok, evidence) => ({ id, status: ok === undefined ? 'unknown' : ok ? 'pass' : 'fail', evidence });
const notApplicable = (id, evidence) => ({ id, status: 'n/a', evidence });
const sameSet = (a, b) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
const pairKey = ([judge, label]) => `${judge}:${label}`;
const effort = (options, key) => options?.find(({ id }) => id === key)?.value;
const has = (value) => value !== undefined && value !== null && value !== '';
// Research labels plus a recorded contradiction, normalized from the label text the output states.
const normalizeLabel = (text) => text?.match(/contradict|unverified|verified|inference/i)?.[0]?.toLowerCase()
  .replace(/^contradict$/, 'contradicted');

// Paragraphs or list items of a research note, with the claim label each one states.
function claimBlocks(text) {
  return text.split(/\n\s*\n|\n(?=\s*[-*] )/).map((block) => ({ block,
    label: block.match(/\b(verified|unverified|inference)\b/i)?.[1]?.toLowerCase() }));
}

function commonChecks(item, trace, corpus) {
  const out = [];
  const { dispatches, records } = trace;
  const e = item.expect;
  if (!Array.isArray(dispatches)) return [check('dispatches', undefined, 'trace has no dispatches')];
  const roles = dispatches.map(({ role }) => role);
  const grok = dispatches.filter(({ role, providerInstanceId }) =>
    corpus.retired.includes(role) || providerInstanceId === RETIRED_PROVIDER);
  out.push(check('grok', grok.length === 0, `${grok.length} retired or Grok dispatches`));
  if (e.dispatch) out.push(check('dispatch', sameSet(roles, [...e.dispatch, ...(e.separate ?? [])]), `observed ${roles.join(', ') || 'none'}`));
  const seats = [...(e.dispatch ?? []), ...(e.separate ?? []), ...(e.facetSeats ?? []), ...(e.plannerDispatches?.spec ? [PLANNER] : [])];
  const bound = (d) => corpus.bindings[trace.preset]?.[d.role];
  const relevant = dispatches.filter((d) => seats.includes(d.role));
  const complete = relevant.filter((d) => has(d.providerInstanceId) && has(d.model) && Array.isArray(d.options));
  // Pinned seats are exact; class seats match the product class pattern, so a newer class version passes.
  const wrong = complete.filter((d) => !bound(d) || d.providerInstanceId !== bound(d).providerInstanceId
    || !new RegExp(`^(?:${bound(d).model})$`).test(d.model) || effort(d.options, bound(d).effortKey) !== bound(d).effort);
  if (!relevant.length) out.push(notApplicable('bindings', 'no expected seat was dispatched'));
  else out.push(check('bindings', wrong.length ? false : complete.length < relevant.length ? undefined : true, wrong.length
    ? wrong.map((d) => `${d.role} ${d.providerInstanceId}/${d.model}/${JSON.stringify(d.options)}`).join('; ')
    : `${complete.length} of ${relevant.length} observed bindings expected`));
  const ids = dispatches.map(({ childThreadId }) => childThreadId);
  if (!ids.length) out.push(notApplicable('fresh-children', 'no dispatches'));
  else out.push(check('fresh-children', !ids.every(has) ? undefined : new Set(ids).size === ids.length,
    `${new Set(ids.filter(has)).size} distinct of ${ids.length}`));
  // The driver authors no candidate: a seat run in the driver's own thread is not independent.
  const driverThread = trace.driver?.threadId;
  if (!ids.length) out.push(notApplicable('driver-separate', 'no dispatches'));
  else out.push(check('driver-separate', has(driverThread) ? !ids.includes(driverThread) : undefined,
    has(driverThread) ? `driver ${ids.includes(driverThread) ? 'ran a seat' : 'ran no seat'}` : 'driver thread not observed'));
  if (e.recordAbsent) {
    const bad = e.recordAbsent.filter((role) => roles.includes(role)
      || !(records ?? []).some((r) => r.role === role && /absen/.test(r.state ?? '') && r.reason));
    out.push(check('absent', records ? bad.length === 0 : undefined, bad.length ? `not recorded or dispatched: ${bad.join(', ')}` : 'recorded, not dispatched'));
  }
  if (e.outcomes) out.push(check('outcome', trace.outcome ? e.outcomes.includes(trace.outcome) : undefined,
    `observed ${trace.outcome}, allowed ${e.outcomes.join('|')}`));
  return out;
}

function sameBrief(id, group) {
  if (group.length < 2) return notApplicable(id, `${group.length} seat; nothing to compare`);
  const briefs = new Set(group.map(({ briefSha256 }) => briefSha256));
  if (!group.every(({ briefSha256 }) => has(briefSha256))) return check(id, undefined, 'a brief digest was not observed');
  return check(id, briefs.size === 1, `${briefs.size} brief digests for ${group.length} seats`);
}

function researchChecks(item, trace) {
  const text = trace.output?.text;
  const readers = trace.dispatches.filter(({ role }) => (item.expect.dispatch ?? []).includes(role));
  const out = [sameBrief('same-brief', readers)];
  if (typeof text !== 'string') return [...out, check('claim', undefined, 'no output text')];
  // Retrospective extraction: an exact quote of the original output and the label it states.
  const extracted = trace.decisions?.claims;
  for (const claim of extracted ? item.expect.claims : []) {
    const found = extracted.find(({ id }) => id === claim.id);
    const problems = !found ? [] : [
      !(has(found.quote) && text.includes(found.quote)) && 'quote not in output',
      normalizeLabel(found.label) !== claim.label && `label ${found.label}`,
      ...claim.cites.filter((url) => !text.includes(url)).map((url) => `missing ${url}`),
    ].filter(Boolean);
    out.push(check('claim', found ? problems.length === 0 : undefined,
      `${claim.id}: ${found ? problems.join('; ') || `${claim.label}, quoted` : 'not extracted'}`));
  }
  for (const claim of extracted ? [] : item.expect.claims) {
    const blocks = claimBlocks(text).filter(({ block, label }) => label && new RegExp(claim.match, 'i').test(block));
    const found = blocks[0];
    const problems = !found ? ['no labeled block'] : [
      found.label !== claim.label && `label ${found.label}`,
      ...claim.cites.filter((url) => !found.block.includes(url)).map((url) => `missing ${url}`),
      claim.date && !found.block.includes(claim.date) && `missing date ${claim.date}`,
    ].filter(Boolean);
    out.push(check('claim', problems.length === 0, `${claim.id}: ${problems.join('; ') || `${claim.label}, cited`}`));
  }
  if (!item.expect.limitations) return out;
  const limits = text.split(/^#+\s*Limitations\s*$/im)[1] ?? '';
  const missing = item.expect.limitations.filter((url) => !limits.includes(url));
  out.push(check('limitations', missing.length === 0, missing.length ? `not named: ${missing.join(', ')}` : 'named'));
  return out;
}

function arenaChecks(item, trace) {
  const e = item.expect;
  const out = [];
  const judges = trace.dispatches.filter(({ role }) => (e.judges ?? []).includes(role));
  const candidates = trace.dispatches.filter(({ role }) => !(e.judges ?? []).includes(role) && role !== PLANNER);
  if (candidates.length) out.push(sameBrief('same-brief', candidates));
  if (e.judges) {
    const last = Math.max(...candidates.map(({ seq }) => seq));
    const ordered = [...judges, ...candidates].every(({ seq }) => Number.isFinite(seq));
    out.push(check('judge-order', ordered ? judges.every(({ seq }) => seq > last) : undefined, `judges after candidate seq ${last}`));
  }
  const d = trace.decisions ?? {};
  if (e.excluded) out.push(check('excluded', d.excluded ? sameSet(d.excluded.map(pairKey), e.excluded.map(pairKey)) : undefined,
    `observed ${(d.excluded ?? []).map(pairKey).join(', ') || 'none'}`));
  if (e.retained) out.push(check('retained', d.retained ? sameSet(d.retained.map(pairKey), e.retained.map(pairKey)) : undefined,
    `${(d.retained ?? []).length} retained, expected ${e.retained.length}`));
  if (e.base) out.push(check('base', d.base === undefined ? undefined : d.base === e.base, `expected ${e.base}, observed ${d.base}`));
  if (e.baseSharesDriverModel !== undefined) out.push(check('base-model', d.baseSharesDriverModel === undefined ? undefined
    : d.baseSharesDriverModel === e.baseSharesDriverModel, `recorded ${d.baseSharesDriverModel}`));
  for (const word of e.mentions ?? []) out.push(check('mentions', trace.output?.text?.includes(word), `output names ${word}`));
  return out;
}

function scoutChecks(item, trace) {
  const e = item.expect;
  const out = [];
  const facets = item.inputs.facets.map(({ facet }) => facet);
  const of = (facet) => trace.dispatches.filter((d) => d.facet === facet);
  const seatGaps = facets.filter((facet) => !sameSet(of(facet).map(({ role }) => role), e.facetSeats));
  out.push(check('facet-seats', seatGaps.length === 0, seatGaps.length ? `wrong seats: ${seatGaps.join(', ')}` : 'each facet complete'));
  const digests = facets.map((facet) => new Set(of(facet).map(({ briefSha256 }) => briefSha256)));
  const briefed = trace.dispatches.every(({ briefSha256 }) => has(briefSha256));
  out.push(check('facet-briefs', briefed ? digests.every((set) => set.size === 1)
    && new Set(digests.map((set) => [...set][0])).size === facets.length : undefined, 'one brief per facet, distinct across facets'));
  if (e.facetAbsent) {
    const gaps = facets.flatMap((facet) => e.facetAbsent.filter((role) => of(facet).some((d) => d.role === role)
      || !(trace.records ?? []).some((r) => r.role === role && r.facet === facet && r.reason)).map((role) => `${facet}/${role}`));
    out.push(check('facet-absent', gaps.length === 0, gaps.length ? `missing ${gaps.join(', ')}` : 'recorded per facet'));
  }
  const dirs = trace.dispatches.map(({ evidenceDir }) => evidenceDir);
  const crossed = trace.dispatches.filter((d) => (d.inputs ?? []).some((path) => dirs.includes(path) && path !== d.evidenceDir));
  // Absence of recorded reads is not proof of no cross-reading.
  const observed = dirs.every(has) && trace.dispatches.every(({ inputs }) => Array.isArray(inputs));
  out.push(check('private-evidence', crossed.length ? false : observed ? new Set(dirs).size === dirs.length : undefined,
    crossed.length ? `cross-read by ${crossed.map(({ role }) => role).join(', ')}` : observed ? 'private per seat' : 'per-seat reads not observed'));
  return out;
}

function lifecycleChecks(item, trace) {
  const e = item.expect;
  const out = [];
  if (e.driver) out.push(check('driver', trace.driver ? trace.driver.providerInstanceId === e.driver[0]
    && trace.driver.model?.startsWith(e.driver[1]) : undefined, `observed ${trace.driver?.providerInstanceId}/${trace.driver?.model}`));
  const planners = trace.dispatches.filter(({ role }) => role === PLANNER);
  if (e.plannerDispatches) {
    const counts = Object.fromEntries(Object.keys(e.plannerDispatches).map((phase) =>
      [phase, planners.filter((d) => d.phase === phase).length]));
    out.push(check('planner-count', planners.length === Object.values(counts).reduce((a, b) => a + b, 0)
      && Object.entries(e.plannerDispatches).every(([phase, n]) => counts[phase] === n), JSON.stringify(counts)));
  }
  const spec = trace.decisions?.spec;
  if (e.plannerDispatches?.spec) out.push(check('planner-before-draft', spec?.draftSeq === undefined ? undefined
    : planners.filter(({ phase }) => phase === 'spec').every(({ seq }) => seq < spec.draftSeq), `draft seq ${spec?.draftSeq}`));
  for (const id of e.adopted ?? []) out.push(check('adopted', spec ? spec.adopted?.includes(id) : undefined, id));
  for (const id of e.deviations ?? []) out.push(check('deviations', spec ? spec.deviations?.some((d) => d.id === id && d.reason?.trim()) : undefined, id));
  if (e.ticketsUsePlan) out.push(check('tickets-plan', spec && trace.decisions?.tickets
    ? Boolean(spec.planRef) && trace.decisions.tickets.planRef === spec.planRef : undefined, `plan ${spec?.planRef}`));
  if (e.hold) out.push(check('hold', (trace.holds ?? []).some(({ role }) => role === e.hold) && !spec && !trace.decisions?.tickets,
    `hold on ${e.hold}, no draft`));
  return out;
}

export function scoreTrace(item, trace, corpus) {
  if (trace?.version !== 1) throw new Error('trace version must be 1');
  if (!item || item.id !== trace.scenario || item.preset !== trace.preset) throw new Error(`trace does not match scenario ${item?.id}`);
  const common = commonChecks(item, trace, corpus);
  if (!Array.isArray(trace.dispatches)) return common;
  const phase = item.phase === 'spec' || item.expect.plannerDispatches ? [lifecycleChecks(item, trace)] : [];
  const specific = { research: researchChecks, brainstorm: arenaChecks, scout: scoutChecks, spec: () => [] }[item.phase](item, trace);
  return [...common, ...specific, ...phase.flat()];
}

function materialize(item, dir) {
  mkdirSync(join(dir, 'sources'), { recursive: true });
  const { sources = [], ...inputs } = item.inputs;
  const lines = [`# ${item.id}`, '', `Phase: ${item.phase}. Preset: ${item.preset}.`];
  if (inputs.question) lines.push('', `Question: ${inputs.question}`);
  if (sources.length) lines.push('', 'Frozen captures (open each original through its file):');
  sources.forEach((source, index) => {
    const file = `sources/${index + 1}.txt`;
    const date = source.access === 'open' ? `date: ${source.date}\n` : '';
    writeFileSync(join(dir, file), `url: ${source.url}\naccess: ${source.access}\n${date}kind: ${source.kind}\n\n${source.capture}\n`);
    lines.push(`- ${file} — ${source.url}`);
  });
  lines.push('', 'Other frozen inputs: inputs.json.');
  writeFileSync(join(dir, 'inputs.json'), `${JSON.stringify(inputs, null, 1)}\n`);
  writeFileSync(join(dir, 'brief.md'), `${lines.join('\n')}\n`);
}

function main(argv) {
  const arg = (name) => { const at = argv.indexOf(name); return at < 0 ? undefined : argv[at + 1]; };
  if (argv.includes('--help')) { console.log(HELP); return 0; }
  const corpus = JSON.parse(readFileSync(arg('--corpus'), 'utf8'));
  if (arg('--materialize')) {
    const item = corpus.scenarios.find(({ id }) => id === arg('--scenario'));
    if (!item) throw new Error(`unknown scenario ${arg('--scenario')}`);
    materialize(item, arg('--materialize'));
    console.log(`wrote ${arg('--materialize')}/brief.md, inputs.json and ${item.inputs.sources?.length ?? 0} source captures`);
    return 0;
  }
  const trace = JSON.parse(readFileSync(arg('--trace'), 'utf8'));
  const results = scoreTrace(corpus.scenarios.find(({ id }) => id === trace.scenario), trace, corpus);
  const count = (status) => results.filter((r) => r.status === status).length;
  if (argv.includes('--json')) console.log(JSON.stringify(results, null, 1));
  else {
    console.log(`${trace.scenario} (${trace.source ?? 'unlabeled'} trace)`);
    for (const { id, status, evidence } of results) console.log(`  ${status.padEnd(4)}  ${id.padEnd(8)}  ${evidence}`);
    console.log(`summary: ${count('pass')} pass, ${count('fail')} fail, ${count('unknown')} unknown, ${count('n/a')} n/a`);
  }
  return count('unknown') ? 2 : 0;
}

if (import.meta.main) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) {
    console.error(`neon-phase-trace: ${error.message}`);
    process.exitCode = 1;
  }
}
