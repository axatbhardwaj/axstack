import { locateInstructionBlock, stripRetiredRouting } from './instructions.js';
import { PROFILE, requireSafe } from './context-files.js';

// Reserve Axstack comments except known metadata, because a misspelled
// delimiter cannot establish ownership of an instruction block.
const marker = /<!--\s*axstack(?!-(?:author|automation|meta|review|scope)(?=[\s:]))/gi;

export function profileText(files, name) {
  const text = files.read(`${PROFILE}/${name}.md`)?.text ?? null;
  if (name === 'legacy' && text === null) return null;
  requireSafe(text?.trim() && !text.match(marker));
  return text;
}

// Historical v1 snapshots still need the original marker checks without migration.
function validateUnmanaged(text) {
  const routing = locateInstructionBlock(text);
  requireSafe((text.match(marker)?.length ?? 0) === (routing ? 2 : 0));
  if (routing) requireSafe(routing.block.endsWith('<!-- axstack:end -->'));
}

export function projectContext(input, core, legacy) {
  const text = stripRetiredRouting(input);
  validateUnmanaged(text);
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

const begin = '<!-- axstack-context:begin v1 -->\n';
const end = '<!-- axstack-context:end -->\n';

export function splitContext(text, separator) {
  if (separator === null || !text.includes(begin)) {
    validateUnmanaged(text);
    return null;
  }
  requireSafe(['', '\n', '\n\n'].includes(separator));
  locateInstructionBlock(text);
  const start = text.indexOf(begin);
  const finish = text.indexOf(end);
  requireSafe(finish > start && (!start || text[start - 1] === '\n'));
  const prefix = text.slice(0, start);
  const suffix = text.slice(finish + end.length);
  const body = text.slice(start + begin.length, finish);
  requireSafe(body.endsWith('\n') && !body.match(marker));
  // Validate both halves independently to reject nesting inside routing.
  validateUnmanaged(prefix);
  validateUnmanaged(suffix);
  requireSafe(prefix.endsWith(separator));
  return { prefix, suffix, block: text.slice(start, finish + end.length) };
}

export function projectFile(before, owner, verb, core, legacy) {
  const input = before?.text ?? '';
  const text = verb === 'install' ? stripRetiredRouting(input) : input;
  const current = splitContext(text, owner?.separator ?? null);
  const block = core && projectContext('', core, null);
  if (current) {
    if (current.block !== owner.block) return { status: 'locally modified' };
    const status = current.block === block && text === input ? 'current' : 'outdated';
    if (verb === 'uninstall') {
      const prefix = current.prefix.slice(0, current.prefix.length - owner.separator.length);
      return { status, separator: null, text: prefix + current.suffix };
    }
    return { status, separator: owner.separator, text: current.prefix + block + current.suffix };
  }
  if (owner) return { status: 'missing' };
  if (verb === 'uninstall') return { status: 'missing', separator: null, text: before?.text ?? null };
  const separator = !text || legacy ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  return { status: 'missing', separator, text: projectContext(text, core, legacy) };
}
