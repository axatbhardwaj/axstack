import { readFileSync } from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.js';
import { writeTable } from './proof-record.js';

const CUT = '\0';

/**
 * Cuts the tables that stand outside every other element from the well-formed page that GitHub writes.
 * `rest` is the page without them.
 */
function cut(html) {
  const open = [];
  const page = new HTMLRewriter().on('*', { element: element => {
    const { tagName } = element;
    if (tagName === 'table' && open.every(tag => tag === 'markdown-accessiblity-table')) element.before(CUT).after(CUT);
    // GitHub gives every rendering of a formula a new id. Everything else in the table stays the same.
    if (tagName === 'math-renderer') element.removeAttribute('data-run-id');
    if (!element.canHaveContent) return;
    open.push(tagName);
    element.onEndTag(() => void open.pop());
  } }).transform(html.replaceAll(CUT, ''));
  const parts = String(page).split(CUT);
  const rest = parts.filter((_, i) => i % 2 === 0).join('').replace(/<\/?markdown-accessiblity-table>/g, '').trim();
  return { tables: parts.filter((_, i) => i % 2), rest };
}

/**
 * Returns null only when the PR shows exactly the table written from this record, else the reason.
 * Other tables that contradict it are for the reviewers.
 * `html` is GitHub's rendering of `body`. `blockHtml` is its rendering of `writeTable({ ticket, record })`
 * alone, in the same repository. Render that text and never a copy from the PR, which may be edited.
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
  // The block also holds the record's fingerprint, which GitHub leaves out of the page.
  if (!body.replace(/\r\n?/g, '\n').includes(table)) return 'PR table differs from the proof record';

  const { tables: [own, ...others], rest } = cut(typeof blockHtml === 'string' ? blockHtml : '');
  if (!own || others.length || rest) return 'GitHub rendering of the proof block is missing or holds something else';
  return cut(html).tables.includes(own) ? null
    : 'GitHub does not show the proof table; keep it outside lists, quotes and details, with blank lines around it';
}

const HELP = `Usage: bun proof-table.js --ticket FILE --record FILE --pr FILE --block FILE
       bun proof-table.js --help

Checks that a PR shows exactly the table that proof-record.js table writes from
this record: the exact block is in the description, and the page GitHub rendered
from it shows that table outside every other element. The table must equal
GitHub's rendering of the block alone, because GitHub decides what becomes a link.

Other tables and HTML are fine, because nothing can hide the proof table without
wrapping it.

--ticket: approved ticket JSON with proof. --record: axstack-proof/1 JSON.
--pr: JSON with body and body_html from one GitHub answer, such as
  gh api repos/OWNER/REPO/pulls/N -H 'Accept: application/vnd.github.full+json'
--block: the HTML GitHub makes from the block alone, in the same repository, such as
  bun proof-record.js table --ticket T --record R > block.md
  gh api markdown -f mode=gfm -f context=OWNER/REPO -F text=@block.md
All files are strict UTF-8 without BOM. Prints "match" or the reason.
Read-only, with no writes or network. Other tables, images and prose that
contradict the proof table are left to the reviewers.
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
