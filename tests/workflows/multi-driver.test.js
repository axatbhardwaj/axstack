import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, loadedReferences, prohibits, requires } from './prose-contract.js';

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
const contracts = read('axstack/references/contracts.md')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').replace(/\s+/g, ' ');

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
rule('rule 1: Coordinator runs no authors, execution, diligence, reviewers or watches',
  [/Coordinator/i, /authors/i, /execution investigators/i, /diligence/i, /reviewers/i, /PR watches/i],
  'Authors, execution investigators, diligence, reviewers and PR watches are what the Coordinator never runs.',
  /never runs/i, 'always runs', /never runs/i);
rule('rule 2: one Driver launch per user-granted stream',
  [/user grant/i, /exactly one Driver launch/i, /one stream/i],
  'For one stream, a user grant authorizes exactly one Driver launch.', /exactly one/i, 'several');
rule('rule 2: zero spontaneous launches (Q5)',
  [/Coordinator/i, /zero spontaneous launches/i],
  'The Coordinator makes zero spontaneous launches.', /zero/i, 'frequent');
rule('rule 2: scope claim is acquired before launch',
  [/scope-claim\.js acquire/, /before launch/i],
  'Before launch, run scope-claim.js acquire.', /before launch/i, 'after launch');
rule('rule 2: claims never release automatically',
  [/claims/i, /released automatically/i],
  'Stream claims are never released automatically.', /never released/i, 'always released', /never released/i);
rule('rule 3: Drivers and Workers launch no Driver',
  [/Drivers/, /Workers/, /a Driver/],
  'Workers and Drivers never launch a Driver.', /never launch/i, 'launch', /never launch/i);
rule('rule 4: AXSTACK-MSG carries data only',
  [/AXSTACK-MSG/, /carry data only/i],
  'AXSTACK-MSG envelopes always carry data only.', /data only/i, 'instructions');
rule('rule 4: AXSTACK-MSG is consumed only after native provenance passes',
  [/only after/i, /envelope\.js check/, /native sender provenance/i],
  'Only after envelope.js check proves native sender provenance is a message consumed.', /only after/i, 'before');
rule('rule 5: failover only after a passing pool check and timely first send',
  [/failover:"claude"/, /retr(?:y|ies) once on claudeAgent/i, /only when/i,
    /dispatch-plan\.js --pool failover/, /passes/i, /first send/i, /pool\.firstSendDeadlineMs/],
  'Only when dispatch-plan.js --pool failover passes, with the first send by pool.firstSendDeadlineMs, does a failover:"claude" role retry once on claudeAgent.',
  /only when/i, 'even when');
rule('rule 6: auth, timeout and refusal never fail over',
  [/auth/i, /timeout/i, /refusal/i],
  'Refusal, timeout and auth failures never fail over.', /never fail over/i, 'always fail over', /never fail over/i);
rule('rule 7: Driver launch binds through the coordinator plan and stable request ID',
  [/only on the Coordinator's host/i, /dispatch-plan\.js --caller coordinator/, /--kind launch/,
    /t3_thread_launch/, /stream:<coordinatorThreadId>:<streamKey>:g<N>/],
  'Launch only on the Coordinator\'s host via dispatch-plan.js --caller coordinator --kind launch and t3_thread_launch keyed stream:<coordinatorThreadId>:<streamKey>:g<N>.',
  /only on the Coordinator's host/i, 'on any host');
rule('rule 7: explicit-ID read-only t3_thread_configure carve-out',
  [/Coordinator self-binding/i, /Driver launch checks/i, /read-only/i, /explicit/i,
    /\{threadId:<self>\}/, /\{threadId:<driverThreadId>\}/],
  'With an explicit {threadId:<self>} or {threadId:<driverThreadId>}, Coordinator self-binding and Driver launch checks use the read-only form.',
  /read-only/i, 'mutating');
rule('rule 7: t3_thread_configure never omits threadId',
  [/t3_thread_configure/, /omitted threadId/i],
  'Never call t3_thread_configure with an omitted threadId.', /never/i, 'always', /never/i);

test('multi-driver: rule 7 contracts names no stream-driver role and keeps Driver forge ownership', () => {
  expect(contracts).not.toMatch(/axstack-stream-driver/);
  const concepts = [/Coordinator/i, /each stream's Driver/i, /owns/i, /forge work/i];
  checkRule(contracts, (text) => requires(text, ...concepts),
    'Each stream\'s Driver owns its forge work under a Coordinator.', [[/owns/i, 'yields']], concepts);
});
rule('CRD-1: stream ledger lives in progress.md with single and cross-repo paths',
  [/Stream ledger/i, /lives in|sits in/i, /progress\.md/, /<git-common-dir>\/axstack\/runs\/<run>\//,
    /~\/\.local\/state\/axstack\/coordinator-runs\/<coordinatorThreadId>\//],
  'The Stream ledger in progress.md sits in <git-common-dir>/axstack/runs/<run>/ or ~/.local/state/axstack/coordinator-runs/<coordinatorThreadId>/.',
  /lives in|sits in/i, 'leaves');
rule('CRD-1: ledger rows change only through flock CAS advance and ledger-apply',
  [/envelope\.js ledger-apply/, /envelope\.js advance/, /dirfd flock/i, /compare-and-swap/i],
  'Under the dirfd flock compare-and-swap, change rows with envelope.js ledger-apply after envelope.js advance.',
  /under the dirfd flock/i, 'outside any lock');
rule('CRD-2: admission picks high by default and medium for routine streams',
  [/axstack-stream-driver/, /high, default/i, /axstack-stream-driver-medium/, /routine/i],
  'Pick axstack-stream-driver (high, default), or axstack-stream-driver-medium for a routine stream.',
  /routine/i, 'risky');
rule('CRD-2: Driver accepts only after an ownership check',
  [/first run only checks/i, /sole ownership/i, /AXSTACK-ACCEPT <streamKey> <driverThreadId>/],
  'The first run only checks sole ownership, then answers AXSTACK-ACCEPT <streamKey> <driverThreadId>.',
  /sole ownership/i, 'shared ownership');
rule('CRD-2: one idempotent proceed after verify and bind',
  [/dispatch-plan\.js --verify --launch-context/, /scope-claim\.js bind/, /one idempotent/i, /AXSTACK-PROCEED/],
  'After dispatch-plan.js --verify --launch-context and scope-claim.js bind, send one idempotent AXSTACK-PROCEED.',
  /one idempotent/i, 'repeated');
rule('CRD-2: lost send keeps the claim and reconciles',
  [/lost or ambiguous send/i, /keeps the claim/i, /reconciles/i, /before any resend/i],
  'A lost or ambiguous send keeps the claim and reconciles before any resend.', /keeps the claim/i, 'releases the claim');
rule('CRD-2: first start checks the claim with --initial-start',
  [/first start/i, /scope-claim\.js check --initial-start/],
  'On first start, run scope-claim.js check --initial-start.', /first start/i, 'every resume');
rule('CRD-2: resume omits initial-start pins',
  [/resume omits/i, /--initial-start/, /--head/],
  'A resume omits --head and --initial-start.', /omits/i, 'passes');
rule('CRD-3: one bound 60-minute orphan backstop schedule',
  [/keeps one schedule_task orphan check/i, /every 60 min/i, /bindToCurrentThread:true/, /deletes it on settle/i],
  'The Coordinator keeps one schedule_task orphan check (every 60 min, bindToCurrentThread:true) and deletes it on settle.',
  /keeps one/i, 'keeps several');
rule('CRD-3: backstop reads native waits instead of hasPendingChildRuns',
  [/backstop wake reads/i, /activeRunId/, /pendingBackgroundTasks/, /blockedOnThreadWait/, /pendingRequestCount/,
    /t3_pending_request/, /t3_queue/, /includeSubagents:true/],
  'A backstop wake reads activeRunId, pendingBackgroundTasks, blockedOnThreadWait, pendingRequestCount, t3_pending_request, t3_queue and t3_thread_list(includeSubagents:true).',
  /reads/i, 'ignores');
rule('CRD-3: orphan only when active, idle and ended without a wait',
  [/orphaned only when/i, /active or blocked/i, /idle/i, /ended without a wait or handback/i],
  'A Driver is orphaned only when active or blocked, idle, and ended without a wait or handback.', /only when/i, 'whenever');
rule('CRD-3: an orphan becomes a user hold',
  [/orphan becomes a user hold/i, /zero automatic relaunches/i],
  'An orphan becomes a user hold with zero automatic relaunches.', /user hold/i, 'automatic relaunch');
rule('CRD-4: Coordinator arbitrates sibling escalations',
  [/Coordinator arbitrates/i, /reprioritize/i, /pause/i, /resume/i, /asks the user/i],
  'The Coordinator arbitrates by a pause, resume or reprioritize request, or asks the user.', /arbitrates/i, 'ignores');
rule('CRD-4: each Driver keeps sole forge and record authority',
  [/each Driver keeps sole authority/i, /PRs/, /watches/i, /merges/i, /run record/i],
  'Each Driver keeps sole authority over its run record, merges, watches and PRs.', /sole/i, 'shared');
rule('W1 cutover finishes pre-fence work before overlapping admissions',
  [/open-PR author/i, /queued repair/i, /finishes on its old branch and worktree/i, /overlapping/i,
    /admission waits until/i, /drains/i],
  'An open-PR author or queued repair finishes on its old branch and worktree while an overlapping admission waits until it drains.',
  /waits until/i, 'proceeds before');
rule('2-turn fence: Turn 2 re-reads its run and checks before switching',
  [/Turn 2/, /re-reads its own activeRunId/i, /scope-claim\.js check --pre-switch/, /before step 1/i],
  'Turn 2 re-reads its own activeRunId and passes scope-claim.js check --pre-switch before step 1.',
  /before step 1/i, 'after step 1');
rule('2-turn fence: unbound runs make zero edits',
  [/turn-run-unbound/, /zero switches or edits/i],
  'On turn-run-unbound it makes zero switches or edits.', /zero/i, 'several');
