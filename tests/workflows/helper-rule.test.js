import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires, sentences } from './prose-contract.js';

const guidance = () => sentences(readFileSync(`${import.meta.dir}/../../AGENTS.md`, 'utf8')
  .replace(/[`*]/g, '')).join('. ');
const matrixHelper = /design[- ]matrix/i;
const newHelperNames = [/usage-split/i, /evidence[- ](?:inspector|inspection)/i, /lane[- ]owner facts/i,
  /pr-fresh/i, /image[- ]resource extraction/i, /scratch/i, /capture/i, /sandbox/i, matrixHelper,
  /drift[- ](?:check|inspection)/i, /quiet[- ]gate (?:facts|observations)/i, /envelope/i, /scope-claim/i];
const writerConcepts = [/process(?:es)?\b/i, /file[- ]?system/i, /containers?\b/i, /networks?\b/i,
  /clean[- ]?up/i, /scratch (?:execution|running)/i, /capture/i, /sandbox (?:run\/reap|reap\/run)/i];

const rules = [
  ['scope', (text) => requires(text, /only the new helpers/i, /dispatch-plan/, /pr-shape/, /readiness/, /run-init/, /hooks-check/, ...newHelperNames),
    'Only the new helpers scope-claim, envelope, quiet gate observations, drift inspection, image resource extraction, sandbox, capture, scratch, pr-fresh, lane owner facts, evidence inspection, usage-split, hooks-check, design matrix, run-init, readiness, pr-shape and dispatch-plan follow this rule.',
    [[/only the new helpers/i, 'all scripts']], [/hooks-check/, ...newHelperNames]],
  ['legacy behavior', (text) => requires(text, /existing scripts/i, /retain|keep/i, /behavior/i),
    'The existing scripts keep their behavior.', [[/retain|keep/i, 'change']]],
  ['pure facts', (text) => prohibits(text, /no state between calls/i, /fact.*plan helpers/i,
    /dispatch-plan/, /pr-shape/, /readiness without --run/, /hooks-check/, matrixHelper, /explicit inputs/i, /read-only/i,
    /git/, /gh/, /saved T3 JSON/, /SQLite (?:exports|snapshots)/i, /Markdown/i, /stdout/, /caller-given path/i),
    'Fact and plan helpers dispatch-plan, pr-shape, hooks-check, design matrix and readiness without --run consume explicit inputs, read-only git/gh or saved T3 JSON, SQLite snapshots or Markdown, emit to stdout or a caller-given path, and retain no state between calls.',
    [[/no state between calls/i, 'persistent state between calls'], [/read-only/i, 'read-write']], [/hooks-check/, matrixHelper, /SQLite (?:exports|snapshots)/i, /Markdown/i]],
  ['writer boundaries', (text) => requires(text, /writer helpers/i, /run-init/, /readiness --run/,
    /every side effect/i, /--help/, /write only (?:those|disclosed) paths/i, ...writerConcepts),
    'Writer helpers capture, scratch running, sandbox reap/run, readiness --run and run-init must list every side effect in --help covering processes, file system, containers, networks and clean-up, and write only disclosed paths.',
    [[/write only (?:those|disclosed) paths/i, 'write any paths'], [/every side effect/i, 'selected side effects']], writerConcepts],
  ['term evidence', (text) => requires(text, /all new helpers/i, /report each term/i,
    /pass/, /fail/, /unknown/, /n\/a/, /evidence/i),
    'All new helpers report each term with evidence as n/a, unknown, fail or pass.',
    [[/report each term/i, 'hide each term']]],
  ['unknown gaps', (text) => requires(text, /API/, /pagination/i, /permission gaps/i, /unknown/),
    'Permission gaps, API gaps and pagination gaps are unknown.', [[/unknown/g, 'pass']]],
  ['authority', (text) => prohibits(text, /never grant/i, /holds/i, /authority/i, /aggregate verdict/i),
    'Helpers can add holds but never grant an aggregate verdict or authority.', [[/never grant/i, 'always grant']]],
  ['counts', (text) => requires(text, /summaries/i, /counts only/i),
    'Summaries are counts only.', [[/counts only/i, 'aggregate judgments']]],
  ['agent invocation', (text) => requires(text, /agents/i, /call these helpers/i, /own turn/i),
    'Within their own turn, agents can call these helpers.', [[/own turn/i, 'other agents’ turns']]],
  ['workflow module boundary', (text) => prohibits(text, /not helpers|outside the helper rule/i, /workflow modules/i),
    'Workflow modules are outside the helper rule.', [[/not helpers|outside the helper rule/i, 'subject to the helper rule']]],
  ['workflow helper invocation', (text) => requires(text, /workflow steps/i, /call|invoke/i,
    /fact and plan helpers|fact\/plan helpers/i, /existing sandbox reap/i, /only/i),
    'Workflow steps can invoke only the existing sandbox reap and fact/plan helpers.',
    [[/only/i, 'unrestricted'], [/existing sandbox reap/i, 'any sandbox command']]],
  ['action exclusions', (text) => prohibits(text, /never/i, /helpers/i,
    /merge/, /dispatch/, /notify/, /schedule/, /retry/, /pick the next phase/i),
    'Helpers never pick the next phase, retry, schedule, notify, dispatch or merge.', [[/never/i, 'always']]],
  ['help interface', (text) => requires(text, /(?:each|every) new helper/i, /(?:supports|provides) --help/i, /(?:lists|enumerates) (?:all|its) flags/i),
    'Every new helper provides --help, which enumerates all flags.', [[/(?:supports|provides) --help/i, 'omits help']]],
];

for (const [name, accepts, rewording, inversions, concepts] of rules) {
  test(`helper rule: ${name} survives rewording and rejects removal or inversion`, () => {
    checkRule(guidance(), accepts, rewording, inversions, concepts);
  });
}

test('helper exit codes keep failed criteria separate from execution errors and holds', () => {
  const accepts = (text) => requires(text, /new helper exit codes/i, /0 ok \(including failed criteria\)/i,
    /1 error/i, /2 hold or incomplete/i, /10 regression.*readiness only/i);
  checkRule(guidance(), accepts,
    'New helper exit codes: 10 regression (readiness only), 2 hold or incomplete, 1 error, 0 ok (including failed criteria).',
    [[/0 ok \(including failed criteria\)/i, '0 ok (passing criteria only)'], [/2 hold or incomplete/i, '2 success']]);
});

// Roles: a sentence counts only when, after removing envelope.js, the four verbs and the role nouns, every remaining
// word is in a closed connective vocabulary. Naming any other helper or owner drops the sentence (fails closed),
// so a clause cannot hand the verbs to scope-claim.js. Within a counted sentence a role binds the verbs waiting
// before it, or opens binding for the verbs after it. Each verb must hold exactly its own role.
// Known limit: legitimate rewordings outside the vocabulary, negation or mixed orientation also fail closed.
const ROLE_ITEMS = /(?<![\w-])(?:(make|check|advance|ledger-apply)|(fact helpers?)|(writers?(?: helpers?)?))(?![\w-])/gi;
const ROLE_GLUE = new Set(['in', 'for', 'of', 'the', 'a', 'and', 'are', 'is', 'as', 'act', 'acts', 'while', 'with', 'uses', 'its',
  'exposes', 'subcommand', 'subcommands']);
const WANT_ROLES = { make: 'fact', check: 'fact', advance: 'writer', 'ledger-apply': 'writer' };
const closedVocabulary = (sentence) => (sentence.replace(/(?<![\w-])envelope\.js(?![\w-])/g, ' ').replace(ROLE_ITEMS, ' ')
  .match(/[A-Za-z][\w.-]*/g) ?? []).every((word) => ROLE_GLUE.has(word.toLowerCase()));
function envelopeRoles(text) {
  const held = new Map();
  const bind = (verb, role) => held.set(verb, new Set([...(held.get(verb) ?? []), role]));
  for (const sentence of sentences(text).filter((s) => requires(s, /envelope\.js/) && closedVocabulary(s))) {
    let waiting = [];
    let open = null;
    for (const [, verb, fact] of sentence.matchAll(ROLE_ITEMS)) {
      if (verb) {
        if (open) bind(verb.toLowerCase(), open);
        else waiting.push(verb.toLowerCase());
        continue;
      }
      const role = fact ? 'fact' : 'writer';
      open = waiting.length ? null : role;
      for (const v of waiting) bind(v, role);
      waiting = [];
    }
  }
  return held;
}
const rolesOk = (text) => {
  const held = envelopeRoles(text);
  return Object.entries(WANT_ROLES).every(([verb, role]) => held.get(verb)?.size === 1 && held.get(verb).has(role));
};

// State roots: everything after "only under" must parse as the list, and its expanded items must equal the four
// registered entries with file or directory form intact (no slash normalization, no extra relative entries).
const STATE_ROOTS = ['<git-common-dir>/axstack/claims/', '<git-common-dir>/axstack/runs/',
  '~/.local/state/axstack/coordinator-runs/', '~/.local/state/axstack/repo-anchors.json'];
const expandBraces = (item) => {
  const m = item.match(/^([^{}]*)\{([^{}]*)\}([^{}]*)$/);
  return m ? m[2].split(',').map((part) => m[1] + part.trim() + m[3]) : [item];
};
const statePathsOk = (text) => sentences(text).some((s) => {
  if (!requires(s, /only under/i)) return false;
  const list = s.slice(s.search(/only under/i) + 'only under'.length).trim().replace(/\.$/, '').replace(/^\((.*)\)$/, '$1');
  const items = list.split(/,(?![^{]*\})|\s+and\s+/).map((x) => x.trim()).filter(Boolean).flatMap(expandBraces);
  return items.length === STATE_ROOTS.length && JSON.stringify([...items].sort()) === JSON.stringify([...STATE_ROOTS].sort());
});

const registrations = [
  ['scope-claim writer', [/scope-claim\.js/, /(?:is|as) a writer/i],
    'Treat scope-claim.js as a writer helper.', [[/(?:is|as) a writer/i, 'as a reader']]],
  ['messaging holds', [/hooks-check/, /envelope\.js/, /scope-claim\.js/, /failed criteria/i, /\bhold\b/i],
    'Failed criteria are a hold for scope-claim.js, envelope.js and hooks-check.', [[/\bhold\b/gi, 'success']]],
  ['direct driver', [/current T3 thread/i, /direct driver/i],
    'The direct driver is the current T3 thread.', [[/direct driver/gi, 'delegated worker']]],
  ['stream forge owner', [/Coordinator/, /stream Driver/, /owns/i, /forge/i],
    "Under a Coordinator, each stream Driver owns its stream's forge mutations.", [[/stream Driver/g, 'Coordinator']]],
  ['fs-lock interface', [/fs-lock\.js/, /requires|needs/i, /Linux\/glibc/, /libc\.so\.6/, /bun:ffi/],
    'fs-lock.js needs Linux/glibc, loading libc.so.6 through bun:ffi.', [[/requires|needs/gi, 'skips']]],
];
for (const [name, concepts, rewording, inversions] of registrations) {
  test(`AGENTS.md registration: ${name} survives rewording and rejects removal or inversion`, () => {
    checkRule(guidance(), (text) => requires(text, ...concepts), rewording, inversions, concepts.slice(0, 3));
  });
}

test('AGENTS.md envelope roles survive rewording and reject removal, inversion or reassignment', () => {
  checkRule(guidance(), rolesOk, 'envelope.js check and make are fact helpers, while ledger-apply and advance are writers.',
    [[/writers\b/gi, 'readers'], [/fact helpers/gi, 'writer helpers']], [/envelope\.js/, /fact helpers/i, /writers/i]);
  const accepted = [guidance(),
    'envelope.js make and check are fact helpers, while advance and ledger-apply are writers.',
    'envelope.js check and make are fact helpers, while ledger-apply and advance are writers.',
    'envelope.js uses make and check as fact helpers and advance and ledger-apply as writers.',
    'In envelope.js, make and check are fact helpers. In envelope.js, advance and ledger-apply are writers.',
    'In envelope.js, advance and ledger-apply are writers. In envelope.js, make and check are fact helpers.',
    'envelope.js make/check act as fact helpers; envelope.js advance/ledger-apply act as writer helpers.',
    'For envelope.js the fact helpers are make and check and the writers are advance and ledger-apply.',
    'envelope.js exposes the make and check subcommands as fact helpers, with advance and ledger-apply as its writers.',
    'In envelope.js, make is a fact helper, check is a fact helper, advance is a writer and ledger-apply is a writer.'];
  const rejected = ['envelope.js advance and ledger-apply are fact helpers, while make and check are writers.',
    'envelope.js make and advance are fact helpers, while check and ledger-apply are writers.',
    'envelope.js uses advance and ledger-apply as fact helpers and make and check as writers.',
    'envelope.js make and check are writer helpers, while advance and ledger-apply are writers.',
    'envelope.js make and check are fact helpers, while advance and ledger-apply are readers.',
    'envelope.js make and check are fact helpers.', 'envelope.js advance and ledger-apply are writers.',
    'In envelope.js, make and check are fact helpers. In scope-claim.js, advance and ledger-apply are writers.',
    'In envelope.js, make and check are fact helpers. In envelope.js, make, advance and ledger-apply are writers.',
    'envelope.js make, check, advance and ledger-apply are writers.',
    'envelope.js make and check are not fact helpers, while advance and ledger-apply are writers.',
    'For hooks-check, envelope.js and scope-claim.js, failed criteria are a hold.',
    guidance().replace(/are fact helpers/g, 'are writers'), guidance().replace(/ledger-apply` are writers|ledger-apply are writers/g, 'ledger-apply are fact helpers'),
    // Round 4: a second helper takes ownership of the writer verbs in the same sentence, in either order.
    'In envelope.js, make and check are fact helpers, while in scope-claim.js, advance and ledger-apply are writers.',
    'In scope-claim.js, advance and ledger-apply are writers, while in envelope.js, make and check are fact helpers.',
    'In envelope.js, make and check are fact helpers, while in scope-claim, advance and ledger-apply are writers.',
    'In envelope.js, make and check are fact helpers, while in the claim helper, advance and ledger-apply are writers.',
    'In scope-claim.js and envelope.js, make and check are fact helpers, while advance and ledger-apply are writers elsewhere.',
    'envelope.js make and check are optionally fact helpers, while advance and ledger-apply are writers.',
    'envelope.js make and check are former fact helpers, while advance and ledger-apply are writers.'];
  for (const text of accepted) expect(rolesOk(text), text.slice(0, 160)).toBe(true);
  for (const text of rejected) expect(rolesOk(text), text.slice(0, 200)).toBe(false);
});

test('AGENTS.md state roots are an exact path set: wrong, missing, nested or suffixed members fail', () => {
  checkRule(guidance(), statePathsOk,
    'They keep state only under ~/.local/state/axstack/{coordinator-runs/,repo-anchors.json}, <git-common-dir>/axstack/runs/ and <git-common-dir>/axstack/claims/.',
    [[/only under/gi, 'anywhere outside']], [/only under/i, /<git-common-dir>\/axstack\/claims\//, /<git-common-dir>\/axstack\/runs\//,
      /coordinator-runs\//, /repo-anchors\.json/]);
  const good = 'They keep state only under <git-common-dir>/axstack/runs/, <git-common-dir>/axstack/claims/ and ~/.local/state/axstack/{coordinator-runs/,repo-anchors.json}.';
  const accepted = [good, guidance(),
    'They keep state only under <git-common-dir>/axstack/runs/, <git-common-dir>/axstack/claims/, ~/.local/state/axstack/coordinator-runs/ and ~/.local/state/axstack/repo-anchors.json.',
    'State lives only under ~/.local/state/axstack/{repo-anchors.json, coordinator-runs/}, <git-common-dir>/axstack/claims/ and <git-common-dir>/axstack/runs/.',
    'They write only under (<git-common-dir>/axstack/runs/, <git-common-dir>/axstack/claims/, ~/.local/state/axstack/coordinator-runs/, ~/.local/state/axstack/repo-anchors.json).'];
  const rejected = [good.replace('repo-anchors.json', 'backup/repo-anchors.json'), good.replace('repo-anchors.json', 'repo-anchors.json.bak'),
    good.replace('coordinator-runs/', 'coordinator-runs/backup/'), good.replace('coordinator-runs/,', ''), good.replace(',repo-anchors.json', ''),
    good.replace('~/.local/state/axstack/{', '/tmp/{'), good.replace('}', ',extra/}'), good.replace('only under', 'under'),
    good.replace('only under', 'never only under'),
    'They keep state only under <git-common-dir>/axstack/runs/, <git-common-dir>/axstack/claims/, ~/.local/state/axstack/coordinator-runs/ and /tmp/repo-anchors.json.',
    'They keep state only under <git-common-dir>/axstack/runs/, <git-common-dir>/axstack/claims/, ~/.local/state/axstack/repo-anchors.json and /tmp/coordinator-runs/.',
    'They keep state only under <git-common-dir>/axstack/runs/, <git-common-dir>/axstack/claims/ and ~/.local/state/axstack/coordinator-runs/.',
    good.replace('<git-common-dir>/axstack/claims/', '<git-common-dir>/axstack/claims-old/'),
    good.replace('<git-common-dir>/axstack/runs/', '<git-dir>/axstack/runs/'), good.replace(/\.$/, ' and /var/tmp/axstack/.'),
    guidance().replace(/repo-anchors\.json/g, ''),
    // Round 4: file/directory identity and the whole list, including relative entries.
    good.replace('repo-anchors.json}', 'repo-anchors.json/}'), good.replace('coordinator-runs/', 'coordinator-runs'),
    good.replace(' and ~', ', tmp/axstack/ and ~'), good.replace(/\.$/, ' and tmp/axstack/.'), good.replace(/\.$/, ' and elsewhere.'),
    good.replace(/\.$/, ' plus tmp/axstack/.'), good.replace('only under ', 'only under tmp/axstack/, '),
    'They keep state only under <git-common-dir>/axstack/runs/, <git-common-dir>/axstack/claims/, ~/.local/state/axstack/coordinator-runs/ and ~/.local/state/axstack/repo-anchors.json/.',
    good.replace('<git-common-dir>/axstack/runs/', '<git-common-dir>/axstack/runs/ <git-common-dir>/other/')];
  for (const text of accepted) expect(statePathsOk(text), text.slice(0, 160)).toBe(true);
  for (const text of rejected) expect(statePathsOk(text), text.slice(0, 200)).toBe(false);
});
