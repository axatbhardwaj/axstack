// Decision record for a private run file (inert scaffold).
const help = `Usage:
  bun skills/axstack/scripts/decision-record.js record --file PATH --input FILE|- [--json]
  bun skills/axstack/scripts/decision-record.js resume --file PATH --previous FILE [--json]
Not implemented yet. Output never grants authority.
`;

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  if (argv.includes('--help')) {
    io.stdout(help);
    return 0;
  }
  io.stderr('decision-record error: not implemented\n');
  return 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
