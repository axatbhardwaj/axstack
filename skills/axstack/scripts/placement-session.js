#!/usr/bin/env -S bun --no-env-file
// Foreground read-only placement guard: one driver process from pre-save recheck to consume.
import { accessSync, constants, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { constants as os, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPlacementAdmission, derivePlacement } from './placement-reserve.js';

const HELP = `Usage: bun <installed skill>/scripts/placement-session.js --cli /absolute/path/to/axstack
       bun <installed skill>/scripts/placement-session.js --help

Foreground placement guard for one driver run. Start it before collecting the
pre-save recheck and keep the same process until the consume answer, because
it admits only observations captured after it started and keeps the prepared
request in memory only.

Protocol: one JSON object per stdin line and one JSON answer per stdout line.
  {"op":"rank","input":<derivePlacement input>}
  {"op":"prepare","input":<pre-save input>,"request":<exact delegate_task arguments>}
  {"op":"consume","input":<saved input>,"request":<the same delegate_task arguments>}
Inputs omit "now", because the session reads its own clock. Every answer has
"op", "ok", "hold" and "grantsAuthority": false. The first answer is
{"op":"ready"} with the resolved CLI path and the last is {"op":"exit"}.

Each operation derives placement, writes the evidence to private scratch and
runs '<cli> load --local <evidence host> --placement-evidence <file> --json'
once. rank returns the CLI "exitCode" and ranked "placement". prepare claims
the reservation once for this process. consume is one-time and clears the
prepared request whether or not it passes. ok:true from consume means the
driver itself may make that one delegate_task call with exactly that request.
Any other answer holds the assignment. The session grants no authority and
never calls T3, delegates, saves records or retries.

Interruption: SIGINT, SIGTERM or SIGHUP, or end of input after a prepare
without consume, prints {"op":"exit","ok":false,"hold":...} and exits nonzero.
Then reconcile the saved attempt from T3 history and never resubmit it.

Side effects: one private 0700 scratch directory under TMPDIR holds each 0600
evidence file only while the CLI runs and is removed on exit. The CLI runs its
read-only load probes. No other files, services or network calls.

Exit codes: 0 end of input with nothing prepared, 1 usage error,
            2 end of input with a prepared request, 128+signal on interruption.
`;
const OPS = ['rank', 'prepare', 'consume'];
const CLI_TIMEOUT_MS = 60_000;
const INTERRUPTED = 'session ended before consume; reconcile the saved attempt and never resubmit';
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

function createSession(cli) {
  // The guard starts before any capture it will admit.
  const admission = createPlacementAdmission();
  const scratch = mkdtempSync(join(tmpdir(), 'axstack-placement-session-'));
  let prepared = false;
  let child = null;
  let sequence = 0;
  let closed = false;

  async function rankLive(evidence) {
    const file = join(scratch, `evidence-${++sequence}.json`);
    writeFileSync(file, JSON.stringify(evidence), { mode: 0o600, flag: 'wx' });
    try {
      child = Bun.spawn([cli, 'load', '--local', evidence.local.host, '--placement-evidence', file, '--json'],
        { cwd: scratch, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: CLI_TIMEOUT_MS });
      const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
      let ranked = null;
      try { ranked = JSON.parse(stdout); } catch { /* Held below. */ }
      return { exitCode, ranked };
    } finally {
      child = null;
      rmSync(file, { force: true });
    }
  }

  async function handle(line) {
    let message;
    try { message = JSON.parse(line); } catch { return { op: null, ok: false, hold: 'line is not JSON' }; }
    const op = OPS.includes(message?.op) ? message.op : null;
    if (!op) return { op, ok: false, hold: 'op must be rank, prepare or consume' };
    const keys = op === 'rank' ? ['op', 'input'] : ['op', 'input', 'request'];
    if (!exact(message, keys) || !object(message.input) || (op !== 'rank' && !object(message.request))) {
      return { op, ok: false, hold: `${op} takes exactly ${keys.join(', ')} with object values` };
    }
    if (Object.hasOwn(message.input, 'now')) {
      return { op, ok: false, hold: 'input.now must be omitted; the session reads its own clock' };
    }
    let report = null;
    let load = { exitCode: null, ranked: null };
    let hold = null;
    try {
      report = derivePlacement({ ...message.input, now: Date.now() });
      hold = report.hold ?? (report.evidence ? null : 'placement evidence unavailable');
      if (!hold) load = await rankLive(report.evidence);
    } catch (error) {
      hold = `placement input rejected: ${error.message}`;
    }
    if (op === 'rank') {
      const routes = load.ranked?.placement?.routes;
      const ok = !hold && load.exitCode === 0 && Array.isArray(routes) && routes.length > 0;
      return { op, ok, hold: ok ? null : hold ?? `load CLI exited ${load.exitCode} without a route`,
        exitCode: load.exitCode, placement: load.ranked?.placement ?? null };
    }
    // A failed consume still spends the prepared request.
    const admitted = op === 'prepare'
      ? !hold && admission.prepare(report, load.ranked, message.request)
      : admission.consume(hold ? null : report, load.ranked, message.request) && !hold;
    prepared = op === 'prepare' ? prepared || admitted : false;
    return { op, ok: admitted, exitCode: load.exitCode,
      hold: admitted ? null : hold ?? `${op} refused by the placement admission` };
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
    async serve() {
      write({ op: 'ready', ok: true, hold: null, cli });
      for await (const line of console) {
        if (line.trim() !== '') write(await handle(line));
      }
      if (prepared) close(false, INTERRUPTED, 2);
      else close(true, null, 0);
    },
    interrupt(signal) {
      close(false, INTERRUPTED, 128 + os.signals[signal]);
    },
  };
}

if (import.meta.main) {
  const session = createSession(parseArgs(process.argv.slice(2)));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => session.interrupt(signal));
  await session.serve();
}
