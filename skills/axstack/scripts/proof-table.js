import { readFileSync } from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.js';
import { writeTable } from './proof-record.js';

/** Lists every table in the well-formed page that GitHub writes, with the text of each row. */
function read(html) {
  const found = [], open = [], tables = [], cells = [];
  const cell = () => {
    cells.push({ text: '' });
    tables.at(-1)?.rows.at(-1)?.cells.push(cells.at(-1));
  };
  const enter = {
    table: () => {
      tables.push({ rows: [], inside: open.some(tag => tag !== 'markdown-accessiblity-table') });
      found.push(tables.at(-1));
    },
    tr: () => tables.at(-1)?.rows.push({ cells: [], heading: open.at(-1) === 'thead' }),
    td: cell,
    th: () => {
      const row = tables.at(-1)?.rows.at(-1);
      if (row) row.heading = true;
      cell();
    },
  };
  const leave = { table: () => tables.pop(), td: () => cells.pop(), th: () => cells.pop() };
  new HTMLRewriter().on('*', { element: element => {
    const { tagName } = element;
    if (Object.hasOwn(enter, tagName)) enter[tagName]();
    if (!element.canHaveContent) return;
    open.push(tagName);
    element.onEndTag(() => {
      open.pop();
      if (Object.hasOwn(leave, tagName)) leave[tagName]();
    });
  } }).onDocument({ text: ({ text }) => {
    if (cells.length) cells.at(-1).text += text;
  } }).transform(html);
  return found.map(({ inside, rows }) => {
    const words = rows.map(row => ({ ...row, words: row.cells.map(({ text }) => text.replaceAll('&nbsp;', ' ').trim()) }))
      .filter(row => row.words.some(Boolean));
    // A table that marks no heading row was written by hand, so any of its rows could hold the headings.
    const headings = words.filter(row => row.heading);
    return { inside, headings: (headings.length ? headings : words).map(row => JSON.stringify(row.words)) };
  });
}

// GitHub gives every rendering of a formula a new id. Everything else in the table stays the same.
const stable = html => html.replace(/ data-run-id="[\da-f]{32}"/g, '');
const HEADINGS = JSON.stringify(['Requirement', 'Built in', 'Proof', 'Commit', 'Result']);

/**
 * Returns null only when readers see exactly the table written from this record, else the reason.
 * `html` is GitHub's rendering of `body`, and `blockHtml` is its rendering of the proof block alone.
 * GitHub decides what becomes a link, so both sides come from it and must be equal.
 */
export function compareTable(input) {
  const { ticket, record, body, html, blockHtml } = input ?? {};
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

  const proofTables = page => read(page).filter(({ headings }) => headings.includes(HEADINGS));
  const [own] = typeof blockHtml === 'string' ? /<table[\s>][\s\S]*<\/table>/.exec(blockHtml) ?? [] : [];
  if (!own || read(blockHtml).length !== 1 || proofTables(blockHtml)[0]?.inside !== false) return 'GitHub rendering of the proof block is missing or holds something else';
  const proof = proofTables(html);
  if (proof.length > 1) return 'PR body shows a second table with the same headings as the proof table';
  return proof.length === 1 && !proof[0].inside && stable(html).includes(stable(own)) ? null
    : 'GitHub does not show the proof table; keep it outside lists, quotes and details, with blank lines around it';
}

const HELP = `Usage: bun proof-table.js --ticket FILE --record FILE --pr FILE --block FILE
       bun proof-table.js --help

Checks that a PR shows exactly the table that proof-record.js table writes from
this record: the exact block is in the description, and the page GitHub rendered
from it shows that table once, outside every other element. The table must equal
GitHub's rendering of the block alone, because GitHub decides what becomes a link.

A second table with the same five headings is refused. Other tables and HTML are
fine, because nothing can hide the proof table without wrapping it.

--ticket: approved ticket JSON with proof. --record: axstack-proof/1 JSON.
--pr: JSON with body and body_html from one GitHub answer, such as
  gh api repos/OWNER/REPO/pulls/N -H 'Accept: application/vnd.github.full+json'
--block: the HTML GitHub makes from the block alone, in the same repository, such as
  bun proof-record.js table --ticket T --record R > block.md
  gh api markdown -f mode=gfm -f context=OWNER/REPO -F text=@block.md
All files are strict UTF-8 without BOM. Prints "match" or the reason.
Read-only, with no writes or network. Headings that only look the same, images,
diagrams and prose that contradicts the table are left to the reviewers.
Exit 0 match, 1 input error, 2 different.`;

const FLAGS = ['--ticket', '--record', '--pr', '--block'];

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

function readText(file) {
  const content = decodeUtf8(readFileSync(file));
  if (content === null) throw Error(`${file} must be UTF-8 without BOM`);
  return content;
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
    const [ticket, record, pr] = FLAGS.slice(0, 3).map(key => JSON.parse(readText(args[key])));
    const reason = compareTable({ ticket, record, body: pr?.body, html: pr?.body_html, blockHtml: readText(args['--block']) });
    console.log(line(reason ?? 'match'));
    return reason ? 2 : 0;
  } catch (error) {
    console.error(`proof table: ${line(error.message)}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
