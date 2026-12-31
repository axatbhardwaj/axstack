// Reads host holds. Only this module decides whether a host may be contacted
// or offered, and only this module builds SSH arguments.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';

const [STATE, RECORD_NAME] = ['.local/state/axstack/context', 'modules/yonkos/host-holds.md'];
const [RECORD, MANIFESTS] = [`.config/axstack/context/${RECORD_NAME}`, ['.config/axstack/fleet.json', '.config/haoshoku/fleet.json']];
const [MAX_BYTES, MAX_WARNINGS, WARN_AGE_MS, MAX_AGE_MS] = [64 * 1024, 24, 30 * 60_000, 2 * 60 * 60_000];
const [UNKNOWN, UNCONFIRMED, LOCAL_FULL] = ['hold state unknown', 'host identity not confirmed', 'this machine is fully held'];
export const PURPOSES = Object.freeze({ fleetLoadCheck: 'fleet-load-check', statusSweepRead: 'status-sweep-read',
  waitCheck: 'wait-check', controlContextSync: 'control-context-sync', holdReadback: 'hold-readback',
  sharedBoardRelay: 'shared-board-relay', teamsHistoryRead: 'teams-history-read' });
// These carry work, so any hold on either machine refuses them.
const WORK_PURPOSES = new Set([PURPOSES.sharedBoardRelay, PURPOSES.teamsHistoryRead]);
class UnknownState extends Error {}
// Reports any failure of one step with the same reason.
const orUnknown = (reason, step) => { try { return step(); } catch { throw new UnknownState(reason); } };
const requireSafe = (condition) => { if (!condition) throw new Error('unsafe file'); };
// Checks every component from home down to the file. Returns null when one is absent.
function inspect(home, path) {
  const parts = path.split('/');
  for (let count = 0; count <= parts.length; count++) {
    const name = parts.slice(0, count).join('/');
    const stat = lstatSync(name ? `${home}/${name}` : home, { bigint: true, throwIfNoEntry: false });
    if (!stat) return null;
    const [isFile, mode] = [count === parts.length, Number(stat.mode & 0o7777n)];
    requireSafe(isFile ? stat.isFile() && stat.nlink === 1n : stat.isDirectory());
    requireSafe(stat.uid === BigInt(process.geteuid()) && !(mode & 0o7022));
    if (name === STATE || name.startsWith(`${STATE}/`)) requireSafe(mode === (isFile ? 0o600 : 0o700));
    if (isFile) return stat;
  }
}
const identity = (stat) => stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
// Reads a regular file of at most 64 KiB. Bounds the read itself, because the file can grow after the size check.
export function readBounded(fd) {
  const stat = fstatSync(fd, { bigint: true });
  requireSafe(stat.isFile() && stat.size <= MAX_BYTES);
  const buffer = Buffer.alloc(MAX_BYTES + 1);
  let length = 0;
  for (let size = -1; size !== 0 && length < buffer.length; length += size) size = readSync(fd, buffer, length, buffer.length - length, null);
  requireSafe(BigInt(length) === stat.size && identity(fstatSync(fd, { bigint: true })) === identity(stat));
  return buffer.subarray(0, length);
}
// Returns the text, or null when the file is absent. Throws when it is unsafe.
function readSafe(home, path) {
  const stat = inspect(home, path);
  if (!stat) return null;
  const fd = openSync(`${home}/${path}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    requireSafe(identity(fstatSync(fd, { bigint: true })) === identity(stat));
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readBounded(fd));
    requireSafe(identity(inspect(home, path)) === identity(stat) && !text.includes('\0')); return text;
  } finally { closeSync(fd); }
}
function readRequired(home, path, label) {
  const text = orUnknown(`${label} is unsafe or unreadable`, () => readSafe(home, path));
  if (text === null) throw new UnknownState(`${label} is missing`); return text;
}
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => isObject(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const isText = (value) => typeof value === 'string' && value.trim() !== '' && !/\p{Cc}/u.test(value);
const isCommit = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const isDigest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isLabel = (value) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
// Address parsers also accept plain decimal, octal and hexadecimal numbers.
const isNumeric = (value) => /^(\d+|0x[0-9a-f]*)$/.test(value);
const isShortName = (value) => typeof value === 'string' && isLabel(value) && !isNumeric(value);
// Checks for ASCII first, because some other letters lowercase to ASCII ones.
const lowered = (value) => (typeof value === 'string' && /^[\x21-\x7e]+$/.test(value) ? value.toLowerCase() : '');
export const isHostName = (value) => lowered(value).split('.').every(isLabel) && value.length <= 253;
// Matches the paths that the context sync accepts in its digest file.
const isSourcePath = (path) => /^((core|legacy)\.md|(modules(\/(captains|yonkos))?|hosts)\/[a-z0-9][a-z0-9-]{0,62}\.md)$/.test(path);
function utcTime(value) {
  if (typeof value !== 'string' || !/^\d{4}(-\d\d){2}T\d\d(:\d\d){2}(\.\d{1,3})?Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  // The round trip rejects dates that Date.parse rolls over, such as 31 February.
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19) ? time : NaN;
}
function tailnetSuffix(value) { const suffix = lowered(value); return isHostName(suffix) && !isNumeric(suffix.split('.').at(-1)) ? suffix : null; }
// Lists the members of valid JSON text, because JSON.parse hides repeated keys.
function members(source) {
  const [text, found] = [source.trim(), []];
  let [depth, start, colon] = [0, 1, null];
  for (const { 0: token, index } of text.matchAll(/"(?:[^"\\]|\\.)*"|[[\]{}:,]/g)) {
    const closes = token === '}' || token === ']';
    if (token === '{' || token === '[') depth++;
    else if (depth === 1 && token === ':') colon = index;
    else if (depth === 1 && (closes || token === ',')) {
      const key = colon === null ? null : JSON.parse(text.slice(start, colon));
      const value = text.slice((colon ?? start - 1) + 1, index).trim();
      if (value) found.push([key, value]);
      [start, colon] = [index + 1, null];
    }
    if (closes) depth--;
  }
  return found;
}
// Rejects a repeated key at any level, because JSON.parse silently keeps the last one.
function parseUnique(text, depth = 0) {
  const value = JSON.parse(text);
  const found = value !== null && typeof value === 'object' ? members(text) : [];
  const keys = found.flatMap(([key]) => key ?? []);
  requireSafe(depth < 16 && new Set(keys).size === keys.length);
  for (const [, source] of found) parseUnique(source, depth + 1);
  return value;
}
// Without a safe, valid manifest no name is confirmed.
function readManifest(home) {
  try {
    const path = MANIFESTS.find((candidate) => inspect(home, candidate) !== null);
    const manifest = parseUnique(readSafe(home, path));
    const hosts = manifest.hosts.map((host) => lowered(host.hostname));
    const tailnet = Object.hasOwn(manifest, 'tailnet') ? tailnetSuffix(manifest.tailnet) : undefined;
    if (hosts.every(isShortName) && new Set(hosts).size === hosts.length && tailnet !== null) return { hosts, tailnet };
  } catch { /* Report every failure the same way below. */ }
  return null;
}
// Returns the short manifest name for an exact short or tailnet name, or null.
const confirm = (manifest, name, lower = lowered(name)) => manifest?.hosts.find((host) => lower === host || (manifest.tailnet && lower === `${host}.${manifest.tailnet}`)) ?? null;
const canonical = (manifest, name) => confirm(manifest, name) ?? lowered(name);
export function kernelHostName() {
  try { const name = readFileSync('/proc/sys/kernel/hostname', 'utf8').trim(); return isHostName(name) ? lowered(name).split('.')[0] : null; } catch { return null; }
}
const readState = (home, name, label) => orUnknown(`${label} is invalid`, () => parseUnique(readRequired(home, `${STATE}/${name}`, label)));
function readDigest(home) {
  const state = readState(home, 'source.json', 'context digest file');
  const { repo, commit, previousCommit, files } = state ?? {};
  const isId = (value) => Number.isSafeInteger(value) && value > 0;
  if (!exact(state, ['version', 'repo', 'commit', 'previousCommit', 'files']) || state.version !== 1
    || !exact(repo, ['id', 'ownerId', 'fullName']) || !isId(repo.id) || !isId(repo.ownerId) || typeof repo.fullName !== 'string' || !isCommit(commit)
    || !(previousCommit === null || (isCommit(previousCommit) && previousCommit !== commit)) || !isObject(files) || !Object.hasOwn(files, 'core.md')
    || !Object.entries(files).every(([path, digest]) => isSourcePath(path) && isDigest(digest))) {
    throw new UnknownState('context digest file is invalid');
  }
  if (!Object.hasOwn(files, RECORD_NAME)) throw new UnknownState('hold record is not in the last context sync');
  return { commit, digest: files[RECORD_NAME] };
}
function readSyncTime(home) {
  const state = readState(home, 'last-sync.json', 'context sync time');
  if (!exact(state, ['version', 'syncedAt', 'commit']) || state.version !== 1
    || !isCommit(state.commit) || Number.isNaN(utcTime(state.syncedAt))) throw new UnknownState('context sync time is invalid');
  return state;
}
// Matches the front matter rules of the context sync, which must also accept this file.
function recordBody(text) {
  const lines = text.split(/\r?\n/);
  const end = lines.indexOf('---', 1);
  const keys = lines.slice(1, end).map((line) => {
    const [, key, value = ''] = /^(when|inline):[ \t]+(.+)$/.exec(line) ?? [];
    return isText(value.replaceAll('\t', ' ')) && isText(value.trim()) ? key : null;
  });
  if (lines[0] !== '---' || end < 2 || keys.includes(null) || !keys.includes('when')
    || new Set(keys).size !== keys.length) throw new UnknownState('hold record has invalid front matter');
  return lines.slice(end + 1).join('\n');
}
// Reports repeat this text for each host, so its length is bounded. Whole characters keep surrogate pairs intact.
export const clip = (text, max) => (Array.from(text).length > max ? `${Array.from(text).slice(0, max - 1).join('')}…` : text);
const ENTRY_KEYS = ['host', 'kind', 'reason', 'clearWhen', 'setBy', 'role', 'setAt', 'reviewAt'];
function parseEntry(source, manifest) {
  const entry = JSON.parse(source);
  const fields = isObject(entry) ? members(source) : [];
  const hosts = new Set(fields.filter(([key]) => key === 'host').map(([, value]) => {
    const name = JSON.parse(value);
    return typeof name === 'string' ? canonical(manifest, name) : null;
  }));
  const [host] = hosts;
  if (hosts.size !== 1 || !isShortName(host)) throw new UnknownState('hold record has an entry without one clear host');
  const { kind, role, reason, clearWhen, setBy, setAt, reviewAt } = entry;
  const valid = fields.length === ENTRY_KEYS.length && exact(entry, ENTRY_KEYS)
    && ['full', 'light'].includes(kind) && ['human', 'fleet', 'device'].includes(role) && [reason, clearWhen, setBy].every(isText)
    && !Number.isNaN(utcTime(setAt)) && !Number.isNaN(utcTime(reviewAt));
  if (!valid) return { host, invalid: 'its hold entry is invalid' };
  return { host, kind, role, reason: clip(reason.trim(), 256), source: `${clip(setBy.trim(), 96)} (${role})`, reviewAt: utcTime(reviewAt) };
}
function parseRecord(text, manifest) {
  const body = recordBody(text);
  const fields = orUnknown('hold record is not one valid version 1 record', () => {
    const [record, found] = [JSON.parse(body), members(body)];
    requireSafe(exact(record, ['version', 'holds']) && record.version === 1 && Array.isArray(record.holds) && found.length === 2);
    return found;
  });
  const entries = members(new Map(fields).get('holds')).map(([, source]) => parseEntry(source, manifest));
  const seen = new Set();
  return entries.map((entry) => {
    const key = [entry.host, entry.kind, entry.role].join(' ');
    const repeated = !entry.invalid && seen.has(key);
    seen.add(key);
    const problem = repeated ? 'its hold is recorded twice' : entry.invalid;
    return problem ? { host: entry.host, kind: 'full', reason: problem, source: 'hold record', invalid: problem } : entry;
  });
}
// Keeps one hold for each host. Full overrides light, and otherwise the first entry stands.
function strongest(entries) {
  const holds = new Map();
  for (const { host, kind, reason, source } of entries) if (!holds.has(host) || (kind === 'full' && holds.get(host).kind === 'light')) holds.set(host, Object.freeze({ kind, reason, source }));
  return holds;
}
// Counts repeated warnings and bounds their number, so that a broken record cannot flood a report.
function summarize(warnings) {
  const counts = new Map();
  for (const warning of warnings) counts.set(warning, (counts.get(warning) ?? 0) + 1);
  const lines = [...counts].map(([warning, count]) => (count > 1 ? `${warning} (${count} times)` : warning));
  const extra = lines.length - MAX_WARNINGS;
  return extra > 0 ? [...lines.slice(0, MAX_WARNINGS), `... and ${extra} more hold warnings`] : lines;
}
// Facts behind each decision. Membership also proves that readHolds made it.
const details = new WeakMap();
function detailsOf(decision) { const facts = details.get(decision); if (!facts) throw new Error('a hold decision from readHolds is required'); return facts; }
function evaluate(home, now, facts) {
  if (!facts.localHost) throw new UnknownState('the name of this machine is unavailable');
  // Any other spelling could pair the holds of one folder with the fleet files of another.
  orUnknown('home folder is not a real path', () => requireSafe(home !== '/' && realpathSync.native(home) === home));
  facts.manifest = readManifest(home);
  if (!facts.manifest) facts.warnings.push('the default fleet manifest is missing, unsafe or invalid, so no host is confirmed');
  const sync = readSyncTime(home); facts.syncedAt = sync.syncedAt;
  const text = readRequired(home, RECORD, 'hold record');
  const { commit, digest } = readDigest(home);
  if (createHash('sha256').update(text).digest('hex') !== digest) throw new UnknownState('hold record differs from the digest of the last context sync');
  if (sync.commit !== commit) throw new UnknownState('context sync time belongs to another commit');
  const age = now - utcTime(sync.syncedAt);
  if (!(age >= 0)) throw new UnknownState('context sync time is in the future');
  if (age > MAX_AGE_MS) throw new UnknownState('the last context sync is over 2 hours old');
  if (age > WARN_AGE_MS) facts.warnings.push(`the last context sync was ${Math.floor(age / 60_000)} minutes ago`);
  const entries = parseRecord(text, facts.manifest);
  for (const { host, invalid, reviewAt } of entries) {
    if (invalid) facts.warnings.push(`${host} counts as fully held because ${invalid}`);
    if (facts.manifest && !facts.manifest.hosts.includes(host)) facts.warnings.push(`held host ${host} is not in the default fleet manifest`);
    if (reviewAt < now) facts.warnings.push(`a hold on ${host} is past its review date`);
  }
  Object.assign(facts, { holds: strongest(entries), warnings: summarize(facts.warnings) });
  return digest;
}
// Reads the hold record once. The result is the public report and the proof that
// holds were read. `localLabel` is the name a caller uses for this machine. The
// kernel name still decides which machine is local.
export function readHolds({ home = process.env.HOME, now = Date.now(), localHost = kernelHostName(), localLabel = null } = {}) {
  const name = lowered(localHost?.trim?.());
  const shortName = isHostName(name) ? name.split('.')[0] : null;
  const facts = { localHost: isShortName(shortName) ? shortName : null, manifest: null, holds: new Map(),
    warnings: [], syncedAt: null, unknown: false };
  let record = null;
  try { record = evaluate(home, now, facts); } catch (error) {
    // Any failure must close access, including one that no rule above expected.
    facts.unknown = true;
    facts.warnings.push(`${UNKNOWN}: ${error instanceof UnknownState ? error.message : 'hold record could not be read'}`);
  }
  facts.label = localLabel === null ? facts.localHost : isHostName(localLabel) ? canonical(facts.manifest, localLabel) : null;
  const decision = { state: facts.unknown ? 'unknown' : 'valid', record, syncedAt: facts.syncedAt,
    hosts: Object.freeze([...facts.holds].map(([host, hold]) => Object.freeze({ host, ...hold }))) };
  details.set(decision, facts);
  decision.offerable = Object.freeze((facts.manifest?.hosts ?? []).filter((host) => hostDecision(decision, host).offer));
  return Object.freeze(decision);
}
export const holdWarnings = (decision) => [...detailsOf(decision).warnings];
const describe = ({ kind, reason, source }) => `${kind === 'full' ? 'held (full)' : 'held, light work by hand only'}: ${reason}; source: ${source}`;
// Says how a fleet tool may read one host and whether it may offer it.
// `probe` is `local`, `ssh`, or `held` or `none` when the host must not be read.
export function hostDecision(decision, name) {
  const { manifest, holds, unknown, localHost, label, offerVeto } = detailsOf(decision);
  const host = canonical(manifest, name);
  const isLocal = host === localHost;
  if (unknown) return { probe: isLocal ? 'local' : 'none', offer: false, reason: UNKNOWN };
  const own = holds.get(host);
  // Any label for a held machine is held too, but only its own name reads it.
  const machine = !isLocal && host === label ? holds.get(localHost) : undefined;
  const [hold, confirmed] = [own ?? machine, confirm(manifest, name) !== null];
  const reasons = confirmed ? [] : [UNCONFIRMED];
  if (own) reasons.push(describe(own));
  if (machine) reasons.push(`${own ? 'this machine is ' : ''}${describe(machine)}`);
  if (!reasons.length && holds.get(localHost)?.kind === 'full') reasons.push(LOCAL_FULL);
  if (!reasons.length && offerVeto) reasons.push(offerVeto);
  const probe = isLocal && own ? 'local' : machine || own?.kind === 'full' ? 'held' : !confirmed ? 'none' : host === label ? 'local' : 'ssh';
  return { probe, offer: !reasons.length, reason: reasons.join('; ') || null, ...(hold && { hold }) };
}
// Says whether one connection to `target`, as `host` or `user@host`, is allowed for a listed purpose.
export function contactDecision(decision, purpose, target) {
  const { manifest, holds, unknown, localHost } = detailsOf(decision);
  const refuse = (reason, hold = null) => ({ allowed: false, reason, hold });
  if (!Object.values(PURPOSES).includes(purpose)) return refuse('connection purpose is not allowed');
  if (typeof target !== 'string') return refuse(UNCONFIRMED);
  if (unknown) return refuse(UNKNOWN);
  const [, user = '', name = ''] = /^([A-Za-z0-9_][A-Za-z0-9_.-]*@)?([^@]+)$/.exec(target) ?? [];
  const hold = holds.get(canonical(manifest, name));
  if (hold?.kind === 'full') return refuse(describe(hold), hold);
  const host = confirm(manifest, name);
  if (!host) return refuse(UNCONFIRMED);
  if (WORK_PURPOSES.has(purpose)) {
    const localHold = holds.get(localHost);
    if (localHold) return refuse(`this machine is ${describe(localHold)}`, localHold);
    if (hold) return refuse(describe(hold), hold);
  }
  return { allowed: true, reason: null, hold: hold ?? null, target: `${user}${host}`, address: manifest.tailnet ? `${host}.${manifest.tailnet}` : host };
}
export class ContactRefused extends Error {}
// Builds the arguments for one connection after reading holds again. Throws
// ContactRefused when the host may not be contacted. Call it for every retry.
export function sshArgs(target, purpose, { flags = [], options = [], command = [], expectedAddress, ...settings } = {}) {
  // Array.from exposes the holes of a sparse array, which every() would skip.
  const isList = (value, isValid) => Array.isArray(value) && Array.from(value).every(isValid);
  // Flags such as -S, -M and -J would override the options below.
  if (!isList(flags, (flag) => flag === '-n' || flag === '-T')) throw new Error('unsupported SSH flag');
  if (!isList(options, isText)) throw new Error('unsupported SSH option');
  if (!isList(command, (part) => typeof part === 'string' && !part.includes('\0'))) throw new Error('unsupported SSH command');
  const contact = contactDecision(readHolds(settings), purpose, target);
  if (!contact.allowed) throw new ContactRefused(contact.reason);
  if (expectedAddress !== undefined && expectedAddress !== contact.address) throw new ContactRefused('host address changed');
  // SSH keeps the first value of each option, so these come before the caller's own.
  const enforced = [`HostName=${contact.address}`, 'ProxyJump=none', 'ProxyCommand=none', 'ControlMaster=no',
    'ControlPath=none', 'CanonicalizeHostname=no', 'ConnectionAttempts=1'];
  return [...flags, ...[...enforced, ...options].flatMap((option) => ['-o', option]), '--', contact.target, ...command];
}
// Non-interactive, bounded and forwarding-free. SSH config still supplies the host keys.
export function loadProbeArgs(host, timeoutSec, probeCommand, { home, now, localHost, expectedAddress } = {}) {
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) throw new Error('timeout needs a positive number of seconds');
  return sshArgs(host, PURPOSES.fleetLoadCheck, { home, now, localHost, expectedAddress, flags: ['-n', '-T'], command: [probeCommand],
    options: ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'UpdateHostKeys=no',
      `ConnectTimeout=${Math.max(1, Math.min(5, Math.floor(timeoutSec)))}`, 'ServerAliveInterval=2',
      'ServerAliveCountMax=2', 'ForwardAgent=no', 'ForwardX11=no', 'ClearAllForwardings=yes', 'PermitLocalCommand=no', 'RequestTTY=no'] });
}
// Samples each machine that may be read once, however many rows name it, between two reads of the holds.
export async function sampleFleet(rows, probe, settings = {}) {
  const before = readHolds(settings); const { manifest } = detailsOf(before);
  const samples = new Map();
  const skipped = { ok: false, probe: 'none', error: 'not contacted, because hold state changed during this run' };
  const addressOf = (decision, host) => contactDecision(decision, PURPOSES.fleetLoadCheck, host).address;
  const attempt = async (host) => {
    const kind = hostDecision(before, host).probe;
    if (kind !== 'local' && kind !== 'ssh') return skipped;
    try { return await probe(host, kind, { ...settings, expectedAddress: addressOf(before, host) }); }
    catch (error) { return error instanceof ContactRefused ? skipped : { ok: false, probe: kind, error: `${kind}: ${clip(String(error?.message ?? error), 256)}` }; }
  };
  const entries = await Promise.all(rows.map(async ({ hostname }) => {
    const host = canonical(manifest, hostname);
    if (!samples.has(host)) samples.set(host, attempt(host));
    return [hostname, await samples.get(host)];
  }));
  let holds = readHolds(settings);
  if (before.state === 'unknown' && holds.state === 'valid') {
    // Holds that recover during a run are shown, but only the next run may offer a host.
    const facts = { ...detailsOf(holds), offerVeto: 'hold state was unknown when probes started' };
    holds = Object.freeze({ ...holds, offerable: Object.freeze([]) });
    details.set(holds, facts);
  }
  // An attempt counts, even a failed one, only if the final decision still allows the same way to the same address.
  const discarded = { ok: false, probe: 'none', error: 'reading discarded, because the host address or hold state changed during this run' };
  const isStale = (name, { probe: kind }) => kind !== 'none' && (kind !== hostDecision(holds, name).probe
    || (kind === 'ssh' && addressOf(before, name) !== addressOf(holds, name)));
  return { holds, entries: entries.map(([name, sample]) => [name, isStale(name, sample) ? discarded : sample]) };
}
export const coverageOf = (rows) => (rows.some(({ probe }) => probe === 'held' || probe === 'none') ? 'partial' : 'full');
// Explains an empty ranking. A hold is never reported as a busy or unreachable host.
export function noOfferReason(decision, rows, otherwise) {
  const { unknown, holds, localHost, offerVeto } = detailsOf(decision);
  if (unknown) return UNKNOWN;
  if (holds.get(localHost)?.kind === 'full') return LOCAL_FULL;
  if (offerVeto) return offerVeto;
  const pool = rows.filter((row) => row.inPool);
  const held = pool.filter((row) => row.hold).map((row) => row.host);
  if (pool.length && held.length === pool.length) return 'all eligible hosts are held';
  const reason = !pool.length || pool.some((row) => hostDecision(decision, row.host).offer) ? otherwise : UNCONFIRMED;
  return held.length ? `${reason}; held: ${held.join(', ')}` : reason;
}
export function formatHolds({ state, record, syncedAt, hosts, offerable }) {
  return [`Hold state: ${state}. Last context sync: ${syncedAt ?? 'unknown'}. Record: ${record ?? 'none'}.`,
    ...hosts.map(({ host, ...hold }) => `${host}: ${describe(hold)}`), `Hosts that may be offered: ${offerable.join(', ') || 'none'}.`];
}
// Cuts text to a number of UTF-8 bytes and never splits a character.
function clipBytes(text, limit) {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  let end = Math.max(0, limit - 3);
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return limit < 3 ? '' : `${bytes.toString('utf8', 0, end)}…`;
}
const PROSE = new Set(['reason', 'reasons', 'source', 'error', 'ineligible', 'noHeadroom', 'warnings']);
const compact = (report, limit) => `${JSON.stringify(report, (key, value) => (!PROSE.has(key) ? value
  : Array.isArray(value) ? value.map((item) => (typeof item === 'string' ? clipBytes(item, key === 'warnings' ? Math.max(limit, 256) : limit) : item))
  : typeof value === 'string' ? clipBytes(value, key === 'noHeadroom' ? Math.max(limit, 64) : limit) : value))}\n`;
// Drops holds of hosts that have no row. The first ones stay, because the ranking job reads an empty list as no holds.
function withoutUnlisted(report, spare = MAX_WARNINGS) {
  const { hosts, holds, warnings } = report;
  const manifest = details.get(holds)?.manifest;
  const rows = new Set(hosts.map(({ host }) => canonical(manifest, host)));
  const kept = holds.hosts.filter(({ host }, index) => index < spare || rows.has(host));
  const [droppedHolds, droppedWarnings] = [holds.hosts.length - kept.length, Math.max(0, warnings.length - MAX_WARNINGS)];
  const notice = droppedHolds || droppedWarnings ? [`omitted to fit: ${droppedHolds} unlisted holds, ${droppedWarnings} warnings; --holds lists all`] : [];
  return { ...report, holds: { ...holds, hosts: kept }, warnings: [...notice, ...warnings.slice(0, MAX_WARNINGS)] };
}
// Keeps the ranking, the given holds and the first rows. The best hosts come first, so only the lowest rows are lost.
function skeleton({ probeCommand, thresholds, placement, ...report }, count, held, offerable = report.holds.offerable, keepWarnings = true) {
  const hosts = report.hosts.slice(0, count).map(({ host, probe, inPool, eligible, reachable, headroom, rank, reason, hold }) => (
    { host, probe, inPool, eligible, reachable, headroom, rank, reason, hold }));
  const excluded = placement?.excluded.slice(0, count).map(({ host, reasons }) => ({ host, reasons }));
  // Each notice is short enough to survive the cut to 24 bytes.
  const warnings = [...(hosts.length < report.hosts.length ? [`${hosts.length} of ${report.hosts.length} rows shown`] : []),
    ...(held.length < report.holds.hosts.length ? [`${held.length} of ${report.holds.hosts.length} holds shown`, '--holds lists all holds'] : []),
    ...(keepWarnings ? report.warnings.slice(0, MAX_WARNINGS) : []),
    ...(placement && excluded.length < placement.excluded.length ? [`${excluded.length} of ${placement.excluded.length} exclusions`] : [])];
  return { ...report, hosts, holds: { ...report.holds, hosts: held, offerable }, warnings,
    ...(placement && { placement: { ...placement, routes: placement.routes.slice(0, count), excluded } }) };
}
// Prints a report within the output limit of the ranking job. Loses nothing unless compact JSON is still too long.
export function formatJsonReport(report, maxBytes = 256 * 1024) {
  const fits = (text) => Buffer.byteLength(text) <= maxBytes;
  const pretty = `${JSON.stringify(report, null, 2)}\n`;
  if (fits(pretty)) return pretty;
  const held = withoutUnlisted(report, 1).holds.hosts;
  const total = Math.max(report.hosts.length, report.placement?.excluded.length ?? 0);
  // These iterators are lazy, so nothing is cut further than it needs to be.
  const first = [report, withoutUnlisted(report), skeleton(report, total, held)].values()
    .flatMap((shape) => [Infinity, 256, 128, 64, 32, 24].values().map((limit) => compact(shape, limit))).find(fits);
  if (first) return first;
  const print = (rows, kept, offerable, keepWarnings = true) => compact(skeleton(report, rows, held.slice(0, kept), offerable, keepWarnings), 24);
  // Finds the largest count that fits, or returns the lowest one.
  const most = (low, high, output, middle = Math.ceil((low + high) / 2)) => (
    low >= high ? low : fits(output(middle)) ? most(middle, high, output) : most(low, middle - 1, output));
  // Drops low rows first, because a hold is shorter than its row. Then holds go, and the best rows go last.
  const rows = most(Math.min(MAX_WARNINGS, total), total, (count) => print(count, held.length));
  const kept = most(Math.min(1, held.length), held.length, (count) => print(rows, count));
  const offerable = report.holds.offerable ?? [];
  const lastResort = () => `${JSON.stringify({ generatedAt: report.generatedAt, hosts: [], coverage: report.coverage,
    holds: { state: report.holds.state, record: null, syncedAt: null, hosts: [], offerable: [] },
    recommendation: null, noHeadroom: report.noHeadroom ? clipBytes(report.noHeadroom, 64) : null, warnings: [] })}\n`;
  return [() => print(most(0, rows, (count) => print(count, kept)), kept),
    () => print(0, kept, offerable.slice(0, most(0, offerable.length, (count) => print(0, kept, offerable.slice(0, count))))),
    () => print(0, most(0, kept, (count) => print(0, count, [])), []), () => print(0, most(0, kept, (count) => print(0, count, [], false)), [], false),
    lastResort].values().map((step) => step()).find(fits) ?? lastResort();
}
