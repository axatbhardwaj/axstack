#!/usr/bin/env node
// Read-only subscription quota checker for Claude, OpenAI, and Google.
// Reads CLIProxyAPI usage (Claude/OpenAI) and T3's local Antigravity cache (Google).
// Never prints secrets, bearer keys, or account emails.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const AGY_FRESH_MS = 390_000;
const INSTANCE_ID = /^[a-zA-Z0-9_-]+$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPct = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
const defaultSettings = () => path.join(os.homedir(), '.t3', 'userdata', 'settings.json');

function parseArgs(argv) {
  let settingsPath = defaultSettings();
  let json = false;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === 'status') continue;
    if (a === '--json') { json = true; continue; }
    if (a === '-h' || a === '--help' || a === 'help') { help = true; continue; }
    if (a === '--settings' && argv[i + 1]) { settingsPath = argv[++i]; continue; }
    throw new Error(`Unknown argument: ${a}`);
  }
  return { settingsPath, json, help };
}

function resolveManagementKey(value, sourceId, settingsPath) {
  if (value === '••••••') {
    if (!sourceId || sourceId.length > 512) throw new Error('invalid source id');
    const secretsDir = path.join(path.dirname(settingsPath), 'secrets');
    const dirInfo = fs.lstatSync(secretsDir);
    if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink() || (dirInfo.mode & 0o022)) {
      throw new Error('unsafe secrets directory');
    }
    const file = path.join(secretsDir, `usage-limit-source-${Buffer.from(sourceId, 'utf8').toString('base64url')}.bin`);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const info = fs.fstatSync(fd);
      if (!info.isFile() || (info.mode & 0o077) || info.nlink !== 1 || info.size < 1 || info.size > 4096) {
        throw new Error('unsafe secret file');
      }
      value = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(fd)).trim();
    } finally {
      fs.closeSync(fd);
    }
  }
  if (typeof value !== 'string' || !/^[!-~]{1,4096}$/.test(value)) {
    throw new Error('hub management key missing or unsafe');
  }
  return value;
}

async function managementFetch(config, endpoint, body) {
  const base = new URL(config.url.endsWith('/') ? config.url : `${config.url}/`);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback)) {
    throw new Error('hub requires HTTPS or loopback HTTP');
  }
  if (base.username || base.password) throw new Error('invalid hub URL');
  const res = await fetch(new URL(`v0/management/${endpoint}`, base), {
    method: body === undefined ? 'GET' : 'POST',
    redirect: 'error',
    signal: config.signal ? AbortSignal.any([config.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${config.managementKey}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`hub HTTP ${res.status}`);
  return res.json();
}

async function fetchAccount(config, account) {
  const isCodex = account.provider === 'codex';
  const workspaceId = account.id_token?.chatgpt_account_id;
  try {
    if (typeof account.auth_index !== 'string' || !account.auth_index) throw new Error('no auth_index');
    const header = isCodex
      ? {
          Authorization: 'Bearer $TOKEN$',
          'Content-Type': 'application/json',
          'OpenAI-Beta': 'codex-1',
          Originator: 'Codex Desktop',
          ...(workspaceId ? { 'Chatgpt-Account-Id': workspaceId } : {}),
        }
      : {
          Authorization: 'Bearer $TOKEN$',
          'anthropic-beta': 'oauth-2025-04-20',
          'User-Agent': 'claude-code/2.1.273',
        };
    const res = await managementFetch(config, 'api-call', {
      auth_index: account.auth_index,
      method: 'GET',
      url: isCodex ? 'https://chatgpt.com/backend-api/wham/usage' : 'https://api.anthropic.com/api/oauth/usage',
      header,
    });
    if (!Number.isInteger(res.status_code) || res.status_code < 200 || res.status_code >= 300 || typeof res.body !== 'string') {
      throw new Error('provider refused');
    }
    const usage = JSON.parse(res.body);
    if (!isObj(usage) || usage.error || usage.errors) throw new Error('provider error');

    let weeklyUsed = null;
    let sessionUsed = null;
    const scoped = {};

    if (isCodex) {
      for (const key of ['primary_window', 'secondary_window']) {
        const w = usage.rate_limit?.[key];
        if (!w || !isPct(w.used_percent)) continue;
        const mins = (w.limit_window_seconds ?? 0) / 60;
        if (mins >= 10080) weeklyUsed = w.used_percent;
        else if (mins > 0) sessionUsed = w.used_percent;
      }
    } else {
      if (isPct(usage.seven_day?.utilization)) weeklyUsed = usage.seven_day.utilization;
      if (isPct(usage.five_hour?.utilization)) sessionUsed = usage.five_hour.utilization;
      for (const w of usage.limits ?? []) {
        if (w?.kind === 'weekly_scoped' && isPct(w.percent)) {
          const rawName = String(w.scope?.model?.display_name ?? '').trim().toLowerCase();
          if (['opus', 'sonnet', 'haiku', 'fable'].includes(rawName)) {
            scoped[rawName] = Math.max(0, Math.round((100 - w.percent) * 10) / 10);
          }
        }
      }
    }
    return {
      lab: isCodex ? 'openai' : 'claude',
      ok: weeklyUsed !== null,
      weeklyRemaining: weeklyUsed === null ? null : Math.max(0, 100 - weeklyUsed),
      sessionRemaining: sessionUsed === null ? null : Math.max(0, 100 - sessionUsed),
      scoped,
    };
  } catch {
    return { lab: isCodex ? 'openai' : 'claude', ok: false, weeklyRemaining: null, sessionRemaining: null, scoped: {} };
  }
}

async function readCliproxyPools(settings, settingsPath, signal) {
  const sources = Object.entries(settings.usageLimitSources ?? {})
    .filter(([, s]) => s?.enabled === true && s?.kind === 'cliproxy');
  if (sources.length !== 1) return { claude: unavailablePool('no enabled cliproxy source'), openai: unavailablePool('no enabled cliproxy source') };
  const [sourceId, source] = sources[0];
  let key;
  try {
    key = resolveManagementKey(source.managementKey, sourceId, settingsPath);
  } catch {
    return { claude: unavailablePool('hub management key missing or unsafe'), openai: unavailablePool('hub management key missing or unsafe') };
  }
  try {
    const config = { ...source, managementKey: key, signal };
    const raw = await managementFetch(config, 'auth-files');
    if (!Array.isArray(raw.files)) throw new Error('invalid');
    const active = raw.files.filter((a) => !a.disabled && (a.provider === 'claude' || a.provider === 'codex'));
    const results = [];
    for (let i = 0; i < active.length; i += 4) {
      signal?.throwIfAborted();
      results.push(...await Promise.all(active.slice(i, i + 4).map((a) => fetchAccount(config, a))));
    }
    return {
      claude: summarizeLab(results.filter((r) => r.lab === 'claude')),
      openai: summarizeLab(results.filter((r) => r.lab === 'openai')),
    };
  } catch {
    return { claude: unavailablePool('hub usage unavailable'), openai: unavailablePool('hub usage unavailable') };
  }
}

function readGooglePool(settings, settingsPath, now) {
  try {
    const instances = Object.entries(settings.providerInstances ?? {})
      .filter(([, p]) => p?.enabled === true && p?.driver === 'antigravity');
    if (instances.length !== 1) return unavailablePool('no enabled antigravity instance');
    const [instanceId] = instances[0];
    if (!INSTANCE_ID.test(instanceId)) return unavailablePool('invalid instance id');
    const t3Base = path.dirname(path.dirname(path.resolve(settingsPath)));
    const cacheFile = path.join(t3Base, 'caches', `${instanceId}.json`);
    const info = fs.lstatSync(cacheFile);
    if (!info.isFile() || info.isSymbolicLink()) return unavailablePool('unsafe cache file');
    const data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    const u = data?.usageLimits;
    if (!isObj(u) || u.unavailable || !Array.isArray(u.windows)) return unavailablePool('cache unavailable');
    const checkedMs = Date.parse(u.checkedAt);
    const ageMs = Number.isFinite(checkedMs) ? now - checkedMs : Number.NaN;
    const stale = !Number.isFinite(ageMs) || ageMs < 0 || ageMs > AGY_FRESH_MS;
    const kept = u.windows.filter((w) => isObj(w) && !(typeof w.id === 'string' && w.id.startsWith('3p-')));
    const weekly = kept.find((w) => w.kind === 'weekly' && ['gemini-weekly', 'gemini_weekly'].includes(w.id));
    const session = kept.find((w) => w.kind === 'session' && ['gemini-5h', 'gemini_5h'].includes(w.id));
    if (!weekly || !isPct(weekly.usedPercent)) return unavailablePool('weekly window missing');
    const weeklyRemaining = Math.max(0, 100 - weekly.usedPercent);
    const sessionRemaining = session && isPct(session.usedPercent) ? Math.max(0, 100 - session.usedPercent) : null;
    const pool = summarizeLab([{ ok: true, weeklyRemaining, sessionRemaining, scoped: {} }]);
    if (stale) pool.status = 'stale';
    pool.checkedAt = Number.isFinite(checkedMs) ? new Date(checkedMs).toISOString() : null;
    return pool;
  } catch {
    return unavailablePool('antigravity cache unavailable');
  }
}

function unavailablePool(error) {
  return { status: 'unavailable', weeklyRemaining: null, sessionRemaining: null, viableSeats: 0, totalSeats: 0, scoped: {}, error };
}

function summarizeLab(seats) {
  if (!seats.length) return unavailablePool('no configured seats');
  const ok = seats.filter((s) => s.ok && s.weeklyRemaining !== null);
  const viable = ok.filter((s) => s.weeklyRemaining > 0 && (s.sessionRemaining === null || s.sessionRemaining > 0));
  const avg = (vals) => vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;
  const weeklyRemaining = avg(ok.map((s) => s.weeklyRemaining));
  const sessionRemaining = avg(ok.filter((s) => s.sessionRemaining !== null).map((s) => s.sessionRemaining));
  const scopedBuckets = {};
  for (const s of ok) {
    for (const [k, v] of Object.entries(s.scoped ?? {})) {
      (scopedBuckets[k] ??= []).push(v);
    }
  }
  const scoped = Object.fromEntries(Object.entries(scopedBuckets).map(([k, vals]) => [k, avg(vals)]));
  const tightest = sessionRemaining === null ? weeklyRemaining : Math.min(weeklyRemaining ?? 0, sessionRemaining);
  let status = 'ok';
  if (!ok.length) status = 'unavailable';
  else if (!viable.length || (tightest ?? 0) <= 0) status = 'exhausted';
  else if (tightest <= 10) status = 'low';
  return { status, weeklyRemaining, sessionRemaining, viableSeats: viable.length, totalSeats: seats.length, scoped };
}

function formatTable(pools) {
  const pct = (v) => (v === null || v === undefined ? 'n/a' : `${v.toFixed(1)}%`);
  const lines = [];
  for (const lab of ['claude', 'openai', 'google']) {
    const p = pools[lab];
    const extras = Object.entries(p.scoped ?? {}).map(([k, v]) => `${k} ${v}% left`).join(' ');
    const err = p.error ? ` (${p.error})` : '';
    lines.push(
      `${lab.padEnd(7)} ${p.status.padEnd(11)} weekly ${pct(p.weeklyRemaining).padEnd(6)} 5h ${pct(p.sessionRemaining).padEnd(6)} seats ${p.viableSeats}/${p.totalSeats}${extras ? `  ${extras}` : ''}${err}`,
    );
  }
  return lines.join('\n');
}

export async function readQuota({ settingsPath = defaultSettings(), signal } = {}) {
  signal?.throwIfAborted();
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch {
    throw new Error('settings file unreadable or invalid');
  }
  const now = Date.now();
  const cliproxy = await readCliproxyPools(settings, settingsPath, signal);
  signal?.throwIfAborted();
  const google = readGooglePool(settings, settingsPath, now);
  return { checkedAt: new Date(now).toISOString(), pools: { ...cliproxy, google } };
}

export async function main(argv = process.argv.slice(2)) {
  const usage = 'Usage: axstack quota [status] [--json] [--settings FILE]';
  let opts;
  try {
    opts = parseArgs(argv);
  } catch {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  const { settingsPath, json, help } = opts;
  if (help) {
    console.log(usage);
    return;
  }
  try {
    const out = await readQuota({ settingsPath });
    console.log(json ? JSON.stringify(out, null, 2) : formatTable(out.pools));
  } catch (error) {
    console.error(error?.message === 'settings file unreadable or invalid' ? error.message : 'quota check failed');
    process.exitCode = 1;
  }
}

if (import.meta.main) main();
