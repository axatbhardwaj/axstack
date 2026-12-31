import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const labs = ['claude', 'openai', 'google'];
const drivers = ['claudeAgent', 'codex', 'antigravity'];
const now = '2026-03-01T10:00:00Z';
const resetsAt = '2026-03-04T22:00:00Z';
const until = '2026-03-01T12:00:00Z';
const effort = (choice) => Object.values(choice.target.options)[0];

function fixture(t, command) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-lab-options-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  function write(name, value) {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  }
  const settings = write('settings', {
    providerInstances: Object.fromEntries(drivers.map((driver) =>
      [driver, { driver, enabled: true }])),
  });
  const snapshots = ([claude = 20, openai = 20, google = 20]) => [{
    kind: 'cliproxy', checkedAt: now,
    accounts: [[drivers[0], claude], [drivers[1], openai]]
      .map(([driver, usedPercent]) => ({
        id: driver, driver, usageLimits: { checkedAt: now, windows: [
          { kind: 'weekly', id: 'weekly', resetsAt, usedPercent,
            windowDurationMins: 10080 },
          { kind: 'session', id: 'session', resetsAt: until,
            usedPercent: 0, windowDurationMins: 300 },
        ] },
      })),
  }, ...(google === null ? [] : [{
    kind: 'antigravity', checkedAt: now,
    groups: [{ name: 'Gemini Models', buckets: [
      { id: 'gemini-weekly', window: 'weekly', reset_time: resetsAt,
        remaining_fraction: (100 - google) / 100 },
      { id: 'gemini-5h', window: '5h', reset_time: until,
        remaining_fraction: 1 },
    ] }],
  }])];
  const script = fileURLToPath(new URL(
    `../runtime/allocation/${command}.mjs`, import.meta.url,
  ));
  return (role, args, expected, { used = [], holds = {} } = {}) => {
    const usage = write('usage', snapshots(used));
    const cache = write('cache', { version: 1, accounts: {}, holds });
    const flags = [...(command === 'quota' ? ['pick'] : []),
      '--role', `axstack-${role}`, ...args];
    const response = spawnSync(process.execPath, [
      script, ...flags, '--settings', settings, '--usage-file', usage,
      '--cache-file', cache, '--now', now, '--json',
    ], { cwd: dir, env: { HOME: dir }, encoding: 'utf8' });
    const { error, status, stdout, stderr } = response;
    assert.ifError(error);
    const result = status !== 1 && stdout ? JSON.parse(stdout) : {};
    const detail = `${flags.join(' ')}: exit ${status}; ` +
      (stderr || JSON.stringify({
        action: result.action, lab: result.lab, reason: result.reason,
        excluded: result.excluded,
      }));
    const code = typeof expected === 'string' ? 0 : expected.code;
    assert.equal(status, code, detail);
    if (code === 0) {
      assert.equal(result.action, 'pick', detail);
      assert.equal(result.lab, expected, detail);
    } else {
      const pickKeys = ['lab', 'target', 'modelSelection',
        'delegateArgs'];
      for (const key of pickKeys) {
        assert.equal(result[key], undefined, detail);
      }
      if (code === 1) assert.equal(stdout, '', detail);
      else assert.equal(result.action, 'held', detail);
      assert.match(stderr || result.reason, expected.reason, detail);
    }
    return result;
  };
}

const invalid = (reason) => ({ code: 1, reason });
const held = (reason) => ({ code: 2, reason });
const writer = ['--author-lab', 'gpt-6.2-sol'];
const panelError = labs.map(() => invalid(/Council panel/));
const roleCases = [
  ['owner', [], labs],
  ['driver', [], labs],
  ['author', [], labs],
  ['reviewer', writer, ['claude', invalid(/writ/), 'google']],
  ['verifier', [], ['claude', invalid(/claude/), invalid(/claude/)]],
  ['sweeper', [], [held(/would pick google/), held(/would pick google/),
    'google']],
  ['scout', ['--tokens', '100'], panelError],
  ['council', [], panelError],
];
const noExclude = ['owner', 'driver', 'author', 'verifier', 'sweeper'];

for (const command of ['dispatch', 'quota']) {
  for (const [role, flags, expected] of roleCases) {
    for (const [index, lab] of labs.entries()) {
      test(`${command} ${role} --lab ${lab}`, (t) => {
        const run = fixture(t, command);
        run(role, [...flags, '--lab', lab], expected[index]);
      });
    }
  }

  for (const role of noExclude) {
    for (const pin of [[], ['--lab', 'claude']]) {
      const args = ['--exclude', 'google', ...pin];
      test(`${command} ${role} ${args.join(' ')}`, (t) => {
        fixture(t, command)(role, args,
          invalid(/--exclude.*--lab/));
      });
    }
  }
  for (const role of ['scout', 'council']) {
    test(`${command} ${role} still rejects --exclude`, (t) => {
      fixture(t, command)(role, ['--exclude', 'google'],
        invalid(/--exclude.*Council panel/));
    });
  }
}

for (const security of [[], ['--security']]) {
  const mode = security.length ? 'security' : 'routine';
  test(`quota owner honors the named eligible lab in ${mode}`, (t) => {
    const run = fixture(t, 'quota');
    const current = ['--current', 'gpt-6.3-astra', ...security];
    const pin = [...current, '--lab', 'claude'];
    const incumbent = run('owner', current, 'openai');
    assert.match(incumbent.reason, /incumbent/);
    assert.equal(effort(run('owner', pin, 'claude')),
      security.length ? 'high' : 'medium');
    run('owner', pin, held(/below 0\.60x/), { used: [75] });
    run('owner', pin, held(/pool exhausted/), { used: [100] });
    const manual = { holds: { claude: until } };
    run('owner', pin, held(/manual hold/), manual);
  });
}

for (const command of ['dispatch', 'quota']) {
  test(`${command} reviewer enforces lab independence`, (t) => {
    const run = fixture(t, command);
    const pin = [...writer, '--lab', 'claude'];
    run('reviewer', writer, 'google');
    run('reviewer', pin, 'claude');
    run('reviewer', [...pin, '--exclude', 'claude-opus-5-6'],
      invalid(/--exclude/));
    run('reviewer', pin, held(/pool exhausted/), { used: [100] });
    const manual = { holds: { claude: until } };
    run('reviewer', pin, held(/manual hold/), manual);
  });

  for (const mode of [null, 'browser', 'device', 'video']) {
    const label = `${command} verifier keeps ${mode ?? 'default'} lab`;
    test(label, (t) => {
      const run = fixture(t, command);
      const lab = mode === 'video' ? 'openai' : 'claude';
      const flags = mode ? ['--mode', mode] : [];
      const ordinary = run('verifier', flags, lab);
      for (const named of labs) {
        const pin = [...flags, '--lab', named];
        if (lab === named) {
          const picked = run('verifier', pin, lab);
          assert.deepEqual(picked.target, ordinary.target);
          run('verifier', pin, held(/pool exhausted/),
            { used: mode === 'video' ? [20, 100] : [100] });
        } else {
          run('verifier', pin, invalid(new RegExp(lab)));
        }
      }
    });
  }

  test(`${command} sweeper collection and maintenance labs`, (t) => {
    const run = fixture(t, command);
    const withLab = (lab) => ['--lab', lab];
    for (const [used, lab] of [
      [[20, 20, 20], 'google'],
      [[20, 20, 100], 'claude'],
      [[100, 20, 100], 'openai'],
      [[65, 66, null], 'google'],
      [[65, 66, 67], 'claude'],
    ]) {
      const input = { used };
      const ordinary = run('sweeper', [], lab, input);
      assert.deepEqual(run('sweeper', withLab(lab), lab, input).target,
        ordinary.target);
      const other = lab === 'google' ? 'claude' : 'google';
      run('sweeper', withLab(other), held(/would pick/), input);
    }
    const blocked = { used: [100, 100, 100] };
    run('sweeper', [], held(/no eligible target/), blocked);
    run('sweeper', withLab('google'), held(/pool exhausted/), blocked);

    const flags = ['--purpose', 'maintenance', '--tokens', '80000'];
    const ordinary = run('sweeper', flags, 'claude');
    const pin = [...flags, ...withLab('claude')];
    assert.deepEqual(run('sweeper', pin, 'claude').target,
      ordinary.target);
    for (const lab of ['openai', 'google']) {
      run('sweeper', [...flags, ...withLab(lab)], invalid(/claude/));
    }
    run('sweeper', pin, held(/pool exhausted/), blocked);
    const overLimit = ['--purpose', 'maintenance', '--tokens', '80001'];
    run('sweeper', [...overLimit, ...withLab('claude')],
      held(/above 80k/));
  });
}
