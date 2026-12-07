import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires, sentences } from './prose-contract.js';

const denied = /\b(?:no|not|never|skip|avoid\w*|optional|may)\b/i;

const source = (name = 'fleet-dispatch.md') => readFileSync(`${import.meta.dir}/../../skills/axstack/references/${name}`, 'utf8')
  .replaceAll('`', '').replace(/\s+/g, ' ');
const rules = [
  ['intake only', [/only/i, /new user.started/i, /before/i, /first.*dispatch/i],
    'Route only new user-started tasks at intake before the first worker dispatch.'],
  ['scheduled exclusion', [/scheduled/i, /status/i, /follow.up/i, /stay local/i],
    'Scheduled work, status requests and follow-up work must stay local.'],
  ['explicit named host (pilot)', [/must/i, /explicit named host/i, /pilot/i, /placement request/i],
    'The driver must honor the placement request for an explicit named host (pilot).'],
  ['once', [/must/i, /routed marker/i, /prevent/i, /second routing/i, /mid.task/i],
    'The driver must use the routed marker to prevent second routing and mid-task hand-off.'],
  ['support', [/must/i, /write/i, /support/i, /launching host/i, /provider/i, /named.host pilot/i, /outcome/i],
    'The driver must write support per launching host and provider from the named-host pilot outcome.'],
  ['clone', [/must/i, /clone/i, /through T3/i, /missing/i, /failed clone/i, /ineligible/i],
    'The driver must clone a missing repo through T3 and a failed clone makes the host ineligible.'],
  ['project create', [/must/i, /existing,? unregistered destination checkout/i, /fully paginated t3_project_list/i,
    /t3_project_create/, /explicit workspaceRoot/i, /verified git origin/i, /directory creation disabled/i],
  'For an existing, unregistered destination checkout, after a fully paginated t3_project_list the driver must call t3_project_create with an explicit workspaceRoot, a verified git origin and directory creation disabled.'],
  ['project readback', [/must/i, /re-?reads?/i, /paginated t3_project_list/i, /t3_project_read/, /reuses?/i,
    /exact matching project/i, /concurrent create/i, /lost reply/i],
  'The driver must then re-read the paginated t3_project_list and t3_project_read, and must reuse the exact matching project after a concurrent create or a lost reply.'],
  ['acceptance only', [/must/i, /first run/i, /only/i, /acceptance/i, /AXSTACK-ACCEPT/i, /AXSTACK-HANDBACK/i],
    'The destination first run must check only acceptance and end with exactly AXSTACK-ACCEPT or AXSTACK-HANDBACK <reason>.'],
  ['origin ownership', [/must/i, /origin/i, /owns/i, /until/i, /accept/i],
    'The origin must remain the owner and owns the task until the destination accepts.'],
  ['accept before proceed', [/only after/i, /AXSTACK-ACCEPT/i, /link/i, /one proceed/i, /clientRequestId/i, /stop/i],
    'Only after AXSTACK-ACCEPT, record the destination link, send one proceed with a stable clientRequestId and stop origin execution.'],
  ['wait next', [/must/i, /acceptance/i, /proceed/i, /wait/i, /next/i, /hold/i, /active/i, /unconfirmed/i],
    'Both acceptance and proceed waits must follow the wait tool next and hold while active or unconfirmed.'],
  ['no call', [/must/i, /no launch call/i, /unsupported/i, /no eligible/i, /pre.launch/i, /stay local/i],
    'With no launch call because of unsupported runtime, no eligible host or pre-launch failure, the origin must stay local.'],
  ['handback', [/must/i, /AXSTACK-HANDBACK/i, /continue locally/i],
    'After AXSTACK-HANDBACK the origin must continue locally.'],
  ['handback terminates routing', [/hand.back/i, /terminal/i, /routed marker/i, /do not try another destination/i],
    'Hand-back is terminal for routing, preserve the routed marker and do not try another destination.'],
  ['zero matches holds', [/zero matches/i, /after a launch call/i, /holds?/i],
    'Zero matches after a launch call require a hold.'],
  ['retry', [/must/i, /error/i, /lost.*reply/i, /retry once/i, /same clientRequestId/i],
    'On error or a lost launch reply, the origin must retry once with the same clientRequestId.'],
  ['search all', [/must/i, /launch key/i, /fully paginated/i, /includeSubagents:true/i, /destination/i],
    'The origin must search the destination by launch key using fully paginated t3_thread_list with includeSubagents:true.'],
  ['verified match', [/must/i, /one verified match/i, /wait/i, /first run/i],
    'For one verified match the origin must wait for its first run.'],
  ['ambiguity hold', [/must hold/i, /multiple matches/i, /incomplete listing/i, /readback mismatch/i, /never starts/i, /silent first run/i, /exactly one marker/i],
    'The origin must hold for multiple matches, incomplete listing, readback mismatch, a run that never starts or a silent first run without exactly one marker.'],
  ['switch', [/must/i, /intakeRouting/i, /only/i, /automatic decision/i, /missing.*false/i],
    'intakeRouting must gate only the automatic decision, with missing meaning false.'],
];

for (const name of ['fleet-dispatch.md', 'fleet-route-schema.md', 'fleet-verification.md']) {
  test(`${name}: pilot success records the launching host and provider with evidence`, () => {
    const concepts = [/success/i, /driver/i, /must/i, /write/i, /support record/i,
      /launching host/i, /provider/i, /fleet-routing\.json/i, /evidence/i];
    const accepts = (value) => sentences(value).some((s) => concepts.every((c) => c.test(s)) && !denied.test(s));
    checkRule(source(name), accepts,
      'After pilot success the driver must write a support record in fleet-routing.json for the launching host and provider, with evidence.',
      [[/must/i, 'skip']], concepts);
  });
  test(`${name}: pilot failure removes the destination without writing support`, () => {
    const concepts = [/fail/i, /driver/i, /must/i, /remove/i, /named destination host/i,
      /pool list/i, /write no support record/i];
    const accepts = (value) => sentences(value).some((s) => concepts.every((c) => c.test(s))
      && !denied.test(s.replace(/write no support record/i, 'condition')));
    checkRule(source(name), accepts,
      'If the pilot fails, the driver must remove the named destination host from the pool list and write no support record.',
      [[/must/i, 'skip'], [/write no support record/i, 'write a support record']], concepts);
  });
}

test('runtime names the pilot support-record exemption', () => {
  const concepts = [/explicit named host/i, /pilot/i, /needs no support record/i];
  const accepts = (value) => sentences(value).some((s) => concepts.every((c) => c.test(s))
    && !denied.test(s.replace(/needs no support record/i, 'condition')));
  checkRule(source('t3-runtime.md'), accepts,
    'An explicit named host (pilot) needs no support record.',
    [[/needs no support record/i, 'requires a support record']], concepts);
});

for (const [name, concepts, equivalent] of rules) test(`intake semantic contract: ${name}`, () => {
  const accepts = (value) => sentences(value).some((s) => concepts.every((c) => c.test(s))
    && !denied.test(s.replace(/no launch call|no eligible host|never starts|without exactly one marker|do not try another destination/gi, 'condition')));
  const inversion = name === 'handback terminates routing' ? [/do not try/i, 'may try']
    : name === 'zero matches holds' ? [/hold/i, 'skip'] : [/must|only/i, 'skip'];
  checkRule(source(), accepts, equivalent, [inversion], concepts);
});

for (const [name, concepts, equivalent] of [
  ['one driver', [/never/i, /second driver/i, /first may exist/i], 'Never start a second driver while the first may exist.'],
  ['inside task local', [/never/i, /per.dispatch routing/i, /inside/i, /task/i], 'Never require per-dispatch routing inside a task; all workers stay local.'],
]) test(`intake prohibition: ${name}`, () => {
  checkRule(source(), (s) => sentences(s).some((sentence) => concepts.every((c) => c.test(sentence))
    && !denied.test(sentence.replace(/first may exist/gi, 'first exists').replace(/never/i, ''))),
  equivalent, [[/never/i, 'always']], concepts.slice(1));
});

for (const name of ['fleet-dispatch.md', 'fleet-route-schema.md']) {
  test(`${name}: named-host pilots ignore even malformed intakeSupport`, () => {
    const concepts = [/explicit named host/i, /pilot/i, /\b(?:ignores?|disregards?)\b/i,
      /intakeSupport/i, /including|even/i, /malformed|invalid/i, /values|data/i];
    const accepts = (value) => sentences(value).some((s) => concepts.every((c) => c.test(s))
      && !denied.test(s) && !/\b(?:except|excluding|unless)\b/i.test(s));
    checkRule(source(name), accepts,
      'An explicit named host (pilot) disregards intakeSupport even when its data is invalid.',
      [[/ignores?|disregards?/i, 'must validate'], [/including|even/i, 'excluding']], concepts);
  });
}

test('runtime requires standing-grant support recorded per launching host and provider', () => {
  const concepts = [/standing grant/i, /only where|only if/i, /active runtime/i, /accepts/i,
    /support/i, /recorded/i, /(?:per|each|every) launching host/i, /and provider/i];
  const accepts = (value) => sentences(value).some((s) => concepts.every((c) => c.test(s))
    && !denied.test(s.replace(/may supply/i, 'supplies')) && !/\bwithout\b/i.test(s));
  checkRule(source('t3-runtime.md'), accepts,
    'The standing grant may supply the request only if the active runtime accepts it and support is recorded for each launching host and provider.',
    [[/support (?:is )?recorded/i, 'support is not recorded'],
      [/(?:per|each|every) launching host/i, 'any destination host'],
      [/and provider/i, 'regardless of provider']], concepts);
});

// DOC-2: Coordinator stream placement reuses ordinary remote routes and never reopens C3b.
const schema = () => source('fleet-route-schema.md');
test('fleet-route-schema.md: stream placement routes a Driver only over ordinary remote routes', () => {
  const concepts = [/stream-placement/, /request\.role:? "?driver/i, /ordinary remote routes?/i, /remote-author-coordinator/];
  checkRule(schema(), (t) => prohibits(t, /never/i, ...concepts),
    'A stream-placement plan sends request.role "driver" over an ordinary remote route and never over remote-author-coordinator.',
    [[/never/i, 'also'], [/ordinary remote routes?/i, 'any route']], concepts);
});

test('fleet-route-schema.md: a rotation placement holds unless the named host is the existing host', () => {
  const concepts = [/rotate:/, /namedHost/, /intake\.existingHost/, /holds?/i, /(?:unknown|excluded|ineligible)/i];
  checkRule(schema(), (t) => prohibits(t, /never stays?/i, ...concepts),
    'A rotate: key requires namedHost equal to intake.existingHost and holds, never stays, when namedHost is unknown, excluded or ineligible.',
    [[/never stays?/i, 'or stays'], [/holds?/i, 'launches']], concepts);
});

test('fleet-route-schema.md: a same-host stream placement stays and launches locally without --recommendation', () => {
  const concepts = [/stream:/, /selected-local/, /disposition:? "?stay/i, /local launch/i, /without --recommendation/];
  checkRule(schema(), (t) => requires(t, ...concepts),
    'When stream: placement selects the origin it is selected-local with disposition stay, and the Coordinator uses the local launch without --recommendation.',
    [[/without --recommendation/, 'with --recommendation']], concepts);
});
