import { readFileSync } from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.js';
import { writeTable } from './proof-record.js';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decode = html => html.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos|nbsp));/gi, (_, hex, decimal, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = hex ? parseInt(hex, 16) : Number(decimal);
  return code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
});

// What GitHub writes inside a Markdown table. Others, such as dir, came from an author and can change how a cell reads.
const TABLE_ATTRIBUTES = { table: /^role$/, code: /^class$/, 'math-renderer': /^(?:class|style|data-run-id)$/, a: /^(?:href|rel|class|data-[\w-]+)$/ };
const written = ({ tagName, attributes }) => [...attributes].every(([name]) => TABLE_ATTRIBUTES[tagName]?.test(name) ?? false);

/** Reads the tables from the well-formed page that GitHub writes. */
function read(html) {
  const all = [];
  const open = [], tables = [], cells = [];
  let table, link;
  const enter = {
    table: () => {
      table = { rows: [], altered: false, inside: open.some(tag => tag !== 'markdown-accessiblity-table') };
      tables.push(table);
      all.push(table);
    },
    tr: () => table?.rows.push([]),
    td: () => {
      cells.push({ parts: [], tags: new Set() });
      table?.rows.at(-1)?.push(cells.at(-1));
    },
    a: element => {
      link = { text: '', href: decode(element.getAttribute('href') ?? ''), kind: element.getAttribute('class') ?? '' };
      cells.at(-1)?.parts.push(link);
    },
    br: () => cells.at(-1)?.parts.push({ text: '\n' }),
  };
  enter.th = enter.td;
  const leaveCell = () => void cells.pop();
  const leaveTable = () => {
    tables.pop();
    table = tables.at(-1);
  };
  const leave = { table: leaveTable, td: leaveCell, th: leaveCell, a: () => { link = undefined; } };
  new HTMLRewriter().on('*', { element: element => {
    const { tagName } = element;
    for (const cell of cells) cell.tags.add(tagName);
    if (Object.hasOwn(enter, tagName)) enter[tagName](element);
    if (table && !written(element)) table.altered = true;
    if (!element.canHaveContent) return;
    open.push(tagName);
    element.onEndTag(() => {
      open.pop();
      if (Object.hasOwn(leave, tagName)) leave[tagName]();
    });
  } }).onDocument({ text: ({ text }) => {
    // Text can arrive in pieces, so it is joined first and decoded later.
    const parts = cells.at(-1)?.parts;
    if (link) link.text += text;
    else if (parts?.at(-1)?.plain) parts.at(-1).text += text;
    else parts?.push({ text, plain: true });
  } }).transform(html);
  return all;
}

// The same words in the same order, apart from space around them. Headings that only look the same are for reviewers.
const headings = row => JSON.stringify(row.map(cell => cell.parts.map(part => decode(part.text)).join('').trim()));

const mark = (text, href) => `\u0001${text}\u0002${href}\u0003`;
const fold = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

/** Lists what an author may have written where GitHub shows this link, given the written text that is still unmatched. */
function origins({ text: raw, href, kind }, rest) {
  const text = decode(raw), options = [mark(text, href)];
  const bare = /^https?:/i.test(text) ? href === text : text.startsWith('www.') ? href === `http://${text}` : text.includes('@') && href === `mailto:${text}`;
  if (bare) options.push(text);
  // Only GitHub can set these classes. It shortens the text, and the address keeps the full target.
  const [, repo, type, id] = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(pull|issues|commit)\/([\da-f]+)/.exec(href) ?? [];
  if (/\b(?:user|team)-mention\b/.test(kind) && fold(rest.slice(0, text.length)) === fold(text)) options.push(rest.slice(0, text.length));
  if (/\bissue-link\b/.test(kind) && repo) {
    const targets = [href, href.replace('/pull/', '/issues/'), href.replace('/issues/', '/pull/')];
    options.push(text, `${repo}#${id}`, ...targets, ...targets.map(target => mark(target, target)));
  }
  if (/\bcommit-link\b/.test(kind) && type === 'commit') {
    options.push(href, mark(href, href));
    const [written, prefix = '', sha] = /^([\w.-]+\/[\w.-]+@)?([\da-f]{7,40})(?![\da-f])/.exec(rest) ?? [];
    if (written && id.startsWith(sha) && ['', `${repo}@`].includes(prefix)) options.push(written);
  }
  // The longest first, because one spelling can be the start of another.
  return options.sort((a, b) => b.length - a.length);
}

/** True when a cell shows exactly what was written, apart from the links and formulas that GitHub makes of it. */
function sameCell(shown, written) {
  if ([...shown.tags].some(tag => !['code', 'br', 'a', 'tt', 'math-renderer'].includes(tag))) return false;
  let rest = written.parts.map(({ text, href }) => href === undefined ? decode(text) : mark(decode(text), href)).join('');
  for (const part of shown.parts) {
    const options = part.href === undefined ? [decode(part.text)] : origins(part, rest);
    const match = options.find(option => rest.startsWith(option));
    // GitHub can end a cell with a line break that is not shown.
    if (match === undefined) return part.plain === true && part === shown.parts.at(-1) && options[0] === `${rest}\n`;
    rest = rest.slice(match.length);
  }
  return rest === '';
}
const sameRows = (shown, written) => shown.length === written.length && written.every((row, i) =>
  row.length === shown[i].length && row.every((cell, j) => sameCell(shown[i][j], cell)));

/**
 * Returns null only when readers see exactly the table written from this record, else the reason.
 * `html` is GitHub's own rendering of `body`, so that no second Markdown reader has to agree with GitHub.
 */
export function compareTable(input) {
  const { ticket, record, body, html } = input ?? {};
  if (typeof body !== 'string') return 'PR body is missing';
  if (typeof html !== 'string' || !html.trim()) return 'GitHub rendering of the PR body is missing';
  let table;
  try {
    table = writeTable({ ticket, record });
  } catch (error) {
    return `no table can be written: ${error.message}`;
  }
  const source = body.replace(/\r\n?/g, '\n');
  if (!source.includes(table)) return 'PR table differs from the proof record';
  if (source.match(/<!--\s*\/?\s*axstack-proof(?![\w./-])/gi).length !== 2) return 'PR body must hold exactly one proof block';

  const [own] = read(Bun.markdown.html(table));
  const proof = read(html).filter(({ rows }) => rows.some(row => headings(row) === headings(own.rows[0])));
  if (proof.length > 1) return 'PR body shows a second table with the same headings as the proof table';
  return proof.length === 1 && !proof[0].inside && !proof[0].altered && sameRows(proof[0].rows, own.rows) ? null
    : 'GitHub does not show the proof table; keep it outside lists, quotes and details, with blank lines around it';
}

const HELP = `Usage: bun proof-table.js --ticket FILE --record FILE --pr FILE
       bun proof-table.js --help

Checks that a PR shows exactly the table that proof-record.js table writes from
this record: the exact block is in the description, and the page GitHub rendered
from it shows that table once, outside every other element.
Write emoji in a record as characters, because GitHub replaces :codes:.

A second table with the same five headings is refused. Other tables and HTML are
fine, because nothing can hide the proof table without wrapping it.

--ticket: approved ticket JSON with proof. --record: axstack-proof/1 JSON.
--pr: JSON with body and body_html from one GitHub answer, such as
  gh api repos/OWNER/REPO/pulls/N -H 'Accept: application/vnd.github.full+json'
All files are strict UTF-8 without BOM. Prints "match" or the reason.
Read-only, with no writes or network. Headings that only look the same, images,
diagrams and prose that contradicts the table are left to the reviewers.
Exit 0 match, 1 input error, 2 different.`;

const FLAGS = ['--ticket', '--record', '--pr'];

function options(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const [key, value] = argv.slice(i);
    if (!FLAGS.includes(key)) throw Error(`unexpected argument: ${key}`);
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (!value || value.startsWith('-')) throw Error(`missing value for ${key}`);
    args[key] = value;
  }
  for (const key of FLAGS) if (!args[key]) throw Error(`missing ${key}`);
  return args;
}

function readJson(file) {
  const content = decodeUtf8(readFileSync(file));
  if (content === null) throw Error(`${file} must be UTF-8 without BOM`);
  return JSON.parse(content);
}

// Reasons can quote text from the files, so they are printed as one line without control characters.
const line = text => text.replace(/[\s\p{C}]+/gu, ' ').trim();

export function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log(HELP);
    return 0;
  }
  try {
    const args = options(argv);
    const [ticket, record, pr] = FLAGS.map(key => readJson(args[key]));
    const reason = compareTable({ ticket, record, body: pr?.body, html: pr?.body_html });
    console.log(line(reason ?? 'match'));
    return reason ? 2 : 0;
  } catch (error) {
    console.error(`proof table: ${line(error.message)}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
