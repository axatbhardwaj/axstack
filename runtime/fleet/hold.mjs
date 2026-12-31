import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PROFILE, STATE, contextFiles } from '../context/src/context-files.js';
import { frontMatter } from '../context/src/context-modules.js';
import { parseContextProfile } from '../context/src/context-profile.js';
import {
  confirmContextRepository, fetchContextProfile, resolveContextRevision,
} from '../context/src/context-remote.js';
import { revisionSha } from '../context/src/context-source-state.js';
import { defaultRun } from '../context/src/repo-binding.js';
import {
  contactDecision, holdWarnings, kernelHostName, PURPOSES, readBounded, readHolds, sshArgs,
} from './holds.mjs';

const RECORD = 'modules/yonkos/host-holds.md';
const MANIFESTS = ['.config/axstack/fleet.json', '.config/haoshoku/fleet.json'];
const DAY = 86_400_000;
const PENDING_FOR = 600_000;
const ROLES = ['device', 'fleet', 'human'];
const KINDS = ['full', 'light'];
const UNCONFIRMED_FULL = 'unconfirmed: not contacted because of full hold';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const nowIso = (time) => new Date(time).toISOString();
const options = Object.fromEntries([
  'kind', 'role', 'owner', 'reason', 'clear-when', 'review-at', 'actor-role', 'device',
].map((name) => [name, { type: 'string' }]));
const HELP = `Usage: node hold.mjs list [--json]
       node hold.mjs set HOST --kind full|light --role ROLE --owner OWNER
           --reason TEXT --clear-when TEXT [--review-at UTC] [--device HOST]
       node hold.mjs clear HOST --kind full|light --role ROLE
           [--actor-role ROLE] [--device HOST]

Only writers allowed by the private context may run set or clear.
Pass an authorized request to an allowed writer and keep its original owner.
Anyone can list. Repository access controls writes. Roles record authority.
Roles are device, fleet and human. Clear defaults to the named hold's role.
A device owner supplies --device for the one device they manage.
Review defaults to 24 hours from set. All commands support --json.`;
const REMOTE_NODE = '"$HOME/.local/share/agent-ops/node"';
const REMOTE_RUNTIME = '"$HOME/.local/share/agent-ops/current';
const SYNC = {
  local: '../context/sync.mjs', args: ['--apply'], timeout: 120_000,
  remote: `${REMOTE_NODE} ${REMOTE_RUNTIME}/context/sync.mjs" --apply`,
  purpose: PURPOSES.controlContextSync,
};
const READ = {
  local: './load.mjs', args: ['--holds', '--json'], timeout: 8_000,
  remote: `${REMOTE_NODE} ${REMOTE_RUNTIME}/fleet/load.mjs" --holds --json`,
  purpose: PURPOSES.holdReadback,
};
const SSH_OPTIONS = ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'UpdateHostKeys=no',
  'ConnectTimeout=3', 'ServerAliveInterval=2', 'ServerAliveCountMax=2', 'ForwardAgent=no',
  'ForwardX11=no', 'ClearAllForwardings=yes', 'PermitLocalCommand=no', 'RequestTTY=no'];

function insist(condition, message) {
  if (!condition) throw new Error(message);
}

function parseRequest(args) {
  const { positionals, values, tokens } = parseArgs({ args, allowPositionals: true, tokens: true,
    options: { ...options, json: { type: 'boolean' } } });
  const [action, host] = positionals;
  const names = tokens.filter(({ kind }) => kind === 'option').map(({ name }) => name);
  insist(names.length === new Set(names).size, 'Supply each option once.');
  if (action === 'list') {
    insist(positionals.length === 1 && names.every((name) => name === 'json'), 'Usage: hold.mjs list [--json]');
    return { action, json: values.json };
  }
  insist(['set', 'clear'].includes(action) && positionals.length === 2, 'Use set, clear or list. See --help.');
  const { kind, role, owner, reason, device, 'actor-role': actorRole = role,
    'clear-when': clearWhen, 'review-at': reviewAt, json } = values;
  insist(KINDS.includes(kind) && ROLES.includes(role) && ROLES.includes(actorRole), 'A valid hold kind and owner role are required.');
  const setFields = ['owner', 'reason', 'clear-when', 'review-at'];
  if (action === 'set') {
    insist(!names.includes('actor-role'), 'Set records the original owner role.');
    insist([owner, reason, clearWhen].every((value) => value?.trim()), 'Set requires an owner, a reason and a clearing condition.');
  } else {
    insist(!setFields.some((name) => names.includes(name)), 'Clear takes the host, kind and owner role of the existing hold.');
    insist(ROLES.indexOf(actorRole) >= ROLES.indexOf(role), 'The acting owner role cannot clear this hold.');
  }
  insist(actorRole === 'device' ? device : device === undefined, 'Only a device owner specifies their own device with --device.');
  return { action, host, kind, role, owner, reason, clearWhen, reviewAt, actorRole, device, json };
}

function readFleet(home) {
  const files = contextFiles(home);
  const path = MANIFESTS.find((name) => files.inspect(name));
  insist(path, 'The default fleet manifest is missing.');
  const absolute = join(home, path);
  const stat = lstatSync(absolute, { bigint: true });
  const identity = (value) => [value.dev, value.ino, value.ctimeNs].join(':');
  insist(stat.isFile() && stat.nlink === 1n && (stat.mode & 0o7022n) === 0n &&
    stat.uid === BigInt(process.geteuid()), 'The default fleet manifest is unsafe.');
  const fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let text;
  try {
    insist(identity(fstatSync(fd, { bigint: true })) === identity(stat), 'The fleet manifest changed during read.');
    text = utf8.decode(readBounded(fd));
    files.inspect(path);
    insist(identity(lstatSync(absolute, { bigint: true })) === identity(stat), 'The fleet manifest changed during read.');
  } finally { closeSync(fd); }
  const { hosts, tailnet } = JSON.parse(text);
  // The staged hold reader below validates these names and the whole manifest.
  insist(Array.isArray(hosts) && hosts.every((entry) => typeof entry?.hostname === 'string'), 'The default fleet manifest is invalid.');
  return { path, text, hosts: hosts.map(({ hostname, role }) => ({ host: hostname.toLowerCase(), role })),
    tailnet: typeof tailnet === 'string' ? tailnet.toLowerCase() : null };
}

// Read the exact bytes with the installed hold reader in an isolated profile.
// This neither edits the live profile nor lets its previous digest vouch for new bytes.
function stagedDecision(text, digest, snapshot, fleet, localHost, now = Date.now()) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'axstack-hold-validate-'));
  try {
    const put = (path, value) => {
      const target = join(home, path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, value, { mode: 0o600 });
    };
    put(fleet.path, fleet.text);
    put(`${PROFILE}/${RECORD}`, text);
    put(`${STATE}/source.json`, JSON.stringify({ version: 1, repo: snapshot.record,
      commit: snapshot.revision, previousCommit: null,
      files: { 'core.md': sha256(snapshot.sources.get('core.md')), [RECORD]: digest } }));
    put(`${STATE}/last-sync.json`, JSON.stringify({ version: 1, commit: snapshot.revision, syncedAt: nowIso(now) }));
    return readHolds({ home, localHost, now });
  } finally { rmSync(home, { recursive: true, force: true }); }
}

const truncated = (warnings) => warnings.some((warning) => /^\.\.\. and \d+ more hold warnings$/.test(warning));

function entryWarnings(text, digest, snapshot, fleet, localHost, decision, warnings) {
  if (!truncated(warnings)) return warnings;
  // The reader has already resolved each entry to one clear name. Recognize
  // retired names and use a time before any review could be past, so the
  // warning limit cannot hide invalid entries behind informational warnings.
  const hosts = decision.hosts.map(({ host }) => ({ hostname: host }));
  const manifest = JSON.stringify({ hosts, ...(fleet.tailnet && { tailnet: fleet.tailnet }) });
  const earlier = Date.parse('0000-01-01T00:00:00Z');
  const strict = stagedDecision(text, digest, snapshot, { ...fleet, text: manifest }, localHost, earlier);
  insist(strict.state === 'valid', 'Hold entry warnings could not be verified.');
  return holdWarnings(strict);
}

function inspectRecord(text, snapshot, fleet, localHost, label, writing = true) {
  insist(typeof text === 'string', `The ${label} hold record is missing.`);
  const digest = sha256(text);
  const decision = stagedDecision(text, digest, snapshot, fleet, localHost);
  const warnings = holdWarnings(decision);
  insist(decision.state === 'valid', `The ${label} hold record was refused by the hold reader. Hold state unknown.`);
  insist(!warnings.some((warning) => warning.startsWith('the default fleet manifest')), 'The default fleet manifest is invalid.');
  const entries = entryWarnings(text, digest, snapshot, fleet, localHost, decision, warnings);
  const corrupt = new Set(entries.flatMap((warning) => /^([a-z0-9-]+) counts as fully held because /.exec(warning)?.slice(1) ?? []));
  const incomplete = truncated(entries);
  if (writing && (corrupt.size || incomplete)) {
    const example = entries.find((warning) => warning.includes('counts as fully held because'));
    throw new Error(`The ${label} hold record has invalid or unverified entries${example ? `: ${example}` : ''}.`);
  }
  const { body } = frontMatter(text, ['when', 'inline']);
  // Show the reader's full-hold fallback for a damaged host. Raw invalid
  // entries cannot supply display values, including their review date.
  const holds = incomplete ? [] : JSON.parse(body).holds.filter((entry) => !corrupt.has(entryHost(entry, fleet)));
  holds.push(...decision.hosts.filter(({ host }) => incomplete || corrupt.has(host)));
  return { text, holds, digest, decision, warnings };
}

const manifestHost = (name, fleet) => {
  const lower = typeof name === 'string' && /^[a-z0-9.-]+$/i.test(name) ? name.toLowerCase() : null;
  return fleet.hosts.find(({ host }) => lower === host || (fleet.tailnet && lower === `${host}.${fleet.tailnet}`))?.host;
};
const entryHost = ({ host }, fleet) => manifestHost(host, fleet) ?? host.toLowerCase();

function changedRecord(current, request, fleet) {
  const { action, kind, role, actorRole, device } = request;
  const host = manifestHost(request.host, fleet) ?? (action === 'clear' ? request.host.toLowerCase() : null);
  insist(host, 'The requested host is outside the default fleet manifest.');
  if (actorRole === 'device') {
    insist(manifestHost(device, fleet) === host, 'A device owner may manage only their own device.');
  }
  const index = current.holds.findIndex((entry) => entryHost(entry, fleet) === host && entry.kind === kind && entry.role === role);
  const holds = current.holds.slice();
  if (action === 'set') {
    insist(index < 0, 'This host, kind and owner role already exists.');
    const now = Date.now();
    holds.push({ host, kind, reason: request.reason, clearWhen: request.clearWhen,
      setBy: request.owner, role, setAt: nowIso(now), reviewAt: request.reviewAt ?? nowIso(now + DAY) });
  } else {
    insist(index >= 0, 'No hold matches the named host, kind and owner role.');
    holds.splice(index, 1);
  }
  const header = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(current.text)[0];
  return `${header}${JSON.stringify({ version: 1, holds })}\n`;
}

function readSource(home) {
  const resolved = resolveContextRevision({ home });
  insist(!resolved.hold, 'Cannot resolve the bound private context repository.');
  const fetched = fetchContextProfile({ home, resolved });
  insist(!fetched.hold, 'The existing context profile was refused by the context sync parser or could not be verified.');
  return { ...resolved, sources: fetched.sources };
}

function confirmSource(home, snapshot) {
  insist(!confirmContextRepository({ home, record: snapshot.record }), 'The bound private context repository could not be verified.');
}

function decodeReply(reply) {
  if (reply.code !== 0 || reply.spawnError) return null;
  try { return JSON.parse(utf8.decode(reply.bytes)); } catch { return null; }
}

function commitStamp(sha, date) {
  if (!revisionSha(sha) || typeof date !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(date)) return null;
  const instant = Date.parse(date);
  if (!Number.isFinite(instant) || nowIso(instant).slice(0, 19) !== date.slice(0, 19)) return null;
  return { recordCommit: sha, committedAt: nowIso(instant) };
}

function latestRecordCommit(home, snapshot) {
  confirmSource(home, snapshot);
  // Use the last commit of the path at the exact revision we read. Neither the
  // newest entry's setAt nor the sync time survives a clear as an age source.
  const reply = decodeReply(defaultRun(['gh', 'api', `repos/${snapshot.record.fullName}/commits`,
    '-X', 'GET', '-f', `sha=${snapshot.revision}`, '-f', `path=${RECORD}`, '-f', 'per_page=1']));
  confirmSource(home, snapshot);
  const last = Array.isArray(reply) ? reply[0] : null;
  const stamp = commitStamp(last?.sha, last?.commit?.committer?.date);
  insist(stamp, 'Could not verify the last commit of the hold record.');
  return stamp;
}

function commitRecord(home, snapshot, text) {
  confirmSource(home, snapshot);
  const input = {
    branch: { repositoryNameWithOwner: snapshot.record.fullName, branchName: 'main' },
    expectedHeadOid: snapshot.revision,
    message: { headline: 'chore(context): update fleet host holds' },
    fileChanges: { additions: [{ path: RECORD, contents: Buffer.from(text).toString('base64') }] },
  };
  const query = `mutation($input: CreateCommitOnBranchInput!) {
    createCommitOnBranch(input: $input) { commit { oid committedDate } }
  }`;
  // GitHub advances main only if its head still equals expectedHeadOid. Never
  // retry against a newer head or expose private API output on failure.
  const reply = decodeReply(defaultRun(['gh', 'api', 'graphql', '-X', 'POST', '--input', '-'], {
    input: JSON.stringify({ query, variables: { input } }),
  }));
  const commit = reply?.data?.createCommitOnBranch?.commit;
  const stamp = commitStamp(commit?.oid, commit?.committedDate);
  insist(stamp && !reply.errors?.length && stamp.recordCommit !== snapshot.revision,
    'Commit could not be confirmed. The context changed (conflict), or the write was refused.');
  return stamp;
}

function outputOf(child) {
  if (child?.status !== 0 || child.error) return null;
  try { return JSON.parse(utf8.decode(child.stdout)); } catch { return null; }
}

const childOptions = (step) => ({ timeout: step.timeout, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 });
const runLocal = (step) => spawnSync(process.execPath, [fileURLToPath(new URL(step.local, import.meta.url)), ...step.args], childOptions(step));
const enforced = (child, digest) => {
  const report = outputOf(child);
  return report?.schemaVersion === 1 && report.state === 'valid' && report.record === digest;
};

function runRemote(home, host, step, record) {
  const expected = contactDecision(record.decision, step.purpose, host);
  if (!expected.allowed || readHolds({ home }).record !== record.digest) return null;
  try {
    const args = sshArgs(host, step.purpose, { home, expectedAddress: expected.address,
      flags: ['-n', '-T'], options: SSH_OPTIONS, command: [step.remote] });
    return spawnSync('ssh', args, childOptions(step));
  } catch { return null; }
}

function statuses(home, fleet, localHost, record, stamp, committed) {
  const { digest, decision, holds, warnings } = record;
  let warning = null;
  if (committed) {
    const synced = outputOf(runLocal(SYNC));
    if (!['applied', 'unchanged'].includes(synced?.action) || synced.gaps?.length !== 0) {
      warning = 'Local context sync failed.';
    }
  }
  const localEnforced = !warning && enforced(runLocal(READ), digest) && readHolds({ home }).record === digest;
  if (!localEnforced && !warning) warning = 'Local hold record readback did not match the current record.';
  const rows = new Map(fleet.hosts.map(({ host, role }) => [host, {
    host, role, contact: contactDecision(decision, READ.purpose, host), holds: [],
  }]));
  if (!rows.has(localHost)) rows.set(localHost, { host: localHost,
    contact: contactDecision(decision, READ.purpose, localHost), holds: [] });
  for (const hold of holds) {
    const host = entryHost(hold, fleet);
    if (!rows.has(host)) rows.set(host, { host, contact: { allowed: false }, holds: [] });
    rows.get(host).holds.push(hold);
  }
  const checks = [...rows.values()];
  if (committed && localEnforced) {
    for (const { host, role } of checks) {
      if (host !== localHost && role === 'control') runRemote(home, host, SYNC, record);
    }
  }
  const observed = checks.map(({ host, contact, holds }) => {
    const here = host === localHost;
    const contactable = here || contact.allowed;
    const confirmed = here ? localEnforced : localEnforced && contact.allowed && enforced(runRemote(home, host, READ, record), digest);
    return { host, contactable, holds, confirmed, here, full: contact.hold?.kind === 'full' };
  });
  const changed = localEnforced && readHolds({ home }).record !== digest;
  if (changed) warning = 'The local hold record changed during status collection.';
  const overdue = Date.now() - Date.parse(stamp.committedAt) >= PENDING_FOR;
  const hosts = observed.map(({ host, contactable, holds, confirmed, here, full }) => {
    let status = overdue ? 'overdue' : 'pending';
    if (confirmed) status = changed ? 'unconfirmed: record changed during status collection' : 'enforced';
    else if (full && overdue) status = here ? 'unconfirmed: local hold readback failed' : UNCONFIRMED_FULL;
    else if (!contactable && !full) status = 'unconfirmed: host outside the fleet manifest';
    return { host, status, contactable, holds };
  });
  return { schemaVersion: 1, ...stamp, record: digest, committed, warning, warnings, hosts };
}

function display(report, json) {
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`Hold record ${report.recordCommit} from ${report.committedAt}`);
  for (const warning of [report.warning, ...report.warnings].filter(Boolean)) console.log(warning);
  for (const { host, status, holds } of report.hosts) {
    console.log(`${host}: ${status}`);
    for (const { kind, reason, setBy, role, reviewAt, clearWhen, source } of holds) {
      console.log(setBy ? `  ${kind} hold by ${setBy} (${role}), review ${reviewAt}: ${reason}. Clear when ${clearWhen}.`
        : `  ${kind} hold from ${source}: ${reason}.`);
    }
  }
}

function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(HELP);
    return 0;
  }
  insist(process.versions.node.startsWith('26.'), 'The hold command requires Node 26.');
  const request = parseRequest(args);
  const home = process.env.HOME;
  const localHost = kernelHostName();
  insist(localHost, 'The local machine name could not be confirmed.');
  const fleet = readFleet(home);
  const snapshot = readSource(home);
  const writing = request.action !== 'list';
  let record = inspectRecord(snapshot.sources.get(RECORD), snapshot, fleet, localHost, 'existing', writing);
  let stamp;
  if (writing) {
    const text = changedRecord(record, request, fleet);
    const sources = new Map(snapshot.sources).set(RECORD, text);
    try { parseContextProfile(sources); } catch { throw new Error('The candidate was refused by the context sync parser.'); }
    record = inspectRecord(text, { ...snapshot, sources }, fleet, localHost, 'candidate');
    stamp = commitRecord(home, snapshot, text);
  } else {
    stamp = latestRecordCommit(home, snapshot);
  }
  try {
    const report = statuses(home, fleet, localHost, record, stamp, writing);
    display(report, request.json);
    return report.warning || report.hosts.some(({ status, contactable }) => contactable && status !== 'enforced') ? 2 : 0;
  } catch {
    console.error(writing ? 'The hold change was committed, but readback failed.' : 'Hold status readback failed.');
    return 2;
  }
}

if (import.meta.main) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) {
    console.error(`Hold command refused: ${error.message}`);
    process.exitCode = 1;
  }
}
