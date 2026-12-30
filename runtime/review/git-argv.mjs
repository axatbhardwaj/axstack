// Adapted from Axstack 12.0.0, skills/axstack/scripts/git-argv.js (MIT, see LICENSE).
import { spawnSync } from 'node:child_process';

// Disable repository-controlled hooks and fsmonitor before any Git subcommand.
export function gitArgv(...args) {
  return ['git', '--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args];
}

export function gitEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('GIT_')));
}

// Never let a size limit or process error turn partial Git output into evidence.
export function runGit(repo, ...args) {
  const [command, ...argv] = gitArgv('-C', repo, ...args);
  const result = spawnSync(command, argv, {
    env: { ...gitEnv(), GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: Infinity,
  });
  if (result.error) throw result.error;
  return result;
}
