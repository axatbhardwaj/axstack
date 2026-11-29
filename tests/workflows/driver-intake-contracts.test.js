import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires } from './prose-contract.js';

const read = (path) => readFileSync(`${import.meta.dir}/../../${path}`, 'utf8').replaceAll('`', '').replace(/\s+/g, ' ');
const section = () => read('skills/axstack/references/fleet-dispatch.md').split('## Mixed driver selection')[1]?.split(' ## ')[0] ?? '';

const rules = [
  ['reserve', [/plain Neon Medium/i, /only when/i, /both/i, /five.hour/i, /weekly/i, /at least 50%/i, /otherwise/i, /unknown/i, /Opus 5\.5 High/i],
    'Bind plain Neon Medium only when both five-hour and weekly windows show at least 50% remaining, otherwise, including unknown, bind Opus 5.5 High.',
    [[/at least 50%/i, 'about 50%'], [/only when/i, 'even when']]],
  ['read entry', [/official/i, /agy -p "\/usage" --output-format json/, /capture time/i, /Gemini Models/i, /both raw remaining_fraction/i],
    'At intake run the official agy -p "/usage" --output-format json once, stamp the capture time and keep the Gemini Models group with both raw remaining_fraction values.',
    [[/both raw remaining_fraction/i, 'the rounded percentage']]],
  ['identity', [/same host/i, /binary/i, /oauth-personal/i, /caller label/i, /never establish/i, /serving account/i],
    'Same host, binary, oauth-personal or a caller label never establish the serving account.',
    [[/never establish/i, 'establish']], /never establish/i],
  ['unverified', [/without/i, /separately verified/i, /serving.account/i, /unknown/i, /percentages/i, /information/i, /Opus/i],
    'Without a separately verified serving-account ref the account is unknown, so the percentages are information only and Opus binds.',
    [[/separately verified/i, 'asserted']]],
  ['activation held', [/automatic Neon/i, /held until/i, /automaticNeon:true/i, /proof/i, /missing means false/i],
    'Automatic Neon stays held until reviewed config records automaticNeon:true with proof, and missing means false.',
    [[/held until/i, 'enabled before']]],
  ['pilot', [/one explicitly authorized pilot/i, /grantCitation/i, /proof/i, /worker dispatch/i, /receipt/i, /synthesis/i],
    'One explicitly authorized pilot start with a grantCitation can produce the proof: account-matched windows, effective Neon Medium, a worker dispatch, its receipt and a cited finding in synthesis.',
    [[/one explicitly authorized pilot/i, 'any start']]],
  ['explicit', [/explicit plain Neon/i, /overrides the reserve/i, /unknown quota/i],
    'Explicit plain Neon overrides the reserve, including unknown quota.', [[/overrides/i, 'yields to']]],
  ['manual', [/manual thread/i, /never launches/i, /explicit mismatch/i, /disallowed Google binding/i, /holds/i, /picker change/i],
    'A manual thread never launches: an explicit mismatch or disallowed Google binding holds with the exact picker change.',
    [[/never launches/i, 'launches']], /never launches/i],
  ['pinned', [/during a run/i, /pinned/i, /exhaustion/i, /pause/i, /resume on the same pin/i, /child identities/i],
    'During a run the driver stays pinned, and on confirmed exhaustion pause with child identities preserved and resume on the same pin.',
    [[/resume on the same pin/i, 'switch to another driver']]],
  ['per destination', [/each destination/i, /only its own observation/i, /missing observation/i, /Opus there/i],
    'Each destination uses only its own observation and catalog, so a missing observation binds Opus there.',
    [[/only its own observation/i, 'any host observation']]],
  ['plan binding', [/dispatch-plan/i, /plan-carried binding/i, /not the owner role model/i, /changed identity holds/i],
    'dispatch-plan binds and verifies the plan-carried binding, not the owner role model, and a changed identity holds.',
    [[/changed identity holds/i, 'changed identity proceeds']], /not the owner role model/i],
];

for (const [name, concepts, rewording, inversions, prohibition] of rules) {
  test(`mixed driver selection: ${name}`, () => {
    const accepts = prohibition ? (s) => prohibits(s, prohibition, ...concepts.filter((c) => c.source !== prohibition?.source))
      : (s) => requires(s, ...concepts);
    checkRule(section(), accepts, rewording, inversions, concepts.filter((c) => c.source !== prohibition?.source).slice(0, 2));
  });
}

test('mixed driver selection: no silent model switch on exhaustion or unavailable bindings', () => {
  const concepts = [/confirmed exhaustion/i, /unavailable/i, /unsupported binding/i, /hold/i, /switch models/i];
  checkRule(section(), (s) => prohibits(s, /never/i, ...concepts),
    'Confirmed exhaustion or an unavailable or unsupported binding holds the start with its cause, so the driver must never switch models.',
    [[/never/i, 'then']], concepts);
});

test('mixed driver selection leaves New Chat defaults and single-provider presets unchanged', () => {
  const concepts = [/global New Chat/i, /single-provider presets/i, /in-flight runs/i, /unchanged/i];
  checkRule(section(), (s) => requires(s, ...concepts),
    'Single-provider presets, in-flight runs and the global New Chat default stay unchanged.',
    [[/unchanged/i, 'switched']], concepts);
});

test('AGENTS.md authorizes driver-select only as a saved-observation fact helper', () => {
  const concepts = [/driver-select/, /saved observations only/i, /recommendation/i, /network/i, /state/i, /launch side effects/i];
  checkRule(read('AGENTS.md'), (s) => prohibits(s, /without/i, ...concepts),
    'The driver-select fact helper accepts saved observations only and emits a recommendation without network access, state or launch side effects.',
    [[/saved observations only/i, 'live reads']], concepts);
});

test('schema documents per-destination driverSelection and the activation switch', () => {
  const schema = read('skills/axstack/references/fleet-route-schema.md');
  const concepts = [/driverSelection/, /destinations/i, /usage/i, /identity/i, /exhaustion/i];
  checkRule(schema, (s) => requires(s, ...concepts),
    'driverSelection.destinations holds per-environment usage, identity and exhaustion.', [], concepts);
  checkRule(schema, (s) => requires(s, /config\.driverSelection/, /automaticNeon/, /missing = held/i),
    'config.driverSelection.automaticNeon activates automatic Neon, and missing = held.', [[/missing = held/i, 'missing = active']]);
});

const schema = () => read('skills/axstack/references/fleet-route-schema.md');
test('schema: driverSelection applies only to the mixed preset', () => {
  const concepts = [/driverSelection/, /only/i, /mixed preset/i, /single-provider/i, /legacy placement/i, /staffing/i];
  checkRule(schema(), (s) => requires(s, ...concepts),
    'driverSelection takes effect only for the mixed preset, so single-provider plans keep legacy placement and staffing.',
    [[/only/i, 'also outside']], concepts);
});

test('schema: a selected-local stay carries the origin pin without launch authority', () => {
  const concepts = [/selected-local/, /localDriver/, /origin/i, /pin/i, /staffing/i, /replay/i, /authority/i];
  checkRule(schema(), (s) => prohibits(s, /without/i, ...concepts),
    'A selected-local stay checks origin staffing on its pin and returns localDriver for a replayed local start without launch authority.',
    [[/without/i, 'with']], concepts);
});

test('schema: the destination account is reconciled immediately before launch from the same saved plan', () => {
  const concepts = [/immediately before/i, /launch/i, /refresh/i, /separately verified/i, /account/i,
    /same saved plan/i, /changed/i, /hold/i];
  checkRule(schema(), (s) => requires(s, ...concepts),
    'Refresh the separately verified destination account immediately before launch, launch from the same saved plan and hold when the account is changed, missing or stale.',
    [[/immediately before/i, 'after'], [/same saved plan/i, 'a recomputed plan']], concepts);
});
