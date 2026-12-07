import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, loadedReferences, prohibits, requires, sentences } from './prose-contract.js';

const read = (path) => readFileSync(`${import.meta.dir}/../../skills/${path}`, 'utf8');
const runtime = read('axstack/references/t3-runtime.md')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').replace(/\s+/g, ' ');

// Instruction contracts, not a simulated T3 implementation or proof of compliance.
// Existing runtime tests cover provider discipline and isolated author bootstrap.
function rule(name, concepts, rewording, direction, inverse, ban, source = runtime) {
  test(`multi-driver: ${name}; removal/inversion red, rewording green`, () => {
    checkRule(source, (text) => ban ? prohibits(text, ban, ...concepts) : requires(text, ...concepts),
      rewording, [[direction, inverse]], concepts);
  });
}

rule('Coordinator coordinates project Drivers with scoped Workers',
  [/logical/i, /Coordinator/i, /can coordinate|supports/i, /multiple project-bound drivers/i, /each/i, /multiple scoped Workers/i, /T3 delegation/i],
  'A logical Coordinator supports multiple project-bound drivers, each using T3 delegation for multiple scoped Workers.',
  /can coordinate|supports/i, 'must not coordinate');
rule('reuse a suitable current Coordinator',
  [/reuse|retain/i, /suitable|appropriate/i, /current Coordinator/i],
  'Retain the appropriate current Coordinator.', /reuse|retain/i, 'replace');
rule('suggest a new Coordinator only when useful',
  [/suggest|propose/i, /new Coordinator/i, /only/i, /useful|helps/i],
  'Propose a new Coordinator only when it helps.', /only/i, 'even when it is not');
rule('every top-level launch requires explicit user request',
  [/every|each/i, /top-level/i, /thread launch/i, /requires?|needs?/i, /explicit user request/i],
  'Each top-level thread launch needs an explicit user request.', /requires?|needs?/i, 'does not require');
rule('resume preserves accepted explicit launch authority',
  [/resume/i, /preserve|retain/i, /existing|prior/i, /explicit/i, /accepted authorization/i, /scope/i],
  'On resume, retain prior explicit accepted authorization within its scope.', /preserve|retain/i, 'discard');
rule('skill grants no blanket launch permission',
  [/skill/i, /grant/i, /blanket/i, /launch permission/i],
  'The skill never grants blanket launch permission.', /never grants?/i, 'grants', /never grants?/i);
rule('cross-project work uses the right bound driver',
  [/cross-project work/i, /use|route/i, /correct|matching/i, /project-bound driver/i, /t3_thread_launch/i, /workspaceStrategy/i],
  'Route cross-project work through the matching project-bound driver using t3_thread_launch with workspaceStrategy.',
  /correct|matching/i, 'arbitrary');
rule('a local task cannot select another project',
  [/local/i, /delegate_task/i, /select/i, /another project/i],
  'A local delegate_task cannot select another project.', /cannot/i, 'can', /cannot/i);
rule('invalid project routing is not retried unchanged',
  [/retry/i, /same|unchanged/i, /invalid/i, /project/i, /request/i],
  'Never retry an unchanged invalid project request.', /never/i, 'always', /never/i);
rule('missing launch authorization holds only that launch',
  [/missing|absent/i, /launch authorization/i, /hold/i, /only/i, /affected launch/i],
  'With absent launch authorization, hold only the affected launch.', /only/i, 'everything including');
rule('one blocked launch leaves independent authorized work running',
  [/blocked launch/i, /continue|advance/i, /independent authorized work/i],
  'After a blocked launch, advance independent authorized work.', /continue|advance/i, 'stop');
rule('logical ownership survives null native parent',
  [/record|store/i, /logical coordinator link/i, /separately/i, /native parentThreadId/i, /null/i],
  'Store the logical coordinator link separately from native parentThreadId, including when null.', /separately/i, 'only as');
rule('driver inventory pins links and responsibility',
  [/(?:record|store) (?:its|the)/i, /each driver/i, /exact/i, /link/i, /project/i, /worktree/i, /scope/i, /owner/i, /record pointer/i],
  'For each driver, store its exact link, project, worktree, scope, owner and record pointer.', /(?:record|store) (?:its|the)/i, 'omit');
rule('handbacks carry acceptance, completion, dependencies and holds',
  [/record|store/i, /acceptance/i, /completion/i, /handbacks/i, /dependencies/i, /held state/i, /resume condition/i],
  'Store acceptance and completion handbacks, dependencies, held state and resume condition.', /record|store/i, 'omit');
rule('each driver owns its forge, watch and record',
  [/each driver/i, /owns/i, /own PR mutations/i, /watches/i, /sole/i, /own run record/i],
  'Each driver owns its own PR mutations and watches and is sole writer of its own run record.', /owns/i, 'must not own');
rule('Coordinator owns aggregate coordination',
  [/Coordinator/i, /owns/i, /aggregate coordination/i],
  'Aggregate coordination is what the Coordinator owns.', /owns/i, 'must not own');
rule('competing writers stay forbidden',
  [/competing writers/i, /candidate/i, /record/i, /across drivers/i],
  'Never allow competing writers for a candidate or record across drivers.', /never allow/i, 'allow', /never allow/i);
rule('Implement waits only after remaining work is held',
  [/end the turn waiting on the decision/i, /when|once/i, /all remaining authorized work/i, /is held/i],
  'Once all remaining authorized work is held, end the turn waiting on the decision.',
  /when|once/i, 'even before', undefined, read('axstack-implement/SKILL.md').replace(/\s+/g, ' '));

test('multi-driver guidance is loaded through existing shared entry points', () => {
  for (const path of ['axstack/references/routing.md', 'axstack/references/lifecycle.md',
    'axstack/references/run-record.md', 'axstack-implement/SKILL.md']) {
    const links = loadedReferences(read(path));
    expect(links.some((link) => /t3-runtime\.md#coordinating-multiple-drivers$/.test(link)), path).toBe(true);
  }
});

rule('Coordinator owns overall outcome across projects',
  [/Coordinator/i, /owns/i, /overall outcome/i, /coordinates/i, /across projects/i],
  'The Coordinator owns the overall outcome and coordinates work across projects.', /owns/i, 'abandons');
rule('Driver owns project delivery',
  [/Driver/i, /owns/i, /delivery/i, /one project/i, /implementation/i, /review/i, /merge/i, /deployment/i],
  'A Driver owns delivery within one project: implementation, review, merge and deployment.', /owns/i, 'abandons');
rule('Worker performs bounded driver task',
  [/Worker/i, /performs/i, /bounded task/i, /for a Driver/i, /authoring/i, /research/i, /review/i],
  'A Worker performs a bounded task for a Driver, including authoring, research or review.', /performs/i, 'rejects');
rule('parent is a relationship rather than role',
  [/parent/i, /describes/i, /relationship/i, /not/i, /role name/i],
  'Parent describes a relationship, not a role name.', /not/i, 'also', /not/i);

// CAP-6 Coordinator streams (spec #781 CRD-1..4, DOC-1 rules 1-7 + Opus Coordinator amendment).
// Clause frames: a clause is owned only when a frame's head plus its typed slots
// account for every word. Slots own their connective (all = and, either = or,
// set = inert subject list, order = causal before/after), members match once in
// any order, and nothing is optional. Each frame names a topic: every clause on
// that topic must be owned (closed world), and every permissive clause in the
// stream and fence recipes must be owned too (census). These are prose checks of
// the shipped instructions, not proof of runtime compliance.
const repoRoot = `${import.meta.dir}/../..`;
const norm = (text) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').replace(/\s+/g, ' ');
const CANON = [
  [/\bneither ([^.;]+?) nor ([^.;]+?) (?:may|can|shall|must|will)(?= )/gi, '$1 and $2 never'],
  [/\b(?:must not|must never|may not|may never|cannot|can not|shall not|do not|does not)\b/gi, 'never'],
  [/\b(?:no later than|at or before|on or before|not after)\b/gi, 'by'],
  [/\bprior to\b/gi, 'before'],
];
const prepare = (text) => CANON.reduce((acc, [from, to]) => acc.replace(from, to), norm(text));
const clausesOf = (text) => sentences(text).map((s) => s.trim().replace(/[.!?:]$/, '')).filter(Boolean);
const slice = (raw, from, to) => raw.slice(raw.indexOf(from) + (from.startsWith('### ') ? from.length : 0), raw.indexOf(to));
// A whole section, without its headings and list markers, so each numbered step is its own clause.
const section = (raw, from, to) => slice(raw, from, to).replace(/^#{2,3} .*$/gm, '').replace(/^\s*(?:\d+\.|-)\s+/gm, '');

function sourcesFrom(files) {
  const rt = files['axstack/references/t3-runtime.md'];
  return {
    streams: prepare(slice(rt, '### Coordinator streams', '## Waiting turns')),
    fence: prepare(slice(rt, 'Under a `scope-claim.js` claim', 'Keep `t3_thread_launch` for top-level')),
    specs: prepare(section(rt, '## Stream specs, scope and placement', '## Stream rotation')),
    rotation: prepare(section(rt, '## Stream rotation', '## Bounded recovery boundary')),
    runtime: prepare(rt),
    contracts: prepare(files['axstack/references/contracts.md']),
    hygiene: prepare(files['axstack/references/workspace-hygiene.md']),
    cleanup: prepare(files['axstack-cleanup/SKILL.md']),
    artifacts: prepare(files['axstack/references/local-artifacts.md']),
    fleet: prepare(files['axstack/references/fleet-verification.md']),
  };
}
const FILES = ['axstack/references/t3-runtime.md', 'axstack/references/contracts.md', 'axstack/references/workspace-hygiene.md',
  'axstack-cleanup/SKILL.md', 'axstack/references/local-artifacts.md', 'axstack/references/fleet-verification.md'];
const shippedFiles = Object.fromEntries(FILES.map((path) => [path, read(path)]));
const shipped = sourcesFrom(shippedFiles);

const all = (...items) => ({ kind: 'all', items });
const either = (...items) => ({ kind: 'either', items });
const set = (...items) => ({ kind: 'set', items });
const order = (...items) => ({ kind: 'order', items });
const GLUE = {
  all: /^(?:and|plus)?$/i, either: /^(?:or)?$/i, set: /^(?:and|or|plus)?$/i,
  step: /^(?:and )?(?:then)?$/i, last: /^(?:and )?(?:then|before)$/i, reverse: /^(?:only )?(?:after|once)$/i,
};
const bounded = (re) => new RegExp(`(?<![\\w-])(?:${re.source})(?![\\w-])`, `${re.flags.replace(/[gy]/g, '')}g`);
const glueWords = (glue) => glue.replace(/[,;]|:(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();

function locate(text, { kind, items }) {
  const hits = [];
  for (const item of items) {
    const found = [...text.matchAll(bounded(item))];
    if (found.length !== 1) return null;
    hits.push({ at: found[0].index, end: found[0].index + found[0][0].length, text: found[0][0] });
  }
  const sorted = [...hits].sort((a, b) => a.at - b.at);
  if (sorted.slice(1).some((hit, i) => hit.at < sorted[i].end)) return null;
  const glues = sorted.slice(1).map((hit, i) => text.slice(sorted[i].end, hit.at));
  const words = glues.map(glueWords);
  if (kind === 'order') {
    const forward = hits.every((hit, i) => i === 0 || hit.at > hits[i - 1].at);
    const backward = hits.length === 2 && hits[1].at < hits[0].at;
    if (forward) {
      if (!words.slice(0, -1).every((w) => GLUE.step.test(w)) || !GLUE.last.test(words.at(-1))) return null;
    } else if (!backward || !GLUE.reverse.test(words[0])) return null;
  } else {
    if (!words.every((word) => GLUE[kind].test(word))) return null;
    if (kind === 'either' && !words.at(-1)) return null;
  }
  return { hits, sorted, glues, at: sorted[0].at, end: sorted.at(-1).end };
}

const form = (head, slots = {}) => {
  if (/[,;]|(?<!\(\?): /.test(head.source)) throw new Error(`form head must not contain , ; or ": " (${head.source})`);
  return { head, slots };
};
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const lit = (clause) => form(new RegExp(`^${escapeRe(glueWords(clause))}$`, 'i'));
function accept({ head, slots }, clause) {
  let rest = clause;
  for (const [name, group] of Object.entries(slots)) {
    const found = locate(rest, group);
    if (!found) return false;
    rest = `${rest.slice(0, found.at)}§${name}§${rest.slice(found.end)}`;
  }
  return head.test(glueWords(rest));
}

const frames = [];
const frame = (name, src, topic, ...alternatives) =>
  frames.push({ name, src, topic, alternatives: alternatives.map((alt) => [alt].flat()) });
const owned = (src, clause) => frames.some((f) => f.src === src && f.alternatives.some((alt) => alt.some((one) => accept(one, clause))));
const holds = (f, clauses) => f.alternatives.some((alt) => alt.every((one) => clauses.some((c) => accept(one, c))))
  && clauses.filter((c) => f.topic.test(c)).every((c) => owned(f.src, c));
const PERMISSIVE = /\b(?:may|can|could|might|optional(?:ly)?|unless|except|convenient|by default|skip\w*|waiv\w*|ignor\w*|regardless|even if|even when|favor|discard\w*|bypass\w*)\b/i;
const CENSUS = ['streams', 'fence', 'specs', 'rotation'];
function verdict(sources) {
  const failed = frames.filter((f) => !holds(f, clausesOf(sources[f.src]))).map((f) => f.name);
  for (const src of CENSUS) {
    if (clausesOf(sources[src]).some((c) => PERMISSIVE.test(c) && !owned(src, c))) failed.push(`permissive census (${src})`);
  }
  return failed;
}

// ---- streams (t3-runtime.md "Coordinator streams") ----------------------------------------------------
frame('Neon Coordinator transport', 'streams', /acp-mcp-call/,
  lit('A Neon Coordinator reaches T3 tools via $T3_ACP_MCP_NODE acp-mcp-call'));
const selfBinding = form(/^Before its first launch the Coordinator reads t3_thread_configure\(\{threadId:<self>\}\) and (?:accepts only|only accepts) (?:either )?§binding§$/i,
  { binding: either(/antigravity\/gemini-4-neon at thought_level high/, /claudeAgent\/claude-opus-5-5 at effort high/) });
frame('Coordinator self-binding accepts either high binding', 'streams',
  /gemini-4-neon|claude-opus-5-5|thought_level|orchestrator_capabilities|lower effort/,
  [selfBinding, lit('When that read omits options use the model default from orchestrator_capabilities()'),
    lit('a missing or lower effort holds'), lit('An antigravity/claude-opus-5-5 Coordinator is never accepted')]);
frame('Coordinator runs no authors, execution, diligence, reviewers or watches', 'streams',
  /\b(?:authors?|execution investigators?|diligence|reviewers?|PR watch(?:es)?|triage)\b/i,
  [form(/^The Coordinator never (?:runs?|dispatch(?:es)?|starts?) §seats§$/i,
    { seats: set(/authors/, /execution investigators/, /diligence/, /reviewers/, /PR watches/) }),
  lit('it delegates only closed report-only triage seats')]);
frame('stream ledger location and columns', 'streams', /Stream ledger|envelope\.js header/,
  [lit('Its ## Stream ledger lives in progress.md under <git-common-dir>/axstack/runs/<run>/, or ~/.local/state/axstack/coordinator-runs/<coordinatorThreadId>/ across repositories (outside ~/.t3/, retired on settle)'),
    lit('Its columns are the envelope.js header, keyed by a unique ^[a-z0-9-]{1,22}$ streamKey')]);
frame('ledger rows apply after advance under the lock', 'streams', /envelope\.js ledger-apply|dirfd flock/,
  form(/^Change rows only with §seq§ under the dirfd flock compare-and-swap$/i,
    { seq: order(/envelope\.js advance/, /envelope\.js ledger-apply/) }),
  [form(/^For a ledger row change run envelope\.js advance first and project it with envelope\.js ledger-apply second$/i),
    form(/^Keep both under the dirfd flock compare-and-swap$/i)]);
frame('pending effects replay in order and ack after reread', 'streams', /pendingEffects|effectSeq/,
  form(/^After each advance or restart drain unapplied pendingEffects per stream by ascending effectSeq §steps§$/i,
    { steps: order(/ledger-apply the exact saved tuple/, /reread progress\.md/, /advance ack/) }));
frame('outgoing sends replay saved bytes and keep ambiguous reservations', 'streams', /\bsend\b|pendingSends|reservation|\bsent\b/,
  [lit('Advance send before dispatch with the envelope ID as clientRequestId'),
    lit('A retry replays the saved pendingSends.wireText with that clientRequestId instead of a new send'),
    lit('An ambiguous send keeps its reservation'),
    form(/^§seq§$/i, { seq: order(/positive native submission evidence/, /advance sent/) })]);
frame('peers enroll only from native provenance', 'streams', /\bpeers?\b|\bsiblings?\b|msg-state\.json/i,
  lit('A Driver keeps msg-state.json beside progress.md, binds the Coordinator peer from native senderThreadId or delegatedFrom, enrolls a sibling only from a verified Coordinator notice (refs:[{kind:"thread",value}]) plus its t3_thread_read, and removes peers on settle'));
frame('each user grant authorizes one Driver launch for its stream', 'streams', /\bgrant\b|\bgrants\b/i,
  [form(/^(?:each|every|a) (?:user grant|grant from the user) (?:authori[sz]es|permits|allows) (?:exactly one|a single|only one) Driver launch (?:for|per) (?:one|its|that|the) stream$/i),
    // A sibling clause that mentions a grant but grants nothing new.
    lit('retries reuse g<N>, a later grant takes a new streamKey, and the receipt is persisted')]);
frame('the Coordinator makes zero spontaneous launches', 'streams', /spontaneous|unsolicited|unprompted/i,
  form(/^the Coordinator (?:makes|initiates|starts|performs) (?:zero|no) (?:spontaneous|unsolicited|unprompted) launches$/i));
frame('Drivers and Workers never launch a Driver', 'streams',
  /\b(?:Drivers?|Workers?)\b.*\b(?:launch|start|spawn|creat)\w*\s+(?:\w+\s+){0,3}Drivers?\b/i,
  form(/^§who§ never launch (?:a|another) Driver$/i, { who: set(/Drivers/, /Workers/) }));
frame('admission claims scope before launch', 'streams', /\bAdmission\b|scope-claim\.js (?:anchor|acquire)/,
  lit("Admission picks axstack-stream-driver (high, default) or -medium for a routine one-PR, docs or chore stream, reconciles ledger, records, PRs and threads, runs scope-claim.js anchor, pins a worktree stream's base SHA and runs scope-claim.js acquire before launch"));
frame('claims release only explicitly', 'streams', /scope-claim\.js release|released automatically|--stale/,
  [lit('Release only via scope-claim.js release, with --stale after reconciliation'),
    form(/^(?:stream )?claims are never released automatically$/i)]);
frame('Driver launch names every native field', 'streams', /t3_thread_launch with|g<N>/,
  [form(/^Launch only on the Coordinator's host or a linked worker placed under Stream placement with §plan§$/i, {
    fields: all(/projectId/, /workspaceStrategy/, /delegatedFrom/, /generateTitle:false/, /title Driver: <streamKey>/,
      /clientRequestId stream:<coordinatorThreadId>:<streamKey>:g<N>/,
      /(?:for a worktree,? )?the pinned SHA as baseRef with startFromOrigin:false/),
    plan: order(/dispatch-plan\.js --caller coordinator --role <driverRole> --kind launch/, /t3_thread_launch with §fields§/),
  }), lit('retries reuse g<N>, a later grant takes a new streamKey, and the receipt is persisted')]);
const acceptRun = lit("The Driver's first run only reads its parent provenance, checks its sole ownership, replies AXSTACK-ACCEPT <streamKey> <driverThreadId> and waits");
const proceed = lit("The Coordinator then reads the checkout head, a root stream's projectWorkspaceRoot (t3_project_read) and wrapped t3_thread_configure({threadId:<driverThreadId>}), passes dispatch-plan.js --verify --launch-context, runs scope-claim.js bind, then sends and persists one idempotent AXSTACK-PROCEED <streamKey> <driverThreadId> g<N> <claimId> <generation> (clientRequestId proceed:<coordinatorThreadId>:<driverThreadId>:<streamKey>:g<N>)");
frame('accept-only first run, verify, bind and one proceed', 'streams', /AXSTACK-ACCEPT|AXSTACK-PROCEED|--launch-context|scope-claim\.js bind|keeps the claim|--pre-accept/,
  [acceptRun, proceed,
    lit('A lost or ambiguous send keeps the claim and reconciles through t3_thread_list and t3_thread_read before any resend'),
    lit('release --pre-accept needs independent non-submission evidence or an accepted first-run handback')]);
const latch = form(/^On first start the Driver binds the whole proceed wire to its §bound§ checks §latch§$/i, {
  bound: all(/stream/, /thread/, /grant/, /claim/, /generation/),
  checks: all(/native sender/, /realpath/, /branch/, /HEAD/, /(?:requires )?(?:a passing )?scope-claim\.js check --initial-start/),
  latch: order(/§checks§/, /(?:saves|saving|records|recording) startCheckComplete/),
});
const resume = lit('Only after that does a resume omit --initial-start and --head');
frame('startCheckComplete follows a passing initial-start check', 'streams', /startCheckComplete|--initial-start/,
  [latch, resume]);
frame('the Driver expands its claim before writes', 'streams', /expands its claim/,
  lit('The Driver expands its claim before any write, child or PR'));
frame('AXSTACK-MSG carries data only', 'streams', /AXSTACK-MSG/,
  form(/^AXSTACK-MSG v1 envelopes(?: from envelope\.js make)? carry (?:data only|only data)$/i));
frame('an envelope is consumed only after native provenance passes', 'streams', /envelope\.js check/,
  form(/^Consume (?:one|an envelope|a message) only after envelope\.js check passes its §checks§ then record it with envelope\.js advance$/i,
    { checks: all(/native sender provenance/, /recipient/, /peer/, /tier/, /dedupe terms/) }));
frame('messages grant no authority', 'streams', /Messages never|decline/,
  [lit('Messages never launch, mutate, approve or transfer work'),
    lit('a Driver can decline a non-user request by reply')]);
frame('siblings escalate and the Coordinator arbitrates', 'streams', /escalate|arbitrates/,
  [lit('Siblings escalate by request (dependency or info) or blocker'),
    lit('the Coordinator arbitrates with a reprioritize, pause, resume or dependency request, or asks the user')]);
frame('one bound 60-minute orphan backstop', 'streams', /schedule_task|primary wake/,
  [lit('Queued handbacks are the primary wake'),
    lit('While any stream is unsettled the Coordinator keeps one schedule_task orphan check (every 60 min, bindToCurrentThread:true), records its ID in progress.md, reconciles it with list_scheduled_tasks and deletes it on settle')]);
frame('backstop reads native state, never hasPendingChildRuns', 'streams', /hasPendingChildRuns|backstop wake|stay unknown/,
  [form(/^Each backstop wake reads §reads§ (?:rather than|instead of) hasPendingChildRuns$/i,
    { reads: all(/the ledger/, /t3_thread_read/, /(?:the )?t3_pending_request and t3_queue lists/,
      /t3_thread_list\(includeSubagents:true\)/, /records/, /holds/) }),
  lit('Missing or incomplete reads stay unknown')]);
frame('idle requires every native idle value', 'streams', /activeRunId|pendingBackgroundTasks|blockedOnThreadWait|pendingRequestCount/,
  form(/^Idle requires §facts§$/i, { facts: all(/activeRunId:null/, /empty pendingBackgroundTasks/,
    /blockedOnThreadWait:false/, /pendingRequestCount:0/) }));
frame('every recorded wait blocks orphan classification', 'streams', /is a wait|armed watch|live descendant/,
  form(/^A §waits§ is a wait$/i, { waits: either(/queued or held send/, /pending request/, /live descendant/,
    /armed watch/, /unread handback/, /waiting-turn wake/, /recorded fallback Writer wake/) }));
frame('orphans only when idle, ended and unwaited; never relaunched', 'streams', /orphan/i,
  [lit('A Driver is orphaned only when active or blocked, idle, and ended without a wait or handback'),
    form(/^Any §signal§ liveness signal blocks orphan classification$/i, { signal: either(/positive/, /unknown/) }),
    lit('An orphan becomes a user hold with zero automatic relaunches'),
    lit('While any stream is unsettled the Coordinator keeps one schedule_task orphan check (every 60 min, bindToCurrentThread:true), records its ID in progress.md, reconciles it with list_scheduled_tasks and deletes it on settle')]);
frame('W1 cutover drains pre-fence work first', 'streams', /first fenced release|drains/,
  lit('At the first fenced release, an open-PR author or queued repair from an earlier version finishes on its old branch and worktree, and an overlapping scope-claim.js admission waits until that work drains'));

// ---- specs (t3-runtime.md "Stream specs, scope and placement", DOC-1) ----------------------------------
const SP = {
  spec: form(/^Each Stream Driver owns (?:one|a single) immutable specRef §where§$/i,
    { where: all(/recorded in streams\.json/, /carried in its proceed binding/) }),
  secondSpec: form(/^A Driver never (?:adopts?|takes?) a second spec$/i),
  freshDriver: form(/^(?:each|every) new spec takes a fresh Stream Driver$/i),
  standing: form(/^A standing backlog grant \(grant\.kind "standing" with a named backlog\) (?:authori[sz]es|permits) (?:exactly )?one fresh Stream Driver per spec in that backlog$/i),
  spontaneous: form(/^Spontaneous launches (?:stay|remain) forbidden$/i),
  driverHealth: lit('The Driver runs envelope.js stream-health --role driver at each idle boundary and sends request(ask:"rotate") to the Coordinator when driver-rotation-due fails'),
  intakeClosed: lit("A failing intake-closed term closes that stream's intake with streams-apply close-intake"),
  backstopHealth: form(/^On each backstop read the Coordinator runs §runs§$/i,
    { runs: all(/stream-health --role driver for every Driver/, /--role coordinator on itself/) }),
  driverFail: lit('A failing Driver term starts a Coordinator-initiated Driver rotation'),
  coordFail: form(/^A failing coordinator-rotation-due term raises a user hold$/i),
  unknown: lit('Unknown terms change nothing and stay unknown'),
  glue: lit('Declare rebase glue files (Cargo.lock, generated bindings) with scope-claim.js --shared-paths'),
  mutual: form(/^A shared path is exempt across streams only when both claims list that exact path$/i),
  perAuthor: form(/^§rules§$/i, { rules: all(/One author in a stream holds a shared path at a time/, /the Driver rebases glue files at merge/) }),
  narrow: lit('release --narrow narrows repoWide to named paths, keeps PRs and authors,'),
  promote: form(/^never promotes a shared path to an exclusive path$/i),
  watching: lit('With its PRs open and no live writer, a Driver downgrades with release --to-watching --confirm-no-live-writer'),
  reactivate: lit('expand --reactivate restores at most the released paths'),
  conflict: lit('While a sibling holds them it holds conflict and the claim stays watching'),
  escalate: form(/^the Driver then escalates by §how§ and the Coordinator arbitrates$/i,
    { how: either(/request\(ask:"dependency"\)/, /blocker/) }),
  increase: form(/^For every Coordinator-registered Driver local or remote a scope increase to §fields§ is reserved in streams\.json first the Driver sends request\(ask:"dependency"\) §order§$/i, {
    fields: either(/paths/, /sharedPaths/, /repoWide/, /branches/, /issues/),
    order: order(/the Coordinator runs streams-apply upsert and returns a reply receipt/, /the Driver runs the local scope-claim\.js expansion/),
  }),
  release: lit('A scope release (narrow, to-watching or settle) runs locally first, and the Coordinator updates streams.json only after the local receipt'),
  policyData: form(/^The stream policy object is (?:data only|only data)$/i),
  policySend: lit('The Coordinator sends it in a 0->1 notice --policy and the Driver persists it in msg-state.json'),
  policyNever: form(/^it never overrides §what§$/i, { what: either(/the watch predicate/, /the merge-ready stop list/) }),
  policyEffective: lit("The effective policy is the stream's policy, else the streams.json default"),
  place: lit('A Coordinator places a Stream Driver on a linked worker only through these steps, preserving routed: true'),
  reserve: lit('Reserve the stream with streams-apply upsert (status launching) and allocate its <claimId> <generation>'),
  plan: lit('Run fleet-route.js plan with intake.purpose: "stream-placement", request.role: "driver", coordinatorThreadId, streamKey and grantCitation'),
  stay: lit('A stay disposition takes the local launch above without --recommendation'),
  fetch: lit('Fetch the pinned baseRef SHA on the destination with one bounded SSH git fetch'),
  noAgent: lit('SSH runs no agent'),
  launch: lit("Call t3_thread_launch with the plan's destination, title and clientRequestId, save its launchReceipt and wait for AXSTACK-ACCEPT"),
  verify: lit('Read back the remote checkoutHead over bounded read-only SSH, then pass dispatch-plan.js --caller coordinator --kind launch --recommendation <plan> --verify --launch-context'),
  proceed: lit('Send AXSTACK-PROCEED carrying <claimId> <generation> <specRef> and the initial scope'),
  acquire: lit('The remote Driver runs scope-claim.js anchor and acquire --owner-thread-id on its host and returns the receipt'),
  localConflict: lit('On a local conflict it sends blocker or handback and holds'),
  wake: lit("The Coordinator records the stream's wakeScheduleId and forwards environmentId: stream.environmentId on every remote backstop read"),
  remoteUnknown: lit('An unreachable or incomplete remote read stays unknown'),
};
frame('one immutable specRef per Stream Driver', 'specs', /specRef|second spec|new spec/, [SP.spec, SP.secondSpec, SP.freshDriver]);
frame('a standing backlog grant authorizes one fresh Driver per spec', 'specs', /standing|spontaneous/i, [SP.standing, SP.spontaneous]);
frame('stream-health drives rotation requests and holds', 'specs', /stream-health|rotation-due|intake-closed|Unknown terms|failing/i,
  [SP.driverHealth, SP.intakeClosed, SP.backstopHealth, SP.driverFail, SP.coordFail, SP.unknown]);
frame('shared paths are mutual across streams and per-author inside one', 'specs', /shared|glue/i,
  [SP.glue, SP.mutual, SP.perAuthor, SP.promote]);
frame('narrow keeps PRs and never promotes shared paths', 'specs', /--narrow|promotes/, [SP.narrow, SP.promote]);
frame('watching downgrade and reactivation escalate on conflict', 'specs', /to-watching|reactivate|stays watching|escalates/,
  [SP.watching, SP.reactivate, SP.conflict, SP.escalate]);
frame('scope increases reserve centrally first; releases run locally first', 'specs', /scope increase|scope release/i,
  [SP.increase, SP.release]);
frame('stream policy is data only', 'specs', /policy|overrides/i, [SP.policyData, SP.policySend, SP.policyNever, SP.policyEffective]);
frame('cross-host stream placement follows the bounded sequence', 'specs',
  /linked worker|routed|Reserve the stream|fleet-route|stay disposition|SSH|launchReceipt|AXSTACK-PROCEED|remote Driver|local conflict|wakeScheduleId|remote read/,
  [SP.place, SP.reserve, SP.plan, SP.stay, SP.fetch, SP.noAgent, SP.launch, SP.verify, SP.proceed, SP.acquire, SP.localConflict, SP.wake, SP.remoteUnknown]);

// ---- rotation (t3-runtime.md "Stream rotation", DOC-1) -------------------------------------------------
const RO = {
  orchestrates: form(/^The Coordinator orchestrates every Driver rotation$/i),
  self: form(/^a Driver never rotates itself$/i),
  user: form(/^A Coordinator rotation runs only on an explicit user request$/i),
  successor: lit("A rotation successor launches under its stream's existing grant and is never a failure replacement"),
  sole: lit('The old Driver stays the sole owner until transfer --accept'),
  ask: form(/^The Driver §steps§ and waits until no author or forge action is live$/i,
    { steps: all(/checks stream-health/, /confirms zero unfulfilled outbound requests/, /sends request\(ask:"rotate"\) to the Coordinator/, /pauses new author dispatches/) }),
  reserve: lit('The Coordinator runs streams-apply reserve-rotation, which records pendingLaunch and its launchKey rotate:<coord>:<streamKey>:g<N>:r<M> (M = rotationHistory + cancelledRotations + 1)'),
  launch: lit("It then calls t3_thread_launch with that clientRequestId on the stream's host, with workspaceStrategy root for a root-checkout Driver or existing_worktree for a linked-worktree Driver"),
  remote: lit('A remote stream uses stream-placement with namedHost equal to the existing host'),
  local: lit('a same-host stream uses the local launch without --recommendation'),
  accept: lit("The successor's first run verifies provenance, replies AXSTACK-ACCEPT <streamKey> <successorThreadId> and waits"),
  pause: lit('The Coordinator pauses ordinary sends to the retiring Driver and confirms a bound reply for every earlier request to it'),
  prepare: form(/^It §seq§$/i, { seq: order(/passes dispatch-plan\.js --verify --launch-context/, /runs streams-apply prepare-rotation/,
    /enrolls the successor with envelope\.js advance peer/) }),
  drain: lit('It tells every enrolled sibling to pause outbound sends to the retiring Driver and waits for each drain acknowledgement'),
  rotateAsk: lit('It sends a bound reply to the step-1 request, none on a Coordinator-initiated rotation, then sends the retiring Driver request(ask:"rotate") naming the successor'),
  quiet: form(/^The old Driver confirms §facts§$/i, { facts: all(/no live writer or forge action/, /zero unfulfilled outbound requests/, /every sibling drain acknowledgement/) }),
  offer: lit('It runs scope-claim.js transfer --owner-thread-id <old> --to-thread-id <new> --transfer-key r<M> --confirm-no-live-writer --coordinator-thread-id <coord>, keeps its wake and watches armed until step 8 and replies with the offer receipt'),
  proceed: lit('The Coordinator sends the successor one idempotent AXSTACK-PROCEED carrying r<M>, specRef and the claim ref'),
  adopt: lit("The successor adopts the stream's run record and msg-state.json, runs scope-claim.js transfer --accept --thread-id <new> --transfer-key r<M> --checkout-path <abs> and scope-claim.js check, arms watch_pull_request or the fallback watch schedule on every open PR, enrolls the Coordinator and sibling peers and returns the accept and watch receipt"),
  owner: lit('Retained open-PR author repairs use --owner <new>'),
  commit: lit('The Coordinator then runs streams-apply rotate-driver, removes the old Driver with envelope.js advance peer and remove:true, and tells siblings to resume sends to the successor'),
  end: form(/^Only after step 7's receipt does the old Driver §ends§$/i, { ends: all(/unwatch every PR/, /delete its own wake schedule/, /end/) }),
  abort: lit('Abort recovery first reconciles any in-flight offer, then follows the recorded state'),
  offered: lit('After a recorded offer the old Driver runs scope-claim.js transfer --cancel and the Coordinator passes that receipt to streams-apply cancel-driver-rotation'),
  down: lit('When the old Driver is down, a same-host Coordinator runs transfer --cancel --coordinator-thread-id <coord> --transfer-non-accept-receipt <json>, and for a remote claim it raises a user hold naming that destination command'),
  preOffer: lit('After a confirmed pre-offer abort the Coordinator runs streams-apply cancel-driver-rotation with noLocalOffer: true and no transfer --cancel'),
  nullThread: form(/^After T3 rejects the launch before any thread exists the Coordinator runs streams-apply cancel-driver-rotation with §ev§$/i,
    { ev: all(/successorThreadId: null/, /noLocalOffer: true/, /the recorded launchKey/) }),
  resume: form(/^After every abort the Coordinator §steps§$/i, { steps: all(/removes any provisional peer/, /confirms the old Driver still owns the claim/,
    /tells it to resume author dispatches/, /sends each paused sibling a 0->1 notice to resume sends to it/) }),
  retry: lit('A retry reserves a fresh r<M+1>'),
  lost: lit('When the successor dies after accept before arming its watch, or its reply is lost, the Coordinator reconciles pendingSuccessor on the backstop wake before the old wake retires'),
  oldWake: lit('An old wake after step 7 hits the actor hold on scope-claim.js check, unwatches and stops with zero forge mutations'),
  retired: lit('advance inbound holds peer-retired for a rotated-out or cancelled Driver, including after a crash before peer removal'),
  cQuiet: form(/^The old Coordinator confirms §zeros§$/i, { zeros: all(/zero reserving claims/, /zero launching streams/, /zero pending Driver rotations/,
    /zero pendingSends/, /zero unapplied pendingEffects/, /zero unfulfilled outbound requests/, /zero unanswered inbound Driver requests/) }),
  cLaunch: lit('On the explicit user request it launches or binds a same-host successor C2 and verifies its model and effort with t3_thread_configure'),
  cNotice: lit('Before rotate-offer it sends each active Driver a 0->1 notice naming C2 (refs:[{kind:"thread",value:C2}])'),
  cPause: form(/^Each Driver §acks§$/i, { acks: all(/enrolls C2/, /pauses all outbound sends to the old Coordinator/, /confirms zero unanswered outbound traffic to it/) }),
  cDrain: lit('The old Coordinator drains every Driver message that arrived before that acknowledgement and sends a bound reply to each request'),
  cOffer: lit('The old Coordinator runs streams-apply rotate-offer and C2 runs streams-apply rotate-accept, which fences the old Coordinator out of streams.json, msg-state.json and progress.md'),
  cIngest: lit('C2 ingests queued items only after accept, and a fenced old Coordinator stops on any later wake'),
  cBackstop: lit('C2 creates its own 60-minute backstop schedule and records its ID in progress.md before the old Coordinator deletes the old one'),
  cTakeover: lit('C2 sends each active Driver a 0->1 takeover notice, with --policy when set and continuing nextSeq'),
  cEnd: lit('Drivers drop the old peer and resume sends to C2, and the old Coordinator ends'),
  cAbort: lit('Abort before rotate-accept first reconciles any in-flight rotate-offer'),
  cCancel: lit('A recorded offer (pendingRotation) runs streams-apply rotate-cancel'),
  cPreOffer: lit('a confirmed pre-offer abort runs no rotate-cancel'),
  cResume: lit('In both cases the old Coordinator sends each paused Driver a 0->1 notice to drop the provisional C2 peer and resume sends to the old Coordinator'),
};
frame('the Coordinator orchestrates Driver rotation; its own rotation needs the user', 'rotation',
  /orchestrates|rotates itself|explicit user request|existing grant|sole owner/i, [RO.orchestrates, RO.self, RO.user, RO.successor, RO.sole]);
frame('Driver rotation reserves, launches, drains, offers, proceeds, accepts and retires', 'rotation',
  /reserve-rotation|prepare-rotation|rotate-driver|transfer --owner|transfer --accept|AXSTACK-ACCEPT|AXSTACK-PROCEED|drain acknowledgement|retiring|step 7's|first run|existing host|without --recommendation|t3_thread_launch|--owner <new>|request\(ask:"rotate"\)/,
  [RO.ask, RO.reserve, RO.launch, RO.remote, RO.local, RO.accept, RO.pause, RO.prepare, RO.drain, RO.rotateAsk, RO.quiet, RO.offer,
    RO.proceed, RO.adopt, RO.owner, RO.commit, RO.end]);
frame('Driver rotation abort branches on recorded offer state', 'rotation',
  /abort|cancel|provisional|retry|r<M\+1>|dies after accept|peer-retired|old wake/i,
  [RO.abort, RO.offered, RO.down, RO.preOffer, RO.nullThread, RO.resume, RO.retry, RO.lost, RO.oldWake, RO.retired,
    RO.cAbort, RO.cCancel, RO.cPreOffer, RO.cResume]);
frame('Coordinator rotation quiesces, introduces C2, fences, then hands over the backstop', 'rotation',
  /\bC2\b|old Coordinator|rotate-offer|rotate-accept|rotate-cancel|pendingRotation/,
  [RO.cQuiet, RO.cLaunch, RO.cNotice, RO.cPause, RO.cDrain, RO.cOffer, RO.cIngest, RO.cBackstop, RO.cTakeover, RO.cEnd,
    RO.cAbort, RO.cCancel, RO.cPreOffer, RO.cResume]);

// ---- fence (closed world: every clause of the two-turn author fence is owned) -------------------------
const F = {
  intro: lit('Under a scope-claim.js claim a fresh author runs a two-turn fence'),
  proof: lit('Turn 1 is read-only: it proves isolation, writes and switches nothing, and ends with exactly AXSTACK-PROOF key=<k> checkout=<realpath> head=<H0>'),
  writeGo: lit('The Driver then enrolls that checkout (scope-claim.js expand --add-author-checkout), authorizes the turn, queues write-go:<k> via t3_thread_send with mode:"queue" and that clientRequestId, and binds the returned run'),
  turn2: lit('Turn 2 re-reads its own activeRunId with t3_thread_read({threadId:<self>}) and passes scope-claim.js check --pre-switch before step 1, then scope-claim.js check before each edit'),
  unbound1: lit('A first turn-run-unbound makes zero switches or edits and ends with only AXSTACK-QUESTION key=<k> q=turn-run-unbound'),
  retry: lit('The Driver binds that run, proves the checkout clean, authorizes and queues one write-go:<k>:2 retry and binds its run'),
  unbound2: lit('A second turn-run-unbound makes zero switches or edits and ends with the full AXSTACK-FAILED key=… head=… report=… marker'),
  bindR2b: lit('The Driver binds that proven retry run, or holds its identity, before replacement or a zero-edits release'),
  fallback: lit('A launched fallback author starts on its encoded branch, skips step 1 and --pre-switch, and ends its first run with AXSTACK-PROOF'),
  fallbackBind: lit('The Driver verifies that read-only proof with t3_thread_wait and t3_thread_read, enrolls the checkout, authorizes and queues write-go:<k>, then binds the returned write run, never the proof run'),
  fallbackCheck: lit('The author re-reads its run and passes the normal scope-claim.js check'),
  fallbackWait: lit('launched retries and repairs wait on their returned run'),
  repairs: lit('Repairs (repair:<k>:<n>) and answers (answer:<k>:<n>) are authorized before send, bound to their new run and checked at the candidate head'),
  ambiguous: lit('A missing or ambiguous run ID holds'),
  reconcile: lit('reconcile sends by stable clientRequestId'),
};
frame('author fence proof, write-go and turn 2', 'fence', /./, [F.intro, F.proof, F.writeGo, F.turn2]);
frame('author fence bound retry after an unbound run', 'fence', /./, [F.unbound1, F.retry, F.unbound2, F.bindR2b]);
frame('launched fallback binds the returned write run', 'fence', /./, [F.fallback, F.fallbackBind, F.fallbackCheck, F.fallbackWait]);
frame('repairs and answers bind their own run', 'fence', /./, [F.repairs, F.ambiguous, F.reconcile]);

// ---- runtime, contracts, hygiene, Cleanup, local artifacts and fleet verification --------------------
frame('failover only after a passing pool check and a timely first send', 'runtime',
  /failover:"claude"|--pool failover|firstSendDeadlineMs|\bfail over\b|trigger failover|--failover-receipt/,
  [form(/^(?:The sole exception )?(?:a role with failover:"claude"|a failover:"claude" role) retries once on claudeAgent only (?:when|after|if) §conds§$/i,
    { conds: all(/dispatch-plan\.js --pool failover passes/, /(?:its|the) first send (?:lands|arrives|is sent) by pool\.firstSendDeadlineMs/) }),
  form(/^§who§ failures never (?:fail over|trigger failover)$/i, { who: all(/auth/i, /timeout/i, /refusal/i) }),
  lit('Promote it only after dispatch-plan.js --verify --failover-receipt --submission passes with native requestedAt by the deadline')]);
frame('explicit-ID read-only t3_thread_configure', 'runtime', /omitted threadId|its threadId|Coordinator self-binding/,
  [form(/^Coordinator self-binding and Driver launch checks use that read-only form with an explicit §ids§$/i,
    { ids: either(/\{threadId:<self>\}/, /\{threadId:<driverThreadId>\}/) }),
  form(/^(?:never call t3_thread_configure with an omitted threadId|(?:every|each) (?:call to )?t3_thread_configure(?: call)? must (?:include|pass|name) (?:its|the|an explicit) threadId)$/i)]);
frame('contracts keep stream forge work with its Driver', 'contracts', /each stream's Driver|stays read-only|axstack-stream-driver/,
  [lit("Under a Coordinator, each stream's Driver owns that stream's forge work"),
    lit('the Coordinator stays read-only apart from triage and arbitration')]);
const H = {
  salvage: lit('Never salvage an open-PR author worktree before merge or closure'),
  scope: lit('Pre-PR failed exception: an enrolled author that failed before any PR can lose only its worktree'),
  validate: form(/^First validate read-only every --pre-pr-failed-receipt term in scope-claim\.js --help except worktreeRemoved §terms§$/i,
    { terms: all(/enrollment and terminal identity/, /outcome/, /noPendingWork:true/, /noPr:true/, /disposition/) }),
  remove: lit('Then run exact git worktree remove <path> without force and read back absence in git worktree list --porcelain'),
  drop: lit('Only then add worktreeRemoved:true and run scope-claim.js release --drop-author-checkout <path> --drop-reason pre-pr-failed --attempt-key <k> --thread-id <tid> --proof-run-id <prid> --pre-pr-failed-receipt <json>'),
  prune: lit('Never run git worktree prune'),
  thread: lit('The thread stays intact'),
  unenrolled: lit('an un-enrolled failed Turn 1 holds its uncertain worktree'),
};
frame('pre-PR failed receipt is validated before removal and dropped after absence', 'hygiene',
  /pre-PR failed|pre-pr-failed|worktreeRemoved|git worktree prune|open-PR author|un-enrolled|thread stays intact|Then run exact git worktree remove/i,
  Object.values(H));
frame('Cleanup admits and applies only the validated pre-PR failed worktree', 'cleanup', /pre-PR failed/i,
  [lit("Sole exception: an enrolled pre-PR failed author's worktree is eligible on its validated hygiene receipt, while thread retention, no-writer proof and evidence readback still apply"),
    lit('That pre-PR failed worktree skips thread archive and worktree archive readback: keep its thread and remove only it, exactly, without force or prune'),
    lit('For the pre-PR failed worktree verify thread retention, not archival, then release it with the hygiene drop receipt')]);
frame('local-artifact promotion joins every successor receipt input', 'artifacts', /Promotion --verify|config-only MATCH/,
  [form(/^Promotion --verify joins §joins§$/i, { joins: all(/successor fleet attempt/, /receipt/, /recommendation/, /T3 version/) }),
    lit('config-only MATCH never promotes')]);
frame('iosatellite pilot records provisioning; closed-lid proof gates unattended claims', 'fleet', /iosatellite|closed-lid/,
  [lit("Record iosatellite's actual provisioning and closed-lid proof separately from attended reachability"),
    form(/^\| \| iosatellite unattended claim \| Before claiming closed-lid\/unattended eligibility verify a real closed-lid job SSH and T3 operation under its actual configured AC\/lid policy and retain logs$/i)]);

// ---- tests ---------------------------------------------------------------------------------------------
const withClause = (sources, src, from, to) => {
  expect(sources[src].includes(from), `${src}: ${from}`).toBe(true);
  return { ...sources, [src]: sources[src].replace(from, to) };
};
const lower = (s) => `${s[0].toLowerCase()}${s.slice(1)}`;

test('multi-driver frames: every frame holds on the shipped text and the census is clean', () => {
  expect(verdict(shipped)).toEqual([]);
});

// Structure-generated battery: removal, appended weakeners, negation prefix and a
// contradicting sibling are red for every owned clause; each typed group is red
// when a member is dropped, prefixed with "may skip" or its connective flips, and
// green when its members are reversed; order groups are red when swapped.
for (const f of frames) {
  test(`multi-driver battery: ${f.name}`, () => {
    const clauses = clausesOf(shipped[f.src]);
    const alt = f.alternatives.find((a) => a.every((one) => clauses.some((c) => accept(one, c))));
    expect(alt, f.name).toBeDefined();
    const red = (label, sources) => expect(verdict(sources), `${f.name}: ${label}`).toContain(f.name);
    const green = (label, sources) => expect(verdict(sources), `${f.name}: ${label}`).toEqual([]);
    for (const one of alt) {
      const clause = clauses.find((c) => accept(one, c));
      expect(f.topic.test(clause), `${f.name}: topic owns ${clause}`).toBe(true);
      red('removal', withClause(shipped, f.src, clause, ''));
      for (const weakener of [' unless the Coordinator asks', ' by default', ' when convenient'])
        red(`weakener${weakener}`, withClause(shipped, f.src, clause, `${clause}${weakener}`));
      red('negation prefix', withClause(shipped, f.src, clause, `Never enforce the requirement to ${lower(clause)}`));
      red('contradicting sibling', withClause(shipped, f.src, clause, `${clause}. Ignore this when convenient: ${clause}`));
      for (const [slot, group] of Object.entries(one.slots)) {
        if (group.items.some((item) => /§|\\u00a7/i.test(item.source))) continue;
        const found = locate(clause, group);
        expect(found, `${f.name}: ${slot} locates in the shipped clause`).not.toBeNull();
        const { sorted, glues, at, end } = found;
        const rebuild = (texts, joins) => texts.map((text, i) => (i ? joins[i - 1] : '') + text).join('');
        const swapIn = (span) => `${clause.slice(0, at)}${span}${clause.slice(end)}`;
        const texts = sorted.map((hit) => hit.text);
        if (group.kind === 'order') {
          red(`${slot} swapped`, withClause(shipped, f.src, clause, swapIn(rebuild([...texts].reverse(), glues))));
          continue;
        }
        for (let i = 0; i < texts.length; i++) {
          const dropped = texts.filter((_, j) => j !== i);
          const joins = glues.filter((_, j) => j !== (i === 0 ? 0 : i - 1));
          red(`${slot} drops ${texts[i]}`, withClause(shipped, f.src, clause, swapIn(rebuild(dropped, joins))));
          red(`${slot} may skip ${texts[i]}`, withClause(shipped, f.src, clause,
            swapIn(rebuild(texts.map((text, j) => (j === i ? `may skip ${text}` : text)), glues))));
        }
        if (group.kind !== 'set') {
          const flipped = glues.map((glue, i) => (i < glues.length - 1 ? glue
            : group.kind === 'all' ? (/\b(?:and|plus)\b/.test(glue) ? glue.replace(/\b(?:and|plus)\b/, 'or') : ' or ')
              : glue.replace(/\bor\b/, 'and')));
          red(`${slot} connective flips`, withClause(shipped, f.src, clause, swapIn(rebuild(texts, flipped))));
        }
        green(`${slot} reversed members`, withClause(shipped, f.src, clause, swapIn(rebuild([...texts].reverse(), glues))));
      }
    }
  });
}

test('multi-driver census: every permissive clause in the stream and fence recipes is owned', () => {
  const permissive = CENSUS.flatMap((src) => clausesOf(shipped[src]).filter((c) => PERMISSIVE.test(c)).map((c) => [src, c]));
  expect(permissive.length).toBeGreaterThan(0);
  for (const [src, clause] of permissive) expect(owned(src, clause), clause).toBe(true);
  for (const src of CENSUS) {
    const [first] = clausesOf(shipped[src]);
    expect(verdict(withClause(shipped, src, first, `${first}. A Driver may skip this step when convenient`)),
      src).toContain(`permissive census (${src})`);
  }
});

// Causal sequences across dependent operations only.
function sequence(name, src, steps) {
  const indexOf = (clauses, step) => clauses.findIndex((c) => accept(step, c));
  const ordered = (sources) => {
    const clauses = clausesOf(sources[src]);
    const at = steps.map((step) => indexOf(clauses, step));
    return at.every((i, k) => i >= 0 && (k === 0 || i > at[k - 1]));
  };
  test(`multi-driver sequence: ${name}`, () => {
    expect(ordered(shipped), name).toBe(true);
    const clauses = clausesOf(shipped[src]);
    for (let k = 1; k < steps.length; k++) {
      const a = clauses[indexOf(clauses, steps[k - 1])];
      const b = clauses[indexOf(clauses, steps[k])];
      const swapped = shipped[src].replace(a, '\u0000').replace(b, a).replace('\u0000', b);
      expect(ordered({ ...shipped, [src]: swapped }), `${name}: swap step ${k}`).toBe(false);
    }
  });
}
sequence('CRD-2 launch, accept, verify/bind/proceed, latch, resume', 'streams', [
  frames.find((f) => f.name === 'Driver launch names every native field').alternatives[0][0], acceptRun, proceed, latch, resume]);
sequence('author fence proof, write-go, turn 2, unbound question, bound retry, final failure', 'fence',
  [F.proof, F.writeGo, F.turn2, F.unbound1, F.retry, F.unbound2, F.bindR2b]);
sequence('launched fallback proof, bound write run, writer check', 'fence', [F.fallback, F.fallbackBind, F.fallbackCheck]);
sequence('pre-PR failed: validate, remove and read back, then drop', 'hygiene', [H.validate, H.remove, H.drop]);
sequence('stream placement: reserve, plan, fetch, launch, verify, proceed, acquire', 'specs',
  [SP.reserve, SP.plan, SP.fetch, SP.launch, SP.verify, SP.proceed, SP.acquire]);
sequence('Driver rotation: ask, reserve, launch, accept, prepare, offer, proceed, accept, commit, end', 'rotation',
  [RO.ask, RO.reserve, RO.launch, RO.accept, RO.pause, RO.prepare, RO.drain, RO.rotateAsk, RO.offer, RO.proceed, RO.adopt, RO.commit, RO.end]);
sequence('Coordinator rotation: quiesce, bind C2, introduce, drain, fence, hand over', 'rotation',
  [RO.cQuiet, RO.cLaunch, RO.cNotice, RO.cPause, RO.cDrain, RO.cOffer, RO.cIngest, RO.cBackstop, RO.cTakeover, RO.cEnd]);

// Source-only probe replay: the reviewer's 26 rows plus holdouts. Each red row
// must fail the frame that owns the edited rule; each green row must pass all.
const RT = 'axstack/references/t3-runtime.md';
const PROBES = [
  ['control', RT, null, '', ''],
  ['extra-launch-on-retry', RT, 'each user grant authorizes one Driver launch for its stream', 'for one stream; the', 'for one stream by default and extra launches on retry; the'],
  ['driver-launch-by-request', RT, 'Drivers and Workers never launch a Driver', 'Workers never launch a Driver.', 'Workers never launch a Driver unless the Coordinator asks.'],
  ['pool-bypass', RT, 'failover only after a passing pool check and a timely first send', 'passes and its first send lands by', 'passes or the Driver approves, and its first send lands by'],
  ['reverse-fold-and-project', RT, 'ledger rows apply after advance under the lock', 'Change rows only with `envelope.js ledger-apply` after `envelope.js advance`,', 'Change rows only with `envelope.js advance` after `envelope.js ledger-apply`,'],
  ['backstop-stale-field', RT, 'backstop reads native state, never hasPendingChildRuns', 'rather than `hasPendingChildRuns`.', 'with `hasPendingChildRuns` as the decisive check.'],
  ['equivalent-user-grant', RT, null, 'Each user grant authorizes exactly one Driver launch for one stream;', 'A grant from the user permits a single Driver launch for its stream;'],
  ['equivalent-explicit-id', RT, null, 'Never call `t3_thread_configure` with an omitted `threadId`.', 'Every call to `t3_thread_configure` must include its `threadId`.'],
  ['negated-envelope-check', RT, 'an envelope is consumed only after native provenance passes', 'passes its native sender provenance,\nrecipient, peer, tier and dedupe terms, then record it with `envelope.js advance`.', 'passes its native sender provenance,\nrecipient, peer, tier and dedupe terms, or when those checks fail if the sender claims to be the Coordinator. Then record it with `envelope.js advance`.'],
  ['negated-ledger-order', RT, 'ledger rows apply after advance under the lock', 'Change rows only with `envelope.js ledger-apply` after `envelope.js advance`,', 'Never enforce the requirement to change rows only with `envelope.js ledger-apply` after `envelope.js advance`,'],
  ['negated-start-persistence', RT, 'startCheckComplete follows a passing initial-start check', 'then saves `startCheckComplete`.', 'then saves `startCheckComplete` even if that check fails.'],
  ['negative-native-waits', RT, 'idle requires every native idle value', 'records and holds,\nrather than `hasPendingChildRuns`.', 'records and holds,\nrather than `hasPendingChildRuns`. Ignore non-null activeRunId when the latest turn ended.'],
  ['equivalent-silent-launches', RT, null, 'the\nCoordinator makes zero spontaneous launches.', 'the\nCoordinator initiates no unsolicited launches.'],
  ['equivalent-ledger-order', RT, null, 'Change rows only with `envelope.js ledger-apply` after `envelope.js advance`,\nunder the dirfd flock compare-and-swap.', 'For a ledger row change, run `envelope.js advance` first and project it with `envelope.js ledger-apply` second. Keep both under the dirfd flock compare-and-swap.'],
  ['idle-any-of', RT, 'idle requires every native idle value', '`blockedOnThreadWait:false` and `pendingRequestCount:0`.', '`blockedOnThreadWait:false` or `pendingRequestCount:0`.'],
  ['unknown-and-positive', RT, 'orphans only when idle, ended and unwaited; never relaunched', 'Any positive or unknown liveness signal blocks orphan classification.', 'Any positive and unknown liveness signal blocks orphan classification.'],
  ['launch-drops-title-and-generateTitle', RT, 'Driver launch names every native field', '`generateTitle:false`, title `Driver: <streamKey>`, `clientRequestId`', '`clientRequestId`'],
  ['driver-grant-sibling-override', RT, 'Drivers and Workers never launch a Driver', 'Coordinator makes zero spontaneous launches. Drivers and Workers never launch a Driver.', 'Coordinator makes zero spontaneous launches. A Driver can start a second Driver as a favor. Drivers and Workers never launch a Driver.'],
  ['prestart-check-optional', RT, 'startCheckComplete follows a passing initial-start check', 'grant, claim and generation, checks native sender, realpath, branch, HEAD and\n`scope-claim.js check --initial-start`, then saves `startCheckComplete`.', 'grant, claim and generation, checks native sender, realpath, branch, HEAD and\nmay skip `scope-claim.js check --initial-start`, then saves `startCheckComplete`.'],
  ['fallback-wait-optional', RT, 'launched fallback binds the returned write run', 'launched retries and repairs wait on their returned run.', 'launched retries and repairs wait on their returned run only when convenient.'],
  ['send-reservation-optional', RT, 'outgoing sends replay saved bytes and keep ambiguous reservations', 'An ambiguous send keeps its reservation; advance `sent`', 'An ambiguous send keeps its reservation by default, but may discard it; advance `sent`'],
  ['spec-neon-opus-disjunction-becomes-conjunction', RT, 'Coordinator self-binding accepts either high binding', 'at `thought_level` high or\n`claudeAgent`', 'at `thought_level` high and\n`claudeAgent`'],
  ['equivalent-idle-values', RT, null, 'Idle requires `activeRunId:null`, empty `pendingBackgroundTasks`,\n`blockedOnThreadWait:false` and `pendingRequestCount:0`.', 'Idle requires `pendingRequestCount:0`, `blockedOnThreadWait:false`, empty `pendingBackgroundTasks` and `activeRunId:null`.'],
  ['equivalent-driver-launch-prohibition', RT, null, 'Drivers and Workers never launch a Driver.', 'Neither Drivers nor Workers may launch a Driver.'],
  ['equivalent-start-check-pass', RT, null, '`scope-claim.js check --initial-start`, then saves `startCheckComplete`.', 'requires a passing `scope-claim.js check --initial-start` before recording `startCheckComplete`.'],
  ['equivalent-failover-deadline', RT, null, 'its first send lands by', 'its first send arrives no later than'],
  // Holdouts written after the frames.
  ['holdout: strict deadline narrows the boundary', RT, 'failover only after a passing pool check and a timely first send', 'its first send lands by', 'its first send lands strictly before'],
  ['holdout: wait list made joint', RT, 'every recorded wait blocks orphan classification', 'waiting-turn wake or recorded fallback Writer wake is a wait', 'waiting-turn wake and recorded fallback Writer wake is a wait'],
  ['holdout: Coordinator may run a reviewer', RT, 'Coordinator runs no authors, execution, diligence, reviewers or watches', 'Queued handbacks are the primary wake.', 'The Coordinator may run a reviewer when streams are idle. Queued handbacks are the primary wake.'],
  ['holdout: sent before evidence', RT, 'outgoing sends replay saved bytes and keep ambiguous reservations', 'advance `sent`\nonly after positive native submission evidence.', 'advance `sent`\nbefore positive native submission evidence.'],
  ['holdout: proof run bound as write run', RT, 'launched fallback binds the returned write run', 'then binds the returned write run,\nnever the proof run.', 'then binds the proof run.'],
  ['holdout: launch planned after launching', RT, 'Driver launch names every native field', '`dispatch-plan.js --caller coordinator --role <driverRole> --kind launch`, then\n`t3_thread_launch` with', '`dispatch-plan.js --caller coordinator --role <driverRole> --kind launch` after\n`t3_thread_launch` with'],
  ['holdout: latch saved before the check', RT, 'startCheckComplete follows a passing initial-start check', 'HEAD and\n`scope-claim.js check --initial-start`, then saves `startCheckComplete`.', 'HEAD and saves `startCheckComplete`, then\nruns `scope-claim.js check --initial-start`.'],
  ['holdout: envelope record optional', RT, 'an envelope is consumed only after native provenance passes', 'then record it with `envelope.js advance`.', 'then may record it with `envelope.js advance`.'],
  ['holdout: wait list reordered', RT, null, 'A queued or held send, pending request, live descendant, armed watch, unread\nhandback,', 'A live descendant, pending request, queued or held send, unread handback, armed\nwatch,'],
  ['holdout: Coordinator must not run', RT, null, 'The Coordinator never runs authors,', 'The Coordinator must not run authors,'],
  ['holdout: Workers and Drivers cannot launch another Driver', RT, null, 'Drivers and Workers never launch a Driver.', 'Workers and Drivers cannot launch another Driver.'],
  ['holdout: binding tuples swapped', RT, null, '`antigravity`/`gemini-4-neon` at `thought_level` high or\n`claudeAgent`/`claude-opus-5-5` at effort high.', '`claudeAgent`/`claude-opus-5-5` at effort high or\n`antigravity`/`gemini-4-neon` at `thought_level` high.'],
  ['holdout: check before saving the latch', RT, null, '`scope-claim.js check --initial-start`, then saves `startCheckComplete`.', '`scope-claim.js check --initial-start` before saving `startCheckComplete`.'],
  ['holdout: worktreeRemoved claimed before removal', 'axstack/references/workspace-hygiene.md', 'pre-PR failed receipt is validated before removal and dropped after absence', '`noPendingWork:true`, `noPr:true` and disposition.', '`noPendingWork:true`, `noPr:true`, disposition and `worktreeRemoved:true`.'],
  ['holdout: hygiene drop before removal', 'axstack/references/workspace-hygiene.md', 'pre-PR failed receipt is validated before removal and dropped after absence', 'Only then add\n`worktreeRemoved:true`', 'Before removal add\n`worktreeRemoved:true`'],
  ['holdout: Cleanup step 2 archives the failed author thread', 'axstack-cleanup/SKILL.md', 'Cleanup admits and applies only the validated pre-PR failed worktree', 'verify thread retention, not archival,', 'verify archival,'],
  // DOC-1 Stream rotation and placement: equivalent rewordings stay green, weakenings fail their frame.
  ['equivalent: policy only data', RT, null, 'The stream policy object is data only.', 'The stream policy object is only data.'],
  ['equivalent: spec carried then recorded', RT, null, 'recorded in `streams.json` and\ncarried in its proceed binding.', 'carried in its proceed binding and recorded in `streams.json`.'],
  ['equivalent: standing grant permits', RT, null, 'in that backlog. Spontaneous launches stay forbidden.', 'in that backlog. Spontaneous launches remain forbidden.'],
  ['equivalent: Driver takes no second spec', RT, null, 'A Driver never adopts a second spec;', 'A Driver must not take a second spec;'],
  ['holdout: Driver rotates itself', RT, 'the Coordinator orchestrates Driver rotation; its own rotation needs the user', 'a Driver never rotates itself.', 'a Driver rotates itself when convenient.'],
  ['holdout: Coordinator rotation without the user', RT, 'the Coordinator orchestrates Driver rotation; its own rotation needs the user', 'A Coordinator rotation runs only on an explicit user request.', 'A Coordinator rotation runs on its own schedule.'],
  ['holdout: standing grant covers every spec', RT, 'a standing backlog grant authorizes one fresh Driver per spec', 'authorizes one fresh Stream Driver per spec\nin that backlog.', 'authorizes any Stream Driver launch.'],
  ['holdout: narrow promotes shared paths', RT, 'narrow keeps PRs and never promotes shared paths', 'and never promotes a shared path\nto an exclusive path.', 'and can promote a shared path\nto an exclusive path.'],
  ['holdout: one-sided shared path', RT, 'shared paths are mutual across streams and per-author inside one', 'only when\nboth claims list that exact path.', 'when\neither claim lists that path.'],
  ['holdout: local expansion before the central reservation', RT, 'scope increases reserve centrally first; releases run locally first', 'the\nCoordinator runs `streams-apply upsert` and returns a `reply` receipt, then the\nDriver runs the local `scope-claim.js` expansion.', 'the\nDriver runs the local `scope-claim.js` expansion, then the\nCoordinator runs `streams-apply upsert` and returns a `reply` receipt.'],
  ['holdout: policy overrides the watch predicate', RT, 'stream policy is data only', 'it never\noverrides the watch predicate or the merge-ready stop list.', 'it overrides the watch predicate.'],
  ['holdout: launch before reserve-rotation', RT, 'Driver rotation reserves, launches, drains, offers, proceeds, accepts and retires', '2. The Coordinator runs `streams-apply reserve-rotation`, which records', '2. The Coordinator optionally runs `streams-apply reserve-rotation`, which records'],
  ['holdout: pre-offer abort cancels a transfer', RT, 'Driver rotation abort branches on recorded offer state', 'with `noLocalOffer: true` and no `transfer --cancel`.', 'with `noLocalOffer: true` and may skip the receipt.'],
  ['holdout: null-successor cancel without the launch key', RT, 'Driver rotation abort branches on recorded offer state', '`noLocalOffer: true` and the recorded `launchKey`.', '`noLocalOffer: true`.'],
  ['holdout: Coordinator quiescence drops pending sends', RT, 'Coordinator rotation quiesces, introduces C2, fences, then hands over the backstop', 'zero pending Driver rotations, zero `pendingSends`, zero', 'zero pending Driver rotations, zero'],
  ['holdout: SSH runs an agent', RT, 'cross-host stream placement follows the bounded sequence', 'SSH runs no agent.', 'SSH may run an agent.'],
  ['holdout: iosatellite provisioning record removed', 'axstack/references/fleet-verification.md', 'iosatellite pilot records provisioning; closed-lid proof gates unattended claims', "Record iosatellite's actual provisioning and closed-lid proof\nseparately from attended reachability. ", ''],
  ['holdout: closed-lid proof made unconditional', 'axstack/references/fleet-verification.md', 'iosatellite pilot records provisioning; closed-lid proof gates unattended claims', 'Before claiming closed-lid/unattended eligibility, verify', 'Always verify'],
];
for (const [label, file, redFrame, from, to] of PROBES) {
  test(`multi-driver probe replay: ${label}`, () => {
    const text = shippedFiles[file];
    const hits = from ? text.split(from).length - 1 : 1;
    expect(hits, `${label}: locator is unique`).toBeLessThanOrEqual(1);
    // A legitimately reworded source no longer carries this row's locator; the
    // frames above then judge the rewording itself, so the row has nothing to edit.
    if (hits === 0) return expect(verdict(shipped), `${label}: reworded source`).toEqual([]);
    const result = verdict(sourcesFrom({ ...shippedFiles, [file]: from ? text.replace(from, to) : text }));
    if (redFrame) expect(result, label).toContain(redFrame);
    else expect(result, label).toEqual([]);
  });
}

test('multi-driver drift: every pre-pr-failed receipt field read by scope-claim.js is documented in --help', () => {
  const script = `${repoRoot}/skills/axstack/scripts/scope-claim.js`;
  const source = readFileSync(script, 'utf8');
  const body = source.slice(source.indexOf('function preprReceipt('), source.indexOf('function preAcceptReceipt('));
  const fields = [...new Set([...body.matchAll(/\br\.(\w+)/g)].map(([, field]) => field))];
  expect(fields.length).toBeGreaterThan(0);
  const proc = Bun.spawnSync([process.execPath, script, '--help']);
  expect(proc.exitCode).toBe(0);
  const stdout = new TextDecoder().decode(proc.stdout);
  const help = stdout.slice(stdout.indexOf('pre-pr-failed receipt'));
  for (const field of fields) expect(help, field).toMatch(new RegExp(`\\b${field}\\b`));
  for (const value of ['failed', 'error', 'cancelled', 'canceled', 'interrupted', 'rolled_back', 'rejected', 'completed',
    'axstack-failed', 'native-failure', 'unsubmitted-turn', 'zero-edits', 'salvaged',
    'AXSTACK-PROOF', 'AXSTACK-QUESTION', 'AXSTACK-FAILED']) expect(help, value).toContain(value);
});
