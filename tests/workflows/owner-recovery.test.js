import { expect, test } from 'bun:test';

const cli = `${import.meta.dir}/../../skills/axstack/scripts/context-budget.js`;
const handoff = `${import.meta.dir}/fixtures/owner-routing/handoff.md`;

test('the recovery handoff fits the shared ceiling and respects a tighter provider ceiling', () => {
  const command = [process.execPath, '--no-env-file', cli, 'handoff', handoff];
  const normal = Bun.spawnSync(command, { env: {} });
  expect(normal.exitCode).toBe(0);
  const measured = JSON.parse(normal.stdout.toString());
  expect(measured).toMatchObject({ unit: 'handoff', limit: 750 });
  expect(measured.count).toBeGreaterThan(200);
  expect(measured.count).toBeLessThanOrEqual(750);

  const constrained = Bun.spawnSync(command, { env: { AXSTACK_CONTEXT_TOKEN_LIMIT: '200' } });
  expect(constrained.exitCode).toBe(2);
  expect(JSON.parse(constrained.stdout.toString())).toEqual({ ...measured, limit: 200 });
});
