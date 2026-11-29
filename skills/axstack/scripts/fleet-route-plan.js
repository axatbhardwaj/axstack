// Whole-task placement over saved facts only. No I/O, dispatch or authority grant.
import { recommend, parseFleetConfig } from './fleet-route.js';
import { inspectDestination } from './fleet-destination.js';
import { canonical, record, text } from './fleet-config.js';
import { selectDriver } from './driver-select.js';
import { offered } from './t3-catalog.js';
import { mixedStaffing, parseRoleSnapshot } from './mixed-staffing.js';

const hash = (value) => new Bun.CryptoHasher('sha256').update(value).digest('hex');
const term = (code, pass, evidence) => ({ code,
  state: pass ? 'pass' : evidence == null ? 'unknown' : 'fail', evidence: evidence ?? null });

// The driver pin must be executable in full access with each option advertised.
// Legacy staffing uses the supplied pins. Mixed staffing (roles = parsed run-pinned
// snapshot) derives each role's exact pin from this host's own catalog.
function staffingTerms(input, environmentId, request = input.request, roles = undefined, own = null) {
  const o = input.nativeDestinations?.[environmentId];
  let catalog;
  try { catalog = JSON.parse(o?.capabilities?.valueText); } catch { /* unknown catalog */ }
  const version = o?.environment?.value?.serverVersion;
  const resolve = (pin) => catalog?.runtimeMode === 'full-access' && record(pin)
    ? offered(catalog, { ...pin, runtimeMode: 'full-access' }, version) : null;
  const driver = term('driver-model', !!resolve(request) && request.runtimeMode === 'full-access', catalog);
  if (roles !== undefined) {
    const staff = catalog?.runtimeMode === 'full-access' ? mixedStaffing(roles, input.staffing, catalog, version, own)
      : { state: catalog ? 'fail' : 'unknown', evidence: { reason: 'catalog-not-full-access' } };
    return [driver, { code: 'local-staffing', state: staff.state, evidence: { ...staff.evidence, serverVersion: version ?? null } }];
  }
  const author = resolve(input.staffing?.author);
  const reviewer = resolve(input.staffing?.reviewer);
  return [driver,
    term('local-staffing', !!author && !!reviewer && author.provider.driverKind !== reviewer.provider.driverKind
      && Array.isArray(input.staffing?.advisers) && input.staffing.advisers.every((a) => resolve(a)),
    { staffing: input.staffing ?? null, catalog: catalog ?? null, serverVersion: version ?? null })];
}

// Mixed-preset driver decision per destination, from that destination's own
// account-bound observation and exact catalog bytes. Activation comes from config bytes.
// Other presets keep legacy placement and staffing: selection is inert for them.
function driverDecisions(input, config, now) {
  const s = input.driverSelection;
  if (s === undefined) return { decisions: null, replay: {} };
  if (!record(s) || !record(s.destinations)) throw new Error('driver-selection-schema');
  if (s.preset !== 'mixed') return { decisions: null, replay: {} };
  const decisions = {};
  const replay = {}; // exact facts per environment, for a replayed local start
  for (const host of config.hosts) {
    const capabilitiesText = input.nativeDestinations?.[host.environmentId]?.capabilities?.valueText;
    if (typeof capabilitiesText !== 'string') continue;
    const own = s.destinations[host.environmentId];
    const serverVersion = input.nativeDestinations?.[host.environmentId]?.environment?.value?.serverVersion;
    const facts = { schemaVersion: 1, kind: 'driver-selection', preset: s.preset, entry: 'fleet',
      environmentId: host.environmentId, configText: input.configText, configDigest: input.configDigest,
      ...(typeof serverVersion === 'string' ? { serverVersion } : {}),
      ...Object.fromEntries(['explicit', 'pilot'].filter((k) => s[k] !== undefined).map((k) => [k, s[k]])),
      ...Object.fromEntries(['usage', 'identity', 'exhaustion'].filter((k) => own?.[k] !== undefined).map((k) => [k, own[k]])) };
    try { decisions[host.environmentId] = selectDriver(facts, capabilitiesText, now); replay[host.environmentId] = facts; }
    catch (error) { if (error.message !== 'capabilities-json') throw error; }
  }
  return { decisions, replay };
}

export function planIntake(input, now) {
  const config = parseFleetConfig(input.configText, input.configDigest);
  if (input.request?.role !== 'driver') throw new Error('driver-role-required');
  const { decisions, replay } = driverDecisions(input, config, now);
  // Mixed plans staff from the run-pinned role snapshot; legacy plans keep supplied pins.
  const roles = decisions ? parseRoleSnapshot(input.roleSnapshot) : undefined;
  // A destination's own selected role snapshot (exact bytes + digest) may carry explicit
  // instance pins for that destination only; the origin's own snapshot is the run snapshot.
  if (decisions && input.roleSnapshots !== undefined && !record(input.roleSnapshots)) throw new Error('role-snapshot-schema');
  const ownRoles = decisions ? Object.fromEntries(Object.entries(input.roleSnapshots ?? {})
    .map(([environmentId, snapshot]) => [environmentId, parseRoleSnapshot(snapshot)])) : {};
  const own = (environmentId) => ownRoles[environmentId]
    ?? (environmentId === input.origin.environmentId ? roles : null) ?? null;
  const pins = decisions && Object.fromEntries(Object.entries(decisions)
    .filter(([, d]) => d.disposition === 'bind').map(([e, d]) => [e, d.binding]));
  const pinned = (environmentId) => pins?.[environmentId] ? { ...input.request, ...pins[environmentId] } : input.request;
  const initial = recommend(input, now, pins); // Validate and rank the unchanged supplied facts.
  /** @type {{ code: string, state: string, environmentId?: string, evidence: unknown }[]} */
  const terms = initial.excluded.map((e) => ({ code: 'route-eligibility',
    state: e.reasons.some((r) => /unproven|missing/.test(r)) ? 'unknown' : 'fail',
    environmentId: e.environmentId, evidence: e }));
  const intake = input.intake ?? {};
  const local = (request = input.request) => {
    const localTerms = staffingTerms(input, input.origin.environmentId, request, roles, own(input.origin.environmentId));
    terms.push(...localTerms.map((t) => ({ ...t, environmentId: input.origin.environmentId })));
    return localTerms.every((t) => t.state === 'pass');
  };
  const result = (disposition, reason, selected = null, extra = /** @type {{ launch?: object }} */ ({})) => structuredClone({
    schemaVersion: 1, kind: 'intake-plan', configDigest: input.configDigest, evaluatedAt: now,
    request: input.request, disposition, reason, selected, terms,
    counts: Object.fromEntries(['pass', 'fail', 'unknown', 'n/a'].map((s) => [s, terms.filter((t) => t.state === s).length])),
    ...extra,
  });
  const stay = (reason, request, extra) => local(request) ? result('stay', reason, null, extra) : result('hold', 'local-staffing-unproven');
  if (intake.routed === true) return stay('already-routed');
  if (intake.kind !== 'new-task' || intake.willDispatch !== true) return stay('not-intake');
  const named = intake.namedHost;
  if (named === 'here' || config.hosts.some((h) => h.id === named && h.environmentId === input.origin.environmentId)) return stay('named-local');
  if (named != null && !config.hosts.some((h) => h.id === named)) {
    terms.push(term('named-host', false, named));
    return stay('routing unknown host');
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
  for (const [environmentId, d] of Object.entries(decisions ?? {})) terms.push({ code: 'driver-selection',
    state: d.disposition === 'bind' ? 'pass' : 'fail', environmentId,
    evidence: { disposition: d.disposition, reason: d.reason, driver: d.driver, recommended: d.recommended,
      activation: d.activation, windows: d.windows, identity: d.identity } });
  const exclusions = structuredClone(input.exclusions);
  for (const host of config.hosts) {
    if (named != null && host.id !== named) exclusions.hosts[host.id] = 'explicit-named-host';
    const selected = initial.eligible.find((h) => h.hostId === host.id);
    if (!selected) continue;
    const observation = input.nativeDestinations?.[host.environmentId];
    const capabilitiesText = observation?.capabilities?.valueText;
    const checks = staffingTerms(input, host.environmentId, pinned(host.environmentId), roles, own(host.environmentId));
    checks.push(term('project-list', Array.isArray(observation?.projectList)
      && observation.projectList.length > 0, observation?.projectList));
    checks.push(term('catalog-digest', typeof capabilitiesText === 'string'
      && hash(capabilitiesText) === selected.destinationCapabilitiesDigest, capabilitiesText));
    if (typeof capabilitiesText === 'string') {
      try { checks.push(...inspectDestination(observation, { ...initial, request: pinned(host.environmentId), selected }, capabilitiesText, now)); }
      catch { checks.push(term('native-destination', false, observation)); }
    } else checks.push(term('native-destination', false, observation));
    terms.push(...checks.map((t) => ({ ...t, environmentId: host.environmentId })));
    if (checks.some((t) => t.state !== 'pass')) exclusions.hosts[host.id] = 'pre-launch-unproven';
  }
  const recommendation = recommend({ ...input, exclusions }, now, pins);
  const selected = recommendation.selected;
  if (!selected && Object.values(decisions ?? {}).some((d) => d.disposition !== 'bind')) return result('hold', 'driver-selection-hold');
  if (!selected) return stay('no-eligible-host');
  const driver = decisions?.[selected.environmentId];
  if (driver) selected.driver = driver;
  // A selected origin keeps its own pin: staffing uses it and the outcome carries the
  // exact facts for a replayed local start. A stay carries no launch authority.
  if (selected.environmentId === input.origin.environmentId) {
    return driver ? stay('selected-local', pinned(selected.environmentId),
      { localDriver: { facts: replay[selected.environmentId], decision: driver } }) : stay('selected-local');
  }
  const launch = { environmentId: selected.environmentId, projectId: selected.projectId,
    clientRequestId: intake.launchKey, title: `${input.origin.title} [${intake.launchKey}]`,
    delegatedFrom: { environmentId: input.origin.environmentId, threadId: input.origin.threadId, title: input.origin.title },
    message: JSON.stringify({ taskText: intake.taskText, scope: intake.scope, authority: intake.authority,
      routed: true, grantCitation: intake.grantCitation, launchKey: intake.launchKey,
      ...(driver ? { driverBinding: driver.binding } : {}),
      ...(roles ? { roleSnapshotDigest: (own(selected.environmentId) ?? roles).digest } : {}),
      acceptanceOnly: 'Check scope/authority, readable inputs and local staffing (author, different-provider reviewer, advisers if needed). '
        + 'Do no implementation. End with exactly AXSTACK-ACCEPT or AXSTACK-HANDBACK <reason>. Wait for proceed.' }) };
  return result('launch', 'whole-task-intake', selected, { launch });
}

export function bindIntakePlan(input, saved, configDigest, now, capabilitiesText, resolved, kind) {
  const hold = (code) => { throw Object.assign(new Error(code), { exitCode: 2 }); };
  if (kind !== 'launch') hold('driver-launch-only');
  if (configDigest !== input.configDigest) hold('config-digest-mismatch');
  const current = planIntake(input, now);
  if (canonical(saved) !== canonical(current)) hold('intake-plan-mismatch');
  if (current.disposition !== 'launch') hold(current.reason);
  if (hash(capabilitiesText) !== current.selected.destinationCapabilitiesDigest) hold('capabilities-digest-mismatch');
  // A plan-carried driver binding replaces the role model; otherwise the role must match the request pin.
  const binding = current.selected.driver?.binding ?? null;
  const r = binding ?? input.request;
  if (!binding && (r.providerInstanceId !== resolved?.providerInstanceId || r.model !== resolved?.model
    || r.options[resolved?.effortOption?.id] !== resolved?.effortOption?.value)) hold('settings-mismatch');
  return { launch: current.launch, planTerms: current.terms, binding,
    options: Object.entries(r.options).sort(([a], [b]) => a.localeCompare(b)).map(([id, value]) => ({ id, value })),
    destination: { environmentId: current.selected.environmentId, projectId: current.selected.projectId },
    fleetBinding: { configDigest, destinationSnapshotId: current.selected.destinationSnapshotId,
      destinationCapabilitiesDigest: current.selected.destinationCapabilitiesDigest } };
}
