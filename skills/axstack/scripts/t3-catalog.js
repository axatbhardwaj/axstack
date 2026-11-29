// Shared predicates over saved T3 orchestrator_capabilities. No I/O or state.
//
// T3 serializes a provider's runtimeModes only when its supported list is non-empty;
// for an absent or empty list, providerRuntimeMode keeps the requested mode.
// Verified from installed source: 0.1.5 for Codex and Claude, 0.1.13 for every driver
// (OrchestratorMcpService capabilities and providerRuntimeMode). Omission under any
// other or unknown server version is unproven.
const OMISSION = { '0.1.5': ['codex', 'claudeAgent'], '0.1.13': null };

const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function modeSupported(provider, mode, serverVersion) {
  const modes = provider?.runtimeModes;
  if (Array.isArray(modes) && modes.length > 0) return modes.includes(mode);
  if (modes !== undefined && !(Array.isArray(modes) && modes.length === 0)) return false;
  if (typeof serverVersion !== 'string' || !Object.hasOwn(OMISSION, serverVersion)) return false;
  return OMISSION[serverVersion] === null || OMISSION[serverVersion].includes(provider?.driverKind);
}

// Exactly one instance with this ID, available (child-capable, unconstrained) and
// supporting the mode.
export function executable(catalog, providerInstanceId, mode, serverVersion) {
  const matches = Array.isArray(catalog?.providers)
    ? catalog.providers.filter((p) => p?.providerInstanceId === providerInstanceId) : [];
  const p = matches.length === 1 ? matches[0] : null;
  return p && p.canRunChildTask === true && typeof p.driverKind === 'string' && Array.isArray(p.constraints)
    && p.constraints.length === 0 && modeSupported(p, mode, serverVersion) ? p : null;
}

export function optionValues(model, id) {
  const option = (Array.isArray(model?.options) ? model.options : []).filter((o) => o?.id === id);
  if (option.length !== 1) return [];
  const values = option[0].values ?? option[0].options?.map((v) => v?.id);
  return Array.isArray(values) ? values : [];
}

// The pin's provider is executable in its mode and its model advertises every option value.
export function offered(catalog, pin, serverVersion) {
  const p = executable(catalog, pin?.providerInstanceId, pin?.runtimeMode ?? 'full-access', serverVersion);
  const models = Array.isArray(p?.models) ? p.models.filter((m) => m?.id === pin?.model) : [];
  if (models.length !== 1) return null;
  const options = pin.options ?? {};
  if (!record(options) || !Object.entries(options).every(([id, value]) => optionValues(models[0], id).includes(value))) return null;
  return { provider: p, model: models[0] };
}
