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
                  wake query (fields below).
--repo, --prs     Read the same query live with gh api graphql (network, read-only).
--watermark FILE  The watermark printed by the previous wake run, or a saved wake-query
                  response. A missing, unreadable or malformed watermark is unknown and wakes.
--json            Print the JSON report (default output is also JSON).
--help            Show this help.

Saved PULL_REQUEST fields. Every field is required; an omitted field is unknown and
|null marks the only fields where null is a value:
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
Unrequested fields are ignored and never printed.

Terms, in order: input, watermark, then per PR (ascending number) pr-N.head, pr-N.base,
pr-N.state (state, isDraft, mergeable, body digest), pr-N.checks, pr-N.reviews (reviews and
review requests), pr-N.threads (review threads and conversation comments), pr-N.labels,
pr-N.merge-queue, pr-N.auto-merge. Each passes when equal to the watermark and fails when
changed. A truncated page, an omitted or malformed field, a PR absent on either side, or
GraphQL errors make that term unknown, on the input or the watermark side.
Freshness: read the input in the same tick; save the printed watermark only after the
owner has reconciled every delta.
Watermark: per PR {head, base, state, checks, reviews, threads, labels (sha256 digests of the
documented fields), merge-queue, auto-merge}; null marks an unknown term. Evidence prints
OIDs, queue facts and digests, never bodies or other input text.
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
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (value, key) => plain(value) && Object.hasOwn(value, key);
const text = (value) => typeof value === 'string' && value.length > 0;
const maybeText = (value) => value === null || text(value);
const int = (value) => Number.isSafeInteger(value);
const fields = (node, checks) => Object.entries(checks).every(([key, valid]) => has(node, key) && valid(node[key]));
const sha = (value) => value === null ? null : digest(JSON.stringify(value));

// Documented fields of every node in a complete page, sorted; null when truncated or any node is incomplete.
function nodesOf(connection, project) {
  if (connection?.pageInfo?.hasNextPage !== false || !Array.isArray(connection.nodes)) return null;
  const out = connection.nodes.map((node) => plain(node) ? project(node) : null);
  return out.every((item) => item !== null) ? ordered(out) : null;
}

function checkSuite(suite) {
  if (suite === null) return { app: null, workflowRun: null };
  if (!has(suite, 'app') || !has(suite, 'workflowRun')) return null;
  const { app, workflowRun: run } = suite;
  if (!(app === null || has(app, 'slug') && text(app.slug))) return null;
  if (!(run === null || fields(run, { databaseId: int, runNumber: int, runAttempt: int }))) return null;
  return { app: app?.slug ?? null, workflowRun: run && { databaseId: run.databaseId, runNumber: run.runNumber, runAttempt: run.runAttempt } };
}

function checkNode(node) {
  if (fields(node, { id: text, name: text, status: text, conclusion: maybeText, startedAt: maybeText, completedAt: maybeText }) &&
      has(node, 'checkSuite')) {
    const suite = checkSuite(node.checkSuite);
    return suite && { kind: 'run', id: node.id, name: node.name, status: node.status, conclusion: node.conclusion,
      startedAt: node.startedAt, completedAt: node.completedAt, ...suite };
  }
  if (fields(node, { id: text, context: text, state: text, createdAt: text })) {
    return { kind: 'status', id: node.id, context: node.context, state: node.state, createdAt: node.createdAt };
  }
  return null;
}

const reviewNode = (node) => fields(node, { id: text, state: text, body: (v) => typeof v === 'string', updatedAt: text,
  submittedAt: maybeText, author: (v) => v === null || has(v, 'login') && text(v.login) })
  ? { id: node.id, state: node.state, bodyDigest: digest(node.body), updatedAt: node.updatedAt, submittedAt: node.submittedAt,
    author: node.author?.login ?? null } : null;

function requestNode(node) {
  if (!has(node, 'requestedReviewer')) return null;
  const who = node.requestedReviewer;
  if (who === null) return { reviewer: null };
  if (!plain(who)) return null;
  if (has(who, 'login')) return text(who.login) ? { reviewer: `user:${who.login}` } : null;
  if (has(who, 'slug')) return text(who.slug) ? { reviewer: `team:${who.slug}` } : null;
  return { reviewer: 'other' };
}

const commentNode = (node) => fields(node, { id: text, body: (v) => typeof v === 'string', updatedAt: text, isMinimized: (v) => typeof v === 'boolean' })
  ? { id: node.id, bodyDigest: digest(node.body), updatedAt: node.updatedAt, isMinimized: node.isMinimized } : null;
const threadCommentNode = (node) => fields(node, { id: text, body: (v) => typeof v === 'string', updatedAt: text })
  ? { id: node.id, bodyDigest: digest(node.body), updatedAt: node.updatedAt } : null;
function threadNode(node) {
  if (!fields(node, { id: text, isResolved: (v) => typeof v === 'boolean', isCollapsed: (v) => typeof v === 'boolean' })) return null;
  const comments = nodesOf(node.comments, threadCommentNode);
  return comments && { id: node.id, isResolved: node.isResolved, isCollapsed: node.isCollapsed, comments };
}
const labelNode = (node) => fields(node, { id: text, name: text }) ? { id: node.id, name: node.name } : null;

function queue(pr) {
  if (!has(pr, 'mergeQueueEntry')) return null;
  const entry = pr.mergeQueueEntry;
  if (entry === null) return { queued: false };
  return fields(entry, { state: text, position: int }) ? { queued: true, state: entry.state, position: entry.position } : null;
}

function autoMerge(pr) {
  if (!has(pr, 'autoMergeRequest')) return null;
  const request = pr.autoMergeRequest;
  if (request === null) return { enabled: false };
  return fields(request, { mergeMethod: text, enabledAt: maybeText })
    ? { enabled: true, mergeMethod: request.mergeMethod, enabledAt: request.enabledAt } : null;
}

function checksOf(pr) {
  if (pr.commits?.pageInfo?.hasNextPage !== false || !Array.isArray(pr.commits.nodes) || pr.commits.nodes.length !== 1) return null;
  const commit = pr.commits.nodes[0]?.commit;
  if (!has(commit, 'statusCheckRollup')) return null;
  const rollup = commit.statusCheckRollup;
  return rollup === null ? [] : plain(rollup) ? nodesOf(rollup.contexts, checkNode) : null;
}

// Per-term facts for one PR from documented fields only; null marks an unknown fact.
function wakeFacts(pr) {
  const reviews = nodesOf(pr.reviews, reviewNode);
  const requests = nodesOf(pr.reviewRequests, requestNode);
  const threads = nodesOf(pr.reviewThreads, threadNode);
  const comments = nodesOf(pr.comments, commentNode);
  const state = fields(pr, { state: text, isDraft: (v) => typeof v === 'boolean', mergeable: text, body: (v) => typeof v === 'string' })
    ? { state: pr.state, isDraft: pr.isDraft, mergeable: pr.mergeable, bodyDigest: digest(pr.body) } : null;
  return {
    head: text(pr.headRefOid) ? pr.headRefOid : null,
    base: text(pr.baseRefOid) ? pr.baseRefOid : null,
    state: sha(state),
    checks: sha(checksOf(pr)),
    reviews: sha(reviews && requests ? { reviews, requests } : null),
    threads: sha(threads && comments ? { threads, comments } : null),
    labels: sha(nodesOf(pr.labels, labelNode)),
    'merge-queue': queue(pr),
    'auto-merge': autoMerge(pr),
  };
}

// PR facts keyed by number, or null when the response is unusable.
function wakeSnapshot(response) {
  if (!plain(response) || response.errors?.length || !plain(response.data?.repository)) return null;
  const prs = {};
  for (const pr of Object.values(response.data.repository)) {
    if (!plain(pr) || !Number.isSafeInteger(pr.number) || pr.number < 1 || prs[pr.number]) return null;
    prs[pr.number] = wakeFacts(pr);
  }
  return Object.keys(prs).length ? prs : null;
}

// A printed watermark term is kept only in its documented shape; anything else is unknown.
const WATERMARK_TERM = {
  head: text, base: text,
  ...Object.fromEntries(DIGEST_TERMS.map((term) => [term, (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)])),
  'merge-queue': (v) => plain(v) && (v.queued === false && Object.keys(v).length === 1 ||
    v.queued === true && Object.keys(v).length === 3 && fields(v, { state: text, position: int })),
  'auto-merge': (v) => plain(v) && (v.enabled === false && Object.keys(v).length === 1 ||
    v.enabled === true && Object.keys(v).length === 3 && fields(v, { mergeMethod: text, enabledAt: maybeText })),
};

function readWatermark(path) {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (plain(value?.data)) return wakeSnapshot(value);
    if (!plain(value) || !Object.keys(value).length) return null;
    const prs = {};
    for (const [number, facts] of Object.entries(value)) {
      if (!/^[1-9]\d*$/.test(number) || !plain(facts)) return null;
      prs[number] = Object.fromEntries(WAKE_TERMS.map((term) => [term, WATERMARK_TERM[term](facts[term]) ? facts[term] : null]));
    }
    return prs;
  } catch { return null; }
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
  return result;
}


function wakeMain(argv) {
  if (argv.length === 1 && argv[0] === '--help') { console.log(WAKE_HELP); return 0; }
  let args;
  try { args = wakeOptions(argv); }
  catch (error) {
    console.error(`pr-digest wake: ${error.message}`);
    return 1;
  }
  let current = null;
  try { current = wakeSnapshot(fetchCurrent(args, wakeFields)); } catch { /* unreadable input is unknown */ }
  const previous = readWatermark(args['--watermark']);
  /** @type {Array<{term: string, state: string, evidence: any}>} */
  const terms = [
    { term: 'input', state: current ? 'pass' : 'unknown', evidence: { pullRequests: current ? Object.keys(current).length : null } },
    { term: 'watermark', state: previous ? 'pass' : 'unknown', evidence: { pullRequests: previous ? Object.keys(previous).length : null } },
  ];
  const numbers = [...new Set([...Object.keys(current ?? {}), ...Object.keys(previous ?? {})])].sort((a, b) => Number(a) - Number(b));
  for (const number of numbers) {
    for (const term of WAKE_TERMS) {
      const before = previous?.[number]?.[term];
      const after = current?.[number]?.[term];
      const state = before == null || after == null ? 'unknown' : JSON.stringify(before) === JSON.stringify(after) ? 'pass' : 'fail';
      terms.push({ term: `pr-${number}.${term}`, state, evidence: { before: before ?? null, after: after ?? null } });
    }
  }
  const decision = terms.every((row) => row.state === 'pass') ? 'skip' : 'wake';
  console.log(JSON.stringify({ schemaVersion: 1, tool: 'pr-digest', mode: 'wake', decision, terms, watermark: current, grantsAuthority: false }, null, 2));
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
