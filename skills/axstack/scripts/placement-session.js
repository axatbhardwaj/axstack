#!/usr/bin/env -S bun --no-env-file
// Foreground read-only placement guard: one driver process from pre-save recheck to consume.
import { accessSync, constants, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { createPlacementAdmission, derivePlacement } from './placement-reserve.js';

const HELP = `Usage: bun <installed skill>/scripts/placement-session.js --cli /absolute/path/to/axstack
       bun <installed skill>/scripts/placement-session.js --help

Foreground placement guard for one driver run. Start it before collecting the
pre-save recheck and keep the same process until the consume answer, because
it admits only observations captured after it started and keeps the prepared
request in memory only.

Protocol: one JSON object per newline-terminated stdin line and one JSON
answer per stdout line.
  {"op":"rank","input":<derivePlacement input>}
  {"op":"prepare","input":<pre-save input>,"request":<exact delegate_task arguments>}
  {"op":"consume","input":<saved input>,"request":<the same delegate_task arguments>}
Lines must be valid UTF-8 JSON of at most 32 MiB with no duplicate keys.
Inputs need live observations ("live" and "trustedOrigin") and omit "now",
because the session reads its own clock. Every answer has "op", "ok", "hold"
and "grantsAuthority": false. The first answer is {"op":"ready"} with the
resolved CLI path and the last is {"op":"exit"}.

Each operation derives version 2 live evidence, writes it to private scratch
and runs '<cli> load --local <evidence host> --placement-evidence <file> --json'
once. rank returns the CLI "exitCode" and ranked "placement". prepare and
consume need CLI exit 0. prepare claims the reservation once for this process.
The line after a successful prepare must be its consume: any other line,
malformed or not, forfeits the prepared request. consume is one-time and
spends the prepared request whether or not it passes. ok:true from consume
means the driver itself may make that one delegate_task call with exactly
that request. Any other answer holds the assignment.
The session grants no authority and never calls T3, delegates, saves records
or retries.

Interruption: SIGINT, SIGTERM or SIGHUP, or end of input after any prepare
that lacked its successful consume, even if later work succeeded, prints
{"op":"exit","ok":false,"hold":...} and exits nonzero. Then reconcile the
saved attempt from T3 history and never resubmit it.

Side effects: one private 0700 scratch directory under TMPDIR holds each 0600
evidence file only while the CLI runs and is removed on exit. The CLI runs its
read-only load probes. No other files, services or network calls.

Exit codes: 0 end of input with nothing owed, 1 usage error,
            2 end of input after any prepared request went unconsumed,
            128+signal on interruption.
`;
const OPS = ['rank', 'prepare', 'consume'];
const MAX_LINE_BYTES = 32 * 1024 * 1024;
const MAX_CLI_BYTES = 4 * 1024 * 1024;
const CLI_TIMEOUT_MS = 60_000;
const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };
const INTERRUPTED = 'session ended before a successful consume; reconcile the saved attempt and never resubmit';
const utf8 = new TextDecoder('utf-8', { fatal: true });
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length
  && keys.every((key) => Object.hasOwn(value, key));
const write = (value) => writeSync(1, `${JSON.stringify({ ...value, grantsAuthority: false })}\n`);

function usage(message) {
  console.error(`placement-session: ${message}\n\n${HELP}`);
  process.exit(1);
}

function parseArgs(argv) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log(HELP);
    process.exit(0);
  }
  if (argv.length !== 2 || argv[0] !== '--cli') usage('expected --cli /absolute/path/to/axstack');
  const cli = argv[1];
  if (!cli.startsWith('/')) usage('--cli must be an absolute path');
  try {
    if (!statSync(cli).isFile()) throw new Error('not a file');
    accessSync(cli, constants.X_OK);
  } catch {
    usage('--cli must name an executable file');
  }
  return realpathSync(cli);
}

// Scans text that JSON.parse accepted, because JSON.parse keeps the last duplicate.
function duplicateKeys(text) {
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const top = stack.at(-1);
    if (text[i] === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      if (top?.keys && top.expectKey) {
        const key = JSON.parse(text.slice(i, end + 1));
        if (top.keys.has(key)) return true;
        top.keys.add(key);
        top.expectKey = false;
      }
      i = end;
    } else if (text[i] === '{') stack.push({ keys: new Set(), expectKey: true });
    else if (text[i] === '[') stack.push({ keys: null });
    else if (text[i] === '}' || text[i] === ']') stack.pop();
    else if (text[i] === ',' && top?.keys) top.expectKey = true;
  }
  return false;
}

// Strict UTF-8 JSON without duplicate keys, or undefined.
function strictJson(bytes) {
  try {
    const text = utf8.decode(bytes);
    const value = JSON.parse(text);
    return duplicateKeys(text) ? undefined : value;
  } catch {
    return undefined;
  }
}

// Yields each newline-terminated line as bytes, or null when oversized or unterminated.
async function* lines(stream) {
  let parts = [];
  let size = 0;
  for await (const chunk of stream) {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      const piece = chunk.subarray(start, end);
      yield size + piece.length > MAX_LINE_BYTES ? null : Buffer.concat([...parts, piece]);
      parts = [];
      size = 0;
      start = end + 1;
    }
    size += chunk.length - start;
    if (size > MAX_LINE_BYTES) parts = [];
    else parts.push(chunk.slice(start));
  }
  if (size > 0) yield null;
}

async function readBounded(stream) {
  const parts = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_CLI_BYTES) return null;
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

function createSession(cli) {
  // The guard starts before any capture it will admit.
  const admission = createPlacementAdmission();
  const scratch = mkdtempSync(`${(Bun.env.TMPDIR || '/tmp').replace(/\/+$/, '')}/axstack-placement-session-`);
  let child = null;
  let sequence = 0;
  let closed = false;

  async function rankLive(evidence) {
    const file = `${scratch}/evidence-${++sequence}.json`;
    writeFileSync(file, JSON.stringify(evidence), { mode: 0o600, flag: 'wx' });
    try {
      child = Bun.spawn([cli, 'load', '--local', evidence.local.host, '--placement-evidence', file, '--json'],
        { cwd: scratch, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: CLI_TIMEOUT_MS });
      const stdout = await readBounded(child.stdout);
      if (stdout === null) child.kill('SIGKILL');
      const exitCode = await child.exited;
      const ranked = stdout === null ? undefined : strictJson(stdout);
      return { exitCode, ranked: object(ranked) ? ranked : null };
    } finally {
      child = null;
      rmSync(file, { force: true });
    }
  }

  // Derives live evidence and ranks it once; any failure is a fixed hold text without input data.
  async function evaluate(input) {
    const held = (hold) => ({ hold, report: null, ranked: null, exitCode: null });
    if (!object(input.live) || !object(input.trustedOrigin)) return held('live observations required');
    try {
      const report = derivePlacement({ ...input, now: Date.now() });
      if (report.hold) return held(report.hold);
      if (report.evidence?.schemaVersion !== 2 || !object(report.evidence.live)) {
        return held('derived live evidence required');
      }
      const load = await rankLive(report.evidence);
      const hold = load.exitCode === 0 && load.ranked ? null : `load CLI exited ${load.exitCode} without a result`;
      return { report, ...load, hold };
    } catch {
      return held('placement input rejected');
    }
  }

  async function handle(line, awaitingConsume) {
    const message = line === null ? undefined : strictJson(line);
    const op = OPS.includes(message?.op) ? message.op : null;
    if (awaitingConsume && op !== 'consume') return { op, ok: false, hold: 'prepared request forfeited by a gap' };
    if (!op) return { op, ok: false, hold: 'line must be bounded strict JSON with op rank, prepare or consume' };
    const keys = op === 'rank' ? ['op', 'input'] : ['op', 'input', 'request'];
    if (!exact(message, keys) || !object(message.input) || (op !== 'rank' && !object(message.request))) {
      return { op, ok: false, hold: `${op} takes exactly ${keys.join(', ')} with object values` };
    }
    if (Object.hasOwn(message.input, 'now')) {
      return { op, ok: false, hold: 'input.now must be omitted; the session reads its own clock' };
    }
    const { report, ranked, exitCode, hold } = await evaluate(message.input);
    if (op === 'rank') {
      const routes = ranked?.placement?.routes;
      const ok = !hold && Array.isArray(routes) && routes.length > 0;
      return { op, ok, hold: ok ? null : hold ?? 'no ranked route', exitCode, placement: ok ? ranked.placement : null };
    }
    const admitted = op === 'prepare'
      ? !hold && admission.prepare(report, ranked, message.request)
      : admission.consume(hold ? null : report, ranked, message.request) && !hold;
    return { op, ok: admitted, exitCode, hold: admitted ? null : hold ?? `${op} refused by the placement admission` };
  }

  function close(ok, hold, code) {
    if (closed) return;
    closed = true;
    child?.kill('SIGKILL');
    rmSync(scratch, { recursive: true, force: true });
    write({ op: 'exit', ok, hold });
    process.exit(code);
  }

  return {
    async serve(stream) {
      write({ op: 'ready', ok: true, hold: null, cli });
      let awaitingConsume = false;
      // Sticky until exit, so that later disjoint work never hides an earlier forfeiture.
      let forfeited = false;
      for await (const line of lines(stream)) {
        const answer = await handle(line, awaitingConsume);
        if (awaitingConsume) {
          // Any line after a prepare spends it; consume already did unless it was refused early.
          admission.consume(null, null, null);
          forfeited ||= !(answer.op === 'consume' && answer.ok);
        }
        awaitingConsume = answer.op === 'prepare' && answer.ok;
        write(answer);
      }
      if (forfeited || awaitingConsume) close(false, INTERRUPTED, 2);
      else close(true, null, 0);
    },
    interrupt(signal) {
      close(false, INTERRUPTED, 128 + SIGNALS[signal]);
    },
  };
}

if (import.meta.main) {
  const session = createSession(parseArgs(process.argv.slice(2)));
  for (const signal of Object.keys(SIGNALS)) process.on(signal, () => session.interrupt(signal));
  await session.serve(Bun.stdin.stream());
}
