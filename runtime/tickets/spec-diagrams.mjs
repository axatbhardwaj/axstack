// Adapted from Axstack 12.0.0, skills/axstack/scripts/spec-diagrams.js (MIT, see LICENSE).
const kinds = new Map([
  ['flowchart', 'C4'],
  ['stateDiagram-v2', 'state'],
  ['sequenceDiagram', 'sequence'],
]);

export function specKind(type) {
  return kinds.get(type);
}

export function specErrors(blocks) {
  const errors = [];
  const sections = new Set();
  const seen = new Set();
  for (const { kind, section, line } of blocks) {
    if (!kind) {
      errors.push(`Extra or unsupported Mermaid diagram at line ${line}`);
      continue;
    }
    if (seen.has(kind)) errors.push(`Duplicate ${kind} diagram`);
    seen.add(kind);
    if (!section?.prose || sections.has(section)) {
      errors.push(`${kind} diagram needs its own Markdown section with explanatory prose`);
    }
    sections.add(section);
  }
  for (const kind of kinds.values()) {
    if (!seen.has(kind)) errors.push(`Missing ${kind} diagram`);
  }
  if (seen.has('C4') && blocks[0].kind !== 'C4') errors.push('C4 diagram must come first');
  return errors;
}

function containsNode(model, group, seen = new Set()) {
  if (seen.has(group.id)) return false;
  seen.add(group.id);
  return group.nodes.some((id) => {
    const nested = model.subgraphLookup.get(id);
    return nested ? containsNode(model, nested, seen) : model.nodes.has(id);
  });
}

function checkContainers(model, elk, header) {
  // Pele normalizes TD to TB, so check the requested spelling too.
  if (!elk || model.direction !== 'TB' || !/^\s*flowchart\s+TB(?:[\s;]|$)/.test(header))
    throw new Error('use an ELK flowchart TB');
  if (!model.subgraphs.some((group) => group.title.trim() && containsNode(model, group))) {
    throw new Error('include a named system boundary containing nodes');
  }
  for (const node of model.nodes.values()) {
    if (model.subgraphLookup.has(node.id)) continue;
    if (!/\S\s*\([^()]*[^()\s][^()]*\)\s*$/.test(node.text ?? '')) {
      throw new Error(`label ${node.id} with a name and a role or technology in parentheses`);
    }
  }
  const edges = model.edges.filter((edge) => edge.stroke !== 'invisible');
  if (!edges.length || edges.some((edge) => !edge.text?.trim())) {
    throw new Error('include relationships and label each one');
  }
}

function checkBranches(messages) {
  // Pele 1.13 represents control markers as messages with numeric types.
  const alt = 12;
  const otherwise = 13;
  const end = 14;
  const stack = [];
  let complete = false;
  for (const { type, message, from, to, placement } of messages) {
    if (type === alt || type === otherwise) {
      if (!message?.trim()) throw new Error('label each alt and else branch');
    }
    if (type === alt) {
      stack.push({ hasMessage: false, hasElse: false });
    } else if (type === otherwise || type === end) {
      const branch = stack.at(-1);
      if (!branch?.hasMessage) throw new Error('each alt and else branch needs a message');
      if (type === otherwise) {
        branch.hasElse = true;
        branch.hasMessage = false;
      } else {
        complete ||= branch.hasElse;
        stack.pop();
      }
    } else if (from && to && placement === undefined && message?.trim()) {
      for (const branch of stack) branch.hasMessage = true;
    }
  }
  if (!complete || stack.length) throw new Error('include alt and else paths with messages');
}

// Pele keeps composite states and concurrent regions in nested documents.
function hasTransition(state) {
  return state.doc?.some((item) => item.stmt === 'relation' || hasTransition(item));
}

export function checkSpecModel(type, model, elk, header) {
  if (type === 'flowchart') checkContainers(model, elk, header);
  if (type === 'sequenceDiagram') checkBranches(model.messages);
  if (type === 'stateDiagram-v2' && !model.relations.length && ![...model.states.values()].some(hasTransition)) {
    throw new Error('include a transition');
  }
}
