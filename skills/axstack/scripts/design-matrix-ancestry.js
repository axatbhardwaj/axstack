import { isId, isParent } from './design-matrix-parse.js';

export function resolveAncestry(blocks) {
  const splits = new Map();
  const issues = new Map();
  const parents = new Map();
  const decompositions = new Map();

  for (const block of blocks) {
    if (block.issue) issues.set(block, block.issue);
    const split = block.matrix?.split;
    if (!isId(split)) continue;
    const group = splits.get(split) ?? [];
    group.push(block);
    splits.set(split, group);
  }
  for (const group of splits.values()) {
    if (group.length < 2) continue;
    const lines = group.map(({ line }) => line);
    for (const block of group) issues.set(block, { reason: 'Duplicate split identifier', lines });
  }

  for (const block of blocks) {
    const { parent } = block.matrix ?? {};
    if (!isId(block.matrix?.split) || !isParent(parent)) continue;
    const matches = splits.get(parent.split);
    if (matches?.length !== 1) {
      if (!issues.has(block)) issues.set(block, { reason: 'Parent split must identify a unique block', parent });
      continue;
    }
    const [target] = matches;
    if (!issues.has(target) && !target.matrix.rows.some(({ fr }) => fr === parent.fr)) {
      if (!issues.has(block)) issues.set(block, { reason: 'Parent FR must identify a row in the parent split', parent });
      continue;
    }
    parents.set(block, target);
    const row = JSON.stringify([parent.split, parent.fr]);
    const group = decompositions.get(row) ?? [];
    group.push(block);
    decompositions.set(row, group);
  }
  for (const group of decompositions.values()) {
    if (group.length < 2) continue;
    const lines = group.map(({ line }) => line);
    for (const block of group) {
      if (!issues.has(block)) {
        issues.set(block, { reason: 'Repeated decomposition of parent row', parent: block.matrix.parent, lines });
      }
    }
  }

  const resolved = new Set();
  for (const block of blocks) {
    const path = new Map();
    let current = block;
    while (current && !issues.has(current) && !resolved.has(current)) {
      if (path.has(current)) {
        const cycleBlocks = [...path.keys()].slice(path.get(current));
        const cycle = [...cycleBlocks, current].map(({ matrix }) => matrix.split);
        for (const member of cycleBlocks) {
          issues.set(member, { reason: 'Cyclic split ancestry', parent: member.matrix.parent, cycle });
        }
        break;
      }
      path.set(current, path.size);
      current = parents.get(current);
    }
    // Walk back from the resolved parent so descendants of malformed splits also fail.
    for (const member of [...path.keys()].reverse()) {
      if (!issues.has(member) && issues.has(parents.get(member))) {
        issues.set(member, { reason: 'Invalid parent ancestry', parent: member.matrix.parent });
      }
      resolved.add(member);
    }
  }
  return issues;
}
