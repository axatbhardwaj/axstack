const mapping = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const trigger = 'pull_request_review';
const exactFields = new Set(['name', 'run', 'on', trigger, 'types']);
const uncertain = Symbol('ambiguous plain name');
const keyPattern = /^(?:([\w./-]+)|'([\w./-]+)'|"([\w./-]+)"):(?: +|$)/;
const word = /^[a-z_]+$/;
const numberLike = /^[\d+.-][\d+eE.-]*$/;
const dash = /^-(?: |$)/;

function requirePlain(condition) {
  if (!condition) throw Error('outside plain workflow syntax');
}

function scalar(text) {
  if (/^(?:true|True|TRUE)$/.test(text)) return true;
  if (/^(?:false|False|FALSE)$/.test(text)) return false;
  if (/^(?:null|Null|NULL|~)$/.test(text)) return null;
  if (/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][-+]?\d+)?$|^0(?:x[\da-fA-F]+|o[0-7]+)$/.test(text)) return Number(text);
  return text;
}

function keyOf(match, result) {
  requirePlain(match);
  const key = match[1] ?? match[2] ?? match[3];
  requirePlain(!Object.hasOwn(result, key) && (!match[1] || (!numberLike.test(key) && typeof scalar(key) === 'string')));
  return key;
}

// Consume one line with a single cursor. A collection opens its own key set.
function value(raw, depth, role, key, columnZero) {
  let i = 0;
  const spaces = () => { while (raw[i] === ' ') i++; };
  function item(level, words, field) {
    spaces();
    const first = raw[i], start = i;
    if (first === '[' || first === '{') {
      requirePlain(level <= 32 && !words);
      const list = first === '[', end = list ? ']' : '}', result = list ? [] : Object.create(null);
      i++;
      spaces();
      while (raw[i] !== end) {
        let key;
        if (!list) {
          const match = keyPattern.exec(raw.slice(i));
          key = keyOf(match, result);
          i += match[0].length;
        }
        const next = item(level + 1, role === 'on' || role === 'types', list ? field : key);
        if (list) result.push(next);
        else result[key] = next;
        spaces();
        if (raw[i] === end) break;
        requirePlain(raw[i++] === ',');
        spaces();
      }
      i++;
      return result;
    }
    if (first === '"' || first === "'") {
      requirePlain(!words);
      i++;
      while (i < raw.length) {
        const c = raw[i++];
        if (first === '"' && c === '\\') {
          requirePlain(!/^u[dD][89a-fA-F]/.test(raw.slice(i, i + 3)));
          i++;
        } else if (c === first) {
          if (c === "'" && raw[i] === "'") { i++; continue; }
          const text = first === "'" ? raw.slice(start + 1, i - 1).replaceAll("''", "'") : JSON.parse(raw.slice(start, i));
          requirePlain(!/[\p{Cc}\p{Cs}]/u.test(text.replace(/[\n\t]/g, '')));
          return text;
        }
      }
      requirePlain(false);
    }
    requirePlain(first && !/[&*!?|>%@`#,\]}]/.test(first) && !/^[-:](?: |$)/.test(raw.slice(i, i + 2)));
    while (i < raw.length && !(i > 0 && raw[i] === '#' && raw[i - 1] === ' ')) {
      if (level > depth && /[\[\]{},]/.test(raw[i])) break;
      i++;
    }
    const text = raw.slice(start, i).trimEnd();
    if (columnZero) requirePlain(!/(?:---|\.\.\.)(?: |$)/.test(raw.slice(start, i + 1)));
    if (exactFields.has(field) && numberLike.test(text)) requirePlain(/^-?\d+(?:\.\d+)?$/.test(text));
    requirePlain(text && !/: |:$/.test(text) && (!words || word.test(text)));
    if (level > depth) requirePlain(text !== '+' && !/[?]|^[-:<]| ['"]/.test(text));
    return scalar(text);
  }
  const result = item(depth, role === 'word', key);
  spaces();
  requirePlain(i === raw.length || (raw[i] === '#' && raw[i - 1] === ' '));
  return result;
}

function plain(text) {
  const lines = text.split(/\r?\n/);
  let index = 0;
  function peek() {
    while (index < lines.length) {
      const line = lines[index];
      requirePlain(!/[\p{Cc}\p{Cs}]|[^\S ]/u.test(line));
      const body = line.trimStart();
      if (body && !body.startsWith('#')) return { body, indent: line.length - body.length };
      index++;
    }
    return { body: '', indent: -1 };
  }

  function script(owner, header, field) {
    let indent, blank = 0;
    const body = [];
    while (index < lines.length) {
      const line = lines[index], width = /^ */.exec(line)[0].length;
      if (width !== line.length) {
        if (width <= owner) break;
        if (indent === undefined) requirePlain(line[width] !== '\t');
        indent ??= width;
        requirePlain(width >= indent && blank <= indent);
      } else if (indent === undefined) blank = Math.max(blank, width);
      // Require uniform indentation for exact folded text, because Bun versions fold deeper lines differently.
      if (header[0] === '>' && exactFields.has(field) && indent !== undefined) requirePlain(width <= indent);
      requirePlain(!/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(line.replaceAll('\t', '')));
      index++;
      body.push(line.slice(indent ?? width));
    }
    if (index === lines.length && lines.at(-1) === '') body.pop();
    // Only literal blocks may start with a blank, because Bun versions fold it differently.
    requirePlain(indent !== undefined);
    requirePlain(header[0] !== '>' || (body[0] !== '' && !body.some(line => line.startsWith('\t'))));
    const parts = [];
    let previous = -1;
    for (const [i, line] of body.entries()) {
      if (!line) continue;
      const fold = header[0] === '>' && previous >= 0 && !/^[ \t]/.test(body[previous]) && !/^[ \t]/.test(line);
      const breaks = i - previous - (previous < 0 || fold ? 1 : 0);
      parts.push(fold && !breaks ? ' ' : '\n'.repeat(breaks), line);
      previous = i;
    }
    return parts.join('') + (header[1] === '-' ? '' : '\n');
  }

  function block(indent, depth, role) {
    requirePlain(depth <= 32);
    const list = dash.test(peek().body), result = list ? [] : Object.create(null);
    if (role === 'types' || role === 'steps') requirePlain(list);
    if (['root', 'jobs', 'job', 'review'].includes(role)) requirePlain(!list);
    while (true) {
      const line = peek();
      if (line.indent < indent || (list && !dash.test(line.body) && line.indent === indent)) break;
      requirePlain(line.indent === indent && dash.test(line.body) === list);
      let raw = line.body, key, bare;
      if (list) {
        raw = raw.slice(1).trimStart();
        if (keyPattern.test(raw) || dash.test(raw)) {
          requirePlain(role !== 'on' && role !== 'types');
          const column = lines[index].length - raw.length;
          lines[index] = ' '.repeat(column) + raw;
          result.push(block(column, depth + 1, 'other'));
          continue;
        }
      } else {
        const match = keyPattern.exec(raw);
        key = keyOf(match, result);
        bare = match[1];
        raw = raw.slice(match[0].length);
      }
      index++;
      const empty = !raw || raw.startsWith('#');
      let child = 'other';
      if (role === 'root' && ['on', 'jobs'].includes(key)) child = key;
      if (role === 'jobs') {
        requirePlain(bare && /^[A-Za-z_][\w-]*$/.test(key) && empty);
        child = 'job';
      }
      if (role === 'on' && !list) {
        requirePlain(bare && word.test(key));
        if (key === trigger) child = 'review';
      }
      if (list && (role === 'on' || role === 'types')) child = 'word';
      if (role === 'review' && key === 'types') child = 'types';
      if (role === 'job' && (key === 'name' || key === 'steps')) child = key;
      let part;
      if (empty) {
        const next = peek();
        const nested = next.indent > indent || (!list && next.indent === indent && dash.test(next.body));
        requirePlain(child !== 'word' && (nested ? child !== 'name' : !list));
        part = nested ? block(next.indent, depth + 1, child) : null;
      } else if (/^[|>]/.test(raw)) {
        requirePlain(child === 'other' && /^[|>]-?(?: +#.*| *)$/.test(raw));
        part = script(indent, raw, key);
      } else {
        requirePlain(child !== 'jobs' && (child !== 'review' || /^\{\}(?: +#.*| *)$/.test(raw)));
        const quoted = /^['"]/.test(raw), flow = /^[\[{]/.test(raw);
        if (child === 'name') requirePlain(!flow && !raw.includes('\\'));
        if (child === 'on' && !flow) child = 'word';
        if (child === 'types' || child === 'steps' || child === 'on') requirePlain(raw.startsWith('['));
        part = value(raw, depth + 1, child, key, indent === 0);
        if (child === 'name' && !quoted && typeof part === 'string'
          && /^(?:yes|no|on|off|y|n|true|false|null|[-+]?\.(?:inf|nan)|\d{4}-\d\d?-\d\d?(?:[T ].*)?)$/i.test(part)) result[uncertain] = true;
        if (child === 'other' && !quoted && !flow && !raw.includes(' #')) {
          const parts = [raw.trimEnd()];
          while (true) {
            const previous = index, next = peek();
            if (next.indent <= indent) break;
            requirePlain(lines.slice(previous, index).every(line => !line.includes('#')));
            requirePlain(!/: |: *$| #|^-(?: |$)|^[&*!?]/.test(next.body));
            parts.push('\n'.repeat(index - previous) || ' ', next.body.trimEnd());
            index++;
          }
          if (parts.length > 1) part = parts.join('');
        }
      }
      if (child === 'job' || child === 'jobs') requirePlain(mapping(part));
      if (child === 'types' || child === 'on' || child === 'word') {
        requirePlain(mapping(part) || (Array.isArray(part) ? part.every(x => typeof x === 'string') : typeof part === 'string'));
      }
      if (child === 'steps') {
        requirePlain(Array.isArray(part) && part.every(mapping));
        for (const step of part) for (const value of [step.name, step.run]) {
          requirePlain(value === null || typeof value !== 'object');
        }
      }
      if (list) result.push(part);
      else result[key] = part;
    }
    return result;
  }

  try {
    const first = peek();
    if (first.indent === 0 && /^---(?: +#.*| *)$/.test(first.body)) index++;
    const file = block(0, 1, 'root');
    requirePlain(index === lines.length && mapping(file.jobs) && !('text' in file));
    return file;
  } catch { return null; }
}

// Check every collection and key, but scalar coercion in unrelated fields such as env cannot decide a job.
function agrees(seen, parsed, field = '') {
  if (seen === parsed) return true;
  const container = item => item !== null && typeof item === 'object';
  if (!container(seen) && !container(parsed)) return !exactFields.has(field);
  if (!container(seen) || !container(parsed) || Array.isArray(seen) !== Array.isArray(parsed)) return false;
  const keys = Object.keys(seen), other = Object.keys(parsed);
  return keys.length === other.length && keys.every((key, i) => key === other[i] && agrees(seen[key], parsed[key], Array.isArray(seen) ? field : key));
}

// Check the whole commit's byte budget before scanning or parsing a single file.
// Only triggers, types, job ids, keys, names, step counts and run texts are checked against the parser.
// Do not rely on other values, because the parser can interpret them differently.
export function workflows(commit) {
  const entries = commit?.file?.object?.entries, files = new Map();
  if (!Array.isArray(entries)) return null;
  let total = 0;
  for (const entry of entries) {
    if (typeof entry?.name !== 'string' || !/^[^/\p{Cc}]+$/u.test(entry.name)) return null;
    if (!/\.ya?ml$/i.test(entry.name)) continue;
    const path = '.github/workflows/' + entry.name, blob = entry.object;
    if (files.has(path) || entry.type !== 'blob' || ![33188, 33261].includes(entry.mode) || blob?.isBinary !== false
      || blob.isTruncated !== false || typeof blob.text !== 'string' || typeof blob.oid !== 'string' || !/^[a-f0-9]{40}$/.test(blob.oid)) return null;
    const bytes = Buffer.byteLength(blob.text);
    total += bytes;
    if (bytes > 262144 || total > 2097152) return null;
    files.set(path, blob.text);
  }
  for (const [path, text] of files) {
    try {
      const file = plain(text);
      if (!file || !agrees(file, Bun.YAML.parse(text))) return null;
      files.set(path, { ...file, text });
    } catch { return null; }
  }
  return files;
}

function onlyReview(on) {
  if (!mapping(on)) return on === trigger || (Array.isArray(on) && on.length === 1 && on[0] === trigger);
  if (Object.keys(on).length !== 1 || !(trigger in on)) return false;
  const event = on[trigger];
  return event === null || (mapping(event) && (!('types' in event) || event.types.includes('submitted')));
}

const fold = text => text.replaceAll(' ', '').toLowerCase();
function jobMatch(id, job, context) {
  if (typeof context !== 'string' || context.length >= 100 || !/^[ -~]+$/.test(context)
    || context !== context.trim() || context.includes('${{') || context.includes('}}')) return 'possible';
  const name = 'name' in job ? job.name : id;
  if (job[uncertain] || typeof name !== 'string' || !name.trim()) return 'possible';
  if (name === context && !('strategy' in job) && !('uses' in job)) return 'literal';
  const stop = name.search(/\$\{\{|[^ -~]/);
  const certain = stop < 0 ? name : name.slice(0, stop);
  if (certain.length > 100 || certain.includes('}}')) return 'possible';
  const prefix = fold(certain), target = fold(context);
  if (stop >= 0) return target.startsWith(prefix) ? 'possible' : 'none';
  if (target === prefix || ('uses' in job && target.startsWith(prefix + '/'))
    || ('strategy' in job && target.startsWith(prefix + '('))) return 'possible';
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
    // Ignore one final newline, because Bun supplies it even when a block ends at EOF without one.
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
