import { readFileSync } from 'node:fs';
import { canonicalDigest } from './lib/canonical-digest.js';
import { decodeUtf8 } from './lib/strict-input.js';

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
// At least one visible letter or digit, because many other characters can look blank.
const text = value => matches(/(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}]/u)(value) && value.isWellFormed();
// Ids and paths are exact values that may hold only symbols. The table shows invisible characters as escapes.
const identifier = value => typeof value === 'string' && value.trim() !== '' && value.isWellFormed();
const revision = matches(/^[a-f\d]{40}$/);
const digest = matches(/^[a-f\d]{64}$/);
// No userinfo, spaces or characters that a renderer rewrites, so that the link stays exact.
const linkText = matches(/^https:\/\/[\w.-]+(?::\d+)?(?:[/?#][\w.@:+~#%?&=/,;!$'()*-]*)?$/i);
// The host must also stay as written, because browsers read 2130706433 as 127.0.0.1.
const link = value => linkText(value) && URL.canParse(value)
  && new URL(value).hostname === value.split(/[/:?#]+/)[1].toLowerCase();
const repoPath = value => identifier(value) && !/[\\\0]/.test(value)
  && value.split('/').every(part => part && part !== '.' && part !== '..');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// Array methods skip holes or read them from a prototype, so every item must be the list's own.
const dense = value => Array.isArray(value) && [...value.keys()].every(i => Object.hasOwn(value, i) && value[i] !== undefined);
const list = (value, valid) => dense(value) && value.length > 0 && value.every(valid);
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
    requirement: identifier, builtIn: paths => list(paths, repoPath) && unique(paths), commit: commit => commit === head,
    result: text, proof: dense, web3: optional(object), provider: optional(oneOf('sandbox', 'recorded')),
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
    format: oneOf('axstack-proof/1'), base: revision, head: revision, ticketDigest: digest, requirements: dense,
  });
  return errors.length ? errors
    : record.requirements.flatMap((entry, i) => entryErrors(entry, `requirements[${i}]`, record.head));
}

// Ticket entries in requirement order. The ticket check owns the full rules.
function plan(ticket) {
  const { requirementIds: ids, proof } = ticket ?? {};
  if (!list(ids, identifier) || !unique(ids) || !list(proof, object) || proof.length !== ids.length) return null;
  const entries = ids.map(id => proof.find(entry => entry.requirement === id));
  return entries.every(entry => entry && text(entry.name) && optional(identifier)(entry.laterPr)
    && list(entry.kinds, kind => typeof kind === 'string' && Object.hasOwn(PROOF_ROLES, kind))) ? entries : null;
}

// Record problems that do not depend on the PR's current base and head.
function inspect({ ticket, record }) {
  const errors = recordErrors(record), entries = plan(ticket), missing = [];
  if (!entries) errors.push('ticket proof is missing or invalid');
  if (errors.length) return { errors, missing: Object.create(null) };
  if (record.ticketDigest !== canonicalDigest(ticket)) errors.push('ticketDigest does not match the approved ticket');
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
      if (has(role) && !entry[kind]) errors.push(`${requirement} needs ${kind} details`);
    }
    const roles = kinds.flatMap(kind => kind === 'infra' ? (has('dry-run') ? [] : ['run']) : PROOF_ROLES[kind]);
    const absent = [...new Set(roles)].filter(role => !has(role));
    if (absent.length) missing.push([requirement, absent]);
  }
  // No prototype, so that a requirement named constructor never looks like it lacks roles.
  return { errors, missing: Object.assign(Object.create(null), Object.fromEntries(missing)) };
}

export const fingerprint = record => canonicalDigest(record);

/**
 * Absent roles are listed in `missing` only, because the PR check may subtract a Council exception.
 * A record made on another base needs `samePatch(oldBase)` to return true, which this module leaves to its caller.
 */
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

const HEADER = '| Requirement | Built in | Proof | Commit | Result |';
const plain = value => value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
// Numeric entities show the character but never act as Markdown, HTML or a cell border.
const shown = value => value.replace(/[&<>|\\`*_[\]~$!]/g, entity);
const escaped = value => shown(plain(value));
const entity = char => `&#${char.codePointAt(0)};`;
// Markdown decodes the entities, so the link opens exactly the recorded address.
const anchor = (label, url) => `[${escaped(label)}](${url.replace(/[^\w.:/?#@+%=,;~-]/g, entity)})`;
// A path or id keeps every character: a backslash and spacing that Markdown would drop are written as escapes.
const exactPath = value => value.replace(/^ | $|(?<= ) |(?! )[\\\s\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu,
  char => `\\u{${char.codePointAt(0).toString(16)}}`);
const code = value => /^[\w./@+-]+$/.test(value) ? `\`${value}\`` : escaped(exactPath(value));
// Like GitHub, leave out closing punctuation and any closing bracket that the address did not open.
function addressIn(found) {
  let end = found.length, extra = found.split(')').length - found.split('(').length;
  for (;;) {
    const last = found[end - 1];
    if (last === ')' && extra > 0) extra--;
    else if (!".,;:!?'".includes(last)) return found.slice(0, end);
    end--;
  }
}
// GitHub turns a bare address into a link before it decodes entities, so an escaped one would show garbled.
function cell(value) {
  const line = plain(value);
  let written = '', from = 0;
  for (const { 0: found, index } of line.matchAll(/https?:\/\/[^\s<>"|`\\[\]]+/gi)) {
    const address = addressIn(found);
    if (!link(address.replace(/^http:/i, 'https:'))) continue;
    written += shown(line.slice(from, index)) + anchor(address, address);
    from = index + address.length;
  }
  return written + shown(line.slice(from));
}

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
  return lines.join('<br>');
}

/**
 * Returns the exact PR block. Throws when the record is invalid, incomplete or belongs to another ticket.
 * It does not know the PR's current head and base. The Ready check compares those through checkRecord.
 */
export function writeTable({ ticket, record }) {
  const { errors, missing } = inspect({ ticket, record });
  if (errors.length) throw Error(errors.join('; '));
  for (const { requirement, exception } of record.requirements) {
    // The spec never lets Council excuse a missing UI screenshot.
    const unproven = (missing[requirement] ?? []).filter(role => !exception || role === 'screenshot');
    if (unproven.length) throw Error(`${requirement} is not proven yet: ${unproven.join(', ')}`);
  }
  const rows = plan(ticket).map(({ requirement, name, laterPr }) => {
    const entry = record.requirements.find(item => item.requirement === requirement);
    const cells = laterPr
      ? ['-', `Delivered later in ${link(laterPr) ? anchor(laterPr, laterPr) : code(laterPr)}`, '-', 'Not in this PR']
      : [entry.builtIn.map(code).join('<br>'), proofCell(entry, missing[requirement]),
        code(entry.commit.slice(0, 7)), cell(entry.result)];
    return `| ${[cell(name), ...cells].join(' | ')} |`;
  });
  // The blank lines end the table before the closing marker in every Markdown reader.
  return [`<!-- axstack-proof fingerprint=${fingerprint(record)} -->`, '', HEADER, '|---|---|---|---|---|',
    ...rows, '', '<!-- /axstack-proof -->'].join('\n');
}

const HELP = `Usage: bun proof-record.js table --ticket FILE --record FILE
       bun proof-record.js fingerprint --record FILE
       bun proof-record.js check --base SHA --head SHA --ticket FILE --record FILE
       bun proof-record.js --help

table prints the Markdown block for the PR body and refuses a record that lacks
proof without a Council exception, which never covers a UI screenshot. fingerprint prints the SHA-256 of the
recursively key-sorted record. check prints JSON {errors, missing, moved,
fingerprint} and refuses proof from any other head or base. After only the base
moved, axstack pr facts decides whether the PR changes are still identical.
missing lists the absent proof roles by requirement. It does not read the PR text.

--ticket: approved ticket JSON with proof. --record: axstack-proof/1 JSON.
All files are strict UTF-8 without BOM.
--base and --head: full lower-case commit SHAs of the PR.
Read-only: reads those files. No Git, writes or network.
It cannot judge whether an attachment is honest. It grants no approval.
Exit 0 pass, 1 input error, 2 hold (any error or missing role).`;

const COMMANDS = {
  table: ['--ticket', '--record'],
  fingerprint: ['--record'],
  check: ['--base', '--head', '--ticket', '--record'],
};

function options([command, ...argv]) {
  if (!Object.hasOwn(COMMANDS, command ?? '')) throw Error('expected table, fingerprint or check (see --help)');
  const args = {}, required = COMMANDS[command];
  for (let i = 0; i < argv.length; i += 2) {
    const [key, value] = argv.slice(i);
    if (!required.includes(key)) throw Error(`unexpected argument: ${key}`);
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
  const [base, head] = [args['--base'], args['--head']];
  if (![base, head].every(revision)) throw Error('--base and --head must be full commit SHAs');
  const checked = checkRecord({ ticket, record, base, head });
  console.log(JSON.stringify({ ...checked, fingerprint: fingerprint(record) }));
  const held = checked.errors.length || Object.keys(checked.missing).length;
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
