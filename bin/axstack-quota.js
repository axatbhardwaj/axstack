#!/usr/bin/env -S bun --no-env-file
// axstack-quota: paced subscription status, role picks, saved default and manual holds.
import { main } from '../skills/axstack/scripts/quota.js';

process.exitCode = await main(process.argv.slice(2));
