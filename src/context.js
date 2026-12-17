import {
  closeSync, constants, fstatSync, lstatSync, openSync,
  readFileSync, readlinkSync, realpathSync,
} from 'node:fs';
import { locateInstructionBlock } from './instructions.js';

const PROFILE = '.config/axstack/context';
const GEMINI = '.gemini/GEMINI.md';
const FILES = [
  ['.claude/CLAUDE.md', '.claude-alt/CLAUDE.md'],
  ['.codex/AGENTS.md', '.codex-alt/AGENTS.md'],
  ['.config/opencode/AGENTS.md'],
  [GEMINI],
];

function requireSafe(condition) {
  if (!condition) throw new Error('unsafe context input');
}

function checkOwner(stat) {
  requireSafe(stat.uid === process.geteuid());
  if (!stat.isSymbolicLink()) requireSafe(!(stat.mode & 0o022));
}

// Only the final component of an alternate may be a symlink.
function inspect(home, path) {
  let current = home;
  for (const part of path.split('/')) {
    current = `${current}/${part}`;
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return null;
    checkOwner(stat);
    if (current === `${home}/${path}`) return stat;
    requireSafe(stat.isDirectory());
  }
}

function read(home, path) {
  const stat = inspect(home, path);
  if (!stat) return null;
  requireSafe(stat.isFile() && stat.nlink === 1);
  const fd = openSync(`${home}/${path}`,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    checkOwner(opened);
    requireSafe(opened.dev === stat.dev && opened.ino === stat.ino &&
      opened.nlink === 1 && opened.isFile());
    const text = new TextDecoder('utf-8', {
      fatal: true, ignoreBOM: true,
    }).decode(readFileSync(fd));
    requireSafe(!text.includes('\0'));
    return text;
  } finally {
    closeSync(fd);
  }
}

function checkAlias(home, alias, path, exists) {
  const stat = inspect(home, alias);
  if (!stat) return false;
  requireSafe(exists && stat.isSymbolicLink());
  const link = readlinkSync(`${home}/${alias}`);
  requireSafe(link === `${home}/${path}` || link === `../${path}`);
  return true;
}

// Reserve Axstack comments except known metadata, because a misspelled
// delimiter cannot establish ownership of an instruction block.
const marker = /<!--\s*axstack(?!-(?:author|automation|meta|review|scope)(?=[\s:]))/gi;

function profileText(home, name) {
  const text = read(home, `${PROFILE}/${name}.md`);
  if (name === 'legacy' && text === null) return null;
  requireSafe(text?.trim() && !text.match(marker));
  return text;
}

export function projectContext(text, core, legacy) {
  const routing = locateInstructionBlock(text);
  requireSafe((text.match(marker)?.length ?? 0) === (routing ? 2 : 0));
  if (routing) requireSafe(routing.block.endsWith('<!-- axstack:end -->'));
  const body = core.endsWith('\n') ? core : `${core}\n`;
  const block = `<!-- axstack-context:begin v1 -->\n${body}<!-- axstack-context:end -->\n`;
  if (!text) return block;
  if (!legacy) {
    const separator = text.endsWith('\n') ? '\n' : '\n\n';
    return `${text}${separator}${block}`;
  }
  requireSafe(text.startsWith(legacy));
  const suffix = text.slice(legacy.length);
  // Keep CRLF together, because a prefix ending between its bytes is not a full line.
  requireSafe(!(legacy.endsWith('\r') && suffix.startsWith('\n')));
  requireSafe(!suffix || legacy.endsWith('\n') || /^\r?\n/.test(suffix));
  return `${block}${suffix}`;
}

function preview(home) {
  const destinations = [];
  const gaps = [];
  const held = { action: 'held', destinations, gaps };
  try {
    requireSafe(home?.startsWith('/') && home !== '/' &&
      realpathSync(home) === home);
    const stat = lstatSync(home);
    checkOwner(stat);
    requireSafe(stat.isDirectory());
  } catch {
    gaps.push('Unsafe HOME');
    return held;
  }

  function check(path, operation) {
    try {
      return operation();
    } catch {
      gaps.push(`Cannot safely preview ${path}`);
    }
  }

  const core = check('core.md', () => profileText(home, 'core'));
  const legacy = check('legacy.md', () => profileText(home, 'legacy'));
  for (const [path, alias] of FILES) {
    const text = check(path, () => read(home, path));
    const targets = [path];
    if (alias && check(alias, () =>
      checkAlias(home, alias, path, typeof text === 'string'))) {
      targets.push(alias);
    }
    if (!core || legacy === undefined || text === undefined) continue;
    check(path, () => {
      const bytes = Buffer.byteLength(projectContext(text ?? '', core, legacy));
      destinations.push({ path, targets, bytes });
      if (path === GEMINI && bytes > 24000) {
        gaps.push(`${path} exceeds 24000 bytes`);
      }
    });
  }
  return gaps.length ? held : { action: 'preview', destinations, gaps };
}

const HELP = `Usage: axstack context install [--json]
Read-only preview of ~/.config/axstack/context/core.md and optional
legacy.md against Claude, Codex, OpenCode and Antigravity instructions.
Existing alternate links must point directly to their primary.
--json prints destinations, targets, projected bytes and gaps.
Preview writes no files, launches no services and grants no approvals.
For uncached Bun source runs set BUN_RUNTIME_TRANSPILER_CACHE_PATH=0.
Exit 0 for preview, 2 for held, 1 for invalid arguments.`;

export function contextCli(args) {
  if (args[0] === 'install') args = args.slice(1);
  else if (args.length !== 1 || args[0] !== '--help') throw new Error(HELP);
  if (args.length === 1 && args[0] === '--help') {
    console.log(HELP);
    return 0;
  }
  if (args.length > 1 || (args.length && args[0] !== '--json')) {
    throw new Error(HELP);
  }
  const plan = preview(Bun.env.HOME);
  if (args.length) console.log(JSON.stringify(plan));
  else {
    console.log(`Context install: ${plan.action}`);
    for (const item of plan.destinations) {
      console.log(`${item.path}: ${item.bytes} bytes (${item.targets.join(', ')})`);
    }
    for (const gap of plan.gaps) console.log(gap);
  }
  return plan.gaps.length ? 2 : 0;
}
