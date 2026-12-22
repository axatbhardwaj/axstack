import { githubPrUrl, repoSlug, ticketId as ticketName } from './lib/strict-input.js';
import { evaluateScopeAudit } from './scope-audit.js';

const unknown = reason => ({ status: 'unknown', evidence: { reason } });
const text = value => typeof value === 'string' && value.trim() !== '' && value.isWellFormed();
const relative = path => text(path) && !path.includes('\\') && !path.includes('\0')
  && path.split('/').every(part => part && part !== '.' && part !== '..');
const list = (items, valid) => Array.isArray(items) && items.length > 0 && items.every(valid);

export const PROOF_KINDS = Object.freeze(['ui', 'ui-motion', 'web3', 'endpoint', 'bug-fix', 'background', 'migration',
  'provider', 'infra', 'no-visible-change']);
const proofFields = ['requirement', 'name', 'kinds', 'expected', 'reason', 'laterPr'];

// One closed grammar and one spelling per target, so that no alias of the current work can pass as another.
function laterTarget(value) {
  const link = typeof value === 'string' && /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:pull|issues)\/([1-9]\d{0,14})$/i.exec(value);
  // GitHub ignores case everywhere except in the route.
  if (link) return /\/(?:pull|issues)\/\d+$/.test(value) && repoSlug(link[1]) ? `${link[1]}#${link[2]}`.toLowerCase() : null;
  return ticketName(value)?.toLowerCase() ?? null;
}

// A ticket may also be named OWNER/REPO#N, which is how a link target is written here.
const shortLink = value => typeof value === 'string' && /^[^/\s]+\/[^/\s]+#[1-9]\d*$/.test(value) ? value.toLowerCase() : null;

function entryIssues(entry, ticketId) {
  const issues = Object.keys(entry).filter(key => !proofFields.includes(key))
    .map(key => `unknown field ${JSON.stringify(key)}`);
  for (const key of ['name', 'expected']) {
    if (!text(entry[key])) issues.push(`${key} must be nonempty text`);
  }
  if (Object.hasOwn(entry, 'laterPr')) {
    const later = laterTarget(entry.laterPr), own = laterTarget(ticketId) ?? shortLink(ticketId);
    if (!later) issues.push('laterPr must be a ticket id or a plain GitHub PR or issue link');
    else if (!own) issues.push('laterPr needs a ticket whose own id is a ticket id, OWNER/REPO#N or a plain GitHub link');
    else if (later === own) issues.push('laterPr must name another ticket');
  }
  const { kinds } = entry;
  if (!list(kinds, kind => PROOF_KINDS.includes(kind)) || new Set(kinds).size !== kinds.length) {
    issues.push(`kinds must be a nonempty array of unique values from ${PROOF_KINDS.join(', ')}`);
  } else if (!kinds.includes('no-visible-change')) {
    if (Object.hasOwn(entry, 'reason')) issues.push('reason is only for no-visible-change');
  } else {
    if (kinds.length > 1) issues.push('no-visible-change must be the only kind');
    if (!text(entry.reason)) issues.push('no-visible-change needs a reason');
  }
  return issues;
}

/** Returns the issues with a ticket's proof plan, or an empty array when it covers every requirement. */
export function validateProof(ticket) {
  const required = Array.isArray(ticket?.requirementIds) ? ticket.requirementIds : [];
  const entries = Array.isArray(ticket?.proof) ? ticket.proof : [];
  const all = `requirements ${required.filter(text).map(id => JSON.stringify(id)).join(', ')}`;
  const issues = entries.length ? [] : [`${all}: proof must be a nonempty array`];
  const seen = new Set();
  for (const [index, entry] of entries.entries()) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      issues.push(`proof[${index}] must be an object`);
      continue;
    }
    const { requirement } = entry;
    if (!text(requirement)) {
      issues.push(`proof[${index}].requirement must be nonempty text`);
      continue;
    }
    const label = `requirement ${JSON.stringify(requirement)}`;
    if (!required.includes(requirement)) issues.push(`${label} is not in requirementIds`);
    if (seen.has(requirement)) issues.push(`${label} has more than one proof entry`);
    seen.add(requirement);
    issues.push(...entryIssues(entry, ticket.id).map(issue => `${label}: ${issue}`));
  }
  for (const [index, id] of required.entries()) {
    if (!text(id)) issues.push(`requirementIds[${index}] must be nonempty text`);
    else if (!seen.has(id)) issues.push(`requirement ${JSON.stringify(id)} has no proof entry`);
  }
  if (entries.length && entries.every(entry => entry && Object.hasOwn(entry, 'laterPr'))) {
    issues.push(`${all}: at least one must be proven here, without laterPr`);
  }
  return issues;
}

// GitHub gives a PR and an issue one shared number, so both links name the same work.
const deferredHere = ({ proof = [] }, url) => proof.filter(({ laterPr }) => laterPr && laterTarget(laterPr) === laterTarget(url))
  .map(({ requirement }) => `requirement ${JSON.stringify(requirement)}: laterPr must name another PR`);

// Map-wide requirements and dependencies are checked before authoring by ticket-check.
function ticketGlobs(ticket) {
  if (!['outcome', 'owner', 'target', 'falseSuccess'].every(key => text(ticket[key]))
    || !['acceptanceChecks', 'requirementIds', 'evidence'].every(key => list(ticket[key], text))
    || !['dependencies', 'exclusions'].every(key => Array.isArray(ticket[key]) && ticket[key].every(text))
    || !list(ticket.paths, relative) || new Set(ticket.paths).size !== ticket.paths.length) return null;
  const globs = ticket.paths.map(pattern => new Bun.Glob(pattern));
  return list(ticket.testPaths, path => relative(path) && globs.some(glob => glob.match(path))) ? globs : null;
}

export function prScopeAudit(pr, scope, proof) {
  if (!githubPrUrl(pr?.url) || !proof) return unknown('missing verified PR URL or scopeAudit');
  if (proof.url !== pr.url || !scope?.digest || proof.digest !== scope.digest) {
    return unknown('scopeAudit must match the forge URL and current packet digest');
  }
  const { verdict, reason } = evaluateScopeAudit(proof);
  if (verdict === 'hold') return unknown(reason);
  const { ticket } = proof;
  let proofIssues = Object.hasOwn(ticket, 'proof') ? validateProof(ticket) : [];
  if (!proofIssues.length) proofIssues = deferredHere(ticket, pr.url);
  if (proofIssues.length) return unknown(`invalid ticket proof: ${proofIssues.join('; ')}`);
  const evidence = { ticket: ticket.id, verdict };
  if (verdict !== 'proceed') return { status: 'fail', evidence: reason ? { ...evidence, reason } : evidence };
  const globs = ticketGlobs(ticket);
  if (!globs || !list(scope.paths, relative)) return unknown('invalid ticket or missing review paths');
  const uncovered = scope.paths.filter(path => !globs.some(glob => glob.match(path)));
  return { status: uncovered.length ? 'fail' : 'pass', evidence: { ...evidence, uncovered } };
}
