// Compile-time macro returning the package root for AOT-compiled binaries.
// During `bun build --compile`, Bun evaluates this function and inlines the
// literal package root path so local builds can locate skills/ and profiles/
// without relying on `/$bunfs`.
import { dirname } from './posixpath.js';

export function buildPackageRoot() {
  return dirname(import.meta.dir);
}
