// Reads the markers that older Axstack versions left on pull requests. Nothing writes them now. Remove this
// reader once no open own PR was created before MARKER_CUTOFF.
import { privateReviews } from './private-review.js';

export const MARKER_CUTOFF = '2027-01-01T00:00:00Z';
const CUTOFF = Date.parse(MARKER_CUTOFF);
// Only a real UTC time counts, because Date.parse also accepts text such as "0" or 30 February.
function createdTime(value) {
  const time = typeof value === 'string' && value.endsWith('Z') ? Date.parse(value) : NaN;
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.replace(/(?:\.\d+)?Z$/, '') ? time : null;
}
const fact = (status, evidence) => ({ status, evidence });
export function parseMarkers(body) {
  const reviews = [], authorLabs = [];
  for (const [, comment] of body.matchAll(/<!--([\s\S]*?)-->/g)) {
    const review = /^axstack-review\s+r=(\d+)\s+sha=([a-f\d]+)\s+lab=([\w.-]+)(?:\s+base=(\S+))?(?:\s+scope=(\S+))?(?:\s+digest=(\S+))?$/i.exec(comment.trim());
    if (review) {
      const [, round, sha, lab, base, scope, digest] = review;
      reviews.push({ round: Number(round), sha: sha.toLowerCase(), lab: lab.toLowerCase(),
        ...(base && { base: base.toLowerCase() }), ...(scope && { scope: scope.toLowerCase() }),
        ...(digest && { digest: digest.toLowerCase() }) });
    }
    const author = /^axstack-author\s+labs=([\w.,\s-]+)$/i.exec(comment.trim());
    if (author) authorLabs.push(...author[1].toLowerCase().split(',').map(lab => lab.trim()).filter(Boolean));
  }
  return { reviews, authorLabs };
}

/** The one source of reviews for every gate term: private evidence, or markers on an older PR. */
export function reviewHistory(pr, evidence, scope) {
  const created = createdTime(pr.createdAt);
  if (created === null) return fact('unknown', { reason: 'createdAt is missing or not a UTC time' });
  if (!Object.hasOwn(evidence ?? {}, 'reviewRuns')) {
    return created < CUTOFF ? markerHistory(pr)
      : fact('unknown', { reason: `markers count only on a PR created before ${MARKER_CUTOFF}; use receipts and reviewRuns` });
  }
  if (!scope?.digest) return fact('unknown', { reason: 'no unique review scope', bases: scope?.bases });
  const texts = everyText(pr);
  if (!texts) return fact('unknown', { reason: 'private evidence needs the PR body and complete, valid comments and reviews' });
  // Text on a newer PR is never read for markers, because anyone could then change the outcome.
  const old = created < CUTOFF ? texts.map(parseMarkers) : [];
  const found = privateReviews(pr, evidence, scope, old.flatMap(({ authorLabs }) => authorLabs));
  const highest = Math.max(0, ...old.flatMap(({ reviews }) => reviews.map(({ round }) => round)));
  if (found.status || highest < found.highestRound) return found;
  return fact('fail', { reason: `private round ${found.highestRound} must be higher than marker round ${highest}` });
}

const STATES = ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'];
/** The body and every comment and review text whatever its state, or null when any of them is missing or malformed. */
function everyText(pr) {
  const { body, comments, reviews } = pr;
  const complete = Array.isArray(comments) && Array.isArray(reviews) && [pr.commentsTruncated, pr.reviewsTruncated, pr.truncated ?? false].every(cut => cut === false);
  if (!complete || !reviews.every(review => STATES.includes(review?.state))) return null;
  const texts = [body, ...[...comments, ...reviews].map(entry => entry?.body)];
  return texts.every(text => typeof text === 'string') ? texts : null;
}

function markerHistory(pr) {
  if (pr.reviewsTruncated === true || pr.commentsTruncated === true || pr.truncated === true) {
    return fact('unknown', { reason: 'incomplete review or comment list' });
  }
  const authorLabs = pr.authorLabs ?? [];
  if (!Array.isArray(authorLabs) || !authorLabs.every(lab => typeof lab === 'string' && lab.trim())) {
    return fact('unknown', { reason: 'invalid authorLabs' });
  }
  const labs = new Set(authorLabs.map(lab => lab.trim().toLowerCase()));
  const reviews = [];
  for (const lab of parseMarkers(typeof pr.body === 'string' ? pr.body : '').authorLabs) labs.add(lab);
  for (const field of ['comments', 'reviews']) {
    const entries = pr[field];
    if (entries === undefined) continue;
    if (!Array.isArray(entries)) return fact('unknown', { reason: 'invalid review list' });
    for (const entry of entries) {
      const body = typeof entry === 'string' ? entry : entry?.body;
      const markers = parseMarkers(typeof body === 'string' ? body : '');
      for (const lab of markers.authorLabs) labs.add(lab);
      const state = field === 'reviews' ? entry?.state : undefined;
      if (state !== undefined && !['APPROVED', 'COMMENTED'].includes(state)) continue;
      if (typeof body !== 'string') return fact('unknown', { reason: 'missing comment or review body' });
      reviews.push(...markers.reviews);
    }
  }
  const highestRound = reviews.reduce((max, review) => Math.max(max, review.round), 0);
  return { labs, reviews, highestRound };
}

export function fullReview(pr, scope, reviewedPatch, evidence) {
  if (!pr) return fact('unknown', { reason: 'missing PR snapshot' });
  if (!scope?.digest) return fact('unknown', { reason: 'no unique review scope', bases: scope?.bases });
  const { base, head, digest } = scope;
  const { baseRefOid } = pr;
  if (typeof baseRefOid !== 'string' || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(baseRefOid)) {
    return fact('unknown', { reason: 'missing or invalid baseRefOid' });
  }
  if (baseRefOid.toLowerCase() !== base) return fact('fail', { reason: 'forge base mismatch', baseRefOid, base });
  const history = reviewHistory(pr, evidence, scope);
  if (history.status) return history;
  const { labs, reviews, highestRound, required = 1, problems, unknownT3Fields } = history;
  if (!labs.size) return fact('unknown', { reason: 'missing author labs' });
  if (!reviews.length && !problems) return fact('unknown', { reason: 'missing review evidence' });
  const markers = reviews.map(marker => {
    const reasons = [];
    if (!Number.isSafeInteger(marker.round) || marker.round < 1 || marker.round !== highestRound) reasons.push('round');
    if (marker.sha !== head) reasons.push('head');
    const reviewed = marker.base !== base && marker.sha === head && reviewedPatch?.(marker.base);
    const patchEquivalent = reviewed?.identical && reviewed.digest === marker.digest;
    if (marker.base !== base && !patchEquivalent) reasons.push('base');
    if (marker.scope !== 'full') reasons.push('scope');
    if (marker.digest !== digest && !patchEquivalent) reasons.push('digest');
    if (labs.has(marker.lab)) reasons.push('author lab');
    return { ...marker, reasons, ...(patchEquivalent && { patchEquivalent }) };
  });
  const approving = new Set(markers.filter(marker => !marker.reasons.length).map(marker => marker.lab));
  return fact(approving.size >= required ? 'pass' : 'fail', { base, head, digest, highestRound, markers, ...(problems && { problems, unknownT3Fields }) });
}
