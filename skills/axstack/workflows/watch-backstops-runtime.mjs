import { execFile } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import rpcReader from '../scripts/t3-workflow-read.js' with { type: 'text' };
import { bindingMatches } from './binding.mjs';
import { json, run } from './dependabot-runtime.mjs';
import {
  childInput, fileName, foldKeys, IDENTITY, NAME, ownerReceipt, ownerState,
  serverTexts, validId, VERSION,
} from './watch-backstops.mjs';

const hosts = ['io', 'iobook', 'iobox', 'iosatellite', 'axat-vps'];
const paths = ['bun', 't3', 'registryTokenFile', 'ownersDirectory', 'skillsDirectory', 'stateDir'];
const safePath = (path) => typeof path === 'string' && /^\/(?:[A-Za-z0-9._:-]+\/)*[A-Za-z0-9._:-]+$/.test(path) &&
  !path.split('/').some((segment) => segment === '.' || segment === '..');

async function privateFile(path) {
  if (!safePath(path)) throw new Error();
  const info = await lstat(path);
  if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) ||
      info.size > 32_768 || await realpath(path) !== path) throw new Error();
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
    if (!paths.every((key) => safePath(config?.[key]))) throw new Error();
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

async function readProjection(base, config, threadId) {
  const before = await runtime(base);
  if (typeof before?.origin !== 'string' || !Number.isInteger(before.pid) ||
      typeof before.startedAt !== 'string') return null;
  const projection = json(await run(config.bun, ['--no-env-file', '-e', projectionScript,
    before.origin, config.registryTokenFile, threadId], { cwd: '/' }));
  const after = await runtime(base);
  return after?.origin === before.origin && after.pid === before.pid &&
    after.startedAt === before.startedAt && projection?.thread?.id === threadId ? projection : null;
}

export async function observeOwner(base, config, ownerId, binding, ending) {
  const view = await command(base, config, ['thread', 'show'], [ownerId, '--messages', '1']);
  const projection = await readProjection(base, config, ownerId);
  return { ...ownerState(ownerId, binding, view, projection, ending), messages: projection?.messages };
}

export async function childTexts(base, config, child) {
  const projection = await readProjection(base, config, child);
  return serverTexts(projection?.messages, child);
}

const forgeEnv = ['PATH', 'HOME', 'TMPDIR', 'XDG_CONFIG_HOME', 'GH_CONFIG_DIR',
  'GH_TOKEN', 'GITHUB_TOKEN'];

// Both 0 and 2 can carry valid facts, because a hold or gap is reported with 2.
function helper(config, name, args, input) {
  const env = Object.fromEntries(forgeEnv.filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]));
  return new Promise((resolve) => {
    const child = execFile(config.bun, ['--no-env-file', config.skillsDirectory + '/scripts/' +
      name, ...args, '--json'], { cwd: '/', env, timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
      killSignal: 'SIGKILL' }, (error, stdout) => {
      const code = error ? error.code : 0;
      const report = json(stdout);
      resolve([0, 2].includes(code) && report?.grantsAuthority === false ? { code, report } : null);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

export async function relayFacts(base, config, ownerId, ids, acked) {
  const environment = (await readFile(base + '/userdata/environment-id', 'utf8').catch(() => '')).trim();
  const children = [];
  const gaps = [];
  for (const id of ids) {
    const projection = await readProjection(base, config, id);
    const view = projection && await command(base, config, ['thread', 'show'], [id, '--messages', '1']);
    const child = validId(environment) && childInput(ownerId, id, projection, view, config.host, environment);
    if (!child) {
      gaps.push(`child ${id}: native lineage, run, workspace or projection unknown`);
      continue;
    }
    children.push(child);
    acked = foldKeys(acked, id, serverTexts(projection.messages, id));
  }
  if (!children.length) return { gaps, acked };
  const input = JSON.stringify({ ownerId, stateDir: config.stateDir, children,
    now: new Date(Date.now()).toISOString(), acked: { screens: acked.screens } });
  const out = (await helper(config, 'relay-facts.js', ['observe', '--input', '-'], input))?.report;
  if (out?.tool !== 'relay-facts' || !Array.isArray(out.gaps)) {
    return { gaps: [...gaps, 'relay facts are unknown'], acked };
  }
  gaps.push(...out.gaps);
  const { screens, bounced, cards, evidence } = out.payload;
  const card = !gaps.length && children.every(({ state }) => state) &&
    out.next.cards !== acked.cards && cards.length ? out.next.cards : null;
  const runs = Object.fromEntries(children.map(({ threadId, runId }) => [threadId, runId]));
  return { gaps, acked, card, payload: { screens, cards: card ? cards : [],
    evidence: card ? evidence : [], bounced: bounced.flatMap((bounce) => {
      const observedRun = runs[bounce.child];
      return acked.bounced[bounce.child] === `${observedRun} ${bounce.hold}` ? [] :
        [{ ...bounce, run: observedRun }];
    }) } };
}

export async function prFilter(config, prs) {
  const checked = await helper(config, 'pr-digest.js', ['wake', '--repo', prs.repo,
    '--prs', prs.numbers.join(','), '--watermark', prs.watermark], '');
  return checked?.code === 0 && checked.report.decision === 'skip' ? 'skip' : 'wake';
}

export async function priorState(base, config, runId) {
  const { run: observed } = await command(base, config, ['workflow', 'show'], [runId]) ?? {};
  if (observed?.runId !== runId || observed.workflow !== NAME || ![1, VERSION].includes(observed.version)) return null;
  return observed.status;
}
