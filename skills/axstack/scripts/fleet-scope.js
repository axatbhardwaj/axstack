// Explicit artifact authority, separate from repository engineering authority.
import { canonical } from './fleet-config.js';

const sourceRoles = ['axstack-research-requirements', 'axstack-research-code', 'axstack-research-code-sol',
  'axstack-explore-execution', 'axstack-explore-execution-sol',
  'axstack-research-web', 'axstack-research-web-sol', 'axstack-diligence'];
// Mixed Neon readers join Research only. Scout readers stay outside every artifact scope.
const neonReaders = ['axstack-research-code-neon', 'axstack-research-code-neon-high',
  'axstack-research-web-neon', 'axstack-research-web-neon-high'];
const articleRoles = ['axstack-explainer', 'axstack-explainer-review', 'axstack-ui-verifier', 'axstack-ui-verifier-sonnet'];
const brainstormRoles = ['axstack-advisor-codex', 'axstack-advisor-claude', 'axstack-arena-candidate-opus',
  'axstack-arena-candidate-neon', 'axstack-arena-judge-opus', 'axstack-escalation-fable', 'axstack-arena-judge-astra'];
const auditRoles = ['axstack-auditor', 'axstack-auditor-sol'];
const workflowRoles = {
  research: [...sourceRoles, ...neonReaders, ...auditRoles],
  explain: [...sourceRoles, ...articleRoles, ...auditRoles],
  publish: [...sourceRoles, ...articleRoles, ...auditRoles],
  brainstorm: [...brainstormRoles, ...auditRoles],
  align: ['axstack-advisor-codex', 'axstack-advisor-claude', ...auditRoles],
  improve: ['axstack-research-code', 'axstack-research-code-sol', 'axstack-ui-verifier',
    'axstack-ui-verifier-sonnet', ...auditRoles],
  audit: auditRoles,
  advice: ['axstack-advisor-codex', 'axstack-advisor-claude', 'axstack-escalation-fable'],
};
// Retired Grok seats keep only their original workflows, for runs pinned before retirement.
const retiredRoles = { 'axstack-research-x': ['research', 'explain', 'publish'],
  'axstack-arena-candidate-grok': ['brainstorm'] };
export const grokRetiredIn = '0.90.0';
export const isArtifact = (request) => request?.scope?.kind === 'local-artifact';
const path = (value) => typeof value === 'string' && value.startsWith('/') && value !== '/'
  && !/[\s\x00-\x1f\x7f]/.test(value) && !value.slice(1).split('/').some((v) => ['', '.', '..'].includes(v));
export const inside = (value, root) => path(value) && path(root) && value.startsWith(`${root}/`);
const overlaps = (a, b) => a === b || inside(a, b) || inside(b, a);
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const semver = (value) => /^(\d+)\.(\d+)\.(\d+)$/.exec(value ?? '')?.slice(1).map(Number);
const before = (value, limit) => {
  const [a, b] = [semver(value), semver(limit)];
  const i = a ? a.findIndex((v, k) => v !== b[k]) : -1;
  return Boolean(a) && i >= 0 && a[i] < b[i];
};

export const isRetired = (roleId) => Object.hasOwn(retiredRoles, roleId);

// A legacy record names its original workflow, pre-retirement version, run identity,
// pinned snapshot digest, pending request and exact binding. Scope roots are checked by callers.
export function validLegacy(l, roleId, binding) {
  return l !== null && typeof l === 'object' && !Array.isArray(l)
    && isRetired(roleId) && retiredRoles[roleId].includes(l.workflow) && l.roleId === roleId
    && before(l.axstackVersion, grokRetiredIn)
    && typeof l.runId === 'string' && /^\d{8}-[a-z0-9-]+$/.test(l.runId)
    && path(l.runRoot) && l.runRoot.endsWith(`/${l.runId}`)
    && /^[a-f0-9]{64}$/.test(l.rolesSnapshotDigest ?? '') && text(l.clientRequestId)
    && canonical(l.binding) === canonical(binding);
}

// Convert an original run's v0.89.0 evidence into its legacy record: the progress.md Runtime line
// (installed version), the Pending line naming this dispatch exactly once by clientRequestId or
// by run-relative path, and that dispatch's saved requested native arguments (role-labelled
// title, clientRequestId, target). Missing, ambiguous or cross-role evidence gives null.
export function legacyFromRun({ runRoot, progressText, rolesText, roleId, workflow, dispatchPath, requested, binding }) {
  const lines = (name) => (progressText ?? '').split('\n').filter((line) => line.startsWith(`${name}:`));
  const [runtime, pending] = [lines('Runtime'), lines('Pending')];
  const versions = runtime.length === 1
    ? [...new Set([...runtime[0].matchAll(/\bAxstack\s+v?(\d+\.\d+\.\d+)\b/g)].map((m) => m[1]))] : [];
  const id = requested?.clientRequestId;
  const tokens = pending.length === 1 ? pending[0].slice('Pending:'.length).split(/[\s,;+|()]+/) : [];
  const named = tokens.filter((t) => t === id || (inside(dispatchPath, runRoot) && t === dispatchPath.slice(runRoot.length + 1)));
  const labels = typeof requested?.title === 'string' ? requested.title.split(/[^a-z0-9-]+/).filter(isRetired) : [];
  const target = requested?.target ?? requested?.modelSelection;
  const asked = Array.isArray(target?.options) && {
    providerInstanceId: target.providerInstanceId ?? target.instanceId, model: target.model,
    options: Object.fromEntries(target.options.map((o) => [o?.id, o?.value])) };
  if (!path(runRoot) || !inside(dispatchPath, runRoot) || versions.length !== 1 || named.length !== 1
    || typeof rolesText !== 'string' || !text(id) || labels.length !== 1 || labels[0] !== roleId
    || canonical(asked) !== canonical(binding)) {
    return null;
  }
  return { runId: runRoot.slice(runRoot.lastIndexOf('/') + 1), runRoot, axstackVersion: versions[0], workflow, roleId,
    rolesSnapshotDigest: new Bun.CryptoHasher('sha256').update(rolesText).digest('hex'), clientRequestId: id, binding };
}

// The original run resumes its own pending dispatch inside its own run root.
// An old role ID or copied snapshot supplied to another run never satisfies this.
function legacyRun(request) {
  const s = request.scope;
  const l = s.legacy;
  return validLegacy(l, s.roleId, { providerInstanceId: request.providerInstanceId,
    model: request.model, options: request.options })
    && l.workflow === s.workflow && inside(l.runRoot, s.workspaceRoot)
    && inside(s.artifactRoot, l.runRoot) && inside(s.evidenceRoot, l.runRoot);
}

// Bind a legacy dispatch to the exact pinned roles bytes it resolves from.
export function legacySnapshotTerm(request, rolesText) {
  const expected = request?.scope?.legacy?.rolesSnapshotDigest;
  if (!isArtifact(request) || expected === undefined) return { code: 'legacy-snapshot', state: 'n/a', evidence: null };
  if (typeof rolesText !== 'string') return { code: 'legacy-snapshot', state: 'unknown', evidence: { expected } };
  const observed = new Bun.CryptoHasher('sha256').update(rolesText).digest('hex');
  return { code: 'legacy-snapshot', state: observed === expected ? 'pass' : 'fail', evidence: { expected, observed } };
}

export function validScope(request) {
  const s = request.scope;
  if (s === undefined) return typeof request.repositoryId === 'string' && request.repositoryId.trim().length > 0;
  if (s?.kind === 'repository') return typeof request.repositoryId === 'string' && request.repositoryId.trim().length > 0;
  if (!isArtifact(request) || request.repositoryId !== null || request.role !== 'reader'
    || typeof s.workflow !== 'string' || !Object.hasOwn(workflowRoles, s.workflow)
    || !(s.legacy === undefined ? workflowRoles[s.workflow].includes(s.roleId) : legacyRun(request))
    || ![s.environmentId, s.projectId].every((v) => typeof v === 'string' && v.trim().length > 0)
    || !inside(s.artifactRoot, s.workspaceRoot) || !inside(s.evidenceRoot, s.workspaceRoot)
    || overlaps(s.artifactRoot, s.evidenceRoot) || !Array.isArray(s.reservedRoots)
    || s.reservedRoots.some((root) => !path(root) || overlaps(root, s.artifactRoot) || overlaps(root, s.evidenceRoot))) return false;
  return true;
}
