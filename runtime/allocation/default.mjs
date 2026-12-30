#!/usr/bin/env -S -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u NODE_V8_COVERAGE node
// Adapted from Axstack 12.0.0, skills/axstack/scripts/sync-default.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Timer entry for the saved New-chat default: a thin wrapper over `node runtime/allocation/quota.mjs default --json`.
import { main } from './quota.mjs';

const help = `Usage: node default.mjs [--settings FILE] [--dry-run | --apply] [--usage-file FILE]
  [--catalog-dir DIR] [--cache-file FILE] [--no-cache] [--now ISO]
Runs node runtime/allocation/quota.mjs default, pacing axstack-owner across
gemini-4-neon high, gpt-6.3-astra high and claude-opus-5-6 medium at or above 0.60x quotaPressure.
Opus first inside 0.06x band.
Any eligible incumbent stays until another leads by 0.20x.
  --settings FILE    T3 settings (default ~/.t3/userdata/settings.json)
  --usage-file FILE  Snapshot array instead of the configured cliproxy hub
  --catalog-dir DIR  T3 provider caches (default: caches beside userdata)
  --cache-file FILE  Quota cache (default $XDG_CACHE_HOME or ~/.cache, /axstack/quota.json)
  --no-cache         Skip the 90s fresh-cache read and never write quota.json
  --now ISO          Fixture clock; requires --usage-file
  --help             Print this help
Dry-run is the default and writes only the quota cache (never --settings or --usage-file). --apply writes ONLY global
defaultModelSelection in --settings via a sibling lock and atomic rename; symlinks refused.
When every pool is unknown the saved default in --settings is kept; probe provenance may still update the quota cache unless --no-cache is given. Output contains no secrets or emails.
Exit: 0 decision/unchanged, 1 input/I/O error, 2 held.`;

const VALUES = ['--settings', '--usage-file', '--catalog-dir', '--cache-file', '--now'];
const FLAGS = ['--dry-run', '--apply', '--no-cache'];

export async function syncDefault(args) {
  if (args.includes('--help')) { console.log(help); return 0; }
  for (let i = 0; i < args.length; i++) {
    if (VALUES.includes(args[i])) i++;
    else if (!FLAGS.includes(args[i])) { console.error(`sync-default: unknown argument ${args[i]}`); return 1; }
  }
  return main(['default', ...args, '--json']);
}

if (import.meta.main) process.exitCode = await syncDefault(process.argv.slice(2));
