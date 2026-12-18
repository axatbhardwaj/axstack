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
// show gives its work state. Unverified children are gaps, so that they wake the owner.
async function observeChildren(base, config, ownerId, children) {
  const environmentId = (await readFile(base + '/userdata/environment-id', 'utf8').catch(() => '')).trim();
  const observed = { children: [], gaps: [] };
  for (const child of children) {
    const projection = await readProjection(base, config, child);
    if (!verifiedChild(ownerId, child, projection) || !environmentId) {
      observed.gaps.push('child lineage is unknown or not the owner');
      continue;
    }
    const view = await command(base, config, ['thread', 'show'], [child, '--messages', '1']);
    observed.children.push(childInput(projection, view, config.host, environmentId));
  }
  return observed;
}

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
  return { gaps: [...observed.gaps, ...out.gaps], post: out.post === true, key: out.key, payload: out.payload, next: out.next };
}

// A child may be woken only while its own projection still names the owner as parent.
export async function childEligible(base, config, ownerId, child) {
  return verifiedChild(ownerId, child, await readProjection(base, config, child));
}

// pr-digest wake: skip only when every fact term passes; anything else wakes.
export async function prFilter(config, prs) {
  const checked = await helper(config, 'pr-digest.js', ['wake', '--repo', prs.repo, '--prs', prs.numbers.join(','),
    '--watermark', prs.watermark, '--json'], '', true);
  return checked?.code === 0 && checked.report.decision === 'skip' ? 'skip' : 'wake';
}

export async function priorState(base, config, runId) {
  const { run: observed } = await command(base, config, ['workflow', 'show'], [runId]) ?? {};
  if (observed?.runId !== runId || observed.workflow !== NAME || observed.version !== VERSION) return null;
  return observed.status;
}
