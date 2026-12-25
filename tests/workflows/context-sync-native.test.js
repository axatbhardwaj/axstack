import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { usingIsolatedT3 } from './isolated-t3.js';

const root = join(import.meta.dir, '../..');
const t3 = Bun.which('t3');
const name = 'axstack-context-sync';
const bundle = join(root, 'skills/axstack/workflows/bundles', `${name}-v2.mjs`);
const triggerId = `${name}/every:300000`;
const secret = 'Differs from target: secret/path.md';
const cause = 'GitHub API rate limit reached; resets at 2026-12-25T17:00:00.000Z';
const sha256 = (bytes) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const axstack = (env, args, stdin) => Bun.spawnSync([process.execPath, join(root, 'bin/axstack.js'), 'workflow', ...args], { env, stdin });
if (!t3) console.log('Context sync native check skipped: no t3 binary on PATH.');

test.skipIf(!t3)('context sync pauses on two failures, skips natively behind 500 newer rows and surfaces in health', async () => {
  // Install the fixture before T3 starts, because a running server can answer before it loads a new workflow file.
  const fixture = {};
  const beforeStart = (server) => {
    const dir = join(server.root, 'private');
    mkdirSync(dir, { mode: 0o700 });
    const mode = join(dir, 'mode');
    const calls = join(dir, 'calls');
    const cli = join(dir, 'axstack-entry.js');
    writeFileSync(mode, 'held-a');
    // Each mode prints one CLI result; every invocation appends a line so that skips prove zero syncs.
    writeFileSync(cli, `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(calls)}, 'call\\n');
const m = await Bun.file(${JSON.stringify(mode)}).text();
const revision = '${'a'.repeat(40)}';
if (m === 'applied') console.log(JSON.stringify({ action: 'applied', revision, gaps: [] }));
else { console.log(JSON.stringify({ action: 'held', revision, gaps: [${JSON.stringify(secret)}, m === 'limited' ? ${JSON.stringify(cause)} : m] })); process.exit(2); }
`);
    const invocations = () => existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').length - 1 : 0;
    const binding = join(dir, 'binding.json');
    const bytes = JSON.stringify({ bun: process.execPath, axstack: cli, registryTokenFile: join(dir, 'token') });
    writeFileSync(binding, bytes, { mode: 0o600 });
    const manifest = (bindingDigest) => writeFileSync(join(server.base, '.axstack-workflows.json'), JSON.stringify({
      version: 1, workflows: { [`${name}@2`]: { digest: sha256(readFileSync(bundle)), binding, bindingDigest } },
    }), { mode: 0o600 });
    manifest('b'.repeat(64));
    copyFileSync(bundle, join(server.workflows, `${name}-v2.mjs`));
    Object.assign(fixture, { dir, mode, invocations, bytes, manifest });
  };
  await usingIsolatedT3({ t3, defaultLocation: true, beforeStart }, async (server) => {
    const { dir, mode, invocations, bytes, manifest } = fixture;
    const database = (work) => {
      const db = new Database(join(server.base, 'userdata/statev2.sqlite'));
      try {
        return work(db);
      } finally {
        db.close();
      }
    };

    let slot = 0;
    // A trigger-shaped key lets workflow health count the tick as a due slot.
    const tick = async (status, scheduledAt = null) => {
      const key = scheduledAt ? `trigger:${triggerId}:${scheduledAt}` : `context-sync-fixture-${++slot}`;
      const run = server.start(name, key, { scheduledAt: scheduledAt ?? new Date().toISOString() });
      const done = await server.waitFor(run.runId, status, 60_000);
      const shown = JSON.stringify(server.command('workflow', 'show', run.runId, '--json'));
      expect(shown).not.toContain('secret/path.md');
      expect(shown).not.toContain(dir);
      return done;
    };
    const drifted = await tick('paused');
    expect(drifted.detail).toContain('private binding is missing, invalid, or changed');
    // Keep the native five-minute trigger from adding runs during the fixture.
    await server.stop();
    database((db) => expect(db.query('UPDATE workflow_triggers SET next_at = ? WHERE trigger_id = ?')
      .run('2999-01-01T00:00:00.000Z', triggerId).changes).toBe(1));
    await server.restart();
    // T3 0.1.17 binds T3.skip, so a busy tick ends natively skipped.
    await tick('skipped');
    server.command('workflow', 'cancel', drifted.runId, '--json');
    await server.waitFor(drifted.runId, 'cancelled');

    manifest(sha256(bytes));
    expect((await tick('completed')).result).toEqual({ status: 'hold', revision: 'a'.repeat(40), gapCount: 2 });
    writeFileSync(mode, 'applied');
    expect((await tick('completed')).result.status).toBe('ok');
    writeFileSync(mode, 'held-a');
    expect((await tick('completed')).result.status).toBe('hold');
    // Alternating gaps still pause on the second consecutive failure.
    writeFileSync(mode, 'limited');
    const paused = await tick('paused');
    expect(paused.detail).toContain('two consecutive runs');
    expect(paused.detail).toContain(`Last cause: ${cause}`);

    // Bury the paused run behind 505 newer completed rows, beyond T3's 500-row run list.
    await server.stop();
    database((db) => {
      const insert = db.query(`INSERT INTO workflow_runs (run_id, workflow, version, engine_tag, idempotency_key, title, status,
        result_json, started_at, updated_at, ended_at, engine_pruned_at)
        SELECT ?, workflow, version, engine_tag, ?, title, 'completed', '{"status":"ok"}', ?, ?, ?, ? FROM workflow_runs WHERE run_id = ?`);
      const start = Date.parse(paused.startedAt);
      for (let index = 0; index < 505; index++) {
        const at = new Date(start + (index + 1) * 1000).toISOString();
        insert.run(crypto.randomUUID().replaceAll('-', ''), `seeded-${index}`, at, at, at, at, paused.runId);
      }
    });
    await server.restart();
    writeFileSync(mode, 'applied');
    const before = invocations();
    const due = new Date().toISOString();
    await tick('skipped', due);
    expect(invocations()).toBe(before);
    const pausedRuns = server.command('workflow', 'list', '--status', 'paused', '--json').filter((run) => run.workflow === name);
    expect(pausedRuns.map((run) => run.runId)).toEqual([paused.runId]);

    const observed = JSON.parse(axstack(server.env, ['observe', '--base-dir', server.base]).stdout.toString());
    const health = axstack(server.env, ['health', '--input', '-'], Buffer.from(JSON.stringify({ at: new Date().toISOString(), hosts: [{
      host: 'fixture-node', ...observed,
      policies: { [`${name}@2`]: { kind: 'scheduled', intervalMs: 300000, firstDueAt: due, triggerId } },
    }] })));
    const checks = JSON.parse(health.stdout.toString()).hosts[0].workflows.find((row) => row.name === name).checks;
    expect(checks.pausedRuns).toMatchObject({ status: 'fail', evidence: [{ runId: paused.runId }] });
    expect(checks.dueSlot.status).toBe('pass');
    expect(checks.staleRuns.status).toBe('pass');

    server.command('workflow', 'resume', paused.runId, '--json');
    expect((await server.waitFor(paused.runId, 'completed', 60_000)).result.status).toBe('ok');
    writeFileSync(mode, 'limited');
    expect((await tick('completed')).result).toEqual({ status: 'hold', revision: 'a'.repeat(40), gapCount: 2, cause });
  });
}, 240_000);
