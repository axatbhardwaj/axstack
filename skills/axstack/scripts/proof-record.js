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
// At least one visible letter or digit, because many other characters can look blank.
const text = value => matches(/(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}]/u)(value) && value.isWellFormed();
const revision = matches(/^[a-f\d]{40}$/);
const digest = matches(/^[a-f\d]{64}$/);
// No userinfo, spaces or characters that a renderer rewrites, so that the link stays exact.
const linkText = matches(/^https:\/\/[\w.-]+(?::\d+)?(?:[/?#][\w.@:+~#%?&=/,;!$'()*-]*)?$/i);
// The host must also stay as written, because browsers read 2130706433 as 127.0.0.1.
const link = value => linkText(value) && URL.canParse(value)
  && new URL(value).hostname === value.split(/[/:?#]+/)[1].toLowerCase();
const repoPath = value => text(value) && !/[\\\0]/.test(value)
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
    requirement: text, builtIn: paths => list(paths, repoPath) && unique(paths), commit: commit => commit === head,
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
      if (has(role) && !entry[kind]) errors.push(`${requirement} needs ${kind} details`);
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
  if (typeof repo !== 'string' || !repo.trim() || ![oldBase, base, head].every(revision)) return false;
  const raw = from => {
    const bases = git(repo, 'merge-base', '--all', from, head).trim().split('\n');
    if (bases.length !== 1) throw Error('ambiguous merge base');
    return git(repo, 'diff', '--raw', '--no-abbrev', '-z', '--no-renames', '--no-relative', '--no-ext-diff',
      '--no-textconv', '--ignore-submodules=none', bases[0], head, '--');
  };
  try {
    // A shallow clone hides merges, so part of the PR could have landed unseen.
    if (git(repo, 'rev-parse', '--is-shallow-repository').trim() !== 'false') return false;
    git(repo, 'merge-base', '--is-ancestor', oldBase, base);
    return raw(oldBase) === raw(base);
  } catch {
    return false; // Missing history cannot prove that the changes are identical.
  }
}

const HEADER = '| Requirement | Built in | Proof | Commit | Result |';
const plain = value => value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
// Numeric entities show the character but never act as Markdown, HTML or a cell border.
const cell = value => plain(value).replace(/[&<>|\\`*_[\]~$]/g, entity);
const entity = char => `&#${char.codePointAt(0)};`;
// Markdown decodes the entities, so the link opens exactly the recorded address.
const anchor = (label, url) => `[${cell(label)}](${url.replace(/[^\w.:/?#@+%=,;~-]/g, entity)})`;
// A path keeps every character: spacing that Markdown would drop is written as an escape.
const exactPath = value => value.replace(/^ | $|(?<= ) |(?! )[\s\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu,
  char => `\\u{${char.codePointAt(0).toString(16)}}`);
const code = value => /^[\w./@+-]+$/.test(value) ? `\`${value}\`` : cell(exactPath(value));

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

/** Returns the exact PR block. Throws when the record is invalid, incomplete or belongs to another ticket. */
export function writeTable({ ticket, record }) {
  const { errors, missing } = inspect({ ticket, record });
  if (errors.length) throw Error(errors.join('; '));
  for (const { requirement, exception } of record.requirements) {
    if (missing[requirement] && !exception) throw Error(`${requirement} is not proven yet: ${missing[requirement].join(', ')}`);
  }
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

const HELP = `Usage: bun proof-record.js table --ticket FILE --record FILE
       bun proof-record.js fingerprint --record FILE
       bun proof-record.js check --repo R --base B --head H --ticket FILE --record FILE
       bun proof-record.js --help

table prints the Markdown block for the PR body and refuses a record that lacks
proof without a Council exception. fingerprint prints the SHA-256
of the recursively key-sorted record. check prints JSON {errors, missing, moved,
fingerprint}. It refuses proof from another head. A moved base passes only
when it contains the recorded base and Git shows identical PR changes in a full
clone.
missing lists the absent proof roles by requirement. It does not read the PR text.

--ticket: approved ticket JSON with proof. --record: axstack-proof/1 JSON.
All files are strict UTF-8 without BOM.
Read-only: reads those files and Git objects in R. No writes or network.
It cannot judge whether an attachment is honest. It grants no approval.
Exit 0 pass, 1 input or Git error, 2 hold (any error or missing role).`;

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
  const repo = args['--repo'];
  const [base, head] = [args['--base'], args['--head']].map(ref =>
    git(repo, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim());
  const checked = checkRecord({ ticket, record, base, head, samePatch: oldBase => samePatch(repo, { oldBase, base, head }) });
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
