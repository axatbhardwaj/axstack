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
// are outside the outline, so metadata also checks the job log.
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
  return event === null || (mapping(event) && (!('types' in event) || (Array.isArray(event.types) && event.types.includes('submitted'))));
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
  if (typeof name !== 'string' || !normalName(name) || [...context].length >= 100) return 'possible';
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
// Checks posted through the API are invisible here.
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

function environmentName(name) {
  if (!/^[A-Za-z_]\w*$/.test(name)) return false;
  const key = name.toUpperCase();
  if (['GH_TOKEN', 'GH_REPO', 'GH_HOST', 'GITHUB_TOKEN'].includes(key)) return true;
  return !/^(?:BASH|SHELL|LD_|DYLD_|XDG_|GIT_|ACTIONS_|RUNNER_|GH_|GITHUB_)/.test(key)
    && !/^(?:PS\d|ENV|PATH|IFS|CDPATH|GLOBIGNORE|HOME|GCONV_PATH|LOCPATH|PAGER|BROWSER|EDITOR|VISUAL)$/.test(key);
}

function commands(source) {
  if (/[\r\x60]/.test(source)) return null;
  const dollar = /\$(?:\\\n)*(?:\(|\{(?:\\\n)*[A-Za-z_](?:\w|\\\n)*\}|[A-Za-z_]\w*)/;
  const other = /\\\n|'[^']*'|&(?:\\\n)*&|\|(?:\\\n)*\||>(?:\\\n)* ?|./;
  const tokens = new RegExp(dollar.source + '|' + other.source, 'gs');
  const blocked = /GITHUB_(?:ENV|PATH|STEP_SUMMARY)|\b(?:BASH_ENV|ENV|PATH|LD_PRELOAD|PAGER|GH_PAGER|BROWSER)\b|tarball|zipball|\/archive/i;
  const operand = value => /^(?:"[^"]*"|'[^']*'|[^"'\x24]+)$/.test(value);
  let api = false;
  function list(nested) {
    const flow = [];
    let words = [], word = '', quoted = false, redirect = '', pending = false, sink = false, seen = false;
    for (;;) {
      let t = tokens.lastIndex === source.length ? '' : tokens.exec(source)[0];
      if (t === '\\\n') continue;
      if (!t.startsWith("'")) t = t.replaceAll('\\\n', '');
      if (t === '$(') {
        if (!list(true)) return false;
        word += '$()';
        continue;
      }
      if (t === '"') { quoted = !quoted; word += t; continue; }
      if (t === '$' || t === '\\' || t === "'" || (quoted && (!t || t.startsWith("'") || t === '\n'))) return false;
      if (quoted) { word += t; continue; }
      if (t === '#' && !word) {
        const newline = source.indexOf('\n', tokens.lastIndex);
        tokens.lastIndex = newline < 0 ? source.length : newline;
        continue;
      }
      if (['&', '<', '('].includes(t) || (['{', '}'].includes(t) && (word || words.length))) return false;
      const operator = ['|', '&&', '||'].includes(t), end = !t || t === ')';
      if (!operator && !end && !['\n', ';', ' ', '\t', '>', '> '].includes(t)) { word += t; continue; }
      if (redirect === 'target') {
        if (word !== '/dev/null') return false;
        redirect = 'done';
      } else if (word) {
        if (blocked.test(word.replace(/['"]/g, '')) && !(sink && word === '"$GITHUB_STEP_SUMMARY"')) return false;
        words.push(word);
      }
      if (t.startsWith('>')) {
        if (redirect || !words.length || /^\d+$/.test(word)) return false;
        redirect = 'target';
      }
      word = '';
      if (t === ' ' || t === '\t' || t.startsWith('>')) continue;
      const first = words[0];
      if (!words.length && t === '\n') continue;
      if (pending && (!words.length || ['then', 'elif', 'else', 'fi', 'do', 'done', '}'].includes(first))) return false;
      if (flow.at(-1) === 'do' && first !== 'do') return false;
      while (['{', 'if', 'then', 'elif', 'else', 'do'].includes(words[0])) {
        const key = words.shift(), state = flow.at(-1);
        if (sink || (key === '{' && (nested || flow.length))) return false;
        if (key === '{' || key === 'if') flow.push(key === '{' ? '}' : 'then');
        else {
          if (!seen || (['elif', 'else'].includes(key) ? state !== 'fi' : state !== key)) return false;
          flow[flow.length - 1] = key === 'then' ? 'fi' : key === 'elif' ? 'then' : key === 'else' ? 'end' : 'done';
        }
        seen = false;
      }
      const top = flow.at(-1);
      const [cmd, a, b, c, d] = words, count = words.length;
      if (redirect && !['gh', 'jq', 'echo', 'tee'].includes(cmd)) return false;
      if (sink) {
        if (count !== 3 || cmd !== 'tee' || a !== '-a' || b !== '"$GITHUB_STEP_SUMMARY"') return false;
        sink = false;
      } else if (!count) {
        if (operator || t === ';' || (first && end)) return false;
      } else if (['fi', 'done', '}'].includes(cmd)) {
        if (!seen || count !== 1 || flow.pop() !== (cmd === 'fi' && top === 'end' ? 'end' : cmd)) return false;
        if (cmd === '}' && t !== '|') return false;
        sink = cmd === '}';
      } else if (cmd === 'for') {
        if (operator || count < 4 || !environmentName(a) || b !== 'in') return false;
        flow.push('do');
      } else if (cmd === '[') {
        if (!(count === 4 && ['-n', '-z'].includes(a) && operand(b) && c === ']')
          && !(count === 5 && operand(a) && ['=', '!='].includes(b) && operand(c) && d === ']')) return false;
      } else if (cmd === 'gh' && a === 'api' && count >= 3) api = true;
      else if (!['jq', 'echo'].includes(cmd) && !(count === 3 && cmd === 'set' && a === '-euo' && b === 'pipefail')
        && !words.every(value => value.includes('=') && environmentName(value.split('=', 1)[0]))) return false;
      if (count) seen = true;
      if (end) return nested === (t === ')') && !flow.length && !sink && (!nested || seen);
      words = [];
      redirect = '';
      pending = operator;
    }
  }
  return list(false) ? api : null;
}

const color = new RegExp('\x1b' + String.raw`\[[\d;]*m`, 'g');
const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z /;
const announcement = phase => `A job ${phase} hook has been configured by the self-hosted runner administrator`;

function matchesLog(log, name, scripts) {
  if (typeof log !== 'string' || /Download(?:ing)? action|HEAD is now at|Syncing repository|Cloning into|\bgit checkout\b/i.test(log)) return false;
  const raw = log.replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/);
  const lines = raw.map(line => line.replace(stamp, '').replace(color, ''));
  const start = lines.indexOf('Complete job name: ' + name), end = lines.indexOf('Cleaning up orphan processes');
  if (!stamp.test(raw[0]) || !/^Current runner version: '[^']+'$/.test(lines[0]) || start < 0 || end <= start
    || !stamp.test(raw[end]) || !raw.slice(end + 1).every(line => stamp.test(line) && /^Terminate orphan process\b/.test(line.replace(stamp, '')))) return false;
  let step = 0, started = false, completed = false;
  for (const [i, line] of lines.entries()) {
    if (!line.startsWith('##[group]Run ')) continue;
    const stop = lines.indexOf('##[endgroup]', i + 1);
    if (i <= start || stop < 0 || stop >= end || completed) return false;
    const body = lines.slice(i + 1, stop), shell = body.findIndex(value => value.startsWith('shell: '));
    if (shell < 0 || (body.length > shell + 1 && (body[shell + 1] !== 'env:' || !body.slice(shell + 2).every(value => value.startsWith('  '))))) return false;
    const title = line.slice('##[group]Run '.length);
    if (shell === 0 && /^'\/[^']+'$/.test(title)) {
      if (lines[i - 1] === announcement('started') && !started && !step) started = true;
      else if (lines[i - 1] === announcement('completed') && step === scripts.length) completed = true;
      else return false;
    } else {
      if (!['shell: /usr/bin/bash -e {0}', 'shell: /bin/bash -e {0}'].includes(body[shell])) return false;
      for (const entry of body.slice(shell + 2)) {
        const match = /^ {2}(\w+):(?: .*)?$/.exec(entry);
        if (!match || !environmentName(match[1])) return false;
      }
      const script = scripts[step++];
      if (!script || title !== script.split('\n')[0] || body.slice(0, shell).join('\n') !== script) return false;
    }
  }
  return step === scripts.length;
}

// Needs a file from workflows. Confirms no other program ran in the visible steps.
// API calls can still write to GitHub, including merging, dispatching workflows and creating checks.
export function metadata(file, job, log) {
  if (typeof job?.name !== 'string') return false;
  let executed;
  for (const [id, value] of Object.entries(file.jobs)) {
    const match = jobMatch(id, value, job.name);
    if (match === 'none') continue;
    if (executed || match !== 'literal') return false;
    executed = value;
  }
  const steps = executed?.steps;
  if (!Array.isArray(steps) || steps.some(step => !mapping(step) || typeof step.run !== 'string')) return false;
  for (const scope of [file, executed, ...steps]) {
    if (['uses', 'shell', 'container', 'services', 'defaults', 'strategy'].some(key => key in scope)
      || ('env' in scope && (!mapping(scope.env) || !Object.keys(scope.env).every(environmentName)))) return false;
  }
  const scripts = steps.map(step => step.run.replace(/\r?\n$/, '')), calls = scripts.map(commands);
  return calls.includes(true) && !calls.includes(null) && matchesLog(log, job.name, scripts);
}
