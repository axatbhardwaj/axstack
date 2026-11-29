// T3 0.1.13 t3_thread_read omits options for a launched driver thread; the read-only
// t3_thread_configure({threadId}) envelope supplies them. It joins only the same native thread.
import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { selectDriver } from '../../../skills/axstack/scripts/driver-select.js';
import { NOW, catalog, facts } from '../driver-select-fixture.js';
import { invoke, setup } from './fixtures.js';

const neon = [{ id: 'thought_level', value: 'medium' }];
// Observed native shapes: thread read without options, configure with modelSelection.
const thread = { threadId: 'driver-thread', projectId: 'project-local', title: 'Driver', latestRunId: 'run-1',
  providerInstanceId: 'antigravity', model: 'gemini-4-neon', runtimeMode: 'full-access' };
const selection = { instanceId: 'antigravity', model: 'gemini-4-neon', options: neon };
// The local launch identity (request, raw launch result, first run) is verified separately.
const launched = { request: { clientRequestId: 'run:driver:a1', environmentId: 'env-local', projectId: 'project-local',
  title: 'Driver', modelSelection: selection, runtimeMode: 'full-access' }, launch: { projectId: 'project-local', threadId: 'driver-thread', runId: 'run-1',
  status: 'running', modelSelection: selection }, recentRuns: [{ runId: 'run-1', ordinal: 1, status: 'running', startedAt: '2026-11-29T13:40:05Z',
  providerInstanceId: 'antigravity', model: 'gemini-4-neon' }] };
const configure = (change = {}) => ({ threadId: 'driver-thread', modelSelection: { instanceId: 'antigravity',
  model: 'gemini-4-neon', options: neon }, runtimeMode: 'full-access', interactionMode: 'default', ...change });

function verify(readback) {
  const s = setup();
  s.roles.roles.push({ ...s.roles.roles[0], id: 'axstack-owner' });
  const capabilities = `${s.dir}/local-catalog.json`;
  writeFileSync(capabilities, JSON.stringify(catalog()));
  const f = facts();
  const decision = selectDriver(f, readFileSync(capabilities, 'utf8'), NOW);
  return invoke(['--role', 'axstack-owner', '--roles', s.save('roles', s.roles), '--capabilities', capabilities,
    '--kind', 'launch', '--driver-facts', s.save('facts', f), '--decision', s.save('decision', decision),
    '--now', String(NOW), '--verify', s.save('readback', readback)]);
}

test('a thread read without options stays an unknown hold', () => {
  const r = verify({ ...launched, thread });
  expect(r.status).toBe(2);
  expect(r.output).toMatch(/options: unknown/);
});

test('the unmodified configure envelope for the same thread supplies effective options', () => {
  const r = verify({ ...launched, thread, configure: configure() });
  expect(r.status, r.output).toBe(0);
  expect(r.output).toMatch(/MATCH/);
});

test.each([
  ['another thread', configure({ threadId: 'other-thread' }), /configure\.threadId: fail/],
  ['contradictory options', configure({ modelSelection: { instanceId: 'antigravity', model: 'gemini-4-neon',
    options: [{ id: 'thought_level', value: 'high' }] } }), /options: fail/],
  ['another model', configure({ modelSelection: { instanceId: 'antigravity', model: 'gemini-pro-orchestrator-neon',
    options: neon } }), /model: fail/],
  ['no effective options', configure({ modelSelection: { instanceId: 'antigravity', model: 'gemini-4-neon' } }),
    /options: unknown/],
])('a configure envelope with %s holds', (_, envelope, reason) => {
  const r = verify({ ...launched, thread, configure: envelope });
  expect(r.status).toBe(2);
  expect(r.output).toMatch(reason);
});
