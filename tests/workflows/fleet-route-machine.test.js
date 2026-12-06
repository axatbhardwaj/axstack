// T3 0.1.14 t3_environment_read.machine telemetry feeding whole-task intake placement.
import { expect, test } from 'bun:test';
import { telemetry } from '../../skills/axstack/scripts/fleet-facts.js';
import { planIntake } from '../../skills/axstack/scripts/fleet-route-plan.js';
import { intakeFixture, NOW } from './fleet-route-intake-fixture.js';

const calm = { memory: 'none', cpu: 'none', io: 'none', disk: 'none' };
const machine = (cpuUsedPercent, pressure = {}, extra = {}) => ({ pressure: { ...calm, ...pressure }, cpuCount: 8,
  cpuUsedPercent, memoryAvailableGb: 28, memoryTotalGb: 32, diskFreeGb: 120, ...extra });

// Native-only telemetry: no fleet-sample entries, one machine object per pool host.
function native(machines, keepSamples = false) {
  const f = intakeFixture();
  if (!keepSamples) f.input.telemetry = [];
  for (const [hostId, value] of Object.entries(machines)) {
    f.input.nativeDestinations[`env-${hostId}`].environment.value.machine = value;
  }
  return f.bind();
}
const plan = (input) => planIntake(input, NOW);

test('native machine telemetry ranks calm hosts and records its provenance', () => {
  const r = plan(native({ 'worker-a': machine(90), 'worker-b': machine(10), 'worker-c': machine(20) }));
  expect(r).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-b', telemetry: {
    status: 'measured', source: 't3_environment_read', scope: 't3-machine-snapshot',
    windowKind: 't3-machine-snapshot', durationMs: null, receivedAt: NOW, cpuBp: 1000, ramBp: 1250, loadBp: 1250 } } });
});

test.each([
  ['severe memory', { memory: 'severe' }, 10000, ['memory:severe']],
  ['severe disk', { disk: 'severe' }, 10000, ['disk:severe']],
  ['severe cpu', { cpu: 'severe' }, 10000, ['cpu:severe']],
  ['elevated cpu', { cpu: 'elevated' }, 8500, ['cpu:elevated']],
  ['elevated memory beside severe disk', { memory: 'elevated', disk: 'severe' }, 10000, ['memory:elevated', 'disk:severe']],
])('%s pressure floors the effective load and prefers a calm host', (_, pressure, floor, cause) => {
  const input = native({ 'worker-a': machine(5, pressure), 'worker-b': machine(20) });
  delete input.nativeDestinations['env-worker-c'].environment.value.machine;
  const r = plan(input);
  expect(r.selected.hostId).toBe('worker-b');
  // With only the pressured host measured, it is still visible with its floor and cause.
  const alone = native({ 'worker-a': machine(5, pressure) });
  const only = plan(alone);
  expect(only.selected).toMatchObject({ hostId: 'worker-a', telemetry: { status: 'measured',
    loadBp: floor, pressureFloorBp: floor, pressureCause: cause } });
});

test('io pressure alone never floors load (upstream io_uring false positive)', () => {
  const r = plan(native({ 'worker-a': machine(5, { io: 'severe' }), 'worker-b': machine(20) }));
  expect(r.selected).toMatchObject({ hostId: 'worker-a', telemetry: { loadBp: 1250, pressureFloorBp: 0, pressureCause: [] } });
});

test.each([['none', 0], ['elevated', 8500], ['severe', 10000]])('null cpuUsedPercent with %s cpu pressure derives cpuBp', (level, cpuBp) => {
  const r = plan(native({ 'worker-a': machine(null, { cpu: level }) }));
  expect(r.selected).toMatchObject({ hostId: 'worker-a', telemetry: { status: 'measured', cpuBp } });
});

test('null diskFreeGb is accepted', () => {
  const r = plan(native({ 'worker-a': machine(10, {}, { diskFreeGb: null }) }));
  expect(r.selected.telemetry.status).toBe('measured');
});

test.each([
  ['a non-object machine', 'busy'],
  ['a null machine', null],
  ['missing pressure', { ...machine(10), pressure: undefined }],
  ['an unknown pressure level', machine(10, { memory: 'high' })],
  ['a missing io pressure', machine(10, { io: undefined })],
  ['zero total memory', machine(10, {}, { memoryTotalGb: 0 })],
  ['non-numeric available memory', machine(10, {}, { memoryAvailableGb: '4' })],
  ['NaN available memory', machine(10, {}, { memoryAvailableGb: NaN })],
  ['negative cpu percent', machine(-1)],
  ['string cpu percent', machine('10')],
  ['missing cpuCount', machine(10, {}, { cpuCount: undefined })],
  ['string diskFreeGb', machine(10, {}, { diskFreeGb: '1' })],
  ['an array pressure level', machine(10, { cpu: ['elevated'] })],
  ['a pressure level with a non-callable toString', machine(10, { memory: { toString: null } })],
])('%s is unknown telemetry, never a throw', (_, value) => {
  const r = plan(native({ 'worker-a': value }));
  expect(r.selected).toMatchObject({ hostId: 'worker-a', telemetry: { status: 'unknown', reason: 'malformed',
    source: 't3_environment_read' } });
});

test('supplied fleet-sample telemetry wins over native machine reads', () => {
  const r = plan(native({ 'worker-a': machine(5, { memory: 'severe' }) }, true));
  expect(r.selected).toMatchObject({ hostId: 'worker-a', telemetry: { source: 'proc-stat', loadBp: 2000 } });
  expect(r.selected.telemetry).not.toHaveProperty('pressureCause');
});

test('stale native reads stay unknown', () => {
  const input = native({ 'worker-a': machine(5) });
  input.nativeDestinations['env-worker-a'].environment.observedAt = NOW - 60001;
  expect(plan(input).selected.telemetry).toMatchObject({ status: 'unknown', reason: 'stale' });
});

test('planning never mutates the supplied input', () => {
  const input = native({ 'worker-a': machine(90), 'worker-b': machine(10) });
  const before = structuredClone(input);
  plan(input);
  expect(input).toEqual(before);
  expect(input.telemetry).toEqual([]);
});

// Exact decimal arithmetic: threshold values never overshoot by one basis point.
test.each([
  ['7% cpu', machine(7, {}, { memoryAvailableGb: 30 }), 700, 625],
  ['70% ram of 10 GB', machine(1, {}, { memoryAvailableGb: 3, memoryTotalGb: 10 }), 100, 7000],
  ['70% ram of 1 GB', machine(1, {}, { memoryAvailableGb: 0.3, memoryTotalGb: 1 }), 100, 7000],
  ['30% ram of 1 GB', machine(1, {}, { memoryAvailableGb: 0.7, memoryTotalGb: 1 }), 100, 3000],
  ['59% ram of 1 GB', machine(1, {}, { memoryAvailableGb: 0.41, memoryTotalGb: 1 }), 100, 5900],
  ['fractional cpu', machine(0.07), 7, 1250],
])('%s converts to exact basis points', (_, value, cpuBp, ramBp) => {
  expect(plan(native({ 'worker-a': value })).selected.telemetry).toMatchObject({ status: 'measured', cpuBp, ramBp });
});

test('a 7% host sits exactly on a 700 bp balance limit', () => {
  const f = intakeFixture();
  f.input.telemetry = [];
  f.config.balanceLimitBp = 700;
  f.input.nativeDestinations['env-worker-a'].environment.value.machine = machine(7, {}, { memoryAvailableGb: 30 });
  f.input.nativeDestinations['env-worker-b'].environment.value.machine = machine(6, {}, { memoryAvailableGb: 30 });
  f.input.pendingAssignments = [{ clientRequestId: 'busy-b', environmentId: 'env-worker-b' }];
  expect(plan(f.bind()).selected.hostId).toBe('worker-a');
});

// Native snapshots keep their own provenance; fleet-sample keeps the strict whole-host window.
const snapshot = { environmentId: 'env-x', status: 'ok', receivedAt: NOW, source: 't3_environment_read',
  scope: 't3-machine-snapshot', windowKind: 't3-machine-snapshot', cpuBp: 100, ramBp: 100 };
const sampled = { environmentId: 'env-x', status: 'ok', receivedAt: NOW, source: 'proc-stat', scope: 'whole-host',
  durationMs: 5000, cpuBp: 100, ramBp: 100 };
test.each([
  ['a native snapshot', snapshot, 'measured'],
  ['a native snapshot claiming a 60s window', { ...snapshot, durationMs: 60000 }, 'unknown'],
  ['a native snapshot claiming whole-host scope', { ...snapshot, scope: 'whole-host', durationMs: 60000 }, 'unknown'],
  ['a native snapshot without its window kind', { ...snapshot, windowKind: undefined }, 'unknown'],
  ['a native snapshot with a sampling window', { ...snapshot, windowStartedAt: NOW - 5000 }, 'unknown'],
  ['a fleet-sample with snapshot scope', { ...sampled, scope: 't3-machine-snapshot' }, 'unknown'],
  ['a fleet-sample without a duration', { ...sampled, durationMs: undefined }, 'unknown'],
  ['a short fleet-sample window', { ...sampled, durationMs: 4999 }, 'unknown'],
  ['a whole-host fleet-sample', sampled, 'measured'],
])('%s has the expected provenance status', (_, sample, status) => {
  const result = telemetry(sample, NOW);
  expect(result.status).toBe(status);
  if (status === 'unknown') expect(result.reason).toBe('unusable-provenance');
});
