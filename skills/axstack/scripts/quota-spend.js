#!/usr/bin/env bun
// axstack quota spend: inert scaffold, so that tests fail on behaviour rather than a missing module.

export async function main(argv) {
  void argv;
  console.error('axstack-quota spend: not implemented');
  return 1;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
