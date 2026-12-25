const text = value => typeof value === 'string' && value.trim() !== '' && value.isWellFormed();
const list = (items, valid) => Array.isArray(items) && items.length > 0 && items.every(valid);

export const PROOF_KINDS = Object.freeze(['ui', 'ui-motion', 'web3', 'endpoint', 'bug-fix', 'background', 'migration',
  'provider', 'infra', 'no-visible-change']);
// At least one visible letter or digit, because many other characters can look blank.
const readable = value => text(value) && /(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}]/u.test(value);
const proofFields = ['requirement', 'name', 'kinds', 'expected', 'reason', 'laterPr'];

function entryIssues(entry, ticketId) {
  const issues = Object.keys(entry).filter(key => !proofFields.includes(key))
    .map(key => `unknown field ${JSON.stringify(key)}`);
  for (const key of ['name', 'expected']) {
    if (!readable(entry[key])) issues.push(`${key} must be readable text`);
  }
  if (Object.hasOwn(entry, 'laterPr') && (!text(entry.laterPr) || entry.laterPr === ticketId)) {
    issues.push('laterPr must be the id of another ticket');
  }
  const { kinds } = entry;
  if (!list(kinds, kind => PROOF_KINDS.includes(kind)) || kinds.includes(undefined) || new Set(kinds).size !== kinds.length) {
    issues.push(`kinds must be a nonempty array of unique values from ${PROOF_KINDS.join(', ')}`);
  } else if (!kinds.includes('no-visible-change')) {
    if (Object.hasOwn(entry, 'reason')) issues.push('reason is only for no-visible-change');
  } else {
    if (kinds.length > 1) issues.push('no-visible-change must be the only kind');
    if (!readable(entry.reason)) issues.push('no-visible-change needs a reason');
  }
  return issues;
}

/**
 * Returns the issues with a ticket's proof plan, or an empty array when it covers every requirement.
 * The ticket is parsed JSON. Other JavaScript values are not supported.
 */
export function validateProof(ticket) {
  const required = Array.isArray(ticket?.requirementIds) ? ticket.requirementIds : [];
  const entries = Array.isArray(ticket?.proof) ? ticket.proof : [];
  const all = `requirements ${required.filter(text).map(id => JSON.stringify(id)).join(', ')}`;
  const issues = entries.length ? [] : [`${all}: proof must be a nonempty array`];
  const known = new Set(required), seen = new Set(), listed = new Set();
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
    if (!known.has(requirement)) issues.push(`${label} is not in requirementIds`);
    if (seen.has(requirement)) issues.push(`${label} has more than one proof entry`);
    seen.add(requirement);
    for (const issue of entryIssues(entry, ticket.id)) issues.push(`${label}: ${issue}`);
  }
  for (const [index, id] of required.entries()) {
    if (!text(id)) issues.push(`requirementIds[${index}] must be nonempty text`);
    else if (listed.has(id)) issues.push(`requirementIds[${index}] repeats ${JSON.stringify(id)}`);
    else if (!seen.has(id)) issues.push(`requirement ${JSON.stringify(id)} has no proof entry`);
    listed.add(id);
  }
  return issues;
}

const proofEntries = ticket => Array.isArray(ticket?.proof) ? ticket.proof : [];

/** Returns the requirements in a map that are left to a ticket which does not prove them itself. */
export function laterIssues(tickets) {
  const all = Array.isArray(tickets) ? tickets : [];
  // Where each requirement is proven, by ticket id.
  const proven = new Map(all.map(ticket => [ticket?.id, new Set(proofEntries(ticket)
    .filter(entry => entry && !Object.hasOwn(entry, 'laterPr')).map(entry => entry.requirement))]));
  return all.flatMap((ticket, index) => proofEntries(ticket).flatMap(entry => {
    if (!text(entry?.laterPr) || !text(entry.requirement)) return [];
    const { requirement, laterPr } = entry, at = `tickets[${index}]: requirement ${JSON.stringify(requirement)}`;
    if (laterPr === ticket.id || !proven.has(laterPr)) return [`${at}: laterPr must be the exact id of another ticket in this map`];
    return proven.get(laterPr).has(requirement) ? [] : [`${at}: ticket ${JSON.stringify(laterPr)} must prove it itself`];
  }));
}
