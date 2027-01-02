#!/usr/bin/env -S -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u NODE_V8_COVERAGE node
// Return one T3 argument object. Never start a task or grant permission.
import { isDeepStrictEqual } from 'node:util';
import { capabilityMismatch, dispatch, instantOf, parseArgs, readInputs } from './dispatch.mjs';
import { DRIVERS, LABS } from './quota-pace.mjs';
import { checkEarlyHold } from './quota-cache.mjs';
import { loadSettings } from './quota-sources.mjs';
import { catalogReason, labOf, MAINTENANCE_TOKENS, pick, preferredLab, provenanceGap, PURPOSES,
  retirementReason, REVIEWER_MODELS } from './quota-pick.mjs';
import { reviewGate } from './review-budget.mjs';
import { driverChoice, poolCondition, readScores, scorePolicy, strengths } from './task-strength.mjs';

const roleHelp = {
  'axstack-driver': 'Own an assigned workstream. Delegate only with permission.',
  'axstack-author': 'Implement a change.',
  'axstack-reviewer': 'Review a change independently.',
  'axstack-verifier': 'Test the result.',
  'axstack-sweeper': 'Collect and triage routine findings.',
};
const roles = Object.keys(roleHelp);
const tasks = [...strengths, 'other'];
const redirect = 'Use dispatch.mjs for owners, scouts, Councils, races and classification.';
const help = `Usage: node launch.mjs --role ROLE --task TYPE [--launch subagent|thread]
  [--purpose PURPOSE] [--user-model ID] [--cards FILE] [single-role dispatch.mjs options]

Choose one role.
${roles.map(role => `  ${role.padEnd(18)}${roleHelp[role]}`).join('\n')}
${redirect}
For verification, --mode video selects Astra high. Browser and device
(--mode browser or --mode device) use the default, Opus medium.
For review, pass --round counting every attempt on this change. Omitting
it assumes the first attempt, so the actual cap can go unchecked.
CLI --after-council holds without independent owner reconciliation. Owners can
call planLaunch(argv, { recovery: { work, record, reconcileOwner } }) in process.
Use original work facts and separate Council evidence. Reconcile this exact
launch, including any named model, against T3 history. See dispatch.mjs --help.
For a qualifying --purpose release, the owner can also call planLaunch(argv,
{ releaseReview }) with the same independent preflight as dispatch. The
returned verifyReleaseReview checks the completed seat using original inputs.
For later release rounds pass both releaseReview and recovery.

Every role requires --task (${tasks.join(', ')}).
Use --task other when no strength fits. Describe the work accurately once.
Do not change the description to obtain a different pick.

Optional --purpose is separate from --task. Choose it to match the job.
  performance     Driver or author optimizing speed, e.g. reduce query latency.
  investigation   Driver or author diagnosing a problem, e.g. trace a timeout.
                  Both favour Google when pools are close. For authors they
                  also switch the ordinary OpenAI choice from Sol to Astra.
  complex         Author tackling complex work, e.g. redesign a transaction
                  protocol. Requires Astra medium and stops if unavailable.
  peer            Reviewer checking someone else's pull request, e.g. a
                  contributor's patch. Favours Google when pools are close
                  and permits human work without a writer lab.
  release         Mandatory release or installation reviewer. Requires all
                  writer labs and prefers eligible healthy pools to reserves.
                  Selects the reviewer and grants no release or installation authority.
  maintenance     Sweeper doing routine upkeep, e.g. collect stale issues.
                  Requires Haiku medium and --tokens. Stops above ${MAINTENANCE_TOKENS.toLocaleString('en-US')} tokens.
Verifiers accept no purpose. Drivers have no complexity purpose. Describe
their task complexity in the brief.
--security leaves author, verifier and sweeper picks unchanged. State the
complexity of sensitive author work explicitly. For drivers it skips task
scores and raises Claude effort from medium to high, including models
named by the user. For reviewers it allows an extra round before Council
and restricts named choices to eligible reviewers.

Each pick reports task influence against --task other and purpose influence
against the same request without --purpose.
Give --author-lab for every writer when requesting an independent reviewer
or continuing an author's work.
Use --user-model only when the user explicitly named that exact model.
Supply a current T3 list with --capabilities FILE, required for unusual choices.
Only drivers use task scores, after the dispatcher applies its rules.
Scores use each model's best result at any effort on each benchmark.
A role may run it at lower effort. The long_context score rests on a
single benchmark.
Score files cannot be symbolic links. Use --cards to require a valid
model_cards.json. Without it, unusable cards in the Axstack config
directory leave the usual role choice in place.
${scorePolicy}

Check host capacity and launch rules first. For a subagent (default) add
the task text and title to delegateArgs. For another host specify its
environment and project. Use --launch thread only for an explicitly
requested new thread. Supply modelSelection, title and the task message.
Read back provider, model and effort after starting. No result grants authority.
To repeat the role decision with the same files, import dispatch and parseArgs
from dispatch.mjs and call dispatch(parseArgs(replay.argv), {onlyLab: replay.onlyLab}).
Exit 0 for a pick, 1 for invalid input and 2 for a hold.`;

function parse(argv) {
  const local = {};
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (['--race', '--council', '--classify'].includes(key)) throw Error(redirect);
    if (!['--launch', '--task', '--purpose', '--cards', '--user-model'].includes(key)) {
      args.push(key);
      continue;
    }
    if (Object.hasOwn(local, key)) throw Error(`duplicate ${key}`);
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw Error(`missing value for ${key}`);
    local[key] = value;
  }
  const role = args.includes('--role') ? args[args.indexOf('--role') + 1] : undefined;
  if (!roles.includes(role)) throw Error(`Expected --role ${roles.join('|')}. ${redirect}`);
  const launch = local['--launch'] ?? 'subagent';
  if (!['subagent', 'thread'].includes(launch)) throw Error('expected --launch subagent|thread');
  const purposes = PURPOSES.filter(p => {
    try { preferredLab(role, p); return true; } catch { return false; }
  });
  const task = local['--task'];
  const purpose = local['--purpose'];
  if (!task) throw Error(`Expected --task for ${role}: ${tasks.join('|')}`);
  if (purposes.includes(purpose)) args.push('--purpose', purpose);
  const flags = parseArgs(args);
  const path = local['--cards'];
  const now = flags['--now'] ? instantOf(flags['--now']).s * 1000 : Date.now();
  const cards = path ? readScores(path, task, now) : null;
  const author = role === 'axstack-author';
  const reviewer = role === 'axstack-reviewer';
  for (const [option, applies] of [
    ['--lab', author || role === 'axstack-driver'], ['--author-lab', author || reviewer],
    ['--exclude', reviewer], ['--round', reviewer], ['--mode', role === 'axstack-verifier'],
  ]) {
    if (args.includes(option) && !applies) throw Error(`${option} has no effect on this request`);
  }
  if (!tasks.includes(task) || (purpose && !purposes.includes(purpose))) {
    return { flags, hold: { role, task, purpose, requestedModel: local['--user-model'],
      acceptedTasks: [...tasks], acceptedPurposes: purposes, capabilitiesChecked: Boolean(flags['--capabilities']),
      reason: !tasks.includes(task) ? 'Unknown task type. Give a dispatcher purpose separately with --purpose.'
        : purposes.length ? `Unsupported purpose for ${role}` : `${role} accepts no purposes.` } };
  }
  if (args.includes('--tokens') && purpose !== 'maintenance') throw Error('--tokens has no effect on this request');
  return { flags, args, author, reviewer, launch, task,
    model: local['--user-model'], cards, now };
}

// Each question uses the original parse and one lazy read. Dispatch checks
// reviewer provenance and the round cap before it requests any quota data.
function questions({ flags, args }, data, recoveryBudget) {
  const read = async (...params) => data.snapshot ??= await data.read(...params);
  // The actual invocation consumed its proof once. Internal binding questions
  // use the ordinary picker, with only the already verified round check removed.
  const bindingFlags = recoveryBudget ? { ...flags, '--after-council': undefined, '--round': undefined } : flags;
  async function ask(onlyLab, bindingOnly = false) {
    // When T3 offers only the user's unusual model, ask for the lab's role
    // binding without a model catalog. Check the real model against both below.
    const argv = bindingOnly ? args.filter((arg, i) =>
      !['--capabilities', '--catalog-dir'].some(key => arg === key || args[i - 1] === key)) : args;
    const source = bindingOnly ? () => ({ ...data.snapshot, catalogs: null, capabilities: null,
      reviewCatalogs: data.snapshot.catalogs }) : read;
    const { result } = await dispatch(bindingFlags, { onlyLab, read: source });
    return { ...result, replay: { argv, onlyLab } };
  }
  return { ask, inputs: () => data.snapshot };
}

function refusal(answer, lab) {
  const pool = answer.pools?.[lab];
  if (pool?.hold) return 'manual hold';
  const details = answer.excluded.filter(entry => !lab || entry.lab === lab).map(entry => entry.reason);
  return details.length ? details.join(', ') : answer.reason;
}

// A provider can list a model from another lab. Only its full ID establishes authorship.
function namedLab({ flags, model, reviewer }, capabilities, pin) {
  if (LABS.includes(model)) return { hold: 'A lab name is not a model ID.' };
  const offers = capabilities?.providers.filter(p => p.models.some(m => m.id === model));
  if (offers?.length === 0) return { hold: 'The model does not exist in the supplied T3 list.' };
  const unchecked = 'Cannot check quota or reviewer independence.';
  if (offers?.every(p => !Object.values(DRIVERS).includes(p.driverKind))) {
    const providers = offers.map(p => p.driverKind ?? p.providerInstanceId);
    return { hold: `Unsupported provider for this model (${providers.join(', ')}). ${unchecked}` };
  }
  let lab;
  try { lab = labOf(model); } catch {
    return { hold: `The model's lab is unknown. ${unchecked}` };
  }
  if (reviewer && flags['--author-lab'].includes(lab)) return { hold: 'reviewer belongs to a writer lab' };
  if (reviewer && flags['--exclude'].includes(lab)) return { hold: 'excluded reviewer lab' };
  if (pin && lab !== pin) return { hold: 'conflicts with the writing lab or --lab' };
  if (offers && !offers.some(p => p.driverKind === DRIVERS[lab])) {
    return { hold: 'Cannot check quota for this provider and model pairing.' };
  }
  return { lab };
}

// Ask policy without quota, catalogs or size limits. Real dispatch still checks every limit.
function requiredBinding(flags) {
  const { role, '--purpose': purpose } = flags;
  const request = { role, mode: flags['--mode'], authorLabs: flags['--author-lab'], exclude: flags['--exclude'],
    security: flags['--security'], tokens: 0 };
  const binding = pick({ ...request, purpose });
  if (binding.reason !== 'pin: required binding') return null;
  const by = purpose && pick(request).reason !== binding.reason ? `the ${purpose} purpose` : `the ${role} role`;
  return { by, model: binding.target.model, lab: binding.lab };
}

// This is the only exception to using a dispatcher target verbatim.
async function named(request, ordinary, query, fixed, pin) {
  const { flags, model, reviewer } = request;
  const { capabilities, dirCatalogs } = query.inputs();
  const { lab, hold } = namedLab(request, capabilities, pin);
  if (hold) return { hold };
  if (fixed && model !== fixed.model) return { hold: `The requested model conflicts with the model fixed by ${fixed.by}.` };
  const outside = reviewer && !REVIEWER_MODELS.includes(model);
  if (outside && flags['--security']) return { hold: 'This model does not qualify as an outside reviewer.' };
  const actual = await query.ask(lab);
  const answer = actual.action === 'pick' ? actual : await query.ask(lab, true);
  if (answer.action !== 'pick') return { hold: refusal(answer, lab) };
  const unusual = answer.target.model !== model;
  // The automatic pacing limit does not apply to a model the user requested.
  const fable = model.startsWith('claude-fable-');
  if (fable && answer.pools.claude.fable?.councilOk === false) {
    return { hold: 'Fable has reached the hard limit on its own allowance.' };
  }
  const target = { ...answer.target, model };
  const retired = retirementReason(model);
  if (retired) return { hold: retired };
  if (unusual && !capabilities) return {
    hold: 'This role normally uses another model. Supply --capabilities to verify the model and required effort in T3.',
  };
  const [key, effort] = Object.entries(target.options)[0];
  const error = (capabilities && capabilityMismatch(capabilities, target, DRIVERS[lab]))
    || catalogReason(dirCatalogs, target.providerInstanceId, DRIVERS[lab], model, key, effort);
  if (error) return { hold: error };
  if (!unusual) return { answer: actual, usualModel: ordinary.target?.model ?? null };
  return { answer, target, usualModel: ordinary.action === 'pick' ? ordinary.target.model : null,
    unknownAllowance: fable && answer.pools.claude.fable?.used == null,
    warning: outside ? 'This model cannot count as a required outside reviewer.' : undefined };
}

function summary(pools = {}) {
  const states = Object.entries(pools).map(([lab, { state, stale, pressureEstimated, partial, degraded, hold }]) =>
    [lab, { state, stale, pressureEstimated, partial, degraded, manualHold: Boolean(hold) }]);
  return { pools: Object.fromEntries(states), unknownPools: states.filter(([, p]) => p.state === 'unknown').map(([lab]) => lab) };
}

function held(details) {
  return { code: 2, result: { ...details, action: 'held', taskUsed: false, grantsAuthority: false } };
}

async function decide(request, data, recoveryBudget) {
  const { flags, author, task, launch, model, now } = request;
  const { role } = flags;
  const driver = role === 'axstack-driver';
  const writers = flags['--author-lab'];
  const writer = author ? writers[0] : undefined;
  const pin = writer || flags['--lab'];
  const query = questions(request, data, recoveryBudget);
  const ordinary = await query.ask(writer);
  const purpose = flags['--purpose'];
  const base = { role, task, purpose, requestedModel: model, capabilitiesChecked: Boolean(flags['--capabilities']),
    grantsAuthority: false, quotaWarnings: ordinary.quotaWarnings, ...summary(ordinary.pools) };
  const hold = (reason, replay) => held({ ...base, reason, replay: model || recoveryBudget ? undefined : replay });
  if (!ordinary.pools) return hold(ordinary.reason, ordinary.replay);
  if (writer && (new Set(writers).size > 1 || (flags['--lab'] && flags['--lab'] !== writer))) {
    return hold('conflicting writing labs');
  }
  const fixed = requiredBinding(flags);
  if (fixed && writer && fixed.lab !== writer) return hold(`The model fixed by ${fixed.by} conflicts with writing lab ${writer}.`);
  const security = flags['--security'];
  let answer = ordinary;
  let rule = fixed ? 'fixed' : writer ? 'writer' : pin ? 'lab' : 'role';
  let reason;
  let choice;
  if (model) {
    choice = await named(request, ordinary, query, fixed, pin);
    if (choice.hold) return hold(choice.hold);
    answer = choice.answer;
    rule = 'user';
    reason = 'The user chose this model. The dispatcher sets the effort for this role' + (purpose ? ' and purpose.' : '.');
    if (choice.unknownAllowance) reason += " Fable's allowance reading is unknown.";
    if (driver && ordinary.action === 'pick') reason += poolCondition(ordinary);
  } else if (ordinary.action !== 'pick') {
    return hold(ordinary.reason, ordinary.replay);
  } else if (!driver) {
    reason = 'Task type is not used for this role. The dispatcher chooses the model and effort.';
    if (fixed) reason += ` The model is fixed by ${fixed.by}.`;
  } else {
    const readCards = () => data.cards ??= readScores(null, task, now);
    ({ answer, rule, reason } = await driverChoice(ordinary, { rule, task, ask: query.ask, readCards, security, fixed }));
  }
  if (answer.action !== 'pick') return hold(refusal(answer, answer.replay.onlyLab));
  if (security && driver) reason += ' Task scores are not applied with --security.';
  if (security && request.reviewer) reason += ' This pick meets the security requirement for reviewers.';
  const taskUsed = rule === 'strength';
  if (!taskUsed && (driver || model)) reason += ' Task type had no influence.';
  const result = { ...base, action: 'pick', rule, reason, taskUsed,
    ...recoveryBudget, dispatchReason: answer.reason, replay: recoveryBudget ? undefined : answer.replay,
    usualModel: choice?.usualModel, warning: choice?.warning };
  const target = choice?.target ?? answer.target;
  if (launch === 'subagent') {
    result.delegateArgs = choice?.target ? { ...answer.delegateArgs, target } : answer.delegateArgs;
  } else {
    result.modelSelection = { instanceId: target.providerInstanceId, model: target.model, options: target.options };
    if (answer.isolation === 'worktree') {
      result.warning = 'A new thread uses the project root by default. Request a separate worktree.';
    }
  }
  return { code: 0, result, target, ordinary: ordinary.action === 'pick' ? ordinary.target : undefined };
}

function explainEffect(answer, plain) {
  const actual = answer.target;
  const without = plain.target;
  const changed = !isDeepStrictEqual(actual, without);
  let effect;
  if (!actual) effect = without ? 'changed the result to a hold' : 'had no effect on whether the request stops';
  else if (!without) effect = 'made this pick possible';
  else if (actual.model !== without.model) effect = 'changed the final model';
  else if (actual.providerInstanceId !== without.providerInstanceId) effect = 'changed the provider';
  else if (changed) effect = 'changed the required effort';
  else if (!isDeepStrictEqual(answer.ordinary, plain.ordinary)) {
    effect = 'changed the ordinary decision but had no effect on the final settings';
  } else effect = 'had no effect on the ordinary or final settings';
  return { changed, effect };
}

function explainPurpose(answer, plain) {
  const { result } = answer;
  const { changed, effect } = explainEffect(answer, plain);
  const note = result.purpose === 'maintenance' ? ' The comparison runs without --purpose and --tokens.' : '';
  return { purposeChanged: changed, purposeReason: `Dispatcher purpose ${result.purpose} ${effect}.${note}` };
}

async function launchRecovery(request, recovery) {
  const { flags, model, launch, task } = request;
  const role = flags.role;
  const purpose = flags['--purpose'];
  const gap = provenanceGap({ role, purpose, authorLabs: flags['--author-lab'] });
  if (gap) return { hold: held({ role, task, purpose, reason: gap, requestedModel: model }) };
  const { budget, hold } = await reviewGate(flags, model ? 'named-launch' : 'launch', recovery, {
    selection: { launch, task, ...(model && { model }) },
  });
  return hold ? { hold: held({ role, task, purpose, requestedModel: model, ...budget, ...hold }) } : { budget };
}

async function launchReleaseReview(request, options) {
  const { flags, task, model, launch } = request;
  const base = { role: flags.role, purpose: flags['--purpose'], task, requestedModel: model };
  if (launch !== 'subagent') {
    await validateEarlyInputs(flags, options.read);
    return held({ ...base, reason: 'release review requires a delegated reviewer' });
  }
  const { recovery, releaseReview } = options;
  const releaseLaunch = { launch, task, ...(model && { model }) };
  let readStarted = false;
  const read = options.read ?? readInputs;
  const answer = await dispatch(flags, { recovery, releaseReview, releaseLaunch, read: (...args) => {
    readStarted = true;
    return read(...args);
  } });
  if (!readStarted) await validateEarlyInputs(flags, options.read);
  if (answer.code) return held({ ...answer.result, ...base });
  return { ...answer, result: { ...answer.result, ...base, taskUsed: false } };
}

async function validateEarlyInputs(flags, read) {
  // An explicit usage snapshot can be validated without contacting providers.
  if (flags['--usage-file'] && !read) await readInputs(flags);
  else {
    if (flags['--settings']) loadSettings(flags['--settings']);
    checkEarlyHold(flags);
  }
}

export async function planLaunch(argv, options = {}) {
  const request = parse(argv);
  if (!request.hold && options.releaseReview !== undefined) return launchReleaseReview(request, options);
  const recovery = !request.hold && request.flags['--after-council'] ? await launchRecovery(request, options.recovery) : null;
  const data = { cards: request.cards, read: options.read ?? readInputs };
  const answer = request.hold ? held(request.hold) : recovery?.hold ?? await decide(request, data, recovery?.budget);
  if (!data.snapshot) {
    // Validate explicit snapshot files offline even on an early hold. A
    // caller-supplied input reader replaces the file-backed snapshot.
    await validateEarlyInputs(request.flags, options.read);
    if (request.hold || recovery?.hold) return answer;
  }
  const { code, result } = answer;
  if (recovery) return { code, result };
  if (request.flags['--security'] && (request.reviewer || result.role === 'axstack-driver')) {
    const flags = { ...request.flags, '--security': false };
    const plain = await decide({ ...request, flags }, data);
    const { changed, effect } = explainEffect(answer, plain);
    if (changed) {
      if (answer.target && !request.model) result.rule = 'security';
      if (!/[.!?]$/.test(result.reason)) result.reason += '.';
      result.reason += ` --security ${effect}.`;
    }
  }
  if (result.purpose) {
    // Both decisions include ranking and named choices, with the same quota and scores.
    const flags = { ...request.flags, '--purpose': undefined, '--tokens': undefined };
    const plain = await decide({ ...request, flags }, data);
    Object.assign(result, explainPurpose(answer, plain));
  }
  return { code, result };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) console.log(help);
  else {
    try {
      const { result, code } = await planLaunch(argv);
      console.log(JSON.stringify(result, null, argv.includes('--json') ? 0 : 2));
      process.exitCode = code;
    } catch (error) {
      console.error('launch:', error instanceof SyntaxError ? 'invalid JSON input' : error.message);
      process.exitCode = 1;
    }
  }
}
