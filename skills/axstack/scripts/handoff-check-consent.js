// Read-only comparison of a consent reference's scope with a verified scope. Evidence only, never a grant.
// Inert scaffold: the compare mode lands with its tests.

export function main(_argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  io.stderr('handoff-check-consent error: not implemented\n');
  return 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
