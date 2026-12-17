#!/usr/bin/env bun
const USAGE = `Usage: bun ticket-check.js <draft.json>
       bun ticket-check.js --help
Reads one local JSON ticket map and writes diagnostics or a summary.
Exit 0 for valid drafts or help, 1 for validation errors, 2 for usage or unreadable JSON.
Side effects: reads the supplied file. Makes no file writes or network calls.`;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isToken = (value) => isText(value) && !/[\s\p{Cc}\p{Cf}]/u.test(value);
const compact = (value) => value.trim().replace(/\s+/gu, ' ');
const quote = (value) => JSON.stringify(value);

function list(value, path, issues, required = false) {
  if (Array.isArray(value) && (!required || value.length)) return value;
  issues.push(`${path} must be ${required ? 'a nonempty' : 'an'} array`);
  return [];
}

function references(value, path, issues, required = true) {
  const refs = new Set();
  for (const [index, ref] of list(value, path, issues, required).entries()) {
    if (!isToken(ref)) issues.push(`${path}[${index}] must be a nonempty token`);
    else if (refs.has(ref)) issues.push(`${path}[${index}] duplicates ${quote(ref)}`);
    else refs.add(ref);
  }
  return refs;
}

function checkTerms(entries, field, definitions, issues) {
  const seen = new Set();
  for (const [index, entry] of list(entries, field, issues).entries()) {
    const path = `${field}[${index}]`;
    if (!isObject(entry)) {
      issues.push(`${path} must be an object`);
      continue;
    }
    const hasTerm = isText(entry.term);
    const hasDefinition = isText(entry.definition);
    if (!hasTerm) issues.push(`${path}.term must be nonempty text`);
    if (!hasDefinition) issues.push(`${path}.definition must be nonempty text`);
    if (!hasTerm) continue;
    const term = compact(entry.term).toLowerCase();
    if (seen.has(term)) issues.push(`${path} has duplicate ${field} term ${quote(term)}`);
    seen.add(term);
    if (!hasDefinition) continue;
    const definition = compact(entry.definition);
    const known = definitions.get(term);
    if (!known) definitions.set(term, { definition, path });
    else if (known.definition !== definition) {
      issues.push(`${path} has a conflicting definition for term ${quote(term)} from ${known.path}`);
    }
  }
}

function checkCycles(graph, issues) {
  const visited = new Set();
  const active = new Map();
  const stack = [];
  function enter(id) {
    visited.add(id);
    active.set(id, stack.length);
    stack.push({ id, edges: graph.get(id).values() });
  }

  for (const id of graph.keys()) {
    if (visited.has(id)) continue;
    enter(id);
    while (stack.length) {
      const { id: current, edges } = stack.at(-1);
      const { value: next, done } = edges.next();
      if (done) {
        active.delete(current);
        stack.pop();
      } else if (active.has(next)) {
        const cycle = stack.slice(active.get(next)).map(({ id }) => quote(id));
        issues.push(`dependency cycle: ${[...cycle, quote(next)].join(' -> ')}`);
      } else if (graph.has(next) && !visited.has(next)) {
        enter(next);
      }
    }
  }
}

function validate(draft) {
  if (!isObject(draft)) return ['draft must be a JSON object'];
  const issues = [];
  const { acceptedRevision } = draft;
  if (!isToken(acceptedRevision)) issues.push('acceptedRevision must be a nonempty token');
  const requirements = references(draft.requirements, 'requirements', issues);
  const definitions = new Map();
  checkTerms(draft.glossary, 'glossary', definitions, issues);
  checkTerms(draft.proposedTerms, 'proposedTerms', definitions, issues);

  const covered = new Set();
  const graph = new Map();
  for (const [index, ticket] of list(draft.tickets, 'tickets', issues, true).entries()) {
    const path = `tickets[${index}]`;
    if (!isObject(ticket)) {
      issues.push(`${path} must be an object`);
      continue;
    }
    const { id, revision } = ticket;
    const hasRevision = isToken(revision);
    if (!hasRevision) issues.push(`${path}.revision must be a nonempty token`);
    else if (revision !== acceptedRevision) issues.push(`${path}.revision does not match acceptedRevision`);

    for (const field of ['outcome', 'owner', 'target', 'falseSuccess']) {
      if (!isText(ticket[field])) issues.push(`${path}.${field} must be nonempty text`);
    }
    for (const field of ['exclusions', 'acceptanceChecks', 'evidence']) {
      const values = list(ticket[field], `${path}.${field}`, issues, field !== 'exclusions');
      for (const [index, value] of values.entries()) {
        if (!isText(value)) issues.push(`${path}.${field}[${index}] must be nonempty text`);
      }
    }

    for (const ref of references(ticket.requirementIds, `${path}.requirementIds`, issues)) {
      if (!requirements.has(ref)) issues.push(`${path} has dangling requirement ${quote(ref)}`);
      else if (hasRevision && revision === acceptedRevision) covered.add(ref);
    }
    const dependencies = references(ticket.dependencies, `${path}.dependencies`, issues, false);
    if (!isToken(id)) issues.push(`${path}.id must be a nonempty token`);
    else if (graph.has(id)) issues.push(`${path} has duplicate ticket ID ${quote(id)}`);
    else graph.set(id, dependencies);
  }

  for (const ref of requirements) {
    if (!covered.has(ref)) issues.push(`orphaned requirement ${quote(ref)} at acceptedRevision`);
  }
  for (const [id, dependencies] of graph) {
    for (const dependency of dependencies) {
      if (!graph.has(dependency)) issues.push(`ticket ${quote(id)} has dangling dependency ${quote(dependency)}`);
    }
  }
  checkCycles(graph, issues);
  return issues;
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(USAGE);
    return 0;
  }
  if (args.length !== 1 || args[0].startsWith('-')) {
    console.error(USAGE);
    return 2;
  }
  let draft;
  try {
    draft = await Bun.file(args[0]).json();
  } catch {
    console.error('Could not read the draft as JSON.');
    return 2;
  }
  const issues = validate(draft);
  if (issues.length) {
    console.error(issues.join('\n'));
    return 1;
  }
  const tickets = draft.tickets.length;
  const requirements = draft.requirements.length;
  const ticketLabel = tickets === 1 ? 'ticket' : 'tickets';
  const requirementLabel = requirements === 1 ? 'requirement' : 'requirements';
  console.log(`Checked ${tickets} ${ticketLabel}, ${requirements} accepted ${requirementLabel}.`);
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
