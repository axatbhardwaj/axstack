import { expect, test } from 'bun:test';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';

import { configuration, invoke, planArgs, setup } from './dispatch-plan/fixtures.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/dispatch-plan.js`;
const resolver = `${import.meta.dir}/../../skills/axstack/scripts/resolve-models.js`;

for (const preset of ['mixed', 'claude-only']) {
  test(`${preset} preset adviser role plans the exact Fable 5.2 target`, () => {
    const f = setup();
    const bundled = JSON.parse(readFileSync(`${import.meta.dir}/../../profiles/presets/${preset}.json`, 'utf8'));
    f.roles.roles = bundled.roles;
    const claude = f.capabilities.providers.find((p) => p.providerInstanceId === 'claudeAgent');
    claude.models = ['claude-fable-5-2', 'claude-fable-5-3'].map((id) => ({ id,
      options: [{ id: 'effort', options: [{ id: 'high' }] }] }));
    const result = f.run('axstack-advisor-claude', 'task');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.output)).toMatchObject({ runtimeMode: 'full-access',
      target: { providerInstanceId: 'claudeAgent', model: 'claude-fable-5-2',
        options: [{ id: 'effort', value: 'high' }] } });
  });
}

test('catalog siblings cannot change the fixed Codex dispatch binding', () => {
  const f = setup();
  expect(f.capabilities.providers.some((p) => p.providerInstanceId === 'codexAlt')).toBe(true);
  for (const kind of ['launch', 'task']) {
    const result = f.run('axstack-author', kind);
    expect(result.status).toBe(0);
    const plan = JSON.parse(result.output);
    expect(kind === 'launch' ? plan.modelSelection.instanceId : plan.target.providerInstanceId).toBe('codex');
  }
});

test('dispatch plans equal hand-built payloads for every provider and both tool kinds', () => {
  const cases = [
    ['axstack-author', 'codex', 'gpt-6.1-sol', [{ id: 'reasoningEffort', value: 'high' }]],
    ['axstack-reviewer', 'claudeAgent', 'claude-opus-5-5', [{ id: 'effort', value: 'medium' }]],
    ['fixture-grok-reader', 'grok', 'grok-4.7', [{ id: 'reasoningEffort', value: 'high' }]],
  ];
  for (const [role, instance, model, options] of cases) {
    const f = setup();
    // The dormant Grok provider binding stays covered through a non-retired fixture seat.
    f.roles.roles.push({ ...f.roles.roles.find((r) => r.id === 'axstack-research-x'), id: 'fixture-grok-reader' });
    for (const kind of ['task', 'launch']) {
      const result = f.run(role, kind);
      expect(result.status).toBe(0);
      expect(result.error).toBe('');
      const selection = kind === 'launch' ? { instanceId: instance, model, options }
        : { providerInstanceId: instance, model, options };
      expect(JSON.parse(result.output)).toEqual({ inputs: { role, kind, roles: `${f.dir}/roles.json`,
        capabilities: `${f.dir}/capabilities.json` },
        [kind === 'launch' ? 'modelSelection' : 'target']: selection,
        runtimeMode: 'full-access', ...(role === 'axstack-author' && kind === 'task' ? { isolation: 'worktree' } : {}) });
    }
  }
});

test('saved author task payload carries isolation alongside its target', () => {
  const f = setup(), args = planArgs(f); args[args.length - 1] = 'task';
  const out = `${f.dir}/author-plan.json`, result = invoke([...args, '--out', out]);
  expect(result.status).toBe(0);
  expect(JSON.parse(readFileSync(out, 'utf8')).isolation).toBe('worktree');
  expect(JSON.parse(result.output).omittedPayloadFields).toBe(3);
});

test('a recorded exact model pin wins over its class and a newer catalog model', () => {
  const f = setup();
  const result = f.run('axstack-pinned');
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output).modelSelection.model).toBe('gpt-6-sol');
});

test('resolver holds map exit 1 to exit 2 and preserve stderr byte for byte', () => {
  const f = setup();
  f.roles.roles[0].thinkingOptionId = 'unavailable';
  const path = f.save('capabilities', f.capabilities);
  const direct = Bun.spawnSync([process.execPath, resolver, '--provider', 'codex', '--capabilities', path,
    '--class', 'sol', '--effort', 'unavailable'], { stdout: 'pipe', stderr: 'pipe' });
  expect(direct.exitCode).toBe(1);
  const result = f.run();
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
  expect(result.error).toBe(direct.stderr.toString());
});


test('verification consumes native thread and task reads without inferring absent settings', () => {
  const f = setup();
  const readback = {
    thread: { threadId: 'child', providerInstanceId: 'codex', model: 'gpt-6.1-sol', runtimeMode: 'full-access' },
    task: { childThreadId: 'child', providerInstanceId: 'codex', model: 'gpt-6.1-sol',
      options: [{ id: 'reasoningEffort', value: 'high' }] },
  };
  expect(f.run('axstack-author', 'task', readback).status).toBe(0);
  delete readback.task.options;
  const missing = f.run('axstack-author', 'task', readback);
  expect(missing.status).toBe(2);
  expect(missing.output).toContain('options: unknown');
  expect(missing.output).not.toContain('MATCH');
});

test('native readback holds conflicting settings and a different child identity', () => {
  const f = setup();
  for (const task of [
    { childThreadId: 'other', options: [{ id: 'reasoningEffort', value: 'high' }] },
    { childThreadId: 'child', options: [{ id: 'reasoningEffort', value: 'high' }], model: 'wrong' },
  ]) {
    const result = f.run('axstack-author', 'task', { task,
      thread: { threadId: 'child', providerInstanceId: 'codex', model: 'gpt-6.1-sol', runtimeMode: 'full-access' } });
    expect(result.status).toBe(2);
    expect(result.output).toContain(task.model ? 'model: fail' : 'childThreadId: fail');
  }
});

test('remote task readback binds the destination child rather than a missing local child', () => {
  const data = configuration();
  data.task.childThreadId = null;
  data.task.remoteChild = { threadId: 'child', environmentId: 'remote' };
  data.environmentId = 'remote';
  expect(setup().run('axstack-author', 'task', data).status).toBe(0);
});

test('thread-only readback requires a native thread ID', () => {
  const data = configuration();
  data.thread.options = data.task.options;
  delete data.task;
  const f = setup();
  expect(f.run('axstack-author', 'launch', data).status).toBe(0);
  delete data.thread.threadId;
  const result = f.run('axstack-author', 'launch', data);
  expect(result.status).toBe(2);
  expect(result.output).toContain('threadId: unknown');
  expect(result.output).not.toContain('MATCH');
});

for (const [name, mutate, field] of [
  ['conflicting child IDs', (data) => { data.task.childThreadId = 'other'; }, 'childThreadId'],
  ['wrong remote environment', (data) => { data.task.remoteChild.environmentId = 'other'; }, 'remoteChild.environmentId'],
  ['unknown read environment', (data) => { delete data.environmentId; }, 'remoteChild.environmentId'],
]) test(`native readback holds ${name}`, () => {
  const data = configuration(), f = setup();
  data.environmentId = 'remote';
  data.task.remoteChild = { threadId: 'child', environmentId: 'remote' };
  expect(f.run('axstack-author', 'task', data).status).toBe(0);
  mutate(data);
  const result = f.run('axstack-author', 'task', data);
  expect(result.status).toBe(2);
  expect(result.output).toContain(`${field}: ${name.startsWith('unknown') ? 'unknown' : 'fail'}`);
  expect(result.output).not.toContain('MATCH');
});

test('verification matches T3 read-back for either dispatch kind and normalizes option maps', () => {
  const f = setup();
  for (const kind of ['launch', 'task']) {
    for (const options of [[{ id: 'reasoningEffort', value: 'high' }], { reasoningEffort: 'high' }]) {
      const data = configuration(); data.task.options = options;
      const result = f.run('axstack-author', kind, data);
      expect(result.status).toBe(0);
      expect(result.output.split('\n').slice(-2)).toEqual(['MATCH', '']);
      expect(result.output).toContain('provider: unknown');
      expect(result.error).toBe('');
    }
  }
});

test('verification records the omitted provider label without changing the instance binding', () => {
  const f = setup(), args = planArgs(f), out = `${f.dir}/verification.json`;
  const result = invoke([...args, '--verify', f.save('configuration', configuration()), '--out', out]);
  expect(result.status).toBe(0);
  const full = JSON.parse(readFileSync(out, 'utf8'));
  expect(full.providerEvidence).toContain('provider: unknown');
  expect(full.providerEvidence).toContain('codex');
  expect(full.providerEvidence).toContain('instanceId');
  expect(full.mismatches).toEqual([]);
  const data = configuration(); data.thread.provider = 'codex';
  const labeled = f.run('axstack-author', 'launch', data);
  expect(labeled.status).toBe(0);
  expect(labeled.output.split('\n').slice(-2)).toEqual(['MATCH', '']);
  expect(labeled.output).not.toContain('provider: unknown');
});

for (const [index, [field, change]] of [
  ['instance', (data) => { data.thread.providerInstanceId = 'codexAlt'; }],
  ['provider', (data) => { data.thread.provider = 'grok'; }],
  ['model', (data) => { data.thread.model = 'gpt-6-sol'; }],
  ['options', (data) => { data.task.options[0].value = 'low'; }],
  ['options', (data) => { data.task.options = [{ id: 'effort', value: 'high' }]; }],
  ['options', (data) => { data.task.options = []; }],
  ['options', (data) => { data.task.options.push({ id: 'reasoningEffort', value: 'high' }); }],
  ['runtimeMode', (data) => { data.thread.runtimeMode = 'approval-required'; }],
].entries()) {
  test(`verification holds and names a mismatched ${field} (case ${index + 1})`, () => {
    const data = configuration(); change(data);
    const result = setup().run('axstack-author', 'launch', data);
    expect(result.status).toBe(2);
    expect(result.output).toContain(field);
    expect(result.output).toContain('fail');
    expect(result.output).not.toContain('MATCH');
  });
}

for (const field of ['instanceId', 'model', 'options', 'runtimeMode']) {
  test(`verification holds unknown when ${field} read-back is missing`, () => {
    const data = configuration();
    if (field === 'options') delete data.task.options;
    else delete data.thread[field === 'instanceId' ? 'providerInstanceId' : field];
    const result = setup().run('axstack-author', 'task', data);
    expect(result.status).toBe(2);
    expect(result.output).toContain(field);
    expect(result.output).toContain('unknown');
  });
}

test('verification prints every mismatch with expected and observed evidence', () => {
  const result = setup().run('axstack-author', 'launch', {
    thread: { providerInstanceId: 'wrong', model: 'wrong', options: [], runtimeMode: 'auto' },
  });
  expect(result.status).toBe(2);
  for (const field of ['instanceId', 'model', 'options', 'runtimeMode']) expect(result.output).toContain(field);
  expect(result.output).toContain('gpt-6.1-sol');
  expect(result.output).toContain('wrong');
});

test('--help lists every flag, exit meaning and read-only side effect contract', () => {
  const result = invoke(['--help']);
  expect(result.status).toBe(0);
  for (const flag of ['--role', '--roles', '--capabilities', '--kind', '--verify', '--help']) {
    expect(result.output).toContain(flag);
  }
  expect(result.output).toMatch(/0.*ok.*1.*error.*2.*hold/i);
  expect(result.output).toMatch(/read.only/i);
  for (const field of ['t3_thread_read.thread', 'task_status', 'childThreadId', 'providerInstanceId', 'options']) {
    expect(result.output).toContain(field);
  }
  expect(result.output).not.toContain('t3_thread_configuration');
  expect(result.output).toMatch(/unreturned fields are unknown/i);
});

for (const [index, [field, change]] of [
  ['role', (f) => { f.roles.roles = []; }],
  ['role', (f) => { f.roles.roles.push(f.roles.roles[0]); }],
  ['mode', (f) => { f.roles.roles[0].modeId = 'unavailable'; }],
  ['mode', (f) => { delete f.roles.roles[0].modeId; }],
  ['mode', (f) => { f.roles.roles[0].modeId = 'bypassPermissions'; }],
  ['effort', (f) => { delete f.roles.roles[0].thinkingOptionId; }],
  ['model', (f) => { delete f.roles.roles[0].modelClass; }],
].entries()) {
  test(`unavailable ${field} holds without emitting a dispatch (case ${index + 1})`, () => {
    const f = setup(); change(f);
    const result = f.run();
    expect(result.status).toBe(2);
    expect(result.output).toBe('');
    expect(result.error).toContain(field);
  });
}

test('the canonical instance must have the expected provider and model/effort', () => {
  for (const change of [
    (p) => { p.driverKind = 'grok'; },
    (p) => { p.models = []; },
    (p) => { p.models[0].options[0].options = [{ id: 'low' }]; },
  ]) {
    const f = setup();
    const canonical = f.capabilities.providers.find((p) => p.providerInstanceId === 'codex');
    change(canonical);
    const result = f.run();
    expect(result.status).toBe(2);
    expect(result.output).toBe('');
    expect(result.error).toMatch(/provider|model|effort/);
  }
});

test('malformed canonical models preserve the resolver hold', () => {
  for (const models of [{}, 'models', false, null]) {
    const f = setup();
    f.capabilities.providers.find((p) => p.providerInstanceId === 'codex').models = models;
    for (const kind of ['launch', 'task']) {
      const result = f.run('axstack-author', kind);
      expect(result.status).toBe(2);
      expect(result.output).toBe('');
      expect(result.error).toContain('model capabilities resolution hold:');
      expect(result.error).toContain('models');
      expect(result.error).not.toContain('TypeError');
    }
  }
});

test('CLI usage and unreadable JSON are errors rather than holds', () => {
  for (const args of [[], ['--unknown', 'value'], ['--role'], ['--role', 'a', '--role', 'b']]) {
    const result = invoke(args);
    expect(result.status).toBe(1);
    expect(result.output).toBe('');
    expect(result.error).toMatch(/argument|expected/);
  }
  const f = setup();
  const args = ['--role', 'axstack-author', '--roles', `${f.dir}/missing.json`,
    '--capabilities', f.save('capabilities', f.capabilities), '--kind', 'launch'];
  expect(invoke(args).status).toBe(1);
  args[3] = f.save('roles', f.roles); args[7] = 'other';
  expect(invoke(args).status).toBe(1);
});

test('malformed capabilities holds with the resolver diagnostic preserved', () => {
  const f = setup(); f.capabilities.providers = null;
  const result = f.run();
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
  expect(result.error).toBe('model capabilities resolution hold: malformed capabilities providers\n');
});

test('a missing canonical instance holds even when its sibling is advertised', () => {
  const f = setup();
  f.capabilities.providers = f.capabilities.providers.filter((p) => p.providerInstanceId !== 'codex');
  for (const kind of ['launch', 'task']) {
    const result = f.run('axstack-author', kind);
    expect(result.status).toBe(2);
    expect(result.output).toBe('');
    expect(result.error).toContain('provider instance codex');
  }
});

for (const instanceId of ['claudeAgent', 'codexx', 'codexAlt']) {
  test(`verification rejects non-canonical instance ${instanceId}`, () => {
    const f = setup();
    const data = configuration(); data.thread.providerInstanceId = instanceId;
    const result = f.run('axstack-author', 'task', data);
    expect(result.status).toBe(2);
    expect(result.output).toContain('instanceId: fail');
    expect(result.output).toContain(instanceId);
    expect(result.output).not.toContain('MATCH');
  });
}

test('--help also succeeds when combined with other flags', () => {
  const expected = invoke(['--help']);
  for (const args of [['--help', '--role', 'axstack-author'], ['--role', 'axstack-author', '--help']]) {
    expect(invoke(args)).toEqual(expected);
  }
});

test('the test runner removes each fixture directory after its test', () => {
  const f = setup();
  const nestedRoot = `${f.dir}/nested-tests`;
  mkdirSync(nestedRoot);
  const result = Bun.spawnSync([process.execPath, 'test', import.meta.path, '-t', 'a recorded exact model pin'], {
    env: { ...process.env, TMPDIR: nestedRoot }, stdout: 'pipe', stderr: 'pipe',
  });
  expect(result.exitCode).toBe(0);
  expect(readdirSync(nestedRoot)).toEqual([]);
});


test('CLI author example includes every required input and the delegated task kind', () => {
  expect(invoke(['--help']).output).toMatch(/Example: bun .* --role axstack-author --roles .* --capabilities .* --kind task/);
});

test('usage/input errors tell the caller how to recover', () => {
  for (const args of [[], ['--kind', 'other'], planArgs(setup()).map((value) => value.endsWith('/roles.json') ? '/missing.json' : value)]) {
    const result = invoke(args);
    expect(result.status).toBe(1);
    expect(result.error).toMatch(/pass|use --help/);
  }
});

test('plan and verification name every supplied input path', () => {
  const f = setup(), args = planArgs(f);
  expect(JSON.parse(invoke(args).output).inputs).toEqual({ role: 'axstack-author', roles: args[3], capabilities: args[5], kind: 'launch' });
  const path = f.save('configuration', configuration());
  expect(invoke([...args, '--verify', path]).output).toContain(path);
});

test('large verification uses a caller-given artifact and explicit omitted counts', () => {
  const f = setup(), args = planArgs(f), data = configuration();
  data.thread.model = 'wrong'.repeat(2000);
  const verify = f.save('configuration', data), out = `${f.dir}/full.json`;
  const missingOut = invoke([...args, '--verify', verify]);
  expect(missingOut.status).toBe(2);
  expect(missingOut.output).toContain(data.thread.model);
  expect(missingOut.error).toContain('pass --out <path>.json for a saved JSON copy');
  const result = invoke([...args, '--verify', verify, '--out', out]);
  expect(result.status).toBe(2);
  const summary = JSON.parse(result.output), full = JSON.parse(readFileSync(out, 'utf8'));
  expect(summary.reportPath).toBe(out);
  expect(summary.omittedMismatches).toBe(1);
  expect(summary.omittedPayloadFields).toBe(2);
  expect(full.mismatches[0]).toContain(data.thread.model);
  expect(result.output.length).toBeLessThan(2000);
});

test('plans exceeding 4096 bytes require --out and keep stdout empty on error', () => {
  const f = setup();
  // The role alone is 4400 UTF-8 bytes, so crossing the byte limit never relies on temp paths.
  const role = 'é'.repeat(2200);
  f.roles.roles[0].id = role;
  const args = planArgs(f); args[1] = role;
  const out = `${f.dir}/plan.json`;
  const saved = invoke([...args, '--out', out]);
  expect(saved.status).toBe(0);
  const full = JSON.parse(readFileSync(out, 'utf8'));
  const inline = `${JSON.stringify(full)}\n`;
  expect(inline.length).toBeLessThan(4096);
  expect(new TextEncoder().encode(inline).length).toBeGreaterThan(4096);
  expect(full.modelSelection).toEqual({ instanceId: 'codex', model: 'gpt-6.1-sol',
    options: [{ id: 'reasoningEffort', value: 'high' }] });
  expect(JSON.parse(saved.output).reportPath).toBe(out);
  expect(JSON.parse(saved.output).omittedPayloadFields).toBe(2);
  expect(JSON.parse(saved.output)).not.toHaveProperty('modelSelection');
  const result = invoke(args);
  expect(result.status).toBe(1);
  expect(result.output).toBe('');
  expect(result.error).toContain('pass --out');
});

test('unwritable --out preserves all verification mismatches and exit 2', () => {
  const f = setup(), args = planArgs(f), data = configuration();
  data.thread.providerInstanceId = 'wrong';
  data.thread.model = 'wrong'.repeat(2000);
  data.task.options = [];
  data.thread.runtimeMode = 'auto';
  const verify = f.save('configuration', data);
  // A directory cannot be written as a file, even by a root test process.
  const inline = invoke([...args, '--verify', verify]);
  const result = invoke([...args, '--verify', verify, '--out', f.dir]);
  expect(result.status).toBe(2);
  expect(result.output).toBe(inline.output);
  for (const field of ['instanceId', 'model', 'options', 'runtimeMode']) expect(result.output).toContain(field);
  expect(result.output).toContain(data.thread.model);
  expect(result.output).not.toContain('MATCH');
  expect(result.error).toContain(f.dir);
  expect(result.error).toContain('pass --out <writable report.json path>');
  const matched = invoke([...args, '--verify', f.save('configuration', configuration()), '--out', f.dir]);
  expect(matched.status).toBe(1);
  expect(matched.output).toBe('');
});

test('main accepts argv and captures plan, verification and errors through io in process', async () => {
  const module = await import(script);
  expect(module.main).toBeFunction();
  const f = setup(), args = planArgs(f);
  let output = '', error = '';
  const io = { stdout: (text) => { output += text; }, stderr: (text) => { error += text; } };
  expect(module.main(args, io)).toBe(0);
  expect(JSON.parse(output).modelSelection.instanceId).toBe('codex');
  output = '';
  expect(module.main([...args, '--verify', f.save('configuration', configuration())], io)).toBe(0);
  expect(output.split('\n').slice(-2)).toEqual(['MATCH', '']);
  expect(module.main([], io)).toBe(1);
  expect(error).toContain('pass');
});


test.each(['task', 'launch'])('Grok role identity holds propagate through %s plans', (kind) => {
  const f = setup();
  const role = f.roles.roles.find((role) => role.id === 'axstack-research-x');
  const ids = ['fixture-grok-reader', 'fixture-grok-candidate'];
  f.roles.roles.push(...ids.map((id) => ({ ...role, id })));
  const grok = f.capabilities.providers.find((provider) => provider.providerInstanceId === 'grok');
  // Retired seat IDs hold on a fresh plan; legacy-local-dispatch covers their original-run resume.
  for (const id of ['axstack-research-x', 'axstack-arena-candidate-grok']) {
    if (!f.roles.roles.some((r) => r.id === id)) f.roles.roles.push({ ...role, id });
    const fresh = f.run(id, kind);
    expect(fresh.status, id).toBe(2);
    expect(fresh.error).toContain(`retired role ${id}`);
  }
  for (const id of ids) {
    const control = f.run(id, kind);
    expect(control.status).toBe(0);
    const plan = JSON.parse(control.output);
    expect(plan.target ?? plan.modelSelection).toMatchObject({ model: 'grok-4.7',
      options: [{ id: 'reasoningEffort', value: 'high' }] });
  }
  grok.models.unshift({ ...structuredClone(grok.models[0]), id: 'claude-fable-5-1' });
  for (const id of ids) {
    const result = f.run(id, kind);
    expect(result.status).toBe(2);
    expect(result.output).toBe('');
    expect(result.error).toContain('first listed model claude-fable-5-1 is not grok-family');
  }
});
