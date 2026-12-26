import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempDir } from '../temp-dir.js';
import { pick } from '../../skills/axstack/scripts/quota-pick.js';
import { account, agy, catalogs, hub, iso, NOW, scoped, settings, weekly } from './quota-fixtures.js';

const SCRIPT = join(import.meta.dir, '../../skills/axstack/scripts/dispatch.js');
const ASTRA = 'gpt-6.3-astra';
const FABLE = 'claude-fable-5-2';
const OPUS = 'claude-opus-5-6';
const NEXT = 'Re-read the same host\'s capabilities at least 30 s later and rerun with --capabilities-reread FILE.';

function run(args) {
  const r = Bun.spawnSync([process.execPath, SCRIPT, ...args], { stdout: 'pipe', stderr: 'pipe', timeout: 15000 });
  const stdout = r.stdout.toString();
  let json = null;
  try { json = JSON.parse(stdout); } catch { /* usage errors print nothing */ }
  return { exitCode: r.exitCode, stdout, stderr: r.stderr.toString(), json };
}

// Driver-host style capabilities; each provider offers every listed model with the listed efforts.
function caps({ codexModels = [ASTRA, 'gpt-6.2-sol'], claudeModels = [OPUS, FABLE],
  codexEfforts = ['low', 'medium', 'high'], googleModels = ['gemini-4-neon'] } = {}) {
  const provider = (id, option, models, efforts) => ({ providerInstanceId: id, driverKind: id, canRunChildTask: true,
    canRunCrossProviderChildTask: true, models: models.map((m) => ({ id: m, options: [{ id: option, values: efforts }] })) });
  return { providers: [provider('codex', 'reasoningEffort', codexModels, codexEfforts),
    provider('claudeAgent', 'effort', claudeModels, ['low', 'medium', 'high']),
    provider('antigravity', 'thought_level', googleModels, ['low', 'medium', 'high'])] };
}

// The re-read defaults to the first read, so that a seat it lacks counts as missing from both reads.
// catalogOmit adds a --catalog-dir without those models, so that the driver's effective view is the intersection.
function fixture(driver = caps({ codexModels: ['gpt-6.2-sol'] }), reread = driver,
  { catalogOmit, catalogPatch = (c) => c, fableUsed = 20 } = {}) {
  const dir = makeTempDir(join(Bun.env.TMPDIR ?? '/tmp', 'axstack-reread-'));
  const write = (name, value) => {
    const file = join(dir, name);
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  };
  const usage = [hub([account('c1', 'claudeAgent', [weekly(30), scoped('Fable', fableUsed)]),
    account('x1', 'codex', [weekly(20, 84, 'primary')])]), agy({ neonWeekly: 0.7 })];
  const base = ['--council', '--phase', 'recovery', '--capabilities', write('caps.json', driver),
    '--settings', write('settings.json', settings()), '--usage-file', write('usage.json', usage), '--now', iso(NOW), '--json'];
  if (catalogOmit) {
    mkdirSync(join(dir, 'caches'));
    for (const c of catalogs(catalogOmit)) write(join('caches', `${c.instanceId}.json`), catalogPatch(c));
    base.push('--catalog-dir', join(dir, 'caches'));
  }
  const rereadArgs = ['--capabilities-reread', write('reread.json', reread)];
  return { dir, write, base, reread: (...more) => run([...base, ...more, ...rereadArgs]), bare: (...more) => run([...base, ...more]) };
}

const seats = (plan) => [...plan.proposals, ...plan.judges];
const of = (lab) => (plan) => seats(plan).filter((s) => s.lab === lab);
const openai = of('openai');
const claude = of('claude');
const DRIVER_OF = { claude: 'claudeAgent', openai: 'codex', google: 'antigravity' };
const parented = (c, parent) => ({ ...c, inheritedProviderInstanceId: parent });
const tweak = (c, id, patch) => ({ ...c, providers: c.providers.map((p) => (p.providerInstanceId === id ? { ...p, ...patch } : p)) });
const LACKS_ASTRA = parented(caps({ codexModels: ['gpt-6.2-sol'] }), 'claudeAgent');
const cacheHold = (fx) => fx.write('cache.json', { version: 1, fetchedAt: iso(NOW), accounts: {}, holds: { openai: iso(NOW + 3600_000) } });
const held = (r, today) => {
  expect([r.exitCode, r.json.action, r.json.reason]).toEqual([2, 'held', today.json.reason]);
  expect(r.json).not.toHaveProperty('proposals');
};

describe('catalog blink: the re-read binds locally or the plan holds', () => {
  test('a seat the first read lacks and the re-read serves stays on the driver host', () => {
    const r = fixture(LACKS_ASTRA, caps()).reread();
    expect([r.exitCode, r.json.grantsAuthority]).toEqual([0, false]);
    expect(openai(r.json)).toHaveLength(2);
    for (const seat of openai(r.json)) {
      expect(seat.target).toEqual({ providerInstanceId: 'codex', model: ASTRA, options: { reasoningEffort: 'high' } });
      expect(seat.delegateArgs.target).toEqual(seat.target);
      expect(seat.reason).toBe('catalog re-read');
    }
    for (const seat of seats(r.json).filter((s) => s.lab !== 'openai')) expect(seat).not.toHaveProperty('reason');
  });

  test('without a re-read every blink-gap seat is named with the exact retry', () => {
    const r = fixture().bare();
    expect(r.exitCode).toBe(2);
    expect(r.json).toMatchObject({ action: 'reread', rereadAfterSeconds: 30, next: NEXT, grantsAuthority: false,
      seats: [{ kind: 'proposal', lab: 'openai', model: ASTRA }, { kind: 'judge', lab: 'openai', model: ASTRA }] });
    expect(r.json).not.toHaveProperty('proposals');
    const both = fixture(caps({ codexModels: ['gpt-6.2-sol'], googleModels: [] })).bare();
    expect(both.json.seats).toEqual([{ kind: 'proposal', lab: 'openai', model: ASTRA },
      { kind: 'proposal', lab: 'google', model: 'gemini-4-neon' }, { kind: 'judge', lab: 'openai', model: ASTRA },
      { kind: 'judge', lab: 'google', model: 'gemini-4-neon' }]);
  });

  test('a re-read that lacks the model or option holds with today\'s reason', () => {
    const today = fixture().reread();
    expect([today.exitCode, today.json.action, today.json.grantsAuthority]).toEqual([2, 'held', false]);
    expect(today.json.reason).toMatch(/^incomplete council: missing proposal openai, judge openai \(capability mismatch/);
    held(fixture(LACKS_ASTRA, caps({ codexEfforts: ['low', 'medium'] })).reread(), today);
  });

  test('quota, routing and catalog-dir gaps hold as today and never ask for a re-read', () => {
    const quota = fixture(caps());
    const quotaToday = quota.bare('--cache-file', cacheHold(quota));
    expect([quotaToday.json.action, quotaToday.json.next]).toEqual(['held', undefined]);
    held(quota.reread('--cache-file', cacheHold(quota)), quotaToday);
    const gapAndQuota = fixture();
    for (const r of [gapAndQuota.bare('--cache-file', cacheHold(gapAndQuota)),
      gapAndQuota.reread('--cache-file', cacheHold(gapAndQuota))]) {
      expect([r.exitCode, r.json.action]).toEqual([2, 'held']);
    }
    const denied = tweak(caps(), 'codex', { canRunCrossProviderChildTask: false });
    const parentDenies = tweak({ ...parented(caps(), 'claudeAgent'),
      providers: caps().providers.filter((p) => p.providerInstanceId !== 'codex') }, 'claudeAgent', { canRunCrossProviderChildTask: false });
    for (const driver of [denied, parentDenies]) {
      const fx = fixture(driver, parented(caps(), 'codex'));
      const today = fx.bare();
      expect([today.json.action, today.json.reason]).toEqual(['held', expect.stringContaining('canRunCrossProviderChildTask')]);
      held(fx.reread(), today);
    }
    const dir = fixture(caps(), caps(), { catalogOmit: [ASTRA] });
    const dirToday = dir.bare();
    expect(dirToday.json.action).toBe('held');
    held(dir.reread(), dirToday);
    for (const flag of ['enabled', 'installed']) {
      const off = (c) => (c.instanceId === 'codex' ? { ...c, [flag]: false } : c);
      const r = fixture(LACKS_ASTRA, caps(), { catalogOmit: [], catalogPatch: off }).reread();
      expect([r.exitCode, r.json.action], flag).toEqual([2, 'held']);
    }
  });

  test('routing uses the first read parent: a re-read that reparents never clears a target denial', () => {
    const denied = tweak(parented(caps(), 'codex'), 'codex', { canRunCrossProviderChildTask: false });
    expect(fixture(LACKS_ASTRA, denied).reread().json.action).toBe('held');
    for (const seat of openai(fixture(LACKS_ASTRA, parented(caps(), 'codex')).reread().json)) {
      expect(seat.reason).toBe('catalog re-read');
    }
    // A genuine same-provider parent in the first read exempts its own target.
    for (const seat of openai(fixture(parented(caps({ codexModels: ['gpt-6.2-sol'] }), 'codex'), denied).reread().json)) {
      expect(seat.reason).toBe('catalog re-read');
    }
  });
});

describe('Fable before Opus within the re-read, with a true fallback reason', () => {
  test('--catalog-dir allowing only Opus binds Opus and never claims the re-read lacks Fable', () => {
    const r = fixture(caps({ claudeModels: [FABLE] }), caps(), { catalogOmit: [FABLE] }).reread();
    expect(r.exitCode, r.stdout).toBe(0);
    for (const seat of claude(r.json)) {
      expect([seat.target.model, seat.reason, seat.fallback.from]).toEqual([OPUS, 'catalog re-read', FABLE]);
      expect(seat.fallback.reason).toBe(`--catalog-dir: catalog lacks ${FABLE}`);
    }
  });

  test('the re-read binds Fable when it serves Fable, else Opus with the re-read gap as reason', () => {
    const fable = fixture(caps({ claudeModels: [] }), caps()).reread();
    for (const seat of claude(fable.json)) expect([seat.target.model, seat.reason, seat.fallback]).toEqual([FABLE, 'catalog re-read', undefined]);
    const opus = fixture(caps({ claudeModels: [] }), caps({ claudeModels: [OPUS] })).reread();
    for (const seat of claude(opus.json)) {
      expect([seat.target.model, seat.fallback.reason]).toEqual([OPUS, `re-read: capabilities claudeAgent lacks model ${FABLE}`]);
    }
  });

  test('a closed Fable gate excludes Fable and the re-read binds the disclosed Opus fallback', () => {
    const r = fixture(caps({ claudeModels: [] }), caps(), { fableUsed: 96 }).reread();
    expect(r.exitCode, r.stdout).toBe(0);
    for (const seat of claude(r.json)) {
      expect([seat.target.model, seat.fallback]).toEqual([OPUS, { from: FABLE, reason: 'Fable council gate closed' }]);
    }
  });

  test('an Opus fallback the first read serves is frozen even when the re-read serves Fable', () => {
    const fx = fixture(caps({ claudeModels: [OPUS] }), caps());
    const today = fx.bare();
    expect([today.exitCode, today.json.proposals[0].fallback.from]).toEqual([0, FABLE]);
    const r = fx.reread();
    expect(seats(r.json)).toEqual(seats(today.json));
  });
});

describe('inputs: flags, --now and one strict validator', () => {
  test('--linked-capabilities is no longer accepted', () => {
    const fx = fixture();
    const r = run([...fx.base, '--linked-capabilities', fx.write('linked.json', { format: 'axstack-linked-capabilities/1', hosts: [] })]);
    expect([r.exitCode, r.stdout]).toEqual([1, '']);
    expect(r.stderr).toContain('unknown argument --linked-capabilities');
  });

  test('the re-read flag is council only, needs --capabilities and must be valid capabilities', () => {
    const fx = fixture();
    const flag = ['--capabilities-reread', fx.write('again.json', caps())];
    for (const [args, message] of [
      [['--role', 'axstack-author', ...flag, ...fx.base.slice(3)], '--capabilities-reread applies only to --council'],
      [['--race', 'standard', ...flag, ...fx.base.slice(3)], '--race does not take --capabilities-reread'],
      [['--council', ...flag, ...fx.base.slice(5)], '--capabilities-reread requires --capabilities'],
    ]) {
      const r = run(args);
      expect([r.exitCode, r.stdout], args.join(' ')).toEqual([1, '']);
      expect(r.stderr, args.join(' ')).toContain(message);
    }
  });

  test('a malformed --now exits 1 while parsing, before any early hold and without probing', () => {
    const missing = ['--usage-file', '/nonexistent/usage.json', '--settings', '/nonexistent/settings.json', '--json'];
    for (const now of ['bad', 'Dec 12 2026 12:00:00 GMT', '2026-12-12 12:00:00Z', '2026-12-12T12:00:00', '2026-12-12T12:00:00+05',
      '2026-02-30T12:00:00Z', '2026-12-12T24:00:00Z', '2026-12-12T11:59:60Z']) {
      for (const args of [['--role', 'axstack-reviewer', '--author-lab', 'openai', '--round', '3'], ['--race', 'budget', '--round', '3'],
        ['--council']]) {
        const r = run([...args, '--now', now, ...missing]);
        expect([r.exitCode, r.stdout], `${args[0]} ${now}`).toEqual([1, '']);
        expect(r.stderr, `${args[0]} ${now}`).toContain('--now');
      }
    }
    const fx = fixture(caps());
    for (const now of ['2026-12-12T17:30:00.0004+0530', '2026-12-12T17:30:00+05:30', '2026-12-12t12:00:00z']) {
      const args = [...fx.base];
      args[args.indexOf('--now') + 1] = now;
      expect(run(args).exitCode, now).toBe(0);
    }
  });

  test('one strict validator rejects partial reads on every role and the re-read', () => {
    const fx = fixture();
    const codex = caps().providers[0];
    const bad = {
      'missing cross boolean': tweak(caps(), 'codex', { canRunCrossProviderChildTask: undefined }),
      'missing child boolean': tweak(caps(), 'codex', { canRunChildTask: undefined }),
      'missing models': tweak(caps(), 'codex', { models: undefined }),
      'null model': tweak(caps(), 'codex', { models: [null] }),
      'numeric values': tweak(caps(), 'codex', { models: [{ id: ASTRA, options: [{ id: 'reasoningEffort', values: [1, 2] }] }] }),
      'duplicate provider': { providers: [...caps().providers, { ...codex, canRunCrossProviderChildTask: false }] },
      'duplicate option': tweak(caps(), 'codex', { models: [{ id: ASTRA, options: [{ id: 'reasoningEffort', values: ['low'] },
        { id: 'reasoningEffort', values: ['high'] }] }] }),
      'duplicate model': tweak(caps(), 'codex', { models: [{ id: ASTRA, options: [] }, ...codex.models] }),
      'blank provider': { providers: [...caps().providers, {}] },
    };
    for (const [name, value] of Object.entries(bad)) {
      const json = JSON.parse(JSON.stringify(value));
      for (const args of [['--council', '--capabilities', fx.write('first.json', json), ...fx.base.slice(5)],
        ['--role', 'axstack-author', '--capabilities', fx.write('first.json', json), ...fx.base.slice(5)],
        [...fx.base, '--capabilities-reread', fx.write('again.json', json)]]) {
        const r = run(args);
        expect([r.exitCode, r.stdout], `${name}: ${args[0]} ${args[1]}`).toEqual([1, '']);
      }
    }
    for (const falsy of ['null', 'false', 'not json']) {
      expect(run([...fx.base, '--capabilities-reread', fx.write('falsy.json', falsy)]).exitCode, falsy).toBe(1);
    }
    const nullOptions = tweak(caps(), 'antigravity', { models: [...caps().providers[2].models,
      { id: 'gemini-4-hydrogen', options: null }] });
    expect(fixture(nullOptions).bare().exitCode).toBe(0);
    expect(fixture(LACKS_ASTRA, nullOptions).reread().exitCode).toBe(0);
  });

  test('the real orchestrator_capabilities payload passes for every role and as a re-read', () => {
    const fx = fixture(REAL);
    expect(fx.bare().exitCode).toBe(0);
    expect(run(['--role', 'axstack-author', ...fx.base.slice(3)]).exitCode).toBe(0);
    const r = fixture(LACKS_ASTRA, REAL).reread();
    expect(r.exitCode).toBe(0);
    for (const seat of openai(r.json)) expect(seat.reason).toBe('catalog re-read');
  });

  test('--help documents the re-read, the reread action, the Fable gate and read-only use', () => {
    const r = run(['--help']);
    expect(r.exitCode).toBe(0);
    for (const token of ['--capabilities-reread FILE', 'action "reread"', 'rereadAfterSeconds 30', 'catalog re-read',
      'a closed Fable gate excludes Fable while the disclosed Opus fallback stays eligible', 'only reads']) {
      expect(r.stdout).toContain(token);
    }
    expect(r.stdout).not.toContain('linked');
  });

  test('Council evidence built from a re-read plan passes --evidence unchanged', () => {
    const fx = fixture(LACKS_ASTRA, caps());
    const plan = fx.reread().json;
    const sha = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
    const brief = `${plan.seatRules} Frozen brief`;
    const packet = `${plan.seatRules}\n## A\none\n## B\ntwo\n## C\nthree`;
    const seat = (s, runId, extra) => ({ lab: s.lab, model: s.target.model, effort: Object.values(s.target.options)[0], run: runId,
      ...extra });
    const ranks = [['B', 'C', 'A'], ['A', 'C', 'B'], ['B', 'A', 'C']];
    const evidence = { format: 'axstack-council-evidence/1', phase: 'recovery', briefDigest: sha(brief), packetDigest: sha(packet),
      brief, packet,
      proposals: plan.proposals.map((s, i) => seat(s, `p${i}`, { label: plan.blindLabels[i], briefDigest: sha(brief) })),
      judges: plan.judges.map((s, i) => seat(s, `j${i}`, { packetDigest: sha(packet), rank: ranks[i],
        objections: [{ label: ranks[i][2], evidence: 'The proposal omits a rollback check.' }], strongestIdea: 'keep it' })) };
    const r = run(['--council', '--phase', 'recovery', '--evidence', fx.write('evidence.json', evidence), '--json']);
    expect([r.exitCode, r.json.action]).toEqual([0, 'valid']);
  });
});

describe('generic: single-mutation matrix with a raw-JSON oracle', () => {
  // Independent of dispatch: does this raw read serve the exact target for this lab's driver?
  const serves = (raw, t, lab) => {
    const rows = raw.providers.filter((p) => p?.providerInstanceId === t.providerInstanceId);
    const models = rows.length === 1 && rows[0].driverKind === DRIVER_OF[lab] && rows[0].canRunChildTask === true
      ? rows[0].models.filter((x) => x.id === t.model) : [];
    // Exactly one model and one option per id, so that a conflicting duplicate never counts as served.
    return models.length === 1 && Object.entries(t.options).every(([k, v]) => {
      const opts = (models[0].options ?? []).filter((o) => o.id === k);
      return opts.length === 1 && opts[0].values.includes(v);
    });
  };
  const crossOk = (raw, id) => raw.providers.find((p) => p.providerInstanceId === id)?.canRunCrossProviderChildTask === true;
  function oracle(input, plan) {
    const parent = input.first.inheritedProviderInstanceId;
    for (const seat of seats(plan)) {
      const t = seat.target;
      const id = t.providerInstanceId;
      expect(!parent || parent === id || crossOk(input.first, parent), seat.lab).toBe(true);
      const raw = seat.reason === 'catalog re-read' ? input.reread : input.first;
      expect(serves(raw, t, seat.lab), seat.lab).toBe(true);
      expect(parent === id || crossOk(raw, id), seat.lab).toBe(true);
      expect(Object.keys(t).sort()).toEqual(['model', 'options', 'providerInstanceId']);
    }
  }
  const good = parented(caps(), 'claudeAgent');
  const deny = (c) => tweak(c, 'codex', { canRunCrossProviderChildTask: false });
  const MUTATIONS = {
    baseline: [(x) => x, 'held'],
    'reread serves': [(x) => ({ ...x, reread: good }), 'reread'],
    'reread with null options elsewhere': [(x) => ({ ...x, reread: tweak(good, 'antigravity', { models: [
      ...good.providers[2].models, { id: 'gemini-4-hydrogen', options: null }] }) }), 'reread'],
    'reread reparents to a denied target': [(x) => ({ ...x, reread: deny(parented(caps(), 'codex')) }), 'held'],
    'reread denies cross': [(x) => ({ ...x, reread: deny(good) }), 'held'],
    'reread wrong driver': [(x) => ({ ...x, reread: tweak(good, 'codex', { driverKind: 'opencode' }) }), 'held'],
    'reread cannot run children': [(x) => ({ ...x, reread: tweak(good, 'codex', { canRunChildTask: false }) }), 'held'],
    'reread lacks the option': [(x) => ({ ...x, reread: caps({ codexEfforts: ['low', 'medium'] }) }), 'held'],
    'first parent denies cross': [(x) => ({ ...x, reread: good,
      first: tweak(LACKS_ASTRA, 'claudeAgent', { canRunCrossProviderChildTask: false }) }), 'held'],
    'openai pool exhausted': [(x) => ({ ...x, reread: good, cache: true }), 'held'],
    'catalog-dir excludes the model': [(x) => ({ ...x, reread: good, omit: [ASTRA] }), 'held'],
  };
  const runInput = (input) => {
    const fx = fixture(input.first, input.reread, input.omit ? { catalogOmit: input.omit } : {});
    return input.cache ? fx.reread('--cache-file', cacheHold(fx)) : fx.reread();
  };
  test.each(Object.keys(MUTATIONS))('%s', (name) => {
    const [mutate, expected] = MUTATIONS[name];
    const input = mutate({ first: LACKS_ASTRA, reread: LACKS_ASTRA });
    const r = runInput(input);
    if (expected === 'held') {
      expect([r.exitCode, r.json.action]).toEqual([2, 'held']);
      expect(r.json).not.toHaveProperty('proposals');
      return;
    }
    expect(r.exitCode, r.stdout).toBe(0);
    oracle(input, r.json);
    expect([...new Set(openai(r.json).map((s) => s.reason))]).toEqual(['catalog re-read']);
    for (const seat of seats(r.json).filter((s) => s.lab !== 'openai')) expect(seat).not.toHaveProperty('reason');
    // Removing the only serving source holds without partial delegates.
    const none = runInput({ ...input, reread: input.first });
    expect([none.exitCode, none.json.action, none.json.proposals]).toEqual([2, 'held', undefined]);
  });
});

// Captured at 216fe799 before the planner extraction, so that pick() and bare CLI output stay byte-identical.
// The reread action digest was re-pinned once when its next string stopped naming the removed linked flag.
// The Fable and Opus fallback digests were re-pinned for Opus 5.6 after proving only the model version changed.
// The bare CLI digests were re-pinned for Spec #1159 after proving only pools.* moved from headroom to quotaPressure + degraded.
describe('characterisation: pick() and bare Council output', () => {
  const sha = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
  const exhausted = { openai: { lab: 'openai', state: 'exhausted', quotaPressure: null } };
  const PICKS = {
    'catalog gap': [{ phase: 'recovery', catalogs: catalogs([ASTRA]) }, '42ad0e85d65833f771b3457a9b0d071770c04ab925334bbebfa793c6888369aa'],
    'fable catalog fallback': [{ phase: 'recovery', catalogs: catalogs(['claude-fable-5-2']) }, 'b48100b750f0c1d8ee0d36f626eb8fd6e4a2d39c9479c17cc385e1ff258a34ac'],
    'fable gate fallback': [{ phase: 'spec', catalogs: catalogs(), pools: { claude: { lab: 'claude', state: 'ok', quotaPressure: 1.1,
      fable: { councilOk: false } } } }, '03e1906539a3ef4ac56338a4c9ad4383427d2a97dd75bbb953f0a1dc66e2550f'],
    'exhausted pool': [{ phase: 'recovery', catalogs: catalogs(), pools: exhausted }, '6a44db0a82d24b84fdf0cb74a727c28ef97ac20c0997e24036051f31bd6098b9'],
    'exhausted pool and gap': [{ phase: 'recovery', catalogs: catalogs([ASTRA]), pools: exhausted }, '98af3e19ce9a118d57b1c10b37f5a419da1fc7441dee33187eeafba6b1c5fc5e'],
    'haiku ceiling': [{ phase: 'research', budget: true, tokens: 90000, catalogs: catalogs() }, '6ceaac044c6813afe8a5571bc8fee3bdad5d57f8b87818ea0c20497ea52aacbb'],
    'scout fallback free': [{ phase: 'scout', tokens: 1000, catalogs: catalogs(['gpt-6-luna']) }, '33206747b90110ed79921a389ce0e66e8d71abcef5b32a32ff49840fe30aa7bc'],
  };
  test.each(Object.keys(PICKS))('pick() output is unchanged: %s', (name) => {
    const [input, digest] = PICKS[name];
    const r = pick({ role: 'axstack-council', settings: settings(), ...input });
    expect(sha(JSON.stringify(r)), JSON.stringify(r)).toBe(digest);
  });

  const cache = (fx) => fx.write('cache.json', { version: 1, fetchedAt: iso(NOW), accounts: {}, holds: { openai: iso(NOW + 3600_000) } });
  const CLI = {
    'served panel': [() => fixture(caps()).bare(), 'd64adad950af3627041b3d1fe72c67278dcaa79057d6aef306052901da75cd1d'],
    'opus fallback': [() => fixture(caps({ claudeModels: ['claude-opus-5-6'] })).bare(), '4afcd1f3fbd71b2e13b6b9ce646624f8980c84eb52a8838ef113a68475a4a2b5'],
    'reread action': [() => fixture().bare(), '8549f11f73cc90a76d779adad94d31d9310fecf5dd27e533d8dde1b0c4584247'],
    'quota hold': [() => { const fx = fixture(caps()); return fx.bare('--cache-file', cache(fx)); }, '4eaea310982e37004bbb0bf599edc4540db4d6aebc2e426e2acc1bccaa7c07f7'],
    'author role': [() => { const fx = fixture(caps()); return run(['--role', 'axstack-author', ...fx.base.slice(3)]); },
      '8e6fa9444fed1796e1e393ef82b44e6a4ce783c9179c164607aaf399254e5132'],
  };
  test.each(Object.keys(CLI))('bare CLI output is unchanged: %s', (name) => {
    const [go, digest] = CLI[name];
    const r = go();
    expect(sha(r.stdout), r.stdout).toBe(digest);
  });
});

// A real orchestrator_capabilities payload read on 18 Dec 2026, sanitized: thread IDs, feature flags and inherited model removed.
const REAL = { inheritedProviderInstanceId: 'claudeAgent', providers: [
  { providerInstanceId: 'codex', driverKind: 'codex', displayName: 'Codex Pool', canRunChildTask: true,
    canRunCrossProviderChildTask: true, constraints: [], models: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna']
      .map((id) => ({ id, options: [{ id: 'reasoningEffort', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' },
        { id: 'serviceTier', values: ['default', 'priority'], default: 'default' },
        { id: 'cyberAccessProgram', values: ['standard'], default: 'standard' }] })) },
  { providerInstanceId: 'claudeAgent', driverKind: 'claudeAgent', displayName: 'Claude Pool', canRunChildTask: true,
    canRunCrossProviderChildTask: true, constraints: [], models: ['claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-5-6',
      'claude-haiku-5-5'].map((id) => ({ id, options: [{ id: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'],
      default: 'medium' }, { id: 'ultracode', values: [false, true] }] })) },
  { providerInstanceId: 'cursor', driverKind: 'cursor', displayName: 'Grok Build', models: [], canRunChildTask: false,
    canRunCrossProviderChildTask: false, constraints: ['Provider instance is disabled.'] },
  { providerInstanceId: 'antigravity', driverKind: 'antigravity', displayName: 'Antigravity', canRunChildTask: true,
    canRunCrossProviderChildTask: true, constraints: [], runtimeModes: ['approval-required', 'auto-accept-edits', 'auto', 'full-access'],
    models: ['gemini-4-neon', 'gemini-4-hydrogen'].map((id) => ({ id, options: [{ id: 'thought_level',
      values: ['low', 'medium', 'high', 'xhigh'], default: 'high' }] })) },
  { providerInstanceId: 'kiro', driverKind: 'kiro', displayName: 'Kiro', models: [{ id: 'default', label: 'Kiro default' }],
    runtimeModes: ['approval-required', 'full-access'], canRunChildTask: false, canRunCrossProviderChildTask: false,
    constraints: ['Provider instance is disabled.'] },
] };


describe('review round 1 on the re-read PR', () => {
  const installedOff = (c) => (c.instanceId === 'codex' ? { ...c, installed: false } : c);

  test.each([['a missing model', { catalogOmit: [ASTRA] }], ['installed false', { catalogOmit: [], catalogPatch: installedOff }]])(
    'a gap --catalog-dir also excludes holds with today\'s reason and asks for no re-read: %s', (_, opts) => {
      const fx = fixture(LACKS_ASTRA, caps(), opts);
      const bare = fx.bare();
      expect([bare.exitCode, bare.json.action, bare.json.next]).toEqual([2, 'held', undefined]);
      expect(bare.json.reason).toMatch(/^incomplete council: missing proposal openai, judge openai \(capability mismatch/);
      held(fx.reread(), bare);
    });

  test('a gap --catalog-dir serves still asks for a re-read', () => {
    const r = fixture(LACKS_ASTRA, caps(), { catalogOmit: [] }).bare();
    expect([r.exitCode, r.json.action]).toEqual([2, 'reread']);
  });

  test('malformed or unreadable capabilities exit 1 while parsing, before any early hold and without probing', () => {
    const fx = fixture();
    const missing = ['--usage-file', '/nonexistent/usage.json', '--settings', '/nonexistent/settings.json', '--json'];
    const good = fx.write('good.json', caps());
    for (const bad of [fx.write('blank.json', { providers: [{}] }), '/nonexistent/caps.json']) {
      for (const [args, flag] of [
        [['--role', 'axstack-reviewer', '--author-lab', 'openai', '--round', '3', '--capabilities', bad], '--capabilities'],
        [['--race', 'budget', '--round', '3', '--capabilities', bad], '--capabilities'],
        [['--council', '--capabilities', good, '--capabilities-reread', bad], '--capabilities-reread'],
      ]) {
        const r = run([...args, ...missing]);
        expect([r.exitCode, r.stdout], `${args[0]} ${bad}`).toEqual([1, '']);
        if (!bad.startsWith('/nonexistent')) expect(r.stderr, args[0]).toContain(flag);
      }
    }
  });
});
