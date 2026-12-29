import { expect, test } from 'bun:test';
// The independent parser checks the accepted subset in tests only. It never ships with the reader.
import { isAlias, parseAllDocuments, visit } from 'yaml';
import { readFileSync } from 'node:fs';
import { workflows } from '../../skills/axstack/scripts/workflow-triggers.js';
const policy = 'on:\n  pull_request_review:\n    types: [submitted]\njobs:\n  policy:\n    name: Policy\n    runs-on: linux\n';
const path = '.github/workflows/policy.yml';
function parse(text) {
  const object = { oid: 'd'.repeat(40), isBinary: false, isTruncated: false, text };
  const entries = [{ name: 'policy.yml', mode: 33188, type: 'blob', object }];
  return workflows({ file: { object: { entries } } });
}
const expression = `\${{ matrix.os }}`;
const on = policy.slice(0, policy.indexOf('jobs:')), jobs = policy.slice(on.length);

function* structures(limit) {
  const pick = picker(), spaces = n => ' '.repeat(n);
  const gap = () => pick(['', '', '', '\n', '\n# note', '\n' + spaces(pick([1, 4, 8, 12]))]);
  function node(n, depth = 0) {
    const pad = spaces(n + pick([1, 2, 4])), kind = pick(depth < 4 ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 3]);
    if (kind === 0) return pick(['', ' ', ' # note']);
    if (kind === 1) return ' ' + pick(['a', '1.0', 'null', '~', '"x"', '"\\uD83D\\uDE80"', '[]', '[[a], {b: c}]', 'a # c']);
    if (kind === 2) return pick([' 1.0', ' null', ' a']) + '\n' + pad + pick(['b', '|| c', "'q'", '1']);
    if (kind === 3) {
      let text = ' ' + pick(['|', '|-', '>', '>-', '> # note']) + gap();
      for (let j = pick([1, 2, 3, 4]); j; j--) text += '\n' + pick(['', pad, pad + ' ', pad + 'a', pad + ' b', pad + '# c', pad + '\ta']);
      return text;
    }
    const prefix = kind === 4 ? pick([pad, spaces(n)]) : pad;
    return Array.from({ length: pick([1, 2, 3]) }, (_, i) => gap() + '\n' + prefix +
      (kind === 4 ? pick(['-', '-', '- -', '- run:']) : 'k' + i + ':') + node(prefix.length, depth + 1)).join('');
  }
  for (let i = 0; i < limit; i++) {
    const source = pick([on, 'on: push\n', 'on:\n- push\n', 'on: [push, pull_request]\n']) + 'env:' + node(0) +
      gap() + '\njobs:\n  p:\n    ' + pick(['if:', 'name:', 'steps:', 'steps:\n      - run:']) + node(8) + gap() + pick(['', '\n', '\n\n']);
    yield source.replaceAll('\n', pick(['\n', '\n', '\n', '\r\n']));
  }
}
function facts(file) {
  const review = file.on?.pull_request_review;
  return [Object.keys(file), file.on, Object.keys(review ?? {}), review?.types,
    Object.entries(file.jobs).map(([id, value]) => [id, Object.keys(value), value.name,
      value.steps?.length, Array.isArray(value.steps) ? value.steps.map(step => [step?.name, step?.run]) : null])];
}
function reference(text) {
  const docs = parseAllDocuments(text, { uniqueKeys: true });
  const doc = docs[0];
  if (docs.length !== 1 || doc.errors.length || doc.warnings.length) throw Error('reference rejected');
  visit(doc, (_, node) => {
    if (node && (node.tag || node.anchor || isAlias(node))) throw Error('node property');
  });
  return facts(doc.toJS({ maxAliasCount: 0 }));
}
function picker() {
  let seed = Number(process.env.WORKFLOW_SEED ?? 7224);
  return list => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return list[(seed >>> 8) % list.length];
  };
}

function* punctuation(limit) {
  const pick = picker(), job = 'on: push\njobs:\n  p:\n    ', step = job + 'steps:\n      - ';
  const bits = [...'!"#$%&\'()*+,-./:;<=>?@[\\]^_{}~ ', '\x60', 'a', 'b', '1', '0', '...', '---', ': ', ' #',
    "''", '""', '\\"', '\\n', '\\u0041', '\\x41', expression, 'null', 'true', 'yes', '0x1', '0o7', '0b1',
    '.inf', '-.inf', '.nan', '1e3', '1E+3', '1.', '+1', '-1', '00', '1:2', 'NaN', 'Infinity', '.5', '1_0',
    '12:30', '2020-01-01', '<<', 'é', '🚀', 'on', '\\/', '\\ ', '\\0', '\\e', '\\_', '0-', '+.5', '1e3.5'];
  const word = () => Array.from({ length: pick([1, 2, 3, 4, 5]) }, () => pick(bits)).join('');
  const key = () => pick(['a', '1', 'a.b', '"x"', "'y'", 'yes', '1.0', '0x1', '-a', '.a', '/a', '_', '1e1', '2020-01-01', 'null']);
  const positions = ['x:\n- @\n- b', 'x: a\n  @', 'x:\n- a: @\n  b: c', 'x:\n  - @\n  - b', 'env:\n  A: @',
    'name: @', 'x: |\n  @', 'x: a # @\n# @'].map(prefix => prefix + '\n' + policy);
  positions.push(job + 'name: @', job + 'if: @', job + 'if: a\n      @', step + 'run: @', step + 'name: @\n        run: a',
    step + 'run: a\n          @', step + 'run: >-\n          @\n          b', step + 'run: a\n        with:\n          k: @',
    job + 'steps: [{run: @}]', 'on: @\n' + jobs, on.replace('[submitted]', '@') + jobs);
  for (let i = 0; i < limit; i++) {
    const value = pick([word(), '"' + word() + '"', "'" + word() + "'", '[' + word() + ', ' + word() + ']',
      '[' + word() + ']', '{a: ' + word() + '}', '{' + key() + ': ' + word() + ', d: ["' + word() + '", ' + word() + ']}',
      word() + ' # ' + word()]);
    yield pick([...positions, key() + ': @\n' + policy]).replaceAll('@', () => value) + '\n';
  }
}

function* altered(limit) {
  const pick = picker();
  const edits = ['q', '7', ' ', ' ', '_', 'Policy', 'word', 'x-', 'yes', '42', '\n', '\n  ', '# note', '🚀', '!', '!',
    '"', "'", '#', ' #', ' ', '  ', '|', '>', '|2', '[', ']', '{', '}', ': ', ',', '- ', '&a ', '*a',
    '!tag ', '\t', '\n', '\n  ', '\n---\n', '\u00a0', '\u2028', '\r', '\r\n', '? ', '<<: ', 'name: B\n    ', 'x', ''];
  let count = 0;
  function edit(source, i) {
    const insert = pick(edits);
    return source.slice(0, i) + insert + source.slice(i + (!insert || pick([false, true]) ? 1 : 0));
  }
  for (const file of ['ci.yml', 'publish.yml', 'registry-auth-check.yml']) {
    const text = readFileSync(import.meta.dir + '/../../.github/workflows/' + file, 'utf8');
    const stride = Math.max(1, Math.ceil(text.length / Math.ceil(limit / 30)));
    for (let i = 0; i < text.length && count < limit; i += stride) {
      const changed = edit(text, i);
      if (text !== changed) { yield changed; count++; }
    }
  }
  for (let i = 0; i < limit / 3 && count < limit; i++, count++) {
    const field = pick(['run', 'name', 'if']), header = pick(['|', '|-', '|+', '>', '>-', '>+']);
    const lines = ['first', ...Array.from({ length: pick([0, 1, 2, 3, 4, 5]) },
      () => pick(['next', '  deeper', '    deep', 'more', '', '# text', '\ttab', 'a: b']))];
    const end = pick(['', '\n', '\n\n', '\n\n\n', '\n    ', '\n\n      - run: next\n', '\n# comment\n']);
    yield policy + '    steps:\n      - ' + field + ': ' + header + '\n' +
      lines.map(line => line ? '          ' + line : pick(['', '    ', '          '])).join('\n') + end;
  }
  while (count < limit) {
    const eventText = pick([on, 'on: [push, pull_request]\n', 'on: pull_request_review\n', 'on:\n  - push\n', on.replace('[submitted]', '\n      - submitted')]);
    const name = pick(['Policy', '"Policy"', "'Policy'", 'Test (' + expression + ')', 'Other 🚀']);
    const run = pick(['echo ok', '"echo a"', "'echo a'", '|\n          one\n          two', '>-\n          a\n          b']);
    const prefix = pick(['', '--- # start\n', '# comment\n', 'name: Example\n']);
    const env = pick(['{A: [a, b]}', '{A: "x:y"}', '\n      A: one\n      B: two', '{a: {b: c}}']);
    const extra = pick(['', ' # note', '\n    if: first\n      and second']);
    const source = (prefix + eventText + 'jobs:\n  j' + count + ':\n    name: ' + name + extra +
      '\n    env: ' + env + '\n    steps:\n      - run: ' + run + '\n').replaceAll('\n', pick(['\n', '\r\n']));
    for (let i = 0; i <= source.length && count < limit; i++) {
      const changed = edit(source, i);
      if (source !== changed) { yield changed; count++; }
    }
  }
}

function compare(generate, limit) {
  const count = Number(limit ?? 3000), digest = new Bun.CryptoHasher('sha256');
  let accepted = 0, differences = 0, index = 0;
  const samples = [];
  for (const text of generate(count)) {
    const file = parse(text)?.get(path);
    index++;
    if (!file) continue;
    accepted++;
    const { text: original, ...workflowFile } = file;
    const actual = JSON.stringify(facts(workflowFile));
    digest.update(JSON.stringify([index, original, actual]));
    try {
      if (actual !== JSON.stringify(reference(text))) throw Error('different facts');
    } catch (error) {
      differences++;
      if (samples.length < 8) samples.push([text, error.message]);
    }
  }
  console.log(JSON.stringify({ count, accepted, differences, digest: digest.digest('hex'), samples }));
  expect(accepted).toBeGreaterThan(count / 10);
  expect(differences).toBe(0);
}
test('independent reader agrees on altered files', () => compare(altered, process.env.WORKFLOW_CASES), 300000);
test('independent reader agrees on punctuation', () => compare(punctuation, process.env.WORKFLOW_SOUP), 300000);
test('independent reader agrees on structures', () => compare(structures, process.env.WORKFLOW_SHAPES), 300000);
