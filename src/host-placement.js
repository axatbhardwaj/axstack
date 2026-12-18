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
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

// One own field of a copied record, or undefined. Own fields are the data, so
// inherited names such as constructor never read as fields.
const field = (record, key) => (isRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined);

// A list of names, or null. Copied arrays are dense, so every element is checked.
const nameList = (value) => (Array.isArray(value) && value.every(isName) ? value : null);

// A card must name its host in the card name grammar and list task classes as
// string arrays, because a reserved name like _invalid must never pass as a
// real host and a malformed list could grant a task by accident.
function readCard(card) {
  const host = field(card, 'host');
  const accepts = nameList(field(card, 'accepts'));
  const denies = nameList(field(card, 'denies'));
  return validHostname(host) !== null && accepts && denies ? { host, accepts, denies } : null;
}

// A fact's value when it is an observed fact, typed and from this exact
// sample. Untyped facts such as container-access are never read.
function readFact(facts, name, observedAt) {
  const valid = FACT_TYPES[name];
  const fact = field(facts, name);
  if (!valid || !isRecord(fact)) return undefined;
  const value = field(fact, 'value');
  return field(fact, 'state') === 'observed' && field(fact, 'observedAt') === observedAt && valid(value) ? value : undefined;
}

// The observation's fields and the required facts, or null when malformed.
function readObservation(observation, names) {
  const facts = field(observation, 'facts');
  if (!isRecord(observation) || (facts !== undefined && !isRecord(facts))) return null;
  const observedAt = field(observation, 'observedAt');
  const values = names.map((name) => [name, readFact(facts, name, observedAt)]);
  return { host: field(observation, 'host'), observedAt, values };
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

// Raised when the input is not plain data, so that classify can answer unknown.
class Malformed extends Error {}

const PLAIN_DEPTH = 8;

// Copies plain data once and refuses everything else, so the rule never touches
// a live object. Plain data is null, booleans, strings, numbers, records whose
// prototype is Object.prototype or null and dense arrays whose prototype is
// Array.prototype, holding only own enumerable string-keyed data properties.
// Accessors, symbols, hidden or inherited fields, holes, undefined elements,
// functions and deeper nesting are malformed, so a getter is never called and
// no field can answer differently on a later read. Undefined record fields
// read as absent. A proxy cannot be detected within this runtime contract, so
// its ownKeys and getOwnPropertyDescriptor traps run at most once per key and
// only the copy they report is judged.
function plain(value, depth = 0) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value !== 'object' || depth >= PLAIN_DEPTH) throw new Malformed();
  const keys = Reflect.ownKeys(value);
  const array = Array.isArray(value);
  const proto = Reflect.getPrototypeOf(value);
  if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) throw new Malformed();
  const copy = array ? [] : {};
  for (const key of keys) {
    if (typeof key !== 'string') throw new Malformed();
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) throw new Malformed();
    if (array && key === 'length') continue;
    if (!descriptor.enumerable) throw new Malformed();
    if (descriptor.value === undefined) {
      if (array) throw new Malformed();
      continue;
    }
    Object.defineProperty(copy, key, { value: plain(descriptor.value, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  if (array) {
    const length = Reflect.getOwnPropertyDescriptor(value, 'length')?.value;
    const indexes = keys.filter((key) => key !== 'length');
    if (indexes.some((key, index) => key !== String(index)) || copy.length !== length) throw new Malformed();
  }
  return copy;
}

/**
 * Places one task class on one host. The input is copied once as plain data
 * (see plain), and the rule reads only that copy. Card rows run first, then the
 * envelope and then each required fact. Input that is not plain data reads
 * unknown and never throws, so one bad host cannot abort a fleet view. Only a
 * missing or unknown task class throws, because that is a programming error.
 */
export function classify(input) {
  let data;
  try {
    data = plain(input);
  } catch {
    return { state: 'unknown', reason: 'malformed input' };
  }
  const task = field(data, 'task');
  if (!TASK_CLASSES.includes(task)) throw new Error(`unknown task class: ${task}`);
  const cardValue = field(data, 'card');
  if (cardValue === undefined || cardValue === null) return { state: 'unknown', reason: 'no host card' };
  const card = readCard(cardValue);
  if (!card) return { state: 'unknown', reason: 'malformed host card' };
  if (card.denies.includes(task)) return { state: 'excluded', reason: 'denied by host card' };
  if (!card.accepts.includes(task)) return { state: 'excluded', reason: 'not accepted by host card' };

  const observationValue = field(data, 'observation');
  if (observationValue === undefined || observationValue === null) return { state: 'unknown', reason: 'no observation' };
  const observation = readObservation(observationValue, REQUIRED_FACTS[task]);
  if (!observation) return { state: 'unknown', reason: 'malformed observation' };
  // Only an absent maxAgeMs takes the default, because null, NaN or Infinity must not widen it.
  const maxAgeMs = Object.hasOwn(data, 'maxAgeMs') ? data.maxAgeMs : 60000;
  const problem = observationProblem(card, observation, field(data, 'nowMs'), maxAgeMs);
  if (problem) return { state: 'unknown', reason: problem };

  const falseFact = observation.values.find(([, value]) => value === false);
  if (falseFact) return { state: 'excluded', reason: `${falseFact[0]} is false` };
  const unknownFact = observation.values.find(([, value]) => value === undefined);
  if (unknownFact) return { state: 'unknown', reason: unknownReason(unknownFact[0]) };
  return { state: 'eligible', reason: 'required facts observed' };
}
