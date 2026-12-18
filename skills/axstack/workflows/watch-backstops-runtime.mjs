import { execFile } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import rpcReader from '../scripts/t3-workflow-read.js' with { type: 'text' };
import { bindingMatches } from './binding.mjs';
import { json, run } from './dependabot-runtime.mjs';
import {
  childInput, fileName, IDENTITY, NAME, ownerReceipt, ownerState, safePath, VERSION, verifiedChild,
} from './watch-backstops.mjs';

const hosts = ['io', 'iobook', 'iobox', 'iosatellite', 'axat-vps'];
const bindingKeys = ['bun', 't3', 'registryTokenFile', 'ownersDirectory', 'skillsDirectory', 'stateDir'];

async function privateFile(path, limit = 32_768) {
  if (!safePath(path)) throw new Error();
  const info = await lstat(path);
  if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) ||
      info.size > limit || await realpath(path) !== path) throw new Error();
  return readFile(path);
}

export async function control(base, ownerId) {
  let config;
  try {
    const record = json(await privateFile(base + '/.axstack-workflows.json'))?.workflows?.[IDENTITY];
    const bytes = await privateFile(record?.binding);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (!bindingMatches(record.bindingDigest, Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join(''))) {
      throw new Error();
    }
    config = json(bytes);
    if (!bindingKeys.every((key) => safePath(config?.[key]))) throw new Error();
  } catch {
    return { hold: 'private binding is missing, invalid, or changed' };
  }
  if (!hosts.includes(config.host) || config.host !== hostname().split('.')[0]) {
    return { hold: 'backstop is unavailable on this local host' };
  }
  const raw = await privateFile(config.ownersDirectory + '/' + await fileName(ownerId) + '.json').catch(() => null);
  const receipt = ownerReceipt(json(raw), ownerId, Date.now());
  return receipt ? { config, receipt } : { hold: 'private owner receipt is missing or invalid' };
}

const projectionScript = rpcReader + `
const [origin, file, threadId] = Bun.argv.slice(1);
console.log(JSON.stringify(await readWorkflowRpc(origin, file, 'orchestration.getThreadProjection', { threadId })));
`;

function command(base, config, words, args) {
  return run(config.t3, [...words, '--base-dir', base, ...args, '--json'], { cwd: '/' }).then(json);
}

function runtime(base) {
  return readFile(base + '/userdata/server-runtime.json', 'utf8').catch(() => null).then(json);
}

// Read one thread projection, keeping it only when the server did not restart during the read.
async function readProjection(base, config, threadId) {
  const before = await runtime(base);
  if (typeof before?.origin !== 'string' || !Number.isInteger(before.pid) || typeof before.startedAt !== 'string') return null;
  const projection = json(await run(config.bun, ['--no-env-file', '-e', projectionScript, before.origin,
    config.registryTokenFile, threadId], { cwd: '/' }));
  const after = await runtime(base);
  return after?.origin === before.origin && after.pid === before.pid && after.startedAt === before.startedAt ? projection : null;
}

export async function observeOwner(base, config, ownerId, binding, ending) {
  const view = await command(base, config, ['thread', 'show'], [ownerId, '--messages', '1']);
  const projection = await readProjection(base, config, ownerId);
  return { ...ownerState(ownerId, binding, view, projection, ending), messages: projection?.messages };
}

// Messages the workflow delivered to a thread: system messages from the server.
export async function deliveredTo(base, config, threadId) {
  const projection = await readProjection(base, config, threadId);
  return Array.isArray(projection?.messages) ? projection.messages.filter((message) => message?.threadId === threadId &&
    message.createdBy === 'system' && message.creationSource === 'server' && typeof message.text === 'string')
    .map(({ text }) => text) : null;
}

const forgeEnvironment = ['PATH', 'HOME', 'TMPDIR', 'XDG_CONFIG_HOME', 'GH_CONFIG_DIR', 'GH_TOKEN', 'GITHUB_TOKEN'];

// Run one packaged helper from the installed skills directory. Exit 0 and 2 both carry a report.
function helper(config, script, args, input, forge = false) {
  const names = forge ? forgeEnvironment : forgeEnvironment.slice(0, 3);
  const env = Object.fromEntries(names.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  return new Promise((resolve) => {
    const child = execFile(config.bun, ['--no-env-file', config.skillsDirectory + '/scripts/' + script, ...args],
      { cwd: '/', env, timeout: 60_000, maxBuffer: 8 * 1024 * 1024, killSignal: 'SIGKILL' }, (error, stdout) => {
        const code = error ? error.code : 0;
        const report = json(stdout);
        resolve([0, 2].includes(code) && report?.grantsAuthority === false ? { code, report } : null);
      });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

// A child's metadata comes from T3 only: its own projection proves the owner is its parent, and thread
// show gives its work state. An unreadable child is a gap, never dropped, so that it wakes the owner.
async function observeChildren(base, config, ownerId, children) {
  const environmentId = (await readFile(base + '/userdata/environment-id', 'utf8').catch(() => '')).trim();
  const observed = { children: [], gaps: [], unknown: 0 };
  for (const child of children) {
    const projection = await readProjection(base, config, child);
    const input = !environmentId ? { gap: 'child link is unknown without the T3 environment id' }
      : !verifiedChild(ownerId, child, projection) ? { gap: 'child lineage is unknown or not the owner' }
        : childInput(projection, await command(base, config, ['thread', 'show'], [child, '--messages', '1']),
          config.host, environmentId);
    if (input.gap) {
      observed.gaps.push(input.gap);
      observed.unknown += 1;
    } else observed.children.push(input);
  }
  return observed;
}

const sha256 = async (text) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
  new TextEncoder().encode(text))), (byte) => byte.toString(16).padStart(2, '0')).join('');

// Every child fact comes from the installed relay-facts.js: the child's Wait v2 record, its handoff
// snapshot, a recheck with current handoff-check rules, the route, the card and the delivery key.
// A helper that fails to answer is a gap, so that the owner is woken instead of told nothing.
export async function relayFacts(base, config, ownerId, children, acked) {
  const observed = await observeChildren(base, config, ownerId, children);
  if (!observed.children.length) return { gaps: observed.gaps, post: false };
  const checked = await helper(config, 'relay-facts.js', ['observe', '--input', '-', '--json'], JSON.stringify({
    ownerId, stateDir: config.stateDir, now: new Date(Date.now()).toISOString(), children: observed.children, acked,
  }), true);
  const out = checked?.report;
  if (out?.tool !== 'relay-facts' || !Array.isArray(out.gaps)) return { gaps: [...observed.gaps, 'relay facts are unknown'], post: false };
  const runs = Object.fromEntries(observed.children.map(({ threadId, runId }) => [threadId, runId]));
  let { payload, next, key } = out;
  // An unknown child may still be working, so that its siblings' cards wait: they stay unacknowledged and
  // the delivery key changes, so that the full card is proposed again once every child is known.
  if (observed.unknown && payload?.cards?.length) {
    payload = { ...payload, cards: [], evidence: [] };
    next = { ...next, cards: acked?.cards ?? null };
    key = await sha256(key + '\ncards wait for unknown children');
  }
  const post = Boolean(payload?.screens?.length || payload?.bounced?.length || payload?.cards?.length);
  return { gaps: [...observed.gaps, ...out.gaps], post, key: post ? key : null, payload, next, runs };
}

// A child may be woken only while its planned bounce is still current: relay-facts, rerun on that child
// against the acknowledged state, proposes the same hold, decision and run with no gap.
export async function bounceCurrent(base, config, ownerId, bounce, runId, acked) {
  const facts = await relayFacts(base, config, ownerId, [bounce.child], acked);
  const now = facts.payload?.bounced?.find((entry) => entry.child === bounce.child);
  return Boolean(now && !facts.gaps.length && facts.runs?.[bounce.child] === runId &&
    now.hold === bounce.hold && now.decision === bounce.decision);
}

// pr-digest wake: skip only when every fact term passes; anything else wakes.
export async function prFilter(config, prs) {
  const checked = await helper(config, 'pr-digest.js', ['wake', '--repo', prs.repo, '--prs', prs.numbers.join(','),
    '--watermark', prs.watermark, '--json'], '', true);
  return checked?.code === 0 && checked.report.decision === 'skip' ? 'skip' : 'wake';
}

export async function priorState(base, config, runId) {
  const { run: observed } = await command(base, config, ['workflow', 'show'], [runId]) ?? {};
  // A v1 predecessor is still this backstop, so that an upgraded owner keeps its timers after v1 ends.
  if (observed?.runId !== runId || observed.workflow !== NAME || ![1, VERSION].includes(observed.version)) return null;
  return observed.status;
}
