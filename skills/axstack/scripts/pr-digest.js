#!/usr/bin/env bun
import { readFileSync } from 'node:fs';

const queryFields = `
  number headRefOid baseRefOid body isDraft state mergeable
  commits(last: 1) { pageInfo { hasNextPage } nodes { commit {
    statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } nodes {
      ... on CheckRun { id name status conclusion startedAt completedAt
        checkSuite { app { slug } workflowRun { databaseId runNumber runAttempt } } }
      ... on StatusContext { id context state createdAt }
    } } }
  } } }
  reviews(first: 100) { pageInfo { hasNextPage } nodes {
    id state body updatedAt submittedAt author { login }
  } }
  reviewRequests(first: 100) { pageInfo { hasNextPage } nodes {
    requestedReviewer { ... on User { login } ... on Team { slug } }
  } }
  comments(first: 100) { pageInfo { hasNextPage } nodes { id body updatedAt isMinimized } }
  reviewThreads(first: 100) { pageInfo { hasNextPage } nodes {
    id isResolved isCollapsed comments(first: 100) {
      pageInfo { hasNextPage } nodes { id body updatedAt }
    }
  } }
  labels(first: 100) { pageInfo { hasNextPage } nodes { id name } }
`;

function options(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--input', '--watermark', '--repo', '--prs'].includes(argv[i]) || !argv[i + 1] || result[argv[i]]) {
      throw new Error(`invalid argument: ${argv[i] ?? '(end)'}`);
    }
    result[argv[i]] = argv[i + 1];
  }
  if (!result['--watermark'] || (!result['--input'] && (!result['--repo'] || !result['--prs']))) {
    throw new Error('expected --watermark path and either --input path or --repo owner/name --prs 1,2');
  }
  return result;
}

function fetchCurrent(args, fields = queryFields) {
  if (args['--input']) return JSON.parse(readFileSync(args['--input'], 'utf8'));
  const match = /^([\w.-]+)\/([\w.-]+)$/.exec(args['--repo']);
  const numbers = args['--prs'].split(',').map(Number);
  if (!match || !numbers.length || numbers.some((number) => !Number.isSafeInteger(number) || number < 1)) {
    throw new Error('expected valid --repo owner/name and --prs 1,2');
  }
  const selections = numbers.map((number, index) => `pr${index}: pullRequest(number: ${number}) { ${fields} }`);
  const query = `query { repository(owner: ${JSON.stringify(match[1])}, name: ${JSON.stringify(match[2])}) { ${selections.join('\n')} } }`;
  const result = Bun.spawnSync(['gh', 'api', 'graphql', '-f', `query=${query}`], { stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`GitHub GraphQL failed: ${result.stderr.toString().trim()}`);
  return JSON.parse(result.stdout.toString());
}

function nodes(connection, field) {
  if (connection?.pageInfo?.hasNextPage !== false || !Array.isArray(connection.nodes)) {
    throw new Error(`incomplete ${field} connection`);
  }
  return connection.nodes;
}

const digest = (body) => new Bun.CryptoHasher('sha256').update(body ?? '').digest('hex');
const ordered = (items) => items.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const bodyItem = ({ body, ...rest }) => ({ ...rest, bodyDigest: digest(body) });

function snapshot(response) {
  if (response.errors?.length || !response.data?.repository) throw new Error('incomplete GraphQL response');
  const prs = {};
  for (const pr of Object.values(response.data.repository)) {
    if (!pr || !Number.isSafeInteger(pr.number) || !pr.headRefOid || !pr.baseRefOid) {
      throw new Error('incomplete pull request');
    }
    const commits = nodes(pr.commits, 'commits');
    const rollup = commits[0]?.commit?.statusCheckRollup;
    const checks = rollup ? nodes(rollup.contexts, 'checks') : [];
    const threads = nodes(pr.reviewThreads, 'reviewThreads').map((thread) => ({
      id: thread.id, isResolved: thread.isResolved, isCollapsed: thread.isCollapsed,
      comments: ordered(nodes(thread.comments, 'thread comments').map(bodyItem)),
    }));
    prs[pr.number] = {
      headRefOid: pr.headRefOid, baseRefOid: pr.baseRefOid,
      bodyDigest: digest(pr.body), isDraft: pr.isDraft, state: pr.state, mergeable: pr.mergeable,
      checks: ordered(checks),
      reviews: ordered(nodes(pr.reviews, 'reviews').map(bodyItem)),
      reviewRequests: ordered(nodes(pr.reviewRequests, 'reviewRequests')),
      comments: ordered(nodes(pr.comments, 'comments').map(bodyItem)),
      reviewThreads: ordered(threads),
      labels: ordered(nodes(pr.labels, 'labels')),
    };
  }
  return prs;
}

// Quiet discovery owns completeness and identity; this function only compares PR tuples.
export function compareQuietPRs(previous, current, { optionalHeads = false } = {}) {
  const valid = (rows, optional = false) => Array.isArray(rows) && rows.every((row) => Array.isArray(row) && row.length === 3 &&
    row.every((value, index) => optional && index === 1 && value === null || typeof value === 'string' && value.length > 0) &&
    /^[\w.-]+\/[\w.-]+#[1-9]\d*$/.test(row[0]) && (optional && row[1] === null || /^[a-f0-9]{40,64}$/.test(row[1])) &&
    /T.*(?:Z|[+-]\d\d:\d\d)$/.test(row[2]) && Number.isFinite(Date.parse(row[2]))) &&
    new Set(rows.map(row => row[0])).size === rows.length;
  if (!valid(previous) || !valid(current, optionalHeads)) return { status: 'unknown', evidence: 'missing or malformed PR-list watermark' };
  const before = ordered(previous.map((row) => [...row]));
  const after = ordered(current.map((row) => [...row]));
  const same = before.length === after.length && before.every((row, i) => row[0] === after[i][0] && row[2] === after[i][2] &&
    (optionalHeads && after[i][1] === null || row[1] === after[i][1]));
  return { status: same ? 'pass' : 'fail', evidence: { previous: before, current: after,
    headScope: optionalHeads ? 'compare returned OIDs only; omitted OIDs remain unobserved' : 'all OIDs compared' } };
}

const FLAG_HELP = `Usage:
  bun pr-digest.js --input FILE --watermark FILE
  bun pr-digest.js --repo owner/name --prs 1,2 --watermark FILE
  bun pr-digest.js wake --help

Compare complete PR state with a watermark. --input reads a saved GraphQL response; --repo
with --prs reads it live with gh api graphql. --watermark is a saved response or the last
printed watermark; a missing one counts every field as changed.
Exit 0 prints nothing for no change; exit 10 prints {changes, watermark} for a change;
exit 2 for incomplete pages, GraphQL errors or invalid arguments. No writes. Output never grants authority.
See wake --help for the skip-or-wake mode.
`;
const WAKE_HELP = `Usage:
  bun pr-digest.js wake --input FILE --watermark FILE [--json]
  bun pr-digest.js wake --repo owner/name --prs 1,2 --watermark FILE [--json]

Decide whether a PR backstop tick must wake its owner. Skip only when every fact
term passes for every PR; any change, failure or unknown wakes.

--input FILE      Saved GraphQL response {data:{repository:{pr0:PULL_REQUEST,...}}} from the
                  wake query (fields below). Every repository value must be a pull request.
--repo, --prs     Read the same query live with gh api graphql (network, read-only). --prs takes
                  distinct numbers; alias prN must answer for the Nth one. A missing answer is
                  unknown, an answer naming another number fails, and every requested PR gets terms.
--watermark FILE  The watermark printed by the previous wake run, or a saved wake-query
                  response. A missing, unreadable or malformed watermark is unknown and wakes.
--json            Print the JSON report (default output is also JSON).
--help            Show this help.

Decoding: the input and a saved-response watermark are decoded before anything is compared.
An errors key in any form (even null or []) makes that side unknown. Saved PULL_REQUEST
fields. Every field is required; an omitted field is unknown and |null marks the only fields
where null is a value:
  number, headRefOid, baseRefOid, body, isDraft, state, mergeable
  commits(last: 1) with exactly one node: commit.statusCheckRollup|null
    .contexts nodes: CheckRun {id, name, status, conclusion|null, startedAt|null,
      completedAt|null, checkSuite|null {app|null {slug}, workflowRun|null {databaseId,
      runNumber, runAttempt}}} or StatusContext {id, context, state, createdAt}
  reviews nodes {id, state, body, updatedAt, submittedAt|null, author|null {login}}
  reviewRequests nodes {requestedReviewer|null {login} or {slug} or {} for other kinds}
  comments nodes {id, body, updatedAt, isMinimized}
  reviewThreads nodes {id, isResolved, isCollapsed, comments nodes {id, body, updatedAt}}
  labels nodes {id, name}
  mergeQueueEntry|null {state, position}; null means not queued
  autoMergeRequest|null {mergeMethod, enabledAt|null}; null means auto-merge is off
  Every connection needs pageInfo.hasNextPage false and a nodes array.
Domains: OIDs are 40 lowercase hex; times are full zoned ISO (Z or +hh:mm) within real
calendar and clock bounds; enum fields take any GraphQL enum name, so an unrecognised value
is compared as a string; databaseId, runNumber, runAttempt and number are positive integers
and position is a non-negative integer; ids, names, slugs and logins are non-empty; bodies
may be empty. A check node with keys of both CheckRun and StatusContext, a reviewer with both
login and slug, a duplicate id, reviewer or PR number, or any other value outside its domain is
malformed. Unrequested fields are ignored and never printed; members are compared as sets.

Terms, in order: input, watermark, then per PR (ascending number) pr-N.head, pr-N.base,
pr-N.state (state, isDraft, mergeable, body digest), pr-N.checks, pr-N.reviews (reviews and
review requests), pr-N.threads (review threads and conversation comments), pr-N.labels,
pr-N.merge-queue, pr-N.auto-merge. Each passes when equal to the watermark and fails when
changed. A malformed side makes the input or watermark term unknown; a malformed field makes
its PR term unknown, on the input or the watermark side, and so does a PR absent on either side.
Freshness: read the input in the same tick; save the printed watermark only after the
owner has reconciled every delta.
Watermark: per PR {auto-merge, base, checks, head, labels, merge-queue, reviews, state,
threads} with sorted keys at every level; checks, labels, reviews, state and threads are sha256
digests of the canonical documented fields; merge-queue is {queued:false} or {position, queued:
true, state}; auto-merge is {enabled:false} or {enabled:true, enabledAt, mergeMethod}; null marks
an unknown term. A printed watermark must have this exact key set; key order never matters.
Evidence prints OIDs, queue facts, digests and, for unknown terms, field paths with reasons,
never bodies or other input text.
Effects: reads the named files; --repo runs gh api graphql. No writes or persistent state.
Output: {schemaVersion:1, tool, mode, decision skip|wake, terms:[{term, state, evidence}],
watermark, grantsAuthority:false}. Output never grants authority.
Exit: 0 skip (every term passes), 1 invalid usage, 2 wake (any fail or unknown).
`;
const WAKE_TERMS = ['head', 'base', 'state', 'checks', 'reviews', 'threads', 'labels', 'merge-queue', 'auto-merge'];
const DIGEST_TERMS = ['state', 'checks', 'reviews', 'threads', 'labels'];
const wakeFields = `${queryFields}
  mergeQueueEntry { state position }
  autoMergeRequest { mergeMethod enabledAt }
`;

// Wake mode decodes before it compares: a decoder returns a typed value or throws Malformed with
// a field path, so nothing invalid is filtered out or defaulted. A disagreement carries state fail.
class Malformed extends Error {
  constructor(path, reason, state = 'unknown') {
    super(`${path}: ${reason}`);
    this.state = state;
  }
}
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
// Full zoned ISO time with real calendar and clock bounds; Date.parse alone rolls 2026-02-30 over.
function isTime(value) {
  const m = typeof value === 'string' &&
    /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:Z|[+-](\d\d):(\d\d))$/.exec(value);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return month >= 1 && month <= 12 && day >= 1 && day <= MONTH_DAYS[month - 1] + (month === 2 && leap ? 1 : 0) &&
    hour <= 23 && minute <= 59 && second <= 59 && (m[7] === undefined || Number(m[7]) <= 23 && Number(m[8]) <= 59);
}
/** @type {Record<string, [(value: any) => boolean, string]>} */
const DOMAINS = {
  text: [(v) => typeof v === 'string' && v.length > 0, 'a non-empty string'],
  string: [(v) => typeof v === 'string', 'a string'],
  bool: [(v) => typeof v === 'boolean', 'a boolean'],
  enum: [(v) => typeof v === 'string' && /^[_A-Za-z][_0-9A-Za-z]*$/.test(v), 'a GraphQL enum name'],
  oid: [(v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v), 'a 40 lowercase hex OID'],
  digest: [(v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v), 'a sha256 hex digest'],
  time: [isTime, 'a zoned ISO time'],
  count: [(v) => Number.isSafeInteger(v) && v >= 1, 'a positive integer'],
  index: [(v) => Number.isSafeInteger(v) && v >= 0, 'a non-negative integer'],
  object: [plain, 'an object'],
  list: [Array.isArray, 'an array'],
};
// read(key, domain, nullable) for one object: the checked value, or Malformed naming the path.
function reader(value, path) {
  if (!plain(value)) throw new Malformed(path, 'expected an object');
  return (key, domain, nullable = false) => {
    const at = `${path}.${key}`;
    if (!Object.hasOwn(value, key)) throw new Malformed(at, 'missing');
    const [valid, what] = DOMAINS[domain];
    if (nullable && value[key] === null || valid(value[key])) return value[key];
    throw new Malformed(at, `expected ${what}${nullable ? ' or null' : ''}`);
  };
}
// One canonical form for digests, comparisons and printing: sorted keys at every level.
const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys)
  : plain(v) ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, sortKeys(v[key])])) : v;
const canonicalJson = (v) => JSON.stringify(sortKeys(v));
const digestOf = (v) => digest(canonicalJson(v));

// A complete page as a set: unique member identities, members sorted by canonical form.
function page(value, path, decodeNode, identity = (node) => node.id) {
  const read = reader(value, path);
  if (reader(read('pageInfo', 'object'), `${path}.pageInfo`)('hasNextPage', 'bool')) {
    throw new Malformed(`${path}.pageInfo.hasNextPage`, 'truncated page');
  }
  const nodes = read('nodes', 'list').map((node, i) => decodeNode(node, `${path}.nodes[${i}]`));
  const ids = nodes.map(identity).filter((id) => id !== null);
  if (new Set(ids).size !== ids.length) throw new Malformed(`${path}.nodes`, 'duplicate member identity');
  return nodes.map((node) => [canonicalJson(node), node]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([, node]) => node);
}

const RUN_KEYS = ['name', 'status', 'conclusion', 'startedAt', 'completedAt', 'checkSuite'];
const STATUS_KEYS = ['context', 'state', 'createdAt'];
function checkNode(node, path) {
  const read = reader(node, path);
  const run = RUN_KEYS.some((key) => Object.hasOwn(node, key));
  if (run === STATUS_KEYS.some((key) => Object.hasOwn(node, key))) {
    throw new Malformed(path, 'expected exactly one of CheckRun or StatusContext');
  }
  if (!run) {
    return { kind: 'status', id: read('id', 'text'), context: read('context', 'text'), state: read('state', 'enum'),
      createdAt: read('createdAt', 'time') };
  }
  const suite = read('checkSuite', 'object', true);
  return { kind: 'run', id: read('id', 'text'), name: read('name', 'text'), status: read('status', 'enum'),
    conclusion: read('conclusion', 'enum', true), startedAt: read('startedAt', 'time', true),
    completedAt: read('completedAt', 'time', true), checkSuite: suite && checkSuite(suite, `${path}.checkSuite`) };
}
function checkSuite(suite, path) {
  const read = reader(suite, path);
  const app = read('app', 'object', true);
  const run = read('workflowRun', 'object', true);
  const readRun = run && reader(run, `${path}.workflowRun`);
  return { app: app && reader(app, `${path}.app`)('slug', 'text'), workflowRun: readRun &&
    { databaseId: readRun('databaseId', 'count'), runNumber: readRun('runNumber', 'count'), runAttempt: readRun('runAttempt', 'count') } };
}
function reviewNode(node, path) {
  const read = reader(node, path);
  const author = read('author', 'object', true);
  return { id: read('id', 'text'), state: read('state', 'enum'), bodyDigest: digest(read('body', 'string')),
    updatedAt: read('updatedAt', 'time'), submittedAt: read('submittedAt', 'time', true),
    author: author && reader(author, `${path}.author`)('login', 'text') };
}
function requestNode(node, path) {
  const who = reader(node, path)('requestedReviewer', 'object', true);
  if (who === null) return { reviewer: null };
  const read = reader(who, `${path}.requestedReviewer`);
  const user = Object.hasOwn(who, 'login');
  const team = Object.hasOwn(who, 'slug');
  if (user && team) throw new Malformed(`${path}.requestedReviewer`, 'both login and slug');
  return { reviewer: user ? `user:${read('login', 'text')}` : team ? `team:${read('slug', 'text')}` : 'other' };
}
const reviewerIdentity = (node) => node.reviewer === null || node.reviewer === 'other' ? null : node.reviewer;
function commentNode(node, path) {
  const read = reader(node, path);
  return { id: read('id', 'text'), bodyDigest: digest(read('body', 'string')), updatedAt: read('updatedAt', 'time'),
    isMinimized: read('isMinimized', 'bool') };
}
function threadCommentNode(node, path) {
  const read = reader(node, path);
  return { id: read('id', 'text'), bodyDigest: digest(read('body', 'string')), updatedAt: read('updatedAt', 'time') };
}
function threadNode(node, path) {
  const read = reader(node, path);
  return { id: read('id', 'text'), isResolved: read('isResolved', 'bool'), isCollapsed: read('isCollapsed', 'bool'),
    comments: page(read('comments', 'object'), `${path}.comments`, threadCommentNode) };
}
const labelNode = (node, path) => {
  const read = reader(node, path);
  return { id: read('id', 'text'), name: read('name', 'text') };
};
// The rollup of the single last commit: null when GitHub reports none, else its sorted checks.
function rollupOf(read, path) {
  const commits = page(read('commits', 'object'), `${path}.commits`, (node, at) => {
    const rollup = reader(reader(node, at)('commit', 'object'), `${at}.commit`)('statusCheckRollup', 'object', true);
    const where = `${at}.commit.statusCheckRollup`;
    return { rollup: rollup && page(reader(rollup, where)('contexts', 'object'), `${where}.contexts`, checkNode) };
  }, () => null);
  if (commits.length !== 1) throw new Malformed(`${path}.commits.nodes`, 'expected exactly one commit');
  return commits[0].rollup;
}

// [number, facts] for one PR; each fact is {value} in printed form or {unknown: reason}.
function decodePR(pr, path) {
  const number = reader(pr, `${path}.pullRequest`)('number', 'count');
  const at = `pr-${number}`;
  const read = reader(pr, at);
  const fact = (decode) => {
    try { return { value: decode() }; }
    catch (error) {
      if (error instanceof Malformed) return { unknown: error.message };
      throw error;
    }
  };
  return [number, {
    head: fact(() => read('headRefOid', 'oid')),
    base: fact(() => read('baseRefOid', 'oid')),
    state: fact(() => digestOf({ state: read('state', 'enum'), isDraft: read('isDraft', 'bool'),
      mergeable: read('mergeable', 'enum'), bodyDigest: digest(read('body', 'string')) })),
    checks: fact(() => digestOf(rollupOf(read, at))),
    reviews: fact(() => digestOf({ reviews: page(read('reviews', 'object'), `${at}.reviews`, reviewNode),
      requests: page(read('reviewRequests', 'object'), `${at}.reviewRequests`, requestNode, reviewerIdentity) })),
    threads: fact(() => digestOf({ threads: page(read('reviewThreads', 'object'), `${at}.reviewThreads`, threadNode),
      comments: page(read('comments', 'object'), `${at}.comments`, commentNode) })),
    labels: fact(() => digestOf(page(read('labels', 'object'), `${at}.labels`, labelNode))),
    'merge-queue': fact(() => {
      const entry = read('mergeQueueEntry', 'object', true);
      if (entry === null) return { queued: false };
      const queue = reader(entry, `${at}.mergeQueueEntry`);
      return { position: queue('position', 'index'), queued: true, state: queue('state', 'enum') };
    }),
    'auto-merge': fact(() => {
      const request = read('autoMergeRequest', 'object', true);
      if (request === null) return { enabled: false };
      const auto = reader(request, `${at}.autoMergeRequest`);
      return { enabled: true, enabledAt: auto('enabledAt', 'time', true), mergeMethod: auto('mergeMethod', 'enum') };
    }),
  }];
}

// A saved wake-query response: errors in any form, or an unusable PR, makes the whole side unknown.
// With `requested` (live reads), alias prN must answer for the Nth requested number; other keys are ignored.
function decodeResponse(raw, side, requested = null) {
  const read = reader(raw, side);
  if (Object.hasOwn(raw, 'errors')) throw new Malformed(`${side}.errors`, 'GraphQL errors present');
  const where = `${side}.data.repository`;
  const repository = reader(read('data', 'object'), `${side}.data`)('repository', 'object');
  if (requested) {
    // Unanimous witnesses: alias prN asked for the Nth number, so an answer naming another number fails.
    const numberOf = (pr) => { try { return reader(pr, where)('number', 'count'); } catch { return null; } };
    const aliases = requested.map((number, i) => [number, `pr${i}`]);
    const wrong = aliases.filter(([number, alias]) => Object.hasOwn(repository, alias) &&
      ![null, number].includes(numberOf(repository[alias])));
    if (wrong.length) {
      throw new Malformed(where, `answers for ${wrong.map(([number]) => number).join(',')} name other pull requests`, 'fail');
    }
    const missing = aliases.filter(([, alias]) => !Object.hasOwn(repository, alias));
    if (missing.length) throw new Malformed(where, `requested pull requests ${missing.map(([number]) => number).join(',')} missing`);
  }
  const answers = requested ? requested.map((_, i) => repository[`pr${i}`]) : Object.values(repository);
  const prs = new Map();
  for (const pr of answers) {
    const [number, facts] = decodePR(pr, where);
    if (prs.has(number)) throw new Malformed(where, `duplicate pull request ${number}`);
    prs.set(number, facts);
  }
  if (!prs.size) throw new Malformed(where, 'no pull requests');
  return prs;
}

// A printed watermark is Axstack's own output, so every key set is exact; null marks an unknown term.
const FLAG_KEYS = { 'merge-queue': ['queued', 'position,queued,state'], 'auto-merge': ['enabled', 'enabled,enabledAt,mergeMethod'] };
function watermarkFact(term, value, at) {
  if (value === null) return { unknown: `${at}: unknown in the watermark` };
  const domain = term === 'head' || term === 'base' ? 'oid' : DIGEST_TERMS.includes(term) ? 'digest' : 'object';
  const [valid, what] = DOMAINS[domain];
  if (!valid(value)) throw new Malformed(at, `expected ${what} or null`);
  if (domain !== 'object') return { value };
  const [flag, onKeys] = FLAG_KEYS[term];
  const field = reader(value, at);
  const on = field(flag, 'bool');
  if (Object.keys(value).sort().join() !== (on ? onKeys : flag)) throw new Malformed(at, 'expected the exact key set');
  if (!on) return { value: { [flag]: false } };
  return { value: term === 'merge-queue' ? { position: field('position', 'index'), queued: true, state: field('state', 'enum') }
    : { enabled: true, enabledAt: field('enabledAt', 'time', true), mergeMethod: field('mergeMethod', 'enum') } };
}
function decodeWatermark(raw) {
  if (plain(raw) && (Object.hasOwn(raw, 'data') || Object.hasOwn(raw, 'errors'))) return decodeResponse(raw, 'watermark');
  if (!plain(raw) || !Object.keys(raw).length) throw new Malformed('watermark', 'expected a non-empty object');
  const termKeys = [...WAKE_TERMS].sort().join();
  const prs = new Map();
  for (const [key, terms] of Object.entries(raw)) {
    if (!/^[1-9]\d{0,15}$/.test(key) || !Number.isSafeInteger(Number(key))) {
      throw new Malformed('watermark', 'expected pull request numbers as keys');
    }
    const at = `watermark.${key}`;
    if (!plain(terms) || Object.keys(terms).sort().join() !== termKeys) throw new Malformed(at, 'expected the exact key set');
    prs.set(Number(key), Object.fromEntries(WAKE_TERMS.map((term) => [term, watermarkFact(term, terms[term], `${at}.${term}`)])));
  }
  return prs;
}

// {state, prs} for one side; any failure to read or decode is that side's unknown or fail.
function decodeSide(load, decode) {
  try { return { state: 'pass', prs: decode(load()) }; }
  catch (error) {
    return error instanceof Malformed ? { state: error.state, reason: error.message } : { state: 'unknown', reason: 'unreadable' };
  }
}

function wakeOptions(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--json') continue;
    const value = argv[++i];
    if (!['--input', '--watermark', '--repo', '--prs'].includes(key) || !value || value.startsWith('--') || result[key]) {
      throw new Error(`invalid argument: ${key}`);
    }
    result[key] = value;
  }
  const live = Boolean(result['--repo'] || result['--prs']);
  if (!result['--watermark'] || Boolean(result['--input']) === live || live && !(result['--repo'] && result['--prs'])) {
    throw new Error('expected --watermark and either --input or --repo with --prs');
  }
  if (live && (!/^[\w.-]+\/[\w.-]+$/.test(result['--repo']) || !/^[1-9]\d*(,[1-9]\d*)*$/.test(result['--prs']))) {
    throw new Error('expected valid --repo owner/name and --prs 1,2');
  }
  const numbers = live ? result['--prs'].split(',').map(Number) : [];
  if (numbers.some((number) => !Number.isSafeInteger(number)) || new Set(numbers).size !== numbers.length) {
    throw new Error('expected distinct safe-integer --prs');
  }
  return result;
}


// Why a term is unknown: the missing or malformed fact on each side.
function unknownReason(side, name, number, fact) {
  if (fact && 'unknown' in fact) return fact.unknown;
  if (!fact) return side.prs ? `${name}: pull request ${number} absent` : `${name}: ${side.state}`;
  return null;
}

function wakeMain(argv) {
  if (argv.length === 1 && argv[0] === '--help') { console.log(WAKE_HELP); return 0; }
  let args;
  try { args = wakeOptions(argv); }
  catch (error) {
    console.error(`pr-digest wake: ${error.message}`);
    return 1;
  }
  const requested = args['--prs'] ? args['--prs'].split(',').map(Number) : null;
  const input = decodeSide(() => fetchCurrent(args, wakeFields), (raw) => decodeResponse(raw, 'input', requested));
  const previous = decodeSide(() => JSON.parse(readFileSync(args['--watermark'], 'utf8')), decodeWatermark);
  const sideTerm = (term, side) => ({ term, state: side.state,
    evidence: side.prs ? { pullRequests: side.prs.size } : { pullRequests: null, reason: side.reason } });
  /** @type {Array<{term: string, state: string, evidence: any}>} */
  const terms = [sideTerm('input', input), sideTerm('watermark', previous)];
  const numbers = [...new Set([...requested ?? [], ...input.prs?.keys() ?? [], ...previous.prs?.keys() ?? []])]
    .sort((a, b) => a - b);
  for (const number of numbers) {
    for (const term of WAKE_TERMS) {
      const before = previous.prs?.get(number)?.[term];
      const after = input.prs?.get(number)?.[term];
      const known = before && 'value' in before && after && 'value' in after;
      const state = !known ? 'unknown' : canonicalJson(before.value) === canonicalJson(after.value) ? 'pass' : 'fail';
      const evidence = { before: sortKeys(before?.value ?? null), after: sortKeys(after?.value ?? null) };
      if (!known) {
        evidence.reasons = [unknownReason(previous, 'watermark', number, before), unknownReason(input, 'input', number, after)]
          .filter(Boolean);
      }
      terms.push({ term: `pr-${number}.${term}`, state, evidence });
    }
  }
  const watermark = input.prs ? Object.fromEntries([...input.prs].sort(([a], [b]) => a - b).map(([number, facts]) =>
    [number, sortKeys(Object.fromEntries(WAKE_TERMS.map((term) => [term, facts[term].value ?? null])))])) : null;
  const decision = terms.every((row) => row.state === 'pass') ? 'skip' : 'wake';
  console.log(JSON.stringify({ schemaVersion: 1, tool: 'pr-digest', mode: 'wake', decision, terms, watermark, grantsAuthority: false }, null, 2));
  return decision === 'skip' ? 0 : 2;
}

if (import.meta.main && process.argv.length === 3 && process.argv[2] === '--help') console.log(FLAG_HELP);
else if (import.meta.main && process.argv[2] === 'wake') process.exitCode = wakeMain(process.argv.slice(3));
else if (import.meta.main) try {
  const args = options(process.argv.slice(2));
  const current = snapshot(fetchCurrent(args));
  let previous = {};
  try {
    previous = JSON.parse(readFileSync(args['--watermark'], 'utf8'));
    if (previous?.data) previous = snapshot(previous);
  }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!previous || typeof previous !== 'object' || Array.isArray(previous)) throw new Error('invalid watermark');
  const changes = [];
  for (const number of new Set([...Object.keys(previous), ...Object.keys(current)])) {
    const before = previous[number] ?? {};
    const after = current[number] ?? {};
    const fields = Object.keys({ ...before, ...after }).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
    if (fields.length) changes.push({ number: Number(number), fields });
  }
  if (changes.length) {
    // The driver saves this watermark only after it has reconciled the deltas and pending local work.
    console.log(JSON.stringify({ changes, watermark: current }));
    process.exitCode = 10;
  }
} catch (error) {
  console.error(`PR digest incomplete: ${error.message}`);
  process.exitCode = 2;
}
