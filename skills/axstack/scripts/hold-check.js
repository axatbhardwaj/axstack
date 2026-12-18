// Read-only hold classifier for a proposed stop (inert scaffold).
const help = `Usage:
  bun skills/axstack/scripts/hold-check.js classify --input FILE|- [--json]
Not implemented yet. Output never grants authority.
`;

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  if (argv.includes('--help')) {
    io.stdout(help);
    return 0;
  }
  io.stderr('hold-check error: not implemented\n');
  return 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
