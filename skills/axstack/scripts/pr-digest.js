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
                  wake query: the flag-mode fields plus mergeQueueEntry { state position } and
                  autoMergeRequest { mergeMethod enabledAt }.
--repo, --prs     Read the same query live with gh api graphql (network, read-only).
--watermark FILE  The watermark printed by the previous wake run, or a saved wake-query
                  response. A missing, unreadable or malformed watermark is unknown and wakes.
--json            Print the JSON report (default output is also JSON).
--help            Show this help.

Terms, in order: input, watermark, then per PR (ascending number) pr-N.head, pr-N.base,
pr-N.state (state, isDraft, mergeable, body digest), pr-N.checks, pr-N.reviews (reviews and
review requests), pr-N.threads (review threads and conversation comments), pr-N.labels,
pr-N.merge-queue (mergeQueueEntry state and position; null means not queued),
pr-N.auto-merge (autoMergeRequest). Each passes when equal to the watermark and fails when
changed. A connection with hasNextPage true or no nodes, a field absent from the query, a
PR absent on either side, or GraphQL errors are unknown.
Freshness: read the input in the same tick; save the printed watermark only after the
owner has reconciled every delta. Evidence prints OIDs, queue facts and digests, never bodies.
Effects: reads the named files; --repo runs gh api graphql. No writes or persistent state.
Output: {schemaVersion:1, tool, mode, decision skip|wake, terms:[{term, state, evidence}],
watermark, grantsAuthority:false}. Output never grants authority.
Exit: 0 skip (every term passes), 1 invalid usage, 2 wake (any fail or unknown).
`;
const WAKE_TERMS = ['head', 'base', 'state', 'checks', 'reviews', 'threads', 'labels', 'merge-queue', 'auto-merge'];
const wakeFields = `${queryFields}
  mergeQueueEntry { state position }
  autoMergeRequest { mergeMethod enabledAt }
`;
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const oid = (value) => typeof value === 'string' && value.length > 0 ? value : null;
// Complete nodes, or null for a truncated or malformed page.
const complete = (connection) => connection?.pageInfo?.hasNextPage === false && Array.isArray(connection.nodes) ? connection.nodes : null;
const sorted = (list, map = (item) => item) => list === null ? null : ordered(list.map(map));

function queue(entry) {
  if (entry === null) return { queued: false };
  if (!plain(entry) || typeof entry.state !== 'string' || !(entry.position === null || Number.isSafeInteger(entry.position))) return null;
  return { queued: true, state: entry.state, position: entry.position };
}

function autoMerge(request) {
  if (request === null) return { enabled: false };
  if (!plain(request)) return null;
  return { enabled: true, mergeMethod: request.mergeMethod ?? null, enabledAt: request.enabledAt ?? null };
}

// Per-term facts for one PR; null marks an unknown fact.
function wakeFacts(pr) {
  const commits = complete(pr.commits);
  const rollup = commits?.[0]?.commit?.statusCheckRollup;
  const checks = commits === null ? null : rollup ? complete(rollup.contexts) : [];
  const reviews = complete(pr.reviews);
  const requests = complete(pr.reviewRequests);
  const threadList = complete(pr.reviewThreads)?.map((thread) => {
    const comments = complete(thread?.comments);
    return comments && { id: thread.id, isResolved: thread.isResolved, isCollapsed: thread.isCollapsed, comments: sorted(comments, bodyItem) };
  });
  const threads = threadList?.every(Boolean) ? threadList : null;
  const comments = complete(pr.comments);
  return {
    head: oid(pr.headRefOid),
    base: oid(pr.baseRefOid),
    state: typeof pr.state === 'string'
      ? { state: pr.state, isDraft: pr.isDraft ?? null, mergeable: pr.mergeable ?? null, bodyDigest: digest(pr.body) } : null,
    checks: sorted(checks),
    reviews: reviews && requests ? { reviews: sorted(reviews, bodyItem), requests: sorted(requests) } : null,
    threads: threads && comments ? { threads: ordered(threads), comments: sorted(comments, bodyItem) } : null,
    labels: sorted(complete(pr.labels)),
    'merge-queue': pr.mergeQueueEntry === undefined ? null : queue(pr.mergeQueueEntry),
    'auto-merge': pr.autoMergeRequest === undefined ? null : autoMerge(pr.autoMergeRequest),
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

function readWatermark(path) {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (plain(value?.data)) return wakeSnapshot(value);
    return plain(value) && Object.keys(value).length && Object.entries(value).every(([key, facts]) => /^[1-9]\d*$/.test(key) && plain(facts))
      ? value : null;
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

const evidenceOf = (term, before, after) => ['head', 'base', 'merge-queue', 'auto-merge'].includes(term)
  ? { before: before ?? null, after: after ?? null }
  : { before: before == null ? null : digest(JSON.stringify(before)), after: after == null ? null : digest(JSON.stringify(after)) };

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
      terms.push({ term: `pr-${number}.${term}`, state, evidence: evidenceOf(term, before, after) });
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
