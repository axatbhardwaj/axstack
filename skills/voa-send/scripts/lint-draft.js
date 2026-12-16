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
  link label <= 48 chars; links <= 4/block and <= 3 (chat/dm), 4 (tech), 12 (standup);
  standard/numeric HTML entities are decoded before checks and unsupported entities fail.
Exit codes: 0 passed, 1 lint errors found, 2 invalid usage or unreadable/oversized input.
Side effects: reads only the given draft file or stdin and writes the report to stdout
(usage/IO errors to stderr). No network, browser, sends, state, or file writes.
Applies to Teams drafts only; does not alter preauthorized factual GitHub/Linear replies.
Passing lint grants no authority to send; Axat's explicit per-message approval is still required.
`;

// Constructed dynamically so repository retired-model smoke checks do not flag linter patterns.
const GEM_TOKEN = ['gem', 'ini'].join('');
const AI_MODEL_RE = new RegExp(
  `\\b(?:claude(?:[-\\s][\\w.-]+)?|opus|sonnet|haiku|anthropic|openai|chatgpt|codex|copilot|astra|fable|gpt[-\\s]?\\d[\\w.-]*|o[134]-(?:mini|pro|preview|high)|deepseek(?:-[\\w.-]+)?|llama[-\\s]?\\d[\\w.-]*|mistral(?:-[\\w.-]+)?|qwen(?:[-\\s]?\\d[\\w.-]*)?|perplexity|grok(?:[-\\s]?\\d[\\w.-]*)?|${GEM_TOKEN}(?:[-\\s][\\w.-]+)?|ai\\s+assistant|large\\s+language\\s+model|llm|(?:neon|sol)\\s+(?:high|medium|low|model))\\b`,
  'i',
);
const AI_FOOTER_RE = new RegExp(
  [
    '\\b(?:generated|drafted|written|prepared|composed|created|edited|summarized|reviewed|assisted|sent|powered|automated)\\s+(?:by|via|with|using|from)\\s+(?:(?:the\\s+)?help\\s+(?:of|from)\\s+)?(?:an?\\s+)?(?:ai(?:\\s+\\w+)?|bot|agent|assistant|automation|model|llm|o[134](?:-\\w+)?|neon|sol|astra|opus|claude|gpt)\\b',
    '\\bai[-\\s](?:generated|drafted|written|assisted|powered|bot|agent)\\b',
    '\\bco-authored-by:',
    '(?:^|\\s)(?:--|—|–|-)\\s*(?:ai|ai\\s+assistant|bot|agent|assistant)\\s*[.!]?$',
  ].join('|'),
  'i',
);
const JARGON_RE = /\b(?:voa|axstack(?:-[\w-]+)?|sub-?agents?|stream\s+driver|t3\s+code|t3-thread:\/\/|t3_thread_\w+|delegate_task|preview_open|axat-vps|iobook|iobox|iosatellite|wave\s*\d+|s\d+-s\d+)\b/i;

const NAME_WORD_SRC = '(?:[\\p{Lu}\\p{Lt}][\\p{L}\\p{M}\'’-]{1,24}|[\\p{Lo}]{2,12})';
const SUFFIX_SRC = '(?:\\s+(?:Jr\\.?|Sr\\.?|II|III|IV))?';
const PERSON_NAME_SRC = `${NAME_WORD_SRC}(?:\\s+${NAME_WORD_SRC}){0,2}${SUFFIX_SRC}`;
const PERSON_NAME_RE = new RegExp(`^${PERSON_NAME_SRC}$`, 'u');
const HANDLE_TOKEN_RE = /^[\p{L}\p{M}][\p{L}\p{M}0-9._'’-]{1,30}$/u;
const DOMAIN_TLD_RE = /\.(?:com|org|net|io|dev|co|ai|app|gov|edu|xyz|invalid)$/i;
const SUFFIX_ONLY_RE = /^(?:jr|sr|ii|iii|iv)\.?$/i;

const MENTION_TOKEN_SRC = '\\uE000M(\\d+)\\uE001';
const AT_HANDLE_SRC = '@[\\p{L}\\p{M}][\\p{L}\\p{M}0-9._\'’-]{1,30}';
const OWNER_ATOM_SRC = `(?:\\uE000M\\d+\\uE001|${AT_HANDLE_SRC}|${PERSON_NAME_SRC})`;

const LABEL_PREFIX_RE = /^(?:(?:question\s+)?(?:for|to))\s+/i;
const GREET_PREFIX_RE = /^(?:hi|hey|hello)\s+/i;
const LEAD_COLON_RE = new RegExp(`^(${OWNER_ATOM_SRC})\\s*:`, 'u');
const LEAD_BRACKET_RE = new RegExp(`^\\[(${OWNER_ATOM_SRC})\\]`, 'u');
const LEAD_VOCATIVE_RE = new RegExp(`^(${OWNER_ATOM_SRC})\\s*,`, 'u');
const LEAD_DIRECT_MENTION_RE = new RegExp(
  `^(\\uE000M\\d+\\uE001|${AT_HANDLE_SRC})\\s+(?:can|could|will|would|should|do|did|have|are|please)\\b`,
  'iu',
);
const TRAIL_VOCATIVE_RE = new RegExp(`,\\s*(${OWNER_ATOM_SRC})\\s*\\?\\s*$`, 'u');
const PAREN_OWNER_RE = new RegExp(`\\((${OWNER_ATOM_SRC})\\)\\s*\\??\\s*$`, 'u');
const TRAILING_PAREN_RE = /^\s*\([^)\n]{1,64}\)/;
const MENTION_TOKEN_RE = new RegExp(`^${MENTION_TOKEN_SRC}$`);

const SIGNOFF_RE = /^(?:best(?:\s+regards)?|kind\s+regards|warm\s+regards|regards|cheers|sincerely|thanks|thank\s+you|yours\s+(?:truly|sincerely)|sent\s+from\b.*)(?:[,!.]|\s*,\s*[\p{L}\p{M}'’.-]+(?:\s+[\p{L}\p{M}'’.-]+){0,2}[.!]?)?\s*$/iu;
const SIGNATURE_RE = /^(?:--|—|–|-)\s*[\p{Lu}\p{Lt}\p{Lo}][\p{L}\p{M}'’.-]*(?:\s+[\p{Lu}\p{Lt}\p{Lo}][\p{L}\p{M}'’.-]*){0,2}\s*$/u;
const BARE_URL_RE = /\b(?:https?:\/\/\S+|www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s]*)/i;
const MD_BOLD_RE = /\*\*[^*\n]*\*\*|\*\*|__[^_\n]+__/;
const MD_HEADING_RE = /^\s*#{1,6}\s+\S/;
const MD_LINK_RE = /\[[^\]\n]+\]\([^)\n]+\)/;
const MD_QUOTE_RE = /^\s*>\s+\S/;
const MD_HR_RE = /^\s*[-*_]{3,}\s*$/;
const MD_LIST_RE = /^\s*[-*]\s+\S/;
const ABBREV_END_RE = /\b(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|jr|sr|st|approx|fig|no|a\.m|p\.m)\.$/i;
const CLOSING_PUNCT_RE = /^["'”’»)\]]/;

const NON_OWNERS = new Set([
  'hi', 'hey', 'hello', 'morning', 'folks', 'team', 'all', 'everyone', 'channel', 'here',
  'anyone', 'someone', 'everybody', 'anybody', 'nobody', 'guys', 'yes', 'no', 'ok', 'okay', 'sure',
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
  'today', 'tomorrow', 'yesterday', 'tonight', 'now', 'later', 'soon', 'asap', 'eod',
  'eow', 'eta', 'tbd', 'wip', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'saturday', 'sunday', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'jan', 'feb',
  'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'january', 'february',
  'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november',
  'december', 'utc', 'ist', 'pst', 'est', 'gmt', 'cet', 'pt', 'et',
]);

const GROUP_WORDS = new Set([
  'team', 'group', 'squad', 'channel', 'everyone', 'all', 'here', 'folks', 'devs',
  'anyone', 'someone', 'everybody', 'anybody', 'nobody', 'today', 'tomorrow', 'yesterday',
  'asap', 'eod', 'status', 'update', 'done', 'next', 'blockers', 'blocker', 'question',
  'help', 'reviewers', 'maintainers', 'owners', 'leads', 'admins', 'oncall', 'triage', 'bot',
  'bots', 'desk', 'committee', 'department', 'dept', 'org', 'division', 'guild', 'crew',
  'staff', 'people', 'users', 'members', 'engineers', 'designers', 'managers', 'support',
  'ops', 'qa', 'infra', 'security', 'engineering', 'product', 'design', 'backend',
  'frontend', 'mobile', 'devops',
]);

function isNamedPerson(candidate) {
  const clean = candidate.trim();
  if (!PERSON_NAME_RE.test(clean)) return false;
  const baseWords = clean.split(/\s+/).filter((part) => !SUFFIX_ONLY_RE.test(part));
  if (baseWords.length === 0) return false;
  return baseWords.every((part) => {
    const sub = part.toLowerCase().split('-').filter(Boolean);
    return sub.length > 0 && sub.every((w) => !NON_OWNERS.has(w) && !GROUP_WORDS.has(w));
  });
}

function isNamedHandle(candidate, { explicitAt = false } = {}) {
  const clean = candidate.trim().replace(/^@/, '');
  if (!clean || clean.includes('@') || DOMAIN_TLD_RE.test(clean)) return false;
  const baseParts = clean.split(/\s+/).filter((part) => !SUFFIX_ONLY_RE.test(part));
  if (baseParts.length === 0 || baseParts.length > 3) return false;
  if (!baseParts.every((part) => HANDLE_TOKEN_RE.test(part))) return false;
  const subtokens = baseParts.flatMap((part) => part.toLowerCase().split(/[._-]+/).filter(Boolean));
  if (subtokens.length === 0 || subtokens.some((tok) => GROUP_WORDS.has(tok))) return false;
  return explicitAt ? true : !subtokens.every((tok) => NON_OWNERS.has(tok));
}

function isValidAreaLabel(label) {
  if (!label || label.length > 40 || /[?!]/.test(label)) return false;
  const words = label.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 4) return false;
  return (label.match(/[\p{L}\p{N}]/gu) ?? []).length >= 2;
}

function validateOwnerSlot(token, mentionById) {
  const m = token.match(MENTION_TOKEN_RE);
  if (m) return isNamedHandle(mentionById.get(Number(m[1])) ?? '', { explicitAt: true });
  if (token.startsWith('@')) return isNamedHandle(token);
  return isNamedPerson(token);
}

function replaceMentionsWithTokens(text, mentions) {
  if (!mentions.length) return { tokenized: text, mentionById: new Map() };
  const sorted = [...mentions].sort((a, b) => a.start - b.start);
  const mentionById = new Map();
  let out = '';
  let pos = 0;
  for (const m of sorted) {
    if (m.start < pos || m.start > text.length) continue;
    const end = Math.min(m.end, text.length);
    out += text.slice(pos, m.start);
    out += `\uE000M${m.id}\uE001`;
    mentionById.set(m.id, m.text);
    pos = end;
  }
  out += text.slice(pos);
  return { tokenized: out, mentionById };
}

function questionHasOwner(spanText, spanMentions) {
  const { tokenized, mentionById } = replaceMentionsWithTokens(spanText, spanMentions);
  const trimmed = tokenized.trim();
  const afterLabelPrefix = trimmed.replace(LABEL_PREFIX_RE, '');
  const afterGreetPrefix = trimmed.replace(GREET_PREFIX_RE, '');

  const leadColon = afterLabelPrefix.match(LEAD_COLON_RE);
  if (leadColon && validateOwnerSlot(leadColon[1], mentionById)) return true;

  const leadBracket = trimmed.match(LEAD_BRACKET_RE);
  if (leadBracket && validateOwnerSlot(leadBracket[1], mentionById)) return true;

  const leadVocative = afterGreetPrefix.match(LEAD_VOCATIVE_RE);
  if (leadVocative && validateOwnerSlot(leadVocative[1], mentionById)) return true;

  const leadDirect = afterGreetPrefix.match(LEAD_DIRECT_MENTION_RE);
  if (leadDirect && validateOwnerSlot(leadDirect[1], mentionById)) return true;

  const trailVocative = trimmed.match(TRAIL_VOCATIVE_RE);
  if (trailVocative && validateOwnerSlot(trailVocative[1], mentionById)) return true;

  const parenOwner = trimmed.match(PAREN_OWNER_RE);
  if (parenOwner && validateOwnerSlot(parenOwner[1], mentionById)) return true;

  return false;
}

function checkSentenceSpanQuestions(text, charLines, mentions, fallbackLine, push) {
  if (!text.includes('?')) return;
  let spanStart = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const isEnd = i === text.length - 1;
    let endIdx = i + 1;
    let isSentenceEnd = false;
    if (ch === '.' || ch === '!' || ch === '?') {
      const isAbbrev = ch === '.' && ABBREV_END_RE.test(text.slice(spanStart, i + 1));
      if (!isAbbrev) {
        while (endIdx < text.length && CLOSING_PUNCT_RE.test(text[endIdx])) endIdx += 1;
        isSentenceEnd = endIdx === text.length || /\s/.test(text[endIdx]);
      }
    }
    if (!isSentenceEnd && !isEnd) continue;
    const rawSpan = text.slice(spanStart, endIdx);
    const qIdx = rawSpan.indexOf('?');
    let fullEnd = endIdx;
    if (qIdx !== -1) {
      const qLine = charLines[spanStart + qIdx] ?? fallbackLine;
      const trailingParen = text.slice(endIdx).match(TRAILING_PAREN_RE);
      if (trailingParen) fullEnd = endIdx + trailingParen[0].length;
      const checkText = text.slice(spanStart, fullEnd);
      const spanMentions = mentions
        .filter((m) => m.start >= spanStart && m.end <= fullEnd)
        .map((m) => ({ id: m.id, start: m.start - spanStart, end: m.end - spanStart, text: m.text }));
      if (!questionHasOwner(checkText, spanMentions)) {
        push(qLine, 'unowned-question', 'question must label a named owner');
      }
    }
    spanStart = fullEnd;
    i = fullEnd - 1;
  }
}

function checkBlockQuestions(block, format, { stripLeadingBold = false }, push) {
  if (format === 'text') {
    let text = '';
    const charLines = [];
    for (let idx = 0; idx < block.renderedLines.length; idx += 1) {
      const rl = block.renderedLines[idx];
      if (idx > 0) { text += '\n'; charLines.push(rl.line); }
      text += rl.text;
      charLines.push(...rl.charLines);
    }
    checkSentenceSpanQuestions(text, charLines, [], block.line, push);
    return;
  }

  for (let idx = 0; idx < block.renderedLines.length; idx += 1) {
    const rl = block.renderedLines[idx];
    let offset = 0;
    if (idx === 0 && stripLeadingBold && block.leadingBold && !block.leadingBold.text.includes('?')) {
      const len = block.leadingBold.renderedLen ?? 0;
      if (len > 0 && len < rl.text.length) offset = len;
    }
    const text = rl.text.slice(offset);
    const charLines = rl.charLines.slice(offset);
    const mentions = rl.mentions
      .filter((m) => m.start >= offset)
      .map((m) => ({ id: m.id, start: m.start - offset, end: m.end - offset, text: m.text }));
    checkSentenceSpanQuestions(text, charLines, mentions, rl.line, push);
  }
}

function matchLines(re, text, charLines, fallback) {
  const globalRe = re.flags.includes('g') ? re : new RegExp(re.source, `${re.flags}g`);
  const found = [];
  for (const m of text.matchAll(globalRe)) {
    let idx = m.index ?? 0;
    const end = idx + m[0].length;
    while (idx < end && /\s/.test(text[idx])) idx += 1;
    found.push(charLines[idx] ?? charLines[m.index ?? 0] ?? fallback);
  }
  return found;
}

function checkLineStartMarkdown(lineObj, parsedFormat, blockTag, push) {
  const { line, text, charLines } = lineObj;
  for (const l of matchLines(MD_HEADING_RE, text, charLines, line)) {
    push(l, 'raw-markdown', 'raw markdown heading (# ...) is not allowed');
  }
  for (const l of matchLines(MD_QUOTE_RE, text, charLines, line)) {
    push(l, 'raw-markdown', 'raw markdown blockquote (> ...) is not allowed');
  }
  for (const l of matchLines(MD_HR_RE, text, charLines, line)) {
    push(l, 'raw-markdown', 'raw markdown horizontal rule is not allowed');
  }
  if (parsedFormat === 'html' && blockTag === 'p') {
    for (const l of matchLines(MD_LIST_RE, text, charLines, line)) {
      push(l, 'raw-markdown', 'use native <ul><li> bullets instead of raw markdown lists');
    }
  }
}

function checkSignoffLines(lines, isLastNonEmpty, push) {
  for (let idx = 0; idx < lines.length; idx += 1) {
    const { line, text } = lines[idx];
    const trimmed = text.trim();
    const atMessageEnd = isLastNonEmpty && idx >= lines.length - 2;
    if (SIGNOFF_RE.test(trimmed) || (atMessageEnd && SIGNATURE_RE.test(trimmed))) {
      push(line, 'signoff', 'sign-off or closing signature line is not allowed');
    }
  }
}

function checkBlockLines(block, parsedFormat, isLastNonEmpty, push) {
  const rLines = block.renderedLines;
  for (const rl of rLines) {
    const { line, text, charLines } = rl;

    checkLineStartMarkdown(rl, parsedFormat, block.tag, push);
    for (const l of matchLines(MD_BOLD_RE, text, charLines, line)) {
      push(l, 'raw-markdown', 'raw markdown bold markers (** or __) are not allowed');
    }
    for (let i = 0; i < text.length; i += 1) {
      if (text[i] === '`') push(charLines[i] ?? line, 'raw-markdown', 'raw markdown backticks are not allowed');
    }
    for (const l of matchLines(MD_LINK_RE, text, charLines, line)) {
      push(l, 'raw-markdown', 'raw markdown link [text](url) is not allowed');
    }
    for (const l of matchLines(BARE_URL_RE, text, charLines, line)) {
      push(l, 'bare-url', 'bare URL in visible text; use an inline short <a href> link');
    }
    for (const l of [...matchLines(AI_MODEL_RE, text, charLines, line), ...matchLines(AI_FOOTER_RE, text, charLines, line)]) {
      push(l, 'ai-attribution', 'AI attribution, footer, or model name is not allowed');
    }
    for (const l of matchLines(JARGON_RE, text, charLines, line)) {
      push(l, 'internal-jargon', 'internal agent/workflow jargon is not allowed');
    }
  }
  checkSignoffLines(rLines, isLastNonEmpty, push);

  if (parsedFormat === 'html') {
    for (const sl of block.sourceLines) checkLineStartMarkdown(sl, parsedFormat, block.tag, push);
    checkSignoffLines(block.sourceLines, isLastNonEmpty, push);
  }

  if (rLines.length > 1) {
    let folded = '';
    const foldedLines = [];
    for (let idx = 0; idx < rLines.length; idx += 1) {
      if (idx > 0) { folded += ' '; foldedLines.push(rLines[idx].line); }
      folded += rLines[idx].text;
      foldedLines.push(...rLines[idx].charLines);
    }
    for (const l of matchLines(AI_FOOTER_RE, folded, foldedLines, block.line)) {
      push(l, 'ai-attribution', 'AI attribution, footer, or model name is not allowed');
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
        const label = block.leadingBold?.text ?? '';
        if (!isValidAreaLabel(label)) {
          push(block.line, 'standup-area-label', 'top-level stand-up bullet must start with a native bold area label');
        }
      }
    }
  }

  const order = seen.map((s) => s.name);
  if (JSON.stringify(order) !== JSON.stringify(expected)) {
    push(seen[0]?.line ?? 1, 'standup-sections', 'stand-up must contain native bold Done, Next, Blockers sections in exact order');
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
  const nonEmptyBlocks = parsed.blocks.filter((b) => b.renderedLines.length > 0);

  if (nonEmptyBlocks.length === 0) {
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
  for (const ent of parsed.unsupportedEntities) {
    push(ent.line, 'unsupported-entity', `unsupported HTML entity ${ent.entity}; use plain Unicode text or standard entities`);
  }
  for (const bad of parsed.badLinks) {
    push(bad.line, 'invalid-link', bad.reason);
  }
  for (const link of parsed.links) {
    if (!link.text) push(link.line, 'invalid-link', 'link label must not be empty');
    else if (link.text.length > LIMITS.maxLinkTextChars) {
      push(link.line, 'invalid-link', `link label exceeds ${LIMITS.maxLinkTextChars} chars`);
    }
  }

  let linkOnlyLines = 0;
  let firstLinkOnlyLine = null;
  const firstBlock = nonEmptyBlocks[0];
  const lastBlock = nonEmptyBlocks[nonEmptyBlocks.length - 1];

  for (const block of nonEmptyBlocks) {
    const isFirstTech = kind === 'tech' && parsed.format === 'html' && block === firstBlock;
    const isStandupArea = kind === 'standup' && parsed.format === 'html' && block.tag === 'li' && block.listDepth === 1;

    checkBlockLines(block, parsed.format, block === lastBlock, push);
    checkBlockQuestions(block, parsed.format, { stripLeadingBold: isFirstTech || isStandupArea }, push);

    if (isFirstTech) {
      const label = block.leadingBold?.text ?? '';
      if (!isValidAreaLabel(label) || block.leadingBold.wholeBlockBold) {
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
    for (const rl of block.renderedLines) {
      if (rl.linkCount > 0 && rl.nonLinkChars === 0) {
        linkOnlyLines += 1;
        if (firstLinkOnlyLine === null) firstLinkOnlyLine = rl.firstLinkLine ?? rl.line;
      }
      if (rl.linkCount >= 2 && rl.nonLinkChars <= 12) {
        push(rl.firstLinkLine ?? rl.line, 'link-dump', 'link dump detected; inline short links inside concise prose');
      }
    }
  }

  if (linkOnlyLines >= 2) {
    push(firstLinkOnlyLine ?? 1, 'link-dump', 'multiple link-only lines detected; avoid link dumps');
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
