import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { usingIsolatedT3 } from './isolated-t3.js';

const root = join(import.meta.dir, '../..');
const t3 = Bun.which('t3');
const name = 'axstack-context-sync';
const bundle = join(root, 'skills/axstack/workflows/bundles', name + '-v1.mjs');
const triggerId = name + '/every:300000';
const secret = 'Differs from target: secret/path.md';
const sha256 = (bytes) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
if (!t3) console.log('Context sync native check skipped: no t3 binary on PATH.');

test.skipIf(!t3)('a persistent context sync hold pauses once, skips later ticks and surfaces in workflow health', async () => {
  await usingIsolatedT3({ t3, defaultLocation: true }, async (server) => {
    const dir = join(server.root, 'private');
    mkdirSync(dir, { mode: 0o700 });
    const mode = join(dir, 'mode');
    const cli = join(dir, 'axstack-entry.js');
    writeFileSync(mode, 'held');
    writeFileSync(cli, `const m = await Bun.file(${JSON.stringify(mode)}).text();
if (m === 'held') { console.log(JSON.stringify({ action: 'held', revision: '${'a'.repeat(40)}', gaps: [${JSON.stringify(secret)}] })); process.exit(2); }
console.log(JSON.stringify({ action: 'applied', revision: '${'a'.repeat(40)}', gaps: [] }));
`);
    const binding = join(dir, 'binding.json');
    const bytes = JSON.stringify({ bun: process.execPath, axstack: cli, registryTokenFile: join(dir, 'token') });
    writeFileSync(binding, bytes, { mode: 0o600 });
    const manifest = (bindingDigest) => writeFileSync(join(server.base, '.axstack-workflows.json'), JSON.stringify({
      version: 1, workflows: { [name + '@1']: { digest: sha256(readFileSync(bundle)), binding, bindingDigest } },
    }), { mode: 0o600 });
    manifest('b'.repeat(64));
    copyFileSync(bundle, join(server.workflows, name + '-v1.mjs'));

    let slot = 0;
    const tick = async (status) => {
      const run = server.start(name, 'context-sync-fixture-' + ++slot, { scheduledAt: new Date().toISOString() });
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
    const db = new Database(join(server.base, 'userdata/statev2.sqlite'));
    try {
      expect(db.query('UPDATE workflow_triggers SET next_at = ? WHERE trigger_id = ?').run('2999-01-01T00:00:00.000Z', triggerId).changes).toBe(1);
    } finally {
      db.close();
    }
    await server.restart();
    expect((await tick('completed')).result.decision).toBe('skipped');
    server.command('workflow', 'cancel', drifted.runId, '--json');
    await server.waitFor(drifted.runId, 'cancelled');

    manifest(sha256(bytes));
    expect((await tick('completed')).result.decision).toBe('seen');
    writeFileSync(mode, 'applied');
    expect((await tick('completed')).result.decision).toBe('ok');
    writeFileSync(mode, 'held');
    expect((await tick('completed')).result.decision).toBe('seen');
    const paused = await tick('paused');
    expect(paused.detail).toContain('context sync held twice with the same gaps');
    expect((await tick('completed')).result.decision).toBe('skipped');

    const observed = JSON.parse(Bun.spawnSync([process.execPath, join(root, 'bin/axstack.js'), 'workflow', 'observe',
      '--base-dir', server.base], { env: server.env }).stdout.toString());
    const health = Bun.spawnSync([process.execPath, join(root, 'bin/axstack.js'), 'workflow', 'health', '--input', '-'], {
      env: server.env, stdin: Buffer.from(JSON.stringify({ at: new Date().toISOString(), hosts: [{
        host: 'fixture-node', ...observed,
        policies: { [name + '@1']: { kind: 'scheduled', intervalMs: 300000, firstDueAt: new Date().toISOString(), triggerId } },
      }] })),
    });
    const checks = JSON.parse(health.stdout.toString()).hosts[0].workflows.find((row) => row.name === name).checks;
    expect(checks.pausedRuns).toMatchObject({ status: 'fail', evidence: [{ runId: paused.runId }] });
    expect(health.exitCode).toBe(2);

    server.command('workflow', 'cancel', paused.runId, '--json');
    await server.waitFor(paused.runId, 'cancelled');
    const again = await tick('paused');
    writeFileSync(mode, 'applied');
    server.command('workflow', 'resume', again.runId, '--json');
    expect((await server.waitFor(again.runId, 'completed', 60_000)).result.decision).toBe('ok');
    writeFileSync(mode, 'held');
    expect((await tick('completed')).result.decision).toBe('seen');
  });
}, 240_000);
