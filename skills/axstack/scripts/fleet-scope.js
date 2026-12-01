// Explicit artifact authority, separate from repository engineering authority.
const sourceRoles = ['axstack-research-requirements', 'axstack-research-code', 'axstack-research-code-sol',
  'axstack-explore-execution', 'axstack-explore-execution-sol',
  'axstack-research-web', 'axstack-research-web-sol', 'axstack-diligence'];
const neonResearchRoles = ['axstack-research-code-neon', 'axstack-research-code-neon-high',
  'axstack-research-web-neon', 'axstack-research-web-neon-high'];
const articleRoles = ['axstack-explainer', 'axstack-explainer-review', 'axstack-ui-verifier', 'axstack-ui-verifier-sonnet'];
const brainstormRoles = ['axstack-advisor-codex', 'axstack-advisor-claude', 'axstack-arena-candidate-opus',
  'axstack-arena-candidate-neon', 'axstack-arena-judge-neon', 'axstack-escalation-fable', 'axstack-arena-judge-astra'];
const auditRoles = ['axstack-auditor', 'axstack-auditor-sol'];
const workflowRoles = {
  research: [...sourceRoles, ...neonResearchRoles, ...auditRoles],
  explain: [...sourceRoles, ...articleRoles, ...auditRoles],
  publish: [...sourceRoles, ...articleRoles, ...auditRoles],
  brainstorm: [...brainstormRoles, ...auditRoles],
  align: ['axstack-advisor-codex', 'axstack-advisor-claude', 'axstack-advisor-neon', ...auditRoles],
  improve: ['axstack-research-code', 'axstack-research-code-sol', 'axstack-ui-verifier',
    'axstack-ui-verifier-sonnet', ...auditRoles],
  audit: auditRoles,
  advice: ['axstack-advisor-codex', 'axstack-advisor-claude', 'axstack-advisor-neon', 'axstack-escalation-fable'],
};
export const isArtifact = (request) => request?.scope?.kind === 'local-artifact';
const path = (value) => typeof value === 'string' && value.startsWith('/') && value !== '/'
  && !/[\s\x00-\x1f\x7f]/.test(value) && !value.slice(1).split('/').some((v) => ['', '.', '..'].includes(v));
export const inside = (value, root) => path(value) && path(root) && value.startsWith(`${root}/`);
// Segment-boundary overlap: /run/a1 never overlaps /run/a10.
export const overlaps = (a, b) => a === b || inside(a, b) || inside(b, a);
/** An absolute path without its trailing slash, or null when relative or not canonical (., .., //). */
export function normalizePath(value) {
  const trimmed = typeof value === 'string' && value.length > 1 ? value.replace(/\/$/, '') : value;
  return path(trimmed) ? trimmed : null;
}

export function validScope(request) {
  const s = request.scope;
  if (s === undefined) return typeof request.repositoryId === 'string' && request.repositoryId.trim().length > 0;
  if (s?.kind === 'repository') return typeof request.repositoryId === 'string' && request.repositoryId.trim().length > 0;
  if (!isArtifact(request) || request.repositoryId !== null || request.role !== 'reader'
    || typeof s.workflow !== 'string' || !Object.hasOwn(workflowRoles, s.workflow) || !workflowRoles[s.workflow].includes(s.roleId)
    || ![s.environmentId, s.projectId].every((v) => typeof v === 'string' && v.trim().length > 0)
    || !inside(s.artifactRoot, s.workspaceRoot) || !inside(s.evidenceRoot, s.workspaceRoot)
    || overlaps(s.artifactRoot, s.evidenceRoot) || !Array.isArray(s.reservedRoots)
    || s.reservedRoots.some((root) => !path(root) || overlaps(root, s.artifactRoot) || overlaps(root, s.evidenceRoot))) return false;
  return true;
}
