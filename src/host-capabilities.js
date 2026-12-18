// Capability contract: a read-only probe that collects raw records, a pure
// parser that derives every fact and fail-closed placement. No I/O here,
// because callers own SSH and clocks.

// Task classes a host card can accept or deny.
export const TASK_CLASSES = Object.freeze([
  'browser-test',
  'teams-read',
  'android-emulator',
  'heavy-cpu',
  'gpu',
  'unattended',
]);

// Observed facts each task class needs. container-access is never observable today.
export const REQUIRED_FACTS = Object.freeze({
  'browser-test': Object.freeze(['ardia.running', 'ardia.cli', 'display']),
  'teams-read': Object.freeze(['ardia.cli', 'display', 'container-access']),
  'android-emulator': Object.freeze(['kvm']),
  'heavy-cpu': Object.freeze(['cpus', 'mem.available.kib']),
  gpu: Object.freeze(['gpu']),
  unattended: Object.freeze(['ac']),
});

const ARDIA_CLI = '$HOME/.local/share/ardia-gpui/ProgramsV3/cli/current/bin/ardia';

// The probe script prints raw key=value records and decides nothing, so that
// every verdict lives in parseObservation. It contains no single quote or
// backslash, so fish, bash and sh hand /bin/sh identical bytes.
// - `o` writes one record and marks a value that spans lines, so a value can
//   never forge a second record.
// - `one` reads a file with `IFS= read -r` and accepts exactly one line, so
//   bytes are kept and nothing is trimmed.
// - Supplies are enumerated by glob, never by word splitting, and links are
//   never followed. Only an unmatched glob pattern is skipped, so an entry
//   that cannot be inspected is reported as `err` instead of vanishing. Records are `ps=<name> <attr> ok <value>`, `err` or
//   `absent`, between exactly one `ps.ls=<rc>` and one `ps.end=ok`.
// - Only the probing user's runtime dir is searched for sockets, because other
//   users' dirs are unreadable by design and would fail every search.
// - Every count source reports its exit status next to its value.
// - The Ardia CLI is asked only for `methods`, a read-only listing, under a
//   five second timeout, so a CLI still waiting for its one-time Allow click
//   cannot hang the probe. It runs only when the file checks pass.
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
  'c=0; set +f; for f in /proc/acpi/button/lid/*/state; do if test -e "$f"; then c=$((c+1)); if one "$f"; then o lid "$v"; else o lid err; fi; fi; done; set -f; test "$c" = 0 && o lid absent',
  'if one /sys/class/dmi/id/chassis_type; then o chassis "$v"; else o chassis err; fi',
  'n=$(nproc 2>/dev/null); r=$?; o cpus "$n"; o cpus.rc "$r"',
  '(while read -r k n u; do case "$k" in MemTotal:) o mem.total.kib "$n";; MemAvailable:) o mem.available.kib "$n";; esac; done < /proc/meminfo); o mem.rc "$?"',
  'P=/sys/class/power_supply',
  'ls -1A "$P" >/dev/null 2>&1 && test -x "$P"; o ps.ls "$?"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
  'set +f; for e in "$P"/* "$P"/.[!.]* "$P"/..?*; do case "$e" in "$P/*"|"$P/.[!.]*"|"$P/..?*") if ! test -e "$e" && ! test -L "$e"; then continue; fi;; esac; n=${e##*/}; for a in type online scope; do f="$e/$a"; if one "$f"; then o ps "$n $a ok $v"; elif test -d "$e" && test -x "$e" && ! test -e "$f" && ! test -L "$f"; then o ps "$n $a absent"; else o ps "$n $a err"; fi; done; done; set -f',
  'o ps.end ok',
].join('; ');

export const PROBE = `/bin/sh -c '${SCRIPT}'`;

// ---------- value types ----------

const isBoolean = (value) => value === true || value === false;
const isCount = (min) => (value) => Number.isSafeInteger(value) && value >= min;
const isTime = isCount(0);

// Every derived fact with the type its value must hold. container-access is
// absent on purpose because nothing can observe it today.
const FACT_TYPES = Object.freeze({
  'ardia.running': isBoolean,
  'ardia.cli': isBoolean,
  display: isBoolean,
  kvm: isBoolean,
  gpu: isBoolean,
  lid: (value) => value === 'open' || value === 'closed',
  ac: isBoolean,
  cpus: isCount(1),
  'mem.total.kib': isCount(0),
  'mem.available.kib': isCount(0),
});

// ---------- raw records ----------

const KEY = /^[a-z][a-z0-9.]*$/;
const HOST_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;
const CANONICAL_COUNT = /^(0|[1-9][0-9]*)$/;

// Reads lines in order. Keyed records are grouped by key, and the supply
// section keeps its order so the frame can be checked. A keyless line is
// ignored unless it starts with `ps`, because then the supply inventory is
// incomplete.
function readRecords(text) {
  const records = new Map();
  const supplySection = [];
  let supplyNoise = false;
  for (const line of String(text ?? '').split('\n')) {
    const eq = line.indexOf('=');
    const key = eq > 0 ? line.slice(0, eq) : '';
    if (!KEY.test(key)) {
      if (/^ps\b/.test(line)) supplyNoise = true;
      continue;
    }
    const value = line.slice(eq + 1);
    records.set(key, [...(records.get(key) ?? []), value]);
    if (key === 'ps' || key.startsWith('ps.')) supplySection.push({ key, value });
  }
  return { records, supplySection, supplyNoise };
}

// A key counts only when it appears exactly once.
const single = (records, key) => {
  const values = records.get(key);
  return values?.length === 1 ? values[0] : undefined;
};

const exitFlag = (raw) => (raw === '0' ? true : raw === '1' ? false : undefined);

// Several exit-status tests that must all pass, such as a file being regular and executable.
function allFlags(records, keys) {
  const flags = keys.map((key) => exitFlag(single(records, key)));
  return flags.includes(undefined) ? undefined : flags.every(Boolean);
}

function toCount(raw, min) {
  if (!CANONICAL_COUNT.test(raw ?? '')) return undefined;
  const value = Number(raw);
  return isCount(min)(value) ? value : undefined;
}

// A count only counts when its source reported exit status 0.
const countFrom = (records, key, rcKey, min) =>
  single(records, rcKey) === '0' ? toCount(single(records, key), min) : undefined;

// ---------- derived facts ----------

// A directory's socket count. Absent means zero sockets. A failed search, a
// contradictory pair or a malformed record leaves it undefined.
function socketCount(records, dir) {
  const rc = single(records, `sock.${dir}.rc`);
  const count = toCount(single(records, `sock.${dir}.n`), 0);
  if (count === undefined) return undefined;
  if (rc === 'absent') return count === 0 ? 0 : undefined;
  return rc === '0' ? count : undefined;
}

function deriveDisplay(records) {
  const counts = ['run', 'x11'].map((dir) => socketCount(records, dir));
  return counts.includes(undefined) ? undefined : counts.some((count) => count > 0);
}

const deriveLid = (records) => /^state:\s+(open|closed)$/.exec(single(records, 'lid') ?? '')?.[1];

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
const SUPPLY = /^([A-Za-z0-9_.:-]+) (type|online|scope) (?:ok ([A-Za-z0-9_.-]+)|(err|absent))$/;

// Returns every supply with its three records, or undefined unless the section
// is exactly one `ps.ls=0`, then only `ps=` records on the grammar, then one
// `ps.end=ok`.
function readSupplies({ supplySection, supplyNoise }) {
  if (supplyNoise || supplySection.length < 2) return undefined;
  const open = supplySection[0];
  const close = supplySection[supplySection.length - 1];
  const body = supplySection.slice(1, -1);
  if (open.key !== 'ps.ls' || open.value !== '0' || close.key !== 'ps.end' || close.value !== 'ok') return undefined;
  if (body.some((entry) => entry.key !== 'ps')) return undefined;
  const supplies = new Map();
  for (const { value: line } of body) {
    const match = SUPPLY.exec(line);
    if (!match) return undefined;
    const [, name, attr, value, status] = match;
    const supply = supplies.get(name) ?? {};
    if (Object.hasOwn(supply, attr)) return undefined;
    supply[attr] = value === undefined ? { status } : { status: 'ok', value };
    supplies.set(name, supply);
  }
  const list = [...supplies.values()];
  return list.every((supply) => supply.type && supply.online && supply.scope) ? list : undefined;
}

const okValue = (record) => (record.status === 'ok' ? record.value : undefined);
const isDeviceScoped = (supply) => okValue(supply.scope) === 'Device';
const badScope = (scope) => scope.status === 'err' || (scope.status === 'ok' && !SUPPLY_SCOPES.has(scope.value));

// Rows run in order and the first match wins, so a yes needs the whole
// inventory to validate first. USB supplies are ignored once their type is
// valid, because they never power the host on their own.
function deriveAc(parsed) {
  const supplies = readSupplies(parsed);
  if (!supplies) return undefined;
  if (supplies.some((supply) => !SUPPLY_TYPES.has(okValue(supply.type)))) return undefined;
  const relevant = supplies.filter((supply) => !okValue(supply.type).startsWith('USB'));
  if (relevant.some((supply) => badScope(supply.scope))) return undefined;
  const mains = relevant.filter((supply) => okValue(supply.type) === 'Mains');
  if (mains.some((supply) => !['0', '1'].includes(okValue(supply.online)))) return undefined;
  if (mains.some((supply) => okValue(supply.online) === '1')) return true;
  const system = relevant.filter((supply) => !isDeviceScoped(supply));
  if (system.some((supply) => okValue(supply.type) === 'Battery')) return false;
  if (system.length === 0 && MAINS_CHASSIS.has(toCount(single(parsed.records, 'chassis'), 0))) return true;
  return undefined;
}

// A regular executable file is true only once `methods` exited 0. A present
// file that did not answer is unknown, because the one-time Allow click may
// still be pending. A missing file is false. Any contradictory pair is unknown.
function deriveArdiaCli(records) {
  const file = allFlags(records, ['ardia.cli.f', 'ardia.cli.x']);
  const ready = single(records, 'ardia.ready.rc');
  if (file === undefined) return undefined;
  if (!file) return ready === 'skip' ? false : undefined;
  return ready === '0' ? true : undefined;
}

const DERIVE = Object.freeze({
  'ardia.running': ({ records }) => exitFlag(single(records, 'pgrep.rc')),
  'ardia.cli': ({ records }) => deriveArdiaCli(records),
  display: ({ records }) => deriveDisplay(records),
  kvm: ({ records }) => allFlags(records, ['kvm.c', 'kvm.r', 'kvm.w']),
  gpu: ({ records }) => exitFlag(single(records, 'gpu.rc')),
  lid: ({ records }) => deriveLid(records),
  ac: (parsed) => deriveAc(parsed),
  cpus: ({ records }) => countFrom(records, 'cpus', 'cpus.rc', 1),
  'mem.total.kib': ({ records }) => countFrom(records, 'mem.total.kib', 'mem.rc', 0),
  'mem.available.kib': ({ records }) => countFrom(records, 'mem.available.kib', 'mem.rc', 0),
});

// A new object per fact, so that no two facts share state.
function makeFact(value, observedAt) {
  return value === undefined ? { value: null, state: 'unknown', observedAt } : { value, state: 'observed', observedAt };
}

/**
 * Derives read-time facts from raw probe records. Missing, malformed or
 * duplicate records read unknown. `receivedAtMs` is the collector clock,
 * because remote clocks are not trusted. It may be passed bare or as
 * `{ receivedAtMs }` and stamps the envelope and every fact.
 */
export function parseObservation(text, options) {
  const receivedAtMs = typeof options === 'number' ? options : options?.receivedAtMs;
  const parsed = readRecords(text);
  const hostname = single(parsed.records, 'hostname');
  const facts = {};
  for (const [name, derive] of Object.entries(DERIVE)) {
    const value = derive(parsed);
    facts[name] = makeFact(FACT_TYPES[name](value) ? value : undefined, receivedAtMs);
  }
  return {
    host: hostname !== undefined && HOST_NAME.test(hostname) ? hostname : null,
    observedAt: receivedAtMs,
    facts,
  };
}

// ---------- placement ----------

function observationProblem(card, observation, nowMs, maxAgeMs) {
  if (!observation) return 'no observation';
  if (!isTime(nowMs)) return 'nowMs is not a safe non-negative integer';
  if (!isTime(maxAgeMs)) return 'maxAgeMs is not a safe non-negative integer';
  if (!isTime(observation.observedAt)) return 'observation observedAt is not a safe non-negative integer';
  if (observation.host !== card.host) {
    return `observation host ${observation.host ?? 'unknown'} does not match card host ${card.host}`;
  }
  const age = nowMs - observation.observedAt;
  if (age >= 0 && age <= maxAgeMs) return null;
  return age < 0 ? 'observation is from the future' : `observation is older than ${maxAgeMs} ms`;
}

// A fact counts only when it is observed, typed and from this exact sample.
// Untyped facts such as container-access never count.
function observedValue(observation, name) {
  const fact = observation.facts?.[name];
  const valid = FACT_TYPES[name];
  if (!valid || fact?.state !== 'observed' || fact.observedAt !== observation.observedAt) return undefined;
  return valid(fact.value) ? fact.value : undefined;
}

function unknownReason(name) {
  if (name === 'container-access') {
    return 'container-access is unknown because the Ardia CLI cannot reach the Work container';
  }
  return `${name} is unknown`;
}

/**
 * Places one task class on one host by R6. Card rows run first, then the
 * envelope and then each required fact. Invalid inputs read unknown and never
 * throw, so one bad host cannot abort a fleet view. Only an unknown task class
 * throws, because that is a programming error.
 */
export function classify({ card, observation, task, nowMs, maxAgeMs = 60000 }) {
  if (!TASK_CLASSES.includes(task)) throw new Error(`unknown task class: ${task}`);
  if (!card) return { state: 'unknown', reason: 'no host card' };
  if (card.denies?.includes(task)) return { state: 'excluded', reason: 'denied by host card' };
  if (!card.accepts?.includes(task)) return { state: 'excluded', reason: 'not accepted by host card' };

  const problem = observationProblem(card, observation, nowMs, maxAgeMs);
  if (problem) return { state: 'unknown', reason: problem };

  const required = REQUIRED_FACTS[task].map((name) => [name, observedValue(observation, name)]);
  const falseFact = required.find(([, value]) => value === false);
  if (falseFact) return { state: 'excluded', reason: `${falseFact[0]} is false` };
  const unknownFact = required.find(([, value]) => value === undefined);
  if (unknownFact) return { state: 'unknown', reason: unknownReason(unknownFact[0]) };
  return { state: 'eligible', reason: 'required facts observed' };
}
