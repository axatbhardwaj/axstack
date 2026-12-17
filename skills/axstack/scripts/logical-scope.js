import { HAIKU_EFFORTS } from './model-binding.js';
import { modelSpec } from './quota-pick.js';

const pinned = modelSpec('haiku');

export const HELP = `Record evidence.logicalScope from the maintenance sweeper for this review packet:
  {digest, run, status, provider, model, verdict, splitPoints, reason}.
Only a completed ${pinned.provider}/${pinned.model} (${HAIKU_EFFORTS[0]}) run with a
matching digest and verdict "one" passes. A stale digest or "split" fails.
Missing or invalid evidence holds Ready while Draft can continue.`;

export const BRIEF = `Use the intent, diff stat and ownership to decide whether the changes serve one deliverable.
Return only JSON with verdict ("one" or "split"), splitPoints (array of strings) and reason (string).
For "split", name concrete paths or commits for each separate deliverable in splitPoints,
so that the driver can separate the work. For "one", return an empty array.`;

const nonblank = value => typeof value === 'string' && value.trim().length > 0;

export function logicalScope({ result, digest }) {
  const unknown = issue => ({
    status: 'unknown',
    evidence: { issue, hold: 'Ready held. Draft can continue.' },
  });
  if (!result || typeof result !== 'object' || Array.isArray(result)) return unknown('Missing sweeper result');

  const { digest: recorded, run, status, provider, model, verdict, splitPoints, reason } = result;
  const evidence = { digest: recorded, run, status, provider, model, verdict, splitPoints, reason };
  const stale = nonblank(digest) && nonblank(recorded) && recorded !== digest;
  if (stale) return { status: 'fail', evidence: { ...evidence, expectedDigest: digest } };
  if (verdict === 'split') return { status: 'fail', evidence };
  if (!nonblank(digest) || !nonblank(recorded)) return unknown('Missing packet digest');
  if (status !== 'completed' || !nonblank(run)) return unknown('Missing completed sweeper run');
  if (provider !== pinned.provider || model !== pinned.model) return unknown('Missing pinned sweeper binding');
  if (verdict !== 'one') return unknown('Invalid sweeper verdict');
  return { status: 'pass', evidence };
}
