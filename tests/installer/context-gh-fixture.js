// Consolidated local bare-git and fake-gh fixture shared across sync, binding, render and doctor tests.
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync,
  readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { BINDING_PATH } from '../../src/repo-binding.js';
import { makeTempRoot } from './helpers.js';

export const CLI = `${import.meta.dir}/../../bin/axstack.js`;
export const PROFILE = '.config/axstack/context';
export const STATE = '.local/state/axstack/context';
export const OUTPUTS = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.config/opencode/AGENTS.md', '.gemini/GEMINI.md'];
export const REPO = { id: 101, ownerId: 9, fullName: 'alice/axstack-context' };
export const VALID_META = {
  id: REPO.id, full_name: REPO.fullName, owner: { id: REPO.ownerId }, private: true, fork: false,
};

export function card(host, summary = `${host} host`, accepts = 'heavy-cpu', denies = 'teams-read') {
  return `---\nhost: ${host}\nrole: worker\nsummary: ${summary}\naccepts: ${accepts}\ndenies: ${denies}\n---\n- Check ${host}.\n`;
}

export function putFile(targetHome, rel, text, mode = 0o600) {
  const full = `${targetHome}/${rel}`;
  mkdirSync(full.slice(0, full.lastIndexOf('/')), { recursive: true, mode: 0o700 });
  writeFileSync(full, text, { mode });
  chmodSync(full, mode);
}

export function treeSnapshot(path) {
  const st = lstatSync(path, { bigint: true });
  return [path, st.ino, st.mode, st.gid, st.ctimeNs,
    st.isDirectory() && readdirSync(path).sort().map(n => treeSnapshot(`${path}/${n}`))];
}

export function createSyncFixture(prefix = 'axstack-sync-') {
  const root = makeTempRoot(prefix);
  const home = `${root}/home`, bare = `${root}/bare.git`, work = `${root}/work`, binDir = `${root}/bin`, ghLog = `${root}/gh.log`;
  for (const dir of [home, bare, work, binDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });

  function git(cwd, ...args) {
    const res = Bun.spawnSync(['git', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args], {
      cwd, stdout: 'pipe', stderr: 'pipe',
      env: {
        PATH: Bun.env.PATH, HOME: root, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@e.co',
        GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@e.co',
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig`,
      },
    });
    if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr.toString()}`);
    return res.stdout.toString().trim();
  }

  git(bare, 'init', '--bare');
  git(work, 'init', '-b', 'main');
  git(work, 'remote', 'add', 'origin', bare);

  function writeBinding(targetHome = home, repo = REPO) {
    mkdirSync(`${targetHome}/.local/state/axstack`, { recursive: true, mode: 0o700 });
    writeFileSync(`${targetHome}/${BINDING_PATH}`, `${JSON.stringify({ version: 1, context: repo }, null, 2)}\n`, { mode: 0o600 });
  }

  function commitTree(files, symlinkEntry = null) {
    for (const name of readdirSync(work)) if (name !== '.git') rmSync(`${work}/${name}`, { recursive: true, force: true });
    for (const [rel, text] of Object.entries(files)) {
      const full = `${work}/${rel}`;
      mkdirSync(full.slice(0, full.lastIndexOf('/')), { recursive: true });
      writeFileSync(full, text);
    }
    if (symlinkEntry) {
      const full = `${work}/${symlinkEntry.path}`;
      mkdirSync(full.slice(0, full.lastIndexOf('/')), { recursive: true });
      symlinkSync(symlinkEntry.target, full);
    }
    git(work, 'add', '-A');
    git(work, 'commit', '--allow-empty', '-m', 'update');
    git(work, 'push', 'origin', 'HEAD:refs/heads/main', '--force');
    const commit = git(bare, 'rev-parse', 'refs/heads/main');
    const tree = git(bare, 'rev-parse', `${commit}^{tree}`);
    return { commit, tree };
  }

  function writeFakeGh(opts = {}) {
    const meta = opts.meta ?? VALID_META;
    const cfgPath = `${root}/gh-cfg.json`;
    writeFileSync(cfgPath, JSON.stringify({
      meta, badMeta: opts.badMeta ?? null, failVerifyAfter: opts.failVerifyAfter ?? 0,
      truncated: Boolean(opts.truncated), corruptBlob: Boolean(opts.corruptBlob), failBlob: Boolean(opts.failBlob),
      bare, log: ghLog,
    }));
    writeFileSync(`${binDir}/gh`, `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const cfg = JSON.parse(readFileSync(${JSON.stringify(cfgPath)}, 'utf8'));
const args = Bun.argv.slice(2);
appendFileSync(cfg.log, JSON.stringify(args) + '\\n');
const ep = args[1] || '';
if (ep === 'repos/' + cfg.meta.full_name) {
  const calls = existsSync(cfg.log) ? readFileSync(cfg.log, 'utf8').trim().split('\\n').filter(Boolean) : [];
  const verifies = calls.filter(l => JSON.parse(l)[1] === ep).length;
  console.log(JSON.stringify(cfg.failVerifyAfter && verifies > cfg.failVerifyAfter ? cfg.badMeta : cfg.meta));
  process.exit(0);
}
const git = (...a) => {
  const r = Bun.spawnSync(['git', '--git-dir=' + cfg.bare, ...a], { stdout: 'pipe', stderr: 'pipe' });
  if (r.exitCode !== 0) process.exit(1);
  return r.stdout;
};
const p = 'repos/' + cfg.meta.full_name + '/';
if (ep.startsWith(p + 'commits/')) {
  const sha = git('rev-parse', ep.slice((p + 'commits/').length) + '^{commit}').toString().trim();
  const tree = git('rev-parse', sha + '^{tree}').toString().trim();
  console.log(JSON.stringify({ sha, commit: { tree: { sha: tree } } }));
  process.exit(0);
}
if (ep.startsWith(p + 'git/trees/')) {
  const sha = ep.slice((p + 'git/trees/').length).split('?')[0];
  const raw = git('ls-tree', '-r', '-t', sha).toString().trim();
  const tree = raw ? raw.split('\\n').map(l => {
    const [h, path] = l.split('\\t'); const [mode, type, s] = h.split(' ');
    return { path, mode, type, sha: s };
  }) : [];
  console.log(JSON.stringify({ sha, truncated: cfg.truncated, tree }));
  process.exit(0);
}
if (ep.startsWith(p + 'git/blobs/')) {
  if (cfg.failBlob) process.exit(1);
  const sha = ep.slice((p + 'git/blobs/').length);
  const buf = Buffer.from(git('cat-file', 'blob', sha));
  if (cfg.corruptBlob && buf.byteLength > 0) buf[0] = buf[0] === 0x58 ? 0x59 : 0x58;
  console.log(JSON.stringify({ sha, encoding: 'base64', content: buf.toString('base64'), size: buf.byteLength }));
  process.exit(0);
}
process.exit(1);
`, { mode: 0o755 });
  }

  function runCli(args, { targetHome = home, envExtra = {} } = {}) {
    const res = Bun.spawnSync([process.execPath, CLI, 'context', ...args], {
      env: { HOME: targetHome, PATH: `${binDir}:${Bun.env.PATH}`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', ...envExtra },
      stdout: 'pipe', stderr: 'pipe',
    });
    const out = res.stdout.toString();
    let json = null;
    try { json = JSON.parse(out); } catch {}
    return { code: res.exitCode, out, err: res.stderr.toString(), json };
  }

  function runGh(cmd) {
    const r = Bun.spawnSync(cmd, {
      env: { HOME: home, PATH: `${binDir}:${Bun.env.PATH}` }, stdout: 'pipe', stderr: 'pipe',
    });
    return { code: r.exitCode ?? 1, stdout: r.stdout.toString(), stderr: r.stderr.toString(), bytes: new Uint8Array(r.stdout) };
  }

  const loggedCalls = () => (existsSync(ghLog)
    ? readFileSync(ghLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
    : []);

  const clearLog = () => rmSync(ghLog, { force: true });
  const cleanup = () => { if (existsSync(root)) rmSync(root, { recursive: true, force: true }); };

  return {
    root, home, bare, work, binDir, ghLog,
    git, writeBinding, commitTree, writeFakeGh, runCli, runGh, loggedCalls, clearLog, cleanup,
  };
}
