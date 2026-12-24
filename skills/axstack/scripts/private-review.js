// Private review evidence: two receipts and the saved T3 reads of the two runs that returned them.
// Pure checks only. Nothing here is stored, so the driver counts rounds from its own T3 history.
import { labOf, REVIEWER_MODELS } from './quota-pick.js';
import { reviewerRun } from './review-read.js';
import { ticketDigest } from './scope-audit.js';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const unknown = reason => ({ status: 'unknown', evidence: { reason } });

/** The lab that a lab name or model ID belongs to, or null. */
export const labName = value => {
  try {
    return labOf(value);
  } catch {
    return null;
  }
};

/** The line that the driver puts in both launch prompts. */
export const bindingLine = ({ round, base, head, digest }) =>
  `Axstack-Review: round=${round} base=${base} head=${head} digest=${digest}`;

/** The line that ends a reviewer's final message. The run is left out, because T3 states it, and key order does not matter. */
export function receiptLine(receipt) {
  const { run: _run, ...judged } = receipt;
  return `Receipt-SHA256: ${ticketDigest(judged)}`;
}

/** The only line that starts with this prefix, or null when there is none or more than one. */
function onlyLine(text, prefix) {
  const lines = text.split('\n').map(line => line.trim()).filter(line => line.startsWith(prefix));
  return lines.length === 1 ? lines[0] : null;
}

/** Everything that keeps this receipt from being the approval of this T3 run for this revision. */
function seatProblems(receipt, run, scope) {
  const problems = [];
  if (receipt.digest !== scope.digest) problems.push('the receipt is for another digest');
  if (receipt.verdict !== 'APPROVE') problems.push('the receipt does not approve');
  if (receipt.run !== run.runId) problems.push('the receipt names another run');
  if (labName(receipt.lab) !== labName(run.model)) problems.push('the receipt names another lab');
  if (!REVIEWER_MODELS.includes(run.model)) problems.push(`${run.model} is not one of ${REVIEWER_MODELS.join(', ')}`);
  if (onlyLine(run.prompt, 'Axstack-Review:') !== bindingLine({ ...scope, round: receipt.round })) {
    problems.push('the prompt was not bound to this round and revision');
  }
  // The line must also end the reply, because a later remark may withdraw the approval it quotes.
  const line = receiptLine(receipt), last = run.result.trimEnd().split('\n').at(-1).trim();
  if (onlyLine(run.result, 'Receipt-SHA256:') !== line || last !== line) problems.push('the run returned another receipt');
  return problems;
}

/** What keeps two finished runs from being one pair of independent reviews. */
function pairProblems(receipts, runs) {
  const repeated = values => values[0] === values[1];
  const problems = [];
  if (repeated(runs.map(run => run.runId)) || repeated(runs.map(run => run.childThreadId))) problems.push('both receipts use one reviewer');
  if (repeated(runs.map(run => labName(run.model)))) problems.push('both receipts use one lab');
  if (!repeated(receipts.map(receipt => receipt.round))) problems.push('the receipts name different rounds');
  return problems;
}

/**
 * Turn private evidence into the reviews that the gate judges. Only approvals that T3 confirms for exactly this
 * base, head and digest are listed. The gate itself refuses author labs and invalid rounds, as it does for
 * markers. formerLabs are author labs that an older PR still names itself.
 */
export function privateReviews(pr, { reviewRuns, receipts }, scope, formerLabs = []) {
  if (!Array.isArray(pr.authorLabs) || !pr.authorLabs.length) return unknown('missing author labs');
  const authors = [...pr.authorLabs, ...formerLabs]
    .map(lab => labName(typeof lab === 'string' ? lab.trim().toLowerCase() : lab));
  if (authors.includes(null)) return unknown('invalid authorLabs');
  if (![receipts, reviewRuns].every(list => Array.isArray(list) && list.length === 2 && list.every(object))) {
    return unknown('private reviews need two receipts and two reviewRuns in the same order');
  }
  const runs = reviewRuns.map(reviewerRun);
  const unread = runs.find(run => run.reason);
  if (unread) return unknown(`reviewRuns: ${unread.reason}`);

  const shared = pairProblems(receipts, runs);
  const problems = runs.map((run, i) => [...seatProblems(receipts[i], run, scope), ...shared]);
  const { base, head, digest } = scope;
  const reviews = runs.map((run, i) => ({ round: receipts[i].round, sha: head, lab: labName(run.model), base, scope: 'full', digest }))
    .filter((_, i) => !problems[i].length);
  return { labs: new Set(authors), reviews, highestRound: receipts[0].round, required: 2, problems,
    unknownT3Fields: [...new Set(runs.flatMap(run => run.unknown))] };
}
