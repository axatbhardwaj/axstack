// Inert scaffold: the check mode lands in the next commit.
export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  if (argv.includes('--help')) { io.stdout('Usage: bun scripts/tracker-receipt.js check --input FILE [--json]\n'); return 0; }
  io.stderr('tracker-receipt: not implemented\n');
  return 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
