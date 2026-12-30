import { createHash } from 'node:crypto';
import { closeSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { continuityCap, isBusyStatus, parseContinuity, parseJson, readFile, readback } from './check.mjs';

const usage = `node runtime/quiet/migrate.mjs forward BEFORE VICE_THREAD_ID AFTER RECEIPT
node runtime/quiet/migrate.mjs reverse BEFORE READBACKS AFTER RECEIPT
node runtime/quiet/migrate.mjs verify BEFORE AFTER RECEIPT
READBACKS is JSON mapping thread IDs to native thread reads. Outputs must be new files.`;

function requireFact(condition, reason) {
  if (!condition) throw Error(reason);
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (a, b, field) => requireFact(isDeepStrictEqual(a, b), field + ' mismatch');
const hash = text => createHash('sha256').update(text).digest('hex');
const ending = line => line.endsWith('\r\n') ? '\r\n' : '\n';
const field = (name, value, eol) => '- ' + name + ': ' + JSON.stringify(value) + eol;

function load(path, limit) {
  const file = readFile(path, limit);
  if (file.error) throw Error(file.error);
  return file;
}

// Keep the original line delimiters and the BOM consumed by TextDecoder.
function document(file, version) {
  const lines = file.text.split(/(?<=\n)/);
  const bom = file.bytes === Buffer.byteLength(file.text) ? '' : '\uFEFF';
  const holds = lines.findIndex(line => line.trimEnd() === '## Open holds');
  const watermarks = lines.findIndex(line => line.trimEnd() === '## Watermarks');
  const firstHold = lines.findIndex((line, i) => i > holds && i < watermarks && line.startsWith('- '));
  requireFact(holds >= 0 && firstHold >= 0, 'invalid holds section');
  function compact(name) {
    const prefix = '- ' + name + ': ';
    const index = lines.findIndex(line => line.startsWith(prefix));
    requireFact(index >= 0 && index < holds, 'invalid ' + name);
    const line = lines[index], eol = ending(line);
    const value = parseJson(line.slice(prefix.length));
    requireFact(line === field(name, value, eol), 'expected compact ' + name);
    return { index, value, eol };
  }
  const lane = compact('Lane'), rows = compact('Commanders');
  requireFact(lane.value?.v === version, 'expected version ' + version);
  requireFact(Array.isArray(rows.value), 'invalid Commanders');
  if (version === 3) {
    for (const row of rows.value) {
      requireFact(object(row) && !Object.hasOwn(row, 'parent'), 'invalid version 3 parent');
      requireFact(['idle', 'closed'].includes(row.state), 'invalid forward Commander state');
    }
  }
  const viceIndex = lines.findIndex((line, i) => i < holds && line.startsWith('- Vice Captain: '));
  return { lines, bom, firstHold, lane, rows, viceIndex };
}

function checked(text) {
  const record = parseContinuity({ text });
  const { result, jobs, writes, vice, commanders } = record;
  requireFact(result.status === 'pass', 'invalid continuity ' + (result.evidence.errors ?? []).join(', '));
  requireFact(!jobs.length, 'active job');
  requireFact(!writes.length, 'pending write');
  requireFact(vice.state === 'idle' && vice.order === null, 'open order');
  requireFact(!commanders.some(c => ['running', 'returned'].includes(c.state)), 'invalid reverse Commander state');
  return record;
}

function render(doc, version, rows, vice) {
  const { lane } = doc, lines = doc.lines.slice();
  lines[lane.index] = field('Lane', { ...lane.value, v: version }, lane.eol);
  lines[doc.rows.index] = field('Commanders', rows, doc.rows.eol);
  if (version === 4) lines.splice(lane.index + 1, 0, field('Vice Captain', vice, lane.eol));
  else lines.splice(doc.viceIndex, 1);
  return doc.bom + lines.join('');
}

// Validate the legacy grammar through its lossless projection. Only files on disk have a size limit.
function checkedLegacy(doc, threadId) {
  const rows = doc.rows.value.map(row => ({ ...row, parent: doc.lane.value.captain,
    state: row.state === 'idle' ? 'draining' : 'closed' }));
  const after = render(doc, 4, rows, { threadId, order: null, state: 'idle' });
  checked(after.slice(doc.bom.length));
  return after;
}

function forward(file, threadId) {
  const doc = document(file, 3);
  const after = checkedLegacy(doc, threadId);
  return { after, receipt: { threadId, manifest: doc.rows.value.map(row => row.threadId) } };
}

function carry(row, holds) {
  const prefix = '- carryover: pr=' + encodeURIComponent(row.pr) + ' ';
  requireFact(!holds.some(line => line.startsWith(prefix)), 'duplicate carryover');
  return prefix + 'round=' + row.round + ' head=' + row.head +
    ' base=' + encodeURIComponent(row.base) + ' threadId=' + encodeURIComponent(row.threadId) +
    '; resume: start replacement Commander';
}

function archiveFacts(reads, record) {
  requireFact(object(reads), 'invalid readbacks');
  const { commanders, lane, vice } = record;
  const parents = new Map(commanders.map(c => [c.threadId, c.parent]));
  const coordinators = new Set([vice.threadId, ...parents.values()]);
  const archives = Object.create(null);
  for (const [id, raw] of Object.entries(reads)) {
    const row = readback(raw, id, lane.project);
    requireFact(row, 'invalid readback ' + id);
    requireFact(id === lane.captain || !isBusyStatus(row.status), 'busy thread ' + id);
    if (parents.has(id)) {
      requireFact(row.parentThreadId === parents.get(id), 'wrong readback parent ' + id);
      archives[id] = row.archived;
    } else if (coordinators.has(id) && id !== lane.captain) {
      requireFact(row.parentThreadId === lane.captain, 'wrong readback parent ' + id);
    }
  }
  return archives;
}

function reverse(file, path) {
  const doc = document(file, 4);
  const record = checked(file.text);
  const archives = archiveFacts(parseJson(load(path).text), record);
  const history = [], kept = [];
  for (const row of record.commanders) {
    const { parent, ...old } = row;
    if (row.state === 'closed' && parent === record.lane.captain) kept.push(old);
    else if (row.state === 'draining' && parent === record.lane.captain && archives[row.threadId] === false) {
      kept.push({ ...old, state: 'idle' });
    } else history.push(row);
  }
  const open = history.filter(row => row.state !== 'closed');
  if (open.length) {
    const index = doc.firstHold;
    const eol = ending(doc.lines[index]);
    const additions = open.map(row => carry(row, record.holds) + eol);
    doc.lines.splice(index, record.holds.length ? 0 : 1, ...additions);
  }
  const after = render(doc, 3, kept);
  checkedLegacy(document({ text: after.slice(doc.bom.length), bytes: Buffer.byteLength(after) }, 3), record.vice.threadId);
  return { after, receipt: { archives, history } };
}

// Compare untouched bytes separately from the rows and their new destinations.
function unchanged(doc, version) {
  const { lines, lane, rows } = doc;
  lines[lane.index] = '- Lane:' + lane.eol;
  lines[rows.index] = '- Commanders:' + rows.eol;
  if (version === 4) lines.splice(doc.viceIndex, 1);
  return doc.bom + lines.join('');
}

function verify(before, after, receipt) {
  const { direction, inputSha256, outputSha256 } = receipt;
  requireFact(['forward', 'reverse'].includes(direction), 'invalid receipt direction');
  const up = direction === 'forward';
  const old = document(up ? before : after, 3), current = document(up ? after : before, 4);
  const record = checked((up ? after : before).text);
  checkedLegacy(old, record.vice.threadId);
  same(current.lane.value, { ...old.lane.value, v: 4 }, 'Lane');
  const audit = { direction, inputSha256, outputSha256 };
  const moved = [];
  if (up) {
    same(receipt.threadId, record.vice.threadId, 'Vice Captain');
    same(receipt.manifest, old.rows.value.map(c => c.threadId), 'manifest');
    same(receipt, { ...audit, threadId: receipt.threadId, manifest: receipt.manifest }, 'receipt');
    same(current.rows.value.length, old.rows.value.length, 'Commander count');
    for (const [i, row] of old.rows.value.entries()) {
      const { parent, state, ...rest } = current.rows.value[i];
      same(parent, record.lane.captain, 'Commander parent');
      same(state, row.state === 'closed' ? 'closed' : 'draining', 'Commander state');
      same({ ...rest, state: row.state }, row, 'Commander');
    }
  } else {
    const { archives, history } = receipt;
    const ids = new Set(record.commanders.map(c => c.threadId));
    requireFact(object(archives) && Object.entries(archives).every(([id, value]) => ids.has(id) &&
      typeof value === 'boolean'), 'invalid archive facts');
    let index = 0;
    for (const row of record.commanders) {
      const { parent, state, ...rest } = row;
      if (parent !== record.lane.captain || (state !== 'closed' &&
          (!Object.hasOwn(archives, row.threadId) || archives[row.threadId]))) moved.push(row);
      else same(old.rows.value[index++], { ...rest, state: state === 'closed' ? 'closed' : 'idle' }, 'Commander');
    }
    same(index, old.rows.value.length, 'Commander count');
    same(history, moved, 'history');
    same(receipt, { ...audit, archives, history }, 'receipt');
  }
  const open = moved.filter(row => row.state !== 'closed');
  if (open.length) {
    same(old.firstHold, current.firstHold - 1, 'carryover position');
    const eol = ending(current.lines[current.firstHold]);
    const additions = old.lines.splice(old.firstHold, open.length);
    same(additions, open.map(row => carry(row, record.holds) + eol), 'carryover holds');
    if (!record.holds.length) current.lines.splice(current.firstHold, 1);
  }
  same(unchanged(old, 3), unchanged(current, 4), 'unchanged bytes');
  same(inputSha256, before.sha256, 'input digest');
  same(outputSha256, after.sha256, 'output digest');
  return { inputSha256, outputSha256 };
}

function writePair(entries) {
  const created = [];
  try {
    for (const [path, text] of entries) {
      const fd = openSync(path, 'wx', 0o600);
      created.push(path);
      try { writeFileSync(fd, text); } finally { closeSync(fd); }
    }
  } catch (error) {
    for (const path of created) unlinkSync(path);
    throw error;
  }
}

function run([direction, input, arg, output, receipt]) {
  const before = load(input, continuityCap);
  if (direction === 'verify') return verify(before, load(arg, continuityCap), parseJson(load(output, continuityCap).text));
  const result = direction === 'forward' ? forward(before, arg) : reverse(before, arg);
  requireFact(Buffer.byteLength(result.after) <= continuityCap, 'record exceeds 262144 bytes');
  const digests = { inputSha256: before.sha256, outputSha256: hash(result.after) };
  const proof = JSON.stringify({ direction, ...digests, ...result.receipt }) + '\n';
  requireFact(Buffer.byteLength(proof) <= continuityCap, 'receipt exceeds 262144 bytes');
  writePair([[output, result.after], [receipt, proof]]);
  return digests;
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') console.log(usage);
else if (!['forward', 'reverse', 'verify'].includes(args[0]) || args.length !== (args[0] === 'verify' ? 4 : 5) ||
    args.some(arg => !arg || arg.startsWith('--'))) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try { console.log(JSON.stringify(run(args))); }
  catch (error) {
    console.error('migration refused: ' + error.message);
    process.exitCode = 2;
  }
}
