// Offline checks for a frozen Council packet and completed six-run evidence.
import { readFileSync } from 'node:fs';
import { canonicalDigest as digestOf } from './lib/canonical-digest.js';
import { decodeUtf8 } from './lib/strict-input.js';
import { LABS } from './quota-pace.js';
import { COUNCIL_PHASES, councilPhase, JUDGES, MODEL_IDS } from './quota-pick.js';

export const EVIDENCE_FORMAT = 'axstack-council-evidence/1';
export const seatRules = 'Ignore effort already spent on drafts and prefer one fixed rule over opt-in modes unless both modes serve distinct proven needs, because speculative switches multiply failure paths.';
const EXCEPTION_FORMAT = 'axstack-proof-exception/1';
const EXCEPTION_KEYS = ['format', 'requirement', 'head', 'ticketDigest', 'covers', 'impossible', 'couldBreak', 'weakerProof', 'followUp'];
const FOLLOW_UP_KEYS = ['who', 'how', 'when'];
const LABELS = ['A', 'B', 'C'];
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

const sha256 = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const text = (value) => typeof value === 'string' && value.trim() !== '';
// A run reference is one whitespace-free token, so that spacing never makes a reused run look fresh.
const token = (value) => typeof value === 'string' && !/[\s\p{Cc}\p{Cf}]/u.test(value) && value.length > 0;
// Exactly A, B and C once each as strings, so that arrays or joined text never pass as labels.
const permutation = (values) => Array.isArray(values) && values.length === LABELS.length
  && values.every((v) => LABELS.includes(v)) && new Set(values).size === LABELS.length;

// Seat models for the phase, so that a wrong lab or model cannot pass as a proposal or judge.
function expectedSeats(key) {
  const { effort, seats } = COUNCIL_PHASES[key];
  return { proposal: { effort, models: seats }, judge: { effort: 'high', models: JUDGES } };
}

function checkSeats(kind, seats, expected, errors) {
  const noun = kind === 'proposal' ? 'proposals' : 'judgments';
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

function checkAttribution(e, seats, errors) {
  if (typeof e.packet !== 'string') return;
  const runs = seats.map((s) => s?.run).filter(token);
  if (runs.some((run) => e.packet.includes(run)) || LEAKS.some((re) => re.test(e.packet))) {
    errors.push('attribution leak in the anonymous packet');
  }
}

function checkJudgment(judge, errors) {
  const name = `judge ${judge?.lab}`;
  const rank = judge?.rank;
  if (!permutation(rank)) {
    errors.push(`${name} rank must order A, B and C once each`);
  }
  if (!Array.isArray(judge?.objections) || judge.objections.length === 0
    || judge.objections.some((o) => !LABELS.includes(o?.label) || !text(o?.evidence))) {
    errors.push(`${name} objection needs a label and evidence`);
  }
  if (!text(judge?.strongestIdea)) errors.push(`${name} strongest idea is missing`);
  if (Object.hasOwn(judge ?? {}, 'score') || Object.hasOwn(judge ?? {}, 'scores')) {
    errors.push(`${name} must not give numerical scores`);
  }
}

const exactKeys = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const wellFormed = (value) => text(value) && value.isWellFormed();

/** Key-sorted JSON of a valid proof exception. Its SHA-256 is the exception digest. */
export const exceptionText = (exception) => JSON.stringify(exception, [...EXCEPTION_KEYS, ...FOLLOW_UP_KEYS].sort());

/** The exact text to paste into the packet before freezing it. Judges copy the digest into their answer. */
export const exceptionBlock = (exception) => `${exceptionText(exception)}\nException SHA-256: ${digestOf(exception)}`;

function exceptionErrors(exception) {
  if (!exactKeys(exception, EXCEPTION_KEYS)) return [`exception needs exactly these keys: ${EXCEPTION_KEYS.join(', ')}`];
  const { format, requirement, head, ticketDigest, covers, impossible, couldBreak, weakerProof, followUp } = exception;
  const errors = [];
  if (format !== EXCEPTION_FORMAT) errors.push(`exception format must be ${EXCEPTION_FORMAT}`);
  for (const [key, value] of Object.entries({ requirement, impossible, couldBreak, weakerProof })) {
    if (!wellFormed(value)) errors.push(`exception ${key} must be nonblank text`);
  }
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head)) errors.push('exception head must be a full lowercase SHA');
  if (typeof ticketDigest !== 'string' || !HEX.test(ticketDigest)) {
    errors.push('exception ticketDigest must be a lowercase SHA-256 hex digest');
  }
  if (!Array.isArray(covers) || covers.length === 0 || new Set(covers).size !== covers.length
    || covers.some((role) => typeof role !== 'string' || !/^[a-z]+(-[a-z]+)*$/.test(role))) {
    errors.push('exception covers must list unique proof roles');
  } else if (covers.includes('screenshot')) errors.push('exception can never cover a screenshot');
  if (!exactKeys(followUp, FOLLOW_UP_KEYS) || !FOLLOW_UP_KEYS.every((key) => wellFormed(followUp[key]))) {
    errors.push('exception followUp needs only who, how and when as nonblank text');
  }
  return errors;
}

// Each answer names its exception by digest. No text scan can prove that a packet holds no other request.
function checkException({ exception, packet }, phase, errors) {
  if (exception === undefined) return;
  if (phase !== 'recovery') errors.push('a proof exception needs Council phase recovery');
  const found = exceptionErrors(exception);
  errors.push(...found);
  if (!found.length && typeof packet === 'string' && !packet.includes(exceptionBlock(exception))) {
    errors.push('packet must contain the exact exception block');
  }
}

function checkDecision(judge, digest, errors) {
  if (!['grant', 'refuse'].includes(judge?.decision)) errors.push(`judge ${judge?.lab} decision must be grant or refuse`);
  if (!wellFormed(judge?.decisionReason)) errors.push(`judge ${judge?.lab} decision needs a reason`);
  if (judge?.exceptionDigest !== digest) errors.push(`judge ${judge?.lab} exceptionDigest must name this exception`);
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
  checkException(evidence, phase, errors);
  if (evidence.exception !== undefined) {
    // preflight refuses such a packet, so judges could not have received it.
    if (typeof evidence.packet === 'string' && !evidence.packet.isWellFormed()) errors.push('packet must be well-formed Unicode');
    const digest = digestOf(evidence.exception);
    for (const judge of judges) checkDecision(judge, digest, errors);
  }
  if (errors.length) return { action: 'held', phase, budget, errors };
  return { action: 'valid', phase, budget, errors, outsideLabPoints: outsideLabPoints(proposals, judges) };
}

/**
 * Decide whether recovery evidence grants one proof exception for this requirement, head and ticket.
 * Only three explicit grants count and ranks never do. Bad input returns errors instead of throwing.
 */
export function validateDecision(input) {
  const { evidence, ...bindings } = input ?? {};
  const exception = evidence?.exception;
  const errors = [];
  try {
    errors.push(...checkEvidence(evidence, { phase: 'recovery' }).errors);
  } catch (error) {
    errors.push(error.message);
  }
  const digest = exceptionErrors(exception).length ? null : digestOf(exception);
  if (exception === undefined) errors.push('exception is missing');
  for (const key of ['requirement', 'head', 'ticketDigest']) {
    if (exception?.[key] !== bindings[key]) errors.push(`exception ${key} does not match`);
  }
  if (!errors.length) {
    for (const { lab, decision } of evidence.judges) if (decision !== 'grant') errors.push(`judge ${lab} refused`);
  }
  const granted = errors.length === 0;
  return { granted, errors, covers: granted ? [...exception.covers] : [], digest };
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

const HELP = `Usage: bun council-evidence.js preflight INPUT.json
       bun council-evidence.js slice INPUT.json INDEX
       bun council-evidence.js verify INPUT.json OUTPUTS.json
All commands preflight the same private local UTF-8 JSON object with {packet, packetDigest, proposals: [{run}, {run}, {run}]}.
Supply the exact frozen packet text with verbatim seatRules and its lowercase SHA-256.
Copy the three distinct, completed proposal run IDs from T3 history.
slice prints one anonymous JSON object {index,total,text} with at most 1024 UTF-8 payload bytes.
Start at decimal INDEX 1 and export through total. Share only these objects with judges.
verify compares a local UTF-8 JSON array of one judge's actual ordered T3 tool outputs
(parsed slice objects, never reconstructed from source or reported digests) to the frozen packet.
On success preflight and verify print only the verified packet digest. Exit 1 holds and prints a diagnostic to stderr.
Proof exception, optional and only for Council phase recovery. Evidence and preflight INPUT add
  exception: { format: "axstack-proof-exception/1", requirement, head, ticketDigest, covers: [role, ...],
    impossible, couldBreak, weakerProof, followUp: { who, how, when } }
and each judge in the evidence adds decision: "grant" | "refuse", decisionReason and exceptionDigest.
Paste the output of the exported exceptionBlock(exception) verbatim into the packet before freezing it. It ends
with the digest. Tell each judge to return that digest with the answer and copy it from the judge's actual reply,
never from the evidence, because it proves which exception the judge decided. preflight fails if the block differs
or INPUT names another phase. covers can never include screenshot.
Name the follow-up owner without a thread link or model name, because attribution checks refuse them.
The exported validateDecision({evidence, requirement, head, ticketDigest}) grants only on three grants.
Ranks never count. It excuses proof only and never replaces a review, merge check or release approval.
Offline and read-only. This checks supplied data and grants no approval or proof of T3 execution.
--help prints this help.`;

function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(HELP);
    return 0;
  }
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
  const { packet, proposals } = evidence;
  const runs = Array.isArray(proposals) ? proposals.map(seat => seat?.run) : [];
  if (runs.length !== 3 || new Set(runs).size !== 3 || !runs.every(run => token(run) && T3_RUN.test(run))) {
    console.error('preflight requires three distinct T3 proposal run IDs');
    return 1;
  }
  const errors = [];
  if (typeof packet === 'string' && !packet.isWellFormed()) errors.push('packet must be well-formed Unicode');
  checkDigest(evidence, 'packet', errors);
  checkAttribution(evidence, proposals, errors);
  checkException(evidence, evidence.phase ?? 'recovery', errors);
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
    const parts = slices(packet);
    if (!Array.isArray(outputs) || outputs.length !== parts.length
      || parts.some(({ index, total, text }, i) => outputs[i]?.index !== index
        || outputs[i].total !== total || outputs[i].text !== text)) {
      console.error('judge outputs do not match the ordered frozen slices');
      return 1;
    }
  }
  console.log(evidence.packetDigest);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
