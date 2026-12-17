import { closeSync, constants, fstatSync, openSync, readdirSync } from 'node:fs';
import { profileText } from './context-block.js';
import { GEMINI, PROFILE, requireSafe } from './context-files.js';
import { hashContent } from './manifest.js';

const directory = `${PROFILE}/modules`;
const runtimes = new Map([
  ['.claude/CLAUDE.md', 'claude'],
  ['.codex/AGENTS.md', 'codex'],
  ['.config/opencode/AGENTS.md', 'opencode'],
  [GEMINI, 'antigravity'],
]);
const all = [...runtimes.values()];

function names(files) {
  const stat = files.inspect(directory);
  if (!stat) return [];
  requireSafe(stat.isDirectory());
  const path = `${files.home}/${directory}`;
  const fd = openSync(path, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    requireSafe(opened.dev === stat.dev && opened.ino === stat.ino);
    const dir = process.platform === 'linux' ? `/proc/self/fd/${fd}` : path;
    const entries = readdirSync(dir).filter(name => name.endsWith('.md'));
    files.inspect(directory);
    return entries.sort();
  } finally {
    closeSync(fd);
  }
}

function parse(name, text) {
  const lines = text.split(/\r?\n/);
  const end = lines.indexOf('---', 1);
  requireSafe(lines[0] === '---' && end > 1 && lines.slice(end + 1).join('\n').trim());
  const fields = new Map();
  for (const line of lines.slice(1, end)) {
    const match = /^(when|inline|runtimes):[ \t]+(.+)$/.exec(line);
    requireSafe(match && !fields.has(match[1]) && match[2].trim());
    const value = match[2].trim();
    requireSafe(!/\p{Cc}/u.test(value));
    fields.set(match[1], value);
  }
  const when = fields.get('when');
  const inline = fields.get('inline');
  const targets = fields.get('runtimes')?.split(',').map(value => value.trim()) ?? all;
  requireSafe(when && targets.every(value => all.includes(value)) &&
    new Set(targets).size === targets.length);
  const line = `- ${when} → \`~/${directory}/${name}\`${inline ? ` — ${inline}` : ''}`;
  return { name, hash: hashContent(text), line, targets };
}

export function readModules(files) {
  return names(files).map(name => {
    requireSafe(/^[a-z0-9][a-z0-9_-]*\.md$/.test(name));
    return parse(name, profileText(files, `modules/${name.slice(0, -3)}`));
  });
}

export function indexedCore(profile, path) {
  if (!profile) return;
  const { core, modules } = profile;
  const runtime = runtimes.get(path);
  requireSafe(runtime);
  const lines = modules.filter(entry => entry.targets.includes(runtime)).map(entry => entry.line);
  if (!lines.length) return core;
  return [
    core, '## On-demand modules',
    'Read only matching files when their triggers apply, because unrelated modules are optional.',
    'Hold if a necessary check is missing, because no module or omission grants authority.',
    ...lines, '',
  ].join('\n');
}
