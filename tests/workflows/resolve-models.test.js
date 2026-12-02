import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/resolve-models.js`;
const capabilities = JSON.parse(readFileSync(`${import.meta.dir}/fixtures/t3-capabilities.json`, 'utf8'));
const fresh = () => structuredClone(capabilities);
const entry = (id, optionId = 'reasoningEffort', values = ['high']) => ({
  id, options: [{ id: optionId, options: values.map((id) => ({ id })) }],
});

function resolve(data = capabilities, args = ['--class', 'sol'], provider = 'codex', effort = 'high') {
  const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/axstack-capabilities-`);
  const path = `${dir}/capabilities.json`;
  if (data !== null) writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
  const result = Bun.spawnSync(['bun', script, '--provider', provider, '--capabilities', path,
    '--effort', effort, ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { status: result.exitCode, output: result.stdout.toString(), error: result.stderr.toString(), path };
}

function held(result, reason) {
  expect(result.status).toBe(1);
  expect(result.output).toBe('');
  expect(result.error).toMatch(/hold/i);
  expect(result.error).toMatch(reason);
}

test('capabilities binds Codex and Claude classes with exact provenance, family and effort IDs', () => {
  for (const [provider, modelClass, model, providerInstanceId, optionId, family] of [
    ['codex', 'sol', 'gpt-6.1-sol', 'codex', 'reasoningEffort', 'codex'],
    ['codex', 'astra', 'gpt-6-astra', 'codex', 'reasoningEffort', 'codex'],
    ['claude', 'opus', 'claude-opus-5-5', 'claudeAgent', 'effort', 'claude'],
    ['claude', 'sonnet', 'claude-sonnet-5-5', 'claudeAgent', 'effort', 'claude'],
    ['claude', 'fable', 'claude-fable-5-1', 'claudeAgent', 'effort', 'claude'],
  ]) {
    const result = resolve(capabilities, ['--class', modelClass], provider);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.output)).toEqual({ provider, providerInstanceId, model, family,
      effortOption: { id: optionId, value: 'high' }, source: 'capabilities', path: result.path });
  }
});

test('capabilities emits the grok family for a launch-by-agent-ID Grok binding', () => {
  const result = resolve(capabilities, ['--model', 'null'], 'grok');
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({ providerInstanceId: 'grok', model: 'grok-4.7', family: 'grok' });
});

test.each([
  ['--model pin', 'codex', ['--model', 'gpt-6-sol'], 0],
  ['--class winner', 'codex', ['--class', 'sol'], 0],
  ['--class Claude winner', 'claude', ['--class', 'opus'], 1],
  ['Grok default', 'grok', ['--model', 'null'], 2],
])('capabilities holds a duplicate (providerInstanceId, model.id) on the %s path', (_, provider, args, index) => {
  const data = fresh();
  const instance = data.providers[index];
  const control = resolve(data, args, provider);
  expect(control.status).toBe(0);
  const { model } = JSON.parse(control.output);
  instance.models.push(structuredClone(instance.models.find(({ id }) => id === model)));
  held(resolve(data, args, provider),
    new RegExp(`duplicate model ${model.replaceAll('.', '\\.')} in provider instance ${instance.providerInstanceId}`));
});

test('capabilities ignores a duplicate of a model it does not resolve', () => {
  const data = fresh();
  data.providers[0].models.push(structuredClone(data.providers[0].models[1]));
  const result = resolve(data, ['--class', 'sol']);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output).model).toBe('gpt-6.1-sol');
});

test('capabilities orders version components numerically and ignores other classes and previews', () => {
  for (const [provider, ids, expected] of [
    ['codex', ['gpt-6.9-sol', 'gpt-6.10-sol', 'gpt-6-sol', 'gpt-9-sol-preview', 'gpt-10-astra'], 'gpt-6.10-sol'],
    ['claude', ['claude-sol-5-9', 'claude-sol-5-10', 'claude-sol-4-99', 'claude-sol-8-2-preview'], 'claude-sol-5-10'],
  ]) {
    const data = fresh();
    data.providers.find((p) => p.providerInstanceId === (provider === 'claude' ? 'claudeAgent' : provider))
      .models = ids.map((id) => entry(id, provider === 'claude' ? 'effort' : 'reasoningEffort'));
    const result = resolve(data, ['--class', 'sol'], provider);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.output).model).toBe(expected);
  }
});

test('capabilities uses an explicit preset pin as given ahead of a class', () => {
  const result = resolve(capabilities, ['--model', 'gpt-6-sol', '--class', 'sol']);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output).model).toBe('gpt-6-sol');
  held(resolve(capabilities, ['--model', 'missing', '--class', 'sol']), /missing.*model|model.*missing/i);
});

for (const preset of ['mixed', 'claude-only']) {
  test(`capabilities: ${preset} adviser binds Fable 5.2 high without substitution`, () => {
    const { roles } = JSON.parse(readFileSync(`${import.meta.dir}/../../profiles/presets/${preset}.json`, 'utf8'));
    const role = roles.find(({ id }) => id === 'axstack-advisor-claude');
    expect(role).toMatchObject({ provider: 'claude', modelClass: 'fable',
      model: 'claude-fable-5-2', thinkingOptionId: 'high' });
    const data = fresh();
    const claude = data.providers.find((p) => p.providerInstanceId === 'claudeAgent');
    claude.models = ['claude-fable-5-1', 'claude-fable-5-2', 'claude-fable-5-3']
      .map((id) => entry(id, 'effort', ['medium', 'high']));
    const args = ['--model', role.model, '--class', role.modelClass];
    const result = resolve(data, args, role.provider, role.thinkingOptionId);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.output)).toMatchObject({ provider: 'claude',
      providerInstanceId: 'claudeAgent', model: 'claude-fable-5-2',
      effortOption: { id: 'effort', value: 'high' } });
    claude.models.splice(1, 1);
    held(resolve(data, args, role.provider, role.thinkingOptionId), /missing requested model claude-fable-5-2/i);
    claude.models.push(entry('claude-fable-5-2', 'effort', ['medium']));
    held(resolve(data, args, role.provider, role.thinkingOptionId), /unsupported effort high/i);
  });
}

test('capabilities: Claude-only Scout binds Haiku 5.5 medium without substitution', () => {
  const { roles } = JSON.parse(readFileSync(`${import.meta.dir}/../../profiles/presets/claude-only.json`, 'utf8'));
  const data = fresh();
  const claude = data.providers.find((p) => p.providerInstanceId === 'claudeAgent');
  const role = roles.find((role) => role.id === 'axstack-explore-codebase');
  const args = ['--model', role.model, '--class', role.modelClass];
  claude.models = ['claude-haiku-4-5', 'claude-haiku-5-5', 'claude-haiku-5-6']
    .map((id) => entry(id, 'effort', ['medium', 'high']));
  const result = resolve(data, args, role.provider, role.thinkingOptionId);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({ model: 'claude-haiku-5-5',
    effortOption: { id: 'effort', value: 'medium' } });
  claude.models = [entry('claude-haiku-4-5', 'effort')];
  held(resolve(data, args, role.provider, role.thinkingOptionId), /missing requested model claude-haiku-5-5/i);
  claude.models.push(entry('claude-haiku-5-5', 'effort', ['low']));
  held(resolve(data, args, role.provider, role.thinkingOptionId), /unsupported effort medium/i);
});

test.each([
  ['axstack-explore-codebase', 'claudeAgent', 'sonnet', 'claude-sonnet-5-5', 'effort'],
  ['axstack-explore-codebase-terra', 'codex', 'sol', 'gpt-6.2-sol', 'reasoningEffort'],
])('mixed Scout seat %s holds on missing class or high effort', (id, instanceId, modelClass, model, optionId) => {
  const { roles } = JSON.parse(readFileSync(`${import.meta.dir}/../../profiles/presets/mixed.json`, 'utf8'));
  const role = roles.find((item) => item.id === id);
  expect(role).toBeDefined();
  const data = fresh();
  const instance = data.providers.find((provider) => provider.providerInstanceId === instanceId);
  const args = [...(role.model ? ['--model', role.model] : []), '--class', role.modelClass];
  instance.models = instance.models.filter((item) => !item.id.endsWith(`-${modelClass}`) && item.id !== model);
  instance.models.push(entry(model, optionId));
  const result = resolve(data, args, role.provider, role.thinkingOptionId);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({ providerInstanceId: instanceId, model,
    effortOption: { id: optionId, value: 'high' } });
  instance.models.pop();
  held(resolve(data, args, role.provider, role.thinkingOptionId), new RegExp(`no matching ${modelClass} model`, 'i'));
  instance.models.push(entry(model, optionId, ['low']));
  held(resolve(data, args, role.provider, role.thinkingOptionId), /unsupported effort high/i);
});

test('Codex-only Scout retains its Luna xhigh seat', () => {
  const data = fresh();
  data.providers.find((provider) => provider.providerInstanceId === 'codex')
    .models.push(entry('gpt-6-luna', 'reasoningEffort', ['xhigh']));
  const { roles } = JSON.parse(readFileSync(`${import.meta.dir}/../../profiles/presets/codex-only.json`, 'utf8'));
  const luna = roles.find((role) => role.id === 'axstack-explore-codebase-luna');
  const result = resolve(data, ['--class', luna.modelClass], luna.provider, luna.thinkingOptionId);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({ provider: 'codex', model: 'gpt-6-luna',
    effortOption: { id: 'reasoningEffort', value: 'xhigh' } });
});

test('capabilities model:null without class holds Codex/Claude and binds launch-by-agent-ID providers', () => {
  const data = fresh();
  data.providers[2].models.push(entry('grok-9'));
  for (const provider of ['codex', 'claude']) {
    held(resolve(data, ['--model', 'null'], provider), /intentional absence/i);
  }
  const grok = resolve(data, ['--model', 'null'], 'grok');
  expect(grok.status).toBe(0);
  expect(JSON.parse(grok.output)).toMatchObject({ model: 'grok-4.7',
    effortOption: { id: 'reasoningEffort', value: 'high' } });
  const result = resolve(capabilities, ['--model', 'null', '--class', 'fable'], 'claude');
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output).model).toBe('claude-fable-5-1');
});

for (const preset of ['codex-only', 'claude-only']) {
  test(`capabilities holds every intentional absence in the real ${preset} preset`, () => {
    const { roles } = JSON.parse(readFileSync(`${import.meta.dir}/../../profiles/presets/${preset}.json`, 'utf8'));
    const absent = roles.filter((role) => role.model === null && !role.modelClass);
    expect(absent.length).toBeGreaterThan(0);
    for (const role of absent) {
      held(resolve(capabilities, ['--model', String(role.model)], role.provider, role.thinkingOptionId),
        /intentional absence/i);
    }
  });
}

test('capabilities validates effort on the selected model without choosing an older model', () => {
  const data = fresh();
  data.providers[0].models[0].options[0].options = [{ id: 'low', isDefault: true }];
  held(resolve(data), /unsupported effort.*high/i);
  held(resolve(capabilities, ['--model', 'null'], 'grok', 'max'), /unsupported effort.*max/i);
  // Even a malformed advertisement cannot override Grok's max exclusion.
  data.providers[2].models[0].options[0].options.push({ id: 'max' });
  held(resolve(data, ['--model', 'null'], 'grok', 'max'), /unsupported effort.*max/i);
});

test('capabilities holds missing files, malformed JSON and malformed provider/model options', () => {
  const malformed = [null, '{', {}, { providers: {} }, { providers: [null] }];
  for (const change of [
    (p) => { p.models = {}; }, (p) => { p.models[0] = null; },
    (p) => { p.models[0].id = 42; }, (p) => { p.models[0].options = {}; },
    (p) => { p.models[0].options[0].options = {}; },
    (p) => { p.models[0].options[0].options = [{ id: null }]; },
  ]) {
    const data = fresh(); change(data.providers[0]);
    held(resolve(data), /malformed capabilities models or options/);
  }
  for (const data of malformed) held(resolve(data), /capabilities/i);
});

test('capabilities holds unknown or ambiguous provider instances without substitution', () => {
  held(resolve(capabilities, ['--class', 'sol'], 'other'), /provider/i);
  const absent = fresh(); absent.providers = absent.providers.slice(1);
  held(resolve(absent), /provider instance/i);
  const wrong = fresh(); wrong.providers[0].driverKind = 'grok';
  held(resolve(wrong), /provider instance/i);
  const duplicate = fresh(); duplicate.providers.push(duplicate.providers[0]);
  held(resolve(duplicate), /provider instance/i);
});

test('capabilities holds empty catalogs, unknown classes and unsupported effort options', () => {
  held(resolve(capabilities, ['--class', 'unknown']), /matching.*model/i);
  held(resolve(capabilities, ['--class', 'sol'], 'grok'), /class/i);
  held(resolve(capabilities, ['--model', 'null'], 'antigravity'), /antigravity.*gemini-4-neon/i);
  const empty = fresh(); empty.providers[0].models = [];
  held(resolve(empty, ['--model', 'null']), /model/i);
  const noEffort = fresh(); noEffort.providers[0].models[0].options = [];
  held(resolve(noEffort), /unsupported effort/i);
  const wrongEffort = fresh(); wrongEffort.providers[0].models[0].options[0].id = 'effort';
  held(resolve(wrongEffort), /unsupported effort/i);
});

test('capabilities preserves explicit rejection exclusions and holds when all matches are fenced', () => {
  const result = resolve(capabilities, ['--class', 'sol', '--exclude', 'gpt-6.1-sol']);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output).model).toBe('gpt-6-sol');
  held(resolve(capabilities, ['--class', 'sol', '--exclude', 'gpt-6.1-sol', '--exclude', 'gpt-6-sol']), /matching.*model/i);
  held(resolve(capabilities, ['--class', 'sol', '--exclude']), /exclude/i);
});

test('capabilities rejects any Antigravity model outside the pinned bindings', () => {
  const data = fresh();
  data.providers = data.providers.filter((p) => p.providerInstanceId !== 'antigravity');
  data.providers.push({ providerInstanceId: 'antigravity', driverKind: 'antigravity',
    models: [{ id: 'retired-high', options: [{ id: 'thought_level', values: ['high'] }] }] });
  held(resolve(data, ['--model', 'retired-high'], 'antigravity'), /antigravity.*gemini-4-neon/);
});

test('capabilities rejects missing CLI values and unknown flags', () => {
  for (const args of [['--class'], ['--model'], ['--unknown', 'value'], ['--effort', ''], ['--capabilities', '']]) {
    held(resolve(capabilities, args), /expected|argument/i);
  }
});

test('capabilities holds an unconfigured model instead of silently treating it as model:null', () => {
  held(resolve(capabilities, []), /expected.*class.*model|missing.*model/i);
});

test('mixed tracker checker resolves its configured Claude class at low effort', () => {
  const { roles } = JSON.parse(readFileSync(`${import.meta.dir}/../../profiles/presets/mixed.json`, 'utf8'));
  const role = roles.find(({ id }) => id === 'axstack-checker');
  const args = role.modelClass ? ['--class', role.modelClass] : ['--model', String(role.model)];
  const result = resolve(capabilities, args, role.provider, role.thinkingOptionId);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({ provider: 'claude', providerInstanceId: 'claudeAgent',
    model: 'claude-sonnet-5-5', effortOption: { id: 'effort', value: 'low' } });
});

test('mixed Sol seats and the codex-only Terra reviewer resolve at high from saved capabilities', () => {
  const data = fresh();
  data.providers.find((provider) => provider.providerInstanceId === 'codex')
    .models.push(entry('gpt-6.2-sol'), entry('gpt-6.1-terra'));
  for (const [preset, id, model] of [
    ['mixed', 'axstack-research-code-sol', 'gpt-6.2-sol'],
    ['mixed', 'axstack-explore-execution-sol', 'gpt-6.2-sol'],
    ['mixed', 'axstack-explainer-review', 'gpt-6.2-sol'],
    ['codex-only', 'axstack-reviewer-secondary', 'gpt-6.1-terra'],
  ]) {
    const { roles } = JSON.parse(readFileSync(`${import.meta.dir}/../../profiles/presets/${preset}.json`, 'utf8'));
    const role = roles.find((role) => role.id === id);
    const args = [...(role.model ? ['--model', role.model] : []), '--class', role.modelClass];
    const result = resolve(data, args, role.provider, role.thinkingOptionId);
    expect(result.status, `${preset}: ${id}`).toBe(0);
    expect(JSON.parse(result.output)).toMatchObject({ provider: 'codex', providerInstanceId: 'codex',
      model, effortOption: { id: 'reasoningEffort', value: 'high' } });
  }
});

test('Terra class and explicit pins reject every effort except high without coercion', () => {
  const data = fresh();
  data.providers[0].models.push(entry('gpt-6.1-terra', 'reasoningEffort', ['low', 'medium', 'high', 'xhigh']));
  for (const args of [['--class', 'terra'], ['--model', 'gpt-6.1-terra'],
    ['--class', 'terra', '--model', 'gpt-6-sol']]) {
    for (const effort of ['low', 'medium', 'xhigh']) {
      held(resolve(data, args, 'codex', effort), /Terra.*(?:exactly|requires?).*high/i);
    }
  }
  const result = resolve(data, ['--model', 'gpt-6.1-terra']);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({ model: 'gpt-6.1-terra',
    effortOption: { id: 'reasoningEffort', value: 'high' } });
  // The newest Terra lacking high must hold, even with an older usable Terra.
  data.providers[0].models.push(entry('gpt-6.2-terra', 'reasoningEffort', ['xhigh']));
  held(resolve(data, ['--class', 'terra']), /unsupported effort high.*gpt-6.2-terra/i);
});


test('current T3 values arrays resolve high without normalizing the saved snapshot', () => {
  const data = fresh();
  for (const provider of data.providers) for (const model of provider.models) {
    for (const option of model.options) {
      option.values = option.options.map(({ id }) => id);
      delete option.options;
    }
  }
  const result = resolve(data);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({ model: 'gpt-6.1-sol',
    effortOption: { id: 'reasoningEffort', value: 'high' } });
  data.providers[0].models[0].options[0].values = ['low'];
  held(resolve(data), /unsupported effort high/);
  data.providers[0].models[0].options[0].values = [null];
  held(resolve(data), /malformed capabilities/);
});

test.each([null, undefined])('optionless sibling models do not block resolution (%j)', (options) => {
  const data = fresh();
  const grok = data.providers.find((provider) => provider.providerInstanceId === 'grok');
  const control = resolve(data, ['--model', 'null'], 'grok');
  expect(control.status).toBe(0);
  grok.models.push({ id: 'grok-image', options });
  const result = resolve(data, ['--model', 'null'], 'grok');
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({ model: 'grok-4.7',
    effortOption: { id: 'reasoningEffort', value: 'high' } });
  // An optionless selected model must hold, never borrow a sibling's effort.
  held(resolve(data, ['--model', 'grok-image'], 'grok'), /unsupported effort high.*grok-image/);
});


test.each(['claude-fable-5-1', 'gpt-6-astra', 'codex-auto-review', 'xgrok-4.7'])(
  'Grok default rejects first-listed %s without selecting a later Grok', (id) => {
    const data = fresh();
    const grok = data.providers.find((provider) => provider.providerInstanceId === 'grok');
    const control = resolve(data, ['--model', 'null'], 'grok');
    expect(control.status).toBe(0);
    expect(JSON.parse(control.output)).toMatchObject({ model: 'grok-4.7',
      effortOption: { id: 'reasoningEffort', value: 'high' } });
    grok.models.unshift(entry(id));
    held(resolve(data, ['--model', 'null'], 'grok'), /first listed model .* is not grok-family/);
    const pinned = resolve(data, ['--model', 'grok-4.7'], 'grok');
    expect(pinned.status).toBe(0);
    expect(JSON.parse(pinned.output).model).toBe('grok-4.7');
  },
);

test('Grok default keeps the first model or holds; mixed optionless siblings cannot replace it', () => {
  const data = fresh();
  const grok = data.providers.find((provider) => provider.providerInstanceId === 'grok');
  grok.models.push(entry('claude-fable-5-1'), { id: 'gpt-image', options: null },
    { id: 'grok-tts' }, entry('grok-9'));
  const result = resolve(data, ['--model', 'null'], 'grok');
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({ model: 'grok-4.7',
    effortOption: { id: 'reasoningEffort', value: 'high' } });
  held(resolve(data, ['--model', 'null', '--exclude', 'grok-4.7'], 'grok'), /missing first listed model/);
  grok.models[0].options = null;
  held(resolve(data, ['--model', 'null'], 'grok'), /unsupported effort high.*grok-4.7/);
});


test.each([[{}], ['x'], [false], [0], [''], [[null]], [[{ id: 42 }]]])(
  'malformed non-null sibling options hold specifically (%j)', (options) => {
    const data = fresh();
    const grok = data.providers.find((provider) => provider.providerInstanceId === 'grok');
    const control = resolve(data, ['--model', 'null'], 'grok');
    expect(control.status).toBe(0);
    expect(JSON.parse(control.output)).toMatchObject({ model: 'grok-4.7',
      effortOption: { id: 'reasoningEffort', value: 'high' } });
    grok.models.push({ id: 'grok-sibling', options });
    held(resolve(data, ['--model', 'null'], 'grok'), /malformed capabilities models or options/);
  },
);

for (const preset of ['mixed', 'codex-only']) {
  test(`${preset} Astra/Sol seats select 6.2 when advertised and retain old-catalog resolution`, () => {
    const { roles } = JSON.parse(readFileSync(`${import.meta.dir}/../../profiles/presets/${preset}.json`, 'utf8'));
    // Mixed authorship moved to the exact Opus 5.5 pin; codex-only keeps the Sol author.
    for (const [id, oldModel, newModel, effort] of [
      ['axstack-advisor-codex', 'gpt-6-astra', 'gpt-6.2-astra', 'high'],
      ...(preset === 'codex-only' ? [['axstack-author', 'gpt-6.1-sol', 'gpt-6.2-sol', 'xhigh']] : []),
    ]) {
      const role = roles.find((role) => role.id === id);
      const args = [...(role.model ? ['--model', role.model] : []), '--class', role.modelClass];
      for (const advertised of [false, true]) {
        const data = fresh();
        if (advertised) data.providers[0].models.unshift(
          entry('gpt-6.2-astra'), entry('gpt-6.2-sol', 'reasoningEffort', ['high', 'xhigh']));
        const result = resolve(data, args, role.provider, role.thinkingOptionId);
        expect(result.status).toBe(0);
        expect(JSON.parse(result.output)).toMatchObject({ provider: 'codex', providerInstanceId: 'codex',
          model: advertised ? newModel : oldModel, effortOption: { id: 'reasoningEffort', value: effort } });
      }
    }
  });
}
