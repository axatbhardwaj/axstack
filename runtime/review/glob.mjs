// Policy, scope and ticket patterns use the same path grammar. Node's
// path.matchesGlob skips dotfiles and differs on negation and Unicode.
// Keep possible code-point offsets instead of backtracking over user patterns.
const escapes = new Map([['n', '\n'], ['r', '\r'], ['t', '\t'], ['b', '\b']]);
function escaped(chars, i) {
  return escapes.get(chars[i]) ?? chars[i] ?? '\\';
}

function characterClass(chars, start) {
  let i = start + 1;
  const negative = chars[i] === '!' || chars[i] === '^';
  if (negative) i++;
  function read() {
    const char = chars[i++];
    return (char === '\\' ? escaped(chars, i++) : char).codePointAt(0);
  }
  const ranges = [];
  while (i < chars.length) {
    if (chars[i] === ']' && ranges.length) {
      return { end: i, test: char => {
        const point = char.codePointAt(0);
        return negative !== ranges.some(([lo, hi]) => point >= lo && point <= hi);
      } };
    }
    const lo = read();
    if (chars[i] === '-' && chars[i + 1] && chars[i + 1] !== ']') {
      i++;
      ranges.push([lo, read()]);
    } else ranges.push([lo, lo]);
  }
  return null;
}

function tokens(chars) {
  const root = [];
  let steps = root;
  const stack = [];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    const ext = '@?*+!'.includes(char) && chars[i + 1] === '(';
    if (char === '{' || ext) {
      const branch = [];
      stack.push({ parent: steps, kind: char, branches: [branch] });
      steps = branch;
      if (ext) i++;
      continue;
    }
    const group = stack.at(-1);
    if (group && char === (group.kind === '{' ? ',' : '|')) {
      steps = [];
      group.branches.push(steps);
      continue;
    }
    if (group && char === (group.kind === '{' ? '}' : ')')) {
      stack.pop();
      steps = group.parent;
      steps.push({ kind: group.kind, branches: group.branches });
      continue;
    }
    if (char === '*') {
      const start = i;
      while (chars[i + 1] === '*' && chars[i + 2] !== '(') i++;
      const recursive = i === start + 1 && (!steps.length || steps.at(-1) === '/')
        && (i + 1 === chars.length || chars[i + 1] === '/' || (group && '},|)'.includes(chars[i + 1])));
      steps.push(recursive ? 'all' : 'star');
      continue;
    }
    if (char === '?') {
      steps.push(c => c !== '/');
      continue;
    }
    if (char === '[') {
      const range = characterClass(chars, i);
      if (range) {
        steps.push(range.test);
        i = range.end;
        continue;
      }
    }
    const literal = char === '\\' && i + 1 < chars.length ? escaped(chars, ++i) : char;
    steps.push(literal === '/' ? '/' : c => c === literal);
  }
  // With no closing delimiter the opening characters are literal.
  while (stack.length) {
    const { parent, kind, branches } = stack.pop();
    const prefix = kind === '{' ? ['{'] : [kind, '('];
    for (const literal of prefix) parent.push(c => c === literal);
    for (const [index, branch] of branches.entries()) {
      if (index) parent.push(c => c === (kind === '{' ? ',' : '|'));
      for (const token of branch) parent.push(token);
    }
  }
  return root;
}

// Evaluate backwards. Every offset marks a suffix that matches all later tokens.
function wildcard(chars, ends, recursive) {
  const starts = new Set(ends);
  for (let i = chars.length - 1; i >= 0; i--) {
    if ((recursive || chars[i] !== '/') && starts.has(i + 1)) starts.add(i);
  }
  return starts;
}

function alternatives({ kind, branches }, chars, ends, directory) {
  const repeated = kind === '*' || kind === '+';
  const starts = new Set();
  let pending = ends;
  do {
    const fresh = new Set();
    for (const branch of branches) {
      for (const i of match(branch, chars, pending, directory)) {
        if (!starts.has(i)) fresh.add(i);
        starts.add(i);
      }
    }
    pending = fresh;
  } while (repeated && pending.size);
  if (kind === '!') {
    const allowed = wildcard(chars, ends, false);
    for (const i of starts) allowed.delete(i);
    return allowed;
  }
  if (kind === '*' || kind === '?') for (const i of ends) starts.add(i);
  return starts;
}

function match(steps, chars, ends, directory = false) {
  let offsets = ends;
  for (let n = steps.length - 1; n >= 0 && (offsets.size || directory); n--) {
    const step = steps[n];
    if (step === 'star' || step === 'all') {
      const starts = wildcard(chars, offsets, step === 'all');
      // A recursive wildcard followed by a slash can skip the whole directory.
      if (step === 'all' && directory) for (const i of directory) starts.add(i);
      offsets = starts;
    } else if (typeof step === 'object') {
      offsets = alternatives(step, chars, offsets, directory);
    } else {
      const next = new Set();
      for (const i of offsets) {
        if (i > 0 && (step === '/' ? chars[i - 1] === '/' : step(chars[i - 1]))) next.add(i - 1);
      }
      directory = step === '/' ? offsets : false;
      offsets = next;
      continue;
    }
    directory = false;
  }
  return offsets;
}

export function compileGlob(pattern) {
  let prefix = 0;
  while (pattern[prefix] === '!' && pattern[prefix + 1] !== '(') prefix++;
  const steps = tokens([...pattern.slice(prefix)]);
  return path => {
    const chars = [...path];
    return match(steps, chars, new Set([chars.length])).has(0) !== (prefix % 2 === 1);
  };
}

export const matchGlob = (pattern, path) => compileGlob(pattern)(path);
