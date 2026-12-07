// Pure, zero-I/O claim scope comparison shared by scope-claim.js and Coordinator fences.
// A side is { environmentId?, checkouts, prs: [{pr, headBranch}], branches, issues, repoWide, paths, sharedPaths, watching }.
export const overlap = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

export const normRepositoryId = (raw) => {
  const v = raw.toLowerCase().replace(/\.git$/, '');
  return /^[^/]+\/[^/]+$/.test(v) ? `github.com/${v}` : v;
};

const list = (v) => v ?? [];
// A watching side keeps its checkout, pr, branch and issue selectors but holds no path scope.
function view(x) {
  const watching = !!x.watching;
  return { environmentId: x.environmentId, checkouts: list(x.checkouts), prs: list(x.prs), branches: list(x.branches),
    issues: list(x.issues), repoWide: !watching && !!x.repoWide, paths: watching ? [] : list(x.paths),
    sharedPaths: watching ? [] : list(x.sharedPaths) };
}
const pair = (as, bs, same) => as.find((a) => bs.some((b) => same(a, b)));
// A shared file is exempt only when the other side shares the exact same file; anything else it overlaps conflicts.
function sharedClash(s, t) {
  for (const p of s.sharedPaths) {
    const q = t.paths.find((x) => overlap(p, x)) ?? t.sharedPaths.find((x) => x !== p && overlap(p, x));
    if (q !== undefined) return `${p} vs ${q}`;
  }
  return null;
}

// Returns null or { reason, evidence }; the verdict is the same in both operand orders.
export function scopeConflict(left, right) {
  const s = view(left), t = view(right);
  let hit;
  if (s.environmentId === t.environmentId && (hit = pair(s.checkouts, t.checkouts, (a, b) => a === b)) !== undefined) {
    return { reason: 'checkout', evidence: hit };
  }
  if ((hit = pair(s.prs, t.prs, (a, b) => a.pr === b.pr))) return { reason: 'pr', evidence: `#${hit.pr}` };
  if ((hit = pair(s.branches, t.branches, (a, b) => a === b)) !== undefined) return { reason: 'branch', evidence: hit };
  if ((hit = pair(s.issues, t.issues, (a, b) => a === b)) !== undefined) return { reason: 'issue', evidence: hit };
  const scoped = (x) => x.repoWide || x.paths.length > 0 || x.sharedPaths.length > 0;
  if ((s.repoWide && scoped(t)) || (t.repoWide && scoped(s))) return { reason: 'repo-wide', evidence: 'repo-wide scope' };
  if ((hit = pair(s.paths, t.paths, overlap)) !== undefined) return { reason: 'path', evidence: hit };
  hit = sharedClash(s, t) ?? sharedClash(t, s);
  return hit ? { reason: 'shared-path', evidence: hit } : null;
}
