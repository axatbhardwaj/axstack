import { mkdirSync, writeFileSync } from 'node:fs';
import { BINDING_PATH } from '../../src/repo-binding.js';

export const contextRecord = { id: 101, ownerId: 102, fullName: 'fixture-owner/context' };
export const contextRevision = '1'.repeat(40);
export const coreText = 'Context rules 🐝.\n';
export const moduleText = '---\nwhen: Running checks\n---\nRun checks on io.\n';
export const hostText = '---\nhost: io\nrole: desktop\nsummary: Test host\naccepts: heavy-cpu\n---\nHost details.\n';

export function writeContextBinding(home, record = contextRecord) {
  const path = `${home}/${BINDING_PATH}`;
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify({ version: 1, context: record })}\n`, { mode: 0o600 });
}

function oid(type, body) {
  return Bun.SHA1.hash(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]), 'hex');
}

/**
 * Fake GitHub reads, with exact Git object IDs and no fallback to network.
 * `replies` is keyed by endpoint, `requests` records each inline call and
 * `installGh(bin, log)` freezes the replies into an executable for CLI tests.
 */
export function contextGhFixture(home, sources = new Map([
  ['core.md', coreText], ['hosts/io.md', hostText], ['modules/run-checks.md', moduleText],
])) {
  writeContextBinding(home);
  const repo = `repos/${contextRecord.fullName}`;
  const replies = new Map([[repo, {
    id: contextRecord.id, owner: { id: contextRecord.ownerId },
    full_name: contextRecord.fullName, private: true, fork: false,
  }]]);
  const requests = [];

  function tree(entries) {
    const sortKey = entry => entry.path + (entry.type === 'tree' ? '/' : '');
    const parts = [...entries].sort((a, b) => Buffer.compare(
      Buffer.from(sortKey(a)), Buffer.from(sortKey(b)),
    )).flatMap(entry => [
      Buffer.from(`${entry.mode.replace(/^0/, '')} ${entry.path}\0`), Buffer.from(entry.sha, 'hex'),
    ]);
    const sha = oid('tree', Buffer.concat(parts));
    replies.set(`${repo}/git/trees/${sha}`, { sha, truncated: false, tree: entries });
    return sha;
  }

  function addRevision(revision, files, { main = false, executable = [] } = {}) {
    const directories = new Map([['', []]]);
    function children(path) {
      if (!directories.has(path)) directories.set(path, []);
      return directories.get(path);
    }
    for (const [path, content] of files) {
      const parts = path.split('/');
      let directory = '';
      for (const part of parts.slice(0, -1)) {
        directory = directory ? `${directory}/${part}` : part;
        children(directory);
      }
      const bytes = Buffer.from(content);
      const sha = oid('blob', bytes);
      const size = bytes.length;
      const wrapped = bytes.toString('base64').match(/.{1,60}/g)?.join('\n') ?? '';
      replies.set(`${repo}/git/blobs/${sha}`, { sha, size, encoding: 'base64', content: `${wrapped}\n` });
      const mode = executable.includes(path) ? '100755' : '100644';
      children(directory).push({
        sha,
        size,
        type: 'blob',
        mode,
        path: parts.at(-1),
      });
    }
    for (const path of [...directories.keys()].filter(Boolean).sort().reverse()) {
      const slash = path.lastIndexOf('/');
      children(slash < 0 ? '' : path.slice(0, slash)).push({
        path: path.slice(slash + 1),
        sha: tree(children(path)),
        type: 'tree',
        mode: '040000',
      });
    }
    const commit = { sha: revision, commit: { tree: { sha: tree(children('')) } } };
    replies.set(`${repo}/commits/${revision}`, commit);
    if (main) replies.set(`${repo}/commits/main`, commit);
    return commit;
  }

  function run(args) {
    requests.push(args);
    const found = args.length === 3 && args[0] === 'gh' && args[1] === 'api' && replies.has(args[2]);
    const stdout = found ? JSON.stringify(replies.get(args[2])) : '';
    return { code: found ? 0 : 1, stdout, stderr: '', bytes: new TextEncoder().encode(stdout) };
  }

  function installGh(bin, log) {
    mkdirSync(bin, { recursive: true, mode: 0o700 });
    const script = `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const replies = new Map(${JSON.stringify([...replies])});
if (args.length !== 2 || args[0] !== 'api' || !replies.has(args[1])) process.exit(1);
console.log(JSON.stringify(replies.get(args[1])));
`;
    writeFileSync(`${bin}/gh`, script, { mode: 0o700 });
  }

  const commit = addRevision(contextRevision, sources, { main: true });
  return { repo, commit, replies, requests, run, addRevision, installGh };
}
