import { afterAll, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { decide, projectQuietFacts, reportFacts, version } from '../../skills/axstack/workflows/review-manager.mjs';
import { reviewRuntime } from '../../skills/axstack/workflows/review-manager-runtime.mjs';
import { reviewManager } from '../../skills/axstack/workflows/review-manager-workflow.mjs';

const history = await Bun.file(`${import.meta.dir}/fixtures/review-manager-predecessor.json`).json();
const runId = '00000000-0000-4000-8000-000000000001';
const hash = (value) => new Bun.CryptoHasher('sha256').update(value).digest('hex');

const quietTermIds = [
  'observations', 'continuity', 'identity', 'discovery', 'pr-list', 'full-pass-age',
  'thread-readbacks', 'ownership', 'prior-pass', 'lane-idle', 'pending-work',
];

const effect = (run) => ({ run, *[Symbol.iterator]() { return yield run; } });
const gen = (factory) => effect(async () => {
  const operations = factory();
  let next = operations.next();
  while (!next.done) next = operations.next(await next.value());
  return next.value;
});

async function runWorkflow({ mode = 'shadow', factsOverride, discoveryOverride, inventoryOverride } = {}) {
  const fixture = structuredClone(history.quiet);
  const scheduledAt = new Date(Math.floor(Date.parse(fixture.input.observedAt) / 1_800_000) * 1_800_000).toISOString();
  const values = new Map();
  const steps = [];
  let reapCalled = false;
  let transaction = false;
  let quietFactsInput = null;
  const bindings = { mode, project: '/fixture/project' };

  Object.assign(globalThis, {
    Schema: {
      Json: {}, String: {}, Number: {}, Boolean: {}, Struct: (shape) => shape, Literals: (items) => items,
      Array: (item) => [item], optional: (item) => item, NullOr: (item) => item,
    },
    Option: { isSome: (option) => option.value !== undefined },
    Effect: {
      gen,
      fail: (error) => effect(() => { throw error; }),
      tryPromise: ({ try: work, catch: map }) => effect(async () => {
        try { return await work(); } catch (error) { throw map(error); }
      }),
    },
    T3: {
      Tick: {}, every: (interval) => interval, workflow: (_name, config, body) => ({ config, body }),
      runs: () => effect(() => []),
      step: (name, _schema, work) => effect(async () => {
        steps.push(name);
        try { return await work.run(); } catch (error) { throw Object.assign(error, { step: name }); }
      }),
      store: {
        transaction: (work) => effect(async () => {
          transaction = true;
          try { return await work.run(); } finally { transaction = false; }
        }),
        entry: (key) => ({
          get: effect(() => ({ value: values.get(key) })),
          set: (val) => effect(() => {
            if (!transaction) throw new Error('write escaped the store transaction');
            values.set(key, val);
          }),
        }),
      },
    },
  });

  const wf = reviewManager({
    binding: async () => bindings,
    importProgress: async () => fixture.progress,
    reap: async () => { reapCalled = true; return null; },
    discover: async () => ({
      status: 'pass', login: fixture.input.login, repository: fixture.input.repository,
      searches: fixture.input.searches, prs: [fixture.pr], ...discoveryOverride,
    }),
    inventory: async () => ({
      coverage: 'pass', observedAt: fixture.input.observedAt,
      inventory: fixture.input.inventory, prior: fixture.input.prior, flagged: [],
      ...inventoryOverride,
    }),
    quietFacts: async (_config, _progress, input) => {
      quietFactsInput = input;
      if (factsOverride) return factsOverride;
      return projectQuietFacts({
        version: 2,
        terms: quietTermIds.map((id) => ({ id, status: 'pass', evidence: id === 'pending-work' ? { holds: ['- none'] } : {} })),
      });
    },
  });
  const result = await wf.body({ scheduledAt }, { id: runId }).run();
  return { wf, result, steps, reapCalled, quietFactsInput, scheduledAt };
}

test('native workflow decides quiet with no reap receipt and omits reap from reports', async () => {
  const shadow = await runWorkflow({ mode: 'shadow' });
  expect(shadow.wf.config.version).toBe(2);
  expect(version).toBe(2);
  expect(shadow.result).toEqual({ decision: 'quiet', reasons: [] });
  expect(shadow.reapCalled).toBe(false);
  expect(shadow.steps).not.toContain('read-reap-receipt');
  expect(shadow.quietFactsInput).not.toHaveProperty('reap');

  const reported = await runWorkflow({ mode: 'report' });
  expect(reported.result.decision).toBe('quiet');
  expect(reported.result.reasons).toEqual([]);
  expect(reported.result.report).not.toHaveProperty('reap');
  expect(reported.result.report.terms.some((t) => t.id === 'reap')).toBe(false);
  expect(reported.wf.config.returns.report).not.toHaveProperty('reap');
});

test('predecessor quiet-facts report containing a reap term is still accepted and ignored', async () => {
  const withLegacyReap = projectQuietFacts({
    version: 2,
    terms: [
      ...quietTermIds.map((id) => ({ id, status: 'pass', evidence: id === 'pending-work' ? { holds: ['- none'] } : {} })),
      { id: 'reap', status: 'fail', evidence: { exitCode: 2, dockerAvailable: false } },
    ],
  });
  const shadow = await runWorkflow({ mode: 'shadow', factsOverride: withLegacyReap });
  expect(shadow.result).toEqual({ decision: 'quiet', reasons: [] });

  const rawWithLegacyReap = {
    version: 2,
    holdCount: 0,
    terms: [
      ...quietTermIds.map((id) => ({ id, status: 'pass' })),
      { id: 'reap', status: 'unknown' },
    ],
  };
  const scheduledAt = '2026-11-26T22:00:00.000Z';
  const obs = {
    discovery: { status: 'pass', prs: [] },
    inventory: { coverage: 'pass', observedAt: '2026-11-26T22:10:00.000Z', flagged: [], prior: null, ownerUpdatedAt: null },
    facts: rawWithLegacyReap,
  };
  expect(decide(obs, scheduledAt)).toEqual([]);
  const report = reportFacts(runId, scheduledAt, { sourceSha: 'a'.repeat(64), prior: 'p1', schedule: 's1' }, obs);
  expect(report).not.toHaveProperty('reap');
  expect(report.terms.some((t) => t.id === 'reap')).toBe(false);
});

test('every remaining non-reap fact still blocks quiet exit', () => {
  const scheduledAt = '2026-11-26T22:00:00.000Z';
  const base = () => ({
    discovery: { status: 'pass', prs: [] },
    inventory: { coverage: 'pass', observedAt: '2026-11-26T22:10:00.000Z', flagged: [], prior: null, ownerUpdatedAt: null },
    facts: { version: 2, holdCount: 0, terms: quietTermIds.map((id) => ({ id, status: 'pass' })) },
  });
  expect(decide(base(), scheduledAt)).toEqual([]);
  const badSlot = base(); badSlot.inventory.observedAt = '2026-11-26T23:00:00.000Z';
  expect(decide(badSlot, scheduledAt)).toContain('slot-observation:unknown');
  const badCoverage = base(); badCoverage.inventory.coverage = 'unknown';
  expect(decide(badCoverage, scheduledAt)).toContain('project-coverage:unknown');
  const badDiscovery = base(); badDiscovery.discovery.status = 'unknown';
  expect(decide(badDiscovery, scheduledAt)).toContain('safe-6:unknown');
  const reply = base(); reply.inventory.flagged = [{ id: 't1', status: 'reply' }];
  expect(decide(reply, scheduledAt)).toContain('flagged-reply');
  const unknownFlag = base(); unknownFlag.inventory.flagged = [{ id: 't1', status: 'unknown' }];
  expect(decide(unknownFlag, scheduledAt)).toContain('flagged-history:unknown');
  const wedged = base(); wedged.inventory.ownerUpdatedAt = '2026-11-26T20:00:00.000Z';
  expect(decide(wedged, scheduledAt)).toContain('wedged-owner');
  const failTerm = base(); failTerm.facts.terms[0].status = 'fail';
  expect(decide(failTerm, scheduledAt)).toContain('observations:fail');
  const extraUnknownTerm = base(); extraUnknownTerm.facts.terms.push({ id: 'unexpected', status: 'pass' });
  expect(decide(extraUnknownTerm, scheduledAt)).toContain('quiet-facts:unknown');
});

const created = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

test('runtime reads private bindings without reapReceipt and accepts legacy bindings that still list it', async () => {
  const makeBase = (extra = {}) => {
    const base = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/review-manager-binding-`);
    created.push(base);
    chmodSync(base, 0o700);
    const config = {
      mode: 'shadow', projectId: 'proj-1', project: '/opt/project', bun: '/opt/bun', t3: '/opt/t3',
      skillsDirectory: '/opt/skills', progressCopy: '/opt/progress.md',
      projects: ['/opt/project'], repositories: ['org/repo'], repository: 'org/repo',
      ...extra,
    };
    const bytes = JSON.stringify(config);
    const binding = join(base, 'binding.json');
    writeFileSync(binding, bytes, { mode: 0o600 });
    writeFileSync(join(base, '.axstack-workflows.json'), JSON.stringify({
      version: 1,
      workflows: { 'axstack-review-manager@2': { binding, bindingDigest: hash(bytes) } },
    }), { mode: 0o600 });
    return { base, config };
  };
  const clean = makeBase();
  const runtime = reviewRuntime(clean.base);
  expect(runtime).not.toHaveProperty('reap');
  expect(await runtime.binding()).toEqual(clean.config);
  const legacy = makeBase({ reapReceipt: '/opt/reap.json' });
  expect(await reviewRuntime(legacy.base).binding()).toEqual(legacy.config);
});
