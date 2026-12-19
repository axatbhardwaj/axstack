import { indexedCore, readModules } from './context-modules.js';
import { applyContext, recoverContext } from './context-apply.js';
import {
  hostCardState, localHostname, plannedHostCard, validHostname, readHosts, withHosts,
} from './context-hosts.js';
import { profileText, projectFile } from './context-block.js';
import { FILES, GEMINI, contextFiles, requireSafe } from './context-files.js';
import { LOCK, loadState, sameFile } from './context-state.js';
export { projectContext } from './context-block.js';
export { recoverContext } from './context-apply.js';

// Every doctor result leaves through withHostCard, because a dropped field would hide the card status.
// Doctor calls afterWrite with hostCard and plan after each step, so that tests can inject a race.
export function runContext(home, verb, apply, afterWrite = undefined, hostname = undefined) {
  if (verb !== 'doctor') return planContext(home, verb, apply, afterWrite, hostname);
  const local = hostname === undefined ? localHostname() : validHostname(hostname);
  const before = localHostCard(home, local);
  afterWrite?.('hostCard');
  const seen = {};
  const result = planContext(home, verb, apply, afterWrite, local, seen);
  afterWrite?.('plan');
  const planned = plannedHostCard(seen.hosts, local);
  return withHostCard(result, [before, planned, localHostCard(home, local)]);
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
    ...(changed ? ['Host card changed during doctor'] : []),
    ...(['missing', 'unreadable'].includes(hostCard) ? [`Host card ${hostCard}`] : []),
  ];
  return { ...result, action: gaps.length ? 'held' : result.action, gaps, hostCard };
}

function planContext(home, verb, apply, afterWrite, hostname, seen = {}) {
  const destinations = [];
  const gaps = [];
  const held = { action: 'held', destinations, gaps };
  const doctor = verb === 'doctor';
  const restore = verb === 'restore';
  const changes = [];
  let files;
  let state;
  try {
    files = contextFiles(home);
    requireSafe(!files.inspect(LOCK));
    state = loadState(files);
    if (restore) requireSafe(state.raw);
  } catch {
    gaps.push('Unsafe home, busy writer or unavailable recovery state');
    return held;
  }
  function check(path, operation) {
    try {
      return operation();
    } catch {
      gaps.push(`Cannot safely preview ${path}`);
    }
  }
  const profile = doctor || verb === 'install' ? {
    core: check('core.md', () => profileText(files, 'core')),
    modules: check('modules', () => readModules(files)),
    legacy: check('legacy.md', () => profileText(files, 'legacy')),
    hosts: check('hosts', () => readHosts(files)),
    hostname: undefined,
  } : null;
  seen.hosts = profile?.hosts;
  if (profile?.hosts) profile.hostname = hostname === undefined ? localHostname() : validHostname(hostname);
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

const HELP = `Usage: axstack context install|uninstall|restore|recover [--apply] [--json]
       axstack context doctor [--json]
Install reads ~/.config/axstack/context/core.md and optional legacy.md, modules/*.md
and hosts/*.md (This host from the kernel hostname). Doctor checks sources,
ownership and the local host card without writes. Mutators preview by default.
Recover classifies writer/ state and rolls back to before images when the lock owner is
dead (or removes an ownerless journal-free lock older than 60s), holding on any mismatch.
--apply updates Claude, Codex, OpenCode and Antigravity instructions and
backups under ~/.local/state/axstack/context. It creates missing directories
and uses an exclusive writer/ lock there. Alternate links must
point directly to their primary. Uninstall strips owned context only.
Restore recovers the last pre-apply files and modes if outputs still match.
--json prints action, destinations, targets, bytes, doctor status and gaps.
Doctor hostCard states, where missing and unreadable are gaps:
absent without hosts/, because cards are optional.
present for a valid local card, because routing can read it.
missing without a valid card for this hostname, because routing cannot place it.
unreadable when home, hosts/ or the card is unsafe, because unchecked is not missing.
A card that changes during doctor holds, because differing reads describe no state.
No services or approvals. For uncached Bun runs set BUN_RUNTIME_TRANSPILER_CACHE_PATH=0.
Exit 0 for success, 2 for held, 1 for invalid arguments.`;

export function contextCli(argv) {
  const [verb, ...args] = argv;
  const valid = ['install', 'doctor', 'uninstall', 'restore', 'recover'].includes(verb);
  if ((verb === '--help' && !args.length) || (valid && args.length === 1 && args[0] === '--help')) {
    console.log(HELP);
    return 0;
  }
  if (!valid || new Set(args).size !== args.length ||
    args.some(arg => arg !== '--json' && (arg !== '--apply' || verb === 'doctor'))) {
    throw new Error(HELP);
  }
  const plan = verb === 'recover'
    ? recoverContext(Bun.env.HOME, { apply: args.includes('--apply') })
    : runContext(Bun.env.HOME, verb, args.includes('--apply'));
  if (args.includes('--json')) console.log(JSON.stringify(plan));
  else {
    console.log(`Context ${verb}: ${plan.action}`);
    if (plan.state) console.log(`state: ${plan.state}`);
    for (const item of plan.destinations ?? []) {
      console.log(`${item.path}: ${item.status ?? `${item.bytes} bytes`} (${item.targets.join(', ')})`);
    }
    for (const path of plan.paths ?? []) console.log(path);
    for (const gap of plan.gaps) console.log(gap);
  }
  return plan.gaps.length ? 2 : 0;
}
