import { readFileSync } from 'node:fs';

const bindings = { codex: 'codex', claude: 'claudeAgent', grok: 'grok', antigravity: 'antigravity' };
const effortIds = { codex: 'reasoningEffort', claude: 'effort', grok: 'reasoningEffort', antigravity: 'thought_level' };
// Every Axstack Google binding is plain Neon at medium or high; nothing else is eligible.
const NEON = Object.freeze({ model: 'gemini-4-neon', efforts: ['medium', 'high'] });
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const optionValues = (option) => option.values ?? option.options?.map((value) => value.id);

function argumentsFrom(args) {
  const options = { excluded: [] };
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!['--provider', '--capabilities', '--class', '--model', '--effort', '--exclude', '--instance'].includes(flag)) {
      throw new Error(`unexpected argument ${flag}`);
    }
    const value = args[i + 1];
    if (!nonempty(value) || value.startsWith('--')) throw new Error(`expected value after ${flag}`);
    if (flag === '--exclude') options.excluded.push(value);
    else {
      const key = flag.slice(2);
      if (key in options) throw new Error(`duplicate argument ${flag}`);
      options[key] = value;
    }
  }
  if (!options.provider || !options.capabilities || !options.effort) {
    throw new Error('expected --provider codex|claude|grok|antigravity --capabilities path --effort level');
  }
  return options;
}

// Without an explicit pin, only the fixed canonical instance ID binds (no sibling
// inference). An explicit pin (a run-pinned role's providerInstanceId) binds exactly
// that instance; it must be unique and of the provider's driver kind.
function providerFrom(catalog, provider, pin) {
  if (!Array.isArray(catalog?.providers) || catalog.providers.some((p) =>
    !p || !nonempty(p.providerInstanceId) || !nonempty(p.driverKind))) {
    throw new Error('malformed capabilities providers');
  }
  const id = pin ?? bindings[provider];
  const matches = catalog.providers.filter((p) => p.providerInstanceId === id);
  if (matches.length !== 1 || matches[0].driverKind !== bindings[provider]) {
    throw new Error(`unknown or ambiguous provider instance ${id}`);
  }
  const instance = matches[0];
  if (!Array.isArray(instance.models) || instance.models.some((model) =>
    !model || !nonempty(model.id) || !Array.isArray(model.options ?? []) || (model.options ?? []).some((option) =>
      !option || !nonempty(option.id) || (option.options !== undefined &&
        (!Array.isArray(option.options) || option.options.some((value) => !value || !nonempty(value.id))))
      || (option.values !== undefined && (!Array.isArray(option.values)
        || option.values.some((value) => typeof value !== 'boolean' && !nonempty(value))))))) {
    throw new Error('malformed capabilities models or options');
  }
  return instance;
}

export function classPattern(provider, modelClass) {
  return provider === 'codex' ? new RegExp(`^gpt-(\\d+(?:\\.\\d+)*)-${modelClass}$`)
    : new RegExp(`^claude-${modelClass}-(\\d+-\\d+)$`);
}

/** @param {{ provider?: string, model?: string, class?: string, excluded: string[] }} options */
function modelFrom(models, options) {
  const { provider, model: pin, class: modelClass, excluded } = options;
  if (pin && pin !== 'null') {
    const model = models.find((model) => model.id === pin && !excluded.includes(model.id));
    if (!model) throw new Error(`missing requested model ${pin}`);
    return model;
  }
  if (!pin && !modelClass) throw new Error('expected --class or --model (use --model null for a null role)');
  if (!modelClass) {
    if (['codex', 'claude'].includes(provider)) {
      throw new Error(`intentional absence for ${provider}: missing model and class`);
    }
    const model = models[0];
    if (!model || excluded.includes(model.id)) throw new Error('missing first listed model');
    if (!model.id.startsWith('grok-')) throw new Error(`first listed model ${model.id} is not grok-family`);
    return model;
  }
  if (!['codex', 'claude'].includes(provider) || !/^[a-z]+$/.test(modelClass)) {
    throw new Error(`unsupported model class ${modelClass} for ${provider}`);
  }
  const pattern = classPattern(provider, modelClass);
  const candidates = models.filter((model) => pattern.test(model.id) && !excluded.includes(model.id));
  candidates.sort((a, b) => {
    const left = a.id.match(pattern)[1].split(/[.-]/).map(Number);
    const right = b.id.match(pattern)[1].split(/[.-]/).map(Number);
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const difference = (right[i] ?? 0) - (left[i] ?? 0);
      if (difference) return difference;
    }
    return 0;
  });
  if (!candidates.length) throw new Error(`no matching ${modelClass} model for ${provider}`);
  return candidates[0];
}

/** @param {{provider?: string, model?: string, class?: string, effort?: string, instance?: string, excluded: string[]}} options */
export function resolveModel(catalog, options) {
  const { provider, effort } = options;
  if (!Object.hasOwn(bindings, provider)) throw new Error(`unknown provider ${provider}`);
  if (provider === 'antigravity' && (options.class || options.model !== NEON.model)) {
    throw new Error(`antigravity accepts only the exact ${NEON.model} pin with no class`);
  }
  const instance = providerFrom(catalog, provider, options.instance);
  const model = modelFrom(instance.models, options);
  if ((options.class === 'terra' || /^gpt-\d+(?:\.\d+)*-terra$/.test(model.id)) && effort !== 'high') {
    throw new Error('Terra requires exactly high effort');
  }
  // An explicit model supplied with its class must belong to that accepted class.
  if (options.class && options.model && options.model !== 'null'
    && (!['codex', 'claude'].includes(provider) || !/^[a-z]+$/.test(options.class) || !classPattern(provider, options.class).test(model.id))) {
    throw new Error(`model ${model.id} does not match class ${options.class}`);
  }
  const effortOptions = (model.options ?? []).filter((option) => option.id === effortIds[provider]);
  if (effortOptions.length !== 1 || !optionValues(effortOptions[0])?.includes(effort)
    || (provider === 'grok' && effort === 'max')
    || (provider === 'antigravity' && !NEON.efforts.includes(effort))) {
    throw new Error(`unsupported effort ${effort} for ${provider}/${model.id}`);
  }
  const effortOption = { id: effortOptions[0].id, value: effort };
  return { provider, providerInstanceId: instance.providerInstanceId, model: model.id, effortOption };
}

if (import.meta.main) {
  try {
    const options = argumentsFrom(process.argv.slice(2));
    const path = options.capabilities;
    const catalog = JSON.parse(readFileSync(path, 'utf8'));
    console.log(JSON.stringify({ ...resolveModel(catalog, options), source: 'capabilities', path }));
  } catch (error) {
    console.error(`model capabilities resolution hold: ${error.message}`);
    process.exitCode = 1;
  }
}
