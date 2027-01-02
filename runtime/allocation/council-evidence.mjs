// Adapted from Axstack 12.0.0, skills/axstack/scripts/council-evidence.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Offline checks for a frozen Council packet and completed Council or Arena evidence.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.mjs';
import { LABS } from './quota-pace.mjs';
import { COUNCIL_PHASES, councilPhase, JUDGES, MODEL_IDS } from './quota-pick.mjs';

export const EVIDENCE_FORMAT = 'axstack-council-evidence/1';
const TWO_SEAT_PACKET_FORMAT = 'axstack-council-packet/1';
export const seatRules = 'Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.';
const LABELS = Object.freeze(['A', 'B', 'C']);
const HEX = /^[0-9a-f]{64}$/;
const T3_RUN = /^run:thread:(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+:ordinal:[1-9][0-9]*$/;
const vendors = '(Claude|GPT|ChatGPT|Gemini|Codex|OpenAI|Anthropic|Google)';
export const attributionNames = [
  ...vendors.slice(1, -1).split('|'), 'Opus', 'Sonnet', 'Haiku', 'Fable', 'Astra',
  'Neon', 'Sol', 'Luna', 'Terra', 'Hydrogen', 'Helium', 'Antigravity',
];
const attributionName = `(?:${attributionNames.join('|')})(?![a-z])`;
// Keep a credit within one sentence or line, because the next one may mention an unrelated model.
const separator = String.raw`(?:[^\w.!?\r\n\u2028\u2029]|_)`;
const filler = String.raw`(?:(?:[a-z]+|v?\d+(?:\.\d+)*)${separator}+){0,3}`;
// Metadata lines, self-identification and signatures reveal a seat even after names are removed.
const LEAKS = [
  /^[-*># \t]*(model|provider|lab|author|seat)\**\s*[:=]/im,
  /^\s*#*\s*proposal [ABC] by\s+/im,
  /run:thread:/i,
  /t3-thread:\/\//i,
  new RegExp(String.raw`\b(as|I am|I'm)\s+(an?\s+)?${vendors}\b`, 'i'),
  new RegExp(String.raw`\bCo-Authored-By(?:[ \t]*:|[ \t]+${attributionName})`, 'i'),
  new RegExp(String.raw`\bGenerated${separator}+(by|with|using)\b${separator}*${filler}${attributionName}`, 'i'),
];

// Anchor decorated bylines to the line start, because prose can discuss a labeled option.
const ARENA_LEAKS = [
  ...LEAKS,
  /^(?:[-+*>#_]|[^\S\r\n])*(?:\d{1,9}[.)][ \t]+[*_]*)?(?:proposal|challenge)[ \t]+[ABC][*_]*[ \t]+by\s+/im,
];

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const text = (value) => typeof value === 'string' && value.trim() !== '';
// A run reference is one whitespace-free token, so that spacing never makes a reused run look fresh.
const token = (value) => typeof value === 'string' && !/[\s\p{Cc}\p{Cf}]/u.test(value) && value.length > 0;
// Exactly the expected labels once each, so that arrays or joined text never pass as labels.
const permutation = (values, labels = LABELS) => Array.isArray(values) && values.length === labels.length
  && labels.every(label => values.includes(label));

// Seat models for the phase, so that a wrong lab or model cannot pass as a proposal or judge.
function expectedSeats(key) {
  const { effort, seats } = COUNCIL_PHASES[key];
  return { proposal: { effort, models: seats }, judge: { effort: 'high', models: JUDGES } };
}

function checkSeats(kind, seats, expected, errors) {
  const noun = kind === 'judge' ? 'judgments' : `${kind}s`;
  if (!Array.isArray(seats) || seats.length !== 3) {
    errors.push(`expected 3 ${noun}, got ${Array.isArray(seats) ? seats.length : 'none'}`);
    return [];
  }
  const labs = new Set();
  for (const seat of seats) {
    const lab = seat?.lab;
    if (!LABS.includes(lab)) { errors.push(`invalid ${kind} lab ${lab}`); continue; }
    if (labs.has(lab)) errors.push(`duplicate ${kind} lab ${lab}`);
    labs.add(lab);
    const want = MODEL_IDS[expected.models[lab]];
    // Fable may yield to Opus high only with a disclosed fallback.
    const fallback = want === MODEL_IDS.fable && seat.model === MODEL_IDS.opus;
    const legacy = kind === 'proposal' && want === MODEL_IDS.helium && seat.model === MODEL_IDS.hydrogen;
    if (seat.model !== want && !fallback && !legacy) errors.push(`${kind} ${lab} must use ${want}, got ${seat.model}`);
    if (fallback && !(seat.fallback?.from === want && text(seat.fallback?.reason))) {
      errors.push(`${kind} ${lab} uses Opus without a disclosed Fable fallback`);
    }
    if (seat.effort !== expected.effort) errors.push(`${kind} ${lab} effort must be ${expected.effort}`);
    if (!token(seat.run)) errors.push(`${kind} ${lab} run reference is missing or has whitespace`);
  }
  return seats;
}

function checkDigest(e, field, errors) {
  const value = e[field];
  const digest = e[`${field}Digest`];
  if (typeof digest !== 'string' || !HEX.test(digest)) {
    errors.push(`${field}Digest must be a lowercase SHA-256 hex digest`);
  }
  if (!text(value) || !value.includes(seatRules)) errors.push(`${field} must contain seatRules verbatim`);
  if (text(value) && sha256(value) !== digest) errors.push(`${field} digest does not match the ${field}`);
}

function checkDigests(e, proposals, judges, errors) {
  checkDigest(e, 'brief', errors);
  checkDigest(e, 'packet', errors);
  for (const p of proposals) if (p?.briefDigest !== e.briefDigest) errors.push(`proposal ${p?.lab} brief digest differs`);
  for (const j of judges) if (j?.packetDigest !== e.packetDigest) errors.push(`judge ${j?.lab} packet digest differs`);
}

function checkAttribution(e, seats, errors, patterns = LEAKS) {
  if (typeof e.packet !== 'string') return;
  const runs = seats.map((s) => s?.run).filter(token);
  if (runs.some((run) => e.packet.includes(run)) || patterns.some((re) => re.test(e.packet))) {
    errors.push('attribution leak in the anonymous packet');
  }
}

function checkJudgment(judge, errors, labels = LABELS) {
  const name = `judge ${judge?.lab}`;
  const rank = judge?.rank;
  if (!permutation(rank, labels)) {
    errors.push(`${name} rank must order ${labels.slice(0, -1).join(', ')} and ${labels.at(-1)} once each`);
  }
  if (!Array.isArray(judge?.objections) || judge.objections.length === 0
    || judge.objections.some((o) => !labels.includes(o?.label) || !text(o?.evidence))) {
    errors.push(`${name} objection needs a label and evidence`);
  }
  if (!text(judge?.strongestIdea)) errors.push(`${name} strongest idea is missing`);
  if (Object.hasOwn(judge ?? {}, 'score') || Object.hasOwn(judge ?? {}, 'scores')) {
    errors.push(`${name} must not give numerical scores`);
  }
}

// Points from judges outside each candidate's lab: #1 earns 2 and #2 earns 1. Same-lab endorsements never count.
function outsideLabPoints(proposals, judges) {
  const points = {};
  for (const p of proposals) {
    points[p.label] = judges.filter((j) => j.lab !== p.lab)
      .reduce((sum, j) => sum + Math.max(0, 2 - j.rank.indexOf(p.label)), 0);
  }
  return points;
}

function matchesSlices(outputs, parts) {
  return Array.isArray(outputs) && outputs.length === parts.length
    && parts.every(({ index, total, text }, i) => outputs[i]?.index === index
      && outputs[i].total === total && outputs[i].text === text);
}

// Require fresh T3 sessions even across stages, because another turn retains prior answers.
function freshSession(run, sessions) {
  if (!token(run) || !T3_RUN.test(run) || !run.endsWith(':ordinal:1')) return false;
  try {
    const id = decodeURIComponent(run.split(':')[2]);
    if (!token(id) || sessions.has(id)) return false;
    sessions.add(id);
    return true;
  } catch {
    return false;
  }
}

const arenaStages = [
  { stage: 'proposal', field: 'brief', group: 'proposals' },
  { stage: 'challenge', field: 'challengePacket', group: 'challenges' },
  { stage: 'judge', field: 'packet', group: 'judges' },
];

// Preflight stops at the requested input. Final verification consumes all three stages.
function checkArena(e, until, errors) {
  if (e.arena !== true || e.phase !== 'spec' || (e.budget !== undefined && e.budget !== false)) {
    errors.push('Arena requires arena: true and phase spec without budget');
  }
  const spec = expectedSeats('spec');
  const sessions = new Set();
  const packet = { brief: e.brief };
  let previousEnd = -1;
  for (const { stage, field, group } of arenaStages) {
    const expected = stage === 'judge' ? spec.judge : spec.proposal;
    const input = e[field];
    checkDigest(e, field, errors);
    if (!text(input) || !input.isWellFormed()) errors.push(`invalid ${field}`);
    // Scan the raw contributions only, because JSON escapes can join unrelated lines.
    if (stage === 'proposal') checkAttribution({ packet: input }, [], errors, ARENA_LEAKS);
    else if (input !== JSON.stringify(packet)) errors.push(`${field} differs from prior outputs`);
    if (errors.length || stage === until) return;
    const seats = checkSeats(stage, e[group], expected, errors);
    if (errors.length) return;
    const parts = slices(input);
    for (const seat of seats) {
      if (stage === 'challenge' && seat.model !== e.proposals.find(p => p.lab === seat.lab).model) {
        errors.push('challenge binding differs from the frozen proposal assignment');
      }
      if (seat.stage !== stage || !freshSession(seat.run, sessions)) errors.push(`invalid or reused ${stage} session`);
      if (!Number.isSafeInteger(seat.startedAt) || !Number.isSafeInteger(seat.completedAt)
        || seat.startedAt <= previousEnd || seat.completedAt < seat.startedAt) errors.push(`invalid ${stage} order`);
      const digest = `${field}Digest`;
      if (seat[digest] !== e[digest] || !matchesSlices(seat.reads, parts)) errors.push(`${stage} input mismatch`);
      const { output, outputDigest, rank, objections, strongestIdea } = seat;
      if (!text(output) || !output.isWellFormed() || sha256(output) !== outputDigest) errors.push(`invalid ${stage} output`);
      if (stage === 'judge') {
        checkJudgment(seat, errors);
        if (output !== JSON.stringify({ rank, objections, strongestIdea })) errors.push('judgment differs from output');
      } else {
        checkAttribution({ packet: output }, [], errors, ARENA_LEAKS);
      }
    }
    if (errors.length) return;
    previousEnd = Math.max(...seats.map(s => s.completedAt));
    if (stage !== 'judge') {
      if (!permutation(seats.map(s => s.label))) {
        errors.push(`${stage} labels must be A, B and C once each`);
        return;
      }
      packet[group] = Object.fromEntries(LABELS.map(label => [label, seats.find(s => s.label === label).output]));
    }
  }
}

const arenaRecord = e => ['arena', 'challengePacket', 'challengePacketDigest', 'challenges'].some(k => Object.hasOwn(e, k));

/** Validate supplied evidence for one phase. Returns valid or held with every error found. */
export function checkEvidence(evidence, expected = {}) {
  if (evidence === null || typeof evidence !== 'object' || Array.isArray(evidence)) {
    throw Error('evidence must be a JSON object');
  }
  const { phase = 'spec', budget = false } = expected;
  const key = councilPhase({ role: 'axstack-council', phase, budget, tokens: 0 });
  const errors = [];
  if (evidence.format !== EVIDENCE_FORMAT) errors.push(`format must be ${EVIDENCE_FORMAT}`);
  if (evidence.phase !== phase || (evidence.budget === undefined ? false : evidence.budget) !== budget) {
    errors.push(`evidence phase or budget does not match ${phase}${budget ? ' budget' : ''}`);
  }
  if (expected.arena || arenaRecord(evidence)) {
    checkArena(evidence, 'complete', errors);
    if (errors.length) return { action: 'held', phase, budget, arena: true, errors };
    return { action: 'valid', phase, budget, arena: true, errors,
      outsideLabPoints: outsideLabPoints(evidence.proposals, evidence.judges) };
  }
  const seats = expectedSeats(key);
  const proposals = checkSeats('proposal', evidence.proposals, seats.proposal, errors);
  const judges = checkSeats('judge', evidence.judges, seats.judge, errors);
  const runs = [...proposals, ...judges].map((s) => s?.run).filter(token);
  for (const run of new Set(runs.filter((run, i) => runs.indexOf(run) !== i))) errors.push(`duplicate run ${run}`);
  if (proposals.length && !permutation(proposals.map((p) => p?.label))) {
    errors.push('proposal labels must be A, B and C once each');
  }
  checkDigests(evidence, proposals, judges, errors);
  checkAttribution(evidence, [...proposals, ...judges], errors);
  for (const judge of judges) checkJudgment(judge, errors);
  if (errors.length) return { action: 'held', phase, budget, errors };
  return { action: 'valid', phase, budget, errors, outsideLabPoints: outsideLabPoints(proposals, judges) };
}

function slices(packet) {
  const parts = [];
  let text = '';
  let size = 0;
  for (const point of packet) {
    const bytes = Buffer.byteLength(point);
    if (size + bytes > 1024) {
      parts.push(text);
      text = '';
      size = 0;
    }
    text += point;
    size += bytes;
  }
  parts.push(text);
  return parts.map((text, i) => ({ index: i + 1, total: parts.length, text }));
}

function readJson(path) {
  try {
    const source = decodeUtf8(readFileSync(path));
    return source === null ? null : JSON.parse(source);
  } catch {
    // Keep file paths and private packet text out of diagnostics.
    return null;
  }
}

// The live verifier uses the same packet rules without adopting the offline evidence contract.
export { LABELS, checkAttribution, checkDigest, checkJudgment, outsideLabPoints, permutation, sha256, slices };

const HELP = `Usage: node council-evidence.mjs preflight INPUT.json [--seats 2]
       node council-evidence.mjs slice INPUT.json INDEX [--seats 2]
       node council-evidence.mjs verify INPUT.json OUTPUTS.json [--seats 2]
For Arena use the private --arena evidence from node runtime/allocation/dispatch.mjs --help with stage set to
proposal, challenge or judge. Supply the corresponding brief, challengePacket or packet,
its digest and all prior stages. All commands validate the chain up to this input.
Otherwise all commands preflight the same private local UTF-8 JSON object with {packet, packetDigest, proposals: [{run}, {run}, {run}]}.
Supply the exact frozen packet text with verbatim seatRules and its lowercase SHA-256.
Copy the three distinct, completed proposal run IDs from T3 history.
Use --seats 2 with format: 'axstack-council-packet/1' and two distinct first proposal runs.
This input format is only for offline packet delivery.
slice prints one anonymous JSON object {index,total,text} with at most 1024 UTF-8 payload bytes.
Start at decimal INDEX 1 and export through total. Share only these objects with seats.
verify compares a local UTF-8 JSON array of one seat's actual ordered T3 tool outputs
(parsed slice objects, never reconstructed from source or reported digests) to the frozen packet.
On success preflight and verify print only the verified packet digest. Exit 1 holds and prints a diagnostic to stderr.
Offline and read-only. This checks supplied data and grants no approval or proof of T3 execution.
--help prints this help.`;

function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(HELP);
    return 0;
  }
  const reduced = args.at(-2) === '--seats' && args.at(-1) === '2';
  if (reduced) args = args.slice(0, -2);
  const [command, input, arg] = args;
  if (!(command === 'preflight' && args.length === 2)
    && !(['slice', 'verify'].includes(command) && args.length === 3)) {
    console.error('expected preflight, slice or verify (see --help)');
    return 1;
  }
  const evidence = readJson(input);
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    console.error('preflight input must be a readable UTF-8 JSON object');
    return 1;
  }
  const errors = [];
  let { packet, packetDigest } = evidence;
  const reducedPacket = evidence.format === TWO_SEAT_PACKET_FORMAT;
  if (reduced !== reducedPacket || (reduced && (arenaRecord(evidence) || Object.hasOwn(evidence, 'judges')))) {
    console.error('--seats 2 and the two-seat offline packet format are required together');
    return 1;
  }
  if (arenaRecord(evidence)) {
    const { stage } = evidence;
    const delivery = arenaStages.find(s => s.stage === stage);
    if (!delivery) {
      console.error('expected Arena stage proposal, challenge or judge');
      return 1;
    }
    checkArena(evidence, stage, errors);
    const { field } = delivery;
    packet = evidence[field];
    packetDigest = evidence[`${field}Digest`];
  } else {
    const { proposals } = evidence;
    const runs = Array.isArray(proposals) ? proposals.map(seat => seat?.run) : [];
    const sessions = new Set();
    const validRuns = reduced
      ? runs.length === 2 && runs.every(run => freshSession(run, sessions))
      : runs.length === 3 && new Set(runs).size === 3 && runs.every(run => token(run) && T3_RUN.test(run));
    if (!validRuns) {
      errors.push(reduced ? 'preflight requires two distinct first T3 proposal runs'
        : 'preflight requires three distinct T3 proposal run IDs');
    } else {
      if (typeof packet === 'string' && !packet.isWellFormed()) errors.push('packet must be well-formed Unicode');
      checkDigest(evidence, 'packet', errors);
      checkAttribution(evidence, proposals, errors);
    }
  }
  if (errors.length) {
    console.error(errors.join('\n'));
    return 1;
  }
  if (command === 'slice') {
    const part = slices(packet)[Number(arg) - 1];
    if (!part || String(part.index) !== arg) {
      console.error('expected a one-based slice index within the packet');
      return 1;
    }
    console.log(JSON.stringify(part));
    return 0;
  }
  if (command === 'verify') {
    const outputs = readJson(arg);
    if (!matchesSlices(outputs, slices(packet))) {
      console.error('seat outputs do not match the ordered frozen slices');
      return 1;
    }
  }
  console.log(packetDigest);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
