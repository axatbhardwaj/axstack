// Adapted from Axstack 12.0.0, scripts/fleet.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { readFileSync } from 'node:fs';

const present = value => typeof value === 'string' && value.trim().length > 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hex = /^[a-fA-F0-9]{40}$/;
const list = (items, valid) => Array.isArray(items) && items.every(valid);

function validate(data) {
  const named = item => record(item) && present(item.id);
  const optional = (value, valid) => value == null || valid(value);
  if (!record(data) ||
      ('hosts' in data && !list(data.hosts, h => record(h) && record(h.card))) ||
      !list(data.rows, r => named(r) && optional(r.threadId, present) &&
        optional(r.statusLine, v => typeof v === 'string') && optional(r.authority, record) &&
        optional(r.admission, record) && optional(r.relayedEventIds, ids => list(ids, present))) ||
      !list(data.threads, t => named(t) && optional(t.parentId, present) &&
        optional(t.messages, messages => list(messages, text => typeof text === 'string'))) ||
      !list(data.prs, p => record(p) && present(p.url) && present(p.headSha) && hex.test(p.headSha) &&
        list(p.checks, c => record(c) && present(c.name) && present(c.status) && optional(c.conclusion, present))) ||
      !list(data.watches, present) || !list(data.events, e => named(e) && present(e.prUrl))) {
    throw Error('invalid snapshot shape');
  }
  for (const ids of [data.rows.map(r => r.id), data.threads.map(t => t.id), data.prs.map(p => p.url)]) {
    if (new Set(ids).size !== ids.length) throw Error('ambiguous snapshot identity');
  }
}

export function time(iso) {
  const timestamp = typeof iso === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(iso)
    ? Date.parse(iso) : NaN;
  if (!Number.isFinite(timestamp)) return NaN;
  const day = iso.slice(0, 10);
  return new Date(day).toISOString().startsWith(day) ? timestamp : NaN;
}

export function readSnapshot(pathOrDash) {
  const bytes = readFileSync(pathOrDash === '-' ? 0 : pathOrDash);
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  validate(data);
  return data;
}

export function textField(value) {
  return JSON.stringify(value).slice(1, -1).replace(/[\u0020\u007f-\u009f\u2028\u2029]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}
