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
  const same = (a, b) => a === b;
  const checkout = s.environmentId === t.environmentId ? pair(s.checkouts, t.checkouts, same) : undefined;
  if (checkout !== undefined) return { reason: 'checkout', evidence: checkout };
  const pr = pair(s.prs, t.prs, (a, b) => a.pr === b.pr);
  if (pr) return { reason: 'pr', evidence: `#${pr.pr}` };
  const branch = pair(s.branches, t.branches, same);
  if (branch !== undefined) return { reason: 'branch', evidence: branch };
  const issue = pair(s.issues, t.issues, same);
  if (issue !== undefined) return { reason: 'issue', evidence: issue };
  const scoped = (x) => x.repoWide || x.paths.length > 0 || x.sharedPaths.length > 0;
  if ((s.repoWide && scoped(t)) || (t.repoWide && scoped(s))) return { reason: 'repo-wide', evidence: 'repo-wide scope' };
  const path = pair(s.paths, t.paths, overlap);
  if (path !== undefined) return { reason: 'path', evidence: path };
  const shared = sharedClash(s, t) ?? sharedClash(t, s);
  return shared ? { reason: 'shared-path', evidence: shared } : null;
}
