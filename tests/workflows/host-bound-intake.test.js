import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { exactIntakeCases } from './intake-gate.js';
import { checkRule, prohibits, requires, ruleText, sentences } from './prose-contract.js';

const intakeBoundary = () => readFileSync(
  `${import.meta.dir}/../../skills/axstack/references/fleet-dispatch.md`, 'utf8',
).split('## Intake boundary (CR-3)')[1].split('\n## ')[0].replaceAll('`', '').replace(/\s+/g, ' ');

test('fleet intake routes tasks needing resources exclusive to another host', () => {
  const concepts = [/needs?|requires?/i, /only another fleet host has|exclusive to another fleet host/i,
    /route/i, /whole task/i, /at intake/i, /fleet-route\.js plan/];
  checkRule(intakeBoundary(), (s) => requires(s, ...concepts),
    'For resources exclusive to another fleet host that a task requires, route the whole task at intake with fleet-route.js plan.',
    [[/route the whole task/i, 'skip the whole task']], concepts);
});

test('fleet cross-host launches allow only the single intake hand-off or one Coordinator stream placement', () => {
  const concepts = [/cross.host/i, /t3_thread_launch/, /only/i, /(one|single) intake hand.off/i,
    /(?:one|a single) Coordinator stream placement/i, /remote workers/i, /subagents/i, /failure replacements/i];
  checkRule(intakeBoundary(), (s) => prohibits(s, /never/i, ...concepts),
    'Only that single intake hand-off or a single Coordinator stream placement uses cross-host t3_thread_launch, never for remote workers, failure replacements or subagents.',
    [[/only/i, 'also'], [/never/i, 'including'], [/(?:one|a single) Coordinator stream placement/i, 'any Coordinator launch']], concepts);
});

test('a host-bound task whose plan stays local holds and names the needed host', () => {
  const concepts = [/host.bound task/i, /plan/i, /stays local/i, /hold/i,
    /name/i, /needed host/i, /user/i];
  checkRule(intakeBoundary(), (s) => requires(s, ...concepts),
    'For a host-bound task whose plan stays local, name the needed host to the user and hold.',
    [[/\bhold\b/i, 'continue'], [/name the needed host/i, 'conceal the needed host']], concepts);
});

test('fleet intake stays local and reads the fleet references only in three cases', () => {
  // Rule text only (R-REASON): any load verb, the exact three cases and two rewordings.
  const verb = /\b(?:reads?|loads?|consults?|follows?)\b/i;
  const rule = [/at intake/i, /stays on this host/i, verb, /this file/i, /fleet-route-schema\.md/i, /\bonly (?:when|if)\b/i];
  const accepts = (text) => sentences(text).some((clause) => requires(clause, ...rule) && exactIntakeCases(ruleText(clause)));
  for (const rewording of [
    'At intake the driver stays on this host and reads this file and fleet-route-schema.md only when intakeRouting: true is set, the user named another host or the task needs a resource only another fleet host has, because no other case can move the task.',
    'At intake the driver stays on this host and consults this file and fleet-route-schema.md only if the task needs a device only another fleet host has, the user named another host or intakeRouting: true is set, so that local tasks skip both files.',
  ]) checkRule(intakeBoundary(), accepts, rewording, [[/\bonly (?:when|if)\b/i, 'unless'], [/stays on this host/i, 'leaves this host']], rule);
});
