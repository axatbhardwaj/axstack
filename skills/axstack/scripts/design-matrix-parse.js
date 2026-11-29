const labels = ['uncoupled', 'ordered', 'coupled', 'unknown'];
const marks = ['X', '0', '?'];
const utf8 = new TextDecoder('utf-8', { fatal: true });
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const isId = (value) => typeof value === 'string' && value.trim().length > 0;
export const isParent = (parent) => isObject(parent) && isId(parent.split) && isId(parent.fr);

function openingFence(line) {
  const opener = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!opener) return;
  const [, marker, info] = opener;
  if (marker[0] === '`' && info.includes('`')) return;
  return { marker, matrix: /^[ \t]*axstack-matrix(?:[ \t]|$)/.test(info) };
}

function* matrixBlocks(bytes) {
  // A byte-preserving view lets each block be decoded independently after finding ASCII fences.
  const lines = Buffer.from(bytes).toString('latin1').replace(/^\xef\xbb\xbf/, '').split(/\r\n|\n|\r/);
  let fence;
  for (const [index, line] of lines.entries()) {
    if (fence) {
      const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (closer?.[1][0] === fence.marker[0] && closer[1].length >= fence.marker.length) {
        if (fence.matrix) yield { line: fence.start + 1, body: lines.slice(fence.start + 1, index).join('\n') };
        fence = undefined;
        continue;
      }
      if (!fence.matrix) continue;
    }
    const opener = openingFence(line);
    if (!opener || (fence && !opener.matrix)) continue;
    // A labeled fence cannot be a line in valid JSON. Resume at the next split.
    if (fence) yield { line: fence.start + 1 };
    fence = { start: index, ...opener };
  }
  if (fence?.matrix) yield { line: fence.start + 1 };
}

function duplicateKey(json) {
  // JSON.parse validates grammar first. Scan its tokens before duplicate keys are lost.
  const objects = [];
  for (const [token, separator] of json.matchAll(/"(?:[^"\\]|\\[\s\S])*"([ \t\r\n]*:)?|[{}]/g)) {
    if (token === '{') objects.push(new Set());
    else if (token === '}') objects.pop();
    else if (separator) {
      const keys = objects.at(-1);
      const key = JSON.parse(token.slice(0, -separator.length));
      if (keys.has(key)) return key;
      keys.add(key);
    }
  }
}

function rowIssue(row, columns, seen, index) {
  if (!isObject(row) || !isId(row.fr)) return { reason: 'Expected a nonempty FR identifier', row: index + 1 };
  const { fr, dp, cells } = row;
  if (seen.has(fr)) return { reason: 'Duplicate FR identifier', fr };
  seen.add(fr);
  if (!isId(dp) || !columns.has(dp)) return { reason: 'Primary DP must name a column', fr, ...(isId(dp) && { dp }) };
  if (!isObject(cells)) return { reason: 'Expected a cells object', fr };
  for (const column of columns) {
    if (!Object.hasOwn(cells, column)) return { reason: 'Missing cell column', fr, dp: column };
    if (!marks.includes(cells[column])) return { reason: 'Expected X, 0 or ?', fr, dp: column };
  }
  for (const column of Object.keys(cells)) {
    if (!columns.has(column)) return { reason: 'Unexpected cell column', fr, dp: column };
  }
}

function schemaIssue(matrix) {
  if (!isObject(matrix)) return { reason: 'Expected one JSON object' };
  if (matrix.version !== 1) return { reason: 'Expected matrix schema version 1' };
  if (!isId(matrix.split)) return { reason: 'Expected a nonempty split identifier' };
  if (matrix.parent !== null && !isParent(matrix.parent)) return { reason: 'Expected null or a parent split and FR' };
  if (!labels.includes(matrix.claim)) return { reason: 'Expected uncoupled, ordered, coupled or unknown claim' };
  if (!isId(matrix.evidence)) return { reason: 'Expected nonempty evidence for the marks' };
  if (!Array.isArray(matrix.columns) || !matrix.columns.length) return { reason: 'Expected nonempty columns' };
  if (!Array.isArray(matrix.rows) || !matrix.rows.length) return { reason: 'Expected nonempty rows' };
  const columns = new Set();
  for (const dp of matrix.columns) {
    if (!isId(dp)) return { reason: 'Expected a nonempty DP identifier' };
    if (columns.has(dp)) return { reason: 'Duplicate column identifier', dp };
    columns.add(dp);
  }
  const seen = new Set();
  for (const [index, row] of matrix.rows.entries()) {
    const issue = rowIssue(row, columns, seen, index);
    if (issue) return issue;
  }
}

function parseBlock({ line, body }) {
  if (body === undefined) return { line, issue: { reason: 'Unclosed axstack-matrix fence' } };
  let json;
  try {
    json = utf8.decode(Buffer.from(body, 'latin1'));
  } catch {
    return { line, issue: { reason: 'Matrix block must be valid UTF-8' } };
  }
  let matrix;
  try {
    matrix = JSON.parse(json);
  } catch {
    return { line, issue: { reason: 'Invalid JSON in matrix block' } };
  }
  const key = duplicateKey(json);
  if (key !== undefined) return { line, issue: { reason: 'Duplicate JSON key', key } };
  return { line, matrix, issue: schemaIssue(matrix) };
}

export function parseMatrices(bytes) {
  return Array.from(matrixBlocks(bytes), parseBlock);
}
