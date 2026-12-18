// Read-only ready-idle check. Scaffold only: list is not implemented yet.

/** @param {unknown} _s @returns {string | null} */
export const ticketId = (_s) => null;

export function main(args, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  if (args.includes('--help')) {
    io.stdout('Usage:\n  bun skills/axstack/scripts/ready-idle.js list [--now ISO] [--json] < input.json\n');
    return 0;
  }
  io.stderr('ready-idle error: list is not implemented\n');
  return 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
