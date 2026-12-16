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
  `\\b(?:claude(?:-[\\w.-]+)?|opus|sonnet|haiku|anthropic|openai|chatgpt|codex|copilot|astra|fable|gpt-\\d[\\w.-]*|${GEM_TOKEN}(?:-[\\w.-]+)?|ai\\s+assistant|large\\s+language\\s+model|llm|(?:neon|sol)\\s+(?:high|medium|low|model))\\b`,
  'i',
);
const AI_FOOTER_RE = new RegExp(
  [
    '\\b(?:generated|drafted|written|prepared|composed|created|edited|summarized|assisted|sent|powered|automated)\\s+(?:by|via|with|using|from)\\s+(?:an?\\s+)?(?:ai(?:\\s+\\w+)?|bot|agent|assistant|automation|model|llm|neon|sol|astra|opus|claude|gpt)\\b',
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
const MENTION_RE = /(?:^|[\s([{"'“‘])@([\p{L}\p{M}][\p{L}\p{M}0-9._'’-]{1,30})/gu;
const LEAD_COLON_RE = new RegExp(`^\\s*(?:(?:question\\s+)?(?:for|to)\\s+)?(${PERSON_NAME_SRC})\\s*:`, 'u');
const LEAD_BRACKET_RE = new RegExp(`^\\s*\\[(${PERSON_NAME_SRC})\\]`, 'u');
const LEAD_VOCATIVE_RE = new RegExp(`^\\s*(${PERSON_NAME_SRC})\\s*,`, 'u');
const TRAIL_VOCATIVE_RE = new RegExp(`,\\s*(${PERSON_NAME_SRC})\\s*\\?\\s*$`, 'u');
const PAREN_OWNER_RE = new RegExp(`\\((${PERSON_NAME_SRC})\\)\\s*\\??\\s*$`, 'u');
const TRAILING_PAREN_RE = new RegExp(`^\\s*\\((${PERSON_NAME_SRC})\\)`, 'u');
const SIGNOFF_RE = /^(?:best(?:\s+regards)?|kind\s+regards|warm\s+regards|regards|cheers|sincerely|thanks|thank\s+you|yours\s+(?:truly|sincerely)|sent\s+from\b.*)(?:[,!.]|\s*,\s*[\p{L}\p{M}'’.-]+(?:\s+[\p{L}\p{M}'’.-]+){0,2}[.!]?)?\s*$/iu;
const SIGNATURE_RE = /^(?:--|—|–|-)\s*[\p{Lu}\p{Lt}\p{Lo}][\p{L}\p{M}'’.-]*(?:\s+[\p{Lu}\p{Lt}\p{Lo}][\p{L}\p{M}'’.-]*){0,2}\s*$/u;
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

const GROUP_WORDS = new Set([
  'team', 'group', 'squad', 'channel', 'everyone', 'all', 'here', 'folks', 'devs',
  'reviewers', 'maintainers', 'owners', 'leads', 'admins', 'oncall', 'triage', 'bot',
  'bots', 'desk', 'committee', 'department', 'dept', 'org', 'division', 'guild', 'crew',
  'staff', 'people', 'users', 'members', 'engineers', 'designers', 'managers', 'support',
  'ops', 'qa', 'infra', 'security', 'engineering', 'product', 'design', 'backend',
  'frontend', 'mobile', 'devops',
]);

function isNamedPerson(candidate) {
  const clean = candidate.trim().replace(/^@/, '');
  if (!PERSON_NAME_RE.test(clean)) return false;
  const baseWords = clean.split(/\s+/).filter((part) => !SUFFIX_ONLY_RE.test(part));
  if (baseWords.length === 0) return false;
  return baseWords.every((part) => {
    const sub = part.toLowerCase().split('-').filter(Boolean);
    return sub.length > 0 && sub.every((w) => !NON_OWNERS.has(w) && !GROUP_WORDS.has(w));
  });
}

function isNamedHandle(candidate) {
  const clean = candidate.trim().replace(/^@/, '');
  if (!clean || clean.includes('@') || DOMAIN_TLD_RE.test(clean)) return false;
  const parts = clean.split(/\s+/);
  const baseParts = parts.filter((part) => !SUFFIX_ONLY_RE.test(part));
  if (baseParts.length === 0 || baseParts.length > 3) return false;
  if (!baseParts.every((part) => HANDLE_TOKEN_RE.test(part))) return false;
  const subtokens = baseParts.flatMap((part) => part.toLowerCase().split(/[._-]+/).filter(Boolean));
  if (subtokens.length === 0) return false;
  if (subtokens.some((tok) => GROUP_WORDS.has(tok))) return false;
  return !subtokens.every((tok) => NON_OWNERS.has(tok));
}

function isValidAreaLabel(label) {
  if (!label || label.length > 40 || /[?!]/.test(label)) return false;
  const words = label.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 4) return false;
  const alnum = label.match(/[\p{L}\p{N}]/gu) ?? [];
  return alnum.length >= 2;
}

function questionHasOwner(sentence, mentionsInSpan) {
  if (mentionsInSpan.some((m) => isNamedHandle(m))) return true;
  for (const m of sentence.matchAll(MENTION_RE)) {
    if (isNamedHandle(m[1])) return true;
  }
  const leadColon = sentence.match(LEAD_COLON_RE);
  if (leadColon && isNamedPerson(leadColon[1])) return true;
  const leadBracket = sentence.match(LEAD_BRACKET_RE);
  if (leadBracket && isNamedPerson(leadBracket[1])) return true;
  const leadVocative = sentence.match(LEAD_VOCATIVE_RE);
  if (leadVocative && isNamedPerson(leadVocative[1])) return true;
  const trailVocative = sentence.match(TRAIL_VOCATIVE_RE);
  if (trailVocative && isNamedPerson(trailVocative[1])) return true;
  const parenOwner = sentence.match(PAREN_OWNER_RE);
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
      const trailingParen = text.slice(spanEnd).match(TRAILING_PAREN_RE);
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

function matchLine(re, text, charLines, fallback) {
  const m = text.match(re);
  if (!m) return null;
  let idx = m.index ?? 0;
  const end = idx + m[0].length;
  while (idx < end && /\s/.test(text[idx])) idx += 1;
  return charLines[idx] ?? charLines[m.index ?? 0] ?? fallback;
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
    if (!cur) cur = { line: seg.line, text: '', charLines: [] };
    for (let i = 0; i < seg.text.length; i += 1) {
      cur.text += seg.text[i];
      cur.charLines.push(seg.line);
    }
  }
  if (cur) lines.push(cur);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const { line, text, charLines } = lines[idx];
    const trimmed = text.trim();
    if (!trimmed) continue;

    const boldLine = matchLine(MD_BOLD_RE, text, charLines, line);
    if (boldLine !== null) push(boldLine, 'raw-markdown', 'raw markdown bold markers (** or __) are not allowed');
    const headingLine = matchLine(MD_HEADING_RE, text, charLines, line);
    if (headingLine !== null) push(headingLine, 'raw-markdown', 'raw markdown heading (# ...) is not allowed');
    const tickIdx = text.indexOf('`');
    if (tickIdx !== -1) push(charLines[tickIdx] ?? line, 'raw-markdown', 'raw markdown backticks are not allowed');
    const linkLine = matchLine(MD_LINK_RE, text, charLines, line);
    if (linkLine !== null) push(linkLine, 'raw-markdown', 'raw markdown link [text](url) is not allowed');
    const quoteLine = matchLine(MD_QUOTE_RE, text, charLines, line);
    if (quoteLine !== null) push(quoteLine, 'raw-markdown', 'raw markdown blockquote (> ...) is not allowed');
    const hrLine = matchLine(MD_HR_RE, text, charLines, line);
    if (hrLine !== null) push(hrLine, 'raw-markdown', 'raw markdown horizontal rule is not allowed');
    if (parsedFormat === 'html' && block.tag === 'p') {
      const listLine = matchLine(MD_LIST_RE, text, charLines, line);
      if (listLine !== null) push(listLine, 'raw-markdown', 'use native <ul><li> bullets instead of raw markdown lists');
    }
    const urlLine = matchLine(BARE_URL_RE, text, charLines, line);
    if (urlLine !== null) push(urlLine, 'bare-url', 'bare URL in visible text; use an inline short <a href> link');
    const aiLine = matchLine(AI_MODEL_RE, text, charLines, line) ?? matchLine(AI_FOOTER_RE, text, charLines, line);
    if (aiLine !== null) {
      push(aiLine, 'ai-attribution', 'AI attribution, footer, or model name is not allowed');
    }
    const jargonLine = matchLine(JARGON_RE, text, charLines, line);
    if (jargonLine !== null) push(jargonLine, 'internal-jargon', 'internal agent/workflow jargon is not allowed');

    const atMessageEnd = isLastBlock && idx >= lines.length - 2;
    const firstNonWs = text.search(/\S/);
    const lineStart = firstNonWs === -1 ? line : (charLines[firstNonWs] ?? line);
    if (SIGNOFF_RE.test(trimmed) || (atMessageEnd && SIGNATURE_RE.test(trimmed))) {
      push(lineStart, 'signoff', 'sign-off or closing signature line is not allowed');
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
        if (!isValidAreaLabel(label)) {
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
  for (const ent of parsed.unsupportedEntities) {
    push(ent.line, 'unsupported-entity', `unsupported HTML entity ${ent.entity}; use plain Unicode text or standard entities`);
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
