import { githubPrUrl } from './lib/strict-input.js';
import { evaluateScopeAudit } from './scope-audit.js';

const unknown = reason => ({ status: 'unknown', evidence: { reason } });
const text = value => typeof value === 'string' && value.trim() !== '' && value.isWellFormed();
const relative = path => text(path) && !path.includes('\\') && !path.includes('\0')
  && path.split('/').every(part => part && part !== '.' && part !== '..');
const list = (items, valid) => Array.isArray(items) && items.length > 0 && items.every(valid);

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
  const evidence = { ticket: ticket.id, verdict };
  if (verdict !== 'proceed') return { status: 'fail', evidence: reason ? { ...evidence, reason } : evidence };
  const globs = ticketGlobs(ticket);
  if (!globs || !list(scope.paths, relative)) return unknown('invalid ticket or missing review paths');
  const uncovered = scope.paths.filter(path => !globs.some(glob => glob.match(path)));
  return { status: uncovered.length ? 'fail' : 'pass', evidence: { ...evidence, uncovered } };
}
