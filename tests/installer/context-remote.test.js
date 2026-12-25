import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { contextFiles, PROFILE } from '../../src/context-files.js';
import { readHosts, withHosts } from '../../src/context-hosts.js';
import { readModules } from '../../src/context-modules.js';
import { parseContextProfile } from '../../src/context-profile.js';
import { fetchContextProfile, resolveContextRevision } from '../../src/context-remote.js';
import { BINDING_PATH } from '../../src/repo-binding.js';
import {
  contextGhFixture, contextRecord, contextRevision, coreText, hostText, moduleText, writeContextBinding,
} from './context-gh-fixture.js';
import { makeTempRoot, tempDir } from './helpers.js';

let home;
beforeEach(() => { home = makeTempRoot('axstack-context-remote-'); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

test('sync accepts only the closed source name grammar', () => {
  const sources = new Map([
    ['core.md', 'Context rules.\n'],
    ['modules/real-name.md', moduleText],
  ]);
  expect(parseContextProfile(sources).modules[0].name).toBe('real-name.md');
  sources.set('modules/legacy_name.md', moduleText);
  expect(() => parseContextProfile(sources)).toThrow('unsafe context input');

  const local = `${home}/${PROFILE}/modules`;
  mkdirSync(local, { recursive: true });
  writeFileSync(`${local}/legacy_name.md`, moduleText);
  expect(readModules(contextFiles(home)).map(entry => entry.name)).toEqual(['legacy_name.md']);
});

test('sync and local reads order host cards by stem for rendering', () => {
  const sources = new Map([
    ['core.md', coreText],
    ['hosts/io-lab.md', hostText.replace('host: io', 'host: io-lab')],
    ['hosts/io.md', hostText],
  ]);
  mkdirSync(`${home}/${PROFILE}/hosts`, { recursive: true });
  for (const [path, text] of sources) writeFileSync(`${home}/${PROFILE}/${path}`, text);

  const localHosts = readHosts(contextFiles(home));
  const profile = parseContextProfile(sources);
  const localRender = withHosts(coreText, { hosts: localHosts, hostname: 'io' });
  const sourceRender = withHosts(profile.core, { hosts: profile.hosts, hostname: 'io' });
  expect(localHosts.map(card => card.host)).toEqual(['io', 'io-lab']);
  expect({ hosts: profile.hosts, render: sourceRender }).toEqual({ hosts: localHosts, render: localRender });
});

test('doctor can resolve main or a full historical SHA without reading the tree', () => {
  const { repo, requests, run, addRevision, commit, replies } = contextGhFixture(home);
  const old = '2'.repeat(40);
  const historical = addRevision(old, new Map([['core.md', 'Previous rules.\n']]));
  expect(resolveContextRevision({ home, run })).toEqual({
    revision: contextRevision, tree: commit.commit.tree.sha, record: contextRecord,
  });
  expect(resolveContextRevision({ home, run, revision: old })).toEqual({
    revision: old, tree: historical.commit.tree.sha, record: contextRecord,
  });
  expect(requests.map(args => args[2])).toEqual([repo, `${repo}/commits/main`, repo, `${repo}/commits/${old}`]);
  for (const revision of ['main', '../../main', '-h', old.slice(1), `${old}\n`, 'A'.repeat(40), null]) {
    expect(resolveContextRevision({ home, run, revision }).hold).toContain('full lowercase commit SHA');
  }
  expect(requests).toHaveLength(4);
  replies.set(`${repo}/commits/${old}`, commit);
  expect(resolveContextRevision({ home, run, revision: old }).hold).toContain('invalid context commit');
  replies.set(`${repo}/commits/main`, { sha: contextRevision, commit: { tree: { sha: 'wrong' } } });
  expect(resolveContextRevision({ home, run }).hold).toContain('invalid context commit');
});

test('fetch stays pinned to the resolved tree and returns exact PROFILE-relative text', () => {
  const legacy = '\uFEFFOriginal rules.\r\n';
  const expected = new Map([
    ['core.md', coreText], ['hosts/io.md', hostText], ['legacy.md', legacy], ['modules/run-checks.md', moduleText],
  ]);
  const fixture = contextGhFixture(home, expected);
  const { repo, requests, run, addRevision } = fixture;
  const binding = readFileSync(`${home}/${BINDING_PATH}`, 'utf8');
  const resolved = resolveContextRevision({ home, run });
  addRevision('2'.repeat(40), new Map([['core.md', 'New main.\n']]), { main: true });
  const result = fetchContextProfile({ home, run, resolved });
  expect(result.sources).toEqual(expected);
  expect(result.profile.core).toBe(coreText);
  expect(result.profile.legacy).toBe(legacy);
  expect(result.profile.hosts.map(card => card.host)).toEqual(['io']);
  expect(result.profile.modules.map(entry => entry.name)).toEqual(['run-checks.md']);
  const endpoints = requests.map(args => args[2]);
  expect(endpoints.slice(0, 4)).toEqual([repo, `${repo}/commits/main`, repo, `${repo}/git/trees/${resolved.tree}`]);
  // The repository is verified before every read and once more before the new commit is accepted.
  expect(endpoints.filter((_, index) => index % 2 === 0)).toEqual(Array(9).fill(repo));
  expect(endpoints.filter(endpoint => endpoint.includes('/git/trees/'))).toHaveLength(3);
  expect(endpoints.filter(endpoint => endpoint.includes('/git/blobs/'))).toHaveLength(4);
  expect(readdirSync(home)).toEqual(['.local']);
  expect(readdirSync(`${home}/.local/state/axstack`)).toEqual(['repos.json']);
  expect(readFileSync(`${home}/${BINDING_PATH}`, 'utf8')).toBe(binding);
});

test('the executable fake gh works through the default runner', () => {
  const { installGh, repo } = contextGhFixture(home, new Map([['core.md', coreText]]));
  const bin = `${home}/bin`;
  const log = `${home}/gh.log`;
  installGh(bin, log);
  const reader = new URL('../../src/context-remote.js', import.meta.url).href;
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { fetchContextProfile, resolveContextRevision } from ${JSON.stringify(reader)};
    const home = Bun.env.HOME;
    const resolved = resolveContextRevision({ home });
    if ('hold' in resolved) throw new Error(resolved.hold);
    const result = fetchContextProfile({ home, resolved });
    if ('hold' in result) throw new Error(result.hold);
    console.log(JSON.stringify([...result.sources]));
  `], { env: { PATH: bin, HOME: home, TMPDIR: tempDir() }, timeout: 5000 });
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toEqual([['core.md', coreText]]);
  expect(readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)[1])).toEqual([
    repo, `${repo}/commits/main`, repo, expect.stringContaining('/git/trees/'),
    repo, expect.stringContaining('/git/blobs/'), repo,
  ]);
});

test('Git executable mode still describes a regular source blob', () => {
  const { run, addRevision } = contextGhFixture(home);
  addRevision('2'.repeat(40), new Map([['core.md', coreText]]), { main: true, executable: ['core.md'] });
  const resolved = resolveContextRevision({ home, run });
  expect(fetchContextProfile({ home, run, resolved })).toMatchObject({
    sources: new Map([['core.md', coreText]]),
    profile: { core: coreText, legacy: null, modules: [], hosts: null },
  });
});

test('an absent local binding holds before making requests', () => {
  const { requests, run } = contextGhFixture(home);
  rmSync(`${home}/${BINDING_PATH}`);
  expect(resolveContextRevision({ home, run }).hold).toContain('axstack bind --context');
  expect(requests).toEqual([]);
});

test.each([
  { id: 901 }, { owner: { id: 902 } }, { full_name: 'fixture-owner/other' }, { private: false }, { fork: true },
])('a live repository identity mismatch holds before the commit read (%j)', change => {
  const { repo, requests, run, replies } = contextGhFixture(home);
  Object.assign(replies.get(repo), change);
  expect(resolveContextRevision({ home, run }).hold).toContain('does not match its binding');
  expect(requests.map(args => args[2])).toEqual([repo]);
});

test('identity drift between blobs prevents a second blob read', () => {
  const { repo, requests, run, replies } = contextGhFixture(home);
  const resolved = resolveContextRevision({ home, run });
  const result = fetchContextProfile({ home, resolved, run(args) {
    const response = run(args);
    if (args[2].includes('/git/blobs/')) replies.get(repo).id += 1;
    return response;
  } });
  expect(result.hold).toContain('does not match its binding');
  const endpoints = requests.map(args => args[2]);
  expect(endpoints.filter(endpoint => endpoint.includes('/git/blobs/'))).toHaveLength(1);
  expect(endpoints.at(-1)).toBe(repo);
});

test('a local rebind while verifying a tree prevents that tree read', () => {
  const { repo, requests, run } = contextGhFixture(home);
  const resolved = resolveContextRevision({ home, run });
  const result = fetchContextProfile({ home, resolved, run(args) {
    const response = run(args);
    if (args[2] === repo) writeContextBinding(home, { ...contextRecord, id: 901 });
    return response;
  } });
  expect(result.hold).toBe('context binding changed during read');
  expect(requests.map(args => args[2])).toEqual([repo, `${repo}/commits/main`, repo]);
});

test.each([
  ['truncated', tree => { tree.truncated = true; }, 'incomplete or invalid context tree'],
  ['unknown completeness', tree => { delete tree.truncated; }, 'incomplete or invalid context tree'],
  ['omitted entry', tree => { tree.tree.pop(); }, 'tree bytes do not match'],
  ['duplicate', tree => { tree.tree.push(tree.tree[0]); }, 'invalid context tree entry'],
  ['link', tree => { tree.tree[0].mode = '120000'; }, 'invalid context tree entry'],
  ['submodule', tree => { Object.assign(tree.tree[0], { type: 'commit', mode: '160000' }); }, 'invalid context tree entry'],
  ['path escape', tree => { tree.tree[0].path = '../core.md'; }, 'invalid context tree entry'],
  ['wrong SHA', tree => { tree.sha = '3'.repeat(40); }, 'incomplete or invalid context tree'],
])('fetch rejects a tree with %s before any blob read', (_label, change, hold) => {
  const { repo, requests, run, replies } = contextGhFixture(home);
  const resolved = resolveContextRevision({ home, run });
  change(replies.get(`${repo}/git/trees/${resolved.tree}`));
  expect(fetchContextProfile({ home, run, resolved }).hold).toContain(hold);
  expect(requests.some(args => args[2].includes('/git/blobs/'))).toBe(false);
});

test('a complete tree must include core.md', () => {
  const { requests, run } = contextGhFixture(home, new Map([['legacy.md', 'Previous rules.\n']]));
  const resolved = resolveContextRevision({ home, run });
  expect(fetchContextProfile({ home, run, resolved }).hold).toContain('needs core.md');
  expect(requests.some(args => args[2].includes('/git/blobs/'))).toBe(false);
});

test.each([
  'modules/extra/path.md',
  'modules/alias_name.md',
  `modules/${'a'.repeat(64)}.md`,
  'modules/captains/subdir/checks.md',
  'modules/yonkos/alias_name.md',
  'hosts/captains/checks.md',
  'modules/captains',
  'hosts/io.md\n',
  'hosts/IO.md',
  'unmanaged.md',
  'unknown/file.md',
])('a real Git tree with a disallowed path holds (%j)', path => {
  const { requests, run } = contextGhFixture(home, new Map([['core.md', coreText], [path, moduleText]]));
  const resolved = resolveContextRevision({ home, run });
  expect(fetchContextProfile({ home, run, resolved }).hold).toContain('invalid context tree entry');
  expect(requests.some(args => args[2].includes('/git/blobs/'))).toBe(false);
});

test.each([
  ['different bytes', blob => { blob.content = Buffer.from(blob.content, 'base64').fill(65).toString('base64'); }],
  ['mismatched size', blob => { blob.size += 1; }],
  ['different SHA', blob => { blob.sha = '3'.repeat(40); }],
  ['invalid base64', blob => { blob.content = `!${blob.content}`; }],
  ['wrong encoding', blob => { blob.encoding = 'plain'; }],
])('fetch holds on a blob response with %s', (_label, change) => {
  const { repo, run, replies } = contextGhFixture(home, new Map([['core.md', coreText]]));
  const resolved = resolveContextRevision({ home, run });
  const core = replies.get(`${repo}/git/trees/${resolved.tree}`).tree[0];
  change(replies.get(`${repo}/git/blobs/${core.sha}`));
  const result = fetchContextProfile({ home, run, resolved });
  expect(result.hold).toContain('context blob');
  expect(result).not.toHaveProperty('sources');
});

test.each([
  ['core.md', new Uint8Array([0xc3, 0x28]), 'invalid UTF-8'],
  ['core.md', 'Rules.\0\n', 'NUL byte'],
  ['core.md', '', 'unsafe context input'],
  ['legacy.md', '<!-- axstack:end -->\n', 'unsafe context input'],
  ['modules/run-checks.md', moduleText.replace('when:', 'unknown:'), 'unsafe context input'],
  ['hosts/io.md', hostText.replace('host: io', 'host: other'), 'unsafe context input'],
])('verified Git bytes must still parse as context text (%s)', (path, text, hold) => {
  const { run } = contextGhFixture(home, new Map([['core.md', coreText], [path, text]]));
  expect(fetchContextProfile({ home, run, resolved: resolveContextRevision({ home, run }) }).hold).toContain(hold);
});
