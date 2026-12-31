#!/usr/bin/env -S -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u NODE_V8_COVERAGE node
// Return one T3 argument object. Never start a task or grant permission.
import { isDeepStrictEqual } from 'node:util';
import { capabilityMismatch, dispatch, instantOf, parseArgs, readInputs } from './dispatch.mjs';
import { DRIVERS, LABS } from './quota-pace.mjs';
import { catalogReason, labOf, preferredLab, PURPOSES, REVIEWER_MODELS } from './quota-pick.mjs';
import { compare, hasHealthyPool, readScores, scorePolicy, strengths } from './task-strength.mjs';

const roles = ['axstack-driver', 'axstack-author', 'axstack-reviewer', 'axstack-verifier', 'axstack-sweeper'];
const redirect = 'Use dispatch.mjs for owners, scouts, Councils, races and classification.';
const help = `Usage: node launch.mjs --role ROLE --task TYPE [--launch subagent|thread]
  [--user-model ID] [--cards FILE] [single-role dispatch.mjs options]

Roles: ${roles.join(', ')}. ${redirect}
Tasks: ${[...strengths, 'other'].join(', ')} or a dispatcher purpose
(${PURPOSES.join(', ')}). A --purpose alone also states the task.
Use --task other when no strength fits. Give --author-lab for every writer
when requesting an independent reviewer or continuing an author's work.
Use --user-model only when the user explicitly named that exact model.
Supply a current T3 list with --capabilities FILE, required for unusual choices.
Only drivers use task scores. Other roles still need a task and keep the
dispatcher purposes. Scores use each model's best result at any effort on
each benchmark. A role may run it at lower effort. The long_context score
rests on a single benchmark.
Use --cards to require a valid model_cards.json. Without it, unusable cards
in the Axstack config directory leave the usual role choice in place.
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
  const accepted = [...strengths, 'other', ...purposes];
  const purpose = local['--purpose'];
  if (!purpose && !task) throw Error(`Expected --task for ${role}: ${accepted.join('|')}`);
  const invalid = (task && !accepted.includes(task)) || (purpose && !purposes.includes(purpose));
  if (purposes.includes(task)) args.push('--purpose', task);
  if (purposes.includes(purpose)) args.push('--purpose', purpose);
  const flags = parseArgs(args);
  const path = local['--cards'];
  const now = flags['--now'] ? instantOf(flags['--now']).s * 1000 : Date.now();
  const cards = path ? readScores(path, task ?? purpose, now) : null;
  if (invalid) {
    return { hold: { role, task: task ?? purpose, purpose, requestedModel: local['--user-model'],
      acceptedTasks: accepted, acceptedPurposes: purposes, capabilitiesChecked: Boolean(flags['--capabilities']),
      reason: `Unsupported task or purpose for ${role}` } };
  }
  const author = role === 'axstack-author';
  const reviewer = role === 'axstack-reviewer';
  for (const [option, applies] of [
    ['--lab', author || role === 'axstack-driver'], ['--author-lab', author || reviewer],
    ['--exclude', reviewer], ['--round', reviewer], ['--mode', role === 'axstack-verifier'],
    ['--tokens', flags['--purpose'] === 'maintenance'],
  ]) {
    if (args.includes(option) && !applies) throw Error(`${option} has no effect on this request`);
  }
  return { flags, args, author, reviewer, launch, task: task ?? purpose,
    model: local['--user-model'], cards, now };
}

// Each question uses the original parse and one lazy read. Dispatch checks
// reviewer provenance and the round cap before it requests any quota data.
function questions({ flags, args }) {
  let snapshot;
  const read = async (...params) => snapshot ??= await readInputs(...params);
  async function purposeChanged(answer) {
    const plain = { ...flags, '--purpose': undefined, '--tokens': undefined };
    const { result } = await dispatch(plain, { read, onlyLab: answer.replay.onlyLab });
    return result.action !== 'pick' || !isDeepStrictEqual(result.target, answer.target);
  }
  async function ask(onlyLab, bindingOnly = false) {
    // When T3 offers only the user's unusual model, ask for the lab's role
    // binding without a model catalog. Check the real model against both below.
    const argv = bindingOnly ? args.filter((arg, i) =>
      !['--capabilities', '--catalog-dir'].some(key => arg === key || args[i - 1] === key)) : args;
    const source = bindingOnly ? () => ({ ...snapshot, catalogs: null, capabilities: null }) : read;
    const { result } = await dispatch(flags, { onlyLab, read: source });
    return { ...result, replay: { argv, onlyLab } };
  }
  return { ask, purposeChanged, inputs: () => snapshot };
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

// This is the only exception to using a dispatcher target verbatim.
async function named(request, ordinary, query, fixed, pin) {
  const { flags, model, reviewer } = request;
  const { capabilities, dirCatalogs } = query.inputs();
  const { lab, hold } = namedLab(request, capabilities, pin);
  if (hold) return { hold };
  const outside = reviewer && !REVIEWER_MODELS.includes(model);
  if (outside && flags['--security']) return { hold: 'security requires a qualifying outside reviewer' };
  const answer = await query.ask(lab, true);
  if (answer.action !== 'pick') return { hold: fixed ? 'fixed role requirement: ' + refusal(answer, lab) : refusal(answer, lab) };
  const unusual = answer.target.model !== model;
  if (fixed && unusual) return { hold: 'conflicts with the fixed role model' };
  // The automatic pacing limit does not apply to a model the user requested.
  const fable = model.startsWith('claude-fable-');
  if (fable && answer.pools.claude.fable?.councilOk === false) {
    return { hold: 'Fable has reached the hard limit on its own allowance.' };
  }
  if (unusual && !capabilities) return {
    hold: 'This role normally uses another model. Supply --capabilities to verify the model and required effort in T3.',
  };
  const target = { ...answer.target, model };
  const [key, effort] = Object.entries(target.options)[0];
  const error = (capabilities && capabilityMismatch(capabilities, target, DRIVERS[lab]))
    || catalogReason(dirCatalogs, target.providerInstanceId, DRIVERS[lab], model, key, effort);
  if (error) return { hold: error };
  if (!unusual) return { answer: await query.ask(lab), usualModel: ordinary.target?.model ?? null };
  return { answer, target, usualModel: ordinary.action === 'pick' ? ordinary.target.model : null,
    unknownAllowance: fable && answer.pools.claude.fable?.used == null,
    warning: outside ? 'This model cannot count as a required outside reviewer.' : undefined };
}

function summary(pools = {}) {
  const states = Object.entries(pools).map(([lab, { state, stale, pressureEstimated, degraded, hold }]) =>
    [lab, { state, stale, pressureEstimated, degraded, manualHold: Boolean(hold) }]);
  return { pools: Object.fromEntries(states), unknownPools: states.filter(([, p]) => p.state === 'unknown').map(([lab]) => lab) };
}

function held(details) {
  return { code: 2, result: { ...details, action: 'held', taskUsed: false, grantsAuthority: false } };
}

export async function planLaunch(argv) {
  const request = parse(argv);
  if (request.hold) return held(request.hold);
  const { flags, author, task, launch, model, cards, now } = request;
  const { role } = flags;
  const driver = role === 'axstack-driver';
  const writers = flags['--author-lab'];
  const writer = author ? writers[0] : undefined;
  const pin = writer || flags['--lab'];
  const query = questions(request);
  const ordinary = await query.ask(writer);
  const base = { role, task, requestedModel: model, capabilitiesChecked: Boolean(flags['--capabilities']),
    grantsAuthority: false, ...summary(ordinary.pools) };
  const hold = (reason, replay) => held({ ...base, reason, replay: model ? undefined : replay });
  if (!ordinary.pools) return hold(ordinary.reason, ordinary.replay);
  if (writer && (new Set(writers).size > 1 || (flags['--lab'] && flags['--lab'] !== writer))) {
    return hold('conflicting writing labs');
  }
  const purpose = flags['--purpose'];
  const fixed = role === 'axstack-verifier' || purpose === 'complex' || purpose === 'maintenance';
  const healthyChoice = driver && !model && ordinary.action === 'pick' && await hasHealthyPool(ordinary, query.ask, pin);
  let answer = ordinary;
  let rule = fixed ? 'fixed' : writer ? 'writer' : pin ? 'lab' : flags['--security'] ? 'security' : 'role';
  let reason;
  let choice;
  if (model) {
    choice = await named(request, ordinary, query, fixed, pin);
    if (choice.hold) return hold(choice.hold);
    answer = choice.answer;
    rule = 'user';
    reason = 'The user chose this model. The role sets the effort.';
    if (choice.unknownAllowance) reason += " Fable's allowance reading is unknown.";
  } else if (ordinary.action !== 'pick') {
    const why = fixed && writer ? `fixed role requirement in writing lab ${writer}: ` : '';
    return hold(why + ordinary.reason, ordinary.replay);
  } else if (!driver) {
    reason = 'Task type is not used for this role. The dispatcher chooses the model and effort.';
    if (purpose) reason += ` Dispatcher purpose: ${purpose}.`;
  } else if (!healthyChoice) {
    reason = 'No healthy eligible pool remained.';
  } else if (rule !== 'role') {
    reason = `${rule} requirement takes precedence over scores (${ordinary.reason}).`;
  } else if (strengths.includes(task)) {
    const compared = await compare(ordinary, cards ?? readScores(null, task, now), query.ask);
    if (compared.answer) { answer = compared.answer; rule = 'strength'; }
    reason = compared.reason;
  } else {
    reason = purpose ? `Dispatcher purpose: ${purpose}.` : 'No matching strength requested.';
  }
  if (answer.action !== 'pick') return hold(refusal(answer, answer.replay.onlyLab));
  // A mandatory purpose can still set the dispatch binding when scoring is unavailable.
  const purposeChanged = task === purpose && !model ? await query.purposeChanged(answer) : undefined;
  if (healthyChoice && purposeChanged === false) reason += ' The same role binding wins without the purpose.';
  const taskUsed = rule === 'strength' || (healthyChoice && purposeChanged === true);
  if (!taskUsed && (driver || model)) reason += ' Task type had no influence.';
  const result = { ...base, action: 'pick', rule, reason, taskUsed, purposeChanged,
    dispatchReason: answer.reason, replay: answer.replay, usualModel: choice?.usualModel, warning: choice?.warning };
  const target = choice?.target ?? answer.target;
  if (launch === 'subagent') {
    result.delegateArgs = choice?.target ? { ...answer.delegateArgs, target } : answer.delegateArgs;
  } else {
    result.modelSelection = { instanceId: target.providerInstanceId, model: target.model, options: target.options };
    if (answer.isolation === 'worktree') {
      result.warning = 'A new thread uses the project root by default. Request a separate worktree.';
    }
  }
  return { code: 0, result };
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
