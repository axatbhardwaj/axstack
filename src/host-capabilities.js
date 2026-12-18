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

// One read-only command for fish, bash and sh. It avoids globs, $(...) and
// grouping because their syntax differs across those shells. Each segment
// prints exactly one key=value line or nothing on failure.
export const PROBE = [
  "sed 's/^/hostname=/' /proc/sys/kernel/hostname",
  'pgrep -x ardia >/dev/null 2>&1 && echo ardia.running=yes || echo ardia.running=no',
  `test -x "${ARDIA_CLI}" && echo ardia.cli=yes || echo ardia.cli=no`,
  "find /run/user /tmp/.X11-unix -mindepth 1 -maxdepth 2 -type s -name 'wayland-*' -o -type s -name 'X[0-9]*' 2>/dev/null | awk 'END{print \"display=\" (NR ? \"yes\" : \"no\")}'",
  'test -r /dev/kvm && test -w /dev/kvm && echo kvm=yes || echo kvm=no',
  'test -e /dev/nvidiactl && echo gpu=yes || echo gpu=no',
  "find /proc/acpi/button/lid -mindepth 2 -maxdepth 2 -name state -exec cat '{}' + 2>/dev/null | awk 'NR==1{v=$2} END{print \"lid=\" (v==\"\" ? \"unknown\" : v)}'",
  // ac is yes on any online Mains supply or when no Battery exists, so desktops count as mains powered.
  "test -r /sys/class/power_supply && find -L /sys/class/power_supply -mindepth 2 -maxdepth 2 -name type 2>/dev/null | awk '{d=$0; sub(\"/type$\",\"\",d); t=\"\"; getline t < $0; if (t==\"Battery\") b=1; if (t==\"Mains\") {o=\"\"; getline o < (d \"/online\"); if (o==\"1\") m=1}} END{print \"ac=\" (m || !b ? \"yes\" : \"no\")}' || echo ac=unknown",
  "nproc | sed 's/^/cpus=/'",
  "awk '/^MemTotal:/{print \"mem.total.kib=\" $2} /^MemAvailable:/{print \"mem.available.kib=\" $2}' /proc/meminfo",
].join('; ');

const HOST_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;
const parseBoolean = (raw) => (raw === 'yes' ? true : raw === 'no' ? false : undefined);
const parseCount = (raw) => (/^\d+$/.test(raw) ? Number(raw) : undefined);
const parseLid = (raw) => (raw === 'open' || raw === 'closed' ? raw : undefined);

// Probe keys other than hostname and how each raw value becomes a typed fact.
const FACT_PARSERS = Object.freeze({
  'ardia.running': parseBoolean,
  'ardia.cli': parseBoolean,
  display: parseBoolean,
  kvm: parseBoolean,
  gpu: parseBoolean,
  lid: parseLid,
  ac: parseBoolean,
  cpus: parseCount,
  'mem.total.kib': parseCount,
  'mem.available.kib': parseCount,
});

const UNKNOWN = Object.freeze({ value: null, state: 'unknown' });

function collectValues(text) {
  const values = new Map();
  const duplicates = new Set();
  for (const line of String(text ?? '').split('\n')) {
    const match = /^([a-z][a-z.]*)=(.*)$/.exec(line.replace(/\r$/, ''));
    if (!match) continue;
    const [, key, raw] = match;
    if (values.has(key)) duplicates.add(key);
    values.set(key, raw);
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
  for (const [name, parse] of Object.entries(FACT_PARSERS)) {
    const value = values.has(name) ? parse(values.get(name)) : undefined;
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

  const required = REQUIRED_FACTS[task].map((name) => [name, observation.facts?.[name] ?? UNKNOWN]);
  const falseFact = required.find(([, fact]) => fact.state === 'observed' && fact.value === false);
  if (falseFact) return { state: 'excluded', reason: `${falseFact[0]} is false` };
  // Booleans must be true; counts only need to be observed.
  const unknownFact = required.find(([, fact]) => fact.state !== 'observed' || fact.value === null);
  if (unknownFact) return { state: 'unknown', reason: unknownReason(unknownFact[0]) };
  return { state: 'eligible', reason: 'required facts observed' };
}
