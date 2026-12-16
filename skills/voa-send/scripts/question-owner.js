// Bounded question-span and owner-slot validation for Teams/chat drafts.

const NAME_WORD_SRC = '(?:[\\p{Lu}\\p{Lt}][\\p{L}\\p{M}\'’-]{1,24}|[\\p{Lo}]{2,12})';
const INITIAL_SRC = '[\\p{Lu}\\p{Lt}]\\.?';
const SUFFIX_SRC = '(?:\\s+(?:Jr\\.?|Sr\\.?|II|III|IV))?';
const PERSON_NAME_SRC = `${NAME_WORD_SRC}(?:\\s+(?:${NAME_WORD_SRC}|${INITIAL_SRC})){0,2}${SUFFIX_SRC}`;
const PERSON_NAME_RE = new RegExp(`^${PERSON_NAME_SRC}$`, 'u');
const HANDLE_TOKEN_RE = /^[\p{L}\p{M}][\p{L}\p{M}0-9._'’-]{1,30}$/u;
const SURNAME_INITIAL_RE = /^[\p{Lu}\p{Lt}]\.?$/u;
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
const INLINE_PAREN_OWNER_RE = new RegExp(`\\((${OWNER_ATOM_SRC})\\)\\s*\\?\\s*$`, 'u');
const EXACT_OWNER_ATOM_RE = new RegExp(`^(${OWNER_ATOM_SRC})$`, 'u');
const TRAILING_PAREN_CANDIDATE_RE = /^\s*\(([^)?!\n]{1,64})\)/;
const MENTION_TOKEN_RE = new RegExp(`^${MENTION_TOKEN_SRC}$`);

const NON_TERMINAL_ABBREV_RE = /\b(?:e\.g|i\.e|vs|mr|mrs|ms|dr|st|approx|fig|no)\.$/i;
const TERMINAL_ABBREV_RE = /\b(?:a\.m|p\.m|etc|jr|sr)\.$/i;
const CLOSING_PUNCT_RE = /^["'”’»)\]]/;
const NEW_SENTENCE_START_RE = /^\s+["'“‘([]*[\p{Lu}\p{Lt}]/u;

// Collective, role, area, platform, environment, section, and time tokens rejected even inside <at>.
const COLLECTIVE_OR_AREA_WORDS = new Set([
  'team', 'group', 'squad', 'channel', 'everyone', 'all', 'here', 'folks', 'guys', 'devs',
  'anyone', 'someone', 'everybody', 'anybody', 'nobody', 'reviewers', 'maintainers', 'owners',
  'leads', 'admins', 'oncall', 'triage', 'bot', 'bots', 'desk', 'committee', 'department',
  'dept', 'org', 'division', 'guild', 'crew', 'staff', 'people', 'users', 'members',
  'engineers', 'designers', 'managers', 'support',
  'auth', 'ci', 'cd', 'qa', 'api', 'sdk', 'ui', 'ux', 'ios', 'android', 'web', 'mobile',
  'backend', 'frontend', 'infra', 'ops', 'devops', 'security', 'wallet', 'passkeys',
  'payments', 'bridge', 'earn', 'swap', 'trade', 'send', 'funding', 'recovery', 'onboarding',
  'staging', 'prod', 'production', 'dev', 'release', 'build', 'deploy', 'tests', 'testing',
  'docs', 'perf', 'db', 'database', 'sync', 'search', 'alerts', 'billing', 'product',
  'design', 'engineering', 'eng', 'update', 'status', 'summary', 'context', 'question',
  'ask', 'done', 'next', 'blockers', 'blocker', 'validation', 'scope', 'safety', 'limits',
  'help', 'today', 'tomorrow', 'yesterday', 'tonight', 'now', 'later', 'soon', 'asap',
  'eod', 'eow', 'eta', 'tbd', 'wip',
]);

// Additional prose starters, verbs, and calendar words rejected for plain-text names/handles.
const PLAIN_NON_OWNERS = new Set([
  ...COLLECTIVE_OR_AREA_WORDS,
  'hi', 'hey', 'hello', 'morning', 'yes', 'no', 'ok', 'okay', 'sure', 'thanks', 'please',
  'also', 'otherwise', 'however', 'meanwhile', 'note', 'fyi', 'btw', 'actually', 'quick',
  'wait', 'sorry', 'just', 'so', 'well', 'and', 'but', 'or', 'if', 'when', 'while', 'after',
  'before', 'since', 'for', 'with', 'from', 'about', 'q', 'can', 'could', 'should', 'would',
  'will', 'do', 'does', 'did', 'is', 'are', 'was', 'were', 'have', 'has', 'what', 'where',
  'why', 'how', 'who',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
  'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september',
  'october', 'november', 'december', 'utc', 'ist', 'pst', 'est', 'gmt', 'cet', 'pt', 'et',
]);

export function isNamedPerson(candidate) {
  const clean = candidate.trim();
  if (!PERSON_NAME_RE.test(clean)) return false;
  const baseWords = clean.split(/\s+/).filter((part) => !SUFFIX_ONLY_RE.test(part));
  if (baseWords.length === 0) return false;
  let fullWords = 0;
  for (let idx = 0; idx < baseWords.length; idx += 1) {
    const part = baseWords[idx];
    if (idx > 0 && SURNAME_INITIAL_RE.test(part)) continue;
    const sub = part.toLowerCase().split('-').filter(Boolean);
    if (sub.length === 0 || sub.some((w) => PLAIN_NON_OWNERS.has(w))) return false;
    fullWords += 1;
  }
  return fullWords > 0;
}

export function isNamedHandle(candidate, { explicitAt = false } = {}) {
  const clean = candidate.trim().replace(/^@/, '');
  if (!clean || clean.includes('@') || DOMAIN_TLD_RE.test(clean)) return false;
  const baseParts = clean.split(/\s+/).filter((part) => !SUFFIX_ONLY_RE.test(part));
  if (baseParts.length === 0 || baseParts.length > 3) return false;
  const fullParts = [];
  for (let idx = 0; idx < baseParts.length; idx += 1) {
    const part = baseParts[idx];
    if (idx > 0 && SURNAME_INITIAL_RE.test(part)) continue;
    if (!HANDLE_TOKEN_RE.test(part)) return false;
    fullParts.push(part);
  }
  if (fullParts.length === 0) return false;
  const subtokens = fullParts.flatMap((part) => part.toLowerCase().split(/[._-]+/).filter(Boolean));
  if (subtokens.length === 0 || subtokens.some((tok) => COLLECTIVE_OR_AREA_WORDS.has(tok))) return false;
  return explicitAt ? true : !subtokens.every((tok) => PLAIN_NON_OWNERS.has(tok));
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

function unwrapOuterParens(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return trimmed;
  let depth = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '(') depth += 1;
    else if (trimmed[i] === ')') {
      depth -= 1;
      if (depth === 0 && i < trimmed.length - 1) return trimmed;
    }
  }
  return depth === 0 ? trimmed.slice(1, -1).trim() : trimmed;
}

function hasDirectOwner(spanText, spanMentions) {
  const { tokenized, mentionById } = replaceMentionsWithTokens(spanText, spanMentions);
  const trimmed = unwrapOuterParens(tokenized);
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

  const inlineParen = trimmed.match(INLINE_PAREN_OWNER_RE);
  if (inlineParen && validateOwnerSlot(inlineParen[1], mentionById)) return true;

  return false;
}

function matchTrailingParenOwner(text, afterIdx, mentions) {
  const match = text.slice(afterIdx).match(TRAILING_PAREN_CANDIDATE_RE);
  if (!match) return null;
  const fullEnd = afterIdx + match[0].length;
  const openRel = match[0].indexOf('(');
  const innerStart = afterIdx + openRel + 1;
  const innerEnd = fullEnd - 1;
  const innerText = text.slice(innerStart, innerEnd);
  const innerMentions = mentions
    .filter((m) => m.start >= innerStart && m.end <= innerEnd)
    .map((m) => ({ id: m.id, start: m.start - innerStart, end: m.end - innerStart, text: m.text }));
  const { tokenized, mentionById } = replaceMentionsWithTokens(innerText, innerMentions);
  const atomMatch = tokenized.trim().match(EXACT_OWNER_ATOM_RE);
  if (!atomMatch || !validateOwnerSlot(atomMatch[1], mentionById)) return null;
  return { end: fullEnd };
}

function isSentenceBoundary(text, spanStart, dotIdx, endIdx, mentions) {
  if (endIdx < text.length && !/\s/.test(text[endIdx])) return false;
  if (text[dotIdx] !== '.') return true;
  const prefix = text.slice(spanStart, dotIdx + 1);
  if (NON_TERMINAL_ABBREV_RE.test(prefix)) return false;
  if (TERMINAL_ABBREV_RE.test(prefix)) {
    const rest = text.slice(endIdx);
    if (NEW_SENTENCE_START_RE.test(rest)) return true;
    const nextNonWs = rest.search(/\S/);
    if (nextNonWs !== -1) {
      const nextAbs = endIdx + nextNonWs;
      if (mentions.some((m) => m.start === nextAbs)) return true;
    }
    return false;
  }
  return true;
}

function checkSentenceSpanQuestions(text, charLines, mentions, fallbackLine, push) {
  if (!text.includes('?')) return;
  let spanStart = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const isEnd = i === text.length - 1;
    let endIdx = i + 1;
    let boundary = false;
    if (ch === '.' || ch === '!' || ch === '?') {
      while (endIdx < text.length && CLOSING_PUNCT_RE.test(text[endIdx])) endIdx += 1;
      boundary = isSentenceBoundary(text, spanStart, i, endIdx, mentions);
    }
    if (!boundary && !isEnd) continue;

    const rawSpan = text.slice(spanStart, endIdx);
    const qIdx = rawSpan.indexOf('?');
    let nextStart = endIdx;
    if (qIdx !== -1) {
      const qLine = charLines[spanStart + qIdx] ?? fallbackLine;
      const spanMentions = mentions
        .filter((m) => m.start >= spanStart && m.end <= endIdx)
        .map((m) => ({ id: m.id, start: m.start - spanStart, end: m.end - spanStart, text: m.text }));
      const directOwned = hasDirectOwner(rawSpan, spanMentions);
      const trailingOwner = matchTrailingParenOwner(text, endIdx, mentions);
      if (trailingOwner) nextStart = trailingOwner.end;
      if (!directOwned && !trailingOwner) {
        push(qLine, 'unowned-question', 'question must label a named owner');
      }
    }
    spanStart = nextStart;
    i = nextStart - 1;
  }
}

export function checkBlockQuestions(block, format, { stripLeadingBold = false }, push) {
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
