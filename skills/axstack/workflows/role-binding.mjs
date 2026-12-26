import { readFile } from 'node:fs/promises';
import { resolveWorkflowSeat } from '../scripts/pr-triage-binding.js';
import { json, runtimeRpc } from './dependabot-runtime.mjs';

export async function workflowBinding(base, binding, role, cachePath = undefined) {
  try {
    const [roles, state] = await Promise.all([
      readFile(binding.roles, 'utf8'),
      readFile(base + '/userdata/server-runtime.json', 'utf8'),
    ]);
    const { origin: runtimeOrigin, pid, startedAt } = json(state);
    const apiConfig = await runtimeRpc(binding, runtimeOrigin, 'server.getConfig');
    const after = json(await readFile(base + '/userdata/server-runtime.json', 'utf8'));
    if (after?.pid !== pid || after?.startedAt !== startedAt || after?.origin !== runtimeOrigin) return null;
    return await resolveWorkflowSeat(json(roles), apiConfig?.providers, role, cachePath, base);
  } catch {
    return null;
  }
}
