// Permanent package smoke: `bun pm pack` into temp output, packed members
// compared against the full source tree (no exclusions, no silent missing
// files, Bun auto-included docs accounted), executable entry, then a real
// install/update/uninstall cycle from the extracted bundle in a neutral cwd
// with node/npm absent from PATH.
//
// Source inventory is discovered dynamically: expectations derive from the
// extracted package (every skill asset byte-checked, every role id checked),
// never from hardcoded fixture names. The real packed-package cycle consumes
// its shipped assets without mutation. A separately labeled combined-like
// fixture package proves dynamic discovery independent of production assets.
import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from '../../src/posixpath.js';
import { RETIRED_SKILL_NAMES } from '../../src/installer.js';
import { docLinkIssues, publicDocPaths, relativeLinks } from '../workflows/public-docs.js';
import { BUN_BIN, makeTempRoot, runCli as runBunCli, writeFixtureBundle } from './helpers.js';

const ROOT = join(import.meta.dir, '../..');

// Independent expected list of the 16 principle skills (never imported from
// src/installer.js, so an omission there cannot hide from package checks).
const EXPECTED_PRINCIPLE_SKILLS = Object.freeze([
  'principle-observe-and-adjust',
  'principle-never-block-on-the-human',
  'principle-guard-the-context-window',
  'principle-candor-over-sycophancy',
  'principle-independent-requirements',
  'principle-smallest-adequate-change',
  'principle-exhaust-the-design-space',
  'principle-outcome-oriented-execution',
  'principle-boundary-and-type-discipline',
  'principle-model-the-domain',
  'principle-minimize-reader-load',
  'principle-test-behavior-not-implementation',
  'principle-visible-effects',
  'principle-independent-verification',
  'principle-attack-the-premise',
  'principle-crash-safe-and-isolated',
]);

const VALID_PRINCIPLE_DIR = /^principle-[a-z]+(?:-[a-z]+)*$/;

function assertPackedPrinciples(listing) {
  const legacyTenets = listing.filter((member) => member.startsWith('package/skills/axstack/references/tenets/'));
  if (legacyTenets.length > 0) {
    throw new Error(`legacy tenets still shipped: ${legacyTenets.join(', ')}`);
  }

  const found = new Set();
  for (const member of listing) {
    if (!member.startsWith('package/skills/')) continue;
    const rest = member.slice('package/skills/'.length);
    const slash = rest.indexOf('/');
    const top = slash === -1 ? rest : rest.slice(0, slash);
    if (!/^principle/i.test(top)) continue;
    if (!VALID_PRINCIPLE_DIR.test(top)) {
      throw new Error(`malformed principle folder name: ${top}`);
    }
    const inner = slash === -1 ? '' : rest.slice(slash + 1);
    if (inner !== 'SKILL.md') {
      throw new Error(`stray file inside principle folder ${top}: ${inner || '<none>'}`);
    }
    found.add(top);
  }

  const missing = EXPECTED_PRINCIPLE_SKILLS.filter((name) => !found.has(name));
  const extra = [...found].filter((name) => !EXPECTED_PRINCIPLE_SKILLS.includes(name)).sort();
  if (missing.length > 0 || extra.length > 0) {
    const parts = [];
    if (missing.length > 0) parts.push(`missing principles: ${missing.join(', ')}`);
    if (extra.length > 0) parts.push(`unexpected principles: ${extra.join(', ')}`);
    throw new Error(parts.join('; '));
  }
}

// Docs Bun packs automatically even when absent from `files` (verified:
// README.md + LICENSE land in the tarball unlisted).
const AUTO_INCLUDED_DOCS = ['README', 'README.md', 'LICENSE', 'LICENCE', 'LICENSE.md', 'CHANGELOG.md', 'NOTICE'];

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out.sort();
}

function run(cmd, args, { cwd, env } = {}) {
  const result = Bun.spawnSync([cmd, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    ...(cwd ? { cwd } : {}),
    ...(env ? { env } : {}),
    timeout: 120000,
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    out: result.stdout.toString() + result.stderr.toString(),
  };
}

function packDir(pkgDir, outDir) {
  const packed = run(BUN_BIN, ['pm', 'pack', '--destination', outDir], { cwd: pkgDir });
  expect(packed.exitCode).toBe(0);
  const tgz = walkFiles(outDir).find((f) => f.endsWith('.tgz'));
  expect(tgz).toBeDefined();
  return tgz;
}

function expectedMembers(pkgDir) {
  const expected = new Set();
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  for (const pattern of pkg.files) {
    const base = join(pkgDir, pattern.replace(/\/$/, ''));
    const files = existsSync(base) && statSync(base).isDirectory()
      ? walkFiles(base).map((file) => file.slice(pkgDir.length + 1))
      : [...new Bun.Glob(pattern).scanSync({ cwd: pkgDir, onlyFiles: true, dot: true })];
    if (!files.length) throw new Error(`package files entry matches no files: ${pattern}`);
    for (const file of files) expected.add(`package/${file}`);
  }
  expected.add('package/package.json');
  for (const doc of AUTO_INCLUDED_DOCS) {
    if (existsSync(join(pkgDir, doc))) expected.add(`package/${doc}`);
  }
  for (const member of expected) {
    const path = member.slice('package/'.length);
    if (!path.endsWith('.md')) continue;
    for (const href of relativeLinks(readFileSync(`${pkgDir}/${path}`, 'utf8'))) {
      const target = new URL(href, `file://${pkgDir}/${path}`);
      if (!target.pathname.endsWith('.md')) continue;
      const rel = decodeURIComponent(target.pathname).slice(pkgDir.length + 1);
      if (!expected.has(`package/${rel}`)) throw new Error(`${path}: linked doc is not shipped: ${href}`);
    }
  }
  return expected;
}

function tarMembers(tgz) {
  const listing = run('tar', ['-tzf', tgz]);
  expect(listing.exitCode).toBe(0);
  return listing.out.trim().split('\n').sort();
}

// PATH with node/npm absent (only bun): proves no hidden Node dependency.
function bunOnlyEnv(neutral) {
  const binDir = join(neutral, 'bin');
  mkdirSync(binDir, { recursive: true });
  if (!existsSync(join(binDir, 'bun'))) symlinkSync(BUN_BIN, join(binDir, 'bun'));
  return { PATH: binDir };
}

test('bun-only package fixtures do not reintroduce ambient config homes', () => {
  const neutral = makeTempRoot('axstack-package-env-');
  const probe = join(neutral, 'env.js');
  writeFileSync(probe, `console.log(JSON.stringify({
    claude: Bun.env.CLAUDE_CONFIG_DIR ?? null,
    codex: Bun.env.CODEX_HOME ?? null,
  }));`);
  const previous = {
    CLAUDE_CONFIG_DIR: Bun.env.CLAUDE_CONFIG_DIR,
    CODEX_HOME: Bun.env.CODEX_HOME,
  };
  try {
    Bun.env.CLAUDE_CONFIG_DIR = join(neutral, 'ambient-claude');
    Bun.env.CODEX_HOME = join(neutral, 'ambient-codex');
    const result = runBunCli(probe, [], { env: bunOnlyEnv(neutral), cwd: neutral });
    expect(JSON.parse(result.out)).toEqual({ claude: null, codex: null });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete Bun.env[key];
      else Bun.env[key] = value;
    }
  }
});

function skillAssets(pkgDir) {
  const skillsRoot = join(pkgDir, 'skills');
  const rels = [];
  for (const f of walkFiles(skillsRoot)) rels.push(f.slice(skillsRoot.length + 1));
  return rels;
}

function roleRecords(pkgDir, preset) {
  const payload = JSON.parse(
    readFileSync(join(pkgDir, 'profiles', 'presets', `${preset}.json`), 'utf8'),
  );
  return payload.roles;
}

// Augment an installer-branch extract with a labeled fixture bundle. Both
// asset trees must be absent; a partially missing tree is malformed and
// fails loudly instead of silently falling back.
function ensureBundleAssets(pkgDir, label) {
  const hasSkills = existsSync(join(pkgDir, 'skills'));
  const hasProfiles = existsSync(join(pkgDir, 'profiles'));
  if (hasSkills && hasProfiles) return { augmented: false };
  if (hasSkills !== hasProfiles) {
    throw new Error(
      `incomplete bundle in package (${label}): skills present=${hasSkills}, profiles present=${hasProfiles}; refusing silent fallback`,
    );
  }
  const fixtureRoot = makeTempRoot('axstack-smoke-bundle-');
  const fixture = writeFixtureBundle(fixtureRoot);
  mkdirSync(join(pkgDir, 'skills'), { recursive: true });
  for (const f of walkFiles(join(fixture, 'skills'))) {
    const rel = f.slice(fixture.length + 1);
    const dest = join(pkgDir, rel);
    mkdirSync(join(dest.split('/').slice(0, -1).join('/')), { recursive: true });
    writeFileSync(dest, readFileSync(f));
  }
  for (const f of walkFiles(join(fixture, 'profiles'))) {
    const rel = f.slice(fixture.length + 1);
    const dest = join(pkgDir, rel);
    mkdirSync(join(dest.split('/').slice(0, -1).join('/')), { recursive: true });
    writeFileSync(dest, readFileSync(f));
  }
  return { augmented: true };
}

function fullCycle(pkgDir, neutral, label, preset) {
  const env = bunOnlyEnv(neutral);
  const cli = join(pkgDir, 'bin', 'axstack.js');
  const runPacked = (args, opts) => runBunCli(cli, args, { ...opts, env, cwd: neutral });
  const skillsDir = join(neutral, `${label}-skills`);
  const sentinel = join(neutral, `${label}-sentinel.txt`);
  writeFileSync(sentinel, 'unrelated\n');

  const allAssets = skillAssets(pkgDir);
  const retiredSet = new Set(RETIRED_SKILL_NAMES);
  const skippedAssets = allAssets.filter((path) =>
    path.startsWith('axstack/workflows/') || retiredSet.has(path.split('/')[0]));
  const rels = allAssets.filter((path) => !skippedAssets.includes(path));
  if (label.startsWith('root-')) {
    expect(rels).toContain('axstack-publish/SKILL.md');
    for (const name of EXPECTED_PRINCIPLE_SKILLS) {
      expect(rels).toContain(`${name}/SKILL.md`);
    }
  }
  expect(rels.length).toBeGreaterThan(0);
  expect(rels.filter((r) => r.endsWith('SKILL.md')).length).toBeGreaterThan(0);

  const installed = runPacked(['install', '--preset', preset, '--bundle', pkgDir, '--skills-dir', skillsDir]);
  expect(installed.ok).toBe(true);
  for (const rel of skippedAssets) expect(existsSync(join(skillsDir, rel))).toBe(false);
  const bundledRoles = roleRecords(pkgDir, preset);
  expect(bundledRoles.length).toBeGreaterThan(0);
  for (const rel of rels) {
    expect(readFileSync(join(skillsDir, rel), 'utf8')).toBe(readFileSync(join(pkgDir, 'skills', rel), 'utf8'));
  }
  expect(JSON.parse(readFileSync(join(skillsDir, 'axstack', 'roles.json'), 'utf8'))).toEqual({
    version: 1, preset, roles: bundledRoles,
  });
  const ownedFiles = JSON.parse(
    readFileSync(join(skillsDir, '.axstack-manifest.json'), 'utf8'),
  ).files;
  if (label.startsWith('root-')) {
    expect(ownedFiles['axstack-publish/SKILL.md']).toBeString();
    for (const name of EXPECTED_PRINCIPLE_SKILLS) {
      expect(ownedFiles[`${name}/SKILL.md`]).toBeString();
    }
  }
  expect(ownedFiles['axstack/roles.json']).toBeString();

  const again = runPacked(['install', '--preset', preset, '--bundle', pkgDir, '--skills-dir', skillsDir]);
  expect(again.ok).toBe(true);
  expect(again.out.toLowerCase()).toMatch(/no changes|idempotent|unchanged/);
  expect(readFileSync(sentinel, 'utf8')).toBe('unrelated\n');

  // User edits to every skill file survive reinstall and uninstall.
  for (const rel of rels) writeFileSync(join(skillsDir, rel), `# User edited ${rel}\n`);
  const reinstalled = runPacked(['install', '--preset', preset, '--bundle', pkgDir, '--skills-dir', skillsDir]);
  expect(reinstalled.ok).toBe(true);
  for (const rel of rels) {
    expect(readFileSync(join(skillsDir, rel), 'utf8')).toBe(`# User edited ${rel}\n`);
  }
  const uninstalled = runPacked(['uninstall', '--skills-dir', skillsDir]);
  expect(uninstalled.ok).toBe(true);
  for (const rel of rels) {
    expect(readFileSync(join(skillsDir, rel), 'utf8')).toBe(`# User edited ${rel}\n`);
  }
  expect(readFileSync(sentinel, 'utf8')).toBe('unrelated\n');

  // Pristine reinstall then full removal of every owned asset and role snapshot.
  for (const rel of rels) {
    writeFileSync(join(skillsDir, rel), readFileSync(join(pkgDir, 'skills', rel)));
  }
  const refreshed = runPacked(['install', '--preset', preset, '--bundle', pkgDir, '--skills-dir', skillsDir]);
  expect(refreshed.ok).toBe(true);
  const removed = runPacked(['uninstall', '--skills-dir', skillsDir]);
  expect(removed.ok).toBe(true);
  for (const rel of rels) expect(existsSync(join(skillsDir, rel))).toBe(false);
  expect(existsSync(join(skillsDir, 'axstack', 'roles.json'))).toBe(false);
}

test('tarball members match the full source tree with no silent omissions', () => {
  const outDir = join(makeTempRoot('axstack-pack-'), 'out');
  mkdirSync(outDir, { recursive: true });
  const tgz = packDir(ROOT, outDir);
  const listing = tarMembers(tgz);
  expect(listing.length).toBeGreaterThan(0);
  const expected = expectedMembers(ROOT);
  expect(listing).toContain('package/skills/axstack-publish/SKILL.md');
  for (const script of ['quota.js', 'quota-pick.js', 'dispatch.js', 'pr-gate.js', 'model-binding.js']) {
    expect(listing).toContain(`package/skills/axstack/scripts/${script}`);
  }
  expect(listing).toContain('package/profiles/presets/mixed.json');
  expect(listing).not.toContain('package/profiles/presets/codex-only.json');
  expect(listing).not.toContain('package/profiles/presets/claude-only.json');
  expect([...expected].filter((m) => !listing.includes(m))).toEqual([]);
  expect(listing.filter((m) => !expected.has(m))).toEqual([]);
  assertPackedPrinciples(listing);
  const shippedMarkdown = [...expected]
    .filter((member) => member.endsWith('.md') && member !== 'package/skills/axstack-anatomy/README.md')
    .map((member) => member.slice('package/'.length));
  expect(docLinkIssues(ROOT, shippedMarkdown)).toEqual([]);
  for (const asset of ['scripts/single-server.js', 'systemd/axstack-single-server.service', 'systemd/axstack-single-server.timer']) {
    expect(listing).toContain(`package/skills/axstack/${asset}`);
  }
});

test('packed principle check rejects missing, extra, malformed, stray, and legacy tenet members', () => {
  const valid = EXPECTED_PRINCIPLE_SKILLS.map((name) => `package/skills/${name}/SKILL.md`);
  expect(() => assertPackedPrinciples(valid)).not.toThrow();

  // All 16 missing.
  expect(() => assertPackedPrinciples(['package/skills/axstack-plan/SKILL.md'])).toThrow(/missing principles/);

  // One missing.
  expect(() => assertPackedPrinciples(valid.slice(1))).toThrow(/missing principles.*principle-observe-and-adjust/);

  // One extra valid-looking principle.
  expect(() => assertPackedPrinciples([...valid, 'package/skills/principle-extra/SKILL.md'])).toThrow(
    /unexpected principles.*principle-extra/,
  );

  // Malformed principle folder names.
  for (const bad of [
    'package/skills/principle/SKILL.md',
    'package/skills/principle-/SKILL.md',
    'package/skills/principles/SKILL.md',
    'package/skills/principle_bad/SKILL.md',
    'package/skills/principle-Bad/SKILL.md',
    'package/skills/principle-foo--bar/SKILL.md',
    'package/skills/principle-foo-/SKILL.md',
    'package/skills/principle-loose.md',
  ]) {
    expect(() => assertPackedPrinciples([...valid, bad]), bad).toThrow(/malformed principle folder name/);
  }

  // Stray files inside a principle folder.
  for (const stray of [
    'package/skills/principle-observe-and-adjust/notes.md',
    'package/skills/principle-observe-and-adjust/references/extra.md',
  ]) {
    expect(() => assertPackedPrinciples([...valid, stray]), stray).toThrow(/stray file inside principle folder/);
  }

  // Legacy tenets directory still shipped.
  expect(() => assertPackedPrinciples([
    ...valid,
    'package/skills/axstack/references/tenets/observe-and-adjust.md',
  ])).toThrow(/legacy tenets still shipped/);
});

test('package ships every public doc and excludes historical baselines', () => {
  const members = expectedMembers(ROOT);
  for (const path of publicDocPaths(ROOT)) expect(members.has(`package/${path}`), path).toBe(true);
  expect([...members].some((path) => /^package\/docs\/(?:specs|plans)\//.test(path))).toBe(false);
});

test('package inventory expands globs without recursive doc inclusion or silent misses', () => {
  const dir = makeTempRoot('docs-package-');
  mkdirSync(`${dir}/docs/specs`, { recursive: true });
  writeFileSync(`${dir}/docs/guide.md`, '# Guide');
  writeFileSync(`${dir}/docs/specs/old.md`, '# Historical');
  writeFileSync(`${dir}/package.json`, JSON.stringify({ files: ['docs/*.md'] }));
  expect([...expectedMembers(dir)].sort()).toEqual(['package/docs/guide.md', 'package/package.json']);
  writeFileSync(`${dir}/package.json`, JSON.stringify({ files: ['docs/missing-*.md'] }));
  expect(() => expectedMembers(dir)).toThrow(/matches no files/);
});

test('package inventory rejects a linked document omitted from shipped files', () => {
  const dir = makeTempRoot('docs-unshipped-');
  mkdirSync(`${dir}/docs`, { recursive: true });
  writeFileSync(`${dir}/README.md`, '[start](docs/start.md)');
  writeFileSync(`${dir}/docs/start.md`, '[next](next.md#task)');
  writeFileSync(`${dir}/docs/next.md`, '# Task');
  writeFileSync(`${dir}/package.json`, JSON.stringify({ files: ['docs/start.md'] }));
  expect(() => expectedMembers(dir)).toThrow(/linked doc is not shipped/);
});

test('Bun dry runs ship linked docs without historical baselines', () => {
  const bun = run(BUN_BIN, ['pm', 'pack', '--dry-run'], { cwd: ROOT });
  expect(bun.exitCode, bun.out).toBe(0);
  const listing = [...bun.out.matchAll(/^packed \S+ (.+)$/gm)].map(([, path]) => path);
  const docs = [...expectedMembers(ROOT)].filter((path) => path.endsWith('.md'))
    .map((path) => path.slice('package/'.length));
  for (const doc of docs) expect(listing, doc).toContain(doc);
  expect(listing.some((path) => /^docs\/(?:specs|plans)\//.test(path))).toBe(false);
});

test('published manifest carries the metadata an npm page needs', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  // Publishing is permanent, so pin the exact public identity rather than its
  // shape: a plausible-looking but wrong URL is the failure worth catching.
  const SLUG = 'axatbhardwaj/axstack';

  expect(manifest.repository).toEqual({
    type: 'git',
    url: `git+https://github.com/${SLUG}.git`,
  });
  expect(manifest.homepage).toBe(`https://github.com/${SLUG}#readme`);
  expect(manifest.bugs).toBe(`https://github.com/${SLUG}/issues`);
  expect(manifest.author).toBe('Axat Bhardwaj');
  expect(manifest.license).toBe('MIT');
  // Only `private: true` blocks publication; absent and false are publishable.
  expect(manifest.private, 'private must not be true').not.toBe(true);

  // Keywords carry discovery, so require the ones this package is actually
  // for rather than merely a non-empty list.
  expect(manifest.keywords).toContain('claude-code');
  expect(manifest.keywords).toContain('codex');
  expect(manifest.keywords).toContain('t3-code');
  expect(manifest.description).toMatch(/T3 Code/);
});

test('published manifest identity matches the repository it is published from', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const remote = Bun.spawnSync([ 'git', 'remote', 'get-url', 'origin' ], {
    cwd: ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (remote.exitCode !== 0) return; // no origin (archive export); the pinned check above still applies

  const slug = remote.stdout.toString().trim()
    .replace(/^git\+/, '')
    .replace(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/, '')
    .replace(/\.git$/, '');

  // Catches a repository rename or transfer that leaves the manifest stale.
  expect(manifest.repository.url, `origin is ${slug}`).toBe(`git+https://github.com/${slug}.git`);
  expect(manifest.homepage).toContain(slug);
  expect(manifest.bugs).toContain(slug);
});

test('CLI reports the release version', () => {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const result = runBunCli(join(ROOT, 'bin', 'axstack.js'), ['--version']);
  expect(result.out).toBe(`axstack ${version}\n`);
});

// The packed cycle runs six CLI processes over the full skill inventory.
test.each(['mixed'])(
  'packed CLI installs, updates, and uninstalls from a neutral cwd (%s)', (preset) => {
  const outDir = join(makeTempRoot('axstack-pack-'), 'out');
  mkdirSync(outDir, { recursive: true });
  const tgz = packDir(ROOT, outDir);
  const neutral = makeTempRoot('axstack-smoke-');
  const extractDir = join(neutral, 'extract');
  mkdirSync(extractDir, { recursive: true });
  expect(run('tar', ['-xzf', tgz, '-C', extractDir]).exitCode).toBe(0);
  const pkgDir = join(extractDir, 'package');

  expect(statSync(join(pkgDir, 'bin', 'axstack.js')).mode & 0o111).not.toBe(0);
  ensureBundleAssets(pkgDir, 'root-package');
  fullCycle(pkgDir, neutral, `root-${preset}`, preset);
}, 60_000);

test('partial asset tree fails loudly instead of augmenting', () => {
  // Deliberately partial fixture independent of the package branch: a fresh
  // temp dir holding skills-only must trip the guard. (Building it from the
  // real extract would silently pass on branches whose extract already ships
  // profiles, which is exactly the combined failure this guards against.)
  const pkgDir = makeTempRoot('axstack-partial-');
  mkdirSync(join(pkgDir, 'skills', 'axstack-demo'), { recursive: true });
  writeFileSync(join(pkgDir, 'skills', 'axstack-demo', 'SKILL.md'), '# Partial\n');
  expect(() => ensureBundleAssets(pkgDir, 'partial-package')).toThrow(/incomplete bundle/);
});

test('combined-like fixture package packs and cycles end to end', () => {
  // Mimics the integrated layout on this branch: several named skills with
  // nested assets, several profiles, plus README/LICENSE for the
  // auto-include check.
  const pkgDir = makeTempRoot('axstack-combined-');
  const pkg = {
    name: 'axstack-combined-fixture',
    version: '0.0.1',
    type: 'module',
    bin: { axstack: 'bin/axstack.js' },
    files: ['bin/', 'src/', 'skills/', 'profiles/'],
  };
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify(pkg, null, 2));
  for (const f of walkFiles(join(ROOT, 'bin'))) {
    mkdirSync(join(pkgDir, 'bin'), { recursive: true });
    writeFileSync(join(pkgDir, 'bin', f.slice(join(ROOT, 'bin').length + 1)), readFileSync(f));
  }
  for (const f of walkFiles(join(ROOT, 'src'))) {
    mkdirSync(join(pkgDir, 'src'), { recursive: true });
    writeFileSync(join(pkgDir, 'src', f.slice(join(ROOT, 'src').length + 1)), readFileSync(f));
  }
  const skillNames = ['axstack-plan', 'axstack-review', 'axstack-council'];
  for (const name of skillNames) {
    mkdirSync(join(pkgDir, 'skills', name, 'references'), { recursive: true });
    writeFileSync(join(pkgDir, 'skills', name, 'SKILL.md'), `# ${name}\n`);
    writeFileSync(join(pkgDir, 'skills', name, 'references', 'notes.md'), `# ${name} refs\n`);
  }
  mkdirSync(join(pkgDir, 'profiles', 'presets'), { recursive: true });
  writeFileSync(
    join(pkgDir, 'profiles', 'presets', 'mixed.json'),
    JSON.stringify({
      version: 1,
      roles: [
        { id: 'axstack-driver', name: 'Driver', provider: 'codex', modelClass: 'astra', model: 'gpt-6.3-astra', modeId: 'full-access', thinkingOptionId: 'high' },
        { id: 'axstack-reviewer', name: 'Reviewer', provider: 'claude', modelClass: 'opus', model: 'claude-opus-5-6', modeId: 'bypassPermissions', thinkingOptionId: 'high' },
      ],
    }),
  );
  writeFileSync(join(pkgDir, 'README.md'), '# Combined fixture\n');
  writeFileSync(join(pkgDir, 'LICENSE'), 'MIT fixture\n');

  const outDir = join(makeTempRoot('axstack-pack-'), 'out');
  mkdirSync(outDir, { recursive: true });
  const tgz = packDir(pkgDir, outDir);
  const listing = tarMembers(tgz);
  const expected = expectedMembers(pkgDir);
  expect([...expected].filter((m) => !listing.includes(m))).toEqual([]);
  expect(listing.filter((m) => !expected.has(m))).toEqual([]);
  // README/LICENSE ride along even though `files` omits them.
  expect(listing.includes('package/README.md')).toBe(true);
  expect(listing.includes('package/LICENSE')).toBe(true);
  // Every skill asset and the profile payload ship.
  for (const name of skillNames) {
    expect(listing.includes(`package/skills/${name}/SKILL.md`)).toBe(true);
    expect(listing.includes(`package/skills/${name}/references/notes.md`)).toBe(true);
  }
  expect(listing.includes('package/profiles/paseo.json')).toBe(false);
  expect(listing.includes('package/profiles/presets/mixed.json')).toBe(true);

  const neutral = makeTempRoot('axstack-combined-smoke-');
  const extractDir = join(neutral, 'extract');
  mkdirSync(extractDir, { recursive: true });
  expect(run('tar', ['-xzf', tgz, '-C', extractDir]).exitCode).toBe(0);
  const extracted = join(extractDir, 'package');
  expect(statSync(join(extracted, 'bin', 'axstack.js')).mode & 0o111).not.toBe(0);
  fullCycle(extracted, neutral, 'combined-mixed', 'mixed');
});

test('Bun runs the published CLI and subcommands from a global node_modules install', () => {
  const home = makeTempRoot('axstack-global-bin-');
  const pkg = join(home, 'node_modules', 'axstack');
  const tgz = packDir(ROOT, home);
  mkdirSync(pkg, { recursive: true });
  expect(run('tar', ['-xzf', tgz, '--strip-components=1', '-C', pkg]).exitCode).toBe(0);
  const cli = join(home, 'axstack');
  symlinkSync(join(pkg, 'bin', 'axstack.js'), cli);
  for (const [args, marker] of [
    [['--version'], 'axstack ' + JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version],
    [['dispatch', '--help'], 'axstack dispatch'],
    [['workflow', '--help'], 'workflow opt-in'],
  ]) {
    const result = run(BUN_BIN, [cli, ...args], { cwd: home, env: { ...Bun.env, HOME: home } });
    expect(result.exitCode, result.out).toBe(0);
    expect(result.stdout).toContain(marker);
  }
}, 30000);
