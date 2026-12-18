import catalog from '../../skills/axstack/workflows/catalog.json';
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { usingIsolatedT3 } from '../../skills/axstack/workflows/conformance/isolated.mjs';
import { makeTempRoot } from '../installer/helpers.js';

const t3 = Bun.which('t3');
const root = `${import.meta.dir}/../..`;
const name = 'axstack-dependabot-merge';
const { version } = catalog[name];

test.skipIf(!t3)(
  'real T3 loads the packed bundle and replays three distinct report-only heads',
  async () => {
    const scratch = makeTempRoot('axstack-dependabot-pack-');
    const pack = Bun.spawnSync([process.execPath, 'pm', 'pack', '--destination', scratch], { cwd: root });
    expect(pack.exitCode).toBe(0);
    const archive = readdirSync(scratch).find((file) => file.endsWith('.tgz'));
    const unpack = Bun.spawnSync(['tar', '-xzf', archive], { cwd: scratch });
    expect(unpack.exitCode).toBe(0);
    const file = name + '-v' + version + '.mjs';
    const bundle = readFileSync(`${scratch}/package/skills/axstack/workflows/bundles/${file}`);
    let headIndex = 0;
    const runId = (index) => ({ scheduledAt: new Date(Date.UTC(2026, 10, 26, 0, 30 * index)).toISOString() });
    await usingIsolatedT3(
      {
        t3,
        defaultLocation: true,
        beforeStart(server) {
          writeFileSync(server.workflows + '/' + file, bundle);
          const path = server.root + '/binding.json';
          mkdirSync(server.root + '/worktrees', { mode: 0o700 });
          const git = (...args) => Bun.spawnSync(['git', ...args], { cwd: server.project, env: server.env });
          expect(git('init', '-q').exitCode).toBe(0);
          expect(git('remote', 'add', 'origin', 'https://github.com/axatbhardwaj/axstack.git').exitCode).toBe(0);
          const binding = JSON.stringify({
            project: server.project,
            worktreeRoot: server.root + '/worktrees',
            roles: server.root + '/roles.json',
            registryTokenFile: server.root + '/catalog-token',
            bun: process.execPath,
            t3,
          });
          writeFileSync(path, binding, { mode: 0o600 });
          writeFileSync(
            server.base + '/.axstack-workflows.json',
            JSON.stringify({
              version: 1,
              workflows: {
                [name + '@' + version]: {
                  binding: path,
                  digest: new Bun.CryptoHasher('sha256').update(bundle).digest('hex'),
                  bindingDigest: new Bun.CryptoHasher('sha256').update(binding).digest('hex'),
                },
              },
            }),
            { mode: 0o600 },
          );
          writeFileSync(
            server.root + '/gh',
            `#!${process.execPath}
import {fixture} from ${JSON.stringify(import.meta.dir + '/dependabot-forge-fixture.js')};
const endpoint = Bun.argv.at(-1);
if (Bun.argv[2] !== 'api' || !Bun.argv.includes('GET')) process.exit(19);
const id = Number(await Bun.file(${JSON.stringify(server.root + '/head-index')}).text());
const data = await fixture({headIndex:id})(endpoint);
console.log('HTTP/2 ' + data.status + ' ' + (data.status === 200 ? 'OK' : 'Error'));
if (data.link) console.log('Link: ' + data.link);
console.log('\\n' + JSON.stringify(data.body));
`,
            { mode: 0o700 },
          );
          server.env.PATH = server.root + ':' + server.env.PATH;
        },
      },
      async (server) => {
        expect(readdirSync(server.workflows)).toEqual([file]);
        const replay = async (index, expected) => {
          writeFileSync(server.root + '/head-index', String(headIndex));
          const started = server.start(name, 'replay-' + index, runId(index));
          const completed = await server.waitFor(started.runId, 'completed');
          expect(completed.result).toMatchObject({ discovery: 'pass', pulls: [{ disposition: expected, number: 1 }] });
          const { steps } = server.command('workflow', 'show', started.runId, '--json');
          expect(steps.some((step) => step.kind === 'agent')).toBe(false);
        };
        await replay(1, 'report-only');
        await replay(2, 'duplicate');
        headIndex = 1;
        await replay(3, 'report-only');
        headIndex = 2;
        await replay(4, 'report-only');
        headIndex = 3;
        writeFileSync(server.root + '/head-index', String(headIndex));
        const started = server.start(name, 'binding-hold', runId(5));
        const held = await server.waitFor(started.runId, 'paused');
        const policy = {
          kind: 'scheduled',
          intervalMs: 1_800_000,
          firstDueAt: held.startedAt,
          triggerId: name + '/every:1800000',
        };
        const observation = server.root + '/health.json';
        writeFileSync(
          observation,
          JSON.stringify({
            at: new Date().toISOString(),
            hosts: [
              {
                host: 'fixture',
                reachable: true,
                policies: { [name + '@' + version]: policy },
                manifest: JSON.parse(readFileSync(server.base + '/.axstack-workflows.json', 'utf8')),
                registry: { workflows: [{ name, version }] },
                activeRuns: { running: [], waiting: [], paused: [{ ...held, runId: started.runId }] },
              },
            ],
          }),
        );
        const health = Bun.spawnSync([
          process.execPath,
          root + '/bin/axstack.js',
          'workflow',
          'health',
          '--input',
          observation,
        ]);
        expect(held.detail).toContain('owner binding');
        expect(health.exitCode).toBe(2);
        expect(JSON.parse(health.stdout.toString()).hosts[0].workflows[0].checks.pausedRuns).toMatchObject({
          status: 'fail',
          evidence: [{ runId: started.runId }],
        });
        const later = server.start(name, 'later-slot', runId(6));
        const stopped = await server.waitFor(later.runId, 'stopped');
        expect(stopped.detail).toBe('an earlier slot is paused');
        const laterSteps = server.command('workflow', 'show', later.runId, '--json').steps;
        expect(laterSteps.map((step) => step.name)).toContain('active-slot');
        expect(laterSteps.map((step) => step.name)).not.toContain('discover');

        // Seed the prior owner claim in the isolated store. The fourth head
        // paused before creating a worktree because no provider seat is bound.
        const claim = 'axatbhardwaj/axstack#1@' + '8'.repeat(40);
        server.command(
          'workflow',
          'store',
          'set',
          claim,
          JSON.stringify({ runId: started.runId, disposition: 'claimed' }),
        );
        server.command('workflow', 'cancel', started.runId, '--json');
        await server.waitFor(started.runId, 'cancelled');

        const retry = server.start(name, 'after-cancel', runId(7));
        const heldAgain = await server.waitFor(retry.runId, 'paused');
        expect(heldAgain.detail).toContain(started.runId);
        expect(heldAgain.detail).toContain('No retained checkout was found');
        const cancellation = server.command(
          'workflow',
          'store',
          'list',
          'dependabot-merge:cancelled:' + started.runId,
          '--json',
        );
        expect(JSON.stringify(cancellation)).toContain('cancelled run retains its claim');
      },
    );
  },
  70_000,
);
