// Remote Scouts share one board over SSH. Each call is a short process, never a daemon.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { ContactRefused, contactDecision, kernelHostName, PURPOSES, readHolds, sshArgs } from '../fleet/holds.mjs';
import { gitArgv } from '../review/git-argv.mjs';
import { failure, parseBoardArgs, readPayload, runBoard } from './board.mjs';
import { isFullGitSha } from './citations.mjs';
import { privateBoard, privatePath } from './storage.mjs';

const help = `Usage: node runtime/swarm/relay.mjs COMMAND [options]
  serve --board BOARD read [BOARD] [--since SEQ] [--kind KIND] [--for SCOUT]
  serve --board BOARD post [BOARD] [--stdin]
  serve --board BOARD --from-ssh-original-command
  send --host HOST --board BOARD --remote-relay RELAY [--remote-node NODE] read [flags]
  send --host HOST --board BOARD --remote-relay RELAY [--remote-node NODE] post (--stdin | --json PAYLOAD)
  send --host HOST --forced-command [--board BOARD] (read [flags] | post (--stdin | --json PAYLOAD))
  digest --repo DIR [--host HOST [--remote-relay RELAY] [--remote-node NODE]]
  verify-digest --before FILE --after FILE [--expected-head SHA] [--require-clean | --allow-dirty]
Serve reaches only the named existing board, which must pin a revision, and takes
each payload on stdin with a requestId. Send adds a requestId and retries lost
connections safely. Remote digest uses the relay at this script's path by default.
Use --forced-command when the server's authorized key runs serve with
--from-ssh-original-command. Digest checks need a clean checkout by default.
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

const relayPurpose = PURPOSES.sharedBoardRelay;
const maxSshOutput = 64 * 1024 * 1024;
function refused(reason) {
  return new ContactRefused(`${reason}. Save your findings locally and finish or stop cleanly.`);
}

function requireReceiver() {
  const contact = contactDecision(readHolds(), relayPurpose, kernelHostName());
  if (!contact.allowed) throw refused(contact.reason);
}

async function serve(args) {
  const { f, rest } = takeFlags(args, ['--board'], ['--from-ssh-original-command']);
  requireReceiver();
  const board = activeBoard(f['--board']);
  const forced = f['--from-ssh-original-command'];
  if (forced && rest.length) throw Error('unexpected arguments');
  const [command, ...flags] = forced ? originalCommand() : rest;
  if (!['read', 'post'].includes(command)) throw Error('only read and post are allowed');
  // Compare text only, because a file lookup would tell the caller which paths exist here.
  if (flags.length && !flags[0].startsWith('--') && flags.shift() !== board) {
    throw Error('only the active board is allowed');
  }
  if (command === 'read') {
    return runBoard(parseBoardArgs(['read', board, ...flags]), null, { requirePinned: true });
  }
  if (flags.length && flags.join(' ') !== '--stdin') throw Error('post accepts only --stdin');
  const msg = readPayload({ '--stdin': true });
  if (!msg?.requestId) throw Error('relay posts require a requestId');
  return runBoard({ command, file: board }, msg, { requirePinned: true });
}

const sorted = (_, value) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;

export function deterministicRequestId({ from, kind, rev, payload }) {
  return sha256(JSON.stringify([from, kind, rev, payload], sorted));
}

const quoted = words => words.map(word => `'${word.replaceAll("'", "'\\''")}'`).join(' ');

function ssh({ host, sshBin = 'ssh', connectTimeout = 10 }, command, input = '') {
  if (typeof host !== 'string' || !/^(?:[A-Za-z0-9_][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(host)) {
    throw Error('invalid SSH host');
  }
  if (!Number.isSafeInteger(connectTimeout) || connectTimeout < 1 || connectTimeout > 300) {
    throw Error('invalid connect timeout');
  }
  // The board lock can take 30 seconds. Allow for it, but never wait forever on a dead connection.
  let args;
  try {
    args = sshArgs(host, relayPurpose, { flags: ['-T'], command: [command],
      options: ['BatchMode=yes', `ConnectTimeout=${connectTimeout}`,
        'ClearAllForwardings=yes', 'ForwardAgent=no', 'ForwardX11=no'] });
  } catch (error) {
    if (error instanceof ContactRefused) throw refused(error.message);
    throw error;
  }
  const result = spawnSync(sshBin, args, { input, maxBuffer: maxSshOutput, timeout: (connectTimeout + 60) * 1000 });
  if (result.status === 255 || result.error?.code === 'ETIMEDOUT') {
    throw Object.assign(Error('SSH connection failed'), { retryable: true });
  }
  // A relay may reject a call before it reads stdin. Its response still counts.
  if (result.error && result.error.code !== 'EPIPE') throw result.error;
  return result;
}

function relayCommand({ board, remoteRelay, remoteNode, forcedCommand }, [command, ...flags]) {
  if (!forcedCommand) {
    const node = remoteNode === undefined ? 'node' : assertSafePath(remoteNode);
    return quoted([node, assertSafePath(remoteRelay), 'serve', '--board', assertSafePath(board), command, ...flags]);
  }
  if (remoteRelay !== undefined || remoteNode !== undefined) {
    throw Error('a forced command does not accept a remote relay or node');
  }
  // The server splits these words itself, so quotes would reach it as text.
  const words = [command, ...(board === undefined ? [] : [assertSafePath(board)]), ...flags];
  if (!words.every(word => /^[A-Za-z0-9._@%+=:,/-]+$/.test(word))) throw Error('unsafe SSH command');
  return words.join(' ');
}

function callRelay({ board, remoteRelay, remoteNode, forcedCommand, ...connection }, args, input) {
  return relayResponse(ssh(connection, relayCommand({ board, remoteRelay, remoteNode, forcedCommand }, args), input));
}

function relayResponse({ status, stdout }) {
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
  parseBoardArgs(['read', 'board', ...flags]);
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
  const { f, rest: [command, ...flags] } = takeFlags(args,
    ['--host', '--board', '--remote-relay', '--remote-node'], ['--forced-command']);
  if (!['read', 'post'].includes(command)) throw Error('only read and post are allowed');
  const remote = { host: f['--host'], board: f['--board'], remoteRelay: f['--remote-relay'],
    remoteNode: f['--remote-node'], forcedCommand: f['--forced-command'] };
  const { f: options } = parseBoardArgs([command, 'board', ...flags]);
  if (command === 'post') return remotePost({ ...remote, message: readPayload(options) });
  return remoteRead({ ...remote, since: options['--since'], kind: options['--kind'], forSlice: options['--for'] });
}

const combine = ({ head, headRef, statusSha256, worktreeSha256, refsSha256 }) =>
  sha256([head, headRef ?? 'DETACHED', statusSha256, worktreeSha256, refsSha256].join('\n'));

// Both scripts avoid single quotes and doubled backslashes, so that POSIX login shells and fish pass them on intact.
// Print each untracked file with its size, and each link as its target name without following it.
const untrackedScript = `set -e
for p do
  if [ -L "./$p" ]; then
    printf "link\\0%s\\0" "$p"
    readlink "./$p"
    printf "\\0"
  else
    [ -f "./$p" ] || exit 1
    printf "file\\0%s\\0%d\\0" "$p" "$(($(wc -c <"./$p")))"
    cat <"./$p"
  fi
done`;

// Take the directory, a one-time section mark and the script above as arguments, never as source text.
const checkoutScript = `set -e
LC_ALL=C
export LC_ALL
for name in $(env | sed -n "s/^\\(GIT_[A-Za-z0-9_]*\\)=.*/\\1/p"); do unset "$name"; done
GIT_NO_LAZY_FETCH=1
GIT_NO_REPLACE_OBJECTS=1
export GIT_NO_LAZY_FETCH GIT_NO_REPLACE_OBJECTS
repo=$1
mark=$2
g() { ${gitArgv().join(' ')} -C "$repo" "$@"; }
end() { printf "%s" "$mark"; }
changes() {
  g diff "$@" HEAD --binary --full-index --no-color --no-ext-diff --no-textconv --no-renames --ignore-submodules=none
}
[ -d "$repo" ] || exit 1
[ ! -L "$repo" ] || exit 1
[ "$(cd -P -- "$repo" && pwd -P)" = "$repo" ] || exit 1
[ "$(g rev-parse --show-toplevel)" = "$repo" ] || exit 1
cd -P -- "$repo"
g rev-parse --verify HEAD
end
g symbolic-ref -q HEAD || [ $? -eq 1 ]
end
g status --porcelain=v1 -z --untracked-files=all --ignore-submodules=none
end
changes --cached
end
changes
# If the listing fails, pass on a directory name, which the reader rejects.
{ g ls-files -z --others --exclude-standard || printf "/\\0"; } | xargs -0 sh -c "$3" sh
end
g show-ref || [ $? -eq 1 ]
end`;

// One process reads the whole state, so that local and remote digests always mean the same.
function checkoutDigest(repo, run) {
  const mark = `\n${randomUUID()}\n`;
  const { status, stdout, error } = run(
    ['sh', '-c', checkoutScript, 'sh', assertSafePath(repo), mark, untrackedScript]);
  // Latin-1 keeps every byte, so that the text can be split and turned back into the same bytes.
  const sections = error || status !== 0 ? []
    : stdout.toString('latin1').split(mark).map(section => Buffer.from(section, 'latin1'));
  if (sections.length !== 7 || sections[6].length) throw Error('checkout state unavailable');
  const [headLine, refLine, statusBytes, index, worktree, refs] = sections;
  // Drop only Git's newline, because a branch name may end in Unicode whitespace.
  const [head, headRef] = [headLine, refLine].map(line => decode(line).replace(/\n$/, ''));
  // Hash staged and working content apart, so that bytes cannot move between them unseen.
  const contents = index.length || worktree.length ? `${sha256(index)}\n${sha256(worktree)}` : '';
  const state = { head, headRef: headRef || null,
    dirty: statusBytes.length > 0, statusSha256: sha256(statusBytes), worktreeSha256: sha256(contents),
    refsSha256: sha256(refs) };
  const result = { ...state, digest: combine(state) };
  if (!validDigest(result)) throw Error('checkout state unavailable');
  return result;
}

export function captureCheckoutDigest(repo) {
  return digestAt(repo, Infinity);
}

function digestAt(repo, maxBuffer) {
  return checkoutDigest(repo, ([command, ...args]) =>
    spawnSync(command, args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer }));
}

export async function captureRemoteCheckoutDigest({ repo, remoteRelay = fileURLToPath(import.meta.url), remoteNode, ...connection }) {
  const node = remoteNode === undefined ? 'node' : assertSafePath(remoteNode);
  const command = quoted([node, assertSafePath(remoteRelay), 'digest-read', '--repo', assertSafePath(repo)]);
  const digest = relayResponse(ssh(connection, command));
  if (!validDigest(digest)) throw Error('checkout state unavailable');
  return digest;
}

const validDigest = d => isFullGitSha(d?.head)
  && (d.headRef === null || (typeof d.headRef === 'string' && /^refs\/[^\x00-\x1f\x7f]+$/.test(d.headRef)))
  && [d.statusSha256, d.worktreeSha256, d.refsSha256].every(v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v))
  && d.dirty === (d.statusSha256 !== sha256('')) && (d.dirty || d.worktreeSha256 === sha256(''))
  && d.digest === combine(d);

export function verifyCheckoutDigest(before, after, { expectedHead, requireClean = true } = {}) {
  if (!validDigest(before) || !validDigest(after)) return { ok: false, reason: 'invalid checkout digest', diffs: [] };
  const diffs = ['head', 'headRef', 'statusSha256', 'worktreeSha256', 'refsSha256', 'digest']
    .filter(key => before[key] !== after[key]);
  if (diffs.length) return { ok: false, reason: 'checkout changed: ' + diffs.join(', '), diffs };
  if (expectedHead !== undefined && after.head !== expectedHead) {
    return { ok: false, reason: 'checkout is not at the expected HEAD', diffs };
  }
  if (requireClean && after.dirty) return { ok: false, reason: 'checkout is not clean', diffs };
  return { ok: true, head: after.head, digest: after.digest };
}

function digest(args) {
  const { f, rest } = takeFlags(args, ['--repo', '--host', '--remote-relay', '--remote-node']);
  if (rest.length || (!f['--host'] && (f['--remote-relay'] || f['--remote-node']))) throw Error('unexpected arguments');
  return f['--host'] ? captureRemoteCheckoutDigest({ host: f['--host'], repo: f['--repo'],
    remoteRelay: f['--remote-relay'], remoteNode: f['--remote-node'] }) : captureCheckoutDigest(f['--repo']);
}

function digestRead(args) {
  const { f, rest } = takeFlags(args, ['--repo']);
  if (rest.length) throw Error('unexpected arguments');
  requireReceiver();
  return digestAt(f['--repo'], maxSshOutput);
}

function verifyDigest(args) {
  const { f, rest } = takeFlags(args, ['--before', '--after', '--expected-head'], ['--require-clean', '--allow-dirty']);
  if (rest.length || !f['--before'] || !f['--after']) throw Error('expected --before and --after');
  if (f['--require-clean'] && f['--allow-dirty']) throw Error('use either --require-clean or --allow-dirty');
  const [before, after] = [f['--before'], f['--after']].map(file => JSON.parse(decode(readFileSync(file))));
  return verifyCheckoutDigest(before, after,
    { expectedHead: f['--expected-head'], requireClean: !f['--allow-dirty'] });
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  const commands = { serve, send, digest, 'digest-read': digestRead, 'verify-digest': verifyDigest };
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
