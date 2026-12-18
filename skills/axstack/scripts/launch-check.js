#!/usr/bin/env bun
// Inert scaffold: launch-check modes land in a later commit.

export function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log('Usage: bun launch-check.js compare|verify-cancel [flags] [--json]\nNot implemented yet. Output never grants authority.');
    return 0;
  }
  console.error('launch-check: not implemented');
  return 1;
}

if (import.meta.main) process.exitCode = main(Bun.argv.slice(2));
