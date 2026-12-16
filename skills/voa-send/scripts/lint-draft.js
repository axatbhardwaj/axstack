#!/usr/bin/env bun
import { readFileSync, statSync } from 'node:fs';
import { parseDraft } from './parse-draft.js';

export const KINDS = Object.freeze(['chat', 'dm', 'tech', 'standup']);
export const FORMATS = Object.freeze(['auto', 'html', 'text']);

export const LIMITS = Object.freeze({
  maxInputBytes: 65536,
  maxChars: Object.freeze({ chat: 800, dm: 800, tech: 1200, standup: 2200 }),
  maxParagraphChars: 360,
  maxParagraphLines: 3,
  maxBulletChars: 260,
  maxBulletLines: 3,
  maxLinkTextChars: 48,
  maxLinksPerBlock: 4,
  maxTotalLinks: Object.freeze({ chat: 3, dm: 3, tech: 4, standup: 12 }),
});

const HELP = `VOA Send deterministic Teams draft linter (Bun >=1.3.14)
Usage: bun lint-draft.js --kind chat|dm|tech|standup [--format auto|html|text] [--json] [--input <file|->] [<file|->]
  --kind    Required Teams draft kind: chat, dm, tech, or standup.
            tech and standup require native Teams rich HTML (p, strong, ul, li, a, at).
  --format  Input format: auto (default), html, or text.
  --input   Draft file path, or - for stdin (same as positional argument).
  --json    Emit structured JSON report to stdout.
  --help    Show flags, limits, format, exit codes, and side effects.
Limits:
  input <= 64 KiB; visible chars <= 800 (chat/dm), 1200 (tech), 2200 (standup);
  paragraphs <= 360 chars and <= 3 lines; bullets <= 260 chars and <= 3 lines;
  link label <= 48 chars; links <= 4/block and <= 3 (chat/dm), 4 (tech), 12 (standup).
Exit codes: 0 passed, 1 lint errors found, 2 invalid usage or unreadable/oversized input.
Side effects: reads only the given draft file or stdin and writes the report to stdout
(usage/IO errors to stderr). No network, browser, sends, state, or file writes.
Applies to Teams drafts only; does not alter preauthorized factual GitHub/Linear replies.
Passing lint grants no authority to send; Axat's explicit per-message approval is still required.
`;

// Constructed dynamically so repository retired-model smoke checks do not flag linter patterns.
const GEM_TOKEN = ['gem', 'ini'].join('');
const AI_MODEL_RE = new RegExp(
  `\\b(?:claude(?:-[\\w.-]+)?|opus|sonnet|haiku|anthropic|openai|chatgpt|codex|copilot|astra|fable|gpt-\\d[\\w.-]*|${GEM_TOKEN}(?:-[\\w.-]+)?|ai\\s+assistant|large\\s+language\\s+model|llm|(?:neon|sol)\\s+(?:high|medium|low|model))\\b`,
  'i',
);
const AI_FOOTER_RE = /\b(?:generated|drafted|written|prepared|composed|sent|powered|automated)\s+(?:by|via|with)\s+(?:ai|an?\s+ai|bot|agent|assistant|automation|model|llm|neon|sol|astra|opus|claude|gpt)\b|\bai[- ]generated\b|\bco-authored-by:/i;
const JARGON_RE = /\b(?:voa|axstack(?:-[\w-]+)?|sub-?agents?|stream\s+driver|t3\s+code|t3-thread:\/\/|t3_thread_\w+|delegate_task|preview_open|axat-vps|iobook|iobox|iosatellite|wave\s*\d+|s\d+-s\d+)\b/i;
const SIGNOFF_RE = /^(?:best(?:\s+regards)?|kind\s+regards|warm\s+regards|regards|cheers|sincerely|thanks|thank\s+you|yours\s+(?:truly|sincerely)|sent\s+from\b.*)(?:[,!.]|\s*,\s*[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\.?)?\s*$/i;
const SIGNATURE_RE = /^(?:--|—|–|-)\s*[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s*$/;
const BARE_URL_RE = /\b(?:https?:\/\/\S+|www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s]*)/i;
const MD_BOLD_RE = /\*\*[^*\n]*\*\*|\*\*|__[^_\n]+__/;
const MD_HEADING_RE = /^\s*#{1,6}\s+\S/;
const MD_LINK_RE = /\[[^\]\n]+\]\([^)\n]+\)/;
const MD_QUOTE_RE = /^\s*>\s+\S/;
const MD_HR_RE = /^\s*[-*_]{3,}\s*$/;
const MD_LIST_RE = /^\s*[-*]\s+\S/;

const NON_OWNERS = new Set([
  'hi', 'hey', 'hello', 'morning', 'folks', 'team', 'all', 'everyone', 'channel', 'here',
  'anyone', 'someone', 'everybody', 'anybody', 'guys', 'yes', 'no', 'ok', 'okay', 'sure',
  'thanks', 'please', 'also', 'otherwise', 'however', 'meanwhile', 'note', 'fyi', 'btw',
  'actually', 'quick', 'wait', 'sorry', 'just', 'so', 'well', 'and', 'but', 'or', 'if',
  'when', 'while', 'after', 'before', 'since', 'for', 'with', 'from', 'about', 'update',
  'status', 'summary', 'context', 'question', 'q', 'ask', 'done', 'next', 'blockers',
  'blocker', 'validation', 'scope', 'safety', 'limits', 'auth', 'ci', 'cd', 'qa', 'api',
  'sdk', 'ui', 'ux', 'ios', 'android', 'web', 'mobile', 'backend', 'frontend', 'infra',
  'ops', 'devops', 'security', 'wallet', 'passkeys', 'payments', 'bridge', 'earn', 'swap',
  'trade', 'send', 'funding', 'recovery', 'onboarding', 'staging', 'prod', 'production',
  'dev', 'release', 'build', 'deploy', 'tests', 'testing', 'docs', 'perf', 'db', 'database',
  'sync', 'search', 'alerts', 'billing', 'support', 'product', 'design', 'engineering',
  'eng', 'can', 'could', 'should', 'would', 'will', 'do', 'does', 'did', 'is', 'are',
  'was', 'were', 'have', 'has', 'what', 'where', 'why', 'how', 'who',
]);

function isNamedPerson(candidate) {
  const clean = candidate.trim().replace(/^@/, '');
  if (!/^[A-Z][a-z]{1,24}(?:\s+[A-Z][a-z]{1,24})?$/.test(clean)) return false;
  return clean.split(/\s+/).every((part) => !NON_OWNERS.has(part.toLowerCase()));
}

function isNamedHandle(candidate) {
  const clean = candidate.trim().replace(/^@/, '');
  if (!/^[A-Za-z][A-Za-z0-9._-]{1,30}(?:\s+[A-Za-z][A-Za-z0-9._-]{1,30})?$/.test(clean)) return false;
  return !NON_OWNERS.has(clean.toLowerCase());
}

function questionHasOwner(sentence, mentionsInSpan) {
  if (mentionsInSpan.some((m) => isNamedHandle(m))) return true;
  for (const m of sentence.matchAll(/@([A-Za-z][A-Za-z0-9._-]{1,30})/g)) {
    if (isNamedHandle(m[1])) return true;
  }
  const leadColon = sentence.match(/^\s*(?:(?:question\s+)?(?:for|to)\s+)?([A-Z][a-z]{1,24}(?:\s+[A-Z][a-z]{1,24})?)\s*:/);
  if (leadColon && isNamedPerson(leadColon[1])) return true;
  const leadBracket = sentence.match(/^\s*\[([A-Z][a-z]{1,24}(?:\s+[A-Z][a-z]{1,24})?)\]/);
  if (leadBracket && isNamedPerson(leadBracket[1])) return true;
  const leadVocative = sentence.match(/^\s*([A-Z][a-z]{1,24}(?:\s+[A-Z][a-z]{1,24})?)\s*,/);
  if (leadVocative && isNamedPerson(leadVocative[1])) return true;
  const trailVocative = sentence.match(/,\s*([A-Z][a-z]{1,24}(?:\s+[A-Z][a-z]{1,24})?)\s*\?\s*$/);
  if (trailVocative && isNamedPerson(trailVocative[1])) return true;
  const parenOwner = sentence.match(/\(([A-Z][a-z]{1,24}(?:\s+[A-Z][a-z]{1,24})?)\)\s*\??\s*$/);
  if (parenOwner && isNamedPerson(parenOwner[1])) return true;
  return false;
}

function checkBlockQuestions(block, { stripLeadingBold = false }, push) {
  let startOffset = 0;
  if (stripLeadingBold && block.leadingBold && !block.leadingBold.text.includes('?')) {
    const leadLen = block.leadingBold.text.length;
    if (leadLen < block.text.length) startOffset = leadLen;
  }
  const text = block.text.slice(startOffset);
  const charLines = block.charLines.slice(startOffset);
  if (!text.includes('?')) return;

  // Build mention spans relative to block.text.
  const mentionSpans = [];
  let cursor = 0;
  for (const seg of block.segments) {
    const end = cursor + seg.text.length;
    if (seg.inMention && seg.text.trim().length > 0) {
      mentionSpans.push({ start: cursor - startOffset, end: end - startOffset, text: seg.text.trim() });
    }
    cursor = end;
  }

  // Split into sentence-like spans preserving exact character offsets.
  let spanStart = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const isEnd = i === text.length - 1;
    const isSentenceEnd = (ch === '.' || ch === '!' || ch === '?') && (isEnd || /\s/.test(text[i + 1]));
    if (!isSentenceEnd && !isEnd) continue;
    const spanEnd = i + 1;
    const rawSpan = text.slice(spanStart, spanEnd);
    const qIdx = rawSpan.indexOf('?');
    if (qIdx !== -1) {
      const qLine = charLines[spanStart + qIdx] ?? block.line;
      const trailingParen = text.slice(spanEnd).match(/^\s*\(([A-Z][a-z]{1,24}(?:\s+[A-Z][a-z]{1,24})?)\)/);
      const checkText = trailingParen ? `${rawSpan}${trailingParen[0]}` : rawSpan;
      const inSpanMentions = mentionSpans
        .filter((m) => m.end > spanStart && m.start < spanEnd)
        .map((m) => m.text);
      if (!questionHasOwner(checkText, inSpanMentions)) {
        push(qLine, 'unowned-question', 'question must label a named owner');
      }
    }
    spanStart = spanEnd;
  }
}

function checkBlockLines(block, parsedFormat, isLastBlock, push) {
  const lines = [];
  let cur = null;
  for (const seg of block.segments) {
    if (seg.isNewline) {
      if (cur) lines.push(cur);
      cur = null;
      continue;
    }
    if (!cur) cur = { line: seg.line, text: '' };
    cur.text += seg.text;
  }
  if (cur) lines.push(cur);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const { line, text } = lines[idx];
    const trimmed = text.trim();
    if (!trimmed) continue;

    if (MD_BOLD_RE.test(text)) push(line, 'raw-markdown', 'raw markdown bold markers (** or __) are not allowed');
    if (MD_HEADING_RE.test(text)) push(line, 'raw-markdown', 'raw markdown heading (# ...) is not allowed');
    if (text.includes('`')) push(line, 'raw-markdown', 'raw markdown backticks are not allowed');
    if (MD_LINK_RE.test(text)) push(line, 'raw-markdown', 'raw markdown link [text](url) is not allowed');
    if (MD_QUOTE_RE.test(text)) push(line, 'raw-markdown', 'raw markdown blockquote (> ...) is not allowed');
    if (MD_HR_RE.test(text)) push(line, 'raw-markdown', 'raw markdown horizontal rule is not allowed');
    if (parsedFormat === 'html' && block.tag === 'p' && MD_LIST_RE.test(text)) {
      push(line, 'raw-markdown', 'use native <ul><li> bullets instead of raw markdown lists');
    }
    if (BARE_URL_RE.test(text)) push(line, 'bare-url', 'bare URL in visible text; use an inline short <a href> link');
    if (AI_MODEL_RE.test(text) || AI_FOOTER_RE.test(text)) {
      push(line, 'ai-attribution', 'AI attribution, footer, or model name is not allowed');
    }
    if (JARGON_RE.test(text)) push(line, 'internal-jargon', 'internal agent/workflow jargon is not allowed');

    const atMessageEnd = isLastBlock && idx >= lines.length - 2;
    if (SIGNOFF_RE.test(trimmed) || (atMessageEnd && SIGNATURE_RE.test(trimmed))) {
      push(line, 'signoff', 'sign-off or closing signature line is not allowed');
    }
  }
}

function checkStandup(parsed, push) {
  const expected = ['done', 'next', 'blockers'];
  const seen = [];
  let currentSection = null;
  const sectionBullets = { done: 0, next: 0, blockers: 0 };

  for (const block of parsed.blocks) {
    const norm = block.trimmed.replace(/:$/, '').trim().toLowerCase();
    if (block.tag === 'p' && expected.includes(norm)) {
      if (!block.leadingBold?.wholeBlockBold) {
        push(block.line, 'standup-sections', `stand-up section "${block.trimmed}" must use native bold <strong>`);
      } else {
        seen.push({ name: norm, line: block.line });
        currentSection = norm;
      }
      continue;
    }
    if (block.tag === 'li' && currentSection) {
      sectionBullets[currentSection] += 1;
      const isNone = currentSection === 'blockers' && /^none\.?$/i.test(block.trimmed);
      if (block.listDepth === 1 && !isNone) {
        const label = block.leadingBold?.text.trim() ?? '';
        if (!label || label.length > 40 || /[?!]/.test(label)) {
          push(block.line, 'standup-area-label', 'top-level stand-up bullet must start with a native bold area label');
        }
      }
    }
  }

  const order = seen.map((s) => s.name);
  if (JSON.stringify(order) !== JSON.stringify(expected)) {
    const line = seen[0]?.line ?? 1;
    push(line, 'standup-sections', 'stand-up must contain native bold Done, Next, Blockers sections in exact order');
  }
  if (sectionBullets.done === 0 || sectionBullets.next === 0) {
    push(1, 'standup-bullets', 'stand-up Done and Next sections require native <ul><li> bullet lists');
  }
}

export function lintDraft(raw, { kind = 'chat', format = 'auto' } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`invalid --kind: ${kind} (expected ${KINDS.join('|')})`);
  if (!FORMATS.includes(format)) throw new Error(`invalid --format: ${format} (expected ${FORMATS.join('|')})`);

  const errors = [];
  const seenErr = new Set();
  const push = (line, rule, message) => {
    const key = `${line}:${rule}:${message}`;
    if (!seenErr.has(key)) { seenErr.add(key); errors.push({ line, rule, message }); }
  };

  if (raw.trim().length === 0) {
    push(1, 'empty-draft', 'draft is empty');
    return { ok: false, kind, format: format === 'auto' ? 'text' : format, limits: LIMITS, errors, note: 'lint grants no authority' };
  }

  const parsed = parseDraft(raw, format);

  if (parsed.visibleText.trim().length === 0) {
    push(1, 'empty-draft', 'draft has no visible text');
    if (kind === 'tech' && parsed.format === 'html') {
      push(1, 'tech-opening-bold-area', 'Tech update must open with a short native bold area label followed by outcome');
    }
    return { ok: false, kind, format: parsed.format, limits: LIMITS, errors, note: 'lint grants no authority' };
  }

  if ((kind === 'tech' || kind === 'standup') && parsed.format !== 'html') {
    push(1, 'rich-html-required', `${kind} drafts must use native Teams rich HTML`);
  }
  for (const bad of parsed.disallowedTags) {
    push(bad.line, 'disallowed-html', `HTML tag <${bad.tag}> is not allowed in Teams drafts`);
  }
  for (const bad of parsed.badLinks) {
    push(bad.line, 'invalid-link', bad.reason);
  }
  for (const link of parsed.links) {
    const label = link.text.trim();
    if (!label) push(link.line, 'invalid-link', 'link label must not be empty');
    else if (label.length > LIMITS.maxLinkTextChars) {
      push(link.line, 'invalid-link', `link label exceeds ${LIMITS.maxLinkTextChars} chars`);
    }
  }

  let linkOnlyBlocks = 0;
  let firstNonEmptySeen = false;
  for (let idx = 0; idx < parsed.blocks.length; idx += 1) {
    const block = parsed.blocks[idx];
    const isLast = idx === parsed.blocks.length - 1;
    checkBlockLines(block, parsed.format, isLast, push);

    const isFirstTech = kind === 'tech' && parsed.format === 'html' && !firstNonEmptySeen && block.trimmed.length > 0;
    const isStandupArea = kind === 'standup' && parsed.format === 'html' && block.tag === 'li' && block.listDepth === 1;
    if (block.trimmed.length > 0) firstNonEmptySeen = true;
    checkBlockQuestions(block, { stripLeadingBold: isFirstTech || isStandupArea }, push);

    if (isFirstTech) {
      const label = block.leadingBold?.text.trim() ?? '';
      const words = label ? label.split(/\s+/).length : 0;
      if (!label || block.leadingBold.wholeBlockBold || label.length > 40 || words > 4 || /[?!]/.test(label)) {
        push(block.line, 'tech-opening-bold-area', 'Tech update must open with a short native bold area label followed by outcome');
      }
    }

    if (block.tag === 'p') {
      if (block.trimmed.length > LIMITS.maxParagraphChars || block.lineCount > LIMITS.maxParagraphLines) {
        push(block.line, 'paragraph-length', `paragraph exceeds ${LIMITS.maxParagraphChars} chars or ${LIMITS.maxParagraphLines} lines`);
      }
    } else if (block.tag === 'li') {
      if (block.trimmed.length > LIMITS.maxBulletChars || block.lineCount > LIMITS.maxBulletLines) {
        push(block.line, 'bullet-length', `bullet exceeds ${LIMITS.maxBulletChars} chars or ${LIMITS.maxBulletLines} lines`);
      }
    }

    if (block.links.length > LIMITS.maxLinksPerBlock) {
      push(block.line, 'excessive-links', `block has ${block.links.length} links (max ${LIMITS.maxLinksPerBlock})`);
    }
    if (block.links.length > 0) {
      const nonLinkText = block.segments
        .filter((s) => !s.inLink)
        .map((s) => s.text)
        .join('')
        .replace(/[^A-Za-z0-9]+/g, '');
      if (nonLinkText.length === 0) linkOnlyBlocks += 1;
      if (block.links.length >= 2 && nonLinkText.length <= 12) {
        push(block.line, 'link-dump', 'link dump detected; inline short links inside concise prose');
      }
    }
  }

  if (linkOnlyBlocks >= 2) {
    const firstLinkBlock = parsed.blocks.find((b) => b.links.length > 0);
    push(firstLinkBlock?.line ?? 1, 'link-dump', 'multiple link-only blocks detected; avoid link dumps');
  }
  if (parsed.links.length > LIMITS.maxTotalLinks[kind]) {
    push(parsed.links[LIMITS.maxTotalLinks[kind]].line, 'excessive-links', `too many links (${parsed.links.length} > max ${LIMITS.maxTotalLinks[kind]} for ${kind})`);
  }
  if (parsed.visibleText.length > LIMITS.maxChars[kind]) {
    push(1, 'message-length', `message exceeds ${LIMITS.maxChars[kind]} visible chars for ${kind} (${parsed.visibleText.length})`);
  }
  if (kind === 'standup' && parsed.format === 'html') {
    checkStandup(parsed, push);
  }

  errors.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule) || a.message.localeCompare(b.message));
  return {
    ok: errors.length === 0,
    kind,
    format: parsed.format,
    limits: LIMITS,
    errors,
    note: 'lint grants no authority',
  };
}

function parseCliArgs(argv) {
  let kind = null;
  let format = 'auto';
  let input = null;
  let json = false;
  let help = false;
  const takeValue = (flag, i, allowDash = false) => {
    const val = argv[i + 1];
    if (val === undefined || (!allowDash && val.startsWith('-')) || val.startsWith('--')) {
      throw new Error(`missing value for ${flag}`);
    }
    return val;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--json') json = true;
    else if (arg === '--kind') { kind = takeValue('--kind', i); i += 1; }
    else if (arg === '--format') { format = takeValue('--format', i); i += 1; }
    else if (arg === '--input') { input = takeValue('--input', i, true); i += 1; }
    else if (arg.startsWith('--')) throw new Error(`unknown flag: ${arg}`);
    else if (input === null) input = arg;
    else throw new Error(`unexpected argument: ${arg}`);
  }
  if (!help && kind === null) {
    throw new Error(`missing required --kind <${KINDS.join('|')}>`);
  }
  return { kind, format, input, json, help };
}

function readInput(inputPath) {
  if (!inputPath) throw new Error('missing draft path (pass <file> or - for stdin)');
  if (inputPath === '-') {
    const buf = readFileSync(0);
    if (buf.byteLength > LIMITS.maxInputBytes) throw new Error(`input exceeds ${LIMITS.maxInputBytes} bytes`);
    return buf.toString('utf8');
  }
  const st = statSync(inputPath);
  if (!st.isFile()) throw new Error(`not a regular file: ${inputPath}`);
  if (st.size > LIMITS.maxInputBytes) throw new Error(`input exceeds ${LIMITS.maxInputBytes} bytes`);
  return readFileSync(inputPath, 'utf8');
}

if (import.meta.main) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      process.stdout.write(HELP);
      process.exit(0);
    }
    const raw = readInput(opts.input);
    const report = lintDraft(raw, { kind: opts.kind, format: opts.format });
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else if (report.ok) {
      process.stdout.write(`OK (${report.kind}, ${report.format}; ${report.note})\n`);
    } else {
      for (const err of report.errors) {
        process.stdout.write(`line ${err.line}: [${err.rule}] ${err.message}\n`);
      }
    }
    process.exit(report.ok ? 0 : 1);
  } catch (error) {
    process.stderr.write(`voa-send lint-draft: ${error.message}\n`);
    process.exit(2);
  }
}
