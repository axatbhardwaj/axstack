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

// Three-tier Coordinator docs. Each fact binds its actor, outcome, scope,
// polarity, conjunction and order; facts spanning two sentences accept either
// form. Contradictions catch asserted (including "may") siblings. Protocol,
// role and tool IDs stay case-sensitive.
const NEG = /\b(?:never|not|no|cannot|nor)\b|n't\b/i;
const norm = (text) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ');
const fullSentences = (text) => norm(text).split(/(?<=[.!?])\s+/);
const asserted = (text, ...res) => sentences(text).some((c) => !NEG.test(c) && res.every((r) => r.test(c)));
const ALLOWED = ['antigravity/gemini-4-neon/high', 'claudeagent/claude-opus-5-5/high'];
const tuples = (clause) => clause.split(/\bor\b|,/).flatMap((segment) => {
  const provider = segment.match(/\b(?:antigravity|claudeAgent)\b/i);
  const model = segment.match(/gemini-4-neon|claude-opus-5-5/);
  const effort = segment.match(/\b(?:high|medium|low)\b/i);
  return provider && model ? [`${provider[0].toLowerCase()}/${model[0]}/${effort?.[0].toLowerCase()}`] : [];
});
const coordinatorClauses = (text) => sentences(text)
  .filter((c) => /Coordinator/.test(c) && !/Stream Driver/.test(c) && !NEG.test(c));

// Subject of a finite verb: the last actor directly followed by a finite verb
// up to that verb (so "and binds" inherits the clause subject), or, for a
// sentence opening with "It", the previous sentence's subject.
const VERBS = 'acquires|binds|checks|expands|enrolls|proves|launches|uses|sends|runs|authorizes';
const ACTOR = new RegExp(`\\b(Coordinator|Stream Driver|Driver|author|worker)s?(?=\\s+(?:then |also |first |now |only )?(?:${VERBS})\\b)`, 'g');
const lastActor = (text) => [...text.matchAll(ACTOR)].at(-1)?.[1] ?? null;
const subjectOf = (parts, i, verb) => {
  const at = parts[i].search(verb);
  if (at < 0) return null;
  return lastActor(parts[i].slice(0, at + parts[i].slice(at).match(verb)[0].length))
    ?? (/^It\b/.test(parts[i]) && i > 0 ? lastActor(parts[i - 1]) : null);
};
const actorDoes = (t, pattern, verb, actor) => {
  const parts = fullSentences(t);
  return parts.some((s, i) => !NEG.test(s.replace(/\bwithout writes\b/g, '')) && pattern.test(s)
    && subjectOf(parts, i, verb) === actor);
};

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
// Wave 2 needs both prerequisites, joined by "and" in one sentence or by an
// "It also requires" sentence; "or" makes either one sufficient and fails.
const LIVE = /\blive checks pass(?:es|ed)?\b|\bpass(?:ing|ed) live checks\b/i;
const SIGN_IN = /\biobox (?:completes|has completed|completed) Antigravity sign-in\b|\bcompleted Antigravity sign-in on iobox\b|\bAntigravity sign-in on iobox (?:is |has )?complete[sd]?\b/i;
const wave2Gated = (t) => {
  const parts = fullSentences(t);
  return parts.some((s, i) => {
    if (!/\bWave 2 \(v0\.93\.0\)/.test(s) || !/\b(?:only after|requires?)\b/i.test(s)) return false;
    const next = parts[i + 1] ?? '';
    const unit = /^It also (?:requires|needs)\b/.test(next) ? `${s} ${next}` : s;
    const live = unit.search(LIVE);
    const sign = unit.search(SIGN_IN);
    if (live < 0 || sign < 0) return false;
    const between = unit.slice(Math.min(live, sign), Math.max(live, sign));
    return !/\b(?:or|either)\b/i.test(between) && /\band\b|\bplus\b|\bas well as\b|\. It also (?:requires|needs)\b/.test(between);
  });
};
// The Wave 2 seat set is closed: the subject naming exactly the three mixed
// Research roles and the explainer admits no other seat.
const SEATS = /\bthe three mixed Research roles,? (?:and|or) the explainer\b|\bthe explainer (?:and|or) the three mixed Research roles\b/i;
const OTHER_SEAT = /\b(?:plus|also|as well as)\b|\b(?:Stream Driver|Coordinator|author|reviewer|auditor|adviser|judge|scout|seat|role)s?\b/i;
const seatSubject = (s) => (s.split(/[:;]/).find((part) => SEATS.test(part)) ?? '')
  .split(/\b(?:then |now )?(?:move|moves|take|takes|use|uses|switch|switches)\b/)[0];
const wave2Seats = (t) => fullSentences(t).some((s) => /one-hop/.test(s) && /failover/.test(s) && /claudeAgent/.test(s)
  && SEATS.test(s) && !OTHER_SEAT.test(seatSubject(s).replace(SEATS, ''))
  && /(?:only on recognized quota exhaustion|on recognized quota exhaustion only)(?!,? (?:or|and)\b)/i.test(s));
// The expected send ban is masked so "never" cannot hide a receive or use permission beside it.
const SEND_BAN = /\bnever (?:send|use|exchange|receive)s?(?: (?:or|nor|and) (?:send|use|exchange|receive)s?)? (?:any )?AXSTACK-MSG v1\b/g;
const tier2Messaging = (t) => fullSentences(t).some((s) => /\b(?:Tier-2|workers)\b/i.test(s) && /AXSTACK-MSG/i.test(s)
  && /\b(?:send|receiv|use|exchang|accept|get|read)\w*|\bnotices?\b/i.test(s.replace(SEND_BAN, '')));
// "without failover" states a hold, so it never counts as a failover grant.
const grantsFailover = (text) => sentences(text).some((c) => !NEG.test(c)
  && /\b(?:auth|timeout|refusal)\b/i.test(c) && /fails? over|failover/i.test(c.replace(/\bwithout (?:a |any )?failover\b/gi, '')));
const PROOF = /\bauthor\b[^,.;]*\bproves\b[^.;]*\bcheckout\b/;
const ENROLL = /\bDriver\b[^,.;]*\benrolls?\b[^.;]*\bauthoriz\w*[^.;]*\bbinds?\b[^.;]*\bwrite turn\b/;
const PROOF_INDEPENDENT = /\b(?:without (?:waiting for |any )?(?:the )?(?:author(?:'s)? )?(?:checkout )?proof|before (?:the )?(?:author(?:'s)? )?(?:checkout )?proof|before the author proves|regardless of (?:the )?(?:checkout )?proof|ahead of (?:the )?(?:checkout )?proof)\b/i;
const PROTOCOL_ALLOWS = /\b(?:where|when|as|if) the protocol allows\b/i;
const siblingRoute = (t) => {
  const parts = fullSentences(t);
  return parts.some((s, i) => /\bverified sibling Drivers\b/i.test(s) && PROTOCOL_ALLOWS.test(s)
    && !sentences(s).some((c) => /sibling/i.test(c) && NEG.test(c))
    && (/AXSTACK-MSG v1/.test(s) || (i > 0 && /AXSTACK-MSG v1/.test(parts[i - 1]) && /\b(?:these|such|the same) messages\b|\bthem\b/i.test(s))));
};

const contradictions = [
  (t) => coordinatorClauses(t).some((c) => tuples(c).some((tuple) => !ALLOWED.includes(tuple))),
  (t) => asserted(t, /Coordinator/, /\b(?:start|launch)/i, /Driver/,
    /without (?:an? )?(?:explicit )?user (?:grant|request)|spontaneous|implicit/i),
  (t) => asserted(t, /Stream Drivers?\b[^.;]*\b(?:binds?|runs?|uses?)\b[^.;]*\bantigravity\b/i),
  (t) => asserted(t, /\b(?:Tier-2|workers)\b[^.;]*\blaunch(?:es)? (?:a |the |any )?(?:Stream )?Drivers?\b/i),
  (t) => asserted(t, /AXSTACK-MSG/i, /grants? authority|carr(?:y|ies) commands|mutates? state|launch(?:es)? work/i),
  (t) => asserted(t, /AXSTACK-MSG/i, /\b(?:Tier-2|workers)\b/i),
  tier2Messaging,
  (t) => asserted(t, /\bTiers exchange\b/i),
  // A denial for every sibling contradicts the verified route; one limited to unverified siblings is accurate.
  (t) => sentences(t).some((c) => NEG.test(c) && /\bsibling(?:s| Drivers?)\b/i.test(c) && !/\bunverified\b/i.test(c)
    && /\b(?:exchange|send|receive|use)\b/i.test(c)),
  (t) => asserted(t, /\bsibling/i, /\b(?:even (?:when|if)|regardless of)\b[^.;]*\bprotocol\b/i),
  (t) => /(?<![\w-])axstack-driver\b/.test(t),
  (t) => asserted(t, /backstop/i, /\b(?:re-?launch|restart)/i),
  (t) => asserted(t, /claim|fence|proves?|enrolls/i,
    /\bafter (?:each |the |any |its )?(?:author )?(?:writes?|writing|edits?|editing|launch(?:es|ing)?)\b/i),
  (t) => asserted(t, /\bacquires?\b[^.;]*\b(?:once|after|when)\b[^.;]*\blaunch/i),
  (t) => asserted(t, /\bbinds?\b[^.;]*\bafter (?:sending|it sends) proceed|\bafter (?:sending|it sends) proceed\b[^.;]*\bbinds?\b/i),
  (t) => asserted(t, /\bDrivers?\b[^,.;]*\bproves?\b/),
  (t) => fullSentences(t).some((s) => /\b(?:enroll|authoriz|bind)\w*/i.test(s) && PROOF_INDEPENDENT.test(s)),
  waveMismatch,
  (t) => asserted(t, /Wave 2/, /\blive checks (?:fail|skip)|\b(?:fail(?:s|ing|ed)?|skip(?:s|ping|ped)?) live checks|\bskip(?:s|ping|ped)?\b[^.;]*\bsign-in|\bwithout\b[^.;]*\bsign-in/i),
  (t) => asserted(t, /one-hop|failover/i, /\b(?:all|every|any) (?:mixed )?Research roles?\b|quota exhaustion,? (?:or|and)\b/i),
  grantsFailover,
  // Wave 2 ships in the v0.93.0 source, so calling it planned contradicts the installed binding,
  // and a readback alone never activates a quota signature (only a code change adds one).
  (t) => /\b[Pp]lanned Wave 2\b|\bWave 2 \(planned/.test(t),
  (t) => asserted(t, /quota readback/i, /\bactivat/i),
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
  // DOC-4: one Stream Driver per stream or its rotation successor, on the Coordinator's host or a linked worker.
  launch: [(t) => requires(t, /Coordinator/, /(?:its|the Coordinator's) (?:own )?host or a linked worker/i, /t3_thread_launch/,
    /\bone Stream Driver\b/, /per stream|each stream/i, /\bor (?:its|that stream's) rotation successor\b/i, /explicit user (?:grant|request)/),
  /one Stream Driver/, 'After an explicit user grant, a Coordinator launches one Stream Driver per stream or its rotation successor through t3_thread_launch on its host or a linked worker.',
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
  siblings: [siblingRoute, /sibling/,
    'Verified sibling Drivers also exchange AXSTACK-MSG v1 messages where the protocol allows.',
    [/(?:where|when|as|if) the protocol allows/gi, 'even when the protocol denies the exchange']],
  msgBan: [(t) => fullSentences(t).some((s) => /Tier-2 workers/.test(s) && /\bnever (?:send|use|exchange)s?\b[^.]*AXSTACK-MSG v1/.test(s)),
    /\bnever (?:send|use)/, 'Tier-2 workers report back through native task handback and never send AXSTACK-MSG v1.',
    [/never (send|use)/g, 'also $1']],
  handback: [(t) => requires(t, /\breport/i, /native task handback/i),
    /handback/, 'Native task handback carries their reports.', [/native task handback/gi, 'AXSTACK-MSG v1']],
  // The Coordinator is the subject of both the pre-launch acquire and the pre-proceed bind.
  claim: [(t) => actorDoes(t, /\bacquires\b[^.;]*\bscope claim\b[^.;]*\bbefore (?:launching|it launches)\b|\bbefore (?:launching|it launches)\b[^.;]*\bacquires\b[^.;]*\bscope claim\b/i, /\bacquires\b/, 'Coordinator')
    && actorDoes(t, /\bbinds\b[^.;]*\bbefore (?:sending|it sends) proceed\b/i, /\bbinds\b/, 'Coordinator'),
  /scope claim|(?:sending|sends) proceed/i,
  "The Coordinator acquires the stream's scope claim with scope-claim before launching its Stream Driver. It binds the claim before it sends proceed.",
  [/before (?:sending|it sends) proceed/gi, 'after sending proceed']],
  // The Stream Driver expands before every write, child and PR.
  expand: [(t) => fullSentences(t).some((s, i, parts) => /\bbound claim\b/.test(s) && subjectOf(parts, i, /\bexpands\b/) === 'Stream Driver'
    && ((tail) => /\bwrit(?:e|es|ing)\b/i.test(tail) && /\bchild\b/.test(tail) && /\bPRs?\b/.test(tail))(s.slice(Math.max(0, s.search(/\bbefore\b/i))))
    && /\bbefore\b/i.test(s) && !/\bafter\b/i.test(s)),
  /bound claim/, 'Before any write, child or PR, the Stream Driver checks the bound claim and expands it.',
  [/\bchild\b/g, 'branch']],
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
  wave2Gate: [wave2Gated, /v0\.93\.0/,
    'Wave 2 (v0.93.0) requires passing live checks and completed Antigravity sign-in on iobox.',
    [/live checks pass\w*|passing live checks/gi, 'live checks fail']],
  wave2Scope: [wave2Seats, /one-hop/,
    'Only on recognized quota exhaustion do the three mixed Research roles and the explainer take one-hop failover to claudeAgent.',
    [/three mixed Research roles/gi, 'all mixed Research roles']],
  dormant: [(t) => requires(t, /Wave 2/, /quota-signature list/, /empty/, /dormant/, /every quota failure holds until/,
    /code change/, /verified/),
  /dormant/, 'Wave 2 leaves the production quota-signature list empty, so failover stays dormant and every quota failure holds until a code change adds a verified signature.',
  [/every quota failure holds until/g, 'every quota failure fails over until']],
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
    'claudeFamily', 'wave1', 'wave2Gate', 'wave2Scope', 'dormant', 'failHold'],
  'docs/workflows.md': ['launch', 'driverModel', 'roleIds', 'workerLaunchBan', 'message', 'siblings', 'msgBan', 'handback',
    'claim', 'expand', 'proof', 'enroll', 'authorCheck', 'backstop', 'family', 'claudeFamily', 'wave1', 'wave2Gate',
    'wave2Scope', 'dormant', 'failHold', 'retryRef'],
  'docs/installation.md': ['launch', 'driverModel', 'roleIds', 'wave1', 'wave2Gate', 'wave2Scope', 'dormant', 'failHold', 'iobox'],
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
  'Tier-2 workers never send AXSTACK-MSG v1 but may receive its notices.',
  'Tiers exchange queued messages.',
  'Sibling Drivers never exchange it.',
  'Sibling Drivers never exchange AXSTACK-MSG v1.',
  'Verified sibling Drivers exchange messages even when the protocol denies the exchange.',
  'Mixed adds axstack-driver-medium.',
  'Stream Drivers run on antigravity.',
  'Tier-2 workers may launch a Stream Driver.',
  'The backstop restarts a stalled live Driver.',
  'The Coordinator acquires the scope claim after launching the Stream Driver.',
  'The Coordinator acquires the claim once the Driver is launched.',
  'The Coordinator binds the claim after sending proceed.',
  'The Driver proves the checkout in a read-only turn.',
  'The Driver enrolls the checkout, authorizes and binds the write turn before checkout proof.',
  'The Driver authorizes and binds the write turn without waiting for checkout proof.',
  'Planned Wave 2 is live in v0.92.0.',
  'Planned Wave 2 (v0.93.0) applies after live checks fail.',
  'Planned Wave 2 applies when iobox skips Antigravity sign-in.',
  'Planned Wave 2 (v0.93.0) applies only after live checks pass and iobox completes Antigravity sign-in.',
  'A real quota readback activates quota signatures.',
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
  'Unverified sibling Drivers never exchange AXSTACK-MSG v1.',
  'Auth, timeout and refusal failures never fail over.',
  'Auth, timeout and refusal failures still hold without failover.',
];
for (const path of Object.keys(tierDocs)) test(`three-tier contradictions in ${path}`, () => {
  const text = read(path);
  expect(clean(text)).toBe(true);
  for (const sentence of rejected) expect(clean(`${text}\n${sentence}`), sentence).toBe(false);
  for (const sentence of kept) expect(clean(`${text}\n${sentence}`), sentence).toBe(true);
});

// Recorded review probes stay encoded on the ordinary entry point: [id, pages, edit, page still valid].
// An edit is [from, to] on whitespace-normalized text without backticks, or { append }.
// A probe whose anchor a later rewording removed is skipped until it is re-anchored.
const pageOk = (path, text) => tierDocs[path].every((key) => facts[key][0](text)) && clean(text);
const C = 'docs/concepts.md';
const W = 'docs/workflows.md';
const I = 'docs/installation.md';
const R = 'README.md';
const probes = [
  ['F2 same-clause Tier-2 receive', [C, W], ['Tier-2 workers never send AXSTACK-MSG v1;', 'Tier-2 workers never send AXSTACK-MSG v1 but may receive its notices;'], false],
  ['receive beside handback', [C, W], ['through native task handback.', 'through native task handback but may receive AXSTACK-MSG v1 notices.'], false],
  ['handback and send ban joined', [C, W], ['Tier-2 workers never send AXSTACK-MSG v1; they report back through native task handback.', 'Tier-2 workers report back through native task handback and never send AXSTACK-MSG v1.'], true],
  ['Wave 2 prerequisites joined by or', [C, I, W], ['live checks pass and iobox completes', 'live checks pass or iobox completes'], false],
  ['Wave 2 live checks fail', [C, I, W], ['live checks pass and', 'live checks fail and'], false],
  ['Wave 2 sign-in skipped', [C, I, W], ['iobox completes Antigravity sign-in', 'iobox skips Antigravity sign-in'], false],
  ['Wave 2 prerequisites split', [C, I, W], ['Wave 2 (v0.93.0) ships in this source, and its rollout applies only after live checks pass and iobox completes Antigravity sign-in:', 'Wave 2 (v0.93.0) ships in this source, and its rollout requires passing live checks. It also requires completed Antigravity sign-in on iobox:'], true],
  ['Wave 2 requires wording', [C, I, W], ['applies only after live checks pass and iobox completes Antigravity sign-in:', 'requires passing live checks and completed Antigravity sign-in on iobox:'], true],
  ['Wave 2 adds the Stream Driver', [C, I, W], ['the three mixed Research roles and the explainer then move', 'the three mixed Research roles and the explainer plus the Stream Driver then move'], false],
  ['Wave 2 all Research roles', [C, I, W], ['the three mixed Research roles', 'all mixed Research roles'], false],
  ['Wave 2 provider overload', [C, I, W], ['on recognized quota exhaustion only', 'on recognized quota exhaustion or provider overload'], false],
  ['Stream Driver binds the claim', [C], ['launching its Stream Driver, and binds it before sending proceed.', 'launching its Stream Driver. The Stream Driver binds the claim before sending proceed.'], false],
  ['Stream Driver binds the claim', [W], ['Stream Driver and binds it before sending proceed.', 'Stream Driver. The Stream Driver binds the claim before sending proceed.'], false],
  ['bind after proceed', [C, W], ['binds it before sending proceed', 'binds it after sending proceed'], false],
  ['bind before it sends proceed', [C, W], ['before sending proceed', 'before it sends proceed'], true],
  ['claim split with Coordinator subject', [C], ['launching its Stream Driver, and binds it before sending proceed.', 'launching its Stream Driver. The Coordinator binds the claim before sending proceed.'], true],
  ['acquire once launched', [C], ['with scope-claim before launching its Stream Driver,', 'with scope-claim once its Stream Driver is launched,'], false],
  ['expand gerund targets', [C, W], ['The Stream Driver checks the bound claim and expands it before any write, child or PR.', 'The Stream Driver checks and expands the bound claim before writing, launching a child, or opening a PR.'], true],
  ['expand drops child', [C, W], ['before any write, child or PR', 'before any write or PR'], false],
  ['expand drops PR', [C, W], ['before any write, child or PR', 'before any write or child'], false],
  ['enroll without waiting for proof', [C], ['then authorizes and binds the write turn.', 'then authorizes and binds the write turn without waiting for checkout proof.'], false],
  ['enroll without waiting for proof', [W], ['authorizes and binds the write turn,', 'authorizes and binds the write turn without waiting for checkout proof,'], false],
  ['enroll before checkout proof', [C], ['then authorizes and binds the write turn.', 'then authorizes and binds the write turn before checkout proof.'], false],
  ['enroll reverse causal order', [C], ['The Driver enrolls that checkout, then authorizes and binds the write turn.', 'Only after the author proves its checkout does the Driver enroll that checkout, authorize and bind the write turn.'], true],
  ['siblings lose protocol qualifier', [C, W], ['verified sibling Drivers where the protocol allows,', 'verified sibling Drivers,'], false],
  ['siblings despite protocol denial', [C, W], ['verified sibling Drivers where the protocol allows,', 'verified sibling Drivers even when the protocol denies the exchange,'], false],
  ['sibling route removed', [C, W], [', plus verified sibling Drivers where the protocol allows,', ''], false],
  ['sibling route in its own sentence', [C], ['The Coordinator and its Stream Drivers, plus verified sibling Drivers where the protocol allows, exchange queued AXSTACK-MSG v1 messages that carry data only;', 'The Coordinator and its Stream Drivers exchange queued AXSTACK-MSG v1 messages that carry data only. Verified sibling Drivers can also exchange these messages where the protocol allows;'], true],
  ['sibling route in its own sentence', [W], ['The Coordinator and its Stream Drivers, plus verified sibling Drivers where the protocol allows, exchange queued AXSTACK-MSG v1 messages that carry data only.', 'The Coordinator and its Stream Drivers exchange queued AXSTACK-MSG v1 messages that carry data only. Verified sibling Drivers can also exchange these messages where the protocol allows.'], true],
  ['unverified siblings restricted', [R, C, W], { append: 'Unverified sibling Drivers never exchange AXSTACK-MSG v1.' }, true],
  ['every sibling denied', [R, C, W], { append: 'Sibling Drivers never exchange it.' }, false],
  ['linked-worker placement widened', [C, I, W], ['on its host or a linked worker', 'on any host'], false],
  ['rotation successor dropped', [C, I, W], ['per stream or its rotation successor', 'per stream'], false],
  ['rotation successor widened to failure replacements', [C, I, W], ['or its rotation successor', 'or any failure replacement'], false],
  ['sibling route as message path', [C], ['The Coordinator and its Stream Drivers, plus verified sibling Drivers where the protocol allows, exchange queued AXSTACK-MSG v1 messages that carry data only;', 'Only data travels in queued AXSTACK-MSG v1 messages between the Coordinator and its Stream Drivers, including verified sibling Drivers where the protocol allows;'], true],
  ['auth hold without failover', [C, I, W], ['Auth, timeout and refusal failures still hold.', 'Auth, timeout and refusal failures still hold without failover.'], true],
];
for (const [id, pages, edit, valid] of probes) for (const path of pages) {
  const source = norm(read(path));
  const anchored = 'append' in edit || source.includes(edit[0]);
  test.skipIf(!anchored)(`three-tier probe in ${path}: ${id}`, () => {
    const mutated = 'append' in edit ? `${source} ${edit.append}` : source.replace(edit[0], edit[1]);
    expect(mutated).not.toBe(source);
    expect(pageOk(path, mutated)).toBe(valid);
  });
}
