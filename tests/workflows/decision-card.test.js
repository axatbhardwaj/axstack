import { expect, test } from 'bun:test';
import { OWNER_HOLD_CODES as FLEET_OWNER_HOLD_CODES } from '../../skills/axstack/scripts/fleet.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/decision-card.js`;
const options = [
  { label: 'Wait a day', recommended: false, downside: 'Delays the merge by a day' },
  { label: 'Approve as drafted', recommended: true, downside: 'Ships without a second read' },
];
const hold = (over = {}) => ({
  runId: 'run-1', threadLink: 't3-thread://env-1/thread-1', code: 'consent', owner: 'owner-a',
  action: 'Post the release note', options, independentWorkOpen: false, ...over,
});

function run(args, stdin) {
  const result = Bun.spawnSync([process.execPath, script, ...args], {
    stdin: Buffer.from(typeof stdin === 'string' ? stdin : JSON.stringify(stdin)),
  });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}
const batch = (holds, ...extra) => run(['batch', '--input', '-', ...extra], { holds });
const json = (holds) => {
  const result = batch(holds, '--json');
  return { code: result.code, ...JSON.parse(result.out) };
};
const state = (out, name) => out.terms.find((t) => t.term === name)?.state;

const mixed = [
  hold(),
  hold({ runId: 'run-2', code: 'credential', action: 'Rotate the deploy key' }),
  hold({ runId: 'run-3', code: 'review', action: 'Rerun the flaky check' }),
  hold({ runId: 'run-3', code: 'irreversible', action: 'Delete the old bucket' }),
  hold({ runId: 'run-4', code: 'Consent', action: 'Rebase onto main' }),
];

test('three owner holds in give one card out; automatable codes never reach it', () => {
  const out = json(mixed);
  expect(out.code).toBe(2);
  expect(out.cards).toHaveLength(1);
  expect(out.cards[0].owner).toBe('owner-a');
  expect(out.cards[0].items.map((i) => [i.number, i.code, i.action])).toEqual([
    [1, 'consent', 'Post the release note'],
    [2, 'credential', 'Rotate the deploy key'],
    [3, 'irreversible', 'Delete the old bucket'],
  ]);
  expect(out.automatable.map((h) => [h.code, h.action])).toEqual([
    ['review', 'Rerun the flaky check'],
    ['Consent', 'Rebase onto main'],
  ]);
  const text = batch(mixed).out;
  for (const action of ['Rerun the flaky check', 'Rebase onto main']) {
    expect(text.slice(0, text.indexOf('automatable'))).not.toContain(action);
  }
});

test('JSON carries the fixed term order and never grants authority', () => {
  const out = json(mixed);
  expect(out).toMatchObject({ schemaVersion: 1, tool: 'decision-card', mode: 'batch', grantsAuthority: false });
  expect(out.terms.map((t) => t.term)).toEqual(['duplicates', 'options', 'automatable', 'owner']);
  expect(out.terms.map((t) => t.state)).toEqual(['pass', 'pass', 'fail', 'fail']);
  expect(out.terms.every((t) => typeof t.evidence === 'string')).toBe(true);
});

test('one card per owner, owners and items in input order', () => {
  const out = json([hold({ owner: 'owner-b' }), hold({ runId: 'run-2' }), hold({ runId: 'run-3', owner: 'owner-b' })]);
  expect(out.cards.map((c) => [c.owner, c.items.map((i) => i.runId)])).toEqual([
    ['owner-b', ['run-1', 'run-3']],
    ['owner-a', ['run-2']],
  ]);
});

test('the card text is numbered with the Recommended option first and every downside', () => {
  const extra = { label: 'Edit first', recommended: false, downside: 'Needs another draft' };
  const result = batch([hold({ options: [...options, extra] })]);
  expect(result.code).toBe(2);
  expect(result.out).toBe([
    'Decision card for owner-a',
    '1. Post the release note [consent, run-1, t3-thread://env-1/thread-1]',
    '   a. Approve as drafted (Recommended). Downside: Ships without a second read',
    '   b. Wait a day. Downside: Delays the merge by a day',
    '   c. Edit first. Downside: Needs another draft',
    '',
  ].join('\n'));
});

test('automatable holds are listed in text, not carded', () => {
  const result = batch([hold({ code: 'review', options: [] })]);
  expect(result).toMatchObject({ code: 2, out: 'automatable review:owner-a run-1: Post the release note\n' });
});

test('no holds pass with no card', () => {
  const out = json([]);
  expect(out).toMatchObject({ code: 0, cards: [], automatable: [], deferred: [] });
  expect(out.terms.map((t) => t.state)).toEqual(['pass', 'n/a', 'pass', 'pass']);
});

test('owner hold codes are pinned to consent, credential and irreversible', async () => {
  const { OWNER_HOLD_CODES } = await import(script);
  expect(OWNER_HOLD_CODES).toEqual(['consent', 'credential', 'irreversible']);
  expect(Object.isFrozen(OWNER_HOLD_CODES)).toBe(true);
  // The same constant fleet.js exports, so that the two lists cannot drift.
  expect(OWNER_HOLD_CODES).toEqual(FLEET_OWNER_HOLD_CODES);
  expect(OWNER_HOLD_CODES).toBe(FLEET_OWNER_HOLD_CODES);
  for (const code of OWNER_HOLD_CODES) expect(json([hold({ code })]).cards).toHaveLength(1);
  for (const code of ['Consent', 'CREDENTIAL', 'credentials', 'irreversible-ish', 'review', 'ci-retry']) {
    const out = json([hold({ code })]);
    expect(out.cards).toEqual([]);
    expect(out.automatable).toHaveLength(1);
  }
});

for (const [why, args, stdin] of [
  ['non-JSON input', ['batch', '--input', '-'], 'not json'],
  ['missing holds', ['batch', '--input', '-'], {}],
  ['an unknown input key', ['batch', '--input', '-'], { holds: [], extra: 1 }],
  ['an unknown hold key', ['batch', '--input', '-'], { holds: [hold({ grant: true })] }],
  ['a hold without runId', ['batch', '--input', '-'], { holds: [hold({ runId: '' })] }],
  ['a code with a space', ['batch', '--input', '-'], { holds: [hold({ code: 'consent ' })] }],
  ['a multi-line action', ['batch', '--input', '-'], { holds: [hold({ action: 'a\nb' })] }],
  ...[
    ['action', 'U+2028', 'Post\u2028forged'],
    ['action', 'U+2029', 'Post\u2029forged'],
    ['action', 'NEL', 'Post\u0085forged'],
    ['action', 'ESC', 'Post\u001b[2J'],
    ['action', 'zero-width only', '\u200b'],
    ['owner', 'NUL', 'owner\u0000-a'],
    ['runId', 'ESC', 'run\u001b-1'],
    ['threadLink', 'zero-width only', '\u2060'],
    ['code', 'ESC', 'review\u001b[2J'],
    ['code', 'NEL', 'con\u0085sent'],
    ['code', 'zero-width only', '\u200b'],
    ['action', 'lone U+FE0F', '\ufe0f'],
    ['action', 'lone U+034F', '\u034f'],
    ['owner', 'lone U+FE0F', '\ufe0f'],
    ['threadLink', 'U+3164 filler', '\u3164'],
  ].map(([key, what, value]) => [`${what} in ${key}`, ['batch', '--input', '-'], { holds: [hold({ [key]: value })] }]),
  ['a non-boolean independentWorkOpen', ['batch', '--input', '-'], { holds: [hold({ independentWorkOpen: 'no' })] }],
  ['options that are not objects', ['batch', '--input', '-'], { holds: [hold({ options: ['yes'] })] }],
  ...[
    ['carded', {}],
    ['deferred', { independentWorkOpen: true }],
    ['automatable', { code: 'review' }],
  ].map(([where, over]) => [
    `an unknown option key on the ${where} hold`,
    ['batch', '--input', '-'],
    { holds: [hold({ ...over, options: [{ ...options[1], grant: true }] })] },
  ]),
  ['an unknown flag', ['batch', '--input', '-', '--grant'], { holds: [] }],
  ['a missing --input', ['batch'], { holds: [] }],
  ['an unknown mode', ['card', '--input', '-'], { holds: [] }],
]) {
  test(`${why} exits 1`, () => {
    const result = run(args, stdin);
    expect(result.code).toBe(1);
    expect(result.err).toStartWith('decision-card: ');
  });
}

test('--help documents the mode, flags, schema, freshness, effects and authority', () => {
  for (const args of [['--help'], ['batch', '--help']]) {
    const result = run(args, '');
    expect(result.code).toBe(0);
    for (const word of ['batch', '--input', '--json', 'runId', 'threadLink', 'independentWorkOpen', 'recommended',
      'downside', 'consent', 'credential', 'irreversible', 'automatable', 'deferred', 'Freshness', 'Side effects',
      'Exit codes', 'never grants authority']) {
      expect(result.out).toContain(word);
    }
  }
});

test('a hold whose run still lists open independent work is deferred, not carded', () => {
  const out = json([
    hold({ independentWorkOpen: true }),
    hold({ action: 'Rotate the deploy key', code: 'credential' }),
    hold({ runId: 'run-2', action: 'Delete the old bucket', code: 'irreversible' }),
  ]);
  expect(out.code).toBe(2);
  expect(out.deferred.map((h) => [h.runId, h.action])).toEqual([
    ['run-1', 'Post the release note'],
    ['run-1', 'Rotate the deploy key'],
  ]);
  expect(out.cards.map((c) => c.items.map((i) => i.runId))).toEqual([['run-2']]);
});

test('only deferred holds post no card and pass', () => {
  const out = json([hold({ independentWorkOpen: true, options: [] })]);
  expect(out).toMatchObject({ code: 0, cards: [] });
  expect(out.deferred).toHaveLength(1);
  expect(out.terms.map((t) => t.state)).toEqual(['pass', 'n/a', 'pass', 'pass']);
  expect(batch([hold({ independentWorkOpen: true })]).out).toBe('deferred consent:owner-a run-1: Post the release note\n');
});

test('duplicate holds by action and run collapse', () => {
  const out = json([hold(), hold({ runId: 'run-2' }), hold(), hold({ independentWorkOpen: false })]);
  expect(out.code).toBe(2);
  expect(out.cards[0].items.map((i) => i.runId)).toEqual(['run-1', 'run-2']);
  expect(out.terms[0]).toMatchObject({ term: 'duplicates', state: 'pass', evidence: '2 collapsed' });
});

test('a duplicate that reports open independent work still defers its run', () => {
  const out = json([hold(), hold({ independentWorkOpen: true })]);
  expect(out.cards).toEqual([]);
  expect(out.deferred).toHaveLength(1);
});

test('conflicting duplicates are unknown and post no card', () => {
  const out = json([hold(), hold({ owner: 'owner-b' }), hold({ runId: 'run-2' })]);
  expect(out).toMatchObject({ code: 2, cards: null });
  expect(state(out, 'duplicates')).toBe('unknown');
  expect(out.terms[0].evidence).toContain('run-1');
});

const incomplete = (over) => ({ label: 'Approve', recommended: true, downside: 'Ships today', ...over });
for (const [why, opts] of [
  ['no options', []],
  ['no recommended option', [incomplete({ recommended: false })]],
  ['two recommended options', [incomplete(), incomplete({ label: 'Other' })]],
  ['a recommended flag that is not boolean', [incomplete({ recommended: 'yes' })]],
  ['a missing downside', [incomplete({ downside: undefined })]],
  ['an empty downside', [incomplete({ downside: ' ' })]],
  ['a downside on another option missing', [incomplete(), { label: 'Wait', recommended: false }]],
  ['an empty label', [incomplete({ label: '' })]],
  ['an invisible NUL downside', [incomplete({ downside: '\u0000' })]],
  ['a zero-width downside', [incomplete({ downside: '\u200b' })]],
  ['a NEL in a downside', [incomplete({ downside: 'Ships\u0085today' })]],
  ['a zero-width label', [incomplete({ label: '\u200b \u2060' })]],
  ['a U+2028 in a label', [incomplete({ label: 'Approve\u2028forged' })]],
  ['an ESC in a label', [incomplete({ label: 'Approve\u001b[2J' })]],
  ['a lone U+FE0F label', [incomplete({ label: '\ufe0f' })]],
  ['a lone U+034F label', [incomplete({ label: '\u034f' })]],
  ['a lone U+FE0F downside', [incomplete({ downside: '\ufe0f' })]],
  ['a lone U+034F downside', [incomplete({ downside: '\u034f' })]],
]) {
  test(`a carded hold with ${why} is unknown and posts no card`, () => {
    const out = json([hold({ options: opts.map((o) => JSON.parse(JSON.stringify(o))) }), hold({ runId: 'run-2' })]);
    expect(out).toMatchObject({ code: 2, cards: null });
    expect(state(out, 'options')).toBe('unknown');
    expect(out.terms[1].evidence).toBe('run-1 hold 1');
    expect(batch([hold({ options: opts })]).out).toBe('options unknown: run-1 hold 1\n');
  });
}

test('automatable and deferred holds need no complete options', () => {
  const out = json([hold({ code: 'review', options: [] }), hold({ runId: 'run-2', independentWorkOpen: true, options: [] })]);
  expect(state(out, 'options')).toBe('n/a');
  expect(out.cards).toEqual([]);
});

test('duplicates whose option keys come in another order still collapse', () => {
  const reordered = options.map(({ label, recommended, downside }) => ({ downside, recommended, label }));
  const out = json([hold(), hold({ options: reordered })]);
  expect(out.terms[0]).toMatchObject({ term: 'duplicates', state: 'pass', evidence: '1 collapsed' });
  expect(out.cards.map((c) => c.items.length)).toEqual([1]);
});

for (const [why, pair] of [
  ['automatable first', [hold({ code: 'review' }), hold({ code: 'irreversible' })]],
  ['owner code first', [hold({ code: 'irreversible' }), hold({ code: 'review' })]],
  ['in a deferred run', [hold({ independentWorkOpen: true }), hold({ code: 'review', independentWorkOpen: true })]],
]) {
  test(`a conflicting duplicate pair (${why}) is withheld from every list`, () => {
    const other = hold({ runId: 'run-2', code: 'review', action: 'Rerun the flaky check' });
    const out = json([...pair, other]);
    expect(out).toMatchObject({ code: 2, cards: null, deferred: [] });
    expect(out.automatable.map((h) => h.runId)).toEqual(['run-2']);
    expect(out.terms.map((t) => t.state)).toEqual(['unknown', 'n/a', 'unknown', 'unknown']);
    expect(out.terms[2].evidence).toBe('1 conflicting duplicate(s) withheld');
    expect(batch(pair).out).toBe([
      'duplicates unknown: run-1 hold 2',
      'automatable unknown: 1 conflicting duplicate(s) withheld',
      'owner unknown: 1 conflicting duplicate(s) withheld',
      '',
    ].join('\n'));
  });
}

test('card items carry exactly the keys --help documents', () => {
  const keys = ['number', 'runId', 'threadLink', 'code', 'owner', 'action', 'options'];
  expect(Object.keys(json([hold()]).cards[0].items[0])).toEqual(keys);
  expect(run(['--help'], '').out).toContain(`items: [{${keys.join(', ')}}]`);
});

test('visible card text with a variation selector is carded', () => {
  const out = json([hold({ action: 'Ship it \u2714\ufe0f',
    options: [{ label: 'Approve \u2714\ufe0f', recommended: true, downside: 'Ships today \u26a0\ufe0f' }] })]);
  expect(out.code).toBe(2);
  expect(out.cards[0].items[0]).toMatchObject({ action: 'Ship it \u2714\ufe0f',
    options: [{ label: 'Approve \u2714\ufe0f', recommended: true, downside: 'Ships today \u26a0\ufe0f' }] });
});
