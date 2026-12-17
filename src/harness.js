import { contextFiles, requireSafe } from './context-files.js';
import { mergeStatusLine } from './harness-toml.js';

/** @type {[string, string, number][]} */
const assets = [
  ['claude-statusline.sh', '.claude/statusline-command.sh', 0o700],
  ['claude-gitignore', '.claude/.gitignore', 0o600],
  ['codex-status-line.toml', '.codex/config.toml', 0o600],
];

function checkTarget(files, path, env) {
  const claude = path.startsWith('.claude/');
  const redirect = claude ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME;
  requireSafe(redirect === undefined || redirect === `${files.home}/${path.split('/')[0]}`);
  if (claude) requireSafe(!files.inspect('.claude/.git'));
}

function plan(files, env, destinations) {
  const changes = [];
  const expected = new Map();
  for (const [name, path, mode] of assets) {
    const source = `.config/axstack/harness/${name}`;
    const row = { path, status: 'held' };
    destinations.push(row);
    const input = files.read(source);
    expected.set(source, input);
    if (!input) {
      row.status = 'skipped';
      continue;
    }
    checkTarget(files, path, env);
    const before = files.read(path);
    expected.set(path, before);
    const text = path.endsWith('.toml')
      ? mergeStatusLine(before?.text ?? '', input.text) : input.text;
    if (before?.text === text) {
      row.status = 'current';
      continue;
    }
    requireSafe(!before || path.endsWith('.toml'));
    const output = { text, mode: before?.mode ?? mode, gid: before?.gid ?? process.getegid() };
    row.status = 'missing';
    changes.push({ path, before, output, row });
  }
  return { changes, expected };
}

function applyChanges(files, env, changes, expected, afterWrite) {
  function verify() {
    for (const [path, value] of expected) {
      if (!path.startsWith('.config/')) checkTarget(files, path, env);
      requireSafe(Bun.deepEquals(files.read(path), value, true));
    }
  }

  const written = [];
  try {
    for (const change of changes) {
      const { path, output, row } = change;
      verify();
      files.directory(path.split('/')[0]);
      files.replace(path, output, verify);
      written.push(change);
      files.inspect(path, true);
      expected.set(path, output);
      row.status = 'installed';
      afterWrite?.(path);
    }
    verify();
  } catch (error) {
    for (const { path, before, output, row } of written.reverse()) {
      try {
        files.replace(path, before, () => {
          checkTarget(files, path, env);
          requireSafe(Bun.deepEquals(files.read(path), output, true));
        });
        row.status = 'rolled-back';
      } catch {
        row.status = 'held';
      }
    }
    throw error;
  }
}

export function runHarness(home, verb, apply, afterWrite = undefined, env = {}) {
  const destinations = [];
  const held = { action: 'held', destinations };
  try {
    requireSafe(!home.split('/').some(part => ['.claude-alt', '.codex-alt'].includes(part)));
    const files = contextFiles(home);
    const { changes, expected } = plan(files, env, destinations);
    if (verb === 'doctor') return changes.length ? held : { action: 'current', destinations };
    if (!apply) return { action: 'preview', destinations };
    applyChanges(files, env, changes, expected, afterWrite);
    return { action: changes.length ? 'applied' : 'unchanged', destinations };
  } catch {
    return held;
  }
}

const HELP = `Usage: axstack harness install [--apply] [--json]
       axstack harness doctor [--json]
Opt in with private UTF-8 templates under ~/.config/axstack/harness/
  claude-statusline.sh   -> ~/.claude/statusline-command.sh
  claude-gitignore       -> ~/.claude/.gitignore
  codex-status-line.toml -> ~/.codex/config.toml (only [tui] status_line)
Install previews by default. Only install --apply creates directories and
files or adds a missing setting. Doctor checks without writes. Missing
templates are skipped. Conflicts hold the entire install. No script runs.
--json prints the action and destination statuses.
Exit 0 success, 1 invalid arguments, 2 unsafe or incomplete.`;

export function harnessCli(argv) {
  const [verb, ...args] = argv;
  const valid = verb === 'install' || verb === 'doctor';
  if ((verb === '--help' && !args.length) || (valid && args.length === 1 && args[0] === '--help')) {
    console.log(HELP);
    return 0;
  }
  if (!valid || new Set(args).size !== args.length ||
    args.some(arg => arg !== '--json' && !(verb === 'install' && arg === '--apply'))) {
    console.error(HELP);
    return 1;
  }
  const result = runHarness(Bun.env.HOME, verb, args.includes('--apply'), undefined, Bun.env);
  if (args.includes('--json')) console.log(JSON.stringify(result));
  else {
    console.log(result.action);
    for (const row of result.destinations) console.log(row.path, row.status);
  }
  return result.action === 'held' ? 2 : 0;
}
