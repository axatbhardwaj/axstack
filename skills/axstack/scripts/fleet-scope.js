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
// pinned snapshot digest, pending request and exact binding.
export function validLegacy(l, roleId, binding) {
  return l !== null && typeof l === 'object' && !Array.isArray(l)
    && isRetired(roleId) && retiredRoles[roleId].includes(l.workflow) && l.roleId === roleId
    && before(l.axstackVersion, grokRetiredIn)
    && typeof l.runId === 'string' && /^\d{8}-[a-z0-9-]+$/.test(l.runId)
    && path(l.runRoot) && l.runRoot.endsWith(`/${l.runId}`)
    && /^[a-f0-9]{64}$/.test(l.rolesSnapshotDigest ?? '') && text(l.clientRequestId)
    && canonical(l.binding) === canonical(binding);
}

// Native fields a resumed dispatch must reproduce from its original saved plan and request.
export const legacyNativeFields = ['target', 'modelSelection', 'runtimeMode', 'isolation', 'environmentId',
  'projectId', 'delegatedFrom'];

// Convert an original run's v0.89.0 evidence into its legacy grant. Inputs are real paths and parsed
// JSON: progress.md (one installed version; Pending names this request once by clientRequestId or
// run-relative pointer), the saved dispatch-plan report (role, kind, snapshot and catalog pointers,
// and the No-project artifactScope that alone records a workflow) and the requested native arguments.
// Both saved files must equal the emitted native fields. Missing or mismatched evidence gives null.
export function legacyFromRun({ runRoot, progressText, roleId, kind, rolesPath, rolesText, capabilitiesPath,
  planPath, report, reportRoles, reportCapabilities, dispatchPath, requested, emitted, binding }) {
  const lines = (name) => (progressText ?? '').split('\n').filter((line) => line.startsWith(`${name}:`));
  const [runtime, pending] = [lines('Runtime'), lines('Pending')];
  const versions = runtime.length === 1
    ? [...new Set([...runtime[0].matchAll(/\bAxstack\s+v?(\d+\.\d+\.\d+)\b/g)].map((m) => m[1]))] : [];
  const id = requested?.clientRequestId;
  const tokens = pending.length === 1 ? pending[0].slice('Pending:'.length).split(/[\s,;+|()]+/) : [];
  const named = tokens.filter((t) => t === id || (inside(dispatchPath, runRoot) && t === dispatchPath.slice(runRoot.length + 1)));
  const labels = typeof requested?.title === 'string' ? requested.title.split(/[^a-z0-9-]+/).filter(isRetired) : [];
  const scope = report?.artifactScope ?? null;
  const reproduced = legacyNativeFields.every((field) => canonical(report?.[field]) === canonical(emitted[field])
    && canonical(requested?.[field]) === canonical(emitted[field]));
  if (!path(runRoot) || ![rolesPath, capabilitiesPath, planPath, dispatchPath].every((p) => inside(p, runRoot))
    || versions.length !== 1 || named.length !== 1 || typeof rolesText !== 'string' || !text(id)
    || labels.length !== 1 || labels[0] !== roleId || report?.inputs?.role !== roleId || report.inputs.kind !== kind
    || reportRoles !== rolesPath || reportCapabilities !== capabilitiesPath || !reproduced
    || scope?.roleId !== roleId || typeof scope.workflow !== 'string') {
    return null;
  }
  return { scope, title: requested.title, record: { runId: runRoot.slice(runRoot.lastIndexOf('/') + 1), runRoot,
    axstackVersion: versions[0], workflow: scope.workflow, roleId,
    rolesSnapshotDigest: new Bun.CryptoHasher('sha256').update(rolesText).digest('hex'), clientRequestId: id, binding } };
}

// The original run resumes its own pending dispatch. v0.89.0 kept a No-project run record either
// nested in the workspace or in private host state beside it, with attempt roots in the workspace;
// the saved plan report joins those roots. The record must never sit inside an attempt root.
// An old role ID or copied snapshot supplied to another run never satisfies this.
const owns = (root, path) => path === root || inside(path, root);
function legacyRun(request) {
  const s = request.scope;
  const l = s.legacy;
  return validLegacy(l, s.roleId, { providerInstanceId: request.providerInstanceId,
    model: request.model, options: request.options })
    && l.workflow === s.workflow && !owns(s.artifactRoot, l.runRoot) && !owns(s.evidenceRoot, l.runRoot);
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
