import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';
import { voted } from './lane-vote-fixture.js';

const root = `${import.meta.dir}/../..`;
const ticket = {
  id: 'update-greeting', revision: 'v1', source: 'spec', requirementIds: ['greeting'], exclusions: [], dependencies: [],
  outcome: 'Update the greeting', owner: 'Example owner', target: 'Example app',
  falseSuccess: 'The old greeting remains', paths: ['greeting.txt'], testPaths: ['greeting.txt'],
  acceptanceChecks: ['Check the greeting'], evidence: ['Test output'],
};
const draft = { acceptedRevision: 'v1', requirements: ['greeting'], glossary: [], proposedTerms: [] };

test('a valid v9 ticket map needs the proof from the guide', () => {
  const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/upgrade-v10-`);
  const guide = readFileSync(`${root}/docs/upgrading-v10.md`, 'utf8');
  const { proof } = JSON.parse(guide.split('```json\n')[1].split('\n```')[0]);
  const run = (tree, ...args) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, '--no-env-file',
      `${tree}/skills/axstack/scripts/ticket-check.js`, 'map.json', ...args], { cwd: dir, env: { HOME: dir, PATH: '/usr/bin:/bin' } });
    return { code: exitCode, out: stdout.toString(), text: stdout.toString() + stderr.toString() };
  };
  const save = map => writeFileSync(`${dir}/map.json`, JSON.stringify(map));
  const { laneVotes } = voted({ tickets: [ticket] });
  const map = tickets => ({ ...draft, tickets, designDiagram: 'pending', laneVotes });

  save(map([ticket]));
  const { code: drawn, out: designDiagram } = run(root, '--mermaid');
  expect(drawn).toBe(0);
  save({ ...map([ticket]), designDiagram });
  expect(run(root)).toMatchObject({ code: 1, text: expect.stringContaining('proof must be a nonempty array') });

  const proven = { ...ticket, proof };
  save({ ...map([proven]), designDiagram });
  expect(run(root)).toMatchObject({ code: 0 });
});
