// Host capabilities: a read-only probe that collects raw records and a strict
// parser that derives every fact. Pure with no I/O, because callers own SSH
// and clocks. Placement lives in host-placement.js and is re-exported here so
// callers have one entry point.
import { FACT_TYPES } from './host-placement.js';

export { classify, FACT_TYPES, REQUIRED_FACTS, TASK_CLASSES } from './host-placement.js';

const ARDIA_CLI = '$HOME/.local/share/ardia-gpui/ProgramsV3/cli/current/bin/ardia';

// The probe script prints raw key=value records in a fixed order and decides
// nothing, so that every verdict lives in parseObservation. It contains no
// single quote or backslash, so fish, bash and sh hand /bin/sh identical bytes.
// - `o` writes one record and marks a value that spans lines, so a value can
//   never forge a second record.
// - `one` reads a file with `IFS= read -r` and accepts exactly one line, so
//   bytes are kept and nothing is trimmed.
// - The Ardia CLI is asked only for `methods`, a read-only listing, under a
//   five second timeout, and only when the file checks pass.
// - Only the probing user's runtime dir is searched for sockets, because other
//   users' dirs are unreadable by design and would fail every search.
// - The lid and memory sections each print one record per item, with raw
//   meminfo lines, so the parser can check their exact form.
// - Supplies are enumerated by glob, never by word splitting, and links are
//   never followed. Only an unmatched glob pattern is skipped, so an entry
//   that cannot be inspected is reported as `err` instead of vanishing.
const SCRIPT = [
  'set -f',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'NL=$(echo; echo x); NL=${NL%x}',
  'o() { case "$2" in *"$NL"*) printf "%s=%s" "$1" "?multiline";; *) printf "%s=%s" "$1" "$2";; esac; echo; }',
  'one() { v=; x=; { IFS= read -r v && ! IFS= read -r x && test -z "$x"; } 2>/dev/null < "$1"; }',
  'one /proc/sys/kernel/hostname && o hostname "$v"',
  'pgrep -x ardia >/dev/null 2>&1; o pgrep.rc "$?"',
  `A="${ARDIA_CLI}"; test -f "$A"; o ardia.cli.f "$?"; test -x "$A"; o ardia.cli.x "$?"`,
  'if test -f "$A" && test -x "$A"; then timeout -k 1 5 "$A" methods </dev/null >/dev/null 2>&1; o ardia.ready.rc "$?"; else o ardia.ready.rc skip; fi',
  'u=$(id -u 2>/dev/null) || u=; case "$u" in ""|*[!0-9]*) u=;; esac',
  'sock() { n=0; if test -z "$2"; then r=uid; elif test -e "$2" || test -L "$2"; then s=$(find "$2" -mindepth 1 -maxdepth 1 -type s "(" -name "wayland-*" -o -name "X[0-9]*" ")" 2>/dev/null); r=$?; for p in $s; do n=$((n+1)); done; else r=absent; fi; o "sock.$1.rc" "$r"; o "sock.$1.n" "$n"; }',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'sock run "${u:+/run/user/$u}"',
  'sock x11 /tmp/.X11-unix',
  'test -c /dev/kvm; o kvm.c "$?"',
  'test -r /dev/kvm; o kvm.r "$?"',
  'test -w /dev/kvm; o kvm.w "$?"',
  'test -c /dev/nvidiactl; o gpu.rc "$?"',
  'c=0; lv=absent; set +f; for f in /proc/acpi/button/lid/*/state; do if test -e "$f"; then c=$((c+1)); if one "$f"; then lv="$v"; else lv=err; fi; fi; done; set -f; if test "$c" -gt 1; then lv=multiple; fi; o lid "$lv"',
  'if one /sys/class/dmi/id/chassis_type; then o chassis "$v"; else o chassis err; fi',
  'n=$(nproc 2>/dev/null); r=$?; o cpus "$n"; o cpus.rc "$r"',
  '(while IFS= read -r l; do case "$l" in MemTotal:*) o mem.total "$l";; MemAvailable:*) o mem.available "$l";; esac; done < /proc/meminfo); o mem.rc "$?"',
  'P=/sys/class/power_supply',
  'ls -1A "$P" >/dev/null 2>&1 && test -x "$P"; o ps.ls "$?"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'set +f; for e in "$P"/* "$P"/.[!.]* "$P"/..?*; do case "$e" in "$P/*"|"$P/.[!.]*"|"$P/..?*") if ! test -e "$e" && ! test -L "$e"; then continue; fi;; esac; n=${e##*/}; for a in type online scope; do f="$e/$a"; if one "$f"; then o ps "$n $a ok $v"; elif test -d "$e" && test -x "$e" && ! test -e "$f" && ! test -L "$f"; then o ps "$n $a absent"; else o ps "$n $a err"; fi; done; done; set -f',
  'o ps.end ok',
].join('; ');

export const PROBE = `/bin/sh -c '${SCRIPT}'`;

// ---------- the global grammar ----------

const RC = '0|[1-9][0-9]{0,2}';
// At most 15 digits, so every count that passes is a safe integer.
const COUNT = '0|[1-9][0-9]{0,14}';
const exact = (source) => new RegExp(`^(?:${source})$`);
const meminfo = (name) => new RegExp(`^${name}: +(?:${COUNT}) kB$`);

// Every record the probe prints, in its order. An optional record may be
// missing because the probe prints it only after a successful read; it is
// never allowed anywhere else. The supply frame follows `ps.ls`.
const SCHEMA = Object.freeze([
  { key: 'hostname', value: /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/, optional: true },
  { key: 'pgrep.rc', value: exact(RC) },
  { key: 'ardia.cli.f', value: exact(RC) },
  { key: 'ardia.cli.x', value: exact(RC) },
  { key: 'ardia.ready.rc', value: exact(`${RC}|skip`) },
  { key: 'sock.run.rc', value: exact(`${RC}|absent|uid`) },
  { key: 'sock.run.n', value: exact(COUNT) },
  { key: 'sock.x11.rc', value: exact(`${RC}|absent`) },
  { key: 'sock.x11.n', value: exact(COUNT) },
  { key: 'kvm.c', value: exact(RC) },
  { key: 'kvm.r', value: exact(RC) },
  { key: 'kvm.w', value: exact(RC) },
  { key: 'gpu.rc', value: exact(RC) },
  { key: 'lid', value: /^(?:state: +[a-z]+|absent|err|multiple)$/ },
  { key: 'chassis', value: exact(`${COUNT}|err`) },
  { key: 'cpus', value: exact(`${COUNT}|`) },
  { key: 'cpus.rc', value: exact(RC) },
  { key: 'mem.total', value: meminfo('MemTotal'), optional: true },
  { key: 'mem.available', value: meminfo('MemAvailable'), optional: true },
  { key: 'mem.rc', value: exact(RC) },
  { key: 'ps.ls', value: exact(RC) },
]);

const SUPPLY_ATTRS = ['type', 'online', 'scope'];
const SUPPLY_LINE = /^ps=([A-Za-z0-9_.:-]+) (type|online|scope) (?:ok ([A-Za-z0-9_.-]+)|(err|absent))$/;
const FRAME_END = 'ps.end=ok';

// Splits a line into key and value only when the key is exactly `key`.
function valueFor(line, key) {
  return line?.startsWith(`${key}=`) ? line.slice(key.length + 1) : undefined;
}

// Reads one supply as three consecutive records for type, online and scope.
function readSupply(lines, start) {
  const supply = {};
  for (const [offset, attr] of SUPPLY_ATTRS.entries()) {
    const match = SUPPLY_LINE.exec(lines[start + offset] ?? '');
    if (!match || match[2] !== attr || (offset > 0 && match[1] !== supply.name)) return undefined;
    supply.name = match[1];
    supply[attr] = match[3] === undefined ? { status: match[4] } : { status: 'ok', value: match[3] };
  }
  return supply;
}

/**
 * Checks probe output against the global grammar. Returns the records and
 * supplies, or undefined when any line is off the grammar, duplicated, out of
 * order, unknown, blank or outside the supply frame. One final newline is
 * allowed because the probe ends every record with one.
 */
function readStrict(text) {
  if (typeof text !== 'string') return undefined;
  const lines = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
  const records = new Map();
  let at = 0;
  for (const { key, value, optional } of SCHEMA) {
    const raw = valueFor(lines[at], key);
    if (raw === undefined) {
      if (optional) continue;
      return undefined;
    }
    if (!value.test(raw)) return undefined;
    records.set(key, raw);
    at += 1;
  }
  const supplies = [];
  const names = new Set();
  while (lines[at]?.startsWith('ps=')) {
    const supply = readSupply(lines, at);
    if (!supply || names.has(supply.name)) return undefined;
    names.add(supply.name);
    supplies.push(supply);
    at += SUPPLY_ATTRS.length;
  }
  if (lines[at] !== FRAME_END || at !== lines.length - 1) return undefined;
  return { records, supplies };
}

// ---------- derived facts ----------

const exitFlag = (raw) => (raw === '0' ? true : raw === '1' ? false : undefined);

// Several exit-status tests that must all pass, such as a file being regular and executable.
function allFlags(records, keys) {
  const flags = keys.map((key) => exitFlag(records.get(key)));
  return flags.includes(undefined) ? undefined : flags.every(Boolean);
}

// Every count already matched the grammar, so Number() is exact.
const toCount = (raw) => (raw === undefined || raw === '' ? undefined : Number(raw));
const meminfoCount = (raw) => (raw === undefined ? undefined : Number(/ (\d+) kB$/.exec(raw)[1]));

// A regular executable file is true only once `methods` exited 0. A present
// file that did not answer is unknown, because the one-time Allow click may
// still be pending. A missing file is false. Any contradictory pair is unknown.
function deriveArdiaCli(records) {
  const file = allFlags(records, ['ardia.cli.f', 'ardia.cli.x']);
  const ready = records.get('ardia.ready.rc');
  if (file === undefined) return undefined;
  if (!file) return ready === 'skip' ? false : undefined;
  return ready === '0' ? true : undefined;
}

// A directory's socket count. Absent means zero sockets. A failed search or a
// contradictory pair leaves it undefined.
function socketCount(records, dir) {
  const rc = records.get(`sock.${dir}.rc`);
  const count = toCount(records.get(`sock.${dir}.n`));
  if (rc === 'absent') return count === 0 ? 0 : undefined;
  return rc === '0' ? count : undefined;
}

function deriveDisplay(records) {
  const counts = ['run', 'x11'].map((dir) => socketCount(records, dir));
  return counts.includes(undefined) ? undefined : counts.some((count) => count > 0);
}

const deriveLid = (records) => /^state: +(open|closed)$/.exec(records.get('lid'))?.[1];

// A count only counts when its source reported exit status 0.
const countFrom = (records, rcKey, read) => (records.get(rcKey) === '0' ? read() : undefined);

// The kernel's closed power_supply type list.
const SUPPLY_TYPES = new Set([
  'Unknown',
  'Battery',
  'UPS',
  'Mains',
  'USB',
  'USB_DCP',
  'USB_CDP',
  'USB_ACA',
  'USB_C',
  'USB_PD',
  'USB_PD_DRP',
  'BrickID',
  'Wireless',
]);
const SUPPLY_SCOPES = new Set(['Unknown', 'System', 'Device']);
// SMBIOS chassis types for desktop, main server and rack mount, which run without a battery.
const MAINS_CHASSIS = new Set([3, 17, 23]);

const okValue = (record) => (record.status === 'ok' ? record.value : undefined);
const isDeviceScoped = (supply) => okValue(supply.scope) === 'Device';
const badScope = (scope) => scope.status === 'err' || (scope.status === 'ok' && !SUPPLY_SCOPES.has(scope.value));

// Rows run in order and the first match wins, so a yes needs the whole
// inventory to validate first. USB supplies are ignored once their type is
// valid, because they never power the host on their own.
function deriveAc({ records, supplies }) {
  if (records.get('ps.ls') !== '0') return undefined;
  if (supplies.some((supply) => !SUPPLY_TYPES.has(okValue(supply.type)))) return undefined;
  const relevant = supplies.filter((supply) => !okValue(supply.type).startsWith('USB'));
  if (relevant.some((supply) => badScope(supply.scope))) return undefined;
  const mains = relevant.filter((supply) => okValue(supply.type) === 'Mains');
  if (mains.some((supply) => !['0', '1'].includes(okValue(supply.online)))) return undefined;
  if (mains.some((supply) => okValue(supply.online) === '1')) return true;
  const system = relevant.filter((supply) => !isDeviceScoped(supply));
  if (system.some((supply) => okValue(supply.type) === 'Battery')) return false;
  if (system.length === 0 && MAINS_CHASSIS.has(toCount(records.get('chassis')))) return true;
  return undefined;
}

const DERIVE = Object.freeze({
  'ardia.running': ({ records }) => exitFlag(records.get('pgrep.rc')),
  'ardia.cli': ({ records }) => deriveArdiaCli(records),
  display: ({ records }) => deriveDisplay(records),
  kvm: ({ records }) => allFlags(records, ['kvm.c', 'kvm.r', 'kvm.w']),
  gpu: ({ records }) => exitFlag(records.get('gpu.rc')),
  lid: ({ records }) => deriveLid(records),
  ac: (parsed) => deriveAc(parsed),
  cpus: ({ records }) => countFrom(records, 'cpus.rc', () => toCount(records.get('cpus'))),
  'mem.total.kib': ({ records }) => countFrom(records, 'mem.rc', () => meminfoCount(records.get('mem.total'))),
  'mem.available.kib': ({ records }) => countFrom(records, 'mem.rc', () => meminfoCount(records.get('mem.available'))),
});

// A new object per fact, so that no two facts share state.
function makeFact(value, observedAt) {
  return value === undefined ? { value: null, state: 'unknown', observedAt } : { value, state: 'observed', observedAt };
}

/**
 * Derives read-time facts from probe output. When any line breaks the global
 * grammar the whole observation is unknown: every fact is unknown and the host
 * is null, because a damaged sample cannot vouch for any of its lines.
 * `receivedAtMs` is the collector clock, because remote clocks are not
 * trusted. It may be passed bare or as `{ receivedAtMs }`.
 */
export function parseObservation(text, options) {
  const receivedAtMs = typeof options === 'number' ? options : options?.receivedAtMs;
  const parsed = readStrict(text);
  const facts = {};
  for (const [name, derive] of Object.entries(DERIVE)) {
    const value = parsed ? derive(parsed) : undefined;
    facts[name] = makeFact(FACT_TYPES[name](value) ? value : undefined, receivedAtMs);
  }
  return { host: parsed?.records.get('hostname') ?? null, observedAt: receivedAtMs, facts };
}
