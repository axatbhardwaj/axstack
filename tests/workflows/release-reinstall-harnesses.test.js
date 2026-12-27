import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { harnessLocations } from '../../src/locations.js';
import { makeTempRoot } from '../installer/helpers.js';

const TEST_TIMEOUT_MS = 180_000;
const root = import.meta.dir + '/../..';
const script = root + '/skills/axstack/workflows/release-reinstall-host.sh';
const { version } = await Bun.file(root + '/package.json').json();
const harnesses = harnessLocations().filter(({ harness }) => harness !== 'grok');

function fixture() {
  const home = makeTempRoot('axstack-reinstall-');
  const pkg = home + '/.local/share/axstack/releases/' + version + '/package';
  const bin = home + '/.local/bin';
  mkdirSync(bin, { recursive: true });
  for (const path of ['bin', 'src', 'skills', 'profiles', 'package.json']) {
    cpSync(root + '/' + path, pkg + '/' + path, { recursive: true });
  }
  symlinkSync(process.execPath, bin + '/bun');
  writeFileSync(bin + '/systemctl', `#!/bin/bash
case "$2" in is-active) echo active;; is-enabled) echo enabled;; esac
`, { mode: 0o755 });
  writeFileSync(bin + '/axstack', `#!/bin/bash
if [[ -n $fail && " $* " == *" --harness $fail "* ]]; then exit 23; fi
exec bun "$pkg/bin/axstack.js" "$@"
`, { mode: 0o755 });
  const reinstall = `set -e
for harness in claude codex; do
  axstack install --preset mixed --harness "$harness" --yes
done`;
  function run(args, fail = '') {
    const env = { HOME: home, PATH: bin + ':/usr/bin:/bin', pkg, reinstall, fail };
    const result = Bun.spawnSync(args, { env, cwd: home });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString() + result.stdout.toString());
    return result.stdout.toString().trim();
  }
  const install = (name) => run(['axstack', 'install', '--preset', 'mixed', '--harness', name, '--yes']);
  const host = (action, fail = '') => run(['bash', script, action, 'iobox', version], fail);
  const folders = Object.fromEntries(harnesses.map(({ harness, skillsDir }) => [harness, home + skillsDir.slice(1)]));
  return { home, pkg, install, host, folders, run };
}

const done = `AXSTACK done ${version} ${version} present active enabled active enabled absent n/a`;
for (const [name, file] of [
  ['antigravity', 'axstack/scripts/test-repository.js'],
  ['opencode', 'axstack-implement/SKILL.md'],
]) {
  test(`same-version reinstall repairs only stale ${name} content on iobox`, () => {
    const { pkg, install, host, folders } = fixture();
    const source = pkg + '/skills/' + file;
    const current = readFileSync(source);
    writeFileSync(source, 'old release');
    install(name);
    writeFileSync(source, current);
    for (const { harness } of harnesses) if (harness !== name) install(harness);
    const dir = folders[name];
    mkdirSync(dir + '/personal');
    writeFileSync(dir + '/personal/SKILL.md', 'mine');
    symlinkSync('personal', dir + '/alias');
    expect(host('probe')).toBe('AXSTACK pending');
    expect(host('apply', name)).toBe('AXSTACK failure install 23');
    expect(host('apply')).toBe(done);
    expect(readFileSync(dir + '/' + file)).toEqual(current);
    expect(host('probe')).toBe(done);
    expect(readFileSync(dir + '/personal/SKILL.md', 'utf8')).toBe('mine');
    expect(readlinkSync(dir + '/alias')).toBe('personal');
  }, TEST_TIMEOUT_MS);
}

test('probe checks every default harness, generated roles and regular files without overwriting edits', () => {
  const { pkg, install, host, folders } = fixture();
  for (const { harness } of harnesses) install(harness);
  expect(host('probe')).toBe(done);
  for (const dir of Object.values(folders)) {
    const roles = dir + '/axstack/roles.json';
    const original = readFileSync(roles);
    writeFileSync(roles, '{}');
    expect(host('probe')).toBe('AXSTACK pending');
    writeFileSync(roles, original);
  }
  // An arbitrary future skill must also be checked without a name allowlist.
  for (const dir of [pkg + '/skills', ...Object.values(folders)]) {
    mkdirSync(dir + '/future-example');
    writeFileSync(dir + '/future-example/SKILL.md', '# Future skill');
  }
  expect(host('probe')).toBe(done);
  const future = folders.codex + '/future-example/SKILL.md';
  writeFileSync(future, 'stale');
  expect(host('probe')).toBe('AXSTACK pending');
  writeFileSync(future, '# Future skill');
  const file = '/axstack/references/t3-runtime.md';
  const target = folders.antigravity + file;
  unlinkSync(target);
  symlinkSync(pkg + '/skills' + file, target);
  expect(host('probe')).toBe('AXSTACK pending');
  unlinkSync(target);
  expect(host('probe')).toBe('AXSTACK pending');
  expect(host('apply')).toBe(done);
  expect(host('probe')).toBe(done);
  writeFileSync(target, 'local edit');
  expect(host('apply')).toStartWith('AXSTACK mismatch ');
  expect(readFileSync(target, 'utf8')).toBe('local edit');
}, TEST_TIMEOUT_MS);

test('axat-vps follows the global Bun command declared by the installed package', async () => {
  const { home, pkg, install, folders, run } = fixture();
  for (const { harness } of harnesses) install(harness);
  const modules = home + '/.bun/install/global/node_modules';
  const global = home + '/.bun/bin/axstack';
  mkdirSync(modules, { recursive: true });
  mkdirSync(home + '/.bun/bin');
  cpSync(pkg, modules + '/axstack', { recursive: true });
  const { bin } = await Bun.file(modules + '/axstack/package.json').json();
  symlinkSync(modules + '/axstack/' + bin.axstack, global);
  unlinkSync(home + '/.local/bin/axstack');
  symlinkSync(global, home + '/.local/bin/axstack');

  const probe = () => run(['bash', script, 'probe', 'axat-vps', version, process.execPath]);
  expect(probe()).toBe(done.replace('n/a', version));
  writeFileSync(folders.antigravity + '/axstack-implement/SKILL.md', 'stale');
  expect(probe()).toBe('AXSTACK pending');
}, TEST_TIMEOUT_MS);

test('identical edits to every role snapshot stay visible after apply', () => {
  const { install, folders, host } = fixture();
  for (const { harness } of harnesses) install(harness);
  const copies = Object.values(folders).map(dir => dir + '/axstack/roles.json');
  const snapshot = JSON.parse(readFileSync(copies[0], 'utf8'));
  snapshot.roles.reverse();
  const edit = JSON.stringify(snapshot, null, 2) + '\n';
  for (const path of copies) writeFileSync(path, edit);
  expect(host('probe')).toBe('AXSTACK pending');
  expect(host('apply')).toStartWith('AXSTACK mismatch ');
  for (const path of copies) expect(readFileSync(path, 'utf8')).toBe(edit);
}, TEST_TIMEOUT_MS);

test('axat-vps apply installs four harnesses and follows a newly declared command', () => {
  const { home, pkg, run, folders } = fixture();
  const bin = home + '/.local/bin';
  const global = home + '/.bun/install/global/node_modules/axstack';
  const cli = home + '/.bun/bin/axstack';
  mkdirSync(home + '/.bun/bin', { recursive: true });
  cpSync(pkg, global, { recursive: true });
  const manifest = JSON.parse(readFileSync(pkg + '/package.json', 'utf8'));
  const previous = manifest.bin.axstack;
  symlinkSync(global + '/' + previous, cli);
  manifest.bin.axstack = 'bin/new-command.js';
  cpSync(pkg + '/' + previous, pkg + '/' + manifest.bin.axstack);
  writeFileSync(pkg + '/package.json', JSON.stringify(manifest));
  const pack = () => run(['tar', '-czf', home + '/release.tgz', '-C', pkg + '/..', 'package']);
  pack();
  writeFileSync(bin + '/npm', `#!/bin/bash
case $1 in
  pack) cp "$HOME/release.tgz" axstack-${version}.tgz ;;
  view) printf sha512-; openssl dgst -sha512 -binary "$HOME/release.tgz" | base64 -w0 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  writeFileSync(bin + '/global-bun', `#!/bin/bash
set -e
if [[ $1 == add ]]; then
  cp -R "$pkg/." "${global}/"
  ln -sfn "${global}/bin/new-command.js" "${cli}"
  exit 0
fi
if [[ $2 == install ]]; then
  [[ ! -v CLAUDE_CONFIG_DIR ]]
  echo "$6" >> "$HOME/installs"
fi
exec bun "$@"
`, { mode: 0o755 });
  const invoke = action => run(['env', 'CLAUDE_CONFIG_DIR=' + home + '/shadow',
    'bash', script, action, 'axat-vps', version, bin + '/global-bun']);
  expect(invoke('apply')).toBe(done.replace('n/a', version));
  expect(readFileSync(home + '/installs', 'utf8').trim().split('\n').sort()).toEqual(Object.keys(folders).sort());
  expect(readlinkSync(bin + '/axstack')).toBe(cli);
  expect(readlinkSync(cli)).toBe(global + '/' + manifest.bin.axstack);
  expect(invoke('probe')).toBe(done.replace('n/a', version));

  // Force another install whose global manifest omits the command.
  unlinkSync(folders.antigravity + '/axstack-implement/SKILL.md');
  delete manifest.bin.axstack;
  writeFileSync(pkg + '/package.json', JSON.stringify(manifest));
  pack();
  expect(invoke('apply')).toBe('AXSTACK hold readback');
  expect(invoke('probe')).toBe('AXSTACK hold unknown');
}, TEST_TIMEOUT_MS);
