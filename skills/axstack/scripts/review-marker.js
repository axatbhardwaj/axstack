const fact = (status, evidence) => ({ status, evidence });
export function parseMarkers(body) {
  const reviews = [], authorLabs = [];
  for (const [, comment] of body.matchAll(/<!--([\s\S]*?)-->/g)) {
    const review = /^axstack-review\s+r=(\d+)\s+sha=([a-f\d]+)\s+lab=([\w.-]+)$/i.exec(comment.trim());
    if (review) reviews.push({ round: Number(review[1]), sha: review[2].toLowerCase(), lab: review[3].toLowerCase() });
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

export function fullReview() {
  return fact('unknown', { reason: 'missing review proof' });
}
