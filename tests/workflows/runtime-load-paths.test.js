import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { requires } from './prose-contract.js';

// Structure check, not live loading proof: every driver reads t3-runtime.md;
// a Coordinator, Stream Driver, recovery pass or legacy fleet user also reads
// the same-directory references that a read directive naming that role links.
const dir = `${import.meta.dir}/../../skills/axstack/references`;
const plain = (text) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ');

function loadPath(role) {
  const runtime = readFileSync(`${dir}/t3-runtime.md`, 'utf8');
  const files = new Set(['t3-runtime.md']);
  if (role) {
    for (const sentence of runtime.replace(/\s+/g, ' ').split(/[.!?;]\s+/)) {
      if (!role.test(sentence) || !requires(sentence, /\b(?:read|follow)\b/i)) continue;
      for (const [, file] of sentence.matchAll(/\]\(([a-z0-9-]+\.md)(?:#[^)]*)?\)/g)) {
        if (existsSync(`${dir}/${file}`)) files.add(file);
      }
    }
  }
  return [...files].map((file) => plain(readFileSync(`${dir}/${file}`, 'utf8'))).join(' ');
}

const roles = {
  'every driver': [null, [
    'A Driver owns delivery within one project',
    'A Worker performs a bounded task for a Driver',
    'A local delegate_task cannot select another project',
    'Every top-level thread launch requires an explicit user request',
    'The Driver diagnoses stale reviews, failing checks and relevant upstream fixes',
    'Ordinary status and periodic status sweeps remain read-only',
    'At a new task\'s intake, use one `fleet-route.js plan` decision',
    'never start a second driver while the first may exist',
  ]],
  Coordinator: [/\bCoordinator\b/, [
    'Record the logical coordinator link separately from native parentThreadId',
    'Its `## Stream ledger` lives in `progress.md`',
    'Each user grant authorizes exactly one Driver launch for one stream',
    'A Coordinator places a Stream Driver on a linked worker only through these steps',
    'The Coordinator orchestrates every Driver rotation',
    'The old Coordinator confirms zero reserving claims',
  ]],
  'Stream Driver': [/\bStream Driver\b/, [
    'Each driver owns its own PR mutations, merges and watches',
    'Each Stream Driver owns one immutable `specRef`',
    'At each idle boundary the Driver runs `envelope.js stream-health',
    'The Driver checks `stream-health`, confirms zero unfulfilled outbound requests',
  ]],
  'recovery pass': [/\brecovery pass\b/i, [
    'Match exact owner host/environment/thread and accepted ownership',
    'A diagnosis: none record is eligible only for an idle owner',
    'Send one bounded continuation with its condition key',
  ]],
  'legacy fleet use': [/\blegacy\b/i, [
    'Child settings readback uses native task status and thread reads',
    'The remote author coordinator remains DISABLED',
    'Remote nonwriters use native `delegate_task`',
  ]],
};

for (const [name, [role, rules]] of Object.entries(roles)) {
  test(`${name} load path reaches its runtime rules`, () => {
    const loaded = loadPath(role);
    for (const rule of rules) expect(loaded.includes(rule), rule).toBe(true);
  });
}
