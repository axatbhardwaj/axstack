#!/usr/bin/env bun

const help = `Usage: bun inline-glass-check.js [--json] FILE
  FILE    Exact final UTF-8 HTML bytes for a self-contained T3 inline page.
  --json  Print {sha256, findings: [{rule, target, detail}]} instead of finding lines.
  --help  Show input, output and effects.
The embed supplies an opaque html background. Reset it unconditionally in the
page with an unlayered rule or !important. Keep body and its first content
child transparent when that child is a block container such as main, div or
section. Use explicit html and body tags.
Use transparent or color-mix() of a T3 theme token and transparent at up to 34%
for inner backgrounds. Use .mark on the selector subject or inline element for
small solid data marks. SVG stylesheets are checked for shell paint and palette switches.
Checks authored declarations conservatively, including conditional rules and
overridden values. It cannot run scripts, load stylesheets or compute layout.
Shell checks use the selector subject and approximate dynamic states.
Effects: reads only FILE and prints to stdout or stderr. No writes or network.
Exit: 0 pass, 1 usage/read error, 2 findings.`;

const maxTint = 34;
const themeToken = /^--(?:(?:background|foreground|ring|border|input)|(?:card|popover|primary|secondary|muted|accent|destructive|success|warning|info)(?:-foreground)?|chart-[1-6]|sidebar(?:-(?:foreground|primary|primary-foreground|accent|accent-foreground|border|ring))?)$/;
const wrapperTags = new Set('article aside blockquote details dialog div fieldset figure footer form header main nav section'.split(' '));
const paletteQuery = /\(\s*prefers-color-scheme\b/i;
const marker = `data-glass-${crypto.randomUUID()}`;
const cssAtom = /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\(?:[\da-f]{1,6}[\t\n\f\r ]?|[\s\S])/gi;
const cssTokens = new RegExp(`${cssAtom.source}|[()\\[\\]{};,>+~:.\\s]`, 'gi');

function cssText(source) {
  return source.replace(cssAtom, (token) => token.startsWith('/*') ? ' ' : token);
}

function cssName(source) {
  return source.replace(/\\(?:([\da-f]{1,6})[\t\n\f\r ]?|([^\n\r\f]))/gi, (_, hex, char) => {
    if (!hex) return char;
    const point = Number.parseInt(hex, 16);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '\ufffd';
  });
}

// Keep functions and attribute selectors whole. A stray closer cannot hide later tokens.
function* cssUnits(css) {
  const closers = [];
  let start;
  for (const { 0: token, index } of css.matchAll(cssTokens)) {
    if (token === '(' || token === '[') {
      if (!closers.length) start = index;
      closers.push(token === '(' ? ')' : ']');
    } else if (closers.length) {
      if (token === closers.at(-1)) {
        closers.pop();
        if (!closers.length) yield { token: css.slice(start, index + 1), index: start };
      }
    } else {
      yield { token, index };
    }
  }
  if (closers.length) yield { token: css.slice(start), index: start, unclosed: true };
}

function commaList(source) {
  let start = 0;
  const parts = [];
  for (const { token, index } of cssUnits(source)) {
    if (token !== ',') continue;
    parts.push(source.slice(start, index).trim());
    start = index + 1;
  }
  return [...parts, source.slice(start).trim()];
}

function declarations(css, onBackground, onPalette, onUnclosed, inline = false) {
  const scopes = [{ selectors: [], conditional: false, layered: false }];
  let start = 0;
  function declaration(text) {
    const { selectors, conditional, layered } = scopes.at(-1);
    if (!inline && !selectors.length) return;
    const colon = text.indexOf(':');
    if (colon < 0) return;
    const property = cssName(text.slice(0, colon).trim()).toLowerCase();
    if (!['background', 'background-color', 'background-image', 'all'].includes(property)) return;
    const raw = text.slice(colon + 1);
    const priority = /!\s*important\s*$/i;
    const important = priority.test(raw);
    const value = raw.replace(priority, '').trim();
    if (!value) return;
    for (const target of inline ? [null] : selectors) onBackground({ target, conditional, layered, important, property, value });
  }
  for (const { token, index, unclosed } of cssUnits(css)) {
    if (unclosed) return onUnclosed();
    if (token !== '{' && token !== '}' && token !== ';') continue;
    const text = css.slice(start, index).trim();
    start = index + 1;
    if (token === '{') {
      const parent = scopes.at(-1);
      if (text.startsWith('@')) {
        const name = cssName(text).toLowerCase();
        if (/^@media\b/.test(name) && paletteQuery.test(name)) onPalette();
        const layer = /^@layer\b/.test(name);
        scopes.push({ ...parent, conditional: parent.conditional || !layer, layered: parent.layered || layer });
      } else {
        const selectors = commaList(text);
        scopes.push({
          selectors: parent.selectors.length ? parent.selectors.flatMap((outer) =>
            selectors.map((inner) => inner.includes('&') ? inner.replaceAll('&', outer) : `${outer} ${inner}`)) : selectors,
          conditional: parent.conditional, layered: parent.layered,
        });
      }
    } else {
      if (token === ';' && /^@import\b/i.test(cssName(text)) && paletteQuery.test(cssName(text))) onPalette();
      declaration(text);
      if (token === '}' && scopes.length > 1) scopes.pop();
    }
  }
  declaration(css.slice(start).trim());
}

function transparent({ property, value }) {
  const color = cssName(value).toLowerCase();
  if (color === 'initial' || color === 'unset') return true;
  if (property === 'background-color') return color === 'transparent';
  if (property === 'background-image') return color === 'none';
  return property === 'background' && /^(?:transparent(?:\s+none)?|none(?:\s+transparent)?)$/.test(color);
}

function functionBody(value, name) {
  if (!value.toLowerCase().startsWith(`${name}(`)) return null;
  const first = cssUnits(value).next();
  if (first.done === true) return null;
  const group = first.value;
  return group.index === name.length && !group.unclosed && group.index + group.token.length === value.length
    ? group.token.slice(1, -1) : null;
}

function tint(value) {
  const mix = functionBody(value, 'color-mix');
  if (mix === null) return false;
  const [space, ...colors] = commaList(mix);
  if (!/^in\s+[\w-]+(?:\s+(?:shorter|longer|increasing|decreasing)\s+hue)?$/i.test(space)
    || colors.length !== 2) return false;
  const parts = colors.map((color) => {
    const end = /\s+((?:\d*\.)?\d+)%$/.exec(color);
    if (end) return { color: color.slice(0, end.index), weight: Number(end[1]) };
    const start = /^((?:\d*\.)?\d+)%\s+/.exec(color);
    return { color: start ? color.slice(start[0].length) : color, weight: start ? Number(start[1]) : null };
  });
  const clear = parts.find((part) => /^transparent$/i.test(part.color));
  const solid = parts.find((part) => part !== clear);
  const variable = functionBody(solid.color, 'var');
  if (!clear || variable === null || !themeToken.test(commaList(variable)[0])) return false;
  const opaque = solid.weight ?? (clear.weight === null ? 50 : 100 - clear.weight);
  const alphaZero = clear.weight ?? 100 - opaque;
  const total = opaque + alphaZero;
  return opaque >= 0 && opaque <= 100 && alphaZero >= 0 && alphaZero <= 100 && total > 0
    && opaque * 100 <= maxTint * Math.max(100, total);
}

function solidMark({ property, value }) {
  if (property === 'background-color') return true;
  if (property !== 'background') return false;
  if (/^(?:#[\da-f]+|[\w-]+)$/i.test(value)) return true;
  const name = /^(var|rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i.exec(value)?.[1];
  return !!name && functionBody(value, name.toLowerCase()) !== null;
}

const noMatch = 0;
const possibleMatch = 1;
const definiteMatch = 2;
const shellParents = { wrapper: 'body', body: 'html' };
const pseudoElements = new Set(['before', 'after', 'first-line', 'first-letter']);
const states = new Set((
  'active any-link autofill blank defined dir empty first-child first-of-type focus focus-visible focus-within ' +
  'fullscreen has hover indeterminate invalid lang last-child last-of-type link modal nth-child nth-last-child ' +
  'nth-last-of-type nth-of-type only-child only-of-type open optional out-of-range placeholder-shown popover-open ' +
  'read-only read-write required target user-invalid user-valid valid visited checked disabled enabled'
).split(' '));
const invalidSelector = { evaluate: () => noMatch, mark: false, weighted: false, valid: false };

function selectorChain(selector) {
  const parts = [];
  let start = 0;
  let relation;
  for (const { token, index } of cssUnits(selector)) {
    if (!/^[\s>+~]$/.test(token)) continue;
    const compound = selector.slice(start, index);
    if (compound) {
      parts.push({ compound, relation });
      relation = ' ';
    }
    if (token.trim()) relation = token;
    start = index + 1;
  }
  const compound = selector.slice(start);
  if (compound) parts.push({ compound, relation });
  return parts;
}

function compileCompound(compound, match) {
  const units = [...cssUnits(compound)];
  const filters = [];
  let basic = '';
  let cursor = 0;
  let mark = false;
  let weighted = false;
  for (const [position, { token, index, unclosed }] of units.entries()) {
    if (unclosed) return invalidSelector;
    if (index < cursor) continue;
    if (token === '.' && /^\.mark(?![\w\\\u0080-\uffff-])/.test(compound.slice(index))) mark = true;
    if (/^\[\s*data-theme(?:[\s~|^$*=]|\])/i.test(token)) {
      basic += compound.slice(cursor, index);
      cursor = index + token.length;
      filters.push(() => possibleMatch);
      weighted = true;
    }
    if (token !== ':') continue;
    const pseudo = /^(:{1,2})([\w-]+)/.exec(compound.slice(index));
    if (!pseudo) continue;
    const name = pseudo[2].toLowerCase();
    if (pseudo[1] === '::' || pseudoElements.has(name)) return { evaluate: () => noMatch, mark, weighted, pseudoElement: true };
    basic += compound.slice(cursor, index);
    cursor = index + pseudo[0].length;
    const next = units[position + 1];
    const args = next?.index === cursor && !next.unclosed && next.token.startsWith('(') ? next.token : null;
    if (args) cursor += args.length;

    if (name === 'root' || name === 'scope') {
      filters.push((shell) => shell === 'html' ? definiteMatch : noMatch);
      weighted = true;
    } else if (args && ['is', 'where', 'not'].includes(name)) {
      const parsed = commaList(args.slice(1, -1)).map((item) => compileSelector(item, match));
      const branches = parsed.filter((branch) => branch.valid && !branch.pseudoElement);
      if (!branches.length || (name === 'not' && branches.length !== parsed.length)) return invalidSelector;
      filters.push((shell) => {
        const result = Math.max(noMatch, ...branches.map((branch) => branch.evaluate(shell)));
        return name === 'not' ? definiteMatch - result : result;
      });
      weighted ||= name !== 'where' && branches.some((branch) => branch.weighted);
    } else if (states.has(name)) {
      const eligible = name === 'checked' ? match('input, option')
        : name === 'disabled' || name === 'enabled' ? match('button, input, select, textarea, optgroup, option, fieldset') : null;
      filters.push((shell) => !eligible || eligible(shell) ? possibleMatch : noMatch);
      weighted = true;
    } else {
      return invalidSelector;
    }
  }
  basic += compound.slice(cursor);
  const matches = match(basic || '*');
  if (!matches) return invalidSelector;
  return {
    evaluate: (shell) => matches(shell) ? Math.min(definiteMatch, ...filters.map((filter) => filter(shell))) : noMatch,
    mark,
    weighted: weighted || !!basic.replaceAll('*', ''),
    valid: true,
  };
}

function compileSelector(selector, match) {
  const parts = selectorChain(selector).map(({ compound, relation }) => ({ ...compileCompound(compound, match), relation }));
  if (!parts.length || parts.some((part) => part.valid === false)) return invalidSelector;
  function evaluate(shell, index = parts.length - 1) {
    if (!shell || index < 0) return noMatch;
    const part = parts[index];
    const current = part.evaluate(shell);
    if (current === noMatch || !part.relation) return current;
    if (part.relation === '+' || part.relation === '~') return shell === 'html' ? noMatch : possibleMatch;
    const parent = shellParents[shell];
    const closest = evaluate(parent, index - 1);
    const ancestor = part.relation === ' ' ? evaluate(shellParents[parent], index - 1) : noMatch;
    return Math.min(current, Math.max(closest, ancestor));
  }
  return {
    evaluate, mark: parts.at(-1).mark, valid: true,
    weighted: parts.some((part) => part.weighted),
    pseudoElement: parts.some((part) => part.pseudoElement),
  };
}

function attr(element, name) {
  return (element.getAttribute(name) ?? '').replace(/&(?:#(x[\da-f]+|\d+);?|([\w]+);)/gi, (whole, point, named) => {
    if (!point) return { amp: '&', apos: "'", colon: ':', lpar: '(', percnt: '%', quot: '"', rpar: ')', Tab: '\t', NewLine: '\n' }[named] ?? whole;
    const code = point[0].toLowerCase() === 'x' ? Number.parseInt(point.slice(1), 16) : Number(point);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
  });
}

async function inspect(bytes) {
  const findings = [];
  const seen = new Set();
  function add(rule, target, detail) {
    const finding = { rule, target, detail };
    const key = JSON.stringify(finding);
    if (!seen.has(key)) findings.push(finding);
    seen.add(key);
  }

  const sources = [];
  let hasHtml = false;
  let hasBody = false;
  let firstContent = true;
  const html = await new HTMLRewriter()
    .on('html, body', { element(element) {
      const tag = element.tagName.toLowerCase();
      if (tag === 'html') hasHtml = true;
      if (tag === 'body') hasBody = true;
      element.setAttribute(marker, tag);
    } })
    .on('body > :not(style, script, template, link, meta, noscript)', { element(element) {
      if (!firstContent) return;
      firstContent = false;
      if (wrapperTags.has(element.tagName.toLowerCase())) element.setAttribute(marker, 'wrapper');
    } })
    .on('*', { element(element) {
      const tag = element.tagName.toLowerCase();
      const classes = attr(element, 'class').trim().split(/\s+/).filter(Boolean);
      const id = attr(element, 'id');
      const target = `${tag}${id ? `#${id}` : classes.map((name) => `.${name}`).join('')}`;
      const shell = ['html', 'body'].includes(tag) || element.hasAttribute(marker);
      const inline = { tag, target, shell, mark: classes.includes('mark') };
      if (element.hasAttribute('style')) sources.push({ css: attr(element, 'style'), inline });
      for (const property of ['bgcolor', 'background']) {
        if (['body', 'table', 'td', 'th', 'tr'].includes(tag) && element.hasAttribute(property)) {
          sources.push({ legacy: property, inline });
        }
      }
      if (['link', 'style'].includes(tag) && paletteQuery.test(cssName(cssText(attr(element, 'media'))))) {
        sources.push({ palette: `${tag}[media]` });
      }
    } })
    .on('style', {
      element(element) {
        const type = attr(element, 'type').trim().toLowerCase();
        sources.push({ css: '', conditional: !!attr(element, 'media').trim() || (type !== '' && type !== 'text/css') });
      },
      text(chunk) { sources.at(-1).css += chunk.text; },
    })
    .on('template style', { element() { sources.at(-1).conditional = true; } })
    .on('svg style', { element() { sources.at(-1).svg = true; } })
    .transform(new Response(bytes)).text();

  let rootReset = false;
  function check(rule) {
    const { property, value, target, shell, mark, svg } = rule;
    if (transparent(rule)) return;
    if (shell) add('transparent-shell', target, `${property} must be transparent`);
    else if (!svg && !(mark && solidMark(rule)) && !(['background', 'background-color'].includes(property) && tint(value))) {
      add('glass-cards', target, `${property} must be transparent or a T3 tint at most ${maxTint}%`);
    }
  }

  const rules = [];
  for (const { css, inline, conditional, palette, legacy, svg } of sources) {
    if (palette) add('no-palette-switch', palette, 'prefers-color-scheme bypasses the live T3 theme');
    else if (legacy) rules.push({ property: legacy, value: '', ...inline });
    else declarations(cssText(css), (rule) => {
      rules.push(inline ? { ...rule, ...inline } : { ...rule, conditional: conditional || rule.conditional, svg });
    }, () => add('no-palette-switch', 'style', 'prefers-color-scheme bypasses the live T3 theme'),
    () => add('invalid-css', inline?.target ?? 'style', 'unclosed CSS function or attribute selector'), !!inline);
  }

  const rewriter = new HTMLRewriter();
  const cached = new Map();
  function match(selector) {
    if (cached.has(selector)) return cached.get(selector);
    const shells = new Set();
    try {
      rewriter.on(selector, { element(element) { shells.add(element.getAttribute(marker)); } });
    } catch {
      cached.set(selector, null);
      return null;
    }
    const includes = (shell) => shells.has(shell);
    cached.set(selector, includes);
    return includes;
  }
  const selectors = rules.map((rule) => rule.tag ? null : compileSelector(rule.target, match));
  rewriter.transform(html);
  for (const [index, rule] of rules.entries()) {
    const resets = rule.property !== 'background-image' && transparent(rule);
    if (rule.tag) {
      if (rule.tag === 'html' && resets) rootReset = true;
      check(rule);
    } else {
      const { evaluate, mark, weighted } = selectors[index];
      if (resets && !rule.conditional && (rule.important || (!rule.layered && weighted))
        && evaluate('html') === definiteMatch) rootReset = true;
      const shell = ['html', 'body', 'wrapper'].some((part) => evaluate(part) !== noMatch);
      check({ ...rule, shell, mark });
    }
  }
  if (!rootReset || !hasHtml) findings.unshift({
    rule: 'transparent-shell', target: 'html',
    detail: hasHtml ? 'reset the injected html background to transparent unconditionally' : 'add an explicit html tag with a transparent background',
  });
  if (!hasBody) add('transparent-shell', 'body', 'add an explicit body tag to identify its first block wrapper');
  return { sha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex'), findings };
}

try {
  const args = process.argv.slice(2);
  if (args.includes('--help')) console.log(help);
  else {
    const paths = args.filter((arg) => arg !== '--json');
    if (paths.length !== 1 || paths[0].startsWith('-') || args.length > 2) throw new Error('expected FILE [--json] (see --help)');
    const bytes = new Uint8Array(await Bun.file(paths[0]).arrayBuffer());
    const report = await inspect(bytes);
    if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
    else for (const { rule, target, detail } of report.findings) console.log(`${rule}: ${target.replace(/\s+/g, ' ')}: ${detail}`);
    process.exitCode = report.findings.length ? 2 : 0;
  }
} catch (error) {
  console.error(`inline-glass-check: ${error.message}`);
  process.exitCode = 1;
}
