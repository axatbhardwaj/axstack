// One private, append-only NDJSON log for the scouts in a single Observe run.
import { createHash } from 'node:crypto';
import { readSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, sep } from 'node:path';
import { invalidCitationShape, isFullGitSha, normalizeQuote, resolvePinnedCommit, validateCitation,
  validateRepoCitation, within } from './citations.mjs';
import { createBoard, locked, privatePath, publish, withBoard } from './storage.mjs';

const help = `Usage: node runtime/swarm/board.mjs COMMAND BOARD [options]
  init BOARD [--roots /dir,/other] [--repo /repo --rev SHA] --question TEXT --slices s1,s2
  post BOARD (--json PAYLOAD | --stdin)
  read BOARD [--since SEQ] [--kind KIND] [--for SCOUT]
  freeze BOARD --out PACKET
Post {from,to?,kind,...} up to 4096 bytes using declared slices. Use clear for
a checked slice without findings. Findings need a nonblank claim or text.
Cite findings and corrections with path, startLine, endLine, quote.
A board needs --roots or --repo with --rev. With --rev, cite repo-relative paths
at that commit and add rev to findings, corrections, clears and any citation.
With --rev, every post also needs a requestId.
Repeating a post with the same requestId returns its stored sequence.
Exit 0 success, 1 arguments, 2 rejected or held.`;
const kinds = ['finding', 'clear', 'lead', 'question', 'reply', 'correction'];
const citationFields = ['path', 'startLine', 'endLine', 'quote'];
const semanticFields = ['kind', 'replyTo', 'text', 'claim', 'impact', 'severity', ...citationFields,
  'gaps', 'reason', 'status'];
const postFields = ['from', 'to', ...semanticFields, 'requestId', 'rev'];
const packetFields = ['seq', 'ts', ...postFields];
const id = value => typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value);
const validSlices = list => Array.isArray(list) && list.length && list.every(id) && new Set(list).size === list.length;
const flags = { init: ['--roots', '--repo', '--rev', '--question', '--slices'], post: ['--json', '--stdin'],
  read: ['--since', '--kind', '--for'], freeze: ['--out'] };

export function parseBoardArgs([command, file, ...args]) {
  if (!Object.hasOwn(flags, command) || !file || file.startsWith('--')) throw Error('expected command and board');
  const f = {};
  for (let i = 0; i < args.length; i++) {
    const k = args[i];
    if (!flags[command].includes(k) || Object.hasOwn(f, k)) throw Error('unknown or duplicate flag');
    if (k === '--stdin') f[k] = true;
    else if (!args[++i] || args[i].startsWith('--')) throw Error('missing flag value');
    else f[k] = args[i];
  }
  const sources = [...(f['--roots']?.split(',') ?? []), ...(f['--repo'] ? [f['--repo']] : [])];
  if (command === 'init' && (!f['--question']?.trim() || !validSlices(f['--slices']?.split(','))
      || !sources.length || !sources.every(isAbsolute))) throw Error('invalid roots, question or slice IDs');
  if (('--repo' in f) !== ('--rev' in f)) throw Error('use --repo together with --rev');
  if (command === 'post' && Object.keys(f).length !== 1) throw Error('use either --json or --stdin');
  if (command === 'freeze' && !f['--out']) throw Error('missing --out');
  if (f['--since'] && (!/^\d+$/.test(f['--since']) || !Number.isSafeInteger(Number(f['--since'])))) throw Error('invalid sequence');
  if (f['--kind'] && !kinds.includes(f['--kind'])) throw Error('invalid kind');
  if (f['--for'] && !id(f['--for'])) throw Error('invalid recipient');
  return { command, file, f };
}

const isCited = msg => ['finding', 'correction'].includes(msg.kind) || citationFields.some(k => k in msg);
const needsRevision = msg => msg.kind === 'clear' || isCited(msg);

function checkMessage(msg, meta, maxSeq) {
  if (!kinds.includes(msg?.kind) || !meta.slices.includes(msg.from)
      || ('to' in msg && !meta.slices.includes(msg.to)) || 'slice' in msg || 'sliceId' in msg) {
    throw Error('invalid kind or slice identity');
  }
  if (['file', 'line', 'lines'].some(k => k in msg)) throw Error('unsupported citation alias');
  if ('replyTo' in msg && (!Number.isSafeInteger(msg.replyTo) || msg.replyTo < 1 || msg.replyTo > maxSeq)) {
    throw Error('replyTo must reference an earlier message');
  }
  if (msg.kind === 'finding' && ![msg.claim, msg.text].some(v => typeof v === 'string' && v.trim())) {
    throw Error('finding requires a non-empty claim or text');
  }
  if ('requestId' in msg && !(typeof msg.requestId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(msg.requestId))) {
    throw Error('invalid requestId');
  }
  if (meta.rev && !('requestId' in msg)) throw Error('pinned board posts require a requestId');
  if (meta.rev ? (needsRevision(msg) || 'rev' in msg) && msg.rev !== meta.rev : 'rev' in msg) {
    throw Error('message revision does not match the board');
  }
  for (const key of packetFields) {
    if (!(key in msg)) continue;
    const value = msg[key];
    if (key === 'gaps') {
      if (!Array.isArray(value) || !value.every(g => typeof g === 'string')) throw Error('expected string gaps');
    } else if (value !== null && typeof value === 'object') throw Error('expected scalar ' + key);
  }
  const invalid = isCited(msg) && invalidCitationShape(msg, { repoPinned: Boolean(meta.rev) });
  if (invalid) throw Error(invalid);
}

function load(records) {
  const [meta, ...messages] = records;
  if (meta?.type !== 'meta' || meta.version !== 1 || !validSlices(meta.slices)
      || typeof meta.question !== 'string' || !meta.question.trim() || !Array.isArray(meta.roots)
      || !meta.roots.every(isAbsolute)) throw Error('invalid board metadata');
  const pinned = 'repo' in meta || 'rev' in meta;
  if (pinned ? typeof meta.repo !== 'string' || !isAbsolute(meta.repo) || !isFullGitSha(meta.rev)
    : !meta.roots.length) {
    throw Error('invalid board metadata');
  }
  const requests = new Set();
  const frozen = messages.at(-1)?.type === 'freeze';
  for (const [i, row] of messages.entries()) {
    if (row?.seq !== i + 1 || typeof row.ts !== 'string') throw Error('invalid sequence');
    if (frozen && i === messages.length - 1) break;
    if (row.type !== 'msg') throw Error('unexpected board record');
    checkMessage(row, meta, i);
    if ('requestId' in row && requests.has(row.requestId)) throw Error('duplicate requestId in board');
    requests.add(row.requestId);
  }
  if (frozen) messages.pop();
  return { meta, messages, frozen };
}

function readStdin() {
  const buffer = Buffer.alloc(4097);
  let length = 0;
  while (length < buffer.length) {
    const n = readSync(0, buffer, length, buffer.length - length);
    if (!n) break;
    length += n;
  }
  return buffer.subarray(0, length);
}

export function readPayload(f) {
  const raw = f['--stdin'] ? readStdin() : Buffer.from(f['--json']);
  if (raw.length > 4096) throw Error('message exceeds 4 KiB');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
}

function canonicalPath(path) {
  try { return realpathSync(path); } catch { return path; }
}

// Compare the stored fields in fixed order, so that key order cannot cause a conflict.
function repeatedPost(msg, { meta, messages }) {
  const stored = 'requestId' in msg && messages.find(m => m.requestId === msg.requestId);
  if (!stored) return null;
  const sent = !meta.rev && 'path' in msg ? { ...msg, path: canonicalPath(msg.path) } : msg;
  if (JSON.stringify(sent, postFields) !== JSON.stringify(stored, postFields)) {
    throw Error('requestId conflict with different payload');
  }
  return { ok: true, seq: stored.seq, deduplicated: true };
}

function post(msg, state, stamp, append) {
  const { meta, messages, frozen } = state;
  checkMessage(msg, meta, messages.length);
  if (['type', 'seq', 'ts'].some(k => k in msg)) throw Error('reserved message field');
  if (Object.keys(msg).some(k => !postFields.includes(k))) throw Error('unsupported message field');
  // A retry may arrive after the freeze or after its local source changed.
  const repeated = repeatedPost(msg, state);
  if (repeated) return repeated;
  if (frozen) throw Error('board already frozen');
  if (isCited(msg)) {
    const result = meta.rev ? validateRepoCitation(msg, { repo: meta.repo, rev: meta.rev, pinned: true })
      : validateCitation(msg, meta.roots, { pinned: true });
    if (!result.ok) throw Error(result.reason);
    msg.path = result.resolvedPath;
  }
  const line = JSON.stringify({ ...stamp, type: 'msg', ...msg });
  if (Buffer.byteLength(line) > 4096) throw Error('message exceeds 4 KiB');
  append(line);
  return { ok: true, seq: stamp.seq };
}

function sliceCoverage(slices, messages) {
  const findings = new Set();
  const clears = new Set();
  for (const { kind, from } of messages) {
    if (kind === 'finding') findings.add(from);
    if (kind === 'clear') clears.add(from);
  }
  const findingSlices = slices.filter(s => findings.has(s));
  const clearSlices = slices.filter(s => clears.has(s) && !findings.has(s));
  const emptySlices = slices.filter(s => !findings.has(s) && !clears.has(s));
  return { totalSlices: slices.length, activeSlices: slices.length - emptySlices.length,
    findingSlices, clearSlices, emptySlices };
}

function packet(meta, messages, out, stamp, append, frozen) {
  const coverage = sliceCoverage(meta.slices, messages);
  const seen = new Map();
  const duplicates = new Map();
  const unique = [];
  for (const msg of messages) {
    // Fixed field order makes equivalent posts independent of input key order.
    const row = Object.fromEntries(packetFields.filter(k => Object.hasOwn(msg, k)).map(k => [k, msg[k]]));
    // Replies only point backwards, so the retained target is already known.
    if (duplicates.has(row.replyTo)) row.replyTo = duplicates.get(row.replyTo);
    if (row.kind === 'finding') {
      const key = JSON.stringify({ ...row, quote: normalizeQuote(row.quote) }, semanticFields);
      if (seen.has(key)) {
        duplicates.set(row.seq, seen.get(key));
        continue;
      }
      seen.set(key, row.seq);
    }
    unique.push(row);
  }
  const data = JSON.stringify({ question: meta.question, slices: meta.slices, coverage, messages: unique }) + '\n';
  publish(out, data, () => {
    if (!frozen) append(JSON.stringify({ ...stamp, type: 'freeze' }));
  });
  return { packetPath: out, sha256: createHash('sha256').update(data).digest('hex'),
    bytes: Buffer.byteLength(data), findingCount: seen.size, duplicateCount: duplicates.size,
    messageCount: unique.length, coverage, ...(frozen && { recovered: true }) };
}

function initBoard(path, f) {
  const roots = f['--roots']?.split(',').map(p => realpathSync(p)) ?? [];
  const repo = f['--repo'] && realpathSync(f['--repo']);
  const sources = repo ? [...roots, repo] : roots;
  if (!sources.every(p => statSync(p).isDirectory())) throw Error('expected directory roots');
  const dir = realpathSync(dirname(path));
  if (sources.some(root => within(root, dir))) throw Error('board must be outside citation roots');
  createBoard(path, { type: 'meta', version: 1, createdAt: new Date().toISOString(), question: f['--question'], roots,
    ...(repo && { repo, rev: resolvePinnedCommit(repo, f['--rev']) }), slices: f['--slices'].split(',') });
  return { ok: true };
}

export async function runBoard({ command, file, f }, msg = command === 'post' ? readPayload(f) : null,
  { requirePinned = false } = {}) {
  const path = privatePath(file);
  // Refuse a board here, before recovery can truncate it.
  const validate = (records) => {
    const state = load(records);
    if (requirePinned && (!state.meta.rev || !state.meta.repo)) throw Error('relay requires a revision-pinned board');
    return state;
  };
  return locked(path, () => {
    if (command === 'init') return initBoard(path, f);
    return withBoard(path, (state, append) => {
      const { meta, messages, frozen } = state;
      if (command === 'read') {
        return { frozen, question: meta.question, slices: meta.slices, messages: messages.filter(m =>
          m.seq > Number(f['--since'] ?? 0) && (!f['--kind'] || m.kind === f['--kind'])
          && (!f['--for'] || !m.to || m.to === f['--for'])) };
      }
      const stamp = { seq: messages.length + 1, ts: new Date().toISOString() };
      if (command === 'post') return post(msg, state, stamp, append);
      const out = privatePath(f['--out']);
      if (out.startsWith(path + '.lock' + sep)) throw Error('packet inside board lock');
      const outDir = realpathSync(dirname(out));
      if ([...meta.roots, ...(meta.repo ? [meta.repo] : [])].some(root => within(canonicalPath(root), outDir))) {
        throw Error('packet must be outside citation roots');
      }
      return packet(meta, messages, out, stamp, append, frozen);
    }, validate);
  });
}

export function failure(error) {
  return { ok: false, reason: error instanceof SyntaxError ? 'invalid JSON' : error.message,
    ...(error?.retryable === true && { retryable: true }) };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--help') console.log(help);
  else {
    let code = 1;
    try {
      const args = parseBoardArgs(argv);
      code = 2;
      console.log(JSON.stringify(await runBoard(args)));
    } catch (error) {
      console.log(JSON.stringify(failure(error)));
      process.exitCode = code;
    }
  }
}
