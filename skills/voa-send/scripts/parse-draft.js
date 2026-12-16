// Deterministic HTMLRewriter + plain-text parser preserving 1-based source line numbers.

export const ALLOWED_HTML_TAGS = new Set([
  'p', 'strong', 'b', 'em', 'i', 'ul', 'ol', 'li', 'a', 'br', 'span', 'at',
]);

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'area', 'base', 'col', 'embed', 'param', 'source', 'track', 'wbr']);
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

export function decodeEntities(text, { line = 1, unsupported = null } = {}) {
  return text.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z][a-zA-Z0-9]+));/g, (full, hex, dec, name) => {
    if (hex) {
      const code = Number.parseInt(hex, 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
      if (unsupported) unsupported.push({ entity: full, line });
      return full;
    }
    if (dec) {
      const code = Number.parseInt(dec, 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
      if (unsupported) unsupported.push({ entity: full, line });
      return full;
    }
    const decoded = NAMED_ENTITIES[name.toLowerCase()];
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

function appendTextSegments(block, rawText, startLine, flags, unsupported = null) {
  const parts = rawText.split('\n');
  let line = startLine;
  for (let idx = 0; idx < parts.length; idx += 1) {
    if (idx > 0) {
      block.segments.push({ text: '\n', line, ...flags, isNewline: true });
      line += 1;
    }
    const decoded = decodeEntities(parts[idx], { line, unsupported });
    const subParts = decoded.split(/\r?\n/);
    for (let s = 0; s < subParts.length; s += 1) {
      if (s > 0) block.segments.push({ text: '\n', line, ...flags, isNewline: true });
      const part = subParts[s];
      if (part.length > 0) {
        block.segments.push({ text: part, line, ...flags, isNewline: false });
        if (block.firstTokenKind === null && part.trim().length > 0) {
          block.firstTokenKind = flags.inBold ? 'bold' : 'text';
        }
      }
    }
  }
  return line;
}

function finalizeBlock(block) {
  let text = '';
  const charLines = [];
  for (const seg of block.segments) {
    for (let i = 0; i < seg.text.length; i += 1) {
      text += seg.text[i];
      charLines.push(seg.line);
    }
  }
  const nonWsBoldOnly = block.segments.every((seg) => seg.inBold || seg.text.trim().length === 0);
  if (block.leadingBold) {
    block.leadingBold.wholeBlockBold = nonWsBoldOnly && text.trim().length > 0;
  }
  const nonEmptyLines = text.split('\n').filter((l) => l.trim().length > 0);
  return {
    ...block,
    text,
    trimmed: text.trim(),
    charLines,
    lineCount: nonEmptyLines.length,
  };
}

function parsePlainText(src) {
  const rawLines = src.split('\n');
  const blocks = [];
  let current = null;
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const lineNum = idx + 1;
    const text = rawLines[idx];
    if (text.trim().length === 0) {
      if (current) { blocks.push(finalizeBlock(current)); current = null; }
      continue;
    }
    if (!current) current = makeBlock('p', lineNum, 0);
    else current.segments.push({ text: '\n', line: lineNum - 1, inBold: false, inLink: false, inMention: false, isNewline: true });
    current.segments.push({ text, line: lineNum, inBold: false, inLink: false, inMention: false, isNewline: false });
  }
  if (current) blocks.push(finalizeBlock(current));
  return {
    format: 'text',
    blocks,
    links: [],
    disallowedTags: [],
    badLinks: [],
    unsupportedEntities: [],
    visibleText: blocks.map((b) => b.trimmed).join('\n\n'),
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
  const disallowedTags = [];
  const badLinks = [];
  const unsupportedEntities = [];
  let implicitBlock = null;
  let listDepth = 0;
  let boldDepth = 0;
  let mentionDepth = 0;
  let activeLink = null;
  let activeLeadingBold = null;

  const currentBlock = () => blockStack[blockStack.length - 1] ?? null;
  const activeBlock = () => currentBlock() ?? implicitBlock;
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

  const rw = new HTMLRewriter()
    .on('voa-root', {
      text(chunk) {
        if (!chunk.text) return;
        const target = chunk.text.trim().length > 0 ? ensureBlock(curLine) : activeBlock();
        const flags = { inBold: boldDepth > 0, inLink: activeLink !== null, inMention: mentionDepth > 0 };
        if (target) {
          curLine = appendTextSegments(target, chunk.text, curLine, flags, unsupportedEntities);
        } else {
          curLine += chunk.text.split('\n').length - 1;
        }
        const decoded = decodeEntities(chunk.text);
        if (activeLink) activeLink.text += decoded;
        if (activeLeadingBold) activeLeadingBold.text += decoded;
      },
    })
    .on('*', {
      element(el) {
        const tag = el.tagName.toLowerCase();
        if (tag === 'voa-root') return;
        const pos = consumeStart(tag);
        curLine = pos.closeLine;
        if (!ALLOWED_HTML_TAGS.has(tag)) {
          disallowedTags.push({ tag, line: pos.openLine });
        }
        if (tag === 'br') {
          const target = ensureBlock(pos.openLine);
          target.segments.push({ text: '\n', line: pos.openLine, inBold: boldDepth > 0, inLink: activeLink !== null, inMention: mentionDepth > 0, isNewline: true });
          return;
        }
        if (tag === 'ul' || tag === 'ol') {
          closeImplicit();
          listDepth += 1;
          el.onEndTag(() => {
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
            activeLeadingBold = { text: '', line: pos.openLine, wholeBlockBold: false };
            block.leadingBold = activeLeadingBold;
            startedLeading = true;
          }
          el.onEndTag(() => {
            curLine = consumeEnd(tag).closeLine;
            boldDepth = Math.max(0, boldDepth - 1);
            if (startedLeading) activeLeadingBold = null;
          });
          return;
        }
        if (tag === 'at') {
          mentionDepth += 1;
          el.onEndTag(() => {
            curLine = consumeEnd(tag).closeLine;
            mentionDepth = Math.max(0, mentionDepth - 1);
          });
          return;
        }
        if (tag === 'a') {
          const block = ensureBlock(pos.openLine);
          const href = el.getAttribute('href');
          const link = { line: pos.openLine, href, text: '' };
          links.push(link);
          block.links.push(link);
          activeLink = link;
          if (!href || !/^https?:\/\/\S+$/i.test(href.trim())) {
            badLinks.push({ line: pos.openLine, reason: 'anchor must have a valid http(s) href' });
          }
          el.onEndTag(() => {
            curLine = consumeEnd(tag).closeLine;
            if (activeLink === link) activeLink = null;
          });
          return;
        }
        if (!VOID_TAGS.has(tag)) {
          el.onEndTag(() => { curLine = consumeEnd(tag).closeLine; });
        }
      },
    })
    .onDocument({
      comments(c) {
        curLine += c.text.split('\n').length - 1;
      },
    });

  rw.transform(`<voa-root>${src}</voa-root>`);
  const finalized = blocks.map(finalizeBlock);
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
