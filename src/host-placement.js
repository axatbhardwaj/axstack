// Host placement rule: places one task class on one host from its host card
// and a read-time observation. Pure with no I/O, because callers own probes
// and clocks. Every answer is `eligible`, `unknown` or `excluded` with a reason.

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

const isBoolean = (value) => value === true || value === false;
const isCount = (min) => (value) => Number.isSafeInteger(value) && value >= min;
const isTime = isCount(0);

// Every observable fact with the type its value must hold. container-access
// is absent on purpose because nothing can observe it today.
export const FACT_TYPES = Object.freeze({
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

const isName = (value) => typeof value === 'string' && value !== '';
const isNameList = (value) => Array.isArray(value) && value.every(isName);

// A card must name its host and list task classes as string arrays, because a
// malformed list could throw or grant a task by accident.
const cardMalformed = (card) => !isName(card.host) || !isNameList(card.accepts) || !isNameList(card.denies);

function observationProblem(card, observation, nowMs, maxAgeMs) {
  if (!observation) return 'no observation';
  if (!isTime(nowMs)) return 'nowMs is not a safe non-negative integer';
  if (!isTime(maxAgeMs)) return 'maxAgeMs is not a safe non-negative integer';
  if (!isTime(observation.observedAt)) return 'observation observedAt is not a safe non-negative integer';
  if (!isName(observation.host)) return 'observation host is unknown';
  if (observation.host !== card.host) {
    return `observation host ${observation.host} does not match card host ${card.host}`;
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
 * Places one task class on one host. Card rows run first, then the envelope
 * and then each required fact. Invalid inputs read unknown and never throw,
 * so one bad host cannot abort a fleet view. Only an unknown task class
 * throws, because that is a programming error.
 */
export function classify({ card, observation, task, nowMs, maxAgeMs = 60000 }) {
  if (!TASK_CLASSES.includes(task)) throw new Error(`unknown task class: ${task}`);
  if (!card) return { state: 'unknown', reason: 'no host card' };
  if (cardMalformed(card)) return { state: 'unknown', reason: 'malformed host card' };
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
