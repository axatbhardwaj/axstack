import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, loadedReferences, requires } from './prose-contract.js';

// Structure check, not live loading proof. Every driver reads t3-runtime.md.
// A whole-file pointer there loads one moved reference for the readers its rule
// text names. Only rule text counts: the reason after ", because" or ", so that"
// and the link labels never name a reader. A negated or removed pointer loads
// nothing, and an anchored link to one section is not a whole-file pointer.
const dir = `${import.meta.dir}/../../skills/axstack/references`;
const runtime = () => readFileSync(`${dir}/t3-runtime.md`, 'utf8');
const moved = ['coordinator-runtime.md', 'recovery-procedure.md', 'fleet-legacy.md'];
const verb = /\b(?:read|load|consult|follow)\b/i;

const clauses = (text) => text.replace(/\s+/g, ' ').split(/[.!?;]\s+/);
// Drop each reason (as prose-contract.js marks it) but keep link destinations.
const stripReason = (sentence) => sentence.replace(/,\s+(?:because|so that)\s+[^,]*/gi, '');
// Reader alternatives of each positive whole-file pointer, keyed by destination.
function pointers(text) {
  const found = new Map();
  for (const sentence of clauses(text)) {
    for (const file of moved) {
      if (!loadedReferences(sentence).includes(file)) continue;
      const rule = stripReason(sentence).replace(/\[[^\]]*\]\(([^)]+)\)/g, '<$1>');
      const condition = rule.replace(new RegExp(`${verb.source}\\s+(?:the\\s+)?<${file.replace('.', '\\.')}>`, 'i'), '')
        .replace(/[\s,.]+$/, '').trim();
      const lead = condition.match(/^(?:as|when|for)\b\s*/i);
      const readers = lead ? condition.slice(lead[0].length).split(/\s*,\s*|\s+or\s+/)
        .map((part) => part.replace(/^(?:an?|the)\s+/i, '').trim()).filter(Boolean) : [];
      found.set(file, [...(found.get(file) ?? []), ...readers]);
    }
  }
  return found;
}

// Each reader is a concept set that must name one whole reader alternative.
const readers = {
  Coordinator: [/^coordinator$/i],
  'Stream Driver': [/^stream driver$/i],
  'participating project Driver': [/\bproject driver\b/i, /\blogical coordination\b/i],
  'recovery pass': [/\brecovery pass\b/i],
  'receiving owner of a recovery continuation': [/\breceiv\w*\b/i, /\brecovery continuation\b/i],
  'explicitly scoped legacy use': [/\bexplicitly scoped\b/i, /\blegacy use\b/i],
};
const expected = {
  'coordinator-runtime.md': ['Coordinator', 'Stream Driver', 'participating project Driver'],
  'recovery-procedure.md': ['recovery pass', 'receiving owner of a recovery continuation'],
  'fleet-legacy.md': ['explicitly scoped legacy use'],
};
const matches = (reader, alternative) => !/\band\b/i.test(alternative)
  && readers[reader].every((concept) => concept.test(alternative));
// Files a reader loads, plus a holdout for an ordinary single driver outside every condition.
const ordinary = (alternative) => /\b(?:ordinary|any|every|all|single)\b/i.test(alternative);
function loadsFor(reader, text = runtime()) {
  const loads = new Set();
  for (const [file, alternatives] of pointers(text)) {
    if (alternatives.some((alternative) => (reader ? matches(reader, alternative) : ordinary(alternative)))) loads.add(file);
  }
  return loads;
}
// A pointer admits exactly its expected readers and nothing else.
function exact(file, text = runtime()) {
  const alternatives = pointers(text).get(file) ?? [];
  const wanted = expected[file];
  return alternatives.length === wanted.length
    && wanted.every((reader) => alternatives.filter((alternative) => matches(reader, alternative)).length === 1);
}

test('an ordinary single driver loads none of the moved references', () => {
  expect([...loadsFor(null)]).toEqual([]);
});

for (const [file, wanted] of Object.entries(expected)) {
  test(`${file} is loaded by exactly its readers`, () => {
    expect(exact(file)).toBe(true);
    for (const reader of wanted) expect([...loadsFor(reader)], reader).toEqual([file]);
  });
}

// Each rule is a concept set read in one sentence of the loaded text, not exact wording.
const loadPath = (reader) => ['t3-runtime.md', ...(reader ? loadsFor(reader) : [])]
  .map((file) => readFileSync(`${dir}/${file}`, 'utf8')).join('\n\n');
const roles = {
  'every driver': [null, [
    [/\bDriver owns\b/i, /\bdelivery\b/i, /one project/i],
    [/\bWorker performs\b/i, /bounded task/i],
    [/local delegate_task/i, /cannot select/i, /another project/i],
    [/top-level thread launch/i, /\brequires\b/i, /explicit user request/i],
    [/\bdiagnoses\b/i, /stale reviews/i, /failing checks/i],
    [/ordinary status/i, /periodic status sweeps/i, /read-only/i],
    [/all workers/i, /dispatch locally/i],
  ]],
  Coordinator: ['Coordinator', [
    [/logical coordinator link/i, /\brecord\b/i, /parentThreadId/i],
    [/stream ledger/i, /progress\.md/i],
    [/user grant/i, /one Driver launch/i, /one stream/i],
    [/Coordinator places a Stream Driver/i, /linked worker/i],
    [/Coordinator orchestrates/i, /Driver rotation/i],
    [/old Coordinator confirms/i, /reserving claims/i],
  ]],
  'Stream Driver': ['Stream Driver', [
    [/each driver owns/i, /PR mutations/i, /watches/i],
    [/Stream Driver owns one immutable/i, /specRef/i],
    [/idle boundary/i, /stream-health/i],
    [/old Driver unwatch/i, /every PR/i],
  ]],
  'participating project Driver': ['participating project Driver', [
    [/acceptance handback/i, /binds the driver identity/i],
    [/each driver owns/i, /PR mutations/i, /watches/i],
  ]],
  'recovery pass': ['recovery pass', [
    [/\bread\b/i, /current owner record/i],
    [/diagnosis: none record/i, /eligible only/i, /idle owner/i],
    [/one bounded continuation/i, /condition key/i],
  ]],
  'receiving owner of a recovery continuation': ['receiving owner of a recovery continuation', [
    [/receiving owner/i, /independently revalidates/i],
  ]],
  'legacy fleet use': ['explicitly scoped legacy use', [
    [/child settings readback/i, /native task status/i],
    [/remote author coordinator/i, /DISABLED/],
    [/remote nonwriters/i, /delegate_task/i],
  ]],
};

for (const [name, [reader, rules]] of Object.entries(roles)) {
  test(`${name} load path reaches its runtime rules`, () => {
    const loaded = loadPath(reader);
    for (const concepts of rules) expect(requires(loaded, ...concepts), concepts.map(String).join(' ')).toBe(true);
  });
}

// Verb controls on the real pointer sentence: any load verb keeps the pointer, a
// removed or negated verb drops it, and its prose is mutation-checked on rule text.
const prose = {
  'coordinator-runtime.md': [[/Stream Driver/i, /logical coordination/i], [
    'Consult Coordinator runtime as a Coordinator, a Stream Driver or a participating project Driver in logical coordination, because no other role acts on it.',
    'As a Coordinator, a Stream Driver or a participating project Driver in logical coordination, load Coordinator runtime, so that other paths stay lean.',
  ]],
  'recovery-procedure.md': [[/recovery pass/i, /recovery continuation/i], [
    'Consult the recovery procedure when running a recovery pass or receiving a recovery continuation, because no other role acts on it.',
    'When running a recovery pass or receiving a recovery continuation, load the recovery procedure, so that other paths stay lean.',
  ]],
  'fleet-legacy.md': [[/explicitly scoped/i, /legacy use/i], [
    'For explicitly scoped legacy use, consult C3a, because intake never acts on it.',
    'Load C3a for explicitly scoped legacy use, so that intake stays lean.',
  ]],
};

for (const [file, [concepts, rewordings]] of Object.entries(prose)) {
  test(`the ${file} pointer keeps its readers under any load verb`, () => {
    const flat = runtime().replace(/\s+/g, ' ');
    const line = clauses(flat).find((sentence) => sentence.includes(`](${file})`) && verb.test(stripReason(sentence)));
    expect(line, file).toBeDefined();
    for (const paraphrase of ['read', 'consult', 'load', 'follow']) {
      expect(exact(file, flat.replace(line, line.replace(verb, paraphrase))), paraphrase).toBe(true);
    }
    expect(exact(file, flat.replace(line, ''))).toBe(false);
    const negated = line.replace(verb, 'never read');
    expect(negated).not.toBe(line);
    expect(exact(file, flat.replace(line, negated))).toBe(false);
    const all = [verb, ...concepts];
    for (const rewording of rewordings) {
      checkRule(flat, (value) => requires(value, ...all), rewording, [[verb, 'never read']], all);
    }
  });
}
