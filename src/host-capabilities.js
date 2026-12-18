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
// backslash, so fish, bash and sh hand /bin/sh identical bytes. `one` accepts
// a file only when it holds exactly one line, so a value never spans lines.
// Supply records are `ps=<name> <attr> ok <value>`, `err` or `absent`, framed
// by `ps.ls=<rc>` and `ps.end=ok`; the listing never follows links.
const SCRIPT = [
  'set -f',
  'o() { printf "%s" "$*"; echo; }',
  'one() { v=; x=; { read -r v && ! read -r x && test -z "$x"; } 2>/dev/null < "$1"; }',
  'one /proc/sys/kernel/hostname && o "hostname=$v"',
  'pgrep -x ardia >/dev/null 2>&1; o "pgrep.rc=$?"',
  `test -x "${ARDIA_CLI}"; o "ardia.cli.rc=$?"`,
  'sock() { n=0; if test -e "$2"; then s=$(find "$2" -mindepth 1 -maxdepth 2 -type s "(" -name "wayland-*" -o -name "X[0-9]*" ")" 2>/dev/null); r=$?; for p in $s; do n=$((n+1)); done; else r=absent; fi; o "sock.$1.rc=$r"; o "sock.$1.n=$n"; }',
  'sock run /run/user',
  'sock x11 /tmp/.X11-unix',
  'test -r /dev/kvm; o "kvm.r=$?"',
  'test -w /dev/kvm; o "kvm.w=$?"',
  'test -e /dev/nvidiactl; o "gpu.rc=$?"',
  'c=0; set +f; for f in /proc/acpi/button/lid/*/state; do if test -e "$f"; then c=$((c+1)); if one "$f"; then o "lid=$v"; else o "lid=err"; fi; fi; done; set -f; test "$c" = 0 && o "lid=absent"',
  'if one /sys/class/dmi/id/chassis_type; then o "chassis=$v"; else o "chassis=err"; fi',
  'o "cpus=$(nproc 2>/dev/null)"',
  'while read -r k n u; do case "$k" in MemTotal:) o "mem.total.kib=$n";; MemAvailable:) o "mem.available.kib=$n";; esac; done < /proc/meminfo',
  'P=/sys/class/power_supply',
  'l=$(ls -1A "$P" 2>/dev/null); o "ps.ls=$?"',
  'for n in $l; do for a in type online scope; do f="$P/$n/$a"; if one "$f"; then o "ps=$n $a ok $v"; elif test -d "$P/$n" && test -x "$P/$n" && ! test -e "$f" && ! test -L "$f"; then o "ps=$n $a absent"; else o "ps=$n $a err"; fi; done; done',
  'o "ps.end=ok"',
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

// Groups lines by key. A line without a valid key is ignored unless it looks
// like a supply record, because then the supply inventory is incomplete.
function readRecords(text) {
  const records = new Map();
  let supplyNoise = false;
  for (const line of String(text ?? '').split('\n')) {
    const eq = line.indexOf('=');
    const key = eq > 0 ? line.slice(0, eq) : '';
    if (!KEY.test(key)) {
      if (/^ps\b/.test(line)) supplyNoise = true;
      continue;
    }
    records.set(key, [...(records.get(key) ?? []), line.slice(eq + 1)]);
  }
  return { records, supplyNoise };
}

// A key counts only when it appears exactly once.
const single = (records, key) => {
  const values = records.get(key);
  return values?.length === 1 ? values[0] : undefined;
};

const exitFlag = (raw) => (raw === '0' ? true : raw === '1' ? false : undefined);

function toCount(raw, min) {
  if (!/^\d+$/.test(raw ?? '')) return undefined;
  const value = Number(raw);
  return isCount(min)(value) ? value : undefined;
}

// ---------- derived facts ----------

function deriveKvm(records) {
  const readable = exitFlag(single(records, 'kvm.r'));
  const writable = exitFlag(single(records, 'kvm.w'));
  return readable === undefined || writable === undefined ? undefined : readable && writable;
}

// Any socket is yes. No socket is no only when every directory was absent or
// searched cleanly, because a failed search proves nothing.
function deriveDisplay(records) {
  const dirs = ['run', 'x11'].map((dir) => ({
    rc: single(records, `sock.${dir}.rc`),
    count: toCount(single(records, `sock.${dir}.n`), 0),
  }));
  if (dirs.some(({ rc, count }) => count === undefined || !/^(\d+|absent)$/.test(rc ?? ''))) return undefined;
  if (dirs.some(({ count }) => count > 0)) return true;
  return dirs.every(({ rc }) => rc === '0' || rc === 'absent') ? false : undefined;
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

// Returns every supply with its three records, or undefined when the frame or any record is off grammar.
function readSupplies(records, supplyNoise) {
  if (supplyNoise || single(records, 'ps.ls') !== '0' || single(records, 'ps.end') !== 'ok') return undefined;
  for (const key of records.keys()) {
    if (key.startsWith('ps.') && key !== 'ps.ls' && key !== 'ps.end') return undefined;
  }
  const supplies = new Map();
  for (const line of records.get('ps') ?? []) {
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

// Rows run in order and the first match wins, so a yes needs the whole inventory to validate first.
function deriveAc(records, supplyNoise) {
  const supplies = readSupplies(records, supplyNoise);
  if (!supplies) return undefined;
  if (supplies.some((supply) => !SUPPLY_TYPES.has(okValue(supply.type)))) return undefined;
  const badScope = (scope) => scope.status === 'err' || (scope.status === 'ok' && !SUPPLY_SCOPES.has(scope.value));
  if (supplies.some((supply) => badScope(supply.scope))) return undefined;
  const mains = supplies.filter((supply) => okValue(supply.type) === 'Mains');
  if (mains.some((supply) => !['0', '1'].includes(okValue(supply.online)))) return undefined;
  if (mains.some((supply) => okValue(supply.online) === '1')) return true;
  if (supplies.some((supply) => okValue(supply.type) === 'Battery' && !isDeviceScoped(supply))) return false;
  const system = supplies.filter((supply) => !isDeviceScoped(supply) && !okValue(supply.type).startsWith('USB'));
  if (system.length === 0 && MAINS_CHASSIS.has(toCount(single(records, 'chassis'), 0))) return true;
  return undefined;
}

const DERIVE = Object.freeze({
  'ardia.running': ({ records }) => exitFlag(single(records, 'pgrep.rc')),
  'ardia.cli': ({ records }) => exitFlag(single(records, 'ardia.cli.rc')),
  display: ({ records }) => deriveDisplay(records),
  kvm: ({ records }) => deriveKvm(records),
  gpu: ({ records }) => exitFlag(single(records, 'gpu.rc')),
  lid: ({ records }) => deriveLid(records),
  ac: ({ records, supplyNoise }) => deriveAc(records, supplyNoise),
  cpus: ({ records }) => toCount(single(records, 'cpus'), 1),
  'mem.total.kib': ({ records }) => toCount(single(records, 'mem.total.kib'), 0),
  'mem.available.kib': ({ records }) => toCount(single(records, 'mem.available.kib'), 0),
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
