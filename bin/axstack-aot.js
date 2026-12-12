// Build from source only. Bun forbids macros in installed node_modules packages.
import { buildPackageRoot } from '../src/build-root.js' with { type: 'macro' };
import { main } from './axstack.js';

await main(buildPackageRoot());
