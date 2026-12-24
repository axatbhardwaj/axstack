// One reviewer's saved T3 reads, decoded as a whole. They must show four facts:
// 1. Provenance: one reviewer that an agent delegated answered the bound request itself, on the stated host and model.
// 2. Completion: every run finished, and no work or question is open.
// 3. Completeness: every run and message from the first to the last is there, uncut.
// 4. No echo: none of it is a copy of a request.
// A known field is checked or refused when what T3 documents about it can contradict one of these facts. Every
// other known field is listed as UNCHECKED, so that a field nobody thought about shows up as unclassified.
import { REVIEWER_EFFORT } from './quota-pick.js';

const count = value => Number.isSafeInteger(value) && value >= 0;
const text = value => typeof value === 'string' && value.length > 0;
const is = expected => value => value === expected;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const absentOr = valid => value => value === undefined || valid(value);
const none = value => Array.isArray(value) && value.length === 0;
const nullOr = valid => value => value === null || valid(value);
const EFFORTS = ['effort', 'reasoningEffort', 'thought_level'];
const LINK = /^t3-thread:\/\/v2\/([^/\s()]+)\/([^/\s()]+)$/;

function highEffort(options) {
  if (!Array.isArray(options) || !options.every(object)) return false;
  const efforts = options.filter(({ id }) => EFFORTS.includes(id));
  return efforts.length === 1 && efforts[0].value === 'high';
}

/** The rule of a known field that cannot contradict any of the four facts. It may be absent. */
export const UNCHECKED = null;
const unchecked = names => Object.fromEntries(names.split(' ').map(name => [name, UNCHECKED]));
// Why each group is outside the four facts.
const display = unchecked; // Names, notes and sidebar state for people.
const workspace = unchecked; // Where and with which rights the reviewer worked. The prompt binds what it judged.
const clock = unchecked; // When something happened, not whether it did.
const opaqueId = unchecked; // IDs that nothing else in the reads repeats, so there is nothing to compare.
const callDetail = unchecked; // How this status call or the return to the parent went, not how the review did.

/** A function says which values a field may hold. joinProblem then compares the fields that must agree. */
export const FIELDS = {
  task: {
    // T3 names a local reviewer in these three and leaves all of them null for a remoteChild on another host.
    childThreadId: nullOr(text), childRunId: nullOr(text), latestTerminalRunId: nullOr(text), remoteChild: absentOr(nullOr(object)),
    link: text, status: is('completed'), workState: is('result_available'),
    hasPendingChildRuns: is(false), hasPendingQuestion: is(false), pendingApproval: is(null),
    latestTerminalStatus: is('completed'), providerInstanceId: text, model: text, executedModel: text,
    options: highEffort,
    // A summary can keep the first reply after a reviewer is asked again, so only the thread read gives the reply.
    ...display('summary latestTerminalSummary'),
    ...opaqueId('taskId childNodeId resultContextTransferId latestTerminalResultContextTransferId'),
    ...callDetail('waitTimedOut next'),
  },
  remoteChild: {
    environmentId: text, threadId: text, runId: absentOr(text),
    ...display('label title'),
    // T3 sets both on runs that completed too, so only the status fields say how a run ended.
    ...callDetail('stoppedThere stopCount'),
  },
  read: {
    thread: object, recentRuns: Array.isArray, items: Array.isArray, hasMore: is(false), nextPosition: count,
    ...display('note'),
  },
  thread: {
    threadId: text, link: text, status: is('completed'), latestRunId: text, activeRunId: is(null), runCount: count, itemCount: count,
    providerInstanceId: text, model: text, pendingRequestCount: is(0), createdBy: is('agent'), creationSource: is('mcp'),
    // A local reviewer has a parent here. A remote one has none and names its origin in delegatedFrom instead.
    parentThreadId: nullOr(text), relationshipToParent: nullOr(is('subagent')), delegatedFrom: absentOr(nullOr(object)),
    // T3 leaves these out when nothing is pending. For a reviewer on another host task_status never shows any of it.
    pendingQuestionRequestIds: absentOr(none), blockedOnThreadWait: absentOr(is(false)), pendingBackgroundTasks: absentOr(none),
    ...display('title titleRegeneration lastTitleRegeneration linkedPullRequest pullRequests pullRequestCount'),
    ...display('openPullRequestCount archived settled snoozed pinned group'),
    ...workspace('projectId runtimeMode interactionMode branch worktreePath'),
    ...clock('createdAt updatedAt settledAt snoozedUntil'),
  },
  delegatedFrom: { environmentId: text, threadId: text, ...display('title') },
  run: {
    runId: text, ordinal: count, status: is('completed'), providerInstanceId: text, model: text, executedModel: text,
    // Every completed run has an end, so a missing one contradicts the status.
    completedAt: text,
    ...clock('requestedAt startedAt'),
  },
  item: {
    position: count, visibility: is('local'), sourceThreadId: text, runId: text, createdBy: is('agent'), status: is('completed'),
    type: value => ['user_message', 'assistant_message'].includes(value), text: value => typeof value === 'string', textTruncated: is(false),
    creationSource: value => ['mcp', 'server', 'provider'].includes(value), senderThreadId: absentOr(nullOr(text)),
    ...display('title'), ...opaqueId('itemId messageId'), ...clock('updatedAt'),
  },
};
// A complete read never echoes the request.
const ECHO = ['delegateArgs', 'target'];
/** Fields that no complete read of a delegated reviewer and its own messages holds, so any value is refused. */
export const ABSENT = {
  task: ECHO, remoteChild: ECHO,
  // Earlier messages were left out.
  read: ['earlierPosition', ...ECHO],
  // T3 sets readOnly only on a subagent that a provider started itself, never on a delegate.
  thread: ['readOnly', ...ECHO],
  item: [
    // The text was cut here.
    'nextTextOffset',
    // T3 prints these only on subagent, file and command entries, and none of those is the reviewer's own message.
    'subagentId', 'fileOperation', 'commandDescription', 'commandDescriptionTruncated', 'commandInput', 'commandOutput',
  ],
};

function fieldProblem(kind, value, path, unknown) {
  if (!object(value)) return `${path} is not an object`;
  for (const [key, valid] of Object.entries(FIELDS[kind])) {
    if (valid !== UNCHECKED && !valid(value[key])) return `${path}.${key} is missing or not accepted`;
  }
  const extra = Object.keys(value).filter(key => !Object.hasOwn(FIELDS[kind], key));
  const refused = extra.find(key => ABSENT[kind]?.includes(key));
  if (refused) return `${path}.${refused} is not accepted`;
  unknown.push(...extra.map(key => `${kind}.${key}`));
  return null;
}

const same = values => new Set(values).size === 1;

/** Fields that state one fact in several places must agree. */
function joinProblem(task, { thread, items, nextPosition }, runs) {
  const first = items[0], last = items.at(-1), latest = runs.at(-1);
  const remote = task.remoteChild ?? null;
  const localIds = [task.childThreadId, task.childRunId, task.latestTerminalRunId];
  // task_status names the reviewed run only for a local child. The thread read names it for both.
  const child = remote ?? { threadId: task.childThreadId, runId: task.childRunId };
  // T3 gives a link bare or as the destination of a Markdown link.
  const links = [task.link, thread.link].map(link => LINK.exec(/\]\(([^()\s]*)\)$/.exec(link)?.[1] ?? link));
  const order = items.map(({ runId }) => runs.findIndex(run => run.runId === runId));
  // Every run starts with a request and ends with a reply, so that no exchange can be missing.
  const exchanges = runs.map(run => items.filter(item => item.runId === run.runId).map(item => item.type));
  const parent = [thread.parentThreadId, thread.relationshipToParent];
  const model = value => value === task.model || value === `${task.model}-high`;
  const checks = {
    'either a local or a remote child': localIds.every(id => (id === null) === (remote !== null)),
    'the parent of a local child or the origin of a remote one': remote
      ? parent.every(value => value === null) && Boolean(thread.delegatedFrom) : !parent.includes(null),
    'a first request from an agent': first.creationSource === 'mcp',
    // T3 may wake a reviewer itself, so a later request can also come from server or provider.
    'replies in the words of the reviewer': items.every(item => item.type === 'user_message'
      || (item.creationSource === 'provider' && (item.senderThreadId ?? null) === null)),
    'every listed run from the first, once each': runs.length === thread.runCount && runs.every((run, i) => run.ordinal === i + 1) && new Set(runs.map(run => run.runId)).size === runs.length,
    'one thread': same([child.threadId, thread.threadId, ...links.map(link => link?.[2]), ...items.map(item => item.sourceThreadId)]),
    'one environment': same([...links.map(link => link?.[1]), ...(remote ? [remote.environmentId] : [])]),
    'one provider': same([task, thread, ...runs].map(value => value.providerInstanceId)),
    'one model': same([task, thread, ...runs].map(value => value.model)) && [task, ...runs].every(value => model(value.executedModel)),
    'the effort option of a reviewer model': task.options.some(({ id }) => id === REVIEWER_EFFORT[task.model]),
    'one latest run': same([thread.latestRunId, latest.runId, last.runId, ...(remote ? [] : [task.latestTerminalRunId])]),
    'a known task run': (remote && child.runId === undefined) || runs.some(run => run.runId === child.runId),
    'messages in order': first.position === 0 && items.every((item, i) => i === 0 || item.position > items[i - 1].position)
      && order[0] === 0 && order.every((run, i) => run >= 0 && (i === 0 || run >= order[i - 1])),
    'every message up to the last': nextPosition === last.position && thread.itemCount > last.position,
    'a request and a reply in every run': exchanges.every(types => types[0] === 'user_message' && types.at(-1) === 'assistant_message'),
  };
  return Object.entries(checks).find(([, holds]) => !holds)?.[0] ?? null;
}

/**
 * What T3 says about one finished reviewer: {runId, childThreadId, model, prompt, result, unknown}, or only {reason}.
 * Unknown T3 fields never decide anything, because T3 adds fields often. Their names are reported instead.
 */
export function reviewerRun(saved) {
  if (!object(saved) || Object.keys(saved).sort().join() !== 'task,thread') return { reason: 'expected exactly {task, thread}' };
  const { task, thread: read } = saved, unknown = [];
  let problem = fieldProblem('task', task, 'task', unknown);
  if (!problem && task.remoteChild) problem = fieldProblem('remoteChild', task.remoteChild, 'task.remoteChild', unknown);
  problem ??= fieldProblem('read', read, 'thread', unknown)
    ?? fieldProblem('thread', read.thread, 'thread.thread', unknown);
  if (!problem && read.thread.delegatedFrom) {
    problem = fieldProblem('delegatedFrom', read.thread.delegatedFrom, 'thread.thread.delegatedFrom', unknown);
  }
  for (const [kind, list] of [['run', 'recentRuns'], ['item', 'items']]) {
    if (!problem && !read[list].length) problem = `thread.${list} is empty`;
    for (let i = 0; !problem && i < read[list].length; i++) problem = fieldProblem(kind, read[list][i], `thread.${list}[${i}]`, unknown);
  }
  if (problem) return { reason: problem };
  const { thread, items } = read, runs = [...read.recentRuns].sort((a, b) => a.ordinal - b.ordinal);
  const disagreement = joinProblem(task, read, runs);
  if (disagreement) return { reason: `the T3 reads do not show ${disagreement}` };
  return { runId: thread.latestRunId, childThreadId: thread.threadId, model: task.model, prompt: items[0].text,
    result: items.at(-1).text, unknown: [...new Set(unknown)] };
}
