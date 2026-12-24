// Pure planning and byte-preserving edits for the Axstack-owned routing block.
import { hashContent } from './manifest.js';

const BEGIN = '<!-- axstack:begin v2 -->';
const END = '<!-- axstack:end -->';

export function renderInstructionBlock() {
  return [
    BEGIN,
    'Use Axstack for engineering work: invoke the matching `axstack-*` skill directly.',
    'Choose a phase from `references/routing.md` and follow `references/t3-runtime.md` in the installed `axstack` skill.',
    'Use `axstack dispatch` with current T3 capabilities and quota for v2 role selection. Hold unavailable targets.',
    'Use T3 Code (`t3-code` MCP) `delegate_task` for every child including drivers. Never use harness-native subagents.',
    'Keep authors in `isolation:"worktree"` and prefer one writing lab per PR, because each writing lab reduces review capacity.',
    'Plan two fresh high-effort T3 reviewers and launch them blind in parallel on the same immutable base, head, digest and round, because different models catch different defects.',
    'Use distinct models and labs outside every author, integration and repair lab including race writers. Exclude the coordinator model and hold if either seat is unavailable, because one review cannot complete the pair.',
    'Collect both receipts before sharing findings. For own PRs put the binding line of `axstack pr review --round N` in both prompts and require two exact-revision approvals confirmed by their T3 runs, because nothing about our own reviews goes on GitHub.',
    'Count rounds from your own T3 history, supply the latest pair and never rerun reviewers on an unchanged revision for a different verdict, because the gate cannot see a rejection that nobody supplied.',
    'Finish safe reviews after a High and block approval and merge on genuine findings, because CI can miss defects.',
    'Automatically use Council at review caps with open findings, stalls, early High stops or adoption of stalled work, because recovery needs a changed approach.',
    'Verify three proposals and three judgments against T3 history and prove the repair before using --after-council on both dispatch and pr facts, because the cap of 2 rounds (security 3) marks when the approach must change.',
    'Then keep running rounds until you or Council are satisfied. Never stop or ask the user because of the round count, because waiting costs more than another round. Count every round across restarts and replacement PRs, and run Council again on any later stall.',
    'Auto-merge authorized green own PRs below staging after all checks and explicit repository restrictions clear, because sensitive paths alone trigger enhanced review.',
    'Verify actual effects and investigate unknowns, because branch names cannot prove deployment. Require human consent for staging or higher merges or promotions, live effects including releases on any branch and irreversible acts, because they affect shared state.',
    'Use `t3_thread_launch` only for an explicitly requested separate top-level chat. Check existing work before retrying an uncertain launch.',
    "Check `axstack load --json` and project availability before placing drivers, because their host must support the work. Place eligible read-only workers by `references/worker-placement.md` and keep writers on their driver's host, because remote writers lack transfer proof.",
    'Bind the observed environmentId, projectId, provider, model, options and runtimeMode within authorized scope.',
    'Drivers may start packaged workflows. Workflow agent steps run only on their own host with explicit model binding.',
    END,
  ].join('\n');
}

export function locateInstructionBlock(text) {
  const begins = [...text.matchAll(/<!--\s*axstack:begin\b[^>]*-->/g)];
  const ends = [...text.matchAll(/<!--\s*axstack:end\s*-->/g)];
  if (begins.length === 0 && ends.length === 0) return null;
  if (begins.length !== 1 || ends.length !== 1) {
    throw new Error('invalid Axstack instruction markers: duplicate or incomplete marker');
  }
  if (!/^<!-- axstack:begin v\d+ -->$/.test(begins[0][0])) {
    throw new Error('invalid Axstack instruction begin marker');
  }
  const start = begins[0].index;
  const end = ends[0].index + ends[0][0].length;
  if (begins[0].index >= ends[0].index) {
    throw new Error('invalid Axstack instruction markers: nested or reversed marker');
  }
  const body = text.slice(start, end);
  if (/<!--\s*axstack:(?:begin|end)\b/.test(body.slice(begins[0][0].length, -ends[0][0].length))) {
    throw new Error('invalid Axstack instruction markers: nested marker');
  }
  return { start, end, block: body };
}

export function planInstruction({ text, block, ownership, force = false }) {
  if (text === null) {
    if (ownership) return { action: 'conflict', reason: 'owned instruction file is missing' };
    return { action: 'created', block, separation: '' };
  }
  const located = locateInstructionBlock(text);
  if (!located) {
    if (ownership) return { action: 'conflict', reason: 'owned instruction block is missing' };
    const separation = text.length === 0 ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    return { action: 'updated', block, separation, append: true };
  }
  if (!ownership) {
    return { action: 'conflict', reason: 'instruction block is present but unowned' };
  }
  if (hashContent(located.block) !== ownership.hash) {
    if (!force) return { action: 'conflict', reason: 'owned instruction block was edited' };
  }
  if (located.block === block) return { action: 'unchanged', block, separation: ownership.separation ?? '' };
  return {
    action: 'updated',
    block,
    separation: ownership.separation ?? '',
    start: located.start,
    end: located.end,
    forced: hashContent(located.block) !== ownership.hash,
  };
}

export function applyInstructionPlan(text, plan) {
  if (plan.action === 'created') return plan.block;
  if (plan.action !== 'updated') return text;
  if (plan.append) return `${text}${plan.separation}${plan.block}`;
  return `${text.slice(0, plan.start)}${plan.block}${text.slice(plan.end)}`;
}

export function stripInstructionBlock(text, ownership, { force = false } = {}) {
  const located = locateInstructionBlock(text);
  if (!located || (!force && hashContent(located.block) !== ownership.hash)) {
    return { text, removed: false, conflict: true };
  }
  const separation = ownership.separation ?? '';
  const prefix = text.slice(0, located.start);
  if (separation && !prefix.endsWith(separation)) {
    return { text, removed: false, conflict: true };
  }
  return {
    text: prefix.slice(0, prefix.length - separation.length) + text.slice(located.end),
    removed: true,
    block: located.block,
  };
}

// AC3 exemption: detection only, never an active runtime dependency.
export const LEGACY_ROUTING_PATTERN = /\bhaoshoku\b.*\b(?:rout\w*|skills?)\b|\b(?:planning-advisor|review-code|paseo-pr-review|paseo-pr-babysit)\b|\borca(?:-cli)?\b.*\b(?:orchestrat\w*|rout\w*|delegat\w*|dispatch\w*|subagents?|workers?|reviewers?)\b|\b(?:orchestrat\w*|rout\w*|delegat\w*|dispatch\w*|subagents?|workers?|reviewers?)\b.*\borca(?:-cli)?\b/i;

export function findLegacyRoutingLines(text) {
  const located = locateInstructionBlock(text);
  const outside = located
    ? text.slice(0, located.start) + text.slice(located.end)
    : text;
  return outside.split('\n').filter((line) => LEGACY_ROUTING_PATTERN.test(line));
}
