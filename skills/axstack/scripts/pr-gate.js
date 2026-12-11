#!/usr/bin/env bun
const builtinStops = [
  '**/migrations/**', '**/migration/**', '**/*migration*',
  '**/*auth*', '**/*secret*', '**/*.env', '**/*.env.*',
  '**/billing/**', '**/payment*/**', '**/wallet*/**', '**/swap*/**', '**/bridge*/**',
  '**/prod/**', '**/production/**', '**/*.prod.*', '**/deploy/prod*',
];

export const matchGlob = (pattern, path) => new Bun.Glob(pattern).match(path);
const fact = (status, evidence) => ({ status, evidence });
const noMetadata = () => fact('n/a', { reason: 'no --pr-file supplied' });
const list = value => value.split(',').map(item => item.trim()).filter(Boolean);

function stopPaths(paths, stops) {
  const patterns = [...new Set([...builtinStops, ...stops])];
  const matches = [];
  for (const path of paths) {
    const matched = patterns.filter(pattern => matchGlob(pattern, path));
    if (matched.length) matches.push({ path, patterns: matched });
  }
  return fact(matches.length ? 'fail' : 'pass', { pathsChecked: paths.length, matches });
}

function scopeLock(paths, body) {
  if (body != null && typeof body !== 'string') return fact('unknown', { reason: 'invalid PR body' });
  const declarations = [];
  for (const [, comment] of (body ?? '').matchAll(/<!--([\s\S]*?)-->/g)) {
    const direct = /^\s*axstack-scope:\s*([\s\S]*)$/.exec(comment);
    if (direct) declarations.push(list(direct[1]));
    if (!/^\s*axstack-meta\b/.test(comment)) continue;
    const lines = comment.trim().slice('axstack-meta'.length).split(/\r?\n/);
    for (const [i, line] of lines.entries()) {
      const field = /^\s*scope:\s*(.*?)\s*$/.exec(line);
      if (!field) continue;
      const globs = list(field[1].replace(/^\[(.*)\]$/, '$1'));
      for (const next of lines.slice(i + 1)) {
        const item = /^\s*-\s+(.+?)\s*$/.exec(next);
        if (!item) break;
        globs.push(item[1]);
      }
      declarations.push(globs.map(glob => glob.replace(/^(["'])(.*)\1$/, '$2')));
    }
  }
  if (!declarations.length) return fact('n/a', { reason: 'no scope declared' });
  if (declarations.length > 1) return fact('unknown', { reason: 'multiple scope declarations' });
  const [scope] = declarations;
  const outOfScope = paths.filter(path => !scope.some(pattern => matchGlob(pattern, path)));
  return fact(outOfScope.length ? 'fail' : 'pass', { scope, outOfScope });
}

function headMatch(head, headRefOid) {
  if (!headRefOid) return fact('unknown', { head, reason: 'missing headRefOid' });
  return fact(head === headRefOid ? 'pass' : 'fail', { head, headRefOid });
}

function checkRuns(pr) {
  if (pr.truncated === true || !Array.isArray(pr.checks)) return fact('unknown', { reason: 'incomplete check list' });
  const blocking = [], incomplete = [];
  let successes = 0;
  for (const check of pr.checks) {
    const status = check?.status?.toUpperCase?.();
    const conclusion = check?.conclusion?.toUpperCase?.();
    if (!status || (status === 'COMPLETED' && !conclusion)) incomplete.push(check?.name ?? null);
    else if (status !== 'COMPLETED' || !['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(conclusion)) blocking.push(check);
    else if (conclusion === 'SUCCESS') successes++;
  }
  const evidence = { total: pr.checks.length, successes, blocking, incomplete };
  if (blocking.length) return fact('fail', evidence);
  if (incomplete.length) return fact('unknown', evidence);
  return fact(successes ? 'pass' : 'fail', evidence);
}

export function parseMarkers(body) {
  const reviews = [], authorLabs = [];
  for (const [, comment] of body.matchAll(/<!--([\s\S]*?)-->/g)) {
    const review = /^axstack-review\s+r=(\d+)\s+sha=([a-f\d]+)\s+lab=([\w.-]+)$/i.exec(comment.trim());
    if (review) reviews.push({ round: Number(review[1]), sha: review[2].toLowerCase(), lab: review[3].toLowerCase() });
    const author = /^axstack-author\s+labs=([\w.,\s-]+)$/i.exec(comment.trim());
    if (author) authorLabs.push(...list(author[1].toLowerCase()));
  }
  return { reviews, authorLabs };
}

function crossLabReview(pr, head, maxRounds) {
  if (pr.commentsTruncated === true) return fact('unknown', { reason: 'truncated comments' });
  const { unresolvedThreads = 0 } = pr;
  if (!Number.isSafeInteger(unresolvedThreads) || unresolvedThreads < 0) return fact('unknown', { reason: 'invalid unresolvedThreads' });
  if (unresolvedThreads > 0) return fact('fail', { unresolvedThreads });
  const authorLabs = pr.authorLabs ?? [];
  if (!Array.isArray(authorLabs) || !authorLabs.every(lab => typeof lab === 'string' && lab.trim())) {
    return fact('unknown', { reason: 'invalid authorLabs' });
  }
  const labs = new Set(authorLabs.map(lab => lab.trim().toLowerCase()));
  const reviews = [];
  for (const lab of parseMarkers(typeof pr.body === 'string' ? pr.body : '').authorLabs) labs.add(lab);
  for (const entries of [pr.comments, pr.reviews]) {
    if (entries === undefined) continue;
    if (!Array.isArray(entries)) return fact('unknown', { reason: 'invalid review list' });
    for (const entry of entries) {
      const body = typeof entry === 'string' ? entry : entry?.body;
      if (typeof body !== 'string') return fact('unknown', { reason: 'missing comment or review body' });
      const markers = parseMarkers(body);
      for (const lab of markers.authorLabs) labs.add(lab);
      reviews.push(...markers.reviews);
    }
  }
  const evidence = { head, maxRounds, authorLabs: [...labs], reviews, unresolvedThreads };
  if (!reviews.length) return fact('unknown', evidence);
  const current = reviews.filter(({ sha }) => sha.length >= 7 && head.startsWith(sha));
  if (!current.length) return fact('fail', { ...evidence, reason: 'no review at head' });
  const conflicts = current.filter(({ round, lab }) => round < 1 || round > maxRounds || labs.has(lab));
  return fact(conflicts.length ? 'fail' : 'pass', { ...evidence, conflicts });
}

/** Evaluate one resolved Git comparison and its optional saved PR metadata. */
export function evaluatePrGate({ paths, head, pr = null, stops = [], security = false }) {
  const stopped = stopPaths(paths, stops);
  const maxRounds = security || stopped.status === 'fail' ? 3 : 2;
  const terms = {
    'stop-paths': stopped,
    'scope-lock': pr ? scopeLock(paths, pr.body) : noMetadata(),
    'head-match': pr ? headMatch(head, pr.headRefOid) : noMetadata(),
    checks: pr ? checkRuns(pr) : noMetadata(),
    'cross-lab-review': pr ? crossLabReview(pr, head, maxRounds) : noMetadata(),
  };
  const summary = { pass: 0, fail: 0, unknown: 0, na: 0 };
  for (const { status } of Object.values(terms)) summary[status === 'n/a' ? 'na' : status]++;
  return { terms, summary };
}
