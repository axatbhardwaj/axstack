import { ContactRefused, contactDecision, holdWarnings, hostDecision, PURPOSES, readHolds, sshArgs } from '../fleet/holds.mjs';
import { validHostName } from './lib/observations.mjs';
import { runSync } from './lib/process.mjs';
import { parseSaved } from './lib/saved-input.mjs';
import { workflowOptions } from './lib/workflow-options.mjs';

const purpose = PURPOSES.statusSweepRead;
const options = ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'UpdateHostKeys=no', 'ConnectTimeout=5',
  'ServerAliveInterval=2', 'ServerAliveCountMax=2', 'ClearAllForwardings=yes', 'ForwardAgent=no',
  'ForwardX11=no', 'PermitLocalCommand=no', 'RemoteCommand=none', 'SendEnv=-*'];

export function holdStatus(snapshot, host) {
  if (snapshot.state === 'unknown') {
    return { state: 'unknown', reason: holdWarnings(snapshot).at(-1), source: 'context sync' };
  }
  const { hold } = hostDecision(snapshot, host);
  return hold ? { state: 'held', ...hold } : { state: 'open' };
}

// Accept only the hold fields the report needs. A legacy observation has no hold evidence.
export function reportedHold(value) {
  if (value?.state === 'open') return { state: 'open' };
  const safeText = text => typeof text === 'string' && text.trim() && text.length <= 2048 && !/\p{Cc}/u.test(text);
  if (!safeText(value?.reason) || !safeText(value?.source)) return null;
  const { state, kind, reason, source } = value;
  if (state === 'unknown') return { state, reason, source };
  return state === 'held' && ['light', 'full'].includes(kind) ? { state, kind, reason, source } : null;
}

const safePath = path => typeof path === 'string' && /^\/[A-Za-z0-9._/@+-]+$/.test(path) && !path.split('/').includes('..');
function observeCommand(flags) {
  const { 'node-path': node, 'monitor-dir': monitor, 'base-dir': base } = flags;
  const optional = ['manifest-file', 'registry-token-file'].filter(key => Object.hasOwn(flags, key));
  if (![node, monitor, base, ...optional.map(key => flags[key])].every(safePath) || !node.endsWith('/node')) {
    throw new Error('sweep read requires safe absolute Node, monitor and T3 paths');
  }
  const args = ['--base-dir', base, ...optional.flatMap(key => [`--${key}`, flags[key]])];
  const command = [node, `${monitor}/observe.mjs`, ...args].map(word => `'${word}'`).join(' ');
  return `cd / && unset NODE_OPTIONS NODE_PATH NODE_COMPILE_CACHE NODE_V8_COVERAGE && exec ${command}`;
}

function sweepRead(flags) {
  const { host, target } = flags;
  if (!validHostName(host) || !target) throw new Error('sweep read requires a host label and an SSH target');
  const command = observeCommand(flags);
  const snapshot = readHolds();
  const hold = holdStatus(snapshot, host);
  const unavailable = (evidence, status = hold) => {
    console.log(JSON.stringify({ host, reachable: false, evidence, ...(status.state !== 'open' && { hold: status }) }));
    process.exitCode = 2;
  };
  const label = contactDecision(snapshot, purpose, host);
  const contact = contactDecision(snapshot, purpose, target);
  if (!label.allowed || !contact.allowed) return unavailable(!label.allowed ? label.reason : contact.reason);
  if (label.address !== contact.address) return unavailable('label and SSH target must name the same confirmed host');

  let row;
  try {
    const args = sshArgs(target, purpose, { flags: ['-n', '-T'], options, command: [command], expectedAddress: label.address });
    const result = runSync(['ssh', ...args], { cwd: '/', timeout: 45_000 });
    if (result.exitCode === 0) row = parseSaved(result.stdout);
  } catch (error) {
    if (error instanceof ContactRefused) return unavailable(error.message, holdStatus(readHolds(), host));
  }
  if (row?.reachable !== true) return unavailable('status sweep read failed');

  // A read already in flight may finish while this host's next context sync lands.
  const latest = readHolds();
  const current = holdStatus(latest, host);
  const stillAllowed = contactDecision(latest, purpose, target);
  if (!stillAllowed.allowed) return unavailable(stillAllowed.reason, current);
  if (stillAllowed.address !== label.address) return unavailable('host address changed', current);
  const observed = reportedHold(row.hold) ?? { state: 'unknown',
    reason: 'hold state unknown: worker did not report its own hold state', source: 'status sweep observation' };
  const status = observed.state !== 'open' ? observed : current.state !== 'open' ? current : hold;
  console.log(JSON.stringify({ ...row, host, hold: status }));

}

if (import.meta.main) await workflowOptions(
  ['host', 'target', 'node-path', 'monitor-dir', 'base-dir', 'manifest-file', 'registry-token-file'],
  `Usage: node sweep-read.mjs --host LABEL --target SSH_TARGET --node-path PATH --monitor-dir PATH --base-dir PATH
       [--manifest-file PATH] [--registry-token-file PATH]
Runs at most one fixed observe.mjs read. Prints one host row. Exit 0 read, 1 invalid input, 2 unavailable.`,
  sweepRead,
);
