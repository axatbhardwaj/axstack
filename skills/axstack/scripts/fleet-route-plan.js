// Whole-task placement over saved facts only. No I/O, dispatch or authority grant.
import { recommend, parseFleetConfig } from './fleet-route.js';
import { inspectDestination } from './fleet-destination.js';
import { canonical, record, text } from './fleet-config.js';
import { roleFamily } from './model-binding.js';
import { machineSample } from './fleet-facts.js';

const hash = (value) => new Bun.CryptoHasher('sha256').update(value).digest('hex');
const term = (code, pass, evidence, unknown = evidence == null) => ({ code,
  state: pass ? 'pass' : unknown ? 'unknown' : 'fail', evidence: evidence ?? null });
// T3 versions observed to omit runtimeModes for native drivers that preserve every mode (io 0.1.13/0.1.14 captures).
const OMITTED_MODES_VERSIONS = ['0.1.5', '0.1.13', '0.1.14'];

// true, false, or undefined when an unobserved T3 version omits the modes.
function fullAccess(p, serverVersion) {
  if (p?.runtimeModes !== undefined) return Array.isArray(p.runtimeModes) && p.runtimeModes.includes('full-access');
  if (!['codex', 'claudeAgent'].includes(p?.driverKind)) return false;
  return OMITTED_MODES_VERSIONS.includes(serverVersion) ? true : undefined;
}

// Resolved pin with modeSupported true, or undefined when an unobserved T3 omits modes; null on a denial.
function modelIn(catalog, pin, serverVersion) {
  const providers = Array.isArray(catalog?.providers)
    ? catalog.providers.filter((p) => p?.providerInstanceId === pin?.providerInstanceId) : [];
  const p = providers?.length === 1 ? providers[0] : null;
  const models = Array.isArray(p?.models) ? p.models.filter((m) => m?.id === pin?.model) : [];
  const modes = fullAccess(p, serverVersion);
  if (!(catalog?.runtimeMode === 'full-access' && p?.canRunChildTask === true && text(p.driverKind)
    && Array.isArray(p.constraints) && p.constraints.length === 0 && models.length === 1 && modes !== false)) return null;
  return { provider: p, model: models[0], modeSupported: modes };
}

function staffingTerms(input, environmentId) {
  const o = input.nativeDestinations?.[environmentId];
  let catalog;
  try { catalog = JSON.parse(o?.capabilities?.valueText); } catch { /* unknown catalog */ }
  const resolve = (pin) => modelIn(catalog, pin, o?.environment?.value?.serverVersion);
  const driver = resolve(input.request);
  const author = resolve(input.staffing?.author);
  const reviewer = resolve(input.staffing?.reviewer);
  const options = input.request.options;
  const supportedOptions = driver && Object.entries(options).every(([id, value]) => {
    const definitions = Array.isArray(driver.model.options) ? driver.model.options.filter((v) => v?.id === id) : [];
    const d = definitions?.length === 1 ? definitions[0] : null;
    const values = d?.values ?? (Array.isArray(d?.options) ? d.options.map((v) => v?.id) : []);
    return Array.isArray(values) && values.includes(value);
  });
  const advisers = Array.isArray(input.staffing?.advisers) ? input.staffing.advisers.map(resolve) : null;
  const staff = [author, reviewer, ...(advisers ?? [])];
  const families = [input.staffing?.author, input.staffing?.reviewer].map(roleFamily);
  // Confirmed denials fail; only an otherwise valid pin with unobserved mode support is unknown.
  const driverOk = !!driver && supportedOptions && input.request.runtimeMode === 'full-access';
  const staffOk = !!author && !!reviewer && author.provider.driverKind !== reviewer.provider.driverKind
    && families.every(Boolean) && families[0] !== families[1] && !!advisers?.every(Boolean);
  const modesKnown = (seats) => seats.every((v) => v.modeSupported === true);
  return [term('driver-model', driverOk && modesKnown([driver]), catalog, catalog == null || driverOk),
    term('local-staffing', staffOk && modesKnown(staff), { staffing: input.staffing ?? null, catalog: catalog ?? null },
      staffOk)];
}

// Supplied fleet-sample entries win; otherwise a host's native machine read becomes its sample.
function withMachineTelemetry(input, config) {
  if (!Array.isArray(input.telemetry)) return input;
  const supplied = new Set(input.telemetry.map((s) => s?.environmentId));
  const native = config.hosts.filter((h) => !supplied.has(h.environmentId)
    && input.nativeDestinations?.[h.environmentId]?.environment?.value?.machine !== undefined)
    .map((h) => machineSample(h.environmentId, input.nativeDestinations[h.environmentId].environment));
  return native.length ? { ...input, telemetry: [...input.telemetry, ...native] } : input;
}

const STREAM_KEY = /^[a-z0-9-]{1,22}$/;
const GENERATION = /^g[1-9]\d*$/;
const ROTATION = /^g[1-9]\d*:r[1-9]\d*$/;

// PLC-1: a Coordinator's stream or rotation launch key, bound to its own thread and stream.
function placementKey(input, intake) {
  const { coordinatorThreadId: coordinator, streamKey, launchKey } = intake;
  const valid = (prefix, rest) => text(launchKey) && launchKey.startsWith(prefix) && rest.test(launchKey.slice(prefix.length));
  const rotate = valid(`rotate:${coordinator}:${streamKey}:`, ROTATION);
  const pass = text(coordinator) && coordinator === input.origin.threadId && typeof streamKey === 'string'
    && STREAM_KEY.test(streamKey) && text(intake.grantCitation)
    && (valid(`stream:${coordinator}:${streamKey}:`, GENERATION)
      || (rotate && text(intake.namedHost) && intake.namedHost === intake.existingHost));
  return { pass, rotate, evidence: { coordinatorThreadId: coordinator ?? null, originThreadId: input.origin.threadId ?? null,
    streamKey: streamKey ?? null, launchKey: launchKey ?? null, namedHost: intake.namedHost ?? null,
    existingHost: intake.existingHost ?? null, grantCitation: intake.grantCitation ?? null } };
}

export function planIntake(supplied, now) {
  const config = parseFleetConfig(supplied.configText, supplied.configDigest);
  if (supplied.request?.role !== 'driver') throw new Error('driver-role-required');
  const input = withMachineTelemetry(supplied, config);
  const initial = recommend(input, now); // Validate and rank the unchanged supplied facts.
  /** @type {{ code: string, state: string, environmentId?: string, evidence: unknown }[]} */
  const terms = initial.excluded.map((e) => ({ code: 'route-eligibility',
    state: e.reasons.some((r) => /unproven|missing/.test(r)) ? 'unknown' : 'fail',
    environmentId: e.environmentId, evidence: e }));
  const intake = input.intake ?? {};
  const local = () => {
    const localTerms = staffingTerms(input, input.origin.environmentId);
    terms.push(...localTerms.map((t) => ({ ...t, environmentId: input.origin.environmentId })));
    return localTerms.every((t) => t.state === 'pass');
  };
  const placement = intake.purpose === 'stream-placement';
  const result = (disposition, reason, selected = null, extra = /** @type {{ launch?: object }} */ ({})) => structuredClone({
    schemaVersion: 1, kind: 'intake-plan', ...(placement ? { purpose: 'stream-placement' } : {}),
    configDigest: input.configDigest, evaluatedAt: now,
    request: input.request, disposition, reason, selected, terms,
    counts: Object.fromEntries(['pass', 'fail', 'unknown', 'n/a'].map((s) => [s, terms.filter((t) => t.state === s).length])),
    ...extra,
  });
  const stay = (reason) => local() ? result('stay', reason) : result('hold', 'local-staffing-unproven');
  if (Object.hasOwn(intake, 'purpose') && !placement) {
    terms.push(term('placement-purpose', false, intake.purpose, false));
    return result('hold', 'placement-purpose');
  }
  const key = placement ? placementKey(input, intake) : null;
  if (key) {
    terms.push(term('placement-key', key.pass, key.evidence));
    if (!key.pass) return result('hold', 'placement-key');
  } else {
    if (intake.routed === true) return stay('already-routed');
    if (intake.kind !== 'new-task' || intake.willDispatch !== true) return stay('not-intake');
  }
  // A rotation stays on its existing host: an unavailable named host holds instead of staying.
  const elsewhere = (reason) => (key?.rotate ? result('hold', reason) : stay(reason));
  const originHost = config.hosts.find((h) => h.environmentId === input.origin.environmentId);
  const namedLocal = intake.namedHost === 'here' || (intake.namedHost != null && intake.namedHost === originHost?.id);
  // A rotation's named local host must still be eligible below: excluded or offline holds, never stays.
  const named = key?.rotate && intake.namedHost === 'here' ? originHost?.id ?? 'here' : intake.namedHost;
  if (namedLocal && !key?.rotate) return stay('named-local');
  if (named != null && !config.hosts.some((h) => h.id === named)) {
    terms.push(term('named-host', false, named));
    return elsewhere('routing unknown host');
  }
  if (named == null && config.intakeRouting !== true) return stay('routing-disabled');
  if (named == null) {
    if (config.intakeSupport !== undefined && (!Array.isArray(config.intakeSupport)
      || !config.intakeSupport.every((s) => record(s) && text(s.environmentId)
        && text(s.providerInstanceId) && typeof s.supported === 'boolean' && text(s.evidence)))) {
      throw new Error('intake-support-schema');
    }
    const support = config.intakeSupport?.filter((s) => s.environmentId === input.origin.environmentId
      && s.providerInstanceId === input.origin.providerInstanceId);
    const supported = support?.length === 1 && support[0].supported === true;
    terms.push(term('launch-support', supported, support?.length ? support : null));
    if (!supported) return stay('routing unsupported');
  } else terms.push({ code: 'launch-support', state: 'n/a', evidence: 'explicit named host (pilot)' });
  const inputsReady = [input.origin.threadId, input.origin.title, intake.launchKey, intake.taskText,
    intake.scope?.identity, intake.scope?.content ?? intake.scope?.destinationRef, intake.authority, intake.grantCitation].every(text);
  terms.push(term('launch-inputs', inputsReady, intake));
  if (!inputsReady) return result('hold', 'launch-inputs-unproven');
  const exclusions = structuredClone(input.exclusions);
  for (const host of config.hosts) {
    if (named != null && host.id !== named) exclusions.hosts[host.id] = 'explicit-named-host';
    const selected = initial.eligible.find((h) => h.hostId === host.id);
    if (!selected) continue;
    const observation = input.nativeDestinations?.[host.environmentId];
    const capabilitiesText = observation?.capabilities?.valueText;
    const checks = staffingTerms(input, host.environmentId);
    checks.push(term('project-list', Array.isArray(observation?.projectList)
      && observation.projectList.length > 0, observation?.projectList));
    checks.push(term('catalog-digest', typeof capabilitiesText === 'string'
      && hash(capabilitiesText) === selected.destinationCapabilitiesDigest, capabilitiesText));
    if (typeof capabilitiesText === 'string') {
      try { checks.push(...inspectDestination(observation, { ...initial, selected }, capabilitiesText, now)); }
      catch { checks.push(term('native-destination', false, observation)); }
    } else checks.push(term('native-destination', false, observation));
    terms.push(...checks.map((t) => ({ ...t, environmentId: host.environmentId })));
    if (checks.some((t) => t.state !== 'pass')) exclusions.hosts[host.id] = 'pre-launch-unproven';
  }
  const recommendation = recommend({ ...input, exclusions }, now);
  const selected = recommendation.selected;
  if (!selected) return elsewhere('no-eligible-host');
  if (selected.environmentId === input.origin.environmentId) return namedLocal ? stay('named-local') : elsewhere('selected-local');
  const check = 'Check scope/authority, readable inputs and local staffing (author, different-family reviewer, advisers if needed). '
    + 'Do no implementation. ';
  const launch = { environmentId: selected.environmentId, projectId: selected.projectId,
    clientRequestId: intake.launchKey,
    title: placement ? `Driver: ${intake.streamKey}` : `${input.origin.title} [${intake.launchKey}]`,
    delegatedFrom: { environmentId: input.origin.environmentId, threadId: input.origin.threadId, title: input.origin.title },
    message: JSON.stringify({ taskText: intake.taskText, scope: intake.scope, authority: intake.authority,
      routed: true, grantCitation: intake.grantCitation, launchKey: intake.launchKey,
      ...(placement ? { purpose: 'stream-placement', coordinatorThreadId: intake.coordinatorThreadId,
        streamKey: intake.streamKey } : {}),
      acceptanceOnly: placement
        ? `${check}End with exactly one standalone line AXSTACK-ACCEPT ${intake.streamKey} <driverThreadId> `
          + '(your own thread ID) or AXSTACK-HANDBACK <reason>. Wait for proceed.'
        : `${check}End with exactly AXSTACK-ACCEPT or AXSTACK-HANDBACK <reason>. Wait for proceed.` }) };
  return result('launch', placement ? 'stream-placement' : 'whole-task-intake', selected, { launch });
}

export function bindIntakePlan(input, saved, configDigest, now, capabilitiesText, resolved, kind) {
  const hold = (code) => { throw Object.assign(new Error(code), { exitCode: 2 }); };
  if (kind !== 'launch') hold('driver-launch-only');
  if (configDigest !== input.configDigest) hold('config-digest-mismatch');
  const current = planIntake(input, now);
  if (canonical(saved) !== canonical(current)) hold('intake-plan-mismatch');
  if (current.disposition !== 'launch') hold(current.reason);
  if (hash(capabilitiesText) !== current.selected.destinationCapabilitiesDigest) hold('capabilities-digest-mismatch');
  const r = input.request;
  if (r.providerInstanceId !== resolved.providerInstanceId || r.model !== resolved.model
    || r.options[resolved.effortOption?.id] !== resolved.effortOption?.value) hold('settings-mismatch');
  return { launch: current.launch, planTerms: current.terms, originEnvironmentId: input.origin.environmentId,
    intake: structuredClone(input.intake),
    options: Object.entries(r.options).sort(([a], [b]) => a.localeCompare(b)).map(([id, value]) => ({ id, value })),
    destination: { environmentId: current.selected.environmentId, projectId: current.selected.projectId },
    fleetBinding: { configDigest, destinationSnapshotId: current.selected.destinationSnapshotId,
      destinationCapabilitiesDigest: current.selected.destinationCapabilitiesDigest } };
}
