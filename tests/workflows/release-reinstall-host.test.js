import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { installedRoleBytes } from '../../src/roles.js';
import { makeTempDir } from '../temp-dir.js';
import { IDENTITY, VERSION } from '../../skills/axstack/workflows/release-reinstall-runtime.mjs';

const ROOT = join(import.meta.dir, '../..');
const WORKFLOWS_DIR = join(ROOT, 'skills/axstack/workflows');
const HOST_SCRIPT = readFileSync(join(WORKFLOWS_DIR, 'release-reinstall-host.sh'), 'utf8');

function discoverPrincipleSkills(skillsRoot = join(ROOT, 'skills')) {
  const names = readdirSync(skillsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('principle-'))
    .map((entry) => entry.name)
    .sort();
  expect(names.length).toBeGreaterThan(0);
  return names;
}

const CORE_SKILLS = ['axstack-implement', 'axstack-plan', 'voa'];

const HOSTS = ['io', 'iobook', 'iobox', 'iosatellite', 'axat-vps'];
const ROOTS = ['.agents/skills', '.claude/skills', '.config/opencode/skills', '.gemini/config/skills'];

function writeFile(path, content, mode) {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  writeFileSync(path, content);
  if (mode !== undefined) chmodSync(path, mode);
}

function buildHostFixture({ host, version = '11.0.0', includePrinciples = true, installPrinciples = true }) {
  const home = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/ax-reinstall-${host}-`);
  const fakeBin = join(home, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });

  writeFile(
    join(fakeBin, 'systemctl'),
    '#!/usr/bin/env bash\ncase "$2" in\n  is-active) echo active; exit 0 ;;\n  is-enabled) echo enabled; exit 0 ;;\n  show) echo ""; exit 0 ;;\nesac\nexit 1\n',
    0o755,
  );
  symlinkSync(process.execPath, join(fakeBin, 'bun'));

  const packageDir = join(home, '.local/share/axstack/releases', version, 'package');
  writeFile(join(packageDir, 'package.json'), `${JSON.stringify({ name: 'axstack', version })}\n`);
  writeFile(join(packageDir, 'bin/axstack.js'), '#!/usr/bin/env bun\nconsole.log("ok");\n', 0o755);

  const roles = [{ id: 'fixture', version }];
  writeFile(join(packageDir, 'profiles/presets/mixed.json'), JSON.stringify({ version: 1, roles }));

  const skillFiles = new Map([['axstack/references/t3-runtime.md', '# T3 runtime\n']]);
  for (const name of CORE_SKILLS) skillFiles.set(`${name}/SKILL.md`, `# ${name} ${version}\n`);
  if (includePrinciples) {
    for (const name of discoverPrincipleSkills()) {
      skillFiles.set(`${name}/SKILL.md`, `---\nname: ${name}\n---\n# ${name} ${version}\n`);
    }
  }
  for (const [rel, body] of skillFiles) writeFile(join(packageDir, 'skills', rel), body);

  const localBin = join(home, '.local/bin');
  mkdirSync(localBin, { recursive: true });
  if (host === 'axat-vps') {
    const globalPkg = join(home, '.bun/install/global/node_modules/axstack');
    const globalEntry = join(globalPkg, 'bin/axstack-entry.js');
    const globalCli = join(home, '.bun/bin/axstack');
    writeFile(join(globalPkg, 'package.json'), `${JSON.stringify({ name: 'axstack', version, bin: { axstack: 'bin/axstack-entry.js' } })}\n`);
    writeFile(globalEntry, `#!/usr/bin/env bash\necho "axstack ${version}"\n`, 0o755);
    mkdirSync(join(home, '.bun/bin'), { recursive: true });
    symlinkSync(globalEntry, globalCli);
    symlinkSync(globalCli, join(localBin, 'axstack'));
  } else {
    writeFile(join(localBin, 'axstack'), `#!/usr/bin/env bash\necho "axstack ${version}"\n`, 0o755);
  }

  for (const rootRel of ROOTS) {
    writeFile(join(home, rootRel, 'axstack/roles.json'), installedRoleBytes('mixed', roles));
    for (const [rel, body] of skillFiles) {
      if (!installPrinciples && rel.startsWith('principle-')) continue;
      writeFile(join(home, rootRel, rel), body);
    }
  }
  return { home, fakeBin };
}

function runProbe({ home, fakeBin }, host, version = '11.0.0') {
  const args = ['-s', '--', 'probe', host, version, ...(host === 'axat-vps' ? [process.execPath] : [])];
  const result = Bun.spawnSync(['bash', ...args], {
    stdin: new TextEncoder().encode(HOST_SCRIPT),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { HOME: home, PATH: `${fakeBin}:/usr/bin:/bin`, LC_ALL: 'C' },
    timeout: 15_000,
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString().trim(),
  };
}

function extractEmbeddedHostScript(bundleText) {
  const match = bundleText.match(/\/\/ release-reinstall-host\.sh\nvar [A-Za-z0-9_$]+ = `((?:\\[\s\S]|[^`])*)`;/);
  if (!match) throw new Error('embedded release-reinstall-host.sh not found in bundle');
  return match[1].replace(/\\([\\`$])/g, '$1');
}

describe('release-reinstall-host.sh principle verification', () => {
  for (const host of HOSTS) {
    test(`${host}: complete match reports done and pre-principles package stays verifiable`, () => {
      const complete = buildHostFixture({ host, version: '11.0.0', includePrinciples: true, installPrinciples: true });
      const completeOut = runProbe(complete, host, '11.0.0');
      expect(completeOut.exitCode, completeOut.stderr).toBe(0);
      expect(completeOut.stdout).toBe(
        `AXSTACK done 11.0.0 11.0.0 present active enabled active enabled absent ${host === 'axat-vps' ? '11.0.0' : 'n/a'}`,
      );

      const legacy = buildHostFixture({ host, version: '10.2.1', includePrinciples: false, installPrinciples: false });
      const legacyOut = runProbe(legacy, host, '10.2.1');
      expect(legacyOut.exitCode, legacyOut.stderr).toBe(0);
      expect(legacyOut.stdout).toBe(
        `AXSTACK done 10.2.1 10.2.1 present active enabled active enabled absent ${host === 'axat-vps' ? '10.2.1' : 'n/a'}`,
      );
    });

    test(`${host}: missing all 16 principles prevents done receipt`, () => {
      const fixture = buildHostFixture({ host, version: '11.0.0', includePrinciples: true, installPrinciples: false });
      const out = runProbe(fixture, host, '11.0.0');
      expect(out.exitCode, out.stderr).toBe(0);
      expect(out.stdout).toBe('AXSTACK pending');
    });

    test(`${host}: missing, symlinked or edited principle in any single root prevents done and preserves edits`, () => {
      for (const rootRel of ROOTS) {
        const missingFixture = buildHostFixture({ host, version: '11.0.0', includePrinciples: true, installPrinciples: true });
        const rel = 'principle-attack-the-premise/SKILL.md';
        const target = join(missingFixture.home, rootRel, rel);
        rmSync(target);
        const missingOut = runProbe(missingFixture, host, '11.0.0');
        expect(missingOut.exitCode, `${host} ${rootRel} missing`).toBe(0);
        expect(missingOut.stdout, `${host} ${rootRel} missing`).toBe('AXSTACK pending');

        symlinkSync(join(missingFixture.home, '.local/share/axstack/releases/11.0.0/package/skills', rel), target);
        const linkedOut = runProbe(missingFixture, host);
        expect(linkedOut.exitCode, linkedOut.stderr).toBe(0);
        expect(linkedOut.stdout, `${host} ${rootRel} symlink`).toBe('AXSTACK pending');

        const editedFixture = buildHostFixture({ host, version: '11.0.0', includePrinciples: true, installPrinciples: true });
        const editedPath = join(editedFixture.home, rootRel, 'principle-observe-and-adjust/SKILL.md');
        writeFileSync(editedPath, '# User local edit\n');
        const editedOut = runProbe(editedFixture, host, '11.0.0');
        expect(editedOut.exitCode, `${host} ${rootRel} edited`).toBe(0);
        expect(editedOut.stdout, `${host} ${rootRel} edited`).toBe('AXSTACK pending');
        expect(readFileSync(editedPath, 'utf8')).toBe('# User local edit\n');
      }
    });
  }

  test('manual probe rejects malformed versions before looking up a release', () => {
    const fixture = buildHostFixture({ host: 'io' });
    expect(runProbe(fixture, 'io', 'invalid').stdout).toBe('AXSTACK hold unknown');
  });

  test('axat-vps accepts a different command declared by the global package', () => {
    const fixture = buildHostFixture({ host: 'axat-vps' });
    const pkg = join(fixture.home, '.bun/install/global/node_modules/axstack');
    const cli = join(fixture.home, '.bun/bin/axstack');
    const entry = 'bin/axstack.js';
    writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'axstack', version: '11.0.0', bin: { axstack: entry } }));
    writeFile(join(pkg, entry), '#!/bin/bash\necho axstack 11.0.0\n', 0o755);
    rmSync(cli);
    symlinkSync(join(pkg, entry), cli);
    expect(runProbe(fixture, 'axat-vps').stdout).toStartWith('AXSTACK done ');
  });

  test('axat-vps rejects absent or unsafe global command paths', () => {
    const fixture = buildHostFixture({ host: 'axat-vps' });
    const pkg = join(fixture.home, '.bun/install/global/node_modules/axstack');
    const entry = 'bin/axstack-entry.js';
    for (const axstack of [undefined, join(pkg, entry), 'bin/../' + entry, entry + '\n', 'missing']) {
      writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'axstack', version: '11.0.0', bin: { axstack } }));
      expect(runProbe(fixture, 'axat-vps').stdout).toBe('AXSTACK hold unknown');
    }
  });

  test('release reinstall workflow is bumped to v16 with pinned digest and embedded host script', () => {
    discoverPrincipleSkills();
    expect(VERSION).toBe(16);
    expect(IDENTITY).toBe('axstack-release-reinstall@16');

    const catalog = JSON.parse(readFileSync(join(WORKFLOWS_DIR, 'catalog.json'), 'utf8'));
    const digests = JSON.parse(readFileSync(join(WORKFLOWS_DIR, 'bundle-digests.json'), 'utf8'));
    expect(catalog['axstack-release-reinstall']).toEqual({ version: 16, registration: 'registry' });

    const bundlePath = join(WORKFLOWS_DIR, 'bundles/axstack-release-reinstall-v16.mjs');
    expect(existsSync(bundlePath)).toBe(true);
    expect(readdirSync(join(WORKFLOWS_DIR, 'bundles')).filter((name) => name.startsWith('axstack-release-reinstall-')))
      .toEqual(['axstack-release-reinstall-v16.mjs']);

    const bundleBytes = readFileSync(bundlePath);
    const actualDigest = new Bun.CryptoHasher('sha256').update(bundleBytes).digest('hex');
    expect(actualDigest).toBe(digests['axstack-release-reinstall@16']);
    const bundleText = bundleBytes.toString('utf8');
    expect(extractEmbeddedHostScript(bundleText)).toBe(HOST_SCRIPT);
  });
});
