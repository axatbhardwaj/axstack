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
function fixture(linked, driver = caps({ codexModels: ['gpt-6.2-sol'] }), reread = driver, { now = NOW, catalogOmit } = {}) {
  const dir = makeTempDir(join(Bun.env.TMPDIR ?? '/tmp', 'axstack-placement-'));
  const write = (name, value) => {
    const file = join(dir, name);
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  };
  const usage = [hub([account('c1', 'claudeAgent', [weekly(30), scoped('Fable', 20)]),
    account('x1', 'codex', [weekly(20, 84, 'primary')])]), agy({ neonWeekly: 0.7 })];
  const base = ['--council', '--phase', 'recovery', '--capabilities', write('caps.json', driver),
    '--settings', write('settings.json', settings()), '--usage-file', write('usage.json', usage), '--now', iso(now), '--json'];
  if (catalogOmit) {
    mkdirSync(join(dir, 'caches'));
    for (const c of catalogs(catalogOmit)) write(join('caches', `${c.instanceId}.json`), c);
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
