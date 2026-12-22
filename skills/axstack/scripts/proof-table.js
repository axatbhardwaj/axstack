import { readFileSync } from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.js';
import { writeTable } from './proof-record.js';

// Every element that may surround the block: what Markdown itself writes, plus the last three lines.
// Anything else is refused, because a browser and this script could disagree about what it hides.
const ALLOWED = {
  ...Object.fromEntries(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'blockquote', 'pre', 'hr', 'br', 'strong', 'em', 'del',
    'table', 'thead', 'tbody', 'tr'].map(tag => [tag, []])),
  ol: ['start'], li: ['class'], code: ['class'], th: ['align'], td: ['align'], a: ['href', 'title'],
  input: ['type', 'class', 'disabled', 'checked'],
  img: ['src', 'alt', 'title', 'width', 'height'], details: ['open'], summary: [],
};
const HEADINGS = 'requirement|builtin|proof|commit|result';
// Letters and digits only, so that spacing, blank characters, punctuation and case cannot disguise a heading.
const letters = content => content.normalize('NFKC')
  .replace(/[^\p{L}\p{N}]|\p{Default_Ignorable_Code_Point}/gu, '').toLowerCase();

// Bun drops a table's column alignment when another table follows, so alignment is left out.
const page = markdown => Bun.markdown.html(markdown).replace(/(<t[hd]) align="\w+"/g, '$1');

/** Reads HTML the way a browser does. The first refused element is always seen, because nothing allowed can hide it. */
function read(html) {
  const found = { refused: null, tables: 0, nested: 0, headings: false };
  let cells = [];
  new HTMLRewriter()
    .on('*', { element: ({ tagName, attributes }) => {
      const allowed = Object.hasOwn(ALLOWED, tagName) && [...attributes].every(([name]) => ALLOWED[tagName].includes(name));
      if (!allowed) found.refused ??= tagName;
    } })
    .on('table', { element: () => void found.tables++ })
    .on('* table', { element: () => void found.nested++ })
    .on('tr', { element: row => {
      cells = [];
      const own = cells;
      row.onEndTag(() => {
        found.headings ||= own.map(letters).filter(Boolean).join('|') === HEADINGS;
      });
    } })
    .on('th, td', {
      element: () => void cells.push(''),
      text: ({ text }) => {
        cells[cells.length - 1] += text;
      },
    })
    .on('th img, td img', { element: image => {
      cells[cells.length - 1] += image.getAttribute('alt') ?? '';
    } })
    .transform(html);
  return found;
}

/** Returns null only when readers of the PR body see exactly the table written from this record, else the reason. */
export function compareTable(input) {
  const { ticket, record, body } = input ?? {};
  if (typeof body !== 'string') return 'PR body is missing';
  let table;
  try {
    table = writeTable({ ticket, record });
  } catch (error) {
    return `no table can be written: ${error.message}`;
  }
  const parts = body.replace(/\r\n?/g, '\n').split(table);
  if (parts.length === 1) return 'PR table differs from the proof record';
  if (parts.length > 2 || parts.some(part => /axstack-proof\b/i.test(part))) return 'PR body must hold exactly one proof block';
  const [before, after] = parts;
  const [start, own, end] = [before, table, after].map(page);
  const around = [start, end].map(read);
  const refused = around.map(part => part.refused).find(Boolean);
  if (refused) return `PR body uses HTML that is not allowed beside the proof table: ${refused}`;
  if (around.some(part => part.headings)) return 'PR body shows a second proof table';
  // The block must render the same alone and in place, and a browser must build it outside every other element.
  const seen = read(start + own);
  const intact = page(before + table + after) === start + own + end
    && seen.tables === around[0].tables + 1 && seen.nested === around[0].nested;
  return intact ? null : 'PR body hides or changes the proof table; keep it outside lists, quotes and details, with blank lines around it';
}

const HELP = `Usage: bun proof-table.js --ticket FILE --record FILE --body FILE
       bun proof-table.js --help

Checks that a PR body shows exactly the table that proof-record.js table writes
from this record, once, outside every other element. Paste that output with a
blank line before and after it.

The rest of the body may use Markdown, comments and only this HTML: br, details,
summary and img with src, alt, title, width and height. Any other HTML outside
code is refused, and so is a second table with the five proof headings.

--ticket: approved ticket JSON with proof. --record: axstack-proof/1 JSON.
--body: PR body text. All files are strict UTF-8 without BOM.
Prints "match" or the reason. Read-only, with no writes or network. Rendering is
Bun's Markdown, which can differ from GitHub in rare cases. Images, lookalike
letters and prose that contradicts the table are left to the reviewers.
Exit 0 match, 1 input error, 2 different.`;

function options(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const [key, value] = argv.slice(i);
    if (!['--ticket', '--record', '--body'].includes(key)) throw Error(`unexpected argument: ${key}`);
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (!value || value.startsWith('-')) throw Error(`missing value for ${key}`);
    args[key] = value;
  }
  for (const key of ['--ticket', '--record', '--body']) if (!args[key]) throw Error(`missing ${key}`);
  return args;
}

function readText(file) {
  const content = decodeUtf8(readFileSync(file));
  if (content === null) throw Error(`${file} must be UTF-8 without BOM`);
  return content;
}

export function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log(HELP);
    return 0;
  }
  try {
    const args = options(argv);
    const [ticket, record] = ['--ticket', '--record'].map(key => JSON.parse(readText(args[key])));
    const reason = compareTable({ ticket, record, body: readText(args['--body']) });
    console.log(reason ?? 'match');
    return reason ? 2 : 0;
  } catch (error) {
    console.error(`proof table: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
