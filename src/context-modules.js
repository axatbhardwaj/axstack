import { closeSync, constants, fstatSync, openSync, readdirSync } from 'node:fs';
import { profileText } from './context-block.js';
import { GEMINI, PROFILE, requireSafe } from './context-files.js';
import { MODULE_DIRS } from './context-layout.js';
import { hashContent } from './manifest.js';

const directory = `${PROFILE}/modules`;
const runtimes = new Map([
  ['.claude/CLAUDE.md', 'claude'],
  ['.codex/AGENTS.md', 'codex'],
  ['.config/opencode/AGENTS.md', 'opencode'],
  [GEMINI, 'antigravity'],
]);
const all = [...runtimes.values()];

// List Markdown names in a profile directory, or null when it is absent.
export function listMarkdown(files, directory) {
  const stat = files.inspect(directory);
  if (!stat) return null;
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

// Parse a closed front matter set, because unknown keys cannot be routed safely.
export function frontMatter(text, keys) {
  const lines = text.split(/\r?\n/);
  const end = lines.indexOf('---', 1);
  const body = lines.slice(end + 1).join('\n');
  requireSafe(lines[0] === '---' && end > 1 && body.trim());
  const pattern = new RegExp(`^(${keys.join('|')}):[ \\t]+(.+)$`);
  const fields = new Map();
  for (const line of lines.slice(1, end)) {
    const match = pattern.exec(line);
    requireSafe(match && !fields.has(match[1]) && match[2].trim());
    // Check the raw value before trimming, because trim() strips \v and \f that must still hold.
    requireSafe(!/[^\P{Cc}\t]/u.test(match[2]));
    const value = match[2].trim();
    requireSafe(!/\p{Cc}/u.test(value));
    fields.set(match[1], value);
  }
  return { fields, body };
}

export function parseModule(name, text) {
  const { fields } = frontMatter(text, ['when', 'inline', 'runtimes']);
  const when = fields.get('when');
  const inline = fields.get('inline');
  const targets = fields.get('runtimes')?.split(',').map(value => value.trim()) ?? all;
  requireSafe(when && targets.every(value => all.includes(value)) &&
    new Set(targets).size === targets.length);
  const line = `- ${when} → \`~/${directory}/${name}\`${inline ? ` — ${inline}` : ''}`;
  return { name, hash: hashContent(text), line, targets };
}

export function readModules(files) {
  const paths = MODULE_DIRS.flatMap((dir) =>
    (listMarkdown(files, `${PROFILE}/${dir}`) ?? []).map((name) => {
      requireSafe(/^[a-z0-9][a-z0-9_-]*\.md$/.test(name));
      return `${dir}/${name}`;
    }),
  );
  return paths.sort().map((path) => {
    const name = path.slice('modules/'.length);
    return parseModule(name, profileText(files, path.slice(0, -3)));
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
