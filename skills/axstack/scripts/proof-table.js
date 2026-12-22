import { readFileSync } from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.js';
import { writeTable } from './proof-record.js';

// The only HTML an author may write beside the block. Everything else is refused, because a browser and this
// script could disagree about what it hides.
const RAW = new Set(['br', 'details', 'summary', 'img']);
const ATTRIBUTES = { img: ['src', 'alt', 'title', 'width', 'height'], details: ['open'] };
const HEADINGS = ['requirement', 'builtin', 'proof', 'commit', 'result'];
// Letters and digits only, so that spacing, blank characters, punctuation and case cannot disguise a heading.
const letters = content => content.normalize('NFKC')
  .replace(/[^\p{L}\p{N}]|\p{Default_Ignorable_Code_Point}/gu, '').toLowerCase();

// Bun can move one table's column alignment to another, so alignment is left out.
const page = markdown => Bun.markdown.html(markdown).replace(/(<t[hd]) align="\w+"/g, '$1');

/** Names of the tags and declarations that Markdown passes on as raw HTML, also inside comments. */
function rawTags(markdown) {
  // The parser hands over each raw inline tag as its own text, and the text of a raw block again as html. Any other
  // "<" is plain text, so it is hidden unless it turns out to sit in a raw block. Code only looks like HTML.
  const raw = Bun.markdown.render(markdown, {
    text: part => /^<[a-z/!?]/i.test(part) ? part : part.replaceAll('<', '\0'),
    html: block => block.replaceAll('\0', '<'),
    codespan: () => '', code: () => '',
  });
  return [...raw.matchAll(/<\/?([a-z][^\s/>]*|[!?](?!--))/gi)].map(([, name]) => name.toLowerCase());
}

// A raw image label can still hold character references. Only those go through Markdown, one at a time.
const decoded = label => label.replace(/&(#\d+|#x[\da-f]+|\w+);?/gi,
  (_, name) => Bun.markdown.html(`&${name};`).replace(/<[^>]*>|&\w+;/g, ''));

/** Reads rendered HTML that holds only Markdown's own tags and the allowed ones. */
function read(html) {
  const found = { attribute: null, open: 0, rows: [] };
  const add = text => {
    const row = found.rows.at(-1);
    if (row?.length) row[row.length - 1] += text;
  };
  new HTMLRewriter()
    .on('*', { element: element => {
      const { tagName, attributes, canHaveContent } = element;
      const allowed = Object.hasOwn(ATTRIBUTES, tagName) ? ATTRIBUTES[tagName] : null;
      const extra = allowed && [...attributes].find(([name]) => !allowed.includes(name));
      if (extra) found.attribute ??= `${tagName} ${extra[0]}`;
      if (!canHaveContent) return;
      found.open++;
      element.onEndTag(({ name }) => {
        if (name === tagName) found.open--;
      });
    } })
    .on('tr', { element: () => void found.rows.push([]) })
    .on('th, td', { element: () => void found.rows.at(-1)?.push(''), text: ({ text }) => add(text) })
    .on('th img, td img', { element: image => add(decoded(image.getAttribute('alt') ?? '')) })
    .transform(html);
  return found;
}

// Another order or more columns make a copy no less convincing.
const isProofHeading = row => HEADINGS.every(name => row.some(cell => letters(cell) === name));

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

  const html = page(source), own = page(table);
  const refused = rawTags(source).find(name => !RAW.has(name));
  if (refused) return `PR body uses HTML that is not allowed beside the proof table: ${refused}`;
  const at = html.indexOf(own);
  if (at < 0) return 'PR body hides or changes the proof table; leave blank lines around it and keep it out of code';
  const [start, end] = [html.slice(0, at), html.slice(at + own.length)];
  const around = [start, end].map(read);
  const attribute = around.map(part => part.attribute).find(Boolean);
  if (attribute) return `PR body uses HTML that is not allowed beside the proof table: ${attribute}`;
  if (around.some(part => part.rows.some(isProofHeading))) return 'PR body shows a second proof table';
  // Every element before the block must be closed by its own end tag, because a browser keeps the others open and
  // would put the table inside them. An unfinished tag would swallow rows.
  const rows = part => read(part).rows.length;
  const outside = around[0].open === 0 && rows(start + own) === rows(start) + rows(own);
  return outside ? null : 'PR body hides or changes the proof table; close every element before it with its own end tag';
}

const HELP = `Usage: bun proof-table.js --ticket FILE --record FILE --body FILE
       bun proof-table.js --help

Checks that a PR body shows exactly the table that proof-record.js table writes
from this record, once, outside every other element. Paste that output with a
blank line before and after it.

The rest of the body may use Markdown, comments and only this HTML: br, details,
summary and img with src, alt, title, width and height. Any other HTML outside
code is refused, also inside a comment, and so is a second table with the five
proof headings in any order. Close every element that opens before the block with its own end tag.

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
