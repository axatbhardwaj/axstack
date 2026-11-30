// Live io T3 0.1.13 orchestrator_capabilities() capture plus the shipped mixed roles
// and the two Tier-1 Stream Driver rows (ROL-2 shape) for caller-tier fixtures.
import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { invoke, setup } from './fixtures.js';

export const IO_CATALOG_SHA256 = 'cf7acb4566c350ef03b3fc7e31a1668aa04daf613773a87b9c25d4b270409d9e';
export const ioCatalogText = readFileSync(`${import.meta.dir}/io-capabilities-0113.json`, 'utf8');
export const STREAM_DRIVER_IDS = ['axstack-stream-driver', 'axstack-stream-driver-medium'];
const mixed = JSON.parse(readFileSync(`${import.meta.dir}/../../../profiles/presets/mixed.json`, 'utf8'));
const streamDrivers = () => STREAM_DRIVER_IDS.map((id, i) => ({ id, provider: 'claude', modelClass: 'opus',
  model: 'claude-opus-5-5', modeId: 'bypassPermissions', thinkingOptionId: i === 0 ? 'high' : 'medium' }));

export const mixedRoleIds = () => mixed.roles.map((role) => role.id).filter((id) => !STREAM_DRIVER_IDS.includes(id));

export function ioSetup() {
  const f = setup();
  f.roles.roles = [...structuredClone(mixed.roles).filter((role) => !STREAM_DRIVER_IDS.includes(role.id)),
    ...streamDrivers()];
  const capabilitiesPath = `${f.dir}/io-capabilities.json`;
  writeFileSync(capabilitiesPath, ioCatalogText);
  const role = (id) => f.roles.roles.find((r) => r.id === id);
  // Replace a role row in place, keeping its position in the snapshot.
  const replace = (id, row) => { f.roles.roles[f.roles.roles.indexOf(role(id))] = { id, ...row }; };
  const catalog = (change) => {
    const data = JSON.parse(ioCatalogText);
    change(data, data.providers.find((p) => p.providerInstanceId === 'antigravity'));
    writeFileSync(capabilitiesPath, JSON.stringify(data));
  };
  const run = (id, kind, extra = []) => invoke(['--role', id, '--roles', f.save('roles', f.roles),
    '--capabilities', capabilitiesPath, '--kind', kind, ...extra]);
  return { ...f, capabilitiesPath, role, replace, catalog, run };
}

export function held(result, code) {
  expect(result.status, `${result.error}${result.output}`).toBe(2);
  expect(result.error).toStartWith(`dispatch-plan hold: ${code}`);
  expect(result.output).toBe('');
}

export function planned(result) {
  expect(result.status, result.error).toBe(0);
  return JSON.parse(result.output);
}
