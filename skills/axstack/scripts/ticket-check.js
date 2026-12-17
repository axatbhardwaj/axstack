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

function repoPath(value) {
  return isText(value) && !value.includes('\\') && !value.includes('\0')
    && !value.split('/').some(part => !part || part === '..' || part === '.');
}

function prefix(pattern) {
  const wildcard = pattern.search(/[*?[{]/);
  if (wildcard < 0) return pattern;
  return pattern.slice(0, Math.max(0, pattern.lastIndexOf('/', wildcard)));
}

function checkPaths(ticket, path, owners, issues) {
  const patterns = new Set();
  const globs = [];
  for (const pattern of list(ticket.paths, `${path}.paths`, issues, true)) {
    if (!repoPath(pattern)) {
      issues.push(`${path}.paths requires repository-relative POSIX patterns`);
      continue;
    }
    if (patterns.has(pattern)) issues.push(`${path}.paths duplicates ${quote(pattern)}`);
    patterns.add(pattern);
    const root = prefix(pattern);
    for (const other of owners) {
      if (other.path === path) continue;
      if (!root || !other.root || root === other.root ||
          root.startsWith(other.root + '/') || other.root.startsWith(root + '/')) {
        issues.push(`${other.path} path ${quote(other.pattern)} nests with ${path} path ${quote(pattern)}`);
      }
    }
    owners.push({ path, root, pattern });
    globs.push(new Bun.Glob(pattern));
  }
  for (const test of list(ticket.testPaths, `${path}.testPaths`, issues, true)) {
    if (!repoPath(test) || !globs.some(glob => glob.match(test))) {
      issues.push(`${path}.testPaths must be covered by its paths: ${quote(test)}`);
    }
  }
}

function actionRef(ref) {
  const dot = ref.lastIndexOf('.');
  return { id: ref.slice(0, dot), action: ref.slice(dot + 1) };
}

function checkKinds(tickets, issues) {
  const concepts = new Map();
  const owners = [];
  const syncs = [];
  for (const [index, ticket] of tickets.entries()) {
    if (!isObject(ticket) || (tickets.length === 1 && !('kind' in ticket))) continue;
    const path = `tickets[${index}]`;
    if (ticket.kind !== 'concept' && ticket.kind !== 'sync') {
      issues.push(`${path}.kind must be concept or sync`);
      continue;
    }
    checkPaths(ticket, path, owners, issues);
    if (ticket.kind === 'sync') {
      syncs.push({ ticket, path });
      continue;
    }
    const actions = references(ticket.actions, `${path}.actions`, issues);
    for (const action of actions) {
      if (!/^[A-Za-z][\w-]*$/.test(action)) issues.push(`${path}.actions has invalid action ${quote(action)}`);
    }
    concepts.set(ticket.id, actions);
    if (ticket.dependencies?.length) issues.push(`concept ${quote(ticket.id)} must not depend on tickets`);
  }

  for (const { ticket, path } of syncs) {
    if (!isText(ticket.where)) issues.push(`${path}.where must be nonempty text`);
    const named = new Set();
    const effects = list(ticket.then, `${path}.then`, issues, true);
    for (const ref of [ticket.when, ...effects]) {
      if (!isToken(ref) || !ref.includes('.')) {
        issues.push(`${path}.when/then: undeclared action ${quote(ref)}`);
        continue;
      }
      const { id, action } = actionRef(ref);
      if (!concepts.get(id)?.has(action)) issues.push(`${path} undeclared action ${quote(ref)}`);
      named.add(id);
    }
    if (!Array.isArray(ticket.dependencies)) continue;
    const deps = new Set(ticket.dependencies);
    for (const id of concepts.keys()) {
      if (named.has(id) !== deps.has(id)) issues.push(`${path}.dependencies mismatch for concept ${quote(id)}`);
    }
  }
}

function designMatrix({ tickets, requirements }, issues) {
  const concepts = tickets.filter(ticket => ticket.kind === 'concept').map(ticket => ticket.id);
  if (!concepts.length) return { classification: 'n/a', rows: new Map(), order: [] };
  const rows = new Map(requirements.map(ref => [ref, new Set()]));
  const syncs = tickets.filter(ticket => ticket.kind === 'sync');
  for (const ticket of tickets) {
    const ids = ticket.kind === 'concept' ? [ticket.id] : ticket.then.map(ref => actionRef(ref).id);
    for (const ref of ticket.requirementIds) {
      for (const id of ids) rows.get(ref).add(id);
    }
  }

  const remaining = new Map();
  for (const [ref, cells] of rows) {
    if (!cells.size) issues.push(`hold: requirement ${quote(ref)} maps to no concept`);
    else remaining.set(ref, new Set(cells));
  }
  const uncoupled = [...remaining.values()].every(cells => cells.size === 1);
  const order = uncoupled ? concepts : [];
  while (!uncoupled && remaining.size) {
    const singleton = [...remaining.values()].find(cells => cells.size === 1);
    if (!singleton) {
      const shared = concepts.filter(id => [...remaining.values()].some(cells => cells.has(id)));
      issues.push(`design matrix is coupled: requirements ${[...remaining.keys()].join(', ')} share concepts ${shared.join(', ')}`);
      return;
    }
    const [id] = singleton;
    order.push(id);
    for (const [ref, cells] of remaining) {
      cells.delete(id);
      if (!cells.size) remaining.delete(ref);
    }
  }

  const merged = new Set(order);
  while (syncs.length) {
    const next = syncs.findIndex(ticket => ticket.dependencies.every(id => merged.has(id)));
    const [ticket] = syncs.splice(next, 1);
    order.push(ticket.id);
    merged.add(ticket.id);
  }
  return { classification: uncoupled ? 'uncoupled' : 'decoupled', rows, order };
}

function validate(draft) {
  if (!isObject(draft)) return { issues: ['draft must be a JSON object'] };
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

  for (const [id, dependencies] of graph) {
    for (const dependency of dependencies) {
      if (!graph.has(dependency)) issues.push(`ticket ${quote(id)} has dangling dependency ${quote(dependency)}`);
    }
  }
  checkCycles(graph, issues);
  if (Array.isArray(draft.tickets)) checkKinds(draft.tickets, issues);
  const matrix = issues.length ? undefined : designMatrix(draft, issues);
  for (const ref of requirements) {
    if (!covered.has(ref)) issues.push(`orphaned requirement ${quote(ref)} at acceptedRevision`);
  }
  return { issues, matrix };
}

function diagramSource({ acceptedRevision, tickets, requirements }, { classification, rows }) {
  const lines = [`---
config:
  layout: elk
  flowchart:
    nodeSpacing: 90
    rankSpacing: 110
---
flowchart TB
  accTitle: Ticket map ${acceptedRevision}
  accDescr: Concept tickets carry their requirement links. Sync tickets join the concept actions they name. Matrix ${classification}.`];
  const nodes = new Map();
  const used = new Set();
  const syncs = new Set();
  for (const [index, { id, kind }] of tickets.entries()) {
    let name = 'tkt_' + id.replace(/[^A-Za-z0-9]/g, '_');
    while (used.has(name)) name += '_' + index;
    used.add(name);
    nodes.set(id, name);
    if (kind === 'sync') syncs.add(id);
  }

  const groups = new Map([['concept', 'Concepts'], ['sync', 'Syncs'], [undefined, 'Tickets']]);
  for (const [kind, title] of groups) {
    const group = tickets.filter(ticket => ticket.kind === kind);
    if (!group.length) continue;
    lines.push(`  subgraph ${title}`);
    for (const { id, requirementIds } of group) {
      const refs = requirements.filter(ref => kind === 'concept' ? rows.get(ref).has(id) : requirementIds.includes(ref));
      const label = `${id}<br/>${refs.join(' ')}`.replaceAll(';', '#59;').replaceAll('"', '#quot;');
      lines.push(`    ${nodes.get(id)}["${label}"]`);
    }
    lines.push('  end');
  }
  for (const ticket of tickets) {
    if (ticket.kind !== 'sync') continue;
    const trigger = actionRef(ticket.when);
    const node = nodes.get(ticket.id);
    lines.push(`  ${nodes.get(trigger.id)} -->|"${trigger.action}"| ${node}`);
    for (const ref of ticket.then) {
      const effect = actionRef(ref);
      lines.push(`  ${node} -->|"${effect.action}"| ${nodes.get(effect.id)}`);
    }
  }
  for (const ticket of tickets) {
    for (const dep of ticket.dependencies) {
      if (!ticket.kind || syncs.has(dep)) lines.push(`  ${nodes.get(dep)} --> ${nodes.get(ticket.id)}`);
    }
  }
  return lines.join('\n');
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(USAGE);
    return 0;
  }
  const mermaid = args.length === 2 && args.includes('--mermaid');
  if (mermaid) args = args.filter(arg => arg !== '--mermaid');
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
  const { issues, matrix } = validate(draft);
  if (issues.length) {
    console.error(issues.join('\n'));
    return 1;
  }
  const diagram = diagramSource(draft, matrix);
  if (mermaid) {
    console.log(diagram);
    return 0;
  }
  if (typeof draft.designDiagram !== 'string' || draft.designDiagram.replaceAll('\r\n', '\n').trimEnd() !== diagram) {
    console.error('designDiagram does not match the generated diagram; run ticket-check --mermaid <draft>');
    return 1;
  }
  const tickets = draft.tickets.length;
  const requirements = draft.requirements.length;
  const ticketLabel = tickets === 1 ? 'ticket' : 'tickets';
  const requirementLabel = requirements === 1 ? 'requirement' : 'requirements';
  const summary = matrix.order.length
    ? ` Matrix ${matrix.classification}. Merge order: ${matrix.order.join(', ')}.` : '';
  console.log(`Checked ${tickets} ${ticketLabel}, ${requirements} accepted ${requirementLabel}.${summary}`);
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
