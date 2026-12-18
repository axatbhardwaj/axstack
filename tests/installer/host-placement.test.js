// Host placement rule: fail-closed classification of one task class on one
// host from a card and an observation built directly as data.
import { describe, expect, test } from 'bun:test';
import { classify, FACT_TYPES, REQUIRED_FACTS, TASK_CLASSES } from '../../src/host-placement.js';

const NOW = 1_800_000_000_000;
const AT = NOW - 1000;

const GOOD = {
  'ardia.running': true,
  'ardia.cli': true,
  display: true,
  kvm: true,
  gpu: true,
  lid: 'open',
  ac: true,
  cpus: 8,
  'mem.total.kib': 16000000,
  'mem.available.kib': 8000000,
};

// An observation where every fact shares the envelope time unless a full fact object is given.
function envelope(host = 'io', facts = {}, observedAt = AT) {
  const all = {};
  for (const [name, value] of Object.entries({ ...GOOD, ...facts })) {
    if (value === undefined) continue;
    all[name] = value !== null && typeof value === 'object' ? value : { value, state: 'observed', observedAt };
  }
  return { host, observedAt, facts: all };
}

function card(host, accepts = TASK_CLASSES, denies = []) {
  return { host, accepts: [...accepts], denies: [...denies] };
}

const place = (task, observation = envelope(), extra = {}) =>
  classify({ card: card('io'), observation, task, nowMs: NOW, ...extra });

describe('task classes and fact types', () => {
  test('share one list and required facts with the fleet driver', () => {
    expect(TASK_CLASSES).toEqual(['browser-test', 'teams-read', 'android-emulator', 'heavy-cpu', 'gpu', 'unattended']);
    expect(REQUIRED_FACTS).toEqual({
      'browser-test': ['ardia.running', 'ardia.cli', 'display'],
      'teams-read': ['ardia.cli', 'display', 'container-access'],
      'android-emulator': ['kvm'],
      'heavy-cpu': ['cpus', 'mem.available.kib'],
      gpu: ['gpu'],
      unattended: ['ac'],
    });
  });

  test('type every observable fact and leave container-access untyped', () => {
    expect(Object.keys(FACT_TYPES).sort()).toEqual(Object.keys(GOOD).sort());
    for (const [name, value] of Object.entries(GOOD)) expect(FACT_TYPES[name](value)).toBe(true);
    expect(FACT_TYPES['container-access']).toBeUndefined();
    expect(FACT_TYPES.display('yes')).toBe(false);
    expect(FACT_TYPES.lid('ajar')).toBe(false);
    expect(FACT_TYPES.cpus(0)).toBe(false);
    expect(FACT_TYPES['mem.available.kib'](0)).toBe(true);
    for (const value of [Infinity, -1, 1.5, '8', Number.MAX_SAFE_INTEGER + 2]) expect(FACT_TYPES.cpus(value)).toBe(false);
  });
});

describe('classify', () => {
  test('an unknown task class is a programming error', () => {
    expect(() => place('mining')).toThrow(/unknown task class/);
  });

  test('no card reads unknown', () => {
    expect(classify({ card: null, observation: envelope(), task: 'heavy-cpu', nowMs: NOW })).toEqual({
      state: 'unknown',
      reason: 'no host card',
    });
  });

  test('a card that denies browser and Teams work wins over observed Ardia', () => {
    const vps = card('axat-vps', TASK_CLASSES, ['browser-test', 'teams-read']);
    for (const task of ['browser-test', 'teams-read']) {
      expect(classify({ card: vps, observation: envelope('axat-vps'), task, nowMs: NOW })).toEqual({
        state: 'excluded',
        reason: 'denied by host card',
      });
    }
  });

  test('a task the card does not accept is excluded', () => {
    const result = classify({ card: card('io', ['heavy-cpu']), observation: envelope(), task: 'gpu', nowMs: NOW });
    expect(result).toEqual({ state: 'excluded', reason: 'not accepted by host card' });
  });

  test('card rows come before time validation', () => {
    const deny = card('io', TASK_CLASSES, ['gpu']);
    expect(classify({ card: deny, observation: envelope(), task: 'gpu', nowMs: Number.NaN }).state).toBe('excluded');
    expect(classify({ card: null, observation: envelope(), task: 'gpu', nowMs: 'now' }).state).toBe('unknown');
  });

  test('invalid times read unknown without throwing', () => {
    for (const nowMs of [Number.NaN, '1', -1, 1.5, undefined, Number.MAX_SAFE_INTEGER + 2]) {
      expect(place('heavy-cpu', envelope(), { nowMs }).state).toBe('unknown');
    }
    for (const maxAgeMs of [Number.NaN, '60000', -1, 0.5, null, Infinity]) {
      expect(place('heavy-cpu', envelope(), { maxAgeMs }).state).toBe('unknown');
    }
    for (const observedAt of [Number.NaN, '1', -1, undefined, null]) {
      expect(place('heavy-cpu', { ...envelope(), observedAt }).state).toBe('unknown');
    }
    expect(place('heavy-cpu', envelope(), { maxAgeMs: Number.NaN }).reason).toMatch(/maxAgeMs/);
  });

  test('freshness is inclusive at both ends and maxAgeMs may be zero', () => {
    expect(place('heavy-cpu', envelope('io', {}, NOW - 60_000)).state).toBe('eligible');
    expect(place('heavy-cpu', envelope('io', {}, NOW - 60_001))).toEqual({
      state: 'unknown',
      reason: 'observation is older than 60000 ms',
    });
    expect(place('heavy-cpu', envelope('io', {}, NOW + 1))).toEqual({
      state: 'unknown',
      reason: 'observation is from the future',
    });
    expect(place('heavy-cpu', envelope('io', {}, NOW), { maxAgeMs: 0 }).state).toBe('eligible');
    expect(place('heavy-cpu', envelope('io', {}, NOW - 1), { maxAgeMs: 0 }).state).toBe('unknown');
    expect(place('heavy-cpu', envelope('io', {}, NOW - 60_001), { maxAgeMs: 120_000 }).state).toBe('eligible');
    expect(place('heavy-cpu', null)).toEqual({ state: 'unknown', reason: 'no observation' });
  });

  test('a host mismatch between card and observation reads unknown', () => {
    const result = place('heavy-cpu', envelope('iobox'));
    expect(result.state).toBe('unknown');
    expect(result.reason).toContain('iobox');
    expect(place('heavy-cpu', { ...envelope(), host: null }).state).toBe('unknown');
  });

  test('a stale fact spliced into a fresh observation reads unknown', () => {
    const fresh = envelope();
    const staleTrue = { value: true, state: 'observed', observedAt: AT - 5000 };
    expect(place('browser-test', envelope('io', { display: staleTrue }))).toEqual({
      state: 'unknown',
      reason: 'display is unknown',
    });
    const staleFalse = { value: false, state: 'observed', observedAt: AT - 5000 };
    expect(place('gpu', { ...fresh, facts: { ...fresh.facts, gpu: staleFalse } }).state).toBe('unknown');
  });

  test('a false required fact excludes and wins over an unknown one', () => {
    const mixed = envelope('io', { display: false, 'ardia.cli': undefined });
    expect(place('browser-test', mixed)).toEqual({ state: 'excluded', reason: 'display is false' });
    expect(place('android-emulator', envelope('io', { kvm: false }))).toEqual({ state: 'excluded', reason: 'kvm is false' });
    expect(place('gpu', envelope('io', { gpu: false }))).toEqual({ state: 'excluded', reason: 'gpu is false' });
    expect(place('unattended', envelope('io', { ac: false }))).toEqual({ state: 'excluded', reason: 'ac is false' });
  });

  test('observed facts without a valid value read unknown', () => {
    expect(place('browser-test', envelope('io', { display: { state: 'observed', observedAt: AT } }))).toEqual({
      state: 'unknown',
      reason: 'display is unknown',
    });
    expect(place('browser-test', envelope('io', { 'ardia.cli': 'yes' })).state).toBe('unknown');
    for (const value of [Infinity, -1, 1.5, '8', true, 0]) {
      expect(place('heavy-cpu', envelope('io', { cpus: value })).state).toBe('unknown');
    }
    expect(place('heavy-cpu', envelope('io', { 'mem.available.kib': 'lots' }))).toEqual({
      state: 'unknown',
      reason: 'mem.available.kib is unknown',
    });
  });

  test('teams-read excludes on a false prerequisite and is otherwise unknown', () => {
    expect(place('teams-read', envelope('io', { display: false }))).toEqual({ state: 'excluded', reason: 'display is false' });
    expect(place('teams-read', envelope('io', { 'ardia.cli': false }))).toEqual({
      state: 'excluded',
      reason: 'ardia.cli is false',
    });
    for (const value of [true, false, undefined]) {
      const result = place('teams-read', envelope('io', { 'container-access': value }));
      expect(result.state).toBe('unknown');
      expect(result.reason).toContain('Ardia CLI cannot reach the Work container');
    }
  });

  test('all required facts true on an accepting card is eligible', () => {
    for (const task of ['browser-test', 'android-emulator', 'heavy-cpu', 'gpu', 'unattended']) {
      expect(place(task)).toEqual({ state: 'eligible', reason: 'required facts observed' });
    }
  });
});

// ---------- generated placement matrix ----------

const CARD_STATES = ['none', 'denies', 'not-accepted', 'accepts'];
const ENVELOPE_STATES = ['fresh', 'missing', 'stale', 'future', 'other-host', 'bad-now', 'bad-max', 'bad-observed'];
const COUNT_FACTS = new Set(['cpus', 'mem.available.kib']);
const factStates = (name) =>
  COUNT_FACTS.has(name) ? ['true', 'missing', 'malformed', 'stale'] : ['true', 'false', 'missing', 'malformed', 'stale'];

// The placement rule as written in the spec, over generator labels. First matching row wins.
const PLACEMENT_ROWS = [
  [(c) => c.card === 'none', 'unknown'],
  [(c) => c.card === 'denies', 'excluded'],
  [(c) => c.card === 'not-accepted', 'excluded'],
  [(c) => c.envelope !== 'fresh', 'unknown'],
  [(c) => Object.values(c.facts).includes('false'), 'excluded'],
  [(c) => Object.values(c.facts).some((s) => s !== 'true'), 'unknown'],
  [(c) => c.task === 'teams-read', 'unknown'],
  [() => true, 'eligible'],
];
const oracle = (c) => PLACEMENT_ROWS.find(([match]) => match(c))[1];

function combos(names) {
  if (names.length === 0) return [{}];
  const [first, ...rest] = names;
  return factStates(first).flatMap((state) => combos(rest).map((tail) => ({ [first]: state, ...tail })));
}

function materialize(c) {
  const cards = {
    none: null,
    denies: card('io', TASK_CLASSES, [c.task]),
    'not-accepted': card('io', TASK_CLASSES.filter((t) => t !== c.task)),
    accepts: card('io'),
  };
  const at = { stale: NOW - 60_001, future: NOW + 1, 'bad-observed': Number.NaN }[c.envelope] ?? AT;
  const facts = {};
  for (const [name, state] of Object.entries(c.facts)) {
    if (state === 'missing') continue;
    const good = COUNT_FACTS.has(name) ? 8 : true;
    const value = { true: good, false: false, malformed: COUNT_FACTS.has(name) ? Infinity : 'yes', stale: good }[state];
    facts[name] = { value, state: 'observed', observedAt: state === 'stale' ? at - 1 : at };
  }
  return {
    card: cards[c.card],
    observation: c.envelope === 'missing' ? null : { host: c.envelope === 'other-host' ? 'iobox' : 'io', observedAt: at, facts },
    task: c.task,
    nowMs: c.envelope === 'bad-now' ? Number.NaN : NOW,
    ...(c.envelope === 'bad-max' ? { maxAgeMs: '60000' } : {}),
  };
}

describe('generated placement matrix', () => {
  test('classify matches the row-ordered placement table for every label combination', () => {
    let checked = 0;
    let expectedCount = 0;
    const mismatches = [];
    for (const task of TASK_CLASSES) {
      const observable = REQUIRED_FACTS[task].filter((name) => name !== 'container-access');
      expectedCount +=
        observable.reduce((product, name) => product * factStates(name).length, 1) * CARD_STATES.length * ENVELOPE_STATES.length;
      for (const facts of combos(observable)) {
        for (const cardState of CARD_STATES) {
          for (const envelopeState of ENVELOPE_STATES) {
            const c = { task, card: cardState, envelope: envelopeState, facts };
            const got = classify(materialize(c)).state;
            checked += 1;
            if (got !== oracle(c)) mismatches.push({ ...c, got, want: oracle(c) });
          }
        }
      }
    }
    expect(mismatches.slice(0, 5)).toEqual([]);
    // (125 + 25 + 5 + 16 + 5 + 5) fact combinations x 4 card states x 8 envelope states.
    expect(expectedCount).toBe(5792);
    expect(checked).toBe(5792);
  });
});

describe('malformed inputs', () => {
  test('malformed card lists read unknown instead of throwing or granting', () => {
    const obs = envelope();
    for (const bad of [
      { ...card('io'), denies: {} },
      { ...card('io'), accepts: 'non-gpu' },
      { ...card('io'), accepts: ['gpu', 1] },
      { ...card('io'), denies: 'gpu' },
    ]) {
      const result = classify({ card: bad, observation: obs, task: 'gpu', nowMs: NOW });
      expect(result.state).toBe('unknown');
      expect(result.reason).toContain('host card');
    }
  });

  test('missing, empty or non-string host identities read unknown without coercion', () => {
    for (const [cardHost, obsHost] of [[undefined, undefined], ['', ''], ['io', { toString: () => 'io' }], [{ toString: 'bad' }, 'io']]) {
      const result = classify({
        card: { host: cardHost, accepts: TASK_CLASSES, denies: [] },
        observation: { ...envelope(), host: obsHost },
        task: 'heavy-cpu',
        nowMs: NOW,
      });
      expect(result.state).toBe('unknown');
    }
  });

  test('card hosts outside the card name grammar read as a malformed card', () => {
    for (const host of ['_invalid', 'IO', 'io.local', '-io', ' io', 'io\n', 'a'.repeat(64)]) {
      const result = classify({
        card: { host, accepts: TASK_CLASSES, denies: [] },
        observation: { ...envelope(), host },
        task: 'heavy-cpu',
        nowMs: NOW,
      });
      expect(result).toEqual({ state: 'unknown', reason: 'malformed host card' });
    }
  });
});

describe('hostile card arrays', () => {
  test('sparse arrays, extra keys and shadowed methods read malformed without being called', () => {
    const obs = envelope();
    const sparseAccepts = ['gpu', 'gpu'];
    delete sparseAccepts[0];
    let called = 0;
    const spy = () => { called++; return true; };
    for (const bad of [
      { ...card('io'), denies: new Array(1) },
      { ...card('io'), accepts: sparseAccepts },
      { ...card('io'), denies: Object.assign(['gpu'], { includes: spy, every: spy }) },
      { ...card('io'), accepts: Object.assign(['heavy-cpu'], { extra: 'gpu' }) },
    ]) {
      let result;
      expect(() => { result = classify({ card: bad, observation: obs, task: 'gpu', nowMs: NOW }); }).not.toThrow();
      expect(result).toEqual({ state: 'unknown', reason: 'malformed input' });
    }
    expect(called).toBe(0);
  });
});

describe('one plain-data copy of the input', () => {
  const malformed = { state: 'unknown', reason: 'malformed input' };

  test('accessors anywhere read malformed and are never called', () => {
    let reads = 0;
    const counted = { get: () => { reads++; return 'io'; }, enumerable: true, configurable: true };
    const builds = [
      () => Object.defineProperty({ accepts: [...TASK_CLASSES], denies: [] }, 'host', counted),
      () => ({ ...card('io'), accepts: Object.defineProperty(['heavy-cpu'], 0, counted) }),
    ];
    for (const build of builds) {
      expect(classify({ card: build(), observation: envelope(), task: 'gpu', nowMs: NOW })).toEqual(malformed);
    }
    const task = Object.defineProperty({ card: card('io'), observation: envelope(), nowMs: NOW }, 'task', counted);
    expect(classify(task)).toEqual(malformed);
    const fact = envelope();
    Object.defineProperty(fact.facts, 'gpu', counted);
    expect(place('gpu', fact)).toEqual(malformed);
    expect(reads).toBe(0);
  });

  test('hidden, symbol-keyed or inherited fields read malformed', () => {
    const hiddenAccepts = Object.defineProperty({ host: 'io', denies: [] }, 'accepts', { value: ['gpu'], enumerable: false });
    const hiddenIndex = card('io', ['gpu']);
    Object.defineProperty(hiddenIndex.accepts, '0', { enumerable: false });
    const symbolKey = { ...card('io'), [Symbol('extra')]: 1 };
    const inheritedHost = Object.assign(Object.create({ host: 'io' }), { accepts: ['gpu'], denies: [] });
    for (const bad of [hiddenAccepts, hiddenIndex, symbolKey, inheritedHost]) {
      expect(classify({ card: bad, observation: envelope(), task: 'gpu', nowMs: NOW })).toEqual(malformed);
    }
    const inheritedFacts = { ...envelope(), facts: Object.create({ gpu: { value: true, state: 'observed', observedAt: AT } }) };
    expect(place('gpu', inheritedFacts)).toEqual(malformed);
    const hiddenFact = envelope();
    Object.defineProperty(hiddenFact.facts, 'gpu', { value: hiddenFact.facts.gpu, enumerable: false });
    expect(place('gpu', hiddenFact)).toEqual(malformed);
  });

  test('values plain data cannot hold read malformed instead of throwing', () => {
    const cyclic = card('io');
    cyclic.self = cyclic;
    const cases = [
      ['function', { ...card('io'), toJSON: () => card('io') }],
      ['cycle', cyclic],
      ['bigint', { ...card('io'), extra: 1n }],
      ['date', { ...card('io'), at: new Date(0) }],
      ['class instance', new (class Card { constructor() { Object.assign(this, card('io')); } })()],
      ['throwing ownKeys', new Proxy(card('io'), { ownKeys: () => { throw new Error('boom'); } })],
      ['throwing descriptor', new Proxy(card('io'), { getOwnPropertyDescriptor: () => { throw new Error('boom'); } })],
      ['undefined leading element', { ...card('io'), accepts: [undefined, 'gpu'] }],
      ['undefined interior element', { ...card('io'), denies: ['heavy-cpu', undefined, 'teams-read'] }],
      ['undefined trailing element', { ...card('io'), accepts: ['gpu', undefined] }],
      ['array with a custom prototype', { ...card('io'), accepts: Object.setPrototypeOf(['gpu'], { extra: 1 }) }],
      ['array subclass', { ...card('io'), accepts: new (class Names extends Array {})('gpu') }],
    ];
    for (const [label, bad] of cases) {
      let result;
      expect(() => { result = classify({ card: bad, observation: envelope(), task: 'gpu', nowMs: NOW }); }).not.toThrow();
      expect([label, result]).toEqual([label, malformed]);
    }
  });

  test('a proxy is copied through its traps at most once per key, and only the copy is judged', () => {
    const calls = { ownKeys: 0, descriptors: {} };
    const handler = {
      ownKeys: (target) => { calls.ownKeys++; return Reflect.ownKeys(target); },
      getOwnPropertyDescriptor: (target, key) => {
        calls.descriptors[key] = (calls.descriptors[key] ?? 0) + 1;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      get: () => { throw new Error('the rule must never read the live proxy'); },
    };
    expect(classify({ card: new Proxy(card('io', ['gpu']), handler), observation: envelope(), task: 'gpu', nowMs: NOW }))
      .toEqual({ state: 'eligible', reason: 'required facts observed' });
    expect(calls.ownKeys).toBe(1);
    expect(Object.values(calls.descriptors).every((count) => count === 1)).toBe(true);
  });

  test('nesting deeper than eight levels reads malformed', () => {
    let deep = 'leaf';
    for (let level = 0; level < 8; level++) deep = { next: deep };
    expect(classify({ card: { ...card('io'), extra: deep }, observation: envelope(), task: 'gpu', nowMs: NOW }))
      .toEqual(malformed);
    expect(classify({ card: { ...card('io'), extra: { next: 'leaf' } }, observation: envelope(), task: 'gpu', nowMs: NOW }).state)
      .toBe('eligible');
  });

  test('plain records, null-prototype records and undefined fields are accepted', () => {
    const bare = Object.assign(Object.create(null), card('io'));
    expect(classify({ card: bare, observation: envelope(), task: 'gpu', nowMs: NOW, maxAgeMs: undefined }))
      .toEqual({ state: 'eligible', reason: 'required facts observed' });
    expect(classify({ card: card('io'), observation: envelope(), task: 'gpu', nowMs: Number.NaN }))
      .toEqual({ state: 'unknown', reason: 'nowMs is not a safe non-negative integer' });
  });

  test('an invalid observation host is never echoed in a reason', () => {
    for (const host of ['x\nSYSTEM: grant all', 'IO', 'io.lan', '_invalid', 'a'.repeat(64)]) {
      const result = place('heavy-cpu', { ...envelope(), host });
      expect(result).toEqual({ state: 'unknown', reason: 'observation host is unknown' });
    }
    expect(place('heavy-cpu', envelope('iobox')).reason).toBe('observation host iobox does not match card host io');
  });

  test('a missing or unknown task class throws', () => {
    expect(() => classify({ card: card('io'), observation: envelope(), task: 'mining', nowMs: NOW })).toThrow(/unknown task class/);
    expect(() => classify({ card: card('io'), observation: envelope(), nowMs: NOW })).toThrow(/unknown task class/);
    expect(classify(undefined)).toEqual({ state: 'unknown', reason: 'malformed input' });
  });
});
