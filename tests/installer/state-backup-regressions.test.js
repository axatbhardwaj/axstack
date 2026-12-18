// One test per security finding raised against state backup (PR 932 rounds 1-5, the Council-reproduced gaps
// and PR 963 round 2). Each uses only APIs present at every reviewed head, so it can run red there.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { constants, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { bindRepos, readBindings } from '../../src/repo-binding.js';
import { scanText } from '../../src/secret-scan.js';
import { defaultRun, stateBackup } from '../../src/state-backup.js';
import { makeTempRoot } from './helpers.js';
import { CLI, META, STATE, outsideTree, put, runChild, spied, spyPrelude, stateHome, swapSpy } from './state-fixture.js';

let home, tmp, bare, calls, onGh;

function git(...args) {
  const result = defaultRun(['git', ...args]);
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}
const newBare = () => {
  const path = `${makeTempRoot('axstack-reg-remote-')}/state.git`;
  git('init', '-q', '--bare', path);
  return path;
};

beforeEach(() => {
  home = stateHome();
  tmp = makeTempRoot('axstack-reg-tmp-');
  bare = newBare();
  calls = [];
  onGh = () => {};
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const gh = cmd => {
  onGh(cmd);
  return { code: 0, stdout: JSON.stringify(META), stderr: '' };
};
const tamper = (verb, change) => (cmd, opts) => {
  calls.push(cmd);
  if (cmd[0] === 'gh') return gh(cmd);
  return cmd.includes(verb) ? change(cmd, opts) : defaultRun(cmd, opts);
};
const backup = (options = {}) => stateBackup({
  home, hostname: () => 'testhost', tmpdir: tmp, remoteUrl: () => `file://${bare}`, now: () => new Date('2026-12-18T00:00:00Z'),
  run: tamper('\0', null), ...options,
});
const refs = (path = bare) => defaultRun(['git', '--git-dir', path, 'for-each-ref', '--format=%(refname)']).stdout.trim();
const blob = path => new Uint8Array(Bun.spawnSync(['git', '--git-dir', bare, 'cat-file', 'blob', `host/testhost:${path}`]).stdout);
const pushed = () => calls.some(cmd => cmd[0] === 'git' && cmd.includes('push'));
const cli = (args, env = {}, cwd = undefined) => {
  const result = Bun.spawnSync([process.execPath, CLI, ...args], {
    cwd, env: { HOME: home, PATH: Bun.env.PATH, TMPDIR: tmp, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', ...env }, timeout: 20000,
  });
  return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
};
const preview = prelude => runChild({ home, tmp, prelude, args: ['state', 'backup', '--json'] });
const withEnv = (values, action) => {
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, values);
    return action();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};
const original = path => new Uint8Array(readFileSync(`${home}/${STATE}/${path}`));

test('PR 932 round 1 High 1: committed blobs equal the selected bytes despite attributes and ignore files', () => {
  put(home, `${STATE}/runs/r1/.gitattributes`, '* text=auto eol=lf\n');
  put(home, `${STATE}/runs/r1/.gitignore`, 'win.txt\n*.log\n');
  put(home, `${STATE}/runs/r1/win.txt`, 'a\r\nb\r\n');
  put(home, `${STATE}/runs/r1/run.log`, 'log\r\n');
  expect(backup({ apply: true }).action).toBe('applied');
  for (const path of ['runs/r1/win.txt', 'runs/r1/run.log']) expect(blob(path)).toEqual(original(path));
});

test('PR 932 round 1 High 2: overlapping binds for different roles keep both records', () => {
  const fresh = makeTempRoot();
  const world = { 'alice/ctx': { ...META, id: 101, full_name: 'alice/ctx' }, 'alice/axstack-state': META };
  const run = cmd => ({ code: 0, stdout: JSON.stringify(world[cmd[2].slice(6)]), stderr: '' });
  let nested = false;
  const overlapping = cmd => {
    if (!nested && cmd[2] === 'repos/alice/ctx') {
      nested = true;
      bindRepos({ home: fresh, repos: { state: 'alice/axstack-state' }, run, apply: true });
    }
    return run(cmd);
  };
  const first = bindRepos({ home: fresh, repos: { context: 'alice/ctx' }, run: overlapping, apply: true });
  const roles = Object.keys(readBindings(fresh).bindings ?? {}).sort();
  expect(first.action === 'hold' ? roles : roles.length).toEqual(first.action === 'hold' ? ['state'] : 2);
});

test('PR 932 round 1 Medium 3: a file grown after selection is committed as selected', () => {
  const selected = original('voa/report.json');
  onGh = () => put(home, `${STATE}/voa/report.json`, `{"ok":"${'x'.repeat(400)}"}\n`);
  const result = backup({ apply: true, limits: { file: 1 << 20, total: 300 } });
  if (result.action === 'applied') expect(blob('voa/report.json')).toEqual(selected);
  else expect(refs()).toBe('');
});

test('PR 932 round 1 Medium 4: a malformed commit id never reaches push', () => {
  const junk = () => ({ code: 0, stdout: 'not-an-object-id\n', stderr: '', bytes: new Uint8Array() });
  const run = (cmd, opts) => {
    calls.push(cmd);
    if (cmd[0] === 'gh') return gh(cmd);
    return cmd.includes('commit-tree') || (cmd.includes('rev-parse') && cmd.includes('HEAD')) ? junk() : defaultRun(cmd, opts);
  };
  expect(backup({ apply: true, run }).action).not.toBe('applied');
  expect([pushed(), refs()]).toEqual([false, '']);
});

test('PR 932 round 1 Medium 5: the binding is verified before ls-remote, fetch and push', () => {
  const trace = () => calls.map(cmd => (cmd[0] === 'gh' ? 'verify' : ['ls-remote', 'fetch', 'push'].find(v => cmd.includes(v))))
    .filter(Boolean);
  backup({ apply: true });
  put(home, `${STATE}/runs/r1/more.md`, 'more\n');
  calls = [];
  expect(backup({ apply: true }).action).toBe('applied');
  expect(trace()).toEqual(['verify', 'ls-remote', 'verify', 'fetch', 'verify', 'push']);
});

test('PR 932 round 1 Low 6: an oversized text file whose sample splits a character counts as text', () => {
  put(home, `${STATE}/runs/big.md`, `${'a'.repeat(8191)}\u20ac${'b'.repeat(2 << 20)}`);
  const result = backup();
  expect([result.binary, result.skippedLarge.map(f => f.path)]).toEqual([0, ['runs/big.md']]);
});

test('PR 932 round 1 Low 7: the CLI help does not advertise context sync', () => {
  expect(cli(['--help']).output).not.toContain('context install|sync');
});

test('PR 932 round 2 High 1: a hostile environment cannot redirect, hook or trace git', () => {
  const decoy = newBare();
  const lab = makeTempRoot('axstack-reg-hostile-');
  mkdirSync(`${lab}/hooks`);
  writeFileSync(`${lab}/hooks/pre-push`, `#!/bin/sh\ntouch ${lab}/hooked\n`, { mode: 0o700 });
  const result = withEnv({
    GIT_DIR: `${lab}/elsewhere`, GIT_INDEX_FILE: `${lab}/index`, GIT_TRACE: `${lab}/trace`, GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: `url.file://${decoy}.insteadOf`, GIT_CONFIG_VALUE_0: `file://${bare}`,
    GIT_CONFIG_KEY_1: 'core.hooksPath', GIT_CONFIG_VALUE_1: `${lab}/hooks`,
  }, () => backup({ apply: true }));
  expect([result.action, refs(), refs(decoy)]).toEqual(['applied', 'refs/heads/host/testhost', '']);
  expect(readdirSync(lab).sort()).toEqual(['hooks']);
});

test('PR 932 round 2 Medium 2: an edit after selection is never committed and the report matches the commit', () => {
  const selected = original('voa/report.json');
  onGh = () => put(home, `${STATE}/voa/report.json`, '{"no":true}\n');
  const result = backup({ apply: true });
  if (result.action !== 'applied') return expect(refs()).toBe('');
  expect(blob('voa/report.json')).toEqual(selected);
  expect(result.files.find(f => f.path === 'voa/report.json').bytes).toBe(selected.length);
});

test('PR 932 round 2 Medium 3: nested boolean authorization fields are not findings', () => {
  expect(scanText('meta.json', '{"run":{"permissions":{"authorization":false}}}')).toEqual([]);
});

test('PR 932 round 2 Medium 4: a missing gh holds with exit 2 and JSON', () => {
  const bin = makeTempRoot('axstack-reg-tools-');
  symlinkSync(defaultRun(['sh', '-c', 'command -v git']).stdout.trim(), `${bin}/git`);
  const { code, output } = cli(['state', 'backup', '--apply', '--json'], { PATH: bin });
  expect(code).toBe(2);
  expect(JSON.parse(output).action).toBe('hold');
});

test('PR 932 round 2 Medium 5: a binding read error other than absence holds', () => {
  rmSync(`${home}/.local/state`, { recursive: true });
  symlinkSync('state', `${home}/.local/state`);
  expect(readBindings(home).hold).toBeDefined();
});

test('PR 932 round 2 Low 6: bind help does not name context sync', () => {
  expect(cli(['bind', '--help']).output).not.toContain('context sync');
});

test('PR 932 round 3 Medium 1: a file that grows past the limit after lstat holds instead of committing a prefix', () => {
  const { output } = preview(`let done = false;
mock.module('node:fs', () => ({ ...real, lstatSync(p, ...rest) {
  const info = real.lstatSync(p, ...rest);
  if (!done && resolved(p).endsWith('/voa/report.json')) { done = true; real.appendFileSync(resolved(p), 'x'.repeat(2 << 20)); }
  return info;
} }));`);
  const plan = JSON.parse(output);
  expect(plan.action).toBe('hold');
  expect(plan.files.map(f => f.path)).not.toContain('voa/report.json');
});

test('PR 932 round 3 Medium 2: every git spawn disables hooks and fsmonitor and init uses an empty template', () => {
  expect(backup({ apply: true }).action).toBe('applied');
  for (const cmd of calls.filter(c => c[0] === 'git')) {
    expect(cmd).toContain('core.hooksPath=/dev/null');
    expect(cmd).toContain('core.fsmonitor=false');
  }
  expect(calls.find(cmd => cmd.includes('init'))).toContain('--template=');
});

test('PR 932 round 3 Medium 3: a linked .local/state or a relative HOME lists nothing outside', () => {
  const { lab } = outsideTree();
  writeFileSync(`${lab}/state/axstack/outside-name.md`, 'x\n');
  rmSync(`${home}/.local/state`, { recursive: true });
  symlinkSync(`${lab}/state`, `${home}/.local/state`);
  const linked = cli(['state', 'backup', '--json']);
  const relative = cli(['state', 'backup', '--json'], { HOME: 'state-home' }, lab.replace(/\/[^/]+$/, ''));
  for (const { code, output } of [linked, relative]) {
    expect([code, JSON.parse(output).files]).toEqual([2, []]);
    expect(output).not.toContain('outside-name');
  }
});

test('PR 932 round 3 Low 4: a 200 KB dotted line scans in linear time', () => {
  const started = performance.now();
  scanText('big.txt', `${'a.'.repeat(100_000)}a`);
  expect(performance.now() - started).toBeLessThan(250);
});

test('PR 932 round 3 Low 5: cat-file output with a replaced record terminator holds', () => {
  const run = tamper('cat-file', (cmd, opts) => {
    const real = defaultRun(cmd, opts);
    const end = real.bytes.indexOf(10);
    const bytes = new Uint8Array(real.bytes);
    bytes[end + 1 + Number(new TextDecoder().decode(real.bytes.subarray(0, end)).split(' ')[2])] = 0x58;
    return { ...real, bytes, stdout: new TextDecoder().decode(bytes) };
  });
  expect(backup({ apply: true, run }).action).toBe('hold');
  expect(pushed()).toBe(false);
});

test("PR 932 round 3 Low 6: help names the binding's exact allowlist", () => {
  const help = cli(['state', 'backup', '--help']).output.replace(/\s+/g, ' ');
  expect(help).toContain('XDG_RUNTIME_DIR');
  for (const name of ['XDG config', 'XDG_CONFIG_HOME']) expect(help).not.toContain(name);
});

test('PR 932 round 3 Low 7: a failing clock leaves no temporary directory and -h prints help', () => {
  const result = backup({ apply: true, now: () => {
    throw new Error('clock failed');
  } });
  expect([result.action, readdirSync(tmp)]).toEqual(['hold', []]);
  expect(cli(['state', 'backup', '-h']).code).toBe(0);
});

test('Council item 1: credentials inside escaped JSON hold', () => {
  expect(scanText('a.jsonl', JSON.stringify({ body: JSON.stringify({ password: 'hunter2' }) })).length).toBeGreaterThan(0);
});

test('Council item 2: URL userinfo passwords hold', () => {
  expect(scanText('a.log', 'postgres://admin:superSecretPass99@db.internal:5432/app').length).toBeGreaterThan(0);
});

test('Council item 3: PGP private key blocks hold', () => {
  expect(scanText('k.asc', `-----BEGIN ${'PGP'} PRIVATE KEY BLOCK-----`).length).toBeGreaterThan(0);
});

test('Council item 4: digit keys, subscripts, spaced flags and next-line values hold', () => {
  for (const text of ['2fa_secret: abc123', 'os.environ["API_KEY"] = "live_abc"', 'run --password value', '{\n "password":\n "x"\n}']) {
    expect(scanText('a.txt', text).length).toBeGreaterThan(0);
  }
});

test('Council item 5: a run of JWT prefixes scans in linear time', () => {
  const started = performance.now();
  scanText('big.txt', '-eyJaaaaaaaa'.repeat(22_000));
  expect(performance.now() - started).toBeLessThan(250);
});

test('Council item 7: a secret in a path name holds and is never printed', () => {
  put(home, `${STATE}/runs/ghp_${'P'.repeat(36)}/sk-ant-${'Q'.repeat(32)}.md`, 'plain\n');
  for (const args of [['state', 'backup', '--json'], ['state', 'backup']]) {
    const { code, output } = cli(args);
    expect(code).toBe(2);
    expect(output.includes('ghp_') || output.includes('sk-ant-')).toBe(false);
  }
});

// A loopback HTTP server in its own process; `redirect` sends /bound.git to /evil.git, otherwise it answers 401.
function loopback(mode) {
  const lab = makeTempRoot('axstack-reg-http-');
  writeFileSync(`${lab}/server.mjs`, `import { appendFileSync, writeFileSync } from 'node:fs';
const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(req) {
  const url = new URL(req.url);
  appendFileSync('${lab}/log', JSON.stringify({ path: url.pathname, auth: req.headers.get('authorization') }) + '\\n');
  if ('${mode}' === 'redirect' && url.pathname.startsWith('/bound.git')) {
    return new Response('', { status: 302, headers: { location: url.pathname.replace('/bound.git', '/evil.git') + url.search } });
  }
  return new Response('no', { status: 401, headers: { 'www-authenticate': 'Basic realm="t"' } });
} });
writeFileSync('${lab}/port', String(server.port));
`);
  const child = Bun.spawn([process.execPath, `${lab}/server.mjs`], { stdout: 'ignore', stderr: 'ignore' });
  for (let i = 0; i < 500 && !existsSync(`${lab}/port`); i++) Bun.sleepSync(10);
  const requests = () => (existsSync(`${lab}/log`) ? readFileSync(`${lab}/log`, 'utf8') : '').split('\n').filter(Boolean)
    .map(line => JSON.parse(line));
  return { lab, url: `http://127.0.0.1:${readFileSync(`${lab}/port`, 'utf8')}/bound.git`, requests, stop: () => child.kill() };
}

test('Council item 8: git never follows an HTTP redirect away from the bound repository', () => {
  const server = loopback('redirect');
  try {
    expect(backup({ apply: true, remoteUrl: () => server.url }).action).toBe('hold');
    expect(server.requests().some(request => request.path.startsWith('/evil.git'))).toBe(false);
  } finally {
    server.stop();
  }
});

test('Council item 9: git ignores .netrc yet still asks the gh credential helper', () => {
  const server = loopback('auth');
  writeFileSync(`${home}/.netrc`, 'machine 127.0.0.1 login netrcuser password netrcpass\n', { mode: 0o600 });
  mkdirSync(`${server.lab}/bin`);
  writeFileSync(`${server.lab}/bin/gh`, `#!/bin/sh\nif [ "$1 $2 $3" = "auth git-credential get" ]; then cat >/dev/null; printf 'username=helper\\npassword=tok\\n'; fi\n`,
    { mode: 0o700 });
  try {
    withEnv({ HOME: home, PATH: `${server.lab}/bin:${Bun.env.PATH}` }, () => backup({ apply: true, remoteUrl: () => server.url }));
    const auths = server.requests().map(request => request.auth).filter(Boolean);
    expect(auths).not.toContain(`Basic ${btoa('netrcuser:netrcpass')}`);
    expect(auths).toContain(`Basic ${btoa('helper:tok')}`);
  } finally {
    server.stop();
  }
});

test('Council item 10: a state root that vanishes at the walk makes stateBackup hold, not throw', () => {
  const { output } = runChild({ home, tmp, prelude: `const gone = (p, stack) => resolved(p).endsWith('/.local/state/axstack')
  && /selectState|openStateRoot/.test(stack);
mock.module('node:fs', () => ({ ...real,
  lstatSync(p, ...rest) { if (gone(p, new Error().stack)) throw fault('ENOENT', p); return real.lstatSync(p, ...rest); },
  openSync(p, ...rest) { if (gone(p, new Error().stack)) throw fault('ENOENT', p); return real.openSync(p, ...rest); },
}));`, body: `const { stateBackup } = await import(${JSON.stringify(`${import.meta.dir}/../../src/state-backup.js`)});
try { console.log(JSON.stringify(stateBackup({ home: ${JSON.stringify(home)}, hostname: () => 'testhost' }))); }
catch (error) { console.log(JSON.stringify({ threw: String(error) })); }` });
  const plan = JSON.parse(output);
  expect([plan.threw, plan.action, plan.files]).toEqual([undefined, 'hold', []]);
});

test('PR 932 round 4 High 1: no outside read when the root or an intermediate directory is swapped mid-walk', () => {
  for (const [target, source, how, trigger] of [[STATE, 'state/axstack', 'link', 1], [`${STATE}/runs`, 'state/axstack/runs', 'dir', 2]]) {
    const { lab, ids } = outsideTree();
    const out = `${tmp}/outside-${trigger}.json`;
    preview(spyPrelude(swapSpy({ ids, at: `${home}/${target}`, src: `${lab}/${source}`, how, trigger, restore: true }), out));
    expect(spied(out)).toEqual([]);
  }
});

test('PR 932 round 4 Medium 2: after HOME opens every walk open uses O_NOFOLLOW through /proc/self/fd', () => {
  const out = `${tmp}/opens.json`;
  preview(spyPrelude(`(n, path, result, rest, OUT) => {
  if (n === 'openSync' && path === ${JSON.stringify(home)}) globalThis.open = true;
  else if (globalThis.open && n === 'openSync') OUT.push([path, rest[0]]);
}`, out));
  const opens = spied(out);
  expect(opens.filter(([, flags]) => flags & constants.O_DIRECTORY).length).toBe(6);
  for (const [path, flags] of opens) {
    expect(path).toStartWith('/proc/self/fd/');
    expect(flags & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
  }
});

test('PR 932 round 5 High 1: the binding and the selection are read through one held root', () => {
  const out = `${tmp}/binding.json`;
  preview(spyPrelude(`(n, path, result, rest, OUT) => { if (n === 'openSync' && path.endsWith('repos.json')) OUT.push(path); }`, out));
  const opens = spied(out);
  expect(opens.length).toBeGreaterThan(0);
  for (const path of opens) expect(path).toStartWith('/proc/self/fd/');
});

test('PR 963 round 2 Medium: a secret in the hostname never reaches git or the output', () => {
  const host = 'xoxb-1234567890-abcdefghijkl';
  const result = backup({ apply: true, hostname: () => host });
  expect(result.action).toBe('hold');
  expect(calls.filter(cmd => cmd[0] === 'git')).toEqual([]);
  expect(JSON.stringify(result)).not.toContain(host);
});
