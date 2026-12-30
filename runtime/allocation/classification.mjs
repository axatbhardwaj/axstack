// Adapted from Axstack 12.0.0, skills/axstack/scripts/classification.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { bindPinned, measuredPool, modelSpec } from './quota-pick.mjs';

export function completeFacts(packet) {
  const rows = packet?.facts;
  return ['status', 'monitoring', 'triage', 'sweep'].includes(packet?.kind) &&
    packet.coverage === 'complete' && packet.ambiguous === false && Object.keys(packet).length === 4 &&
    Array.isArray(rows) && rows.length > 0 && rows.every((row) =>
      typeof row?.id === 'string' && /^[a-zA-Z0-9._:/#-]{1,256}$/.test(row.id) &&
      ['pass', 'fail', 'pending'].includes(row.state) && Object.keys(row).length === 2) &&
    new Set(rows.map(({ id }) => id)).size === rows.length;
}

export function classificationTarget({ pools, settings, catalogs }) {
  const pool = pools.google;
  if (!settings || !Array.isArray(catalogs) || !measuredPool(pool) || pool.stale || pool.partial || pool.degraded) return null;
  const google = catalogs.filter((catalog) => catalog.driver === 'antigravity' && catalog.enabled === true && catalog.status === 'ready');
  if (google.length !== 1) return null;
  for (const key of ['helium', 'neon']) {
    const matches = google[0].models?.filter((model) => model.slug === modelSpec(key).model) ?? [];
    const levels = matches[0]?.capabilities?.optionDescriptors?.filter((option) => option.id === 'thought_level');
    if (matches.length > 1 || levels?.length > 1) return null;
    const seat = bindPinned({ key, effort: 'medium', scope: 'classification', pools, settings, catalogs });
    if (seat.action === 'pick') return seat.target;
    if (seat.reason !== 'catalog') break;
  }
  return null;
}
