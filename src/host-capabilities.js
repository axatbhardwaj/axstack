// Capability contract: a read-only host probe, its parser and fail-closed
// placement. Pure module with no I/O, because callers own SSH and clocks.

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

// One read-only command for fish, bash and sh. Top-level segments avoid globs,
// $(...) and grouping because their syntax differs across those shells; a
// segment that needs exit statuses runs its own /bin/sh. Each segment prints
// exactly one key=value line, or nothing, and reports unknown when collection
// fails, because a failed read is not an observed absence.
export const PROBE = [
  "sed 's/^/hostname=/' /proc/sys/kernel/hostname",
  // pgrep exits 0 on a match and 1 on none; any other status is a failure.
  "/bin/sh -c 'pgrep -x ardia >/dev/null 2>&1; echo $?' | awk '{v = ($1 == \"0\") ? \"yes\" : ($1 == \"1\") ? \"no\" : \"unknown\"} END {print \"ardia.running=\" (NR == 1 ? v : \"unknown\")}'",
  `test -x "${ARDIA_CLI}" && echo ardia.cli=yes || echo ardia.cli=no`,
  // A missing socket directory is absence; a failed find without a socket is unknown.
  "/bin/sh -c 'for d in /run/user /tmp/.X11-unix; do if test -e \"$d\"; then find \"$d\" -mindepth 1 -maxdepth 2 -type s -name \"wayland-*\" -o -type s -name \"X[0-9]*\" 2>/dev/null || echo failed; fi; done; echo done' | awk '$0 == \"done\" {d = 1; next} substr($0, 1, 1) == \"/\" {s = 1; next} {f = 1} END {print \"display=\" (s ? \"yes\" : (f || !d) ? \"unknown\" : \"no\")}'",
  'test -r /dev/kvm && test -w /dev/kvm && echo kvm=yes || echo kvm=no',
  'test -e /dev/nvidiactl && echo gpu=yes || echo gpu=no',
  "find /proc/acpi/button/lid -mindepth 2 -maxdepth 2 -name state -exec cat '{}' + 2>/dev/null | awk 'NR==1{v=$2} END{print \"lid=\" (v==\"\" ? \"unknown\" : v)}'",
  // ac is yes on an online Mains supply or when no Battery exists, so desktops count as mains powered.
  // It needs find to finish cleanly and every type and Mains online read to validate, else unknown.
  "/bin/sh -c 'find -L /sys/class/power_supply -mindepth 2 -maxdepth 2 -name type && echo done' 2>/dev/null | awk '$0 == \"done\" {d = 1; next} {t = \"\"; if ((getline t < $0) != 1 || t == \"\") {bad = 1; next} close($0); if (t == \"Battery\") b = 1; if (t == \"Mains\") {f = substr($0, 1, length($0) - 4) \"online\"; o = \"\"; if ((getline o < f) != 1 || (o != \"0\" && o != \"1\")) bad = 1; else if (o == \"1\") m = 1; close(f)}} END {print \"ac=\" ((bad || !d) ? \"unknown\" : (m || !b) ? \"yes\" : \"no\")}'",
  "nproc | sed 's/^/cpus=/'",
  "awk '/^MemTotal:/{print \"mem.total.kib=\" $2} /^MemAvailable:/{print \"mem.available.kib=\" $2}' /proc/meminfo",
].join('; ');

const HOST_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;
const isBoolean = (value) => value === true || value === false;
const isCount = (min) => (value) => Number.isSafeInteger(value) && value >= min;
const isLid = (value) => value === 'open' || value === 'closed';
const BOOLEAN_WORDS = { yes: true, no: false };

// Probe keys other than hostname with the value type each must hold.
// container-access is absent on purpose because nothing can observe it today.
const FACT_TYPES = Object.freeze({
  'ardia.running': isBoolean,
  'ardia.cli': isBoolean,
  display: isBoolean,
  kvm: isBoolean,
  gpu: isBoolean,
  lid: isLid,
  ac: isBoolean,
  cpus: isCount(1),
  'mem.total.kib': isCount(0),
  'mem.available.kib': isCount(0),
});

function parseValue(name, raw) {
  const valid = FACT_TYPES[name];
  let value = raw;
  if (valid === isBoolean) value = Object.hasOwn(BOOLEAN_WORDS, raw) ? BOOLEAN_WORDS[raw] : undefined;
  else if (valid !== isLid) value = /^\d+$/.test(raw) ? Number(raw) : undefined;
  return valid(value) ? value : undefined;
}

const UNKNOWN = Object.freeze({ value: null, state: 'unknown' });

function collectValues(text) {
  const values = new Map();
  const duplicates = new Set();
  for (const line of String(text ?? '').split('\n')) {
    // Find the key before judging the value, so a malformed duplicate still counts as a duplicate.
    const key = /^([a-z][a-z.]*)=/.exec(line)?.[1];
    if (!key) continue;
    if (values.has(key)) duplicates.add(key);
    values.set(key, line.slice(key.length + 1).replace(/\r$/, ''));
  }
  for (const key of duplicates) values.delete(key);
  return values;
}

/**
 * Parses probe output into read-time facts. Missing, malformed or duplicate
 * keys read unknown. `receivedAtMs` is the collector clock, because remote
 * clocks are not trusted. It may be passed bare or as `{ receivedAtMs }`.
 */
export function parseObservation(text, options) {
  const receivedAtMs = typeof options === 'number' ? options : options?.receivedAtMs;
  const values = collectValues(text);
  const hostname = values.get('hostname');
  const facts = {};
  for (const name of Object.keys(FACT_TYPES)) {
    const value = values.has(name) ? parseValue(name, values.get(name)) : undefined;
    facts[name] = value === undefined ? UNKNOWN : { value, state: 'observed' };
  }
  return {
    host: hostname !== undefined && HOST_NAME.test(hostname) ? hostname : null,
    observedAt: receivedAtMs,
    facts,
  };
}

function observationProblem(card, observation, nowMs, maxAgeMs) {
  if (!observation) return 'no observation';
  if (observation.host !== card.host) {
    return `observation host ${observation.host ?? 'unknown'} does not match card host ${card.host}`;
  }
  const age = nowMs - observation.observedAt;
  if (!Number.isFinite(age)) return 'observation has no receive time';
  if (age < 0) return 'observation is from the future';
  if (age > maxAgeMs) return `observation is older than ${maxAgeMs} ms`;
  return null;
}

// Returns a fact's value only when it is observed and of its declared type.
// Facts without a declared type, such as container-access, never count as observed.
function observedValue(observation, name) {
  const fact = observation.facts?.[name];
  const valid = FACT_TYPES[name];
  if (!valid || fact?.state !== 'observed' || !valid(fact.value)) return undefined;
  return fact.value;
}

function unknownReason(name) {
  if (name === 'container-access') {
    return 'container-access is unknown because the Ardia CLI cannot reach the Work container';
  }
  return `${name} is unknown`;
}

/**
 * Places one task class on one host. Card denies win over every observation.
 * Anything not positively observed reads unknown or excluded, never eligible.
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
