// Prior and current Axstack releases for upgrade and rollback acceptance.
// The prior release is materialized from pinned local Git history; a shallow
// checkout without that commit reports the gap instead of faking a release.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempRoot, runCli } from './helpers.js';

export const PRIOR = { version: '0.89.0', commit: 'ce26cce0c74e8d61c6e39b1a6be7252117f9e657' };
const REPO = join(import.meta.dir, '../..');
export const CURRENT = { dir: REPO, cli: join(REPO, 'bin/axstack.js') };

const git = (...args) => Bun.spawnSync(['git', '-C', REPO, ...args], { stdout: 'pipe', stderr: 'pipe' });

export function priorAvailable() {
  return git('cat-file', '-e', `${PRIOR.commit}^{commit}`).exitCode === 0;
}

// Extract only the installable release surfaces into a new, empty directory.
export function priorRelease() {
  const root = makeTempRoot('axstack-prior-release-');
  const tar = join(root, 'release.tar');
  const archived = git('archive', '--output', tar, PRIOR.commit, 'bin', 'src', 'skills', 'profiles', 'package.json');
  if (archived.exitCode !== 0) throw new Error(`git archive ${PRIOR.commit}: ${archived.stderr}`);
  const dir = join(root, 'release');
  mkdirSync(dir);
  const extracted = Bun.spawnSync(['tar', '-xf', tar, '-C', dir], { stdout: 'pipe', stderr: 'pipe' });
  if (extracted.exitCode !== 0) throw new Error(`tar: ${extracted.stderr}`);
  const { version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  if (version !== PRIOR.version) throw new Error(`prior release version ${version}, expected ${PRIOR.version}`);
  return { dir, cli: join(dir, 'bin/axstack.js') };
}

// One fixture home with one ordinary installed skills directory.
export function host() {
  const root = makeTempRoot('axstack-release-pair-');
  const home = join(root, 'home');
  mkdirSync(home);
  const skillsDir = join(home, '.agents/skills');
  const env = { env: { HOME: home } };
  const rolesPath = join(skillsDir, 'axstack/roles.json');
  const script = (name) => join(skillsDir, 'axstack/scripts', name);
  const save = (name, value) => {
    const path = join(root, name);
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    return path;
  };
  return {
    root, rolesPath, save,
    install: (release, preset) => runCli(release.cli, ['install', '--preset', preset, '--bundle', release.dir,
      '--skills-dir', skillsDir, '--instructions', join(home, 'AGENTS.md'), '--no-claude-settings', '--yes'], env),
    roles: () => readFileSync(rolesPath, 'utf8'),
    // Run an installed helper exactly as a driver would, from the installed tree.
    helper(name, args) {
      const result = Bun.spawnSync([process.execPath, script(name), ...args],
        { env: { ...process.env, HOME: home }, stdout: 'pipe', stderr: 'pipe' });
      return { status: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
    },
  };
}

// Saved T3 capabilities with the exact Antigravity Neon binding advertised.
export function capabilities() {
  const catalog = JSON.parse(readFileSync(join(REPO, 'tests/workflows/fixtures/t3-capabilities.json'), 'utf8'));
  catalog.providers.push({ providerInstanceId: 'antigravity', driverKind: 'antigravity', models: [
    { id: 'gemini-4-neon', options: [{ id: 'thought_level', options: [{ id: 'medium' }, { id: 'high' }] }] },
  ] });
  return catalog;
}
