// Private review evidence as a driver collects it: the saved T3 reads of both reviewers.
// t3-review-reads.json holds three real reads with every key kept and identities, times and texts replaced.
import reads from './fixtures/t3-review-reads.json';

const sha = value => new Bun.CryptoHasher('sha256').update(value).digest('hex');
const MODELS = { google: 'gemini-4-neon', claude: 'claude-opus-5-6', openai: 'gpt-6.3-astra' };
const OPTIONS = { google: 'thought_level', claude: 'effort', openai: 'reasoningEffort' };

/**
 * Every output field of task_status and t3_thread_read in T3 0.1.17, read from the schemas in its server file.
 * After a T3 upgrade compare this list with the new schemas, so that a new field gets a meaning.
 */
export const T3_0_1_17 = Object.fromEntries(Object.entries({
  task: `taskId childThreadId remoteChild link childRunId childNodeId status workState hasPendingChildRuns latestTerminalRunId
    latestTerminalStatus latestTerminalSummary latestTerminalResultContextTransferId providerInstanceId model executedModel
    options summary resultContextTransferId hasPendingQuestion pendingApproval waitTimedOut next`,
  remoteChild: 'environmentId threadId label',
  delegatedFrom: 'environmentId threadId title',
  read: 'thread recentRuns items nextPosition hasMore earlierPosition note',
  thread: `threadId projectId title link createdBy creationSource status latestRunId activeRunId providerInstanceId model
    runtimeMode interactionMode linkedPullRequest pullRequests pullRequestCount openPullRequestCount titleRegeneration
    lastTitleRegeneration branch worktreePath parentThreadId relationshipToParent readOnly delegatedFrom runCount itemCount
    pendingRequestCount pendingQuestionRequestIds archived settled settledAt snoozed snoozedUntil pinned group
    blockedOnThreadWait pendingBackgroundTasks createdAt updatedAt`,
  run: 'runId ordinal status providerInstanceId model executedModel requestedAt startedAt completedAt',
  item: `position visibility sourceThreadId itemId subagentId runId messageId createdBy creationSource senderThreadId type
    fileOperation status title commandDescription commandDescriptionTruncated text commandInput commandOutput textTruncated
    nextTextOffset updatedAt`,
}).map(([kind, names]) => [kind, names.split(/\s+/)]));

const sorted = value => JSON.stringify(value, (_, x) => x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x);
export const receiptLine = ({ run: _run, ...judged }) => `Receipt-SHA256: ${sha(sorted(judged))}`;
export const bindingLine = ({ round, base, head, digest }) =>
  `Axstack-Review: round=${round} base=${base} head=${head} digest=${digest}`;

/**
 * What task_status and t3_thread_read return for one finished reviewer. `earlier` is the final reply of a first
 * run, after which the same reviewer was asked again. task_status keeps that first reply as its summary.
 * `remote` gives the reads of a reviewer on another host, which task_status names only in remoteChild. It adds the
 * four optional fields that T3 stores there. stoppedThere is true on every delegate that finished on its host.
 */
export function runOf({ receipt, binding, model = MODELS[receipt.lab], executed = model, effort = 'high',
  option = OPTIONS[receipt.lab], child = `child-${receipt.lab}`, earlier, remote = false }) {
  const again = earlier !== undefined;
  const once = remote ? reads.remoteRun : reads.oneRun;
  const task = structuredClone(remote || !again ? once.task : reads.twoRuns.task);
  const read = structuredClone(again ? reads.twoRuns.thread : once.thread);
  if (remote && again) {
    // No real remote read with two runs was saved, so this one is built by hand from the local one.
    Object.assign(read.thread, { parentThreadId: null, relationshipToParent: null,
      delegatedFrom: structuredClone(reads.remoteRun.thread.thread.delegatedFrom) });
  }
  const environmentId = remote ? 'env-2' : 'env-1';
  const link = `[Review](t3-thread://v2/${environmentId}/${child})`;
  const provider = { providerInstanceId: `pool-${receipt.lab}`, model };
  const reply = `Approved.\n\n${receiptLine(receipt)}`;
  const first = again ? `${child}-first` : receipt.run;
  const prompt = `Act as the review sub-agent for this task.\n\n${binding}\n\nReview it.`;
  Object.assign(task, provider, { executedModel: executed, link, summary: earlier ?? reply, options: [{ id: option, value: effort }] });
  if (remote) Object.assign(task.remoteChild, { environmentId, threadId: child, runId: first, title: 'Review', stoppedThere: true, stopCount: 1 });
  else Object.assign(task, { childThreadId: child, childRunId: first, latestTerminalRunId: receipt.run });
  Object.assign(read.thread, provider, { threadId: child, link, latestRunId: receipt.run });
  for (const run of read.recentRuns) {
    const latest = run.ordinal === read.thread.runCount;
    Object.assign(run, provider, { executedModel: executed, runId: latest ? receipt.run : first });
  }
  // T3 leaves these out when they say nothing. A single local run keeps them out, as in its real read.
  if (again || remote) {
    task.next = 'Nothing to do';
    read.note = 'Nothing is cut off';
    Object.assign(read.thread, { pullRequests: [], pullRequestCount: 0, openPullRequestCount: 0, pinned: true,
      pendingQuestionRequestIds: [], blockedOnThreadWait: false, pendingBackgroundTasks: [] });
  }
  const texts = again ? [prompt, earlier, 'Check the links.', reply] : [prompt, reply];
  for (const [i, item] of read.items.entries()) {
    const runId = again && i < 2 ? first : receipt.run;
    Object.assign(item, { sourceThreadId: child, text: texts[i], runId });
  }
  return { task, thread: read };
}
