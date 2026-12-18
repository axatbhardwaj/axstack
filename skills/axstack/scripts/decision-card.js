// Inert scaffold: decision-card batch mode is not implemented yet.
export function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log('Usage: bun skills/axstack/scripts/decision-card.js batch --input FILE|- [--json]');
    return 0;
  }
  console.error('decision-card: not implemented');
  return 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
