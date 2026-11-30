import { afterAll, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';

const scripts = `${import.meta.dir}/../../skills/axstack/scripts`;
const helper = `${scripts}/scope-claim.js`;
const tmp = realpathSync(mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/scope-claim-`));
chmodSync(tmp, 0o700);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const scrubbed = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const id = { name: 'Fixture', email: 'f@x' };

function git(dir, ...args) {
  const r = Bun.spawnSync(['git', '-C', dir, '-c', `user.name=${id.name}`, '-c', `user.email=${id.email}`,
    '-c', 'protocol.file.allow=always', ...args], { env: scrubbed });
  if (r.exitCode) throw Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.toString().trim();
}
function run(...args) {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', helper, ...args], { cwd: tmp, env: { ...scrubbed, TMPDIR: tmp }, timeout: 30000 });
  let out = r.stdout.toString();
  try { out = JSON.parse(out); } catch {}
  return { code: r.exitCode, out, err: r.stderr.toString(), text: `${r.stdout}${r.stderr}` };
}
const ok = (r) => { expect(r.code, r.text).toBe(0); return r; };
const hold = (r, reason) => { expect(r.code, r.text).toBe(2); if (reason) expect(r.text).toContain(reason); return r; };

let n = 0;
function repo(url = 'https://github.com/acme/widget.git', { anchorsFile } = {}) {
  const dir = `${tmp}/repo-${++n}`;
  mkdirSync(dir);
  git(dir, 'init', '-qb', 'main');
  for (const [path, body] of [['src/a/x', 'x\n'], ['src/b/y', 'y\n'], ['README', 'r\n'], ['docs/d', 'd\n'],
    ['.agents/skills/verify-axstack/SKILL.md', 's\n']]) {
    mkdirSync(`${dir}/${path.slice(0, path.lastIndexOf('/')) || '.'}`, { recursive: true });
    writeFileSync(`${dir}/${path}`, body);
  }
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'h0');
  const h0 = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'remote', 'add', 'origin', url);
  const af = anchorsFile ?? `${mkdtempSync(`${tmp}/anchors-`)}/repo-anchors.json`;
  const C = realpathSync(`${dir}/.git`);
  const x = { dir, af, base, h0, C, S: `${C}/axstack/claims`, env: 'env-1' };
  x.common = () => ['--repo-root', x.dir, '--environment-id', x.env, '--anchors-file', x.af];
  x.sc = (sub, ...args) => run(sub, ...x.common(), ...args);
  x.anchor = (...args) => x.sc('anchor', '--repository-id', 'acme/widget', ...args);
  x.acquire = (claim, ...args) => x.sc('acquire', '--repository-id', 'acme/widget', '--claim-id', claim, '--generation', '1', ...args);
  x.claim = (claim) => JSON.parse(readFileSync(`${x.S}/claims/${claim}.json`, 'utf8'));
  x.retired = () => JSON.parse(readFileSync(`${x.S}/retired.json`, 'utf8'));
  x.wt = (name, branch, at = base) => {
    const path = `${tmp}/wt-${n}-${name}`;
    git(dir, 'worktree', 'add', '-q', '-b', branch, path, at);
    return path;
  };
  const slots = {};
  x.slot = (name) => { slots[name] ??= x.wt(`slot-${name}`, `slot/${name}`); return slots[name]; };
  return x;
}
const anchors = (x) => JSON.parse(readFileSync(x.af, 'utf8'));
const DRV = 'driver-1';

test('help discloses read-only Git calls, fsync, stores, cleanup and flags', () => {
  const r = run('--help');
  expect(r.code).toBe(0);
  for (const word of ['anchor', 'acquire', 'bind', 'expand', 'check', 'release', 'rev-parse', 'symbolic-ref', 'ls-tree',
    'status', 'remote', 'worktree', 'fsync', 'claims/*.json', 'retired.json', 'admission.lock', 'repo-anchors.json',
    'repo-anchors.json.lock', '.tmp', 'cleanup', '--replace-anchor', '--anchors-file', '--pre-switch', '--write-mode',
    'link-entry', 'gitlink-entry', 'content', '--authorize-author-turn', '--bind-author-run', '--retire-unsubmitted-turn',
    '--reassign-author-scope', '--drop-author-checkout', '--pre-pr-failed-receipt', '--stale', '--initial-start',
    '--empty-scope', '--confirm-turn-ended', 'turn-run-unbound', 'never']) expect(r.out, word).toContain(word);
});

test('anchor boots a credential-free canonical key and replays without recreating stores', () => {
  const x = repo('https://user:tok@GitHub.com:8443/Acme/Widget.git');
  const r = ok(x.anchor());
  expect(anchors(x)).toEqual({ 'github.com/acme/widget': { environmentId: 'env-1', canonicalCommonDir: x.C } });
  expect(readFileSync(x.af, 'utf8')).not.toMatch(/tok|user|8443/);
  expect(JSON.stringify(r.out)).not.toMatch(/tok/);
  expect(readdirSync(x.S).sort()).toEqual(['admission.lock', 'claims', 'retired.json']);
  expect(x.retired()).toEqual([]);
  writeFileSync(`${x.S}/retired.json`, JSON.stringify([{ claimId: 'old', generation: 1, repositoryId: 'github.com/acme/widget' }]));
  ok(x.anchor());
  expect(x.retired()).toHaveLength(1);
  rmSync(`${x.S}/retired.json`);
  hold(x.anchor());
  expect(existsSync(`${x.S}/retired.json`)).toBe(false);
  writeFileSync(`${x.S}/retired.json`, '[]');
  rmSync(`${x.S}/claims`, { recursive: true });
  hold(x.anchor());
  mkdirSync(`${x.S}/claims`);
  x.env = 'env-2';
  hold(x.anchor());
  x.env = 'env-1';
  hold(x.sc('anchor', '--repository-id', 'acme/other'));
  const fresh = repo('https://github.com/acme/fresh.git', { anchorsFile: x.af });
  hold(fresh.sc('anchor', '--repository-id', 'acme/fresh', '--replace-anchor'), 'replace');
  for (const url of ['fixture:peer', '/local/path']) {
    git(x.dir, 'remote', 'set-url', 'origin', url);
    hold(x.anchor());
  }
});

test('one anchor per canonical key: SSH forms, case and second clones', () => {
  const af = `${mkdtempSync(`${tmp}/anchors-`)}/repo-anchors.json`;
  const a = repo('git@github.com:Acme/Widget.git', { anchorsFile: af });
  ok(a.sc('anchor', '--repository-id', 'ACME/widget'));
  const b = repo('ssh://git@github.com:22/acme/widget', { anchorsFile: af });
  hold(b.anchor(), 'non-canonical');
  hold(b.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', b.dir, '--paths', 'src/a'), 'non-canonical');
  ok(a.anchor());
});

test('multi-repo anchors: replace one repository keeps the other and oldC===newC replays', () => {
  const af = `${mkdtempSync(`${tmp}/anchors-`)}/repo-anchors.json`;
  const a = repo('https://github.com/acme/widget.git', { anchorsFile: af });
  const b = repo('https://github.com/acme/gadget.git', { anchorsFile: af });
  const b2 = repo('https://github.com/acme/gadget.git', { anchorsFile: af });
  ok(a.anchor());
  ok(b.sc('anchor', '--repository-id', 'acme/gadget'));
  hold(b2.sc('anchor', '--repository-id', 'acme/gadget'));
  ok(b2.sc('anchor', '--repository-id', 'acme/gadget', '--replace-anchor'));
  expect(anchors(a)).toEqual({
    'github.com/acme/widget': { environmentId: 'env-1', canonicalCommonDir: a.C },
    'github.com/acme/gadget': { environmentId: 'env-1', canonicalCommonDir: b2.C },
  });
  ok(a.anchor('--replace-anchor'));
  ok(a.anchor());
  hold(b.sc('anchor', '--repository-id', 'acme/gadget'));
});

test('replace-anchor merges retired generations into a virgin clone and holds live or bad stores', () => {
  const af = `${mkdtempSync(`${tmp}/anchors-`)}/repo-anchors.json`;
  const c1 = repo(undefined, { anchorsFile: af });
  const c2 = repo(undefined, { anchorsFile: af });
  ok(c1.anchor());
  ok(c1.acquire('A', '--owner-thread-id', DRV, '--checkout-path', c1.dir, '--paths', 'src/a'));
  hold(c2.anchor('--replace-anchor'), 'live');
  ok(c1.sc('release', '--claim-id', 'A', '--generation', '1', '--owner-thread-id', DRV, '--full'));
  ok(c2.anchor('--replace-anchor'));
  expect(c2.retired()).toEqual([{ claimId: 'A', generation: 1, repositoryId: 'github.com/acme/widget' }]);
  expect(anchors(c2)['github.com/acme/widget'].canonicalCommonDir).toBe(c2.C);
  hold(c2.acquire('A', '--owner-thread-id', DRV, '--checkout-path', c2.dir, '--paths', 'src/a'), 'retired');
  ok(c2.sc('acquire', '--repository-id', 'acme/widget', '--claim-id', 'A', '--generation', '2', '--owner-thread-id', DRV,
    '--checkout-path', c2.dir, '--paths', 'src/a'));
  // Old store still holds the retired set; a live claim in the old store holds the reverse replace.
  hold(c1.anchor('--replace-anchor'), 'live');
  // Bad C2: a stray claims file in a non-virgin target.
  const c3 = repo(undefined, { anchorsFile: af });
  mkdirSync(`${c3.S}/claims`, { recursive: true });
  writeFileSync(`${c3.S}/claims/zz.json`, '{}');
  ok(c2.sc('release', '--claim-id', 'A', '--generation', '2', '--owner-thread-id', DRV, '--full'));
  hold(c3.anchor('--replace-anchor'));
  expect(anchors(c3)['github.com/acme/widget'].canonicalCommonDir).toBe(c2.C);
});

test('pendingReplace crash points retry exclusively; unexplained files hold with RA unchanged', () => {
  for (const crash of ['pre-mkdir', 'tmp', 'post-rename', 'unexplained', 'mismatch']) {
    const af = `${mkdtempSync(`${tmp}/anchors-`)}/repo-anchors.json`;
    const c1 = repo(undefined, { anchorsFile: af });
    const c2 = repo(undefined, { anchorsFile: af });
    ok(c1.anchor());
    ok(c1.acquire('A', '--owner-thread-id', DRV, '--checkout-path', c1.dir, '--paths', 'src/a'));
    ok(c1.sc('release', '--claim-id', 'A', '--generation', '1', '--owner-thread-id', DRV, '--full'));
    const ra = anchors(c1);
    ra['github.com/acme/widget'].pendingReplace = { environmentId: 'env-1', canonicalCommonDir: crash === 'mismatch' ? `${c1.C}-x` : c2.C };
    writeFileSync(af, JSON.stringify(ra));
    mkdirSync(c2.S, { recursive: true });
    writeFileSync(`${c2.S}/admission.lock`, '');
    const foreign = `${c2.S}/.retired.json.4242.0f0f.tmp`;
    if (crash === 'tmp') { mkdirSync(`${c2.S}/claims`); writeFileSync(foreign, '[{"partial'); }
    if (crash === 'post-rename') { mkdirSync(`${c2.S}/claims`); writeFileSync(`${c2.S}/retired.json`, JSON.stringify(c1.retired())); }
    if (crash === 'unexplained') writeFileSync(`${c2.S}/notes.txt`, 'x');
    const before = readFileSync(af, 'utf8');
    const r = c2.anchor('--replace-anchor');
    if (crash === 'unexplained' || crash === 'mismatch') {
      hold(r);
      expect(readFileSync(af, 'utf8')).toBe(before);
      continue;
    }
    ok(r);
    expect(anchors(c2)['github.com/acme/widget']).toEqual({ environmentId: 'env-1', canonicalCommonDir: c2.C });
    expect(c2.retired().map((e) => e.claimId)).toEqual(['A']);
    if (crash === 'tmp') expect(existsSync(foreign)).toBe(true);
    hold(c2.acquire('A', '--owner-thread-id', DRV, '--checkout-path', c2.dir, '--paths', 'src/a'));
  }
});

test('acquire validates selectors and paths and holds segment-boundary conflicts', () => {
  const x = repo();
  ok(x.anchor());
  ok(x.acquire('c1', '--coordinator-thread-id', 'crd', '--checkout-path', x.dir, '--paths', 'src/a', '--branches', 'feat/a', '--issues', '7'));
  expect(x.claim('c1')).toMatchObject({ claimId: 'c1', generation: 1, coordinatorThreadId: 'crd', ownerThreadId: null,
    state: 'reserving', scopeRef: { repositoryId: 'github.com/acme/widget', checkoutPath: x.dir, paths: ['src/a'],
      branches: ['feat/a'], issues: ['7'], prs: [], repoWide: false, authorCheckouts: [], droppedAuthorAttempts: [] } });
  ok(x.acquire('c1', '--coordinator-thread-id', 'crd', '--checkout-path', x.dir, '--paths', 'src/a', '--branches', 'feat/a', '--issues', '7'));
  hold(x.acquire('c1', '--coordinator-thread-id', 'crd', '--checkout-path', x.dir, '--paths', 'src/b'));
  hold(x.sc('acquire', '--repository-id', 'acme/widget', '--claim-id', 'c1', '--generation', '2', '--coordinator-thread-id', 'crd', '--paths', 'docs', '--base-commit', x.base));
  const other = (...args) => x.acquire('c2', '--coordinator-thread-id', 'crd', '--base-commit', x.base, ...args);
  hold(other('--paths', 'src/a/x'), 'conflict');
  hold(other('--paths', 'src'), 'conflict');
  hold(other('--branches', 'feat/a'), 'conflict');
  hold(other('--issues', '7'), 'conflict');
  hold(other('--repo-wide'), 'conflict');
  hold(x.acquire('c2', '--coordinator-thread-id', 'crd', '--checkout-path', x.dir, '--paths', 'docs'), 'conflict');
  for (const bad of ['./skills', 'src//wallet', '/abs', 'src/b/', '..', 'src/../x', '.git/config', '.git', 'a\\b', '.claude/', 'a\u0001b']) {
    hold(other('--paths', bad), bad.includes('\\') || bad.includes('\u0001') ? undefined : bad);
  }
  hold(other());
  hold(x.acquire('c2', '--coordinator-thread-id', 'crd', '--paths', 'docs'), 'base');
  ok(other('--paths', 'src/ab', '.agents/skills/verify-axstack/SKILL.md'));
  ok(x.acquire('retired', '--coordinator-thread-id', 'crd', '--issues', '99'));
  hold(x.acquire('a/b', '--coordinator-thread-id', 'crd', '--issues', '98'));
  hold(x.acquire('c3', '--coordinator-thread-id', 'crd', '--owner-thread-id', DRV, '--issues', '97'));
});

test('two issue streams: repo-wide expansion excludes later path scopes', () => {
  const x = repo();
  ok(x.anchor());
  ok(x.acquire('i1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '1'));
  const y = `${tmp}/wt-issue2-${n}`;
  git(x.dir, 'worktree', 'add', '-q', '-b', 'feat/i2', y, x.base);
  ok(x.acquire('i2', '--owner-thread-id', 'driver-2', '--checkout-path', y, '--issues', '2'));
  ok(x.sc('expand', '--claim-id', 'i1', '--generation', '1', '--owner-thread-id', DRV, '--repo-wide'));
  hold(x.sc('expand', '--claim-id', 'i2', '--generation', '1', '--owner-thread-id', 'driver-2', '--paths', 'docs'), 'conflict');
  hold(x.sc('expand', '--claim-id', 'i2', '--generation', '1', '--owner-thread-id', 'driver-2', '--repo-wide'), 'conflict');
  hold(x.sc('expand', '--claim-id', 'i2', '--generation', '1', '--owner-thread-id', DRV, '--issues', '3'));
});

test('retired set: replay release, fresh generation and post-RJ pre-unlink crash', () => {
  const x = repo();
  ok(x.anchor());
  const acq = (claim, gen) => x.sc('acquire', '--repository-id', 'acme/widget', '--claim-id', claim, '--generation', String(gen),
    '--owner-thread-id', DRV, '--checkout-path', x.slot(claim), '--issues', `${claim}${gen}`);
  const rel = (claim, gen) => x.sc('release', '--claim-id', claim, '--generation', String(gen), '--owner-thread-id', DRV, '--full');
  ok(acq('A', 1));
  hold(acq('A', 2), 'slot');
  ok(rel('A', 1));
  ok(acq('B', 1));
  ok(rel('B', 1));
  hold(acq('A', 1), 'retired');
  ok(rel('A', 1));
  ok(acq('A', 2));
  // Crash after RJ append but before unlink: RJ wins over the leftover file.
  ok(acq('D', 1));
  writeFileSync(`${x.S}/retired.json`, JSON.stringify([...x.retired(), { claimId: 'D', generation: 1, repositoryId: 'github.com/acme/widget' }]));
  hold(x.sc('check', '--claim-id', 'D', '--generation', '1', '--owner', DRV, '--checkout-path', x.dir), 'retired');
  ok(acq('D', 2));
  ok(rel('D', 1));
  expect(x.claim('D').generation).toBe(2);
  expect(x.retired().map((e) => `${e.claimId}/${e.generation}`)).toEqual(['A/1', 'B/1', 'D/1']);
  // Foreign tmp files survive mutators and lockless checks.
  writeFileSync(`${x.S}/.retired.json.4242.feed.tmp`, 'x');
  writeFileSync(`${x.S}/claims/.A.json.4242.feed.tmp`, 'x');
  ok(rel('A', 2));
  hold(x.sc('check', '--claim-id', 'A', '--generation', '2', '--owner', DRV, '--checkout-path', x.dir));
  expect(existsSync(`${x.S}/.retired.json.4242.feed.tmp`)).toBe(true);
  expect(existsSync(`${x.S}/claims/.A.json.4242.feed.tmp`)).toBe(true);
  expect(readdirSync(x.S).filter((e) => e.endsWith('.tmp'))).toEqual(['.retired.json.4242.feed.tmp']);
});

test('symlinked store, claims dir, retired set or admission lock hold with no writes', () => {
  for (const target of ['S', 'claims', 'retired.json', 'admission.lock']) {
    const x = repo();
    ok(x.anchor());
    const path = target === 'S' ? x.S : `${x.S}/${target}`;
    const moved = `${tmp}/moved-${n}`;
    Bun.spawnSync(['mv', path, moved]);
    symlinkSync(moved, path);
    hold(x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '1'));
    expect(existsSync(`${moved}/claims/c1.json`) || existsSync(`${moved}/c1.json`)).toBe(false);
  }
});

test('admission flock excludes concurrent mutators and SIGKILL frees it', async () => {
  const x = repo();
  ok(x.anchor());
  const holder = `${tmp}/holder-${n}.js`;
  writeFileSync(holder, `import { walkAt, klock } from ${JSON.stringify(`${scripts}/fs-lock.js`)};
const dfd = walkAt(process.argv[2], ['axstack', 'claims'], false);
klock(dfd, 'admission.lock', () => { console.log('locked'); Bun.sleepSync(60000); });`);
  const child = Bun.spawn([process.execPath, '--no-env-file', holder, x.C], { cwd: tmp, stdout: 'pipe' });
  expect(new TextDecoder().decode((await child.stdout.getReader().read()).value)).toContain('locked');
  hold(x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '1'), 'busy');
  child.kill('SIGKILL');
  await child.exited;
  ok(x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '1'));
  expect(readdirSync(x.S)).toContain('admission.lock');
});

test('bind fills a worktree checkout once, records pins, and holds branch conflicts', () => {
  const x = repo();
  ok(x.anchor());
  ok(x.acquire('held', '--owner-thread-id', 'driver-0', '--checkout-path', x.dir, '--branches', 'feat/q'));
  ok(x.acquire('c1', '--coordinator-thread-id', 'crd', '--pinned-branch', 'feat/p', '--base-commit', x.base, '--paths', 'src/a'));
  const wt = x.wt('p', 'feat/p');
  const bind = (...args) => x.sc('bind', '--claim-id', 'c1', '--generation', '1', '--coordinator-thread-id', 'crd', '--driver-thread-id', DRV, ...args);
  hold(bind('--checkout-path', x.dir), 'conflict');
  ok(bind('--checkout-path', wt));
  expect(x.claim('c1')).toMatchObject({ ownerThreadId: DRV, state: 'active', scopeRef: { checkoutPath: wt,
    pinnedBranch: 'feat/p', baseCommit: x.base, initialPinReceipt: { branch: 'feat/p', baseCommit: x.base }, branches: ['feat/p'] } });
  ok(bind('--checkout-path', wt));
  hold(bind('--checkout-path', x.wt('p2', 'feat/p2')));
  ok(x.acquire('c2', '--coordinator-thread-id', 'crd', '--pinned-branch', 'feat/q', '--base-commit', x.base, '--paths', 'docs'));
  hold(x.sc('bind', '--claim-id', 'c2', '--generation', '1', '--coordinator-thread-id', 'crd', '--driver-thread-id', 'driver-2',
    '--checkout-path', x.wt('q2', 'feat/q2')), 'conflict');
  hold(x.sc('bind', '--claim-id', 'c2', '--generation', '1', '--coordinator-thread-id', 'other', '--driver-thread-id', 'driver-2',
    '--checkout-path', x.wt('q3', 'feat/q3')));
});

test('Driver check: initial-start pins, resume branches and discovery', () => {
  const x = repo();
  ok(x.anchor());
  const pins = { none: [], sha: ['--base-commit', x.base], branch: ['--pinned-branch', 'feat/s-branch'],
    both: ['--pinned-branch', 'feat/s-both', '--base-commit', x.base] };
  for (const [name, args] of Object.entries(pins)) {
    const branch = args.includes('--pinned-branch') ? args[args.indexOf('--pinned-branch') + 1] : `feat/s-${name}`;
    const wt = x.wt(name, branch);
    ok(x.acquire(name, '--owner-thread-id', DRV, '--checkout-path', wt, '--paths', `docs/${name}`, ...args));
    const check = (...more) => x.sc('check', '--claim-id', name, '--generation', '1', '--owner', DRV, '--checkout-path', wt, ...more);
    ok(check('--initial-start', '--branch', branch, '--head', x.base));
    if (name === 'sha' || name === 'both') hold(check('--initial-start', '--head', x.h0));
    if (name === 'branch' || name === 'both') hold(check('--initial-start', '--branch', 'feat/other'));
    ok(check());
  }
  // Wrong branch at the same SHA.
  const wrong = x.wt('wrong', 'feat/wrong');
  ok(x.acquire('w', '--owner-thread-id', DRV, '--checkout-path', wrong, '--paths', 'docs/w', '--pinned-branch', 'feat/right', '--base-commit', x.base));
  hold(x.sc('check', '--claim-id', 'w', '--generation', '1', '--owner', DRV, '--checkout-path', wrong, '--initial-start', '--head', x.base));
  // Resume: empty branches allows discovery; non-empty requires membership. A->B->drop A then resume B and acquire A elsewhere.
  ok(x.sc('expand', '--claim-id', 'none', '--generation', '1', '--owner-thread-id', DRV, '--branches', 'feat/s-none', 'feat/b'));
  const wtNone = `${tmp}/wt-${n}-none`;
  git(wtNone, 'switch', '-q', '-c', 'feat/b');
  ok(x.sc('release', '--claim-id', 'none', '--generation', '1', '--owner-thread-id', DRV, '--drop-branch', 'feat/s-none'));
  ok(x.sc('check', '--claim-id', 'none', '--generation', '1', '--owner', DRV, '--checkout-path', wtNone));
  git(wtNone, 'switch', '-q', 'feat/s-none');
  hold(x.sc('check', '--claim-id', 'none', '--generation', '1', '--owner', DRV, '--checkout-path', wtNone));
  ok(x.acquire('other', '--owner-thread-id', 'driver-3', '--checkout-path', x.wt('other', 'feat/other3'), '--branches', 'feat/s-none', '--issues', '5'));
  hold(x.sc('check', '--claim-id', 'missing', '--generation', '1', '--owner', DRV, '--checkout-path', wtNone));
  hold(x.sc('check', '--claim-id', 'none', '--generation', '1', '--checkout-path', wtNone));
});

function fence() {
  const x = repo();
  ok(x.anchor());
  ok(x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', 'src/a', 'src/b', 'docs'));
  const exp = (...args) => x.sc('expand', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  ok(exp('--branches', 'feat/a1', 'feat/a2', 'feat/i1'));
  const author = (name, k, tid, prid, branch, scope, at = x.base) => {
    const path = x.wt(name, branch, at);
    ok(exp('--add-author-checkout', path, '--attempt-key', k, '--thread-id', tid, '--proof-run-id', prid,
      '--branch', branch, '--base-commit', x.base, ...scope));
    return path;
  };
  const turn = (k, tid, tk, rid) => {
    ok(exp('--authorize-author-turn', k, '--thread-id', tid, '--turn-key', tk));
    if (rid) ok(exp('--bind-author-run', k, '--thread-id', tid, '--turn-key', tk, '--run-id', rid));
  };
  const wc = (path, k, tid, tk, rid, branch, head, ...paths) => x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV,
    '--writer-checkout', path, '--expected-writer-checkout', path, '--attempt-key', k, '--thread-id', tid, '--turn-key', tk,
    '--run-id', rid, '--writer-branch', branch, '--writer-head', head, '--paths', ...paths);
  return { x, exp, author, turn, wc };
}

test('delegated two-turn fence: proof, unbound hold, bound retry, switch, repair and merged drop', () => {
  const { x, exp, turn, wc } = fence();
  // T1: T3 starts the author worktree at H0 on its own branch.
  const a1 = `${tmp}/wt-${n}-a1`;
  git(x.dir, 'worktree', 'add', '-q', '-b', 't3/a1', a1, x.h0);
  const add = (...scope) => exp('--add-author-checkout', a1, '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1',
    '--branch', 'feat/a1', '--base-commit', x.base, ...scope);
  ok(add('--paths', 'src/a'));
  ok(add('--paths', 'src/a'));
  hold(add('--paths', 'src/a/x'));
  hold(add('--repo-wide'));
  hold(x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, '--drop-branch', 'feat/a1'));
  hold(exp('--add-author-checkout', x.dir, '--attempt-key', 'k9', '--thread-id', 't9', '--proof-run-id', 'p9',
    '--branch', 'feat/a2', '--base-commit', x.base, '--paths', 'src/b'));
  turn('k1', 't1', 'write-go:k1');
  ok(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1'));
  const WB = (tk, rid, path = a1) => ['--writer-checkout', path, '--expected-writer-checkout', a1, '--attempt-key', 'k1',
    '--thread-id', 't1', '--turn-key', tk, '--run-id', rid];
  const pre = (tk, rid, head = x.h0, path) => x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, ...WB(tk, rid, path),
    '--pre-switch', '--proof-head', head, '--proposed-branch', 'feat/a1', '--base-commit', x.base, '--paths', 'src/a/new.txt');
  hold(pre('write-go:k1', 'R2'), 'turn-run-unbound');
  hold(wc(a1, 'k1', 't1', 'write-go:k1', 'R2', 'feat/a1', x.base, 'src/a/new.txt'), 'turn-run-unbound');
  // Question turn binds R2; the retry write-go:k1:2 binds R2b.
  ok(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1', '--run-id', 'R2'));
  ok(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1', '--run-id', 'R2'));
  hold(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1', '--run-id', 'R9'));
  ok(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1:2'));
  hold(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1:3'));
  hold(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1:2', '--run-id', 'R2'));
  hold(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1:2', '--run-id', 'p1'));
  ok(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1:2', '--run-id', 'R2b'));
  ok(pre('write-go:k1:2', 'R2b'));
  hold(pre('write-go:k1:2', 'R2'));
  hold(pre('write-go:k1', 'R2'));
  hold(pre('write-go:k1:2', 'R2b', x.h0, x.dir));
  hold(pre('write-go:k1:2', 'R2b', x.base), 'proof-head');
  writeFileSync(`${a1}/dirty`, 'x');
  hold(pre('write-go:k1:2', 'R2b'), 'clean');
  rmSync(`${a1}/dirty`);
  git(a1, 'commit', '-q', '--allow-empty', '-m', 'moved');
  hold(pre('write-go:k1:2', 'R2b'));
  git(a1, 'reset', '-q', '--hard', x.h0);
  // Sibling worktree enrolled for src/b cannot stand in for A1.
  const a2 = `${tmp}/wt-${n}-a2`;
  git(x.dir, 'worktree', 'add', '-q', '-b', 'feat/a2', a2, x.base);
  ok(exp('--add-author-checkout', a2, '--attempt-key', 'k2', '--thread-id', 't2', '--proof-run-id', 'p2',
    '--branch', 'feat/a2', '--base-commit', x.base, '--paths', 'src/b'));
  hold(pre('write-go:k1:2', 'R2b', x.h0, a2));
  // Switch to the encoded branch at the pinned SHA; WC(pinnedSha).
  git(a1, 'switch', '-q', '-c', 'feat/a1', x.base);
  ok(wc(a1, 'k1', 't1', 'write-go:k1:2', 'R2b', 'feat/a1', x.base, 'src/a/new.txt', 'src/a/x'));
  hold(wc(a1, 'k1', 't1', 'write-go:k1:2', 'R2b', 'feat/a1', x.h0, 'src/a/new.txt'));
  hold(wc(a1, 'k1', 't1', 'write-go:k1:2', 'R2b', 'feat/a1', x.base, 'src/b/y'));
  hold(wc(a1, 'k1', 't1', 'write-go:k1:2', 'R2b', 'feat/a1', x.base, '.git/config'));
  hold(wc(a1, 'k1', 't1', 'write-go:k1:2', 'R2b', 'feat/a1', x.base));
  hold(x.sc('check', '--claim-id', 'c9', '--generation', '1', '--owner', DRV, ...WB('write-go:k1:2', 'R2b'),
    '--writer-branch', 'feat/a1', '--writer-head', x.base, '--paths', 'src/a/x'));
  git(a1, 'switch', '-q', '--detach');
  hold(wc(a1, 'k1', 't1', 'write-go:k1:2', 'R2b', 'feat/a1', x.base, 'src/a/x'));
  git(a1, 'switch', '-q', 'feat/a1');
  // Repair turn: unbound repair holds, old turns hold, bound repair passes on the candidate head.
  writeFileSync(`${a1}/src/a/new.txt`, 'n\n');
  git(a1, 'add', '.');
  git(a1, 'commit', '-qm', 'candidate');
  const cand = git(a1, 'rev-parse', 'HEAD');
  ok(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'repair:k1:1'));
  hold(wc(a1, 'k1', 't1', 'repair:k1:1', 'R3', 'feat/a1', cand, 'src/a/x'), 'turn-run-unbound');
  ok(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'repair:k1:1', '--run-id', 'R3'));
  ok(wc(a1, 'k1', 't1', 'repair:k1:1', 'R3', 'feat/a1', cand, 'src/a/x'));
  hold(wc(a1, 'k1', 't1', 'write-go:k1:2', 'R2b', 'feat/a1', cand, 'src/a/x'));
  turn('k1', 't1', 'answer:k1:1', 'R4');
  ok(wc(a1, 'k1', 't1', 'answer:k1:1', 'R4', 'feat/a1', cand, 'src/a/x'));
  // Another claim cannot take A1; full release holds while authors or PRs remain.
  hold(x.acquire('c2', '--owner-thread-id', 'driver-2', '--checkout-path', a1, '--issues', '4'), 'conflict');
  ok(exp('--prs', '41:feat/a1'));
  const rel = (...args) => x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  hold(rel('--full'));
  const drop = (path, k, tid, prid, reason = 'merged-pr') => rel('--drop-author-checkout', path, '--drop-reason', reason,
    '--attempt-key', k, '--thread-id', tid, '--proof-run-id', prid);
  hold(drop(a1, 'k1', 't1', 'p1'), 'present');
  git(x.dir, 'worktree', 'remove', '--force', a1);
  hold(drop(a1, 'k1', 't1', 'p1'), 'pr');
  ok(rel('--drop-pr', '41'));
  hold(drop(a1, 'k1', 't1', 'p1', 'finished'));
  ok(drop(a1, 'k1', 't1', 'p1'));
  ok(drop(a1, 'k1', 't1', 'p1'));
  expect(x.claim('c1').scopeRef.droppedAuthorAttempts).toEqual([{ path: a1, attemptKey: 'k1', threadId: 't1', proofRunId: 'p1' }]);
  hold(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'repair:k1:2'));
  // A prunable sibling holds its own drop; the remedy is an explicit user-level prune.
  rmSync(a2, { recursive: true, force: true });
  hold(drop(a2, 'k2', 't2', 'p2', 'prototype'), 'present');
  git(x.dir, 'worktree', 'prune');
  ok(drop(a2, 'k2', 't2', 'p2', 'prototype'));
  ok(rel('--full'));
  ok(rel('--full'));
  hold(exp('--paths', 'src/a'));
  // acquire requires the explicit repository identity (usage error, no write).
  expect(x.sc('acquire', '--claim-id', 'c1', '--generation', '2', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', 'src/a').code).toBe(1);
  ok(x.sc('acquire', '--repository-id', 'acme/widget', '--claim-id', 'c1', '--generation', '2', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', 'src/a'));
});

test('launched author: accept, enroll, authorize, bind and WC(pinnedSha) without a T1 proof turn', () => {
  const { x, author, turn, wc } = fence();
  const a1 = author('l1', 'k1', 't1', 'p1', 'feat/a1', ['--paths', 'src/a']);
  turn('k1', 't1', 'write-go:k1', 'R1');
  ok(wc(a1, 'k1', 't1', 'write-go:k1', 'R1', 'feat/a1', x.base, 'src/a/x'));
  hold(wc(a1, 'k1', 't1', 'write-go:k1', 'R0', 'feat/a1', x.base, 'src/a/x'));
  hold(wc(a1, 'k1', 't9', 'write-go:k1', 'R1', 'feat/a1', x.base, 'src/a/x'));
});

test('unsubmitted turn retirement unlocks re-authorization and an unsubmitted-turn drop that keeps siblings', () => {
  const { x, exp, author, turn, wc } = fence();
  const a1 = author('u1', 'k1', 't1', 'p1', 'feat/a1', ['--paths', 'src/a']);
  const a2 = author('u2', 'k2', 't2', 'p2', 'feat/a2', ['--paths', 'src/b']);
  turn('k2', 't2', 'write-go:k2', 'Q1');
  ok(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1'));
  const retire = (tk, ...more) => exp('--retire-unsubmitted-turn', 'k1', '--thread-id', 't1', '--turn-key', tk, ...more);
  hold(retire('write-go:k1'));
  ok(retire('write-go:k1', '--confirm-non-submission'));
  ok(retire('write-go:k1', '--confirm-non-submission'));
  hold(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1', '--run-id', 'R1'));
  hold(wc(a1, 'k1', 't1', 'write-go:k1', 'R1', 'feat/a1', x.base, 'src/a/x'));
  hold(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1'));
  ok(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'write-go:k1:2'));
  hold(exp('--retire-unsubmitted-turn', 'k2', '--thread-id', 't2', '--turn-key', 'write-go:k2', '--confirm-non-submission'));
  ok(retire('write-go:k1:2', '--confirm-non-submission'));
  git(x.dir, 'worktree', 'remove', '--force', a1);
  const receipt = { checkoutPath: a1, attemptKey: 'k1', threadId: 't1', proofRunId: 'p1', terminalTurnKey: null,
    terminalRunId: 'p1', nativeStatus: 'completed', outcome: 'unsubmitted-turn', finalMarker: 'AXSTACK-PROOF',
    retiredTurnKey: 'write-go:k1:2', nonSubmissionProof: 'queue rejected write-go:k1:2; no run started',
    noPendingWork: true, noPr: true, disposition: 'zero-edits', worktreeRemoved: true };
  const drop = (r) => x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, '--drop-author-checkout', a1,
    '--drop-reason', 'pre-pr-failed', '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1',
    '--pre-pr-failed-receipt', JSON.stringify(r));
  hold(drop({ ...receipt, retiredTurnKey: 'write-go:k1' }));
  hold(drop({ ...receipt, nonSubmissionProof: undefined }));
  ok(drop(receipt));
  expect(x.claim('c1').scopeRef.authorCheckouts.map((a) => a.attemptKey)).toEqual(['k2']);
  ok(wc(a2, 'k2', 't2', 'write-go:k2', 'Q1', 'feat/a2', x.base, 'src/b/y'));
});

test('handoff and handback move one author scope atomically and revoke affected turns', () => {
  const { x, exp, author, turn, wc } = fence();
  const a1 = author('h1', 'k1', 't1', 'p1', 'feat/a1', ['--paths', 'src/a']);
  const a2 = author('h2', 'k2', 't2', 'p2', 'feat/a2', ['--paths', 'src/b']);
  const i1 = x.wt('i1', 'feat/i1');
  const addI1 = (...scope) => exp('--add-author-checkout', i1, '--attempt-key', 'ki', '--thread-id', 'ti', '--proof-run-id', 'pi',
    '--branch', 'feat/i1', '--base-commit', x.base, ...scope);
  hold(addI1('--paths', 'src/a'), 'overlap');
  hold(addI1('--paths', 'src/a/x'), 'overlap');
  ok(addI1('--empty-scope'));
  const i9 = `${tmp}/wt-${n}-i9`;
  git(x.dir, 'worktree', 'add', '-q', '--detach', i9, x.base);
  hold(exp('--add-author-checkout', i9, '--attempt-key', 'ki9', '--thread-id', 'ti9', '--proof-run-id', 'pi9',
    '--branch', 'feat/i1', '--base-commit', x.base, '--empty-scope'), 'branch');
  turn('k1', 't1', 'a1-t1', 'ra1');
  turn('k2', 't2', 'a2-t1', 'ra2');
  turn('ki', 'ti', 'i1-t1', 'ri1');
  hold(wc(i1, 'ki', 'ti', 'i1-t1', 'ri1', 'feat/i1', x.base, 'src/a/x'));
  const move = (k, tid, oldK, ...more) => exp('--reassign-author-scope', k, '--thread-id', tid, '--paths', 'src/a',
    '--from-attempt-key', oldK, '--from-paths', 'src/a', ...more);
  hold(move('ki', 'ti', 'k1', '--confirm-turn-ended', '--branch', 'feat/a1'));
  hold(move('ki', 'ti', 'ki', '--confirm-turn-ended'));
  hold(move('ki', 'ti', 'k1'));
  ok(exp('--authorize-author-turn', 'k1', '--thread-id', 't1', '--turn-key', 'a1-t2'));
  hold(move('ki', 'ti', 'k1', '--confirm-turn-ended'));
  ok(exp('--bind-author-run', 'k1', '--thread-id', 't1', '--turn-key', 'a1-t2', '--run-id', 'ra1b'));
  ok(move('ki', 'ti', 'k1', '--confirm-turn-ended'));
  hold(wc(a1, 'k1', 't1', 'a1-t2', 'ra1b', 'feat/a1', x.base, 'src/a/x'));
  hold(wc(i1, 'ki', 'ti', 'i1-t1', 'ri1', 'feat/i1', x.base, 'src/a/x'));
  ok(exp('--authorize-author-turn', 'ki', '--thread-id', 'ti', '--turn-key', 'i1-t2'));
  hold(wc(i1, 'ki', 'ti', 'i1-t2', 'ri2', 'feat/i1', x.base, 'src/a/x'), 'turn-run-unbound');
  ok(exp('--bind-author-run', 'ki', '--thread-id', 'ti', '--turn-key', 'i1-t2', '--run-id', 'ri2'));
  ok(wc(i1, 'ki', 'ti', 'i1-t2', 'ri2', 'feat/i1', x.base, 'src/a/x'));
  hold(wc(i1, 'ki', 'ti', 'i1-t2', 'ri2', 'feat/i1', x.base, 'src/b/y'));
  ok(wc(a2, 'k2', 't2', 'a2-t1', 'ra2', 'feat/a2', x.base, 'src/b/y'));
  // Handback I1 -> A1.
  ok(move('k1', 't1', 'ki', '--confirm-turn-ended'));
  hold(wc(a1, 'k1', 't1', 'a1-t2', 'ra1b', 'feat/a1', x.base, 'src/a/x'));
  turn('k1', 't1', 'a1-t3', 'ra3');
  ok(wc(a1, 'k1', 't1', 'a1-t3', 'ra3', 'feat/a1', x.base, 'src/a/x'));
  hold(wc(a1, 'k1', 't1', 'a1-t3', 'ra3', 'feat/a1', x.base, 'src/b/y'));
  hold(wc(i1, 'ki', 'ti', 'i1-t2', 'ri2', 'feat/i1', x.base, 'src/a/x'));
  ok(wc(a2, 'k2', 't2', 'a2-t1', 'ra2', 'feat/a2', x.base, 'src/b/y'));
});

test('pre-PR failed drop validates its receipt and keeps siblings; reused paths get fresh attempts', () => {
  const { x, exp, author, turn, wc } = fence();
  const a1 = author('f1', 'k1', 't1', 'p1', 'feat/a1', ['--paths', 'src/a']);
  const a2 = author('f2', 'k2', 't2', 'p2', 'feat/a2', ['--paths', 'src/b']);
  turn('k2', 't2', 'a2-t1', 'ra2');
  turn('k1', 't1', 'old', 'R1');
  turn('k1', 't1', 'last', 'R2');
  const base = { checkoutPath: a1, attemptKey: 'k1', threadId: 't1', proofRunId: 'p1', terminalTurnKey: 'last',
    terminalRunId: 'R2', nativeStatus: 'completed', outcome: 'axstack-failed', finalMarker: 'AXSTACK-FAILED',
    noPendingWork: true, noPr: true, disposition: 'zero-edits', worktreeRemoved: true };
  const rel = (...args) => x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  const drop = (receipt, k = 'k1', path = a1, prid = 'p1', tid = 't1') => rel('--drop-author-checkout', path, '--drop-reason', 'pre-pr-failed',
    '--attempt-key', k, '--thread-id', tid, '--proof-run-id', prid, ...(receipt ? ['--pre-pr-failed-receipt', JSON.stringify(receipt)] : []));
  hold(drop(base), 'present');
  git(x.dir, 'worktree', 'remove', '--force', a1);
  hold(rel('--drop-author-checkout', a1, '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1'));
  hold(drop(null));
  for (const bad of [{ attemptKey: 'k2' }, { checkoutPath: a2 }, { terminalTurnKey: null, terminalRunId: 'p1' },
    { terminalTurnKey: 'old', terminalRunId: 'R1' }, { salvageBundleSha256: 'a'.repeat(64) },
    { finalMarker: 'AXSTACK-QUESTION' }, { outcome: 'native-failure' }, { disposition: 'salvaged' },
    { noPr: false }, { worktreeRemoved: false }, { nativeStatus: 'running', outcome: 'native-failure' }]) {
    hold(drop({ ...base, ...bad }), undefined);
  }
  ok(drop({ ...base, nativeStatus: 'interrupted', outcome: 'native-failure', finalMarker: undefined,
    disposition: 'salvaged', salvageBundleSha256: 'b'.repeat(64) }));
  ok(drop(base));
  ok(wc(a2, 'k2', 't2', 'a2-t1', 'ra2', 'feat/a2', x.base, 'src/b/y'));
  // Reuse the same path for a fresh attempt A1b.
  git(x.dir, 'worktree', 'add', '-q', a1, 'feat/a1');
  ok(exp('--add-author-checkout', a1, '--attempt-key', 'k1b', '--thread-id', 't1b', '--proof-run-id', 'p1b',
    '--branch', 'feat/a1', '--base-commit', x.base, '--paths', 'src/a'));
  hold(exp('--add-author-checkout', a1, '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1',
    '--branch', 'feat/a1', '--base-commit', x.base, '--paths', 'src/a'));
  hold(wc(a1, 'k1', 't1', 'last', 'R2', 'feat/a1', x.base, 'src/a/x'));
  ok(drop(base));
  expect(x.claim('c1').scopeRef.authorCheckouts.map((a) => a.attemptKey).sort()).toEqual(['k1b', 'k2']);
  // Empty ATN after proof: terminal is the proof run.
  git(x.dir, 'worktree', 'remove', '--force', a1);
  ok(drop({ ...base, attemptKey: 'k1b', threadId: 't1b', proofRunId: 'p1b', terminalTurnKey: null, terminalRunId: 'p1b' }, 'k1b', a1, 'p1b', 't1b'));
  // Pre-enrollment T1 failure: never enrolled, so the drop holds.
  hold(drop({ ...base, checkoutPath: `${tmp}/never` }, 'k7', `${tmp}/never`, 'p7', 't7'));
  hold(rel('--drop-author-checkout', a2, '--drop-reason', 'prototype', '--attempt-key', 'k2', '--thread-id', 't2', '--proof-run-id', 'p2'), 'present');
});

test('submodules, symlinks and Git metadata: write modes and CP:null acquire guards', () => {
  const sub = `${tmp}/sub-${++n}`;
  mkdirSync(sub);
  git(sub, 'init', '-qb', 'main');
  writeFileSync(`${sub}/f`, 'f\n');
  git(sub, 'add', '.');
  git(sub, 'commit', '-qm', 's');
  const x = repo();
  git(x.dir, 'submodule', 'add', '-q', sub, 'mod');
  symlinkSync('../../README', `${x.dir}/src/a/out`);
  symlinkSync('x', `${x.dir}/src/a/in`);
  symlinkSync('nope', `${x.dir}/src/a/dang`);
  symlinkSync('../b', `${x.dir}/src/a/dirlink`);
  symlinkSync('../../.git/config', `${x.dir}/src/a/meta`);
  git(x.dir, 'add', '.');
  git(x.dir, 'commit', '-qm', 'links');
  const tip = git(x.dir, 'rev-parse', 'HEAD');
  ok(x.anchor());
  hold(x.acquire('n1', '--coordinator-thread-id', 'crd', '--base-commit', tip, '--paths', 'mod/f'), '160000');
  hold(x.acquire('n2', '--coordinator-thread-id', 'crd', '--base-commit', tip, '--paths', 'src/a/dirlink/y'), '120000');
  ok(x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', 'src/a', 'mod', 'docs'));
  const exp = (...args) => x.sc('expand', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  ok(exp('--branches', 'feat/w'));
  const w = `${tmp}/wt-${n}-w`;
  git(x.dir, 'worktree', 'add', '-q', '-b', 'feat/w', w, tip);
  ok(exp('--add-author-checkout', w, '--attempt-key', 'k', '--thread-id', 't', '--proof-run-id', 'p', '--branch', 'feat/w',
    '--base-commit', tip, '--paths', 'src/a', 'mod', 'docs'));
  ok(exp('--authorize-author-turn', 'k', '--thread-id', 't', '--turn-key', 'tk'));
  ok(exp('--bind-author-run', 'k', '--thread-id', 't', '--turn-key', 'tk', '--run-id', 'R'));
  const wc = (mode, ...paths) => x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, '--writer-checkout', w,
    '--expected-writer-checkout', w, '--attempt-key', 'k', '--thread-id', 't', '--turn-key', 'tk', '--run-id', 'R',
    '--writer-branch', 'feat/w', '--writer-head', tip, '--write-mode', mode, '--paths', ...paths);
  // Absent (uninitialized) submodule.
  hold(wc('content', 'mod/f'));
  hold(wc('content', 'mod'));
  hold(wc('link-entry', 'mod'));
  ok(wc('gitlink-entry', 'mod'));
  hold(wc('gitlink-entry', 'docs/d'));
  ok(wc('content', 'docs/d', 'docs/new/file'));
  // Initialized child repository.
  git(w, 'submodule', 'update', '-q', '--init');
  hold(wc('content', 'mod/f'));
  hold(wc('gitlink-entry', 'mod/f'));
  ok(wc('gitlink-entry', 'mod'));
  // Symlinks.
  ok(wc('content', 'src/a/in'));
  hold(wc('content', 'src/a/out'));
  ok(wc('link-entry', 'src/a/out'));
  hold(wc('content', 'src/a/dang'));
  hold(wc('content', 'src/a/meta'));
  for (const mode of ['content', 'link-entry', 'gitlink-entry']) hold(wc(mode, 'src/a/dirlink/y'));
  hold(wc('content', '.git'));
  hold(wc('link-entry', '.git/config'));
  hold(wc('bogus', 'docs/d'));
  hold(x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, '--drop-branch', 'feat/none'));
});

test('pre-accept and stale releases append the retired set first and replay idempotently', () => {
  const x = repo();
  ok(x.anchor());
  ok(x.acquire('r1', '--coordinator-thread-id', 'crd', '--issues', '1'));
  const preAccept = (claim, crd, receipt) => x.sc('release', '--claim-id', claim, '--generation', '1', '--coordinator-thread-id', crd,
    '--pre-accept', ...(receipt ? ['--pre-accept-receipt', JSON.stringify(receipt)] : []));
  const nonSubmission = { basis: 'non-submission', evidence: 'launch CRID stream:crd:s:g1 never submitted', ambiguousSends: false };
  hold(preAccept('r1', 'other', nonSubmission));
  // The reconciliation gate: no receipt, an ambiguous queued send, an empty thread list or a partial handback all hold.
  hold(preAccept('r1', 'crd'), 'receipt');
  hold(preAccept('r1', 'crd', { ...nonSubmission, ambiguousSends: true }), 'ambiguous');
  hold(preAccept('r1', 'crd', { basis: 'empty-thread-list', evidence: 't3_thread_list returned []', ambiguousSends: false }));
  hold(preAccept('r1', 'crd', { basis: 'first-run-handback', evidence: 'AXSTACK-HANDBACK', ambiguousSends: false }));
  hold(preAccept('r1', 'crd', { ...nonSubmission, evidence: '' }));
  ok(preAccept('r1', 'crd', nonSubmission));
  ok(preAccept('r1', 'crd', nonSubmission));
  expect(existsSync(`${x.S}/claims/r1.json`)).toBe(false);
  ok(x.acquire('r2', '--coordinator-thread-id', 'crd', '--issues', '4'));
  ok(preAccept('r2', 'crd', { basis: 'first-run-handback', evidence: 'driver handed back before accept', handbackItemId: 'item-9',
    firstRunId: 'run-1', ambiguousSends: false }));
  ok(x.acquire('a1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '2'));
  hold(preAccept('a1', 'crd', nonSubmission));
  hold(x.sc('release', '--stale', 'a1', '1', '--confirm-no-live-writer'));
  ok(x.sc('release', '--stale', 'a1', '1', '--confirm-no-live-writer', '--confirm-no-retained-authors'));
  ok(x.sc('release', '--stale', 'a1', '1', '--confirm-no-live-writer', '--confirm-no-retained-authors'));
  expect(x.retired().map((e) => e.claimId)).toEqual(['r1', 'r2', 'a1']);
  // Crash before the RJ write leaves the claim live; a retry completes.
  ok(x.acquire('a2', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '3'));
  ok(x.sc('release', '--claim-id', 'a2', '--generation', '1', '--owner-thread-id', DRV, '--full'));
  expect(readdirSync(`${x.S}/claims`)).toEqual([]);
});

// ---- Round-1 review repairs ------------------------------------------------------------------
test('H1: anchors-file parents with symlinked, trailing-slash or non-canonical components hold with no writes', () => {
  const x = repo();
  const real = mkdtempSync(`${tmp}/real-anchors-`);
  mkdirSync(`${real}/inner`);
  const link = `${tmp}/anchors-link-${n}`;
  symlinkSync(real, link);
  for (const file of [`${link}/repo-anchors.json`, `${link}/inner/repo-anchors.json`, `${real}//repo-anchors.json`,
    `${real}/./repo-anchors.json`, `${real}/inner/../repo-anchors.json`]) {
    x.af = file;
    hold(x.anchor());
  }
  expect([readdirSync(real), readdirSync(`${real}/inner`)]).toEqual([['inner'], []]);
  expect(existsSync(x.S)).toBe(false);
});

test('H2: content writes through an in-scope symlink re-check the resolved target for nested repositories and Git metadata', () => {
  const x = repo();
  ok(x.anchor());
  ok(x.acquire('c1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--repo-wide', '--branches', 'feat/rw'));
  const w = x.wt('rw', 'feat/rw');
  const exp = (...args) => x.sc('expand', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, ...args);
  ok(exp('--add-author-checkout', w, '--attempt-key', 'k', '--thread-id', 't', '--proof-run-id', 'p', '--branch', 'feat/rw',
    '--base-commit', x.base, '--repo-wide'));
  ok(exp('--authorize-author-turn', 'k', '--thread-id', 't', '--turn-key', 'tk'));
  ok(exp('--bind-author-run', 'k', '--thread-id', 't', '--turn-key', 'tk', '--run-id', 'R'));
  mkdirSync(`${w}/nested`);
  git(`${w}/nested`, 'init', '-qb', 'main');
  writeFileSync(`${w}/nested/tracked.txt`, 't\n');
  symlinkSync('../../nested/tracked.txt', `${w}/src/a/ln`);
  mkdirSync(`${w}/src/a/fakegit`);
  writeFileSync(`${w}/src/a/fakegit/config`, 'c\n');
  const wc = (...paths) => x.sc('check', '--claim-id', 'c1', '--generation', '1', '--owner', DRV, '--writer-checkout', w,
    '--expected-writer-checkout', w, '--attempt-key', 'k', '--thread-id', 't', '--turn-key', 'tk', '--run-id', 'R',
    '--writer-branch', 'feat/rw', '--writer-head', x.base, '--paths', ...paths);
  hold(wc('nested/tracked.txt'), 'nested-repo');
  hold(wc('src/a/ln'), 'nested-repo');
  ok(wc('src/a/x'));
});

test('H2: Git tree lookups use literal pathspecs so a gitlink named like pathspec magic still holds', () => {
  const x = repo();
  const sub = git(x.dir, 'rev-parse', 'HEAD');
  git(x.dir, 'update-index', '--add', '--cacheinfo', `160000,${sub},:(literal)mod`);
  git(x.dir, 'commit', '-qm', 'magic gitlink');
  const tip = git(x.dir, 'rev-parse', 'HEAD');
  ok(x.anchor());
  hold(x.acquire('m1', '--coordinator-thread-id', 'crd', '--base-commit', tip, '--paths', ':(literal)mod/x'), '160000');
});

test('H3: a same-store --replace-anchor never bypasses a pending move to another store', () => {
  const af = `${mkdtempSync(`${tmp}/anchors-`)}/repo-anchors.json`;
  const a = repo(undefined, { anchorsFile: af });
  const b = repo(undefined, { anchorsFile: af });
  ok(a.anchor());
  const ra = anchors(a);
  ra['github.com/acme/widget'].pendingReplace = { environmentId: 'env-1', canonicalCommonDir: b.C };
  writeFileSync(af, JSON.stringify(ra));
  const before = readFileSync(af, 'utf8');
  hold(a.anchor('--replace-anchor'), 'pendingReplace');
  hold(a.anchor(), 'non-canonical');
  expect(readFileSync(af, 'utf8')).toBe(before);
  ok(b.anchor('--replace-anchor'));
  expect(anchors(a)['github.com/acme/widget']).toEqual({ environmentId: 'env-1', canonicalCommonDir: b.C });
});

test('H4: one Git common dir never serves claims or tombstones for a second repository key', () => {
  const x = repo();
  ok(x.anchor());
  ok(x.acquire('a1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '1'));
  git(x.dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/other.git');
  hold(x.sc('anchor', '--repository-id', 'acme/other'), 'another repository');
  hold(x.sc('check', '--claim-id', 'a1', '--generation', '1', '--owner', DRV, '--checkout-path', x.dir));
  git(x.dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/widget.git');
  ok(x.sc('release', '--claim-id', 'a1', '--generation', '1', '--owner-thread-id', DRV, '--full'));
  git(x.dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/other.git');
  hold(x.sc('anchor', '--repository-id', 'acme/other'), 'another repository');
  // A foreign tombstone or claim planted in the anchored store holds every reader.
  git(x.dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/widget.git');
  writeFileSync(`${x.S}/retired.json`, JSON.stringify([...x.retired(), { claimId: 'z', generation: 1, repositoryId: 'github.com/acme/other' }]));
  hold(x.acquire('b1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '2'), 'another repository');
  writeFileSync(`${x.S}/retired.json`, JSON.stringify(x.retired().filter((e) => e.claimId !== 'z')));
  ok(x.acquire('b1', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '2'));
  const foreign = { ...x.claim('b1'), claimId: 'f1' };
  foreign.scopeRef = { ...foreign.scopeRef, repositoryId: 'github.com/acme/other', checkoutPath: null, issues: ['9'] };
  writeFileSync(`${x.S}/claims/f1.json`, JSON.stringify(foreign));
  hold(x.sc('check', '--claim-id', 'b1', '--generation', '1', '--owner', DRV, '--checkout-path', x.dir), 'another repository');
  rmSync(`${x.S}/claims/f1.json`);
  ok(x.sc('check', '--claim-id', 'b1', '--generation', '1', '--owner', DRV, '--checkout-path', x.dir));
  // acquire requires the explicit repository identity.
  expect(x.sc('acquire', '--claim-id', 'b2', '--generation', '1', '--owner-thread-id', DRV, '--checkout-path', x.wt('b2', 'feat/b2'),
    '--issues', '3').code).toBe(1);
});

test('M3: a direct Driver claim needs a canonical checkout; only Coordinator reservations start without one', () => {
  const x = repo();
  ok(x.anchor());
  hold(x.acquire('d1', '--owner-thread-id', DRV, '--issues', '1'), 'checkout');
  expect(existsSync(`${x.S}/claims/d1.json`)).toBe(false);
  ok(x.acquire('r1', '--coordinator-thread-id', 'crd', '--issues', '1'));
  expect(x.claim('r1').scopeRef.checkoutPath).toBe(null);
});

test('M5: newline checkout paths are refused at enrollment and unreadable checkouts are never treated as absent', () => {
  const { x, exp, author } = fence();
  const odd = `${tmp}/wt-${n}-new\nline`;
  git(x.dir, 'worktree', 'add', '-q', '-b', 'feat/a2', odd, x.base);
  hold(exp('--add-author-checkout', odd, '--attempt-key', 'k2', '--thread-id', 't2', '--proof-run-id', 'p2', '--branch', 'feat/a2',
    '--base-commit', x.base, '--paths', 'src/b'), 'control');
  const parent = `${tmp}/locked-${n}`;
  mkdirSync(parent);
  const a1 = `${parent}/a1`;
  git(x.dir, 'worktree', 'add', '-q', '-b', 'feat/a1', a1, x.base);
  ok(exp('--add-author-checkout', a1, '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1', '--branch', 'feat/a1',
    '--base-commit', x.base, '--paths', 'src/a'));
  void author;
  chmodSync(parent, 0o000);
  try {
    hold(x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, '--drop-author-checkout', a1,
      '--drop-reason', 'prototype', '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1'));
  } finally { chmodSync(parent, 0o700); }
  expect(x.claim('c1').scopeRef.authorCheckouts.map((a) => a.attemptKey)).toEqual(['k1']);
});

test('M7: --help is honored only in flag position', () => {
  const x = repo();
  ok(x.anchor());
  const r = x.sc('check', '--claim-id', '--help', '--generation', '1', '--owner', DRV, '--checkout-path', x.dir);
  expect(r.code).toBe(2);
  expect(r.text).not.toContain('Usage:');
  expect(run('acquire', '--help').text).toContain('Usage:');
});

// ---- Round-2 review repairs ------------------------------------------------------------------
test('H2: a missing outer directory never hides a deeper committed gitlink or symlink', () => {
  const x = repo();
  const sha = git(x.dir, 'rev-parse', 'HEAD');
  git(x.dir, 'update-index', '--add', '--cacheinfo', `160000,${sha},outer/mod`);
  git(x.dir, 'update-index', '--add', '--cacheinfo', `120000,${git(x.dir, 'hash-object', '-w', '--stdin')},outer/link`);
  git(x.dir, 'commit', '-qm', 'deep boundaries');
  rmSync(`${x.dir}/outer`, { recursive: true, force: true });
  ok(x.anchor());
  for (const path of ['outer/mod/f', 'outer/link/f']) {
    hold(x.acquire(`d-${path.split('/')[1]}`, '--owner-thread-id', DRV, '--checkout-path', x.dir, '--paths', path), path.includes('mod') ? '160000' : '120000');
  }
  expect(existsSync(`${x.S}/claims/d-mod.json`) || existsSync(`${x.S}/claims/d-link.json`)).toBe(false);
});

test('H4: an empty store owned or pending-reserved by one key never accepts a second key', () => {
  const x = repo();
  ok(x.anchor());
  git(x.dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/other.git');
  const before = readFileSync(x.af, 'utf8');
  hold(x.sc('anchor', '--repository-id', 'acme/other'), 'another repository');
  expect(readFileSync(x.af, 'utf8')).toBe(before);
  // A pending move reserves its destination too.
  const af = `${mkdtempSync(`${tmp}/anchors-`)}/repo-anchors.json`;
  const a = repo(undefined, { anchorsFile: af });
  const b = repo('https://github.com/acme/gadget.git', { anchorsFile: af });
  ok(a.anchor());
  const ra = anchors(a);
  ra['github.com/acme/widget'].pendingReplace = { environmentId: 'env-1', canonicalCommonDir: b.C };
  writeFileSync(af, JSON.stringify(ra));
  const pending = readFileSync(af, 'utf8');
  hold(b.sc('anchor', '--repository-id', 'acme/gadget'), 'another repository');
  expect(readFileSync(af, 'utf8')).toBe(pending);
  // And a replace toward another key's empty store holds.
  const af2 = `${mkdtempSync(`${tmp}/anchors-`)}/repo-anchors.json`;
  const p = repo(undefined, { anchorsFile: af2 });
  const q = repo('https://github.com/acme/gadget.git', { anchorsFile: af2 });
  ok(p.anchor());
  ok(q.sc('anchor', '--repository-id', 'acme/gadget'));
  git(q.dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/widget.git');
  const both = readFileSync(af2, 'utf8');
  hold(q.anchor('--replace-anchor'), 'another repository');
  expect(readFileSync(af2, 'utf8')).toBe(both);
});

test('M5: partial release treats only ENOENT as checkout absence', () => {
  const { x, exp } = fence();
  const parent = `${tmp}/notdir-${n}`;
  mkdirSync(parent);
  const a1 = `${parent}/a1`;
  git(x.dir, 'worktree', 'add', '-q', '-b', 'feat/a1', a1, x.base);
  ok(exp('--add-author-checkout', a1, '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1', '--branch', 'feat/a1',
    '--base-commit', x.base, '--paths', 'src/a'));
  git(x.dir, 'worktree', 'remove', '--force', a1);
  rmSync(parent, { recursive: true, force: true });
  writeFileSync(parent, 'now a file\n');
  hold(x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, '--drop-author-checkout', a1,
    '--drop-reason', 'prototype', '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1'), 'ENOTDIR');
  expect(x.claim('c1').scopeRef.authorCheckouts.map((a) => a.attemptKey)).toEqual(['k1']);
  rmSync(parent);
  ok(x.sc('release', '--claim-id', 'c1', '--generation', '1', '--owner-thread-id', DRV, '--drop-author-checkout', a1,
    '--drop-reason', 'prototype', '--attempt-key', 'k1', '--thread-id', 't1', '--proof-run-id', 'p1'));
});

// ---- Round-3 class repair: the anchors map is authoritative only as a whole --------------------
const A = 'github.com/acme/widget', B = 'github.com/acme/other';
const pin = (C, env = 'env-1') => ({ environmentId: env, canonicalCommonDir: C });
const MAP_VARIANTS = {
  'duplicate current dir': (v) => ({ [A]: pin(v.C), [B]: pin(v.C) }),
  'current vs another key pending': (v) => ({ [A]: pin(v.C), [B]: { ...pin(v.C2), pendingReplace: pin(v.C) } }),
  'pending vs another key current (reverse order)': (v) => ({ [B]: { ...pin(v.C2), pendingReplace: pin(v.C) }, [A]: pin(v.C) }),
  'pending vs pending': (v) => ({ [A]: { ...pin(v.C), pendingReplace: pin(v.C3) }, [B]: { ...pin(v.C2), pendingReplace: pin(v.C3) } }),
  'trailing-slash alias': (v) => ({ [A]: pin(v.C), [B]: pin(`${v.C}/`) }),
  'dot-segment alias': (v) => ({ [A]: pin(v.C), [B]: pin(v.C.replace(/\/\.git$/, '/./.git')) }),
  'symlink alias': (v) => ({ [A]: pin(v.C), [B]: pin(`${v.link}/.git`) }),
  'same dir, other environment': (v) => ({ [A]: pin(v.C), [B]: pin(v.C, 'env-2') }),
  'case-variant key': (v) => ({ [A]: pin(v.C), 'GitHub.com/Acme/Widget': pin(v.C2) }),
  'extra entry field': (v) => ({ [A]: { ...pin(v.C), bogus: 1 } }),
  'extra pendingReplace field': (v) => ({ [A]: { ...pin(v.C), pendingReplace: { ...pin(v.C2), note: 'x' } } }),
};

test('restored ambiguous or non-canonical anchor maps hold every subcommand with byte-identical stores', () => {
  for (const [name, build] of Object.entries(MAP_VARIANTS)) {
    const af = `${mkdtempSync(`${tmp}/anchors-`)}/repo-anchors.json`;
    const x = repo(undefined, { anchorsFile: af });
    const y = repo('https://github.com/acme/other.git', { anchorsFile: af });
    const third = repo('https://github.com/acme/third.git', { anchorsFile: af });
    const link = `${tmp}/alias-${n}`;
    symlinkSync(x.dir, link);
    ok(x.anchor());
    ok(x.acquire('r', '--coordinator-thread-id', 'crd', '--issues', '1'));
    ok(x.acquire('a', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '2', '--branches', 'feat/z'));
    writeFileSync(af, `${JSON.stringify(build({ C: x.C, C2: y.C, C3: third.C, link }), null, 2)}\n`);
    const snapshot = () => [readFileSync(af, 'utf8'), readFileSync(`${x.S}/retired.json`, 'utf8'),
      ...readdirSync(`${x.S}/claims`).sort().map((f) => `${f}:${readFileSync(`${x.S}/claims/${f}`, 'utf8')}`)];
    const before = snapshot();
    const calls = {
      'anchor replay': () => x.anchor(),
      'anchor --replace-anchor': () => x.anchor('--replace-anchor'),
      'third-key boot': () => third.sc('anchor', '--repository-id', 'acme/third'),
      acquire: () => x.acquire('n', '--owner-thread-id', 'driver-9', '--checkout-path', x.wt(`n-${name.length}`, `feat/n${name.length}`), '--issues', '3'),
      bind: () => x.sc('bind', '--claim-id', 'r', '--generation', '1', '--coordinator-thread-id', 'crd', '--driver-thread-id', 'driver-r', '--checkout-path', x.dir),
      expand: () => x.sc('expand', '--claim-id', 'a', '--generation', '1', '--owner-thread-id', DRV, '--issues', '4'),
      check: () => x.sc('check', '--claim-id', 'a', '--generation', '1', '--owner', DRV, '--checkout-path', x.dir),
      release: () => x.sc('release', '--claim-id', 'a', '--generation', '1', '--owner-thread-id', DRV, '--drop-branch', 'feat/z'),
    };
    for (const [call, fn] of Object.entries(calls)) {
      const r = fn();
      expect(r.code, `${name} / ${call}: ${r.text}`).toBe(2);
      expect(r.text, `${name} / ${call}`).toContain('anchors');
    }
    expect(snapshot(), name).toEqual(before);
    expect(existsSync(`${third.C}/axstack`), name).toBe(false);
  }
}, 180000);

test('valid anchor maps stay admitted: distinct stores, same-key pending retry and a gone foreign store', () => {
  const af = `${mkdtempSync(`${tmp}/anchors-`)}/repo-anchors.json`;
  const x = repo(undefined, { anchorsFile: af });
  const y = repo('https://github.com/acme/other.git', { anchorsFile: af });
  ok(x.anchor());
  ok(y.sc('anchor', '--repository-id', 'acme/other'));
  ok(x.acquire('a', '--owner-thread-id', DRV, '--checkout-path', x.dir, '--issues', '1'));
  ok(x.sc('check', '--claim-id', 'a', '--generation', '1', '--owner', DRV, '--checkout-path', x.dir));
  const map = anchors(x);
  map['github.com/acme/gone'] = pin(`${tmp}/gone-${n}/.git`);
  writeFileSync(af, JSON.stringify(map));
  ok(x.anchor());
  ok(x.sc('check', '--claim-id', 'a', '--generation', '1', '--owner', DRV, '--checkout-path', x.dir));
  // Same-key current === pending is a legal interrupted same-store retry.
  ok(x.sc('release', '--claim-id', 'a', '--generation', '1', '--owner-thread-id', DRV, '--full'));
  const retry = anchors(x);
  retry[A] = { ...pin(x.C), pendingReplace: pin(x.C) };
  writeFileSync(af, JSON.stringify(retry));
  ok(x.anchor('--replace-anchor'));
  expect(anchors(x)[A]).toEqual(pin(x.C));
});

// ---- fs-lock errno classification under the real CLI flow -------------------------------------
// The FFI errno read can be clobbered by the runtime between openat and __errno_location; an absent retired.json
// then surfaced as EWOULDBLOCK (~4% per pendingReplace retry). Classification must not depend on that read.
test('pendingReplace retry into an absent retired.json never misreads ENOENT across 100 fresh CLI runs', () => {
  const af = `${mkdtempSync(`${tmp}/anchors-`)}/repo-anchors.json`;
  const c1 = repo(undefined, { anchorsFile: af });
  const c2 = repo(undefined, { anchorsFile: af });
  ok(c1.anchor());
  const pending = JSON.stringify({ [A]: { ...pin(c1.C), pendingReplace: pin(c2.C) } });
  const failures = [];
  for (let i = 0; i < 100; i++) {
    rmSync(c2.S, { recursive: true, force: true });
    mkdirSync(c2.S, { recursive: true });
    writeFileSync(`${c2.S}/admission.lock`, '');
    // Cycle the three recoverable crash points: pre-mkdir, a foreign retired tmp, and an already-renamed retired.json.
    if (i % 3 === 1) { mkdirSync(`${c2.S}/claims`); writeFileSync(`${c2.S}/.retired.json.4242.0f0f.tmp`, '[{"partial'); }
    if (i % 3 === 2) { mkdirSync(`${c2.S}/claims`); writeFileSync(`${c2.S}/retired.json`, '[]'); }
    writeFileSync(af, pending);
    const r = c2.anchor('--replace-anchor');
    if (r.code !== 0) failures.push(`${i}: ${r.text.slice(0, 200)}`);
  }
  expect(failures).toEqual([]);
}, 180000);
