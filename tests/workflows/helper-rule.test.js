import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires, sentences } from './prose-contract.js';

const guidance = () => sentences(readFileSync(`${import.meta.dir}/../../AGENTS.md`, 'utf8')
  .replace(/[`*]/g, '')).join('. ');
const matrixHelper = /design[- ]matrix/i;
const newHelperNames = [/usage-split/i, /evidence[- ](?:inspector|inspection)/i, /lane[- ]owner facts/i,
  /pr-fresh/i, /image[- ]resource extraction/i, /scratch/i, /capture/i, /sandbox/i, matrixHelper,
  /drift[- ](?:check|inspection)/i, /quiet[- ]gate (?:facts|observations)/i, /envelope/i, /scope-claim/i, /wait-record/i];
const writerConcepts = [/process(?:es)?\b/i, /file[- ]?system/i, /containers?\b/i, /networks?\b/i,
  /clean[- ]?up/i, /scratch (?:execution|running)/i, /capture/i, /sandbox (?:run\/reap|reap\/run)/i];

const rules = [
  ['scope', (text) => requires(text, /only the new helpers/i, /dispatch-plan/, /pr-shape/, /readiness/, /run-init/, /hooks-check/, ...newHelperNames),
    'Only the new helpers wait-record, scope-claim, envelope, quiet gate observations, drift inspection, image resource extraction, sandbox, capture, scratch, pr-fresh, lane owner facts, evidence inspection, usage-split, hooks-check, design matrix, run-init, readiness, pr-shape and dispatch-plan follow this rule.',
    [[/only the new helpers/i, 'all scripts']], [/hooks-check/, ...newHelperNames]],
  ['legacy behavior', (text) => requires(text, /existing scripts/i, /retain|keep/i, /behavior/i),
    'The existing scripts keep their behavior.', [[/retain|keep/i, 'change']]],
  ['pure facts', (text) => prohibits(text, /no state between calls/i, /fact.*plan helpers/i,
    /dispatch-plan/, /pr-shape/, /readiness without --run/, /hooks-check/, matrixHelper, /wait-record read/, /explicit inputs/i, /read-only/i,
    /git/, /gh/, /saved T3 JSON/, /SQLite (?:exports|snapshots)/i, /Markdown/i, /stdout/, /caller-given path/i),
    'Fact and plan helpers dispatch-plan, pr-shape, hooks-check, design matrix, wait-record read/ssh-argv and readiness without --run consume explicit inputs, read-only git/gh or saved T3 JSON, SQLite snapshots or Markdown, emit to stdout or a caller-given path, and retain no state between calls.',
    [[/no state between calls/i, 'persistent state between calls'], [/read-only/i, 'read-write']], [/hooks-check/, matrixHelper, /wait-record read/, /SQLite (?:exports|snapshots)/i, /Markdown/i]],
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

// Roles by clause ownership. In every sentence naming envelope.js, scan helper names, verbs and role nouns in order.
// A helper name (any *.js, a bare helper name, or a generic "helper") takes ownership of the clauses after it; two
// names in a row make the owner ambiguous. A role binds the verbs waiting before it, or opens binding for the verbs
// after it. Only envelope.js-owned bindings count, across all sentences, so a later "make is a writer" contradicts.
// Ordinary connective wording is free; a denied sentence (not, never, optionally, ...), a hedging modifier before a
// role (former, legacy, ...) or a hedge such as "elsewhere" poisons the contract instead of being ignored.
// Known limit: pronoun references to a helper in a sentence without its name are not attributed.
const ROLE_SCAN = new RegExp(String.raw`(?<![\w-])(?:([\w-]+\.js)|(envelope|scope-claim|hooks-check|fs-lock|git-argv|dispatch-plan|pr-shape|readiness|run-init|usage-split|design-matrix)`
  + String.raw`|(fact helpers?)|(writers?(?: helpers?)?)|(helpers?)|(elsewhere|otherwise|instead)|(make|check|advance|ledger-apply|streams-apply|stream-health|wait-apply))(?![\w-])`, 'gi');
const HEDGES = new Set(['former', 'formerly', 'legacy', 'deprecated', 'ex', 'previous', 'previously', 'old', 'non', 'pseudo', 'would-be']);
const WANT_ROLES = { make: 'fact', check: 'fact', advance: 'writer', 'ledger-apply': 'writer' };
function envelopeRoles(text) {
  const held = new Map();
  let poisoned = false;
  for (const sentence of sentences(text).filter((s) => /(?<![\w-])envelope\.js(?![\w-])/.test(s))) {
    const denied = !requires(sentence, /^/);
    const bound = [];
    let owner = null;
    let ownerRun = false;
    let waiting = [];
    let open = null;
    for (const m of sentence.matchAll(ROLE_SCAN)) {
      const [, js, bare, fact, writer, generic, hedge, verb] = m;
      if (js || bare || generic) {
        const name = js ? js.toLowerCase() : bare ? `${bare.toLowerCase()}${bare.toLowerCase() === 'envelope' ? '.js' : ''}` : 'unnamed helper';
        owner = ownerRun && owner !== name ? 'ambiguous' : name;
        ownerRun = true;
        waiting = [];
        open = null;
        continue;
      }
      ownerRun = false;
      if (hedge) { poisoned = true; continue; }
      if (verb) {
        if (open) bound.push([owner, verb.toLowerCase(), open]);
        else waiting.push(verb.toLowerCase());
        continue;
      }
      const before = sentence.slice(0, m.index).trim().split(/\s+/).at(-1)?.toLowerCase().replace(/[^\w-]/g, '');
      if (HEDGES.has(before)) poisoned = true;
      const role = fact ? 'fact' : writer ? 'writer' : null;
      open = waiting.length ? null : role;
      for (const v of waiting) bound.push([owner, v, role]);
      waiting = [];
    }
    const own = bound.filter(([o]) => o === 'envelope.js');
    if (denied && own.length) poisoned = true;
    else for (const [, verb, role] of own) held.set(verb, new Set([...(held.get(verb) ?? []), role]));
  }
  return { held, poisoned };
}
// Curried so Array.filter's index argument never becomes the wanted role table.
const rolesFor = (want) => (text) => {
  const { held, poisoned } = envelopeRoles(text);
  return !poisoned && Object.entries(want).every(([verb, role]) => held.get(verb)?.size === 1 && held.get(verb).has(role));
};
const rolesOk = rolesFor(WANT_ROLES);

// State roots: everything after "only under" must parse as the list, and its expanded items must equal the four
// registered entries with file or directory form intact (no slash normalization, no extra relative entries).
// Any other affirmative sentence that places state at a path may only name those same entries.
const STATE_ROOTS = ['<git-common-dir>/axstack/claims/', '<git-common-dir>/axstack/runs/',
  '~/.local/state/axstack/coordinator-runs/', '~/.local/state/axstack/repo-anchors.json'];
const expandBraces = (item) => {
  const m = item.match(/^([^{}]*)\{([^{}]*)\}([^{}]*)$/);
  return m ? m[2].split(',').map((part) => m[1] + part.trim() + m[3]) : [item];
};
const exactList = (s) => {
  const list = s.slice(s.search(/only under/i) + 'only under'.length).trim().replace(/\.$/, '').replace(/^\((.*)\)$/, '$1');
  const items = list.split(/,(?![^{]*\})|\s+and\s+/).map((x) => x.trim()).filter(Boolean).flatMap(expandBraces);
  return items.length === STATE_ROOTS.length && JSON.stringify([...items].sort()) === JSON.stringify([...STATE_ROOTS].sort());
};
const pathTokens = (s) => s.replace(/\{[^{}]*\}/g, (brace) => brace.replace(/\s+/g, '')).split(/\s+/).map((t) => t.replace(/^\(+/, '').replace(/[.,;:)]+$/, ''))
  .filter((t) => /^[~/<]/.test(t) || t.endsWith('/') || (t.match(/\//g) ?? []).length > 1).flatMap(expandBraces);
const statePathsOk = (text) => {
  const all = sentences(text);
  const listed = all.some((s) => requires(s, /only under/i) && exactList(s));
  const extra = all.some((s) => requires(s, /\bstate\b/i, /\b(?:under|in|at|lives?)\b/i)
    && pathTokens(s).some((t) => !STATE_ROOTS.includes(t)));
  return listed && !extra;
};

const registrations = [
  ['scope-claim writer', [/scope-claim\.js/, /(?:is|as) a writer/i],
    'Treat scope-claim.js as a writer helper.', [[/(?:is|as) a writer/i, 'as a reader']]],
  ['scope-claim transfer writer', [/scope-claim/, /transfer/, /(?:is|as) a writer/i],
    'scope-claim.js transfer is a writer helper.', [[/(?:is|as) a writer/i, 'as a reader']]],
  ['messaging holds', [/hooks-check/, /envelope\.js/, /scope-claim\.js/, /wait-record\.js/, /failed criteria/i, /\bhold\b/i],
    'Failed criteria are a hold for wait-record.js, scope-claim.js, envelope.js and hooks-check.', [[/\bhold\b/gi, 'success']]],
  ['wait-record state-dir default', [/wait-record\.js/, /--state-dir/, /defaults?/i, /~\/\.local\/state\/axstack/],
    'When --state-dir is omitted wait-record.js read defaults it to ~/.local/state/axstack.', [[/defaults?/i, 'never defaults']]],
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

// Round 5: clause ownership with ordinary connective wording; contradictions and extra roots in other sentences.
const VALID_ROLES = 'In envelope.js, make and check are fact helpers. In envelope.js, advance and ledger-apply are writers.';
const VALID_PATHS = 'They keep state only under <git-common-dir>/axstack/runs/, <git-common-dir>/axstack/claims/ and ~/.local/state/axstack/{coordinator-runs/,repo-anchors.json}.';
test('AGENTS.md envelope roles: ordinary wording passes, attributable contradictions fail', () => {
  const accepted = [
    'For envelope.js, use make and check as fact helpers and advance and ledger-apply as writers.',
    'envelope.js make and check are read-only fact helpers, while advance and ledger-apply are writers.',
    'In envelope.js, make and check serve as fact helpers, and advance and ledger-apply serve as writers.',
    'With envelope.js, treat make and check as fact helpers and advance and ledger-apply as writers.',
    `${VALID_ROLES} In scope-claim.js, acquire is a writer.`];
  const rejected = [
    `${VALID_ROLES} However, in envelope.js, make is a writer.`,
    `${VALID_ROLES} In envelope.js, ledger-apply is a fact helper.`,
    `${VALID_ROLES} In envelope.js, check is not a fact helper.`,
    'In envelope.js, make and check are fact helpers, while in scope-claim.js, advance and ledger-apply are writers.',
    'In scope-claim.js, advance and ledger-apply are writers, while in envelope.js, make and check are fact helpers.',
    'In envelope.js, make and check are fact helpers, while in scope-claim, advance and ledger-apply are writers.',
    'In envelope.js, make and check are fact helpers, while in the claim helper, advance and ledger-apply are writers.',
    'In scope-claim.js and envelope.js, make and check are fact helpers, while advance and ledger-apply are writers elsewhere.',
    'envelope.js make and check are former fact helpers, while advance and ledger-apply are writers.'];
  for (const text of accepted) expect(rolesOk(text), text).toBe(true);
  for (const text of rejected) expect(rolesOk(text), text).toBe(false);
  expect(rolesOk(`${guidance()} However, in envelope.js, make is a writer.`)).toBe(false);
});

test('AGENTS.md state roots: an extra root declared in another sentence fails', () => {
  expect(statePathsOk(VALID_PATHS)).toBe(true);
  for (const extra of ['The helpers also keep state under tmp/axstack/.', 'They also keep state in /var/tmp/axstack/.',
    'envelope.js also writes state under ~/.cache/axstack/.', 'Their state also lives under tmp/axstack/.']) {
    expect(statePathsOk(`${VALID_PATHS} ${extra}`), extra).toBe(false);
    expect(statePathsOk(`${guidance()} ${extra}`), `guidance + ${extra}`).toBe(false);
  }
  expect(statePathsOk(`${VALID_PATHS} They never keep state under tmp/axstack/.`)).toBe(true);
});

// STR-4: B2 adds envelope.js stream-health (fact) and streams-apply (writer) under the same clause ownership.
const WANT_B2 = { ...WANT_ROLES, 'stream-health': 'fact', 'streams-apply': 'writer' };
test('AGENTS.md envelope B2 roles: stream-health is a fact helper and streams-apply is a writer', () => {
  const b2 = rolesFor(WANT_B2);
  checkRule(guidance(), b2,
    'envelope.js stream-health, check and make are fact helpers, while ledger-apply, streams-apply and advance are writers.',
    [[/fact helpers/gi, 'writer helpers']], [/stream-health/, /streams-apply/]);
  const accepted = [guidance(),
    'envelope.js make, check and stream-health are fact helpers, while advance, ledger-apply and streams-apply are writers.',
    `${VALID_ROLES} In envelope.js, stream-health is a fact helper and streams-apply is a writer.`];
  const rejected = [VALID_ROLES,
    'envelope.js make, check and streams-apply are fact helpers, while advance, ledger-apply and stream-health are writers.',
    'envelope.js make and check are fact helpers, while advance, ledger-apply, streams-apply and stream-health are writers.',
    `${guidance()} In envelope.js, streams-apply is a fact helper.`, `${guidance()} In envelope.js, stream-health is a writer.`,
    `${VALID_ROLES} In scope-claim.js, stream-health is a fact helper and streams-apply is a writer.`];
  for (const text of accepted) expect(b2(text), text.slice(0, 160)).toBe(true);
  for (const text of rejected) expect(b2(text), text.slice(0, 200)).toBe(false);
});

// WR-7: envelope.js wait-apply is a writer under the same clause ownership.
test('AGENTS.md envelope roles: wait-apply is a writer', () => {
  const wr = rolesFor({ ...WANT_B2, 'wait-apply': 'writer' });
  checkRule(guidance(), wr,
    'envelope.js stream-health, check and make are fact helpers, while wait-apply, ledger-apply, streams-apply and advance are writers.',
    [[/fact helpers/gi, 'writer helpers']], [/wait-apply/]);
  const rejected = [`${guidance()} In envelope.js, wait-apply is a fact helper.`,
    'envelope.js make, check, stream-health and wait-apply are fact helpers, while advance, ledger-apply and streams-apply are writers.',
    `${VALID_ROLES} In scope-claim.js, wait-apply is a writer.`];
  for (const text of rejected) expect(wr(text), text.slice(0, 200)).toBe(false);
});
