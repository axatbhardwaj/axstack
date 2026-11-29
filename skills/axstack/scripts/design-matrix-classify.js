function cellsWithMarks({ rows, columns }) {
  const relations = [];
  const unknownCells = [];
  const primaryZeroes = [];
  const unassessedPrimary = [];
  for (const { fr, dp: primary, cells } of rows) {
    if (cells[primary] === '0') primaryZeroes.push({ fr, dp: primary });
    if (cells[primary] === '?') unassessedPrimary.push({ fr, dp: primary });
    for (const dp of columns) {
      if (cells[dp] === 'X') relations.push({ fr, dp });
      if (cells[dp] === '?') unknownCells.push({ fr, dp });
    }
  }
  return { relations, unknownCells, primaryZeroes, unassessedPrimary };
}

function findCycle(outgoing) {
  const finished = new Set();
  const active = new Map();
  const stack = [];
  function visit(fr) {
    active.set(fr, stack.length);
    stack.push({ fr, next: outgoing.get(fr).values() });
  }
  for (const root of outgoing.keys()) {
    if (finished.has(root)) continue;
    visit(root);
    while (stack.length) {
      const { fr, next } = stack.at(-1);
      const edge = next.next();
      if (edge.done) {
        stack.pop();
        active.delete(fr);
        finished.add(fr);
      } else if (active.has(edge.value)) {
        return [...stack.slice(active.get(edge.value)).map((entry) => entry.fr), edge.value];
      } else if (!finished.has(edge.value)) {
        visit(edge.value);
      }
    }
  }
  return null;
}

function classifyGraph(rows, primaryFr, relations) {
  const outgoing = new Map(rows.map(({ fr }) => [fr, []]));
  const edges = [];
  for (const { fr, dp } of relations) {
    const from = primaryFr.get(dp);
    if (from === fr) continue;
    outgoing.get(from).push(fr);
    edges.push({ from, fr, dp });
  }
  return { edges, cycle: findCycle(outgoing) };
}

function compareClaim(declared, computed, edges, cycle) {
  const evidence = { declared, computed };
  if (declared === 'unknown') return { status: 'n/a', evidence };
  if (computed !== 'unknown') return { status: declared === computed ? 'pass' : 'fail', evidence };
  if (declared === 'uncoupled' && edges.length) {
    return { status: 'fail', evidence: { ...evidence, edge: edges[0] } };
  }
  if (declared === 'ordered' && cycle) return { status: 'fail', evidence: { ...evidence, cycle } };
  return { status: 'unknown', evidence };
}

export function classifyMatrix({ rows, columns, claim, evidence: sourceEvidence }) {
  const primaryFr = new Map(rows.map(({ fr, dp }) => [dp, fr]));
  const bijective = rows.length === columns.length && primaryFr.size === columns.length;
  const { relations, unknownCells, primaryZeroes, unassessedPrimary } = cellsWithMarks({ rows, columns });
  const reasons = [];
  if (!bijective) reasons.push('Primary DP pairings are not one-to-one in a square matrix');
  if (primaryZeroes.length) reasons.push('Primary zero contradicts its pairing');
  if (unassessedPrimary.length) reasons.push('Primary marks are unresolved');

  const { edges, cycle } = bijective && !primaryZeroes.length
    ? classifyGraph(rows, primaryFr, relations)
    : { edges: [], cycle: null };
  let value = 'unknown';
  if (!reasons.length && !unknownCells.length) {
    if (cycle) value = 'coupled';
    else value = edges.length ? 'ordered' : 'uncoupled';
  }
  const pairing = primaryZeroes.length
    ? primaryZeroes.map(({ fr, dp }) => ({ status: 'fail', fr, dp, evidence: { mark: '0' } }))
    : [{ status: reasons.length ? 'unknown' : 'pass', evidence: { bijective, unassessedPrimary } }];
  if (unknownCells.length) reasons.push('One or more cells are unresolved');
  return {
    pairing,
    classification: {
      status: value === 'unknown' ? 'unknown' : 'pass',
      evidence: { value, relations, unknownCells, edges, cycle, reasons, sourceEvidence },
    },
    claim: compareClaim(claim, value, edges, cycle),
  };
}
