import { readFileSync } from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.js';
import { writeTable } from './proof-record.js';

// The only HTML an author may write, and only below the block. Everything else is refused, because a browser and
// this script could disagree about what it hides.
const RAW = { br: [], details: ['open'], summary: [], img: ['src', 'alt', 'title', 'width', 'height'] };
const HEADINGS = ['requirement', 'builtin', 'proof', 'commit', 'result'];
// Letters and digits only, so that spacing, blank characters, punctuation and case cannot disguise a heading.
const letters = content => content.normalize('NFKC')
  .replace(/[^\p{L}\p{N}]|\p{Default_Ignorable_Code_Point}/gu, '').toLowerCase();

// Bun can move one table's column alignment to another, so alignment is left out.
const page = markdown => Bun.markdown.html(markdown).replace(/(<t[hd]) align="\w+"/g, '$1');

/** Returns the first raw HTML in the text that is not allowed, also inside comments. */
function refusedHtml(markdown) {
  // The parser hands over each raw inline tag as its own text, and the text of a raw block again as html. Any other
  // "<" is plain text, so it is hidden unless it turns out to sit in a raw block. Code only looks like HTML.
  const raw = Bun.markdown.render(markdown, {
    text: part => /^<[a-z/!?][\s\S]*>$/i.test(part) ? part : part.replaceAll('<', '\0'),
    html: block => block.replaceAll('\0', '<'),
    codespan: () => '', code: () => '',
  });
  const names = [...raw.matchAll(/<\/?([a-z][^\s/>]*|[!?](?!--))/gi)].map(([, name]) => name.toLowerCase());
  return names.find(name => !Object.hasOwn(RAW, name))
    ?? (/<[a-z/]/i.test(raw.replace(/<\/?[a-z][^<>]*>/gi, '')) ? 'an unfinished tag' : undefined);
}

/** True when the text has HTML other than complete comments and line breaks, finished or not. */
function hasHtml(markdown) {
  const shown = Bun.markdown.render(markdown, { text: part => part === '<' ? '' : part, codespan: () => '', code: () => '' });
  return /<[a-z/!?]/i.test(shown.replace(/<!--(?!-?>)(?:(?!--)[^<>])*-->|<br ?\/?>/gi, ' '));
}

/** True when the text may hold a formula with a TeX command, which GitHub can draw as any heading or a whole table. */
function hasFormula(markdown) {
  if (/(?:`{3,}|~{3,})[ \t]*math\b/i.test(markdown)) return true;
  const block = part => `${part}\n\n`;
  // A dollar sign inside code starts no formula, but one right before code does.
  const shown = Bun.markdown.render(markdown, {
    paragraph: block, heading: block, listItem: block, th: block, td: block, html: block, code: () => '',
    codespan: part => `\`${part.replaceAll('$', '')}\``,
  });
  return /\$(?:[^$\n]|\n(?!\n))*\\[a-z](?:[^$\n]|\n(?!\n))*\$/i.test(shown);
}

// A raw image label can still hold character references. Only those go through Markdown, one at a time, without
// leading zeros, because Markdown limits their length and browsers do not.
const decoded = label => label.replace(/&(?:#x0*([\da-f]+)|#0*(\d+)|(\w+));?/gi, (_, hex, decimal, name) =>
  Bun.markdown.html(`&${name ?? (hex ? `#x${hex}` : `#${decimal}`)};`).replace(/<[^>]*>|&\w+;/g, ''));

/** Reads the table rows and the first attribute that is not allowed from rendered HTML. */
function read(html) {
  const found = { attribute: null, rows: [] };
  const add = (text, label = '') => {
    const cell = found.rows.at(-1)?.at(-1);
    if (cell) Object.assign(cell, { text: cell.text + text, labelled: cell.labelled + text + label });
  };
  new HTMLRewriter()
    .on(Object.keys(RAW).join(), { element: ({ tagName, attributes }) => {
      const extra = [...attributes].find(([name]) => !RAW[tagName].includes(name));
      if (extra) found.attribute ??= `${tagName} ${extra[0]}`;
    } })
    .on('tr', { element: () => void found.rows.push([]) })
    .on('th, td', { element: () => void found.rows.at(-1)?.push({ text: '', labelled: '' }), text: ({ text }) => add(text) })
    .on('th img, td img', { element: image => add('', decoded(image.getAttribute('alt') ?? '')) })
    .transform(html);
  return found;
}

// A small image can split a heading that readers still see whole, so each cell is read with and without image labels.
const readings = ({ text, labelled }) => [text, labelled].map(letters);

// Another order, more columns or extra words make a copy no less convincing.
const isProofHeading = row => row.length >= HEADINGS.length
  && HEADINGS.every(name => row.some(cell => readings(cell).some(reading => reading.includes(name))));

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
  const source = body.replace(/\r\n?/g, '\n');
  if (!source.includes(table)) return 'PR table differs from the proof record';
  if (source.match(/<!--\s*\/?\s*axstack-proof(?![\w./-])/gi).length !== 2) return 'PR body must hold exactly one proof block';

  if (/\[\^[^\]\n]+\]:/.test(source)) return 'PR body must not define footnotes, because only GitHub reads them';
  if (hasFormula(source)) return 'PR body must not use formulas with TeX commands, because GitHub can draw a table with them';
  const refused = refusedHtml(source);
  if (refused) return `PR body uses HTML that is not allowed beside the proof table: ${refused}`;
  // With no HTML above the block, only Markdown could wrap it, and Markdown would change how it renders.
  if (hasHtml(source.slice(0, source.indexOf(table)))) return 'PR body has HTML above the proof table; move it below the table';
  const [start, end] = page(source).split(page(table));
  if (end === undefined) return 'PR body hides or changes the proof table; leave blank lines around it and keep it out of code';
  const { attribute, rows } = read(`${start}${end}`);
  if (attribute) return `PR body uses HTML that is not allowed beside the proof table: ${attribute}`;
  return rows.some(isProofHeading) ? 'PR body shows a second proof table' : null;
}

const HELP = `Usage: bun proof-table.js --ticket FILE --record FILE --body FILE
       bun proof-table.js --help

Checks that a PR body shows exactly the table that proof-record.js table writes
from this record, once, outside every other element. Paste that output with a
blank line before and after it.

Above the block the body may use Markdown, complete comments and br. Below it
may also use details, summary and img with src, alt, title, width and height.
Any other HTML outside code is refused, also inside a comment. So are footnote
definitions, formulas with TeX commands and a second table with the five proof
headings in any order.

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
