const mapping = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const trigger = 'pull_request_review';

function plainValue(raw, block) {
  if (/^[&*!]/.test(raw)) return false;
  if (block && raw.startsWith('{')) return /^\{\}(?:\s+#.*)?$/.test(raw);
  if (!/^[\[{]/.test(raw)) return true;
  return /[\]}](?:\s+#.*)?$/.test(raw) && !/(?:^|[[{,:])\s*[&*!?]/.test(raw);
}

// Compare the source keys before trusting a parser that silently replaces duplicate keys.
function outlined(text, workflow) {
  let started = false;
  const stack = [{ indent: -1, value: workflow, keys: [], depth: 0 }];
  const agrees = frame => !frame.keys || JSON.stringify(frame.keys) === JSON.stringify(Object.keys(frame.value));
  for (const line of text.split(/\r?\n/)) {
    if (!/^(?:[ \t]|[^\p{Cc}\s])*$/u.test(line) || /^ *\t/.test(line)) return false;
    const body = line.trimStart(), indent = line.length - body.length;
    if (!body || body.startsWith('#')) continue;
    if (!started && /^---\s*(?:#.*)?$/.test(line)) { started = true; continue; }
    started = true;
    while (stack.at(-1).indent >= indent) {
      if (stack.at(-1).indent === indent && Array.isArray(stack.at(-1).value) && /^-(?:\s|$)/.test(body)) break;
      if (!agrees(stack.pop())) return false;
    }
    const parent = stack.at(-1);
    if (parent.closed) return false;
    if (parent.pending) {
      if (parent.env && /^[\[{]/.test(body)) return false;
      if (!plainValue(body, parent.block)) return false;
      parent.pending = false;
      parent.closed = /^[\[{]/.test(body);
    }
    if (!parent.keys) {
      if (parent.read && Array.isArray(parent.value) && /^-(?:\s|$)/.test(body)) {
        // Deeper dashes may be text inside a step's block scalar.
        parent.listIndent ??= indent;
        if (indent !== parent.listIndent) continue;
        const item = body.slice(1).trim();
        if (!plainValue(item, false)) return false;
        parent.pending = !item || item.startsWith('#');
      }
      continue;
    }
    const match = /^(?:([\w.-]+)|'([\w.-]+)'|"([\w.-]+)"):(?:\s|$)/.exec(body);
    if (!match) return false;
    const key = match[1] ?? match[2] ?? match[3], value = parent.value[key];
    const raw = body.slice(match[0].length).trim(), depth = parent.depth + 1;
    const block = depth === 1 ? ['on', 'jobs'].includes(key) : depth === 2;
    const read = block || ['types', 'name', 'uses', 'strategy', 'steps', 'env'].includes(key);
    if (/^[&*!]|^\{\s*<</.test(raw) || (read && !plainValue(raw, block))) return false;
    parent.keys.push(key);
    const pending = read && (!raw || raw.startsWith('#'));
    // Both Bun versions must see the same scalar, because a folded comment can change the name or trigger.
    const single = (depth === 3 && key === 'name') || ((block || key === 'types') && typeof value === 'string');
    if (single && (pending || /^[|>]/.test(raw))) return false;
    const closed = single || (read && /^[\[{]/.test(raw));
    stack.push({ indent, value, depth, block, read, pending, closed, env: key === 'env',
      keys: block && mapping(value) ? [] : null });
  }
  return stack.every(agrees);
}

// Check decoded keys and values too, because YAML escapes can introduce control characters.
function cleanStrings(value, seen = new WeakSet()) {
  if (typeof value === 'string') return /^(?:[\t\n]|[^\p{Cc}])*$/u.test(value);
  if (!value || typeof value !== 'object' || seen.has(value)) return true;
  seen.add(value);
  return Object.entries(value).every(([key, item]) => cleanStrings(key, seen) && cleanStrings(item, seen));
}

// Returns one commit's workflows or null when unclear. Duplicate or aliased keys inside env and steps
// are outside the outline, so inlineSteps also checks the job log.
export function workflows(commit) {
  const entries = commit?.file?.object?.entries, files = new Map();
  if (!Array.isArray(entries)) return null;
  for (const entry of entries) {
    if (typeof entry?.name !== 'string' || !/^[^/\p{Cc}]+$/u.test(entry.name)) return null;
    if (!/\.ya?ml$/i.test(entry.name)) continue;
    const path = '.github/workflows/' + entry.name, blob = entry.object;
    if (files.has(path) || entry.type !== 'blob' || ![33188, 33261].includes(entry.mode) || blob?.isBinary !== false
      || blob.isTruncated !== false || typeof blob.text !== 'string' || typeof blob.oid !== 'string' || !/^[a-f0-9]{40}$/.test(blob.oid)) return null;
    try {
      const file = Object(Bun.YAML.parse(blob.text));
      if (!mapping(file?.jobs) || !cleanStrings(file) || !outlined(blob.text, file) || !Object.values(file.jobs).every(mapping)) return null;
      files.set(path, { ...file, text: blob.text });
    } catch { return null; }
  }
  return files;
}

function onlyReview(on) {
  if (!mapping(on)) return on === trigger || (Array.isArray(on) && on.length === 1 && on[0] === trigger);
  if (Object.keys(on).length !== 1 || !(trigger in on)) return false;
  const event = on[trigger];
  if (event === null) return true;
  if (!mapping(event)) return false;
  return !('types' in event) || (Array.isArray(event.types) && event.types.every(type => typeof type === 'string')
    && event.types.includes('submitted'));
}

const normalName = text => text.normalize('NFKC').replace(/\s/g, '').toLowerCase();

function mayMatch(name, target) {
  const opening = name.indexOf('${{');
  // Only the prefix is reliable when a quoted expression can contain its own delimiters.
  if (opening >= 0 && /['"]/.test(name) && name.includes('}}', opening + 3)) {
    const prefix = name.slice(0, opening);
    return prefix.includes('}}') || target.startsWith(normalName(prefix));
  }
  const parts = name.split(/\$\{\{.*?\}\}/s).map(normalName);
  if (parts.some(part => part.includes('${{') || part.includes('}}'))) return true;
  if (parts.length === 1) return parts[0] === target;
  if (!target.startsWith(parts[0]) || !target.endsWith(parts.at(-1))) return false;
  let index = 0;
  for (const part of parts) {
    index = target.indexOf(part, index);
    if (index < 0) return false;
    index += part.length;
  }
  return true;
}

function jobMatch(id, job, context) {
  const name = 'name' in job ? job.name : id;
  if (typeof name !== 'string' || name.length > 1000 || context.length >= 100 || !normalName(name)) return 'possible';
  if (name === context && name === name.trim() && !name.includes('${{') && !name.includes('}}')
    && !('strategy' in job) && !('uses' in job)) return 'literal';
  const target = normalName(context);
  if (mayMatch(name, target)) return 'possible';
  for (const [field, separator] of [['uses', '/'], ['strategy', '(']]) {
    if (!(field in job)) continue;
    for (let i = target.indexOf(separator); i >= 0; i = target.indexOf(separator, i + 1)) {
      if (mayMatch(name, target.slice(0, i))) return 'possible';
    }
  }
  return 'none';
}

// Returns null for a disqualified or ambiguous producer and undefined for no match.
// This cannot see API checks or workflows outside this commit's workflow folder,
// including organization requirements from another repository and GitHub default setups.
export function producer(files, context) {
  let found;
  for (const [path, { on, jobs }] of files) for (const [id, job] of Object.entries(jobs)) {
    const match = jobMatch(id, job, context);
    if (match === 'none') continue;
    if (found || match !== 'literal' || !onlyReview(on)) return null;
    found = { path, id };
  }
  return found;
}

export const inlineReasons = Object.freeze({
  job: 'job', results: 'results', keys: 'keys', steps: 'steps', visible: 'visible', log: 'log', script: 'script', group: 'group',
});
const refuse = reason => ({ match: false, reason });
const known = (value, names) => Object.keys(value).every(key => names.includes(key));
const workflowKeys = ['name', 'run-name', 'on', 'permissions', 'env', 'concurrency', 'jobs', 'text'];
const jobKeys = ['name', 'runs-on', 'if', 'needs', 'permissions', 'env', 'concurrency', 'timeout-minutes', 'outputs', 'steps'];
const stepKeys = ['name', 'id', 'if', 'env', 'run', 'timeout-minutes', 'working-directory'];
const color = new RegExp('\x1b' + String.raw`\[[\d;]*m`, 'g');
const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z /;
const announcement = phase => `A job ${phase} hook has been configured by the self-hosted runner administrator`;
const title = '##[group]Run ', close = '##[endgroup]';

// Search the suffix only once per tool, because an option can appear many times on a long line.
function afterOption(line, option, verb) {
  const match = option.exec(line);
  return match !== null && verb.test(line.slice(match.index + match[0].length));
}

function visible(line) {
  return /Download(?:ing)? action|HEAD is now at|Syncing repository|Cloning into|\[command\]|actions\/checkout/i.test(line)
    || /\bgit\s+(?:clone|checkout|fetch|pull|switch|worktree)\b/i.test(line)
    || afterOption(line, /\bgit\s+-/i, /\b(?:clone|checkout|fetch|pull|switch|worktree)\b/i)
    || /\bgh\s+(?:repo\s+clone|pr\s+checkout)\b/i.test(line)
    || afterOption(line, /\bgh\s+(?:(?:repo|pr)\s+)?-/i, /\b(?:clone|checkout)\b/i);
}

function visibleSource(script) {
  const source = script.join('\n');
  // Check both split words and commands whose continuation separates two words.
  return source.replaceAll('\\\n', '').split('\n').some(visible)
    || source.replaceAll('\\\n', ' ').split('\n').some(visible);
}

function compareSteps(lines, scripts) {
  let step = 0, started = false, completed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith(close)) return refuse(inlineReasons.group);
    if (!line.startsWith('##[group]')) continue;
    if (!line.startsWith(title) || completed) return refuse(inlineReasons.group);
    if (/^'\/[^']+'$/.test(line.slice(title.length)) && lines[i + 1]?.startsWith('shell: ')) {
      if (lines[i - 1] === announcement('started') && !started && !step) started = true;
      else if (lines[i - 1] === announcement('completed') && step === scripts.length) completed = true;
      else return refuse(inlineReasons.group);
      i++;
    } else {
      const script = scripts[step++];
      if (!script || line !== title + script[0]) return refuse(inlineReasons.script);
      for (const echo of script) if (lines[++i] !== echo) return refuse(inlineReasons.script);
      if (!['shell: /usr/bin/bash -e {0}', 'shell: /bin/bash -e {0}'].includes(lines[++i])) return refuse(inlineReasons.script);
    }
    if (lines[++i] === 'env:') {
      while (++i < lines.length && !lines[i].startsWith(close)) {
        if (lines[i].startsWith('##[group]')) return refuse(inlineReasons.group);
      }
    }
    if (lines[i] !== close) return refuse(inlineReasons.group);
  }
  return step === scripts.length ? { match: true } : refuse(inlineReasons.script);
}

// For a file from workflows, confirms only exact inline steps in a complete log without visible checkout.
// Supply the file from the same commit and the job and log from the same run attempt.
// Only the job name is compared for identity. GitHub must report every step completed successfully.
// The marker list cannot prove nothing was fetched. Script effects, environment and runner hooks are
// unverified. Even an inline test of old code can match. Check match === true and never describe
// the job as harmless, metadata-only or a passed test.
export function inlineSteps(file, job, log) {
  if (typeof job?.name !== 'string') return refuse(inlineReasons.job);
  let executed;
  for (const [id, value] of Object.entries(file.jobs)) {
    const match = jobMatch(id, value, job.name);
    if (match === 'none') continue;
    if (executed || match !== 'literal') return refuse(inlineReasons.job);
    executed = value;
  }
  if (!executed) return refuse(inlineReasons.job);
  if (!Array.isArray(job.steps) || !job.steps.length) return refuse(inlineReasons.results);
  for (const result of job.steps) {
    if (result?.status !== 'completed' || result.conclusion !== 'success') return refuse(inlineReasons.results);
  }
  if (!known(file, workflowKeys) || !known(executed, jobKeys)) return refuse(inlineReasons.keys);
  const { steps } = executed;
  if (!Array.isArray(steps) || !steps.length) return refuse(inlineReasons.steps);
  if (job.steps.length < steps.length) return refuse(inlineReasons.results);
  const scripts = [];
  for (const step of steps) {
    if (!mapping(step)) return refuse(inlineReasons.steps);
    if (!known(step, stepKeys)) return refuse(inlineReasons.keys);
    if (typeof step.run !== 'string' || !step.run.trim() || step.run.includes('${{')) return refuse(inlineReasons.steps);
    scripts.push(step.run.replace(/\r?\n$/, '').split(/\r?\n/));
  }
  if (typeof log !== 'string') return refuse(inlineReasons.log);
  const raw = log.replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/);
  if (!raw.every(line => stamp.test(line))) return refuse(inlineReasons.log);
  const lines = raw.map(line => line.replace(stamp, '').replace(color, ''));
  if (scripts.some(visibleSource) || lines.some(visible)) return refuse(inlineReasons.visible);
  const start = lines.indexOf('Complete job name: ' + job.name), end = lines.indexOf('Cleaning up orphan processes');
  if (!/^Current runner version: '[^']+'$/.test(lines[0]) || start < 0 || end <= start
    || lines.some((line, i) => (i && line.startsWith('Current runner version:'))
      || (i !== start && line.startsWith('Complete job name:')) || (i < start && line.startsWith(title)))
    || !lines.slice(end + 1).every(line => /^Terminate orphan process\b/.test(line))) return refuse(inlineReasons.log);
  return compareSteps(lines.slice(start + 1, end), scripts);
}
