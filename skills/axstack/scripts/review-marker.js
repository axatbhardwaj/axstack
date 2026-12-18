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

export function reviewHistory(pr) {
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

export function fullReview(pr, scope, reviewedPatch) {
  if (!pr) return fact('unknown', { reason: 'missing PR snapshot' });
  if (!scope?.digest) return fact('unknown', { reason: 'no unique review scope', bases: scope?.bases });
  const { base, head, digest } = scope;
  const { baseRefOid } = pr;
  if (typeof baseRefOid !== 'string' || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(baseRefOid)) {
    return fact('unknown', { reason: 'missing or invalid baseRefOid' });
  }
  if (baseRefOid.toLowerCase() !== base) return fact('fail', { reason: 'forge base mismatch', baseRefOid, base });
  const history = reviewHistory(pr);
  if (history.status) return history;
  const { labs, reviews, highestRound } = history;
  if (!labs.size || !reviews.length) {
    return fact('unknown', { reason: !labs.size ? 'missing author labs' : 'missing review markers' });
  }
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
  const pass = markers.some(marker => !marker.reasons.length);
  return fact(pass ? 'pass' : 'fail', { base, head, digest, highestRound, markers });
}
