// Handoff check: an inert scaffold. Every check prints nothing and exits 0 until the composer lands.
export const TERMS = ['hold', 'tracker', 'consent', 'forge', 'record'];

/** Inert: the forge term is unknown until the typed scope lands. */
export function forgeCheck() {
  return { term: 'forge', state: 'unknown', evidence: { reason: 'not implemented' } };
}

export function main(args, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  if (args.length === 1 && args[0] === '--help') io.stdout('Usage:\n  bun skills/axstack/scripts/handoff-check.js check --input FILE|- --decisions PATH [--json]\n');
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
