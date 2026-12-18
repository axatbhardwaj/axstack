// Host placement rule: places one task class on one host from its host card
// and a read-time observation. Pure with no I/O, because callers own probes
// and clocks. Every answer is `eligible`, `unknown` or `excluded` with a reason.

// Card hosts share one name grammar with host card files, so that the two cannot drift.
import { validHostname } from './context-hosts.js';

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
const isObject = (value) => typeof value === 'object' && value !== null;

// Raised when an input is not plain data, so the caller can answer unknown.
class Malformed extends Error {}

// Reads one own data property, refusing accessors, because a getter could
// answer differently on each read or throw. Inherited properties read as
// missing, because plain data carries its fields on the object itself.
function own(object, key) {
  if (!isObject(object)) throw new Malformed();
  const descriptor = Reflect.getOwnPropertyDescriptor(object, key);
  if (descriptor === undefined) return undefined;
  if (!('value' in descriptor)) throw new Malformed();
  return descriptor.value;
}

// Copies a list of names into a fresh array. Its own keys must be exactly the
// indexes and `length`, because hidden methods, symbols or holes must not
// grant or throw. Arrays list index keys first and `length` next, so the
// count and the position of `length` prove there is nothing else.
function nameList(value) {
  if (!Array.isArray(value)) throw new Malformed();
  const length = own(value, 'length');
  const keys = Reflect.ownKeys(value);
  if (keys.length !== length + 1 || keys[length] !== 'length') throw new Malformed();
  const names = [];
  for (let index = 0; index < length; index++) {
    const name = own(value, index);
    if (!isName(name)) throw new Malformed();
    names.push(name);
  }
  return names;
}

// A card must name its host in the card name grammar and list task classes as
// string arrays, because a reserved name like _invalid must never pass as a
// real host and a malformed list could throw or grant a task by accident.
function readCard(card) {
  const host = own(card, 'host');
  const accepts = nameList(own(card, 'accepts'));
  const denies = nameList(own(card, 'denies'));
  if (validHostname(host) === null) throw new Malformed();
  return { host, accepts, denies };
}

// A fact's value when it is an own observed fact, typed and from this exact
// sample. Untyped facts such as container-access are never read.
function readFact(facts, name, observedAt) {
  const valid = FACT_TYPES[name];
  if (!valid || facts === undefined) return undefined;
  const fact = own(facts, name);
  if (!isObject(fact)) return undefined;
  const state = own(fact, 'state');
  const value = own(fact, 'value');
  const at = own(fact, 'observedAt');
  return state === 'observed' && at === observedAt && valid(value) ? value : undefined;
}

// The observation's own fields and the required facts, each read once.
function readObservation(observation, names) {
  const host = own(observation, 'host');
  const observedAt = own(observation, 'observedAt');
  const facts = own(observation, 'facts');
  if (facts !== undefined && !isObject(facts)) throw new Malformed();
  const values = names.map((name) => [name, readFact(facts, name, observedAt)]);
  return { host, observedAt, values };
}

function observationProblem(card, observation, nowMs, maxAgeMs) {
  if (!isTime(nowMs)) return 'nowMs is not a safe non-negative integer';
  if (!isTime(maxAgeMs)) return 'maxAgeMs is not a safe non-negative integer';
  if (!isTime(observation.observedAt)) return 'observation observedAt is not a safe non-negative integer';
  // Only a host in the card grammar may reach a reason, because remote text must never be echoed.
  if (validHostname(observation.host) === null) return 'observation host is unknown';
  if (observation.host !== card.host) {
    return `observation host ${observation.host} does not match card host ${card.host}`;
  }
  const age = nowMs - observation.observedAt;
  if (age >= 0 && age <= maxAgeMs) return null;
  return age < 0 ? 'observation is from the future' : `observation is older than ${maxAgeMs} ms`;
}

function unknownReason(name) {
  if (name === 'container-access') {
    return 'container-access is unknown because the Ardia CLI cannot reach the Work container';
  }
  return `${name} is unknown`;
}

// Runs one reader and turns any malformed input into the fallback.
function attempt(read, fallback = null) {
  try {
    return read();
  } catch {
    return fallback;
  }
}

// Marks a task that could not be read, so that malformed input is told apart from an unknown class.
const UNREADABLE = Symbol('unreadable task');

/**
 * Places one task class on one host from plain data, such as parser output or
 * JSON. Every input property is read once into a local value and only those
 * values are checked, so getters and prototypes cannot change an answer.
 * Card rows run first, then the envelope and then each required fact. Invalid
 * inputs read unknown and never throw, so one bad host cannot abort a fleet
 * view. Only a missing or unknown task class throws, because that is a programming error.
 */
export function classify(input) {
  const task = attempt(() => own(input, 'task'), UNREADABLE);
  if (task === UNREADABLE) return { state: 'unknown', reason: 'malformed input' };
  if (!TASK_CLASSES.includes(task)) throw new Error(`unknown task class: ${task}`);
  const fields = attempt(() => ({
    card: own(input, 'card'),
    observation: own(input, 'observation'),
    nowMs: own(input, 'nowMs'),
    maxAgeMs: own(input, 'maxAgeMs'),
  }));
  if (!fields) return { state: 'unknown', reason: 'malformed input' };
  if (fields.card === undefined || fields.card === null) return { state: 'unknown', reason: 'no host card' };
  const card = attempt(() => readCard(fields.card));
  if (!card) return { state: 'unknown', reason: 'malformed host card' };
  if (card.denies.includes(task)) return { state: 'excluded', reason: 'denied by host card' };
  if (!card.accepts.includes(task)) return { state: 'excluded', reason: 'not accepted by host card' };

  if (fields.observation === undefined || fields.observation === null) return { state: 'unknown', reason: 'no observation' };
  const observation = attempt(() => readObservation(fields.observation, REQUIRED_FACTS[task]));
  if (!observation) return { state: 'unknown', reason: 'malformed observation' };
  const maxAgeMs = fields.maxAgeMs === undefined ? 60000 : fields.maxAgeMs;
  const problem = observationProblem(card, observation, fields.nowMs, maxAgeMs);
  if (problem) return { state: 'unknown', reason: problem };

  const falseFact = observation.values.find(([, value]) => value === false);
  if (falseFact) return { state: 'excluded', reason: `${falseFact[0]} is false` };
  const unknownFact = observation.values.find(([, value]) => value === undefined);
  if (unknownFact) return { state: 'unknown', reason: unknownReason(unknownFact[0]) };
  return { state: 'eligible', reason: 'required facts observed' };
}
