import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { checkRule, loadedReferences, requires, sentences } from './prose-contract.js';

// Structure check, not live loading proof: every driver reads t3-runtime.md;
// a Coordinator, Stream Driver, recovery pass or legacy fleet user also reads
// the same-directory references that a positive load directive naming that role
// links. Selection uses the link destination and any load verb; a negated
// directive loads nothing.
const dir = `${import.meta.dir}/../../skills/axstack/references`;
const runtime = () => readFileSync(`${dir}/t3-runtime.md`, 'utf8');

const clauses = (text) => text.replace(/\s+/g, ' ').split(/[.!?;]\s+/);
// Sentences that name the role and positively load the file through a link.
const loaders = (role, text, file) => clauses(text).filter((sentence) => role.test(sentence)
  && loadedReferences(sentence).some((link) => link.split('#')[0] === file));
function loadedFiles(role, text = runtime()) {
  const files = new Set(['t3-runtime.md']);
  if (!role) return files;
  for (const sentence of clauses(text).filter((s) => role.test(s))) {
    for (const link of loadedReferences(sentence)) {
      const file = link.split('#')[0];
      if (/^[a-z0-9-]+\.md$/.test(file) && existsSync(`${dir}/${file}`)) files.add(file);
    }
  }
  return files;
}
const loadPath = (role) => [...loadedFiles(role)].map((file) => readFileSync(`${dir}/${file}`, 'utf8')).join('\n\n');

// Each rule is a concept set read in one sentence of the loaded text, not exact wording.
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
  Coordinator: [/\bCoordinator\b/, [
    [/logical coordinator link/i, /\brecord\b/i, /parentThreadId/i],
    [/stream ledger/i, /progress\.md/i],
    [/user grant/i, /one Driver launch/i, /one stream/i],
    [/Coordinator places a Stream Driver/i, /linked worker/i],
    [/Coordinator orchestrates/i, /Driver rotation/i],
    [/old Coordinator confirms/i, /reserving claims/i],
  ]],
  'Stream Driver': [/\bStream Driver\b/, [
    [/each driver owns/i, /PR mutations/i, /watches/i],
    [/Stream Driver owns one immutable/i, /specRef/i],
    [/idle boundary/i, /stream-health/i],
    [/old Driver unwatch/i, /every PR/i],
  ]],
  'recovery pass': [/\brecovery pass\b/i, [
    [/\bread\b/i, /current owner record/i],
    [/diagnosis: none record/i, /eligible only/i, /idle owner/i],
    [/one bounded continuation/i, /condition key/i],
  ]],
  'legacy fleet use': [/\blegacy\b/i, [
    [/child settings readback/i, /native task status/i],
    [/remote author coordinator/i, /DISABLED/],
    [/remote nonwriters/i, /delegate_task/i],
  ]],
};

for (const [name, [role, rules]] of Object.entries(roles)) {
  test(`${name} load path reaches its runtime rules`, () => {
    const loaded = loadPath(role);
    for (const concepts of rules) expect(requires(loaded, ...concepts), concepts.map(String).join(' ')).toBe(true);
  });
}

// Each pointer is selected by its link destination under any load verb, and a
// removed or negated pointer loads nothing; its prose is also mutation-checked.
const pointers = [
  ['coordinator-runtime.md', /\bCoordinator\b/, /Coordinator runtime/i, /Stream Driver/i, [
    'Consult Coordinator runtime as a Coordinator or a Stream Driver, because no other role acts on it.',
    'As a Coordinator or a Stream Driver, load Coordinator runtime, so that their rules stay out of other paths.',
  ]],
  ['recovery-procedure.md', /\brecovery pass\b/i, /recovery procedure/i, /recovery pass/i, [
    'Consult the recovery procedure as a recovery pass, because no other role acts on it.',
    'As a recovery pass, load the recovery procedure, so that other roles skip it.',
  ]],
  ['fleet-legacy.md', /\blegacy\b/i, /\bC3a\b/, /legacy use/i, [
    'For explicitly scoped legacy use, consult C3a, because intake never acts on it.',
    'Load C3a for explicitly scoped legacy use, so that intake stays lean.',
  ]],
];
const verb = /\b(?:read|load|consult|follow)\b/i;

for (const [file, role, label, reader, rewordings] of pointers) {
  test(`the ${file} pointer selects by destination under any load verb`, () => {
    const text = runtime();
    const line = clauses(text).find((s) => s.includes(`](${file})`) && verb.test(s));
    expect(line, file).toBeDefined();
    expect(loaders(role, text, file)).toContain(line);
    const flat = text.replace(/\s+/g, ' ');
    const others = loaders(role, text, file).length - 1;
    for (const paraphrase of ['read', 'consult', 'load', 'follow']) {
      const varied = line.replace(verb, paraphrase);
      expect(loaders(role, flat.replace(line, varied), file), paraphrase).toContain(varied);
    }
    expect(loaders(role, flat.replace(line, ''), file)).toHaveLength(others);
    const negated = line.replace(verb, 'never read');
    expect(negated).not.toBe(line);
    expect(loaders(role, flat.replace(line, negated), file)).toHaveLength(others);
    const concepts = [verb, label, reader];
    for (const rewording of rewordings) {
      checkRule(sentences(text).join('. '), (value) => requires(value, ...concepts), rewording,
        [[verb, 'never read']], concepts);
    }
  });
}
