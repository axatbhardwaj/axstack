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
const norm = (text) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').replace(/\s+/g, ' ');
const rawRuntime = read('axstack/references/t3-runtime.md');
const streams = norm(rawRuntime.slice(rawRuntime.indexOf('### Coordinator streams'), rawRuntime.indexOf('## Waiting turns')));
const fence = norm(rawRuntime.slice(rawRuntime.indexOf('two-turn fence') - 40, rawRuntime.indexOf('Keep `t3_thread_launch` for top-level')));
const contracts = norm(read('axstack/references/contracts.md'));
const hygiene = norm(read('axstack/references/workspace-hygiene.md'));
const cleanup = norm(read('axstack-cleanup/SKILL.md'));

// A clause is accepted only when its governing words and every owned condition
// account for the whole clause: an added qualifier, exception or reversed order
// leaves a remainder and fails. Governed terms bind every clause that names them,
// so a contradicting sibling sentence fails too. These are prose checks only.
const clauses = (text) => sentences(text).map((s) => s.trim().replace(/[.!?:]$/, ''));
const owns = (head, ...parts) => (clause) => {
  let rest = clause;
  for (const part of parts) {
    const optional = Array.isArray(part);
    const re = optional ? part[0] : part;
    if (!re.test(rest)) { if (optional) continue; return false; }
    rest = rest.replace(re, ' ');
  }
  rest = rest.replace(/[,;()]|:(?=\s)|(?<![\w-])(?:and|or|plus|then)(?![\w-])/gi, ' ').replace(/\s+/g, ' ').trim();
  return head.test(rest);
};
const governed = (term, ...forms) => (text) => {
  const all = clauses(text);
  const ok = (c) => forms.some((form) => form(c));
  return all.some(ok) && all.filter((c) => term.test(c)).every(ok);
};
const any = (...forms) => (text) => clauses(text).some((c) => forms.some((form) => form(c)));

function probe(name, source, accepts, negatives, paraphrases, target = accepts) {
  test(`multi-driver probe: ${name}`, () => {
    const all = clauses(source);
    expect(accepts(source), name).toBe(true);
    const owned = all.filter((s) => target(s));
    const swap = (fn) => all.map((s) => (owned.includes(s) ? fn(s) : s)).join('. ');
    expect(accepts(swap(() => '')), `${name}: removal`).toBe(false);
    for (const [label, mutate] of negatives) {
      let changed = false;
      const mutated = typeof mutate === 'string' ? `${source} ${mutate}` : swap((s) => {
        const next = mutate(s);
        changed ||= next !== s;
        return next;
      });
      expect(typeof mutate === 'string' || changed, label).toBe(true);
      expect(accepts(mutated), label).toBe(false);
    }
    for (const text of paraphrases) expect(accepts(swap(() => text)), text).toBe(true);
  });
}

probe('rule 2: each user grant authorizes one Driver launch for its stream', streams,
  any(owns(/^(?:each|every|a) (?:user grant|grant from the user) (?:authori[sz]es|permits|allows)$/i,
    /\b(?:exactly one|a single|only one) Driver launch\b/i, /\b(?:for|per) (?:one|its|that|the) stream\b/i)),
  [['extra launches on retry', (s) => `${s} by default and extra launches on retry`],
    ['several launches', (s) => s.replace(/exactly one|a single|only one/i, 'several')],
    ['unbounded stream', (s) => s.replace(/(?:for|per) (?:one|its|that|the) stream/i, 'for any number of streams')]],
  ['A grant from the user permits a single Driver launch for its stream']);
probe('rule 2: zero spontaneous launches (Q5)', streams,
  any(owns(/^the Coordinator (?:makes|initiates|starts|performs) (?:zero|no)$/i, /\b(?:spontaneous|unsolicited|unprompted) launches\b/i)),
  [['occasional launches', (s) => s.replace(/\b(?:zero|no) (spontaneous|unsolicited|unprompted)/i, 'occasional $1')],
    ['exception on request', (s) => `${s} unless a Driver asks`]],
  ['the Coordinator initiates no unsolicited launches', 'The Coordinator makes no unprompted launches']);
probe('rule 2: claims are never released automatically', streams,
  any(owns(/^(?:stream )?claims are never released$/i, /\bautomatically\b/i)),
  [['automatic release', (s) => s.replace(/never/i, 'always')],
    ['qualified release', (s) => `${s} except on timeout`]],
  ['Stream claims are never released automatically']);
probe('rule 3: Drivers and Workers never launch a Driver', streams,
  any(owns(/^(?:Drivers Workers|Workers Drivers) never launch$/i, /\b(?:a|another) Driver\b/)),
  [['launch on Coordinator request', (s) => `${s} unless the Coordinator asks`],
    ['permitted launch', (s) => s.replace(/never launch/i, 'can launch')]],
  ['Workers and Drivers never launch another Driver']);
probe('rule 1: the Coordinator runs no authors, execution, diligence, reviewers or watches', streams,
  any(owns(/^the Coordinator never (?:runs|dispatches|starts)$/i, /\bauthors\b/i, /\bexecution investigators\b/i,
    /\bdiligence\b/i, /\breviewers\b/i, /\bPR watches\b/i)),
  [['allowed dispatch', (s) => s.replace(/never (runs|dispatches|starts)/i, '$1')],
    ['carve-out', (s) => `${s} unless the user asks`],
    ['dropped reviewers', (s) => s.replace(/,? reviewers/i, '')]],
  ['The Coordinator never dispatches reviewers, PR watches, diligence, authors or execution investigators']);
probe('rule 4: AXSTACK-MSG carries data only', streams,
  any(owns(/^AXSTACK-MSG v1 envelopes(?: from envelope\.js make)? carry$/i, /\b(?:data only|only data)\b/i)),
  [['instructions', (s) => s.replace(/data only|only data/i, 'instructions')],
    ['approval carve-out', (s) => `${s} unless a Driver approves`]],
  ['AXSTACK-MSG v1 envelopes carry only data']);
const consume = owns(/^consume (?:one|an envelope|a message) only after envelope\.js check passes its$/i,
  /\bnative sender provenance\b/i, /\brecipient\b/i, /\bpeer\b/i, /\btier\b/i, /\bdedupe terms\b/i,
  [/\brecord it with envelope\.js advance\b/i]);
probe('rule 4: an envelope is consumed only after native provenance passes', streams,
  governed(/envelope\.js check/, consume),
  [['consume first', (s) => s.replace(/only after/i, 'before')],
    ['text sender', (s) => s.replace(/native sender provenance/i, 'text sender field')],
    ['claimed-Coordinator bypass', (s) => s.replace(/dedupe terms/i, 'dedupe terms, or when those checks fail if the sender claims to be the Coordinator')]],
  ['Consume an envelope only after envelope.js check passes its native sender provenance, recipient, peer, tier and dedupe terms']);
probe('rule 5: failover only after a passing pool check and a timely first send', runtime,
  any(owns(/^(?:the sole exception )?(?:a role with failover:"claude"|a failover:"claude" role) retries once on claudeAgent only (?:when|after|if)$/i,
    /\bdispatch-plan\.js --pool failover passes\b/, /\b(?:its|the) first send (?:lands|arrives|is sent) (?:by|before) pool\.firstSendDeadlineMs\b/)),
  [['Driver approval bypass', (s) => s.replace(/passes and/i, 'passes or the Driver approves, and')],
    ['unconditional retry', (s) => s.replace(/only (?:when|after|if)/i, 'even when')],
    ['late first send', (s) => s.replace(/lands by/i, 'lands after')]],
  ['A failover:"claude" role retries once on claudeAgent only after dispatch-plan.js --pool failover passes and the first send arrives before pool.firstSendDeadlineMs']);
probe('rule 6: auth, timeout and refusal never fail over', runtime,
  any(owns(/^(?:auth timeout refusal|refusal timeout auth) failures never (?:fail over|trigger failover)$/i)),
  [['approved failover', (s) => `${s} unless the Driver approves`],
    ['permitted failover', (s) => s.replace(/never/i, 'can')]],
  ['Refusal, timeout and auth failures never trigger failover']);
probe('rule 7: Driver launch binds through the coordinator plan and stable request ID', streams,
  any(owns(/^Launch only on the Coordinator's host with dispatch-plan\.js --caller coordinator --role <driverRole> --kind launch t3_thread_launch with$/i,
    /\bprojectId\b/, /\bworkspaceStrategy\b/, /\bdelegatedFrom\b/, [/\bgenerateTitle:false\b/], [/\btitle Driver: <streamKey>/],
    /\bclientRequestId stream:<coordinatorThreadId>:<streamKey>:g<N>/,
    /(?:\bfor a worktree,? )?\bthe pinned SHA as baseRef with startFromOrigin:false\b/)),
  [['any host', (s) => s.replace(/only on the Coordinator's host/i, 'on any host')],
    ['missing delegatedFrom', (s) => s.replace(/delegatedFrom, /, '')],
    ['origin start', (s) => s.replace(/startFromOrigin:false/, 'startFromOrigin:true')]],
  ['Launch only on the Coordinator\'s host with dispatch-plan.js --caller coordinator --role <driverRole> --kind launch, then t3_thread_launch with delegatedFrom, projectId, workspaceStrategy, clientRequestId stream:<coordinatorThreadId>:<streamKey>:g<N> and the pinned SHA as baseRef with startFromOrigin:false']);
probe('rule 7: explicit-ID read-only t3_thread_configure carve-out', runtime,
  any(owns(/^Coordinator self-binding Driver launch checks use that read-only form with an explicit$/i,
    /\{threadId:<self>\}/, /\{threadId:<driverThreadId>\}/)),
  [['mutating form', (s) => s.replace(/read-only/i, 'mutating')],
    ['implicit ID', (s) => s.replace(/an explicit/i, 'an implicit')]],
  ['Coordinator self-binding and Driver launch checks use that read-only form with an explicit {threadId:<self>} or {threadId:<driverThreadId>}']);
probe('rule 7: t3_thread_configure always names its threadId', runtime,
  any(owns(/^never call t3_thread_configure with an omitted threadId$/i),
    owns(/^(?:every|each) (?:call to )?t3_thread_configure(?: call)? must (?:include|pass|name) (?:its|the|an explicit) threadId$/i)),
  [['omission permitted', (s) => s.replace(/^never call|must (?:include|pass|name)/i, (m) => (/never/i.test(m) ? 'You can call' : 'can omit'))],
    ['caller carve-out', (s) => `${s} unless the caller is the Coordinator`]],
  ['Every call to t3_thread_configure must include its threadId']);

// Ledger order may be one clause or "advance first, project second" plus a
// separate lock clause; every clause naming envelope.js ledger-apply must agree.
const ledgerOrder = [
  owns(/^change (?:ledger )?rows only with envelope\.js ledger-apply after envelope\.js advance$/i, [/\bunder the dirfd flock compare-and-swap\b/i]),
  owns(/^(?:for a ledger row change )?run envelope\.js advance first project it with envelope\.js ledger-apply(?: second)?$/i),
];
const ledgerLock = any(owns(/^change (?:ledger )?rows only with envelope\.js ledger-apply after envelope\.js advance$/i, /\bunder the dirfd flock compare-and-swap\b/i),
  owns(/^keep both under the dirfd flock compare-and-swap$/i));
probe('rule 7: ledger rows apply after advance under the lock', streams,
  (text) => governed(/envelope\.js ledger-apply/, ...ledgerOrder)(text) && ledgerLock(text),
  [['reversed fold and project', (s) => s.replace(/envelope\.js (advance|ledger-apply)/g, (_m, verb) => `envelope.js ${verb === 'advance' ? 'ledger-apply' : 'advance'}`)],
    ['negated order', (s) => (/envelope\.js ledger-apply/.test(s) ? `Never enforce the requirement to ${s[0].toLowerCase()}${s.slice(1)}` : s)],
    ['unlocked', (s) => s.replace(/under the dirfd flock/i, 'outside the dirfd flock')]],
  ['Change rows only with envelope.js ledger-apply after envelope.js advance, under the dirfd flock compare-and-swap',
    'For a ledger row change, run envelope.js advance first and project it with envelope.js ledger-apply second. Keep both under the dirfd flock compare-and-swap'],
  (s) => /envelope\.js ledger-apply|dirfd flock/.test(s));

const idle = owns(/^Idle requires$/i, /\bactiveRunId:null\b/, /\bempty pendingBackgroundTasks\b/,
  /\bblockedOnThreadWait:false\b/, /\bpendingRequestCount:0\b/);
probe('R2-M1: idle requires every native idle value', streams,
  governed(/activeRunId|pendingBackgroundTasks|blockedOnThreadWait|pendingRequestCount/, idle),
  [['dropped blocked wait', (s) => s.replace(/,? ?blockedOnThreadWait:false/, '')],
    ['nonzero requests', (s) => s.replace(/pendingRequestCount:0/, 'pendingRequestCount:1')],
    ['stale activeRunId waiver', 'Ignore non-null activeRunId when the latest turn ended.']],
  ['Idle requires pendingRequestCount:0, blockedOnThreadWait:false, empty pendingBackgroundTasks and activeRunId:null']);
const backstopReads = owns(/^Each backstop wake reads$/i, /\bthe ledger\b/i, /\bt3_thread_read\b/,
  /\b(?:the )?t3_pending_request and t3_queue lists\b/, /\bt3_thread_list\(includeSubagents:true\)/, /\brecords\b/i, /\bholds\b/i,
  /\b(?:rather than|instead of) hasPendingChildRuns\b/);
probe('CRD-3: backstop never decides on hasPendingChildRuns', streams,
  governed(/hasPendingChildRuns/, backstopReads),
  [['decisive stale field', (s) => s.replace(/rather than hasPendingChildRuns/i, 'with hasPendingChildRuns as the decisive check')],
    ['additive stale field', (s) => s.replace(/rather than/i, 'and')]],
  ['Each backstop wake reads the ledger, t3_thread_read, the t3_pending_request and t3_queue lists, t3_thread_list(includeSubagents:true), records and holds instead of hasPendingChildRuns']);
probe('CRD-3: every recorded wait blocks orphan classification', streams,
  any(owns(/^A is a wait$/i, /\bqueued or held send\b/i, /\bpending request\b/i, /\blive descendant\b/i, /\barmed watch\b/i,
    /\bunread handback\b/i, /\bwaiting-turn wake\b/i, /\brecorded fallback Writer wake\b/i)),
  [['dropped watch', (s) => s.replace(/armed watch, /i, '')],
    ['held queue ignored', (s) => s.replace(/queued or held send/i, 'queued send')],
    ['not a wait', (s) => s.replace(/is a wait$/i, 'is idle')]],
  ['A pending request, queued or held send, live descendant, unread handback, armed watch, waiting-turn wake or recorded fallback Writer wake is a wait']);
probe('R2-M1: any positive or unknown liveness signal blocks orphan classification', streams,
  any(owns(/^any (?:positive unknown|unknown positive) liveness signal blocks orphan classification$/i)),
  [['positive only', (s) => s.replace(/positive or unknown/i, 'positive')],
    ['advisory', (s) => s.replace(/blocks/i, 'informs')]],
  ['Any unknown or positive liveness signal blocks orphan classification']);
const startLatch = (c) => /\bscope-claim\.js check --initial-start\b/.test(c) && /,? then saves startCheckComplete$/i.test(c);
probe('CRD-2: startCheckComplete is saved only after the initial-start check', streams,
  governed(/startCheckComplete/, startLatch),
  [['latch on failure', (s) => s.replace(/saves startCheckComplete/, 'saves startCheckComplete even if that check fails')],
    ['latch first', (s) => s.replace(/then saves startCheckComplete/, 'before saving startCheckComplete')]],
  ['On first start the Driver binds the whole proceed wire, checks native sender, realpath, branch, HEAD and scope-claim.js check --initial-start, then saves startCheckComplete']);

test('multi-driver: rule 7 contracts names no stream-driver role and keeps Driver forge ownership', () => {
  expect(contracts).not.toMatch(/axstack-stream-driver/);
  expect(`${contracts} Use axstack-stream-driver.`).toMatch(/axstack-stream-driver/);
  const concepts = [/Coordinator/i, /each stream's Driver/i, /owns/i, /forge work/i];
  checkRule(contracts, (text) => requires(text, ...concepts),
    'Each stream\'s Driver owns its forge work under a Coordinator.', [[/owns/i, 'yields']], concepts);
});

// Ordered scenario predicates complement the clause checks: each step must
// follow the previous one in the shipped section; dropping a step or swapping
// neighbours must fail.
function scenario(name, source, steps) {
  const positions = (text) => {
    let from = 0;
    const found = [];
    for (const step of steps) {
      const re = new RegExp(step.source, step.flags.replace(/g/g, '') + 'g');
      re.lastIndex = from;
      const m = re.exec(text);
      if (!m) return null;
      found.push([m.index, m[0]]);
      from = m.index + m[0].length;
    }
    return found;
  };
  test(`multi-driver scenario: ${name}`, () => {
    const found = positions(source);
    expect(found, name).not.toBeNull();
    for (let i = 0; i < found.length; i++) {
      const [at, text] = found[i];
      expect(positions(source.slice(0, at) + source.slice(at + text.length)), `drop ${text}`).toBeNull();
      if (i + 1 < found.length) {
        const [nextAt, nextText] = found[i + 1];
        const swapped = source.slice(0, at) + nextText + source.slice(at + text.length, nextAt) + text
          + source.slice(nextAt + nextText.length);
        expect(positions(swapped), `swap ${text} / ${nextText}`).toBeNull();
      }
    }
  });
}

scenario('CRD-2 launch, accept, verify, bind, proceed, initial start, then resume', streams, [
  /dispatch-plan\.js --caller coordinator/, /t3_thread_launch/, /delegatedFrom/, /startFromOrigin:false/,
  /receipt is persisted/, /first run only reads its parent provenance/, /checks its sole ownership/,
  /AXSTACK-ACCEPT <streamKey> <driverThreadId> and waits/, /projectWorkspaceRoot/, /--verify --launch-context/,
  /scope-claim\.js bind/, /sends and persists one idempotent AXSTACK-PROCEED <streamKey> <driverThreadId> g<N> <claimId> <generation>/,
  /release --pre-accept needs independent non-submission evidence or an accepted first-run handback/,
  /binds the whole proceed wire/, /scope-claim\.js check --initial-start/, /saves startCheckComplete/,
  /Only after that does a resume omit --initial-start and --head/,
]);
scenario('CRD-3 backstop reads native idle values and waits before classifying an orphan', streams, [
  /keeps one schedule_task orphan check \(every 60 min/, /deletes it on settle/, /backstop wake reads/,
  /rather than hasPendingChildRuns/, /stay unknown/, /Idle requires activeRunId:null/, /empty pendingBackgroundTasks/,
  /blockedOnThreadWait:false/, /pendingRequestCount:0/, /is a wait/,
  /orphaned only when active or blocked, idle, and ended without a wait or handback/,
  /Any positive or unknown liveness signal blocks orphan classification/, /user hold with zero automatic relaunches/,
]);
scenario('ledger pending-effect replay, durable send replay and peer enrollment', streams, [
  /drain unapplied pendingEffects per stream/, /ascending effectSeq/,
  /ledger-apply the exact saved tuple/, /reread progress\.md/, /then advance ack/,
  /Advance send before dispatch with the envelope ID as clientRequestId/,
  /retry replays the saved pendingSends\.wireText with that clientRequestId instead of a new send/,
  /ambiguous send keeps its reservation/, /advance sent only after positive native submission evidence/,
  /msg-state\.json beside progress\.md/, /binds the Coordinator peer from native senderThreadId or delegatedFrom/,
  /enrolls a sibling only from a verified Coordinator notice \(refs:\[\{kind:"thread",value\}\]\) plus its t3_thread_read/,
  /removes peers on settle/,
]);
scenario('author fence bound retry and launched fallback on the correct run', fence, [
  /Turn 1 is read-only/, /AXSTACK-PROOF key=<k> checkout=<realpath> head=<H0>/, /binds the returned run/,
  /re-reads its own activeRunId/, /check --pre-switch before step 1/,
  /first turn-run-unbound makes zero switches or edits and ends with only AXSTACK-QUESTION key=<k> q=turn-run-unbound/,
  /binds that run/, /proves the checkout clean/, /queues one write-go:<k>:2 retry/, /binds its run/,
  /second turn-run-unbound makes zero switches or edits and ends with the full AXSTACK-FAILED key=… head=… report=… marker/,
  /binds that proven retry run, or holds its identity, before replacement or a zero-edits release/,
  /launched fallback author starts on its encoded branch, skips step 1 and --pre-switch/,
  /verifies that read-only proof with t3_thread_wait and t3_thread_read/, /enrolls the checkout/,
  /authorizes and queues write-go:<k>/, /binds the returned write run, never the proof run/,
  /re-reads its run and passes the normal scope-claim\.js check/, /launched retries and repairs wait on their returned run/,
  /bound to their new run and checked at the candidate head/, /missing or ambiguous run ID holds/,
  /reconcile sends by stable clientRequestId/,
]);
scenario('M4 pre-PR failed author: validate facts, remove, read back, then drop with the receipt', hygiene, [
  /Never salvage an open-PR author worktree before merge or closure/, /lose only its worktree/,
  /First validate read-only/, /exact enrollment identity/,
  /latest bound terminal run or a qualified unsubmitted-turn proof with its retired turn/,
  /compatible nativeStatus\/outcome\/finalMarker/, /axstack-failed needs completed with AXSTACK-FAILED/,
  /native-failure a non-completed status/, /noPendingWork:true/, /noPr:true/,
  /zero-edits, or salvaged with salvageBundleSha256/, /Then run exact git worktree remove <path> without force/,
  /read back absence in git worktree list --porcelain/, /Only then add worktreeRemoved:true/,
  /scope-claim\.js release --drop-author-checkout <path> --drop-reason pre-pr-failed --attempt-key <k> --thread-id <tid> --proof-run-id <prid> --pre-pr-failed-receipt <json>/,
  /Never run git worktree prune/, /thread stays intact/,
]);
probe('M4 Cleanup eligibility admits only the validated pre-PR failed worktree', cleanup,
  any(owns(/^Sole exception an enrolled pre-PR failed author's worktree is eligible on its validated hygiene receipt while thread retention no-writer proof evidence readback still apply$/i)),
  [['waived guards', (s) => s.replace(/still apply$/i, 'are waived')],
    ['dropped evidence readback', (s) => s.replace(/ and evidence readback/i, '')],
    ['unvalidated receipt', (s) => s.replace(/validated hygiene receipt/i, 'claimed receipt')]],
  ['Sole exception: an enrolled pre-PR failed author\'s worktree is eligible on its validated hygiene receipt, while thread retention, no-writer proof and evidence readback still apply']);
probe('M4 Cleanup apply skips only archive steps for that worktree', cleanup,
  any(owns(/^That pre-PR failed worktree skips thread archive worktree archive readback keep its thread remove only it exactly without force prune$/i)),
  [['archives the thread', (s) => s.replace(/keep its thread/i, 'archive its thread')],
    ['forced removal', (s) => s.replace(/without force or prune/i, 'with force')]],
  ['That pre-PR failed worktree skips thread archive and worktree archive readback: keep its thread and remove only it, exactly, without force or prune']);

rule('Coordinator self-binding accepts Neon high or claudeAgent Opus high',
  [/Coordinator/i, /accepts only|only accepts/i, /t3_thread_configure\(\{threadId:<self>\}\)/,
    /antigravity\/gemini-4-neon/, /thought_level high/i, /claudeAgent\/claude-opus-5-5/, /effort high/i],
  'With t3_thread_configure({threadId:<self>}) the Coordinator only accepts claudeAgent/claude-opus-5-5 at effort high or antigravity/gemini-4-neon at thought_level high.',
  /accepts only|only accepts/i, 'rejects');
rule('Antigravity Opus is never a Coordinator binding',
  [/antigravity\/claude-opus-5-5/, /Coordinator/i],
  'A Coordinator on antigravity/claude-opus-5-5 is never accepted.', /never accepted/i, 'always accepted', /never accepted/i);
rule('omitted self-read options reconcile with the catalog default',
  [/omits options/i, /model default/i, /orchestrator_capabilities\(\)/],
  'Take the model default from orchestrator_capabilities() when the read omits options.', /model default/i, 'requested value');
rule('rule 2: scope claim is acquired before launch',
  [/scope-claim\.js acquire/, /before launch/i],
  'Before launch, run scope-claim.js acquire.', /before launch/i, 'after launch');
rule('CRD-1: stream ledger lives in progress.md with single and cross-repo paths',
  [/Stream ledger/i, /lives in|sits in/i, /progress\.md/, /<git-common-dir>\/axstack\/runs\/<run>\//,
    /~\/\.local\/state\/axstack\/coordinator-runs\/<coordinatorThreadId>\//],
  'The Stream ledger sits in progress.md under <git-common-dir>/axstack/runs/<run>/ or ~/.local/state/axstack/coordinator-runs/<coordinatorThreadId>/.',
  /lives in|sits in/i, 'leaves');
rule('CRD-2: admission picks high by default and medium for routine streams',
  [/axstack-stream-driver/, /high, default/i, /(?:axstack-stream-driver)?-medium/, /routine/i],
  'Pick axstack-stream-driver (high, default), or -medium for a routine stream.',
  /routine/i, 'risky');
rule('CRD-2: lost send keeps the claim and reconciles',
  [/lost or ambiguous send/i, /keeps the claim/i, /reconciles/i, /before any resend/i],
  'A lost or ambiguous send keeps the claim and reconciles before any resend.', /keeps the claim/i, 'releases the claim');
rule('CRD-4: Coordinator arbitrates sibling escalations',
  [/Coordinator arbitrates/i, /reprioritize/i, /pause/i, /resume/i, /asks the user/i],
  'The Coordinator arbitrates by a pause, resume or reprioritize request, or asks the user.', /arbitrates/i, 'ignores');
rule('CRD-4: each Driver keeps sole forge and record authority',
  [/each driver owns/i, /PR mutations/i, /merges/i, /watches/i, /sole writer/i, /run record/i],
  'Each driver owns its PR mutations, merges and watches and is sole writer of its run record.', /owns/i, 'yields');
rule('W1 cutover finishes pre-fence work before overlapping admissions',
  [/open-PR author/i, /queued repair/i, /finishes on its old branch and worktree/i, /overlapping/i,
    /admission waits until/i, /drains/i],
  'An open-PR author or queued repair finishes on its old branch and worktree while an overlapping admission waits until it drains.',
  /waits until/i, 'proceeds before');
rule('M5: failover successor is promoted only after split verification',
  [/Promote it only after/i, /dispatch-plan\.js --verify --failover-receipt --submission/, /requestedAt/],
  'Promote it only after dispatch-plan.js --verify --failover-receipt --submission passes with native requestedAt by the deadline.',
  /only after/i, 'before');
const artifacts = norm(read('axstack/references/local-artifacts.md'));
probe('M5 local-artifact promotion joins every successor receipt input', artifacts,
  any(owns(/^Promotion --verify joins successor fleet attempt$/i, /\breceipt\b/i, /\brecommendation\b/i, /\bT3 version\b/i)),
  [['dropped recommendation join', (s) => s.replace(/, recommendation/i, '')],
    ['config-only promotion', (s) => `${s} unless config-only MATCH passes`]],
  ['Promotion --verify joins successor fleet attempt, receipt, recommendation and T3 version']);
probe('M5 config-only MATCH never promotes a local-artifact successor', artifacts,
  any(owns(/^config-only MATCH never promotes$/i)),
  [['config-only promotion', (s) => s.replace(/never promotes/i, 'promotes')]],
  ['Config-only MATCH never promotes']);
