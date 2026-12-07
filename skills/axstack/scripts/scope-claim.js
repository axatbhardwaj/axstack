import { lstatSync, realpathSync } from 'node:fs';
import { FsLockError, closeFd, klock, listAt, mkdirAt, openAt, readAt, replaceAt, statAt, unlinkAt, walkAt } from './fs-lock.js';
import { gitArgv, gitEnv } from './git-argv.js';
import { normRepositoryId, overlap, scopeConflict } from './scope-conflict.js';

const help = `Usage: bun scripts/scope-claim.js <anchor|acquire|bind|expand|check|release|transfer> [flags]

Repository-scoped single-writer claims for stream Drivers and their author checkouts.
Common: --repo-root <top> --environment-id <envId> [--anchors-file <abs>] [--repository-id <owner/repo|host/owner/repo>]
  repo-anchors.json is validated as a whole on every read and commit (exact entry shape, canonical keys and
  dirs, one repository key per current or pending git-common-dir by realpath); any violation holds.
  The canonical key is <host>/<owner>/<repo> from "git remote get-url origin" with userinfo, port and
  .git stripped and lowercased; credentials are never persisted. --repository-id must match it.
anchor  [--replace-anchor]   bind the key to (environment, canonical git-common-dir); replace moves it.
acquire --claim-id <id> --generation <n> (--coordinator-thread-id <tid> | --owner-thread-id <tid>)
        [--checkout-path <abs>] [--pinned-branch <b>] [--base-commit <sha>] [--repo-wide] [--paths <p...>]
        [--branches <b...>] [--prs <n:headBranch...>] [--issues <ref...>] [--shared-paths <file...>]
  --shared-paths names exact rebase-glue files (Cargo.lock, generated bindings): never with --repo-wide, never
  overlapping --paths, not a selector on their own, and never a 040000 dir, 120000 symlink or 160000 gitlink entry
  (Git tree at HEAD or --base-commit) nor a directory or symlink on disk; ancestors get the same boundary guards.
  Across claims a shared file is exempt only when both claims share the exact same file (scope-conflict.js,
  pure: checkout, pr, branch, issue, repo-wide, path, then shared-path).
bind    --claim-id --generation --coordinator-thread-id <tid> --driver-thread-id <did> [--checkout-path <abs>]
expand  --claim-id --generation --owner-thread-id <tid> and one of:
        [--paths <p...> | --repo-wide] [--branches ...] [--prs ...] [--issues ...] [--shared-paths <file...>]
          (--paths and --repo-wide only before a PR exists; --shared-paths also after, under the conflict check)
        --add-author-checkout <path> --attempt-key <k> --thread-id <tid> --proof-run-id <prid> --branch <b>
          --base-commit <sha> (--paths <p...> | --repo-wide | --empty-scope) [--shared-paths <file...>]
          author shared files: a subset of the claim's, only with --paths, held by one author at a time
        --authorize-author-turn <k> --thread-id <tid> --turn-key <tk>
        --bind-author-run <k> --thread-id <tid> --turn-key <tk> --run-id <rid> [--task-id <id>]
        --retire-unsubmitted-turn <k> --thread-id <tid> --turn-key <tk> --confirm-non-submission
        --reassign-author-scope <k> --thread-id <tid> (--paths <p...> | --repo-wide | --empty-scope)
          [--shared-paths <file...>] (replaces the author's shared files; omitted means none)
          [--from-attempt-key <oldK> (--from-paths <p...> | --from-repo-wide)] --confirm-turn-ended
        --reactivate (--paths <p...> | --empty-scope) [--shared-paths <file...>]
          watching claims only: paths lie inside releasedPaths, shared files are a subset of releasedSharedPaths;
          reruns the path, exact-file, author and conflict checks; a hold leaves the claim watching; success makes it
          active and clears the released lists. Every other expand on a watching claim holds claim-watching.
check   --claim-id --generation --owner <tid> and either
        Driver: --checkout-path <abs> [--initial-start [--branch <b>] [--head <sha>]]
        Writer: --writer-checkout <path> --expected-writer-checkout <A1> --attempt-key <k> --thread-id <tid>
          --turn-key <tk> --run-id <rid> --paths <p...> [--write-mode link-entry|gitlink-entry|content]
          (--pre-switch --proof-head <H0> --proposed-branch <b> --base-commit <sha> | --writer-branch <b> --writer-head <sha>)
        An unbound latest author turn holds with turn-run-unbound.
        A watching claim passes the Driver check (state term "watching"); writer checks hold claim-watching.
release --claim-id --generation and one of:
        --owner-thread-id <tid> (--drop-pr <n> | --drop-branch <b> | --full |
          --narrow (--paths <p...> | --empty-scope) [--shared-paths <file...>] |
          --to-watching --confirm-no-live-writer |
          --drop-author-checkout <path> --drop-reason merged-pr|prototype|pre-pr-failed --attempt-key <k>
          --thread-id <tid> --proof-run-id <prid> [--pre-pr-failed-receipt <json> (required with pre-pr-failed)])
          pre-pr-failed receipt: {checkoutPath,attemptKey,threadId,proofRunId: the exact enrollment;
          terminalTurnKey,terminalRunId: the latest non-retired authorized turn and its bound run (an unbound
          latest non-retired turn holds), or null and proofRunId when no non-retired turn exists; nativeStatus:
          failed|error|cancelled|canceled|interrupted|rolled_back|rejected|completed; outcome: axstack-failed
          (completed, finalMarker AXSTACK-FAILED) | native-failure (any listed status except completed) |
          unsubmitted-turn (last authorized turn retired as retiredTurnKey, non-empty nonSubmissionProof
          string, and when completed a finalMarker of AXSTACK-PROOF|AXSTACK-QUESTION|AXSTACK-FAILED);
          noPendingWork:true; noPr:true; worktreeRemoved:true (add only after git worktree remove and its
          disk and git worktree list absence readback); disposition: zero-edits (omit salvageBundleSha256) |
          salvaged (the verified bundle's 64 lowercase hex salvageBundleSha256)}
        --coordinator-thread-id <tid> --pre-accept --pre-accept-receipt <json>
          receipt: {"basis":"non-submission","evidence",ambiguousSends:false} or
          {"basis":"first-run-handback","evidence","handbackItemId","firstRunId",ambiguousSends:false}
        --stale <claimId> <generation> --confirm-no-live-writer --confirm-no-retained-authors (no --claim-id)
        --narrow sets repoWide false and rewrites only claims/<claimId>.json: new --paths lie inside the prior paths
          or repo-wide scope and never promote a prior shared file (that is an expand); new shared files lie inside
          the prior scope and outside the new --paths. PRs, branches, issues and author checkouts stay; any
          repo-wide author holds (author-repo-wide) until reassigned; the conflict check reruns; identical replays.
        --to-watching needs an active claim with repoWide false, at least one PR and no unbound author turn; it moves
          paths and shared files to releasedPaths and releasedSharedPaths (siblings may claim them), sets state
          "watching" and bumps every author's revokedBeforeTurn so pre-watching runs never write again; a replay on a
          watching claim reruns the conflict check. --drop-pr, --drop-branch, --drop-author-checkout and --full also
          work while watching; --narrow holds claim-watching. Before rolling back to v0.98.0, reactivate every
          watching claim (v0.98.0 reads "watching" as not active).
transfer --claim-id --generation and exactly one of (any other flag, or a mix, holds guard with no write):
        offer:  --owner-thread-id <old> --to-thread-id <new> --transfer-key <k> --confirm-no-live-writer
                [--coordinator-thread-id <coord>]
          needs an active or watching claim owned by <old>, <new> different from <old>, no unbound author turn, no
          pending transfer, and <k> in neither ownerHistory nor cancelledTransfers; writes transfer {fromThreadId,
          toThreadId, transferKey, coordinatorThreadId: <coord> or null}. An identical offer replays.
          While a transfer is pending, expand, release (except --stale) and both checks hold transfer-pending.
        accept: --accept --thread-id <new> --transfer-key <k> --checkout-path <abs>
          the pending transfer must name (<new>, <k>) and --checkout-path must resolve to the claim checkout; sets
          ownerThreadId <new>, bumps every author's revokedBeforeTurn (the old owner's runs never write again),
          appends {threadId: <old>, transferKey: <k>} to ownerHistory and clears transfer; claimId, generation and
          state stay. A replay passes only when <new> owns the claim, nothing is pending, the latest ownerHistory
          entry has <k> and the checkout matches. The old owner then holds actor.
        cancel: --cancel --owner-thread-id <old> --transfer-key <k>
                --cancel --coordinator-thread-id <coord> --transfer-key <k> --transfer-non-accept-receipt <json>
          appends {transferKey, toThreadId, coordinatorThreadId} to cancelledTransfers and clears the matching pending
          transfer before accept; a cancelled key never transfers again. The Coordinator form is the same-host
          dual-crash recovery (old Driver died after the offer, successor failed before accept): it is authorized for
          the offer's coordinatorThreadId, else the claim's, and records <coord>. Receipt (not --pre-accept-receipt):
          {"basis":"non-acceptance","evidence","successorThreadId","transferKey",ambiguousSends:false} naming the
          pending successor and key. Replays need the recorded cancel and the same actor (and a valid receipt).
          A remote store is never mutated over SSH: raise a user hold naming the destination-host transfer --cancel or
          release --stale command. release --stale still retires a claim with a pending transfer.
        Writes only claims/<claimId>.json under admission.lock; concurrent accepts serialize (one wins, the other
          replays or holds busy). An identical acquire replays after a settled transfer (ownerHistory and
          cancelledTransfers are history, not acquisition identity) and holds transfer-pending while one is pending.
        Rollback: first accept or cancel every pending transfer (older helpers cannot settle one, and v0.98.0 ignores it
          and lets the old owner act). That suffices to revert only transfer (to the A2 helper). A full downgrade to
          v0.98.0 also reactivates every watching claim and drains every claim's and author's shared files
          (--reassign-author-scope without --shared-paths, then release --narrow without --shared-paths) once nobody
          needs them, since v0.98.0 enforces neither. Older helpers hold an acquire replay of a claim that carries
          ownerHistory or cancelledTransfers (claim); use check to confirm such claims instead.
  Claims written by v0.97.0 (no shared, released, transfer, owner-history or cancelled-transfer fields) read as empty and stay valid;
  those fields are written only when non-empty, so ordinary claims keep the v0.98.0 shape. Shared files are checked
  in the checkout (HEAD and disk) and at the pinned base commit; identical acquire, bind, author enrollment and
  --narrow replays rerun these checks and the conflict check before returning replay without a write.
--help  show this text

Reads: read-only git rev-parse (--show-toplevel, --git-common-dir, --git-dir, --verify, HEAD), symbolic-ref,
  ls-tree, status --porcelain, remote get-url origin and worktree list --porcelain; Git runs with hooks
  and fsmonitor disabled and inherited GIT_* removed. Never runs git worktree remove or prune.
Writes (anchor, acquire, bind, expand, release, transfer; check writes nothing):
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
const canon = (v) => JSON.stringify(v, (_key, x) => (isObj(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const uniqSorted = (list) => [...new Set(list)].sort();

const BOOL = ['--replace-anchor', '--repo-wide', '--empty-scope', '--confirm-non-submission', '--confirm-turn-ended', '--pre-switch',
  '--initial-start', '--full', '--pre-accept', '--confirm-no-live-writer', '--confirm-no-retained-authors', '--from-repo-wide', '--narrow',
  '--to-watching', '--reactivate', '--accept', '--cancel'];
const MANY = ['--paths', '--branches', '--prs', '--issues', '--from-paths', '--shared-paths'];
const COMMON = ['--repo-root', '--environment-id', '--anchors-file', '--repository-id'];
const ALLOWED = {
  anchor: [...COMMON, '--replace-anchor'],
  acquire: [...COMMON, '--claim-id', '--generation', '--coordinator-thread-id', '--owner-thread-id', '--checkout-path',
    '--pinned-branch', '--base-commit', '--repo-wide', '--paths', '--branches', '--prs', '--issues', '--shared-paths'],
  bind: [...COMMON, '--claim-id', '--generation', '--coordinator-thread-id', '--driver-thread-id', '--checkout-path'],
  expand: [...COMMON, '--claim-id', '--generation', '--owner-thread-id', '--paths', '--repo-wide', '--branches', '--prs', '--issues',
    '--add-author-checkout', '--attempt-key', '--thread-id', '--proof-run-id', '--branch', '--base-commit', '--empty-scope',
    '--authorize-author-turn', '--turn-key', '--bind-author-run', '--run-id', '--task-id', '--retire-unsubmitted-turn',
    '--confirm-non-submission', '--reassign-author-scope', '--from-attempt-key', '--from-paths', '--from-repo-wide', '--confirm-turn-ended',
    '--shared-paths', '--reactivate'],
  check: [...COMMON, '--claim-id', '--generation', '--owner', '--checkout-path', '--initial-start', '--branch', '--head',
    '--writer-checkout', '--expected-writer-checkout', '--attempt-key', '--thread-id', '--turn-key', '--run-id', '--paths',
    '--write-mode', '--pre-switch', '--proof-head', '--proposed-branch', '--base-commit', '--writer-branch', '--writer-head'],
  release: [...COMMON, '--claim-id', '--generation', '--owner-thread-id', '--coordinator-thread-id', '--drop-pr', '--drop-branch',
    '--drop-author-checkout', '--drop-reason', '--attempt-key', '--thread-id', '--proof-run-id', '--pre-pr-failed-receipt',
    '--full', '--pre-accept', '--pre-accept-receipt', '--stale', '--confirm-no-live-writer', '--confirm-no-retained-authors',
    '--narrow', '--paths', '--empty-scope', '--shared-paths', '--to-watching'],
  transfer: [...COMMON, '--claim-id', '--generation', '--owner-thread-id', '--to-thread-id', '--transfer-key', '--confirm-no-live-writer',
    '--coordinator-thread-id', '--accept', '--thread-id', '--checkout-path', '--cancel', '--transfer-non-accept-receipt'],
};
function parse(sub, argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--help') { o[flag] = true; continue; }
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
  // Literal pathspecs: a committed name like ":(top)x" is looked up as itself. A failed lookup is a hold, never "no entry".
  const r = git(dir, '--literal-pathspecs', 'ls-tree', '-z', rev, '--', ...paths);
  if (!r.ok) throw new Hold('git', `git ls-tree ${rev} failed in ${dir}`);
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
    || hasControl(p)) return false;
  return p.split('/').every((s) => s !== '.' && s !== '..' && s !== '.git');
}
const within = (p, scope) => scope.repoWide || scope.paths.some((q) => p === q || p.startsWith(`${q}/`));
const ancestors = (p) => p.split('/').slice(0, -1).map((_, i, segs) => segs.slice(0, i + 1).join('/'));
function checkPaths(paths) {
  for (const p of paths) if (!validPath(p)) throw new Hold('paths', `invalid repo-relative path ${JSON.stringify(p)} (no ./, //, ., .., .git, \\, control or edge /)`);
  return uniqSorted(paths);
}
// null only for a missing entry (ENOENT, or ENOTDIR under a file); any other stat error holds.
const lkind = (path) => {
  try { const s = lstatSync(path); return s.isSymbolicLink() ? 'symlink' : s.isDirectory() ? 'dir' : 'file'; } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw new Hold('path', `cannot stat ${path}: ${error.code ?? error.message}`);
  }
};
// Release absence is exactly ENOENT; ENOTDIR, EACCES or any other stat error holds.
function absent(path) {
  try { lstatSync(path); return false; } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw new Hold('worktree', `cannot prove ${path} is absent: ${error.code ?? error.message}`);
  }
}
const hasControl = (text) => [...text].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);
// Ancestors must be real directories inside this checkout: no symlink, gitlink or nested repository.
function guardAncestors(dir, p) {
  const ancs = ancestors(p);
  // Committed boundaries are checked for every ancestor, independent of which directories exist on disk.
  const modes = treeModes(dir, 'HEAD', ancs);
  for (const anc of ancs) {
    if (modes.get(anc) === '160000') throw new Hold('paths', `${p}: ancestor ${anc} is a 160000 gitlink`);
    if (modes.get(anc) === '120000') throw new Hold('paths', `${p}: ancestor ${anc} is a 120000 symlink`);
  }
  let nearest = dir;
  for (const anc of ancs) {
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
// Shared paths are exact files: never a 040000 dir, 120000 symlink or 160000 gitlink entry, nor a dir or symlink on disk.
const NON_FILE = { '040000': 'dir', '120000': 'symlink', '160000': 'gitlink' };
// Every committed ancestor must be a 040000 tree or absent: a regular file, symlink or gitlink parent makes the file
// unusable even when a sparse checkout has nothing on disk. Ancestors are looked up separately from leaves.
function exactFiles(dir, rev, paths, onDisk) {
  const parents = treeModes(dir, rev, [...new Set(paths.flatMap(ancestors))]);
  const modes = treeModes(dir, rev, paths);
  for (const p of paths) {
    const anc = ancestors(p).find((x) => parents.has(x) && parents.get(x) !== '040000');
    if (anc !== undefined) throw new Hold('paths', `${p}: ancestor ${anc} is ${parents.get(anc)} at ${rev}, not a 040000 directory`);
    const mode = modes.get(p);
    if (mode in NON_FILE) throw new Hold('paths', `${p}: shared path is a ${mode} ${NON_FILE[mode]} entry at ${rev}, not a file`);
    const kind = onDisk ? lkind(`${dir}/${p}`) : null;
    if (kind === 'dir' || kind === 'symlink') throw new Hold('paths', `${p}: shared path is a ${kind} on disk, not a file`);
  }
}
// In a checkout: ancestors, HEAD modes and disk. At a pinned base commit (the writer's future HEAD): committed
// ancestors and modes. A shared scope needs at least one of the two.
function guardShared(top, cp, bc, paths) {
  if (!paths.length) return;
  if (!cp && !bc) throw new Hold('base', 'shared paths without --checkout-path need --base-commit');
  if (cp) {
    for (const p of paths) guardAncestors(cp, p);
    exactFiles(cp, 'HEAD', paths, true);
  }
  if (bc) {
    guardCommitted(cp ?? top, bc, paths);
    exactFiles(cp ?? top, bc, paths, false);
  }
}
function checkShared(s) {
  if (s.repoWide && s.sharedPaths.length) throw new Hold('scope', '--repo-wide cannot combine with --shared-paths');
  for (const p of s.sharedPaths) {
    const q = s.paths.find((x) => overlap(p, x));
    if (q !== undefined) throw new Hold('scope', `shared path ${p} overlaps claim path ${q}`);
  }
}

// ---- Stores ----------------------------------------------------------------------------------
function anchorsLocation(o) {
  if (o['--anchors-file']) {
    const file = o['--anchors-file'];
    if (!file.startsWith('/')) throw new Usage('--anchors-file must be absolute');
    const cut = file.lastIndexOf('/');
    return { root: file.slice(0, cut) || '/', segs: [], name: file.slice(cut + 1) };
  }
  if (!process.env.HOME?.startsWith('/')) throw new Usage('HOME must be set to an absolute path');
  // HOME is resolved once (trusted environment); a caller-supplied --anchors-file parent must already be canonical.
  return { root: realpathSync(process.env.HOME), segs: ['.local', 'state', 'axstack'], name: 'repo-anchors.json' };
}
function readAnchors(dfd, name) {
  const bytes = readAt(dfd, name);
  if (!bytes) return {};
  let map;
  try { map = JSON.parse(bytes.toString('utf8')); } catch { throw new Hold('anchors', `${name} is not JSON`); }
  if (!isObj(map)) throw new Hold('anchors', `${name} is malformed`);
  assertAnchors(map, name);
  return map;
}
// The anchors map is authoritative only as a whole. Every read and every commit checks: canonical lowercase keys,
// the exact entry shape this helper writes, lexically canonical absolute dirs, and that each current or pending
// git-common-dir (by realpath identity when it exists) belongs to exactly one repository key.
const lexicalDir = (d) => nonEmpty(d) && d.length > 1 && d.startsWith('/') && d.slice(1).split('/').every((seg) => seg && seg !== '.' && seg !== '..');
function dirIdentity(dir) {
  try { return realpathSync(dir); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return dir;
    throw new Hold('anchors', `cannot resolve anchored dir ${dir}: ${error.code ?? error.message}`);
  }
}
function assertAnchors(map, name = 'repo-anchors.json') {
  const exact = (e, keys) => isObj(e) && Object.keys(e).every((k) => keys.includes(k)) && nonEmpty(e.environmentId) && lexicalDir(e.canonicalCommonDir);
  const owners = new Map();
  for (const [key, entry] of Object.entries(map)) {
    if (canonicalKey(`https://${key}`) !== key || !exact(entry, ['environmentId', 'canonicalCommonDir', 'pendingReplace'])
      || (entry.pendingReplace !== undefined && !exact(entry.pendingReplace, ['environmentId', 'canonicalCommonDir']))) {
      throw new Hold('anchors', `${name} is malformed at ${JSON.stringify(key)}; edit ${name}`);
    }
    for (const dir of new Set([entry.canonicalCommonDir, entry.pendingReplace?.canonicalCommonDir].filter(Boolean).map(dirIdentity))) {
      if (owners.has(dir)) {
        throw new Hold('anchors', `${name} is ambiguous: ${dir} is anchored or reserved by another repository key (${owners.get(dir)} and ${key}); edit ${name}`);
      }
      owners.set(dir, key);
    }
  }
}
function withAnchors(o, create, fn) {
  const ra = anchorsLocation(o);
  const dfd = walkAt(ra.root, ra.segs, create);
  const commit = (map) => {
    assertAnchors(map, ra.name);
    replaceAt(dfd, ra.name, ser(map));
  };
  try { return klock(dfd, `${ra.name}.lock`, () => fn(readAnchors(dfd, ra.name), commit)); }
  finally { closeFd(dfd); }
}
function readAnchorsLockless(o) {
  const ra = anchorsLocation(o);
  const dfd = walkAt(ra.root, ra.segs, false);
  try { return readAnchors(dfd, ra.name); } finally { closeFd(dfd); }
}
function requireAnchor(map, repo) {
  const a = map[repo.CK];
  if (!a || a.pendingReplace || a.environmentId !== repo.env || a.canonicalCommonDir !== repo.C) {
    throw new Hold('anchor', `non-canonical-clone: ${repo.CK} is not anchored to (${repo.env}, ${repo.C})`);
  }
}
function readRetired(sDfd) {
  const bytes = readAt(sDfd, RJ);
  if (!bytes) return null;
  let list;
  try { list = JSON.parse(bytes.toString('utf8')); } catch { throw new Hold('store', `${RJ} is not JSON`); }
  if (!Array.isArray(list) || !list.every((r) => isObj(r) && nonEmpty(r.claimId) && Number.isSafeInteger(r.generation) && nonEmpty(r.repositoryId))) {
    throw new Hold('store', `${RJ} is malformed`);
  }
  return list;
}
// One store serves exactly one repository key: foreign tombstones or claims hold every reader and writer.
function keyedRetired(sDfd, CK) {
  const rj = readRetired(sDfd);
  if (rj?.some((r) => r.repositoryId !== CK)) throw new Hold('store', `${RJ} holds retired generations for another repository`);
  return rj;
}
function requireStore(sDfd, CK) {
  if (statAt(sDfd, 'claims') !== 'dir') throw new Hold('store', 'claims/ is missing or not a directory');
  const rj = keyedRetired(sDfd, CK);
  if (!rj) throw new Hold('store', `${RJ} is missing; restore it (never recreated on replay)`);
  loadClaims(sDfd, CK);
  return rj;
}
// Locks admission.lock in each distinct canonical store, in sorted order, then runs fn(map of dfds).
function withStores(list, fn, held = {}) {
  if (!list.length) return fn(held);
  const [{ C, create }, ...rest] = list;
  if (C in held) return withStores(rest, fn, held);
  const dfd = walkAt(C, ['axstack', 'claims'], create);
  try { return klock(dfd, AL, () => withStores(rest, fn, { ...held, [C]: dfd })); } finally { closeFd(dfd); }
}
const claimKey = (c) => c.repositoryId ?? c.scopeRef?.repositoryId;
const retiredHas = (rj, c) => rj.some((r) => r.claimId === c.claimId && r.generation === c.generation && r.repositoryId === claimKey(c));
function loadClaims(sDfd, CK) {
  const dfd = openAt(sDfd, 'claims');
  try {
    const claims = [];
    for (const name of listAt(dfd)) {
      if (TMP.test(name) || !name.endsWith('.json')) continue;
      const bytes = readAt(dfd, name);
      let c;
      try { c = JSON.parse(bytes.toString('utf8')); } catch { throw new Hold('store', `claims/${name} is not JSON`); }
      if (!isObj(c) || `${c.claimId}.json` !== name || !Number.isSafeInteger(c.generation) || !isObj(c.scopeRef)) throw new Hold('store', `claims/${name} is malformed`);
      if (c.scopeRef.repositoryId !== CK) throw new Hold('store', `claims/${name} belongs to another repository`);
      if (LISTS.some((k) => c.scopeRef[k] !== undefined && !Array.isArray(c.scopeRef[k]))) throw new Hold('store', `claims/${name} is malformed`);
      claims.push(upgrade(c));
    }
    return claims;
  } finally { closeFd(dfd); }
}
// v0.97.0 claims lack these fields; they read as empty so existing claims stay valid without migration.
const LISTS = ['sharedPaths', 'releasedPaths', 'releasedSharedPaths'];
function upgrade(c) {
  c.transfer ??= null;
  c.ownerHistory ??= [];
  c.cancelledTransfers ??= [];
  for (const k of LISTS) c.scopeRef[k] ??= [];
  for (const a of c.scopeRef.authorCheckouts ?? []) a.sharedPaths ??= [];
  return c;
}
// Default-valued new fields stay off disk, so an ordinary claim rewritten here keeps the v0.98.0 shape and still
// replays under that release after a rollback. Only real shared scope adds fields.
const isDefault = (v) => v === null || (Array.isArray(v) && v.length === 0);
const dropDefaults = (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([k, v]) => !(keys.includes(k) && isDefault(v))));
function compact(c) {
  const s = c.scopeRef;
  return { ...dropDefaults(c, ['transfer', 'ownerHistory', 'cancelledTransfers']),
    scopeRef: { ...dropDefaults(s, LISTS), authorCheckouts: s.authorCheckouts.map((a) => dropDefaults(a, ['sharedPaths'])) } };
}
function liveClaims(sDfd, rj, CK) { return loadClaims(sDfd, CK).filter((c) => !retiredHas(rj, c)); }
function storeShape(sDfd) {
  const extra = [];
  let claimsEmpty = true, hasRj = false, tmps = 0;
  for (const name of listAt(sDfd)) {
    const kind = statAt(sDfd, name);
    if (name === AL && kind === 'file') continue;
    if (name === 'claims' && kind === 'dir') {
      const dfd = openAt(sDfd, 'claims');
      try { claimsEmpty = listAt(dfd).length === 0; } finally { closeFd(dfd); }
      if (!claimsEmpty) extra.push('claims/ is not empty');
    } else if (name === RJ && kind === 'file') hasRj = true;
    else if (/^\.retired\.json\.\d+\.[^.]+\.tmp$/.test(name) && kind === 'file') tmps += 1;
    else extra.push(name);
  }
  return { extra, hasRj, tmps };
}

// ---- anchor ------------------------------------------------------------------------------------
// Under RA.lock, before any store side effect: the proposed binding of C to this key must keep the map valid,
// so a dir anchored or pending-reserved by another key holds (same ownership rule as every read).
function requireUnowned(map, repo, C) {
  const proposal = { environmentId: repo.env, canonicalCommonDir: C };
  assertAnchors({ ...map, [repo.CK]: { ...(map[repo.CK] ?? proposal), pendingReplace: proposal } });
}
function anchor(o, terms) {
  const repo = repoFacts(o);
  if (!o['--repository-id']) throw new Usage('anchor needs --repository-id');
  terms.push({ id: 'repository', status: 'pass', evidence: repo.CK });
  return withAnchors(o, true, (map, commitRa) => {
    const cur = map[repo.CK];
    const pinned = { environmentId: repo.env, canonicalCommonDir: repo.C };
    if (!cur) {
      if (o['--replace-anchor']) throw new Hold('anchor', `--replace-anchor needs an existing anchor for ${repo.CK}`);
      requireUnowned(map, repo, repo.C);
      withStores([{ C: repo.C, create: true }], (d) => {
        const s = d[repo.C];
        mkdirAt(s, 'claims');
        const rj = keyedRetired(s, repo.CK);
        loadClaims(s, repo.CK);
        if (!rj) replaceAt(s, RJ, '[]\n');
      });
      commitRa({ ...map, [repo.CK]: pinned });
      return { action: 'boot', canonicalKey: repo.CK, claimsDir: `${repo.C}/axstack/claims` };
    }
    if (!o['--replace-anchor']) {
      if (cur.pendingReplace || cur.environmentId !== repo.env || cur.canonicalCommonDir !== repo.C) {
        throw new Hold('anchor', `non-canonical-clone: ${repo.CK} is anchored elsewhere; use --replace-anchor`);
      }
      withStores([{ C: repo.C, create: false }], (d) => requireStore(d[repo.C], repo.CK));
      return { action: 'replay', canonicalKey: repo.CK, claimsDir: `${repo.C}/axstack/claims` };
    }
    const oldC = cur.canonicalCommonDir, newC = repo.C;
    // A pending move is exclusive: only a retry toward its recorded destination may proceed, including same-store calls.
    if (cur.pendingReplace && (cur.pendingReplace.environmentId !== repo.env || cur.pendingReplace.canonicalCommonDir !== newC)) {
      throw new Hold('anchor', 'pendingReplace targets a different (environment, git-common-dir); retry toward that destination');
    }
    requireUnowned(map, repo, newC);
    const order = [{ C: oldC, create: false }, { C: newC, create: true }].sort((a, b) => (a.C < b.C ? -1 : 1));
    return withStores(order, (d) => {
      const oldRj = requireStore(d[oldC], repo.CK);
      const oldLive = liveClaims(d[oldC], oldRj, repo.CK);
      if (oldLive.length) throw new Hold('anchor', `old store has ${oldLive.length} live claims; release them first`);
      if (oldC !== newC) {
        const shape = storeShape(d[newC]);
        if (cur.pendingReplace) {
          if (shape.extra.length) throw new Hold('anchor', `pendingReplace target has unexplained entries: ${shape.extra.join(', ')}`);
          if (shape.hasRj) keyedRetired(d[newC], repo.CK);
        } else if (!shape.extra.length && !shape.hasRj && !shape.tmps) {
          commitRa({ ...map, [repo.CK]: { ...cur, pendingReplace: pinned } });
        } else {
          const live = liveClaims(d[newC], requireStore(d[newC], repo.CK), repo.CK);
          if (live.length) throw new Hold('anchor', `target store has ${live.length} live claims`);
        }
        mkdirAt(d[newC], 'claims');
        const merged = [...(keyedRetired(d[newC], repo.CK) ?? [])];
        for (const r of oldRj) if (!retiredHas(merged, r)) merged.push(r);
        replaceAt(d[newC], RJ, ser(merged));
      }
      commitRa({ ...map, [repo.CK]: pinned });
      return { action: 'replace', canonicalKey: repo.CK, from: oldC, claimsDir: `${newC}/axstack/claims` };
    });
  });
}

// ---- shared claim context ------------------------------------------------------------------------
const CHK = (c) => [c.scopeRef.checkoutPath, ...(c.scopeRef.authorCheckouts ?? []).map((a) => a.path)].filter(Boolean);
const side = (c) => {
  const s = c.scopeRef;
  return { checkouts: CHK(c), prs: s.prs, branches: s.branches, issues: s.issues, repoWide: s.repoWide, paths: s.paths,
    sharedPaths: s.sharedPaths, watching: c.state === 'watching' };
};
function conflicts(claim, others) {
  for (const o of others) {
    if (o.claimId === claim.claimId) continue;
    const hit = scopeConflict(side(claim), side(o));
    if (hit) throw new Hold('conflict', `${hit.reason} conflict with claim ${o.claimId}/${o.generation}`);
  }
}
const hasSelector = (s) => s.repoWide || s.paths.length || s.prs.length || s.branches.length || s.issues.length;
function parsePrs(values = []) {
  return values.map((v) => {
    const m = v.match(/^(\d+):(.+)$/);
    if (!m) throw new Hold('scope', `--prs entry ${v} must be <n>:<headBranch>`);
    return { pr: Number(m[1]), headBranch: m[2] };
  });
}
function normalizeScope(s) {
  s.paths = uniqSorted(s.paths);
  s.sharedPaths = uniqSorted(s.sharedPaths);
  s.issues = uniqSorted(s.issues);
  const prs = new Map(s.prs.map((p) => [p.pr, p]));
  s.prs = [...prs.values()].sort((a, b) => a.pr - b.pr);
  s.branches = uniqSorted([...s.branches, ...s.prs.map((p) => p.headBranch)]);
  return s;
}
function checkoutFor(path, C, what) {
  if (!path.startsWith('/')) throw new Hold('checkout', `${what} must be absolute`);
  if (hasControl(path)) throw new Hold('checkout', `${what} contains control characters`);
  const top = topLevel(path, what);
  if (commonDir(top) !== C) throw new Hold('checkout', `${what} does not share the anchored git-common-dir`);
  return top;
}
function claimContext(o, mutate, fn, { anchorsLocked = false } = {}) {
  const repo = repoFacts(o);
  const run = (map) => {
    requireAnchor(map, repo);
    const go = (sDfd) => {
      const rj = requireStore(sDfd, repo.CK);
      const claims = loadClaims(sDfd, repo.CK);
      const live = claims.filter((c) => !retiredHas(rj, c));
      return fn({ repo, sDfd, rj, claims, live,
        write: (claim) => {
          const dfd = openAt(sDfd, 'claims');
          try { replaceAt(dfd, `${claim.claimId}.json`, ser(compact(claim))); } finally { closeFd(dfd); }
        } });
    };
    if (mutate) return withStores([{ C: repo.C, create: false }], (d) => go(d[repo.C]));
    const sDfd = walkAt(repo.C, ['axstack', 'claims'], false);
    try { return go(sDfd); } finally { closeFd(sDfd); }
  };
  return anchorsLocked ? withAnchors(o, false, (map) => run(map)) : run(readAnchorsLockless(o));
}
function claimId(o) {
  const id = need(o, '--claim-id');
  if (!CLAIM_ID.test(id)) throw new Hold('claim', 'claim id must match ^[A-Za-z0-9._-]{1,64}$');
  const gen = Number(need(o, '--generation'));
  if (!Number.isSafeInteger(gen) || gen < 1) throw new Hold('claim', '--generation must be a positive integer');
  return { id, gen };
}
// The owner acts on an active claim; states lists what this operation also admits (watching holds claim-watching).
function activeClaim(ctx, o, actorFlag, states = ['active']) {
  const { id, gen } = claimId(o);
  const c = ctx.claims.find((x) => x.claimId === id);
  if (!c || c.generation !== gen) throw new Hold('claim', `claim ${id}/${gen} is not present`);
  if (retiredHas(ctx.rj, c)) throw new Hold('claim', `claim ${id}/${gen} is retired`);
  const actor = o[actorFlag];
  if (!nonEmpty(actor)) throw new Hold('actor', `${actorFlag} is required`);
  if (!['active', 'watching'].includes(c.state) || c.ownerThreadId !== actor) throw new Hold('actor', `claim ${id}/${gen} is not active for ${actor}`);
  if (c.transfer) throw new Hold('transfer-pending', `claim ${id}/${gen} has a pending transfer to ${c.transfer.toThreadId}; accept or cancel it first`);
  if (!states.includes(c.state)) {
    if (c.state === 'watching') throw new Hold('claim-watching', `claim ${id}/${gen} is watching; reactivate it first with expand --reactivate`);
    throw new Hold('claim', `claim ${id}/${gen} is ${c.state}; this operation needs a watching claim`);
  }
  return c;
}

// ---- acquire / bind ------------------------------------------------------------------------------
function acquire(o) {
  return claimContext(o, true, (ctx) => {
    const { id, gen } = claimId(o);
    need(o, '--repository-id');
    const crd = o['--coordinator-thread-id'], own = o['--owner-thread-id'];
    if (!!crd === !!own) throw new Hold('actor', 'pass exactly one of --coordinator-thread-id or --owner-thread-id');
    if (own && !o['--checkout-path']) throw new Hold('checkout', 'a direct Driver claim needs its canonical --checkout-path; only Coordinator reservations bind one later');
    if (ctx.rj.some((r) => r.claimId === id && r.generation === gen)) throw new Hold('claim', `claim ${id}/${gen} is retired; reacquire with a fresh generation`);
    const cp = o['--checkout-path'] ? checkoutFor(o['--checkout-path'], ctx.repo.C, '--checkout-path') : null;
    const bc = o['--base-commit'] ?? null;
    if (bc !== null && (!HEX40.test(bc) || git(ctx.repo.top, 'rev-parse', '--verify', '-q', `${bc}^{commit}`).out.trim() !== bc)) {
      throw new Hold('base', '--base-commit must be a 40-hex commit present locally');
    }
    const pb = o['--pinned-branch'] ?? null;
    const paths = checkPaths(o['--paths'] ?? []);
    const shared = checkPaths(o['--shared-paths'] ?? []);
    const scopeRef = normalizeScope({ repositoryId: ctx.repo.CK, checkoutPath: cp, authorCheckouts: [], droppedAuthorAttempts: [],
      pinnedBranch: pb, baseCommit: bc, initialPinReceipt: own ? { branch: pb, baseCommit: bc } : null, repoWide: !!o['--repo-wide'],
      prs: parsePrs(o['--prs']), branches: [...(o['--branches'] ?? []), ...(own && pb ? [pb] : [])], issues: o['--issues'] ?? [], paths,
      sharedPaths: shared });
    if (!hasSelector(scopeRef)) throw new Hold('scope', 'pass at least one selector (--paths, --repo-wide, --branches, --prs, --issues)');
    checkShared(scopeRef);
    const claim = upgrade({ claimId: id, generation: gen, coordinatorThreadId: crd ?? null, ownerThreadId: own ?? null,
      state: own ? 'active' : 'reserving', scopeRef });
    const existing = ctx.claims.find((c) => c.claimId === id);
    const replay = !!existing && !retiredHas(ctx.rj, existing);
    if (replay) {
      if (existing.generation !== gen) throw new Hold('claim', `slot ${id} holds live generation ${existing.generation}`);
      if (existing.transfer) throw new Hold('transfer-pending', `claim ${id}/${gen} has a pending transfer; accept or cancel it first`);
      // Settled transfer history is not acquisition identity: compare without ownerHistory and cancelledTransfers.
      const ident = (x) => canon({ ...x, ownerHistory: [], cancelledTransfers: [] });
      if (ident(existing) !== ident(claim)) throw new Hold('claim', `claim ${id}/${gen} exists with a different actor or scope`);
    }
    // A replay revalidates the current scope under admission.lock before its no-write result.
    if (paths.length) {
      if (cp) for (const p of paths) guardAncestors(cp, p);
      else if (!bc) throw new Hold('base', 'a path scope without --checkout-path needs --base-commit');
      else guardCommitted(ctx.repo.top, bc, paths);
    }
    guardShared(ctx.repo.top, cp, bc, shared);
    conflicts(claim, ctx.live);
    if (replay) return { action: 'replay', claimId: id, generation: gen };
    ctx.write(claim);
    return { action: 'acquire', claimId: id, generation: gen, state: claim.state };
  }, { anchorsLocked: true });
}

function bind(o) {
  return claimContext(o, true, (ctx) => {
    const { id, gen } = claimId(o);
    const c = ctx.claims.find((x) => x.claimId === id && x.generation === gen);
    if (!c || retiredHas(ctx.rj, c)) throw new Hold('claim', `claim ${id}/${gen} is absent or retired`);
    const crd = o['--coordinator-thread-id'];
    if (!nonEmpty(crd) || c.coordinatorThreadId !== crd) throw new Hold('actor', 'bind is the claim Coordinator\'s act');
    const did = need(o, '--driver-thread-id');
    const cp = o['--checkout-path'] ? checkoutFor(o['--checkout-path'], ctx.repo.C, '--checkout-path') : null;
    const s = c.scopeRef;
    const admitBound = () => {
      conflicts(c, ctx.live);
      for (const p of s.paths) guardAncestors(s.checkoutPath, p);
      guardShared(ctx.repo.top, s.checkoutPath, s.baseCommit, s.sharedPaths);
    };
    if (c.state === 'active') {
      if (c.ownerThreadId !== did || (cp && cp !== s.checkoutPath)) throw new Hold('claim', 'claim is already active with a different Driver or checkout');
      admitBound();
      return { action: 'replay', claimId: id, generation: gen };
    }
    if (c.state !== 'reserving') throw new Hold('claim', `claim state ${c.state} cannot bind`);
    if (s.checkoutPath && cp && cp !== s.checkoutPath) throw new Hold('checkout', 'bind keeps the acquired checkout path');
    if (!s.checkoutPath && !cp) throw new Hold('checkout', 'a worktree claim binds its --checkout-path once');
    s.checkoutPath = s.checkoutPath ?? cp;
    s.initialPinReceipt = { branch: s.pinnedBranch, baseCommit: s.baseCommit };
    if (s.pinnedBranch) s.branches = uniqSorted([...s.branches, s.pinnedBranch]);
    admitBound();
    Object.assign(c, { ownerThreadId: did, state: 'active' });
    ctx.write(c);
    return { action: 'bind', claimId: id, generation: gen };
  });
}

// ---- expand -------------------------------------------------------------------------------------
const authorScope = (o) => {
  const picks = ['--paths', '--repo-wide', '--empty-scope'].filter((f) => o[f] !== undefined);
  if (picks.length !== 1) throw new Hold('scope', 'pass exactly one of --paths, --repo-wide or --empty-scope');
  return { paths: o['--paths'] ? checkPaths(o['--paths']) : [], repoWide: !!o['--repo-wide'] };
};
const authorShared = (o) => {
  const shared = checkPaths(o['--shared-paths'] ?? []);
  if (shared.length && !o['--paths']) throw new Hold('scope', '--shared-paths needs an exclusive --paths author scope (not --repo-wide or --empty-scope)');
  return shared;
};
function authorsDisjoint(s) {
  const list = s.authorCheckouts;
  for (const a of list) {
    if (!a.repoWide && !a.paths.every((p) => within(p, s))) throw new Hold('scope', `author ${a.attemptKey} scope exceeds the claim`);
    if (a.repoWide && !s.repoWide) throw new Hold('scope', `author-repo-wide: author ${a.attemptKey} is repo-wide but the claim is not; reassign it first`);
    if (!s.branches.includes(a.branch)) throw new Hold('scope', `author branch ${a.branch} is not in the claim branches`);
    if (!a.sharedPaths.every((p) => s.sharedPaths.includes(p))) throw new Hold('scope', `author ${a.attemptKey} shared paths exceed the claim`);
    const q = a.sharedPaths.find((p) => a.paths.some((x) => overlap(p, x)));
    if (q !== undefined) throw new Hold('scope', `author ${a.attemptKey} shared path ${q} overlaps its paths`);
  }
  for (let i = 0; i < list.length; i++) {
    for (const b of list.slice(i + 1)) {
      const a = list[i];
      if ((a.repoWide && (b.repoWide || b.paths.length)) || (b.repoWide && a.paths.length) || a.paths.some((p) => b.paths.some((q) => overlap(p, q)))) {
        throw new Hold('scope', `author scopes overlap: ${a.attemptKey} and ${b.attemptKey}`);
      }
      const dup = a.sharedPaths.find((p) => b.sharedPaths.includes(p));
      if (dup !== undefined) throw new Hold('scope', `shared path ${dup} is assigned to both ${a.attemptKey} and ${b.attemptKey}`);
    }
  }
}
const findAuthor = (s, k, tid) => {
  const a = s.authorCheckouts.find((x) => x.attemptKey === k);
  if (!a || a.threadId !== tid) throw new Hold('author', `no enrolled author ${k} for thread ${tid}`);
  return a;
};
const pendingTurn = (a) => { const t = a.authorizedTurns.at(-1); return t && !t.retired && !t.runId ? t : null; };

function expand(o) {
  return claimContext(o, true, (ctx) => {
    const c = activeClaim(ctx, o, '--owner-thread-id', o['--reactivate'] ? ['watching'] : ['active']);
    const s = c.scopeRef;
    if (o['--reactivate']) return reactivate(o, ctx, c);
    const ops = ['--add-author-checkout', '--authorize-author-turn', '--bind-author-run', '--retire-unsubmitted-turn', '--reassign-author-scope'].filter((f) => o[f]);
    if (ops.length > 1) throw new Hold('scope', 'pass one expand operation');
    const tid = o['--thread-id'];
    const tk = o['--turn-key'];
    if (!ops.length) {
      if ((o['--paths'] || o['--repo-wide']) && s.prs.length) throw new Hold('scope', 'paths and repo-wide expand only before a PR exists');
      const shared = checkPaths(o['--shared-paths'] ?? []);
      Object.assign(s, normalizeScope({ ...s, paths: [...s.paths, ...checkPaths(o['--paths'] ?? [])], repoWide: s.repoWide || !!o['--repo-wide'],
        branches: [...s.branches, ...(o['--branches'] ?? [])], prs: [...s.prs, ...parsePrs(o['--prs'])], issues: [...s.issues, ...(o['--issues'] ?? [])],
        sharedPaths: [...s.sharedPaths, ...shared] }));
      checkShared(s);
      if (s.checkoutPath) for (const p of o['--paths'] ?? []) guardAncestors(s.checkoutPath, p);
      guardShared(ctx.repo.top, s.checkoutPath, s.baseCommit, shared);
      conflicts(c, ctx.live);
    } else if (o['--add-author-checkout']) {
      const k = need(o, '--attempt-key');
      const at = { path: checkoutFor(o['--add-author-checkout'], ctx.repo.C, '--add-author-checkout'), attemptKey: k,
        threadId: need(o, '--thread-id'), proofRunId: need(o, '--proof-run-id'), authorizedTurns: [], revokedBeforeTurn: 0,
        branch: need(o, '--branch'), baseCommit: need(o, '--base-commit'), ...authorScope(o), sharedPaths: authorShared(o) };
      if (s.droppedAuthorAttempts.some((d) => d.attemptKey === k)) throw new Hold('author', `attempt ${k} was dropped; use a fresh attempt key`);
      const same = s.authorCheckouts.find((a) => a.attemptKey === k);
      const strip = ({ authorizedTurns: _t, revokedBeforeTurn: _r, ...rest }) => canon(rest);
      if (same && strip(same) !== strip(at)) throw new Hold('author', `attempt ${k} is enrolled with a different checkout or scope`);
      if (!HEX40.test(at.baseCommit) || git(at.path, 'rev-parse', '--verify', '-q', `${at.baseCommit}^{commit}`).out.trim() !== at.baseCommit) {
        throw new Hold('base', '--base-commit must be a 40-hex local commit');
      }
      if (at.path === s.checkoutPath) throw new Hold('checkout', 'the Driver checkout is never an author checkout');
      for (const a of s.authorCheckouts.filter((x) => x !== same)) {
        if (a.path === at.path) throw new Hold('checkout', `path is enrolled for ${a.attemptKey}`);
        if (a.branch === at.branch) throw new Hold('author', `branch ${at.branch} belongs to sibling ${a.attemptKey}`);
      }
      for (const other of ctx.live) if (other.claimId !== c.claimId && CHK(other).includes(at.path)) throw new Hold('conflict', `checkout conflict with ${other.claimId}`);
      // A replay revalidates the enrolled scope (checkout HEAD, disk and pinned base) before its no-write result.
      if (!same) s.authorCheckouts.push(at);
      authorsDisjoint(s);
      for (const p of at.paths) guardAncestors(at.path, p);
      guardShared(null, at.path, at.baseCommit, at.sharedPaths);
      if (same) return { action: 'replay' };
    } else if (o['--authorize-author-turn']) {
      const a = findAuthor(s, o['--authorize-author-turn'], tid);
      if (!nonEmpty(tk)) throw new Hold('turn', '--turn-key is required');
      const pending = pendingTurn(a);
      if (pending) {
        if (pending.turnKey === tk) return { action: 'replay' };
        throw new Hold('turn', `turn ${pending.turnKey} is authorized but unbound; bind or retire it first`);
      }
      if (a.authorizedTurns.some((t) => t.turnKey === tk)) throw new Hold('turn', `turn key ${tk} was already used`);
      a.authorizedTurns.push({ turnKey: tk, runId: null, taskId: null });
    } else if (o['--bind-author-run']) {
      const a = findAuthor(s, o['--bind-author-run'], tid);
      const rid = need(o, '--run-id');
      const index = a.authorizedTurns.findIndex((t) => t.turnKey === tk);
      const t = a.authorizedTurns[index];
      if (!t || t.retired || index < a.revokedBeforeTurn) throw new Hold('turn', `turn ${tk} is unknown, retired or revoked`);
      if (t.runId) {
        if (t.runId === rid && (o['--task-id'] === undefined || o['--task-id'] === t.taskId)) return { action: 'replay' };
        throw new Hold('turn', `turn ${tk} is bound to another run`);
      }
      if (rid === a.proofRunId || s.authorCheckouts.some((x) => x.proofRunId === rid || x.authorizedTurns.some((y) => y.runId === rid))) {
        throw new Hold('turn', `run ${rid} is already bound (dup-runId)`);
      }
      Object.assign(t, { runId: rid, taskId: o['--task-id'] ?? null });
    } else if (o['--retire-unsubmitted-turn']) {
      const a = findAuthor(s, o['--retire-unsubmitted-turn'], tid);
      requireFlag(o, '--confirm-non-submission', 'independent non-submission, zero pending work and no writer');
      const last = a.authorizedTurns.at(-1);
      if (!last || last.turnKey !== tk) throw new Hold('turn', `turn ${tk} is not the latest authorized turn`);
      if (last.retired) return { action: 'replay' };
      if (last.runId) throw new Hold('turn', `turn ${tk} is bound to ${last.runId}; a bound turn is never retired`);
      last.retired = true;
      a.revokedBeforeTurn = a.authorizedTurns.length;
    } else {
      const a = findAuthor(s, o['--reassign-author-scope'], tid);
      requireFlag(o, '--confirm-turn-ended', 'every affected turn has ended');
      if (o['--branch']) throw new Hold('scope', 'reassign keeps the author branch; a new branch needs a new author checkout');
      const scope = { ...authorScope(o), sharedPaths: authorShared(o) };
      const affected = [a];
      if (o['--from-attempt-key']) {
        if (o['--from-attempt-key'] === a.attemptKey) throw new Hold('scope', '--from-attempt-key must differ from the receiving attempt');
        const old = s.authorCheckouts.find((x) => x.attemptKey === o['--from-attempt-key']);
        if (!old) throw new Hold('author', `no enrolled author ${o['--from-attempt-key']}`);
        affected.push(old);
        if (!!o['--from-paths'] === !!o['--from-repo-wide']) throw new Hold('scope', 'pass exactly one of --from-paths or --from-repo-wide');
        if (o['--from-repo-wide']) {
          if (!old.repoWide) throw new Hold('scope', 'source author is not repo-wide');
          old.repoWide = false;
        } else {
          const take = checkPaths(o['--from-paths']);
          if (old.repoWide || !take.every((p) => old.paths.includes(p))) throw new Hold('scope', '--from-paths must be exact source author paths');
          old.paths = old.paths.filter((p) => !take.includes(p));
        }
      }
      for (const x of affected) if (pendingTurn(x)) throw new Hold('turn', `author ${x.attemptKey} has an unbound authorized turn`);
      for (const x of affected) x.revokedBeforeTurn = x.authorizedTurns.length;
      Object.assign(a, scope);
      authorsDisjoint(s);
      for (const p of a.paths) guardAncestors(a.path, p);
      guardShared(null, a.path, a.baseCommit, a.sharedPaths);
    }
    ctx.write(c);
    return { action: ops[0]?.slice(2) ?? 'scope', claimId: c.claimId, generation: c.generation };
  });
}

// ---- check (lockless, zero writes) ---------------------------------------------------------------
function check(o, terms) {
  return claimContext(o, false, (ctx) => {
    const c = activeClaim(ctx, o, '--owner', o['--writer-checkout'] ? ['active'] : ['active', 'watching']);
    const s = c.scopeRef;
    terms.push({ id: 'claim', status: 'pass', evidence: `${c.claimId}/${c.generation} ${c.state} for ${c.ownerThreadId}` });
    if (c.state === 'watching') terms.push({ id: 'state', status: 'pass', evidence: 'watching' });
    if (!o['--writer-checkout']) {
      const cp = real(need(o, '--checkout-path'), '--checkout-path');
      if (cp !== s.checkoutPath) throw new Hold('checkout', '--checkout-path is not the claim checkout');
      const branch = branchAt(cp);
      const head = gitOut(cp, 'rev-parse', 'HEAD');
      if (o['--initial-start']) {
        const pb = s.pinnedBranch, bc = s.baseCommit;
        if (pb && (branch !== pb || (o['--branch'] && o['--branch'] !== pb))) throw new Hold('pin', `Git branch ${branch} / --branch ${o['--branch'] ?? '-'} vs pinned ${pb}`);
        if (bc && (head !== bc || (o['--head'] && o['--head'] !== bc))) throw new Hold('pin', `Git HEAD ${head} / --head ${o['--head'] ?? '-'} vs pinned ${bc}`);
        terms.push({ id: 'pinned-branch', status: pb ? 'pass' : 'n/a', evidence: pb ?? 'no pinned branch' });
        terms.push({ id: 'base-commit', status: bc ? 'pass' : 'n/a', evidence: bc ?? 'no base commit' });
      } else {
        if (o['--head']) throw new Hold('pin', 'resume omits --head; use --initial-start for pins');
        if (s.branches.length && !s.branches.includes(branch)) throw new Hold('branch', `branch ${branch} is not in the claim branches`);
        terms.push({ id: 'resume', status: 'pass', evidence: s.branches.length ? `branch ${branch}` : 'discovery (no branches yet)' });
      }
      return { mode: 'driver', claimId: c.claimId };
    }
    return writerCheck(o, ctx, c, terms);
  });
}

function writerCheck(o, ctx, c, terms) {
  const s = c.scopeRef;
  const mode = o['--write-mode'] ?? 'content';
  if (!['link-entry', 'gitlink-entry', 'content'].includes(mode)) throw new Hold('write-mode', `unknown --write-mode ${mode}`);
  const paths = o['--paths'] ?? [];
  if (!paths.length) throw new Hold('paths', '--paths must name at least one target, even for repo-wide authors');
  checkPaths(paths);
  const k = need(o, '--attempt-key');
  const a = s.authorCheckouts.find((x) => x.attemptKey === k);
  if (!a) throw new Hold('author', `attempt ${k} is not an enrolled author (dropped or unknown)`);
  const wc = real(need(o, '--writer-checkout'), '--writer-checkout');
  const top = gitOut(wc, 'rev-parse', '--show-toplevel');
  if (!(wc === top && top === real(need(o, '--expected-writer-checkout'), '--expected-writer-checkout') && top === real(a.path, 'author checkout'))) {
    throw new Hold('checkout', 'writer checkout, its top level, the expected checkout and the enrolled path differ');
  }
  if (wc === s.checkoutPath) throw new Hold('checkout', 'the Driver checkout is never a writer checkout');
  if (a.threadId !== o['--thread-id']) throw new Hold('author', 'thread does not own this attempt');
  const last = a.authorizedTurns.at(-1);
  if (a.authorizedTurns.length <= a.revokedBeforeTurn || !last) throw new Hold('turn', 'no live authorized turn (revoked or none)');
  if (last.retired) throw new Hold('turn', `turn ${last.turnKey} is retired`);
  if (last.turnKey !== o['--turn-key']) throw new Hold('turn', `latest turn is ${last.turnKey}`);
  if (!last.runId) throw new Hold('turn', 'turn-run-unbound: bind the proven runId before switching or editing');
  if (last.runId !== o['--run-id']) throw new Hold('turn', `turn is bound to a different run`);
  terms.push({ id: 'author-turn', status: 'pass', evidence: `${k} ${last.turnKey} ${last.runId}` });
  if (commonDir(wc) !== ctx.repo.C) throw new Hold('checkout', 'writer checkout does not share the anchored git-common-dir');
  for (const other of ctx.live) if (other.claimId !== c.claimId && CHK(other).includes(wc)) throw new Hold('conflict', `checkout belongs to ${other.claimId}`);
  const head = gitOut(wc, 'rev-parse', 'HEAD');
  if (o['--pre-switch']) {
    const proof = need(o, '--proof-head'), proposed = need(o, '--proposed-branch'), base = need(o, '--base-commit');
    if (gitOut(wc, 'status', '--porcelain')) throw new Hold('git', 'writer worktree is not clean');
    if (real(gitOut(wc, 'rev-parse', '--path-format=absolute', '--git-dir'), 'git-dir') === ctx.repo.C) throw new Hold('git', 'writer checkout is not a linked worktree');
    if (head !== proof) throw new Hold('git', `HEAD ${head} is not the proof-head ${proof}`);
    if (git(wc, 'rev-parse', '--verify', '-q', `${base}^{commit}`).out.trim() !== base) throw new Hold('git', '--base-commit is not a local commit');
    if (proposed !== a.branch || base !== a.baseCommit) throw new Hold('git', 'proposed branch or base commit differ from the enrolled author');
  } else {
    const branch = branchAt(wc);
    if (!branch || branch !== o['--writer-branch'] || branch !== a.branch) throw new Hold('git', `branch ${branch ?? '(detached)'} is not the author branch`);
    if (head !== o['--writer-head']) throw new Hold('git', `HEAD ${head} is not --writer-head`);
  }
  terms.push({ id: 'git', status: 'pass', evidence: o['--pre-switch'] ? 'clean linked worktree at proof-head' : `${a.branch} at ${head}` });
  for (const p of paths) {
    const inScope = within(p, a);
    const shared = !inScope && a.sharedPaths.includes(p);
    if (!inScope && !shared) throw new Hold('scope', `${p} is outside author ${k} scope`);
    if (shared && mode !== 'content') throw new Hold('write-mode', `${p} is an author shared file; only content writes, never ${mode}`);
    guardAncestors(wc, p);
    const leaf = `${wc}/${p}`;
    // Shared targets are exact files on disk, at the committed HEAD (a sparse checkout may have no leaf) and, before a
    // switch, at the pinned base that becomes the writer's HEAD.
    if (shared) guardShared(null, wc, o['--pre-switch'] ? a.baseCommit : null, [p]);
    const gitlink = treeModes(wc, 'HEAD', [p]).get(p) === '160000' || !!lkind(`${leaf}/.git`);
    if (mode === 'gitlink-entry') {
      if (!gitlink) throw new Hold('paths', `${p} is not a gitlink entry`);
      continue;
    }
    if (gitlink) throw new Hold('paths', `${p} is a 160000 gitlink or nested-repo leaf; use gitlink-entry`);
    if (mode === 'content' && lkind(leaf) === 'symlink') {
      let target;
      try { target = realpathSync(leaf); } catch { throw new Hold('paths', `${p} is a dangling symlink`); }
      const rel = target.startsWith(`${wc}/`) ? target.slice(wc.length + 1) : null;
      if (!rel || !validPath(rel) || !within(rel, a)) throw new Hold('paths', `${p} resolves outside the author scope (escape)`);
      // The resolved target gets the same repository-boundary checks as a direct path.
      guardAncestors(wc, rel);
      if (treeModes(wc, 'HEAD', [rel]).get(rel) === '160000' || lkind(`${target}/.git`)) throw new Hold('paths', `${p} resolves to a gitlink or nested-repo`);
    }
  }
  terms.push({ id: 'targets', status: 'pass', evidence: `${paths.length} ${mode} targets inside ${k}` });
  return { mode: 'writer', claimId: c.claimId, attemptKey: k };
}

// ---- release -------------------------------------------------------------------------------------
const NATIVE = ['failed', 'error', 'cancelled', 'canceled', 'interrupted', 'rolled_back', 'rejected', 'completed'];
function preprReceipt(o, a) {
  const raw = o['--pre-pr-failed-receipt'];
  if (!raw) throw new Hold('receipt', 'pre-pr-failed needs --pre-pr-failed-receipt');
  let r;
  try { r = JSON.parse(raw); } catch { throw new Hold('receipt', 'receipt is not JSON'); }
  const bad = (why) => { throw new Hold('receipt', why); };
  if (!isObj(r)) bad('receipt must be an object');
  if (r.checkoutPath !== a.path || r.attemptKey !== a.attemptKey || r.threadId !== a.threadId || r.proofRunId !== a.proofRunId) bad('receipt names a different checkout or attempt (swapped)');
  const turns = a.authorizedTurns.filter((t) => !t.retired);
  const latest = turns.at(-1);
  if (!latest) {
    if (r.terminalTurnKey !== null || r.terminalRunId !== a.proofRunId) bad('no live turn: terminal must be the proof run');
  } else if (!latest.runId) bad('latest live turn is unbound');
  else if (r.terminalTurnKey !== latest.turnKey || r.terminalRunId !== latest.runId) bad('terminal turn is not the latest bound turn');
  if (!NATIVE.includes(r.nativeStatus)) bad('unknown nativeStatus');
  const done = r.nativeStatus === 'completed';
  const last = a.authorizedTurns.at(-1);
  const outcomeOk = r.outcome === 'axstack-failed' ? done && r.finalMarker === 'AXSTACK-FAILED'
    : r.outcome === 'native-failure' ? !done
      : r.outcome === 'unsubmitted-turn' ? !!last?.retired && last.turnKey === r.retiredTurnKey && nonEmpty(r.nonSubmissionProof)
        && (!done || ['AXSTACK-PROOF', 'AXSTACK-QUESTION', 'AXSTACK-FAILED'].includes(r.finalMarker)) : false;
  if (!outcomeOk) bad(`outcome ${r.outcome} does not fit nativeStatus/finalMarker/turns`);
  if (r.noPendingWork !== true || r.noPr !== true || r.worktreeRemoved !== true) bad('noPendingWork, noPr and worktreeRemoved must be true');
  if (r.disposition === 'zero-edits' ? r.salvageBundleSha256 !== undefined
    : r.disposition !== 'salvaged' || !/^[0-9a-f]{64}$/.test(r.salvageBundleSha256 ?? '')) bad('disposition and salvageBundleSha256 disagree');
}
// r35 MSG-4 (c): a reserving claim is released before accept only on independent non-submission or an
// accepted first-run AXSTACK-HANDBACK; an ambiguous queued send or an empty thread list never qualifies.
function preAcceptReceipt(o) {
  const raw = o['--pre-accept-receipt'];
  if (!raw) throw new Hold('receipt', 'pre-accept release needs --pre-accept-receipt (non-submission or first-run handback)');
  let r;
  try { r = JSON.parse(raw); } catch { throw new Hold('receipt', 'pre-accept receipt is not JSON'); }
  if (!isObj(r)) throw new Hold('receipt', 'pre-accept receipt must be an object');
  if (r.ambiguousSends !== false) throw new Hold('receipt', 'ambiguous queued sends hold; reconcile the launch first');
  const ok = r.basis === 'non-submission' ? nonEmpty(r.evidence)
    : r.basis === 'first-run-handback' ? nonEmpty(r.evidence) && nonEmpty(r.handbackItemId) && nonEmpty(r.firstRunId) : false;
  if (!ok) throw new Hold('receipt', `pre-accept receipt basis ${JSON.stringify(r.basis)} lacks independent proof`);
}
// Narrowing never widens: new paths lie inside the prior paths or repo-wide scope and never promote a prior shared file
// (exclusivity increases go through expand); new shared files lie inside the prior scope and outside the new paths.
// Returns true for an identical replay (validated, not written).
function narrowScope(o, ctx, c) {
  const s = c.scopeRef;
  if ((o['--paths'] === undefined) === !o['--empty-scope']) throw new Hold('scope', 'pass exactly one of --paths or --empty-scope with --narrow');
  const paths = checkPaths(o['--paths'] ?? []);
  const shared = checkPaths(o['--shared-paths'] ?? []);
  // A replay still revalidates the current scope under admission.lock; it only skips the write.
  const replay = !s.repoWide && canon(paths) === canon(s.paths) && canon(shared) === canon(s.sharedPaths);
  for (const p of paths) {
    const q = s.sharedPaths.find((x) => overlap(p, x));
    if (q !== undefined) throw new Hold('scope', `no-promotion: shared file ${q} never becomes exclusive through --narrow; use expand`);
    if (!within(p, s)) throw new Hold('scope', `narrow cannot widen: ${p} is outside the prior scope`);
  }
  for (const p of shared) {
    if (!within(p, s) && !s.sharedPaths.includes(p)) throw new Hold('scope', `narrow cannot widen: shared path ${p} is outside the prior scope`);
    const q = paths.find((x) => overlap(p, x));
    if (q !== undefined) throw new Hold('scope', `shared path ${p} overlaps narrowed path ${q}`);
  }
  guardShared(ctx.repo.top, s.checkoutPath, s.baseCommit, shared);
  Object.assign(s, { repoWide: false, paths, sharedPaths: shared });
  authorsDisjoint(s);
  conflicts(c, ctx.live);
  return replay;
}
// A PR-watch wait releases path exclusivity: feature and shared paths move to releasedPaths and releasedSharedPaths
// and every author turn authorized so far is revoked. Returns true for a replay on a watching claim (revalidated).
function toWatching(o, ctx, c) {
  const s = c.scopeRef;
  requireFlag(o, '--confirm-no-live-writer', 'no author or Driver write is in flight');
  if (c.state === 'watching') {
    conflicts(c, ctx.live);
    return true;
  }
  if (s.repoWide) throw new Hold('scope', 'a repo-wide claim cannot watch; release --narrow to paths first');
  if (!s.prs.length) throw new Hold('scope', 'watching needs an open PR; with none, release --full');
  for (const a of s.authorCheckouts) if (pendingTurn(a)) throw new Hold('turn', `author ${a.attemptKey} has an unbound authorized turn`);
  for (const a of s.authorCheckouts) a.revokedBeforeTurn = a.authorizedTurns.length;
  Object.assign(s, { releasedPaths: [...s.paths], releasedSharedPaths: [...s.sharedPaths], paths: [], sharedPaths: [] });
  c.state = 'watching';
  return false;
}
const REACTIVATE = [...COMMON, '--claim-id', '--generation', '--owner-thread-id', '--reactivate', '--paths', '--empty-scope', '--shared-paths'];
// Reactivation restores at most the released scope under the same checks as admission; a hold leaves it watching.
function reactivate(o, ctx, c) {
  const s = c.scopeRef;
  // One operation: any other expand operation or operand (author ops, generic scope flags) holds before a write.
  const extra = Object.keys(o).filter((f) => !REACTIVATE.includes(f));
  if (extra.length) throw new Hold('scope', `--reactivate takes only --paths, --empty-scope and --shared-paths, not ${extra.join(', ')}`);
  if ((o['--paths'] === undefined) === !o['--empty-scope']) throw new Hold('scope', 'pass exactly one of --paths or --empty-scope with --reactivate');
  for (const f of ['--paths', '--shared-paths']) {
    if (o[f] !== undefined && !o[f].length) throw new Hold('scope', `${f} needs at least one path with --reactivate; use --empty-scope for no paths`);
  }
  const paths = checkPaths(o['--paths'] ?? []);
  const shared = checkPaths(o['--shared-paths'] ?? []);
  for (const p of paths) {
    if (!within(p, { repoWide: false, paths: s.releasedPaths })) throw new Hold('scope', `reactivate cannot widen: ${p} is outside releasedPaths`);
  }
  for (const p of shared) {
    if (!s.releasedSharedPaths.includes(p)) throw new Hold('scope', `reactivate cannot widen: shared path ${p} is not in releasedSharedPaths`);
  }
  Object.assign(s, { paths, sharedPaths: shared, releasedPaths: [], releasedSharedPaths: [] });
  c.state = 'active';
  checkShared(s);
  if (s.checkoutPath) for (const p of paths) guardAncestors(s.checkoutPath, p);
  guardShared(ctx.repo.top, s.checkoutPath, s.baseCommit, shared);
  authorsDisjoint(s);
  conflicts(c, ctx.live);
  if (!hasSelector(s)) throw new Hold('scope', 'reactivation would leave no selector; use release --full');
  ctx.write(c);
  return { action: 'reactivate', claimId: c.claimId, generation: c.generation };
}
function release(o) {
  return claimContext(o, true, (ctx) => {
    const stale = o['--stale'];
    const whole = o['--full'] || o['--pre-accept'] || stale;
    const picks = ['--drop-pr', '--drop-branch', '--drop-author-checkout', '--narrow', '--to-watching'].filter((f) => o[f]);
    if (picks.length + (whole ? 1 : 0) > 1) throw new Hold('guard', 'pass one release operation');
    const scoped = ['--paths', '--empty-scope', '--shared-paths'].filter((f) => o[f] !== undefined);
    if (scoped.length && !o['--narrow']) throw new Hold('guard', `${scoped.join(', ')} only apply with --narrow`);
    if (whole) {
      let id, gen;
      if (stale) {
        if (stale.length !== 2) throw new Usage('--stale takes <claimId> <generation>');
        [id, gen] = [stale[0], Number(stale[1])];
        requireFlag(o, '--confirm-no-live-writer', 'queued and in-flight work is reconciled');
        requireFlag(o, '--confirm-no-retained-authors', 'author worktrees are idle and accounted for');
      } else ({ id, gen } = claimId(o));
      const c = ctx.claims.find((x) => x.claimId === id);
      const claimsDfd = () => openAt(ctx.sDfd, 'claims');
      if (retiredHas(ctx.rj, { claimId: id, generation: gen, repositoryId: ctx.repo.CK })) {
        if (c && c.generation === gen) { const d = claimsDfd(); try { unlinkAt(d, `${id}.json`); } finally { closeFd(d); } }
        return { action: 'replay', claimId: id, generation: gen };
      }
      if (!c || c.generation !== gen) throw new Hold('claim', `claim ${id}/${gen} is not present`);
      // --stale is the only release that proceeds over a pending transfer.
      if (!stale && c.transfer) throw new Hold('transfer-pending', `claim ${id}/${gen} has a pending transfer; accept or cancel it first`);
      if (o['--full']) {
        if (!['active', 'watching'].includes(c.state) || c.ownerThreadId !== o['--owner-thread-id']) throw new Hold('actor', 'full release is the active or watching owner\'s act');
        if (c.scopeRef.authorCheckouts.length || c.scopeRef.prs.length) throw new Hold('claim', 'close PRs and drop author checkouts first');
      } else if (o['--pre-accept']) {
        if (c.state !== 'reserving' || c.coordinatorThreadId !== o['--coordinator-thread-id']) throw new Hold('actor', 'pre-accept release needs a reserving claim and its Coordinator');
        preAcceptReceipt(o);
      }
      replaceAt(ctx.sDfd, RJ, ser([...ctx.rj, { claimId: id, generation: gen, repositoryId: c.scopeRef.repositoryId }]));
      const d = claimsDfd();
      try { unlinkAt(d, `${id}.json`); } finally { closeFd(d); }
      return { action: stale ? 'stale' : o['--full'] ? 'full' : 'pre-accept', claimId: id, generation: gen };
    }
    const c = activeClaim(ctx, o, '--owner-thread-id', o['--narrow'] ? ['active'] : ['active', 'watching']);
    const s = c.scopeRef;
    if (o['--drop-pr']) {
      const n = Number(o['--drop-pr']);
      if (!s.prs.some((p) => p.pr === n)) throw new Hold('scope', `pr ${n} is not in the claim`);
      s.prs = s.prs.filter((p) => p.pr !== n);
    } else if (o['--drop-branch']) {
      const b = o['--drop-branch'];
      if (!s.branches.includes(b)) throw new Hold('scope', `branch ${b} is not in the claim`);
      if (s.prs.some((p) => p.headBranch === b)) throw new Hold('scope', `branch ${b} has an open pr`);
      if (s.authorCheckouts.some((a) => a.branch === b)) throw new Hold('scope', `branch ${b} has an active author checkout`);
      s.branches = s.branches.filter((x) => x !== b);
      if (s.pinnedBranch === b) s.pinnedBranch = null;
    } else if (o['--drop-author-checkout']) {
      const path = o['--drop-author-checkout'];
      const reason = o['--drop-reason'];
      if (!['merged-pr', 'prototype', 'pre-pr-failed'].includes(reason)) throw new Hold('guard', '--drop-reason must be merged-pr, prototype or pre-pr-failed');
      const aky = { path, attemptKey: need(o, '--attempt-key'), threadId: need(o, '--thread-id'), proofRunId: need(o, '--proof-run-id') };
      const active = s.authorCheckouts.find((a) => a.attemptKey === aky.attemptKey);
      if (!active && s.droppedAuthorAttempts.some((d) => canon(d) === canon(aky))) return { action: 'replay' };
      if (!active) throw new Hold('author', `attempt ${aky.attemptKey} is not enrolled; hold an uncertain worktree for exact removal`);
      if (active.path !== path || active.threadId !== aky.threadId || active.proofRunId !== aky.proofRunId) throw new Hold('author', 'drop names a different checkout or attempt');
      if (!absent(path)) throw new Hold('worktree', `author checkout is still present at ${path}`);
      if (hasControl(path)) throw new Hold('worktree', 'drop path contains control characters');
      const listed = gitOut(ctx.repo.top, 'worktree', 'list', '--porcelain', '-z').split('\0')
        .filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
      if (listed.includes(path)) throw new Hold('worktree', 'author worktree is still present in git worktree list (prunable); never pruned here');
      if (reason === 'merged-pr' && s.prs.some((p) => p.headBranch === active.branch)) throw new Hold('scope', `branch ${active.branch} still has an open pr; drop it after merge or close`);
      if (reason === 'pre-pr-failed') preprReceipt(o, active);
      s.authorCheckouts = s.authorCheckouts.filter((a) => a !== active);
      s.droppedAuthorAttempts.push(aky);
    } else if (o['--narrow']) {
      if (narrowScope(o, ctx, c)) return { action: 'replay', claimId: c.claimId, generation: c.generation };
    } else if (o['--to-watching']) {
      if (toWatching(o, ctx, c)) return { action: 'replay', claimId: c.claimId, generation: c.generation };
    } else throw new Hold('guard', 'pass one release operation');
    if (!hasSelector(s)) throw new Hold('scope', 'partial release would leave no selector; use --full');
    ctx.write(c);
    return { action: o['--narrow'] ? 'narrow' : o['--to-watching'] ? 'to-watching' : 'partial', claimId: c.claimId, generation: c.generation };
  });
}

// ---- transfer -----------------------------------------------------------------------------------
// Two-phase owner handoff: the owner offers, the successor accepts in the claim checkout, or the owner (or the same-host
// Coordinator after a dual crash) cancels. Each mode admits exactly its own flags; anything else holds before a write.
const TRANSFER_BASE = [...COMMON, '--claim-id', '--generation', '--transfer-key'];
const TRANSFER_MODES = {
  offer: { need: ['--owner-thread-id', '--to-thread-id', '--confirm-no-live-writer'], may: ['--coordinator-thread-id'] },
  accept: { need: ['--accept', '--thread-id', '--checkout-path'], may: [] },
  'owner-cancel': { need: ['--cancel', '--owner-thread-id'], may: [] },
  'coordinator-cancel': { need: ['--cancel', '--coordinator-thread-id', '--transfer-non-accept-receipt'], may: [] },
};
function transferMode(o) {
  if (o['--accept'] && o['--cancel']) throw new Hold('guard', 'pass one of offer, --accept or --cancel');
  if (o['--cancel'] && !!o['--owner-thread-id'] === !!o['--coordinator-thread-id']) {
    throw new Hold('guard', '--cancel needs exactly one of --owner-thread-id or --coordinator-thread-id');
  }
  const mode = o['--accept'] ? 'accept' : o['--cancel'] ? (o['--owner-thread-id'] ? 'owner-cancel' : 'coordinator-cancel') : 'offer';
  const { need: needed, may } = TRANSFER_MODES[mode];
  const extra = Object.keys(o).filter((f) => ![...TRANSFER_BASE, ...needed, ...may].includes(f));
  if (extra.length) throw new Hold('guard', `transfer ${mode} does not take ${extra.join(', ')}`);
  for (const f of ['--transfer-key', ...needed]) {
    if (o[f] !== true && !nonEmpty(o[f])) throw new Hold('guard', `${f} is required for transfer ${mode}`);
  }
  for (const f of may) if (o[f] !== undefined && !nonEmpty(o[f])) throw new Hold('guard', `${f} needs a value`);
  return mode;
}
function nonAcceptReceipt(o, t, k) {
  let r;
  try { r = JSON.parse(o['--transfer-non-accept-receipt']); } catch { throw new Hold('receipt', 'transfer non-accept receipt is not JSON'); }
  if (!isObj(r)) throw new Hold('receipt', 'transfer non-accept receipt must be an object');
  if (r.ambiguousSends !== false) throw new Hold('receipt', 'ambiguous queued sends hold; reconcile the successor launch first');
  if (r.basis !== 'non-acceptance' || !nonEmpty(r.evidence)) throw new Hold('receipt', 'receipt needs basis non-acceptance with evidence');
  if (r.successorThreadId !== t.toThreadId || r.transferKey !== k) throw new Hold('receipt', 'receipt names a different successor or transfer key');
}
function transfer(o) {
  return claimContext(o, true, (ctx) => {
    const mode = transferMode(o);
    const { id, gen } = claimId(o);
    const c = ctx.claims.find((x) => x.claimId === id);
    if (!c || c.generation !== gen) throw new Hold('claim', `claim ${id}/${gen} is not present`);
    if (retiredHas(ctx.rj, c)) throw new Hold('claim', `claim ${id}/${gen} is retired`);
    if (!['active', 'watching'].includes(c.state)) throw new Hold('claim', `claim ${id}/${gen} is ${c.state}; only an active or watching claim transfers`);
    const k = o['--transfer-key'], t = c.transfer;
    const done = (action) => {
      if (action !== 'replay') ctx.write(c);
      return { action, claimId: id, generation: gen };
    };
    if (mode === 'offer') {
      const old = o['--owner-thread-id'], to = o['--to-thread-id'], crd = o['--coordinator-thread-id'] ?? null;
      if (c.ownerThreadId !== old) throw new Hold('actor', `claim ${id}/${gen} is not owned by ${old}`);
      if (to === old) throw new Hold('guard', '--to-thread-id must differ from the owner');
      if (c.ownerHistory.some((h) => h.transferKey === k)) throw new Hold('transfer-key', `transfer key ${k} is in ownerHistory; use a fresh key`);
      if (c.cancelledTransfers.some((x) => x.transferKey === k)) throw new Hold('transfer-key', `transfer key ${k} is in cancelledTransfers; use a fresh key`);
      for (const a of c.scopeRef.authorCheckouts) if (pendingTurn(a)) throw new Hold('turn', `author ${a.attemptKey} has an unbound authorized turn`);
      const offer = { fromThreadId: old, toThreadId: to, transferKey: k, coordinatorThreadId: crd };
      if (t) {
        if (canon(t) === canon(offer)) return done('replay');
        throw new Hold('transfer-pending', `claim ${id}/${gen} already has a pending transfer ${t.transferKey}`);
      }
      c.transfer = offer;
      return done('offer');
    }
    if (mode === 'accept') {
      const to = o['--thread-id'];
      if (!o['--checkout-path'].startsWith('/')) throw new Hold('checkout', '--checkout-path must be absolute');
      const cp = real(o['--checkout-path'], '--checkout-path');
      const replay = !t && c.ownerThreadId === to && c.ownerHistory.at(-1)?.transferKey === k;
      if (!replay && (t?.toThreadId !== to || t?.transferKey !== k)) throw new Hold('transfer-mismatch', `no pending transfer ${k} to ${to}`);
      if (cp !== c.scopeRef.checkoutPath) throw new Hold('checkout', '--checkout-path is not the claim checkout');
      if (replay) return done('replay');
      for (const a of c.scopeRef.authorCheckouts) a.revokedBeforeTurn = a.authorizedTurns.length;
      c.ownerHistory.push({ threadId: t.fromThreadId, transferKey: k });
      Object.assign(c, { ownerThreadId: to, transfer: null });
      return done('accept');
    }
    const cancelled = c.cancelledTransfers.find((x) => x.transferKey === k);
    if (mode === 'owner-cancel') {
      if (c.ownerThreadId !== o['--owner-thread-id']) throw new Hold('actor', `claim ${id}/${gen} is not owned by ${o['--owner-thread-id']}`);
      if (!t && cancelled) return done('replay');
      if (t?.transferKey !== k) throw new Hold('transfer-mismatch', `no pending transfer ${k}`);
      c.cancelledTransfers.push({ transferKey: k, toThreadId: t.toThreadId, coordinatorThreadId: t.coordinatorThreadId });
      c.transfer = null;
      return done('cancel');
    }
    const crd = o['--coordinator-thread-id'];
    if (!t && cancelled) {
      if (cancelled.coordinatorThreadId !== crd) throw new Hold('actor', `transfer ${k} was not cancelled by Coordinator ${crd}`);
      nonAcceptReceipt(o, cancelled, k);
      return done('replay');
    }
    if (t?.transferKey !== k) throw new Hold('transfer-mismatch', `no pending transfer ${k}`);
    if ((t.coordinatorThreadId ?? c.coordinatorThreadId) !== crd) throw new Hold('actor', `Coordinator ${crd} does not own transfer ${k}`);
    nonAcceptReceipt(o, t, k);
    c.cancelledTransfers.push({ transferKey: k, toThreadId: t.toThreadId, coordinatorThreadId: crd });
    c.transfer = null;
    return done('cancel');
  });
}

const HANDLERS = { anchor, acquire, bind, expand, check, release, transfer };

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  const sub = argv[0];
  const terms = [];
  const print = (value) => io.stdout(`${JSON.stringify(value)}\n`);
  try {
    if (!sub || sub === '--help') { io.stdout(help); return sub ? 0 : 1; }
    if (!HANDLERS[sub]) throw new Usage(`unknown subcommand ${sub}; use --help`);
    const o = parse(sub, argv.slice(1));
    if (o['--help']) { io.stdout(help); return 0; }
    const result = HANDLERS[sub](o, terms);
    terms.push({ id: sub, status: 'pass', evidence: result.action ?? result.mode ?? 'ok' });
    print({ subcommand: sub, terms, ...result });
    return 0;
  } catch (error) {
    if (error instanceof Usage) { io.stderr(`scope-claim error: ${error.message}\n`); return 1; }
    if (error instanceof Hold || (error instanceof FsLockError && error.code === 2)) {
      print({ subcommand: sub, terms: [...terms, { id: error instanceof Hold ? error.term : 'fs', status: 'fail', evidence: error.message }] });
      return 2;
    }
    io.stderr(`scope-claim error: ${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
