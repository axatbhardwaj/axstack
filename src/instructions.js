// Pure planning and byte-preserving edits for the Axstack-owned routing block.
import { hashContent } from './manifest.js';

const BEGIN = '<!-- axstack:begin v1 -->';
const END = '<!-- axstack:end -->';

export function renderInstructionBlock() {
  return [
    BEGIN,
    'Use Axstack for engineering work: invoke the matching `axstack-*` skill directly.',
    'Route subagents, delegated workers, reviewers and cross-harness dispatch via T3 Code orchestration (`t3-code` MCP).',
    'Use `delegate_task` for every delegated role, including authors with `isolation:"worktree"`.',
    "A packaged workflow's `agent()` step can start a thread on its own host for its own run with explicit model binding.",
    'Drivers can start packaged workflow runs. Workflows must not launch cross-host threads.',
    'Top-level drivers use `t3_thread_launch` only on explicit user request for a new thread or a runtime-accepted user standing intake grant for that one hand-off. Never use `t3_thread_launch` for delegated child threads; reserve it for separate user-facing threads. A same-host Coordinator uses `t3_thread_launch` only for one Stream Driver per stream. Cross-host `t3_thread_launch` is only one intake hand-off, never remote workers, subagents or replacement launches.',
    'Use `t3_thread_launch` for rare author fallback only when worktree isolation is unavailable on explicit user request for a new thread and record each use in the run record.',
    'Follow `references/t3-runtime.md` in the installed `axstack` skill.',
    'At new-task intake before first worker dispatch, follow `references/fleet-dispatch.md` and `references/fleet-route-schema.md` with current routing facts.',
    'Route a whole task at most once via `fleet-route.js plan`. Missing intakeRouting means false. An explicit named host (pilot) needs no support record.',
    'If a task needs resources only another fleet host has, route the whole task at intake via `fleet-route.js plan`.',
    'At intake, route explicit new scoped Slack/Teams reads or supplied transcripts to iosatellite per existing rules and use `axstack-work-chat` there.',
    'Scheduled work, status and follow-ups stay local. Preserve the routed marker and keep every worker local inside the task without per-dispatch routing.',
    'Bind explicit environmentId, projectId, provider, model, options and runtimeMode from current destination observations.',
    'Never let native main/UI balancing override explicit worker destinations.',
    'Hold ambiguous launches and unknown execution authority. Never start a second driver while the first may exist.',
    'With no launch call, stay local and check staffing. Transfer ownership only after `AXSTACK-ACCEPT` and one idempotent proceed per `references/fleet-dispatch.md`.',
    'Absence of facts never authorizes a route.',
    'Keep remote-author-coordinator off pending successful version-bound lifecycle gates.',
    'User permits Axstack drivers in T3 to run full-access and create delegated writers and worktrees within approved scope.',
    'Exact scoped authorization needs no additional permission flow.',
    'Never use harness-native subagent tools for delegated work.',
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
