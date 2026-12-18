import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempDir } from '../temp-dir.js';
import { pick } from '../../skills/axstack/scripts/quota-pick.js';
import { account, agy, catalogs, hub, iso, NOW, scoped, settings, weekly } from './quota-fixtures.js';

const SCRIPT = join(import.meta.dir, '../../skills/axstack/scripts/dispatch.js');
const ASTRA = 'gpt-6.3-astra';
const MINUTE = 60_000;
const NEXT = 'Re-read the same host\'s capabilities at least 30 s later and rerun with --capabilities-reread FILE;'
  + ' optionally add --linked-capabilities FILE built from linked hosts\' orchestrator_capabilities.';

function run(args) {
  const r = Bun.spawnSync([process.execPath, SCRIPT, ...args], { stdout: 'pipe', stderr: 'pipe', timeout: 15000 });
  const stdout = r.stdout.toString();
  let json = null;
  try { json = JSON.parse(stdout); } catch { /* usage errors print nothing */ }
  return { exitCode: r.exitCode, stdout, stderr: r.stderr.toString(), json };
}

// Driver-host style capabilities; each provider offers every listed model with the listed efforts.
function caps({ codexModels = [ASTRA, 'gpt-6.2-sol'], claudeModels = ['claude-opus-5-5', 'claude-fable-5-2'],
  codexEfforts = ['low', 'medium', 'high'], googleModels = ['gemini-4-neon'] } = {}) {
  const provider = (id, option, models, efforts) => ({ providerInstanceId: id, driverKind: id, canRunChildTask: true,
    canRunCrossProviderChildTask: true, models: models.map((m) => ({ id: m, options: [{ id: option, values: efforts }] })) });
  return { providers: [provider('codex', 'reasoningEffort', codexModels, codexEfforts),
    provider('claudeAgent', 'effort', claudeModels, ['low', 'medium', 'high']),
    provider('antigravity', 'thought_level', googleModels, ['low', 'medium', 'high'])] };
}

const host = (n, extra = {}) => ({ environmentId: `env-${n}`, label: n, projectId: `proj-${n}`,
  readAt: iso(NOW - MINUTE), capabilities: caps(), ...extra });

// The re-read defaults to the first read, so that a seat it lacks counts as missing from both reads.
// catalogOmit adds a --catalog-dir without those models, so that the driver's effective view is the intersection.
function fixture(linked, driver = caps({ codexModels: ['gpt-6.2-sol'] }), reread = driver, { now = NOW, catalogOmit, catalogPatch = (c) => c } = {}) {
  const dir = makeTempDir(join(Bun.env.TMPDIR ?? '/tmp', 'axstack-placement-'));
  const write = (name, value) => {
    const file = join(dir, name);
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  };
  const usage = [hub([account('c1', 'claudeAgent', [weekly(30), scoped('Fable', 20)]),
    account('x1', 'codex', [weekly(20, 84, 'primary')])]), agy({ neonWeekly: 0.7 })];
  const base = ['--council', '--phase', 'recovery', '--capabilities', write('caps.json', driver),
    '--settings', write('settings.json', settings()), '--usage-file', write('usage.json', usage), '--now', typeof now === 'string' ? now : iso(now), '--json'];
  if (catalogOmit) {
    mkdirSync(join(dir, 'caches'));
    for (const c of catalogs(catalogOmit)) write(join('caches', `${c.instanceId}.json`), catalogPatch(c));
    base.push('--catalog-dir', join(dir, 'caches'));
  }
  const linkedFile = linked === undefined ? null
    : write('linked.json', Array.isArray(linked) ? { format: 'axstack-linked-capabilities/1', hosts: linked } : linked);
  const rereadArgs = ['--capabilities-reread', write('reread.json', reread)];
  const linkedArgs = linked === undefined ? [] : ['--linked-capabilities', linkedFile];
  // today() re-reads with no linked hosts, so that its result is today's hold for a seat missing from both reads.
  return { dir, write, base, linkedFile, withLinked: () => run([...base, ...rereadArgs, ...linkedArgs]),
    noReread: () => run([...base, ...linkedArgs]), today: () => run([...base, ...rereadArgs]),
    without: (...more) => run([...base, ...more]) };
}

const seats = (plan) => [...plan.proposals, ...plan.judges];

describe('dispatch --capabilities-reread', () => {
  const openai = (plan) => seats(plan).filter((s) => s.lab === 'openai');

  test('a seat the first read lacks and the re-read serves stays on the driver host', () => {
    for (const linked of [undefined, [host('iobook')]]) {
      const r = fixture(linked, caps({ codexModels: ['gpt-6.2-sol'] }), caps()).withLinked();
      expect(r.exitCode).toBe(0);
      expect(openai(r.json)).toHaveLength(2);
      for (const seat of openai(r.json)) {
        expect(seat.target).toEqual({ providerInstanceId: 'codex', model: ASTRA, options: { reasoningEffort: 'high' } });
        expect(seat.delegateArgs.target).toEqual(seat.target);
        expect(seat.reason).toBe('catalog re-read');
        expect(seat).not.toHaveProperty('placement');
      }
      for (const seat of seats(r.json).filter((s) => s.lab !== 'openai')) expect(seat).not.toHaveProperty('reason');
    }
  });

  test('without a re-read a seat missing from the first read asks for one instead of placing it', () => {
    for (const linked of [[host('iobook')], [host('iobook', { capabilities: caps({ codexModels: ['gpt-6.2-sol'] }) })]]) {
      const r = fixture(linked).noReread();
      expect(r.exitCode).toBe(2);
      expect(r.json).toMatchObject({ action: 'reread', rereadAfterSeconds: 30 });
      expect(r.json.seats).toEqual(expect.arrayContaining([{ kind: 'proposal', lab: 'openai', model: ASTRA },
        { kind: 'judge', lab: 'openai', model: ASTRA }]));
      expect(r.json.seats.every((s) => s.lab === 'openai')).toBe(true);
      expect(r.json.proposals).toBeUndefined();
      expect(r.json.linkedHosts).toHaveLength(1);
    }
  });

  test('a re-read that lacks the option is not served and falls through to linked hosts or the hold', () => {
    const noHigh = caps({ codexEfforts: ['low', 'medium'] });
    const held = fixture(undefined, caps({ codexModels: ['gpt-6.2-sol'] }), noHigh);
    const r = held.withLinked();
    expect([r.exitCode, r.json.action, r.json.reason]).toEqual([2, 'held', fixture(undefined).today().json.reason]);
    const placed = fixture([host('iobook')], caps({ codexModels: ['gpt-6.2-sol'] }), noHigh).withLinked();
    expect(placed.exitCode).toBe(0);
    for (const seat of openai(placed.json)) expect([seat.placement.label, seat.reason]).toEqual(['iobook', undefined]);
  });

  test('without either new flag a capability gap asks for a re-read with the exact retry', () => {
    const r = fixture(undefined).without();
    expect(r.exitCode).toBe(2);
    expect(r.json).toMatchObject({ action: 'reread', rereadAfterSeconds: 30, next: NEXT,
      seats: [{ kind: 'proposal', lab: 'openai', model: ASTRA }, { kind: 'judge', lab: 'openai', model: ASTRA }] });
    expect(r.json).not.toHaveProperty('proposals');
    expect(r.json).not.toHaveProperty('linkedHosts');
    expect(fixture([host('iobook')]).noReread().json.next).toBe(NEXT);
  });

  test('a seat missing for quota keeps today\'s hold without a re-read', () => {
    const fx = fixture(undefined, caps());
    const cache = fx.write('cache.json', { version: 1, fetchedAt: iso(NOW), accounts: {}, holds: { openai: iso(NOW + 3600_000) } });
    const r = fx.without('--cache-file', cache);
    expect([r.exitCode, r.json.action]).toEqual([2, 'held']);
    expect(r.json.reason).toMatch(/^incomplete council: missing proposal openai, judge openai/);
    expect(r.json).not.toHaveProperty('next');
  });

  test('quota-pick still words a missing Council seat as dispatch parses it', () => {
    const r = pick({ role: 'axstack-council', phase: 'recovery', settings: settings(), catalogs: catalogs([ASTRA]) });
    expect(r.action).toBe('held');
    expect(r.reason).toBe('incomplete council: missing proposal openai, judge openai');
    expect(r.excluded).toContainEqual({ lab: 'openai', model: ASTRA, reason: `catalog lacks ${ASTRA}` });
  });

  test('the re-read flag is council only, needs --capabilities and must be valid JSON capabilities', () => {
    const fx = fixture([host('iobook')]);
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
    for (const bad of ['not json', '{}']) {
      const r = run([...fx.base, '--capabilities-reread', fx.write('bad.json', bad)]);
      expect([r.exitCode, r.stdout], bad).toEqual([1, '']);
    }
  });
});

describe('dispatch --linked-capabilities', () => {
  test('places a seat the driver lacks on the one fresh linked host that serves it exactly', () => {
    const fx = fixture([host('iobook')]);
    const today = fx.today();
    expect([today.exitCode, today.json.reason]).toEqual([2, expect.stringContaining(`lacks model ${ASTRA}`)]);
    const r = fx.withLinked();
    expect(r.exitCode).toBe(0);
    const openai = seats(r.json).filter((s) => s.lab === 'openai');
    expect(openai).toHaveLength(2);
    for (const seat of openai) {
      expect(seat.target).toEqual({ providerInstanceId: 'codex', model: ASTRA, options: { reasoningEffort: 'high' },
        environmentId: 'env-iobook', projectId: 'proj-iobook' });
      expect(seat.delegateArgs.target).toEqual(seat.target);
      expect(seat.placement).toEqual({ environmentId: 'env-iobook', label: 'iobook', projectId: 'proj-iobook',
        reason: expect.stringContaining(`lacks model ${ASTRA}`) });
    }
    expect(r.json.linkedHosts).toEqual([{ index: 0, environmentId: 'env-iobook', label: 'iobook', state: 'pass' }]);
  });

  test('seats the driver serves stay unplaced and keep their model, provider and options', () => {
    const r = fixture([host('iobook')]).withLinked();
    for (const seat of seats(r.json).filter((s) => s.lab !== 'openai')) {
      expect(seat).not.toHaveProperty('placement');
      expect(Object.keys(seat.target).sort()).toEqual(['model', 'options', 'providerInstanceId']);
    }
    expect(seats(r.json).map((s) => s.target.model)).toEqual(['claude-fable-5-2', ASTRA, 'gemini-4-neon',
      'claude-fable-5-2', ASTRA, 'gemini-4-neon']);
    const full = fixture([host('iobook')], caps());
    const served = full.withLinked();
    const plain = full.without();
    expect(served.exitCode).toBe(0);
    const { linkedHosts, grantsAuthority, ...rest } = served.json;
    expect([linkedHosts.length, grantsAuthority]).toEqual([1, false]);
    expect(rest).toEqual(plain.json);
  });

  test('a provider the driver lacks or cannot run is placed whole on the linked host', () => {
    const missing = caps();
    missing.providers = missing.providers.filter((p) => p.providerInstanceId !== 'codex');
    const blocked = caps({ codexModels: ['gpt-6.2-sol'] });
    blocked.providers[0].canRunChildTask = false;
    for (const driver of [missing, blocked]) {
      const fx = fixture([host('iobook')], driver);
      expect(fx.without().exitCode).toBe(2);
      const r = fx.withLinked();
      expect(r.exitCode).toBe(0);
      for (const seat of seats(r.json).filter((s) => s.lab === 'openai')) {
        expect([seat.target.model, seat.placement.label]).toEqual([ASTRA, 'iobook']);
      }
    }
  });

  test('two serving hosts place the seat on the first in file order', () => {
    const r = fixture([host('iobook'), host('iobox')]).withLinked();
    expect(r.exitCode).toBe(0);
    for (const seat of seats(r.json).filter((s) => s.lab === 'openai')) expect(seat.placement.label).toBe('iobook');
    expect(r.json.linkedHosts.map((h) => h.state)).toEqual(['pass', 'pass']);
  });

  test('absent everywhere or an option the host lacks holds with today\'s reason', () => {
    for (const linked of [[host('iobook', { capabilities: caps({ codexModels: ['gpt-6.2-sol'] }) })],
      [host('iobook', { capabilities: caps({ codexEfforts: ['low', 'medium'] }) })]]) {
      const fx = fixture(linked);
      const today = fx.today();
      const r = fx.withLinked();
      expect(r.exitCode).toBe(2);
      expect(r.json.action).toBe('held');
      expect(r.json.reason).toBe(today.json.reason);
      expect(r.json.proposals).toBeUndefined();
    }
  });

  test('stale, future, malformed and projectless hosts are reported unknown and never used', () => {
    const bad = [host('stale', { readAt: iso(NOW - 15 * MINUTE - 1000) }), host('future', { readAt: iso(NOW + 1000) }),
      host('caps', { capabilities: { providers: 'none' } }), host('noproject', { projectId: undefined }),
      host('when', { readAt: 'not a date' }), 'not a host'];
    const fx = fixture(bad);
    const r = fx.withLinked();
    expect(r.exitCode).toBe(2);
    expect(r.json.reason).toBe(fx.today().json.reason);
    expect(r.json.linkedHosts.map((h) => [h.index, h.state])).toEqual(bad.map((_, i) => [i, 'unknown']));
    expect(r.json.linkedHosts.map((h) => h.reason)).toEqual([expect.stringMatching(/stale/), expect.stringMatching(/future/),
      expect.stringMatching(/capabilities/), expect.stringMatching(/projectId/), expect.stringMatching(/readAt/),
      expect.stringMatching(/host/)]);
    const edge = fixture([...bad, host('iobox', { readAt: iso(NOW - 15 * MINUTE) })]).withLinked();
    expect(edge.exitCode).toBe(0);
    for (const seat of seats(edge.json).filter((s) => s.lab === 'openai')) expect(seat.placement.label).toBe('iobox');
    expect(edge.json.linkedHosts.at(-1)).toEqual({ index: 6, environmentId: 'env-iobox', label: 'iobox', state: 'pass' });
  });

  test('an Opus fallback the first read serves is not a gap, so a linked Fable never replaces it', () => {
    const fx = fixture([host('iobook')], caps({ claudeModels: ['claude-opus-5-5'] }), caps());
    expect(fx.without().json.proposals[0].fallback.from).toBe('claude-fable-5-2');
    for (const r of [fx.withLinked(), fx.noReread(), fx.today()]) {
      expect(r.exitCode).toBe(0);
      for (const seat of seats(r.json).filter((s) => s.lab === 'claude')) {
        expect([seat.target.model, seat.fallback.from, seat.placement, seat.reason])
          .toEqual(['claude-opus-5-5', 'claude-fable-5-2', undefined, undefined]);
      }
    }
  });

  test('an unreadable or malformed file exits 1', () => {
    const fx = fixture([host('iobook')]);
    for (const content of ['not json', '[]', { format: 'other', hosts: [] }, { format: 'axstack-linked-capabilities/1' }]) {
      const file = fx.write('bad.json', typeof content === 'string' ? content : JSON.stringify(content));
      const r = run([...fx.base, '--linked-capabilities', file]);
      expect([r.exitCode, r.stdout], String(content)).toEqual([1, '']);
    }
    const missing = run([...fx.base, '--linked-capabilities', join(fx.dir, 'absent.json')]);
    expect([missing.exitCode, missing.stdout]).toEqual([1, '']);
  });

  test('the flag is council only and needs --capabilities', () => {
    const fx = fixture([host('iobook')]);
    const flag = ['--linked-capabilities', fx.linkedFile];
    const tail = fx.base.slice(5);
    for (const [args, message] of [
      [['--role', 'axstack-author', ...flag, ...fx.base.slice(3)], '--linked-capabilities applies only to --council'],
      [['--race', 'standard', ...flag, ...fx.base.slice(3)], '--race does not take --linked-capabilities'],
      [['--council', ...flag, ...tail], '--linked-capabilities requires --capabilities'],
      [['--council', '--evidence', fx.linkedFile, ...flag], '--evidence takes only'],
    ]) {
      const r = run(args);
      expect([r.exitCode, r.stdout], args.join(' ')).toEqual([1, '']);
      expect(r.stderr, args.join(' ')).toContain(message);
    }
  });

  test('Council evidence built from a placed plan passes --evidence unchanged', () => {
    const fx = fixture([host('iobook')]);
    const plan = fx.withLinked().json;
    const sha = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
    const brief = `${plan.seatRules} Frozen brief`;
    const packet = `${plan.seatRules}\n## A\none\n## B\ntwo\n## C\nthree`;
    const seat = (s, run, extra) => ({ lab: s.lab, model: s.target.model, effort: Object.values(s.target.options)[0], run,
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

  test('--help documents the flag, its file shape, freshness, order and read-only use', () => {
    const r = run(['--help']);
    expect(r.exitCode).toBe(0);
    for (const token of ['--linked-capabilities FILE', 'axstack-linked-capabilities/1', 'environmentId', 'projectId',
      'readAt', '15 minutes', 'file order', 'linkedHosts', 'placement', 'only reads',
      '--capabilities-reread FILE', 'action "reread"', 'rereadAfterSeconds 30', 'catalog re-read']) {
      expect(r.stdout).toContain(token);
    }
  });
});

describe('review round 1: the first read decides which seats are missing and why', () => {
  const held = (r, today) => {
    expect([r.exitCode, r.json.action, r.json.reason]).toEqual([2, 'held', today.json.reason]);
    expect(r.json).not.toHaveProperty('proposals');
  };

  test('a routing denial in the first read holds with a linked host, a permissive re-read or both', () => {
    const denied = caps();
    denied.providers[0].canRunCrossProviderChildTask = false;
    const inherited = { ...caps(), inheritedProviderInstanceId: 'claudeAgent' };
    inherited.providers = inherited.providers.filter((p) => p.providerInstanceId !== 'codex');
    inherited.providers[0].canRunCrossProviderChildTask = false;
    for (const driver of [denied, inherited]) {
      const fx = fixture([host('iobook')], driver, caps());
      const today = fx.without();
      expect([today.exitCode, today.json.action]).toEqual([2, 'held']);
      expect(today.json.reason).toContain('canRunCrossProviderChildTask is not true');
      for (const r of [fx.noReread(), fx.today(), fx.withLinked()]) held(r, today);
    }
  });

  test('a malformed re-read or first read exits 1 and a malformed linked host is skipped', () => {
    const fx = fixture([host('iobook')]);
    const blankProvider = { providers: [...caps().providers, {}] };
    const nullModel = caps();
    nullModel.providers[0].models.push(null);
    for (const bad of [blankProvider, nullModel, 'null', 'false']) {
      const r = run([...fx.base, '--capabilities-reread', fx.write('bad.json', bad)]);
      expect([r.exitCode, r.stdout], JSON.stringify(bad)).toEqual([1, '']);
      expect(r.stderr).toContain('--capabilities-reread');
    }
    const first = run(['--council', '--capabilities', fx.write('first.json', blankProvider), ...fx.base.slice(5)]);
    expect([first.exitCode, first.stdout]).toEqual([1, '']);
    expect(first.stderr).toContain('--capabilities');
    const r = fixture([host('blank', { capabilities: blankProvider }), host('nullmodel', { capabilities: nullModel }),
      host('iobook')]).withLinked();
    expect(r.exitCode).toBe(0);
    expect(r.json.linkedHosts.map((h) => [h.state, h.reason])).toEqual([['unknown', expect.stringMatching(/capabilities/)],
      ['unknown', expect.stringMatching(/capabilities/)], ['pass', undefined]]);
    for (const seat of seats(r.json).filter((s) => s.lab === 'openai')) expect(seat.placement.label).toBe('iobook');
  });

  test('a model --catalog-dir excludes is never bound locally and the re-read is intersected too', () => {
    const fx = fixture([host('iobook')], caps(), caps(), { catalogOmit: [ASTRA] });
    const today = fx.without();
    expect([today.exitCode, today.json.action]).toEqual([2, 'held']);
    for (const r of [fx.noReread(), fx.today(), fx.withLinked()]) held(r, today);
    const remote = fixture([host('iobook')], caps({ codexModels: ['gpt-6.2-sol'] }), caps(), { catalogOmit: [ASTRA] })
      .withLinked();
    expect(remote.exitCode).toBe(0);
    for (const seat of seats(remote.json).filter((s) => s.lab === 'openai')) {
      expect([seat.placement?.label, seat.reason]).toEqual(['iobook', undefined]);
    }
  });

  test('readAt must be RFC 3339 with a real calendar date and time', () => {
    const states = (now, readAts) => fixture(readAts.map((readAt, i) => host(`h${i}`, { readAt })), undefined, undefined,
      { now }).withLinked().json.linkedHosts.map((h) => h.state);
    expect(states(Date.parse('2026-03-02T12:05:00Z'), ['2026-02-30T12:00:00Z'])).toEqual(['unknown']);
    expect(states(NOW, ['2026-12-12 11:59:00Z', '2026-12-12T11:59:00', '2026-12-12T11:59:60Z', '2026-12-12T24:00:00Z',
      '2026-12-12T13:59:00+02:00', '2026-12-12t11:59:00.5z'])).toEqual(['unknown', 'unknown', 'unknown', 'unknown',
      'pass', 'pass']);
  });

  test('the reread action names every seat the first read lacks, before any widening', () => {
    const driver = caps({ codexModels: ['gpt-6.2-sol'], googleModels: [] });
    const r = fixture([host('iobook', { capabilities: caps({ googleModels: [] }) })], driver).noReread();
    expect([r.exitCode, r.json.action]).toEqual([2, 'reread']);
    expect(r.json.seats).toEqual([{ kind: 'proposal', lab: 'openai', model: ASTRA },
      { kind: 'proposal', lab: 'google', model: 'gemini-4-neon' }, { kind: 'judge', lab: 'openai', model: ASTRA },
      { kind: 'judge', lab: 'google', model: 'gemini-4-neon' }]);
  });

  test('reread, linked pick and linked hold results never grant authority', () => {
    const plans = [fixture(undefined).without(), fixture([host('iobook')]).noReread(), fixture([host('iobook')]).withLinked(),
      fixture([host('iobook', { capabilities: caps({ codexModels: [] }) })]).withLinked()];
    expect(plans.map((r) => [r.exitCode, r.json.action, r.json.grantsAuthority])).toEqual([[2, 'reread', false],
      [2, 'reread', false], [0, 'pick', false], [2, 'held', false]]);
  });
});

// Captured at 216fe799 before the planner extraction, so that pick() and bare CLI output stay byte-identical.
describe('characterisation: pick() and bare Council output', () => {
  const sha = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
  const exhausted = { openai: { lab: 'openai', state: 'exhausted', headroom: 0 } };
  const PICKS = {
    'catalog gap': [{ phase: 'recovery', catalogs: catalogs([ASTRA]) }, '42ad0e85d65833f771b3457a9b0d071770c04ab925334bbebfa793c6888369aa'],
    'fable catalog fallback': [{ phase: 'recovery', catalogs: catalogs(['claude-fable-5-2']) }, '4af9eacb90dd1115745ad84394bded02499b818f456b13d4722c73433609d563'],
    'fable gate fallback': [{ phase: 'spec', catalogs: catalogs(), pools: { claude: { lab: 'claude', state: 'ok', headroom: 5,
      fable: { councilOk: false } } } }, '8e05284e8b9855d8f75225131f584462c6295746bc23fae22a48e3d352fc3551'],
    'exhausted pool': [{ phase: 'recovery', catalogs: catalogs(), pools: exhausted }, '4bc5757f5fae92e765de78ba883b61a2ae10433d90b1b228965db0d25f80765b'],
    'exhausted pool and gap': [{ phase: 'recovery', catalogs: catalogs([ASTRA]), pools: exhausted }, 'a937d9f549a832a207ee67cd3d0e97253a9e16aad79db83b7a03a59793be3c75'],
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
    'served panel': [() => fixture(undefined, caps()).without(), 'ac67a7168bba6ba8e1939029014a0062fa3788479103a7458600e4f253c13bb1'],
    'opus fallback': [() => fixture(undefined, caps({ claudeModels: ['claude-opus-5-5'] })).without(), '59df297b84749c572d733dbf44be42e2cb7489f844641a55cf7da154b19e689e'],
    'reread action': [() => fixture(undefined).without(), '4a4482b4fe394b2831d3f3174b6eb9b6cbf5a0e0aeb12ed001dfc798b2f81184'],
    'quota hold': [() => { const fx = fixture(undefined, caps()); return fx.without('--cache-file', cache(fx)); }, '40164b99d5417f8dcc65374ae289ffab149a2fd6240fc8da092840861e43a733'],
    'author role': [() => { const fx = fixture(undefined, caps()); return run(['--role', 'axstack-author', ...fx.base.slice(3)]); },
      '3f684a3bd58a542e2c7a5b088b187bcb8a1b03c4e9f42890aff60986737b25e1'],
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
    canRunCrossProviderChildTask: true, constraints: [], models: ['claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5',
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

const DRIVER_OF = { claude: 'claudeAgent', openai: 'codex', google: 'antigravity' };
const parented = (c, parent) => ({ ...c, inheritedProviderInstanceId: parent });
const tweak = (c, id, patch) => ({ ...c, providers: c.providers.map((p) => (p.providerInstanceId === id ? { ...p, ...patch } : p)) });
const LACKS_ASTRA = parented(caps({ codexModels: ['gpt-6.2-sol'] }), 'claudeAgent');

describe('review round 2: one source per seat under the first read parent', () => {
  const openaiSeats = (plan) => seats(plan).filter((s) => s.lab === 'openai');

  test('a re-read or linked host that changes the parent never clears a target denial', () => {
    const denied = tweak(parented(caps(), 'codex'), 'codex', { canRunCrossProviderChildTask: false });
    const allowed = parented(caps(), 'codex');
    const reread = fixture(undefined, LACKS_ASTRA, denied).today();
    expect([reread.exitCode, reread.json.action]).toEqual([2, 'held']);
    const control = fixture(undefined, LACKS_ASTRA, allowed).today();
    for (const seat of openaiSeats(control.json)) expect(seat.reason).toBe('catalog re-read');
    const linked = fixture([host('bad', { capabilities: denied }), host('good', { capabilities: allowed })], LACKS_ASTRA).withLinked();
    for (const seat of openaiSeats(linked.json)) expect(seat.placement.label).toBe('good');
    expect(fixture([host('bad', { capabilities: denied })], LACKS_ASTRA).withLinked().json.action).toBe('held');
    // A genuine same-provider parent in the first read exempts the same host only, never a linked one.
    const sameParent = parented(caps({ codexModels: ['gpt-6.2-sol'] }), 'codex');
    const same = fixture(undefined, sameParent, denied).today();
    for (const seat of openaiSeats(same.json)) expect(seat.reason).toBe('catalog re-read');
    expect(fixture([host('bad', { capabilities: denied })], sameParent).withLinked().json.action).toBe('held');
  });

  test('one strict validator: booleans and models required, string or boolean values, null options, no duplicates', () => {
    const fx = fixture([host('iobook')]);
    const codex = caps().providers[0];
    const bad = {
      'missing cross boolean': tweak(caps(), 'codex', { canRunCrossProviderChildTask: undefined }),
      'missing child boolean': tweak(caps(), 'codex', { canRunChildTask: undefined }),
      'missing models': tweak(caps(), 'codex', { models: undefined }),
      'numeric values': tweak(caps(), 'codex', { models: [{ id: ASTRA, options: [{ id: 'reasoningEffort', values: [1, 2] }] }] }),
      'duplicate codex': { providers: [...caps().providers, { ...codex, canRunCrossProviderChildTask: false }] },
    };
    for (const [name, value] of Object.entries(bad)) {
      const json = JSON.parse(JSON.stringify(value));
      for (const args of [['--council', '--capabilities', fx.write('first.json', json), ...fx.base.slice(5)],
        ['--role', 'axstack-author', '--capabilities', fx.write('first.json', json), ...fx.base.slice(5)],
        [...fx.base, '--capabilities-reread', fx.write('again.json', json)]]) {
        const r = run(args);
        expect([r.exitCode, r.stdout], `${name}: ${args[0]}`).toEqual([1, '']);
      }
      const r = fixture([host('bad', { capabilities: json }), host('iobook')]).withLinked();
      expect([r.exitCode, r.json.linkedHosts[0].state], name).toEqual([0, 'unknown']);
      for (const seat of openaiSeats(r.json)) expect(seat.placement.label, name).toBe('iobook');
    }
    const nullOptions = { ...caps(), providers: [...caps().providers.slice(0, 2), { ...caps().providers[2],
      models: [...caps().providers[2].models, { id: 'gemini-4-hydrogen', options: null }] }] };
    expect(fixture(undefined, nullOptions).without().exitCode).toBe(0);
    const placed = fixture([host('nulls', { capabilities: nullOptions })], LACKS_ASTRA).withLinked();
    expect([placed.exitCode, placed.json.linkedHosts[0].state]).toEqual([0, 'pass']);
  });

  test('the real orchestrator_capabilities payload passes for every role and as a linked host', () => {
    const fx = fixture([host('real', { capabilities: REAL })], REAL);
    expect(fx.without().exitCode).toBe(0);
    expect(run(['--role', 'axstack-author', ...fx.base.slice(3)]).exitCode).toBe(0);
    const linked = fixture([host('real', { capabilities: REAL })], LACKS_ASTRA).withLinked();
    expect([linked.exitCode, linked.json.linkedHosts[0].state]).toEqual([0, 'pass']);
  });

  test('a wrong-driver host never hides a later valid host', () => {
    const noCodex = { providers: caps().providers.filter((p) => p.providerInstanceId !== 'codex') };
    const wrong = tweak(caps(), 'codex', { driverKind: 'opencode' });
    const r = fixture([host('wrong', { capabilities: wrong }), host('good')], noCodex).withLinked();
    expect(r.exitCode).toBe(0);
    for (const seat of openaiSeats(r.json)) expect(seat.placement.label).toBe('good');
  });

  test('an exhausted pool with a missing model holds and never asks for a re-read', () => {
    const fx = fixture([host('iobook')]);
    const cache = fx.write('cache.json', { version: 1, fetchedAt: iso(NOW), accounts: {}, holds: { openai: iso(NOW + 3600_000) } });
    for (const r of [fx.without('--cache-file', cache), run([...fx.base, '--cache-file', cache,
      '--capabilities-reread', fx.write('again.json', caps()), '--linked-capabilities', fx.linkedFile])]) {
      expect([r.exitCode, r.json.action]).toEqual([2, 'held']);
      expect(r.json).not.toHaveProperty('proposals');
    }
  });

  test('readAt and --now compare as exact instants at both freshness bounds', () => {
    const states = (now, readAts) => fixture(readAts.map((readAt, i) => host(`h${i}`, { readAt })), undefined, undefined, { now })
      .withLinked().json.linkedHosts.map((h) => h.state);
    expect(states(NOW, ['2026-12-12T12:00:00.0004Z', '2026-12-12T12:00:00.000Z', '2026-12-12T11:45:00Z',
      '2026-12-12T11:44:59.9999Z'])).toEqual(['unknown', 'pass', 'pass', 'unknown']);
    expect(states('2026-12-12T12:00:00.0004Z', ['2026-12-12T12:00:00.0004Z', '2026-12-12T12:00:00.0005Z',
      '2026-12-12T11:45:00.0004Z', '2026-12-12T11:45:00.0003Z'])).toEqual(['pass', 'unknown', 'pass', 'unknown']);
  });

  test('a local Opus beats a linked Fable, also when only the re-read supplies Opus', () => {
    const noClaude = caps({ claudeModels: [] });
    const viaReread = fixture([host('iobook')], noClaude, caps({ claudeModels: ['claude-opus-5-5'] })).withLinked();
    expect(viaReread.exitCode).toBe(0);
    for (const seat of seats(viaReread.json).filter((s) => s.lab === 'claude')) {
      expect([seat.target.model, seat.reason, seat.placement, seat.fallback?.from])
        .toEqual(['claude-opus-5-5', 'catalog re-read', undefined, 'claude-fable-5-2']);
    }
    const viaHost = fixture([host('iobook')], noClaude).withLinked();
    for (const seat of seats(viaHost.json).filter((s) => s.lab === 'claude')) {
      expect([seat.target.model, seat.placement?.label, seat.fallback]).toEqual(['claude-fable-5-2', 'iobook', undefined]);
    }
  });
});

describe('generic: single-mutation matrix with a raw-JSON oracle', () => {
  const effort = (t) => Object.values(t.options)[0];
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
  const parentOk = (first, id) => !first.inheritedProviderInstanceId || first.inheritedProviderInstanceId === id
    || crossOk(first, first.inheritedProviderInstanceId);
  const sourceOf = (seat) => seat.placement ? `host:${seat.placement.label}` : seat.reason === 'catalog re-read' ? 'reread' : 'first';
  function oracle(input, plan) {
    for (const seat of seats(plan)) {
      const t = seat.target;
      const id = t.providerInstanceId;
      expect(parentOk(input.first, id), seat.lab).toBe(true);
      if (seat.placement) {
        const h = input.hosts.find((x) => x.environmentId === seat.placement.environmentId);
        expect(plan.linkedHosts.find((x) => x.environmentId === h.environmentId).state).toBe('pass');
        expect([serves(h.capabilities, t, seat.lab), crossOk(h.capabilities, id)], seat.lab).toEqual([true, true]);
        expect([t.environmentId, t.projectId]).toEqual([h.environmentId, h.projectId]);
      } else {
        const raw = seat.reason === 'catalog re-read' ? input.reread : input.first;
        expect(serves(raw, t, seat.lab), seat.lab).toBe(true);
        expect(input.first.inheritedProviderInstanceId === id || crossOk(raw, id), seat.lab).toBe(true);
      }
      expect(effort(t)).toBe('high');
    }
  }
  const good = parented(caps(), 'claudeAgent');
  const base = () => ({ first: LACKS_ASTRA, reread: LACKS_ASTRA, hosts: [host('a', { capabilities: good }),
    host('b', { capabilities: good })], cache: false });
  const deny = (c) => tweak(c, 'codex', { canRunCrossProviderChildTask: false });
  const MUTATIONS = {
    baseline: [(x) => x, 'host:a'],
    'reread serves': [(x) => ({ ...x, reread: good }), 'reread'],
    'reread reparents to a denied target': [(x) => ({ ...x, reread: deny(parented(caps(), 'codex')) }), 'host:a'],
    'reread lacks the option': [(x) => ({ ...x, reread: caps({ codexEfforts: ['low', 'medium'] }) }), 'host:a'],
    'host a wrong driver': [(x) => ({ ...x, hosts: [host('a', { capabilities: tweak(good, 'codex', { driverKind: 'opencode' }) }),
      x.hosts[1]] }), 'host:b'],
    'host a denies cross': [(x) => ({ ...x, hosts: [host('a', { capabilities: deny(good) }), x.hosts[1]] }), 'host:b'],
    'host a reparents to a denied target': [(x) => ({ ...x, hosts: [host('a', { capabilities: deny(parented(caps(), 'codex')) }),
      x.hosts[1]] }), 'host:b'],
    'host a lacks the option': [(x) => ({ ...x, hosts: [host('a', { capabilities: caps({ codexEfforts: ['medium'] }) }),
      x.hosts[1]] }), 'host:b'],
    'host a stale': [(x) => ({ ...x, hosts: [host('a', { capabilities: good, readAt: '2026-12-12T11:44:59.9999Z' }), x.hosts[1]] }),
      'host:b'],
    'host a future by a fraction': [(x) => ({ ...x, hosts: [host('a', { capabilities: good,
      readAt: '2026-12-12T12:00:00.0001Z' }), x.hosts[1]] }), 'host:b'],
    'host a duplicate codex': [(x) => ({ ...x, hosts: [host('a', { capabilities: { ...good, providers: [...good.providers,
      deny(good).providers[0]] } }), x.hosts[1]] }), 'host:b'],
    'host a duplicate option': [(x) => ({ ...x, hosts: [host('a', { capabilities: tweak(good, 'codex', { models: [{ id: ASTRA,
      options: [{ id: 'reasoningEffort', values: ['low'] }, { id: 'reasoningEffort', values: ['high'] }] }] }) }), x.hosts[1]] }),
    'host:b'],
    'host a numeric value': [(x) => ({ ...x, hosts: [host('a', { capabilities: tweak(good, 'antigravity', { models: [{
      id: 'gemini-4-neon', options: [{ id: 'thought_level', values: [3] }] }] }) }), x.hosts[1]] }), 'host:b'],
    'host a null options elsewhere': [(x) => ({ ...x, hosts: [host('a', { capabilities: tweak(good, 'antigravity', { models: [
      ...good.providers[2].models, { id: 'gemini-4-hydrogen', options: null }] }) }), x.hosts[1]] }), 'host:a'],
    'first parent denies cross': [(x) => ({ ...x, first: tweak(LACKS_ASTRA, 'claudeAgent', { canRunCrossProviderChildTask: false }) }),
      'held'],
    'openai pool exhausted': [(x) => ({ ...x, cache: true }), 'held'],
    'no hosts': [(x) => ({ ...x, hosts: [] }), 'held'],
  };
  const runInput = (input) => {
    const fx = fixture(input.hosts, input.first, input.reread);
    const extra = input.cache ? ['--cache-file', fx.write('cache.json', { version: 1, fetchedAt: iso(NOW), accounts: {},
      holds: { openai: iso(NOW + 3600_000) } })] : [];
    return run([...fx.base, ...extra, '--capabilities-reread', fx.write('reread.json', input.reread),
      '--linked-capabilities', fx.linkedFile]);
  };
  test.each(Object.keys(MUTATIONS))('%s', (name) => {
    const [mutate, expected] = MUTATIONS[name];
    const input = mutate(base());
    const r = runInput(input);
    if (expected === 'held') {
      expect([r.exitCode, r.json.action]).toEqual([2, 'held']);
      expect(r.json).not.toHaveProperty('proposals');
      return;
    }
    expect(r.exitCode, r.stdout).toBe(0);
    oracle(input, r.json);
    expect([...new Set(seats(r.json).filter((s) => s.lab === 'openai').map(sourceOf))]).toEqual([expected]);
    for (const seat of seats(r.json).filter((s) => s.lab !== 'openai')) expect(sourceOf(seat)).toBe('first');
    // Deleting a host no seat uses leaves every binding unchanged.
    const used = new Set(seats(r.json).map((s) => s.placement?.environmentId).filter(Boolean));
    const pruned = runInput({ ...input, hosts: input.hosts.filter((h) => used.has(h.environmentId)) });
    expect(seats(pruned.json)).toEqual(seats(r.json));
    // Removing every source that serves the gap holds without partial delegates.
    const lacking = { ...input, reread: LACKS_ASTRA, hosts: input.hosts.filter((h) => !serves(h.capabilities,
      openaiSeats(r.json)[0].target, 'openai')) };
    const none = runInput(lacking);
    expect([none.exitCode, none.json.action, none.json.proposals]).toEqual([2, 'held', undefined]);
  });
  const openaiSeats = (plan) => seats(plan).filter((s) => s.lab === 'openai');
});

describe('review round 3', () => {
  const openaiSeats = (plan) => seats(plan).filter((s) => s.lab === 'openai');

  test.each(['enabled', 'installed'])('a --catalog-dir instance with %s false is never bound locally by a re-read', (flag) => {
    const off = (c) => (c.instanceId === 'codex' ? { ...c, [flag]: false } : c);
    const held = fixture(undefined, LACKS_ASTRA, caps(), { catalogOmit: [], catalogPatch: off }).today();
    expect([held.exitCode, held.json.action]).toEqual([2, 'held']);
    const remote = fixture([host('iobook')], LACKS_ASTRA, caps(), { catalogOmit: [], catalogPatch: off }).withLinked();
    expect(remote.exitCode).toBe(0);
    for (const seat of openaiSeats(remote.json)) expect([seat.placement?.label, seat.reason]).toEqual(['iobook', undefined]);
  });

  test('duplicate option or model ids are rejected on every read, including a frozen seat', () => {
    const dupOption = tweak(caps(), 'codex', { models: [{ id: ASTRA, options: [{ id: 'reasoningEffort', values: ['low'] },
      { id: 'reasoningEffort', values: ['high'] }] }, { id: 'gpt-6.2-sol', options: [] }] });
    const dupModel = tweak(caps(), 'codex', { models: [{ id: ASTRA, options: [{ id: 'reasoningEffort', values: ['low'] }] },
      ...caps().providers[0].models] });
    const gapWithDup = tweak(caps(), 'codex', { models: [{ id: 'gpt-6.2-sol', options: [{ id: 'reasoningEffort', values: ['low'] },
      { id: 'reasoningEffort', values: ['high'] }] }] });
    const fx = fixture([host('iobook')]);
    for (const [name, bad] of Object.entries({ dupOption, dupModel, gapWithDup })) {
      for (const args of [['--council', '--capabilities', fx.write('first.json', bad), ...fx.base.slice(5)],
        [...fx.base, '--capabilities-reread', fx.write('again.json', bad)]]) {
        const r = run(args);
        expect([r.exitCode, r.stdout], `${name} ${args[1]}`).toEqual([1, '']);
        expect(r.stderr, name).toContain('duplicate');
      }
      const r = fixture([host('dup', { capabilities: bad }), host('iobook')]).withLinked();
      expect([r.exitCode, r.json.linkedHosts[0].state], name).toEqual([0, 'unknown']);
      for (const seat of openaiSeats(r.json)) expect(seat.placement.label, name).toBe('iobook');
    }
  });

  test('compact and colon offsets compare exactly at both bounds and four-digit years stay literal', () => {
    const states = (now, readAts) => {
      const r = fixture(readAts.map((readAt, i) => host(`h${i}`, { readAt })), undefined, undefined, { now }).withLinked();
      expect(r.stdout, r.stderr).not.toBe('');
      return r.json.linkedHosts.map((h) => h.state);
    };
    expect(states('2026-12-12T17:30:00.0004+0530', ['2026-12-12T17:30:00.0004+05:30', '2026-12-12T12:00:00.0005Z',
      '2026-12-12T17:15:00.0004+0530', '2026-12-12T11:45:00.0003Z'])).toEqual(['pass', 'unknown', 'pass', 'unknown']);
    expect(states('2026-12-12T12:00:00.0004Z', ['2026-12-12T17:30:00.0004+0530', '2026-12-12T17:30:00.0005+0530']))
      .toEqual(['pass', 'unknown']);
    expect(states('1999-03-01T00:00:00Z', ['0099-03-01T00:00:00Z', '1999-02-28T23:50:00Z'])).toEqual(['unknown', 'pass']);
    expect(states('0099-03-01T00:05:00Z', ['0099-03-01T00:00:00Z', '0099-02-29T00:00:00Z'])).toEqual(['pass', 'unknown']);
  });

  test('a --now form outside RFC 3339 with Z, +HH:MM or +HHMM exits 1', () => {
    const fx = fixture(undefined, caps());
    for (const now of ['Dec 12 2026 12:00:00 GMT', '2026-12-12 12:00:00Z', '2026-12-12T12:00:00', '2026-12-12T12:00:00+05']) {
      const args = [...fx.base];
      args[args.indexOf('--now') + 1] = now;
      const r = run(args);
      expect([r.exitCode, r.stdout], now).toEqual([1, '']);
      expect(r.stderr, now).toContain('--now');
    }
  });
});
