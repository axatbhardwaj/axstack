#!/usr/bin/env bun

const help = `Usage: bun inline-glass-check.js [--json] FILE
  FILE    Exact final UTF-8 HTML bytes for a self-contained T3 inline page.
  --json  Print {sha256, findings: [{rule, target, detail}]} instead of finding lines.
  --help  Show input, output and effects.
The embed supplies an opaque html background. Reset it unconditionally in the
page. Keep body and its first child transparent when that child is a block
container such as main, div or section. Use explicit html and body tags.
Use transparent or color-mix() of a T3 theme token and transparent at up to 34%
for inner backgrounds. Use .mark as a standalone selector or an inline element
class for small solid data marks. SVG fill is outside the background check.
Checks authored declarations conservatively, including conditional rules and
overridden values. It cannot run scripts, load stylesheets or compute layout.
Use simple background selectors. Unsupported selectors cannot prove shell fit.
Effects: reads only FILE and prints to stdout or stderr. No writes or network.
Exit: 0 pass, 1 usage/read error, 2 findings.`;

const maxTint = 34;
const themeToken = /^--(?:(?:background|foreground|ring|border|input)|(?:card|popover|primary|secondary|muted|accent|destructive|success|warning|info)(?:-foreground)?|chart-[1-6]|sidebar(?:-(?:foreground|primary|primary-foreground|accent|accent-foreground|border|ring))?)$/;
const wrapperTags = new Set('article aside blockquote details dialog div fieldset figure footer form header main nav section'.split(' '));
const paletteQuery = /\(\s*prefers-color-scheme\b/i;
const marker = `data-glass-${crypto.randomUUID()}`;
const cssAtom = /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\(?:[\da-f]{1,6}[\t\n\f\r ]?|[\s\S])/gi;
const selectorTokens = /\[\s*data-theme(?=[\s~|^$*=\]])(?:[^\]"']|"[^"]*"|'[^']*')*\]|::[\w-]+|:(?:root|hover|active|focus(?:-visible|-within)?|visited|target|before|after|first-line|first-letter)(?![\w-])/gi;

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

// Walk CSS punctuation outside strings, functions and attribute selectors.
function* punctuation(css) {
  let depth = 0;
  const tokens = new RegExp(`${cssAtom.source}|[()\\[\\]{};,]`, 'gi');
  for (const { 0: token, index } of css.matchAll(tokens)) {
    if (token === '(' || token === '[') depth++;
    else if (token === ')' || token === ']') depth--;
    else if (depth === 0 && token.length === 1) yield { token, index };
  }
}

function commaList(source) {
  let start = 0;
  const parts = [];
  for (const { token, index } of punctuation(source)) {
    if (token !== ',') continue;
    parts.push(source.slice(start, index).trim());
    start = index + 1;
  }
  return [...parts, source.slice(start).trim()];
}

function declarations(css, onBackground, onPalette, inline = false) {
  const scopes = [{ selectors: [], conditional: false }];
  let start = 0;
  function declaration(text) {
    const { selectors, conditional } = scopes.at(-1);
    if (!inline && !selectors.length) return;
    const colon = text.indexOf(':');
    if (colon < 0) return;
    const property = cssName(text.slice(0, colon).trim()).toLowerCase();
    if (!['background', 'background-color', 'background-image', 'all'].includes(property)) return;
    const value = text.slice(colon + 1).replace(/!\s*important\s*$/i, '').trim();
    if (!value) return;
    for (const target of inline ? [null] : selectors) onBackground({ target, conditional, property, value });
  }
  for (const { token, index } of punctuation(css)) {
    if (token === ',') continue;
    const text = css.slice(start, index).trim();
    start = index + 1;
    if (token === '{') {
      const parent = scopes.at(-1);
      if (text.startsWith('@')) {
        const name = cssName(text).toLowerCase();
        if (/^@media\b/.test(name) && paletteQuery.test(name)) onPalette();
        scopes.push({ ...parent, conditional: parent.conditional || !/^@layer\b/.test(name) });
      } else {
        const selectors = commaList(text);
        scopes.push({
          selectors: parent.selectors.length ? parent.selectors.flatMap((outer) =>
            selectors.map((inner) => inner.includes('&') ? inner.replaceAll('&', outer) : `${outer} ${inner}`)) : selectors,
          conditional: parent.conditional,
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

function tint(value) {
  const mix = /^color-mix\(([\s\S]*)\)$/i.exec(value);
  if (!mix) return false;
  const [space, ...colors] = commaList(mix[1]);
  if (!/^in\s+[\w-]+(?:\s+(?:shorter|longer|increasing|decreasing)\s+hue)?$/i.test(space)
    || colors.length !== 2) return false;
  const parts = colors.map((color) => {
    const weight = /\s+((?:\d*\.)?\d+)%$/.exec(color);
    return { color: weight ? color.slice(0, weight.index) : color, weight: weight ? Number(weight[1]) : null };
  });
  const clear = parts.find((part) => /^transparent$/i.test(part.color));
  const solid = parts.find((part) => part !== clear);
  const variable = /^var\(\s*(--[\w-]+)\s*(?:,[\s\S]+)?\)$/i.exec(solid.color);
  if (!clear || !variable || !themeToken.test(variable[1])) return false;
  const opaque = solid.weight ?? (clear.weight === null ? 50 : 100 - clear.weight);
  const alphaZero = clear.weight ?? 100 - opaque;
  const total = opaque + alphaZero;
  return opaque >= 0 && opaque <= 100 && alphaZero >= 0 && alphaZero <= 100 && total > 0
    && opaque * 100 <= maxTint * Math.max(100, total);
}

function solidMark({ property, value }) {
  return property === 'background-color' || property === 'background'
    && /^(?:#[\da-f]+|[\w-]+|(?:var|rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\([\s\S]*\))$/i.test(value);
}

function shellSubject(target) {
  let stateful = false;
  let pseudoElement = false;
  const tokens = new RegExp(`${cssAtom.source}|${selectorTokens.source}`, 'gi');
  const selector = target.replace(tokens, (token) => {
    if (/^:root$/i.test(token)) return ':not(:not(html))';
    if (/^::|^:(?:before|after|first-line|first-letter)$/i.test(token)) pseudoElement = true;
    if (!/^[:\[]/.test(token)) return token;
    stateful = true;
    return '';
  });
  return { selector, stateful, pseudoElement };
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
  const html = await new HTMLRewriter()
    .on('html, body', { element(element) {
      const tag = element.tagName.toLowerCase();
      if (tag === 'html') hasHtml = true;
      if (tag === 'body') hasBody = true;
      element.setAttribute(marker, tag);
    } })
    .on('body > :first-child', { element(element) {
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
    .transform(new Response(bytes)).text();

  let rootReset = false;
  function check(rule) {
    const { property, value, target, shell, mark } = rule;
    if (transparent(rule)) return;
    if (shell) add('transparent-shell', target, `${property} must be transparent`);
    else if (!(mark && solidMark(rule)) && !(['background', 'background-color'].includes(property) && tint(value))) {
      add('glass-cards', target, `${property} must be transparent or a T3 tint at most ${maxTint}%`);
    }
  }

  const rules = [];
  for (const { css, inline, conditional, palette, legacy } of sources) {
    if (palette) add('no-palette-switch', palette, 'prefers-color-scheme bypasses the live T3 theme');
    else if (legacy) rules.push({ property: legacy, value: '', ...inline });
    else declarations(cssText(css), (rule) => {
      rules.push(inline ? { ...rule, ...inline } : { ...rule, conditional: conditional || rule.conditional, mark: rule.target === '.mark' });
    }, () => add('no-palette-switch', 'style', 'prefers-color-scheme bypasses the live T3 theme'), !!inline);
  }

  const rewriter = new HTMLRewriter();
  for (const rule of rules) {
    const resetsBackground = rule.property !== 'background-image' && transparent(rule);
    if (rule.tag) {
      if (rule.tag === 'html' && resetsBackground) rootReset = true;
      continue;
    }
    // Match the static subject of a state selector to catch shell paint in any state.
    const { selector, stateful, pseudoElement } = shellSubject(rule.target);
    if (pseudoElement) continue;
    try {
      rewriter.on(selector || '*', { element(element) {
        rule.shell ||= element.hasAttribute(marker);
        if (element.getAttribute(marker) === 'html' && !stateful
          && !rule.conditional && resetsBackground) rootReset = true;
      } });
    } catch {
      rule.unmatched = true;
    }
  }
  rewriter.transform(html);
  for (const rule of rules) {
    if (rule.unmatched && !transparent(rule) && /^[:\w.#*\[]/.test(rule.target)) {
      add('transparent-shell', rule.target, 'unsupported selector cannot establish shell transparency');
    } else {
      check(rule);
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
