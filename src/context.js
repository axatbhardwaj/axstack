import { checkGlobalBudget } from './context-budget.js';
import { indexedCore, readModules } from './context-modules.js';
import { applyContext } from './context-apply.js';
import {
  hostCardState, localHostname, plannedHostCard, validHostname, readHosts, withHosts,
} from './context-hosts.js';
import { profileText, projectFile } from './context-block.js';
import { FILES, GEMINI, contextFiles, requireSafe } from './context-files.js';
import { recoverContext } from './context-recover.js';
import { runSourceSync } from './context-source.js';
import { observeDoctorSource, revisionSha } from './context-source-state.js';
import { LOCK, loadState, sameFile } from './context-state.js';
export { projectContext } from './context-block.js';

// Every doctor result leaves through withHostCard, because a dropped field would hide the card status.
// Doctor calls afterWrite with hostCard and plan after each step, so that tests can inject a race.
export function runContext(home, verb, apply, afterWrite = undefined, hostname = undefined) {
  if (verb !== 'doctor') return planContext(home, verb, apply, afterWrite, hostname);
  const local = hostname === undefined ? localHostname() : validHostname(hostname);
  const before = localHostCard(home, local);
  afterWrite?.('hostCard');
  const seen = {};
  const plan = planContext(home, verb, apply, afterWrite, local, seen);
  afterWrite?.('plan');
  const planned = plannedHostCard(seen.hosts, local);
  const { state, recorded } = observeDoctorSource(home, plan.gaps.length > 0);
  const source = { state, commit: recorded?.commit ?? null, canonical: null };
  return withHostCard({ ...plan, source }, [before, planned, localHostCard(home, local)]);
}

export function runContextSync(options) {
  const hostname = options.hostname === undefined ? localHostname() :
    validHostname(options.hostname);
  return runSourceSync(options, (files, state, profile, gaps) =>
    planRender(files, state, { ...profile, hostname }, 'install', gaps));
}

// An unsafe home reads as unreadable, because the card could not be checked.
function localHostCard(home, hostname) {
  try {
    return hostCardState(contextFiles(home), hostname);
  } catch {
    return { status: 'unreadable' };
  }
}

const cardKey = state => state && `${state.status}:${state.hash ?? ''}`;

// Report the last read and hold on any change, because snapshots that differ describe no real state.
// A missing or unreadable card is a gap, because doctor exits 0 only for present or absent.
function withHostCard(result, [before, planned, after]) {
  const changed = cardKey(before) !== cardKey(after) ||
    (planned !== null && cardKey(planned) !== cardKey(after));
  const hostCard = after.status;
  const gaps = [
    ...result.gaps,
    ...(result.source.state === 'unmanaged' ? [] :
      [`Context source: ${result.source.state}`]),
    ...(changed ? ['Host card changed during doctor'] : []),
    ...(['missing', 'unreadable'].includes(hostCard) ? [`Host card ${hostCard}`] : []),
  ];
  return { ...result, action: gaps.length ? 'held' : result.action, gaps, hostCard };
}

function planContext(home, verb, apply, afterWrite, hostname, seen = {}) {
  const gaps = [];
  const doctor = verb === 'doctor';
  const restore = verb === 'restore';
  let files;
  let state;
  try {
    files = contextFiles(home);
    requireSafe(!files.inspect(LOCK));
    state = loadState(files);
    if (restore) requireSafe(state.raw);
  } catch {
    gaps.push('Unsafe home, busy writer or unavailable recovery state');
    return { action: 'held', destinations: [], gaps };
  }
  const check = previewCheck(gaps);
  const profile = doctor || verb === 'install' ? {
    core: check('core.md', () => profileText(files, 'core')),
    modules: check('modules', () => readModules(files)),
    legacy: check('legacy.md', () => profileText(files, 'legacy')),
    hosts: check('hosts', () => readHosts(files)),
    hostname: undefined,
  } : null;
  seen.hosts = profile?.hosts;
  if (profile?.hosts) profile.hostname = hostname === undefined ? localHostname() : validHostname(hostname);
  const { destinations, changes } = planRender(files, state, profile, verb, gaps, check);
  const held = { action: 'held', destinations, gaps };
  if (gaps.length) return held;
  const changed = changes.some(change => !sameFile(change.before, change.after));
  if (apply && changed && !doctor) {
    try {
      applyContext(files, state, changes, profile, restore, afterWrite, gaps);
    } catch {
      gaps.push('Context transaction stopped');
      return held;
    }
  }
  const action = doctor ? 'current' : !apply ? 'preview' : changed ? 'applied' : 'unchanged';
  return { action, destinations, gaps };
}

function planRender(files, state, profile, verb, gaps, check = previewCheck(gaps)) {
  const destinations = [];
  const changes = [];
  const doctor = verb === 'doctor';
  const restore = verb === 'restore';
  for (const [index, pair] of FILES.entries()) {
    const [path, alias] = pair;
    const before = check(path, () => files.read(path));
    const targets = check(alias ?? path, () => files.targets(pair, !!before));
    const item = { path, targets: targets ?? [path], bytes: Buffer.byteLength(before?.text ?? '') };
    if (doctor) destinations.push({ ...item, status: 'conflicting' });
    if (!targets || before === undefined) continue;
    if (profile && (!profile.core || !profile.modules || profile.legacy === undefined ||
      profile.hosts === undefined)) continue;
    check(path, () => {
      const row = state.rows[index];
      const owner = row?.current.owner;
      const oldSeparator = owner?.separator ?? null;
      let after;
      let separator;
      if (restore) {
        requireSafe(sameFile(before, row.current.file));
        after = row.previous.file;
        requireSafe(after || targets.length === 1);
      } else {
        const core = withHosts(indexedCore(profile, path), profile);
        if (profile) checkGlobalBudget(path, core, gaps);
        const plan = projectFile(before, owner, verb, core, profile?.legacy);
        // Both sides must fit, because restore must be able to write the original.
        if (path === GEMINI && item.bytes > 24000) {
          gaps.push(`${path} already exceeds 24000 bytes`);
          return;
        }
        if (doctor) {
          destinations.at(-1).status = plan.status;
          if (plan.status !== 'current') gaps.push(`${path}: ${plan.status}`);
          return;
        }
        requireSafe(plan.text !== undefined);
        separator = plan.separator;
        after = plan.text === null ? null : {
          text: plan.text, mode: before?.mode ?? 0o600, gid: before?.gid ?? process.getegid(),
        };
      }
      item.bytes = Buffer.byteLength(after?.text ?? '');
      destinations.push(item);
      if (path === GEMINI && item.bytes > 24000) gaps.push(`${path} exceeds 24000 bytes`);
      changes.push({ path, pair, targets, before, after, oldSeparator, separator });
    });
  }
  return { destinations, changes };
}

function previewCheck(gaps) {
  return (path, operation) => {
    try {
      return operation();
    } catch {
      gaps.push(`Cannot safely preview ${path}`);
    }
  };
}

const HELP = `Usage: axstack context install|uninstall|restore [--apply] [--json]
       axstack context sync [--revision <sha>] [--apply] [--json]
       axstack context recover [--apply] [--json]
       axstack context doctor [--json]
Install, doctor and sync check each rendered global block against 6000 o200k_base
tokens. AXSTACK_CONTEXT_TOKEN_LIMIT may lower this ceiling for a provider.
Install reads ~/.config/axstack/context/core.md and optional legacy.md, modules/*.md,
modules/captains/*.md, modules/yonkos/*.md and hosts/*.md (This host from the
kernel hostname). Doctor checks sources, ownership and the local host card
without writes. Mutators preview by default.
--apply updates Claude, Codex, OpenCode and Antigravity instructions and
backups under ~/.local/state/axstack/context. It creates missing directories
and uses an exclusive writer/ lock there. Alternate links must
point directly to their primary. Uninstall strips owned context only.
Restore recovers the previous outputs and modes if current outputs still match.
Sync verifies the repository bound by axstack bind, checks its complete
main tree (or a full lowercase --revision SHA) through gh and previews the
render. It downloads only files whose Git ID matches no local source.
A GitHub rate limit refusal holds and names its reset time.
--apply writes sources at 0600, renders the outputs, then records the
revision. Adoption requires a byte-identical local profile.
Recover inspects an interrupted writer. --apply clears a finished writer or
rolls back a recognized partial write. Foreign changes require reconciliation.
Doctor uses local evidence only. Source states in order:
interrupted, locally-modified, pending-render, unmanaged, unknown.
A clean managed source is unknown, because doctor skips remote comparison.
Only unmanaged sources add no source gap.
--json prints the action, gaps and command-specific status and paths.
Doctor hostCard states, where missing and unreadable are gaps:
absent without hosts/, because cards are optional.
present for a valid local card, because routing can read it.
missing without a valid card for this hostname, because routing cannot place it.
unreadable when home, hosts/ or the card is unsafe, because unchecked is not missing.
A card that changes during doctor holds, because differing reads describe no state.
For uncached Bun runs set BUN_RUNTIME_TRANSPILER_CACHE_PATH=0.
Exit 0 for success, 2 for held, 1 for invalid arguments.`;

export function contextCli(argv) {
  const [verb, ...args] = argv;
  const valid = ['install', 'doctor', 'uninstall', 'restore', 'sync', 'recover'].includes(verb);
  if ((verb === '--help' && !args.length) || (valid && args.length === 1 && args[0] === '--help')) {
    console.log(HELP);
    return 0;
  }
  if (!valid) throw new Error(HELP);
  const flags = new Set();
  let revision;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (flags.has(arg)) throw new Error(HELP);
    flags.add(arg);
    if (verb === 'sync' && arg === '--revision') {
      revision = args[++i];
      if (!revisionSha(revision)) throw new Error(HELP);
    } else if (arg !== '--json' && !(arg === '--apply' && verb !== 'doctor')) {
      throw new Error(HELP);
    }
  }
  const home = Bun.env.HOME;
  const apply = flags.has('--apply');
  const plan = verb === 'sync' ? runContextSync({ home, revision, apply }) :
    verb === 'recover' ? recoverContext(home, apply) :
    runContext(home, verb, apply);
  if (flags.has('--json')) console.log(JSON.stringify(plan));
  else {
    console.log(`Context ${verb}: ${plan.action}`);
    if ('revision' in plan && plan.revision) console.log(`Revision: ${plan.revision}`);
    if ('recovery' in plan && plan.recovery) console.log(`Recovery: ${plan.recovery}`);
    if ('source' in plan) {
      const { state, commit, canonical } = plan.source;
      console.log(`Source: ${state} (applied ${commit ?? 'unknown'}, canonical ${canonical ?? 'unknown'})`);
    }
    if ('hostCard' in plan) console.log(`Host card: ${plan.hostCard}`);
    if ('sources' in plan) {
      for (const { path, status } of plan.sources) console.log(`${path}: ${status}`);
    }
    for (const item of 'destinations' in plan ? plan.destinations : []) {
      console.log(`${item.path}: ${item.status ?? `${item.bytes} bytes`} (${item.targets.join(', ')})`);
    }
    for (const gap of plan.gaps) console.log(gap);
  }
  return plan.gaps.length ? 2 : 0;
}
