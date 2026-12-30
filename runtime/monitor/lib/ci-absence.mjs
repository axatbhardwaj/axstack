import { createHash } from 'node:crypto';

export const MANAGED_INERT = Object.freeze(['dynamic/pages/pages-build-deployment']);
export const EXTERNAL_CI_PATHS = Object.freeze([
  '.circleci', 'circle.yml',
  'bitrise.yml', 'bitrise.yaml',
  '.gitlab-ci.yml', '.gitlab-ci.yaml',
  '.travis.yml', '.travis.yaml',
  '.buildkite',
  'azure-pipelines.yml', 'azure-pipelines.yaml', '.azure-pipelines.yml', '.azure-pipelines.yaml',
  'jenkinsfile',
  'appveyor.yml', '.appveyor.yml',
  '.drone.yml',
  '.cirrus.yml', '.cirrus.star',
  'codemagic.yaml', 'codemagic.yml',
  '.semaphore',
  '.teamcity', '.tekton',
  '.zuul.yaml', '.zuul.d',
  '.woodpecker', '.woodpecker.yml', '.woodpecker.yaml',
  'buildspec.yml', 'buildspec.yaml',
  'cloudbuild.yaml', 'cloudbuild.yml',
]);
export const MAX_WORKFLOW_FILES = 20;
export const MAX_WORKFLOW_BYTES = 65536;
export const ABSENT_REASON = 'no CI exists for this pull request';

const reject = reason => ({ inert: false, reason });
const TOP = /^(name|run-name|on|"on"|'on'|permissions|env|defaults|concurrency|jobs):(?: *| +(\S.*))$/;
const EVENT = /^( +)(pull_request|pull_request_target):(?: +#.*)? *$/;
const TYPES = /^( +)types:(?: +#.*)? *$/;
const CLOSED = `(?:closed|"closed"|'closed')`;
const FLOW = new RegExp(`^( +)types: +\\[ *${CLOSED}(?: *, *${CLOSED})* *\\](?: +#.*)? *$`);
const ITEM = new RegExp(`^( +)- +${CLOSED}(?: +#.*)? *$`);

// A quote or flow collection must end on this line so it cannot hide the next key.
function inlineValue(value) {
  return !value || value.startsWith('#')
    || /^[|>](?:[1-9][+-]?|[+-][1-9]?)?(?: +#.*)? *$/.test(value)
    || /^"(?:[^"\\]|\\.)*"(?: +#.*)? *$/.test(value)
    || /^'(?:[^']|'')*'(?: +#.*)? *$/.test(value)
    || /^(?:\{\}|\[\])(?: +#.*)? *$/.test(value)
    || /^[^"'[\]{}|>&*!%@#`\s]/.test(value);
}

function closedEvents(lines) {
  if (!lines.length) return reject('missing events');
  const events = new Set();
  let indent;
  for (let i = 0; i < lines.length;) {
    const event = EVENT.exec(lines[i++]);
    if (!event || events.has(event[2])) return reject('unexpected or duplicate event');
    indent ??= event[1].length;
    if (event[1].length !== indent) return reject('inconsistent event indentation');
    events.add(event[2]);

    const line = lines[i++], flow = FLOW.exec(line), types = flow ?? TYPES.exec(line);
    if (!types || types[1].length <= indent) return reject('expected closed activity types');
    if (flow) continue;
    const first = ITEM.exec(lines[i]);
    if (!first || first[1].length < types[1].length) return reject('expected a closed activity');
    i++;
    while (i < lines.length && ITEM.exec(lines[i])?.[1] === first[1]) i++;
  }
  return { inert: true };
}

// Recognize a narrow YAML subset. Only the on block needs nested keys.
export function closedOnly(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_WORKFLOW_BYTES) return reject('invalid workflow bytes');
  let text;
  try {
    // Preserve a leading BOM so the same check rejects it anywhere in the file.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return reject('invalid UTF-8');
  }
  if (/[\0-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u2028\u2029\uFEFF]|\r(?!\n)/.test(text)) return reject('invalid character');

  const keys = new Set(), events = [];
  let started = false, key;
  for (const line of text.split(/\r?\n/)) {
    if (line.includes('\t') && (key === 'on' || !line.startsWith(' '))) return reject('unexpected tab');
    if (/^ *(?:#.*)?$/.test(line)) continue;
    if (line.startsWith(' ')) {
      if (!key) return reject('missing top-level key');
      if (key === 'on') events.push(line);
      continue;
    }
    if (!started && !keys.size && /^---(?: +#.*| *)$/.test(line)) {
      started = true;
      continue;
    }
    const match = TOP.exec(line);
    if (!match) return reject('unexpected top-level line');
    key = match[1].replace(/['"]/g, '');
    if (keys.has(key)) return reject('duplicate top-level key');
    keys.add(key);
    const value = match[2] ?? '';
    if (key === 'on') {
      if (value && !value.startsWith('#')) return reject('inline triggers');
    } else if (!inlineValue(value)) return reject('unexpected inline value');
  }
  return closedEvents(events);
}

export const WORKFLOW_NAME = /^[^/\0]+$/;
export const githubSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const plain = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
export const asciiFold = name => name.replace(/[A-Z]/g, letter => letter.toLowerCase());
const lexical = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// The same response markers as forge-collect, also for standalone callers.
function failure(response) {
  return !plain(response) || 'unavailable' in response
    || ('httpStatus' in response && (!Number.isInteger(response.httpStatus) || response.httpStatus < 200 || response.httpStatus >= 300))
    || ('errors' in response && !(Array.isArray(response.errors) && response.errors.length === 0));
}

function managedPaths(registry) {
  if (failure(registry) || !Number.isSafeInteger(registry.total_count) || !Array.isArray(registry.workflows)
    || registry.total_count !== registry.workflows.length || registry.total_count >= 100) return null;
  const managed = new Set();
  for (const workflow of registry.workflows) {
    if (!plain(workflow) || typeof workflow.path !== 'string') return null;
    if (MANAGED_INERT.includes(workflow.path)) managed.add(workflow.path);
    else if (!/^\.github\/workflows\/[^/\0]+$/.test(workflow.path)) return null;
  }
  return [...managed].sort(lexical);
}

function readTree(sha, treeFor) {
  const response = treeFor(sha);
  if (failure(response) || response.sha !== sha || response.truncated !== false || !Array.isArray(response.tree)) return null;
  for (const entry of response.tree) {
    if (!plain(entry) || typeof entry.path !== 'string' || !WORKFLOW_NAME.test(entry.path)
      || typeof entry.mode !== 'string' || typeof entry.type !== 'string' || typeof entry.sha !== 'string') return null;
  }
  return response.tree;
}

// Only an unambiguous directory walk can prove a missing workflow path.
function workflowEntries(commit, treeFor) {
  let tree = readTree(commit, treeFor);
  if (tree?.some(entry => EXTERNAL_CI_PATHS.includes(asciiFold(entry.path)))) return null;
  for (const name of ['.github', 'workflows']) {
    if (!tree) return null;
    const matches = tree.filter(entry => asciiFold(entry.path) === name);
    if (!matches.length) return [];
    const [entry] = matches;
    if (matches.length !== 1 || entry.path !== name || entry.type !== 'tree'
      || entry.mode !== '040000' || !githubSha(entry.sha)) return null;
    tree = readTree(entry.sha, treeFor);
  }
  return tree;
}

function inertBlob(blob, sha, size) {
  if (failure(blob) || blob.encoding !== 'base64' || typeof blob.content !== 'string'
    || (Object.hasOwn(blob, 'sha') && blob.sha !== sha) || (Object.hasOwn(blob, 'size') && blob.size !== size)) return false;
  const stripped = blob.content.replace(/\r?\n/g, '');
  if (stripped.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(stripped)) return false;
  const bytes = Buffer.from(stripped, 'base64');
  return bytes.length === size && bytes.length <= MAX_WORKFLOW_BYTES && bytes.toString('base64') === stripped
    && createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === sha
    && closedOnly(bytes).inert;
}

export function proveAbsent(commits, sources) {
  try {
    const { head, baseTip, defaultTip, merge } = commits;
    if (![head, baseTip, defaultTip, merge].every(githubSha)) return null;
    const { registry, treeFor, blobFor } = sources;
    const managedWorkflows = managedPaths(registry);
    if (!managedWorkflows) return null;
    const workflowFiles = Object.create(null), names = new Map(), sizes = new Map();
    for (const commit of new Set([head, baseTip, defaultTip, merge])) {
      const entries = workflowEntries(commit, treeFor);
      if (!entries || entries.length > MAX_WORKFLOW_FILES) return null;
      const files = [], seen = new Set();
      for (const { path: name, sha: blob, size, mode, type } of entries) {
        if (type !== 'blob' || !['100644', '100755'].includes(mode) || !githubSha(blob)
          || !Number.isSafeInteger(size) || size < 0 || size > MAX_WORKFLOW_BYTES) return null;
        // A merge must never combine different versions or spellings of a workflow.
        const folded = asciiFold(name), prior = names.get(folded);
        if (seen.has(folded) || (prior && (prior.name !== name || prior.blob !== blob))) return null;
        if (sizes.has(blob) && sizes.get(blob) !== size) return null;
        seen.add(folded);
        sizes.set(blob, size);
        names.set(folded, { name, blob });
        files.push({ name, blob });
      }
      workflowFiles[commit] = files.sort((a, b) => lexical(a.name, b.name));
    }
    if (sizes.size > MAX_WORKFLOW_FILES) return null;
    for (const [sha, size] of sizes) {
      if (!inertBlob(blobFor(sha), sha, size)) return null;
    }
    return { commits: { head, baseTip, defaultTip, merge }, workflowFiles, managedWorkflows };
  } catch {
    return null;
  }
}
