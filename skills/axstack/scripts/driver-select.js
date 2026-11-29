// Mixed-workflow driver selection over saved, sanitized facts. Fact helper:
// no network, clock, state, launch or authority. Callers pass every input.
import { readFileSync } from 'node:fs';
import { executable, offered, optionValues } from './t3-catalog.js';

const NEON = { driverKind: 'antigravity', model: 'gemini-4-neon', optionId: 'thought_level' };
const OPUS = { driverKind: 'claudeAgent', model: 'claude-opus-5-5', optionId: 'effort', level: 'high' };
const NEON_LEVELS = ['medium', 'high'];
const NEON_MEMBER = 'Gemini 4 Neon';
const MAX_AGE_MS = 300000;
// Each Neon window must be its paired Gemini bucket ID, never another group's bucket.
const WINDOWS = { fiveHour: { window: '5h', id: 'gemini-5h', durationMs: 18000000 },
  weekly: { window: 'weekly', id: 'gemini-weekly', durationMs: 604800000 } };
const ENTRIES = ['new-thread', 'fleet', 'manual', 'resume'];
const REF = /^sha256:[a-f0-9]{64}$/;
const EFFORT_IDS = ['reasoningEffort', 'effort', 'thought_level'];

const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' && v.trim().length > 0;
const time = (v) => Number.isSafeInteger(v) && v >= 0;
const fail = (code) => { throw new Error(code); };
const sha256 = (v) => new Bun.CryptoHasher('sha256').update(v).digest('hex');
const term = (code, state, evidence = null) => ({ code, state, evidence });
const unusable = (state, reason) => ({ state, reason, remainingFraction: null, remainingPercent: null, resetTime: null });

// Parse one saved `agy -p "/usage" --output-format json` capture. The payload
// has no account identity; see verifyIdentity for the separate account binding.
export function readUsage(usage, expected, now) {
  const both = (state, reason) => ({ fiveHour: unusable(state, reason), weekly: unusable(state, reason), group: null });
  const c = usage?.capture;
  if (!record(c)) return both('unknown', 'capture-missing');
  if (c.method !== 'agy-usage-json') return both('unknown', 'cached-or-unsupported-source');
  if (c.environmentId !== expected.environmentId || c.providerInstanceId !== expected.providerInstanceId) {
    return both('fail', 'capture-destination-mismatch');
  }
  if (!time(c.capturedAt) || c.capturedAt > now) return both('fail', 'capture-time');
  if (now - c.capturedAt > MAX_AGE_MS) return both('unknown', 'stale');
  const p = usage.payload;
  if (c.exitCode !== 0) return both('unknown', 'command-failed');
  if (p?.status !== 'SUCCESS' || p?.command?.name !== 'usage' || !Array.isArray(p.command.data?.groups)) {
    return both('unknown', 'payload-unusable');
  }
  const members = (g) => (typeof g?.description === 'string' ? g.description.split(':').slice(1).join(':') : '')
    .split(',').map((m) => m.trim());
  const groups = p.command.data.groups.filter((g) => members(g).includes(NEON_MEMBER));
  if (groups.length !== 1) return both('unknown', groups.length ? 'neon-group-ambiguous' : 'neon-group-missing');
  const g = groups[0];
  const known = Object.values(WINDOWS).map((w) => w.window);
  if (!Array.isArray(g.buckets) || g.buckets.some((b) => !known.includes(b?.window))) return both('unknown', 'bucket-shape');
  const result = { group: g.name ?? null };
  for (const [key, { window, id, durationMs }] of Object.entries(WINDOWS)) {
    const matches = g.buckets.filter((b) => b.window === window);
    if (matches.length !== 1) { result[key] = unusable('unknown', matches.length ? 'duplicate-bucket' : 'missing-bucket'); continue; }
    const b = matches[0];
    if (b.id !== id) { result[key] = unusable('fail', 'bucket-id-mismatch'); continue; }
    const fraction = b.remaining_fraction;
    const reset = typeof b.reset_time === 'string' ? Date.parse(b.reset_time) : Number.NaN;
    if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) result[key] = unusable('fail', 'malformed-fraction');
    else if (!Number.isFinite(reset)) result[key] = unusable('fail', 'malformed-reset');
    else if (reset <= 0) result[key] = unusable('unknown', 'untimed-reset');
    else if (reset <= now) result[key] = unusable('fail', 'reset-past');
    else if (reset - c.capturedAt > durationMs) result[key] = unusable('fail', 'reset-out-of-window');
    // Report the raw fraction; percent is unrounded and only for display.
    else result[key] = { state: 'pass', reason: 'valid', bucketId: b.id ?? null,
      remainingFraction: fraction, remainingPercent: fraction * 100, resetTime: b.reset_time };
  }
  return result;
}

// Two separately observed sanitized refs: the quota read's account (stamped with
// the same capturedAt as the usage read) and an independent read of the account
// serving the T3 provider instance, stamped observedAt by its caller and fresh
// within MAX_AGE_MS of now. Host, binary, auth method or an evidence label never count.
export function verifyIdentity(identity, expected, capturedAt, now) {
  if (!record(identity)) return term('account-identity', 'unknown', null);
  if (identity.environmentId !== expected.environmentId || identity.providerInstanceId !== expected.providerInstanceId) {
    return term('account-identity', 'fail', { reason: 'identity-destination-mismatch' });
  }
  const side = (s) => record(s) && typeof s.accountRef === 'string' && REF.test(s.accountRef) && text(s.evidence);
  const { quota, dispatch } = identity;
  const evidence = { quota: side(quota) ? quota.accountRef : null, dispatch: side(dispatch) ? dispatch.accountRef : null };
  if (!side(quota) || !side(dispatch)) return term('account-identity', 'unknown', { ...evidence, reason: 'identity-unverified' });
  const seen = dispatch.observedAt;
  if (seen === undefined) return term('account-identity', 'unknown', { ...evidence, reason: 'dispatch-observation-missing' });
  if (!time(seen) || seen > now) return term('account-identity', 'fail', { ...evidence, reason: 'dispatch-observation-time' });
  if (now - seen > MAX_AGE_MS) return term('account-identity', 'unknown', { ...evidence, reason: 'dispatch-observation-stale' });
  if (quota.capturedAt !== capturedAt) return term('account-identity', 'fail', { ...evidence, reason: 'identity-from-other-read' });
  if (quota.accountRef !== dispatch.accountRef) return term('account-identity', 'fail', { ...evidence, reason: 'account-mismatch' });
  return term('account-identity', 'pass', evidence);
}

function activationFrom(facts) {
  if (facts.configText === undefined && facts.configDigest === undefined) return { state: 'held', evidence: 'config-missing' };
  if (!text(facts.configText) || typeof facts.configDigest !== 'string') fail('config-schema');
  if (sha256(facts.configText) !== facts.configDigest) fail('config-digest-mismatch');
  let config;
  try { config = JSON.parse(facts.configText); } catch { fail('config-json'); }
  const s = config?.driverSelection;
  if (s === undefined) return { state: 'held', evidence: 'driverSelection-missing' };
  if (!record(s) || typeof s.automaticNeon !== 'boolean' || !text(s.evidence)) fail('driver-selection-schema');
  return { state: s.automaticNeon ? 'active' : 'held', evidence: s.evidence };
}

// Exactly one executable instance of the driver kind must offer the model and level.
function resolveBinding(catalog, pin, level, version, instance = undefined) {
  const providers = Array.isArray(catalog?.providers) ? catalog.providers.filter((p) => p?.driverKind === pin.driverKind
    && (instance === undefined || p.providerInstanceId === instance)
    && executable(catalog, p.providerInstanceId, 'full-access', version)
    && Array.isArray(p.models) && p.models.some((m) => m?.id === pin.model)) : [];
  if (providers.length !== 1) return null;
  const binding = { providerInstanceId: providers[0].providerInstanceId, model: pin.model,
    options: { [pin.optionId]: level }, runtimeMode: 'full-access' };
  return offered(catalog, binding, version) ? binding : null;
}

const target = (driver) => driver === 'opus-high' ? [OPUS, OPUS.level] : [NEON, driver.slice('neon-'.length)];
// The thread in use satisfies a target when instance, model and mode agree and every
// target option holds; other advertised options on the thread (a service tier) may stay.
const satisfies = (current, wanted) => record(current) && record(wanted)
  && current.providerInstanceId === wanted.providerInstanceId && current.model === wanted.model
  && current.runtimeMode === wanted.runtimeMode && record(current.options)
  && Object.entries(wanted.options ?? {}).every(([id, value]) => current.options[id] === value);

function validate(f) {
  if (!record(f) || f.schemaVersion !== 1 || f.kind !== 'driver-selection') fail('schema-version: facts');
  if (!text(f.preset) || !ENTRIES.includes(f.entry) || !text(f.environmentId)) fail('facts-schema');
  if (f.serverVersion !== undefined && !text(f.serverVersion)) fail('facts-schema');
  // Only a manual picker choice can name its provider instance; new-thread scope stays Neon/Opus.
  const keys = f.entry === 'manual' ? ['model', 'effort', 'providerInstanceId'] : ['model', 'effort'];
  if (f.explicit !== undefined && (!record(f.explicit) || !text(f.explicit.model)
    || Object.keys(f.explicit).some((k) => !keys.includes(k))
    || (f.explicit.providerInstanceId !== undefined && !text(f.explicit.providerInstanceId))
    || (f.explicit.effort !== undefined && !text(f.explicit.effort)))) fail('explicit-schema');
  if (f.pilot !== undefined && (!record(f.pilot) || !text(f.pilot.grantCitation))) fail('pilot-schema');
  if (f.exhaustion !== undefined && (!Array.isArray(f.exhaustion)
    || !f.exhaustion.every((e) => record(e) && text(e.providerInstanceId) && text(e.evidence)))) fail('exhaustion-schema');
  if (f.entry === 'manual' && !record(f.manual?.current)) fail('manual-schema');
  if (f.entry === 'resume' && (!record(f.run) || !text(f.run.runId) || !record(f.run.binding) || !Array.isArray(f.run.children)
    || !f.run.children.every((c) => record(c) && text(c.threadId) && text(c.state)))) fail('run-schema');
}

// Google family: any model sharing the Neon model's family prefix, or any Neon variant.
const GOOGLE_FAMILY = NEON.model.split('-')[0];
const google = (model) => [GOOGLE_FAMILY, 'neon'].some((part) => String(model).toLowerCase().includes(part));

// Returns a driver, or the hold reason for an explicit request that cannot bind.
function explicitDriver(explicit) {
  if (explicit.model === 'opus') return [undefined, 'high'].includes(explicit.effort) ? { driver: 'opus-high' } : { hold: 'unsupported-explicit-binding' };
  if (explicit.model === 'neon') {
    const level = explicit.effort ?? 'medium';
    return NEON_LEVELS.includes(level) ? { driver: `neon-${level}` } : { hold: 'disallowed-google-binding' };
  }
  return { hold: google(explicit.model) ? 'disallowed-google-binding' : 'unsupported-explicit-binding' };
}

// A manual picker choice: the Neon/Opus aliases, or any executable non-Google model
// with its advertised effort, resolved against this catalog.
// An alias or the exact plain Neon picker ID resolves on the named instance when given.
function explicitManual(catalog, explicit, version) {
  if (['neon', 'opus'].includes(explicit.model) || google(explicit.model)) {
    const alias = explicit.model === NEON.model ? { ...explicit, model: 'neon' } : explicit;
    const chosen = explicitDriver(alias);
    return chosen.hold ? chosen : { driver: chosen.driver,
      binding: resolveBinding(catalog, ...target(chosen.driver), version, explicit.providerInstanceId) };
  }
  const providers = Array.isArray(catalog?.providers) ? catalog.providers.filter((p) => p?.driverKind !== NEON.driverKind
    && (explicit.providerInstanceId === undefined || p?.providerInstanceId === explicit.providerInstanceId)
    && executable(catalog, p?.providerInstanceId, 'full-access', version)
    && Array.isArray(p.models) && p.models.some((m) => m?.id === explicit.model)) : [];
  if (providers.length !== 1) return { hold: 'unsupported-explicit-binding' };
  const model = providers[0].models.find((m) => m.id === explicit.model);
  const effortId = explicit.effort === undefined ? null : EFFORT_IDS.find((id) => optionValues(model, id).includes(explicit.effort));
  if (explicit.effort !== undefined && !effortId) return { hold: 'unsupported-explicit-binding' };
  return { driver: explicit.model, binding: { providerInstanceId: providers[0].providerInstanceId, model: explicit.model,
    options: effortId ? { [effortId]: explicit.effort } : {}, runtimeMode: 'full-access' } };
}

// The binding in use must be executable in full access with every option advertised.
// Google bindings are allowed only as plain Neon medium/high on an Antigravity instance.
function allowedCurrent(catalog, b, version) {
  const found = b?.runtimeMode === 'full-access' ? offered(catalog, b, version) : null;
  if (found?.provider.driverKind === NEON.driverKind || google(b?.model)) {
    const level = b?.options?.[NEON.optionId];
    return found?.provider.driverKind === NEON.driverKind && b.model === NEON.model && NEON_LEVELS.includes(level)
      && Object.keys(b.options).length === 1 ? 'allowed' : 'google-disallowed';
  }
  return found ? 'allowed' : 'unavailable';
}

export function selectDriver(facts, catalogText, now) {
  if (!time(now)) fail('evaluation-time');
  validate(facts);
  let catalog;
  try { catalog = JSON.parse(catalogText); } catch { fail('capabilities-json'); }
  const activation = activationFrom(facts);
  const expected = { environmentId: facts.environmentId, providerInstanceId: NEON.driverKind };
  const neonInstance = Array.isArray(catalog?.providers) ? catalog.providers.filter((p) => p?.driverKind === NEON.driverKind) : [];
  if (neonInstance.length === 1) expected.providerInstanceId = neonInstance[0].providerInstanceId;
  const usage = readUsage(facts.usage, expected, now);
  const windows = { fiveHour: usage.fiveHour, weekly: usage.weekly };
  const identity = verifyIdentity(facts.identity, expected, facts.usage?.capture?.capturedAt, now);
  const terms = [
    ...Object.entries(windows).map(([k, w]) => term(`quota-${k}`, w.state, { reason: w.reason, remainingFraction: w.remainingFraction, resetTime: w.resetTime })),
    identity, term('activation', activation.state === 'active' ? 'pass' : 'n/a', activation),
  ];
  const known = windows.fiveHour.state === 'pass' && windows.weekly.state === 'pass';
  const reserve = known && windows.fiveHour.remainingFraction >= 0.5 && windows.weekly.remainingFraction >= 0.5;
  const recommended = reserve && identity.state === 'pass' ? 'neon-medium' : 'opus-high';
  const pilot = activation.state !== 'active' && facts.pilot ? 'pilot' : activation.state;
  const out = (disposition, reason, driver = null, binding = null, extra = {}) => structuredClone({
    schemaVersion: 1, kind: 'driver-decision', evaluatedAt: now, environmentId: facts.environmentId,
    preset: facts.preset, entry: facts.entry, disposition, reason, driver, binding, recommended,
    activation: pilot, windows, identity: { state: identity.state, evidence: identity.evidence }, ...extra, terms,
    counts: Object.fromEntries(['pass', 'fail', 'unknown', 'n/a'].map((s) => [s, terms.filter((t) => t.state === s).length])),
  });
  if (facts.preset !== 'mixed') return out('legacy', 'preset-not-mixed');
  // Confirmed exhaustion of the binding actually in use: a provider fact for its
  // instance, or an account-verified zero window when it is Neon.
  const verifiedZero = identity.state === 'pass' && Object.values(windows).some((w) => w.state === 'pass' && w.remainingFraction === 0);
  const exhaustion = (b, extra = []) => {
    const found = [...extra, ...(facts.exhaustion ?? []).filter((e) => e.providerInstanceId === b.providerInstanceId)];
    if (!found.length && !(b.model === NEON.model && verifiedZero)) return false;
    terms.push(term('driver-exhaustion', 'fail', found.length ? found : 'account-verified zero remaining'));
    return true;
  };
  if (facts.entry === 'resume') {
    const { binding, children } = facts.run;
    if (allowedCurrent(catalog, binding, facts.serverVersion) !== 'allowed') return out('hold', 'pinned-binding-unavailable', null, null, { children });
    if (children.some((c) => c.state === 'uncertain')) return out('hold', 'reconcile-children', null, binding, { children });
    const own = record(facts.run.exhaustion) && text(facts.run.exhaustion.evidence) ? [facts.run.exhaustion] : [];
    if (exhaustion(binding, own)) return out('pause', 'driver-exhausted-paused', null, binding, { children });
    return out('resume', 'pinned-driver', null, binding, { children });
  }
  let driver = null; let reason;
  if (facts.explicit) {
    const chosen = explicitDriver(facts.explicit);
    if (chosen.hold) reason = chosen.hold;
    else { driver = chosen.driver; reason = `explicit-${driver.split('-')[0]}`; }
  } else if (recommended === 'neon-medium') {
    driver = pilot === 'held' ? 'opus-high' : 'neon-medium';
    reason = { active: 'automatic-neon', pilot: 'automatic-neon-pilot', held: 'automatic-neon-held' }[pilot];
  } else {
    driver = 'opus-high';
    reason = !known ? 'quota-unknown' : !reserve ? 'quota-below-reserve' : 'account-unverified';
  }
  const version = facts.serverVersion;
  if (facts.entry === 'manual') {
    const current = facts.manual.current;
    const wanted = facts.explicit ? explicitManual(catalog, facts.explicit, version) : { driver, binding: resolveBinding(catalog, ...target(driver), version) };
    const allowed = allowedCurrent(catalog, current, version);
    // Name a picker change only to a binding this catalog serves; otherwise explain availability.
    const change = wanted.binding ? { pickerChange: { from: current, to: wanted.binding } }
      : { availability: { requested: facts.explicit ?? wanted.driver, state: 'unavailable',
        reason: 'no executable full-access binding with the requested options in this catalog' } };
    if (allowed === 'google-disallowed') return out('hold', 'disallowed-google-binding', wanted.driver ?? null, null, change);
    if (wanted.hold) return out('hold', wanted.hold, null, null, change);
    if (facts.explicit && !wanted.binding) return out('hold', 'explicit-binding-unavailable', wanted.driver, null, change);
    if (allowed !== 'allowed') return out('hold', 'manual-binding-unavailable', wanted.driver, null, change);
    const matches = !!wanted.binding && satisfies(current, wanted.binding);
    if (!matches && facts.explicit) return out('hold', 'manual-explicit-mismatch', wanted.driver, null, change);
    if (exhaustion(current)) return out('hold', 'driver-exhausted', wanted.driver, null, change);
    if (matches) return out('proceed', 'manual-match', wanted.driver, current);
    return out('proceed', 'manual-automatic-mismatch', wanted.driver, current, { disclosure: { current, recommended: wanted.binding ?? null } });
  }
  const binding = driver ? resolveBinding(catalog, ...target(driver), version) : null;
  if (!driver) return out('hold', reason);
  terms.push(term('driver-catalog', binding ? 'pass' : 'fail', { driver, binding }));
  if (!binding) return out('hold', 'driver-unavailable', driver);
  if (exhaustion(binding)) return out('hold', 'driver-exhausted', driver);
  return out('bind', reason, driver, binding);
}

const help = `Usage: bun driver-select.js --facts <driver-selection.json> --capabilities <catalog.json> --now <epoch-ms>

--facts         Saved schema-1 driver-selection facts (sanitized usage capture, identity refs, entry)
                usage.capture.capturedAt: caller-stamped epoch-ms of the agy /usage read;
                identity.quota.capturedAt must equal it. identity.dispatch is a separate
                read of the account serving the T3 instance: sha256 accountRef plus its own
                caller-stamped observedAt. Both reads must be <= --now and at most 5 min old;
                missing or stale is unknown, future or malformed fails. Labels never verify.
                serverVersion: the saved t3_environment_read version; required when a provider
                omits runtimeModes (proven only for 0.1.5 Codex/Claude and 0.1.13 all drivers).
--capabilities  Exact saved orchestrator_capabilities bytes for that destination
--now           Required nonnegative integer evaluation time; no ambient clock
--help          Show this interface

Reads only the supplied files. Writes the decision JSON to stdout, errors to stderr.
No network, no state, no launch, no settings or New Chat changes; a decision grants no authority.
Exit codes: 0 bind/proceed/resume/legacy, 1 input error, 2 hold or pause.
`;

export function main(argv, io = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }) {
  try {
    if (argv.length === 1 && argv[0] === '--help') { io.out(help); return 0; }
    const args = {};
    for (let i = 0; i < argv.length; i += 2) {
      if (!['--facts', '--capabilities', '--now'].includes(argv[i]) || Object.hasOwn(args, argv[i])) fail('unexpected-argument');
      if (!text(argv[i + 1]) || argv[i + 1].startsWith('--')) fail('missing-argument');
      args[argv[i]] = argv[i + 1];
    }
    if (!args['--facts'] || !args['--capabilities'] || !/^\d+$/.test(args['--now'] ?? '')) fail('missing-argument');
    let facts;
    try { facts = JSON.parse(readFileSync(args['--facts'], 'utf8')); } catch { fail('facts-json'); }
    const decision = selectDriver(facts, readFileSync(args['--capabilities'], 'utf8'), Number(args['--now']));
    io.out(`${JSON.stringify(decision)}\n`);
    return ['hold', 'pause'].includes(decision.disposition) ? 2 : 0;
  } catch (error) {
    io.err(`${JSON.stringify({ error: { code: error.message.split(':')[0], message: error.message } })}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
