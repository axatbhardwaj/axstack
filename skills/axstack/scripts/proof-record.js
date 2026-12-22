import { readFileSync } from 'node:fs';
import { gitArgv, gitEnv } from './git-argv.js';
import { decodeUtf8 } from './lib/strict-input.js';
import { ticketDigest } from './scope-audit.js';

// Roles each kind of change must show. Infrastructure needs one of its two.
export const PROOF_ROLES = Object.freeze({
  ui: ['screenshot'],
  'ui-motion': ['screenshot', 'video'],
  web3: ['verification'],
  endpoint: ['request-response', 'failure-response'],
  'bug-fix': ['before', 'after'],
  background: ['trigger', 'saved-result'],
  migration: ['migration-run', 'new-structure'],
  provider: ['provider-response'],
  infra: ['run', 'dry-run'],
  'no-visible-change': ['checks'],
});
Object.values(PROOF_ROLES).forEach(Object.freeze);
const ROLES = new Set(Object.values(PROOF_ROLES).flat());

const matches = pattern => value => typeof value === 'string' && pattern.test(value);
const text = value => matches(/[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u)(value) && value.isWellFormed();
const revision = matches(/^[a-f\d]{40}$/);
const digest = matches(/^[a-f\d]{64}$/);
// No userinfo, brackets, quotes or spaces, so that a link cannot leave its table cell.
const linkText = matches(/^https:\/\/[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#][\w.@:+~#%?&=/,;-]*)?$/);
const link = value => linkText(value) && URL.canParse(value);
const repoPath = value => text(value) && !/[\\\0]/.test(value)
  && value.split('/').every(part => part && part !== '.' && part !== '..');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value, valid) => Array.isArray(value) && value.length > 0 && value.every(valid);
const unique = values => new Set(values).size === values.length;
const oneOf = (...values) => value => values.includes(value);
const optional = valid => value => value === undefined || valid(value);

function shape(value, at, fields) {
  if (!object(value)) return [`${at} must be an object`];
  return [
    ...Object.keys(value).filter(key => !Object.hasOwn(fields, key)).map(key => `${at} has unknown key ${key}`),
    ...Object.keys(fields).filter(key => !fields[key](value[key])).map(key => `${at}.${key} is missing or invalid`),
  ];
}

function itemErrors(item, at, afterMerge) {
  const errors = shape(item, at, {
    role: role => ROLES.has(role), summary: text, url: optional(link), sha256: optional(digest), private: optional(oneOf(true)),
  });
  if (errors.length) return errors;
  const { role, url, sha256 } = item;
  const attached = ['screenshot', 'video'].includes(role);
  if (attached && !sha256) errors.push(`${at} needs sha256`);
  if ((url && item.private) || ((attached || sha256) && !url && !item.private)) errors.push(`${at} needs either url or private`);
  if (role === 'run' && !url) errors.push(`${at} needs the url of the run`);
  if (role === 'dry-run' && !afterMerge) errors.push(`${at} needs afterMerge`);
  return errors;
}

function entryErrors(entry, at, head) {
  const errors = shape(entry, at, {
    requirement: text, builtIn: paths => list(paths, repoPath) && unique(paths), commit: commit => commit === head,
    result: text, proof: Array.isArray, web3: optional(object), provider: optional(oneOf('sandbox', 'recorded')),
    afterMerge: optional(text), exception: optional(digest),
  });
  if (errors.length) return errors;
  if (entry.web3) {
    const live = entry.web3.mode === 'live';
    errors.push(...shape(entry.web3, `${at}.web3`, {
      network: text, expected: text, actual: text, mode: oneOf('live', 'forked', 'simulated'),
      transaction: live ? link : value => value === undefined,
    }));
  }
  return [...errors, ...entry.proof.flatMap((item, i) => itemErrors(item, `${at}.proof[${i}]`, entry.afterMerge))];
}

function recordErrors(record) {
  const errors = shape(record, 'record', {
    format: oneOf('axstack-proof/1'), base: revision, head: revision, ticketDigest: digest, requirements: Array.isArray,
  });
  return errors.length ? errors
    : record.requirements.flatMap((entry, i) => entryErrors(entry, `requirements[${i}]`, record.head));
}

// Ticket entries in requirement order. The ticket check owns the full rules.
function plan(ticket) {
  const { requirementIds: ids, proof } = ticket ?? {};
  if (!list(ids, text) || !unique(ids) || !list(proof, object) || proof.length !== ids.length) return null;
  const entries = ids.map(id => proof.find(entry => entry.requirement === id));
  return entries.every(entry => entry && text(entry.name) && optional(text)(entry.laterPr)
    && list(entry.kinds, kind => typeof kind === 'string' && Object.hasOwn(PROOF_ROLES, kind))) ? entries : null;
}

// Record problems that do not depend on the PR's current base and head.
function inspect({ ticket, record }) {
  const errors = recordErrors(record), entries = plan(ticket), missing = [];
  if (!entries) errors.push('ticket proof is missing or invalid');
  if (errors.length) return { errors, missing: {} };
  if (record.ticketDigest !== ticketDigest(ticket)) errors.push('ticketDigest does not match the approved ticket');
  for (const { requirement } of record.requirements) {
    if (!ticket.requirementIds.includes(requirement)) errors.push(`unknown requirement: ${requirement}`);
  }
  for (const { requirement, kinds, laterPr } of entries) {
    const found = record.requirements.filter(entry => entry.requirement === requirement);
    if (found.length !== (laterPr ? 0 : 1)) {
      errors.push(`${requirement} needs ${laterPr ? 'no record, because a later PR delivers it' : 'exactly one record'}`);
      continue;
    }
    if (laterPr) continue;
    const [entry] = found;
    const has = role => entry.proof.some(item => item.role === role);
    for (const [kind, role] of [['web3', 'verification'], ['provider', 'provider-response']]) {
      if (kinds.includes(kind) && has(role) && !entry[kind]) errors.push(`${requirement} needs ${kind} details`);
    }
    const roles = kinds.flatMap(kind => kind === 'infra' ? (has('dry-run') ? [] : ['run']) : PROOF_ROLES[kind]);
    const absent = [...new Set(roles)].filter(role => !has(role));
    if (absent.length) missing.push([requirement, absent]);
  }
  // No prototype, so that a requirement named constructor never looks like it lacks roles.
  return { errors, missing: Object.assign(Object.create(null), Object.fromEntries(missing)) };
}

export const fingerprint = record => ticketDigest(record);

/** Absent roles are listed in `missing` only, because the PR check may subtract a Council exception. */
export function checkRecord(input) {
  const { ticket, record, base, head, samePatch } = input ?? {};
  const { errors, missing } = inspect({ ticket, record });
  let moved = false;
  if (record?.head !== head) errors.push('record head is not the PR head');
  else if (record?.base !== base) {
    try {
      moved = [base, record?.base].every(revision) && samePatch(record.base) === true;
    } catch {
      moved = false; // A check that cannot run proves nothing.
    }
    if (!moved) errors.push('record base differs and the PR changes are not proven identical');
  }
  return { errors, missing, moved };
}

function git(repo, ...args) {
  const { exitCode, stdout } = Bun.spawnSync(gitArgv('-C', repo, ...args), {
    env: { ...gitEnv(), GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' }, stdin: 'ignore', stderr: 'ignore',
  });
  if (exitCode !== 0) throw Error(`git ${args[0]} failed`);
  return stdout.toString('latin1');
}

/** True only when `base` contains `oldBase` and the raw PR changes to `head` are identical from both. */
export function samePatch(repo, revisions) {
  const { oldBase, base, head } = revisions ?? {};
  // Git reads an empty path as the current directory.
  if (!text(repo) || ![oldBase, base, head].every(revision)) return false;
  const raw = from => {
    const bases = git(repo, 'merge-base', '--all', from, head).trim().split('\n');
    if (bases.length !== 1) throw Error('ambiguous merge base');
    return git(repo, 'diff', '--raw', '--no-abbrev', '-z', '--no-renames', '--no-relative', '--no-ext-diff',
      '--no-textconv', '--ignore-submodules=none', bases[0], head, '--');
  };
  try {
    git(repo, 'merge-base', '--is-ancestor', oldBase, base);
    return raw(oldBase) === raw(base);
  } catch {
    return false; // Missing history cannot prove that the changes are identical.
  }
}

const HEADER = '| Requirement | Built in | Proof | Commit | Result |';
const plain = value => value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
// Numeric entities show the character but never act as Markdown, HTML or a cell border.
const cell = value => plain(value).replace(/[&<>|\\`*_[\]~$]/g, char => `&#${char.charCodeAt(0)};`);
const anchor = (label, url) => `[${cell(label)}](${url.replaceAll('&', '&amp;')})`;
const code = value => /^[\w./@+-]+$/.test(value) ? `\`${value}\`` : cell(value);

function proofCell(entry, absent = []) {
  const { web3, provider, afterMerge, exception } = entry;
  const lines = entry.proof.map(({ role, summary, url, private: kept }) =>
    `${role}: ${url ? anchor(summary, url) : cell(summary)}${kept ? ' (kept private)' : ''}`);
  if (web3) {
    const { network, mode, transaction, expected, actual } = web3;
    const ran = transaction ? `: ${anchor('transaction', transaction)}` : ', no real transaction';
    lines.push(`${mode} on ${cell(network)}${ran} (expected ${cell(expected)}, actual ${cell(actual)})`);
  }
  if (provider) lines.push(`${provider} response, not live`);
  if (afterMerge) lines.push(`real run added after merge by ${cell(afterMerge)}`);
  if (exception) lines.push(['Not proven, Council exception', ...(absent.length ? [absent.join(', ')] : [])].join(': '));
  else if (absent.length) lines.push(`Not proven yet: ${absent.join(', ')}`);
  return lines.join('<br>');
}

/** Returns the exact PR block. Throws when the record is invalid or belongs to another ticket. */
export function writeTable({ ticket, record }) {
  const { errors, missing } = inspect({ ticket, record });
  if (errors.length) throw Error(errors.join('; '));
  const rows = plan(ticket).map(({ requirement, name, laterPr }) => {
    const entry = record.requirements.find(item => item.requirement === requirement);
    const cells = laterPr
      ? ['-', `Delivered later in ${link(laterPr) ? anchor(laterPr, laterPr) : cell(laterPr)}`, '-', 'Not in this PR']
      : [entry.builtIn.map(code).join('<br>'), proofCell(entry, missing[requirement]),
        code(entry.commit.slice(0, 7)), cell(entry.result)];
    return `| ${[cell(name), ...cells].join(' | ')} |`;
  });
  // The blank lines end the table before the closing marker in every Markdown reader.
  return [`<!-- axstack-proof fingerprint=${fingerprint(record)} -->`, '', HEADER, '|---|---|---|---|---|',
    ...rows, '', '<!-- /axstack-proof -->'].join('\n');
}

const HEADINGS = ['requirement', 'builtin', 'proof', 'commit', 'result'];
// Bun drops a table's column alignment when another table follows, so alignment is left out.
const page = markdown => Bun.markdown.html(markdown).replace(/(<t[hd]) align="\w+"/g, '$1');
// Everything Markdown itself can put in a cell. Any other tag or attribute could hide text.
const CELL_TAGS = { a: ['href', 'title'], img: ['src', 'alt', 'title'], br: [], code: [], del: [], em: [], strong: [] };
const visible = content => content.normalize('NFKC').replace(/[\s\p{Z}\p{C}\p{Default_Ignorable_Code_Point}]/gu, '').toLowerCase();

/** Reads tables with an HTML parser, so that comments and tags end where a browser ends them. */
function tablesIn(html) {
  const found = { count: 0, nested: 0, headings: false, rawCell: false };
  let cells = [];
  new HTMLRewriter()
    .on('table', { element: () => void found.count++ })
    .on('* table', { element: () => void found.nested++ })
    .on('tr', { element: row => {
      cells = [];
      row.onEndTag(() => {
        const names = cells.map(visible).filter(Boolean);
        found.headings ||= names.length === HEADINGS.length && HEADINGS.every((name, i) => names[i] === name);
      });
    } })
    .on('th, td', {
      element: () => void cells.push(''),
      text: ({ text: part }) => {
        cells[cells.length - 1] += part;
      },
    })
    .on('th *, td *', { element: ({ tagName, attributes }) => {
      found.rawCell ||= !CELL_TAGS[tagName] || [...attributes].some(([name]) => !CELL_TAGS[tagName].includes(name));
    } })
    .transform(html);
  return found;
}

/** Returns null only when readers of the body see this record's table and no second one. */
export function compareTable(input) {
  const { ticket, record, body } = input ?? {};
  if (typeof body !== 'string') return 'PR body is missing';
  let table;
  try {
    table = writeTable({ ticket, record });
  } catch (error) {
    return `no table can be written: ${error.message}`;
  }
  const parts = body.replaceAll('\r\n', '\n').split(table);
  if (parts.length === 1) return 'PR table differs from the proof record';
  const [before, after] = parts;
  if (parts.length > 2 || /<!--[\s/]*axstack-proof\b/i.test(before + after)) return 'PR body must hold exactly one proof block';
  if (/<\/?(?:table|thead|tbody|tfoot|tr|th|td|caption|colgroup|col)(?![\w-])/i.test(before + after)) {
    return 'PR body must not use an HTML table; write other tables in Markdown';
  }
  if (/<(?:style|script|link)(?![\w-])/i.test(before + after)) return 'PR body must not use style or script HTML';
  const [start, own, end] = [before, table, after].map(page);
  const others = [start, end].map(tablesIn);
  if (others.some(({ rawCell }) => rawCell)) return 'PR body must not use HTML in a table cell, except <br>';
  if (others.some(({ headings }) => headings)) return 'PR body shows a second proof table';
  // Text around the block may neither hide it nor change it. It must render the same alone and in place,
  // and a browser must build it outside every other element.
  const seen = tablesIn(start + own);
  const intact = page(before + table + after) === start + own + end
    && seen.count === others[0].count + 1 && seen.nested === others[0].nested;
  return intact ? null : 'PR body hides or changes the proof table; keep it outside other elements with blank lines around it';
}

const HELP = `Usage: bun proof-record.js table --ticket FILE --record FILE
       bun proof-record.js fingerprint --record FILE
       bun proof-record.js check --repo R --base B --head H --ticket FILE --record FILE [--body FILE]
       bun proof-record.js --help

table prints the Markdown block for the PR body. fingerprint prints the SHA-256
of the recursively key-sorted record. check prints JSON {errors, missing, moved,
fingerprint, table}. It refuses proof from another head. A moved base passes only
when it contains the recorded base and Git shows identical PR changes.
missing lists the absent proof roles by requirement. table is "match", the reason
it differs from the record, or "not compared" without --body.

--ticket: approved ticket JSON with proof. --record: axstack-proof/1 JSON.
--body: PR body text. All files are strict UTF-8 without BOM.
Read-only: reads those files and Git objects in R. No writes or network.
It cannot judge whether an attachment is honest. It grants no approval.
Exit 0 pass, 1 input or Git error, 2 hold (any error, missing role or table difference).`;

const COMMANDS = {
  table: ['--ticket', '--record'],
  fingerprint: ['--record'],
  check: ['--repo', '--base', '--head', '--ticket', '--record'],
};

function options([command, ...argv]) {
  if (!Object.hasOwn(COMMANDS, command ?? '')) throw Error('expected table, fingerprint or check (see --help)');
  const args = {}, required = COMMANDS[command];
  for (let i = 0; i < argv.length; i += 2) {
    const [key, value] = argv.slice(i);
    if (!required.includes(key) && !(command === 'check' && key === '--body')) throw Error(`unexpected argument: ${key}`);
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (!value || value.startsWith('-')) throw Error(`missing value for ${key}`);
    args[key] = value;
  }
  for (const key of required) if (!args[key]) throw Error(`missing ${key}`);
  return { command, args };
}

function read(file) {
  const content = decodeUtf8(readFileSync(file));
  if (content === null) throw Error(`${file} must be UTF-8 without BOM`);
  return content;
}

function run(argv) {
  const { command, args } = options(argv);
  const record = JSON.parse(read(args['--record']));
  if (command === 'fingerprint') {
    const errors = recordErrors(record);
    if (errors.length) throw Error(errors.join('; '));
    console.log(fingerprint(record));
    return 0;
  }
  const ticket = JSON.parse(read(args['--ticket']));
  if (command === 'table') {
    console.log(writeTable({ ticket, record }));
    return 0;
  }
  const repo = args['--repo'];
  const [base, head] = [args['--base'], args['--head']].map(ref =>
    git(repo, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim());
  const checked = checkRecord({ ticket, record, base, head, samePatch: oldBase => samePatch(repo, { oldBase, base, head }) });
  const table = args['--body'] ? compareTable({ ticket, record, body: read(args['--body']) }) ?? 'match' : 'not compared';
  console.log(JSON.stringify({ ...checked, fingerprint: fingerprint(record), table }));
  const held = checked.errors.length || Object.keys(checked.missing).length || !['match', 'not compared'].includes(table);
  return held ? 2 : 0;
}

export function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log(HELP);
    return 0;
  }
  try {
    return run(argv);
  } catch (error) {
    console.error(`proof record: ${plain(error.message)}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
