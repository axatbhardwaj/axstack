#!/bin/bash
# Prints the tests a pull request could break: "none", "all" or one test file per line.
# CI runs main's copy before any code from the pull request and outside its files.
# It reads only the commits HEAD^1 (main) and HEAD through Git and writes a scratch file here.
set -euo pipefail

git diff --raw --no-renames -z HEAD^1 HEAD > changes
paths=() text=yes
while IFS= read -rd '' change && IFS= read -rd '' path; do
  # Only an ordinary file edited in place can narrow the run.
  [[ $change =~ ^:100644\ 100644\ [0-9a-f]+\ [0-9a-f]+\ M$ ]] || { echo all; exit; }
  [[ $path =~ ^((docs|skills)/.*|[^/]+)\.md$ && $path != skills/axstack-anatomy/* ]] || text=no
  paths+=("$path")
done < changes

# The dot keeps a changed last line from being trimmed away.
without_version() { git show "$1:package.json" | sed -E 's/^  "version": "[^"]+",$/version/'; echo .; }
if [ "${#paths[@]}" = 0 ]; then
  echo all
elif [ "${paths[*]}" = package.json ] && [ "$(without_version HEAD^1)" = "$(without_version HEAD)" ]; then
  echo none
elif [ "$text" = yes ]; then
  # A test that never mentions docs or Markdown cannot notice an edit in them.
  git grep -lazE '\.md([^[:alnum:]_]|$)|docs/|README|AGENTS|CLAUDE' HEAD^1 -- 'tests/*.test.js' | tr '\0' '\n' | sed 's/^HEAD^1://'
else
  echo all
fi
