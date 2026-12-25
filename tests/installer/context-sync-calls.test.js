import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { runContextSync } from '../../src/context.js';
import { PROFILE } from '../../src/context-files.js';
import { SOURCE_STATE } from '../../src/context-journal.js';
import { fetchContextProfile, resolveContextRevision } from '../../src/context-remote.js';
import { runSourceSync } from '../../src/context-source.js';
import { MANIFEST } from '../../src/context-state.js';
import { BINDING_PATH } from '../../src/repo-binding.js';
import {
  contextGhFixture, contextRecord, coreText, hostText, moduleText, writeContextBinding,
} from './context-gh-fixture.js';
import { makeTempRoot } from './helpers.js';

// The same shape as the real profile that used up the limit: 38 files in five folders.
const profile = new Map([['core.md', coreText]]);
for (let i = 0; i < 25; i++) profile.set(`modules/topic-${i}.md`, `${moduleText}Topic ${i}.\n`);
for (let i = 0; i < 5; i++) {
  profile.set(`modules/captains/captain-${i}.md`, `${moduleText}Captain ${i}.\n`);
  profile.set(`hosts/host-${i}.md`, hostText.replace('host: io', `host: host-${i}`));
}
for (const name of ['delivery', 'design']) profile.set(`modules/yonkos/${name}.md`, `${moduleText}${name}.\n`);

const next = '2'.repeat(40);
const repo = `repos/${contextRecord.fullName}`;
let home, remote;

const local = path => `${home}/${PROFILE}/${path}`;
function put(path, text) {
  mkdirSync(local(path).replace(/\/[^/]+$/, ''), { recursive: true, mode: 0o700 });
  writeFileSync(local(path), text, { mode: 0o600 });
}
const sync = (run = remote.run) => {
  remote.requests.length = 0;
  return runContextSync({ home, run, apply: true });
};
const calls = () => remote.requests.map(args => args[2]);
const downloads = kind => calls().filter(path => path.includes(`/git/${kind}/`)).length;
const change = edit => {
  const files = new Map(profile);
  edit(files);
  remote.addRevision(next, files, { main: true });
  return files;
};
const move = (files, from, to) => {
  files.set(to, files.get(from));
  files.delete(from);
};

beforeEach(() => {
  home = makeTempRoot('axstack-context-calls-');
  for (const [path, text] of profile) put(path, text);
  remote = contextGhFixture(home, profile);
  expect(profile.size).toBe(38);
  expect(sync().action).toBe('applied');
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

test('an unchanged sync verifies the repository, reads the commit and downloads nothing', () => {
  expect(sync()).toMatchObject({ action: 'unchanged', gaps: [] });
  expect(calls()).toEqual([repo, `${repo}/commits/main`]);
});

test('a new commit with the same files records the commit without a download', () => {
  change(() => {});
  expect(sync()).toMatchObject({ action: 'applied', sources: [], gaps: [] });
  expect(calls()).toEqual([repo, `${repo}/commits/main`, repo]);
  expect(JSON.parse(readFileSync(`${home}/${SOURCE_STATE}`, 'utf8')).commit).toBe(next);
});

// Local files carry no executable mark, so the folder listings are read again. This is an accepted limit.
test('an executable file in Git still syncs correctly and downloads no unchanged file', () => {
  remote.addRevision(next, profile, { main: true, executable: ['modules/captains/captain-1.md'] });
  expect(sync()).toMatchObject({ action: 'applied', sources: [], gaps: [] });
  expect(sync()).toMatchObject({ action: 'unchanged', gaps: [] });
  expect({ blobs: downloads('blobs'), calls: calls().length }).toEqual({ blobs: 0, calls: 8 });
});

// Each download costs two calls, because the bound repository is verified before every read.
// A new commit costs one more, because the repository is verified again before any write.
test.each([
  ['one file changed', files => files.set('modules/topic-3.md', `${moduleText}New text.\n`), 2, 1],
  ['a file added', files => files.set('modules/captains/new.md', `${moduleText}New captain.\n`), 3, 1],
  ['a file removed', files => files.delete('modules/yonkos/design.md'), 3, 0],
  ['a file moved between folders', files => move(files, 'modules/captains/captain-1.md', 'modules/yonkos/captain-1.md'), 4, 0],
])('%s downloads only the new content', (_label, edit, trees, blobs) => {
  const files = change(edit);
  expect(sync()).toMatchObject({ action: 'applied', revision: next, gaps: [] });
  expect({ trees: downloads('trees'), blobs: downloads('blobs'), calls: calls().length })
    .toEqual({ trees, blobs, calls: 3 + 2 * (trees + blobs) });
  for (const path of new Set([...profile.keys(), ...files.keys()])) {
    expect(existsSync(local(path)) ? readFileSync(local(path), 'utf8') : undefined).toBe(files.get(path));
  }
});

test.each([
  ['an edit', () => put('modules/topic-3.md', `${moduleText}Local edit.\n`)],
  ['an added file', () => put('modules/local.md', moduleText)],
  ['a removed file', () => rmSync(local('modules/topic-3.md'))],
  ['a swap of two files', () => {
    put('modules/topic-3.md', profile.get('modules/topic-4.md'));
    put('modules/topic-4.md', profile.get('modules/topic-3.md'));
  }],
])('%s on this host still holds when the commit has not changed', (_label, edit) => {
  edit();
  const read = () => readdirSync(local('modules')).map(name => name.endsWith('.md') && readFileSync(local(`modules/${name}`), 'utf8'));
  const before = read();
  expect(sync()).toMatchObject({ action: 'held', gaps: ['Local sources differ from the last sync and target'] });
  expect(read()).toEqual(before);
});

test('a corrupted download holds and keeps the local file', () => {
  const path = 'modules/topic-3.md';
  const text = `${moduleText}New text.\n`;
  change(files => files.set(path, text));
  const blob = [...remote.replies.values()].find(reply => reply.content && Buffer.from(reply.content, 'base64').toString() === text);
  blob.content = Buffer.from(text.replace('New', 'Bad')).toString('base64');
  expect(sync()).toMatchObject({ action: 'held', gaps: ['Cannot verify the complete context source tree'] });
  expect(readFileSync(local(path), 'utf8')).toBe(profile.get(path));
});

test('a wrong tree for the recorded commit holds, even when every download verifies', () => {
  const wrong = change(files => files.set('core.md', 'Other rules.\n')) &&
    remote.replies.get(`${repo}/commits/${next}`).commit.tree.sha;
  remote.replies.set(`${repo}/commits/main`, { sha: '1'.repeat(40), commit: { tree: { sha: wrong } } });
  expect(sync()).toMatchObject({ action: 'held', gaps: ['The recorded digests differ from this revision'] });
});

test('a repository or binding change during an unchanged sync holds', () => {
  const rebind = { ...contextRecord, id: contextRecord.id + 1 };
  const held = sync(args => {
    const reply = remote.run(args);
    if (args[2].includes('/commits/')) writeContextBinding(home, rebind);
    return reply;
  });
  expect(held.action).toBe('held');
  writeContextBinding(home);

  // Nothing is read from GitHub after the commit, so the last binding check must catch a later change.
  remote.requests.length = 0;
  const late = runSourceSync({ home, revision: undefined, apply: true, run: remote.run, afterWrite: undefined }, () => {
    writeContextBinding(home, rebind);
    return { destinations: [], changes: [] };
  });
  expect(late).toMatchObject({ action: 'held', gaps: ['The context binding changed during sync'] });
  expect(calls()).toHaveLength(2);
  writeContextBinding(home);

  remote.replies.get(repo).id += 1;
  expect(sync().action).toBe('held');
  expect(calls()).toEqual([repo]);
});

const unverified = 'Cannot verify the bound repository before writing';
const afterCommit = act => args => {
  const reply = remote.run(args);
  if (args[2].includes('/commits/')) act();
  return reply;
};

test('a repository swapped during the commit read holds, even when local files match the new tree', () => {
  const path = 'modules/topic-3.md';
  const text = `${moduleText}Not published.\n`;
  change(files => files.set(path, text));
  put(path, text);
  const state = readFileSync(`${home}/${SOURCE_STATE}`, 'utf8');
  expect(sync(afterCommit(() => { remote.replies.get(repo).id += 1; }))).toMatchObject({ action: 'held', gaps: [unverified] });
  expect(readFileSync(`${home}/${SOURCE_STATE}`, 'utf8')).toBe(state);
});

test('repairing a file mode on an unchanged commit verifies the repository again before the write', () => {
  chmodSync(local('core.md'), 0o644);
  const manifest = readFileSync(`${home}/${MANIFEST}`, 'utf8');
  expect(sync(afterCommit(() => { remote.replies.get(repo).private = false; }))).toMatchObject({ action: 'held', gaps: [unverified] });
  expect(lstatSync(local('core.md')).mode & 0o777).toBe(0o644);
  expect(readFileSync(`${home}/${MANIFEST}`, 'utf8')).toBe(manifest);
});

test('a rate limit refusal of the last check names the limit', () => {
  change(() => {});
  remote.replies.set('rate_limit', { resources: { core: { remaining: 0, reset } } });
  let checks = 0;
  expect(sync(refuse(path => path === repo && ++checks === 2)).gaps)
    .toEqual(['GitHub API rate limit reached; resets at 2026-12-25T17:00:00.000Z']);
});

test('a permitted repair on an unchanged commit costs one more check', () => {
  chmodSync(local('core.md'), 0o644);
  expect(sync().action).toBe('applied');
  expect(calls()).toEqual([repo, `${repo}/commits/main`, repo]);
  expect(sync().action).toBe('unchanged');
  expect(calls()).toHaveLength(2);
});

test.each([
  ['removed', () => rmSync(`${home}/${BINDING_PATH}`), 'axstack bind --context'],
  ['changed', () => writeContextBinding(home, { ...contextRecord, id: contextRecord.id + 1 }), 'context binding changed'],
])('a binding %s before a fetch that needs no download holds', (_label, rebind, hold) => {
  const resolved = resolveContextRevision({ home, run: remote.run });
  rebind();
  const options = { home, resolved, run: remote.run, local: profile };
  expect(fetchContextProfile(options).hold).toContain(hold);
});

const secret = 'ghp_fixtureSecretToken';
const reset = Date.parse('2026-12-25T17:00:00Z') / 1000;
const refusal = {
  code: 1, stdout: '', bytes: new Uint8Array(),
  stderr: `gh: API rate limit exceeded for user ID 7. ${secret} (HTTP 403)\n`,
};
const refuse = (match, reply = refusal) => args => {
  const real = remote.run(args);
  return args[2] !== 'rate_limit' && match(args[2]) ? reply : real;
};

test.each([
  ['the repository check', path => path === repo],
  ['the commit read', path => path.includes('/commits/')],
  ['a tree read', path => path.includes('/git/trees/')],
  ['a file read', path => path.includes('/git/blobs/')],
])('a rate limit refusal of %s names the limit and its reset time only', (_label, match) => {
  change(files => files.set('core.md', 'New rules.\n'));
  remote.replies.set('rate_limit', { resources: { core: { limit: 5000, remaining: 0, reset } } });
  const result = sync(refuse(match));
  expect(result).toMatchObject({
    action: 'held', gaps: ['GitHub API rate limit reached; resets at 2026-12-25T17:00:00.000Z'],
  });
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(calls().filter(path => path === 'rate_limit')).toHaveLength(1);
  expect(readFileSync(local('core.md'), 'utf8')).toBe(coreText);
});

test('a refusal without a trustworthy reset time says so', () => {
  const secondary = { ...refusal, stderr: 'gh: You have exceeded a secondary rate limit. (HTTP 403)\n' };
  const unknown = ['GitHub API rate limit reached; reset time unknown'];
  const cores = [undefined, { remaining: 4000, reset }];
  for (const bad of [secret, null, 0, -1, '', false, 1.5, 253402300800, `${reset}`]) cores.push({ remaining: 0, reset: bad });
  for (const core of cores) {
    remote.replies.set('rate_limit', { resources: { core } });
    expect(sync(refuse(path => path === repo, secondary)).gaps).toEqual(unknown);
  }
  // A failed lookup is not trusted, whatever it prints.
  remote.replies.set('rate_limit', { resources: { core: { remaining: 0, reset } } });
  const bare = { ...refusal, stderr: 'gh: Too Many Requests (HTTP 429)\n' };
  const refused = refuse(path => path === repo, bare);
  expect(sync(args => args[2] === 'rate_limit' ? { ...refused(args), code: 1 } : refused(args)).gaps).toEqual(unknown);
});

test('any other refusal keeps the general reason and asks nothing more', () => {
  const other = { ...refusal, stderr: `gh: Not Found ${secret} (HTTP 404)\n` };
  const result = sync(refuse(path => path === repo, other));
  expect(result.gaps).toEqual(['Cannot resolve the bound context repository and revision']);
  expect(calls()).toEqual([repo]);
});
