// Deterministic HTMLRewriter + plain-text parser deriving one normalized rendered-line view.

export const ALLOWED_HTML_TAGS = new Set([
  'p', 'strong', 'b', 'em', 'i', 'ul', 'ol', 'li', 'a', 'br', 'span', 'at',
]);

const VOID_TAGS = new Set([
  'br', 'hr', 'img', 'input', 'meta', 'link', 'area', 'base', 'col', 'embed', 'param', 'source', 'track', 'wbr',
]);
const HTML_DETECT_RE = /<\/?(?:p|strong|b|em|i|ul|ol|li|a|br|span|at|div|h[1-6])\b[^>]*>/i;

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ensp: ' ', emsp: ' ', thinsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', times: '×', rarr: '→', larr: '←',
  quest: '?', excl: '!', ast: '*', midast: '*', num: '#', grave: '`',
  lbrack: '[', lsqb: '[', rbrack: ']', rsqb: ']', lpar: '(', rpar: ')',
  lowbar: '_', colon: ':', sol: '/', commat: '@', period: '.', comma: ',',
  semi: ';', hyphen: '-', dash: '‐', plus: '+', equals: '=', verbar: '|', tilde: '~',
  newline: '\n', tab: '\t',
};

const LEGACY_ENTITIES = 'nbsp|amp|lt|gt|quot|copy|reg|middot|times|iquest|iexcl';
const ENTITY_RE = new RegExp(
  `&(?:#[xX]([0-9a-fA-F]+);?|#(\\d+);?|([a-zA-Z][a-zA-Z0-9]+);|(${LEGACY_ENTITIES})(?![A-Za-z0-9=]))`,
  'gi',
);

function validScalar(code) {
  return Number.isFinite(code) && code >= 1 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
}

export function decodeEntities(text, { line = 1, unsupported = null } = {}) {
  return text.replace(ENTITY_RE, (full, hex, dec, name, legacy) => {
    if (hex || dec) {
      const code = Number.parseInt(hex ?? dec, hex ? 16 : 10);
      if (validScalar(code)) return String.fromCodePoint(code);
      if (unsupported) unsupported.push({ entity: full, line });
      return full;
    }
    const key = (name ?? legacy).toLowerCase();
    const decoded = NAMED_ENTITIES[key];
    if (decoded !== undefined) return decoded;
    if (unsupported) unsupported.push({ entity: full, line });
    return full;
  });
}

export function detectFormat(raw) {
  return HTML_DETECT_RE.test(raw) ? 'html' : 'text';
}

function scanHtmlTagLines(src) {
  const starts = [];
  const ends = [];
  let line = 1;
  let i = 0;
  const len = src.length;
  while (i < len) {
    const ch = src[i];
    if (ch === '\n') { line += 1; i += 1; continue; }
    if (ch !== '<') { i += 1; continue; }
    if (src.startsWith('<!--', i)) {
      const close = src.indexOf('-->', i + 4);
      const endIdx = close === -1 ? len : close + 3;
      for (let j = i; j < endIdx; j += 1) if (src[j] === '\n') line += 1;
      i = endIdx;
      continue;
    }
    const openLine = line;
    const isEnd = src[i + 1] === '/';
    const nameMatch = src.slice(i + (isEnd ? 2 : 1)).match(/^([a-zA-Z][a-zA-Z0-9-]*)/);
    if (!nameMatch) { i += 1; continue; }
    const tag = nameMatch[1].toLowerCase();
    let j = i + (isEnd ? 2 : 1) + nameMatch[1].length;
    let quote = null;
    while (j < len) {
      const c = src[j];
      if (c === '\n') line += 1;
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '>') {
        j += 1;
        break;
      }
      j += 1;
    }
    const record = { tag, openLine, closeLine: line };
    if (isEnd) ends.push(record);
    else starts.push(record);
    i = j;
  }
  return { starts, ends };
}

function makeBlock(tag, line, listDepth = 0) {
  return {
    tag,
    line,
    listDepth,
    segments: [],
    links: [],
    firstTokenKind: null,
    leadingBold: null,
  };
}

function makeLineAcc() {
  return { text: '', charLines: [], nonLinkChars: 0, linkIds: new Set(), firstLinkLine: null, mentions: [] };
}

function flushRenderedLine(acc, out, mentionsById) {
  if (acc.text.trim().length === 0) return;
  const firstNonWs = acc.text.search(/\S/);
  const line = firstNonWs === -1 ? (acc.charLines[0] ?? 1) : (acc.charLines[firstNonWs] ?? 1);
  const mentions = acc.mentions.map((m) => ({
    id: m.id,
    start: m.start,
    end: m.end,
    text: mentionsById.get(m.id)?.text ?? '',
  }));
  out.push({
    line,
    text: acc.text,
    charLines: acc.charLines,
    nonLinkChars: acc.nonLinkChars,
    linkCount: acc.linkIds.size,
    firstLinkLine: acc.firstLinkLine,
    mentions,
  });
}

function flushSourceLine(acc, out) {
  if (acc.text.trim().length === 0) return;
  const firstNonWs = acc.text.search(/\S/);
  const line = firstNonWs === -1 ? (acc.charLines[0] ?? 1) : (acc.charLines[firstNonWs] ?? 1);
  out.push({ line, text: acc.text, charLines: acc.charLines });
}

function appendToLine(acc, seg, isLeadingBold) {
  const start = acc.text.length;
  for (let i = 0; i < seg.text.length; i += 1) {
    const ch = seg.text[i];
    acc.text += ch;
    acc.charLines.push(seg.line);
    if (!seg.inLink && /[\p{L}\p{N}]/u.test(ch)) acc.nonLinkChars += 1;
  }
  const end = acc.text.length;
  if (seg.linkId !== null) {
    acc.linkIds.add(seg.linkId);
    if (acc.firstLinkLine === null) acc.firstLinkLine = seg.line;
  }
  if (seg.mentionId !== null) {
    const prev = acc.mentions[acc.mentions.length - 1];
    if (prev && prev.id === seg.mentionId) prev.end = end;
    else acc.mentions.push({ id: seg.mentionId, start, end });
  }
  if (isLeadingBold && acc.leadingBoldEnd !== null) acc.leadingBoldEnd = end;
}

function finalizeBlock(block, mentionsById) {
  const renderedLines = [];
  const sourceLines = [];
  let rAcc = makeLineAcc();
  rAcc.leadingBoldEnd = 0;
  let sAcc = { text: '', charLines: [] };
  let sawNonBoldText = false;
  let firstLineLeadingBoldLen = 0;

  for (const seg of block.segments) {
    if (seg.kind === 'hard-break') {
      if (renderedLines.length === 0) firstLineLeadingBoldLen = rAcc.leadingBoldEnd ?? 0;
      flushRenderedLine(rAcc, renderedLines, mentionsById);
      rAcc = makeLineAcc();
      rAcc.leadingBoldEnd = null;
      flushSourceLine(sAcc, sourceLines);
      sAcc = { text: '', charLines: [] };
      continue;
    }
    if (seg.kind === 'soft-break') {
      if (rAcc.text.length > 0 && !/\s$/.test(rAcc.text)) {
        rAcc.text += ' ';
        rAcc.charLines.push(seg.line);
        if (seg.mentionId !== null) {
          const prev = rAcc.mentions[rAcc.mentions.length - 1];
          if (prev && prev.id === seg.mentionId) prev.end = rAcc.text.length;
        }
      }
      flushSourceLine(sAcc, sourceLines);
      sAcc = { text: '', charLines: [] };
      continue;
    }
    const isLeadingBold = seg.isLeadingBold === true && renderedLines.length === 0;
    if (!isLeadingBold && seg.text.trim().length > 0) {
      if (renderedLines.length === 0 && rAcc.leadingBoldEnd !== null) {
        firstLineLeadingBoldLen = rAcc.leadingBoldEnd;
        rAcc.leadingBoldEnd = null;
      }
    }
    if (!seg.inBold && seg.text.trim().length > 0) sawNonBoldText = true;
    appendToLine(rAcc, seg, isLeadingBold);
    for (let i = 0; i < seg.text.length; i += 1) {
      sAcc.text += seg.text[i];
      sAcc.charLines.push(seg.line);
    }
  }
  if (renderedLines.length === 0 && rAcc.leadingBoldEnd !== null) {
    firstLineLeadingBoldLen = rAcc.leadingBoldEnd;
  }
  flushRenderedLine(rAcc, renderedLines, mentionsById);
  flushSourceLine(sAcc, sourceLines);

  const trimmed = renderedLines.map((l) => l.text.trim()).join('\n');
  if (block.leadingBold) {
    block.leadingBold.text = block.leadingBold.text.replace(/\s+/g, ' ').trim();
    block.leadingBold.wholeBlockBold = !sawNonBoldText && trimmed.length > 0;
    block.leadingBold.renderedLen = firstLineLeadingBoldLen;
  }

  return {
    tag: block.tag,
    line: block.line,
    listDepth: block.listDepth,
    links: block.links,
    leadingBold: block.leadingBold,
    renderedLines,
    sourceLines,
    trimmed,
    lineCount: renderedLines.length,
  };
}

function parsePlainText(src) {
  const rawLines = src.split('\n');
  const blocks = [];
  const emptyMentions = new Map();
  let current = null;
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const lineNum = idx + 1;
    const text = rawLines[idx];
    if (text.trim().length === 0) {
      if (current) { blocks.push(finalizeBlock(current, emptyMentions)); current = null; }
      continue;
    }
    if (!current) current = makeBlock('p', lineNum, 0);
    else current.segments.push({ kind: 'hard-break', line: lineNum - 1 });
    current.segments.push({
      kind: 'text', text, line: lineNum, inBold: false, inLink: false, linkId: null, mentionId: null, isLeadingBold: false,
    });
  }
  if (current) blocks.push(finalizeBlock(current, emptyMentions));
  return {
    format: 'text',
    blocks,
    links: [],
    disallowedTags: [],
    badLinks: [],
    unsupportedEntities: [],
    visibleText: blocks.map((b) => b.trimmed).filter(Boolean).join('\n\n'),
  };
}

function parseHtml(src) {
  const { starts, ends } = scanHtmlTagLines(src);
  let startCursor = 0;
  let endCursor = 0;
  let curLine = 1;

  const consumeStart = (tag) => {
    for (let k = startCursor; k < starts.length; k += 1) {
      if (starts[k].tag === tag) { startCursor = k + 1; return starts[k]; }
    }
    return { tag, openLine: curLine, closeLine: curLine };
  };
  const consumeEnd = (tag) => {
    for (let k = endCursor; k < ends.length; k += 1) {
      if (ends[k].tag === tag) { endCursor = k + 1; return ends[k]; }
    }
    return { tag, openLine: curLine, closeLine: curLine };
  };

  const blocks = [];
  const blockStack = [];
  const links = [];
  const mentionsById = new Map();
  const disallowedTags = [];
  const badLinks = [];
  const unsupportedEntities = [];
  let implicitBlock = null;
  let listDepth = 0;
  let boldDepth = 0;
  let activeLink = null;
  let activeLeadingBold = null;
  const mentionStack = [];
  let nextLinkId = 0;
  let nextMentionId = 0;

  let pendingText = '';
  let pendingStartLine = 1;

  const currentBlock = () => blockStack[blockStack.length - 1] ?? null;
  const activeBlock = () => currentBlock() ?? implicitBlock;
  const activeMention = () => mentionStack[mentionStack.length - 1] ?? null;
  const ensureBlock = (line) => {
    const active = currentBlock();
    if (active) return active;
    if (!implicitBlock) {
      implicitBlock = makeBlock('p', line, 0);
      blocks.push(implicitBlock);
    }
    return implicitBlock;
  };
  const closeImplicit = () => { implicitBlock = null; };

  const ingestDecoded = (target, decoded, line) => {
    const mention = activeMention();
    const flags = {
      inBold: boldDepth > 0,
      inLink: activeLink !== null,
      linkId: activeLink ? activeLink.id : null,
      mentionId: mention ? mention.id : null,
      isLeadingBold: activeLeadingBold !== null,
    };
    const subParts = decoded.split(/\r?\n/);
    for (let s = 0; s < subParts.length; s += 1) {
      if (s > 0) target.segments.push({ kind: 'hard-break', line });
      const part = subParts[s];
      if (part.length > 0) {
        target.segments.push({ kind: 'text', text: part, line, ...flags });
        if (target.firstTokenKind === null && part.trim().length > 0) {
          target.firstTokenKind = flags.inBold ? 'bold' : 'text';
        }
      }
    }
  };

  const flushText = () => {
    if (!pendingText) return;
    const raw = pendingText;
    let line = pendingStartLine;
    pendingText = '';

    const target = raw.trim().length > 0 ? ensureBlock(line) : activeBlock();
    const mention = activeMention();
    const parts = raw.split('\n');
    for (let idx = 0; idx < parts.length; idx += 1) {
      if (idx > 0) {
        if (target) target.segments.push({ kind: 'soft-break', line, mentionId: mention ? mention.id : null });
        if (activeLink) activeLink.text += ' ';
        if (activeLeadingBold) activeLeadingBold.text += ' ';
        if (mention) mention.text += ' ';
        line += 1;
      }
      const decoded = decodeEntities(parts[idx], { line, unsupported: unsupportedEntities });
      if (target) ingestDecoded(target, decoded, line);
      if (activeLink) activeLink.text += decoded;
      if (activeLeadingBold) activeLeadingBold.text += decoded;
      if (mention) mention.text += decoded;
    }
    curLine = line;
  };

  const rw = new HTMLRewriter()
    .on('voa-root', {
      text(chunk) {
        if (chunk.text) {
          if (!pendingText) pendingStartLine = curLine;
          pendingText += chunk.text;
        }
        if (chunk.lastInTextNode) flushText();
      },
    })
    .on('*', {
      element(el) {
        const tag = el.tagName.toLowerCase();
        if (tag === 'voa-root') return;
        flushText();
        const pos = consumeStart(tag);
        curLine = pos.closeLine;
        if (!ALLOWED_HTML_TAGS.has(tag)) {
          disallowedTags.push({ tag, line: pos.openLine });
        }
        if (tag === 'br') {
          const target = ensureBlock(pos.openLine);
          target.segments.push({ kind: 'hard-break', line: pos.openLine });
          return;
        }
        if (tag === 'ul' || tag === 'ol') {
          closeImplicit();
          listDepth += 1;
          el.onEndTag(() => {
            flushText();
            curLine = consumeEnd(tag).closeLine;
            listDepth = Math.max(0, listDepth - 1);
          });
          return;
        }
        if (tag === 'p' || tag === 'li' || tag === 'div' || /^h[1-6]$/.test(tag)) {
          closeImplicit();
          const block = makeBlock(tag, pos.openLine, tag === 'li' ? listDepth : 0);
          blocks.push(block);
          blockStack.push(block);
          el.onEndTag(() => {
            flushText();
            curLine = consumeEnd(tag).closeLine;
            if (blockStack[blockStack.length - 1] === block) blockStack.pop();
          });
          return;
        }
        if (tag === 'strong' || tag === 'b') {
          const block = ensureBlock(pos.openLine);
          boldDepth += 1;
          let startedLeading = false;
          if (block.firstTokenKind === null && block.leadingBold === null) {
            activeLeadingBold = { text: '', line: pos.openLine, wholeBlockBold: false, renderedLen: 0 };
            block.leadingBold = activeLeadingBold;
            startedLeading = true;
          }
          el.onEndTag(() => {
            flushText();
            curLine = consumeEnd(tag).closeLine;
            boldDepth = Math.max(0, boldDepth - 1);
            if (startedLeading) activeLeadingBold = null;
          });
          return;
        }
        if (tag === 'at') {
          ensureBlock(pos.openLine);
          const mention = { id: nextMentionId++, line: pos.openLine, text: '' };
          mentionsById.set(mention.id, mention);
          mentionStack.push(mention);
          el.onEndTag(() => {
            flushText();
            curLine = consumeEnd(tag).closeLine;
            if (mentionStack[mentionStack.length - 1] === mention) mentionStack.pop();
          });
          return;
        }
        if (tag === 'a') {
          const block = ensureBlock(pos.openLine);
          const href = el.getAttribute('href');
          const link = { id: nextLinkId++, line: pos.openLine, href, text: '' };
          links.push(link);
          block.links.push(link);
          activeLink = link;
          if (!href || !/^https?:\/\/\S+$/i.test(href.trim())) {
            badLinks.push({ line: pos.openLine, reason: 'anchor must have a valid http(s) href' });
          }
          el.onEndTag(() => {
            flushText();
            curLine = consumeEnd(tag).closeLine;
            if (activeLink === link) activeLink = null;
          });
          return;
        }
        if (!VOID_TAGS.has(tag)) {
          el.onEndTag(() => {
            flushText();
            curLine = consumeEnd(tag).closeLine;
          });
        }
      },
    })
    .onDocument({
      comments(c) {
        flushText();
        curLine += c.text.split('\n').length - 1;
      },
    });

  rw.transform(`<voa-root>${src}</voa-root>`);
  flushText();

  for (const mention of mentionsById.values()) {
    mention.text = mention.text.replace(/\s+/g, ' ').trim();
  }
  for (const link of links) {
    link.text = link.text.replace(/\s+/g, ' ').trim();
  }
  const finalized = blocks.map((b) => finalizeBlock(b, mentionsById));
  return {
    format: 'html',
    blocks: finalized,
    links,
    disallowedTags,
    badLinks,
    unsupportedEntities,
    visibleText: finalized.map((b) => b.trimmed).filter(Boolean).join('\n'),
  };
}

export function parseDraft(raw, format = 'auto') {
  const normalized = raw.replace(/\r\n?/g, '\n');
  const resolved = format === 'auto' ? detectFormat(normalized) : format;
  return resolved === 'html' ? parseHtml(normalized) : parsePlainText(normalized);
}
