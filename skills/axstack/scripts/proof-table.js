import { readFileSync } from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.js';
import { writeTable } from './proof-record.js';

// What GitHub writes for Markdown, plus br, details, summary and img. Anything else came from an author's own HTML.
const ALLOWED = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'a', 'strong', 'em', 'del', 'code', 'pre', 'tt', 'hr', 'blockquote', 'ul', 'ol', 'li',
  'input', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'markdown-accessiblity-table', 'div', 'span', 'section', 'sup', 'svg', 'path', 'circle',
  'g-emoji', 'math-renderer', 'video', 'br', 'details', 'summary', 'img']);
const HEADINGS = ['requirement', 'builtin', 'proof', 'commit', 'result'];
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decode = html => html.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos|nbsp));/gi, (_, hex, decimal, name) =>
  name ? ENTITIES[name.toLowerCase()] : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal)));

// Letters and digits only, so that spacing, blank characters, punctuation and case cannot disguise a heading.
const letters = text => decode(text).normalize('NFKC').replace(/[^\p{L}\p{N}]|\p{Default_Ignorable_Code_Point}/gu, '').toLowerCase();

// GitHub shortens its own links and commits and draws emoji codes, so both sides are written the same way.
const same = text => decode(text)
  .replace(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)/g, '$1#$2')
  .replace(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/commit\//g, '$1@')
  .replace(/#(?:issuecomment-|discussion_r)\d+/g, '(comment)')
  .replace(/\b([\da-f]{7})[\da-f]{33}\b/g, '$1')
  .replace(/[\w.-]+\/[\w.-]+(?:(?=#\d)|@(?=[\da-f]{7}\b))/g, '')
  .replace(/:[a-z\d_+-]+:|\s|\u200d|\ufe0f|\p{Extended_Pictographic}|\p{Emoji_Modifier}/gu, '');

/** Reads the tables, formulas and first unlisted element from well-formed HTML. */
function read(html) {
  const found = { refused: null, formulas: '', tables: [] };
  const open = [], tables = [], cells = [];
  const enter = {
    table: () => {
      tables.push({ rows: [], inside: open.some(tag => tag !== 'markdown-accessiblity-table') });
      found.tables.push(tables.at(-1));
    },
    tr: () => tables.at(-1)?.rows.push([]),
    td: () => {
      cells.push({ text: '', labels: '', links: [] });
      tables.at(-1)?.rows.at(-1)?.push(cells.at(-1));
    },
  };
  enter.th = enter.td;
  const leave = { table: () => tables.pop(), td: () => cells.pop(), th: () => cells.pop() };
  new HTMLRewriter().on('*', { element: element => {
    const { tagName } = element;
    if (!ALLOWED.has(tagName)) found.refused ??= tagName;
    if (Object.hasOwn(enter, tagName)) enter[tagName]();
    for (const cell of cells) {
      if (tagName === 'img') cell.labels += element.getAttribute('alt') ?? '';
      if (tagName === 'a') cell.links.push(decode(element.getAttribute('href') ?? ''));
    }
    if (!element.canHaveContent) return;
    open.push(tagName);
    element.onEndTag(() => {
      open.pop();
      if (Object.hasOwn(leave, tagName)) leave[tagName]();
    });
  } }).onDocument({ text: ({ text }) => {
    if (open.includes('math-renderer')) found.formulas += text;
    for (const cell of cells) {
      cell.text += text;
      cell.labels += text;
    }
  } }).transform(html);
  return found;
}

// Another order, more columns, extra words or an image in a heading make a copy no less convincing.
const looksLikeProof = ({ rows }) => rows.some(row => row.length >= HEADINGS.length
  && HEADINGS.every(name => row.some(cell => [cell.text, cell.labels].some(text => letters(text).includes(name)))));

// GitHub may add links of its own, such as for a mention, but every recorded link must be there in order.
function sameCell(shown, written) {
  let next = 0;
  for (const link of shown.links) if (link === written.links[next]) next++;
  return same(shown.text) === same(written.text) && next === written.links.length;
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

  const { refused, formulas, tables } = read(html);
  if (refused) return `PR body uses HTML that is not allowed beside the proof table: ${refused}`;
  if (/\\[a-z]/i.test(formulas)) return 'PR body uses a formula with TeX commands, which could draw a table';
  const copies = tables.filter(looksLikeProof);
  if (copies.length > 1) return 'PR body shows a second proof table';
  const [written] = read(Bun.markdown.html(table)).tables;
  return copies.length === 1 && !copies[0].inside && sameRows(copies[0].rows, written.rows) ? null
    : 'GitHub does not show the proof table; keep it outside lists, quotes and details, with blank lines around it';
}

const HELP = `Usage: bun proof-table.js --ticket FILE --record FILE --pr FILE
       bun proof-table.js --help

Checks that a PR shows exactly the table that proof-record.js table writes from
this record: the exact block is in the description, and the page GitHub rendered
from it shows that table once, outside every other element.

A second table with the five proof headings is refused. So are formulas with TeX
commands and any HTML other than br, details, summary and img, apart from what
GitHub itself writes for Markdown.

--ticket: approved ticket JSON with proof. --record: axstack-proof/1 JSON.
--pr: JSON with body and body_html from one GitHub answer, such as
  gh api repos/OWNER/REPO/pulls/N -H 'Accept: application/vnd.github.full+json'
All files are strict UTF-8 without BOM. Prints "match" or the reason.
Read-only, with no writes or network. Images, diagrams, lookalike letters and
prose that contradicts the table are left to the reviewers.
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

export function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log(HELP);
    return 0;
  }
  try {
    const args = options(argv);
    const [ticket, record, pr] = FLAGS.map(key => readJson(args[key]));
    const reason = compareTable({ ticket, record, body: pr?.body, html: pr?.body_html });
    console.log(reason ?? 'match');
    return reason ? 2 : 0;
  } catch (error) {
    console.error(`proof table: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
