import { HAIKU_EFFORTS } from './model-binding.js';
import { modelSpec } from './quota-pick.js';

const pinned = modelSpec('haiku');

export const HELP = `Record evidence.logicalScope from the maintenance sweeper for this review packet:
  {base, digest, run, status, provider, model, effort, verdict, splitPoints, reason}.
base is the full base SHA the digest came from, so that the verdict survives a moved base.
Only a completed ${pinned.provider}/${pinned.model} (${HAIKU_EFFORTS.join('/')}) run with a matching
digest, verdict "one", empty splitPoints and a reason passes. A stale digest or "split" fails.
Missing or invalid evidence holds Ready while Draft can continue.`;

export const BRIEF = `Use the intent, diff stat and ownership to decide whether the changes serve one deliverable.
Return only JSON with verdict ("one" or "split"), splitPoints (array of strings) and reason (string).
For "split", name concrete paths or commits for each separate deliverable in splitPoints,
so that the driver can separate the work. For "one", return an empty array.`;

const nonblank = value => typeof value === 'string' && value.trim().length > 0;

export function logicalScope({ result, digest }) {
  const hold = { hold: 'Ready held. Draft can continue.' };
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { status: 'unknown', evidence: { issue: 'Missing sweeper result', ...hold } };
  }

  const { digest: recorded, run, status, provider, model, effort, verdict, splitPoints, reason } = result;
  const evidence = { digest: recorded, run, status, provider, model, effort, verdict, splitPoints, reason };
  const unknown = issue => ({ status: 'unknown', evidence: { ...evidence, issue, ...hold } });
  const stale = nonblank(digest) && nonblank(recorded) && recorded !== digest;
  if (stale) return { status: 'fail', evidence: { ...evidence, expectedDigest: digest } };
  if (verdict === 'split') return { status: 'fail', evidence };
  if (status !== 'completed' || !nonblank(run)) return unknown('Missing completed sweeper run');
  if (!nonblank(digest) || !nonblank(recorded)) return unknown('Missing packet digest');
  if (provider !== pinned.provider || model !== pinned.model || !HAIKU_EFFORTS.includes(effort)) {
    return unknown('Missing pinned sweeper binding');
  }
  // A "one" verdict must match the brief, so a truncated or contradictory reply cannot pass.
  if (verdict !== 'one' || !Array.isArray(splitPoints) || splitPoints.length || !nonblank(reason)) {
    return unknown('Invalid sweeper verdict');
  }
  return { status: 'pass', evidence };
}
