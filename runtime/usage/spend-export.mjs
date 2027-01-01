#!/usr/bin/env node
import * as fs from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { decodeUtf8 } from '../allocation/lib/strict-input.mjs';

const help = `node runtime/usage/spend-export.mjs --host LABEL --out FILE [--hours N] [--db FILE]

Run once on the host where T3 is running. Keep the output private.
The default database is ~/.t3/userdata/statev2.sqlite.
The window ends at the snapshot and covers 3 hours by default (1 to 23 whole hours).
The search starts 24 hours before the window and can miss longer finished turns.
The exporter stops after 20,000 turns. Open turns have no age cutoff.
A reading or matching step in the last 15 minutes confirms activity, including
the cutoff. A single Google step can stay silent longer, so activity can go
unconfirmed even while work continues.

Private JSON axstack-spend-export/2, replaced on success with permissions 0600
  host, exportedAt (UTC), hours, migration, issues (counts by reason), rows
  Each row has tid, runId, turnId, startedAt, completedAt, lastActivityAt,
  active, model, effort, tier, state, reason, requests and usage.
  usage holds inp (including cached and created), cached, created and outp.
  Null means unknown. A renamed optional field can make its value unknown.
  We assume T3 keeps the meaning of each counter. Separate child turns appear
  only in issues. Totals omit any compaction T3 records separately.

States and reasons
  unknown   No reliable amount. Running amounts are not measured yet
            (not-measured). A missing total is no-total. Missing counts or
            times are unavailable. Inconsistent counts are contradictory.
            invalid flags rejected identifiers and settings.
            unsplit means the turn crossed the start of the window.
            window-boundary means a Claude turn crossed that start or a
            non-Google turn began less than 60 seconds into the window.
  pending   Google reports usage only at completion (until-ended).
  incomplete   The amount is known but the request count is unknown
            (requests-unknown). No request counts are measured yet.
            partial marks an estimate. subagents flags nested work.

Reserved for request measurements
  live      The sum can grow (in-progress).
  final     Both counts are known and the reason is null.
  overlap and ambiguous flag uncertain attribution. missing-log and
  broken-log flag source problems. file-limit and export-limit flag
  reading limits for a single file or the entire export.`;

const minute = 60000, hour = 60 * minute;
const layout = Error('T3 changed its data format. Update the exporter for this version.');
const limit = Error('Too many turns. Choose a shorter window.');
const unavailable = Error('Cannot read the T3 database. Make sure T3 is running.');
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = v => typeof v === 'string';
const id = /^[a-zA-Z0-9][a-zA-Z0-9_.:%-]{0,1023}$/;
const model = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;
const effort = /^(?:none|minimal|low|medium|high|xhigh|very_high|extra_high|max|ultra|ultracode|ultrathink|persistent|highest|extreme|adaptive)$/;
const tier = /^[a-z][a-z0-9_-]{0,31}$/;
const host = /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,61}[a-zA-Z0-9])?$/;
const iso = ms => ms === null ? null : new Date(ms).toISOString();

function requireShape(ok) {
  if (!ok) throw layout;
}
function time(value) {
  if (value === null) return null;
  requireShape(text(value) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value));
  const ms = Date.parse(value);
  requireShape(Number.isFinite(ms) && iso(ms).slice(0, 19) === value.slice(0, 19));
  return ms;
}
function payload(bytes) {
  try {
    const value = JSON.parse(decodeUtf8(bytes));
    requireShape(object(value));
    return value;
  } catch { throw layout; }
}
function issue(doc, reason) {
  doc.issues[reason] = (doc.issues[reason] ?? 0) + 1;
  return null;
}
function field(doc, pattern, value) {
  if (value == null) return null;
  return text(value) && pattern.test(value) ? value : issue(doc, 'invalid');
}

function settings(doc, selection, turnModel) {
  requireShape(object(selection) && text(selection.model));
  const options = selection.options ?? [];
  requireShape(Array.isArray(options));
  const efforts = new Set(), tiers = new Set(), fast = new Set();
  for (const option of options) {
    requireShape(object(option) && text(option.id) && Object.hasOwn(option, 'value'));
    const { id, value } = option;
    if (id === 'fastMode') fast.add(typeof value === 'boolean' ? value : issue(doc, 'invalid'));
    if (['effort', 'reasoningEffort', 'thought_level'].includes(id)) efforts.add(field(doc, effort, value));
    if (id === 'serviceTier') tiers.add(field(doc, tier, value));
  }
  const one = set => set.size > 1 ? issue(doc, 'invalid') : [...set][0] ?? null;
  const mode = one(fast);
  return {
    model: field(doc, model, turnModel ?? selection.model),
    effort: one(efforts),
    tier: mode === true ? 'fast' : fast.size && mode === null ? null : one(tiers),
  };
}

function totals(value, required) {
  if (value == null) {
    requireShape(!required);
    return { reason: 'no-total' };
  }
  requireShape(object(value) && ['complete', 'partial', 'unavailable'].includes(value.usageStatus));
  requireShape(typeof value.hasSubagents === 'boolean');
  const { inputTokens: inp, cachedInputTokens: cached, cacheCreationTokens: created, outputTokens: outp } = value;
  const counts = [inp, cached, created, outp];
  requireShape(counts.every(n => n == null || typeof n === 'number'));
  if (value.usageStatus === 'complete') requireShape(inp != null && outp != null);
  if (counts.some(n => n != null && (!Number.isSafeInteger(n) || n < 0))
    || inp != null && (cached ?? 0) + (created ?? 0) > inp) return { reason: 'contradictory' };
  if (value.usageStatus === 'unavailable' || counts.some(n => n == null)) return { reason: 'unavailable' };
  const reason = value.usageStatus === 'partial' ? 'partial' : value.hasSubagents ? 'subagents' : 'requests-unknown';
  return { usage: { inp, cached, created, outp }, reason };
}
