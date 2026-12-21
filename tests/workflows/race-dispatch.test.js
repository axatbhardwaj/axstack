import { expect, test } from 'bun:test';
import { parseArgs } from '../../skills/axstack/scripts/dispatch.js';
import { settings } from './quota-fixtures.js';
import { capabilities, fixture, runDispatch, SECRETS, usage } from './race-fixtures.js';

const race = (mode, extra = [], fx = fixture()) => runDispatch(['--race', mode, ...extra, ...fx.args]);
const bySlot = (r) => Object.fromEntries(r.json.slots.map((s) => [s.slot, s]));
const bind = (s) => [s.target.model, Object.values(s.target.options)[0]];
const noLeak = (r) => { for (const word of SECRETS) expect(r.stdout, word).not.toContain(word); };
const held = (r, gap) => {
  expect(r.exitCode).toBe(2);
  expect(r.json).toMatchObject({ action: 'held', slots: [] });
  expect(r.json.gaps).toContain(gap);
  noLeak(r);
};

test('invalid race modes and flag combinations exit 1 before any input or telemetry', () => {
  const bad = [['--race'], ['--race', 'turbo'], ['--race', 'constructor'], ['--race', 'standard', '--race', 'budget'],
    ['--race', 'standard', '--role', 'axstack-author'], ['--race', 'standard', '--council'],
    ['--race', 'standard', '--phase', 'spec'], ['--race', 'standard', '--budget'], ['--race', 'standard', '--judge'],
    ['--race', 'standard', '--author-lab', 'openai'], ['--race', 'standard', '--exclude', 'google'],
    ['--race', 'standard', '--lab', 'openai'], ['--race', 'standard', '--purpose', 'peer'],
    ['--race', 'standard', '--tokens', '10'], ['--race', 'standard', '--mode', 'browser'],
    ['--race', 'standard', '--after-council'], ['--race', 'standard', '--round', '0'],
    ['--race', 'budget', '--evidence', 'x.json', '--round', '1'], ['--race', 'budget', '--evidence', 'x.json', '--security'],
    ['--race', 'budget', '--evidence', 'x.json', '--capabilities', 'c.json'], ['--race', 'budget', '--now', 'x']];
  for (const argv of bad) expect(() => parseArgs(argv), argv.join(' ')).toThrow();
  // The CLI rejects them without reading settings, usage or capabilities, even when the files are absent.
  for (const argv of bad.slice(0, 6)) {
    const r = runDispatch([...argv, '--settings', '/missing/settings.json', '--capabilities', '/missing/caps.json']);
    expect(r.exitCode, argv.join(' ')).toBe(1);
    expect(r.stdout).toBe('');
  }
  expect(runDispatch(['--race', 'turbo']).stderr).not.toContain('turbo');
});

test('a standard race plans six slots with per-slot delegate args and fixed reasons', () => {
  const r = race('standard');
  expect(r.exitCode).toBe(0);
  expect(r.json).toMatchObject({ action: 'plan', mode: 'standard', reviewLab: 'claude', gaps: [],
    launchMode: 'delegate_task', round: 1, maxRounds: 2, absoluteLimit: 4 });
  const s = bySlot(r);
  expect(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, bind(v)]))).toEqual({
    'author-openai': ['gpt-6.3-astra', 'medium'], 'author-google': ['gemini-4-neon', 'medium'],
    'challenge-google': ['gpt-6.3-astra', 'high'], 'challenge-openai': ['gemini-4-neon', 'high'],
    verifier: ['gpt-6.3-astra', 'medium'], 'formal-review': ['claude-opus-5-6', 'high'] });
  for (const slot of Object.values(s)) {
    const author = slot.role === 'axstack-author';
    expect(slot.delegateArgs).toEqual({ role: { 'axstack-author': 'implementation', 'axstack-reviewer': 'review',
      'axstack-verifier': 'test' }[slot.role], isolation: author ? 'worktree' : 'shared', target: slot.target });
    if (!author) expect(slot).toMatchObject({ readOnly: true, fresh: true });
    expect(slot.reason).toBe('pin: race table binding');
  }
  expect(r.json.exclusions).toEqual([
    { slot: 'challenge-google', labs: ['google'], reason: 'subject lab' },
    { slot: 'challenge-openai', labs: ['openai'], reason: 'subject lab' },
    { slot: 'formal-review', labs: ['openai', 'google'], reason: 'writing labs' }]);
  expect(r.json.recheck).toContain('before each delegate_task');
  expect(r.json.mergeGate).toContain('independent formal review');
  expect(r.json.evidenceCheck).toBe('axstack dispatch --race standard --evidence FILE');
  noLeak(r);
});

test('a budget race binds Sol high and Helium medium authors', () => {
  const s = bySlot(race('budget'));
  expect(bind(s['author-openai'])).toEqual(['gpt-6.2-sol', 'high']);
  expect(bind(s['author-google'])).toEqual(['gemini-helium', 'medium']);
  expect(bind(s['formal-review'])).toEqual(['claude-opus-5-6', 'high']);
});

test('any blocked model, effort, provider, capability, instance or quota holds every slot', () => {
  const models = { antigravity: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-helium'] };
  held(race('budget', [], fixture({ caps: capabilities({ models }) })),
    'author-google: held: capability');
  held(race('standard', [], fixture({ caps: capabilities({ efforts: { antigravity: ['high'] } }) })),
    'author-google: held: capability');
  held(race('standard', [], fixture({ caps: capabilities({ ready: { claudeAgent: false } }) })),
    'formal-review: held: capability');
  held(race('budget', [], fixture({ omit: ['gemini-helium'] })), 'author-google: held: catalog');
  const twoCodex = settings();
  twoCodex.providerInstances.codex_seat1 = { driver: 'codex', enabled: true };
  held(race('standard', [], fixture({ customSettings: twoCodex })), 'author-openai: held: instance');
  held(race('standard', [], fixture({ use: usage({ claudeUsed: 100 }) })), 'formal-review: pool exhausted');
});

test('review caps hold before probing and --after-council opens one window only', () => {
  const home = '/nonexistent-home';
  for (const [argv, breaker] of [[['--round', '3'], 'escalate-to-council'], [['--round', '4', '--security'], 'escalate-to-council'],
    [['--round', '5', '--after-council'], 'recovery-exhausted'], [['--round', '6', '--security', '--after-council'],
      'recovery-exhausted']]) {
    const r = runDispatch(['--race', 'standard', ...argv, '--json'], home);
    expect(r.exitCode, argv.join(' ')).toBe(2);
    expect(r.json).toMatchObject({ action: 'held', mode: 'standard', circuitBreaker: breaker, slots: [] });
  }
  expect(race('standard', ['--round', '3', '--security']).json).toMatchObject({ action: 'plan', maxRounds: 3 });
  expect(race('standard', ['--round', '4', '--after-council']).json).toMatchObject({ action: 'plan', maxRounds: 4 });
  expect(race('budget', ['--round', '5', '--security', '--after-council']).json)
    .toMatchObject({ action: 'plan', security: true, afterCouncil: true, maxRounds: 5 });
});

test('help documents race modes, slots, evidence format, gates and privacy', () => {
  const r = runDispatch(['--help']);
  expect(r.exitCode).toBe(0);
  for (const token of ['--race standard|budget', 'Astra medium and Neon medium', 'Sol high', 'Helium medium',
    'cross-challenges', 'Opus high formal review outside both writing labs', 'holds every slot',
    'before each delegate_task', 'axstack-race-evidence/1', 'links[]', 'limits[] (may be empty)',
    'formal review is still required before merge', 'canonical absolute', 'visible ASCII',
    'T3 history and real paths', 'exit 0 valid, 2 held, 1 malformed']) {
    expect(r.stdout, token).toContain(token);
  }
});

test('a race needs at least one source of model availability before reading usage', () => {
  const { args } = fixture();
  const gap = 'race: provide --capabilities or --catalog-dir';
  held(runDispatch(['--race', 'standard', ...args.slice(0, 4), ...args.slice(8)]), gap);
  held(runDispatch(['--race', 'standard', '--usage-file', '/missing/usage.json']), gap);
  expect(runDispatch(['--race', 'standard', ...args.slice(0, 4), ...args.slice(6)]).exitCode).toBe(0);
  expect(runDispatch(['--race', 'standard', ...args.slice(0, 6), ...args.slice(8)]).exitCode).toBe(0);
});

test('missing settings cannot imply three enabled instances', () => {
  held(runDispatch(['--race', 'standard', ...fixture().args.slice(2)]), 'race: enabled instances unknown');
});

test('empty usage cannot establish capacity for a race', () => {
  held(race('standard', [], fixture({ use: [] })), 'formal-review: pool unknown');
});

test('capabilities must identify the driver for every race binding', () => {
  const caps = capabilities();
  delete caps.providers[0].driverKind;
  held(race('standard', [], fixture({ caps })), 'author-openai: held: capability');
});
