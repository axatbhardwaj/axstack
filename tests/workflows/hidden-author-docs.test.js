import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires, sentences } from './prose-contract.js';

// These are separate user-facing dispatch entry points, not runtime copies.
const paths = ['docs/concepts.md', 'docs/installation.md', 'docs/workflows.md', 'skills/axstack-review/SKILL.md'];
const read = (path) => readFileSync(`${import.meta.dir}/../../${path}`, 'utf8').replace(/`/g, '');
const rules = [
  [[/every (?:delegated )?role/i, /including authors/i, /delegate_task/, /isolation:"worktree"/],
    'Use delegate_task for every role including authors with isolation:"worktree".', [/delegate_task/, 't3_thread_launch']],
  [[/top-level drivers/i, /t3_thread_launch/],
    'Top-level drivers use t3_thread_launch.', [/use/, 'avoid']],
  [[/author fallback/i, /t3_thread_launch/, /only when worktree isolation is unavailable/i, /record.*each use.*run record/i],
    'Use t3_thread_launch as an author fallback only when worktree isolation is unavailable and record each use in the run record.', [/only when/i, 'even when']],
];
for (const path of paths) for (const [concepts, rewording, inversion] of rules) {
  test(`hidden author routing in ${path}: ${concepts[0]}`, () => {
    const text = sentences(readFileSync(`${import.meta.dir}/../../${path}`, 'utf8').replace(/`/g, '')).join('. ');
    const required = [...concepts, inversion[0]];
    checkRule(text, (source) => requires(source, ...required), rewording, [inversion], required);
  });
}

for (const path of paths) test(`launch users exclude authors outside fallback in ${path}`, () => {
  const valid = (text) => !sentences(text).some((sentence) =>
    requires(sentence, /t3_thread_launch/, /\b(?:authors?|writers?)\b/i)
    && !requires(sentence, /rare author fallback/i, /only when worktree isolation is unavailable/i, /record.*each use.*run record/i));
  const text = readFileSync(`${import.meta.dir}/../../${path}`, 'utf8').replace(/`/g, '');
  expect(valid(text)).toBe(true);
  expect(valid(text.replace('Top-level drivers use', 'Authors and top-level drivers use'))).toBe(false);
  expect(valid(`${text}\nUse t3_thread_launch for writers.`)).toBe(false);
});

// Three-tier Coordinator docs. Each fact binds its subject, outcome, scope,
// polarity and order; facts spanning two sentences accept either form.
// Contradictions catch asserted (including "may") siblings. Protocol, role and
// tool IDs stay case-sensitive.
const NEG = /\b(?:never|not|no|cannot|nor)\b|n't\b/i;
const norm = (text) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ');
const fullSentences = (text) => norm(text).split(/(?<=[.!?])\s+/);
const asserted = (text, ...res) => sentences(text).some((c) => !NEG.test(c) && res.every((r) => r.test(c)));
const negated = (text, ...res) => sentences(text).some((c) => NEG.test(c) && res.every((r) => r.test(c)));
const ALLOWED = ['antigravity/gemini-4-neon/high', 'claudeagent/claude-opus-5-5/high'];
const tuples = (clause) => clause.split(/\bor\b|,/).flatMap((segment) => {
  const provider = segment.match(/\b(?:antigravity|claudeAgent)\b/i);
  const model = segment.match(/gemini-4-neon|claude-opus-5-5/);
  const effort = segment.match(/\b(?:high|medium|low)\b/i);
  return provider && model ? [`${provider[0].toLowerCase()}/${model[0]}/${effort?.[0].toLowerCase()}`] : [];
});
const coordinatorClauses = (text) => sentences(text)
  .filter((c) => /Coordinator/.test(c) && !/Stream Driver/.test(c) && !NEG.test(c));
// Pair each Wave with the adjacent release in either order: Wave 1 is v0.92.0, Wave 2 is v0.93.0.
const waveMismatch = (text) => sentences(text).some((clause) => {
  let pending = null;
  for (const m of clause.matchAll(/Wave[- ]([12])|v0\.(9\d)\.0/gi)) {
    const token = m[1] ? { wave: m[1] } : { release: m[2] };
    if (pending && ('wave' in pending) !== ('wave' in token)) {
      const { wave, release } = { ...pending, ...token };
      if ((wave === '1') !== (release === '92')) return true;
      pending = null;
    } else pending = token;
  }
  return false;
});
// "without failover" states a hold, so it never counts as a failover grant.
const grantsFailover = (text) => sentences(text).some((c) => !NEG.test(c)
  && /\b(?:auth|timeout|refusal)\b/i.test(c) && /fails? over|failover/i.test(c.replace(/\bwithout (?:a |any )?failover\b/gi, '')));
const PROOF = /\bauthor\b[^,.;]*\bproves\b[^.;]*\bcheckout\b/;
const ENROLL = /\bDriver\b[^,.;]*\benrolls?\b[^.;]*\bauthoriz\w*[^.;]*\bbinds?\b[^.;]*\bwrite turn\b/;
const contradictions = [
  (t) => coordinatorClauses(t).some((c) => tuples(c).some((tuple) => !ALLOWED.includes(tuple))),
  (t) => asserted(t, /Coordinator/, /\b(?:start|launch)/i, /Driver/,
    /without (?:an? )?(?:explicit )?user (?:grant|request)|spontaneous|implicit/i),
  (t) => asserted(t, /Stream Drivers?\b[^.;]*\b(?:binds?|runs?|uses?)\b[^.;]*\bantigravity\b/i),
  (t) => asserted(t, /\b(?:Tier-2|workers)\b[^.;]*\blaunch(?:es)? (?:a |the |any )?(?:Stream )?Drivers?\b/i),
  (t) => asserted(t, /AXSTACK-MSG/i, /grants? authority|carr(?:y|ies) commands|mutates? state|launch(?:es)? work/i),
  (t) => asserted(t, /AXSTACK-MSG/i, /\b(?:Tier-2|workers)\b/i),
  (t) => asserted(t, /\bTiers exchange\b/i),
  (t) => negated(t, /\bsibling(?:s| Drivers?)\b/i, /\b(?:exchange|send|receive|use)\b/i),
  (t) => /(?<![\w-])axstack-driver\b/.test(t),
  (t) => asserted(t, /backstop/i, /\b(?:re-?launch|restart)/i),
  (t) => asserted(t, /claim|fence|proves?|enrolls/i,
    /\bafter (?:each |the |any |its )?(?:author )?(?:writes?|writing|edits?|editing|launch(?:es|ing)?)\b/i),
  (t) => asserted(t, /\bacquires?\b[^.;]*\b(?:once|after|when)\b[^.;]*\blaunch/i),
  (t) => asserted(t, /\bbinds?\b[^.;]*\bafter sending proceed|\bafter sending proceed\b[^.;]*\bbinds?\b/i),
  (t) => asserted(t, /\bDrivers?\b[^,.;]*\bproves?\b/),
  (t) => asserted(t, /\b(?:enrolls?|authoriz\w*|binds?)\b[^.;]*\bbefore (?:the )?(?:author(?:'s)? )?(?:checkout )?proof\b|\bbefore the author proves\b/i),
  waveMismatch,
  (t) => asserted(t, /Wave 2/, /\blive checks (?:fail|skip)|\b(?:fail(?:s|ing|ed)?|skip(?:s|ping|ped)?) live checks|\bskip(?:s|ping|ped)?\b[^.;]*\bsign-in|\bwithout\b[^.;]*\bsign-in/i),
  (t) => asserted(t, /one-hop|failover/i, /\b(?:all|every|any) (?:mixed )?Research roles?\b|quota exhaustion,? (?:or|and)\b/i),
  grantsFailover,
  (t) => asserted(t, /\bClaude(?: models?)?\b[^.;]{0,40}\b(?:is|stays|counts as) (?:the )?(?:distinct )?(?:Google|Codex|Gemini|Neon)\b/),
];
const clean = (text) => !contradictions.some((contradicts) => contradicts(text));

// [holds, topic, equivalent rewording, inversion]. The topic selects the sentences
// that are removed or replaced by the rewording, which may span two sentences.
const facts = {
  coordinator: [(t) => coordinatorClauses(t).some((c) => requires(c, /Tier-0/) && ALLOWED.every((x) => tuples(c).includes(x))),
    /Tier-0/, 'Either gemini-4-neon on antigravity at high or claude-opus-5-5 on claudeAgent at high runs the Tier-0 Coordinator.',
    [/claudeAgent/g, 'antigravity']],
  ban: [(t) => prohibits(t, /never/i, /Coordinator/, /antigravity/, /claude-opus-5-5/),
    /\bnever runs claude-opus-5-5/, 'On antigravity, the Coordinator never runs claude-opus-5-5.', [/never/g, 'can']],
  launch: [(t) => requires(t, /Coordinator/, /same-host|Coordinator's host|same host/i, /t3_thread_launch/,
    /\bone Stream Driver\b/, /per stream|each stream/i, /explicit user (?:grant|request)/),
  /one Stream Driver/, 'For each stream, a same-host Coordinator launches one Stream Driver through t3_thread_launch after an explicit user grant.',
  [/explicit user/g, 'implicit']],
  driverModel: [(t) => requires(t, /Stream Drivers?/, /claudeAgent/, /claude-opus-5-5/, /\bhigh\b/, /\bmedium\b/),
    /Stream Drivers?\b[^.]*claude-opus-5-5/, 'On claudeAgent, Stream Drivers use claude-opus-5-5 at medium or high.',
    [/claudeAgent/g, 'codex']],
  roleIds: [(t) => requires(t, /axstack-stream-driver(?![\w-])/, /axstack-stream-driver-medium/),
    /axstack-stream-driver/, 'Mixed ships axstack-stream-driver-medium beside axstack-stream-driver.',
    [/axstack-stream-driver-medium/g, 'axstack-driver-medium']],
  workers: [(t) => requires(t, /Tier-2/i, /delegate_task/, /workers/i, /reviewers/i, /advisers/i),
    /advisers/i, 'Advisers, reviewers and workers in Tier-2 start through delegate_task.', [/delegate_task/g, 'DELEGATE_TASK']],
  workerLaunchBan: [(t) => prohibits(t, /never/i, /Tier-2 workers/, /\blaunch/, /\bDrivers?\b/),
    /\bnever launch/, 'Tier-2 workers never launch any Driver.', [/never launch/g, 'can launch']],
  message: [(t) => requires(t, /AXSTACK-MSG v1/, /Coordinator/, /Stream Drivers/, /queued/i, /data only|only data/i),
    /data only|only data/i, 'Only data travels in queued AXSTACK-MSG v1 messages between the Coordinator and its Stream Drivers.',
    [/AXSTACK-MSG v1/g, 'axstack-msg v1']],
  siblings: [(t) => requires(t, /AXSTACK-MSG v1/, /\bverified sibling Drivers\b/i),
    /sibling/, 'Verified sibling Drivers also exchange AXSTACK-MSG v1 messages where the protocol allows.',
    [/verified sibling Drivers/gi, 'Tier-2 workers']],
  msgBan: [(t) => fullSentences(t).some((s) => /Tier-2 workers/.test(s) && /\bnever (?:send|use|exchange)s?\b[^.]*AXSTACK-MSG v1/.test(s)),
    /\bnever (?:send|use)/, 'Tier-2 workers report back through native task handback and never send AXSTACK-MSG v1.',
    [/never (send|use)/g, 'also $1']],
  handback: [(t) => requires(t, /\breport/i, /native task handback/i),
    /handback/, 'Native task handback carries their reports.', [/native task handback/gi, 'AXSTACK-MSG v1']],
  claim: [(t) => requires(t, /Coordinator\b[^.;]*\bacquires\b/, /scope claim/i, /before (?:launching|it launches)\b/i)
    && requires(t, /\bbinds\b/i, /\b(?:it|claim)\b/i, /before sending proceed/i),
  /scope claim|sending proceed/i,
  "The Coordinator acquires the stream's scope claim with scope-claim before launching its Stream Driver. The Coordinator binds the claim before sending proceed.",
  [/before sending proceed/gi, 'after sending proceed']],
  expand: [(t) => requires(t, /Stream Driver\b[^.;]*\bchecks\b/, /bound claim/, /\bexpands\b/, /before any write, child,? (?:or|and) PR\b/i),
    /bound claim/, 'Before any write, child or PR, the Stream Driver checks the bound claim and expands it.',
    [/before any write, child,? (?:or|and) PR/gi, 'before any write']],
  proof: [(t) => requires(t, /two-turn author fence/, PROOF, /read-only/),
    /two-turn author fence/, 'In the two-turn author fence, the author first proves its checkout during a read-only turn.',
    [/read-only/g, 'writing']],
  // Checkout proof precedes enrollment, authorization and binding, in either sentence order.
  enroll: [(t) => { const s = norm(t); const proof = s.search(PROOF); return proof >= 0 && s.slice(proof).search(ENROLL) > 0; },
    /\benrolls?\b/, 'Only after the author proves its checkout does the Driver enroll that checkout, authorize and bind the write turn.',
    [/\bDriver\b(?=[^.;]*\benrolls?\b)/g, 'author']],
  authorCheck: [(t) => requires(t, /\bauthor\b[^,.;]*\bchecks\b/, /own run/, /scope/, /before (?:each )?edit/i),
    /own run/, 'Before editing, the author checks its own run and scope.', [/before (?:each )?edit\w*/gi, 'after editing']],
  backstop: [(t) => requires(t, /60-minute/, /backstop/, /\bonly\b/i, /orphan/),
    /backstop/, 'Only orphaned Drivers are what the 60-minute backstop checks.', [/60-minute/g, '5-minute']],
  orphanHold: [(t) => requires(t, /orphan/, /user hold/, /without relaunch/),
    /user hold/, 'An orphan becomes a user hold without relaunch.', [/user hold/g, 'restart']],
  family: [(t) => requires(t, /independence/i, /model famil/i, /provider/i),
    /independence/, 'Model families decide cross-provider independence.', [/model famil(?:y|ies)/gi, 'provider instances']],
  claudeFamily: [(t) => requires(t, /Antigravity/i, /\b(?:is|stays|counts as) (?:the )?Claude\b/),
    /\b(?:is|stays|counts as) (?:the )?Claude\b/, 'On Antigravity a Claude model stays Claude.',
    [/\b(?:is|stays|counts as) (?:the )?Claude\b/g, 'stays the Google']],
  wave1: [(t) => requires(t, /Wave 1/, /v0\.92\.0/, /claudeAgent/, /quota-signature list/, /empty/, /holds without failover/),
    /Wave 1/, 'Every quota failure holds without failover in Wave 1 (v0.92.0), since every Claude seat stays on claudeAgent and the production quota-signature list is empty.',
    [/holds without failover/g, 'fails over']],
  wave2Gate: [(t) => requires(t, /[Pp]lanned Wave 2|Wave 2 \(planned/, /v0\.93\.0/, /\b(?:only after|requires?)\b/i,
    /\blive checks pass(?:es|ed)?\b|\bpass(?:ing|ed) live checks\b/i, /\biobox\b/,
    /\biobox (?:completes|has completed|completed) Antigravity sign-in\b|\bcompleted Antigravity sign-in on iobox\b|\bAntigravity sign-in on iobox (?:is |has )?complete[sd]?\b/i),
  /v0\.93\.0/, 'Planned Wave 2 (v0.93.0) requires passing live checks and completed Antigravity sign-in on iobox.',
  [/live checks pass\w*|passing live checks/gi, 'live checks fail']],
  wave2Scope: [(t) => requires(t, /one-hop/, /failover/, /claudeAgent/, /\bthree mixed Research roles\b/i, /explainer/i,
    /(?:only on recognized quota exhaustion|on recognized quota exhaustion only)(?!,? (?:or|and)\b)/i),
  /one-hop/, 'Only on recognized quota exhaustion do the three mixed Research roles and the explainer take one-hop failover to claudeAgent.',
  [/three mixed Research roles/gi, 'all mixed Research roles']],
  failHold: [(t) => requires(t, /\bauth\b/i, /timeout/i, /refusal/i, /\bhold/i),
    /refusal/, 'Refusal, timeout and auth failures still hold without failover.', [/\bhold\b/g, 'fail over']],
  retryRef: [(t) => prohibits(t, /\bno\b/i, /alternative retry/, /gated Wave 2/),
    /alternative retry/, 'Outside the gated Wave 2 quota exception, no alternative retry applies.', [/gated Wave 2/g, 'every']],
  iobox: [(t) => requires(t, /unsigned host/, /\bholds?\b/, /four/),
    /unsigned host/, 'Those four seats hold on an unsigned host.', [/\bholds?\b/g, 'skips']],
};
const tierDocs = {
  'README.md': ['coordinator', 'ban', 'driverModel', 'message', 'msgBan', 'family', 'claudeFamily'],
  'docs/concepts.md': ['coordinator', 'ban', 'launch', 'driverModel', 'workers', 'workerLaunchBan', 'message', 'siblings',
    'msgBan', 'handback', 'claim', 'expand', 'proof', 'enroll', 'authorCheck', 'backstop', 'orphanHold', 'family',
    'claudeFamily', 'wave1', 'wave2Gate', 'wave2Scope', 'failHold'],
  'docs/workflows.md': ['launch', 'driverModel', 'roleIds', 'workerLaunchBan', 'message', 'siblings', 'msgBan', 'handback',
    'claim', 'expand', 'proof', 'enroll', 'authorCheck', 'backstop', 'family', 'claudeFamily', 'wave1', 'wave2Gate',
    'wave2Scope', 'failHold', 'retryRef'],
  'docs/installation.md': ['launch', 'driverModel', 'roleIds', 'wave1', 'wave2Gate', 'wave2Scope', 'failHold', 'iobox'],
  'skills/axstack-review/SKILL.md': ['family', 'claudeFamily'],
};
// Removing the topic sentences fails, the rewording passes, and the inversion
// fails on both the page and the rewording.
function checkFact(text, ok, topic, rewording, [direction, replacement]) {
  const parts = fullSentences(text);
  const first = parts.findIndex((s) => topic.test(s));
  expect(ok(text)).toBe(true);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(ok(parts.filter((s) => !topic.test(s)).join(' '))).toBe(false);
  const reworded = parts.flatMap((s, i) => (i === first ? [rewording] : topic.test(s) ? [] : [s])).join(' ');
  expect(ok(reworded)).toBe(true);
  for (const source of [norm(text), reworded]) {
    const inverted = source.replace(direction, replacement);
    expect(inverted).not.toBe(source);
    expect(ok(inverted)).toBe(false);
  }
}
for (const [path, keys] of Object.entries(tierDocs)) for (const key of keys) {
  test(`three-tier docs in ${path}: ${key}`, () => {
    const [holds, topic, rewording, inversion] = facts[key];
    checkFact(read(path), (text) => holds(text) && clean(text), topic, rewording, inversion);
  });
}

// Asserted or permissive ("may") siblings break a page; accurate siblings keep it.
const rejected = [
  'A Coordinator may start a Stream Driver without a user grant.',
  'A Coordinator may run claude-opus-5-5 on antigravity at high.',
  'AXSTACK-MSG v1 messages may grant authority.',
  'Tier-2 workers also send AXSTACK-MSG v1 notices.',
  'Tier-2 workers may receive AXSTACK-MSG v1 notices.',
  'Tiers exchange queued messages.',
  'Sibling Drivers never exchange it.',
  'Sibling Drivers never exchange AXSTACK-MSG v1.',
  'Mixed adds axstack-driver-medium.',
  'Stream Drivers run on antigravity.',
  'Tier-2 workers may launch a Stream Driver.',
  'The backstop restarts a stalled live Driver.',
  'The Coordinator acquires the scope claim after launching the Stream Driver.',
  'The Coordinator acquires the claim once the Driver is launched.',
  'The Coordinator binds the claim after sending proceed.',
  'The Driver proves the checkout in a read-only turn.',
  'The Driver enrolls the checkout, authorizes and binds the write turn before checkout proof.',
  'Planned Wave 2 is live in v0.92.0.',
  'Planned Wave 2 (v0.93.0) applies after live checks fail.',
  'Planned Wave 2 applies when iobox skips Antigravity sign-in.',
  'One-hop failover covers all mixed Research roles.',
  'One-hop failover applies on recognized quota exhaustion or provider overload.',
  'Auth and timeout failures also fail over to claudeAgent.',
  'Failover covers auth, timeout and refusal failures.',
  'The Driver may fail over on auth.',
  'A Claude model on Antigravity is the Google family.',
];
const kept = [
  'Antigravity is unavailable to Stream Drivers.',
  'Tier-2 workers never send AXSTACK-MSG v1.',
  'Tier-2 workers report back through native task handback and never send AXSTACK-MSG v1.',
  'Auth, timeout and refusal failures never fail over.',
  'Auth, timeout and refusal failures still hold without failover.',
];
for (const path of Object.keys(tierDocs)) test(`three-tier contradictions in ${path}`, () => {
  const text = read(path);
  expect(clean(text)).toBe(true);
  for (const sentence of rejected) expect(clean(`${text}\n${sentence}`), sentence).toBe(false);
  for (const sentence of kept) expect(clean(`${text}\n${sentence}`), sentence).toBe(true);
});
