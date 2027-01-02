#!/bin/sh
# Compile tools/cli.ts into one binary. Usage: scripts/build.sh [OUTFILE]
# Bun writes its temporary file in the current directory, so run this from a fast disk.
set -eu
root=$(dirname "$(realpath "$0")")/..
out=${1:-$root/dist/axstack}
mkdir -p "$(dirname "$out")"
# Ignore .env and bunfig.toml in the caller's directory, because axstack runs anywhere.
exec bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  "$root/tools/cli.ts" --outfile "$out"
