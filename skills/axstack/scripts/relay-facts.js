const help =
  'Usage: bun relay-facts.js observe --input - [--json]';

export function main(args) {
  if (args.at(-1) === '--help') {
    console.log(help);
    return 0;
  }
  if (args[0] !== 'observe') return 1;
  console.log(JSON.stringify({
    schemaVersion: 1, tool: 'relay-facts', mode: 'observe',
    terms: [], grantsAuthority: false, gaps: ['not implemented'],
    post: false, key: null, payload: { screens: [], bounced: [], cards: [] },
  }));
  return 2;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
