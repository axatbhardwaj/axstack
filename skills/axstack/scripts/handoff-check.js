// Handoff check: before a run stops with a hold or a question, run the real read-only helpers and record the
// decisions. Inert scaffold: check is not implemented yet. It never grants authority.

export const TERMS = ['hold', 'tracker', 'consent', 'forge', 'record'];

const help = `Usage:
  bun skills/axstack/scripts/handoff-check.js check --input FILE|- --decisions PATH [--json]

Not implemented yet. Output never grants authority.
Exit codes: 0 every applicable term passes, 1 invalid input or usage, 2 any fail or unknown.`;

export function main(args, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  if (args.length === 1 && args[0] === '--help') { io.stdout(`${help}\n`); return 0; }
  io.stderr('handoff-check error: check is not implemented yet\n');
  return 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
