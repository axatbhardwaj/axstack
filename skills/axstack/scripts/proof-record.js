import { gitArgv, gitEnv } from './git-argv.js';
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
const ROLES = new Set(Object.values(PROOF_ROLES).flat());

const matches = pattern => value => typeof value === 'string' && pattern.test(value);
const text = value => matches(/[^\s\p{Cc}\p{Cf}]/u)(value) && value.isWellFormed();
const revision = matches(/^[a-f\d]{40}$/);
const digest = matches(/^[a-f\d]{64}$/);
// No userinfo, brackets, quotes or spaces, so that a link cannot leave its table cell.
const link = matches(/^https:\/\/[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#][\w.@:+~#%?&=/,;-]*)?$/);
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
    && list(entry.kinds, kind => Object.hasOwn(PROOF_ROLES, kind))) ? entries : null;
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
  return { errors, missing: Object.fromEntries(missing) };
}

export const fingerprint = record => ticketDigest(record);

/** Absent roles are listed in `missing` only, because the PR check may subtract a Council exception. */
export function checkRecord({ ticket, record, base, head, samePatch }) {
  const { errors, missing } = inspect({ ticket, record });
  let moved = false;
  if (record?.head !== head) errors.push('record head is not the PR head');
  else if (record?.base !== base) {
    moved = revision(record?.base) && samePatch?.(record.base) === true;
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
export function samePatch(repo, { oldBase, base, head }) {
  if (![oldBase, base, head].every(revision)) return false;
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
