import { lstatSync, realpathSync } from 'node:fs';
import { FsLockError, closeFd, klock, listAt, mkdirAt, openAt, readAt, replaceAt, statAt, unlinkAt, walkAt } from './fs-lock.js';
import { gitArgv, gitEnv } from './git-argv.js';

const help = `Usage: bun scripts/scope-claim.js <anchor|acquire|bind|expand|check|release> [flags]

Repository-scoped single-writer claims for stream Drivers and their author checkouts.
Common: --repo-root <top> --environment-id <envId> [--anchors-file <abs>] [--repository-id <owner/repo|host/owner/repo>]
  The canonical key is <host>/<owner>/<repo> from "git remote get-url origin" with userinfo, port and
  .git stripped and lowercased; credentials are never persisted. --repository-id must match it.
anchor  [--replace-anchor]   bind the key to (environment, canonical git-common-dir); replace moves it.
acquire --claim-id <id> --generation <n> (--coordinator-thread-id <tid> | --owner-thread-id <tid>)
        [--checkout-path <abs>] [--pinned-branch <b>] [--base-commit <sha>] [--repo-wide] [--paths <p...>]
        [--branches <b...>] [--prs <n:headBranch...>] [--issues <ref...>]
bind    --claim-id --generation --coordinator-thread-id <tid> --driver-thread-id <did> [--checkout-path <abs>]
expand  --claim-id --generation --owner-thread-id <tid> and one of:
        [--paths <p...> | --repo-wide] [--branches ...] [--prs ...] [--issues ...]
        --add-author-checkout <path> --attempt-key <k> --thread-id <tid> --proof-run-id <prid> --branch <b>
          --base-commit <sha> (--paths <p...> | --repo-wide | --empty-scope)
        --authorize-author-turn <k> --thread-id <tid> --turn-key <tk>
        --bind-author-run <k> --thread-id <tid> --turn-key <tk> --run-id <rid> [--task-id <id>]
        --retire-unsubmitted-turn <k> --thread-id <tid> --turn-key <tk> --confirm-non-submission
        --reassign-author-scope <k> --thread-id <tid> (--paths <p...> | --repo-wide | --empty-scope)
          [--from-attempt-key <oldK> (--from-paths <p...> | --from-repo-wide)] --confirm-turn-ended
check   --claim-id --generation --owner <tid> and either
        Driver: --checkout-path <abs> [--initial-start [--branch <b>] [--head <sha>]]
        Writer: --writer-checkout <path> --expected-writer-checkout <A1> --attempt-key <k> --thread-id <tid>
          --turn-key <tk> --run-id <rid> --paths <p...> [--write-mode link-entry|gitlink-entry|content]
          (--pre-switch --proof-head <H0> --proposed-branch <b> --base-commit <sha> | --writer-branch <b> --writer-head <sha>)
        An unbound latest author turn holds with turn-run-unbound.
release --claim-id --generation and one of:
        --owner-thread-id <tid> (--drop-pr <n> | --drop-branch <b> | --full |
          --drop-author-checkout <path> --drop-reason merged-pr|prototype|pre-pr-failed --attempt-key <k>
          --thread-id <tid> --proof-run-id <prid> [--pre-pr-failed-receipt <json>])
        --coordinator-thread-id <tid> --pre-accept
        --stale <claimId> <generation> --confirm-no-live-writer --confirm-no-retained-authors (no --claim-id)
--help  show this text

Reads: read-only git rev-parse (--show-toplevel, --git-common-dir, --git-dir, --verify, HEAD), symbolic-ref,
  ls-tree, status --porcelain, remote get-url origin and worktree list --porcelain; Git runs with hooks
  and fsmonitor disabled and inherited GIT_* removed. Never runs git worktree remove or prune.
Writes (anchor, acquire, bind, expand, release; check writes nothing):
  RA  <anchors dir>/repo-anchors.json (default ~/.local/state/axstack/repo-anchors.json), guarded by
      repo-anchors.json.lock and replaced via .repo-anchors.json.<pid>.<uuid>.tmp.
  S   <git-common-dir>/axstack/claims/ holding admission.lock, retired.json and claims/*.json, each replaced
      via .<name>.<pid>.<uuid>.tmp; release unlinks only claims/<claimId>.json after retired.json lists it.
  Missing directories are created 0700 (anchor only); locks are 0600 files kept forever and released by the
  kernel on close, exit or SIGKILL. Lock order: repo-anchors.json.lock, then admission.lock per canonical
  git-common-dir. fsync: every created directory, lock directory, tmp file and replaced file's directory.
  cleanup: unlinks only its own tmp on failure; never foreign tmp files, live claims or locks.
Prints JSON with per-term pass|fail|unknown|n/a evidence.
Exit codes: 0 ok (including replays), 1 usage or platform error, 2 hold (failed or unknown term).
`;

class Hold extends Error { constructor(term, evidence) { super(evidence); this.term = term; } }
class Usage extends Error {}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.length > 0;
const HEX40 = /^[0-9a-f]{40}$/;
const CLAIM_ID = /^[A-Za-z0-9._-]{1,64}$/;
const TMP = /^\..+\.\d+\.[^.]+\.tmp$/;
const AL = 'admission.lock';
const RJ = 'retired.json';
const ser = (v) => `${JSON.stringify(v, null, 2)}\n`;
const canon = (v) => JSON.stringify(v, (k, x) => (isObj(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const uniqSorted = (list) => [...new Set(list)].sort();

const BOOL = ['--replace-anchor', '--repo-wide', '--empty-scope', '--confirm-non-submission', '--confirm-turn-ended', '--pre-switch',
  '--initial-start', '--full', '--pre-accept', '--confirm-no-live-writer', '--confirm-no-retained-authors', '--from-repo-wide'];
const MANY = ['--paths', '--branches', '--prs', '--issues', '--from-paths'];
const COMMON = ['--repo-root', '--environment-id', '--anchors-file', '--repository-id'];
const ALLOWED = {
  anchor: [...COMMON, '--replace-anchor'],
  acquire: [...COMMON, '--claim-id', '--generation', '--coordinator-thread-id', '--owner-thread-id', '--checkout-path',
    '--pinned-branch', '--base-commit', '--repo-wide', '--paths', '--branches', '--prs', '--issues'],
  bind: [...COMMON, '--claim-id', '--generation', '--coordinator-thread-id', '--driver-thread-id', '--checkout-path'],
  expand: [...COMMON, '--claim-id', '--generation', '--owner-thread-id', '--paths', '--repo-wide', '--branches', '--prs', '--issues',
    '--add-author-checkout', '--attempt-key', '--thread-id', '--proof-run-id', '--branch', '--base-commit', '--empty-scope',
    '--authorize-author-turn', '--turn-key', '--bind-author-run', '--run-id', '--task-id', '--retire-unsubmitted-turn',
    '--confirm-non-submission', '--reassign-author-scope', '--from-attempt-key', '--from-paths', '--from-repo-wide', '--confirm-turn-ended'],
  check: [...COMMON, '--claim-id', '--generation', '--owner', '--checkout-path', '--initial-start', '--branch', '--head',
    '--writer-checkout', '--expected-writer-checkout', '--attempt-key', '--thread-id', '--turn-key', '--run-id', '--paths',
    '--write-mode', '--pre-switch', '--proof-head', '--proposed-branch', '--base-commit', '--writer-branch', '--writer-head'],
  release: [...COMMON, '--claim-id', '--generation', '--owner-thread-id', '--coordinator-thread-id', '--drop-pr', '--drop-branch',
    '--drop-author-checkout', '--drop-reason', '--attempt-key', '--thread-id', '--proof-run-id', '--pre-pr-failed-receipt',
    '--full', '--pre-accept', '--stale', '--confirm-no-live-writer', '--confirm-no-retained-authors'],
};
function parse(sub, argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (!ALLOWED[sub].includes(flag)) throw new Usage(`unexpected argument ${flag} for ${sub}; use --help`);
    if (flag in o) throw new Usage(`duplicate ${flag}`);
    if (BOOL.includes(flag)) o[flag] = true;
    else if (MANY.includes(flag) || flag === '--stale') {
      const values = [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) values.push(argv[++i]);
      o[flag] = values;
    } else {
      const value = argv[++i];
      if (value === undefined) throw new Usage(`missing value for ${flag}`);
      o[flag] = value;
    }
  }
  return o;
}
const need = (o, flag) => { if (!nonEmpty(o[flag])) throw new Usage(`pass ${flag} <value>`); return o[flag]; };
const requireFlag = (o, flag, why) => { if (!o[flag]) throw new Hold('guard', `${flag} is required: ${why}`); return o[flag]; };

// ---- Git (read-only) ---------------------------------------------------------------------------
function git(dir, ...args) {
  const r = Bun.spawnSync(gitArgv('-C', dir, ...args), { env: gitEnv(), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  return { ok: r.exitCode === 0, out: r.stdout.toString() };
}
function gitOut(dir, ...args) {
  const r = git(dir, ...args);
  if (!r.ok) throw new Hold('git', `git ${args.join(' ')} failed in ${dir}`);
  return r.out.trim();
}
const real = (path, what) => {
  try { return realpathSync(path); } catch { throw new Hold('path', `${what} ${path} does not exist`); }
};
function topLevel(path, what) {
  const r = real(path, what);
  if (gitOut(r, 'rev-parse', '--show-toplevel') !== r) throw new Hold('top-level', `${what} ${path} is not a Git top level`);
  return r;
}
const commonDir = (dir) => real(gitOut(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'git-common-dir');
const branchAt = (dir) => { const r = git(dir, 'symbolic-ref', '--short', '-q', 'HEAD'); return r.ok ? r.out.trim() || null : null; };
function treeModes(dir, rev, paths) {
  const modes = new Map();
  if (!paths.length) return modes;
  const r = git(dir, 'ls-tree', '-z', rev, '--', ...paths);
  if (!r.ok) return modes;
  for (const entry of r.out.split('\0').filter(Boolean)) {
    const [meta, path] = entry.split('\t');
    modes.set(path, meta.split(' ')[0]);
  }
  return modes;
}

function canonicalKey(url) {
  let m = url.match(/^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:@]+)(?::\d+)?\/(.+)$/i);
  if (!m) m = url.match(/^(?:[^@/:]+@)?([^/:@]+):(?!\/)(.+)$/);
  if (!m) return null;
  const segs = m[2].replace(/\/+$/, '').replace(/\.git$/i, '').split('/');
  if (segs.length !== 2 || !/^[A-Za-z0-9.-]+$/.test(m[1]) || !segs.every((s) => /^[A-Za-z0-9._-]+$/.test(s) && s !== '.' && s !== '..')) return null;
  return `${m[1]}/${segs.join('/')}`.toLowerCase();
}
const normRepositoryId = (id) => {
  const v = id.toLowerCase().replace(/\.git$/, '');
  return /^[^/]+\/[^/]+$/.test(v) ? `github.com/${v}` : v;
};
function repoFacts(o) {
  const top = topLevel(need(o, '--repo-root'), '--repo-root');
  const origin = git(top, 'remote', 'get-url', 'origin');
  const key = origin.ok ? canonicalKey(origin.out.trim()) : null;
  if (!key) throw new Hold('repository', 'origin remote is missing or not https://, ssh:// or scp-style <host>:<owner>/<repo>');
  if (o['--repository-id'] && normRepositoryId(o['--repository-id']) !== key) throw new Hold('repository', `--repository-id differs from origin (${key})`);
  return { top, C: commonDir(top), CK: key, env: need(o, '--environment-id') };
}

// ---- Paths ---------------------------------------------------------------------------------
function validPath(p) {
  if (typeof p !== 'string' || !p || p.startsWith('/') || p.endsWith('/') || p.includes('//') || p.includes('\\')
    || /[\u0000-\u001f\u007f]/.test(p)) return false;
  return p.split('/').every((s) => s !== '.' && s !== '..' && s !== '.git');
}
const overlap = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
const within = (p, scope) => scope.repoWide || scope.paths.some((q) => p === q || p.startsWith(`${q}/`));
const ancestors = (p) => p.split('/').slice(0, -1).map((_, i, segs) => segs.slice(0, i + 1).join('/'));
function checkPaths(paths) {
  for (const p of paths) if (!validPath(p)) throw new Hold('paths', `invalid repo-relative path ${JSON.stringify(p)} (no ./, //, ., .., .git, \\, control or edge /)`);
  return uniqSorted(paths);
}
const lkind = (path) => {
  try { const s = lstatSync(path); return s.isSymbolicLink() ? 'symlink' : s.isDirectory() ? 'dir' : 'file'; } catch { return null; }
};
// Ancestors must be real directories inside this checkout: no symlink, gitlink or nested repository.
function guardAncestors(dir, p) {
  const ancs = ancestors(p);
  const modes = treeModes(dir, 'HEAD', ancs);
  let nearest = dir;
  for (const anc of ancs) {
    if (modes.get(anc) === '160000') throw new Hold('paths', `${p}: ancestor ${anc} is a 160000 gitlink`);
    if (modes.get(anc) === '120000') throw new Hold('paths', `${p}: ancestor ${anc} is a 120000 symlink`);
    const kind = lkind(`${dir}/${anc}`);
    if (!kind) break;
    if (kind === 'symlink') throw new Hold('paths', `${p}: ancestor ${anc} is a 120000 symlink`);
    if (kind !== 'dir') throw new Hold('paths', `${p}: ancestor ${anc} is not a directory`);
    if (lkind(`${dir}/${anc}/.git`)) throw new Hold('paths', `${p}: ancestor ${anc} is a nested-repo`);
    nearest = `${dir}/${anc}`;
  }
  if (nearest !== dir && gitOut(nearest, 'rev-parse', '--path-format=absolute', '--show-toplevel') !== dir) {
    throw new Hold('paths', `${p}: nearest ancestor belongs to a nested-repo`);
  }
}
function guardCommitted(top, rev, paths) {
  for (const p of paths) {
    const ancs = ancestors(p);
    const modes = treeModes(top, rev, ancs);
    for (const anc of ancs) {
      const mode = modes.get(anc);
      if (mode === '120000' || mode === '160000') throw new Hold('paths', `${p}: ancestor ${anc} is ${mode} at ${rev}`);
    }
  }
}

const HANDLERS = {  };

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  const sub = argv[0];
  const terms = [];
  const print = (value) => io.stdout(`${JSON.stringify(value)}\n`);
  try {
    if (argv.includes('--help') || !sub) { io.stdout(help); return sub ? 0 : 1; }
    if (!HANDLERS[sub]) throw new Usage(`unknown subcommand ${sub}; use --help`);
    const result = HANDLERS[sub](parse(sub, argv.slice(1)), terms);
    terms.push({ id: sub, status: 'pass', evidence: result.action ?? result.mode ?? 'ok' });
    print({ subcommand: sub, terms, ...result });
    return 0;
  } catch (error) {
    if (error instanceof Usage) { io.stderr(`scope-claim error: ${error.message}\n`); return 1; }
    if (error instanceof Hold || (error instanceof FsLockError && error.code === 2)) {
      print({ subcommand: sub, terms: [...terms, { id: error.term ?? 'fs', status: 'fail', evidence: error.message }] });
      return 2;
    }
    io.stderr(`scope-claim error: ${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
