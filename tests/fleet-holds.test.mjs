import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test as register } from 'node:test';
import { contactDecision, formatJsonReport, holdWarnings, hostDecision, isHostName, loadProbeArgs, PURPOSES, readHolds, sampleFleet, sshArgs } from '../runtime/fleet/holds.mjs';
// Gives each test its own fleet. Other tests import the fixtures below, and that must not run these tests again.
const test = (name, options, body) => import.meta.main && register(name, (t) => body(fleet(t, options), t));
// Every remote name is synthetic. Only the local host may carry this machine's own name.
export const thisHost = readFileSync('/proc/sys/kernel/hostname', 'utf8').trim().split('.')[0].toLowerCase();
const [RECORD, SOURCE, SYNCED, FLEET, ROUTING] = ['.config/axstack/context/modules/yonkos/host-holds.md',
  '.local/state/axstack/context/source.json', '.local/state/axstack/context/last-sync.json',
  '.config/axstack/fleet.json', '.config/axstack/fleet-routing.json'];
const [TAILNET, COMMIT, MINUTE, NOW] = ['fixture.example', 'a'.repeat(40), 60_000, Date.now()];
const tools = { load: '../runtime/fleet/load.mjs', forge: '../runtime/forge/fleet.mjs' };
const [iso, sha, names, listed, rowOf] = [(offset, now = NOW) => new Date(now + offset).toISOString(),
  (text) => createHash('sha256').update(text).digest('hex'), (list) => list.map(({ host }) => host),
  (hosts) => hosts.map((hostname) => ({ hostname })), (report, host) => report.hosts.find((row) => row.host === host)];
export const hold = (host, kind = 'full', extra = {}) => ({ host, kind, reason: 'Battery fault', clearWhen: 'Battery replaced and checked',
  setBy: 'device owner', role: 'device', setAt: iso(-MINUTE), reviewAt: iso(60 * MINUTE), ...extra });
const [DISCARDED, WHY, WORKERS] = ['reading discarded, because the host address or hold state changed during this run',
  'Battery fault; source: device owner (device)', ['worker-a', 'worker-b', 'worker-c']];
const SAID = { full: 'held (full)', light: 'held, light work by hand only' };
const shown = (host, kind) => ({ host, kind, reason: 'Battery fault', source: 'device owner (device)' });
const wrap = (body) => `---\nwhen: Checking or changing a fleet host hold\n---\n${body}\n`;
const record = (holds) => wrap(JSON.stringify({ version: 1, holds }));
function save(home, path, content, mode = 0o600) {
  const file = join(home, path); mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content), { mode }); return file;
}
function sync(home, text, syncedAt = iso(0)) {
  save(home, RECORD, text); save(home, SYNCED, { version: 1, syncedAt, commit: COMMIT });
  save(home, SOURCE, { version: 1, repo: { id: 1, ownerId: 2, fullName: 'example/context' },
    commit: COMMIT, previousCommit: null, files: { 'core.md': sha('core'), 'modules/yonkos/host-holds.md': sha(text) } });
}
export const syncHolds = (home, holds = []) => sync(home, record(holds));
// Returns a real decision from a synced record without holds. It stays valid after its files are gone.
export function openHolds(hosts, localHost) {
  const home = mkdtempSync(join(tmpdir(), 'axstack-open-holds-'));
  try { save(home, FLEET, { hosts: listed(hosts) }); syncHolds(home); return readHolds({ home, localHost }); }
  finally { rmSync(home, { recursive: true, force: true }); }
}
const probe = ['0.50 0.50 0.50 1/100 1', 'MemTotal: 16777216 kB', 'MemAvailable: 12582912 kB', '4',
  '---IO---', 'full avg10=0 avg60=0 avg300=0 total=0', '---DISK1---', '100.00 50.00', '8 0 sda 0 0 0 0 0 0 0',
  '---DISK2---', '101.00 50.00', '8 0 sda 0 0 0 0 0 0 0'].join('\n');
function fleet(t, { hosts = WORKERS, holds = [] } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'axstack-fleet-holds-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  save(home, FLEET, { tailnet: TAILNET, hosts: listed(hosts), hostPriority: hosts }); save(home, ROUTING, { pool: hosts }); sync(home, record(holds));
  // Both stubs log here, whatever HOME says, and run an optional hook. SSH can also play an offline host.
  const stub = (name, lines) => save(home, `bin/${name}`, `#!/bin/sh\n${lines}
[ -f "${home}/hook" ] && . "${home}/hook"\ncommand -p cat <<'E'\n${probe}\nE\n`, 0o700);
  stub('sh', `echo local >> "${home}/local.log"`);
  stub('ssh', `args="$*"; while [ "$1" != -- ]; do shift; done\necho "$2" >> "${home}/ssh.log"
[ -f "${home}/offline" ] && { echo 'connection refused' >&2; exit 255; }`);
  const log = (file) => { const lines = readFileSync(join(home, file), { encoding: 'utf8', flag: 'a+' }).split('\n').filter(Boolean).sort(); rmSync(join(home, file), { force: true }); return lines; };
  const env = { HOME: home, PATH: join(home, 'bin') };
  const preload = (code) => { env.NODE_OPTIONS = `--import=${save(home, 'preload.mjs', `import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\n${code}\nsyncBuiltinESMExports();`)}`; };
  const run = (tool, ...args) => {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, tools[tool]), ...args],
      { encoding: 'utf8', env, timeout: 20_000, maxBuffer: 256 * 1024 }); assert.ifError(result.error); return result; // The ranking job sets the same limit.
  };
  const report = (tool, status, ...args) => { const result = run(tool, '--json', ...(tool === 'forge' ? ['--timeout', '4'] : args)); assert.equal(result.status, status, result.stderr || result.stdout); return JSON.parse(result.stdout); };
  return { home, env, preload, run, report, contacted: () => log('ssh.log'), localReads: () => log('local.log').length };
}
// Queues the next record. The hook installs it during a probe, as a context sync would.
const INSTALL = [RECORD, SOURCE, SYNCED].map((path) => `command -p mv "$HOME/next/${path}" "$HOME/${path}"`).join('\n');
const stage = (home, next, current = record([])) => { sync(join(home, 'next'), next); sync(home, current); };
const read = (home, options = {}) => readHolds({ home, now: NOW, localHost: 'control', ...options });
const capacity = (holds, hosts = WORKERS) => ({ manifest: listed(hosts), pool: hosts, maxLoad: 0.8, minMemGib: 2,
  samples: Object.fromEntries(hosts.map((host) => [host, { ok: true, probe: 'ssh', cpus: 4, load: [1, 1, 1],
    memTotalBytes: 16 * 2 ** 30, memAvailableBytes: 12 * 2 ** 30, diskIops: 0, ioPsi: [0, 0, 0] }])), ...(holds && { holds }) });
test('zero contact: no option can reach a held, unknown or unconfirmed host', { holds: [hold('worker-b')] }, ({ home, run, report, contacted, localReads }) => {
  for (const args of [[], ['--priority', 'worker-b,worker-a'], ['--local', 'worker-b'], ['--local', 'elsewhere']])
    assert.deepEqual([rowOf(report('load', 0, ...args), 'worker-b').probe, contacted()], ['held', ['worker-a', 'worker-c']], args.join(' '));
  // An option is never taken as the value of another one.
  for (const args of [['--local', '--holds', '--json'], ['--local', ''], ['--local', 'a b'], ['--local', 'foo..bar'],
    ['--local', '-foo'], ['--local', 'foo.'], ['--fleet', '--holds'], ['--routing', '--holds'], ['--fleet', ''], ['--routing', '']])
    assert.deepEqual([run('load', ...args).status, contacted()], [1, []], args.join(' '));
  assert.equal(localReads(), 0, 'a held label is not read on another machine');
  const aliases = ['battery-alias', '192.0.2.7', '2130706433', '0x7f000001', 'worker-a.other.example'];
  const held = [`worker-b.${TAILNET}`, 'WORKER-B']; const names = [...held, ...aliases, 'worker-a'];
  const paths = ['--fleet', save(home, 'aliases.json', { hosts: listed(names) }), '--routing', save(home, 'pool.json', { pool: names })];
  const explicit = report('load', 0, ...paths, '--priority', '192.0.2.7');
  assert.deepEqual([contacted(), explicit.recommendation.host], [['worker-a'], 'worker-a']);
  for (const host of held) assert.equal(rowOf(explicit, host).probe, 'held');
  for (const host of aliases) assert.partialDeepStrictEqual(rowOf(explicit, host),
    { probe: 'none', reachable: false, eligible: false, headroom: false, reason: 'host identity not confirmed' }, host);
  rmSync(join(home, RECORD));
  for (const args of [[], ['--local', 'worker-a'], paths]) assert.equal(report('load', 2, ...args).noHeadroom, 'hold state unknown');
  report('forge', 2); assert.deepEqual([contacted(), localReads()], [[], 0]);
});
test('zero contact: both tools stop on the same invalid placement policy', {}, ({ home, run, contacted }) => {
  const invalid = [['missing'], ['worker-a', 'worker-a'], 'worker-a', null];
  for (const policy of [...invalid.map((localOnlyOrigins) => ({ localOnlyOrigins })),
    ...invalid.map((closedLidHosts) => ({ closedLidHosts })), { localOnlyOrigins: [], closedLidHosts: [] }]) {
    save(home, FLEET, { hosts: listed(['worker-a', 'worker-b.example']), ...policy });
    for (const tool of ['load', 'forge']) { const { status, stdout } = run(tool, '--json', '--timeout', '4'); assert.deepEqual([status, stdout, contacted()], [1, '', []], `${tool} ${JSON.stringify(policy)}`); }
  }
});
test('one attempt: every row that names one host shares its single probe', { holds: [hold('worker-a', 'light')] }, ({ home, report, contacted }) => {
  const hosts = ['worker-a', 'WORKER-A', `worker-a.${TAILNET}`, 'worker-a'];
  const result = report('load', 2, '--fleet', save(home, 'aliases.json', { hosts: listed(hosts) }));
  assert.deepEqual([contacted(), result.hosts.map((row) => [row.host, row.probe, row.reachable])], [['worker-a'], hosts.map((host) => [host, 'ssh', true])]);
});
test('fixed purposes: every row of the purpose table and any local hold', { holds: [hold('worker-b'), hold('worker-c', 'light')] }, ({ home }) => {
  const [checks, work] = [['fleet-load-check', 'status-sweep-read', 'wait-check', 'control-context-sync', 'hold-readback'], ['shared-board-relay', 'teams-history-read']];
  assert.deepEqual(Object.values(PURPOSES).sort(), [...checks, ...work].sort());
  const allowed = (decision, purpose) => ['worker-a', 'worker-c', 'worker-b'].map((host) => contactDecision(decision, purpose, host).allowed);
  const [open, none] = [read(home), [false, false, false]];
  for (const purpose of checks) assert.deepEqual(allowed(open, purpose), [true, true, false], purpose);
  for (const purpose of work) assert.deepEqual(allowed(open, purpose), [true, false, false], purpose);
  for (const purpose of ['interactive-shell', undefined, 'constructor']) assert.deepEqual(allowed(open, purpose), none);
  for (const localHost of ['worker-b', 'worker-c']) {
    const local = read(home, { localHost });
    for (const purpose of checks) assert.equal(allowed(local, purpose)[0], true);
    for (const purpose of work) assert.match(contactDecision(local, purpose, 'worker-a').reason, /^this machine is held.*Battery fault/);
  }
  for (const purpose of [...checks, ...work]) assert.deepEqual(allowed(read(home, { now: NOW + 180 * MINUTE }), purpose), none);
  for (const target of ['a@b@worker-a', '@worker-a', '-oProxyCommand=x@worker-a', '192.0.2.7', 'worker-a.other.example', '']) assert.equal(contactDecision(open, 'wait-check', target).allowed, false, target);
  assert.throws(() => contactDecision({ state: 'valid' }, 'wait-check', 'worker-a'), /hold decision/);
});
test('fixed destination: SSH settings cannot redirect or repeat a connection', { holds: [hold('worker-b')] }, ({ home }) => {
  const config = save(home, 'ssh_config', [`Host worker-a worker-a.${TAILNET}`, 'HostName redirect.example',
    'ProxyJump jump.example', 'ControlMaster auto', `ControlPath ${home}/shared`, 'CanonicalizeHostname always',
    'ConnectionAttempts 9', 'Host *', 'ProxyCommand nc redirect.example 22', ''].join('\n'));
  const resolve = (args) => { const r = spawnSync('ssh', ['-G', '-F', config, ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return Object.fromEntries(r.stdout.trim().split('\n').map((line) => line.split(/ (.*)/s))); };
  assert.equal(resolve(['--', 'worker-a']).hostname, 'redirect.example', 'the settings do redirect plain ssh');
  const settings = { home, now: NOW, localHost: 'control', flags: ['-n', '-T'], command: ['true'] };
  const options = ['BatchMode=yes', 'HostName=redirect.example', 'ProxyCommand=nc redirect.example 22', 'ControlMaster=yes', 'ConnectionAttempts=5'];
  for (const [target, expected] of [['worker-a', 'worker-a'], [`scout@Worker-A.${TAILNET}`, 'scout@worker-a']]) {
    const args = sshArgs(target, 'wait-check', { ...settings, options });
    assert.deepEqual(args.slice(-3), ['--', expected, 'true']); const actual = resolve(args);
    assert.deepEqual([actual.hostname, actual.controlmaster, actual.canonicalizehostname, actual.connectionattempts,
      actual.batchmode], [`worker-a.${TAILNET}`, 'false', 'false', '1', 'yes']);
    for (const key of ['proxyjump', 'proxycommand', 'controlpath']) assert.equal(actual[key] ?? 'none', 'none', key);
  }
  // These flags would override the options above, so the builder rejects them.
  const build = (flags) => () => sshArgs('worker-a', 'wait-check', { ...settings, flags });
  for (const flags of [['-S', '/tmp/shared'], ['-M'], ['-J', 'jump.example'], ['-F', config]]) assert.throws(build(flags), /SSH flag/);
  assert.throws(() => sshArgs('worker-b', 'wait-check', settings), /held \(full\): Battery fault/);
  save(home, FLEET, { hosts: listed(['worker-a']) });
  assert.equal(resolve(sshArgs('worker-a', 'wait-check', settings)).hostname, 'worker-a');
  sync(home, record([hold('worker-a')]));
  assert.throws(() => sshArgs('worker-a', 'wait-check', settings), /held \(full\)/, 'each connection reads holds again');
});
test('reading rules: anything untrustworthy makes the hold state unknown', {}, ({ home }, t) => {
  const entry = JSON.stringify(hold('worker-b'));
  const edit = (path, change) => (home) => save(home, path, { ...JSON.parse(readFileSync(join(home, path), 'utf8')), ...change });
  const link = (path) => (home) => { renameSync(join(home, path), join(home, 'moved')); symlinkSync(join(home, 'moved'), join(home, path)); };
  const cases = [...['{', '{"version":2,"holds":[]}', '{"version":1,"holds":[]}\n{"version":1,"holds":[]}',
      `{"version":1,"holds":[${entry}],"holds":[]}`, '{"version":1,"holds":[],"note":"x"}', '{"version":1,"holds":{}}',
      // An entry without a host, with two, and with the second one behind an escape.
      ...['"node"', '"host":"worker-a","host"', '"\\u0068ost":"worker-a","host"'].map((key) => `{"version":1,"holds":[${entry.replace('"host"', key)}]}`),
      ...[hold('192.0.2.7'), hold('0x7f000001'), hold('worker-b.other.example'), 'worker-b']
        .map((value) => JSON.stringify({ version: 1, holds: [value] }))].map((body) => [body, (home) => sync(home, wrap(body))]),
    // No front matter, an unknown front matter key and a NUL byte.
    ...['{"version":1,"holds":[]}\n', '---\nwhen: x\nowner: y\n---\n{"version":1,"holds":[]}\n', `${record([])}\0`]
      .map((text) => [text, (home) => sync(home, text)]),
    ...[RECORD, SOURCE, SYNCED].map((path) => [`missing ${path}`, (home) => rmSync(join(home, path))]),
    ...[RECORD, dirname(RECORD), SOURCE].map((path) => [`symlinked ${path}`, link(path)]),
    ...[[RECORD, 0o620], [dirname(RECORD), 0o770], [SOURCE, 0o644], [SYNCED, 0o644]]
      .map(([path, mode]) => [`unsafe mode of ${path}`, (home) => chmodSync(join(home, path), mode)]),
    ['hard link', (home) => linkSync(join(home, RECORD), join(home, 'second'))],
    ['digest mismatch', (home) => save(home, RECORD, record([hold('worker-a')]))],
    ['unlisted record', edit(SOURCE, { files: { 'core.md': sha('core') } })],
    ...[{ syncedAt: '2026-02-31T00:00:00Z' }, { syncedAt: iso(0).slice(0, 19) }, { commit: 'b'.repeat(40) }, { note: 'x' }]
      .map((change) => [`sync time with ${JSON.stringify(change)}`, edit(SYNCED, change)]),
    ...[1, -120 * MINUTE - 1].map((age) => [`sync at ${age}`, (home) => sync(home, record([]), iso(age))])];
  for (const [name, change] of cases) {
    const { home } = fleet(t, { holds: [hold('worker-b')] }); assert.equal((read(home)).state, 'valid', name); change(home);
    assert.deepEqual({ ...read(home), syncedAt: null }, { state: 'unknown', record: null, syncedAt: null, hosts: [], offerable: [] }, name);
  }
  const local = [null, '', 7, 'a b', '192.0.2.7', 'worker-a..b'].map((localHost) => read(home, { localHost }));
  for (const { state } of [...local, read('relative')]) assert.equal(state, 'unknown');
  t.mock.method(process, 'geteuid', () => process.getuid() + 1); assert.equal((read(home)).state, 'unknown', 'wrong owner');
});
test('reading rules: all four files share one size limit and reject repeated keys', {}, ({ home, report, contacted }) => {
  const files = [RECORD, SOURCE, SYNCED, FLEET].map((path) => [path, readFileSync(join(home, path), 'utf8')]);
  const put = (path, content) => (path === RECORD ? sync(home, content) : save(home, path, content));
  const check = (path, content, status, label) => {
    put(path, content);
    for (const tool of ['load', 'forge']) {
      const { holds } = report(tool, status);
      assert.deepEqual([contacted(), holds.state, holds.offerable.length], [status ? [] : WORKERS, status && path !== FLEET ? 'unknown' : 'valid', status ? 0 : 3], `${tool} ${label}`);
    }
    files.forEach((file) => put(...file));
  };
  for (const [path, content] of files) { check(path, content.padEnd(65536), 0, `${path} at the limit`); if (path !== FLEET) check(path, content.padEnd(65537), 2, `${path} over the limit`); }
  for (const [path, before, repeated] of [
    [SYNCED, '"syncedAt"', '"syncedAt":"2020-01-01T00:00:00Z",'], [SYNCED, '"commit"', `"c\\u006fmmit":"${'b'.repeat(40)}",`],
    [SOURCE, '"core.md"', `"modules/yonkos/host-holds.md":"${'b'.repeat(64)}",`], [SOURCE, '"id"', '"id":9,'],
    [FLEET, '"tailnet"', '"tailnet":"other.example",'], [FLEET, '"hostname"', '"hostname":"worker-z",'],
    [FLEET, '{"hostname":"worker-a"}', '{"hostname":"worker-a"},'],
    ...['../invalid', '/core.md', 'modules/Bad.md', 'other/foo.md'].map((name) => [SOURCE, '"core.md"', `"${name}":"${sha('')}",`]),
  ]) check(path, new Map(files).get(path).replace(before, repeated + before), 2, repeated);
});
test('bounded manifest: neither tool reads past the limit or contacts a host', {}, ({ home, preload, run, contacted }) => {
  const [manifest, bytes] = [readFileSync(join(home, FLEET), 'utf8'), join(home, 'bytes')];
  const small = save(home, 'small.json', manifest);
  // Logs one dot for each manifest byte read, and grows the manifest to 1 MiB after its size check.
  preload(`const ours = (fd) => fs.readlinkSync('/proc/self/fd/' + fd) === '${home}/${FLEET}';
  const patch = (name, after) => { const real = fs[name]; fs[name] = (fd, ...rest) => { const result = real(fd, ...rest); if (ours(fd)) after(result); return result; }; };
patch('fstatSync', () => fs.truncateSync('${home}/${FLEET}', 2 ** 20));
patch('readSync', (size) => fs.appendFileSync('${bytes}', '.'.repeat(size)));`);
  for (const size of [0, 65537, 2 ** 20]) {
    for (const [status, tool, ...args] of [[1, 'load'], [1, 'forge', '--json', '--timeout', '4'], [2, 'load', '--fleet', small]]) {
      save(home, FLEET, manifest.padEnd(size)); save(home, 'bytes', '');
      assert.deepEqual([run(tool, ...args).status, contacted()], [status, []], `${tool} ${args}: ${size}`);
      assert.ok(readFileSync(bytes).length <= 65537, `${tool} ${args}: ${size}, read ${readFileSync(bytes).length}`);
    }
  }
});
test('reading rules: a broken entry holds only its own host', {}, ({ home }) => {
  const broken = (change) => JSON.stringify({ ...hold('worker-b', 'light'), ...change }); const entry = broken({});
  for (const text of [...['"host":"worker-b",', '"host":"WORKER-B",', '"reason":"Earlier",'].map((field) => entry.replace('{', `{${field}`)),
    ...[{ kind: 'soft' }, { role: 'agent' }, { reason: ' ' }, { setBy: 'owner\u001b[2J' }, { clearWhen: undefined },
      { setAt: 'yesterday' }, { reviewAt: '2026-02-31T00:00:00Z' }, { note: 'x' }].map(broken), `${entry},${entry}`]) {
    sync(home, wrap(`{"version":1,"holds":[${text},${JSON.stringify(hold('worker-c', 'light'))}]}`));
    const { state, hosts, offerable } = read(home);
    assert.deepEqual([state, offerable, ...hosts.map(({ host, kind }) => [host, kind])],
      ['valid', ['worker-a'], ['worker-b', 'full'], ['worker-c', 'light']], text);
    assert.ok(hosts[0].reason && hosts[0].source, text);
  }
});
test('reading rules: valid records, warnings and the default manifest', {}, ({ home }) => {
  const text = record([hold('worker-b', 'light'), hold('worker-b', 'full', { role: 'human', setBy: 'fleet owner' }),
    hold('retired'), hold('worker-c', 'light', { reviewAt: iso(-1) })]);
  sync(home, text); const decision = read(home);
  assert.deepEqual(decision, { state: 'valid', record: sha(text), syncedAt: iso(0), offerable: ['worker-a'], hosts: [
    { ...shown('worker-b', 'full'), source: 'fleet owner (human)' }, shown('retired', 'full'), shown('worker-c', 'light')] });
  assert.match(holdWarnings(decision).join('\n'), /^.*retired.*not in the default fleet manifest\n.*worker-c.*review date$/);
  for (const [age, warnings] of [[30 * MINUTE, 0], [30 * MINUTE + 1, 1], [120 * MINUTE, 1]]) { sync(home, record([]), iso(-age)); assert.deepEqual([read(home).state, holdWarnings(read(home)).length], ['valid', warnings], String(age)); }
  const confirmed = () => ['worker-a', `worker-a.${TAILNET}`].map((name) => contactDecision(read(home), 'wait-check', name).allowed);
  const hosts = listed(['worker-a']); assert.deepEqual(confirmed(), [true, true]);
  for (const [manifest, expected] of [[{ hosts }, [true, false]],
    [{ hosts: listed(['WORKER-A']) }, [true, false]], [{ hosts: listed(['WORKER-A', 'worker-a']) }, [false, false]],
    ...['2130706433', '017700000001', 'worker-b.example'].map((name) => [{ hosts: listed(['worker-a', name]) }, [false, false]]),
    ...['', '.example', 'example.', 'a b', '192.0.2.7', '0x7f.1', null].map((tailnet) => [{ hosts, tailnet }, [false, false]])]) { save(home, FLEET, manifest); assert.deepEqual(confirmed(), expected, JSON.stringify(manifest)); }
  chmodSync(save(home, FLEET, { hosts }), 0o666); assert.deepEqual(confirmed(), [false, false], 'unsafe manifest');
  // Only an absent Axstack manifest allows the older location.
  save(home, '.config/haoshoku/fleet.json', { hosts });
  assert.deepEqual(confirmed(), [false, false], 'no fallback from an unsafe manifest');
  rmSync(join(home, FLEET)); assert.deepEqual(confirmed(), [true, false]);
  symlinkSync(join(home, 'absent'), join(home, FLEET)); assert.deepEqual(confirmed(), [false, false], 'no fallback from a dangling link');
});
test('visible reasons: JSON and text show each hold and unknown state', { hosts: [thisHost, ...WORKERS], holds: [hold('worker-b'), hold('worker-c', 'light')] }, ({ home, run, report }) => {
  const check = (result, host, ...expected) => {
    const row = rowOf(result, host);
    assert.deepEqual([row.probe, row.reachable, row.eligible, row.headroom, row.rank, row.reason, row.hold?.kind], [expected[0], expected[1], false, expected[1], undefined, ...expected.slice(2)], host);
    if (row.hold) assert.deepEqual({ host, ...row.hold }, shown(host, row.hold.kind));
  };
  const result = report('load', 0);
  assert.deepEqual([result.coverage, result.holds.hosts], ['partial', [shown('worker-b', 'full'), shown('worker-c', 'light')]]);
  check(result, 'worker-b', 'held', false, `held (full): ${WHY}`, 'full'); check(result, 'worker-c', 'ssh', true, `held, light work by hand only: ${WHY}`, 'light');
  const text = run('load').stdout;
  for (const part of [`held (full): ${WHY}`, `by hand only: ${WHY}`, 'Coverage: partial']) assert.ok(text.includes(part), text);
  assert.doesNotMatch(text, /unreachable/);
  sync(home, record([hold(thisHost), hold('worker-b')])); const local = report('load', 2);
  check(local, thisHost, 'local', true, `held (full): ${WHY}`, 'full'); check(local, 'worker-a', 'ssh', true, 'this machine is fully held', undefined);
  assert.equal(local.noHeadroom, 'this machine is fully held');
  save(home, RECORD, record([])); const unknown = report('load', 2);
  check(unknown, thisHost, 'local', true, 'hold state unknown', undefined); check(unknown, 'worker-a', 'none', false, 'hold state unknown', undefined);
  assert.deepEqual([unknown.coverage, unknown.noHeadroom], ['partial', 'hold state unknown']);
  assert.match(unknown.warnings.join('\n'), /hold record differs from the digest/); const { status, stdout } = run('load');
  assert.match(`${status} ${stdout}`, /^2 [^]*Recommendation: none \(hold state unknown\)/);
  assert.doesNotMatch(JSON.stringify(unknown) + stdout, /no capacity|unreachable/);
  // A host that the default manifest does not confirm shows that and its hold.
  const other = save(home, 'other.json', { hosts: listed(['retired', 'worker.example']) });
  for (const [kind, probe] of [['light', 'none'], ['full', 'held']]) {
    const expected = ['retired', probe, false, `host identity not confirmed; ${SAID[kind]}: ${WHY}`, kind];
    sync(home, record([hold('retired', kind)])); save(home, FLEET, { hosts: listed(WORKERS) });
    check(report('load', 2, '--fleet', other), ...expected); assert.ok(run('load', '--fleet', other).stdout.includes(expected[3]));
    save(home, FLEET, readFileSync(other, 'utf8')); check(report('forge', 2), ...expected);
  }
});
test('late holds: a record that changes during a probe still decides the result', {}, ({ home, report, contacted }) => {
  // The slow host installs the next record once every probe has started.
  save(home, 'hook', `if [ "$2" = worker-a ]; then\n  while [ "$(command -p grep -c . "$HOME/ssh.log")" -lt 3 ]; do command -p sleep 0.02; done\n${INSTALL}\nfi\n`);
  for (const tool of ['load', 'forge']) {
    stage(home, record([hold('worker-a')])); const late = report(tool, 0); const row = rowOf(late, 'worker-a');
    assert.deepEqual([row.probe, row.reachable, row.eligible, row.rank], ['held', false, false, undefined]);
    assert.deepEqual([contacted(), late.recommendation.host, late.holds.offerable], [WORKERS, 'worker-b', ['worker-b', 'worker-c']]);
    stage(home, 'corrupt');
    assert.partialDeepStrictEqual(report(tool, 2), { holds: { state: 'unknown' }, recommendation: null, noHeadroom: 'hold state unknown' }); contacted();
  }
});
test('late holds: a recovered record or a new hold on this machine offers nothing', { hosts: [thisHost, ...WORKERS] }, ({ home, report, contacted }) => {
  for (const tool of ['load', 'forge']) {
    save(home, 'hook', INSTALL); stage(home, record([hold('worker-a')]), 'corrupt');
    const { holds, recommendation, noHeadroom } = report(tool, 2);
    assert.deepEqual([contacted(), holds.state, holds.hosts, holds.offerable, recommendation, noHeadroom],
      [[], 'valid', [shown('worker-a', 'full')], [], null, 'hold state was unknown when probes started'], tool);
    assert.deepEqual([report(tool, 0).holds.offerable, contacted()], [[thisHost, 'worker-b', 'worker-c'], ['worker-b', 'worker-c']]);
  }
  // This machine is read over SSH under another label, until its own hold allows only a local reading.
  for (const [hosts, end] of [[[thisHost, ...WORKERS], ''], [[thisHost], ''], [[thisHost], "\necho 'connection refused' >&2; exit 255"]]) {
    save(home, FLEET, { hosts: listed(hosts) }); save(home, 'hook', INSTALL + end); stage(home, record([hold(thisHost)]));
    const { coverage, ...rest } = report('load', 2, '--local', 'worker-a');
    const { probe, reachable, error } = rowOf(rest, thisHost);
    assert.deepEqual([contacted().includes(thisHost), probe, reachable, error, coverage], [true, 'none', false, DISCARDED, 'partial'], `${hosts} ${end}`);
  }
});
test('late address: a tailnet that changes after SSH starts discards the reading', {}, ({ home, report, contacted }) => {
  for (const [tool, end] of [['load', ''], ['forge', ''], ['load', '\nexit 255'], ['forge', '\nexit 255']]) {
    const [one, two] = ['one.example', 'two.example'].map((tailnet) => JSON.stringify({ tailnet, hosts: listed(['worker-a']) }));
    save(home, FLEET, one); save(home, 'hook', `echo "$args" > "$HOME/args"\necho '${two}' > "$HOME/${FLEET}"${end}`);
    const { coverage, recommendation, hosts: [{ probe, reachable, error }] } = report(tool, 2);
    assert.match(readFileSync(join(home, 'args'), 'utf8'), / HostName=worker-a\.one\.example /);
    assert.deepEqual([contacted(), probe, reachable, error, coverage, recommendation],
      [['worker-a'], 'none', false, DISCARDED, 'partial', null], `${tool} ${end}`);
  }
});
test('home folder: a path that can lead elsewhere never opens access', {}, (_, t) => {
  for (const pair of [[[], WORKERS], [WORKERS, []]]) {
    const [decoy, real] = pair.map((held) => fleet(t, { holds: held.map((host) => hold(host)) }));
    symlinkSync(join(real.home, 'bin'), join(decoy.home, 'link'));
    const paths = ['--fleet', join(real.home, FLEET), '--routing', join(real.home, ROUTING)];
  for (const home of [`${decoy.home}/link/..`, `${real.home}/`, `${real.home}/bin/..`, '/']) {
    real.env.HOME = home;
    // The tools find no default files under the root folder.
    for (const [tool, ...args] of [['load', '--holds'], ['load', ...paths], ...(home === '/' ? [] : [['load'], ['forge']])]) { const { holds, state = holds.state } = real.report(tool, 2, ...args); assert.deepEqual([state, real.contacted()], ['unknown', []], `${home} ${tool} ${args}`); }
  }
  }
});
test('local machine: the kernel name decides, whatever --local says', { hosts: [thisHost, 'worker-a', 'worker-b'] }, ({ home, run, report, contacted, localReads }) => {
  for (const kind of ['full', 'light']) {
    sync(home, record([hold(thisHost, kind)]));
    for (const args of [[], ['--local', 'worker-a'], ['--local', 'elsewhere'], ['--local', `${thisHost}.${TAILNET}`]]) {
      const label = args[1] === 'worker-a' ? 'worker-a' : null;
      const result = report('load', kind === 'full' ? 2 : 0, ...args);
      // The held machine is read only under its own name.
      assert.deepEqual([rowOf(result, thisHost).probe, localReads()], ['local', 1], args.join(' '));
      const peers = ['worker-a', 'worker-b'].filter((host) => host !== label);
      assert.equal(result.hosts.some(({ host, eligible }) => eligible && [thisHost, label].includes(host)), false);
      assert.deepEqual([contacted(), result.holds.offerable], [peers, kind === 'full' ? [] : peers]);
      if (kind === 'light') assert.equal(result.recommendation.host, peers[0]);
    }
  }
  // A held label shows its own hold first, and then the hold on this machine.
  for (const [own, machine, status] of [['light', 'full', 2], ['full', 'light', 0]]) {
    sync(home, record([hold(thisHost, machine, { reason: 'Disk fault' }), hold('worker-a', own)]));
    const row = rowOf(report('load', status, '--local', 'worker-a'), 'worker-a');
    const reason = `${SAID[own]}: ${WHY}; this machine is ${SAID[machine]}: Disk fault; source: device owner (device)`;
    assert.deepEqual([row.probe, row.reason, { host: row.host, ...row.hold }], ['held', reason, shown('worker-a', own)]);
    const { stdout } = run('load', '--local', 'worker-a');
    assert.deepEqual([stdout.includes(reason), contacted(), localReads()], [true, ['worker-b', 'worker-b'], 2]);
  }
  save(home, RECORD, 'corrupt'); report('load', 2, '--local', 'worker-a');
  assert.deepEqual([contacted(), localReads()], [[], 1]);
});
test('local machine: a malformed kernel name never opens access', {}, ({ preload, report, contacted }) => {
  for (const [name, status, ...expected] of [['control.b', 0, 'valid', WORKERS],
    ...['control..b', 'control.', 'control.b!'].map((bad) => [bad, 2, 'unknown', []])]) {
    preload(`const real = fs.readFileSync;
fs.readFileSync = (path, ...rest) => (path === '/proc/sys/kernel/hostname' ? '${name}\\n' : real(path, ...rest));`);
    for (const tool of ['load', 'forge']) assert.deepEqual([report(tool, status).holds.state, contacted()], expected, `${tool} ${name}`);
  }
});
test('guards: other name forms and values of the wrong type never open access', { hosts: ['undefined', 'null', 'kernel', 'worker-a'], holds: [hold('control')] }, async ({ home }) => {
  for (const localHost of ['CONTROL', ` control.${TAILNET}\n`]) assert.deepEqual(hostDecision(read(home, { localHost }), 'worker-a'), { probe: 'ssh', offer: false, reason: 'this machine is fully held' }, localHost);
  const settings = { home, now: NOW, localHost: 'elsewhere' }; const open = read(home, settings);
  // The Kelvin sign lowercases to an ordinary k.
  for (const name of [undefined, null, 123, {}, [], ['worker-a'], '\u212aernel']) assert.deepEqual([isHostName(name), hostDecision(open, name).probe, contactDecision(open, 'wait-check', name).allowed], [false, 'none', false], String(name));
  for (const extra of [{ options: [undefined] }, { options: Array(1) }, { options: 'A=b' }, { options: ['A=b\nProxyCommand=x'] },
    { flags: '-n' }, { command: 'true' }, { command: ['a\0b'] }, { expectedAddress: 'worker-a.other.example' }])
    assert.throws(() => sshArgs('worker-a', 'wait-check', { ...settings, ...extra }), /unsupported SSH|address changed/);
  // A tailnet that changes after the first read must not redirect the probe.
  const { entries } = await sampleFleet(listed(['worker-a']), (host, probe, options) => { save(home, FLEET, { tailnet: 'other.example', hosts: listed(['worker-a']) }); return { ok: true, probe, args: loadProbeArgs(host, 4, 'true', options) }; }, settings);
  assert.deepEqual([entries[0][1].ok, entries[0][1].args], [false, undefined]);
  assert.equal((await sampleFleet(listed(['worker-a']), () => { throw new Error('😀'.repeat(9000)); }, settings)).entries[0][1].error, `ssh: ${'😀'.repeat(255)}…`);
  assert.equal((await sampleFleet(listed(['worker-a']), () => { throw null; }, settings)).entries[0][1].error, 'ssh: null');
  // An invalid label for this machine matches no other invalid name.
  assert.equal(hostDecision(read(home, { localLabel: '' }), '\u212aernel').hold, undefined);
  for (const timeout of [NaN, 0, -1, Infinity, '4']) assert.throws(() => loadProbeArgs('worker-a', timeout, 'true'), /positive number/);
});
test('ranking: both rankers need a hold decision and never rank a held host', { holds: [hold('worker-a'), hold('worker-b', 'light')] }, async ({ home }) => {
  const forged = { state: 'valid', record: null, syncedAt: null, hosts: [], offerable: ['worker-a'] };
  for (const { rankHosts } of await Promise.all([import('../runtime/fleet/ranking.mjs'), import('../runtime/forge/fleet.mjs')])) {
    for (const holds of [undefined, null, forged]) assert.throws(() => rankHosts(capacity(holds)), /hold decision/);
    const [open, unknown] = [read(home), read(home, { now: NOW + 121 * MINUTE })];
    assert.deepEqual(names(rankHosts(capacity(open)).hosts.filter(({ rank }) => rank)), ['worker-c']);
    assert.equal(rankHosts(capacity(open, ['worker-a', 'elsewhere'])).noHeadroom, 'host identity not confirmed; held: worker-a');
    assert.partialDeepStrictEqual(rankHosts(capacity(unknown)), { recommendation: null, noHeadroom: 'hold state unknown' });
    // A host with evidence but no manifest row keeps its reason too.
    const checks = new Map([['worker-a', { reasons: ['stale'] }]]);
    for (const [holds, reason] of [[open, `held (full): ${WHY}`], [unknown, 'hold state unknown']])
      assert.deepEqual(rankHosts(capacity(holds, ['worker-c']), { checks, localHost: 'control', now: NOW }).placement.excluded.find(({ host }) => host === 'worker-a').reasons, [reason, 'stale', 'host is outside the fleet manifest']);
  }
});
test('parity and scheduler contract: both tools report alike and never offer a held row', { hosts: [thisHost, ...WORKERS] }, ({ home, report, contacted }) => {
  const scenarios = { open: [0, record([])], mixed: [0, record([hold('worker-a'), hold('worker-b', 'light')])],
    'all held': [2, record([thisHost, ...WORKERS].map((host) => hold(host, 'light')))],
    'this machine held': [2, record([hold(thisHost)])], unknown: [2, 'corrupt'] };
  for (const [name, [status, text]] of Object.entries(scenarios)) {
    sync(home, text);
    const [load, forge] = ['load', 'forge'].map((tool) => ({ ...report(tool, status), generatedAt: null, contacted: contacted() }));
    assert.deepEqual([load, load.recommendation === null], [forge, status === 2], name);
    const offered = load.hosts.map(({ host }) => load.holds.offerable.includes(host));
    assert.deepEqual([load.hosts.map((row) => row.eligible), load.hosts.map((row) => Number.isInteger(row.rank))], [offered, offered], name);
    if (name === 'all held') assert.equal(load.noHeadroom, 'all eligible hosts are held');
    if (name === 'open') assert.equal(load.coverage, 'full');
  }
  // Valid readings do not count when a probe floods its error output or keeps it open past the deadline.
  sync(home, record([])); save(home, FLEET, { hosts: listed(WORKERS) });
  for (const [hook, error] of [['command -p head -c 1120000 /dev/zero >&2', 'probe output exceeded 1 MiB'], ['command -p sleep 6 &', 'timed out after 4s']]) {
    save(home, 'hook', hook); const [load, forge] = ['load', 'forge'].map((tool) => report(tool, 2, '--timeout', '4'));
    assert.deepEqual([load.hosts, load.recommendation, ...load.hosts.map((row) => row.error)], [forge.hosts, null, error, error, error]);
  }
});
test('holds only: prints the decision without reading load or contacting a host', { holds: [hold('worker-b')] }, ({ home, run, report, contacted, localReads }) => {
  rmSync(join(home, ROUTING));
  assert.deepEqual(report('load', 0, '--holds'), { schemaVersion: 1, state: 'valid', record: sha(readFileSync(join(home, RECORD), 'utf8')),
    syncedAt: iso(0), hosts: [shown('worker-b', 'full')], offerable: ['worker-a', 'worker-c'] });
  assert.match(run('load', '--holds').stdout, /worker-b.*held \(full\): Battery fault/); save(home, RECORD, 'corrupt');
  assert.deepEqual(report('load', 2, '--holds'), { schemaVersion: 1, state: 'unknown', record: null, syncedAt: iso(0), hosts: [], offerable: [] });
  assert.match(run('load', '--holds', '--json').stderr, /differs from the digest/);
  for (const args of [['--nope'], ['--priority', 'worker-b']]) assert.partialDeepStrictEqual(run('load', '--holds', ...args), { status: 1, stdout: '' });
  assert.deepEqual([contacted(), localReads()], [[], 0]);
});
const JOB_HOSTS = [thisHost, 'worker-a', 'worker-b'];
// Copies the parsing rules of the ranking job, which runs outside this repository.
function jobRanking({ status, stdout }, workers, planned = false) {
  if (status !== 0 && status !== 2) return null; const { generatedAt, hosts, holds } = JSON.parse(stdout);
  if (!Array.isArray(hosts) || new Date(Date.parse(generatedAt)).toISOString() !== generatedAt
    || hosts.some((row) => typeof row?.host !== 'string')) return null;
  const unknown = holds?.state === 'unknown';
  const held = planned && (unknown || holds?.hosts.length > 0);
  if (!held && !hosts.some((row) => workers.has(row.host) && row.reachable === true)) return null;
  const flags = ['reachable', 'eligible', 'inPool', 'headroom'];
  const candidates = hosts.filter((row) => flags.every((key) => row[key] === true) && Number.isSafeInteger(row.rank) && row.rank > 0);
  if (status === 2 ? !hosts.every((row) => flags.some((key) => row[key] === false)) : !candidates.length) return null;
  const ranked = candidates.sort((a, b) => a.rank - b.rank).filter(({ host }) => workers.has(host));
  return { ranked: names(ranked), ...(planned && unknown && { label: 'hold state unknown' }) };
}
// Runs one tool as the ranking job does, and checks the size of its report and both sets of parsing rules.
function checkOutput({ home, run, contacted }, tool, text, status, peers, ranked, maxKiB = 32, syncedAt = iso(0)) {
  sync(home, text, syncedAt); const result = run(tool, '--json', '--timeout', '4');
  const sizes = [text, result.stdout].map((output) => Buffer.byteLength(output) / 1024);
  assert.ok(sizes[0] <= 64 && sizes[1] <= maxKiB, `${tool}: ${sizes}`);
  const jobs = [false, true].map((planned) => jobRanking(result, new Set(JSON.parse(readFileSync(join(home, ROUTING))).pool), planned));
  assert.deepEqual([result.status, contacted(), jobs], [status, peers, ranked], tool);
  return JSON.parse(result.stdout);
}
test('ranking job: current and planned parsing rules accept reports with holds', { hosts: JOB_HOSTS }, (fixture) => {
  const { home } = fixture; const [held, unknown] = [record([hold('worker-a')]), { ranked: [], label: 'hold state unknown' }];
  const check = (...expected) => checkOutput(fixture, 'forge', ...expected);
  check(held, 0, ['worker-b'], Array(2).fill({ ranked: [thisHost, 'worker-b'] }));
  check(record(JOB_HOSTS.map((host) => hold(host))), 2, [], Array(2).fill({ ranked: [] }));
  check('corrupt', 2, [], [{ ranked: [] }, unknown]);
  // Without the local machine, one held host and unreachable peers leave nothing readable.
  save(home, FLEET, { hosts: listed(['worker-a', 'worker-b']) }); save(home, 'offline', '');
  check(held, 2, ['worker-b'], [null, { ranked: [] }]); check('corrupt', 2, [], [null, unknown]);
  // An ordinary outage still keeps the old ranking.
  check(record([]), 2, ['worker-a', 'worker-b'], [null, null]);
});
test('ranking job: a hold record near its size limit still fits the output limit', {}, (fixture) => {
  const long = (text, max) => `${text} ${'😀'.repeat(max - text.length - 2)}…`;
  const padded = (text) => `${' '.repeat(300)}${text} ${'😀'.repeat(15_000)}`;
  for (const [extra, shown] of [[{ reason: 'r'.repeat(256), setBy: 's'.repeat(96) }, { reason: 'r'.repeat(256), source: `${'s'.repeat(96)} (device)` }],
    [{ reason: padded('Battery fault') }, { reason: long('Battery fault', 256), source: 'device owner (device)' }],
    [{ setBy: padded('device owner') }, { reason: 'Battery fault', source: `${long('device owner', 96)} (device)` }]]) for (const tool of ['load', 'forge']) {
    const [peers, text] = [WORKERS.slice(1), record([hold('worker-a', 'full', extra)])];
    assert.deepEqual(rowOf(checkOutput(fixture, tool, text, 0, peers, Array(2).fill({ ranked: peers })), 'worker-a').hold, { kind: 'full', ...shown }, tool);
  }
});
// One valid hold comes first, and then many entries that name only a host.
const crowd = (count, name, extra = {}) => wrap(`{"version":1,"holds":[${[JSON.stringify(hold('worker-a', 'full', extra)),
  ...Array.from({ length: count }, (_, index) => `{"host":"${name(index)}"}`)]}]}`);
const many = (count) => Array.from({ length: count }, (_, index) => `a${index.toString(36)}`);
test('output limit: placement fits thousands of held hosts and an empty pool', {}, ({ home, run, contacted }) => {
  save(home, FLEET, { hosts: listed(many(2900)) }); save(home, ROUTING, { pool: [] });
  sync(home, crowd(2900, (index) => many(2900)[index]));
  const [id, target] = ['fixture', { role: 'axstack-scout', model: 'model', options: {}, runtimeMode: 'auto' }];
  const work = { actor: 'driver', grantVerified: true, remoteAllowed: true, target, runtime: 'standard', heavyCpu: false, unattended: false,
    additionalClasses: [], writerLabs: [], scope: { parentThreadId: id, grantId: id, briefDigest: sha(id),
      repo: 'git.example/owner/repo', base: COMMIT, requiredHead: COMMIT, ref: 'refs/heads/main', dependencies: [], paths: [] } };
  const evidence = { schemaVersion: 1, local: { host: thisHost, environmentId: id, projectId: id, checkoutPath: '/checkout' }, work, routes: [] };
  const { status, stdout } = run('load', '--json', '--placement-evidence', save(home, 'evidence.json', evidence));
  const { hosts, holds, placement, warnings } = JSON.parse(stdout);
  assert.deepEqual([status, contacted(), holds.state, placement.routes, warnings.at(-1)],
    [2, [], 'valid', [], `${placement.excluded.length} of 2900 exclusions`]);
  assert.ok(Buffer.byteLength(stdout) <= 256 * 1024 && hosts.length && holds.hosts.length && placement.excluded.length);
  const tight = formatJsonReport({ generatedAt: iso(0), coverage: 'partial', hosts: [], recommendation: null, noHeadroom: 'this machine is fully held',
    warnings: [], holds: { state: 'valid', record: null, syncedAt: iso(0), hosts: [shown('worker-a', 'full')], offerable: many(2900) } }, 1024);
  assert.ok(Buffer.byteLength(tight) <= 1024 && JSON.parse(tight).noHeadroom === 'this machine is fully held');
});
test('invalid readings: one bad peer never hides the holds or the other hosts', { holds: [hold('worker-a')] }, async ({ home, report }) => {
  const check = ({ hosts, recommendation }, label, [winner, badHost, err] = ['worker-b', 'worker-c', 'invalid load probe readings']) => {
    const [held, good, bad] = ['worker-a', winner, badHost].map((host) => rowOf({ hosts }, host));
    assert.deepEqual([recommendation?.host, good.rank, held.probe, held.hold.kind, bad.probe, bad.reachable, bad.eligible && bad.headroom, bad.error],
      [winner, 1, 'held', 'full', 'ssh', false, false, err], label);
  };
  const huge = '9'.repeat(310); // Number() turns this into Infinity.
  const [psiErr, diskErr] = ['probe output has invalid I/O PSI line', 'probe output has invalid disk snapshot'];
  save(home, 'hook', 'if [ "$2" = worker-b ]; then command -p cat "$HOME/bad"; exit; fi');
  for (const [from, to, err = 'invalid load probe readings'] of [
    ['100.00 50.00\n8 0 sda 0', `100.00 50.00\n8 0 sda ${huge}`, diskErr], ['101.00 50.00', `${huge} 50.00`, diskErr],
    ['full avg10=0 avg60=0 avg300=0 total=0', 'some avg10=-1.00 avg60=0.00 avg300=0.00', psiErr],
    ['\n4\n', `\n${huge}\n`], ['0.50', huge], ['16777216', huge], ['16777216', '0'], ['12582912', huge],
    ['12582912', '33554432'], ['16777216', '9007199254740991'], ['avg300=0', 'avg300=101.00', psiErr],
    ['avg10=0', `avg10=${huge}`, psiErr], ['101.00 50.00\n8 0 sda 0', `101.00 50.00\n8 0 sda ${huge}`, diskErr]]) {
    save(home, 'bad', `${probe.replace(from, to)}\n`);
    for (const tool of ['load', 'forge']) check(report(tool, 0), `${tool} ${from}`, ['worker-c', 'worker-b', err]);
  }
  save(home, 'bad', `${probe.slice(0, probe.indexOf('\n---IO---'))}\n`);
  for (const tool of ['load', 'forge']) { const res = report(tool, 0); const peer = rowOf(res, 'worker-b'); assert.deepEqual([res.recommendation?.host, peer.reachable, peer.diskIops, peer.ioPsi], ['worker-b', true, null, null], `${tool} no IO`); }
  for (const { rankHosts } of await Promise.all([import(tools.load.replace('load', 'ranking')), import(tools.forge)])) for (const change of [
    { cpus: Infinity }, { cpus: 1.5 }, { cpus: 0 }, { load: [Infinity, 0, 0] }, { load: [0, 0] }, { load: Array(3) }, { load: null },
    { memTotalBytes: Infinity }, { memTotalBytes: 0 }, { memTotalBytes: 2 ** 53 }, { memTotalBytes: 16 * 2 ** 30 + 0.5 },
    { memAvailableBytes: -1 }, { memAvailableBytes: 16 * 2 ** 30 + 1 }, { memAvailableBytes: 12 * 2 ** 30 + 0.5 },
    { diskIops: Infinity }, { diskIops: -1 }, { diskIops: NaN }, { ioPsi: [Infinity, 0, 0] }, { ioPsi: [0, 0, 101] }, { ioPsi: Array(3) }]) {
    const input = capacity(read(home)); input.samples['worker-c'] = { ...input.samples['worker-c'], ...change };
    check(rankHosts(input), JSON.stringify(change));
  }
});
for (const tool of ['load', 'forge']) {
  const [open, all] = [['worker-b', 'worker-c', 'worker-d'], ['e', 'worker-b', 'worker-c', 'worker-d']];
  const options = { hosts: ['worker-a', ...open, 'e'] };
  test(`output limit: ${tool} counts a repeated hold warning once`, options, (fixture) => {
    const { holds, warnings } = checkOutput(fixture, tool, crowd(4400, () => 'e'), 0, open, Array(2).fill({ ranked: open }));
    assert.deepEqual([holds.state, holds.hosts[0], names(holds.hosts), warnings.filter((line) => /^e /.test(line))], ['valid', shown('worker-a', 'full'), ['worker-a', 'e'], ['e counts as fully held because its hold entry is invalid (4400 times)']]);
  });
  test(`output limit: ${tool} cuts long probe errors`, options, (fixture) => {
    save(fixture.home, 'hook', "command -p head -c 33000 /dev/zero | command -p tr '\\0' x >&2; exit 255");
    // Only the planned rules replace the old ranking when no host is readable.
    const report = checkOutput(fixture, tool, record([hold('worker-a')]), 2, all, [null, { ranked: [] }]);
    assert.partialDeepStrictEqual(rowOf(report, 'worker-a'), { probe: 'held', hold: { kind: 'full' } });
    for (const host of all) assert.equal(rowOf(report, host).error, `exit 255: ${'x'.repeat(255)}…`);
  });
  test(`output limit: ${tool} keeps every hold of a long record`, { hosts: [thisHost] }, (fixture) => {
    const { holds, warnings, recommendation } = checkOutput(fixture, tool, record(Array.from({ length: 201 }, (_, index) => hold(`retired-${index}`))), 0, [], Array(2).fill({ ranked: [thisHost] }), 256);
    assert.deepEqual([holds.state, holds.hosts.length, warnings.length, recommendation.host, read(fixture.home).hosts.length], ['valid', 201, 25, thisHost, 201]);
  });
  const crew = [thisHost, ...Array.from({ length: 63 }, (_, index) => `worker-${index}`)];
  test(`output limit: ${tool} shortens long reasons but shows every hold`, { hosts: crew }, (fixture) => {
    const report = checkOutput(fixture, tool, record(crew.map((host) => hold(host, 'full', { reason: '😀'.repeat(195) }))), 2, [], Array(2).fill({ ranked: [] }), 256);
    assert.deepEqual([names(report.hosts).sort(), names(report.holds.hosts)], [crew.toSorted(), crew]);
    for (const { kind, reason, source } of [...report.hosts.map((row) => row.hold), ...report.holds.hosts]) assert.match(`${kind} ${reason} ${source}`, /^full 😀+…? device owner \(device\)$/u);
  });
  test(`output limit: ${tool} omits only holds of unlisted hosts`, options, (fixture) => {
    const { holds, warnings } = checkOutput(fixture, tool, crowd(3500, (index) => (index === 3499 ? 'e' : `a${index.toString(36)}`)), 0, open, Array(2).fill({ ranked: open }), 256);
    assert.deepEqual([holds.state, holds.offerable, holds.hosts[0], holds.hosts.at(-1).host, read(fixture.home).hosts.length], ['valid', open, shown('worker-a', 'full'), 'e', 3501]);
    assert.match(warnings[0], /^omitted to fit: \d+ unlisted holds, \d+ warnings/);
  });
  test(`output limit: ${tool} keeps every row and hold of a manifest that fits`, { hosts: many(640) }, (fixture) => {
    const text = crowd(640, (index) => many(640)[index], { reviewAt: iso(-1) });
    const { hosts, holds, warnings } = checkOutput(fixture, tool, text, 2, [], [null, { ranked: [] }], 256, iso(-31 * MINUTE));
    assert.deepEqual([names(hosts), names(holds.hosts)], [many(640), ['worker-a', ...many(640)]]);
    assert.ok(warnings.includes('the last context sync was 31 minutes ago') && warnings.includes('a hold on worker-a is past its review date'), warnings.join('\n'));
  });
  test(`output limit: ${tool} keeps safety warnings complete when compressing 860 held hosts`, { hosts: many(860) }, (fixture) => {
    const text = crowd(860, (index) => many(860)[index], { reviewAt: iso(-1) });
    const { warnings } = checkOutput(fixture, tool, text, 2, [], [null, { ranked: [] }], 256, iso(-31 * MINUTE));
    assert.ok(warnings.includes('the last context sync was 31 minutes ago') && warnings.includes('a hold on worker-a is past its review date'), warnings.join('\n'));
  });
  test(`output limit: ${tool} fits a manifest of thousands of held hosts`, {}, (fixture) => {
    const pool = [thisHost, ...many(2900)];
    save(fixture.home, FLEET, { hosts: listed(pool) }); save(fixture.home, ROUTING, { pool });
    for (const [last, status, ranked] of [['retired', 0, [thisHost]], [thisHost, 2, []]]) {
      const text = crowd(2901, (index) => pool[index + 1] ?? last);
      const { hosts, holds, warnings } = checkOutput(fixture, tool, text, status, [], Array(2).fill({ ranked }), 256);
      assert.deepEqual([hosts[0].host, holds.state, holds.offerable, warnings[0]], [thisHost, 'valid', ranked, `${hosts.length} of 2901 rows shown`]);
    }
  });
}
