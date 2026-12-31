// Remote Scouts share one board over SSH. Each call is a short process, never a daemon.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { gitArgv, runGit } from '../review/git-argv.mjs';
import { failure, parseBoardArgs, readPayload, runBoard } from './board.mjs';
import { isFullGitSha } from './citations.mjs';
import { privateBoard, privatePath } from './storage.mjs';

const help = `Usage: node runtime/swarm/relay.mjs COMMAND [options]
  serve --board BOARD read [BOARD] [--since SEQ] [--kind KIND] [--for SCOUT]
  serve --board BOARD post [BOARD] [--stdin]
  serve --board BOARD --from-ssh-original-command
  send --host HOST --board BOARD --remote-relay RELAY [--remote-node NODE] read [flags]
  send --host HOST --board BOARD --remote-relay RELAY [--remote-node NODE] post (--stdin | --json PAYLOAD)
  digest --repo DIR [--host HOST]
  verify-digest --before FILE --after FILE [--expected-head SHA] [--require-clean]
Serve reaches only the named existing board and takes each payload on stdin with
a requestId. Send adds a requestId and retries lost connections safely.
Exit 0 success, 2 rejected or failed.`;
const sha256 = data => createHash('sha256').update(data).digest('hex');
const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

function assertSafePath(path) {
  if (typeof path !== 'string' || path.length > 4096 || !/^(?:\/[A-Za-z0-9._@%+=:,-]+)+$/.test(path)
      || path.split('/').some(part => part === '.' || part === '..')) throw Error('expected a safe absolute path');
  return path;
}

// Read leading --flag value pairs. A name in switches takes no value.
function takeFlags(args, names, switches = []) {
  const f = {};
  let i = 0;
  for (; args[i]?.startsWith('--'); i++) {
    const k = args[i];
    if (![...names, ...switches].includes(k) || Object.hasOwn(f, k)) throw Error('unknown or duplicate flag');
    if (switches.includes(k)) f[k] = true;
    else if (!args[++i] || args[i].startsWith('--')) throw Error('missing flag value');
    else f[k] = args[i];
  }
  return { f, rest: args.slice(i) };
}

function activeBoard(path) {
  const file = privatePath(assertSafePath(path));
  if (realpathSync(file) !== file || !privateBoard(lstatSync(file))) {
    throw Error('expected a private, owned 0600 board');
  }
  return file;
}

function originalCommand() {
  const command = process.env.SSH_ORIGINAL_COMMAND ?? '';
  // Allow only plain words separated by single spaces, because no shell parses them.
  if (!/^[A-Za-z0-9._@%+=:,/-]+(?: [A-Za-z0-9._@%+=:,/-]+)*$/.test(command)) throw Error('unsafe SSH command');
  return command.split(' ');
}

async function serve(args) {
  const { f, rest } = takeFlags(args, ['--board'], ['--from-ssh-original-command']);
  const board = activeBoard(f['--board']);
  const forced = f['--from-ssh-original-command'];
  if (forced && rest.length) throw Error('unexpected arguments');
  const [command, ...flags] = forced ? originalCommand() : rest;
  if (!['read', 'post'].includes(command)) throw Error('only read and post are allowed');
  if (flags.length && !flags[0].startsWith('--') && activeBoard(flags.shift()) !== board) {
    throw Error('only the active board is allowed');
  }
  if (command === 'read') return runBoard(parseBoardArgs(['read', board, ...flags]));
  if (flags.length && flags.join(' ') !== '--stdin') throw Error('post accepts only --stdin');
  const msg = readPayload({ '--stdin': true });
  if (!msg?.requestId) throw Error('relay posts require a requestId');
  return runBoard({ command, file: board }, msg);
}

const sorted = (_, value) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;

export function deterministicRequestId({ from, kind, rev, payload }) {
  return sha256(JSON.stringify([from, kind, rev, payload], sorted));
}

const quoted = words => words.map(word => `'${word.replaceAll("'", "'\\''")}'`).join(' ');

function ssh({ host, sshBin = 'ssh', connectTimeout = 10 }, words, input = '') {
  if (typeof host !== 'string' || !/^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(host)) {
    throw Error('invalid SSH host');
  }
  if (!Number.isSafeInteger(connectTimeout) || connectTimeout < 1 || connectTimeout > 300) {
    throw Error('invalid connect timeout');
  }
  // The board lock can take 30 seconds. Allow for it, but never wait forever on a dead connection.
  const result = spawnSync(sshBin, ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${connectTimeout}`, '-T', '--',
    host, quoted(words)], { input, maxBuffer: 64 * 1024 * 1024, timeout: (connectTimeout + 60) * 1000 });
  if (result.status === 255 || result.error?.code === 'ETIMEDOUT') {
    throw Object.assign(Error('SSH connection failed'), { retryable: true });
  }
  // A relay may reject a call before it reads stdin. Its response still counts.
  if (result.error && result.error.code !== 'EPIPE') throw result.error;
  return result;
}

function callRelay({ board, remoteRelay, remoteNode, ...connection }, args, input) {
  const node = remoteNode === undefined ? 'node' : assertSafePath(remoteNode);
  const { status, stdout } = ssh(connection,
    [node, assertSafePath(remoteRelay), 'serve', '--board', assertSafePath(board), ...args], input);
  let result;
  try { result = JSON.parse(decode(stdout)); } catch { throw Error('invalid relay response'); }
  if (status !== 0 || !result || result.ok === false) {
    throw Object.assign(Error(result?.reason ?? 'relay failed'), { retryable: result?.retryable === true });
  }
  return result;
}

export async function remoteRead({ since, kind, forSlice, ...remote }) {
  const flags = Object.entries({ '--since': since, '--kind': kind, '--for': forSlice })
    .flatMap(([flag, value]) => (value === undefined ? [] : [flag, String(value)]));
  parseBoardArgs(['read', assertSafePath(remote.board), ...flags]);
  return callRelay(remote, ['read', ...flags]);
}

export async function remotePost({ message, retries = 3, ...remote }) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) throw Error('expected a message object');
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 10) throw Error('invalid retry count');
  const { from, kind, rev } = message;
  const input = JSON.stringify({ ...message,
    requestId: message.requestId ?? deterministicRequestId({ from, kind, rev, payload: message }) });
  if (Buffer.byteLength(input) > 4096) throw Error('message exceeds 4 KiB');
  // Every attempt sends the same requestId, so a lost response cannot add a second record.
  for (let attempt = 0;; attempt++) {
    try {
      return callRelay(remote, ['post', '--stdin'], input);
    } catch (error) {
      if (error.retryable !== true || attempt >= retries) throw error;
      await sleep(Math.min(4000, 250 * 2 ** attempt));
    }
  }
}

async function send(args) {
  const { f, rest: [command, ...flags] } = takeFlags(args, ['--host', '--board', '--remote-relay', '--remote-node']);
  if (!['read', 'post'].includes(command)) throw Error('only read and post are allowed');
  const remote = { host: f['--host'], board: f['--board'], remoteRelay: f['--remote-relay'],
    remoteNode: f['--remote-node'] };
  const { f: options } = parseBoardArgs([command, assertSafePath(remote.board), ...flags]);
  if (command === 'post') return remotePost({ ...remote, message: readPayload(options) });
  return remoteRead({ ...remote, since: options['--since'], kind: options['--kind'], forSlice: options['--for'] });
}

const combine = ({ head, statusSha256, refsSha256 }) => sha256([head, statusSha256, refsSha256].join('\n'));

function checkoutDigest(git) {
  const read = (args, allowed = [0]) => {
    const { status, stdout } = git(args);
    if (!allowed.includes(status)) throw Error('checkout state unavailable');
    return stdout;
  };
  const head = decode(read(['rev-parse', '--verify', 'HEAD'])).trimEnd();
  if (!isFullGitSha(head)) throw Error('checkout state unavailable');
  const status = read(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  // Git exits 1 without output when a detached checkout has no refs.
  const refs = read(['show-ref'], [0, 1]);
  const state = { head, dirty: status.length > 0, statusSha256: sha256(status), refsSha256: sha256(refs) };
  return { ...state, digest: combine(state) };
}

export function captureCheckoutDigest(repo) {
  if (realpathSync(assertSafePath(repo)) !== repo) throw Error('expected a canonical repository directory');
  return checkoutDigest(args => runGit(repo, ...args));
}

export async function captureRemoteCheckoutDigest({ repo, ...connection }) {
  assertSafePath(repo);
  return checkoutDigest(args => ssh(connection,
    ['env', 'GIT_NO_LAZY_FETCH=1', 'GIT_NO_REPLACE_OBJECTS=1', ...gitArgv('-C', repo, ...args)]));
}

const validDigest = d => isFullGitSha(d?.head) && [d.statusSha256, d.refsSha256].every(v => /^[0-9a-f]{64}$/.test(v))
  && d.dirty === (d.statusSha256 !== sha256('')) && d.digest === combine(d);

export function verifyCheckoutDigest(before, after, { expectedHead, requireClean = false } = {}) {
  if (!validDigest(before) || !validDigest(after)) return { ok: false, reason: 'invalid checkout digest', diffs: [] };
  const diffs = ['head', 'statusSha256', 'refsSha256', 'digest'].filter(key => before[key] !== after[key]);
  if (diffs.length) return { ok: false, reason: 'checkout changed: ' + diffs.join(', '), diffs };
  if (expectedHead !== undefined && after.head !== expectedHead) {
    return { ok: false, reason: 'checkout is not at the expected HEAD', diffs };
  }
  if (requireClean && after.dirty) return { ok: false, reason: 'checkout is not clean', diffs };
  return { ok: true, head: after.head, digest: after.digest };
}

function digest(args) {
  const { f, rest } = takeFlags(args, ['--repo', '--host']);
  if (rest.length) throw Error('unexpected arguments');
  return f['--host'] ? captureRemoteCheckoutDigest({ host: f['--host'], repo: f['--repo'] })
    : captureCheckoutDigest(f['--repo']);
}

function verifyDigest(args) {
  const { f, rest } = takeFlags(args, ['--before', '--after', '--expected-head'], ['--require-clean']);
  if (rest.length || !f['--before'] || !f['--after']) throw Error('expected --before and --after');
  const [before, after] = [f['--before'], f['--after']].map(file => JSON.parse(decode(readFileSync(file))));
  return verifyCheckoutDigest(before, after,
    { expectedHead: f['--expected-head'], requireClean: f['--require-clean'] });
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  const commands = { serve, send, digest, 'verify-digest': verifyDigest };
  if (command === '--help' && !args.length) console.log(help);
  else {
    let result;
    try {
      if (!Object.hasOwn(commands, command)) throw Error('unknown command');
      result = await commands[command](args);
    } catch (error) {
      result = failure(error);
    }
    console.log(JSON.stringify(result));
    if (result.ok === false) process.exitCode = 2;
  }
}
