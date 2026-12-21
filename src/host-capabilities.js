// Host capabilities: a read-only probe that collects raw records and a strict
// parser that derives every fact. Pure with no I/O, because callers own SSH
// and clocks. Placement lives in host-placement.js and is re-exported here so
// callers have one entry point.
import { validHostname } from './context-hosts.js';
import { FACT_TYPES } from './host-placement.js';

export { classify, FACT_TYPES, REQUIRED_FACTS, TASK_CLASSES } from './host-placement.js';

const ARDIA_CLI = '$HOME/.local/share/ardia-gpui/ProgramsV3/cli/current/bin/ardia';

// A jq helper that holds when `f` yields exactly one non-empty string.
const JQ_NAME = 'def s(f): [f | strings | select(length != 0)] | length == 1;';
// Profiles must be an array of records with non-empty string names and ids.
// It prints the count of profiles named Personal and only when it is one the
// id on a second line, which stays in a shell variable and is never printed.
const JQ_PROFILES = `${JQ_NAME} if ([arrays] | length == 1) and all(.[]; ([objects] | length == 1) and s(.name) and s(.id)) then [.[] | select(.name == env.AXSTACK_PROFILE) | .id] | if length == 1 then 1, .[0] else length end else error end`;
// The answer must name the same profile and list records with non-empty
// names and unique non-empty ids. It prints only the count of Work containers.
const JQ_CONTAINERS = `${JQ_NAME} if ([objects] | length == 1) and .profile == env.AXSTACK_PROFILE_ID and ([.containers | arrays] | length == 1) and all(.containers[]; ([objects] | length == 1) and s(.name) and s(.id)) and ([.containers[].id] | unique | length) == (.containers | length) then [.containers[] | select(.name == env.AXSTACK_CONTAINER)] | length else error end`;

/**
 * The only probe lines that run the Ardia CLI. A caller that must not run it
 * swaps ARDIA_EXEC for ARDIA_SKIP, which prints the same records as not run.
 * - `methods` is asked first. Only when it exits 0 are the read-only
 *   `profiles.list` and `profiles.containers` asked, each under a five second
 *   timeout with at most 1 MiB of answer.
 * - jq reduces each answer on the host to counts, so no profile or container
 *   name or id reaches the output. The Personal profile id is used only when
 *   it matches a plain id grammar of at most 128 bytes.
 * - `ardia.personal.n` and `ardia.work.n` are counts, `skip` when not asked
 *   and `err` when the call, jq or a check failed.
 */
export const ARDIA_EXEC = [
  `F1="${JQ_PROFILES}"`,
  `F2="${JQ_CONTAINERS}"`,
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'cread() { pn=err; wn=err; aj=$(timeout -k 1 5 "$A" call profiles.list --json </dev/null 2>/dev/null) || return 0; test "${#aj}" -le 1048576 || return 0; ao=$(printf "%s" "$aj" | AXSTACK_PROFILE=Personal jq -r "$F1" 2>/dev/null) || return 0; case "$ao" in "1$NL"*) ;; 0|[1-9]|[1-9][0-9]*) case "$ao" in *[!0-9]*) return 0;; esac; pn=$ao; wn=skip; return 0;; *) return 0;; esac; pid=${ao#"1$NL"}; case "$pid" in ""|*[!A-Za-z0-9_.:-]*) return 0;; esac; test "${#pid}" -le 128 || return 0; pn=1; aj=$(timeout -k 1 5 "$A" call profiles.containers -p "profile=$pid" --json </dev/null 2>/dev/null) || return 0; test "${#aj}" -le 1048576 || return 0; ao=$(printf "%s" "$aj" | AXSTACK_PROFILE_ID=$pid AXSTACK_CONTAINER=Work jq -r "$F2" 2>/dev/null) || return 0; case "$ao" in ""|*[!0-9]*) return 0;; esac; wn=$ao; }',
  'ar=skip; pn=skip; wn=skip',
  'if test -f "$A" && test -x "$A"; then timeout -k 1 5 "$A" methods </dev/null >/dev/null 2>&1; ar=$?; fi',
  'if test "$ar" = 0; then cread; fi',
  'o ardia.ready.rc "$ar"; o ardia.personal.n "$pn"; o ardia.work.n "$wn"',
].join('; ');

// The records ARDIA_EXEC prints when the Ardia CLI must not run. A missing
// CLI still reads false. For a present CLI status 2 is no answer, so ardia.cli
// and container-access read unknown.
export const ARDIA_SKIP =
  'if test -f "$A" && test -x "$A"; then o ardia.ready.rc 2; else o ardia.ready.rc skip; fi; o ardia.personal.n skip; o ardia.work.n skip';

// The probe script prints raw key=value records in a fixed order and decides
// nothing, so that every verdict lives in parseObservation. It contains no
// single quote or backslash, so fish, bash and sh hand /bin/sh identical bytes.
// - The script runs in the C locale, because character classes, ranges and
//   `tr [:print:]` would otherwise admit non-ASCII digits and bytes.
// - `o` writes one record and marks a value that spans lines, so a value can
//   never forge a second record.
// - Every value that feeds a fact passes `tr` first, which turns NUL and any
//   other non-printable byte into `?`, because `read` and `$(...)` would drop
//   NUL silently. `frame` then accepts exactly one non-empty newline-ended
//   line without `?` and prints it, so bytes are kept and nothing is trimmed.
//   `one` applies both to a file, and a failed read becomes `err`.
// - Every source runs once and every stage appends its own exit status as a
//   `=<rc>` line. `body N` is the one framing path for every source: its
//   final N lines are the only statuses and must each be `=0`, and no earlier
//   line may look like a status. An unterminated value fuses with the status
//   line after it, so the final-status check also rejects it. So a
//   stage that prints valid bytes and then fails, a forged status or an
//   unterminated tail never counts. `frame N` adds a single-line value check,
//   and `run2` runs a command and the `tr` behind it.
// - The Ardia CLI is asked only for `methods`, a read-only listing, under a
//   five second timeout, and only when the file checks pass. Profile metadata
//   follows only after `methods` answers, as ARDIA_EXEC describes.
// - Only the probing user's runtime dir is searched for sockets, because other
//   users' dirs are unreadable by design and would fail every search. Each dir
//   counts only its own family: `wayland-<digits>` in the runtime dir and
//   `X<digits>` in the X11 dir, each confirmed as a socket.
// - Every record is always printed, with `err` when its source failed (`-`
//   for the hostname, because `err` is a valid host name), so a missing
//   record always means a damaged sample.
// - Memory is one framed read of meminfo that counts only when the whole
//   read is valid: every line matches the kernel line grammar
//   `Name: <digits>[ kB]` and MemTotal and MemAvailable each appear exactly
//   once with a kB unit and a canonical count of at most fifteen digits.
//   Otherwise both records are `err`, because a read that is wrong anywhere
//   vouches for nothing.
// - Supplies are enumerated by glob, never by word splitting, and links are
//   never followed. Only an unmatched glob pattern is skipped, so an entry
//   that cannot be inspected is reported as `err` instead of vanishing.
const SCRIPT = [
  'set -f',
  'LC_ALL=C',
  'export LC_ALL',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'NL=$(echo; echo x); NL=${NL%x}',
  'o() { case "$2" in *"$NL"*) printf "%s=%s" "$1" "?multiline";; *) printf "%s=%s" "$1" "$2";; esac; echo; }',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'body() { b=; while IFS= read -r l; do b="$b$l$NL"; done; k=0; while test "$k" -lt "$1"; do b=${b%"$NL"}; case "$b" in *"$NL"*) s=${b##*"$NL"}; b=${b%"$NL"*}$NL;; *) s=$b; b=;; esac; test "$s" = "=0" || return 1; k=$((k+1)); done; case "$NL$b" in *"$NL="*) return 1;; esac; }',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'frame() { body "$1" || return 1; v=${b%"$NL"}; case "$v" in ""|*"$NL"*|*"?"*) return 1;; esac; printf "%s" "$v"; }',
  'one() { { tr -c "[:print:]$NL" "?" 2>/dev/null < "$1"; echo "=$?"; } | frame 1; }',
  'run2() { { "$@" 2>/dev/null; echo "=$?"; } | { tr -c "[:print:]$NL" "?"; echo "=$?"; } | frame 2; }',
  'if v=$(one /proc/sys/kernel/hostname); then o hostname "$v"; else o hostname -; fi',
  'pgrep -x ardia >/dev/null 2>&1; o pgrep.rc "$?"',
  `A="${ARDIA_CLI}"; test -f "$A"; o ardia.cli.f "$?"; test -x "$A"; o ardia.cli.x "$?"`,
  ARDIA_EXEC,
  'u=$(run2 id -u) || u=; case "$u" in ""|*[!0-9]*) u=;; esac',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'sock() { n=0; if test -z "$2"; then r=uid; elif ! test -e "$2" && ! test -L "$2"; then r=absent; elif test -d "$2" && test -r "$2" && test -x "$2"; then r=0; set +f; for p in "$2/$3"*; do case "${p##*/}" in "$3"|"$3"*[!0-9]*) ;; *) if test -S "$p"; then n=$((n+1)); fi;; esac; done; set -f; else r=1; fi; o "sock.$1.rc" "$r"; o "sock.$1.n" "$n"; }',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'sock run "${u:+/run/user/$u}" wayland-',
  'sock x11 /tmp/.X11-unix X',
  'test -c /dev/kvm; o kvm.c "$?"',
  'test -r /dev/kvm; o kvm.r "$?"',
  'test -w /dev/kvm; o kvm.w "$?"',
  'test -c /dev/nvidiactl; o gpu.rc "$?"',
  'c=0; lv=absent; set +f; for f in /proc/acpi/button/lid/*/state; do if test -e "$f" || test -L "$f"; then c=$((c+1)); if v=$(one "$f"); then lv="$v"; else lv=err; fi; fi; done; set -f; if test "$c" -gt 1; then lv=multiple; fi; o lid "$lv"',
  'if v=$(one /sys/class/dmi/id/chassis_type); then o chassis "$v"; else o chassis err; fi',
  'if v=$(run2 nproc); then o cpus "$v"; else o cpus err; fi',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'meminfo() { t=err; a=err; body 1 || return 0; nt=0; na=0; tv=; av=; r=$b; while test -n "$r"; do l=${r%%"$NL"*}; r=${r#*"$NL"}; n=${l%%:*}; v=${l#*:}; case "$n" in ""|[!A-Za-z]*|*[!A-Za-z0-9_"()"]*) return 0;; esac; case "$v" in " "*) ;; *) return 0;; esac; while case "$v" in " "*) true;; *) false;; esac; do v=${v#" "}; done; u=${v%" kB"}; case "$u" in ""|*[!0-9]*) return 0;; esac; case "$n" in MemTotal|MemAvailable) case "$v" in *" kB") ;; *) return 0;; esac; case "$u" in 0?*|????????????????*) return 0;; esac;; esac; case "$n" in MemTotal) tv=$l; nt=$((nt+1));; MemAvailable) av=$l; na=$((na+1));; esac; done; if test "$nt" = 1 && test "$na" = 1; then t=$tv; a=$av; fi; }',
  '{ tr -c "[:print:]$NL" "?" 2>/dev/null < /proc/meminfo; echo "=$?"; } | { meminfo; o mem.total "$t"; o mem.available "$a"; }',
  'P=/sys/class/power_supply',
  'test -d "$P" && ls -1A "$P" >/dev/null 2>&1 && test -x "$P"; o ps.ls "$?"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'set +f; for e in "$P"/* "$P"/.[!.]* "$P"/..?*; do case "$e" in "$P/*"|"$P/.[!.]*"|"$P/..?*") if ! test -e "$e" && ! test -L "$e"; then continue; fi;; esac; n=${e##*/}; for a in type online scope; do f="$e/$a"; if v=$(one "$f"); then o ps "$n $a ok $v"; elif test -d "$e" && test -x "$e" && ! test -e "$f" && ! test -L "$f"; then o ps "$n $a absent"; else o ps "$n $a err"; fi; done; done; set -f',
  'o ps.end ok',
].join('; ');

export const PROBE = `/bin/sh -c '${SCRIPT}'`;

// ---------- the global grammar ----------

// Exit statuses run from 0 to 255.
const RC = '[0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5]';
// At most 15 digits, so every count that passes is a safe integer.
const COUNT = '0|[1-9][0-9]{0,14}';
const exact = (source) => new RegExp(`^(?:${source})$`);
const meminfo = (name) => new RegExp(`^(?:${name}: +(?:${COUNT}) kB|err)$`);

// Every record the probe prints, in its order. Each is required, because the
// probe always prints it with `err` when its source failed. The supply frame
// follows `ps.ls`.
const SCHEMA = Object.freeze([
  // `-` marks a failed read, because it lies outside the card hostname grammar and can never be a real host.
  { key: 'hostname', value: /^(?:[A-Za-z0-9][A-Za-z0-9.-]{0,62}|-)$/ },
  { key: 'pgrep.rc', value: exact(RC) },
  { key: 'ardia.cli.f', value: exact(RC) },
  { key: 'ardia.cli.x', value: exact(RC) },
  { key: 'ardia.ready.rc', value: exact(`${RC}|skip`) },
  { key: 'ardia.personal.n', value: exact(`${COUNT}|err|skip`) },
  { key: 'ardia.work.n', value: exact(`${COUNT}|err|skip`) },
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
  { key: 'cpus', value: exact(`${COUNT}|err`) },
  { key: 'mem.total', value: meminfo('MemTotal') },
  { key: 'mem.available', value: meminfo('MemAvailable') },
  { key: 'ps.ls', value: exact(RC) },
]);

const SUPPLY_ATTRS = ['type', 'online', 'scope'];
// A supply name is one directory component of at most 255 bytes, never `.` or `..`.
const SUPPLY_LINE = /^ps=([A-Za-z0-9_.:-]{1,255}) (type|online|scope) (?:ok ([A-Za-z0-9_.-]+)|(err|absent))$/;
const DOT_NAMES = new Set(['.', '..']);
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
    if (!match || DOT_NAMES.has(match[1]) || match[2] !== attr) return undefined;
    if (offset > 0 && match[1] !== supply.name) return undefined;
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
  for (const { key, value } of SCHEMA) {
    const raw = valueFor(lines[at], key);
    if (raw === undefined || !value.test(raw)) return undefined;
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
const toCount = (raw) => (raw === undefined || raw === 'err' ? undefined : Number(raw));
const meminfoCount = (raw) => Number(/ (\d+) kB$/.exec(raw)[1]);
// Both memory facts come from one read, so they count together or not at all.
function memoryPair(records, key) {
  const total = records.get('mem.total');
  const available = records.get('mem.available');
  if (total === 'err' || available === 'err') return undefined;
  return meminfoCount(records.get(key));
}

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

// Personal and Work counts that decide container-access. One Work container
// in the one Personal profile is true. A valid answer without the Personal
// profile or without a Work container is false.
const CONTAINER_ACCESS = new Map([
  ['1 1', true],
  ['1 0', false],
  ['0 skip', false],
]);

// container-access needs a ready CLI first, so counts never outrank a failed
// readiness check. Every other pair is unknown, because a ready CLI alone
// proves no container. A true value proves no sign-in.
function deriveContainerAccess(records) {
  if (deriveArdiaCli(records) !== true) return undefined;
  return CONTAINER_ACCESS.get(`${records.get('ardia.personal.n')} ${records.get('ardia.work.n')}`);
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
  // Device-scoped supplies power a peripheral, never the host, so they leave before Mains is read.
  const system = relevant.filter((supply) => !isDeviceScoped(supply));
  const mains = system.filter((supply) => okValue(supply.type) === 'Mains');
  if (mains.some((supply) => !['0', '1'].includes(okValue(supply.online)))) return undefined;
  if (mains.some((supply) => okValue(supply.online) === '1')) return true;
  if (system.some((supply) => okValue(supply.type) === 'Battery')) return false;
  if (system.length === 0 && MAINS_CHASSIS.has(toCount(records.get('chassis')))) return true;
  return undefined;
}

const DERIVE = Object.freeze({
  'ardia.running': ({ records }) => exitFlag(records.get('pgrep.rc')),
  'ardia.cli': ({ records }) => deriveArdiaCli(records),
  'container-access': ({ records }) => deriveContainerAccess(records),
  display: ({ records }) => deriveDisplay(records),
  kvm: ({ records }) => allFlags(records, ['kvm.c', 'kvm.r', 'kvm.w']),
  gpu: ({ records }) => exitFlag(records.get('gpu.rc')),
  lid: ({ records }) => deriveLid(records),
  ac: (parsed) => deriveAc(parsed),
  cpus: ({ records }) => toCount(records.get('cpus')),
  'mem.total.kib': ({ records }) => memoryPair(records, 'mem.total'),
  'mem.available.kib': ({ records }) => memoryPair(records, 'mem.available'),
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
  // The host must also pass the card name grammar, so that only a name a card can carry is ever matched.
  const hostname = parsed?.records.get('hostname');
  const host = validHostname(hostname) ?? null;
  return { host, observedAt: receivedAtMs, facts };
}
